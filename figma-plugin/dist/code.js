// Built by figma-plugin/build.mjs from src/code.js — edit the source, not this file.
// Cadence for Figma — main thread.
//
// Deliberately thin: it only (1) gathers the file's motion variables into a
// plain "inventory" and (2) executes a plan of variable operations. All the
// thinking — mapping, the system read, fixes, the write plan — happens in the UI
// (ui.html), in the same pure modules the web editor uses.

figma.showUI(__html__, { width: 380, height: 640, themeColors: true, title: "Cadence" });

const MOTION_TYPES = { TIMING: 1, EASING: 1 };
const KEY = "cadence";

function pd(node) { try { return node.getPluginData(KEY) || ""; } catch (e) { return ""; } }

async function inventory() {
  const collections = await figma.variables.getLocalVariableCollectionsAsync();
  const all = await figma.variables.getLocalVariablesAsync();
  // collections that hold motion at all — FLOATs (distances, staggers) are only
  // read from these, so a file's spacing/radius scales never leak in
  const motionCols = {};
  for (const v of all) if (MOTION_TYPES[v.resolvedType]) motionCols[v.variableCollectionId] = true;
  for (const c of collections) if (pd(c)) motionCols[c.id] = true;
  const variables = [];
  for (const v of all) {
    const motion = MOTION_TYPES[v.resolvedType] || (v.resolvedType === "FLOAT" && motionCols[v.variableCollectionId]);
    if (!motion) continue;
    variables.push({
      id: v.id, name: v.name, collectionId: v.variableCollectionId, resolvedType: v.resolvedType,
      valuesByMode: v.valuesByMode, description: v.description || "", cadence: pd(v),
    });
  }
  return {
    fileName: figma.root.name,
    collections: collections.filter(c => motionCols[c.id]).map(c => ({
      id: c.id, name: c.name, modes: c.modes.map(m => ({ modeId: m.modeId, name: m.name })),
      defaultModeId: c.defaultModeId, cadence: pd(c),
    })),
    variables,
  };
}

async function execute(ops) {
  const made = {};   // plan key → newly created collection / variable
  const col = async key => key.indexOf("id:") === 0 ? figma.variables.getVariableCollectionByIdAsync(key.slice(3)) : made[key];
  const vari = async key => key.indexOf("id:") === 0 ? figma.variables.getVariableByIdAsync(key.slice(3)) : made[key];
  const done = { created: 0, updated: 0, removed: 0 };

  // pass 1 — structure: collections, modes, and every variable that's new
  for (const op of ops) {
    if (op.op === "collection") {
      const c = figma.variables.createVariableCollection(op.name);
      c.renameMode(c.modes[0].modeId, op.modes[0]);
      for (let k = 1; k < op.modes.length; k++) c.addMode(op.modes[k]);
      try { c.setPluginData(KEY, op.role); } catch (e) { /* metadata only */ }
      made[op.key] = c;
    } else if (op.op === "modes") {
      const c = await col(op.collection);
      if (c) while (c.modes.length < op.modes.length) c.addMode(op.modes[c.modes.length]);
    } else if (op.op === "var" && op.key.indexOf("id:") !== 0) {
      const c = await col(op.collection);
      if (!c) throw new Error("Missing collection for " + op.name);
      made[op.key] = figma.variables.createVariable(op.name, c, op.type);
      done.created++;
    }
  }
  // pass 2 — values (aliases can now point at anything pass 1 made)
  for (const op of ops) {
    if (op.op !== "var") continue;
    const v = await vari(op.key);
    if (!v) throw new Error("Missing variable " + op.name);
    const c = await figma.variables.getVariableCollectionByIdAsync(v.variableCollectionId);
    for (let k = 0; k < op.values.length && k < c.modes.length; k++) {
      let val = op.values[k];
      if (val && typeof val === "object" && "alias" in val) {
        const target = await vari(val.alias);
        if (!target) continue;
        val = figma.variables.createVariableAlias(target);
      }
      v.setValueForMode(c.modes[k].modeId, val);
    }
    if (op.codeSyntax) v.setVariableCodeSyntax("WEB", op.codeSyntax);
    if (op.description && !v.description) v.description = op.description;
    if (op.cadence !== undefined) { try { v.setPluginData(KEY, op.cadence); } catch (e) { /* metadata only */ } }
    if (op.key.indexOf("id:") === 0) done.updated++;
  }
  for (const op of ops) {
    if (op.op !== "delete") continue;
    const v = await figma.variables.getVariableByIdAsync(op.id);
    if (v) { v.remove(); done.removed++; }
  }
  figma.commitUndo();
  return done;
}

figma.ui.onmessage = async msg => {
  try {
    if (msg.type === "inventory") {
      figma.ui.postMessage({ type: "inventory", inventory: await inventory() });
    } else if (msg.type === "execute") {
      const result = await execute(msg.ops);
      figma.ui.postMessage({ type: "executed", result, inventory: await inventory() });
      figma.notify(msg.label || "Cadence updated your motion variables");
    } else if (msg.type === "open") {
      figma.openExternal(msg.url);
    } else if (msg.type === "resize") {
      figma.ui.resize(380, Math.max(320, Math.min(900, Math.round(msg.height))));
    }
  } catch (e) {
    figma.ui.postMessage({ type: "error", message: String((e && e.message) || e) });
  }
};
