import { sql } from 'drizzle-orm';

import { randomUUIDv7 } from '../platform/auth/crypto/uuid-v7.js';
import { isWellFormedUnicode } from '../platform/auth/credentials/unicode.js';
import type { AuditWriter } from '../platform/auth/ports/audit-writer.port.js';
import type { Clock } from '../platform/auth/ports/clock.port.js';
import type { DeliveryChannel } from '../platform/auth/ports/delivery-queue.port.js';
import type {
  IssuedGrant,
  SetupGrantStore,
} from '../platform/auth/setup-grants/setup-grant-store.js';
import type { IdempotencyStore } from '../platform/auth/ports/idempotency-store.port.js';
import type { Metrics } from '../platform/auth/ports/metrics.port.js';
import type { AuthorizedRequest } from '../platform/authorization/authorized-request.js';
import type { TransactionHandle } from '../platform/auth/ports/unit-of-work.port.js';
import { hubOutsideStaffGrant } from '../platform/authorization/authorized-request.js';
import { scopeIncludesHub } from '../platform/authorization/effective-scope.js';
import { OperationUnavailableError } from '../platform/authorization/operation-unavailable-error.js';
import { meetsTier } from '../platform/authorization/tier-policy.js';
import type { OperationRunner } from '../platform/authorization/operation-runner.js';
import { serverErrorIn } from '../platform/database/database-failures.js';
import { isUuid } from '../platform/database/transaction-context.js';
import { transactionOf } from '../platform/database/transaction-handle.js';
import { DeliveryNotQueueableError } from '../platform/delivery/delivery-errors.js';
import { destinationProblem } from '../platform/delivery/delivery-payload.js';
import { ApiException } from '../platform/http/api-exception.js';
import { ErrorCode } from '../platform/http/error-codes.js';
import { isIdempotencyKey } from '../platform/idempotency/idempotency-scope.js';
import { decodePageToken, encodePageToken } from '../staff/staff-identity-page-token.js';
import { checkedNote } from '../staff/staff-note.js';
import {
  DEFAULT_PAGE_SIZE,
  MAX_PAGE_SIZE,
  MAX_SEARCH_LENGTH,
} from '../staff/staff-identity-schemas.js';
import { insertWithFreeIdentifier } from './vendor-account-identifier.js';
import { credentialFactsOf } from './vendor-account-view.js';
import { staleDecision } from './vendor-administration-metrics.js';
import { lockVendorAccount, type LockedVendorFacts } from './vendor-locked-account.js';
import {
  ORGANIZATION_COLUMNS,
  ORGANIZATION_SOURCE,
  namesOf,
  vendorOrganizationEtagMatches,
  vendorOrganizationEtagOf,
  viewOf,
  withFacts,
  type OrganizationBase,
  type VendorOrganizationView,
} from './vendor-organization-view.js';

/** What `createVendorOrganization` takes (`VendorOrganizationCreate`): no secret, no status and no delivery channel, by the schema. */
export interface CreateVendorOrganizationRequest {
  readonly responsible_hub_id: string;
  readonly legal_name: string;
  readonly trading_name?: string;
  readonly contact_phone?: string;
  readonly contact_email?: string;
  readonly recovery_phone?: string;
  readonly recovery_email?: string;
}

export interface VendorOrganizationsOptions {
  readonly runner: Pick<OperationRunner, 'mutate' | 'read'>;
  readonly audit: AuditWriter;
  readonly idempotency: IdempotencyStore;
  readonly clock: Pick<Clock, 'now'>;
  /** The store that issues the setup grant and queues its message; none where the application has no key material, and an approval then fails closed (`503`). */
  readonly grants?: Pick<SetupGrantStore, 'issue'>;
  /** The Vendor origin's link for a credential setup, with the token in the fragment (`linkTemplates`). */
  readonly setupLink?: (token: string) => string;
  /** Counts the decisions refused as stale (`vendor_decision_conflicts_total`, S8.30); an application composed with no registry counts nothing. */
  readonly metrics?: Metrics;
}

/** What `decideVendorOrganization` takes (`VendorOrganizationDecision`): the reason of a rejection and, on an approval, the kind of channel the approver chose. */
export interface DecideVendorOrganizationRequest {
  readonly approved: boolean;
  readonly reason?: string;
  readonly delivery_channel?: 'PHONE' | 'EMAIL';
}

const OPERATION_CREATE = 'createVendorOrganization';

/**
 * A character a name has no use for and an attacker has: a control character (Unicode category Cc, NUL among them), the line and paragraph separators, the
 * bidirectional embeddings, overrides and isolates, and the zero-width space, word joiner and byte order mark (the staff name's rule, `staff-identity-administration.service.ts`).
 */
const CONTROL_CHARACTER = /[\p{Cc}\u2028\u2029\u202A-\u202E\u2066-\u2069\u200B\u2060\uFEFF]/u;

const violation = (
  pointer: string,
  rule: string,
  location: 'body' | 'header' = 'body',
): ApiException =>
  new ApiException(ErrorCode.ValidationFailed, 400, 'The request is not valid', {
    violations: [{ in: location, pointer, rule }],
  });

/** What `listVendorOrganizations` is asked: the status, the hub, a text and a page; each is a filter that narrows and none widens. */
export interface VendorOrganizationFilter {
  readonly status?: string;
  readonly hubId?: string;
  readonly q?: string;
  readonly pageSize?: number;
  readonly pageToken?: string;
}

/** Both reads are one picture of the data: the rows, the credential facts and the audit in one snapshot. */
const ONE_SNAPSHOT = { isolation: 'REPEATABLE READ' } as const;

const invalidQuery = (name: string, rule: string): ApiException =>
  new ApiException(ErrorCode.ValidationFailed, 400, 'The request is not valid', {
    violations: [{ in: 'query', pointer: `/${name}`, rule }],
  });

/** A string for a `LIKE` pattern in which `%`, `_` and the escape character mean themselves: the search matches text, not a pattern. */
const literal = (text: string): string => text.replace(/[\\%_]/g, (character) => `\\${character}`);

const deliveryFailed = (): ApiException =>
  ApiException.of(
    ErrorCode.CredentialDeliveryFailed,
    'The setup link could not be queued for that channel',
  );

export interface VendorOrganizationAnswer {
  readonly organization: VendorOrganizationView;
}

/**
 * The operations of a vendor's application (SLICE-008 Milestone A; state-machines.md section 24; migrations 0136 to 0140). Each runs through `OperationRunner.mutate` or
 * `read` in the caller's own staff context under the key of the operation, so that every row it touches is admitted by a policy of that key and of the caller's hubs.
 *
 * - **`createVendorOrganization`** (`vendor.organization.create`: Ops Staff and Senior Ops at their own hub, Platform Admin at every hub). **One transaction**: the idempotency of the
 *   command, then the organisation in `PENDING_SENIOR_OPS_REVIEW` made by the caller, its `ACTIVE` account with an identifier **drawn here** (retried on the unique index), its credential
 *   with **no secret** and the recovery channel the request gave (the delivery channel is the approver's choice, later), and its allowance, `DISABLED_PREPAYMENT_ONLY`; the event
 *   `vendor.organization.created`. **Nothing is issued and nothing is sent**: no setup grant exists until an approver approves, and the request has no member to carry a secret.
 *   The order of refusal is the contract's: the guard has answered the key and the schema (the two pairs, the shapes) before this runs; here the hub of the grant
 *   (`HUB_SCOPE_VIOLATION`), the text no database check should have to refuse, and the idempotency of the key; the answer never carries a recovery address.
 */
export class VendorOrganizations {
  readonly #options: VendorOrganizationsOptions;

  constructor(options: VendorOrganizationsOptions) {
    this.#options = options;
  }

  async create(
    authorized: AuthorizedRequest,
    correlationId: string,
    request: {
      readonly body: CreateVendorOrganizationRequest;
      readonly idempotencyKey: string;
      readonly fingerprint: string;
    },
  ): Promise<VendorOrganizationAnswer> {
    const { runner, audit, idempotency, clock } = this.#options;
    const { body } = request;
    const actor = authorized.session.principalId;

    // The hub is judged before anything is written: an officer places a vendor only in a hub of the grant the key gives them.
    if (!scopeIncludesHub(authorized.scope, body.responsible_hub_id)) {
      throw ApiException.of(ErrorCode.HubScopeViolation, 'The hub is outside your hubs');
    }
    // A name is text a person reads: well-formed, not blank, and with no control character (a NUL byte is one PostgreSQL cannot store, and a line break or an escape
    // in a name would reach the log, the message and the screen as something other than a name). The schema has answered the length and the blank.
    for (const [pointer, value] of [
      ['/legal_name', body.legal_name],
      ['/trading_name', body.trading_name],
    ] as const) {
      if (value === undefined) continue;
      if (!isWellFormedUnicode(value) || CONTROL_CHARACTER.test(value) || value.trim() === '') {
        throw violation(pointer, 'format');
      }
    }
    // The setup link goes to the recovery channel registered here, so one that no message could be queued to could never be approved and would hold the application
    // pending until someone rejected it: refuse it now, by name.
    if (
      body.recovery_email !== undefined &&
      destinationProblem('EMAIL', body.recovery_email) !== undefined
    ) {
      throw violation('/recovery_email', 'format');
    }
    if (
      body.recovery_phone !== undefined &&
      destinationProblem('SMS', body.recovery_phone) !== undefined
    ) {
      throw violation('/recovery_phone', 'format');
    }
    // The key is the store's to keep: one it would refuse is a request that is not valid, not a defect of the server.
    if (!isIdempotencyKey(request.idempotencyKey)) {
      throw violation('Idempotency-Key', 'format', 'header');
    }

    return runner.mutate(authorized, correlationId, async (handle) => {
      const tx = transactionOf(handle);
      const scope = {
        principalType: 'STAFF',
        principalId: actor,
        operationId: OPERATION_CREATE,
        key: request.idempotencyKey,
      } as const;
      const begun = await idempotency.begin(handle, scope, request.fingerprint);
      if (begun.outcome === 'REPLAY') {
        return {
          organization: JSON.parse(
            Buffer.from(begun.response.body).toString('utf8'),
          ) as VendorOrganizationView,
        };
      }
      if (begun.outcome === 'CONFLICT') {
        throw ApiException.of(
          ErrorCode.IdempotencyKeyConflict,
          'That Idempotency-Key was used with a different request',
        );
      }
      if (begun.outcome !== 'NEW') {
        // A record that began and did not complete is a stranded one (OB-100): the command is not run again, and nothing is invented.
        throw new Error('An idempotency record of this command is stranded');
      }

      const organizationId = randomUUIDv7(clock);
      const accountId = randomUUIDv7(clock);
      let createdAt: Date | string | undefined;
      try {
        const inserted = await tx.execute(sql`
          insert into vendor_organization (id, responsible_hub_id, legal_name, trading_name, contact_phone, contact_email, operational_status, created_by)
          values (${organizationId}::uuid, ${body.responsible_hub_id}::uuid, ${body.legal_name}, ${body.trading_name ?? null},
                  ${body.contact_phone ?? null}, ${body.contact_email ?? null}, 'PENDING_SENIOR_OPS_REVIEW', ${actor}::uuid)
          returning created_at`);
        createdAt = (inserted.rows[0] as { created_at?: Date | string } | undefined)?.created_at;
      } catch (error) {
        const server = serverErrorIn(error);
        if (server?.code === '23503' && server.constraint === 'vendor_organization_hub_fkey') {
          throw violation('/responsible_hub_id', 'enum');
        }
        throw error;
      }
      if (createdAt === undefined) throw new Error('An organisation was inserted and not returned');

      // The identifier is drawn from the secure source and the unique index decides: a draw already taken inserts nothing and is drawn again.
      await insertWithFreeIdentifier(async (identifier) => {
        const result = await tx.execute(sql`
          insert into vendor_account (id, vendor_organization_id, account_identifier, status)
          values (${accountId}::uuid, ${organizationId}::uuid, ${identifier}, 'ACTIVE')
          on conflict (account_identifier) do nothing`);
        return result.rowCount === 1;
      });

      // The credential holds the recovery channel and **no secret**: the vendor sets its own from the grant the approval issues, and the approver chooses the delivery channel.
      await tx.execute(sql`
        insert into vendor_credential (vendor_account_id, recovery_phone, recovery_email)
        values (${accountId}::uuid, ${body.recovery_phone ?? null}, ${body.recovery_email ?? null})`);
      // Every organisation has its allowance from the first day, disabled: prepayment only.
      await tx.execute(sql`
        insert into vendor_account_allowance (id, vendor_organization_id, state)
        values (${randomUUIDv7(clock)}::uuid, ${organizationId}::uuid, 'DISABLED_PREPAYMENT_ONLY')`);

      const names = await namesOf(handle, [organizationId]);
      const organization = viewOf(
        {
          id: organizationId,
          responsible_hub_id: body.responsible_hub_id,
          vendor_account_id: accountId,
          legal_name: body.legal_name,
          trading_name: body.trading_name ?? null,
          contact_phone: body.contact_phone ?? null,
          contact_email: body.contact_email ?? null,
          operational_status: 'PENDING_SENIOR_OPS_REVIEW',
          created_by: actor,
          created_at: createdAt,
          decided_by: null,
          decided_at: null,
          decision_reason: null,
          has_recovery_phone: body.recovery_phone !== undefined,
          has_recovery_email: body.recovery_email !== undefined,
          delivery_channel: null,
        },
        names,
      );
      await audit.write(handle, {
        code: 'vendor.organization.created',
        enhanced: false,
        outcome: 'SUCCEEDED',
        object: { type: 'VendorOrganization', id: organizationId },
        responsibleHubId: body.responsible_hub_id,
        vendorOrganizationId: organizationId,
        resultingState: 'PENDING_SENIOR_OPS_REVIEW',
        relatedIds: { created_by: actor, vendor_account_id: accountId },
        detail: {
          has_business_phone: body.contact_phone !== undefined,
          has_business_email: body.contact_email !== undefined,
          has_recovery_phone: body.recovery_phone !== undefined,
          has_recovery_email: body.recovery_email !== undefined,
        },
      });
      await idempotency.complete(handle, scope, {
        status: 200,
        body: new TextEncoder().encode(JSON.stringify(organization)),
      });
      return { organization };
    });
  }

  /**
   * `decideVendorOrganization` (`vendor.organization.approve`: Senior Ops at their own hub, Platform Admin at every hub; `AC-VENDOR-03` to `-07`, `-13`, `-14`, `AC-VSUSP-16`):
   * the checker's act, one transaction in the caller's own staff context. **The order of refusal is the contract's**: the guard has answered the key and the schema (an approval's
   * channel, the reason's shape); then, before the record is read, **the reason of a rejection** (`REASON_REQUIRED`); then, under **the account's lock** (which every act on the
   * account takes first) and the organisation's own: the version (`STATE_CONFLICT` for a stale one, and for an application no longer pending), **the maker-checker rule**
   * (`SELF_APPROVAL_FORBIDDEN`, which the acting grant at tier P lifts and nothing else does; the database holds it for every writer), and, for an approval, the channel.
   *
   * - **Approval** chooses the delivery channel (`CREDENTIAL_DELIVERY_FAILED` for a kind the account never registered, with nothing written), moves the application to `ACTIVE`, issues
   *   **exactly one** `VENDOR_CREDENTIAL_SETUP` grant and queues its message, **with the account identifier beside the link**, to the destination the credential holds for the chosen
   *   kind and **never to an address of the request** (the request has none), and writes `vendor.organization.approved` with both actors and the grant, never its token, in the same
   *   transaction: a provider's later failure is the delivery job's outcome and never this act's. **The allowance is not touched** and no allowance event is written (`AC-VENDOR-07`).
   * - **Rejection** moves it to the terminal `REJECTED` with its reason, issues no grant and sends nothing; no operation returns it to review (`AC-VENDOR-14`, `AC-VSUSP-16`). No setup grant or
   *   recovery request can exist for a pending organisation (the grant guard of migration 0035 and the eligibility of recovery refuse it), so there is nothing to end.
   * - **The answer is the application as it now stands**, read again under the locks, with its decider named.
   */
  async decide(
    authorized: AuthorizedRequest,
    correlationId: string,
    id: string,
    ifMatch: string | undefined,
    body: DecideVendorOrganizationRequest,
  ): Promise<VendorOrganizationAnswer> {
    const { runner, audit, grants, setupLink, metrics } = this.#options;
    const actor = authorized.session.principalId;
    // The reason is judged before the record is read: one the audit would refuse is a request that is not valid, and a blank one on a rejection is `REASON_REQUIRED`.
    const reason = checkedNote(body.reason, 'reason');
    if (!body.approved && reason === undefined) {
      throw ApiException.of(ErrorCode.ReasonRequired, 'A rejection needs its reason');
    }
    const chosen = body.delivery_channel;
    if (body.approved && chosen === undefined) throw violation('/delivery_channel', 'required');
    if (body.approved && (grants === undefined || setupLink === undefined)) {
      throw new OperationUnavailableError('decideVendorOrganization');
    }

    return runner.mutate(authorized, correlationId, async (handle) => {
      const tx = transactionOf(handle);
      // The organisation's account, found through the account's own policy, which holds the hub of the grant; a miss is told as the existence rule says.
      const located = await tx.execute(
        sql`select a.id as account_id from vendor_account a where a.vendor_organization_id = ${id}::uuid`,
      );
      const accountId = (located.rows[0] as { account_id: string } | undefined)?.account_id;
      if (accountId === undefined) return this.#refuseUnseen(handle, authorized, id, 'decision');

      // The account's lock first, as every act on the account takes it, then the organisation's own row, read again under it.
      const locked = await lockVendorAccount(handle, accountId);
      // Read under the account's lock, which every decider takes first: an application already decided is told as such (the row's own lock, below, is taken for one that awaits review, which is all the decision's policy admits to a lock).
      const before = await this.#lockedOrganization(handle, id, locked.facts, false);
      if (!vendorOrganizationEtagMatches(ifMatch, before.etag)) {
        throw staleDecision(
          metrics,
          'APPLICATION',
          'The application has changed since it was read',
        );
      }
      if (before.view.operational_status !== 'PENDING_SENIOR_OPS_REVIEW') {
        throw staleDecision(
          metrics,
          'APPLICATION',
          'Only an application that awaits review is decided',
        );
      }
      await tx.execute(
        sql`select 1 from vendor_organization where id = ${id}::uuid for no key update`,
      );
      // The maker-checker rule, the last refusal: the decider is not the maker, unless the acting grant is at tier P (a Platform Admin; permissions.md section 6).
      const decidesItsOwn = actor === before.view.created_by;
      if (decidesItsOwn && !meetsTier(authorized.grant?.tier ?? null, 'P')) {
        throw ApiException.of(
          ErrorCode.SelfApprovalForbidden,
          'An application is decided by someone other than the person who made it',
        );
      }

      let grant: IssuedGrant | undefined;
      if (body.approved && chosen !== undefined) {
        const registered = await tx.execute(
          sql`select melarc.choose_vendor_delivery_channel(${accountId}::uuid, ${chosen}) as chosen`,
        );
        if ((registered.rows[0] as { chosen?: boolean } | undefined)?.chosen !== true) {
          throw deliveryFailed();
        }
      }
      await tx.execute(sql`
        update vendor_organization
           set operational_status = ${body.approved ? 'ACTIVE' : 'REJECTED'}, decided_by = ${actor}::uuid, decided_at = clock_timestamp(),
               decision_reason = ${reason ?? null}
         where id = ${id}::uuid`);

      // The cleanup a rejection owes (state-machines.md section 24), under the account's lock this transaction holds: every outstanding setup grant and recovery request of the account ends and the
      // delivery jobs of their links are cancelled, with the rejection or not at all. None exists before an approval, so it finds nothing to end in the ordinary course; it is made so that no path into
      // `REJECTED` skips it.
      if (!body.approved) {
        await tx.execute(
          sql`select * from melarc.end_vendor_outstanding_credentials(${accountId}::uuid)`,
        );
      }

      let facts: LockedVendorFacts = locked.facts;
      if (
        body.approved &&
        chosen !== undefined &&
        grants !== undefined &&
        setupLink !== undefined
      ) {
        // The destination is read again under the lock, for the kind that was just chosen, and is the only place the link can go.
        const relocked = await lockVendorAccount(handle, accountId);
        facts = relocked.facts;
        if (facts.delivery_destination === null || facts.delivery_channel === null) {
          throw deliveryFailed();
        }
        const channel: DeliveryChannel = facts.delivery_channel === 'PHONE' ? 'SMS' : 'EMAIL';
        try {
          grant = await grants.issue(handle, {
            principal: { type: 'VENDOR', id: accountId },
            purpose: 'VENDOR_CREDENTIAL_SETUP',
            issuedBy: actor,
            delivery: {
              kind: 'SETUP_GRANT',
              channel,
              destination: facts.delivery_destination,
              link: setupLink,
              accountIdentifier: relocked.row.account_identifier,
            },
          });
        } catch (error) {
          if (error instanceof DeliveryNotQueueableError) throw deliveryFailed();
          throw error;
        }
        await audit.write(handle, {
          code: 'auth.setup_grant.issued',
          enhanced: false,
          outcome: 'SUCCEEDED',
          object: { type: 'SetupGrant', id: grant.grant.id },
          responsibleHubId: before.view.responsible_hub_id,
          relatedIds: { principal_id: accountId, issued_by: actor },
          detail: { purpose: 'VENDOR_CREDENTIAL_SETUP', channel, principal_type: 'VENDOR' },
        });
      }

      const after = await this.#lockedOrganization(handle, id, facts, false);
      await audit.write(handle, {
        code: body.approved ? 'vendor.organization.approved' : 'vendor.organization.rejected',
        enhanced: true,
        outcome: 'SUCCEEDED',
        object: { type: 'VendorOrganization', id },
        responsibleHubId: before.view.responsible_hub_id,
        vendorOrganizationId: id,
        previousState: 'PENDING_SENIOR_OPS_REVIEW',
        resultingState: body.approved ? 'ACTIVE' : 'REJECTED',
        ...(reason === undefined ? {} : { note: reason }),
        // The change the event records, as values and never an address: the status, the decider and, on an approval, the kind of channel the approver chose.
        beforeAfter: {
          operational_status: {
            before: 'PENDING_SENIOR_OPS_REVIEW',
            after: body.approved ? 'ACTIVE' : 'REJECTED',
          },
          decided_by: { before: null, after: actor },
          ...(body.approved && chosen !== undefined
            ? { delivery_channel: { before: null, after: chosen } }
            : {}),
        },
        relatedIds: {
          created_by: before.view.created_by,
          decided_by: actor,
          vendor_account_id: accountId,
          ...(grant === undefined ? {} : { setup_grant_id: grant.grant.id }),
        },
        detail: {
          decider_is_maker: decidesItsOwn,
          ...(body.approved && chosen !== undefined ? { delivery_channel: chosen } : {}),
        },
      });
      return { organization: after.view };
    });
  }

  /** The organisation read again under the locks the decision holds, with the credential's indicators the account's lock gave and the two officers named. */
  async #lockedOrganization(
    handle: TransactionHandle,
    id: string,
    facts: LockedVendorFacts,
    lock = true,
  ): Promise<{ readonly view: VendorOrganizationView; readonly etag: string }> {
    // The row is locked once, before the decision; read again after it (`lock` false) it is the caller's own change, which the decision's policy (an application that awaits review) no longer admits to a lock.
    const found = await transactionOf(handle).execute(
      lock
        ? sql`select ${ORGANIZATION_COLUMNS} from ${ORGANIZATION_SOURCE} where o.id = ${id}::uuid for no key update of o`
        : sql`select ${ORGANIZATION_COLUMNS} from ${ORGANIZATION_SOURCE} where o.id = ${id}::uuid`,
    );
    const base = found.rows[0] as unknown as OrganizationBase | undefined;
    if (base === undefined) throw ApiException.of(ErrorCode.NotFound, 'Not found');
    const names = await namesOf(handle, [id]);
    const view = viewOf(
      withFacts(base, {
        has_recovery_phone: facts.has_recovery_phone,
        has_recovery_email: facts.has_recovery_email,
        delivery_channel: facts.delivery_channel,
      }),
      names,
    );
    return { view, etag: vendorOrganizationEtagOf(view) };
  }

  /**
   * `getVendorOrganization` (`vendor.read`, at the caller's scope): the application with the version a decision takes. **The record is found through its account**, so that the
   * account's policy, which holds the hub of the grant, is the scope; the guard has told a record outside the hubs (`HUB_SCOPE_VIOLATION`) from one that does not exist (`NOT_FOUND`)
   * before this runs, and one that has gone since is `NOT_FOUND` here. The credential gives its three indicators through `melarc.vendor_credential_facts`, in the same snapshot, and
   * **an organisation read without them is a fault of the read**, never a guess. The two officers are named; no address, no secret and no link is read.
   */
  async get(
    authorized: AuthorizedRequest,
    correlationId: string,
    id: string,
  ): Promise<{ readonly organization: VendorOrganizationView; readonly etag: string }> {
    return this.#options.runner.read(
      authorized,
      correlationId,
      async (handle) => {
        const found = await transactionOf(handle).execute(
          sql`select ${ORGANIZATION_COLUMNS} from ${ORGANIZATION_SOURCE} where o.id = ${id}::uuid`,
        );
        const base = found.rows[0] as unknown as OrganizationBase | undefined;
        if (base === undefined) return this.#refuseUnseen(handle, authorized, id);
        if (base.responsible_hub_id !== (await this.#primaryHubOf(handle, authorized))) {
          await this.#options.audit.write(handle, {
            code: 'auth.hub_boundary.crossed',
            enhanced: true,
            outcome: 'SUCCEEDED',
            object: { type: 'VendorOrganization', id: base.id },
            responsibleHubId: base.responsible_hub_id,
          });
        }
        const [organization] = await this.#viewsOf(handle, [base]);
        if (organization === undefined) throw new Error('An organisation was read and not shown');
        return { organization, etag: vendorOrganizationEtagOf(organization) };
      },
      ONE_SNAPSHOT,
    );
  }

  /**
   * `listVendorOrganizations` (`vendor.read`, at the caller's scope): the applications of the hubs of the grant, **oldest first** (the moment of creation, then the identifier), in
   * pages of an opaque position. `operational_status` asks for one status, `hub_id` narrows and never widens (a hub outside the grant is an empty page answered with no statement,
   * `AC-HUBF-13`), `q` matches the legal name, the trading name or the account identifier as text. The rows are read through the accounts, so the scope is the account's policy.
   */
  async list(
    authorized: AuthorizedRequest,
    correlationId: string,
    filter: VendorOrganizationFilter,
  ): Promise<{
    readonly items: readonly VendorOrganizationView[];
    readonly next_page_token: string | null;
  }> {
    const size = filter.pageSize ?? DEFAULT_PAGE_SIZE;
    if (!Number.isInteger(size) || size < 1 || size > MAX_PAGE_SIZE) {
      throw invalidQuery('page_size', 'range');
    }
    const search = filter.q?.trim() ?? '';
    if (search.length > MAX_SEARCH_LENGTH) throw invalidQuery('q', 'maxLength');
    if (filter.hubId !== undefined && !isUuid(filter.hubId)) throw invalidQuery('hub_id', 'format');
    const after = filter.pageToken === undefined ? undefined : decodePageToken(filter.pageToken);
    if (filter.pageToken !== undefined && after === undefined)
      throw invalidQuery('page_token', 'format');
    if (filter.hubId !== undefined && hubOutsideStaffGrant(authorized, filter.hubId)) {
      return { items: [], next_page_token: null };
    }

    const status = filter.status ?? null;
    const hub = filter.hubId ?? null;
    const pattern = search === '' ? null : `%${literal(search)}%`;
    const afterMoment = after?.createdAt ?? null;
    const afterId = after?.id ?? null;
    return this.#options.runner.read(
      authorized,
      correlationId,
      async (handle) => {
        const result = await transactionOf(handle).execute(sql`
        select ${ORGANIZATION_COLUMNS} from ${ORGANIZATION_SOURCE}
         where (${status}::text is null or o.operational_status = ${status}::text)
           and (${hub}::uuid is null or o.responsible_hub_id = ${hub}::uuid)
           and (${pattern}::text is null or o.legal_name ilike ${pattern}::text escape '\\'
                or o.trading_name ilike ${pattern}::text escape '\\' or a.account_identifier ilike ${pattern}::text escape '\\')
           and (${afterMoment}::timestamptz is null or (o.created_at, o.id) > (${afterMoment}::timestamptz, ${afterId}::uuid))
         order by o.created_at, o.id
         limit ${size + 1}`);
        const read = result.rows as unknown as OrganizationBase[];
        const page = read.slice(0, size);
        // The hubs the rows of the page represent and that are not the actor's own: one bounded event for each, naming the hub and the operation.
        const baseline = await this.#primaryHubOf(handle, authorized);
        const foreign = [
          ...new Set(page.map((row) => row.responsible_hub_id).filter((each) => each !== baseline)),
        ].toSorted();
        for (const hubId of foreign) {
          await this.#options.audit.write(handle, {
            code: 'auth.hub_boundary.crossed',
            enhanced: true,
            outcome: 'SUCCEEDED',
            object: { type: 'HUB', id: hubId },
            responsibleHubId: hubId,
            relatedIds: { operation_id: 'listVendorOrganizations' },
          });
        }
        const last = page.at(-1);
        return {
          items: await this.#viewsOf(handle, page),
          next_page_token:
            read.length > size && last?.created_at_text !== undefined
              ? encodePageToken({ createdAt: last.created_at_text, id: last.id })
              : null,
        };
      },
      ONE_SNAPSHOT,
    );
  }

  /**
   * What an organisation the scoped statement did not find is told as: **the hub axis is informative on a read** (the guard's rule, by the Product Owner's decision), so one that exists in a hub
   * the grant does not reach is `HUB_SCOPE_VIOLATION` and one that does not exist is `NOT_FOUND`; **the decision is refused `PERMISSION_DENIED` for an application of another hub** (`AC-VENDOR-13`, the correction batch of 29 November 2026). The guard cannot tell them apart for this entity, because the organisation's read policies
   * name keys and no hub (migration 0034) and every organisation is visible to it; the statement is scoped through the account, and its miss is judged here.
   */
  async #refuseUnseen(
    handle: TransactionHandle,
    authorized: AuthorizedRequest,
    id: string,
    act: 'read' | 'decision' = 'read',
  ): Promise<never> {
    const exists = await transactionOf(handle).execute(
      sql`select responsible_hub_id from vendor_organization where id = ${id}::uuid`,
    );
    const hub = (exists.rows[0] as { responsible_hub_id: string } | undefined)?.responsible_hub_id;
    if (hub !== undefined && !scopeIncludesHub(authorized.scope, hub)) {
      // The decision of another hub's application is refused as the approval's own-hub rule says (`AC-VENDOR-13`: PERMISSION_DENIED); the authorized staff read keeps the informative axis.
      if (act === 'decision') {
        throw ApiException.of(
          ErrorCode.PermissionDenied,
          'The application is decided by an approver of its hub',
        );
      }
      throw ApiException.of(ErrorCode.HubScopeViolation, 'The record is outside your hubs');
    }
    throw ApiException.of(ErrorCode.NotFound, 'Not found');
  }

  /** The views of the rows read, with the credential's indicators and the two officers' names, in one snapshot (a read at `REPEATABLE READ` under `vendor.read`). */
  async #viewsOf(
    handle: TransactionHandle,
    rows: readonly OrganizationBase[],
  ): Promise<VendorOrganizationView[]> {
    const facts = await credentialFactsOf(
      handle,
      rows.map((row) => row.vendor_account_id),
    );
    const names = await namesOf(
      handle,
      rows.map((row) => row.id),
    );
    return rows.map((row) => {
      const each = facts.get(row.vendor_account_id);
      if (each === undefined) {
        throw new Error('A vendor organisation was read and the facts of its credential were not');
      }
      return viewOf(withFacts(row, each), names);
    });
  }

  /** The actor's primary hub, read from the actor's own row (which its own context may always read): the baseline of a crossing. */
  async #primaryHubOf(
    handle: TransactionHandle,
    authorized: AuthorizedRequest,
  ): Promise<string | null> {
    const own = await transactionOf(handle).execute(
      sql`select primary_hub_id from staff_identity where id = ${authorized.session.principalId}::uuid`,
    );
    return (own.rows[0] as { primary_hub_id: string | null } | undefined)?.primary_hub_id ?? null;
  }
}
