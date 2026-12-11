import { VENDOR_ORGANIZATION_STATUSES } from '../platform/auth/vendor/vendor-vocabulary.js';
import { described } from '../platform/openapi/described-schema.js';

/**
 * The shapes of the operations of a vendor's application (SLICE-008, Milestone A; contract 5.125.0) as the application describes them: what each takes and gives. The
 * contract's schemas are what a request is validated against at run time; these are what the application **says**, and the conformance check compares the two
 * (`pnpm run contract:check`). The creation's body is closed (`additionalProperties: false`): there is no secret, no status and no delivery channel to supply (`AC-VENDOR-01`,
 * `MSC-DEC-265`), and each of its two pairs, the business contact and the setup-link channel, needs one member, which the schema says as *the one absent makes the other
 * required*, both ways, so that a request giving neither is refused with both named.
 */
const INTERNATIONAL_PHONE = '^\\+[1-9][0-9]{7,14}$';
/** An address with something before its `@` and no whitespace or control character: the shape the credential's check holds. */
const ADDRESS =
  '^[^\\s\\u0000-\\u001f\\u007f@][^\\s\\u0000-\\u001f\\u007f@]*@[^\\s\\u0000-\\u001f\\u007f]*$';
const NAME_BOUND = 200;

const address = {
  type: 'string',
  minLength: 3,
  maxLength: 320,
  pattern: ADDRESS,
} as const;
const phone = { type: 'string', pattern: INTERNATIONAL_PHONE } as const;
const name = { type: 'string', minLength: 1, maxLength: NAME_BOUND, pattern: '\\S' } as const;

/** One member of a pair requiring the other when it is absent: the contract's own wording of "at least one of the two". */
const eitherOf = (first: string, second: string) => ({
  if: { not: { required: [first] } },
  then: { required: [second] },
});

export const VENDOR_ORGANIZATION_CREATE_BODY = described({
  type: 'object',
  required: ['responsible_hub_id', 'legal_name'],
  additionalProperties: false,
  properties: {
    responsible_hub_id: { type: 'string', format: 'uuid' },
    legal_name: name,
    trading_name: name,
    contact_phone: phone,
    contact_email: address,
    recovery_phone: phone,
    recovery_email: address,
  },
  allOf: [
    eitherOf('contact_phone', 'contact_email'),
    eitherOf('contact_email', 'contact_phone'),
    eitherOf('recovery_phone', 'recovery_email'),
    eitherOf('recovery_email', 'recovery_phone'),
  ],
});

/** `VendorOrganization`: the application, with both actors named and which kinds of setup channel exist, **never an address, a secret, a token or a link**. */
export const VENDOR_ORGANIZATION_SCHEMA = described({
  type: 'object',
  required: [
    'id',
    'responsible_hub_id',
    'vendor_account_id',
    'legal_name',
    'trading_name',
    'contact_phone',
    'contact_email',
    'operational_status',
    'created_by',
    'created_by_name',
    'created_at',
    'decided_by',
    'decided_by_name',
    'decided_at',
    'decision_reason',
    'has_recovery_phone',
    'has_recovery_email',
    'delivery_channel',
  ],
  properties: {
    id: { type: 'string', format: 'uuid' },
    responsible_hub_id: { type: 'string', format: 'uuid' },
    vendor_account_id: { type: 'string', format: 'uuid' },
    legal_name: { type: 'string' },
    trading_name: { type: ['string', 'null'] },
    contact_phone: { type: ['string', 'null'] },
    contact_email: { type: ['string', 'null'] },
    operational_status: { type: 'string', enum: [...VENDOR_ORGANIZATION_STATUSES] },
    created_by: { type: 'string', format: 'uuid' },
    created_by_name: { type: ['string', 'null'] },
    created_at: { type: 'string', format: 'date-time' },
    decided_by: { type: ['string', 'null'], format: 'uuid' },
    decided_by_name: { type: ['string', 'null'] },
    decided_at: { type: ['string', 'null'], format: 'date-time' },
    decision_reason: { type: ['string', 'null'] },
    has_recovery_phone: { type: 'boolean' },
    has_recovery_email: { type: 'boolean' },
    delivery_channel: { type: ['string', 'null'], enum: ['PHONE', 'EMAIL', null], readOnly: true },
  },
});

export const VENDOR_ORGANIZATION_PAGE_SCHEMA = described({
  type: 'object',
  required: ['items', 'next_page_token'],
  properties: {
    items: { type: 'array', items: VENDOR_ORGANIZATION_SCHEMA },
    next_page_token: { type: ['string', 'null'] },
  },
});

/** The contract's `IdempotencyKey` parameter, which the application states for the operation that takes it. */
export const IDEMPOTENCY_KEY_SCHEMA = { type: 'string', maxLength: 128 } as const;

/** The contract's `IfMatch` parameter, which the application states for the decision. */
export const IF_MATCH_SCHEMA = { type: 'string' } as const;

/** The bound of a reason, the audit's own (`NOTE_MAX_LENGTH`), so that the contract, this schema and the screening state one number. */
const REASON_MAX_LENGTH = 1000;

/**
 * `VendorOrganizationDecision`: one schema for both halves of "approves or rejects" (`vendor.organization.approve` carries both), `approved` and, on a rejection, the reason that is
 * mandatory (`REASON_REQUIRED`, checked before the record is read) and, on an approval, the kind of recovery channel the approver chose, which is required: **the approver chooses
 * and the vendor never does**, and the request has no member for an address (the link goes to the one the credential holds, resolved from the record).
 */
export const VENDOR_ORGANIZATION_DECISION_BODY = described({
  type: 'object',
  required: ['approved'],
  additionalProperties: false,
  properties: {
    approved: { type: 'boolean' },
    reason: { type: 'string', maxLength: REASON_MAX_LENGTH },
    delivery_channel: { type: 'string', enum: ['PHONE', 'EMAIL'] },
  },
  if: { properties: { approved: { const: true } }, required: ['approved'] },
  then: { required: ['delivery_channel'] },
});

/**
 * `VendorContactCorrection` (SLICE-008, D-08-15 (4); contract 5.152.0): each contact is a value to set or `null` to remove, **at least one of the two is named** (a request that names none
 * is refused by the schema, and one that would leave the vendor with none by the act), and the reason is mandatory (`REASON_REQUIRED`) and bounded as every reason is. Nothing else of the
 * vendor is here: no name, no recovery channel and no status.
 */
export const VENDOR_CONTACT_CORRECTION_BODY = described({
  type: 'object',
  required: ['reason'],
  additionalProperties: false,
  properties: {
    contact_phone: { type: ['string', 'null'], pattern: INTERNATIONAL_PHONE },
    contact_email: {
      type: ['string', 'null'],
      minLength: 3,
      maxLength: 320,
      pattern: ADDRESS,
    },
    reason: { type: 'string', maxLength: REASON_MAX_LENGTH },
  },
  anyOf: [{ required: ['contact_phone'] }, { required: ['contact_email'] }],
});
