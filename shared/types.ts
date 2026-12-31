export type MemberKind = 'measure' | 'dimension' | 'time' | 'segment'

export interface Member {
  /** Fully qualified, e.g. `Orders.count`. */
  name: string
  short: string
  title: string
  kind: MemberKind
  type: string
  aggType?: string
  description?: string
  primaryKey?: boolean
  granularities?: string[]
  /** For view members: the cube member this one exposes. */
  source?: string
  format?: string
  /** Only sent to people allowed to read model source, as are filters. */
  sql?: string
  /** SQL conditions a measure counts within. */
  filters?: string[]
}

export interface CubeInfo {
  name: string
  title: string
  description?: string
  type: 'cube' | 'view'
  fileName?: string
  /** The query or table behind a cube. Follows the source permission. */
  sql?: string
  members: Member[]
}

export type Relationship = 'many_to_one' | 'one_to_many' | 'one_to_one'

export interface Link {
  id: string
  kind: 'join' | 'view'
  from: string
  to: string
  relationship?: Relationship
  /** Column pairs read from the join SQL. Empty when it is not a plain equality. */
  columns: { from: string; to: string }[]
  sql?: string
}

export interface Model {
  cubes: CubeInfo[]
  links: Link[]
}

export interface SourceFile {
  fileName: string
  content: string
}

export interface Sources {
  files: SourceFile[]
  /** Definitions written back from Cube's metadata, by cube name, where the file is out of reach. */
  rebuilt: Record<string, string>
}

export interface CubeFilter {
  member?: string
  operator?: string
  values?: string[]
  and?: CubeFilter[]
  or?: CubeFilter[]
}

export interface CubeQuery {
  measures?: string[]
  dimensions?: string[]
  segments?: string[]
  timeDimensions?: { dimension: string; granularity?: string; dateRange?: string | string[] }[]
  filters?: CubeFilter[]
  order?: [string, 'asc' | 'desc'][]
  limit?: number
  timezone?: string
}

export interface QueryResult {
  rows: Record<string, string | number | boolean | null>[]
  columns: { name: string; title: string; type: string; numeric: boolean }[]
  lastRefreshTime?: string
  /** Rows hit the limit, so there may be more. */
  truncated: boolean
}

export interface Me {
  user: { sub: string; email?: string; name?: string }
  /** `user`: each person's attributes are signed into Cube's token. `shared`: one fixed token. */
  identity: 'user' | 'shared'
  securityContext: Record<string, unknown> | null
  canViewSource: boolean
  /** An admin, and there is an OPA overview to show. */
  canViewSecurity: boolean
  chat: boolean
  /** The sign-in provider's name. */
  provider: string
  /** Only for admins: where the provider lets them assume another person, with {id} for that person's ID. */
  viewAsUrl?: string
  /** What to do there to become that person, and to stop. */
  assumeHint: string
  revertHint: string
  /** The admin who signed in as `user` to see what they see. */
  viewingAs?: { sub: string; name: string }
  /** Why this person may not use the monitor. */
  denied?: string
  /** They were refused before any attributes arrived, so there is nothing more to show. */
  refusedAtSignIn: boolean
}

export interface CubeAccess {
  name: string
  type: 'cube' | 'view'
  rows: 'all' | 'filtered' | 'none' | 'refused' | 'unknown'
  /** The row filter, or why Cube refused. */
  detail?: string
}

/** What each group gets from one cube or view, as Cube itself answers. */
export interface CubeRules {
  groups: {
    /** Null for someone without a group. */
    group: string | null
    rows: CubeAccess['rows']
    detail?: string
    /** Members that other groups see and this one does not. */
    hidden: string[]
  }[]
}

/** How one person's access came about, step by step. */
export interface MySecurity {
  provider: string
  /** Attributes from the sign-in. Null for one that was asked for and not sent. */
  user: Record<string, unknown>
  opa: { input: unknown; result: unknown } | null
  denied?: string
  /** What Cube receives, or null with a shared token or without access. */
  context: Record<string, unknown> | null
}

/** One table of what is defined in OPA. */
export interface OverviewSection {
  title: string
  note?: string
  columns: string[]
  rows: (string | number | boolean | null | (string | number)[])[][]
}

export interface Overview {
  /** Where in OPA it was read. */
  path: string
  sections: OverviewSection[]
}

export interface ToolCall {
  type: 'tool'
  id: string
  name: string
  input: unknown
  /** Unset while the call runs. */
  ms?: number
  /** What the model was given, as text. Cut when very long. */
  output?: string
  error?: string
  /** Set when the call was a Cube query. */
  query?: CubeQuery
  rowCount?: number
}

export interface ChatUsage {
  model: string
  /** From the question to the end of the answer, tools included. */
  ms: number
  inputTokens: number
  outputTokens: number
  /** Dollars. Unset when LiteLLM has no price for the model. */
  cost?: number
}

/** Prices are dollars per token, null when LiteLLM does not know them. */
export interface ChatModel { name: string; inputCost: number | null; outputCost: number | null }

export interface ChatOptions {
  models: ChatModel[]
  defaultModel: string
  /** The sign-in attributes an admin may change for the assistant. Null for everyone else. */
  attributes: { name: string; value: string; suggestions: string[] }[] | null
}

export type ChatEvent =
  | { type: 'conversation'; id: string }
  | { type: 'text'; text: string }
  /** Sent when a call starts, and again under the same id when it ends. */
  | ToolCall
  /** What the whole answer took. Sent last, also after an error. */
  | ({ type: 'usage' } & ChatUsage)
  | { type: 'error'; message: string }
  | { type: 'done' }

export interface SignInOptions {
  /** The sign-in provider's name. */
  label: string
  revertHint: string
  /** Only in the playground: who a visitor can be, instead of signing in. */
  people?: { id: string; name: string; about: string }[]
}
