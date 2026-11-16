import type { BridgeState } from '../background/bridge.ts'
import type { LiveViewUnavailableCode } from '../background/live-view.ts'
import type { UiLocale } from '../i18n.ts'

export interface PanelCopy {
  documentTitle: string
  status: Record<BridgeState, string>
  approval: {
    eyebrow: string
    readTitle: string
    actionTitle: string
    request: string
    origins: string
    unknownOrigin: string
    deny: string
    allowOnce: string
    alwaysAllowReads: string
    trustSession: string
    readFootnote: string
    actionFootnote: string
  }
  tool: {
    running: string
    complete: string
    inProgress: string
    completed: string
    done: string
    labels: Record<string, string>
    overflow: (shown: string[], total: number) => string
  }
  tabTarget: {
    unknownTab: string
    workingIn: (controlled: string) => string
    closed: string
    switchToIt: string
    switchToItTitle: string
    useThisPage: string
    useThisPageTitle: string
    thisPage: string
    noPage: string
    chipTitle: (page: string) => string
    chipToggleTitle: (page: string) => string
    noUsablePage: string
  }
  question: {
    eyebrow: string
    title: string
    customAlternative: string
    customAnswer: string
    dismiss: string
    answer: string
    answering: string
    alreadyAnswered: string
    answerRejected: string
  }
  settings: {
    back: string
    eyebrow: string
    title: string
    bridgeAddress: string
    bridgeHelp: string
    bridgePlaceholder: string
    tokenHelp: string
    tokenPlaceholder: string
    pageSharing: string
    pageSharingHelp: string
    sharingAuto: string
    sharingAsk: string
    sharingOff: string
    unrestrictedBrowserAccess: string
    unrestrictedBrowserAccessHelp: string
    approvalNotifications: string
    approvalNotificationsHelp: string
    autoResumeSession: string
    autoResumeSessionHelp: string
    indicatorMode: string
    indicatorModeHelp: string
    indicatorBadge: string
    indicatorBadgeOverlay: string
    indicatorOff: string
    tabIsolation: string
    tabIsolationHelp: string
    keepAlive: string
    keepAliveHelp: string
    trustedOrigins: string
    trustedOriginsHelp: string
    trustedOriginInput: string
    add: string
    invalidOrigin: string
    noTrustedOrigins: string
    remove: string
    removeOrigin: (origin: string) => string
    save: string
    cancel: string
    snapshotHint: (maxChars: number) => string
    relaySection: string
    relayHelp: string
    relayName: string
    relayNamePlaceholder: string
    relayProtocol: string
    relayProtocolClaude: string
    relayProtocolOpenai: string
    relayProtocolCodex: string
    relayBaseUrl: string
    relayToken: string
    relayTokenPlaceholder: (configured: boolean) => string
    relayModels: string
    relayModelsHelp: string
    relayModelsPlaceholder: string
    relayAdd: string
    relayRemove: string
    relaySetDefault: string
    relaySetDefaultHelp: string
    relayFetchModels: string
    relayFetching: string
    relayFetchOk: (count: number) => string
    relayNeedBaseUrl: string
    relayOpenaiListingNote: string
    relayTest: string
    relayTesting: string
    relayTestOk: (count: number, names: string) => string
    relayTestFailed: (reason: string) => string
    relayTestManualOnly: string
    relaySavedOk: string
    relaySaveFailed: (reason: string) => string
    relayEmpty: string
    relayInvalidName: string
    diagnostics: string
    diagnosticsHelp: string
  }
  update: {
    eyebrow: string
    title: string
    idleTitle: string
    idleBody: string
    checking: string
    checkingBody: string
    currentTitle: string
    currentBody: (latestVersion: string) => string
    availableTitle: (latestVersion: string) => string
    availableLoadingBody: string
    availableManagedBody: string
    availableCheckoutBody: string
    availableUnknownBody: string
    reloadReminder: string
    loadingInstall: string
    managedInstall: string
    checkoutInstall: string
    unknownInstall: string
    errorTitle: string
    errorBody: string
    check: string
    copyManagedCommand: string
    copyCheckoutCommand: string
    copied: string
    copyError: string
  }
  app: {
    openSettings: string
    settings: string
    openSessions: string
    sessions: string
    newSession: string
    sessionPickerLoading: string
    sessionPickerEmpty: string
    deleteSession: string
    deleteSessionConfirm: (title: string) => string
    deleteSessionFailed: (reason: string) => string
    deletePurgeFailed: (reason: string) => string
    emptyTitle: string
    emptyDescription: string
    overviewPage: string
    overviewPrompt: string
    assistant: string
    assistantWorking: string
    organizingResults: string
    thinking: string
    connectedPlaceholder: string
    disconnectedPlaceholder: string
    composerHelp: string
    sendMessage: string
    selectModel: string
    noModelsConfigured: string
    stopTurn: string
    stoppingTurn: string
    addImages: string
    attach: string
    attachMenu: string
    pasteOrDropHint: string
    commandMenuHeading: string
    commandMenuLabel: string
    commandMenuFailed: string
    addMenuHeading: string
    queued: string
    queuedHint: string
    imageUnavailable: string
    removeImage: (name: string) => string
    image: string
    imageLoading: string
    imageLoadFailed: string
    openImage: string
    openNamedImage: (name: string) => string
    imagePreview: string
    closeImage: string
    imageUnsupported: (name: string) => string
    imageTooMany: (max: number) => string
    imageTooLarge: (name: string, max: string) => string
    imageMessageTooLarge: (max: string) => string
    imageDimensionTooLarge: (name: string, max: number) => string
    imagePixelsTooLarge: (name: string, max: number) => string
    imageDecodeFailed: (name: string) => string
    imageModelUnsupported: string
    imageSubagentUnsupported: string
    imageSendFailed: (reason: string) => string
    selectionChip: string
    selectionAttached: string
    selectionTruncated: string
    removeSelection: string
    scrollToBottom: string
    dismissError: string
    record: string
    recordStop: string
    recordDiscard: string
    recordDiscardTitle: string
    recordingActive: string
    recordingExporting: string
    recordingFrames: (frames: number, dropped: number) => string
    recordingExported: (filename: string) => string
    recordingSaving: (filename: string) => string
    recordingNotSaved: string
    recordingCleared: string
    recordingFailed: (reason: string) => string
    liveView: {
      enable: string
      disable: string
      title: string
      starting: string
      statusStream: string
      statusPoll: string
      statusStarting: string
      statusUnavailable: string
      unavailableWithReason: (reason: string) => string
      focusTab: string
      retry: string
      reasons: Record<LiveViewUnavailableCode, string>
    }
    voice: {
      start: string
      stopAndTranscribe: string
      cancel: string
      requesting: string
      recording: (duration: string) => string
      transcribing: string
      unavailable: string
      errors: {
        permission: string
        deviceMissing: string
        unsupported: string
        unavailable: string
        tooLarge: string
        transcribe: string
        empty: string
      }
    }
  }
}

const EN: PanelCopy = {
  documentTitle: 'dsh Browser Assistant',
  status: {
    connected: 'Connected',
    connecting: 'Connecting…',
    reconnecting: 'Reconnecting…',
    stopped: 'Disconnected',
  },
  approval: {
    eyebrow: 'Security check',
    readTitle: 'Allow page access?',
    actionTitle: 'Allow page action?',
    request: 'Request',
    origins: 'Origins involved',
    unknownOrigin: 'Unknown origin',
    deny: 'Deny',
    allowOnce: 'Allow once',
    alwaysAllowReads: 'Always allow reads',
    trustSession: 'Trust this domain for this session',
    readFootnote: 'Esc to deny · You can disable automatic reading in Settings at any time',
    actionFootnote: 'Esc to deny · Temporary trust ends when the side panel closes · Typed content is never shown',
  },
  tool: {
    running: 'Working on page',
    complete: 'Page action',
    inProgress: 'In progress',
    completed: 'Completed',
    done: 'Done',
    labels: {
      browser_snapshot: 'Read page',
      browser_click: 'Click element',
      browser_type: 'Enter text',
      browser_press: 'Press key',
      browser_scroll: 'Scroll page',
      browser_navigate: 'Open page',
      browser_open_tab: 'Open new tab',
      browser_list_tabs: 'List open tabs',
      browser_follow_tab: 'Follow tab',
      browser_close_tab: 'Close tab',
      browser_back: 'Go back',
      browser_forward: 'Go forward',
      browser_reload: 'Reload page',
      browser_get_text: 'Extract text',
      browser_wait: 'Wait for page',
    },
    overflow: (shown, total) => `${shown.join(' → ')} → ${total - shown.length} more`,
  },
  tabTarget: {
    unknownTab: 'Untitled tab',
    workingIn: (controlled) => `Assistant is working in: ${controlled}`,
    closed: 'The page the assistant was using was closed',
    switchToIt: 'Switch to it',
    switchToItTitle: 'Show the page the assistant is working in',
    useThisPage: 'Use this page',
    useThisPageTitle: 'Have the assistant continue on the page you are viewing',
    thisPage: 'This page',
    noPage: 'No usable page',
    chipTitle: (page) => `The next message acts on: ${page}`,
    chipToggleTitle: (page) => `The next message acts on: ${page}. Click to switch between this page and the assistant’s previous page.`,
    noUsablePage: 'The page the assistant was using was closed, and it cannot work on the current page. Open a web page, then send again.',
  },
  question: {
    eyebrow: 'Waiting for your answer',
    title: 'The assistant needs your input',
    customAlternative: 'Or type a different answer',
    customAnswer: 'Type your answer',
    dismiss: 'Dismiss',
    answer: 'Answer',
    answering: 'Answering…',
    alreadyAnswered: 'This question was already handled in another window.',
    answerRejected: 'The answer was not accepted. Review it and try again.',
  },
  settings: {
    back: 'Back to chat',
    eyebrow: 'Browser assistant',
    title: 'Settings',
    bridgeAddress: 'Bridge address',
    bridgeHelp: 'Leave blank to detect a local service automatically',
    bridgePlaceholder: 'Auto-detect 3080 / 3081 / 3090 / 14389 / 43189',
    tokenHelp: 'Required by Firefox and remote deployments',
    tokenPlaceholder: 'Required for Firefox / remote deployments',
    pageSharing: 'Page content sharing',
    pageSharingHelp: 'Control when the assistant can read page text',
    sharingAuto: 'Share automatically (default)',
    sharingAsk: 'Ask every time',
    sharingOff: 'Off',
    unrestrictedBrowserAccess: 'Allow unrestricted browser control',
    unrestrictedBrowserAccessHelp: 'Let the model read every HTTP(S) page, inspect all open tab titles and URLs, and perform actions—including following and closing tabs—without confirmation. Browser-protected page content remains inaccessible.',
    approvalNotifications: 'Browser approval notifications',
    approvalNotificationsHelp: 'Notify you when an approval arrives while the side panel is closed',
    autoResumeSession: "Resume this page's conversation",
    autoResumeSessionHelp: 'Reopen the conversation associated with this tab and page path; other pages start a new conversation',
    indicatorMode: 'Visible work indicator',
    indicatorModeHelp: 'Show running browser work on the toolbar badge, and optionally as a dot inside the assisted page',
    indicatorBadge: 'Badge only',
    indicatorBadgeOverlay: 'Badge and in-page dot (default)',
    indicatorOff: 'Off',
    tabIsolation: 'Restrict tools to this session\'s tabs',
    tabIsolationHelp: 'Only the tab this conversation bound to, tabs it opened, and tabs you told it to follow can be operated; anything else is refused',
    keepAlive: 'Keep the assistant connection warm',
    keepAliveHelp: 'Hold a small background document while the side panel is open so browser tools answer immediately; turn it off to reduce background activity',
    trustedOrigins: 'Always-allowed domains',
    trustedOriginsHelp: 'The approval dialog can trust a domain for the current side-panel session only. Domains added here permanently skip action confirmation when every known origin is trusted. Wildcards include the base domain and subdomains, and stay scoped to their scheme and port; `*.example.com` defaults to HTTPS.',
    trustedOriginInput: 'Domain to always trust (e.g. https://example.com or https://*.example.com)',
    add: 'Add',
    invalidOrigin: 'Enter an http:// or https:// origin, or a wildcard such as https://*.example.com.',
    noTrustedOrigins: 'No domains are currently trusted.',
    remove: 'Remove',
    removeOrigin: (origin) => `Remove ${origin}`,
    save: 'Save & Connect',
    cancel: 'Cancel',
    snapshotHint: (maxChars) => `Page snapshots are limited to ${maxChars} characters and longer content is truncated. Change snapshotMaxChars in the dsh plugin to adjust this limit.`,
    relaySection: 'Models & API relay',
    relayHelp: 'Point the assistant at your own API relay. Each profile becomes one provider route; changes take effect on the next message without a restart.',
    relayName: 'Profile name',
    relayNamePlaceholder: 'e.g. my-relay',
    relayProtocol: 'API format',
    relayProtocolClaude: 'Claude (Anthropic Messages)',
    relayProtocolOpenai: 'OpenAI (Chat Completions)',
    relayProtocolCodex: 'Codex (OpenAI Responses)',
    relayBaseUrl: 'Base URL',
    relayToken: 'Token',
    relayTokenPlaceholder: (configured) => configured ? 'Saved — type to replace' : 'API token for the relay',
    relayModels: 'Models',
    relayModelsHelp: 'One model per line as `id, context window` — e.g. `claude-sonnet-4-5, 200000`. The context window is optional.',
    relayModelsPlaceholder: 'model-id, 128000',
    relayFetchModels: 'Fetch models',
    relayFetching: 'Fetching models…',
    relayFetchOk: (count) => `Filled in ${count} models from the relay.`,
    relayNeedBaseUrl: 'Enter a base URL first.',
    relayOpenaiListingNote: ' (listed via the relay\'s OpenAI-compatible endpoint)',
    relayAdd: 'Add profile',
    relayRemove: 'Remove profile',
    relaySetDefault: 'Use as default model',
    relaySetDefaultHelp: 'New conversations start with the first model of this profile',
    relayTest: 'Test connection',
    relayTesting: 'Testing…',
    relayTestOk: (count, names) => `OK — ${count} model(s): ${names}`,
    relayTestFailed: (reason) => `Failed: ${reason}`,
    relayTestManualOnly: 'This protocol does not support listing models; fill them in manually.',
    relaySavedOk: 'Relay profiles saved.',
    relaySaveFailed: (reason) => `Saving failed: ${reason}`,
    relayEmpty: 'No relay profiles yet.',
    relayInvalidName: 'Enter a profile name.',
    diagnostics: 'Local event counters',
    diagnosticsHelp: 'Counts from this background session only. Nothing leaves the browser.',
  },
  update: {
    eyebrow: 'Release channel',
    title: 'Updates',
    idleTitle: 'Ready to check',
    idleBody: 'Compare this build with the version on GitHub main.',
    checking: 'Checking…',
    checkingBody: 'Reading the latest extension manifest from GitHub.',
    currentTitle: 'No update found',
    currentBody: (latestVersion) => `Repository version: v${latestVersion}.`,
    availableTitle: (latestVersion) => `Version ${latestVersion} is available`,
    availableLoadingBody: 'Confirming how this extension was installed before offering an update command.',
    availableManagedBody: 'Copy the managed update command and run it in Terminal.',
    availableCheckoutBody: 'Pull or switch to the revision you want in the original checkout, then rerun its installer.',
    availableUnknownBody: 'This copy predates install-source metadata. Use the same update flow you originally installed with; no command will be copied.',
    reloadReminder: 'After updating, open chrome://extensions, find “dsh Browser Assistant,” click the rotating-arrow Reload button on its card, then restart dsh.',
    loadingInstall: 'Identifying install…',
    managedInstall: 'Managed install',
    checkoutInstall: 'Local checkout',
    unknownInstall: 'Install source unknown',
    errorTitle: 'Could not check for updates',
    errorBody: 'Check your network connection and try again.',
    check: 'Check for updates',
    copyManagedCommand: 'Copy update command',
    copyCheckoutCommand: 'Copy checkout command',
    copied: 'Command copied',
    copyError: 'Could not copy the command. Run the installer from the original installation source instead.',
  },
  app: {
    openSettings: 'Open settings',
    settings: 'Settings',
    openSessions: 'Session history',
    sessions: 'Sessions',
    newSession: 'New chat',
    sessionPickerLoading: 'Loading…',
    sessionPickerEmpty: 'No past sessions yet',
    deleteSession: 'Delete session',
    deleteSessionConfirm: (title) => `Delete “${title}”? Its conversation history will be removed permanently.`,
    deleteSessionFailed: (reason) => `Delete failed: ${reason}`,
    deletePurgeFailed: (reason) => `Removed from the list, but file cleanup failed (it may reappear after dsh restarts): ${reason}`,
    emptyTitle: 'Hand me the current page',
    emptyDescription: 'I can read the page, find information, and click, fill, or navigate for you.',
    overviewPage: 'Give me an overview',
    overviewPrompt: 'First give me an overview of the current page, tell me the most important information, and wait for my next instruction.',
    assistant: 'Assistant',
    assistantWorking: 'Assistant is working',
    organizingResults: 'Organizing results',
    thinking: 'Thinking',
    connectedPlaceholder: 'Tell me what you want to do on this page…',
    disconnectedPlaceholder: 'Connect to dsh to get started',
    composerHelp: 'Enter to send · Shift + Enter for a new line',
    sendMessage: 'Send message',
    selectModel: 'Model',
    noModelsConfigured: 'No models yet — Host has no routable models.',
    stopTurn: 'Stop generating',
    stoppingTurn: 'Stopping…',
    addImages: 'Add images',
    attach: 'Add to message',
    attachMenu: 'Add to message',
    pasteOrDropHint: 'Tip: you can paste or drop images straight into the composer.',
    commandMenuHeading: 'Commands',
    commandMenuLabel: 'Commands',
    commandMenuFailed: 'Could not load commands',
    addMenuHeading: 'Add',
    queued: 'Queued',
    queuedHint: 'Sends when the current turn finishes.',
    imageUnavailable: 'This dsh host does not advertise image input',
    removeImage: (name) => `Remove ${name}`,
    image: 'Image',
    imageLoading: 'Loading…',
    imageLoadFailed: 'Could not load · Retry',
    openImage: 'Open original image',
    openNamedImage: (name) => `Open ${name}`,
    imagePreview: 'Image preview',
    closeImage: 'Close image preview',
    imageUnsupported: (name) => `${name} is not an image format supported by this dsh host.`,
    imageTooMany: (max) => `You can attach up to ${max} images to one message.`,
    imageTooLarge: (name, max) => `${name} is larger than the per-image limit of ${max}.`,
    imageMessageTooLarge: (max) => `The images in this message exceed the combined limit of ${max}.`,
    imageDimensionTooLarge: (name, max) => `${name} exceeds the maximum width or height of ${max}px.`,
    imagePixelsTooLarge: (name, max) => `${name} exceeds the ${max.toLocaleString()}-pixel limit.`,
    imageDecodeFailed: (name) => `${name} could not be decoded as an image.`,
    imageModelUnsupported: 'The current model does not support images; switch to a model that does.',
    imageSubagentUnsupported: 'Subagent sessions do not support images yet.',
    imageSendFailed: (reason) => `Sending images failed (${reason}). Your draft has been restored; try again.`,
    selectionChip: '1 selection',
    selectionAttached: 'Selected text',
    selectionTruncated: '(truncated)',
    removeSelection: 'Remove the selected text',
    scrollToBottom: 'Scroll to latest',
    dismissError: 'Dismiss the error',
    record: 'Record this tab as a GIF',
    recordStop: 'Stop and download the recording',
    recordDiscard: 'Discard',
    recordDiscardTitle: 'Discard the recording without saving it',
    recordingActive: 'Recording',
    recordingExporting: 'Encoding the GIF…',
    recordingFrames: (frames, dropped) => dropped === 0
      ? `${frames} frame${frames === 1 ? '' : 's'} captured`
      : `${frames} frames captured · ${dropped} dropped to stay inside the limits`,
    recordingExported: (filename) => `Recording exported as ${filename}.`,
    recordingSaving: (filename) => `Saving the recording as ${filename}…`,
    recordingNotSaved: 'The recording was not saved: the download was cancelled or failed.',
    recordingCleared: 'Recording cleared.',
    recordingFailed: (reason) => `Recording failed: ${reason}`,
    liveView: {
      enable: 'Show the live view',
      disable: 'Hide the live view',
      title: 'Live view',
      starting: 'Starting the live view…',
      statusStream: 'Live',
      statusPoll: 'Background preview · about 1 frame per second',
      statusStarting: 'Starting…',
      statusUnavailable: 'Unavailable',
      unavailableWithReason: (reason) => `Live view unavailable (${reason}).`,
      focusTab: 'Switch to this tab',
      retry: 'Retry',
      reasons: {
        'no-controlled-tab': 'no controlled tab',
        'no-debugger': 'this browser build has no debugger API',
        'tab-not-active': 'the controlled tab is in the background',
        'tab-discarded': 'the controlled tab was discarded to save memory',
        'own-page': 'this is the panel\'s own page, not the page being operated',
        'attach-failed': 'the debugger could not attach',
        'debugger-detached': 'the browser detached the debugger',
      },
    },
    voice: {
      start: 'Start voice input',
      stopAndTranscribe: 'Stop and transcribe',
      cancel: 'Cancel voice input',
      requesting: 'Waiting for the microphone…',
      recording: (duration) => `Recording ${duration} · click to transcribe`,
      transcribing: 'Transcribing…',
      unavailable: 'Voice input is unavailable',
      errors: {
        permission: 'Microphone access was denied. Allow it for this extension and try again.',
        deviceMissing: 'No microphone is available. Connect one and try again.',
        unsupported: 'This browser cannot record microphone audio for transcription.',
        unavailable: 'The dsh host has no speech recognizer configured.',
        tooLarge: 'The recording is larger than the host accepts. Try a shorter one.',
        transcribe: 'Speech transcription failed. Try again.',
        empty: 'No speech was recognized. Try again and speak clearly.',
      },
    },
  },
}

const ZH: PanelCopy = {
  documentTitle: 'dsh 浏览器助手',
  status: {
    connected: '已连接',
    connecting: '连接中…',
    reconnecting: '重连中…',
    stopped: '未连接',
  },
  approval: {
    eyebrow: '安全检查',
    readTitle: '允许读取页面？',
    actionTitle: '允许执行页面操作？',
    request: '请求',
    origins: '涉及来源',
    unknownOrigin: '未知来源',
    deny: '拒绝',
    allowOnce: '仅允许这一次',
    alwaysAllowReads: '始终允许读取',
    trustSession: '本次会话信任此域',
    readFootnote: 'Esc 拒绝 · 可随时在设置中关闭自动读取',
    actionFootnote: 'Esc 拒绝 · 关闭侧栏后临时信任失效 · 输入内容不会显示',
  },
  tool: {
    running: '正在操作页面',
    complete: '页面操作',
    inProgress: '进行中',
    completed: '已完成',
    done: '完成',
    labels: {
      browser_snapshot: '读取页面',
      browser_click: '点击元素',
      browser_type: '填写内容',
      browser_press: '按下按键',
      browser_scroll: '滚动页面',
      browser_navigate: '打开页面',
      browser_open_tab: '打开新标签页',
      browser_list_tabs: '列出标签页',
      browser_follow_tab: '跟随标签页',
      browser_close_tab: '关闭标签页',
      browser_back: '返回上一页',
      browser_forward: '前进下一页',
      browser_reload: '刷新页面',
      browser_get_text: '提取文字',
      browser_wait: '等待页面',
    },
    overflow: (shown, total) => `${shown.join(' → ')} 等${total}个工具`,
  },
  tabTarget: {
    unknownTab: '未命名标签页',
    workingIn: (controlled) => `助手正在此页面工作：${controlled}`,
    closed: '助手使用的页面已关闭',
    switchToIt: '切换过去',
    switchToItTitle: '显示助手正在工作的页面',
    useThisPage: '使用此页面',
    useThisPageTitle: '让助手改在你正在查看的页面上继续',
    thisPage: '当前页面',
    noPage: '无可用页面',
    chipTitle: (page) => `下一条消息将作用于：${page}`,
    chipToggleTitle: (page) => `下一条消息将作用于：${page}。点击可在当前页面与助手之前的页面间切换。`,
    noUsablePage: '助手使用的页面已关闭，且无法在当前页面上工作。请打开一个网页后再发送。',
  },
  question: {
    eyebrow: '等待你的回答',
    title: '助手需要你确认',
    customAlternative: '或输入其他答案',
    customAnswer: '输入你的答案',
    dismiss: '放弃',
    answer: '回答',
    answering: '回答中…',
    alreadyAnswered: '这个问题已在另一个窗口中处理。',
    answerRejected: '回答未被接受，请检查后重试。',
  },
  settings: {
    back: '返回对话',
    eyebrow: '浏览器助手',
    title: '设置',
    bridgeAddress: '桥地址',
    bridgeHelp: '留空时自动检测本机服务',
    bridgePlaceholder: '自动检测 3080 / 3081 / 3090 / 14389 / 43189',
    tokenHelp: 'Firefox 和远程部署需要填写',
    tokenPlaceholder: 'Firefox / 远程部署时填写',
    pageSharing: '页面内容共享',
    pageSharingHelp: '控制助手何时可以读取页面文字',
    sharingAuto: '自动共享（默认）',
    sharingAsk: '每次询问',
    sharingOff: '关闭',
    unrestrictedBrowserAccess: '允许模型完全控制浏览器',
    unrestrictedBrowserAccessHelp: '模型无需确认即可读取所有 HTTP(S) 页面、查看全部已打开标签页的标题和链接，并执行包括跟随、关闭标签页在内的所有操作。浏览器受保护页面的内容仍不可访问。',
    approvalNotifications: '浏览器审批通知',
    approvalNotificationsHelp: '侧栏关闭时收到审批请求，通过系统通知提醒你',
    autoResumeSession: '续接当前页面会话',
    autoResumeSessionHelp: '重新打开当前标签页此页面的会话；其他页面会新建会话',
    indicatorMode: '工作状态提示',
    indicatorModeHelp: '在工具栏徽标上显示浏览器操作进行中，可选择同时在被操作的页面内显示光点',
    indicatorBadge: '仅徽标',
    indicatorBadgeOverlay: '徽标与页内光点（默认）',
    indicatorOff: '关闭',
    tabIsolation: '限定本会话可操作的标签页',
    tabIsolationHelp: '只有本会话绑定的标签页、它自己打开的标签页，以及你让它跟随的标签页可以被操作，其余一律拒绝',
    keepAlive: '保持助手连接常驻',
    keepAliveHelp: '侧栏打开期间维持一个后台文档，让浏览器工具即时响应；关闭可减少后台活动',
    trustedOrigins: '永久免确认域名',
    trustedOriginsHelp: '审批框可只信任本次侧栏会话。这里添加的域名仅在所有已知来源均受信任时免除操作确认。通配符包含主域及其子域，并严格区分协议和端口；`*.example.com` 默认使用 HTTPS。',
    trustedOriginInput: '要永久信任的域名（如 https://example.com 或 https://*.example.com）',
    add: '添加',
    invalidOrigin: '请输入 http://、https:// 来源或 https://*.example.com 形式的通配符。',
    noTrustedOrigins: '尚未信任任何域名。',
    remove: '移除',
    removeOrigin: (origin) => `移除 ${origin}`,
    save: '保存并连接',
    cancel: '取消',
    snapshotHint: (maxChars) => `页面快照上限为 ${maxChars} 字符，超出内容会被截断。可在 dsh 插件中调整 snapshotMaxChars。`,
    relaySection: '模型与中转服务',
    relayHelp: '把助手接到你自己的 API 中转站。每个档案对应一条提供方路由，保存后下一条消息即生效，无需重启。',
    relayName: '档案名称',
    relayNamePlaceholder: '例如 my-relay',
    relayProtocol: '接口格式',
    relayProtocolClaude: 'Claude（Anthropic Messages）',
    relayProtocolOpenai: 'OpenAI（Chat Completions）',
    relayProtocolCodex: 'Codex（OpenAI Responses）',
    relayBaseUrl: '中转地址 Base URL',
    relayToken: '令牌 Token',
    relayTokenPlaceholder: (configured) => configured ? '已保存 — 输入可替换' : '中转站的 API 令牌',
    relayModels: '模型列表',
    relayModelsHelp: '每行一个模型，格式 `模型ID, 上下文窗口` — 如 `claude-sonnet-4-5, 200000`。上下文窗口可省略。',
    relayModelsPlaceholder: 'model-id, 128000',
    relayFetchModels: '获取模型列表',
    relayFetching: '正在获取模型列表…',
    relayFetchOk: (count) => `已从中转站填入 ${count} 个模型。`,
    relayNeedBaseUrl: '请先填写中转地址 Base URL。',
    relayOpenaiListingNote: '（经中转站的 OpenAI 兼容接口列出）',
    relayAdd: '添加档案',
    relayRemove: '删除档案',
    relaySetDefault: '设为默认模型',
    relaySetDefaultHelp: '新会话将默认使用该档案的第一个模型',
    relayTest: '测试连接',
    relayTesting: '测试中…',
    relayTestOk: (count, names) => `连接成功 — ${count} 个模型：${names}`,
    relayTestFailed: (reason) => `连接失败：${reason}`,
    relayTestManualOnly: '该协议不支持在线列出模型，请手动填写模型列表。',
    relaySavedOk: '中转配置已保存。',
    relaySaveFailed: (reason) => `保存失败：${reason}`,
    relayEmpty: '还没有中转档案。',
    relayInvalidName: '请填写档案名称。',
    diagnostics: '本地事件计数',
    diagnosticsHelp: '仅统计本次后台会话内的事件，不会发送到任何地方。',
  },
  update: {
    eyebrow: '发布通道',
    title: '软件更新',
    idleTitle: '可以检查新版本',
    idleBody: '与 GitHub main 上的扩展版本进行比较。',
    checking: '正在检查…',
    checkingBody: '正在读取 GitHub 上的最新扩展清单。',
    currentTitle: '未发现更新',
    currentBody: (latestVersion) => `仓库版本：v${latestVersion}。`,
    availableTitle: (latestVersion) => `发现新版本 ${latestVersion}`,
    availableLoadingBody: '正在确认此扩展的安装来源，然后再提供更新命令。',
    availableManagedBody: '复制托管更新命令并在终端运行。',
    availableCheckoutBody: '请先在原 checkout 中 pull 或切换到目标 revision，再重新运行其中的安装脚本。',
    availableUnknownBody: '这个副本没有安装来源记录。请沿用最初的更新方式；这里不会复制可能覆盖来源的命令。',
    reloadReminder: '更新完成后，打开 chrome://extensions，找到“dsh 浏览器助手”，点击卡片上的“重新加载”旋转箭头，然后重启 dsh。',
    loadingInstall: '正在识别安装来源…',
    managedInstall: '托管安装',
    checkoutInstall: '本地 checkout',
    unknownInstall: '安装来源未知',
    errorTitle: '暂时无法检查更新',
    errorBody: '请检查网络连接，然后重试。',
    check: '检查更新',
    copyManagedCommand: '复制更新命令',
    copyCheckoutCommand: '复制 checkout 命令',
    copied: '命令已复制',
    copyError: '无法复制命令，请回到原安装来源重新运行安装脚本。',
  },
  app: {
    openSettings: '打开设置',
    settings: '设置',
    openSessions: '历史会话',
    sessions: '会话',
    newSession: '新对话',
    sessionPickerLoading: '加载中…',
    sessionPickerEmpty: '暂无历史会话',
    deleteSession: '删除会话',
    deleteSessionConfirm: (title) => `确定删除「${title}」吗？对话历史将被永久移除。`,
    deleteSessionFailed: (reason) => `删除失败：${reason}`,
    deletePurgeFailed: (reason) => `已从列表移除，但文件清理失败（dsh 重启后可能再次出现）：${reason}`,
    emptyTitle: '把当前页面交给我',
    emptyDescription: '我可以阅读页面、查找信息，也可以替你点击、填写和导航。',
    overviewPage: '先概览这个页面',
    overviewPrompt: '请先概览当前页面，告诉我最重要的信息，并等待我的下一步指令。',
    assistant: '助手',
    assistantWorking: '助手正在处理',
    organizingResults: '正在整理结果',
    thinking: '正在思考',
    connectedPlaceholder: '告诉我想在这个页面做什么…',
    disconnectedPlaceholder: '连接 dsh 后即可开始',
    composerHelp: 'Enter 发送 · Shift + Enter 换行',
    sendMessage: '发送消息',
    selectModel: '模型',
    noModelsConfigured: '暂无模型 — Host 尚未提供可用模型。',
    stopTurn: '停止生成',
    stoppingTurn: '正在停止…',
    addImages: '添加图片',
    attach: '添加到消息',
    attachMenu: '添加到消息',
    pasteOrDropHint: '提示：可直接粘贴或拖入图片。',
    commandMenuHeading: '指令',
    commandMenuLabel: '指令',
    commandMenuFailed: '无法加载指令列表',
    addMenuHeading: '添加',
    queued: '排队中',
    queuedHint: '当前回合结束后自动发送。',
    imageUnavailable: '当前 dsh 宿主未声明图片输入能力',
    removeImage: (name) => `移除 ${name}`,
    image: '图片',
    imageLoading: '加载中…',
    imageLoadFailed: '加载失败 · 重试',
    openImage: '查看原图',
    openNamedImage: (name) => `查看 ${name}`,
    imagePreview: '图片预览',
    closeImage: '关闭图片预览',
    imageUnsupported: (name) => `${name} 不是当前 dsh 宿主支持的图片格式。`,
    imageTooMany: (max) => `每条消息最多可添加 ${max} 张图片。`,
    imageTooLarge: (name, max) => `${name} 超过单张图片 ${max} 的限制。`,
    imageMessageTooLarge: (max) => `本条消息的图片总大小超过 ${max}。`,
    imageDimensionTooLarge: (name, max) => `${name} 的宽或高超过 ${max}px。`,
    imagePixelsTooLarge: (name, max) => `${name} 超过 ${max.toLocaleString()} 像素的限制。`,
    imageDecodeFailed: (name) => `无法将 ${name} 解码为图片。`,
    imageModelUnsupported: '当前模型不支持图片，请切换到支持图片的模型。',
    imageSubagentUnsupported: '子智能体会话暂不支持图片。',
    imageSendFailed: (reason) => `图片发送失败（${reason}）。草稿已恢复，请重试。`,
    selectionChip: '1 处选中内容',
    selectionAttached: '选中的网页内容',
    selectionTruncated: '（已截断）',
    removeSelection: '移除选中内容',
    scrollToBottom: '回到最新消息',
    dismissError: '关闭错误提示',
    record: '录制当前标签页并导出 GIF',
    recordStop: '停止录制并下载',
    recordDiscard: '放弃',
    recordDiscardTitle: '放弃本次录制，不保存',
    recordingActive: '录制中',
    recordingExporting: '正在编码 GIF…',
    recordingFrames: (frames, dropped) => dropped === 0
      ? `已录制 ${frames} 帧`
      : `已录制 ${frames} 帧 · 因超出上限丢弃 ${dropped} 帧`,
    recordingExported: (filename) => `录制已导出为 ${filename}。`,
    recordingSaving: (filename) => `正在将录制保存为 ${filename}…`,
    recordingNotSaved: '录制未保存：下载被取消或失败。',
    recordingCleared: '录制已清除。',
    recordingFailed: (reason) => `录制失败：${reason}`,
    liveView: {
      enable: '显示实时画面',
      disable: '隐藏实时画面',
      title: '实时画面',
      starting: '正在启动实时画面…',
      statusStream: '实时',
      statusPoll: '后台预览 · 约每秒 1 帧',
      statusStarting: '启动中…',
      statusUnavailable: '不可用',
      unavailableWithReason: (reason) => `实时画面不可用（${reason}）。`,
      focusTab: '切到这个标签页',
      retry: '重试',
      reasons: {
        'no-controlled-tab': '没有受控标签页',
        'no-debugger': '此浏览器不可用调试器',
        'tab-not-active': '受控标签页在后台',
        'tab-discarded': '受控标签页已被休眠以节省内存',
        'own-page': '这是面板自己的页面，不是被操作的那个页面',
        'attach-failed': '调试器无法附加',
        'debugger-detached': '浏览器已断开调试器',
      },
    },
    voice: {
      start: '开始语音输入',
      stopAndTranscribe: '结束录音并转写',
      cancel: '取消语音输入',
      requesting: '正在等待麦克风…',
      recording: (duration) => `录音中 ${duration} · 再点一次转写`,
      transcribing: '正在转写…',
      unavailable: '语音输入不可用',
      errors: {
        permission: '麦克风权限被拒绝。请为本扩展允许麦克风访问后重试。',
        deviceMissing: '没有可用的麦克风。请连接麦克风后重试。',
        unsupported: '此浏览器无法录制麦克风音频用于转写。',
        unavailable: 'dsh 宿主未配置语音识别器。',
        tooLarge: '录音超过宿主允许的大小。请缩短录音后重试。',
        transcribe: '语音转写失败，请重试。',
        empty: '未识别到语音内容。请重试并清晰朗读。',
      },
    },
  },
}

export const PANEL_COPY: Record<UiLocale, PanelCopy> = { en: EN, zh: ZH }
