import { test, expect, type Page } from '@playwright/test';

const shot = async (page: Page, name: string) => {
  await page.evaluate(() => window.scrollTo({ top: 0, behavior: 'instant' }));
  await page.waitForTimeout(1100); // let entrance animations finish
  await page.screenshot({ path: 'test-results/' + name + '.png', fullPage: true });
};
const noSideScroll = async (page: Page) => expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), 'page scrolls sideways at ' + page.url()).toBe(true);
const signIn = async (page: Page, id: string, secret: string) => {
  await page.locator('#l-id').fill(id);
  await page.locator('#l-secret').fill(secret);
  await page.getByRole('button', { name: 'Sign in', exact: true }).click();
};
/** Every menu entry leads to a page whose heading and browser tab carry the same name. */
const oneNamePerPage = async (page: Page, expected: string[]) => {
  const menu = await page.getByRole('navigation', { name: 'Main' }).getByRole('link')
    .evaluateAll(links => links.map(a => ({ href: a.getAttribute('href')!, name: (a.querySelector(':scope > span') ?? a).textContent!.trim() })));
  expect(menu.map(m => m.name)).toEqual(expected);
  for (const { href, name } of menu) {
    await page.goto(href);
    await expect(page, href).toHaveTitle(name + ' · Hisaab');
    // Visitors see a headline on the home page; every other page is headed by its name.
    if (name !== 'Home') await expect(page.getByRole('heading', { level: 1 }), href).toHaveText(name);
  }
};
const record = async (page: Page, reason: string) => {
  await page.getByLabel('Reason / borrower agreement').fill(reason);
  await page.getByRole('button', { name: 'Record loan update' }).click();
};

test('loan and payment management, end to end', async ({ page }) => {
  test.setTimeout(240000);
  // Script errors and Content-Security-Policy violations on any page fail the run.
  const problems: string[] = [];
  page.on('pageerror', e => problems.push(page.url() + ' :: ' + e.message));
  page.on('console', m => { if (m.type() === 'error') problems.push(page.url() + ' :: ' + m.text().slice(0, 300)); });

  await page.goto('/');
  await expect(page.getByRole('heading', { name: /Every rupee accounted for/ })).toBeVisible();
  await shot(page, 'home');
  await oneNamePerPage(page, ['Home', 'Loan Calculator', 'Apply for a Loan']);
  await page.goto('/login');
  await expect(page).toHaveTitle('Sign In · Hisaab');
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Sign In');

  await page.goto('/calculator');
  await page.waitForLoadState('networkidle');
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Loan Calculator');
  await expect(page.getByText('Same rate, two ways of charging it')).toBeVisible();
  await shot(page, 'calculator');
  await page.getByLabel('Annual interest (%)').fill('0');
  await expect(page.locator('.quote-panel')).toContainText('25,000');
  await page.getByText('View all 12 installments').click();
  await expect(page.locator('tbody tr')).toHaveCount(12);
  await page.setViewportSize({ width: 390, height: 844 });
  await noSideScroll(page);
  await shot(page, 'calculator-mobile');
  await page.setViewportSize({ width: 1440, height: 1000 });

  await page.goto('/proof');
  await expect(page).toHaveURL(/\/login/);
  await signIn(page, 'sana', 'hisaab-ops');
  await expect(page).toHaveURL(/\/proof/);
  await expect(page.getByText('published starting password')).toBeVisible();
  await page.goto('/');
  await oneNamePerPage(page, ['Home', 'Dashboard', 'Borrowers', 'Loans', 'Loan Calculator', 'Payments', 'Audit', 'Simulator', 'Settings']);

  // Staff accounts live under Settings.
  await page.goto('/settings');
  await page.waitForLoadState('networkidle');
  await page.getByText('Add a staff member').click();
  const colleague = 'e2e' + String(Date.now()).slice(-6);
  await page.locator('#ns-u').fill(colleague);
  await page.locator('#ns-n').fill('Browser Test Staff');
  await page.locator('#ns-p').fill('a-long-test-password');
  await page.getByRole('button', { name: 'Add staff member', exact: true }).click();
  const staffRow = page.locator('.pin-row').filter({ hasText: colleague });
  await expect(staffRow).toBeVisible();
  await staffRow.getByRole('button', { name: 'Turn off' }).click();
  await expect(page.getByRole('status').filter({ hasText: 'turned off' })).toBeVisible();
  await expect(staffRow.getByRole('button', { name: 'Turn back on' })).toBeVisible();
  await shot(page, 'settings');

  // A loan product, with a late-fee policy.
  await page.goto('/loans?tab=products');
  await page.waitForLoadState('networkidle');
  await page.getByLabel('Product name').fill('Business monthly');
  await page.getByLabel('Interest rate (%)').fill('2');
  await page.getByLabel('Rate is quoted').selectOption('month');
  await expect(page.getByText('Stored as 24.00% a year')).toBeVisible();
  await page.getByLabel('Repayment frequency').selectOption('monthly');
  await page.getByRole('button', { name: 'Save product', exact: true }).click();
  await expect(page.getByRole('status').filter({ hasText: 'Product saved' })).toBeVisible();
  await expect(page.locator('.product-row').first()).toContainText('Business monthly');
  await shot(page, 'products');

  await page.goto('/payments?tab=reminders');
  await expect(page.getByText('Provider setup required.', { exact: false })).toBeVisible();

  // A borrower, a loan on that product, and a payment arriving through the webhook.
  await page.goto('/borrowers');
  await page.waitForLoadState('networkidle');
  const phone = '0300' + String(Date.now()).slice(-7);
  await page.locator('#nb-name').fill('Browser Test Borrower');
  await page.locator('#nb-phone').fill(phone);
  await page.locator('#nb-pin').fill('4321');
  await page.getByRole('button', { name: 'Add borrower', exact: true }).click();
  const confirmation = page.getByRole('status').filter({ hasText: 'Added B' });
  await expect(confirmation).toBeVisible();
  const bid = (await confirmation.innerText()).match(/B\d+/)![0];

  await page.goto('/loans?tab=issue');
  await page.waitForLoadState('networkidle');
  await expect(page.locator('.quote-panel')).toContainText('First monthly installment');
  await page.getByLabel('Borrower', { exact: true }).selectOption(bid);
  await page.getByRole('checkbox').check();
  await shot(page, 'issue-loan');
  await page.getByRole('button', { name: 'Confirm & issue loan' }).click();
  await expect(page.getByRole('status').filter({ hasText: 'issued' })).toBeVisible();

  const pay = async (id: string, rupees: string) => {
    const response = await page.request.post('/api/channels/easypaisa', {
      headers: { Authorization: 'Bearer hisaab-dev-ingest-token' },
      data: { event: 'payment.completed', txn_id: id, msisdn: phone, account_name: 'Browser Test Borrower', amount_pkr: rupees, note: 'L' + bid.slice(1), at: new Date().toISOString() },
    });
    expect(response.status()).toBe(202);
  };
  const first = 'EPA' + Date.now();
  await pay(first, '6000.00');

  // Part repayment that shortens the loan, previewed before it is recorded.
  await page.goto('/loans/' + bid);
  await page.waitForLoadState('networkidle');
  await page.getByRole('radio', { name: /Finish sooner/ }).check();
  await page.getByLabel('Amount (Rs)', { exact: true }).fill('5000');
  await expect(page.locator('.preview')).toContainText('Interest saved');
  await shot(page, 'loan-account-preview');
  await record(page, 'Borrower requested partial early repayment');
  await expect(page.getByRole('status').filter({ hasText: 'Loan updated' })).toBeVisible();
  await expect(page.getByText('shortened the term')).toBeVisible();
  await expect(page.getByLabel('Amount (Rs)', { exact: true })).toHaveValue('');

  await page.getByRole('radio', { name: /Restructure/ }).check();
  await page.getByLabel('Number of installments').fill('18');
  await expect(page.locator('.preview')).toContainText('New plan');
  await record(page, 'Borrower agreed to a longer plan');
  await expect(page.getByRole('status').filter({ hasText: 'Loan updated' })).toBeVisible();
  await expect(page.locator('tbody tr')).toContainText(['#1']);

  // Early settlement from money paid in, then a refund of what is left over.
  await pay('EPB' + Date.now(), '40000.00');
  await page.reload();
  await page.waitForLoadState('networkidle');
  await page.getByRole('radio', { name: /Early settlement/ }).check();
  await expect(page.locator('.preview')).toContainText('closes the loan');
  await record(page, 'Borrower asked to close the loan');
  await expect(page.getByText('Paid off').first()).toBeVisible();
  await shot(page, 'loan-account-settled');

  for (const [query, type] of [['', 'application/pdf'], ['?format=schedule', 'application/pdf'], ['?receipt=' + first, 'application/pdf'], ['?format=statement-csv', 'text/csv; charset=utf-8'], ['?format=schedule-csv', 'text/csv; charset=utf-8']]) {
    const file = await page.request.get('/api/statements/' + bid + query);
    expect(file.headers()['content-type'], query).toBe(type);
    expect(file.headers()['cache-control'], query).toBe('private, no-store');
    if (type === 'application/pdf') expect((await file.body()).subarray(0, 4).toString()).toBe('%PDF');
  }

  await page.goto('/payments?tab=refunds');
  await page.waitForLoadState('networkidle');
  await page.getByText('Refund some or all of it').click();
  await page.getByLabel('Reason', { exact: true }).fill('Loan closed, borrower wants the rest back');
  await page.getByRole('button', { name: 'Decide refund' }).click();
  await expect(page.getByText('Awaiting payout').first()).toBeVisible();
  await page.getByText('Record the payout, or cancel').click();
  await page.getByLabel('Payout reference').fill('TRX-778899');
  await page.getByRole('button', { name: 'Record as paid out' }).click();
  await expect(page.getByText('reference Wallet TRX-778899')).toBeVisible();
  await expect(page.getByRole('link', { name: 'Voucher PDF' })).toBeVisible();
  await shot(page, 'refunds');

  for (const tab of ['history', 'overdue', 'fees', 'reminders']) {
    await page.goto('/payments?tab=' + tab);
    await page.waitForLoadState('networkidle');
    await shot(page, 'payments-' + tab);
  }

  await page.setViewportSize({ width: 390, height: 844 });
  for (const url of ['/', '/console', '/console?tab=pay', '/console?tab=intake', '/borrowers', '/borrower/' + bid, '/settings', '/proof', '/simulate', '/loans', '/loans?tab=products', '/loans?tab=issue', '/loans/' + bid, '/payments', '/payments?tab=refunds', '/payments?tab=overdue']) {
    await page.goto(url);
    await page.waitForLoadState('networkidle');
    await noSideScroll(page);
  }
  await shot(page, 'payments-mobile');
  // On a phone the staff menu slides in, and Escape puts it away.
  await page.getByRole('button', { name: 'Open menu' }).click();
  await expect(page.getByRole('navigation', { name: 'Main' }).getByRole('link', { name: /^Borrowers/ })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('navigation', { name: 'Main' })).toBeHidden();
  await page.setViewportSize({ width: 1440, height: 1000 });

  // The ledger still balances after all of it.
  await page.goto('/proof');
  await expect(page.getByRole('heading', { name: /\d+ of \d+ checks pass/ })).toBeVisible();
  const [passed, total] = (await page.getByRole('heading', { name: /checks pass/ }).innerText()).match(/\d+/g)!;
  expect(passed).toBe(total);
  await shot(page, 'proof');

  // The borrower's side.
  await page.getByRole('button', { name: 'Sign out', exact: true }).click();
  await expect(page).toHaveURL(/\/login/);
  await signIn(page, phone, '4321');
  await expect(page).toHaveURL(new RegExp('/borrower/' + bid));
  await expect(page.getByRole('heading', { name: 'My loan terms' })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Changes to your repayment plan' })).toBeVisible();
  await shot(page, 'borrower-home');
  await oneNamePerPage(page, ['Home', 'My Loan', 'My Payments', 'Loan Calculator']);
  // The top bar fits at every width between a phone and a desktop.
  for (const width of [768, 860, 1000]) {
    await page.setViewportSize({ width, height: 900 });
    await page.goto('/payments');
    await noSideScroll(page);
    await expect(page.getByRole('button', { name: 'Sign out', exact: true })).toBeInViewport();
  }
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.goto('/borrower/' + bid + '?lang=ur');
  await expect(page.getByRole('heading', { name: 'میرے قرض کی شرائط' })).toBeVisible();
  await shot(page, 'borrower-home-urdu');
  await page.goto('/borrower/' + bid + '?tab=pay');
  await expect(page.getByRole('link', { name: 'Download receipt' }).first()).toBeVisible();
  await shot(page, 'borrower-payments');

  await page.goto('/payments?tab=reminders');
  await page.waitForLoadState('networkidle');
  await page.getByLabel('Send reminders by').selectOption('sms');
  await page.getByRole('checkbox').check();
  await page.getByRole('button', { name: 'Save preference' }).click();
  await expect(page.getByRole('status').filter({ hasText: 'Reminder preference saved' })).toBeVisible();
  await expect(page.getByLabel('Send reminders by')).toHaveValue('sms');
  await expect(page.getByRole('checkbox')).toBeChecked();

  expect((await page.request.get('/api/statements/B9999')).status()).toBe(403);
  expect((await page.request.get('/api/exports/overdue')).status()).toBe(403);
  const csv = await page.request.get('/api/statements/' + bid + '?format=csv');
  expect(await csv.text()).toContain('6000.00');

  // Dark theme is remembered by the server.
  await page.getByRole('button', { name: /Theme:/ }).click();
  await page.getByRole('button', { name: /Theme:/ }).click();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
  await page.goto('/borrower/' + bid);
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
  await shot(page, 'borrower-dark');

  expect(problems).toEqual([]);
});

test('security headers and public boundaries', async ({ page, request }) => {
  const home = await page.goto('/');
  const csp = home!.headers()['content-security-policy'];
  expect(csp).toContain("script-src 'self' 'nonce-");
  expect(csp).toContain("frame-ancestors 'none'");
  expect(home!.headers()['x-powered-by']).toBeUndefined();
  expect((await request.get('/api/statements/B001')).status()).toBe(401);
  expect((await request.get('/api/exports/payments')).status()).toBe(401);
  expect((await request.post('/api/reminders')).status()).toBe(401);
  expect((await request.post('/api/channels/constructor', { headers: { Authorization: 'Bearer hisaab-dev-ingest-token' }, data: {} })).status()).toBe(404);
  for (const url of ['/loans', '/payments', '/console', '/borrowers', '/settings', '/simulate', '/proof']) {
    await page.goto(url);
    await expect(page, url).toHaveURL(/\/login/);
  }
  // A banner message that this app didn't write is not shown.
  await page.goto('/login');
  await signIn(page, 'sana', 'hisaab-ops');
  await expect(page).toHaveURL(/\/console/);
  // The old address of the borrower list still works, and carries nothing readable across.
  await page.goto('/console?tab=people&done=Send+your+password+to+us');
  await expect(page).toHaveURL(/\/borrowers/);
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Borrowers');
  await expect(page.getByText('Send your password to us')).toHaveCount(0);
});
