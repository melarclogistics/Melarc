import { screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';

import { installFakeApi, json, type FakeApi, type Handler } from '../../../test-support/fake-api';
import {
  PICKUP_HUB_ID,
  pickupRequestFixture,
  REQUEST_ID,
} from '../../../test-support/pickup-fixture';
import { renderApp } from '../../../test-support/render-app';
import { etag, refusal, sessionWith, staffApi } from '../../../test-support/staff-api';

/**
 * The block on a walk-in sender, on the pickup request page (`listAdHocSenderBlocks`, `blockAdHocSender`, `liftAdHocSenderBlock`; SLICE-008, D-08-09; the Product Owner's approval of the design on 9 December 2026):
 * the page of a walk-in's request says whether the sender is blocked, where and why, and a holder of the key blocks it (in a hub or in every hub, the reach **chosen and never inferred**) or lifts the block, each with a
 * reason. A booking under a block is refused by the server with no reason given; this is where the office reads it. The words are drafts for the Product Owner's approval.
 */
const PATH = `/pickup-requests/${REQUEST_ID}`;
const READ = `GET /pickup-requests/${REQUEST_ID}`;
const SENDER_ID = '7d8e9f0a-1b2c-4d3e-8f4a-5b6c7d8e9f0a';
const BLOCKS = `GET /ad-hoc-senders/${SENDER_ID}/blocks`;
const BLOCK = `POST /ad-hoc-senders/${SENDER_ID}/blocks`;
const BLOCK_ID = '8e9f0a1b-2c3d-4e4f-9a5b-6c7d8e9f0a1b';
const LIFT = `POST /ad-hoc-sender-blocks/${BLOCK_ID}/lift`;
const READER = ['pickup.read', 'vendor.read'];
const BLOCKER = [...READER, 'vendor.sender_block.create'];
const LIFTER = [...READER, 'vendor.sender_block.lift'];
const BOTH = [...READER, 'vendor.sender_block.create', 'vendor.sender_block.lift'];

const walkIn = (over: Record<string, unknown> = {}) =>
  pickupRequestFixture({
    pickup_intent: 'ADHOC_SENDER',
    vendor_organization_id: null,
    ad_hoc_sender_id: SENDER_ID,
    sender_name: 'Kwame Walk-in',
    ...over,
  });

const block = (over: Record<string, unknown> = {}) => ({
  id: BLOCK_ID,
  ad_hoc_sender_id: SENDER_ID,
  scope: 'HUB_LOCAL',
  hub_id: PICKUP_HUB_ID,
  grounds: 'SUSPECTED_FRAUD_OR_ABUSE',
  reason: 'Booked pickups for goods that were not theirs to send',
  created_by: 'a1b2c3d4-0000-4000-8000-000000000001',
  created_at: '2026-12-08T09:30:00Z',
  standing: 'ACTIVE',
  lifted_by: null,
  lifted_at: null,
  lift_reason: null,
  ...over,
});
const lifted = block({
  standing: 'LIFTED',
  lifted_by: 'a1b2c3d4-0000-4000-8000-000000000002',
  lifted_at: '2026-12-09T10:00:00Z',
  lift_reason: 'Came to the hub, paid and apologised',
});
const page = (items: readonly unknown[]) => json(200, { items, next_page_token: null });

let api: FakeApi;

afterEach(() => {
  expect(api.unhandled).toEqual([]);
  api.restore();
});

function open(
  keys: readonly string[] = READER,
  items: readonly unknown[] = [],
  handlers: Record<string, Handler> = {},
  request: ReturnType<typeof walkIn> = walkIn(),
) {
  api = installFakeApi(
    staffApi(
      sessionWith(keys, {
        authorized_hubs: [{ id: PICKUP_HUB_ID, display_name: 'Accra Central' }],
      }),
      {
        [READ]: () => json(200, request, etag('v1')),
        [BLOCKS]: () => page(items),
        ...handlers,
      },
    ),
  );
  return renderApp(PATH);
}

const sends = (route: string) =>
  api.requests.filter(
    (request) =>
      `${request.method} ${new URL(request.url).pathname.replace(/^\/api\/v1/, '')}` === route,
  );
const panelOf = async () => {
  const heading = await screen.findByRole('heading', { name: 'Sender block' });
  const panel = heading.closest<HTMLElement>('.ui-panel');
  if (panel === null) throw new Error('The heading of the sender block is in no panel');
  return within(panel);
};

describe('the sender block on a walk-in’s request: what the page shows', () => {
  // Break caught: the panel drawn for a vendor's request (a registered vendor is suspended or held, never blocked), or for a session that cannot read the blocks, with a read it must not make.
  it('is drawn for a walk-in’s request to a reader of vendors, and for no other request or session', async () => {
    open();
    const panel = await panelOf();
    expect(
      await panel.findByText('This sender is not blocked from booking pickups.'),
    ).toBeVisible();
    expect(sends(BLOCKS)).toHaveLength(1);
  });

  it('is not drawn for a vendor’s own request, and no read is made', async () => {
    open(READER, [], {}, pickupRequestFixture());
    expect(await screen.findByRole('heading', { name: 'The request' })).toBeVisible();
    expect(screen.queryByRole('heading', { name: 'Sender block' })).toBeNull();
    expect(sends(BLOCKS)).toEqual([]);
  });

  it('is not drawn for a session that does not hold the key that reads vendors, and no read is made', async () => {
    open(['pickup.read']);
    expect(await screen.findByRole('heading', { name: 'The request' })).toBeVisible();
    expect(screen.queryByRole('heading', { name: 'Sender block' })).toBeNull();
    expect(sends(BLOCKS)).toEqual([]);
  });

  // Break caught: a block told without where it applies, or a hub-local block told as the whole platform's (and the other way about); the grounds and the reason left out.
  it('tells an active block: where it applies, on what grounds, why and since when', async () => {
    open(READER, [block()]);
    const panel = await panelOf();

    expect(await panel.findByText('Blocked')).toBeVisible();
    expect(panel.getByText('Accra Central only')).toBeVisible();
    expect(panel.getByText('Suspected fraud or abuse')).toBeVisible();
    expect(panel.getByText('Booked pickups for goods that were not theirs to send')).toBeVisible();
    expect(panel.queryByText('This sender is not blocked from booking pickups.')).toBeNull();
  });

  it('tells a platform-wide block as the whole platform’s', async () => {
    open(READER, [block({ scope: 'PLATFORM_WIDE', hub_id: null })]);
    const panel = await panelOf();

    expect(await panel.findByText('Every hub')).toBeVisible();
    expect(panel.queryByText('Accra Central only')).toBeNull();
  });

  // Break caught: a lifted block that vanishes from the record, or one told as still in force.
  it('keeps a lifted block on the record, told as lifted with when and why', async () => {
    open(READER, [lifted]);
    const panel = await panelOf();

    expect(await panel.findByText('Lifted')).toBeVisible();
    expect(panel.getByText('Came to the hub, paid and apologised')).toBeVisible();
    expect(panel.getByText('This sender is not blocked from booking pickups.')).toBeVisible();
    expect(panel.queryByRole('button', { name: /Lift the block/ })).toBeNull();
  });

  it('says a block changes no pickup already booked and does not tell the sender', async () => {
    open();
    const panel = await panelOf();

    expect(
      await panel.findByText(
        'A block stops new bookings for this sender. It changes no pickup already booked, and the sender is not told.',
      ),
    ).toBeVisible();
  });
});

describe('the sender block: who is offered what', () => {
  // Break caught: the acts offered to a reader who holds neither key, or the lift offered for a block that is lifted already, or the block offered to the holder of the lift key alone.
  it('offers nothing to a reader', async () => {
    open(READER, [block()]);
    const reader = await panelOf();

    expect(await reader.findByText('Accra Central only')).toBeVisible();
    expect(reader.queryByRole('button', { name: 'Block this sender' })).toBeNull();
    expect(reader.queryByRole('button', { name: /Lift the block/ })).toBeNull();
  });

  it('offers the block, and no lift, to the holder of the key that blocks', async () => {
    open(BLOCKER, [block()]);
    const blocker = await panelOf();

    expect(await blocker.findByRole('button', { name: 'Block this sender' })).toBeVisible();
    expect(blocker.queryByRole('button', { name: /Lift the block/ })).toBeNull();
  });

  it('offers the lift of an active block, and no block, to the holder of the key that lifts', async () => {
    open(LIFTER, [block()]);
    const lifter = await panelOf();

    expect(
      await lifter.findByRole('button', { name: 'Lift the block in Accra Central' }),
    ).toBeVisible();
    expect(lifter.queryByRole('button', { name: 'Block this sender' })).toBeNull();
  });
});

describe('blocking the sender', () => {
  async function openDialog(view: ReturnType<typeof open>) {
    await view.user.click(await screen.findByRole('button', { name: 'Block this sender' }));
    return screen.findByRole('alertdialog', { name: 'Block this sender?' });
  }
  const choose = async (
    view: ReturnType<typeof open>,
    dialog: HTMLElement,
    where: string,
    grounds: string,
  ) => {
    await view.user.selectOptions(within(dialog).getByRole('combobox', { name: /Where/ }), where);
    await view.user.selectOptions(
      within(dialog).getByRole('combobox', { name: /Grounds/ }),
      grounds,
    );
  };

  // Break caught: a block sent without its reach, grounds or reason (the server would refuse it after the person thought it done), or one whose reach was filled in for the person.
  it('asks where, on what grounds and why, and sends nothing until all three are given', async () => {
    const view = open(BLOCKER);
    const dialog = await openDialog(view);
    expect(within(dialog).getByRole('combobox', { name: /Where/ })).toHaveValue('');

    await view.user.click(within(dialog).getByRole('button', { name: 'Block the sender' }));

    expect(within(dialog).getByText('Choose where the block applies.')).toBeVisible();
    expect(within(dialog).getByText('Choose one of the four grounds.')).toBeVisible();
    expect(
      within(dialog).getByText('Say why. A reason is needed to block a sender.'),
    ).toBeVisible();
    expect(sends(BLOCK)).toEqual([]);
  });

  // Break caught (GBT-R7 at the screen): a hub-local block sent with no hub, or a platform-wide one with a hub; no key sent; the reason sent untrimmed.
  it('sends the reach as the person chose it, a hub with its hub and the platform with none, on a key of its own', async () => {
    let made = false;
    const view = open(BLOCKER, [], {
      [BLOCKS]: () => page(made ? [block()] : []),
      [BLOCK]: () => {
        made = true;
        return json(201, block());
      },
    });
    const dialog = await openDialog(view);
    await choose(view, dialog, 'HUB_LOCAL', 'SUSPECTED_FRAUD_OR_ABUSE');
    await view.user.type(
      within(dialog).getByRole('textbox', { name: /Reason/ }),
      '  Booked pickups for goods that were not theirs to send  ',
    );

    await view.user.click(within(dialog).getByRole('button', { name: 'Block the sender' }));

    expect(await screen.findByText('The sender is blocked.')).toBeVisible();
    const [request] = sends(BLOCK);
    expect(await request?.clone().json()).toEqual({
      scope: 'HUB_LOCAL',
      hub_id: PICKUP_HUB_ID,
      grounds: 'SUSPECTED_FRAUD_OR_ABUSE',
      reason: 'Booked pickups for goods that were not theirs to send',
    });
    expect(request?.headers.get('Idempotency-Key')).toMatch(/^[0-9a-f-]{36}$/);
    expect(request?.headers.has('If-Match')).toBe(false);
    const panel = await panelOf();
    expect(await panel.findByText('Accra Central only')).toBeVisible();
    expect(screen.queryByRole('alertdialog')).toBeNull();
  });

  it('sends a block in every hub with no hub', async () => {
    const view = open(BLOCKER, [], {
      [BLOCK]: () => json(201, block({ scope: 'PLATFORM_WIDE', hub_id: null })),
    });
    const dialog = await openDialog(view);
    await choose(view, dialog, 'PLATFORM_WIDE', 'NON_PAYMENT_OVERDUE');
    await view.user.type(within(dialog).getByRole('textbox', { name: /Reason/ }), 'Owes the hubs');

    await view.user.click(within(dialog).getByRole('button', { name: 'Block the sender' }));

    await screen.findByText('The sender is blocked.');
    expect(await sends(BLOCK)[0]?.clone().json()).toEqual({
      scope: 'PLATFORM_WIDE',
      grounds: 'NON_PAYMENT_OVERDUE',
      reason: 'Owes the hubs',
    });
  });

  // Break caught: a refusal of the reach told as a banner, in a role's words, or one that empties the form.
  it('tells a reach the account cannot use, in words that name no role, and keeps what was typed', async () => {
    const view = open(BLOCKER, [], { [BLOCK]: () => refusal(403, 'PERMISSION_DENIED') });
    const dialog = await openDialog(view);
    await choose(view, dialog, 'PLATFORM_WIDE', 'NON_PAYMENT_OVERDUE');
    await view.user.type(within(dialog).getByRole('textbox', { name: /Reason/ }), 'Owes the hubs');

    await view.user.click(within(dialog).getByRole('button', { name: 'Block the sender' }));

    const message =
      'Your account can’t block a sender there. Choose the other place, or ask an administrator for access.';
    expect(await within(dialog).findByText(message)).toBeVisible();
    expect(message).not.toMatch(/Platform Admin|Senior Ops|permission|key/i);
    expect(within(dialog).getByRole('textbox', { name: /Reason/ })).toHaveValue('Owes the hubs');
  });

  it('says the sender is already blocked there, and changes nothing', async () => {
    const view = open(BLOCKER, [], { [BLOCK]: () => refusal(409, 'STATE_CONFLICT') });
    const dialog = await openDialog(view);
    await choose(view, dialog, 'HUB_LOCAL', 'SUSPECTED_FRAUD_OR_ABUSE');
    await view.user.type(within(dialog).getByRole('textbox', { name: /Reason/ }), 'Again');

    await view.user.click(within(dialog).getByRole('button', { name: 'Block the sender' }));

    expect(
      await within(dialog).findByText(
        'This sender is already blocked there. Read the blocks again.',
      ),
    ).toBeVisible();
  });
});

describe('lifting the block', () => {
  // Break caught: a lift sent without its reason, with no key, or one that leaves the block drawn as in force.
  it('asks for a reason, sends the lift on a key of its own, and tells the block as lifted', async () => {
    let done = false;
    const view = open(LIFTER, [], {
      [BLOCKS]: () => page(done ? [lifted] : [block()]),
      [LIFT]: () => {
        done = true;
        return json(200, lifted);
      },
    });
    await view.user.click(await screen.findByRole('button', { name: /Lift the block/ }));
    const dialog = await screen.findByRole('alertdialog', { name: 'Lift the block?' });
    expect(
      within(dialog).getByText(
        'The sender may book pickups again in Accra Central. The block stays on the record.',
      ),
    ).toBeVisible();
    await view.user.click(within(dialog).getByRole('button', { name: 'Lift the block' }));
    expect(within(dialog).getByText('Say why. A reason is needed to lift a block.')).toBeVisible();
    expect(sends(LIFT)).toEqual([]);
    await view.user.type(
      within(dialog).getByRole('textbox', { name: /Reason/ }),
      'Came to the hub, paid and apologised',
    );

    await view.user.click(within(dialog).getByRole('button', { name: 'Lift the block' }));

    expect(await screen.findByText('The block is lifted.')).toBeVisible();
    const [request] = sends(LIFT);
    expect(await request?.clone().json()).toEqual({
      reason: 'Came to the hub, paid and apologised',
    });
    expect(request?.headers.get('Idempotency-Key')).toMatch(/^[0-9a-f-]{36}$/);
    const panel = await panelOf();
    expect(await panel.findByText('Lifted')).toBeVisible();
    await waitFor(() => {
      expect(panel.queryByRole('button', { name: /Lift the block/ })).toBeNull();
    });
  });

  it('says a block made by a higher authority is lifted by that authority alone', async () => {
    const view = open(LIFTER, [block({ scope: 'PLATFORM_WIDE', hub_id: null })], {
      [LIFT]: () => refusal(403, 'INSUFFICIENT_AUTHORITY'),
    });
    await view.user.click(await screen.findByRole('button', { name: /Lift the block/ }));
    const dialog = await screen.findByRole('alertdialog', { name: 'Lift the block?' });
    expect(
      within(dialog).getByText(
        'The sender may book pickups again in every hub. The block stays on the record.',
      ),
    ).toBeVisible();
    await view.user.type(within(dialog).getByRole('textbox', { name: /Reason/ }), 'Settled');

    await view.user.click(within(dialog).getByRole('button', { name: 'Lift the block' }));

    expect(
      await within(dialog).findByText(
        'This block was made by a higher authority, so only that authority can lift it.',
      ),
    ).toBeVisible();
  });

  it('says a block already lifted is a conflict, and reads the blocks again', async () => {
    const view = open(BOTH, [block()], { [LIFT]: () => refusal(409, 'STATE_CONFLICT') });
    await view.user.click(await screen.findByRole('button', { name: /Lift the block/ }));
    const dialog = await screen.findByRole('alertdialog', { name: 'Lift the block?' });
    await view.user.type(within(dialog).getByRole('textbox', { name: /Reason/ }), 'Settled');

    await view.user.click(within(dialog).getByRole('button', { name: 'Lift the block' }));

    expect(
      await within(dialog).findByText(
        'Nothing was changed: this block is already lifted. Read the blocks again.',
      ),
    ).toBeVisible();
  });
});
