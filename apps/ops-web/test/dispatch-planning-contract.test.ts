import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import ts from 'typescript';
import { parse } from 'yaml';
import { describe, expect, it } from 'vitest';

import {
  CREATION_RULES,
  HANDLING_FLAGS,
  MAX_PRIORITY_REASON,
  MAX_RUN_PARCELS,
  parsePoolCard,
  POOL_CARD_FIELDS,
  PARCEL_CHANGED,
  PLANNING_FIELDS,
  PRIORITY_FACTS,
  RUN_LIST_STATES,
  SIZE_CLASSES,
} from '../src/platform/dispatch/planning-shape';
import { poolItem } from '../src/test-support/planning-fixture';

/**
 * The judges of the planning screens (`src/platform/dispatch/planning-shape.ts`) are runtime checks, not a second description of the wire: the types are the generated ones. This test reads the contract
 * and holds each judge to it, as `manifest-contract.test.ts` does for the manifest screens: every field a judge reads is a field of its schema, every field the contract requires of an answer is one the judge
 * requires, every value of an enumeration a judge recognises is one the contract has (and the other way round), and the permission, the headers and the bounds of each operation are the contract's.
 */
const CONTRACT = resolve(import.meta.dirname, '../../../contracts/openapi.yaml');
const PLANNING_SHAPE = resolve(import.meta.dirname, '../src/platform/dispatch/planning-shape.ts');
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
  readonly oneOf?: readonly Schema[];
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
 * **The card of a pool item is either form** (contract 5.193.0): the full `DeliveryCard` or the `MaskedDeliveryCard` that a staff queue already carries, and the API will send staff the masked one. The judge
 * reads the members both forms have and neither of the two in which they differ (the number in full and its hint); this holds that to the contract, form by form, and holds the fixtures the tests are made of
 * to each form's members. `src/platform/dispatch/planning-shape.test.ts` and the pages' tests prove that a masked answer is read and drawn as the full one is.
 */
describe('the card of a pool item, in either form', () => {
  const full = schemaNamed('DeliveryCard');
  const masked = schemaNamed('MaskedDeliveryCard');
  const membersOf = (schema: Schema): string[] => Object.keys(schema.properties ?? {}).toSorted();
  const except = (names: readonly string[], member: string): string[] =>
    names.filter((name) => name !== member);

  // Break caught: the pool's card becoming one form only again, or a third, so that the judge would read a form that no test proves the portal takes (or the API would send one the portal was never shown to accept).
  it('is the full card or the masked card, and nothing else', () => {
    const card = schemaNamed('ReadyPoolOrder').properties?.card;
    expect((card?.oneOf ?? []).map((form) => form.$ref).toSorted()).toEqual([
      '#/components/schemas/DeliveryCard',
      '#/components/schemas/MaskedDeliveryCard',
    ]);
    expect(schemaNamed('ReadyPoolOrder').required).toContain('card');
  });

  // Break caught: a member the judge reads that one of the two forms does not have, so that an answer in that form would lose it or be refused; or the judge's list of what it reads out of step with its code.
  it('has every member the judge reads in both forms, and the judge reads neither the number nor its hint', () => {
    const reads = readsOf(PLANNING_SHAPE, 'parsePoolCard', ['body']);
    // The list the judge exports is the members its code reads (a scan of nothing would pass whatever the code reads).
    expect(reads).toEqual([...POOL_CARD_FIELDS].toSorted());
    for (const form of [full, masked]) {
      for (const member of reads) expect(membersOf(form), member).toContain(member);
      // The place the judge reads (its address and its landmark) is the same schema in both forms.
      expect(form.properties?.destination?.$ref).toBe('#/components/schemas/Location');
    }
    expect(membersOf(schemaNamed('Location'))).toEqual(
      expect.arrayContaining(['address', 'landmark']),
    );
    expect(reads).not.toContain('recipient_phone');
    expect(reads).not.toContain('recipient_phone_hint');
  });

  // Break caught: the two forms drifting apart in a member other than the number, which a judge that reads the members they share would not see: the masked card must be the full card with the hint for the number, and nothing else changed.
  it('differ in the number alone: the masked card has its hint where the full card has the number, and every other member and requirement is the same', () => {
    expect(full.required).toContain('recipient_phone');
    expect(membersOf(full)).not.toContain('recipient_phone_hint');
    expect(masked.required).toContain('recipient_phone_hint');
    expect(membersOf(masked)).not.toContain('recipient_phone');
    expect(except(membersOf(masked), 'recipient_phone_hint')).toEqual(
      except(membersOf(full), 'recipient_phone'),
    );
    expect(except([...(masked.required ?? [])].toSorted(), 'recipient_phone_hint')).toEqual(
      except([...(full.required ?? [])].toSorted(), 'recipient_phone'),
    );
    // And each member they share is the same in both: its type, its enumeration, its format and its bounds (the words that describe it are not compared).
    const shapeOf = (member: Schema | undefined): unknown =>
      member === undefined
        ? 'the member is missing'
        : JSON.parse(
            JSON.stringify(member, (key, value: unknown) =>
              key === 'description' ? undefined : value,
            ),
          );
    for (const member of except(membersOf(full), 'recipient_phone')) {
      expect(shapeOf(masked.properties?.[member]), member).toEqual(
        shapeOf(full.properties?.[member]),
      );
    }
  });

  // Break caught: a size or a handling mark the masked card has that the judge does not know (or the other way round), which the full card's own test would not see.
  it('has the sizes and the handling marks of the full card in the masked card', () => {
    for (const form of [full, masked]) {
      expect([...SIZE_CLASSES].toSorted()).toEqual(
        valuesOf(form.properties?.size_class).toSorted(),
      );
      expect([...HANDLING_FLAGS].toSorted()).toEqual(
        valuesOf(form.properties?.handling_flags?.items).toSorted(),
      );
    }
  });

  describe.each([
    ['the full card', full, 'recipient_phone', () => poolItem({ letter: 'a' }).card],
    [
      'the masked card',
      masked,
      'recipient_phone_hint',
      () => poolItem({ letter: 'a', masked: true }).card,
    ],
  ] as const)('%s', (_name, schema, numberMember, fixture) => {
    // Break caught: a fixture that is not the contract's form (a member the contract does not have, or one it requires left out), so that every test built on it proves the portal takes a card nobody sends.
    it('is what the fixture gives: every member the contract requires and no member it does not have', () => {
      const given = Object.keys(fixture()).toSorted();
      for (const member of schema.required ?? []) expect(given, member).toContain(member);
      for (const member of given) expect(membersOf(schema), member).toContain(member);
      expect(given).toContain(numberMember);
    });

    // Break caught: a judge that asks for the number (or the hint) of the form it reads, or that refuses a card for a member the contract does not require of this form.
    it('is read by the judge without its number member, and the judge refuses it for no member the contract does not require', () => {
      const without = (member: string): Record<string, unknown> =>
        Object.fromEntries(Object.entries(fixture()).filter(([name]) => name !== member));
      expect(parsePoolCard(fixture())).toBeDefined();
      expect(parsePoolCard(without(numberMember)), numberMember).toBeDefined();
      for (const member of POOL_CARD_FIELDS) {
        if (parsePoolCard(without(member)) === undefined) {
          expect(schema.required, member).toContain(member);
        }
      }
    });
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
