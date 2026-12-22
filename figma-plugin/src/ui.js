/* Cadence for Figma — the plugin UI.
 * Uses the same pure modules as the web editor: CadenceModel (cadence-model.js),
 * CadenceSystemRead (system-read.js) and CadenceFigma (mapping.js). Talks to the
 * main thread (code.js) only to fetch the inventory and to execute a write plan. */
(function () {
  "use strict";
  const M = window.CadenceModel, R = window.CadenceSystemRead, F = window.CadenceFigma;
  const WEB = "https://cadence.tor2dbear.com/";
  const $ = id => document.getElementById(id);
  const esc = s => String(s).replace(/[&<>"]/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
  const send = msg => parent.postMessage({ pluginMessage: msg }, "*");
  const corpus = M.benchmarkCorpus();
  const SEV = { 0: "✓", 1: "~", 2: "!", 3: "≠" };
  const n = (k, word) => `${k} ${word}${k === 1 ? "" : "s"}`;

  let inv = null, read = null, findings = [], pending = null, busy = false;

  function fit() { requestAnimationFrame(() => send({ type: "resize", height: document.body.scrollHeight + 4 })); }
  function setBusy(b) { busy = b; document.querySelectorAll("button").forEach(x => { if (x.dataset.keep !== "1") x.disabled = b; }); if (!b) syncFooter(); }
  function syncFooter() { const ok = !!(read && !read.report.empty); $("openWeb").disabled = !ok; $("download").disabled = !ok; }

  // ---------- read + critique ----------
  function onInventory(i) {
    inv = i;
    read = F.fromFigma(inv);
    $("loading").hidden = true;
    $("empty").hidden = !read.report.empty;
    $("result").hidden = read.report.empty;
    const modes = read.system.modes;
    $("modeRow").hidden = modes.length < 2;
    $("mode").innerHTML = modes.map((m, k) => `<option value="${k}">${esc(m.name)}</option>`).join("");
    if (!read.report.empty) critique();
    const w = read.report.warnings;
    $("warnings").hidden = !w.length;
    $("warnList").innerHTML = w.map(x => `<li>${esc(x)}</li>`).join("");
    syncFooter(); fit();
  }

  function critique() {
    const sys = read.system;
    sys.activeMode = +$("mode").value || 0;
    const noIntents = !sys.intents.length;
    findings = R.systemRead(sys, { corpus });
    const sc = R.scoreSystem(null, { findings });
    $("grade").textContent = sc.grade;
    $("grade").className = "grade g-" + sc.grade;
    $("score").textContent = `${sc.score}/100 · ${sc.warns ? sc.warns + " to review" : "all clear"}`;
    $("summary").textContent = sc.summary;
    const c = read.report.counts;
    $("counts").textContent = `${n(c.durations, "duration")} · ${n(c.easings, "easing")} · ${n(c.intents, "intent")}` +
      (c.distances ? ` · ${n(c.distances, "distance")}` : "") + " — from " + read.report.collections.join(", ") +
      (noIntents ? ". No intents found (variables that alias the primitives), so only the scales are judged." : "");
    $("findings").innerHTML = findings.map((f, k) => {
      const fix = f.fix ? `<span class="fix">→ ${esc(f.fix)}${f.apply ? ` <button data-apply="${k}" aria-label="Apply fix: ${esc(f.fix)}">Apply</button>` : ""}</span>` : "";
      return `<li><span class="sev s${f.sev}" aria-hidden="true">${SEV[f.sev] || "~"}</span><span>${esc(f.msg)}${fix}</span></li>`;
    }).join("");
    $("readStatus").textContent = `System read: grade ${sc.grade}, ${sc.warns ? sc.warns + " to review" : "all clear"}.`;
    fit();
  }

  // a deep copy, so a plan is computed on a scratch system until it's written
  const clone = sys => JSON.parse(JSON.stringify(sys));

  function applyFinding(k) {
    const f = findings[k]; if (!f || !f.apply || busy) return;
    const sys = clone(read.system);
    if (!M.applyFix(sys, f.apply)) return;
    const plan = F.planWrite(sys, inv, read.binding);
    if (!plan.ops.length) return;
    setBusy(true);
    send({ type: "execute", ops: plan.ops, label: "Cadence applied a fix — undo with ⌘Z" });
  }

  // ---------- bring in a system ----------
  function stage(name, system) {
    pending = { name, system };
    const plan = F.planWrite(system, inv, null);
    pending.plan = plan;
    const s = plan.summary, sys = system;
    $("planText").innerHTML = `<strong>${esc(name || "Untitled system")}</strong> — ${n(sys.durations.length, "duration")}, ${n(sys.easings.length, "easing")}, ${n(sys.intents.length, "intent")}` +
      (sys.modes.length > 1 ? `, ${sys.modes.length} modes (${sys.modes.map(m => esc(m.name)).join(" / ")})` : "") +
      `.<br><span class="muted">Into “${esc(F.PRIM_NAME)}” and “${esc(F.INTENT_NAME)}”: ${s.create} new, ${s.update} updated, ${s.remove} removed` +
      (s.collections ? `, ${s.collections} new collection${s.collections > 1 ? "s" : ""}` : "") + ".</span>" +
      (s.remove ? `<br><span class="muted">This replaces the system already in those collections. Your own collections aren't touched.</span>` : "");
    $("plan").hidden = false; $("bringErr").hidden = true; fit();
  }
  function fail(msg) { $("bringErr").textContent = msg; $("bringErr").hidden = false; $("plan").hidden = true; pending = null; fit(); }

  function fromLink(text) {
    const raw = M.extractShared(text);
    if (!raw) return;
    try { stage("Shared link", M.parseState(M.decodeShared(raw, M.defaultState()))); }
    catch (_) { fail("That doesn't look like a Cadence link — copy the address from the editor's Share button."); }
  }
  function fromFile(file) {
    const rd = new FileReader();
    rd.onload = () => { try { const o = M.parseCadenceFile(String(rd.result)); stage(o.name, o.system); } catch (_) { fail("That's not a Cadence system file."); } };
    rd.onerror = () => fail("Couldn't read that file.");
    rd.readAsText(file);
  }
  function fromTemplate(key) {
    const t = M.TEMPLATES[key]; if (!t) return;
    stage(key, M.parseState(JSON.parse(JSON.stringify(t))));
  }

  // ---------- out: web editor + file ----------
  function exportState() { return read && !read.report.empty ? M.serialize(read.system) : null; }
  function openWeb() { const s = exportState(); if (s) send({ type: "open", url: WEB + "#" + M.encodeDiff(s, M.defaultState()) }); }
  function download() {
    if (!read || read.report.empty) return;
    const name = (inv && inv.fileName ? inv.fileName : "Figma file") + " motion";
    const doc = M.cadenceFile(read.system, name);
    const a = document.createElement("a");
    a.href = "data:application/json;charset=utf-8," + encodeURIComponent(JSON.stringify(doc, null, 2));
    a.download = (M.slug(name) || "system") + ".cadence.json";
    document.body.appendChild(a); a.click(); a.remove();
  }

  // ---------- wiring ----------
  $("template").innerHTML += Object.keys(M.TEMPLATES).map(k => `<option value="${esc(k)}">${esc(k)}</option>`).join("");
  $("findings").addEventListener("click", e => { const b = e.target.closest("[data-apply]"); if (b) applyFinding(+b.dataset.apply); });
  $("mode").addEventListener("change", critique);
  $("reread").addEventListener("click", () => send({ type: "inventory" }));
  $("link").addEventListener("change", e => fromLink(e.target.value));
  $("link").addEventListener("paste", e => setTimeout(() => fromLink(e.target.value), 0));
  $("fileBtn").addEventListener("click", () => $("file").click());
  $("file").addEventListener("change", e => { const f = e.target.files && e.target.files[0]; if (f) fromFile(f); e.target.value = ""; });
  $("template").addEventListener("change", e => { if (e.target.value) fromTemplate(e.target.value); e.target.value = ""; });
  $("cancel").addEventListener("click", () => { pending = null; $("plan").hidden = true; $("link").value = ""; fit(); });
  $("write").addEventListener("click", () => {
    if (!pending || busy) return;
    setBusy(true);
    send({ type: "execute", ops: pending.plan.ops, label: `Cadence wrote “${pending.name || "system"}” — undo with ⌘Z` });
  });
  $("openWeb").addEventListener("click", openWeb);
  $("download").addEventListener("click", download);

  window.onmessage = e => {
    const msg = e.data && e.data.pluginMessage; if (!msg) return;
    if (msg.type === "inventory") onInventory(msg.inventory);
    else if (msg.type === "executed") { setBusy(false); pending = null; $("plan").hidden = true; $("link").value = ""; onInventory(msg.inventory); }
    else if (msg.type === "error") { setBusy(false); fail("Figma said: " + msg.message); }
  };
  send({ type: "inventory" });
})();
