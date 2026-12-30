export class FeatherWAError extends Error {
  public readonly code: string;
  public readonly statusCode: number;
  public readonly details?: Record<string, unknown>;

  constructor(message: string, code: string, statusCode = 500, details?: Record<string, unknown>) {
    super(message);
    this.name = new.target.name;
    this.code = code;
    this.statusCode = statusCode;
    if (details !== undefined) {
      this.details = details;
    }
  }
}

export class ValidationError extends FeatherWAError {
  constructor(message: string, details?: Record<string, unknown>) {
    super(message, 'VALIDATION_ERROR', 400, details);
  }
}

export class AuthenticationError extends FeatherWAError {
  constructor(message = 'Authentication required') {
    super(message, 'AUTHENTICATION_ERROR', 401);
  }
}

export class SessionOwnershipError extends FeatherWAError {
  constructor(sessionId: string) {
    super(`Access denied for session "${sessionId}"`, 'SESSION_OWNERSHIP_ERROR', 403, {
      sessionId,
    });
  }
}

export class SessionNotFoundError extends FeatherWAError {
  constructor(sessionId: string) {
    super(`Session "${sessionId}" not found`, 'SESSION_NOT_FOUND', 404, { sessionId });
  }
}

export class SessionAlreadyExistsError extends FeatherWAError {
  constructor(sessionId: string) {
    super(`Session "${sessionId}" already exists`, 'SESSION_ALREADY_EXISTS', 409, { sessionId });
  }
}

export class InvalidStateTransitionError extends FeatherWAError {
  constructor(sessionId: string, from: string, to: string) {
    super(
      `Invalid state transition for session "${sessionId}": ${from} -> ${to}`,
      'INVALID_STATE_TRANSITION',
      409,
      { sessionId, from, to },
    );
  }
}

export class ConcurrencyError extends FeatherWAError {
  constructor(message: string, details?: Record<string, unknown>) {
    super(message, 'CONCURRENCY_ERROR', 409, details);
  }
}

export class RateLimitError extends FeatherWAError {
  constructor(message = 'Rate limit or queue capacity exceeded') {
    super(message, 'RATE_LIMIT_ERROR', 429);
  }
}

export class ProviderError extends FeatherWAError {
  constructor(message: string, details?: Record<string, unknown>) {
    super(message, 'PROVIDER_ERROR', 502, details);
  }
}

export class HumanApprovalError extends FeatherWAError {
  constructor(
    message: string,
    code:
      | 'HUMAN_APPROVAL_REQUIRED'
      | 'HUMAN_APPROVAL_INVALID'
      | 'HUMAN_APPROVAL_EXPIRED'
      | 'HUMAN_APPROVAL_REPLAYED' = 'HUMAN_APPROVAL_REQUIRED',
    statusCode = 403,
    details?: Record<string, unknown>,
  ) {
    super(message, code, statusCode, details);
  }
}
