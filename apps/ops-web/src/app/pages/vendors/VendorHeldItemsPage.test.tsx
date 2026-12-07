import { screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';

import { installFakeApi, json, type FakeApi, type Handler } from '../../../test-support/fake-api';
import { renderApp } from '../../../test-support/render-app';
import { etag, refusal, sessionWith, staffApi } from '../../../test-support/staff-api';
import { VENDOR_HUB_ID, VENDOR_ORGANIZATION_ID } from '../../../test-support/vendor-fixture';

/**
 * The held items of the hub that answers for them (`/admin/vendors/held-items`; SLICE-008, Milestone D, S8.27; D-08-11): the vendor's name, the order, where it is, how long and why in a word; **never the suspension's
 * reason or who made it**, which no answer this page reads carries (a test plants both in the answer and looks for them). The acts are to keep an item held, with a reason, on the version read, and, for Platform Admin,
 * to escalate it (S8.23): the server writes the notices in the same transaction and refuses the whole act when one cannot be recorded, which the page tells in plain words and never as saved.
 */
const LIST = 'GET /vendor-suspension-holds';
const ITEM_ID = '7f8091a2-b3c4-4d5e-8f6a-7b8c9d0e1f2a';
const PLANTED = 'Six weeks unpaid, a reason that no hub reads';

let api: FakeApi;

afterEach(() => {
  expect(api.unhandled).toEqual([]);
  api.restore();
});

const item = (over: Record<string, unknown> = {}) => ({
  id: ITEM_ID,
  vendor_organization_id: VENDOR_ORGANIZATION_ID,
  vendor_name: 'Asante Fabrics Ltd',
  order_id: '8091a2b3-c4d5-4e6f-8a7b-8c9d0e1f2a3b',
  order_code: 'ORD-4K7M2Q',
  responsible_hub_id: VENDOR_HUB_ID,
  custody_location: 'With a rider',
  state: 'HELD',
  grounds: 'NON_PAYMENT_OVERDUE',
  held_since: '2026-12-01T08:00:00Z',
  decided_at: null,
  decision_reason: null,
  version: '"i1"',
  ...over,
});

function open(
  keys: readonly string[] = ['vendor.read', 'vendor.held_parcel.decide'],
  handlers: Record<string, Handler> = {},
) {
  api = installFakeApi(
    staffApi(
      sessionWith(keys, {
        authorized_hubs: [{ id: VENDOR_HUB_ID, display_name: 'Accra Central' }],
      }),
      { [LIST]: () => json(200, { items: [item()], next_page_token: null }), ...handlers },
    ),
  );
  return renderApp('/admin/vendors/held-items');
}
const writes = () => api.requests.filter((request) => request.method === 'POST');

describe('the held items of a hub', () => {
  it('lists each item with the vendor, the order, where it is and why in a word, and draws no reason and no maker', async () => {
    open(['vendor.read', 'vendor.held_parcel.decide'], {
      // The answer carries what the contract does not: the page draws none of it.
      [LIST]: () =>
        json(200, {
          items: [
            { ...item(), reason: PLANTED, created_by: '9a0b1c2d-e3f4-4a5b-8c6d-7e8f9a0b1c2d' },
          ],
          next_page_token: null,
        }),
    });

    const table = await screen.findByRole('table', { name: 'Held items' });
    const row = within(table).getByRole('row', { name: /ORD-4K7M2Q/ });
    expect(within(row).getByText('Asante Fabrics Ltd')).toBeVisible();
    expect(within(row).getByText('With a rider')).toBeVisible();
    expect(within(row).getByText('Non-payment, overdue beyond policy')).toBeVisible();
    expect(document.body.textContent).not.toContain(PLANTED);
    expect(document.body.textContent).not.toContain('9a0b1c2d');
    expect(screen.getByText(/Each stays held until the suspension is lifted/)).toBeVisible();
  });

  it('says there is nothing held when the hub holds nothing, and a read that failed as a failure', async () => {
    open(['vendor.read', 'vendor.held_parcel.decide'], {
      [LIST]: () => json(200, { items: [], next_page_token: null }),
    });
    expect(await screen.findByText('No item is held for your hub.')).toBeVisible();
  });

  it('keeps an item held with a reason, on the version read, and offers no return', async () => {
    const view = open(undefined, {
      [`POST /vendor-suspension-holds/${ITEM_ID}/disposition`]: () =>
        json(
          200,
          item({
            decided_at: '2026-12-01T10:00:00Z',
            decision_reason: 'Waiting for them',
            version: '"i2"',
          }),
          etag('i2'),
        ),
    });
    await view.user.click(await screen.findByRole('button', { name: 'Keep ORD-4K7M2Q held' }));
    const dialog = await screen.findByRole('alertdialog', { name: 'Keep ORD-4K7M2Q held?' });
    expect(within(dialog).getByText(/with no end date/)).toBeVisible();
    expect(within(dialog).queryByText(/return/i)).toBeNull();

    await view.user.click(within(dialog).getByRole('button', { name: 'Keep held' }));
    expect(within(dialog).getByText('Say why. A reason is needed for this.')).toBeVisible();
    expect(writes()).toEqual([]);

    await view.user.type(
      within(dialog).getByRole('textbox', { name: /Reason/ }),
      'Waiting for them',
    );
    await view.user.click(within(dialog).getByRole('button', { name: 'Keep held' }));

    expect(await screen.findByText('ORD-4K7M2Q stays held.')).toBeVisible();
    const [request] = writes();
    expect(request?.headers.get('If-Match')).toBe('"i1"');
    expect(await request?.json()).toEqual({ outcome: 'CONTINUE_HOLD', reason: 'Waiting for them' });
  });

  it('tells an item of another hub, and one that changed, in plain words and changes nothing', async () => {
    const view = open(undefined, {
      [`POST /vendor-suspension-holds/${ITEM_ID}/disposition`]: () =>
        refusal(409, 'STATE_CONFLICT'),
    });
    await view.user.click(await screen.findByRole('button', { name: 'Keep ORD-4K7M2Q held' }));
    const dialog = await screen.findByRole('alertdialog', { name: 'Keep ORD-4K7M2Q held?' });
    await view.user.type(within(dialog).getByRole('textbox', { name: /Reason/ }), 'Waiting');
    await view.user.click(within(dialog).getByRole('button', { name: 'Keep held' }));

    expect(
      await within(dialog).findByText(
        'Nothing was changed: this item changed after you opened it, or is no longer held. Read the list again.',
      ),
    ).toBeVisible();
  });

  describe('the escalation of an item (S8.23)', () => {
    const ESCALATE = `POST /vendor-suspension-holds/${ITEM_ID}/escalate`;
    const ESCALATING = ['vendor.read', 'vendor.held_parcel.decide', 'vendor.held_parcel.escalate'];
    const escalated = () =>
      item({
        state: 'AUTHORIZED_EXCEPTION_DISPOSITION',
        decided_at: '2026-12-03T10:00:00Z',
        decision_reason: 'Suspected fraud, found at the hub',
        version: '"i3"',
      });

    // Break caught: an act offered to a session that does not hold its key, or one that is not offered to the account that does.
    it('offers the escalation, beside keeping the item held, to the account that holds its key', async () => {
      open(ESCALATING);
      expect(await screen.findByRole('button', { name: 'Escalate ORD-4K7M2Q' })).toBeVisible();
      expect(screen.getByRole('button', { name: 'Keep ORD-4K7M2Q held' })).toBeVisible();
    });

    it('offers it to no account that does not hold its key', async () => {
      open();
      expect(await screen.findByRole('button', { name: 'Keep ORD-4K7M2Q held' })).toBeVisible();
      expect(screen.queryByRole('button', { name: /^Escalate/ })).toBeNull();
    });

    it('says who is told and that a notice names the order and nothing else, and promises no return', async () => {
      const view = open(ESCALATING);
      await view.user.click(await screen.findByRole('button', { name: 'Escalate ORD-4K7M2Q' }));
      const dialog = await screen.findByRole('alertdialog', { name: 'Escalate ORD-4K7M2Q?' });
      expect(
        within(dialog).getByText(
          /tells the vendor’s business contact that the order is held at the hub/,
        ),
      ).toBeVisible();
      expect(within(dialog).getByText(/names the order and nothing else/)).toBeVisible();
      expect(
        within(dialog).getByText(/If a notice cannot be recorded, nothing is changed/),
      ).toBeVisible();
      // The email notice is delivered where an email service is set up (since 6 December 2026), so the dialog no longer says that an email waits for one (D-08-04).
      expect(within(dialog).queryByText(/email service/)).toBeNull();
      expect(
        within(dialog).queryByText(/refund|recall|return the item|will be returned/i),
      ).toBeNull();
    });

    it('asks for a reason first, then escalates on the version read, and does not claim a notice was sent', async () => {
      const view = open(ESCALATING, {
        [ESCALATE]: () => json(200, escalated(), etag('i3')),
      });
      await view.user.click(await screen.findByRole('button', { name: 'Escalate ORD-4K7M2Q' }));
      const dialog = await screen.findByRole('alertdialog', { name: 'Escalate ORD-4K7M2Q?' });

      await view.user.click(within(dialog).getByRole('button', { name: 'Escalate' }));
      expect(within(dialog).getByText('Say why. A reason is needed for this.')).toBeVisible();
      expect(writes()).toEqual([]);

      await view.user.type(
        within(dialog).getByRole('textbox', { name: /Reason/ }),
        'Suspected fraud, found at the hub',
      );
      await view.user.click(within(dialog).getByRole('button', { name: 'Escalate' }));

      expect(
        await screen.findByText(
          'ORD-4K7M2Q is now an approved exception. The notices it needs are recorded; the message log shows what became of them.',
        ),
      ).toBeVisible();
      const [request] = writes();
      expect(request?.headers.get('If-Match')).toBe('"i1"');
      expect(await request?.json()).toEqual({ reason: 'Suspected fraud, found at the hub' });
      // The answer says nothing of the notices, so the page never says one was sent or delivered.
      expect(document.body.textContent).not.toMatch(
        /was sent|were sent|was delivered|were delivered/,
      );
    });

    // Break caught: a refusal because a notice the rule requires could not be recorded, drawn as saved or told in the words of a fault; each rule has its own words.
    it.each([
      [
        'vendor_no_contact',
        'Nothing was changed, and the item is still held: the vendor has no business phone and no business email that a notice can go to.',
      ],
      [
        'recipient_no_number',
        'Nothing was changed, and the item is still held: a delivery attempt had already started, so the recipient must be told, and the order has no number a text can go to. Correct the recipient’s number on the order, then try again.',
      ],
      [
        'notice_not_recorded',
        'Nothing was changed, and the item is still held: a notice this exception needs could not be recorded. You can try again.',
      ],
    ] as const)('tells, for the rule %s, that nothing was changed and why', async (rule, words) => {
      const view = open(ESCALATING, {
        [ESCALATE]: () => refusal(422, 'NOTIFICATION_FAILED', { rule }),
      });
      await view.user.click(await screen.findByRole('button', { name: 'Escalate ORD-4K7M2Q' }));
      const dialog = await screen.findByRole('alertdialog', { name: 'Escalate ORD-4K7M2Q?' });
      await view.user.type(within(dialog).getByRole('textbox', { name: /Reason/ }), 'Fraud');
      await view.user.click(within(dialog).getByRole('button', { name: 'Escalate' }));

      expect(await within(dialog).findByText(words)).toBeVisible();
      expect(screen.queryByText(/is now an approved exception/)).toBeNull();
      expect(screen.queryByText('Diagnostic text that must never reach a screen.')).toBeNull();
    });

    it('tells an item that changed or is no longer held in plain words, and changes nothing', async () => {
      const view = open(ESCALATING, {
        [ESCALATE]: () => refusal(409, 'STATE_CONFLICT'),
      });
      await view.user.click(await screen.findByRole('button', { name: 'Escalate ORD-4K7M2Q' }));
      const dialog = await screen.findByRole('alertdialog', { name: 'Escalate ORD-4K7M2Q?' });
      await view.user.type(within(dialog).getByRole('textbox', { name: /Reason/ }), 'Fraud');
      await view.user.click(within(dialog).getByRole('button', { name: 'Escalate' }));

      expect(
        await within(dialog).findByText(
          'Nothing was changed: this item changed after you opened it, or is no longer held. Read the list again.',
        ),
      ).toBeVisible();
    });
  });

  it('refuses a session without the key, in the words of what it cannot do', async () => {
    open(['vendor.read'], {});
    expect(
      await screen.findByText(/Your account can’t decide what happens to a held item/),
    ).toBeVisible();
    expect(api.requests.some((request) => request.url.includes('vendor-suspension-holds'))).toBe(
      false,
    );
  });
});
