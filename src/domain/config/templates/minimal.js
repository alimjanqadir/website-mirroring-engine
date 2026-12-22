/**
 * The `minimal` template — `full` minus the heavy/cosmetic classes (spec §9.1).
 * Media and images stay on the origin; everything else is local.
 */
export const minimal = Object.freeze({
  id: 'minimal',
  extends: 'full',
  rules: Object.freeze([
    Object.freeze({ id: 'media-remote', when: Object.freeze({ type: 'media' }), then: 'remote' }),
    Object.freeze({ id: 'image-remote', when: Object.freeze({ type: 'image' }), then: 'remote' }),
  ]),
});
