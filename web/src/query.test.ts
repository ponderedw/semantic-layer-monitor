import { expect, it } from 'vitest'
import type { Member, Model } from '../../shared/types.ts'
import { add, hiddenSorts, joinAdvice, moveBefore, reachable, remove, toRequest } from './query.ts'

const m = (name: string, kind: Member['kind'], type = 'string'): Member => ({ name, short: name.split('.')[1]!, title: name, kind, type })

it('puts members on the shelves that take them', () => {
  let q = add({}, 'measures', m('A.count', 'measure', 'number'))
  q = add(q, 'measures', m('A.name', 'dimension'))
  q = add(q, 'group', m('A.day', 'time', 'time'))
  q = add(q, 'filters', m('A.active', 'segment'))
  expect(q).toEqual({ measures: ['A.count'], timeDimensions: [{ dimension: 'A.day', granularity: 'month' }], segments: ['A.active'] })
})
it('leaves half-written filters out of the request', () => {
  const q = { measures: ['A.count'], filters: [{ member: 'A.x', operator: 'equals', values: [] }, { member: 'A.y', operator: 'set', values: ['old'] }] }
  expect(toRequest(q, { cubes: [], links: [] })).toEqual({ limit: 1000, measures: ['A.count'], filters: [{ member: 'A.y', operator: 'set' }] })
})
it('drops the sort along with its member', () => {
  expect(remove({ measures: ['A.count'], order: [['A.count', 'asc']] }, 'A.count')).toMatchObject({ measures: [], order: [] })
})
it('reorders in both directions', () => {
  expect(moveBefore(['a', 'b', 'c'], 'c', 'a')).toEqual(['c', 'a', 'b'])
  expect(moveBefore(['a', 'b', 'c'], 'a', 'c')).toEqual(['b', 'c', 'a'])
})
it('finds cubes that join to the query', () => {
  const link = (from: string, to: string, kind: 'join' | 'view' = 'join') => ({ id: from + to, kind, from, to, columns: [] })
  const model: Model = { cubes: [], links: [link('A', 'B'), link('C', 'B'), link('V', 'D', 'view')] }
  expect(reachable(model, {})).toBeNull()
  expect(reachable(model, { measures: ['A.count'] })).toEqual(new Set(['A', 'B', 'C']))
  expect(reachable(model, { measures: ['V.count'] })).toEqual(new Set(['V']))
})
it('names the cube that connects two others', () => {
  const link = (from: string, to: string) => ({ id: from + to, kind: 'join' as const, from, to, columns: [] })
  const cube = (name: string) => ({ name, title: name, type: 'cube' as const, members: [] })
  const model: Model = { cubes: ['Orders', 'Products', 'Customers', 'Items', 'Alone'].map(cube), links: [link('Orders', 'Products'), link('Orders', 'Customers'), link('Items', 'Orders')] }
  const error = "Can't find join path to join 'Products', 'Customers'"
  const q = { measures: ['Products.count', 'Customers.count'] }
  expect(joinAdvice(model, q, error)).toBe('Products and Customers are not joined to each other, but Orders joins to both. Add a measure from Orders to connect them.')
  expect(joinAdvice(model, { measures: ['Products.count', 'Alone.count'] }, error)).toMatch(/^No joins you can see connect Products and Alone/)
  expect(joinAdvice(model, q, 'Other problem')).toBeNull()
})
it('drops a leftover sort by a cube that cannot join, and shows one that can', () => {
  const model: Model = { cubes: [], links: [{ id: 'j', kind: 'join', from: 'A', to: 'B', columns: [] }] }
  const q = (by: string) => ({ measures: ['A.count'], order: [[by, 'desc']] as [string, 'desc'][] })
  expect(toRequest(q('Other.total'), model)).toEqual({ limit: 1000, measures: ['A.count'] })
  expect(toRequest(q('B.total'), model).order).toEqual([['B.total', 'desc']])
  expect(hiddenSorts(q('B.total'))).toHaveLength(1)
  expect(hiddenSorts(q('A.count'))).toEqual([])
})
it('gives no join advice about a single cube, and counts the sort', () => {
  const error = "Can't find join path to join 'A', 'B'"
  expect(joinAdvice({ cubes: [], links: [] }, { measures: ['A.count'] }, error)).toBeNull()
  expect(joinAdvice({ cubes: [], links: [] }, { measures: ['A.count'], order: [['B.total', 'desc']] }, error)).toMatch(/connect A and B/)
})
