import { attachment, maxRefs, referenceKey, references, searchRefs } from './references.js'
const $ = (id) => document.getElementById(id)
function make(parent, tag, cls, text) {
  const node = document.createElement(tag)
  node.className = cls
  if (text) node.textContent = text
  parent.append(node)
  return node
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

export function composer({ read, bin, api, toast, reveal, onReferences }) {
  const bar = $('composer'),
    box = $('composeBox'),
    input = $('ask'),
    send = $('give'),
    results = $('matches'),
    toggle = $('chatToggle')
  let writes = Promise.resolve(),
    project,
    version,
    pendingPin,
    handoff,
    capabilities,
    connection,
    opening = 0,
    canPin = false,
    index = [],
    live = [],
    restoredContext,
    pinned = [],
    options = [],
    pos = 0,
    start = -1,
    sending = false,
    last = ''
  const host = embedded((event) => {
    if (event?.type === 'restore' && !last) {
      restoredContext = event.refs
      restore()
    }
    if (event?.type === 'handoff') {
      handoff = event
      receiveDraft()
    }
    if (event?.type === 'capabilities') {
      canPin = event.pin
      capabilities = { context: event.context, draft: canPin, fullscreen: event.fullscreen }
      reportConnection()
      paint()
    }
    if (event?.type === 'accepted' && connection) {
      const { kind, count } = event
      const id = project
      connection = connection.then(async (connectionId) => {
        if (connectionId) await api('desktop-accepted', { connectionId, kind, count }, id).catch(() => {})
        return connectionId
      })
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
      if (pendingPin === JSON.stringify(rows().map(attachment))) {
        live = []
        pinned = []
        last = '[]'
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
        JSON.stringify(rows().map((x) => attachment(x).text)) !== JSON.stringify(event.previous)
      )
        return
      const keep = new Set(event.keys)
      live = live.filter((key) => keep.has(key))
      pinned = pinned.filter((key) => keep.has(key))
      paint()
      last = JSON.stringify(rows().map(attachment))
      sync()
    }
  })
  document.body.classList.toggle('embedded', !!host)
  function show(open, focus = false) {
    bar.hidden = !open
    document.body.classList.toggle('composing', open)
    toggle.setAttribute('aria-expanded', String(open))
    if (!open) closeMenu()
    if (focus && open) input.focus()
  }
  function rows() {
    return [...new Set([...pinned, ...live])].map((k) => index.find((x) => x.key === k)).filter(Boolean)
  }
  const selected = () => rows().map((x) => x.ref)
  // Only restore attachments the host says still exist in this conversation.
  // A local editor's selected clip isn't evidence of an attachment.
  function restore() {
    if (!restoredContext || !project || !index.length || read().state.status === 'working') return
    const refs = restoredContext
    restoredContext = undefined
    if (last || read().dirty || pendingPin) return
    live = refs.flatMap((ref) => {
      const row = index.find((x) => x.key === referenceKey(ref))
      return row &&
        Object.keys(row.ref).length === Object.keys(ref).length &&
        Object.entries(row.ref).every(([k, v]) => ref[k] === v)
        ? [row.key]
        : []
    })
    if (live.length === refs.length) last = JSON.stringify(rows().map(attachment))
    else toast('部分引用已变化，请重新选择')
    paint()
    sync()
  }
  function sync(selection) {
    const { state } = read()
    if (state.id && state.status !== 'working') {
      const { id, version, revision } = state
      const input = { selection, refs: selected(), version, revision }
      if (Array.isArray(state.referencePins) && pinned.length) input.pinCount = pinned.length
      writes = writes
        .then(() => api('references', input, id))
        .catch((e) => {
          if (project === id) toast(e.message)
        })
    }
    if (!host) return
    const content = rows().map(attachment)
    const key = JSON.stringify(content)
    if (last === key) return
    last = key
    host({ type: 'context', content })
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
        const content = rows().map(attachment)
        pendingPin = JSON.stringify(content)
        paint()
        host({ type: 'pin', content, note: data.note })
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
  function connected(flags) {
    if (host || !opening || Date.now() - opening > 120000) return
    opening = 0
    toast(
      flags.context
        ? '已连接，点选片段可带入对话'
        : flags.draft
          ? '已连接，可在可剪中加入草稿'
          : '已打开剪辑台，可在对话中读取选区'
    )
  }
  function refresh() {
    const data = read()
    const stamp = data.state.version + '/' + data.state.revision
    if (project !== data.state.id) {
      if (project && host && last) host({ type: 'context', content: [] })
      project = data.state.id
      // The editor selection can outlive its chip. Never recreate a removed
      // attachment on reload or feed a different tab's draft to the MCP host.
      const restored = host
        ? []
        : (data.state.references || []).filter((ref) => !ref.unsaved).map(referenceKey)
      const explicit = new Set(data.state.referencePins || [])
      pinned = restored.filter((k) => explicit.has(k))
      live = restored.filter((k) => !explicit.has(k))
      pendingPin = null
      input.value = ''
      last = ''
      closeMenu()
    } else if (version !== stamp && (live.length || pinned.length)) {
      live = []
      pinned = []
      sync()
      toast('剪辑版本已更新，请重新选择引用')
    }
    version = stamp
    index = references(data)
    const valid = (key) => index.some((x) => x.key === key)
    pinned = pinned.filter(valid)
    live = live.filter(valid)
    restore()
    paint()
    reportConnection()
    receiveDraft()
    if (!results.hidden) search()
  }
  function select(ref, event) {
    // Updating a placed item in situ is not another click on it.
    if (event?.keepReferences) {
      refresh()
      sync(ref)
      return
    }
    if (ref === undefined) {
      const was = JSON.stringify(selected())
      refresh()
      if (was !== JSON.stringify(selected())) sync()
      return
    }
    const next = referenceKey(ref)
    // Shift / Cmd / Ctrl extends a temporary selection. Only explicit @ picks
    // survive a plain click elsewhere or Escape.
    const extend = next && (event?.metaKey || event?.ctrlKey || event?.shiftKey)
    if (!extend) live = []
    if (next && !pinned.includes(next)) {
      if (live.includes(next)) live = live.filter((key) => key !== next)
      else if (pinned.length + live.length >= maxRefs) toast('一次最多引用 ' + maxRefs + ' 项')
      else live.push(next)
    }
    refresh()
    sync(ref)
  }
  function canSend() {
    const { state } = read()
    send.disabled =
      sending ||
      !project ||
      state.status === 'working' ||
      !(state.desktop || input.value.trim() || rows().length)
    send.querySelector('span').textContent = state.desktop ? 'Codex 全屏' : 'Codex 新草稿'
    send.title = state.desktop
      ? '在 Codex 全屏打开可剪，选区和文字仅加入草稿'
      : '打开新的 Codex 草稿，由你确认发送'
    send.setAttribute('aria-label', send.title)
  }
  function poster(parent, x) {
    if (x.ref.cue != null) {
      make(parent, 'span', 'refIcon', 'T')
      return
    }
    const item = bin.getItem(x.ref.asset, x.ref.mediaRevision)
    if (item?.revision) {
      const img = make(parent, 'img', '')
      img.alt = ''
      img.src = bin.poster(item)
    }
  }
  function forget(key) {
    pinned = pinned.filter((k) => k !== key)
    live = live.filter((k) => k !== key)
    paint()
    sync()
  }
  function paint() {
    const list = rows()
    onReferences?.(list.map((row) => row.key))
    if (host) {
      toggle.hidden = !canPin
      toggle.disabled = !!pendingPin || !list.length || read().state.status === 'working'
      toggle.title = '将选中内容固定到当前对话草稿'
      toggle.querySelector('span').textContent = '加入草稿'
      toggle.setAttribute('aria-label', '加入当前对话草稿')
      return
    }
    const tray = $('mentions')
    tray.replaceChildren()
    for (const x of list) {
      const chip = make(tray, 'div', 'refChip')
      chip.title = x.title + ' · ' + x.detail
      const link = make(chip, 'button', 'plain refLink')
      link.type = 'button'
      link.setAttribute('aria-label', (x.ref.track ? '定位到 ' : '预览 ') + x.title)
      poster(link, x)
      make(link, 'span', 'refName', x.chip || x.title)
      link.onclick = () => reveal(x.ref)
      const remove = make(chip, 'button', 'plain', '×')
      remove.type = 'button'
      remove.setAttribute('aria-label', '移除引用 ' + x.title)
      remove.onclick = () => {
        forget(x.key)
        input.focus()
      }
    }
    tray.scrollTop = tray.scrollHeight
    input.placeholder = list.length ? '想怎么改？' : '描述想怎么剪，输入 @ 引用素材'
    canSend()
  }
  function closeMenu() {
    start = -1
    options = []
    results.hidden = true
    $('at').setAttribute('aria-expanded', 'false')
    input.removeAttribute('aria-activedescendant')
  }
  function move(delta) {
    if (!options.length) return
    pos = (pos + options.length + delta) % options.length
    for (const [i, el] of [...results.children].entries())
      el.setAttribute('aria-selected', String(i === pos))
    input.setAttribute('aria-activedescendant', 'ref-' + pos)
    results.children[pos].scrollIntoView({ block: 'nearest' })
  }
  function choose(x) {
    if (!pinned.includes(x.key)) {
      if (rows().length >= maxRefs && !live.includes(x.key)) return toast('一次最多引用 ' + maxRefs + ' 项')
      pinned.push(x.key)
    }
    live = live.filter((k) => k !== x.key)
    if (start >= 0) input.setRangeText('', start, input.selectionStart, 'end')
    closeMenu()
    paint()
    sync()
    input.focus()
  }
  function search(button = false) {
    const before = input.value.slice(0, input.selectionStart)
    const hit = before.match(/[@＠]([^@\n＠]{0,64})$/u)
    if (!button && !hit) return closeMenu()
    start = hit ? hit.index : -1
    const matches = searchRefs(index, hit?.[1] || '', live.at(-1))
    options = matches.filter((x) => !pinned.includes(x.key))
    pos = 0
    results.replaceChildren()
    results.hidden = false
    $('at').setAttribute('aria-expanded', 'true')
    if (!options.length) make(results, 'div', 'emptyMatch', '没有匹配的素材或片段')
    for (const [i, x] of options.entries()) {
      const option = make(results, 'button', 'plain refResult')
      option.type = 'button'
      option.id = 'ref-' + i
      option.tabIndex = -1
      option.setAttribute('role', 'option')
      poster(option, x)
      const text = make(option, 'span', 'refText')
      make(text, 'b', '', x.title)
      make(text, 'small', '', x.detail)
      option.onpointerdown = (e) => e.preventDefault()
      option.onclick = () => choose(x)
    }
    move(0)
  }
  function toggleChat() {
    if (host) {
      const content = rows().map(attachment)
      if (content.length && canPin && !toggle.disabled) {
        pendingPin = JSON.stringify(content)
        paint()
        host({ type: 'pin', content })
      }
      return
    }
    if (bar.hidden) {
      refresh()
      show(true, true)
    } else show(false)
  }
  toggle.onclick = toggleChat
  $('shutChat').onclick = () => show(false)
  $('at').onclick = () => {
    input.focus()
    if (results.hidden) search(true)
    else closeMenu()
  }
  input.oninput = (e) => {
    canSend()
    if (!e.isComposing) search()
  }
  input.oncompositionend = () => search()
  input.onclick = () => {
    if (!results.hidden) search()
  }
  input.onkeydown = (e) => {
    e.stopPropagation()
    if (e.isComposing || e.keyCode === 229) return
    if ((e.ctrlKey || e.metaKey) && e.code === 'KeyJ') {
      e.preventDefault()
      toggleChat()
      return
    }
    if (!results.hidden) {
      if (['ArrowDown', 'ArrowUp', 'Enter', 'Tab', 'Escape'].includes(e.key)) {
        e.preventDefault()
        if (e.key === 'Escape') closeMenu()
        else if (e.key.startsWith('Arrow')) move(e.key === 'ArrowDown' ? 1 : -1)
        else if (options[pos]) choose(options[pos])
        return
      }
    }
    if (e.key === 'Escape') {
      input.blur()
      show(false)
    }
    if (e.key === 'Backspace' && !input.value && rows().length) forget(rows().at(-1).key)
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault()
      if (!send.disabled) box.requestSubmit()
    }
  }
  document.addEventListener('pointerdown', (e) => {
    if (!box.contains(e.target)) closeMenu()
  })
  document.addEventListener('focusin', (e) => {
    if (!box.contains(e.target)) closeMenu()
  })
  document.addEventListener('keydown', (e) => {
    if (e.isComposing || e.repeat || document.querySelector('dialog[open]')) return
    if ((e.ctrlKey || e.metaKey) && e.code === 'KeyJ') {
      e.preventDefault()
      toggleChat()
      return
    }
    if (host || e.target.closest('textarea,select,input,dialog,[contenteditable]')) return
    if (e.key === '@' || e.key === '＠') {
      e.preventDefault()
      show(true, true)
      search(true)
    }
  })
  box.onsubmit = async (e) => {
    e.preventDefault()
    if (sending || send.disabled || host) return
    const current = project,
      note = input.value.trim(),
      refs = selected()
    closeMenu()
    sending = true
    canSend()
    try {
      const { state, dirty } = read()
      const desktop = state.desktop
      if (desktop && dirty) throw Error('请先应用时间线的修改，再在 Codex 中打开')
      const result = await api(
        desktop ? 'desktop-open' : 'codex-draft',
        { refs, version: state.version, revision: state.revision, ...(desktop ? { note } : {}) },
        current
      )
      if (
        project !== current ||
        (desktop && read().dirty) ||
        note !== input.value.trim() ||
        JSON.stringify(refs) !== JSON.stringify(selected())
      )
        throw Error('选区或草稿已变更，请重新确认')
      if (desktop) {
        if (!result.url?.startsWith('codex://plugins/cocut@cocut-local/app/swarm_studio?path='))
          throw Error('打开链接无效')
        toast('未跳转时，可从 Codex 插件打开「可剪」。草稿仍保留在这里。')
        opening = Date.now()
        location.href = result.url
        return
      }
      const query = new URLSearchParams({
        path: result.directory,
        prompt: [note, result.prompt].filter(Boolean).join('\n\n'),
      })
      toast('如果 Codex 没有打开，可在当前对话说「读取可剪的引用」。')
      location.href = 'codex://new?' + query.toString().replaceAll('+', '%20')
    } catch (err) {
      toast(err.message)
    } finally {
      sending = false
      canSend()
    }
  }
  if (!host) show(true)
  return { select, refresh, connected, references: selected }
}
