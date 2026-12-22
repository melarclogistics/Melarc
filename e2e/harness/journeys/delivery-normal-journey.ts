import { randomUUID } from 'node:crypto';

import { expect } from '@playwright/test';

import { arrange } from '../database.ts';
import { readTexts } from '../messages.ts';
import { signInAs } from './actions.ts';
import { answerWords } from './delivery-diagnostics.ts';
import {
  arrangedCustodyDay,
  e164Of,
  expectationProblems,
  landmarkProblems,
  landmarksAreDistinct,
  morningTextProblems,
  orderOfStops,
  pause,
  sameNumbers,
  spokenOf,
  stopsCarryingANumber,
  textsSince,
  textsTo,
  textsToOthers,
} from './delivery-facts.ts';
import {
  approveTheLoad,
  asRider,
  assignTheDraftsRider,
  collectTheParcels,
  correctTheNumber,
  ensureDeliveryWorld,
  evidence,
  expectCorrectionRefusedAfterDispatch,
  expectNoActsOfTheLoad,
  expectNoStartControl,
  expectParcelsWaitInQueueAndPool,
  expectRefusedTheActsOfTheLoad,
  expectRefusedTheStart,
  expectRiderReads,
  expectRiderReadsThePromise,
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
  signInAnotherRider,
  type ConfirmationRead,
  type MadeParcel,
  type ParcelSpec,
  type RunRead,
  type Step,
} from './delivery-world.ts';
import { clearBrowser, fromPage } from './pages.ts';
import type { JourneyContext } from './staff-journeys.ts';
import { worldOf, type RiderState } from './world.ts';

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
 * (`probeTheCalendarGate`: what the page says of the readiness, the check-ins and the blockers are annotated as findings; **the release is asserted**, Batch 12, finding F: every "Release for calls" the page draws is shut
 * with the same words beside it, and the API refuses a release off its day).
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
 * **What a rider is told, asserted stage by stage** (Batch 12, finding B of the review of Batch 11, repaired in the API: `rider-confirmation-reads.db.test.ts` holds the same table on the real database). The rider the
 * run is assigned to reads, **before the release**, nothing of its parcels (no call in its list or in the list narrowed to its run, no record, no promises: the draft is planning work); **after the release** each call in
 * its list and in the list narrowed to the run (`delivery_run_id`), the record of the call and the promises of the parcel, with **its items naming no run and no stop**; **after the receipt, when the run is dispatched**,
 * the same with the run and the stop named; and **another rider** (the first of the reference fixture, whose handset the planning half registers or finds) is told nothing of any of it at any stage. The promises it reads
 * are the one in force, and tell it no word of who approved a change.
 *
 * **X79 (the refusal only).** After the receipt an officer's correction of the recipient of a parcel of the load is refused `409`, `STATE_CONFLICT`, rule `order_dispatched`, and the order does not move; that the instruction
 * is kept and that the door handles the replacement is `SLICE-003`'s and is not walked.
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
  /** Another rider, which holds no run of this walk: its handset and its own token (a credential, held in memory only). */
  readonly another: { readonly rider: RiderState; readonly token: string };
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
    JSON.stringify(planned).includes('+233'),
    'the draft tells the rider a recipient’s number before the release',
  ).toBe(false);
  // The rider's own reads of its parcels: before the release it holds none of the calls of its draft (nothing in either list, no record, no promises).
  await expectRiderReads(
    asTheRider,
    parcels,
    run.id,
    'DRAFT_NOT_RELEASED',
    true,
    'the assigned rider',
  );
  await moveTheStopUp(page, 2, b.code);
  const reordered = await runOf(page, run.id);
  expect(orderOfStops(reordered.body.stops), 'the sequence is the officer’s').toEqual([
    b.orderId,
    a.orderId,
  ]);
  expect(reordered.body.state).toBe('DRAFT');

  if (day !== today) {
    step(
      'the calendar gate: what the real stack answers on a day that is not the orders’ day (told as findings; the release is asserted: shut, with one set of words, and refused by the API)',
    );
    await probeTheCalendarGate(journey, { run, rider, token, committed: day, today });
  }

  step(
    'another rider signs in: a rider that holds no run of this walk is told nothing of its parcels',
  );
  const another = await signInAnotherRider(journey, world);
  await expectRiderReads(
    asRider(another.rider, another.token),
    parcels,
    run.id,
    'DRAFT_NOT_RELEASED',
    false,
    'another rider',
  );

  CARRIED.set(stack.database.name, { day, parcels: [a, b], run, token, another, textsBefore });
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
    another,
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
  const asAnother = asRider(another.rider, another.token);
  const custodyDay = arrangedCustodyDay(day);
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
  expect(
    stopsCarryingANumber(released.body.stops),
    'stops of the staff read of the released run that carry a number to dial: the number is the rider’s',
  ).toBe(0);
  // **The rider's reads at the release, asserted** (finding B): each call in its list and in the list narrowed to its run, the record and the promises, the run named in none of them; another rider is told nothing.
  await expectRiderReads(asTheRider, [a, b], run.id, 'DRAFT_RELEASED', true, 'the assigned rider');
  await expectRiderReadsThePromise(asTheRider, a, { custodyDay });
  await expectRiderReadsThePromise(asTheRider, b, { custodyDay });
  await expectRiderReads(asAnother, [a, b], run.id, 'DRAFT_RELEASED', false, 'another rider');
  const afterRelease = await asTheRider.get(`/api/v1/delivery-runs/${run.id}`);
  expect(
    sameNumbers(
      (afterRelease.body as unknown as RunRead).stops.map((stop) => stop.card?.recipient_phone),
      [a, b].map((parcel) => parcel.e164),
    ),
    'the cards of the stops carry the numbers to dial',
  ).toBe(true);
  expect(await orderStates(page, orderIds)).toEqual(
    Object.fromEntries(orderIds.map((id) => [id, 'AWAITING_RECIPIENT_CONFIRMATION'])),
  );
  await pause(3000);
  expect(
    textsSince(textsBefore, readTexts(sink)).length,
    'texts the release of the run sent to anyone',
  ).toBe(0);

  step(
    'N3c: Ops sends the first parcel’s delivery text early, on the parcel’s own page; the capture sink holds it',
  );
  await sendTheTextNow(page, a);
  const morning = await inbox.nextText({ to: a.e164 });
  // The text is judged by its facts and never printed: the order, the recipient's own exact fee and nothing it must not carry (no number, link, code or payment method).
  expect(
    morningTextProblems(morning.text.reveal(), { code: a.code, amountMinor: a.priceMinor }),
    `the delivery text names ${a.code} and ${spokenOf(a.priceMinor)} and nothing it must not`,
  ).toEqual([]);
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
  // The early send is the day's one text: the record says it is for the delivery day (the scheduler's send of that day is replaced by it, which only a tick of the lane could show).
  expect(
    (
      await readAs<{ morning_notice?: { service_date: string } }>(
        page,
        `/api/v1/orders/${a.orderId}/confirmation`,
      )
    ).body.morning_notice?.service_date,
    'the day the early text is for',
  ).toBe(day);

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
  const afterTheMiss = textsSince(textsBefore, readTexts(sink));
  expect(
    textsToOthers(afterTheMiss, [a.e164]),
    'texts that went to anyone but the first recipient: a missed call tells the Vendor and nobody else nothing',
  ).toBe(0);
  expect(textsTo(afterTheMiss, [a.e164]), 'texts that reached the first recipient').toBeGreaterThan(
    0,
  );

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
  const toTheSecond = textsOf(b).length;
  expect(
    toTheSecond,
    'texts the second recipient has been told: its call is the rider’s, and its text is not due',
  ).toBe(0);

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
  expect(
    bRecord.card.recipient_phone === e164Of(CORRECTED_PHONE),
    'the rider is given the corrected number',
  ).toBe(true);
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
  // The code is the strong text of the blocker; its call link says it as well (`Call the recipient: ACC-OR-…`), so the code is matched whole.
  await expect(
    page
      .getByRole('list', { name: 'What keeps the load from being approved' })
      .getByText(b.code, { exact: true }),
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
    `the receipt answered ${answerWords(received.status, received.body)}`,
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
  // **The rider's reads once the run is dispatched, asserted** (finding B): the same, with the run and the stop named in its items; another rider is still told nothing.
  await expectRiderReads(asTheRider, [a, b], run.id, 'DISPATCHED', true, 'the assigned rider');
  await expectRiderReadsThePromise(asTheRider, a, { custodyDay });
  await expectRiderReadsThePromise(asTheRider, b, { custodyDay });
  await expectRiderReads(asAnother, [a, b], run.id, 'DISPATCHED', false, 'another rider');
  await signInAs(page, dana);
  expect(await orderStates(page, orderIds)).toEqual(
    Object.fromEntries(orderIds.map((id) => [id, 'ASSIGNED'])),
  );
  const staffSees = (await runOf(page, run.id)).body;
  expect(
    stopsCarryingANumber(staffSees.stops),
    'stops of the staff read of the received run that carry a number to dial',
  ).toBe(0);
  expect(
    expectationProblems(
      staffSees.receipt?.expectations ?? [],
      [a, b].map((parcel) => ({ orderId: parcel.orderId, amountMinor: parcel.priceMinor })),
    ),
    'one expectation for each owing parcel, each at its own price',
  ).toEqual([]);

  step(
    'X79: a correction of the recipient after the run was received is refused as one past dispatch, and nothing moves',
  );
  await expectCorrectionRefusedAfterDispatch(page, b);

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
  expect(started.status, `the start answered ${answerWords(started.status, started.body)}`).toBe(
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
    readRun.stops.find((stop) => stop.order_id === b.orderId)?.card?.recipient_phone ===
      e164Of(CORRECTED_PHONE),
    'the corrected number is the one the rider holds',
  ).toBe(true);

  step(
    'the sink: the one text of the walk is the early one, to the first recipient; the sender and the other recipient were told nothing',
  );
  await pause(3000);
  const sent = textsSince(textsBefore, readTexts(sink));
  expect(
    textsToOthers(sent, [a.e164]),
    'texts that went to anyone but the first recipient: nothing was sent but the delivery text Ops sent early',
  ).toBe(0);
  const toTheFirst = textsOf(a).length;
  const toTheSecondAtTheEnd = textsOf(b).length;
  expect(toTheFirst, 'texts for the first parcel and the day, whatever the retries').toBe(1);
  expect(toTheSecondAtTheEnd, 'texts the second recipient was told').toBe(0);
}
