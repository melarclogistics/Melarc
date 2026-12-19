import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { describe, expect, it } from 'vitest';

/**
 * The rule that masks a number typed into the words of a parcel exists twice: in the API, where the queue and the held list apply it, and in the Ops Portal, where the judges of the planning and run
 * screens apply it to what they draw (B9-07). **A rule that exists twice drifts**, so this reads both files and fails when the block of the rule differs by a character (line endings aside).
 */
const API = resolve(import.meta.dirname, '../../api/src/platform/audit/phone-in-text.ts');
const OPS = resolve(import.meta.dirname, '../src/platform/dispatch/mask-numbers.ts');
const START = "/**\n * The telephone numbers in a person's words";

function ruleOf(path: string): string {
  const text = readFileSync(path, 'utf8').replaceAll('\r\n', '\n');
  const at = text.indexOf(START);
  expect(at, `${path} holds the rule`).toBeGreaterThanOrEqual(0);
  return text.slice(at);
}

describe('the rule that masks a number in free text', () => {
  // Break caught: the API's rule changed (a new separator, a new kept form) and the Ops Portal went on masking by the old one, or the other way round.
  it('is the same in the API and in the Ops Portal', () => {
    expect(ruleOf(OPS)).toBe(ruleOf(API));
  });
});
