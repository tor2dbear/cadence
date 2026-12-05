/* Build the Figma plugin into dist/ — no dependencies, just inlining.
 *
 * Figma loads the UI as one HTML string (no external files, and the plugin
 * declares no network access), so the shared modules are inlined into it:
 * cadence-model.js + system-read.js (from the site, unchanged), then the
 * plugin's own mapping.js + ui.js. The main thread is a single file already.
 *
 *   node figma-plugin/build.mjs          → write dist/
 *   node figma-plugin/build.mjs --check  → exit 1 if dist/ is out of date (CI)
 */
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, "..");
const read = p => readFileSync(p, "utf8");
const inline = (label, src) => `<script>/* ${label} */\n${src.replace(/<\/script/gi, "<\\/script")}\n</script>`;

const version = JSON.parse(read(join(root, "package.json"))).version;
const scripts = [
  inline("cadence-model.js", read(join(root, "cadence-model.js"))),
  inline("system-read.js", read(join(root, "system-read.js"))),
  inline("mapping.js", read(join(here, "src/mapping.js"))),
  inline("ui.js", read(join(here, "src/ui.js"))),
].join("\n");
const ui = read(join(here, "src/ui.html")).replace("<!--SCRIPTS-->", scripts).replace("<!--VERSION-->", version);
const code = `// Built by figma-plugin/build.mjs from src/code.js — edit the source, not this file.\n` + read(join(here, "src/code.js"));

const out = { "dist/ui.html": ui, "dist/code.js": code };
if (process.argv.includes("--check")) {
  let stale = [];
  for (const [f, s] of Object.entries(out)) { let cur = ""; try { cur = read(join(here, f)); } catch (_) {} if (cur !== s) stale.push(f); }
  if (stale.length) { console.error(`figma-plugin: ${stale.join(", ")} out of date — run: node figma-plugin/build.mjs`); process.exit(1); }
  console.log("figma-plugin: dist/ is up to date");
} else {
  mkdirSync(join(here, "dist"), { recursive: true });
  for (const [f, s] of Object.entries(out)) writeFileSync(join(here, f), s);
  console.log(`figma-plugin: built dist/ (v${version})`);
}
