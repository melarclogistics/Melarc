import { randomUUID } from 'node:crypto';

import { expect, test, type Page } from '@playwright/test';

import { arrange, observe } from '../database.ts';
import { signInAs } from './actions.ts';
import { hubRunsOn } from './hub-calendar.ts';
import { clearBrowser, expectHeading, fromPage } from './pages.ts';
import type { JourneyContext } from './staff-journeys.ts';
import { worldOf, type RiderState } from './world.ts';

/**
 * SLICE-009, Milestone B (S9.19; `AC-RIDER-14`, `-15`, `-17`, `-18`, `-19`, `-20`, `-21` and `-22`, with the races of `-25` and `-26` held in `rider-standing-concurrency.db.test.ts`): a rider's standing walked through the real Ops screens, the real API, a real database and a **real pickup run**, **one
 * rider carried through every act**: the rider of Milestone A's journey (*Kofi Onboarded*), who has a handset, a PIN and a run the journey gave him. The run is started by the handset and is therefore **in progress**, and the whole story is told about a rider who
 * is responsible for a run in progress (**no stop of it is worked, so no parcel has been collected**: this journey never says that goods are held, and the case of parcels really collected, a suspension and a handover accepted with a count is walked at the route level, `apps/api/test/database/rider-standing-run.db.test.ts`, because the closed arrangement that collects a run is spent by the orders journey):
 *
 * 1. **Ops Staff** (who holds the availability key and none of the other three) sets the rider *Temporarily unavailable*: the rider's session ends as `ADMIN_REVOKED` in the same act (the handset's next call is `SESSION_INVALID`), the handset and the PIN are
 *    kept, the sign-in is refused as a wrong credential, **the run is exactly where it was** and the record says that the rider holds a run in progress. The same Ops Staff are offered neither *Suspend* nor *Offboard*. Setting the rider *Active* again restores no
 *    session: the rider signs in afresh.
 * 2. **A Senior Ops** suspends the rider, citing one of the four grounds and a reason. **The suspension is not refused because the rider holds a run** (D-09-06): the session ends as `SUSPENDED`, the sign-in is refused, the grounds are told in words, and the run
 *    is still the suspended rider's, which the record says in a notice that names the way to the custody handover.
 * 3. **Ops opens the existing custody handover** on that run, to *Kwesi Reapplied* (Milestone A's second rider), who accepts it from the handset: **custody moves only then**, and the notice leaves the first rider's record and appears on the second's.
 * 4. **The suspension is lifted** by the Senior Ops, with a reason: the rider is *Active*, **no session is restored**, and the rider signs in afresh on the handset it is bound to.
 * 5. **The rider is offboarded** by the Senior Ops, with a reason: access ends at once and for good, the session ends as `OFFBOARDED`, the handset binding ends, the record stays readable, the roster lists it under *Offboarded*, no act is offered any more and the sign-in is refused.
 *
 * **What uses the API handset test kit (`riderHandsets`: `rider-handset.ts`), and what does not.** The Rider app is `SLICE-016`'s and does not exist, so the rider's side is the kit: **the handset's sign-ins, its start of the run, its next call after a session was
 * ended and the second rider's acceptance of the handover** are made by a client with the handset's key and the stack's substitute verifier, and **nothing else is**. Every act of an officer is the real Ops workflow in a browser, and the two facts no screen shows
 * (whether a rider's session is live, and why it ended) are read through the closed observation `rider-sessions`.
 *
 * **The day.** The run is Milestone A's, made on the day that journey walked on, and the hub works Monday to Saturday (`hub-calendar.ts`). **This journey takes that day from the onboarding journey (`World.riderDay`) and never reads the clock
 * for one of its own**: the onboarding journey waits for a day long enough for both, so the two walk on one day, and on a Sunday both are **skipped with the reason and not passed**. **The words the screens use are
 * approved by the Product Owner on 6 December 2026 (D-09-17)**; they are named in one place below, so that approving or changing them is a change here and in `capability-words.ts` and `rider-copy.ts`.
 */
/** This journey's own time: the rider onboarding journey, which decides the day of both, waits for a day that holds its own time and this. */
export const A_DAY_FOR_THE_RIDER_STANDING_JOURNEY_MS = 6 * 60 * 1000;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** The people of the story: made by earlier journeys, all at the Accra hub. */
const OPS_STAFF = 'mara.maker';
const SENIOR = 'sam.senior';
const OTHER_SENIOR = 'ama.accra';

/**
 * The approved words of the screens (D-09-17): one table. The panel's buttons name the act (`Suspend rider`); each act opens an alert dialog named by its title, and **its confirm button is found inside
 * that dialog and by its exact name** (`Suspend`, `Reactivate` and `Offboard` are prefixes of the panel's buttons, and `Active` is the end of `Inactive`).
 */
const WORDS = {
  standing: 'Standing',
  setAvailability: 'Set availability',
  suspend: 'Suspend rider',
  reactivate: 'Reactivate rider',
  offboard: 'Offboard rider',
  temporarilyUnavailable: 'Temporarily unavailable',
  active: 'Active',
  note: /Note/,
  reason: /Reason/,
  grounds: /Grounds/,
  firstGround: 'Safety violation',
  confirmAvailability: 'Set availability',
  confirmSuspend: 'Suspend',
  confirmReactivate: 'Reactivate',
  confirmOffboard: 'Offboard',
  runNotice: /has a pickup run in progress/,
} as const;

/** The titles of the four dialogs (`RIDER_STANDING_WORDS`): each names the rider. */
const TITLES = {
  availability: (name: string): string => `Set ${name}’s availability?`,
  suspend: (name: string): string => `Suspend ${name}?`,
  reactivate: (name: string): string => `Reactivate ${name}?`,
  offboard: (name: string): string => `Offboard ${name}?`,
};

/**
 * What each act says once it is done, **the notice that is drawn in the panel and is focused**: it says what the act recorded and never more. The notice, and not the status text, is what the
 * journey waits for: the status of a rider is also the status of its device on the same page (`Active`), so a status word alone would be seen before the act had been answered.
 */
const DONE = {
  unavailable: (name: string): string => `${name} is now temporarily unavailable.`,
  activeAgain: (name: string): string => `${name} is active again.`,
  suspended: (name: string): string => `${name} is suspended.`,
  offboarded: (name: string): string => `${name} is offboarded, for good.`,
};

/** The four acts of the panel, by the exact name of their buttons. */
const PANEL_ACTS = [
  WORDS.setAvailability,
  WORDS.suspend,
  WORDS.reactivate,
  WORDS.offboard,
] as const;

interface Detail {
  readonly rider: {
    readonly status: string;
    readonly has_active_device: boolean;
    readonly pin_established: boolean;
  };
  readonly devices: readonly { readonly status: string }[];
  readonly standing: {
    readonly holds_run_in_progress: boolean;
    readonly suspension_grounds: string | null;
    /** The runs the standing names to a reader of runs (contract 5.136.0). */
    readonly runs?: readonly {
      readonly id: string;
      readonly state: string;
      readonly service_date: string;
      readonly assigned_to_rider: boolean;
    }[];
  };
}

/** The run of this journey as a reader of runs is told it: in progress, with the day it is worked, and whether it is the rider's own or was handed to them. */
const namedRun = (id: string, assigned: boolean) => ({
  id,
  state: 'IN_PROGRESS',
  service_date: expect.any(String),
  assigned_to_rider: assigned,
});

export async function riderStanding(journey: JourneyContext): Promise<void> {
  // The day is the rider onboarding journey's: it waited for a day long enough for both journeys, and this one starts the run made on it.
  const day = worldOf(journey.stack).riderDay;
  if (day === undefined) {
    throw new Error('The rider onboarding journey runs before the rider standing journey.');
  }
  test.skip(
    !hubRunsOn(day),
    `The hub does not run on ${day}, a Sunday: it works Monday to Saturday (MSC-DEC-149), the rider standing journey acts on the run that the rider onboarding journey gave its rider on that day, and there is none. It is not passed; it runs on every other day.`,
  );
  try {
    await walk(journey);
  } catch (error) {
    const said = await journey.page
      .locator('main')
      .innerText({ timeout: 2000 })
      .catch(() => '(the page could not be read)');
    const reason = error instanceof Error ? error.message : String(error);
    throw new Error(
      `${reason}

The page said: ${said.slice(0, 700)}`,
      { cause: error },
    );
  }
}

const readRider = async (
  page: Page,
  id: string,
): Promise<{ status: number; detail: Detail; etag: string | null }> => {
  const read = await fromPage(page, 'GET', `/api/v1/ops/riders/${id}`);
  return { status: read.status, detail: read.body as Detail, etag: read.etag };
};

/** The record of the rider, opened by its address (the record is read from the server whoever opens it). */
async function openRecord(page: Page, rider: RiderState): Promise<void> {
  const id = rider.id ?? '';
  expect(id).toMatch(UUID);
  await page.goto(`/admin/riders/${id}`);
  await expectHeading(page, rider.name);
  await expect(page.getByRole('region', { name: WORDS.standing })).toBeVisible();
}

/** The run, as the API tells it to an officer: its state and the rider it is assigned to. */
const runOf = async (page: Page, id: string): Promise<{ state: string; rider: string | null }> => {
  const read = await fromPage(page, 'GET', `/api/v1/pickup-manifests/${id}`);
  const body = read.body as { state: string; assigned_rider_id: string | null };
  return { state: body.state, rider: body.assigned_rider_id };
};

/** The handset starts the run it holds, as it does at the start of a shift: reads it (its `ETag`) and sends it back. */
async function startRun(rider: RiderState, token: string, manifestId: string): Promise<void> {
  const read = await rider.handset.call('GET', `/api/v1/pickup-manifests/${manifestId}`, token);
  expect(read.status).toBe(200);
  const started = await rider.handset.call(
    'POST',
    `/api/v1/pickup-manifests/${manifestId}/start`,
    token,
    { headers: { 'if-match': read.etag ?? '' } },
  );
  expect([started.status, started.body.state]).toEqual([200, 'IN_PROGRESS']);
}

/** The sessions of the rider, oldest first, as the closed observation tells them: whether each is live and why it ended. */
const sessionsOf = (database: string, rider: RiderState) =>
  observe<{ live: boolean; reason: string | null }>(database, 'rider-sessions', rider.phone);

/** The rider challenge limit counts a rolling minute: the story signs the one rider in several times, so the window is let to pass (only the case that nothing is left to age is let go by). */
async function letTheChallengeMinutePass(database: string): Promise<void> {
  try {
    await arrange(database, 'lapse-rider-challenge-window');
  } catch (error) {
    if (!(error instanceof Error) || !error.message.includes('changed no row')) throw error;
  }
}

async function walk({ page, context, stack }: JourneyContext): Promise<void> {
  const world = worldOf(stack);
  const database = stack.database.name;
  const kofi = world.riders.get('onboarding-one');
  const kwesi = world.riders.get('onboarding-two');
  if (kofi?.runId === undefined || kwesi === undefined) {
    throw new Error('The rider onboarding journey runs before the rider standing journey.');
  }
  const opsStaff = world.person(OPS_STAFF);
  const senior = world.person(SENIOR);
  const otherSenior = world.person(OTHER_SENIOR);
  const runId = kofi.runId;

  // ---- The rider signs in and starts the run (the kit): the rider is now responsible for a run in progress (no stop of it is worked). -------------------------------------------------------------------------------------------------------
  await letTheChallengeMinutePass(database);
  const first = await kofi.handset.signIn(kofi.phone, kofi.pin);
  expect(first.status).toBe(200);
  const token = first.token ?? '';
  await startRun(kofi, token, runId);

  // ---- Ops Staff sets the rider temporarily unavailable: the session ends in the act, and the run stays where it is. -------------------------------------------------------------------
  await signInAs(page, opsStaff);
  await openRecord(page, kofi);
  // The record says the rider holds a run in progress, and gives Ops Staff the one act its key allows: no suspension, no reactivation, no offboarding.
  await expect(page.getByText(WORDS.runNotice)).toBeVisible();
  await expect(page.getByRole('button', { name: WORDS.suspend, exact: true })).toHaveCount(0);
  await expect(page.getByRole('button', { name: WORDS.offboard, exact: true })).toHaveCount(0);
  await page.getByRole('button', { name: WORDS.setAvailability, exact: true }).click();
  const availability = page.getByRole('alertdialog', { name: TITLES.availability(kofi.name) });
  await availability
    .getByRole('radio', { name: WORDS.temporarilyUnavailable, exact: true })
    .check();
  await availability.getByRole('textbox', { name: WORDS.note }).fill('Taken ill on the road.');
  await availability.getByRole('button', { name: WORDS.confirmAvailability, exact: true }).click();
  await expect(page.getByText(DONE.unavailable(kofi.name))).toBeVisible();
  // The next call of the handset is refused: there is no interval in which the old credential works.
  const next = await kofi.handset.session(token);
  expect([next.status, next.body.code]).toEqual([401, 'SESSION_INVALID']);
  expect(await sessionsOf(database, kofi)).toEqual([
    { live: false, reason: 'REPLACED_BY_NEW_SESSION' },
    { live: false, reason: 'ADMIN_REVOKED' },
  ]);
  // The handset and the PIN are kept, the record says so, and the run is exactly where it was.
  const unavailable = await readRider(page, kofi.id ?? '');
  expect([
    unavailable.detail.rider.has_active_device,
    unavailable.detail.rider.pin_established,
  ]).toEqual([true, true]);
  expect(unavailable.detail.standing).toEqual({
    holds_run_in_progress: true,
    suspension_grounds: null,
    runs: [namedRun(runId, true)],
  });
  expect(await runOf(page, runId)).toEqual({ state: 'IN_PROGRESS', rider: kofi.id });
  // An unavailable rider cannot sign in, and is not told why: the answer is a wrong credential's.
  await letTheChallengeMinutePass(database);
  const refusedUnavailable = await kofi.handset.signIn(kofi.phone, kofi.pin);
  expect([refusedUnavailable.status, refusedUnavailable.body.code]).toEqual([
    422,
    'INVALID_CREDENTIALS',
  ]);

  // ---- Setting the rider Active again restores no session: the rider signs in afresh. -----------------------------------------------------------------------------------------------
  await page.reload();
  await expectHeading(page, kofi.name);
  await page.getByRole('button', { name: WORDS.setAvailability, exact: true }).click();
  const back = page.getByRole('alertdialog', { name: TITLES.availability(kofi.name) });
  await back.getByRole('radio', { name: WORDS.active, exact: true }).check();
  await back.getByRole('button', { name: WORDS.confirmAvailability, exact: true }).click();
  await expect(page.getByText(DONE.activeAgain(kofi.name))).toBeVisible();
  expect((await sessionsOf(database, kofi)).filter((session) => session.live)).toEqual([]);
  await clearBrowser(context);

  await letTheChallengeMinutePass(database);
  const afresh = await kofi.handset.signIn(kofi.phone, kofi.pin);
  expect(afresh.status).toBe(200);
  expect((await sessionsOf(database, kofi)).filter((session) => session.live)).toHaveLength(1);

  // ---- A Senior Ops suspends the rider: not refused for the run it holds; the grounds are told in words and the way to the custody handover is named. ----------------------------------
  await signInAs(page, senior);
  await openRecord(page, kofi);
  await page.getByRole('button', { name: WORDS.suspend, exact: true }).click();
  const suspension = page.getByRole('alertdialog', { name: TITLES.suspend(kofi.name) });
  await suspension
    .getByRole('combobox', { name: WORDS.grounds })
    .selectOption({ label: WORDS.firstGround });
  await suspension
    .getByRole('textbox', { name: WORDS.reason })
    .fill('Reported riding without a helmet.');
  await suspension.getByRole('button', { name: WORDS.confirmSuspend, exact: true }).click();
  await expect(page.getByText(DONE.suspended(kofi.name))).toBeVisible();
  await expect(page.getByText(WORDS.runNotice)).toBeVisible();
  const suspended = await readRider(page, kofi.id ?? '');
  expect(suspended.detail.standing).toEqual({
    holds_run_in_progress: true,
    suspension_grounds: 'SAFETY_VIOLATION',
    runs: [namedRun(runId, true)],
  });
  // The panel opens the run itself, never the general list: the officer finds the run at once.
  await expect(page.getByRole('link', { name: /^Open the run of / })).toHaveAttribute(
    'href',
    `/manifests/${runId}`,
  );
  expect(suspended.detail.devices).toEqual([expect.objectContaining({ status: 'ACTIVE' })]);
  expect((await sessionsOf(database, kofi)).at(-1)).toEqual({ live: false, reason: 'SUSPENDED' });
  // Nothing of the run moved: it is still the suspended rider's, in progress.
  expect(await runOf(page, runId)).toEqual({ state: 'IN_PROGRESS', rider: kofi.id });
  await letTheChallengeMinutePass(database);
  const refusedSuspended = await kofi.handset.signIn(kofi.phone, kofi.pin);
  expect([refusedSuspended.status, refusedSuspended.body.code]).toEqual([
    422,
    'INVALID_CREDENTIALS',
  ]);
  await clearBrowser(context);

  // ---- Ops opens the existing custody handover to the second rider; she accepts it from her handset: custody moves only then. ---------------------------------------------------------
  await signInAs(page, otherSenior);
  await page.goto(`/manifests/${runId}`);
  await page.getByRole('button', { name: 'Open a custody handover' }).click();
  const opening = page.getByRole('alertdialog', { name: 'Open a custody handover?' });
  await opening.getByRole('radio', { name: 'To another rider' }).check();
  await opening.getByRole('button', { name: `Choose: ${kwesi.name}` }).click();
  await opening
    .getByRole('textbox', { name: /Why custody/ })
    .fill('The first rider was suspended on the road; the run goes to a colleague.');
  await opening.getByRole('button', { name: 'Open the handover' }).click();
  await expect(page.getByText('Waiting for the receiver')).toBeVisible();
  // Opening moved nothing: the suspended rider still holds the run.
  expect((await readRider(page, kofi.id ?? '')).detail.standing.holds_run_in_progress).toBe(true);
  expect((await readRider(page, kwesi.id ?? '')).detail.standing.holds_run_in_progress).toBe(false);

  await letTheChallengeMinutePass(database);
  const receiver = await kwesi.handset.signIn(kwesi.phone, kwesi.pin);
  expect(receiver.status).toBe(200);
  const receiverToken = receiver.token ?? '';
  const pending = await kwesi.handset.call(
    'GET',
    `/api/v1/run-custody-handovers?manifest_id=${runId}&state=PENDING`,
    receiverToken,
  );
  const handover = (pending.body.items as { id: string }[])[0];
  expect(handover).toBeDefined();
  const read = await kwesi.handset.call(
    'GET',
    `/api/v1/run-custody-handovers/${handover?.id ?? ''}`,
    receiverToken,
  );
  const accepted = await kwesi.handset.call(
    'POST',
    `/api/v1/pickup-manifests/${runId}/custody-handover/accept`,
    receiverToken,
    {
      // The stop of this run was not worked, so the receiver took no parcels: a count here would be a custody record no stop explains.
      body: { parcel_count_taken: 0 },
      headers: { 'if-match': read.etag ?? '', 'idempotency-key': randomUUID() },
    },
  );
  expect([accepted.status, accepted.body.state]).toEqual([200, 'COMPLETED']);
  // Custody is the receiver's: the first rider is responsible for nothing now, and the notice is the second rider's. The run's assignment is unchanged.
  expect((await readRider(page, kofi.id ?? '')).detail.standing.holds_run_in_progress).toBe(false);
  expect((await readRider(page, kwesi.id ?? '')).detail.standing.holds_run_in_progress).toBe(true);
  // The record names the run to the holder and not to the rider who handed it on, and says that it is not the holder's own: the assigned rider and the holder are two people now.
  expect((await readRider(page, kofi.id ?? '')).detail.standing.runs).toBeUndefined();
  expect((await readRider(page, kwesi.id ?? '')).detail.standing.runs).toEqual([
    namedRun(runId, false),
  ]);
  expect(await runOf(page, runId)).toEqual({ state: 'IN_PROGRESS', rider: kofi.id });
  await openRecord(page, kofi);
  await expect(page.getByText(WORDS.runNotice)).toHaveCount(0);
  await clearBrowser(context);

  // ---- The Senior Ops lifts the suspension with a reason: no session is restored, and the rider signs in afresh on its handset. ---------------------------------------------------------
  await signInAs(page, senior);
  await openRecord(page, kofi);
  await page.getByRole('button', { name: WORDS.reactivate, exact: true }).click();
  const lifting = page.getByRole('alertdialog', { name: TITLES.reactivate(kofi.name) });
  await lifting
    .getByRole('textbox', { name: WORDS.reason })
    .fill('Reviewed with the rider and his supervisor.');
  await lifting.getByRole('button', { name: WORDS.confirmReactivate, exact: true }).click();
  await expect(page.getByText(DONE.activeAgain(kofi.name))).toBeVisible();
  expect((await readRider(page, kofi.id ?? '')).detail.standing.suspension_grounds).toBeNull();
  expect((await sessionsOf(database, kofi)).filter((session) => session.live)).toEqual([]);
  await letTheChallengeMinutePass(database);
  const lifted = await kofi.handset.signIn(kofi.phone, kofi.pin);
  expect(lifted.status).toBe(200);

  // ---- The Senior Ops offboards the rider: at once and for good. -------------------------------------------------------------------------------------------------------------------------------
  await openRecord(page, kofi);
  await page.getByRole('button', { name: WORDS.offboard, exact: true }).click();
  const leaving = page.getByRole('alertdialog', { name: TITLES.offboard(kofi.name) });
  await leaving.getByRole('textbox', { name: WORDS.reason }).fill('Left the company.');
  await leaving.getByRole('button', { name: WORDS.confirmOffboard, exact: true }).click();
  await expect(page.getByText(DONE.offboarded(kofi.name))).toBeVisible();
  // No act is offered to an offboarded rider, and the record stays readable.
  for (const name of PANEL_ACTS) {
    await expect(page.getByRole('button', { name, exact: true })).toHaveCount(0);
  }
  const gone = await readRider(page, kofi.id ?? '');
  expect(gone.detail.rider.status).toBe('OFFBOARDED');
  // The handset binding ended and nothing was deleted; the session ended with the act.
  expect(gone.detail.devices).toEqual([expect.objectContaining({ status: 'REVOKED' })]);
  expect((await sessionsOf(database, kofi)).at(-1)).toEqual({ live: false, reason: 'OFFBOARDED' });
  await letTheChallengeMinutePass(database);
  const refusedGone = await kofi.handset.signIn(kofi.phone, kofi.pin);
  // The binding ended, so the sign-in is that of a rider with no active device (rider-authentication 5.3): the right PIN is not a wrong credential, and nothing is counted.
  expect([refusedGone.status, refusedGone.body.code]).toEqual([422, 'DEVICE_NOT_ENROLLED']);
  // The roster lists the rider as offboarded.
  await page.goto('/admin/riders?status=OFFBOARDED');
  await expectHeading(page, 'Riders');
  await expect(page.getByRole('link', { name: kofi.name })).toBeVisible();
  await clearBrowser(context);
}
