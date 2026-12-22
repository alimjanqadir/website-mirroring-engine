/**
 * A **port** is a named contract an adapter must satisfy. Ports live on the domain
 * side of the boundary; adapters implement them over concrete technology
 * (Playwright, `node:fs`, cheerio, …).
 *
 * `definePort` gives each port a stable name plus a lightweight runtime check, so a
 * mis-wired dependency fails fast and with a clear message instead of failing deep
 * inside a capture or build step.
 */
export function definePort(name, methods, { description } = {}) {
  return {
    name,
    methods: [...methods],
    description,
    assert(value) {
      if (!value || typeof value !== 'object') {
        throw new TypeError(
          `port ${name} must be an object, received ${value === null ? 'null' : typeof value}`
        );
      }
      for (const method of methods) {
        if (typeof value[method] !== 'function') {
          throw new TypeError(`port ${name} is missing method ${method}()`);
        }
      }
      return value;
    },
  };
}
