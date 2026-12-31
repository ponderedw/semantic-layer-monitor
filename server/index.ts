import { existsSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { createApp } from './app.ts'
import { loadConfig } from './config.ts'
import { loadHooks } from './hooks.ts'
import { PEOPLE, playgroundEnv } from './playground.ts'

const playground = process.argv.includes('--playground')

let config, hooks = null
try {
  if (process.env.MONITOR_CONFIG && !playground) hooks = loadHooks(process.env.MONITOR_CONFIG)
  config = loadConfig(playground ? playgroundEnv(process.env) : { ...process.env, ...hooks?.env })
} catch (err) {
  console.error((err as Error).message)
  process.exit(1)
}
// Built layout: dist/server/index.js next to dist/web.
const web = fileURLToPath(new URL('../web', import.meta.url))
const built = existsSync(`${web}/index.html`) && !import.meta.url.endsWith('.ts')

createApp(config, built ? web : undefined, hooks, playground ? PEOPLE : undefined).listen(config.port, err => {
  if (err) throw err
  console.log(`Semantic layer monitor on ${config.appUrl}`)
  if (playground) console.warn('Playground: there is no real sign-in. Anyone who opens this address can be any of the built-in people, the admin included.')
  if (!config.cube.secret) {
    console.warn('CUBE_API_TOKEN is one shared identity: everyone who signs in sees the same rows. Set CUBE_API_SECRET for per-person row-level security.')
  }
})
