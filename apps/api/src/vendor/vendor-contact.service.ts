import { sql } from 'drizzle-orm';

import type { AuditWriter } from '../platform/auth/ports/audit-writer.port.js';
import type { TransactionHandle } from '../platform/auth/ports/unit-of-work.port.js';
import type { AuthorizedRequest } from '../platform/authorization/authorized-request.js';
import { scopeIncludesHub } from '../platform/authorization/effective-scope.js';
import type { OperationRunner } from '../platform/authorization/operation-runner.js';
import { transactionOf } from '../platform/database/transaction-handle.js';
import { ApiException } from '../platform/http/api-exception.js';
import { ErrorCode } from '../platform/http/error-codes.js';
import { checkedNote } from '../staff/staff-note.js';
import type { LockedVendorFacts } from './vendor-locked-account.js';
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

export interface VendorContactOptions {
  readonly runner: OperationRunner;
  readonly audit: AuditWriter;
}

/** What `correctVendorContact` takes (`VendorContactCorrection`): a value to set or `null` to remove, for each contact it names, and the reason. */
export interface CorrectVendorContactRequest {
  readonly contact_phone?: string | null;
  readonly contact_email?: string | null;
  readonly reason: string;
}

const stateConflict = (message: string): ApiException =>
  ApiException.of(ErrorCode.StateConflict, message);

const violation = (pointer: string, rule: string): ApiException =>
  new ApiException(ErrorCode.ValidationFailed, 400, 'The request is not valid', {
    violations: [{ in: 'body', pointer, rule }],
  });

/** The two contact fields, in the order of their names. */
const FIELDS = ['contact_email', 'contact_phone'] as const;
type Field = (typeof FIELDS)[number];

/**
 * The correction of a vendor's business contact (SLICE-008, D-08-15 (4); `vendor.contact.correct`: a hub's Senior Ops for an organisation of its own hub, a Platform Admin for any; the Product
 * Owner's decision of 6 December 2026 and his approval of the design on 9 December 2026). One transaction in the caller's own staff context, **under the account's lock** (as every act on the
 * account) and on the version the caller read (`If-Match`): a stale one is `STATE_CONFLICT` (the header is required: a request without it is refused before this runs, as `VALIDATION_FAILED`).
 *
 * - **Who and where.** The organisation is read with no hub clause and the act judges the hub itself, so that an organisation of another hub is `PERMISSION_DENIED` and one that does not exist is
 *   `NOT_FOUND` (as the suspension tells them); an officer without the key is refused by the guard before this runs.
 * - **When.** The organisation is `ACTIVE` or `SUSPENDED`: where its notices go. One that waits for its decision (the approver judges the application as written), one rejected and one
 *   terminated are `STATE_CONFLICT`; the table's guard holds the same for every writer.
 * - **What.** Each contact named is set or, with `null`, removed; the one not named stays. A request that changes nothing, or that would leave the vendor with no contact, is
 *   `VALIDATION_FAILED`: the first names the field it repeats, the second the field it removes. Nothing else of the organisation is written: not its name, its standing, its decision or the
 *   recovery channel of its sign-in (which this key cannot reach).
 * - **Why.** The reason is mandatory (`REASON_REQUIRED`), free text screened as every note is, and goes to the audit event with the **names** of the fields that changed and never their values: the event
 *   holds neither number. The vendor is not told, and neither is the previous contact.
 */
export class VendorContactService {
  readonly #options: VendorContactOptions;

  constructor(options: VendorContactOptions) {
    this.#options = options;
  }

  async correct(
    authorized: AuthorizedRequest,
    correlationId: string,
    id: string,
    ifMatch: string | undefined,
    body: CorrectVendorContactRequest,
  ): Promise<VendorOrganizationView> {
    const reason = checkedNote(body.reason, 'reason');
    if (reason === undefined) {
      throw ApiException.of(
        ErrorCode.ReasonRequired,
        'A correction of the contact needs its reason',
      );
    }
    const named = FIELDS.filter((field) => body[field] !== undefined);
    const { runner, audit } = this.#options;

    return runner.mutate(authorized, correlationId, async (handle) => {
      const tx = transactionOf(handle);
      const { hub, accountId } = await this.#locate(handle, authorized, id);
      const facts = await this.#lock(handle, accountId);
      const before = await this.#organization(handle, id, facts);
      if (!vendorOrganizationEtagMatches(ifMatch, before.etag)) {
        throw stateConflict('The vendor changed after it was read');
      }
      const status = before.view.operational_status;
      if (status !== 'ACTIVE' && status !== 'SUSPENDED') {
        throw stateConflict('The contact of a vendor is corrected while it is active or suspended');
      }

      const current: Record<Field, string | null> = {
        contact_email: before.view.contact_email,
        contact_phone: before.view.contact_phone,
      };
      const next: Record<Field, string | null> = { ...current };
      for (const field of named) next[field] = body[field] ?? null;
      const changed = named.filter((field) => next[field] !== current[field]);
      const first = named[0] ?? 'contact_phone';
      if (changed.length === 0) throw violation(`/${first}`, 'unchanged');
      if (next.contact_phone === null && next.contact_email === null) {
        const removed = changed[0] ?? first;
        throw violation(`/${removed}`, 'required');
      }

      const written = await tx.execute(sql`
        update vendor_organization
           set contact_phone = ${next.contact_phone}, contact_email = ${next.contact_email}
         where id = ${id}::uuid and operational_status in ('ACTIVE', 'SUSPENDED')`);
      if (written.rowCount !== 1) throw stateConflict('The vendor changed after it was read');

      const after = await this.#organization(handle, id, facts);
      await audit.write(handle, {
        code: 'vendor.organization.contact_corrected',
        enhanced: false,
        outcome: 'SUCCEEDED',
        object: { type: 'VendorOrganization', id },
        responsibleHubId: hub,
        vendorOrganizationId: id,
        note: reason,
        relatedIds: { vendor_account_id: accountId },
        // The names of the fields (a detail is a scalar: one text, in the order of the names) and never their values: the event holds neither number.
        detail: { fields_changed: changed.join(',') },
      });
      return after.view;
    });
  }

  /**
   * The organisation and the hub that answers for it, as the existence rule tells them: **one that does not exist is `NOT_FOUND` and one of another hub is `PERMISSION_DENIED`** (the key reads the
   * organisation with no hub clause and the act judges the hub itself, as the suspension's does).
   */
  async #locate(
    handle: TransactionHandle,
    authorized: AuthorizedRequest,
    id: string,
  ): Promise<{ readonly hub: string; readonly accountId: string }> {
    const tx = transactionOf(handle);
    const found = await tx.execute(
      sql`select responsible_hub_id from vendor_organization where id = ${id}::uuid`,
    );
    const hub = (found.rows[0] as { responsible_hub_id: string } | undefined)?.responsible_hub_id;
    if (hub === undefined) throw ApiException.of(ErrorCode.NotFound, 'Not found');
    if (!scopeIncludesHub(authorized.scope, hub)) {
      throw ApiException.of(
        ErrorCode.PermissionDenied,
        'The vendor is answered for by a hub your account does not work in',
      );
    }
    const account = await tx.execute(
      sql`select a.id as account_id from vendor_account a where a.vendor_organization_id = ${id}::uuid`,
    );
    const accountId = (account.rows[0] as { account_id: string } | undefined)?.account_id;
    if (accountId === undefined) throw ApiException.of(ErrorCode.NotFound, 'Not found');
    return { hub, accountId };
  }

  /**
   * Locks the account for the act and reads the credential's indicators under the lock (`melarc.vendor_locked_facts`, which admits this key since migration 0187, locks only an account the
   * caller's scope shows and binds the transaction to it): the version the caller read is compared with what the record is now, with the same indicators.
   */
  async #lock(handle: TransactionHandle, accountId: string): Promise<LockedVendorFacts> {
    const locked = await transactionOf(handle).execute(
      sql`select * from melarc.vendor_locked_facts(${accountId}::uuid)`,
    );
    const facts = locked.rows[0] as unknown as LockedVendorFacts | undefined;
    if (facts === undefined) throw ApiException.of(ErrorCode.NotFound, 'Not found');
    return facts;
  }

  /** The organisation as `getVendorOrganization` would answer it now, with the credential's indicators the account's lock gave: what `If-Match` is compared with. */
  async #organization(
    handle: TransactionHandle,
    id: string,
    facts: LockedVendorFacts,
  ): Promise<{ readonly view: VendorOrganizationView; readonly etag: string }> {
    const found = await transactionOf(handle).execute(
      sql`select ${ORGANIZATION_COLUMNS} from ${ORGANIZATION_SOURCE} where o.id = ${id}::uuid`,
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
}
