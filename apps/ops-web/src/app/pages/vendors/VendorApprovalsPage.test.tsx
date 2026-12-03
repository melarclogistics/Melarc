import { screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';

import { cannotText } from '../../../platform/problem/capability-words';
import { installFakeApi, json, type FakeApi, type Handler } from '../../../test-support/fake-api';
import {
  describeInterfaceStates,
  OFFLINE_NOT_APPLICABLE,
} from '../../../test-support/interface-states';
import { renderApp } from '../../../test-support/render-app';
import { refusal, sessionWith, staffApi } from '../../../test-support/staff-api';
import {
  pendingOrganizationFixture,
  VENDOR_HUB_ID,
  vendorOrganizationFixture,
} from '../../../test-support/vendor-fixture';

/**
 * `/admin/vendors/approvals` (`listVendorOrganizations`; SLICE-008, Milestone A): the applications of the hubs of the grant, oldest first, in four views of one queue. The server filters and
 * pages; the screen draws what comes back, and draws no count on a tab.
 */
const LIST = 'GET /vendor-organizations';
const READER = ['vendor.read'];
const DIAGNOSTIC = /Diagnostic text that must never reach a screen\./;

const waiting = pendingOrganizationFixture();
const other = pendingOrganizationFixture({
  id: '4b5c6d7e-8f90-4a1b-8c2d-3e4f5a6b7c8d',
  legal_name: 'Boateng Textiles',
  trading_name: null,
  created_by_name: null,
});

const page = (items: unknown[], next: string | null = null): Response =>
  json(200, { items, next_page_token: next });

let api: FakeApi;

afterEach(() => {
  expect(api.unhandled).toEqual([]);
  api.restore();
});

function open(
  handler: Handler = () => page([waiting, other]),
  keys: readonly string[] = READER,
  path = '/admin/vendors/approvals',
) {
  api = installFakeApi(
    staffApi(
      sessionWith(keys, {
        authorized_hubs: [{ id: VENDOR_HUB_ID, display_name: 'Accra Central' }],
      }),
      { [LIST]: handler },
    ),
  );
  return renderApp(path);
}

const table = async (): Promise<HTMLElement> => {
  const found = await screen.findByRole('table', { name: 'Vendor applications' });
  await waitFor(() => {
    expect(found).not.toHaveAttribute('aria-busy', 'true');
  });
  return found;
};
const asked = () =>
  api.requests.filter(
    (request) => new URL(request.url).pathname === '/api/v1/vendor-organizations',
  );
const queryOf = (index = -1) => new URL(asked().at(index)?.url ?? 'http://x/').searchParams;

describe('the vendor approvals queue: what it shows', () => {
  it('names the page and draws each application with its standing, its maker and its hub, linked to its page', async () => {
    open();

    expect(
      await screen.findByRole('heading', { level: 1, name: 'Vendor approvals' }),
    ).toBeVisible();
    expect(document.title).toBe('Vendor approvals · Melarc Ops Portal');
    const found = await table();
    const row = within(found).getByRole('link', { name: 'Asante Fabrics Ltd' }).closest('tr');
    expect(row).not.toBeNull();
    expect(within(row as HTMLElement).getByText('Awaiting approval')).toBeVisible();
    expect(within(row as HTMLElement).getByText('Efua Mensah')).toBeVisible();
    expect(within(row as HTMLElement).getByText('Accra Central')).toBeVisible();
    expect(within(found).getByRole('link', { name: 'Asante Fabrics Ltd' })).toHaveAttribute(
      'href',
      `/admin/vendors/approvals/${waiting.id}`,
    );
    // An officer whose name cannot be read is "An officer" and never an identifier.
    expect(within(found).getByText('An officer')).toBeVisible();
    expect(screen.queryByText('PENDING_SENIOR_OPS_REVIEW')).toBeNull();
  });

  // Break caught: the read has no count and a tab that draws one would draw what the server never said.
  it('opens on what waits for a decision, in four views and with no count on any tab', async () => {
    open();
    await table();

    expect(queryOf().get('operational_status')).toBe('PENDING_SENIOR_OPS_REVIEW');
    expect(screen.getAllByRole('tab').map((tab) => tab.textContent)).toEqual([
      'Awaiting approval',
      'Approved',
      'Rejected',
      'All',
    ]);
    expect(screen.getByRole('tab', { name: 'Awaiting approval' })).toHaveAttribute(
      'aria-selected',
      'true',
    );
  });

  it('asks the server for each view and starts the page again', async () => {
    const view = open();
    await table();

    await view.user.click(screen.getByRole('tab', { name: 'Approved' }));
    await waitFor(() => {
      expect(queryOf().get('operational_status')).toBe('ACTIVE');
    });
    await view.user.click(screen.getByRole('tab', { name: 'Rejected' }));
    await waitFor(() => {
      expect(queryOf().get('operational_status')).toBe('REJECTED');
    });
    await view.user.click(screen.getByRole('tab', { name: 'All' }));
    await waitFor(() => {
      expect(queryOf().has('operational_status')).toBe(false);
    });
    expect(queryOf().has('page_token')).toBe(false);
  });

  it('reads the view and the search from the address, so a reload shows the same queue', async () => {
    open(() => page([waiting]), READER, '/admin/vendors/approvals?view=rejected&q=asante');
    await table();

    expect(queryOf().get('operational_status')).toBe('REJECTED');
    expect(queryOf().get('q')).toBe('asante');
    expect(screen.getByRole('tab', { name: 'Rejected' })).toHaveAttribute('aria-selected', 'true');
  });

  it('offers New vendor to a holder of its key', async () => {
    open(undefined, ['vendor.read', 'vendor.organization.create']);
    await table();
    expect(screen.getByRole('link', { name: 'New vendor' })).toHaveAttribute(
      'href',
      '/admin/vendors/new',
    );
  });
});

describe('the vendor approvals queue: when there is nothing, or the read fails', () => {
  // Break caught: a failed read told as "nothing is waiting", which an approver would take for a queue worked down.
  it('tells a failed read as a failure with a way to try again, never as an empty queue', async () => {
    let calls = 0;
    const view = open(() => {
      calls += 1;
      return calls === 1 ? refusal(500, 'INTERNAL_ERROR') : page([waiting]);
    });

    await waitFor(() => {
      expect(screen.getByRole('alert')).toHaveTextContent(
        'The vendor applications could not be loaded.',
      );
    });
    expect(screen.queryByText('No application is waiting for approval')).toBeNull();
    expect(document.body.textContent).not.toMatch(DIAGNOSTIC);

    await view.user.click(screen.getByRole('button', { name: 'Retry' }));
    expect(await screen.findByRole('link', { name: 'Asante Fabrics Ltd' })).toBeVisible();
  });

  it('tells a queue with nothing waiting as the success it is', async () => {
    open(() => page([]));

    expect(await screen.findByText('No application is waiting for approval')).toBeVisible();
  });

  it('tells a search that hides everything as that, and offers to take it off', async () => {
    open(() => page([]), READER, '/admin/vendors/approvals?view=all&q=zzz');

    expect(await screen.findByText(/Nothing fits this view and search/)).toBeVisible();
    expect(screen.getByRole('button', { name: 'Show every application' })).toBeVisible();
    expect(screen.queryByText('No application is waiting for approval')).toBeNull();
  });
});

describeInterfaceStates('The vendor approvals queue', {
  loading: {
    test: async () => {
      open(() => new Promise<Response>(() => undefined));

      expect(
        await screen.findByRole('heading', { level: 1, name: 'Vendor approvals' }),
      ).toBeVisible();
      expect(screen.queryByRole('link', { name: 'Asante Fabrics Ltd' })).toBeNull();
    },
  },
  empty: {
    test: async () => {
      open(() => page([]));

      expect(await screen.findByText('No application is waiting for approval')).toBeVisible();
    },
  },
  'validation error': {
    inapplicable:
      'The only input is the search, which the field limits to the 128 characters the server accepts; a view that is not one is no view.',
  },
  error: {
    test: async () => {
      open(() => refusal(500, 'INTERNAL_ERROR'));

      expect(await screen.findByRole('alert')).toBeVisible();
      expect(document.body.textContent).not.toMatch(DIAGNOSTIC);
    },
  },
  retry: {
    test: async () => {
      open(() => Promise.reject(new TypeError('Failed to fetch')));

      expect(await screen.findByRole('button', { name: 'Retry' })).toBeVisible();
    },
  },
  offline: { inapplicable: OFFLINE_NOT_APPLICABLE },
  'stale / conflict': {
    inapplicable:
      'The queue changes no record and sends no version: an application decided meanwhile is told when it is opened, and the queue is read again on request.',
  },
  success: {
    test: async () => {
      open();

      expect(await screen.findByRole('link', { name: 'Asante Fabrics Ltd' })).toBeVisible();
    },
  },
  'permission-restricted': {
    test: async () => {
      open(() => refusal(403, 'PERMISSION_DENIED'), ['staff.read']);

      expect(
        await screen.findByRole('heading', {
          level: 1,
          name: 'You do not have access to this page',
        }),
      ).toBeVisible();
      expect(screen.getByText(cannotText('vendor.read', 'see vendor applications'))).toBeVisible();
    },
  },
});

describe('the vendor approvals queue: no address, no number, no link', () => {
  // Break caught: a read that carries a recovery address or a link, drawn because the page copied the answer whole.
  it('draws nothing of a channel the answer carries beyond its contract', async () => {
    open(() =>
      page([
        {
          ...vendorOrganizationFixture({ operational_status: 'PENDING_SENIOR_OPS_REVIEW' }),
          recovery_email: 'leak@example.test',
          recovery_phone: '+233000000999',
          setup_link: 'https://x.test/setup#token=abc',
        },
      ]),
    );
    await table();

    expect(document.body.textContent).not.toMatch(/leak@example|999|token=abc/);
  });
});
