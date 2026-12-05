/* The Figma plugin's UI (figma-plugin/dist/ui.html), driven in a browser.
 *
 * Figma isn't here, so the test plays the main thread: it stubs `parent` to
 * capture what the UI sends, and answers with plugin messages. The inventory is
 * the one captured from a real Figma file (tests/fixtures). Covers: the read +
 * verdict render, Apply sending a write plan for only the touched variables,
 * bringing in a template, the empty state, and no console errors. */
import { chromium } from 'playwright';
import { readFileSync } from 'node:fs';
const BASE = new URL('../figma-plugin/dist/ui.html', import.meta.url).href;
const inventory = JSON.parse(readFileSync(new URL('./fixtures/figma-inventory-written.json', import.meta.url), 'utf8'));
const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 380, height: 900 } });
const errors = [];
page.on('console', m => { if (m.type() === 'error') errors.push(m.text()); });
page.on('pageerror', e => errors.push('pageerror: ' + e.message));
const assert = (n, c) => console.log(`${c ? 'PASS' : 'FAIL'}  ${n}`);
await page.addInitScript(() => {
  window.__sent = [];
  Object.defineProperty(window, 'parent', { value: { postMessage: m => window.__sent.push(m.pluginMessage) } });
});
const sent = () => page.evaluate(() => window.__sent);
const reply = msg => page.evaluate(m => window.postMessage({ pluginMessage: m }, '*'), msg);

await page.goto(BASE);
await page.waitForTimeout(100);
assert('ui asks the main thread for the inventory on open', (await sent()).some(m => m.type === 'inventory'));

// a slower intent so the read has something to fix (emphasized → xslow 800ms)
const inv = JSON.parse(JSON.stringify(inventory));
inv.variables.find(v => v.name === 'emphasized/duration').valuesByMode['2:1'] = { type: 'VARIABLE_ALIAS', id: 'VariableID:2:8' };
await reply({ type: 'inventory', inventory: inv });
await page.waitForTimeout(150);
const grade = await page.textContent('#grade');
assert('a verdict renders (grade A–F)', /^[A-F]$/.test(grade.trim()));
assert('counts name the source collections', /Motion · primitives/.test(await page.textContent('#counts')));
assert('a mode picker appears for a two-mode system', !(await page.isHidden('#modeRow')));
const applyBtn = await page.$('[data-apply]');
assert('a finding offers Apply', !!applyBtn);
await page.evaluate(() => { window.__sent = []; });
await applyBtn.click();
await page.waitForTimeout(100);
const ex = (await sent()).find(m => m.type === 'execute');
assert('Apply sends a write plan', !!ex && ex.ops.length > 0);
assert('the plan only updates existing variables (no new ones, no deletes)', !!ex && ex.ops.every(o => o.op === 'var' && o.key.startsWith('id:')));
await reply({ type: 'executed', result: { created: 0, updated: ex ? ex.ops.length : 0, removed: 0 }, inventory });
await page.waitForTimeout(100);
assert('after writing, the UI re-reads (buttons re-enabled)', !(await page.isDisabled('#reread')));

// bring in a template
await page.selectOption('#template', 'IBM Carbon');
await page.waitForTimeout(100);
const planText = await page.textContent('#planText');
assert('a template stages a plan preview', /IBM Carbon/.test(planText) && /new/.test(planText));
await page.evaluate(() => { window.__sent = []; });
await page.click('#write');
const ex2 = (await sent()).find(m => m.type === 'execute');
assert('Write sends the template plan into Cadence collections', !!ex2 && ex2.ops.some(o => o.op === 'var' && o.name === 'duration/fast-01'));
await reply({ type: 'error', message: 'boom' });
await page.waitForTimeout(50);
assert('an error from Figma is shown, not swallowed', /boom/.test(await page.textContent('#bringErr')));

// a bad link is rejected with a clear message
await page.fill('#link', 'https://example.com/#not-a-system');
await page.dispatchEvent('#link', 'change');
await page.waitForTimeout(50);
assert('a bad link gets a clear message', /Cadence link/.test(await page.textContent('#bringErr')));

// the empty state
await reply({ type: 'inventory', inventory: { fileName: 'x', collections: [], variables: [] } });
await page.waitForTimeout(100);
assert('a file with no motion shows the empty state', !(await page.isHidden('#empty')) && (await page.isHidden('#result')));
assert('export is disabled with nothing to export', await page.isDisabled('#download'));

assert('no console/page errors', errors.length === 0);
if (errors.length) console.log(errors.join('\n'));
await browser.close();
