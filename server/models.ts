import type { ChatModel } from '../shared/types.ts'
import type { Config } from './config.ts'

/** Dollars per token. Null where LiteLLM does not know the price. */
export interface Rates { input: number | null; output: number | null; cacheRead: number | null; cacheWrite: number | null; cacheWriteHour: number | null }
export interface Usage {
  input_tokens: number; output_tokens: number
  cache_read_input_tokens?: number | null; cache_creation_input_tokens?: number | null
  cache_creation?: { ephemeral_1h_input_tokens?: number | null } | null
}

/** LiteLLM puts no price on a streamed answer, so this applies its prices to its token counts. Undefined without a price. */
export function costOf(usage: Usage, rates: Rates | undefined): number | undefined {
  if (!rates || rates.input === null || rates.output === null) return undefined
  const { input, output } = rates
  const written = usage.cache_creation_input_tokens ?? 0
  const forAnHour = Math.min(usage.cache_creation?.ephemeral_1h_input_tokens ?? 0, written)
  const cacheWrite = rates.cacheWrite ?? input
  return usage.input_tokens * input + usage.output_tokens * output + (usage.cache_read_input_tokens ?? 0) * (rates.cacheRead ?? input)
    + (written - forAnHour) * cacheWrite + forAnHour * (rates.cacheWriteHour ?? cacheWrite)
}

/** The chat models in LiteLLM's answer, the default one first. A name can stand for several deployments; the first counts. */
export function readModels(data: any[], preferred: string): Map<string, Rates> {
  const price = (v: unknown) => (typeof v === 'number' ? v : null)
  const found = new Map<string, Rates>()
  for (const { model_name: name, model_info: info } of data) {
    // Custom models have no mode. Embedding, image and audio models do.
    if (typeof name !== 'string' || found.has(name) || ![undefined, null, 'chat', 'responses'].includes(info?.mode)) continue
    found.set(name, {
      input: price(info?.input_cost_per_token), output: price(info?.output_cost_per_token),
      cacheRead: price(info?.cache_read_input_token_cost), cacheWrite: price(info?.cache_creation_input_token_cost),
      cacheWriteHour: price(info?.cache_creation_input_token_cost_above_1hr),
    })
  }
  const unknown: Rates = { input: null, output: null, cacheRead: null, cacheWrite: null, cacheWriteHour: null }
  return new Map([[preferred, found.get(preferred) ?? unknown], ...[...found].filter(([n]) => n !== preferred).sort(([a], [b]) => a.localeCompare(b))])
}

const KEEP_MS = 5 * 60_000

export function createModels(litellm: NonNullable<Config['litellm']>) {
  let kept: { until: number; models: Promise<Map<string, Rates>> } | undefined

  async function ask() {
    const res = await fetch(`${litellm.url}/model/info`, { headers: { authorization: `Bearer ${litellm.apiKey}` }, signal: AbortSignal.timeout(10_000) })
    if (!res.ok) throw new Error(`LiteLLM answered /model/info with status ${res.status}`)
    return readModels(((await res.json()) as any).data ?? [], litellm.model)
  }
  /** Without LiteLLM's list only the default model can be used, and has no price. */
  function all(): Promise<Map<string, Rates>> {
    if (kept && kept.until > Date.now()) return kept.models
    const models = ask().catch(err => {
      console.error('Reading the models failed:', err)
      if (kept?.models === models) kept = undefined
      return readModels([], litellm.model)
    })
    kept = { until: Date.now() + KEEP_MS, models }
    return models
  }
  return {
    all,
    list: async (): Promise<ChatModel[]> => [...await all()].map(([name, r]) => ({ name, inputCost: r.input, outputCost: r.output })),
  }
}
export type Models = ReturnType<typeof createModels>
