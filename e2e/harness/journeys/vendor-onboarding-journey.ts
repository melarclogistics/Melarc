import { randomUUID } from 'node:crypto';

import { expect, type Page } from '@playwright/test';

import { readMessages } from '../messages.ts';
import { approveProfile, createProfile, enrolAuthenticator, signInAs } from './actions.ts';
import { hubRunsOn, hubToday } from './hub-calendar.ts';
import { clearBrowser, expectHeading, fromPage, openLink, setPassword } from './pages.ts';
import type { JourneyContext } from './staff-journeys.ts';
import { VendorBrowser } from './vendor-browser.ts';
import { administratorsOf, introduce, worldOf, type PersonState, type World } from './world.ts';

/**
 * Vendor onboarding, saved locations, the allowance and the standing of a vendor, Milestones A, B, C and D of SLICE-008 (S8.13 to S8.27; `AC-VSUSP-01`, `AC-VSUSP-02`, `AC-VSUSP-03`, `AC-VSUSP-11`, `AC-VSUSP-12`, `AC-VSUSP-14`, `AC-VSUSP-15`, `AC-VSUSP-18`, `AC-VSUSP-19`; `AC-VENDOR-08`, `AC-VENDOR-09`, `AC-VENDOR-10`, `AC-VENDOR-12`; `AC-VLOC-01`, `AC-VLOC-02`, `AC-VLOC-03`, `AC-VLOC-04`, `AC-VLOC-05`, `AC-VLOC-06`, `AC-VLOC-07`, `AC-VLOC-08`; `AC-VENDOR-01`, `AC-VENDOR-02`, `AC-VENDOR-03`, `AC-VENDOR-04`, `AC-VENDOR-05`, `AC-VENDOR-06`, `AC-VENDOR-07`, `AC-VENDOR-14`; `AC-VSUSP-16`),
 * walked on the real stack as one story: an Ops officer adds a vendor from the portal, another officer opens the application in a session of its own and approves it, the setup link reaches the
 * channel the approver chose through the real delivery worker, the vendor sets its secret and signs in, and Ops then selects it and books a pickup. The exception paths of the script are each shown:
 * the maker cannot decide the application, a vendor whose application waits cannot be selected and nothing is sent before the approval, and a rejected application stays rejected while the same business applies again as a new
 * application. (A decision made on a version that moved is refused: that is proved by the API's database tests and the portal's browser tests, where two sessions can be interleaved.)
 *
 * **Where it stands in for the real path.** (1) **The link is read from the capture sink** (`harness/messages.ts`), as every journey's is: no provider exists until release gate G3 (OB-120), so
 * "the vendor receives its link" is true here in the sense that the worker wrote it to the sink for the registered channel of the kind the approver chose, and not in the sense that a message reached a
 * phone or an inbox. (2) **The vendor's half is a client of the real API** (`vendor-browser.ts`): the Vendor PWA does not exist. (3) **Nothing is arranged for the booking**: the vendor is added with a business email and no phone and has no saved pickup location, so the first thing an officer does is what a new vendor's first day needs: save its first address through the portal, reload the record and book on it (the pickup phone is asked for and given); the one-off address a booking may carry instead is proved by the portal's tests. Milestone B then saves more locations, from the portal and from the vendor's own session, books on one and changes it afterwards. (4) **The two officers are made by the two administrators** through the real screens, as the recovery journey's are, so that the journey stands on the first two journeys of the list only.
 *
 * **The day.** The booking is for the next day the hub works (`hub-calendar.ts`: Monday to Saturday) and never for today, so that the hour of the booking's cut-off does not decide the walk and a
 * Sunday needs no skip.
 */
const HUB = 'Accra';
const BUSINESS = 'Onboarding Textiles Ltd';
const BUSINESS_EMAIL = 'orders@onboarding-textiles.example';
const BUSINESS_PHONE = '+233240001111';
const PICKUP_PHONE = '+233245550000';
const SETUP_EMAIL = 'setup.link@onboarding-textiles.example';
const SETUP_PHONE = '+233201112222';
const REJECTED_BUSINESS = 'Declined Traders Ltd';
const MAIN_ADDRESS = '14 Ring Road Central, Accra';
const WAREHOUSE_ADDRESS = '9 Spintex Road, Accra';
const DEPOT_ADDRESS = '3 Harbour Road, Tema';
const MOVED_ADDRESS = '77 New Road, Kumasi';

/** The token a captured link carries, from the fragment of its address. */
function tokenOf(link: { reveal(): string }): string {
  const token = new URLSearchParams(new URL(link.reveal()).hash.slice(1)).get('token');
  if (token === null || token === '') throw new Error('The captured link carries no token.');
  return token;
}

/** The next day the hub works that is not today, as the service date field takes it. */
function nextWorkingDay(): string {
  const cursor = new Date(`${hubToday()}T12:00:00Z`);
  do {
    cursor.setUTCDate(cursor.getUTCDate() + 1);
  } while (!hubRunsOn(cursor.toISOString().slice(0, 10)));
  return cursor.toISOString().slice(0, 10);
}

/** The service date field takes the day first: `DDMMYYYY` typed into the field has its slashes put in for it. */
async function typeServiceDate(page: Page, day: string): Promise<void> {
  const [year = '', month = '', date = ''] = day.split('-');
  await page
    .getByRole('group', { name: /Service date/ })
    .getByRole('textbox')
    .click();
  await page.keyboard.type(`${date}${month}${year}`);
}

/**
 * An officer a journey makes through the real screens: created by one administrator, approved by the other, set up from the captured link. **The administrators are the two who can sign in now** (`administratorsOf`): the
 * bootstrap pair, or their successors once the standing journey has retired them.
 */
export async function makeOfficers(
  { page, context }: JourneyContext,
  world: World,
  officers: readonly { readonly person: PersonState; readonly role: string }[],
): Promise<void> {
  const [maker, checker] = administratorsOf(world);
  await signInAs(page, maker);
  for (const { person, role } of officers) {
    await createProfile(page, { ...person.person, role, hub: HUB });
  }
  await clearBrowser(context);
  await signInAs(page, checker);
  for (const { person } of officers) {
    person.id = await approveProfile(page, person.person.fullName, person.person.workEmail);
  }
  await clearBrowser(context);
  for (const { person } of officers) {
    // A link is read from its fragment once by the page that opens it: the page the last one left is left first, so that the next link opens a page of its own.
    await page.goto('/sign-in');
    await openLink(page, (await world.inbox.next({ to: person.person.workEmail })).link);
    const next = await setPassword(page, person.password);
    if (next === 'authenticator') await enrolAuthenticator(page, person);
    await clearBrowser(context);
  }
}

/** The maker's form: the business, its contact and the setup link's two places, reviewed and sent. */
async function addVendor(
  page: Page,
  legalName: string,
  setup: { readonly email: string; readonly phone: string },
  businessContact: 'phone' | 'email' = 'phone',
): Promise<void> {
  await page.goto('/admin/vendors/new');
  await expectHeading(page, 'New vendor');
  await page.getByRole('textbox', { name: /Legal name/ }).fill(legalName);
  // A business may give an email and no phone: the booking then asks for a pickup phone.
  if (businessContact === 'phone') {
    await page.getByRole('textbox', { name: /Business phone/ }).fill(BUSINESS_PHONE);
  } else {
    await page.getByRole('textbox', { name: /Business email/ }).fill(BUSINESS_EMAIL);
  }
  await page.getByRole('textbox', { name: /Setup link phone/ }).fill(setup.phone);
  await page.getByRole('textbox', { name: /Setup link email/ }).fill(setup.email);
  await page.getByRole('button', { name: 'Review' }).click();
  await expect(
    page.getByRole('heading', { name: 'Check before you add the vendor' }),
  ).toBeVisible();
  await expect(page.getByText(/Nothing is sent yet/)).toBeVisible();
  await page.getByRole('button', { name: 'Add the vendor' }).click();
  await expect(
    page.getByText(`${legalName} was added. Its application is waiting for an approver.`),
  ).toBeVisible();
}

/** The dialog of a location: its name and its address, and the button that saves. */
async function saveLocation(
  page: Page,
  name: string,
  address: string,
  title: string,
  confirm: string,
): Promise<void> {
  const dialog = page.getByRole('alertdialog', { name: title });
  await dialog.getByRole('textbox', { name: /Name/ }).fill(name);
  await dialog.getByRole('textbox', { name: /Address/ }).fill(address);
  await dialog.getByRole('button', { name: confirm }).click();
}

/**
 * The vendor's page once every section of it has been read. The sections read on their own, the last to arrive (the application, the slowest read) changes the height of everything above the buttons that are below it, and a press made
 * before it lands can miss the button it was aimed at and open nothing: two hosted runs of 4 December 2026 on WebKit lost the press on a dialog's button this way, at two steps of this journey (the last request of each was the application's read).
 * A person waits for the page to stop moving, and so does the journey: no section says that it is still being read.
 */
async function expectVendorPage(page: Page, identifier: string): Promise<void> {
  await expectHeading(page, identifier);
  await expect(page.getByRole('status').filter({ hasText: /^Loading/ })).toHaveCount(0);
}

/** Opens the application from the toast's own link, as the maker does. */
async function openAddedApplication(page: Page, legalName: string): Promise<void> {
  await page.getByRole('button', { name: 'Open' }).click();
  await expectHeading(page, legalName);
}

/** Where the setup message to an address is, if one was captured: the count only, never the link. */
function messagesTo(captureDirectory: string, address: string): number {
  return readMessages(captureDirectory).filter(
    (message) => message.destination.trim().toLowerCase() === address,
  ).length;
}

export async function vendorOnboarding(journey: JourneyContext): Promise<void> {
  const { page, context, stack } = journey;
  const world = worldOf(stack);
  const capture = stack.captureDirectory ?? '';
  const api = stack.apiOrigin;

  const maker = introduce(world, 'mara.maker', 'Mara Maker');
  const approver = introduce(world, 'sam.senior', 'Sam Senior');
  await makeOfficers(journey, world, [
    { person: maker, role: 'Ops Staff' },
    { person: approver, role: 'Senior Ops' },
  ]);

  // AC-VENDOR-01 and AC-VENDOR-02: one act adds the vendor, its account and a credential with no secret, waiting for approval, and grants nothing.
  await signInAs(page, maker);
  // The first vendor gives a business email and no phone, and has no saved pickup location: the ordinary first case, which the first booking must be able to meet.
  await addVendor(page, BUSINESS, { email: SETUP_EMAIL, phone: SETUP_PHONE }, 'email');
  await openAddedApplication(page, BUSINESS);
  await expect(page.getByText('Awaiting approval').first()).toBeVisible();
  const applicationPath = new URL(page.url()).pathname;
  const applicationId = applicationPath.split('/').at(-1) ?? '';
  expect(applicationId).toMatch(/^[0-9a-f-]{36}$/);
  // The pair is nowhere on the page the maker is left on, and nothing was sent: no link without an approval.
  await expect(page.getByText(SETUP_EMAIL)).toHaveCount(0);
  await expect(page.getByText(SETUP_PHONE)).toHaveCount(0);
  expect(messagesTo(capture, SETUP_EMAIL)).toBe(0);
  expect(messagesTo(capture, SETUP_PHONE)).toBe(0);

  // AC-VENDOR-03: the maker is offered no decision on what it made (its key is the approver's), and the server refuses one.
  await expect(page.getByRole('radio', { name: /^Approve/ })).toHaveCount(0);
  const read = await fromPage(page, 'GET', `/api/v1/vendor-organizations/${applicationId}`);
  const refused = await fromPage(
    page,
    'POST',
    `/api/v1/vendor-organizations/${applicationId}/decision`,
    {
      body: { approved: true, delivery_channel: 'EMAIL' },
      headers: { 'if-match': read.etag ?? '' },
    },
  );
  expect(refused.status).toBe(403);
  expect(['PERMISSION_DENIED', 'SELF_APPROVAL_FORBIDDEN']).toContain(
    (refused.body as { code?: string }).code,
  );

  // The account is listed with its two standings apart: the application waits, and the vendor is not yet one a booking can name.
  await page.goto('/admin/vendors');
  await expectHeading(page, 'Vendors');
  const row = page.getByRole('row', { name: new RegExp(BUSINESS) });
  await expect(row.getByText('Awaiting approval')).toBeVisible();
  await page.goto('/pickup-requests/new');
  await page.getByRole('radio', { name: 'A vendor’s own packages' }).check();
  await page.getByRole('searchbox', { name: /Search vendors/ }).fill('Onboarding');
  await page.getByRole('searchbox', { name: /Search vendors/ }).press('Enter');
  await expect(page.getByRole('button', { name: `Choose: ${BUSINESS}` })).toBeDisabled();
  await expect(
    page.getByText(/Awaiting approval\. It can be booked once an approver approves it\./),
  ).toBeVisible();
  await clearBrowser(context);

  // AC-VENDOR-04: another officer, in a session of its own, opens the application from the queue and approves it with the channel it chooses.
  await signInAs(page, approver);
  await page.goto('/admin/vendors/approvals');
  await expectHeading(page, 'Vendor approvals');
  await page.getByRole('link', { name: BUSINESS }).click();
  await expectHeading(page, BUSINESS);
  await expect(page.getByText('Mara Maker', { exact: false })).toBeVisible();
  await page.getByRole('radio', { name: /^Approve/ }).check();
  await page.getByRole('radio', { name: 'Its registered email' }).check();
  await page.getByRole('button', { name: 'Review the decision' }).click();
  const dialog = page.getByRole('alertdialog', { name: `Approve ${BUSINESS}?` });
  await expect(dialog).toBeVisible();
  await dialog.getByRole('button', { name: 'Approve' }).click();
  await expect(
    page.getByText(`${BUSINESS} is approved. The setup link was queued for its registered email.`),
  ).toBeVisible();
  // A reload shows the same from the server, and no act is offered on a decided application (AC-VENDOR-07: nothing here enabled the allowance).
  await page.reload();
  await expectHeading(page, BUSINESS);
  await expect(page.getByText('Mara Maker', { exact: false })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Review the decision' })).toHaveCount(0);

  // The link reaches the chosen kind of channel alone, from the worker through the sink, with the account identifier beside it.
  const message = await world.inbox.next({ to: SETUP_EMAIL });
  expect(messagesTo(capture, SETUP_PHONE)).toBe(0);
  const identifier = message.accountIdentifier ?? '';
  expect(identifier).toMatch(/^[2-9A-HJKMNP-Z]{8}$/);
  await clearBrowser(context);

  // The vendor sets its own secret from the link, registers its browser, and signs in.
  const vendor = new VendorBrowser(api);
  const secret = 'the onboarded vendor shared secret';
  const set = await vendor.send('POST', '/api/v1/auth/vendor/setup/credential', {
    setup_token: tokenOf(message.link),
    secret,
  });
  expect([set.status, set.setCookies]).toEqual([200, ['melarc_vendor_device']]);
  expect((await vendor.signIn(identifier, secret)).status).toBe(200);
  expect((await vendor.session()).status).toBe(200);

  // The first address and the first booking (the Product Owner's decision of 30 November 2026): an authorised Ops officer opens the newly approved vendor, which has no saved location, enters and saves its first
  // address through the portal, reloads the record, and uses that address for the first booking, which is for the next day the hub works.
  await signInAs(page, maker);
  await page.goto('/admin/vendors');
  await expect(
    page
      .getByRole('row', { name: new RegExp(BUSINESS) })
      .getByText('Active')
      .first(),
  ).toBeVisible();
  await page
    .getByRole('row', { name: new RegExp(BUSINESS) })
    .getByRole('link')
    .first()
    .click();
  await expectVendorPage(page, identifier);
  await expect(
    page.getByText(
      'This vendor has no saved location yet. The first one you add becomes its default.',
    ),
  ).toBeVisible();
  await page.getByRole('button', { name: 'Add a location' }).click();
  await saveLocation(page, 'Main shop', MAIN_ADDRESS, 'Add a saved location?', 'Save the location');
  await expect(page.getByText('Main shop is saved and is the default.')).toBeVisible();
  await page.reload();
  await expectVendorPage(page, identifier);
  await expect(page.getByText(MAIN_ADDRESS)).toBeVisible();
  await expect(page.getByRole('row', { name: /Main shop/ }).getByText('Default')).toBeVisible();

  await page.goto('/pickup-requests/new');
  await page.getByRole('radio', { name: 'A vendor’s own packages' }).check();
  await page.getByRole('searchbox', { name: /Search vendors/ }).fill('Onboarding');
  await page.getByRole('searchbox', { name: /Search vendors/ }).press('Enter');
  await page.getByRole('button', { name: `Choose: ${BUSINESS}` }).click();
  // The saved address is offered, as the default, and the form asks for no address of its own; the pickup phone is asked for, as the business gave an email and no phone.
  await expect(page.getByRole('combobox', { name: 'Saved location' })).toBeVisible();
  await expect(page.getByText(/This vendor has no saved pickup location yet/)).toHaveCount(0);
  await page.getByRole('textbox', { name: /Contact phone for this pickup/ }).fill(PICKUP_PHONE);
  await page.getByRole('textbox', { name: /What is being sent today/ }).fill('Fabric rolls');
  await typeServiceDate(page, nextWorkingDay());
  await page.getByRole('textbox', { name: /Number of packages/ }).fill('3');
  await page.getByRole('radio', { name: 'The recipient pays' }).check();
  await page.getByRole('button', { name: 'Book the pickup' }).click();
  await expect(page.getByRole('heading', { name: 'Pickup booked' })).toBeVisible();
  await page.getByRole('link', { name: 'View the request' }).click();
  await expect(page.getByText(MAIN_ADDRESS).first()).toBeVisible();

  // Milestone B (S8.14 to S8.16, AC-VLOC-01 to -09): the vendor's saved locations. Ops saves a second on the vendor's record (the first, saved above, is the default), moves the default in one act, the vendor
  // saves and changes one of its own from its own session, Ops books on a saved location, and a change of that location afterwards leaves the booking as it was.
  await page.goto('/admin/vendors');
  await page
    .getByRole('row', { name: new RegExp(BUSINESS) })
    .getByRole('link')
    .first()
    .click();
  await expectVendorPage(page, identifier);
  await page.getByRole('button', { name: 'Add a location' }).click();
  await saveLocation(
    page,
    'Warehouse',
    WAREHOUSE_ADDRESS,
    'Add a saved location?',
    'Save the location',
  );
  await expect(page.getByText('Warehouse is saved.')).toBeVisible();
  await page.getByRole('button', { name: 'Make Warehouse the default' }).click();
  await page
    .getByRole('alertdialog', { name: 'Make Warehouse the default?' })
    .getByRole('button', { name: 'Make default' })
    .click();
  await expect(page.getByText('Warehouse is now the default.')).toBeVisible();
  // The default cannot be retired while another location is in use, and the page does not offer it.
  await expect(page.getByRole('button', { name: 'Retire Warehouse' })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Retire Main shop' })).toBeVisible();

  // The vendor, from its own session, saves a location and changes it; Ops sees both (the same list, from the server).
  const locations = `/api/v1/vendor-organizations/${applicationId}/pickup-locations`;
  const own = await vendor.send(
    'POST',
    locations,
    { label: 'Vendor depot', location: { address: DEPOT_ADDRESS } },
    { 'idempotency-key': randomUUID() },
  );
  expect(own.status).toBe(200);
  const ownLocation = own.body as { id: string; is_default: boolean };
  expect(ownLocation.is_default).toBe(false);
  const edited = await vendor.send(
    'PATCH',
    `/api/v1/vendor-pickup-locations/${ownLocation.id}`,
    { label: 'Vendor depot, Tema' },
    { 'if-match': own.etag ?? '' },
  );
  expect(edited.status).toBe(200);
  await page.reload();
  await expectVendorPage(page, identifier);
  await expect(page.getByText('Vendor depot, Tema')).toBeVisible();

  // Ops books the vendor's own packages on the saved location the vendor made: the saved list is offered, and the booking snapshots the place.
  await page.goto('/pickup-requests/new');
  await page.getByRole('radio', { name: 'A vendor’s own packages' }).check();
  await page.getByRole('searchbox', { name: /Search vendors/ }).fill('Onboarding');
  await page.getByRole('searchbox', { name: /Search vendors/ }).press('Enter');
  await page.getByRole('button', { name: `Choose: ${BUSINESS}` }).click();
  await page
    .getByRole('combobox', { name: 'Saved location' })
    .selectOption({ label: `Vendor depot, Tema: ${DEPOT_ADDRESS}` });
  await page.getByRole('textbox', { name: /Contact phone for this pickup/ }).fill(PICKUP_PHONE);
  await page.getByRole('textbox', { name: /What is being sent today/ }).fill('Linen');
  await typeServiceDate(page, nextWorkingDay());
  await page.getByRole('textbox', { name: /Number of packages/ }).fill('2');
  await page.getByRole('radio', { name: 'The recipient pays' }).check();
  await page.getByRole('button', { name: 'Book the pickup' }).click();
  await expect(page.getByRole('heading', { name: 'Pickup booked' })).toBeVisible();
  await page.getByRole('link', { name: 'View the request' }).click();
  await expect(page.getByText(DEPOT_ADDRESS).first()).toBeVisible();
  const requestPath = new URL(page.url()).pathname;

  // The vendor's location is changed afterwards (the address itself, by the vendor): the booking keeps the place it was made for.
  const listed = await vendor.send('GET', locations);
  const current = (listed.body as { items: { id: string; version: string }[] }).items.find(
    (item) => item.id === ownLocation.id,
  );
  const moved = await vendor.send(
    'PATCH',
    `/api/v1/vendor-pickup-locations/${ownLocation.id}`,
    { location: { address: MOVED_ADDRESS } },
    { 'if-match': current?.version ?? '' },
  );
  expect(moved.status).toBe(200);
  await page.goto(requestPath);
  await expect(page.getByText(DEPOT_ADDRESS).first()).toBeVisible();
  await expect(page.getByText(MOVED_ADDRESS)).toHaveCount(0);
  await clearBrowser(context);

  // Milestone C (S8.17 to S8.19, AC-VENDOR-08 to -10, -12; the Product Owner's decision of 30 November 2026, D-08-10 option (b)): the allowance records a decision and changes no order. Senior Ops is shown
  // none of it and the API refuses its decision; a Platform Admin turns it on with a reason, the screen says what that does not do, and **the vendor still pays before dispatch** (the eligibility says so);
  // turning it off needs a reason too.
  await signInAs(page, approver);
  await page.goto('/admin/vendors');
  await page
    .getByRole('row', { name: new RegExp(BUSINESS) })
    .getByRole('link')
    .first()
    .click();
  await expectVendorPage(page, identifier);
  await expect(
    page.getByText('What this vendor owes on an order is paid before dispatch.'),
  ).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Account allowance' })).toHaveCount(0);
  const allowancePath = `/api/v1/vendor-organizations/${applicationId}/allowance`;
  const seniorRead = await fromPage(page, 'GET', allowancePath);
  expect([seniorRead.status, (seniorRead.body as { code?: string }).code]).toEqual([
    403,
    'PERMISSION_DENIED',
  ]);
  const seniorEnable = await fromPage(page, 'POST', `${allowancePath}/enable`, {
    body: { reason: 'Senior Ops may not' },
    headers: { 'if-match': '"x"' },
  });
  expect([seniorEnable.status, (seniorEnable.body as { code?: string }).code]).toEqual([
    403,
    'PERMISSION_DENIED',
  ]);
  await clearBrowser(context);

  await signInAs(page, world.person('ada'));
  await page.goto('/admin/vendors');
  await page
    .getByRole('row', { name: new RegExp(BUSINESS) })
    .getByRole('link')
    .first()
    .click();
  await expectVendorPage(page, identifier);
  await expect(page.getByRole('heading', { name: 'Account allowance' })).toBeVisible();
  await expect(
    page.getByText(/Turning the allowance on does not let goods leave unpaid\./).first(),
  ).toBeVisible();
  await expect(page.getByText('The allowance is off.')).toBeVisible();
  await page.getByRole('button', { name: 'Turn the allowance on' }).click();
  const turnOn = page.getByRole('alertdialog', { name: 'Turn the allowance on?' });
  // A reason is needed, and nothing is sent without one.
  await turnOn.getByRole('button', { name: 'Turn on' }).click();
  await expect(
    turnOn.getByText('Say why. A reason is needed to turn the allowance on or off.'),
  ).toBeVisible();
  await turnOn.getByRole('textbox', { name: /Reason/ }).fill('Checked the business in person');
  await turnOn.getByRole('button', { name: 'Turn on' }).click();
  await expect(
    page.getByText(
      'The allowance is on. Every amount the vendor owes is still paid before dispatch.',
    ),
  ).toBeVisible();
  await page.reload();
  await expectVendorPage(page, identifier);
  await expect(page.getByText('The allowance is on.', { exact: true }).first()).toBeVisible();
  // Enabled, and the vendor still pays before dispatch: the eligibility reports what the gate does.
  await expect(
    page.getByText('What this vendor owes on an order is paid before dispatch.'),
  ).toBeVisible();
  const eligibility = await fromPage(
    page,
    'GET',
    `/api/v1/vendors/${applicationId}/operational-eligibility`,
  );
  expect([
    eligibility.status,
    (eligibility.body as { mayCreatePickup?: boolean }).mayCreatePickup,
    (eligibility.body as { requiresPrepayment?: boolean }).requiresPrepayment,
  ]).toEqual([200, true, true]);
  await page.getByRole('button', { name: 'Turn the allowance off' }).click();
  const turnOff = page.getByRole('alertdialog', { name: 'Turn the allowance off?' });
  await turnOff.getByRole('textbox', { name: /Reason/ }).fill('Back to prepayment only');
  await turnOff.getByRole('button', { name: 'Turn off' }).click();
  await expect(page.getByText('The allowance is off.', { exact: true }).first()).toBeVisible();
  await clearBrowser(context);

  // Milestone D (S8.20 to S8.27, AC-VSUSP-01 to -03, -11, -12, -14, -15, -18, -19; the owner's decisions of 30 November 2026): the standing of the vendor beyond its approval. A hub's Senior Ops suspends it with grounds and
  // a reason, and **its session ends and its sign-in is refused**; the same Senior Ops lifts it and it signs in again; a Platform Admin opens a security hold, which stops new business and **leaves the vendor signing in**
  // and says nothing of a hold, clears it, and finally suspends and ends the relationship, after which nothing signs in. The worklist of held items is shown, empty: this vendor has no order to hold (the held items are
  // proved by the database tests, on orders arranged for them).
  const vendorStanding = async (): Promise<void> => {
    await page.goto('/admin/vendors');
    await page
      .getByRole('row', { name: new RegExp(BUSINESS) })
      .getByRole('link')
      .first()
      .click();
    await expectVendorPage(page, identifier);
  };
  const standing = page.getByRole('heading', { name: 'Standing' });
  await signInAs(page, approver);
  await vendorStanding();
  await expect(standing).toBeVisible();
  await page.getByRole('button', { name: 'Suspend this vendor' }).click();
  const suspendDialog = page.getByRole('alertdialog', { name: 'Suspend this vendor?' });
  await expect(suspendDialog.getByText(/It changes no order, price or amount owed/)).toBeVisible();
  // The grounds and a reason are asked for, and nothing is sent without them.
  await suspendDialog.getByRole('button', { name: 'Suspend' }).click();
  await expect(suspendDialog.getByText('Choose one of the four grounds.')).toBeVisible();
  await suspendDialog
    .getByRole('combobox', { name: /Grounds/ })
    .selectOption({ label: 'Non-payment, overdue beyond policy' });
  await suspendDialog.getByRole('textbox', { name: /Reason/ }).fill('Six weeks unpaid');
  await suspendDialog.getByRole('button', { name: 'Suspend' }).click();
  await expect(
    page.getByText('The vendor is suspended. Nothing it owes or has ordered was changed.'),
  ).toBeVisible();
  await page.reload();
  await expectVendorPage(page, identifier);
  await expect(page.getByText('This vendor is suspended.').first()).toBeVisible();
  // Its live session ended and its next sign-in is refused, as any account that is not active is.
  expect((await vendor.session()).status).toBe(401);
  const refusedIn = await vendor.signIn(identifier, secret);
  expect([refusedIn.status, (refusedIn.body as { code?: string }).code]).toEqual([
    422,
    'INVALID_CREDENTIALS',
  ]);
  // The worklist of the hub's held items is there and empty: no order of this vendor exists to hold.
  await page.goto('/admin/vendors/held-items');
  await expectHeading(page, 'Held items');
  await expect(page.getByText('No item is held for your hub.')).toBeVisible();
  // Senior Ops has no act of ending the relationship, and no security hold.
  await vendorStanding();
  await expect(page.getByRole('button', { name: 'End the relationship' })).toHaveCount(0);
  await expect(page.getByRole('heading', { name: 'Security holds' })).toHaveCount(0);
  await page.getByRole('button', { name: 'Lift the suspension' }).click();
  const liftDialog = page.getByRole('alertdialog', { name: 'Lift the suspension?' });
  await liftDialog.getByRole('textbox', { name: /Reason/ }).fill('They paid');
  await liftDialog.getByRole('button', { name: 'Lift the suspension' }).click();
  await expect(
    page.getByText('The suspension is lifted and every held item is resumed.'),
  ).toBeVisible();
  expect((await vendor.signIn(identifier, secret)).status).toBe(200);
  await clearBrowser(context);

  await signInAs(page, world.person('ada'));
  await vendorStanding();
  await expect(page.getByRole('heading', { name: 'Security holds' })).toBeVisible();
  await page.getByRole('button', { name: 'Open a security hold' }).click();
  const holdDialog = page.getByRole('alertdialog', { name: 'Open a security hold?' });
  await holdDialog
    .getByRole('textbox', { name: /Reason/ })
    .fill('A forged waybill is being looked into');
  await holdDialog.getByRole('button', { name: 'Open the hold' }).click();
  await expect(page.getByText('The security hold is open.')).toBeVisible();
  // New business stops and nothing else does: the eligibility says the vendor may not book and never says why, and the vendor still signs in.
  const held = await fromPage(
    page,
    'GET',
    `/api/v1/vendors/${applicationId}/operational-eligibility`,
  );
  expect([
    held.status,
    (held.body as { mayCreatePickup?: boolean }).mayCreatePickup,
    (held.body as { mayConfirmVendorPaidOrder?: boolean }).mayConfirmVendorPaidOrder,
  ]).toEqual([200, false, false]);
  expect(JSON.stringify(held.body)).not.toMatch(/hold|risk|security|forged/i);
  expect((await vendor.signIn(identifier, secret)).status).toBe(200);
  await page.getByRole('button', { name: /Clear the hold opened/ }).click();
  const clearDialog = page.getByRole('alertdialog', { name: 'Clear this security hold?' });
  await clearDialog.getByRole('textbox', { name: /Reason/ }).fill('Looked into and found sound');
  await clearDialog.getByRole('button', { name: 'Clear the hold' }).click();
  await expect(page.getByText('The security hold is cleared.')).toBeVisible();
  const cleared = await fromPage(
    page,
    'GET',
    `/api/v1/vendors/${applicationId}/operational-eligibility`,
  );
  expect((cleared.body as { mayCreatePickup?: boolean }).mayCreatePickup).toBe(true);

  // The end: suspended again by a Platform Admin, then the relationship ends, and nothing of the vendor signs in or recovers.
  await page.getByRole('button', { name: 'Suspend this vendor' }).click();
  const suspendAgain = page.getByRole('alertdialog', { name: 'Suspend this vendor?' });
  await suspendAgain
    .getByRole('combobox', { name: /Grounds/ })
    .selectOption({ label: 'A safety or legal violation' });
  await suspendAgain.getByRole('textbox', { name: /Reason/ }).fill('A banned item was sent');
  await suspendAgain.getByRole('button', { name: 'Suspend' }).click();
  await expect(page.getByText('The vendor is suspended.', { exact: false }).first()).toBeVisible();
  await page.getByRole('button', { name: 'End the relationship' }).click();
  const endDialog = page.getByRole('alertdialog', { name: 'End the relationship?' });
  await expect(endDialog.getByText(/This cannot be undone/)).toBeVisible();
  await endDialog.getByRole('textbox', { name: /Reason/ }).fill('The contract has ended');
  await endDialog.getByRole('button', { name: 'End the relationship' }).click();
  await expect(page.getByText('The relationship has ended.', { exact: true })).toBeVisible();
  await page.reload();
  await expectVendorPage(page, identifier);
  await expect(
    page.getByText('The relationship with this vendor has ended.').first(),
  ).toBeVisible();
  const terminated = await vendor.signIn(identifier, secret);
  expect([terminated.status, (terminated.body as { code?: string }).code]).toEqual([
    422,
    'INVALID_CREDENTIALS',
  ]);
  await clearBrowser(context);

  // AC-VENDOR-05, AC-VENDOR-06 and AC-VSUSP-16: a rejection needs a reason, is final, and the same business applies again as a new vendor.
  await signInAs(page, maker);
  await addVendor(page, REJECTED_BUSINESS, {
    email: 'declined@declined-traders.example',
    phone: '+233203334444',
  });
  await openAddedApplication(page, REJECTED_BUSINESS);
  const rejectedPath = new URL(page.url()).pathname;
  await clearBrowser(context);
  await signInAs(page, approver);
  await page.goto(rejectedPath);
  await expectHeading(page, REJECTED_BUSINESS);
  await page.getByRole('radio', { name: /^Reject/ }).check();
  await page.getByRole('button', { name: 'Review the decision' }).click();
  await expect(page.getByText('Say why this application is rejected.')).toBeVisible();
  await page.getByRole('textbox', { name: /Reason/ }).fill('Not a business we serve');
  await page.getByRole('button', { name: 'Review the decision' }).click();
  await page
    .getByRole('alertdialog', { name: `Reject ${REJECTED_BUSINESS}?` })
    .getByRole('button', { name: 'Reject' })
    .click();
  await expect(page.getByText(`${REJECTED_BUSINESS} is rejected.`)).toBeVisible();
  await page.reload();
  await expect(page.getByText('Not a business we serve')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Review the decision' })).toHaveCount(0);
  // No link was sent for a rejection, and no operation returns the record to review: it is decided for good.
  expect(messagesTo(capture, 'declined@declined-traders.example')).toBe(0);
  const decided = await fromPage(
    page,
    'GET',
    `/api/v1/vendor-organizations/${rejectedPath.split('/').at(-1) ?? ''}`,
  );
  const again = await fromPage(
    page,
    'POST',
    `/api/v1/vendor-organizations/${rejectedPath.split('/').at(-1) ?? ''}/decision`,
    {
      body: { approved: true, delivery_channel: 'EMAIL' },
      headers: { 'if-match': decided.etag ?? '' },
    },
  );
  expect([again.status, (again.body as { code?: string }).code]).toEqual([409, 'STATE_CONFLICT']);
  await clearBrowser(context);

  // The same business applies again: a new application with a new identity, waiting for approval, and the rejected one is as it was (AC-VSUSP-16).
  await signInAs(page, maker);
  await addVendor(page, REJECTED_BUSINESS, {
    email: 'second-try@declined-traders.example',
    phone: '+233205556666',
  });
  await openAddedApplication(page, REJECTED_BUSINESS);
  expect(new URL(page.url()).pathname).not.toBe(rejectedPath);
  await expect(page.getByText('Awaiting approval').first()).toBeVisible();
  await clearBrowser(context);
}
