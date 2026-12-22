/* SEO + analytics wiring (static checks, no browser):
 *  - the pages carry canonical + Open Graph + Twitter + (index) JSON-LD, with
 *    an absolute og:image so crawlers and social unfurls resolve it;
 *  - robots.txt / sitemap.xml exist and point at the live host;
 *  - the Cloudflare beacon is injected at BUILD time (dist only), never in the
 *    source — otherwise its external load would trip the offline smoke tests;
 *  - build.sh copies the new .txt/.xml assets. */
import { readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
const root = new URL('../', import.meta.url);
const read = p => readFileSync(fileURLToPath(new URL(p, root)), 'utf8');
const assert = (n, c) => console.log(`${c ? 'PASS' : 'FAIL'}  ${n}`);

const index = read('index.html');
const demo = read('demo.html');
const guide = read('guide.html');
const build = read('build.sh');
const robots = read('robots.txt');
const sitemap = read('sitemap.xml');

const HOST = 'https://cadence.tor2dbear.com';

// --- discoverability meta on both pages ---
// Cloudflare Pages serves clean (extensionless) URLs and 308-redirects the
// .html forms, so the indexed/canonical URLs must be the clean ones.
for (const [name, html, url] of [['index', index, HOST + '/'], ['demo', demo, HOST + '/demo']]) {
  assert(`${name}: canonical points at the live URL`, html.includes(`rel="canonical" href="${url}"`));
  assert(`${name}: has an og:title + og:description`, /property="og:title"/.test(html) && /property="og:description"/.test(html));
  assert(`${name}: og:image is an absolute URL`, new RegExp(`property="og:image" content="${HOST}/og\\.png"`).test(html));
  assert(`${name}: has a summary_large_image twitter card`, /name="twitter:card" content="summary_large_image"/.test(html));
  assert(`${name}: declares a theme-color`, /name="theme-color"/.test(html));
}
assert('index carries the Search Console verification meta', /name="google-site-verification" content="\w/.test(index));
assert('index carries JSON-LD structured data', /application\/ld\+json/.test(index) && /"@type":"WebApplication"/.test(index));
assert('index carries FAQPage structured data', /"@type":"FAQPage"/.test(index));

// --- on-page relevance: keyword-led title, one h1, crawlable prose + FAQ ---
assert('title leads with the descriptive category', /motion design tokens/i.test(index.match(/<title>([^<]*)<\/title>/)[1]));
assert('exactly one <h1> in the document (tool wordmark demoted)', (index.match(/<h1[ >]/g) || []).length === 1);
assert('has a crawlable prose/FAQ section', /class="lprose\b/.test(index) && /<dl class="lfaq"/.test(index));
// the JSON-LD FAQPage must MIRROR the visible <dl> exactly — same questions, same
// answers, same order (Google requires structured data to match on-page content).
// A per-entry check, not just "Q1 exists", so a drifted answer can't slip through.
{
  const norm = s => s.replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim();
  const faqLd = JSON.parse(index.match(/\{"@context":"https:\/\/schema\.org","@type":"FAQPage"[\s\S]*?\]\}/)[0]);
  const ld = faqLd.mainEntity.map(e => ({ q: norm(e.name), a: norm(e.acceptedAnswer.text) }));
  const dlBody = index.match(/<dl class="lfaq">([\s\S]*?)<\/dl>/)[1];
  const vis = [...dlBody.matchAll(/<dt>([\s\S]*?)<\/dt>\s*<dd>([\s\S]*?)<\/dd>/g)].map(m => ({ q: norm(m[1]), a: norm(m[2]) }));
  assert('JSON-LD FAQ and the visible FAQ have the same number of entries', ld.length === vis.length && ld.length >= 4);
  assert('JSON-LD FAQ mirrors the visible FAQ entry-for-entry (question + answer, in order)',
    ld.every((e, i) => vis[i] && vis[i].q === e.q && vis[i].a === e.a));
  // the differentiator — the opinion layer — must be surfaced on the FAQ, not only the guide
  const opinion = vis.find(e => /review|critique|opinion/i.test(e.q));
  assert('the FAQ surfaces the opinion layer (the differentiator)',
    !!opinion && /system read|scorecard|rationale|score/i.test(opinion.a));
}

// --- crawl files ---
assert('robots.txt points at the sitemap', robots.includes(`Sitemap: ${HOST}/sitemap.xml`));
assert('sitemap lists the landing + guide', sitemap.includes(`${HOST}/</loc>`) && sitemap.includes(`${HOST}/guide</loc>`));
assert('sitemap omits the noindexed demo', !sitemap.includes('demo.html'));
assert('sitemap lists the changelog', sitemap.includes(`${HOST}/changelog</loc>`));

// the sitemap's <lastmod> is stamped at build time from each page's last commit
// date (a frozen date gives crawlers no reason to re-crawl) — gen-sitemap.mjs does
// it, and the committed template must not be shipped as-is
{
  const gitDate = f => { try { return execFileSync('git', ['log', '-1', '--format=%cs', '--', f], { cwd: fileURLToPath(root), encoding: 'utf8' }).trim(); } catch { return ''; } };
  const out = execFileSync('node', [fileURLToPath(new URL('scripts/gen-sitemap.mjs', root))], { encoding: 'utf8' });
  const lastmods = [...out.matchAll(/<lastmod>([^<]*)<\/lastmod>/g)].map(m => m[1]);
  assert('stamped sitemap gives every url a valid lastmod date',
    lastmods.length >= 3 && lastmods.every(d => /^\d{4}-\d{2}-\d{2}$/.test(d)));
  assert('stamped sitemap keeps the three indexable pages and still omits the demo',
    out.includes(`${HOST}/</loc>`) && out.includes(`${HOST}/guide</loc>`) && out.includes(`${HOST}/changelog</loc>`) && !out.includes('demo'));
  const homeDate = (out.match(new RegExp(`${HOST}/</loc>\\s*<lastmod>([^<]*)</lastmod>`)) || [])[1];
  // the home page tracks the MAX commit date across all its inputs (not just its
  // HTML), so an app-only change (cadence.js / styles.css / …) still bumps it
  const homeSources = ['index.html', 'cadence.js', 'system-read.js', 'styles.css', 'package.json'];
  const expectMax = homeSources.map(gitDate).filter(Boolean).sort().at(-1);
  assert('the home lastmod is the newest commit across the page\'s inputs, not just index.html',
    !!homeDate && (expectMax ? homeDate === expectMax : /^\d{4}-\d{2}-\d{2}$/.test(homeDate)));
  assert('the home lastmod is at least as recent as any single input',
    !!homeDate && homeSources.every(f => { const d = gitDate(f); return !d || d <= homeDate; }));
}

// --- the changelog is self-hosted (on-domain), generated from CHANGELOG.md ---
assert('the version badge links to the on-site changelog, not GitHub',
  /id="proto"[^>]*href="changelog\.html"|href="changelog\.html"[^>]*id="proto"/.test(index));
assert('the colophon changelog link is on-site', /<a href="changelog\.html">Changelog<\/a>/.test(index));
assert('build.sh generates the changelog from CHANGELOG.md', /gen-changelog\.mjs > dist\/changelog\.html/.test(build));
{
  const clHtml = execFileSync('node', [fileURLToPath(new URL('../scripts/gen-changelog.mjs', import.meta.url))], { encoding: 'utf8' });
  assert('changelog generator emits a titled, canonical page',
    /<title>Changelog — Cadence<\/title>/.test(clHtml) && new RegExp(`canonical" href="${HOST}/changelog"`).test(clHtml));
  assert('changelog generator renders the latest version entry',
    /<h2 class="cl-ver"[^>]*><span class="cl-num">(<a [^>]*>)?0\.6\.0(<\/a>)?<\/span>/.test(clHtml));
  assert('changelog keeps an Unreleased section, cleanly rendered (no brackets)',
    /<span class="cl-num">(<a [^>]*>)?Unreleased(<\/a>)?<\/span>/.test(clHtml));
  assert('changelog omits raw reference-link definitions',
    !/releases\/tag\/v0\.6\.0<\/(p|li)>/.test(clHtml) && !/\[Unreleased\]:/.test(clHtml.replace(/<[^>]+>/g, '')));
  // the version numbers link to their release pages, and Unreleased to the compare view
  assert('changelog links version numbers to their release pages',
    /<span class="cl-num"><a href="[^"]*releases\/tag\/v0\.6\.0"[^>]*>0\.6\.0<\/a><\/span>/.test(clHtml));
  // compare from the current release (package.json's version), so a release doesn't break the test
  const released = JSON.parse(read('package.json')).version.replace(/\./g, '\\.');
  assert('changelog links Unreleased to the compare view',
    new RegExp(`<span class="cl-num"><a href="[^"]*compare/v${released}\\.\\.\\.HEAD"[^>]*>Unreleased</a></span>`).test(clHtml));
  // the version links must be themed, not left at the browser-default blue (unreadable on dark)
  assert('changelog version links carry a themed colour rule',
    /\.cl-num a\s*\{[^}]*color:/.test(clHtml));
  assert('changelog generator carries BreadcrumbList', /"@type":"BreadcrumbList"/.test(clHtml));
  assert('changelog generator leaves no raw markdown bold', !/\*\*/.test(clHtml.replace(/<[^>]+>/g, '')));
  assert('changelog carries the wordmark curve + a staggered entrance',
    /clbrand__curve/.test(clHtml) && /@keyframes clrise/.test(clHtml));
}

// --- the guide is a real, indexable second page ---
assert('guide has its own canonical', guide.includes(`rel="canonical" href="${HOST}/guide"`));
assert('guide has exactly one h1', (guide.match(/<h1[ >]/g) || []).length === 1);
assert('guide carries TechArticle structured data', /"@type":"TechArticle"/.test(guide));
assert('guide carries the wordmark curve + a staggered entrance',
  /gbrand__curve/.test(guide) && /@keyframes grise/.test(guide));
assert('guide carries BreadcrumbList structured data', /"@type":"BreadcrumbList"/.test(guide));
assert('guide links back to the tool/home', /href="index\.html#tool"/.test(guide) && /href="index\.html"/.test(guide));

// --- internal linking + demo kept out of the index ---
assert('landing links to the guide', /href="guide\.html"/.test(index));
assert('colophon credits the author with a link to their site', /built by <a href="https:\/\/tor-bjorn\.com"/.test(index));
assert('demo is noindexed (thin, tool-dependent surface)', /name="robots" content="noindex/.test(demo));
assert('build.sh cache-busts + beacons the guide too', /dist\/guide\.html/.test(build));

// --- analytics is a deploy concern, not in the tested source ---
assert('beacon is NOT in the source pages', !/cloudflareinsights/.test(index) && !/cloudflareinsights/.test(demo));
assert('build.sh injects the beacon into dist', /cloudflareinsights/.test(build) && /dist\/index\.html dist\/demo\.html/.test(build));
assert('build.sh copies .txt and .xml assets', /\*\.txt \*\.xml/.test(build));
