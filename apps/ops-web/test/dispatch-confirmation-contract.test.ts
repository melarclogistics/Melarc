import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { parse } from 'yaml';
import { describe, expect, it } from 'vitest';

import {
  ACTOR_TYPES,
  ATTEMPT_OUTCOMES,
  ATTEMPT_SPEAKERS,
  CARRY_PATHS,
  CONFIRMATION_STATES,
  CONFIRMATION_VIEWS,
  CONTACT_PURPOSES,
  CONTACT_SOURCES,
  DELIVERY_OUTCOMES,
  ESCALATION_REASONS,
  FOLLOW_UP_PURPOSES,
  EXTENSION_BLOCKERS,
  HELD_CATEGORIES,
  HELD_CUSTODY,
  HELD_ISSUES,
  HOLD_INSTRUCTION_TYPES,
  INSTRUCTION_KINDS,
  INSTRUCTION_SOURCES,
  MORNING_NOTICE_STATES,
  NOTICE_NEXT_ACTIONS,
  PAYERS,
  PAYMENT_STATES,
  PORTAL_ACCESS,
  REVIEW_REASONS,
} from '../src/platform/dispatch/confirmation-shape';

/**
 * The judges of the recipient-confirmation screens (`confirmation-shape.ts`) are a runtime check and not a second description of the wire: this reads the contract and holds each enumeration the judges
 * recognise to the one the contract has, both ways (a value the contract adds has to be decided on, here, before any screen can draw it), and the headers of each act to the operation that declares them.
 */
const CONTRACT = resolve(import.meta.dirname, '../../../contracts/openapi.yaml');

interface Schema {
  readonly type?: string | readonly string[];
  readonly required?: readonly string[];
  readonly enum?: readonly (string | null)[];
  readonly properties?: Record<string, Schema>;
  readonly items?: Schema;
  readonly $ref?: string;
  readonly allOf?: readonly Schema[];
  readonly oneOf?: readonly Schema[];
}
interface Operation {
  readonly operationId?: string;
  readonly 'x-permission'?: string;
  readonly parameters?: readonly (
    { readonly $ref?: string; readonly name?: string; readonly in?: string } | undefined
  )[];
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
const at = (name: string, ...path: string[]): Schema => {
  let node: Schema = schema(name);
  for (const step of path) {
    const next: Schema | undefined = step === '[]' ? node.items : node.properties?.[step];
    if (next === undefined) throw new Error(`No ${path.join('.')} in ${name}.`);
    node = next;
  }
  return node;
};
const values = (node: Schema): readonly string[] =>
  (node.enum ?? []).filter((value): value is string => value !== null).toSorted();
const sameAs = (listed: readonly string[], node: Schema): void => {
  expect([...listed].toSorted()).toEqual(values(node));
};

describe('the enumerations of the confirmation screens', () => {
  it('are the contract’s, both ways', () => {
    sameAs(CONFIRMATION_STATES, at('RecipientConfirmation', 'state'));
    sameAs(CONFIRMATION_VIEWS, at('QueueEntry', 'views', '[]'));
    sameAs(ATTEMPT_OUTCOMES, at('RecipientConfirmationItem', 'last_outcome'));
    sameAs(ACTOR_TYPES, at('RecipientCurrentCaller', 'actor_type'));
    sameAs(
      ATTEMPT_SPEAKERS,
      at('RecipientConfirmation', 'confirmation_attempts', '[]', 'agreed_by'),
    );
    sameAs(PAYERS, at('MaskedDeliveryCard', 'payer'));
    sameAs(PAYMENT_STATES, at('MaskedDeliveryCard', 'payment_state'));
    sameAs(CARRY_PATHS, at('RecipientDeliveryDay', 'carry_paths', '[]'));
    sameAs(MORNING_NOTICE_STATES, at('MorningNotice', 'state'));
    sameAs(HELD_CATEGORIES, at('HeldParcel', 'category'));
    sameAs(HELD_ISSUES, at('HeldParcel', 'issue'));
    sameAs(HELD_CUSTODY, at('HeldParcel', 'custody'));
    sameAs(EXTENSION_BLOCKERS, at('HeldParcel', 'extension_offer', 'blocked_by'));
    sameAs(REVIEW_REASONS, at('HeldParcel', 'senior_review', 'reason_code'));
    sameAs(FOLLOW_UP_PURPOSES, at('HeldParcel', 'follow_up', 'purpose'));
    sameAs(INSTRUCTION_SOURCES, at('HeldParcel', 'instruction', 'source'));
    sameAs(ESCALATION_REASONS, at('RecipientConfirmationEscalation', 'reason_code'));
    sameAs(CONTACT_PURPOSES, at('OrderContact', 'purpose'));
    sameAs(CONTACT_SOURCES, at('OrderContact', 'source'));
    sameAs(INSTRUCTION_KINDS, at('OrderContactException', 'instructions', '[]', 'kind'));
    sameAs(HOLD_INSTRUCTION_TYPES, at('OrderContactException', 'hold_instructions', '[]', 'type'));
    sameAs(
      DELIVERY_OUTCOMES,
      at('OrderContactException', 'notices', '[]', 'deliveries', '[]', 'outcome'),
    );
    sameAs(PORTAL_ACCESS, at('OrderContactException', 'notices', '[]', 'portal_access'));
    sameAs(NOTICE_NEXT_ACTIONS, at('OrderContactException', 'notices', '[]', 'next_action'));
  });
});

describe('the headers and keys of each act', () => {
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

  // Break caught: a header sent that the operation does not declare (a key on a claim), or one the operation needs left out (a version on a correction).
  it('send a key where the operation declares one and a version only where it declares one', () => {
    const withKey = [
      'recordConfirmationAttempt',
      'sendPreDeliverySms',
      'addOrderContact',
      'recordContactInstruction',
      'recordHoldFollowUp',
      'decideHoldExtension',
      'reinstateRefusedConfirmation',
      'escalateRecipientConfirmation',
    ];
    for (const id of withKey) expect(headers(id), id).toEqual(['IdempotencyKey']);
    for (const id of ['claimRecipientCall', 'confirmOrderContact', 'endOrderContact', 'getOrder'])
      expect(headers(id), id).toEqual([]);
    expect(headers('correctOrderRecipient')).toEqual(['IdempotencyKey', 'IfMatch']);
  });

  // Break caught: a screen offering an act under the wrong key, which hides what the officer may do or shows what they may not.
  it('are behind the keys the pages ask for', () => {
    const permission = (id: string): string | undefined => operation(id).op['x-permission'];
    expect(permission('listRecipientConfirmations')).toBe('dispatch.read');
    expect(permission('listHeldParcels')).toBe('dispatch.read');
    expect(permission('getOrderContactException')).toBe('delivery.read');
    expect(permission('getOrder')).toBe('pricing.read');
    expect(permission('correctOrderRecipient')).toBe('hub.intake.itemize');
    for (const id of [
      'recordConfirmationAttempt',
      'claimRecipientCall',
      'sendPreDeliverySms',
      'addOrderContact',
      'confirmOrderContact',
      'endOrderContact',
      'recordContactInstruction',
      'recordHoldFollowUp',
      'decideHoldExtension',
      'reinstateRefusedConfirmation',
      'escalateRecipientConfirmation',
    ]) {
      expect(permission(id), id).toBe('dispatch.recipient_confirmation.work');
    }
  });
});

/**
 * **A call that reached the recipient and agreed nothing** (Batch 11, finding 01) is the contract's `reschedule` that names no day: the form sends the version, the outcome and the note, and the
 * record tells each call's day as a day or as none. This holds the screen's request and its reading of the history to the contract, so that a contract that began to require the day, or to drop it from the
 * record, fails here and not on an officer's screen.
 */
describe('the call that agreed nothing', () => {
  // Break caught: the contract requiring more of a call than the form sends (a day, a reason, an agreement), which would refuse every call that agreed nothing.
  it('is a call the contract takes: the version and the outcome are all it requires, and a day is carried on a reschedule alone', () => {
    expect([...(schema('ConfirmationAttempt').required ?? [])].toSorted()).toEqual([
      'contact_version',
      'outcome',
    ]);
    const attempt = schema('ConfirmationAttempt').properties ?? {};
    expect(Object.keys(attempt)).toEqual(
      expect.arrayContaining(['contact_version', 'outcome', 'note', 'requested_date']),
    );
    expect(values(at('ConfirmationAttempt', 'outcome'))).toContain('reschedule');
  });

  // Break caught: the record's day of a call becoming required or dropped, so that "a reschedule with no day" could no longer be read from it.
  it('is read from the record by its outcome and by a day that can be none', () => {
    const calls = at('RecipientConfirmation', 'confirmation_attempts', '[]');
    expect(calls.required ?? []).not.toContain('requested_date');
    const day = calls.properties?.requested_date;
    expect(day?.type).toEqual(['string', 'null']);
    expect(values(at('RecipientConfirmation', 'confirmation_attempts', '[]', 'outcome'))).toContain(
      'reschedule',
    );
  });

  // Break caught: the record's `held_for_arrangement` (Batch 12, finding A) becoming required, or taking another type or a value other than `true`, so that the offer of the follow-up call (`callOfferOf`)
  // could no longer be read from the record as the judge reads it (`true` is told, absent is false).
  it('tells a hold that names nothing by one optional field that is only ever true', () => {
    const field = at('RecipientConfirmation', 'held_for_arrangement');
    expect(field.type).toBe('boolean');
    expect(field.enum).toEqual([true]);
    expect(at('RecipientConfirmation').required ?? []).not.toContain('held_for_arrangement');
  });
});
