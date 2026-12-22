import mime from 'mime-types';

/**
 * Resource type + content-kind classification.
 *
 * Pure except for the `mime-types` lookup table (a static data dependency, not
 * an I/O capability). `extname()` is a small local implementation so this module
 * avoids `node:path` and stays usable inside the generated browser runtime.
 */

export const RESOURCE_TYPES = [
  'document',
  'script',
  'stylesheet',
  'font',
  'image',
  'media',
  'fetch',
  'xhr',
  'other',
];

const IMAGE_EXT = new Set(['.png', '.jpg', '.jpeg', '.gif', '.webp', '.svg', '.ico', '.avif', '.bmp', '.tif', '.tiff']);
const FONT_EXT = new Set(['.woff', '.woff2', '.ttf', '.otf', '.eot']);
const MEDIA_EXT = new Set(['.mp4', '.webm', '.mov', '.m4v', '.mp3', '.ogg', '.wav', '.m4a', '.aac', '.flac', '.vtt', '.srt']);
const DOCUMENT_EXT = new Set(['.pdf', '.doc', '.docx', '.xls', '.xlsx', '.ppt', '.pptx']);
const SCRIPT_EXT = new Set(['.js', '.mjs', '.cjs']);
const STYLE_EXT = new Set(['.css']);

/** Minimal `path.extname` (URL/path leaf only, no platform separators). */
function extname(p) {
  const s = String(p || '');
  const slash = s.lastIndexOf('/');
  const base = slash >= 0 ? s.slice(slash + 1) : s;
  const dot = base.lastIndexOf('.');
  if (dot <= 0) return '';
  return base.slice(dot);
}

/** Lowercased MIME type without parameters (e.g. "text/html; charset=utf-8" -> "text/html"). */
export function baseContentType(contentType) {
  return String(contentType || '').split(';')[0].trim().toLowerCase();
}

/** Lowercase file extension (without the dot), or "" when there is none. */
export function extensionOf(value) {
  return extname(value).replace(/^\./, '').toLowerCase();
}

/** Lowercase file extension of a URL's path (without the dot), or "" when none. */
export function urlFileExtension(url) {
  let pathname = '';
  try {
    pathname = new URL(url).pathname;
  } catch {
    pathname = String(url).split(/[?#]/)[0];
  }
  return extensionOf(pathname);
}

// Binary/data asset extensions that are neither media nor well-known text, but are
// real site content a script may load at runtime (3D models, font metrics, buffers...).
const DATA_ASSET_EXT = new Set([
  'glb', 'gltf', 'bin', 'data', 'raw', 'json', 'ktx', 'ktx2', 'hdr', 'exr',
  'basis', 'drc', 'obj', 'fbx', 'stl', 'ply', 'wasm', 'mtl', 'spv', 'wgsl',
  'csv', 'txt', 'pdb', 'abc',
]);
// A bare MIME type ("application/json") must not be mistaken for a file path.
const MIME_LIKE = /^(application|text|image|audio|video|font|multipart|model|message|example|chemical)\/[a-z0-9.+-]+$/i;
// Trailing compression marker on a compound extension ("data.bin-gz", "data.bin.gz").
const COMPRESSED_EXT = /[-.]?(gz|br|zst|zstd|lz4|xz|bz2)$/i;

/** True when a URL/string names a binary or data asset file worth capturing. */
export function isDataAssetUrl(value) {
  const str = String(value || '');
  if (!str || MIME_LIKE.test(str)) return false;
  const ext = urlFileExtension(str);
  if (DATA_ASSET_EXT.has(ext)) return true;
  // Unwrap a compression suffix so "buffer.bin-gz" matches the "bin" data asset.
  const base = ext.replace(COMPRESSED_EXT, '');
  return base !== ext && DATA_ASSET_EXT.has(base);
}

/** Best-effort resource type from a URL's file extension. */
export function inferTypeFromUrl(url) {
  let pathname = '';
  try {
    pathname = new URL(url).pathname;
  } catch {
    pathname = String(url).split('?')[0];
  }
  const ext = extname(pathname).toLowerCase();
  if (SCRIPT_EXT.has(ext)) return 'script';
  if (STYLE_EXT.has(ext)) return 'stylesheet';
  if (FONT_EXT.has(ext)) return 'font';
  if (IMAGE_EXT.has(ext)) return 'image';
  if (MEDIA_EXT.has(ext)) return 'media';
  if (DOCUMENT_EXT.has(ext)) return 'document';
  return 'other';
}

/** Content type for a file path (by extension), with an explicit fallback. */
export function contentTypeOf(filePath, fallback = 'application/octet-stream') {
  return mime.lookup(filePath) || fallback;
}

/** File extension for a MIME type, with sensible text-family fallbacks. */
export function extensionForContentType(contentType) {
  const clean = baseContentType(contentType);
  if (!clean) return 'bin';
  const ext = mime.extension(clean);
  if (ext) return ext;
  if (clean.includes('json')) return 'json';
  if (clean.includes('html')) return 'html';
  if (clean.includes('javascript') || clean.includes('ecmascript')) return 'js';
  if (clean.includes('css')) return 'css';
  if (clean.includes('xml')) return 'xml';
  if (clean.startsWith('text/')) return 'txt';
  return 'bin';
}

export function isTextContentType(contentType) {
  const ct = baseContentType(contentType);
  return (
    ct.startsWith('text/') ||
    ct.includes('json') ||
    ct.includes('javascript') ||
    ct.includes('ecmascript') ||
    ct.includes('css') ||
    ct.includes('xml') ||
    ct.includes('svg') ||
    ct.includes('html')
  );
}

export function isHtmlContentType(contentType) {
  const ct = baseContentType(contentType);
  return ct === 'text/html' || ct === 'application/xhtml+xml';
}

export function isJsContent(filePath, contentType) {
  const ct = baseContentType(contentType);
  return SCRIPT_EXT.has(extname(filePath).toLowerCase()) || ct.includes('javascript') || ct.includes('ecmascript');
}

export function isCssContent(filePath, contentType) {
  const ct = baseContentType(contentType);
  return STYLE_EXT.has(extname(filePath).toLowerCase()) || ct.includes('css');
}

export function isJsonContent(filePath, contentType) {
  const ct = baseContentType(contentType);
  return extname(filePath).toLowerCase() === '.json' || ct.includes('json');
}
