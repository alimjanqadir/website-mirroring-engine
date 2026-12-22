// Real-site profiles under E2E acceptance validation.
export const SITES = {
  webgpuSamples: {
    id: 'webgpu-samples',
    url: 'https://webgpu.github.io/webgpu-samples/',
    mirror: {
      // Full scope: the entry page plus every sample page it links to. The
      // samples are ordinary same-origin anchors, so following links captures
      // them all as pages and their iframes resolve to local copies.
      pages: {
        followLinks: true,
        // Selecting a sample makes the SPA fetch that sample's source files
        // (main.ts, *.wgsl, meshes/*.ts) to render the source viewer. Click the
        // sample links during capture so those real requests are mirrored too.
        exploreLinks: true,
        // Some samples load multi-megabyte volume data and video from the CDN.
        // Allow a generous budget so a slow-but-working link does not fail capture.
        timeoutMs: 600000,
      },
      // Google Fonts is unreachable from this network; use a reachable mirror of the same family.
      replace: [
        {
          match: 're:^https://fonts\\.googleapis\\.com/',
          with: { url: 'https://fonts.bunny.net/css?family=Inconsolata&display=swap' },
        },
      ],
    },
    onlineProxy: [
      {
        pattern: 'https://fonts.googleapis.com/**',
        url: 'https://fonts.bunny.net/css?family=Inconsolata&display=swap',
      },
    ],
    interactions: { maxActions: 12, settleMs: 700 },
  },
  pocketling: {
    id: 'pocketling',
    url: 'https://kevintngo.github.io/pocketling/',
  },
  portwatch: {
    id: 'portwatch',
    url: 'https://portwatch-vi.xyz/',
  },
};
