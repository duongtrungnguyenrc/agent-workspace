class SddError extends Error {
  constructor(message, code = 2) {
    super(message);
    this.name = "SddError";
    this.code = code;
  }
}

function fail(message, code = 2) {
  throw new SddError(message, code);
}

export { SddError, fail };
