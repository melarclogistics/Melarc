import { randomInt } from 'node:crypto';

import {
  ACCOUNT_IDENTIFIER_ALPHABET,
  ACCOUNT_IDENTIFIER_LENGTH,
} from '../platform/auth/vendor/vendor-vocabulary.js';

/**
 * A new account identifier (SECURITY_DESIGN.md section 13.7a; S8.9): eight characters of the alphabet of 31 symbols, each drawn from the platform's cryptographically
 * secure source (`crypto.randomInt`, which is uniform: no modulo bias), so that identifiers are neither sequential nor guessable. It is what the vendor types at
 * sign-in beside its secret; it is **not a secret and not a control**, and the unique index of the table, not this function, is what makes it unique: the creation
 * draws again when the index says the identifier is taken. (The fixture tool, which the API does not import, draws its own.)
 */
export function drawAccountIdentifier(): string {
  let drawn = '';
  for (let index = 0; index < ACCOUNT_IDENTIFIER_LENGTH; index += 1) {
    drawn += ACCOUNT_IDENTIFIER_ALPHABET.charAt(randomInt(ACCOUNT_IDENTIFIER_ALPHABET.length));
  }
  return drawn;
}

/** How many times the creation draws before it gives up: 31^8 identifiers make even one repeat a rare event, and eight in a row is a defect. */
export const IDENTIFIER_ATTEMPTS = 8;

/**
 * Inserts with a free identifier: `insert` is given a draw and answers whether the unique index took it (`true`) or it was already another account's (`false`, with nothing
 * written), in which case another is drawn. Returns the identifier that was taken. `draw` and `attempts` are for the test of the retry.
 */
export async function insertWithFreeIdentifier(
  insert: (identifier: string) => Promise<boolean>,
  options: { readonly draw?: () => string; readonly attempts?: number } = {},
): Promise<string> {
  const draw = options.draw ?? drawAccountIdentifier;
  const attempts = options.attempts ?? IDENTIFIER_ATTEMPTS;
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    const identifier = draw();
    if (await insert(identifier)) return identifier;
  }
  throw new Error('No free account identifier was found');
}
