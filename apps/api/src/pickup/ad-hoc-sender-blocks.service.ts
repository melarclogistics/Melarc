import { sql } from 'drizzle-orm';

import { randomUUIDv7 } from '../platform/auth/crypto/uuid-v7.js';
import type { AuditWriter } from '../platform/auth/ports/audit-writer.port.js';
import type { Clock } from '../platform/auth/ports/clock.port.js';
import type { IdempotencyStore } from '../platform/auth/ports/idempotency-store.port.js';
import type { TransactionHandle } from '../platform/auth/ports/unit-of-work.port.js';
import type { AuthorizedRequest } from '../platform/authorization/authorized-request.js';
import { scopeIncludesHub } from '../platform/authorization/effective-scope.js';
import type { OperationRunner } from '../platform/authorization/operation-runner.js';
import { meetsTier } from '../platform/authorization/tier-policy.js';
import { serverErrorIn } from '../platform/database/database-failures.js';
import { timestampOf } from '../platform/database/timestamps.js';
import { isUuid } from '../platform/database/transaction-context.js';
import { transactionOf } from '../platform/database/transaction-handle.js';
import { ApiException } from '../platform/http/api-exception.js';
import { ErrorCode } from '../platform/http/error-codes.js';
import { isIdempotencyKey } from '../platform/idempotency/idempotency-scope.js';
import { decodePageToken, encodePageToken } from '../staff/staff-identity-page-token.js';
import { DEFAULT_PAGE_SIZE, MAX_PAGE_SIZE } from '../staff/staff-identity-schemas.js';
import { checkedNote } from '../staff/staff-note.js';
import type { AdHocBlockScope } from './ad-hoc-sender-block.schema.js';

export interface AdHocSenderBlocksOptions {
  readonly runner: OperationRunner;
  readonly audit: AuditWriter;
  readonly idempotency: IdempotencyStore;
  readonly clock: Clock;
}

/** What `blockAdHocSender` takes (`AdHocSenderBlockCreate`): the reach, stated, the hub where it is a hub's, the grounds and the reason. */
export interface BlockAdHocSenderRequest {
  readonly scope: AdHocBlockScope;
  readonly hub_id?: string;
  readonly grounds: string;
  readonly reason: string;
}

/** A block as the answers give it (`AdHocSenderBlock`). */
export interface AdHocSenderBlockView {
  readonly id: string;
  readonly ad_hoc_sender_id: string;
  readonly scope: AdHocBlockScope;
  readonly hub_id: string | null;
  readonly grounds: string;
  readonly reason: string;
  readonly created_by: string;
  readonly created_at: string;
  readonly standing: 'ACTIVE' | 'LIFTED';
  readonly lifted_by: string | null;
  readonly lifted_at: string | null;
  readonly lift_reason: string | null;
}

interface BlockRow {
  readonly id: string;
  readonly ad_hoc_sender_id: string;
  readonly scope: string;
  readonly hub_id: string | null;
  readonly grounds: string;
  readonly reason: string;
  readonly created_by: string;
  readonly created_tier: string;
  readonly created_at: Date | string;
  readonly created_at_text: string;
  readonly lifted_by: string | null;
  readonly lifted_at: Date | string | null;
  readonly lift_reason: string | null;
}

const COLUMNS = sql`b.id, b.ad_hoc_sender_id, b.scope, b.hub_id, b.grounds, b.reason, b.created_by, b.created_tier, b.created_at, b.created_at::text as created_at_text, b.lifted_by, b.lifted_at, b.lift_reason`;
const ONE_SNAPSHOT = { isolation: 'REPEATABLE READ' } as const;
const OPERATION_BLOCK = 'blockAdHocSender';
const OPERATION_LIFT = 'liftAdHocSenderBlock';

const invalid = (location: 'query' | 'header', pointer: string, rule: string): ApiException =>
  new ApiException(ErrorCode.ValidationFailed, 400, 'The request is not valid', {
    violations: [{ in: location, pointer, rule }],
  });

const viewOf = (row: BlockRow): AdHocSenderBlockView => {
  if (row.scope !== 'HUB_LOCAL' && row.scope !== 'PLATFORM_WIDE') {
    throw new Error('A block on a sender was read with a reach the table does not allow');
  }
  return {
    id: row.id,
    ad_hoc_sender_id: row.ad_hoc_sender_id,
    scope: row.scope,
    hub_id: row.hub_id,
    grounds: row.grounds,
    reason: row.reason,
    created_by: row.created_by,
    created_at: timestampOf(row.created_at).toISOString(),
    standing: row.lifted_at === null ? 'ACTIVE' : 'LIFTED',
    lifted_by: row.lifted_by,
    lifted_at: row.lifted_at === null ? null : timestampOf(row.lifted_at).toISOString(),
    lift_reason: row.lift_reason,
  };
};

/** The tier of the grant that authorizes the act: a Platform Admin acts at `P`, a Senior Ops at `S` (the one rule of the suspension's lift, for the lift of a block). */
const tierOf = (authorized: AuthorizedRequest): 'S' | 'P' =>
  meetsTier(authorized.grant?.tier ?? null, 'P') ? 'P' : 'S';

/**
 * Blocking an ad-hoc sender and lifting the block (SLICE-008, D-08-09; the Product Owner's approval of the design on 9 December 2026; domain-model.md section 6.9; `MSC-DEC-258`, `MSC-DEC-296`; security-test-matrix.md
 * family R). A block attaches to the sender, whose identity is the verified phone, and **stops a new booking and nothing already booked** (`createPickupRequest`, `SENDER_NOT_ELIGIBLE`, the sender told nothing).
 *
 * - **`blockAdHocSender`** (`vendor.sender_block.create`): **a hub's Senior Ops blocks the sender in its own hub (`HUB_LOCAL`, naming the hub) and a Platform Admin everywhere (`PLATFORM_WIDE`, naming none)**: the reach is
 *   stated, never inferred, and the other pairing is `PERMISSION_DENIED` (`GBT-R4`), judged before anything of the sender is read. One of §29.6's four grounds and a mandatory reason. **One block is active for a
 *   sender and a reach** (`STATE_CONFLICT`). One event, enhanced when platform-wide (`GBT-R5`); an `Idempotency-Key` makes a retry one block.
 * - **`liftAdHocSenderBlock`** (`vendor.sender_block.lift`): **symmetric or higher**, as the lift of a suspension is: a hub's Senior Ops lifts a block of its hub, a Platform Admin any and alone a platform-wide one
 *   (`INSUFFICIENT_AUTHORITY`); a block the caller may not read is not found. A mandatory reason; the lifted block stays on the record, and lifting it again is `STATE_CONFLICT`.
 * - **`listAdHocSenderBlocks`** (`vendor.read`): the blocks of one sender the caller may read, **read follows reach** (the policy shows a hub-local block to the staff of its hub and to an all-hub reader, a platform-wide one
 *   to any staff reader of vendors), active and lifted, oldest first.
 */
export class AdHocSenderBlocksService {
  readonly #options: AdHocSenderBlocksOptions;

  constructor(options: AdHocSenderBlocksOptions) {
    this.#options = options;
  }

  async list(
    authorized: AuthorizedRequest,
    correlationId: string,
    senderId: string,
    paging: { readonly pageSize?: number; readonly pageToken?: string },
  ): Promise<{
    readonly items: readonly AdHocSenderBlockView[];
    readonly next_page_token: string | null;
  }> {
    const size = paging.pageSize ?? DEFAULT_PAGE_SIZE;
    if (!Number.isInteger(size) || size < 1 || size > MAX_PAGE_SIZE) {
      throw invalid('query', '/page_size', 'range');
    }
    const after = paging.pageToken === undefined ? undefined : decodePageToken(paging.pageToken);
    if (paging.pageToken !== undefined && after === undefined) {
      throw invalid('query', '/page_token', 'format');
    }
    const afterMoment = after?.createdAt ?? null;
    const afterId = after?.id ?? null;
    return this.#options.runner.read(
      authorized,
      correlationId,
      async (handle) => {
        await this.#senderExists(handle, senderId);
        const result = await transactionOf(handle).execute(sql`
          select ${COLUMNS} from ad_hoc_sender_block b
           where b.ad_hoc_sender_id = ${senderId}::uuid
             and (${afterMoment}::timestamptz is null or (b.created_at, b.id) > (${afterMoment}::timestamptz, ${afterId}::uuid))
           order by b.created_at, b.id
           limit ${size + 1}`);
        const read = result.rows as unknown as BlockRow[];
        const page = read.slice(0, size);
        const last = page.at(-1);
        return {
          items: page.map(viewOf),
          next_page_token:
            read.length > size && last !== undefined
              ? encodePageToken({ createdAt: last.created_at_text, id: last.id })
              : null,
        };
      },
      ONE_SNAPSHOT,
    );
  }

  async block(
    authorized: AuthorizedRequest,
    correlationId: string,
    senderId: string,
    request: {
      readonly body: BlockAdHocSenderRequest;
      readonly idempotencyKey: string;
      readonly fingerprint: string;
    },
  ): Promise<AdHocSenderBlockView> {
    const { body } = request;
    const reason = checkedNote(body.reason, 'reason');
    if (reason === undefined) {
      throw ApiException.of(ErrorCode.ReasonRequired, 'A block on a sender needs its reason');
    }
    if (!isIdempotencyKey(request.idempotencyKey)) {
      throw invalid('header', 'Idempotency-Key', 'format');
    }
    // **The reach is judged before anything of the sender is read** (`GBT-R4`): a Senior Ops blocks one hub of its grant, a Platform Admin the platform, and no other pairing is allowed.
    const tier = tierOf(authorized);
    const hub = body.hub_id;
    const allowed =
      body.scope === 'HUB_LOCAL'
        ? tier === 'S' && hub !== undefined && scopeIncludesHub(authorized.scope, hub)
        : tier === 'P' && hub === undefined;
    if (!allowed) {
      throw ApiException.of(
        ErrorCode.PermissionDenied,
        'A Senior Ops blocks a sender in a hub of its own grant, and a Platform Admin blocks it in every hub',
      );
    }
    const actor = authorized.session.principalId;
    const { runner, audit, idempotency, clock } = this.#options;

    return runner.mutate(authorized, correlationId, async (handle) => {
      const tx = transactionOf(handle);
      const scope = {
        principalType: authorized.session.principalType,
        principalId: actor,
        operationId: OPERATION_BLOCK,
        key: request.idempotencyKey,
      } as const;
      const begun = await idempotency.begin(handle, scope, request.fingerprint);
      if (begun.outcome === 'REPLAY') {
        return JSON.parse(
          Buffer.from(begun.response.body).toString('utf8'),
        ) as AdHocSenderBlockView;
      }
      if (begun.outcome === 'CONFLICT') {
        throw ApiException.of(
          ErrorCode.IdempotencyKeyConflict,
          'That Idempotency-Key was used with a different request',
        );
      }
      if (begun.outcome !== 'NEW')
        throw new Error('An idempotency record of this command is stranded');

      await this.#senderExists(handle, senderId);
      // One block is active for a sender and a reach: the caller reads every block of its own reach, so the check sees the one that matters; the unique indexes hold it for a race.
      const active = await tx.execute(sql`
        select 1 from ad_hoc_sender_block
         where ad_hoc_sender_id = ${senderId}::uuid and lifted_at is null and scope = ${body.scope}
           and hub_id is not distinct from ${hub ?? null}::uuid`);
      if (active.rows.length > 0) {
        throw ApiException.of(ErrorCode.StateConflict, 'The sender is already blocked there');
      }
      const id = randomUUIDv7(clock);
      let inserted;
      try {
        inserted = await tx.execute(sql`
          insert into ad_hoc_sender_block (id, ad_hoc_sender_id, scope, hub_id, grounds, reason, created_by, created_tier)
          values (${id}::uuid, ${senderId}::uuid, ${body.scope}, ${hub ?? null}::uuid, ${body.grounds}, ${reason}, ${actor}::uuid, ${tier})
          returning id, ad_hoc_sender_id, scope, hub_id, grounds, reason, created_by, created_tier, created_at, created_at::text as created_at_text, lifted_by, lifted_at, lift_reason`);
      } catch (error) {
        // A second block of one reach, made at the same moment: the unique index says so.
        if (serverErrorIn(error)?.code === '23505') {
          throw ApiException.of(ErrorCode.StateConflict, 'The sender is already blocked there');
        }
        throw error;
      }
      const view = viewOf(inserted.rows[0] as unknown as BlockRow);
      const wide = body.scope === 'PLATFORM_WIDE';
      await audit.write(handle, {
        code: 'vendor.sender_block.created',
        enhanced: wide,
        enhancedBasis: wide ? 'PLATFORM_WIDE' : 'LOCAL',
        outcome: 'SUCCEEDED',
        object: { type: 'AdHocSenderBlock', id },
        ...(hub === undefined ? {} : { responsibleHubId: hub }),
        resultingState: 'ACTIVE',
        note: reason,
        beforeAfter: { standing: { before: null, after: 'ACTIVE' } },
        relatedIds: { ad_hoc_sender_id: senderId },
        detail: {
          scope: body.scope,
          grounds: body.grounds,
          ...(hub === undefined ? {} : { hub_id: hub }),
        },
      });
      await idempotency.complete(handle, scope, {
        status: 201,
        body: new TextEncoder().encode(JSON.stringify(view)),
      });
      return view;
    });
  }

  async lift(
    authorized: AuthorizedRequest,
    correlationId: string,
    id: string,
    request: {
      readonly body: { readonly reason: string };
      readonly idempotencyKey: string;
      readonly fingerprint: string;
    },
  ): Promise<AdHocSenderBlockView> {
    const reason = checkedNote(request.body.reason, 'reason');
    if (reason === undefined) {
      throw ApiException.of(ErrorCode.ReasonRequired, 'Lifting a block needs its reason');
    }
    if (!isIdempotencyKey(request.idempotencyKey)) {
      throw invalid('header', 'Idempotency-Key', 'format');
    }
    const actor = authorized.session.principalId;
    const tier = tierOf(authorized);
    const { runner, audit, idempotency } = this.#options;

    return runner.mutate(authorized, correlationId, async (handle) => {
      const tx = transactionOf(handle);
      const scope = {
        principalType: authorized.session.principalType,
        principalId: actor,
        operationId: OPERATION_LIFT,
        key: request.idempotencyKey,
      } as const;
      const begun = await idempotency.begin(handle, scope, request.fingerprint);
      if (begun.outcome === 'REPLAY') {
        return JSON.parse(
          Buffer.from(begun.response.body).toString('utf8'),
        ) as AdHocSenderBlockView;
      }
      if (begun.outcome === 'CONFLICT') {
        throw ApiException.of(
          ErrorCode.IdempotencyKeyConflict,
          'That Idempotency-Key was used with a different request',
        );
      }
      if (begun.outcome !== 'NEW')
        throw new Error('An idempotency record of this command is stranded');

      if (!isUuid(id)) throw ApiException.of(ErrorCode.NotFound, 'Not found');
      // Read first, as the policy shows a block to the staff its reach reaches alone: another hub's is not found, and a lifted one is told as the state it is in.
      const found = await tx.execute(
        sql`select ${COLUMNS} from ad_hoc_sender_block b where b.id = ${id}::uuid`,
      );
      const before = found.rows[0] as unknown as BlockRow | undefined;
      if (before === undefined) throw ApiException.of(ErrorCode.NotFound, 'Not found');
      if (before.lifted_at !== null) {
        throw ApiException.of(ErrorCode.StateConflict, 'The block is already lifted');
      }
      // Symmetric or higher: a block a Platform Admin made is lifted by a Platform Admin alone.
      if (before.created_tier === 'P' && tier !== 'P') {
        throw ApiException.of(
          ErrorCode.InsufficientAuthority,
          'This block was made by a higher authority, so only that authority can lift it',
        );
      }
      const lifted = await tx.execute(sql`
        update ad_hoc_sender_block
           set lifted_by = ${actor}::uuid, lifted_tier = ${tier}, lifted_at = clock_timestamp(), lift_reason = ${reason}
         where id = ${id}::uuid and lifted_at is null`);
      if (lifted.rowCount !== 1) {
        throw ApiException.of(ErrorCode.StateConflict, 'The block is already lifted');
      }
      const reread = await tx.execute(
        sql`select ${COLUMNS} from ad_hoc_sender_block b where b.id = ${id}::uuid`,
      );
      const view = viewOf(reread.rows[0] as unknown as BlockRow);
      const wide = before.scope === 'PLATFORM_WIDE';
      await audit.write(handle, {
        code: 'vendor.sender_block.lifted',
        enhanced: wide,
        enhancedBasis: wide ? 'PLATFORM_WIDE' : 'LOCAL',
        outcome: 'SUCCEEDED',
        object: { type: 'AdHocSenderBlock', id },
        ...(before.hub_id === null ? {} : { responsibleHubId: before.hub_id }),
        previousState: 'ACTIVE',
        resultingState: 'LIFTED',
        note: reason,
        beforeAfter: { standing: { before: 'ACTIVE', after: 'LIFTED' } },
        relatedIds: { ad_hoc_sender_id: before.ad_hoc_sender_id, blocked_by: before.created_by },
        detail: { scope: before.scope, created_tier: before.created_tier, lifted_tier: tier },
      });
      await idempotency.complete(handle, scope, {
        status: 200,
        body: new TextEncoder().encode(JSON.stringify(view)),
      });
      return view;
    });
  }

  /** The sender, which must exist (`NOT_FOUND`): a sender is global, and the key of every act here reads one. */
  async #senderExists(handle: TransactionHandle, id: string): Promise<void> {
    if (!isUuid(id)) throw ApiException.of(ErrorCode.NotFound, 'Not found');
    const found = await transactionOf(handle).execute(
      sql`select id from ad_hoc_sender where id = ${id}::uuid`,
    );
    if (found.rows.length !== 1) throw ApiException.of(ErrorCode.NotFound, 'Not found');
  }
}
