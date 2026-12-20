import { randomUUID } from 'node:crypto';

import { expect, test, type Page } from '@playwright/test';

import { arrange } from '../database.ts';
import { signInAs } from './actions.ts';
import { answerWords } from './delivery-diagnostics.ts';
import { arrangedCustodyDay, committedDayProblems, orderOfStops } from './delivery-facts.ts';
import {
  addDays,
  approvedParcelProblems,
  CAUSES_OF_A_MOVED_DAY,
  firstServedDayOnOrAfter,
  movedDayProblems,
  nextServedDay,
  ruleOf,
  shownDay,
  typedDay,
  type PromiseRead,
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
  type MadeParcel,
  type ParcelSpec,
  type Step,
} from './delivery-world.ts';
import { clearBrowser, expectHeading, fromPage } from './pages.ts';
import type { JourneyContext } from './staff-journeys.ts';

/**
 * **Facts that change after a load was approved: a day moved on the recipient's request, and the approval it ends, in two journeys** (SLICE-002 task E6, the exception journeys E6.4a and E6.4b; acceptance sections 1.2, 1.5
 * and 1.6). Two recipient-paid parcels, made on the real intake screens, are planned onto one draft, assigned, released, **called by the rider (each confirms with a landmark of its own)** and **approved by the fixture
 * approver** (E6.4a). Then an officer **moves the second parcel's day on the real screen of the order's days** (`/orders/{id}/delivery-commitment`, *Move the day*: the next day the hub works, at the same price and inside
 * the window of fourteen days, at the recipient's request, for the reason that belongs to the recipient) (E6.4b). The journey shows what the API did: **the parcel has a second promise (the recipient asked, the reason is
 * the recipient's own) and the first is kept; its stop left the draft with the system's own reason (`RESCHEDULED`, which the run's page says as "Moved to another day"); its confirmation awaits a call for the new day; the
 * first parcel is untouched; the live approval of the load is ended**; and then **the load is approved again for the parcel that stayed**, on a review token that is not the old one (the old one is refused as `facts_changed`).
 *
 * **Two journeys, because a journey has five minutes** (the timeout of the staff journeys, which no journey raises): **E6.4a** (`deliveryFactsFirstHalf`) walks the orders, the plan, the calls and the first approval, and
 * **E6.4b** (`deliveryFactsSecondHalf`) goes on where it stopped, **on the same hub day, with the same run, the same parcels and the rider's own session**, which the first half leaves for it. The second half run without the
 * first fails and says so: they are one story told in two parts, in the order of the list.
 *
 * **The walk's ids** (SLICE-002-ACCEPTANCE.md): X4 (a confirmed order's date changes: the confirmation resets and the live approval is withdrawn), X53 (an approval ends with a change of what it judged, and a request made on
 * what the officer saw before it is refused), X64 (a recipient asks for another day, inside the window and at the same price: a new commitment, the stop off its draft, a fresh confirmation) and, for its refusal only, X65
 * (a day beyond the window is refused `beyond_window` and appends nothing). The Vendor told of the new day is **not** walked: its send is B3's and no text is claimed here.
 *
 * **The criteria it asserts** (cited for what is asserted and no more): `AC-SLICE-002-23` (a day moved at the recipient's request is shown as the recipient's and as no Melarc miss: its party and its reason, on the screen),
 * `-24` (a changed day resets the parcel's confirmation to await a call, and the other parcel's stands), `-45` (a routine revision by an officer appends a promise with its party and reason and keeps the first; a day beyond
 * the window is refused and appends nothing), `-49` (a parcel promised for another day is no parcel of the draft of the old day: its stop is taken off with its history, and it is in the pool of its new day), `-59` (a change
 * of what an approval judged ends it, the cause is read, and the load is approved again on the facts as they stand, the old review refused).
 *
 * **What is real and what stands in** (annotated, each half for what it uses): the screens are the real Ops Portal against the real API, database and worker; **the rider's half is the handset client** (no Rider app
 * exists); **the approval is made by the fixture approver**, a role the seed does not hold (`dispatch.run.dispatch` is granted to no seeded bundle), through the real screens; the orders' collection is arranged
 * (`add-collected-delivery`, place 2: custody dated the hub's previous day at noon, so that the real itemization promises today). **No text is claimed**: the capture sink is not read, and no real provider is contacted.
 *
 * **What it does not walk, and why.** The cause the approval ended for is **read and said, not fixed**: the revision's one transaction writes several things that each end an approval (the stop leaving the draft, the
 * confirmation reset, the new contact version), the database decides which is first, and the journey accepts the four causes that transaction can write (`CAUSES_OF_A_MOVED_DAY`) and annotates the one it saw. The moved
 * parcel is **not** put on a draft of its new day (the builder's date is another screen's walk); that it is in the pool of that day is read. A day that changes the price (a corridor parcel's batch or premium day) and the
 * Vendor's consent are `E6.6`'s, by name. A request beyond the window is refused at the API; its screen (the refusal that links to the held parcels) is the page tests' and the browser spec's. The rider's receipt and
 * start are `E6.1` and `E6.2`'s.
 *
 * **The day.** As the smoke check's: skipped on a Sunday with its reason; the first half needs about fourteen minutes of the hub's day, for both halves (the second never waits for another day: a new day would be a new
 * walk). The prelude is E6.0's. **The evidence of the three engines over HTTPS is owed to the hosted run**: both journeys are registered in the one list and so run there too; run locally (`chromium-secret`, plain
 * HTTP) they are a diagnostic and say so. A step whose screen or API is wrong is a finding of E2 to E5 and is reported, never patched here.
 */
const PLACE = '2';
const PARCELS: readonly ParcelSpec[] = [
  {
    name: 'Kofi Mensah',
    phone: '024 410 2401',
    address: '8 Adenta Barrier Road, near the filling station',
    size: 'Small',
    landmark: 'Beside the red container',
  },
  {
    name: 'Ama Serwaa',
    phone: '024 410 2402',
    address: '17 Frafraha Link, behind the bakery',
    size: 'Medium',
    landmark: 'At the blue gate',
  },
];
/** How far beyond the day of the first promise a request is certain to be outside the hub's window of fourteen days (the seed's `delivery_reschedule_window_days`). */
const DAYS_BEYOND_THE_WINDOW = 20;

/** What the first half leaves for the second: the day, the run, the two parcels, the rider's own session, the review the first approval was made on and that approval. Kept for the run's database, as the world is. */
interface Carried {
  readonly day: string;
  readonly parcels: readonly [MadeParcel, MadeParcel];
  readonly run: { readonly id: string; readonly code: string };
  /** The rider's token: a credential, held in memory only and never printed. */
  readonly token: string;
  readonly firstToken: string;
  readonly firstApprovalId: string;
}
const CARRIED = new Map<string, Carried>();

/** A fact the journey saw and does not fix: told in the report, beside the evidence. */
function observed(description: string): void {
  test.info().annotations.push({ type: 'observed', description });
}

/** E6.4a: the orders, the plan, the calls and the first approval of the load. */
export async function deliveryFactsFirstHalf(journey: JourneyContext): Promise<void> {
  await onTheHubDay(journey, (day, step) => firstHalf(journey, day, step), { minutes: 14 });
}

/** E6.4b: the day moved, what it did, and the load approved again, on the day and the run the first half left. */
export async function deliveryFactsSecondHalf(journey: JourneyContext): Promise<void> {
  await onTheHubDay(journey, (day, step) => secondHalf(journey, day, step), {
    minutes: 5,
    continues: true,
  });
}

async function firstHalf(journey: JourneyContext, day: string, step: Step): Promise<void> {
  const { page, context, stack } = journey;
  const database = stack.database.name;

  evidence(
    'real API and real screens: the intake, the pool and the builder, the run’s page (assign, release, approve), all through the Ops Portal in a browser against the real API, database and worker',
  );
  evidence(
    'handset API (no rider app exists): the rider’s check-in, its hand-over of the collection and its two confirming calls, as the rider’s own session; no rider screen is walked',
  );
  evidence(
    'fixture authority: the load is approved by "Fixture dispatch approver (e2e)", a role arranged by the harness because dispatch.run.dispatch is granted to no seeded bundle',
  );
  evidence(
    'arranged data (closed list): add-dispatch-approver-bundle, add-collected-delivery (place 2: custody dated the previous hub day at noon), lapse-rider-challenge-window; the demonstration vendor and riders are the reference fixture. No capture provider is read and no text is claimed',
  );

  step(
    'the prelude, made by E6.0 (or here, when this journey is run without it): a Senior Ops, the fixture approver, the vendor and the rider',
  );
  const world = await ensureDeliveryWorld(journey);
  const { dana, fay, rider } = world;
  // The lists and the pool of these screens are tables where there is room and cards where there is not: the journey asks for the table, the screen the officer of the hub floor reads.
  await page.setViewportSize({ width: 1600, height: 1000 });

  step('the arranged collection (place 2): one run the rider finished collecting, two parcels');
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

  step('the intake on the real screens: both parcels checked in, an order made for each');
  await signInAs(page, dana);
  const parcels = await checkInAndOrder(page, handedOver, PARCELS);
  const [a, b] = parcels;
  if (a === undefined || b === undefined) throw new Error('two parcels were made');
  await clearBrowser(context);

  step('the close of the vendor, and the draft run with both parcels, in a session of its own');
  await signInAs(page, dana);
  await closeTheVendor(page, handedOver.intake.id);
  await expectParcelsWaitInQueueAndPool(page, parcels, day);
  const run = await saveDraftRun(page, [a, b]);
  const draft = await readAs<RunSeen>(page, `/api/v1/delivery-runs/${run.id}`);
  expect(draft.body.state).toBe('DRAFT');
  expect(draft.body.service_date, 'the run is for the committed date of its orders').toBe(day);
  expect(orderOfStops(draft.body.stops)).toEqual([a.orderId, b.orderId]);
  await clearBrowser(context);

  step('the rider is assigned and the run is released for calls');
  await signInAs(page, dana);
  await openTheRun(page, run);
  await assignTheRider(page, rider.name);
  await releaseTheRun(page);
  await clearBrowser(context);

  step('the rider calls both recipients: each confirms, with a landmark of its own');
  for (const parcel of [a, b]) {
    const { recorded } = await riderCalls(rider, token, parcel, {
      outcome: 'confirmed',
      landmark: parcel.landmark,
    });
    expect(recorded.state, `${parcel.code} is confirmed by the rider's call`).toBe('CONFIRMED');
  }

  step('the fixture approver approves the exact load of both parcels');
  await signInAs(page, fay);
  await openTheRun(page, run);
  const reviewed = await readAs<RunSeen>(page, `/api/v1/delivery-runs/${run.id}`);
  expect(reviewed.body.blockers, 'nothing keeps the load from being approved').toEqual([]);
  const firstToken = reviewed.body.review_token ?? '';
  expect(firstToken, 'the review of the load has its token').not.toBe('');
  await approveTheLoad(page);
  const approvedRun = await readAs<RunSeen>(page, `/api/v1/delivery-runs/${run.id}`);
  const firstApproval = approvedRun.body.approval;
  expect(firstApproval?.state).toBe('APPROVED');
  expect(
    approvedParcelProblems(
      firstApproval?.parcels ?? [],
      parcels.map((parcel) => ({
        orderId: parcel.orderId,
        clearance: 'RIDER_CONFIRMED',
        amountMinor: parcel.priceMinor,
      })),
    ),
    'the first approval judges both parcels, each confirmed by the rider',
  ).toEqual([]);

  // What the second half goes on with.
  CARRIED.set(database, {
    day,
    parcels: [a, b],
    run,
    token,
    firstToken,
    firstApprovalId: firstApproval?.id ?? '',
  });
}

async function secondHalf(journey: JourneyContext, day: string, step: Step): Promise<void> {
  const { page, context, stack } = journey;
  const carried = CARRIED.get(stack.database.name);
  if (carried === undefined) {
    throw new Error(
      'The second half of the facts that change (E6.4b) goes on where the first half (E6.4a) stopped, with its run, its parcels and the rider’s session, and E6.4a has not run to its end in this run. Run them together: --grep "row.4.and.5|row.4a|E6.0|E6.4".',
    );
  }
  expect(day, 'the second half is of the hub day the first began on: a new day is a new walk').toBe(
    carried.day,
  );
  const {
    parcels: [a, b],
    run,
    token,
    firstToken,
    firstApprovalId,
  } = carried;
  const orderIds = [a.orderId, b.orderId];

  evidence(
    'real API and real screens: the order’s page of promised days (Move the day), the run’s page (the parcel moved to another day, the approval), all through the Ops Portal in a browser against the real API, database and worker',
  );
  evidence(
    'handset API (no rider app exists): the rider reads the load that stands, as the rider’s own session; no rider screen is walked',
  );
  evidence(
    'fixture authority: the load is approved again by "Fixture dispatch approver (e2e)", a role arranged by the harness because dispatch.run.dispatch is granted to no seeded bundle',
  );

  step('the prelude, made by E6.0 (or by E6.4a, when this half is run without it)');
  const world = await ensureDeliveryWorld(journey);
  const { dana, fay, rider } = world;
  const asTheRider = asRider(rider, token);
  await page.setViewportSize({ width: 1600, height: 1000 });

  step(
    'X64: an officer moves the second parcel’s day on the real screen, at the recipient’s request',
  );
  await signInAs(page, dana);
  const newDay = nextServedDay(day);
  const before = await readAs<{ items: PromiseRead[] }>(
    page,
    `/api/v1/orders/${b.orderId}/delivery-commitments`,
  );
  expect(before.body.items.length, 'promises the parcel has: the one it was made for').toBe(1);
  expect(
    committedDayProblems([{ code: b.code, history: before.body.items }], {
      custodyDay: arrangedCustodyDay(day),
    }),
    'the promise in force is the first served day after the custody the arrangement dated',
  ).toEqual([]);
  await moveTheDay(page, b, newDay);

  step(
    'X64: the parcel has a second promise by the recipient and the first is kept; the day is the new one',
  );
  const after = await readAs<{ items: PromiseRead[] }>(
    page,
    `/api/v1/orders/${b.orderId}/delivery-commitments`,
  );
  expect(
    movedDayProblems(after.body.items, { first: day, second: newDay }),
    'the history of the second parcel’s promises',
  ).toEqual([]);
  expect(
    committedDayProblems([{ code: b.code, history: after.body.items }], {
      custodyDay: arrangedCustodyDay(day),
      requestedDay: newDay,
    }),
    'the promise in force of the moved parcel is the day the recipient asked for, beside the standard day it did not move',
  ).toEqual([]);

  step('X4: the second parcel awaits a call for the new day, and the first parcel is untouched');
  expect(await orderStates(page, orderIds)).toEqual({
    [a.orderId]: 'READY_FOR_DISPATCH',
    [b.orderId]: 'AWAITING_RECIPIENT_CONFIRMATION',
  });
  const bRecord = await readAs<{ state: string }>(page, `/api/v1/orders/${b.orderId}/confirmation`);
  expect(bRecord.body.state, 'the moved day reset the confirmation: a call is owed again').toBe(
    'AWAITING_ATTEMPT',
  );
  const aRecord = await readAs<{ state: string }>(page, `/api/v1/orders/${a.orderId}/confirmation`);
  expect(aRecord.body.state, 'the other parcel’s call stands').toBe('CONFIRMED');

  step(
    'X53 and AC-49: the stop left the draft with the system’s reason, and the approval of the load ended',
  );
  const moved = await readAs<RunSeen>(page, `/api/v1/delivery-runs/${run.id}`);
  const stopOfB = moved.body.stops.find((stop) => stop.order_id === b.orderId);
  const stopOfA = moved.body.stops.find((stop) => stop.order_id === a.orderId);
  expect(
    [stopOfB?.state, stopOfB?.skip_reason_code],
    'the parcel whose promise moved is taken off the draft of the old day, with its history',
  ).toEqual(['SKIPPED', 'RESCHEDULED']);
  expect(stopOfA?.state, 'the other parcel stays on the draft').toBe('PENDING');
  expect(stopOfA?.refined_location_note, 'and keeps the landmark of its own call').toBe(a.landmark);
  expect(moved.body.state, 'the run is still a draft').toBe('DRAFT');
  expect(moved.body.approval?.id).toBe(firstApprovalId);
  expect(moved.body.approval?.state, 'the live approval of the load is ended').toBe('WITHDRAWN');
  const cause = moved.body.approval?.ended_cause ?? '';
  expect(
    CAUSES_OF_A_MOVED_DAY,
    `the approval ended for ${cause}: one of what the revision's transaction writes`,
  ).toContain(cause);
  observed(
    `the approval of the load ended for ${cause} (the first cause the revision's transaction wrote)`,
  );
  expect(
    moved.body.blockers,
    'nothing keeps the load of the parcel that stayed from being approved',
  ).toEqual([]);
  expect(moved.body.parcel_count, 'the server counts the parcels not taken off').toBe(1);
  expect(moved.body.possible_collection_minor, 'and the collection of the parcel that stayed').toBe(
    a.priceMinor,
  );
  const secondToken = moved.body.review_token ?? '';
  expect(secondToken, 'the facts moved: the review has a token of its own').not.toBe(firstToken);

  step('AC-49: the moved parcel is in the pool of its new day and in none of today');
  const poolOfTheNewDay = await readAs<{
    items: { order_id: string; confirmation_state: string; card: { committed_date: string } }[];
  }>(page, `/api/v1/ready-pool?service_date=${newDay}&page_size=100`);
  const waiting = poolOfTheNewDay.body.items.find((item) => item.order_id === b.orderId);
  expect(waiting, `${b.code} is in the pool of ${newDay}`).toBeDefined();
  expect([waiting?.confirmation_state, waiting?.card.committed_date]).toEqual([
    'AWAITING_ATTEMPT',
    newDay,
  ]);
  const poolOfToday = await readAs<{ items: { order_id: string }[] }>(
    page,
    `/api/v1/ready-pool?service_date=${day}&page_size=100`,
  );
  expect(
    poolOfToday.body.items.map((item) => item.order_id),
    'the parcel is promised for another day, so it is in no pool of today',
  ).not.toContain(b.orderId);

  step('X65: a day beyond the window is refused, and appends no promise');
  const beyond = firstServedDayOnOrAfter(addDays(day, DAYS_BEYOND_THE_WINDOW));
  const refused = await fromPage(page, 'POST', `/api/v1/orders/${b.orderId}/delivery-commitment`, {
    body: {
      committed_date: beyond,
      change_reason_code: 'CUSTOMER_DEFERRED',
      requested_by_party: 'RECIPIENT',
    },
    headers: { 'if-match': after.etag, 'idempotency-key': randomUUID() },
  });
  expect(
    [refused.status, ruleOf(refused.body)],
    `a revision to ${beyond} answered ${answerWords(refused.status, refused.body)}`,
  ).toEqual([409, 'beyond_window']);
  const unchanged = await readAs<{ items: PromiseRead[] }>(
    page,
    `/api/v1/orders/${b.orderId}/delivery-commitments`,
  );
  expect(unchanged.body.items, 'the refusal appended nothing').toHaveLength(2);

  step('the run’s page says the parcel was moved to another day');
  await openTheRun(page, run);
  await expect
    .soft(
      page.getByText('Parcels taken off stay in the list, marked: Moved to another day.', {
        exact: true,
      }),
      'the run’s page tells the parcel that left the draft',
    )
    .toBeVisible();
  await clearBrowser(context);

  step('X53: the old review is refused, and the load is approved again for the parcel that stayed');
  await signInAs(page, fay);
  await openTheRun(page, run);
  const current = await readAs<RunSeen>(page, `/api/v1/delivery-runs/${run.id}`);
  const stale = await fromPage(page, 'POST', `/api/v1/delivery-runs/${run.id}/approve-load`, {
    body: { review_token: firstToken, replaces: null },
    headers: { 'if-match': current.etag, 'idempotency-key': randomUUID() },
  });
  expect(
    [stale.status, ruleOf(stale.body)],
    `an approval asked on the facts seen before the move answered ${answerWords(stale.status, stale.body)}`,
  ).toEqual([409, 'facts_changed']);
  expect(
    (await readAs<RunSeen>(page, `/api/v1/delivery-runs/${run.id}`)).etag,
    'a refusal as obsolete changes nothing of the run',
  ).toBe(current.etag);
  await approveTheLoad(page);
  const again = await readAs<RunSeen>(page, `/api/v1/delivery-runs/${run.id}`);
  const secondApproval = again.body.approval;
  expect(secondApproval?.state).toBe('APPROVED');
  expect(secondApproval?.id, 'a new approval, not the one that ended').not.toBe(firstApprovalId);
  expect(
    approvedParcelProblems(secondApproval?.parcels ?? [], [
      { orderId: a.orderId, clearance: 'RIDER_CONFIRMED', amountMinor: a.priceMinor },
    ]),
    'the new approval judges the one parcel that stayed',
  ).toEqual([]);
  expect(
    again.body.approval_history?.find((earlier) => earlier.id === firstApprovalId),
    'the first approval is kept, ended',
  ).toMatchObject({ state: 'WITHDRAWN', ended_cause: cause });
  const shown = await asTheRider.get(`/api/v1/delivery-runs/${run.id}`);
  expect(shown.status).toBe(200);
  const load = (shown.body as unknown as RunSeen).approved_load;
  expect(
    load,
    'the rider reads the load that stands now: one parcel, the new approval',
  ).toMatchObject({
    approval_id: secondApproval?.id,
    parcel_count: 1,
  });
}

/**
 * **The day is moved on the order's page of promised days** (`reviseDeliveryCommitment`: its own question): the new day typed into the date field (which puts its slashes in and is read strictly), the recipient as
 * the party that asked, the reason that belongs to it, and the confirmation of the question. The page then says the parcel needs a call for the new day (soft: a draft word of the screen; the API's own answer is what
 * the journey asserts). The officer is signed in.
 */
async function moveTheDay(page: Page, parcel: MadeParcel, newDay: string): Promise<void> {
  await page.goto(`/orders/${parcel.orderId}/delivery-commitment`);
  await expectHeading(page, 'The days promised');
  const field = page.getByRole('group', { name: /^The new day/ }).getByRole('textbox');
  await field.click();
  await page.keyboard.type(typedDay(newDay));
  await expect(field, 'the date field read the day that was typed').toHaveValue(shownDay(newDay));
  await page.getByRole('radio', { name: 'The recipient', exact: true }).check();
  await page
    .getByRole('combobox', { name: /Why the day is moved/ })
    .selectOption('CUSTOMER_DEFERRED');
  await page.getByRole('button', { name: 'Move the day', exact: true }).click();
  const question = page.getByRole('alertdialog', { name: 'Move the promised day?' });
  await question.getByRole('button', { name: 'Move the day', exact: true }).click();
  // The question closes when the API has answered; what it said when it did not close is never repeated (the page's words and the answer's are the screens' own tests').
  await expect(question, 'the question of the move closes when the API has answered').toBeHidden();
  await expect
    .soft(
      page.getByText('The parcel needs a call for the new day.'),
      'the page tells that the moved parcel needs a call for the new day',
    )
    .toBeVisible();
  await expect
    .soft(
      page.getByText(
        'The recipient asked for another day. A day moved at the recipient’s request is not a Melarc miss.',
        { exact: true },
      ),
      'the history says who asked and why, and that it is no Melarc miss',
    )
    .toBeVisible();
}
