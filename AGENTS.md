# AGENTS.md — Cadence

> **Shared rules:** this repo follows the tor2dbear shared rules, vendored in
> [`.shared/`](.shared/AGENTS.md). Read `.shared/AGENTS.md` first; this file adds what is
> particular to Cadence, and `## Local deviations` at the end says where it differs.

Cadence is a motion-system designer that ships as **one static page — no
framework, no runtime, no dependency**. Keep changes true to that thesis:
client-side only, no build step beyond `build.sh`'s deploy glue, and no external
requests at runtime.

## Working agreement

- **Tests:** `npm test` runs the Playwright smoke suite (`tests/run.mjs`
  auto-discovers `smoke*.mjs`). Add or extend a smoke test for every
  user-facing change; the suite must stay green.
- **Docs stay in sync:** `smoke35` fails the build if the README or guide stop
  mentioning a shipped capability. The "definition of done" for a user-facing
  change is: update the code, the docs (README + guide), and the changelog.

## Changelog

The shared rule (`.shared/rules/versioning.md`) applies. What is particular to Cadence:
the `/changelog` page is generated from `CHANGELOG.md` at build time
(`scripts/gen-changelog.mjs`), so `CHANGELOG.md` stays the single source of
truth — keep the markdown within the small subset the generator understands
(headings, lists, `**bold**`, `` `code` ``, `[links](url)`, and reference-link
definitions at the bottom). The version badge is stamped from `package.json` by `build.sh`.
Pages has no deploy job for the shared release workflow to follow, so after a release PR is
merged and live, tag `vX.Y.Z` and create the GitHub release by hand (the shared rule for such
repos).

## What is deployed

`build.sh` copies only the site's own files into `dist/` (by extension), so Markdown —
`AGENTS.md`, `CLAUDE.md`, `NOTES.md`, `.shared/` — never ships. A new file type that should
be served is added to the list in `build.sh`.

## Local deviations

- **Cloudflare Pages, not a Worker** (`.shared/rules/cloudflare.md`): Cadence is on the older
  Pages pattern — `bash build.sh`, output `dist/`, config in the dashboard. It moves to a
  static-assets Worker when there is a reason to touch the deploy.
- **Puck frontmatter** (`.shared/rules/roadmap.md`): not validated in the gate yet.
