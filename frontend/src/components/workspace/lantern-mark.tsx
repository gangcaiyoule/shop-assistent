import wordmark from '@/assets/lantern-wordmark-sidebar.png'
import './lantern-mark.css'

/**
 * The wordmark used as a working indicator: a soft-edged cover slides off it,
 * so the script is inked in from left to right and then starts over.
 *
 * It is decoration for the status line beside it, so it stays out of the
 * accessibility tree; the sentence next to it carries the meaning.
 */
export function LanternMark({ width = 40, className }: { width?: number; className?: string }) {
  // 86×32 是图片的原始比例，写进属性里让浏览器在图片解码前就占住高度。
  const height = Math.round((width * 32) / 86)
  return <span className={className ? `lantern-mark ${className}` : 'lantern-mark'} style={{ width }} aria-hidden="true">
    <img src={wordmark} alt="" width={width} height={height} draggable={false} />
  </span>
}
