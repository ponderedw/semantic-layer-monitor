/**
 * An optional Python file, MONITOR_CONFIG, that says how to sign people in, which attributes
 * to bring, and how those become what Cube receives. See config/monitor_config.example.py.
 */
import { execFile, execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

// The same folder whether this runs as server/hooks.ts or dist/server/hooks.js.
const RUNNER = fileURLToPath(new URL(import.meta.url.endsWith('.ts') ? '../python/run_config.py' : '../../python/run_config.py', import.meta.url))
const TIMEOUT = 15_000

type FunctionName = 'user_attributes' | 'opa_input' | 'security_context' | 'security_overview' | 'cube_groups' | 'attribute_values'
export type Answer = { value: any; denied?: undefined } | { denied: string }

export interface Hooks {
  /** Settings from the file, under the names of the environment variables they replace. */
  env: Record<string, string>
  has: (name: FunctionName) => boolean
  call: (name: FunctionName, ...args: unknown[]) => Promise<Answer>
}

const SETTINGS: Record<'SSO' | 'OPA', Record<string, string>> = {
  SSO: { label: 'SSO_LABEL', issuer: 'OIDC_ISSUER', client_id: 'OIDC_CLIENT_ID', client_secret: 'OIDC_CLIENT_SECRET', scope: 'OIDC_SCOPES', token_auth: 'OIDC_TOKEN_AUTH', assume_url: 'SSO_ASSUME_URL', assume_hint: 'SSO_ASSUME_HINT', revert_hint: 'SSO_REVERT_HINT' },
  OPA: { url: 'OPA_URL', token: 'OPA_TOKEN', path: 'OPA_PATH', overview_path: 'OPA_OVERVIEW_PATH' },
}

export function toEnv(described: Record<'SSO' | 'OPA', Record<string, unknown>>): Record<string, string> {
  const env: Record<string, string> = {}
  for (const section of ['SSO', 'OPA'] as const) {
    for (const [key, value] of Object.entries(described[section])) {
      const name = SETTINGS[section][key]
      if (!name) throw new Error(`${section} has no setting "${key}". It takes: ${Object.keys(SETTINGS[section]).join(', ')}`)
      env[name] = String(value ?? '')
    }
  }
  return env
}

export function loadHooks(file: string): Hooks {
  let described
  try {
    described = JSON.parse(execFileSync('python3', [RUNNER, file, '--describe'], { timeout: TIMEOUT, encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'] })).value
  } catch (err: any) {
    throw new Error(`Configuration problem:\n  MONITOR_CONFIG ${file} could not be loaded: ${err.code === 'ENOENT' ? 'python3 is not installed' : 'see the Python error above'}`)
  }
  let env
  try { env = toEnv(described) } catch (err) { throw new Error(`Configuration problem:\n  MONITOR_CONFIG ${file}: ${(err as Error).message}`) }
  const functions = new Set<string>(described.functions)
  return {
    env,
    has: name => functions.has(name),
    call: (name, ...args) => new Promise((resolve, reject) => {
      const child = execFile('python3', [RUNNER, file, name], { timeout: TIMEOUT, maxBuffer: 4 << 20 }, (err, stdout, stderr) => {
        if (stderr) console.error(stderr.trimEnd())
        if (err) return reject(new Error(`${name} in MONITOR_CONFIG failed`))
        try { resolve(JSON.parse(stdout)) } catch (e) { reject(e as Error) }
      })
      // A file that fails before it reads its input is reported by the callback above.
      child.stdin!.on('error', () => {})
      child.stdin!.end(JSON.stringify(args))
    }),
  }
}
