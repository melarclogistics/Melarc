import { expect } from '@playwright/test';

import { readTexts } from '../messages.ts';
import { signInAs } from './actions.ts';
import { answerWords } from './delivery-diagnostics.ts';
import {
  expectationProblems,
  landmarkProblems,
  landmarksAreDistinct,
  orderOfStops,
  pause,
  stopsCarryingANumber,
  textsSince,
  textsTo,
} from './delivery-facts.ts';
import {
  approveTheLoad,
  asRider,
  assignTheDraftsRider,
  collectTheParcels,
  ensureDeliveryWorld,
  evidence,
  expectNoActsOfTheLoad,
  expectNoStartControl,
  expectParcelsWaitInQueueAndPool,
  expectRefusedTheActsOfTheLoad,
  expectRefusedTheStart,
  onTheHubDay,
  openTheRun,
  orderStates,
  planTheDraft,
  probeTheCalendarGate,
  readTheCommittedDay,
  releaseTheRun,
  riderCalls,
  runOf,
  type MadeParcel,
  type ParcelSpec,
  type RunRead,
  type Step,
} from './delivery-world.ts';
import { clearBrowser } from './pages.ts';
import type { JourneyContext } from './staff-journeys.ts';

/**
 * **The D3 smoke check, S1 to S8, walked on the real stack in two journeys** (acceptance section 1.0; SLICE-002 task E6): two recipient-paid doorstep parcels, made on the real intake screens from an arranged
 * collection, are planned onto a draft run, assigned and released; the rider calls each recipient under the current contact version and captures a **landmark of its own**; an officer holds the exact load approved; the
 * rider receives it **once** (and the retry of that receipt answers the same receipt); an officer is refused the start and **the assigned rider starts**; and the rider reads each stop with its own landmark and
 * **pending**. It proves the current rider confirmation, the exact approval, one receipt and a start by the rider alone, **and nothing else: no message is claimed** (the sink is read for one thing only: that nothing
 * reached the two recipients).
 *
 * **Two journeys, cut where the calendar cuts.** **E6.1a (`deliverySmokePlanning`) is the planning half, S1 and S2 with the assignment, and it stands on the orders' own day, not on today**: the real itemization promises
 * each order the first working day after its custody, which the arrangement dates the day before, so the orders are promised for **today on a working day and for the Monday on a Sunday**; the journey **reads that day
 * from the orders** and plans the pool, the draft and the assignment for it, so it runs on every day on which the hub's intake can be made. **E6.1b (`deliverySmokeWalk`) is S3 to S8, from the release on**: a run is
 * released, approved, received and started only on its own day, so it needs the orders' own day to be today and **is skipped, with the reason, on any other**, and it goes on with the run, the parcels and the rider's
 * session that E6.1a leaves for it (`CARRIED`; run alone it fails and says so). **As of 20 December 2026 (a Sunday) E6.1b had not run on the real stack**: it is next walkable from Mon 21 Dec 2026 00:00 hub time.
 * On a day that is not the orders' day, E6.1a ends by **asking the real stack what it answers to the next steps** (`probeTheCalendarGate`): what the run's page says of the rider's readiness, the rider's own check-in for
 * that day and the blockers the API gives the draft are told as findings; **the release is asserted** (Batch 12, finding F): every "Release for calls" the page draws is shut with the same words beside it, and the API
 * refuses a release off its day (`409`, `not_service_day`) and changes nothing.
 *
 * **The walk's ids** (SLICE-002-ACCEPTANCE.md, 1.0). **E6.1a:** S1 (both orders in the confirmation list and in the pool of their day), S2 (the draft with both, the stops in the order chosen, the rider assigned; one
 * order cannot join a second run). **E6.1b:** S3 (the release: no text), S4 (the rider's calls, a landmark each, both orders ready), S5 (one approval, nothing moves), S6 (one receipt, once; the amount of each parcel
 * recorded once), S7 (an officer refused the start; the rider starts), S8 (each stop's landmark, pending). X21 (an officer attempts to start the run) is walked with S7. The rider's check-in (S3) is made before the intake,
 * on a day the hub works.
 *
 * **The criteria it asserts** (cited for what is asserted and no more). **E6.1a:** `AC-SLICE-002-01` (the draft is planned with no call made: every order waits for its call), `-09` (assigning a rider is its own act and
 * releases nothing), `-11` (an order that is on a run cannot be put on another), `-49` (the run's date is its orders' committed date), `-50` (the pool of the day is grouped by zone, with the visit and the priority of
 * each parcel). **E6.1b:** `-02` (each call is a record of the parcel: its outcome, who made it), `-03` (a confirmed call clears the order), `-06` (the landmark of each call reaches the rider's read of its stop, before and
 * after the start), `-09` (release and approval are acts of their own, each leaving the run a draft until the rider's receipt), `-16` (the approval is Ops's, the receipt the rider's, the start the rider's alone: an
 * officer is refused the start, and the real Senior Ops the approval, the receipt and the recall), `-19` (the start moves the orders to out for delivery and nothing else: the stops stay pending and no cash is collected),
 * `-33` (the call that counts is the rider's), `-52` (the release for calls is its own act and sends no one a message), `-53` (the rider is ready at the release, the approval, the receipt and the start: the path of a ready
 * rider, the refusals are the database's), `-59` (the approval is Ops's and stands, and the rider reads the load it names), `-61` (the rider receives the exact approved list once: a retry answers the same receipt), `-64`
 * (the approved run appears in the rider's read, with no text), `-65` (the amount due is recorded once, at the receipt: one expectation for each owing parcel, each at its own price).
 *
 * **What is real and what stands in** (the journeys annotate each class): the screens are the real Ops Portal against the real API; **the rider's half is the handset client** (no Rider app exists); **the approval is made
 * by the fixture approver**, a role the seed does not hold (`dispatch.run.dispatch` is granted to no bundle), through the real screens, and a real Senior Ops session is shown refused (`403`) and offered no control; **the
 * orders' collection is arranged** (`add-collected-delivery`: custody dated the hub's previous day at noon), and **the rider's hand-over of it to the hub is the product's**; no provider is contacted. The first real
 * run of these screens in a browser against the real API is E6.1a's: a step that fails because a screen or the API is wrong is a finding of E2 to E5 and is reported, never patched here.
 *
 * **What it does not walk, and why.** The Rider app's screens, notice and push (none exists: `SLICE-016`, `AC-SLICE-002-18` is owed there); the door, the arrival and everything after the start (`SLICE-003`); a message
 * to any customer (the morning text is the normal path's, `delivery-normal-journey.ts`, and its scheduled send is blocked: the day-end lane runs every fifteen minutes, which the owner's value pins); a vendor-paid order, a
 * third party or a courier (no operation clears them before `SLICE-007`).
 *
 * **The day.** E6.1a needs about ten minutes of the hub's day on a working day (it asks for both halves' time and waits for the next day when fewer are left) and none on a Sunday; E6.1b needs about five (the approval,
 * the receipt and the start are refused after 23:59). **The prelude is E6.0's** (`deliveryPrelude`, registered just before: a journey has five minutes, and the officers and the rider's handset take the first of
 * them): run on its own, without E6.0, E6.1a makes the world itself. **The evidence of the three engines over HTTPS is owed to the hosted run**: both journeys are registered in the one list and so run there too; where
 * they run locally (`chromium-secret`, plain HTTP) they are a diagnostic and say so.
 *
 * **What the amounts can and cannot tell.** The price inside the service area is one fee whatever the size (the size surcharge applies outside it), so the two parcels cost the same and **an amount carried by the wrong
 * parcel cannot be told by its figure**. What is asserted is by order: each order has one expectation (none missing, none doubled, none for another order), the approval names each order with the amount its save said, and
 * the card of each stop says the amount of its own order. A swap of equal figures between the two parcels is the one thing this journey cannot see, and the report says so.
 */
const PLACE = '0';
const PARCELS: readonly ParcelSpec[] = [
  {
    name: 'Esi Quansah',
    phone: '024 410 2201',
    address: '14 Haatso Road, near the pharmacy',
    size: 'Small',
    landmark: 'Opposite the blue kiosk',
  },
  {
    name: 'Yaw Boadu',
    phone: '024 410 2202',
    address: '9 Ridge Road, by the old school',
    size: 'Medium',
    landmark: 'Behind the clinic',
  },
];

/** What the planning half leaves for the walk from the release on: the orders' day, the parcels, the run, the rider's own session and the texts the sink held when the walk began. Kept for the run's database, as the world is. */
interface Carried {
  readonly day: string;
  readonly parcels: readonly [MadeParcel, MadeParcel];
  /** The parcels in the order the officer chose them: the order of the stops. */
  readonly chosen: readonly [MadeParcel, MadeParcel];
  readonly run: { readonly id: string; readonly code: string };
  /** The rider's token: a credential, held in memory only and never printed. */
  readonly token: string;
  readonly textsBefore: ReadonlySet<string>;
}
const CARRIED = new Map<string, Carried>();

/** E6.1a: S1 and S2 and the assignment, on the orders' own day, whatever today is. */
export async function deliverySmokePlanning(journey: JourneyContext): Promise<void> {
  await onTheHubDay(journey, (today, step) => planning(journey, today, step), {
    minutes: 10,
    anyDay: true,
  });
}

/** E6.1b: S3 to S8, from the release on, on the day the planning half planned for, which must be today. */
export async function deliverySmokeWalk(journey: JourneyContext): Promise<void> {
  await onTheHubDay(journey, (day, step) => walk(journey, day, step), {
    minutes: 6,
    continues: true,
    fromTheRelease: () => CARRIED.get(journey.stack.database.name)?.day,
  });
}

/** The stop of a parcel in a run's read. */
function stopOf(run: RunRead, parcel: MadeParcel) {
  const stop = run.stops.find((each) => each.order_id === parcel.orderId);
  if (stop === undefined) throw new Error(`The run holds no stop of ${parcel.code}.`);
  return stop;
}

async function planning(journey: JourneyContext, today: string, step: Step): Promise<void> {
  const { page, context, stack } = journey;

  evidence(
    'real API and real screens: the intake (check-in, the two orders, the close), the pool, the builder and the run’s page (assign), all through the Ops Portal in a browser against the real API, database and worker',
  );
  evidence(
    'handset API (no rider app exists): the rider’s sign-in, its hand-over of the collection and, on a working day, its check-in, as the rider’s own session; no rider screen is walked',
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
  const [first, second] = parcels;
  if (first === undefined || second === undefined) throw new Error('two parcels were made');
  expect(landmarksAreDistinct(parcels.map((parcel) => parcel.landmark))).toBe(true);

  step('the day the orders are promised for, read from the orders');
  const day = await readTheCommittedDay(page, parcels, today);

  step(
    'S1: both orders are in the confirmation list and in the pool of their day, and nobody has called',
  );
  await expectParcelsWaitInQueueAndPool(page, parcels, day);

  step(
    'S2: the real pool and builder save one draft with both, the second parcel first; the run is for the orders’ day; one order cannot join a second run',
  );
  // The parcels are chosen in the opposite order to the one they were made in, so that the order of the stops is the officer's choice and not the order of the pool.
  const chosen: readonly [MadeParcel, MadeParcel] = [second, first];
  const run = await planTheDraft(page, parcels, chosen, day);
  await clearBrowser(context);

  step('S2: the rider is assigned on the run’s page');
  await signInAs(page, world.dana);
  await assignTheDraftsRider(page, run, world.rider, chosen);
  if (day === today) {
    // The page tells what the check-in said: ready, with the motorcycle that passed today's check.
    await expect(
      page.getByText('Ready for the day: checked in with a motorcycle that can be used.'),
    ).toBeVisible();
  } else {
    step(
      'the calendar gate: what the real stack answers on a day that is not the orders’ day (told as findings; the release is asserted: shut, with one set of words, and refused by the API)',
    );
    await probeTheCalendarGate(journey, { run, rider: world.rider, token, committed: day, today });
  }

  CARRIED.set(stack.database.name, {
    day,
    parcels: [first, second],
    chosen,
    run,
    token,
    textsBefore,
  });
}

async function walk(journey: JourneyContext, day: string, step: Step): Promise<void> {
  const { page, context, stack } = journey;
  const sink = stack.captureDirectory ?? '';
  const carried = CARRIED.get(stack.database.name);
  if (carried === undefined) {
    throw new Error(
      'The walk from the release on (E6.1b) goes on where the planning half (E6.1a) stopped, with its run, its parcels and the rider’s session, and E6.1a has not run to its end in this run. Run them together: --grep "row.4.and.5|row.4a|E6.0|E6.1".',
    );
  }
  expect(
    day,
    'the walk is of the orders’ own day: it is today, and the day it was planned for',
  ).toBe(carried.day);
  const { parcels, chosen, run, token, textsBefore } = carried;
  const orderIds = parcels.map((parcel) => parcel.orderId);
  const recipients = parcels.map((parcel) => parcel.e164);

  evidence(
    'real API and real screens: the run’s page (release, approve), the refusals of a real Senior Ops session, all through the Ops Portal in a browser against the real API, database and worker',
  );
  evidence(
    'handset API (no rider app exists): the rider’s two calls, its receipt of the approved load (twice) and its start, as the rider’s own session; no rider screen is walked',
  );
  evidence(
    'capture provider (no real provider): the sink is read only to show that no text reached either recipient; no text is claimed for this journey',
  );
  evidence(
    'fixture authority: the approval is made by "Fixture dispatch approver (e2e)", a role arranged by the harness because dispatch.run.dispatch is granted to no seeded bundle; a real Senior Ops session is shown refused (403) on approve-load, record-receipt and recall-load, and offered no control',
  );

  step('the prelude, made by E6.0: a Senior Ops, the fixture approver and the rider');
  const world = await ensureDeliveryWorld(journey);
  const { dana, fay, rider } = world;
  const asTheRider = asRider(rider, token);
  // The lists and the pool of these screens are tables where there is room and cards where there is not: the journey asks for the table, the screen the officer of the hub floor reads.
  await page.setViewportSize({ width: 1600, height: 1000 });

  step('S3: the run is released for calls (no text reaches either recipient)');
  await signInAs(page, dana);
  await openTheRun(page, run);
  await releaseTheRun(page);
  const released = await runOf(page, run.id);
  expect(released.body.state, 'the release is not the approval: the run is still a draft').toBe(
    'DRAFT',
  );
  expect(released.body.released_for_confirmation_at).not.toBeNull();
  expect(
    stopsCarryingANumber(released.body.stops),
    'stops of the staff read of the run that carry a number to dial: the number is the rider’s',
  ).toBe(0);
  expect(await orderStates(page, orderIds), 'releasing the run moves no order').toEqual(
    Object.fromEntries(orderIds.map((id) => [id, 'AWAITING_RECIPIENT_CONFIRMATION'])),
  );
  await pause(3000);
  expect(
    textsTo(textsSince(textsBefore, readTexts(sink)), recipients),
    'texts that reached either recipient when the run was released',
  ).toBe(0);

  step(
    'S4: the rider calls each recipient under the current contact version, and each call captures its own landmark',
  );
  for (const parcel of chosen) {
    const { read, recorded } = await riderCalls(rider, token, parcel, {
      outcome: 'confirmed',
      landmark: parcel.landmark,
    });
    expect(read.state, 'nobody had called').toBe('AWAITING_ATTEMPT');
    expect(read.confirmation_attempts.length, 'calls made before this one').toBe(0);
    expect(
      [read.card.payer, read.card.amount_due_minor, read.card.payment_state],
      'the card says who pays and what to collect',
    ).toEqual(['RECIPIENT', parcel.priceMinor, 'DUE_AT_DOOR']);
    expect(read.card.committed_date).toBe(day);
    expect(
      read.card.recipient_phone === parcel.e164,
      'the card carries the number the order was made for',
    ).toBe(true);
    expect(recorded.state).toBe('CONFIRMED');
    expect(recorded.refined_location_note).toBe(parcel.landmark);
    expect(
      recorded.confirmation_attempts,
      'the call is a record of the parcel, made by the rider',
    ).toMatchObject([
      { outcome: 'confirmed', performed_by_actor_type: 'RIDER', superseded: false },
    ]);
  }
  expect(await orderStates(page, orderIds), 'a confirmed call clears each order').toEqual(
    Object.fromEntries(orderIds.map((id) => [id, 'READY_FOR_DISPATCH'])),
  );

  step(
    'the real Senior Ops session is refused the approval, the receipt and the recall, and is offered no control for them',
  );
  await openTheRun(page, run);
  await expectNoActsOfTheLoad(page, ['Approval of the load']);
  await expectRefusedTheActsOfTheLoad(page, run.id);
  await expectRefusedTheStart(page, run.id);
  await clearBrowser(context);

  step(
    'S5: the fixture approver approves the exact load on the real page: one approval, no order moves',
  );
  await signInAs(page, fay);
  await openTheRun(page, run);
  await approveTheLoad(page);
  const approvedRead = await runOf(page, run.id);
  const approval = approvedRead.body.approval;
  expect(approval?.state).toBe('APPROVED');
  expect(approval?.parcels.map((parcel) => parcel.clearance)).toEqual([
    'RIDER_CONFIRMED',
    'RIDER_CONFIRMED',
  ]);
  expect(
    approval?.parcels.map((parcel) => [parcel.order_id, parcel.amount_due_minor]).toSorted(),
    'the approval keeps the amount each parcel owes',
  ).toEqual(parcels.map((parcel) => [parcel.orderId, parcel.priceMinor]).toSorted());
  expect(approvedRead.body.state, 'an approval moves no state of the run').toBe('DRAFT');
  // The officer who approved is not the rider's, and has no start: refused whatever the state.
  await expectRefusedTheStart(page, run.id);
  await clearBrowser(context);

  step('S5: the rider reads the load that was approved, with no text; no order moved');
  const shown = await asTheRider.get(`/api/v1/delivery-runs/${run.id}`);
  expect(shown.status).toBe(200);
  const shownRun = shown.body as unknown as RunRead;
  expect(shownRun.state).toBe('DRAFT');
  expect(shownRun.approved_load).toMatchObject({
    approval_id: approval?.id,
    parcel_count: 2,
  });
  const loadToken = shownRun.approved_load?.review_token ?? '';
  expect(loadToken).not.toBe('');
  // The landmark of each call is on the stop the rider reads, before the receipt and the start.
  expect(
    landmarkProblems(
      shownRun.stops,
      parcels.map((parcel) => ({ orderId: parcel.orderId, landmark: parcel.landmark })),
    ),
    'the rider’s read of the approved load',
  ).toEqual([]);
  await signInAs(page, dana);
  expect(await orderStates(page, orderIds), 'the approval moved no order').toEqual(
    Object.fromEntries(orderIds.map((id) => [id, 'READY_FOR_DISPATCH'])),
  );
  await pause(3000);
  expect(
    textsTo(textsSince(textsBefore, readTexts(sink)), recipients),
    'texts that reached either recipient when the load was approved',
  ).toBe(0);

  step(
    'S6: the start before the receipt is a conflict, the rider receives the exact load, and the same request again answers the same receipt',
  );
  const early = await asTheRider.post(`/api/v1/delivery-runs/${run.id}/start`, {
    headers: { 'if-match': shown.etag ?? '' },
  });
  expect([early.status, (early.body.details as { rule?: string } | undefined)?.rule]).toEqual([
    409,
    'not_received',
  ]);
  const receiptRequest = {
    body: { approval_id: approval?.id ?? '', review_token: loadToken },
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
  expect(receivedRun.state, 'the receipt is the commit: the run is dispatched').toBe('DISPATCHED');
  expect(receivedRun.started_at, 'a receipt does not start the run').toBeNull();
  expect(receivedRun.receipt).toMatchObject({
    approval_id: approval?.id,
    state: 'ACTIVE',
    method: 'RIDER',
    recorded_by_type: 'RIDER',
    recorded_by: rider.id,
    parcel_count: 2,
  });
  expect(
    receivedRun.receipt,
    'the rider is told it was received, never the amounts as expectations',
  ).not.toHaveProperty('expectations');
  const receiptId = receivedRun.receipt?.id ?? '';
  expect(receiptId).not.toBe('');
  // The retry of a receipt whose answer was lost: the same request, the same version, and it answers the receipt that stands.
  const again = await asTheRider.post(
    `/api/v1/delivery-runs/${run.id}/acknowledge-load`,
    receiptRequest,
  );
  expect(again.status, `the retry answered ${answerWords(again.status, again.body)}`).toBe(200);
  expect((again.body as unknown as RunRead).receipt?.id, 'one receipt, whatever the retries').toBe(
    receiptId,
  );
  expect(await orderStates(page, orderIds), 'the receipt moves each order to assigned').toEqual(
    Object.fromEntries(orderIds.map((id) => [id, 'ASSIGNED'])),
  );
  const staffSees = await runOf(page, run.id);
  expect(staffSees.body.state).toBe('DISPATCHED');
  expect(
    stopsCarryingANumber(staffSees.body.stops),
    'stops of the staff read of the received run that carry a number to dial',
  ).toBe(0);
  const expectations = staffSees.body.receipt?.expectations ?? [];
  expect(
    expectationProblems(
      expectations,
      parcels.map((parcel) => ({ orderId: parcel.orderId, amountMinor: parcel.priceMinor })),
    ),
    'one expectation for each owing parcel, each at its own price',
  ).toEqual([]);
  const owed = parcels.reduce((sum, parcel) => sum + parcel.priceMinor, 0);
  expect(staffSees.body.possible_collection_minor).toBe(owed);
  expect(receivedRun.amount_due_total_minor, 'the rider is told what it is to collect in all').toBe(
    owed,
  );

  step(
    'S7: the real Senior Ops session is still offered no recall and no start; an officer is refused the start',
  );
  await openTheRun(page, run);
  await expect(page.getByText('only the rider starts the run', { exact: false })).toBeVisible();
  await expectNoActsOfTheLoad(page, ['Receipt of the load', 'Recall of the load']);
  await expectRefusedTheActsOfTheLoad(page, run.id);
  await expectRefusedTheStart(page, run.id);
  expect((await runOf(page, run.id)).body.state, 'the refusals started nothing').toBe('DISPATCHED');

  step(
    'S7: the assigned rider starts the run on the version of its own read, and a second start is a conflict',
  );
  const beforeStart = await asTheRider.get(`/api/v1/delivery-runs/${run.id}`);
  expect(beforeStart.status).toBe(200);
  const started = await asTheRider.post(`/api/v1/delivery-runs/${run.id}/start`, {
    headers: { 'if-match': beforeStart.etag ?? '' },
  });
  expect(started.status, `the start answered ${answerWords(started.status, started.body)}`).toBe(
    200,
  );
  const startedRun = started.body as unknown as RunRead;
  expect(startedRun.state).toBe('IN_PROGRESS');
  expect(startedRun.started_at, 'the start is dated').not.toBeNull();
  expect(startedRun.receipt?.state).toBe('ACTIVE');
  expect(
    JSON.stringify(startedRun).includes('payer_allocation'),
    'the answer tells the rider the fee and the split',
  ).toBe(false);
  const startAgain = await asTheRider.post(`/api/v1/delivery-runs/${run.id}/start`, {
    headers: { 'if-match': (await asTheRider.get(`/api/v1/delivery-runs/${run.id}`)).etag ?? '' },
  });
  expect([
    startAgain.status,
    (startAgain.body.details as { rule?: string } | undefined)?.rule,
  ]).toEqual([409, 'already_started']);
  expect(await orderStates(page, orderIds), 'the start sends each order out for delivery').toEqual(
    Object.fromEntries(orderIds.map((id) => [id, 'OUT_FOR_DELIVERY'])),
  );
  const departed = await runOf(page, run.id);
  expect(departed.body.state).toBe('IN_PROGRESS');
  expect(
    departed.body.receipt?.expectations?.map((each) => each.state),
    'nothing is collected by a start',
  ).toEqual(['EXPECTED', 'EXPECTED']);
  await page.reload();
  await expect(
    page.getByText('On the road. The rider started the run', { exact: false }),
  ).toBeVisible();
  await expectNoStartControl(page);

  step(
    'S8: the answer of the start and the rider’s own read show each stop with the landmark of its call, still pending',
  );
  const wanted = parcels.map((parcel) => ({ orderId: parcel.orderId, landmark: parcel.landmark }));
  expect(landmarkProblems(startedRun.stops, wanted), 'the start’s answer').toEqual([]);
  const read = await asTheRider.get(`/api/v1/delivery-runs/${run.id}`);
  expect(read.status).toBe(200);
  const readRun = read.body as unknown as RunRead;
  expect(landmarkProblems(readRun.stops, wanted), 'the rider’s read after the start').toEqual([]);
  for (const each of [startedRun, readRun]) {
    expect(
      each.stops.map((stop) => stop.state),
      'the door is the next slice’s: every stop is pending',
    ).toEqual(['PENDING', 'PENDING']);
    for (const parcel of parcels) {
      const stop = stopOf(each, parcel);
      expect(
        stop.card?.destination?.address,
        `${parcel.code} has its destination on its card`,
      ).toBeTruthy();
      expect(stop.card?.amount_due_minor).toBe(parcel.priceMinor);
    }
  }
  expect(orderOfStops(readRun.stops), 'the stops are in the order the officer chose').toEqual(
    chosen.map((parcel) => parcel.orderId),
  );

  step(
    'the sink: nothing reached either recipient, from the intake to the start (no text is claimed)',
  );
  await pause(3000);
  const sent = textsSince(textsBefore, readTexts(sink));
  expect(
    textsTo(sent, recipients),
    'texts that reached either recipient, from the intake to the start',
  ).toBe(0);
}
