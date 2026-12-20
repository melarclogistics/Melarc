import { readFileSync, readdirSync } from 'node:fs';
import { resolve } from 'node:path';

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

/**
 * The judges of the run's page (`src/platform/dispatch/run-shape.ts`) are runtime checks, not a second description of the wire: the types are the generated ones. This test reads the contract and holds
 * them to it, as `manifest-contract.test.ts` does for the pickup runs: every value of an enumeration a judge recognises is one the contract has, and the other way round, and **the key and the headers
 * each act declares are the ones the code of `run-commands.ts` states** (`dispatchDeliveryRun` is not among them: it is never asked).
 */
const ROOT = resolve(import.meta.dirname, '../../..');
const CONTRACT = resolve(ROOT, 'contracts/openapi.yaml');

interface Schema {
  readonly type?: string;
  readonly enum?: readonly (string | null)[];
  readonly required?: readonly string[];
  readonly properties?: Record<string, Schema>;
  readonly items?: Schema;
  readonly minItems?: number;
  readonly maxItems?: number;
  readonly $ref?: string;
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
