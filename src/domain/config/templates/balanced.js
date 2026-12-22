/**
 * The `balanced` template — an explicit point between `full` and `minimal`:
 * media stays remote, images are still mirrored locally.
 */
export const balanced = Object.freeze({
  id: 'balanced',
  extends: 'full',
  rules: Object.freeze([Object.freeze({ id: 'media-remote', when: Object.freeze({ type: 'media' }), then: 'remote' })]),
});
