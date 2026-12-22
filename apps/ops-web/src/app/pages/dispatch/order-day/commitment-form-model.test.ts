import { describe, expect, it } from 'vitest';

import {
  COMMITMENT_REASONS,
  REVISION_PARTIES,
  type RevisionParty,
} from '../../../../platform/dispatch/commitment-shape';
import {
  ASKING_PARTIES,
  buildRevision,
  changeParty,
  EMPTY_MOVE_FORM,
  isEmptyMoveForm,
  MOVE_FORM_WORDS,
  REASONS_OF_PARTY,
  type MoveForm,
} from './commitment-form-model';

/**
 * What the form that moves a day holds and sends (SLICE-002, E5, R8). **A form model is the page's own and decides nothing**: whether a day is served, in the window, at the same price, held or past
 * dispatch is the server's, and a refusal says which. This only keeps the three fields apart, **never chooses for the officer**, and builds the one body the contract takes: a day, the party that asked
 * and a reason that belongs to that party, **and nothing else (no time of day)**. The pair is held here too, so that a wrong pair is never sent.
 */
const WHOLE: MoveForm = { day: '2026-12-22', party: 'SENDER', reason: 'SENDER_SCHEDULED' };

describe('the reasons of each party', () => {
  // Break caught: a reason offered to the party it does not belong to (a recipient's request given Melarc's reason), which the API refuses as `reason_party` and which would hide who asked in the record of the promise.
  it('are the recipient’s own, the sender’s own, and the two that are Melarc’s', () => {
    expect(REASONS_OF_PARTY.RECIPIENT).toEqual(['CUSTOMER_DEFERRED']);
    expect(REASONS_OF_PARTY.SENDER).toEqual(['SENDER_SCHEDULED']);
    expect(REASONS_OF_PARTY.MELARC).toEqual(['CORRIDOR_SCHEDULE', 'MELARC_DELAY']);
  });

  // Break caught: the system's reason offered to an officer, who would then state that nobody was reached and the next day was queued.
  it('never offer the system’s reason or the system as a party', () => {
    const offered = Object.values(REASONS_OF_PARTY).flat();
    expect(offered).not.toContain('CONTACT_UNSUCCESSFUL');
    expect(Object.keys(REASONS_OF_PARTY)).not.toContain('SYSTEM');
    expect(Object.keys(REASONS_OF_PARTY).toSorted()).toEqual([...REVISION_PARTIES].toSorted());
  });
});

describe('the form', () => {
  // Break caught: a party or a reason chosen for the officer, which is a decision nobody made and is accepted unread.
  it('starts with nothing chosen: no day, no party and no reason', () => {
    expect(EMPTY_MOVE_FORM).toEqual({ day: null, party: '', reason: '' });
    expect(isEmptyMoveForm(EMPTY_MOVE_FORM)).toBe(true);
    expect(isEmptyMoveForm({ ...EMPTY_MOVE_FORM, party: 'MELARC' })).toBe(false);
    expect(isEmptyMoveForm({ ...EMPTY_MOVE_FORM, day: '2026-12-22' })).toBe(false);
  });

  // Break caught: a reason that stays chosen after the party it belongs to is changed, so that a wrong pair is sent, or one the officer cannot see is.
  it('clears the reason when the party changes to one it does not belong to, and keeps it otherwise', () => {
    expect(changeParty(WHOLE, 'RECIPIENT')).toEqual({ ...WHOLE, party: 'RECIPIENT', reason: '' });
    expect(changeParty(WHOLE, 'SENDER')).toEqual(WHOLE);
    const melarc: MoveForm = { day: null, party: 'MELARC', reason: 'MELARC_DELAY' };
    expect(changeParty(melarc, 'MELARC')).toEqual(melarc);
    expect(changeParty(melarc, 'SENDER').reason).toBe('');
    // Nothing is chosen for the officer when the party is the only one a reason has.
    expect(changeParty(EMPTY_MOVE_FORM, 'RECIPIENT').reason).toBe('');
  });

  // Break caught: a body with a member the contract has no place for (a time of day), or a reason left out, or the day changed on its way (a time zone, a format).
  it('builds a body of a day, the party and the reason, and nothing else', () => {
    const built = buildRevision(WHOLE);
    expect(built).toEqual({
      body: {
        committed_date: '2026-12-22',
        requested_by_party: 'SENDER',
        change_reason_code: 'SENDER_SCHEDULED',
      },
    });
    expect('body' in built && Object.keys(built.body).toSorted()).toEqual([
      'change_reason_code',
      'committed_date',
      'requested_by_party',
    ]);
  });

  // Break caught: a wrong pair sent to the API, which refuses it as `reason_party` after the officer believed the form was right. Every party with every reason it does not own is refused before anything is sent.
  it.each(
    REVISION_PARTIES.flatMap((party) =>
      COMMITMENT_REASONS.filter(
        (reason) => !(REASONS_OF_PARTY[party] as readonly string[]).includes(reason),
      ).map((reason) => [party, reason] as const),
    ),
  )('refuses %s with %s, which is not theirs', (party, reason) => {
    const built = buildRevision({ day: '2026-12-22', party, reason: reason as never });
    expect(built).toEqual({ errors: { reason: MOVE_FORM_WORDS.pair } });
  });

  it('accepts every pair that is the party’s own', () => {
    for (const party of REVISION_PARTIES) {
      for (const reason of REASONS_OF_PARTY[party]) {
        expect(buildRevision({ day: '2026-12-22', party, reason }), `${party} ${reason}`).toEqual({
          body: {
            committed_date: '2026-12-22',
            requested_by_party: party,
            change_reason_code: reason,
          },
        });
      }
    }
  });

  // Break caught: a form sent with a field missing, or an error that does not say which field it is on (the focus cannot go to it).
  it('says which field is missing, each by its own words, and sends nothing', () => {
    expect(buildRevision(EMPTY_MOVE_FORM)).toEqual({
      errors: {
        day: MOVE_FORM_WORDS.day,
        party: MOVE_FORM_WORDS.party,
        reason: MOVE_FORM_WORDS.reason,
      },
    });
    expect(buildRevision({ ...WHOLE, day: null })).toEqual({
      errors: { day: MOVE_FORM_WORDS.day },
    });
    expect(buildRevision({ ...WHOLE, party: '' })).toEqual({
      errors: { party: MOVE_FORM_WORDS.party },
    });
    expect(buildRevision({ ...WHOLE, reason: '' })).toEqual({
      errors: { reason: MOVE_FORM_WORDS.reason },
    });
  });

  it('refuses a day that is not a whole real day, as the date field does not give one', () => {
    expect(buildRevision({ ...WHOLE, day: '2026-02-30' })).toEqual({
      errors: { day: MOVE_FORM_WORDS.day },
    });
    expect(buildRevision({ ...WHOLE, day: '22/12/2026' })).toEqual({
      errors: { day: MOVE_FORM_WORDS.day },
    });
  });

  it('names no role and no key in what it says', () => {
    for (const words of Object.values(MOVE_FORM_WORDS)) {
      expect(words).not.toMatch(/\b(Platform Admin|Senior Ops|Ops Staff)\b/);
      expect(words).not.toMatch(/\b[a-z]+\.[a-z_]+\b/);
    }
  });

  // Break caught: a party left out of the choice (nobody can state that the sender asked), or the system among them, or an order that puts one first as if it were the usual.
  it('asks who asked in the order the recipient, the sender, Melarc, and offers the parties the contract names and no other', () => {
    const parties: readonly RevisionParty[] = ASKING_PARTIES;
    expect(parties).toEqual(['RECIPIENT', 'SENDER', 'MELARC']);
    expect([...parties].toSorted()).toEqual([...REVISION_PARTIES].toSorted());
  });
});
