import { describe, expect, it } from 'vitest';

import {
  ACCOUNT_IDENTIFIER_ALPHABET,
  ACCOUNT_IDENTIFIER_PATTERN,
} from '../platform/auth/vendor/vendor-vocabulary.js';
import {
  IDENTIFIER_ATTEMPTS,
  drawAccountIdentifier,
  insertWithFreeIdentifier,
} from './vendor-account-identifier.js';

const SHAPE = new RegExp(ACCOUNT_IDENTIFIER_PATTERN);

describe('drawAccountIdentifier', () => {
  // Break caught: a draw outside the alphabet of the standard (a 0, O, 1, I or L that a person would mistype), or of the wrong length.
  it('draws eight characters of the alphabet, every time', () => {
    for (let index = 0; index < 500; index += 1) {
      expect(drawAccountIdentifier()).toMatch(SHAPE);
    }
  });

  // Break caught: a source that is not uniform or not wide (a counter, a modulo of a small number): every symbol of the alphabet turns up, and draws differ.
  it('reaches every symbol of the alphabet and does not repeat itself', () => {
    const seen = new Set<string>();
    const drawn = new Set<string>();
    for (let index = 0; index < 2000; index += 1) {
      const identifier = drawAccountIdentifier();
      drawn.add(identifier);
      for (const symbol of identifier) seen.add(symbol);
    }
    expect([...seen].toSorted()).toEqual(ACCOUNT_IDENTIFIER_ALPHABET.split('').toSorted());
    expect(drawn.size).toBe(2000);
  });
});

describe('insertWithFreeIdentifier', () => {
  // Break caught: a draw already taken ending the creation, or a retry that draws the same identifier again.
  it('draws again when the index says the identifier is taken, and returns the one that was taken', async () => {
    const draws = ['TAKEN222', 'TAKEN333', 'FREE4444'];
    const offered: string[] = [];
    const identifier = await insertWithFreeIdentifier(
      (candidate) => {
        offered.push(candidate);
        return Promise.resolve(candidate === 'FREE4444');
      },
      { draw: () => draws.shift() ?? 'NONE' },
    );
    expect(identifier).toBe('FREE4444');
    expect(offered).toEqual(['TAKEN222', 'TAKEN333', 'FREE4444']);
  });

  it('gives up after its attempts, with no identifier and a failure that is not the caller’s', async () => {
    let attempts = 0;
    await expect(
      insertWithFreeIdentifier(() => {
        attempts += 1;
        return Promise.resolve(false);
      }),
    ).rejects.toThrow(/No free account identifier/);
    expect(attempts).toBe(IDENTIFIER_ATTEMPTS);
  });
});
