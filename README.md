# website-mirroring-engine

The **Website Mirroring Engine** is a site-independent JavaScript library and CLI that mirrors a site from a URL plus a rule script into a portable offline folder. The exported folder is served by any simple HTTP static server and includes an embedded runtime that serves captured API/XHR responses, repairs dynamic DOM URLs and keeps interactions working.

## Requirements

- Node.js >= 20
- A Chromium executable for `playwright-core` (set `MIRROR_CHROMIUM_EXECUTABLE`, or install browsers for Playwright)

## CLI

```bash
npm install
node bin/site-mirror.js https://example.com/ --out mirror-out
node bin/site-mirror.js https://example.com/ --preset minimal --out mirror-minimal
node bin/site-mirror.js https://example.com/ --rules rules.mjs --out mirror-custom
node bin/site-mirror.js https://example.com/ --preset minimal --out mirror-out --base-path /sub/ --json
```

`--preset` accepts `full` (default) or `minimal`; `--preset` and `--rules` are mutually exclusive.

The output contains the mirrored pages, assets, `_mirror/runtime.js` and `_mirror/manifest.json`. JS bundles are also scanned for same-origin API endpoint hints, recorded in `manifest.apiEndpoints`.

### Incremental sync

Use the same cache directory on the first and subsequent runs:

```bash
node bin/site-mirror.js https://recomplauncher.com/ --rules recomplauncher.rules.json --out mirror-out --cache-dir ../recomplauncher-cache
```

`--cache-dir` (`cacheDir` in the API) stores raw HTTP responses outside the
published folder. Fresh GETs with explicit `max-age` can be reused without a
request. After expiry the crawler sends `If-None-Match` / `If-Modified-Since`
when available; a `304` reuses the cached bytes. A stale response without a
validator must be downloaded to detect changes. Non-GET, credentialed, private,
`no-store` and partial responses are not persisted. The current crawl still
discovers pages and rebuilds the output, so removed catalog IDs disappear from
the replay bundles. The cache is disposable and is not an offline source of truth.

RecompLauncher's rules discover replay IDs from the captured catalog, for example
`"discover": {"catalog": {"url": "/pc-catalog-web.json", "collection": "apps", "field": "id"}}`.
An optional `whenTruthy` field selects entries with a truthy property. Missing
catalogs or failed replay transfers fail the build; a real `404` or `410` is
replayed with its status. A replay family can also declare an application-level
error, e.g. `"expectedError": {"status": 503, "jsonFields": {"ok": false}}`.
Only a JSON response with that status and all specified top-level field values
qualifies. Its status and payload are replayed locally, and the manifest records
a warning. Network errors and unexpected server errors still fail the build.
`pages.skipRemoteMedia` avoids fetching remote-policy
images and media during capture; their URLs in the mirror still need internet
access. Scripts, same-origin styles and hydration data remain local.
After a successful build, `_mirror/manifest.json` lists each replay bundle, its
entry count, size, and number of origin `404`/`410` responses. These counts are
separate from the ordinary browser-observed `xhr` count.

## Rule script

Rules can be a `.mjs`/`.js` module (`export default {...}`) or `.json`.

```js
export default {
  name: 'my-profile',
  preset: 'full',               // 'full' | 'minimal' | 'custom'
  pages: {
    seeds: ['/'],               // same-origin seed paths (default: input URL path)
    followLinks: true,
    include: [],                // globs / re: regex
    exclude: [],
    maxPages: 100,
    maxDepth: 4,
    scroll: true,
    settleMs: 500,
    timeoutMs: 120000,
    sitemap: false,
    exploreLinks: false,        // click allowed internal links to capture client-only XHR
    maxClickLinks: 20,          // cap click attempts across the build
  },
  resources: {                  // for preset 'custom' (per resource type)
    document: 'local',
    fetch: 'local',
    xhr: 'local',
    script: 'local',
    stylesheet: 'local',
    font: 'local',
    image: 'remote',
    media: 'remote',
    other: 'local',
  },
  rules: [                      // ordered per-URL overrides
    { match: '**/app.js', type: 'script', action: 'local' },
  ],
  replace: [                    // URL / body / file replacements
    { match: '/old.js', with: '/new.js' },
    { match: 're:^https://fonts\\.googleapis\\.com/', with: { url: 'https://fonts.bunny.net/css?family=open-sans' } },
    { match: '/api/status', with: { body: '{"ok":true}', contentType: 'application/json' } },
    { match: '/broken.css', with: { file: './patch.css', contentType: 'text/css' } },
  ],
  transforms: [                 // regex content transforms with parse validation
    { match: '/', resourceTypes: ['document'], find: 'old text', replace: 'new text' },
  ],
  restoreOriginHostname: {      // opt-in: restore the captured origin hostname in scripts that gate on it
    scripts: ['re:^https://example\\.com/assets/app\\.js(?:\\?|$)'], // external scripts, by original captured URL
    inlinePages: ['re:^https://example\\.com/'],                     // pages whose inline scripts may read it
  },
  limits: { maxFileBytes: 0, maxTotalBytes: 0 }, // optional storage limits
};
```

Presets:

- `full` — everything is captured locally (pages, scripts, styles, fonts, images, media, API/XHR data, other).
- `minimal` — documents, scripts, styles, fonts, API/XHR data and other stay local; images and media stay on the original origin.
- `custom` — per-type `resources` policies plus ordered URL `rules`.

Safety/correctness constraints:

- `document`, `fetch` and `xhr` are always local to avoid cross-origin CORS breakage.
- Unknown keys, invalid patterns, conflicting presets, replacement cycles, missing replacement files and unsafe references are rejected.
- Every build is validated before commit: missing local files and external references under a local policy fail the build.

### `restoreOriginHostname` (opt-in)

`location.hostname` is unforgeable in the browser, so a mirror served from another host
(localhost, a project page, a file server) answers it with **that** host. A site that gates a
whole client layer on `location.hostname` therefore reads false and silently skips the layer.
`restoreOriginHostname` replaces supported reads with the captured origin hostname as a literal.

- Omitted or empty ⇒ **disabled**: no hostname rewrite happens for any site.
- `scripts` — globs / `re:` patterns matched against each external script's **original captured
  URL** (not its output filename); `inlinePages` — patterns matched against the page URL, for
  executable inline `<script>` bodies on those pages.

Only conservative, static *reads* are restored: `location.hostname` and
`{window,self,document,globalThis}.location.hostname`, in a value position. Assignments, updates,
`delete`, `for…in`/`for…of` targets, destructuring targets and any read on a name bound anywhere in
the same script (a parameter, declaration, import or catch/destructuring binding) are left alone,
as are JSON scripts and markup. A missed restoration is safe; a wrong edit is not.

## Library

```js
import { mirrorSite } from 'website-mirroring-engine';

const manifest = await mirrorSite({
  url: 'https://example.com/',
  rules: { preset: 'full' },
  outDir: 'mirror-out',
});
```

## Tests

```bash
npm run test:unit         # pure-function unit tests (no browser)
npm run test:integration  # capture-log -> folder integration tests (no browser)
npm run test:sync         # cold/warm sync and offline replay (local HTTP fixture + Chromium)
npm test                  # Playwright end-to-end acceptance tests (needs Chromium)
npm run test:e2e:full     # end-to-end, full preset only
npm run test:e2e:minimal  # end-to-end, minimal preset only
```

The end-to-end suite mirrors small static sites, exercises the rule matrix from heaviest to cheapest,
and verifies online vs offline DOM, styles, interpolation and screenshots.
