# Cadence for Figma

The Cadence **system read**, running on a Figma file's motion variables. It reads
the file's `TIMING` and `EASING` variables (plus distances), grades them as one
system the way the web editor does, fixes what's off in one click, and brings a
Cadence system into the file. The plugin's job is the critique. Use the
[web editor](https://cadence.tor2dbear.com) to design a system.

- **Read → verdict.** Grade (A–F), 0–100 score, ranked findings, each with its fix.
  Works on variables Cadence wrote *and* on hand-made ones: raw values are read as
  primitives, aliased variables as intents (`enter/duration` + `enter/ease` →
  intent `enter`), and the collection's modes become motion modes.
- **Apply.** A fix is written back into the variables it came from, your own
  included. Nothing new is created and nothing of yours is deleted. One ⌘Z undoes it.
- **Bring in a system.** Paste a share link, open a `.cadence.json`, or start from
  a template (Material 3, Carbon, Fluent, …). It writes into Cadence's own
  `Motion · primitives` and `Motion · intents` collections, and re-importing updates
  in place.
- **Out again.** *Open in the Cadence editor* (a share link) or *Download
  .cadence.json*, so Figma and the code describe the same system.

## How a system maps to variables

| Cadence | Figma |
| --- | --- |
| Duration ladder | `TIMING` variables `duration/<name>` (seconds) in **Motion · primitives** |
| Easings (cubic-bézier) | `EASING` `easing/<name>`, `CUSTOM_CUBIC_BEZIER` |
| Easings (spring) | `EASING` `easing/<name>`, `CUSTOM_SPRING` (see springs below) |
| Distance scale | `FLOAT` `distance/<name>` (px), only the ones an intent uses |
| Intents | **Motion · intents**: `<intent>/duration` + `<intent>/ease` **alias** the primitives; `stagger`, `distance` and `effects-ease` when used |
| Motion modes (productive/expressive, reduced…) | The intents collection's modes |
| Property, purpose | Variable description and plugin data |

Every variable gets the CSS name as its **Web code syntax**
(`var(--motion-enter-ease)`), the same name the CSS export uses, so Dev Mode
shows the token a developer will actually find.

**Springs.** Figma stores a spring as a single `bounce`. Measured against
`figma.motion.physicalSpringToNormalized`, that value is `bounce = max(0, 1 − ζ)`
with damping ratio `ζ = damping / (2·√stiffness)` (mass 1). Cadence also stores
the physical spring in plugin data, so a round trip is exact. If someone
re-tunes the curve in Figma, it is read back with the original stiffness and
the damping solved from the new bounce.

## Develop

No dependencies. The UI is one HTML file with the shared modules
(`../cadence-model.js`, `../system-read.js`) inlined, so it never makes a network request.

```bash
node figma-plugin/build.mjs          # → figma-plugin/dist/
node figma-plugin/build.mjs --check  # CI: fails if dist/ is stale (also run by tests/smoke47)
```

`dist/` is committed, so the plugin can be loaded without building. In
**Figma desktop**: *Plugins → Development → Import plugin from manifest…* →
`figma-plugin/manifest.json`. Edit `src/`, rebuild, then re-run the plugin.

| File | Purpose |
| --- | --- |
| `src/code.js` | Main thread. Gathers the variable inventory and executes a write plan. Nothing else. |
| `src/mapping.js` | `fromFigma` (variables → system + binding) and `planWrite` (system → ops). Pure and unit-tested. |
| `src/ui.html`, `src/ui.js` | The panel: verdict, Apply, bring in a system, export |
| `assets/render.mjs` | Renders the listing icon and cover from the live UI |

Tests: `tests/smoke47.mjs` runs the full loop against an in-memory variable store
(write → read → critique → apply → write back, hand-made files, springs, and an
inventory captured from a real Figma file). `tests/smoke48.mjs` drives the built
UI in a browser.

## Publishing checklist

The parts that need a Figma account. Use the **personal** Figma account for all of
them, not a work account: Cadence is a personal project, and the account that creates
the plugin owns it. A plugin made from an organization account belongs to that
organization, can be restricted by its admins and does not move with you.

1. **Plugin id.** In Figma, signed in with the personal account:
   *Plugins → Development → New plugin…* creates a plugin and gives you an id. Put it
   in `manifest.json` as `"id"` (the current `cadence-motion-system-read` is a
   placeholder that works for local development only).
2. **Publish** from *Plugins → Development → Cadence → Publish*, publicly to
   **Community**, with the listing below. Expect Figma's review before it goes live.
   Teams that want it, Lokalguiden included, install it from Community like anyone else.
3. **Assets**: icon `assets/icon-128.png`, cover `assets/cover-1920x1080.png`.
   Re-render after UI changes: `node figma-plugin/assets/render.mjs`.

**Listing**

- **Name:** Cadence — motion system read
- **Tagline:** A system read for your motion variables.
- **Description:** Cadence grades the durations and easings in your file as one
  system, the way design systems treat color and type. It looks at ladder
  evenness, redundant easings, enter/exit asymmetry, duration and stagger budgets,
  and travel speed, and benchmarks your system against Material 3, Carbon, Fluent
  and others. Every finding comes with a fix, and most can be applied in one
  click, straight into your own variables. Bring in a system from the Cadence web
  editor or start from a real design system's motion palette. Variables carry
  their CSS names, so design and code say the same thing.
- **Tags:** motion, animation, design tokens, variables, easing, design system
- **Data & network:** none. The plugin declares no network access, reads only the
  current file's local variables, and changes them only when you press Apply or
  Write.

## Known limits

- Figma's Motion API is in beta. If the variable value shapes change, the mapping
  lives in one place (`src/mapping.js`).
- Only **local** variables are read. Aliases into a published library are skipped
  with a note.
- Stagger and property have no variable type of their own. Stagger is a `TIMING`
  variable, and property lives in plugin data.
- Dev Mode plugins can't currently read Motion data, so this is a design-mode plugin.
