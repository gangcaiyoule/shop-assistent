import { Readable } from 'node:stream'
import JSZip from 'jszip'
import { SaxesParser, type SaxesTagNS } from 'saxes'

const SPREADSHEET_NAMESPACE = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main'
const RELATIONSHIPS_NAMESPACE = 'http://schemas.openxmlformats.org/package/2006/relationships'
const spreadsheetPart = /^xl\/(?:workbook\.xml|styles\.xml|sharedStrings\.xml|worksheets\/sheet\d+\.xml|tables\/table\d+\.xml)$/
const worksheetPart = /^xl\/worksheets\/sheet\d+\.xml$/
const MAX_PARTS = 2_048
const MAX_EXPANDED_BYTES = 64 * 1024 * 1024

export function calendarDate(value: string): string | null {
  const match = /^(\d{4}-\d{2}-\d{2})(?:T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})?)?$/.exec(value)
  if (!match) return null
  const day = new Date(match[1] + 'T00:00:00Z')
  return Number.isFinite(day.getTime()) && day.toISOString().slice(0, 10) === match[1] ? match[1] : null
}

function serializeDateCell(tag: SaxesTagNS, text: string): string {
  const attributes = Object.values(tag.attributes)
    .filter(({ name }) => name !== 't')
    .map(({ name, value }) => ' ' + name + '="' + value.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('"', '&quot;') + '"')
    .join('')
  if (!text) return '<c' + attributes + '/>'
  const day = calendarDate(text)
  if (!day) throw new Error('Invalid ISO spreadsheet date')
  // ExcelJS handles t="str"; its numeric fallback for t="d" uses only the year as an Excel serial.
  return '<c' + attributes + ' t="str"><v>' + day + '</v></c>'
}

function normalizePart(source: string, namespace: string, hasCells: boolean): string {
  if (!/<\/?[^\s/<>:]+:/.test(source) && !(hasCells && /\st\s*=\s*['"]d['"]/.test(source))) return source

  const parser = new SaxesParser({ xmlns: true })
  const parts: string[] = []
  let cursor = 0
  let date: { tag: SaxesTagNS; start: number; readingValue: boolean; text: string } | undefined
  function replace(from: number, to: number, withText: string) {
    parts.push(source.slice(cursor, from), withText)
    cursor = to
  }
  function tagStart() {
    // An XML attribute cannot contain an unescaped '<'. The last '<' at a tag event is its opener.
    return source.lastIndexOf('<', parser.position - 1)
  }
  parser.on('opentag', (tag) => {
    if (date) {
      if (tag.uri === namespace && tag.local === 'v') date.readingValue = true
      return
    }
    if (hasCells && tag.uri === namespace && tag.local === 'c' && tag.attributes.t?.value === 'd') {
      date = { tag, start: tagStart(), readingValue: false, text: '' }
      return
    }
    if (tag.prefix && tag.uri === namespace) {
      const start = tagStart() + 1
      replace(start, start + tag.name.length, tag.local)
    }
  })
  parser.on('text', (text) => { if (date?.readingValue) date.text += text })
  parser.on('closetag', (tag) => {
    if (date) {
      if (tag === date.tag) {
        replace(date.start, parser.position, serializeDateCell(tag, date.text.trim()))
        date = undefined
      } else if (tag.uri === namespace && tag.local === 'v') {
        date.readingValue = false
      }
      return
    }
    if (!tag.isSelfClosing && tag.prefix && tag.uri === namespace) {
      const start = tagStart() + 2
      replace(start, start + tag.name.length, tag.local)
    }
  })
  parser.write(source).close()
  if (!parts.length) return source
  parts.push(source.slice(cursor))
  return parts.join('')
}

export async function normalizeWorkbookForExcelJS(input: ArrayBuffer): Promise<ArrayBuffer | null> {
  const original = await JSZip.loadAsync(input)
  const entries = Object.values(original.files).filter((entry) => !entry.dir)
  if (entries.length > MAX_PARTS) throw new Error('Too many workbook parts')

  let expandedBytes = 0
  async function read(entry: JSZip.JSZipObject) {
    const chunks: Buffer[] = []
    const stream = new Readable().wrap(entry.nodeStream('nodebuffer'))
    for await (const chunk of stream) {
      const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
      expandedBytes += bytes.byteLength
      if (expandedBytes > MAX_EXPANDED_BYTES) throw new Error('Workbook expansion exceeds the import limit')
      chunks.push(bytes)
    }
    return Buffer.concat(chunks)
  }

  let changed = false
  const parts = new Map<string, Buffer | string>()
  for (const entry of entries) {
    const name = entry.name.replace(/^\//, '')
    const namespace = name.endsWith('.rels')
      ? RELATIONSHIPS_NAMESPACE
      : spreadsheetPart.test(name) ? SPREADSHEET_NAMESPACE : undefined
    if (!namespace) continue
    const originalPart = await read(entry)
    const xml = originalPart.toString('utf8')
    const adaptedPart = normalizePart(xml, namespace, worksheetPart.test(name))
    changed ||= adaptedPart !== xml
    parts.set(entry.name, adaptedPart === xml ? originalPart : adaptedPart)
  }
  if (!changed) return null

  // ExcelJS matches XML by literal local names. This archive is an intermediate reader input only.
  const adapted = new JSZip()
  for (const entry of entries) {
    adapted.file(entry.name.replace(/^\//, ''), parts.get(entry.name) ?? await read(entry))
  }
  return adapted.generateAsync({ type: 'arraybuffer', compression: 'DEFLATE' })
}
