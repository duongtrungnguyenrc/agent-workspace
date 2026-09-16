class VibeKanbanError extends Error {
  constructor(message, code = 2) {
    super(message);
    this.name = "VibeKanbanError";
    this.code = code;
  }
}

function fail(message, code = 2) {
  throw new VibeKanbanError(message, code);
}

export { VibeKanbanError, fail };
