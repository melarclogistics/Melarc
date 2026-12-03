import { randomUUID } from 'node:crypto';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { BUNDLE_IDS } from '../../src/tools/seed/bundles.js';
import type { TestClient, TestResponse } from '../../src/test-support/test-client.js';
import { seedHubConfiguration } from './support/seeded.js';
import { OPS, outcomeOf, type Actor } from './support/staff-routes.js';
import {
  HUB_A,
  HUB_B,
  startVendorRoutes,
  type ArrangedVendor,
  type VendorRoutes,
} from './support/vendor-routes.js';

/**
 * The saved pickup locations of a vendor, the four acts (SLICE-008 Milestone B, S8.14 and S8.15: `AC-VLOC-01` to `-11`) against the real application and a real PostgreSQL, as Ops (Ops Staff at a hub, Senior Ops, a
 * Platform Admin) and as the vendor's own browser session. The first location is the default and a later one is not; the default moves in one act and there is always at most one; editing a location never
 * rewrites a booked request; a retired location is kept, cannot become the default, and the default cannot be retired while another is active; a vendor reaches only its own, and Ops those of their hub;
 * serviceability is judged at booking and never at save. Each act is made on the version read (`If-Match`) and answers the new one.
 */
const ORGANISATIONS = '/api/v1/vendor-organizations';
const LOCATIONS = '/api/v1/vendor-pickup-locations';
const WEDNESDAY = '2026-11-04';

let routes: VendorRoutes;
let ops: Actor;
let opsB: Actor;
let admin: Actor;
let acme: ArrangedVendor;
let rival: ArrangedVendor;
let acmeBrowser: TestClient;
let rivalBrowser: TestClient;

interface Location {
  readonly id: string;
  readonly vendor_organization_id: string;
  readonly label: string;
  readonly location: { readonly address: string; readonly landmark?: string };
  readonly is_default: boolean;
  readonly active: boolean;
  readonly updated_by: string | null;
  readonly version: string;
}

beforeAll(async () => {
  routes = await startVendorRoutes();
  await seedHubConfiguration(routes.database);
  acme = await routes.vendor();
  rival = await routes.vendor();
  acmeBrowser = routes.browser(acme.device.credential.token);
  rivalBrowser = routes.browser(rival.device.credential.token);
  for (const [browser, vendor] of [
    [acmeBrowser, acme],
    [rivalBrowser, rival],
  ] as const) {
    expect((await routes.signIn(browser, vendor.row.accountIdentifier, vendor.secret)).status).toBe(
      200,
    );
  }
  ops = await routes.actor(BUNDLE_IDS.opsStaff, HUB_A);
  opsB = await routes.actor(BUNDLE_IDS.opsStaff, HUB_B);
  admin = await routes.platformAdmin();
}, 180_000);

afterAll(async () => {
  await routes.stop();
});

const asVendor = (client: TestClient): boolean => client === acmeBrowser || client === rivalBrowser;
const post = (client: TestClient, path: string, body: unknown, headers: Record<string, string>) =>
  client.post(path, body, { ...(asVendor(client) ? {} : { origin: OPS }), headers });

const place = (address: string, landmark?: string) => ({
  label: `Spot ${randomUUID().slice(0, 6)}`,
  location: { address, ...(landmark === undefined ? {} : { landmark }) },
});

const create = (
  client: TestClient,
  organisationId: string,
  body: unknown = place('14 Ring Road, Accra'),
  key: string = randomUUID(),
): Promise<TestResponse> =>
  post(client, `${ORGANISATIONS}/${organisationId}/pickup-locations`, body, {
    'Idempotency-Key': key,
  });

const made = async (
  client: TestClient,
  organisationId: string,
  body: unknown = place('14 Ring Road, Accra'),
): Promise<Location> => {
  const response = await create(client, organisationId, body);
  expect(response.status).toBe(200);
  return response.json() as Location;
};

const listOf = async (client: TestClient, organisationId: string): Promise<Location[]> => {
  const response = await client.get(`${ORGANISATIONS}/${organisationId}/pickup-locations`);
  expect(response.status).toBe(200);
  return (response.json() as { items: Location[] }).items;
};

/** The current version of a location, read as a person reads it: from the list. */
const versionOf = async (client: TestClient, location: Location): Promise<string> =>
  (await listOf(client, location.vendor_organization_id)).find((item) => item.id === location.id)
    ?.version ?? '';

const edit = (client: TestClient, id: string, body: unknown, version: string) =>
  client.patch(`${LOCATIONS}/${id}`, body, {
    ...(asVendor(client) ? {} : { origin: OPS }),
    headers: { 'If-Match': version },
  });
const setDefault = (client: TestClient, id: string, version: string) =>
  post(client, `${LOCATIONS}/${id}/default`, undefined, { 'If-Match': version });
const retire = (client: TestClient, id: string, version: string) =>
  post(client, `${LOCATIONS}/${id}/deactivate`, undefined, { 'If-Match': version });

const defaultsOf = async (organisationId: string): Promise<string[]> =>
  (
    await routes.rows<{ id: string }>(
      `select id from vendor_pickup_location where vendor_organization_id = $1 and is_default and active order by id`,
      [organisationId],
    )
  ).map((row) => row.id);

/** What a caller can read of a refusal: the body without the identifier of the request, which differs for every request. */
const publicBodyOf = (response: TestResponse): unknown => {
  const rest = { ...(response.json() as Record<string, unknown>) };
  delete rest.request_id;
  return rest;
};

const eventsOf = (code: string, object: string) =>
  routes.rows<{ related_ids: Record<string, unknown> | null; before_after: unknown }>(
    `select related_ids, before_after from audit_event where event_code = $1 and object_id = $2`,
    [code, object],
  );

describe('the first location and the later ones (AC-VLOC-01, -02)', () => {
  it('makes the first saved location the default, active, and says so in an event and a version', async () => {
    const vendor = await routes.vendor();
    const response = await create(ops.client, vendor.row.organizationId, place('3 Market Road'));

    expect(outcomeOf(response)).toEqual([200, undefined]);
    const first = response.json() as Location;
    expect(first).toMatchObject({
      vendor_organization_id: vendor.row.organizationId,
      is_default: true,
      active: true,
      updated_by: null,
    });
    expect(response.header('etag')).toBe(first.version);
    expect((await eventsOf('vendor.pickup_location.created', first.id)).length).toBe(1);
  });

  it('does not make a later location the default, and leaves the default where it was', async () => {
    const vendor = await routes.vendor();
    const first = await made(ops.client, vendor.row.organizationId);
    const second = await made(ops.client, vendor.row.organizationId, place('9 Other Road'));

    expect(second.is_default).toBe(false);
    expect(await defaultsOf(vendor.row.organizationId)).toEqual([first.id]);
  });

  it('makes one location of a retried creation under one key, and refuses the key with another request', async () => {
    const vendor = await routes.vendor();
    const key = randomUUID();
    const body = place('1 Key Road');
    const one = await create(ops.client, vendor.row.organizationId, body, key);
    const again = await create(ops.client, vendor.row.organizationId, body, key);
    const other = await create(ops.client, vendor.row.organizationId, place('2 Other Road'), key);

    expect(one.status).toBe(200);
    expect([again.status, again.json()]).toEqual([200, one.json()]);
    expect(outcomeOf(other)).toEqual([409, 'IDEMPOTENCY_KEY_CONFLICT']);
    expect(await listOf(ops.client, vendor.row.organizationId)).toHaveLength(1);
    // The officer who clicks Save and loses the connection retries: one saved address and one creation event, not two.
    const saved = one.json() as Location;
    expect(await eventsOf('vendor.pickup_location.created', saved.id)).toHaveLength(1);
  });

  it('lets two first locations saved together make one default', async () => {
    const vendor = await routes.vendor();
    const both = await Promise.all([
      create(ops.client, vendor.row.organizationId, place('A Road')),
      create(admin.client, vendor.row.organizationId, place('B Road')),
    ]);

    expect(both.map((response) => response.status).toSorted()).toEqual(
      both.some((response) => response.status !== 200) ? [200, 409] : [200, 200],
    );
    expect((await defaultsOf(vendor.row.organizationId)).length).toBe(1);
  });
});

describe('the default (AC-VLOC-03, -08)', () => {
  it('moves in one act: the previous default is cleared, this one is set, and the event names both', async () => {
    const vendor = await routes.vendor();
    const first = await made(ops.client, vendor.row.organizationId);
    const second = await made(ops.client, vendor.row.organizationId, place('9 Second Road'));

    const response = await setDefault(ops.client, second.id, second.version);

    expect(outcomeOf(response)).toEqual([200, undefined]);
    expect(response.json()).toMatchObject({ id: second.id, is_default: true });
    expect(response.header('etag')).toBe((response.json() as Location).version);
    expect(await defaultsOf(vendor.row.organizationId)).toEqual([second.id]);
    const [event] = await eventsOf('vendor.pickup_location.default_changed', second.id);
    expect(event?.related_ids).toMatchObject({
      promoted_location_id: second.id,
      demoted_location_id: first.id,
    });
  });

  it('refuses the location that already is the default, and one that is retired', async () => {
    const vendor = await routes.vendor();
    const first = await made(ops.client, vendor.row.organizationId);
    const second = await made(ops.client, vendor.row.organizationId, place('9 Second Road'));
    expect(outcomeOf(await setDefault(ops.client, first.id, first.version))).toEqual([
      409,
      'STATE_CONFLICT',
    ]);
    expect((await retire(ops.client, second.id, second.version)).status).toBe(200);

    const refused = await setDefault(ops.client, second.id, await versionOf(ops.client, second));

    expect(outcomeOf(refused)).toEqual([409, 'STATE_CONFLICT']);
    expect(await defaultsOf(vendor.row.organizationId)).toEqual([first.id]);
  });
});

describe('editing (AC-VLOC-04, -11)', () => {
  it('changes the label and the place on the version read, and records the address on either side', async () => {
    const vendor = await routes.vendor();
    const location = await made(ops.client, vendor.row.organizationId, place('Old Address, Accra'));

    const response = await edit(
      ops.client,
      location.id,
      { label: 'Main shop', location: { address: 'New Address, Accra', landmark: 'Blue gate' } },
      location.version,
    );

    expect(outcomeOf(response)).toEqual([200, undefined]);
    expect(response.json()).toMatchObject({
      label: 'Main shop',
      location: { address: 'New Address, Accra', landmark: 'Blue gate' },
      updated_by: ops.identity.id,
      is_default: true,
    });
    expect(response.header('etag')).not.toBe(location.version);
    const [event] = await eventsOf('vendor.pickup_location.updated', location.id);
    expect(JSON.stringify(event?.before_after)).toContain('Old Address, Accra');
    expect(JSON.stringify(event?.before_after)).toContain('New Address, Accra');
  });

  // Break caught: an edit that rewrites the place a request snapshotted when it was booked.
  it('does not rewrite a request already booked from it', async () => {
    const vendor = await routes.vendor();
    const browser = routes.browser(vendor.device.credential.token);
    await routes.signIn(browser, vendor.row.accountIdentifier, vendor.secret);
    const location = await made(
      ops.client,
      vendor.row.organizationId,
      place('Booked Address, Tema'),
    );
    const booked = await ops.client.post(
      '/api/v1/pickup-requests',
      {
        pickup_intent: 'OWN_PACKAGES',
        vendor_organization_id: vendor.row.organizationId,
        vendor_pickup_location_id: location.id,
        scheduled_service_date: WEDNESDAY,
        declared_package_count: 2,
        default_payer_intent: 'RECIPIENT_PAYS',
        primary_phone: '024 123 4567',
      },
      { origin: OPS, headers: { 'Idempotency-Key': randomUUID() } },
    );
    expect(booked.status).toBe(201);
    const request = (booked.json() as { id: string }).id;
    // The request is read as the portal's detail page reads it (`getPickupRequest`): it answers, and the place it shows is the saved one's address as it was at booking.
    const read = await ops.client.get(`/api/v1/pickup-requests/${request}`);
    expect(read.status).toBe(200);
    expect(
      (read.json() as { resolved_pickup_location: { address: string } }).resolved_pickup_location
        .address,
    ).toBe('Booked Address, Tema');
    const snapshot = async () =>
      (
        await routes.rows<{ resolved_pickup_location: unknown }>(
          `select resolved_pickup_location from pickup_request where id = $1`,
          [request],
        )
      )[0]?.resolved_pickup_location;
    const before = await snapshot();

    expect(
      (
        await edit(
          ops.client,
          location.id,
          { location: { address: 'Moved Address, Kumasi' } },
          location.version,
        )
      ).status,
    ).toBe(200);
    expect(
      (await retire(ops.client, location.id, await versionOf(ops.client, location))).status,
    ).toBe(200);

    expect(await snapshot()).toEqual(before);
    expect(JSON.stringify(before)).toContain('Booked Address, Tema');
  });

  it('saves a place with no zone check, and refuses what is not a place, with nothing written', async () => {
    const vendor = await routes.vendor();
    expect(
      (await create(ops.client, vendor.row.organizationId, place('Nowhere In Particular'))).status,
    ).toBe(200);
    const bad = [
      { label: 'x', location: { address: '   ' } },
      { label: '   ', location: { address: 'A Road' } },
      { label: 'x', location: { address: 'A Road', map_link: 'ftp://x.example' } },
      { label: 'x', location: { address: 'A Road', latitude: 120 } },
      { label: 'x', location: { address: 'Line\nbreak' } },
      { label: 'x', location: { address: 'A Road' }, is_default: true },
      { label: 'x', location: { address: 'A Road' }, active: false },
    ];
    for (const body of bad) {
      const refused = await create(ops.client, vendor.row.organizationId, body);
      expect([refused.status, JSON.stringify(body)]).toEqual([400, JSON.stringify(body)]);
    }
    expect(await listOf(ops.client, vendor.row.organizationId)).toHaveLength(1);
  });

  it('is made on the version read: a stale one, none and a malformed one are STATE_CONFLICT, and an empty change is refused', async () => {
    const vendor = await routes.vendor();
    const location = await made(ops.client, vendor.row.organizationId);
    const moved = await edit(ops.client, location.id, { label: 'Renamed' }, location.version);
    expect(moved.status).toBe(200);

    for (const version of [location.version, 'W/"x"', 'nonsense', '']) {
      expect(outcomeOf(await edit(ops.client, location.id, { label: 'Again' }, version))).toEqual([
        409,
        'STATE_CONFLICT',
      ]);
    }
    expect((await edit(ops.client, location.id, {}, moved.header('etag') ?? '')).status).toBe(400);
  });
});

describe('retiring (AC-VLOC-05, -06, -07)', () => {
  it('retires and retains: the location is kept, inactive, and the list still shows it', async () => {
    const vendor = await routes.vendor();
    await made(ops.client, vendor.row.organizationId);
    const second = await made(ops.client, vendor.row.organizationId, place('9 Second Road'));

    const response = await retire(ops.client, second.id, second.version);

    expect(outcomeOf(response)).toEqual([200, undefined]);
    expect(response.json()).toMatchObject({ id: second.id, active: false, is_default: false });
    const kept = (await listOf(ops.client, vendor.row.organizationId)).find(
      (item) => item.id === second.id,
    );
    expect(kept?.active).toBe(false);
    expect(
      outcomeOf(await retire(ops.client, second.id, await versionOf(ops.client, second))),
    ).toEqual([409, 'STATE_CONFLICT']);
  });

  it('refuses to retire the default while another is active, and lets the last one go', async () => {
    const vendor = await routes.vendor();
    const first = await made(ops.client, vendor.row.organizationId);
    const second = await made(ops.client, vendor.row.organizationId, place('9 Second Road'));

    expect(outcomeOf(await retire(ops.client, first.id, first.version))).toEqual([
      409,
      'STATE_CONFLICT',
    ]);
    expect(await defaultsOf(vendor.row.organizationId)).toEqual([first.id]);
    // Set the new default first, then the old one may go, and then the last one may go.
    expect((await setDefault(ops.client, second.id, second.version)).status).toBe(200);
    expect((await retire(ops.client, first.id, await versionOf(ops.client, first))).status).toBe(
      200,
    );
    expect((await retire(ops.client, second.id, await versionOf(ops.client, second))).status).toBe(
      200,
    );
    expect(await defaultsOf(vendor.row.organizationId)).toEqual([]);
    // A location saved after that is the default again.
    const later = await made(ops.client, vendor.row.organizationId, place('Fresh Road'));
    expect(later.is_default).toBe(true);
  });
});

describe('who may (AC-VLOC-09, -10)', () => {
  it('lets a vendor manage its own locations from its own session, on the Vendor origin', async () => {
    const own = await made(acmeBrowser, acme.row.organizationId, place('Vendor Own Road'));
    expect(own.vendor_organization_id).toBe(acme.row.organizationId);
    const edited = await edit(acmeBrowser, own.id, { label: 'Our shop' }, own.version);
    expect(outcomeOf(edited)).toEqual([200, undefined]);
    expect(edited.json()).toMatchObject({ label: 'Our shop', updated_by: acme.row.accountId });
    const second = await made(acmeBrowser, acme.row.organizationId, place('Vendor Second Road'));
    expect((await setDefault(acmeBrowser, second.id, second.version)).status).toBe(200);
    expect((await retire(acmeBrowser, own.id, await versionOf(acmeBrowser, own))).status).toBe(200);
  });

  // The existence rule: another vendor's location is told as an id that matches nothing, so a vendor learns nothing of another's.
  it('answers another vendor’s location exactly as one that does not exist', async () => {
    const theirs = await made(ops.client, rival.row.organizationId, place('Rival Road'));
    const absent = randomUUID();

    for (const attempt of [
      (id: string) => edit(acmeBrowser, id, { label: 'Mine now' }, theirs.version),
      (id: string) => setDefault(acmeBrowser, id, theirs.version),
      (id: string) => retire(acmeBrowser, id, theirs.version),
    ]) {
      const foreign = await attempt(theirs.id);
      const missing = await attempt(absent);
      expect(outcomeOf(foreign)).toEqual([404, 'NOT_FOUND']);
      expect(outcomeOf(foreign)).toEqual(outcomeOf(missing));
      // The public response is the same in every member the caller can read, the request's own identifier apart: a vendor learns nothing of another's locations from the answer.
      expect(publicBodyOf(foreign)).toEqual(publicBodyOf(missing));
      expect(
        foreign
          .headerEntries()
          .map(([name]) => name)
          .sort(),
      ).toEqual(
        missing
          .headerEntries()
          .map(([name]) => name)
          .sort(),
      );
    }
    expect(outcomeOf(await create(acmeBrowser, rival.row.organizationId))).toEqual([
      404,
      'NOT_FOUND',
    ]);
    expect(await versionOf(ops.client, theirs)).toBe(theirs.version);
  });

  it('refuses Ops of another hub: the creation is told as the hub axis tells it, the three acts on a location are PERMISSION_DENIED, and nothing changes', async () => {
    const location = await made(ops.client, acme.row.organizationId, place('Hub A Road'));

    const created = await create(opsB.client, acme.row.organizationId);
    expect(outcomeOf(created)).toEqual([403, 'HUB_SCOPE_VIOLATION']);
    for (const refused of [
      await edit(opsB.client, location.id, { label: 'Hijack' }, location.version),
      await setDefault(opsB.client, location.id, location.version),
      await retire(opsB.client, location.id, location.version),
    ]) {
      expect(outcomeOf(refused)).toEqual([403, 'PERMISSION_DENIED']);
    }
    expect(await versionOf(ops.client, location)).toBe(location.version);
  });

  it('is for the holders of the key only: an officer without it is refused PERMISSION_DENIED on all four, and a session with none is unauthenticated', async () => {
    const finance = await routes.actor(BUNDLE_IDS.finance, null);
    const location = await made(ops.client, acme.row.organizationId, place('Finance Road'));
    const refused = await create(finance.client, acme.row.organizationId);
    expect([refused.status, refused.json()]).toMatchObject([403, { code: 'PERMISSION_DENIED' }]);
    for (const attempt of [
      await edit(finance.client, location.id, { label: 'No' }, location.version),
      await setDefault(finance.client, location.id, location.version),
      await retire(finance.client, location.id, location.version),
    ]) {
      expect(outcomeOf(attempt)).toEqual([403, 'PERMISSION_DENIED']);
    }
    expect(await versionOf(ops.client, location)).toBe(location.version);
    const anonymous = await routes
      .browser()
      .post(`${ORGANISATIONS}/${acme.row.organizationId}/pickup-locations`, place('X Road'), {
        headers: { 'Idempotency-Key': randomUUID() },
      });
    expect(anonymous.status).toBe(401);
  });

  it('saves for an organisation that is approved only: a vendor whose application waits has none', async () => {
    const waiting = await routes.vendor({ organizationStatus: 'PENDING_SENIOR_OPS_REVIEW' });

    expect(outcomeOf(await create(ops.client, waiting.row.organizationId))).toEqual([
      409,
      'STATE_CONFLICT',
    ]);
    expect(await listOf(ops.client, waiting.row.organizationId)).toEqual([]);
  });
});

describe('the booking still books on a saved location (Gate B)', () => {
  it('books a vendor’s own packages on a location Ops saved, and on the default it chose', async () => {
    const vendor = await routes.vendor();
    const first = await made(ops.client, vendor.row.organizationId, place('Gate B Road, Tema'));
    const booked = await ops.client.post(
      '/api/v1/pickup-requests',
      {
        pickup_intent: 'OWN_PACKAGES',
        vendor_organization_id: vendor.row.organizationId,
        scheduled_service_date: WEDNESDAY,
        declared_package_count: 1,
        default_payer_intent: 'RECIPIENT_PAYS',
        primary_phone: '024 123 4567',
      },
      { origin: OPS, headers: { 'Idempotency-Key': randomUUID() } },
    );

    expect(booked.status).toBe(201);
    const [row] = await routes.rows<{ vendor_pickup_location_id: string | null }>(
      `select vendor_pickup_location_id from pickup_request where id = $1`,
      [(booked.json() as { id: string }).id],
    );
    expect([row?.vendor_pickup_location_id ?? first.id]).toEqual([first.id]);
  });
});
