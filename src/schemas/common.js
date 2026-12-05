/**
 * Shared zod building blocks for tool input/output schemas.
 *
 * Input objects are `.strict()`: NIH RePORTER silently ignores unknown
 * criteria and returns the entire database (~3 million projects), so a
 * misspelled key must be rejected here rather than passed through.
 */
import * as z from 'zod';

export const isoDate = z.iso.date().describe('Date in YYYY-MM-DD format');

export const dateRange = z
  .object({
    from_date: isoDate.optional().describe('Inclusive start date (YYYY-MM-DD)'),
    to_date: isoDate.optional().describe('Inclusive end date (YYYY-MM-DD)'),
  })
  .strict()
  .refine((r) => r.from_date || r.to_date, { message: 'Provide from_date, to_date, or both' })
  .refine((r) => !r.from_date || !r.to_date || r.from_date <= r.to_date, {
    message: 'from_date must be on or before to_date',
  });

export const nonEmptyString = z.string().trim().min(1);

export const stringList = (description, { max = 100 } = {}) =>
  z.array(nonEmptyString).min(1).max(max).describe(description);

export const fiscalYear = z.number().int().min(1985).max(2100);

export const pagination = (maxWindow, defaultLimit = 25) =>
  z
    .object({
      offset: z
        .number()
        .int()
        .min(0)
        .max(maxWindow - 1)
        .default(0)
        .describe(`Zero-based record offset. offset + limit cannot exceed ${maxWindow.toLocaleString('en-US')}.`),
      limit: z.number().int().min(1).max(500).default(defaultLimit).describe('Records per page (1-500)'),
    })
    .strict()
    .refine((p) => p.offset + p.limit <= maxWindow, {
      message: `offset + limit cannot exceed ${maxWindow.toLocaleString('en-US')} (NIH RePORTER result window). Narrow the criteria instead.`,
    });

export const pageMetaOutput = z.object({
  total: z.number().int(),
  offset: z.number().int(),
  limit: z.number().int(),
  returned: z.number().int(),
  has_more: z.boolean(),
  next_offset: z.number().int().nullable(),
  note: z.string().optional(),
});

/**
 * Wrap a structured result as an MCP CallToolResult. The JSON text block
 * keeps the result readable for clients that ignore structuredContent.
 */
export function toolResult(structured) {
  return {
    content: [{ type: 'text', text: JSON.stringify(structured, null, 2) }],
    structuredContent: structured,
  };
}
