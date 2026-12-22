/**
 * The citation inventory of SLICE-002, recipient confirmation and dispatch (E9): the criteria `AC-SLICE-002-01` to `-74`, the headings of the four features the slice builds
 * (`features/dispatch/recipient-confirmation.md`, `delivery-run-build.md`, `atomic-dispatch.md` and `features/pickup/pickup-manifest.md`), and what in the repository proves each. It is the inventory
 * of `slice-001-citations.ts` (S1.52) taken to a slice by its identifiers, as `slice-008-citations.ts` and `slice-009-citations.ts` take it, and it keeps that file's rules for what a citation is and how its test
 * runs (`citationsIn`, `citationsOfFile`, `registeredJourneyModules`). **A citation is an inventory and not a proof**, and a registered journey is not a journey that ran: the acceptance record's section 1.12
 * tells what ran. This file adds what a slice of this size needs and the others do not.
 *
 * **The count is read, never frozen.** The definitions are the headings of the features, read with the file and the line of each (and from every Markdown file of the repository, so that a definition outside
 * the four features, a duplicate and a heading that is not in the form of the others are found); the figures a feature is expected to hold are the ones `delivery/slices/SLICE-002.md` section 1 states. Today
 * that is 73 definitions (33, 19, 19 and 2) and one identifier, `AC-SLICE-002-68`, that is **carried** to `SLICE-003` and written in no heading: 74 identifiers, and the numbering has no other gap. A carried
 * identifier that acquires a heading is a change of ownership (`CARRIED_DEFINED`): the inventory stops and says so, and nothing overwrites the record.
 *
 * **Three standings, kept apart.** A criterion the slice cannot demonstrate at all is **wholly owed** (`OWED_ELSEWHERE_002`: none of the 73 today, and the carried one) and a running test that names it fails the
 * inventory (`OWED_BUT_CITED`). A criterion with a clause owed to another slice is **partly owed** (`PARTLY_OWED`, from the acceptance record's section 4, with the owner of each clause): what is demonstrated of it must be
 * cited by a test that runs, and the owed clause is named, never counted. Every other criterion is **cited** by a test that runs, or it fails (`UNCITED`). The old split of the record into 36 built and 37 partly
 * built is no part of this.
 *
 * **What counts, and what is listed apart.** A mention counts when a test that runs (a test file, or a journey module that a spec registers) names the criterion in a title or in the comment of the test or the file.
 * It is **listed apart and counts for nothing** when it is in a file declared metadata (`METADATA_ONLY`: `delivery-blocked-rows.ts` names the criteria a blocked walk WOULD prove, `-68` among them), in a
 * test that is commented out, in a string that is not a title (data), in a journey module no spec registers, or in a test that is skipped. A criterion whose every mention is listed apart fails
 * (`ONLY_APART`), and a criterion whose evidence runs only where a condition holds fails too (`CONDITIONAL_ONLY`). The kind of each citation is `kindOf`'s (`slice-001-acceptance.ts`), unchanged.
 */

import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { basename, join, relative, sep } from 'node:path';

import ts from 'typescript';

import { KIND_ORDER, kindOf, type Kind } from './slice-001-acceptance.ts';
import {
  alternation,
  citationsIn,
  citationsOfFile,
  registeredJourneyModules,
  testFilesOf,
  type CriterionFamily,
  type SliceDefinition,
  type Standing,
} from './slice-001-citations.ts';

export const SLICE_002_FAMILY: CriterionFamily = { prefixes: ['AC-SLICE-002-'] };
const PREFIX = 'AC-SLICE-002-';

export const idOf = (number: number): string => `${PREFIX}${String(number).padStart(2, '0')}`;
export const numberOf = (id: string): number => Number(id.slice(PREFIX.length));

/** What a kind of test is called in the tables: `kindOf`'s kinds, with the words the acceptance record uses. A registered journey is written and registered; whether it ran is told by section 1.12. */
export const KIND_LABEL: Readonly<Record<Kind, string>> = {
  unit: 'unit',
  database: 'database',
  screen: 'component',
  browser: 'stand-in browser',
  journey: 'journey (registered)',
  root: 'root',
};

/** A criterion that is carried to another slice: named, written in no heading of this slice, never counted. */
export interface CarriedCriterion {
  readonly to: string;
  readonly title: string;
  /** The feature that says it is carried, and the words of that statement (held to the file by a test). */
  readonly feature: string;
  readonly statement: string;
}

/** A clause of a criterion that another slice owes, with where the record says so. */
export interface OwedClause {
  readonly clause: string;
  readonly to: readonly string[];
  readonly where: string;
}

export interface SliceModel {
  readonly family: CriterionFamily;
  /** The features the slice's criteria are defined in, and nowhere else. */
  readonly featureFiles: readonly string[];
  /** The slice document whose section 1 states how many criteria each feature has. */
  readonly sliceDocument: string;
  readonly carried: Readonly<Record<string, CarriedCriterion>>;
  /** Criteria defined here and wholly owed elsewhere: a running test that names one fails the inventory. */
  readonly owed: Readonly<Record<string, string>>;
  readonly partlyOwed: Readonly<Record<string, readonly OwedClause[]>>;
  /** Criteria whose evidence is on a state the test arranges, with the words of the record that say so. */
  readonly fixtureOnly: Readonly<Record<string, string>>;
  /** Files that name criteria as metadata: listed, traceable, never counted. */
  readonly metadataOnly: Readonly<Record<string, string>>;
}

export const OWED_ELSEWHERE_002: Readonly<Record<string, string>> = {};

export const SLICE_002_MODEL: SliceModel = {
  family: SLICE_002_FAMILY,
  featureFiles: [
    'features/dispatch/recipient-confirmation.md',
    'features/dispatch/delivery-run-build.md',
    'features/dispatch/atomic-dispatch.md',
    'features/pickup/pickup-manifest.md',
  ],
  sliceDocument: 'delivery/slices/SLICE-002.md',
  carried: {
    'AC-SLICE-002-68': {
      to: 'SLICE-003',
      title: 'additions to a run that has departed',
      feature: 'features/dispatch/atomic-dispatch.md',
      statement: 'is **carried to `SLICE-003`** and is not written here',
    },
  },
  owed: OWED_ELSEWHERE_002,
  // The acceptance record's section 4, "Criteria the slice cannot demonstrate, and where each is owed". A clause the record's section 2 mentions as another slice's and section 4 does not name is a finding of the
  // diff report, never added here on this file's own authority.
  partlyOwed: {
    'AC-SLICE-002-07': [
      {
        clause: 'the run approved as one with an outbound stop',
        to: ['SLICE-005', 'SLICE-004', 'SLICE-007'],
        where: 'section 4: the outbound halves of -07 and -17',
      },
    ],
    'AC-SLICE-002-10': [
      {
        clause: 'the arrival half (stop three before stop one)',
        to: ['SLICE-003'],
        where: 'section 4: the arrival half of -10',
      },
    ],
    'AC-SLICE-002-17': [
      {
        clause: 'the paid half (a paid outbound charge clears the gate)',
        to: ['SLICE-005', 'SLICE-007'],
        where: 'section 4: the outbound halves of -07 and -17',
      },
    ],
    'AC-SLICE-002-18': [
      {
        clause:
          'the rider’s own notice, its failure surface (DELIVERY_CHANNEL_FAILED) and the operator’s retry of a dead-lettered notice',
        to: ['SLICE-013', 'SLICE-016'],
        where: 'section 4: the rider’s notice and the operator’s retry of a notice',
      },
    ],
    'AC-SLICE-002-20': [
      {
        clause: 'the automatic detection of a breakdown',
        to: ['SLICE-011'],
        where: 'section 4: -20’s automatic half',
      },
    ],
    'AC-SLICE-002-32': [
      {
        clause: 'the NEXT_STOP call and the skip with the parcel aboard',
        to: ['SLICE-003'],
        where: 'section 4: the NEXT_STOP call (-32, AC-SLICE-003-24)',
      },
    ],
    'AC-SLICE-002-65': [
      {
        clause: 'the expectation’s exits for a parcel not paid in cash',
        to: ['SLICE-003', 'SLICE-004'],
        where: 'section 4: the expectation’s exits (-65)',
      },
    ],
    'AC-SLICE-002-71': [
      {
        clause: 'the door’s handling of a replacement number after the receipt',
        to: ['SLICE-003'],
        where: 'section 4: the door’s handling of a replacement number (-71)',
      },
    ],
  },
  fixtureOnly: {
    'AC-SLICE-002-01': 'a vendor-paid order cannot be cleared by the platform until SLICE-007',
    'AC-SLICE-002-07': 'fixture verified at the eligibility level only',
    'AC-SLICE-002-17': 'the order is turned outbound by the fixture',
  },
  metadataOnly: {
    'e2e/harness/journeys/delivery-blocked-rows.ts':
      'E6.6 declares the rows the walk cannot walk, each with the criteria it WOULD prove (-68 among them); the journey skips every step and the whole test, so nothing is claimed',
    'e2e/harness/journeys/delivery-blocked-rows.test.ts':
      'the unit test of that declaration: it names identifiers as the fixtures of its checks of the documents, and proves no criterion',
  },
};

/** The slice as the other slices' scripts name it: its identifiers and what it owes whole. */
export const SLICE_002: SliceDefinition = { family: SLICE_002_FAMILY, owed: OWED_ELSEWHERE_002 };

export type ProblemCode =
  | 'UNCITED'
  | 'ONLY_APART'
  | 'CONDITIONAL_ONLY'
  | 'UNKNOWN'
  | 'OWED_BUT_CITED'
  | 'OWED_UNKNOWN'
  | 'DUPLICATE_DEFINITION'
  | 'DEFINED_OUTSIDE'
  | 'MALFORMED_DEFINITION'
  | 'NUMBERING_GAP'
  | 'CARRIED_DEFINED'
  | 'COUNT_MISMATCH'
  | 'METADATA_STALE'
  | 'JOURNEY_NOT_REGISTERED';

export interface Problem {
  readonly code: ProblemCode;
  readonly subject: string;
  readonly message: string;
}

export interface Definition {
  readonly id: string;
  readonly file: string;
  readonly line: number;
  readonly feature: string;
  readonly title: string;
}

const SKIPPED_FOLDERS = new Set([
  'node_modules',
  'dist',
  'build',
  'out',
  'coverage',
  'tmp',
  'temp',
  'test-results',
  'playwright-report',
  '.git',
  '.turbo',
]);

const posix = (path: string): string => path.split(sep).join('/');

/** Every Markdown file of the repository (its own folders, never a dependency, an output or the machine-local `tmp/`), relative to the root. */
function markdownFilesOf(root: string): string[] {
  const found: string[] = [];
  const walk = (directory: string): void => {
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      if (entry.name.startsWith('.') || SKIPPED_FOLDERS.has(entry.name)) continue;
      const path = join(directory, entry.name);
      if (entry.isDirectory()) walk(path);
      else if (entry.name.endsWith('.md')) found.push(posix(relative(root, path)));
    }
  };
  walk(root);
  return found.toSorted();
}

/** The definitions of a slice, from every Markdown file, with the file and the line of each; and the headings that begin with an identifier and are not written as the others are. */
export function readDefinitions(
  root: string,
  model: SliceModel = SLICE_002_MODEL,
): {
  readonly definitions: Definition[];
  readonly malformed: { file: string; line: number; text: string }[];
} {
  const prefixes = alternation(model.family);
  const canonical = new RegExp(`^### \`((?:${prefixes})\\d{2,3})\` — (.+)$`);
  const looksLike = new RegExp(`^#{1,6}\\s+\`?(?:${prefixes})\\d`);
  const definitions: Definition[] = [];
  const malformed: { file: string; line: number; text: string }[] = [];
  for (const file of markdownFilesOf(root)) {
    const lines = readFileSync(join(root, file), 'utf8').split('\n');
    lines.forEach((text, index) => {
      const match = canonical.exec(text);
      if (match !== null) {
        definitions.push({
          id: match[1] ?? '',
          file,
          line: index + 1,
          feature: basename(file, '.md'),
          title: (match[2] ?? '').trim(),
        });
      } else if (looksLike.test(text)) malformed.push({ file, line: index + 1, text });
    });
  }
  return {
    definitions: definitions.toSorted(
      (a, b) => numberOf(a.id) - numberOf(b.id) || a.file.localeCompare(b.file),
    ),
    malformed,
  };
}

/** What a slice document's section 1 states: the criteria of each feature (by the feature's file name) and the total. */
export function sliceDocumentCounts(text: string): {
  readonly perFeature: Map<string, number>;
  readonly total: number | undefined;
} {
  const perFeature = new Map<string, number>();
  for (const match of text.matchAll(/\[([\w-]+)\]\([^)]*features\/[^)]*\)\s*\|\s*(\d+)\b/g)) {
    perFeature.set(match[1] ?? '', Number(match[2]));
  }
  const total = /\*\*Total\*\*\s*\|\s*\*\*(\d+)\*\*/.exec(text)?.[1];
  return { perFeature, total: total === undefined ? undefined : Number(total) };
}

/** The problems of the definitions: duplicates, a definition outside the features, a heading not written as the others, a gap in the numbering, a carried identifier that has a heading, and figures that disagree with the slice document. */
export function definitionProblems(
  found: ReturnType<typeof readDefinitions>,
  model: SliceModel,
  sliceDocument: string | undefined,
): Problem[] {
  const problems: Problem[] = [];
  const { definitions, malformed } = found;
  const byId = Map.groupBy(definitions, (definition) => definition.id);
  for (const [id, sites] of byId) {
    if (sites.length > 1) {
      problems.push({
        code: 'DUPLICATE_DEFINITION',
        subject: id,
        message: `${id} is defined ${String(sites.length)} times: ${sites.map((site) => `${site.file}:${String(site.line)}`).join(', ')}`,
      });
    }
  }
  for (const definition of definitions) {
    if (!model.featureFiles.includes(definition.file)) {
      problems.push({
        code: 'DEFINED_OUTSIDE',
        subject: definition.id,
        message: `${definition.id} is defined at ${definition.file}:${String(definition.line)}, which is none of the features the slice is built from`,
      });
    }
    if (definition.id in model.carried) {
      problems.push({
        code: 'CARRIED_DEFINED',
        subject: definition.id,
        message: `${definition.id} is carried to ${model.carried[definition.id]?.to ?? ''} and is now defined at ${definition.file}:${String(definition.line)}: a change of ownership. Do not overwrite the record: decide it, then change the carried list`,
      });
    }
  }
  for (const site of malformed) {
    problems.push({
      code: 'MALFORMED_DEFINITION',
      subject: `${site.file}:${String(site.line)}`,
      message: `${site.file}:${String(site.line)} is a heading that begins with an identifier of the slice and is not written as "### \`AC-SLICE-002-nn\` — Title": ${site.text.slice(0, 80)}`,
    });
  }
  const defined = new Set(definitions.map((definition) => definition.id));
  const top = Math.max(0, ...[...defined, ...Object.keys(model.carried)].map(numberOf));
  for (let number = 1; number <= top; number += 1) {
    const id = idOf(number);
    if (!defined.has(id) && !(id in model.carried)) {
      problems.push({
        code: 'NUMBERING_GAP',
        subject: id,
        message: `${id} is neither defined nor carried: the numbering has a gap (an identifier is never reused or dropped)`,
      });
    }
  }
  for (const id of [
    ...Object.keys(model.owed),
    ...Object.keys(model.partlyOwed),
    ...Object.keys(model.fixtureOnly),
  ]) {
    if (!defined.has(id)) {
      problems.push({
        code: 'OWED_UNKNOWN',
        subject: id,
        message: `${id} is named by the owed, partly owed or fixture lists and no feature of the slice defines it`,
      });
    }
  }
  if (sliceDocument === undefined) {
    problems.push({
      code: 'COUNT_MISMATCH',
      subject: model.sliceDocument,
      message: `${model.sliceDocument} is not there: the figures of the features cannot be reconciled`,
    });
  } else {
    const stated = sliceDocumentCounts(sliceDocument);
    const perFile = Map.groupBy(
      definitions.filter((definition) => model.featureFiles.includes(definition.file)),
      (definition) => definition.feature,
    );
    for (const file of model.featureFiles) {
      const feature = basename(file, '.md');
      const expected = stated.perFeature.get(feature);
      const actual = new Set((perFile.get(feature) ?? []).map((definition) => definition.id)).size;
      if (expected !== actual) {
        problems.push({
          code: 'COUNT_MISMATCH',
          subject: feature,
          message: `${model.sliceDocument} states ${expected === undefined ? 'no figure' : String(expected)} for ${feature} and its headings define ${String(actual)}`,
        });
      }
    }
    if (stated.total !== defined.size) {
      problems.push({
        code: 'COUNT_MISMATCH',
        subject: 'total',
        message: `${model.sliceDocument} states a total of ${stated.total === undefined ? 'none' : String(stated.total)} and the headings define ${String(defined.size)}`,
      });
    }
  }
  return problems;
}

export type Context = 'title' | 'comment' | 'data' | 'other';
export type ApartReason =
  | 'metadata'
  | 'commented-out test'
  | 'data'
  | 'unregistered journey'
  | 'skipped'
  | 'narrative exclusion';

/** One naming of a criterion in a test file or a journey module, with how its test runs and whether it counts. */
export interface Mention {
  readonly criterion: string;
  readonly file: string;
  readonly line: number;
  readonly context: Context;
  readonly standing: Standing;
  readonly condition?: string;
  readonly kind: Kind;
  /** Set when the mention is listed apart and counts for nothing. */
  readonly apart?: ApartReason;
}

const JOURNEY_FOLDER = 'e2e/harness/journeys/';
const TEST_FILE = /\.(?:test|spec)\.[cm]?[jt]sx?$/;
const isJourneyModule = (file: string): boolean =>
  file.startsWith(JOURNEY_FOLDER) && !TEST_FILE.test(file);
/** This inventory's own tests (and the generator's) hold identifiers as fixtures of their checks. */
const OWN_TESTS = /^scripts\/slice-002-[a-z]+\.test\.ts$/;

interface Range {
  readonly pos: number;
  readonly end: number;
}

const parse = (file: string, text: string): ts.SourceFile =>
  ts.createSourceFile(
    file,
    text,
    ts.ScriptTarget.Latest,
    true,
    /\.[jt]sx$/.test(file) ? ts.ScriptKind.TSX : ts.ScriptKind.TS,
  );

/** A node's parent, which the compiler's types call always present and a source file does not have. */
const parentOf = (node: ts.Node): ts.Node | undefined => node.parent;

const isJsDoc = (node: ts.Node): boolean =>
  node.kind >= ts.SyntaxKind.FirstJSDocNode && node.kind <= ts.SyntaxKind.LastJSDocNode;

/** Every comment of a file, each line comment of a block joined with the next one, so that a commented-out test can be read as one. */
function commentBlocks(source: ts.SourceFile): Range[] {
  const found = new Map<number, Range>();
  const visit = (node: ts.Node): void => {
    if (isJsDoc(node)) return;
    const children = node.getChildren(source);
    if (children.length === 0) {
      for (const range of ts.getLeadingCommentRanges(source.text, node.pos) ?? []) {
        found.set(range.pos, { pos: range.pos, end: range.end });
      }
      return;
    }
    for (const child of children) visit(child);
  };
  visit(source);
  const blocks: { pos: number; end: number }[] = [];
  for (const range of [...found.values()].toSorted((a, b) => a.pos - b.pos)) {
    const last = blocks.at(-1);
    const between = last === undefined ? '' : source.text.slice(last.end, range.pos);
    const bothLine =
      last !== undefined &&
      source.text.startsWith('//', last.pos) &&
      source.text.startsWith('//', range.pos);
    if (last !== undefined && bothLine && /^[ \t]*\r?\n[ \t]*$/.test(between)) last.end = range.end;
    else blocks.push({ pos: range.pos, end: range.end });
  }
  return blocks;
}

/** A line of a comment that is a test call: `it(`, `test.skip(`, `describe.each(t)(`, `xit(`. */
const COMMENTED_TEST = /^(?:x?it|x?test|x?describe|suite)(?:\.\w+(?:\([^)]*\))?)*\s*\(/;
function holdsCommentedTest(comment: string): boolean {
  return comment.split('\n').some((line) => {
    const bare = line.replace(/^\s*(?:\/\/+|\/\*+|\*+\/?)?\s*/, '');
    return COMMENTED_TEST.test(bare);
  });
}

const TEST_CALLEES = new Set(['it', 'test', 'describe', 'suite']);

function calleeRoot(expression: ts.Expression): string {
  let node: ts.Expression = expression;
  for (;;) {
    if (ts.isIdentifier(node)) return node.text;
    if (ts.isPropertyAccessExpression(node) || ts.isCallExpression(node)) node = node.expression;
    else return '';
  }
}

const STRING_LIKE = new Set<ts.SyntaxKind>([
  ts.SyntaxKind.StringLiteral,
  ts.SyntaxKind.NoSubstitutionTemplateLiteral,
  ts.SyntaxKind.TemplateHead,
  ts.SyntaxKind.TemplateMiddle,
  ts.SyntaxKind.TemplateTail,
  ts.SyntaxKind.RegularExpressionLiteral,
  ts.SyntaxKind.JsxText,
]);

/** The syntactic place of an offset that no comment holds: the title of a test, or a string that is data. */
function contextOfToken(source: ts.SourceFile, at: number): Context {
  let node: ts.Node = source;
  for (;;) {
    const child = node
      .getChildren(source)
      .find((one) => !isJsDoc(one) && one.getStart(source) <= at && at < one.getEnd());
    if (child === undefined) break;
    node = child;
  }
  if (!STRING_LIKE.has(node.kind)) return 'other';
  let argument: ts.Node = node;
  for (
    let parent = parentOf(argument);
    parent !== undefined &&
    (ts.isTemplateSpan(parent) ||
      ts.isTemplateExpression(parent) ||
      ts.isParenthesizedExpression(parent) ||
      (ts.isBinaryExpression(parent) && parent.operatorToken.kind === ts.SyntaxKind.PlusToken));
    parent = parentOf(argument)
  ) {
    argument = parent;
  }
  const call = parentOf(argument);
  return call !== undefined &&
    ts.isCallExpression(call) &&
    call.arguments[0] === argument &&
    TEST_CALLEES.has(calleeRoot(call.expression))
    ? 'title'
    : 'data';
}

const lineOf = (text: string, at: number): number => text.slice(0, at).split('\n').length;

/**
 * **A narrative exclusion is not a citation** (Batch 13, F6 of the second audit). A comment that says what a journey or a test does NOT walk, and names a criterion to say that another slice owes it, is the
 * opposite of evidence for that criterion: `AC-SLICE-002-18` was counted by two journeys whose "What it does not walk" paragraphs say that the notice and push of the Rider app (SLICE-016) are owed. A mention is
 * such an exclusion when its paragraph opens with "What it does not walk" (or cover, or prove), or when the clause it is in (up to the end of its sentence) says the criterion is owed, is not walked or is not
 * proved. Nothing here reads a title: a test that is named for a criterion is a positive citation, whatever its comment says.
 */
const EXCLUDING_HEAD = /^\W*what it does not\b/i;
const EXCLUDING_CLAUSE =
  /\b(?:is|are) owed\b|\bowed (?:there|to|elsewhere|by)\b|\b(?:is|are) not (?:walked|proved|built|covered)\b|\bdoes not (?:walk|prove|cover)\b|\bnone exists\b/i;
function isNarrativeExclusion(
  text: string,
  block: { pos: number; end: number },
  at: number,
): boolean {
  const comment = text.slice(block.pos, block.end);
  const lines = comment.split('\n');
  const bare = (line: string): string => line.replace(/^\s*(?:\/\/+|\/\*+|\*+\/?)?\s*/, '').trim();
  let offset = block.pos;
  let at_line = 0;
  for (const [index, line] of lines.entries()) {
    if (at < offset + line.length + 1) {
      at_line = index;
      break;
    }
    offset += line.length + 1;
  }
  let first = at_line;
  while (first > 0 && bare(lines[first - 1] ?? '') !== '') first -= 1;
  const paragraph = lines
    .slice(first)
    .map(bare)
    .join(' ')
    .split(/\s{2,}|\s(?=\S)/)
    .join(' ');
  // The paragraph of the mention begins where the blank line before it ends, and its first words are what it is about.
  const opening = paragraph.replace(/^\W+/, '');
  if (EXCLUDING_HEAD.test(opening)) return true;
  // The clause of the mention: from it to the end of its sentence.
  const clause = text.slice(at, block.end).split(/[.;](?:\s|$)/)[0] ?? '';
  return EXCLUDING_CLAUSE.test(clause.slice(0, 240));
}

/** The mentions of the slice's criteria in one file, each with its place, how its test runs and whether it counts. */
export function mentionsOfFile(
  file: string,
  text: string,
  options: { readonly journeyRuns: boolean },
  model: SliceModel = SLICE_002_MODEL,
): Mention[] {
  const found = citationsIn(text, model.family);
  if (found.length === 0) return [];
  const journey = isJourneyModule(file);
  const cited = citationsOfFile(
    file,
    text,
    journey ? { journeyRuns: options.journeyRuns } : {},
    model.family,
  );
  if (cited.length !== found.length) {
    throw new Error(
      `${file}: the citations and their standings disagree (${String(found.length)} and ${String(cited.length)})`,
    );
  }
  const source = parse(file, text);
  const blocks = commentBlocks(source);
  return found.map(({ criterion, at }, index) => {
    const standing = cited[index];
    if (standing === undefined) throw new Error(`${file}: no standing for ${criterion}`);
    const block = blocks.find((range) => range.pos <= at && at < range.end);
    const context: Context = block !== undefined ? 'comment' : contextOfToken(source, at);
    let apart: ApartReason | undefined;
    if (file in model.metadataOnly) apart = 'metadata';
    else if (block !== undefined && holdsCommentedTest(text.slice(block.pos, block.end)))
      apart = 'commented-out test';
    else if (context === 'data') apart = 'data';
    else if (journey && !options.journeyRuns) apart = 'unregistered journey';
    else if (standing.standing === 'SKIPPED') apart = 'skipped';
    else if (block !== undefined && isNarrativeExclusion(text, block, at))
      apart = 'narrative exclusion';
    return {
      criterion,
      file,
      line: lineOf(text, at),
      context,
      standing: standing.standing,
      ...(standing.condition === undefined ? {} : { condition: standing.condition }),
      kind: kindOf(file),
      ...(apart === undefined ? {} : { apart }),
    };
  });
}

/** What counts for one criterion: the files by kind (each file has one kind), and whether every counted mention runs only where a condition holds. */
export interface Evidence {
  readonly kinds: readonly Kind[];
  readonly filesByKind: Readonly<Partial<Record<Kind, readonly string[]>>>;
  readonly files: readonly string[];
  readonly conditionalOnly: boolean;
}

export type Standing002 = 'cited' | 'cited-partly-owed' | 'owed' | 'carried' | 'not-cited';

export interface Inventory002 {
  readonly model: SliceModel;
  readonly definitions: readonly Definition[];
  /** The distinct criteria the features define, in the order of their numbers. */
  readonly criteria: readonly string[];
  readonly carried: readonly string[];
  readonly mentions: readonly Mention[];
  readonly evidence: Readonly<Record<string, Evidence>>;
  readonly apart: readonly Mention[];
  readonly standing: Readonly<Record<string, Standing002>>;
  readonly problems: readonly Problem[];
}

function evidenceOf(mentions: readonly Mention[]): Record<string, Evidence> {
  const byCriterion = Map.groupBy(
    mentions.filter((mention) => mention.apart === undefined),
    (mention) => mention.criterion,
  );
  const result: Record<string, Evidence> = {};
  for (const criterion of [...byCriterion.keys()].toSorted()) {
    const list = byCriterion.get(criterion) ?? [];
    const files = [...new Set(list.map((mention) => mention.file))].toSorted();
    const filesByKind: Partial<Record<Kind, string[]>> = {};
    for (const file of files) (filesByKind[kindOf(file)] ??= []).push(file);
    result[criterion] = {
      kinds: KIND_ORDER.filter((kind) => filesByKind[kind] !== undefined),
      filesByKind,
      files,
      conditionalOnly: list.every((mention) => mention.standing === 'CONDITIONAL'),
    };
  }
  return result;
}

const PROBLEM_ORDER: readonly ProblemCode[] = [
  'DUPLICATE_DEFINITION',
  'DEFINED_OUTSIDE',
  'MALFORMED_DEFINITION',
  'NUMBERING_GAP',
  'CARRIED_DEFINED',
  'COUNT_MISMATCH',
  'OWED_UNKNOWN',
  'UNKNOWN',
  'OWED_BUT_CITED',
  'UNCITED',
  'ONLY_APART',
  'CONDITIONAL_ONLY',
  'JOURNEY_NOT_REGISTERED',
  'METADATA_STALE',
];

/** The inventory of a slice from its facts: the definitions found, the mentions read and the documents. Pure, so that a test can hand it any facts. */
export function buildInventory(
  facts: {
    readonly definitions: ReturnType<typeof readDefinitions>;
    readonly mentions: readonly Mention[];
    readonly unregisteredJourneys: readonly string[];
    readonly metadataMentions: Readonly<Record<string, number | undefined>>;
    readonly sliceDocument: string | undefined;
  },
  model: SliceModel = SLICE_002_MODEL,
): Inventory002 {
  const problems = definitionProblems(facts.definitions, model, facts.sliceDocument);
  const criteria = [...new Set(facts.definitions.definitions.map((definition) => definition.id))];
  const carried = Object.keys(model.carried).toSorted();
  const known = new Set([...criteria, ...carried]);
  const mentions = facts.mentions.toSorted(
    (a, b) =>
      numberOf(a.criterion) - numberOf(b.criterion) ||
      a.file.localeCompare(b.file) ||
      a.line - b.line,
  );
  const evidence = evidenceOf(mentions);
  const standing: Record<string, Standing002> = {};
  for (const id of [...criteria, ...carried].toSorted()) {
    if (id in model.carried) standing[id] = 'carried';
    else if (id in model.owed) standing[id] = 'owed';
    else if (evidence[id] === undefined) standing[id] = 'not-cited';
    else standing[id] = id in model.partlyOwed ? 'cited-partly-owed' : 'cited';
  }
  const unknown = new Set<string>();
  for (const mention of mentions) {
    const key = `${mention.criterion}\n${mention.file}`;
    if (!known.has(mention.criterion) && !unknown.has(key)) {
      unknown.add(key);
      problems.push({
        code: 'UNKNOWN',
        subject: mention.criterion,
        message: `${mention.file}:${String(mention.line)} names ${mention.criterion}, which no feature defines and no list carries`,
      });
    }
  }
  for (const id of [...criteria, ...carried]) {
    const mine = mentions.filter((mention) => mention.criterion === id);
    const counted = evidence[id];
    if (id in model.carried || id in model.owed) {
      if (counted !== undefined) {
        problems.push({
          code: 'OWED_BUT_CITED',
          subject: id,
          message: `${id} is owed elsewhere (${model.carried[id]?.to ?? model.owed[id] ?? ''}) and a test that counts names it (${counted.files.join(', ')}): the list is out of date or the test is wrong`,
        });
      }
      continue;
    }
    if (counted === undefined) {
      problems.push(
        mine.length === 0
          ? { code: 'UNCITED', subject: id, message: `${id} is cited by no test` }
          : {
              code: 'ONLY_APART',
              subject: id,
              message: `${id} is named only where it counts for nothing: ${[...new Set(mine.map((mention) => `${mention.file} (${mention.apart ?? 'counted'})`))].join(', ')}`,
            },
      );
    } else if (counted.conditionalOnly) {
      problems.push({
        code: 'CONDITIONAL_ONLY',
        subject: id,
        message: `${id} is cited only by tests that run where a condition holds (${counted.files.join(', ')})`,
      });
    }
  }
  for (const file of facts.unregisteredJourneys) {
    problems.push({
      code: 'JOURNEY_NOT_REGISTERED',
      subject: file,
      message: `${file} is a journey module that names criteria and no spec registers it: it runs nothing`,
    });
  }
  for (const file of Object.keys(model.metadataOnly)) {
    const count = facts.metadataMentions[file];
    if (count === undefined || count === 0) {
      problems.push({
        code: 'METADATA_STALE',
        subject: file,
        message: `${file} is listed as metadata and ${count === undefined ? 'is not there' : 'names no criterion'}: take it off the list`,
      });
    }
  }
  return {
    model,
    definitions: facts.definitions.definitions,
    criteria,
    carried,
    mentions,
    evidence,
    apart: mentions.filter((mention) => mention.apart !== undefined),
    standing,
    problems: problems.toSorted(
      (a, b) =>
        PROBLEM_ORDER.indexOf(a.code) - PROBLEM_ORDER.indexOf(b.code) ||
        a.subject.localeCompare(b.subject),
    ),
  };
}

/** The inventory of the repository at `root`: every test file and journey module, the journeys a spec registers, the definitions of every Markdown file. */
export function readInventory002(root: string, model: SliceModel = SLICE_002_MODEL): Inventory002 {
  const files = testFilesOf(root).filter((file) => !OWN_TESTS.test(file));
  const specs = files.filter((file) => file.startsWith('e2e/tests/'));
  const registered = registeredJourneyModules(root, specs);
  const mentions = files.flatMap((file) =>
    mentionsOfFile(
      file,
      readFileSync(join(root, file), 'utf8'),
      { journeyRuns: registered.has(file) },
      model,
    ),
  );
  const metadataMentions: Record<string, number | undefined> = {};
  for (const file of Object.keys(model.metadataOnly)) {
    metadataMentions[file] = existsSync(join(root, file))
      ? citationsIn(readFileSync(join(root, file), 'utf8'), model.family).length
      : undefined;
  }
  const documentPath = join(root, model.sliceDocument);
  return buildInventory(
    {
      definitions: readDefinitions(root, model),
      mentions,
      unregisteredJourneys: [
        ...new Set(
          mentions
            .filter((mention) => mention.apart === 'unregistered journey')
            .map((mention) => mention.file),
        ),
      ].toSorted(),
      metadataMentions,
      sliceDocument: existsSync(documentPath) ? readFileSync(documentPath, 'utf8') : undefined,
    },
    model,
  );
}

if (import.meta.main) {
  const inventory = readInventory002(join(import.meta.dirname, '..'));
  const count = (standing: Standing002): number =>
    Object.values(inventory.standing).filter((one) => one === standing).length;
  const perFeature = [...Map.groupBy(inventory.definitions, (definition) => definition.feature)]
    .map(([feature, list]) => `${feature} ${String(list.length)}`)
    .join(', ');
  console.log(
    `${String(inventory.criteria.length + inventory.carried.length)} identifiers: ${String(inventory.criteria.length)} defined (${perFeature}) and ${String(inventory.carried.length)} carried (${inventory.carried.map((id) => `${id} to ${inventory.model.carried[id]?.to ?? ''}`).join(', ')})`,
  );
  console.log(
    `${String(count('cited'))} cited, ${String(count('cited-partly-owed'))} cited with a clause owed elsewhere, ${String(count('owed'))} wholly owed, ${String(count('not-cited'))} not cited by a test that counts`,
  );
  for (const [id, clauses] of Object.entries(inventory.model.partlyOwed)) {
    for (const clause of clauses)
      console.log(`${id}: ${clause.clause} is owed to ${clause.to.join(', ')}`);
  }
  const apartBy = Map.groupBy(
    inventory.apart,
    (mention) => `${mention.file} (${mention.apart ?? ''})`,
  );
  for (const [where, list] of apartBy) {
    const ids = [...new Set(list.map((mention) => mention.criterion.slice(PREFIX.length)))];
    console.log(
      `listed apart, counts for nothing: ${where}: ${String(list.length)} mentions of -${ids.join(', -')}`,
    );
  }
  for (const problem of inventory.problems) console.error(`${problem.code}: ${problem.message}`);
  process.exitCode = inventory.problems.length === 0 ? 0 : 1;
}
