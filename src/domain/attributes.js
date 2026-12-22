/**
 * The single registry of URL-bearing HTML attributes.
 *
 * Previously this list was duplicated across rewrite, extraction and validation,
 * which made it easy for the passes to drift apart. Every pass now derives from
 * this registry.
 *
 * kind:
 *   - 'asset'  : a single URL reference
 *   - 'srcset' : a comma-separated candidate list
 *   - 'frame'  : a nested-document reference (resolved like a page link)
 * formOnly: true — rewritten and validated, but not followed during extraction.
 */
export const URL_ATTRIBUTES = [
  { selector: 'script[src]', attr: 'src', kind: 'asset' },
  { selector: 'link[href]', attr: 'href', kind: 'asset' },
  { selector: 'img[src]', attr: 'src', kind: 'asset' },
  { selector: 'img[srcset]', attr: 'srcset', kind: 'srcset' },
  { selector: '[data-src]', attr: 'data-src', kind: 'asset' },
  { selector: '[data-srcset]', attr: 'data-srcset', kind: 'srcset' },
  { selector: 'source[src]', attr: 'src', kind: 'asset' },
  { selector: 'source[srcset]', attr: 'srcset', kind: 'srcset' },
  { selector: 'video[src]', attr: 'src', kind: 'asset' },
  { selector: 'video[poster]', attr: 'poster', kind: 'asset' },
  { selector: 'audio[src]', attr: 'src', kind: 'asset' },
  { selector: 'track[src]', attr: 'src', kind: 'asset' },
  { selector: 'iframe[src]', attr: 'src', kind: 'frame' },
  { selector: 'frame[src]', attr: 'src', kind: 'frame' },
  { selector: 'embed[src]', attr: 'src', kind: 'asset' },
  { selector: 'object[data]', attr: 'data', kind: 'asset' },
  { selector: 'input[type="image"][src]', attr: 'src', kind: 'asset' },
  { selector: '[data-bg]', attr: 'data-bg', kind: 'asset' },
  { selector: '[data-cover]', attr: 'data-cover', kind: 'asset' },
  { selector: '[data-image]', attr: 'data-image', kind: 'asset' },
  { selector: '[data-lazy-src]', attr: 'data-lazy-src', kind: 'asset' },
  { selector: '[data-lazy-srcset]', attr: 'data-lazy-srcset', kind: 'srcset' },
  { selector: 'form[action]', attr: 'action', kind: 'asset', formOnly: true },
];

/** Attributes rewritten in HTML (all of them). */
export const REWRITE_ATTRIBUTES = URL_ATTRIBUTES;

/** Attributes whose URLs are followed during link discovery. */
export const EXTRACT_ATTRIBUTES = URL_ATTRIBUTES.filter((entry) => !entry.formOnly);
