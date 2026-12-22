import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

import {
  inGroup,
  isAdministratorSetup,
  isDeliveryWalk,
  JOURNEY_GROUPS,
  journeyGroupFrom,
} from './journey-groups.ts';

/**
 * The two groups of the staff journeys (the hosted run on 74c3f195 of 22 December 2026: the plain-HTTP job and the HTTPS shard of Chromium could not walk the staff journeys and the delivery walk of SLICE-002 within the
 * 26 minutes a step may last, and a job may last 30 at most). The titles are read from the list's own text, so that a journey added to the list is put in a group by what its title says, and a test fails when it is in none.
 */
const TITLES = [
  ...readFileSync(fileURLToPath(new URL('./staff-journeys.ts', import.meta.url)), 'utf8').matchAll(
    /^\s{4}title:\s*\n?\s*'((?:[^'\\]|\\.)*)',\s*$/gm,
  ),
].map((match) => (match[1] ?? '').replaceAll("\\'", "'"));

describe('the groups of the staff journeys', () => {
  // Break caught: the list read as empty (a regular expression that no longer matches the way the titles are written), which would make every other case here pass on nothing.
  it('reads every journey of the list by its title', () => {
    expect(TITLES.length).toBeGreaterThanOrEqual(35);
    expect(new Set(TITLES).size, 'a title is the journey’s name and is never repeated').toBe(
      TITLES.length,
    );
  });

  // Break caught: a journey in no group (never walked by CI), or the delivery walk left in the staff group (the HTTPS jobs would be as long as before the split).
  it('puts every journey in a group, the delivery walk in the delivery group and in no other, and the rest in the staff group', () => {
    const walk = TITLES.filter(isDeliveryWalk);
    expect(walk.length, 'the delivery walk of E6').toBeGreaterThanOrEqual(13);
    for (const title of TITLES) {
      expect(inGroup(title, 'all'), title).toBe(true);
      expect(inGroup(title, 'staff'), title).toBe(!isDeliveryWalk(title));
      expect(inGroup(title, 'delivery'), title).toBe(
        isDeliveryWalk(title) || isAdministratorSetup(title),
      );
      expect(inGroup(title, 'staff') || inGroup(title, 'delivery'), `${title} is walked`).toBe(
        true,
      );
    }
  });

  // Break caught: the two journeys the delivery walk stands on (the setup of the two bootstrap administrators) left out of its group, so that its prelude finds nobody to sign in as, or put after the walk.
  it('makes the delivery group the two administrators’ journeys and then the walk, in the list’s order', () => {
    const delivery = TITLES.filter((title) => inGroup(title, 'delivery'));
    expect(delivery.slice(0, 2)).toEqual(TITLES.filter(isAdministratorSetup));
    expect(delivery.slice(0, 2).map((title) => title.slice(0, 5))).toEqual(['row 4', 'row 4']);
    expect(delivery.slice(2).every(isDeliveryWalk)).toBe(true);
    expect(delivery.slice(2)).toEqual(TITLES.filter(isDeliveryWalk));
    expect(TITLES.indexOf(delivery[1] ?? '')).toBeLessThan(TITLES.indexOf(delivery[2] ?? ''));
  });

  // Break caught: the staff group walking the walk (no job fits), or losing a journey that is evidence of an engine.
  it('keeps the journeys that are evidence of an engine in the staff group, in the list’s order', () => {
    const staff = TITLES.filter((title) => inGroup(title, 'staff'));
    expect(staff.length + TITLES.filter(isDeliveryWalk).length).toBe(TITLES.length);
    expect(staff.some(isDeliveryWalk)).toBe(false);
    expect(staff.some((title) => title.startsWith('AC-133 to AC-139'))).toBe(true);
    expect(staff.some((title) => title.startsWith('SLICE-009, Milestone D (2)'))).toBe(true);
  });
});

describe('the variable that chooses the group', () => {
  // Break caught: a value that is a typo read as "all", so that a job walks the whole list and no longer fits its limit; or a blank taken for a group.
  it('takes the fallback when it is unset or blank, and the group it names otherwise', () => {
    expect(journeyGroupFrom(undefined, 'staff')).toBe('staff');
    expect(journeyGroupFrom('', 'all')).toBe('all');
    expect(journeyGroupFrom('   ', 'delivery')).toBe('delivery');
    for (const group of JOURNEY_GROUPS) {
      expect(journeyGroupFrom(group, 'staff')).toBe(group);
      expect(journeyGroupFrom(` ${group} `, 'staff')).toBe(group);
    }
  });

  it.each(['Staff', 'deliveries', 'delivery,staff', 'none', '0'])(
    'refuses %s, which is not a group, and never reads it as the whole list',
    (value) => {
      expect(() => journeyGroupFrom(value, 'all')).toThrow(/is not a group of the journeys/);
    },
  );
});
