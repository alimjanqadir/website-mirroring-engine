# Implementation Plan — Modular Mirroring Engine

Companion to [rule-system.md](./rule-system.md). This file records the decisions we settled on and
turns them into an ordered, checkbox-driven plan.

---

## Part 1 — Decisions (settled)

### Architecture & scope
- **D1** Target architecture: **ports & adapters pipeline** (`cli → pipeline → ports → adapters`, with
  `pipeline → domain`; the domain depends on nothing outward).
- **D2** Capture is **browser-only** for now, behind a `BrowserEngine` port so it can be swapped later.
- **D3** First slice is the **pure domain core**; the crawler/adapters come after.
- **D4** Scope guardrail: `site URL → folder out → E2E test after the clone`. Serving is **test-only
  infrastructure**, never part of the engine.
- **D5** Test layering: `test/unit` (node --test, no browser) · `test/integration` (fake crawler /
  capture-log → folder) · `test/e2e` (existing Playwright acceptance test).

### Naming & modules
- **D6** `rules.js` → **`domain/config.js`**, `normalizeRules()` → **`resolveConfig()`**,
  `BuildPlan` → **`MirrorConfig`**.
- **D7** `domain/` holds pure modules: `url`, `patterns`, `content-type`, `attributes`, `config/`,
  `rules/`, `policy`, `references`, `paths`, `manifest`, `runtime/generate`.
- **D8** `url.js` is the single canonicalizer, **shared with the generated runtime** (kills the
  server↔runtime duplication).
- **D9** `attributes.js` is the single URL-bearing-attribute registry (replaces four duplicated lists).
- **D10** `guards.js` is the single place correctness is defined and defended.

### Rule system
- **D11** Canonical rule format is **serializable data**; a **JS DSL** is an optional authoring layer
  that compiles down to it.
- **D12** One rule shape: **`when → then`**; conditions match on **facts** (site-agnostic).
- **D13** Evaluation is **ordered, first-match-wins**: `protected → templates (via extends) → user`.
- **D14** Exactly **six effects**: `localize · remote · drop · skip · passthrough · replace`.
- **D15** `skip` is evaluated in the **frontier pass** (pages); all other effects in the **resource
  pass**.
- **D16** `replace` is **`{ match, with }`**, where `with` is a **cloud URL or a local URI**; after the
  rewrite the normal policy applies to the resulting URL. Supports `**` prefix mapping and cycle
  detection. Content synthesis (`body`) / file vendoring (`file`) are **out of scope**.
- **D17** Presets are **data**: `full`, `minimal`, `balanced` are shipped templates; `preset` is
  compatibility sugar mapping to `template`.
- **D18** Correctness is non-negotiable: invariants **S1–S8**, enforced by protected prefix rules +
  resolve-time guards + policy-derived severity + post-build verification. **No custom rule can break
  the clone.**

### Correctness invariants (recap)
| # | Invariant |
|---|---|
| S1 | Documents always local (same-origin) |
| S2 | `fetch`/`xhr` always local (CORS) |
| S3 | Seeds stay on the input origin |
| S4 | No replacement cycles |
| S5 | Every `local` fact resolves to an addressable local target |
| S6 | `local` capture failure ⇒ fatal; `remote` failure ⇒ degradable + recorded |
| S7 | No remote reference remains for a fact classified `local` |
| S8 | Runtime lookup keys ≡ build keys |

---

## Part 2 — To-do list

### Phase 0 — Safety net (no behavior change)
- [x] Add `test:unit` script (`node --test`); keep `npm test` = e2e; fix README drift.
- [x] Scaffold `test/unit/` and `test/integration/` harness (fake crawler + capture-log fixture).
- [x] Write characterization tests that pin current behavior of the pieces about to move
      (canonicalization, pattern matching, CSS/JS/HTML rewrite, path allocation, rule normalization).

### Phase 1 — Pure domain core (behavior-preserving extraction)
- [x] `domain/url.js` — canonicalizeUrl / canonicalPageKey / urlInfo (+ unit tests).
- [x] `domain/patterns.js` — compiled matcher cache (+ unit tests).
- [x] `domain/content-type.js` — resource type + content-kind checks (+ unit tests).
- [x] `domain/attributes.js` — single registry; re-point rewrite, extract, validate, runtime to it.
- [x] `domain/paths.js` — deterministic allocation + case-fold collision handling (+ tests).
- [x] `domain/manifest.js` — pure manifest assembly.
- [x] `domain/runtime/generate.js` — emit runtime from the shared `url.js`.
- [x] Keep `index.js` / CLI behavior-identical; re-export old entry points.

### Phase 2 — Config & rule system
- [x] `domain/config/schema.js` — JSON Schema for the config document.
- [x] `domain/config/templates/{full,minimal,balanced}.js` — pure data.
- [x] `domain/config/resolve.js` — `resolveConfig()` (layering, `extends`, preset sugar, guards).
- [x] `domain/rules/facts.js` — build facts from request/response.
- [x] `domain/rules/match.js` + `evaluate.js` — ordered first-match-wins.
- [x] `domain/rules/effects.js` — effect taxonomy + validation.
- [x] `domain/rules/replace.js` — `match → with`, prefix mapping, cycle detection.
- [x] `domain/rules/protected.js` — `@sys/*` prefix rules (S1/S2).
- [x] `domain/rules/guards.js` — `assertCorrectConfig` (S3–S5) + `isRequiredLocal` (S6).
- [x] `domain/policy.js` — `decideForPage` / `decideForResource` / `isRequiredLocal` / `isStrictOffline`.
- [x] Back-compat: `preset`, legacy `resources` map, `pages.ignore` as sugar.
- [x] Unit tests for every module above.

### Phase 3 — Ports, adapters, pipeline
- [x] `ports/{browser,http,parsers,store,logger}.js`.
- [x] `adapters/{playwright-browser,node-http,cheerio-html,postcss-css,acorn-js,fs-store}.js`.
- [x] `pipeline/{capture-log,discover,capture/browser,capture/assets,build,verify}.js`.
- [x] Rewire `index.js` / `cli` on top; confirm parity with e2e.

### Phase 4 — Correctness hardening
- [x] Wire protected rules + guards into resolve and capture.
- [x] Policy-derived error severity (replace today's "any error fails the build").
- [x] `verify` as the final gate for S7; manifest records every non-local decision.
- [x] Contract test asserting runtime keys ≡ build keys (S8).

### Phase 5 — JS DSL
- [x] `rules/dsl.js` — `defineTemplate`, `when`, `localize/remote/drop/skip/passthrough/replace`.
- [x] Examples + docs; ensure DSL output is byte-identical to the equivalent data form.

### Phase 6 — Performance passes
- [x] Pattern cache on the hot path (done in Phase 1, verify with a benchmark).
- [x] Fast path / memoized resolution when `replace` is empty.
- [x] Parse each resource once (reuse AST across extract + rewrite).
- [x] Memoize file-existence checks in verify.

---

## Part 3 — Verification per phase

| Phase | Done when |
|---|---|
| 0 | `npm run test:unit` green; characterization tests cover moved code |
| 1 | Unit suite green; e2e still green; no behavior change |
| 2 | `resolveConfig` + policy unit-tested; rejected-config cases asserted |
| 3 | Integration test builds a folder from a capture-log fixture deterministically; e2e green |
| 4 | Guards reject unsafe configs; a `remote` failure degrades, a `local` failure is fatal |
| 5 | DSL and data forms produce identical `MirrorConfig` |
| 6 | Benchmarks show no regression; outputs byte-identical before/after |

---

## Part 4 — Deferred / non-goals
- Content synthesis (`body`) and project-file vendoring (`file`) in `replace`.
- Serve-from-capture-log without a browser re-crawl.
- Form submission, authentication, cookie/session capture.
- Runtime service-worker interception.
- Open spec questions: multiple effects per rule, `transforms` as a seventh effect, template namespacing.
