import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { parse } from 'yaml';
import { describe, expect, it } from 'vitest';

import {
  BUNDLE_CHANGE_REQUESTS,
  STAFF_STANDING_REQUESTS,
} from '../src/platform/staff/staff-commands';
import { STAFF_FIELDS } from '../src/platform/staff/staff-shape';

/**
 * The guards that judge the answers of the identity operations (`src/platform/staff/staff-shape.ts`) are runtime checks, not a second
 * description of the wire: the types of the answers are the generated ones. This test reads the contract and holds each guard to it, the
 * way `session-contract.test.ts` does for the session: every field a guard reads is a field of its schema, every field the contract
 * requires of an answer is one the guard requires, and every value of an enumeration a guard recognises is one the contract has (and the
 * other way round, so that a status the contract adds is a failing test and not a refused list).
 */
const CONTRACT = resolve(import.meta.dirname, '../../../contracts/openapi.yaml');

interface Schema {
  readonly type?: string | readonly string[];
  readonly format?: string;
  readonly enum?: readonly (string | null)[];
  readonly required?: readonly string[];
  readonly properties?: Record<string, Schema>;
  readonly items?: Schema;
  readonly allOf?: readonly Schema[];
  readonly $ref?: string;
  readonly maxItems?: number;
  readonly maxLength?: number;
  readonly additionalProperties?: boolean;
}

interface Operation {
  readonly operationId?: string;
  readonly parameters?: readonly { readonly $ref?: string }[];
}

const document = parse(readFileSync(CONTRACT, 'utf8')) as {
  components: {
    schemas: Record<string, Schema>;
    parameters: Record<string, Schema & { readonly name?: string; readonly in?: string }>;
  };
  paths: Record<string, Record<string, Operation>>;
};

/** The operation of the contract with this `operationId`. */
function operationNamed(id: string): Operation {
  for (const item of Object.values(document.paths)) {
    for (const operation of Object.values(item)) {
      if (typeof operation === 'object' && operation.operationId === id) return operation;
    }
  }
  throw new Error(`The contract has no operation ${id}`);
}

/** The headers an operation declares, by the name the wire gives each. */
function headersOf(id: string): string[] {
  return (operationNamed(id).parameters ?? []).flatMap((parameter) => {
    const name = parameter.$ref?.split('/').at(-1) ?? '';
    const target = document.components.parameters[name];
    return target?.in === 'header' && target.name !== undefined ? [target.name] : [];
  });
}

/** The schema with its `$ref` and `allOf` resolved into one list of properties and one list of required names. */
function flattened(schema: Schema): { properties: Record<string, Schema>; required: string[] } {
  const properties: Record<string, Schema> = {};
  const required: string[] = [];
  const take = (part: Schema): void => {
    if (part.$ref !== undefined) {
      const name = part.$ref.split('/').at(-1) ?? '';
      const target = document.components.schemas[name];
      if (target === undefined) throw new Error(`The contract has no schema ${name}`);
      take(target);
      return;
    }
    Object.assign(properties, part.properties ?? {});
    required.push(...(part.required ?? []));
    for (const each of part.allOf ?? []) take(each);
  };
  take(schema);
  return { properties, required };
}

const schemaNamed = (name: string) => flattened({ $ref: `#/components/schemas/${name}` });

describe.each(Object.entries(STAFF_FIELDS))('the guard of %s and the contract', (name, fields) => {
  const schema = schemaNamed(name);

  // Break caught: a guard reading a field the contract does not have (a rename in the contract would leave it refusing every real answer).
  it('reads only fields that the schema has', () => {
    for (const field of [...fields.required, ...fields.optional]) {
      expect(Object.keys(schema.properties), field).toContain(field);
    }
  });

  // Break caught: the contract making a field mandatory that the guard treats as optional.
  it('requires every field that the contract requires of the answer', () => {
    for (const field of schema.required) {
      expect(fields.required, field).toContain(field);
    }
  });

  // Break caught: the guard requiring a field the contract says may be absent, which would refuse a real answer.
  it('requires only fields that the contract requires', () => {
    for (const field of fields.required) {
      expect(schema.required, field).toContain(field);
    }
  });

  // Break caught: a value the contract adds to an enumeration (or drops from it) that the guard does not know, so that a real list is
  // refused, or a value nobody sends is accepted.
  it('recognises exactly the values of each enumeration the contract has', () => {
    const enums: Record<string, readonly string[]> = fields.enums;
    for (const [field, values] of Object.entries(enums)) {
      const enumeration = (schema.properties[field]?.enum ?? []).filter(
        (value): value is string => value !== null,
      );
      expect([...values].toSorted(), field).toEqual([...enumeration].toSorted());
    }
  });
});

describe('the shapes the guards assume', () => {
  it('has uuids for every identifier and instants for every time', () => {
    const identity = schemaNamed('StaffIdentity').properties;
    for (const field of ['id', 'role_bundle_id', 'primary_hub_id', 'created_by', 'approved_by']) {
      expect(identity[field]?.format, field).toBe('uuid');
    }
    const session = schemaNamed('SessionRecord').properties;
    for (const field of ['id', 'principal_id']) expect(session[field]?.format, field).toBe('uuid');
    for (const field of ['issued_at', 'expires_at', 'last_activity_at']) {
      expect(session[field]?.format, field).toBe('date-time');
    }
    expect(schemaNamed('MfaResetResult').properties.grant_expires_at?.format).toBe('date-time');
    expect(schemaNamed('SetupGrant').properties.expires_at?.format).toBe('date-time');
  });

  // Break caught: the screens offering or accepting a field the schemas close on purpose.
  it('has no credential, token or hash in any answer the guards read', () => {
    for (const name of Object.keys(STAFF_FIELDS)) {
      for (const field of Object.keys(schemaNamed(name).properties)) {
        expect(field, `${name}.${field}`).not.toMatch(/password|token|secret|hash|credential$/i);
      }
    }
  });

  it('has the page size the list guard assumes as its largest', () => {
    const pageSize = document.components.parameters.PageSize as unknown as {
      schema: { maximum: number };
    };
    expect(pageSize.schema.maximum).toBe(100);
  });
});

/**
 * The three acts of a person's standing (SLICE-009, Milestone C, S9.24): `staff-commands.ts` names what each sends (`STAFF_STANDING_REQUESTS`), and this holds it to the contract, as
 * `rider-contract.test.ts` does for a rider's four, so that a request never carries a field the schema closes or a header the operation does not declare: **the version (`If-Match`) and no
 * `Idempotency-Key`**. A suspension names its grounds and a reason, the two others a reason alone; none can name a status, a session, a browser, a credential or an officer.
 */
describe.each(Object.entries(STAFF_STANDING_REQUESTS))(
  'the request of %s and the contract',
  (id, request) => {
    const schema = document.components.schemas[request.schema];

    // Break caught: the form sending a field the schema closes on purpose, which the server refuses, or leaving one out that it requires.
    it('sends only the fields of its schema, and every field the schema requires', () => {
      if (schema === undefined) throw new Error(`The contract has no schema ${request.schema}`);
      expect(schema.additionalProperties).toBe(false);
      const properties = Object.keys(schemaNamed(request.schema).properties);
      for (const field of request.fields) expect(properties, field).toContain(field);
      for (const field of schema.required ?? []) expect(request.fields, field).toContain(field);
      // Nothing the schema has is left unsent by a screen that has a field for it.
      expect([...request.fields].toSorted()).toEqual(properties.toSorted());
    });

    // Break caught: a command that sends no version, or a key where the operation takes none (a standing act makes no record that a second send could make twice).
    it('sends exactly the headers the operation declares: the version, and no key', () => {
      expect([...request.headers].toSorted()).toEqual(headersOf(id).toSorted());
      expect([...request.headers]).toEqual(['If-Match']);
    });

    // Break caught: a request that can carry a status, a session, a browser, a credential or an officer where the act decides what it ends.
    it('has no field for a status, a session, a browser, a credential or an officer', () => {
      for (const field of request.fields) {
        expect(field).not.toMatch(
          /status|session|browser|password|credential|factor|created_by|approved_by|approver|maker|successor/i,
        );
      }
    });

    // Break caught: a reason the screen limits differently from the contract, so that a text the server would keep is refused at the field or one it would refuse is sent.
    it('takes a reason of at most the 1000 characters the screens allow', () => {
      expect(schemaNamed(request.schema).properties.reason?.maxLength).toBe(1000);
    });
  },
);

describe('the grounds of a suspension and the contract', () => {
  // Break caught: a suspension whose grounds are not the four a rider's are, so that the screen offers a value the server refuses or leaves one out.
  it('are the rider’s four, one closed enumeration shared by both', () => {
    expect(schemaNamed('StaffIdentitySuspension').properties.grounds?.$ref).toBe(
      '#/components/schemas/RiderSuspensionGrounds',
    );
    expect(document.components.schemas.RiderSuspensionGrounds?.enum).toHaveLength(4);
  });
});

/**
 * The two acts of a change of role (SLICE-009, Milestone D, S9.29): `staff-commands.ts` names what each sends (`BUNDLE_CHANGE_REQUESTS`), and this holds it to the contract: **the version and no key**,
 * the fields of each closed schema and no other, **no bundle a proposal changes from** (the bundle in force is the record's) and **no bundle at all on a decision** (D-09-09 (e)).
 */
describe.each(Object.entries(BUNDLE_CHANGE_REQUESTS))(
  'the request of %s and the contract',
  (id, request) => {
    const schema = document.components.schemas[request.schema];

    it('sends only the fields of its schema, and every field the schema requires', () => {
      if (schema === undefined) throw new Error(`The contract has no schema ${request.schema}`);
      expect(schema.additionalProperties).toBe(false);
      const properties = Object.keys(schemaNamed(request.schema).properties);
      for (const field of schema.required ?? []) expect(request.fields, field).toContain(field);
      expect([...request.fields].toSorted()).toEqual(properties.toSorted());
    });

    it('sends exactly the headers the operation declares: the version, and no key', () => {
      expect([...request.headers].toSorted()).toEqual(headersOf(id).toSorted());
      expect([...request.headers]).toEqual(['If-Match']);
    });

    // Break caught: a request that can name the bundle it changes from (a stale proposal applied silently), or a decision that can name a bundle (an approver altering what they approve).
    it('has no field for a bundle it changes from, and a decision none for a bundle at all', () => {
      for (const field of request.fields) expect(field).not.toMatch(/from|origin|status|session/i);
      if (id === 'approveBundleChange') {
        for (const field of request.fields) expect(field).not.toMatch(/role|bundle_id/i);
      }
    });

    it('takes a note of at most the 1000 characters the screen allows', () => {
      expect(schemaNamed(request.schema).properties.note?.maxLength).toBe(1000);
    });
  },
);

describe('the history of a person’s changes of role and the contract', () => {
  // Break caught: a history that can carry a note or any free text, which the screen would then have a place to draw.
  it('carries no note and no free text', () => {
    const fields = Object.keys(schemaNamed('BundleChange').properties);
    expect(fields.filter((field) => /note|comment|text|message/i.test(field))).toEqual([]);
  });

  it('has uuids for every identifier and instants for every moment', () => {
    const change = schemaNamed('BundleChange').properties;
    for (const field of [
      'id',
      'staff_identity_id',
      'from_role_bundle_id',
      'to_role_bundle_id',
      'proposed_by',
      'approved_by',
    ]) {
      expect(change[field]?.format, field).toBe('uuid');
    }
    for (const field of ['proposed_at', 'decided_at']) {
      expect(change[field]?.format, field).toBe('date-time');
    }
  });
});
