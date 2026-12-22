import { sql } from 'drizzle-orm';

import { randomUUIDv7 } from '../platform/auth/crypto/uuid-v7.js';
import type { Clock } from '../platform/auth/ports/clock.port.js';
import type { IdempotencyStore } from '../platform/auth/ports/idempotency-store.port.js';
import type { TransactionHandle } from '../platform/auth/ports/unit-of-work.port.js';
import type { AuthorizedRequest } from '../platform/authorization/authorized-request.js';
import type { OperationRunner } from '../platform/authorization/operation-runner.js';
import { isUuid } from '../platform/database/transaction-context.js';
import { transactionOf } from '../platform/database/transaction-handle.js';
import { ApiException } from '../platform/http/api-exception.js';
import { ErrorCode } from '../platform/http/error-codes.js';
import { isIdempotencyKey } from '../platform/idempotency/idempotency-scope.js';
import { normalisePhone } from '../platform/lookup/normalise-phone.js';
import {
  beginCommand,
  completeCommand,
  invalid,
  notFound,
  refusalOfPlan,
  screenedText,
} from './delivery-run-commands.js';
import type { ORDER_CONTACT_PURPOSES, ORDER_CONTACT_SOURCES } from './order-contact.schema.js';

const ADD = 'addOrderContact';

export interface OrderContactBody {
  readonly purpose: (typeof ORDER_CONTACT_PURPOSES)[number];
  readonly phone: string;
  readonly name?: string;
  readonly source: (typeof ORDER_CONTACT_SOURCES)[number];
  readonly delivery_date?: string;
  /** The sender's recorded instruction this contact applies (SLICE-002, B3), by an officer. */
  readonly instruction_id?: string;
}

export interface OrderContactView {
  readonly id: string;
  readonly purpose: string;
  readonly name: string | null;
  readonly phone: string;
  readonly source: string;
  readonly recorded_by_type: string;
  readonly recorded_at: string;
  readonly state: string;
  readonly ended_at: string | null;
  readonly reconfirmed_for_date: boolean;
}

export interface OrderContactCreated {
  readonly contact: OrderContactView;
  readonly created: boolean;
  readonly reconfirmed_only: boolean;
}

export interface OrderContactList {
  readonly items: readonly OrderContactView[];
  readonly delivery_date: string;
}

export interface OrderContactsOptions {
  readonly runner: Pick<OperationRunner, 'mutate' | 'read'>;
  readonly idempotency: IdempotencyStore;
  readonly clock: Clock;
}

/** A row of `melarc.list_order_contacts`: the day the answer is about, then a contact (a parcel with no contact is one row with no contact in it). */
interface ListRow {
  readonly out_day: string | Date;
  readonly out_id: string | null;
  readonly out_purpose: string | null;
  readonly out_name: string | null;
  readonly out_phone: string | null;
  readonly out_source: string | null;
  readonly out_recorded_by_type: string | null;
  readonly out_recorded_at: string | Date | null;
  readonly out_state: string | null;
  readonly out_ended_at: string | Date | null;
  readonly out_reconfirmed: boolean;
}

const instant = (value: string | Date): string =>
  (value instanceof Date ? value : new Date(value)).toISOString();

/** A date as the database means it (the driver may hand a date over as an instant at local midnight). */
const dayOf = (value: string | Date): string =>
  typeof value === 'string'
    ? value.slice(0, 10)
    : `${String(value.getFullYear()).padStart(4, '0')}-${String(value.getMonth() + 1).padStart(2, '0')}-${String(value.getDate()).padStart(2, '0')}`;

const viewOf = (row: ListRow): OrderContactView | null =>
  row.out_id === null ||
  row.out_purpose === null ||
  row.out_phone === null ||
  row.out_source === null ||
  row.out_recorded_by_type === null ||
  row.out_recorded_at === null ||
  row.out_state === null
    ? null
    : {
        id: row.out_id,
        purpose: row.out_purpose,
        name: row.out_name,
        phone: row.out_phone,
        source: row.out_source,
        recorded_by_type: row.out_recorded_by_type,
        recorded_at: instant(row.out_recorded_at),
        state: row.out_state,
        ended_at: row.out_ended_at === null ? null : instant(row.out_ended_at),
        reconfirmed_for_date: row.out_reconfirmed,
      };

/**
 * The contacts of a parcel (openapi.yaml `addOrderContact`, `listOrderContacts`, `endOrderContact`; SLICE-002, task B7; D-02-47; R1 section 1.5, R2 section 2.4, R5 section 5.2). The database judges and
 * writes each act in one transaction (migration 0218); this authorises (the call's key, the parcel's hub or the call the rider holds), screens the number and the name, keeps the request under
 * its key where it has one, and answers. **A contact is another way to reach someone about this parcel and redirects nothing**: not the delivery code (the recorded recipient number alone
 * receives it), not the place, not a price. The number appears in no event and no log.
 */
export class OrderContacts {
  readonly #options: OrderContactsOptions;

  constructor(options: OrderContactsOptions) {
    this.#options = options;
  }

  async add(
    authorized: AuthorizedRequest,
    correlationId: string,
    orderId: string,
    request: {
      readonly body: OrderContactBody;
      readonly idempotencyKey: string;
      readonly fingerprint: string;
    },
  ): Promise<OrderContactCreated> {
    const { runner, idempotency, clock } = this.#options;
    const kind = authorized.session.principalType;
    if (kind !== 'STAFF' && kind !== 'RIDER') {
      throw ApiException.of(ErrorCode.PermissionDenied, 'Not permitted');
    }
    if (!isIdempotencyKey(request.idempotencyKey)) {
      throw invalid('header', 'Idempotency-Key', 'format');
    }
    if (!isUuid(orderId)) throw notFound();
    const { body } = request;
    const phone = normalisePhone(body.phone);
    if (phone === undefined) throw invalid('body', '/phone', 'number');
    const name = screenedText(body.name, '/name') ?? null;
    const id = randomUUIDv7(clock);
    return runner.mutate(authorized, correlationId, async (handle) => {
      const scope = {
        principalType: kind,
        principalId: authorized.session.principalId.toLowerCase(),
        operationId: ADD,
        key: request.idempotencyKey,
      } as const;
      const replay = await beginCommand<{ readonly contact_id: string; readonly created: boolean }>(
        idempotency,
        handle,
        scope,
        request.fingerprint,
      );
      const asked = async (contact: string, created: boolean, reconfirmedOnly: boolean) => {
        const listed = await this.#list(handle, orderId, body.delivery_date);
        const found = listed.items.find((each) => each.id === contact);
        if (found === undefined) throw new Error('A contact that was written could not be read');
        return { contact: found, created, reconfirmed_only: reconfirmedOnly };
      };
      // A retry is told what the first request was told, the contact as it is read now.
      if (replay !== undefined) return asked(replay.contact_id, replay.created, !replay.created);
      let written:
        { out_contact: string; out_created: boolean; out_reconfirmed: boolean } | undefined;
      try {
        const result = await transactionOf(handle).execute(sql`
          select out_contact, out_created, out_reconfirmed from melarc.add_order_contact(
            ${id}::uuid, ${orderId.toLowerCase()}::uuid, ${body.purpose}, ${phone}, ${body.phone.trim()}, ${name}, ${body.source}, ${body.delivery_date ?? null}::date)`);
        written = result.rows[0] as unknown as typeof written;
      } catch (error) {
        throw refusalOfPlan(error, [], '/purpose');
      }
      if (written === undefined) throw new Error('The contact gave no answer');
      // A sender's instruction is applied by this act or not at all: a refusal takes the contact back with it.
      if (body.instruction_id !== undefined) {
        if (kind !== 'STAFF') {
          throw ApiException.of(
            ErrorCode.InsufficientAuthority,
            'An instruction is applied by Ops',
          );
        }
        try {
          await transactionOf(handle).execute(
            sql`select melarc.apply_contact_instruction(${body.instruction_id.toLowerCase()}::uuid, ${orderId.toLowerCase()}::uuid, ${written.out_contact}::uuid)`,
          );
        } catch (error) {
          throw refusalOfPlan(error, [], '/instruction_id');
        }
      }
      const answer = await asked(written.out_contact, written.out_created, !written.out_created);
      await completeCommand(idempotency, handle, scope, 201, {
        contact_id: written.out_contact,
        created: written.out_created,
      });
      return answer;
    });
  }

  async list(
    authorized: AuthorizedRequest,
    correlationId: string,
    orderId: string,
    deliveryDate: string | undefined,
  ): Promise<OrderContactList> {
    const kind = authorized.session.principalType;
    if (kind !== 'STAFF' && kind !== 'RIDER') {
      throw ApiException.of(ErrorCode.PermissionDenied, 'Not permitted');
    }
    if (!isUuid(orderId)) throw notFound();
    return this.#options.runner.read(authorized, correlationId, (handle) =>
      this.#list(handle, orderId, deliveryDate),
    );
  }

  /** `confirmOrderContact`: today's confirmation of a stored contact, without its number typed again (an officer, or the rider that holds the parcel's call). */
  async confirm(
    authorized: AuthorizedRequest,
    correlationId: string,
    orderId: string,
    contactId: string,
  ): Promise<OrderContactView> {
    const kind = authorized.session.principalType;
    if (kind !== 'STAFF' && kind !== 'RIDER') {
      throw ApiException.of(ErrorCode.PermissionDenied, 'Not permitted');
    }
    if (!isUuid(orderId) || !isUuid(contactId)) throw notFound();
    return this.#options.runner.mutate(authorized, correlationId, async (handle) => {
      try {
        await transactionOf(handle).execute(
          sql`select melarc.confirm_order_contact(${orderId.toLowerCase()}::uuid, ${contactId.toLowerCase()}::uuid)`,
        );
      } catch (error) {
        throw refusalOfPlan(error, [], '/contact_id');
      }
      const listed = await this.#list(handle, orderId, undefined);
      const found = listed.items.find((each) => each.id === contactId.toLowerCase());
      if (found === undefined) throw new Error('A contact that was confirmed could not be read');
      return found;
    });
  }

  async end(
    authorized: AuthorizedRequest,
    correlationId: string,
    orderId: string,
    contactId: string,
  ): Promise<OrderContactView> {
    if (authorized.session.principalType !== 'STAFF') {
      throw ApiException.of(ErrorCode.PermissionDenied, 'Not permitted');
    }
    if (!isUuid(orderId) || !isUuid(contactId)) throw notFound();
    return this.#options.runner.mutate(authorized, correlationId, async (handle) => {
      try {
        await transactionOf(handle).execute(
          sql`select melarc.end_order_contact(${orderId.toLowerCase()}::uuid, ${contactId.toLowerCase()}::uuid)`,
        );
      } catch (error) {
        throw refusalOfPlan(error, [], '/contact_id');
      }
      const listed = await this.#list(handle, orderId, undefined);
      const found = listed.items.find((each) => each.id === contactId.toLowerCase());
      if (found === undefined) throw new Error('A contact that was ended could not be read');
      return found;
    });
  }

  async #list(
    handle: TransactionHandle,
    orderId: string,
    deliveryDate: string | undefined,
  ): Promise<OrderContactList> {
    const tx = transactionOf(handle);
    let rows: ListRow[];
    try {
      const result = await tx.execute(sql`
        select * from melarc.list_order_contacts(${orderId.toLowerCase()}::uuid, ${deliveryDate ?? null}::date)`);
      rows = result.rows as unknown as ListRow[];
    } catch (error) {
      throw refusalOfPlan(error, [], '/delivery_date');
    }
    const first = rows[0];
    if (first === undefined) throw new Error('The contacts of a parcel came back without the day');
    const items = rows.flatMap((row) => viewOf(row) ?? []);
    return { items, delivery_date: dayOf(first.out_day) };
  }
}
