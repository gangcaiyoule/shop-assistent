import { useEffect, useState, type FormEvent, type ReactNode } from 'react'
import type { Workspace } from '../../../../desktop/chat-contract'
import type { FeishuConnectionState, FeishuSaveInput, FeishuStatus } from '../../../../desktop/feishu/contract'
import { CheckCircle2, CircleAlert, ExternalLink, HardDrive, LoaderCircle, SlidersHorizontal, XCircle } from '@/components/icons'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Field, FieldDescription, FieldLabel } from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Switch } from '@/components/ui/switch'
import './settings-workspace.css'

const FOLLOW = '__follow__'

const states: Record<FeishuConnectionState, { label: string; tone: 'default' | 'secondary' | 'destructive' | 'outline' }> = {
  disabled: { label: '已停用', tone: 'outline' },
  unconfigured: { label: '未配置', tone: 'secondary' },
  connecting: { label: '正在连接', tone: 'secondary' },
  connected: { label: '已连接', tone: 'default' },
  reconnecting: { label: '正在重连', tone: 'secondary' },
  failed: { label: '连接失败', tone: 'destructive' },
}

export type SettingsWorkspaceProps = {
  status: FeishuStatus | null
  busy: boolean
  error: string | null
  workspaces: Workspace[]
  currentWorkspaceId?: string
  onSave: (input: FeishuSaveInput) => Promise<boolean>
  onApprove: (openId: string) => Promise<boolean>
  onDismiss: (openId: string) => Promise<boolean>
  headerActions?: ReactNode
}

export function SettingsWorkspace({ status, busy, error, workspaces, currentWorkspaceId, onSave, onApprove, onDismiss, headerActions }: SettingsWorkspaceProps) {
  const [appId, setAppId] = useState(status?.appId ?? '')
  const [secret, setSecret] = useState('')
  const [enabled, setEnabled] = useState(status?.enabled ?? false)
  const [workspaceId, setWorkspaceId] = useState(status?.workspaceId ?? FOLLOW)

  // The form follows status changes from the main process, but never overwrites in-progress typing.
  useEffect(() => { setAppId(status?.appId ?? '') }, [status?.appId])
  useEffect(() => { setEnabled(status?.enabled ?? false) }, [status?.enabled])
  useEffect(() => { setWorkspaceId(status?.workspaceId ?? FOLLOW) }, [status?.workspaceId])

  const state = states[status?.state ?? 'unconfigured']
  const chosenWorkspaceId = workspaceId === FOLLOW ? currentWorkspaceId : workspaceId
  const chosenWorkspace = workspaces.find((workspace) => workspace.id === chosenWorkspaceId)
  const pending = status?.pending ?? []
  const allowed = status?.allowedOpenIds ?? []

  function input(next: { enabled?: boolean; allowedOpenIds?: string[] } = {}): FeishuSaveInput {
    return {
      enabled: next.enabled ?? enabled,
      appId,
      ...(secret.trim() ? { secret: secret.trim() } : {}),
      ...(workspaceId === FOLLOW ? {} : { workspaceId }),
      ...(next.allowedOpenIds ? { allowedOpenIds: next.allowedOpenIds } : {}),
    }
  }

  async function submit(event: FormEvent) {
    event.preventDefault()
    if (await onSave(input())) setSecret('')
  }

  async function disconnect() {
    if (await onSave(input({ enabled: false }))) {
      setEnabled(false)
      setSecret('')
    }
  }

  async function removeAllowed(openId: string) {
    await onSave(input({ allowedOpenIds: allowed.filter((value) => value !== openId) }))
  }

  return <section className="dianzhi-settings-workspace" aria-label="设置">
    <header className="dianzhi-settings-header">
      <span><SlidersHorizontal aria-hidden="true" />设置</span>
      <div className="dianzhi-settings-header-actions">{headerActions}</div>
    </header>
    <div className="dianzhi-settings-scroll">
      <div className="dianzhi-settings-content">
        <div className="dianzhi-settings-heading">
          <h1>飞书接入</h1>
          <p>在飞书里直接给店知派活、追问结果，定时任务完成后也会把汇报发给你。</p>
        </div>

        {error && <Alert variant="destructive">
          <XCircle aria-hidden="true" />
          <AlertTitle>没有保存成功</AlertTitle>
          <AlertDescription><p>{error}</p></AlertDescription>
        </Alert>}

        <form className="dianzhi-settings-section" onSubmit={submit}>
          <div className="dianzhi-settings-section-head">
            <div><h2>连接</h2><p>使用飞书企业自建应用的凭证，保存后自动建立长连接。</p></div>
            <Badge variant={state.tone}>{state.label}</Badge>
          </div>

          <div className="dianzhi-settings-toggle">
            <div><strong>启用飞书接入</strong><p>关闭后不再接收飞书消息，定时任务也不会推送到飞书。</p></div>
            <Switch checked={enabled} onCheckedChange={setEnabled} aria-label="启用飞书接入" disabled={busy} />
          </div>

          <div className="dianzhi-settings-fields">
            <Field>
              <FieldLabel htmlFor="feishu-app-id">App ID</FieldLabel>
              <Input id="feishu-app-id" value={appId} onChange={(event) => setAppId(event.target.value)}
                placeholder="cli_xxxxxxxxxxxxxxxx" spellCheck={false} autoComplete="off" disabled={busy} />
              <FieldDescription>飞书开放平台「凭证与基础信息」里的 App ID，格式为 cli_ 加 16 位字符。</FieldDescription>
            </Field>
            <Field>
              <FieldLabel htmlFor="feishu-app-secret">App Secret</FieldLabel>
              <Input id="feishu-app-secret" type="password" value={secret} onChange={(event) => setSecret(event.target.value)}
                placeholder={status?.secretSet ? '已保存，留空表示不修改' : '填写应用的 App Secret'}
                autoComplete="new-password" spellCheck={false} disabled={busy} />
              <FieldDescription>只保存在本机，使用系统加密；保存后不会再显示。</FieldDescription>
            </Field>
            <Field>
              <FieldLabel htmlFor="feishu-workspace">默认工作区</FieldLabel>
              <Select value={workspaceId} onValueChange={setWorkspaceId} disabled={busy || !workspaces.length}>
                <SelectTrigger id="feishu-workspace" className="w-full"><SelectValue placeholder="跟随当前对话" /></SelectTrigger>
                <SelectContent>
                  <SelectItem value={FOLLOW}>跟随桌面端当前对话</SelectItem>
                  {workspaces.map((workspace) => <SelectItem key={workspace.id} value={workspace.id}>
                    {workspace.name}{workspace.available ? '' : '（不可用）'}
                  </SelectItem>)}
                </SelectContent>
              </Select>
              <FieldDescription>
                飞书新建对话时使用这个工作区；已有对话会跟随它自己的工作区。当前：{chosenWorkspace?.name ?? '跟随对话'}。
              </FieldDescription>
            </Field>
          </div>

          {status?.lastError && <Alert variant="destructive">
            <CircleAlert aria-hidden="true" />
            <AlertTitle>{status.state === 'failed' ? '连接失败' : '需要处理'}</AlertTitle>
            <AlertDescription><p>{status.lastError}</p></AlertDescription>
          </Alert>}

          <div className="dianzhi-settings-actions">
            <Button type="submit" disabled={busy}>
              {busy ? <><LoaderCircle className="animate-spin motion-reduce:animate-none" data-icon="inline-start" />处理中…</> : <><CheckCircle2 data-icon="inline-start" />保存并连接</>}
            </Button>
            {status?.enabled && <Button type="button" variant="outline" onClick={() => void disconnect()} disabled={busy}>断开连接</Button>}
          </div>
        </form>

        <section className="dianzhi-settings-section">
          <div className="dianzhi-settings-section-head">
            <div><h2>授权</h2><p>只有允许的飞书用户，才能给这台电脑上的店知派活。</p></div>
            <Badge variant="outline">{allowed.length} 人</Badge>
          </div>
          {pending.length > 0 && <div className="dianzhi-settings-pending">
            <p className="dianzhi-settings-label">待授权</p>
            <ul>{pending.map((request) => <li key={request.openId}>
              <div>
                <code>{request.openId}</code>
                <p>{request.chatType === 'group' ? '群聊' : '单聊'} · {request.preview || '（无文字内容）'}</p>
              </div>
              <div className="dianzhi-settings-row-actions">
                <Button type="button" size="sm" disabled={busy} onClick={() => void onApprove(request.openId)}>允许</Button>
                <Button type="button" size="sm" variant="ghost" disabled={busy} onClick={() => void onDismiss(request.openId)}>忽略</Button>
              </div>
            </li>)}</ul>
          </div>}
          {allowed.length > 0
            ? <ul className="dianzhi-settings-people">{allowed.map((openId) => <li key={openId}>
              <code>{openId}</code>
              <Button type="button" size="sm" variant="ghost" disabled={busy} onClick={() => void removeAllowed(openId)}>移除</Button>
            </li>)}</ul>
            : <p className="dianzhi-settings-empty">还没有授权用户。对方在飞书里发消息后会出现在这里，允许之后对话才会执行。</p>}
        </section>

        <section className="dianzhi-settings-section">
          <div className="dianzhi-settings-section-head">
            <div><h2>怎么在飞书里用</h2><p>四步完成应用配置，之后在飞书里搜索应用名就能开始对话。</p></div>
          </div>
          <ol className="dianzhi-settings-steps">
            <li><strong>创建企业自建应用</strong><p>在飞书开放平台创建应用，并在「添加应用能力」里启用机器人。</p>
              <a href="https://open.feishu.cn/app" target="_blank" rel="noreferrer">打开飞书开放平台<ExternalLink aria-hidden="true" /></a></li>
            <li><strong>开通权限</strong><p>接收消息、以应用身份发消息；需要在飞书里收文件时，再添加图片与文件上传权限。</p></li>
            <li><strong>订阅事件</strong><p>添加「接收消息 im.message.receive_v1」，订阅方式选择「使用长连接接收事件」。</p></li>
            <li><strong>发布并使用</strong><p>创建版本并发布；在飞书里搜索应用名开始单聊，或把机器人拉进群再 @ 它。</p></li>
          </ol>
        </section>

        <section className="dianzhi-settings-section">
          <div className="dianzhi-settings-section-head">
            <div><h2>数据与隐私</h2><p>飞书只负责收发消息，分析仍然在这台电脑上完成。</p></div>
          </div>
          <p className="dianzhi-settings-note"><HardDrive aria-hidden="true" />工作文件与对话记录都存于本机；App Secret 使用系统加密保存，不会发送到界面。</p>
          <p className="dianzhi-settings-note"><CircleAlert aria-hidden="true" />店知关闭时机器人会离线，需要保持应用运行才能接收飞书消息。</p>
        </section>
      </div>
    </div>
  </section>
}
