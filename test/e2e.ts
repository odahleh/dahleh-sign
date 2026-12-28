/**
 * Browser end-to-end check: setup, upload, place fields, send to two signers, sign on a phone-sized
 * screen in Hebrew and Arabic, download the sealed PDF and verify it.
 *
 *   npm run build && npm run e2e
 *
 * Needs Playwright with Chromium available (`npm i -D playwright && npx playwright install chromium`);
 * it is not a project dependency because the app itself does not need it.
 */
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';
import { sampleContract } from './fixtures';

// Loaded untyped on purpose: Playwright is not installed with the project.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const { chromium, devices }: any = createRequire(import.meta.url)('playwright');

const PORT = 3456;
const BASE = `http://localhost:${PORT}`;
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dahleh-sign-e2e-'));
const pdfPath = path.join(tmp, 'lease.pdf');
fs.writeFileSync(pdfPath, await sampleContract());

const server = spawn(process.execPath, ['dist/server.js'], {
  env: { ...process.env, PORT: String(PORT), DATA_DIR: path.join(tmp, 'data'), DATABASE_URL: '', BASE_URL: BASE, APP_SECRET: 'e2e-secret-e2e-secret-e2e-secret' },
  stdio: 'inherit',
});
async function waitForServer() {
  for (let i = 0; i < 100; i++) {
    try { if ((await fetch(`${BASE}/healthz`)).ok) return; } catch { /* not up yet */ }
    await new Promise((r) => setTimeout(r, 200));
  }
  throw new Error('server did not start; run `npm run build` first');
}

const browser = await chromium.launch();
const problems: string[] = [];
function watch(page: any) {
  page.on('pageerror', (e: Error) => problems.push(`page error: ${e.message}`));
  page.on('console', (m: any) => { if (m.type() === 'error' && !/status of 401/.test(m.text())) problems.push(`console: ${m.text()}`); });
}

/** Walks the guided signing flow on a phone-sized screen and returns the download link shown afterwards. */
async function sign(link: string, opts: { code?: string; id?: string } = {}): Promise<string | null> {
  const ctx = await browser.newContext({ ...devices['iPhone 13'] });
  const page = await ctx.newPage();
  watch(page);
  await page.goto(link);
  if (opts.code) {
    await page.fill('[data-testid=unlock-code]', '0000');
    await page.keyboard.press('Enter');
    await page.waitForSelector('[role=alert], .text-danger');
    await page.fill('[data-testid=unlock-code]', opts.code);
    await page.keyboard.press('Enter');
  }
  await page.waitForSelector('[data-testid=sign-next]');
  await page.waitForSelector('[data-page] canvas');
  const input = page.locator('[data-testid=value-input]');
  const canvas = page.locator('[data-testid=sig-canvas]');
  const submit = page.locator('[data-testid=sign-submit]');
  for (let i = 0; i < 25 && !(await submit.isVisible()); i++) {
    if (await input.isVisible()) {
      if ((await input.getAttribute('type')) === 'date') await input.fill('2026-01-15');
      else if ((await input.getAttribute('inputmode')) === 'numeric') {
        await input.fill('123456789'); // wrong check digit: must be rejected
        await page.click('[data-testid=value-save]');
        assert.ok(await input.isVisible(), 'an invalid ID number must not be accepted');
        await input.fill(opts.id ?? '123456782');
      } else if (!(await input.inputValue())) await input.fill('Test');
      await page.click('[data-testid=value-save]');
    } else if (await canvas.isVisible()) {
      const b = (await canvas.boundingBox())!;
      await page.mouse.move(b.x + 40, b.y + b.height * 0.6);
      await page.mouse.down();
      for (let k = 0; k <= 30; k++) await page.mouse.move(b.x + 40 + (k * (b.width - 80)) / 30, b.y + b.height * (0.5 + 0.28 * Math.sin(k / 2.2)), { steps: 2 });
      await page.mouse.up();
      await page.click('[data-testid=sig-done]');
    } else {
      await page.click('[data-testid=sign-next]');
      await page.waitForTimeout(900);
      if (!(await input.isVisible()) && !(await canvas.isVisible()) && !(await submit.isVisible())) await page.locator('.pulse-ring').first().click();
    }
    await page.waitForTimeout(600);
  }
  await submit.waitFor();
  const idField = page.locator('[data-testid=finish-id]');
  if (opts.id && (await idField.isVisible()) && !(await idField.inputValue())) await idField.fill(opts.id);
  await page.check('[data-testid=consent]');
  await submit.click();
  await submit.waitFor({ state: 'detached' });
  const download = page.locator('[data-testid=download-signed]');
  await download.waitFor();
  const href = await download.getAttribute('href');
  assert.equal(await page.evaluate(() => document.documentElement.dir), 'rtl');
  await ctx.close();
  return href;
}

try {
  await waitForServer();
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  const page = await ctx.newPage();
  watch(page);

  // First-run setup
  await page.goto(BASE);
  await page.fill('input[name=org_name]', 'Galil Properties');
  await page.fill('input[name=name]', 'Dana Levi');
  await page.fill('input[name=email]', 'dana@example.com');
  await page.fill('input[name=password]', 'correct-horse-9');
  await page.click('button[type=submit]');

  // Upload and place fields for two signers
  await page.waitForSelector('[data-testid=upload-input]', { state: 'attached' });
  await page.setInputFiles('[data-testid=upload-input]', pdfPath);
  await page.waitForSelector('[data-page] canvas');
  const pages = page.locator('[data-page]');
  assert.equal(await pages.count(), 2);
  async function place(tool: string, pageIndex: number, fx: number, fy: number) {
    await page.click(`[data-testid=tool-${tool}]`);
    const p = pages.nth(pageIndex);
    await p.scrollIntoViewIfNeeded();
    let box = (await p.boundingBox())!;
    const y = box.y + box.height * fy;
    if (y > 740 || y < 140) { await page.mouse.move(500, 400); await page.mouse.wheel(0, y - 400); await page.waitForTimeout(300); box = (await p.boundingBox())!; }
    await page.mouse.click(box.x + box.width * fx, box.y + box.height * fy);
    await page.waitForTimeout(150);
  }
  await page.locator('input[aria-label="Signer label"]').first().fill('Tenant');
  await place('name', 0, 0.4, 0.328);
  await place('id_number', 0, 0.4, 0.375);
  await place('checkbox', 0, 0.113, 0.424);
  await place('signature', 1, 0.27, 0.28);
  await place('date', 1, 0.235, 0.354);
  await page.click('[data-testid=add-signer]');
  await page.locator('input[aria-label="Signer label"]').nth(1).fill('Landlord');
  await place('signature', 1, 0.705, 0.28);
  assert.equal(await page.locator('[data-testid^=placed-]').count(), 6);
  await page.waitForSelector('[data-testid=save-state][data-state=saved]');

  // Send: Hebrew signer with access code and ID, then Arabic signer, one after another
  await page.click('[data-testid=builder-send]');
  const cards = page.locator('[data-testid=signer-card]');
  await cards.first().waitFor();
  await cards.nth(0).locator('[name=signer-name]').fill('יעל כהן');
  await cards.nth(0).locator('[name=signer-locale]').selectOption('he');
  await cards.nth(0).locator('[name=signer-phone]').fill('050-123-4567');
  await cards.nth(0).locator('button[aria-expanded]').click();
  await cards.nth(0).locator('[name=signer-auth]').selectOption('access_code');
  await cards.nth(0).locator('[name=signer-code]').fill('4821');
  await cards.nth(0).locator('[name=signer-require-id]').check();
  await cards.nth(1).locator('[name=signer-name]').fill('أحمد منصور');
  await cards.nth(1).locator('[name=signer-locale]').selectOption('ar');
  await cards.nth(1).locator('[name=signer-phone]').fill('+972 52-765-4321');
  await page.locator('input[name=order]').nth(1).check();
  await page.click('[data-testid=create-links]');
  await page.waitForSelector('[data-testid=signer]');
  const submissionUrl = page.url();

  const whatsapp = await page.locator('[data-testid=share-whatsapp]').evaluateAll((els: HTMLAnchorElement[]) => els.map((e) => e.href));
  assert.match(whatsapp[0], /^https:\/\/wa\.me\/972501234567\?text=/);
  assert.match(whatsapp[1], /^https:\/\/wa\.me\/972527654321\?text=/);
  const messages: string[] = await page.locator('[data-testid=share-message]').allTextContents();
  assert.match(messages[0], /שלום יעל כהן/);
  assert.match(messages[1], /مرحبا أحمد منصور/);
  const links = messages.map((m) => m.split(' ').pop()!);

  // Both sign on a phone
  await sign(links[0], { code: '4821', id: '123456782' });
  assert.equal((await fetch(`${BASE}/api/verify/${page.url().split('/').pop()}`)).status, 404, 'not verifiable before everyone signed');
  const finalHref = await sign(links[1]);
  assert.ok(finalHref, 'the last signer is offered the signed document');

  // The sender sees it completed; the sealed file verifies and a different file does not
  await page.goto(submissionUrl);
  await page.waitForSelector('[data-testid=download]');
  const res = await fetch(BASE + finalHref);
  assert.equal(res.status, 200);
  const finalPath = path.join(tmp, 'signed.pdf');
  fs.writeFileSync(finalPath, Buffer.from(await res.arrayBuffer()));
  const id = submissionUrl.split('/').pop();
  await page.goto(`${BASE}/verify/${id}`);
  await page.setInputFiles('[data-testid=verify-input]', finalPath);
  await page.waitForSelector('[data-testid=verify-ok]');
  await page.goto(`${BASE}/verify/${id}`);
  await page.setInputFiles('[data-testid=verify-input]', pdfPath);
  await page.waitForSelector('[data-testid=verify-fail]');

  assert.deepEqual(problems, []);
  console.log('e2e: all steps passed');
} finally {
  await browser.close();
  server.kill('SIGTERM');
  fs.rmSync(tmp, { recursive: true, force: true });
}
