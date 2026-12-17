import { randomUUID } from 'node:crypto';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { BUNDLE_IDS } from '../../src/tools/seed/bundles.js';
import {
  asApplication,
  doorstepOrders,
  rowsOf,
  staffContext,
  type DoorstepFacts,
} from './support/doorstep-orders.js';
import { insertNotification } from './support/notifications.js';
import { dayEndsAt2359, loadArrangements, type Ready } from './support/load-approvals.js';
import { unreachedTwice } from './support/load-receipts.js';
import { manifestDays, type ManifestDays } from './support/manifest-days.js';
import { liftProviderCeiling } from './support/provider-ceiling.js';
import { arrangedRider } from './support/runs.js';
import { seedHubConfiguration } from './support/seeded.js';
import { API, HUB_A, HUB_B, OPS, type Actor } from './support/staff-routes.js';
import {
  startVendorRoutes,
  type ArrangedVendor,
  type VendorRoutes,
} from './support/vendor-routes.js';

/**
 * SLICE-002, task B10 (`AC-SLICE-002-74`; Round 6.2; walk rows X89, X91 to X94): **the confirmation queue and its search**. A staff list opens on Needs Ops across the officer's hubs, unassigned orders
 * included; its counts are of distinct parcels under the same facts as the list; no number is shown in full but on the record and to the rider that dials it; a number two recipients share finds both.
 */
let routes: VendorRoutes;
let vendor: ArrangedVendor;
let days: ManifestDays;
let officer: Actor;
let other: Actor;
let loads: ReturnType<typeof loadArrangements>;
let ready: Ready;
let carried: string;
let confirmed: string;
let twin: string;
let refused: string;
let waiting: string;
let kwesi: string;
let kojo: string;
const SHARED = '+233240911911';

beforeAll(async () => {
  routes = await startVendorRoutes();
  await seedHubConfiguration(routes.database);
  await liftProviderCeiling(routes.admin);
  await dayEndsAt2359(routes);
  days = await manifestDays(routes.admin);
  vendor = await routes.vendor();
  officer = await routes.actor(BUNDLE_IDS.opsStaff, HUB_A);
  other = await routes.actor(BUNDLE_IDS.opsStaff, HUB_B);
  loads = loadArrangements(routes, vendor, days, officer);

  // A released run of a checked-in rider: a parcel unanswered twice (a carry candidate), two of one visit (one recipient and place), one of them Ops confirmed with a landmark, and one refused.
  const visit = parcel();
  ready = await loads.releasedRun([parcel(), visit, visit, parcel()]);
  [carried, confirmed, twin, refused] = ready.orders as [string, string, string, string];
  await unreachedTwice(routes, loads.called, officer, ready, carried);
  await loads.called(officer, confirmed, {
    outcome: 'confirmed',
    refined_location_note: 'The blue gate',
  });
  await loads.called(ready.rider, refused, {
    outcome: 'unreachable',
    reason_code: 'RECIPIENT_DECLINED',
    note: 'Does not want it',
  });
  // Off every run: one waiting, and two recipients of one number.
  [waiting, kwesi, kojo] = (await doorstepOrders(routes, vendor, days, [
    parcel({
      name: 'Waiting 024/555/12/34',
      address: '9 Queue Street, ring 024   765   4321',
      landmark: 'By the kiosk (+233-24-222-3333)',
    }),
    parcel({ name: 'Kwesi Tetteh', phone: SHARED }),
    parcel({ name: 'Kojo Afriyie', phone: SHARED }),
  ])) as [string, string, string];
}, 300_000);

afterAll(async () => {
  await routes.stop();
});

let next = 0;
function parcel(more: DoorstepFacts = {}): DoorstepFacts {
  next += 1;
  return {
    name: `Queue ${String(next)}`,
    phone: `+2332415${String(10000 + next)}`,
    address: `${String(next)} Queue Street`,
    date: days.today,
    ...more,
  };
}

interface Item {
  readonly order_id: string;
  readonly state: string;
  readonly contact_version: string;
  readonly card: Record<string, unknown>;
  readonly current_caller: { readonly actor_type: string; readonly takeover: boolean } | null;
  readonly queue?: {
    readonly views: string[];
    readonly record_version: string;
    readonly category?: string;
    readonly disputed?: boolean;
  };
}
interface Page {
  readonly items: Item[];
  readonly next_page_token: string | null;
  readonly counts_by_view?: Record<string, number>;
  readonly read_at?: string;
}

const read = async (actor: Actor, query = ''): Promise<Page> => {
  const response = await actor.client.get(`${API}/recipient-confirmations?page_size=100${query}`);
  expect(response.status, response.text).toBe(200);
  return response.json() as Page;
};
const entry = (page: Page, order: string): Item | undefined =>
  page.items.find((item) => item.order_id === order);
const viewsOf = (page: Page, order: string): string[] => entry(page, order)?.queue?.views ?? [];
const phones = async (): Promise<string[]> =>
  (await routes.rows<{ phone: string }>(`select recipient ->> 'phone' as phone from "order"`)).map(
    (row) => row.phone,
  );
/** No full number of any recipient anywhere in an answer. */
const expectNoNumber = async (answer: unknown): Promise<void> => {
  const text = JSON.stringify(answer);
  for (const phone of await phones()) expect(text).not.toContain(phone.slice(1));
};

describe('the confirmation queue (AC-SLICE-002-74)', () => {
  // Break caught: the list opening on everything, a count summed across views or not of the list, or a full number in a staff list.
  it('opens on Needs Ops across the hub, counts distinct parcels per view as its list, pages stably and shows no full number', async () => {
    const opened = await read(officer);
    expect(opened.read_at).toBeDefined();
    expect(opened.items.map((item) => item.order_id)).toEqual(
      expect.arrayContaining([carried, refused]),
    );
    expect(entry(opened, waiting)).toBeUndefined();
    const counts = opened.counts_by_view ?? {};
    for (const [count, view] of [
      ['needs_ops', 'NEEDS_OPS'],
      ['on_hold', 'ON_HOLD'],
      ['rider_calls', 'RIDER_CALLS'],
      ['confirmed', 'CONFIRMED'],
      ['all', 'ALL'],
    ] as const) {
      const listed = await read(officer, `&view=${view}`);
      expect(listed.items, view).toHaveLength(counts[count] ?? -1);
      expect(listed.counts_by_view, view).toEqual(counts);
      await expectNoNumber(listed);
    }
    const all = await read(officer, '&view=ALL');
    expect(counts.all).toBe(7);
    expect(viewsOf(all, refused)).toEqual(expect.arrayContaining(['NEEDS_OPS', 'ON_HOLD']));
    expect(viewsOf(all, confirmed)).toEqual(expect.arrayContaining(['CONFIRMED', 'RIDER_CALLS']));
    expect(viewsOf(all, waiting)).toEqual(['ALL']);
    const card = entry(all, waiting)?.card;
    expect(card).not.toHaveProperty('recipient_phone');
    expect(card?.recipient_phone_hint).toMatch(/^\+233\*{6}\d{3}$/);
  });

  // Break caught (A1): a number typed into a name, an address or a landmark, local or international, shown in a list or a search.
  it('masks a number typed into a parcel’s words in the list and the search', async () => {
    const stringsOf = (value: unknown): string[] =>
      typeof value === 'string'
        ? [value]
        : value !== null && typeof value === 'object'
          ? Object.values(value).flatMap(stringsOf)
          : [];
    const card = entry(await read(officer, '&view=ALL'), waiting)?.card;
    const found = await officer.client.post(`${API}/ops/lookup`, { q: 'Waiting' }, { origin: OPS });
    const titles = (found.json() as { items: { title: string }[] }).items.map((item) => item.title);
    expect(titles).toHaveLength(1);
    for (const words of [...stringsOf(card), ...titles]) {
      for (const number of ['245551234', '247654321', '242223333']) {
        expect(words.replaceAll(/\D/g, ''), words).not.toContain(number);
      }
    }
    expect(card?.destination).toMatchObject({
      address: expect.stringContaining('9 Queue Street') as unknown,
    });
  });

  // Break caught: a second page that repeats or skips, or counts that change with the page.
  it('pages the same order with the same counts', async () => {
    const all = await read(officer, '&view=ALL');
    const collected: string[] = [];
    let token: string | null = '';
    while (token !== null) {
      const page: Page = await officer.client
        .get(
          `${API}/recipient-confirmations?view=ALL&page_size=4${token === '' ? '' : `&page_token=${encodeURIComponent(token)}`}`,
        )
        .then((response) => response.json() as Page);
      expect(page.counts_by_view).toEqual(all.counts_by_view);
      collected.push(...page.items.map((item) => item.order_id));
      token = page.next_page_token;
    }
    expect(collected).toEqual(all.items.map((item) => item.order_id));
  });

  // Break caught: a flag that leaves the carry candidate in Needs Ops, or one that decides something.
  it('takes a flagged carry candidate out of Needs Ops and decides nothing', async () => {
    expect(viewsOf(await read(officer, '&view=ALL'), carried)).toContain('NEEDS_OPS');
    const flagged = await officer.client.post(
      `${API}/orders/${carried}/hold-follow-up`,
      { purpose: 'DISPATCH_REVIEW', note: 'Perhaps in the evening' },
      { origin: OPS, headers: { 'Idempotency-Key': randomUUID() } },
    );
    expect(flagged.status, flagged.text).toBe(201);
    const after = await read(officer, '&view=ALL');
    expect(viewsOf(after, carried)).not.toContain('NEEDS_OPS');
    expect(entry(after, carried)?.state).not.toBe('CONFIRMED');
  });

  // Break caught: a staff list shown to the rider, the rider's number masked, a caller and a takeover not seen, or one order of a visit's outcome shown on the other.
  it('leaves the rider its calls with the number it dials, and shows the caller and the takeover on the whole visit', async () => {
    const mine = await ready.rider.client.get(`${API}/recipient-confirmations?page_size=100`);
    expect(mine.status, mine.text).toBe(200);
    const page = mine.json() as Page;
    expect(page.counts_by_view).toBeUndefined();
    expect(entry(page, confirmed)?.card).toHaveProperty('recipient_phone');
    expect(entry(page, confirmed)?.queue).toBeUndefined();
    const viewed = await ready.rider.client.get(`${API}/recipient-confirmations?view=ALL`);
    expect(viewed.status, viewed.text).toBe(400);

    const claimed = await ready.rider.client.post(
      `${API}/orders/${confirmed}/confirmation/claim`,
      {},
    );
    expect(claimed.status, claimed.text).toBe(200);
    expect(
      entry(await read(officer, '&view=RIDER_CALLS'), confirmed)?.current_caller,
    ).toMatchObject({ actor_type: 'RIDER', takeover: false });
    const taken = await officer.client.post(
      `${API}/orders/${confirmed}/confirmation/claim`,
      { takeover: true },
      { origin: OPS },
    );
    expect(taken.status, taken.text).toBe(200);
    const all = await read(officer, '&view=ALL');
    for (const order of [confirmed, twin]) {
      expect(entry(all, order)?.current_caller).toMatchObject({
        actor_type: 'OPS',
        takeover: true,
      });
    }
    // One caller, each parcel its own outcome.
    expect([entry(all, confirmed)?.state, entry(all, twin)?.state]).toEqual([
      'CONFIRMED',
      'AWAITING_ATTEMPT',
    ]);
  });

  // Break caught: a dispute after confirmation hidden by the confirmation, or a changed record read with its old version.
  it('keeps a dispute visible after a confirmation and changes the record’s version with it', async () => {
    const before = entry(await read(officer, '&view=CONFIRMED'), confirmed);
    expect(before).toBeDefined();
    await loads.called(ready.rider, confirmed, {
      outcome: 'unreachable',
      reason_code: 'FEE_DISPUTED',
    });
    const disputed = entry(await read(officer, '&view=NEEDS_OPS'), confirmed);
    expect(disputed?.queue?.disputed).toBe(true);
    expect(disputed?.queue?.views).toContain('ON_HOLD');
    expect(disputed?.queue?.record_version).not.toBe(before?.queue?.record_version);
    // The sender's promise to call, noted, changes nothing: the dispute still holds the parcel.
    const promised = await officer.client.post(
      `${API}/orders/${confirmed}/hold-follow-up`,
      { purpose: 'FOLLOW_UP', follow_up_date: days.today, note: 'The shop will call them' },
      { origin: OPS, headers: { 'Idempotency-Key': randomUUID() } },
    );
    expect(promised.status, promised.text).toBe(201);
    expect(entry(await read(officer, '&view=ON_HOLD'), confirmed)?.queue?.disputed).toBe(true);
    // A later confirmation is the contact's alone: the dispute stands beside it and still holds the parcel.
    await loads.called(officer, confirmed, { outcome: 'confirmed' });
    const again = entry(await read(officer, '&view=CONFIRMED'), confirmed)?.queue;
    expect(again?.disputed).toBe(true);
    expect(again?.views).toEqual(expect.arrayContaining(['NEEDS_OPS', 'ON_HOLD', 'CONFIRMED']));
  });

  // Break caught: the record without the number an officer dials.
  it('tells the full card on the record', async () => {
    const record = await officer.client.get(`${API}/orders/${waiting}/confirmation`);
    expect(record.status, record.text).toBe(200);
    expect((record.json() as { card: { recipient_phone: string } }).card.recipient_phone).toMatch(
      /^\+233\d{9}$/,
    );
  });

  // Break caught: a shared number answering one parcel, a number in the search's answer, a hub's parcels found from another, or a correction touching the other parcel.
  it('finds every parcel of a shared number, masked and within the hub and the run, and corrects one without the other', async () => {
    /** The parcels of the calls a search answers (the other kinds of the lookup are not this task's). */
    const search = async (actor: Actor, body: Record<string, unknown>) => {
      const found = await actor.client.post(`${API}/ops/lookup`, body, { origin: OPS });
      expect(found.status, found.text).toBe(200);
      await expectNoNumber(found.json());
      return (
        found.json() as { items: { kind: string; id: string; phone_hint?: string }[] }
      ).items.filter((item) => item.kind === 'RECIPIENT_CONFIRMATION');
    };
    const calls = await search(officer, { q: '024 091 1911' });
    expect(calls.map((item) => item.id).toSorted()).toEqual([kwesi, kojo].toSorted());
    expect(calls.every((item) => item.phone_hint === '+233******911')).toBe(true);
    expect((await search(officer, { q: 'Tetteh' })).map((item) => item.id)).toEqual([kwesi]);
    // The fixture's orders carry no operational code of the product's form (`HUB-OR-XXXXXX`): one is given to this one.
    await routes.admin.query('set session_replication_role = replica');
    await routes.admin.query(`update "order" set code = 'ACC-OR-7K3M9Q' where id = $1`, [waiting]);
    await routes.admin.query('reset session_replication_role');
    expect((await search(officer, { q: 'acc-or-7k3m9q' })).map((item) => item.id)).toEqual([
      waiting,
    ]);
    expect(await search(officer, { q: '024 091 1911', delivery_run_id: ready.run.id })).toEqual([]);
    expect(await search(other, { q: '024 091 1911' })).toEqual([]);
    expect((await read(other, '&view=ALL')).items).toEqual([]);
    const narrowed = await read(officer, `&view=ALL&hub_id=${HUB_B}`);
    expect(narrowed.items).toEqual([]);
    expect(narrowed.counts_by_view?.all).toBe(0);

    // One correction: the other parcel of the number keeps its facts. An instruction answers an exception, so the parcel is first not reached.
    await loads.called(officer, kwesi, { outcome: 'unreachable', reason_code: 'NOT_REACHABLE' });
    const before = entry(await read(officer, '&view=ALL'), kojo)?.contact_version;
    const recorded = await officer.client.post(
      `${API}/orders/${kwesi}/contact-instructions`,
      {
        source: 'TELEPHONE',
        kind: 'CORRECTED_NUMBER',
        contact_number: '+233240911555',
        from_name: 'Ama',
      },
      { origin: OPS, headers: { 'Idempotency-Key': randomUUID() } },
    );
    expect(recorded.status, recorded.text).toBe(201);
    expect(viewsOf(await read(officer, '&view=ALL'), kwesi)).toContain('NEEDS_OPS');
    const order = await officer.client.get(`${API}/orders/${kwesi}`);
    const applied = await officer.client.post(
      `${API}/orders/${kwesi}/recipient-correction`,
      {
        note: 'The recipient gave it',
        recipient: { phone: '+233240911555' },
        instruction_id: (recorded.json() as { instruction_id: string }).instruction_id,
      },
      {
        origin: OPS,
        headers: { 'If-Match': order.header('etag') ?? '', 'Idempotency-Key': randomUUID() },
      },
    );
    expect(applied.status, applied.text).toBe(200);
    const after = await read(officer, '&view=ALL');
    expect(viewsOf(after, kwesi)).not.toContain('NEEDS_OPS');
    // Applying the correction keeps the history (a confirmed record is also reset: `recipient-contact-versions.db.test.ts`).
    const record = await officer.client.get(`${API}/orders/${kwesi}/confirmation`);
    expect(
      (record.json() as { confirmation_attempts: unknown[] }).confirmation_attempts,
    ).toHaveLength(1);
    expect(entry(after, kojo)?.contact_version).toBe(before);
    expect((await search(officer, { q: '024 091 1911' })).map((item) => item.id)).toEqual([kojo]);
    expect((await search(officer, { q: '024 091 1555' })).map((item) => item.id)).toEqual([kwesi]);
  });

  // Break caught: a parcel of another hub in an officer's list, count or search, or missing from its own officer's.
  it('shows a parcel of the other hub to that hub’s officer alone', async () => {
    await routes.admin.query('set session_replication_role = replica');
    for (const [table, column] of [
      ['"order"', 'id'],
      ['recipient_confirmation', 'order_id'],
      ['recipient_contact_version', 'order_id'],
    ] as const) {
      await routes.admin.query(`update ${table} set responsible_hub_id = $1 where ${column} = $2`, [
        HUB_B,
        kojo,
      ]);
    }
    await routes.admin.query('reset session_replication_role');
    const theirs = await read(other, '&view=ALL');
    expect(theirs.items.map((item) => item.order_id)).toEqual([kojo]);
    expect(theirs.counts_by_view?.all).toBe(1);
    const found = await other.client.post(`${API}/ops/lookup`, { q: 'Afriyie' }, { origin: OPS });
    expect(found.text).toContain(kojo);
    expect(entry(await read(officer, '&view=ALL'), kojo)).toBeUndefined();
    const elsewhere = await officer.client.post(
      `${API}/ops/lookup`,
      { q: 'Afriyie' },
      { origin: OPS },
    );
    expect(elsewhere.status, elsewhere.text).toBe(200);
    expect(elsewhere.text).not.toContain(kojo);
  });

  // Break caught: a read a parcel at a time (the statements of one item and of five differ).
  it('reads a page of five in the statements a page of one takes', async () => {
    const statementsOf = async (size: number): Promise<number> => {
      await routes.admin.query(
        `update session set last_activity_at = clock_timestamp() where principal_id = $1 and terminated_at is null`,
        [officer.identity.id],
      );
      const { result, statements } = await routes.kit.trace(() =>
        officer.client.get(`${API}/recipient-confirmations?view=ALL&page_size=${String(size)}`),
      );
      expect(result.status, result.text).toBe(200);
      return statements.length;
    };
    expect(await statementsOf(5)).toBe(await statementsOf(1));
  });

  // Break caught (A7): every parcel's whole notice history read to classify it, an older delivery taken for a channel's outcome, or a column no view reads made for every parcel.
  it('classifies from the current notices and each channel’s latest delivery alone, and says the follow-up across two pages', async () => {
    const notice = async (kind: string, cause: string): Promise<string> => {
      const id = randomUUID();
      await routes.admin.query('set session_replication_role = replica');
      try {
        await routes.admin.query(
          `insert into vendor_contact_notice (id, order_id, responsible_hub_id, audience, vendor_organization_id, kind, cause_key, service_date, channels, facts, decided_by_type)
           select $1, o.id, o.responsible_hub_id, 'VENDOR', o.vendor_organization_id, $3, $4, current_date, '{SMS}', '{}'::jsonb, 'SYSTEM' from "order" o where o.id = $2`,
          [id, waiting, kind, cause],
        );
      } finally {
        await routes.admin.query('reset session_replication_role');
      }
      return id;
    };
    const delivered = async (
      contact: string,
      state: 'DELIVERED' | 'FAILED',
      minutesAgo: number,
    ) => {
      const message = await insertNotification(routes.admin, {
        hubId: HUB_A,
        subjectId: randomUUID(),
        state,
        createdAt: new Date(Date.now() - minutesAgo * 60_000).toISOString(),
      });
      await routes.admin.query('set session_replication_role = replica');
      try {
        await routes.admin.query('update notification set contact_notice_id = $2 where id = $1', [
          message.id,
          contact,
        ]);
      } finally {
        await routes.admin.query('reset session_replication_role');
      }
    };
    // Past notices of a hold that is over, and the current one, whose latest text failed after an earlier one arrived.
    for (const day of ['one', 'two', 'three'])
      await delivered(await notice('PARCEL_HELD_STATUS', day), 'DELIVERED', 300);
    const current = await notice('ORDER_CHANGED', 'change');
    await delivered(current, 'DELIVERED', 60);
    await delivered(current, 'FAILED', 1);

    const [facts] = rowsOf(
      await asApplication(
        routes,
        staffContext('dispatch.read'),
        `select * from melarc.recipient_queue_facts(array['${HUB_A}']::uuid[], null, null) where order_id = '${waiting}'`,
      ),
    );
    expect(
      Object.keys(facts ?? {}).filter((column) => /name|code|fulfilment|since|vendor/.test(column)),
    ).toEqual([]);
    expect(facts?.notices).toEqual([
      {
        kind: 'ORDER_CHANGED',
        channels: ['SMS'],
        current: true,
        deliveries: [
          {
            channel: 'SMS',
            state: 'FAILED',
            suppression_reason: null,
            outcome_class: 'DELIVERY_FAILED',
          },
        ],
      },
    ]);
    const first = await read(officer, '&view=NEEDS_OPS');
    expect(entry(first, waiting)?.queue).toMatchObject({ sender_follow_up: true });
    const paged = async (size: number): Promise<string[]> => {
      const one = (
        await officer.client.get(
          `${API}/recipient-confirmations?view=ALL&page_size=${String(size)}`,
        )
      ).json() as Page;
      const two = (
        await officer.client.get(
          `${API}/recipient-confirmations?view=ALL&page_size=${String(size)}&page_token=${one.next_page_token ?? ''}`,
        )
      ).json() as Page;
      expect(two.counts_by_view).toEqual(one.counts_by_view);
      return [...one.items, ...two.items].map((item) => item.order_id);
    };
    const all = (await read(officer, '&view=ALL')).items.map((item) => item.order_id);
    expect(await paged(Math.ceil(all.length / 2))).toEqual(all);
  });

  // Break caught: a rider the run no longer names still reading its calls (the card and its number).
  it('drops the calls of a rider the run no longer names', async () => {
    const successor = await arrangedRider(routes.kit, routes.admin, HUB_A);
    await routes.admin.query(
      `update delivery_run set assigned_rider_id = $2, assigned_at = now() where id = $1`,
      [ready.run.id, successor.id],
    );
    const former = await ready.rider.client.get(`${API}/recipient-confirmations?page_size=100`);
    expect(former.status, former.text).toBe(200);
    expect((former.json() as Page).items).toEqual([]);
    const theirs = await successor.client.get(`${API}/recipient-confirmations?page_size=100`);
    expect(entry(theirs.json() as Page, carried)).toBeDefined();
  });

  // Break caught (A6): a shared number's parcels cut at the search's bound with nothing said, a chosen hub ignored, a parcel of a hub outside the grant listed, or a number in an address.
  it('says when a search is cut at its bound and lists every parcel of the number in the queue, by hub and run', async () => {
    const many = '+233240911777';
    const run = await loads.releasedRun([parcel({ phone: many }), parcel({ phone: many })]);
    const rest = await doorstepOrders(
      routes,
      vendor,
      days,
      Array.from({ length: 51 }, () => parcel({ phone: many })),
    );
    const elsewhere = rest.slice(0, 2);
    const two = await routes.actor(BUNDLE_IDS.opsStaff, HUB_A);
    await routes.admin.query('set session_replication_role = replica');
    try {
      for (const [table, column] of [
        ['"order"', 'id'],
        ['recipient_confirmation', 'order_id'],
        ['recipient_contact_version', 'order_id'],
      ] as const) {
        await routes.admin.query(
          `update ${table} set responsible_hub_id = $1 where ${column} = any($2::uuid[])`,
          [HUB_B, elsewhere],
        );
      }
      await routes.admin.query('update session set authorized_hub_ids = $2 where id = $1', [
        two.sessionId,
        [HUB_A, HUB_B],
      ]);
    } finally {
      await routes.admin.query('reset session_replication_role');
    }
    const inA = [...run.orders, ...rest.slice(2)].toSorted();
    const search = async (actor: Actor, body: Record<string, unknown>) => {
      const found = await actor.client.post(
        `${API}/ops/lookup`,
        { q: '024 091 1777', ...body },
        { origin: OPS },
      );
      expect(found.status, found.text).toBe(200);
      const answer = found.json() as {
        items: { kind: string; id: string }[];
        recipient_calls_truncated?: boolean;
      };
      return {
        ids: answer.items
          .filter((item) => item.kind === 'RECIPIENT_CONFIRMATION')
          .map((item) => item.id)
          .toSorted(),
        truncated: answer.recipient_calls_truncated === true,
      };
    };
    const cut = await search(officer, {});
    expect([cut.ids.length, cut.truncated]).toEqual([50, true]);
    expect(await search(two, { hub_id: HUB_B })).toEqual({
      ids: elsewhere.toSorted(),
      truncated: false,
    });
    expect((await search(officer, { hub_id: HUB_B })).ids).toEqual([]);
    // The queue lists every one, page by page, by the order of any one of them; a number is in no address.
    const every = async (actor: Actor, query: string): Promise<string[]> => {
      const ids: string[] = [];
      let token = '';
      do {
        const response = await actor.client.get(
          `${API}/recipient-confirmations?page_size=20&${query}${token}`,
        );
        expect(response.status, response.text).toBe(200);
        const page = response.json() as Page;
        ids.push(...page.items.map((item) => item.order_id));
        token = page.next_page_token === null ? '' : `&page_token=${page.next_page_token}`;
      } while (token !== '');
      return ids.toSorted();
    };
    expect(await every(officer, `same_number_as=${cut.ids[0] ?? ''}`)).toEqual(inA);
    expect(await every(two, `same_number_as=${elsewhere[0] ?? ''}&hub_id=${HUB_A}`)).toEqual(inA);
    expect(await every(officer, `same_number_as=${elsewhere[0] ?? ''}`)).toEqual([]);
    expect(
      await every(officer, `same_number_as=${run.orders[0] ?? ''}&delivery_run_id=${run.run.id}`),
    ).toEqual(run.orders.toSorted());
    // Choosing one records on that parcel alone.
    const chosen = cut.ids[10] ?? '';
    await loads.called(officer, chosen, { outcome: 'unreachable', reason_code: 'NOT_REACHABLE' });
    expect(
      await routes.rows(
        `select distinct order_id from recipient_contact_attempt where order_id = any($1::uuid[])`,
        [[...inA, ...elsewhere]],
      ),
    ).toEqual([{ order_id: chosen }]);
  });
});
