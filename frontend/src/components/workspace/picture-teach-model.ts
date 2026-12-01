export type PicturePart = { kind: 'markdown'; text: string } | { kind: 'picture'; html: string; complete: boolean }

/** Only the explicit protocol is executable as a preview. Ordinary code fences stay Markdown. */
export function splitPictureParts(text: string): PicturePart[] {
  const parts: PicturePart[] = []
  let fence: { marker: string; size: number; picture: boolean; start: number; body: number } | undefined
  let cursor = 0
  for (const match of text.matchAll(/[^\n]*(?:\n|$)/g)) {
    if (!match[0]) continue
    const line = match[0].replace(/\r?\n$/, '')
    if (fence) {
      const close = /^ {0,3}(`+|~+)\s*$/.exec(line)
      if (!close || close[1][0] !== fence.marker || close[1].length < fence.size) continue
      if (fence.picture) {
        if (fence.start > cursor) parts.push({ kind: 'markdown', text: text.slice(cursor, fence.start) })
        parts.push({ kind: 'picture', html: text.slice(fence.body, match.index), complete: true })
        cursor = match.index! + match[0].length
      }
      fence = undefined
    } else {
      const open = /^ {0,3}(`{3,}|~{3,})([^\r\n]*)$/.exec(line)
      if (!open || (open[1][0] === '`' && open[2].includes('`'))) continue
      fence = { marker: open[1][0], size: open[1].length, picture: open[2].trim() === 'html-preview', start: match.index!, body: match.index! + match[0].length }
    }
  }
  if (fence?.picture) {
    if (fence.start > cursor) parts.push({ kind: 'markdown', text: text.slice(cursor, fence.start) })
    parts.push({ kind: 'picture', html: text.slice(fence.body), complete: false })
  } else if (cursor < text.length) parts.push({ kind: 'markdown', text: text.slice(cursor) })
  return parts
}

const allowedTags = new Set('html head body title style div span p h1 h2 h3 h4 h5 h6 section article header footer main aside nav ol ul li dl dt dd strong b em i small mark br hr pre code blockquote table thead tbody tfoot tr th td caption colgroup col a svg g path rect circle ellipse line polyline polygon text tspan defs marker'.split(' '))
const allowedAttributes = new Set('class id style title role aria-label aria-hidden lang dir colspan rowspan scope width height viewbox xmlns d x y x1 y1 x2 y2 cx cy r rx ry points fill stroke stroke-width stroke-linecap stroke-linejoin stroke-dasharray opacity transform text-anchor dominant-baseline font-size font-weight marker-end marker-start markerwidth markerheight refx refy orient preserveaspectratio'.split(' '))

export function pictureDocument(html: string): { title: string; srcDoc: string } {
  if (html.length > 120_000) throw new Error('图解内容过大，请缩短后重试。')
  // Templates are inert, including images. Filter before creating a document that can load resources.
  const template = document.createElement('template')
  template.innerHTML = html
  // Keep visual markup only. No navigation, forms, embeds, event handlers, or model scripts.
  for (const element of Array.from(template.content.querySelectorAll('*'))) {
    if (!allowedTags.has(element.localName.toLowerCase())) { element.remove(); continue }
    for (const attribute of Array.from(element.attributes)) {
      if (!allowedAttributes.has(attribute.name.toLowerCase())) element.removeAttribute(attribute.name)
    }
  }
  const title = template.content.querySelector('title')?.textContent?.trim().slice(0, 80) || '图解讲解'
  template.content.querySelector('title')?.remove()
  const doc = document.implementation.createHTMLDocument(title)
  const csp = doc.createElement('meta')
  csp.httpEquiv = 'Content-Security-Policy'
  csp.content = "default-src 'none'; script-src 'none'; style-src 'unsafe-inline'; img-src 'none'; font-src 'none'; connect-src 'none'; base-uri 'none'; form-action 'none'"
  doc.head.prepend(csp)
  const viewport = doc.createElement('meta')
  viewport.name = 'viewport'; viewport.content = 'width=device-width,initial-scale=1'
  doc.head.append(viewport)
  const base = doc.createElement('style')
  base.textContent = `:root{color-scheme:light}html{margin:0;padding:0;height:auto!important;min-height:0!important}body{margin:0;padding:20px;box-sizing:border-box;font:14px/1.65 system-ui,"Microsoft YaHei",sans-serif;color:#202124;background:white;overflow-wrap:anywhere;height:auto!important;min-height:0!important}*,*::before,*::after{box-sizing:border-box}svg{max-width:100%;height:auto}pre{white-space:pre-wrap}table{max-width:100%}@media(max-width:480px){body{padding:12px}}@media(prefers-reduced-motion:reduce){*,*::before,*::after{animation:none!important;transition:none!important}}`
  doc.head.append(base)
  doc.body.append(doc.importNode(template.content, true))
  return { title, srcDoc: '<!doctype html>\n' + doc.documentElement.outerHTML }
}
