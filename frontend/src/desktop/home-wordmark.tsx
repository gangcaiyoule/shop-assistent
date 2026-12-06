import { useEffect, useRef } from 'react'
import atlasUrl from '@/assets/handwriting-atlas.webp'
import atlas from '@/assets/handwriting-atlas.json'
import './home-wordmark.css'

const CONTROLS = 'button,a,input,textarea,select,label,[contenteditable],[role="button"],[role="dialog"],[role="menu"],[role="listbox"],.composer-dock'
const DURATION = 6800

/** Decorative home artwork. No React state or video decoder runs for individual frames. */
export function HomeWordmark({ active, suppressPlayback }: { active: boolean; suppressPlayback: boolean }) {
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const suppressed = useRef(suppressPlayback)
  const resumeIdle = useRef<(() => void) | undefined>(undefined)

  useEffect(() => {
    const wasSuppressed = suppressed.current
    suppressed.current = suppressPlayback
    if (wasSuppressed && !suppressPlayback) resumeIdle.current?.()
  }, [suppressPlayback])

  useEffect(() => {
    const canvas = canvasRef.current
    const host = canvas?.parentElement
    const context = canvas?.getContext('2d')
    if (!active || !canvas || !host || !context) return
    const ctx = context
    const media = matchMedia('(prefers-reduced-motion: reduce)')
    const image = new Image()
    let pixels: Uint8ClampedArray | undefined
    let disposed = false
    let failed = false
    let loading = false
    let visible = true
    let animation = 0
    let timer = 0
    let start: number | undefined
    let previous = -Infinity
    let width = 0
    let height = 0

    const eligible = () => !disposed && !failed && !media.matches && !document.hidden && visible && width > 0 && height > 0
    // Input blocks a new appearance, but never interrupts an existing one.
    const canStart = () => eligible() && !suppressed.current
      && !host.querySelector('textarea:focus,input:focus,[contenteditable="true"]:focus')
    const clear = () => ctx.clearRect(0, 0, width, height)
    function stop() {
      cancelAnimationFrame(animation)
      clearTimeout(timer)
      animation = timer = 0
      start = undefined
      clear()
    }
    function schedule(delay: number) {
      clearTimeout(timer)
      if (canStart()) timer = window.setTimeout(play, delay)
    }
    function paint(now: number) {
      animation = 0
      if (!eligible() || start === undefined || !pixels) { stop(); return }
      const progress = (now - start) / DURATION
      if (progress >= 1) { stop(); schedule(45000); return }
      if (now - previous >= 1000 / atlas.fps - .5) {
        previous = now
        clear()
        // Preserve the video's full six-second writing, then fade its finished mark.
        const fade = Math.min(1, progress / .06, (1 - progress) / .18)
        const frame = Math.min(atlas.frames - 1, Math.floor((now - start) / 1000 * atlas.fps))
        const offsetX = (frame % atlas.columns) * atlas.width
        const offsetY = Math.floor(frame / atlas.columns) * atlas.height
        const sceneWidth = Math.min(width * .64, 700)
        const cell = sceneWidth / atlas.width
        const sceneHeight = atlas.height * cell
        ctx.save()
        ctx.translate((width - sceneWidth) / 2, Math.max(12, height * .26 - sceneHeight / 2))
        ctx.fillStyle = getComputedStyle(canvas!).color
        for (let y = 0; y < atlas.height; y++) {
          for (let x = 0; x < atlas.width; x++) {
            const offset = ((offsetY + y) * atlas.width * atlas.columns + offsetX + x) * 4
            const coverage = pixels[offset]! / 255
            if (coverage < .035) continue
            ctx.globalAlpha = fade * .085 * Math.sqrt(coverage)
            ctx.beginPath()
            ctx.arc((x + .5) * cell, (y + .5) * cell, cell * (.16 + .27 * Math.sqrt(coverage)), 0, Math.PI * 2)
            ctx.fill()
          }
        }
        ctx.restore()
      }
      animation = requestAnimationFrame(paint)
    }
    function begin() {
      if (!canStart()) return
      start = performance.now()
      previous = -Infinity
      animation = requestAnimationFrame(paint)
    }
    function play() {
      if (!canStart() || start !== undefined || loading) return
      clearTimeout(timer)
      if (pixels) { begin(); return }
      loading = true
      image.src = atlasUrl
    }
    image.onload = () => {
      if (disposed) return
      try {
        const source = document.createElement('canvas')
        source.width = image.naturalWidth
        source.height = image.naturalHeight
        if (source.width !== atlas.width * atlas.columns || source.height !== Math.ceil(atlas.frames / atlas.columns) * atlas.height) throw new Error('Invalid lantern atlas')
        const reader = source.getContext('2d')
        if (!reader) throw new Error('Canvas unavailable')
        reader.drawImage(image, 0, 0)
        pixels = reader.getImageData(0, 0, source.width, source.height).data
        source.width = source.height = 0
        loading = false
        begin()
      } catch { failed = true; stop() }
      image.removeAttribute('src')
    }
    image.onerror = () => { failed = true; stop() }
    function resize() {
      width = canvas!.clientWidth
      height = canvas!.clientHeight
      const dpr = Math.min(devicePixelRatio || 1, 2)
      canvas!.width = Math.round(width * dpr)
      canvas!.height = Math.round(height * dpr)
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
    }
    function reset() { stop(); schedule(4000) }
    function click(event: MouseEvent) {
      const target = event.target
      const selection = window.getSelection()
      if (event.button !== 0 || !(target instanceof Element) || !host!.contains(target) || target.closest(CONTROLS)
        || (selection && !selection.isCollapsed && host!.contains(selection.anchorNode))) return
      play()
    }
    function onFocus(event: FocusEvent) {
      if (event.target instanceof Element && event.target.matches('textarea,input,[contenteditable]')) clearTimeout(timer)
    }
    function onBlur() { if (start === undefined) schedule(4000) }
    resumeIdle.current = () => { if (start === undefined) schedule(4000) }
    const size = new ResizeObserver(resize)
    const intersection = new IntersectionObserver(([entry]) => { visible = entry?.isIntersecting ?? false; reset() })
    size.observe(canvas)
    intersection.observe(canvas)
    host.addEventListener('click', click)
    host.addEventListener('focusin', onFocus)
    host.addEventListener('focusout', onBlur)
    document.addEventListener('visibilitychange', reset)
    media.addEventListener('change', reset)
    resize()
    schedule(4000)
    return () => {
      disposed = true
      resumeIdle.current = undefined
      stop()
      image.onload = image.onerror = null
      image.removeAttribute('src')
      pixels = undefined
      size.disconnect()
      intersection.disconnect()
      host.removeEventListener('click', click)
      host.removeEventListener('focusin', onFocus)
      host.removeEventListener('focusout', onBlur)
      document.removeEventListener('visibilitychange', reset)
      media.removeEventListener('change', reset)
    }
  }, [active])

  return active ? <canvas ref={canvasRef} className="home-wordmark" aria-hidden="true" /> : null
}
