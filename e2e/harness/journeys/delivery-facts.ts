/**
 * What the delivery journeys of E6 (`delivery-smoke-journey.ts`, `delivery-normal-journey.ts`) know without a browser, a database or a stack: money as the screens write it and the texts say it, a number as
 * the order form takes it and as a text is sent to it, and the **comparisons** of what a run's answers say with what the journey made. Each comparison returns the differences it found, and an empty list is a
 * match: a journey asserts `toEqual([])`, and the unit test shows that a wrong amount, a missing or doubled expectation, a swapped landmark and a text that says too much are each found.
 *
 * Nothing here imports Playwright, so that it can be tested in the harness's own unit tests, which need neither a browser nor a database.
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
 * What a delivery-morning text must not say (AC-SLICE-002-48, -72): **the parcel and the recipient's own exact fee, and a call to expect; no number, no code to give, no link, no payment method.** The words
 * are drafts the owner has not approved, so this judges the rule and never the sentence. It returns what is wrong with the text (an empty list is a text that keeps the rule).
 */
export function morningTextProblems(
  text: string,
  parcel: { readonly code: string; readonly amountMinor: number },
): string[] {
  const problems: string[] = [];
  const amount = spokenOf(parcel.amountMinor);
  if (!text.includes(parcel.code)) problems.push('it does not name the parcel');
  if (!text.includes(amount)) problems.push(`it does not say the recipient's own fee, ${amount}`);
  if (/https?:|www\.|\.com\b|\.gh\b|\.app\b/i.test(text)) problems.push('it carries a link');
  if (/\b(otp|one[- ]time|passcode|verification code|pin)\b/i.test(text)) {
    problems.push('it carries or names a code to give');
  }
  if (/\b(momo|mobile money|visa|mastercard|cash|card|bank|transfer)\b/i.test(text)) {
    problems.push('it names a payment method');
  }
  // The parcel's code and the amount are the digits it is meant to hold; any other run of digits is a number.
  const rest = text.replaceAll(parcel.code, '').replaceAll(amount, '');
  if (/\+?\d[\d\s-]{5,}\d/.test(rest)) problems.push('it carries a number');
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

/**
 * The first day the hub works on or after a calendar day: the day itself from Monday to Saturday and the Monday after a Sunday (MSC-DEC-149). It is the day the real itemization promises an order whose custody was
 * dated the day before: **today on a working day, and the Monday on a Sunday**.
 */
export function firstServedDayOnOrAfter(day: string): string {
  const noon = noonOf(day);
  if (noon.getUTCDay() === 0) noon.setUTCDate(noon.getUTCDate() + 1);
  return noon.toISOString().slice(0, 10);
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
 * **What the committed days of the orders of one walk must be**: every order has one, it is the same for all of them, it is a day the hub works, and it has not passed. An empty list is a mistake of the journey.
 * What day it is, today or the next working day, is the calendar's and is judged beside this.
 */
export function committedDayProblems(days: readonly (string | null)[], today: string): string[] {
  if (days.length === 0) return ['no order was read'];
  const problems: string[] = [];
  if (days.some((day) => day === null)) problems.push('an order has no committed day');
  const known = [...new Set(days.filter((day): day is string => day !== null))];
  if (known.length > 1)
    problems.push(`the orders are promised for different days: ${known.join(', ')}`);
  for (const day of known) {
    if (firstServedDayOnOrAfter(day) !== day) {
      problems.push(`${day} is a Sunday, and the hub does not work it`);
    }
    if (day < today) problems.push(`${day} has passed, and today is ${today}`);
  }
  return problems;
}
