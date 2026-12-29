import { Fragment, useEffect, useMemo, useRef, useState } from 'react'
import Markdown from 'react-markdown'
import remarkGfm from 'remark-gfm'
import type { ChatEvent, ChatModel, ChatOptions, ChatUsage, CubeQuery, Me, Model, ToolCall } from '../../shared/types.ts'
import { api } from './api.ts'
import { Notice } from './bits.tsx'
import { duration, ToolCallCard } from './ToolCallCard.tsx'
import { TryAttributes, type Attempt } from './TryAttributes.tsx'

type Part = { type: 'text'; text: string } | ToolCall | Extract<ChatEvent, { type: 'error' }>
interface Turn {
  from: 'you' | 'assistant'; parts: Part[]
  /** The assistant knows nothing of what is above it. */
  fresh?: boolean
  usage?: ChatUsage
  /** The attributes an admin tried, in short. */
  as?: string
}

function append(turns: Turn[], e: ChatEvent): Turn[] {
  if (e.type === 'conversation' || e.type === 'done') return turns
  const turn = turns.at(-1)!
  if (e.type === 'usage') return [...turns.slice(0, -1), { ...turn, usage: e }]
  const last = turn.parts.at(-1)
  const parts = e.type === 'text' && last?.type === 'text' ? [...turn.parts.slice(0, -1), { type: 'text' as const, text: last.text + e.text }]
    : e.type === 'text' && !e.text.trim() ? turn.parts
    : e.type === 'tool' && turn.parts.some(p => p.type === 'tool' && p.id === e.id) ? turn.parts.map(p => (p.type === 'tool' && p.id === e.id ? e : p))
    : [...turn.parts, e]
  return [...turns.slice(0, -1), { ...turn, parts }]
}

const dollars = (n: number) => `$${n === 0 || n >= 1 ? n.toFixed(2) : n >= 0.01 ? n.toFixed(3) : n.toPrecision(2)}`
const perMillion = (n: number) => `$${Number((n * 1e6).toFixed(2))}`
const modelLabel = (m: ChatModel) => (m.inputCost === null || m.outputCost === null ? m.name : `${m.name} (${perMillion(m.inputCost)} in, ${perMillion(m.outputCost)} out)`)

const REMEMBERED = 'slm-chat-model'

export function Ask({ model, me, openQuery }: { model: Model; me: Me; openQuery: (q: CubeQuery) => void }) {
  const [turns, setTurns] = useState<Turn[]>([])
  const [id, setId] = useState<string>()
  const [text, setText] = useState('')
  const [busy, setBusy] = useState(false)
  const [options, setOptions] = useState<ChatOptions>()
  const [chosen, setChosen] = useState(() => localStorage.getItem(REMEMBERED) ?? '')
  const [attempt, setAttempt] = useState<Attempt | null>(null)
  const [trying, setTrying] = useState(false)
  const abort = useRef<AbortController>(null)
  const end = useRef<HTMLDivElement>(null)
  useEffect(() => { end.current?.scrollIntoView({ block: 'end' }) }, [turns])
  // Without the options the default model still answers.
  useEffect(() => { if (me.chat) api.chatOptions().then(setOptions, () => {}) }, [me.chat])
  const modelName = options?.models.some(m => m.name === chosen) ? chosen : options?.defaultModel

  const examples = useMemo(() => {
    const c = model.cubes.find(x => x.members.some(m => m.kind === 'measure') && x.members.some(m => m.kind === 'dimension' && !m.primaryKey))
    const measure = c?.members.find(m => m.kind === 'measure'), by = c?.members.find(m => m.kind === 'dimension' && !m.primaryKey)
    return ['What can I ask about?', ...(c && measure && by ? [`Show ${c.name} ${measure.title.toLowerCase()} by ${by.title.toLowerCase()}`] : []), 'How do the cubes connect to each other?']
  }, [model])

  if (!me.chat) return <div className="center"><Notice title="The assistant is off">Connect the monitor to LiteLLM with LITELLM_URL, LITELLM_TOKEN and LITELLM_MODEL, then restart it.</Notice></div>

  /** `again` starts over, so that the assistant cannot repeat its earlier answer. */
  const send = async (question: string, again = false) => {
    if (!question.trim() || busy) return
    const going = again ? undefined : id
    if (!again) setText('')
    setBusy(true)
    setId(going)
    setTurns(t => [...t, { from: 'you', parts: [{ type: 'text', text: question }], fresh: !going && t.length > 0 }, { from: 'assistant', parts: [], as: attempt?.summary }])
    const mine = abort.current = new AbortController()
    try {
      await api.chat({ id: going, text: question, model: modelName, attributes: attempt?.edits }, e => {
        if (e.type === 'conversation') setId(e.id)
        if (e.type === 'error' && e.message.includes('expired')) setId(undefined)
        setTurns(t => append(t, e))
      }, mine.signal)
    } catch (err) {
      setTurns(t => append(t, { type: 'error', message: mine.signal.aborted ? 'Stopped.' : (err as Error).message }))
    }
    setBusy(false)
  }

  return (
    <main className="ask">
      <div className="thread">
        {!turns.length && <div className="opening">
          <h1>Ask about your data</h1>
          <p>{me.identity === 'user' ? 'Answers come from Cube queries run as you, so they cover only the rows you can see.' : 'Answers come from Cube queries run with this monitor’s shared access.'}</p>
          <ul>{examples.map(x => <li key={x}><button onClick={() => void send(x)}>{x}</button></li>)}</ul>
        </div>}
        {turns.map((t, i) => <Fragment key={i}>
          {t.fresh && <p className="fresh">New conversation</p>}
          <article className={t.from} aria-label={t.from === 'you' ? 'You' : 'Assistant'}>
            {t.parts.map((p, j) => p.type === 'text' ? (t.from === 'you' ? <p key={j}>{p.text}</p> : <Markdown key={j} remarkPlugins={[remarkGfm]}
              // An answer built from data must not be able to load remote images.
              disallowedElements={['img']}>{p.text}</Markdown>)
              : p.type === 'tool' ? <ToolCallCard key={p.id} call={p} running={busy && i === turns.length - 1} openQuery={openQuery} ownAccess={t.as !== undefined} />
              : <Notice key={j} tone="error" title={p.message} />)}
            {busy && i === turns.length - 1 && <p className="muted" role="status">Working…</p>}
            {t.from === 'assistant' && !(busy && i === turns.length - 1) && <footer>
              {t.usage && <>
                <span>{t.usage.model}</span>
                <span title="From your question to the end of the answer, tools included">{duration(t.usage.ms)}</span>
                <span title={`${t.usage.inputTokens.toLocaleString()} tokens in, ${t.usage.outputTokens.toLocaleString()} out, at LiteLLM’s prices`}>{t.usage.cost === undefined ? 'price unknown' : dollars(t.usage.cost)}</span>
              </>}
              {t.as && <span>as {t.as}</span>}
              <button className="link" disabled={busy} title="In a new conversation, with the model and attributes set below" onClick={() => {
                const asked = turns[i - 1]?.parts[0]
                if (asked?.type === 'text') void send(asked.text, true)
              }}>Ask again</button>
            </footer>}
          </article>
        </Fragment>)}
        <div ref={end} />
      </div>
      {trying && options?.attributes && <TryAttributes provider={me.provider} attributes={options.attributes} attempt={attempt} onClose={() => setTrying(false)}
        onUse={a => { setAttempt(a); setTrying(false); setId(undefined) }} />}
      {attempt && !trying && <div className="trying" role="status">
        <p><strong>Trying other attributes.</strong> Cube receives {attempt.summary}.</p>
        <button disabled={busy} onClick={() => { setAttempt(null); setId(undefined) }}>Back to my own</button>
      </div>}
      <form className="composer" onSubmit={e => { e.preventDefault(); void send(text) }}>
        <textarea aria-label="Your question" placeholder="Ask a question" rows={2} value={text} onChange={e => setText(e.target.value)}
          onKeyDown={e => { if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); void send(text) } }} />
        {busy ? <button type="button" onClick={() => abort.current?.abort()}>Stop</button> : <button className="primary" disabled={!text.trim()}>Ask</button>}
        <div className="chat-tools">
          {options && <label>Model <select aria-label="Model" value={modelName} title="Prices are per million tokens" onChange={e => { setChosen(e.target.value); localStorage.setItem(REMEMBERED, e.target.value) }}>
            {options.models.map(m => <option key={m.name} value={m.name}>{modelLabel(m)}</option>)}
          </select></label>}
          {options?.attributes && <button type="button" aria-expanded={trying} disabled={busy} onClick={() => setTrying(!trying)}>Try other attributes</button>}
          {turns.length > 0 && !busy && <button type="button" className="quiet" onClick={() => { setTurns([]); setId(undefined) }}>New conversation</button>}
        </div>
      </form>
    </main>
  )
}
