import type {
  SETTING_SCOPES,
  SETTING_VALUE_TYPES,
} from '../../platform/database/schema/reference-data.js';

/**
 * The settings with an approved value that are not hub-scoped (settings.md section 7.1 company-wide, 7.5 platform authentication,
 * 7.7 platform security operations; MIGRATION_AND_SEEDING.md section 4). **Only `CONFIRMED` keys are seeded, with the value the
 * document gives.** An `OPEN` key (the accounting-export file retention, the evidence upload ceiling and MIME types, the retention
 * periods) is absent: a setting without a value cannot be seeded with an invented one, and its absence fails visibly where it is
 * needed (`SETTING_MISSING`). The hub-scoped settings (fees, cut-off times, windows) are `HubSetting` rows, a later table. The
 * handshake and notification keys (7.4) are not seeded: their scope is not stated, several are "source default" values the document
 * itself says meet the definition of `PROVISIONAL`, and none is used by this slice.
 *
 * A money amount is stored in pesewas (integer minor units: GH₵300 is 30000). A value the document gives per tier is an object
 * keyed by the tier. `seed-data.test.ts` reads settings.md and fails when this list and its confirmed keys differ, when a number
 * differs, or when an open key is seeded.
 */
export interface SettingSeed {
  readonly key: string;
  readonly scope: (typeof SETTING_SCOPES)[number];
  readonly valueType: (typeof SETTING_VALUE_TYPES)[number];
  readonly value: unknown;
  readonly unit: string;
  readonly description: string;
}

const company = (
  key: string,
  valueType: SettingSeed['valueType'],
  value: unknown,
  unit: string,
  description: string,
): SettingSeed => ({ key, scope: 'COMPANY', valueType, value, unit, description });

const platform = (
  key: string,
  valueType: SettingSeed['valueType'],
  value: unknown,
  unit: string,
  description: string,
): SettingSeed => ({ key, scope: 'PLATFORM', valueType, value, unit, description });

const PER_MINUTE = 'requests per minute';
const PESEWAS = 'pesewas (GHS minor units)';

export const SETTINGS: readonly SettingSeed[] = [
  // 7.1 Company-wide
  company(
    'service_window_days',
    'string',
    'Monday–Saturday',
    'days of the week',
    'The days Melarc serves; the denominator of the availability target. No Sunday delivery.',
  ),
  company(
    'service_window_hours',
    'string',
    '07:00–18:00 Africa/Accra',
    'time of day',
    'The hours Melarc operates each service day, company-wide.',
  ),
  company('transaction_currency', 'string', 'GHS', 'ISO 4217 code', 'The only launch currency.'),
  company(
    'liability_cap_amount',
    'integer',
    30000,
    PESEWAS,
    'The most payable per parcel for loss or damage.',
  ),
  company(
    'value_declaration_threshold',
    'integer',
    50000,
    PESEWAS,
    'Above this the sender declares the value and acknowledges the liability cap at booking.',
  ),
  company(
    'claim_report_window_hours',
    'integer',
    72,
    'hours',
    'The window in which loss or damage is reported; a late claim may still be accepted with a recorded reason.',
  ),
  company(
    'unclaimed_adjustment_grace_days',
    'integer',
    90,
    'days',
    'How long a financial adjustment stays open before an unclaimed disposition may be proposed.',
  ),
  company(
    'unpaid_return_storage_grace_days',
    'integer',
    14,
    'days',
    'How long an unpaid ad-hoc sender’s returned parcel stays in hub custody before escalation toward final disposition.',
  ),
  company(
    'return_fee_waiver_reasons',
    'list',
    [
      'Melarc-caused operational error',
      'Unresolved documented dispute at return-start',
      'One-time goodwill or service-recovery exception',
    ],
    'categories',
    'The three categories for which a return fee may be waived, each instance approved by Senior Ops.',
  ),
  company(
    'global_vendor_account_limit_amount',
    'integer',
    20000,
    PESEWAS,
    'The platform-wide limit on a vendor’s outstanding account; a near-prepay posture, not a credit line.',
  ),

  company(
    'delivery_carry_attempts_required',
    'integer',
    2,
    'attempts',
    'The unsuccessful delivery-day attempts, at least, before a parcel nobody reached may be carried on Ops’s choice (R1 §1.2).',
  ),
  company(
    'delivery_carry_attempt_gap_minutes',
    'integer',
    15,
    'minutes',
    'The minutes, at least, between the first and the last of those attempts (R1 §1.2).',
  ),
  // 7.5 Platform — authentication
  platform(
    'session_lifetime_minutes',
    'object',
    { rider: 1440, standard: 720, privileged: 480 },
    'minutes',
    'The absolute lifetime of a session, per tier: Rider, Standard (Vendor, Ops Staff, Finance) and Privileged (Senior Ops, Platform Admin).',
  ),
  platform(
    'session_idle_timeout_minutes',
    'object',
    { rider: null, standard: 30, privileged: 15 },
    'minutes',
    'Minutes of inactivity before a browser session ends, per tier; the rider app has no idle rule, by rule.',
  ),
  platform(
    'signin_max_attempts',
    'integer',
    5,
    'attempts',
    'Wrong credential entries before lockout; the count and the lock sit on the credential record.',
  ),
  platform(
    'signin_lockout_minutes',
    'integer',
    15,
    'minutes',
    'How long a credential stays locked after too many wrong entries.',
  ),
  platform(
    'recovery_link_ttl_minutes',
    'integer',
    30,
    'minutes',
    'The lifetime of a recovery token; single-use regardless of lifetime.',
  ),
  platform(
    'recovery_request_supersede_guard_seconds',
    'integer',
    60,
    'seconds',
    'A recovery request made sooner than this after the pending link was issued neither supersedes it nor issues another.',
  ),
  platform(
    'mfa_max_attempts',
    'integer',
    3,
    'attempts',
    'Wrong second-factor codes per challenge before it is dead.',
  ),
  platform(
    'authentication_challenge_ttl_minutes',
    'integer',
    5,
    'minutes',
    'The lifetime of a privileged MFA sign-in challenge and of a rider cryptographic sign-in challenge.',
  ),

  // 7.7 Platform — security operations
  platform(
    'rate_limit_staff_signin',
    'integer',
    10,
    PER_MINUTE,
    'The staff sign-in bucket, keyed on the canonical submitted work email.',
  ),
  platform(
    'rate_limit_privileged_mfa',
    'integer',
    10,
    PER_MINUTE,
    'The privileged MFA bucket, keyed on the challenge and its principal.',
  ),
  platform(
    'rate_limit_vendor_signin',
    'integer',
    10,
    PER_MINUTE,
    'The vendor sign-in bucket, keyed on the account identifier and the device credential.',
  ),
  platform(
    'rate_limit_rider_challenge',
    'integer',
    20,
    PER_MINUTE,
    'The rider challenge bucket, keyed on the submitted phone number.',
  ),
  platform(
    'rate_limit_recovery',
    'integer',
    10,
    PER_MINUTE,
    'The credential setup and recovery bucket, keyed on the recovery principal or the grant presented.',
  ),
  platform(
    'rate_limit_authenticated_api',
    'integer',
    120,
    PER_MINUTE,
    'The general authenticated API bucket, keyed on the active session.',
  ),
  platform(
    'report_export_initiation_ceiling_per_minute',
    'integer',
    10,
    PER_MINUTE,
    'A sub-ceiling inside the authenticated API bucket for creating reports and exports.',
  ),
  platform(
    'provider_initiating_operation_ceiling_per_minute',
    'integer',
    20,
    PER_MINUTE,
    'A sub-ceiling inside the authenticated API bucket for operations that cause an outbound SMS or payment call.',
  ),
  platform(
    'evidence_upload_authorization_ttl_minutes',
    'integer',
    15,
    'minutes',
    'The lifetime of a single-object evidence upload authorization.',
  ),
  // The tolerance on the moment of a capture (the Product Owner, 12 November 2026, D-A8): a platform setting held by the database where the moment is checked. Migration 0085
  // gives the same row to a database seeded before it.
  platform(
    'evidence_capture_clock_tolerance_minutes',
    'integer',
    5,
    'minutes',
    'How far ahead of the server’s clock the moment of an evidence capture may be, for a phone whose clock runs fast: decided by the Product Owner on 12 November 2026.',
  ),
  platform(
    'evidence_retrieval_authorization_ttl_minutes',
    'integer',
    5,
    'minutes',
    'The lifetime of a single-object evidence retrieval authorization.',
  ),
  // Two development values (S1.11; the Product Owner's decision of 29 October 2026, D-13): `PROVISIONAL` in settings.md and seeded, so that a development and a test database
  // have a ceiling and a set of types to enforce. The launch values stay the owner's. Migration 0080 gives the same rows to a database seeded before them.
  platform(
    'evidence_upload_max_bytes',
    'integer',
    10_485_760,
    'bytes',
    'The largest single evidence upload accepted (10 MB, read as 10 MiB): a development value decided by the Product Owner on 29 October 2026; the launch value stays the owner’s.',
  ),
  platform(
    'evidence_upload_allowed_mime_types',
    'list',
    ['image/jpeg', 'image/png', 'application/pdf'],
    'MIME types',
    'The types of evidence accepted, each checked against the actual file signature: JPEG, PNG or PDF, a development value decided by the Product Owner on 29 October 2026; the launch value stays the owner’s.',
  ),
  platform(
    'accounting_export_retrieval_authorization_ttl_minutes',
    'integer',
    5,
    'minutes',
    'The lifetime of a retrieval authorization over a generated accounting-export package.',
  ),
  platform(
    'audit_integrity_checkpoint_interval_minutes',
    'integer',
    15,
    'minutes',
    'How often the audit integrity checkpoint is cut and signed.',
  ),
  platform(
    'idempotency_record_ttl_hours',
    'integer',
    24,
    'hours',
    'How long an idempotency record is kept before it may be reclaimed.',
  ),

  // 7.8 Platform — business text messages (S1.12e; migration 0056 gives the same rows to a database seeded before them)
  platform(
    'sms_enabled',
    'boolean',
    true,
    'on/off',
    'The global switch of the business text messages the notification lane sends: off holds every text back, and feed entries and credential messages are not affected.',
  ),
  platform(
    'sms_per_number_daily_limit',
    'integer',
    10,
    'messages per day',
    'The most business texts one number is sent in a day (the UTC day); the next is held back. Pilot figure decided by the Product Owner on 29 October 2026.',
  ),
  platform(
    'sms_daily_limit',
    'integer',
    500,
    'messages per day',
    'The most business texts all numbers together are sent in a day (the UTC day); the next is held back. Pilot figure decided by the Product Owner on 29 October 2026.',
  ),

  // 7.4 Platform — the collection handshake (S1.27; migration 0070 gives the same rows to a database seeded before them). One value for the whole platform,
  // changed by a Platform Admin (the Product Owner, 30 October 2026): they are security and abuse parameters that must not differ from one hub to another.
  platform(
    'handshake_code_length',
    'integer',
    4,
    'digits',
    'The number of digits of a collection handshake code. Confirmed by MSC-DEC-256; the direction of the handshake may not change.',
  ),
  platform(
    'handshake_code_ttl_minutes',
    'integer',
    15,
    'minutes',
    'How long a collection handshake code stays valid after it is made; past it the handshake is expired and routes to Ops.',
  ),
  platform(
    'handshake_max_wrong_attempts',
    'integer',
    5,
    'attempts',
    'How many wrong codes one collection handshake takes before it is exhausted and routes to Ops.',
  ),
  platform(
    'sms_fallback_max_per_pickup',
    'integer',
    3,
    'sends',
    "The most codes the SMS fallback sends to a vendor's registered number for one stop.",
  ),
  platform(
    'sms_fallback_cooldown_seconds',
    'integer',
    60,
    'seconds',
    'The least time between two SMS fallback sends for the same stop.',
  ),
];
