import { describe, expect, it } from 'vitest';

import {
  accepted,
  appliedByRule,
  declined,
  decidedAnswer,
  exactSameDayAgreement,
  locationChange,
  locationList,
  place,
  REQUEST_A,
} from '../../test-support/location-data';
import {
  parseLocationChange,
  parseLocationChangeList,
  parseLocationDecided,
  waitingRequestOf,
} from './location-shape';

/**
 * What the screen of an order's changed place believes of an answer (`location-shape.ts`): every member the contract requires is there (a missing one refuses the answer whole, and `null` is told from
 * absent), a value outside an enumeration or a request that contradicts itself is not the API's, only the address and the landmark of a place are read, and **every free text is masked of a number**
 * (a number typed into an address, a landmark or a note is never read off a list). The requests keep the order the API gave them: newest first.
 */
const asBody = (value: unknown): Record<string, unknown> => ({
  ...(value as Record<string, unknown>),
});
const without = (value: unknown, member: string): Record<string, unknown> =>
  Object.fromEntries(Object.entries(asBody(value)).filter(([key]) => key !== member));

describe('a request to change the place', () => {
  it('reads a request that waits, with who asked, who recorded it and both places', () => {
    const request = parseLocationChange(locationChange());
    expect(request).toEqual({
      id: REQUEST_A,
      requested_by: 'RECIPIENT',
      recorded_by_type: 'RIDER',
      recorded_at: '2026-12-19T08:30:00.000Z',
      original: { address: '12 Palm Road, Osu, Accra', landmark: 'Opposite the pharmacy' },
      requested: { address: '4 Cedar Lane, Labone, Accra', landmark: 'By the blue gate' },
      note: 'The recipient is at the shop from now on.',
      attempt_id: null,
      agreement: null,
      decision: null,
      decided_at: null,
      decided_by_type: null,
      decision_note: null,
    });
  });

  it('reads each outcome: applied by rule, accepted, declined and applied by a change', () => {
    expect(parseLocationChange(appliedByRule())).toMatchObject({
      decision: 'APPLIED_BY_RULE',
      decided_by_type: 'SYSTEM',
      agreement: { agreed_by: 'RECIPIENT', route_workable: true, applied: true },
    });
    expect(parseLocationChange(accepted())).toMatchObject({
      decision: 'ACCEPTED',
      decided_by_type: 'STAFF',
    });
    expect(parseLocationChange(declined())).toMatchObject({
      decision: 'DECLINED',
      decision_note: 'The recipient asked for the old place again.',
    });
    expect(
      parseLocationChange(
        locationChange({
          decision: 'APPLIED_BY_CHANGE',
          decided_at: '2026-12-19T09:00:00.000Z',
          decided_by_type: 'STAFF',
        }),
      ),
    ).toMatchObject({ decision: 'APPLIED_BY_CHANGE', decided_by_type: 'STAFF' });
  });

  // Break caught: a place read whole, so that a pin, a coordinate or a link that the contract lets the place carry is drawn or kept.
  it('reads the address and the landmark of a place and nothing else', () => {
    const request = parseLocationChange(
      locationChange({
        requested: {
          ...place('4 Cedar Lane, Labone, Accra', 'By the blue gate'),
          latitude: 5.6037,
          map_link: 'https://maps.example/planted',
        },
      }),
    );
    expect(request?.requested).toEqual({
      address: '4 Cedar Lane, Labone, Accra',
      landmark: 'By the blue gate',
    });
    expect(JSON.stringify(request)).not.toContain('5.6037');
    expect(JSON.stringify(request)).not.toContain('planted');
  });

  // Break caught: a missing required member read as nothing, so that an answer that is not the API's is drawn as a request with a blank where its decision should be.
  it.each([
    'id',
    'requested_by',
    'recorded_by_type',
    'recorded_at',
    'original',
    'requested',
    'agreement',
    'decision',
    'decided_at',
    'decided_by_type',
    'decision_note',
  ])('refuses a request that lacks %s', (member) => {
    expect(parseLocationChange(without(locationChange(), member))).toBeUndefined();
    expect(parseLocationChange(without(appliedByRule(), member))).toBeUndefined();
  });

  // Break caught: an optional member that is absent refusing the whole answer, or a null drawn as a value.
  it('reads the optional members that are absent as none', () => {
    const request = parseLocationChange({
      ...without(without(locationChange(), 'note'), 'attempt_id'),
      original: { address: '12 Palm Road' },
      agreement: { agreed_by: 'RECIPIENT', service_date: '2026-12-19', applied: false },
    });
    expect(request).toMatchObject({
      note: null,
      attempt_id: null,
      original: { address: '12 Palm Road' },
      agreement: { route_workable: null, applied: false },
    });
    expect(request?.original).not.toHaveProperty('landmark');
  });

  // Break caught: a route nobody said anything about read as workable, which would draw the new place as one the route can reach.
  it('reads the route of an agreement as not said when it was not said, and never as yes', () => {
    const agreed = (route: unknown) =>
      parseLocationChange(
        locationChange({
          agreement: {
            ...exactSameDayAgreement({ applied: false }),
            route_workable: route as boolean | null,
          },
        }),
      )?.agreement?.route_workable;
    expect(agreed(null)).toBeNull();
    expect(agreed(true)).toBe(true);
    expect(agreed(false)).toBe(false);
    expect(agreed('yes')).toBeUndefined();
    const absent = without(exactSameDayAgreement({ applied: false }), 'route_workable');
    expect(
      parseLocationChange(locationChange({ agreement: absent as never }))?.agreement
        ?.route_workable,
    ).toBeNull();
  });

  // Break caught: a value the contract does not have drawn in words of its own, or a state the server added that nobody decided on.
  it.each([
    ['requested_by', 'STRANGER'],
    ['recorded_by_type', 'VENDOR'],
    ['decision', 'CANCELLED'],
    ['decided_by_type', 'RIDER'],
  ])('refuses %s of %s', (member, value) => {
    expect(parseLocationChange({ ...asBody(accepted()), [member]: value })).toBeUndefined();
  });

  it('refuses an agreement by someone the contract does not name, and a day that is not a day', () => {
    expect(
      parseLocationChange(
        locationChange({
          agreement: { ...exactSameDayAgreement({ applied: false }), agreed_by: 'DRIVER' as never },
        }),
      ),
    ).toBeUndefined();
    expect(
      parseLocationChange(
        locationChange({
          agreement: exactSameDayAgreement({ applied: false, service_date: '2026-02-30' }),
        }),
      ),
    ).toBeUndefined();
    expect(
      parseLocationChange(
        locationChange({
          agreement: { ...exactSameDayAgreement({ applied: false }), applied: 'yes' as never },
        }),
      ),
    ).toBeUndefined();
  });

  // Break caught: an agreement told as applied for a request nobody decided, which would say that nobody is rung again about a place that has not been applied.
  it('refuses a request that contradicts itself', () => {
    // Applied by the call, and nothing decided.
    expect(
      parseLocationChange(locationChange({ agreement: exactSameDayAgreement({ applied: true }) })),
    ).toBeUndefined();
    // A decision with no moment, or a moment with no decision, or a decider with no decision.
    expect(parseLocationChange({ ...asBody(accepted()), decided_at: null })).toBeUndefined();
    expect(parseLocationChange({ ...asBody(accepted()), decided_by_type: null })).toBeUndefined();
    expect(
      parseLocationChange({ ...asBody(locationChange()), decided_at: '2026-12-19T09:00:00.000Z' }),
    ).toBeUndefined();
    expect(
      parseLocationChange({ ...asBody(locationChange()), decided_by_type: 'STAFF' }),
    ).toBeUndefined();
    // A note on a decision nobody made.
    expect(
      parseLocationChange({ ...asBody(locationChange()), decision_note: 'Declined' }),
    ).toBeUndefined();
    // An agreement that is applied beside a decision is what a call that confirmed the place looks like.
    expect(parseLocationChange(appliedByRule())).toBeDefined();
  });

  // Break caught: a request with no address, or an address of blanks, read as a place, which would draw an empty place as the one asked for.
  it('refuses a place without an address', () => {
    expect(parseLocationChange(locationChange({ original: {} as never }))).toBeUndefined();
    expect(parseLocationChange(locationChange({ requested: { address: '   ' } }))).toBeUndefined();
    expect(
      parseLocationChange(locationChange({ requested: { landmark: 'By the gate' } as never })),
    ).toBeUndefined();
    expect(parseLocationChange({ ...asBody(locationChange()), original: 'Osu' })).toBeUndefined();
  });

  it('refuses an identifier that is not one, a moment that is not one and a body that is not an object', () => {
    expect(parseLocationChange(locationChange({ id: 'not-an-id' }))).toBeUndefined();
    expect(parseLocationChange(locationChange({ recorded_at: 'yesterday' }))).toBeUndefined();
    expect(parseLocationChange(locationChange({ attempt_id: 'x' }))).toBeUndefined();
    expect(parseLocationChange(null)).toBeUndefined();
    expect(parseLocationChange('request')).toBeUndefined();
    expect(parseLocationChange([])).toBeUndefined();
  });
});

describe('the words a person typed into a request', () => {
  // Break caught: a telephone number typed into an address, a landmark or a note read off the list as it was typed. The rule is the API's (`mask-numbers.ts`), with its separators and its repeated spaces.
  it('are masked of a number, however it is grouped', () => {
    const request = parseLocationChange(
      locationChange({
        original: place('12 Palm Road, ring 024/012  3567 at the gate', 'Gate: 0244 000 111'),
        requested: place('4 Cedar Lane, +233 24 012 3567', 'Call 024-012-3567'),
        note: 'Call the recipient on 0244/000   111 first',
        decision: 'DECLINED',
        decided_at: '2026-12-19T09:00:00.000Z',
        decided_by_type: 'STAFF',
        decision_note: 'Ask on 024 012 3567 instead',
      }),
    );
    const everything = JSON.stringify(request);
    for (const digits of [
      '0240123567',
      '2401235',
      '0244000111',
      '024/012',
      '012  3567',
      '024 012 3567',
    ]) {
      expect(everything, digits).not.toContain(digits);
    }
    // The last three digits are what stays, so that two requests can be told apart.
    expect(request?.original.address).toMatch(/\*+567/);
    expect(request?.requested.landmark).toMatch(/\*+567/);
    expect(request?.note).toMatch(/\*+111/);
    expect(request?.decision_note).toMatch(/\*+567/);
  });

  it('keep a street number, a time, a day and the digital address of a place as they were', () => {
    const request = parseLocationChange(
      locationChange({
        requested: place('Plot 14, GA-123-4567, Labone', 'Gate opens at 08:30'),
        note: 'Asked on 2026-12-19 at 08:30 for 12 Palm Road',
      }),
    );
    expect(request?.requested).toEqual({
      address: 'Plot 14, GA-123-4567, Labone',
      landmark: 'Gate opens at 08:30',
    });
    expect(request?.note).toBe('Asked on 2026-12-19 at 08:30 for 12 Palm Road');
  });
});

describe('the list of requests', () => {
  it('keeps the requests in the order the API gave them, newest first, and sorts none of them', () => {
    const list = parseLocationChangeList(
      locationList([
        locationChange({ id: REQUEST_A, recorded_at: '2026-12-17T08:00:00.000Z' }),
        declined({ recorded_at: '2026-12-19T08:00:00.000Z' }),
      ]),
    );
    expect(list?.items.map((item) => item.recorded_at)).toEqual([
      '2026-12-17T08:00:00.000Z',
      '2026-12-19T08:00:00.000Z',
    ]);
  });

  it('reads a list of none and a list of many, with no ceiling the API does not have', () => {
    expect(parseLocationChangeList({ items: [] })).toEqual({ items: [] });
    const many = Array.from({ length: 300 }, (_unused, index) =>
      locationChange({
        id: `3d4e5f60-7182-4a39-9b4c-${String(index).padStart(12, '0')}`,
      }),
    );
    expect(parseLocationChangeList({ items: many })?.items).toHaveLength(300);
  });

  // Break caught: a ceiling on the number of requests the API does not have (B10-06, the portal's half): the contract promises every request of the order, and a list refused at the 1,001st is a page that cannot be loaded.
  it('reads every request of an order at the boundary of a thousand and past it, and still judges each', () => {
    const requests = (length: number) =>
      Array.from({ length }, (_unused, index) =>
        locationChange({
          id: `3d4e5f60-7182-4a39-9b4c-${String(index).padStart(12, '0')}`,
          recorded_at: '2026-12-17T08:00:00.000Z',
        }),
      );
    expect(parseLocationChangeList({ items: requests(1000) })?.items).toHaveLength(1000);
    expect(parseLocationChangeList({ items: requests(1001) })?.items).toHaveLength(1001);
    expect(parseLocationChangeList({ items: requests(2500) })?.items).toHaveLength(2500);
    // A request that is not the API's, deep in a long list, refuses the whole list.
    const broken: unknown[] = requests(1001);
    broken[900] = { ...asBody(broken[900]), decision: 'X' };
    expect(parseLocationChangeList({ items: broken })).toBeUndefined();
  });

  // Break caught: one bad request skipped, so that the list is drawn without the request it could not read and an officer decides on what is left.
  it('refuses the whole list for one request that is not the API’s, and a list that is not one', () => {
    expect(
      parseLocationChangeList({
        items: [locationChange(), { ...asBody(declined()), decision: 'X' }],
      }),
    ).toBeUndefined();
    expect(parseLocationChangeList({})).toBeUndefined();
    expect(parseLocationChangeList({ items: 'none' })).toBeUndefined();
    expect(parseLocationChangeList(null)).toBeUndefined();
    expect(parseLocationChangeList([locationChange()])).toBeUndefined();
  });

  it('names the newest request that waits, and none when none does', () => {
    const items = parseLocationChangeList(
      locationList([
        accepted({ id: '4e5f6071-8293-4b4a-8c5d-6e7f8091a2b3' }),
        locationChange({ id: REQUEST_A }),
        locationChange({ id: '5f607182-93a4-4c5b-9d6e-7f8091a2b3c4' }),
      ]),
    )?.items;
    expect(waitingRequestOf(items ?? [])?.id).toBe(REQUEST_A);
    expect(waitingRequestOf([])).toBeUndefined();
    expect(waitingRequestOf(items?.slice(0, 1) ?? [])).toBeUndefined();
  });
});

describe('the answer of a decision', () => {
  it('is the request as it was decided, and the state of the call after it', () => {
    expect(parseLocationDecided(decidedAnswer(accepted(), 'CONFIRMED'))).toMatchObject({
      confirmation_state: 'CONFIRMED',
      request: { decision: 'ACCEPTED' },
    });
    expect(parseLocationDecided(decidedAnswer(declined(), null))?.confirmation_state).toBeNull();
  });

  // Break caught: an answer that says it decided and shows a request nobody decided, or a state of the call that was left out, read as done.
  it('refuses an answer that has no state of the call, no request, or a request nobody decided', () => {
    expect(parseLocationDecided({ request: accepted() })).toBeUndefined();
    expect(parseLocationDecided({ confirmation_state: 'CONFIRMED' })).toBeUndefined();
    expect(parseLocationDecided(decidedAnswer(locationChange()))).toBeUndefined();
    expect(parseLocationDecided({ confirmation_state: 7, request: accepted() })).toBeUndefined();
    expect(parseLocationDecided(null)).toBeUndefined();
  });
});
