import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { parse } from 'yaml';
import { describe, expect, it } from 'vitest';

import { SIGNED_IN_ROUTES } from '../src/app/navigation/route-registry';
import {
  QUEUE_CHANGING_ACTS,
  QUEUE_NEUTRAL_CALLS,
} from '../src/platform/queue-summary/queue-changing-acts';
import {
  LOCATION_AGREEMENT_OPTIONAL,
  LOCATION_AGREEMENT_REQUIRED,
  LOCATION_AGREERS,
  LOCATION_ANSWERS,
  LOCATION_CHANGE_OPTIONAL,
  LOCATION_CHANGE_REQUIRED,
  LOCATION_DECIDERS,
  LOCATION_DECISIONS,
  LOCATION_NOTE_MAX,
  LOCATION_NOTE_MIN,
  LOCATION_RECORDERS,
  LOCATION_REQUESTERS,
} from '../src/platform/dispatch/location-shape';
import { LOCATION_COPY, LOCATION_RULES } from '../src/platform/problem/location-copy';

/**
 * The judges of the screen of an order's changed place (`location-shape.ts`) are a runtime check and not a second description of the wire: this reads the contract and holds each to it, both ways. Every
 * enumeration the judge recognises is the contract's (a value the contract adds has to be decided on, here, before any screen can draw it); every member the contract requires is one the judge requires and
 * every member it has is one the judge reads or leaves out on purpose; the headers and the key of each operation are the operation's own; the screen opens behind the key of the read; and the rules the
 * API stops an acceptance with are rules the screen has words for.
 */
const CONTRACT = resolve(import.meta.dirname, '../../../contracts/openapi.yaml');
const API_SERVICE = resolve(
  import.meta.dirname,
  '../../api/src/dispatch/location-changes.service.ts',
);
const PATH = '/orders/{id}/delivery-location-change';

interface Schema {
  readonly type?: string | readonly string[];
  readonly enum?: readonly (string | null)[];
  readonly required?: readonly string[];
  readonly properties?: Record<string, Schema>;
  readonly additionalProperties?: boolean;
  readonly minLength?: number;
  readonly maxLength?: number;
}
interface Operation {
  readonly operationId?: string;
  readonly 'x-permission'?: string;
  readonly parameters?: readonly ({ readonly $ref?: string } | undefined)[];
  readonly responses?: Record<string, { readonly headers?: Record<string, unknown> } | undefined>;
}
const document = parse(readFileSync(CONTRACT, 'utf8')) as {
  components: { schemas: Record<string, Schema> };
  paths: Record<string, Record<string, Operation>>;
};

const schema = (name: string): Schema => {
  const found = document.components.schemas[name];
  if (found === undefined) throw new Error(`The contract has no schema ${name}.`);
  return found;
};
const member = (parent: Schema, name: string): Schema => {
  const found = parent.properties?.[name];
  if (found === undefined) throw new Error(`No member ${name}.`);
  return found;
};
const values = (node: Schema): readonly string[] =>
  (node.enum ?? []).filter((value): value is string => value !== null).toSorted();
const sameAs = (listed: readonly string[], node: Schema): void => {
  expect(node.enum, 'the contract has no enumeration here').toBeDefined();
  expect([...listed].toSorted()).toEqual(values(node));
};
const names = (parent: Schema): string[] => Object.keys(parent.properties ?? {}).toSorted();

const operation = (verb: 'get' | 'put'): Operation => {
  const found = document.paths[PATH]?.[verb];
  if (found === undefined) throw new Error(`The contract has no ${verb} at ${PATH}.`);
  return found;
};
const headersOf = (op: Operation): string[] =>
  (op.parameters ?? [])
    .flatMap((parameter) =>
      parameter?.$ref === undefined ? [] : [parameter.$ref.split('/').pop() ?? ''],
    )
    .filter((name) => /Idempotency|IfMatch/.test(name))
    .toSorted();

describe('the enumerations of the screen of a changed place', () => {
  const change = schema('DeliveryLocationChange');
  // Break caught: a value the contract adds that the judge does not know (drawn in no words, or refused whole), or one the judge knows that the contract does not have.
  it('are the contract’s, both ways', () => {
    sameAs(LOCATION_REQUESTERS, member(change, 'requested_by'));
    sameAs(LOCATION_RECORDERS, member(change, 'recorded_by_type'));
    sameAs(LOCATION_AGREERS, member(member(change, 'agreement'), 'agreed_by'));
    sameAs(LOCATION_DECISIONS, member(change, 'decision'));
    sameAs(LOCATION_DECIDERS, member(change, 'decided_by_type'));
    sameAs(LOCATION_ANSWERS, member(schema('DeliveryLocationDecision'), 'decision'));
  });
});

describe('the members of the answers of the screen of a changed place', () => {
  // Break caught: a member the contract requires that the judge lets pass when it is missing (an answer that is not the API's drawn with a blank), or one the contract added that nobody decided on.
  it('are the ones the judge requires, and every one the contract has is read or left out on purpose', () => {
    const change = schema('DeliveryLocationChange');
    expect(change.additionalProperties).toBe(false);
    expect([...(change.required ?? [])].toSorted()).toEqual(
      [...LOCATION_CHANGE_REQUIRED].toSorted(),
    );
    expect(names(change)).toEqual(
      [...LOCATION_CHANGE_REQUIRED, ...LOCATION_CHANGE_OPTIONAL].toSorted(),
    );
    const agreement = member(change, 'agreement');
    expect([...(agreement.required ?? [])].toSorted()).toEqual(
      [...LOCATION_AGREEMENT_REQUIRED].toSorted(),
    );
    expect(names(agreement)).toEqual(
      [...LOCATION_AGREEMENT_REQUIRED, ...LOCATION_AGREEMENT_OPTIONAL].toSorted(),
    );
    // A place is its address and, where there is one, the landmark; the contract lets it carry more, and the judge reads those two.
    for (const place of ['original', 'requested']) {
      const node = member(change, place);
      expect(node.required).toEqual(['address']);
      expect(names(node)).toEqual(['address', 'landmark']);
    }
    expect(schema('DeliveryLocationChangeList').required).toEqual(['items']);
    expect([...(schema('DeliveryLocationDecided').required ?? [])].toSorted()).toEqual([
      'confirmation_state',
      'request',
    ]);
  });

  // Break caught: the note of a decline allowed to be longer or shorter than the contract takes it, so that a note the contract refuses is sent.
  it('give a note of a decline the length the contract gives it', () => {
    const decision = schema('DeliveryLocationDecision');
    expect([...(decision.required ?? [])].toSorted()).toEqual(['decision', 'request_id']);
    expect(names(decision)).toEqual(['decision', 'note', 'request_id']);
    expect(member(decision, 'note').minLength).toBe(LOCATION_NOTE_MIN);
    expect(member(decision, 'note').maxLength).toBe(LOCATION_NOTE_MAX);
  });
});

describe('the headers and the key of each operation of the screen', () => {
  // Break caught: a header sent that the operation does not declare, or one it declares left out: the read sends none, the decision a key and the version of the list.
  it('send a key and a version only where the operation declares them', () => {
    expect(operation('get').operationId).toBe('listDeliveryLocationChanges');
    expect(operation('put').operationId).toBe('decideDeliveryLocationChange');
    expect(headersOf(operation('get'))).toEqual([]);
    expect(headersOf(operation('put'))).toEqual(['IdempotencyKey', 'IfMatch']);
  });

  // Break caught: the version of the list not given by the list, so that a decision would be sent on a version no read ever gave.
  it('give the version of the list in the `ETag` of the read, and none in the answer of the decision', () => {
    expect(Object.keys(operation('get').responses?.['200']?.headers ?? {})).toEqual(['ETag']);
    expect(operation('put').responses?.['200']?.headers).toBeUndefined();
  });

  // Break caught: a screen offered under the wrong key, which hides what the officer may do or shows what they may not.
  it('are behind the keys the screen asks for', () => {
    expect(operation('get')['x-permission']).toBe('dispatch.read');
    expect(operation('put')['x-permission']).toBe('dispatch.recipient_confirmation.work');
  });

  it('is a screen that opens for the key of its read', () => {
    const route = SIGNED_IN_ROUTES.find(
      (each) => each.path === '/orders/:id/delivery-location-change',
    );
    expect(route, 'the screen has no route').toBeDefined();
    expect(typeof route?.access === 'object' ? route.access.permission : undefined).toBe(
      operation('get')['x-permission'],
    );
    expect(route?.menu).toBeNull();
  });

  // Break caught: a decision that moves the places an officer reads, left out of the table of acts that can change a queue: nobody would decide whether the menu reads again.
  it('is an act the table of queue-changing acts has decided on', () => {
    const decided = [...QUEUE_CHANGING_ACTS, ...QUEUE_NEUTRAL_CALLS].find(
      (each) => each.operation === 'decideDeliveryLocationChange',
    );
    expect(decided).toMatchObject({ method: 'PUT', path: PATH });
  });
});

describe('the rules the API stops an acceptance with', () => {
  /** The rules of the API's table of next acts (`NEXT_ACTION_OF_BLOCKER`), read from its source: a rule it adds is one this screen needs words for. */
  const rulesOfTheApi = (): string[] => {
    const text = readFileSync(API_SERVICE, 'utf8');
    const table = /NEXT_ACTION_OF_BLOCKER[^=]*=\s*\{([^}]*)\}/.exec(text)?.[1] ?? '';
    return [...table.matchAll(/^\s*([a-z_]+):/gm)].map((found) => found[1] ?? '').toSorted();
  };

  // Break caught: a rule the API can refuse an acceptance with that the screen has no words for, so that an officer is told a refusal with a reason as a failure to save.
  it('have words here, each, and so do the two moments that have passed', () => {
    const api = rulesOfTheApi();
    expect(api.length, 'the rules of the API were not found').toBeGreaterThanOrEqual(7);
    for (const rule of api) expect(LOCATION_RULES, rule).toContain(rule);
    expect([...LOCATION_RULES].toSorted()).toEqual(
      [...api, 'etag_mismatch', 'already_decided'].toSorted(),
    );
    for (const rule of LOCATION_RULES) {
      expect(
        LOCATION_COPY.some((entry) => entry.context === rule && entry.code === 'STATE_CONFLICT'),
        rule,
      ).toBe(true);
    }
  });
});
