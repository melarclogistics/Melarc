import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { parse } from 'yaml';
import { describe, expect, it } from 'vitest';

import {
  CREATION_RULES,
  HANDLING_FLAGS,
  MAX_PRIORITY_REASON,
  MAX_RUN_PARCELS,
  POOL_CARD_FIELDS,
  PARCEL_CHANGED,
  PLANNING_FIELDS,
  PRIORITY_FACTS,
  RUN_LIST_STATES,
  SIZE_CLASSES,
} from '../src/platform/dispatch/planning-shape';

/**
 * The judges of the planning screens (`src/platform/dispatch/planning-shape.ts`) are runtime checks, not a second description of the wire: the types are the generated ones. This test reads the contract
 * and holds each judge to it, as `manifest-contract.test.ts` does for the manifest screens: every field a judge reads is a field of its schema, every field the contract requires of an answer is one the judge
 * requires, every value of an enumeration a judge recognises is one the contract has (and the other way round), and the permission, the headers and the bounds of each operation are the contract's.
 */
const CONTRACT = resolve(import.meta.dirname, '../../../contracts/openapi.yaml');
const API_RULES = resolve(
  import.meta.dirname,
  '../../api/src/dispatch/delivery-run-eligibility.ts',
);

interface Schema {
  readonly type?: string | readonly string[];
  readonly enum?: readonly (string | null)[];
  readonly required?: readonly string[];
  readonly properties?: Record<string, Schema>;
  readonly items?: Schema;
  readonly minItems?: number;
  readonly maxItems?: number;
  readonly minLength?: number;
  readonly maxLength?: number;
  readonly $ref?: string;
}

interface Parameter {
  readonly $ref?: string;
  readonly name?: string;
  readonly in?: string;
  readonly required?: boolean;
  readonly schema?: Schema;
}

interface Operation {
  readonly operationId?: string;
  readonly 'x-permission'?: string;
  readonly parameters?: readonly Parameter[];
}

const document = parse(readFileSync(CONTRACT, 'utf8')) as {
  components: { schemas: Record<string, Schema>; parameters: Record<string, Parameter> };
  paths: Record<string, Record<string, unknown>>;
};
const schemaNamed = (name: string): Schema => {
  const schema = document.components.schemas[name];
  if (schema === undefined) throw new Error(`The contract has no schema ${name}`);
  return schema;
};
const operations = Object.values(document.paths).flatMap((item) =>
  Object.values(item).filter(
    (candidate): candidate is Operation =>
      typeof candidate === 'object' && candidate !== null && 'operationId' in candidate,
  ),
);
const operationNamed = (id: string): Operation => {
  const found = operations.find((candidate) => candidate.operationId === id);
  if (found === undefined) throw new Error(`The contract has no operation ${id}`);
  return found;
};
/** The parameters of an operation with their `$ref`s resolved. */
const parametersOf = (id: string): Parameter[] =>
  (operationNamed(id).parameters ?? []).map((parameter) =>
    parameter.$ref === undefined
      ? parameter
      : (document.components.parameters[parameter.$ref.split('/').at(-1) ?? ''] ?? parameter),
  );
const valuesOf = (schema: Schema | undefined): string[] =>
  (schema?.enum ?? []).filter((value): value is string => value !== null);

describe.each(Object.entries(PLANNING_FIELDS))(
  'the judge of %s and the contract',
  (name, fields) => {
    const schema = schemaNamed(name);

    // Break caught: a judge reading a field the contract does not have (a rename would leave it refusing every real answer).
    it('reads only fields that the schema has', () => {
      for (const field of [...fields.required, ...fields.optional]) {
        expect(Object.keys(schema.properties ?? {}), field).toContain(field);
      }
    });

    // Break caught: the contract making a field mandatory that the judge treats as optional.
    it('requires every field that the contract requires of the answer', () => {
      for (const field of schema.required ?? []) expect(fields.required, field).toContain(field);
    });

    // Break caught: the judge requiring a field the contract says may be absent, which would refuse a real answer.
    it('requires only fields that the contract requires', () => {
      for (const field of fields.required) expect(schema.required, field).toContain(field);
    });

    // Break caught: a value the contract adds to an enumeration (or drops from it) that the judge does not know.
    it('recognises exactly the values of each enumeration the contract has', () => {
      const enums: Record<string, readonly string[]> = fields.enums;
      for (const [field, values] of Object.entries(enums)) {
        expect([...values].toSorted(), field).toEqual(
          valuesOf(schema.properties?.[field]).toSorted(),
        );
      }
    });
  },
);

describe('what a pool item carries', () => {
  const card = schemaNamed('DeliveryCard');
  const pool = schemaNamed('ReadyPoolOrder');

  // Break caught: a field of the card read that is not one, or the number read among them.
  it('is read from the delivery card without the recipient’s number', () => {
    for (const field of POOL_CARD_FIELDS)
      expect(Object.keys(card.properties ?? {}), field).toContain(field);
    expect(POOL_CARD_FIELDS).not.toContain('recipient_phone');
    expect(card.required).toContain('recipient_phone');
  });

  it('knows the sizes, the handling marks and the facts of a priority as the contract has them', () => {
    expect([...SIZE_CLASSES].toSorted()).toEqual(valuesOf(card.properties?.size_class).toSorted());
    expect([...HANDLING_FLAGS].toSorted()).toEqual(
      valuesOf(card.properties?.handling_flags?.items).toSorted(),
    );
    expect([...PRIORITY_FACTS].toSorted()).toEqual(
      valuesOf(pool.properties?.priority?.properties?.facts?.items).toSorted(),
    );
  });
});

describe('the bounds the screens keep', () => {
  // Break caught: a builder that lets 65 parcels be chosen, or that stops at fewer than the contract allows.
  it('holds a run to the 64 orders and a reason to the length the create schema allows', () => {
    const create = schemaNamed('DeliveryRunCreate');
    expect(create.properties?.order_ids?.maxItems).toBe(MAX_RUN_PARCELS);
    expect(create.properties?.priority_reason?.maxLength).toBe(MAX_PRIORITY_REASON);
    expect(create.required).toEqual(['order_ids', 'service_date']);
  });

  // Break caught: a rule the API names at a parcel that the screen has no words for (it would say "not accepted" and nothing more).
  it('names the rules the API refuses a list of orders with', () => {
    const source = readFileSync(API_RULES, 'utf8');
    const union = /export type OrderRule =([\s\S]*?);/.exec(source)?.[1] ?? '';
    const rules = [...union.matchAll(/'([a-z_]+)'/g)].map((match) => match[1]);
    expect([...CREATION_RULES].toSorted()).toEqual(rules.toSorted());
  });
});

/**
 * The reviewed list of a save (5.192.0; Batch 12, finding F): what `createDeliveryRun` takes beside the orders so that the API can refuse a selection that went stale, and the rule it refuses it by.
 * `test/dispatch-run-contract.test.ts` holds the same of `addDeliveryStops`.
 */
describe('the reviewed list of a save', () => {
  const REVISION_RULES = resolve(
    import.meta.dirname,
    '../../api/src/dispatch/delivery-run-revision.ts',
  );

  // Break caught: a list the portal sends that the contract does not take (another name, another bound, an entry with more than the order and its revision), or one that became required, so that an older client could not save.
  it('is an optional list of at most 64 entries, each an order and a revision of 1 to 128 characters', () => {
    const create = schemaNamed('DeliveryRunCreate');
    expect(create.required).toEqual(['order_ids', 'service_date']);
    const reviewed = create.properties?.reviewed;
    expect(reviewed?.type).toBe('array');
    expect(reviewed?.minItems).toBe(1);
    expect(reviewed?.maxItems).toBe(MAX_RUN_PARCELS);
    expect(reviewed?.items?.$ref).toBe('#/components/schemas/ReviewedParcel');
    const entry = schemaNamed('ReviewedParcel');
    expect(entry.required).toEqual(['order_id', 'revision']);
    expect(Object.keys(entry.properties ?? {}).toSorted()).toEqual(['order_id', 'revision']);
    expect(entry.properties?.revision?.minLength).toBe(1);
    expect(entry.properties?.revision?.maxLength).toBe(128);
  });

  // Break caught: the rule the API refuses a changed parcel by worded as another (or not at all), so that a refusal that means "look at it and choose it again" is told as a parcel that cannot be planned.
  it('names the parcels that changed by the rule the API refuses them with, which is none of the rules of an ineligible parcel', () => {
    expect(readFileSync(REVISION_RULES, 'utf8')).toContain(`rule: '${PARCEL_CHANGED}'`);
    expect(CREATION_RULES as readonly string[]).not.toContain(PARCEL_CHANGED);
  });
});

describe('the permission and the headers of each operation', () => {
  it('reads the pool and the runs under the key that reads dispatch, one day at a time for the pool', () => {
    expect(operationNamed('listReadyPool')['x-permission']).toBe('dispatch.read');
    expect(operationNamed('listDeliveryRuns')['x-permission']).toBe('dispatch.read');
    const day = parametersOf('listReadyPool').find(
      (parameter) => parameter.name === 'service_date',
    );
    expect(day?.required).toBe(true);
    const names = parametersOf('listReadyPool').map((parameter) => parameter.name);
    expect(names).toEqual(
      expect.arrayContaining(['hub_id', 'zone', 'locality', 'page_size', 'page_token']),
    );
    // The pool is never narrowed by a vendor: the contract has no such filter.
    expect(names.join(' ')).not.toMatch(/vendor/);
  });

  it('narrows the list of runs by the filters the screen sends and by no other', () => {
    const parameters = parametersOf('listDeliveryRuns');
    expect(parameters.map((parameter) => parameter.name)).toEqual(
      expect.arrayContaining([
        'hub_id',
        'state',
        'service_date',
        'unassigned',
        'page_size',
        'page_token',
      ]),
    );
    expect([...RUN_LIST_STATES].toSorted()).toEqual(
      valuesOf(parameters.find((parameter) => parameter.name === 'state')?.schema).toSorted(),
    );
    expect(parameters.find((parameter) => parameter.name === 'unassigned')?.schema?.type).toBe(
      'boolean',
    );
  });

  // Break caught: a version sent to an act that has none (a run that does not exist has no `ETag`), or a key left off one that takes it.
  it('saves a run under the key that builds one, with an idempotency key and no version', () => {
    expect(operationNamed('createDeliveryRun')['x-permission']).toBe('dispatch.run.create');
    const names = parametersOf('createDeliveryRun').map((parameter) => parameter.name);
    expect(names).toContain('Idempotency-Key');
    expect(names).not.toContain('If-Match');
  });
});
