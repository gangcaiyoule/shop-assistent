import { useEffect, useRef, useState } from 'react'
import movie from '@/assets/lantern-handwriting.mp4'
import still from '@/assets/lantern-handwriting-still.webp'
import './home-wordmark.css'

const CONTROLS = 'button,a,input,textarea,select,label,[contenteditable],[role="button"],[role="dialog"],[role="menu"],[role="listbox"],.composer-dock'

/** The welcome mark writes itself once, then settles into the matching final frame. */
export function HomeWordmark({ active }: { active: boolean }) {
  const videoRef = useRef<HTMLVideoElement>(null)
  const [playing, setPlaying] = useState(false)

  useEffect(() => {
    const video = videoRef.current
    const host = video?.closest('.desktop-chat-layout')
    if (!active || !video || !host) return
    const media = matchMedia('(prefers-reduced-motion: reduce)')
    let disposed = false
    let visible = true
    let failed = false
    let pending = false
    let timer = 0
    let generation = 0
    const eligible = () => !disposed && !failed && visible && !document.hidden && !media.matches
      && !host.querySelector('textarea:focus,input:focus,[contenteditable="true"]:focus')
    function stop() {
      generation++
      pending = false
      clearTimeout(timer)
      video!.pause()
      setPlaying(false)
    }
    function schedule(delay: number) {
      clearTimeout(timer)
      if (eligible()) timer = window.setTimeout(play, delay)
    }
    async function play() {
      if (!eligible() || pending || !video!.paused) return
      clearTimeout(timer)
      pending = true
      const request = ++generation
      if (!video!.getAttribute('src')) video!.src = movie
      video!.currentTime = 0
      try {
        await video!.play()
        if (request !== generation) return
        pending = false
        if (!eligible()) { stop(); return }
        setPlaying(true)
      } catch {
        if (request === generation) { pending = false; setPlaying(false) }
      }
    }
    function finish() { stop(); schedule(45000) }
    function reset() { stop(); schedule(4000) }
    function error() { failed = true; stop() }
    function click(event: Event) {
      const mouse = event as MouseEvent
      const selection = window.getSelection()
      if (mouse.button !== 0 || !(event.target instanceof Element) || !host!.contains(event.target)
        || event.target.closest(CONTROLS) || (selection && !selection.isCollapsed && host!.contains(selection.anchorNode))) return
      void play()
    }
    function focus(event: Event) {
      if (event.target instanceof Element && event.target.matches('textarea,input,[contenteditable]')) stop()
    }
    const observer = new IntersectionObserver(([entry]) => {
      const next = entry?.isIntersecting ?? false
      if (next !== visible) { visible = next; reset() }
    })
    observer.observe(video)
    video.addEventListener('ended', finish)
    video.addEventListener('error', error)
    host.addEventListener('click', click)
    host.addEventListener('focusin', focus)
    host.addEventListener('focusout', reset)
    document.addEventListener('visibilitychange', reset)
    media.addEventListener('change', reset)
    schedule(600)
    return () => {
      disposed = true
      stop()
      video.removeAttribute('src')
      video.load()
      observer.disconnect()
      video.removeEventListener('ended', finish)
      video.removeEventListener('error', error)
      host.removeEventListener('click', click)
      host.removeEventListener('focusin', focus)
      host.removeEventListener('focusout', reset)
      document.removeEventListener('visibilitychange', reset)
      media.removeEventListener('change', reset)
    }
  }, [active])

  return <span className="chat-hero-mark home-wordmark" data-playing={active && playing}>
    <img src={still} alt="Lantern" width={204} height={72} />
    <video ref={videoRef} muted playsInline preload="none" aria-hidden="true" disablePictureInPicture tabIndex={-1} />
  </span>
}
