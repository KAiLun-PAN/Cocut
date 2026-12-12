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
  let channel
  window.addEventListener('message', function connect(event) {
    if (event.source !== window.parent || event.data !== 'cocut:connect' || !event.ports[0]) return
    window.removeEventListener('message', connect)
    channel = event.ports[0]
    channel.onmessage = ({ data }) => onMessage(data)
    channel.postMessage({ type: 'ready' })
  })
  return (message) => channel?.postMessage(message)
}

export function composer({ read, bin, api, toast, reveal }) {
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
    canPin = false,
    index = [],
    active = null,
    pinned = [],
    options = [],
    pos = 0,
    start = -1,
    sending = false,
    last = ''
  const host = embedded((event) => {
    if (event?.type === 'capabilities') {
      canPin = event.pin
      paint()
    }
    if (event?.type === 'error') {
      pendingPin = null
      paint()
      toast(event.message)
    }
    if (event?.type === 'pinned') {
      // Keep any later selection if the user clicked again during the host round trip.
      if (pendingPin === JSON.stringify(rows().map(attachment))) {
        active = null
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
      const keep = new Set(event.keys)
      if (!keep.has(active)) active = null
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
    return [...new Set([...pinned, active])].map((k) => index.find((x) => x.key === k)).filter(Boolean)
  }
  const selected = () => rows().map((x) => x.ref)
  function sync(selection) {
    const { state } = read()
    if (state.id && state.status !== 'working') {
      const input = { selection, refs: selected(), version: state.version, revision: state.revision }
      writes = writes
        .then(() => api('references', input, state.id))
        .catch((e) => {
          if (project === state.id) toast(e.message)
        })
    }
    if (!host) return
    const content = rows().map(attachment)
    const key = JSON.stringify(content)
    if (last === key) return
    last = key
    host({ type: 'context', content })
  }
  function refresh() {
    const data = read()
    const stamp = data.state.version + '/' + data.state.revision
    if (project !== data.state.id) {
      if (project && host && last) host({ type: 'context', content: [] })
      project = data.state.id
      // The editor selection can outlive its chip. Never recreate a removed
      // attachment on reload or feed a different tab's draft to the MCP host.
      const chosen = referenceKey(data.state.selection)
      const restored = host
        ? []
        : (data.state.references || []).filter((ref) => !ref.unsaved).map(referenceKey)
      active = restored.includes(chosen) ? chosen : null
      pinned = restored.filter((k) => k !== active)
      input.value = ''
      last = ''
      closeMenu()
    } else if (version !== stamp && (active || pinned.length)) {
      active = null
      pinned = []
      sync()
      toast('剪辑版本已更新，请重新选择引用')
    }
    version = stamp
    index = references(data)
    const valid = (key) => index.some((x) => x.key === key)
    pinned = pinned.filter(valid)
    if (!valid(active)) active = null
    paint()
    if (!results.hidden) search()
  }
  function select(ref, event) {
    if (ref === undefined) {
      const was = JSON.stringify(selected())
      refresh()
      if (was !== JSON.stringify(selected())) sync()
      return
    }
    if (
      (event?.metaKey || event?.ctrlKey || event?.shiftKey) &&
      active &&
      !pinned.includes(active) &&
      pinned.length < maxRefs - 1
    )
      pinned.push(active)
    const next = referenceKey(ref)
    if (next && !pinned.includes(next) && pinned.length === maxRefs) {
      active = null
      toast('已固定 ' + maxRefs + ' 项，移除后可加新选区')
    } else active = next
    refresh()
    sync(ref)
  }
  function canSend() {
    send.disabled =
      sending || !project || read().state.status === 'working' || !(input.value.trim() || rows().length)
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
    if (active === key) active = null
    paint()
    sync()
  }
  function paint() {
    const list = rows()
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
      if (rows().length >= maxRefs && active !== x.key) return toast('一次最多引用 ' + maxRefs + ' 项')
      pinned.push(x.key)
    }
    if (active === x.key || pinned.length >= maxRefs) active = null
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
    const matches = searchRefs(index, hit?.[1] || '', active)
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
      const result = await api(
        'codex-draft',
        { refs, version: read().state.version, revision: read().state.revision },
        current
      )
      if (
        project !== current ||
        note !== input.value.trim() ||
        JSON.stringify(refs) !== JSON.stringify(selected())
      )
        throw Error('选区或草稿已变更，请重新确认')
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
  return { select, refresh, references: selected }
}
