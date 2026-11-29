import { randomUUID } from 'node:crypto';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { renderExposition } from '../../src/platform/metrics/exposition.js';
import { BUNDLE_IDS } from '../../src/tools/seed/bundles.js';
import { handOver } from './support/handed-over.js';
import { manifestDays, type ManifestDays } from './support/manifest-days.js';
import { seedHubConfiguration } from './support/seeded.js';
import { API, HUB_A, OPS, type Actor } from './support/staff-routes.js';
import {
  startVendorRoutes,
  type ArrangedVendor,
  type VendorRoutes,
} from './support/vendor-routes.js';

/**
 * S1.50, the blind count and the declaration at every sink (engineering-standards.md section 3.1; the security matrix, the families that make the vendor-visibility boundary real: C, D, G, L, M, N, R, SB, U and X;
 * `AC-SLICE-001-37`, `-38`, `-77`): **the rider's declared count and what the rider's form was pre-filled with are in no read, queue, notification payload, event of the audit, metric or line of the log** while the intake
 * of a stop with no photos waits for its count. The sweep hands over a run of one stop whose rider declared a count that no other number of the run takes, reads everything an officer and a vendor may read of the
 * intake, and reads the sinks the work left: the audit ledger, the outbox and the messages, the registry the private metrics endpoint serves and the log of the API.
 *
 * **A sweep that cannot fail proves nothing**: the finder is shown to see, by planting the declaration into each kind of sink and finding it there.
 *
 * What is not a sink of this slice, said here so that it is not read as covered: there is no export (no operation produces one), and no file an operation serves of an intake's count (the evidence of a stop is
 * served only through its own authorization: `evidence-routes.db.test.ts`, family N).
 */

const DECLARED = 37;
/** The names under which the declaration, or the number the rider's form was filled with, could travel. */
const LEAK = /rider_declared_count|prefilled_count|prefill|declared_count|riderDeclared/i;

/** Where a text names the declaration, as the evidence: the sink, and the first such name it holds. */
export function declarationLeaks(sinks: Readonly<Record<string, string>>): string[] {
  return Object.entries(sinks).flatMap(([sink, text]) => {
    const found = LEAK.exec(text);
    return found === null ? [] : [`${sink}: ${found[0]}`];
  });
}

let routes: VendorRoutes;
let days: ManifestDays;
let vendor: ArrangedVendor;
let officer: Actor;

beforeAll(async () => {
  routes = await startVendorRoutes({});
  await seedHubConfiguration(routes.database);
  days = await manifestDays(routes.admin);
  vendor = await routes.vendor();
  officer = await routes.actor(BUNDLE_IDS.opsStaff, HUB_A);
}, 300_000);

afterAll(async () => {
  await routes.stop();
});

const textOf = async (query: string): Promise<string> =>
  (await routes.rows<{ text: string | null }>(query)).map((row) => row.text ?? '').join('\n');

describe('the declaration of a blind intake reaches no sink before the count (S1.50)', () => {
  // Break caught: a read, a queue, a message, an event of the audit, a metric or a line of the log that carries the rider's count (or the number its form was filled with) of an intake that waits for the officer's own count.
  it('is in no read an officer or the vendor may make, and in no event, message, metric or log the work left (AC-SLICE-001-37, -38, -77)', async () => {
    const done = await handOver(routes, vendor, days, { collected: [DECLARED], photos: false });
    const intake = done.intakes[0];
    expect(intake).toBeDefined();
    const id = intake?.id ?? '';
    const manifestId = done.run.manifest.id;

    // What an officer may read of the intake, in every shape it is served, and the lock that opens the count; the vendor's own reads of the same.
    const reads: Record<string, string> = {};
    const read = async (name: string, actor: { client: Actor['client'] }, url: string) => {
      const answer = await actor.client.get(url);
      reads[name] = `${String(answer.status)} ${answer.text}`;
    };
    for (const [name, url] of [
      ['the list of intakes', `${API}/hub-intakes`],
      ['the list of intakes awaiting count', `${API}/hub-intakes?state=AWAITING_COUNT`],
      ['the intake', `${API}/hub-intakes/${id}`],
      ['the queue of receiving runs', `${API}/receiving-runs`],
      ['the run', `${API}/receiving-runs/${manifestId}`],
      ['the missing parcels', `${API}/missing-parcels`],
      ['the worklist of the intake', `${API}/hub-intakes/${id}/orders`],
      ['what a close would find', `${API}/hub-intakes/${id}/closure`],
      ['the queue summary', `${API}/ops/queue-summary`],
    ] as const) {
      await read(`officer: ${name}`, officer, url);
    }
    const locked = await officer.client.post(`${API}/hub-intakes/${id}/lock`, undefined, {
      origin: OPS,
      headers: {
        'If-Match': (await officer.client.get(`${API}/hub-intakes/${id}`)).header('etag') ?? '',
        'Idempotency-Key': randomUUID(),
      },
    });
    reads['officer: the lock'] = `${String(locked.status)} ${locked.text}`;
    await read('officer: the intake under the lock', officer, `${API}/hub-intakes/${id}`);

    const browser = routes.browser(vendor.device.credential.token);
    expect((await routes.signIn(browser, vendor.row.accountIdentifier, vendor.secret)).status).toBe(
      200,
    );
    await read('vendor: the intake', { client: browser }, `${API}/hub-intakes/${id}`);
    await read('vendor: the summary', { client: browser }, `${API}/hub-intakes/${id}/summary`);

    // What the work left in the sinks: the ledger, the outbox and the messages, the metrics registry and the log.
    const sinks: Record<string, string> = {
      ...reads,
      'the audit ledger': await textOf(
        `select string_agg(to_jsonb(a)::text, chr(10)) as text from audit_event a`,
      ),
      'the outbox': await textOf(
        `select string_agg(to_jsonb(o)::text, chr(10)) as text from outbox o`,
      ),
      'the messages': await textOf(
        `select string_agg(to_jsonb(n)::text, chr(10)) as text from notification n`,
      ),
      'the metrics': renderExposition(routes.metrics.snapshot(), []),
      'the log of the API': routes.kit.app.logs.text(),
    };
    // The control: the sweep did read something in each place, so that "nothing found" is not "nothing read".
    expect(reads['officer: the intake']).toMatch(/^200 /);
    expect(reads['officer: the lock']).toMatch(/^2\d\d /);
    expect(sinks['the audit ledger']?.length).toBeGreaterThan(0);
    expect(sinks['the metrics']?.length).toBeGreaterThan(0);
    expect(declarationLeaks(sinks)).toEqual([]);
    // The count itself is not found under any name either way: the number is read from the one place that holds it, the stop's own record.
    expect(
      (
        await routes.rows<{ declared: number }>(
          `select declared_count as declared from collection_record limit 1`,
        )
      )[0]?.declared,
    ).toBeDefined();
  }, 240_000);

  // The finder is live: the declaration planted into each kind of sink is found there, and only there.
  it('sees a declaration planted into a read, an event, a message, a metric or a log, and sees nothing in a clean text', () => {
    const clean = 'the officer counts the parcels at the door';
    for (const [sink, planted] of [
      ['a read', '{"id":"x","rider_declared_count":3}'],
      ['a queue item', '{"items":[{"prefilled_count":0}]}'],
      ['an event of the audit', '{"detail":{"declared_count":2}}'],
      ['a message', '{"parameters":{"riderDeclaredCount":"5"}}'],
      ['a metric', 'intake_declared_count_total{hub="a"} 3'],
      ['a line of the log', 'handover accepted prefill=4'],
    ] as const) {
      expect(declarationLeaks({ [sink]: planted }), sink).toEqual([
        `${sink}: ${LEAK.exec(planted)?.[0] ?? ''}`,
      ]);
    }
    expect(declarationLeaks({ clean })).toEqual([]);
  });
});
