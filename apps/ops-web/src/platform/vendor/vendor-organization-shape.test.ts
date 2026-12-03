import { describe, expect, it } from 'vitest';

import {
  pendingOrganizationFixture,
  vendorOrganizationFixture,
} from '../../test-support/vendor-fixture';
import { parseVendorOrganization, parseVendorOrganizationPage } from './vendor-organization-shape';

describe('the judgement of an application', () => {
  it('accepts what the contract gives, approved or waiting', () => {
    expect(parseVendorOrganization(vendorOrganizationFixture())).toEqual(
      vendorOrganizationFixture(),
    );
    expect(parseVendorOrganization(pendingOrganizationFixture())).toEqual(
      pendingOrganizationFixture(),
    );
  });

  // Break caught: a guard that copies the answer whole, so a field a server should never send (an address, a link) has somewhere to go.
  it('reads the fields it knows and no other: an address, a secret or a link has nowhere to go', () => {
    const parsed = parseVendorOrganization({
      ...pendingOrganizationFixture(),
      recovery_email: 'leak@example.test',
      recovery_phone: '+233000000999',
      setup_link: 'https://x.test/setup#token=abc',
      secret: 'hunter2',
    });

    expect(parsed).toEqual(pendingOrganizationFixture());
    expect(JSON.stringify(parsed)).not.toMatch(/leak@|999|token=abc|hunter2/);
  });

  it.each([
    ['a status it has no words for', { operational_status: 'ARCHIVED' }],
    ['no hub', { responsible_hub_id: undefined }],
    ['a legal name that is not a line', { legal_name: 'two\nlines' }],
    ['an unknown channel kind', { delivery_channel: 'SMS' }],
    ['a flag that is not a flag', { has_recovery_email: 'yes' }],
    ['a maker that is not an identifier', { created_by: 'someone' }],
  ])('refuses an application with %s', (_what, change) => {
    expect(parseVendorOrganization({ ...pendingOrganizationFixture(), ...change })).toBeUndefined();
  });

  it('refuses what is not an object', () => {
    for (const body of [null, undefined, 'x', 3, []]) {
      expect(parseVendorOrganization(body)).toBeUndefined();
    }
  });
});

describe('the judgement of a page of applications', () => {
  it('accepts a page with its next token, or without one', () => {
    const items = [vendorOrganizationFixture()];
    expect(parseVendorOrganizationPage({ items, next_page_token: null })).toEqual({
      items,
      nextPageToken: null,
    });
    expect(parseVendorOrganizationPage({ items, next_page_token: 'abc' })?.nextPageToken).toBe(
      'abc',
    );
  });

  // Break caught: a page with one item the screens may not show, drawn as the rest of the queue.
  it('refuses a whole page when one item is not one the screens may show, and a bad token', () => {
    expect(
      parseVendorOrganizationPage({
        items: [vendorOrganizationFixture(), { id: 'x' }],
        next_page_token: null,
      }),
    ).toBeUndefined();
    expect(parseVendorOrganizationPage({ items: [], next_page_token: '' })).toBeUndefined();
    expect(parseVendorOrganizationPage({ items: 'no', next_page_token: null })).toBeUndefined();
  });
});
