import picomatch from 'picomatch';

/**
 * URL pattern matching.
 *
 * Patterns are either `re:<regex>` or a glob (via picomatch). Compiled matchers
 * are memoized because matching runs on the hot path (every resource, every
 * rewritten reference).
 */

const globCache = new Map();
const regexCache = new Map();

function globMatcher(pattern) {
  let matcher = globCache.get(pattern);
  if (!matcher) {
    matcher = picomatch(pattern, { dot: true });
    globCache.set(pattern, matcher);
  }
  return matcher;
}

function regexMatcher(pattern) {
  let re = regexCache.get(pattern);
  if (!re) {
    re = new RegExp(pattern.slice(3));
    regexCache.set(pattern, re);
  }
  return re;
}

/**
 * Test a glob / `re:` pattern against a `urlInfo` record.
 * @param {string} pattern
 * @param {{href:string,pathWithQuery:string,pathname:string,canonical:string}|null} info
 */
export function matchUrlPattern(pattern, info) {
  if (!pattern || !info) return false;
  if (pattern.startsWith('re:')) {
    const re = regexMatcher(pattern);
    return re.test(info.href) || re.test(info.pathWithQuery) || re.test(info.pathname);
  }
  const matcher = globMatcher(pattern);
  const fullUrlPattern = pattern.includes('://') || pattern.startsWith('//');
  if (fullUrlPattern) return matcher(info.href);
  if (matcher(info.pathWithQuery) || matcher(info.pathname)) return true;
  return matcher(info.canonical);
}

/**
 * Test a glob / `re:` pattern against a plain string value (a single fact field).
 * Unlike `matchUrlPattern`, the value is matched verbatim — no URL breakdown.
 */
export function matchString(pattern, value) {
  if (typeof pattern !== 'string' || typeof value !== 'string') return false;
  if (pattern.startsWith('re:')) return regexMatcher(pattern).test(value);
  return globMatcher(pattern)(value);
}

/** Throw if `pattern` is not a usable glob / `re:` pattern. */
export function validatePattern(pattern) {
  if (typeof pattern !== 'string' || !pattern.trim()) {
    throw new Error('pattern must be a non-empty string');
  }
  if (pattern.startsWith('re:')) {
    try {
      new RegExp(pattern.slice(3));
    } catch (e) {
      throw new Error(`invalid regex pattern "${pattern}": ${e.message}`);
    }
    return;
  }
  try {
    picomatch(pattern, { dot: true });
  } catch (e) {
    throw new Error(`invalid glob pattern "${pattern}": ${e.message}`);
  }
}
