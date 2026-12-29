import { useState } from 'react'
import type { ChatOptions } from '../../shared/types.ts'
import { api } from './api.ts'
import { Notice } from './bits.tsx'

export interface Attempt {
  /** Only the attributes that differ from the admin's own. */
  edits: Record<string, string>
  /** What Cube receives for them, in short. */
  summary: string
}

const IDENTITY = new Set(['sub', 'email', 'name'])
const shown = (v: unknown) => (Array.isArray(v) ? v.join(', ') || 'none' : typeof v === 'object' ? JSON.stringify(v) : String(v))
const summarize = (context: Record<string, unknown>) =>
  Object.entries(context).filter(([k]) => !IDENTITY.has(k)).sort(([a], [b]) => Number(b === 'groups') - Number(a === 'groups')).map(([k, v]) => `${k} ${shown(v)}`).join(', ')

/** Lets an admin ask as if the sign-in had sent other values. Their own account and the other pages stay as they are. */
export function TryAttributes({ provider, attributes, attempt, onUse, onClose }: {
  provider: string; attributes: NonNullable<ChatOptions['attributes']>; attempt: Attempt | null; onUse: (a: Attempt | null) => void; onClose: () => void
}) {
  const [values, setValues] = useState(() => Object.fromEntries(attributes.map(a => [a.name, attempt?.edits[a.name] ?? a.value])))
  const [problem, setProblem] = useState('')
  const [busy, setBusy] = useState(false)
  const edits = Object.fromEntries(attributes.filter(a => values[a.name]!.trim() !== a.value).map(a => [a.name, values[a.name]!.trim()]))
  const same = !Object.keys(edits).length

  const use = async () => {
    if (same) return onUse(null)
    setBusy(true)
    setProblem('')
    try { onUse({ edits, summary: summarize((await api.tryAccess(edits)).context) }) } catch (err) { setProblem((err as Error).message) }
    setBusy(false)
  }
  return (
    <form className="try" aria-label="Try other attributes" onSubmit={e => { e.preventDefault(); void use() }}>
      <p>Ask as if {provider} had sent these values for you. Your access is decided from them as at a real sign-in. Only this chat changes.</p>
      <div className="try-fields">
        {attributes.map(({ name, value, suggestions }) => {
          const set = (v: string) => setValues(all => ({ ...all, [name]: v }))
          return (
            <label key={name} data-changed={name in edits || undefined}><span>{name}</span>
              {suggestions.length
                ? <select value={values[name]} onChange={e => set(e.target.value)}>
                  {[...new Set([value, ...suggestions, ''])].map(v => <option key={v} value={v}>{v || 'not sent'}</option>)}
                </select>
                : <input value={values[name]} placeholder="not sent" onChange={e => set(e.target.value)} />}
            </label>
          )
        })}
      </div>
      {problem && <Notice tone="error" title="No access with these values">{problem}</Notice>}
      <div className="try-actions">
        <button className="primary" disabled={busy}>{busy ? 'Checking…' : same ? 'Use my own values' : 'Use these values'}</button>
        <button type="button" onClick={() => setValues(Object.fromEntries(attributes.map(a => [a.name, a.value])))} disabled={same}>Reset</button>
        <button type="button" className="quiet" onClick={onClose}>Cancel</button>
      </div>
    </form>
  )
}
