import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { parse } from 'yaml';
import { describe, expect, it } from 'vitest';

import { RIDER_REQUESTS, RIDER_STANDING_REQUESTS } from '../src/platform/rider/rider-commands';
import {
  ENROLMENT_URI,
  ENROLMENT_URI_LENGTH,
  RIDER_AVAILABILITY_STATUSES,
  RIDER_FIELDS,
  RIDER_SUSPENSION_GROUNDS,
} from '../src/platform/rider/rider-shape';

/**
 * The guards that judge the answers of the rider operations (`src/platform/rider/rider-shape.ts`) are runtime checks, not a second description
 * of the wire: the types of the answers are the generated ones. This test reads the contract and holds each guard to it, as
 * `staff-contract.test.ts` does for the identity screens: every field a guard reads is a field of its schema, every field the contract
 * requires of an answer is one the guard requires, and every value of an enumeration a guard recognises is one the contract has (and the other
 * way round, so that a status the contract adds is a failing test and not a refused roster). The enrolment code's pattern is held to the
 * contract's own.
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
  readonly pattern?: string;
  readonly minLength?: number;
  readonly maxLength?: number;
}

interface Operation {
  readonly operationId?: string;
  readonly parameters?: readonly { readonly $ref?: string }[];
}

const document = parse(readFileSync(CONTRACT, 'utf8')) as {
  components: {
    schemas: Record<string, Schema & { readonly additionalProperties?: boolean }>;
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

describe.each(Object.entries(RIDER_FIELDS))('the guard of %s and the contract', (name, fields) => {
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

  // Break caught: a value the contract adds to an enumeration (or drops from it) that the guard does not know, so that a real roster is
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
    const rider = schemaNamed('RiderSummary').properties;
    for (const field of ['id', 'primary_hub_id']) expect(rider[field]?.format, field).toBe('uuid');
    const device = schemaNamed('RegisteredDevice').properties;
    for (const field of ['id', 'principal_id', 'registered_by']) {
      expect(device[field]?.format, field).toBe('uuid');
    }
    expect(device.registered_at?.format).toBe('date-time');
    const grant = schemaNamed('DeviceEnrolmentGrant').properties;
    expect(grant.expires_at?.format).toBe('date-time');
    expect(grant.rider_id?.format).toBe('uuid');
  });

  // Break caught: a rider's guard that accepts a device kind or a principal the rider's device cannot be.
  it('has the device kind and principal of a rider’s device among the contract’s', () => {
    const device = schemaNamed('RegisteredDevice').properties;
    expect(device.principal_type?.enum).toContain('RIDER');
    expect(device.device_kind?.enum).toContain('RIDER_ANDROID_KEYPAIR');
  });

  // Break caught: the screens offering or accepting a field the schemas close on purpose. `pin_established` says whether a PIN is set and
  // holds none; the code of a registration (`enrolment_uri`) is named for what it is and is the one credential a rider screen draws.
  it('has no PIN, key, hash or credential in any answer the guards read', () => {
    const says = new Set(['RiderSummary.pin_established']);
    for (const name of Object.keys(RIDER_FIELDS)) {
      for (const field of Object.keys(schemaNamed(name).properties)) {
        if (says.has(`${name}.${field}`)) continue;
        expect(field, `${name}.${field}`).not.toMatch(
          /password|pin|token|secret|hash|credential|public_key|attestation|nonce|signature/i,
        );
      }
    }
  });

  // Break caught: a guard that takes a different code than the contract promises, so that a real code is not drawn or a false one is.
  it('has the enrolment code the guard recognises, exactly as the contract has it', () => {
    const uri = schemaNamed('DeviceEnrolmentGrant').properties.enrolment_uri;

    // A regular expression writes a slash as `\/`; the contract's pattern does not.
    expect(uri?.pattern).toBe(ENROLMENT_URI.source.replaceAll('\\/', '/'));
    expect(uri?.minLength).toBe(ENROLMENT_URI_LENGTH);
    expect(uri?.maxLength).toBe(ENROLMENT_URI_LENGTH);
  });

  // Break caught (SLICE-009): the application's guard taking an officer's identifier or a moment in a form the contract does not promise.
  it('has uuids for the officers of an application and instants for its moments', () => {
    const application = schemaNamed('RiderApplication').properties;
    for (const field of ['made_by', 'decided_by']) {
      expect(application[field]?.format, field).toBe('uuid');
    }
    for (const field of ['made_at', 'decided_at']) {
      expect(application[field]?.format, field).toBe('date-time');
    }
  });

  it('has the page size the list guard assumes as its largest', () => {
    const pageSize = document.components.parameters.PageSize as unknown as {
      schema: { maximum: number };
    };
    expect(pageSize.schema.maximum).toBe(100);
  });

  // Break caught (SLICE-009, Milestone B): the standing refused or drawn on a fact the contract does not give: grounds that are not one of the four, a run that is not a boolean, or a standing the contract
  // makes optional that the guard requires (or the other way round).
  it('has the run held as a boolean and the grounds as one of the four or nothing, both required', () => {
    const standing = schemaNamed('RiderStanding');
    expect(standing.properties.holds_run_in_progress?.type).toBe('boolean');
    expect(standing.properties.suspension_grounds?.type).toEqual(['string', 'null']);
    expect(standing.required.toSorted()).toEqual(['holds_run_in_progress', 'suspension_grounds']);
    expect(schemaNamed('RiderDetail').required).toContain('standing');
  });

  // Break caught: the four grounds, or the three availability statuses, that a field offers differing from the contract's, so that a request the screen can make is one the schema refuses.
  it('offers exactly the four grounds and the three availability statuses the contract has, in its order', () => {
    expect([...RIDER_SUSPENSION_GROUNDS]).toEqual(
      document.components.schemas.RiderSuspensionGrounds?.enum,
    );
    expect([...RIDER_AVAILABILITY_STATUSES]).toEqual(
      schemaNamed('RiderAvailabilityChange').properties.status?.enum,
    );
  });
});

/**
 * The four acts of a rider's standing (SLICE-009, Milestone B, S9.18): `rider-commands.ts` names what each sends (`RIDER_STANDING_REQUESTS`), and this holds it to the contract, so that a request never
 * carries a field the schema refuses or a header the operation does not declare: **the version (`If-Match`) and no `Idempotency-Key`**. The availability names a status, and only among the three the
 * contract lists; no other act names one, and none can name a PIN, a device, a session or an officer.
 */
describe.each(Object.entries(RIDER_STANDING_REQUESTS))(
  'the request of %s and the contract',
  (id, request) => {
    const schema = document.components.schemas[request.schema];

    // Break caught: the form sending a field the schema closes on purpose, which the server refuses, or leaving one out that it requires.
    it('sends only the fields of its schema, and every field the schema requires', () => {
      if (schema === undefined) throw new Error(`The contract has no schema ${request.schema}`);
      expect(schema.additionalProperties).toBe(false);
      const properties = Object.keys(schema.properties ?? {});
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

    // Break caught: a request that can carry a PIN, a device, a session, an officer or a status where the act does not move one.
    it('has no field for a PIN, a device, a session or an officer, and names a status only when it sets one', () => {
      for (const field of request.fields) {
        expect(field).not.toMatch(/pin|device|session|created_by|approved_by|approver|maker/i);
        if (id !== 'setRiderAvailability') expect(field).not.toMatch(/status/i);
      }
    });
  },
);

/**
 * The two acts of rider onboarding (SLICE-009, S9.9): `rider-commands.ts` names what each sends (`RIDER_REQUESTS`), and this holds it to the contract, so that a request never carries a field
 * the schema refuses (a PIN, a status, an approver) or a header the operation does not declare.
 */
describe.each(Object.entries(RIDER_REQUESTS))(
  'the request of %s and the contract',
  (id, request) => {
    const schema = document.components.schemas[request.schema];

    // Break caught: the form sending a field the schema closes on purpose, which the server refuses, or leaving one out that it requires.
    it('sends only the fields of its schema, and every field the schema requires', () => {
      if (schema === undefined) throw new Error(`The contract has no schema ${request.schema}`);
      expect(schema.additionalProperties).toBe(false);
      const properties = Object.keys(schema.properties ?? {});
      for (const field of request.fields) expect(properties, field).toContain(field);
      for (const field of schema.required ?? []) expect(request.fields, field).toContain(field);
    });

    // Break caught: a command that sends a version where the operation takes a key, or a key where it takes a version.
    it('sends exactly the headers the operation declares', () => {
      expect([...request.headers].toSorted()).toEqual(headersOf(id).toSorted());
    });

    // Break caught (AC-RIDER-02): a request that can carry a PIN, a device, a status or the maker or approver of the record.
    it('has no field for a PIN, a device, a status or an officer', () => {
      for (const field of request.fields) {
        expect(field).not.toMatch(/pin|device|status|created_by|approved_by|approver|maker/i);
      }
    });
  },
);
