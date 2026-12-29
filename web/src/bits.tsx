import type { ReactNode } from 'react'
import type { Member } from '../../shared/types.ts'

const KIND_LABEL = { measure: 'Measure', dimension: 'Dimension', time: 'Time dimension', segment: 'Segment' }

/** The mark beside a member: colour for its kind, shape for its type. */
export function Glyph({ member }: { member: Pick<Member, 'kind' | 'type'> }) {
  const { kind, type } = member
  const d = kind === 'measure' ? 'M11 4H4.5L8 8l-3.500 4H11'
    : kind === 'time' ? 'M8 2.500a5.500 5.500 0 1 0 0 11 5.500 5.500 0 0 0 0-11M8 5v3.200l2 1.300'
    : kind === 'segment' ? 'M2.500 3.500h11L9.500 8.500V13l-3-1.500v-3z'
    : type === 'number' ? 'M6.500 3 5 13M11 3 9.500 13M3 6.300h10.500M2.500 9.700H13'
    : type === 'boolean' ? 'M3 8.500l3.500 3.500L13 4.500'
    : 'M3 4V3h10v1M8 3v10M6.300 13h3.400'
  return (
    <svg className={`glyph ${kind}`} viewBox="0 0 16 16" width="14" height="14" role="img" aria-label={KIND_LABEL[kind]}>
      <path d={d} fill="none" stroke="currentColor" strokeWidth="1.600" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  )
}

export const Notice = ({ tone = 'plain', title, children }: { tone?: 'plain' | 'error'; title: string; children?: ReactNode }) => (
  <div className={`notice ${tone}`} role={tone === 'error' ? 'alert' : 'status'}>
    <strong>{title}</strong>
    {children && <div>{children}</div>}
  </div>
)

/** Comments, keys and strings are enough to scan a YAML or JS model. */
export function Code({ text, numbered }: { text: string; numbered?: boolean }) {
  const lines = text.replace(/\n$/, '').split('\n')
  return (
    <pre className={numbered ? 'code numbered' : 'code'} tabIndex={0}>
      {lines.map((line, i) => {
        const m = /^(\s*(?:- )?)([\w$]+)(:)(.*)$/.exec(line)
        const comment = /^\s*(#|\/\/)/.test(line)
        return <span key={i} className="line">{comment ? <i>{line}</i> : m ? <>{m[1]}<b>{m[2]}</b>{m[3]}{m[4]}</> : line}{'\n'}</span>
      })}
    </pre>
  )
}
