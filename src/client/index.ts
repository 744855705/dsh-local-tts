/**
 * Browser half of dsh-local-tts: the "语音朗读" page in the settings panel.
 *
 * Built, not hand-assembled. The Host calls travel over a generated Remote contribution, and a
 * contribution reaches the browser only by being mounted: `ctx.remote.$mount` is what publishes
 * `remote.localTts`. The descriptors travel inside this bundle because the module table resolves
 * whole packages, not their `/remote` subpaths.
 * @module dsh-local-tts/client
 */
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-api-remotes/client'
import type { PrepareStep } from '../types.ts'
import { createElement as h, useCallback, useEffect, useState } from 'react'
import localTtsRemote from 'dsh-local-tts-remote'

/** The Client Remote namespace this plugin mounts. */
interface LocalTtsRemote {
  catalog(): Promise<unknown>
  follow(signal: AbortSignal): AsyncIterable<unknown>
  prepare(id: string): Promise<unknown>
  cancelPreparation(id: string): Promise<unknown>
  selectProvider(id: string): Promise<unknown>
  setVoice(voice: string): Promise<unknown>
  saveReference(name: string, wavBase64: string, transcript: string): Promise<unknown>
  removeReference(name: string): Promise<unknown>
}
/** Section namespace for the locale table. */
const NS = 'local-tts'

const ZH = {
  'nav': '语音朗读',
  'title': '语音朗读',
  'subtitle': '在这台机器上朗读回复。模型按需下载，推理后端只编译一份，所有音色共用。',
  'device': '设备',
  'device.line': '后端 {backend}，可用显存 {gb} GB',
  'empty': '这台机器上没有可以运行的语音模型。',
  'offered': '可用 {offered} 个',
  'refused': '本机不支持 {refused} 个',
  'select': '使用',
  'selected': '正在使用',
  'install': '下载并准备',
  'retry': '重试',
  'cancel': '取消',
  'preparing': '准备中',
  'ready': '已就绪',
  'unprepared': '未安装',
  'failed': '失败',
  'refused.label': '不可用',
  'step.check': '检查本地资源',
  'step.model': '下载模型文件',
  'step.verify': '校验模型文件',
  'step.load': '编译并加载推理后端',
  'step.pending': '等待',
  'step.running': '进行中',
  'step.complete': '完成',
  'step.failed': '失败',
  'step.cancelled': '已取消',
  'step.download': '下载源码包',
  'step.compile': '编译推理后端',
  'voice': '默认音色',
  'references': '参考声音',
  'references.hint': '上传一段 3–30 秒的录音，支持参考声音的模型就能用它朗读。所有模型共用这些录音。',
  'references.name': '名字',
  'references.transcript': '录音里说的内容',
  'references.file': '选择 WAV 文件',
  'references.add': '添加',
  'references.remove': '删除',
  'references.seconds': '{seconds} 秒',
  'references.none': '还没有添加参考声音。',
  'references.unsupported': '这个模型不支持参考声音，可以先选一个支持的模型再管理。',
  'references.needsTranscript': '请填写录音里说的内容。',
  'error': '操作失败：{message}',
  'loading': '正在读取…',
}
const EN = {
  'nav': 'Read aloud',
  'title': 'Read aloud',
  'subtitle': 'Read replies with a voice on this machine. Models download on demand and one compiled backend serves every voice.',
  'device': 'Device',
  'device.line': '{backend} backend, {gb} GB of usable memory',
  'empty': 'No speech model can run on this machine.',
  'offered': '{offered} available',
  'refused': '{refused} not supported here',
  'select': 'Use',
  'selected': 'In use',
  'install': 'Download and prepare',
  'retry': 'Retry',
  'cancel': 'Cancel',
  'preparing': 'Preparing',
  'ready': 'Ready',
  'unprepared': 'Not installed',
  'failed': 'Failed',
  'refused.label': 'Unavailable',
  'step.check': 'Check local resources',
  'step.model': 'Download model files',
  'step.verify': 'Verify model files',
  'step.load': 'Compile and load the runtime',
  'step.pending': 'Waiting',
  'step.running': 'Running',
  'step.complete': 'Done',
  'step.failed': 'Failed',
  'step.cancelled': 'Cancelled',
  'step.download': 'Download runtime source',
  'step.compile': 'Compile runtime',
  'voice': 'Default voice',
  'references': 'Reference recordings',
  'references.hint': 'Upload 3–30 seconds of speech; models that accept a reference can then read with it. Every model shares these recordings.',
  'references.name': 'Name',
  'references.transcript': 'Words in the recording',
  'references.file': 'Choose a WAV file',
  'references.add': 'Add',
  'references.remove': 'Remove',
  'references.seconds': '{seconds} s',
  'references.none': 'No reference recording yet.',
  'references.unsupported': 'This model does not accept a reference recording; pick one that does to manage them.',
  'references.needsTranscript': 'Write down the words spoken in the recording.',
  'error': 'Failed: {message}',
  'loading': 'Reading…',
}

/** Minimal translator: the host locale service switches dictionaries when it is present. */
function translator(locale) {
  const language = String(locale?.language ?? 'zh').toLowerCase()
  const dictionary = language.startsWith('zh') ? ZH : EN
  return (key, values) => {
    const text = dictionary[key] ?? ZH[key] ?? key
    if (values === undefined) return text
    return text.replace(/\{(\w+)\}/gu, (_match, name) => String(values[name] ?? ''))
  }
}

const styles = {
  section: { display: 'grid', gap: 16, padding: '4px 0' },
  row: { display: 'grid', gap: 4, padding: '10px 12px', border: '1px solid var(--dsw-alias-border-subtle, #2a3140)', borderRadius: 8 },
  rowHead: { display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' },
  dot: (tone) => ({ width: 8, height: 8, borderRadius: 4, display: 'inline-block',
    background: { ready: '#3fb950', failed: '#f85149', refused: '#6b7280', running: '#d29922', idle: '#6b7280' }[tone] ?? '#6b7280' }),
  meta: { color: 'var(--dsw-alias-text-secondary, #8b949e)', fontSize: 12 },
  grow: { flex: 1, minWidth: 120 },
  steps: { listStyle: 'none', margin: '6px 0 0', padding: 0, display: 'grid', gap: 4, fontSize: 12 },
  progress: { width: '100%', height: 6 },
  input: { padding: '4px 8px', border: '1px solid var(--dsw-alias-border-subtle, #2a3140)', borderRadius: 6,
    background: 'var(--dsw-alias-bg-base, transparent)', color: 'inherit' },
  error: { color: '#f85149', fontSize: 12 },
  muted: { color: 'var(--dsw-alias-text-secondary, #8b949e)', fontSize: 12 },
}

function toneOf(row) {
  if (!row.runnable) return 'refused'
  const phase = row.state?.phase
  if (phase === 'ready') return 'ready'
  if (phase === 'failed') return 'failed'
  if (['downloading', 'checking', 'extracting', 'verifying', 'loading'].includes(phase)) return 'running'
  return 'idle'
}

/** Bytes of one step as a short label, or null when the step carries none. */
function bytesOf(step: PrepareStep): string | null {
  if (step.totalBytes === undefined) {
    return step.completedBytes === undefined ? null : (step.completedBytes / 1e6).toFixed(1) + ' MB'
  }
  return ((step.completedBytes ?? 0) / 1e6).toFixed(1) + ' / ' + (step.totalBytes / 1e6).toFixed(1) + ' MB'
}

/** Human label for the sub-operation a step reports. */
function noteOf(note: string, t: (key: string) => string): string {
  return t('step.' + note)
}

function statusOf(row, t) {
  if (!row.runnable) return row.reason ?? t('refused.label')
  const phase = row.state?.phase
  if (phase === 'ready') return t('ready')
  if (phase === 'failed') return t('failed')
  if (['downloading', 'checking', 'extracting', 'verifying', 'loading'].includes(phase)) return t('preparing')
  return t('unprepared')
}

function StepList({ row, t }) {
  const steps = row.state?.steps
  if (!Array.isArray(steps) || steps.length === 0) return null
  // The weights and the runtime source download at the same time, so each step draws its own bar
  // from its own bytes; a phase-level total could only describe one of them.
  return h('ol', { style: styles.steps }, steps.map((step: PrepareStep) => {
    const bytes = bytesOf(step)
    return h('li', { key: step.kind, style: { display: 'grid', gap: 3 } },
      h('div', { style: { display: 'flex', gap: 8, alignItems: 'center' } },
        h('span', { style: styles.meta, 'aria-hidden': true }, step.status === 'complete' ? '✓'
          : step.status === 'failed' ? '✗' : step.status === 'running' ? '…' : '·'),
        h('span', { style: styles.meta, color: step.status === 'complete' ? '#3fb950' : undefined }, t('step.' + step.kind)),
        h('span', { style: styles.meta }, t('step.' + step.status)),
        step.note === undefined ? null : h('span', { style: styles.meta }, noteOf(step.note, t)),
        bytes === null ? null : h('span', { style: styles.meta }, bytes)),
      step.status === 'running' && step.totalBytes !== undefined
        ? h('progress', { style: styles.progress, value: step.completedBytes ?? 0, max: step.totalBytes })
        : null)
  }))
}

function VoiceSection({ catalog, t, onSelect, onInstall, onCancel, onSetVoice, busy, error }) {
  const rows = catalog.voices ?? []
  const offered = rows.filter((row) => row.runnable)
  const refused = rows.length - offered.length
  return h('section', { style: styles.section },
    h('div', null,
      h('h3', { style: { margin: 0 } }, t('title')),
      h('p', { style: styles.muted }, t('subtitle')),
      h('p', { style: styles.meta }, t('device') + ': ' + t('device.line', {
        backend: catalog.device?.backend ?? 'cpu', gb: Math.round((catalog.device?.usableBytes ?? 0) / 1073741824),
      })),
      h('p', { style: styles.meta }, t('offered', { offered: offered.length }) + ' · ' + t('refused', { refused }))),
    error === undefined ? null : h('p', { style: styles.error, role: 'alert' }, t('error', { message: error })),
    offered.length === 0 ? h('p', { style: styles.muted }, t('empty')) : null,
    rows.map((row) => h('div', { key: row.id, style: styles.row, 'data-voice': row.id },
      h('div', { style: styles.rowHead },
        h('span', { 'aria-hidden': true, style: styles.dot(toneOf(row)) }),
        h('strong', { style: styles.grow }, row.label),
        h('span', { style: styles.meta }, row.device === 'cpu' ? 'CPU' : 'GPU'),
        h('span', { style: styles.meta }, (row.downloadBytes / 1e9).toFixed(1) + ' GB'),
        h('span', { style: styles.meta }, statusOf(row, t)),
        row.runnable
          ? (row.selected
            ? h('span', { style: styles.meta }, t('selected'))
            : h('button', { type: 'button', style: styles.input, disabled: busy, onClick: () => onSelect(row.id) }, t('select')))
          : null,
        row.runnable && row.state?.phase !== 'ready'
          ? h('button', { type: 'button', style: styles.input, disabled: busy, onClick: () => onInstall(row.id) }, t('install'))
          : null,
        row.runnable && ['downloading', 'checking', 'extracting', 'verifying', 'loading'].includes(row.state?.phase)
          ? h('button', { type: 'button', style: styles.input, disabled: busy, onClick: () => onCancel(row.id) }, t('cancel'))
          : null),
      row.state?.phase === 'failed' ? h('p', { style: styles.error }, row.state.message) : null,
      h(StepList, { row, t }),
      row.runnable && row.ready
        ? h('label', { style: { display: 'flex', gap: 8, alignItems: 'center', marginTop: 6 } },
          h('span', { style: styles.meta }, t('voice')),
          h('select', { style: styles.input, defaultValue: row.voices[0],
            onChange: (event) => onSetVoice(event.target.value) },
            row.voices.map((voice) => h('option', { key: voice, value: voice }, voice))),
          row.clone ? h('span', { style: styles.meta }, '可克隆') : null)
        : null)))
}

function ReferenceSection({ catalog, t, onAdd, onRemove, busy, error }) {
  const [name, setName] = useState('')
  const [transcript, setTranscript] = useState('')
  const [file, setFile] = useState(undefined)
  const [localError, setLocalError] = useState(undefined)
  const selected = (catalog.voices ?? []).find((row) => row.selected)
  const supports = selected === undefined ? false : selected.clone === true
  const submit = async () => {
    setLocalError(undefined)
    if (file === undefined) return
    if (transcript.trim() === '') { setLocalError(t('references.needsTranscript')); return }
    const buffer = await file.arrayBuffer()
    let binary = ''
    const bytes = new Uint8Array(buffer)
    for (let index = 0; index < bytes.length; index += 1) binary += String.fromCharCode(bytes[index])
    await onAdd(name.trim() === '' ? file.name.replace(/\.wav$/iu, '') : name.trim(), btoa(binary), transcript.trim())
    setName(''); setTranscript(''); setFile(undefined)
  }
  return h('section', { style: styles.section },
    h('h3', { style: { margin: 0 } }, t('references')),
    h('p', { style: styles.muted }, t('references.hint')),
    supports ? null : h('p', { style: styles.muted }, t('references.unsupported')),
    error === undefined ? null : h('p', { style: styles.error, role: 'alert' }, t('error', { message: error })),
    localError === undefined ? null : h('p', { style: styles.error, role: 'alert' }, localError),
    (catalog.references ?? []).length === 0
      ? h('p', { style: styles.muted }, t('references.none'))
      : h('ul', { style: styles.steps }, catalog.references.map((reference) => h('li', { key: reference.name, style: styles.rowHead },
        h('span', { style: styles.grow }, reference.name + ' · ' + t('references.seconds', { seconds: reference.seconds })),
        h('span', { style: styles.meta }, reference.transcript.slice(0, 40)),
        h('button', { type: 'button', style: styles.input, disabled: busy, onClick: () => onRemove(reference.name) }, t('references.remove'))))),
    h('div', { style: { display: 'grid', gap: 8, opacity: supports ? 1 : 0.5 } },
      h('input', { style: styles.input, placeholder: t('references.name'), value: name,
        disabled: !supports || busy, onChange: (event) => setName(event.target.value) }),
      h('input', { style: styles.input, placeholder: t('references.transcript'), value: transcript,
        disabled: !supports || busy, onChange: (event) => setTranscript(event.target.value) }),
      h('div', { style: styles.rowHead },
        h('input', { type: 'file', accept: 'audio/wav,audio/x-wav,.wav', disabled: !supports || busy,
          onChange: (event) => setFile(event.target.files?.[0]) }),
        h('button', { type: 'button', style: styles.input, disabled: !supports || busy || file === undefined,
          onClick: submit }, t('references.add')))))
}

/** Page body: reads the catalogue once, then follows it. */
function LocalTtsPage({ ctx, locale }) {
  const t = translator(locale)
  const [catalog, setCatalog] = useState(undefined)
  const [error, setError] = useState(undefined)
  const [busy, setBusy] = useState(false)
  const reload = useCallback(async () => {
    const result = await requireService(ctx).catalog()
    if (result?.ok === false) { setError(result.error?.message ?? String(result.error)); return }
    // Clear the previous failure before publishing: a page that succeeded must not keep
    // showing the error it left behind.
    setError(undefined)
    setCatalog(result?.ok === true ? result.value : result)
  }, [ctx])
  useEffect(() => {
    let cancelled = false
    void reload().catch((failure) => { if (!cancelled) setError(failure instanceof Error ? failure.message : String(failure)) })
    const controller = new AbortController()
    void (async () => {
      try {
        for await (const view of requireService(ctx).follow(controller.signal)) {
          if (cancelled) return
          setCatalog(view?.ok === true ? view.value : view)
        }
      } catch (failure) {
        if (!cancelled && failure?.name !== 'AbortError') setError(failure instanceof Error ? failure.message : String(failure))
      }
    })()
    return () => { cancelled = true; controller.abort() }
  }, [ctx, reload])
  const run = async (action) => {
    setBusy(true); setError(undefined)
    try {
      const result = await action()
      if (result?.ok === false) setError(result.error?.message ?? String(result.error))
      else await reload()
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : String(failure))
    } finally { setBusy(false) }
  }
  // A failure is shown before the loading state: a request that never completes otherwise
  // reads as an endless spinner while the reason sits in state, unseen.
  if (error !== undefined && catalog === undefined) {
    return h('div', { style: styles.section },
      h('p', { style: styles.error, role: 'alert' }, t('error', { message: error })),
      h('button', { type: 'button', style: styles.input, onClick: () => { setError(undefined); void reload().catch((failure) => { setError(failure instanceof Error ? failure.message : String(failure)) }) } }, t('retry')))
  }
  if (catalog === undefined) return h('p', { style: styles.muted }, t('loading'))
  return h('div', { style: styles.section },
    h(VoiceSection, { catalog, t, busy, error,
      onSelect: (id) => { void run(() => requireService(ctx).selectProvider(id)) },
      onInstall: (id) => { void run(() => requireService(ctx).prepare(id)) },
      onCancel: (id) => { void run(() => requireService(ctx).cancelPreparation(id)) },
      onSetVoice: (voice) => { void run(() => requireService(ctx).setVoice(voice)) } }),
    h(ReferenceSection, { catalog, t, busy, error,
      onAdd: (name, base64, transcript) => run(() => requireService(ctx).saveReference(name, base64, transcript)),
      onRemove: (name) => run(() => requireService(ctx).removeReference(name)) }))
}

/** Namespace the Host publishes once the contribution is mounted. */
const SERVICE = 'remote.localTts'

/**
 * Read the Remote namespace, or explain why it is missing.
 * @param ctx - client plugin context.
 * @returns the mounted namespace.
 * @throws when the contribution has not been mounted.
 */
function requireService(ctx: Context): LocalTtsRemote {
  const service = (ctx.get(SERVICE) ?? null) as LocalTtsRemote | null
  if (service === null) throw new Error('dsh-local-tts 的后台服务没有挂载（' + SERVICE + '）')
  return service
}

/** The context the section body renders with; set once by {@link apply}. */
let sectionContext: Context

/** Section body: hands the plugin context to the page. */
function LocalTtsSection(): unknown {
  return h(LocalTtsPage, { ctx: sectionContext, locale: undefined })
}

/**
 * Services the browser half reaches through `ctx`. `remote` publishes the Host methods and
 * `slots` carries the section; Cordis refuses both property reads unless they are declared here.
 * `locale` is deliberately absent: the label falls back without it, and a required service that
 * may be missing would cost the entry.
 */
export const inject = ['remote', 'slots']

/**
 * Mount the Remote contribution, then draw the settings section.
 * @param ctx - client plugin context.
 * @returns disposer joining the section and the Remote.
 */
export async function apply(ctx: Context): Promise<() => Promise<void>> {
  sectionContext = ctx
  const unmount = await ctx.remote.$mount(localTtsRemote)
  // Registered in the plugin body rather than inside an effect: the section is the reason the
  // client half exists, and a section that only appears once some other service wakes up is a
  // section the user reports as missing.
  const section = ctx.slots.inject('settings.section', () => ctx.slots.register({
    name: 'settings.section',
    id: 'local-tts',
    // Immediately after 「语音输入」 (dsh-voice-anywhere, order 70): the two are the same story —
    // one turns speech into text, the other text into speech — so the menu keeps them together.
    order: 71,
    locale: NS,
    label: readNavLabel,
  }, LocalTtsSection as never))
  ctx.effect(() => async () => { await section() }, 'dsh-local-tts: settings section')
  return async () => { await unmount() }
}

/**
 * Read the sidebar label in the user's language.
 *
 * The locale service is optional here: a page that cannot read it still shows its own text, so a
 * missing service must not cost the entry.
 * @returns the label for this section in the settings navigation.
 */
function readNavLabel(): string {
  try {
    const locale = sectionContext?.locale as { getSnapshot?: () => { language?: string } } | undefined
    return translator(locale?.getSnapshot?.())('nav')
  } catch {
    return ZH.nav
  }
}