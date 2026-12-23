/* The Figma plugin is linked from the site (static checks, no browser):
 * the landing's nav, hero and colophon and the guide's Figma section all point at
 * its Community page, open in a new tab, and the Figma mark is an inline symbol
 * (no external request, in keeping with the one-static-page thesis). */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
const root = new URL('../', import.meta.url);
const read = p => readFileSync(fileURLToPath(new URL(p, root)), 'utf8');
const assert = (n, c) => console.log(`${c ? 'PASS' : 'FAIL'}  ${n}`);

const URL_ = 'https://www.figma.com/community/plugin/1717214744989462806/cadence-motion-system-read';
const manifest = JSON.parse(read('figma-plugin/manifest.json'));
const index = read('index.html');
const guide = read('guide.html');
const links = html => [...html.matchAll(/<a\b[^>]*href="([^"]+)"[^>]*>/g)].filter(m => m[1] === URL_).map(m => m[0]);

assert('the Community link names the plugin id in manifest.json', URL_.includes(`/plugin/${manifest.id}/`));
const nav = index.slice(index.indexOf('<nav class="lnav">'), index.indexOf('</nav>'));
const ctas = index.slice(index.indexOf('<div class="lcta'), index.indexOf('</div>', index.indexOf('<div class="lcta')));
const note = index.slice(index.indexOf('<p class="lcta-note'), index.indexOf('</p>', index.indexOf('<p class="lcta-note')));
const colophon = index.slice(index.indexOf('<footer class="lcolophon'), index.indexOf('</footer>'));
assert('landing nav links the Figma plugin', links(nav).length === 1);
assert('landing hero mentions the plugin in a quiet line under the CTAs', links(note).length === 1 && /Also in Figma/.test(note));
assert('the hero keeps two CTAs (the plugin is not a third button)', (ctas.match(/class="lbtn/g) || []).length === 2 && links(ctas).length === 0);
assert('landing colophon links the Figma plugin', links(colophon).length === 1);
assert('guide links Cadence for Figma', links(guide).length === 1);
assert('every Figma link opens in a new tab with rel=noopener',
  [...links(index), ...links(guide)].every(a => /target="_blank"/.test(a) && /rel="noopener"/.test(a)));
assert('the Figma mark is an inline symbol, not a fetched image',
  /<symbol id="ic-figma"/.test(index) && /<use href="#ic-figma"\/>/.test(note) && !/figma\.com[^"]*\.(svg|png)/.test(index));
