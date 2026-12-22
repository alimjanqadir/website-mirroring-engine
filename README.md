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
npm test                  # Playwright end-to-end acceptance tests (needs Chromium)
npm run test:e2e:full     # end-to-end, full preset only
npm run test:e2e:minimal  # end-to-end, minimal preset only
```

The end-to-end suite mirrors small static sites, exercises the rule matrix from heaviest to cheapest,
and verifies online vs offline DOM, styles, interpolation and screenshots.
