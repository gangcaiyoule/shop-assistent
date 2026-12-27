import { useState, type FormEvent } from 'react'
import { ArrowLeft, Bell, Globe, LoaderCircle, Save } from '@/components/icons'
import type { Workspace } from '../../../../desktop/chat-contract'
import type { TaskDefinition, TaskInput, TaskSchedule } from '../../../../desktop/task-contract'
import { localDateTimeToISO, localDateTimeValue, validTimezone } from '../../../../desktop/scheduler/schedule'
import { Alert, AlertDescription } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import { Field, FieldContent, FieldDescription, FieldError, FieldGroup, FieldLabel, FieldLegend, FieldSet } from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import { Select, SelectContent, SelectGroup, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Switch } from '@/components/ui/switch'
import { Textarea } from '@/components/ui/textarea'
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group'
import { errorMessage } from '@/lib/errors'
import { TaskDatePicker } from './task-date-picker'
import { TaskTimePicker } from './task-time-picker'

const frequencyNames: Record<TaskSchedule['kind'], string> = { daily: '每天', weekly: '每周', interval: '固定间隔', once: '仅一次' }
const weekDays = [{ day: 1, label: '一' }, { day: 2, label: '二' }, { day: 3, label: '三' }, { day: 4, label: '四' }, { day: 5, label: '五' }, { day: 6, label: '六' }, { day: 0, label: '日' }]
type EditorProps = { task?: TaskDefinition; workspaces: Workspace[]; defaultWorkspaceId: string; onSave: (value: TaskInput & { id?: string }) => Promise<void>; onBack: () => void }

export function TaskEditor({ task, workspaces, defaultWorkspaceId, onSave, onBack }: EditorProps) {
  const [title, setTitle] = useState(task?.title ?? '')
  const [prompt, setPrompt] = useState(task?.prompt ?? '')
  const [workspaceId, setWorkspaceId] = useState(task?.workspaceId ?? defaultWorkspaceId)
  const [kind, setKind] = useState<TaskSchedule['kind']>(task?.schedule.kind ?? 'daily')
  const [timezone, setTimezone] = useState(task?.timezone ?? 'Asia/Shanghai')
  const [time, setTime] = useState(task?.schedule.kind === 'daily' || task?.schedule.kind === 'weekly' ? task.schedule.time : '09:00')
  const [days, setDays] = useState(task?.schedule.kind === 'weekly' ? task.schedule.days.map(String) : ['1', '2', '3', '4', '5'])
  const [minutes, setMinutes] = useState(task?.schedule.kind === 'interval' ? String(task.schedule.minutes) : '60')
  const [onceAt, setOnceAt] = useState(localDateTimeValue(task?.schedule.kind === 'once' ? task.schedule.at : new Date(Date.now() + 3_600_000).toISOString(), task?.timezone ?? 'Asia/Shanghai'))
  const [enabled, setEnabled] = useState(task?.enabled ?? true)
  const [notify, setNotify] = useState(task?.notifyOnFinish ?? true)
  const [webEnabled, setWebEnabled] = useState(task?.webEnabled ?? true)
  const [errors, setErrors] = useState<Record<string, string>>({})
  const [saveError, setSaveError] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)

  function clearError(field: string) {
    setErrors((previous) => { const { [field]: _removed, ...remaining } = previous; return remaining })
  }

  async function submit(event: FormEvent) {
    event.preventDefault()
    const next: Record<string, string> = {}
    if (!title.trim()) next.title = '请填写任务名称。'
    if (!prompt.trim()) next.prompt = '请填写任务内容。'
    if (!workspaces.some((workspace) => workspace.id === workspaceId && workspace.available)) next.workspace = '请选择可用的工作目录。'
    if (!validTimezone(timezone)) next.timezone = '请填写有效的 IANA 时区，例如 Asia/Shanghai。'
    if ((kind === 'daily' || kind === 'weekly') && !/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(time)) next.time = '请选择有效的执行时间。'
    if (kind === 'weekly' && !days.length) next.days = '请至少选择一天。'
    if (kind === 'interval' && (!Number.isInteger(Number(minutes)) || Number(minutes) < 1 || Number(minutes) > 525600)) next.minutes = '执行间隔需为 1 至 525600 的整数分钟。'
    let schedule: TaskSchedule = { kind: 'daily', time }
    if (kind === 'weekly') schedule = { kind, time, days: days.map(Number) }
    if (kind === 'interval') schedule = { kind, minutes: Number(minutes) }
    if (kind === 'once') {
      try {
        if (!/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(onceAt.split('T')[1] ?? '')) throw new Error('请选择有效的执行时间。')
        const at = localDateTimeToISO(onceAt, timezone)
        const unchanged = task?.schedule.kind === 'once' && Date.parse(task.schedule.at) === Date.parse(at) && task.enabled
        if (enabled && Date.parse(at) <= Date.now() && !unchanged) next.onceAt = '单次任务的执行时间必须晚于现在。'
        schedule = { kind, at }
      } catch (error) { next.onceAt = errorMessage(error, '请选择执行日期和时间。') }
    }
    setErrors(next); setSaveError(null)
    if (Object.keys(next).length) {
      const controls: Record<string, string> = { title: 'task-title', prompt: 'task-prompt', workspace: 'task-workspace', time: 'task-time', minutes: 'task-minutes', onceAt: /^(?:[01]\d|2[0-3]):[0-5]\d$/.test(onceAt.split('T')[1] ?? '') ? 'task-once-at' : 'task-once-time', timezone: 'task-timezone', days: 'task-frequency' }
      requestAnimationFrame(() => document.getElementById(controls[Object.keys(next)[0]])?.focus())
      return
    }
    setSaving(true)
    try {
      await onSave({ id: task?.id, title: title.trim(), prompt: prompt.trim(), workspaceId, schedule,
        timezone, enabled, notifyOnFinish: notify, webEnabled, references: task?.references, kind: task?.kind, builtinId: task?.builtinId })
    } catch (error) { setSaveError(errorMessage(error, '保存任务失败，请重试。')) }
    finally { setSaving(false) }
  }

  return <form className="dianzhi-task-editor" onSubmit={submit} noValidate>
    <div className="dianzhi-task-section-heading">
      <div><h1>{task ? '编辑任务' : '新建任务'}</h1><p>告诉助手要做什么，再安排执行时间。</p></div>
      <Button type="button" variant="ghost" onClick={onBack} disabled={saving}><ArrowLeft data-icon="inline-start" />返回任务</Button>
    </div>
    {saveError && <Alert variant="destructive"><AlertDescription>{saveError}</AlertDescription></Alert>}
    <FieldGroup>
      <Field data-invalid={!!errors.title}>
        <FieldLabel htmlFor="task-title">任务名称</FieldLabel>
        <Input id="task-title" autoFocus maxLength={80} value={title} onChange={(event) => { setTitle(event.target.value); clearError('title') }} aria-invalid={!!errors.title} aria-describedby={errors.title ? 'task-title-error' : undefined} disabled={saving} placeholder="给任务起一个便于辨认的名称" />
        <FieldError id="task-title-error">{errors.title}</FieldError>
      </Field>
      <Field data-invalid={!!errors.prompt}>
        <FieldLabel htmlFor="task-prompt">任务内容</FieldLabel>
        <Textarea id="task-prompt" value={prompt} maxLength={10000} rows={6} onChange={(event) => { setPrompt(event.target.value); clearError('prompt') }} disabled={saving} aria-invalid={!!errors.prompt} aria-describedby="task-prompt-help task-prompt-error" placeholder="描述需要助手完成的工作、使用的数据，以及希望得到的结果。" />
        <FieldDescription id="task-prompt-help">每次执行会新建独立的运行环境，读取所选工作目录中的文件。</FieldDescription>
        <FieldError id="task-prompt-error">{errors.prompt}</FieldError>
      </Field>
      <Field data-invalid={!!errors.workspace}>
        <FieldLabel htmlFor="task-workspace">工作目录</FieldLabel>
        <Select value={workspaceId} onValueChange={(value) => { setWorkspaceId(value); clearError('workspace') }} disabled={saving}>
          <SelectTrigger id="task-workspace" className="w-full" aria-invalid={!!errors.workspace}><SelectValue placeholder="选择工作目录" /></SelectTrigger>
          <SelectContent><SelectGroup>{workspaces.map((workspace) => <SelectItem key={workspace.id} value={workspace.id} disabled={!workspace.available}>{workspace.name}{!workspace.available ? '（不可用）' : ''}</SelectItem>)}</SelectGroup></SelectContent>
        </Select>
        <FieldDescription className="dianzhi-task-path">{workspaces.find((workspace) => workspace.id === workspaceId)?.path ?? '原工作目录已不可用，请重新选择。'}</FieldDescription>
        <FieldError>{errors.workspace}</FieldError>
      </Field>
      <FieldSet>
        <FieldLegend>执行时间</FieldLegend>
        <FieldGroup>
          <Field>
            <FieldLabel htmlFor="task-frequency">重复方式</FieldLabel>
            <Select value={kind} onValueChange={(value) => setKind(value as TaskSchedule['kind'])} disabled={saving}>
              <SelectTrigger id="task-frequency" className="w-full"><SelectValue /></SelectTrigger>
              <SelectContent><SelectGroup>{Object.entries(frequencyNames).map(([value, label]) => <SelectItem key={value} value={value}>{label}</SelectItem>)}</SelectGroup></SelectContent>
            </Select>
          </Field>
          {kind === 'weekly' && <Field data-invalid={!!errors.days}>
            <FieldLabel>每周几执行</FieldLabel>
            <ToggleGroup type="multiple" variant="outline" value={days} onValueChange={(value) => { setDays(value); clearError('days') }} disabled={saving} aria-label="每周执行日期" className="dianzhi-task-weekdays">
              {weekDays.map(({ day, label }) => <ToggleGroupItem key={day} value={String(day)} aria-label={`星期${label}`}>{label}</ToggleGroupItem>)}
            </ToggleGroup>
            <FieldError>{errors.days}</FieldError>
          </Field>}
          {kind === 'interval' ? <Field data-invalid={!!errors.minutes}>
            <FieldLabel htmlFor="task-minutes">间隔分钟数</FieldLabel>
            <Input id="task-minutes" type="number" min={1} max={525600} step={1} inputMode="numeric" value={minutes} onChange={(event) => { setMinutes(event.target.value); clearError('minutes') }} disabled={saving} aria-invalid={!!errors.minutes} />
            <FieldError>{errors.minutes}</FieldError>
          </Field> : kind === 'once' ? <>
            <Field data-invalid={!!errors.onceAt}>
              <FieldLabel htmlFor="task-once-at">执行日期</FieldLabel>
              <TaskDatePicker id="task-once-at" value={onceAt.split('T')[0]} timezone={timezone} onChange={(date) => { setOnceAt(`${date}T${onceAt.split('T')[1] ?? '09:00'}`); clearError('onceAt') }} disabled={saving} invalid={!!errors.onceAt} />
            </Field>
            <Field data-invalid={!!errors.onceAt} data-disabled={saving}>
              <FieldLabel htmlFor="task-once-time">执行时间</FieldLabel>
              <TaskTimePicker id="task-once-time" value={onceAt.split('T')[1] ?? ''} onChange={(time) => { setOnceAt(`${onceAt.split('T')[0]}T${time}`); clearError('onceAt') }} disabled={saving} invalid={!!errors.onceAt} aria-describedby="task-once-at-error task-once-zone-help" />
              <FieldDescription id="task-once-zone-help">按 {timezone || '所选时区'} 的当地时间执行。</FieldDescription>
              <FieldError id="task-once-at-error">{errors.onceAt}</FieldError>
            </Field>
          </> : <Field data-invalid={!!errors.time} data-disabled={saving}>
            <FieldLabel htmlFor="task-time">执行时间</FieldLabel>
            <TaskTimePicker id="task-time" value={time} onChange={(time) => { setTime(time); clearError('time') }} disabled={saving} invalid={!!errors.time} aria-describedby={errors.time ? 'task-time-error' : undefined} />
            <FieldError id="task-time-error">{errors.time}</FieldError>
          </Field>}
          <Field data-invalid={!!errors.timezone}>
            <FieldLabel htmlFor="task-timezone">时区</FieldLabel>
            <Input id="task-timezone" list="task-timezones" value={timezone} onChange={(event) => { setTimezone(event.target.value.trim()); clearError('timezone'); clearError('onceAt') }} disabled={saving} aria-invalid={!!errors.timezone} />
            <datalist id="task-timezones"><option value="Asia/Shanghai" /><option value="Asia/Hong_Kong" /><option value="Asia/Tokyo" /><option value="Europe/London" /><option value="America/New_York" /></datalist>
            <FieldDescription>默认北京时间。单次任务的日期和时间也按此时区解释。</FieldDescription>
            <FieldError>{errors.timezone}</FieldError>
          </Field>
        </FieldGroup>
      </FieldSet>
      <FieldSet>
        <FieldLegend>执行选项</FieldLegend>
        <FieldGroup>
          <Field orientation="horizontal"><FieldContent><FieldLabel htmlFor="task-web"><Globe aria-hidden="true" />允许联网查询</FieldLabel><FieldDescription>任务需要外部信息时，助手可以搜索和阅读网页。</FieldDescription></FieldContent><Switch id="task-web" checked={webEnabled} onCheckedChange={setWebEnabled} disabled={saving} /></Field>
          <Field orientation="horizontal"><FieldContent><FieldLabel htmlFor="task-notify"><Bell aria-hidden="true" />完成后通知我</FieldLabel><FieldDescription>执行成功或失败后发送桌面通知，结果保存在执行记录中。</FieldDescription></FieldContent><Switch id="task-notify" checked={notify} onCheckedChange={setNotify} disabled={saving} /></Field>
          <Field orientation="horizontal"><FieldContent><FieldLabel htmlFor="task-enabled">启用任务</FieldLabel><FieldDescription>关闭后保留配置，暂停后续自动执行。</FieldDescription></FieldContent><Switch id="task-enabled" checked={enabled} onCheckedChange={setEnabled} disabled={saving} /></Field>
        </FieldGroup>
      </FieldSet>
    </FieldGroup>
    <div className="dianzhi-task-form-footer"><Button type="button" variant="outline" disabled={saving} onClick={onBack}>取消编辑</Button><Button type="submit" disabled={saving}>{saving ? <LoaderCircle data-icon="inline-start" className="animate-spin motion-reduce:animate-none" /> : <Save data-icon="inline-start" />}{saving ? '正在保存…' : '保存任务'}</Button></div>
  </form>
}
