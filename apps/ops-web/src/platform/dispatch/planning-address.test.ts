import { describe, expect, it } from 'vitest';

import { planningAddressOf, planningPathOf } from './planning-address';

/**
 * The day and the hub that the pool and the builder hand each other in the address (SLICE-002, Batch 12, finding F): what is read from an address is read strictly (a value that is not exactly a whole,
 * real day or a hub's identifier is no value), and what is written into one is what was judged, never what was typed. A day and a hub's identifier are no secret: they are what the officer is looking at.
 */
const HUB = '5b6c7d8e-9f01-4a2b-8c3d-4e5f6a7b8c9d';
const params = (search: string) => new URLSearchParams(search);

describe('the day and hub read from an address', () => {
  // Break caught: a pool's day lost on the way to the builder, which opened on today for an officer who had planned another day.
  it('reads a whole, real day and the identifier of a hub', () => {
    expect(planningAddressOf(params(`date=2026-12-22&hub=${HUB}`))).toEqual({
      day: '2026-12-22',
      hubId: HUB,
    });
  });

  it('reads each of the two alone, and nothing from an address that has neither', () => {
    expect(planningAddressOf(params('date=2026-12-22'))).toEqual({
      day: '2026-12-22',
      hubId: undefined,
    });
    expect(planningAddressOf(params(`hub=${HUB}`))).toEqual({ day: undefined, hubId: HUB });
    expect(planningAddressOf(params(''))).toEqual({ day: undefined, hubId: undefined });
  });

  // Break caught: a day that only looks like one taken for the day (a month that does not have it, a text, a date with a time, a year that a person has not finished typing), so that the page says it shows a day it does not.
  it.each([
    ['a day its month does not have', '2026-02-30'],
    ['a month that does not exist', '2026-13-01'],
    ['a word', 'tomorrow'],
    ['a day with one digit', '2026-12-2'],
    ['the day-first form the field is typed in', '22/12/2026'],
    ['nothing', ''],
    ['a year before 1000, which no whole day of the date field has', '0999-12-22'],
    ['a date with a time', '2026-12-22T00:00:00Z'],
    ['a day with a space after it', '2026-12-22 '],
    ['a day with a space before it', ' 2026-12-22'],
    ['a day with another after it', '2026-12-22,2026-12-23'],
  ])('takes %s for no day', (_label, value) => {
    expect(planningAddressOf(new URLSearchParams({ date: value })).day).toBeUndefined();
  });

  // Break caught: anything that is not an identifier taken for a hub, so that a word, a wildcard or a path is sent to the server as the hub of a pool.
  it.each([
    ['a word', 'all'],
    ['a wildcard', '*'],
    ['a path', '../hubs'],
    ['nothing', ''],
    ['an identifier with a character too many', `${HUB}0`],
    ['an identifier cut short', HUB.slice(0, -1)],
    ['an identifier with a space', ` ${HUB}`],
    ['two identifiers', `${HUB},${HUB}`],
  ])('takes %s for no hub', (_label, value) => {
    expect(planningAddressOf(new URLSearchParams({ hub: value })).hubId).toBeUndefined();
  });

  it('reads only the first of a value given twice, as the router does, and not a list', () => {
    expect(planningAddressOf(params(`date=2026-12-22&date=2026-12-23&hub=${HUB}`)).day).toBe(
      '2026-12-22',
    );
  });
});

describe('the address built for the other planning page', () => {
  it('carries the day and the hub, in that order, on the path asked for', () => {
    expect(planningPathOf('/delivery-runs/new', { day: '2026-12-22', hubId: HUB })).toBe(
      `/delivery-runs/new?date=2026-12-22&hub=${HUB}`,
    );
    expect(planningPathOf('/ready-pool', { day: '2026-12-22', hubId: HUB })).toBe(
      `/ready-pool?date=2026-12-22&hub=${HUB}`,
    );
  });

  it('carries what it has, and leaves the page’s own default where it has nothing', () => {
    expect(planningPathOf('/delivery-runs/new', { day: '2026-12-22', hubId: undefined })).toBe(
      '/delivery-runs/new?date=2026-12-22',
    );
    expect(planningPathOf('/delivery-runs/new', { day: undefined, hubId: HUB })).toBe(
      `/delivery-runs/new?hub=${HUB}`,
    );
    expect(planningPathOf('/delivery-runs/new', { day: undefined, hubId: undefined })).toBe(
      '/delivery-runs/new',
    );
  });

  // Break caught: a value written into an address as it was typed, so that a text with a delimiter in it makes a second parameter or a path.
  it('writes only a day and a hub that would be read back, and never a value as it was typed', () => {
    expect(planningPathOf('/ready-pool', { day: '2026-12-22&hub=evil', hubId: `${HUB}&x=1` })).toBe(
      '/ready-pool',
    );
    expect(planningPathOf('/ready-pool', { day: '2026-02-30', hubId: 'all' })).toBe('/ready-pool');
  });

  it('is read back as it was written', () => {
    const written = planningPathOf('/ready-pool', { day: '2031-06-02', hubId: HUB });
    const read = planningAddressOf(new URL(written, 'http://x/').searchParams);
    expect(read).toEqual({ day: '2031-06-02', hubId: HUB });
  });
});
