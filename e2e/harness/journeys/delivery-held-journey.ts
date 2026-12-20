import { randomUUID } from 'node:crypto';

import { expect, type Page } from '@playwright/test';

import { answerWords } from './delivery-diagnostics.ts';
import { type CallSeen } from './delivery-exception-facts.ts';
import { heldParcelProblems, type HeldSeen } from './delivery-facts.ts';
import {
  collectTheParcels,
  evidence,
  expectParcelsWaitInQueueAndPool,
  onTheHubDay,
  readAs,
  readTheCommittedDay,
  type MadeParcel,
  type ParcelSpec,
  type Step,
} from './delivery-world.ts';
import { expectHeading, fromPage } from './pages.ts';
import type { JourneyContext } from './staff-journeys.ts';

/**
 * **A refusal and a disputed fee, recorded by an officer, and both parcels held and visible at the hub** (SLICE-002 task E6, the journey E6.3b; acceptance row X29, Batch 12 round 2). Two recipient-paid doorstep
 * parcels, made on the real intake screens from one arranged collection, wait for their calls. **An officer of the hub records a call on each, as the call form sends it** (\`recordConfirmationAttempt\`, the officer's own
 * session): on the first, that the recipient **declined** the parcel, and on the second, that the recipient **disputes the fee**. The journey shows what the real stack did: **each parcel is held and is listed among the
 * held parcels with what held it (the refusal; the fee disputed), since when, its age and its next step, on the API and on the real page; both remain listed when the list is read again after the page has been
 * opened, and the pool of their day offers a planner neither**. No follow-up form is invented: the journey asks for none and looks for none.
 *
 * **The walk's ids** (SLICE-002-ACCEPTANCE.md): X29 (one order refused, another with a fee dispute; both at the hub: Ops records each reason, both remain held and visible). The sender told, once, by a text in the
 * capture sink, of a refusal or a dispute is E6.5b's (X72, X96, with the rider's own call and the sender's business phone); the reinstatement of a refusal and the Vendor's agreement to cover the fee (X30) are not walked.
 *
 * **The criteria it asserts** (cited for what is asserted and no more): \`AC-SLICE-002-39\` (a refusal holds the parcel at once, and it is listed as refused), \`-40\` (a fee dispute holds the parcel at once, and it is
 * listed as disputed) and \`-41\` (every held parcel is listed with its reason, its age and its next step).
 *
 * **What is real and what stands in** (annotated): the screens are the real Ops Portal against the real API, database and worker, and the held parcels' page is read as an officer reads it; **the officer's two calls are the
 * real operation in the officer's own session, made without the call form** (the form's fields and its reasons are the screen tests' and the browser spec's, and its selectors are not walked here); the rider's half is
 * the handset client (no Rider app exists); the orders' collection is arranged (\`add-collected-delivery\`, place 5: custody dated the hub's previous day at noon).
 *
 * **What it does not walk, and why.** The text the sender is told (E6.5b reads it in the capture sink, over a business phone this journey does not give the vendor); the days of a hold, its reminders and its review
 * (time that must pass: \`E6.6\`); a refusal lifted by the recipient and the Vendor together (a database test's); the call form's own fields (the page tests').
 *
 * **The day.** It needs no day of the hub's calendar: an officer records calls on any day, so it runs on a Sunday too, and it is deferred, never waited for, when the hub's day has fewer than the minutes it asks
 * for. **The evidence of the three engines over HTTPS is owed to the hosted run**; run locally (\`chromium-secret\`, plain HTTP) it is a diagnostic. A step whose screen or API is wrong is a finding of E2 to E5 and is
 * reported, never patched here.
 */
const PLACE = '5';
const PARCELS: readonly [ParcelSpec, ParcelSpec] = [
  {
    name: 'Abigail Opoku',
    phone: '024 410 2701',
    address: '19 Adenta Barrier Lane, by the tailor',
    size: 'Small',
    landmark: 'Next to the tailor’s door',
  },
  {
    name: 'Kojo Amankwah',
    phone: '024 410 2702',
    address: '4 Madina Estate Close, past the church',
    size: 'Small',
    landmark: 'Behind the church gate',
  },
];
/** What the officer writes of each call: words only, no number. */
const REFUSAL_NOTE = 'Says she no longer wants the parcel';
const DISPUTE_NOTE = 'Says the shop pays the delivery fee';

/** E6.3b: a refusal and a disputed fee, recorded by an officer, and the two parcels held and visible. */
export async function deliveryHeld(journey: JourneyContext): Promise<void> {
  await onTheHubDay(journey, (today, step) => walk(journey, today, step), {
    minutes: 7,
    anyDay: true,
  });
}

/** One call of the officer's on a parcel that did not get through, as the call form sends it: the record is read, and the call is made under the version it read. The answer is the record as it now stands. */
async function officerRecords(
  page: Page,
  parcel: MadeParcel,
  call: { readonly reason: 'RECIPIENT_DECLINED' | 'FEE_DISPUTED'; readonly note: string },
): Promise<CallSeen> {
  const record = await readAs<{ contact_version: string }>(
    page,
    `/api/v1/orders/${parcel.orderId}/confirmation`,
  );
  const made = await fromPage(
    page,
    'POST',
    `/api/v1/orders/${parcel.orderId}/confirmation/attempts`,
    {
      body: {
        contact_version: record.body.contact_version,
        outcome: 'unreachable',
        reason_code: call.reason,
        note: call.note,
      },
      headers: { 'idempotency-key': randomUUID() },
    },
  );
  expect(made.status, `the call answered ${answerWords(made.status, made.body)}`).toBe(201);
  return made.body as CallSeen;
}

/** The held parcels as the API lists them (the hub's, a hundred at most), each with the order it is of. */
async function heldList(
  page: Page,
): Promise<readonly (HeldSeen & { readonly order_id: string })[]> {
  const read = await readAs<{ items: (HeldSeen & { order_id: string })[] }>(
    page,
    '/api/v1/held-parcels?page_size=100',
  );
  return read.body.items;
}

async function walk(journey: JourneyContext, today: string, step: Step): Promise<void> {
  const { page } = journey;

  evidence(
    'real API and real screens: the intake (check-in, the two orders, the close), the confirmation list and the held parcels’ page, through the Ops Portal in a browser against the real API, database and worker',
  );
  evidence(
    'real API, officer’s session without the call form: each call is the real operation recordConfirmationAttempt as the officer’s own session sends it; the call form’s selectors are not walked',
  );
  evidence(
    'handset API (no rider app exists): the rider’s sign-in, its hand-over of the collection and, on a working day, its check-in, as the rider’s own session; no rider screen is walked',
  );
  evidence(
    'arranged data (closed list): add-collected-delivery (place 5: custody dated the previous hub day at noon), lapse-rider-challenge-window; the demonstration vendor and riders are the reference fixture. No capture provider is read and no text is claimed',
  );

  const { parcels } = await collectTheParcels(
    journey,
    step,
    { place: PLACE, specs: PARCELS },
    today,
  );
  const [refused, disputed] = parcels;
  if (refused === undefined || disputed === undefined) throw new Error('two parcels were made');

  step('the day the orders are promised for, and both parcels waiting for their calls');
  const day = await readTheCommittedDay(page, parcels, today);
  await expectParcelsWaitInQueueAndPool(page, parcels, day);

  step('X29: the officer records that the recipient declined the first parcel');
  const refusal = await officerRecords(page, refused, {
    reason: 'RECIPIENT_DECLINED',
    note: REFUSAL_NOTE,
  });
  expect(
    refusal.state,
    'a recipient who declined holds the parcel at once: the record is refused',
  ).toBe('REFUSED');
  expect(
    refusal.confirmation_attempts,
    'the call is a record of the parcel, made by the office',
  ).toMatchObject([
    {
      outcome: 'unreachable',
      reason_code: 'RECIPIENT_DECLINED',
      performed_by_actor_type: 'OPS',
      superseded: false,
    },
  ]);

  step('X29: the officer records that the recipient disputes the fee of the second parcel');
  const dispute = await officerRecords(page, disputed, {
    reason: 'FEE_DISPUTED',
    note: DISPUTE_NOTE,
  });
  expect(
    dispute.confirmation_attempts,
    'the call is a record of the parcel, made by the office',
  ).toMatchObject([
    {
      outcome: 'unreachable',
      reason_code: 'FEE_DISPUTED',
      performed_by_actor_type: 'OPS',
      superseded: false,
    },
  ]);

  step(
    'X29: both parcels are held and listed, each with what held it, since when, its age and its next step',
  );
  const listed = await heldList(page);
  const found = (parcel: MadeParcel) => listed.find((each) => each.order_id === parcel.orderId);
  expect(
    heldParcelProblems(found(refused), {
      code: refused.code,
      category: 'REFUSAL',
      issue: 'REFUSAL',
    }),
    'the refused parcel, as the API lists it',
  ).toEqual([]);
  expect(
    heldParcelProblems(found(disputed), {
      code: disputed.code,
      category: 'DISPUTE',
      issue: 'FEE_DISPUTED',
    }),
    'the parcel whose fee is disputed, as the API lists it',
  ).toEqual([]);

  step('X29: both parcels are on the held parcels’ page, as the officer reads it');
  await page.goto('/held-parcels');
  await expectHeading(page, 'Held parcels');
  const refusedRow = page.getByRole('row').filter({ hasText: refused.code });
  const disputedRow = page.getByRole('row').filter({ hasText: disputed.code });
  await expect(refusedRow.first(), `${refused.code} is a row of the held parcels`).toBeVisible();
  await expect(disputedRow.first(), `${disputed.code} is a row of the held parcels`).toBeVisible();
  // The words of each row are judged and never repeated: a failure says which words were missing.
  const refusedWords = await refusedRow.first().innerText();
  const disputedWords = await disputedRow.first().innerText();
  expect
    .soft(refusedWords.includes('Refused'), 'the row says the first parcel was refused')
    .toBe(true);
  expect
    .soft(disputedWords.includes('Disputed'), 'the row says the second parcel is held as disputed')
    .toBe(true);
  expect.soft(disputedWords.includes('Fee disputed'), 'the row says what for: the fee').toBe(true);

  step('X29: after the page has been read, both are still held, and a planner is offered neither');
  const again = await heldList(page);
  for (const parcel of [refused, disputed]) {
    expect(
      again.some((each) => each.order_id === parcel.orderId),
      `${parcel.code} remains among the held parcels`,
    ).toBe(true);
  }
  const pool = await readAs<{ items: { order_id: string }[] }>(
    page,
    `/api/v1/ready-pool?service_date=${day}&page_size=100`,
  );
  expect(
    pool.body.items.filter((item) => [refused.orderId, disputed.orderId].includes(item.order_id))
      .length,
    'held parcels the pool of their day still offers to a planner',
  ).toBe(0);
}
