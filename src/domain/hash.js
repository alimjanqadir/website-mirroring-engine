import { createHash } from 'node:crypto';

/**
 * Deterministic hashing helpers.
 *
 * `node:crypto` is a pure, deterministic capability (no fs / network / browser),
 * so it is safe to use from the domain core. Everything else in `domain/` must
 * stay free of `node:*` imports so it remains trivially unit-testable.
 */
export function sha1(value) {
  return createHash('sha1').update(value).digest('hex');
}

export function sha256(value) {
  return createHash('sha256').update(value).digest('hex');
}
