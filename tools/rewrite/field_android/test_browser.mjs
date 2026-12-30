import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const workspaceRequire = createRequire(new URL('../../../frontend/package.json', import.meta.url));
const playwright = process.env.ASTERING_FIELD_PLAYWRIGHT
  ? workspaceRequire(process.env.ASTERING_FIELD_PLAYWRIGHT)
  : workspaceRequire('@playwright/test');
const engines = process.argv.length > 2 ? process.argv.slice(2) : ['chromium'];
for (const engine of engines) assert.ok(['chromium', 'firefox', 'webkit'].includes(engine), `Unknown engine ${engine}`);
const revision = '3fbcffdfa97301c765828bbb58cffb6629fe6a5b';
const archive = 'a'.repeat(64);
const apk = 'b'.repeat(64);
const expectedIds = [
  'setup-apk-https-login', 'E037-1', 'E037-2', 'E037-3', 'E037-4',
  'E146-1', 'E146-2', 'E146-3', 'E146-4',
];
const folder = await mkdtemp(join(tmpdir(), 'astering-android-field-'));
const output = join(folder, 'Android field record.html');
const sample = { version: '3.0.0-dev', revision, archiveSha256: archive, executableSha256: '' };
const external = [];

async function importRecord(page, content) {
  await page.locator('#import').setInputFiles({
    name: 'receipt.json', mimeType: 'application/json', buffer: Buffer.from(content),
  });
}

async function testFile(engine, url) {
  const browser = await playwright[engine].launch({
    headless: true, executablePath: engine === 'webkit' ? process.env.ASTERING_FIELD_WEBKIT : undefined,
  });
  try {
    const context = await browser.newContext({ acceptDownloads: true, viewport: { width: 320, height: 740 } });
    await context.route(/^https?:\/\//, (route) => {
      external.push(route.request().url());
      return route.abort();
    });
    await context.addInitScript(() => { window.print = () => { window.fieldPrintCalls = (window.fieldPrintCalls || 0) + 1; }; });
    const page = await context.newPage();
    const errors = [];
    page.on('pageerror', (error) => errors.push(error.message));
    page.on('console', (message) => {
      if (message.type() === 'error') errors.push(message.text());
    });
    await page.goto(url);
    await page.locator('#E146-4-status').waitFor();
    assert.equal(new URL(page.url()).protocol, 'file:');
    assert.equal(await page.locator('html').getAttribute('lang'), 'zh-CN');
    assert.match(await page.locator('h1').first().textContent(), /真机验收/);
    for (const id of expectedIds) assert.equal(await page.locator(`#${id}-status`).inputValue(), 'pending');
    assert.deepEqual(await page.locator('[name$="-status"]').evaluateAll((nodes) => nodes.map((node) => node.name)),
      expectedIds.map((id) => `${id}-status`));
    assert.equal(await page.locator('#device-apkSha256').inputValue(), apk);
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth));
    await page.locator('#language').selectOption('en');
    assert.match(await page.title(), /Android field record/);
    await page.locator('.check').first().locator('summary').click();
    assert.match(await page.locator('.check').first().locator('details p').innerText(), /HTTPS origin manually/);

    await page.locator('#device-model').fill('Synthetic handset');
    await page.locator('#E037-1-status').selectOption('pass');
    assert.match(await page.locator('#E037-1-review').innerText(), /Add an evidence reference/);
    await page.locator('#E037-1-evidence').fill('E037-1.png');
    assert.ok(await page.locator('#E037-1-review').isHidden());
    await page.locator('#E146-2-status').selectOption('fail');
    await page.locator('#E146-2-evidence').fill('E146-2.webm');
    assert.match(await page.locator('#E146-2-review').innerText(), /Record the mismatch/);
    await page.locator('#E146-2-notes').fill('Sync succeeded.\nNo Android notification card appeared.');
    assert.ok(await page.locator('#E146-2-review').isHidden());

    await page.locator('#print').click();
    await page.emulateMedia({ media: 'print' });
    assert.ok(await page.locator('#editor').isHidden());
    assert.match(await page.locator('#print-record').innerText(), /Synthetic handset/);
    assert.match(await page.locator('#print-record').innerText(), /No Android notification card appeared/);
    assert.equal(await page.evaluate(() => window.fieldPrintCalls), 1);
    await page.emulateMedia({ media: 'screen' });

    const [download] = await Promise.all([page.waitForEvent('download'), page.locator('#export').click()]);
    assert.match(download.suggestedFilename(), /astering-android-field-3fbcffdfa973\.json$/);
    const receipt = JSON.parse(await readFile(await download.path(), 'utf8'));
    assert.deepEqual(receipt.candidate, sample);
    assert.deepEqual(receipt.checks.map(({ id }) => id), expectedIds);
    assert.deepEqual(receipt.checks.find(({ id }) => id === 'E146-2'), {
      id: 'E146-2', status: 'fail', evidence: 'E146-2.webm', notes: 'Sync succeeded.\nNo Android notification card appeared.',
    });
    assert.equal(receipt.checks.find(({ id }) => id === 'E146-1').status, 'pending');
    assert.equal(receipt.language, 'en');

    await importRecord(page, JSON.stringify({ ...receipt, candidate: { ...sample, archiveSha256: 'c'.repeat(64) } }));
    await page.waitForFunction(() => document.querySelector('#message').textContent.includes('different candidate'));
    assert.equal(await page.locator('#device-model').inputValue(), 'Synthetic handset');
    await importRecord(page, JSON.stringify({ ...receipt, checks: [...receipt.checks].reverse() }));
    await page.waitForFunction(() => document.querySelector('#message').textContent.includes('did not match'));
    assert.equal(await page.locator('#E037-1-status').inputValue(), 'pass');

    const same = structuredClone(receipt);
    same.language = 'zh-CN';
    same.device.model = '离线合成机';
    same.checks[1].notes = '<img src="https://example.test/never-requested">';
    await importRecord(page, JSON.stringify(same));
    await page.waitForFunction(() => document.querySelector('#language').value === 'zh-CN');
    assert.equal(await page.locator('#device-model').inputValue(), '离线合成机');
    assert.equal(await page.locator('#E037-1-notes').inputValue(), same.checks[1].notes);
    assert.equal(await page.locator('img').count(), 0);
    assert.equal(await page.locator('#E146-2-status').inputValue(), 'fail');
    const blank = await context.newPage();
    await blank.goto(url);
    await blank.locator('#E146-2-status').waitFor();
    assert.equal(await blank.locator('#E146-2-status').inputValue(), 'pending');
    assert.equal(await blank.locator('#device-model').inputValue(), '');
    assert.deepEqual(errors, []);
    assert.deepEqual(external, []);
    console.log(`PASS ${engine} file URL, mobile layout, language, review, print, offline JSON round-trip and rejection`);
  } finally {
    await browser.close();
  }
}

try {
  execFileSync('python3', [
    '-B', fileURLToPath(new URL('./generate.py', import.meta.url)),
    '--version', sample.version, '--revision', revision, '--archive-sha256', archive, '--apk-sha256', apk, output,
  ]);
  for (const engine of engines) await testFile(engine, pathToFileURL(output).href);
} finally {
  await rm(folder, { recursive: true, force: true });
}
