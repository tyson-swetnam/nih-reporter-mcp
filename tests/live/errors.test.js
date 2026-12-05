/**
 * LIVE: mapping of real NIH RePORTER error responses.
 *
 *  - A text query that passes client validation but that the API cannot parse
 *    (unbalanced parenthesis / quote with operator "advanced") -> HTTP 500
 *    -> API_ERROR tool error, NOT retried.
 *  - An unsupported sort_field -> HTTP 500 -> API_ERROR, NOT retried.
 *  - A bad search_field -> HTTP 400 with an HTML-escaped JSON array body ->
 *    INVALID_PARAMS with the unescaped message.
 */
import { describe, expect, it } from 'vitest';
import { ErrorCodes, NIHReporterError } from '../../src/utils/errors.js';
import { NM_2024, callToolError, reporter, requestCounts, useLiveSuite } from './helpers.js';

useLiveSuite('errors');

async function rejectionOf(promise) {
  try {
    await promise;
  } catch (error) {
    return error;
  }
  throw new Error('expected the request to fail');
}

describe('RePORTER errors through the MCP tool', () => {
  it('unparseable advanced text query -> API_ERROR (HTTP 500), one request, no retry', async () => {
    const before = requestCounts.reporter;
    const err = await callToolError('search_awards', {
      criteria: { ...NM_2024, text_search: { query: '(depression AND', operator: 'advanced' } },
      pagination: { offset: 0, limit: 1 },
    });
    expect(err.code).toBe(ErrorCodes.API_ERROR);
    expect(err.status).toBe(500);
    expect(err.retryable).toBe(false);
    expect(err.message).toMatch(/HTTP 500/);
    expect(err.message).toMatch(/unexpected error/i);
    expect(requestCounts.reporter - before).toBe(1);
  });
});

describe('RePORTER errors from ReporterClient', () => {
  it('unsupported sort_field (project_title) -> API_ERROR 500, not retried', async () => {
    const before = requestCounts.reporter;
    const error = await rejectionOf(
      reporter.searchProjects({ criteria: NM_2024, offset: 0, limit: 1, sort_field: 'project_title', sort_order: 'asc' }),
    );
    expect(error).toBeInstanceOf(NIHReporterError);
    expect(error).toMatchObject({ code: ErrorCodes.API_ERROR, status: 500, retryable: false });
    expect(requestCounts.reporter - before).toBe(1);
  });

  it('invalid search_field -> INVALID_PARAMS 400 with the unescaped API message', async () => {
    const before = requestCounts.reporter;
    const error = await rejectionOf(
      reporter.searchProjects({
        criteria: { ...NM_2024, advanced_text_search: { operator: 'and', search_field: 'title', search_text: 'depression' } },
        offset: 0,
        limit: 1,
      }),
    );
    expect(error).toMatchObject({ code: ErrorCodes.INVALID_PARAMS, status: 400, retryable: false });
    expect(error.message).toMatch(/Field value must be one of/i);
    expect(error.message).not.toMatch(/&(quot|#39|amp|lt|gt);/);
    expect(error.details.detail).toMatch(/PROJECTTITLE/);
    expect(requestCounts.reporter - before).toBe(1);
  });
});
