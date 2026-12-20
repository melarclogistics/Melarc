/**
 * What the delivery journeys of E6 (`delivery-smoke-journey.ts`, `delivery-normal-journey.ts`) know without a browser, a database or a stack: money as the screens write it and the texts say it, a number as
 * the order form takes it and as a text is sent to it, and the **comparisons** of what a run's answers say with what the journey made. Each comparison returns the differences it found, and an empty list is a
 * match: a journey asserts `toEqual([])`, and the unit test shows that a wrong amount, a missing or doubled expectation, a swapped landmark and a text that says too much are each found.
 *
 * Nothing here imports Playwright, so that it can be tested in the harness's own unit tests, which need neither a browser nor a database.
 *
 * **Batch 12 (the review of Batch 11, finding G): a check that can pass with the wrong evidence is no check.** The delivery-morning text is judged by its structure, derived from the draft words the template holds
 * (`MORNING_TEXT_DRAFT`, one mirrored copy whose test reads the template): the parcel once, one amount and it the recipient's own written whole, the call to expect, no telephone number in any format, no link, code or
 * payment method. The promise of an order is **the commitment in force** (`listDeliveryCommitments`: the row with no `superseded_at`), compared with the day the arranged custody independently makes it
 * (`firstServedDayAfter`), with a day asked for held apart from the standard day, and never read from the order's `derived_delivery_date`, which is only the standard day.
 */

/** The money of a figure written `GH₵85.00`, in pesewas. */
export function minorOf(written: string): number {
  const [cedis = '0', pesewas = '0'] = written.replace(/[^0-9.]/g, '').split('.');
  return Number(cedis) * 100 + Number(pesewas.padEnd(2, '0'));
}

/** The figure as a text says it: `GHS 85.00`. */
export function spokenOf(minor: number): string {
  return `GHS ${String(Math.trunc(minor / 100))}.${String(minor % 100).padStart(2, '0')}`;
}

/**
 * A Ghanaian number as the order form takes it (`024 410 2201`) in the form the platform keeps it and a text is sent to (E.164, `+233244102201`): the trunk `0` of ten digits becomes the country code.
 * A number that is not ten digits after its spaces is a mistake of the journey's own data, and says so.
 */
export function e164Of(entered: string): string {
  const compact = entered.replaceAll(/[\s-]/g, '');
  if (!/^0\d{9}$/.test(compact)) {
    throw new Error(
      `"${entered}" is not a Ghanaian number written with its trunk 0 and nine more digits.`,
    );
  }
  return `+233${compact.slice(1)}`;
}

/**
 * What may stand between the digits of a telephone number a person writes: blanks, dots, hyphens and the other dashes, slashes, brackets and a middle dot or an underscore. At most three of them between two digits, so
 * that `024 - 000 - 0000` is one number and `ACC-OR-7KQ2MZ for Nana, 12 parcels` is not.
 */
const BETWEEN_DIGITS = String.raw`[\s.\-\u2010-\u2015\u2212/\\()·_]`;
const A_TELEPHONE_NUMBER = new RegExp(String.raw`\+?\d(?:${BETWEEN_DIGITS}{0,3}\d){6,}`, 'g');

/**
 * The telephone numbers a text carries, **in any way a person writes one**: with or without the country code, with blanks, dots, hyphens, slashes or brackets between the digits (`024 000 0000`, `024/000/0000`,
 * `(024)000-0000`, `024.000.0000`, `+233 24 000 0000`, `0240000000`). A number is seven or more digits that follow one another with at most three of those characters between any two. A caller that holds digits
 * of its own in the text (an order's code, a fee) takes them out first.
 */
export function telephoneNumbersIn(text: string): string[] {
  return [...text.matchAll(A_TELEPHONE_NUMBER)].map((found) => found[0]);
}

/** A text with every telephone number it carries put out of the way (`<number>`), for a line that is told in a report: a number of a person is never printed. */
export function withNumbersMasked(text: string): string {
  return text.replaceAll(A_TELEPHONE_NUMBER, '<number>');
}

/**
 * **The draft words of the delivery-morning text, as `DELIVERY_MORNING_RECIPIENT` of `apps/api/src/platform/notifications/templates.ts` holds them** (the wording, and the two phrases its fee is said with): the one place
 * the harness mirrors them, so that the check below is derived from the template and not from a sentence of its own. The words are drafts the owner has not approved; when they change, this copy changes with them, and
 * `delivery-facts.test.ts` reads the template and fails until it does (the harness never imports the application's code).
 */
export const MORNING_TEXT_DRAFT = {
  wording:
    'Melarc Logistics plans to deliver parcel {order} today. {fee} Please expect a call from your rider.',
  feeDue: 'Delivery fee due from you is',
  feeNone: 'No delivery fee is due.',
} as const;

/** What the wording says after the fee: **that the recipient is to expect a call from the rider** (AC-SLICE-002-48), taken from the wording and not written again. */
export const RIDER_CALL_NOTICE: string = MORNING_TEXT_DRAFT.wording
  .slice(MORNING_TEXT_DRAFT.wording.indexOf('{fee}') + '{fee}'.length)
  .trim();

/** The fee as the text says it: the phrase that binds it to the recipient, the amount spoken as the template speaks it and a full stop, or that none is due. */
export function feeSentenceOf(amountMinor: number): string {
  return amountMinor === 0
    ? MORNING_TEXT_DRAFT.feeNone
    : `${MORNING_TEXT_DRAFT.feeDue} ${spokenOf(amountMinor)}.`;
}

/** The text the draft words make for a parcel and the recipient's own amount: what a message of the capture sink is expected to be, and the example the tests start from. */
export function morningTextOf(code: string, amountMinor: number): string {
  return MORNING_TEXT_DRAFT.wording
    .replace('{order}', code)
    .replace('{fee}', feeSentenceOf(amountMinor));
}

/** The figures of a text that read as money: a figure beside `GHS`, `GH₵`, `GHC`, `₵`, `cedis` or `pesewas`, and any figure with decimals. Whole, with its separators: `GHS 35.005` is one figure and not `GHS 35.00`. */
const A_MONEY_FIGURE =
  /(?:GHS|GH₵|GHC|₵|cedis?|pesewas?)\s*\d[\d,]*(?:\.\d+)*|\d[\d,]*(?:\.\d+)*\s*(?:GHS|GHC|cedis?|pesewas?)(?![A-Za-z])|\d[\d,]*\.\d+(?:\.\d+)*/gi;

const AN_ORDER_CODE = /(?<![A-Z0-9-])ACC-[A-Z]{2}-[A-Z0-9]+(?![A-Z0-9])/g;

/** How many times a code stands in a text as a whole: not as the beginning or the end of a longer one (`ACC-OR-TEST` is not in `ACC-OR-TEST9`). */
function timesCodeStands(text: string, code: string): number {
  return [...text.matchAll(AN_ORDER_CODE)].filter((found) => found[0] === code).length;
}

/**
 * What a delivery-morning text must keep (AC-SLICE-002-48, -72): **the parcel once, the recipient's own exact fee once and no other amount, and a call to expect from the rider; no number, no code to give, no
 * link, no payment method.** The structure is derived from the draft words (`MORNING_TEXT_DRAFT`), and a sentence the owner has not approved is never required beyond what it binds: the parcel, the phrase that binds the
 * fee to the recipient, the amount spoken as the template speaks it, and the call the recipient is to expect. It returns what is wrong with the text (an empty list is a text that keeps the rule); **a problem names
 * the rule and, at most, the parcel's code and an amount, and never repeats the text.**
 */
export function morningTextProblems(
  text: string,
  parcel: { readonly code: string; readonly amountMinor: number },
): string[] {
  const problems: string[] = [];

  // The parcel: its own code, once, and no other parcel's.
  const named = timesCodeStands(text, parcel.code);
  if (named === 0) problems.push('it does not name the parcel');
  if (named > 1) problems.push('it names the parcel more than once');
  const others = new Set(
    [...text.matchAll(AN_ORDER_CODE)]
      .map((found) => found[0])
      .filter((code) => code !== parcel.code),
  );
  for (const other of others) problems.push(`it names another parcel, ${other}`);
  const aside = text.replaceAll(AN_ORDER_CODE, '\u0001');

  // The fee: exactly one figure that reads as money and it is the recipient's own, written whole.
  const amount = spokenOf(parcel.amountMinor);
  // A figure with no currency beside it that is long enough to be a telephone number written with dots (`024.000.0000`) is that number, found below, and no amount.
  const figures = [...aside.matchAll(A_MONEY_FIGURE)]
    .map((found) => found[0])
    .filter((figure) => /[A-Za-z₵]/.test(figure) || telephoneNumbersIn(figure).length === 0);
  let amountsAreRight = true;
  if (parcel.amountMinor === 0) {
    for (const figure of new Set(figures)) {
      problems.push(`it says an amount where none is due, ${figure}`);
      amountsAreRight = false;
    }
  } else {
    const right = figures.filter((figure) => figure === amount).length;
    if (right === 0) {
      problems.push(`it does not say the recipient's own fee, ${amount}`);
      amountsAreRight = false;
    }
    if (right > 1) {
      problems.push('it says the fee more than once');
      amountsAreRight = false;
    }
    for (const other of new Set(figures.filter((figure) => figure !== amount))) {
      problems.push(`it says another amount, ${other}`);
      amountsAreRight = false;
    }
  }
  // How the draft words bind it to the recipient: told only when the amounts themselves are right, so that one fault is not told twice.
  if (amountsAreRight && !text.includes(feeSentenceOf(parcel.amountMinor))) {
    problems.push(
      `it does not say the fee as the draft words do: "${feeSentenceOf(parcel.amountMinor)}"`,
    );
  }

  // The call to expect.
  if (!text.includes(RIDER_CALL_NOTICE)) {
    problems.push('it does not tell the recipient to expect a call from the rider');
  }

  if (
    /https?:|ftp:|www\.|\b[a-z0-9-]+\.(?:com|net|org|gh|app|io|link|ly|me|co|dev|xyz|invalid|example|test|local)\b/i.test(
      text,
    )
  ) {
    problems.push('it carries a link');
  }
  if (/\b(otp|one[- ]time|passcode|verification code|pin)\b/i.test(text)) {
    problems.push('it carries or names a code to give');
  }
  if (/\b(momo|mobile money|visa|mastercard|cash|card|bank|transfer)\b/i.test(text)) {
    problems.push('it names a payment method');
  }

  // The parcel's code and the amounts told above are the digits it is meant to hold; with them put out of the way, a telephone number in any form is found, and any other digit is a figure the draft words do not hold.
  let rest = aside;
  for (const figure of new Set(figures)) rest = rest.replaceAll(figure, '\u0001');
  if (telephoneNumbersIn(rest).length > 0) problems.push('it carries a number');
  rest = rest.replaceAll(A_TELEPHONE_NUMBER, '\u0001');
  if (/\d/.test(rest)) problems.push('it carries a figure the draft words do not hold');
  return problems;
}

/** One expectation of cash, as a staff read of a received run gives it (`DeliveryRunReceipt.expectations`). */
export interface ExpectationRead {
  readonly order_id: string;
  readonly expected_minor: number;
  readonly conditional: boolean;
  readonly state: string;
}

/**
 * **One amount expectation for each parcel that owes an amount, and for no other** (AC-SLICE-002-65): each the recipient's own amount, none conditional (the parcel left confirmed), each only expected (nothing
 * is collected and no money has moved). `owing` is what the journey made: the parcels and what each of their prices said.
 */
export function expectationProblems(
  expectations: readonly ExpectationRead[],
  owing: readonly { readonly orderId: string; readonly amountMinor: number }[],
): string[] {
  const problems: string[] = [];
  for (const parcel of owing) {
    const mine = expectations.filter((each) => each.order_id === parcel.orderId);
    if (mine.length !== 1) {
      problems.push(
        `the parcel ${parcel.orderId} has ${String(mine.length)} expectations, not one`,
      );
      continue;
    }
    const [only] = mine;
    if (only?.expected_minor !== parcel.amountMinor) {
      problems.push(
        `the parcel ${parcel.orderId} expects ${String(only?.expected_minor)}, and its price said ${String(parcel.amountMinor)}`,
      );
    }
    if (only?.conditional !== false) {
      problems.push(`the parcel ${parcel.orderId} is told conditional, and it left confirmed`);
    }
    if (only?.state !== 'EXPECTED') {
      problems.push(
        `the parcel ${parcel.orderId} is ${String(only?.state)}, and nothing was collected`,
      );
    }
  }
  for (const each of expectations) {
    if (!owing.some((parcel) => parcel.orderId === each.order_id)) {
      problems.push(`an expectation for ${each.order_id}, which owes nothing on this load`);
    }
  }
  return problems;
}

/** One stop of a run as a read gives it. */
export interface StopRead {
  readonly id: string;
  readonly order_id: string;
  readonly sequence: number;
  readonly state: string;
  readonly refined_location_note?: string | null;
}

/** The orders of a run's stops in the order of their sequence. */
export function orderOfStops(stops: readonly StopRead[]): string[] {
  return stops.toSorted((a, b) => a.sequence - b.sequence).map((stop) => stop.order_id);
}

/**
 * **Each stop carries the landmark its own call captured** (AC-SLICE-002-06), and no stop another's: `wanted` is what the journey told each order's call. A stop that is not there, one that is there twice and a
 * landmark that is missing or another parcel's are each found.
 */
export function landmarkProblems(
  stops: readonly StopRead[],
  wanted: readonly { readonly orderId: string; readonly landmark: string }[],
): string[] {
  const problems: string[] = [];
  for (const parcel of wanted) {
    const mine = stops.filter((stop) => stop.order_id === parcel.orderId);
    if (mine.length !== 1) {
      problems.push(`the order ${parcel.orderId} is on ${String(mine.length)} stops, not one`);
      continue;
    }
    const note = mine[0]?.refined_location_note ?? null;
    if (note !== parcel.landmark) {
      problems.push(
        `the stop of ${parcel.orderId} says ${note === null ? 'no landmark' : `"${note}"`}, and its call captured "${parcel.landmark}"`,
      );
    }
  }
  if (stops.length !== wanted.length) {
    problems.push(
      `the run has ${String(stops.length)} stops, and ${String(wanted.length)} were called`,
    );
  }
  return problems;
}

/** Whether every landmark is its own: two parcels that say the same words would prove nothing about which stop a landmark reached. */
export function landmarksAreDistinct(landmarks: readonly string[]): boolean {
  return new Set(landmarks).size === landmarks.length;
}

/** What a text of the capture sink is to a journey: where it went, and the name of its file. */
export interface SunkText {
  readonly dedupeId: string;
  readonly destination: string;
}

/** The texts the sink holds that it did not hold when `before` was taken: the names of the files then, so that what an earlier journey left is never counted. */
export function textsSince<T extends SunkText>(
  before: ReadonlySet<string>,
  now: readonly T[],
): T[] {
  return now.filter((text) => !before.has(text.dedupeId));
}

/** The destinations of some texts, each once, in the order they were first told: what a journey says "went to nobody else" about. */
export function destinationsOf(texts: readonly SunkText[]): string[] {
  return [...new Set(texts.map((text) => text.destination))];
}

/** A pause, for a claim that nothing was sent: a text of the notification lane is relayed within about two seconds of its envelope, so that "none" is judged after the lane has had its turn. */
export function pause(milliseconds: number): Promise<void> {
  return new Promise<void>((resolve) => {
    setTimeout(resolve, milliseconds);
  });
}

/** The registration of a motorcycle as the API keeps and answers it: upper case, and nothing but letters and figures (`GW-6202-26` is `GW620226`; `motorcycle-registration.ts` of the API). */
export function canonicalRegistration(registration: string): string {
  return registration.toUpperCase().replaceAll(/[^A-Z0-9]/g, '');
}

/**
 * The seconds each step of a journey took, as the lines of its report, and the whole in the last line. A journey has five minutes (the timeout of the staff journeys, which no journey raises), and the step
 * that is slow on a machine is the one to look at before a journey is cut in two.
 */
export function timelineLines(
  steps: readonly { readonly label: string; readonly milliseconds: number }[],
): string[] {
  const seconds = (milliseconds: number): string => (milliseconds / 1000).toFixed(1).padStart(6);
  const total = steps.reduce((sum, step) => sum + step.milliseconds, 0);
  return [
    ...steps.map((step) => `${seconds(step.milliseconds)} s  ${step.label}`),
    `${seconds(total)} s  in all`,
  ];
}

const DAY_FORM = /^\d{4}-\d{2}-\d{2}$/;

/** A calendar day (`YYYY-MM-DD`) as a date at noon UTC, so that the weekday is the day's own whatever the machine's zone; a text that is not a real day is refused. */
function noonOf(day: string): Date {
  const noon = new Date(`${day}T12:00:00Z`);
  if (
    !DAY_FORM.test(day) ||
    Number.isNaN(noon.getTime()) ||
    noon.toISOString().slice(0, 10) !== day
  ) {
    throw new Error(`"${day}" is not a calendar day in the form YYYY-MM-DD.`);
  }
  return noon;
}

/** The days of the week as the hub's settings write them. */
export type ServiceDay = 'MON' | 'TUE' | 'WED' | 'THU' | 'FRI' | 'SAT' | 'SUN';
const SERVICE_DAY_OF_WEEKDAY: readonly ServiceDay[] = [
  'SUN',
  'MON',
  'TUE',
  'WED',
  'THU',
  'FRI',
  'SAT',
];

/** The days the hub serves: Monday to Saturday (MSC-DEC-149), every day an order of Accra & Tema can be promised for. A corridor is served on its batch days only, and says so to `firstServedDayAfter`. */
export const HUB_SERVICE_DAYS: readonly ServiceDay[] = ['MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT'];

/** The weekday of a calendar day, in the hub's own words for it. */
export function serviceDayOf(day: string): ServiceDay {
  return SERVICE_DAY_OF_WEEKDAY[noonOf(day).getUTCDay()] ?? 'SUN';
}

/** A calendar day some days after another (or, for a negative number, before it). */
export function shiftDay(day: string, days: number): string {
  const noon = noonOf(day);
  noon.setUTCDate(noon.getUTCDate() + days);
  return noon.toISOString().slice(0, 10);
}

/** More days than any week of service days could need: a destination that is served on no day fails here and not in a loop (the API's own bound). */
const HORIZON_DAYS = 14;

/**
 * **The first day after a custody day on which the orders are served: the standard promise of an order** (`delivery-date.ts` of the API: "the first day after the custody day, on the hub's clock, on which the
 * destination is served"; the real itemization promises each order this day unless one was asked for). It is a pure function of the day custody passed and the days served, **written once and independent of any answer
 * of the stack**: the hub serves Monday to Saturday, so a Saturday's custody is promised the Monday and a Sunday's custody the Monday as well; a corridor names its batch days.
 */
export function firstServedDayAfter(
  custodyDay: string,
  served: readonly ServiceDay[] = HUB_SERVICE_DAYS,
): string {
  for (let ahead = 1; ahead <= HORIZON_DAYS; ahead += 1) {
    const candidate = shiftDay(custodyDay, ahead);
    if (served.includes(serviceDayOf(candidate))) return candidate;
  }
  throw new Error(`No day within ${String(HORIZON_DAYS)} days of ${custodyDay} is a day served.`);
}

/**
 * The first day the hub works on or after a calendar day: the day itself from Monday to Saturday and the Monday after a Sunday (MSC-DEC-149). It is the day the real itemization promises an order whose custody was
 * dated the day before: **today on a working day, and the Monday on a Sunday**.
 */
export function firstServedDayOnOrAfter(day: string): string {
  return firstServedDayAfter(shiftDay(day, -1));
}

/** The day the arrangement dates the custody of the collection it leaves (`add-collected-delivery`): noon of the hub's previous day, so that the orders made from it are promised the first served day after it. */
export function arrangedCustodyDay(today: string): string {
  return shiftDay(today, -1);
}

const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'] as const;
const MONTHS = [
  'Jan',
  'Feb',
  'Mar',
  'Apr',
  'May',
  'Jun',
  'Jul',
  'Aug',
  'Sep',
  'Oct',
  'Nov',
  'Dec',
] as const;

/** A day as a person says it in a report: `Mon 21 Dec 2026`. */
export function describeDay(day: string): string {
  const noon = noonOf(day);
  return `${WEEKDAYS[noon.getUTCDay()] ?? ''} ${String(noon.getUTCDate())} ${MONTHS[noon.getUTCMonth()] ?? ''} ${String(noon.getUTCFullYear())}`;
}

/**
 * One commitment of an order as `listDeliveryCommitments` gives it, as far as the comparison reads it. **The promise in force is the row with no `superseded_at`** (`DeliveryCommitment`); the order's own
 * `derived_delivery_date` is only the standard day (the `default_date` of the first commitment, migration 0217), and a day that was asked for is the `requested_date` of the row that carries it.
 */
export interface CommitmentRead {
  readonly sequence: number;
  readonly default_date: string;
  readonly requested_date: string | null;
  readonly committed_date: string;
  readonly superseded_at: string | null;
}

/** What a journey knows of the promise of the orders it made **without reading it from the stack**: the day the arrangement dated their custody, the days they are served, and a day it asked for on purpose. */
export interface PromiseExpectation {
  /** The day custody passed (`arrangedCustodyDay`): the standard promise is counted from it. */
  readonly custodyDay: string;
  /** The weekdays the orders' destination is served (the hub's Monday to Saturday unless a corridor names its batch days). */
  readonly served?: readonly ServiceDay[];
  /**
   * **A future service day the journey asked for** (the order form's own field): the promise in force is then that day and the standard day stays the first served day after custody, so that the two are asserted
   * apart. It is a Monday to Saturday day no earlier than the first working day after custody (Version 1 has no express service); one that is not is a mistake of the journey, and says so.
   */
  readonly requestedDay?: string;
}

/** The three days an expectation holds apart: the standard promise, the day asked for (none when nobody asked) and the day promised. */
export interface ExpectedPromise {
  readonly standardDay: string;
  readonly requestedDay: string | null;
  readonly promisedDay: string;
}

/** The promise an order made from the arranged custody must carry, **determined independently of the answer**: the first served day after custody, or the day asked for. */
export function expectedPromise(expectation: PromiseExpectation): ExpectedPromise {
  const standardDay = firstServedDayAfter(expectation.custodyDay, expectation.served);
  const requestedDay = expectation.requestedDay ?? null;
  if (requestedDay !== null) {
    if (serviceDayOf(requestedDay) === 'SUN') {
      throw new Error(
        `${describeDay(requestedDay)} is a Sunday: no delivery is promised for it, so a journey cannot ask for it.`,
      );
    }
    const earliest = firstServedDayAfter(expectation.custodyDay);
    if (requestedDay < earliest) {
      throw new Error(
        `${describeDay(requestedDay)} is before ${describeDay(earliest)}, the first working day after the custody of ${describeDay(expectation.custodyDay)}: Version 1 has no express service.`,
      );
    }
  }
  return { standardDay, requestedDay, promisedDay: requestedDay ?? standardDay };
}

/**
 * **The promise in force of each order is the day the arrangement makes it, and not the day the stack happens to say** (the review of Batch 11, finding G): of each order's history **the one commitment with no
 * `superseded_at` is read, and it is the only one**; its `committed_date` is compared with the independently determined promise (`expectedPromise`: the first served day after the arranged custody, or the day asked
 * for), its `default_date` with the standard day beside it, and its `requested_date` with the day asked for, so that **a day asked for is asserted apart from the standard day** and a standard day cannot pass for a day
 * asked for or the other way round. It holds after a revision too, with the revised day as the day asked for. An empty list is a mistake of the journey. A problem names the order by its code and the days by the
 * names a person gives them, and holds nothing else.
 */
export function committedDayProblems(
  orders: readonly { readonly code: string; readonly history: readonly CommitmentRead[] }[],
  expectation: PromiseExpectation,
): string[] {
  if (orders.length === 0) return ['no order was read'];
  const wanted = expectedPromise(expectation);
  const after = `the first served day after the custody of ${describeDay(expectation.custodyDay)}`;
  const problems: string[] = [];
  for (const { code, history } of orders) {
    const inForce = history.filter((each) => each.superseded_at === null);
    const [now] = inForce;
    if (inForce.length !== 1 || now === undefined) {
      problems.push(`${code} has ${String(inForce.length)} commitments in force, not one`);
      continue;
    }
    if (history.some((each) => each.sequence > now.sequence)) {
      problems.push(`the commitment in force of ${code} is not its latest`);
    }
    const promiseIsWrong = now.committed_date !== wanted.promisedDay;
    const standardIsWrong = now.default_date !== wanted.standardDay;
    if (
      promiseIsWrong &&
      standardIsWrong &&
      wanted.requestedDay === null &&
      now.default_date === now.committed_date
    ) {
      problems.push(
        `${code} is promised for ${describeDay(now.committed_date)}, and ${after} is ${describeDay(wanted.standardDay)}`,
      );
    } else {
      if (promiseIsWrong) {
        problems.push(
          `the promise in force of ${code} is ${describeDay(now.committed_date)}, and it should be ${describeDay(wanted.promisedDay)} (${wanted.requestedDay === null ? after : 'the day asked for'})`,
        );
      }
      if (standardIsWrong) {
        problems.push(
          `the standard day of ${code} is ${describeDay(now.default_date)}, and ${after} is ${describeDay(wanted.standardDay)}`,
        );
      }
    }
    if (now.requested_date !== wanted.requestedDay) {
      const says =
        now.requested_date === null
          ? 'says no day was asked for'
          : `says it was asked for ${describeDay(now.requested_date)}`;
      problems.push(
        wanted.requestedDay === null
          ? `${code} ${says}, and nobody asked for a day`
          : `${code} was asked for ${describeDay(wanted.requestedDay)}, and ${says}`,
      );
    }
  }
  return problems;
}

/* ------------------------------------------------------------------------------- numbers, told as counts and booleans (round 2) */

const digitsIn = (text: string): string => text.replaceAll(/\D/g, '');

/**
 * **How many of the texts went to one of the numbers**, compared by their digits (`+233 24 410 2301` and `+233244102301` are one number). A journey claims "nothing reached them" or "nothing reached anyone else" with a
 * count, so that a failure says how many texts and never repeats the number they reached: the recorders of the secret specs are off, and a report is read by people who must not meet a recipient's number in it.
 */
export function textsTo(texts: readonly SunkText[], numbers: readonly string[]): number {
  const wanted = new Set(numbers.map(digitsIn));
  return texts.filter((text) => wanted.has(digitsIn(text.destination))).length;
}

/** How many of the texts went to a number that is none of these. */
export function textsToOthers(texts: readonly SunkText[], numbers: readonly string[]): number {
  return texts.length - textsTo(texts, numbers);
}

/** Whether the numbers found are exactly the numbers wanted, in any order and compared by their digits: a boolean, so that a matcher over them never prints a number. */
export function sameNumbers(
  found: readonly (string | null | undefined)[],
  wanted: readonly string[],
): boolean {
  const left = found.map((number) => digitsIn(number ?? '')).toSorted();
  const right = wanted.map(digitsIn).toSorted();
  return left.length === right.length && left.every((number, at) => number === right[at]);
}

/* ------------------------------------------------------------------------------------- what a rider is told, stage by stage (finding B) */

/** What a list of calls says of one parcel: not there, there with its run unnamed (a draft released for its calls) or there with its run named (a dispatched run). */
export type Shown = 'absent' | 'listed, run unnamed' | 'listed, run named';

/** One item of a rider's list of calls, as far as the comparison reads it. */
export interface CallItem {
  readonly order_id: string;
  readonly delivery_run_id?: string | null;
  readonly delivery_stop_id?: string | null;
}

/** What one list of calls says of one parcel: **an item names its run and its stop to a rider only once the run is dispatched** (`RecipientConfirmationItem`). */
export function shownIn(items: readonly CallItem[], orderId: string): Shown {
  const item = items.find((each) => each.order_id === orderId);
  if (item === undefined) return 'absent';
  const named = (item.delivery_run_id ?? null) !== null || (item.delivery_stop_id ?? null) !== null;
  return named ? 'listed, run named' : 'listed, run unnamed';
}

/** What a rider is told of one parcel at one stage: the five reads of the contract's table (`rider-confirmation-reads.db.test.ts` holds the same table on the real database). */
export interface RiderReading {
  /** The parcel among the calls the rider lists. */
  readonly list: Shown;
  /** The parcel among the calls narrowed to its run (`delivery_run_id`). */
  readonly filtered: Shown;
  /** The parcel among the calls narrowed to a run that is not there: never found, by anyone. */
  readonly elsewhere: Shown;
  /** `getRecipientConfirmation`. */
  readonly record: number;
  /** `listDeliveryCommitments`. */
  readonly commitments: number;
}

/** The stages a rider's entitlement changes at: a draft not yet released (planning work: no call), a draft released for its calls (the call, the record and the promises, the run unnamed) and a dispatched run (the run named). */
export type RiderStage = 'DRAFT_NOT_RELEASED' | 'DRAFT_RELEASED' | 'DISPATCHED';

/** What a rider is told of a parcel: **the rider that holds its call** by stage, and **nothing at every stage for another rider** (`HELD_UNNAMED`, `HELD_NAMED` and `NOTHING` of `rider-confirmation-reads.db.test.ts`). */
export function expectedRiderReading(stage: RiderStage, holdsTheCall: boolean): RiderReading {
  if (!holdsTheCall || stage === 'DRAFT_NOT_RELEASED') {
    return {
      list: 'absent',
      filtered: 'absent',
      elsewhere: 'absent',
      record: 404,
      commitments: 404,
    };
  }
  const named: Shown = stage === 'DISPATCHED' ? 'listed, run named' : 'listed, run unnamed';
  return { list: named, filtered: named, elsewhere: 'absent', record: 200, commitments: 200 };
}

/** **The reads of a rider that differ from what the stage holds**, each named with the two words (an empty list is a match): the words are closed (a state of a list, a status). */
export function riderReadingProblems(
  found: RiderReading,
  stage: RiderStage,
  holdsTheCall: boolean,
): string[] {
  const wanted = expectedRiderReading(stage, holdsTheCall);
  const problems: string[] = [];
  const told = (what: string, now: Shown, should: Shown): void => {
    if (now !== should) {
      problems.push(`${what}: the rider is told "${now}", and it should be told "${should}"`);
    }
  };
  const answered = (what: string, now: number, should: number): void => {
    if (now !== should)
      problems.push(`${what}: answered ${String(now)}, and it should be ${String(should)}`);
  };
  told('the list of calls', found.list, wanted.list);
  told('the list narrowed to the run', found.filtered, wanted.filtered);
  told('the list narrowed to a run that is not there', found.elsewhere, wanted.elsewhere);
  answered('the record of the call', found.record, wanted.record);
  answered('the promises of the parcel', found.commitments, wanted.commitments);
  return problems;
}

/** How many of the promises a rider reads tell who approved them: **none may** (the rider that holds the call reads the history, and the officer who approved a change is never told to it). */
export function approversTold(
  promises: readonly { readonly approved_by_staff_id?: string | null }[],
): number {
  return promises.filter((promise) => (promise.approved_by_staff_id ?? null) !== null).length;
}

/* ------------------------------------------------------------------------- the release on a day that is not the run's (finding F) */

const oneLine = (text: string): string => text.replaceAll(/\s+/g, ' ').trim();

/**
 * **A release that is shut on a day that is not the run's, and says so once**: the page draws the control at the head of the run and, beside the blocker *The run has not been released for calls*, a second (or only
 * the first); both are drawn from one answer (`releaseOfferOf`), so **none can be pressed, and each has its reason beside it, in the same words**. `controls` are the "Release for calls" buttons the page draws,
 * `words` the lines of the reason it says (the blanks between words are one, as a person reads them).
 */
export function releaseHeldProblems(
  controls: readonly { readonly enabled: boolean }[],
  words: readonly string[],
): string[] {
  if (controls.length === 0) {
    return ['no "Release for calls" is drawn for a run that has a rider and has not been released'];
  }
  const problems: string[] = [];
  const open = controls.filter((control) => control.enabled).length;
  if (open > 0) {
    problems.push(
      `${String(open)} of the ${String(controls.length)} "Release for calls" control(s) can be pressed on a day that is not the run’s`,
    );
  }
  if (new Set(words.map(oneLine)).size > 1)
    problems.push('the controls give different words for the hold');
  if (words.length < controls.length) {
    problems.push(
      `${String(controls.length)} "Release for calls" control(s) are drawn and ${String(words.length)} line(s) of words say why they are shut`,
    );
  }
  return problems;
}

/* ---------------------------------------------------------- an ordinary parcel and a corridor parcel on its batch day (E6.3a: X80, X82) */

/** One order of the ready pool, as far as the batch comparison reads it. */
export interface PoolSeen {
  readonly order_id: string;
  readonly zone: { readonly name: string; readonly service_area?: string | null };
  readonly priority: { readonly level: number; readonly facts: readonly string[] };
  /** The card the pool tells: **the staff form, with the masked hint and no `recipient_phone`** (Batch 12, finding E); the member is here so that a pool that tells a number can be found. */
  readonly card: { readonly committed_date: string; readonly recipient_phone?: string };
}

/** One side of the comparison: the parcel's code, the day it is promised for, what the pool of that day said of it (nothing when it did not list it) and whether the pool of the other parcel's day lists it. */
export interface BatchSide {
  readonly code: string;
  readonly day: string;
  readonly own: PoolSeen | undefined;
  readonly inTheOthersPool: boolean;
}

/**
 * **An ordinary parcel and a corridor parcel promised for its batch day are told apart by the pool's own facts**: each is in the pool of **its own day** (and in the other's only where the two days are the same
 * day), with the day the pool says it is promised for; the corridor parcel carries the pool's fact of a batch day and ranks above the ordinary one, which carries none; and each is in the service area it was made
 * for. The pool is asked of the real API; nothing here is worked out from a price or from a setting.
 */
export function batchDistinctionProblems(sides: {
  readonly ordinary: BatchSide;
  readonly corridor: BatchSide;
}): string[] {
  const { ordinary, corridor } = sides;
  const problems: string[] = [];
  const same = ordinary.day === corridor.day;
  for (const [side, other] of [
    [ordinary, corridor],
    [corridor, ordinary],
  ] as const) {
    if (side.own === undefined) {
      problems.push(`${side.code} is not in the pool of ${describeDay(side.day)}`);
    } else if (side.own.card.committed_date !== side.day) {
      problems.push(
        `the pool of ${describeDay(side.day)} says ${side.code} is promised for ${describeDay(side.own.card.committed_date)}`,
      );
    }
    if (same) {
      if (!side.inTheOthersPool) {
        problems.push(
          `${side.code} is not in the pool of ${describeDay(side.day)}, which lists ${other.code}`,
        );
      }
    } else if (side.inTheOthersPool) {
      problems.push(
        `${side.code} is in the pool of ${describeDay(other.day)}, and it is promised for ${describeDay(side.day)}`,
      );
    }
  }
  if (ordinary.own !== undefined && corridor.own !== undefined) {
    if (!corridor.own.priority.facts.includes('batch_day')) {
      problems.push(`the pool does not tell ${corridor.code} a batch day`);
    }
    if (ordinary.own.priority.facts.includes('batch_day')) {
      problems.push(`the pool tells ${ordinary.code} a batch day, and it is no corridor parcel`);
    }
    if (corridor.own.priority.level >= ordinary.own.priority.level) {
      problems.push(
        `${corridor.code} is not ranked above ${ordinary.code} (level ${String(corridor.own.priority.level)} and level ${String(ordinary.own.priority.level)})`,
      );
    }
  }
  for (const side of [ordinary, corridor]) {
    if (side.own?.card.recipient_phone !== undefined) {
      problems.push(
        `the pool’s card of ${side.code} carries a number to dial: a staff read carries the masked hint and no number`,
      );
    }
  }
  for (const [side, area] of [
    [ordinary, 'ACCRA_TEMA'],
    [corridor, 'KASOA_CORRIDOR'],
  ] as const) {
    const found = side.own?.zone.service_area;
    if (side.own !== undefined && found !== area) {
      problems.push(
        `${side.code} is in the service area ${found ?? 'none'}, and it was made for ${area}`,
      );
    }
  }
  return problems;
}

/* --------------------------------------------------------------------------------------------- a parcel held at the hub (E6.3b: X29) */

/** One row of `listHeldParcels`, as far as the comparison reads it. */
export interface HeldSeen {
  readonly order_code: string;
  readonly category: string;
  readonly issue: string | null;
  readonly held_since: string | null;
  readonly age_days: number | null;
  readonly next_step: string;
}

/** **A parcel held by a call is listed, held for what the call said, with since when, its age and its next step** (X29: "both remain held and visible"). */
export function heldParcelProblems(
  item: HeldSeen | undefined,
  wanted: { readonly code: string; readonly category: string; readonly issue: string },
): string[] {
  if (item === undefined) return [`${wanted.code} is not among the held parcels`];
  const problems: string[] = [];
  if (item.category !== wanted.category) {
    problems.push(
      `${wanted.code} is held as ${item.category}, and the call held it as ${wanted.category}`,
    );
  }
  if (item.issue !== wanted.issue) {
    problems.push(
      `${wanted.code} is held for ${String(item.issue)}, and the call named ${wanted.issue}`,
    );
  }
  if (item.held_since === null) problems.push(`${wanted.code} says since when it is held: nothing`);
  if (item.age_days === null) problems.push(`${wanted.code} says its age: nothing`);
  if (item.next_step.trim() === '') problems.push(`${wanted.code} says no next step`);
  return problems;
}

/**
 * **How many stops of a staff read carry a number to dial**, wherever it is in the stop (its card, its original, its planning card): **none may** (Batch 12, finding E, stage E2: a staff read of a run's stops and of the pool
 * carries the masked hint, `recipient_phone_hint`, and no `recipient_phone`; the number is the authorised record's and the rider's own). A journey never reads a number from a staff list, and asserts that none is there.
 */
export function stopsCarryingANumber(stops: readonly unknown[]): number {
  return stops.filter((stop) => JSON.stringify(stop).includes('"recipient_phone"')).length;
}
