import {
  attachment,
  captureNames,
  captureRow,
  maxCaptures,
  maxImageEdge,
  maxImageLength,
  maxRefs,
  referenceKey,
  references,
} from './references.js'
const $ = (id) => document.getElementById(id)
function make(parent, tag, cls, text) {
  const node = document.createElement(tag)
  node.className = cls
  if (text) node.textContent = text
  parent.append(node)
  return node
}

// Use the filmstrip for this occurrence. Two cuts from the same source
// should not both show the bin's first frame.
function previewImage(ref) {
  const id = ref.clip || ref.asset
  if (ref.capture || ref.decision || ref.cue != null || !id || !/^[\w-]{1,80}$/.test(id)) return
  const selector = ref.clip ? '[data-clip="' + id + '"] img' : '#bank [data-asset="' + id + '"] img'
  const pictures = document.querySelectorAll?.(selector)
  if (pictures?.length) return pictures[Math.floor(pictures.length / 2)]
}

function thumbnail(ref) {
  const image = previewImage(ref)
  if (!image?.complete || !image.naturalWidth || !image.naturalHeight) return
  // The local URL includes a session token. Only a small re-encoded icon
  // can leave the editor, and only as display metadata on a selected item.
  try {
    const canvas = document.createElement('canvas')
    const scale = Math.min(80 / image.naturalWidth, 80 / image.naturalHeight)
    canvas.width = Math.max(1, Math.round(image.naturalWidth * scale))
    canvas.height = Math.max(1, Math.round(image.naturalHeight * scale))
    canvas.getContext('2d').drawImage(image, 0, 0, canvas.width, canvas.height)
    const src = canvas.toDataURL('image/jpeg', 0.68)
    if (src.startsWith('data:image/jpeg;base64,') && src.length <= 5000)
      return { src, mimeType: 'image/jpeg' }
  } catch {
    // Missing or restricted pixels must not interrupt live selection.
  }
}

// A studio inside an MCP App gets a dedicated port from its parent. An ordinary
// tab cannot push messages into an arbitrary desktop conversation.
function embedded(onMessage) {
  if (window === window.parent || !/\/embed-[0-9a-f]{36}\.html$/.test(location.pathname)) return
  let channel, deferred
  window.addEventListener('message', function connect(event) {
    if (event.source !== window.parent || event.data !== 'cocut:connect' || !event.ports[0]) return
    window.removeEventListener('message', connect)
    channel = event.ports[0]
    channel.onmessage = ({ data }) => onMessage(data)
    channel.postMessage({ type: 'ready' })
    if (deferred) channel.postMessage(deferred)
    deferred = undefined
  })
  return (message) => {
    if (channel) channel.postMessage(message)
    else if (message.type === 'context') deferred = message
  }
}

export function composer({
  client = crypto.randomUUID(),
  read,
  bin,
  api,
  toast,
  reveal,
  focusRegion,
  onReferences,
  clearFocus,
}) {
  const toggle = $('attachGroup'),
    multiButton = $('multiPick'),
    list = $('selectionList'),
    badge = $('readState'),
    copyButton = $('copyImages'),
    pictures = new Map()
  let copying = false,
    writes = Promise.resolve(),
    project,
    version,
    pendingPin,
    handoff,
    capabilities,
    connection,
    canPin = false,
    index = [],
    live = [],
    restoredContext,
    pinned = [],
    multiple = false,
    signature,
    group,
    seen,
    delivered,
    mirrorId,
    sourceLinked = false,
    streamReady = false,
    pairRequested = false,
    autoPairTried = false,
    browserAvailable = false,
    canAttach = false,
    presentation = false,
    asDraft = false,
    offline = false,
    last = ''
  const host = embedded((event) => {
    if (event?.type === 'restore' && !last) {
      restoredContext = event
      restore()
    }
    if (event?.type === 'handoff') {
      handoff = event
      receiveDraft()
    }
    if (event?.type === 'capabilities') {
      canPin = event.pin
      canAttach = event.context
      presentation = !!event.presentation
      capabilities = { context: event.context, draft: canPin, fullscreen: event.fullscreen, presentation }
      reportConnection()
      connectPeer()
      paint()
    }
    if (event?.type === 'accepted' && connection) {
      const { kind, count } = event
      const id = project
      const ack = { kind, count }
      if (kind === 'selection' && mirrorId && event.selectionId === mirrorId)
        ack.peer = { client, selectionId: mirrorId }
      connection = connection.then(async (connectionId) => {
        if (connectionId) await api('desktop-accepted', { connectionId, ...ack }, id).catch(() => {})
        return connectionId
      })
    }
    if (
      event?.type === 'accepted' &&
      event.selectionId === selectionId() &&
      event.count === rows().length
    ) {
      delivered = group
      asDraft = event.kind === 'draft'
      status()
    }
    if (event?.type === 'error') {
      // A failed draft may already have cleared the host's temporary context.
      // Re-clicking the same clip must be able to attach it again.
      last = ''
      if (event.action !== 'context') pendingPin = null
      paint()
      toast(event.message)
    }
    if (event?.type === 'pinned' && pendingPin) {
      // Keep any later selection if the user clicked again during the host round trip.
      if (pendingPin === JSON.stringify(blocks())) {
        // The user can now send this explicit draft. Retain its exact editing
        // targets until the next selection without duplicating the host chips.
        delivered = group
        asDraft = true
        last = pendingPin
        sync()
      }
      pendingPin = null
      paint()
      toast('已加入当前对话草稿，等待你发送')
    }
    if (event?.type === 'removed') {
      // The host is authoritative when someone removes a chip in its composer.
      if (
        event.previous &&
        JSON.stringify(blocks().map((x) => x.text)) !== JSON.stringify(event.previous) &&
        JSON.stringify(rows().map((x) => attachment(x).text)) !== JSON.stringify(event.previous)
      )
        return
      if (mirrorId) {
        const id = mirrorId
        api('desktop-restrict', { client, selectionId: id, keys: event.keys }, project).catch(() => {
          if (id === mirrorId) {
            peerMessage('mirror', {})
            toast('网页选区已更新，请重新选择')
          }
        })
        return
      }
      keepOnly(event.keys)
    }
  })
  document.body.classList.toggle('embedded', !!host)
  const lookup = (key) => pictures.get(key) || index.find((x) => x.key === key)
  function rows() {
    return [...new Set([...pinned, ...live])].map(lookup).filter(Boolean)
  }
  const images = () =>
    rows()
      .filter((x) => x.ref.capture)
      .map(({ ref, data }) => ({ capture: ref.capture, data }))
  function pixels() {
    const files = images()
    return files.length ? { images: files } : {}
  }
  function makePicture(ref, data) {
    const { state, draft, dirty } = read()
    if (
      ref?.project !== state.id ||
      ref.version !== state.version ||
      ref.revision !== state.revision ||
      !!ref.unsaved !== !!dirty ||
      !Object.hasOwn(captureNames, ref.area) ||
      Object.keys(ref).some(
        (k) =>
          ![
            'project',
            'version',
            'revision',
            'unsaved',
            'area',
            'capture',
            'width',
            'height',
            'at',
            'leftPct',
            'topPct',
            'rightPct',
            'bottomPct',
          ].includes(k)
      ) ||
      ![ref.width, ref.height].every((v) => Number.isInteger(v) && v > 0 && v <= maxImageEdge) ||
      ![ref.leftPct, ref.topPct, ref.rightPct, ref.bottomPct].every(
        (v) => Number.isFinite(v) && v >= 0 && v <= 100
      ) ||
      ref.leftPct >= ref.rightPct ||
      ref.topPct >= ref.bottomPct ||
      (ref.at !== undefined && (!Number.isSafeInteger(ref.at) || ref.at < 0 || ref.at > 1e9)) ||
      (['cut', 'source'].includes(ref.area) && ref.at === undefined) ||
      (ref.unsaved !== undefined && ref.unsaved !== true) ||
      !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(ref.capture) ||
      typeof data !== 'string' ||
      data.length > maxImageLength ||
      !data.startsWith('/9j/')
    )
      return null
    return { ...captureRow(ref, state.analysis.meta.fps), data, draft }
  }
  function restorePictures(refs, files = []) {
    const captures = refs.filter((ref) => ref?.capture)
    if (captures.length > maxCaptures || !Array.isArray(files) || files.length !== captures.length)
      return []
    return captures
      .map((ref) => makePicture(ref, files.find((file) => file?.capture === ref.capture)?.data))
      .filter(Boolean)
  }
  // A marquee produces one transaction. No progressive posting of a half
  // selected set while the pointer is moving or a frame is being encoded.
  function region(keys, shots = [], extend = false) {
    const additional = shots.map(({ ref, data }) => makePicture(ref, data))
    if (additional.includes(null) || keys.some((k) => !lookup(k)))
      throw Error('画面或素材已变化，请重新框选')
    const prior = extend || multiple ? rows().map((x) => x.key) : []
    const groupKeys = [...new Set([...prior, ...keys, ...additional.map((x) => x.key)])]
    if (!groupKeys.length) return
    if (groupKeys.length > maxRefs) throw Error('选区超过 ' + maxRefs + ' 项，请缩小范围')
    if (groupKeys.filter((key) => key.startsWith('capture/')).length > maxCaptures)
      throw Error('一次最多附带 ' + maxCaptures + ' 张截图，请先移除一张或缩小范围')
    for (const item of additional) pictures.set(item.key, item)
    pinned = []
    live = groupKeys
    signature = undefined
    const focus = focusRegion?.(selected())
    paint()
    sync(focus)
  }
  const selected = () => rows().map((x) => x.ref)
  function selectionId() {
    const next = JSON.stringify([project, selected()])
    if (signature !== next) {
      signature = next
      group = crypto.randomUUID()
    }
    return group
  }
  function blocks() {
    const id = selectionId()
    const picked = rows()
    return picked.map((x, i) => attachment(x, id, picked.length > 1 ? i + 1 : undefined))
  }
  function status() {
    const n = rows().length,
      id = selectionId()
    $('refStatus').hidden = !n
    if (!n && list.matches?.(':popover-open')) list.hidePopover()
    const browser = !host && read().state.desktop && !sourceLinked
    const label = offline
      ? '重连中'
      : delivered === id
        ? presentation || asDraft
          ? '已附加'
          : '已同步'
        : seen === id
          ? '已读取'
          : browser
            ? '网页已选'
            : '已选'
    badge.textContent = label + ' ' + n + ' 项'
    badge.title =
      '查看选区 · ' +
      (delivered === id
        ? presentation || asDraft
          ? '对话已接收选区'
          : '宿主已接收上下文，可能不显示标签'
        : seen === id
          ? 'Agent 已读取选区，输入框的引用需由对话面板接收'
          : canAttach
            ? '选区将同步到当前对话'
            : '网页模式 · 打开当前对话右侧的「可剪 Cocut」应用可自动同步')
    badge.setAttribute('data-confirmed', String(!offline && (seen === id || delivered === id)))
    const help = $('refSource')
    help.hidden = !n || !browser
    if (!help.hidden)
      help.textContent =
        '网页选区可供 Agent 读取。要在输入框看到引用，请从当前对话右上角的「＋」打开「可剪 Cocut」。'
    $('linkSelection').hidden = !!(
      n ||
      !host ||
      !canAttach ||
      !streamReady ||
      !read().state.desktop ||
      !browserAvailable ||
      pairRequested ||
      read().dirty ||
      restoredContext ||
      handoff
    )
  }
  function mode(on) {
    multiple = on
    multiButton.setAttribute('aria-pressed', String(on))
  }
  multiButton.onclick = () => mode(!multiple)
  $('clearRefs').onclick = () => {
    pinned = []
    live = []
    removed()
  }
  const annotation =
    !host && typeof document.oai?.annotation?.request === 'function' ? document.oai.annotation : null
  // Selection sync never opens a second input. A native browser annotation or
  // host draft is a separate, explicit user gesture for clients that need it.
  toggle.onclick = () => {
    if (!rows().length || toggle.disabled) return
    if (annotation) return annotate()
    if (!host || !canPin) return
    const content = blocks()
    pendingPin = JSON.stringify(content)
    paint()
    host({ type: 'pin', content, selectionId: group, ...pixels() })
  }
  badge.onclick = () => {
    const rect = badge.getBoundingClientRect()
    list.style.left = Math.max(8, Math.min(innerWidth - 324, rect.left)) + 'px'
    list.style.bottom = Math.max(8, innerHeight - rect.top + 6) + 'px'
    list.style.maxHeight = Math.max(64, rect.top - 16) + 'px'
  }
  // An ordinary file paste is an explicit alternative for other apps.
  // It must never run on selection, host updates, or an editor shortcut
  // while the user is copying text.
  function copyStatus() {
    const { state } = read()
    const count = rows().length
    const limit = state.imageCopyLimit
    copyButton.hidden = !limit || !count || !!mirrorId
    if (copyButton.hidden) return
    copyButton.querySelector('kbd').textContent = /Mac/i.test(navigator.platform) ? '⇧C' : 'Shift+C'
    copyButton.querySelector('span').textContent = copying ? '正在准备…' : '复制 ' + count + ' 张图片'
    copyButton.disabled = copying || state.status === 'working' || count > limit
    copyButton.title =
      count > limit
        ? '一次最多复制 ' + limit + ' 项'
        : '每项一张预览图，截图保持原图。只复制到系统剪贴板，由你粘贴。'
  }
  async function copySelection(event) {
    if (!event.isTrusted || copying || copyButton.hidden || copyButton.disabled) return
    const id = selectionId(),
      target = project
    copying = true
    copyStatus()
    try {
      await writes
      if (id !== selectionId() || project !== target) throw Error('选区已更新，请重新复制')
      const result = await api('copy-images', { client, selectionId: id }, target)
      if (project !== target) return
      if (list.matches?.(':popover-open')) list.hidePopover()
      const paste = /Mac/i.test(navigator.platform) ? '⌘V' : 'Ctrl+V'
      toast('已复制 ' + result.count + ' 张图片，10 分钟内在对话框按 ' + paste + ' 粘贴')
    } catch (error) {
      toast(error.message)
    } finally {
      copying = false
      copyStatus()
    }
  }
  copyButton.onclick = copySelection
  function copyShortcut(e) {
    if (
      !e.defaultPrevented &&
      e.isTrusted &&
      !e.isComposing &&
      !copyButton.hidden &&
      !copyButton.disabled &&
      !e.target.closest?.('input,textarea,select,dialog,[contenteditable]') &&
      !document.querySelector('dialog[open]') &&
      !window.getSelection()?.toString()
    ) {
      e.preventDefault()
      return copySelection(e)
    }
  }
  // Desktop webviews can dispatch a native Copy command instead of a
  // keyboard event. Cancel the default action only for an editor selection.
  document.addEventListener('copy', copyShortcut)
  document.addEventListener('keydown', (e) => {
    // Webviews may reserve the system Copy command for their native menus.
    const systemCopy = (e.ctrlKey || e.metaKey) && !e.shiftKey
    const imageCopy = e.shiftKey && !e.ctrlKey && !e.metaKey
    if (
      (e.code === 'KeyC' || e.key?.toLowerCase() === 'c') &&
      (systemCopy || imageCopy) &&
      !e.altKey &&
      !e.repeat
    ) {
      copyShortcut(e)
      return
    }
    if (
      e.key === 'Escape' &&
      !e.isComposing &&
      !document.querySelector('dialog[open]') &&
      !list.matches(':popover-open')
    )
      mode(false)
  })
  function metadata() {
    const { id: project, version, revision } = read().state
    const refs = selected()
    const items = refs.map((r) =>
      r.decision
        ? 'source @' + r.from + '+' + r.frames
        : r.track
          ? r.track.toUpperCase() + ' ' + (r.clip ?? r.cue) + ' @' + r.at + '+' + r.frames
          : r.capture
            ? 'capture ' + r.capture
            : 'asset ' + r.asset
    )
    const summary = items.join(' · ')
    return {
      project,
      selectionId: selectionId(),
      version,
      revision,
      count: refs.length,
      items: summary.length <= 256 ? summary : refs.length + ' references in Cocut',
    }
  }
  function annotate() {
    try {
      const request = annotation.request(badge, { omitScreenshot: true, metadata: metadata() })
      if (request?.accepted === true) {
        toast('已请求对话标注，确认后由你发送')
        return
      }
    } catch {
      /* A browser can decline while another annotation is open. */
    }
    toast('浏览器未打开标注。选区已保留，可在左侧说「读取可剪选区」。')
  }
  // Only restore attachments the host says still exist in this conversation.
  // A local editor's selected clip isn't evidence of an attachment.
  function restore() {
    if (!restoredContext || !project || !index.length || read().state.status === 'working') return
    const { refs, selectionId: restoredId, images: files } = restoredContext
    restoredContext = undefined
    if (last || read().dirty || pendingPin || !Array.isArray(refs) || refs.length > maxRefs) return
    for (const row of restorePictures(refs, files)) pictures.set(row.key, row)
    live = refs.flatMap((ref) => {
      const row = lookup(referenceKey(ref))
      return row &&
        Object.keys(row.ref).length === Object.keys(ref).length &&
        Object.entries(row.ref).every(([k, v]) => ref[k] === v)
        ? [row.key]
        : []
    })
    if (live.length === refs.length) {
      selectionId()
      if (
        typeof restoredId === 'string' &&
        /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(restoredId)
      )
        group = restoredId
      last = JSON.stringify(blocks())
      delivered = group
      asDraft = false
    } else {
      toast('部分引用已变化，请重新选择')
      if (!live.length) {
        // Clear this host's stale chips without claiming another live
        // editor's selection on the currently open project.
        paint()
        publish()
        return
      }
    }
    paint()
    sync()
  }
  function sync(selection) {
    mirrorId = undefined
    const { state } = read()
    if (state.id && state.status !== 'working') {
      const { id, version, revision } = state
      const input = {
        selection,
        refs: selected(),
        version,
        revision,
        client,
        selectionId: selectionId(),
        ...pixels(),
      }
      if (Array.isArray(state.referencePins) && pinned.length) input.pinCount = pinned.length
      writes = writes
        .then(() => api('references', input, id))
        .catch((e) => {
          if (project === id) toast(e.message)
        })
    }
    publish()
  }
  function publish() {
    if (!host) return
    const content = blocks()
    const key = JSON.stringify(content)
    if (last === key) return
    last = key
    if (presentation && content.length <= 16) {
      const refs = selected()
      content.forEach((block, i) => {
        const icon = thumbnail(refs[i])
        if (icon) block._meta['openai/thumbnail'] = icon
      })
    }
    host({ type: 'context', content, selectionId: group, ...pixels() })
  }
  function keepOnly(keys) {
    const keep = new Set(keys)
    live = live.filter((k) => keep.has(k))
    pinned = pinned.filter((k) => keep.has(k))
    if (host && !rows().length) last = JSON.stringify(blocks())
    removed()
  }
  $('linkSelection').onclick = () => connectPeer(true)
  async function connectPeer(manual = false) {
    if (
      !host ||
      !canAttach ||
      !streamReady ||
      pairRequested ||
      !project ||
      !read().state.desktop ||
      (!manual && (last || autoPairTried)) ||
      rows().length ||
      restoredContext ||
      handoff ||
      read().dirty
    )
      return
    const route = new URLSearchParams(location.search).get('pair')
    if (!manual && !route) return
    autoPairTried = true
    pairRequested = true
    status()
    try {
      const id = project
      const requested = manual ? (await api('state', null, id)).liveGroup : route
      if (!requested || project !== id || rows().length || !streamReady || read().dirty) throw Error()
      await api('desktop-pair', { client, selectionId: requested }, id)
    } catch {
      pairRequested = false
      status()
      toast('网页选区已变化，请在当前窗口选择')
    }
  }
  function peerMessage(type, event) {
    const { selectionId: id, refs = [] } = event
    if (!host) {
      if (type === 'restrict' && id === selectionId()) keepOnly(event.keys)
      if (type === 'mirror-ack' && (!id || id === selectionId())) {
        sourceLinked = !!id
        presentation = !!event.presentation
        delivered = id
        status()
      }
      return
    }
    if (type === 'browser-selection' || event.ended) {
      if (event.ended) pairRequested = false
      browserAvailable = !!event.available
      status()
    }
    if (type !== 'mirror' || !canAttach || (!id && !mirrorId)) return
    // Pairing is read-only until this editor receives an explicit edit.
    // Never post these rows back as a new selection or take its undo stack.
    const shots = restorePictures(refs, event.images)
    const valid =
      id &&
      !read().dirty &&
      refs.length &&
      refs.length <= maxRefs &&
      refs.every(
        (ref) =>
          !ref.unsaved &&
          [...index, ...shots].some(
            (x) => x.key === referenceKey(ref) && Object.entries(x.ref).every(([k, v]) => ref[k] === v)
          )
      )
    if (!valid && !mirrorId) return
    pictures.clear()
    if (valid) for (const row of shots) pictures.set(row.key, row)
    pinned = []
    live = valid ? refs.map(referenceKey) : []
    mirrorId = valid ? id : undefined
    selectionId()
    if (mirrorId) group = mirrorId
    paint()
    publish()
  }
  // A desktop launch is an explicit request to *draft*, never to send.
  // Defer it until this project's references have finished indexing.
  async function receiveDraft() {
    if (!host || !handoff || !project || read().state.status === 'working') return
    const { project: id, token } = handoff
    handoff = null
    const before = JSON.stringify(selected())
    try {
      if (id !== project || pendingPin || read().dirty) throw Error('请先处理当前修改，再打开草稿')
      const data = await api('desktop-take', { token }, id)
      if (
        id !== project ||
        data.version + '/' + data.revision !== version ||
        read().dirty ||
        before !== JSON.stringify(selected()) ||
        pendingPin
      )
        throw Error('项目或选区已有变化，请回原剪辑台重新打开')
      if (!data.refs.length && !data.note) return
      const keys = data.refs.map(referenceKey)
      if (!keys.every((k) => index.some((row) => row.key === k))) throw Error('请重新选择引用')
      live = keys
      pinned = []
      paint()
      if (canPin) {
        const content = blocks()
        pendingPin = JSON.stringify(content)
        paint()
        host({ type: 'pin', content, note: data.note, selectionId: group })
      } else {
        sync()
        if (data.note) toast('当前 Codex 不支持填入草稿，文字仍保留在原剪辑台')
      }
    } catch (error) {
      toast(error.message)
    }
  }
  function reportConnection() {
    if (!host || !project || !capabilities || !read().state.desktop) return
    const flags = capabilities
    capabilities = null
    connection = api('desktop-ready', flags, project)
      .then((r) => r.connectionId)
      .catch(() => null)
  }
  function refresh() {
    const data = read()
    const stamp = data.state.version + '/' + data.state.revision
    let transfer = false
    if (project !== data.state.id) {
      if (project && pictures.size && !mirrorId && group) {
        const id = project,
          selectionId = group
        writes = writes
          .then(() => api('release-references', { client, selectionId }, id))
          .catch(() => {
            toast('未能清除上一工程的截图，请检查本机连接')
          })
      }
      pictures.clear()
      if (project && host && last) host({ type: 'context', content: [] })
      project = data.state.id
      mirrorId = undefined
      sourceLinked = false
      pairRequested = false
      browserAvailable = !!data.state.liveGroup && !data.state.references?.some((r) => r.unsaved)
      // The editor selection can outlive its chip. Never recreate a removed
      // attachment on reload or feed a different tab's draft to the MCP host.
      const requested = host && new URLSearchParams(location.search).get('selectionId')
      transfer =
        !!requested &&
        requested === data.state.liveGroup &&
        !data.state.references?.some((r) => r.unsaved || r.capture) &&
        !restoredContext
      if (requested && !transfer && !restoredContext) toast('未带入旧选区，请在当前窗口重新选择')
      const restored =
        (host || data.state.liveGroup) && !transfer
          ? []
          : (data.state.references || []).filter((ref) => !ref.unsaved && !ref.capture).map(referenceKey)
      const explicit = new Set(data.state.referencePins || [])
      pinned = restored.filter((k) => explicit.has(k))
      live = restored.filter((k) => !explicit.has(k))
      pendingPin = null
      last = ''
    } else if (version !== stamp && (live.length || pinned.length)) {
      live = []
      pinned = []
      sync()
      toast('剪辑版本已更新，请重新选择引用')
    }
    version = stamp
    const next = references(data)
    // A generated bin asset can finish rendering while its preview is open.
    // It can change revision without advancing the project or draft version.
    if (
      pictures.size &&
      rows().some(
        ({ key, ref }) =>
          ref.mediaRevision != null &&
          next.find((x) => x.key === key)?.ref.mediaRevision !== ref.mediaRevision
      )
    )
      pictures.clear()
    // Ripple cuts can move a cue. Keep its occurrence only if the whole set
    // survives, so deleting one copy can never attach another by accident.
    function remap(key) {
      if (key.startsWith('clip/')) {
        const old = index.find((x) => x.key === key)?.ref
        if (old?.track === 'v1' && old.project === project && data.draft?.spans?.some((s) => !s.id)) {
          const current = next.find((x) => x.key === key)?.ref
          if (
            !current ||
            old.asset !== current.asset ||
            old.from !== current.from ||
            old.frames !== current.frames
          )
            return null
        }
      }
      if (!key.startsWith('caption/')) return key
      const old = index.find((x) => x.key === key)
      if (!old || old.ref.project !== project) return key
      const same = (x) => x.ref.cue === old.ref.cue && !!x.ref.original === !!old.ref.original
      const before = index.filter(same),
        after = next.filter(same)
      return before.length === after.length ? after[before.indexOf(old)].key : null
    }
    live = live.map(remap)
    pinned = pinned.map(remap)
    if (data.state.selection?.cue != null) {
      const key = remap(referenceKey(data.state.selection))
      const focus = next.find((x) => x.key === key)?.ref
      if (focus) {
        const { asset, cue, track, at, frames } = focus
        data.state.selection = { asset, cue, track, at, frames }
      } else data.state.selection = null
    }
    index = next
    // A crop represents a particular rendered draft. After editing, preserve
    // its still-valid source clips but never relabel old pixels as a new frame.
    for (const [key, shot] of pictures)
      if (shot.draft !== data.draft && (data.dirty || shot.ref.unsaved)) pictures.delete(key)
    const valid = (key) => !!lookup(key)
    pinned = pinned.filter(valid)
    live = live.filter(valid)
    restore()
    if (transfer && rows().length) {
      selectionId()
      group = data.state.liveGroup
    }
    paint()
    reportConnection()
    connectPeer()
    receiveDraft()
    if (transfer && rows().length) sync(data.state.selection)
  }
  function select(ref, event) {
    // Updating a placed item in situ is not another click on it.
    if (event?.keepReferences) {
      refresh()
      sync(ref?.cue != null ? read().state.selection : ref)
      return
    }
    if (ref === undefined) {
      const was = JSON.stringify(selected())
      refresh()
      if (was !== JSON.stringify(selected())) sync()
      return
    }
    const next = referenceKey(ref)
    // Shift / Cmd / Ctrl extends the group. Earlier releases also stored pinned picks.
    const extend = next && ((multiple && event) || event?.metaKey || event?.ctrlKey || event?.shiftKey)
    // Some hosts consume context after a send without a removal event.
    // A deliberate click must be able to attach the same clip a second time.
    if (next && !extend && event && rows().length === 1 && rows()[0].key === next) signature = undefined
    if (!extend) live = []
    if (extend && pinned.includes(next)) pinned = pinned.filter((k) => k !== next)
    else if (next && !pinned.includes(next)) {
      if (live.includes(next)) live = live.filter((key) => key !== next)
      else if (pinned.length + live.length >= maxRefs) toast('一次最多引用 ' + maxRefs + ' 项')
      else live.push(next)
    }
    if (extend && clearFocus && !live.includes(next) && !pinned.includes(next)) return clearFocus()
    refresh()
    sync(ref)
  }
  function poster(parent, x) {
    if (x.ref.capture) {
      const img = make(parent, 'img', 'refCrop')
      img.alt = ''
      img.src = 'data:image/jpeg;base64,' + x.data
      return
    }
    if (x.ref.cue != null) {
      make(parent, 'span', 'refIcon', 'T')
      return
    }
    const item = bin.getItem(x.ref.asset, x.ref.mediaRevision)
    if (item?.revision) {
      const img = make(parent, 'img', '')
      img.alt = ''
      img.src = previewImage(x.ref)?.src || bin.poster(item)
    }
  }
  function forget(key) {
    pinned = pinned.filter((k) => k !== key)
    live = live.filter((k) => k !== key)
    removed()
  }
  function removed() {
    const focused = referenceKey(read().state.selection)
    if (clearFocus && focused && !rows().some((x) => x.key === focused)) return clearFocus()
    paint()
    sync()
  }
  function paint() {
    const list = rows()
    for (const key of pictures.keys()) if (!list.some((row) => row.key === key)) pictures.delete(key)
    const preview = $('cropPreview')
    if (preview?.open && !pictures.has(preview.dataset.key)) preview.close()
    const showPicture = (x) => {
      const image = preview.querySelector('img')
      preview.dataset.key = x.key
      image.src = 'data:image/jpeg;base64,' + x.data
      preview.querySelector('h2').textContent = x.title + ' · ' + x.detail
      preview.onclose = () => {
        if (!preview.open) image.removeAttribute('src')
      }
      preview.showModal()
    }
    const thumbnail = $('cropBadge')
    thumbnail.replaceChildren()
    thumbnail.hidden = !pictures.size
    thumbnail.onclick = null
    if (pictures.size) {
      const shot = list.findLast((x) => x.ref.capture)
      poster(thumbnail, shot)
      if (pictures.size > 1) make(thumbnail, 'span', '', pictures.size)
      thumbnail.title = '放大最新截图 · 共 ' + pictures.size + ' 张'
      thumbnail.setAttribute('aria-label', thumbnail.title)
      thumbnail.onclick = () => showPicture(shot)
    }
    status()
    copyStatus()
    onReferences?.(list.map((row) => row.key))
    toggle.hidden = host ? !canPin : !annotation
    toggle.disabled = !!pendingPin || !list.length || read().state.status === 'working'
    toggle.title = host ? '固定到当前对话草稿' : '手动添加网页标注'
    toggle.setAttribute('aria-label', toggle.title)
    const tray = $('mentions')
    if (list.length) {
      badge.setAttribute('oai-annotatable', '可剪选区 · ' + list.length + ' 项')
      badge.setAttribute('oai-annotation-metadata', JSON.stringify(metadata()))
    } else badge.removeAttribute('oai-annotation-metadata')
    tray.replaceChildren()
    for (const x of list) {
      const chip = make(tray, 'div', 'refChip')
      chip.title = x.title + ' · ' + x.detail
      const link = make(chip, 'button', 'plain refLink')
      link.type = 'button'
      link.setAttribute('aria-label', (x.ref.track || x.ref.decision ? '定位到 ' : '预览 ') + x.title)
      poster(link, x)
      make(link, 'span', 'refName', x.chip || x.title)
      link.onclick = () => {
        $('selectionList').hidePopover()
        if (x.ref.capture) return showPicture(x)
        reveal(x.ref)
      }
      const remove = make(chip, 'button', 'plain', '×')
      remove.type = 'button'
      remove.setAttribute('aria-label', '移除引用 ' + x.title)
      remove.onclick = () => forget(x.key)
    }
  }
  return {
    select,
    region,
    images,
    isMultiple: () => multiple,
    refresh,
    references: selected,
    selectionId,
    peerMessage,
    flushed: () => writes,
    released(id) {
      if (id !== selectionId() || !rows().length) return
      mirrorId = undefined
      live = []
      pinned = []
      paint()
      if (host && last) host({ type: 'context', content: [] })
      last = ''
      toast('选区已切换到另一个窗口')
    },
    readByAgent(id) {
      if (id && id === selectionId() && rows().length) {
        seen = id
        status()
      }
    },
    disconnected() {
      streamReady = false
      pairRequested = false
      if (sourceLinked) {
        sourceLinked = false
        delivered = undefined
      }
      if (mirrorId) peerMessage('mirror', {})
      if (pictures.size) {
        pictures.clear()
        live = live.filter((k) => !k.startsWith('capture/'))
        pinned = pinned.filter((k) => !k.startsWith('capture/'))
        paint()
        publish()
      }
      offline = true
      status()
    },
    reconnect() {
      offline = false
      streamReady = true
      browserAvailable = !!read().state.liveGroup && !read().state.references?.some((r) => r.unsaved)
      connectPeer()
      status()
      const { state } = read()
      if (!mirrorId && rows().length && (!state.liveGroup || state.liveGroup === selectionId()))
        sync(state.selection)
    },
  }
}
