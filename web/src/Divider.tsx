import { useState, type CSSProperties, type PointerEvent } from 'react'

const MIN = 200, MAX = 900
const clamp = (n: number) => Math.round(Math.min(MAX, Math.max(MIN, n)))

function stored(key: string, initial: number) {
  try { return clamp(Number(localStorage.getItem(key)) || initial) } catch { return initial }
}

/**
 * A border that can be dragged to resize the column on one side of it. Put `style` on the
 * grid and `divider` inside it. The width is remembered in this browser.
 */
export function useDivider(name: string, side: 'left' | 'right', initial: number, label: string) {
  const key = `width:${name}`
  const [width, setWidth] = useState(() => stored(key, initial))
  const [dragging, setDragging] = useState(false)
  const resize = (n: number) => {
    const next = clamp(n)
    setWidth(next)
    try { localStorage.setItem(key, String(next)) } catch { /* storage is off: the width lasts until reload */ }
  }
  const move = (e: PointerEvent<HTMLDivElement>) => {
    if (!dragging) return
    const box = e.currentTarget.parentElement!.getBoundingClientRect()
    // The column never takes more than 60% of the page, so a drag stops there too.
    resize(Math.min(side === 'left' ? e.clientX - box.left : box.right - e.clientX, box.width * 0.6))
  }
  const divider = (
    <div className={`divider ${side}`} role="separator" aria-orientation="vertical" aria-label={label} tabIndex={0}
      aria-valuenow={width} aria-valuemin={MIN} aria-valuemax={MAX} data-dragging={dragging || undefined}
      title="Drag to resize, double-click to reset"
      onPointerDown={e => { if (e.button === 0) { e.preventDefault(); e.currentTarget.setPointerCapture(e.pointerId); setDragging(true) } }}
      onPointerMove={move} onLostPointerCapture={() => setDragging(false)} onDoubleClick={() => resize(initial)}
      onKeyDown={e => {
        const step = { ArrowLeft: -20, ArrowRight: 20 }[e.key]
        if (step) { e.preventDefault(); resize(width + (side === 'left' ? step : -step)) }
      }} />
  )
  return { divider, style: { '--side': `${width}px` } as CSSProperties }
}
