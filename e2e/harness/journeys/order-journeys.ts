import { randomUUID } from 'node:crypto';

import { expect, test, type Locator, type Page } from '@playwright/test';

import { arrange } from '../database.ts';
import { signInAs } from './actions.ts';
import { hubRunsOn, hubToday, msToWaitForADay } from './hub-calendar.ts';
import { readTexts } from '../messages.ts';
import { clearBrowser, expectHeading, fromPage } from './pages.ts';
import type { JourneyContext } from './staff-journeys.ts';
import { worldOf, type RiderState } from './world.ts';

/**
 * The order screens (S1.40, and Run G2's early orders) walked against the real API, a real database and the real delivery worker, as one story: a rider has finished collecting a run and hands it to the
 * hub; an officer makes orders from the door photos **before the parcels are checked in**, checks the vendor in, and the orders are confirmed; a parcel the officer is waiting on the vendor for is marked, passed over and
 * ordered later; an order is made in one step (the price beside the form, the save at that price); a recipient is corrected; **the order is sent to another address three times (Run K: a reroute at the same price, a repricing whose notices are written with the decision and whose recipient's text the real worker relays into the capture sink, and a second change shown to the checker at the price in force)**; the vendor is closed and its summary read. A second vendor, counted without photos, is counted and
 * ordered (each order's code, and where the vendor stands in its count), and a senior officer closes it with parcels still to order.
 *
 * **What it demonstrates of the slice's script** (S1.49, §6 of SLICE-001.md; the criteria it walks on the real stack, through the Ops Portal): the handover of a run opens one intake for each collected request
 * (AC-SLICE-001-75); a package is made from a door photo before its parcel is checked in (AC-SLICE-001-104) and "All N here" confirms the check-in (AC-SLICE-001-93); a stop with no parcel photos is counted blind
 * (AC-SLICE-001-98); the price of an order is the server's, shown beside the form and saved at the figure shown (AC-SLICE-001-47); after the freeze a payer is changed only by a correction a second officer decides
 * (AC-SLICE-001-55); the vendor is closed and its summary read, and a vendor closed with parcels still to order is told so (AC-SLICE-001-52).
 *
 * **Where it stands in for the real path.** The rider's collection (the arrival, the parcels' photographs, the vendor's code, the count) is made by the arrangement `add-collected-run`
 * (`apps/api/src/tools/e2e/arrangements.ts`), because the Rider app does not exist and the photographs need a store a journey does not run; the rider's own act after it, **the handover to the hub, is the
 * product's** (`submitHubHandover`, through the handset client), and so is every act after that. The hub's prices are the seed's: the seven zones of the launch hub and their base fees; **no zone alias is seeded** (OB-S1-02), so
 * the address of every order is placed by the officer's choice of the zone, which is the real path of an address no zone matches (D-S7-5).
 *
 * **What this journey cannot arrange, and what stands in for it.** (1) *The checker's request for an address in another zone* is walked (Run K): the seed holds no zone alias (OB-S1-02), so two names are arranged (`add-zone-alias`) and the server places the new address; Ama asks and a
 * Platform Admin decides, because the maker is not the checker; and the seed's Kasoa corridor costs what Accra & Tema costs on its batch day, Friday, so an order committed for a Friday (every order made on a Thursday) would show no difference when moved there:
 * its batch day is moved to Sunday (`set-corridor-batch-day`), a day the hub does not serve, so the repricing changes the price on whatever day the journey runs. (2) *A reader whose pricing reaches fewer hubs than their pickup reading* needs a second hub and a
 * profile with two scopes, which the stack of the journeys does not hold (one hub, the launch hub); the rule is proved by the database tests (`hub-itemization.db.test.ts`, OB-S1-155) and by the component tests of the summary. (3) *A price
 * that changes between the check and the save* needs the hub's prices changed under a form that is open, which no screen does yet (settings are changed by the seed alone), so it is proved by the browser tests against the stand-in.
 *
 * **The day.** As the manifest journey's: the run is for today at the hub, and the hub works Monday to Saturday, so on a Sunday this journey is skipped with that reason and not passed.
 */
const A_DAY_FOR_THE_JOURNEY_MS = 5 * 60 * 1000;
const PHOTOGRAPHED = 4;
const COUNTED = 4;
/** The two vendors of the arranged run are named for what they are, by the dispatch summary of their stops. */
const PHOTO_VENDOR = 'Fixture Kente Crafts';
const BLIND_VENDOR = 'Fixture Adwoa Stalls';
const RUN_CODE = 'ACC-MF-HXJ2MN';
const ZONE = 'Madina/Adenta';
const GUARD_WAIT_MS = 750;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

interface HandedOver {
  readonly manifestId: string;
  readonly photo: { readonly id: string; readonly code: string };
  readonly blind: { readonly id: string; readonly code: string };
}

/**
 * The rider hands the run over through the real route, as the custody holder: one row for each collected request, each with the number counted. The rider challenge limit counts a rolling minute: the minute the
 * earlier journeys used has passed by now unless they ran very fast, and when its admissions have been cleaned away there is nothing to age; only that case is let go by.
 */
async function handOver(rider: RiderState, database: string): Promise<HandedOver> {
  try {
    await arrange(database, 'lapse-rider-challenge-window');
  } catch (error) {
    if (!(error instanceof Error) || !error.message.includes('changed no row')) throw error;
  }
  const signedIn = await rider.handset.signIn(rider.phone, rider.pin);
  expect(signedIn.status).toBe(200);
  const token = signedIn.token ?? '';
  const list = await rider.handset.call('GET', '/api/v1/pickup-manifests?state=IN_PROGRESS', token);
  expect(list.status).toBe(200);
  const run = (list.body.items as { id: string; code: string }[]).find(
    (item) => item.code === RUN_CODE,
  );
  expect(run).toBeDefined();
  const manifestId = run?.id ?? '';
  const read = await rider.handset.call('GET', `/api/v1/pickup-manifests/${manifestId}`, token);
  expect(read.status).toBe(200);
  const stops = (read.body.stops as { sequence: number; pickup_request_id: string }[]).toSorted(
    (a, b) => a.sequence - b.sequence,
  );
  expect(stops).toHaveLength(2);
  const counts = [PHOTOGRAPHED, COUNTED];
  const handed = await rider.handset.call(
    'POST',
    `/api/v1/pickup-manifests/${manifestId}/hub-handover`,
    token,
    {
      body: {
        rows: stops.map((stop, at) => ({
          pickup_request_id: stop.pickup_request_id,
          declared_count: counts[at],
        })),
        captured_at: new Date(Date.now() - 60_000).toISOString(),
      },
      headers: { 'if-match': read.etag ?? '', 'idempotency-key': randomUUID() },
    },
  );
  expect(handed.status).toBe(201);
  const intakes = handed.body as unknown as { id: string; code: string }[];
  const [photo, blind] = intakes;
  if (photo === undefined || blind === undefined)
    throw new Error('the handover opened two intakes');
  expect(photo.id).toMatch(UUID);
  return { manifestId, photo, blind };
}

/** The save is pressed the way a person presses it: after the moment in which a press is ignored (a price that has just appeared) has passed. */
async function pressSave(page: Page, save: Locator): Promise<void> {
  await expect(save).toBeVisible();
  await page.waitForTimeout(GUARD_WAIT_MS);
  await save.click();
}

/** What the officer knows of the parcel in front of them, typed into the form. */
async function fillIn(page: Page, recipient: string): Promise<void> {
  await page.getByLabel('Recipient’s name').fill(recipient);
  await page.getByLabel('Recipient’s phone').fill('024 765 4321');
  await page.getByLabel('Delivery address').fill('7 Spintex Road, near the mall');
  await page.getByRole('radio', { name: 'Medium' }).check();
}

/**
 * An order made in one step on the real API: the form is filled in, **the address is placed by the officer's choice of a zone** (no alias is seeded, so no zone matches it: the hub's zones are offered with the reason the
 * contract takes), the price comes beside the form by itself, and the save says it. Returns the price the save said and the code the order was given.
 */
async function makeTheOrder(
  page: Page,
  recipient: string,
): Promise<{ price: string; code: string }> {
  await fillIn(page, recipient);
  const group = page.getByRole('group', { name: /Which zone is it\?/ });
  await expect(group).toBeVisible();
  await group.getByRole('radio', { name: ZONE }).check();
  await page.getByLabel(/Why this zone/).fill('The sender said it is in Adenta');
  const save = page.getByRole('button', { name: /^Save the order at / });
  await expect(save).toBeVisible();
  const price = /GH₵[\d,]+\.\d{2}/.exec((await save.textContent()) ?? '')?.[0] ?? '';
  expect(price).not.toBe('');
  await pressSave(page, save);
  const saved = page.getByText(/^Order ACC-OR-[A-Z0-9]+ is saved\.$/);
  await expect(saved).toBeVisible();
  const code = /ACC-OR-[A-Z0-9]+/.exec((await saved.textContent()) ?? '')?.[0] ?? '';
  return { price, code };
}

/** What the officer asks for on the order's page: the new address and the reason, and the words the dialog answers with. */
async function askToSend(page: Page, address: string, done: RegExp): Promise<void> {
  await page.getByRole('button', { name: 'Send to another address' }).click();
  const dialog = page.getByRole('alertdialog');
  await dialog.getByLabel(/New address/).fill(address);
  await dialog.getByLabel(/Why the address changes/).fill('The recipient gave the address again');
  await dialog.getByRole('button', { name: 'Ask a senior officer' }).click();
  // The answer is told on the page the dialog was opened from, beside the link to the request.
  await expect(page.getByText(done)).toBeVisible();
}

/** The checker opens the change of an order from the queue and reads what the screen says it is deciding on. */
async function openChange(
  page: Page,
  code: string,
  view: 'Waiting' | 'Approved',
  address?: RegExp,
): Promise<void> {
  await page.goto('/order-terms-changes');
  await expectHeading(page, 'Changes of address');
  await page.getByRole('tab', { name: view }).click();
  // An order that was moved more than once is listed once for each change: the one wanted is the row that says where it goes.
  const rows = page.getByRole('row').filter({ hasText: address ?? new RegExp(code) });
  await rows
    .getByRole('button', { name: new RegExp(`Open the change: ${code}`) })
    .first()
    .click();
}

/** The text of a fact of the change, by its label. */
const factOf = (page: Page, label: string): Locator =>
  page
    .locator('dt', {
      hasText: new RegExp('^' + label.replace(/[.*+?^$()|[\]\\]/g, (found) => '\\' + found) + '$'),
    })
    .locator('xpath=following-sibling::dd[1]');

/**
 * The change of the address of an order, three times, through the screens and the real API: (1) a reroute to another zone of the same service area, at the same price; (2) a repricing to another service area, whose
 * dearer share the recipient agrees to first (the officer who asked records it as it was received, on WhatsApp, and the checker who decides is another officer: the owner's decision 1 of 22 December 2026), and whose
 * notices go to the sender and to the recipient (the recipient's own new amount, in a text the real worker relays into the capture sink); (3) a second change, another street of the zone the order now goes to, which
 * the checker is shown at **the price in force**, the price the repricing made, and not the one the order was first priced at.
 */
async function changesOfAddress(
  { page, context, stack }: Pick<JourneyContext, 'page' | 'context' | 'stack'>,
  world: ReturnType<typeof worldOf>,
  code: string,
  orderUrl: string,
): Promise<void> {
  const database = stack.database.name;
  const ama = world.person('ama.accra');
  const admin = world.person('ada');
  // The seed holds no zone alias, so no address is placed by the server: two names are arranged, one for a zone of the order's own service area and one for another service area.
  expect(await arrange(database, 'add-zone-alias', 'tema', 'TEMA')).toBe(1);
  expect(await arrange(database, 'add-zone-alias', 'kasoa', 'KASOA_CORRIDOR')).toBe(1);
  // The seed prices a corridor at the flat fee of Accra & Tema on its batch day, Friday, and at its off-day fee on any other day the hub serves: an order committed for a Friday (every order made on a Thursday) shows no difference
  // when it is moved to Kasoa. The batch day is moved to a day the hub does not serve, so every day it does serve is an off day and the repricing below always changes the price, on whatever day the journey runs.
  expect(await arrange(database, 'set-corridor-batch-day', 'KASOA_CORRIDOR', 'SUN')).toBe(1);

  const decide = async (
    view: 'Waiting',
    check: (fact: (label: string) => Locator) => Promise<void>,
  ) => {
    await clearBrowser(context);
    await signInAs(page, admin);
    await openChange(page, code, view);
    await expect(page.getByText('Waiting for a decision').first()).toBeVisible();
    await check((label) => factOf(page, label));
    await page.getByRole('button', { name: 'Approve' }).click();
    await page.getByRole('alertdialog').getByRole('button', { name: 'Yes, approve' }).click();
    await expect(page.getByText('The change of address was approved.')).toBeVisible();
  };
  const asAma = async () => {
    await clearBrowser(context);
    await signInAs(page, ama);
    await page.goto(orderUrl);
    await expect(page.getByText(code).first()).toBeVisible();
  };
  const priceNow = async (fact: (label: string) => Locator): Promise<string> =>
    /GH₵[\d,]+\.\d{2}/.exec((await fact('Price now').textContent()) ?? '')?.[0] ?? '';
  /**
   * The officer who asked records what the recipient agreed to pay, as they received it (the owner's decisions 1 and 7 of 22 December 2026): the recipient's share rises, so the agreement is asked for whatever the
   * change is behind, the page says it is not recorded, the officer says how it was received (nothing is chosen for them) and confirms, and the facts then say it is recorded, how and by whom. Arranged data: no call
   * is made here (the agreement is the officer's own record of what they were told); the checker who decides next is another officer.
   */
  const records = async (address: RegExp, how: string, told: RegExp): Promise<void> => {
    await openChange(page, code, 'Waiting', address);
    await expect(factOf(page, 'The recipient’s agreement')).toContainText('Not recorded');
    await page.getByRole('radio', { name: how }).check();
    await page.getByRole('button', { name: 'Record the agreement' }).click();
    await page.getByRole('alertdialog').getByRole('button', { name: 'Yes, record it' }).click();
    await expect(page.getByText('The recipient’s agreement is recorded.')).toBeVisible();
    await expect(factOf(page, 'How it was recorded')).toContainText(told);
    await expect(factOf(page, 'The recipient’s agreement')).toContainText('agreed to pay');
  };

  // (1) A reroute to another zone of the same service area: the price stays.
  await askToSend(page, '5 Community 5 Road, Tema', /The price stays the same\./);
  let original = '';
  await decide('Waiting', async (fact) => {
    await expect(fact('What changes')).toContainText('Same price');
    original = await priceNow(fact);
    expect(original).not.toBe('');
    await expect(fact('Price after')).toHaveText(original);
    await expect(fact('People told')).toContainText('Nobody needs telling');
  });

  // (2) A repricing to another service area: the checker is shown the difference and who pays what, and approves; both notices are written with the decision.
  await asAma();
  await askToSend(
    page,
    '9 Kasoa Main Road, near the junction',
    /The price will be worked out again\./,
  );
  // The recipient's share rises, so the officer who asked records the recipient's agreement before the checker decides: received on WhatsApp, as it was.
  await records(/9 Kasoa Main Road/, 'In a message on WhatsApp', /in a message on WhatsApp/);
  let repriced = '';
  await decide('Waiting', async (fact) => {
    await expect(fact('What changes')).toContainText('New price');
    await expect(fact('Price now')).toHaveText(original);
    await expect(fact('Difference')).toContainText(/GH₵[\d,]+\.\d{2} more/);
    repriced = /GH₵[\d,]+\.\d{2}/.exec((await fact('Price after').textContent()) ?? '')?.[0] ?? '';
    expect(repriced).not.toBe(original);
    await expect(fact('Paid like this after')).toContainText(`the recipient pays ${repriced}`);
    await expect(fact('People told')).toContainText(
      'each person whose own share changes is told what they will pay',
    );
  });
  // The recipient's text is relayed by the real worker into the capture sink: it names the order and the recipient's own new amount, and what became of it is told on the change.
  const text = (await world.inbox.nextText({ to: '+233201234567' })).text.reveal();
  expect(text).toContain(code);
  expect(text).toMatch(/GHS \d+\.\d{2}/);
  expect(text).not.toMatch(/Kasoa|Tema|Madina/i);
  // **One figure**: what the checker was shown, what was saved on the order and what the notice says agree.
  const saved = await savedOrder(page, orderUrl);
  expect(saved.recipientMinor, 'the amount saved is the amount the checker was shown').toBe(
    minorOf(repriced),
  );
  expect(text, 'the notice says the amount saved').toContain(spokenOf(saved.recipientMinor));
  await expect(async () => {
    await openChange(page, code, 'Approved', /9 Kasoa Main Road/);
    await expect(factOf(page, 'People told')).toContainText(
      /The recipient’s text (was sent; the network has not confirmed it yet|was delivered)\./,
    );
  }).toPass({ timeout: 60_000, intervals: [2000] });

  // (3) A second change: another street of the zone the order now goes to. The checker is shown the price in force, the price the repricing made.
  await asAma();
  await askToSend(page, '12 Kasoa Market Road, behind the mosque', /The price stays the same\./);
  await decide('Waiting', async (fact) => {
    await expect(fact('Price now')).toHaveText(repriced);
    await expect(fact('Price after')).toHaveText(repriced);
    await expect(fact('Difference')).toHaveText('No difference');
  });

  // The order says where it goes now, at the price in force, and that its address was changed three times.
  await asAma();
  await expect(page.getByText('The address has been changed 3 times.')).toBeVisible();
  await expect(page.getByText(repriced).first()).toBeVisible();

  // (4) A payer correction after the three changes: the sender is to pay all of it. The checker is shown the price in force (the price the repricing made), not the one the order was first priced at; what is saved and what
  // the recipient's notice says is the figure the checker read; a retry of the decision under its key applies nothing twice and writes no second notice.
  const sink = stack.captureDirectory ?? '';
  const textsBefore = readTexts(sink).length;
  await page.getByRole('button', { name: 'Change who pays' }).click();
  const asking = page.getByRole('alertdialog');
  await asking.getByRole('radio', { name: 'The sender pays all of it' }).check();
  await asking.getByLabel(/Why should it change\?/).fill('The vendor will pay for this parcel');
  await asking.getByRole('button', { name: 'Ask for the change' }).click();
  await expect(
    page.getByText(/The change was asked for\. A senior officer decides it\./),
  ).toBeVisible();

  await clearBrowser(context);
  await signInAs(page, admin);
  const decisions: { key: string; url: string; body: string }[] = [];
  page.on('request', (request) => {
    if (
      request.method() === 'POST' &&
      /\/payer-corrections\/[^/]+\/decision$/.test(request.url())
    ) {
      decisions.push({
        key: request.headers()['idempotency-key'] ?? '',
        url: new URL(request.url()).pathname,
        body: request.postData() ?? '',
      });
    }
  });
  await page.goto('/payer-corrections');
  await expectHeading(page, 'Changes of who pays');
  await page.getByRole('tab', { name: 'Waiting' }).click();
  await page.getByRole('button', { name: new RegExp(`Open the change: ${code}`) }).click();
  await expect(factOf(page, 'Price (fixed)')).toHaveText(repriced);
  await expect(factOf(page, 'Paid like this now')).toContainText(`the recipient pays ${repriced}`);
  await expect(
    factOf(page, 'Asked for').locator('xpath=../following-sibling::div[1]//dd'),
  ).toContainText(`The sender pays ${repriced} and the recipient pays GH₵0.00.`);
  await page.getByRole('button', { name: 'Approve' }).click();
  // The sender is to pay all of it, so the sender's own share goes up and the sender's consent is recorded with the decision (contract 5.209.0): how it was given and who gave it, nothing chosen for the officer.
  const approving = page.getByRole('alertdialog');
  await approving.getByRole('radio', { name: 'On a phone call' }).check();
  await approving.getByLabel(/Who gave it/).fill('The shop owner');
  await approving.getByRole('button', { name: 'Yes, approve' }).click();
  await expect(page.getByText('The change was approved.')).toBeVisible();
  expect(decisions).toHaveLength(1);
  const decision = decisions[0] ?? { key: '', url: '', body: '' };
  expect(decision.key).not.toBe('');

  // What was saved is what the checker was shown.
  const after = await savedOrder(page, orderUrl);
  expect(after.senderMinor, 'the sender pays what the checker read').toBe(minorOf(repriced));
  expect(after.recipientMinor).toBe(0);
  const adjustments = await fromPage(page, 'GET', `/api/v1${new URL(orderUrl).pathname}`);
  const before = (adjustments.body as { terms_in_force: { adjustments: unknown[] } }).terms_in_force
    .adjustments.length;
  // The recipient's text names the order and the recipient's own new amount.
  const notice = (await world.inbox.nextText({ to: '+233201234567' })).text.reveal();
  expect(notice).toContain(code);
  expect(notice).toContain(spokenOf(after.recipientMinor));
  expect(notice).toMatch(/what you pay for delivery/i);

  // The retry, once, under the key the screen sent: the answer is the one it gave, the order has one adjustment more than before the correction and none more after the retry, and no second text is written.
  const current = await fromPage(page, 'GET', decision.url.replace('/decision', ''));
  const retried = await fromPage(page, 'POST', decision.url, {
    body: JSON.parse(decision.body) as unknown,
    headers: { 'idempotency-key': decision.key, 'if-match': current.etag ?? '' },
  });
  expect(retried.status).toBe(200);
  expect(
    (retried.body as { resulting_allocation: { sender_minor: number } }).resulting_allocation
      .sender_minor,
  ).toBe(minorOf(repriced));
  const again = await savedOrder(page, orderUrl);
  expect(again).toEqual(after);
  const afterRetry = await fromPage(page, 'GET', `/api/v1${new URL(orderUrl).pathname}`);
  expect(
    (afterRetry.body as { terms_in_force: { adjustments: unknown[] } }).terms_in_force.adjustments
      .length,
    'the retry applied nothing twice',
  ).toBe(before);
  await new Promise<void>((resolve) => {
    setTimeout(resolve, 6000);
  });
  expect(
    readTexts(sink).length - textsBefore,
    'one text for the recipient, whatever the retries',
  ).toBe(1);
}

/** The money of a figure written `GH₵85.00`, in pesewas. */
const minorOf = (written: string): number => {
  const [cedis = '0', pesewas = '0'] = written.replace(/[^0-9.]/g, '').split('.');
  return Number(cedis) * 100 + Number(pesewas.padEnd(2, '0'));
};

/** The figure as a text says it: `GHS 85.00`. */
const spokenOf = (minor: number): string =>
  `GHS ${String(Math.trunc(minor / 100))}.${String(minor % 100).padStart(2, '0')}`;

/** What the order holds now, as its own read says it, in pesewas: the portions of the two payers. */
async function savedOrder(
  page: Page,
  orderUrl: string,
): Promise<{ senderMinor: number; recipientMinor: number }> {
  const read = await fromPage(page, 'GET', `/api/v1${new URL(orderUrl).pathname}`);
  const allocation = (
    read.body as { payer_allocation: { sender_minor: number; recipient_minor: number } }
  ).payer_allocation;
  return { senderMinor: allocation.sender_minor, recipientMinor: allocation.recipient_minor };
}

/** The journey, with what the page said when a step failed added to the failure (the same as the manifest journey: the recorders are off). */
export async function ordersAndClose(journey: JourneyContext): Promise<void> {
  const wait = msToWaitForADay(A_DAY_FOR_THE_JOURNEY_MS);
  if (wait > 0) {
    test.setTimeout(test.info().timeout + wait + 5000);
    await new Promise<void>((resolve) => {
      setTimeout(resolve, wait);
    });
  }
  const today = hubToday();
  test.skip(
    !hubRunsOn(today),
    `The hub does not run on ${today}, a Sunday: it works Monday to Saturday (MSC-DEC-149), and a run is for a day the hub works, so this journey has nothing to walk today. It is not passed; it runs on every other day.`,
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

async function walk({ page, context, stack }: JourneyContext, day: string): Promise<void> {
  const world = worldOf(stack);
  const ama = world.person('ama.accra');
  const vendor = world.vendor;
  const rider = world.riders.get('one');
  if (vendor === undefined || rider === undefined) {
    throw new Error('The vendor and rider journeys run before the orders journey.');
  }
  const database = stack.database.name;
  // The lists and the pool of these screens are tables where there is room and cards where there is not (a window of 1280 pixels with the menu open draws cards): the journey asks for the table, the screen the officer of the hub floor reads.
  await page.setViewportSize({ width: 1600, height: 1000 });

  // The run the rider collected, handed over through the real route: two intakes at the start of their check-in.
  expect(
    await arrange(
      database,
      'add-collected-run',
      rider.phone,
      vendor.identifier,
      day,
      String(PHOTOGRAPHED),
      String(COUNTED),
    ),
  ).toBe(1);
  const run = await handOver(rider, database);

  // Session 1: the orders are begun from the photos while the check-in is open, and the vendor is checked in.
  await signInAs(page, ama);
  await page.goto(`/receiving/${run.manifestId}`);
  const section = page.getByRole('region', { name: PHOTO_VENDOR });
  await expect(section).toBeVisible();
  await section.getByRole('link', { name: 'Start orders from the photos' }).click();
  await expectHeading(page, `Orders for ${PHOTO_VENDOR}`);
  await expect(page.getByRole('tab', { name: /Not here yet/ })).toHaveAttribute(
    'aria-selected',
    'true',
  );
  await page.getByRole('link', { name: 'Make the next order' }).first().click();
  const early: string[] = [];
  for (const parcel of [1, 2]) {
    await expectHeading(page, `Make an order for parcel ${String(parcel)}`);
    early.push((await makeTheOrder(page, `Early Recipient ${String(parcel)}`)).code);
    await expect(page.getByText(/The order waits for its parcel\./)).toBeVisible();
    if (parcel === 1) await page.getByRole('link', { name: 'Make the next order' }).click();
  }
  // An order made early is a quote: the vendor's page says the two wait for their parcels.
  await page.getByRole('link', { name: 'Back to the orders' }).click();
  await expect(
    page.getByRole('table', { name: 'Parcels and orders' }).getByText('Waiting for its parcel'),
  ).toHaveCount(2);

  // The vendor is checked in against its photos: all four parcels are here, which confirms the two orders and fixes their prices.
  await page.goto(`/receiving/${run.manifestId}`);
  await section.getByRole('button', { name: `All ${String(PHOTOGRAPHED)} here` }).click();
  await page
    .getByRole('alertdialog')
    .getByRole('button', { name: `Yes, all ${String(PHOTOGRAPHED)} are here` })
    .click();
  await expect(section.getByRole('link', { name: 'Make orders' })).toBeVisible();

  // Session 2: the two early orders are confirmed; a parcel is marked as waited on, passed over, and ordered later; an order is made in one step at the price shown; a recipient is corrected; the vendor is closed.
  await clearBrowser(context);
  await signInAs(page, ama);
  await page.goto(`/intakes/${run.photo.id}/orders`);
  await expectHeading(page, `Orders for ${PHOTO_VENDOR}`);
  await page.getByRole('tab', { name: /^Confirmed/ }).click();
  const rows = page.getByRole('table', { name: 'Parcels and orders' });
  await expect(rows.getByText('Confirmed — price fixed')).toHaveCount(2);
  await rows.getByRole('link', { name: 'Open order: Parcel 1' }).click();
  await expect(page.getByText('Confirmed: its price is fixed.')).toBeVisible();
  await expect(page.getByText('Fixed price')).toBeVisible();
  await expect(page.getByText(early[0] ?? '').first()).toBeVisible();

  // The next parcel that needs an order is the third: the officer is waiting on the vendor's details for it, marks it, and the next order is the fourth.
  await page.goto(`/intakes/${run.photo.id}/orders`);
  await page.getByRole('link', { name: 'Make the next order' }).first().click();
  await expectHeading(page, 'Make an order for parcel 3');
  await page.getByRole('button', { name: 'Waiting for the vendor’s details' }).click();
  const mark = page.getByRole('alertdialog');
  await mark.getByLabel(/What you asked, and how/).fill('Called the vendor, waiting on WhatsApp');
  await mark.getByRole('button', { name: 'Mark the parcel' }).click();
  await expectHeading(page, 'Make an order for parcel 4');
  const fourth = await makeTheOrder(page, 'Ama Mensah');

  // Nothing is left to order but the parcel that is waited on: the screen says so and leads to it.
  await page.getByRole('link', { name: 'Make the next order' }).click();
  await expect(
    page.getByText('Every parcel that is left is waiting for the vendor’s details.'),
  ).toBeVisible();
  await page.getByRole('link', { name: 'See the parcels that wait' }).click();
  await expect(rows.getByText('Called the vendor, waiting on WhatsApp')).toBeVisible();
  await rows.getByRole('link', { name: 'Make order: Parcel 3' }).click();
  await expectHeading(page, 'Make an order for parcel 3');
  await makeTheOrder(page, 'Kofi Boateng');

  // The order made in one step is at the price its save said, and fixed.
  await page.goto(`/intakes/${run.photo.id}/orders`);
  await page.getByRole('tab', { name: /^Confirmed/ }).click();
  await rows.getByRole('link', { name: 'Open order: Parcel 4' }).click();
  await expect(page.getByText(fourth.code).first()).toBeVisible();
  const price = page
    .getByRole('region', { name: 'The price' })
    .getByText('Fixed price')
    .locator('xpath=following-sibling::*[1]');
  await expect(price).toHaveText(fourth.price);

  // A recipient's name and phone are corrected with a reason, and the history says which parts, never what they were.
  await page.getByRole('button', { name: 'Correct the recipient' }).click();
  const correction = page.getByRole('alertdialog');
  await correction.getByLabel(/Recipient’s name/).fill('Ama Mensah-Owusu');
  await correction.getByLabel(/Recipient’s phone/).fill('020 123 4567');
  await correction
    .getByLabel(/Why are you correcting this\?/)
    .fill('The surname and the number had a mistake');
  const orderUrl = page.url();
  await correction.getByRole('button', { name: 'Save the correction' }).click();
  await expect(
    page.getByText(`The recipient of order ${fourth.code} was corrected.`),
  ).toBeVisible();
  await expect(
    page.getByText('Corrected the recipient: the name and the phone number.'),
  ).toBeVisible();

  // The order goes to another address (S1.39g, Run K): a reroute at the same price, a repricing whose notice goes to the recipient, and a second change that starts from where the order goes now. Each is asked by
  // Ama and decided by a Platform Admin, as the maker-checker rule asks (the real routes; the notice is relayed by the real delivery worker into the capture sink).
  await changesOfAddress({ page, context, stack }, world, fourth.code, orderUrl);

  // Every parcel has an order: the vendor is closed, and its summary lists the four orders.
  await page.goto(`/intakes/${run.photo.id}/close`);
  await expect(
    page.getByText('Every parcel received has an order. You can close this vendor.'),
  ).toBeVisible();
  await page.getByRole('button', { name: 'Close this vendor' }).click();
  await page.getByRole('alertdialog').getByRole('button', { name: 'Yes, close it' }).click();
  await expect(page.getByText('The vendor is closed.')).toBeVisible();
  await page.getByRole('link', { name: 'See the summary' }).click();
  await expectHeading(page, `Summary for ${PHOTO_VENDOR}`);
  await expect(page.getByRole('table', { name: 'Order' }).getByRole('row')).toHaveCount(
    PHOTOGRAPHED + 1,
  );

  // Session 3: the vendor counted without photos is counted, ordered (the code of each order, and where the vendor stands in its count), and closed by a senior officer with parcels still to order.
  await clearBrowser(context);
  await signInAs(page, ama);
  await page.goto(`/receiving/${run.manifestId}`);
  const blind = page.getByRole('region', { name: BLIND_VENDOR });
  await expect(blind).toBeVisible();
  await blind.getByRole('link', { name: 'Count the parcels' }).click();
  await page.getByRole('textbox', { name: /Parcels counted/ }).fill(String(COUNTED));
  await page.getByRole('button', { name: 'Review the count' }).click();
  await page
    .getByRole('alertdialog', { name: `Record a count of ${String(COUNTED)} parcels?` })
    .getByRole('button', { name: 'Record the count' })
    .click();
  // The count is recorded once, and the officer is brought to the vendor's record: nothing is ordered before the page says so.
  await expectHeading(page, run.blind.code);
  await page.goto(`/intakes/${run.blind.id}/orders`);
  await expectHeading(page, `Orders for ${BLIND_VENDOR}`);
  await page.getByRole('link', { name: 'Make an order' }).first().click();
  for (const made of [1, 2]) {
    await makeTheOrder(page, `Counted Recipient ${String(made)}`);
    await expect(page.getByText('Write this code on the parcel.')).toBeVisible();
    await expect(
      page.getByText(`Order ${String(made)} of ${String(COUNTED)} for this vendor.`),
    ).toBeVisible();
    if (made === 1) await page.getByRole('link', { name: 'Make the next order' }).click();
  }
  await page.goto(`/intakes/${run.blind.id}/close`);
  await expect(page.getByText(/Some parcels received still have no order\./)).toBeVisible();
  await page
    .getByLabel(/Why are you closing with parcels still to order\?/)
    .fill('The vendor will bring the last two parcels’ details tomorrow.');
  await page.getByRole('button', { name: 'Close with a reason' }).click();
  await page.getByRole('alertdialog').getByRole('button', { name: 'Yes, close it' }).click();
  await expect(page.getByText('The vendor is closed, with parcels still to order.')).toBeVisible();
  await page.goto('/closed-vendors');
  await expectHeading(page, 'Closed with parcels left');
  await expect(page.getByText(BLIND_VENDOR).first()).toBeVisible();
}
