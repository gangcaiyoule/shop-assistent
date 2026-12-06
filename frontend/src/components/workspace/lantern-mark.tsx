import wordmark from '@/assets/lantern-wordmark-sidebar.png'
import './lantern-mark.css'

/**
 * The working indicator follows the authored handwriting strokes, then repeats.
 * An animated alpha mask inherits the status ink; reduced motion uses the still.
 *
 * It is decoration for the status line beside it, so it stays out of the
 * accessibility tree; the sentence next to it carries the meaning.
 */
export function LanternMark({ width = 40, className }: { width?: number; className?: string }) {
  const height = Math.round((width * 86) / 240)
  return <span className={className ? `lantern-mark ${className}` : 'lantern-mark'} style={{ width }} aria-hidden="true">
    <img src={wordmark} alt="" width={width} height={height} draggable={false} />
    <span className="lantern-mark-writing" />
  </span>
}
