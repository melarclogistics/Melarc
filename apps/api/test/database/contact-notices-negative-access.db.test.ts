import { randomUUID } from 'node:crypto';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import type { TestClient, TestResponse } from '../../src/test-support/test-client.js';
import { BUNDLE_IDS } from '../../src/tools/seed/bundles.js';
import { arrangedDeliveryRun } from './support/delivery-runs.js';
import { doorstepOrders } from './support/doorstep-orders.js';
import { manifestDays, type ManifestDays } from './support/manifest-days.js';
import {
  effectsOf,
  formsOfNumber,
  refusalOf,
  renewed,
  revoked,
  signedInVendor,
  sinksText,
  versionOf,
} from './support/negative-access.js';
import { arrangedRider, type ArrangedRider } from './support/runs.js';
import { seedHubConfiguration } from './support/seeded.js';
import { API, HUB_A, HUB_B, OPS, type Actor } from './support/staff-routes.js';
import {
  startVendorRoutes,
  VENDOR,
  type ArrangedVendor,
  type VendorRoutes,
} from './support/vendor-routes.js';

/**
 * SLICE-002, Batch 12, Part D1 (family 3 of 4): **a sender's side of a held parcel, an officer's record of an instruction and the notices they cause refuse whoever may not make or read them**, at the five
 * surfaces of `standards/engineering-standards.md` section 3.1 and for the rows of `standards/security-test-matrix.md` they are held to (`GBT-H1`, `GBT-H2` for the envelope of a notice, `GBT-I1` to `GBT-I6` for the
 * writes' retries). The four operations are `submitVendorContactAssistance`, `recordVendorHoldInstruction`, `recordContactInstruction` and `getOrderContactException`. For each, **a valid control succeeds** and
 * **each principal that must be refused is refused with its own status and code and leaves nothing behind**: a Vendor that does not own the parcel is told what it is told of a parcel that is not there, staff are
 * refused what is the Vendor's, a Vendor and a rider what is Ops's, another hub's officer what is not its hub's, and what a Vendor is shown of its own exception is the sender's projection, never the staff's.
 *
 * `pnpm --filter @melarc/api exec vitest run --project database test/database/contact-notices-negative-access.db.test.ts`
 */
let routes: VendorRoutes;
let days: ManifestDays;
let vendor: ArrangedVendor;
let otherVendor: ArrangedVendor;
let vendorBrowser: TestClient;
let otherBrowser: TestClient;
let officer: Actor;
let officerB: Actor;
let finance: Actor;
let holder: ArrangedRider;

let exception = '';
let instructed = '';
let stranger = '';
let declined = '';

interface Caller {
  readonly client: TestClient;
  readonly origin: string | null;
}
const staff = (actor: Actor): Caller => ({ client: actor.client, origin: OPS });
const riding = (rider: ArrangedRider): Caller => ({ client: rider.client, origin: null });
const sending = (client: TestClient): Caller => ({ client, origin: VENDOR });
const anOfficer = (): Promise<Actor> => routes.actor(BUNDLE_IDS.opsStaff, HUB_A);

const NO_ANSWER = { outcome: 'unreachable', reason_code: 'NO_ANSWER' } as const;
const DECLINED = {
  outcome: 'unreachable',
  reason_code: 'RECIPIENT_DECLINED',
  note: 'Says she no longer wants it',
} as const;
const NUMBER = '+233240831234';
const ASSISTANCE = {
  response_type: 'ALTERNATIVE_CONTACT',
  contact_number: '024 083 1234',
  contact_name: 'Kofi',
};
const HOLD = { instruction_type: 'MORE_TIME_REQUESTED' };
const INSTRUCTION = {
  source: 'TELEPHONE',
  kind: 'ALTERNATIVE_CONTACT',
  contact_number: '+233240831234',
  from_name: 'Ama, the shop',
};

beforeAll(async () => {
  routes = await startVendorRoutes();
  await seedHubConfiguration(routes.database);
  days = await manifestDays(routes.admin);
  vendor = await routes.vendor();
  otherVendor = await routes.vendor();
  vendorBrowser = await signedInVendor(routes, vendor);
  otherBrowser = await signedInVendor(routes, otherVendor);
  officer = await anOfficer();
  officerB = await routes.actor(BUNDLE_IDS.opsStaff, HUB_B);
  finance = await routes.actor(BUNDLE_IDS.finance, HUB_A);
  holder = await arrangedRider(routes.kit, routes.admin, HUB_A);
  const parcels = ['exception', 'instructed', 'declined'].map((name, index) => ({
    name: `Notice ${name}`,
    phone: `+23324083${String(2000 + index)}`,
    address: `${String(index + 1)} Notice Refusal Street`,
    date: days.day,
  }));
  const made = await doorstepOrders(routes, vendor, days, parcels);
  [exception = '', instructed = '', declined = ''] = made;
  await arrangedDeliveryRun(routes.admin, {
    orders: made,
    date: days.day,
    rider: holder.id,
    released: true,
  });
  // A parcel of the other Vendor: the first Vendor may not read or write it, whatever it is told of its own.
  [stranger = ''] = await doorstepOrders(routes, otherVendor, days, [
    { name: 'Notice other', phone: '+233240833000', address: '7 Other Street', date: days.day },
  ]);
  await arrangedDeliveryRun(routes.admin, {
    orders: [stranger],
    date: days.day,
    rider: holder.id,
    released: true,
  });
  // The exception: a call that was not answered, on each parcel the Vendor may then answer.
  for (const order of [exception, instructed, declined, stranger]) {
    const answered = await holder.client.post(
      `${API}/orders/${order}/confirmation/attempts`,
      {
        contact_version: await versionOf(routes, order),
        ...(order === declined ? DECLINED : NO_ANSWER),
      },
      { headers: { 'Idempotency-Key': randomUUID() } },
    );
    if (answered.status !== 201) throw new Error(`the arranged call failed: ${answered.text}`);
  }
}, 300_000);

afterAll(async () => {
  await routes.stop();
});

const post = (
  who: Caller,
  path: string,
  body: Record<string, unknown> = {},
  key: string = randomUUID(),
): Promise<TestResponse> =>
  who.client.post(`${API}${path}`, body, {
    ...(who.origin === null ? {} : { origin: who.origin }),
    headers: { 'Idempotency-Key': key },
  });

async function refused(
  label: string,
  order: string,
  ask: () => Promise<TestResponse>,
  expected: [number, string],
): Promise<void> {
  const before = await effectsOf(routes, order);
  expect(refusalOf(await ask()), label).toEqual(expected);
  expect(await effectsOf(routes, order), `${label} wrote nothing`).toEqual(before);
}

const strip = (text: string): string => text.replace(/"request_id":"[^"]+"/, '');

describe('the Vendor’s own submissions (API surface; effects; GBT-I1 to GBT-I6)', () => {
  const kinds = [
    ['submitVendorContactAssistance', 'contact-assistance', ASSISTANCE, 202, 'contact_instruction'],
    ['recordVendorHoldInstruction', 'hold-instruction', HOLD, 201, 'vendor_hold_instruction'],
  ] as const;

  // Break caught: a Vendor that writes to a parcel it did not send, a refusal of another Vendor's parcel that differs from a missing one (an oracle for another sender's parcels), staff or a rider that may make a sender's
  // submission, or a refusal that leaves a row, an event or a notice.
  it.each(kinds)(
    '%s: the sender of the parcel makes it, and every other principal is refused with nothing written',
    async (_name, path, body, status, table) => {
      const at = `/orders/${exception}/${path}`;
      await refused('another Vendor', exception, () => post(sending(otherBrowser), at, body), [
        404,
        'NOT_FOUND',
      ]);
      // The other Vendor is told what it is told of an order that is not there: nothing separates the two.
      expect(strip((await post(sending(otherBrowser), at, body)).text)).toEqual(
        strip((await post(sending(otherBrowser), `/orders/${randomUUID()}/${path}`, body)).text),
      );
      await refused('an officer of the hub', exception, () => post(staff(officer), at, body), [
        403,
        'PERMISSION_DENIED',
      ]);
      await refused('Finance', exception, () => post(staff(finance), at, body), [
        403,
        'PERMISSION_DENIED',
      ]);
      await refused('an officer of another hub', exception, () => post(staff(officerB), at, body), [
        403,
        'PERMISSION_DENIED',
      ]);
      await refused('a rider', exception, () => post(riding(holder), at, body), [
        403,
        'PERMISSION_DENIED',
      ]);
      const before = await effectsOf(routes, exception);
      const made = await post(sending(vendorBrowser), at, body);
      expect(made.status, made.text).toBe(status);
      const after = await effectsOf(routes, exception);
      expect(after[table]).toBe(Number(before[table]) + 1);
      // A sender's word changes no number and no place: the recipient of the order is as it was.
      const [row] = await routes.rows<{ phone: string }>(
        `select recipient ->> 'phone' as phone from "order" where id = $1`,
        [exception],
      );
      expect(row?.phone).toBe('+233240832000');
    },
  );

  // Break caught (`GBT-I1`, `GBT-I3`, `GBT-I4`, `GBT-I6`): a key that is one namespace for every Vendor, a retry that is not the first answer, a changed body accepted under the key, or a stored answer told to a Vendor session that is gone.
  it('keeps a key to its Vendor and its request, and tells no stored answer to a session another sign-in displaced', async () => {
    const at = `/orders/${instructed}/hold-instruction`;
    const key = randomUUID();
    const first = await post(sending(vendorBrowser), at, HOLD, key);
    expect(first.status, first.text).toBe(201);
    const stored = await effectsOf(routes, instructed);
    const again = await post(sending(vendorBrowser), at, HOLD, key);
    expect([again.status, again.text]).toEqual([201, first.text]);
    expect(
      refusalOf(await post(sending(vendorBrowser), at, { instruction_type: 'FEE_COVERED' }, key)),
    ).toEqual([409, 'IDEMPOTENCY_KEY_CONFLICT']);
    expect(await effectsOf(routes, instructed)).toEqual(stored);
    // The other Vendor, with the same text, executes on its own and is refused what is not its parcel: no replay of the first Vendor's answer.
    const theirs = await post(sending(otherBrowser), at, HOLD, key);
    expect(refusalOf(theirs)).toEqual([404, 'NOT_FOUND']);
    expect(theirs.text).not.toContain(first.text.slice(1, 40));
    // The same Vendor from a second browser displaces the first session: the first is told nothing of what it stored.
    const second = await routes.anotherDevice(vendor);
    const browser = routes.browser(second.credential.token);
    expect((await routes.signIn(browser, vendor.row.accountIdentifier, vendor.secret)).status).toBe(
      200,
    );
    const displaced = await post(sending(vendorBrowser), at, HOLD, key);
    expect(refusalOf(displaced)).toEqual([401, 'SESSION_SUPERSEDED']);
    expect(displaced.text).not.toContain(first.text.slice(1, 40));
    vendorBrowser = browser;
  });
});

describe('one text under two principals of two kinds (GBT-I2)', () => {
  // Break caught (`GBT-I2`): a key that is one namespace for a staff member and a Vendor, so that the second is told the first's answer or refused for the first's key.
  it('lets a staff member and a Vendor use the same text without a collision', async () => {
    const key = randomUUID();
    const ops = await post(
      staff(officer),
      `/orders/${declined}/contact-instructions`,
      { source: 'TELEPHONE', kind: 'CLARIFICATION', note: 'I will call her', from_name: 'Ama' },
      key,
    );
    expect(ops.status, ops.text).toBe(201);
    const sender = await post(
      sending(vendorBrowser),
      `/orders/${declined}/hold-instruction`,
      HOLD,
      key,
    );
    expect(sender.status, sender.text).toBe(201);
    expect(sender.text).not.toEqual(ops.text);
  });
});

describe('the officer’s record of an instruction (API surface; effects; GBT-I1 to GBT-I6)', () => {
  // Break caught: an instruction recorded by a principal that must be refused (another hub, no key, a Vendor, a rider, a session that is gone), or a refusal that left an instruction, an event or a notice.
  it('is recorded by Ops of the hub alone, and nothing is written for anyone else', async () => {
    const at = `/orders/${instructed}/contact-instructions`;
    const ended = await anOfficer();
    await revoked(routes, ended.sessionId);
    await refused('a revoked session', instructed, () => post(staff(ended), at, INSTRUCTION), [
      401,
      'SESSION_INVALID',
    ]);
    const narrowed = await renewed(routes, await anOfficer(), {
      without: 'dispatch.recipient_confirmation.work',
    });
    await refused(
      'a session that lost the key',
      instructed,
      () => post(staff(narrowed), at, INSTRUCTION),
      [403, 'PERMISSION_DENIED'],
    );
    await refused('Finance', instructed, () => post(staff(finance), at, INSTRUCTION), [
      403,
      'PERMISSION_DENIED',
    ]);
    await refused(
      'the Vendor that sent the parcel',
      instructed,
      () => post(sending(vendorBrowser), at, INSTRUCTION),
      [403, 'PERMISSION_DENIED'],
    );
    await refused(
      'a rider that holds the call',
      instructed,
      () => post(riding(holder), at, INSTRUCTION),
      [403, 'PERMISSION_DENIED'],
    );
    await refused(
      'an officer of another hub',
      instructed,
      () => post(staff(officerB), at, INSTRUCTION),
      [404, 'NOT_FOUND'],
    );
    const before = await effectsOf(routes, instructed);
    const made = await post(staff(officer), at, INSTRUCTION);
    expect(made.status, made.text).toBe(201);
    expect((await effectsOf(routes, instructed)).contact_instruction).toBe(
      Number(before.contact_instruction) + 1,
    );
  });
});

describe('what each principal is shown of the exception (API surface; staff-only fields)', () => {
  interface Exception {
    readonly hold: { readonly category: string; readonly next_step?: string };
    readonly instructions: { readonly recorded_by?: string; readonly applied_at?: string }[];
    readonly hold_instructions: { readonly type: string; readonly recorded_by?: string }[];
  }
  const read = (who: Caller, order: string) =>
    who.client.get(`${API}/orders/${order}/contact-exceptions`);

  // Break caught: a Vendor that reads another sender's exception, a refusal that differs from a missing parcel's, or the sender shown the staff's fields (who recorded an instruction, what Ops does next).
  it('shows the sender its own exception without the staff’s fields, and no one else’s; Ops of the hub reads it whole', async () => {
    await refused('another Vendor', exception, () => read(sending(otherBrowser), exception), [
      404,
      'NOT_FOUND',
    ]);
    expect(strip((await read(sending(otherBrowser), exception)).text)).toEqual(
      strip((await read(sending(otherBrowser), randomUUID())).text),
    );
    await refused('Finance', exception, () => read(staff(finance), exception), [
      403,
      'PERMISSION_DENIED',
    ]);
    await refused('an officer of another hub', exception, () => read(staff(officerB), exception), [
      404,
      'NOT_FOUND',
    ]);
    await refused(
      'a rider (the read is the browser’s alone)',
      exception,
      () => read(riding(holder), exception),
      [401, 'SESSION_INVALID'],
    );
    const ownRead = await read(sending(vendorBrowser), exception);
    expect(ownRead.status, ownRead.text).toBe(200);
    const own = ownRead.json() as Exception;
    expect(own.hold.next_step).toBeUndefined();
    expect(own.instructions.every((each) => each.recorded_by === undefined)).toBe(true);
    expect(own.hold_instructions.every((each) => each.recorded_by === undefined)).toBe(true);
    const opsRead = await read(staff(officer), exception);
    expect(opsRead.status, opsRead.text).toBe(200);
    const ops = opsRead.json() as Exception;
    expect(ops.hold.next_step).toBeDefined();
    expect(ops.instructions.some((each) => each.recorded_by !== undefined)).toBe(true);
    expect(ops.hold_instructions.some((each) => each.recorded_by !== undefined)).toBe(true);
  });
});

describe('the envelope of a notice and the sinks (notification surface; GBT-H1, GBT-H2)', () => {
  // Break caught (`GBT-H1`): a notice whose envelope names another hub or vendor than its parcel's, or one that is written outside the act's transaction (an envelope that outlives a refused act).
  // `GBT-H2`: a client that names the hub or the vendor of the envelope in the body of the act.
  it('writes the envelope of a notice with the parcel’s own hub and vendor, in the act’s transaction, and takes no scope from the client (GBT-H1, GBT-H2)', async () => {
    const envelopes = (order: string) =>
      routes.rows<{
        responsible_hub_id: string;
        vendor_organization_id: string | null;
        aggregate_type: string;
        operation_id: string;
        payload: string;
      }>(
        `select o.responsible_hub_id, o.vendor_organization_id, o.aggregate_type, o.operation_id, o.payload::text as payload
           from outbox o join vendor_contact_notice n on n.id::text = o.payload ->> 'notice' where n.order_id = $1`,
        [order],
      );
    const found = await envelopes(declined);
    expect(found.length).toBeGreaterThan(0);
    const [parcel] = await routes.rows<{
      responsible_hub_id: string;
      vendor_organization_id: string;
    }>(`select responsible_hub_id, vendor_organization_id from "order" where id = $1`, [declined]);
    for (const envelope of found) {
      // H1: the authority of the envelope is the aggregate's, and the payload names no number, address or name.
      expect(envelope.responsible_hub_id).toBe(parcel?.responsible_hub_id);
      expect(envelope.vendor_organization_id).toBe(parcel?.vendor_organization_id);
      expect(envelope.payload).not.toMatch(/\+?233\d{9}|\b0\d{9}\b/);
    }
    // H2: a body that names the hub or the vendor of its envelope is refused whole, and the hub of the parcel stays its own.
    const before = await effectsOf(routes, declined);
    const forged = await post(sending(vendorBrowser), `/orders/${declined}/hold-instruction`, {
      ...HOLD,
      responsible_hub_id: HUB_B,
      vendor_organization_id: randomUUID(),
    });
    expect(refusalOf(forged)).toEqual([400, 'VALIDATION_FAILED']);
    expect(await effectsOf(routes, declined)).toEqual(before);
    // An envelope is the act's own: a refused act leaves none (the refusals above wrote none, `all outbox` equal), and an act that committed left the ones read here.
  });

  // Break caught: a number a sender or an officer gave, left in the log, a metric's label, an audit event, an envelope or a notification: the instruction row is the one place it lives.
  it('leaves the number of an instruction in no sink but its own row', async () => {
    const before = await sinksText(routes);
    const at = `/orders/${exception}/contact-instructions`;
    expect((await post(staff(officer), at, INSTRUCTION)).status).toBe(201);
    expect(
      (await post(sending(vendorBrowser), `/orders/${exception}/contact-assistance`, ASSISTANCE))
        .status,
    ).toBe(202);
    const after = await sinksText(routes);
    for (const form of formsOfNumber(NUMBER)) {
      expect(after.split(form).length, `${form} in a sink`).toBe(before.split(form).length);
    }
    // The finder sees what it is asked to find.
    expect(`x ${NUMBER} y`.includes(formsOfNumber(NUMBER)[0] ?? '')).toBe(true);
  });
});
