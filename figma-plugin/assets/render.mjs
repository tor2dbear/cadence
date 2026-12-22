/* Render the Figma Community listing assets (dev-only; needs Playwright, which
 * the repo already has for its smoke tests):
 *   node figma-plugin/assets/render.mjs
 * → icon-128.png (plugin icon) and cover-1920x1080.png (listing cover). The cover
 * embeds a live render of the plugin UI reading a real Cadence-written file. */
import { chromium } from "playwright";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, "../..");
// fonts as data URLs: a page made with setContent (about:blank) may not load file:// fonts,
// and a silent fallback to Times/Arial is how the cover once shipped in the wrong type
const font = f => "data:font/woff2;base64," + readFileSync(join(root, "fonts", f)).toString("base64");
const mark = readFileSync(join(root, "favicon.svg"), "utf8").replace(/<!--.*?-->/gs, "");
const inv = JSON.parse(readFileSync(join(root, "tests/fixtures/figma-inventory-written.json"), "utf8"));
inv.variables.find(v => v.name === "emphasized/duration").valuesByMode["2:1"] = { type: "VARIABLE_ALIAS", id: "VariableID:2:8" };

const browser = await chromium.launch();
// 1. the plugin UI, as it looks on a real file
const ui = await browser.newPage({ viewport: { width: 380, height: 640 }, deviceScaleFactor: 2 });
await ui.addInitScript(() => Object.defineProperty(window, "parent", { value: { postMessage: () => {} } }));
await ui.goto("file://" + join(root, "figma-plugin/dist/ui.html"));
await ui.evaluate(m => window.postMessage({ pluginMessage: m }, "*"), { type: "inventory", inventory: inv });
await ui.waitForTimeout(200);
const shot = (await ui.screenshot({ clip: { x: 0, y: 0, width: 380, height: 600 } })).toString("base64");

// 2. icon
const icon = await browser.newPage({ viewport: { width: 128, height: 128 } });
await icon.setContent(`<style>html,body{margin:0;background:transparent}svg{width:128px;height:128px;display:block}</style>${mark}`);
await icon.screenshot({ path: join(here, "icon-128.png"), omitBackground: true });

// 3. cover
const cover = await browser.newPage({ viewport: { width: 1920, height: 1080 } });
await cover.setContent(`<!DOCTYPE html><style>
@font-face{font-family:Fraunces;src:url(${font("fraunces-var.woff2")});font-weight:400 600}
@font-face{font-family:Switzer;src:url(${font("switzer-500.woff2")});font-weight:500}
@font-face{font-family:Switzer;src:url(${font("switzer-400.woff2")});font-weight:400}
html,body{margin:0;width:1920px;height:1080px;background:#191712;color:#ece5d6;font-family:Switzer,sans-serif;overflow:hidden}
.wrap{display:grid;grid-template-columns:1fr 560px;gap:120px;align-items:center;height:100%;padding:0 150px;box-sizing:border-box}
.mark svg{width:96px;height:96px}
h1{font-family:Fraunces,serif;font-weight:600;font-variation-settings:"opsz" 18;font-size:120px;line-height:1;margin:44px 0 40px;letter-spacing:-.01em;display:inline-flex;flex-direction:column;gap:10px}
h1 svg{width:100%;height:20px;overflow:visible}h1 path{fill:none;stroke:#8ea2e8;stroke-width:5;stroke-linecap:round;vector-effect:non-scaling-stroke}
p{font-size:38px;line-height:1.35;color:#a79d8a;margin:0;max-width:880px}
p b{color:#ece5d6;font-weight:500}
.ui{border-radius:22px;overflow:hidden;box-shadow:0 40px 120px rgba(0,0,0,.55);border:1px solid #39332a;background:#fff}
.ui img{width:560px;display:block}
</style><div class="wrap"><div><div class="mark">${mark}</div><h1>cadence<svg viewBox="0 0 96 8" preserveAspectRatio="none"><path d="M1,6.5 C34,6.5 46,2 95,1.5"/></svg></h1>
<p><b>A system read for your motion variables.</b> Grade the durations and easings in a Figma file, fix what's off in one click, and keep them in step with code.</p></div>
<div class="ui"><img src="data:image/png;base64,${shot}"></div></div>`);
await cover.evaluate(() => document.fonts.ready);
const missing = await cover.evaluate(() => ["600 120px Fraunces", "400 38px Switzer", "500 38px Switzer"].filter(f => !document.fonts.check(f)));
if (missing.length) throw new Error("cover fonts did not load: " + missing.join(", "));
await cover.screenshot({ path: join(here, "cover-1920x1080.png") });
await browser.close();
console.log("rendered icon-128.png, cover-1920x1080.png");
