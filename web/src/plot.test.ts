import { expect, it } from 'vitest'
import type { Member, QueryResult } from '../../shared/types.ts'
import { buildPanels, shapeOf } from './plot.ts'

const measure = (name: string, aggType: string): [string, Member] => [name, { name, short: name, title: name, kind: 'measure', type: 'number', aggType }]
const index = new Map([measure('n', 'count'), measure('avg', 'avg')])
const col = (name: string, type = 'string') => ({ name, title: name, type, numeric: type === 'number' })
const result = (columns: QueryResult['columns'], rows: QueryResult['rows'], truncated = false): QueryResult => ({ columns, rows, truncated })
const many = (count: number, m: string) => result([col('day', 'time'), col('school'), col(m, 'number')],
  Array.from({ length: count }, (_, i) => ({ day: '2026-01-01T00:00:00.000', school: `S${i}`, [m]: String(count - i) })))

it('folds small groups into Other only when they add up', () => {
  const [sum] = buildPanels(many(10, 'n'), { type: 'columns', layout: 'stacked' }, index)
  expect(sum!.series).toHaveLength(9)
  expect(sum!.data).toEqual([expect.objectContaining({ at: '2026-01-01', s0: 10, s7: 3, other: 2 + 1 })])
  const [avg] = buildPanels(many(10, 'avg'), { type: 'columns', layout: 'stacked' }, index)
  expect(avg).toMatchObject({ layout: 'grouped', notes: [expect.stringContaining('does not add up'), expect.stringContaining('8 largest of 10')] })
  expect(avg!.series).toHaveLength(8)
})
it('makes a pie of the whole, and never of averages', () => {
  const rows = [5, 30, 1, 2, 3, 4, 6, 0].map((n, i) => ({ school: `S${i}`, n, avg: n }))
  const r = result([col('school'), col('n', 'number'), col('avg', 'number')], rows, true)
  const [pie, avg] = buildPanels(r, { type: 'pie' }, index)
  expect(pie!.data.map(d => [d.at, d.s0])).toEqual([['S1', 30], ['S6', 6], ['S0', 5], ['S5', 4], ['S4', 3], ['S3', 2], ['Other (1)', 1]])
  expect(pie!.notes).toEqual([expect.stringContaining('row limit')])
  expect(avg!.type).toBe('bars')
})
it('orders and cuts categories, but keeps time in order', () => {
  const r = result([col('grade'), col('n', 'number')], [{ grade: '10', n: 1 }, { grade: '9', n: 5 }, { grade: '11', n: 3 }])
  const ats = (o: object) => buildPanels(r, o, index)[0]!.data.map(d => d.at)
  expect(ats({})).toEqual(['10', '9', '11'])
  expect(ats({ order: 'name' })).toEqual(['9', '10', '11'])
  expect(ats({ order: 'largest', top: 2 })).toEqual(['9', '11'])
  const t = result([col('day', 'time'), col('n', 'number')], [{ day: '2026-01-02', n: 9 }, { day: '2026-01-01', n: 1 }])
  expect(buildPanels(t, { order: 'largest' }, index)[0]!.data.map(d => d.at)).toEqual(['2026-01-01', '2026-01-02'])
})
it('joins extra groupings into one series name, and lets any of them be the axis', () => {
  const r = result([col('a'), col('b'), col('c'), col('n', 'number')], [{ a: 'x', b: 'y', c: null, n: 1 }])
  expect(buildPanels(r, {}, index)[0]!.series[0]!.name).toBe('y, (empty)')
  expect(buildPanels(r, { x: 'c' }, index)[0]).toMatchObject({ data: [{ at: '(empty)' }], series: [{ name: 'x, y' }] })
})
it('puts measures in one chart, and keeps colors when one is hidden', () => {
  const r = result([col('a'), col('n', 'number'), col('avg', 'number'), col('m', 'number')], [{ a: 'x', n: 1, avg: 2, m: 3 }])
  expect(buildPanels(r, {}, index)).toHaveLength(3)
  const [p, ...others] = buildPanels(r, { together: true, hidden: ['n'] }, index)
  expect(others).toEqual([])
  expect(p!.series.map(s => s.color)).toEqual(['var(--series-2)', 'var(--series-3)'])
  expect(shapeOf(r, { hidden: ['n', 'avg', 'm'] }).shown).toHaveLength(3)
})
