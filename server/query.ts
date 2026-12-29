import { z } from 'zod'
import type { CubeFilter } from '../shared/types.ts'

const member = z.string().regex(/^\w+(\.\w+)+$/, 'must look like Cube.member')
const filter: z.ZodType<CubeFilter> = z.lazy(() => z.strictObject({
  member: member.optional(),
  operator: z.string().optional(),
  values: z.array(z.string()).optional(),
  and: z.array(filter).optional(),
  or: z.array(filter).optional(),
}))

const base = {
  measures: z.array(member).max(50).optional(),
  dimensions: z.array(member).max(50).optional(),
  segments: z.array(member).max(20).optional(),
  timeDimensions: z.array(z.strictObject({
    dimension: member,
    granularity: z.string().optional(),
    dateRange: z.union([z.string(), z.array(z.string()).min(1).max(2)]).optional(),
  })).max(5).optional(),
  order: z.array(z.tuple([member, z.enum(['asc', 'desc'])])).max(20).optional(),
  timezone: z.string().optional(),
}

/** What the browser may ask for. Anything else Cube accepts is rejected here. */
export const querySchema = z.strictObject({
  ...base,
  filters: z.array(filter).max(50).optional(),
  limit: z.number().int().min(1).max(10_000).default(1000),
})

/** What the assistant may ask for: no nested filters, fewer rows. */
export const chatQuerySchema = z.object({
  measures: base.measures.describe('Measure names, e.g. ["Orders.count"]'),
  dimensions: base.dimensions.describe('Dimension names to group by'),
  segments: base.segments,
  timeDimensions: z.array(z.object({
    dimension: member,
    granularity: z.enum(['day', 'week', 'month', 'quarter', 'year']).optional(),
    dateRange: z.array(z.string()).optional().describe('[start, end] as YYYY-MM-DD'),
  })).optional(),
  filters: z.array(z.object({
    member,
    operator: z.enum(['equals', 'notEquals', 'contains', 'notContains', 'gt', 'gte', 'lt', 'lte', 'set', 'notSet']),
    values: z.array(z.string()).optional().describe('Omit for set and notSet'),
  })).optional(),
  order: z.array(z.object({ member, direction: z.enum(['asc', 'desc']) })).optional(),
  limit: z.number().int().min(1).max(200).default(50),
})
