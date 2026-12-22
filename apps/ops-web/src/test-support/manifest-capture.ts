import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

/**
 * The drafts the API really answered (Batch 13, C1): `test/fixtures/manifests/*.json`, each the whole body `getPickupManifest` gave in `apps/api/test/database/pickup-manifest-stops.db.test.ts`
 * ("keeps 64 claims and one stop taken off" and "keeps 32 claims and 33 stops taken off"), written there when `MELARC_CAPTURE_MANIFEST_FIXTURES` names the folder and never written or edited by hand.
 * A test that needs a draft with a history longer than its claims is built from them. A test runner imports it; the browser specs do not.
 */
const FIXTURES = resolve(import.meta.dirname, '../../test/fixtures/manifests');

export function capturedManifest(name: string): Record<string, unknown> {
  return JSON.parse(readFileSync(resolve(FIXTURES, `${name}.json`), 'utf8')) as Record<
    string,
    unknown
  >;
}
