/* Cadence — the motion-system model, as a pure module.
 *
 * Everything about a Cadence system that isn't rendering: the default system,
 * the easing math (cubic-bézier + sampled springs), the compact state format
 * that the share link and the .cadence.json file carry, the design-system
 * templates, and the deterministic fixes the system read can apply. No DOM, no
 * globals of its own — every function takes the system it works on — so the same
 * model runs in the editor (cadence.js), in the Figma plugin (figma-plugin/), and
 * in a headless unit test (tests/smoke47.mjs).
 *
 * A "system" here is the plain snapshot system-read.js already consumes:
 *   { durations:[{name,ms}], distances:[{name,px}],
 *     easings:[{name,type:"cubic",bez:[x1,y1,x2,y2]} | {name,type:"spring",spring:{stiffness,damping}}],
 *     intents:[{id?,name,purpose,binds:[{dur,ease,stagger,prop,effectsEase?,distance?,reveal?,scrub?,vt?}]}],
 *     modes:[{name}], activeMode }
 *
 * UMD-ish, like system-read.js: module.exports under Node, else globalThis.CadenceModel.
 */
(function (root, factory) {
  if (typeof module === "object" && module.exports) module.exports = factory();
  else (root || globalThis).CadenceModel = factory();
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  "use strict";

  // ---------- vocabulary ----------
  const PRESETS = {
    "standard":[0.2,0,0.2,1], "decelerate":[0,0,0.2,1], "accelerate":[0.4,0,1,1],
    "emphasized":[0.22,1,0.36,1], "emph-out":[0.05,0.7,0.1,1], "sharp":[0.4,0,0.6,1],
    "gentle":[0.25,0.1,0.25,1], "linear":[0,0,1,1],
    "out-back":[0.34,1.56,0.64,1], "in-back":[0.36,0,0.66,-0.56], "in-out-back":[0.68,-0.6,0.32,1.6],
  };
  const SPRING_DEFAULT = {stiffness:170, damping:12};   // a lively single-overshoot spring
  // which CSS property an intent animates (Primer/Atlassian treat this as a first-class attribute)
  const PROPS = ["all","opacity","transform","color","background-color","height","width"];
  const DEFAULT_DISTANCES = () => [{name:"nudge",px:8},{name:"inline",px:48},{name:"panel",px:240},{name:"screen",px:720}];

  // the starter system the editor opens with. `nid` mints intent ids (the editor
  // passes its own counter so ids stay unique across re-imports).
  function defaultSystem(nid){
    let k = 0; const id = nid || (() => "i"+(k++));
    return {
      durations: [{name:"fast",ms:150},{name:"base",ms:200},{name:"slow",ms:300},{name:"slower",ms:500},{name:"xslow",ms:800}],
      distances: DEFAULT_DISTANCES(),
      easings: [
        {name:"standard",type:"cubic",bez:PRESETS.standard.slice()},
        {name:"decelerate",type:"cubic",bez:PRESETS.decelerate.slice()},
        {name:"accelerate",type:"cubic",bez:PRESETS.accelerate.slice()},
        {name:"emphasized",type:"cubic",bez:PRESETS.emphasized.slice()},
      ],
      intents: [
        {id:id(),name:"enter",purpose:"things appearing",binds:[{dur:"base",ease:"emphasized",stagger:70,prop:"all"}]},
        {id:id(),name:"exit",purpose:"things leaving",binds:[{dur:"fast",ease:"accelerate",stagger:0,prop:"all"}]},
        {id:id(),name:"move",purpose:"in-place change",binds:[{dur:"slow",ease:"standard",stagger:0,prop:"all"}]},
        {id:id(),name:"emphasized",purpose:"hero moments",binds:[{dur:"slower",ease:"emphasized",stagger:0,prop:"all"}]},
        {id:id(),name:"hover",purpose:"pointer feedback",binds:[{dur:"fast",ease:"standard",stagger:0,prop:"all"}]},
      ],
      modes: [{name:"default"}],
      activeMode: 0,
    };
  }

  // ---------- names ----------
  // token names double as CSS custom-property suffixes, so keep them slug-safe
  const slug = s => (s||"").trim().toLowerCase().replace(/[^a-z0-9]+/g,"-").replace(/^-+|-+$/g,"");
  function uniqueName(base, arr, skipIdx){
    base = base || "item";
    let n = base, k = 2;
    const taken = v => arr.some((x,idx)=>idx!==skipIdx && x.name===v);
    while(taken(n)) n = base+"-"+(k++);
    return n;
  }
  // names/refs enter the model from a template, a shared URL, an imported file or
  // a Figma file, and are later interpolated into innerHTML and `/* … */`
  // comments. Strip the only chars that could break out — HTML (`<>&`) or a CSS
  // comment (`*/`, `/*`). Legit token names never contain these.
  const safeName = s => String(s).replace(/[<>&]/g,"").replace(/\*\/|\/\*/g,"");

  // ---------- easing math ----------
  const bezStr = a => `cubic-bezier(${a.join(", ")})`;
  // sample a damped spring (mass 1) to N values over its settle time; endpoints pinned 0→1
  const SPRING_N = 24;
  function springSamples(sp, N=SPRING_N){
    const k=Math.max(1,+sp.stiffness||170), c=Math.max(0,+sp.damping||12), w0=Math.sqrt(k);
    const zeta=c/(2*Math.sqrt(k));
    const T = zeta>0 ? Math.min(10, Math.max(0.15, Math.log(220)/(zeta*w0))) : 6;
    const out=[];
    for(let i=0;i<N;i++){
      const t=(i/(N-1))*T; let x;
      if(zeta<1){ const wd=w0*Math.sqrt(1-zeta*zeta);
        x=1-Math.exp(-zeta*w0*t)*(Math.cos(wd*t)+(zeta*w0/wd)*Math.sin(wd*t)); }
      else if(zeta<1.0001){ x=1-Math.exp(-w0*t)*(1+w0*t); }
      else { const wd=w0*Math.sqrt(zeta*zeta-1);
        x=1-Math.exp(-zeta*w0*t)*(Math.cosh(wd*t)+(zeta*w0/wd)*Math.sinh(wd*t)); }
      out.push(x);
    }
    out[0]=0; out[N-1]=1;
    return out;
  }
  // unified CSS timing-function for either easing type
  const easeCSS = e => e.type==="spring"
    ? "linear("+springSamples(e.spring).map(v=>+v.toFixed(4)).join(", ")+")"
    : bezStr(e.bez);
  // a real cubic-bezier approximation of a spring, for browsers without linear():
  // underdamped springs overshoot, so map the sampled peak into the second control
  // point's y (a "back out" curve); a settled spring gets a smooth ease-out.
  const springCubicFallback = sp => {
    const peak = Math.max(1, ...springSamples(sp));
    return peak > 1.02
      ? `cubic-bezier(0.34, ${(+Math.min(1.8, 1 + (peak-1)*1.6).toFixed(2))}, 0.64, 1)`
      : `cubic-bezier(0.22, 1, 0.36, 1)`;
  };
  // short human label (the linear() string is too long to show inline)
  const easeLabel = e => e.type==="spring"
    ? `spring ${e.spring.stiffness}/${e.spring.damping}`
    : bezStr(e.bez);
  // Figma Motion stores a spring as one normalized "bounce" (0 = critically
  // damped or slower, →1 = undamped). Verified against
  // figma.motion.physicalSpringToNormalized: bounce = max(0, 1 − ζ), with the
  // damping ratio ζ = c / (2√(k·m)) and mass 1. The inverse needs a stiffness to
  // pin (bounce alone doesn't fix it): keep the known one, else the default.
  const dampingRatio = sp => Math.max(0,+sp.damping||0) / (2*Math.sqrt(Math.max(1,+sp.stiffness||170)));
  const springToBounce = sp => Math.max(0, Math.min(1, 1 - dampingRatio(sp)));
  const bounceToSpring = (bounce, stiffness) => {
    const k = Math.max(1, +stiffness || SPRING_DEFAULT.stiffness);
    const zeta = 1 - Math.max(0, Math.min(1, +bounce || 0));
    return { stiffness: Math.round(k), damping: Math.max(0.1, +(zeta*2*Math.sqrt(k)).toFixed(2)) };
  };

  // the binding for the active mode (clamped so ragged data never throws)
  const bindOf = (system, it) => it.binds[Math.min(system.activeMode||0, it.binds.length-1)] || it.binds[0];

  // ---------- compact state (share link + .cadence.json) ----------
  // the full system as a compact positional object (arrays, not keyed fields).
  // Probes (`p`) belong to the editor's bench, so the caller adds them.
  function serialize(system){
    return {
      d: system.durations.map(d=>[d.name,d.ms]),
      e: system.easings.map(e=> e.type==="spring" ? [e.name,"spring",e.spring.stiffness,e.spring.damping] : [e.name,...e.bez]),
      m: system.modes.map(x=>x.name),
      am: system.activeMode||0,
      // i: [name, purpose, [[dur,ease,stagger,prop,effectsEase,distance,reveal,scrub,vt] per mode]]
      i: system.intents.map(it=>[it.name,it.purpose||"",it.binds.map(b=>[b.dur,b.ease,+b.stagger||0,b.prop||"all",b.effectsEase||"",b.distance||"",typeof b.reveal==="number"?b.reveal:-1,b.scrub?[b.scrub.tl,b.scrub.range,b.scrub.fx]:0,b.vt?[b.vt.type]:0])]),
      x: system.distances.map(d=>[d.name,d.px]),
    };
  }
  // a parsed state object → a validated system (throws on malformed input).
  // Tolerates legacy shapes (no modes, [name,dur,ease,purpose] intents, no `x`).
  function parseState(o, nid){
    let k = 0; const id = nid || (() => "i"+(k++));
    if(!o||!Array.isArray(o.d)||!Array.isArray(o.e)||!Array.isArray(o.i)) throw new Error("bad state");
    const durations = o.d.map(x=>({name:safeName(x[0]),ms:+x[1]||200}));
    const easings = o.e.map(x=> x[1]==="spring"
      ? {name:safeName(x[0]),type:"spring",spring:{stiffness:+x[2]||170,damping:+x[3]||12}}
      : {name:safeName(x[0]),type:"cubic",bez:[+x[1],+x[2],+x[3],+x[4]]});
    const modes = Array.isArray(o.m)&&o.m.length ? o.m.map(n=>({name:safeName(n)})) : [{name:"default"}];
    const intents = o.i.map(x=>{
      // new: [name, purpose, [[dur,ease],...]]  ·  legacy: [name, dur, ease, purpose]
      const binds = Array.isArray(x[2])
        ? x[2].map(b=>{ const o={dur:safeName(b[0]),ease:safeName(b[1]),stagger:+b[2]||0,prop:safeName(b[3]||"all")}; if(b[4]) o.effectsEase=safeName(b[4]); if(b[5]) o.distance=safeName(b[5]); if(typeof b[6]!=="undefined" && +b[6]>=0) o.reveal=Math.max(0,Math.min(100,+b[6])); if(Array.isArray(b[7])){ o.scrub={tl:safeName(b[7][0]||"view"),range:safeName(b[7][1]||"cover"),fx:safeName(b[7][2]||"progress")}; delete o.reveal; } if(Array.isArray(b[8]) && o.reveal==null && !o.scrub){ o.vt={type:safeName(b[8][0]||"root")}; } return o; })
        : [{dur:safeName(x[1]),ease:safeName(x[2]),stagger:0,prop:"all"}];
      // purpose is prose (not a token name) — keep it raw (bounded), escaped at each sink
      const purpose = String((Array.isArray(x[2]) ? x[1] : x[3]) || "").slice(0,48);
      // pad/trim bindings so every intent has exactly one per mode
      while(binds.length<modes.length) binds.push({...binds[binds.length-1]});
      binds.length=modes.length;
      return {id:id(),name:safeName(x[0]),purpose,binds};
    });
    if(!durations.length||!easings.length||!intents.length) throw new Error("empty scale");
    const distances = Array.isArray(o.x)&&o.x.length
      ? o.x.map(x=>({name:safeName(x[0]),px:Math.max(0,Math.min(1000,+x[1]||0))}))
      : DEFAULT_DISTANCES();
    const activeMode = Math.max(0,Math.min(modes.length-1, +o.am||0));
    // bindings that reference a now-missing name fall back to the first slot (distance just drops)
    const dn=new Set(durations.map(x=>x.name)), en=new Set(easings.map(x=>x.name)), xn=new Set(distances.map(x=>x.name));
    intents.forEach(x=>x.binds.forEach(b=>{ if(!dn.has(b.dur))b.dur=durations[0].name; if(!en.has(b.ease))b.ease=easings[0].name; if(b.effectsEase&&!en.has(b.effectsEase))delete b.effectsEase; if(b.distance&&!xn.has(b.distance))delete b.distance; }));
    return { durations, easings, intents, modes, distances, activeMode };
  }

  // base64url that survives non-ASCII names (btoa/atob exist in browsers, workers and Node ≥16)
  const b64urlEncode = str => btoa(unescape(encodeURIComponent(str))).replace(/\+/g,"-").replace(/\//g,"_").replace(/=+$/,"");
  const b64urlDecode = s => decodeURIComponent(escape(atob(s.replace(/-/g,"+").replace(/_/g,"/"))));

  // one positional section vs its default: null if identical, {f:rows} if the
  // shape changed (rows added/removed), else {d:{idx:row}} for just the differing rows
  function packArr(cur, def){
    if(cur.length!==def.length) return {f:cur};
    const delta={}; let any=false;
    for(let i=0;i<cur.length;i++) if(JSON.stringify(cur[i])!==JSON.stringify(def[i])){ delta[i]=cur[i]; any=true; }
    return any ? {d:delta} : null;
  }
  function unpackArr(packed, def){
    if(!packed) return def;
    if(packed.f) return packed.f;
    const out=def.slice(); for(const k in packed.d) out[+k]=packed.d[k]; return out;
  }
  const SECTIONS = ["d","e","m","i","x","p"];
  // the short encoding — only the diff from a default state (the share link)
  function encodeDiff(state, defaults){
    const D={};
    if(state.am!==defaults.am) D.am=state.am;
    for(const k of SECTIONS){ if(!state[k]||!defaults[k]) continue; const p=packArr(state[k],defaults[k]); if(p) D[k]=p; }
    return b64urlEncode(JSON.stringify(D));
  }
  function expandDiff(D, defaults){              // rebuild the full state (missing/unchanged → default)
    const out = { am:("am" in D)?D.am:defaults.am };
    for(const k of SECTIONS) out[k] = unpackArr(D[k], defaults[k]);
    return out;
  }
  // a share-link payload (full legacy/demo form, or the short diff form) → full state
  function decodeShared(raw, defaults){
    const o=JSON.parse(b64urlDecode(raw));
    const full = Array.isArray(o.d) && Array.isArray(o.e) && Array.isArray(o.i);
    return full ? o : JSON.parse(JSON.stringify(expandDiff(o, defaults)));
  }
  // the default state the editor diffs share links against. Must stay identical
  // to the editor's DEFAULT_S for d/e/m/i/x/am (the bench probes `p` are editor-only).
  const defaultState = () => serialize(defaultSystem());
  // pull the encoded state out of anything a person might paste: a whole share
  // link (…/#<state>), a bare hash, or the raw payload
  function extractShared(text){
    const s = String(text||"").trim();
    const h = s.includes("#") ? s.slice(s.lastIndexOf("#")+1) : s;
    return h.replace(/^tool$/,"");
  }

  // a .cadence.json document (our {cadence,name,state} wrapper or a bare state)
  // → {name, system}. Strict about the shape — throws on anything that isn't a
  // Cadence system, so callers can show one clear message.
  function parseCadenceFile(text, nid){
    const o = typeof text==="string" ? JSON.parse(text) : text;
    const state=(o&&o.state&&typeof o.state==="object")?o.state:o;
    const name=(o&&typeof o.name==="string"&&o.name.trim())?safeName(o.name.trim()).slice(0,40):"";
    return { name, system: parseState(JSON.parse(JSON.stringify(state)), nid) };
  }
  const cadenceFile = (system, name, extra) =>
    ({cadence:1, name:(name||"Untitled").slice(0,60), savedAt:new Date().toISOString().slice(0,10), state:Object.assign(serialize(system), extra||{})});

  // ---------- the field: real design systems' motion palettes ----------
  const TEMPLATES = {
    "Cadence starter": {d:[["fast",150],["base",200],["slow",300],["slower",500],["xslow",800]],
      e:[["standard",0.2,0,0.2,1],["decelerate",0,0,0.2,1],["accelerate",0.4,0,1,1],["emphasized",0.22,1,0.36,1]],
      i:[["enter","base","emphasized","things appearing"],["exit","fast","accelerate","things leaving"],["move","slow","standard","in-place change"],["emphasized","slower","emphasized","hero moments"],["hover","fast","standard","pointer feedback"]],
      p:[["orb",0],["orb",1],["orb",2],["orb",4]]},
    "Material 3 · Google": {d:[["short2",100],["short4",200],["medium2",300],["medium4",400],["long2",500],["xlong2",800]],
      e:[["linear",0,0,1,1],["standard",0.2,0,0,1],["standard-accel",0.3,0,1,1],["standard-decel",0,0,0,1],["emph-accel",0.3,0,0.8,0.15],["emph-decel",0.05,0.7,0.1,1]],
      i:[["enter","medium4","emph-decel","element arriving"],["exit","short4","emph-accel","element leaving"],["move","medium2","standard","in-place change"],["emphasized","long2","emph-decel","hero moment"],["hover","short2","standard","pointer feedback"]],
      p:[["orb",0],["orb",1],["orb",2],["orb",3]]},
    "Material 3 Expressive · Google": {d:[["short2",100],["short4",200],["medium2",300],["medium4",400],["long2",500]],
      e:[["linear",0,0,1,1],["standard",0.2,0,0,1],["spatial-default","spring",160,15],["spatial-fast","spring",300,22],["effects","spring",200,28]],
      i:[["enter","medium4","spatial-default","spatial spring in"],["exit","short4","standard","utility out"],["move","medium2","effects","non-bouncy change"],["emphasized","long2","spatial-default","expressive hero"],["hover","short2","standard","pointer feedback"]],
      p:[["orb",0],["orb",1],["orb",2],["orb",3]]},
    "IBM Carbon": {d:[["fast-01",70],["fast-02",110],["moderate-01",150],["moderate-02",240],["slow-01",400],["slow-02",700]],
      e:[["std-productive",0.2,0,0.38,0.9],["entrance-productive",0,0,0.38,0.9],["exit-productive",0.2,0,1,0.9],["std-expressive",0.4,0.14,0.3,1],["entrance-expressive",0,0,0.3,1],["exit-expressive",0.4,0.14,1,1]],
      i:[["enter","moderate-01","entrance-productive","productive entrance"],["exit","moderate-01","exit-productive","productive exit"],["move","moderate-02","std-productive","on-screen change"],["emphasized","slow-01","entrance-expressive","expressive entrance"],["hover","fast-01","std-productive","pointer feedback"]],
      p:[["orb",0],["orb",1],["orb",2],["orb",3]]},
    "Fluent 2 · Microsoft": {d:[["ultra-fast",50],["faster",100],["fast",150],["normal",200],["gentle",250],["slow",300],["slower",400],["ultra-slow",500]],
      e:[["linear",0,0,1,1],["easy-ease",0.33,0,0.67,1],["accelerate-mid",1,0,1,1],["decelerate-mid",0,0,0,1],["accelerate-max",0.9,0.1,1,0.2],["decelerate-max",0.1,0.9,0.2,1]],
      i:[["enter","normal","decelerate-mid","element arriving"],["exit","fast","accelerate-mid","element leaving"],["move","normal","easy-ease","in-place change"],["emphasized","slow","decelerate-max","large travel enter"],["hover","faster","easy-ease","pointer feedback"]],
      p:[["orb",0],["orb",1],["orb",2],["orb",3]]},
    "Ant Design": {d:[["fast",100],["mid",200],["slow",300]],
      e:[["ease-in-out",0.645,0.045,0.355,1],["ease-out",0.215,0.61,0.355,1],["out-circ",0.08,0.82,0.17,1],["in-out-circ",0.78,0.14,0.15,0.86],["out-quint",0.23,1,0.32,1],["in-quint",0.755,0.05,0.855,0.06],["out-back",0.12,0.4,0.29,1.46]],
      i:[["zoom-in","mid","out-circ","zoom appear"],["zoom-out","mid","in-out-circ","zoom leave"],["slide-in","slow","out-quint","slide appear"],["move","mid","ease-in-out","in-place change"],["hover","fast","ease-out","pointer feedback"]],
      p:[["orb",0],["orb",1],["orb",2],["orb",3]]},
    "Tailwind CSS": {d:[["d75",75],["d100",100],["d150",150],["d200",200],["d300",300],["d500",500],["d700",700],["d1000",1000]],
      e:[["linear",0,0,1,1],["ease-in",0.4,0,1,1],["ease-out",0,0,0.2,1],["ease-in-out",0.4,0,0.2,1]],
      i:[["enter","d200","ease-out","element arriving"],["exit","d150","ease-in","element leaving"],["move","d300","ease-in-out","in-place change"],["default","d150","ease-in-out","default transition"],["hover","d150","ease-in-out","pointer feedback"]],
      p:[["orb",0],["orb",1],["orb",2],["orb",3]]},
    "Atlassian": {d:[["small",100],["medium",350],["large",700]],
      e:[["out-bold",0,0.4,0,1],["in-out-bold",0.4,0,0,1],["in-practical",0.6,0,0.8,0.6],["out-practical",0.4,1,0.6,1]],
      i:[["enter","medium","out-bold","element entering"],["exit","small","in-practical","element exiting"],["move","medium","in-out-bold","scaling / repositioning"],["emphasized","large","out-bold","large entrance"],["hover","small","out-practical","subtle hover / fade"]],
      p:[["orb",0],["orb",1],["orb",2],["orb",3]]},
    "Polaris · Shopify": {d:[["d100",100],["d150",150],["d200",200],["d300",300],["d400",400],["d500",500]],
      e:[["linear",0,0,1,1],["ease",0.25,0.1,0.25,1],["ease-in",0.42,0,1,1],["ease-out",0.19,0.91,0.38,1],["ease-in-out",0.42,0,0.58,1]],
      i:[["enter","d200","ease-out","element arriving"],["exit","d150","ease-in","element leaving"],["move","d200","ease-in-out","in-place change"],["emphasized","d300","ease-out","emphasis"],["hover","d100","ease","pointer feedback"]],
      p:[["orb",0],["orb",1],["orb",2],["orb",3]]},
    "GitHub Primer": {d:[["micro",100],["short",200],["medium",300],["long",500]],
      e:[["linear",0,0,1,1],["ease",0.25,0.1,0.25,1],["ease-in",0.7,0.1,0.75,0.9],["ease-out",0.3,0.8,0.6,1],["ease-in-out",0.6,0,0.2,1]],
      i:[["hover","micro","ease","pointer feedback"],["state-change","short","ease-in-out","on-screen change"],["enter","medium","ease-out","element arriving"],["exit","short","ease-in","element leaving"]],
      p:[["orb",0],["orb",1],["orb",2],["orb",3]]},
    "Adobe Spectrum": {d:[["d130",130],["d190",190],["d250",250],["d300",300],["d400",400],["d500",500]],
      e:[["linear",0,0,1,1],["ease-in-out",0.45,0,0.4,1],["ease-in",0.5,0,1,1],["ease-out",0,0,0.4,1]],
      i:[["enter","d250","ease-out","element arriving"],["exit","d190","ease-in","element leaving"],["move","d250","ease-in-out","in-place change"],["emphasized","d400","ease-out","emphasis"],["hover","d130","ease-out","pointer feedback"]],
      p:[["orb",0],["orb",1],["orb",2],["orb",3]]},
  };
  // the shipped templates as system snapshots, so the read can benchmark against
  // the field ("steeper than Material's"). Real, shipped systems only.
  function benchmarkCorpus(){
    return Object.entries(TEMPLATES)
      .filter(([name])=>name!=="Cadence starter")
      .map(([name,t])=>({
        name: name.split(" · ")[0],
        durations: t.d.map(([n,ms])=>({name:n,ms})),
        intents: t.i.map(([n,dur,ease])=>({name:n,binds:[{dur,ease,stagger:0,prop:"all"}]})),
        modes:[{name:"default"}], activeMode:0,
      }));
  }

  // ---------- deterministic fixes (the system read's one-click Apply) ----------
  // return the name of a linear easing, adding one if the set has none
  function ensureLinearEasing(system){
    const lin = system.easings.find(e=>e.type==="cubic" && e.bez && Math.abs(e.bez[0])<.05 && Math.abs(e.bez[1])<.05 && Math.abs(e.bez[2]-1)<.05 && Math.abs(e.bez[3]-1)<.05);
    if(lin) return lin.name;
    const name=uniqueName("linear",system.easings);
    system.easings.push({name,type:"cubic",bez:[0,0,1,1]});
    return name;
  }
  // redistribute the ladder as a clean geometric progression between its own
  // min and max (names untouched — intents reference by name). Sorted ascending
  // first, because the unevenness check reads the ladder in array order.
  // Endpoints are pinned; interior rungs snap to 10ms.
  function rebalanceLadder(system){
    const durations = system.durations;
    if(durations.length<3) return;
    durations.sort((a,b)=>a.ms-b.ms);
    const lo=durations[0].ms, hi=durations[durations.length-1].ms, n=durations.length;
    if(!(lo>0) || hi<=lo) return;
    const r=Math.pow(hi/lo, 1/(n-1));
    durations.forEach((d,k)=>{ d.ms = k===0 ? lo : k===n-1 ? hi : Math.max(10, Math.round(lo*Math.pow(r,k)/10)*10); });
  }
  // mutate `system` in place by one fix op from systemRead's `apply`. Returns
  // true when something changed.
  function applyFix(system, a){
    if(!a) return false;
    const intents = system.intents, easings = system.easings;
    // resolve the target intent by index (stable — names aren't unique), falling
    // back to name only if the index is missing/stale.
    const it = (a.intentIndex!=null && intents[a.intentIndex]) ? intents[a.intentIndex]
             : a.intent!=null ? intents.find(x=>x.name===a.intent) : null;
    const b = it ? bindOf(system, it) : null;
    switch(a.op){
      case "setStagger":     if(!b) return false; b.stagger=a.ms; return true;
      case "setDur":         if(!b || !system.durations.some(d=>d.name===a.dur)) return false; b.dur=a.dur; return true;
      case "collapseSplit":  if(!b) return false; delete b.effectsEase; return true;
      case "linearizeScrub": if(!b) return false; b.ease=ensureLinearEasing(system); return true;
      case "dropEasing":     { const idx=easings.findIndex(e=>e.name===a.ease);
        if(idx<0 || easings.length<2 || !easings.some(e=>e.name===a.into)) return false;
        easings.splice(idx,1);
        // re-point BOTH tracks — ease and the effects-split easing — or a split
        // intent keeps a reference to the now-deleted curve
        intents.forEach(x=>x.binds.forEach(bd=>{
          if(bd.ease===a.ease) bd.ease=a.into;
          if(bd.effectsEase===a.ease) bd.effectsEase=a.into;
        }));
        return true; }
      case "rebalanceLadder": rebalanceLadder(system); return true;
      default: return false;
    }
  }

  return {
    PRESETS, SPRING_DEFAULT, PROPS, TEMPLATES, SPRING_N,
    defaultSystem, defaultState, DEFAULT_DISTANCES,
    slug, uniqueName, safeName,
    bezStr, springSamples, easeCSS, springCubicFallback, easeLabel,
    dampingRatio, springToBounce, bounceToSpring, bindOf,
    serialize, parseState, b64urlEncode, b64urlDecode, packArr, unpackArr,
    encodeDiff, expandDiff, decodeShared, extractShared, parseCadenceFile, cadenceFile,
    benchmarkCorpus, ensureLinearEasing, rebalanceLadder, applyFix,
  };
});
