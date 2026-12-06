import { describe, expect, it } from 'vitest';

import { arrivalsAfter, MAX_GRANT_LENGTH, tokenFromHash, type Arrivals } from './grant-fragment';

/** A grant as the API makes one: 32 random bytes as 43 characters of unpadded base64url. */
const GRANT = 'kJ3x9Qm2-Zt7_VbN4wYc8LdR1pHs5GfXaUe6OiTjA0E';

describe('tokenFromHash: the grant a link carries in its fragment', () => {
  it('reads the token of "#token=<token>"', () => {
    expect(GRANT).toHaveLength(43);
    expect(tokenFromHash(`#token=${GRANT}`)).toBe(GRANT);
  });

  it('decodes a percent-encoded token', () => {
    expect(tokenFromHash('#token=abc%2Bdef%2Fghi%3D')).toBe('abc+def/ghi=');
  });

  // Break caught: a page that treats "no token" as a token, so an empty link opens a form that cannot succeed, or sends nothing meaningful.
  it.each(['', '#', '#token=', '#token', '#Token=abc', '#other=abc', 'token=abc'])(
    'reads nothing from %j',
    (hash) => {
      expect(tokenFromHash(hash)).toBeUndefined();
    },
  );

  // Break caught: a fragment with more in it than the link carries being read as if it were the link: the extra part is not ours.
  it.each(['#token=abc&token=def', '#token=abc&x=1', '#x=1&token=abc', '#token=abc#more'])(
    'reads nothing from a fragment with more than the token: %j',
    (hash) => {
      expect(tokenFromHash(hash)).toBeUndefined();
    },
  );

  // Break caught: a control character or a space in a grant reaching a request body, a header or a log.
  it.each([
    '#token=%00',
    '#token=ab%0Acd',
    '#token=ab%20cd',
    '#token=ab%09cd',
    '#token=%7F',
    '#token=%C2%A0',
  ])('refuses a token with a control, a space or a non-printing character: %j', (hash) => {
    expect(tokenFromHash(hash)).toBeUndefined();
  });

  it.each([
    '#token=%E0%A4%A',
    '#token=%',
    '#token=%ZZ',
    '#token=a+b',
    '#token=a b',
    '#token=<script>',
  ])('refuses a token that is not made of the characters of a link: %j', (hash) => {
    expect(tokenFromHash(hash)).toBeUndefined();
  });

  // Break caught: an unbounded value being held and sent: a grant is short, and a very long fragment is not one.
  it('refuses a token longer than the bound', () => {
    expect(tokenFromHash(`#token=${'a'.repeat(MAX_GRANT_LENGTH)}`)).toBe(
      'a'.repeat(MAX_GRANT_LENGTH),
    );
    expect(tokenFromHash(`#token=${'a'.repeat(MAX_GRANT_LENGTH + 1)}`)).toBeUndefined();
  });

  it('does not decide what a grant looks like beyond what a link can carry, because the server judges the grant', () => {
    expect(tokenFromHash('#token=short')).toBe('short');
    expect(tokenFromHash('#token=A_b-C.d~e')).toBe('A_b-C.d~e');
  });
});

/**
 * The links that arrive in an address, counted from the fragments it is seen to hold (the review of 6 December 2026). The rule is the fragment's own
 * and not the location's key: a link followed in a browser by its address (a navigation to a fragment) is a location with no history state, which
 * every such location shares, so two links opened one after the other in a tab have the same key, and a count that used it would miss the second.
 */
describe('arrivalsAfter: the links that arrive in an address', () => {
  const NONE: Arrivals = { present: false, count: 0 };
  const seen = (...hashes: string[]): Arrivals =>
    hashes.reduce((so_far, hash) => arrivalsAfter(so_far, hash), NONE);

  it('counts nothing for an address that holds no fragment', () => {
    expect(seen('')).toEqual({ present: false, count: 0 });
    expect(seen('', '', '')).toEqual({ present: false, count: 0 });
  });

  it('counts a fragment that is there when the page is first seen', () => {
    expect(seen(`#token=${GRANT}`).count).toBe(1);
  });

  // Break caught: the page's own removal of the fragment counted as another link, which would begin the page afresh in the middle of what it was doing.
  it('does not count the removal of the fragment, nor the same fragment seen again while it is still there', () => {
    expect(seen(`#token=${GRANT}`, '').count).toBe(1);
    expect(seen(`#token=${GRANT}`, `#token=${GRANT}`, '').count).toBe(1);
  });

  // Break caught (the review of 6 December 2026): a second link not counted because the first was, and the page kept the first's refusal.
  it('counts each fragment that arrives after the last was removed, the same link again and a damaged one included', () => {
    expect(seen(`#token=${GRANT}`, '', `#token=${GRANT}`).count).toBe(2);
    expect(seen(`#token=${GRANT}`, '', '#token=a&token=b').count).toBe(2);
    expect(
      seen(`#token=${GRANT}`, '', '#token=abc', '', '#id=x', '', `#token=${GRANT}`).count,
    ).toBe(4);
  });

  // Break caught (GBT-W16): the fragment, which holds the token, kept in the page's state for the next comparison, where nothing lets it go.
  it('remembers only that a fragment was there, and nothing of what it held', () => {
    const state = seen(`#token=${GRANT}`);

    expect(state).toEqual({ present: true, count: 1 });
    expect(JSON.stringify(state)).not.toContain(GRANT);
  });
});
