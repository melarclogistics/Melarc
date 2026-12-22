import { randomUUID } from 'node:crypto';

import { sql } from 'drizzle-orm';

import { serverErrorIn } from '../../../src/platform/database/database-failures.js';
import type { SecurityContext } from '../../../src/platform/database/transaction-context.js';
import { SERVICE_ZONES } from '../../../src/tools/seed/hub-configuration.js';
import { handOver } from './handed-over.js';
import type { ManifestDays } from './manifest-days.js';
import { HUB_A } from './staff-routes.js';
import type { ArrangedVendor, VendorRoutes } from './vendor-routes.js';

/**
 * Doorstep orders of one closed photo intake, as the hub leaves them (SLICE-002): a run handed over by its rider, the check-in finished, each parcel
 * itemized and the intake closed, so that each order has its confirmation. Itemization is by the database's own function, with the facts given, so
 * that a test names the recipient, the zone, the date and the payer it is about.
 */
export interface DoorstepFacts {
  readonly intent?: 'RECIPIENT_PAYS' | 'SENDER_PAYS_FULL' | 'SPLIT';
  /** With the intent `SPLIT`: the sender's own fixed share in pesewas (the recipient pays the rest of whatever the price is). */
  readonly splitSenderMinor?: number;
  readonly name?: string;
  readonly phone?: string;
  readonly address?: string;
  readonly landmark?: string;
  /** The seeded zone the order goes to; the first Accra & Tema zone unless given. */
  readonly zone?: (typeof SERVICE_ZONES)[number];
  /** The committed delivery date (also the derived date). */
  readonly date?: string;
  readonly isHighValue?: boolean;
  /** The price carries a corridor's off-day fee: a premium day. */
  readonly premium?: boolean;
}

const DEFAULT_ZONE = SERVICE_ZONES.find((zone) => zone.serviceArea === 'ACCRA_TEMA');
if (DEFAULT_ZONE === undefined) throw new Error('The seed has an Accra & Tema zone');

/** A staff context of the application under one key, at the hubs given. */
export const staffContext = (
  key: string,
  principalId: string = randomUUID(),
  hubs: readonly string[] = [HUB_A],
): SecurityContext => ({
  principalType: 'STAFF',
  principalId,
  sessionId: randomUUID(),
  surface: 'OPS_PORTAL',
  authorizationKey: key,
  hubScopeMode: 'SET',
  authorizedHubIds: [...hubs],
  correlationId: 'doorstep-orders',
});

export interface Refused {
  readonly code: string;
  readonly detail?: string;
  readonly hint?: string;
}

/** The rows a statement returns as the application's login under a context, or the refusal's SQLSTATE, DETAIL and HINT. */
export async function asApplication(
  routes: VendorRoutes,
  context: SecurityContext,
  text: string,
): Promise<Record<string, unknown>[] | Refused> {
  try {
    return await routes.built.service.transactionWithContext(
      context,
      async (tx) => (await tx.execute(sql.raw(text))).rows,
    );
  } catch (error) {
    const server = serverErrorIn(error);
    return {
      code: server?.code ?? 'other',
      ...(server?.detail === undefined ? {} : { detail: server.detail }),
      ...(server?.hint === undefined ? {} : { hint: server.hint }),
    };
  }
}

/** The rows of a statement that must succeed. */
export function rowsOf(result: Record<string, unknown>[] | Refused): Record<string, unknown>[] {
  if (!Array.isArray(result)) throw new Error(`refused: ${JSON.stringify(result)}`);
  return result;
}

/** The orders of one closed intake, one for each entry of `parcels`, in their order. */
export async function doorstepOrders(
  routes: VendorRoutes,
  vendor: ArrangedVendor,
  days: ManifestDays,
  parcels: readonly DoorstepFacts[],
  /** An individual sender whose request this is, in place of the Vendor's. */
  individual?: { readonly adHocSenderId: string },
): Promise<string[]> {
  const count = parcels.length;
  const done = await handOver(routes, vendor, days, {
    collected: [count],
    declared: [count],
    photos: true,
    bulkPhotos: true,
    ...(individual === undefined ? {} : { adHocSenderId: individual.adHocSenderId }),
  });
  const intake = done.intakes[0]?.id ?? '';
  const stopId = done.run.stops[0]?.id ?? '';
  await routes.admin.query(
    `update collection_record set handshake_channel = 'PORTAL', handshake_confirmed_at = $2 where pickup_stop_id = $1`,
    [stopId, new Date(Date.now() - 3 * 60 * 60 * 1000)],
  );
  rowsOf(
    await asApplication(
      routes,
      staffContext('hub.intake.count'),
      `select * from melarc.finish_check_in('${intake}', true, ${String(count)})`,
    ),
  );
  const arrived = await routes.rows<{ id: string }>(
    `select id from intake_parcel where pickup_intake_id = $1 order by ordinal`,
    [intake],
  );
  const itemizer = staffContext('hub.intake.itemize');
  const orders: string[] = [];
  for (const [index, parcel] of arrived.entries()) {
    const given = parcels[index] ?? {};
    const zone = given.zone ?? DEFAULT_ZONE;
    const date = given.date ?? days.day;
    const facts = {
      order_id: randomUUID(),
      code: `ORD-D${randomUUID().slice(0, 6).toUpperCase()}`,
      initial_commitment_id: randomUUID(),
      parcel_id: parcel.id,
      recipient: {
        name: given.name ?? 'Ama Mensah',
        phone: given.phone ?? '+233200000001',
        location: {
          address: given.address ?? '12 Madina Estate',
          landmark: given.landmark ?? 'Near the market',
        },
      },
      origin_zone_snapshot: { scope: 'SERVICE_AREA', zone_code: 'ORIGIN' },
      destination_zone_snapshot: {
        scope: 'SERVICE_AREA',
        zone_id: zone?.id,
        zone_code: zone?.code,
        zone_name: zone?.name,
        service_area: zone?.serviceArea,
      },
      destination_zone_resolution: 'SERVER_RESOLVED',
      declared_value_minor: null,
      is_serialized_goods: false,
      serial_imei: null,
      requested_delivery_date: null,
      derived_delivery_date: date,
      size_class: 'SMALL',
      carrier_cost_minor: null,
      carrier_waybill_evidence_id: null,
      is_high_value: given.isHighValue ?? false,
      high_value_evidence_ids: [],
      lane: 'DOORSTEP',
      commercial_mode: null,
      payer_override:
        given.intent === 'SPLIT'
          ? {
              payer_intent: 'SPLIT',
              split_basis: 'FIXED_AMOUNT',
              split_sender_amount_minor: given.splitSenderMinor ?? 0,
            }
          : { payer_intent: given.intent ?? 'RECIPIENT_PAYS' },
      price_components_snapshot: {
        total_minor: given.premium === true ? 4000 : 3500,
        currency: 'GHS',
        components: [
          {
            kind: 'SERVICE_AREA_BASE_FEE',
            amount_minor: 3500,
            hub_id: HUB_A,
            setting_key: 'service_area_base_fee',
            scope_ref: zone?.serviceArea,
            effective_version: 1,
          },
          ...(given.premium === true
            ? [
                {
                  kind: 'CORRIDOR_OFF_DAY_FEE',
                  amount_minor: 500,
                  hub_id: HUB_A,
                  setting_key: 'service_area_off_day_fee',
                  scope_ref: zone?.serviceArea,
                  effective_version: 1,
                },
              ]
            : []),
        ],
      },
      commitment: {
        default_date: date,
        requested_date: null,
        committed_date: date,
        window_start: '10:00',
        window_end: '16:00',
      },
    };
    const [made] = rowsOf(
      await asApplication(
        routes,
        itemizer,
        `select order_id from melarc.itemize_order('${intake}', '${JSON.stringify(facts).replaceAll("'", "''")}'::jsonb)`,
      ),
    );
    orders.push(String(made?.order_id));
  }
  rowsOf(
    await asApplication(
      routes,
      staffContext('hub.intake.close'),
      `select previous_state from melarc.close_intake('${intake}', null, null)`,
    ),
  );
  return orders;
}
