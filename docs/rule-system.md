# Unified Rule System — Specification

Status: **Draft v0.1**
Scope: the declarative rule/configuration system consumed by the offline mirroring engine.
Audience: engine implementers and rule-script authors.

---

## 1. Purpose

Define **one** rule language, **one** evaluation semantics, and **one** set of effects for the mirroring engine.

The current design leaks policy into code: `full` / `minimal` are hardcoded as `preset` branches, the resource-attribute list is duplicated four times, and the static JSON rule file cannot express the spectrum between "mirror everything" and "mirror almost nothing".

This spec fixes that with three separations:

1. **Syntax ≠ semantics** — rules are an authoring language; the engine consumes a resolved, preset-agnostic config.
2. **Presets are data, not code** — `full` / `minimal` become named *templates* written in the same language as user rules.
3. **Correctness is non-negotiable** — a set of invariants is enforced by the engine, and no custom rule can break them.

---

## 2. Design principles

| # | Principle |
|---|-----------|
| P1 | **Site-agnostic core.** The engine knows no preset names, hostnames, or site-specific paths. |
| P2 | **Data-first, script-optional.** The canonical format is serializable data; a JS DSL is an authoring layer that compiles down to it. |
| P3 | **One rule shape.** Every rule is `when → then`. |
| P4 | **Ordered, first-match-wins.** Predictable, easy to explain and debug. |
| P5 | **Correctness first.** Protected invariants + resolve-time guards; custom rules must never be able to break the clone. |
| P6 | **Auditable.** Every non-local decision is recorded in the manifest. |
| P7 | **Explicit over implicit.** Replacement targets and their consequences are stated, not guessed. |

---

## 3. Layered model

```
  authoring layer        templates (full | minimal | balanced | user)  +  user config document
  (JSON  |  JS DSL)                 │
                                    ▼   resolveConfig()
  resolved config        MirrorConfig   (pure data; "full"/"minimal" appear nowhere)
                                    │
                                    ▼
  engine                 facts → evaluate rules → effect → local | remote | drop | skip | replace
```

The engine's only input is `MirrorConfig`. Deleting every occurrence of the word "full" from the engine would change nothing.

---

## 4. Vocabulary

| Term | Meaning |
|---|---|
| **Template** | A named, reusable rule bundle (`full`, `minimal`, `balanced`, a user's `mySite`). |
| **Rule** | One `when → then` unit: a condition over *facts* and an *effect*. |
| **Config document** | What the author writes: `{ template | preset, extends, rules, replace, pages, limits }`. |
| **`MirrorConfig`** | The resolved, ordered rule set + page/limit settings the engine actually runs. |
| **Facts** | The descriptor of a resource/request that rules match against (§5). |
| **Effect** | What to do with a matched resource (§6). |
| **Protected rules** | Engine-owned rules prepended to every resolved rule set; cannot be removed or overridden. |
| **Guards** | Resolve-time checks that reject configs violating correctness invariants. |

---

## 5. Facts — the match input

A rule condition is evaluated against a resource's **facts**. Facts are derived from the intercepted
request/response and the URL.

| Field | Type | Notes |
|---|---|---|
| `url` | string | canonical absolute URL |
| `pathname` | string | e.g. `/vendor/three.min.js` |
| `pathWithQuery` | string | pathname + sorted query |
| `host` | string | e.g. `cdn.example.com` |
| `origin` | string | scheme + host + port |
| `extension` | string | lowercase, no dot, `""` if none |
| `contentType` | string | response Content-Type without parameters |
| `type` | string | derived: `document` \| `script` \| `stylesheet` \| `font` \| `image` \| `media` \| `fetch` \| `xhr` \| `other` |
| `initiator` | string | `document` \| `xhr` \| `fetch` \| `font` \| `script` \| `style` \| `image` \| `other` |
| `elementTag` | string | tag that referenced it, when known (e.g. `img`) |
| `sameOrigin` | boolean | whether `origin` equals the mirror's origin |
| `status` | number | HTTP status |
| `size` | number | response body size in bytes |
| `depth` | number | crawl depth of the referring page |
| `method` | string | HTTP method |

`type` is a **derived convenience** over `contentType` / `extension` / `initiator`; rules are not limited to it and may match on any orthogonal fact.

---

## 6. Effects — the `then` side

Exactly six effects. A rule carries a single effect.

| Effect | Applies to | Meaning |
|---|---|---|
| `localize` | any | Capture and serve from the clone; rewrite references to the local copy. |
| `remote` | any | Do not capture; leave the reference pointing at the original URL. |
| `drop` | any | Do not capture **and** neutralize the reference (remove tag / stub response). |
| `skip` | pages | Do not enqueue/visit this page. |
| `passthrough` | any | Leave the bytes and reference exactly untouched (no rewrite). |
| `replace` | any | Rewrite a matched URL to another URI/link (§8). |

**`drop` vs `remote`** is the distinction most tools get wrong: dropping an analytics script removes the
tag; keeping a broken `<img src>` pointing at the origin is different from deleting it.

---

## 7. Rule form

### 7.1 Canonical data form (serializable)

```json
{
  "id": "images-remote",
  "when": { "type": "image" },
  "then": "remote"
}
```

```json
{
  "id": "api-local",
  "when": { "pathname": "re:^/api/" },
  "then": "localize"
}
```

`then` is either an effect string or a `replace` object (§8).

### 7.2 JS DSL form (authoring layer)

```js
import { when, localize, remote, drop, skip, replace } from 'website-mirroring-engine/rules';

export default defineTemplate({
  id: 'balanced',
  extends: 'full',
  rules: [
    when({ type: 'media' }).then(remote()),
    when({ pathname: 're:^/api/' }).then(localize()),
    when({ host: ['www.google-analytics.com'] }).then(drop()),
  ],
  replace: [
    { match: 'https://site.com/vendor/three.min.js',
      with:  'https://cdn.jsdelivr.net/npm/three@0.160.0/build/three.min.js' },
  ],
});
```

The DSL **only builds data**. No side effects inside templates — the build must stay reproducible and
serializable. Implemented in `src/domain/rules/dsl.js` (exported from `website-mirroring-engine/rules`);
a DSL-authored rule is byte-identical to its hand-written data form (`test/unit/dsl.test.js`).

### 7.3 Condition matching rules

- All fields present in `when` must match (**AND**).
- A field value may be a string, or an array (treated as **OR**).
- Strings are glob patterns (picomatch); a `re:` prefix denotes a regular expression.
- Matching uses the same compiled-pattern cache as the rest of the engine.

---

## 8. `replace` — match a URL, point it elsewhere

`replace` is deliberately minimal:

```json
{ "match": "<url-or-path pattern>", "with": "<cloud URL | local URI>" }
```

- `match` — a pattern tested against the absolute URL when it contains `://`, otherwise against the path.
- `with` — a **cloud URL** (`https://…`, any host) or a **local URI** (starts with `/`, served inside the clone).

```js
replace([
  { match: 'https://site.com/vendor/three.min.js',
    with:  'https://cdn.jsdelivr.net/npm/three@0.160.0/build/three.min.js' },

  { match: '/vendor/three@0.160.0/build/three.module.js',
    with:  '/vendor/three.module.js' },
])
```

### 8.1 What happens after replacement

`replace` performs **only** the URL rewrite. The resulting URL then flows through the normal
`localize` / `remote` decision:

| `with` | Result |
|---|---|
| cloud URL, and its type is `localize` | bytes are captured **from that link** and served locally (offline + fast build) |
| cloud URL, and its type is `remote` | the reference stays as the cloud link |
| local URI | bytes are mirrored to that path; the reference points at the local URI |

### 8.2 Prefix mapping

When the pattern ends with `**`, the matched tail is appended to `with`:

```js
{ match: '/vendor/three/**', with: 'https://cdn.jsdelivr.net/npm/three@0.160.0/**' }
```

### 8.3 Constraints

- Replacement chains are **cycle-checked**; `a → b → a` is rejected.
- Guards (§10) apply: a protected fact (document/`xhr`/`fetch`) may be replaced, but must still end up local.
- Each substitution is recorded in the manifest.
- **Out of scope:** synthesizing or patching content (`body`) and vendoring a project `file`. These are a separate future feature, not part of `replace`.

---

## 9. Templates and presets

### 9.1 A template is data

```js
// templates/full.js
export const full = defineTemplate({
  id: 'full',
  rules: [
    { when: { initiator: 'document' }, then: 'localize' },
    { when: {}, then: 'localize' },
  ],
});

// templates/minimal.js — "full, minus heavy/cosmetic classes"
export const minimal = defineTemplate({
  id: 'minimal',
  extends: 'full',
  rules: [
    { id: 'media-remote', when: { type: 'media' }, then: 'remote' },
    { id: 'image-remote', when: { type: 'image' }, then: 'remote' },
  ],
});

// templates/balanced.js — explicit point between the extremes
export const balanced = defineTemplate({
  id: 'balanced',
  extends: 'full',
  rules: [ { when: { type: 'media' }, then: 'remote' } ], // videos remote, images local
});
```

`full` and `minimal` are two shipped templates at the extremes; every level in between is just another
template. The engine runs all of them identically.

### 9.2 Expansion and ordering

```
resolved.rules = [ ...PROTECTED_RULES, ...expand(extendsChain), ...userRules ]
```

- `extends` is flattened depth-first (base template first).
- User rules come last, so they win by default under first-match-wins.
- Protected rules come first and always win.

### 9.3 Compatibility sugar

`preset: "full" | "minimal" | "custom"` maps to `template`:

- `"full"` → `template: "full"`
- `"minimal"` → `template: "minimal"`
- `"custom"` → no template; user rules only (plus protected rules)

---

## 10. Correctness model

### 10.1 Definition

> For every resource the resolved config classifies as **local**, the clone contains it and every
> reference points at that copy. The page graph — **documents + `fetch`/`xhr`** — is *always* local.
> Resources classified **remote** are permitted, but must be declared.

### 10.2 Invariants

| # | Invariant | Enforced at |
|---|---|---|
| S1 | Document navigations are always local (same-origin). | protected rules + resolve guard |
| S2 | `fetch`/`xhr` are always local (CORS). | protected rules + resolve guard |
| S3 | Seeds stay on the input origin. | resolve guard |
| S4 | No replacement cycles. | resolve guard |
| S5 | Every `local`-classified fact resolves to an addressable local target. | resolve guard |
| S6 | A `local` resource that fails to capture ⇒ **fatal**; a `remote` failure ⇒ degradable (warn + record). | capture stage |
| S7 | No remote reference remains for a fact the config classified `local`. | post-build verify |
| S8 | Runtime lookup keys are identical to build keys. | shared URL module + contract test |

### 10.3 Enforcement mechanisms

1. **Protected prefix rules** — prepended, non-removable, win under first-match-wins:

   ```js
   export const PROTECTED_RULES = [
     { id: '@sys/document-local', when: { initiator: 'document' },   then: 'localize' },
     { id: '@sys/xhr-local',      when: { initiator: ['fetch','xhr'] }, then: 'localize' },
   ];
   ```

2. **Resolve-time guards** — reject contradictory configs before any crawl:

   ```
   { when: { initiator: 'document' }, then: 'remote' }   -> rejected (S1)
   seed on a different origin                            -> rejected (S3)
   replace chain a -> b -> a                             -> rejected (S4)
   replace target neither cloud URL nor local URI        -> rejected (S5)
   ```

3. **Policy-derived severity** — capture failures are fatal only when they violate a `local` promise (S6):

   ```js
   if (fetchFailed) {
     if (isRequiredLocal(fact)) throw new BuildError(...); // correctness break
     else                       warn(...);                 // remote class → degrade + record
   }
   ```

4. **Post-build verification** — proves the promise held: every `local` reference resolves to a real
   file; nothing promised local is left remote (S7).

---

## 11. Config document (schema sketch)

```jsonc
{
  "$schema": "…",
  "template": "full",              // or "preset": "full" | "minimal" | "custom"
  "extends":  ["myBase"],          // optional, ordered
  "pages": {
    "seeds":   ["https://example.com/"],
    "followLinks": true,
    "ignore":  ["/admin/**", "re:^/private/"],   // sugar -> { when: { initiator: "document", pathname: … }, then: "skip" }
    "include": [], "exclude": [],
    "maxPages": 100, "maxDepth": 4,
    "scroll": true, "settleMs": 500, "timeoutMs": 120000,
    "sitemap": false, "exploreLinks": false, "maxClickLinks": 20
  },
  "rules":   [ { "id": "…", "when": { … }, "then": "remote" } ],
  "replace": [ { "match": "…", "with": "…" } ],
  "transforms": [
    { "match": "re:…", "resourceTypes": ["script"], "find": "…", "replace": "…" }
  ],
  "limits": { "maxFileBytes": 0, "maxTotalBytes": 0 }
}
```

Notes:

- `resources` (the legacy policy map) is accepted as sugar and compiled into `rules`.
- `pages.ignore` compiles to `skip` rules.
- `name` is optional metadata for the manifest.

---

## 12. `MirrorConfig` (resolved artifact)

```js
MirrorConfig = {
  name, templateId,                     // templateId is metadata only
  origin,                               // derived from the input URL
  pages:   { seeds, followLinks, include, exclude, maxPages, maxDepth,
             scroll, settleMs, timeoutMs, sitemap, exploreLinks, maxClickLinks },
  rules:   [ { id, when, then } ],      // ordered: protected → templates → user
  replace: [ { match, with, prefix } ], // compiled patterns
  transforms: [ { match, regex, resourceTypes } ],
  limits:  { maxFileBytes, maxTotalBytes },
  baseDir
}
```

The engine reads only this object. It contains no template names, no `preset`, and no policy branches.

---

## 13. Module layout

```
src/domain/
  config/
    schema.js            config-document JSON Schema
    resolve.js           resolveConfig(document) -> MirrorConfig  (layers + extends + guards)
    templates/
      full.js            pure data
      minimal.js
      balanced.js
  rules/
    facts.js             build a facts descriptor from a request/response
    match.js             when-condition matching (uses patterns.js)
    evaluate.js          ordered first-match-wins -> effect
    effects.js           effect taxonomy + validation
    replace.js           match -> with, prefix mapping, cycle detection
    protected.js         engine-owned prefix rules (S1/S2)
    guards.js            assertCorrectConfig (S3–S5), isRequiredLocal (S6)
  policy.js              MirrorConfig + facts -> 'local' | 'remote' | 'drop' | 'skip'
  url.js                 canonicalizeUrl, canonicalPageKey, urlInfo   (shared with runtime)
  patterns.js            compiled matcher cache
  content-type.js        resource type + content-kind classification
  attributes.js          single URL-bearing-attribute registry
  references.js          URL -> local/remote resolution during rewriting
  paths.js               deterministic path allocation
  manifest.js            manifest assembly
  runtime/generate.js    emits the client runtime from the shared url.js
```

`guards.js` is the single place correctness is defined and defended: resolve uses it, capture uses
`isRequiredLocal`, and verify uses it as the final gate.

---

## 14. Worked examples

### 14.1 Default (everything local)

```js
resolveConfig({ template: 'full' }, { url: 'https://example.com/blog/' })
// -> rules = [ ...PROTECTED, { when:{initiator:'document'}, then:'localize' },
//              { when:{}, then:'localize' } ]
```

### 14.2 Minimal

```js
resolveConfig({ preset: 'minimal' }, { url: 'https://example.com/' })
// -> rules = [ ...PROTECTED, full's rules, { when:{type:'media'}, then:'remote' },
//              { when:{type:'image'}, then:'remote' } ]
```

### 14.3 Custom point on the spectrum

```js
// media remote, images local, fonts remote, everything else local
resolveConfig({
  template: 'full',
  rules: [
    { when: { type: 'media' }, then: 'remote' },
    { when: { type: 'font'  }, then: 'remote' },
  ],
}, { url: 'https://example.com/' })
```

### 14.4 three.js from a fast CDN mirror

```js
resolveConfig({
  template: 'full',
  replace: [
    { match: 'https://site.com/vendor/three.min.js',
      with:  'https://cdn.jsdelivr.net/npm/three@0.160.0/build/three.min.js' },
  ],
}, { url: 'https://site.com/' })
// scripts are local in `full` -> three.js is fetched from jsDelivr and served locally
```

### 14.5 Ignore pages, drop analytics

```js
resolveConfig({
  template: 'full',
  pages: { ignore: ['/admin/**'] },
  rules: [ { when: { host: ['www.google-analytics.com'] }, then: 'drop' } ],
}, { url: 'https://example.com/' })
```

### 14.6 Rejected: breaks correctness

```js
resolveConfig({
  template: 'full',
  rules: [ { when: { initiator: 'document' }, then: 'remote' } ],
}, { url: 'https://example.com/' })
// -> RuleValidationError: documents must stay local (S1)
```

---

## 15. Error model

All rule/config problems raise `RuleValidationError` with a stable code and an actionable message.

| Code | Cause |
|---|---|
| `RULE_SCHEMA_INVALID` | document fails JSON Schema |
| `RULE_PROTECTED_OVERRIDE` | attempt to remove/override a protected rule |
| `RULE_UNSAFE_LOCAL` | a protected fact is classified non-local (S1/S2) |
| `RULE_SEED_FOREIGN_ORIGIN` | seed not on the input origin (S3) |
| `RULE_REPLACE_CYCLE` | replacement chain loops (S4) |
| `RULE_REPLACE_TARGET_INVALID` | `with` is neither a cloud URL nor a local URI (S5) |
| `RULE_UNKNOWN_TEMPLATE` | `template`/`extends` references an unknown template |

Build-time failures use `BuildError`; capture failures are classified fatal vs degradable per S6.

---

## 16. Non-goals (deferred)

- Content synthesis/patching (`body`) and project-file vendoring (`file`) inside `replace`.
- Serve-from-capture-log without a browser re-crawl.
- Form submission, authentication, and cookie/session capture.
- Runtime service-worker–based request interception.

---

## 17. Open questions

1. Should `then` accept an array of effects, or is one effect per rule final? (Current: one.)
2. Should `transforms` be folded into the same rule form as a seventh effect (`transform`)?
3. Template namespacing/versioning for third-party template packages.
