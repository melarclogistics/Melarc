import { describe, expect, it } from 'vitest';

import {
  BUNDLES,
  bundleChangeFixture,
  bundleFixture,
  decidedChangeFixture,
  STAFF_ID,
  sessionRecordFixture,
  staffIdentityFixture,
  trustedBrowserFixture,
} from '../../test-support/staff-fixture';
import {
  parseAssignableBundles,
  parseBundleChange,
  parseBundleChangeList,
  parseMfaEnrolResult,
  parseMfaResetResult,
  parseSessionRecord,
  parseSessionRecords,
  parseSetupGrant,
  parseStaffIdentity,
  parseStaffIdentityPage,
  parseTrustedBrowser,
  parseTrustedBrowsers,
  parseTrustedBrowsersRevoked,
  uuidListOf,
  type SessionRecordView,
} from './staff-shape';

const record = (overrides: Record<string, unknown> = {}): Record<string, unknown> => ({
  ...staffIdentityFixture(),
  ...overrides,
});

describe('parseStaffIdentity: what is accepted', () => {
  it('accepts a real-shaped identity and returns what the screens read of it', () => {
    expect(parseStaffIdentity(record())).toEqual(staffIdentityFixture());
  });

  // Break caught: an optional field the contract allows to be null or absent being refused, so that such a profile cannot be opened.
  it('accepts a profile with no phone and no hub, and one that nobody has approved', () => {
    const bare = record();
    delete bare.phone;
    delete bare.primary_hub_id;
    delete bare.approved_by;

    const identity = parseStaffIdentity(bare);

    expect(identity).toBeDefined();
    expect(parseStaffIdentity(record({ phone: null, primary_hub_id: null }))).toMatchObject({
      phone: null,
      primary_hub_id: null,
    });
  });

  // Break caught: every status and every reset state of the contract being accepted, one at a time.
  it.each(['PENDING_APPROVAL', 'ACTIVE', 'REJECTED', 'SUSPENDED', 'OFFBOARDED'])(
    'accepts the status %s',
    (status) => {
      expect(parseStaffIdentity(record({ status }))?.status).toBe(status);
    },
  );

  it.each(['FACTOR_ACTIVE', 'ENROLMENT_UNFINISHED', 'NOT_ELIGIBLE'])(
    'accepts the reset state %s',
    (state) => {
      expect(parseStaffIdentity(record({ mfa_reset_state: state }))?.mfa_reset_state).toBe(state);
    },
  );

  // D-09-22: whether the link to a first authenticator may be sent.
  it.each(['ELIGIBLE', 'NOT_ELIGIBLE'])('accepts the first-enrolment state %s', (state) => {
    expect(
      parseStaffIdentity(record({ mfa_first_enrolment_state: state }))?.mfa_first_enrolment_state,
    ).toBe(state);
  });

  // Break caught: the guard copying the server's object through, so that a field it did not judge (a credential, if a server ever sent
  // one) reaches a screen.
  it('returns only the fields it has judged', () => {
    const identity = parseStaffIdentity(record({ password_hash: 'x', credential: { token: 'y' } }));

    expect(identity).toBeDefined();
    expect(identity).not.toHaveProperty('password_hash');
    expect(identity).not.toHaveProperty('credential');
  });
});

describe('parseStaffIdentity: what is refused', () => {
  // Break caught: a 200 with a body that is not an identity being shown as one, with actions to approve it.
  it.each([
    ['null', null],
    ['a string', 'staff'],
    ['a list', []],
    ['an empty object', {}],
    ['an object with only a name', { full_name: 'Kofi' }],
  ])('refuses %s', (_label, body) => {
    expect(parseStaffIdentity(body)).toBeUndefined();
  });

  it.each([
    ['no id', { id: undefined }],
    ['an id that is not a uuid', { id: 'kofi' }],
    ['no email', { work_email: undefined }],
    ['an empty email', { work_email: '' }],
    ['an email that is not text', { work_email: 7 }],
    ['an email with a control character', { work_email: 'a\u0000@example.test' }],
    ['no name', { full_name: undefined }],
    ['an empty name', { full_name: '  ' }],
    ['a name with a line break', { full_name: 'Kofi\nBoateng' }],
    ['an unknown status', { status: 'DELETED' }],
    ['a status in lower case', { status: 'active' }],
    ['no status', { status: undefined }],
    ['a bundle that is not a uuid', { role_bundle_id: 'ops' }],
    ['no bundle', { role_bundle_id: undefined }],
    ['a hub that is not a uuid', { primary_hub_id: 'accra' }],
    ['an enrolment flag that is not a boolean', { mfa_enrolled: 'yes' }],
    ['no enrolment flag', { mfa_enrolled: undefined }],
    ['an unknown reset state', { mfa_reset_state: 'MAYBE' }],
    ['no reset state', { mfa_reset_state: undefined }],
    // Break caught (D-09-22): a state the screen does not know read as one that offers the act.
    ['an unknown first-enrolment state', { mfa_first_enrolment_state: 'MAYBE' }],
    ['no first-enrolment state', { mfa_first_enrolment_state: undefined }],
    ['a maker that is not a uuid', { created_by: 'me' }],
    ['no maker', { created_by: undefined }],
    ['an approver that is not a uuid', { approved_by: 'you' }],
    ['a phone that is not text', { phone: 233 }],
  ])('refuses %s', (_label, overrides) => {
    expect(parseStaffIdentity(record(overrides))).toBeUndefined();
  });
});

describe('parseStaffIdentityPage', () => {
  it('accepts a page and keeps its order and its token', () => {
    const second = staffIdentityFixture({ id: 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee' });

    expect(
      parseStaffIdentityPage({ items: [staffIdentityFixture(), second], next_page_token: 'abc' }),
    ).toEqual({ items: [staffIdentityFixture(), second], nextPageToken: 'abc' });
    expect(parseStaffIdentityPage({ items: [], next_page_token: null })).toEqual({
      items: [],
      nextPageToken: null,
    });
  });

  // Break caught: one bad entry being skipped and the rest shown, so that a list silently misses a person an approver was to find.
  it('refuses the whole page when one entry is not an identity', () => {
    expect(
      parseStaffIdentityPage({
        items: [staffIdentityFixture(), { id: 'x' }],
        next_page_token: null,
      }),
    ).toBeUndefined();
  });

  // Break caught: a repeated id becoming two rows of one person, and a key React cannot tell apart.
  it('refuses a page that lists a person twice', () => {
    expect(
      parseStaffIdentityPage({
        items: [staffIdentityFixture(), staffIdentityFixture()],
        next_page_token: null,
      }),
    ).toBeUndefined();
  });

  it.each([
    ['no items', { next_page_token: null }],
    ['items that are not a list', { items: {}, next_page_token: null }],
    ['no token field', { items: [] }],
    ['a token that is a number', { items: [], next_page_token: 4 }],
    [
      'an empty token, which would ask for the first page again',
      { items: [], next_page_token: '' },
    ],
    ['a body that is a list', []],
    ['null', null],
  ])('refuses %s', (_label, body) => {
    expect(parseStaffIdentityPage(body)).toBeUndefined();
  });

  // Break caught: a page larger than the contract's largest page size being believed.
  it('refuses a page of more than a hundred entries, which is more than the contract allows', () => {
    const items = Array.from({ length: 101 }, (_, index) =>
      staffIdentityFixture({
        id: `00000000-0000-4000-8000-${String(index).padStart(12, '0')}`,
      }),
    );
    expect(parseStaffIdentityPage({ items, next_page_token: null })).toBeUndefined();
    expect(
      parseStaffIdentityPage({ items: items.slice(0, 100), next_page_token: null }),
    ).toBeDefined();
  });
});

describe('parseAssignableBundles', () => {
  it('accepts the list and returns what the form offers of each bundle', () => {
    expect(parseAssignableBundles({ items: BUNDLES })).toEqual(BUNDLES);
    expect(parseAssignableBundles({ items: [] })).toEqual([]);
  });

  // Break caught: a permission, a count or a holder reaching the form because a server sent one (the contract says none is ever sent).
  it('returns only the fields it has judged', () => {
    const [bundle] =
      parseAssignableBundles({ items: [{ ...bundleFixture(), permissions: ['staff.read'] }] }) ??
      [];

    expect(bundle).toEqual(bundleFixture());
  });

  it.each([
    ['no items', {}],
    ['a list that is the body', []],
    ['an entry with no name', { items: [{ ...bundleFixture(), name: undefined }] }],
    ['an entry with a blank name', { items: [{ ...bundleFixture(), name: ' ' }] }],
    [
      'an entry with a name that has a line break',
      { items: [{ ...bundleFixture(), name: 'a\nb' }] },
    ],
    ['an entry with an id that is not a uuid', { items: [{ ...bundleFixture(), id: 'ops' }] }],
    [
      'an entry with a flag that is not a boolean',
      { items: [{ ...bundleFixture(), requires_platform_admin_approval: 'no' }] },
    ],
    [
      'an entry with no flag',
      { items: [{ ...bundleFixture(), requires_platform_admin_approval: undefined }] },
    ],
    ['the same bundle twice', { items: [bundleFixture(), bundleFixture()] }],
  ])('refuses %s', (_label, body) => {
    expect(parseAssignableBundles(body)).toBeUndefined();
  });
});

describe('parseSessionRecord and parseSessionRecords', () => {
  it('accepts a session and returns what the sessions page reads of it', () => {
    expect(parseSessionRecord(sessionRecordFixture())).toEqual(sessionRecordFixture());
    expect(parseSessionRecords({ items: [sessionRecordFixture()] })).toEqual([
      sessionRecordFixture(),
    ]);
    expect(parseSessionRecords({ items: [] })).toEqual([]);
  });

  // Break caught: a session credential or a token hash reaching a screen (the contract says none is ever listed).
  it('returns only the fields it has judged', () => {
    const session = parseSessionRecord({
      ...sessionRecordFixture(),
      token_hash: 'abc',
      token: 'secret',
    });

    expect(session).toBeDefined();
    expect(session).not.toHaveProperty('token_hash');
    expect(session).not.toHaveProperty('token');
  });

  it('accepts a session with only the fields the contract requires', () => {
    const bare = {
      id: sessionRecordFixture().id,
      principal_type: 'STAFF',
      state: 'ACTIVE',
      expires_at: '2026-10-23T16:00:00Z',
    };

    expect(parseSessionRecord(bare)).toEqual(bare);
  });

  it.each<SessionRecordView['termination_reason']>([
    'SIGNED_OUT',
    'SUPERSEDED_BY_NEW_LOGIN',
    'ADMIN_REVOKED',
    'MFA_RESET',
    null,
  ])('accepts the termination reason %s', (reason) => {
    expect(
      parseSessionRecord(sessionRecordFixture({ state: 'TERMINATED', termination_reason: reason }))
        ?.termination_reason,
    ).toBe(reason);
  });

  it.each([
    ['null', null],
    ['an empty object', {}],
    ['a list', []],
  ])('refuses %s as the body', (_label, body) => {
    expect(parseSessionRecord(body)).toBeUndefined();
  });

  it.each([
    ['an id that is not a uuid', { id: 'abc' }],
    ['an unknown principal type', { principal_type: 'ROBOT' }],
    ['an unknown state', { state: 'PAUSED' }],
    ['no expiry', { expires_at: undefined }],
    ['an expiry that is not an instant', { expires_at: 'tomorrow' }],
    ['a last activity that is not an instant', { last_activity_at: 'now' }],
    ['an issue time that is not an instant', { issued_at: 7 }],
    ['an unknown termination reason', { termination_reason: 'BORED' }],
    ['a principal that is not a uuid', { principal_id: 'me' }],
  ])('refuses %s', (_label, overrides) => {
    expect(parseSessionRecord({ ...sessionRecordFixture(), ...overrides })).toBeUndefined();
  });

  it.each([
    ['no items', {}],
    ['an entry that is not a session', { items: [{}] }],
    ['the same session twice', { items: [sessionRecordFixture(), sessionRecordFixture()] }],
  ])('refuses a list with %s', (_label, body) => {
    expect(parseSessionRecords(body)).toBeUndefined();
  });
});

describe('parseMfaResetResult', () => {
  it('accepts a reset that issued a grant', () => {
    expect(
      parseMfaResetResult({
        sessions_terminated: 2,
        reenrolment_grant_issued: true,
        grant_expires_at: '2026-10-23T16:00:00Z',
      }),
    ).toEqual({
      sessionsTerminated: 2,
      grantIssued: true,
      coalesced: false,
      grantExpiresAt: '2026-10-23T16:00:00Z',
    });
  });

  // Break caught: a repeated request, answered by the existing grant's metadata, being told as "a new link was sent".
  it('accepts a request that was coalesced, and says nothing new was issued', () => {
    expect(
      parseMfaResetResult({
        sessions_terminated: 0,
        reenrolment_grant_issued: false,
        coalesced: true,
        grant_expires_at: '2026-10-23T16:00:00Z',
      }),
    ).toMatchObject({ grantIssued: false, coalesced: true });
  });

  it('treats an absent flag as false and an absent or null expiry as none', () => {
    expect(parseMfaResetResult({ sessions_terminated: 0 })).toEqual({
      sessionsTerminated: 0,
      grantIssued: false,
      coalesced: false,
      grantExpiresAt: null,
    });
    expect(parseMfaResetResult({ sessions_terminated: 1, grant_expires_at: null })).toMatchObject({
      grantExpiresAt: null,
    });
  });

  // Break caught: a grant, a token or a link the server should never send being carried to the screen.
  it('returns only the fields it has judged, and never a grant', () => {
    const result = parseMfaResetResult({
      sessions_terminated: 1,
      reenrolment_grant_issued: true,
      setup_token: 'secret',
      link: 'https://example.test/setup/mfa#token=secret',
    });

    expect(result).toBeDefined();
    expect(JSON.stringify(result)).not.toContain('secret');
  });

  it.each([
    ['null', null],
    ['an empty object', {}],
    ['a count that is not a number', { sessions_terminated: 'two' }],
    ['a count below zero', { sessions_terminated: -1 }],
    ['a count that is not a whole number', { sessions_terminated: 1.5 }],
    ['an absurd count', { sessions_terminated: 1_000_000 }],
    [
      'an issued flag that is not a boolean',
      { sessions_terminated: 0, reenrolment_grant_issued: 1 },
    ],
    ['a coalesced flag that is not a boolean', { sessions_terminated: 0, coalesced: 'yes' }],
    ['an expiry that is not an instant', { sessions_terminated: 0, grant_expires_at: 'soon' }],
  ])('refuses %s', (_label, body) => {
    expect(parseMfaResetResult(body)).toBeUndefined();
  });
});

describe('parseMfaEnrolResult', () => {
  const answer = (overrides: Record<string, unknown> = {}): Record<string, unknown> => ({
    enrolment_grant_issued: true,
    coalesced: false,
    grant_expires_at: '2026-10-23T16:00:00Z',
    ...overrides,
  });

  it('accepts a link that was sent, and one that was already on its way', () => {
    expect(parseMfaEnrolResult(answer())).toEqual({
      grantIssued: true,
      coalesced: false,
      grantExpiresAt: '2026-10-23T16:00:00Z',
    });
    expect(
      parseMfaEnrolResult(answer({ enrolment_grant_issued: false, coalesced: true })),
    ).toMatchObject({ grantIssued: false, coalesced: true });
  });

  // Break caught: a grant, a token or a link the server should never send being carried to the screen.
  it('returns only the fields it has judged, and never a grant', () => {
    const result = parseMfaEnrolResult(
      answer({
        setup_token: 'secret',
        link: 'https://example.test/setup/authenticator#token=secret',
      }),
    );

    expect(Object.keys(result ?? {}).sort()).toEqual([
      'coalesced',
      'grantExpiresAt',
      'grantIssued',
    ]);
  });

  // Break caught: an answer that is not the act's told as a link on its way. Both flags are the contract's required fields, so neither is taken as false when it is missing.
  it.each([
    ['null', null],
    ['an empty object', {}],
    ['an issued flag that is not a boolean', answer({ enrolment_grant_issued: 1 })],
    ['no coalesced flag', answer({ coalesced: undefined })],
    ['an expiry that is not an instant', answer({ grant_expires_at: 'soon' })],
  ])('refuses %s', (_label, body) => {
    expect(parseMfaEnrolResult(body)).toBeUndefined();
  });
});

describe('parseSetupGrant', () => {
  const grant = (overrides: Record<string, unknown> = {}): Record<string, unknown> => ({
    id: 'd0000000-0000-4000-8000-000000000001',
    principal_type: 'STAFF',
    principal_id: staffIdentityFixture().id,
    purpose: 'STAFF_CREDENTIAL_SETUP',
    state: 'PENDING',
    issued_at: '2026-10-23T08:00:00Z',
    expires_at: '2026-10-23T08:30:00Z',
    ...overrides,
  });

  it('accepts a pending staff credential grant and returns when it lapses', () => {
    expect(parseSetupGrant(grant())).toEqual({ expiresAt: '2026-10-23T08:30:00Z' });
  });

  // Break caught: an answer for another kind of grant being told as "a setup link is on its way".
  it.each([
    ['a grant for another purpose', { purpose: 'MFA_REENROLMENT' }],
    ['a grant for another kind of principal', { principal_type: 'VENDOR' }],
    ['a grant that is not pending', { state: 'CONSUMED' }],
    ['no issue time', { issued_at: undefined }],
    ['an expiry that is not an instant', { expires_at: 'soon' }],
    ['an id that is not a uuid', { id: 'abc' }],
  ])('refuses %s', (_label, overrides) => {
    expect(parseSetupGrant(grant(overrides))).toBeUndefined();
  });

  it('accepts no expiry and carries none', () => {
    expect(parseSetupGrant(grant({ expires_at: null }))).toEqual({ expiresAt: null });
  });

  // Break caught: a token reaching a screen if a server ever sent one (the contract says it never does).
  it('never carries a token', () => {
    const result = parseSetupGrant(grant({ token: 'secret', setup_token: 'secret' }));

    expect(JSON.stringify(result)).not.toContain('secret');
  });

  it.each([null, 'grant', [], {}])('refuses %j', (body) => {
    expect(parseSetupGrant(body)).toBeUndefined();
  });
});

describe('parseTrustedBrowser: a browser of a list (staff-authentication.md section 5.8)', () => {
  it('accepts a real-shaped browser and returns the six fields the contract gives, and nothing else', () => {
    expect(parseTrustedBrowser(trustedBrowserFixture())).toEqual(trustedBrowserFixture());
  });

  // Break caught: a credential, a hash, an authenticator or a generation reaching a screen because a server sent it.
  it('never carries a credential, a hash, a factor or a generation, if a server sent them', () => {
    const result = parseTrustedBrowser({
      ...trustedBrowserFixture(),
      token: 'SENTINEL-CREDENTIAL',
      token_hash: 'SENTINEL-HASH',
      factor_id: 'SENTINEL-FACTOR',
      credential_generation: 7,
    });

    expect(JSON.stringify(result)).not.toMatch(/SENTINEL|generation/);
    expect(Object.keys(result ?? {}).toSorted()).toEqual([
      'created_at',
      'current',
      'expires_at',
      'id',
      'label',
      'last_used_at',
    ]);
  });

  it('accepts a browser that has not been used, with the field null or absent', () => {
    expect(parseTrustedBrowser(trustedBrowserFixture({ last_used_at: null }))).toMatchObject({
      last_used_at: null,
    });
    const absent: Record<string, unknown> = { ...trustedBrowserFixture() };
    delete absent.last_used_at;
    expect(parseTrustedBrowser(absent)).toMatchObject({ last_used_at: null });
  });

  // Break caught: a half-made browser, a label that could be markup or a line break, or a browser that is not told from its neighbours.
  it.each([
    ['an id that is not a uuid', { id: 'abc' }],
    ['no label', { label: undefined }],
    ['a blank label', { label: '   ' }],
    ['a label over the contract’s 80 characters', { label: 'x'.repeat(81) }],
    ['a label with a line break', { label: 'Chrome\non Windows' }],
    ['a creation that is not an instant', { created_at: 'yesterday' }],
    ['an end that is not an instant', { expires_at: 'soon' }],
    ['a last use that is not an instant', { last_used_at: 'never' }],
    ['a current that is not a boolean', { current: 'yes' }],
    ['no current', { current: undefined }],
  ])('refuses %s', (_label, overrides) => {
    expect(parseTrustedBrowser({ ...trustedBrowserFixture(), ...overrides })).toBeUndefined();
  });

  it.each([undefined, null, 'browser', 3, []])('refuses %j', (body) => {
    expect(parseTrustedBrowser(body)).toBeUndefined();
  });
});

describe('parseTrustedBrowsers: the list', () => {
  const second = trustedBrowserFixture({ id: 'd1000000-0000-4000-8000-000000000002' });

  it('accepts the list, in the order sent, and an empty one', () => {
    expect(parseTrustedBrowsers({ items: [trustedBrowserFixture(), second] })).toEqual([
      trustedBrowserFixture(),
      second,
    ]);
    expect(parseTrustedBrowsers({ items: [] })).toEqual([]);
  });

  // Break caught: a list that is not the list, a browser listed twice, a list longer than anyone can hold, or two browsers saying they are the
  // one asking.
  it.each([
    ['a list with a browser that is not one', { items: [trustedBrowserFixture(), { id: 'x' }] }],
    ['a browser listed twice', { items: [trustedBrowserFixture(), trustedBrowserFixture()] }],
    ['no items', {}],
    ['items that are not a list', { items: 'many' }],
    [
      'more than anyone can hold',
      {
        items: Array.from({ length: 51 }, (_, index) =>
          trustedBrowserFixture({
            id: `d1000000-0000-4000-8000-${String(index).padStart(12, '0')}`,
          }),
        ),
      },
    ],
    [
      'two browsers that say they are the one asking',
      {
        items: [
          trustedBrowserFixture({ current: true }),
          trustedBrowserFixture({ id: 'd1000000-0000-4000-8000-000000000002', current: true }),
        ],
      },
    ],
  ])('refuses %s', (_label, body) => {
    expect(parseTrustedBrowsers(body)).toBeUndefined();
  });
});

describe('parseTrustedBrowsersRevoked: how many an administrator’s removal ended', () => {
  it.each([0, 1, 5])('accepts %j', (count) => {
    expect(parseTrustedBrowsersRevoked({ revoked: count })).toBe(count);
  });

  it.each([
    undefined,
    null,
    {},
    { revoked: -1 },
    { revoked: 1.5 },
    { revoked: '2' },
    { revoked: 51 },
    { revoked: null },
  ])('refuses %j', (body) => {
    expect(parseTrustedBrowsersRevoked(body)).toBeUndefined();
  });
});

/**
 * A list of identifiers of any length (`uuidListOf`): the photos of a collection, the evidence of a finding. The platform sets no limit on how many, so the guard sets none either; it refuses a list
 * that is not one of identifiers, and an identifier twice. The review of 17 November 2026 found a ceiling of 1,000 on the photos and of 100 on the evidence that the API does not have, and a check for
 * a repeat that took fourteen seconds at twenty thousand identifiers.
 */
const idsOf = (count: number): string[] =>
  Array.from(
    { length: count },
    (_, index) => `${(index + 1).toString(16).padStart(8, '0')}-0000-4000-8000-000000000000`,
  );

describe('uuidListOf: a list of identifiers, each once, in any number', () => {
  it('is an empty list for an empty list', () => {
    expect(uuidListOf([])).toEqual([]);
  });

  // Break caught: a ceiling that refuses a valid record for its size: the three that were there (100 evidence, 200 findings, 1,000 photos) are each tried on both sides, and far beyond.
  it.each([1, 99, 100, 101, 199, 200, 201, 999, 1000, 1001, 5000, 25_000])(
    'takes %i identifiers, in the order they came',
    (count) => {
      const ids = idsOf(count);
      expect(uuidListOf(ids)).toEqual(ids);
    },
  );

  it('keeps each identifier as it was written, in either case', () => {
    const upper = 'AAAAAAAA-0000-4000-8000-00000000000A';
    expect(uuidListOf([upper])).toEqual([upper]);
  });

  // Break caught: a repeat that gets through, in the same case, in another case, or deep in a long list.
  it('refuses an identifier twice, in the same case and in another', () => {
    const [one, two] = idsOf(2);
    expect(uuidListOf([one, two, one])).toBeUndefined();
    expect(uuidListOf([one, (one ?? '').toUpperCase()])).toBeUndefined();
  });

  it('refuses the repeat of the first identifier at the end of a long list', () => {
    const ids = idsOf(5000);
    expect(uuidListOf([...ids, ids[0]])).toBeUndefined();
  });

  it.each([
    ['text'],
    [null],
    [undefined],
    [{}],
    [{ length: 2, 0: 'a', 1: 'b' }],
    [['not an identifier']],
    [[7]],
    [[null]],
    [['aaaaaaaa-0000-4000-8000-000000000000 ']],
    [['aaaaaaaa-0000-0000-8000-000000000000']],
  ])('refuses %j', (value) => {
    expect(uuidListOf(value)).toBeUndefined();
  });

  it('refuses a list in which one entry of a long list is not an identifier', () => {
    const ids: unknown[] = idsOf(5000);
    ids[4321] = 'x';
    expect(uuidListOf(ids)).toBeUndefined();
  });

  // Break caught: the check for a repeat made entry by entry against the ones before it, which takes fourteen seconds at twenty thousand identifiers on the one thread of the browser.
  it('takes twenty thousand identifiers in well under a second', () => {
    const ids = idsOf(20_000);
    const start = performance.now();
    expect(uuidListOf(ids)).toHaveLength(20_000);
    expect(performance.now() - start).toBeLessThan(1000);
  });
});

/**
 * A change of a person's role (SLICE-009, Milestone D): one change, and the history of them. What the screens believe of it is what was judged: the fifteen fields of the contract, a decider only on a
 * decided change, and **no free text** (a note a server sent anyway has nowhere to go).
 */
describe('parseBundleChange: one change of role', () => {
  const change = (overrides: Record<string, unknown> = {}): Record<string, unknown> => ({
    ...bundleChangeFixture(),
    ...overrides,
  });

  it('accepts an open change, with no decider and no moment of decision', () => {
    expect(parseBundleChange(change())).toEqual(bundleChangeFixture());
  });

  it('accepts an approved and a refused change, each with its decider, their name and the moment', () => {
    expect(parseBundleChange(decidedChangeFixture())).toEqual(decidedChangeFixture());
    const refused = decidedChangeFixture({ state: 'REJECTED' });
    expect(parseBundleChange(refused)).toEqual(refused);
  });

  // Break caught: the guard copying the server's object through, so that a note (which the API keeps on the audit only) or any field it did not judge reaches a screen.
  it('returns only the fields it has judged: a note, a free text or any other field goes nowhere', () => {
    const found = parseBundleChange(
      change({
        note: 'Promoted after the review',
        proposal_note: 'x',
        decision_note: 'y',
        extra: 1,
      }),
    );

    expect(found).toBeDefined();
    expect(Object.keys(found ?? {}).toSorted()).toEqual(
      Object.keys(bundleChangeFixture()).toSorted(),
    );
    for (const name of ['note', 'proposal_note', 'decision_note', 'extra']) {
      expect(found, name).not.toHaveProperty(name);
    }
  });

  // Break caught: a 200 with a body that is not a change shown as one, or a change whose fields are of the wrong kind.
  it.each([
    ['null', null],
    ['a list', []],
    ['an id that is not one', change({ id: 'change-1' })],
    ['a person that is not an id', change({ staff_identity_id: 7 })],
    ['a bundle with no name', change({ to_role_bundle_name: '' })],
    ['a name on two lines', change({ from_role_bundle_name: 'Ops\nStaff' })],
    ['a state the contract does not have', change({ state: 'CANCELLED' })],
    ['a proposer with no name', change({ proposed_by_name: '   ' })],
    ['a reason code with spaces', change({ reason_code: 'ROLE CHANGE' })],
    ['a reason with no label', change({ reason_label: '' })],
    ['a moment that is not one', change({ proposed_at: 'yesterday' })],
  ])('refuses %s', (_label, body) => {
    expect(parseBundleChange(body)).toBeUndefined();
  });

  // Break caught (the contract makes the decider required and nullable): a field left out read as null, so that an answer with no place for a decider passes.
  it.each(['approved_by', 'approved_by_name', 'decided_at'])(
    'refuses a change with no %s at all, even while proposed',
    (field) => {
      const body = Object.fromEntries(Object.entries(change()).filter(([name]) => name !== field));
      expect(parseBundleChange(body)).toBeUndefined();
    },
  );

  // Break caught: a proposed change that names a decider (the history would say who decided what nobody has), or a decided one that does not.
  it.each([
    ['a proposed change with a decider', change({ approved_by: STAFF_ID })],
    ['a proposed change with a decider’s name', change({ approved_by_name: 'Yaw Asante' })],
    [
      'a proposed change with a moment of decision',
      change({ decided_at: '2026-12-02T14:05:00.000Z' }),
    ],
    ['an approved change with no decider', decidedChangeFixture({ approved_by: null })],
    [
      'a refused change with no moment',
      decidedChangeFixture({ state: 'REJECTED', decided_at: null }),
    ],
    ['a decided change with no decider’s name', decidedChangeFixture({ approved_by_name: null })],
  ])('refuses %s', (_label, body) => {
    expect(parseBundleChange(body)).toBeUndefined();
  });
});

describe('parseBundleChangeList: the history of one person', () => {
  const OTHER_CHANGE = 'e1000000-0000-4000-8000-000000000002';

  it('accepts the history newest first, as the server ordered it, and an empty one', () => {
    const older = decidedChangeFixture({
      id: OTHER_CHANGE,
      proposed_at: '2026-11-01T09:00:00.000Z',
    });
    expect(parseBundleChangeList({ items: [bundleChangeFixture(), older] }, STAFF_ID)).toEqual([
      bundleChangeFixture(),
      older,
    ]);
    expect(parseBundleChangeList({ items: [] }, STAFF_ID)).toEqual([]);
  });

  it('takes the person asked for whatever the case of either', () => {
    expect(
      parseBundleChangeList({ items: [bundleChangeFixture()] }, STAFF_ID.toUpperCase()),
    ).toHaveLength(1);
  });

  // Break caught: a list from another version or another person read as this person's history, or a list a decision cannot name its proposal from.
  it.each([
    ['a body that is not an object', []],
    ['no items', {}],
    ['items that are not a list', { items: 'x' }],
    // The envelope is closed (`additionalProperties: false`).
    ['a field beside the items', { items: [], next_page_token: null }],
    ['an entry that is not a change', { items: [bundleChangeFixture(), { id: OTHER_CHANGE }] }],
    [
      'a change of another person',
      {
        items: [bundleChangeFixture({ staff_identity_id: '66666666-7777-4888-9999-aaaaaaaaaaaa' })],
      },
    ],
    ['the same change twice', { items: [decidedChangeFixture(), decidedChangeFixture()] }],
    [
      'two changes awaiting a decision',
      { items: [bundleChangeFixture(), bundleChangeFixture({ id: OTHER_CHANGE })] },
    ],
  ])('refuses %s', (_label, body) => {
    expect(parseBundleChangeList(body, STAFF_ID)).toBeUndefined();
  });
});

/**
 * **The history has no ceiling of the portal's own** (the external review, finding 6). The API promises every proposal of a person and does not page the list (`listStaffBundleChanges`, "Not paged"), so
 * a count the portal chose would throw away a whole valid history at one entry too many, and the new proposal that made it so long could not be found, or decided, through the panel. What the guard
 * judges is each entry and the list as a whole (one person, no change twice, at most one awaiting a decision), however long it is.
 */
describe('parseBundleChangeList: a long history', () => {
  const idOf = (position: number): string =>
    `e2000000-0000-4000-8000-${String(position).padStart(12, '0')}`;
  /** `count` valid changes of the person, newest first: all decided, but the one at `open` (the person's open proposal), when there is one. */
  const history = (count: number, open?: number): Record<string, unknown>[] =>
    Array.from({ length: count }, (_, position) =>
      position === open
        ? bundleChangeFixture({ id: idOf(position) })
        : decidedChangeFixture({ id: idOf(position) }),
    );

  // Break caught: a history of exactly the ceiling taken for one, and one entry more refused, so that the person's open proposal is lost with the rest.
  it.each([
    ['of 500 changes, the open proposal the 500th', 500, 499],
    ['of 501 changes, the open proposal the 501st', 501, 500],
    ['of 501 changes, the open proposal the first', 501, 0],
    ['of 501 changes, none awaiting a decision', 501, undefined],
    ['of 1000 changes, the open proposal in the middle', 1000, 500],
    ['of 5000 changes, the open proposal the 5000th', 5000, 4999],
  ] as const)('accepts a valid history %s', (_label, count, open) => {
    const changes = parseBundleChangeList({ items: history(count, open) }, STAFF_ID);

    expect(changes).toHaveLength(count);
    expect(changes?.map((change) => change.id)).toEqual(
      Array.from({ length: count }, (_, position) => idOf(position)),
    );
    // The open one is found wherever it sits in the list, and it is the one that was sent.
    const awaiting = changes?.filter((change) => change.state === 'PROPOSED');
    expect(awaiting?.map((change) => change.id)).toEqual(open === undefined ? [] : [idOf(open)]);
  });

  // Break caught: the judgement of each entry given up for a long list, as if a count could stand for it.
  it.each([
    ['an entry that is not a change', [...history(500), {}]],
    ['an entry that is not a change, in the middle', [...history(250), {}, ...history(250)]],
    [
      'a change of another person',
      [
        ...history(500),
        decidedChangeFixture({
          id: idOf(900),
          staff_identity_id: '66666666-7777-4888-9999-aaaaaaaaaaaa',
        }),
      ],
    ],
    ['a change listed twice', [...history(500), decidedChangeFixture({ id: idOf(7) })]],
    [
      'two changes awaiting a decision',
      [...history(500, 100), bundleChangeFixture({ id: idOf(900) })],
    ],
    [
      'a decided change with no decider',
      [...history(500), decidedChangeFixture({ id: idOf(900), approved_by: null })],
    ],
  ])('still refuses a long history with %s', (_label, items) => {
    expect(parseBundleChangeList({ items }, STAFF_ID)).toBeUndefined();
  });

  it('still takes the envelope for what it is, however long the list: no field beside the items', () => {
    expect(
      parseBundleChangeList({ items: history(501, 500), next_page_token: null }, STAFF_ID),
    ).toBeUndefined();
  });
});
