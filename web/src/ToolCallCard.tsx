import type { CubeQuery, ToolCall } from '../../shared/types.ts'
import { Code } from './bits.tsx'
import { membersOf } from './query.ts'

/** 940 ms, 4.2 s, 1 min 5 s */
export function duration(ms: number): string {
  if (ms < 1000) return `${Math.round(ms)} ms`
  if (ms < 59_950) return `${(ms / 1000).toFixed(1)} s`
  const s = Math.round(ms / 1000)
  return `${Math.floor(s / 60)} min ${s % 60} s`
}

const pretty = (text: string) => { try { return JSON.stringify(JSON.parse(text), null, 2) } catch { return text } }

/** A lone text, such as a GraphQL query, reads better with its line breaks than as JSON. */
const inputText = (input: unknown) => {
  const values = typeof input === 'object' && input ? Object.values(input) : []
  return values.length === 1 && typeof values[0] === 'string' ? values[0] : JSON.stringify(input, null, 2) ?? ''
}

/** One tool call, closed until someone wants to see what went in and came out. */
export function ToolCallCard({ call, running, openQuery, ownAccess }: { call: ToolCall; running: boolean; openQuery: (q: CubeQuery) => void; ownAccess: boolean }) {
  const { name, input, output, error, ms, query, rowCount } = call
  const members = query && [...new Set(membersOf(query))].join(', ')
  const state = ms !== undefined ? duration(ms) : running ? 'Running…' : 'Stopped'
  return (
    <div className="tool">
      <details>
        <summary>
          <span><span className="tool-name">{name}</span>{members && ` ${members}`}</span>
          <small>{error !== undefined && <b>Failed</b>}{rowCount !== undefined && `${rowCount} ${rowCount === 1 ? 'row' : 'rows'}`} <span>{state}</span></small>
        </summary>
        <div className="tool-body">
          <h3>Input</h3>
          <Code text={inputText(input)} />
          {(error ?? output) !== undefined && <>
            <h3>{error !== undefined ? 'Error' : 'Output'}</h3>
            <Code text={error ?? (pretty(output!) || 'Nothing')} />
          </>}
        </div>
      </details>
      {query && <button title={ownAccess ? 'Explore runs it with your own access, so rows can differ' : undefined} onClick={() => openQuery(query)}>{ownAccess ? 'Explore as myself' : 'Open in Explore'}</button>}
    </div>
  )
}
