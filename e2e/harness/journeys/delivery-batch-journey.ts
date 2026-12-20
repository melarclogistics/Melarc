import { randomUUID } from 'node:crypto';

import { expect, test, type Page } from '@playwright/test';

import { arrange } from '../database.ts';
import { answerWords } from './delivery-diagnostics.ts';
import { violationsOf } from './delivery-exception-facts.ts';
import {
  batchDistinctionProblems,
  describeDay,
  orderOfStops,
  stopsCarryingANumber,
  type PoolSeen,
} from './delivery-facts.ts';
import {
  collectTheParcels,
  evidence,
  expectParcelsWaitInQueueAndPool,
  onTheHubDay,
  readAs,
  readTheCommittedDay,
  runOf,
  saveDraftRun,
  type MadeParcel,
  type ParcelSpec,
  type Step,
} from './delivery-world.ts';
import { fromPage } from './pages.ts';
import type { JourneyContext } from './staff-journeys.ts';

/**
 * **An ordinary parcel and a parcel of a corridor promised for its batch day, told apart by what the pool says of each, and each saved on a draft of its own day** (SLICE-002 task E6, the journey E6.3a; the acceptance
 * record's rows X80 and X82, **the legs that need no scheduler**, Batch 12 round 2). Two recipient-paid doorstep parcels, made on the real intake screens from one arranged collection, are an ordinary parcel (Madina/Adenta,
 * promised the first working day after its custody) and a **Kasoa Corridor parcel, which the order form promises its corridor's next batch day, Friday** (the seed's own: the arrangement writes it again so that a
 * journey that moved it earlier in a whole-list run leaves the walk the seed's day). The journey **reads what the real stack promised each and asserts it against the day determined without the stack**
 * (\`readTheCommittedDay\`, the corridor's served days named), **reads the pool of each parcel's own day** and asserts that **the ordinary parcel is in the pool of its day and the corridor parcel in the pool of its batch
 * day (and in the other's only where the two days are the same day), that the pool tells the corridor parcel a batch day and the ordinary one none, and that it ranks the corridor parcel above it**
 * (\`batchDistinctionProblems\`), that **a parcel is refused a draft of the other's day** (\`400\`, \`date_mismatch\`, and nothing made), and then **saves each on a draft of its own day** on the real pool and builder, with no
 * rider: the way on from the pool carries the day, so the builder opens on it (\`saveDraftRun\`).
 *
 * **The walk's ids** (SLICE-002-ACCEPTANCE.md): X80 (an ordinary parcel, told apart from a future batch parcel: the pool and the draft of each) and X82 (a Kasoa parcel promised its batch day, in the pool
 * of that day only and on a draft of it). **What stays blocked, by name, in E6.6**: the morning text of each (the day-end lane's, which ticks every fifteen minutes, the owner's value) and the heads-up of an enabled zone
 * against a disabled one (the setting \`heads_up_sms_zone\` has no operation or arrangement, and the send is the lane's): **no text is claimed here and the capture sink is not read**.
 *
 * **The criteria it asserts** (cited for what is asserted and no more): \`AC-SLICE-002-01\` (each parcel is planned with no call made), \`-49\` (a run's date is its orders' committed date: a parcel is refused a draft
 * of another day, and a future draft is allowed), \`-50\` (the pool is grouped by zone and tells each parcel its priority with the facts it rests on, the corridor's batch day among them), \`-51\` (an unassigned draft is
 * allowed, and the first save reserves the parcel).
 *
 * **What is real and what stands in** (annotated): the screens are the real Ops Portal against the real API, database and worker; the rider's half is the handset client (no Rider app exists); the orders' collection is
 * arranged (\`add-collected-delivery\`, place 4: custody dated the hub's previous day at noon) and so is the corridor's batch day (\`set-corridor-batch-day\`, the seed's own Friday).
 *
 * **What it does not walk, and why.** The release, the calls, the approval, the receipt and the start of either draft (the corridor's is for a day that is not today unless today is a Friday: a run is released only on
 * its own day, and the other journeys of E6 walk that); the price of a corridor parcel moved off its batch day (X66, which \`E6.6\` declares); a real provider.
 *
 * **The day.** It needs no day of the hub's calendar: it plans for the days the orders are promised for and runs on a Sunday too (the orders are promised the Monday, and the corridor parcel its Friday), and it is
 * deferred, never waited for, when the hub's day has fewer than the minutes it asks for. **The evidence of the three engines over HTTPS is owed to the hosted run**; run locally (\`chromium-secret\`, plain HTTP) it is a
 * diagnostic. A step whose screen or API is wrong is a finding of E2 to E5 and is reported, never patched here.
 */
const PLACE = '4';
const PARCELS: readonly [ParcelSpec, ParcelSpec] = [
  {
    name: 'Efua Mensima',
    phone: '024 410 2601',
    address: '6 Madina Zongo Road, by the clinic',
    size: 'Small',
    landmark: 'Beside the grey wall',
  },
  {
    name: 'Yaa Dankwa',
    phone: '024 410 2602',
    address: '11 Weija Junction Road, by the lorry park',
    size: 'Small',
    landmark: 'Under the billboard',
    zone: 'Kasoa Corridor',
  },
];

/** E6.3a: the ordinary parcel and the corridor parcel on its batch day, in the pool and on a draft of each one's own day. */
export async function deliveryBatch(journey: JourneyContext): Promise<void> {
  await onTheHubDay(journey, (today, step) => walk(journey, today, step), {
    minutes: 8,
    anyDay: true,
  });
}

/** A draft of a day as the API reads it: a draft with the parcels given in their order, for the day given, with no rider and no release. */
async function expectDraft(
  page: Page,
  run: { readonly id: string },
  day: string,
  parcels: readonly MadeParcel[],
): Promise<void> {
  const draft = await runOf(page, run.id);
  expect(draft.body.state, 'a saved run is a draft').toBe('DRAFT');
  expect(draft.body.service_date, 'the run is for the day its parcel is promised for').toBe(day);
  expect(orderOfStops(draft.body.stops)).toEqual(parcels.map((parcel) => parcel.orderId));
  expect(
    stopsCarryingANumber(draft.body.stops),
    'stops of the staff read of the draft that carry a number to dial',
  ).toBe(0);
  expect([draft.body.assigned_rider_id, draft.body.released_for_confirmation_at]).toEqual([
    null,
    null,
  ]);
}

async function walk(journey: JourneyContext, today: string, step: Step): Promise<void> {
  const { page, stack } = journey;
  const database = stack.database.name;

  evidence(
    'real API and real screens: the intake (check-in, the two orders, the close), the confirmation list, the pool of each parcel’s own day and the builder, all through the Ops Portal in a browser against the real API, database and worker',
  );
  evidence(
    'handset API (no rider app exists): the rider’s sign-in, its hand-over of the collection and, on a working day, its check-in, as the rider’s own session; no rider screen is walked',
  );
  evidence(
    'arranged data (closed list): add-collected-delivery (place 4: custody dated the previous hub day at noon), set-corridor-batch-day (the seed’s own Friday, written again), lapse-rider-challenge-window; the demonstration vendor and riders are the reference fixture',
  );
  evidence(
    'no capture provider is read and no text is claimed: the morning text and the heads-up of each parcel are the day-end lane’s, which cannot be ticked (blocked by name in E6.6)',
  );

  step(
    'the arranged data: the Kasoa corridor’s batch day is the seed’s own, Friday, written again so that no earlier journey of a whole-list run has moved it',
  );
  expect(
    await arrange(database, 'set-corridor-batch-day', 'KASOA_CORRIDOR', 'FRI'),
    'the corridor’s batch day is written',
  ).toBe(1);

  const { parcels } = await collectTheParcels(
    journey,
    step,
    { place: PLACE, specs: PARCELS },
    today,
  );
  const [ordinary, corridor] = parcels;
  if (ordinary === undefined || corridor === undefined) throw new Error('two parcels were made');

  step(
    'the days the parcels are promised for, read from the orders and held to the days determined without the stack',
  );
  const ordinaryDay = await readTheCommittedDay(page, [ordinary], today);
  const corridorDay = await readTheCommittedDay(page, [corridor], today, ['FRI']);

  step('each parcel waits for its call, in the confirmation list and in the pool of its own day');
  await expectParcelsWaitInQueueAndPool(page, [ordinary], ordinaryDay);
  await expectParcelsWaitInQueueAndPool(page, [corridor], corridorDay);

  step(
    'X80 and X82: the pool tells the ordinary parcel from the corridor parcel on its batch day, by its own facts',
  );
  const poolOf = async (day: string): Promise<readonly PoolSeen[]> =>
    (
      await readAs<{ items: PoolSeen[] }>(
        page,
        `/api/v1/ready-pool?service_date=${day}&page_size=100`,
      )
    ).body.items;
  const ordinaryPool = await poolOf(ordinaryDay);
  const corridorPool = ordinaryDay === corridorDay ? ordinaryPool : await poolOf(corridorDay);
  const listed = (pool: readonly PoolSeen[], parcel: MadeParcel): PoolSeen | undefined =>
    pool.find((each) => each.order_id === parcel.orderId);
  expect(
    batchDistinctionProblems({
      ordinary: {
        code: ordinary.code,
        day: ordinaryDay,
        own: listed(ordinaryPool, ordinary),
        inTheOthersPool: listed(corridorPool, ordinary) !== undefined,
      },
      corridor: {
        code: corridor.code,
        day: corridorDay,
        own: listed(corridorPool, corridor),
        inTheOthersPool: listed(ordinaryPool, corridor) !== undefined,
      },
    }),
    `the ordinary parcel (${describeDay(ordinaryDay)}) and the corridor parcel on its batch day (${describeDay(corridorDay)}), told apart by the pool`,
  ).toEqual([]);

  if (ordinaryDay !== corridorDay) {
    step('AC-49: a parcel is refused a draft of the other parcel’s day, and nothing is made');
    for (const [parcel, otherDay] of [
      [ordinary, corridorDay],
      [corridor, ordinaryDay],
    ] as const) {
      const refused = await fromPage(page, 'POST', '/api/v1/delivery-runs', {
        body: { order_ids: [parcel.orderId], service_date: otherDay },
        headers: { 'idempotency-key': randomUUID() },
      });
      expect(
        [refused.status, (refused.body as { code?: string }).code],
        `a draft of ${describeDay(otherDay)} for ${parcel.code} answered ${answerWords(refused.status, refused.body)}`,
      ).toEqual([400, 'VALIDATION_FAILED']);
      expect(
        violationsOf(refused.body).map(
          (violation) => `${violation.pointer ?? ''} ${violation.rule}`,
        ),
        'the parcel is refused for the day, and for nothing else',
      ).toEqual(['/order_ids/0 date_mismatch']);
    }
  }

  step(
    'X80: the ordinary parcel is saved on a draft of its own day on the real pool and builder, with no rider',
  );
  const ordinaryRun = await saveDraftRun(page, [ordinary], ordinaryDay);
  await expectDraft(page, ordinaryRun, ordinaryDay, [ordinary]);

  step(
    'X82: the corridor parcel is saved on a draft of its batch day, a future day unless today is the batch day, with no rider',
  );
  const corridorRun = await saveDraftRun(page, [corridor], corridorDay);
  await expectDraft(page, corridorRun, corridorDay, [corridor]);
  expect(corridorRun.id, 'two parcels of two days are two runs').not.toBe(ordinaryRun.id);

  test.info().annotations.push({
    type: 'pending',
    description:
      'X80 and X82, the legs of the lane: the morning text of each parcel and the heads-up of an enabled zone against a disabled one are the day-end lane’s (it ticks every 15 minutes, the owner’s value, and nothing makes it tick) and the zone setting heads_up_sms_zone has no operation or arrangement; blocked by name in E6.6, never claimed here',
  });
}
