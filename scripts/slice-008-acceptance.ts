/**
 * The tables of the SLICE-008 acceptance record (S8.31, `delivery/planning/SLICE-008-ACCEPTANCE.md`) that are made from the repository and never written by hand: **the criteria**, each with its feature, its words, the rows
 * of the walk it is part of and the kinds of test that cite it (the inventory of `slice-008-citations.ts`); **the demonstration scripts**, each step and each exception row of the four milestones of the slice's §6 with the criteria
 * it is made of and the kinds of test that run for them; and **the summary** that counts them. A figure of the record's prose that the inventory can give is given here, so that it cannot go stale:
 * `slice-008-acceptance.test.ts` fails when the record holds a table other than the one this file writes, and `node scripts/slice-008-acceptance.ts --write` rewrites the marked regions. It is the generator of
 * `slice-001-acceptance.ts` (S1.56) for a slice of three families of criteria and four milestones: the kind of a test is that file's (`kindOf`), and so is what a citation is, and is not.
 *
 * **What the tables say, and what they do not.** A kind is where a citation runs: `database` (a real PostgreSQL behind the real application, through its routes), `unit`, `screen` (the Ops Portal's component and page
 * tests), `browser` (Playwright against the portal), `journey` (the integrated harness: the real stack, the real worker, a browser) and `root` (a script of the repository). **A citation is an inventory, not a proof**
 * (S1.52, S8.28): whether a test proves what it cites is reviewed in each task's handoff. A criterion the slice cannot demonstrate is named as owed, with where it is owed (`OWED_ELSEWHERE_008`), and is never counted as
 * evidenced; one whose evidence is in part an order the test kit arranges is **fixture verified** (`FIXTURE_VERIFIED`: the delivered order of `AC-VSUSP-04`, since no doorstep completion exists), and the record says so beside it
 * and says for which clause (`FIXTURE_CLAUSES`). **The walk is the owner's**: the column of results stays empty, and nothing here signs.
 */

import { readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { KIND_ORDER, kindOf, type Kind } from './slice-001-acceptance.ts';
import { alternation, readInventory } from './slice-001-citations.ts';
import {
  FIXTURE_CLAUSES,
  FIXTURE_VERIFIED,
  OWED_ELSEWHERE_008,
  SLICE_008,
} from './slice-008-citations.ts';

export interface Row {
  readonly id: string;
  readonly feature: string;
  readonly title: string;
}

/** The criteria of the slice in the order of their identifiers, with the feature each belongs to and its title. */
export function criteriaOf(root: string): Row[] {
  const heading = new RegExp(
    `^### \`((?:${alternation(SLICE_008.family)})\\d{2,3})\` — (.+)$`,
    'gm',
  );
  const rows: Row[] = [];
  const walk = (directory: string): void => {
    for (const entry of readdirSync(directory, { withFileTypes: true }).toSorted((a, b) =>
      a.name.localeCompare(b.name),
    )) {
      const path = join(directory, entry.name);
      if (entry.isDirectory()) walk(path);
      else if (entry.name.endsWith('.md')) {
        const feature = entry.name.replace(/\.md$/, '');
        for (const match of readFileSync(path, 'utf8').matchAll(heading)) {
          rows.push({ id: match[1] ?? '', feature, title: (match[2] ?? '').trim() });
        }
      }
    }
  };
  walk(join(root, 'features'));
  return rows.toSorted((a, b) => a.id.localeCompare(b.id));
}

export interface Step {
  readonly step: string;
  readonly text: string;
  readonly criteria: readonly string[];
}

export interface ExceptionRow {
  readonly path: string;
  readonly criteria: readonly string[];
}

export interface Milestone {
  readonly id: 'A' | 'B' | 'C' | 'D';
  readonly steps: readonly Step[];
  readonly exceptions: readonly ExceptionRow[];
}

/**
 * The four demonstration scripts of the slice's §6 (6.1 to 6.4), each step and each row of each exception table with the criteria it is made of. This file holds them, as `slice-001-acceptance.ts` holds the
 * twelve steps of SLICE-001: the words are the slice's, abridged, and a criterion is named where a test of it runs the rule the step shows.
 */
export const MILESTONES: readonly Milestone[] = [
  {
    id: 'A',
    steps: [
      {
        step: 'A1',
        text: 'Ops Staff of H1 opens *New vendor* and gives the legal name, the responsible hub, a business contact and, separately, a recovery channel; one act makes the organisation, its shared portal account and its allowance record, disabled; the organisation is `PENDING_SENIOR_OPS_REVIEW`, the vendor cannot sign in, and the booking form lists it as awaiting approval and does not let it be chosen',
        criteria: ['AC-VENDOR-01', 'AC-VENDOR-02'],
      },
      {
        step: 'A2',
        text: 'Ops Staff cannot decide it (no approval held: `PERMISSION_DENIED`), and Senior Ops of H2 cannot (another hub: `PERMISSION_DENIED`)',
        criteria: ['AC-VENDOR-03', 'AC-VENDOR-13'],
      },
      {
        step: 'A3',
        text: 'Senior Ops of H1, in another browser after a reload, opens *Vendor approvals*: the application is read from the server with its status, its creator and its version; they approve and choose the registered channel the link goes to; the organisation is `ACTIVE`, exactly one setup grant is queued to that channel, and the allowance still reads `DISABLED_PREPAYMENT_ONLY`',
        criteria: ['AC-VENDOR-04', 'AC-VENDOR-07'],
      },
      {
        step: 'A4',
        text: 'The vendor opens the link, sets its own secret and signs in *(Vendor PWA)*; no administrator ever saw the secret',
        criteria: ['AC-VENDOR-02', 'AC-VENDOR-04'],
      },
      {
        step: 'A5',
        text: 'Ops Staff books a pickup for the vendor: it can now be chosen in the booking form, the pickup location is given on the request and the booking is accepted; nothing about payment changes',
        criteria: ['AC-VENDOR-07', 'AC-VENDOR-11'],
      },
    ],
    exceptions: [
      {
        path: 'Self-approval, three people: Ops Staff who made an application cannot decide it (`PERMISSION_DENIED`); a Senior Ops who made one cannot (`SELF_APPROVAL_FORBIDDEN`), another Senior Ops of H1 or a Platform Admin can; a Platform Admin may decide one they made, and the record shows both actors',
        criteria: ['AC-VENDOR-03'],
      },
      {
        path: 'No business contact, or no recovery channel: each alone is refused, `VALIDATION_FAILED` naming the missing one; nothing is written',
        criteria: ['AC-VENDOR-01', 'AC-VENDOR-02'],
      },
      {
        path: 'Rejection without a reason: refused, `REASON_REQUIRED`; the record stays pending',
        criteria: ['AC-VENDOR-06'],
      },
      {
        path: 'Rejection with a reason: `REJECTED`, terminal, readable, no grant issued; reapplying is a new record',
        criteria: ['AC-VENDOR-05', 'AC-VENDOR-14', 'AC-VSUSP-16'],
      },
      {
        path: 'Decision on a record not pending, on a stale version, or by a second approver after the first: `STATE_CONFLICT`; the record is decided once',
        criteria: ['AC-VENDOR-04', 'AC-VENDOR-05'],
      },
      {
        path: 'The chosen channel cannot be delivered to: `CREDENTIAL_DELIVERY_FAILED`; no grant exists and the decision is not recorded; the approver may decide again',
        criteria: ['AC-VENDOR-04'],
      },
      {
        path: 'A vendor awaiting approval cannot sign in or recover, cannot be chosen in the booking form, and a booking that names it is refused',
        criteria: ['AC-VENDOR-01'],
      },
    ],
  },
  {
    id: 'B',
    steps: [
      {
        step: 'B1',
        text: 'The vendor (or Ops for it) saves two pickup locations: the first is the default and the second is not; Ops moves the default in one act; a deactivated location cannot be the default *(Vendor PWA)*',
        criteria: ['AC-VLOC-01', 'AC-VLOC-02', 'AC-VLOC-03', 'AC-VLOC-08'],
      },
      {
        step: 'B2',
        text: 'Ops books a pickup for the vendor on a saved location; editing the location afterwards does not rewrite the booked request',
        criteria: ['AC-VLOC-04'],
      },
    ],
    exceptions: [
      {
        path: 'Retiring the default location while others exist: refused; the last location may be retired; a retired location is kept',
        criteria: ['AC-VLOC-05', 'AC-VLOC-06', 'AC-VLOC-07'],
      },
      {
        path: 'A vendor reading another vendor’s locations: answered as for a record that does not exist',
        criteria: ['AC-VLOC-09'],
      },
    ],
  },
  {
    id: 'C',
    steps: [
      {
        step: 'C1',
        text: 'The eligibility of a new vendor reads *may book; prepayment required* and discloses none of the four conditions: it says what the commercial gate does, never more',
        criteria: ['AC-VENDOR-11', 'AC-VENDOR-12'],
      },
      {
        step: 'C2',
        text: 'Platform Admin records the allowance decision with a reason; Senior Ops cannot, in either direction; the screen says what the decision changes and what it does not (no order changes, and every vendor-paid portion is still paid before dispatch until credit can be reserved); the eligibility still reads *prepayment required*',
        criteria: ['AC-VENDOR-08', 'AC-VENDOR-09', 'AC-VENDOR-11'],
      },
    ],
    exceptions: [
      {
        path: 'Allowance call with no reason: `REASON_REQUIRED`',
        criteria: ['AC-VENDOR-09', 'AC-VENDOR-10'],
      },
      {
        path: 'Disabling an allowance with confirmed orders and obligations: nothing is repriced or reversed',
        criteria: ['AC-VENDOR-10'],
      },
    ],
  },
  {
    id: 'D',
    steps: [
      {
        step: 'D1',
        text: 'Senior Ops suspends the vendor citing one of the four grounds and a reason: the login is blocked, live sessions end, every non-terminal item is held and says where it is, and nothing is charged, reversed or repriced',
        criteria: ['AC-VSUSP-01', 'AC-VSUSP-03', 'AC-VSUSP-04', 'AC-VSUSP-05', 'AC-VSUSP-06'],
      },
      {
        step: 'D2',
        text: 'Senior Ops of the hub that answers for an item finds it in their own worklist and continues the hold with a reason; it has no end date',
        criteria: ['AC-VSUSP-08'],
      },
      {
        step: 'D3',
        text: 'Platform Admin escalates one held item: the vendor’s contact is told, and the recipient too where a delivery attempt had started; an escalation whose required notice cannot be recorded is refused',
        criteria: ['AC-VSUSP-10'],
      },
      {
        step: 'D4',
        text: 'A return to vendor is asked for a held item: refused with the stated answer, and nothing changes (the return record is SLICE-006’s)',
        criteria: ['AC-VSUSP-17'],
      },
      {
        step: 'D5',
        text: 'Reactivation, by an authority at least as high as the suspender’s, resumes every held item in one act and does not restore the allowance',
        criteria: ['AC-VSUSP-11', 'AC-VSUSP-12', 'AC-VSUSP-13'],
      },
      {
        step: 'D6',
        text: 'Platform Admin terminates a suspended vendor with no hold still `HELD`: the debt is not touched, and the account’s recovery requests and setup grants end in the same transaction',
        criteria: ['AC-VSUSP-14', 'AC-VSUSP-15'],
      },
    ],
    exceptions: [
      {
        path: 'A grounds value outside the four: `VALIDATION_FAILED`',
        criteria: ['AC-VSUSP-02'],
      },
      { path: 'Suspending a suspended vendor: `STATE_CONFLICT`', criteria: ['AC-VSUSP-01'] },
      {
        path: 'Hub Senior Ops disposing of an item accountable to another hub: `PERMISSION_DENIED`; the disposition is scoped by the accountable hub, not by where the parcel is',
        criteria: ['AC-VSUSP-09'],
      },
      {
        path: 'Hub Senior Ops escalating a held item: `PERMISSION_DENIED`; Platform Admin only',
        criteria: ['AC-VSUSP-10'],
      },
      {
        path: 'Reactivating a Platform Admin’s suspension as Senior Ops: refused; symmetric or higher',
        criteria: ['AC-VSUSP-11'],
      },
      {
        path: 'Terminating with a hold still `HELD`, or from `ACTIVE`: `STATE_CONFLICT`',
        criteria: ['AC-VSUSP-14'],
      },
      {
        path: 'A security hold opened by Platform Admin: new business stops, an item out for delivery continues, the vendor still signs in and cannot read the hold, no suspension hold is created; clearing the last open hold restores booking',
        criteria: ['AC-VSUSP-18', 'AC-VSUSP-19'],
      },
    ],
  },
];

interface Evidence {
  readonly kinds: Set<Kind>;
  readonly files: Set<string>;
}

function evidenceOf(root: string): Map<string, Evidence> {
  const inventory = readInventory(root, SLICE_008);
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

/** The words of a criterion that is fixture verified, for the clause the record names where only a clause is (`marker` is the emphasis the criteria table gives the two words). */
function fixtureWords(id: string, marker = ''): string {
  const clause = FIXTURE_CLAUSES[id];
  return `${marker}fixture verified${marker}${clause === undefined ? '' : ` (${clause})`}`;
}

/** What the record's step and exception tables hold of one criterion: where it runs, that it is fixture verified (for which clause, where only a clause is), or that it is owed. */
function standingOf(evidence: Map<string, Evidence>, id: string): string {
  if (id in OWED_ELSEWHERE_008) return 'owed (section 4)';
  const entry = evidence.get(id);
  if (entry === undefined) return 'NOT CITED';
  return id in FIXTURE_VERIFIED
    ? `${kindsText(entry.kinds)}; ${fixtureWords(id)}`
    : kindsText(entry.kinds);
}

/** The label of each row of the walk, and the criteria it is made of: `A1` is a step, `AE1` a row of the exception table of the same milestone. */
export function walkRows(): { readonly label: string; readonly criteria: readonly string[] }[] {
  return MILESTONES.flatMap((milestone) => [
    ...milestone.steps.map((each) => ({ label: each.step, criteria: each.criteria })),
    ...milestone.exceptions.map((each, index) => ({
      label: `${milestone.id}E${String(index + 1)}`,
      criteria: each.criteria,
    })),
  ]);
}

/** The criteria no row of the walk is made of: proved by the tests of the criteria table, and by nothing the owner walks. */
export function outsideTheWalk(root: string): string[] {
  const walked = new Set(walkRows().flatMap((row) => row.criteria));
  return criteriaOf(root)
    .map((row) => row.id)
    .filter((id) => !walked.has(id));
}

/**
 * The results the owner has written in the cells of a region, by the label of the row (`A1`, `AE1`): **the generator writes no result of its own** and keeps what a person wrote, so that walking the record and running
 * `--write` do not undo each other. A result takes no pipe character.
 */
export function resultsOf(region: string): Map<string, string> {
  const found = new Map<string, string>();
  for (const line of region.split('\n')) {
    const cells = line.split('|');
    const label = (cells[1] ?? '').trim();
    if (cells.length < 6 || !/^[A-D]E?\d+$/.test(label)) continue;
    const result = (cells[cells.length - 2] ?? '').trim();
    if (result !== '') found.set(label, result);
  }
  return found;
}

/** One milestone's script: its steps and its exception rows, each with its criteria and where each runs, and the result the owner has written for it, if any. */
export function scriptTables(
  root: string,
  id: Milestone['id'],
  results: ReadonlyMap<string, string> = new Map(),
): string {
  const milestone = MILESTONES.find((each) => each.id === id);
  if (milestone === undefined) throw new Error(`there is no milestone ${id}`);
  const evidence = evidenceOf(root);
  const mine = (criteria: readonly string[]): string =>
    criteria.map((each) => `\`${each}\` (${standingOf(evidence, each)})`).join('; ');
  const steps = [
    '| Step| What happens| Criteria, and where each runs| Result (the owner writes it)|',
    '|---|---|---|---|',
    ...milestone.steps.map(
      (each) =>
        `| ${each.step}| ${each.text}| ${mine(each.criteria)}| ${results.get(each.step) ?? ''}|`,
    ),
  ];
  const exceptions = [
    '| Row| Path| Criteria, and where each runs| Result (the owner writes it)|',
    '|---|---|---|---|',
    ...milestone.exceptions.map((each, index) => {
      const label = `${milestone.id}E${String(index + 1)}`;
      return `| ${label}| ${each.path}| ${mine(each.criteria)}| ${results.get(label) ?? ''}|`;
    }),
  ];
  return `${steps.join('\n')}\n\n${exceptions.join('\n')}`;
}

/** The count of the criteria and of the kinds that cite them, which the record's prose does not state in figures of its own. */
export function summary(root: string): string {
  const evidence = evidenceOf(root);
  const rows = criteriaOf(root);
  const owed = rows.filter((row) => row.id in OWED_ELSEWHERE_008);
  const cited = rows.filter((row) => !(row.id in OWED_ELSEWHERE_008) && evidence.has(row.id));
  const byKind = KIND_ORDER.map((kind) => ({
    kind,
    count: rows.filter((row) => evidence.get(row.id)?.kinds.has(kind) === true).length,
  })).filter((each) => each.count > 0);
  const outside = outsideTheWalk(root);
  return [
    `**${String(rows.length)} criteria: ${String(cited.length)} cited by a test that runs, ${String(owed.length)} owed (${owed.map((row) => `\`${row.id}\``).join(', ')}) and not counted as evidenced.** The criteria each kind of test cites (a criterion may be cited by several kinds): ${byKind.map((each) => `${each.kind} ${String(each.count)}`).join(', ')}.`,
    '',
    `The rows of the four scripts name every criterion but ${outside.length === 0 ? 'none' : outside.map((id) => `\`${id}\``).join(', ')}${outside.length === 0 ? '' : ', which only the tests of the table below prove'}.`,
  ].join('\n');
}

/** Section 2 of the record: every criterion of the slice, the rows of the walk it is part of and where its citations run. */
export function criteriaTable(root: string): string {
  const evidence = evidenceOf(root);
  const rowsOfWalk = walkRows();
  const lines = [
    '| AC| Feature| Criterion| In the walk| Kinds of test| Files|',
    '|---|---|---|---|---|---|',
  ];
  for (const row of criteriaOf(root)) {
    const entry = evidence.get(row.id);
    const owed = row.id in OWED_ELSEWHERE_008;
    const walked = rowsOfWalk
      .filter((each) => each.criteria.includes(row.id))
      .map((each) => each.label);
    const kinds = owed
      ? '**owed**'
      : entry === undefined
        ? '**not cited**'
        : row.id in FIXTURE_VERIFIED
          ? `${kindsText(entry.kinds)}; ${fixtureWords(row.id, '**')}`
          : kindsText(entry.kinds);
    lines.push(
      `| \`${row.id}\`| ${row.feature}| ${row.title.replaceAll('|', '\\|')}| ${walked.length === 0 ? '—' : walked.join(', ')}| ${kinds}| ${owed ? '—' : String(entry?.files.size ?? 0)}|`,
    );
  }
  return lines.join('\n');
}

type Make = (root: string, results: ReadonlyMap<string, string>) => string;

export const REGIONS: readonly { readonly name: string; readonly make: Make }[] = [
  { name: 'summary', make: (root) => summary(root) },
  { name: 'script-a', make: (root, results) => scriptTables(root, 'A', results) },
  { name: 'script-b', make: (root, results) => scriptTables(root, 'B', results) },
  { name: 'script-c', make: (root, results) => scriptTables(root, 'C', results) },
  { name: 'script-d', make: (root, results) => scriptTables(root, 'D', results) },
  { name: 'criteria', make: (root) => criteriaTable(root) },
];

const begin = (name: string): string =>
  `<!-- ${name}:begin (written by scripts/slice-008-acceptance.ts) -->`;
const end = (name: string): string => `<!-- ${name}:end -->`;

/** The record with each marked region replaced by what the repository gives now, and the results the owner wrote in a region kept. */
export function regenerate(root: string, text: string): string {
  let result = text;
  for (const region of REGIONS) {
    const start = result.indexOf(begin(region.name));
    const stop = result.indexOf(end(region.name));
    if (start < 0 || stop < start) throw new Error(`the record has no region "${region.name}"`);
    const written = resultsOf(result.slice(start + begin(region.name).length, stop));
    result = `${result.slice(0, start + begin(region.name).length)}\n\n${region.make(root, written)}\n\n${result.slice(stop)}`;
  }
  return result;
}

export const RECORD = 'delivery/planning/SLICE-008-ACCEPTANCE.md';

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
