# AGENTS.md

Guidance for AI coding agents working in this repository. Read this **before** exploring
the codebase — it exists so you do not have to re-derive the architecture on every task.
Target a **small, scoped diff**: change only what the task requires.

---

## 1. What this project is

`website-mirroring-engine` is a site-independent mirroring engine. It takes a URL plus a rule
config and produces a portable offline folder (pages, assets, `_mirror/runtime.js`,
`_mirror/manifest.json`) that runs under any static HTTP server. Rules are declarative and
site-agnostic: the engine hardcodes no preset names, hostnames, or site paths.

- Runtime: **Node.js >= 20** (`"type": "module"`, ESM only).
- No build step — `src/` is shipped as-is (see `files` in `package.json`).

---

## 2. Quick commands

```bash
npm install

# Tests (run these before declaring a task done)
npm run test:unit          # node --test test/unit        (pure, no browser, fast)
npm run test:integration   # node --test test/integration (capture-log -> folder, no browser)
npm test                   # Playwright E2E acceptance    (needs Chromium)
npm run test:e2e:full      # E2E, full preset only
npm run test:e2e:minimal   # E2E, minimal preset only
npm run bench              # pattern-cache micro-benchmark

# Run the CLI
node bin/site-mirror.js https://example.com/ --out mirror-out
node bin/site-mirror.js https://example.com/ --preset minimal --out mirror-minimal
node bin/site-mirror.js https://example.com/ --rules rules.mjs --out mirror-custom
```

Prefer `test:unit` + `test:integration` for iteration (no Chromium needed). Only run the E2E
suite when you touched capture, rewrite, runtime, or policy behavior.

Chromium: `playwright-core` needs an executable. Set `MIRROR_CHROMIUM_EXECUTABLE`, or install
Playwright browsers. E2E runs full Chromium (`channel: 'chromium'`) for WebGPU support.

---

## 3. Architecture — Ports & Adapters

```
cli (bin/)  ->  pipeline (src/pipeline)  ->  ports (src/ports)  ->  adapters (src/adapters)
                       |
                       v
                 domain (src/domain)     <-- pure, depends on NOTHING outward
```

`src/index.js` is the **composition root**: it wires default adapters, runs capture, then build.
Ports are named contracts (`definePort`); adapters implement them over concrete tech
(Playwright, `node:fs`, cheerio, PostCSS, Acorn). Inject a substitute port (browser/store) to
test without a real browser — see the capture-log-backed browser in `test/integration`.

### Module map

| Path | Responsibility |
|---|---|
| [src/index.js](src/index.js) | Composition root: `mirrorSite()` API entry point |
| [bin/site-mirror.js](bin/site-mirror.js) | CLI (commander); parses args into `mirrorSite()` options |
| **domain** (pure) | |
| [url.js](src/domain/url.js) | Canonical URL/page-key — **shared with the generated runtime** |
| [patterns.js](src/domain/patterns.js) | Compiled glob/regex matcher cache (hot path) |
| [content-type.js](src/domain/content-type.js) | Resource `type` + content-kind classification |
| [attributes.js](src/domain/attributes.js) | **Single registry** of URL-bearing HTML attributes |
| [paths.js](src/domain/paths.js) | Deterministic output-path allocation + case-fold collisions |
| [manifest.js](src/domain/manifest.js) | Pure manifest assembly |
| [policy.js](src/domain/policy.js) | `decideForPage` / `decideForResource` / `isRequiredLocal` |
| [hash.js](src/domain/hash.js) | Content hashing |
| [config/schema.js](src/domain/config/schema.js) | JSON Schema for the config document |
| [config/resolve.js](src/domain/config/resolve.js) | `resolveConfig()`: layering, `extends`, preset sugar, guards |
| [config/templates/](src/domain/config/templates/) | `full` / `minimal` / `balanced` — **pure data** |
| [rules/facts.js](src/domain/rules/facts.js) | Build a facts descriptor from request/response |
| [rules/match.js](src/domain/rules/match.js) | `when`-condition matching |
| [rules/evaluate.js](src/domain/rules/evaluate.js) | Ordered first-match-wins -> effect |
| [rules/effects.js](src/domain/rules/effects.js) | Effect taxonomy + validation |
| [rules/replace.js](src/domain/rules/replace.js) | `match -> with`, prefix mapping, cycle detection |
| [rules/protected.js](src/domain/rules/protected.js) | Engine-owned `@sys/*` prefix rules (S1/S2) |
| [rules/guards.js](src/domain/rules/guards.js) | `assertCorrectConfig` (S3–S5), `isRequiredLocal` (S6) |
| [rules/dsl.js](src/domain/rules/dsl.js) | Optional JS authoring DSL; compiles to canonical data |
| [runtime/generate.js](src/domain/runtime/generate.js) | Emits the client runtime from shared `url.js` |
| **ports / adapters** | |
| [src/ports/](src/ports/) | Contracts: `browser`, `http`, `parsers`, `store`, `logger`, `port` |
| [src/adapters/](src/adapters/) | Implementations: `playwright-browser`, `node-http`, `cheerio-html`, `postcss-css`, `acorn-js`, `fs-store` |
| **pipeline** | |
| [src/pipeline/capture/browser.js](src/pipeline/capture/browser.js) | Browser-driven capture (`captureSite`) |
| [src/pipeline/capture/assets.js](src/pipeline/capture/assets.js) | Asset completion / JS `fetch` target extraction |
| [src/pipeline/capture-log.js](src/pipeline/capture-log.js) | Serialize/deserialize a capture log (deterministic builds) |
| [src/pipeline/discover.js](src/pipeline/discover.js) | Link discovery, seeds, sitemap, page filtering |
| [src/pipeline/build.js](src/pipeline/build.js) | Assemble the mirror folder from capture |
| [src/pipeline/verify.js](src/pipeline/verify.js) | Post-build gate (S7): every `local` ref resolves |
| **entry re-exports** | |
| [src/rules.js](src/rules.js) | Rule loading + `normalizeRules` (public `./rules` export) |
| [src/util.js](src/util.js) | Small shared helpers (`normalizeBasePath`, etc.) |
| [src/errors.js](src/errors.js) | `MirrorError`, `RuleValidationError`, `BuildError` |

Specs (read for intent, but note they can lag the code): [docs/rule-system.md](docs/rule-system.md),
[docs/implementation-plan.md](docs/implementation-plan.md).

---

## 4. Hard invariants — never break these

The engine's core promise is **Clone Correctness**: for every resource classified `local`,
the clone contains it and every reference points at that copy. The page graph — **documents +
`fetch`/`xhr`** — is *always* local.

| # | Invariant |
|---|---|
| S1 | Document navigations are always local (same-origin). |
| S2 | `fetch`/`xhr` are always local (avoids CORS breakage). |
| S3 | Seeds stay on the input origin. |
| S4 | No replacement cycles (`a -> b -> a` rejected). |
| S5 | Every `local` fact resolves to an addressable local target. |
| S6 | `local` capture failure ⇒ **fatal**; `remote` failure ⇒ warn + record (degradable). |
| S7 | No remote reference remains for a fact classified `local`. |
| S8 | Runtime lookup keys ≡ build keys (shared `url.js` + contract test). |

Other repo-wide rules:

- **`domain/` is pure.** No imports of `node:*`, `fs`, browser APIs, ports, or adapters inside
  `src/domain/`. Keep it unit-testable in isolation.
- **One source of truth.** URL-bearing attributes live only in `domain/attributes.js`; URL
  canonicalization lives only in `domain/url.js` and must stay byte-consistent with the injected
  runtime it generates.
- **Determinism.** Output path allocation is deterministic and resolves case-insensitive
  collisions. The same capture log must yield byte-identical output.
- **User rules cannot break the clone.** Protected `@sys/*` rules are prepended, non-removable,
  and win under first-match-wins.

If a task seems to require violating an invariant, stop and surface the conflict — do not work
around it.

---

## 5. Rule system essentials

- **Effects (exactly six):** `localize`, `remote`, `drop`, `skip`, `passthrough`, `replace`.
  `skip` is decided in the **frontier pass** (crawl queue); every other effect in the
  **resource pass**.
- **Evaluation order:** `protected` → `templates` (via `extends`) → `user`, first-match-wins.
- **Rules are data first.** The canonical form is serializable (`{ id, when, then }`); the JS DSL
  in `rules/dsl.js` is an authoring layer that must compile to byte-identical data.
- **Matching:** all `when` fields are ANDed; a field value may be a string or array (OR); strings
  are globs (picomatch), `re:` prefix = regex. Uses the shared compiled-pattern cache.
- **Presets are compatibility sugar** mapping to `template`: `full`→`full`, `minimal`→`minimal`,
  `custom`→no template (user rules only). Older `resources` map and `pages.ignore` are accepted as
  sugar and compiled into `rules`.

---

## 6. Conventions

- **ESM only**, `import`/`export`. Node >= 20.
- Match the surrounding style: 2-space indent, semicolons, single quotes, compact functions.
- Prefer small pure functions in `domain/`; side effects live in `pipeline/` and `adapters/`.
- Errors: throw `MirrorError` subclasses (`RuleValidationError`, `BuildError`) with a stable,
  actionable message. Rule/config errors use stable codes (see `docs/rule-system.md` §15).
- JSDoc block comments explain *why* on non-obvious modules (see `ports/port.js`,
  `rules/protected.js`). Comment intent, not mechanics.
- Don't add deps casually — this is a zero-build ESM package; check `package.json` first.

Test layout: `test/unit` (pure, `node --test`) · `test/integration` (capture-log → folder) ·
`test/e2e/acceptance` (Playwright, real mirror vs offline parity). E2E compares online vs offline
DOM/styles/interactions; use `hashStableText` to mask volatile numeric runs (timers, counters) and
`textStableHash` for structural parity so live-noise doesn't produce false failures.

---

## 7. Where to change for common tasks

- **New URL-bearing attribute / selector** → `domain/attributes.js` only.
- **New rule effect or condition** → `domain/rules/effects.js` + `match.js`/`evaluate.js`, and the
  schema in `domain/config/schema.js`.
- **New preset/template** → add pure data under `domain/config/templates/` and register it in
  `templates/index.js`.
- **Config validation / rejection rules** → `domain/config/resolve.js` + `domain/rules/guards.js`.
- **CSS / JS / HTML rewriting** → `adapters/postcss-css.js`, `adapters/acorn-js.js`,
  `adapters/cheerio-html.js`.
- **Capture (what/when to fetch, JS `fetch` targets)** → `pipeline/capture/`.
- **Path naming / collisions** → `domain/paths.js`.
- **Client runtime behavior injected into mirrors** → `domain/runtime/generate.js` (keep in sync
  with `domain/url.js`).
- **CLI flags** → `bin/site-mirror.js` (+ document in `README.md`).

---

## 8. Boundaries

- Do not modify anything under `node_modules/`, `.tools/`, or `.tmp-tests/`.
- Generated output dirs (`_site/`, `mirror-out/`, `.tmp-tests/`) are gitignored — never commit them.
- Don't edit `package-lock.json` by hand.
- Keep `docs/` specs consistent when behavior changes, but treat code as truth if they diverge.

## 9. Git

Do not commit unless explicitly asked. When asked, use a concise message describing the *why*
(follow existing history style). Never force-push or push to `main` without explicit instruction.
