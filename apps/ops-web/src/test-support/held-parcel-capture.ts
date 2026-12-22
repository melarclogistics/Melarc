import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

/**
 * The held parcels the API really sent (Batch 13, A2): `test/fixtures/held-parcels/*.json`, each the page of one item that `listHeldParcels` answered in `apps/api/test/database/holding-repairs.db.test.ts` ("the one extension is
 * offered by the server"), written there when `MELARC_CAPTURE_HELD_PARCEL_FIXTURES` names the folder, and never written by hand from the contract. A test of the screen that needs a parcel in one of those situations (a first
 * grant for Senior Ops, the same parcel for an officer who is not senior, an extension that is running, one that has run out) is built from them, so that what the screen is shown is what the API gives. A test runner imports it;
 * the browser specs do not.
 */
const FIXTURES = resolve(import.meta.dirname, '../../test/fixtures/held-parcels');

export interface CapturedHeldPage {
  readonly items: Record<string, unknown>[];
  readonly next_page_token: string | null;
}

/** The page of one item the API answered, as a record. */
export function capturedHeldPage(name: string): CapturedHeldPage {
  return JSON.parse(readFileSync(resolve(FIXTURES, `${name}.json`), 'utf8')) as CapturedHeldPage;
}

/** The one item of a captured page. */
export function capturedHeld(name: string): Record<string, unknown> {
  const item = capturedHeldPage(name).items[0];
  if (item === undefined) throw new Error(`${name} holds no item`);
  return item;
}
