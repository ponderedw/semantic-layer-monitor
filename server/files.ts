import { readdir, readFile } from 'node:fs/promises'
import path from 'node:path'
import type { SourceFile } from '../shared/types.ts'
import type { CubeClient } from './cube.ts'

/**
 * Model source for the given files. Cube has no production endpoint for it, so it
 * comes from a mounted copy of the model folder, or from a dev-mode Cube. Files that
 * are in neither are left out.
 */
export async function readSource(cube: CubeClient, modelPath: string | undefined, wanted: Set<string>): Promise<SourceFile[]> {
  if (!modelPath) {
    const files = await cube.playgroundFiles()
    return files?.filter(f => wanted.has(f.fileName)).map(({ fileName, content }) => ({ fileName, content })) ?? []
  }
  const entries = await readdir(modelPath, { recursive: true, withFileTypes: true }).catch(err => {
    console.warn('CUBE_MODEL_PATH could not be read:', err.message)
    return []
  })
  const out: SourceFile[] = []
  for (const e of entries) {
    if (!e.isFile()) continue
    const full = path.join(e.parentPath, e.name)
    const fileName = path.relative(modelPath, full).split(path.sep).join('/')
    if (wanted.has(fileName)) out.push({ fileName, content: await readFile(full, 'utf8') })
  }
  return out
}
