import { expect, test, type Page } from '@playwright/test';

import { arrange, observe } from '../database.ts';
import { signInAs } from './actions.ts';
import { hubRunsOn, hubToday, msToWaitForADay } from './hub-calendar.ts';
import { assignAndDispatch, build, registerRider } from './manifest-journeys.ts';
import { clearBrowser, expectHeading, fromPage } from './pages.ts';
import { RiderHandset } from './rider-handset.ts';
import { A_DAY_FOR_THE_RIDER_STANDING_JOURNEY_MS } from './rider-standing-journey.ts';
import type { JourneyContext } from './staff-journeys.ts';
import { worldOf } from './world.ts';

/**
 * SLICE-009, Milestone A (S9.10; `AC-RIDER-01` to `-13`): the onboarding of a rider walked through the real Ops screens, the real API, a real database and the real delivery worker, **one rider carried through every
 * step** and the exception paths of the milestone beside it.
 *
 * **The main rider** (`AC-RIDER-01`, `-02`, `-03`, `-06`, `-10`, `-12`): Ops Staff makes the rider in the Ops Portal, in a browser, from the *New rider* form (not by the fixture and not by an API call: the screen exists); the rider
 * waits, is found in the roster's awaiting-approval view (the roster's existing status filter) and grants nothing; Ops Staff, who holds the key that makes a rider and not the one that decides it, is offered no act and shown no officer;
 * **another officer** (a Senior Ops) reads the record with its application and approves it; the approval issues nothing; a Senior Ops binds a handset in person (the existing screens), the handset enrols and signs in, and
 * **the rider is given a run through the real assignment screen**.
 *
 * **The exception paths** (`AC-RIDER-04`, `-07`, `-08`, `-09`, `-12`): a Senior Ops makes a rider and is **refused when they try to approve it themselves** (the screen says so in words that name no role and no key); another Senior Ops
 * **rejects** it with a reason; the rejected record stays readable by its own identifier, with *Decided by* naming who refused it; **a second application with the same phone** is made by Ops Staff, approved by another officer, bound
 * to a handset, and **the sign-in finds the new rider** (a lookup of the number that took the rejected row would not): the session, the PIN and the handset are the new rider's and the rejected record holds none of them.
 *
 * **What uses the API handset test kit (`riderHandsets`: `rider-handset.ts`), and what does not.** The Rider app is `SLICE-016`'s and does not exist, so **two steps of each of the two riders are the kit's: the handset's enrolment and
 * its sign-in** (a client that reads the code from the QR the Ops screen draws, makes a key of its own and signs the challenge; the stack's attestation verifier is the substitute, so no part of it ran on an Android device).
 * Everything else is the real Ops workflow: the creation, the roster's awaiting-approval view, the refused self-approval, the approval, the rejection with its reason, the binding screen and its QR, and the assignment.
 * Two facts no screen shows are read through the closed observations (`rider-sessions`: whether a rider's session is live), and nothing is written to the database but what the operations write; the pool of the run is the arrangement
 * `add-onboarding-pickup`, as the manifest journey's pool is made, because a booking depends on what the seed does not hold and on the hour.
 *
 * **The day.** The assignment gives the rider a run for today at the hub, and the hub works Monday to Saturday (`hub-calendar.ts`), so on a Sunday there is no day on which this story can be told: the journey is then **skipped, with that
 * reason, and not passed**, as the pickup journeys are. **The rider standing journey starts that run, so this journey waits for a day long enough for both and records the day it walked or skipped on (`World.riderDay`)**, which that
 * journey takes and never reads again. **The words the screens use were approved by the Product Owner on 6 December 2026 (D-09-17)**; they are named in one place below, so that changing one is a change of one table.
 */
/** This journey's own time; the day it waits for also holds the rider standing journey's. */
const A_DAY_FOR_THE_JOURNEY_MS = 5 * 60 * 1000;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** The people of the story: made by earlier journeys (`vendor-onboarding-journey.ts`, `recovery-journeys.ts`), all at the Accra hub. */
const MAKER = 'mara.maker';
const FIRST_APPROVER = 'sam.senior';
const SECOND_APPROVER = 'ama.accra';

const FIRST = { name: 'Kofi Onboarded', phone: '+233245550101', pin: '482915' } as const;
const SECOND = { name: 'Yaa Applicant', phone: '+233245550102', pin: '371608' } as const;
const SECOND_CORRECTED = {
  name: 'Kwesi Reapplied',
  phone: SECOND.phone,
  pin: '264093',
} as const;

/** The approved words of the screens (D-09-17, 6 December 2026): one table, so that a change of a word is made here and in `capability-words.ts` and nowhere else. */
const WORDS = {
  newRiderHeading: 'New rider',
  newRiderLink: 'New rider',
  fullName: /Full name/,
  phone: /Phone/,
  hub: /Hub/,
  review: 'Review',
  confirmCreate: 'Add the rider',
  added: (name: string): RegExp => new RegExp(`${name} was added`),
  waitingForApproval: 'Awaiting approval',
  applicationHeading: 'Application',
  madeBy: /Made by/,
  decidedBy: /Decided by/,
  open: 'Open',
  approveInHeader: 'Approve rider',
  rejectChoice: 'Reject',
  decisionReason: 'Reason',
  reviewDecision: 'Review the decision',
  confirmApprove: 'Approve',
  confirmReject: 'Reject',
  active: 'Active',
  rejected: 'Rejected',
  selfApprovalRefused: /you made this rider, so a different approver decides it/i,
} as const;

/** The pickup request the arrangement `add-onboarding-pickup` makes: the place after the four of the manifest journey's pool (`fixturePickupCode(4)`). */
const ONBOARDING_PICKUP = 'ACC-PR-HXE6MN';

export async function riderOnboarding(journey: JourneyContext): Promise<void> {
  const wait = msToWaitForADay(A_DAY_FOR_THE_JOURNEY_MS + A_DAY_FOR_THE_RIDER_STANDING_JOURNEY_MS);
  if (wait > 0) {
    // The wait is not the journey's own time: the test's timeout is lengthened by it.
    test.setTimeout(test.info().timeout + wait + 5000);
    await new Promise<void>((resolve) => {
      setTimeout(resolve, wait);
    });
  }
  const today = hubToday();
  // The rider standing journey acts on this day, walked or skipped, and takes it from here.
  worldOf(journey.stack).riderDay = today;
  test.skip(
    !hubRunsOn(today),
    `The hub does not run on ${today}, a Sunday: it works Monday to Saturday (MSC-DEC-149), a run is made for a day the hub works and the rider onboarding journey ends by giving its rider one, so this ` +
      `journey has nothing to walk today. It is not passed; it runs on every other day.`,
  );
  try {
    await walk(journey, today);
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

/** The maker's form: the rider's name and number (the hub is the officer's own, preselected), reviewed and sent. Leaves the browser on the rider's record. Returns the rider's identifier. */
async function makeRider(
  page: Page,
  rider: { readonly name: string; readonly phone: string },
): Promise<string> {
  await page.goto('/admin/riders');
  await expectHeading(page, 'Riders');
  await page.getByRole('link', { name: WORDS.newRiderLink }).click();
  await expectHeading(page, WORDS.newRiderHeading);
  await page.getByRole('textbox', { name: WORDS.fullName }).fill(rider.name);
  await page.getByRole('textbox', { name: WORDS.phone }).fill(rider.phone);
  await page.getByRole('button', { name: WORDS.review }).click();
  await page.getByRole('button', { name: WORDS.confirmCreate }).click();
  await expect(page.getByText(WORDS.added(rider.name))).toBeVisible();
  await page.getByRole('button', { name: WORDS.open }).click();
  await expectHeading(page, rider.name);
  const id = new URL(page.url()).pathname.split('/').at(-1) ?? '';
  expect(id).toMatch(UUID);
  return id;
}

/** The roster's awaiting-approval view: the status filter's value, kept in the address; opens the record of the rider named. */
async function openFromAwaitingView(page: Page, name: string): Promise<string> {
  await page.goto('/admin/riders?status=PENDING_APPROVAL');
  await expectHeading(page, 'Riders');
  await page.getByRole('link', { name }).click();
  await expectHeading(page, name);
  const id = new URL(page.url()).pathname.split('/').at(-1) ?? '';
  expect(id).toMatch(UUID);
  return id;
}

interface Detail {
  readonly rider: {
    readonly status: string;
    readonly pin_established: boolean;
    readonly has_active_device: boolean;
  };
  readonly application?: {
    readonly outcome: string;
    readonly decided_by: string | null;
    readonly rejection_reason_code: string | null;
  };
}

const readRider = async (
  page: Page,
  id: string,
): Promise<{ status: number; detail: Detail; etag: string | null }> => {
  const read = await fromPage(page, 'GET', `/api/v1/ops/riders/${id}`);
  return { status: read.status, detail: read.body as Detail, etag: read.etag };
};

async function walk({ page, context, stack }: JourneyContext, day: string): Promise<void> {
  const world = worldOf(stack);
  const database = stack.database.name;
  const vendor = world.vendor;
  if (vendor === undefined)
    throw new Error('The vendor journey runs before the rider onboarding journey.');
  const maker = world.person(MAKER);
  const sam = world.person(FIRST_APPROVER);
  const ama = world.person(SECOND_APPROVER);

  // ---- The main rider: made by Ops Staff in the portal, and waiting. -------------------------------------------------------------------------------------------------------------------------------------
  await signInAs(page, maker);
  const firstId = await makeRider(page, FIRST);
  await expect(page.getByText(WORDS.waitingForApproval).first()).toBeVisible();
  // Ops Staff holds the key that makes a rider and not the one that decides it: no act, and no officer named on the record.
  await expect(page.getByRole('button', { name: WORDS.approveInHeader })).toHaveCount(0);
  await expect(page.getByRole('region', { name: WORDS.applicationHeading })).toHaveCount(0);
  // The roster's awaiting-approval view finds it, and the API says what the screen drew: pending, no PIN, no handset, and no application for this reader.
  expect(await openFromAwaitingView(page, FIRST.name)).toBe(firstId);
  const waiting = await readRider(page, firstId);
  expect([waiting.status, waiting.detail.rider]).toEqual([
    200,
    expect.objectContaining({
      status: 'PENDING_APPROVAL',
      pin_established: false,
      has_active_device: false,
    }),
  ]);
  expect(waiting.detail.application).toBeUndefined();
  // It grants nothing: it has no session and the handset kit cannot sign it in.
  expect(await observe(database, 'rider-sessions', FIRST.phone)).toEqual([]);
  await clearBrowser(context);

  // ---- Another officer reads the application and approves it; the approval issues nothing. -------------------------------------------------------------------------------------------------------------
  await signInAs(page, sam);
  expect(await openFromAwaitingView(page, FIRST.name)).toBe(firstId);
  await expect(page.getByRole('region', { name: WORDS.applicationHeading })).toBeVisible();
  await expect(page.getByText(WORDS.madeBy)).toBeVisible();
  await expect(page.getByText(maker.person.fullName).first()).toBeVisible();
  await page.getByRole('button', { name: WORDS.approveInHeader }).click();
  await page.getByRole('alertdialog').getByRole('button', { name: WORDS.confirmApprove }).click();
  await expect(page.getByText(WORDS.active, { exact: true }).first()).toBeVisible();
  await expect(page.getByText(sam.person.fullName).first()).toBeVisible();
  const approved = await readRider(page, firstId);
  expect([
    approved.detail.rider.status,
    approved.detail.application?.outcome,
    approved.detail.rider.pin_established,
    approved.detail.rider.has_active_device,
  ]).toEqual(['ACTIVE', 'APPROVED', false, false]);
  expect(await observe(database, 'rider-sessions', FIRST.phone)).toEqual([]);
  await clearBrowser(context);

  // ---- The handset is bound in person and enrols (the kit), the rider signs in (the kit), and is given a run through the real assignment screen. -----------------------------------------------------------
  await signInAs(page, ama);
  const first = await registerRider(page, stack.apiOrigin, {
    name: FIRST.name,
    phone: FIRST.phone,
    pin: FIRST.pin,
  });
  expect(first.id).toBe(firstId);
  const signedIn = await first.handset.signIn(FIRST.phone, FIRST.pin);
  expect(signedIn.status).toBe(200);
  expect(await observe(database, 'rider-sessions', FIRST.phone)).toEqual([
    { live: true, reason: null },
  ]);
  world.riders.set('onboarding-one', first);

  expect(await arrange(database, 'add-onboarding-pickup', vendor.identifier, day)).toBe(1);
  const run = await build(page, [ONBOARDING_PICKUP], day);
  await assignAndDispatch(page, FIRST.name);
  // The run is the rider's to start: the rider standing journey (S9.19) carries this rider and this run on.
  world.riders.set('onboarding-one', { ...first, runId: run.id });
  const dispatched = await fromPage(page, 'GET', `/api/v1/pickup-manifests/${run.id}`);
  expect([
    dispatched.status,
    (dispatched.body as { assigned_rider_id: string | null }).assigned_rider_id,
  ]).toEqual([200, firstId]);
  await clearBrowser(context);

  // ---- The exception paths: a Senior Ops makes a rider and is refused when they decide it themselves. ----------------------------------------------------------------------------------------------------
  await signInAs(page, sam);
  const secondId = await makeRider(page, SECOND);
  // The Senior Ops who made it reads its application, and is offered the act.
  await expect(page.getByRole('region', { name: WORDS.applicationHeading })).toBeVisible();
  await page.getByRole('button', { name: WORDS.approveInHeader }).click();
  await page.getByRole('alertdialog').getByRole('button', { name: WORDS.confirmApprove }).click();
  await expect(page.getByText(WORDS.selfApprovalRefused)).toBeVisible();
  expect((await readRider(page, secondId)).detail.rider.status).toBe('PENDING_APPROVAL');
  await clearBrowser(context);

  // ---- Another Senior Ops rejects it, with a reason; the record stays readable by its identifier and names who decided. --------------------------------------------------------------------------------------
  await signInAs(page, ama);
  expect(await openFromAwaitingView(page, SECOND.name)).toBe(secondId);
  // The rejection is chosen in the Decision region of the record, with a reason of the catalogue's rider-profile-rejection domain, and confirmed in a dialog of its own.
  await page.getByRole('radio', { name: WORDS.rejectChoice }).check();
  const reason = page.getByRole('combobox', { name: WORDS.decisionReason });
  await expect(reason.locator('option').nth(1)).toBeAttached();
  await reason.selectOption({ index: 1 });
  await page.getByRole('button', { name: WORDS.reviewDecision }).click();
  await page.getByRole('alertdialog').getByRole('button', { name: WORDS.confirmReject }).click();
  await expect(page.getByText(WORDS.rejected, { exact: true }).first()).toBeVisible();
  const rejected = await readRider(page, secondId);
  expect([
    rejected.detail.rider.status,
    rejected.detail.application?.outcome,
    rejected.detail.application?.rejection_reason_code,
  ]).toEqual(['REJECTED', 'REJECTED', expect.any(String)]);
  await page.goto(`/admin/riders/${secondId}`);
  await expectHeading(page, SECOND.name);
  await expect(page.getByText(WORDS.decidedBy)).toBeVisible();
  await expect(page.getByText(ama.person.fullName).first()).toBeVisible();
  await clearBrowser(context);

  // ---- A second application with the same number: made by Ops Staff, approved by another officer, bound to a handset; the sign-in finds the NEW rider. -----------------------------------------------------
  await signInAs(page, maker);
  const correctedId = await makeRider(page, SECOND_CORRECTED);
  expect(correctedId).not.toBe(secondId);
  await clearBrowser(context);
  await signInAs(page, sam);
  expect(await openFromAwaitingView(page, SECOND_CORRECTED.name)).toBe(correctedId);
  await page.getByRole('button', { name: WORDS.approveInHeader }).click();
  await page.getByRole('alertdialog').getByRole('button', { name: WORDS.confirmApprove }).click();
  await expect(page.getByText(WORDS.active, { exact: true }).first()).toBeVisible();
  await clearBrowser(context);
  await signInAs(page, ama);
  const corrected = await registerRider(page, stack.apiOrigin, {
    name: SECOND_CORRECTED.name,
    phone: SECOND_CORRECTED.phone,
    pin: SECOND_CORRECTED.pin,
  });
  expect(corrected.id).toBe(correctedId);
  const again: Awaited<ReturnType<RiderHandset['signIn']>> = await corrected.handset.signIn(
    SECOND_CORRECTED.phone,
    SECOND_CORRECTED.pin,
  );
  expect(again.status).toBe(200);
  world.riders.set('onboarding-two', corrected);
  // The session is the new rider's, and the rejected record holds neither a PIN nor a handset.
  expect(await observe(database, 'rider-sessions', SECOND_CORRECTED.phone)).toEqual([
    { live: true, reason: null },
  ]);
  const current = (await readRider(page, correctedId)).detail.rider;
  const history = (await readRider(page, secondId)).detail.rider;
  expect([current.status, current.pin_established, current.has_active_device]).toEqual([
    'ACTIVE',
    true,
    true,
  ]);
  expect([history.status, history.pin_established, history.has_active_device]).toEqual([
    'REJECTED',
    false,
    false,
  ]);
  await clearBrowser(context);
}
