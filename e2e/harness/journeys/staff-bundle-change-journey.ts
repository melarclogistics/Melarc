import { expect, type Locator, type Page } from '@playwright/test';

import { observe } from '../database.ts';
import {
  approveProfile,
  createProfile,
  enrolAuthenticator,
  openProfile,
  signInAs,
} from './actions.ts';
import {
  clearBrowser,
  expectLanding,
  fromPage,
  goToSignIn,
  openLink,
  setPassword,
  submitPassword,
} from './pages.ts';
import type { JourneyContext } from './staff-journeys.ts';
import { introduce, worldOf, type PersonState, type World } from './world.ts';

/**
 * SLICE-009, Milestone D (S9.30; `AC-STAFFADM-16`, `-17`, `-18`, `-19`, `-20`, `-21`, `-23` and `-24`, with the races of `-15` against an approval held in `alone/bundle-change-concurrency.db.test.ts`): a staff member's role changed through the real Ops screens, the real API and a real database. **No part of it uses the API
 * handset test kit** (that is a rider's, and a staff member is a browser): every act is an officer's, in a browser, and what no screen shows (whether a session is live and why it ended, the audit event's code) is read through the closed observations `sessions` and `audit-codes`.
 *
 * **Journey one, a change of role that no privileged role touches.** A Senior Ops of the hub proposes that an Ops Staff member (*Lena Ledger*, who holds a live session in a browser of her own) becomes Finance/Reconciliation: **nothing changes** (her role, her version and her session are
 * as they were, a second proposal is refused, the open one is shown with from what to what, why, who proposed it and what approving it does). **The proposer cannot decide it**, and the refusal is told in words and changes nothing. A person outside the officer's hubs is not reached by the
 * history, the proposal or the decision (*Olu Outside*, made with no primary hub: a profile made without choosing one is given the maker's hub when the maker has only one). **Another Senior Ops of the hub approves it**: the role changes, **every session of Lena ends as `AUTHORITY_CHANGED` in the act**, the event is written, the next page of her old browser is the sign-in page, a retry changes nothing more, and the
 * history names both officers, both roles and the reason. She signs in afresh.
 *
 * **Journey two, the privileged roles, both ways.** *Kwame Keeper* is a Senior Ops with an authenticator and a live session; *Nora Notes* is an Ops Staff member with a password, **no authenticator** and a live session. **A role that needs an authenticator is given only to a person who holds one** (the review of 6 December 2026, finding 1): a
 * Senior Ops proposes to take Kwame down to Ops Staff, and **the raise of Nora to Senior Ops is refused in words that point to the link to a first authenticator, and nothing is proposed** (no change, her role and her session as they were); the Senior Ops proposes Nora to Finance/Reconciliation instead, which needs no authenticator.
 * **Another Senior Ops is refused the demotion of Kwame, in words**, since a role that needs a Platform Admin is on its side, and nothing changes. A Platform Admin opens the decision on Kwame's change, **another tab of hers approves it**, and her confirmation is refused as a profile that changed: the page says so with *Reload*, offers no act until the record **and** the history are
 * read again, and shows Kwame down to Ops Staff, signed out of his privileged session once. **A change that moved under a decision is read again before anything is decided.** Kwame signs in as Ops Staff with his password alone, though his authenticator is still set up. **The way back**: a Senior Ops proposes Kwame's return to Senior Ops, the Platform Admin refuses it (nothing changes, the session stays, the proposal stays in the history
 * as refused), then **proposes it again and decides it herself** (the exception of the maker-checker rule: a Platform Admin may decide their own proposal), which **signs Kwame out of the session he held as Ops Staff**. His old browser is the sign-in page; **he signs in afresh with his password and the code of the authenticator he already holds**, and **acts in the new role**: he approves Nora's change to
 * Finance/Reconciliation, which an Ops Staff member cannot do, and Nora's old browser is the sign-in page and her password alone signs her in again. **The link to a first authenticator (D-09-22)**: the Senior Ops of her hub sends Nora the link from her profile (nothing else about her changes); she opens
 * it from her email, a wrong password is refused with the link still usable, **her own password begins the set-up and a code from its key proves it**, and her session is as it was. Then the raise she was refused is given: the Senior Ops proposes Senior Ops, a Platform Admin decides it,
 * which ends her session, and **she signs in with her password and a code of the authenticator she set up herself**.
 *
 * **Where it stands in for the real path.** (1) The officers are made by the two Platform Admins through the real screens, as the standing journeys' are. (2) **"Another tab of hers" is a request the page itself makes** (`fromPage`, with the session's cookies and CSRF token), because one browser
 * holds one session and a second officer would need a second browser: the act is the real operation, on the version the page read. (3) The old session of a person is a browser's cookies kept and put back, as the standing journeys do it.
 *
 * **The day.** Nothing here needs a run, so it runs on a Sunday as on any day. **The words the screens use were approved by the Product Owner on 6 December 2026 (D-09-17)**; they are named in one place below, so that changing one is a change here, in `staff-presentation.ts` and in `staff-copy.ts`.
 */
const HUB = 'Accra';
const SAM = 'sam.senior';
const AMA = 'ama.accra';
const TESS = 'tess.admin';
const URI = 'uri.admin';
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

const OPS_STAFF = 'Ops Staff';
const FINANCE = 'Finance/Reconciliation';
const SENIOR = 'Senior Ops';

/**
 * The words of the screens as they are drawn (`STAFF_AUTHORITY_WORDS` in `staff-presentation.ts` and `staff-copy.ts`; approved 6 December 2026, D-09-17): one table. A button of the panel and the button that confirms inside its dialog carry the same name, so the dialog's is looked for inside the
 * dialog. A field is found by the start of its name, which the screen ends with *(required)*.
 */
const WORDS = {
  panel: 'Authority',
  buttons: { propose: 'Propose a new role', approve: 'Approve change', refuse: 'Refuse change' },
  confirm: { propose: 'Propose change', approve: 'Approve change', refuse: 'Refuse change' },
  titles: {
    propose: (name: string): string => `Propose a new role for ${name}?`,
    approve: (name: string): string => `Approve the change of role for ${name}?`,
    refuse: (name: string): string => `Refuse the change of role for ${name}?`,
  },
  newRole: /^New role/,
  reason: /^Reason/,
  note: /^Note/,
  roleNow: 'Role now',
  awaiting: 'Awaiting a decision',
  history: 'History',
  historyList: (name: string): string => `Changes of role for ${name}, newest first`,
  empty: (name: string): string => `No change of role has been proposed for ${name}.`,
  fromTo: (from: string, to: string): string => `From ${from} to ${to}`,
  flagged: (role: string): string => `${role} (a Platform Admin decides)`,
  platformAdmin: 'A Platform Admin decides this change.',
  proposer:
    'You proposed this change. Another officer decides it, unless you are a Platform Admin.',
  signsOut: (name: string): string =>
    `Approving it signs ${name} out of every session, and they sign in again with the new role. Refusing it changes nothing.`,
  approves: (name: string, to: string): string =>
    `${name} gets the role ${to} now and is signed out of every session.`,
} as const;

/** What each act says once it is done: the notice drawn in the panel. */
const DONE = {
  proposed: (name: string, to: string): string =>
    `A change of role to ${to} is proposed for ${name}. Nothing changes until it is approved.`,
  approved: (name: string, to: string): string =>
    `${name} now has the role ${to} and is signed out of every session.`,
  refused: (name: string): string => `The change of role for ${name} is refused. Nothing changed.`,
};

/**
 * The link to a first authenticator (D-09-22): the act on the profile, its page and dialog, and the page the person opens from the email. words the Product Owner approved on 8 December 2026,
 * named here, in `StaffMfaEnrolPage.tsx`, `SetupAuthenticatorPage.tsx`, `SetupMfaCompletePage.tsx`, `problem-copy.ts` and the reason of the seed.
 */
const FIRST = {
  act: 'Send authenticator link',
  send: 'Send link',
  question: (name: string): string => `Send ${name} a link to set up an authenticator?`,
  reason: 'A role that needs an authenticator is planned',
  sent: 'Link sent',
  heading: 'Set up your authenticator',
  begin: 'Begin set-up',
  wrongPassword: 'The password is not correct.',
  signsInAsNow: /^You sign in as you do now, with your email and password\./,
} as const;

/** The refusals, in plain words (never a role's key). */
const REFUSED = {
  ownProposal: 'You proposed this change, so another officer decides it. Nothing was changed.',
  platformAdmin: 'This change involves a role that needs a Platform Admin to decide it.',
  changed: 'This profile changed. Nothing was changed: reload it, then choose again.',
  noAuthenticator:
    'This person has no authenticator set up, so they can’t be given a role that needs one. Send them an authenticator link from their profile first. Nothing was changed.',
} as const;

interface Made {
  readonly person: PersonState;
  readonly role: string;
  /** The label of the hub chosen on the form: the hub of the journeys unless another is named (*No primary hub* is the form's own label for none). */
  readonly hub?: string;
  /** Whether the person sets a password from the link they are sent (the default): a person who only has to exist, and be outside a hub, does not. */
  readonly setsUp?: boolean;
}

interface Change {
  readonly id: string;
  readonly state: string;
}

const record = (person: PersonState): string => `/api/v1/staff-identities/${person.id ?? ''}`;

/** A person's sessions, oldest first: whether each is live, and the reason it ended. */
const sessionsOf = (database: string, person: PersonState) =>
  observe<{ live: boolean; reason: string | null }>(database, 'sessions', person.person.workEmail);
const liveSessions = async (database: string, person: PersonState): Promise<number> =>
  (await sessionsOf(database, person)).filter((session) => session.live).length;
/** The events that name a person as their actor or their object, by code, oldest first. */
const codesOf = async (database: string, person: PersonState): Promise<string[]> =>
  (await observe<{ code: string }>(database, 'audit-codes', person.person.workEmail)).map(
    (row) => row.code,
  );
const countOf = (codes: readonly string[], code: string): number =>
  codes.filter((each) => each === code).length;

/** What a journey says when a step fails: the page's own words beside the error. */
async function told(journey: JourneyContext, walk: () => Promise<void>): Promise<void> {
  try {
    await walk();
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

// ---- The panel, as an officer meets it. ----------------------------------------------------------------------------------------------------------------------------------------------------

const authority = (page: Page): Locator =>
  page.getByRole('region', { name: WORDS.panel, exact: true });
/** The fact of the role the person holds now. */
const roleNow = (page: Page): Locator =>
  authority(page)
    .locator('dt', { hasText: WORDS.roleNow })
    .locator('xpath=following-sibling::dd[1]');
/** The one change awaiting a decision, as the panel draws it. */
const awaiting = (page: Page): Locator =>
  authority(page).locator('section', {
    has: page.getByRole('heading', { level: 3, name: WORDS.awaiting }),
  });
const actOf = (page: Page, act: 'propose' | 'approve' | 'refuse'): Locator =>
  authority(page).getByRole('button', { name: WORDS.buttons[act], exact: true });
const dialogOf = (page: Page, title: string): Locator =>
  page.getByRole('alertdialog', { name: title });
/** The newest entry of the history. */
const newest = (page: Page, person: PersonState): Locator =>
  authority(page)
    .getByRole('list', { name: WORDS.historyList(person.person.fullName) })
    .getByRole('listitem')
    .first();

/** The record of a person, opened from the list as an officer finds it, with its *Authority* panel and the history it draws beside its acts. */
async function openRecord(page: Page, person: PersonState): Promise<void> {
  person.id = await openProfile(page, person.person.fullName);
  expect(person.id).toMatch(UUID);
  await expect(authority(page)).toBeVisible();
  await expect(authority(page).getByRole('heading', { name: WORDS.history })).toBeVisible();
}

/** *Propose a new role*: its button, the dialog it opens (named for the person), the role (one a Platform Admin decides says so in its option), the reason of the catalogue and the confirming button, found inside the dialog by exact name. */
async function propose(
  page: Page,
  person: PersonState,
  role: string,
  reason: string,
  flagged = false,
): Promise<void> {
  await actOf(page, 'propose').click();
  const dialog = dialogOf(page, WORDS.titles.propose(person.person.fullName));
  await dialog
    .getByRole('combobox', { name: WORDS.newRole })
    .selectOption({ label: flagged ? WORDS.flagged(role) : role });
  await dialog.getByRole('combobox', { name: WORDS.reason }).selectOption({ label: reason });
  await dialog.getByRole('button', { name: WORDS.confirm.propose, exact: true }).click();
}

/** The decision's dialog, opened from the panel: the act the officer meant, named for the person. */
async function openDecision(
  page: Page,
  person: PersonState,
  act: 'approve' | 'refuse',
): Promise<Locator> {
  await actOf(page, act).click();
  const dialog = dialogOf(page, WORDS.titles[act](person.person.fullName));
  await expect(dialog).toBeVisible();
  return dialog;
}

const confirmIn = (dialog: Locator, act: 'approve' | 'refuse'): Promise<void> =>
  dialog.getByRole('button', { name: WORDS.confirm[act], exact: true }).click();

/** The changes of a person, newest first, as the page itself reads them. */
async function changesOf(page: Page, person: PersonState): Promise<Change[]> {
  const read = await fromPage(page, 'GET', `${record(person)}/bundle-changes`);
  expect(read.status).toBe(200);
  return (read.body as { items: Change[] }).items;
}

/** An officer's decision sent by the page itself, as a second tab of the same officer would send it: the version read now, the change named. */
async function decideFromAnotherTab(
  page: Page,
  person: PersonState,
  changeId: string,
  approved: boolean,
): Promise<number> {
  const read = await fromPage(page, 'GET', record(person));
  const sent = await fromPage(page, 'POST', `${record(person)}/bundle/approve`, {
    body: { bundle_change_id: changeId, approved },
    headers: { 'if-match': read.etag ?? '' },
  });
  return sent.status;
}

/** Officers made by the real flows: created by one Platform Admin, approved by the other, set up from the link the worker captured (and an authenticator enrolled where the role needs one). The two administrators are the two the earlier journeys left. */
async function makePeople(
  { page, context }: JourneyContext,
  world: World,
  people: readonly Made[],
): Promise<void> {
  await signInAs(page, world.person(TESS));
  for (const { person, role, hub } of people) {
    await createProfile(page, { ...person.person, role, hub: hub ?? HUB });
  }
  await clearBrowser(context);
  await signInAs(page, world.person(URI));
  for (const { person } of people) {
    person.id = await approveProfile(page, person.person.fullName, person.person.workEmail);
  }
  await clearBrowser(context);
  for (const { person, setsUp } of people) {
    if (setsUp === false) continue;
    // A link is read from its fragment once by the page that opens it: the page the last one left is left first, so that the next link opens a page of its own.
    await page.goto('/sign-in');
    await openLink(page, (await world.inbox.next({ to: person.person.workEmail })).link);
    if ((await setPassword(page, person.password)) === 'authenticator') {
      await enrolAuthenticator(page, person);
    }
    await clearBrowser(context);
  }
}

// ---- Journey one. ------------------------------------------------------------------------------------------------------------------------------------------------------------------------

export async function staffBundleChange(journey: JourneyContext): Promise<void> {
  await told(journey, () => walkProposalAndApproval(journey));
}

async function walkProposalAndApproval(journey: JourneyContext): Promise<void> {
  const { page, context, stack } = journey;
  const world = worldOf(stack);
  const database = stack.database.name;
  const sam = world.person(SAM);
  const ama = world.person(AMA);
  const lena = introduce(world, 'lena.ledger', 'Lena Ledger');
  const olu = introduce(world, 'olu.outside', 'Olu Outside');
  const name = lena.person.fullName;
  await makePeople(journey, world, [
    { person: lena, role: OPS_STAFF },
    { person: olu, role: OPS_STAFF, hub: 'No primary hub', setsUp: false },
  ]);

  // Lena signs in, and keeps the browser she signed in on.
  await signInAs(page, lena);
  const lenaBrowser = await context.cookies();
  await clearBrowser(context);
  expect(await liveSessions(database, lena)).toBe(1);

  // ---- 1. Sam proposes: nothing changes (AC-STAFFADM-16), one is open at a time (-17), a person outside his hub is not reached (-23), the proposer cannot decide (-18). ----------------
  await signInAs(page, sam);
  await openRecord(page, lena);
  // The panel names the role she holds now, says that nothing was ever proposed, and offers the proposal and no decision.
  await expect(roleNow(page)).toHaveText(OPS_STAFF);
  await expect(authority(page).getByText(WORDS.empty(name))).toBeVisible();
  await expect(actOf(page, 'propose')).toBeVisible();
  await expect(actOf(page, 'approve')).toHaveCount(0);
  const before = await fromPage(page, 'GET', record(lena));
  expect(before.status).toBe(200);
  const held = (before.body as { role_bundle_id: string }).role_bundle_id;
  const roles = (await fromPage(page, 'GET', '/api/v1/staff-role-bundles/assignable')).body as {
    items: { id: string; name: string }[];
  };
  const financeId = roles.items.find((role) => role.name === FINANCE)?.id ?? '';
  expect(financeId).toMatch(UUID);

  // A person with no hub (Olu) is outside the hubs Sam works in: the record, the history, a proposal and a decision are all refused, and nothing is written.
  const outside = record(olu);
  expect((await fromPage(page, 'GET', outside)).status).not.toBe(200);
  expect([403, 404]).toContain((await fromPage(page, 'GET', `${outside}/bundle-changes`)).status);
  const proposalBody = { to_role_bundle_id: financeId, reason_code: 'ROLE_CHANGE' };
  expect([403, 404]).toContain(
    (
      await fromPage(page, 'POST', `${outside}/bundle`, {
        body: proposalBody,
        headers: { 'if-match': before.etag ?? '' },
      })
    ).status,
  );
  expect([403, 404]).toContain(
    (
      await fromPage(page, 'POST', `${outside}/bundle/approve`, {
        body: { bundle_change_id: '0f000000-0000-4000-8000-000000000001', approved: true },
        headers: { 'if-match': before.etag ?? '' },
      })
    ).status,
  );

  // The proposal, with one reason of the catalogue.
  await propose(page, lena, FINANCE, 'Role change');
  await expect(page.getByText(DONE.proposed(name, FINANCE))).toBeVisible();
  // The change awaiting a decision: from what to what, why, who proposed it, and what approving it does. Her role is still the one she holds.
  await expect(awaiting(page)).toContainText(WORDS.fromTo(OPS_STAFF, FINANCE));
  await expect(awaiting(page)).toContainText('Role change');
  await expect(awaiting(page)).toContainText(sam.person.fullName);
  await expect(awaiting(page)).toContainText(WORDS.signsOut(name));
  await expect(awaiting(page)).toContainText(WORDS.proposer);
  await expect(roleNow(page)).toHaveText(OPS_STAFF);
  await expect(actOf(page, 'propose')).toHaveCount(0);

  // Nothing changed: her bundle, her version and her session are as they were, and the request was recorded once (the attempt on a person outside his hub wrote nothing).
  const after = await fromPage(page, 'GET', record(lena));
  expect(after.etag).toBe(before.etag);
  expect((after.body as { role_bundle_id: string }).role_bundle_id).toBe(held);
  expect(await sessionsOf(database, lena)).toEqual([{ live: true, reason: null }]);
  expect(countOf(await codesOf(database, sam), 'permission.bundle.assign_requested')).toBe(1);
  // A second proposal while one is open is refused, whatever its words.
  const [open] = (await changesOf(page, lena)).filter((change) => change.state === 'PROPOSED');
  expect(open?.id).toMatch(UUID);
  const duplicate = await fromPage(page, 'POST', `${record(lena)}/bundle`, {
    body: proposalBody,
    headers: { 'if-match': after.etag ?? '' },
  });
  expect([duplicate.status, (duplicate.body as { code?: string }).code]).toEqual([
    409,
    'STATE_CONFLICT',
  ]);

  // The proposer is offered the decision as a maker is, and the server refuses it in words: nothing changes.
  let dialog = await openDecision(page, lena, 'approve');
  await expect(dialog).toContainText(WORDS.fromTo(OPS_STAFF, FINANCE));
  await confirmIn(dialog, 'approve');
  await expect(dialog.getByText(REFUSED.ownProposal)).toBeVisible();
  await dialog.getByRole('button', { name: 'Cancel' }).click();
  expect((await fromPage(page, 'GET', record(lena))).etag).toBe(before.etag);
  expect(await sessionsOf(database, lena)).toEqual([{ live: true, reason: null }]);
  expect(await codesOf(database, sam)).not.toContain('permission.bundle.assigned');
  await clearBrowser(context);

  // ---- 2. Ama approves (AC-STAFFADM-18, -19): the role changes and every session of Lena ends in the act. ----------------------------------------------------------------------------
  await signInAs(page, ama);
  await openRecord(page, lena);
  await expect(authority(page).getByText(WORDS.proposer)).toHaveCount(0);
  const assignedBefore = countOf(await codesOf(database, ama), 'permission.bundle.assigned');
  const revokedBefore = countOf(await codesOf(database, ama), 'auth.session.authority_revoked');
  dialog = await openDecision(page, lena, 'approve');
  // The dialog restates the exact change and says what approving it does.
  await expect(dialog).toContainText(WORDS.fromTo(OPS_STAFF, FINANCE));
  await expect(dialog).toContainText('Role change');
  await expect(dialog).toContainText(sam.person.fullName);
  await expect(dialog).toContainText(WORDS.approves(name, FINANCE));
  await confirmIn(dialog, 'approve');
  await expect(page.getByText(DONE.approved(name, FINANCE))).toBeVisible();

  // The record and its history say it: the role she holds, the change decided with both officers, nothing awaiting a decision, and a new proposal possible.
  await expect(roleNow(page)).toHaveText(FINANCE);
  await expect(
    authority(page).getByRole('heading', { level: 3, name: WORDS.awaiting }),
  ).toHaveCount(0);
  await expect(newest(page, lena)).toContainText('Approved');
  await expect(newest(page, lena)).toContainText(WORDS.fromTo(OPS_STAFF, FINANCE));
  await expect(newest(page, lena)).toContainText('Role change');
  await expect(newest(page, lena)).toContainText(sam.person.fullName);
  await expect(newest(page, lena)).toContainText(ama.person.fullName);
  await expect(actOf(page, 'propose')).toBeVisible();

  // Her session ended in the act, with the act's own reason, and the events were written: the approval and the session it ended.
  expect(await sessionsOf(database, lena)).toEqual([{ live: false, reason: 'AUTHORITY_CHANGED' }]);
  const codes = await codesOf(database, ama);
  expect(countOf(codes, 'permission.bundle.assigned')).toBe(assignedBefore + 1);
  expect(countOf(codes, 'auth.session.authority_revoked')).toBe(revokedBefore + 1);
  const read = await fromPage(page, 'GET', record(lena));
  expect((read.body as { role_bundle_id: string }).role_bundle_id).toBe(financeId);

  // A retry cannot apply it twice: the change is decided, so the same request is a conflict and ends and writes nothing more.
  const retried = await fromPage(page, 'POST', `${record(lena)}/bundle/approve`, {
    body: { bundle_change_id: open?.id, approved: true },
    headers: { 'if-match': read.etag ?? '' },
  });
  expect([retried.status, (retried.body as { code?: string }).code]).toEqual([
    409,
    'STATE_CONFLICT',
  ]);
  expect(await sessionsOf(database, lena)).toEqual([{ live: false, reason: 'AUTHORITY_CHANGED' }]);
  expect(countOf(await codesOf(database, ama), 'permission.bundle.assigned')).toBe(
    assignedBefore + 1,
  );
  await clearBrowser(context);

  // ---- 3. Her old browser is the sign-in page, and she signs in afresh. -----------------------------------------------------------------------------------------------------------------
  await context.addCookies(lenaBrowser);
  await page.goto('/');
  await expect(page).toHaveURL(/\/sign-in$/);
  await clearBrowser(context);
  await signInAs(page, lena);
  expect(await sessionsOf(database, lena)).toEqual([
    { live: false, reason: 'AUTHORITY_CHANGED' },
    { live: true, reason: null },
  ]);
  await clearBrowser(context);
}

// ---- Journey two. ------------------------------------------------------------------------------------------------------------------------------------------------------------------------

export async function staffPrivilegedBundleChange(journey: JourneyContext): Promise<void> {
  await told(journey, () => walkPrivilegedChanges(journey));
}

async function walkPrivilegedChanges(journey: JourneyContext): Promise<void> {
  const { page, context, stack } = journey;
  const world = worldOf(stack);
  const database = stack.database.name;
  const sam = world.person(SAM);
  const ama = world.person(AMA);
  const tess = world.person(TESS);
  const kwame = introduce(world, 'kwame.keeper', 'Kwame Keeper');
  const nora = introduce(world, 'nora.notes', 'Nora Notes');
  await makePeople(journey, world, [
    { person: kwame, role: SENIOR },
    { person: nora, role: OPS_STAFF },
  ]);

  // Each of them holds a live session in a browser of their own.
  await signInAs(page, kwame);
  const kwameBrowser = await context.cookies();
  await clearBrowser(context);
  await signInAs(page, nora);
  const noraBrowser = await context.cookies();
  await clearBrowser(context);
  expect(await liveSessions(database, kwame)).toBe(1);
  expect(await liveSessions(database, nora)).toBe(1);

  // ---- 1. Sam proposes: a Senior Ops proposes within his hub, and the screens say where a Platform Admin decides (AC-STAFFADM-20). -------------------------------------------------
  await signInAs(page, sam);
  await openRecord(page, kwame);
  await expect(roleNow(page)).toHaveText(SENIOR);
  await propose(page, kwame, OPS_STAFF, 'Access reduction');
  await expect(page.getByText(DONE.proposed(kwame.person.fullName, OPS_STAFF))).toBeVisible();
  // The role he holds is a role a Platform Admin decides, so the change is one: told by the flag of the role and not by its name.
  await expect(awaiting(page)).toContainText(WORDS.fromTo(SENIOR, OPS_STAFF));
  await expect(awaiting(page)).toContainText(WORDS.platformAdmin);

  // The raise of Nora to Senior Ops is refused, in words, **before anything is written** (finding 1 of the review of 6 December 2026): she has a password and no authenticator, so the role would end her session and leave her a second step she cannot take.
  // The words point to the act that mends it, the link to a first authenticator (D-09-22, step 8). No change is proposed, her role and her session are as they were, and the panel is as it was.
  await openRecord(page, nora);
  await expect(roleNow(page)).toHaveText(OPS_STAFF);
  await propose(page, nora, SENIOR, 'Role change', true);
  const refusedRaise = dialogOf(page, WORDS.titles.propose(nora.person.fullName));
  await expect(refusedRaise.getByText(REFUSED.noAuthenticator)).toBeVisible();
  await refusedRaise.getByRole('button', { name: 'Cancel' }).click();
  await expect(awaiting(page)).toHaveCount(0);
  await expect(authority(page).getByText(WORDS.empty(nora.person.fullName))).toBeVisible();
  expect(await changesOf(page, nora)).toEqual([]);
  await expect(roleNow(page)).toHaveText(OPS_STAFF);
  await expect(actOf(page, 'propose')).toBeVisible();
  expect(await sessionsOf(database, nora)).toEqual([{ live: true, reason: null }]);

  // A role that needs no authenticator is proposed for her instead: Finance/Reconciliation, which no Platform Admin decides.
  await propose(page, nora, FINANCE, 'Role change');
  await expect(page.getByText(DONE.proposed(nora.person.fullName, FINANCE))).toBeVisible();
  await expect(awaiting(page)).toContainText(WORDS.fromTo(OPS_STAFF, FINANCE));
  await expect(awaiting(page)).not.toContainText(WORDS.platformAdmin);
  await clearBrowser(context);

  // ---- 2. Ama, a Senior Ops, is refused the demotion of Kwame, in words, and nothing changes (AC-STAFFADM-20, the role he holds is a role a Platform Admin decides). ---------------
  await signInAs(page, ama);
  // Ama approved Lena's change in the journey before this one: what she has approved is counted before, so that what this refusal leaves is what is counted after.
  const approvedBefore = countOf(await codesOf(database, ama), 'permission.bundle.assigned');
  await openRecord(page, kwame);
  await expect(roleNow(page)).toHaveText(SENIOR);
  let dialog = await openDecision(page, kwame, 'approve');
  await confirmIn(dialog, 'approve');
  await expect(dialog.getByText(REFUSED.platformAdmin)).toBeVisible();
  await dialog.getByRole('button', { name: 'Cancel' }).click();
  // The change is still awaiting a decision, the role is the one held, and the session is live.
  await expect(awaiting(page)).toBeVisible();
  await expect(roleNow(page)).toHaveText(SENIOR);
  expect(await sessionsOf(database, kwame)).toEqual([{ live: true, reason: null }]);
  expect(countOf(await codesOf(database, ama), 'permission.bundle.assigned')).toBe(approvedBefore);
  await clearBrowser(context);

  // ---- 3. Tess, a Platform Admin: a change that moved under a decision is read again before anything is decided. ------------------------------------------------------------------------
  await signInAs(page, tess);
  const assignedBefore = countOf(await codesOf(database, tess), 'permission.bundle.assigned');
  await openRecord(page, kwame);
  const [kwameChange] = (await changesOf(page, kwame)).filter(
    (change) => change.state === 'PROPOSED',
  );
  expect(kwameChange?.id).toMatch(UUID);
  dialog = await openDecision(page, kwame, 'approve');
  await expect(dialog).toContainText(WORDS.fromTo(SENIOR, OPS_STAFF));
  expect(await decideFromAnotherTab(page, kwame, kwameChange?.id ?? '', true)).toBe(200);
  await confirmIn(dialog, 'approve');
  await expect(dialog.getByText(REFUSED.changed)).toBeVisible();
  await dialog.getByRole('button', { name: 'Cancel' }).click();
  // The page says the profile changed, with Reload, and offers no act of the authority until the record and the history are read again.
  await expect(page.getByText(REFUSED.changed)).toBeVisible();
  await expect(actOf(page, 'approve')).toHaveCount(0);
  await expect(actOf(page, 'refuse')).toHaveCount(0);
  await expect(actOf(page, 'propose')).toHaveCount(0);
  await page.getByRole('button', { name: 'Reload', exact: true }).click();
  await expect(page.getByText(REFUSED.changed)).toHaveCount(0);
  await expect(roleNow(page)).toHaveText(OPS_STAFF);
  await expect(newest(page, kwame)).toContainText('Approved');
  await expect(actOf(page, 'propose')).toBeVisible();

  // Kwame was signed out of his privileged session once, and the second approval changed nothing: the event of the one approval is there, and no more.
  expect(await sessionsOf(database, kwame)).toEqual([{ live: false, reason: 'AUTHORITY_CHANGED' }]);
  expect(countOf(await codesOf(database, tess), 'permission.bundle.assigned')).toBe(
    assignedBefore + 1,
  );
  await clearBrowser(context);

  // ---- 4. What Kwame meets next. ----------------------------------------------------------------------------------------------------------------------------------------------------------
  // His old browser is the sign-in page. Ops Staff need no second step, so his password alone signs him in, though an authenticator is set up for him: a session of his as Ops Staff, which the way back below ends.
  await context.addCookies(kwameBrowser);
  await page.goto('/');
  await expect(page).toHaveURL(/\/sign-in$/);
  await clearBrowser(context);
  await goToSignIn(page);
  await submitPassword(page, kwame.person.workEmail, kwame.password);
  await expectLanding(page, kwame.person.fullName);
  const kwameAsOps = await context.cookies();
  await clearBrowser(context);
  expect(await sessionsOf(database, kwame)).toEqual([
    { live: false, reason: 'AUTHORITY_CHANGED' },
    { live: true, reason: null },
  ]);

  // ---- 5. The way back: Sam proposes Kwame's return to Senior Ops, Tess refuses it, then proposes it herself and decides it herself. --------------------------------------
  await signInAs(page, sam);
  await openRecord(page, kwame);
  await expect(roleNow(page)).toHaveText(OPS_STAFF);
  await propose(page, kwame, SENIOR, 'Role change', true);
  await expect(page.getByText(DONE.proposed(kwame.person.fullName, SENIOR))).toBeVisible();
  await expect(awaiting(page)).toContainText(WORDS.fromTo(OPS_STAFF, SENIOR));
  await expect(awaiting(page)).toContainText(WORDS.platformAdmin);
  await clearBrowser(context);

  await signInAs(page, tess);
  const refusedBefore = countOf(await codesOf(database, tess), 'permission.bundle.change_refused');
  // She refuses it: the change stays in the history as refused, his role and his session are as they were, and a new proposal may be made (AC-STAFFADM-21).
  await openRecord(page, kwame);
  dialog = await openDecision(page, kwame, 'refuse');
  await dialog
    .getByRole('textbox', { name: WORDS.note })
    .fill('Not needed on the rota this month.');
  await confirmIn(dialog, 'refuse');
  await expect(page.getByText(DONE.refused(kwame.person.fullName))).toBeVisible();
  await expect(roleNow(page)).toHaveText(OPS_STAFF);
  await expect(newest(page, kwame)).toContainText('Refused');
  await expect(newest(page, kwame)).toContainText(sam.person.fullName);
  await expect(newest(page, kwame)).toContainText(tess.person.fullName);
  await expect(actOf(page, 'propose')).toBeVisible();
  expect(await sessionsOf(database, kwame)).toEqual([
    { live: false, reason: 'AUTHORITY_CHANGED' },
    { live: true, reason: null },
  ]);
  expect(countOf(await codesOf(database, tess), 'permission.bundle.change_refused')).toBe(
    refusedBefore + 1,
  );

  // She proposes it herself and decides it herself: the exception of the maker-checker rule, which the panel says, and which signs Kwame out of the session he held as Ops Staff (AC-STAFFADM-18, -19, -20).
  await propose(page, kwame, SENIOR, 'Role change', true);
  await expect(page.getByText(DONE.proposed(kwame.person.fullName, SENIOR))).toBeVisible();
  await expect(awaiting(page)).toContainText(WORDS.proposer);
  dialog = await openDecision(page, kwame, 'approve');
  await confirmIn(dialog, 'approve');
  await expect(page.getByText(DONE.approved(kwame.person.fullName, SENIOR))).toBeVisible();
  await expect(roleNow(page)).toHaveText(SENIOR);
  expect(await sessionsOf(database, kwame)).toEqual([
    { live: false, reason: 'AUTHORITY_CHANGED' },
    { live: false, reason: 'AUTHORITY_CHANGED' },
  ]);
  expect(countOf(await codesOf(database, tess), 'permission.bundle.assigned')).toBe(
    assignedBefore + 2,
  );
  await clearBrowser(context);

  // ---- 6. Kwame, in the role he has been given again. -----------------------------------------------------------------------------------------------------------------------------------
  // The session he held as Ops Staff is dead: his old browser is the sign-in page.
  await context.addCookies(kwameAsOps);
  await page.goto('/');
  await expect(page).toHaveURL(/\/sign-in$/);
  await clearBrowser(context);
  // He signs in afresh through the two steps the role needs: his password, then the code of the authenticator he already holds (the one thing a person with no authenticator could not do).
  await signInAs(page, kwame);
  expect(await liveSessions(database, kwame)).toBe(1);
  // And acts in the role, which an Ops Staff member cannot: he approves the change of Nora to Finance/Reconciliation that Sam proposed, which ends her session.
  await openRecord(page, nora);
  await expect(roleNow(page)).toHaveText(OPS_STAFF);
  dialog = await openDecision(page, nora, 'approve');
  await expect(dialog).toContainText(WORDS.fromTo(OPS_STAFF, FINANCE));
  await confirmIn(dialog, 'approve');
  await expect(page.getByText(DONE.approved(nora.person.fullName, FINANCE))).toBeVisible();
  await expect(roleNow(page)).toHaveText(FINANCE);
  expect(await sessionsOf(database, nora)).toEqual([{ live: false, reason: 'AUTHORITY_CHANGED' }]);
  await clearBrowser(context);

  // ---- 7. What Nora meets next. -------------------------------------------------------------------------------------------------------------------------------------------------------------
  // Her old browser is the sign-in page too. Finance/Reconciliation is a role with no second step, so her password alone signs her in as it did.
  await context.addCookies(noraBrowser);
  await page.goto('/');
  await expect(page).toHaveURL(/\/sign-in$/);
  await clearBrowser(context);
  await goToSignIn(page);
  await submitPassword(page, nora.person.workEmail, nora.password);
  await expectLanding(page, nora.person.fullName);
  expect(await liveSessions(database, nora)).toBe(1);
  await clearBrowser(context);

  // ---- 8. The link to a first authenticator (D-09-22, AC-STAFFADM-26): Sam, a Senior Ops of Nora's hub, sends it from her profile, and nothing else about her changes. -----------------------------------
  await signInAs(page, sam);
  await openRecord(page, nora);
  await expect(roleNow(page)).toHaveText(FINANCE);
  await page.getByRole('link', { name: FIRST.act, exact: true }).click();
  await expect(page.getByRole('heading', { level: 1, name: FIRST.act })).toBeVisible();
  await page.getByRole('button', { name: FIRST.send, exact: true }).click();
  const sending = dialogOf(page, FIRST.question(nora.person.fullName));
  await sending.getByRole('combobox', { name: WORDS.reason }).selectOption({ label: FIRST.reason });
  await sending.getByRole('button', { name: FIRST.send, exact: true }).click();
  await expect(page.getByRole('heading', { name: FIRST.sent })).toBeVisible();
  const noraAsFinance = [
    { live: false, reason: 'AUTHORITY_CHANGED' },
    { live: true, reason: null },
  ];
  expect(await sessionsOf(database, nora)).toEqual(noraAsFinance);
  await clearBrowser(context);

  // ---- 9. Nora opens the link from her email (AC-STAFFADM-27). A wrong password is refused and the link stays usable; her own password begins the set-up, and a code from its key proves it. ------------
  await page.goto('/sign-in');
  await openLink(page, (await world.inbox.next({ to: nora.person.workEmail })).link);
  await expect(page.getByRole('heading', { level: 1, name: FIRST.heading })).toBeVisible();
  const current = page.getByLabel(/^Password/);
  await current.fill(`${nora.password} (not hers)`);
  await page.getByRole('button', { name: FIRST.begin, exact: true }).click();
  await expect(page.getByText(FIRST.wrongPassword)).toBeVisible();
  await current.fill(nora.password);
  await page.getByRole('button', { name: FIRST.begin, exact: true }).click();
  await expect(page.getByRole('region', { name: 'Authenticator set-up' })).toBeVisible();
  await enrolAuthenticator(page, nora);
  // The confirmation says how she signs in now: as she did, until a role needs a code. Her session as Finance/Reconciliation is as it was.
  await expect(page.getByText(FIRST.signsInAsNow)).toBeVisible();
  expect(await sessionsOf(database, nora)).toEqual(noraAsFinance);
  await clearBrowser(context);

  // ---- 10. Now that she holds one, a role that needs an authenticator can be given to her (AC-STAFFADM-28): Sam proposes Senior Ops, and Tess decides it, which ends her session. -------------------------
  await signInAs(page, sam);
  await openRecord(page, nora);
  await propose(page, nora, SENIOR, 'Role change', true);
  await expect(page.getByText(DONE.proposed(nora.person.fullName, SENIOR))).toBeVisible();
  await expect(awaiting(page)).toContainText(WORDS.fromTo(FINANCE, SENIOR));
  await clearBrowser(context);
  await signInAs(page, tess);
  await openRecord(page, nora);
  dialog = await openDecision(page, nora, 'approve');
  await confirmIn(dialog, 'approve');
  await expect(page.getByText(DONE.approved(nora.person.fullName, SENIOR))).toBeVisible();
  await expect(roleNow(page)).toHaveText(SENIOR);
  expect(await sessionsOf(database, nora)).toEqual([
    { live: false, reason: 'AUTHORITY_CHANGED' },
    { live: false, reason: 'AUTHORITY_CHANGED' },
  ]);
  await clearBrowser(context);

  // ---- 11. Nora signs in through the two steps the role needs: her password, then a code of the authenticator she set up herself. -------------------------------------------------------
  await signInAs(page, nora);
  expect(await liveSessions(database, nora)).toBe(1);
}
