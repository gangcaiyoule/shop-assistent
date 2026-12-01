import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { test } from 'node:test'
import ts from 'typescript'

const source = await readFile(new URL('../frontend/src/components/workspace/picture-teach-model.ts', import.meta.url), 'utf8')
const js = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 } }).outputText
const { splitPictureParts } = await import(`data:text/javascript;base64,${Buffer.from(js).toString('base64')}`)

test('preserves prose around multiple diagrams for persisted replies', () => {
  const parts = splitPictureParts('结论\n```html-preview\n<div>对照</div>\n```\n来源\n~~~html-preview\n<p>流程</p>\n~~~\n后续')
  assert.deepEqual(parts.map(p => p.kind), ['markdown', 'picture', 'markdown', 'picture', 'markdown'])
  assert.equal(parts[1].html, '<div>对照</div>\n')
  assert.ok(parts[1].complete && parts[3].complete)
  assert.equal(parts[4].text, '后续')
})
test('does not preview ordinary HTML, inline code, or examples inside longer fences', () => {
  for (const text of ['```html\n<p>示例</p>\n```', '`html-preview`', '````markdown\n```html-preview\n<div>示例</div>\n```\n````']) {
    assert.deepEqual(splitPictureParts(text), [{ kind: 'markdown', text }])
  }
})
test('incomplete streaming blocks remain non-executable until their matching fence closes', () => {
  assert.deepEqual(splitPictureParts('前文\n~~~~html-preview\r\n<div>未完\n~~~'), [
    { kind: 'markdown', text: '前文\n' }, { kind: 'picture', html: '<div>未完\n~~~', complete: false },
  ])
  assert.equal(splitPictureParts('```html-preview\n<div>完整</div>\n```')[0].complete, true)
})
