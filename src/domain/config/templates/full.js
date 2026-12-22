/**
 * The `full` template — mirror everything locally (spec §9.1).
 *
 * It declares no rules: the engine-owned `@sys/document-local`, `@sys/xhr-local`
 * and `@sys/default-local` rules already localize documents, API traffic and
 * everything else. A template is data; this one is the identity.
 */
export const full = Object.freeze({
  id: 'full',
  rules: Object.freeze([]),
});
