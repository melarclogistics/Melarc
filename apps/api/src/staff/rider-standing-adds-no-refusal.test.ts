import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';

import { describe, expect, it } from 'vitest';

/**
 * The tripwire of `AC-RIDER-19` (SLICE-009, Milestone B, D-09-06; state-machines.md sections 4.1 and 27): **a standing act refuses nothing that records what Melarc physically holds**, so no source of the pickup, fleet or hub domains may read a rider's
 * standing to refuse the record of goods Melarc holds. A rider that is suspended, made unavailable or offboarded still has goods in hand and a run that is not over: the stop is still arrived at, the collection still recorded, the custody still handed over
 * and the parcels still checked in, by Ops and by the hub, whoever the rider is and whatever its standing.
 *
 * **What a source of those domains may do with a rider's standing**: decide *whom work or custody is given to*, and nothing else. Three files do, and each judges the **destination** (a rider is assigned a run, sent it, or handed its custody only while it is `ACTIVE`
 * and of the run's hub): the assignment (`pickup-manifest-planning.service.ts`), the dispatch (`pickup-manifest-dispatch.service.ts`) and the choice of the rider who receives a run's custody (`run-custody-handover.service.ts`). **None of them judges
 * the rider who already holds the custody of a run.** Any other file of those domains that reads a rider's table, names the refusal of an unavailable rider or reads the facts this milestone adds (the grounds of a suspension, whether a rider holds a run) fails here by name,
 * and the author decides: either the file is not refusing a record of goods in hand (and is added to the list below, with the reason), or the refusal goes.
 */
const SOURCE = resolve(import.meta.dirname, '..');
const DOMAINS = ['pickup', 'fleet', 'hub'] as const;

/** The files that may read a rider's standing, each for the one reason that makes it a choice of whom work or custody is given to. */
const MAY_JUDGE_A_DESTINATION: Readonly<Record<string, string>> = {
  'pickup/pickup-manifest-planning.service.ts':
    'assignRider: the rider a draft run is given to must be ACTIVE and of the run’s hub',
  'pickup/pickup-manifest-dispatch.service.ts':
    'dispatchManifest: the run is sent to its rider only while the rider is ACTIVE and of the hub (the moment the stops reach them)',
  'fleet/run-custody-handover.service.ts':
    'initiateRunCustodyHandover: the rider a run’s custody is handed to must be ACTIVE and of the hub; the rider who holds it is never judged',
};

/** What reads a rider's standing: the table of riders, the refusal of an unavailable rider, and the facts of a standing. */
const READS_A_STANDING: readonly [name: string, pattern: RegExp][] = [
  ['the table of riders', /\brider_identity\b/],
  ['the refusal of an unavailable rider', /\bRiderUnavailable\b|\bRIDER_UNAVAILABLE\b/],
  ['whether a rider holds a run', /\brider_holds_run\b|\bholds_run_in_progress\b/],
  [
    'the grounds of a suspension',
    /\bsuspension_grounds\b|\bSUSPENSION_GROUNDS\b|\bSuspensionGrounds\b/,
  ],
  ['the statuses of a rider', /\bRIDER_STATUSES\b|\bDEVICE_BINDABLE_RIDER_STATUSES\b/],
];

/**
 * Every source file of the domains, by its path from `src`, with its text: **not a test, not a schema (which only declares the foreign key) and not a controller** (a controller names the errors its service may answer for the contract and reads nothing: the three
 * that name `RIDER_UNAVAILABLE` do it for the three services on the list below).
 */
function sourcesOf(root: string): Record<string, string> {
  const found: Record<string, string> = {};
  const walk = (directory: string): void => {
    for (const entry of readdirSync(directory)) {
      const path = join(directory, entry);
      if (statSync(path).isDirectory()) {
        walk(path);
      } else if (
        entry.endsWith('.ts') &&
        !entry.endsWith('.test.ts') &&
        !entry.endsWith('.schema.ts') &&
        !entry.endsWith('.controller.ts')
      ) {
        found[relative(root, path).replaceAll('\\', '/')] = readFileSync(path, 'utf8');
      }
    }
  };
  for (const domain of DOMAINS) walk(join(root, domain));
  return found;
}

/** The files of `sources` that read a rider's standing and are not in `allowed`, each with what it reads. */
function offenders(
  sources: Readonly<Record<string, string>>,
  allowed: Readonly<Record<string, string>>,
): { file: string; reads: string[] }[] {
  const out: { file: string; reads: string[] }[] = [];
  for (const [file, text] of Object.entries(sources)) {
    if (file in allowed) continue;
    const reads = READS_A_STANDING.filter(([, pattern]) => pattern.test(text)).map(
      ([name]) => name,
    );
    if (reads.length > 0) out.push({ file, reads });
  }
  return out;
}

describe('no source of the pickup, fleet or hub domains reads a rider’s standing to refuse the record of goods Melarc holds (AC-RIDER-19)', () => {
  // Break caught: a source that gains a read of a rider's standing in a domain that records goods (a collection, a count, a custody, a check-in), which would let a suspension, an unavailability or an offboarding stop Ops or the hub from recording what is in
  // their hands. The failure names the file and what it reads.
  it('finds none outside the three files that choose whom work or custody is given to', () => {
    const real = sourcesOf(SOURCE);
    expect(Object.keys(real).length).toBeGreaterThan(50);
    expect(offenders(real, MAY_JUDGE_A_DESTINATION)).toEqual([]);
  });

  // Break caught: a tripwire that would pass because it looks at nothing (a moved directory, a renamed domain), or because a file on the list no longer reads a standing.
  it('is looking at the files it names, and each of them still reads a standing', () => {
    const real = sourcesOf(SOURCE);
    for (const file of Object.keys(MAY_JUDGE_A_DESTINATION)) {
      expect(real[file], file).toBeDefined();
      expect(
        READS_A_STANDING.some(([, pattern]) => pattern.test(real[file] ?? '')),
        `${file} no longer reads a rider’s standing: take it off the list`,
      ).toBe(true);
    }
  });

  // Break caught (the tripwire itself, run on a source that does what it forbids): a record of goods that refuses for the rider's standing is found, whichever way it reads it.
  it.each([
    [
      'a collection that reads the table of riders',
      'const r = await tx.execute(sql`select status from rider_identity where id = ${id}`);',
      'the table of riders',
    ],
    [
      'a count that refuses an unavailable rider',
      "throw ApiException.of(ErrorCode.RiderUnavailable, 'No');",
      'the refusal of an unavailable rider',
    ],
    [
      'a check-in that asks whether the rider holds a run',
      'const holds = await tx.execute(sql`select melarc.rider_holds_run(${id})`);',
      'whether a rider holds a run',
    ],
    [
      'a handover that reads the answer of the record',
      'if (detail.standing.holds_run_in_progress) refuse();',
      'whether a rider holds a run',
    ],
    [
      'a failure report that reads the grounds',
      'if (row.suspension_grounds !== null) refuse();',
      'the grounds of a suspension',
    ],
    [
      'an intake that lists the statuses',
      'if (!RIDER_STATUSES.includes(s)) refuse();',
      'the statuses of a rider',
    ],
  ])('finds %s', (_name, text, reads) => {
    expect(offenders({ 'hub/hub-intake-count.service.ts': text }, {})).toEqual([
      { file: 'hub/hub-intake-count.service.ts', reads: [reads] },
    ]);
  });

  it('lets a file on the list read a standing, and a source that reads none pass', () => {
    const sources = {
      'pickup/pickup-manifest-planning.service.ts': 'select status from rider_identity',
      'pickup/collection-record.service.ts': 'select count(*) from pickup_stop',
    };
    expect(offenders(sources, MAY_JUDGE_A_DESTINATION)).toEqual([]);
  });
});
