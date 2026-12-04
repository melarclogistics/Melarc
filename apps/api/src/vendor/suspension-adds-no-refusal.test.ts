import { readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

/**
 * **A suspension stops starting or advancing work and refuses nothing that records what Melarc physically holds** (the Product Owner's decisions of 30 November 2026, D-08-01: once Melarc has the parcels, their
 * collection, handover, check-in, orders, dispatch and delivery continue under the usual payment and delivery rules; a suspension alone strands no parcel and delays no recipient).
 *
 * This is the tripwire for it. The code of the pickup, fleet and hub domains reads the vendor's standing in exactly two places, and each is the start of work, never the record of goods: **the creation of a request** and
 * **its confirmation**. A third place that reads a vendor organisation's operational status, or names `SUSPENDED` of one, is a refusal the owner did not decide, so the test fails and names the file; the one who adds it
 * decides first whether it records goods Melarc holds (never refused) or starts work (which may be).
 */
const SRC = join(dirname(fileURLToPath(import.meta.url)), '..');
const DOMAINS = ['pickup', 'fleet', 'hub'] as const;
const STARTS_OF_WORK: readonly string[] = [
  'pickup/pickup-request-creation.service.ts',
  'pickup/pickup-request-confirmation.service.ts',
];

function sourcesOf(directory: string): string[] {
  const found: string[] = [];
  for (const name of readdirSync(directory)) {
    const path = join(directory, name);
    if (statSync(path).isDirectory()) found.push(...sourcesOf(path));
    else if (name.endsWith('.ts') && !name.endsWith('.test.ts')) found.push(path);
  }
  return found;
}

describe('a suspension adds no refusal to a step that records what Melarc holds (D-08-01)', () => {
  it('reads the vendor organisation’s standing only where work is started: a booking and its confirmation', () => {
    const readers = DOMAINS.flatMap((domain) => sourcesOf(join(SRC, domain)))
      .filter((path) => {
        const text = readFileSync(path, 'utf8');
        return text.includes('vendor_organization') && /operational_status|'SUSPENDED'/.test(text);
      })
      .map((path) => relative(SRC, path).replaceAll('\\', '/'))
      .sort();

    expect(readers).toEqual([...STARTS_OF_WORK].sort());
  });
});
