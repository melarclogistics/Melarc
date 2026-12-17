import { describe, expect, it } from 'vitest';

import {
  outcomeOf,
  staffNoticeOf,
  staffNoticesOf,
  vendorNoticeOf,
  type DeliveryRow,
  type NoticeRow,
  type WordingLookup,
} from './contact-exception-view.js';
import { templateFor, wordingDigest, type Template } from '../platform/notifications/templates.js';

/** What an officer and a Vendor read of a parcel's notices (SLICE-002, B3; X119): each channel's outcome, portal access, the next step, and the published entry. */
const row = (over: Partial<DeliveryRow> = {}): DeliveryRow => ({
  channel: 'SMS',
  state: 'SENT',
  suppression_reason: null,
  outcome_class: 'ACCEPTED',
  template_version: 2,
  message_kind: 'VENDOR_ASSISTANCE_SMS',
  parameters: {},
  ...over,
});
const notice = (over: Partial<NoticeRow> = {}): NoticeRow => ({
  id: '01900000-0000-7000-8000-000000000001',
  kind: 'ASSISTANCE_REQUESTED',
  channels: ['PORTAL', 'SMS'],
  service_date: '2026-10-01',
  decided_at: '2026-10-01 17:00:00+00',
  current: true,
  facts: { order_code: 'ACC-OR-7K2MPQ', recipient_name: 'Ama Mensah' },
  deliveries: [
    row(),
    row({
      channel: 'FEED',
      state: 'DELIVERED',
      outcome_class: null,
      message_kind: 'VENDOR_ASSISTANCE_FEED',
    }),
  ],
  ...over,
});

/** A test-only approval of words as they are; nothing approves a word of the product. */
const approved = (template: Template): Template => ({
  ...template,
  approvedBy: 'Test fixture',
  approvedOn: '2026-01-01',
  approvedDigest: wordingDigest(template),
});
/** The product's templates, the chosen variants approved and every other left a draft. */
const approving =
  (chosen: (template: Template) => boolean = () => true): WordingLookup =>
  (kind, version, parameters) => {
    const template = templateFor(kind, version, parameters);
    return template === undefined || !chosen(template) ? template : approved(template);
  };

describe('what became of a message', () => {
  // Break caught: a provider’s yes told as delivery, a held draft told as sent, or an unknown answer as either.
  it('tells wording held, no number, held back, queued, uncertain, accepted, delivered, in the portal and failed apart', () => {
    const cases: [Partial<DeliveryRow>, string][] = [
      [{ state: 'SUPPRESSED', suppression_reason: 'WORDING_NOT_APPROVED' }, 'WORDING_HELD'],
      [{ state: 'SUPPRESSED', suppression_reason: 'NO_DESTINATION' }, 'NO_USABLE_NUMBER'],
      [{ state: 'SUPPRESSED', suppression_reason: 'OVERTAKEN' }, 'OVERTAKEN'],
      [{ state: 'SUPPRESSED', suppression_reason: 'DAY_LIMIT' }, 'HELD_BACK'],
      [{ state: 'QUEUED', outcome_class: null }, 'QUEUED'],
      [{ state: 'RETRYABLE', outcome_class: 'UNKNOWN' }, 'UNCERTAIN'],
      [{ state: 'SENT', outcome_class: 'ACCEPTED' }, 'ACCEPTED_BY_PROVIDER'],
      [{ state: 'SENT', outcome_class: 'UNKNOWN' }, 'UNCERTAIN'],
      [{ state: 'DELIVERED' }, 'DELIVERED'],
      [{ state: 'DELIVERED', channel: 'FEED' }, 'IN_PORTAL'],
      [{ state: 'FAILED', outcome_class: 'REJECTED' }, 'FAILED'],
      [{ state: 'EXPIRED' }, 'EXPIRED'],
    ];
    for (const [over, outcome] of cases) expect(outcomeOf(row(over)), outcome).toBe(outcome);
    expect(outcomeOf(undefined)).toBe('NOT_YET_QUEUED');
  });

  // Break caught: a failed text hiding the portal’s success (or the reverse), or a second follow-up asked where one channel reached.
  it('keeps each channel apart and asks the sender only where no channel reached it', () => {
    const smsFailed = notice({
      deliveries: [row({ state: 'FAILED' }), ...notice().deliveries.slice(1)],
    });
    expect(staffNoticeOf(smsFailed, 'AVAILABLE')).toMatchObject({
      deliveries: [
        { channel: 'PORTAL', outcome: 'IN_PORTAL' },
        { channel: 'SMS', outcome: 'FAILED' },
      ],
      portal_access: 'AVAILABLE',
      next_action: 'WAIT',
    });
    // The portal cannot be read: the entry there does not count as reaching anyone.
    for (const access of ['SUSPENDED', 'NO_ACCOUNT', 'UNKNOWN'] as const) {
      expect(staffNoticeOf(smsFailed, access).next_action, access).toBe('CONTACT_SENDER');
    }
    const nothing = notice({
      deliveries: [
        row({ state: 'SUPPRESSED', suppression_reason: 'WORDING_NOT_APPROVED' }),
        row({ channel: 'FEED', state: 'SUPPRESSED', suppression_reason: 'WORDING_NOT_APPROVED' }),
      ],
    });
    expect(staffNoticeOf(nothing, 'AVAILABLE').next_action).toBe('CONTACT_SENDER');
    expect(staffNoticeOf(notice({ deliveries: [] }), 'AVAILABLE').next_action).toBe('WAIT');
  });

  // Break caught (the second review's probe): a text that says to open an account nobody can open, read as the sender having been told.
  it('asks Ops to tell the sender where the text points to a portal that cannot be opened', () => {
    const delivered = row({ state: 'DELIVERED', outcome_class: null });
    for (const kind of ['ASSISTANCE_REQUESTED', 'PARCEL_ISSUE_RAISED', 'HOLD_REMINDER']) {
      for (const sms of [row(), delivered]) {
        const told = notice({ kind, deliveries: [sms, ...notice().deliveries.slice(1)] });
        expect(staffNoticeOf(told, 'AVAILABLE').next_action, kind).toBe('WAIT');
        for (const access of ['SUSPENDED', 'NO_ACCOUNT', 'UNKNOWN'] as const) {
          expect(staffNoticeOf(told, access).next_action, `${kind} ${access}`).toBe(
            'CONTACT_SENDER',
          );
        }
      }
    }
    // The grouped reminder of a parcel that had no text of its own, and one still being sent.
    expect(
      staffNoticeOf(notice({ kind: 'HOLD_REMINDER', channels: ['PORTAL'] }), 'SUSPENDED')
        .next_action,
    ).toBe('CONTACT_SENDER');
    expect(staffNoticeOf(notice({ deliveries: [] }), 'SUSPENDED').next_action).toBe(
      'CONTACT_SENDER',
    );
    // An individual sender has no portal: the text it was sent is what it has.
    expect(
      staffNoticeOf(notice({ kind: 'SENDER_HELP_REQUIRED', channels: ['SMS'] }), undefined)
        .next_action,
    ).toBe('WAIT');
  });

  // Break caught: three follow-ups asked of one parcel's sender.
  it('asks for one follow-up of a parcel, on its latest asking notice', () => {
    const at = (kind: string, id: number) =>
      notice({
        kind,
        id: `01900000-0000-7000-8000-00000000000${String(id)}`,
        decided_at: `2026-10-0${String(id)} 17:00:00+00`,
      });
    const read = staffNoticesOf(
      [at('PARCEL_HELD_STATUS', 1), at('ASSISTANCE_REQUESTED', 2), at('HOLD_REMINDER', 3)],
      'SUSPENDED',
    );
    expect(read.map((each) => each.next_action)).toEqual(['NONE', 'NONE', 'CONTACT_SENDER']);
    expect(
      staffNoticesOf([at('HOLD_REMINDER', 3)], 'AVAILABLE').map((each) => each.next_action),
    ).toEqual(['WAIT']);
  });

  // Break caught: a follow-up asked for a matter that no longer stands, or a status waited on.
  it('asks nothing of a notice that no longer stands, and waits on nothing for a status', () => {
    expect(staffNoticeOf(notice({ current: false }), 'AVAILABLE').next_action).toBe('NONE');
    const status = notice({ kind: 'PARCEL_HELD_STATUS', channels: ['PORTAL'] });
    expect(staffNoticeOf(status, 'AVAILABLE').next_action).toBe('NONE');
    expect(staffNoticeOf(status, 'SUSPENDED').next_action).toBe('CONTACT_SENDER');
    expect(staffNoticeOf(notice({ channels: ['SMS'] }), undefined)).not.toHaveProperty(
      'portal_access',
    );
  });

  // Break caught: a draft shown to the Vendor as published, or an entry of another parcel’s words.
  it('gives a Vendor the published entry of its parcel, and none for what was held', () => {
    // The words are drafts: nothing of them is shown until they are approved.
    expect(vendorNoticeOf(notice()).entry).toBeNull();
    expect(vendorNoticeOf(notice(), approving())).toMatchObject({
      current: true,
      entry: {
        title: 'Help needed with a parcel',
        text: 'We could not reach Ama Mensah on two delivery days. Please open order ACC-OR-7K2MPQ and send a working number or another contact.',
      },
    });
    const held = notice({
      deliveries: [
        row({ channel: 'FEED', state: 'SUPPRESSED', suppression_reason: 'WORDING_NOT_APPROVED' }),
      ],
    });
    expect(vendorNoticeOf(held, approving()).entry).toBeNull();
    expect(vendorNoticeOf(held, approving())).not.toHaveProperty('deliveries');
  });
});

describe('a portal entry is read in approved words alone (the third review, 3.1)', () => {
  const dated = (review: string | undefined, about = 'CONTACT') =>
    notice({
      kind: 'HOLD_REMINDER',
      facts: {
        order_code: 'ACC-OR-7K2MPQ',
        recipient_name: 'Ama Mensah',
        about,
        ...(review === undefined ? {} : { review_on: review }),
      },
      deliveries: [
        row({
          channel: 'FEED',
          state: 'DELIVERED',
          outcome_class: null,
          message_kind: 'VENDOR_HOLD_REMINDER_FEED',
        }),
      ],
    });
  const textOf = (read: NoticeRow, wording: WordingLookup) =>
    vendorNoticeOf(read, wording).entry?.text ?? null;
  const onlyDated = approving((template) => template.whenParameters === undefined);
  const START =
    'Order ACC-OR-7K2MPQ for Ama Mensah is still on hold. Please send a working number or another contact.';

  // Break caught: a review day that has come turning the entry into the undated words, which nobody approved.
  it('shows a dated entry, and nothing once its day has come where only the dated words are approved', () => {
    expect(textOf(dated('2026-10-14'), onlyDated)).toBe(
      `${START} Our team will review it on Wednesday 14 October.`,
    );
    expect(textOf(dated(undefined), onlyDated)).toBeNull();
  });

  // Break caught: a past day still promised, or an approved variant not used.
  it('shows the day while it is ahead and the undated words once it has come, where both are approved', () => {
    expect(textOf(dated('2026-10-14'), approving())).toContain('review it on Wednesday 14 October');
    expect(textOf(dated(undefined), approving())).toBe(START);
  });

  it('shows nothing where neither is approved', () => {
    expect(textOf(dated('2026-10-14'), templateFor)).toBeNull();
    expect(textOf(dated(undefined), templateFor)).toBeNull();
  });

  // Break caught: a phrase edited after the approval shown under the approval of the former words.
  it('shows nothing where a phrase the wording binds was changed after its approval', () => {
    const edited: WordingLookup = (kind, version, parameters) => {
      const template = approving()(kind, version, parameters);
      return template === undefined
        ? undefined
        : { ...template, phrases: { ...template.phrases, 'action.CONTACT': 'Call us.' } };
    };
    expect(textOf(dated('2026-10-14'), edited)).toBeNull();
  });

  // Break caught: an entry published with the former day after an extension moved it (the read gives the day in force).
  it('shows the day in force where it moved between queueing and reading', () => {
    expect(textOf(dated('2026-10-21'), onlyDated)).toContain('review it on Wednesday 21 October');
  });
});
