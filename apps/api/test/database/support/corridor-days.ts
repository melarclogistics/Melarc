import type pg from 'pg';
import { expect } from 'vitest';

import { HUB_A } from './staff-routes.js';

/**
 * **The Kasoa corridor is the dearer place on every day the hub serves** (the owner's decision 5 of 22 December 2026: a case about money must mean the same on every day of the week). The seed prices the corridor at the flat
 * fee of Accra & Tema on its batch day, **Friday**, and at its own, higher off-day fee on any other day the hub serves, and an order is committed for the first day the hub serves after the day custody passed (or for today,
 * where a released draft is arranged for it): on a Friday a move into the corridor costs what the order already cost, so nothing is repriced, no payer's share rises and a case that asks for an agreement to a dearer price
 * finds none to ask for (found on Thursday 3 December 2026, when twelve cases failed from 03:00 to the end of that day and passed on every other; the same sensitivity of the consent cases was found on 22 December 2026).
 *
 * The next version of the corridor's base fee is written with the same amount for **Sunday**, a day the hub does not serve, so that every day it does serve is an off day for the corridor. The seed's own version stays as it was
 * (settings are versioned), and the end-to-end arrangement `set-corridor-batch-day` does the same for the journeys. A case about the batch day itself (the price of a premium day against the batch day) names its own days
 * and does not use this.
 */
export async function moveTheCorridorsFlatFeeToSunday(
  admin: Pick<pg.Client, 'query'>,
): Promise<void> {
  const made = await admin.query(
    `insert into hub_setting (id, hub_id, setting_key, scope_ref, version, value, unit, effective_from, created_by)
     select gen_random_uuid(), s.hub_id, s.setting_key, s.scope_ref, s.version + 1,
            jsonb_build_object('amount_minor', s.value -> 'amount_minor', 'days', jsonb_build_array('SUN'::text)),
            s.unit, clock_timestamp(), s.created_by
       from hub_setting as s
      where s.hub_id = $1 and s.setting_key = 'service_area_base_fee' and s.scope_ref = 'KASOA_CORRIDOR'
        and s.version = (select max(v.version) from hub_setting as v where v.hub_id = s.hub_id and v.setting_key = s.setting_key and v.scope_ref = s.scope_ref)`,
    [HUB_A],
  );
  expect(made.rowCount).toBe(1);
}
