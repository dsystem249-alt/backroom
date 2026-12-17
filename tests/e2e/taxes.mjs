// Run against the built web app with CHROME pointing at a Chromium executable.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { chromium } from 'playwright-core';
import { startApp } from '../../server/app.js';

const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'backroom-tax-'));
const app = await startApp({ dir: folder, port: 0, background: false });
const base = 'http://127.0.0.1:' + app.listener.port;
const browser = await chromium.launch({ executablePath: process.env.CHROME || undefined });
const output = process.argv[2];
if (output) fs.mkdirSync(output, { recursive: true });
const errors = [];
async function signIn(username, width) {
  const page = await browser.newPage({ viewport: { width, height: 860 }, isMobile: width < 600 });
  page.setDefaultTimeout(8000);
  page.on('pageerror', err => errors.push(err.message));
  await page.goto(base);
  await page.getByLabel('Username').fill(username);
  await page.getByLabel('Password').fill('temporary password');
  await page.getByRole('button', { name: 'Sign in' }).click();
  await page.locator('.shell').waitFor();
  return page;
}
try {
  app.auth.setup({ name: 'Admin', username: 'admin', password: 'temporary password' });
  app.auth.addUser({ name: 'Seller', username: 'seller', role: 'seller', password: 'temporary password' });
  const c = app.real;
  c.settings.set('onboarding', { done: true });
  const shirt = c.inventory.create({ title: 'Linen shirt', quantity: 2, target_price: 2400 });
  c.expenses.create({ category: 'supplies', vendor: 'Packing store', amount: 225 });
  const lastYear = String(new Date().getFullYear() - 1);
  const hat = c.inventory.create({ title: 'Blue hat', purchase_cost: 100 });
  const earlier = c.orders.create({ item_id: hat.id, price: 1200, marketplace: 'ebay',
    sold_at: lastYear + '-06-12', handed_over: true });
  const p = await signIn('seller', 390);
  await p.goto(base + '/#/inventory/' + shirt.id);
  await p.locator('.top').getByRole('button', { name: 'More' }).click();
  await p.getByText('Record a sale', { exact: true }).click();
  await p.getByLabel('How many').fill('2');
  await p.getByText('Item total $48.00').waitFor();
  await p.locator('.sheet').getByRole('button', { name: 'Record sale', exact: true }).click();
  await p.getByText('Sale recorded', { exact: true }).waitFor();
  assert.equal(c.inventory.row(shirt.id).quantity, 0);
  await p.locator('nav.tabs').getByRole('button', { name: 'More' }).click();
  await p.locator('.sheet').getByRole('link', { name: 'Taxes' }).click();
  await p.getByText(/Missing item costs/).click();
  await p.getByText('Add cost', { exact: true }).click();
  await p.getByLabel('Cost per item').fill('5');
  await p.locator('.sheet').getByRole('button', { name: 'Save', exact: true }).click();
  await p.locator('.bx-stats').getByText('$35.75').waitFor();
  await p.locator('summary').filter({ hasText: 'Missing receipts' }).click();
  await p.getByText('Attach', { exact: true }).click();
  await p.locator('.sheet input[type=file]').setInputFiles({
    name: 'receipt.pdf', mimeType: 'application/pdf', buffer: Buffer.from('%PDF-1.4 sample expense')
  });
  await p.locator('.sheet').getByRole('button', { name: 'Save', exact: true }).click();
  await p.getByText('Save summary').waitFor();
  assert.equal(await p.locator('summary').filter({ hasText: 'Missing receipts' }).count(), 0);
  assert.equal(await p.evaluate(() => document.documentElement.scrollWidth > innerWidth + 1), false);
  if (output) await p.screenshot({ path: path.join(output, 'phone.png'), fullPage: true });
  await p.getByLabel('Tax year').selectOption(lastYear);
  await p.locator('summary').filter({ hasText: 'Estimated fees' }).click();
  await p.getByText('Check fees', { exact: true }).click();
  await p.getByLabel('Marketplace fee').fill('1.20');
  await p.getByLabel('Payment fee').fill('0.30');
  await p.locator('.sheet').getByRole('button', { name: 'Save', exact: true }).click();
  await p.locator('.bx-stats').getByText('$9.50').waitFor();
  assert.equal(c.orders.row(earlier.id).fees_estimated, 0);
  await p.goto(base + '/#/expenses?view=payouts');
  await p.getByText('Should have paid out').waitFor();
  const admin = await signIn('admin', 1280);
  await admin.goto(base + '/#/taxes');
  await admin.locator('.bx-stats').getByText('$35.75').waitFor();
  const downloading = admin.waitForEvent('download');
  await admin.getByText('Download tax folder').click();
  const download = await downloading;
  assert.match(download.suggestedFilename(), /tax-\d{4}\.zip$/);
  if (output) {
    await download.saveAs(path.join(output, 'test.zip'));
    await admin.screenshot({ path: path.join(output, 'desktop.png'), fullPage: true });
  }
  await admin.getByLabel('Tax year').selectOption(String(new Date().getFullYear() - 1));
  await admin.getByText(/No expenses logged/).waitFor();
  assert.deepEqual(errors, []);
  console.log('Passed: item sale, quantity total, seller tax view, cost correction, receipt, fee check, payouts, admin ZIP, year selection.');
} catch (error) {
  for (const context of browser.contexts()) {
    const page = context.pages()[0];
    if (page) console.error(page.url(), (await page.locator('body').innerText()).slice(-650));
  }
  throw error;
} finally {
  await browser.close();
  await app.close();
  fs.rmSync(folder, { recursive: true, force: true });
}
