import { useEffect, useState } from 'react'
import type { CubeAccess, MySecurity as Report } from '../../shared/types.ts'
import { api } from './api.ts'
import { Code, Notice } from './bits.tsx'

const show = (v: unknown) => (Array.isArray(v) ? v.join(', ') || 'none' : typeof v === 'object' ? JSON.stringify(v) : String(v))

const Facts = ({ of }: { of: Record<string, unknown> }) => (
  <dl>{Object.entries(of).map(([k, v]) => <div key={k}><dt>{k}</dt><dd>{v === null ? <span className="muted">not sent</span> : show(v)}</dd></div>)}</dl>
)

export const ROWS: Record<CubeAccess['rows'], string> = { all: 'All rows', filtered: 'Some rows', none: 'No rows', refused: 'Refused', unknown: 'Unknown' }

/** Follows one person's access from the sign-in to what Cube receives. */
export function MySecurity() {
  const [report, setReport] = useState<Report>()
  const [error, setError] = useState('')
  useEffect(() => { api.mySecurity().then(setReport, err => setError(err.message)) }, [])
  if (error) return <div className="security"><Notice tone="error" title="Your access did not load">{error}</Notice></div>
  if (!report) return <div className="security"><p className="muted">Loading your access…</p></div>

  const { user, opa, context, denied, provider } = report
  return (
    <div className="security">
      <h1>Your access</h1>
      {denied !== undefined && <Notice tone="error" title="You cannot use this monitor yet">{denied}</Notice>}
      <ol className="steps">
        <li><h2>{provider} sent</h2><Facts of={user} /></li>
        {opa && <li>
          <h2>OPA decided</h2>
          <Code text={JSON.stringify(opa.result, null, 2) ?? 'No answer'} />
          <details><summary>What OPA was asked</summary><Code text={JSON.stringify(opa.input, null, 2)} /></details>
        </li>}
        <li><h2>Cube receives</h2>{context ? <Facts of={context} /> : <p className="muted">{denied !== undefined ? 'Nothing, because access is denied.' : 'One shared token, the same for everyone here.'}</p>}</li>
      </ol>
    </div>
  )
}
