import { readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

import { parse } from 'yaml';
import { describe, expect, it } from 'vitest';

import { ANY_SIGNED_IN_SESSION, SIGNED_IN_ROUTES } from '../src/app/navigation/route-registry';
import { REASONS_OF_PARTY } from '../src/app/pages/dispatch/order-day/commitment-form-model';
import {
  COMMITMENT_PARTIES,
  COMMITMENT_REASONS,
  parseCommitmentList,
  parseRevised,
  REVISION_PARTIES,
  REVISION_REASONS,
} from '../src/platform/dispatch/commitment-shape';
import {
  COMMITMENT_RULES,
  DAY_PRICE_REQUEST,
  DAY_PRICE_RULES,
} from '../src/platform/problem/commitment-copy';
import { listBody, promise, revisedBody } from '../src/test-support/commitment-data';

/**
 * The judges and the form of the screen of an order's promised days (SLICE-002, E5, R8) are a runtime check and not a second description of the wire: the types are the generated ones. This reads the contract
 * and holds each of them to it, both ways (a value or a member the contract adds has to be decided on, here, before any screen can draw it): **every enumeration, every member a promise must have, the
 * pairing of a reason with the party that owns it, the key and the headers of each operation, the rules a refusal can name** (against the API's own table and the database's last definition of the verdict, so
 * that a rule that is added is worded before it is told as "something new"), **and that the page never calls the bulk operation or offers a time of day**.
 */
const ROOT = resolve(import.meta.dirname, '../../..');
const CONTRACT = resolve(ROOT, 'contracts/openapi.yaml');
const API_SERVICE = resolve(ROOT, 'apps/api/src/dispatch/delivery-commitments.service.ts');
const MIGRATIONS = resolve(ROOT, 'apps/api/migrations');
const TERMS_SERVICE = resolve(ROOT, 'apps/api/src/hub/order-terms-changes.service.ts');

interface Schema {
  readonly enum?: readonly (string | null)[];
  readonly additionalProperties?: boolean;
  readonly required?: readonly string[];
  readonly properties?: Record<string, Schema>;
  readonly items?: Schema;
}
interface Operation {
  readonly operationId?: string;
  readonly 'x-permission'?: string;
  readonly description?: string;
  readonly parameters?: readonly ({ readonly $ref?: string } | undefined)[];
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
const values = (node: Schema | undefined): readonly string[] =>
  (node?.enum ?? []).filter((value): value is string => value !== null).toSorted();
const sameAs = (listed: readonly string[], node: Schema | undefined): void => {
  expect([...listed].toSorted()).toEqual(values(node));
};
const operation = (id: string): { readonly path: string; readonly op: Operation } => {
  for (const [path, item] of Object.entries(document.paths)) {
    for (const op of Object.values(item)) {
      if (typeof op === 'object' && op.operationId === id) return { path, op };
    }
  }
  throw new Error(`The contract has no operation ${id}.`);
};
const headers = (id: string): string[] =>
  (operation(id).op.parameters ?? [])
    .flatMap((parameter) =>
      parameter?.$ref === undefined ? [] : [parameter.$ref.split('/').pop() ?? ''],
    )
    .filter((name) => /Idempotency|IfMatch/.test(name))
    .toSorted();

describe('the enumerations of the screen of an order’s promised days', () => {
  // Break caught: a reason or a party the contract has that no screen has decided how to tell (a history that hides it, or draws it as an unknown), or one the screen tells that the contract does not have.
  it('are the contract’s, both ways', () => {
    sameAs(COMMITMENT_REASONS, schema('DeliveryCommitment').properties?.change_reason_code);
    sameAs(COMMITMENT_PARTIES, schema('DeliveryCommitment').properties?.requested_by_party);
    sameAs(REVISION_REASONS, schema('DeliveryCommitmentRevision').properties?.change_reason_code);
    sameAs(REVISION_PARTIES, schema('DeliveryCommitmentRevision').properties?.requested_by_party);
  });

  // Break caught: a judge that requires fewer members than the contract does (a promise with no `superseded_at` taken for the one in force) or more (a screen that refuses what the API gives).
  it('and every member the contract requires of an answer is one the judge requires, member by member', () => {
    const required = (name: string) => [...(schema(name).required ?? [])].toSorted();
    const without = (body: Record<string, unknown>, member: string): Record<string, unknown> =>
      Object.fromEntries(Object.entries(body).filter(([name]) => name !== member));
    // The answers the tests are made of have the contract's members and no other (so that a fixture is true to the contract), and the contract has none that is optional.
    expect(Object.keys(promise()).toSorted()).toEqual(required('DeliveryCommitment'));
    expect(Object.keys(schema('DeliveryCommitment').properties ?? {}).toSorted()).toEqual(
      required('DeliveryCommitment'),
    );
    expect(Object.keys(listBody([])).toSorted()).toEqual(required('DeliveryCommitmentList'));
    expect(Object.keys(revisedBody()).toSorted()).toEqual(required('DeliveryCommitmentRevised'));
    // Each member the contract requires, taken away, makes the answer one the judge refuses.
    for (const member of required('DeliveryCommitment')) {
      expect(parseCommitmentList(listBody([without(promise(), member)])), member).toBeUndefined();
    }
    for (const member of required('DeliveryCommitmentList')) {
      expect(parseCommitmentList(without(listBody([promise()]), member)), member).toBeUndefined();
    }
    for (const member of required('DeliveryCommitmentRevised')) {
      expect(parseRevised(without(revisedBody(), member)), member).toBeUndefined();
    }
    // And the whole answer, with every member, is read.
    expect(parseCommitmentList(listBody([promise()]))).toBeDefined();
    expect(parseRevised(revisedBody())).toBeDefined();
  });

  // Break caught: a time of day sent with a day. The revision has a day, the party and the reason, and the contract has no member for an hour, a window or a slot: Melarc offers none (the owner, 16 December 2026).
  it('send a day, who asked and why, and no member that could be a time of day', () => {
    const body = schema('DeliveryCommitmentRevision');
    expect(Object.keys(body.properties ?? {}).toSorted()).toEqual([
      'change_reason_code',
      'committed_date',
      'requested_by_party',
    ]);
    expect([...(body.required ?? [])].toSorted()).toEqual(['committed_date', 'requested_by_party']);
    expect(Object.keys(body.properties ?? {}).join(' ')).not.toMatch(/time|window|slot|start|end/i);
  });
});

describe('the pairing of a reason with the party that owns it', () => {
  // Break caught: a reason offered to a party that does not own it, which the API refuses as `reason_party` after the officer believed the form was right.
  it('is the contract’s, in its own words, and covers every reason an officer may state', () => {
    const description = operation('reviseDeliveryCommitment').op.description ?? '';
    expect(description).toMatch(
      /`CUSTOMER_DEFERRED` is the recipient's, `SENDER_SCHEDULED` the sender's, `CORRIDOR_SCHEDULE` and `MELARC_DELAY` Melarc's/,
    );
    expect(description).toMatch(/`CONTACT_UNSUCCESSFUL` is the system's alone/);
    expect(REASONS_OF_PARTY).toEqual({
      RECIPIENT: ['CUSTOMER_DEFERRED'],
      SENDER: ['SENDER_SCHEDULED'],
      MELARC: ['CORRIDOR_SCHEDULE', 'MELARC_DELAY'],
    });
    expect(Object.values(REASONS_OF_PARTY).flat().toSorted()).toEqual(
      [...REVISION_REASONS].toSorted(),
    );
    expect(Object.keys(REASONS_OF_PARTY).toSorted()).toEqual([...REVISION_PARTIES].toSorted());
  });
});

describe('the key and the headers of each operation', () => {
  // Break caught: a header sent that the operation does not declare (a version on a read), or one the operation needs left out (the list's version on the revision).
  it('are a key and the list’s version on the revision and nothing on the read', () => {
    expect(headers('reviseDeliveryCommitment')).toEqual(['IdempotencyKey', 'IfMatch']);
    expect(headers('listDeliveryCommitments')).toEqual([]);
  });

  // Break caught: the page offered under the wrong key, which hides the history from an officer who may read it or shows the act to one who may not.
  it('are behind the keys the page asks for', () => {
    expect(operation('listDeliveryCommitments').op['x-permission']).toBe('delivery.read');
    expect(operation('reviseDeliveryCommitment').op['x-permission']).toBe(
      'delivery.commitment.revise',
    );
  });

  it('reads the history at the plural path and revises at the singular one, as the contract spells them', () => {
    expect(operation('listDeliveryCommitments').path).toBe('/orders/{id}/delivery-commitments');
    expect(operation('reviseDeliveryCommitment').path).toBe('/orders/{id}/delivery-commitment');
  });

  // Break caught: the page behind another key than the read it is for, so that it opens for one who may not read it or is closed to one who may.
  it('puts the page behind the key of the read that is its point', () => {
    const route = SIGNED_IN_ROUTES.find((each) => each.path === '/orders/:id/delivery-commitment');
    expect(route, 'the route of the page').toBeDefined();
    expect(
      route === undefined || route.access === ANY_SIGNED_IN_SESSION
        ? undefined
        : route.access.permission,
    ).toBe(operation('listDeliveryCommitments').op['x-permission']);
    expect(route?.menu).toBeNull();
  });
});

/** The text of the last migration that defines a function, from its `CREATE` to the end of its body: the definition the database runs now. */
function lastDefinitionOf(name: string): string {
  const files = readdirSync(MIGRATIONS)
    .filter((file) => /^\d{4}_.*\.sql$/.test(file))
    .toSorted();
  for (const file of files.toReversed()) {
    const text = readFileSync(join(MIGRATIONS, file), 'utf8');
    const start = /CREATE (?:OR REPLACE )?FUNCTION melarc\.NAME\(/.source.replace('NAME', name);
    const at = text.search(new RegExp(start));
    if (at < 0) continue;
    const opener = text.indexOf('$$', at);
    const closer = text.indexOf('$$', opener + 2);
    return text.slice(at, closer + 2);
  }
  throw new Error(`No migration defines melarc.${name}.`);
}

describe('the rules a refusal of a revision can name', () => {
  const service = readFileSync(API_SERVICE, 'utf8');
  const apiTable = /NEXT_ACTION_OF_RULE[^=]*=\s*\{([\s\S]*?)\n\};/.exec(service)?.[1] ?? '';
  const named = (text: string, pattern: RegExp): string[] =>
    [...text.matchAll(pattern)].map((match) => match[1] ?? '');

  // Break caught: a rule the API names for a refusal that this page has no words and no next act for, which would tell an officer "something new" where the contract has a reason (the Batch 5 review's finding of a rule the screen had no words for).
  it('are every rule of the API’s table of next acts, which this page words', () => {
    const rules = named(apiTable, /^\s*([a-z_]+):/gm);
    expect(rules.length).toBeGreaterThanOrEqual(13);
    for (const rule of rules) expect(Object.keys(COMMITMENT_RULES), rule).toContain(rule);
  });

  // Break caught: the rules the database judges a day by, as it judges them now (the last definition of `reschedule_judgement` and of the revision), left without words, or words kept for a rule that no longer exists.
  it('and every rule the database’s last definitions of the verdict and of the revision can refuse with', () => {
    const verdict = lastDefinitionOf('reschedule_judgement');
    const revision = lastDefinitionOf('revise_delivery_commitment');
    const fromVerdict = named(verdict, /RETURN '([a-z_]+)'/g);
    const fromRevision = named(revision, /HINT = 'rule=([a-z_]+)'/g);
    const fromService = named(service, /rule: '([a-z_]+)'/g);
    // A parcel that is not there is told by its code (NOT_FOUND), as every missing record is.
    const refusals = new Set(
      [...fromVerdict, ...fromRevision, ...fromService].filter((rule) => rule !== 'no_order'),
    );
    expect(refusals.size).toBeGreaterThanOrEqual(15);
    expect([...refusals].toSorted()).toEqual(Object.keys(COMMITMENT_RULES).toSorted());
  });
});

describe('the request for a day that changes the price (B10-02)', () => {
  const service = readFileSync(TERMS_SERVICE, 'utf8');
  const request = schema('OrderTermsChangeRequest');
  const named = (text: string, pattern: RegExp): string[] =>
    [...text.matchAll(pattern)].map((match) => match[1] ?? '');

  // Break caught: a request for a day built from a shape the contract does not have (another member, no note, a place beside the day), which the server refuses as `one_change_at_a_time` or by its note after the
  // officer has filled in the review.
  it('is the contract’s own request: a day, who asked and why from the same lists as the revision, a required note, and a place that is never sent with them', () => {
    expect(request.additionalProperties).toBe(false);
    expect([...(request.required ?? [])]).toEqual(['note']);
    const properties = request.properties ?? {};
    expect(Object.keys(properties).toSorted()).toEqual([
      'change_reason_code',
      'committed_date',
      'destination_zone_authorization',
      'location',
      'note',
      'requested_by_party',
    ]);
    // The day's reason and party are the revision's own: one pairing, one list, whichever way the day is asked for.
    sameAs(REVISION_REASONS, properties.change_reason_code);
    sameAs(REVISION_PARTIES, properties.requested_by_party);
    // The description says that it is a place or a day, one of the two.
    expect((request as { description?: string }).description ?? '').toMatch(/one of the two/);
  });

  // Break caught: the keys the page asks of a session that are not the ones the API asks (a button for an officer the server refuses after the note was written, or none for one it admits).
  it('is behind the keys the page asks of the session, and takes the order’s own version and a key', () => {
    expect(headers('requestOrderTermsChange')).toEqual(['IdempotencyKey', 'IfMatch']);
    expect(operation('requestOrderTermsChange').op['x-permission']).toBe('hub.intake.itemize');
    expect(operation('getOrder').op['x-permission']).toBe('pricing.read');
    // A day is classified as a repricing, whose maker holds the key of repricing (the server's own table of makers and the plan of a day).
    expect(service).toMatch(/MAKER_KEY = \{[^}]*REPRICE: 'pricing\.reprice\.request'/s);
    expect(service).toMatch(/if \(newDay !== null\) \{[\s\S]*?kind: 'REPRICE'/);
    const page = readFileSync(
      resolve(import.meta.dirname, '../src/app/pages/dispatch/order-day/MoveDaySection.tsx'),
      'utf8',
    );
    for (const key of ['hub.intake.itemize', 'pricing.reprice.request', 'pricing.read']) {
      expect(page, key).toContain(`holds('${key}')`);
    }
  });

  // Break caught: the day's words kept under an operation the contract does not have, so that no refusal is ever worded by them.
  it('is worded under the contract’s operation, told for the day', () => {
    const [operationId, suffix] = DAY_PRICE_REQUEST.split(':');
    expect(operation(operationId ?? '').op.operationId).toBe('requestOrderTermsChange');
    expect(suffix).toBe('day');
  });

  // Break caught: a rule the API or the database can name for a request of a day that this page has no words for, told as "something new"; or words kept for a rule that no day can raise.
  it('words every rule a day can be refused with, as the API and the database name them, and no other', () => {
    const lastGuard = lastDefinitionOf('order_terms_change_guard');
    // The part of the guard that judges a request (an insert), which ends where the decision's begins.
    const insert = lastGuard.slice(0, lastGuard.indexOf('-- A decision:'));
    const request = lastDefinitionOf('request_order_terms_change');
    const fromDatabase = named(`${insert}\n${request}`, /HINT = 'rule=([a-z_]+)'/g);
    const fromService = [
      ...named(service, /conflict\(\s*'([a-z_]+)'/g),
      ...named(service, /invalid\('[^']*',\s*'([a-z_]+)'\)/g),
    ];
    // What only a request for an address can raise (the day has none of an address, a zone or a route), and what only a decision raises (this is the request).
    const ONLY_FOR_AN_ADDRESS = [
      'address',
      'enum',
      'invalid',
      'kind_mismatch',
      'no_change',
      'no_route_change',
      'zone_resolved',
      'zone_not_available',
      // The decision's: a change already decided, the terms a checker read that moved.
      'already_decided',
      'terms_changed',
    ];
    // What the page never causes: a day always comes with the one day, its party and its reason, which the form completes before the review opens.
    const NEVER_CAUSED_BY_THE_PAGE = ['one_change_at_a_time', 'required'];
    // What only the record of the recipient's agreement raises (`recordOrderTermsAgreement`, which the same service holds, the owner's decision 1 of 22 December 2026): a change that raises no share, and an amount that is not the share.
    const ONLY_THE_RECORD_OF_AN_AGREEMENT = ['agreement_not_needed', 'amount'];
    const reachable = new Set(
      [...fromDatabase, ...fromService].filter(
        (rule) =>
          !ONLY_FOR_AN_ADDRESS.includes(rule) &&
          !NEVER_CAUSED_BY_THE_PAGE.includes(rule) &&
          !ONLY_THE_RECORD_OF_AN_AGREEMENT.includes(rule),
      ),
    );
    expect(reachable.size).toBeGreaterThanOrEqual(8);
    expect([...reachable].toSorted()).toEqual(Object.keys(DAY_PRICE_RULES).toSorted());
  });
});

describe('what the page never does', () => {
  /** Only code counts: the prose of a comment says "is never called". */
  const code = (text: string) =>
    text.replaceAll(/\/\*[\s\S]*?\*\//g, '').replaceAll(/^\s*\/\/.*$/gm, '');
  const sourcesOfThePage = (): string[] => {
    const page = resolve(import.meta.dirname, '../src/app/pages/dispatch/order-day');
    const platform = resolve(import.meta.dirname, '../src/platform/dispatch');
    const copy = resolve(import.meta.dirname, '../src/platform/problem/commitment-copy.ts');
    return [
      ...readdirSync(page)
        .filter((name) => /^(?:DeliveryCommitment|MoveDay|commitment-)/.test(name))
        .filter((name) => /\.(ts|tsx)$/.test(name) && !name.includes('.test.'))
        .map((name) => join(page, name)),
      ...readdirSync(platform)
        .filter((name) => /^(?:commitment-|use-commitment-)/.test(name) && !name.includes('.test.'))
        .map((name) => join(platform, name)),
      copy,
    ];
  };

  // Break caught: a bulk screen or adapter that no selection of orders carrying each one's version can feed (the brief's gap): the operation and its path are named in no code of the page.
  it('calls the bulk revision: no code of the page or its commands names the operation or its path', () => {
    const files = sourcesOfThePage();
    expect(files.length).toBeGreaterThanOrEqual(6);
    for (const file of files) {
      expect(code(readFileSync(file, 'utf8')), file).not.toMatch(
        /reviseDeliveryCommitments|delivery-commitment-revisions/,
      );
    }
  });

  // Break caught: an hour, a window or a slot offered beside the day: the revision's body has none, and a field for one would only be a promise the contract does not keep.
  it('offers a time of day: no code of the page has a field or a member for one', () => {
    for (const file of sourcesOfThePage()) {
      expect(code(readFileSync(file, 'utf8')), file).not.toMatch(
        /type="time"|committed_window|window_start|window_end|preferred_time|time_slot/,
      );
    }
  });
});
