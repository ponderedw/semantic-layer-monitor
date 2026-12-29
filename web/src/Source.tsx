import { useEffect, useState } from 'react'
import type { Me, Model, Sources } from '../../shared/types.ts'
import { api } from './api.ts'
import { Code, Notice } from './bits.tsx'

let cached: Promise<Sources> | undefined

export function Source({ model, me, cube }: { model: Model; me: Me; cube?: string }) {
  const [sources, setSources] = useState<Sources>()
  const [error, setError] = useState('')
  useEffect(() => {
    if (!me.canViewSource) return
    cached ??= api.files()
    cached.then(setSources, err => { cached = undefined; setError(err.message) })
  }, [me.canViewSource])

  const info = model.cubes.find(c => c.name === cube)
  if (!me.canViewSource) return <Notice title="Your groups do not include access to model source" />
  if (error) return <Notice tone="error" title="The model source did not load">{error}</Notice>
  if (!info) return <p className="muted">Click a cube or view in the list to see the file it is defined in.</p>
  if (!sources) return <p className="muted">Loading source…</p>
  const file = sources.files.find(f => f.fileName === info.fileName)
  if (file) return <><p className="file-name">{file.fileName}</p><Code text={file.content} numbered /></>

  const rebuilt = sources.rebuilt[info.name]
  if (!rebuilt) return <p className="muted">Cube no longer reports {info.name}. Reload the page to refresh the list.</p>
  return <>
    <p className="file-name">{info.fileName ?? info.name}</p>
    <p className="muted source-note">Rebuilt from Cube’s API, because the original file is not available here.</p>
    <Code text={rebuilt} numbered />
  </>
}
