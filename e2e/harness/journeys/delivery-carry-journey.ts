import { randomUUID } from 'node:crypto';

import { expect, type Page } from '@playwright/test';

import { arrange } from '../database.ts';
import { readTexts } from '../messages.ts';
import { signInAs } from './actions.ts';
import { destinationsOf, orderOfStops, pause, textsSince } from './delivery-facts.ts';
import {
  approvedParcelProblems,
  blockerLines,
  conditionalExpectationProblems,
  noticeProblems,
  ruleOf,
  violationLines,
  violationsOf,
  type CallSeen,
  type RunSeen,
} from './delivery-exception-facts.ts';
import {
  approveTheLoad,
  asRider,
  assignTheRider,
  checkInAndOrder,
  closeTheVendor,
  ensureDeliveryWorld,
  evidence,
  expectNoStartControl,
  expectParcelsWaitInQueueAndPool,
  onTheHubDay,
  openTheRun,
  orderStates,
  readAs,
  releaseTheRun,
  riderCalls,
  riderChecksIn,
  riderHandsOver,
  riderSignsIn,
  saveDraftRun,
  type DeliveryRider,
  type MadeParcel,
  type ParcelSpec,
  type Step,
} from './delivery-world.ts';
import { clearBrowser, expectHeading, fromPage } from './pages.ts';
import type { JourneyContext } from './staff-journeys.ts';

/**
 * **A conditional carry only where the server offers one, a recall before the start, and a fee that is disputed, in two journeys** (SLICE-002 task E6, the exception journeys E6.5a and E6.5b; acceptance sections 1.1,
 * 1.2, 1.5, 1.7, 1.8 and 1.9). Three recipient-paid parcels, made on the real intake screens, are planned onto one draft, assigned and released. **The rider calls them: the first confirms, the second is not answered
 * (once), the third is answered by a neighbour who offers to receive it.** The fixture approver's page then shows **what the server says keeps the load from being approved, every blocker together**: a carry is offered for
 * the third parcel alone, on its own path, **nothing ticked and no reason written for the officer**, and for the second (one miss) **no carry is offered and the server refuses one** (`kept_not_eligible`). The approval is
 * refused whole at the API with both blockers (E6.5a). The rider calls the second parcel again and it confirms; the officer ticks the carry of the third, **writes the reason of their own** and approves; the approval says
 * which parcel was carried, why, on which path and on what calls. The rider receives the exact load, and **the receipt marks the third parcel's expectation conditional**. Then **the hub recalls the load before the start,
 * in two presses** (the first opens the recall and freezes the load, the second records what the hub verified): the rider's start is refused while the recall is open and after it, the run is a draft again, the confirmed
 * parcels are ready, the conditional one awaits its call, the expectations are resolved and kept, and **no page offers a start**. The load is approved again (the carry is asked again, not remembered), and **the rider
 * records a disputed fee on the first parcel: the approval is ended, the parcel is held at once and listed among the held parcels as disputed, the sender is told in the capture sink by exactly one text, nobody else is
 * told, and no text carries a number** (E6.5b).
 *
 * **Two journeys, because a journey has five minutes** (the timeout of the staff journeys, which no journey raises): **E6.5a** (`deliveryCarryFirstHalf`) walks the orders, the plan, the calls, the blockers and the
 * refusals, and **E6.5b** (`deliveryCarrySecondHalf`) goes on where it stopped, **on the same hub day, with the same run, the same parcels and the rider's own session**, which the first half leaves for it, and walks the sender's business phone,
 * the carry, the receipt, the recall and the dispute. The second half run without the first fails and says so: they are one story told in two parts, in the order of the list.
 *
 * **The walk's ids** (SLICE-002-ACCEPTANCE.md): X3 and X8 (a parcel not answered: carried only on a path the facts meet and by the officer's reasoned choice, never by itself), X97 (a carry is an explicit choice with a
 * reason, nothing preselected, a hold has no override), X2 and X25 only as far as **every blocker is told together and the whole approval is refused** (the taking off of a stop is blocked by name: no reason is given or
 * seeded), X104 (a recall before the start of a load with a confirmed and a conditional parcel: each parcel verified back, the run a draft again, the confirmed parcel ready and the conditional one awaiting its call),
 * X96 and X72 (a fee dispute after the approval and before the receipt: the new hold blocks the load, the old approval is withdrawn; the sender is told at once).
 *
 * **The criteria it asserts** (cited for what is asserted and no more): `AC-SLICE-002-32` (a parcel not answered is carried only on a path the recorded facts meet, here a neighbour's offer, and by an explicit choice with
 * a reason), `-36` (a single miss opens no path: no carry is offered, and one that is asked for is refused), `-60` (every blocker is told together, on the page and in the refusal, and the refusal changes nothing), `-39`
 * and `-40` (a disputed fee holds the parcel at once and it is listed as held, disputed; a dispute ends the live approval), `-59` (an approval ends with a call recorded after it), `-65` (one expectation for each owing
 * parcel, the carried one conditional; they are resolved, not lost, when the load is recalled), `-66` (a recall before the start: frozen while open, each parcel verified, the run a draft again, the start refused), `-70` (the
 * sender is told at once, by one text, in the portal and by SMS) and `-16` (no page offers a start; only the rider starts a run).
 *
 * **What is real and what stands in** (annotated, each half for what it uses): the screens are the real Ops Portal against the real API, database and worker; **the rider's half is the handset client** (no Rider app
 * exists); **the approval and the recall are the fixture approver's**, a role the seed does not hold (`dispatch.run.dispatch` is granted to no seeded bundle), through the real screens; the orders' collection is arranged
 * (`add-collected-delivery`, place 3); **the sender's business phone is given by the real screen a Senior Ops uses to correct a vendor's contact** (the demonstration vendor of the fixture has an email and no phone, so
 * that no text could reach it), a number of the harness's own reserved range, and **the text the sender is told is read from the capture sink, the only provider; no real provider is contacted**.
 *
 * **What it does not walk, and why** (each is named in `E6.6` with its row): **a parcel taken off the run for a predefined reason** (`removeDeliveryStop` needs a reason of the catalogue `DELIVERY_STOP_REMOVAL`, and none is
 * given or seeded: D-02-42; this journey **reads the catalogue** and finds it empty, so the second parcel is **called again** and confirms instead of being taken off); the carry on the path of **two unsuccessful attempts
 * fifteen minutes apart** (no arrangement moves an attempt's time and nothing waits); a parcel **held as not recovered** by a recall (a Senior Ops tier of the dispatch key is a role no arrangement makes); the
 * **removal of the disputed parcel** and the **resolution of its dispute** (the first needs the same reasons, the second is not built); the reminders of the days 2, 7 and 12 and the review of the day 14 (time that must pass);
 * the Vendor's own portal screens; an SMS that fails; the rider's receipt on its behalf by an officer. The Rider app's screens (`SLICE-016`) and the door (`SLICE-003`) are not walked.
 *
 * **The day.** As the smoke check's: skipped on a Sunday with its reason; the first half needs about sixteen minutes of the hub's day, for both halves (the second never waits for another day: a new day would be a new
 * walk). The prelude is E6.0's. **The evidence of the three engines over HTTPS is owed to the hosted run**: both journeys are registered in the one list and so run there too; run locally (`chromium-secret`, plain
 * HTTP) they are a diagnostic and say so. A step whose screen or API is wrong is a finding of E2 to E5 and is reported, never patched here.
 */
const PLACE = '3';
const PARCELS: readonly ParcelSpec[] = [
  {
    name: 'Nana Owusu',
    phone: '024 410 2501',
    address: '3 Madina Estate Road, opposite the chemist',
    size: 'Small',
    landmark: 'Under the neem tree',
  },
  {
    name: 'Esther Appiah',
    phone: '024 410 2502',
    address: '12 Adenta Housing Road, by the mosque',
    size: 'Medium',
    landmark: 'Next to the water seller',
  },
  {
    name: 'Joseph Tetteh',
    phone: '024 410 2503',
    address: '27 Ashaley Botwe Lane, past the school',
    size: 'Small',
    landmark: 'Behind the yellow shop',
  },
];
/** The sender's business phone, of the harness's own reserved range (no real person holds it), and the reason the officer gives for giving it. */
const BUSINESS_PHONE = '+99900000031';
const CONTACT_REASON = 'The shop gave its business phone to be told of a held parcel';
/** What the rider writes when a neighbour answers, and the officer's own reasons for carrying the parcel (the first approval and the one after the recall). */
const NEIGHBOUR_NOTE = 'A neighbour offers to receive the parcel';
const CARRY_REASON = 'The neighbour is known to the shop and signs for its parcels';
const CARRY_AGAIN = 'The shop confirmed the neighbour again after the recall';
const DISPUTE_NOTE = 'Says the shop pays the delivery fee';
/** What the hub writes down when it verifies a parcel back (a reference of its own; no number in it). */
const REFERENCES = ['BIN-A1', 'BIN-B2', 'BIN-C3'] as const;
/** How long a text of the notification lane is waited for in the sink: it is relayed within about two seconds of its envelope. */
const SINK_WAIT_MS = 30_000;

/** What the first half leaves for the second: the day, the run, the three parcels, the rider's own session and the call that makes the neighbour's path. Kept for the run's database, as the world is. */
interface Carried {
  readonly day: string;
  readonly parcels: readonly [MadeParcel, MadeParcel, MadeParcel];
  readonly run: { readonly id: string; readonly code: string };
  /** The rider's token: a credential, held in memory only and never printed. */
  readonly token: string;
  /** The call of the neighbour: what makes the path a carry may be chosen on. */
  readonly neighbourCall: string;
}
const CARRIED = new Map<string, Carried>();

/** E6.5a: the orders, the plan, the calls, every blocker told together and the refusals of an approval and of a carry that is not on offer. */
export async function deliveryCarryFirstHalf(journey: JourneyContext): Promise<void> {
  await onTheHubDay(journey, (day, step) => firstHalf(journey, day, step), { minutes: 16 });
}

/** E6.5b: the carry, the approval, the receipt, the recall, the approval again and the dispute, on the day and the run the first half left. */
export async function deliveryCarrySecondHalf(journey: JourneyContext): Promise<void> {
  await onTheHubDay(journey, (day, step) => secondHalf(journey, day, step), {
    minutes: 6,
    continues: true,
  });
}

async function firstHalf(journey: JourneyContext, day: string, step: Step): Promise<void> {
  const { page, context, stack } = journey;
  const database = stack.database.name;

  evidence(
    'real API and real screens: the intake, the pool and the builder, the run’s page (assign, release, every blocker and the carry on offer), all through the Ops Portal in a browser against the real API, database and worker',
  );
  evidence(
    'handset API (no rider app exists): the rider’s check-in, its hand-over of the collection and its calls (a confirmation, a miss, a neighbour’s answer, a second confirmation), as the rider’s own session; no rider screen is walked',
  );
  evidence(
    'fixture authority: the refusals of the approval are asked by "Fixture dispatch approver (e2e)", a role arranged by the harness because dispatch.run.dispatch is granted to no seeded bundle',
  );
  evidence(
    'arranged data (closed list): add-dispatch-approver-bundle, add-collected-delivery (place 3: custody dated the previous hub day at noon), lapse-rider-challenge-window; the demonstration vendor and riders are the reference fixture',
  );

  step(
    'the prelude, made by E6.0 (or here, when this journey is run without it): a Senior Ops, the fixture approver, the vendor and the rider',
  );
  const world = await ensureDeliveryWorld(journey);
  const { dana, fay, rider } = world;
  // The lists and the pool of these screens are tables where there is room and cards where there is not: the journey asks for the table, the screen the officer of the hub floor reads.
  await page.setViewportSize({ width: 1600, height: 1000 });

  step('the arranged collection (place 3): one run the rider finished collecting, three parcels');
  expect(
    await arrange(
      database,
      'add-collected-delivery',
      rider.phone,
      world.vendorIdentifier,
      PLACE,
      String(PARCELS.length),
    ),
  ).toBe(1);

  step(
    'the rider signs in, hands the collection over to the hub and checks in for the day with its motorcycle',
  );
  const token = await riderSignsIn(database, rider);
  const handedOver = await riderHandsOver(rider, token, PARCELS.length);
  await riderChecksIn(rider, token, day);

  step('the intake on the real screens: the three parcels checked in, an order made for each');
  await signInAs(page, dana);
  const parcels = await checkInAndOrder(page, handedOver, PARCELS);
  const [a, b, c] = parcels;
  if (a === undefined || b === undefined || c === undefined) {
    throw new Error('three parcels were made');
  }
  await clearBrowser(context);

  step('the close of the vendor');
  await signInAs(page, dana);
  await closeTheVendor(page, handedOver.intake.id);
  await clearBrowser(context);

  step('the pool of today and the draft run with the three parcels, in a session of its own');
  await signInAs(page, dana);
  await expectParcelsWaitInQueueAndPool(page, parcels, day);
  const run = await saveDraftRun(page, [a, b, c]);
  const draft = await readAs<RunSeen>(page, `/api/v1/delivery-runs/${run.id}`);
  expect(draft.body.state).toBe('DRAFT');
  expect(draft.body.service_date, 'the run is for the committed date of its orders').toBe(day);
  expect(orderOfStops(draft.body.stops)).toEqual([a.orderId, b.orderId, c.orderId]);
  await clearBrowser(context);

  step('the rider is assigned and the run is released for calls');
  await signInAs(page, dana);
  await openTheRun(page, run);
  await assignTheRider(page, rider.name);
  await releaseTheRun(page);
  await clearBrowser(context);

  step(
    'X3: the rider calls the three recipients: one confirms, one is not answered, one is answered by a neighbour',
  );
  const confirmedA = await riderCalls(rider, token, a, {
    outcome: 'confirmed',
    landmark: a.landmark,
  });
  expect(confirmedA.recorded.state, `${a.code} is confirmed by the rider's call`).toBe('CONFIRMED');
  const missedB = (
    await riderCalls(rider, token, b, { outcome: 'unreachable', reason: 'NO_ANSWER' })
  ).recorded as unknown as CallSeen;
  expect(missedB.state, 'a call that is not answered clears nothing').toBe('ATTEMPTED_NO_ANSWER');
  expect(missedB.delivery_day.carry_paths, 'one miss opens no path to carry the parcel').toEqual(
    [],
  );
  const neighbourC = await riderRecords(rider, token, c.orderId, {
    outcome: 'unreachable',
    reason_code: 'THIRD_PARTY_ANSWERED',
    note: NEIGHBOUR_NOTE,
  });
  expect(
    neighbourC.delivery_day.carry_paths,
    'a neighbour’s offer, in the rider’s own call, is a path on which the parcel may be carried',
  ).toEqual(['THIRD_PARTY_ANSWERED']);
  const neighbourCall = neighbourC.confirmation_attempts[0]?.attempt_id ?? '';
  expect(neighbourCall).not.toBe('');
  expect(neighbourC.delivery_day.qualifying_attempt_ids, 'the call that makes the path').toEqual([
    neighbourCall,
  ]);

  step(
    'X97: the fixture approver’s page tells every blocker together, and offers a carry for the neighbour’s parcel alone',
  );
  await signInAs(page, fay);
  await openTheRun(page, run);
  const review = await readAs<RunSeen>(page, `/api/v1/delivery-runs/${run.id}`);
  expect(
    blockerLines(review.body.blockers ?? []),
    'what keeps the load from being approved, as the server reads it now',
  ).toEqual(
    [
      `${b.orderId}|unreached|CALL_RECIPIENT|`,
      `${c.orderId}|unreached|CHOOSE_CARRY_OR_REMOVE|THIRD_PARTY_ANSWERED`,
    ].toSorted(),
  );
  const carryC = carryOf(page, c);
  await expect(
    carryC,
    'a carry is offered for the parcel a neighbour offered to receive',
  ).toBeVisible();
  await expect(carryC, 'nothing is chosen for the officer').not.toBeChecked();
  await expect(carryOf(page, b), 'no carry is offered for a parcel missed once').toHaveCount(0);
  await expect(
    carryOf(page, a),
    'no carry is offered for a parcel the rider confirmed',
  ).toHaveCount(0);
  await expect(
    page.getByRole('button', { name: 'Approve the load' }),
    'the load cannot be approved while a parcel is neither confirmed nor chosen',
  ).toBeDisabled();
  await expect
    .soft(
      page.getByRole('heading', { name: 'Not ready to approve: 2 things need attention' }),
      'the page tells how many things need attention',
    )
    .toBeVisible();
  await expect
    .soft(
      page.getByRole('link', { name: `Call the recipient: ${b.code}` }),
      'the page leads to the call of the parcel missed once',
    )
    .toBeVisible();

  step(
    'X2 and AC-60: the whole approval is refused with every blocker, and a carry that is not on offer is refused',
  );
  const refused = await fromPage(page, 'POST', `/api/v1/delivery-runs/${run.id}/approve-load`, {
    body: { review_token: review.body.review_token ?? '', replaces: null },
    headers: { 'if-match': review.etag, 'idempotency-key': randomUUID() },
  });
  expect(
    [refused.status, (refused.body as { code?: string }).code],
    `the approval answered ${JSON.stringify(refused.body).slice(0, 400)}`,
  ).toEqual([422, 'DISPATCH_NOT_CLEARED']);
  expect(
    violationLines(violationsOf(refused.body)),
    'every blocker, together, and no other',
  ).toEqual([`${b.orderId}|unreached|`, `${c.orderId}|unreached|THIRD_PARTY_ANSWERED`].toSorted());
  const reread = await readAs<RunSeen>(page, `/api/v1/delivery-runs/${run.id}`);
  const stopOfB = reread.body.stops.find((stop) => stop.order_id === b.orderId)?.id ?? '';
  expect(stopOfB).not.toBe('');
  const carryNotOffered = await fromPage(
    page,
    'POST',
    `/api/v1/delivery-runs/${run.id}/approve-load`,
    {
      body: {
        review_token: reread.body.review_token ?? '',
        replaces: null,
        kept: [{ stop_id: stopOfB, reason: 'Known address' }],
      },
      headers: { 'if-match': reread.etag, 'idempotency-key': randomUUID() },
    },
  );
  expect(carryNotOffered.status, 'a carry of a parcel missed once is refused').toBe(400);
  expect(
    violationsOf(carryNotOffered.body),
    'the refusal names the parcel and says the facts do not allow it to be carried',
  ).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        pointer: '/kept/0',
        rule: 'kept_not_eligible',
        order_id: b.orderId,
      }),
    ]),
  );
  expect(
    (await readAs<RunSeen>(page, `/api/v1/delivery-runs/${run.id}`)).body.approval,
    'a refused approval leaves none',
  ).toBeNull();

  step(
    'X2, blocked by name: the catalogue of reasons for taking a parcel off a run is empty, so the parcel missed once is called again instead',
  );
  const reasons = await fromPage(
    page,
    'GET',
    '/api/v1/reason-definitions?domain=DELIVERY_STOP_REMOVAL',
  );
  expect(reasons.status).toBe(200);
  expect(Array.isArray(reasons.body), 'the catalogue is a list').toBe(true);
  expect(
    (reasons.body as { active?: boolean }[]).filter((reason) => reason.active === true),
    'no reason to take a parcel off a run is given or seeded (D-02-42): the act cannot be done',
  ).toEqual([]);
  const confirmedB = await riderCalls(rider, token, b, {
    outcome: 'confirmed',
    landmark: b.landmark,
  });
  expect(confirmedB.recorded.state).toBe('CONFIRMED');
  expect(
    confirmedB.recorded.confirmation_attempts,
    'the miss is kept, beside the answered call',
  ).toMatchObject([
    { outcome: 'unreachable', reason_code: 'NO_ANSWER' },
    { outcome: 'confirmed', performed_by_actor_type: 'RIDER' },
  ]);

  // What the second half goes on with.
  CARRIED.set(database, { day, parcels: [a, b, c], run, token, neighbourCall });
}

async function secondHalf(journey: JourneyContext, day: string, step: Step): Promise<void> {
  const { page, context, stack } = journey;
  const sink = stack.captureDirectory ?? '';
  const carried = CARRIED.get(stack.database.name);
  if (carried === undefined) {
    throw new Error(
      'The second half of the carry, the recall and the dispute (E6.5b) goes on where the first half (E6.5a) stopped, with its run, its parcels and the rider’s session, and E6.5a has not run to its end in this run. Run them together: --grep "row.4.and.5|row.4a|E6.0|E6.5".',
    );
  }
  expect(day, 'the second half is of the hub day the first began on: a new day is a new walk').toBe(
    carried.day,
  );
  const {
    parcels: [a, b, c],
    run,
    token,
    neighbourCall,
  } = carried;
  const orderIds = [a.orderId, b.orderId, c.orderId];

  evidence(
    'real API and real screens: the vendor’s business contact, the run’s page (the carry and the approval, twice; the recall, in two presses) and the held parcels, all through the Ops Portal in a browser against the real API, database and worker',
  );
  evidence(
    'handset API (no rider app exists): the rider’s receipt of the approved load, its start refused twice, and its call that disputes a fee, as the rider’s own session; no rider screen is walked',
  );
  evidence(
    'capture provider (no real provider): the one text the sender is told of the dispute is read from the capture sink the real worker writes; no text reached any recipient',
  );
  evidence(
    'fixture authority: the load is approved twice and recalled by "Fixture dispatch approver (e2e)", a role arranged by the harness because dispatch.run.dispatch is granted to no seeded bundle',
  );
  evidence(
    'arranged data (closed list): none beyond E6.5a’s; the sender’s business phone is a value of the harness’s own (of the reserved range), given through the real vendor page because the demonstration vendor of the fixture has an email and no phone',
  );

  step('the prelude, made by E6.0 (or by E6.5a, when this half is run without it)');
  const world = await ensureDeliveryWorld(journey);
  const { dana, fay, rider } = world;
  const asTheRider = asRider(rider, token);
  await page.setViewportSize({ width: 1600, height: 1000 });
  const parcels = [a, b, c];

  step('the sender’s business phone, through the real vendor page, in a session of its own');
  await signInAs(page, dana);
  await giveTheSenderAPhone(page, world.vendorIdentifier, BUSINESS_PHONE);
  await clearBrowser(context);

  step(
    'X97: the officer carries the neighbour’s parcel with a reason of their own, and the load is approved',
  );
  await signInAs(page, fay);
  await openTheRun(page, run);
  const carryC = carryOf(page, c);
  await expect(carryC, 'the carry is on offer for the neighbour’s parcel').toBeVisible();
  await expect(carryC, 'and it is not chosen').not.toBeChecked();
  await expect
    .soft(
      page.getByRole('heading', { name: 'Not ready to approve: 1 thing needs attention' }),
      'the parcel the rider has called again is no longer in the way',
    )
    .toBeVisible();
  await carryC.check();
  const why = page.getByLabel(`Why ${c.code} is carried`);
  await expect(why, 'the officer is asked for a reason of their own').toBeVisible();
  await why.fill(CARRY_REASON);
  await approveTheLoad(page);
  const approvedRun = await readAs<RunSeen>(page, `/api/v1/delivery-runs/${run.id}`);
  const firstApproval = approvedRun.body.approval;
  expect(firstApproval?.state).toBe('APPROVED');
  expect(
    approvedParcelProblems(firstApproval?.parcels ?? [], [
      { orderId: a.orderId, clearance: 'RIDER_CONFIRMED', amountMinor: a.priceMinor },
      { orderId: b.orderId, clearance: 'RIDER_CONFIRMED', amountMinor: b.priceMinor },
      {
        orderId: c.orderId,
        clearance: 'CARRIED',
        amountMinor: c.priceMinor,
        keptReason: CARRY_REASON,
        keptPaths: ['THIRD_PARTY_ANSWERED'],
        evidence: [neighbourCall],
      },
    ]),
    'the approval says how each parcel was cleared, and why the carried one was',
  ).toEqual([]);
  expect(
    await orderStates(page, orderIds),
    'an approval moves no order: the carried parcel is still awaiting its recipient',
  ).toEqual({
    [a.orderId]: 'READY_FOR_DISPATCH',
    [b.orderId]: 'READY_FOR_DISPATCH',
    [c.orderId]: 'AWAITING_RECIPIENT_CONFIRMATION',
  });

  step(
    'the rider receives the exact load; the receipt marks the carried parcel’s expectation conditional',
  );
  const shown = await asTheRider.get(`/api/v1/delivery-runs/${run.id}`);
  expect(shown.status).toBe(200);
  const load = (shown.body as unknown as RunSeen).approved_load;
  expect(load, 'the rider reads the load that was approved').toMatchObject({
    approval_id: firstApproval?.id,
    parcel_count: 3,
  });
  const received = await asTheRider.post(`/api/v1/delivery-runs/${run.id}/acknowledge-load`, {
    body: { approval_id: firstApproval?.id ?? '', review_token: load?.review_token ?? '' },
    headers: { 'if-match': shown.etag ?? '' },
  });
  expect(
    received.status,
    `the receipt answered ${JSON.stringify(received.body).slice(0, 400)}`,
  ).toBe(200);
  const afterReceipt = await readAs<RunSeen>(page, `/api/v1/delivery-runs/${run.id}`);
  expect(afterReceipt.body.state, 'the receipt is the commit').toBe('DISPATCHED');
  expect(afterReceipt.body.receipt?.state).toBe('ACTIVE');
  const owing = [
    { orderId: a.orderId, amountMinor: a.priceMinor, conditional: false },
    { orderId: b.orderId, amountMinor: b.priceMinor, conditional: false },
    { orderId: c.orderId, amountMinor: c.priceMinor, conditional: true },
  ];
  expect(
    conditionalExpectationProblems(
      afterReceipt.body.receipt?.expectations ?? [],
      owing,
      'EXPECTED',
    ),
    'one expectation for each owing parcel, the carried one conditional',
  ).toEqual([]);
  expect(await orderStates(page, orderIds), 'the receipt moves each order to assigned').toEqual(
    Object.fromEntries(orderIds.map((id) => [id, 'ASSIGNED'])),
  );
  await clearBrowser(context);

  step('X104: the hub opens the recall before the start, with the first parcel verified back');
  await signInAs(page, fay);
  await openTheRun(page, run);
  await expect(
    page.getByRole('heading', { name: 'Recall of the load' }),
    'a received load is offered its recall',
  ).toBeVisible();
  await recallPress(page, [{ parcel: a, reference: REFERENCES[0] }], 'open');
  const opened = await readAs<RunSeen>(page, `/api/v1/delivery-runs/${run.id}`);
  expect(opened.body.state, 'a recall that is open moves no run').toBe('DISPATCHED');
  expect(opened.body.recall?.state).toBe('OPEN');
  expect(
    Object.fromEntries(
      (opened.body.recall?.parcels ?? []).map((parcel) => [
        parcel.order_id,
        [parcel.outcome, parcel.reference],
      ]),
    ),
    'the first parcel is verified back with the hub’s reference; the others are the rider’s to account for',
  ).toEqual({
    [a.orderId]: ['VERIFIED', REFERENCES[0]],
    [b.orderId]: ['PENDING', null],
    [c.orderId]: ['PENDING', null],
  });
  expect(
    await orderStates(page, orderIds),
    'no order moves before the whole recall is settled',
  ).toEqual(Object.fromEntries(orderIds.map((id) => [id, 'ASSIGNED'])));
  expect(
    await riderStarts(asTheRider, run.id),
    'the rider is refused the start while the recall is open',
  ).toEqual([409, 'recall_open']);
  await expect
    .soft(
      page.getByText(
        'A recall is open: the load is frozen, and the rider stays accountable for every parcel the hub has not verified back.',
      ),
      'the page says the load is frozen',
    )
    .toBeVisible();

  step(
    'X104: the hub records the other two parcels verified back, and the recall completes: the run is a draft again',
  );
  await recallPress(
    page,
    [
      { parcel: b, reference: REFERENCES[1] },
      { parcel: c, reference: REFERENCES[2] },
    ],
    'record',
  );
  const recalled = await readAs<RunSeen>(page, `/api/v1/delivery-runs/${run.id}`);
  expect(recalled.body.state, 'the recall made the run a draft again').toBe('DRAFT');
  expect(recalled.body.dispatched_at).toBeNull();
  expect(recalled.body.recall?.state).toBe('COMPLETED');
  expect(
    recalled.body.recall?.parcels.map((parcel) => [parcel.order_id, parcel.outcome]).toSorted(),
  ).toEqual(orderIds.map((id) => [id, 'VERIFIED']).toSorted());
  expect(recalled.body.receipt?.state, 'the receipt is kept, recalled').toBe('RECALLED');
  expect(recalled.body.approval?.state, 'the approval of the received load is kept').toBe(
    'RECEIVED',
  );
  expect(
    await orderStates(page, orderIds),
    'the confirmed parcels are ready, and the conditional one awaits its call',
  ).toEqual({
    [a.orderId]: 'READY_FOR_DISPATCH',
    [b.orderId]: 'READY_FOR_DISPATCH',
    [c.orderId]: 'AWAITING_RECIPIENT_CONFIRMATION',
  });
  expect(
    conditionalExpectationProblems(recalled.body.receipt?.expectations ?? [], owing, 'RESOLVED'),
    'the expectations are superseded and kept, the conditional one still told conditional',
  ).toEqual([]);
  expect(
    await riderStarts(asTheRider, run.id),
    'the rider is refused the start of a run that is a draft again',
  ).toEqual([409, 'not_received']);
  await expectNoStartControl(page);
  await expect
    .soft(
      page.getByText('The recall is complete: the run is a draft again.'),
      'the page says the recall is complete',
    )
    .toBeVisible();
  await clearBrowser(context);

  step('X97 again: the load is approved again, the carry asked for again and not remembered');
  await signInAs(page, fay);
  await openTheRun(page, run);
  await expect(
    carryC,
    'the carry is on offer again for the parcel the neighbour offered to receive',
  ).toBeVisible();
  await expect(
    carryC,
    'and it is not chosen: the earlier choice is not remembered',
  ).not.toBeChecked();
  await carryC.check();
  await page.getByLabel(`Why ${c.code} is carried`).fill(CARRY_AGAIN);
  await approveTheLoad(page);
  const secondRun = await readAs<RunSeen>(page, `/api/v1/delivery-runs/${run.id}`);
  const secondApproval = secondRun.body.approval;
  expect(secondApproval?.state).toBe('APPROVED');
  expect(secondApproval?.id, 'a new approval, not the one the rider received').not.toBe(
    firstApproval?.id,
  );
  expect(
    approvedParcelProblems(secondApproval?.parcels ?? [], [
      { orderId: a.orderId, clearance: 'RIDER_CONFIRMED', amountMinor: a.priceMinor },
      { orderId: b.orderId, clearance: 'RIDER_CONFIRMED', amountMinor: b.priceMinor },
      {
        orderId: c.orderId,
        clearance: 'CARRIED',
        amountMinor: c.priceMinor,
        keptReason: CARRY_AGAIN,
        keptPaths: ['THIRD_PARTY_ANSWERED'],
      },
    ]),
  ).toEqual([]);

  step(
    'X72 and X96: the rider records that the fee of the first parcel is disputed: the sender is told, once',
  );
  // What the earlier acts left in the sink has had its turn: the claim of the notice is of the dispute alone.
  await pause(3000);
  const before = new Set(readTexts(sink).map((text) => text.dedupeId));
  const disputed = await riderRecords(rider, token, a.orderId, {
    outcome: 'unreachable',
    reason_code: 'FEE_DISPUTED',
    note: DISPUTE_NOTE,
  });
  expect(
    disputed.delivery_day.carry_holds,
    'a disputed fee holds the parcel over every path',
  ).toContain('FEE_DISPUTED');
  expect(disputed.delivery_day.carry_paths, 'a hold has no carry').toEqual([]);

  step(
    'X96: the live approval is ended by the call, the parcel is held and no carry is offered for it',
  );
  const afterDispute = await readAs<RunSeen>(page, `/api/v1/delivery-runs/${run.id}`);
  expect(afterDispute.body.approval?.id).toBe(secondApproval?.id);
  expect(afterDispute.body.approval?.state, 'a call recorded after the approval ends it').toBe(
    'WITHDRAWN',
  );
  expect(afterDispute.body.approval?.ended_cause).toBe('CALL_RECORDED');
  expect(
    blockerLines(afterDispute.body.blockers ?? []),
    'the disputed parcel keeps the load from being approved, and no carry is offered for it',
  ).toEqual(expect.arrayContaining([`${a.orderId}|held_for_ops|RESOLVE_CALL_OUTCOME|`]));
  expect(
    afterDispute.body.approval_history?.find((earlier) => earlier.id === firstApproval?.id),
    'the approval the rider received is kept in the history',
  ).toMatchObject({ state: 'RECEIVED' });
  await page.reload();
  await expectHeading(page, run.code);
  await expect(
    page.getByRole('button', { name: 'Approve the load' }),
    'the page does not approve a load with a disputed parcel in it',
  ).toBeDisabled();

  step(
    'X72: the parcel is listed among the held parcels, disputed, on the API and on the real page',
  );
  const held = await readAs<{
    items: { order_id: string; order_code: string; category: string; issue: string | null }[];
  }>(page, '/api/v1/held-parcels?page_size=100');
  expect(
    held.body.items.find((item) => item.order_id === a.orderId),
    `${a.code} is held`,
  ).toMatchObject({ order_code: a.code, category: 'DISPUTE', issue: 'FEE_DISPUTED' });
  const exception = await readAs<{
    hold: { category: string; issue?: string } | null;
    notices: { kind: string; channels: string[]; current: boolean }[];
  }>(page, `/api/v1/orders/${a.orderId}/contact-exceptions`);
  expect(exception.body.hold).toMatchObject({ category: 'DISPUTE', issue: 'FEE_DISPUTED' });
  expect(
    exception.body.notices.find((notice) => notice.kind === 'PARCEL_ISSUE_RAISED'),
    'the sender’s notice is decided at once, for the portal and by SMS',
  ).toMatchObject({ current: true, channels: expect.arrayContaining(['PORTAL', 'SMS']) });
  await page.goto('/held-parcels');
  await expectHeading(page, 'Held parcels');
  const heldRow = page.getByRole('row').filter({ hasText: a.code });
  await expect(heldRow.first(), `${a.code} is a row of the held parcels`).toBeVisible();
  await expect.soft(heldRow.first(), 'held as disputed').toContainText('Disputed');
  await expect.soft(heldRow.first(), 'for the fee').toContainText('Fee disputed');

  step(
    'X72: the sender is told by one text, in the capture sink; nobody else is told, and no text carries a number',
  );
  const told = await textsToTheSender(sink, before, BUSINESS_PHONE);
  expect(
    noticeProblems(
      told.map((text) => ({ destination: text.destination, text: text.text.reveal() })),
      {
        vendorPhone: BUSINESS_PHONE,
        orderCode: a.code,
        recipients: parcels.map((parcel) => parcel.e164),
      },
    ),
    'the notice to the sender, as the sink holds it',
  ).toEqual([]);
  expect(
    destinationsOf(textsSince(before, readTexts(sink))).map((destination) =>
      destination.replaceAll(/\D/g, ''),
    ),
    'nothing was sent but the notice to the sender: not a recipient, not the rider',
  ).toEqual([BUSINESS_PHONE.replaceAll(/\D/g, '')]);
}

/** The checkbox that carries a parcel without the rider's call, as the approval's panel draws it: named by the parcel's code. */
function carryOf(page: Page, parcel: MadeParcel) {
  return page.getByRole('checkbox', {
    name: `Carry ${parcel.code} without the rider’s call`,
  });
}

/** A call of the rider's that the shared helper has no words for (a note, a dispute): the record read, then the call made under its version, as the handset does. The answer is the record as it now stands. */
async function riderRecords(
  rider: DeliveryRider,
  token: string,
  orderId: string,
  call: Record<string, unknown>,
): Promise<CallSeen> {
  const as = asRider(rider, token);
  const read = await as.get(`/api/v1/orders/${orderId}/confirmation`);
  expect(read.status, 'the rider reads the parcel’s call').toBe(200);
  const made = await as.post(`/api/v1/orders/${orderId}/confirmation/attempts`, {
    body: { contact_version: (read.body as { contact_version?: string }).contact_version, ...call },
    headers: { 'idempotency-key': randomUUID() },
  });
  expect(made.status, `the call answered ${JSON.stringify(made.body).slice(0, 400)}`).toBe(201);
  return made.body as unknown as CallSeen;
}

/** The rider asks to start the run on the version of its own read: the answer's status and the rule that refused it. */
async function riderStarts(
  as: ReturnType<typeof asRider>,
  runId: string,
): Promise<[number, string | undefined]> {
  const read = await as.get(`/api/v1/delivery-runs/${runId}`);
  expect(read.status, 'the rider reads its run').toBe(200);
  const answer = await as.post(`/api/v1/delivery-runs/${runId}/start`, {
    headers: { 'if-match': read.etag ?? '' },
  });
  return [answer.status, ruleOf(answer.body)];
}

/**
 * **The sender's business phone is given on the real vendor page** (`correctVendorContact`, a Senior Ops's act on its own hub's vendor): the demonstration vendor of the fixture has a business email and no phone,
 * so that no text could be sent to it. The page of the account is reached from the list as an officer reaches it; the number is the harness's own, of a reserved range. The officer is signed in.
 */
async function giveTheSenderAPhone(
  page: Page,
  accountIdentifier: string,
  phone: string,
): Promise<void> {
  await page.goto('/admin/vendors');
  await expectHeading(page, 'Vendors');
  await page
    .getByRole('table', { name: 'Vendor accounts' })
    .getByRole('link', { name: accountIdentifier, exact: true })
    .click();
  await expectHeading(page, accountIdentifier);
  await expect(page.getByRole('heading', { name: 'Business contact' })).toBeVisible();
  await page.getByRole('button', { name: 'Correct the business contact' }).click();
  const dialog = page.getByRole('alertdialog', { name: 'Correct the business contact?' });
  await dialog.getByLabel('Business phone').fill(phone);
  await dialog.getByLabel(/^Reason/).fill(CONTACT_REASON);
  await dialog.getByRole('button', { name: 'Save the contact' }).click();
  try {
    await expect(dialog).toBeHidden();
  } catch (error) {
    const said = await dialog
      .innerText({ timeout: 2000 })
      .catch(() => '(the question could not be read)');
    throw new Error(
      `The correction of the business contact did not close its question. It said: ${said.slice(0, 700)}`,
      { cause: error },
    );
  }
  await expect
    .soft(page.getByText('The business contact is corrected.'), 'the page says it is corrected')
    .toBeVisible();
}

/**
 * **One press of the recall on the run's page** (`recallDeliveryRunLoad`): each parcel the hub verified back is ticked with the reference of its verification, the press is *Open the recall* the first time and *Record
 * what the hub has verified* after it, and the question is confirmed (*Recall the load*, then *Record it*). The question closes when the API has answered.
 */
async function recallPress(
  page: Page,
  verified: readonly { readonly parcel: MadeParcel; readonly reference: string }[],
  press: 'open' | 'record',
): Promise<void> {
  for (const { parcel, reference } of verified) {
    await page
      .getByRole('checkbox', { name: `${parcel.code} was physically verified back at the hub` })
      .check();
    await page.getByLabel(`Reference of the verification of ${parcel.code}`).fill(reference);
  }
  await page
    .getByRole('button', {
      name: press === 'open' ? 'Open the recall' : 'Record what the hub has verified',
    })
    .click();
  const question = page.getByRole('alertdialog', {
    name: press === 'open' ? 'Recall this load?' : 'Record the recall so far?',
  });
  await question
    .getByRole('button', { name: press === 'open' ? 'Recall the load' : 'Record it' })
    .click();
  try {
    await expect(question).toBeHidden();
  } catch (error) {
    const said = await question
      .innerText({ timeout: 2000 })
      .catch(() => '(the question could not be read)');
    throw new Error(`The recall did not close its question. It said: ${said.slice(0, 700)}`, {
      cause: error,
    });
  }
}

/** The texts the sink holds since `before` that went to the sender's number, waited for (the notification lane relays within about two seconds of its envelope) and then given a moment to be joined by any other. */
async function textsToTheSender(sink: string, before: ReadonlySet<string>, phone: string) {
  const own = phone.replaceAll(/\D/g, '');
  const deadline = Date.now() + SINK_WAIT_MS;
  for (;;) {
    const fresh = textsSince(before, readTexts(sink));
    if (fresh.some((text) => text.destination.replaceAll(/\D/g, '') === own)) break;
    if (Date.now() >= deadline) {
      throw new Error(
        `No text reached the sender's number within ${String(SINK_WAIT_MS)} ms (${String(fresh.length)} new text${fresh.length === 1 ? '' : 's'} in the sink, to ${JSON.stringify(destinationsOf(fresh))}).`,
      );
    }
    await pause(500);
  }
  // Anything else the dispute set going has had its turn.
  await pause(4000);
  return textsSince(before, readTexts(sink));
}
