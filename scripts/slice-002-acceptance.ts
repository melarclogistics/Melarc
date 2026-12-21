/**
 * The tables of the SLICE-002 acceptance record (E9, `delivery/planning/SLICE-002-ACCEPTANCE.md`) that are made from the repository and never written by hand: **the planned walk** (the demonstration script of
 * sections 1.0 to 1.9: each row's criteria, and where each of them runs), **the journeys** (section 1.12: whether each is written, that is registered, in the list the harness runs), **the criteria** (section 2: every
 * criterion of the four features, with its standing, the rows of the walk it is part of and what runs for it) and **the summary** that counts them. It is the generator of `slice-009-acceptance.ts` (S9.34)
 * for a slice of 139 rows and 74 identifiers, and it keeps that model: the regions are marked in the record (`<!-- name:begin (written by scripts/slice-002-acceptance.ts) -->` and `<!-- name:end -->`), the kind of
 * a test is `kindOf`'s (`slice-001-acceptance.ts`), what a citation is and is not is `slice-001-citations.ts`'s and what this slice adds to it is `slice-002-citations.ts`'s, and a test fails when the record holds
 * a table other than the one this file writes. `node scripts/slice-002-acceptance.ts` checks it and `--write` rewrites the marked regions.
 *
 * **The generator never writes that something passed.** The evidence stays apart: the kinds of test that run (unit, database, component, stand-in browser, registered journey), what is fixture verified,
 * what is listed apart and counts for nothing, and the hosted run, which is **not run** until a person records one. A criterion is *cited*, *cited with a clause owed to another slice*, *wholly owed*, *carried* or *not
 * cited*; the words *built* and *partly built*, and the figures 36 and 37, belong to the record's old hand-kept tables and to no one's count.
 *
 * **What it keeps.** A region's table is read before it is rewritten and what a person wrote there stays, by the identifier of the row: the row's own words (its path and what must be seen), **the result of the walk,
 * which the generator never writes and only the owner fills**, the *Executed* and *Result* of a journey and the *Hosted CI* of a criterion. The criteria of a walk row are the identifiers its cell names (written in full
 * or as the tests abbreviate them); the cell is made, and a cell that holds other words refuses the write, so that nothing a person wrote is erased unseen. What does not fit the made tables, the plan's *Needs*, *Task* and
 * *Walkable today* and the criteria as first written, moves **once**, by `--fold`, into a list of notes after each region that the generator never writes. Everything outside the regions (the status line, section 4, the
 * signature) is the record's own and is never touched.
 */

import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import ts from 'typescript';

import type { Kind } from './slice-001-acceptance.ts';
import { citationsIn } from './slice-001-citations.ts';
import {
  KIND_LABEL,
  SLICE_002_FAMILY,
  numberOf,
  readInventory002,
  type Inventory002,
} from './slice-002-citations.ts';

export const RECORD = 'delivery/planning/SLICE-002-ACCEPTANCE.md';
const JOURNEY_REGISTRY = 'e2e/harness/journeys/staff-journeys.ts';

/** What the generator knows of the repository: the inventory and the journeys the harness registers. */
export interface Facts {
  readonly inventory: Inventory002;
  readonly registry: readonly string[];
}

const natural = (a: string, b: string): number => a.localeCompare(b, 'en', { numeric: true });

/** The journeys the harness lists (`SLICE-002 E6.1a …` titles of `staff-journeys.ts`), each by its identifier. */
export function registeredJourneys(root: string): string[] {
  const path = join(root, JOURNEY_REGISTRY);
  if (!existsSync(path)) return [];
  const source = ts.createSourceFile(
    path,
    readFileSync(path, 'utf8'),
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.TS,
  );
  const found: string[] = [];
  const visit = (node: ts.Node): void => {
    if (
      ts.isPropertyAssignment(node) &&
      ts.isIdentifier(node.name) &&
      node.name.text === 'title' &&
      ts.isStringLiteralLike(node.initializer)
    ) {
      const id = /^SLICE-002 (E\d+\.\d+[a-z]?)\b/.exec(node.initializer.text)?.[1];
      if (id !== undefined) found.push(id);
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return found.toSorted(natural);
}

export function readFacts(root: string): Facts {
  return { inventory: readInventory002(root), registry: registeredJourneys(root) };
}

// ---------------------------------------------------------------------------------------------------- tables

export interface Table {
  readonly first: number;
  readonly last: number;
  readonly header: string[];
  readonly rows: string[][];
}

const cellsOf = (line: string): string[] =>
  line
    .split(/(?<!\\)\|/)
    .slice(1, -1)
    .map((cell) => cell.trim());
const isSeparator = (line: string | undefined): boolean =>
  line !== undefined && /^\|[-| :]+\|\s*$/.test(line);

/** Every table of a text: its header, then its rows; `first` and `last` are the lines of the header and of the last row. */
export function tablesOf(text: string): Table[] {
  const lines = text.split('\n');
  const tables: Table[] = [];
  for (let index = 0; index < lines.length; index += 1) {
    if (!(lines[index] ?? '').startsWith('|') || !isSeparator(lines[index + 1])) continue;
    const rows: string[][] = [];
    let last = index + 1;
    for (let next = index + 2; (lines[next] ?? '').startsWith('|'); next += 1) {
      rows.push(cellsOf(lines[next] ?? ''));
      last = next;
    }
    tables.push({ first: index, last, header: cellsOf(lines[index] ?? ''), rows });
    index = last;
  }
  return tables;
}

const renderRow = (cells: readonly string[]): string => `| ${cells.join('| ')}|`;
const renderTable = (header: readonly string[], rows: readonly (readonly string[])[]): string =>
  [renderRow(header), `|${header.map(() => '---').join('|')}|`, ...rows.map(renderRow)].join('\n');
const escapeCell = (text: string): string => text.replaceAll('|', '\\|');

// ------------------------------------------------------------------------------------------------ walk rows

const LABEL = /^([SNX])(\d+)([a-z]?)(?![0-9A-Za-z])/;
const GROUP_ORDER: Readonly<Record<string, number>> = { S: 0, N: 1, X: 2 };

/** The stable order of the rows of the walk: the smoke check, then the normal path, then the exceptions; by number, then by suffix (`N3`, `N3b`, `N3c`). */
export function compareLabels(a: string, b: string): number {
  const left = LABEL.exec(a);
  const right = LABEL.exec(b);
  if (left === null || right === null) return a.localeCompare(b);
  return (
    (GROUP_ORDER[left[1] ?? ''] ?? 9) - (GROUP_ORDER[right[1] ?? ''] ?? 9) ||
    Number(left[2]) - Number(right[2]) ||
    (left[3] ?? '').localeCompare(right[3] ?? '')
  );
}

/** The criteria a cell names, in the order it names them: the identifiers in full, and the abbreviated ones the record writes in backticks (`-50`). */
export function linksOfCell(cell: string): string[] {
  const found: string[] = [];
  for (const match of cell.matchAll(/AC-SLICE-002-(\d{1,3})(?!\d)|`-(\d{2,3})`/g)) {
    const number = Number(match[1] ?? match[2]);
    const id = `AC-SLICE-002-${String(number).padStart(2, '0')}`;
    if (!found.includes(id)) found.push(id);
  }
  return found;
}

const PARENTHETICAL = String.raw`(?:\s*\((?:[^()]|\([^()]*\))*\))?`;
const LINK_TOKEN = new RegExp(
  String.raw`\`AC-SLICE-002-\d{1,3}\`${PARENTHETICAL}|\`-\d{2,3}\`${PARENTHETICAL}`,
  'g',
);
/** The words of a made cell that are not the criteria it names: the cell is made, so there are none. */
export const wordsOutsideLinks = (cell: string): string =>
  cell.replaceAll(LINK_TOKEN, '').replaceAll(/[;,\s—]/g, '');

export interface WalkRow {
  readonly label: string;
  readonly idCell: string;
  readonly links: readonly string[];
}

const isWalkTable = (table: Table): boolean =>
  ['Step', 'Row'].includes(table.header[0] ?? '') &&
  table.header.some((cell) => cell.startsWith('Criteria'));

/** The rows of the walk in a text, in either layout (the record as it was kept by hand, or as it is made): every table with a `Step` or `Row` column and a `Criteria` column. */
export function walkRowsOf(text: string): WalkRow[] {
  const rows: WalkRow[] = [];
  for (const table of tablesOf(text).filter(isWalkTable)) {
    const criteria = table.header.findIndex((cell) => cell.startsWith('Criteria'));
    for (const cells of table.rows) {
      const label = LABEL.exec(cells[0] ?? '')?.[0];
      if (label !== undefined) {
        rows.push({ label, idCell: cells[0] ?? '', links: linksOfCell(cells[criteria] ?? '') });
      }
    }
  }
  return rows;
}

// ---------------------------------------------------------------------------------------------------- regions

export type RegionKind = 'summary' | 'walk' | 'journeys' | 'criteria';

export interface RegionSpec {
  readonly name: string;
  readonly kind: RegionKind;
  /** The heading of the section the region belongs to: the legacy table follows it, and the summary goes before it. */
  readonly heading: RegExp;
  /** For the criteria: the feature (file name) whose criteria the region lists. */
  readonly feature?: string;
}

export const REGION_SPECS: readonly RegionSpec[] = [
  { name: 'walk-smoke', kind: 'walk', heading: /^### 1\.0 / },
  { name: 'walk-normal', kind: 'walk', heading: /^### 1\.1 / },
  { name: 'walk-slice', kind: 'walk', heading: /^### 1\.2 / },
  { name: 'walk-round-1', kind: 'walk', heading: /^### 1\.3 / },
  { name: 'walk-round-3', kind: 'walk', heading: /^### 1\.4 / },
  { name: 'walk-round-4', kind: 'walk', heading: /^### 1\.5 / },
  { name: 'walk-round-2', kind: 'walk', heading: /^### 1\.6 / },
  { name: 'walk-round-5', kind: 'walk', heading: /^### 1\.7 / },
  { name: 'walk-round-6', kind: 'walk', heading: /^### 1\.8 / },
  { name: 'walk-audit', kind: 'walk', heading: /^### 1\.9 / },
  { name: 'journeys', kind: 'journeys', heading: /^### 1\.12 / },
  { name: 'summary', kind: 'summary', heading: /^### 2\.1 / },
  {
    name: 'criteria-confirmation',
    kind: 'criteria',
    heading: /^### 2\.1 /,
    feature: 'recipient-confirmation',
  },
  {
    name: 'criteria-run-build',
    kind: 'criteria',
    heading: /^### 2\.2 /,
    feature: 'delivery-run-build',
  },
  {
    name: 'criteria-dispatch',
    kind: 'criteria',
    heading: /^### 2\.3 /,
    feature: 'atomic-dispatch',
  },
  { name: 'criteria-pickup', kind: 'criteria', heading: /^### 2\.4 /, feature: 'pickup-manifest' },
];

export const begin = (name: string): string =>
  `<!-- ${name}:begin (written by scripts/slice-002-acceptance.ts) -->`;
export const end = (name: string): string => `<!-- ${name}:end -->`;

const occurrences = (text: string, word: string): number => text.split(word).length - 1;

/** Where a region's content is: between its two markers, each once and in order. Throws, naming the region, when a marker is missing, repeated or out of order. */
export function locate(text: string, name: string): { readonly from: number; readonly to: number } {
  const opening = begin(name);
  const closing = end(name);
  const opened = occurrences(text, opening);
  const closed = occurrences(text, closing);
  if (opened === 0 || closed === 0)
    throw new Error(
      `the record has no region "${name}" (its two markers are missing or incomplete)`,
    );
  if (opened > 1 || closed > 1)
    throw new Error(`the record has the region "${name}" more than once`);
  const from = text.indexOf(opening) + opening.length;
  const to = text.indexOf(closing);
  if (to < from) throw new Error(`the region "${name}" ends before it begins`);
  return { from, to };
}

// ------------------------------------------------------------------------------------------------- rendering

/** What the tables say of one criterion: where it runs, or that it is owed, carried or not cited. */
export function evidenceNote(inventory: Inventory002, id: string): string {
  const { model, standing, evidence } = inventory;
  const carried = model.carried[id];
  if (carried !== undefined) return `carried to ${carried.to}`;
  const state = standing[id];
  if (state === undefined) return 'UNKNOWN';
  if (state === 'owed') return 'owed';
  const own = evidence[id];
  const parts = [
    own === undefined ? 'NOT CITED' : own.kinds.map((kind) => KIND_LABEL[kind]).join(', '),
  ];
  if (own?.conditionalOnly === true) parts.push('conditional');
  if (id in model.partlyOwed) parts.push('partly owed');
  if (id in model.fixtureOnly) parts.push('fixture verified');
  return parts.join('; ');
}

const renderLinks = (inventory: Inventory002, links: readonly string[]): string =>
  links.length === 0
    ? '—'
    : links.map((id) => `\`${id}\` (${evidenceNote(inventory, id)})`).join('; ');

function firstTable(content: string, where: string): Table {
  const table = tablesOf(content)[0];
  if (table === undefined) throw new Error(`the region "${where}" holds no table to remake`);
  return table;
}

function renderWalk(facts: Facts, name: string, content: string): string {
  const table = firstTable(content, name);
  const criteria = table.header.findIndex((cell) => cell.startsWith('Criteria'));
  if (criteria < 1 || criteria !== table.header.length - 2) {
    throw new Error(
      `the region "${name}" must end with a Criteria column and the Result column: its other columns are the legacy ones, so run --fold first`,
    );
  }
  const seen = new Set<string>();
  const rows = table.rows.map((cells) => {
    const label = LABEL.exec(cells[0] ?? '')?.[0];
    if (label === undefined)
      throw new Error(
        `the region "${name}" has a row that is no row of the walk: ${(cells[0] ?? '').slice(0, 40)}`,
      );
    if (seen.has(label)) throw new Error(`the region "${name}" has the row ${label} twice`);
    seen.add(label);
    const cell = cells[criteria] ?? '';
    const words = wordsOutsideLinks(cell);
    if (words !== '') {
      throw new Error(
        `${label} of "${name}": the criteria cell is made and holds words that would be erased (${words.slice(0, 60)}): put them in the notes after the region`,
      );
    }
    return {
      label,
      cells: [
        ...cells.slice(0, criteria),
        renderLinks(facts.inventory, linksOfCell(cell)),
        cells[criteria + 1] ?? '',
      ],
    };
  });
  rows.sort((a, b) => compareLabels(a.label, b.label));
  return renderTable(
    table.header,
    rows.map((row) => row.cells),
  );
}

function renderJourneys(facts: Facts, name: string, content: string): string {
  const table = firstTable(content, name);
  const written = table.header.findIndex((cell) => cell === 'Written');
  if (table.header[0] !== 'Journey' || written < 0) {
    throw new Error(
      `the region "${name}" must be the table of the journeys, with a Journey and a Written column`,
    );
  }
  const registered = new Set(facts.registry);
  const rows = table.rows.map((cells) => {
    const ids = (cells[0] ?? '').split(/[\s,]+/).filter((id) => /^E\d+\.\d+[a-z]?$/.test(id));
    const count = ids.filter((id) => registered.has(id)).length;
    const state =
      ids.length === 0
        ? 'no'
        : count === ids.length
          ? 'yes (registered)'
          : count === 0
            ? 'no (not in the list)'
            : 'partly (not all in the list)';
    return cells.map((cell, index) => (index === written ? state : cell));
  });
  return renderTable(table.header, rows);
}

const CRITERIA_HEADER = [
  'AC',
  'Feature',
  'Criterion',
  'Standing',
  'In the walk',
  'Evidence that runs (files)',
  'Fixture only',
  'Listed apart',
  'Hosted CI',
];

function standingText(inventory: Inventory002, id: string): string {
  const { model, standing } = inventory;
  const carried = model.carried[id];
  if (carried !== undefined) return `carried to ${carried.to}`;
  const owedClauses = (model.partlyOwed[id] ?? [])
    .map((one) => `${one.clause} (${one.to.join(', ')})`)
    .join('; ');
  switch (standing[id]) {
    case 'cited':
      return 'cited';
    case 'cited-partly-owed':
      return `cited; partly owed: ${owedClauses}`;
    case 'owed':
      return `**owed**: ${model.owed[id] ?? ''}`;
    default:
      // A criterion with a clause owed elsewhere that nothing names still says what is owed: the demonstrated half is the one that is not cited.
      return owedClauses === '' ? '**NOT CITED**' : `**NOT CITED**; partly owed: ${owedClauses}`;
  }
}

function renderCriteria(
  facts: Facts,
  feature: string,
  content: string,
  walk: readonly WalkRow[],
): string {
  const { inventory } = facts;
  const existing = tablesOf(content)[0];
  const ciColumn = existing?.header.indexOf('Hosted CI') ?? -1;
  const ci = new Map<string, string>();
  for (const cells of existing?.rows ?? []) {
    const written = (cells[ciColumn] ?? '').trim();
    if (written !== '' && ciColumn >= 0) ci.set((cells[0] ?? '').replaceAll('`', ''), written);
  }
  const mine = [
    ...inventory.definitions
      .filter(
        (definition) =>
          definition.feature === feature && inventory.model.featureFiles.includes(definition.file),
      )
      .map((definition) => ({ id: definition.id, title: definition.title })),
    ...Object.entries(inventory.model.carried)
      .filter(([, carried]) => carried.feature.endsWith(`/${feature}.md`))
      .map(([id, carried]) => ({ id, title: carried.title })),
  ];
  const unique = [...new Map(mine.map((one) => [one.id, one])).values()].toSorted(
    (a, b) => numberOf(a.id) - numberOf(b.id),
  );
  const rows = unique.map(({ id, title }) => {
    const evidence = inventory.evidence[id];
    const apart = Map.groupBy(
      inventory.apart.filter((mention) => mention.criterion === id),
      (mention) => mention.apart ?? '',
    );
    const walked = walk
      .filter((row) => row.links.includes(id))
      .map((row) => row.label)
      .toSorted(compareLabels);
    return [
      `\`${id}\``,
      feature,
      escapeCell(title),
      standingText(inventory, id),
      walked.length === 0 ? '—' : walked.join(', '),
      evidence === undefined
        ? '—'
        : evidence.kinds
            .map(
              (kind: Kind) =>
                `${KIND_LABEL[kind]} ${String(evidence.filesByKind[kind]?.length ?? 0)}`,
            )
            .join(', '),
      escapeCell(inventory.model.fixtureOnly[id] ?? '—'),
      apart.size === 0
        ? '—'
        : [...apart].map(([reason, list]) => `${reason} ${String(list.length)}`).join(', '),
      ci.get(id) ?? 'not run',
    ];
  });
  return renderTable(CRITERIA_HEADER, rows);
}

/** What the walk names and what no row names, in the words of the summary. */
function outsideTheWalk(inventory: Inventory002, walk: readonly WalkRow[]): string[] {
  const named = new Set(walk.flatMap((row) => row.links));
  return inventory.criteria.filter((id) => !named.has(id));
}

export function renderSummary(facts: Facts, walk: readonly WalkRow[]): string {
  const { inventory } = facts;
  const count = (state: string): string[] =>
    inventory.criteria.filter((id) => inventory.standing[id] === state);
  const ids = (list: readonly string[]): string =>
    list.length === 0 ? 'none' : list.map((id) => `\`-${id.slice(-2)}\``).join(', ');
  const byFeature = [...Map.groupBy(inventory.definitions, (definition) => definition.feature)]
    .map(([feature, list]) => `${feature} ${String(new Set(list.map((one) => one.id)).size)}`)
    .join(', ');
  const kindCount = (kind: Kind): number =>
    inventory.criteria.filter((id) => inventory.evidence[id]?.kinds.includes(kind) === true).length;
  const kinds = (Object.keys(KIND_LABEL) as Kind[])
    .filter((kind) => kindCount(kind) > 0)
    .map((kind) => `${KIND_LABEL[kind]} ${String(kindCount(kind))}`)
    .join(', ');
  const partly = count('cited-partly-owed');
  const notCited = count('not-cited');
  const apart = Map.groupBy(inventory.apart, (mention) => mention.apart ?? '');
  const outside = outsideTheWalk(inventory, walk);
  return [
    `**${String(inventory.criteria.length + inventory.carried.length)} identifiers: ${String(inventory.criteria.length)} defined by the headings of the four features (${byFeature}) and ${String(inventory.carried.length)} carried (${inventory.carried.map((id) => `\`${id}\` to \`${inventory.model.carried[id]?.to ?? ''}\``).join(', ')}).** Of the ${String(inventory.criteria.length)}: **${String(count('cited').length + partly.length)} are cited by a test that runs**, ${String(partly.length)} of them with a clause owed to another slice (${ids(partly)}); **${String(count('owed').length)} are wholly owed**; **${String(notCited.length)} are cited by no test that counts** (${ids(notCited)}).`,
    '',
    `The criteria each kind of test cites (a criterion may be cited by several kinds; a registered journey is written and registered, and section 1.12 tells what ran): ${kinds === '' ? 'none' : kinds}. Fixture verified: ${ids(Object.keys(inventory.model.fixtureOnly))}. **Listed apart, counted for nothing** (${String(inventory.apart.length)} mentions): ${apart.size === 0 ? 'none' : [...apart].map(([reason, list]) => `${reason} ${String(list.length)}`).join(', ')}. **Hosted CI: not run** for any criterion until a person records a hosted run in the column *Hosted CI*.`,
    '',
    `The rows of the walk name every criterion but ${outside.length === 0 ? 'none' : `${ids(outside)}, which only the tests of the tables of section 2 prove`}. A citation is an inventory, not a proof.`,
  ].join('\n');
}

// -------------------------------------------------------------------------------------------- regeneration

/** The record with the regions named made afresh. */
function regenerateRegions(facts: Facts, text: string, specs: readonly RegionSpec[]): string {
  let result = text;
  for (const spec of specs) {
    const { from, to } = locate(result, spec.name);
    const content = result.slice(from, to);
    const walk = walkRowsOf(
      REGION_SPECS.filter((one) => one.kind === 'walk')
        .flatMap((one) => {
          try {
            const place = locate(result, one.name);
            return [result.slice(place.from, place.to)];
          } catch {
            return [];
          }
        })
        .join('\n\n'),
    );
    let made: string;
    switch (spec.kind) {
      case 'walk':
        made = renderWalk(facts, spec.name, content);
        break;
      case 'journeys':
        made = renderJourneys(facts, spec.name, content);
        break;
      case 'criteria':
        made = renderCriteria(facts, spec.feature ?? '', content, walk);
        break;
      case 'summary':
        made = renderSummary(facts, walk);
        break;
    }
    result = `${result.slice(0, from)}\n\n${made}\n\n${result.slice(to)}`;
  }
  return result;
}

/** The record with each marked region replaced by what the repository gives now, and what a person wrote in a region kept. */
export function regenerateFrom(facts: Facts, text: string): string {
  const named = REGION_SPECS.map((spec) => locate(text, spec.name));
  const ordered = named.toSorted((a, b) => a.from - b.from);
  ordered.forEach((one, index) => {
    const next = ordered[index + 1];
    if (next !== undefined && one.to > next.from)
      throw new Error('two regions of the record overlap');
  });
  return regenerateRegions(facts, text, REGION_SPECS);
}

export function regenerate(root: string, text: string): string {
  return regenerateFrom(readFacts(root), text);
}

// ------------------------------------------------------------------------------------------------- the fold

const plain = (text: string): string => text.replaceAll('**', '').trim();

/** The notes of a table kept by hand: one bullet for each row, from the cells that the made table does not hold. */
function notesOf(
  intro: string,
  header: readonly string[],
  rows: readonly (readonly string[])[],
  kept: readonly number[],
): string {
  const bullets = rows.map((cells) => {
    const fields = kept
      .map((index) =>
        (cells[index] ?? '') === '' ? '' : `*${header[index] ?? ''}:* ${cells[index] ?? ''}`,
      )
      .filter((field) => field !== '');
    return `- **${plain(cells[0] ?? '')}**${fields.length === 0 ? '' : ` — ${fields.join('; ')}`}`;
  });
  return `${intro}\n\n${bullets.join('\n')}`;
}

const WALK_NOTES =
  '**Kept by hand for each row above** (moved here once, by `node scripts/slice-002-acceptance.ts --fold`, from the criteria cell as first written and from the columns *Needs*, *Task* and *Walkable today*; the generator never writes below its end marker):';
const CRITERIA_NOTES =
  '**Kept by hand for each criterion above** (moved here once, by `node scripts/slice-002-acceptance.ts --fold`, from the columns of the table as first written; the generator never writes below its end marker):';

/**
 * The record, as it was kept by hand, with each of its tables made a marked region and what the made table does not hold moved into a list of notes after it: the one step from the hand-kept record to the generated
 * one. It writes nothing that a person wrote anew and loses no cell (a test holds every cell to the output). A region that is already marked is left as it is, so folding twice is folding once.
 */
export function foldRecord(facts: Facts, text: string): string {
  let result = text;
  const folded: RegionSpec[] = [];
  for (const spec of REGION_SPECS) {
    if (result.includes(begin(spec.name))) continue;
    const lines = result.split('\n');
    const heading = lines.findIndex((line) => spec.heading.test(line));
    if (heading < 0) throw new Error(`the record has no heading for the region "${spec.name}"`);
    const markers = (body: string): string => `${begin(spec.name)}\n\n${body}\n\n${end(spec.name)}`;
    if (spec.kind === 'summary') {
      lines.splice(heading, 0, `${markers('(made)')}\n`);
      result = lines.join('\n');
      folded.push(spec);
      continue;
    }
    const next = lines.findIndex((line, index) => index > heading && /^#{1,6} /.test(line));
    const section = lines.slice(heading, next < 0 ? lines.length : next).join('\n');
    const table = tablesOf(section)[0];
    if (table === undefined)
      throw new Error(`the section of the region "${spec.name}" holds no table`);
    const first = heading + table.first;
    const last = heading + table.last;
    let body: string;
    let notes = '';
    if (spec.kind === 'walk') {
      const criteria = table.header.findIndex((cell) => cell.startsWith('Criteria'));
      const resultColumn = table.header.length - 1;
      if (criteria < 1) throw new Error(`the table of "${spec.name}" has no Criteria column`);
      const header = [
        ...table.header.slice(0, criteria),
        'Criteria, and where each runs',
        table.header[resultColumn] ?? 'Result',
      ];
      const rows = table.rows.map((cells) => [
        ...cells.slice(0, criteria),
        linksOfCell(cells[criteria] ?? '')
          .map((id) => `\`${id}\``)
          .join('; '),
        cells[resultColumn] ?? '',
      ]);
      body = renderTable(header, rows);
      const keep = [
        criteria,
        ...Array.from({ length: resultColumn - criteria - 1 }, (_, index) => criteria + 1 + index),
      ];
      const labelled = table.header.map((cell, index) =>
        index === criteria
          ? 'Criteria as first written (with the proof the plan commits to)'
          : cell,
      );
      notes = notesOf(WALK_NOTES, labelled, table.rows, keep);
    } else if (spec.kind === 'journeys') {
      body = renderTable(table.header, table.rows);
    } else {
      body = renderTable(CRITERIA_HEADER, []);
      notes = notesOf(
        CRITERIA_NOTES,
        table.header,
        table.rows,
        table.header.map((_cell, index) => index).slice(1),
      );
    }
    lines.splice(first, last - first + 1, `${markers(body)}${notes === '' ? '' : `\n\n${notes}`}`);
    result = lines.join('\n');
    folded.push(spec);
  }
  return regenerateRegions(facts, result, folded);
}

// ------------------------------------------------------------------------------------------- reconciliation

/** The section 4 of the record, the text of it ("What is not claimed, and what is owed"). */
function sectionFour(text: string): string {
  const start = text.search(/^## 4\. /m);
  if (start < 0) return '';
  const rest = text.slice(start + 1);
  const stop = rest.search(/^## /m);
  return stop < 0 ? rest : rest.slice(0, stop);
}

/**
 * What does not agree between the record and the repository, as sentences: a row of the walk that names a criterion no feature defines, a journey the harness lists and the record does not, a journey the record
 * lists and the harness does not, and a criterion that is carried or has a clause owed elsewhere that section 4 does not name.
 */
export function reconcile(facts: Facts, text: string): string[] {
  const { inventory } = facts;
  const known = new Set([...inventory.criteria, ...inventory.carried]);
  const findings: string[] = [];
  for (const row of walkRowsOf(text)) {
    for (const id of row.links) {
      if (!known.has(id))
        findings.push(`${row.label} names ${id}, which no feature defines and no list carries`);
    }
  }
  const journeyTable = tablesOf(text).find((table) => table.header[0] === 'Journey');
  const listed = new Set(
    (journeyTable?.rows ?? []).flatMap((cells) =>
      (cells[0] ?? '').split(/[\s,]+/).filter((id) => /^E\d+\.\d+[a-z]?$/.test(id)),
    ),
  );
  for (const id of facts.registry) {
    if (!listed.has(id))
      findings.push(
        `the journey ${id} is in the harness's list and in no row of the record's journeys`,
      );
  }
  for (const id of [...listed].toSorted(natural)) {
    if (!facts.registry.includes(id))
      findings.push(`the record lists the journey ${id} and the harness's list does not hold it`);
  }
  const named = new Set(
    citationsIn(sectionFour(text), SLICE_002_FAMILY).map((found) => found.criterion),
  );
  for (const id of [
    ...inventory.carried,
    ...Object.keys(inventory.model.partlyOwed),
    ...Object.keys(inventory.model.owed),
  ]) {
    if (!named.has(id))
      findings.push(`section 4 does not name ${id}, which is carried or owed in part elsewhere`);
  }
  return findings;
}

// -------------------------------------------------------------------------------------------------- command

function main(argv: readonly string[]): number {
  const root = join(import.meta.dirname, '..');
  const at = argv.indexOf('--record');
  const path = at >= 0 ? (argv[at + 1] ?? '') : join(root, RECORD);
  const label = at >= 0 ? path : RECORD;
  const current = readFileSync(path, 'utf8');
  const facts = readFacts(root);
  let next: string;
  try {
    next = regenerateFrom(facts, argv.includes('--fold') ? foldRecord(facts, current) : current);
  } catch (error) {
    console.error(`${label}: ${error instanceof Error ? error.message : String(error)}`);
    return 1;
  }
  if (argv.includes('--write')) {
    writeFileSync(path, next);
    console.log(`${label} rewritten`);
    return 0;
  }
  if (next !== current) {
    console.error(
      `${label} is not what the repository gives: run with --write (and --fold, the first time)`,
    );
    return 1;
  }
  console.log(`${label} is as the repository gives it`);
  return 0;
}

if (import.meta.main) process.exitCode = main(process.argv.slice(2));
