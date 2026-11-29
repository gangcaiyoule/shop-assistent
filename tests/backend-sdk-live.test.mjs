import { test } from 'node:test'
import assert from 'node:assert/strict'
import { randomInt, randomUUID } from 'node:crypto'
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { deflateSync } from 'node:zlib'
import { runAgent } from '../desktop-dist/agent.mjs'
import { applyEvent } from '../desktop-dist/protocol.js'
import { createWorkbookStore } from '../desktop-dist/data/workbook-store.mjs'
import { createAttachmentStore } from '../desktop-dist/attachment-store.mjs'
import { createArtifactStore } from '../desktop-dist/artifact-store.mjs'
import { createArtifactTools } from '../desktop-dist/artifact-tools.mjs'

// Opt in by providing credentials only to this test process. No .env is copied into its workspace.
const configured = Boolean(process.env.ANTHROPIC_API_KEY || process.env.ANTHROPIC_AUTH_TOKEN)

function crc32(bytes) {
  let value = 0xffffffff
  for (const byte of bytes) {
    value ^= byte
    for (let bit = 0; bit < 8; bit++) value = (value >>> 1) ^ (value & 1 ? 0xedb88320 : 0)
  }
  return (value ^ 0xffffffff) >>> 0
}
function pngChunk(type, bytes) {
  const name = Buffer.from(type)
  const length = Buffer.alloc(4); length.writeUInt32BE(bytes.length)
  const checksum = Buffer.alloc(4); checksum.writeUInt32BE(crc32(Buffer.concat([name, bytes])))
  return Buffer.concat([length, name, bytes, checksum])
}
function digitImage(digits) {
  const width = 320, height = 140
  const rgb = Buffer.alloc((width * 3 + 1) * height, 255)
  for (let y = 0; y < height; y++) rgb[y * (width * 3 + 1)] = 0
  function rectangle(left, top, w, h) {
    for (let y = top; y < top + h; y++) for (let x = left; x < left + w; x++) {
      const pixel = y * (width * 3 + 1) + 1 + x * 3
      rgb[pixel] = rgb[pixel + 1] = rgb[pixel + 2] = 16
    }
  }
  const alphabet = ['abcdef', 'bc', 'abdeg', 'abcdg', 'bcfg', 'acdfg', 'acdefg', 'abc', 'abcdefg', 'abcdfg']
  const segments = { a: [8, 0, 40, 8], b: [48, 8, 8, 44], c: [48, 60, 8, 44], d: [8, 104, 40, 8], e: [0, 60, 8, 44], f: [0, 8, 8, 44], g: [8, 52, 40, 8] }
  for (const [index, digit] of [...digits].entries()) for (const segment of alphabet[Number(digit)]) {
    const [x, y, w, h] = segments[segment]
    rectangle(20 + index * 76 + x, 14 + y, w, h)
  }
  const header = Buffer.alloc(13)
  header.writeUInt32BE(width); header.writeUInt32BE(height, 4); header[8] = 8; header[9] = 2
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), pngChunk('IHDR', header), pngChunk('IDAT', deflateSync(rgb)), pngChunk('IEND', Buffer.alloc(0))])
}
const succeeded = (turn, name) => turn.tools.filter((call) => call.tool === name && call.ok === true)

test('live SDK: raw Excel, persistent tools and datasets, vision continuation, and published Python files', { skip: !configured, timeout: 480_000 }, async (t) => {
  const profile = await mkdtemp(join(tmpdir(), 'shop-backend-sdk-live-'))
  const workspace = join(profile, 'workspace'), configDir = join(profile, 'agent-profile')
  await mkdir(workspace); await mkdir(configDir)
  const workbooks = createWorkbookStore(profile)
  const attachments = createAttachmentStore(profile, workbooks)
  const artifacts = createArtifactStore(profile)
  const conversationId = randomUUID()
  const digits = String(randomInt(1000, 10000))
  const report = { startedAt: new Date().toISOString(), roundCount: 0, status: 'running', checks: {} }
  const previous = []
  let sessionId
  t.after(async () => {
    report.finishedAt = new Date().toISOString()
    if (process.env.SHOP_BACKEND_LIVE_REPORT) {
      const path = resolve(process.env.SHOP_BACKEND_LIVE_REPORT)
      await mkdir(join(path, '..'), { recursive: true })
      await writeFile(path, JSON.stringify(report, null, 2) + '\n', 'utf8')
    }
    await rm(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 500 })
  })
  try {
    const excel = await attachments.addFile(fileURLToPath(new URL('../docs/fixtures/shop-sales-test.xlsx', import.meta.url)))
    assert.equal(excel.status, 'ready'); assert.equal(excel.sheetCount, 2)
    assert.equal(excel.preview, undefined); assert.equal(excel.workbook, undefined)
    assert.deepEqual(await workbooks.listWorkbooks(), [])
    const image = await attachments.add({ name: 'reference.png', mimeType: 'image/png', data: digitImage(digits).toString('base64') })
    const available = await attachments.available([excel.id, image.id])
    report.checks.rawExcel = { ready: excel.status === 'ready', sheetCount: excel.sheetCount, importedWorkbooks: 0 }

    async function round(message, currentAttachments = []) {
      report.roundCount++
      console.log(JSON.stringify({ phase: 'round-start', round: report.roundCount }))
      const turn = { question: message, answer: '', tools: [], finished: false }
      const controller = new AbortController()
      const timer = setTimeout(() => controller.abort(new Error('Live backend round exceeded 150 seconds')), 150_000)
      const emit = (event) => applyEvent(turn, event)
      const publishing = createArtifactTools({ store: artifacts, scope: { workspaceId: 'live', conversationId, runId: randomUUID() }, cwd: workspace, allowedRoots: [workspace], emit, signal: controller.signal })
      const oldSession = sessionId
      try {
        sessionId = await runAgent({ message, previous, sessionId, workspace, configDir, controller, emit,
          webEnabled: false, references: [], attachments: currentAttachments, availableAttachments: available, workbooks,
          workbookIds: [], availableReferences: [], extraTools: publishing.tools, dataRegistry: publishing.registry,
        })
        turn.finished = true
        previous.push(turn)
        console.log(JSON.stringify({ phase: 'round-complete', round: report.roundCount, resumed: Boolean(oldSession && oldSession === sessionId), tools: turn.tools.map(({ tool, ok }) => ({ tool, ok })) }))
        return turn
      } finally { clearTimeout(timer) }
    }

    const first = await round([
      '这是一轮真实工具验收，不要联网。',
      '请识别附图中可见的四位数字，用“图片数字：xxxx”报告；不要从文件名猜测。',
      '同时分析我上传的Excel：销售明细，日期A列、品项B列、杯数D列、渠道G列。',
      '请真实调用compare_periods，比较冰拿铁在2026-11-13至2026-11-19、2026-11-20至2026-11-26两段的杯数，按G渠道拆分，报告前期/本期总杯数和外卖差值。',
      '本轮先保留工具返回的resultId，暂不画图。无需固定先查看工作簿或读取选区，按已知列信息直接选择合适工具即可。',
    ].join('\n'), await attachments.resolve([excel.id, image.id]))
    assert.match(first.answer.replaceAll(' ', ''), new RegExp(digits), 'Vision must identify the random digits only present in image pixels')
    const compared = succeeded(first, 'compare_periods').map((call) => call.result).find((result) => result.comparison?.baseline.total === 362 && result.comparison?.current.total === 266)
    assert.ok(compared, 'Expected real tool comparison 362 → 266')
    const takeout = compared.grouped.find((group) => group.group === '外卖')
    assert.equal(takeout.absoluteChange, -76)
    report.checks.vision = { expected: digits, recognized: true }
    report.checks.excelComparison = { baseline: 362, current: 266, takeoutChange: takeout.absoluteChange, resultId: compared.resultId }
    const firstSession = sessionId

    const second = await round([
      '这一轮没有重新上传附件，也没有新选区。请继续使用当前会话已关联的资料。',
      '先复述刚才图片里的四位数字；然后实际调用list_workbooks和read_range读取销售明细A4:G7，确认包含点单渠道。',
      `请对上一轮已登记的真实resultId ${compared.resultId} 调用create_chart，type=line，title=冰拿铁杯数同期对比，xKey=date，yKey=value，seriesKey=period。`,
      '不要重新做compare_periods，也不要重新登记一份数据；这是验证已保存结果跨轮可用。',
    ].join('\n'))
    assert.equal(sessionId, firstSession)
    assert.match(second.answer.replaceAll(' ', ''), new RegExp(digits), 'A follow-up without new pixels must retain the image evidence')
    assert.ok(succeeded(second, 'list_workbooks').some((call) => call.result.workbooks.some((file) => file.fileId === excel.id)))
    assert.ok(succeeded(second, 'read_range').some((call) => call.result.columns.some((column) => column.id === 'G') && call.result.rowCount === 4))
    assert.equal(second.tools.some((call) => call.tool === 'compare_periods'), false)
    assert.ok(succeeded(second, 'create_chart').length)
    assert.equal(second.charts[0].result.resultId, compared.resultId)
    assert.ok(second.artifacts.some((artifact) => artifact.kind === 'chart'))
    report.checks.continuation = { sameSession: true, newAttachments: 0, newReferences: 0, discovery: true, originalRowsRead: 4, rememberedImage: true }
    report.checks.persistentChart = { chartId: second.charts[0].chartId, resultId: second.charts[0].result.resultId, artifact: true }

    const third = await round([
      '请用Python脚本真实生成并发布两个文件，不要联网，也不用再次取数。',
      '1. 在outputs/验收柱形图.png生成一张320×160的完整PNG，白底、两根清晰柱形，高度分别体现前期362杯和本期266杯。可使用Pillow，或Python标准库struct/zlib；请实际运行脚本等待结束。',
      '2. 在outputs/验收说明.txt写入UTF-8文本：“望江路店 外卖；冰拿铁362→266杯，外卖变化-76杯”。脚本stdout也打印“望江路店 外卖”。',
      '3. 实际调用show_image发布生成的PNG，再调用publish_file发布说明文本。仅回复路径不算发布。最后简要报告。',
      '若用python -I，请加-X utf8；不要读取环境变量或凭据文件。',
    ].join('\n'))
    assert.ok(succeeded(third, 'Bash').length, 'Python must actually run')
    assert.ok(succeeded(third, 'Bash').some((call) => typeof call.result?.stdout === 'string' && call.result.stdout.includes('望江路店 外卖')), 'Native SDK Bash must retain UTF-8 Chinese output')
    assert.ok(succeeded(third, 'show_image').length)
    assert.ok(succeeded(third, 'publish_file').length)
    const generated = await readFile(join(workspace, 'outputs', '验收柱形图.png'))
    assert.equal(generated.readUInt32BE(16), 320); assert.equal(generated.readUInt32BE(20), 160)
    const text = await readFile(join(workspace, 'outputs', '验收说明.txt'), 'utf8')
    assert.match(text, /望江路店 外卖/); assert.match(text, /362.*266/); assert.match(text, /-76/)
    const publishedImage = third.artifacts.find((artifact) => artifact.kind === 'image')
    const publishedFile = third.artifacts.find((artifact) => artifact.kind === 'file')
    assert.ok(publishedImage); assert.ok(publishedFile)
    const preview = await artifacts.preview(publishedImage.id)
    assert.match(preview.dataUrl, /^data:image\/png;base64,/)
    assert.deepEqual(await readFile((await artifacts.resolvePath(publishedImage.id)).path), generated)
    assert.deepEqual(await readFile((await artifacts.resolvePath(publishedFile.id)).path, 'utf8'), text)
    assert.equal(JSON.stringify(third.artifacts).includes('iVBOR'), false)
    assert.deepEqual(await workbooks.listWorkbooks(), [])
    report.checks.publishedFiles = { imageId: publishedImage.id, fileId: publishedFile.id, dimensions: [320, 160], originalBytesMatch: true, textUtf8: true, nativeBashChinese: true, metadataOnly: true }
    report.status = 'passed'
    console.log(JSON.stringify({ phase: 'verification-complete', ...report }))
  } catch (error) {
    report.status = 'failed'; report.error = error instanceof Error ? error.message : String(error)
    throw error
  }
})
