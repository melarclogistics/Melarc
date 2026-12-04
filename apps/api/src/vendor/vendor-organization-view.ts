import { createHash } from 'node:crypto';

import { sql } from 'drizzle-orm';

import type { TransactionHandle } from '../platform/auth/ports/unit-of-work.port.js';
import { transactionOf } from '../platform/database/transaction-handle.js';
import { timestampOf } from '../platform/database/timestamps.js';

/**
 * A vendor organisation as the application reads and writes it (`VendorOrganization`, contract 5.125.0; domain-model.md section 6.16): the application's own facts and,
 * of the credential, **whether** a recovery phone and a recovery email were registered and which kind the approver chose; **never an address, a secret, a token
 * or a link**. The two actors are named as a payer correction names its two (`created_by_name`, `decided_by_name`), read through one function
 * (`melarc.vendor_organization_names`) that gives a name for an identity the caller's own read of the organisation shows.
 */
export interface VendorOrganizationView {
  readonly id: string;
  readonly responsible_hub_id: string;
  readonly vendor_account_id: string;
  readonly legal_name: string;
  readonly trading_name: string | null;
  readonly contact_phone: string | null;
  readonly contact_email: string | null;
  readonly operational_status: string;
  readonly created_by: string;
  readonly created_by_name: string | null;
  readonly created_at: string;
  readonly decided_by: string | null;
  readonly decided_by_name: string | null;
  readonly decided_at: string | null;
  readonly decision_reason: string | null;
  readonly has_recovery_phone: boolean;
  readonly has_recovery_email: boolean;
  readonly delivery_channel: string | null;
}

/** What the statement reads of an organisation and its account: the facts of the credential are given apart, by `melarc.vendor_credential_facts` or `melarc.vendor_locked_facts`. */
export interface OrganizationBase {
  readonly id: string;
  readonly responsible_hub_id: string;
  readonly vendor_account_id: string;
  readonly legal_name: string;
  readonly trading_name: string | null;
  readonly contact_phone: string | null;
  readonly contact_email: string | null;
  readonly operational_status: string;
  readonly created_by: string;
  readonly created_at: Date | string;
  readonly decided_by: string | null;
  readonly decided_at: Date | string | null;
  readonly decision_reason: string | null;
  /** The position a page continues from: the organisation's moment as text, with its id (`created_at_text`, `id`). */
  readonly created_at_text?: string;
}

/** Whether a recovery phone and a recovery email were registered and the kind the approver chose: **never an address**. */
export interface OrganizationFacts {
  readonly has_recovery_phone: boolean;
  readonly has_recovery_email: boolean;
  readonly delivery_channel: string | null;
}

export type OrganizationRow = OrganizationBase & OrganizationFacts;

/** `a` is `vendor_account`, `o` its `vendor_organization`: **the statement reads the organisation through its account**, so that the account's policy, which holds the hub of the grant, is the scope. */
export const ORGANIZATION_COLUMNS = sql.raw(
  `o.id, o.responsible_hub_id, a.id as vendor_account_id, o.legal_name, o.trading_name, o.contact_phone, o.contact_email, o.operational_status,
   o.created_by, o.created_at, o.decided_by, o.decided_at, o.decision_reason, o.created_at::text as created_at_text`,
);

export const ORGANIZATION_SOURCE = sql.raw(
  `vendor_account a join vendor_organization o on o.id = a.vendor_organization_id`,
);

export const withFacts = (base: OrganizationBase, facts: OrganizationFacts): OrganizationRow => ({
  ...base,
  has_recovery_phone: facts.has_recovery_phone,
  has_recovery_email: facts.has_recovery_email,
  delivery_channel: facts.delivery_channel,
});

const instantOf = (value: Date | string): string => timestampOf(value).toISOString();

/** The names of the staff the organisations name, by identity, through the one function that reads them (staff under a vendor key and nobody else). */
export async function namesOf(
  handle: TransactionHandle,
  organizationIds: readonly string[],
): Promise<ReadonlyMap<string, string>> {
  if (organizationIds.length === 0) return new Map();
  const result = await transactionOf(handle).execute(
    sql`select * from melarc.vendor_organization_names(${`{${organizationIds.join(',')}}`}::uuid[])`,
  );
  const rows = result.rows as unknown as { staff_id: string; display_name: string }[];
  return new Map(rows.map((row) => [row.staff_id, row.display_name]));
}

export function viewOf(
  row: OrganizationRow,
  names: ReadonlyMap<string, string>,
): VendorOrganizationView {
  return {
    id: row.id,
    responsible_hub_id: row.responsible_hub_id,
    vendor_account_id: row.vendor_account_id,
    legal_name: row.legal_name,
    trading_name: row.trading_name,
    contact_phone: row.contact_phone,
    contact_email: row.contact_email,
    operational_status: row.operational_status,
    created_by: row.created_by,
    created_by_name: names.get(row.created_by) ?? null,
    created_at: instantOf(row.created_at),
    decided_by: row.decided_by,
    decided_by_name: row.decided_by === null ? null : (names.get(row.decided_by) ?? null),
    decided_at: row.decided_at === null ? null : instantOf(row.decided_at),
    decision_reason: row.decision_reason,
    has_recovery_phone: row.has_recovery_phone,
    has_recovery_email: row.has_recovery_email,
    delivery_channel: row.delivery_channel,
  };
}

const DOMAIN = 'melarc.vendor-organization-etag.v1';

/**
 * The ETag of an organisation (`getVendorOrganization`; the `If-Match` that `decideVendorOrganization` takes): an **opaque strong validator of what the read
 * returned**, in the form of the account's (`vendor-account-etag.ts`). It is the digest of the whole representation, field by field in a fixed order, so it moves when the
 * status, the decision, its reason, the chosen channel or any fact of the application moves, and for nothing else: a vendor's sign-in, a lockout or a rehash of its
 * secret touch no field of it. A decision compares it under the account's lock, recomputed from the same row in that transaction.
 */
export function vendorOrganizationEtagOf(view: VendorOrganizationView): string {
  const fields: Record<keyof VendorOrganizationView, unknown> = {
    id: view.id,
    responsible_hub_id: view.responsible_hub_id,
    vendor_account_id: view.vendor_account_id,
    legal_name: view.legal_name,
    trading_name: view.trading_name,
    contact_phone: view.contact_phone,
    contact_email: view.contact_email,
    operational_status: view.operational_status,
    created_by: view.created_by,
    created_by_name: view.created_by_name,
    created_at: view.created_at,
    decided_by: view.decided_by,
    decided_by_name: view.decided_by_name,
    decided_at: view.decided_at,
    decision_reason: view.decision_reason,
    has_recovery_phone: view.has_recovery_phone,
    has_recovery_email: view.has_recovery_email,
    delivery_channel: view.delivery_channel,
  };
  const digest = createHash('sha256')
    .update(JSON.stringify([DOMAIN, Object.values(fields)]), 'utf8')
    .digest('base64url');
  return `"${digest}"`;
}

const ORGANIZATION_ETAG = /^"[A-Za-z0-9_-]{43}"$/;

/** Whether the header is exactly the current ETag. Missing, weak, a list, unquoted, another form and different all answer `false`. */
export function vendorOrganizationEtagMatches(
  header: string | undefined,
  current: string,
): boolean {
  return typeof header === 'string' && ORGANIZATION_ETAG.test(header) && header === current;
}
