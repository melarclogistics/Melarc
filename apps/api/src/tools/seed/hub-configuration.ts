import type { SeedPlan } from '../../platform/database/seed/seed-helper.js';
import type { ServiceArea } from '../../platform/database/schema/hub-configuration.js';
import { HUBS } from './hubs.js';

/**
 * The launch hub's configuration (`SLICE-001`, the Product Owner's decision of 29 October 2026, D-02: a bounded launch-fee seed;
 * MIGRATION_AND_SEEDING.md section 4; domain-model.md section 6.20): the seven service zones of settings.md section 7.2 and the
 * confirmed hub-scoped values of sections 7.2 and 7.3, for the Accra hub. `seed-data.test.ts` reads settings.md and fails when this
 * list and the document's confirmed values differ, so a value changes in the document and here in one change.
 *
 * **Only what the document confirms, with the value it gives** (the idle time of the receive lock, `intake_lock_idle_ttl_minutes`, fifteen minutes, was a development value of decision D-13 of
 * 29 October 2026, seeded so that a development and a test database have an idle time to judge a takeover by, and is confirmed as the launch value: the Product Owner, 6 December 2026, D-CL32).
 * An `OPEN` key is absent (the fuel-record thresholds). `MELARC_HIGH_VALUE_TIERS` is seeded since decision D-06 (29 October 2026) made the surcharge its own component of the
 * price (S1.36): its bands are read as the amount a declared value must be **above** (the document's "GH₵500–2,000" and "above GH₵2,000"; exactly GH₵500 is below the first band and exactly
 * GH₵2,000 is still in it, as the Product Owner confirmed on 6 December 2026). A missing value fails visibly where it is needed (`SETTING_MISSING`); none is invented.
 * **No zone alias is seeded**: the data that places an address in a zone is the Product Owner's to supply (OB-S1-02).
 *
 * Money is integer pesewas (GH₵35 is 3500). A per-service-area value has one row per service area, named by `scopeRef`; a base fee
 * also states the weekdays it applies on, which is how a corridor's batch day (Friday, for both corridors) is held. The two
 * corridors' off-day fees are separate values (GH₵70 and GH₵80, the owner's answer of 29 October 2026).
 *
 * **The grouping of the seven zones into three service areas is a reading.** settings.md names the base fee per service area
 * ("Accra & Tema", "Amasaman & Environs", "Kasoa Corridor") and the zone catalogue as seven zones, two of them the corridors; the
 * five others are Accra & Tema. Nothing states it as a table, so it is recorded here as the reading and surfaced for confirmation.
 */

/** The hub every row belongs to: the launch hub of `hubs.ts`. */
const [LAUNCH_HUB] = HUBS;
if (LAUNCH_HUB === undefined) throw new Error('The seed has no launch hub');
export const LAUNCH_HUB_ID = LAUNCH_HUB.id;

export interface ServiceZoneSeed {
  readonly id: string;
  readonly code: string;
  readonly name: string;
  readonly serviceArea: ServiceArea;
}

const zone = (
  n: number,
  code: string,
  name: string,
  serviceArea: ServiceArea,
): ServiceZoneSeed => ({
  id: `5eed0101-0000-4000-8000-${String(n).padStart(12, '0')}`,
  code,
  name,
  serviceArea,
});

/** The launch hub's seven zones (settings.md section 7.2, `MSC-DEC-050`), in the document's order. */
export const SERVICE_ZONES: readonly ServiceZoneSeed[] = [
  zone(1, 'TEMA', 'Tema', 'ACCRA_TEMA'),
  zone(2, 'ACCRA_CENTRAL', 'Accra Central', 'ACCRA_TEMA'),
  zone(3, 'LAPAZ_SOWUTUOM', 'Lapaz/Sowutuom', 'ACCRA_TEMA'),
  zone(4, 'MADINA_ADENTA', 'Madina/Adenta', 'ACCRA_TEMA'),
  zone(5, 'DANSOMAN', 'Dansoman', 'ACCRA_TEMA'),
  zone(6, 'AMASAMAN_ENVIRONS', 'Amasaman & Environs', 'AMASAMAN_ENVIRONS'),
  zone(7, 'KASOA_CORRIDOR', 'Kasoa Corridor', 'KASOA_CORRIDOR'),
];

export interface HubSettingSeed {
  readonly key: string;
  /** Empty for a hub-wide value; a service-area code for a per-service-area one. */
  readonly scopeRef: string;
  readonly value: unknown;
  readonly unit: string;
}

const MON_TO_SAT = ['MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT'] as const;

const wide = (key: string, value: unknown, unit: string): HubSettingSeed => ({
  key,
  scopeRef: '',
  value,
  unit,
});

const perArea = (
  key: string,
  scopeRef: ServiceArea,
  value: unknown,
  unit: string,
): HubSettingSeed => ({ key, scopeRef, value, unit });

/**
 * The confirmed hub-scoped values for the launch hub (settings.md sections 7.2 and 7.3), in the document's order.
 * Version 1 of each, effective from the seed.
 */
export const HUB_SETTINGS: readonly HubSettingSeed[] = [
  // 7.2 pricing
  perArea(
    'service_area_base_fee',
    'ACCRA_TEMA',
    { amount_minor: 3500, days: MON_TO_SAT },
    'pesewas',
  ),
  perArea(
    'service_area_base_fee',
    'AMASAMAN_ENVIRONS',
    { amount_minor: 3500, days: ['FRI'] },
    'pesewas',
  ),
  perArea(
    'service_area_base_fee',
    'KASOA_CORRIDOR',
    { amount_minor: 3500, days: ['FRI'] },
    'pesewas',
  ),
  perArea('corridor_off_day_fee', 'AMASAMAN_ENVIRONS', { amount_minor: 7000 }, 'pesewas'),
  perArea('corridor_off_day_fee', 'KASOA_CORRIDOR', { amount_minor: 8000 }, 'pesewas'),
  wide('station_drop_fee', 2000, 'pesewas'),
  wide('redelivery_fee_minor', 2000, 'pesewas'),
  wide('flat_return_fee_amount', 2000, 'pesewas'),
  wide('single_package_pickup_fee', 2000, 'pesewas'),
  wide('cancellation_charge_amount', 2000, 'pesewas'),
  wide('size_class_surcharges', { SMALL: 0, MEDIUM: 2000, LARGE: 3000 }, 'pesewas by size class'),
  wide('outside_accra_margin', 3000, 'pesewas'),
  // D-06 (29 October 2026; S1.36): the high-value surcharge, its own component of the price. GH₵500–2,000 is GH₵10 and above GH₵2,000 is GH₵20: each band is the amount a declared value must be ABOVE
  // (the document's words, read as the declaration rule reads its threshold and confirmed by the Product Owner on 6 December 2026: exactly GH₵500 is below the first band and exactly GH₵2,000 is still in it), and the first is
  // `value_declaration_threshold` ("bands begin at the threshold"). `hub-configuration.test.ts` holds both to the document.
  wide(
    'MELARC_HIGH_VALUE_TIERS',
    [
      { above_minor: 50000, surcharge_minor: 1000 },
      { above_minor: 200000, surcharge_minor: 2000 },
    ],
    'pesewas, by band',
  ),
  // 7.3 operational
  wide('vendor_credit_grace_window_minutes', 60, 'minutes'),
  wide('booking_cutoff_time', '10:00', 'time of day, Africa/Accra'),
  wide('MELARC_MAX_PICKUP_ATTEMPTS', 3, 'attempts'),
  wide('auto_reschedule', false, 'switch'),
  wide('stale_failure_backstop_hours', 24, 'hours'),
  // Fifteen minutes: a development value from 29 October 2026 (D-13; S1.32), confirmed as the launch value on 6 December 2026 (D-CL32): the idle minutes after which another receiver may take over an intake's advisory lock.
  wide('intake_lock_idle_ttl_minutes', 15, 'minutes'),
  wide('pickup_service_window_start', '11:00', 'time of day, Africa/Accra'),
  wide('pickup_service_window_end', '16:00', 'time of day, Africa/Accra'),
  // The customer-facing delivery window (S1.36): the order's first commitment says it (domain-model.md DeliveryCommitment).
  wide('delivery_service_window_start', '10:00', 'time of day, Africa/Accra'),
  wide('delivery_service_window_end', '16:00', 'time of day, Africa/Accra'),
  // The owner's decisions of 16 December 2026 (SLICE-002, D-02-19 and D-02-38; migration 0225 for a hub configured before): how many calendar days from the original scheduled date a delivery may be moved by rule
  // or by an officer, and the instant a delivery operating day ends (the one boundary of approval, receipt, eligibility and the day-end expiry).
  wide('delivery_reschedule_window_days', 14, 'days'),
  wide('delivery_operating_day_end', '23:59', 'time of day, Africa/Accra'),
  // The holding area's numbers (the owner, 16 December 2026; migration 0226 for a hub configured before): reminders on elapsed days of an uninterrupted hold, the senior review, the one extension, and the failed eligible
  // service days after which the sender's help is asked and the call moves to Ops.
  wide('hold_reminder_days', [2, 7, 12], 'elapsed calendar days'),
  wide('hold_review_days', 14, 'days'),
  wide('hold_extension_days', 7, 'days'),
  wide('hold_persistent_failure_days', 2, 'eligible service days'),
  wide('rider_door_wait_minutes', 10, 'minutes'),
  // 7.4 notification: the kill switch of the optional heads-up (read by the delivery worker since SLICE-002, B8); no zone is enabled by it.
  wide('heads_up_sms_enabled', true, 'switch'),
];

/**
 * The plan that adds the launch hub's configuration to a database (`melarc.seed_hub_configuration`, migration 0042). It is **once**,
 * as the other seed functions are: it refuses (`SeedRefusedError`) unless the three tables are empty. `effective_from` is the seed
 * transaction's own time and `created_by` the reserved system actor, both set by the function; no alias is in the plan (none exists).
 */
export function hubConfigurationPlan(): SeedPlan {
  return {
    policyKeys: { bundleIds: [], fixedPolicies: [] },
    entryPoint: 'seed_hub_configuration',
    payload: {
      service_zone: SERVICE_ZONES.map((each) => ({
        id: each.id,
        hub_id: LAUNCH_HUB_ID,
        code: each.code,
        name: each.name,
        service_area: each.serviceArea,
      })),
      hub_setting: HUB_SETTINGS.map((each) => ({
        hub_id: LAUNCH_HUB_ID,
        setting_key: each.key,
        scope_ref: each.scopeRef,
        version: 1,
        value: each.value,
        unit: each.unit,
      })),
    },
  };
}
