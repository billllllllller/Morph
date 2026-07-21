export class RuntimeError extends Error {
  readonly statusCode: number;
  readonly code: string;
  readonly details?: unknown;

  constructor(statusCode: number, code: string, message: string, details?: unknown) {
    super(message);
    this.name = "RuntimeError";
    this.statusCode = statusCode;
    this.code = code;
    this.details = details;
  }
}

export class UnknownProviderOutcomeError extends Error {
  readonly eventId?: string;

  constructor(message: string, eventId?: string) {
    super(message);
    this.name = "UnknownProviderOutcomeError";
    this.eventId = eventId;
  }
}
