import { readFileSync } from 'node:fs';

import { parse } from 'yaml';
import { describe, expect, it } from 'vitest';

import { ContractValidator, type RequestParts, type ResponseParts } from './contract-validator.js';
import { isJsonObject, type JsonObject } from './json.js';
import { locateContract } from './locate-contract.js';

/**
 * SLICE-008, Milestone A (contract 5.125.0, the Product Owner's approval of 29 November 2026): the request that creates a vendor says
 * what the record needs, two reads of an application exist under the key that reads an account, the decision is made on the version
 * read, and an account says its organisation's standing apart from its own. Read off the real contracts/openapi.yaml and judged by the
 * validator that will enforce it.
 */
const CONTRACT = parse(readFileSync(locateContract(import.meta.dirname), 'utf8')) as JsonObject;
const validator = new ContractValidator(CONTRACT);
const UUID = '0190d7c2-7a3e-7c1e-9d2a-3f4b5c6d7e8f';
const OTHER_UUID = '0190d7c2-7a3e-7c1e-9d2a-3f4b5c6d7e90';

function operation(id: string): JsonObject {
  for (const item of Object.values(CONTRACT.paths as JsonObject)) {
    if (!isJsonObject(item)) continue;
    for (const candidate of Object.values(item)) {
      if (isJsonObject(candidate) && candidate.operationId === id) return candidate;
    }
  }
  throw new Error(`No operation ${id}`);
}
const schema = (name: string): JsonObject =>
  ((CONTRACT.components as JsonObject).schemas as JsonObject)[name] as JsonObject;
const property = (name: string, field: string): JsonObject =>
  (schema(name).properties as JsonObject)[field] as JsonObject;
const codes = (id: string): string[] => operation(id)['x-error-codes'] as string[];
const flat = (text: unknown): string => String(text).replaceAll(/\s+/g, ' ');

const request = (overrides: Partial<RequestParts>): RequestParts => ({
  params: {},
  query: {},
  headers: {},
  body: undefined,
  hasBody: true,
  ...overrides,
});
const response = (overrides: Partial<ResponseParts>): ResponseParts => ({
  status: 200,
  body: undefined,
  headers: {},
  ...overrides,
});

describe('createVendorOrganization: the two requirements of the request', () => {
  const create = (body: unknown) =>
    validator.validateRequest(
      'createVendorOrganization',
      request({ headers: { 'idempotency-key': 'key-1' }, body }),
    );
  const GOOD = {
    responsible_hub_id: UUID,
    legal_name: 'Asante Fabrics Ltd',
    contact_phone: '+233241234567',
    recovery_email: 'owner@asante.example',
  };
  const without = (...keys: string[]): JsonObject =>
    Object.fromEntries(Object.entries(GOOD).filter(([key]) => !keys.includes(key)));

  // Break caught: a pair of the request that the schema no longer asks for, so that the database's check is what answers.
  it('accepts a business phone with a setup-link email, and a business email with a setup-link phone', () => {
    expect(create(GOOD)).toEqual([]);
    expect(
      create({
        responsible_hub_id: UUID,
        legal_name: 'Kofi Traders',
        trading_name: 'Kofi',
        contact_email: 'kofi@traders.example',
        recovery_phone: '+233201234567',
      }),
    ).toEqual([]);
    expect(
      create({ ...GOOD, contact_email: 'a@b.example', recovery_phone: '+233201234567' }),
    ).toEqual([]);
  });

  /** What a refusal says: the places named and the rule, sorted. */
  const said = (
    problems: readonly { readonly pointer: string; readonly rule: string }[],
  ): string[] => problems.map((problem) => `${problem.pointer}:${problem.rule}`).toSorted();

  // Break caught: the business contact required of neither phone nor email, or satisfied by the setup-link pair; or a refusal that does not say which members could be given.
  it('requires at least one business contact, names both members, and the setup-link pair does not stand for it', () => {
    const expected = ['/contact_email:required', '/contact_phone:required'];
    expect(said(create(without('contact_phone')))).toEqual(expected);
    expect(said(create({ ...without('contact_phone'), recovery_phone: '+233201234567' }))).toEqual(
      expected,
    );
  });

  // Break caught: a record created with no channel to deliver the setup link to, which can never be activated.
  it('requires, separately, at least one setup-link phone or email, names both members, and the business pair does not stand for it', () => {
    const expected = ['/recovery_email:required', '/recovery_phone:required'];
    expect(said(create(without('recovery_email')))).toEqual(expected);
    expect(said(create({ ...without('recovery_email'), contact_email: 'a@b.example' }))).toEqual(
      expected,
    );
  });

  it('refuses a request that gives neither pair, naming the four members', () => {
    expect(said(create({ responsible_hub_id: UUID, legal_name: 'Asante Fabrics Ltd' }))).toEqual([
      '/contact_email:required',
      '/contact_phone:required',
      '/recovery_email:required',
      '/recovery_phone:required',
    ]);
  });

  // Break caught: a value of a shape the database's checks refuse reaching the database, which would answer with its own check.
  it.each([
    ['recovery_phone', '0201234567'],
    ['recovery_phone', '+23312'],
    ['recovery_phone', '+233 20 123 4567'],
    ['recovery_email', 'no-at-sign'],
    ['recovery_email', '@nothing-before.example'],
    ['recovery_email', 'has space@x.example'],
    ['recovery_email', 'a@b\nc'],
    ['contact_phone', '024 123 4567'],
    ['contact_email', '@x'],
  ])('refuses %s of %j', (field, value) => {
    const problems = create({ ...GOOD, [field]: value });
    expect(problems.length).toBeGreaterThan(0);
    expect(problems.some((problem) => problem.pointer === `/${field}`)).toBe(true);
  });

  it('refuses a blank name, whether empty or only spaces', () => {
    expect(create({ ...GOOD, legal_name: '' }).length).toBeGreaterThan(0);
    expect(create({ ...GOOD, legal_name: '   ' }).length).toBeGreaterThan(0);
    expect(create({ ...GOOD, trading_name: '   ' }).length).toBeGreaterThan(0);
  });

  // Break caught: a field that lets the creating actor hand itself an active vendor, or type a secret (MSC-DEC-265).
  it('has no secret, no status and no channel-choice field, and refuses one', () => {
    for (const field of [
      'secret',
      'password',
      'operational_status',
      'status',
      'delivery_channel',
    ]) {
      expect(
        Object.keys(schema('VendorOrganizationCreate').properties as JsonObject),
      ).not.toContain(field);
      const problems = create({ ...GOOD, [field]: 'x' });
      expect(problems).toContainEqual({ in: 'body', pointer: '', rule: 'additionalProperties' });
    }
  });

  it('declares the refusal of a hub outside the grant, and the idempotency key', () => {
    expect(codes('createVendorOrganization')).toEqual(
      expect.arrayContaining([
        'HUB_SCOPE_VIOLATION',
        'IDEMPOTENCY_KEY_CONFLICT',
        'VALIDATION_FAILED',
      ]),
    );
  });
});

describe('the two reads of an application', () => {
  it('are under vendor.read, safe reads of the browser session, with no new key', () => {
    for (const id of ['listVendorOrganizations', 'getVendorOrganization']) {
      const read = operation(id);
      expect(read['x-permission']).toBe('vendor.read');
      expect(read.security).toEqual([{ browserSession: [] }]);
    }
    expect(operation('decideVendorOrganization')['x-permission']).toBe(
      'vendor.organization.approve',
    );
  });

  // Break caught: a read of the application that tells a caller whether a record exists outside the hubs it may read, or one that lets a
  // list probe a hub.
  it('refuses a record outside the hubs of the grant by its code, and a list never does', () => {
    expect(codes('getVendorOrganization')).toEqual([
      'HUB_SCOPE_VIOLATION',
      'NOT_FOUND',
      'PERMISSION_DENIED',
      'RATE_LIMITED',
      'SESSION_INVALID',
    ]);
    expect(codes('listVendorOrganizations')).not.toContain('HUB_SCOPE_VIOLATION');
    expect(flat(operation('listVendorOrganizations').description)).toMatch(
      /one outside the caller's grant yields an empty page and never `HUB_SCOPE_VIOLATION`/,
    );
  });

  it('filters by the status, the hub and a text, and pages', () => {
    const list = operation('listVendorOrganizations');
    const named = (list.parameters as JsonObject[]).map((parameter) =>
      typeof parameter.$ref === 'string' ? parameter.$ref.split('/').at(-1) : parameter.name,
    );
    expect(named).toEqual(['operational_status', 'hub_id', 'q', 'PageSize', 'PageToken']);
    expect(
      validator.validateRequest(
        'listVendorOrganizations',
        request({ query: { operational_status: 'PENDING_SENIOR_OPS_REVIEW' }, hasBody: false }),
      ),
    ).toEqual([]);
    expect(
      validator.validateRequest(
        'listVendorOrganizations',
        request({ query: { operational_status: 'APPROVED' }, hasBody: false }),
      ),
    ).toEqual([{ in: 'query', pointer: 'operational_status', rule: 'enum' }]);
  });

  // Break caught: the version a decision takes not being the one the read gives, so that a decision is made on a record never read.
  it('gives the organisation its own ETag, which the decision takes as If-Match', () => {
    const ok = (operation('getVendorOrganization').responses as JsonObject)['200'] as JsonObject;
    expect(Object.keys(ok.headers as JsonObject)).toEqual(['ETag']);
    const decide = operation('decideVendorOrganization');
    expect(
      (decide.parameters as JsonObject[]).some(
        (p) => isJsonObject(p) && p.$ref === '#/components/parameters/IfMatch',
      ),
    ).toBe(true);
    // AC-VENDOR-13: the decision of another hub's application is PERMISSION_DENIED (the correction batch of 29 November 2026), and the informative hub axis stays on the read.
    expect(codes('decideVendorOrganization')).toEqual(
      expect.arrayContaining(['STATE_CONFLICT', 'PERMISSION_DENIED', 'NOT_FOUND']),
    );
    expect(codes('decideVendorOrganization')).not.toContain('HUB_SCOPE_VIOLATION');
    expect(codes('getVendorOrganization')).toContain('HUB_SCOPE_VIOLATION');
  });

  const ORGANIZATION = {
    id: UUID,
    responsible_hub_id: OTHER_UUID,
    vendor_account_id: OTHER_UUID,
    legal_name: 'Asante Fabrics Ltd',
    trading_name: null,
    contact_phone: '+233241234567',
    contact_email: null,
    operational_status: 'PENDING_SENIOR_OPS_REVIEW',
    created_by: UUID,
    created_by_name: 'Ama Mensah',
    created_at: '2026-11-29T09:00:00Z',
    decided_by: null,
    decided_by_name: null,
    decided_at: null,
    decision_reason: null,
    has_recovery_phone: false,
    has_recovery_email: true,
    delivery_channel: null,
  };
  const read = (body: unknown) =>
    validator.validateResponse(
      'getVendorOrganization',
      response({ body, headers: { etag: '"abc"' } }),
    );

  // Break caught: the read dropping a fact the screen needs, or growing a field that carries an address, a secret or a link.
  it('answers the application with both actors named, which kinds of channel exist and the one chosen, and no address', () => {
    expect(read(ORGANIZATION)).toEqual([]);
    expect(read({ ...ORGANIZATION, delivery_channel: 'PHONE', has_recovery_phone: true })).toEqual(
      [],
    );
    expect(read({ ...ORGANIZATION, created_by_name: undefined })).toEqual([
      { in: 'response-body', pointer: '/created_by_name', rule: 'required' },
    ]);
    expect(read({ ...ORGANIZATION, delivery_channel: 'FAX' })).toEqual([
      { in: 'response-body', pointer: '/delivery_channel', rule: 'enum' },
    ]);
    const named = Object.keys(schema('VendorOrganization').properties as JsonObject);
    for (const forbidden of [
      'recovery_phone',
      'recovery_email',
      'secret',
      'token',
      'link',
      'setup_link',
      'password',
    ]) {
      expect(named).not.toContain(forbidden);
    }
  });

  it('pages the applications, oldest first, in the shape of the other lists', () => {
    expect(schema('VendorOrganizationPage').required).toEqual(['items', 'next_page_token']);
    expect(flat(operation('listVendorOrganizations').description)).toMatch(/\*\*Oldest first\*\*/);
  });
});

describe('VendorAccountSummary says the organisation’s standing apart from its own', () => {
  const ACCOUNT = {
    id: UUID,
    account_identifier: 'K7M2Q9X4',
    vendor_organization_id: OTHER_UUID,
    legal_name: 'Asante Fabrics Ltd',
    responsible_hub_id: OTHER_UUID,
    status: 'ACTIVE',
    operational_status: 'PENDING_SENIOR_OPS_REVIEW',
    credential_established: false,
    active_device_count: 0,
    has_recovery_email: true,
    has_recovery_phone: false,
  };
  const read = (summary: unknown) =>
    validator.validateResponse(
      'getVendorAccount',
      response({ body: { account: summary, devices: [] }, headers: { etag: '"1"' } }),
    );

  // Break caught: the two standings collapsing into one field again, so that an account that waits for approval reads as a vendor that may book.
  it('requires the organisation’s status, read-only, from the six of the machine', () => {
    expect(schema('VendorAccountSummary').required).toContain('operational_status');
    expect(property('VendorAccountSummary', 'operational_status').readOnly).toBe(true);
    expect(read(ACCOUNT)).toEqual([]);
    expect(read({ ...ACCOUNT, status: 'SUSPENDED', operational_status: 'ACTIVE' })).toEqual([]);
    expect(read({ ...ACCOUNT, operational_status: undefined })).toEqual([
      { in: 'response-body', pointer: '/account/operational_status', rule: 'required' },
    ]);
    expect(read({ ...ACCOUNT, operational_status: 'WAITING' })).toEqual([
      { in: 'response-body', pointer: '/account/operational_status', rule: 'enum' },
    ]);
  });

  it('leaves the account’s own status as the sign-in’s two values', () => {
    expect(property('VendorAccountSummary', 'status').enum).toEqual(['ACTIVE', 'SUSPENDED']);
  });
});

describe('the organisation’s machine is no longer called untabled', () => {
  it('says it is tabled at state-machines.md 24', () => {
    const said = flat(schema('VendorOrganization').description);
    expect(said).toMatch(/The machine is tabled at state-machines\.md 24/);
    expect(said).not.toMatch(/untabled/);
    expect(flat(JSON.stringify(CONTRACT))).not.toMatch(/still untabled/);
  });
});
