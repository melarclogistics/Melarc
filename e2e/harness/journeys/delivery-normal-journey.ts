import { randomUUID } from 'node:crypto';

import { expect } from '@playwright/test';

import { arrange } from '../database.ts';
import { readTexts } from '../messages.ts';
import { signInAs } from './actions.ts';
import {
  destinationsOf,
  e164Of,
  expectationProblems,
  landmarkProblems,
  landmarksAreDistinct,
  morningTextProblems,
  orderOfStops,
  pause,
  spokenOf,
  textsSince,
} from './delivery-facts.ts';
import {
  approveTheLoad,
  asRider,
  assignTheDraftsRider,
  collectTheParcels,
  correctTheNumber,
  ensureDeliveryWorld,
  evidence,
  expectNoActsOfTheLoad,
  expectNoStartControl,
  expectParcelsWaitInQueueAndPool,
  expectRefusedTheActsOfTheLoad,
  expectRefusedTheStart,
  finding,
  moveTheStopUp,
  onTheHubDay,
  openTheRun,
  orderStates,
  planTheDraft,
  probeTheCalendarGate,
  readAs,
  readTheCommittedDay,
  releaseTheRun,
  riderCalls,
  runOf,
  sendTheTextNow,
  type ConfirmationRead,
  type MadeParcel,
  type ParcelSpec,
  type RunRead,
  type Step,
} from './delivery-world.ts';
import { clearBrowser, fromPage } from './pages.ts';
import type { JourneyContext } from './staff-journeys.ts';
import { worldOf } from './world.ts';

/**
 * **The normal path, N1 to N9, walked on the real stack, in two journeys** (acceptance section 1.1; SLICE-002 task E6). Two recipient-paid doorstep parcels, made on the real intake screens from an arranged collection,
 * wait in the confirmation list and the pool (N1); an officer saves them as a draft, orders the stops and assigns the rider (N2, N3); the rider has no call to make until the release (N3b); **one parcel's delivery text
 * is sent early by Ops on the real screen and read in the capture sink** (N3c); the rider's call on that parcel is **not answered**, then answered, and each parcel captures a landmark of its own (N4, N6); the fixture
 * approver holds the load approved (N7); **an officer corrects the other parcel's number on the real screen: the approval ends, the parcel is called again under the new version and approved again** (N5, N7); the rider
 * receives the exact load (and the retry of the receipt answers the same receipt) (N7b); an officer is refused the start and the assigned rider starts (N8); and the rider's read of the stops shows the landmark of its
 * last call (N9).
 *
 * **Two journeys, cut where the calendar cuts.** **E6.2a (`deliveryNormalPlanning`) is the planning half, N1 to N3, and it stands on the orders' own day, not on today**: the real itemization promises each order the
 * first working day after its custody, which the arrangement dates the day before, so the orders are promised for **today on a working day and for the Monday on a Sunday**; the journey **reads that day from the orders**
 * and plans the queue, the pool, the draft, the assignment, the rider's planning read and the order of the stops for it, so it runs on every day on which the hub's intake can be made. **E6.2b
 * (`deliveryNormalWalk`) is N3b to N9, from the release on**: a run is released, approved, received and started only on its own day, so it needs the orders' own day to be today and **is skipped, with the reason, on
 * any other**, and it goes on with the run, the parcels and the rider's own session that E6.2a leaves for it (`CARRIED`; run alone it fails and says so). **As of 20 December 2026 (a Sunday) E6.2b had not run on the
 * real stack**: it is next walkable from Mon 21 Dec 2026 00:00 hub time. On a day that is not the orders' day, E6.2a ends by **asking the real stack what it answers to the next steps and telling it**
 * (`probeTheCalendarGate`, annotated as findings, never asserted).
 *
 * **The walk's ids** (SLICE-002-ACCEPTANCE.md, 1.1): E6.2a: N1, N2, N3. E6.2b: N3b, N3c, N4, N5 (the Ops half: an officer's corrected number applied at once; the Vendor's own submission is the vendor portal's and
 * is not walked), N6, N7, N7b, N8, N9.
 *
 * **The criteria it asserts** (cited for what is asserted and no more). **E6.2a:** `AC-SLICE-002-01` (planned with no call made), `-10` (the sequence is the one the officer set, by its own act: that a rider may work out of
 * order is the door's, `SLICE-003`), `-11` and `-51` (one order is on one run, and an unassigned draft is allowed and the first save reserves), `-25` (the rider reads its draft as planning and has no call until the
 * release), `-49` (the run's date is its orders' committed date), `-50` (the pool is grouped by zone, with visits and priority). **E6.2b:** `-02` (every attempt, the missed call too, is a record of the parcel), `-03`
 * (only a confirmed call clears an order), `-06` (the landmark of the call that counts reaches the stop, after the start), `-09` (assignment, release and approval are three acts, each leaving the run a draft until the
 * rider's receipt), `-13` (one parcel not called refuses the whole approval), `-16` (the approval is Ops's, the receipt the rider's, the start the rider's alone: an officer is refused the start and a real Senior Ops the
 * approval, the receipt and the recall), `-19` (the start moves only the orders to out for delivery), `-24` (a corrected number resets the confirmation and ends the approval, and a call about the old number counts for
 * nothing), `-33` (the call that counts is the rider's), `-48` and `-72` (the delivery text: the parcel and the recipient's own exact fee, no number, code, link or payment method, sent early by Ops, **releasing the run
 * sent nothing**, the sender and the other recipient told nothing), `-52` (the release is its own act), `-59` (an approval ends with a change of what it judged, and a stale receipt is refused), `-60` (every blocker is
 * told, on the page and in the refusal, and a refused attempt changes nothing; that the attempt is kept is the database's), `-61` (the rider receives the exact approved list once), `-64` (the approved load is in the
 * rider's read, with no text), `-65` (one expectation for each owing parcel, recorded once). `-69` is cited for the one thing a text can show of it: **a routine missed call sends the Vendor no text** (the portal's
 * feed is not read).
 *
 * **What is real and what stands in** (annotated, each half for what it uses): the screens are the real Ops Portal against the real API; the rider's half is the handset client (no Rider app exists); the approval is
 * made by the **fixture approver**, a role the seed does not hold, through the real screens (a real Senior Ops session is refused and offered no control); the orders' collection is arranged
 * (`add-collected-delivery`) and the hub's morning time is set by an arrangement (`set-morning-sms-time`: **the owner has not set it**, D-02-53(a); its value, 23:59, is the harness's, so that no scheduled text can
 * race the early one); the texts reach the **capture sink only**, and no real provider is contacted.
 *
 * **Probed and told, not asserted.** The rider's filtered read of its calls (`listRecipientConfirmations` with `delivery_run_id`) and its read of the commitments of an order of its own run
 * (`listDeliveryCommitments`) were found, by a database test of Part A, to answer a rider an empty page and a 404 of a released draft, where the contract says the filter narrows to the stops of one run and the rider that
 * holds the call reads the commitments (and, in its own words, that a rider's items name their run only once it is dispatched). E6.2b **asserts the rider's unfiltered read** (which is proved: nothing of the run before
 * the release, both calls after it) and **asks the two reads and annotates what the real API answered** (`finding`), once after the release and once after the receipt, when the run is dispatched; it asserts neither,
 * until the lead has ruled whether the API or the contract is the one to change.
 *
 * **What it does not walk, and why.** The **scheduled** morning text (and the early send followed by the scheduler, the heads-up, a retry of a notice, the failed first day and the day-two assistance): the day-end lane runs
 * every fifteen minutes in the stack, the owner's value pins it, and no arrangement may trigger it, so those rows are **blocked by name** in the journey that declares them, with the database test that proves each at the
 * API; the Vendor's own submission of a corrected number (the vendor portal does not exist; its API is `VendorBrowser`'s, which needs the secret of the vendor of the whole list's run); the Rider app's screens, in-app
 * notice and push (`SLICE-016`, `AC-SLICE-002-15` and `-18` are owed there); the door and everything after the start (`SLICE-003`).
 *
 * **The day and the evidence.** E6.2a asks for about twelve minutes of the hub's day on a working day (both halves' time; it waits for the next day when fewer are left) and none on a Sunday; E6.2b needs about
 * eight, and never waits for another day (a new day would be a new walk). The prelude is E6.0's. **The evidence of the three engines over HTTPS is owed to the hosted run**, and the plain run in Chromium is a
 * diagnostic. A step whose screen or API is wrong is a finding of E2 to E5 and is reported, never patched here. Both parcels cost the same (the fee inside the service area is flat), so an amount carried by the wrong
 * parcel cannot be told by its figure: the expectations and the approval are matched by order, and the one thing the journey cannot see is a swap of equal figures.
 */
const PLACE = '1';
const MORNING_TIME = '23:59';
const PARCELS: readonly ParcelSpec[] = [
  {
    name: 'Abena Tetteh',
    phone: '024 410 2301',
    address: '21 Dome Road, by the market',
    size: 'Small',
    landmark: 'Next to the green gate',
  },
  {
    name: 'Kwame Asare',
    phone: '024 410 2302',
    address: '5 Kwabenya Road, past the chapel',
    size: 'Medium',
    landmark: 'Under the mango tree',
  },
];
/** What the second call of the corrected parcel captures, and the number the officer corrects it to. */
const SECOND_LANDMARK = 'Beside the water tank';
const CORRECTED_PHONE = '024 410 2399';
const STALE_LANDMARK = 'A landmark of the number that was corrected';

/** What the planning half leaves for the walk from the release on: the orders' day, the run, the two parcels, the rider's own session and the texts the sink held when the walk began. Kept for the run's database, as the world is. */
interface Carried {
  readonly day: string;
  readonly parcels: readonly [MadeParcel, MadeParcel];
  readonly run: { readonly id: string; readonly code: string };
  /** The rider's token: a credential, held in memory only and never printed. */
  readonly token: string;
  readonly textsBefore: ReadonlySet<string>;
}
const CARRIED = new Map<string, Carried>();

/** E6.2a: the orders, the queue and the pool, the draft, the assignment and the order of the stops (N1 to N3), on the orders' own day, whatever today is. */
export async function deliveryNormalPlanning(journey: JourneyContext): Promise<void> {
  await onTheHubDay(journey, (today, step) => planningHalf(journey, today, step), {
    minutes: 12,
    anyDay: true,
  });
}

/** E6.2b: the release, the early text, the calls, the approval, the corrected number, the receipt, the start and the rider's read (N3b to N9), on the day the planning half planned for, which must be today. */
export async function deliveryNormalWalk(journey: JourneyContext): Promise<void> {
  await onTheHubDay(journey, (day, step) => releasedHalf(journey, day, step), {
    minutes: 8,
    continues: true,
    fromTheRelease: () => CARRIED.get(journey.stack.database.name)?.day,
  });
}

/** What a rider's handset can read and do, as a rider's session. */
type AsTheRider = ReturnType<typeof asRider>;

/**
 * **The rider's filtered read of its calls, asked and told** (`listRecipientConfirmations` with `delivery_run_id`). The contract says the filter narrows to the stops of one run, **and that a rider's items name their run
 * only once it is dispatched** (while the run is a draft the rider sees the call and not the run), so the two statements meet in a released draft: Part A's database test found the filtered read of a rider answers an
 * empty page there. What the real API answers at the moment asked, beside the rider's own unfiltered read of the same calls, is annotated as a finding and **not asserted**.
 */
async function askTheFilteredCalls(
  asTheRider: AsTheRider,
  runId: string,
  orderIds: readonly string[],
  when: string,
): Promise<void> {
  const unfiltered = await asTheRider.get('/api/v1/recipient-confirmations?page_size=100');
  const own =
    unfiltered.status === 200
      ? (
          (unfiltered.body.items ?? []) as { order_id: string; delivery_run_id?: string | null }[]
        ).filter((item) => orderIds.includes(item.order_id))
      : [];
  const named = own.filter((item) => item.delivery_run_id === runId).length;
  const answer = await asTheRider.get(
    `/api/v1/recipient-confirmations?delivery_run_id=${runId}&page_size=100`,
  );
  const held =
    answer.status === 200
      ? ((answer.body.items ?? []) as { order_id: string }[]).filter((item) =>
          orderIds.includes(item.order_id),
        ).length
      : 0;
  finding(
    `${when}: listRecipientConfirmations with delivery_run_id of the run, read by the rider it is assigned to, answered ${String(answer.status)} with ${String(held)} of the ${String(orderIds.length)} calls of the run; the rider’s unfiltered read holds ${String(own.length)} of them and names the run on ${String(named)}. ${
      held === orderIds.length
        ? 'The filter holds every call of the run.'
        : 'The filter holds fewer calls of the run than the unfiltered read does: the contract says it narrows to the stops of one run and that a rider’s items name the run only once it is dispatched; not asserted here, and the lead’s to rule on.'
    }`,
  );
}

/**
 * **The rider's read of the commitments of an order of its own run, asked and told** (`listDeliveryCommitments`): the contract says the rider that holds the order's call reads it, and Part A found it answers a
 * 404 to the rider of a released draft. What the real API answers at the moment asked is annotated as a finding and **not asserted**.
 */
async function askTheCommitments(
  asTheRider: AsTheRider,
  orderId: string,
  when: string,
): Promise<void> {
  const answer = await asTheRider.get(`/api/v1/orders/${orderId}/delivery-commitments`);
  const count = answer.status === 200 ? ((answer.body.items ?? []) as unknown[]).length : 0;
  finding(
    `${when}: listDeliveryCommitments of an order of the rider’s own run, read by that rider, answered ${String(answer.status)}${answer.code === undefined ? '' : ` ${answer.code}`}${answer.status === 200 ? ` with ${String(count)} commitment(s)` : ''}. ${
      answer.status === 200
        ? 'The rider reads it, as the contract says.'
        : 'The contract says the rider that holds the order’s call reads it: not asserted here, and the lead’s to rule on.'
    }`,
  );
}

async function planningHalf(journey: JourneyContext, today: string, step: Step): Promise<void> {
  const { page, context, stack } = journey;

  evidence(
    'real API and real screens: the intake, the queue and the pool, the builder and the run’s page (assign, the order of the stops), all in a browser against the real API, database and worker',
  );
  evidence(
    'handset API (no rider app exists): the rider’s sign-in, its hand-over of the collection and, on a working day, its check-in, and its read of its own draft and of its calls, as the rider’s own session; no rider screen is walked',
  );
  evidence(
    'arranged data (closed list): add-collected-delivery (custody dated the previous hub day at noon), lapse-rider-challenge-window; the demonstration vendor and riders are the reference fixture',
  );

  const { world, token, parcels, textsBefore } = await collectTheParcels(
    journey,
    step,
    { place: PLACE, specs: PARCELS },
    today,
  );
  const { dana, rider } = world;
  const asTheRider = asRider(rider, token);
  const [a, b] = parcels;
  if (a === undefined || b === undefined) throw new Error('two parcels were made');
  const orderIds = parcels.map((parcel) => parcel.orderId);
  expect(landmarksAreDistinct([a.landmark, b.landmark, SECOND_LANDMARK])).toBe(true);

  step('the day the orders are promised for, read from the orders');
  const day = await readTheCommittedDay(page, parcels, today);

  step(
    'N1: the parcels wait in the confirmation list, on its screen, and in the pool of their day',
  );
  await expectParcelsWaitInQueueAndPool(page, parcels, day);
  await page.goto('/pre-dispatch-confirmation?view=ALL');
  for (const parcel of parcels) {
    await expect(
      page.getByText(parcel.code).filter({ visible: true }).first(),
      `${parcel.code} is listed among the parcels waiting for a call`,
    ).toBeVisible();
  }

  step(
    'N2: the real pool and builder save a draft with both, the first parcel first, with no rider; the first save reserves',
  );
  const run = await planTheDraft(page, parcels, [a, b], day);
  await clearBrowser(context);

  step(
    'N3: the rider is assigned and reads the draft as planning work; the second stop is moved first on the run’s page',
  );
  await signInAs(page, dana);
  await assignTheDraftsRider(page, run, rider, [a, b]);
  const planning = await asTheRider.get(`/api/v1/delivery-runs/${run.id}`);
  expect(planning.status, 'the assigned rider reads its draft').toBe(200);
  const planned = planning.body as unknown as RunRead;
  expect(planned.state).toBe('DRAFT');
  for (const stop of planned.stops) {
    expect(stop.planning, 'the draft is planning work: the card without the number').toBeTruthy();
    expect(stop.card ?? null, 'and no card with the number to dial before the release').toBeNull();
  }
  expect(
    JSON.stringify(planned),
    'the rider is told no recipient’s number before the release',
  ).not.toContain('+233');
  // The rider's own list of calls, unfiltered: the calls of other runs may be in it, so what is asserted is that none of this run's is.
  const none = await asTheRider.get('/api/v1/recipient-confirmations?page_size=100');
  expect(none.status).toBe(200);
  expect(
    (none.body.items as { order_id: string }[]).filter((item) => orderIds.includes(item.order_id)),
    'the rider holds no call of this run until it is released',
  ).toEqual([]);
  await moveTheStopUp(page, 2, b.code);
  const reordered = await runOf(page, run.id);
  expect(orderOfStops(reordered.body.stops), 'the sequence is the officer’s').toEqual([
    b.orderId,
    a.orderId,
  ]);
  expect(reordered.body.state).toBe('DRAFT');

  if (day !== today) {
    step(
      'the calendar gate: what the real stack answers on a day that is not the orders’ day (asked and told, never asserted)',
    );
    await probeTheCalendarGate(journey, { run, rider, token, committed: day, today });
  }

  CARRIED.set(stack.database.name, { day, parcels: [a, b], run, token, textsBefore });
}

async function releasedHalf(journey: JourneyContext, day: string, step: Step): Promise<void> {
  const { page, context, stack } = journey;
  const database = stack.database.name;
  const sink = stack.captureDirectory ?? '';
  const inbox = worldOf(stack).inbox;
  const carried = CARRIED.get(database);
  if (carried === undefined) {
    throw new Error(
      'The walk from the release on (E6.2b) goes on where the planning half (E6.2a) stopped, with its run, its parcels and the rider’s session, and E6.2a has not run to its end in this run. Run them together: --grep "row.4.and.5|row.4a|E6.0|E6.2".',
    );
  }
  expect(
    day,
    'the walk is of the orders’ own day: it is today, and the day it was planned for',
  ).toBe(carried.day);
  const {
    parcels: [a, b],
    run,
    token,
    textsBefore,
  } = carried;
  const orderIds = [a.orderId, b.orderId];
  const textsOf = (parcel: MadeParcel) =>
    textsSince(textsBefore, readTexts(sink)).filter((text) => text.destination === parcel.e164);

  evidence(
    'real API and real screens: the run’s page (release; the approval twice; the refusals of a real Senior Ops session; the blocker told), the parcel’s page (the early delivery text) and the order’s page (a corrected number), all in a browser against the real API, database and worker',
  );
  evidence(
    'handset API (no rider app exists): the rider’s calls (one unanswered, then answered; the other confirmed; one about the old number), its refused and its accepted receipt of the load, and its start, as the rider’s own session; no rider screen is walked',
  );
  evidence(
    'capture provider (no real provider): the delivery text Ops sent early is read from the capture sink the real worker writes; the sender and the other recipient got no text; the scheduled send is blocked (the day-end lane cannot be triggered)',
  );
  evidence(
    'fixture authority: the load is approved twice by "Fixture dispatch approver (e2e)", a role arranged by the harness because dispatch.run.dispatch is granted to no seeded bundle; a real Senior Ops session is shown refused (403) and offered no control',
  );
  evidence(
    'arranged data (closed list): set-morning-sms-time (the owner has not set it; the value is the harness’s); the collection and the rider’s challenge window are E6.2a’s',
  );

  step('the prelude, made by E6.0: a Senior Ops, the fixture approver and the rider');
  const world = await ensureDeliveryWorld(journey);
  const { dana, fay, rider } = world;
  const asTheRider = asRider(rider, token);
  await page.setViewportSize({ width: 1600, height: 1000 });

  step(
    'N3b: the run is released for calls, and the rider now holds both calls; no order moved and no text went',
  );
  await signInAs(page, dana);
  await openTheRun(page, run);
  expect(
    await arrange(database, 'set-morning-sms-time', MORNING_TIME),
    'the hub’s morning time is set (the owner has not set it)',
  ).toBeGreaterThan(0);
  await releaseTheRun(page);
  const released = await runOf(page, run.id);
  expect(released.body.state, 'the release is not the approval').toBe('DRAFT');
  expect(released.body.released_for_confirmation_at).not.toBeNull();
  const calls = await asTheRider.get('/api/v1/recipient-confirmations?page_size=100');
  expect(calls.status).toBe(200);
  expect(
    (calls.body.items as { order_id: string }[])
      .map((item) => item.order_id)
      .filter((id) => orderIds.includes(id))
      .toSorted(),
    'from the release the rider holds the call of each parcel',
  ).toEqual(orderIds.toSorted());
  await askTheFilteredCalls(asTheRider, run.id, orderIds, 'after the release, the run a draft');
  await askTheCommitments(asTheRider, a.orderId, 'after the release, the run a draft');
  const afterRelease = await asTheRider.get(`/api/v1/delivery-runs/${run.id}`);
  expect(
    (afterRelease.body as unknown as RunRead).stops
      .map((stop) => stop.card?.recipient_phone)
      .toSorted(),
    'the cards now carry the numbers to dial',
  ).toEqual([a, b].map((parcel) => parcel.e164).toSorted());
  expect(await orderStates(page, orderIds)).toEqual(
    Object.fromEntries(orderIds.map((id) => [id, 'AWAITING_RECIPIENT_CONFIRMATION'])),
  );
  await pause(3000);
  expect(
    textsSince(textsBefore, readTexts(sink)),
    'releasing the run sent nothing to anyone',
  ).toEqual([]);

  step(
    'N3c: Ops sends the first parcel’s delivery text early, on the parcel’s own page; the capture sink holds it',
  );
  await sendTheTextNow(page, a);
  const morning = await inbox.nextText({ to: a.e164 });
  const said = morning.text.reveal();
  expect(
    morningTextProblems(said, { code: a.code, amountMinor: a.priceMinor }),
    `the delivery text names ${a.code} and ${spokenOf(a.priceMinor)} and nothing it must not`,
  ).toEqual([]);
  expect(said, 'the text says the recipient’s own exact fee').toContain(spokenOf(a.priceMinor));
  await expect
    .poll(
      async () =>
        (
          await readAs<{ morning_notice?: { state: string } }>(
            page,
            `/api/v1/orders/${a.orderId}/confirmation`,
          )
        ).body.morning_notice?.state,
      { timeout: 30_000, intervals: [1000] },
    )
    .toMatch(/^(ACCEPTED|DELIVERED)$/);

  step(
    'N4: the rider’s call on the first parcel is not answered: a record of the parcel, no clearance, no word to the Vendor',
  );
  const missed = await riderCalls(rider, token, a, { outcome: 'unreachable', reason: 'NO_ANSWER' });
  expect(missed.read.state).toBe('AWAITING_ATTEMPT');
  expect(
    [missed.read.card.payer, missed.read.card.amount_due_minor, missed.read.card.payment_state],
    'the card says who pays and what to collect',
  ).toEqual(['RECIPIENT', a.priceMinor, 'DUE_AT_DOOR']);
  expect(missed.recorded.state, 'an unanswered call clears nothing').toBe('ATTEMPTED_NO_ANSWER');
  expect(missed.recorded.confirmation_attempts).toMatchObject([
    {
      outcome: 'unreachable',
      reason_code: 'NO_ANSWER',
      performed_by_actor_type: 'RIDER',
      superseded: false,
    },
  ]);
  expect((await orderStates(page, [a.orderId]))[a.orderId], 'the order is not cleared').toBe(
    'AWAITING_RECIPIENT_CONFIRMATION',
  );
  // The one text that exists is the early one: a routine missed call tells the Vendor, and nobody, nothing.
  await pause(3000);
  expect(
    destinationsOf(textsSince(textsBefore, readTexts(sink))),
    'a missed call sent no text to the Vendor or to anyone',
  ).toEqual([a.e164]);

  step(
    'N4 and N6: the rider calls again and is answered; each parcel captures a landmark of its own and is cleared',
  );
  const answered = await riderCalls(rider, token, a, {
    outcome: 'confirmed',
    landmark: a.landmark,
  });
  expect(answered.read.state).toBe('ATTEMPTED_NO_ANSWER');
  expect(answered.recorded.state).toBe('CONFIRMED');
  expect(
    answered.recorded.confirmation_attempts,
    'the unanswered call is kept, beside the answered one',
  ).toMatchObject([
    { outcome: 'unreachable', reason_code: 'NO_ANSWER' },
    { outcome: 'confirmed', performed_by_actor_type: 'RIDER' },
  ]);
  expect(answered.recorded.refined_location_note).toBe(a.landmark);
  const confirmedB = await riderCalls(rider, token, b, {
    outcome: 'confirmed',
    landmark: b.landmark,
  });
  expect(confirmedB.recorded.state).toBe('CONFIRMED');
  expect(confirmedB.recorded.refined_location_note).toBe(b.landmark);
  expect(await orderStates(page, orderIds), 'only a confirmed call clears an order').toEqual(
    Object.fromEntries(orderIds.map((id) => [id, 'READY_FOR_DISPATCH'])),
  );
  expect(
    (await readAs<RunRead>(page, `/api/v1/delivery-runs/${run.id}`)).body.blockers,
    'nothing keeps the load from being approved',
  ).toEqual([]);
  expect(
    textsOf(b),
    'the second recipient has been told nothing: its call is the rider’s, and its text is not due',
  ).toEqual([]);

  step(
    'the real Senior Ops session is refused the approval, the receipt and the recall, and is offered no control for them',
  );
  await openTheRun(page, run);
  await expectNoActsOfTheLoad(page, ['Approval of the load']);
  await expectRefusedTheActsOfTheLoad(page, run.id);
  await expectRefusedTheStart(page, run.id);
  await clearBrowser(context);

  step(
    'N7: the fixture approver approves the exact load on the real page: nothing moves, nothing is sent',
  );
  await signInAs(page, fay);
  await openTheRun(page, run);
  await approveTheLoad(page);
  const firstApproval = (await runOf(page, run.id)).body.approval;
  expect(firstApproval?.state).toBe('APPROVED');
  expect(firstApproval?.parcels.map((parcel) => parcel.clearance)).toEqual([
    'RIDER_CONFIRMED',
    'RIDER_CONFIRMED',
  ]);
  const firstRead = await asTheRider.get(`/api/v1/delivery-runs/${run.id}`);
  const firstLoad = (firstRead.body as unknown as RunRead).approved_load;
  expect(firstLoad, 'the rider reads the load that was approved').toMatchObject({
    approval_id: firstApproval?.id,
    parcel_count: 2,
  });
  await clearBrowser(context);

  step(
    'N5: an officer corrects the second parcel’s number on the real screen: the approval ends, the confirmation resets, the blocker is told',
  );
  await signInAs(page, dana);
  const bBefore = await asTheRider.get(`/api/v1/orders/${b.orderId}/confirmation`);
  const versionBefore = (bBefore.body as unknown as ConfirmationRead).contact_version;
  await correctTheNumber(page, b, CORRECTED_PHONE);
  const corrected = (await runOf(page, run.id)).body;
  expect(corrected.approval?.state, 'a corrected number ends the live approval').toBe('WITHDRAWN');
  expect(corrected.approval?.ended_cause).toMatch(
    /^(CONTACT_CHANGED|CONFIRMATION_CHANGED|ORDER_CHANGED)$/,
  );
  expect(
    corrected.blockers?.map((blocker) => [blocker.order_id, blocker.rule]),
    'the one parcel that must be called again is the only blocker, and it is told',
  ).toEqual([[b.orderId, 'not_called']]);
  expect(corrected.state, 'the run is still a draft').toBe('DRAFT');
  expect(
    await orderStates(page, orderIds),
    'the corrected parcel is awaiting its call again, the other is untouched',
  ).toEqual({
    [a.orderId]: 'READY_FOR_DISPATCH',
    [b.orderId]: 'AWAITING_RECIPIENT_CONFIRMATION',
  });
  const bAfter = await asTheRider.get(`/api/v1/orders/${b.orderId}/confirmation`);
  const bRecord = bAfter.body as unknown as ConfirmationRead;
  expect(bRecord.state, 'the confirmation reset').toBe('AWAITING_ATTEMPT');
  expect(bRecord.contact_version, 'the facts a call is about are new').not.toBe(versionBefore);
  expect(bRecord.card.recipient_phone, 'the rider is given the corrected number').toBe(
    e164Of(CORRECTED_PHONE),
  );
  await clearBrowser(context);

  step(
    'N5: a call about the old number counts for nothing, and the stale receipt of the old approval is refused',
  );
  const stale = await asTheRider.post(`/api/v1/orders/${b.orderId}/confirmation/attempts`, {
    body: {
      contact_version: versionBefore,
      outcome: 'confirmed',
      refined_location_note: STALE_LANDMARK,
    },
    headers: { 'idempotency-key': randomUUID() },
  });
  expect([
    stale.status,
    stale.code,
    (stale.body.details as { rule?: string } | undefined)?.rule,
  ]).toEqual([409, 'STATE_CONFLICT', 'contact_superseded']);
  const staleReceipt = await asTheRider.post(`/api/v1/delivery-runs/${run.id}/acknowledge-load`, {
    body: { approval_id: firstApproval?.id ?? '', review_token: firstLoad?.review_token ?? '' },
    headers: { 'if-match': (await asTheRider.get(`/api/v1/delivery-runs/${run.id}`)).etag ?? '' },
  });
  expect([staleReceipt.status, staleReceipt.code]).toEqual([409, 'STATE_CONFLICT']);
  expect(
    ['approval_not_live', 'etag_mismatch'],
    'the receipt of an approval that ended is refused as one that is not live',
  ).toContain((staleReceipt.body.details as { rule?: string } | undefined)?.rule);
  expect(
    (
      (await asTheRider.get(`/api/v1/orders/${b.orderId}/confirmation`))
        .body as unknown as ConfirmationRead
    ).state,
    'the call about the old number moved nothing',
  ).toBe('AWAITING_ATTEMPT');

  step(
    'N5 and N7: the whole approval is refused while one parcel waits for its call, and nothing of the refusal moves',
  );
  await signInAs(page, fay);
  await openTheRun(page, run);
  const refusedRead = await runOf(page, run.id);
  const refusedAttempt = await fromPage(
    page,
    'POST',
    `/api/v1/delivery-runs/${run.id}/approve-load`,
    {
      body: { review_token: refusedRead.body.review_token ?? '', replaces: null },
      headers: { 'if-match': refusedRead.etag, 'idempotency-key': randomUUID() },
    },
  );
  expect([refusedAttempt.status, (refusedAttempt.body as { code?: string }).code]).toEqual([
    422,
    'DISPATCH_NOT_CLEARED',
  ]);
  expect(
    (
      (refusedAttempt.body as { details?: { violations?: { order_id?: string; rule?: string }[] } })
        .details?.violations ?? []
    ).map((violation) => [violation.order_id, violation.rule]),
    'the refusal names the parcel that is not called, and no other',
  ).toEqual([[b.orderId, 'not_called']]);
  expect(await orderStates(page, orderIds), 'a refused approval leaves nothing half done').toEqual({
    [a.orderId]: 'READY_FOR_DISPATCH',
    [b.orderId]: 'AWAITING_RECIPIENT_CONFIRMATION',
  });
  expect((await runOf(page, run.id)).etag, 'and does not move the run').toBe(refusedRead.etag);
  await expect(page.getByRole('button', { name: 'Approve the load' })).toBeDisabled();
  // The page tells the blocker beside the refusal: how many things need attention, and which parcel.
  await expect(
    page.getByRole('heading', { name: 'Not ready to approve: 1 thing needs attention' }),
  ).toBeVisible();
  await expect(
    page.getByRole('list', { name: 'What keeps the load from being approved' }).getByText(b.code),
  ).toBeVisible();

  step(
    'N5 and N6: the rider calls the corrected number under its new version and is answered, with a landmark of its own',
  );
  const recalled = await riderCalls(rider, token, b, {
    outcome: 'confirmed',
    landmark: SECOND_LANDMARK,
  });
  expect(recalled.read.contact_version).toBe(bRecord.contact_version);
  expect(recalled.recorded.state).toBe('CONFIRMED');
  expect(recalled.recorded.refined_location_note).toBe(SECOND_LANDMARK);
  expect(await orderStates(page, orderIds)).toEqual(
    Object.fromEntries(orderIds.map((id) => [id, 'READY_FOR_DISPATCH'])),
  );

  step(
    'N7: the fixture approver approves the load again, as it now stands: a new approval, the first kept as history',
  );
  await page.reload();
  await approveTheLoad(page);
  const second = (await runOf(page, run.id)).body;
  expect(second.approval?.state).toBe('APPROVED');
  expect(second.approval?.id, 'a new approval').not.toBe(firstApproval?.id);
  expect(
    second.approval_history?.find((earlier) => earlier.id === firstApproval?.id)?.state,
    'the first approval is kept, withdrawn',
  ).toBe('WITHDRAWN');
  await clearBrowser(context);

  step(
    'N7b: the rider receives the exact load; the same request again answers the same receipt; one expectation for each owing parcel',
  );
  const shown = await asTheRider.get(`/api/v1/delivery-runs/${run.id}`);
  const load = (shown.body as unknown as RunRead).approved_load;
  expect(load).toMatchObject({ approval_id: second.approval?.id, parcel_count: 2 });
  const receiptRequest = {
    body: { approval_id: second.approval?.id ?? '', review_token: load?.review_token ?? '' },
    headers: { 'if-match': shown.etag ?? '' },
  };
  const received = await asTheRider.post(
    `/api/v1/delivery-runs/${run.id}/acknowledge-load`,
    receiptRequest,
  );
  expect(
    received.status,
    `the receipt answered ${JSON.stringify(received.body).slice(0, 400)}`,
  ).toBe(200);
  const receivedRun = received.body as unknown as RunRead;
  expect(receivedRun.state).toBe('DISPATCHED');
  expect(receivedRun.started_at).toBeNull();
  expect(receivedRun.receipt).toMatchObject({
    approval_id: second.approval?.id,
    state: 'ACTIVE',
    method: 'RIDER',
    recorded_by: rider.id,
    parcel_count: 2,
  });
  const receiptId = receivedRun.receipt?.id ?? '';
  expect(receiptId).not.toBe('');
  const retried = await asTheRider.post(
    `/api/v1/delivery-runs/${run.id}/acknowledge-load`,
    receiptRequest,
  );
  expect(retried.status).toBe(200);
  expect(
    (retried.body as unknown as RunRead).receipt?.id,
    'one receipt, whatever the retries',
  ).toBe(receiptId);
  await askTheFilteredCalls(asTheRider, run.id, orderIds, 'after the receipt, the run dispatched');
  await askTheCommitments(asTheRider, a.orderId, 'after the receipt, the run dispatched');
  await signInAs(page, dana);
  expect(await orderStates(page, orderIds)).toEqual(
    Object.fromEntries(orderIds.map((id) => [id, 'ASSIGNED'])),
  );
  const staffSees = (await runOf(page, run.id)).body;
  expect(
    expectationProblems(
      staffSees.receipt?.expectations ?? [],
      [a, b].map((parcel) => ({ orderId: parcel.orderId, amountMinor: parcel.priceMinor })),
    ),
    'one expectation for each owing parcel, each at its own price',
  ).toEqual([]);

  step(
    'N8: the real Senior Ops session is offered no recall and no start, and an officer is refused the start; the assigned rider starts',
  );
  await openTheRun(page, run);
  await expect(page.getByText('only the rider starts the run', { exact: false })).toBeVisible();
  await expectNoActsOfTheLoad(page, ['Receipt of the load', 'Recall of the load']);
  await expectRefusedTheActsOfTheLoad(page, run.id);
  await expectRefusedTheStart(page, run.id);
  const beforeStart = await asTheRider.get(`/api/v1/delivery-runs/${run.id}`);
  const started = await asTheRider.post(`/api/v1/delivery-runs/${run.id}/start`, {
    headers: { 'if-match': beforeStart.etag ?? '' },
  });
  expect(started.status, `the start answered ${JSON.stringify(started.body).slice(0, 400)}`).toBe(
    200,
  );
  const startedRun = started.body as unknown as RunRead;
  expect(startedRun.state).toBe('IN_PROGRESS');
  expect(await orderStates(page, orderIds), 'the start sends each order out for delivery').toEqual(
    Object.fromEntries(orderIds.map((id) => [id, 'OUT_FOR_DELIVERY'])),
  );
  await page.reload();
  await expect(
    page.getByText('On the road. The rider started the run', { exact: false }),
  ).toBeVisible();
  await expectNoStartControl(page);

  step(
    'N9: the rider’s read after the departure shows each stop pending, with the landmark of the call that counts',
  );
  // The landmark of the corrected parcel is the one its second call captured; the first parcel's is the call that was answered after the missed one.
  const wanted = [
    { orderId: a.orderId, landmark: a.landmark },
    { orderId: b.orderId, landmark: SECOND_LANDMARK },
  ];
  expect(landmarkProblems(startedRun.stops, wanted), 'the start’s answer').toEqual([]);
  const readRun = (await asTheRider.get(`/api/v1/delivery-runs/${run.id}`))
    .body as unknown as RunRead;
  expect(landmarkProblems(readRun.stops, wanted), 'the rider’s read').toEqual([]);
  expect(readRun.stops.map((stop) => stop.state)).toEqual(['PENDING', 'PENDING']);
  expect(orderOfStops(readRun.stops), 'the stops are in the order the officer set').toEqual([
    b.orderId,
    a.orderId,
  ]);
  expect(
    readRun.stops.find((stop) => stop.order_id === b.orderId)?.card?.recipient_phone,
    'the corrected number is the one the rider holds',
  ).toBe(e164Of(CORRECTED_PHONE));

  step(
    'the sink: the one text of the walk is the early one, to the first recipient; the sender and the other recipient were told nothing',
  );
  await pause(3000);
  const sent = textsSince(textsBefore, readTexts(sink));
  expect(destinationsOf(sent), 'nothing was sent but the delivery text Ops sent early').toEqual([
    a.e164,
  ]);
  expect(textsOf(a), 'one text for the parcel and the day, whatever the retries').toHaveLength(1);
  expect(textsOf(b)).toEqual([]);
}
