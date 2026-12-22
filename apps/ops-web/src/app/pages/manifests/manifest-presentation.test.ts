import { describe, expect, it } from 'vitest';

import type { StopView } from '../../../platform/manifest/manifest-shape';
import { skipReasonText, STOP_STATUS_MAP, stopStatusOf } from './manifest-presentation';

const skipped = (reason_code: string): StopView =>
  ({ state: 'SKIPPED', skipped: { reason_code } }) as StopView;

describe('a stop the system skipped is told as why', () => {
  // Break caught (SLICE-002, task C3): a stop taken off a draft drawn as cancelled with its run, or told as an officer's reason missing from the list.
  it.each([
    ['REQUEST_CANCELLED', 'Cancelled with its request'],
    ['MANIFEST_CANCELLED', 'Cancelled with the pickup run'],
    ['STOP_REMOVED', 'Taken off the run'],
  ])('%s', (reason, label) => {
    expect(STOP_STATUS_MAP[stopStatusOf(skipped(reason))].label).toBe(label);
    expect(skipReasonText(skipped(reason), [])).not.toContain('not in the current list');
  });
});
