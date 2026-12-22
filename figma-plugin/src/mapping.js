/* Cadence ↔ Figma variables — the plugin's mapping, as a pure module.
 *
 * Two directions, both plain data in → plain data out (no `figma` global), so
 * they run in the plugin UI and in a headless unit test alike:
 *
 *   fromFigma(inventory)            → { system, binding, report }
 *     Reads a file's motion variables into a Cadence system the system read can
 *     critique. Works on variables Cadence wrote AND on hand-made ones: raw
 *     TIMING / EASING / FLOAT values become primitives, aliased variables become
 *     intents (grouped by name: `enter/duration` + `enter/ease` → intent "enter").
 *     `binding` remembers which Figma variable each token came from, so a fix
 *     can be written back into the person's own variables.
 *
 *   planWrite(system, inventory, binding?) → { ops, summary }
 *     The minimal set of variable operations that makes the file match `system`:
 *     update the variables a token came from (binding), create what's new — in
 *     Cadence's own "Motion · primitives" / "Motion · intents" collections when
 *     there's nowhere better — and delete only stale variables inside
 *     collections Cadence owns. Never deletes a variable the person made.
 *
 * The main thread (code.js) only gathers the inventory and executes ops.
 *
 * inventory = {
 *   collections: [{ id, name, modes:[{modeId,name}], defaultModeId, cadence:"" | "primitives" | "intents" }],
 *   variables:   [{ id, name, collectionId, resolvedType:"TIMING"|"EASING"|"FLOAT",
 *                   valuesByMode:{ [modeId]: value | {type:"VARIABLE_ALIAS", id} },
 *                   description, cadence:"" | JSON string }],
 * }
 */
(function (root, factory) {
  if (typeof module === "object" && module.exports) module.exports = factory(require("../../cadence-model.js"));
  else (root || globalThis).CadenceFigma = factory((root || globalThis).CadenceModel);
})(typeof globalThis !== "undefined" ? globalThis : this, function (M) {
  "use strict";

  const PRIM_NAME = "Motion · primitives";
  const INTENT_NAME = "Motion · intents";
  const PRIM_MODE = "value";

  const isAlias = v => !!(v && typeof v === "object" && v.type === "VARIABLE_ALIAS");
  const msOf = sec => Math.round((+sec || 0) * 1000);
  const round3 = x => Math.round(x * 1000) / 1000;
  const parseJSON = s => { try { return s ? JSON.parse(s) : null; } catch (_) { return null; } };

  // ---------- Figma easing value ⇄ Cadence easing ----------
  function easingFromFigma(v, meta) {
    if (!v || typeof v !== "object") return null;
    if (v.easingFunctionSpring || v.type === "CUSTOM_SPRING" || /^(GENTLE|QUICK|BOUNCY|SLOW)$/.test(v.type || "")) {
      const bounce = v.easingFunctionSpring ? +v.easingFunctionSpring.bounce : 0;
      // Figma keeps only the bounce. If Cadence wrote this variable it stored the
      // physical spring too — trust it when it still produces the same bounce
      // (i.e. nobody re-tuned the curve in Figma since).
      const known = meta && meta.spring;
      if (known && Math.abs(M.springToBounce(known) - bounce) < 0.01) return { type: "spring", spring: { stiffness: +known.stiffness, damping: +known.damping } };
      return { type: "spring", spring: M.bounceToSpring(bounce, known && known.stiffness) };
    }
    if (v.type === "LINEAR") return { type: "cubic", bez: [0, 0, 1, 1] };
    const b = v.easingFunctionCubicBezier;
    if (b) return { type: "cubic", bez: [round3(+b.x1), round3(+b.y1), round3(+b.x2), round3(+b.y2)] };
    return null;   // HOLD and anything unknown: not a curve the read can judge
  }
  function easingToFigma(e) {
    if (e.type === "spring") return { type: "CUSTOM_SPRING", easingFunctionSpring: { bounce: M.springToBounce(e.spring) } };
    const [x1, y1, x2, y2] = e.bez;
    return { type: "CUSTOM_CUBIC_BEZIER", easingFunctionCubicBezier: { x1, y1, x2, y2 } };
  }
  function sameEasing(a, b) {
    if (!a || !b || a.type !== b.type) return false;
    if (a.type === "CUSTOM_SPRING") return Math.abs(a.easingFunctionSpring.bounce - b.easingFunctionSpring.bounce) < 1e-3;
    const p = a.easingFunctionCubicBezier, q = b.easingFunctionCubicBezier;
    return !!(p && q) && ["x1", "y1", "x2", "y2"].every(k => Math.abs(p[k] - q[k]) < 1e-3);
  }

  // ---------- names ----------
  // the field a variable plays inside an intent, from its last name segment
  const FIELD = [
    [/^(duration|timing|time|dur)$/, "duration"],
    [/^(effects[-_ ]?ease|effects[-_ ]?easing|effects)$/, "effects"],
    [/^(ease|easing|curve|timing[-_ ]?function)$/, "ease"],
    [/^(stagger|delay|offset)$/, "stagger"],
    [/^(distance|travel)$/, "distance"],
  ];
  function splitIntentName(name) {
    const parts = String(name).split("/").map(s => s.trim()).filter(Boolean);
    const last = (parts[parts.length - 1] || "").toLowerCase();
    for (const [re, field] of FIELD) if (re.test(last) && parts.length > 1) return { key: parts.slice(0, -1).join("/"), field };
    // flat names: "enter-duration", "motion.enter.ease"
    const m = last.match(/^(.*?)[-_. ](duration|timing|time|ease|easing|curve|stagger|delay|distance|effects[-_]ease)$/);
    if (m) { for (const [re, field] of FIELD) if (re.test(m[2])) return { key: parts.slice(0, -1).concat(m[1]).join("/"), field }; }
    return { key: parts.join("/"), field: null };
  }
  // a primitive's token name: drop a leading type word ("duration/", "easing/",
  // "motion/duration/") and slug the rest so it's CSS-safe like editor names
  const TYPE_WORDS = /^(motion|duration|durations|timing|time|easing|easings|ease|curve|curves|distance|distances|travel)$/i;
  function tokenName(name) {
    const parts = String(name).split("/").map(s => s.trim()).filter(Boolean);
    while (parts.length > 1 && TYPE_WORDS.test(parts[0])) parts.shift();
    return M.slug(parts.join("-")) || "token";
  }
  const intentToken = key => M.slug(String(key).split("/").filter(p => !/^(motion|intent|intents|semantic)$/i.test(p)).join("-")) || "intent";

  // ---------- read: Figma → Cadence ----------
  function fromFigma(inv) {
    const report = { warnings: [], collections: [], counts: {} };
    const cols = new Map((inv.collections || []).map(c => [c.id, c]));
    const vars = (inv.variables || []).filter(v => cols.has(v.collectionId));
    const byId = new Map(vars.map(v => [v.id, v]));
    const defaultVal = v => { const c = cols.get(v.collectionId); return v.valuesByMode[c.defaultModeId || c.modes[0].modeId]; };
    // follow an alias chain to a raw-valued variable (cycle-safe)
    const resolve = (val, depth = 0) => {
      if (!isAlias(val)) return { v: null, raw: val };
      let v = byId.get(val.id);
      while (v && depth++ < 16) {
        const dv = defaultVal(v);
        if (!isAlias(dv)) return { v, raw: dv };
        v = byId.get(dv.id);
      }
      return { v: null, raw: undefined };   // alias into a library/remote variable, or a cycle
    };

    // primitives = variables whose default value is raw (not an alias), minus
    // raw values that are an intent's own field (e.g. `enter/stagger` = 0.05s)
    const binding = { durations: {}, easings: {}, distances: {}, intents: [], collections: {} };
    const durations = [], easings = [], distances = [];
    const primOf = new Map();   // variable id → {kind, name}
    const take = (arr, kind, base) => M.uniqueName(base, arr);
    // primitives Cadence had to invent (an intent holding a raw value, not an
    // alias) — written back only if something comes to alias them
    binding.synth = { dur: {}, ease: {}, dist: {} };
    for (const v of vars) {
      const dv = defaultVal(v);
      if (isAlias(dv)) continue;
      const sp = splitIntentName(v.name);
      if (sp.field === "stagger" || (v.resolvedType === "FLOAT" && sp.field !== "distance" && !/distance|travel/i.test(v.name))) continue;
      if (v.resolvedType === "TIMING") {
        // a raw duration named like an intent field ("enter/duration" = 0.2s) is
        // still an intent — give it a primitive of its own so the read sees it
        const name = take(durations, "dur", tokenName(sp.field === "duration" ? sp.key : v.name));
        durations.push({ name, ms: msOf(dv) }); primOf.set(v.id, { kind: "dur", name });
        if (sp.field !== "duration") binding.durations[name] = v.id; else binding.synth.dur[name] = true;
      } else if (v.resolvedType === "EASING") {
        const e = easingFromFigma(dv, parseJSON(v.cadence));
        if (!e) { report.warnings.push(`Skipped “${v.name}” — that easing type isn't a curve Cadence can read.`); continue; }
        const name = take(easings, "ease", tokenName((sp.field === "ease" || sp.field === "effects") ? sp.key : v.name));
        easings.push(Object.assign({ name }, e)); primOf.set(v.id, { kind: "ease", name });
        if (sp.field !== "ease" && sp.field !== "effects") binding.easings[name] = v.id; else binding.synth.ease[name] = true;
      } else if (v.resolvedType === "FLOAT") {
        const name = take(distances, "dist", tokenName(sp.field === "distance" ? sp.key : v.name));
        distances.push({ name, px: Math.max(0, Math.min(1000, +dv || 0)) }); primOf.set(v.id, { kind: "dist", name });
        if (sp.field !== "distance") binding.distances[name] = v.id; else binding.synth.dist[name] = true;
      }
    }

    // intents = variables grouped by name prefix that play a field (or alias a primitive)
    const groups = new Map();   // collectionId|key → {collectionId, key, fields:{field: var}}
    for (const v of vars) {
      const sp = splitIntentName(v.name);
      const dv = defaultVal(v);
      if (!sp.field && !isAlias(dv)) continue;
      const field = sp.field || (v.resolvedType === "TIMING" ? "duration" : v.resolvedType === "EASING" ? "ease" : "distance");
      if (!sp.field && v.resolvedType === "FLOAT") { const r = resolve(dv); if (!r.v || !primOf.has(r.v.id) || primOf.get(r.v.id).kind !== "dist") continue; }
      const gk = v.collectionId + "|" + sp.key;
      if (!groups.has(gk)) groups.set(gk, { collectionId: v.collectionId, key: sp.key, fields: {} });
      groups.get(gk).fields[field] = v;
    }
    // the collection with the most intents decides the mode axis
    const perCol = {};
    for (const g of groups.values()) if (g.fields.duration) perCol[g.collectionId] = (perCol[g.collectionId] || 0) + 1;
    const mainColId = Object.keys(perCol).sort((a, b) => perCol[b] - perCol[a])[0];
    const mainCol = mainColId ? cols.get(mainColId) : null;
    const modes = mainCol ? mainCol.modes.map(m => ({ name: M.safeName(m.name) || "default" })) : [{ name: "default" }];
    if (Object.keys(perCol).length > 1) report.warnings.push(`Intents live in ${Object.keys(perCol).length} collections — modes are read from “${mainCol.name}”; the others contribute their default mode.`);

    // a value in one mode → the primitive name it means (adding one if it's a raw value)
    const prim = (val, kind) => {
      const r = isAlias(val) ? resolve(val) : { v: null, raw: val };
      if (r.v && primOf.has(r.v.id) && primOf.get(r.v.id).kind === kind) return primOf.get(r.v.id).name;
      if (r.raw === undefined || r.raw === null) return null;
      if (kind === "dur") {
        const ms = msOf(r.raw); const hit = durations.find(d => d.ms === ms);
        if (hit) return hit.name;
        const name = M.uniqueName(ms + "ms", durations); durations.push({ name, ms }); binding.synth.dur[name] = true; return name;
      }
      if (kind === "ease") {
        const e = easingFromFigma(r.raw, null); if (!e) return null;
        const hit = easings.find(x => JSON.stringify(x.bez || x.spring) === JSON.stringify(e.bez || e.spring));
        if (hit) return hit.name;
        const name = M.uniqueName("curve", easings); easings.push(Object.assign({ name }, e)); binding.synth.ease[name] = true; return name;
      }
      if (kind === "dist") {
        const px = +r.raw || 0; if (!px && !r.v) return null;   // a raw 0 is "no travel in this mode"
        const hit = distances.find(d => d.px === px);
        if (hit) return hit.name;
        const name = M.uniqueName(px + "px", distances); distances.push({ name, px }); binding.synth.dist[name] = true; return name;
      }
      return null;
    };

    const staggerMs = val => { const raw = isAlias(val) ? resolve(val).raw : val; return msOf(raw); };
    const intents = [];
    const groupList = [...groups.values()].filter(g => g.fields.duration || g.fields.ease);
    for (const g of groupList) {
      const col = cols.get(g.collectionId);
      const modeIds = g.collectionId === mainColId ? col.modes.map(m => m.modeId) : modes.map(() => col.defaultModeId || col.modes[0].modeId);
      const f = g.fields, meta = parseJSON(f.duration && f.duration.cadence) || {};
      const binds = modeIds.map((mid, k) => {
        const val = (v, kind) => v ? prim(v.valuesByMode[mid] !== undefined ? v.valuesByMode[mid] : defaultVal(v), kind) : null;
        const b = {
          dur: val(f.duration, "dur"), ease: val(f.ease, "ease"),
          stagger: f.stagger ? staggerMs(f.stagger.valuesByMode[mid] !== undefined ? f.stagger.valuesByMode[mid] : defaultVal(f.stagger)) : 0,
          prop: M.safeName((meta.prop && meta.prop[k]) || "all"),
        };
        const fx = val(f.effects, "ease"); if (fx && fx !== b.ease) b.effectsEase = fx;
        const ds = val(f.distance, "dist"); if (ds) b.distance = ds;
        return b;
      });
      if (binds.some(b => !b.dur)) { report.warnings.push(`Skipped intent “${g.key}” — it has no readable duration.`); continue; }
      binds.forEach(b => { if (!b.ease) b.ease = null; });
      const name = M.uniqueName(intentToken(g.key), intents);
      intents.push({ id: "f" + intents.length, name, purpose: String(meta.purpose || "").slice(0, 48), binds });
      binding.intents.push({ name, collectionId: g.collectionId, key: g.key, fields: Object.fromEntries(Object.entries(f).map(([k, v]) => [k, v.id])) });
    }
    // Figma's variable order is arbitrary (creation order); a ladder reads by size
    durations.sort((a, b) => a.ms - b.ms); distances.sort((a, b) => a.px - b.px);
    // an intent with no easing gets the set's first curve (the read still judges its timing)
    if (!easings.length && intents.length) easings.push({ name: "linear", type: "cubic", bez: [0, 0, 1, 1] });
    intents.forEach((it, k) => it.binds.forEach(b => { if (!b.ease) { b.ease = easings[0].name; binding.intents[k].assumedEase = easings[0].name; } }));

    // which collections hold primitives / intents (where new tokens of each kind go)
    const homeOf = ids => { const c = {}; ids.forEach(id => { const v = byId.get(id); if (v) c[v.collectionId] = (c[v.collectionId] || 0) + 1; }); return Object.keys(c).sort((a, b) => c[b] - c[a])[0] || null; };
    binding.collections.primitives = homeOf([...Object.values(binding.durations), ...Object.values(binding.easings), ...Object.values(binding.distances)]);
    binding.collections.intents = mainColId || null;

    report.counts = { durations: durations.length, easings: easings.length, distances: distances.length, intents: intents.length, modes: modes.length };
    report.collections = [...new Set(vars.map(v => v.collectionId))].map(id => cols.get(id).name);
    report.empty = !durations.length;
    const system = { durations, easings, distances, intents, modes, activeMode: 0 };
    return { system, binding, report };
  }

  // ---------- write: Cadence → Figma (a plan of ops) ----------
  // CSS names, so a designer's Figma variable and the developer's custom property agree
  const css = {
    dur: n => `var(--motion-duration-${n})`, ease: n => `var(--motion-ease-${n})`, dist: n => `var(--motion-distance-${n})`,
    intent: (i, f) => `var(--motion-${i}-${f})`,
  };

  function planWrite(system, inv, binding) {
    binding = binding || { durations: {}, easings: {}, distances: {}, intents: [], collections: {} };
    const cols = new Map((inv.collections || []).map(c => [c.id, c]));
    const vars = new Map((inv.variables || []).map(v => [v.id, v]));
    const ops = [], summary = { create: 0, update: 0, remove: 0, collections: 0 };
    // Cadence's own collections: tagged with plugin data, or (if that was lost,
    // e.g. the collection was copied between files) known by name
    const ownName = { primitives: PRIM_NAME, intents: INTENT_NAME };
    const owned = role => (inv.collections || []).find(c => c.cadence === role) || (inv.collections || []).find(c => !c.cadence && c.name === ownName[role]);

    // where each layer lives: the person's own collection the tokens came from,
    // else Cadence's (existing or new). Intents need one mode per Cadence mode.
    const modeNames = system.modes.map(m => m.name);
    const ensureCol = (role, name, wantModes) => {
      const fromBinding = binding.collections && binding.collections[role] && cols.get(binding.collections[role]);
      const col = fromBinding || owned(role);
      if (col) {
        if (role === "intents" && col.modes.length < wantModes.length) ops.push({ op: "modes", collection: "id:" + col.id, modes: wantModes });
        return { key: "id:" + col.id, col };
      }
      ops.push({ op: "collection", key: "new:" + role, name, role, modes: wantModes }); summary.collections++;
      return { key: "new:" + role, col: null };
    };
    const P = ensureCol("primitives", PRIM_NAME, [PRIM_MODE]);
    const I = ensureCol("intents", INTENT_NAME, modeNames);
    const nMode = col => col ? col.modes.length : null;

    // existing variables by (collection, name) — so re-writing updates, never duplicates
    const byName = new Map();
    for (const v of inv.variables || []) byName.set(v.collectionId + "|" + v.name, v);
    const keep = new Set();
    // emit one variable op (create or update — skipped when already equal)
    const put = (target, id, name, type, values, extra) => {
      const existing = id ? vars.get(id) : (target.col ? byName.get(target.col.id + "|" + name) : null);
      const key = existing ? "id:" + existing.id : "new:" + target.key + "|" + name;
      if (existing) keep.add(existing.id);
      if (existing && !differs(existing, values, extra, cols.get(existing.collectionId))) return key;
      ops.push(Object.assign({ op: "var", key, collection: target.key, name: existing ? existing.name : name, type, values }, extra || {}));
      existing ? summary.update++ : summary.create++;
      return key;
    };

    // primitives — one mode. Emitted eagerly (the scale is the vocabulary),
    // except ones Cadence invented while reading and distances nothing uses:
    // those appear only once something aliases them.
    const synth = binding.synth || { dur: {}, ease: {}, dist: {} };
    const pk = { dur: {}, ease: {}, dist: {} };
    const emit = {
      dur: d => put(P, binding.durations[d.name], "duration/" + d.name, "TIMING", [d.ms / 1000], { codeSyntax: css.dur(d.name) }),
      ease: e => put(P, binding.easings[e.name], "easing/" + e.name, "EASING", [easingToFigma(e)],
        Object.assign({ codeSyntax: css.ease(e.name) }, e.type === "spring" ? { cadence: JSON.stringify({ spring: e.spring }) } : {})),
      dist: d => put(P, binding.distances[d.name], "distance/" + d.name, "FLOAT", [d.px], { codeSyntax: css.dist(d.name) }),
    };
    const listOf = { dur: system.durations, ease: system.easings, dist: system.distances };
    const primKey = (kind, name) => {
      if (!pk[kind][name]) { const t = listOf[kind].find(x => x.name === name); if (t) pk[kind][name] = emit[kind](t); }
      return pk[kind][name];
    };
    for (const d of system.durations) if (!synth.dur[d.name]) primKey("dur", d.name);
    for (const e of system.easings) if (!synth.ease[e.name]) primKey("ease", e.name);
    for (const d of system.distances) if (binding.distances[d.name]) primKey("dist", d.name);
    const rawOf = { dur: n => listOf.dur.find(x => x.name === n).ms / 1000, ease: n => easingToFigma(listOf.ease.find(x => x.name === n)),
      dist: n => listOf.dist.find(x => x.name === n).px };

    // intents — one value per Cadence mode, aliasing the primitives. A field the
    // person keeps as a raw value (not an alias) stays raw in that mode.
    const alias = key => ({ alias: key });
    const isRawIn = (id, k) => { const v = id && vars.get(id); const c = v && cols.get(v.collectionId);
      if (!v || !c || !c.modes[k]) return false; const cur = v.valuesByMode[c.modes[k].modeId]; return cur !== undefined && !isAlias(cur); };
    const ref = (kind, fieldId) => (name, k) => isRawIn(fieldId, k) ? rawOf[kind](name) : alias(primKey(kind, name));
    for (const it of system.intents) {
      const bound = (binding.intents || []).find(b => b.name === it.name) || null;
      const target = bound ? { key: "id:" + bound.collectionId, col: cols.get(bound.collectionId) } : I;
      const prefix = bound ? bound.key + "/" : it.name + "/";
      const f = (bound && bound.fields) || {};
      const per = fn => modeNames.map((_, k) => fn(it.binds[Math.min(k, it.binds.length - 1)], k));
      const n = bound ? nMode(target.col) : null;
      const fit = arr => n && arr.length > n ? arr.slice(0, n) : arr;   // a bound collection keeps its own mode count
      const meta = JSON.stringify({ purpose: it.purpose || "", prop: it.binds.map(b => b.prop || "all") });
      const D = ref("dur", f.duration), E = ref("ease", f.ease), X = ref("ease", f.effects), S = ref("dist", f.distance);
      put(target, f.duration, prefix + "duration", "TIMING", fit(per((b, k) => D(b.dur, k))),
        { codeSyntax: css.intent(it.name, "duration"), description: describe(it), cadence: meta });
      // an intent the person never gave an easing doesn't get one just because the read assumed a curve
      const keepNoEase = bound && !f.ease && bound.assumedEase && it.binds.every(b => b.ease === bound.assumedEase);
      if (!keepNoEase) put(target, f.ease, prefix + "ease", "EASING", fit(per((b, k) => E(b.ease, k))), { codeSyntax: css.intent(it.name, "ease") });
      if (f.stagger || it.binds.some(b => +b.stagger > 0))
        put(target, f.stagger, prefix + "stagger", "TIMING", fit(per(b => (+b.stagger || 0) / 1000)), { codeSyntax: css.intent(it.name, "stagger") });
      if (f.distance || it.binds.some(b => b.distance))
        put(target, f.distance, prefix + "distance", "FLOAT", fit(per((b, k) => b.distance ? S(b.distance, k) : 0)), { codeSyntax: css.intent(it.name, "distance") });
      if (f.effects || it.binds.some(b => b.effectsEase && b.effectsEase !== b.ease))
        put(target, f.effects, prefix + "effects-ease", "EASING", fit(per((b, k) => X(b.effectsEase || b.ease, k))), { codeSyntax: css.intent(it.name, "effects-ease") });
    }

    // stale variables — only inside collections Cadence owns, never the person's own
    for (const v of inv.variables || []) {
      const c = cols.get(v.collectionId);
      if (c && (c.cadence || c.name === PRIM_NAME || c.name === INTENT_NAME) && !keep.has(v.id) && /^(TIMING|EASING|FLOAT)$/.test(v.resolvedType)) { ops.push({ op: "delete", id: v.id, name: v.name }); summary.remove++; }
    }
    return { ops, summary };
  }
  const describe = it => [it.purpose, it.binds.some(b => b.prop && b.prop !== "all") ? "animates: " + [...new Set(it.binds.map(b => b.prop || "all"))].join(" / ") : ""].filter(Boolean).join(" · ");

  // does an existing variable already hold these values (+ metadata)?
  function differs(v, values, extra, col) {
    if (!col) return true;
    for (let k = 0; k < values.length && k < col.modes.length; k++) {
      const cur = v.valuesByMode[col.modes[k].modeId], want = values[k];
      if (want && typeof want === "object" && "alias" in want) {
        if (!isAlias(cur) || !String(want.alias).startsWith("id:") || cur.id !== String(want.alias).slice(3)) return true;
      } else if (want && typeof want === "object") {
        if (!sameEasing(cur, want)) return true;
      } else if (isAlias(cur) || Math.abs((+cur || 0) - (+want || 0)) > 5e-4) return true;
    }
    // metadata (plugin data, description, code syntax) never forces a write on
    // its own — it rides along when a value changes, so an Apply touches only
    // the variables the fix is about
    return false;
  }

  return { fromFigma, planWrite, easingFromFigma, easingToFigma, splitIntentName, tokenName, PRIM_NAME, INTENT_NAME };
});
