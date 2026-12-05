/* Headless unit test for the shared model (cadence-model.js) and the Figma
 * plugin's mapping (figma-plugin/src/mapping.js).
 *
 * No browser and no Figma: plans are executed against an in-memory variable
 * store that mirrors the main thread's executor (figma-plugin/src/code.js), so
 * the whole loop — write a system, read the file back, critique, apply a fix,
 * write it back — runs here. Spring ⇄ bounce numbers are the ones measured
 * against figma.motion.physicalSpringToNormalized in a real file. */
import { createRequire } from "node:module";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
const require = createRequire(import.meta.url);
const here = dirname(fileURLToPath(import.meta.url));
const M = require("../cadence-model.js");
const R = require("../system-read.js");
const F = require("../figma-plugin/src/mapping.js");
const assert = (n, c) => console.log(`${c ? "PASS" : "FAIL"}  ${n}`);
const near = (a, b, eps = 1e-3) => Math.abs(a - b) < eps;

// ---------- model ----------
{
  const s = M.defaultSystem();
  const st = M.serialize(s);
  const back = M.parseState(JSON.parse(JSON.stringify(st)));
  assert("model: serialize → parseState round-trips the default system", JSON.stringify(M.serialize(back)) === JSON.stringify(st));
  // a short share link only carries the diff
  const edited = M.defaultSystem(); edited.durations[1].ms = 220;
  const enc = M.encodeDiff(M.serialize(edited), M.defaultState());
  assert("model: share link encodes only the diff", enc.length < M.encodeDiff(M.serialize(edited), { am: -1, d: [], e: [], m: [], i: [], x: [] }).length / 3);
  const dec = M.parseState(M.decodeShared(M.extractShared("https://cadence.tor2dbear.com/#" + enc), M.defaultState()));
  assert("model: share link decodes back to the edited system", dec.durations[1].ms === 220 && dec.intents.length === 5);
  assert("model: parseState rejects junk", (() => { try { M.parseState({ foo: 1 }); return false; } catch (_) { return true; } })());
  assert("model: parseState strips markup from names", M.parseState({ d: [["<b>x</b>", 100]], e: [["e", 0, 0, 1, 1]], i: [["i", "", [["<b>x</b>", "e"]]]] }).durations[0].name === "bx/b");
  const file = M.parseCadenceFile(JSON.stringify(M.cadenceFile(edited, "Mine")));
  assert("model: .cadence.json round-trips with its name", file.name === "Mine" && file.system.durations[1].ms === 220);
  // the template set still parses (legacy intent rows) and feeds the comparative read
  assert("model: every template parses", Object.values(M.TEMPLATES).every(t => M.parseState(JSON.parse(JSON.stringify(t))).intents.length >= 4));
  assert("model: benchmark corpus excludes the starter", M.benchmarkCorpus().length === Object.keys(M.TEMPLATES).length - 1);
  // fixes are pure now — same behaviour the editor's Apply button had
  const lad = M.defaultSystem(); lad.durations[1].ms = 900;
  M.applyFix(lad, { op: "rebalanceLadder" });
  const ms = lad.durations.map(d => d.ms);
  assert("model: rebalanceLadder sorts and evens the ladder", ms.every((v, k) => !k || v > ms[k - 1]) && ms[0] === 150 && ms[4] === 900);
  const drop = M.defaultSystem();
  assert("model: dropEasing re-points every reference", M.applyFix(drop, { op: "dropEasing", ease: "emphasized", into: "decelerate" }) && !drop.intents.some(it => it.binds.some(b => b.ease === "emphasized")));
  assert("model: an unknown op changes nothing", M.applyFix(M.defaultSystem(), { op: "nope" }) === false);
}

// ---------- spring ⇄ Figma bounce ----------
{
  // measured in Figma: physicalSpringToNormalized({mass:1, stiffness, damping})
  const measured = [[170, 12, 0.5398], [300, 22, 0.3649], [160, 15, 0.4071], [200, 28, 0.0101], [100, 20, 0], [100, 30, 0], [400, 10, 0.75]];
  assert("spring: bounce matches Figma for every measured spring", measured.every(([k, c, b]) => near(M.springToBounce({ stiffness: k, damping: c }), b, 1e-4)));
  const back = M.bounceToSpring(0.5398, 170);
  assert("spring: bounce → spring inverts when stiffness is known", back.stiffness === 170 && near(back.damping, 12, 0.01));
}

// ---------- an in-memory Figma variable store + the executor's semantics ----------
let seq = 0;
function store() { return { collections: [], variables: [] }; }
const findCol = (s, id) => s.collections.find(c => c.id === id);
const findVar = (s, id) => s.variables.find(v => v.id === id);
function execute(s, ops) {
  const made = {};
  const col = key => key.startsWith("id:") ? findCol(s, key.slice(3)) : made[key];
  const vari = key => key.startsWith("id:") ? findVar(s, key.slice(3)) : made[key];
  for (const op of ops) {
    if (op.op === "collection") {
      const c = { id: "C" + (++seq), name: op.name, modes: op.modes.map(n => ({ modeId: "m" + (++seq), name: n })), cadence: op.role };
      c.defaultModeId = c.modes[0].modeId; s.collections.push(c); made[op.key] = c;
    } else if (op.op === "modes") {
      const c = col(op.collection); while (c.modes.length < op.modes.length) c.modes.push({ modeId: "m" + (++seq), name: op.modes[c.modes.length] });
    } else if (op.op === "var" && !op.key.startsWith("id:")) {
      const c = col(op.collection); if (!c) throw new Error("no collection " + op.collection);
      if (s.variables.some(v => v.collectionId === c.id && v.name === op.name)) throw new Error("duplicate variable " + op.name);
      const v = { id: "V" + (++seq), name: op.name, collectionId: c.id, resolvedType: op.type, valuesByMode: {}, description: "", cadence: "" };
      s.variables.push(v); made[op.key] = v;
    }
  }
  for (const op of ops) {
    if (op.op !== "var") continue;
    const v = vari(op.key), c = findCol(s, v.collectionId);
    op.values.forEach((val, k) => {
      if (!c.modes[k]) return;
      if (val && typeof val === "object" && "alias" in val) { const t = vari(val.alias); if (!t) throw new Error("dangling alias " + val.alias); val = { type: "VARIABLE_ALIAS", id: t.id }; }
      // Figma stores numbers as float32 — mimic the rounding so equality checks are honest
      v.valuesByMode[c.modes[k].modeId] = typeof val === "number" ? Math.fround(val) : val;
    });
    if (op.description && !v.description) v.description = op.description;
    if (op.cadence !== undefined) v.cadence = op.cadence;
  }
  for (const op of ops) if (op.op === "delete") s.variables = s.variables.filter(v => v.id !== op.id);
}
const sig = sys => JSON.stringify({
  d: sys.durations.map(d => [d.name, d.ms]).sort(),
  e: sys.easings.map(e => [e.name, e.type, e.bez || [e.spring.stiffness, e.spring.damping]]).sort(),
  i: sys.intents.map(it => [it.name, it.binds.map(b => [b.dur, b.ease, +b.stagger || 0, b.distance || "", b.effectsEase || ""])]).sort(),
  m: sys.modes.map(m => m.name),
});

// ---------- write a system into an empty file, read it back ----------
{
  const s = store();
  const sys = M.defaultSystem();
  sys.easings.push({ name: "springy", type: "spring", spring: { stiffness: 170, damping: 12 } });
  sys.intents[3].binds[0].ease = "springy";
  sys.modes.push({ name: "reduced" });
  sys.intents.forEach(it => it.binds.push({ ...it.binds[0], dur: "fast", stagger: 0 }));
  sys.intents[2].binds[0].distance = "panel";
  const plan = F.planWrite(sys, s, null);
  assert("write: an empty file gets both Cadence collections", plan.summary.collections === 2);
  execute(s, plan.ops);
  assert("write: primitives are TIMING/EASING (+ a used distance)", s.variables.filter(v => v.name.startsWith("duration/")).every(v => v.resolvedType === "TIMING") && s.variables.some(v => v.name === "distance/panel"));
  assert("write: unused distances aren't written", !s.variables.some(v => v.name === "distance/screen"));
  const intentsCol = s.collections.find(c => c.cadence === "intents");
  assert("write: intents collection carries the Cadence modes", intentsCol.modes.map(m => m.name).join() === "default,reduced");
  const enterDur = s.variables.find(v => v.name === "enter/duration");
  assert("write: intents alias the primitives in every mode", Object.values(enterDur.valuesByMode).every(v => v.type === "VARIABLE_ALIAS"));
  assert("write: CSS names ride along as code syntax", plan.ops.some(o => o.name === "enter/ease" && o.codeSyntax === "var(--motion-enter-ease)"));
  const read = F.fromFigma(s);
  assert("read: the written system reads back identically", sig(read.system) === sig(sys));
  assert("read: the spring survives the bounce round-trip exactly", JSON.stringify(read.system.easings.find(e => e.name === "springy").spring) === JSON.stringify({ stiffness: 170, damping: 12 }));
  const again = F.planWrite(read.system, s, read.binding);
  assert("write: re-writing an unchanged system is a no-op", again.ops.length === 0);
  const again2 = F.planWrite(sys, s, null);
  assert("write: re-importing the same system updates in place, no duplicates", again2.summary.create === 0 && again2.summary.remove === 0);

  // critique → apply → write back
  read.system.durations.find(d => d.name === "base").ms = 190;
  read.system.durations.find(d => d.name === "slower").ms = 900;
  const out = R.systemRead(read.system, { corpus: M.benchmarkCorpus() });
  const reb = out.find(f => f.apply && f.apply.op === "rebalanceLadder");
  assert("apply: the read offers a ladder fix on the read system", !!reb);
  M.applyFix(read.system, reb.apply);
  const fixPlan = F.planWrite(read.system, s, read.binding);
  assert("apply: a fix updates existing variables only", fixPlan.summary.create === 0 && fixPlan.summary.update > 0 && fixPlan.summary.remove === 0);
  execute(s, fixPlan.ops);
  assert("apply: the fixed ladder is what the file now holds", F.fromFigma(s).system.durations.map(d => d.name + d.ms).join() === read.system.durations.map(d => d.name + d.ms).join());

  // dropping an easing removes its variable (Cadence owns that collection)
  const sys2 = F.fromFigma(s).system;
  M.applyFix(sys2, { op: "dropEasing", ease: "decelerate", into: "standard" });
  const dropPlan = F.planWrite(sys2, s, F.fromFigma(s).binding);
  execute(s, dropPlan.ops);
  assert("apply: a dropped easing's variable is removed from Cadence's collection", !s.variables.some(v => v.name === "easing/decelerate") && dropPlan.summary.remove === 1);
}

// ---------- a hand-made file (not written by Cadence) ----------
{
  const s = store();
  const prim = { id: "P", name: "Tokens", modes: [{ modeId: "p0", name: "Value" }], defaultModeId: "p0", cadence: "" };
  const sem = { id: "S", name: "Semantic", modes: [{ modeId: "s0", name: "Light" }, { modeId: "s1", name: "Calm" }], defaultModeId: "s0", cadence: "" };
  const spacing = { id: "X", name: "Spacing", modes: [{ modeId: "x0", name: "Value" }], defaultModeId: "x0", cadence: "" };
  s.collections.push(prim, sem, spacing);
  const v = (id, name, col, type, vals) => s.variables.push({ id, name, collectionId: col.id, resolvedType: type, valuesByMode: vals, description: "", cadence: "" });
  const A = id => ({ type: "VARIABLE_ALIAS", id });
  const bez = (x1, y1, x2, y2) => ({ type: "CUSTOM_CUBIC_BEZIER", easingFunctionCubicBezier: { x1, y1, x2, y2 } });
  v("t1", "motion/duration/quick", prim, "TIMING", { p0: 0.1 });
  v("t2", "motion/duration/normal", prim, "TIMING", { p0: 0.25 });
  v("t3", "motion/duration/long", prim, "TIMING", { p0: 0.6 });
  v("e1", "motion/easing/out", prim, "EASING", { p0: { type: "EASE_OUT", easingFunctionCubicBezier: { x1: 0, y1: 0, x2: 0.58, y2: 1 } } });
  v("e2", "motion/easing/in", prim, "EASING", { p0: bez(0.42, 0, 1, 1) });
  v("e3", "motion/easing/bouncy", prim, "EASING", { p0: { type: "CUSTOM_SPRING", easingFunctionSpring: { bounce: 0.3 } } });
  v("e4", "motion/easing/hold", prim, "EASING", { p0: { type: "HOLD" } });
  v("s1", "enter/duration", sem, "TIMING", { s0: A("t2"), s1: A("t1") });
  v("s2", "enter/easing", sem, "EASING", { s0: A("e1"), s1: A("e1") });
  v("s3", "exit/duration", sem, "TIMING", { s0: A("t3"), s1: 0.08 });   // raw in the calm mode
  v("s4", "exit/easing", sem, "EASING", { s0: A("e2"), s1: A("e2") });
  v("s5", "list/stagger", sem, "TIMING", { s0: 0.04, s1: 0 });
  v("s6", "list/duration", sem, "TIMING", { s0: A("t2"), s1: A("t2") });
  v("x1", "space/4", spacing, "FLOAT", { x0: 16 });   // not motion — never read
  const read = F.fromFigma(s);
  const sys = read.system;
  assert("generic: primitives read from a type-word prefix", ["quick", "normal", "long"].every(n => sys.durations.some(d => d.name === n)));
  assert("generic: preset easings read as their curve", JSON.stringify(sys.easings.find(e => e.name === "out").bez) === "[0,0,0.58,1]");
  assert("generic: a Figma spring reads back as a spring", sys.easings.find(e => e.name === "bouncy").type === "spring");
  assert("generic: a HOLD easing is skipped with a note", !sys.easings.some(e => e.name === "hold") && read.report.warnings.some(w => /hold/.test(w)));
  assert("generic: intents group by name and take the semantic modes", sys.intents.map(i => i.name).join() === "enter,exit,list" && sys.modes.map(m => m.name).join() === "Light,Calm");
  const exit = sys.intents.find(i => i.name === "exit");
  assert("generic: a raw mode value becomes a duration the read can judge", exit.binds[1].dur === "80ms" && sys.durations.some(d => d.ms === 80));
  assert("generic: stagger reads in ms; an intent without an easing gets the first curve", sys.intents.find(i => i.name === "list").binds[0].stagger === 40 && !!sys.intents.find(i => i.name === "list").binds[0].ease);
  assert("generic: spacing FLOATs never leak in", !sys.distances.length);
  const out = R.systemRead(sys, { corpus: M.benchmarkCorpus() });
  assert("generic: the system read runs over a hand-made file", out.length > 0 && typeof R.scoreSystem(null, { findings: out }).grade === "string");

  // a fix written back into the person's OWN variables, never a parallel copy
  const slow = out.find(f => f.apply && f.apply.op === "setDur");
  const sys2 = JSON.parse(JSON.stringify(sys));
  if (slow) M.applyFix(sys2, slow.apply); else M.applyFix(sys2, { op: "setDur", intent: "exit", intentIndex: 1, dur: "normal" });
  const plan = F.planWrite(sys2, s, read.binding);
  assert("generic: a fix makes no new collections and deletes nothing of theirs", plan.summary.collections === 0 && plan.summary.remove === 0);
  assert("generic: invented primitives (80ms) aren't written back", !plan.ops.some(o => o.name && /80ms/.test(o.name)));
  execute(s, plan.ops);
  const after = F.fromFigma(s);
  assert("generic: the fix lands on their exit/duration alias", findVar(s, "s3").valuesByMode.s0.type === "VARIABLE_ALIAS" && after.system.intents.find(i => i.name === "exit").binds[0].dur !== "long");
  assert("generic: the raw calm-mode value stays raw", typeof findVar(s, "s3").valuesByMode.s1 === "number");
  assert("generic: their variable names are untouched", s.variables.map(x => x.name).join() === "motion/duration/quick,motion/duration/normal,motion/duration/long,motion/easing/out,motion/easing/in,motion/easing/bouncy,motion/easing/hold,enter/duration,enter/easing,exit/duration,exit/easing,list/stagger,list/duration,space/4");

  // bringing a system into a file that already has the person's own variables
  const imp = F.planWrite(M.defaultSystem(), s, null);
  assert("import: a brought-in system goes to Cadence's collections, not theirs", imp.summary.collections === 2 && !imp.ops.some(o => o.op === "delete") && imp.ops.filter(o => o.op === "var").every(o => o.collection.startsWith("new:")));
}

// ---------- a file Cadence wrote in real Figma (inventory captured from the plugin's executor) ----------
{
  const inv = JSON.parse(readFileSync(join(here, "fixtures/figma-inventory-written.json"), "utf8"));
  const r = F.fromFigma(inv);
  assert("real file: reads 5 durations, 5 easings, 5 intents over 2 modes", r.report.counts.durations === 5 && r.report.counts.easings === 5 && r.report.counts.intents === 5 && r.report.counts.modes === 2);
  assert("real file: float32 timings round back to whole ms", r.system.durations.map(d => d.ms).join() === "150,200,300,500,800");
  assert("real file: a raw 0 distance in the reduced mode reads as no travel", r.system.intents.find(i => i.name === "move").binds[1].distance === undefined);
  assert("real file: re-writing what was read is a no-op", F.planWrite(r.system, inv, r.binding).ops.length === 0);
  assert("real file: re-importing finds Cadence's collections by name", F.planWrite(M.defaultSystem(), inv, null).summary.collections === 0);
}

// ---------- a file with no motion at all ----------
{
  const r = F.fromFigma({ collections: [], variables: [] });
  assert("empty: an empty file reads as empty, not as an error", r.report.empty === true && r.system.intents.length === 0);
}

// ---------- the committed plugin build matches its sources ----------
{
  let ok = true;
  try { execFileSync(process.execPath, [join(here, "../figma-plugin/build.mjs"), "--check"], { stdio: "pipe" }); } catch (_) { ok = false; }
  assert("build: figma-plugin/dist is up to date with its sources", ok);
}
