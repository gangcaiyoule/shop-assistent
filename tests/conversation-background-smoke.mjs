import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdtemp, readFile, writeFile, rm, unlink } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve, sep } from 'node:path'
import { pathToFileURL } from 'node:url'
import { _electron } from 'playwright-core'
import electron from 'electron'

const root = resolve(import.meta.dirname, '..')
const { createServer } = await import(pathToFileURL(join(root, 'frontend/node_modules/vite/dist/node/index.js')).href)
const name = `conversation-background-test-${randomUUID()}`
const html = join(root, 'frontend', `${name}.html`), source = join(root, 'frontend', `${name}.tsx`)
const workerPath = join(root, 'desktop-dist', `${name}.mjs`)
const temporary = await mkdtemp(join(tmpdir(), 'shop-background-chat-'))
let server, app
try {
  // Stub only the remote model. Use the real worker, persistence, IPC, hook and navigation.
  const worker = (await readFile(join(root, 'desktop-dist/worker.mjs'), 'utf8')).replace(/import \{ runAgent \} from ['"]\.\/agent.mjs['"];?/, `
async function runAgent({emit, controller, message, researchJobs, resumeResearch}) {
  if (message === 'Feishu checkpoint') {
    if (resumeResearch) {
      const execute = async task => {
        if (task.id !== 'pending') throw new Error('A completed research step ran again');
        return {status:'succeeded', findings: ['new evidence']};
      };
      researchJobs.resume(execute);
      await researchJobs.drain();
      emit({type:'assistant_delta', text:researchJobs.list().flatMap(job => job.result.findings).join(' + ')});
      return 'resumed-session';
    }
    await researchJobs.add(['complete','pending'].map(id => ({id, source:'jd', objective:id})), async (task, signal) => {
      if (task.id === 'complete') return {status:'succeeded', findings:['saved evidence']};
      await new Promise(resolve => {
        if (signal.aborted) resolve();
        else signal.addEventListener('abort', resolve, {once:true});
      });
      return {status:'cancelled'};
    });
    while (!researchJobs.checkpoint.jobs[0].result) await new Promise(resolve => setTimeout(resolve, 5));
    emit({type:'assistant_delta', text:'checkpoint ready'});
    await researchJobs.drain();
    controller.signal.throwIfAborted();
    return 'test-session';
  }
  emit({type:'assistant_delta', text: message + ':start;'});
  if (message.startsWith('Feishu ')) emit({type:'tool_start', call_id:message, tool:'Read', input:{}});
  const {existsSync} = await import('node:fs');
  await new Promise((resolve, reject) => {
    const timer = setInterval(() => { if(existsSync(${JSON.stringify(temporary)} + '/' + message + '.done')) { clearInterval(timer); resolve() } }, 25);
    const abort = () => { clearInterval(timer); reject(controller.signal.reason) };
    if(controller.signal.aborted) abort(); else controller.signal.addEventListener('abort', abort, {once:true});
  });
  if (message.startsWith('Feishu ')) emit({type:'tool_result', call_id:message, tool:'Read', ok:true, result:'read'});
  emit({type:'assistant_delta', text: message + ':done;'});
  return 'test-session';
}`)
  assert.ok(worker.includes("text: message + ':start;'"))
  await writeFile(workerPath, worker)
  await writeFile(html, `<html><body><div id="root"></div><script type="module" src="/${name}.tsx"></script></body></html>`)
  await writeFile(source, `
import React from 'react'
import {createRoot} from 'react-dom/client'
import {useConversations} from './src/desktop/use-conversations'
import {ConversationNavigation} from './src/desktop/conversation-navigation'
import {SidebarProvider} from './src/components/ui/sidebar'
import './src/index.css'
function Harness() {
  const chat = useConversations(window.testChat)
  window.chat = chat
  return <SidebarProvider><div>
    <button disabled={chat.restoring} onClick={() => chat.reset()}>新对话</button>
    {chat.snapshot && <ConversationNavigation snapshot={chat.snapshot} disabled={chat.restoring} runningConversationIds={chat.runningConversationIds} onOpen={id=>chat.open(id)} />}
    <pre id="messages">{JSON.stringify(chat.messages)}</pre>
  </div></SidebarProvider>
}
createRoot(document.getElementById('root')).render(<Harness />)
`)
  server = await createServer({root: join(root, 'frontend'), configFile: join(root, 'frontend/vite.config.ts'), server:{host:'127.0.0.1', port:0, strictPort:false}})
  await server.listen()
  const address = server.httpServer.address()
  const preload = join(temporary, 'preload.cjs'), entry = join(temporary, 'main.cjs')
  await writeFile(preload, `const {contextBridge, ipcRenderer} = require('electron'); contextBridge.exposeInMainWorld('testChat', {
    history:()=>ipcRenderer.invoke('call',{action:'history'}), reset:()=>ipcRenderer.invoke('call',{action:'reset'}),
    openConversation:conversationId=>ipcRenderer.invoke('call',{action:'openConversation',conversationId}),
    send:(runId,message,context,options)=>ipcRenderer.invoke('call',{action:'send',runId,message,context,options}),
    sendExternal:(runId,message,conversationId)=>ipcRenderer.invoke('call',{action:'send',runId,message,conversationId}),
    steer:(runId,messageId,message)=>ipcRenderer.invoke('call',{action:'steer',runId,messageId,message}),
    pause:runId=>ipcRenderer.invoke('call',{action:'pause',runId}),
    resume:(conversationId, resumeTaskId)=>ipcRenderer.invoke('call',{action:'send',runId:require('node:crypto').randomUUID(),message:'',conversationId,resumeTaskId}),
    cancelPaused:(conversationId,taskId)=>ipcRenderer.invoke('call',{action:'cancelPaused',conversationId,taskId}),
    cancel:runId=>ipcRenderer.invoke('call',{action:'cancel',runId}),
    selectWorkspace:workspaceId=>ipcRenderer.invoke('call',{action:'selectWorkspace',workspaceId}),
    onEvent:listener=>{const f=(_event,id,event,revision)=>listener(id,event,revision);ipcRenderer.on('event',f);return ()=>ipcRenderer.removeListener('event',f)}
  });`)
  await writeFile(entry, `const {app,BrowserWindow,utilityProcess,ipcMain}=require('electron');
app.whenReady().then(()=>{
 const worker=utilityProcess.fork(${JSON.stringify(workerPath)},[${JSON.stringify(join(temporary,'profile'))}]);
 const pending=new Map(); let seq=0;
 const win=new BrowserWindow({show:false,width:1200,height:900,webPreferences:{preload:${JSON.stringify(preload)},backgroundThrottling:false,sandbox:false}});
 worker.on('message',reply=>{
  if(reply.event) win.webContents.send('event',reply.runId,reply.event,reply.revision);
  else {const p=pending.get(reply.id); if(p){pending.delete(reply.id);reply.error?p.reject(new Error(reply.error)):p.resolve(reply.value)}}
 });
 ipcMain.handle('call',(_event,request)=>new Promise((resolve,reject)=>{const id=String(++seq);pending.set(id,{resolve,reject});worker.postMessage({...request,id})}));
 app.on('before-quit',()=>worker.kill());
 win.loadURL('http://127.0.0.1:${address.port}/${name}.html');
});`)
  const env={...process.env}; delete env.ELECTRON_RUN_AS_NODE
  const launch=()=>_electron.launch({executablePath:electron,args:[entry,`--user-data-dir=${join(temporary,'electron')}`],env})
  app=await launch()
  let page=await app.firstWindow()
  const errors=[]
  page.on('pageerror',error=>{errors.push(error.message);console.error(error.message)})
  await page.waitForFunction(()=>window.chat && !window.chat.restoring)
  await page.evaluate(()=>{window.chat.send('A');})
  await page.waitForFunction(()=>window.chat.messages.some(m=>m.text==='A:start;')).catch(async error=>{ console.error(await page.evaluate(()=>({messages:window.chat.messages, snapshot:window.chat.snapshot, actionError:window.chat.actionError, sending:window.chat.sending})));throw error })
  const a=await page.evaluate(()=>window.chat.snapshot.current.id)
  assert.equal(await page.getByRole('button',{name:'新对话',exact:true}).isEnabled(),true)
  // Duplicate sends to the same conversation remain rejected at the backend.
  assert.match(await page.evaluate(async()=>{try{await window.testChat.send(crypto.randomUUID(),'duplicate');return ''}catch(e){return e.message}}),/正在回复/)
  await page.getByRole('button',{name:'新对话',exact:true}).click()
  await page.waitForFunction(()=>window.chat.isDraft && !window.chat.restoring)
  await page.evaluate(()=>{window.chat.send('B');})
  await page.waitForFunction(()=>window.chat.messages.some(m=>m.text==='B:start;'))
  const b=await page.evaluate(()=>window.chat.snapshot.current.id)
  assert.notEqual(a,b)
  await page.locator('button[title="A"]').click()
  await page.waitForFunction(id=>window.chat.snapshot.current?.id===id && !window.chat.restoring,a)
  assert.equal(await page.evaluate(()=>window.chat.sending),true)
  assert.ok((await page.locator('#messages').innerText()).includes('A:start;'))
  assert.ok(!(await page.locator('#messages').innerText()).includes('B:start;'))
  assert.equal(await page.evaluate(()=>window.chat.steer('guide A')),true)
  await page.waitForFunction(()=>window.chat.messages.some(m=>m.steering?.some(s=>s.text==='guide A')))

  await page.locator('button[title="B"]').click()
  await page.waitForFunction(id=>window.chat.snapshot.current?.id===id && !window.chat.restoring,b)
  assert.ok(!(await page.locator('#messages').innerText()).includes('guide A'))
  assert.equal(await page.evaluate(()=>window.chat.steer('guide B')),true)
  await page.waitForFunction(()=>window.chat.messages.some(m=>m.steering?.some(s=>s.text==='guide B')))
  await page.evaluate(()=>window.chat.cancel())
  await page.waitForFunction(()=>!window.chat.sending)
  assert.equal(await page.evaluate(()=>window.chat.snapshot.current.id),b)
  assert.ok((await page.locator('#messages').innerText()).includes('已停止回复'))
  await page.getByRole('button',{name:'新对话',exact:true}).click()
  await page.waitForFunction(()=>window.chat.isDraft && !window.chat.restoring)
  assert.equal(await page.evaluate(()=>window.testChat.selectWorkspace('default').then(()=>true)),true,'workspace selection is allowed while another conversation runs')
  await page.evaluate(()=>window.chat.setDraft('keep this draft'))
  await writeFile(join(temporary,'A.done'),'done')
  await page.waitForFunction(()=>window.chat.runningConversationIds.length===0)
  assert.equal(await page.evaluate(()=>window.chat.isDraft),true,'background completion must not select its conversation')
  assert.equal(await page.evaluate(()=>window.chat.draft),'keep this draft')
  await page.locator('button[title="A"]').click()
  await page.waitForFunction(id=>window.chat.snapshot.current?.id===id && !window.chat.restoring,a)
  assert.ok((await page.locator('#messages').innerText()).includes('A:done;'))
  assert.ok(!(await page.locator('#messages').innerText()).includes('B:'))
  assert.ok(!(await page.locator('#messages').innerText()).includes('guide B'))
  // Persisted data and selection still agree after all asynchronous completions.
  const state=await page.evaluate(()=>window.testChat.history())
  assert.equal(state.current.id,a)
  assert.equal(state.current.turns[0].finished,true)
  assert.equal(state.current.turns[0].error,undefined)
  await page.reload()
  await page.waitForFunction(()=>window.chat && !window.chat.restoring)
  assert.equal(await page.evaluate(()=>window.chat.snapshot.current.id),a)
  assert.ok((await page.locator('#messages').innerText()).includes('A:done;'))
  // An external send reaches the same worker without calling the renderer hook's send().
  await page.evaluate(async (conversationId) => {
    window.chat.setDraft('unsent paper draft')
    window.external = window.testChat.sendExternal(crypto.randomUUID(), 'Feishu visible', conversationId)
  }, a)
  await page.waitForFunction(() => window.chat.sending && window.chat.messages.some(message =>
    message.pending && message.text === 'Feishu visible:start;' && message.tools?.[0]?.call_id === 'Feishu visible'))
  assert.equal(await page.evaluate(() => window.chat.draft), 'unsent paper draft')
  await writeFile(join(temporary, 'Feishu visible.done'), 'done')
  await page.waitForFunction(() => !window.chat.sending && window.chat.messages.some(message =>
    message.text === 'Feishu visible:start;Feishu visible:done;' && message.tools?.[0]?.ok))
  assert.equal(await page.evaluate(() => window.chat.snapshot.current.id), a)

  const external = randomUUID()
  await page.evaluate((conversationId) => {
    window.external = window.testChat.sendExternal(crypto.randomUUID(), 'Feishu background', conversationId)
  }, external)
  await page.waitForFunction(id => window.chat.runningConversationIds.includes(id), external)
  assert.equal(await page.evaluate(() => window.chat.snapshot.current.id), a)
  await page.reload()
  await page.waitForFunction(id => window.chat?.runningConversationIds.includes(id) && !window.chat.restoring, external)
  assert.equal(await page.evaluate(() => window.chat.snapshot.current.id), a)
  await page.locator('button[title="Feishu background"]').click()
  await page.waitForFunction(id => window.chat.snapshot.current?.id === id && window.chat.sending &&
    window.chat.messages.some(message => message.pending && message.text === 'Feishu background:start;' && message.tools?.length === 1), external)
  await page.locator('button[title="A"]').click()
  await page.waitForFunction(id => window.chat.snapshot.current?.id === id && !window.chat.restoring, a)
  await writeFile(join(temporary, 'Feishu background.done'), 'done')
  await page.waitForFunction(id => !window.chat.runningConversationIds.includes(id), external)
  assert.equal(await page.evaluate(() => window.chat.snapshot.current.id), a)
  await page.locator('button[title="Feishu background"]').click()
  await page.waitForFunction(() => !window.chat.sending && window.chat.messages.some(message =>
    message.text === 'Feishu background:start;Feishu background:done;' && message.tools?.[0]?.ok))
  const research = randomUUID()
  await page.evaluate((id) => { window.external = window.testChat.sendExternal(crypto.randomUUID(), 'Feishu checkpoint', id) }, research)
  await page.locator('button[title="Feishu checkpoint"]').click()
  await page.waitForFunction(() => window.chat.canPause && window.chat.messages.some(message => message.text === 'checkpoint ready'))
  const beforePause = await page.evaluate(async () => (await window.testChat.history()).current.turns.at(-1))
  await page.evaluate(() => window.chat.taskControl('pause'))
  await page.waitForFunction(() => window.chat.paused)
  const paused = await page.evaluate(async () => (await window.testChat.history()).current.turns.at(-1))
  assert.equal(paused.task.id, beforePause.task.id)
  assert.equal(paused.task.state, 'paused')
  assert.equal(paused.researchCheckpoint.jobs[0].result.status, 'succeeded')
  assert.equal(paused.researchCheckpoint.jobs[1].result, undefined)
  await app.close()
  app = await launch()
  page = await app.firstWindow()
  await page.waitForFunction(() => window.chat?.paused)
  await page.evaluate(() => window.chat.taskControl('resume'))
  await page.waitForFunction(() => !window.chat.sending && window.chat.messages.some(message => message.text === 'saved evidence + new evidence'))
  const resumed = await page.evaluate(async () => (await window.testChat.history()).current.turns.at(-1))
  assert.equal(resumed.task.id, beforePause.task.id)
  assert.notEqual(resumed.runId, beforePause.runId)
  assert.equal(resumed.task.state, 'succeeded')
  console.log('PASS: desktop pauses an external research task, restarts, and resumes just the unfinished work with a new run ID.')
  assert.deepEqual(errors,[])
  console.log('PASS: external runs stream in the visible conversation, recover after reload, and finish in the background without changing selection.')
  console.log('PASS: real worker + IPC + React: background A, new B, concurrent execution, switch back with live text, duplicate-send rejection, cancel only B, A completion preserves draft and saves to A.')
} finally {
  await app?.close(); await server?.close()
  await Promise.all([html,source,workerPath].map(path=>unlink(path).catch(()=>{})))
  assert.ok(resolve(temporary).startsWith(resolve(tmpdir())+sep))
  await rm(temporary,{recursive:true,force:true,maxRetries:5})
}
