import { screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';

import { cannotText } from '../../../platform/problem/capability-words';
import { installFakeApi, json, type FakeApi, type Handler } from '../../../test-support/fake-api';
import {
  describeInterfaceStates,
  OFFLINE_NOT_APPLICABLE,
} from '../../../test-support/interface-states';
import { renderApp } from '../../../test-support/render-app';
import { etag, refusal, sessionWith, staffApi } from '../../../test-support/staff-api';
import {
  MAKER_ID,
  pendingOrganizationFixture,
  VENDOR_ACCOUNT_ID,
  VENDOR_HUB_ID,
  VENDOR_ORGANIZATION_ID,
  vendorOrganizationFixture,
} from '../../../test-support/vendor-fixture';
import { wcagViolations } from '../../../test-support/wcag';

/**
 * `/admin/vendors/approvals/{id}` (`getVendorOrganization`, `decideVendorOrganization`; SLICE-008, Milestone A): one application and its decision. It is read from the server whoever opens it, the
 * decision is made on the version read, and nothing it draws is a number, an address or a link.
 */
const RECORD = `GET /vendor-organizations/${VENDOR_ORGANIZATION_ID}`;
const DECIDE = `POST /vendor-organizations/${VENDOR_ORGANIZATION_ID}/decision`;
const READER = ['vendor.read'];
const APPROVER = ['vendor.read', 'vendor.organization.approve'];
const DIAGNOSTIC = /Diagnostic text that must never reach a screen\./;

const waiting = pendingOrganizationFixture();

let api: FakeApi;

afterEach(() => {
  expect(api.unhandled).toEqual([]);
  api.restore();
});

function open(
  keys: readonly string[] = APPROVER,
  handlers: Record<string, Handler> = {},
  id = VENDOR_ORGANIZATION_ID,
  principal?: string,
) {
  api = installFakeApi(
    staffApi(
      sessionWith(keys, {
        authorized_hubs: [{ id: VENDOR_HUB_ID, display_name: 'Accra Central' }],
        ...(principal === undefined ? {} : { principal_id: principal }),
      }),
      { [RECORD]: () => json(200, waiting, etag('o1')), ...handlers },
    ),
  );
  return renderApp(`/admin/vendors/approvals/${id}`);
}

const decisions = () => api.requests.filter((request) => request.method === 'POST');
const approveRadio = () => screen.findByRole('radio', { name: /^Approve/ });
const rejectRadio = () => screen.findByRole('radio', { name: /^Reject/ });
const review = () => screen.getByRole('button', { name: 'Review the decision' });

describe('the application: what it shows', () => {
  it('names the application, tells where it stands, and shows the business, the people and the channels by kind', async () => {
    open(READER);

    const heading = await screen.findByRole('heading', { level: 1, name: 'Asante Fabrics Ltd' });
    expect(document.title).toBe('Asante Fabrics Ltd · Melarc Ops Portal');
    const header = heading.closest<HTMLElement>('.ui-record-header');
    if (header === null) throw new Error('no record header');
    expect(within(header).getByText('Awaiting approval')).toBeVisible();
    expect(within(header).getByText(/waiting for an approver/)).toBeVisible();
    expect(screen.getByText('Asante Fabrics')).toBeVisible();
    expect(within(screen.getByRole('main')).getByText('Accra Central')).toBeVisible();
    expect(screen.getByText('+233240000000')).toBeVisible();
    expect(screen.getByText('orders@asante.example')).toBeVisible();
    expect(screen.getByText(/Efua Mensah ·/)).toBeVisible();
    expect(screen.getByText('A phone and an email')).toBeVisible();
    expect(screen.getByRole('link', { name: 'Open the vendor account' })).toHaveAttribute(
      'href',
      `/admin/vendors/${VENDOR_ACCOUNT_ID}`,
    );
    expect(screen.getByRole('link', { name: 'Back to vendor approvals' })).toHaveAttribute(
      'href',
      '/admin/vendors/approvals',
    );
  });

  // Break caught: an address, a number or a link of a recovery channel drawn because the page copied the answer whole.
  it('draws nothing of a channel an answer carries beyond its contract', async () => {
    open(APPROVER, {
      [RECORD]: () =>
        json(
          200,
          {
            ...waiting,
            recovery_email: 'leak@example.test',
            recovery_phone: '+233000000999',
            setup_link: 'https://x.test/setup#token=abc',
          },
          etag('o1'),
        ),
    });
    await screen.findByRole('heading', { level: 1, name: 'Asante Fabrics Ltd' });

    expect(document.body.textContent).not.toMatch(/leak@example|999|token=abc/);
  });

  it('shows a decision already made, with who made it, and offers no act', async () => {
    open(APPROVER, {
      [RECORD]: () => json(200, vendorOrganizationFixture(), etag('o2')),
    });

    await screen.findByRole('heading', { level: 1, name: 'Asante Fabrics Ltd' });
    expect(screen.getByText('Kojo Appiah', { exact: false })).toBeVisible();
    expect(screen.getByText('Its registered email')).toBeVisible();
    expect(screen.queryByRole('heading', { name: 'Decision' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Review the decision' })).toBeNull();
  });

  it('shows the reason of a rejection and says it is final', async () => {
    open(APPROVER, {
      [RECORD]: () =>
        json(
          200,
          vendorOrganizationFixture({
            operational_status: 'REJECTED',
            decision_reason: 'Not a business we serve',
            delivery_channel: null,
          }),
          etag('o2'),
        ),
    });

    expect(await screen.findByText('Not a business we serve')).toBeVisible();
    expect(screen.getByText(/A rejection is final/)).toBeVisible();
    expect(screen.queryByRole('button', { name: 'Review the decision' })).toBeNull();
  });

  it('is a page of its own for an application outside the hubs, and for one that does not exist', async () => {
    const outside = open(APPROVER, { [RECORD]: () => refusal(403, 'HUB_SCOPE_VIOLATION') });
    expect(
      await screen.findByText('This record belongs to a hub your account does not work in.'),
    ).toBeVisible();
    outside.unmount();
    api.restore();

    open(APPROVER, { [RECORD]: () => refusal(404, 'NOT_FOUND') });
    expect(
      await screen.findByRole('heading', { level: 1, name: 'Application not found' }),
    ).toBeVisible();
  });

  it('is not found for an address that is not an application’s', async () => {
    open(APPROVER, {}, 'not-an-id');
    expect(
      await screen.findByRole('heading', { level: 1, name: 'Application not found' }),
    ).toBeVisible();
  });
});

describe('the application: who may decide it', () => {
  it('offers no act to an officer who can only read it, and says why in plain words', async () => {
    open(READER);

    expect(
      await screen.findByText(
        cannotText('vendor.organization.approve', 'decide a vendor’s application'),
      ),
    ).toBeVisible();
    expect(screen.queryByRole('radio')).toBeNull();
  });

  it('tells the maker that another approver decides, and still offers the acts', async () => {
    open(APPROVER, {}, VENDOR_ORGANIZATION_ID, MAKER_ID);

    expect(await screen.findByText(/You made this application/)).toBeVisible();
    expect(await approveRadio()).toBeVisible();
  });
});

describe('the application: approving it', () => {
  // Break caught: a channel the vendor never registered offered, or one chosen for the approver.
  it('offers the registered kinds, shows an unregistered one as unavailable with its reason, and chooses none for the approver', async () => {
    open(APPROVER, {
      [RECORD]: () =>
        json(200, pendingOrganizationFixture({ has_recovery_phone: false }), etag('o1')),
    });
    const view = await approveRadio();
    expect(screen.queryByRole('radio', { name: /registered phone/ })).toBeNull();

    view.click();
    await waitFor(() => {
      expect(screen.getByRole('radio', { name: 'Its registered phone' })).toBeDisabled();
    });
    expect(screen.getByRole('radio', { name: 'Its registered email' })).not.toBeChecked();
    expect(screen.getByRole('radio', { name: 'Its registered email' })).toBeEnabled();
    expect(screen.getByText('No phone was registered for this vendor.')).toBeVisible();
  });

  it('cannot approve a vendor with no registered channel, and says so', async () => {
    open(APPROVER, {
      [RECORD]: () =>
        json(
          200,
          pendingOrganizationFixture({ has_recovery_phone: false, has_recovery_email: false }),
          etag('o1'),
        ),
    });

    expect(await approveRadio()).toBeDisabled();
    expect(screen.getByText(/cannot be approved/)).toBeVisible();
  });

  it('asks for a choice and a channel before it asks to confirm anything, and sends nothing', async () => {
    const view = open();
    await approveRadio();

    await view.user.click(review());
    expect(
      await screen.findByText('Choose whether to approve or reject this application.'),
    ).toBeVisible();

    await view.user.click(await approveRadio());
    await view.user.click(review());
    expect(
      await screen.findByText(
        'Choose where the setup link goes: its registered phone or its registered email.',
      ),
    ).toBeVisible();
    expect(decisions()).toEqual([]);
    expect(screen.queryByRole('alertdialog')).toBeNull();
  });

  // Break caught: an approval sent without the version that was read, or with a channel the vendor never gave, or told as "sent".
  it('approves on the version read with the kind chosen, says the link was queued and not sent, and reads the record again', async () => {
    let decided = false;
    const view = open(APPROVER, {
      [RECORD]: () =>
        decided
          ? json(200, vendorOrganizationFixture({ delivery_channel: 'PHONE' }), etag('o2'))
          : json(200, waiting, etag('o1')),
      [DECIDE]: () => {
        decided = true;
        return json(200, vendorOrganizationFixture({ delivery_channel: 'PHONE' }), etag('o2'));
      },
    });
    await view.user.click(await approveRadio());
    await view.user.click(await screen.findByRole('radio', { name: 'Its registered phone' }));
    await view.user.click(review());

    const dialog = await screen.findByRole('alertdialog', {
      name: 'Approve Asante Fabrics Ltd?',
    });
    expect(
      within(dialog).getByText(/Approval queues a setup link for its registered phone/),
    ).toBeVisible();
    // Two kinds are registered, so another is there to choose if this one cannot be used.
    expect(within(dialog).getByText(/choose another registered channel/)).toBeVisible();
    expect(decisions()).toEqual([]);
    await view.user.click(within(dialog).getByRole('button', { name: 'Approve' }));

    expect(
      await screen.findByText(
        'Asante Fabrics Ltd is approved. The setup link was queued for its registered phone.',
      ),
    ).toBeVisible();
    const [request] = decisions();
    expect(new URL(request?.url ?? 'http://x').pathname).toBe(
      `/api/v1/vendor-organizations/${VENDOR_ORGANIZATION_ID}/decision`,
    );
    expect(request?.headers.get('If-Match')).toBe('"o1"');
    expect(request?.headers.has('Idempotency-Key')).toBe(false);
    expect(await request?.json()).toEqual({ approved: true, delivery_channel: 'PHONE' });
    // The page reads the record again, and an approved application offers no act.
    await waitFor(() => {
      expect(screen.queryByRole('button', { name: 'Review the decision' })).toBeNull();
    });
    expect(document.body.textContent).not.toMatch(/https?:\/\/|setup#|\+233201112222/);
  });

  // Break caught (the review of 29 November 2026): "choose another channel" offered to an approver who has none.
  it('offers another channel only where a second is registered, and otherwise says to try again when this one is available', async () => {
    const view = open(APPROVER, {
      [RECORD]: () =>
        json(200, pendingOrganizationFixture({ has_recovery_phone: false }), etag('o1')),
    });
    await view.user.click(await approveRadio());
    await view.user.click(await screen.findByRole('radio', { name: 'Its registered email' }));
    await view.user.click(review());

    const dialog = await screen.findByRole('alertdialog');
    expect(within(dialog).getByText(/try again when this channel is available/)).toBeVisible();
    expect(within(dialog).queryByText(/choose another registered channel/)).toBeNull();
  });

  it('keeps the choice and says nothing was changed when the channel cannot be used', async () => {
    const view = open(APPROVER, { [DECIDE]: () => refusal(422, 'CREDENTIAL_DELIVERY_FAILED') });
    await view.user.click(await approveRadio());
    await view.user.click(await screen.findByRole('radio', { name: 'Its registered email' }));
    await view.user.click(review());
    const dialog = await screen.findByRole('alertdialog');
    await view.user.click(within(dialog).getByRole('button', { name: 'Approve' }));

    expect(
      await within(dialog).findByText(/Nothing was changed: the setup link could not be queued/),
    ).toBeVisible();
    await view.user.click(within(dialog).getByRole('button', { name: 'Cancel' }));

    expect(screen.getByRole('radio', { name: 'Its registered email' })).toBeChecked();
    expect(screen.getByRole('radio', { name: /^Approve/ })).toBeChecked();
  });
});

describe('the application: rejecting it', () => {
  it('needs a reason and says a rejection is final before it is sent', async () => {
    const view = open();
    await view.user.click(await rejectRadio());
    expect(screen.getByText(/A rejection is final/)).toBeVisible();

    await view.user.click(review());

    expect(await screen.findByText('Say why this application is rejected.')).toBeVisible();
    expect(screen.getByRole('textbox', { name: /Reason/ })).toHaveAttribute('aria-invalid', 'true');
    expect(decisions()).toEqual([]);
  });

  it('rejects on the version read with the reason, and tells it as rejected', async () => {
    let decided = false;
    const rejected = vendorOrganizationFixture({
      operational_status: 'REJECTED',
      decision_reason: 'Not a business we serve',
      delivery_channel: null,
    });
    const view = open(APPROVER, {
      [RECORD]: () => (decided ? json(200, rejected, etag('o2')) : json(200, waiting, etag('o1'))),
      [DECIDE]: () => {
        decided = true;
        return json(200, rejected, etag('o2'));
      },
    });
    await view.user.click(await rejectRadio());
    await view.user.type(
      screen.getByRole('textbox', { name: /Reason/ }),
      'Not a business we serve',
    );
    await view.user.click(review());
    const dialog = await screen.findByRole('alertdialog', { name: 'Reject Asante Fabrics Ltd?' });
    await view.user.click(within(dialog).getByRole('button', { name: 'Reject' }));

    expect(await screen.findByText('Asante Fabrics Ltd is rejected.')).toBeVisible();
    const [request] = decisions();
    expect(request?.headers.get('If-Match')).toBe('"o1"');
    expect(await request?.json()).toEqual({ approved: false, reason: 'Not a business we serve' });
  });
});

describe('the application: when the decision does not go through', () => {
  // Break caught: a decision made on what was not read again, or a page that loses the reason the officer typed.
  it('says it changed, clears the choice, keeps the reason and offers the record again', async () => {
    let reads = 0;
    const view = open(APPROVER, {
      [RECORD]: () => {
        reads += 1;
        return json(200, waiting, etag(reads === 1 ? 'o1' : 'o3'));
      },
      [DECIDE]: () => refusal(409, 'STATE_CONFLICT'),
    });
    await view.user.click(await rejectRadio());
    await view.user.type(screen.getByRole('textbox', { name: /Reason/ }), 'Duplicate of another');
    await view.user.click(review());
    const dialog = await screen.findByRole('alertdialog');
    await view.user.click(within(dialog).getByRole('button', { name: 'Reject' }));

    expect(
      (await screen.findAllByText(/This application changed after you opened it/)).length,
    ).toBeGreaterThan(0);
    // Nothing is chosen on what was not read again, and the typed words are kept.
    await waitFor(() => {
      expect(screen.getByRole('radio', { name: /^Approve/, hidden: true })).not.toBeChecked();
    });
    expect(screen.getByRole('radio', { name: /^Reject/, hidden: true })).not.toBeChecked();

    await view.user.click(within(dialog).getByRole('button', { name: /Read|Reload/ }));
    await view.user.click(await rejectRadio());
    expect(await screen.findByRole('textbox', { name: /Reason/ })).toHaveValue(
      'Duplicate of another',
    );
    await waitFor(() => {
      expect(reads).toBeGreaterThan(1);
    });
    expect(decisions()).toHaveLength(1);
  });

  /** What the page says once a decision met a conflict, as the banner has it. */
  const CHANGED =
    'This application changed after you opened it, so nothing was decided. Read it again, then choose again.';
  /** The line the decision shows in place of its review while the page is out of date (approved by the Product Owner on 7 December 2026, the SLICE-009 findings, item 3). */
  const READ_AGAIN = 'Read the application again before you decide.';

  /** A rejection refused because the application moved, and the dialog left for the page's own Reload. */
  async function conflictOf(view: ReturnType<typeof open>): Promise<void> {
    await view.user.click(await rejectRadio());
    await view.user.type(screen.getByRole('textbox', { name: /Reason/ }), 'Duplicate of another');
    await view.user.click(review());
    const dialog = await screen.findByRole('alertdialog');
    await view.user.click(within(dialog).getByRole('button', { name: 'Reject' }));
    expect(await within(dialog).findByText(/This application changed/)).toBeVisible();
    await view.user.click(within(dialog).getByRole('button', { name: 'Cancel' }));
  }

  // Break caught (the SLICE-009 findings, item 3, 7 December 2026): the review offered under the warning, so that a decision is made again on what was not read again and refused only once confirmed.
  it('withholds the review while the application is not read again, and offers it again, the reason kept, once it is', async () => {
    let reads = 0;
    const view = open(APPROVER, {
      [RECORD]: () => {
        reads += 1;
        return json(200, waiting, etag(reads === 1 ? 'o1' : 'o3'));
      },
      [DECIDE]: () => refusal(409, 'STATE_CONFLICT'),
    });
    await conflictOf(view);

    expect(await screen.findByText(CHANGED)).toBeVisible();
    expect(screen.queryByRole('button', { name: 'Review the decision' })).toBeNull();
    expect(screen.getByText(READ_AGAIN)).toBeVisible();

    await view.user.click(screen.getByRole('button', { name: 'Reload' }));

    await waitFor(() => {
      expect(screen.queryByText(CHANGED)).toBeNull();
    });
    expect(review()).toBeVisible();
    expect(screen.queryByText(READ_AGAIN)).toBeNull();
    await view.user.click(await rejectRadio());
    expect(screen.getByRole('textbox', { name: /Reason/ })).toHaveValue('Duplicate of another');
    expect(decisions()).toHaveLength(1);
  });

  // Break caught (the SLICE-009 findings, item 4, 7 December 2026): the warning lifted when the reload was merely started, so that the review comes back on the record the server refused while the read is on its way.
  it('keeps the warning, and the review away, while the reload is on its way, and lifts both once it has succeeded', async () => {
    let reads = 0;
    let release: (() => void) | undefined;
    const view = open(APPROVER, {
      [RECORD]: () => {
        reads += 1;
        if (reads === 1) return json(200, waiting, etag('o1'));
        return new Promise<Response>((resolve) => {
          release = () => {
            resolve(json(200, waiting, etag('o3')));
          };
        });
      },
      [DECIDE]: () => refusal(409, 'STATE_CONFLICT'),
    });
    await conflictOf(view);
    await view.user.click(await screen.findByRole('button', { name: 'Reload' }));

    await waitFor(() => {
      expect(reads).toBe(2);
    });
    expect(screen.getByText(CHANGED)).toBeVisible();
    expect(screen.queryByRole('button', { name: 'Review the decision' })).toBeNull();

    release?.();

    await waitFor(() => {
      expect(screen.queryByText(CHANGED)).toBeNull();
    });
    expect(review()).toBeVisible();
  });

  it('tells a maker who may not decide it as the rule, in plain words', async () => {
    const view = open(APPROVER, { [DECIDE]: () => refusal(403, 'SELF_APPROVAL_FORBIDDEN') });
    await view.user.click(await approveRadio());
    await view.user.click(await screen.findByRole('radio', { name: 'Its registered email' }));
    await view.user.click(review());
    const dialog = await screen.findByRole('alertdialog');
    await view.user.click(within(dialog).getByRole('button', { name: 'Approve' }));

    expect(
      await within(dialog).findByText(
        'You made this application, so a different approver decides it.',
      ),
    ).toBeVisible();
    expect(document.body.textContent).not.toMatch(DIAGNOSTIC);
  });

  it('keeps an outcome it does not know in front of the officer, and offers only a look at the record', async () => {
    const view = open(APPROVER, {
      [DECIDE]: () => Promise.reject(new TypeError('Failed to fetch')),
    });
    await view.user.click(await approveRadio());
    await view.user.click(await screen.findByRole('radio', { name: 'Its registered email' }));
    await view.user.click(review());
    const dialog = await screen.findByRole('alertdialog');
    await view.user.click(within(dialog).getByRole('button', { name: 'Approve' }));

    expect(await within(dialog).findByRole('button', { name: /Check|Look|Read/ })).toBeVisible();
    expect(within(dialog).queryByRole('button', { name: 'Try again' })).toBeNull();
    expect(decisions()).toHaveLength(1);
  });
});

describeInterfaceStates('The vendor application', {
  loading: {
    test: async () => {
      open(APPROVER, { [RECORD]: () => new Promise<Response>(() => undefined) });

      expect(await screen.findByText('Loading the application…')).toBeVisible();
      expect(screen.queryByRole('radio')).toBeNull();
    },
  },
  empty: {
    inapplicable:
      'A record is never empty: an application that does not exist is the not-found page, tested above.',
  },
  'validation error': {
    test: async () => {
      const view = open();
      await view.user.click(await rejectRadio());

      await view.user.click(review());

      expect(await screen.findByText('Say why this application is rejected.')).toBeVisible();
    },
  },
  error: {
    test: async () => {
      open(APPROVER, { [RECORD]: () => refusal(500, 'INTERNAL_ERROR') });

      expect(await screen.findByRole('alert')).toBeVisible();
      expect(document.body.textContent).not.toMatch(DIAGNOSTIC);
    },
  },
  retry: {
    test: async () => {
      open(APPROVER, { [RECORD]: () => Promise.reject(new TypeError('Failed to fetch')) });

      expect(await screen.findByRole('button', { name: 'Try again' })).toBeVisible();
    },
  },
  offline: { inapplicable: OFFLINE_NOT_APPLICABLE },
  'stale / conflict': {
    inapplicable:
      'Tested above, in "when the decision does not go through": the banner, the choice cleared, the reason kept.',
  },
  success: {
    test: async () => {
      open(READER);

      expect(
        await screen.findByRole('heading', { level: 1, name: 'Asante Fabrics Ltd' }),
      ).toBeVisible();
    },
  },
  'permission-restricted': {
    test: async () => {
      open([], { [RECORD]: () => refusal(403, 'PERMISSION_DENIED') });

      expect(
        await screen.findByRole('heading', {
          level: 1,
          name: 'You do not have access to this page',
        }),
      ).toBeVisible();
    },
  },
});

describe('the application: accessibility', () => {
  it('has no WCAG violations that can be checked without a layout engine, with its decision open', async () => {
    const view = open();
    await view.user.click(await approveRadio());
    await screen.findByRole('radio', { name: 'Its registered phone' });
    expect(await wcagViolations(view.container)).toEqual([]);
  });
});
