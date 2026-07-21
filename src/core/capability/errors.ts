export class CapabilityFactoryError extends Error {
  readonly statusCode: number;
  readonly code: string;
  readonly details?: unknown;

  constructor(statusCode: number, code: string, message: string, details?: unknown) {
    super(message);
    this.name = "CapabilityFactoryError";
    this.statusCode = statusCode;
    this.code = code;
    this.details = details;
  }
}
