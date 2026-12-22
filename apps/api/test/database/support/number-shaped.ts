import { maskPhoneNumbers } from '../../../src/platform/audit/phone-in-text.js';

/**
 * Where a number-shaped text stands in an answer, by real JSON: the paths of the strings of a JSON value that the rule the portal and the staff lists apply to a person's words would change
 * (`maskPhoneNumbers`: any run of seven digits or more and a number's shapes). Array positions are folded into `[]`. An identifier or a digest is not a person's words (and a long run of its digits is not a
 * number): it is never read. Shared by the inventory of what each role is given (`staff-payload-inventory.db.test.ts`) and the proof of what a replay gives (`staff-answers-replay.db.test.ts`).
 */
const OPAQUE = /^(?:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|[0-9a-f]{32,})$/i;

export function numberShapedPaths(
  value: unknown,
  path = '',
  found = new Set<string>(),
): Set<string> {
  if (typeof value === 'string') {
    if (!OPAQUE.test(value) && maskPhoneNumbers(value) !== value) found.add(path);
  } else if (Array.isArray(value)) {
    for (const item of value) numberShapedPaths(item, `${path}[]`, found);
  } else if (value !== null && typeof value === 'object') {
    for (const [key, inner] of Object.entries(value)) {
      numberShapedPaths(inner, path === '' ? key : `${path}.${key}`, found);
    }
  }
  return found;
}
