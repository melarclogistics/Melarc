import { expect, type BrowserContext, type Page } from '@playwright/test';

import { observe } from '../database.ts';
import {
  approveProfile,
  createProfile,
  enrolAuthenticator,
  openProfile,
  signInAs,
  signInRemembering,
  signInWithAuthenticator,
} from './actions.ts';
import {
  clearBrowser,
  expectCodeStep,
  expectHeading,
  fromPage,
  goToSignIn,
  openLink,
  setPassword,
  submitCode,
  submitPassword,
} from './pages.ts';
import type { JourneyContext } from './staff-journeys.ts';
import { introduce, worldOf, type PersonState, type World } from './world.ts';

/**
 * SLICE-009, Milestone C (S9.25; `AC-STAFFADM-01`, `-02`, `-03`, `-04`, `-05`, `-07`, `-08`, `-09`, `-11`, `-12` and `-13`, with the races of `-10` and `-15` held in `staff-standing-concurrency.db.test.ts`): a staff member's standing walked through the real Ops screens, the real API, a real database and the real delivery
 * worker. **No part of it uses the API handset test kit** (that is a rider's, and a staff member is a browser): every act is an officer's, in a browser, and what no screen shows (whether a session is live and why it ended, a trusted browser's cause, a grant's state, the
 * audit event's code) is read through the closed observations `sessions`, `trusted-browsers`, `setup-grants` and `audit-codes`.
 *
 * 1. **A Senior Ops suspends an Ops Staff member** (*Mara Maker*, who holds a live session in a browser of her own), citing one of the four grounds and a reason: the session ends as `SUSPENDED` in the act, the next page she loads is the sign-in page, and her right
 *    password is refused as a wrong one is. **The Senior Ops reactivates her** with a reason: no session is restored, she signs in afresh.
 * 2. **A Senior Ops cannot suspend a Senior Ops** (the refusal is told in words, not by a role or a key); **a Platform Admin can**, and lifts it.
 * 3. **A remembered browser does not survive a suspension**: a Senior Ops who asked a browser to be remembered is suspended by a Platform Admin, the browser ends with the cause `SUSPENDED`, and after the reactivation the same browser is asked for the code like any other.
 * 4. **A Senior Ops offboards an Ops Staff member who has asked for a recovery link** and holds a session: in one act the session ends as `OFFBOARDED`, the link already in the inbox is dead, the person cannot sign in, and the record stays, with no act offered.
 * 5. **A bootstrap administrator is retired only against two proven successors.** With no successor the other bootstrap administrator's attempt is refused, naming the first condition; two Platform Admins are made by the real flows (created, approved, a password set from the link, an authenticator
 *    enrolled) and, **until each has signed in**, the refusal names that condition; once both have, the first bootstrap administrator is offboarded, then the second **against the same two successors**, `auth.bootstrap.succeeded` is written once for each, and both records stay readable.
 *
 * **The day.** Nothing here needs a run, so it runs on a Sunday as on any day. **The words the screens use were approved by the Product Owner on 6 December 2026 (D-09-17)**; they are named in one place below, so that changing one is a change here and in `staff-copy.ts` and `capability-words.ts`.
 */
const MARA = 'mara.maker';
const SAM = 'sam.senior';
const AMA = 'ama.accra';
const SENA = 'sena.senior';
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/**
 * The words of the screens as they are drawn (`STAFF_STANDING_WORDS` in `staff-presentation.ts`; approved 6 December 2026, D-09-17): one table. A button of the panel is named for what it acts on (*Suspend staff member*); the button that confirms
 * inside the dialog is the act alone (*Suspend*), so that the two are never taken for each other: the dialog's is looked for inside the dialog, by its exact name. A field is found by the start of its name, which the screen ends with *(required)*.
 */
const WORDS = {
  standing: 'Standing',
  buttons: {
    suspend: 'Suspend staff member',
    reactivate: 'Reactivate staff member',
    offboard: 'Offboard staff member',
  },
  confirm: { suspend: 'Suspend', reactivate: 'Reactivate', offboard: 'Offboard' },
  reason: /^Reason/,
  grounds: /^Grounds/,
  firstGround: 'Safety violation',
} as const;

/** The titles of the three dialogs: each names the person. */
const TITLES = {
  suspend: (name: string): string => `Suspend ${name}?`,
  reactivate: (name: string): string => `Reactivate ${name}?`,
  offboard: (name: string): string => `Offboard ${name}?`,
};

/** What each act says once it is done: the notice drawn in the panel. */
const DONE = {
  suspended: (name: string): string => `${name} is suspended.`,
  active: (name: string): string => `${name} is active again.`,
  offboarded: (name: string): string => `${name} is offboarded, for good.`,
};

/** The refusals, in plain words of the capability (never a role or a key). */
const REFUSED = {
  higherAuthority: /needs a higher authority than yours/,
  retiring: /Retiring a bootstrap administrator needs two other administrators/,
  notApproved: /made through the normal approval and approved/,
  noSignIn: /signed in with their current password and authenticator/,
} as const;

/** A person's sessions, oldest first: whether each is live, and the reason it ended. */
const sessionsOf = (database: string, person: PersonState) =>
  observe<{ live: boolean; reason: string | null }>(database, 'sessions', person.person.workEmail);
const codesOf = async (database: string, person: PersonState): Promise<string[]> =>
  (await observe<{ code: string }>(database, 'audit-codes', person.person.workEmail)).map(
    (row) => row.code,
  );
/** The events of a bootstrap administrator's retirement that name a person as their actor or their object (the observation reads both): what the person's own retirement and the retirement of another by them wrote. */
const retirements = async (database: string, person: PersonState): Promise<number> =>
  (await codesOf(database, person)).filter((code) => code === 'auth.bootstrap.succeeded').length;

export async function staffStanding(journey: JourneyContext): Promise<void> {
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

/** The record of a person, opened from the list as an officer finds it, with its *Standing* panel. */
async function openRecord(page: Page, person: PersonState): Promise<void> {
  person.id = await openProfile(page, person.person.fullName);
  expect(person.id).toMatch(UUID);
  await expect(page.getByRole('region', { name: WORDS.standing, exact: true })).toBeVisible();
}

/** One act of the panel: its button, the dialog it opens (named for the person), the fields and the confirming button, found inside the dialog by exact name. */
async function act(
  page: Page,
  person: PersonState,
  which: 'suspend' | 'reactivate' | 'offboard',
  reason: string,
): Promise<void> {
  const name = person.person.fullName;
  await page.getByRole('button', { name: WORDS.buttons[which], exact: true }).click();
  const dialog = page.getByRole('alertdialog', { name: TITLES[which](name) });
  if (which === 'suspend') {
    await dialog
      .getByRole('combobox', { name: WORDS.grounds })
      .selectOption({ label: WORDS.firstGround });
  }
  await dialog.getByRole('textbox', { name: WORDS.reason }).fill(reason);
  await dialog.getByRole('button', { name: WORDS.confirm[which], exact: true }).click();
}

/** An officer made by the real flows: created by one administrator, approved by the other, set up from the link the worker captured (and an authenticator enrolled where the role needs one). */
async function makeAdministrators(
  { page, context }: JourneyContext,
  world: World,
  people: readonly PersonState[],
): Promise<void> {
  const ada = world.person('ada');
  const bola = world.person('bola');
  await signInAs(page, ada);
  for (const person of people) {
    await createProfile(page, { ...person.person, role: 'Platform Admin' });
  }
  await clearBrowser(context);
  await signInAs(page, bola);
  for (const person of people) {
    person.id = await approveProfile(page, person.person.fullName, person.person.workEmail);
  }
  await clearBrowser(context);
  for (const person of people) {
    await page.goto('/sign-in');
    await openLink(page, (await world.inbox.next({ to: person.person.workEmail })).link);
    expect(await setPassword(page, person.password)).toBe('authenticator');
    await enrolAuthenticator(page, person);
    await clearBrowser(context);
  }
}

/** A person's own browser: the cookies it holds, kept so that the same browser can be put back later. */
async function keepBrowser(
  context: BrowserContext,
): Promise<Awaited<ReturnType<BrowserContext['cookies']>>> {
  return context.cookies();
}

async function walk(journey: JourneyContext): Promise<void> {
  const { page, context, stack } = journey;
  const world = worldOf(stack);
  const database = stack.database.name;
  const mara = world.person(MARA);
  const sam = world.person(SAM);
  const ama = world.person(AMA);
  const sena = world.person(SENA);
  const ada = world.person('ada');
  const bola = world.person('bola');

  // ---- 1. Mara has a live session on a browser of her own; Sam suspends her, with one of the four grounds and a reason. ---------------------------------------------------------------------
  await signInAs(page, mara);
  const maraBrowser = await keepBrowser(context);
  await clearBrowser(context);

  await signInAs(page, sam);
  await openRecord(page, mara);
  await act(page, mara, 'suspend', 'Shared a credential with a colleague.');
  await expect(page.getByText(DONE.suspended(mara.person.fullName))).toBeVisible();
  // The session ended in the act, with the act's own reason; the credential and the record are untouched.
  expect((await sessionsOf(database, mara)).at(-1)).toEqual({ live: false, reason: 'SUSPENDED' });
  expect(await codesOf(database, mara)).toContain('staff.identity.suspended');
  const suspended = await fromPage(page, 'GET', `/api/v1/staff-identities/${mara.id ?? ''}`);
  expect((suspended.body as { status: string }).status).toBe('SUSPENDED');
  await clearBrowser(context);

  // Her next page is the sign-in page, and her right password is refused as a wrong one is.
  await context.addCookies(maraBrowser);
  await page.goto('/');
  await expect(page).toHaveURL(/\/sign-in$/);
  await clearBrowser(context);
  await goToSignIn(page);
  await submitPassword(page, mara.person.workEmail, mara.password);
  await expect(page.getByText('The email or password is not correct.')).toBeVisible();

  // ---- Sam reactivates her with a reason: no session is restored, and she signs in afresh. -----------------------------------------------------------------------------------------------
  await signInAs(page, sam);
  await openRecord(page, mara);
  await act(page, mara, 'reactivate', 'Cleared by the hub manager.');
  await expect(page.getByText(DONE.active(mara.person.fullName))).toBeVisible();
  expect((await sessionsOf(database, mara)).filter((session) => session.live)).toEqual([]);
  expect(await codesOf(database, mara)).toContain('staff.identity.reactivated');
  await clearBrowser(context);
  await signInAs(page, mara);
  expect((await sessionsOf(database, mara)).filter((session) => session.live)).toHaveLength(1);
  await clearBrowser(context);

  // ---- 2. Sam cannot suspend a Senior Ops: the refusal is told in words; a Platform Admin can, and lifts it. ---------------------------------------------------------------------------
  await signInAs(page, sam);
  await openRecord(page, ama);
  await act(page, ama, 'suspend', 'Under review.');
  await expect(page.getByText(REFUSED.higherAuthority)).toBeVisible();
  expect(
    (await fromPage(page, 'GET', `/api/v1/staff-identities/${ama.id ?? ''}`)).body,
  ).toMatchObject({ status: 'ACTIVE' });
  await clearBrowser(context);

  await signInAs(page, ada);
  await openRecord(page, ama);
  await act(page, ama, 'suspend', 'Under review.');
  await expect(page.getByText(DONE.suspended(ama.person.fullName))).toBeVisible();
  await act(page, ama, 'reactivate', 'The review is finished.');
  await expect(page.getByText(DONE.active(ama.person.fullName))).toBeVisible();
  await clearBrowser(context);

  // ---- 3. A remembered browser does not survive a suspension. --------------------------------------------------------------------------------------------------------------------------
  await signInRemembering(page, sena);
  const rememberedBrowser = await keepBrowser(context);
  await clearBrowser(context);
  expect(
    (await observe<{ valid: boolean }>(database, 'trusted-browsers', sena.person.workEmail)).map(
      (row) => row.valid,
    ),
  ).toContain(true);

  await signInAs(page, ada);
  await openRecord(page, sena);
  await act(page, sena, 'suspend', 'Left a session open on a shared machine.');
  await expect(page.getByText(DONE.suspended(sena.person.fullName))).toBeVisible();
  expect(
    (
      await observe<{ valid: boolean; cause: string | null }>(
        database,
        'trusted-browsers',
        sena.person.workEmail,
      )
    ).filter((row) => row.valid),
  ).toEqual([]);
  expect(
    (
      await observe<{ cause: string | null }>(database, 'trusted-browsers', sena.person.workEmail)
    ).map((row) => row.cause),
  ).toContain('SUSPENDED');
  await act(page, sena, 'reactivate', 'Cleared by the security lead.');
  await expect(page.getByText(DONE.active(sena.person.fullName))).toBeVisible();
  await clearBrowser(context);

  // The browser Sena remembered is put back: the password alone no longer signs her in, and the code is asked for as on any other browser.
  await context.addCookies(rememberedBrowser);
  await goToSignIn(page);
  await submitPassword(page, sena.person.workEmail, sena.password);
  await expectCodeStep(page);
  await submitCode(page, (await sena.authenticator?.next()) ?? '000000');
  await expect(page.getByRole('main')).toBeVisible();
  await clearBrowser(context);

  // ---- 4. Sam offboards Mara, who asked for a recovery link and holds a session: everything ends in the act, and the record stays. ----------------------------------------------------
  await signInAs(page, mara);
  const maraSession = await keepBrowser(context);
  await clearBrowser(context);
  await goToSignIn(page);
  await page.getByRole('link', { name: 'Forgot your password?' }).click();
  await expectHeading(page, 'Recover your password');
  await page.getByLabel('Work email').fill(mara.person.workEmail);
  await page.getByRole('button', { name: 'Send recovery link' }).click();
  await expectHeading(page, 'Check your email');
  const link = await world.inbox.next({ to: mara.person.workEmail });

  await signInAs(page, sam);
  await openRecord(page, mara);
  await act(page, mara, 'offboard', 'Left the company on Friday.');
  await expect(page.getByText(DONE.offboarded(mara.person.fullName))).toBeVisible();
  expect((await sessionsOf(database, mara)).at(-1)).toEqual({ live: false, reason: 'OFFBOARDED' });
  expect(await codesOf(database, mara)).toContain('staff.identity.offboarded');
  // No act is offered to an offboarded person, and the record stays readable.
  for (const name of Object.values(WORDS.buttons)) {
    await expect(page.getByRole('button', { name, exact: true })).toHaveCount(0);
  }
  expect(
    (await fromPage(page, 'GET', `/api/v1/staff-identities/${mara.id ?? ''}`)).body,
  ).toMatchObject({ status: 'OFFBOARDED' });
  await clearBrowser(context);

  // The link that was already in the inbox is dead. The page checks it when it opens (AC-SLICE-000-142) and says so: it never offers the form. The same token sent to the completion itself is refused as the one link that cannot be used.
  const attempted = `${mara.password} again`;
  const dead = new URLSearchParams(new URL(link.link.reveal()).hash.slice(1)).get('token') ?? '';
  await openLink(page, link.link);
  await expectHeading(page, 'This link cannot be used');
  await expect(page.getByLabel('New password')).toHaveCount(0);
  const refused = await fromPage(page, 'POST', '/api/v1/auth/recovery/complete', {
    body: { token: dead, new_credential: attempted },
  });
  expect(refused.status).toBe(422);
  expect(refused.body).toMatchObject({ code: 'RECOVERY_TOKEN_INVALID' });
  await clearBrowser(context);
  // Her sessions are over, and she cannot sign in: neither with the password she had nor with the one the dead link was given.
  await context.addCookies(maraSession);
  await page.goto('/');
  await expect(page).toHaveURL(/\/sign-in$/);
  await clearBrowser(context);
  for (const password of [mara.password, attempted]) {
    await goToSignIn(page);
    await submitPassword(page, mara.person.workEmail, password);
    await expect(page.getByText('The email or password is not correct.')).toBeVisible();
  }

  // ---- 5. The retirement of a bootstrap administrator. ---------------------------------------------------------------------------------------------------------------------------------
  // With no successor at all, Bola's attempt to retire Ada is refused, naming the first condition, and nothing is written.
  await signInAs(page, bola);
  await openRecord(page, ada);
  await act(page, ada, 'offboard', 'Retired against its successors.');
  await expect(page.getByText(REFUSED.retiring)).toBeVisible();
  await expect(page.getByText(REFUSED.notApproved)).toBeVisible();
  expect(await codesOf(database, ada)).not.toContain('auth.bootstrap.succeeded');
  await clearBrowser(context);

  // Two Platform Admins are made by the real flows, and have each set a password and an authenticator, but have not signed in: the refusal now names that condition.
  const tess = introduce(world, 'tess.admin', 'Tess Admin');
  const uri = introduce(world, 'uri.admin', 'Uri Admin');
  await makeAdministrators(journey, world, [tess, uri]);

  await signInAs(page, bola);
  await openRecord(page, ada);
  await act(page, ada, 'offboard', 'Retired against its successors.');
  await expect(page.getByText(REFUSED.noSignIn)).toBeVisible();
  // Nothing was written: Ada is as active as before, and no retirement was recorded.
  expect(
    (await fromPage(page, 'GET', `/api/v1/staff-identities/${ada.id ?? ''}`)).body,
  ).toMatchObject({ status: 'ACTIVE' });
  expect(await codesOf(database, ada)).not.toContain('auth.bootstrap.succeeded');
  await clearBrowser(context);

  // Both sign in, and the first bootstrap administrator is retired.
  await signInWithAuthenticator(page, tess);
  await clearBrowser(context);
  await signInWithAuthenticator(page, uri);
  await clearBrowser(context);
  await signInAs(page, bola);
  await openRecord(page, ada);
  await act(page, ada, 'offboard', 'Retired against its successors.');
  await expect(page.getByText(DONE.offboarded(ada.person.fullName))).toBeVisible();
  expect(await retirements(database, ada)).toBe(1);
  await clearBrowser(context);

  // The other is retired against the same two successors, by one of them: the condition is not multiplied by the number retired.
  await signInAs(page, tess);
  await openRecord(page, bola);
  await act(page, bola, 'offboard', 'Retired against its successors.');
  await expect(page.getByText(DONE.offboarded(bola.person.fullName))).toBeVisible();
  // One event for each identity retired, and none again: Ada's is Ada's alone; Tess is the actor of Bola's alone; Bola is the actor of Ada's and the object of his own.
  expect(await retirements(database, ada)).toBe(1);
  expect(await retirements(database, tess)).toBe(1);
  expect(await retirements(database, bola)).toBe(2);
  // Neither record is deleted: both are readable, as offboarded.
  for (const retired of [ada, bola]) {
    const read = await fromPage(page, 'GET', `/api/v1/staff-identities/${retired.id ?? ''}`);
    expect([read.status, (read.body as { status: string }).status]).toEqual([200, 'OFFBOARDED']);
  }
  // The journeys that come after are made by the administrators who can still sign in (`administratorsOf`).
  world.retired.add('ada');
  world.retired.add('bola');
  await clearBrowser(context);
}
