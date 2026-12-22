import { describe, expect, it } from 'vitest';

import { orderKey } from '../hub-orders/use-orders-queries';
import { LOCATION_ORDER_ID } from '../../test-support/location-data';
import { confirmationRecordKey } from './use-confirmation-queries';
import { ANY_RUN_KEY, locationChangesKey } from './use-location-queries';
import { runKey, runReadKey } from './use-run-queries';

/**
 * The keys the screen of an order's changed place reads and tells (`use-location-queries.ts`): its own are one family under the order, and the one it names for every run is the prefix of the keys the run's
 * page reads under, so that a decision that moves a draft is told to every run that is open.
 */
describe('the keys of the requests to change the place', () => {
  it('are one family under the order', () => {
    expect(locationChangesKey(LOCATION_ORDER_ID)).toEqual([
      'dispatch',
      'location',
      LOCATION_ORDER_ID,
    ]);
    // Another order is another family, and no read of the call or of the order is in this one.
    expect(locationChangesKey('other')).not.toEqual(locationChangesKey(LOCATION_ORDER_ID));
    expect(confirmationRecordKey(LOCATION_ORDER_ID)[1]).not.toBe('location');
    expect(orderKey(LOCATION_ORDER_ID)[0]).not.toBe('dispatch');
  });

  // Break caught: the prefix for every run drifting from the key a run is read under, so that a decision tells no run that a draft moved.
  it('tell every run that is read, under whatever key the run’s own read has', () => {
    for (const key of [runKey('a-run'), runReadKey('a-run')]) {
      expect(key.slice(0, ANY_RUN_KEY.length)).toEqual([...ANY_RUN_KEY]);
    }
  });
});
