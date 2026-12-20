import { readFileSync, readdirSync } from 'node:fs';
import { resolve } from 'node:path';

import ts from 'typescript';
import { parse } from 'yaml';
import { describe, expect, it } from 'vitest';

import {
  APPROVAL_END_CAUSES,
  APPROVAL_STATES,
  ASSISTED_REASONS,
  BLOCKER_CODES,
  CALL_STATES,
  CARD_DIFFERENCES,
  CARRY_PATHS,
  CLEARANCES,
  CONFIRMATION_METHODS,
  DISCREPANCY_KINDS,
  DISCREPANCY_PENDING,
  DISCREPANCY_RESOLUTIONS,
  DISCREPANCY_STATES,
  EXPECTATION_STATES,
  HANDLING_FLAGS,
  NEXT_ACTIONS,
  parseRun,
  PAYERS,
  PAYMENT_STATES,
  READINESS_ACTORS,
  READINESS_FAILURES,
  READINESS_STATUSES,
  RECALL_OUTCOMES,
  RECALL_STATES,
  RECEIPT_METHODS,
  RECEIPT_RECORDERS,
  RECEIPT_STATES,
  RUN_STATES,
  SIZE_CLASSES,
  STOP_STATES,
} from '../src/platform/dispatch/run-shape';
import {
  cardFixture,
  maskedCardFixture,
  maskedOriginalFixture,
  originalFixture,
  runFixture,
  stopFixture,
} from '../src/test-support/run-data';

/**
 * The judges of the run's page (`src/platform/dispatch/run-shape.ts`) are runtime checks, not a second description of the wire: the types are the generated ones. This test reads the contract and holds
 * them to it, as `manifest-contract.test.ts` does for the pickup runs: every value of an enumeration a judge recognises is one the contract has, and the other way round, and **the key and the headers
 * each act declares are the ones the code of `run-commands.ts` states** (`dispatchDeliveryRun` is not among them: it is never asked).
 */
const ROOT = resolve(import.meta.dirname, '../../..');
const CONTRACT = resolve(ROOT, 'contracts/openapi.yaml');
const RUN_SHAPE = resolve(import.meta.dirname, '../src/platform/dispatch/run-shape.ts');

interface Schema {
  readonly type?: string;
  readonly enum?: readonly (string | null)[];
  readonly required?: readonly string[];
  readonly properties?: Record<string, Schema>;
  readonly items?: Schema;
  readonly minItems?: number;
  readonly maxItems?: number;
  readonly $ref?: string;
  readonly oneOf?: readonly Schema[];
}
interface Parameter {
  readonly $ref?: string;
  readonly name?: string;
  readonly in?: string;
}
interface Operation {
  readonly operationId?: string;
  readonly 'x-permission'?: string;
  readonly parameters?: readonly Parameter[];
}

const document = parse(readFileSync(CONTRACT, 'utf8')) as {
  components: { schemas: Record<string, Schema> };
  paths: Record<string, Record<string, Operation>>;
};

/** The values of the enumeration at a place of a schema (`DeliveryRun`, `state`): nulls left out, as a judge treats an absent value apart. */
function enumAt(schema: string, ...path: readonly string[]): readonly string[] {
  let at: Schema | undefined = document.components.schemas[schema];
  for (const step of path) at = step === '[]' ? at?.items : at?.properties?.[step];
  const values = at?.enum;
  if (values === undefined)
    throw new Error(`The contract has no enumeration at ${schema}.${path.join('.')}.`);
  return values.filter((value): value is string => value !== null);
}

const same = (own: readonly string[], contract: readonly string[]) => {
  expect([...own].sort()).toEqual([...contract].sort());
};

describe('the enumerations the run’s judges recognise', () => {
  it('are the contract’s, value for value', () => {
    same(RUN_STATES, enumAt('DeliveryRun', 'state'));
    same(STOP_STATES, enumAt('DeliveryStop', 'state'));
    same(CALL_STATES, enumAt('DeliveryStop', 'confirmation_state'));
    same(CARD_DIFFERENCES, enumAt('DeliveryStop', 'differences', '[]'));
    same(PAYERS, enumAt('DeliveryCard', 'payer'));
    same(PAYMENT_STATES, enumAt('DeliveryCard', 'payment_state'));
    same(SIZE_CLASSES, enumAt('DeliveryCard', 'size_class'));
    same(HANDLING_FLAGS, enumAt('DeliveryCard', 'handling_flags', '[]'));
    same(APPROVAL_STATES, enumAt('DeliveryRunApproval', 'state'));
    same(APPROVAL_END_CAUSES, enumAt('DeliveryRunApproval', 'ended_cause'));
    same(CLEARANCES, enumAt('DeliveryRunApproval', 'parcels', '[]', 'clearance'));
    same(CARRY_PATHS, enumAt('DeliveryRunBlocker', 'carry_paths', '[]'));
    same(BLOCKER_CODES, enumAt('DeliveryRunBlocker', 'code'));
    same(NEXT_ACTIONS, enumAt('DeliveryRunBlocker', 'next_action'));
  });

  it('are the contract’s for the receipt, the reports, the recall and the readiness', () => {
    same(RECEIPT_STATES, enumAt('DeliveryRunReceipt', 'state'));
    same(RECEIPT_METHODS, enumAt('DeliveryRunReceipt', 'method'));
    same(RECEIPT_RECORDERS, enumAt('DeliveryRunReceipt', 'recorded_by_type'));
    same(CONFIRMATION_METHODS, enumAt('DeliveryRunReceipt', 'confirmation_method'));
    same(ASSISTED_REASONS, enumAt('DeliveryRunReceipt', 'assisted_reason'));
    same(EXPECTATION_STATES, enumAt('DeliveryRunReceipt', 'expectations', '[]', 'state'));
    same(DISCREPANCY_KINDS, enumAt('DeliveryLoadDiscrepancy', 'kind'));
    same(DISCREPANCY_STATES, enumAt('DeliveryLoadDiscrepancy', 'state'));
    same(DISCREPANCY_RESOLUTIONS, enumAt('DeliveryLoadDiscrepancy', 'resolution'));
    same(DISCREPANCY_PENDING, enumAt('DeliveryLoadDiscrepancy', 'pending_action'));
    same(RECALL_STATES, enumAt('DeliveryRunRecall', 'state'));
    same(RECALL_OUTCOMES, enumAt('DeliveryRunRecall', 'parcels', '[]', 'outcome'));
    same(READINESS_STATUSES, enumAt('RiderReadiness', 'status'));
    same(READINESS_FAILURES, enumAt('RiderReadiness', 'failures', '[]'));
    same(READINESS_ACTORS, enumAt('RiderReadiness', 'recorded_by_actor_type'));
  });

  it('include every resolution a report may be closed with', () => {
    const closing = enumAt('DeliveryLoadDiscrepancyResolution', 'resolution');
    for (const value of closing) expect(DISCREPANCY_RESOLUTIONS).toContain(value);
  });
});

/** The members of a source file's function that it reads from the objects it names (`body.zone_name`): what a judge reads of an answer, found in its code and not in a list that could drift from it. */
function readsOf(file: string, functionName: string, objects: readonly string[]): string[] {
  const source = ts.createSourceFile(
    file,
    readFileSync(file, 'utf8'),
    ts.ScriptTarget.Latest,
    true,
  );
  const names = new Set<string>();
  const visit = (node: ts.Node): void => {
    if (
      ts.isPropertyAccessExpression(node) &&
      ts.isIdentifier(node.expression) &&
      objects.includes(node.expression.text)
    ) {
      names.add(node.name.text);
    }
    ts.forEachChild(node, visit);
  };
  for (const statement of source.statements) {
    if (ts.isFunctionDeclaration(statement) && statement.name?.text === functionName) {
      visit(statement);
    }
  }
  return [...names].toSorted();
}

/**
 * **The card and the original of a stop are either form** (contract 5.193.0): the full `DeliveryCard` and `DeliveryStopOriginal` (with the recipient's number) that the rider reads, or the
 * `MaskedDeliveryCard` (the number as a hint) and the `MaskedDeliveryStopOriginal` (no number at all) that are the form for staff, and the API will send staff the masked forms. The judge reads the
 * members the forms share and none of those in which they differ; this holds that to the contract, form by form, and holds the fixtures the tests are made of to each form's members.
 * `src/platform/dispatch/run-shape.test.ts` and the run page's test prove that a masked answer is read and drawn as the full one is.
 */
describe('the card and the original of a stop, in either form', () => {
  const schemaNamed = (name: string): Schema => {
    const found = document.components.schemas[name];
    if (found === undefined) throw new Error(`The contract has no schema ${name}.`);
    return found;
  };
  const membersOf = (schema: Schema): string[] => Object.keys(schema.properties ?? {}).toSorted();
  const requiredOf = (schema: Schema): string[] => [...(schema.required ?? [])].toSorted();
  const except = (names: readonly string[], member: string): string[] =>
    names.filter((name) => name !== member);
  const formsOf = (schema: Schema | undefined): string[] =>
    (schema?.oneOf ?? []).map((form) => form.$ref ?? '').toSorted();
  const without = (body: Record<string, unknown>, member: string): Record<string, unknown> =>
    Object.fromEntries(Object.entries(body).filter(([name]) => name !== member));

  // Break caught: a stop's card or original becoming one form only again, or a third, so that the judge would read a form that no test proves the portal takes (or the API would send one the portal was never shown to accept).
  it('are, on the stop, the full form or the masked form, and nothing else', () => {
    const stop = schemaNamed('DeliveryStop').properties;
    expect(formsOf(stop?.card)).toEqual([
      '#/components/schemas/DeliveryCard',
      '#/components/schemas/MaskedDeliveryCard',
    ]);
    expect(formsOf(stop?.original)).toEqual([
      '#/components/schemas/DeliveryStopOriginal',
      '#/components/schemas/MaskedDeliveryStopOriginal',
    ]);
  });

  // Break caught: a member the judge reads that one of the two forms does not have, so that an answer in that form would lose it or be refused; a read of the number or the hint, which no run's page draws; or a judge that reads more than has been proved.
  it('have every member the judge reads in both forms, and the judge reads no number and no hint', () => {
    const cardReads = readsOf(RUN_SHAPE, 'parseCardBody', ['body']);
    const originalReads = readsOf(RUN_SHAPE, 'parseRunStop', ['raw']);
    // The scan found the judge's reading (one that found nothing would pass whatever the code reads).
    expect(cardReads).toEqual(
      expect.arrayContaining([
        'order_code',
        'recipient_name',
        'destination',
        'zone_name',
        'committed_date',
        'payer',
        'amount_due_minor',
        'payment_state',
        'size_class',
      ]),
    );
    expect(originalReads).toEqual(['destination', 'recipient_name']);
    for (const form of ['DeliveryCard', 'MaskedDeliveryCard']) {
      for (const member of cardReads) {
        expect(membersOf(schemaNamed(form)), `${form}.${member}`).toContain(member);
      }
    }
    for (const form of ['DeliveryStopOriginal', 'MaskedDeliveryStopOriginal']) {
      for (const member of originalReads) {
        expect(membersOf(schemaNamed(form)), `${form}.${member}`).toContain(member);
      }
    }
    // The place is read by its address and its landmark, which the contract's location has, and it is that one schema in each form.
    expect(membersOf(schemaNamed('Location'))).toEqual(
      expect.arrayContaining(['address', 'landmark']),
    );
    for (const form of [
      'DeliveryCard',
      'MaskedDeliveryCard',
      'DeliveryStopOriginal',
      'MaskedDeliveryStopOriginal',
    ]) {
      expect(schemaNamed(form).properties?.destination?.$ref, form).toBe(
        '#/components/schemas/Location',
      );
    }
    for (const member of [...cardReads, ...originalReads]) expect(member).not.toMatch(/phone/);
  });

  // Break caught: the forms drifting apart in a member other than the number, which a judge that reads the members they share would not see: the masked card must be the full card with the hint for the number, and the masked original the full original without it.
  it('differ in the number alone', () => {
    const card = schemaNamed('DeliveryCard');
    const masked = schemaNamed('MaskedDeliveryCard');
    expect(requiredOf(card)).toContain('recipient_phone');
    expect(membersOf(card)).not.toContain('recipient_phone_hint');
    expect(requiredOf(masked)).toContain('recipient_phone_hint');
    expect(membersOf(masked)).not.toContain('recipient_phone');
    expect(except(membersOf(masked), 'recipient_phone_hint')).toEqual(
      except(membersOf(card), 'recipient_phone'),
    );
    expect(except(requiredOf(masked), 'recipient_phone_hint')).toEqual(
      except(requiredOf(card), 'recipient_phone'),
    );

    const original = schemaNamed('DeliveryStopOriginal');
    const maskedOriginal = schemaNamed('MaskedDeliveryStopOriginal');
    expect(requiredOf(original)).toContain('recipient_phone');
    // The masked original has no number and no hint: whether the label's number differs is the stop's `differences`.
    expect(membersOf(maskedOriginal)).toEqual(except(membersOf(original), 'recipient_phone'));
    expect(requiredOf(maskedOriginal)).toEqual(except(requiredOf(original), 'recipient_phone'));
    expect(membersOf(maskedOriginal)).toEqual(['destination', 'recipient_name']);

    // And each member the forms share is the same in both: its type, its enumeration, its format and its bounds (the words that describe it are not compared).
    const shapeOf = (member: Schema | undefined): unknown =>
      member === undefined
        ? 'the member is missing'
        : JSON.parse(
            JSON.stringify(member, (key, value: unknown) =>
              key === 'description' ? undefined : value,
            ),
          );
    for (const member of except(membersOf(card), 'recipient_phone')) {
      expect(shapeOf(masked.properties?.[member]), `card.${member}`).toEqual(
        shapeOf(card.properties?.[member]),
      );
    }
    for (const member of except(membersOf(original), 'recipient_phone')) {
      expect(shapeOf(maskedOriginal.properties?.[member]), `original.${member}`).toEqual(
        shapeOf(original.properties?.[member]),
      );
    }
  });

  // Break caught: a size, a handling mark, a payer or a payment state the masked card has that the judge does not know (or the other way round), which the full card's own test would not see.
  it('have the enumerations of the full card in the masked card', () => {
    same(PAYERS, enumAt('MaskedDeliveryCard', 'payer'));
    same(PAYMENT_STATES, enumAt('MaskedDeliveryCard', 'payment_state'));
    same(SIZE_CLASSES, enumAt('MaskedDeliveryCard', 'size_class'));
    same(HANDLING_FLAGS, enumAt('MaskedDeliveryCard', 'handling_flags', '[]'));
  });

  describe.each([
    ['DeliveryCard', 'recipient_phone', () => cardFixture('a')],
    ['MaskedDeliveryCard', 'recipient_phone_hint', () => maskedCardFixture('a')],
  ] as const)('the card as %s', (name, numberMember, fixture) => {
    const judged = (card: Record<string, unknown>) =>
      parseRun(runFixture({ stops: [stopFixture('a', { card })] }));

    // Break caught: a fixture that is not the contract's form (a member the contract does not have, or one it requires left out), so that every test built on it proves the portal takes a card nobody sends.
    it('is what the fixture gives: every member the contract requires and no member it does not have', () => {
      const given = Object.keys(fixture()).toSorted();
      for (const member of schemaNamed(name).required ?? [])
        expect(given, member).toContain(member);
      for (const member of given) expect(membersOf(schemaNamed(name)), member).toContain(member);
      expect(given).toContain(numberMember);
    });

    // Break caught: a judge that asks for the number (or the hint) of the form it reads, or that refuses a card for a member the contract does not require of this form.
    it('is read by the judge without its number member, and the judge refuses it for no member the contract does not require', () => {
      expect(judged(fixture())).toBeDefined();
      expect(judged(without(fixture(), numberMember)), numberMember).toBeDefined();
      for (const member of readsOf(RUN_SHAPE, 'parseCardBody', ['body'])) {
        if (judged(without(fixture(), member)) === undefined) {
          expect(schemaNamed(name).required, member).toContain(member);
        }
      }
    });
  });

  describe.each([
    ['DeliveryStopOriginal', () => originalFixture('a')],
    ['MaskedDeliveryStopOriginal', () => maskedOriginalFixture('a')],
  ] as const)('the original as %s', (name, fixture) => {
    const judged = (original: Record<string, unknown>) =>
      parseRun(runFixture({ stops: [stopFixture('a', { original })] }));

    // Break caught: a fixture that is not the contract's form, as for the card.
    it('is what the fixture gives: every member the contract requires and no member it does not have', () => {
      const given = Object.keys(fixture()).toSorted();
      for (const member of schemaNamed(name).required ?? [])
        expect(given, member).toContain(member);
      for (const member of given) expect(membersOf(schemaNamed(name)), member).toContain(member);
      expect(given.includes('recipient_phone')).toBe(name === 'DeliveryStopOriginal');
      expect(given).not.toContain('recipient_phone_hint');
    });

    // Break caught: a judge that asks for the number of the original (the masked form has none), or that refuses an original for a member the contract does not require of this form.
    it('is read by the judge without its number, and the judge refuses it for no member the contract does not require', () => {
      expect(judged(fixture())).toBeDefined();
      expect(judged(without(fixture(), 'recipient_phone'))).toBeDefined();
      for (const member of readsOf(RUN_SHAPE, 'parseRunStop', ['raw'])) {
        if (judged(without(fixture(), member)) === undefined) {
          expect(schemaNamed(name).required, member).toContain(member);
        }
      }
    });
  });
});

/** The key and the headers each act of the run's page declares: the table `run-commands.ts` states in its own words. */
const ACTS: Readonly<
  Record<string, { readonly permission: string; readonly headers: readonly string[] }>
> = {
  getDeliveryRun: { permission: 'dispatch.read', headers: [] },
  listRiderReadiness: { permission: 'dispatch.read', headers: [] },
  setDeliveryStopOrder: {
    permission: 'dispatch.run.sequence',
    headers: ['IdempotencyKey', 'IfMatch'],
  },
  addDeliveryStops: { permission: 'dispatch.run.create', headers: ['IdempotencyKey', 'IfMatch'] },
  removeDeliveryStop: { permission: 'dispatch.run.create', headers: ['IdempotencyKey', 'IfMatch'] },
  transferDeliveryStops: {
    permission: 'dispatch.run.create',
    headers: ['IdempotencyKey', 'IfMatch'],
  },
  cancelDeliveryRun: { permission: 'dispatch.run.create', headers: ['IdempotencyKey', 'IfMatch'] },
  reopenDeliveryRun: { permission: 'dispatch.run.create', headers: ['IdempotencyKey', 'IfMatch'] },
  assignDeliveryRider: { permission: 'dispatch.run.assign', headers: ['IfMatch'] },
  releaseDeliveryRunForConfirmation: {
    permission: 'dispatch.run.assign',
    headers: ['IdempotencyKey', 'IfMatch'],
  },
  recordRiderReadiness: { permission: 'dispatch.readiness.record', headers: ['IdempotencyKey'] },
  reportMotorcycleIssue: { permission: 'dispatch.readiness.record', headers: ['IdempotencyKey'] },
  clearMotorcycleForService: { permission: 'dispatch.motorcycle.clear', headers: ['IfMatch'] },
  approveDeliveryRunLoad: {
    permission: 'dispatch.run.dispatch',
    headers: ['IdempotencyKey', 'IfMatch'],
  },
  withdrawDeliveryRunApproval: {
    permission: 'dispatch.run.dispatch',
    headers: ['IdempotencyKey', 'IfMatch'],
  },
  recordDeliveryRunLoadReceipt: {
    permission: 'dispatch.run.dispatch',
    headers: ['IdempotencyKey', 'IfMatch'],
  },
  resolveLoadDiscrepancy: { permission: 'dispatch.run.dispatch', headers: ['IdempotencyKey'] },
  recallDeliveryRunLoad: { permission: 'dispatch.run.dispatch', headers: ['IfMatch'] },
};

function operationsById(): Map<string, Operation> {
  const found = new Map<string, Operation>();
  for (const item of Object.values(document.paths)) {
    for (const operation of Object.values(item)) {
      if (typeof operation === 'object' && operation.operationId !== undefined) {
        found.set(operation.operationId, operation);
      }
    }
  }
  return found;
}

describe('the key and the headers of each act', () => {
  const operations = operationsById();
  for (const [id, expected] of Object.entries(ACTS)) {
    it(`${id} is read or done under ${expected.permission} with ${expected.headers.length === 0 ? 'no header' : expected.headers.join(' and ')}`, () => {
      const operation = operations.get(id);
      expect(operation, id).toBeDefined();
      expect(operation?.['x-permission']).toBe(expected.permission);
      const declared = (operation?.parameters ?? [])
        .map(
          (parameter) =>
            parameter.$ref?.split('/').pop() ?? `${parameter.in ?? ''}:${parameter.name ?? ''}`,
        )
        .filter((name) => name === 'IdempotencyKey' || name === 'IfMatch')
        .sort();
      expect(declared).toEqual([...expected.headers].sort());
    });
  }
});

describe('the start of a run', () => {
  it('is never asked for by this page: no source of the run’s page or its commands names the operation or its path', () => {
    const folder = resolve(import.meta.dirname, '../src/app/pages/dispatch/run');
    const files = [
      ...readdirSync(folder)
        .filter((name) => /\.(ts|tsx)$/.test(name) && !name.includes('.test.'))
        .map((name) => resolve(folder, name)),
      resolve(import.meta.dirname, '../src/platform/dispatch/run-commands.ts'),
      resolve(import.meta.dirname, '../src/platform/dispatch/run-shape.ts'),
      resolve(import.meta.dirname, '../src/platform/dispatch/use-run-queries.ts'),
    ];
    // The prose of a comment says "dispatchDeliveryRun is never called": only code counts, so comments are taken out first.
    const code = (text: string) =>
      text.replaceAll(/\/\*[\s\S]*?\*\//g, '').replaceAll(/^\s*\/\/.*$/gm, '');
    for (const file of files) {
      const text = code(readFileSync(file, 'utf8'));
      expect(text, file).not.toMatch(/dispatchDeliveryRun|\/dispatch'|\/dispatch`|\/dispatch"/);
    }
  });
});

/**
 * The reviewed list of an addition (5.192.0; Batch 12, finding F): what `addDeliveryStops` takes beside the orders so that the API can refuse a selection that went stale, as `createDeliveryRun` does
 * (`test/dispatch-planning-contract.test.ts`).
 */
describe('the reviewed list of an addition', () => {
  // Break caught: a list the portal sends that the contract does not take, or one that became required, so that an older client could not add parcels.
  it('is an optional list of at most 64 entries, each an order and its revision, and the orders stay the only required field', () => {
    const add = document.components.schemas.DeliveryStopsAdd;
    expect(add?.required).toEqual(['order_ids']);
    const reviewed = add?.properties?.reviewed;
    expect(reviewed?.type).toBe('array');
    expect(reviewed?.minItems).toBe(1);
    expect(reviewed?.maxItems).toBe(64);
    expect(reviewed?.items?.$ref).toBe('#/components/schemas/ReviewedParcel');
  });
});
