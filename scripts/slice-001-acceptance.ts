/**
 * The tables of the SLICE-001 acceptance record (S1.56, `delivery/planning/SLICE-001-ACCEPTANCE.md`) that are made from the repository and never written by hand: **the criteria**, each with its feature, its words
 * and the kinds of test that cite it (the inventory of `slice-001-citations.ts`), and **the demonstration script**, each of its twelve steps and each row of its exception table with the criteria that step is made of (the
 * plan's §6.3) and the kinds of test that run for them. A figure of the record's prose that the inventory can give is given here, so that it cannot go stale: `slice-001-acceptance.test.ts` fails when the record holds a table
 * other than the one this file writes, and `pnpm node scripts/slice-001-acceptance.ts --write` rewrites the two marked regions.
 *
 * **What the tables say, and what they do not.** A kind is where a citation runs: `database` (a real PostgreSQL behind the real application, through its routes), `unit`, `screen` (the Ops Portal's component and page
 * tests), `browser` (Playwright against the portal), `journey` (the integrated harness: the real stack, the real worker, a browser) and `root` (a script of the repository). **A citation is an inventory, not a proof**
 * (S1.52): whether a test proves what it cites is reviewed in each task's handoff. A criterion that the slice cannot demonstrate is named as owed, with where it is owed (`OWED_ELSEWHERE`), and is never counted as evidenced.
 */

import { readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { OWED_ELSEWHERE, readInventory } from './slice-001-citations.ts';

export type Kind = 'database' | 'unit' | 'screen' | 'browser' | 'journey' | 'root';
export const KIND_ORDER: readonly Kind[] = [
  'database',
  'unit',
  'screen',
  'browser',
  'journey',
  'root',
];

/** The kind of test a file is, by where it lives. */
export function kindOf(file: string): Kind {
  if (file.startsWith('e2e/')) return 'journey';
  if (file.startsWith('scripts/')) return 'root';
  if (file.startsWith('apps/ops-web/test/')) return 'browser';
  if (file.startsWith('apps/ops-web/')) return 'screen';
  if (file.includes('/test/database/')) return 'database';
  return 'unit';
}

export interface Row {
  readonly id: string;
  readonly feature: string;
  readonly title: string;
}

/** The criteria of the slice in the order of the files that state them, with the feature each belongs to and its title. */
export function criteriaOf(root: string): Row[] {
  const rows: Row[] = [];
  const walk = (directory: string): void => {
    for (const entry of readdirSync(directory, { withFileTypes: true }).toSorted((a, b) =>
      a.name.localeCompare(b.name),
    )) {
      const path = join(directory, entry.name);
      if (entry.isDirectory()) walk(path);
      else if (entry.name.endsWith('.md')) {
        const feature = entry.name.replace(/\.md$/, '');
        for (const match of readFileSync(path, 'utf8').matchAll(
          /^### `(AC-SLICE-001-\d{2,3})` — (.+)$/gm,
        )) {
          rows.push({ id: match[1] ?? '', feature, title: (match[2] ?? '').trim() });
        }
      }
    }
  };
  walk(join(root, 'features'));
  return rows.toSorted((a, b) => a.id.localeCompare(b.id));
}

/** The twelve steps of the normal path, with the criteria each is made of (the plan's §6.3, which this file holds). */
export const STEPS: readonly {
  readonly step: string;
  readonly text: string;
  readonly criteria: readonly number[];
}[] = [
  {
    step: '1',
    text: 'Ops creates a request for a registered vendor (3 packages, Tuesday, recipient pays); the estimate is provisional; a declared value above GH₵500 needs the cap acknowledgement',
    criteria: [1, 56, 81],
  },
  { step: '2', text: 'Ops confirms it; it joins the unmanifested pool', criteria: [1, 11] },
  {
    step: '3',
    text: 'Ops builds a manifest, orders the stops, assigns a rider; vendor self-cancellation closes',
    criteria: [11, 12, 19],
  },
  {
    step: '4',
    text: 'Ops dispatches; the rider is notified; the run has not started',
    criteria: [13],
  },
  {
    step: '5',
    text: 'The rider starts the run and works the stops out of order',
    criteria: [14, 16],
  },
  {
    step: '6',
    text: 'At a stop the rider records 3 collected; the vendor enters the code in the portal; the channel is `PORTAL`',
    criteria: [20, 23, 24],
  },
  {
    step: '7',
    text: 'The rider submits the hub handover with the pre-filled count, corrected before submission',
    criteria: [18, 44, 75],
  },
  {
    step: '8',
    text: 'A receiver opens the intake; the declared count is nowhere in the response',
    criteria: [37, 77],
  },
  {
    step: '9',
    text: 'The receiver submits the physical count; the comparison is revealed',
    criteria: [38, 40],
  },
  {
    step: '10',
    text: 'Ops itemizes 3 parcels into 3 orders, choosing a size class; the server prices; the officer is recorded',
    criteria: [47, 58],
  },
  {
    step: '11',
    text: 'One parcel is bound for Kumasi; Ops transcribes the waybill charge; the server applies margin and surcharge',
    criteria: [49, 59],
  },
  { step: '12', text: 'Ops closes the intake against the hub count', criteria: [40, 52] },
];

/** The rows of the exception table, with the criteria each is made of. */
export const EXCEPTIONS: readonly {
  readonly path: string;
  readonly criteria: readonly number[];
}[] = [
  {
    path: 'Single-package self-booking: refused, `PICKUP_MINIMUM_NOT_MET` *(Vendor PWA)*',
    criteria: [2],
  },
  {
    path: 'Corridor delivery off its batch day: priced at the corridor’s off-day fee, not refused',
    criteria: [48],
  },
  { path: 'Large parcel delivered in Accra: GH₵35 flat, no size surcharge', criteria: [49] },
  { path: 'Large parcel to Kumasi: carrier cost + margin + GH₵30', criteria: [49, 59] },
  {
    path: 'Outside-Accra order, hub margin unset: refused, not priced at cost (`MARGIN_NOT_CONFIGURED`)',
    criteria: [50],
  },
  { path: 'Itemization with no size class: refused (`SIZE_CLASS_REQUIRED`)', criteria: [58] },
  {
    path: 'One-package exception: any holder of the key approves, recipient details mandatory, the GH₵20 fee applies',
    criteria: [3],
  },
  { path: 'Booking past the hub cutoff: confirms and queues for Ops review', criteria: [4] },
  {
    path: 'Short collection: `PARTIALLY_COLLECTED` with a reason, office flagged *(Rider app)*',
    criteria: [21],
  },
  {
    path: 'Zero collection: routed to failure, no completed stop, no handover *(Rider app)*',
    criteria: [20, 36],
  },
  {
    path: 'Portal down at the door: SMS fallback to the registered number only, logged *(Rider app, Vendor PWA)*',
    criteria: [24, 73],
  },
  {
    path: 'Vendor merely busy: no fallback; the ordinary failure flow after the door wait *(Rider app)*',
    criteria: [25],
  },
  {
    path: 'Declaration 10, physical 9: closure requires 9; the 10 survives as discrepancy history',
    criteria: [40, 52],
  },
  {
    path: 'Damage on a matching count: recordable, `MATCH` variance, `DAMAGED` condition, senior review',
    criteria: [41],
  },
  {
    path: 'An order in `PAYMENT_REQUIRED` counts toward parity; the intake still closes',
    criteria: [51],
  },
  { path: 'Two receivers on one intake: one wins, the other `STATE_CONFLICT`', criteria: [43] },
  {
    path: 'Vendor views the closed intake: summary only, no blind count, declaration, evidence or adjudication *(Vendor PWA)*',
    criteria: [46],
  },
];

const idOf = (number: number): string => `AC-SLICE-001-${String(number).padStart(2, '0')}`;

interface Evidence {
  readonly kinds: Set<Kind>;
  readonly files: Set<string>;
}

function evidenceOf(root: string): Map<string, Evidence> {
  const inventory = readInventory(root);
  const found = new Map<string, Evidence>();
  for (const citation of inventory.citations) {
    if (citation.standing === 'SKIPPED') continue;
    const entry = found.get(citation.criterion) ?? { kinds: new Set(), files: new Set() };
    entry.kinds.add(kindOf(citation.file));
    entry.files.add(citation.file);
    found.set(citation.criterion, entry);
  }
  return found;
}

const kindsText = (kinds: ReadonlySet<Kind>): string =>
  KIND_ORDER.filter((kind) => kinds.has(kind)).join(', ');

/** What the record's step and exception tables hold of one criterion: where it runs, or that it is owed. */
function standingOf(evidence: Map<string, Evidence>, id: string): string {
  if (id in OWED_ELSEWHERE) return 'owed (section 4)';
  const entry = evidence.get(id);
  return entry === undefined ? 'NOT CITED' : kindsText(entry.kinds);
}

/** Section 2 of the record: every criterion of the slice with where its citations run. */
export function criteriaTable(root: string): string {
  const evidence = evidenceOf(root);
  const lines = ['| AC| Feature| Criterion| Kinds of test| Files|', '|---|---|---|---|---|'];
  for (const row of criteriaOf(root)) {
    const entry = evidence.get(row.id);
    const owed = row.id in OWED_ELSEWHERE;
    lines.push(
      `| \`${row.id.slice('AC-SLICE-001-'.length)}\`| ${row.feature}| ${row.title.replaceAll('|', '\\|')}| ${owed ? '**owed**' : entry === undefined ? '**not cited**' : kindsText(entry.kinds)}| ${owed ? '—' : String(entry?.files.size ?? 0)}|`,
    );
  }
  return lines.join('\n');
}

/** Section 1's two tables of the script: each step and each exception row, with its criteria and where they run. */
export function scriptTables(root: string): string {
  const evidence = evidenceOf(root);
  const mine = (criteria: readonly number[]): string =>
    criteria
      .map((number) => {
        const id = idOf(number);
        return `\`${String(number).padStart(2, '0')}\` (${standingOf(evidence, id)})`;
      })
      .join('; ');
  const steps = [
    '| Step| What happens| Criteria, and where each runs| Result (the owner writes it)|',
    '|---|---|---|---|',
    ...STEPS.map((each) => `| ${each.step}| ${each.text}| ${mine(each.criteria)}| |`),
  ];
  const exceptions = [
    '| Path| Criteria, and where each runs| Result (the owner writes it)|',
    '|---|---|---|',
    ...EXCEPTIONS.map((each) => `| ${each.path}| ${mine(each.criteria)}| |`),
  ];
  return `${steps.join('\n')}\n\n${exceptions.join('\n')}`;
}

export const REGIONS = [
  { name: 'script', make: scriptTables },
  { name: 'criteria', make: criteriaTable },
] as const;

const begin = (name: string): string =>
  `<!-- ${name}:begin (written by scripts/slice-001-acceptance.ts) -->`;
const end = (name: string): string => `<!-- ${name}:end -->`;

/** The record with each marked region replaced by what the repository gives now. */
export function regenerate(root: string, text: string): string {
  let result = text;
  for (const region of REGIONS) {
    const start = result.indexOf(begin(region.name));
    const stop = result.indexOf(end(region.name));
    if (start < 0 || stop < start) throw new Error(`the record has no region "${region.name}"`);
    result = `${result.slice(0, start + begin(region.name).length)}\n\n${region.make(root)}\n\n${result.slice(stop)}`;
  }
  return result;
}

export const RECORD = 'delivery/planning/SLICE-001-ACCEPTANCE.md';

if (import.meta.main) {
  const root = join(import.meta.dirname, '..');
  const path = join(root, RECORD);
  const current = readFileSync(path, 'utf8');
  const next = regenerate(root, current);
  if (process.argv.includes('--write')) {
    writeFileSync(path, next);
    console.log(`${RECORD} rewritten`);
  } else if (next !== current) {
    console.error(`${RECORD} is not what the repository gives: run with --write`);
    process.exitCode = 1;
  } else {
    console.log(`${RECORD} is as the repository gives it`);
  }
}
