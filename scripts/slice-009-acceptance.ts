/**
 * The tables of the SLICE-009 acceptance record (S9.34, `delivery/planning/SLICE-009-ACCEPTANCE.md`) that are made from the repository and never written by hand: **the criteria**, each with its feature, its words, the rows
 * of the walk it is part of and the kinds of test that cite it (the inventory of `slice-009-citations.ts`); **the demonstration scripts**, each step and each exception row of the four milestones of the slice's §6 with the
 * criteria it is made of and the kinds of test that run for them; and **the summary** that counts them. A figure of the record's prose that the inventory can give is given here, so that it cannot go stale:
 * `slice-009-acceptance.test.ts` fails when the record holds a table other than the one this file writes, and `node scripts/slice-009-acceptance.ts --write` rewrites the marked regions. It is the generator of
 * `slice-008-acceptance.ts` (S8.31) for a slice of two families of criteria and four milestones: the kind of a test is `slice-001-acceptance.ts`'s (`kindOf`), and so is what a citation is, and is not.
 *
 * **What the tables say, and what they do not.** A kind is where a citation runs: `database` (a real PostgreSQL behind the real application, through its routes), `unit`, `screen` (the Ops Portal's component and page
 * tests), `browser` (Playwright against the portal), `journey` (the integrated harness: the real stack, the real worker, a browser) and `root` (a script of the repository). **A citation is an inventory, not a proof**
 * (S1.52, S8.28, S9.31): whether a test proves what it cites is reviewed in each task's handoff. A criterion the slice cannot demonstrate is named as owed, with where it is owed (`OWED_ELSEWHERE_009`), and is never
 * counted as evidenced. **The walk is the owner's**: the column of results stays empty, and nothing here signs.
 */

import { readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { KIND_ORDER, kindOf, type Kind } from './slice-001-acceptance.ts';
import { alternation, readInventory } from './slice-001-citations.ts';
import { OWED_ELSEWHERE_009, SLICE_009 } from './slice-009-citations.ts';

export interface Row {
  readonly id: string;
  readonly feature: string;
  readonly title: string;
}

/** The criteria of the slice in the order of their identifiers, with the feature each belongs to and its title. */
export function criteriaOf(root: string): Row[] {
  const heading = new RegExp(
    `^### \`((?:${alternation(SLICE_009.family)})\\d{2,3})\` — (.+)$`,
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
 * The four demonstration scripts of the slice's §6 (6.1 to 6.4), each step and each row of each exception table with the criteria it is made of. This file holds them, as `slice-008-acceptance.ts` holds the four of
 * SLICE-008: the words are the slice's, abridged, and a criterion is named where a test of it runs the rule the step shows. **The walks of A, B and C are one rider's and the staff members of the story**: the slice's §6
 * says who is who in each.
 */
export const MILESTONES: readonly Milestone[] = [
  {
    id: 'A',
    steps: [
      {
        step: 'A1',
        text: 'Ops Staff of H1 opens *New rider* and gives the full name, the phone and the hub; one act makes the rider, `PENDING_APPROVAL`: it has no PIN, no device and no session, the roster shows it as awaiting approval, it can be neither assigned to a run nor bound to a handset, and nobody can sign in as it',
        criteria: ['AC-RIDER-01', 'AC-RIDER-02', 'AC-RIDER-03', 'AC-RIDER-10'],
      },
      {
        step: 'A2',
        text: 'Ops Staff cannot decide it (they hold no approval: `PERMISSION_DENIED`), and Senior Ops of H2 cannot (another hub: `HUB_SCOPE_VIOLATION`)',
        criteria: ['AC-RIDER-04', 'AC-RIDER-13'],
      },
      {
        step: 'A3',
        text: 'Senior Ops of H1, in another browser after a reload, finds the rider in the roster’s *awaiting approval* view: the record is read from the server with its status and its version and, because Senior Ops may decide it, who made it (Ops Staff reading the same record see its status and not the officers); they approve, and the rider is `ACTIVE` and nothing else exists: no PIN, no device, no session, no message',
        criteria: ['AC-RIDER-06', 'AC-RIDER-12'],
      },
      {
        step: 'A4',
        text: 'Senior Ops of H1 binds a handset to the rider in person (the existing device binding: the QR is drawn on the Ops screen), and the rider enrols on it and sets a PIN *(Rider app)*',
        criteria: ['AC-RIDER-06'],
      },
      {
        step: 'A5',
        text: 'Ops assigns the rider to a run of H1: the existing assignment accepts it, and the rider signs in *(Rider app)*',
        criteria: ['AC-RIDER-06'],
      },
    ],
    exceptions: [
      {
        path: 'Self-approval, three people: Ops Staff who made a rider cannot decide it (`PERMISSION_DENIED`); a Senior Ops who made one cannot (`SELF_APPROVAL_FORBIDDEN`), the second Senior Ops of H1 or a Platform Admin can; a Platform Admin may decide one they made, and the record shows both actors, who are then one',
        criteria: ['AC-RIDER-04', 'AC-RIDER-05'],
      },
      {
        path: 'A phone held by a live rider or by an ad-hoc sender, in either direction, in either order and at once: refused, `VALIDATION_FAILED`, the rule named; nothing is written; two entries at once leave one',
        criteria: ['AC-RIDER-09'],
      },
      {
        path: 'A rejected rider’s phone, used again: free again; Ops creates the rider anew with the same phone, another officer approves, a handset is bound and enrolled, and a sign-in with that phone is the new rider’s, never the rejected one’s; the rejected record is unchanged and still read by its own identifier',
        criteria: ['AC-RIDER-07'],
      },
      {
        path: 'A field that must not exist (a PIN, a device, a status, an approver): refused by the schema, `VALIDATION_FAILED`',
        criteria: ['AC-RIDER-02'],
      },
      { path: 'A hub outside the grant: `HUB_SCOPE_VIOLATION`', criteria: ['AC-RIDER-03'] },
      {
        path: 'Rejection without a reason, and with one: `REASON_REQUIRED`; then `REJECTED`, terminal, readable, nothing issued',
        criteria: ['AC-RIDER-07'],
      },
      {
        path: 'A record not pending, a stale version, a second approver after the first: `STATE_CONFLICT`; the record is decided once',
        criteria: ['AC-RIDER-08'],
      },
      {
        path: 'A pending or rejected rider: it cannot be assigned (`RIDER_UNAVAILABLE`), cannot be bound (`STATE_CONFLICT`), and a sign-in is refused as any wrong credential is',
        criteria: ['AC-RIDER-10'],
      },
    ],
  },
  {
    id: 'B',
    steps: [
      {
        step: 'B1',
        text: 'Ops Staff sets an `ACTIVE` rider `TEMPORARILY_UNAVAILABLE`, with or without a one-line note: the roster says so, the rider’s live session ends in the same transaction (the next call is `SESSION_INVALID`), the rider cannot be assigned or dispatched, and a sign-in is refused as any wrong credential is; setting it `ACTIVE` again restores no session: the rider signs in afresh *(Rider app)*',
        criteria: ['AC-RIDER-14', 'AC-RIDER-15', 'AC-RIDER-17'],
      },
      {
        step: 'B2',
        text: 'Senior Ops of H1 suspends the rider citing one of the four grounds and a reason: the session ends with `SUSPENDED`, the device binding stays, and the rider can neither sign in nor be assigned; the suspension is not refused because the rider holds a run in progress: the record says that the rider holds one, Ops opens a custody handover to a replacement rider (the existing act), the replacement accepts it, and nothing moves by itself *(Rider app)*',
        criteria: ['AC-RIDER-17', 'AC-RIDER-18', 'AC-RIDER-19'],
      },
      {
        step: 'B3',
        text: 'Reactivation, with a reason, by Senior Ops of H1 or a Platform Admin (the suspension’s own authority): the rider is `ACTIVE`, no session is restored, and the rider signs in afresh on the bound handset; Ops Staff cannot lift it *(Rider app)*',
        criteria: ['AC-RIDER-20', 'AC-RIDER-24'],
      },
      {
        step: 'B4',
        text: 'Senior Ops of H1 offboards a rider, with a reason: access ends immediately and for good: the sessions end with `OFFBOARDED`, the device binding ends, a pending enrolment grant ends, the record stays queryable, and a later binding is refused',
        criteria: ['AC-RIDER-21', 'AC-RIDER-22'],
      },
    ],
    exceptions: [
      {
        path: 'A grounds value outside the four: `VALIDATION_FAILED`, judged before the record is read',
        criteria: ['AC-RIDER-18'],
      },
      {
        path: 'An act with no reason (suspension, reactivation, offboarding): `REASON_REQUIRED`, judged before the record is read',
        criteria: ['AC-RIDER-18', 'AC-RIDER-20', 'AC-RIDER-21'],
      },
      {
        path: 'Ops Staff suspends, lifts or offboards: `PERMISSION_DENIED`',
        criteria: ['AC-RIDER-24'],
      },
      {
        path: 'Senior Ops of H2 acts on a rider of H1: `HUB_SCOPE_VIOLATION`',
        criteria: ['AC-RIDER-15', 'AC-RIDER-24'],
      },
      {
        path: 'A pair the machine refuses (suspend a suspended rider, offboard a rejected one, set a suspended rider available): `STATE_CONFLICT`; nothing is written, no session is touched',
        criteria: ['AC-RIDER-16', 'AC-RIDER-23'],
      },
      {
        path: 'A stale version, or two officers at once: one wins; the other is `STATE_CONFLICT`; no deadlock',
        criteria: ['AC-RIDER-25'],
      },
      {
        path: 'A rider with a run in progress is suspended or offboarded: accepted; the answer and the record say the rider holds a run; the handover opened by Ops moves custody and nothing else does',
        criteria: ['AC-RIDER-19'],
      },
    ],
  },
  {
    id: 'C',
    steps: [
      {
        step: 'C1',
        text: 'Senior Ops of H1 suspends the Ops Staff member of H1 citing one of the four grounds and a reason: every live session ends with `SUSPENDED` in the same transaction, the person’s trusted browsers end, and a later sign-in is refused as a wrong password is; reactivation, with a reason, restores no session and no trusted browser',
        criteria: ['AC-STAFFADM-01', 'AC-STAFFADM-03', 'AC-STAFFADM-04', 'AC-STAFFADM-05'],
      },
      {
        step: 'C2',
        text: 'A Senior Ops cannot suspend a Senior Ops (`INSUFFICIENT_AUTHORITY`); a Platform Admin can',
        criteria: ['AC-STAFFADM-02'],
      },
      {
        step: 'C3',
        text: 'Senior Ops of H1 offboards an Ops Staff member who has a recovery link outstanding: in one transaction the sessions and trusted browsers end, the recovery request and any setup grant end, their delivery jobs are cancelled, and the record stays; the old recovery link is `RECOVERY_TOKEN_INVALID`',
        criteria: ['AC-STAFFADM-04', 'AC-STAFFADM-07', 'AC-STAFFADM-08', 'AC-STAFFADM-09'],
      },
      {
        step: 'C4',
        text: 'A bootstrap administrator is offboarded: refused while fewer than two proven successors exist, accepted with two; `auth.bootstrap.succeeded` is written once, and the record is never deleted',
        criteria: ['AC-STAFFADM-11', 'AC-STAFFADM-12', 'AC-STAFFADM-13'],
      },
    ],
    exceptions: [
      {
        path: 'A grounds value outside the four; no reason: `VALIDATION_FAILED`; `REASON_REQUIRED`',
        criteria: ['AC-STAFFADM-01'],
      },
      {
        path: 'Ops Staff or another hub’s Senior Ops acts: `PERMISSION_DENIED`; `HUB_SCOPE_VIOLATION`',
        criteria: ['AC-STAFFADM-14'],
      },
      {
        path: 'A recovery completion racing an offboarding, in both orders: one order or the other; never a usable link, a session or a pending delivery job left (an offboarding sent on a version a completion moved is `STATE_CONFLICT` and is sent again)',
        criteria: ['AC-STAFFADM-10'],
      },
      {
        path: 'A successor missing one condition (not approved, no credential, no active authenticator, not active and able to sign in, never signed in): the offboarding of a bootstrap administrator is refused, naming the first condition that fewer than two candidates meet (`STATE_CONFLICT`, the rule `bootstrap_successor_*`); a suspended candidate counts for none',
        criteria: ['AC-STAFFADM-12'],
      },
      {
        path: 'An officer acts on their own account; the last Platform Admin who can sign in (another counts only if they can: active, a password set and a proved authenticator, since 7 December 2026): `STATE_CONFLICT`, the rule `act_on_oneself`; `STATE_CONFLICT`, the rule `last_platform_admin` (a Platform Admin included, for a suspension and an offboarding alike)',
        criteria: ['AC-STAFFADM-15'],
      },
      {
        path: 'An act on a pending or rejected profile, or a second offboarding: `STATE_CONFLICT`',
        criteria: ['AC-STAFFADM-06'],
      },
    ],
  },
  {
    id: 'D',
    steps: [
      {
        step: 'D1',
        text: 'Senior Ops proposes moving the staff member to another bundle they may name, with a reason: the proposal changes nothing: the bundle in force and the live session are as they were',
        criteria: ['AC-STAFFADM-16', 'AC-STAFFADM-22', 'AC-STAFFADM-24'],
      },
      {
        step: 'D2',
        text: 'The second Senior Ops (or a Platform Admin) approves the exact proposal they read, on the version they read: the bundle changes, every live session of the person ends with `AUTHORITY_CHANGED`, the next call is `SESSION_INVALID`, and a fresh sign-in carries the new bundle’s snapshot; the permission-review history shows both actors, both bundles by name, the reason and the moments, and no note',
        criteria: ['AC-STAFFADM-18', 'AC-STAFFADM-19', 'AC-STAFFADM-23'],
      },
    ],
    exceptions: [
      {
        path: 'A stale version; a second proposal while one is open: `STATE_CONFLICT`',
        criteria: ['AC-STAFFADM-17'],
      },
      {
        path: 'The proposer approves: `SELF_APPROVAL_FORBIDDEN` (a Platform Admin excepted)',
        criteria: ['AC-STAFFADM-18'],
      },
      {
        path: 'A privileged bundle on either side, approved by a Senior Ops: `INSUFFICIENT_AUTHORITY`; a Platform Admin can',
        criteria: ['AC-STAFFADM-20'],
      },
      {
        path: 'A bundle that is not assignable, or the bundle already in force: `VALIDATION_FAILED`',
        criteria: ['AC-STAFFADM-22'],
      },
      {
        path: 'A refused proposal: nothing changes; it stays on the record',
        criteria: ['AC-STAFFADM-21'],
      },
      {
        path: 'A decision on a proposal that has been replaced or decided, or on a version that moved: `STATE_CONFLICT`; the page keeps its controls unavailable until a read of the same profile succeeds, and the decision is made again on purpose',
        criteria: ['AC-STAFFADM-15', 'AC-STAFFADM-19'],
      },
      {
        path: 'An officer proposes or decides a change of their own role (a Platform Admin included): `STATE_CONFLICT`, the rule `act_on_oneself`: **not enabled** (the owner decided on 6 December 2026, D-09-21, that it stays refused)',
        criteria: ['AC-STAFFADM-18'],
      },
      {
        path: 'A demotion of an administrator while the other is suspended or offboarded (and the reverse): only the one served first commits; the other is `STATE_CONFLICT`, the rule `last_platform_admin`, its account unchanged and no success event written',
        criteria: ['AC-STAFFADM-15'],
      },
      {
        path: 'A Senior Ops of another hub: `HUB_SCOPE_VIOLATION`, for the proposal, the decision and the history',
        criteria: ['AC-STAFFADM-23', 'AC-STAFFADM-24'],
      },
    ],
  },
];

interface Evidence {
  readonly kinds: Set<Kind>;
  readonly files: Set<string>;
}

/** The inventory reads and parses every test file of the repository: once for each root is enough for the tables one run writes. */
const evidenceOfRoot = new Map<string, Map<string, Evidence>>();

function evidenceOf(root: string): Map<string, Evidence> {
  const known = evidenceOfRoot.get(root);
  if (known !== undefined) return known;
  const inventory = readInventory(root, SLICE_009);
  const found = new Map<string, Evidence>();
  for (const citation of inventory.citations) {
    if (citation.standing === 'SKIPPED') continue;
    const entry = found.get(citation.criterion) ?? { kinds: new Set(), files: new Set() };
    entry.kinds.add(kindOf(citation.file));
    entry.files.add(citation.file);
    found.set(citation.criterion, entry);
  }
  evidenceOfRoot.set(root, found);
  return found;
}

const kindsText = (kinds: ReadonlySet<Kind>): string =>
  KIND_ORDER.filter((kind) => kinds.has(kind)).join(', ');

/** What the record's step and exception tables hold of one criterion: where it runs, or that it is owed. */
function standingOf(evidence: Map<string, Evidence>, id: string): string {
  if (id in OWED_ELSEWHERE_009) return 'owed (section 4)';
  const entry = evidence.get(id);
  return entry === undefined ? 'NOT CITED' : kindsText(entry.kinds);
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
  const owed = rows.filter((row) => row.id in OWED_ELSEWHERE_009);
  const cited = rows.filter((row) => !(row.id in OWED_ELSEWHERE_009) && evidence.has(row.id));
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
    const owed = row.id in OWED_ELSEWHERE_009;
    const walked = rowsOfWalk
      .filter((each) => each.criteria.includes(row.id))
      .map((each) => each.label);
    const kinds = owed
      ? '**owed**'
      : entry === undefined
        ? '**not cited**'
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
  `<!-- ${name}:begin (written by scripts/slice-009-acceptance.ts) -->`;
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

export const RECORD = 'delivery/planning/SLICE-009-ACCEPTANCE.md';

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
