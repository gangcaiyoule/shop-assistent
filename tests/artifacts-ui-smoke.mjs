import assert from 'node:assert/strict'
import { mkdir } from 'node:fs/promises'
import { resolve, join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { chromium } from 'playwright-core'

const root = resolve(import.meta.dirname, '..'), frontend = join(root, 'frontend')
const { createServer } = await import(pathToFileURL(join(frontend, 'node_modules/vite/dist/node/index.js')).href)
const output = join(root, 'output', 'artifacts-ui')
await mkdir(output, { recursive: true })
const source = String.raw`
import {useState} from 'react'
import {createRoot} from 'react-dom/client'
import {getInstanceByDom} from 'echarts/core'
import {ChartWorkspace} from '/src/desktop/charts/chart-workspace'
import {GeneratedArtifacts} from '/src/components/workspace/generated-artifacts'
import '/src/index.css'
const rows=[{day:'2026-11-29',sales:840,orders:42,store:520,delivery:320},{day:'2026-11-30',sales:920,orders:46,store:540,delivery:380},{day:'2026-12-01',sales:700,orders:35,store:410,delivery:290}]
const result={resultId:'saved-result',columns:[{key:'day',label:'日期',kind:'date'},{key:'sales',label:'销售额',kind:'number',unit:'元'},{key:'orders',label:'订单数',kind:'number',unit:'单'},{key:'store',label:'堂食',kind:'number',unit:'元'},{key:'delivery',label:'外卖',kind:'number',unit:'元'}],rows,sources:[{fileId:'book',sheetId:'sales',range:'A4:E6'}]}
const scope={workspaceId:'default',runId:'demo'}
const artifacts=[{id:'image',kind:'image',title:'脚本生成的渠道对比',name:'channels.png',mimeType:'image/png',sizeBytes:8192,width:640,height:320,createdAt:'2026-11-29T00:00:00Z',scope},{id:'file',kind:'file',title:'经营分析报告',name:'经营分析报告.xlsx',mimeType:'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',sizeBytes:18522,createdAt:'2026-11-29T00:00:00Z',scope},{id:'chart',kind:'chart',title:'可继续选择的交互图表',name:'经营图表.chart.json',mimeType:'application/json',sizeBytes:1200,createdAt:'2026-11-29T00:00:00Z',scope}]
function chart(mode){const base={resultId:result.resultId,title:'销售额与订单数',type:'combo',xKey:'day',yKey:'sales',series:[{yKey:'sales',type:'bar'},{yKey:'orders',type:'line',axis:'right'}]};if(mode==='stacked')Object.assign(base,{title:'渠道销售构成',type:'bar',series:[{yKey:'store',stack:'sales'},{yKey:'delivery',stack:'sales'}]});if(mode==='horizontal')Object.assign(base,{title:'横向渠道对比',type:'bar',orientation:'horizontal',series:[{yKey:'store',stack:'sales'},{yKey:'delivery',stack:'sales'}]});if(mode==='panels')Object.assign(base,{title:'销售额与订单分面',series:[{yKey:'sales',type:'bar',panelId:'money'},{yKey:'orders',type:'line',panelId:'volume'}],panels:[{id:'money',title:'销售金额'},{id:'volume',title:'订单数量'}]});if(mode==='gaps')return{chartId:mode,spec:base,result:{...result,columns:result.columns.map(c=>c.key==='orders'?{...c,label:'占比',unit:'%'}:c),rows:[{day:rows[0].day,sales:0,orders:42},{day:rows[1].day,sales:null,orders:0},{day:rows[2].day,orders:7}]}};return{chartId:mode,spec:base,result}}
function image(){const canvas=document.createElement('canvas');canvas.width=640;canvas.height=320;const c=canvas.getContext('2d');c.fillStyle='#fff';c.fillRect(0,0,640,320);c.fillStyle='#171717';c.font='22px sans-serif';c.fillText('渠道销售额对比',28,38);c.strokeStyle='#ddd';c.beginPath();c.moveTo(55,62);c.lineTo(55,266);c.lineTo(610,266);c.stroke();[520,540,410].forEach((v,i)=>{c.fillStyle='#1447e6';c.fillRect(100+i*170,266-v/3,45,v/3);c.fillStyle='#32775c';c.fillRect(147+i*170,266-rows[i].delivery/3,45,rows[i].delivery/3);c.fillStyle='#525252';c.font='14px sans-serif';c.fillText(rows[i].day.slice(5),112+i*170,292)});return canvas.toDataURL('image/png')}
const calls=[];const api={async list(){return artifacts},async preview(){return{mimeType:'image/png',dataUrl:image()}},async chart(){return chart('combo')},async open(id){calls.push(['open',id])},async reveal(id){calls.push(['reveal',id])},async copyImage(id){calls.push(['copyImage',id])},async save(id){calls.push(['save',id]);return true}}
window.chartFixture={calls,reference:null,options(){return [...document.querySelectorAll('.dianzhi-chart-workspace .dianzhi-chart-plot')].map(el=>getInstanceByDom(el)?.getOption())},point(series,index){const el=document.querySelector('.dianzhi-chart-workspace .dianzhi-chart-plot'),instance=getInstanceByDom(el),option=instance.getOption();return instance.convertToPixel({seriesIndex:series},[option.xAxis[0].data[index],option.series[series].data[index]])}}
function App(){const[mode,setMode]=useState('combo');const[active,setActive]=useState(true);window.chartFixture.setActive=setActive;return <><nav aria-label='图表测试场景' style={{display:'flex',flexWrap:'wrap',gap:12,padding:16}}>{['combo','stacked','horizontal','panels','gaps','images'].map(name=><button key={name} onClick={()=>setMode(name)}>{name}</button>)}</nav><div style={{height:650}} hidden={!active}><ChartWorkspace active={active} payload={mode==='images'?null:chart(mode)} charts={mode==='images'?[]:['combo','stacked','horizontal','panels'].map(name=>({chart:chart(name)}))} resolveSource={()=>({fileName:'门店销售.xlsx',sheetName:'销售明细'})} onLocateSource={reference=>{window.chartFixture.located=reference}} onGoToData={()=>{}} onAskAssistant={reference=>{window.chartFixture.reference=reference}}/></div><div style={{maxWidth:760,padding:24,margin:'auto'}}><h2>助手生成的产物</h2><GeneratedArtifacts artifacts={artifacts} api={api}/></div></>};createRoot(document.getElementById('root')).render(<App/>);
`
const fixtureId = join(frontend, '__artifacts_fixture.tsx').replaceAll('\\', '/')
const server = await createServer({ root: frontend, configFile: join(frontend, 'vite.config.ts'), server: { host: '127.0.0.1', port: 0, strictPort: false }, plugins: [{
  name: 'artifacts-test-fixture', enforce: 'pre', resolveId(id) { if (id === '/__artifacts_fixture.tsx') return fixtureId }, load(id) { if (id === fixtureId) return source },
  configureServer(server) { server.middlewares.use(async (request, response, next) => {
    if (request.url !== '/__artifacts_fixture.html') { next(); return }
    response.setHeader('Content-Type', 'text/html'); response.end(await server.transformIndexHtml(request.url, '<!doctype html><html lang="zh-CN"><head><meta charset="UTF-8"></head><body><div id="root"></div><script type="module" src="/__artifacts_fixture.tsx"></script></body></html>'))
  }) },
}] })
let browser
try {
  await server.listen()
  browser = await chromium.launch({ executablePath: process.env.CHROME_PATH ?? 'C:/Program Files/Google/Chrome/Application/chrome.exe', headless: true })
  const page = await browser.newPage({ viewport: { width: 1180, height: 960 } }), errors = []
  await page.context().grantPermissions(['clipboard-read', 'clipboard-write'])
  page.on('pageerror', (error) => errors.push(error.message))
  await page.goto(`http://127.0.0.1:${server.httpServer.address().port}/__artifacts_fixture.html`)
  await page.waitForFunction(() => window.chartFixture?.options()[0]?.series?.length === 2)
  assert.equal(await page.getByRole('button', { name: '询问助手', exact: true }).count(), 0)
  assert.equal(await page.getByRole('button', { name: '单独查看', exact: true }).count(), 0)
  let options = await page.evaluate(() => window.chartFixture.options()[0])
  assert.deepEqual(options.series.map((series) => series.type), ['bar', 'line']); assert.equal(options.yAxis.length, 2)
  assert.deepEqual(options.series.map((series) => series.data), [[840,920,700],[42,46,35]])
  const box = await page.locator('.dianzhi-chart-workspace .dianzhi-chart-plot').boundingBox(), point = await page.evaluate(() => window.chartFixture.point(1, 0))
  await page.mouse.click(box.x + point[0], box.y + point[1])
  await page.getByRole('button', { name: '询问助手', exact: true }).click()
  assert.deepEqual(await page.evaluate(() => window.chartFixture.reference.columns.map((column) => column.key)), ['day','orders'])
  const workspace = page.getByRole('region', { name: '分析图表', exact: true })
  await workspace.getByRole('button', { name: '数据来源', exact: true }).click()
  const sources = page.getByRole('dialog', { name: '数据来源详情', exact: true })
  await sources.getByText('门店销售.xlsx', { exact: true }).waitFor()
  assert.equal(await workspace.locator('.dianzhi-chart-sources').count(), 0)
  await page.screenshot({ path: join(output, 'compact-chart-sources.png') })
  await page.evaluate(() => window.chartFixture.setActive(false))
  await sources.waitFor({ state: 'hidden' })
  await page.evaluate(() => window.chartFixture.setActive(true))
  await workspace.getByRole('button', { name: '数据来源', exact: true }).click()
  await sources.getByRole('button', { name: '门店销售.xlsx', exact: true }).click()
  assert.deepEqual(await page.evaluate(() => window.chartFixture.located), { fileId: 'book', sheetId: 'sales', range: 'A4:E6' })
  const hoverPoint = async (index) => {
    const area = await workspace.locator('.dianzhi-chart-plot').first().boundingBox()
    const coordinates = await page.evaluate((index) => window.chartFixture.point(1, index), index)
    await page.mouse.move(area.x + coordinates[0], area.y + coordinates[1])
  }
  await hoverPoint(0)
  await page.locator('.chart-tooltip-row').getByText('840 元', { exact: true }).waitFor()
  await page.locator('.chart-tooltip-row').getByText('42 单', { exact: true }).waitFor()
  await workspace.getByRole('button', { name: '显示销售额', exact: true }).click()
  await page.waitForFunction(() => Object.values(window.chartFixture.options()[0].legend[0].selected).filter(Boolean).length === 1)
  await hoverPoint(0)
  await page.waitForFunction(() => [...document.querySelectorAll('.dianzhi-chart-workspace .chart-tooltip-row')].length === 1)
  await page.locator('.chart-tooltip-row').getByText('42 单', { exact: true }).waitFor()
  await workspace.locator('.dianzhi-chart-plot').focus(); await page.keyboard.press('Home'); await page.keyboard.press('Shift+End')
  await page.getByRole('toolbar', { name: '图表选区操作' }).getByRole('button', { name: '询问助手', exact: true }).click()
  assert.deepEqual(await page.evaluate(() => window.chartFixture.reference.columns.map((column) => column.key)), ['day','orders'])
  await workspace.locator('.dianzhi-chart-plot').focus(); await page.keyboard.press('Home'); await page.keyboard.press('Shift+End')
  await page.getByRole('toolbar', { name: '图表选区操作' }).getByRole('button', { name: '复制', exact: true }).click()
  assert.equal((await page.evaluate(() => navigator.clipboard.readText())).replaceAll('\r\n', '\n'), '日期\t订单数（单）\n2026-11-29\t42\n2026-11-30\t46\n2026-12-01\t35')
  await workspace.getByText('已复制 3 行 × 2 列', { exact: true }).waitFor()
  await page.setViewportSize({ width: 1024, height: 900 })
  assert.equal(await workspace.getByRole('button', { name: '显示销售额', exact: true }).getAttribute('aria-pressed'), 'false')
  await page.screenshot({ path: join(output, 'filtered-1024.png') })
  await page.setViewportSize({ width: 1180, height: 960 })
  await workspace.getByRole('button', { name: '显示全部', exact: true }).click()
  await workspace.getByRole('button', { name: '显示销售额', exact: true }).click()
  assert.equal(await workspace.getByRole('button', { name: '显示销售额', exact: true }).getAttribute('aria-pressed'), 'false')
  await workspace.getByRole('button', { name: '显示全部', exact: true }).click()
  await page.waitForFunction(() => Object.values(window.chartFixture.options()[0].legend[0].selected).every(Boolean))
  await page.screenshot({ path: join(output, 'combo-wide.png') })
  await page.getByRole('button', { name: 'stacked', exact: true }).click()
  await page.waitForFunction(() => window.chartFixture.options()[0]?.series[0]?.stack)
  options = await page.evaluate(() => window.chartFixture.options()[0]); assert.equal(options.series[0].stack, options.series[1].stack)
  await page.getByRole('button', { name: 'horizontal', exact: true }).click()
  await page.waitForFunction(() => window.chartFixture.options()[0]?.yAxis[0]?.type === 'category')
  await page.screenshot({ path: join(output, 'horizontal-wide.png') })
  await page.getByRole('button', { name: 'panels', exact: true }).click()
  await page.waitForFunction(() => window.chartFixture.options().length === 2)
  await page.locator('.dianzhi-chart-workspace .dianzhi-chart-plot').nth(1).focus()
  await page.keyboard.press('Home'); await page.keyboard.press('Shift+End')
  await page.getByRole('button', { name: '询问助手', exact: true }).click()
  assert.deepEqual(await page.evaluate(() => window.chartFixture.reference.columns.map((column) => column.key)), ['day','orders'])
  await page.screenshot({ path: join(output, 'panels-wide.png') })
  await workspace.getByRole('radio', { name: '查看图表：销售额与订单数', exact: true }).click()
  await page.waitForFunction(() => window.chartFixture.options().length === 1 && window.chartFixture.options()[0].yAxis.length === 2)
  await page.getByRole('button', { name: '放大查看：脚本生成的渠道对比' }).click()
  const viewer = page.getByRole('dialog', { name: '脚本生成的渠道对比' })
  await viewer.waitFor(); await viewer.getByRole('img', { name: '脚本生成的渠道对比' }).waitFor()
  await viewer.getByRole('img', { name: '脚本生成的渠道对比', exact: true }).click({ button: 'right' })
  await page.getByRole('menuitem', { name: '复制图片', exact: true }).click()
  await page.waitForFunction(() => window.chartFixture.calls.some(([action,id]) => action === 'copyImage' && id === 'image'))
  await viewer.getByRole('group', { name: '图片操作 脚本生成的渠道对比', exact: true }).focus()
  await page.keyboard.press('Shift+F10')
  await page.getByRole('menuitem', { name: '下载图片', exact: true }).click()
  await page.waitForFunction(() => window.chartFixture.calls.some(([action,id]) => action === 'save' && id === 'image'))
  await page.screenshot({ path: join(output, 'image-preview-wide.png') })
  await page.keyboard.press('Escape')
  assert.equal(await page.getByRole('button', { name: '放大查看：脚本生成的渠道对比' }).evaluate((node) => node === document.activeElement), true)
  await page.getByRole('button', { name: '查看图表', exact: true }).click()
  await page.getByRole('dialog', { name: '可继续选择的交互图表' }).locator('canvas').waitFor()
  await page.keyboard.press('Escape')
  await page.locator('[data-kind="file"]').getByRole('button', { name: /^更多文件操作/ }).click()
  await page.getByRole('menuitem', { name: '另存为', exact: true }).click()
  assert.deepEqual(await page.evaluate(() => window.chartFixture.calls.at(-1)), ['save','file'])
  await page.getByRole('button', { name: 'gaps', exact: true }).click()
  await page.waitForFunction(() => window.chartFixture.options()[0]?.series[0]?.data[0] === 0)
  await hoverPoint(0)
  await page.locator('.chart-tooltip-row').getByText('0 元', { exact: true }).waitFor()
  await page.locator('.chart-tooltip-row').getByText('42 %', { exact: true }).waitFor()
  await hoverPoint(1)
  await page.locator('.chart-tooltip-row').getByText('空值', { exact: true }).waitFor()
  await page.locator('.chart-tooltip-row').getByText('0 %', { exact: true }).waitFor()
  await hoverPoint(2)
  await page.locator('.chart-tooltip-row').getByText('缺失', { exact: true }).waitFor()
  await page.screenshot({ path: join(output, 'zero-empty-missing-tooltip.png') })
  await page.setViewportSize({ width: 440, height: 900 })
  await page.getByRole('button', { name: 'combo', exact: true }).click()
  await page.evaluate(() => window.scrollTo(0,0))
  await page.waitForFunction(() => document.documentElement.scrollWidth <= innerWidth)
  assert.equal(await page.evaluate(() => [...document.querySelectorAll('.dianzhi-chart-scroll')].every((element) => element.scrollWidth <= element.clientWidth + 1)), true)
  await page.screenshot({ path: join(output, 'combo-narrow.png') })
  await page.locator('.generated-artifacts').scrollIntoViewIfNeeded()
  await page.screenshot({ path: join(output, 'artifacts-narrow.png') })
  await page.getByRole('button', { name: 'images', exact: true }).click()
  await workspace.getByRole('heading', { name: '还没有分析图表' }).waitFor()
  assert.equal(await workspace.locator('.generated-artifacts, [data-kind], img').count(), 0)
  assert.deepEqual(errors, [])
  console.log(JSON.stringify({ passed: true, screenshots: output, checks: ['actual combo and dual axes', 'stack and horizontal', 'direct legend toggling and restore', 'floating selection toolbar and clipboard data', 'compact source popover and source navigation', 'hidden workspace closes portal overlays', 'visible-series-only tooltip and references', 'legend survives selection and resize', 'zero vs empty vs missing with units', 'multi-panel selected metric references', 'unified image preview, right-click and keyboard copy/download, focus return', 'persisted chart preview', 'file action menu', '1024px and 440px overflow', 'chart-only empty state', 'zero browser errors'] }, null, 2))
} finally { await browser?.close(); await server.close() }
