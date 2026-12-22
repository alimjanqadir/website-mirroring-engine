export class MirrorError extends Error {
  constructor(message, details = undefined) {
    super(message);
    this.name = this.constructor.name;
    if (details !== undefined) this.details = details;
  }
}

export class RuleValidationError extends MirrorError {}

export class BuildError extends MirrorError {}
