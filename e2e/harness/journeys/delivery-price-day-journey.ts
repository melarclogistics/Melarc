import { randomUUID } from 'node:crypto';

import { expect, test, type Page } from '@playwright/test';

import { arrange } from '../database.ts';
import { signInAs } from './actions.ts';
import { answerWords } from './delivery-diagnostics.ts';
import { addDays, movedDayProblems, shownDay, typedDay } from './delivery-exception-facts.ts';
import type { PromiseRead } from './delivery-exception-facts.ts';
import { describeDay } from './delivery-facts.ts';
import {
  collectTheParcels,
  evidence,
  onTheHubDay,
  readAs,
  readTheCommittedDay,
  type MadeParcel,
  type ParcelSpec,
  type Step,
} from './delivery-world.ts';
import { hubRunsOn } from './hub-calendar.ts';
import { clearBrowser, expectHeading, fromPage } from './pages.ts';
import type { JourneyContext } from './staff-journeys.ts';

/**
 * **A day that changes the price, walked end to end** (SLICE-002, Batch 13, B4 of the second audit; the journey E6.3c; the acceptance record's row X66, `AC-SLICE-002-46`). A Kasoa Corridor parcel paid for by its
 * recipient is made on the real intake screens and is promised its corridor's batch day, a Friday. An officer (**the maker**: Ops Staff, who may ask for a change of price and not decide one) asks for the Monday after,
 * on the order's days page. **The Monday is an off-day of the corridor, so it carries another price and the day is never moved by rule**: the page offers the change of price, the officer writes the note the senior
 * officer reads, and the change waits, the order keeping its day and its price. **A second officer** (**the checker**: Senior Ops, a different person, who may decide a change of price) asks to approve it and is **refused
 * for want of the recipient's own agreement** to the new amount, which only a call records; nothing changes. The maker then records the call, **the recipient agreeing to the exact amount of the new day** (the amount of
 * the change, for the day of the change: an agreement to another day or another amount is not this one's), and the checker approves on the real screen: the day moves, the price rises by the premium, and the
 * order's confirmation awaits a call for the new day. **The approval is then told twice, each as itself** (Batch 14, item 07): **a true replay** (the key, the words and the version the real screen sent it with) is the same answer once, and **a fresh decision**
 * (a new key, the version the change now has) is refused as exactly `already_decided` (never as a stale version, a refused body or a throttle, which would be other failures): no second price, no third promise, and the history keeps both promises and both prices.
 *
 * **Written and not executed** (Batch 13: the owner's order, no E6 stack is launched here). The journey is held by what a unit test can hold, the registry and its classification (`delivery-blocked-rows.test.ts`) and
 * the guards of the delivery files (`delivery-diagnostics.test.ts`), and its steps are the real operations and the real screens of the order's days page and of the checker's page, which their own component tests and
 * the database test `day-repricing.db.test.ts` hold at the API. **It has not run, so no row is claimed passed by it**: the acceptance record says "written, not run".
 *
 * **What it walks**: X66 for a recipient who pays the whole price (the premium raises the recipient's own portion, so the recipient's agreement is asked and the sender's consent is not: the sender's share does not
 * move). **What stays declared, by name, in E6.6**: the leg of the row where the sender pays (an order the sender pays whole is made by a payer correction that two officers decide, and the sender's consent is given with
 * the approval: a fixture branch of its own), and what the notices of the approval tell (a text to the recipient, read in the capture sink, which no journey here claims).
 *
 * **What it does not do**: it records no approval of a load and starts no run: that an affected load loses its approval, that only the moved stop leaves it and that its companion stays are held apart, by route tests
 * (`delivery-reschedule-release.db.test.ts`, `delivery-commitment-revision.db.test.ts`), because a premium day is never a day of a load that is approved today. **It invents no commercial clearance**: the parcel is
 * the recipient-pays order the platform clears, and nothing is arranged to make another.
 *
 * **The criteria it would assert** (cited when it has run): `AC-SLICE-002-46` (a price change is never applied by rule), `-49` (the new day is the order's promise), `-59` (an agreement is the agreement to this change).
 *
 * **What is real and what stands in** (annotated): the screens are the real Ops Portal against the real API, database and worker; **the recipient's call is an API leg**, the real operation `recordConfirmationAttempt` as the
 * officer's own session sends it, **not the call form**: the body it sends (the version, `reschedule`, the day, and the recipient's agreement to the exact amount) is the body the real call form builds, held by
 * `CallSection.test.tsx` ("sends a day and the recipient's agreement to an amount exactly as the journey of a day that changes the price does") and, at the API, by `day-repricing.db.test.ts` and `consent-exact-change.db.test.ts`;
 * the other journeys of E6 record an officer's call the same way; the orders' collection is arranged
 * (`add-collected-delivery`, place 6) and so is the corridor's batch day (`set-corridor-batch-day`, the seed's own Friday).
 *
 * **The day.** It needs no day of the hub's calendar: it plans for the days the order is promised for. A step whose screen or API is wrong is a finding of E2 to E5 and is reported, never patched here.
 */
/** The run of its own: place 6, the seventh of the closed list (`add-collected-delivery`: 0 to 5 are the other journeys' own). */
const PLACE = '6';
const PARCEL: ParcelSpec = {
  name: 'Esi Brobbey',
  phone: '024 410 2801',
  address: '12 Weija Junction Road, by the lorry park',
  size: 'Small',
  landmark: 'Beside the water tank',
  zone: 'Kasoa Corridor',
};
/**
 * **The second parcel of the collection, which the walk does not use**: a pickup is for two packages at least (`pickup_request_minimum_packages`, a pickup request of one package needs an exception), so the arranged collection of
 * this journey carries two, and the second is an ordinary home-zone parcel that is only checked in and ordered with the first (the first hosted run of this journey, 22 December 2026, was refused the arrangement for one).
 */
const COMPANION: ParcelSpec = {
  name: 'Yaw Antwi',
  phone: '024 410 2802',
  address: '14 Weija Junction Road, by the lorry park',
  size: 'Small',
  landmark: 'Beside the water tank',
};
/** The note the maker writes for the senior officer: words only, no number and no address. */
const MAKER_NOTE = 'The recipient asked for the Monday after her corridor day';
/** The words of the refusal the checker is told while no agreement is recorded (the page's own: `recipient_agreement_required`). */
const AGREEMENT_MISSING = /own agreement to the new amount is not recorded yet/;

/** The price and the shares of an order, as the API reads them. */
interface Shares {
  readonly sender_minor: number;
  readonly recipient_minor: number;
}
interface TermsSeen {
  readonly price: { readonly amount_minor: number };
  readonly payer_allocation: Shares;
}
/** The change of the order's terms, as the API reads it (the fields the walk asserts). */
interface ChangeSeen {
  readonly id: string;
  readonly state: string;
  readonly kind: string;
  readonly requested_by: string;
  readonly approved_by: string | null;
  readonly new_committed_date: string | null;
  readonly reviewed_terms: string;
  readonly previous: TermsSeen;
  readonly proposed: TermsSeen & { readonly price_delta: { readonly amount_minor: number } };
  readonly resulting_allocation: Shares | null;
}
/** The order, as the API reads it (the fields the walk asserts). */
interface OrderSeen {
  readonly payer_allocation: Shares;
  readonly terms_in_force: {
    readonly price: { readonly amount_minor: number };
    readonly changes: number;
    readonly adjustments: readonly { readonly id: string; readonly sequence: number }[];
  };
}

/** E6.3c: a corridor parcel's day that changes the price, asked, refused for want of the agreement, agreed on a call and decided by a second officer. */
export async function deliveryPriceDay(journey: JourneyContext): Promise<void> {
  await onTheHubDay(journey, (today, step) => walk(journey, today, step), {
    minutes: 9,
    anyDay: true,
  });
}

const orderOf = (page: Page, parcel: MadeParcel) =>
  readAs<OrderSeen>(page, `/api/v1/orders/${parcel.orderId}`);
const promisesOf = async (page: Page, parcel: MadeParcel): Promise<readonly PromiseRead[]> =>
  (
    await readAs<{ items: PromiseRead[] }>(
      page,
      `/api/v1/orders/${parcel.orderId}/delivery-commitments`,
    )
  ).body.items;
const changeOf = (page: Page, id: string) =>
  readAs<ChangeSeen>(page, `/api/v1/order-terms-changes/${id}`);

/**
 * **The maker asks for the day on the order's days page** (`reviseDeliveryCommitment` refuses a day that changes the price, and the page offers the change of price instead): the new day typed into the date
 * field, the recipient as the party that asked, the reason that belongs to it, the question of the move, and then the question of the change of price with the note a senior officer reads. Returns the change's
 * identifier, from the place the page gives for it. The officer is signed in.
 */
async function asksForTheChangeOfPrice(
  page: Page,
  parcel: MadeParcel,
  day: string,
): Promise<string> {
  await page.goto(`/orders/${parcel.orderId}/delivery-commitment`);
  await expectHeading(page, 'The days promised');
  const field = page.getByRole('group', { name: /^The new day/ }).getByRole('textbox');
  await field.click();
  await page.keyboard.type(typedDay(day));
  await expect(field, 'the date field read the day that was typed').toHaveValue(shownDay(day));
  await page.getByRole('radio', { name: 'The recipient', exact: true }).check();
  await page
    .getByRole('combobox', { name: /Why the day is moved/ })
    .selectOption('CUSTOMER_DEFERRED');
  await page.getByRole('button', { name: 'Move the day', exact: true }).click();
  const question = page.getByRole('alertdialog', { name: 'Move the promised day?' });
  await question.getByRole('button', { name: 'Move the day', exact: true }).click();
  // The day changes the price, so it is never moved as a day: the question tells so and offers the change of price.
  await question.getByRole('button', { name: 'Ask for the change of price' }).click();
  const review = page.getByRole('alertdialog', { name: 'Ask for a change of price?' });
  await review.getByLabel(/Note for the senior officer/).fill(MAKER_NOTE);
  await review.getByRole('button', { name: 'Ask a senior officer' }).click();
  await expect(
    page.getByText('Asked. A senior officer will decide.', { exact: false }),
    'the page tells the change was asked for and that the order keeps its day and its price',
  ).toBeVisible();
  const place = await page.getByRole('link', { name: 'Open the request' }).getAttribute('href');
  const id = /\/order-terms-changes\/([0-9a-f-]{36})$/.exec(place ?? '')?.[1];
  if (id === undefined) throw new Error('the page gave no place for the change that was asked for');
  return id;
}

/** The checker presses Approve on the change's page and confirms. What the page then says is the caller's to expect. */
async function asksToApprove(page: Page, changeId: string): Promise<void> {
  await page.goto(`/order-terms-changes/${changeId}`);
  await page.getByRole('button', { name: 'Approve' }).click();
  await page.getByRole('alertdialog').getByRole('button', { name: 'Yes, approve' }).click();
}

async function walk(journey: JourneyContext, today: string, step: Step): Promise<void> {
  const { page, context, stack } = journey;
  const database = stack.database.name;

  evidence(
    'real API and real screens: the intake (check-in, the order, the close), the order’s days page (the day asked for as a change of price), the checker’s page (the refusal, the approval) and the order’s histories, through the Ops Portal in a browser against the real API, database and worker',
  );
  evidence(
    'handset API (no rider app exists): the rider’s sign-in and its hand-over of the collection, as the rider’s own session; no rider screen is walked',
  );
  evidence(
    'real API, an officer’s session without the call form (an API LEG): the recipient’s call is the real operation recordConfirmationAttempt as the maker’s own session sends it, with its agreement, in the body the real call form builds (CallSection.test.tsx holds that body); the call form is not walked here, and day-repricing.db.test.ts',
  );
  evidence(
    'arranged data (closed list): add-collected-delivery (place 6: custody dated the previous hub day at noon), set-corridor-batch-day (the seed’s own Friday, written again), lapse-rider-challenge-window; the demonstration vendor and rider are the world’s',
  );
  evidence(
    'not claimed: the notice of the approval to the recipient (the capture sink is not read), a run, an approval of a load, a receipt or a start; the leg where the sender pays is declared by name in E6.6 (X66)',
  );

  step(
    'the arranged data: the Kasoa corridor’s batch day is the seed’s own, Friday, written again so that no earlier journey of a whole-list run has moved it',
  );
  expect(
    await arrange(database, 'set-corridor-batch-day', 'KASOA_CORRIDOR', 'FRI'),
    'the corridor’s batch day is written',
  ).toBe(1);

  const { world, parcels } = await collectTheParcels(
    journey,
    step,
    { place: PLACE, specs: [PARCEL, COMPANION] },
    today,
  );
  const [parcel] = parcels;
  if (parcel === undefined) throw new Error('the corridor parcel was made');
  const { dana: checker, fay: maker } = world;
  expect(checker, 'the maker and the checker are two people').not.toBe(maker);

  step(
    'the order is promised its corridor’s batch day, a Friday: read from the order and held to the day determined without the stack',
  );
  const batchDay = await readTheCommittedDay(page, [parcel], today, ['FRI']);
  const premiumDay = addDays(batchDay, 3);
  expect(
    hubRunsOn(premiumDay),
    `${describeDay(premiumDay)}, the Monday after the batch day, is a day the hub works`,
  ).toBe(true);
  await clearBrowser(journey.context);
  await signInAs(page, maker);
  const before = await orderOf(page, parcel);
  const priceBefore = before.body.terms_in_force.price.amount_minor;
  expect(
    before.body.payer_allocation.sender_minor,
    'a recipient-pays order: the sender owes nothing',
  ).toBe(0);
  expect(before.body.terms_in_force.adjustments, 'no change of terms has been decided').toEqual([]);
  expect((await promisesOf(page, parcel)).length, 'one promise: the batch day').toBe(1);

  step(
    'the maker asks for the Monday on the order’s days page: it changes the price, so it is asked for as a change of price, with a note for the senior officer',
  );
  const changeId = await asksForTheChangeOfPrice(page, parcel, premiumDay);
  const asked = await changeOf(page, changeId);
  expect(
    [asked.body.state, asked.body.kind, asked.body.new_committed_date],
    'the change is waiting, as a repricing, for the day asked for',
  ).toEqual(['REQUESTED', 'REPRICE', premiumDay]);
  const premium = asked.body.proposed.price_delta.amount_minor;
  expect(premium, 'the off-day carries a premium').toBeGreaterThan(0);
  expect(
    [
      asked.body.proposed.payer_allocation.sender_minor,
      asked.body.previous.payer_allocation.sender_minor,
    ],
    'the sender’s share does not move: only the recipient’s agreement is asked, never the sender’s consent',
  ).toEqual([0, 0]);
  const due = asked.body.proposed.payer_allocation.recipient_minor;
  expect(due, 'the recipient’s own share rises by the premium').toBe(
    asked.body.previous.payer_allocation.recipient_minor + premium,
  );

  step('until a decision the order keeps its day and its price, and has one promise');
  expect((await orderOf(page, parcel)).body.terms_in_force.price.amount_minor).toBe(priceBefore);
  expect(
    (await promisesOf(page, parcel)).map((promise) => promise.committed_date),
    'the promise in force is still the batch day',
  ).toEqual([batchDay]);

  step(
    'X66: a second officer asks to approve it before any agreement is recorded, and is refused for want of the recipient’s own agreement: nothing changes',
  );
  await clearBrowser(context);
  await signInAs(page, checker);
  await asksToApprove(page, changeId);
  await expect(
    page.getByText(AGREEMENT_MISSING),
    'the page tells that the recipient’s agreement is not recorded and that nothing was changed',
  ).toBeVisible();
  await page.keyboard.press('Escape');
  expect(
    [
      (await changeOf(page, changeId)).body.state,
      (await orderOf(page, parcel)).body.terms_in_force.price.amount_minor,
    ],
    'the change is still waiting and the price is still the first',
  ).toEqual(['REQUESTED', priceBefore]);
  expect((await promisesOf(page, parcel)).length, 'still one promise').toBe(1);

  step(
    'the recipient’s call is recorded with its agreement to the exact amount of the new day: the agreement is of this change, for this day and this amount',
  );
  await clearBrowser(context);
  await signInAs(page, maker);
  const record = await readAs<{ contact_version: string }>(
    page,
    `/api/v1/orders/${parcel.orderId}/confirmation`,
  );
  const called = await fromPage(
    page,
    'POST',
    `/api/v1/orders/${parcel.orderId}/confirmation/attempts`,
    {
      body: {
        contact_version: record.body.contact_version,
        outcome: 'reschedule',
        requested_date: premiumDay,
        agreement: { agreed_by: 'RECIPIENT', amount_due_minor: due },
      },
      headers: { 'idempotency-key': randomUUID() },
    },
  );
  expect(called.status, `the call answered ${answerWords(called.status, called.body)}`).toBe(201);

  step(
    'the second officer approves on the real screen: the day moves, the price rises by the premium, both prices are kept',
  );
  await clearBrowser(context);
  await signInAs(page, checker);
  // What the real screen sent for the decision is kept, so that the same request can be sent again exactly as it was.
  const approval = page.waitForRequest(
    (request) =>
      request.method() === 'POST' &&
      request.url().endsWith(`/order-terms-changes/${changeId}/decision`),
  );
  await asksToApprove(page, changeId);
  const sentApproval = await approval;
  await expect(
    page.getByText(/was approved\./),
    'the page tells that the change was approved',
  ).toBeVisible();
  const decided = await changeOf(page, changeId);
  expect(
    [
      decided.body.state,
      decided.body.resulting_allocation?.recipient_minor,
      decided.body.resulting_allocation?.sender_minor,
    ],
    'approved, the recipient paying the new amount and the sender nothing',
  ).toEqual(['APPROVED', due, 0]);
  expect(decided.body.approved_by, 'the checker is not the maker').not.toBe(
    decided.body.requested_by,
  );

  step(
    'a true replay: the approval the real screen sent, sent again with its own key, its own words and the version it was first sent on, is the same answer once',
  );
  const replay = await fromPage(page, 'POST', `/api/v1/order-terms-changes/${changeId}/decision`, {
    body: sentApproval.postDataJSON() as unknown,
    headers: {
      'idempotency-key': sentApproval.headers()['idempotency-key'] ?? '',
      'if-match': sentApproval.headers()['if-match'] ?? '',
    },
  });
  const replayed = replay.body as { state?: string; sequence?: number | null };
  expect(
    [replay.status, replayed.state, replayed.sequence],
    `a replay is the stored answer, the first decision (the answer was ${answerWords(replay.status, replay.body)})`,
  ).toEqual([200, 'APPROVED', 1]);

  step(
    'a fresh decision on the decided change, with a new key and the version the change now has, is refused as exactly already_decided: nothing is written',
  );
  const shown = await fromPage(page, 'GET', `/api/v1/order-terms-changes/${changeId}`);
  const again = await fromPage(page, 'POST', `/api/v1/order-terms-changes/${changeId}/decision`, {
    body: { decision: 'APPROVE', reviewed_terms: decided.body.reviewed_terms },
    headers: { 'idempotency-key': randomUUID(), 'if-match': shown.etag ?? '' },
  });
  const told = again.body as { code?: string; details?: { rule?: string } };
  expect(
    [again.status, told.code, told.details?.rule],
    `the refusal is the decided change's own (the answer was ${answerWords(again.status, again.body)}): a stale version, a refused body or a throttle would be another failure`,
  ).toEqual([409, 'STATE_CONFLICT', 'already_decided']);

  step(
    'the resulting history: two promises, the first kept and replaced; one decided change with both prices; the parcel awaits a call for the new day',
  );
  const after = await orderOf(page, parcel);
  expect(
    after.body.terms_in_force.price.amount_minor,
    'the price in force is the first price and the premium',
  ).toBe(priceBefore + premium);
  expect(
    after.body.terms_in_force.adjustments.map((each) => each.sequence),
    'one decided change, and no second: one applied revision whatever was sent after it',
  ).toEqual([1]);
  expect(
    movedDayProblems(await promisesOf(page, parcel), { first: batchDay, second: premiumDay }),
    'the order’s promises: the batch day kept and replaced, the premium day asked for by the recipient',
  ).toEqual([]);
  const awaiting = await readAs<{ state: string }>(
    page,
    `/api/v1/orders/${parcel.orderId}/confirmation`,
  );
  expect(
    awaiting.body.state,
    'the recipient’s call is owed again for the new day: an agreement of a day is not the delivery day’s confirmation',
  ).toBe('AWAITING_ATTEMPT');
  await page.goto(`/orders/${parcel.orderId}/delivery-commitment`);
  await expectHeading(page, 'The days promised');
  await expect
    .soft(
      page.getByText(
        'The recipient asked for another day. A day moved at the recipient’s request is not a Melarc miss.',
        { exact: true },
      ),
      'the history says who asked and why, and that it is no Melarc miss',
    )
    .toBeVisible();

  test.info().annotations.push({
    type: 'pending',
    description:
      'X66, the leg where the sender pays (declared by name in E6.6): an order the sender pays whole is made by a payer correction that two officers decide, and the sender’s consent is given with the approval; and the notice of the approval to the recipient, which the capture sink holds and this journey does not read. That an affected load loses its approval, that only the moved stop leaves it and that its companion stays are held by route tests, not walked here.',
  });
}
