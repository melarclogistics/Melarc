import { VENDOR_SUSPENSION_GROUNDS } from '../platform/auth/vendor/vendor-vocabulary.js';
import { described } from '../platform/openapi/described-schema.js';
import { AD_HOC_BLOCK_SCOPES } from './ad-hoc-sender-block.schema.js';

/** The longest a reason may be: one line of at most 1000 characters, as every reason of the vendor and sender acts is. */
export const BLOCK_REASON_MAX_LENGTH = 1000;

/** The `Idempotency-Key` header of the two acts that write a block. */
export const BLOCK_IDEMPOTENCY_KEY_SCHEMA = { type: 'string', maxLength: 128 } as const;

/**
 * The block of an ad-hoc sender (`blockAdHocSender`; contract 5.153.0). **The reach is stated**: `HUB_LOCAL` names the hub and `PLATFORM_WIDE` names none (a missing hub is never read as the widest ban), the
 * grounds are one of §29.6's four, and the reason is mandatory, bounded and screened as every reason is.
 */
export const AD_HOC_SENDER_BLOCK_CREATE_BODY = described({
  type: 'object',
  required: ['scope', 'grounds', 'reason'],
  additionalProperties: false,
  properties: {
    scope: { type: 'string', enum: [...AD_HOC_BLOCK_SCOPES] },
    hub_id: { type: 'string', format: 'uuid' },
    grounds: { type: 'string', enum: [...VENDOR_SUSPENSION_GROUNDS] },
    reason: { type: 'string', minLength: 1, maxLength: BLOCK_REASON_MAX_LENGTH },
  },
  allOf: [
    {
      if: { properties: { scope: { const: 'HUB_LOCAL' } }, required: ['scope'] },
      then: { required: ['hub_id'] },
    },
    {
      if: { properties: { scope: { const: 'PLATFORM_WIDE' } }, required: ['scope'] },
      then: { properties: { hub_id: { not: {} } } },
    },
  ],
});

/** The lift of a block (`liftAdHocSenderBlock`): a reason and nothing else. */
export const AD_HOC_SENDER_BLOCK_LIFT_BODY = described({
  type: 'object',
  required: ['reason'],
  additionalProperties: false,
  properties: {
    reason: { type: 'string', minLength: 1, maxLength: BLOCK_REASON_MAX_LENGTH },
  },
});

/** A block as the answers give it (`AdHocSenderBlock`): its reach stored, its maker, its standing and, once lifted, who lifted it and why. */
export const AD_HOC_SENDER_BLOCK_SCHEMA = described({
  type: 'object',
  required: [
    'id',
    'ad_hoc_sender_id',
    'scope',
    'hub_id',
    'grounds',
    'reason',
    'created_by',
    'created_at',
    'standing',
    'lifted_by',
    'lifted_at',
    'lift_reason',
  ],
  properties: {
    id: { type: 'string', format: 'uuid' },
    ad_hoc_sender_id: { type: 'string', format: 'uuid', readOnly: true },
    scope: { type: 'string', enum: [...AD_HOC_BLOCK_SCOPES], readOnly: true },
    hub_id: { type: ['string', 'null'], format: 'uuid', readOnly: true },
    grounds: { type: 'string', enum: [...VENDOR_SUSPENSION_GROUNDS], readOnly: true },
    reason: { type: 'string', readOnly: true },
    created_by: { type: 'string', format: 'uuid', readOnly: true },
    created_at: { type: 'string', format: 'date-time', readOnly: true },
    standing: { type: 'string', enum: ['ACTIVE', 'LIFTED'], readOnly: true },
    lifted_by: { type: ['string', 'null'], format: 'uuid', readOnly: true },
    lifted_at: { type: ['string', 'null'], format: 'date-time', readOnly: true },
    lift_reason: { type: ['string', 'null'], readOnly: true },
  },
});

export const AD_HOC_SENDER_BLOCK_PAGE_SCHEMA = described({
  type: 'object',
  required: ['items', 'next_page_token'],
  properties: {
    items: { type: 'array', items: AD_HOC_SENDER_BLOCK_SCHEMA },
    next_page_token: { type: ['string', 'null'] },
  },
});
