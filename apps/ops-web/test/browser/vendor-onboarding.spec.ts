import type { Page } from '@playwright/test';

import { expect, test } from './support/guarded-test';
import { watchPage, wcagViolations } from './support/page';
import {
  APPROVER_KEYS,
  IDS,
  MAKER_KEYS,
  stubVendorOnboardingApi,
  waiting,
  world,
  type Call,
  type World,
} from './support/vendor-onboarding-api';

/**
 * The vendor onboarding screens (SLICE-008, Milestone A) in a real browser: `/admin/vendors/new`, `/admin/vendors/approvals` and `/admin/vendors/approvals/{id}`. What jsdom cannot show is here:
 * the form sent by a real browser under its key, the setup-link pair looked for everywhere a browser could have left it (the page, the address, both storages), a second browser that reads the
 * application the first one made and decides it from the server's data, a decision that meets a version that moved, and each screen with axe at the verified widths. The API is a small stateful
 * stand-in shared by the pages of one test; **no answer carries an address of a recovery channel, a secret or a link**.
 */
test.use({ trace: 'off', screenshot: 'off', video: 'off' });

const VIEWPORTS = [
  { width: 1280, height: 800 },
  { width: 320, height: 640 },
] as const;

const SETUP_EMAIL = 'setup-link-pair@asante.example';
const SETUP_PHONE_TYPED = '+233 20 111 2222';
const SETUP_PHONE_WIRE = '+233201112222';

async function asOfficer(
  page: Page,
  who: 'maker' | 'approver',
  shared: World,
  calls: Call[],
): Promise<void> {
  await stubVendorOnboardingApi(
    page,
    who === 'maker'
      ? { permissions: [...MAKER_KEYS, 'vendor.read'], principal: IDS.maker }
      : { permissions: APPROVER_KEYS, principal: IDS.approver },
    shared,
    calls,
  );
}

/** Where a browser could have left a typed value: the page's text, the address, the controls' values and both storages. */
async function leftBehind(page: Page, value: string): Promise<string[]> {
  return page.evaluate((needle) => {
    const found: string[] = [];
    if (document.body.textContent.includes(needle)) found.push('text');
    if (location.href.includes(needle)) found.push('address');
    for (const control of document.querySelectorAll('input, textarea')) {
      if ((control as HTMLInputElement).value.includes(needle)) found.push('control');
    }
    for (const [name, store] of [
      ['local', localStorage],
      ['session', sessionStorage],
    ] as const) {
      for (let index = 0; index < store.length; index += 1) {
        const key = store.key(index) ?? '';
        if (key.includes(needle) || (store.getItem(key) ?? '').includes(needle)) found.push(name);
      }
    }
    return found;
  }, value);
}

test.describe('adding a vendor and deciding it from another browser', () => {
  // Break caught: a form that sends something the contract has not, a toast that echoes the setup link, or an application that only the browser that made it can see.
  test('one officer adds a vendor; another, in another browser, opens it from the queue and approves it', async ({
    page,
    context,
  }) => {
    const shared = world();
    const calls: Call[] = [];
    const watch = watchPage(page);
    await asOfficer(page, 'maker', shared, calls);

    await page.goto('/admin/vendors/new');
    await page.getByRole('textbox', { name: /Legal name/ }).fill('Asante Fabrics Ltd');
    await page.getByRole('textbox', { name: /Business phone/ }).fill('+233 24 000 0000');
    await page.getByRole('textbox', { name: /Setup link phone/ }).fill(SETUP_PHONE_TYPED);
    await page.getByRole('textbox', { name: /Setup link email/ }).fill(SETUP_EMAIL);
    await page.getByRole('button', { name: 'Review' }).click();

    await expect(
      page.getByRole('heading', { name: 'Check before you add the vendor' }),
    ).toBeVisible();
    await expect(page.getByText('Nothing is sent yet')).toBeVisible();
    expect(await leftBehind(page, SETUP_EMAIL)).toEqual(['control']);
    await page.getByRole('button', { name: 'Add the vendor' }).click();

    await expect(
      page.getByText('Asante Fabrics Ltd was added. Its application is waiting for an approver.'),
    ).toBeVisible();
    const created = calls.filter((call) => call.method === 'POST');
    expect(created).toHaveLength(1);
    expect(created[0]?.idempotencyKey).toMatch(/^[0-9a-f-]{36}$/);
    expect(created[0]?.body).toEqual({
      responsible_hub_id: IDS.hub,
      legal_name: 'Asante Fabrics Ltd',
      contact_phone: '+233240000000',
      recovery_phone: SETUP_PHONE_WIRE,
      recovery_email: SETUP_EMAIL,
    });
    // The pair is nowhere after the answer: not in the page, the address, a control or a storage; the form is clean for the next one.
    expect(await leftBehind(page, SETUP_EMAIL)).toEqual([]);
    expect(await leftBehind(page, SETUP_PHONE_WIRE)).toEqual([]);
    await expect(page.getByRole('textbox', { name: /Legal name/ })).toHaveValue('');
    expect(watch.problems).toEqual([]);

    // Another officer, in another browser: the queue shows what the first made, from the server.
    const second = await context.newPage();
    const secondWatch = watchPage(second);
    await asOfficer(second, 'approver', shared, calls);
    await second.goto('/admin/vendors/approvals');
    await second.getByRole('link', { name: 'Asante Fabrics Ltd' }).click();

    await expect(
      second.getByRole('heading', { level: 1, name: 'Asante Fabrics Ltd' }),
    ).toBeFocused();
    await expect(second.getByText('Efua Mensah')).toBeVisible();
    await second.getByRole('radio', { name: /^Approve/ }).check();
    await second.getByRole('radio', { name: 'Its registered phone' }).check();
    await second.getByRole('button', { name: 'Review the decision' }).click();
    const dialog = second.getByRole('alertdialog', { name: 'Approve Asante Fabrics Ltd?' });
    await expect(dialog).toBeVisible();
    await dialog.getByRole('button', { name: 'Approve' }).click();

    await expect(
      second.getByText(
        'Asante Fabrics Ltd is approved. The setup link was queued for its registered phone.',
      ),
    ).toBeVisible();
    const decision = calls.find((call) => call.path.endsWith('/decision'));
    expect(decision?.ifMatch).toMatch(/^"org-/);
    expect(decision?.body).toEqual({ approved: true, delivery_channel: 'PHONE' });

    // A reload shows the same from the server, and the first browser sees it too.
    await second.reload();
    await expect(second.getByText('Kojo Appiah', { exact: false })).toBeVisible();
    await expect(second.getByRole('button', { name: 'Review the decision' })).toHaveCount(0);
    await page.goto('/admin/vendors/approvals?view=approved');
    await expect(page.getByRole('link', { name: 'Asante Fabrics Ltd' })).toBeVisible();
    expect(secondWatch.problems).toEqual([]);
  });

  // Break caught: a lost answer sent again as a new vendor.
  test('keeps what was typed and makes one vendor when a lost answer is sent again', async ({
    page,
  }) => {
    const shared = world({ loseNextCreateAnswer: true });
    const calls: Call[] = [];
    await asOfficer(page, 'maker', shared, calls);

    await page.goto('/admin/vendors/new');
    await page.getByRole('textbox', { name: /Legal name/ }).fill('Lost Answer Traders');
    await page.getByRole('textbox', { name: /Business email/ }).fill('orders@lost.example');
    await page.getByRole('textbox', { name: /Setup link email/ }).fill(SETUP_EMAIL);
    await page.getByRole('button', { name: 'Review' }).click();
    await page.getByRole('button', { name: 'Add the vendor' }).click();

    await expect(page.getByText(/it is not known whether the vendor was added/)).toBeVisible();
    // The form is kept behind the review, with what was typed, which cannot change while the outcome is not known.
    await expect(
      page.getByRole('textbox', { name: /Legal name/, includeHidden: true }),
    ).toHaveValue('Lost Answer Traders');
    await page.getByRole('button', { name: 'Try again' }).click();

    await expect(page.getByText(/Lost Answer Traders was added/)).toBeVisible();
    const sends = calls.filter((call) => call.method === 'POST');
    expect(sends).toHaveLength(2);
    expect(sends[1]?.idempotencyKey).toBe(sends[0]?.idempotencyKey);
    expect(shared.organizations).toHaveLength(1);
  });
});

test.describe('a decision that meets a version that moved', () => {
  // Break caught: a decision made on what was not read again, or a page that loses the reason the officer typed.
  test('says it changed, clears the choice, keeps the words typed, and shows what the other officer decided after a reload', async ({
    page,
  }) => {
    const shared = world({ organizations: [waiting()], decideElsewhereFirst: true });
    const calls: Call[] = [];
    await asOfficer(page, 'approver', shared, calls);

    await page.goto(`/admin/vendors/approvals/${IDS.waiting}`);
    await page.getByRole('radio', { name: /^Reject/ }).check();
    await page.getByRole('textbox', { name: /Reason/ }).fill('Not a business we serve');
    await page.getByRole('button', { name: 'Review the decision' }).click();
    await page.getByRole('alertdialog').getByRole('button', { name: 'Reject' }).click();

    await expect(
      page.getByText(/This application changed after you opened it/).first(),
    ).toBeVisible();
    // Nothing is decided on what was not read again.
    expect(shared.organizations[0]?.decided_by).toBe(IDS.elsewhere);
    await page
      .getByRole('alertdialog')
      .getByRole('button', { name: /Read|Reload/ })
      .click();

    // After the read the application is decided: no act is offered, and it says by whom and why.
    await expect(page.getByText('Ama Owusu', { exact: false })).toBeVisible();
    await expect(page.getByText('Duplicate of another vendor')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Review the decision' })).toHaveCount(0);
  });
});

test.describe('the screens at the verified widths', () => {
  for (const viewport of VIEWPORTS) {
    test(`have no WCAG violations at ${String(viewport.width)} px, in their states`, async ({
      page,
    }) => {
      await page.setViewportSize(viewport);
      const shared = world({ organizations: [waiting()] });
      await asOfficer(page, 'approver', shared, []);

      await page.goto('/admin/vendors/approvals');
      await expect(page.getByRole('link', { name: 'Waiting Traders Ltd' }).first()).toBeVisible();
      expect(await wcagViolations(page)).toEqual([]);

      await page.goto(`/admin/vendors/approvals/${IDS.waiting}`);
      await page.getByRole('radio', { name: /^Approve/ }).check();
      await expect(page.getByRole('radio', { name: 'Its registered phone' })).toBeVisible();
      expect(await wcagViolations(page)).toEqual([]);
      expect(
        await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth),
      ).toBeLessThanOrEqual(0);
    });
  }

  test('have no WCAG violations on the form at 320 px, in its review', async ({ page }) => {
    await page.setViewportSize({ width: 320, height: 640 });
    await asOfficer(page, 'maker', world(), []);
    await page.goto('/admin/vendors/new');
    await expect(page.getByRole('textbox', { name: /Legal name/ })).toBeVisible();
    expect(await wcagViolations(page)).toEqual([]);

    await page.getByRole('textbox', { name: /Legal name/ }).fill('Asante Fabrics Ltd');
    await page.getByRole('textbox', { name: /Business email/ }).fill('orders@asante.example');
    await page.getByRole('textbox', { name: /Setup link email/ }).fill('s@asante.example');
    await page.getByRole('button', { name: 'Review' }).click();
    await expect(
      page.getByRole('heading', { name: 'Check before you add the vendor' }),
    ).toBeVisible();
    expect(await wcagViolations(page)).toEqual([]);
  });
});
