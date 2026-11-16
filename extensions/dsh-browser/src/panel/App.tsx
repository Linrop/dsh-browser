/**
 * Side panel application: chat with the local dsh agent. Renders
 * conversation from session history and live session events;
 * browser actions are driven by the model through the bridge tools (the panel
 * only shows tool activity cards).
 *
 * @module
 */

import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { BRIDGE_SESSION_PURGE_METHOD } from '@yuxianglin/dsh-bridge-browser/src/protocol.ts'
import type { ServerFrame } from '@yuxianglin/dsh-bridge-browser/src/protocol.ts'
import type { BridgeState } from '../background/bridge.ts'
import { isFollowableUrl, type AffinityTab, type TabAffinityState } from '../background/tab-affinity.ts'
import { resolveTabTarget, type TabTarget } from './tab-target.ts'
import type { RecordingStatus } from '../content/recorder.ts'
import { connectPanel, type PanelApi, type PanelSettings } from './api.ts'
import { currentWindowId, readStoredValue, writeStoredValue } from './extension-context.ts'
import { renderMarkdown } from './markdown.ts'
import whaleUrl from '../../assets/icons/deepseek-256.png'
import type { ApprovalDecision, ApprovalRequest } from '../security/approval.ts'
import { getUiLocale } from '../i18n.ts'
import { PANEL_COPY, type PanelCopy } from './strings.ts'
import type { LiveViewFrame, LiveViewState } from '../background/live-view.ts'
import { isNewerLiveFrame, LiveViewPanel, LiveViewToggle } from './LiveView.tsx'
import { PlusMenu } from './PlusMenu.tsx'
import { COMMAND_MENU_ID, CommandMenu, optionId, type CommandMenuRow } from './CommandMenu.tsx'
import {
  commandLabel,
  commandQuery,
  fallbackCommands,
  filterCommands,
  parseCommandCatalog,
  parseCommandLine,
  type CommandDescriptor,
} from './commands.ts'
import { VoiceInputButton } from './VoiceInputButton.tsx'
import { mergeTranscript } from './voice-input.ts'
import { addQueuedEcho, pruneQueuedEchoes, type QueuedEcho } from './queued-echo.ts'
import { QuestionCard } from './QuestionCard.tsx'
import { MessageImages } from './MessageImages.tsx'
import type { QuestionAnswer } from './questions.ts'
import {
  hasPendingQuestion,
  questionReceiptDisposition,
  removePendingQuestion,
  upsertPendingQuestion,
} from './pending-questions.ts'
import type { PageSelection } from '../selection.ts'
import {
  selectionPromptText,
  selectionSourceLabel,
  splitSelectionMessage,
} from './selection.ts'
import { approvalReadyForSession, approvalSessionToFocus } from './approvals.ts'
import {
  browserTimeZone,
  draftImageDataUrl,
  parseImageAttachmentLimits,
  prepareImageFiles,
  promptContent,
  type DraftImage,
  type ImageAttachmentLimits,
} from './attachments.ts'
import { imageErrorMessage } from './image-errors.ts'
import { AssistantStreamView } from './assistant-stream.ts'
import {
  canAcceptImageSelection,
  emptyComposerDraft,
  restoreSubmittedDraft,
  type ComposerDraft,
} from './composer.ts'
import { isNearScrollBottom } from './scroll.ts'
import {
  latestSessionTitle,
  projectedSessionTitle,
  resumableSessions,
  sessionAcceptsPrompts,
  sessionDisplayTitle,
  sessionTitleFromEvent,
  SessionRuntimeCache,
  type SessionPickerEntry,
} from './sessions.ts'

/** One rendered conversation row. */
import {
  appendLiveRow,
  completeLastTool,
  mergeHistoryRows,
  pendingQuestionFromFrame,
  resolvedQuestionFromFrame,
  rowFromEvent,
  toolSummary,
  type Row,
  type PendingQuestion,
  type ResolvedQuestion,
  type SessionEventView,
} from './events.ts'


/** Whether a catalogue RPC failed only because the conversation is provisional. */
function isProvisionalSessionError(cause: unknown): boolean {
  const message = (cause instanceof Error ? cause.message : String(cause)).trim()
  return /^session\b.*\bnot found\b/iu.test(message)
}

/** Localized failure text for a catalogue RPC, keeping the raw detail visible. */
function commandErrorMessage(headline: string, cause: unknown): string {
  const detail = cause instanceof Error ? cause.message : String(cause)
  return detail === '' ? headline : `${headline}: ${detail}`
}

/** Error text of a command execution that finished unsuccessfully, if any. */
function commandResultText(execution: unknown): string | undefined {
  if (typeof execution !== 'object' || execution === null) return undefined
  const result = (execution as { result?: unknown }).result
  if (typeof result !== 'object' || result === null) return undefined
  if ((result as { kind?: unknown }).kind !== 'error') return undefined
  const text = (result as { text?: unknown }).text
  return typeof text === 'string' && text.trim() !== '' ? text : undefined
}

/** One selectable entry from `session.models` for the composer chip list. */
interface SessionModelOption {
  provider: string
  providerName: string
  id: string
  name: string
}

/** Advisory directory snapshot used by the composer model switcher. */
interface SessionModelDirectory {
  current: { provider: string; model: string; reasoningEffort?: string } | null
  options: SessionModelOption[]
  routable: boolean | null
}

function PlusIcon(): React.JSX.Element {
  return (
    <svg viewBox="0 0 20 20" aria-hidden="true">
      <path d="M10 4.5v11M4.5 10h11" />
    </svg>
  )
}

function TrashIcon(): React.JSX.Element {
  return (
    <svg viewBox="0 0 20 20" aria-hidden="true">
      <path d="M4 6h12M8 6V4.5A1.5 1.5 0 0 1 9.5 3h1A1.5 1.5 0 0 1 12 4.5V6m-7 0 .7 9.1A2 2 0 0 0 7.7 17h4.6a2 2 0 0 0 2-1.9L15 6M8.25 9v4.5M11.75 9v4.5" />
    </svg>
  )
}

function ChevronDownIcon(): React.JSX.Element {
  return (
    <svg viewBox="0 0 20 20" aria-hidden="true">
      <path d="m5.5 7.5 4.5 4.5 4.5-4.5" />
    </svg>
  )
}

function SendIcon(): React.JSX.Element {
  return (
    <svg viewBox="0 0 20 20" aria-hidden="true">
      <path d="M10 15.5v-11M5.5 9 10 4.5 14.5 9" />
    </svg>
  )
}

function QuoteIcon(): React.JSX.Element {
  return (
    <svg viewBox="0 0 20 20" aria-hidden="true">
      <path d="M8.4 5.5 6.9 8.2h1.9v4.8H4.5V8.5l2-3h1.9Zm7 0L13.9 8.2h1.9v4.8h-4.3V8.5l2-3h1.9Z" />
    </svg>
  )
}

function ToolIcon(): React.JSX.Element {
  return (
    <svg viewBox="0 0 20 20" aria-hidden="true">
      <path d="M12.1 3.35a4 4 0 0 0-4.75 5.27l-4.1 4.1a1.85 1.85 0 1 0 2.62 2.62l4.1-4.1a4 4 0 0 0 5.25-4.78l-2.45 2.45-1.9-.5-.5-1.9 2.45-2.45a4 4 0 0 0-.72-.71Z" />
    </svg>
  )
}


function RecordIcon({ active }: { active: boolean }): React.JSX.Element {
  return (
    <svg viewBox="0 0 20 20" aria-hidden="true">
      <circle cx="10" cy="10" r="4.2" fill={active ? 'currentColor' : 'none'} />
      <circle cx="10" cy="10" r="8.2" />
    </svg>
  )
}

function ShieldIcon(): React.JSX.Element {
  return (
    <svg viewBox="0 0 20 20" aria-hidden="true">
      <path d="M10 2.5 16 5v4.2c0 3.8-2.45 6.45-6 8.3-3.55-1.85-6-4.5-6-8.3V5l6-2.5Z" />
      <path d="M10 6.5v4M10 13.5h.01" />
    </svg>
  )
}

/**
 * Pasted clipboard files from the composer; non-file items (plain text) are
 * ignored. Some screenshot sources only expose the file through `items`, so
 * both channels are read and de-duplicated by name/size/type.
 */
function clipboardFiles(data: DataTransfer | null): File[] {
  if (data === null) return []
  const fromFiles = Array.from(data.files ?? []).filter((item): item is File => item instanceof File)
  if (fromFiles.length > 0) return fromFiles
  const fromItems: File[] = []
  for (const item of Array.from(data.items ?? [])) {
    if (item.kind !== 'file') continue
    const file = item.getAsFile()
    if (file !== null) fromItems.push(file)
  }
  return fromItems
}

function tabLabel(tab: AffinityTab | null, unknownTab: string): string {
  const title = tab?.title.trim()
  if (title !== undefined && title !== '') return title
  try {
    const hostname = new URL(tab?.url ?? '').hostname
    return hostname === '' ? unknownTab : hostname
  } catch {
    return unknownTab
  }
}

/** One compact line shown while a turn works on a page the user is not looking at. */
function TabAffinityLine({
  state,
  copy,
  onSwitch,
  onFollow,
}: {
  state: TabAffinityState | null
  copy: PanelCopy
  onSwitch: (tabId: number) => void
  onFollow: () => void
}): React.JSX.Element | null {
  if (state === null) return null
  const lost = state.status === 'lost'
  if (!lost && (state.status !== 'background' || state.active === null)) return null
  const text = lost
    ? copy.tabTarget.closed
    : copy.tabTarget.workingIn(tabLabel(state.controlled, copy.tabTarget.unknownTab))
  const controlledTabId = state.controlled?.tabId
  return (
    <div className={`tab-affinity-line${lost ? ' lost' : ''}`} role="status">
      <span className="tab-affinity-text" title={text}>{text}</span>
      {controlledTabId !== undefined && (
        <button type="button" onClick={() => onSwitch(controlledTabId)}
          aria-label={copy.tabTarget.switchToItTitle} title={copy.tabTarget.switchToItTitle}>
          {copy.tabTarget.switchToIt}
        </button>
      )}
      {state.active !== null && isFollowableUrl(state.active.url) && (
        <button type="button" onClick={onFollow}
          aria-label={copy.tabTarget.useThisPageTitle} title={copy.tabTarget.useThisPageTitle}>
          {copy.tabTarget.useThisPage}
        </button>
      )}
    </div>
  )
}

/** Composer chip naming the page the next message acts on. */
function TabTargetChip({
  target,
  copy,
  onToggle,
}: {
  target: TabTarget
  copy: PanelCopy
  onToggle: () => void
}): React.JSX.Element | null {
  if (target.tab === null && !target.blocked) return null
  const name = target.tab === null ? '' : tabLabel(target.tab, copy.tabTarget.unknownTab)
  const text = target.blocked
    ? copy.tabTarget.noPage
    : target.onActiveTab ? copy.tabTarget.thisPage : name
  const description = target.blocked
    ? copy.tabTarget.noUsablePage
    : target.toggleable
      ? copy.tabTarget.chipToggleTitle(name)
      : copy.tabTarget.chipTitle(name)
  return (
    <button type="button"
      className={`composer-target${target.blocked ? ' blocked' : ''}`}
      disabled={!target.toggleable}
      onClick={onToggle}
      aria-label={description} title={description}>
      <span>{text}</span>
    </button>
  )
}

function ApprovalDialog({
  request,
  onDecision,
  copy,
}: {
  request: ApprovalRequest
  onDecision: (decision: ApprovalDecision) => void
  copy: PanelCopy
}): React.JSX.Element {
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') onDecision('deny')
    }
    window.addEventListener('keydown', onKeyDown)
    return () => { window.removeEventListener('keydown', onKeyDown) }
  }, [request.id, onDecision])

  return (
    <div className="approval-backdrop">
      <section className="approval-dialog" role="alertdialog" aria-modal="true" aria-labelledby="approval-title">
        <div className="approval-rail" aria-hidden="true" />
        <div className="approval-heading">
          <span className="approval-shield"><ShieldIcon /></span>
          <div>
            <span className="eyebrow">{copy.approval.eyebrow}</span>
            <h2 id="approval-title">{request.kind === 'read' ? copy.approval.readTitle : copy.approval.actionTitle}</h2>
          </div>
        </div>
        <div className="approval-detail">
          <span>{copy.approval.request}</span>
          <strong>{request.summary}</strong>
        </div>
        <div className="approval-origins">
          <span>{copy.approval.origins}</span>
          {request.origins.length === 0
            ? <code className="unknown">{copy.approval.unknownOrigin}</code>
            : request.origins.map((origin) => <code key={origin}>{origin}</code>)}
        </div>
        <div className="approval-actions">
          <button className="deny" autoFocus onClick={() => onDecision('deny')}>{copy.approval.deny}</button>
          <button className="allow" onClick={() => onDecision('allow-once')}>{copy.approval.allowOnce}</button>
          {request.kind === 'read' && (
            <button className="read-always" onClick={() => onDecision('always-allow-reads')}>{copy.approval.alwaysAllowReads}</button>
          )}
          {request.kind === 'action' && request.canTrust && request.origins.length === 1 && (
            <button className="session-trust" onClick={() => onDecision('trust-session')}>{copy.approval.trustSession}</button>
          )}
        </div>
        <small className="approval-footnote">
          {request.kind === 'read'
            ? copy.approval.readFootnote
            : copy.approval.actionFootnote}
        </small>
      </section>
    </div>
  )
}

/**
 * A page quote: the highlighted text plus where it came from. The quote is
 * page-authored, so it renders as plain text and never as markdown.
 */
function SelectionQuote({
  selection,
  copy,
  label,
  onRemove,
}: {
  selection: { title: string; url: string; quote: string; truncated: boolean }
  copy: PanelCopy
  label: string
  onRemove?: () => void
}): React.JSX.Element {
  const source = selectionSourceLabel(selection)
  return (
    <div className="page-selection">
      <blockquote className="page-selection-quote" title={selection.quote}>
        {selection.quote}
        {selection.truncated && <span className="page-selection-truncated"> {copy.app.selectionTruncated}</span>}
      </blockquote>
      <div className="page-selection-meta">
        <span className="page-selection-chip">
          <QuoteIcon />
          <span>{label}</span>
          {onRemove !== undefined && (
            <button
              type="button"
              aria-label={copy.app.removeSelection}
              title={copy.app.removeSelection}
              onClick={onRemove}
            >×</button>
          )}
        </span>
        {source !== '' && <span className="page-selection-source" title={selection.url}>{source}</span>}
      </div>
    </div>
  )
}

/**
 * One conversation row body. Memoized: rows are immutable (append/merge copy
 * the array but reuse row objects), so markdown is re-parsed only when a
 * row's text actually changes — typing must not re-render every message.
 */
const MessageBody = memo(function MessageBody({
  row,
  sessionId,
  api,
  copy,
}: {
  row: Row
  sessionId: string
  api: PanelApi
  copy: PanelCopy
}): React.JSX.Element {
  if (row.kind === 'user' || row.kind === 'assistant') {
    // A user message may carry a page quote; show the quote, not its fence.
    const attached = row.kind === 'user' ? splitSelectionMessage(row.text) : null
    const text = attached === null ? row.text : attached.message
    return (
      <div className="body message-body md">
        <MessageImages
          images={row.images ?? []}
          sessionId={sessionId}
          api={api}
          align={row.kind === 'user' ? 'end' : 'start'}
          copy={copy}
        />
        {attached !== null && (
          <SelectionQuote
            selection={attached.selection}
            copy={copy}
            label={copy.app.selectionAttached}
          />
        )}
        {text.trim() !== '' && <div className="md" dangerouslySetInnerHTML={{ __html: renderMarkdown(text) }} />}
      </div>
    )
  }
  return <pre>{row.text}</pre>
})

interface HistoryPage {
  events: { event: SessionEventView }[]
  assistantStream?: unknown
  snapshotId?: string
  projections?: {
    asOfSeq: number
    values: Record<string, unknown>
  }
}

const ToolActivity = memo(function ToolActivity({ row, copy }: { row: Row; copy: PanelCopy }): React.JSX.Element {
  const running = row.status === 'running'
  return (
    <div className={`tool-activity ${running ? 'running' : 'complete'}`} role="status">
      <span className="tool-icon"><ToolIcon /></span>
      <span className="tool-copy">
        <span className="tool-label">{running ? copy.tool.running : copy.tool.complete}</span>
        <span className="tool-summary">{row.text}</span>
      </span>
      <span className="tool-state" aria-label={running ? copy.tool.inProgress : copy.tool.completed}>
        {running ? <span className="spinner" /> : copy.tool.done}
      </span>
    </div>
  )
})

export function App(): React.JSX.Element {
  const locale = useMemo(() => getUiLocale(), [])
  const copy = PANEL_COPY[locale]
  const [api] = useState<PanelApi>(() => connectPanel())
  const [state, setState] = useState<BridgeState>('stopped')
  const [settings, setSettings] = useState<PanelSettings | null>(null)
  const [rows, setRows] = useState<Row[]>([])
  // Prompts the host queued behind a running turn, shown until their durable row lands.
  const [queuedEchoes, setQueuedEchoes] = useState<QueuedEcho[]>([])
  useEffect(() => {
    setQueuedEchoes((current) => pruneQueuedEchoes(current, rows))
  }, [rows])
  const [streamRow, setStreamRow] = useState<Row | null>(null)
  const [draft, setDraft] = useState<ComposerDraft<DraftImage>>(() => emptyComposerDraft())
  const input = draft.text
  const draftImages = draft.images
  const [selection, setSelection] = useState<PageSelection | null>(null)
  const [imageLimits, setImageLimits] = useState<ImageAttachmentLimits | null>(null)
  // Host command catalogue for the `/` menu, cached per session.
  const [commandCatalog, setCommandCatalog] = useState<CommandDescriptor[]>([])
  const [commandCatalogSession, setCommandCatalogSession] = useState<string | null>(null)
  const [commandActive, setCommandActive] = useState(0)
  /** Draft text whose menu the user dismissed with Escape. */
  const commandDismissedRef = useRef<string | null>(null)
  /** Session whose catalogue request is in flight, so typing cannot fan out. */
  const commandLoadingRef = useRef<string | null>(null)
  const [addingImages, setAddingImages] = useState(false)
  const [busy, setBusy] = useState(false)
  const [working, setWorking] = useState(false)
  const [stopping, setStopping] = useState(false)
  const [approvalQueue, setApprovalQueue] = useState<ApprovalRequest[]>([])
  const [tabAffinity, setTabAffinity] = useState<TabAffinityState | null>(null)
  // Active tab for which the user picked the controlled page for the next message.
  const [keepControlledForTab, setKeepControlledForTab] = useState<number | null>(null)
  const activeTabId = tabAffinity?.active?.tabId ?? null
  const tabTarget = resolveTabTarget(tabAffinity, keepControlledForTab !== null && keepControlledForTab === activeTabId)
  useEffect(() => { setKeepControlledForTab(null) }, [activeTabId])
  // An idle send is in flight; its turn has not started working on a page yet.
  const [startingTurn, setStartingTurn] = useState(false)
  const [errorText, setErrorText] = useState<string | null>(null)
  // The raw detail behind one error row (currently voice capture/transcription),
  // kept for the row's tooltip instead of leaking into the localized message.
  const [errorDetail, setErrorDetail] = useState<string | null>(null)
  const setError = useCallback((message: string | null, detail: string | null = null): void => {
    setErrorText(message)
    setErrorDetail(message === null ? null : detail)
  }, [])
  const [showSessionPicker, setShowSessionPicker] = useState(false)
  const [loadingSessions, setLoadingSessions] = useState(false)
  const [sessionChanging, setSessionChanging] = useState(false)
  const [sessionList, setSessionList] = useState<SessionPickerEntry[]>([])
  const [sessionModels, setSessionModels] = useState<SessionModelDirectory | null>(null)
  const [modelSelecting, setModelSelecting] = useState(false)
  const [showModelPicker, setShowModelPicker] = useState(false)
  const modelPickerRef = useRef<HTMLDivElement | null>(null)
  const [sessionTitle, setSessionTitle] = useState<string | null>(null)
  const [resumeHint, setResumeHint] = useState<{ ready: boolean; sessionId: string | null }>({ ready: false, sessionId: null })
  const [questions, setQuestions] = useState<PendingQuestion[]>([])
  const [questionSubmissions, setQuestionSubmissions] = useState<ResolvedQuestion[]>([])
  const approvalQueueRef = useRef<ApprovalRequest[]>([])
  const questionsRef = useRef<PendingQuestion[]>([])
  const questionSubmissionsRef = useRef<ResolvedQuestion[]>([])
  const stoppingRef = useRef(false)
  const addingImagesRef = useRef(false)
  const sendingRef = useRef(false)
  const fileInputRef = useRef<HTMLInputElement | null>(null)
  const textareaRef = useRef<HTMLTextAreaElement | null>(null)
  const imageProjectionRef = useRef<{
    sessionId: string | null
    seq: number
    limits: ImageAttachmentLimits | null
  }>({ sessionId: null, seq: Number.NEGATIVE_INFINITY, limits: null })
  const sessionChangingRef = useRef(false)
  const sessionTransitionRef = useRef(0)
  const sessionInitializationRef = useRef(false)
  const sessionRuntimeRef = useRef(new SessionRuntimeCache())
  const assistantStreamsRef = useRef(new Map<string, AssistantStreamView>())
  const followSnapshotsRef = useRef(new Map<string, {
    id: string
    suffix: SessionEventView[]
    applied?: true
    overflow?: true
  }>())
  const pendingHistoriesRef = useRef(new Map<string, { sessionId: string; history: HistoryPage }>())
  const streamRefreshRef = useRef(new Set<string>())
  const seqRef = useRef(0)
  const sessionRef = useRef<string | null>(null)
  const scrollRef = useRef<HTMLDivElement | null>(null)
  const atBottomRef = useRef(true)
  const [atBottom, setAtBottom] = useState(true)
  const [recording, setRecording] = useState<RecordingStatus | null>(null)
  const [recordingError, setRecordingError] = useState<string | null>(null)
  const [liveEnabled, setLiveEnabled] = useState(false)
  const [liveState, setLiveState] = useState<LiveViewState>({ status: 'off' })
  const [liveFrame, setLiveFrame] = useState<LiveViewFrame | null>(null)
  /** Highest frame sequence seen per tab; older frames are dropped. */
  const liveSeqRef = useRef(new Map<number, number>())
  const liveTabRef = useRef<number | undefined>(undefined)

  const nextSeq = (): number => { seqRef.current += 1; return seqRef.current }

  function syncScrollBottom(): void {
    const element = scrollRef.current
    if (element === null) return
    const next = isNearScrollBottom(element)
    atBottomRef.current = next
    setAtBottom((current) => current === next ? current : next)
  }

  function stickConversationToBottom(): void {
    atBottomRef.current = true
    setAtBottom(true)
  }

  function scrollMessagesToBottom(behavior: ScrollBehavior = 'smooth'): void {
    const element = scrollRef.current
    if (element === null) return
    stickConversationToBottom()
    element.scrollTo({ top: element.scrollHeight, behavior })
  }
  /**
   * Append recognized speech to the current draft and leave the caret at the
   * end, without sending. The draft state stays the only owner of the text.
   */
  function appendTranscript(text: string): void {
    setDraft((current) => ({ ...current, text: mergeTranscript(current.text, text) }))
    setError(null)
    requestAnimationFrame(() => {
      const element = textareaRef.current
      if (element === null) return
      element.focus()
      const end = element.value.length
      element.setSelectionRange(end, end)
    })
  }
  const question = questions[0] ?? null
  const questionSubmitting = question !== null && hasPendingQuestion(questionSubmissions, question)
  const sessionSwitchBlocked = sessionChanging || busy || addingImages || stopping
    || questions.length > 0 || approvalQueue.length > 0
  const sessionReady = sessionAcceptsPrompts(
    state === 'connected',
    sessionChanging,
    sessionRef.current,
  )
  const commandTyping = commandQuery(input)
  const commandRows: CommandMenuRow[] = commandTyping === undefined || !sessionReady || busy
    ? []
    : filterCommands(commandCatalog, commandTyping).map((entry) => ({
      name: entry.name,
      label: commandLabel(entry.name, locale),
      description: entry.description,
    }))
  const commandMenuOpen = commandRows.length > 0 && commandDismissedRef.current !== input
  const plusCommands: CommandMenuRow[] = sessionReady && !busy
    ? commandCatalog.map((entry) => ({
      name: entry.name,
      label: commandLabel(entry.name, locale),
      description: entry.description,
    }))
    : []

  /**
   * Loads the Host command catalogue for the current session once.
   *
   * Both the `/` menu and the plus menu ask for it, so it is a function rather
   * than an effect body. A failure is surfaced instead of swallowed: an empty
   * catalogue used to look identical to "this Host has no commands", which hid
   * real RPC errors from the user.
   */
  const loadCommandCatalog = useCallback(async (force = false): Promise<void> => {
    const id = sessionRef.current
    if (id === null || commandLoadingRef.current === id) return
    if (!force && commandCatalogSession === id) return
    commandLoadingRef.current = id
    try {
      const value = await api.rpc<unknown>('commands.list', { sessionId: id })
      setCommandCatalog(parseCommandCatalog(value))
      setCommandCatalogSession(id)
      setError(null)
    } catch (cause: unknown) {
      // Before the first message the conversation is provisional: the bridge
      // mints the id locally and `commands/list` answers "session not found".
      // Offer the first-party list instead of an error, and refresh it once the
      // conversation really exists.
      if (isProvisionalSessionError(cause)) {
        setCommandCatalog(fallbackCommands(locale))
        setCommandCatalogSession(id)
      } else {
        setCommandCatalog([])
        setError(commandErrorMessage(copy.app.commandMenuFailed, cause))
      }
    } finally {
      if (commandLoadingRef.current === id) commandLoadingRef.current = null
    }
  }, [api, commandCatalogSession, copy.app.commandMenuFailed, locale, setError])

  // The `/` menu needs the catalogue as soon as a slash line is typed. It must
  // not depend on the menu being open: rows need the catalogue, and the menu
  // needs rows, so gating the fetch on the menu deadlocks the first open.
  useEffect(() => {
    if (commandTyping === undefined || !sessionReady) return
    void loadCommandCatalog()
  }, [commandTyping, sessionReady, loadCommandCatalog])

  useEffect(() => {
    setCommandActive((current) => (current >= commandRows.length ? 0 : current))
  }, [commandRows.length])

  /** Complete the draft with one command name and keep the caret in the box. */
  function pickCommand(row: CommandMenuRow): void {
    setDraft((current) => ({ ...current, text: `/${row.name} ` }))
    setCommandActive(0)
    commandDismissedRef.current = null
    requestAnimationFrame(() => textareaRef.current?.focus())
  }

  function replaceQuestions(next: PendingQuestion[]): void {
    questionsRef.current = next
    setQuestions(next)
  }

  function updateApprovalQueue(update: (current: ApprovalRequest[]) => ApprovalRequest[]): void {
    setApprovalQueue((current) => {
      const next = update(current)
      approvalQueueRef.current = next
      return next
    })
  }

  function removeQuestion(target: ResolvedQuestion): void {
    sessionRuntimeRef.current.resolveQuestion(target)
    replaceQuestions(removePendingQuestion(questionsRef.current, target))
    setQuestionBusy(target, false)
  }

  function clearQuestions(): void {
    replaceQuestions([])
    questionSubmissionsRef.current = []
    setQuestionSubmissions([])
  }

  function setQuestionBusy(target: PendingQuestion | ResolvedQuestion, next: boolean): void {
    const current = questionSubmissionsRef.current
    const updated = next
      ? hasPendingQuestion(current, target)
        ? current
        : [...current, { sessionId: target.sessionId, rpcId: target.rpcId }]
      : removePendingQuestion(current, target)
    questionSubmissionsRef.current = updated
    setQuestionSubmissions(updated)
  }

  // Settings: seed from storage; the panel only reads them (no editor).
  /** Preset a sidebar conversation starts in; PTC runs tools in a Python process. */
const DEFAULT_AGENT_PRESET = 'ptc'

/** `chrome.storage.local` key remembering the live-view switch. */
const LIVE_VIEW_KEY = 'liveViewEnabled'

// The live view is a manual switch, and the panel reopens where the user left
  // it: the last choice is restored once per panel, not per tab change.
  useEffect(() => {
    void readStoredValue<boolean>(LIVE_VIEW_KEY).then((stored) => {
      if (stored === true) toggleLiveView(true)
    })
    // eslint-disable-next-line react-hooks/exhaustive-deps -- mount only
  }, [])

  useEffect(() => {
    void readStoredValue<Partial<PanelSettings>>('dshSettings').then((raw) => {
      setSettings({
        bridgeUrl: raw?.bridgeUrl ?? '',
        token: raw?.token ?? '',
        sharePageContent: raw?.sharePageContent ?? 'auto',
        unrestrictedBrowserAccess: raw?.unrestrictedBrowserAccess ?? false,
        trustedActionOrigins: raw?.trustedActionOrigins ?? [],
        approvalNotifications: raw?.approvalNotifications ?? true,
        autoResumeSession: raw?.autoResumeSession ?? true,
        indicatorMode: raw?.indicatorMode ?? 'badge-overlay',
        tabIsolation: raw?.tabIsolation ?? true,
        keepAliveEnabled: raw?.keepAliveEnabled ?? true,
      })
    })
  }, [])

  // 每次连接重启（连接配置变更/断线重连）都新建会话。状态消息逐条监听：
  // React 会把 stopped/connecting 等瞬时状态合并进同一帧渲染，依赖渲染
  // 状态无法可靠观察到"连接已重置"，因此在这里按消息粒度判定。
  const [sessionEpoch, setSessionEpoch] = useState(0)
  const lastStateRef = useRef<BridgeState | null>(null)
  useEffect(() => {
    const offStatus = api.onStatus((next) => {
      setState(next)

      const previous = lastStateRef.current
      lastStateRef.current = next
      if (previous !== null && next !== previous && next === 'stopped') {
        sessionTransitionRef.current += 1
        sessionInitializationRef.current = false
        sessionChangingRef.current = false
        sessionRef.current = null
        setResumeHint({ ready: false, sessionId: null })
        sessionRuntimeRef.current.clear()
        assistantStreamsRef.current.clear()
        followSnapshotsRef.current.clear()
        pendingHistoriesRef.current.clear()
        streamRefreshRef.current.clear()
        stickConversationToBottom()
        setStreamRow(null)
        setRows([])
        setDraft((current) => ({ ...current, images: [] }))
        setImageLimits(null)
        imageProjectionRef.current = { sessionId: null, seq: Number.NEGATIVE_INFINITY, limits: null }
        setSessionModels(null)
        setModelSelecting(false)
        setShowModelPicker(false)
        setSessionTitle(null)
        setLiveEnabled(false)
        setLiveState({ status: 'off' })
        setLiveFrame(null)
        liveSeqRef.current.clear()
        void api.setLiveView(false).catch(() => {})
        setWorking(false)
        setStopping(false)
        setSessionChanging(false)
        setShowSessionPicker(false)
        stoppingRef.current = false
        clearQuestions()
        setSessionEpoch((epoch) => epoch + 1)
      }
    })
    const offEvent = api.onEvent((frame) => { void onFrame(frame) })
    const offApproval = api.onApprovalRequest((request) => {
      updateApprovalQueue((current) => current.some((entry) => entry.id === request.id) ? current : [...current, request])
    })
    const offApprovalResolved = api.onApprovalResolved((id) => {
      updateApprovalQueue((current) => current.filter((request) => request.id !== id))
    })
    const offTabAffinity = api.onTabAffinity(setTabAffinity)
    const offSelection = api.onSelection(setSelection)
    // A side panel has no sender.tab, so it reports its own window; the
    // background answers with whatever that window already had selected.
    void currentWindowId()
      .then((windowId) => { if (windowId !== undefined) return api.registerWindow(windowId) })
      .catch(() => {})
    const offResumeHint = api.onSessionResumeHint((sessionId) => {
      setResumeHint({ ready: true, sessionId })
    })
    const offRecording = api.onRecording((status, failure) => {
      setRecording(status)
      setRecordingError(failure ?? null)
    })
    const offLiveView = api.onLiveView((next) => {
      // A tab switch or a stopped stream invalidates the picture on screen.
      if (next.tabId !== liveTabRef.current || next.status !== 'streaming') setLiveFrame(null)
      liveTabRef.current = next.tabId
      setLiveState(next)
    })
    const offLiveFrame = api.onLiveFrame((incoming) => {
      const previous = liveSeqRef.current.get(incoming.tabId)
      if (!isNewerLiveFrame(previous, incoming.seq)) return
      liveSeqRef.current.set(incoming.tabId, incoming.seq)
      liveTabRef.current = incoming.tabId
      setLiveFrame(incoming)
    })
    void api.requestStatus().catch((cause: unknown) => {
      setError(cause instanceof Error ? cause.message : String(cause))
    })
    return () => {
      offStatus(); offEvent(); offApproval(); offApprovalResolved()
      offTabAffinity(); offSelection(); offResumeHint(); offRecording()
      offLiveView(); offLiveFrame()
    }
  }, [api])

  useEffect(() => {
    if (state === 'connected' && settings !== null && resumeHint.ready && sessionRef.current === null) {
      void initializeSession()
    }
  }, [state, sessionEpoch, settings, resumeHint])

  const queuedApproval = approvalQueue[0]
  useEffect(() => {
    const sessionId = approvalSessionToFocus(
      queuedApproval,
      sessionRef.current,
      sessionChangingRef.current,
      state === 'connected',
    )
    if (sessionId !== undefined && queuedApproval !== undefined) void focusApprovalSession(queuedApproval)
  }, [queuedApproval?.id, queuedApproval?.sessionId, sessionChanging, state])

  // Stick to the newest row only while the user is already near the bottom.
  useLayoutEffect(() => {
    if (!atBottomRef.current) return
    // Scroll before ResizeObserver measures new content, without intermediate
    // smooth-scroll events disabling follow while content keeps growing.
    scrollRef.current?.scrollTo({ top: scrollRef.current.scrollHeight, behavior: 'instant' })
  }, [rows, streamRow, working])

  // Sibling chrome (session picker, question card, errors, attachments) can
  // resize the scrollport without a scroll event; keep bottom state honest.
  useEffect(() => {
    const element = scrollRef.current
    if (element === null || typeof ResizeObserver === 'undefined') return
    syncScrollBottom()
    const observer = new ResizeObserver(() => { syncScrollBottom() })
    observer.observe(element)
    return () => observer.disconnect()
  }, [question, errorText, showSessionPicker, draftImages.length, selection])

  useEffect(() => {
    if (!showModelPicker) return
    const onPointerDown = (event: PointerEvent): void => {
      const root = modelPickerRef.current
      if (root !== null && event.target instanceof Node && root.contains(event.target)) return
      setShowModelPicker(false)
    }
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') setShowModelPicker(false)
    }
    document.addEventListener('pointerdown', onPointerDown, true)
    document.addEventListener('keydown', onKeyDown, true)
    return () => {
      document.removeEventListener('pointerdown', onPointerDown, true)
      document.removeEventListener('keydown', onKeyDown, true)
    }
  }, [showModelPicker])

  function applyImageProjection(sessionId: string, seq: number, value: unknown): void {
    if (sessionRef.current !== sessionId || !Number.isSafeInteger(seq)) return
    const previous = imageProjectionRef.current
    if (previous.sessionId === sessionId && seq <= previous.seq) return
    const limits = parseImageAttachmentLimits(value)
    imageProjectionRef.current = { sessionId, seq, limits }
    setImageLimits(limits)
  }

  function applyHistoryImageProjection(sessionId: string, projections: HistoryPage['projections']): void {
    if (projections === undefined) {
      applyImageProjection(sessionId, -1, undefined)
      return
    }
    const values = projections.values
    applyImageProjection(
      sessionId,
      projections.asOfSeq,
      typeof values === 'object' && values !== null ? values.imageLimits : undefined,
    )
  }

  /** Live frame handling: session events append rows; turn/end reconciles with history. */
  async function onFrame(frame: ServerFrame): Promise<void> {
    if (frame.t !== 'event') return
    if (frame.frame.method === 'session/assistant-stream') {
      const payload = frame.frame.payload as { sessionId?: unknown; snapshotId?: unknown; frame?: unknown } | undefined
      if (typeof payload?.sessionId !== 'string' || typeof payload.frame !== 'object' || payload.frame === null) return
      const sessionId = payload.sessionId
      const stream = assistantStreamsRef.current.get(sessionId) ?? new AssistantStreamView()
      assistantStreamsRef.current.set(sessionId, stream)
      const value = payload.frame as { type?: unknown; baseline?: unknown }
      if (value.type === 'snapshot' && typeof payload.snapshotId === 'string') {
        followSnapshotsRef.current.set(sessionId, { id: payload.snapshotId, suffix: [] })
      }
      const update = value.type === 'snapshot' ? stream.replace(value.baseline) : stream.accept(value)
      if (sessionId !== sessionRef.current) return
      if (value.type === 'snapshot' && typeof payload.snapshotId === 'string') {
        const pending = pendingHistoriesRef.current.get(payload.snapshotId)
        // Only a matching pushed baseline may release a history response that
        // beat it through the RPC channel. Other pending cuts may belong to a
        // newer follower whose baseline is still queued behind this one.
        pendingHistoriesRef.current.delete(payload.snapshotId)
        if (pending !== undefined) applyHistory(sessionId, pending.history)
      }
      setStreamRow(stream.row())
      if (update === 'rebaseline') await rebaselineStream(sessionId)
      return
    }
    const pendingQuestion = pendingQuestionFromFrame(frame.frame)
    if (pendingQuestion !== null) {
      sessionRuntimeRef.current.rememberQuestion(pendingQuestion)
      if (pendingQuestion.sessionId === sessionRef.current) {
        const wasEmpty = questionsRef.current.length === 0
        replaceQuestions(upsertPendingQuestion(questionsRef.current, pendingQuestion))
        if (wasEmpty) setError(null)
      }
      return
    }
    const resolvedQuestion = resolvedQuestionFromFrame(frame.frame)
    if (resolvedQuestion !== null) {
      removeQuestion(resolvedQuestion)
      return
    }
    if (frame.frame.method === 'session/projection'
      && typeof frame.frame.payload === 'object'
      && frame.frame.payload !== null) {
      const projection = frame.frame.payload as {
        sessionId?: unknown
        key?: unknown
        value?: unknown
        seq?: unknown
      }
      if (typeof projection.sessionId === 'string'
        && projection.key === 'imageLimits'
        && typeof projection.seq === 'number') {
        applyImageProjection(projection.sessionId, projection.seq, projection.value)
      }
      return
    }
    const payload = frame.frame.payload as { sessionId?: string; event?: SessionEventView } | undefined
    if (payload?.sessionId === undefined || payload.event === undefined) return
    const followed = followSnapshotsRef.current.get(payload.sessionId)
    if (followed !== undefined && !followed.applied && !followed.overflow) {
      if (followed.suffix.length < 2048) followed.suffix.push(payload.event)
      else {
        followed.overflow = true
        followed.suffix = []
        void rebaselineStream(payload.sessionId)
      }
    }
    const stream = assistantStreamsRef.current.get(payload.sessionId)
    if (stream?.settle(payload.event) && payload.sessionId === sessionRef.current) setStreamRow(stream.row())
    const nextTitle = sessionTitleFromEvent(payload.event)
    if (nextTitle !== undefined && payload.sessionId === sessionRef.current) {
      setSessionTitle(nextTitle)
      return
    }
    if (payload.event.type === 'turn/start') {
      sessionRuntimeRef.current.startTurn(payload.sessionId)
      if (payload.sessionId !== sessionRef.current) return
      stoppingRef.current = false
      setStopping(false)
      setWorking(true)
      return
    }
    if (payload.event.type === 'turn/end') {
      sessionRuntimeRef.current.finishTurn(payload.sessionId)
      if (payload.sessionId !== sessionRef.current) return
      stoppingRef.current = false
      setStopping(false)
      setWorking(false)
      clearQuestions()
      await refreshHistory(payload.sessionId)
      return
    }
    if (payload.sessionId !== sessionRef.current) return
    const row = rowFromEvent(payload.event)
    if (row !== null) {
      setRows((prev) => appendLiveRow(prev, row.kind, row.text, nextSeq(), row.images))
      return
    }
    if (payload.event.type === 'tool/call') {
      setWorking(true)
      const summary = toolSummary(payload.event.data?.name ?? 'tool', payload.event.data?.arguments, locale)
      setRows((prev) => appendLiveRow(prev, 'tool', summary, nextSeq()))
      return
    }
    if (payload.event.type === 'tool/result') {
      // 并入最后一行工具行：调用已完成（不新增行）。
      setRows((prev) => completeLastTool(prev, nextSeq()))
      return
    }
  }

  async function answerQuestion(target: PendingQuestion, answers: QuestionAnswer[]): Promise<void> {
    if (hasPendingQuestion(questionSubmissionsRef.current, target)
      || !hasPendingQuestion(questionsRef.current, target)) return
    setQuestionBusy(target, true)
    setError(null)
    try {
      const receipt = await api.respond(target.rpcId, {
        ok: true,
        value: { sessionId: target.sessionId, answer: { answers } },
      })
      settleQuestionReceipt(target, receipt)
    } catch (cause) {
      if (hasPendingQuestion(questionsRef.current, target)) {
        setError(cause instanceof Error ? cause.message : String(cause))
      }
      setQuestionBusy(target, false)
    }
  }

  async function dismissQuestion(target: PendingQuestion): Promise<void> {
    if (hasPendingQuestion(questionSubmissionsRef.current, target)
      || !hasPendingQuestion(questionsRef.current, target)) return
    setQuestionBusy(target, true)
    setError(null)
    try {
      const receipt = await api.respond(target.rpcId, {
        ok: false,
        error: { code: 'cancelled', message: 'the user dismissed this question request', details: {} },
      })
      settleQuestionReceipt(target, receipt)
    } catch (cause) {
      if (hasPendingQuestion(questionsRef.current, target)) {
        setError(cause instanceof Error ? cause.message : String(cause))
      }
      setQuestionBusy(target, false)
    }
  }

  function settleQuestionReceipt(target: PendingQuestion, receipt: unknown): void {
    const disposition = questionReceiptDisposition(receipt)
    if (disposition === 'accepted') {
      removeQuestion(target)
      return
    }
    if (disposition === 'not-pending') {
      setError(copy.question.alreadyAnswered)
      removeQuestion(target)
      return
    }
    setError(copy.question.answerRejected)
    setQuestionBusy(target, false)
  }

  async function readHistory(id: string): Promise<HistoryPage> {
    return api.rpc<HistoryPage>('session.history', { sessionId: id })
  }

  async function rebaselineStream(sessionId: string): Promise<void> {
    if (sessionRef.current !== sessionId || streamRefreshRef.current.has(sessionId)) return
    streamRefreshRef.current.add(sessionId)
    try { await refreshHistory(sessionId) } finally { streamRefreshRef.current.delete(sessionId) }
  }

  function applyHistory(id: string, history: HistoryPage): void {
    if (sessionRef.current !== id) return
    const followed = followSnapshotsRef.current.get(id)
    // A newer history request may have replaced this follower while the RPC
    // response was travelling. Its older cut cannot replace the current view.
    if (history.snapshotId !== undefined && followed !== undefined && followed.id !== history.snapshotId) {
      pendingHistoriesRef.current.set(history.snapshotId, { sessionId: id, history })
      // Bound retired RPC responses that will never receive another baseline.
      if (pendingHistoriesRef.current.size > 32) {
        const oldest = pendingHistoriesRef.current.keys().next().value
        if (oldest !== undefined) pendingHistoriesRef.current.delete(oldest)
      }
      return
    }
    const events = history.events.map((entry) => entry.event)
    if (history.snapshotId !== undefined && followed?.id === history.snapshotId) {
      if (followed.overflow) {
        void rebaselineStream(id)
        return
      }
      events.push(...followed.suffix)
      followed.applied = true
      followed.suffix = []
    }
    applyHistoryImageProjection(id, history.projections)
    const historyTitle = latestSessionTitle(events)
    if (historyTitle !== undefined) setSessionTitle(historyTitle)
    setRows(mergeHistoryRows(events, nextSeq, locale))
    // Only the baseline correlated with this history may have a newer live
    // suffix. A view left by a previous follower is stale, even when revisiting
    // the same session; absent stream state authoritatively clears that view.
    let stream = assistantStreamsRef.current.get(id)
    const hasMatchingBaseline = history.snapshotId !== undefined && followed?.id === history.snapshotId
    if (!hasMatchingBaseline || stream === undefined) {
      stream = new AssistantStreamView()
      if (history.assistantStream !== undefined) stream.replace(history.assistantStream)
      assistantStreamsRef.current.set(id, stream)
    }
    setStreamRow(stream.row())
  }

  async function refreshHistory(requestedId: string | null = sessionRef.current): Promise<void> {
    const id = requestedId
    if (id === null) return
    try {
      applyHistory(id, await readHistory(id))
    } catch (cause) {
      if (sessionRef.current === id) setError(cause instanceof Error ? cause.message : String(cause))
    }
  }

  async function createSession(transition: number): Promise<void> {
    const created = await api.rpc<{ sessionId: string }>('session.create', {
      agentPreset: DEFAULT_AGENT_PRESET,
    })
    if (sessionTransitionRef.current !== transition) return
    sessionRef.current = created.sessionId
    await api.setActiveSession(created.sessionId, true)
    setSessionTitle(null)
    sessionRuntimeRef.current.seedRunning(created.sessionId, false)
    applyHistory(created.sessionId, await readHistory(created.sessionId))
    await refreshSessionModels(created.sessionId)
  }

  /** Pull the advisory model directory for the active session into the composer menu. */
  async function refreshSessionModels(sessionId: string | null = sessionRef.current): Promise<void> {
    if (sessionId === null) {
      setSessionModels(null)
      setShowModelPicker(false)
      return
    }
    const fromSettings = await loadModelDirectoryFromSettings().catch(() => null)
    try {
      const result = await api.rpc<{
        current?: { provider: string; model: string; reasoningEffort?: string }
        routable?: boolean
        groups?: Array<{ id: string; name: string; models: Array<{ id: string; name: string }> }>
      }>('session.models', { sessionId })
      if (sessionRef.current !== sessionId) return
      const sessionOptions = (result.groups ?? []).flatMap((group) => group.models.map((model) => ({
        provider: group.id,
        providerName: group.name,
        id: model.id,
        name: model.name,
      })))
      const options = sessionOptions.length > 0 ? sessionOptions : (fromSettings?.options ?? [])
      setSessionModels({
        current: result.current
          ?? fromSettings?.current
          ?? (options[0] === undefined
            ? null
            : { provider: options[0].provider, model: options[0].id }),
        routable: result.routable ?? fromSettings?.routable ?? null,
        options,
      })
    } catch {
      if (sessionRef.current !== sessionId) return
      // Host-wide settings still list configured relays before a session exists.
      setSessionModels(fromSettings)
    }
  }

  /** Build a composer directory from saved llm-pi-ai routes (works without a Host session). */
  async function loadModelDirectoryFromSettings(): Promise<SessionModelDirectory | null> {
    const described = await api.rpc<{
      namespaces?: Array<{ ns: string; value?: Record<string, unknown> }>
    }>('settings.describe', {})
    const providers = (described.namespaces?.find((candidate) => candidate.ns === 'llm-pi-ai')
      ?.value?.providers ?? {}) as Record<string, {
      displayName?: string
      models?: Array<{ id: string; name?: string }>
    }>
    const defaults = (described.namespaces?.find((candidate) => candidate.ns === 'agent-default-model')
      ?.value ?? {}) as { provider?: unknown; model?: unknown; reasoningEffort?: unknown }
    const options = Object.entries(providers).flatMap(([provider, route]) => (
      (route.models ?? []).map((model) => ({
        provider,
        providerName: typeof route.displayName === 'string' && route.displayName !== ''
          ? route.displayName
          : provider,
        id: model.id,
        name: typeof model.name === 'string' && model.name !== '' ? model.name : model.id,
      }))
    )).filter((option) => option.id !== '')
    if (options.length === 0) return { current: null, options: [], routable: false }
    const defaultProvider = typeof defaults.provider === 'string' ? defaults.provider : ''
    const defaultModel = typeof defaults.model === 'string' ? defaults.model : ''
    const matched = options.find((option) => (
      option.provider === defaultProvider && option.id === defaultModel
    )) ?? options[0]!
    return {
      current: {
        provider: matched.provider,
        model: matched.id,
        ...(typeof defaults.reasoningEffort === 'string' && defaults.reasoningEffort !== ''
          ? { reasoningEffort: defaults.reasoningEffort }
          : {}),
      },
      options,
      routable: true,
    }
  }

  /** Switch the next assembled turn onto the chosen provider/model. */
  async function selectSessionModel(option: SessionModelOption): Promise<void> {
    const sessionId = sessionRef.current
    if (sessionId === null || modelSelecting || busy || working) return
    setShowModelPicker(false)
    if (sessionModels?.current?.provider === option.provider
      && sessionModels.current.model === option.id) return
    setModelSelecting(true)
    setError(null)
    try {
      const result = await api.rpc<{
        selected: { provider: string; model: string; reasoningEffort?: string }
      }>('session.selectModel', {
        sessionId,
        provider: option.provider,
        model: option.id,
      })
      if (sessionRef.current !== sessionId) return
      setSessionModels((current) => current === null
        ? {
          current: result.selected,
          routable: true,
          options: [option],
        }
        : {
          ...current,
          current: result.selected,
          routable: true,
        })
    } catch (cause) {
      if (sessionRef.current === sessionId) {
        setError(cause instanceof Error ? cause.message : String(cause))
      }
    } finally {
      setModelSelecting(false)
    }
  }

  /** Load the raw host index plus workspace archive state once. */
  async function loadSessionCatalog(): Promise<{
    items: SessionPickerEntry[]
    archived: Set<string>
  }> {
    const [listed, workspaces] = await Promise.all([
      api.rpc<{ items: SessionPickerEntry[] }>('session.list', {}),
      api.rpc<{ archivedSessionIds?: string[] }>('workspace.list', {}).catch(() => ({ archivedSessionIds: [] as string[] })),
    ])
    const archived = new Set(workspaces.archivedSessionIds ?? [])
    for (const entry of listed.items ?? []) {
      sessionRuntimeRef.current.seedRunning(entry.sessionId, entry.running)
    }
    return { items: listed.items ?? [], archived }
  }

  /** Filter the raw catalog for the manual history picker. */
  async function loadVisibleSessions(): Promise<SessionPickerEntry[]> {
    const { items, archived } = await loadSessionCatalog()
    return resumableSessions(items).filter((entry) => !archived.has(entry.sessionId))
  }

  /** Restore only the exact current-page conversation, otherwise create a chat. */
  async function initializeSession(): Promise<void> {
    if (sessionInitializationRef.current || sessionChangingRef.current || sessionRef.current !== null) return
    sessionInitializationRef.current = true
    const transition = beginSessionTransition()
    try {
      const hinted = settings?.autoResumeSession === true ? resumeHint.sessionId : null
      if (hinted !== null && hinted.trim() !== '') {
        try {
          const { items, archived } = await loadSessionCatalog()
          // A contextual hint may identify a live provisional/blank session,
          // which is intentionally hidden only from the manual history picker.
          const entry = archived.has(hinted)
            ? undefined
            : items.find((candidate) => candidate.sessionId === hinted && candidate.origin !== 'subagent')
          if (entry !== undefined) {
            const history = await readHistory(hinted)
            if (sessionTransitionRef.current !== transition) return
            const runtime = sessionRuntimeRef.current.snapshot(hinted, entry.running)
            // A highlight captured while startup history is loading belongs to
            // the still-open page, so automatic restoration must not erase it.
            prepareSessionSwitch(runtime.running, runtime.questions, true)
            sessionRef.current = hinted
            await api.setActiveSession(hinted)
            setSessionTitle(projectedSessionTitle(entry) ?? sessionDisplayTitle(entry))
            applyHistory(hinted, history)
            await refreshSessionModels(hinted)
            return
          }
        } catch {
          // Missing, archived, or unreadable contextual sessions start fresh.
        }
      }
      await createSession(transition)
    } catch (cause) {
      if (sessionTransitionRef.current === transition) {
        setError(cause instanceof Error ? cause.message : String(cause))
      }
    } finally {
      sessionInitializationRef.current = false
      finishSessionTransition(transition)
    }
  }

  /** 打开历史会话选择器：拉取持久化会话列表（已过滤空白会话），供恢复。 */
  async function openSessionPicker(): Promise<void> {
    if (showSessionPicker) {
      setShowSessionPicker(false)
      return
    }
    if (state !== 'connected' || sessionSwitchBlocked || sessionChangingRef.current) return
    setShowSessionPicker(true)
    setLoadingSessions(true)
    try {
      const items = await loadVisibleSessions()
      const current = items.find((entry) => entry.sessionId === sessionRef.current)
      const currentTitle = current === undefined ? undefined : projectedSessionTitle(current)
      if (currentTitle !== undefined) setSessionTitle(currentTitle)
      setSessionList(items)
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause))
    } finally {
      setLoadingSessions(false)
    }
  }

  /** 恢复历史会话：切换当前 session 并加载其历史。 */
  async function resumeSession(entry: SessionPickerEntry): Promise<void> {
    if (sessionSwitchBlocked || sessionChangingRef.current) return
    const transition = beginSessionTransition()
    try {
      await api.setActiveSession(entry.sessionId)
      if (sessionTransitionRef.current !== transition) return
      const runtime = sessionRuntimeRef.current.snapshot(entry.sessionId, entry.running)
      prepareSessionSwitch(runtime.running, runtime.questions)
      sessionRef.current = entry.sessionId
      setSessionTitle(projectedSessionTitle(entry) ?? sessionDisplayTitle(entry))
      await refreshHistory(entry.sessionId)
      await refreshSessionModels(entry.sessionId)
    } catch (cause) {
      if (sessionTransitionRef.current === transition) {
        setError(cause instanceof Error ? cause.message : String(cause))
      }
    } finally {
      finishSessionTransition(transition)
    }
  }

  /** 删除历史会话：由桥接在存储锁内归档并清理，拒绝时保留重试入口。 */
  async function deleteSession(entry: SessionPickerEntry): Promise<void> {
    if (entry.running || sessionSwitchBlocked || sessionChangingRef.current) return
    const title = projectedSessionTitle(entry) ?? sessionDisplayTitle(entry)
    if (!window.confirm(copy.app.deleteSessionConfirm(title))) return
    try {
      await api.rpc(BRIDGE_SESSION_PURGE_METHOD, { sessionId: entry.sessionId })
      setSessionList((prev) => prev.filter((item) => item.sessionId !== entry.sessionId))
      if (sessionRef.current === entry.sessionId) {
        setShowSessionPicker(false)
        await startNewSession()
      }
    } catch (cause) {
      setError(copy.app.deleteSessionFailed(cause instanceof Error ? cause.message : String(cause)))
    }
  }

  /** Load the session that owns an approval before exposing its decision UI. */
  async function focusApprovalSession(request: ApprovalRequest): Promise<void> {
    const sessionId = request.sessionId
    if (sessionId === undefined || sessionChangingRef.current || sessionRef.current === sessionId) return
    const transition = beginSessionTransition()
    let history: HistoryPage | undefined
    let historyError: unknown
    try {
      try {
        history = await readHistory(sessionId)
      } catch (cause) {
        historyError = cause
      }
      if (sessionTransitionRef.current !== transition
        || !approvalQueueRef.current.some((entry) => entry.id === request.id)) return
      const runtime = sessionRuntimeRef.current.snapshot(sessionId)
      prepareSessionSwitch(runtime.running, runtime.questions)
      sessionRef.current = sessionId
      await api.setActiveSession(sessionId)
      setSessionTitle(sessionId)
      if (history !== undefined) applyHistory(sessionId, history)
      else setError(historyError instanceof Error ? historyError.message : String(historyError))
      await refreshSessionModels(sessionId)
    } finally {
      finishSessionTransition(transition)
    }
  }

  /** 新建会话：创建后由 session.active(isNew) 将其绑定到当前标签页。 */
  async function startNewSession(): Promise<void> {
    if (sessionSwitchBlocked || sessionChangingRef.current) return
    const transition = beginSessionTransition()
    try {
      sessionRef.current = null
      setSessionTitle(null)
      setSessionModels(null)
      setShowModelPicker(false)
      prepareSessionSwitch(false)
      await createSession(transition)
    } catch (cause) {
      if (sessionTransitionRef.current === transition) {
        setError(cause instanceof Error ? cause.message : String(cause))
      }
    } finally {
      finishSessionTransition(transition)
    }
  }

  function beginSessionTransition(): number {
    sessionChangingRef.current = true
    setSessionChanging(true)
    sessionTransitionRef.current += 1
    return sessionTransitionRef.current
  }

  function finishSessionTransition(transition: number): void {
    if (sessionTransitionRef.current !== transition) return
    sessionChangingRef.current = false
    setSessionChanging(false)
  }

  /** Drop the attached quote here and in every other open panel. */
  function dismissSelection(): void {
    const dismissed = selection
    setSelection(null)
    if (dismissed !== null) void api.clearSelection(dismissed).catch(() => {})
  }

  function prepareSessionSwitch(
    nextWorking: boolean,
    nextQuestions: PendingQuestion[] = [],
    preserveSelection = false,
  ): void {
    stickConversationToBottom()
    setRows([])
    setStreamRow(null)
    setDraft(emptyComposerDraft())
    if (!preserveSelection) {
      setSelection(null)
      // An explicit conversation switch abandons whatever attachment is
      // current when the background processes it, rather than a stale render.
      void api.clearSelection().catch(() => {})
    }
    setImageLimits(null)
    // The command catalogue belongs to one conversation; keep it from routing a
    // slash line typed in the next one before that catalogue is loaded.
    setCommandCatalog([])
    setCommandCatalogSession(null)
    setCommandActive(0)
    imageProjectionRef.current = { sessionId: null, seq: Number.NEGATIVE_INFINITY, limits: null }
    setWorking(nextWorking)
    setStopping(false)
    stoppingRef.current = false
    replaceQuestions(nextQuestions)
    questionSubmissionsRef.current = []
    setQuestionSubmissions([])
    setError(null)
    setShowSessionPicker(false)
    setKeepControlledForTab(null)
  }

  async function addImageFiles(files: readonly File[]): Promise<void> {
    const limits = imageLimits
    const sessionId = sessionRef.current
    if (files.length === 0 || limits === null || sessionId === null
      || !canAcceptImageSelection(addingImagesRef.current, sendingRef.current)) return
    addingImagesRef.current = true
    setAddingImages(true)
    setError(null)
    const existing = draftImages
    try {
      const prepared = await prepareImageFiles(files, existing, limits)
      if (sessionRef.current === sessionId) {
        setDraft((current) => ({ ...current, images: [...current.images, ...prepared] }))
      }
    } catch (cause) {
      if (sessionRef.current === sessionId) setError(imageErrorMessage(cause, copy, limits))
    } finally {
      addingImagesRef.current = false
      setAddingImages(false)
    }
  }

  async function send(textOverride?: string): Promise<void> {
    const text = (textOverride ?? input).trim()
    const submittedImages = textOverride === undefined ? draftImages : []
    // A quick-start prompt asks about the whole page, not about a quote.
    const submittedSelection = textOverride === undefined ? selection : null
    const id = sessionRef.current
    // busy state 是异步的：连续回车可能都通过 state 检查——用 ref 同步锁。
    if ((text === '' && submittedImages.length === 0 && submittedSelection === null)
      || busy || addingImagesRef.current || sendingRef.current || sessionChangingRef.current || id === null) return
    sendingRef.current = true
    // An idle prompt acts on the page the chip names; a queued one stays with the running turn.
    const target = working ? null : tabTarget
    setStartingTurn(target !== null)
    // A prompt submitted while a turn runs is queued by the host and emits no row
    // until that turn ends, so echo it locally to keep it visible.
    const echoedWhileBusy = working
    const echoSinceSeq = rows.length === 0 ? 0 : rows[rows.length - 1]?.seq ?? 0
    const submittedDraft: ComposerDraft<DraftImage> = { text, images: submittedImages }
    if (textOverride === undefined) {
      setDraft(emptyComposerDraft())
    }
    setBusy(true)
    setWorking(true)
    setError(null)
    // 不渲染乐观行：live user/message 事件即时回显，避免同一消息出现两行。
    try {
      const command = parseCommandLine(text)
      if (command !== undefined
        && submittedImages.length === 0
        && submittedSelection === null
        && commandCatalogSession === id
        && commandCatalog.some((entry) => entry.name === command.name)) {
        const executed = await api.rpc<{ execution?: unknown }>('commands.execute', { sessionId: id, line: text })
        // `execution: null` means the Host did not claim the line; it then goes
        // down the ordinary prompt path so an unknown slash stays plain text.
        if (executed?.execution !== null && executed?.execution !== undefined) {
          // A command ends no turn of its own: restore the turn state the panel
          // had before this submit instead of pretending the turn stopped.
          setWorking(echoedWhileBusy)
          const failure = commandResultText(executed.execution)
          if (failure !== undefined) {
            setError(failure)
            // Keep the draft so the user can retry or fix the arguments.
            if (textOverride === undefined) {
              setDraft((current) => restoreSubmittedDraft(current, submittedDraft))
            }
          }
          return
        }
      }
      setKeepControlledForTab(null)
      if (target?.blocked === true) throw new Error(copy.tabTarget.noUsablePage)
      // The background snapshots the newly bound page before it forwards the prompt.
      if (target?.rebind === true && target.tab !== null) await api.rebindTabAffinity(target.tab.tabId, id)
      const clientTimeZone = browserTimeZone()
      await api.rpc('session.prompt', {
        sessionId: id,
        mode: 'queue',
        content: promptContent(
          submittedSelection === null ? text : selectionPromptText(submittedSelection, text),
          submittedImages,
        ),
        ...(clientTimeZone === undefined ? {} : { clientTimeZone }),
      })
      // The first prompt materializes a provisional conversation, so the Host
      // catalogue that was unavailable on the menu is worth loading again.
      void loadCommandCatalog(true)
      if (echoedWhileBusy && text !== '') {
        setQueuedEchoes((current) => addQueuedEcho(current, {
          key: crypto.randomUUID(),
          text,
          sinceSeq: echoSinceSeq,
        }))
      }
      // Deferred sessions materialize on the first prompt; refresh so chips appear.
      void refreshSessionModels(id)
      if (submittedSelection !== null) {
        // Keep the background authoritative while the prompt is in flight.
        // Conditional clearing cannot consume a newer highlight captured in
        // the meantime, and its broadcast updates every panel together.
        void api.clearSelection(submittedSelection).then(() => {
          setSelection((current) => current?.capturedAt === submittedSelection.capturedAt ? null : current)
        }).catch(() => {})
      }
    } catch (cause) {
      if (sessionRef.current === id) {
        setError(imageErrorMessage(cause, copy, imageLimits ?? undefined))
        setWorking(false)
        if (textOverride === undefined) {
          setDraft((current) => restoreSubmittedDraft(current, submittedDraft))
        }
      }
    } finally {
      setStartingTurn(false)
      setBusy(false)
      sendingRef.current = false
    }
  }

  /** Cancel the active turn while keeping the sidebar session available. */
  async function stopTurn(): Promise<void> {
    const id = sessionRef.current
    if (id === null || stoppingRef.current || sessionChangingRef.current) return
    stoppingRef.current = true
    setStopping(true)
    setError(null)
    try {
      await api.rpc('session.cancel', { sessionId: id })
      if (sessionRef.current === id) {
        sessionRuntimeRef.current.finishTurn(id)
        setWorking(false)
        clearQuestions()
      }
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause))
    } finally {
      stoppingRef.current = false
      setStopping(false)
    }
  }

  async function decideApproval(decision: ApprovalDecision): Promise<void> {
    const request = approvalQueue[0]
    if (request === undefined) return
    try {
      await api.respondToApproval(request.id, decision)
      if (decision === 'always-allow-reads') {
        setSettings((current) => current === null ? current : { ...current, sharePageContent: 'auto' })
        void api.updateSettings({ sharePageContent: 'auto' })
      }
      updateApprovalQueue((current) => current.filter((entry) => entry.id !== request.id))
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause))
    }
  }

  async function followActiveTab(): Promise<void> {
    if (tabAffinity === null) return
    try {
      await api.followActiveTab(tabAffinity.revision, sessionRef.current)
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause))
    }
  }

  async function toggleRecording(): Promise<void> {
    try {
      if (recording?.active === true) await api.exportRecording()
      else await api.startRecording()
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause))
    }
  }

  async function discardRecording(): Promise<void> {
    try {
      await api.clearRecording()
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause))
    }
  }

  function toggleLiveView(enabled: boolean): void {
    setLiveEnabled(enabled)
    writeStoredValue(LIVE_VIEW_KEY, enabled)
    if (!enabled) setLiveFrame(null)
    void api.setLiveView(enabled).catch((cause: unknown) => {
      setError(cause instanceof Error ? cause.message : String(cause))
    })
  }

  // 状态栏只显示连接状态；快照上限是技术细节。
  const statusText = copy.status[state]
  const sessionMenuTitle = sessionTitle ?? copy.app.newSession
  const currentModelOption = sessionModels?.options.find((option) => (
    option.provider === sessionModels.current?.provider
    && option.id === sessionModels.current.model
  ))
  const currentModelLabel = currentModelOption?.name
    ?? (sessionModels !== null && sessionModels.options.length === 0
      ? copy.app.noModelsConfigured
      : copy.app.selectModel)
  const modelMenuGroups = (() => {
    const groups: Array<{ provider: string; providerName: string; models: SessionModelOption[] }> = []
    for (const option of sessionModels?.options ?? []) {
      const existing = groups.find((group) => group.provider === option.provider)
      if (existing === undefined) {
        groups.push({
          provider: option.provider,
          providerName: option.providerName,
          models: [option],
        })
        continue
      }
      existing.models.push(option)
    }
    return groups
  })()
  const recordingStatusText = ((): string | null => {
    if (recording === null) return null
    if (recordingError !== null) return copy.app.recordingFailed(recordingError)
    if (recording.exporting === true) return copy.app.recordingExporting
    if (recording.active) return `${copy.app.recordingActive} · ${copy.app.recordingFrames(recording.frames, recording.dropped)}`
    if (recording.filename !== undefined) {
      if (recording.download === 'pending') return copy.app.recordingSaving(recording.filename)
      if (recording.download === 'failed') return `${copy.app.recordingNotSaved} ${copy.app.recordingCleared}`
      return `${copy.app.recordingExported(recording.filename)} ${copy.app.recordingCleared}`
    }
    if (recording.clearedAt !== undefined) return copy.app.recordingCleared
    return null
  })()
  /** A recording that still holds frames: capturing, or encoding an export. */
  const recordingInProgress = recording?.active === true || recording?.exporting === true
  const approvalDialog = !approvalReadyForSession(queuedApproval, sessionRef.current, sessionChanging)
    ? null
    : <ApprovalDialog request={queuedApproval!} onDecision={decideApproval} copy={copy} />

  return (
    <><div className="app">
      <header className="topbar">
        <span className="connection" role="status" title={statusText} aria-label={statusText}>
          <span className={`dot ${state}`} />
        </span>
        <button className="session-menu-trigger" disabled={state !== 'connected' || sessionSwitchBlocked}
          aria-expanded={showSessionPicker} aria-label={copy.app.openSessions}
          onClick={() => { void openSessionPicker() }} title={sessionMenuTitle}>
          <span>{sessionMenuTitle}</span>
          <ChevronDownIcon />
        </button>
        <div className="topbar-actions">
          <button className="icon-button new-session-trigger" disabled={state !== 'connected' || sessionSwitchBlocked}
            onClick={() => { void startNewSession() }}
            aria-label={copy.app.newSession} title={copy.app.newSession}>
            <PlusIcon />
          </button>
          <LiveViewToggle copy={copy} enabled={liveEnabled} onToggle={toggleLiveView} />
          <button className={`icon-button record-trigger${recording?.active === true ? ' recording' : ''}`}
            // Recording is local to the extension: an active one can be stopped
            // without the bridge; only starting needs the connection.
            disabled={recording?.exporting === true || (state !== 'connected' && recording?.active !== true)}
            aria-pressed={recording?.active === true}
            onClick={() => { void toggleRecording() }}
            aria-label={recording?.active === true ? copy.app.recordStop : copy.app.record}
            title={recording?.active === true ? copy.app.recordStop : copy.app.record}>
            <RecordIcon active={recording?.active === true} />
          </button>
        </div>
      </header>
      {working && !startingTurn && (
        <TabAffinityLine
          state={tabAffinity}
          copy={copy}
          onSwitch={(tabId) => { void api.focusTab(tabId).catch(() => {}) }}
          onFollow={() => { void followActiveTab() }}
        />
      )}
      <LiveViewPanel
        copy={copy}
        enabled={liveEnabled}
        state={liveState}
        frame={liveFrame}
        onFocus={(tabId) => { void api.focusTab(tabId).catch(() => {}) }}
        onRetry={() => { toggleLiveView(false); toggleLiveView(true) }}
      />
      {recordingStatusText !== null && (
        <div className={`recording-strip${recording?.active === true ? ' active' : ''}`} role="status">
          <span className="recording-dot" aria-hidden="true" />
          <span className="recording-text" title={recordingStatusText}>{recordingStatusText}</span>
          {recordingInProgress && (
            <button type="button" className="recording-discard"
              onClick={() => { void discardRecording() }}
              aria-label={copy.app.recordDiscardTitle} title={copy.app.recordDiscardTitle}>
              {copy.app.recordDiscard}
            </button>
          )}
          {!recordingInProgress && recordingError !== null && (
            <button type="button" className="error-dismiss"
              onClick={() => setRecordingError(null)}
              aria-label={copy.app.dismissError} title={copy.app.dismissError}>
              <svg viewBox="0 0 16 16" aria-hidden="true">
                <path d="M4 4l8 8M12 4l-8 8" />
              </svg>
            </button>
          )}
        </div>
      )}
      {showSessionPicker && (
        <section className="session-picker" aria-label={copy.app.sessions}>
          <div className="session-picker-head">
            <strong>{copy.app.sessions}</strong>
            <button className="session-new" disabled={state !== 'connected' || sessionSwitchBlocked}
              onClick={() => { void startNewSession() }}>
              {copy.app.newSession}
            </button>
          </div>
          {loadingSessions
            ? <p className="session-empty">{copy.app.sessionPickerLoading}</p>
            : sessionList.length === 0
              ? <p className="session-empty">{copy.app.sessionPickerEmpty}</p>
              : (
                <ul className="session-list">
                  {sessionList.map((entry) => {
                    const title = sessionDisplayTitle(entry)
                    return (
                      <li key={entry.sessionId}>
                        <button disabled={sessionSwitchBlocked}
                          aria-current={entry.sessionId === sessionRef.current ? 'true' : undefined}
                          onClick={() => { void resumeSession(entry) }}>
                          <span className="session-title" title={title}>{title}</span>
                          <span className="session-meta">
                            <span className="session-time">{new Date(entry.updatedAt).toLocaleString()}</span>
                            {entry.cwd !== undefined && <span className="session-cwd" title={entry.cwd}>{entry.cwd}</span>}
                          </span>
                        </button>
                        {!entry.running && (
                          <button className="icon-button session-delete" disabled={sessionSwitchBlocked}
                            aria-label={copy.app.deleteSession} title={copy.app.deleteSession}
                            onClick={() => { void deleteSession(entry) }}>
                            <TrashIcon />
                          </button>
                        )}
                      </li>
                    )
                  })}
                </ul>
              )}
        </section>
      )}
      <div className="messages-pane">
      <div className="messages" ref={scrollRef} onScroll={syncScrollBottom}>
        {rows.length === 0 && streamRow === null && !working && (
          <div className="empty">
            <span className="empty-logo"><img src={whaleUrl} alt="" /></span>
            <div>
              <h1>{copy.app.emptyTitle}</h1>
              <p>{copy.app.emptyDescription}</p>
            </div>
            <button disabled={!sessionReady}
              onClick={() => { void send(copy.app.overviewPrompt) }}>
              {copy.app.overviewPage}
            </button>
          </div>
        )}
        {rows.map((row) => (
          <div key={row.seq} className={`row ${row.kind}`}>
            {row.kind === 'assistant' && <span className="assistant-avatar"><img src={whaleUrl} alt={copy.app.assistant} /></span>}
            {row.kind === 'tool'
              ? <ToolActivity row={row} copy={copy} />
              : <MessageBody row={row} sessionId={sessionRef.current ?? ''} api={api} copy={copy} />}
          </div>
        ))}
        {queuedEchoes.map((echo) => (
          <div key={echo.key} className="row user queued">
            <div className="body message-body md">
              <span className="queued-badge" title={copy.app.queuedHint}>{copy.app.queued}</span>
              <div className="md" dangerouslySetInnerHTML={{ __html: renderMarkdown(echo.text) }} />
            </div>
          </div>
        ))}
        {streamRow !== null && (
          <div className="row assistant" aria-live="polite">
            <span className="assistant-avatar"><img src={whaleUrl} alt={copy.app.assistant} /></span>
            <MessageBody row={streamRow} sessionId={sessionRef.current ?? ''} api={api} copy={copy} />
          </div>
        )}
        {working && streamRow === null && question === null && rows[rows.length - 1]?.status !== 'running' && (
          <div className="ai-progress" role="status" aria-label={copy.app.assistantWorking}>
            <span className="assistant-avatar"><img src={whaleUrl} alt="" /></span>
            <span className="progress-dots" aria-hidden="true"><i /><i /><i /></span>
            <span>{rows[rows.length - 1]?.kind === 'tool' ? copy.app.organizingResults : copy.app.thinking}</span>
          </div>
        )}
      </div>
      {!atBottom && (
        <button
          type="button"
          className="scroll-to-bottom"
          aria-label={copy.app.scrollToBottom}
          title={copy.app.scrollToBottom}
          onClick={() => scrollMessagesToBottom()}
        >
          <ChevronDownIcon />
        </button>
      )}
      </div>
      {question !== null && (
        <QuestionCard
          key={`${question.sessionId}:${question.rpcId}`}
          question={question}
          copy={copy}
          submitting={questionSubmitting}
          onAnswer={(answers) => { void answerQuestion(question, answers) }}
          onDismiss={() => { void dismissQuestion(question) }}
        />
      )}
      {errorText !== null && (
        <div className="error" role="alert" title={errorDetail ?? undefined}>
          <span className="error-text">{errorText}</span>
          <button
            type="button"
            className="error-dismiss"
            aria-label={copy.app.dismissError}
            title={copy.app.dismissError}
            onClick={() => setError(null)}
          >
            <svg viewBox="0 0 16 16" aria-hidden="true">
              <path d="M4 4l8 8M12 4l-8 8" />
            </svg>
          </button>
        </div>
      )}
      <footer className="composer">
        {commandMenuOpen && (
          <CommandMenu
            heading={copy.app.commandMenuHeading}
            label={copy.app.commandMenuLabel}
            rows={commandRows}
            activeIndex={commandActive}
            onPick={(index) => {
              const row = commandRows[index]
              if (row !== undefined) pickCommand(row)
            }}
            onHover={setCommandActive}
          />
        )}
        <div className="composer-box">
          {selection !== null && (
            <SelectionQuote
              selection={{ ...selection, quote: selection.text }}
              copy={copy}
              label={copy.app.selectionChip}
              onRemove={dismissSelection}
            />
          )}
          {draftImages.length > 0 && (
            <div className="draft-images" aria-label={copy.app.addImages}>
              {draftImages.map((image) => {
                const name = image.name ?? copy.app.image
                return (
                  <span className="draft-image" key={image.id}>
                    <img src={draftImageDataUrl(image)} alt={name} />
                    <button
                      type="button"
                      disabled={busy || addingImages}
                      aria-label={copy.app.removeImage(name)}
                      title={copy.app.removeImage(name)}
                      onClick={() => setDraft((current) => ({
                        ...current,
                        images: current.images.filter((item) => item.id !== image.id),
                      }))}
                    >×</button>
                  </span>
                )
              })}
            </div>
          )}
          <textarea
            ref={textareaRef}
            value={input}
            onChange={(e) => {
              // Any edit re-opens a menu the user dismissed with Escape.
              commandDismissedRef.current = null
              if (!sendingRef.current) setDraft((current) => ({ ...current, text: e.target.value }))
            }}
            onKeyDown={(e) => {
              if (commandMenuOpen) {
                if (e.key === 'ArrowDown') {
                  e.preventDefault()
                  setCommandActive((current) => (current + 1) % commandRows.length)
                  return
                }
                if (e.key === 'ArrowUp') {
                  e.preventDefault()
                  setCommandActive((current) => (current - 1 + commandRows.length) % commandRows.length)
                  return
                }
                if (e.key === 'Escape') {
                  e.preventDefault()
                  commandDismissedRef.current = input
                  return
                }
                if ((e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing)
                  || (e.key === 'Tab' && !e.nativeEvent.isComposing)) {
                  e.preventDefault()
                  const row = commandRows[commandActive] ?? commandRows[0]
                  if (row !== undefined) pickCommand(row)
                  return
                }
              }
              // isComposing：输入法组词中的回车是确认选字，不是发送。
              if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                e.preventDefault()
                void send()
              }
            }}
            onPaste={(e) => {
              const files = clipboardFiles(e.nativeEvent.clipboardData)
              // 纯文本粘贴保持 textarea 原生行为；文件走与文件选择相同的 ingest。
              if (files.length === 0) return
              e.preventDefault()
              void addImageFiles(files)
            }}
            placeholder={state === 'connected' ? copy.app.connectedPlaceholder : copy.app.disconnectedPlaceholder}
            disabled={!sessionReady || busy}
            rows={2}
            role={commandMenuOpen ? 'combobox' : undefined}
            aria-haspopup={commandMenuOpen ? 'listbox' : undefined}
            aria-expanded={commandMenuOpen}
            aria-controls={commandMenuOpen ? COMMAND_MENU_ID : undefined}
            aria-activedescendant={commandMenuOpen && commandRows[commandActive] !== undefined
              ? optionId(commandRows[commandActive]!.name)
              : undefined}
          />
          <div className="composer-actions">
            <span className="composer-actions-start">
              <input
                ref={fileInputRef}
                className="image-file-input"
                type="file"
                accept={imageLimits?.mediaTypes.join(',')}
                multiple
                tabIndex={-1}
                onChange={(event) => {
                  const files = [...(event.target.files ?? [])]
                  event.target.value = ''
                  void addImageFiles(files)
                }}
              />
              <PlusMenu
                label={copy.app.attach}
                menuLabel={copy.app.attachMenu}
                addHeading={copy.app.addMenuHeading}
                commandHeading={copy.app.commandMenuHeading}
                commands={plusCommands}
                addImagesLabel={copy.app.addImages}
                imageUnavailable={imageLimits === null
                  ? copy.app.imageUnavailable
                  : draftImages.length >= imageLimits.maxImagesPerMessage
                    ? copy.app.imageTooMany(imageLimits.maxImagesPerMessage)
                    : null}
                hint={copy.app.pasteOrDropHint}
                disabled={!sessionReady || busy || addingImages}
                onOpen={() => { void loadCommandCatalog() }}
                onPickImages={() => fileInputRef.current?.click()}
                onPickCommand={pickCommand}
              />
            </span>
            <span className="composer-actions-end">
              <VoiceInputButton
                api={api}
                copy={copy.app.voice}
                disabled={!sessionReady || busy || addingImages}
                onTranscript={appendTranscript}
                onError={(message, detail) => setError(message, detail ?? null)}
              />
              {working ? (
                <button
                  className="stop-button"
                  onClick={() => { void stopTurn() }}
                  disabled={!sessionReady || stopping}
                  aria-label={stopping ? copy.app.stoppingTurn : copy.app.stopTurn}
                  title={stopping ? copy.app.stoppingTurn : copy.app.stopTurn}
                >
                  <span className="stop-glyph" aria-hidden="true" />
                </button>
              ) : (
                <button onClick={() => void send()}
                  disabled={!sessionReady || busy || addingImages
                    || (input.trim() === '' && draftImages.length === 0 && selection === null)}
                  aria-label={copy.app.sendMessage}><SendIcon /></button>
              )}
            </span>
          </div>
        </div>
        {state === 'connected' ? (
          <div className="composer-model" ref={modelPickerRef}>
            <button
              type="button"
              className="composer-model-trigger"
              aria-expanded={showModelPicker}
              aria-haspopup="listbox"
              aria-label={copy.app.selectModel}
              title={currentModelLabel}
              disabled={!sessionReady || busy || addingImages || modelSelecting || working
                || sessionModels === null || sessionModels.options.length === 0}
              onClick={() => setShowModelPicker((open) => !open)}
            >
              <span>{currentModelLabel}</span>
              <ChevronDownIcon />
            </button>
            {!working && (
              <TabTargetChip
                target={tabTarget}
                copy={copy}
                onToggle={() => setKeepControlledForTab((kept) => kept === null ? activeTabId : null)}
              />
            )}
            {showModelPicker && sessionModels !== null && sessionModels.options.length > 0 ? (
              <div className="composer-model-menu" role="listbox" aria-label={copy.app.selectModel}>
                {modelMenuGroups.map((group) => (
                  <div key={group.provider} className="composer-model-group" role="group" aria-label={group.providerName}>
                    {modelMenuGroups.length > 1 ? (
                      <div className="composer-model-group-title">{group.providerName}</div>
                    ) : null}
                    {group.models.map((option) => {
                      const selected = sessionModels.current?.provider === option.provider
                        && sessionModels.current.model === option.id
                      return (
                        <button
                          key={`${option.provider}:${option.id}`}
                          type="button"
                          role="option"
                          aria-selected={selected}
                          className={selected ? 'isSelected' : undefined}
                          title={`${option.providerName} · ${option.name}`}
                          onClick={() => { void selectSessionModel(option) }}
                        >
                          <span>{option.name}</span>
                        </button>
                      )
                    })}
                  </div>
                ))}
              </div>
            ) : null}
          </div>
        ) : null}
      </footer>
    </div>{approvalDialog}</>
  )
}
