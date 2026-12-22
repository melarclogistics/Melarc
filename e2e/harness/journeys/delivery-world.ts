import { randomUUID } from 'node:crypto';

import { expect, test, type Page } from '@playwright/test';

import { addRiderFixture, addVendorFixture, arrange } from '../database.ts';
import { readTexts } from '../messages.ts';
import { signInAs } from './actions.ts';
import {
  answerWords,
  deferredLine,
  failureHeadline,
  hubDayDeferral,
  pathWords,
  poolWords,
  safeLine,
  walkFailureWords,
} from './delivery-diagnostics.ts';
import { ruleOf } from './delivery-exception-facts.ts';
import {
  approversTold,
  arrangedCustodyDay,
  canonicalRegistration,
  committedDayProblems,
  describeDay,
  e164Of,
  expectedPromise,
  firstServedDayOnOrAfter,
  minorOf,
  orderOfStops,
  pause,
  releaseHeldProblems,
  riderReadingProblems,
  shownIn,
  timelineLines,
  type CallItem,
  type CommitmentRead,
  type RiderReading,
  type RiderStage,
  type ServiceDay,
  type Shown,
} from './delivery-facts.ts';
import { hubRunsOn, hubToday, msUntilHubMidnight } from './hub-calendar.ts';
import { registerRider } from './manifest-journeys.ts';
import { clearBrowser, expectHeading, fromPage } from './pages.ts';
import type { HandsetAnswer } from './rider-handset.ts';
import type { JourneyContext } from './staff-journeys.ts';
import { makeOfficers } from './vendor-onboarding-journey.ts';
import { introduce, worldOf, type PersonState, type RiderState } from './world.ts';

/**
 * What the delivery journeys of E6 share (`delivery-smoke-journey.ts`: the D3 smoke check S1 to S8; `delivery-normal-journey.ts`: the normal path N1 to N9): **the prelude that stands them on journeys 1 and 2 alone**,
 * the day they are walked on, and the acts of the real screens and of the rider's handset that both tell.
 *
 * **What is real and what is not, in every journey that uses this module** (each journey says it again in its own header and in its annotations):
 * - the screens are the Ops Portal's, against the real API, the real database and the real delivery worker: the receiving and order screens make the orders, the pool and the builder make the draft, the run's page
 *   assigns the rider, releases the run and approves its load, the parcel's page sends the delivery text early and the order's page corrects a recipient;
 * - **the rider's half is the handset client** (`rider-handset.ts`), since the Rider app does not exist (`SLICE-016`): its check-in, its calls, its receipt of the approved load and its start are the real operations of the
 *   rider's own session, called as the handset would call them, and **no screen of a rider is walked**;
 * - **`dispatch.run.dispatch` is granted to no seeded bundle** (the owner's decision D-02-33), so the approval cannot be made by any real officer: the approval is made by **one fixture role, `Fixture dispatch approver (e2e)`**,
 *   arranged by the harness (`add-dispatch-approver-bundle`: the grants of Ops Staff and the dispatch key at the reach of the run-building key) and given to an officer through the real "Add a staff profile" screens. **That is
 *   fixture authority, labelled as such wherever it is used**, and a real Senior Ops session, which holds no such key, is shown refused on every act of the approval, the receipt and the recall, and offered no control for one;
 * - **the orders are made by the real intake screens from an arranged collection** (`add-collected-delivery`: a run its rider has finished collecting, whose custody is dated the hub's previous day at noon, so that the real
 *   itemization promises the orders the first served day after it, which is today: no operation can make an order promised for today any other way); the rider's hand-over of that run to the hub is the product's;
 * - the capture sink is the only provider: **no real provider is contacted**, and a text is read from the folder the worker writes.
 */

/** The role of the fixture officer who approves a load: a bundle the seed does not hold, arranged by `add-dispatch-approver-bundle`. */
export const FIXTURE_APPROVER_ROLE = 'Fixture dispatch approver (e2e)';

/** The zone the officer places an address in: the seed holds no zone alias, so no address is placed by the server and the real form offers the hub's zones (the real path of an address no zone matches). */
const DELIVERY_ZONE = 'Madina/Adenta';

/**
 * The rider of the delivery journeys: the second demonstration rider of the reference fixture (`rider-fixture.ts`), registered by the manifest journey in a whole-list run and by this prelude otherwise, with the
 * manifest journey's own PIN (the world keeps the PIN it was registered with), and the one motorcycle it takes: a rider holds one bike and a bike one rider, across days.
 */
const RIDER = {
  name: 'Demonstration Rider Two (fixture)',
  phone: '+99900000002',
  pin: '730915',
} as const;
const BIKE = 'GW-6202-26';

/** The other rider of the delivery journeys: the first demonstration rider of the reference fixture, whose handset a walk registers (or finds) to show that a rider that holds no run is told nothing of a parcel of another. */
const ANOTHER_RIDER = {
  name: 'Demonstration Rider One (fixture)',
  phone: '+99900000001',
  pin: '730916',
} as const;

/** The press of a save is ignored for a moment after a price appears (the form's own guard, `armedUntil`): a person presses after it, and so does the journey. */
const GUARD_WAIT_MS = 750;

/**
 * The time a delivery journey needs of the hub's day when it says nothing of its own, **the prelude and the walk together**: begun in the last minutes of the day it waits for the next one, as the manifest journeys
 * do. The hub's day ends at 23:59, after which an approval, a receipt and a start are refused (`delivery_operating_day_end`), so that a walk begun late would be refused for the clock and not for anything it shows.
 */
const A_DAY_FOR_A_DELIVERY_JOURNEY_MINUTES = 12;

/** What the prelude adds to that time when the journey has to make it (E6.0 makes it once, before the walks, and a walk run on its own makes it itself). */
const THE_PRELUDE_MINUTES = 2;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** A rider of the journeys whose officer has read its identifier. */
export type DeliveryRider = RiderState & { readonly id: string };

/** Who the delivery journeys are made of: two officers the prelude made, the vendor's account, and the rider. */
export interface DeliveryWorld {
  /** A Senior Ops of the Accra hub: it makes the orders, the draft, the rider's assignment and the release, and it is the real session shown refused. */
  readonly dana: PersonState;
  /** The fixture approver: Ops Staff's grants and the dispatch key, **fixture authority**. */
  readonly fay: PersonState;
  /** The demonstration vendor's account identifier: what the arranged collections are for. */
  readonly vendorIdentifier: string;
  readonly rider: DeliveryRider;
}

const DELIVERY_WORLDS = new Map<string, DeliveryWorld>();

/** A line of the evidence the journey claims, kept with its report: what is real, and what stands in for it. A journey never claims more than it annotates. */
export function evidence(description: string): void {
  test.info().annotations.push({ type: 'evidence', description });
}

/**
 * **A fact the journey found of the product and does not assert**, with the answer it was found in (no number and no secret): kept with the report and printed with the run, for the lead to rule on. A journey asserts what it
 * can prove and annotates what it only probed; a finding is never a pass.
 */
export function finding(description: string): void {
  test.info().annotations.push({ type: 'finding', description });
  process.stdout.write(`A finding of "${test.info().title.slice(0, 60)}...": ${description}\n`);
}

/** The words a journey gives its failure: the step it was at, so that the first run of a screen that is walked for the first time says where it stopped. */
export type Step = (label: string) => void;

/** A journey's own clock: it names the step it is at, and says at the end the seconds each step took (the slow one is the one to look at before a journey is cut in two). */
interface Steps {
  readonly step: Step;
  /** The step the journey is at. */
  readonly at: () => string;
  /** How long the walk has been at that step, and in all (what tells a timeout from a wrong answer). */
  readonly elapsed: () => { readonly stepMilliseconds: number; readonly walkMilliseconds: number };
  /** The seconds of each step, as the lines of a report. */
  readonly report: () => string;
}

function keepSteps(): Steps {
  const timeline: { label: string; milliseconds: number }[] = [];
  const began = performance.now();
  let open: { label: string; startedAt: number } | undefined;
  let at = 'before the first step';
  const close = (): void => {
    if (open === undefined) return;
    timeline.push({ label: open.label, milliseconds: performance.now() - open.startedAt });
    open = undefined;
  };
  return {
    step: (label) => {
      close();
      at = label;
      open = { label, startedAt: performance.now() };
    },
    at: () => at,
    elapsed: () => ({
      stepMilliseconds: open === undefined ? 0 : performance.now() - open.startedAt,
      walkMilliseconds: performance.now() - began,
    }),
    report: () => {
      close();
      return timelineLines(timeline).join('\n');
    },
  };
}

/** What a delivery journey needs of the hub's day. */
export interface HubDay {
  /**
   * The minutes of the hub's day from its first request to its last, with a margin: **a journey begun with fewer is deferred before it makes anything** (`hubDayDeferral`: skipped with its reason, never waited for).
   * A walk run without the journey that makes the prelude (E6.0) makes the world itself, and is given two minutes more.
   */
  readonly minutes: number;
  /** The second half of a walk goes on the day the first half began on, **so it never waits for another**: a new day is a new walk, and a first half that left it too little time is the first half's to ask for (`minutes`). */
  readonly continues?: boolean;
  /**
   * **The planning half of a walk, which stands on the orders' own day and not on today**: it runs on a day the hub does not work too (the real itemization promises an order the first working day after its custody, which
   * is the Monday on a Sunday), and never skips for the calendar. It is still deferred when the day has fewer than `minutes` left, so that a walk begun late is the next day's whole.
   */
  readonly anyDay?: boolean;
  /**
   * **A half that needs the orders' own day** (the release, the approval, the receipt and the start are refused on any other, and after the hub's day ends at 23:59): the day the half before it committed the
   * orders for, or nothing when none has run. It is skipped, with the words of `itCannotBeWalkedToday`, when that is not today or the hub does not work today.
   */
  readonly fromTheRelease?: () => string | undefined;
}

/**
 * **Why a half that needs the orders' own day is not walked today**, in the words of its skip: where the orders are promised and where today is, that **it has not run on the real stack** (no run of it had passed or
 * failed on 20 December 2026, the Sunday its journeys were first walked) and **when it is next walkable** (from the orders' day, or the next working day, at 00:00 hub time). A skip is never a pass.
 */
export function itCannotBeWalkedToday(today: string, committed: string | undefined): string {
  const next = committed ?? firstServedDayOnOrAfter(today);
  const where =
    committed === undefined
      ? `the hub does not run on ${describeDay(today)}, a Sunday (it works Monday to Saturday, MSC-DEC-149)`
      : `the orders are promised for ${describeDay(committed)} and today is ${describeDay(today)}`;
  return `This half of the walk stands on the orders' own day and has NOT run on the real stack: ${where}, and from the release on a run is walked only on its own day (it is released, approved, received and started that day, and the hub's day ends at 23:59). It is next walkable from ${describeDay(next)} 00:00 hub time (Africa/Accra, UTC+0). As of 20 December 2026 no run of it had passed or failed. It is skipped, never passed.`;
}

/**
 * **A journey that cannot be walked today is deferred, and the log says so**: the line names the journey by its identifier and the reason (`deferredLine`; the `list` reporter prints a skip without its reason), then the
 * journey is skipped before it has made anything. A deferral is informational and counted apart from a pass (a skipped test, never a passed one), it is decided from the calendar and the minutes of the hub's day and from
 * nothing a page, an answer or a refusal said, and the journey takes part again by itself on the next eligible day.
 */
function deferJourney(condition: boolean, reason: string | undefined): void {
  if (!condition) return;
  const why = reason ?? 'deferred for the hub’s day';
  process.stdout.write(`${deferredLine(test.info().title, why)}\n`);
  test.skip(true, why);
}

/**
 * The journey on the hub's day, with the step it was at, how long it had been there and the page it was on added to a failure, and with the seconds of each step printed when it ends (the recorders are off, as the
 * secret specs' are: **what a page said and what an answer held is never repeated**, `walkFailureWords`). It **skips, with its reason, on a Sunday**: the hub works Monday to Saturday, no order made today is promised
 * for a day it does not work, and a run starts only on its own day, so there is nothing to walk. And **it is deferred, before it makes anything, when the hub's day has not the minutes it needs** (`hubDayDeferral`):
 * it does not wait for midnight and it does not lengthen its own timeout to do so (Batch 12, the review's finding H; a wait that lengthens a timeout is a limit raised). Both are skips, never passes.
 * `needs.anyDay` is the planning half, which never skips for the calendar; `needs.fromTheRelease` is the half that needs the orders' own day.
 */
export async function onTheHubDay(
  journey: JourneyContext,
  walk: (day: string, step: Step) => Promise<void>,
  needs: HubDay = { minutes: A_DAY_FOR_A_DELIVERY_JOURNEY_MINUTES },
): Promise<void> {
  const today = hubToday();
  // The calendar first: a day the journey cannot be walked on is a skip whatever the time of it, **said in the log by the journey's identifier and its reason** (`deferJourney`).
  if (needs.fromTheRelease !== undefined) {
    const committed = needs.fromTheRelease();
    deferJourney(
      committed !== undefined && committed !== today,
      itCannotBeWalkedToday(today, committed),
    );
    deferJourney(!hubRunsOn(today), itCannotBeWalkedToday(today, undefined));
  } else if (needs.anyDay !== true) {
    deferJourney(
      !hubRunsOn(today),
      `The hub does not run on ${today}, a Sunday: it works Monday to Saturday (MSC-DEC-149), an order made today is promised for the first served day after it, and a run starts only on its own day, so this journey has nothing to walk today. It is not passed; it runs on every other day.`,
    );
  }
  if (needs.continues === true) {
    // A walk goes on only on the day it began on, and the first half asked for the time of both: finding less here is the first half's mistake, told as it is.
    expect(
      msUntilHubMidnight(),
      `the second half of a walk needs ${String(needs.minutes)} minutes of the hub's day, and the first half left fewer`,
    ).toBeGreaterThan(needs.minutes * 60 * 1000);
  } else {
    // The time next, before anything is arranged or asked: a day without the minutes the walk needs defers it (a skip with the minutes needed, the minutes left and the next eligible day). It never waits, and no timeout is touched.
    const minutes =
      needs.minutes + (DELIVERY_WORLDS.has(journey.stack.database.name) ? 0 : THE_PRELUDE_MINUTES);
    const deferral = hubDayDeferral(new Date(), {
      minutes,
      needsAServedDay: needs.anyDay !== true,
    });
    deferJourney(deferral !== undefined, deferral);
  }
  const steps = keepSteps();
  try {
    await walk(today, steps.step);
  } catch (error) {
    // What is told is where the walk was, for how long and on which page, and the headline of the failure: never what the page said or an answer held (the error itself stays as the cause).
    const { stepMilliseconds, walkMilliseconds } = steps.elapsed();
    throw new Error(
      walkFailureWords({
        headline: failureHeadline(error),
        step: steps.at(),
        stepMilliseconds,
        walkMilliseconds,
        page: pathWords(journey.page.url()),
      }),
      { cause: error },
    );
  } finally {
    process.stdout.write(
      `The time of the steps of "${test.info().title.slice(0, 60)}...":\n${steps.report()}\n`,
    );
  }
}

/**
 * The rider challenge limit counts a rolling minute: the minute the earlier journeys used has passed by now unless they ran very fast, and when its admissions have been cleaned away there is nothing to age. Only
 * that case is let go by; any other failure is the journey's.
 */
export async function lapseTheRiderChallengeWindow(database: string): Promise<void> {
  try {
    await arrange(database, 'lapse-rider-challenge-window');
  } catch (error) {
    if (!(error instanceof Error) || !error.message.includes('changed no row')) throw error;
  }
}

/**
 * **The prelude of every delivery journey: journeys 1 and 2 (the two administrators) and nothing else.** It reuses what a whole-list run left (the demonstration vendor and the riders of the world) and makes what is
 * absent: a Senior Ops at the Accra hub and the fixture approver, made by the two administrators through the real screens (`makeOfficers`), the demonstration vendor and the demonstration riders (the reference fixture),
 * the vendor's account identifier (read from the screen as the other journeys read it) and the rider's handset (the real QR flow). It is made once for a run's database, whichever journey asks first; the state of
 * the world (not the database) says what was made.
 */
export async function ensureDeliveryWorld(journey: JourneyContext): Promise<DeliveryWorld> {
  const { page, context, stack } = journey;
  const database = stack.database.name;
  const known = DELIVERY_WORLDS.get(database);
  if (known !== undefined) return known;
  const world = worldOf(stack);

  // The fixture role exists before the profile that holds it is made: the screen of a new profile offers the roles that exist.
  expect(
    await arrange(database, 'add-dispatch-approver-bundle'),
    'the fixture approver role has grants',
  ).toBeGreaterThan(0);
  const dana = introduce(world, 'dana.dispatch', 'Dana Dispatch');
  const fay = introduce(world, 'fay.approver', 'Fay Approver');
  await makeOfficers(journey, world, [
    { person: dana, role: 'Senior Ops' },
    { person: fay, role: FIXTURE_APPROVER_ROLE },
  ]);

  // The demonstration vendor and riders are made by the reference fixture once, and a whole-list run has made them already (the world says so).
  if (world.vendor === undefined) await addVendorFixture(database);
  if (world.riders.size === 0) await addRiderFixture(database);

  await signInAs(page, dana);
  const vendorIdentifier = world.vendor?.identifier ?? (await readVendorIdentifier(page));
  let rider = world.riders.get('two');
  if (rider === undefined) {
    rider = await registerRider(page, stack.apiOrigin, {
      name: RIDER.name,
      phone: RIDER.phone,
      pin: RIDER.pin,
    });
    world.riders.set('two', rider);
  }
  await clearBrowser(context);
  const riderId = rider.id;
  if (riderId === undefined)
    throw new Error('The rider of the delivery journeys has no identifier.');
  const made: DeliveryWorld = {
    dana,
    fay,
    vendorIdentifier,
    rider: { ...rider, id: riderId },
  };
  DELIVERY_WORLDS.set(database, made);
  return made;
}

/** The identifier of the one vendor account the demonstration fixture made, read from the list of vendor accounts as an officer reads it. */
async function readVendorIdentifier(page: Page): Promise<string> {
  await page.goto('/admin/vendors');
  await expectHeading(page, 'Vendors');
  const accountLink = page.getByRole('table', { name: 'Vendor accounts' }).getByRole('link');
  await expect(accountLink).toHaveCount(1);
  const identifier = (await accountLink.innerText()).trim();
  // A boolean, so that a failure never repeats what the link said.
  expect(
    /^[2-9A-HJKMNP-Z]{8}$/.test(identifier),
    'the vendor account’s link says its identifier',
  ).toBe(true);
  return identifier;
}

/** The permission keys a staff session holds, as the session read gives them (`GET /auth/session`: the keys, and no bundle). */
async function keysOfTheSession(page: Page): Promise<readonly string[]> {
  const session = await fromPage(page, 'GET', '/api/v1/auth/session');
  expect(session.status, 'the session read answers').toBe(200);
  const keys = (session.body as { permissions?: unknown }).permissions;
  expect(Array.isArray(keys), 'the session says what it holds').toBe(true);
  return (keys as readonly string[] | undefined) ?? [];
}

/**
 * **E6.0: the prelude of the delivery journeys, as a journey of its own** (SLICE-002 task E6). A journey has five minutes and the prelude takes the first of them, so it is walked once, here, before the walks
 * (`delivery-smoke-journey.ts`, `delivery-normal-journey.ts`), which find the world made and go straight to their orders: **journeys 1 and 2 (the two administrators) and this one are all a walk stands on.**
 *
 * It makes the two officers through the real screens, as the walks use them: the administrators add a **Senior Ops** and the **fixture approver** at the Accra hub (the role is offered by the real "Add a staff profile"
 * screen once the harness has arranged it: `add-dispatch-approver-bundle`), approve them, and each sets a password (and an authenticator, where the role asks for one) from the link the worker captured. It adds the
 * demonstration vendor and riders where a whole-list run has not (the reference fixture), reads the vendor's identifier from the vendors' list as an officer does, and **registers the rider's handset by the real QR flow**
 * (the Rider app does not exist, so the handset is the harness's client; no rider screen is walked). Then each officer signs in and **the session says what it holds**, as the product's own session read gives it:
 * the Senior Ops builds and assigns runs and holds neither the dispatch key nor the rider's key of execution, and the fixture approver holds the dispatch key and not the rider's, so that the three acts of the walks
 * belong to three different holders (`AC-SLICE-002-16`: the approval is Ops's with its key, the receipt and the start the rider's alone).
 *
 * **What is real and what stands in** (annotated): the screens and the API are the real ones; the handset is a client; the approver's role is **fixture authority** (`dispatch.run.dispatch` is granted to no seeded
 * bundle, the owner's decision D-02-33) and arranged by the harness; the setup links are read from the capture provider. It needs no day of the hub's calendar: it runs on a Sunday too, which is why the walks that
 * skip on a Sunday still find their world made. **The HTTPS evidence of the three engines is owed to the hosted run**: the journey is in the one list and runs there too.
 */
export async function deliveryPrelude(journey: JourneyContext): Promise<void> {
  const { page, context } = journey;
  evidence(
    'real API and real screens: the two administrators add, approve and set up a Senior Ops and a fixture approver through the Ops Portal, an officer reads the vendors, and each officer signs in; all against the real API, database and worker',
  );
  evidence(
    'handset API (no rider app exists): the demonstration rider’s handset is registered from the QR the Ops screen draws, as the real enrolment flow does; no rider screen is walked',
  );
  evidence(
    'capture provider (no real provider): the setup link of each officer is read from the capture sink the real worker writes',
  );
  evidence(
    'fixture authority: "Fixture dispatch approver (e2e)" is a role the harness arranged because dispatch.run.dispatch is granted to no seeded bundle; its officer is made through the real screens',
  );
  evidence(
    'arranged data (closed list): add-dispatch-approver-bundle; the demonstration vendor and riders are the reference fixture',
  );
  const steps = keepSteps();
  try {
    steps.step(
      'the prelude: the Senior Ops, the fixture approver, the vendor and the rider, on journeys 1 and 2 alone',
    );
    const world = await ensureDeliveryWorld(journey);

    steps.step('what a Senior Ops session holds, read from the session itself');
    await signInAs(page, world.dana);
    const senior = await keysOfTheSession(page);
    expect(senior, 'a Senior Ops builds and assigns delivery runs').toEqual(
      expect.arrayContaining(['dispatch.run.create', 'dispatch.run.assign']),
    );
    expect(senior, 'and holds neither the dispatch key nor the rider’s').not.toContain(
      'dispatch.run.dispatch',
    );
    expect(senior).not.toContain('dispatch.run.execute');
    await clearBrowser(context);

    steps.step('what the fixture approver’s session holds (fixture authority)');
    await signInAs(page, world.fay);
    const approver = await keysOfTheSession(page);
    expect(
      approver,
      'the fixture approver holds the dispatch key, over what Ops Staff holds',
    ).toEqual(expect.arrayContaining(['dispatch.run.create', 'dispatch.run.dispatch']));
    expect(approver, 'and not the rider’s key of execution').not.toContain('dispatch.run.execute');
    await clearBrowser(context);
  } finally {
    process.stdout.write(
      `The time of the steps of "${test.info().title.slice(0, 60)}...":\n${steps.report()}\n`,
    );
  }
}

/* ------------------------------------------------------------------------------------------ what a staff session reads */

/** An answer of the API read from the page, with the version it carried. */
export interface Read<T> {
  readonly body: T;
  readonly etag: string;
}

/** A GET as a staff session of the page makes it: the answer must be a 200. */
export async function readAs<T>(page: Page, path: string): Promise<Read<T>> {
  const answer = await fromPage(page, 'GET', path);
  expect(answer.status, `GET ${path} answered ${String(answer.status)}`).toBe(200);
  return { body: answer.body as T, etag: answer.etag ?? '' };
}

export interface StopFull {
  readonly id: string;
  readonly order_id: string;
  readonly sequence: number;
  readonly state: string;
  readonly refined_location_note?: string | null;
  readonly confirmation_state?: string | null;
  readonly planning?: { readonly recipient_phone?: string } | null;
  readonly card?: {
    readonly order_code: string;
    /** **The rider's read alone** carries the number to dial: a staff read carries the masked hint and no number (Batch 12, finding E), so a journey never reads one from a staff list. */
    readonly recipient_phone?: string;
    readonly recipient_phone_hint?: string;
    readonly payer: string;
    readonly amount_due_minor: number;
    readonly committed_date: string;
    readonly destination?: { readonly address?: string } | null;
  } | null;
}

export interface ApprovalRead {
  readonly id: string;
  readonly state: string;
  readonly ended_cause: string | null;
  readonly expired: boolean;
  readonly parcels: readonly {
    readonly order_id: string;
    readonly clearance: string;
    readonly amount_due_minor: number;
  }[];
}

export interface ReceiptRead {
  readonly id: string;
  readonly approval_id: string;
  readonly state: string;
  readonly method: string;
  readonly recorded_by_type: string;
  readonly recorded_by: string | null;
  readonly parcel_count: number;
  readonly expectations?: readonly {
    readonly order_id: string;
    readonly expected_minor: number;
    readonly conditional: boolean;
    readonly state: string;
  }[];
}

export interface BlockerRead {
  readonly code: string;
  readonly rule: string;
  readonly stop_id: string | null;
  readonly order_id: string | null;
  readonly next_action?: string;
}

/** A delivery run as the API gives it, as far as the journeys read it. */
export interface RunRead {
  readonly id: string;
  readonly code: string;
  readonly state: string;
  readonly service_date: string;
  readonly assigned_rider_id: string | null;
  readonly released_for_confirmation_at: string | null;
  readonly dispatched_at: string | null;
  readonly started_at: string | null;
  readonly parcel_count?: number;
  readonly possible_collection_minor?: number;
  readonly amount_due_total_minor?: number;
  readonly review_token?: string | null;
  readonly blockers?: readonly BlockerRead[] | null;
  readonly stops: readonly StopFull[];
  readonly approval?: ApprovalRead | null;
  readonly approval_history?: readonly ApprovalRead[];
  readonly approved_load?: {
    readonly approval_id: string;
    readonly parcel_count: number;
    readonly review_token: string;
  } | null;
  readonly receipt?: ReceiptRead | null;
}

export interface OrderRead {
  readonly id: string;
  readonly code: string;
  readonly fulfilment_state: string;
  readonly commercial_state: string | null;
  readonly derived_delivery_date: string | null;
  readonly payer_allocation: { readonly sender_minor: number; readonly recipient_minor: number };
}

export const runOf = (page: Page, id: string): Promise<Read<RunRead>> =>
  readAs<RunRead>(page, `/api/v1/delivery-runs/${id}`);

export const orderOf = async (page: Page, id: string): Promise<OrderRead> =>
  (await readAs<OrderRead>(page, `/api/v1/orders/${id}`)).body;

/** The fulfilment states of some orders, as the order's own read gives them, keyed by order. */
export async function orderStates(
  page: Page,
  orderIds: readonly string[],
): Promise<Record<string, string>> {
  const states: Record<string, string> = {};
  for (const id of orderIds) states[id] = (await orderOf(page, id)).fulfilment_state;
  return states;
}

/* -------------------------------------------------------------------------------------------------- the rider's handset */

/** The rider signs in, as its handset does: the challenge window is let pass first, and the token is the credential of every call after it. A journey signs in once. */
export async function riderSignsIn(database: string, rider: RiderState): Promise<string> {
  await lapseTheRiderChallengeWindow(database);
  const signedIn = await rider.handset.signIn(rider.phone, rider.pin);
  expect(signedIn.status, 'the rider signs in with its own handset').toBe(200);
  const token = signedIn.token ?? '';
  expect(token, 'the sign-in gave the rider its token').not.toBe('');
  return token;
}

/** What a rider's handset reads and does, as a bearer: a path and, where the act asks for them, a body and its headers. */
export function asRider(rider: RiderState, token: string) {
  return {
    get: (path: string): Promise<HandsetAnswer> => rider.handset.call('GET', path, token),
    post: (
      path: string,
      options: { body?: unknown; headers?: Record<string, string> } = {},
    ): Promise<HandsetAnswer> => rider.handset.call('POST', path, token, options),
    put: (
      path: string,
      options: { body?: unknown; headers?: Record<string, string> } = {},
    ): Promise<HandsetAnswer> => rider.handset.call('PUT', path, token, options),
  };
}

/** The verdict the API gives a check-in (`RiderReadiness`). */
interface Verdict {
  readonly rider_id: string;
  readonly status: string | null;
  readonly ready: boolean;
  readonly failures: readonly string[];
  readonly recorded_by_actor_type: string | null;
  readonly motorcycle: {
    readonly registration: string;
    readonly serviceable: boolean | null;
    readonly blocked: boolean;
  } | null;
}

/**
 * **The rider checks itself in for the day with the motorcycle it takes** (`recordRiderReadiness`, the rider's own session: a rider checks in for itself): a named bike that passed today's check. The answer is the
 * verdict, and it is told who recorded it.
 */
export async function riderChecksIn(
  rider: DeliveryRider,
  token: string,
  day: string,
): Promise<Verdict> {
  const answer = await asRider(rider, token).put(`/api/v1/riders/${rider.id}/readiness`, {
    body: {
      service_date: day,
      status: 'CHECKED_IN',
      motorcycle_registration: BIKE,
      motorcycle_serviceable: true,
    },
    headers: { 'idempotency-key': randomUUID() },
  });
  expect(
    answer.status,
    `the rider's check-in answered ${answerWords(answer.status, answer.body)}`,
  ).toBe(200);
  const verdict = answer.body as unknown as Verdict;
  expect(verdict.rider_id, 'the check-in is the rider’s own').toBe(rider.id);
  expect(verdict.status).toBe('CHECKED_IN');
  expect(verdict.recorded_by_actor_type, 'the rider recorded its own check-in').toBe('RIDER');
  expect(
    verdict.motorcycle?.registration,
    'the API keeps the registration in its canonical form',
  ).toBe(canonicalRegistration(BIKE));
  expect(verdict.failures, 'nothing keeps the rider from its day').toEqual([]);
  expect(verdict.ready).toBe(true);
  return verdict;
}

/** What the rider's hand-over opened at the hub: the run it handed over, and the one intake its one stop opened. */
export interface HandedOver {
  readonly manifestId: string;
  readonly intake: { readonly id: string; readonly code: string };
}

/**
 * **The rider hands the run it collected to the hub through the real route** (`submitHubHandover`, as the custody holder): one row for the one stop, with the number of parcels counted. The run is the one the
 * arrangement left in progress (a rider holds no other).
 */
export async function riderHandsOver(
  rider: DeliveryRider,
  token: string,
  parcels: number,
): Promise<HandedOver> {
  const as = asRider(rider, token);
  const list = await as.get('/api/v1/pickup-manifests?state=IN_PROGRESS');
  expect(list.status, 'the rider lists its runs in progress').toBe(200);
  const runs = list.body.items as { id: string; code: string }[];
  expect(
    runs.map((run) => run.code),
    'the rider holds the one run the arrangement left in progress',
  ).toHaveLength(1);
  const manifestId = runs[0]?.id ?? '';
  const read = await as.get(`/api/v1/pickup-manifests/${manifestId}`);
  expect(read.status).toBe(200);
  const stops = read.body.stops as { sequence: number; pickup_request_id: string }[];
  expect(stops, 'the arranged run has one stop').toHaveLength(1);
  const handed = await as.post(`/api/v1/pickup-manifests/${manifestId}/hub-handover`, {
    body: {
      rows: stops.map((stop) => ({
        pickup_request_id: stop.pickup_request_id,
        declared_count: parcels,
      })),
      captured_at: new Date(Date.now() - 60_000).toISOString(),
    },
    headers: { 'if-match': read.etag ?? '', 'idempotency-key': randomUUID() },
  });
  expect(handed.status, `the hand-over answered ${answerWords(handed.status, handed.body)}`).toBe(
    201,
  );
  const intakes = handed.body as unknown as { id: string; code: string }[];
  expect(intakes, 'the one stop opened one intake').toHaveLength(1);
  const [intake] = intakes;
  if (intake === undefined) throw new Error('the hand-over opened an intake');
  expect(intake.id).toMatch(UUID);
  return { manifestId, intake };
}

/* ----------------------------------------------------------------------------------------- the real intake screens */

/** What the officer knows of a parcel in front of them, and what its call will capture: every word of it is the journey's own data. */
export interface ParcelSpec {
  readonly name: string;
  /** As the order form takes it: ten digits with the trunk 0. */
  readonly phone: string;
  readonly address: string;
  readonly size: 'Small' | 'Medium';
  /** The landmark the rider's call captures for this parcel: no number in it, and no other parcel's. */
  readonly landmark: string;
  /** The zone the officer places the address in, by the name the form offers it under; the hub's own delivery zone when none is given (`DELIVERY_ZONE`). */
  readonly zone?: string;
}

/** A parcel an order was made for, with what the screen said of its price. */
export interface MadeParcel extends ParcelSpec {
  readonly orderId: string;
  readonly code: string;
  /** What the Save button said the order costs, in pesewas: the recipient owes it all (the sender's share is nothing). */
  readonly priceMinor: number;
  /** The destination of the recipient's texts. */
  readonly e164: string;
}

/**
 * **The vendor's parcels are checked in against their door photos ("All N here"), and an order is made for each on the real form**, at the price the save says (it is pressed after the moment in which a press is ignored),
 * the address placed by the officer's choice of the zone. The order of each is then read from the intake's own list, so that the journey names the order and not the screen's words. The officer is signed in.
 */
export async function checkInAndOrder(
  page: Page,
  handedOver: HandedOver,
  specs: readonly ParcelSpec[],
): Promise<MadeParcel[]> {
  await page.goto(`/receiving/${handedOver.manifestId}`);
  const all = page.getByRole('button', { name: `All ${String(specs.length)} here` });
  await expect(all).toBeVisible();
  await all.click();
  await page
    .getByRole('alertdialog')
    .getByRole('button', { name: `Yes, all ${String(specs.length)} are here` })
    .click();
  await expect(page.getByRole('link', { name: 'Make orders' }).first()).toBeVisible();

  await page.goto(`/intakes/${handedOver.intake.id}/orders`);
  await page.getByRole('link', { name: 'Make the next order' }).first().click();
  const saved: { code: string; price: string }[] = [];
  for (const [at, spec] of specs.entries()) {
    await expectHeading(page, /^Make an order for parcel \d+$/);
    saved.push(await makeTheOrder(page, spec));
    if (at < specs.length - 1) {
      // The saved screen reads what the vendor has left after the save, and the link to the next order moves down a line when that arrives: a click before it lands where the link was (Firefox lost it, run 51088724164).
      // The count is waited for as what it is, the screen's own word, and then the link is pressed.
      await expect(page.getByText(/^\d+ parcels? needs? an order\.$/)).toBeVisible();
      await page.getByRole('link', { name: 'Make the next order' }).click();
    }
  }

  const list = await readAs<{
    items: { order: { id: string; code: string; recipient_name: string | null } | null }[];
  }>(page, `/api/v1/hub-intakes/${handedOver.intake.id}/orders`);
  return specs.map((spec, at) => {
    const order = list.body.items
      .map((item) => item.order)
      .find((candidate) => candidate?.recipient_name === spec.name);
    const made = saved[at];
    if (order === undefined || order === null || made === undefined) {
      throw new Error(`The order of parcel ${String(at + 1)} is not in the intake's list.`);
    }
    expect(order.code, `the order the screen said it saved for parcel ${String(at + 1)}`).toBe(
      made.code,
    );
    return {
      ...spec,
      orderId: order.id,
      code: order.code,
      priceMinor: minorOf(made.price),
      e164: e164Of(spec.phone),
    };
  });
}

/** One order made in one step on the real form: the price comes beside the form by itself, and the save says it. */
async function makeTheOrder(
  page: Page,
  spec: ParcelSpec,
): Promise<{ price: string; code: string }> {
  await page.getByLabel('Recipient’s name').fill(spec.name);
  await page.getByLabel('Recipient’s phone').fill(spec.phone);
  await page.getByLabel('Delivery address').fill(spec.address);
  await page.getByRole('radio', { name: spec.size }).check();
  const group = page.getByRole('group', { name: /Which zone is it\?/ });
  await expect(group).toBeVisible();
  await group.getByRole('radio', { name: spec.zone ?? DELIVERY_ZONE }).check();
  await page.getByLabel(/Why this zone/).fill('The sender said it is in Adenta');
  const save = page.getByRole('button', { name: /^Save the order at / });
  await expect(save).toBeVisible();
  const price = /GH₵[\d,]+\.\d{2}/.exec((await save.textContent()) ?? '')?.[0] ?? '';
  expect(price, 'the save says the price').not.toBe('');
  await page.waitForTimeout(GUARD_WAIT_MS);
  // The save is waited for as the request it is: its answer says what became of it, which a text on a page that has not changed yet cannot.
  const answered = page.waitForResponse(
    (response) =>
      response.request().method() === 'POST' &&
      /\/api\/v1\/hub-intakes\/[0-9a-f-]{36}\/orders$/.test(new URL(response.url()).pathname),
    { timeout: 20_000 },
  );
  const sentAt = Date.now();
  await save.click();
  const response = await answered;
  const body = (await response.json().catch(() => ({}))) as {
    code?: string;
    details?: { rule?: string };
  };
  expect(
    response.status(),
    `the save of the order answered ${answerWords(response.status(), body)} after ${String(Date.now() - sentAt)} ms`,
  ).toBe(201);
  const saved = page.getByText(/^Order ACC-OR-[A-Z0-9]+ is saved\.$/);
  await expect(saved).toBeVisible();
  const code = /ACC-OR-[A-Z0-9]+/.exec((await saved.textContent()) ?? '')?.[0] ?? '';
  return { price, code };
}

/** The vendor is closed: every parcel received has its order, which the screen says before it is closed. */
export async function closeTheVendor(page: Page, intakeId: string): Promise<void> {
  await page.goto(`/intakes/${intakeId}/close`);
  await expect(
    page.getByText('Every parcel received has an order. You can close this vendor.'),
  ).toBeVisible();
  await page.getByRole('button', { name: 'Close this vendor' }).click();
  await page.getByRole('alertdialog').getByRole('button', { name: 'Yes, close it' }).click();
  await expect(page.getByText('The vendor is closed.')).toBeVisible();
}

/* ---------------------------------------------------------------------------------- the real planning and run screens */

/**
 * **The service date of the pool and of the builder is chosen as an officer chooses it**: the field starts on today, and a walk that plans for another day (the orders are promised for the Monday on a Sunday)
 * clears it and types the day, `DDMMYYYY`, which the field turns into `DD/MM/YYYY`. A walk for today leaves it as it is.
 */
export async function chooseTheServiceDate(page: Page, day: string): Promise<void> {
  if (day === hubToday()) return;
  const [year = '', month = '', date = ''] = day.split('-');
  const field = serviceDateField(page);
  await field.click();
  await field.press('ControlOrMeta+A');
  await page.keyboard.press('Backspace');
  await page.keyboard.type(`${date}${month}${year}`);
  await expect(field, 'the date field shows the day that was typed').toHaveValue(
    `${date}/${month}/${year}`,
  );
}

/** The text field of the page's "Service date", the one the pool and the builder draw. */
function serviceDateField(page: Page) {
  return page
    .getByRole('group', { name: /Service date/ })
    .getByRole('textbox')
    .or(page.getByRole('textbox', { name: /Service date/ }))
    .first();
}

/** A day as the date field shows it: `DD/MM/YYYY`. */
const shownDay = (day: string): string => day.split('-').toReversed().join('/');

/**
 * **The pool, the choice and the save**: the officer reads the pool of the day, chooses the visits **in the order given** (each box chooses a whole visit), follows *Review and save this run* to the builder (the choice
 * is held in the application's memory, so the way is the link and never a reload), and saves the draft. It is a draft with no rider. Returns the run the page lands on. **The day is the orders' own**: the pool opens on
 * today and the day is chosen there, and **the link to the builder names the day and the hub it was read for** (`?date=` and `&hub=`, Batch 12, finding F), so that the builder opens on that day and the officer chooses
 * it nowhere again: the journey asserts the address and the builder's first render.
 */
export async function saveDraftRun(
  page: Page,
  chosenInOrder: readonly MadeParcel[],
  day: string = hubToday(),
): Promise<{ id: string; code: string }> {
  await page.goto('/ready-pool');
  await expectHeading(page, 'Ready pool');
  await chooseTheServiceDate(page, day);
  for (const parcel of chosenInOrder) {
    // The box of a visit is found by the row that holds the parcel's own code, or by the name the box carries.
    const box = page
      .getByRole('row')
      .filter({ hasText: parcel.code })
      .getByRole('checkbox')
      .or(page.getByRole('checkbox', { name: new RegExp(escapeForRegExp(parcel.name)) }));
    try {
      await expect(box.first()).toBeVisible();
    } catch (error) {
      // What the real API gave the pool, beside what the screen made of it: the point of walking the screens against the real API.
      const pool = await fromPage(
        page,
        'GET',
        `/api/v1/ready-pool?service_date=${day}&page_size=100`,
      );
      // The parcel by its code, the day, the status and the states it carries: never the pool's parcels, nor a recipient (`poolWords`).
      throw new Error(poolWords(day, parcel, pool), { cause: error });
    }
    await box.first().check();
  }
  await page.getByRole('link', { name: 'Review and save this run' }).click();
  await expectHeading(page, 'Build a delivery run');
  // The way on from the pool names the day and the hub it was read for, and the builder's first render shows that day: no day is chosen again.
  const carried = new URL(page.url()).searchParams;
  expect(carried.get('date'), 'the link from the pool names the day the pool was read for').toBe(
    day,
  );
  expect(UUID.test(carried.get('hub') ?? ''), 'and the hub').toBe(true);
  await expect(
    serviceDateField(page),
    'the builder opens on the day the pool showed, with no day chosen again',
  ).toHaveValue(shownDay(day));
  const save = page.getByRole('button', { name: 'Save as a draft run' });
  await expect(save).toBeEnabled();
  await save.click();
  await expect(page).toHaveURL(/\/delivery-runs\/[0-9a-f-]{36}$/);
  const id = new URL(page.url()).pathname.split('/').at(-1) ?? '';
  expect(id).toMatch(UUID);
  // The page draws its code as its heading once it has read the run: "Delivery run" and "Loading the delivery run…" come first, so the heading is waited for and not read at once.
  const heading = page.getByRole('heading', { level: 1 });
  await expect(heading).toHaveText(/^ACC-DR-/);
  const code = (await heading.textContent()) ?? '';
  return { id, code };
}

/** A name as text for a regular expression. */
export function escapeForRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** Gives the draft its rider through the picker: its own dialog, over its own command. Nothing is sent to anyone. */
export async function assignTheRider(page: Page, riderName: string): Promise<void> {
  // The run's page offers the act as its primary and, beside a blocker that names it, again: the first is the primary.
  await page.getByRole('button', { name: 'Assign a rider' }).first().click();
  const dialog = page.getByRole('alertdialog', { name: 'Assign this rider?' });
  await dialog.getByRole('button', { name: `Choose: ${riderName}` }).click();
  await dialog.getByRole('button', { name: 'Assign the rider' }).click();
  await expect(page.getByText('The rider is assigned. Nothing was sent to anyone.')).toBeVisible();
}

/** Releases the run for calls: its own dialog. **No customer is messaged**, which the page says and the journey checks in the sink. */
export async function releaseTheRun(page: Page): Promise<void> {
  const release = page.getByRole('button', { name: 'Release for calls' }).first();
  await expect(release).toBeEnabled();
  await release.click();
  await page
    .getByRole('alertdialog', { name: 'Release this run for calls?' })
    .getByRole('button', { name: 'Release for calls' })
    .click();
  await expect(
    page.getByText(
      'The run is released: the rider can now call these recipients. No customer was messaged.',
    ),
  ).toBeVisible();
}

/** Opens the run's page and waits for its code to be its heading. */
export async function openTheRun(page: Page, run: { id: string; code: string }): Promise<void> {
  await page.goto(`/delivery-runs/${run.id}`);
  await expectHeading(page, run.code);
}

/**
 * **The fixture approver approves the exact load on the real page** (`approveDeliveryRunLoad`: the version of the read and the digest of the facts it was shown): the act is its own dialog, and the page says
 * the load is approved and that the hub keeps the parcels until the rider acknowledges them. It moves no order and sends nothing. **Fixture authority**: no seeded bundle holds the key.
 */
export async function approveTheLoad(page: Page): Promise<void> {
  const approve = page.getByRole('button', { name: 'Approve the load' });
  await expect(approve).toBeEnabled();
  await approve.click();
  await page.getByRole('alertdialog').getByRole('button', { name: 'Approve the load' }).click();
  await expect(
    page.getByText(
      'The load is approved. The hub keeps the parcels until the rider acknowledges them.',
      { exact: true },
    ),
  ).toBeVisible();
}

/** The acts of the approval, the receipt and the recall that a session without the dispatch key is offered none of (the buttons of the page: a refusal is the API's, shown beside). */
export const ACTS_OF_THE_LOAD = [
  'Approve the load',
  'Withdraw the approval',
  'Record the receipt for the rider',
  'Open the recall',
] as const;

/**
 * **The page offers no act of the load**: none of the four, and no start (only the rider starts a run, on its own device). A page that has not drawn its panels offers nothing either, so the panel the load is
 * judged in is waited for first: the approval's before an approval stands, the receipt's and the recall's once the rider has received the load.
 */
export async function expectNoActsOfTheLoad(
  page: Page,
  panels: readonly ('Approval of the load' | 'Receipt of the load' | 'Recall of the load')[],
): Promise<void> {
  for (const panel of panels) {
    await expect(
      page.getByRole('heading', { name: panel }),
      `the page drew its ${panel}`,
    ).toBeVisible();
  }
  for (const name of ACTS_OF_THE_LOAD) {
    await expect(page.getByRole('button', { name }), `no "${name}" is offered`).toHaveCount(0);
  }
  await expectNoStartControl(page);
}

/** There is no start anywhere on the run's page, as a button or as a link: the run is started by its rider and by nobody else. */
export async function expectNoStartControl(page: Page): Promise<void> {
  await expect(page.getByRole('main').getByRole('button', { name: /start/i })).toHaveCount(0);
  await expect(page.getByRole('main').getByRole('link', { name: /start/i })).toHaveCount(0);
}

/**
 * **The real session without the dispatch key is refused on the three acts of the load** (`approveDeliveryRunLoad`, `recordDeliveryRunLoadReceipt`, `recallDeliveryRunLoad`), each answered `403`
 * `PERMISSION_DENIED`, and the run is as it was read (its version has not moved): a refusal changes nothing. The requests are made as the page's own code makes them, with the version and the digest it read.
 */
export async function expectRefusedTheActsOfTheLoad(page: Page, runId: string): Promise<void> {
  const before = await runOf(page, runId);
  const run = before.body;
  const approvalId = run.approval?.id ?? run.approved_load?.approval_id ?? randomUUID();
  const asks: {
    readonly act: string;
    readonly path: string;
    readonly body: unknown;
    readonly headers: Record<string, string>;
  }[] = [
    {
      act: 'approve-load',
      path: `/api/v1/delivery-runs/${runId}/approve-load`,
      body: { review_token: run.review_token ?? 'no-token', replaces: null },
      headers: { 'if-match': before.etag, 'idempotency-key': randomUUID() },
    },
    {
      act: 'record-receipt',
      path: `/api/v1/delivery-runs/${runId}/record-receipt`,
      body: {
        approval_id: approvalId,
        review_token: run.review_token ?? 'no-token',
        confirmation_method: 'IN_PERSON',
        reason: 'CONNECTIVITY_LOSS',
      },
      headers: { 'if-match': before.etag, 'idempotency-key': randomUUID() },
    },
    {
      act: 'recall-load',
      path: `/api/v1/delivery-runs/${runId}/recall-load`,
      body: {},
      headers: { 'if-match': before.etag },
    },
  ];
  for (const ask of asks) {
    const answer = await fromPage(page, 'POST', ask.path, { body: ask.body, headers: ask.headers });
    expect(
      [ask.act, answer.status, (answer.body as { code?: string }).code],
      `an officer without the dispatch key is refused ${ask.act}`,
    ).toEqual([ask.act, 403, 'PERMISSION_DENIED']);
  }
  expect((await runOf(page, runId)).etag, 'the refusals changed nothing of the run').toBe(
    before.etag,
  );
}

/** **An Ops session is refused the start** (`startDeliveryRun`: `dispatch.run.execute` is the rider's key, and no staff bundle holds it), whatever the run's state and whoever the officer is. */
export async function expectRefusedTheStart(page: Page, runId: string): Promise<void> {
  const read = await runOf(page, runId);
  const answer = await fromPage(page, 'POST', `/api/v1/delivery-runs/${runId}/start`, {
    headers: { 'if-match': read.etag },
  });
  expect(
    [answer.status, (answer.body as { code?: string }).code],
    'an officer is refused the start of a run',
  ).toEqual([403, 'PERMISSION_DENIED']);
}

/** What a rider's call card says, as the handset reads it. */
export interface CardRead {
  readonly order_code: string;
  readonly recipient_phone: string;
  readonly payer: string;
  readonly amount_due_minor: number;
  readonly payment_state: string;
  readonly committed_date: string;
}

/** The record of a parcel's call as the rider reads it. */
export interface ConfirmationRead {
  readonly order_id: string;
  readonly state: string;
  readonly contact_version: string;
  readonly card: CardRead;
  readonly confirmation_attempts: readonly {
    readonly outcome: string;
    readonly reason_code: string | null;
    readonly performed_by_actor_type: string;
    readonly superseded: boolean;
  }[];
  readonly refined_location_note?: string | null;
  readonly morning_notice?: { readonly state: string } | null;
}

/**
 * **The rider reads a parcel's record and makes the delivery-day call under the version it read** (`getRecipientConfirmation`, `recordConfirmationAttempt`): the call card says the payer and the amount to collect and
 * never the fee. The call is told as the API answered it: `201` and the record as it now stands. A reason is given for a call that did not reach the recipient, a landmark for one that did.
 */
export async function riderCalls(
  rider: DeliveryRider,
  token: string,
  parcel: { readonly orderId: string },
  call:
    | { readonly outcome: 'confirmed'; readonly landmark: string }
    | { readonly outcome: 'unreachable'; readonly reason: string },
): Promise<{ read: ConfirmationRead; recorded: ConfirmationRead }> {
  const as = asRider(rider, token);
  const read = await as.get(`/api/v1/orders/${parcel.orderId}/confirmation`);
  expect(read.status, 'the rider reads the parcel’s call').toBe(200);
  const record = read.body as unknown as ConfirmationRead;
  const text = JSON.stringify(read.body);
  // The call card shows what to collect and never what the delivery costs. A boolean, so that a failure never repeats the card.
  for (const forbidden of ['payer_allocation', 'delivery_fee', 'sender_minor', 'locked_price']) {
    expect(text.includes(forbidden), `the rider's call card carries ${forbidden}`).toBe(false);
  }
  const made = await as.post(`/api/v1/orders/${parcel.orderId}/confirmation/attempts`, {
    body:
      call.outcome === 'confirmed'
        ? {
            contact_version: record.contact_version,
            outcome: 'confirmed',
            refined_location_note: call.landmark,
          }
        : {
            contact_version: record.contact_version,
            outcome: 'unreachable',
            reason_code: call.reason,
          },
    headers: { 'idempotency-key': randomUUID() },
  });
  expect(made.status, `the call answered ${answerWords(made.status, made.body)}`).toBe(201);
  return { read: record, recorded: made.body as unknown as ConfirmationRead };
}

/* ------------------------------------------------------------------------------------ the orders, waiting for their calls */

/**
 * **The orders wait for their calls, and are in the confirmation list and in the pool of the day** (`AC-SLICE-002-01`, `-49`, `-50`): each is promised `day` (the arranged custody makes it so: if it is not, the
 * failure says which arrangement to look at), priced at what its save said, owed by the recipient alone with no vendor portion, awaiting its recipient's call with **no call made and none needed to plan it**; and the pool
 * of the day lists each with its zone, its visit (one each: two recipients are two visits) and its priority. The officer's session reads. **`standardDay` is the order's own standard day, apart from the day it is
 * promised** (they are one day unless a journey asked for a day at intake or the corridor's batch day is the promise: then the standard day is asked of the caller, never taken from `day`).
 */
export async function expectParcelsWaitInQueueAndPool(
  page: Page,
  parcels: readonly MadeParcel[],
  day: string,
  standardDay: string = day,
): Promise<void> {
  for (const parcel of parcels) {
    const order = await orderOf(page, parcel.orderId);
    expect(order.fulfilment_state).toBe('AWAITING_RECIPIENT_CONFIRMATION');
    expect(order.commercial_state, 'a recipient-pays order with no vendor portion').toBe(
      'NO_VENDOR_CHARGE',
    );
    // The order's own date is its standard service day (the default of the first commitment), no promise: what is promised is read from the commitment in force (`readTheCommittedDay`) and the pool's card below.
    expect(
      order.derived_delivery_date,
      `the standard service day of ${parcel.code} is ${String(order.derived_delivery_date)}, and it should be ${standardDay}`,
    ).toBe(standardDay);
    expect(order.payer_allocation.sender_minor, 'the sender owes nothing').toBe(0);
    expect(
      order.payer_allocation.recipient_minor,
      'the recipient owes the price the save said',
    ).toBe(parcel.priceMinor);
  }
  const queue = await readAs<{
    items: { order_id: string; state: string; last_outcome: string | null }[];
  }>(page, '/api/v1/recipient-confirmations?view=ALL&page_size=100');
  for (const parcel of parcels) {
    const item = queue.body.items.find((each) => each.order_id === parcel.orderId);
    expect(item, `${parcel.code} is in the confirmation list`).toBeDefined();
    expect([item?.state, item?.last_outcome]).toEqual(['AWAITING_ATTEMPT', null]);
    const record = await readAs<{ confirmation_attempts: unknown[]; state: string }>(
      page,
      `/api/v1/orders/${parcel.orderId}/confirmation`,
    );
    // A count, so that a failure never repeats the attempts (they carry the call's words).
    expect(
      record.body.confirmation_attempts.length,
      `no call has been made on ${parcel.code}, and none is needed to plan`,
    ).toBe(0);
  }
  const pool = await readAs<{
    items: {
      order_id: string;
      confirmation_state: string;
      commercial_state: string;
      visit_key: string;
      visit_size: number;
      zone: { id: string; name: string };
      priority: { level: number };
      card: { committed_date: string };
    }[];
  }>(page, `/api/v1/ready-pool?service_date=${day}&page_size=100`);
  const visits = new Set<string>();
  for (const parcel of parcels) {
    const item = pool.body.items.find((each) => each.order_id === parcel.orderId);
    expect(item, `${parcel.code} is in the pool of ${day}`).toBeDefined();
    expect(item?.card.committed_date).toBe(day);
    expect([item?.confirmation_state, item?.commercial_state]).toEqual([
      'AWAITING_ATTEMPT',
      'NO_VENDOR_CHARGE',
    ]);
    expect(item?.zone.name, 'the pool is grouped by zone').toBeTruthy();
    expect(item?.priority.level, 'each parcel has a priority').toBeGreaterThanOrEqual(1);
    expect(item?.visit_size).toBe(1);
    visits.add(item?.visit_key ?? '');
  }
  expect(visits.size, 'two recipients are two visits').toBe(parcels.length);
}

/* ------------------------------------------------------------------------------------- more acts of the real screens */

/**
 * **The officer changes the order of the stops on the run's page** (`setDeliveryStopOrder`: its own dialog): the stop at `place` is moved one place up. The order is a plan, not a rule: it ends no approval.
 * The control names the stop by its place and its parcel's code, as the list shows them.
 */
export async function moveTheStopUp(page: Page, place: number, code: string): Promise<void> {
  await page.getByRole('button', { name: 'Change the order' }).click();
  await page.getByRole('button', { name: `Move Stop ${String(place)}, ${code} up` }).click();
  await page.getByRole('button', { name: 'Save the order' }).click();
  await page
    .getByRole('alertdialog', { name: 'Save this order?' })
    .getByRole('button', { name: 'Save the order' })
    .click();
  await expect(page.getByText('The order is saved.')).toBeVisible();
}

/**
 * **Ops sends the delivery text early, on the parcel's own page** (`sendPreDeliverySms`: its own dialog): the section "Delivery text" says the text is not due yet (the hub's time is later than now), the officer
 * presses *Send the text now* and confirms, and the page says the text is waiting or sent. It is decided with the lane's own key, so that the lane sends nothing more of it.
 */
export async function sendTheTextNow(page: Page, parcel: MadeParcel): Promise<void> {
  await page.goto(`/pre-dispatch-confirmation/${parcel.orderId}`);
  await expectHeading(page, parcel.code);
  await expect(page.getByText('Not due yet').first()).toBeVisible();
  await page.getByRole('button', { name: 'Send the text now' }).click();
  const dialog = page.getByRole('alertdialog', { name: 'Send the delivery text now?' });
  await dialog.getByRole('button', { name: 'Send the text' }).click();
  await expect(dialog).toBeHidden();
  await expect(page.getByText(/^(Waiting to be sent|Sent|Delivered)$/).first()).toBeVisible();
}

/**
 * **A recipient's number is corrected on the order's page** (`correctOrderRecipient`, the corrected-contact act of the intake officer): the reason is words and holds no number. The page says the recipient was
 * corrected. What the correction does to the confirmation and to a live approval is the API's, which the journey reads.
 */
export async function correctTheNumber(
  page: Page,
  parcel: MadeParcel,
  newPhone: string,
): Promise<void> {
  await page.goto(`/orders/${parcel.orderId}`);
  await expectHeading(page, parcel.code);
  await page.getByRole('button', { name: 'Correct the recipient' }).click();
  const dialog = page.getByRole('alertdialog');
  await dialog.getByLabel(/Recipient.s phone/).fill(newPhone);
  await dialog.getByLabel(/Why are you correcting this\?/).fill('The sender gave the number again');
  await dialog.getByRole('button', { name: 'Save the correction' }).click();
  await expect(
    page.getByText(`The recipient of order ${parcel.code} was corrected.`),
  ).toBeVisible();
}

/**
 * **A correction of the recipient after the run was received is refused** (X79, the refusal only: `correctOrderRecipient`, `409`, `STATE_CONFLICT`, rule `order_dispatched`): the order is past dispatch (the receipt
 * made it `ASSIGNED`), so the officer's correction is not taken and the order is as it was read (its version has not moved). The request is made as the order page's own code makes it, on the version of the order read,
 * with a name only (no number is typed). That the instruction is kept and that the door handles the replacement is `SLICE-003`'s and is not walked. The officer is signed in.
 */
export async function expectCorrectionRefusedAfterDispatch(
  page: Page,
  parcel: { readonly orderId: string },
): Promise<void> {
  const before = await readAs<OrderRead>(page, `/api/v1/orders/${parcel.orderId}`);
  expect(
    before.body.fulfilment_state,
    'the parcel is past dispatch: the receipt made it assigned',
  ).toBe('ASSIGNED');
  const answer = await fromPage(
    page,
    'POST',
    `/api/v1/orders/${parcel.orderId}/recipient-correction`,
    {
      body: {
        recipient: { name: 'A name the sender gave after the run was received' },
        note: 'The sender gave another name after the run was received',
      },
      headers: { 'if-match': before.etag, 'idempotency-key': randomUUID() },
    },
  );
  expect(
    [answer.status, (answer.body as { code?: string }).code, ruleOf(answer.body)],
    `the correction of the recipient of a parcel past dispatch answered ${answerWords(answer.status, answer.body)}`,
  ).toEqual([409, 'STATE_CONFLICT', 'order_dispatched']);
  const after = await readAs<OrderRead>(page, `/api/v1/orders/${parcel.orderId}`);
  expect(after.etag, 'a correction that is refused changes nothing of the order').toBe(before.etag);
}

/* ------------------------------------------------------------------------------- the planning half, which stands on the orders' own day */

/** What a walk has once its parcels are collected, made into orders and the vendor closed. */
export interface Collected {
  readonly world: DeliveryWorld;
  /** The rider's own session: a credential, held in memory only and never printed. */
  readonly token: string;
  readonly handedOver: HandedOver;
  readonly parcels: MadeParcel[];
  /** The texts the sink held when the walk began, after the intake had had its turn: every claim of nothing sent is of what came after. */
  readonly textsBefore: ReadonlySet<string>;
}

/**
 * **The parcels of a walk, collected and ordered on the real screens**: the world, the arranged collection (`add-collected-delivery`: one run its rider finished collecting, custody dated the hub's previous day), the
 * rider's sign-in and its hand-over of the run to the hub, **its check-in for the day only on a day the hub works** (a check-in is for a delivery day, and what the hub answers to one on another day is asked
 * and told by `probeTheCalendarGate`), then the intake as an officer makes it: the parcels checked in against their photos, an order made for each at the price its save says, and the vendor closed in a session of its own.
 * Leaves the officer signed in.
 */
export async function collectTheParcels(
  journey: JourneyContext,
  step: Step,
  collection: { readonly place: string; readonly specs: readonly ParcelSpec[] },
  today: string,
): Promise<Collected> {
  const { page, context, stack } = journey;
  const database = stack.database.name;
  const sink = stack.captureDirectory ?? '';
  const worksToday = hubRunsOn(today);

  step(
    'the prelude, made by E6.0 (or here, when this journey is run without it): a Senior Ops, the fixture approver, the vendor and the rider',
  );
  const world = await ensureDeliveryWorld(journey);
  // The lists and the pool of these screens are tables where there is room and cards where there is not: the journey asks for the table, the screen the officer of the hub floor reads.
  await page.setViewportSize({ width: 1600, height: 1000 });

  step(
    'the arranged collection: one run the rider finished collecting, with its parcels, custody the previous day',
  );
  expect(
    await arrange(
      database,
      'add-collected-delivery',
      world.rider.phone,
      world.vendorIdentifier,
      collection.place,
      String(collection.specs.length),
    ),
  ).toBe(1);

  step(
    worksToday
      ? 'the rider signs in, hands the collection over to the hub and checks in for the day with its motorcycle'
      : 'the rider signs in and hands the collection over to the hub (no check-in: the hub does not work today)',
  );
  const token = await riderSignsIn(database, world.rider);
  const handedOver = await riderHandsOver(world.rider, token, collection.specs.length);
  if (worksToday) await riderChecksIn(world.rider, token, today);

  step(
    'the intake on the real screens: every parcel checked in, an order made for each, the vendor closed',
  );
  await signInAs(page, world.dana);
  const parcels = await checkInAndOrder(page, handedOver, collection.specs);
  await clearBrowser(context);
  await signInAs(page, world.dana);
  await closeTheVendor(page, handedOver.intake.id);
  // What the intake wrote into the sink (if anything) has had its turn: every claim of nothing sent is of the walk that follows.
  await pause(3000);
  const textsBefore = new Set(readTexts(sink).map((text) => text.dedupeId));
  return { world, token, handedOver, parcels, textsBefore };
}

/**
 * **The day the orders are promised for: the commitment in force of each order, against the day the arranged custody makes it** (the review of Batch 11, finding G). Each order's history is read (`listDeliveryCommitments`)
 * and the one commitment with no `superseded_at` is compared with **the day determined without the stack**: the first served day after the custody the arrangement dated (`arrangedCustodyDay`), so **today on a working day and
 * the Monday on a Sunday**, with the standard day and a day asked for held apart. A promise on any other day fails, on a Sunday as on any day (it was a finding that the walk went on with; it is an assertion now), and the
 * order's own `derived_delivery_date` is not read as the promise: it is only the standard day. `served` are the weekdays the orders' destination is served when it is not the hub's Monday to Saturday (a corridor's
 * batch days). Returns the day promised, which every order carries.
 */
export async function readTheCommittedDay(
  page: Page,
  parcels: readonly MadeParcel[],
  today: string,
  served?: readonly ServiceDay[],
): Promise<string> {
  const orders: { code: string; history: readonly CommitmentRead[] }[] = [];
  for (const parcel of parcels) {
    const read = await readAs<{ items: CommitmentRead[] }>(
      page,
      `/api/v1/orders/${parcel.orderId}/delivery-commitments`,
    );
    orders.push({ code: parcel.code, history: read.body.items });
  }
  const expectation = {
    custodyDay: arrangedCustodyDay(today),
    ...(served === undefined ? {} : { served }),
  };
  expect(
    committedDayProblems(orders, expectation),
    'the commitment in force of each order is the first served day after the custody the arrangement dated',
  ).toEqual([]);
  return expectedPromise(expectation).promisedDay;
}

/**
 * **The draft of a day, planned on the real pool and builder** (S2, N2): the officer chooses the parcels in the order given, saves a draft with no rider, and the run is for the orders' own day, its stops are in the order
 * chosen, no order moved (planning changes none), one order cannot join a second run (the same parcel on another draft is refused `409 STATE_CONFLICT`) and the first save has reserved the parcels, so that
 * the pool of the day no longer lists them. The officer's session reads.
 */
export async function planTheDraft(
  page: Page,
  parcels: readonly MadeParcel[],
  chosenInOrder: readonly MadeParcel[],
  day: string,
): Promise<{ id: string; code: string }> {
  const orderIds = parcels.map((parcel) => parcel.orderId);
  const run = await saveDraftRun(page, chosenInOrder, day);
  const draft = await runOf(page, run.id);
  expect(draft.body.state).toBe('DRAFT');
  expect(draft.body.service_date, 'the run is for the committed day of its orders').toBe(day);
  expect(orderOfStops(draft.body.stops)).toEqual(chosenInOrder.map((parcel) => parcel.orderId));
  expect([draft.body.assigned_rider_id, draft.body.released_for_confirmation_at]).toEqual([
    null,
    null,
  ]);
  expect(draft.body.stops.map((stop) => stop.state)).toEqual(chosenInOrder.map(() => 'PENDING'));
  expect(await orderStates(page, orderIds), 'planning changes no order').toEqual(
    Object.fromEntries(orderIds.map((id) => [id, 'AWAITING_RECIPIENT_CONFIRMATION'])),
  );
  // One order cannot join two runs: the same parcel on a second draft is refused, and names the run it is on.
  const again = chosenInOrder[0];
  if (again === undefined) throw new Error('a draft needs a parcel');
  const secondRun = await fromPage(page, 'POST', '/api/v1/delivery-runs', {
    body: { order_ids: [again.orderId], service_date: day },
    headers: { 'idempotency-key': randomUUID() },
  });
  expect([secondRun.status, (secondRun.body as { code?: string }).code]).toEqual([
    409,
    'STATE_CONFLICT',
  ]);
  const left = await readAs<{ items: { order_id: string }[] }>(
    page,
    `/api/v1/ready-pool?service_date=${day}&page_size=100`,
  );
  expect(
    left.body.items.filter((each) => orderIds.includes(each.order_id)).length,
    'the first save reserved the parcels: none is in the pool now',
  ).toBe(0);
  return run;
}

/**
 * **The stops of the run's page are listed in the order of their sequence**: the table of the page's "Parcels" holds one row for each stop, and the rows that name the parcels given, in the order given, come in
 * that order. The page's own words for the order the officer chose, beside the API's.
 */
export async function expectStopsListedInOrder(
  page: Page,
  inOrder: readonly MadeParcel[],
): Promise<void> {
  const rows = await page.getByRole('row').allInnerTexts();
  const at = inOrder.map((parcel) => rows.findIndex((row) => row.includes(parcel.code)));
  expect(
    at.every((index) => index >= 0),
    `the page lists a row for every stop (${inOrder.map((parcel) => parcel.code).join(', ')})`,
  ).toBe(true);
  expect(at, 'the page lists the stops in the order of their sequence').toEqual(
    at.toSorted((first, second) => first - second),
  );
}

/**
 * The run's page gives the draft its rider: the page says the run is a draft and lists its stops in the order the officer chose, the rider is assigned, and the draft is still a draft, with the rider and no release.
 * `stopsInOrder` is the parcels in the order of the stops, when the page is asked to say it.
 */
export async function assignTheDraftsRider(
  page: Page,
  run: { id: string; code: string },
  rider: DeliveryRider,
  stopsInOrder?: readonly MadeParcel[],
): Promise<void> {
  await openTheRun(page, run);
  await expect(page.getByText('Draft', { exact: true }).first()).toBeVisible();
  if (stopsInOrder !== undefined) await expectStopsListedInOrder(page, stopsInOrder);
  await assignTheRider(page, rider.name);
  const assigned = await runOf(page, run.id);
  expect(assigned.body.assigned_rider_id).toBe(rider.id);
  expect(assigned.body.state, 'assigning a rider releases nothing').toBe('DRAFT');
  expect(assigned.body.released_for_confirmation_at).toBeNull();
}

/** What the probe tells of the words of a page (the readiness panel, a control's name, a notice): on one line, with an identifier, an address of e-mail and a telephone number put out of the way, and cut short (`safeLine`). */
const saidOneLine = (text: string): string => safeLine(text, 300);
/** What the probe tells of a failure it could not get past: the first line of the error, made safe (`failureHeadline`). */
const reasonOf = (error: unknown): string => failureHeadline(error);

/**
 * **What the real stack answers on a day that is not the orders' day** (a probe of the calendar gate). The orders are planned for their own day and the rider is assigned; the next steps are the rider's check-in and the
 * release for calls, and a run is released only on its own day (`not_service_day`) by a rider checked in for it. The probe asks, in the order the page would lead an officer, what **the run's page** says of the rider's
 * readiness and offers, **the rider's own check-in for the orders' day and for today** (`PUT /riders/{id}/readiness`) and **the blockers the API gives the run**, and **tells** each answer, with the rule it names, as a
 * finding (a probe that cannot be made says why and does not fail the journey). **The release is asserted** (Batch 12, finding F): the page draws the control at the head of the run and the one beside the blocker from one
 * answer, so on a day that is not the run's every "Release for calls" it draws is shut with the same words beside it, and the API still refuses a release off its day (`409`, `not_service_day`) and changes nothing.
 * Nothing is pressed.
 */
export async function probeTheCalendarGate(
  journey: JourneyContext,
  asked: {
    readonly run: { readonly id: string; readonly code: string };
    readonly rider: DeliveryRider;
    readonly token: string;
    readonly committed: string;
    readonly today: string;
  },
): Promise<void> {
  const { page } = journey;
  const { run, rider, token, committed, today } = asked;
  const where = `Orders promised for ${describeDay(committed)}, asked on ${describeDay(today)}`;

  try {
    const main = page.getByRole('main');
    const text = await main.innerText({ timeout: 5000 });
    const readiness = /Rider and readiness[\s\S]{0,320}/.exec(text)?.[0] ?? 'no readiness panel';
    const buttons = main.getByRole('button');
    const names: string[] = [];
    const count = await buttons.count();
    for (let at = 0; at < count; at += 1) {
      const button = buttons.nth(at);
      const name = safeLine(await button.innerText(), 60);
      names.push(`${name}${(await button.isDisabled()) ? ' [disabled]' : ''}`);
    }
    finding(
      `${where}: the run's page says "${saidOneLine(readiness)}" and offers these buttons: ${names.join(' | ')}`,
    );
  } catch (error) {
    finding(`${where}: the run's page could not be read (${reasonOf(error)})`);
  }

  for (const day of new Set([committed, today])) {
    try {
      const answer = await asRider(rider, token).put(`/api/v1/riders/${rider.id}/readiness`, {
        body: {
          service_date: day,
          status: 'CHECKED_IN',
          motorcycle_registration: BIKE,
          motorcycle_serviceable: true,
        },
        headers: { 'idempotency-key': randomUUID() },
      });
      finding(
        `${where}: the rider's own check-in for ${describeDay(day)} (recordRiderReadiness) answered ${answerWords(answer.status, answer.body)}`,
      );
    } catch (error) {
      finding(
        `${where}: the rider's check-in for ${describeDay(day)} could not be asked (${reasonOf(error)})`,
      );
    }
  }

  try {
    const read = await runOf(page, run.id);
    const blockers = (read.body.blockers ?? []).map(
      (blocker) => `${blocker.code}/${blocker.rule}/${blocker.next_action ?? 'no next action'}`,
    );
    finding(
      `${where}: the API gives the draft these blockers: ${blockers.length === 0 ? 'none' : blockers.join('; ')}`,
    );
  } catch (error) {
    finding(`${where}: the run's blockers could not be read (${reasonOf(error)})`);
  }

  try {
    // The officer's own record of the rider's check-in (the page offers "Record the check-in"): the same operation, as staff.
    const answer = await fromPage(page, 'PUT', `/api/v1/riders/${rider.id}/readiness`, {
      body: {
        service_date: committed,
        status: 'CHECKED_IN',
        motorcycle_registration: BIKE,
        motorcycle_serviceable: true,
      },
      headers: { 'idempotency-key': randomUUID() },
    });
    finding(
      `${where}: an officer's record of the rider's check-in for ${describeDay(committed)} (recordRiderReadiness, as staff) answered ${answerWords(answer.status, answer.body)}`,
    );
  } catch (error) {
    finding(`${where}: the officer's check-in could not be asked (${reasonOf(error)})`);
  }

  // **The release, asserted** (Batch 12, finding F: the control at the head of the page and the one beside the blocker are one answer): on a day that is not the run's, every "Release for calls" the page draws is shut, each
  // has its reason beside it, in the same words (or the page draws only one), and the API still refuses a release off its day. Nothing is pressed.
  const releases = page.getByRole('button', { name: 'Release for calls' });
  const drawn = await releases.count();
  const controls: { enabled: boolean }[] = [];
  for (let at = 0; at < drawn; at += 1)
    controls.push({ enabled: await releases.nth(at).isEnabled() });
  const words = await page
    .getByRole('main')
    .getByText(/A run is released for calls on its own day\./)
    .allInnerTexts();
  expect(
    releaseHeldProblems(controls, words),
    `${where}: the "Release for calls" controls of the run's page`,
  ).toEqual([]);
  const beforeAsking = await runOf(page, run.id);
  const refused = await fromPage(page, 'POST', `/api/v1/delivery-runs/${run.id}/release`, {
    headers: { 'if-match': beforeAsking.etag, 'idempotency-key': randomUUID() },
  });
  expect(
    [refused.status, ruleOf(refused.body)],
    `${where}: the API's answer to a release off its day was ${answerWords(refused.status, refused.body)}`,
  ).toEqual([409, 'not_service_day']);
  expect(
    (await runOf(page, run.id)).etag,
    'a release that is refused changes nothing of the run',
  ).toBe(beforeAsking.etag);
}

/* ------------------------------------------------------------------------------ what a rider is told of a parcel, by stage (finding B) */

/** What a rider's handset can read and do, as a rider's session. */
export type AsTheRider = ReturnType<typeof asRider>;

/**
 * **What a rider is told of one parcel, as it asks** (the five reads of `rider-confirmation-reads.db.test.ts`): its list of calls, the list narrowed to the run, the list narrowed to a run that is not there, the record
 * of the parcel's call and the promises of the parcel. A status and a state of a list are all it keeps: no item, no body.
 */
export async function riderReadsOfAParcel(
  as: AsTheRider,
  orderId: string,
  runId: string,
): Promise<RiderReading> {
  const shown = async (narrowing: string): Promise<Shown> => {
    const answer = await as.get(`/api/v1/recipient-confirmations?${narrowing}page_size=100`);
    expect(
      answer.status,
      `the rider's list of calls answered ${answerWords(answer.status, answer.body)}`,
    ).toBe(200);
    return shownIn((answer.body.items ?? []) as CallItem[], orderId);
  };
  return {
    list: await shown(''),
    filtered: await shown(`delivery_run_id=${runId}&`),
    elsewhere: await shown(`delivery_run_id=${randomUUID()}&`),
    record: (await as.get(`/api/v1/orders/${orderId}/confirmation`)).status,
    commitments: (await as.get(`/api/v1/orders/${orderId}/delivery-commitments`)).status,
  };
}

/**
 * **A rider is told of each parcel what the stage holds** (finding B of the review of Batch 11): the rider that holds the calls of a draft released for them reads each call, the record and the promises, its items naming
 * no run until the run is dispatched and the narrowing to the run finding every call; **another rider is told nothing, at every stage**. `who` says which rider, in words with no name in them.
 */
export async function expectRiderReads(
  as: AsTheRider,
  parcels: readonly { readonly orderId: string; readonly code: string }[],
  runId: string,
  stage: RiderStage,
  holdsTheCalls: boolean,
  who: string,
): Promise<void> {
  for (const parcel of parcels) {
    expect(
      riderReadingProblems(
        await riderReadsOfAParcel(as, parcel.orderId, runId),
        stage,
        holdsTheCalls,
      ),
      `what ${who} is told of ${parcel.code} at the stage ${stage}`,
    ).toEqual([]);
  }
}

/**
 * **The rider reads the promise of a parcel it holds the call of: the one in force, the day the arranged custody makes it, and no word of who approved a change** (the history of the promises is the holder's to read, and
 * the officer who approved is never told to it). The standard day and the day asked for are held apart, as the staff's read is.
 */
export async function expectRiderReadsThePromise(
  as: AsTheRider,
  parcel: { readonly orderId: string; readonly code: string },
  expectation: { readonly custodyDay: string; readonly served?: readonly ServiceDay[] },
): Promise<void> {
  const answer = await as.get(`/api/v1/orders/${parcel.orderId}/delivery-commitments`);
  expect(
    answer.status,
    `the rider's read of the promises of ${parcel.code} answered ${answerWords(answer.status, answer.body)}`,
  ).toBe(200);
  const history = (answer.body.items ?? []) as (CommitmentRead & {
    approved_by_staff_id?: string | null;
  })[];
  expect(
    committedDayProblems([{ code: parcel.code, history }], expectation),
    'the promise the rider reads is the one in force',
  ).toEqual([]);
  expect(
    approversTold(history),
    'promises of the history that tell the rider who approved them',
  ).toBe(0);
}

/**
 * **Another rider, whose handset signs in: a rider that holds no run of this walk.** It is the first rider of the reference fixture: in a whole-list run the rider journey registered its handset (and left it locked: the
 * lock's fifteen minutes are let pass, as the later journeys of that run do), and in a run of the walk alone the officer who is signed in registers the handset through the real QR flow. The page is left where it was
 * (the registration walks the riders' screens).
 */
export async function signInAnotherRider(
  journey: JourneyContext,
  world: DeliveryWorld,
): Promise<{ readonly rider: RiderState; readonly token: string }> {
  const { page, stack } = journey;
  const database = stack.database.name;
  const known = worldOf(stack).riders.get('one');
  let other: RiderState;
  if (known === undefined) {
    other = await registerRider(page, stack.apiOrigin, { ...ANOTHER_RIDER });
    worldOf(stack).riders.set('one', other);
  } else {
    other = known;
    try {
      await arrange(database, 'lapse-rider-lock', other.phone);
    } catch (error) {
      if (!(error instanceof Error) || !error.message.includes('changed no row')) throw error;
    }
  }
  if (other.phone === world.rider.phone)
    throw new Error('The other rider is the rider of the walk.');
  return { rider: other, token: await riderSignsIn(database, other) };
}
