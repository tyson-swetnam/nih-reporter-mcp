/**
 * Error types shared across the server.
 */

export const ErrorCodes = Object.freeze({
  INVALID_PARAMS: 'INVALID_PARAMS',
  API_ERROR: 'API_ERROR',
  RATE_LIMIT: 'RATE_LIMIT',
  TIMEOUT: 'TIMEOUT',
  NOT_FOUND: 'NOT_FOUND',
  NETWORK_ERROR: 'NETWORK_ERROR',
});

export class NIHReporterError extends Error {
  /**
   * @param {string} code - One of ErrorCodes
   * @param {string} message - Human readable message
   * @param {object} [details] - Extra structured context
   * @param {object} [options]
   * @param {boolean} [options.retryable=false]
   * @param {number} [options.status] - HTTP status, when applicable
   * @param {number} [options.retryAfterMs] - Server-requested back-off, when applicable
   */
  constructor(code, message, details = {}, { retryable = false, status, retryAfterMs } = {}) {
    super(message);
    this.name = 'NIHReporterError';
    this.code = code;
    this.details = details;
    this.retryable = retryable;
    this.status = status;
    this.retryAfterMs = retryAfterMs;
  }

  toJSON() {
    return {
      code: this.code,
      message: this.message,
      ...(this.status !== undefined ? { status: this.status } : {}),
      retryable: this.retryable,
      ...(this.details && Object.keys(this.details).length ? { details: this.details } : {}),
    };
  }
}

/**
 * Build an MCP tool error result. Tool errors are returned (not thrown) so the
 * calling model can read the message and correct its request.
 *
 * @param {unknown} error
 */
export function toolErrorResult(error) {
  const payload =
    error instanceof NIHReporterError
      ? error.toJSON()
      : { code: 'INTERNAL_ERROR', message: error instanceof Error ? error.message : String(error) };
  return {
    content: [{ type: 'text', text: JSON.stringify({ error: payload }, null, 2) }],
    isError: true,
  };
}
