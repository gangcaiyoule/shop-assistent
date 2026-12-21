import test from 'node:test'
import { createServer } from 'node:http'
import { mkdtemp, mkdir, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { runAgent } from '../desktop-dist/agent.mjs'
import { ResearchJobs } from '../desktop-dist/research-jobs.mjs'
import { SteeringInput } from '../desktop-dist/steering.mjs'
import assert from 'node:assert/strict'

test('the SDK wakes the same run when background research finishes', { timeout: 60_000 }, async () => {
  const profile = await mkdtemp(join(tmpdir(), 'lantern-sdk-check-'))
  const plan = id => ({ id, role:'product', source:'jd', objective:id, input:{ action:'search', kind:'product', sources:['jd'], query:id } })
  const steps = []
  let seq = 0
  function sse(res, block) {
    const text = block.type === 'text'
    res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache' })
    const send = obj => res.write(`event: ${obj.type}\ndata: ${JSON.stringify(obj)}\n\n`)
    const usage = { input_tokens: 25, output_tokens: 10 }
    send({ type:'message_start', message:{id:`msg_${++seq}`,type:'message',role:'assistant',model:'test-model',content:[],usage,stop_reason:null,stop_sequence:null} })
    send({ type:'content_block_start',index:0,content_block:text ? {type:'text',text:''} : {type:'tool_use',id:`toolu_${seq}`,name:block.name,input:{}} })
    send({ type:'content_block_delta',index:0,delta:text ? {type:'text_delta',text:block.text} : {type:'input_json_delta',partial_json:JSON.stringify(block.input)} })
    send({ type:'content_block_stop',index:0 })
    send({ type:'message_delta',delta:{stop_reason:text ? 'end_turn' : 'tool_use',stop_sequence:null},usage })
    send({ type:'message_stop' })
    res.end()
  }
  const server = createServer(async (req, res) => {
    let body = ''
    for await (const chunk of req) body += chunk
    if (req.url.includes('count_tokens')) { res.setHeader('Content-Type','application/json'); res.end('{"input_tokens":100}'); return }
    if (!req.url.includes('/v1/messages')) { res.writeHead(404); res.end(); return }
    const request = JSON.parse(body)
    const context = JSON.stringify(request.messages)
    const researchTool = request.tools?.find(tool => tool.name === 'mcp__desktop__research_orchestrator')
    if (!researchTool) { steps.push('metadata'); sse(res,{type:'text',text:'Test'}); return }
    if (!context.includes('mcp__desktop__research_orchestrator')) {
      steps.push('start'); sse(res,{type:'tool_use',name:researchTool.name,input:{tasks:[plan('prices'),plan('reviews')]}})
    } else if (!context.includes('Lantern 调研系统事件')) {
      steps.push('yield'); sse(res,{type:'text',text:'Waiting'})
    } else if (!context.includes('mcp__desktop__research_jobs')) {
      steps.push('wake'); sse(res,{type:'tool_use',name:'mcp__desktop__research_jobs',input:{}})
    } else {
      steps.push('final'); sse(res,{type:'text',text:'ASYNC_RESEARCH_DONE'})
    }
  })
  try {
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
    process.env.ANTHROPIC_BASE_URL = `http://127.0.0.1:${server.address().port}`
    process.env.ANTHROPIC_API_KEY = 'dummy-local-key'
    delete process.env.ANTHROPIC_AUTH_TOKEN
    process.env.CLAUDE_MODEL = 'claude-sonnet-4-6'
    process.env.CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC = '1'
    process.env.NO_PROXY = '127.0.0.1,localhost'
    delete process.env.ANTHROPIC_CUSTOM_HEADERS
    const configDir = join(profile, 'agent'); await mkdir(configDir)
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(new Error('mock timed out')), 45_000)
    const input = new SteeringInput()
    const jobs = new ResearchJobs({jobs:[], corrections:[]}, controller.signal, async () => {}, () => input.notify('【Lantern 调研系统事件】已完成。'))
    let answer = ''
    try {
      // The SDK only talks to the local mock server. The paused-run executor is the real implementation.
      await runAgent({ workspace:profile, configDir, message:'调研竞品的定价和评价', previous:[], steering:input, controller,
        researchJobs:jobs, researchOnly:true, resumeResearch:true, research:{ xhs:{agentConfig:async()=>undefined} },
        emit(event) { if(event.type==='assistant_delta') answer += event.text },
      })
    } finally { clearTimeout(timer) }
    assert.match(answer,/ASYNC_RESEARCH_DONE/)
    assert.deepEqual(steps.filter(s=>s!=='metadata'), ['start','yield','wake','final'])
  }
  finally { server.closeAllConnections(); server.close(); await rm(profile,{recursive:true,force:true,maxRetries:3}) }
})
