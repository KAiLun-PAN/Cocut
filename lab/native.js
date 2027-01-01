// Runs only inside the packaged MCP App. Its parent is the only transport.
export function createNative(references, boundId = null) {
  let mode = '',
    hasStudio = false,
    stamp,
    controlsStamp,
    origin,
    id = 0,
    caps,
    handlers,
    last,
    lastPhoto,
    held,
    stopped = false,
    queue = Promise.resolve()
  const pending = new Map(),
    seen = new Set(),
    files = new Map()
  let file, launched, videoProject
  // The global entrypoint receives {} even when the link names a movie.
  // Only this viewer accepts navigation. Never retarget a bound Studio file.
  const globalViewer = boundId === 'launch'
  const videoId = /^[a-f0-9]{8}-[a-f0-9]{4}-8[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/
  const linkKey = 'openai/deepLink'
  let incoming,
    navigate,
    activeProject,
    lastUrl,
    blocked = globalViewer,
    generation = 0,
    writes = 0
  function target(link) {
    const url = link?.url
    if (url === '/') return null
    if (typeof url !== 'string' || !url.startsWith('/video/') || !videoId.test(url.slice(7)))
      throw Error('视频工程链接无效，请重新打开对应视频')
    return url.slice(7)
  }
  const launch = new Promise((resolve) => {
    launched = resolve
  })
  const slot = 'openai/modelContext'
  // Codex keeps structured chips. Other MCP Apps hosts take plain text and
  // show it in the message box only for a press inside this view.
  // Claude offers the same slot beside the standard capability, and still
  // takes text only on a press, so it is not handled as Codex.
  const openai = () => !!caps?.experimental?.[slot] && !/^claude\b/i.test(hostInfo?.name || '')
  // Doubao keeps references in its message box through a slot of its own,
  // one titled chip per reference, and needs no press.
  const extension = (key) => {
    const value = caps?.experimental?.[key]
    return !!value && typeof value === 'object' && !Array.isArray(value)
  }
  const doubao = () =>
    Object.keys(caps?.experimental || {}).some((key) => key.startsWith('doubao/') && extension(key))
  const chips = () => openai() || (doubao() && extension('doubao/modelContext'))
  const takes = () => !!(caps?.updateModelContext?.text || chips())
  // The server knows a host that starts it before the view has met that host.
  const startedBy = () => document.documentElement?.dataset?.cocutHost
  function frameLabel(ref) {
    const el = ref.elements?.[0]
    if (!el) return ref.region ? '画面区域' : '单帧'
    const name = el.edit || el.name || el.text || el.id
    return typeof name === 'string' && name && !/[\\/]/.test(name)
      ? name.replace(/\s+/g, ' ').slice(0, 28)
      : '画面元素'
  }
  // Another host gets the coordinates only: no file metadata, no local paths.
  function doubaoBlocks(value) {
    return references(value).map(({ text }) => {
      const safe = JSON.stringify(JSON.parse(text), (key, v) =>
        key === 'metadata' ||
        key === 'codeName' ||
        (typeof v === 'string' && /^(?:file:|https?:|[a-z]:[\\/]|[~.]?\/|\.\.\/|\\\\)/i.test(v))
          ? undefined
          : v
      )
      const ref = JSON.parse(safe).cocut
      const label =
        ref.type === 'frame' ? frameLabel(ref) : ref.type === 'asset' ? '素材' : ref.track || '片段'
      const time = ref.type === 'asset' ? ref.sourceTime : ref.time
      const title = [label, time || ref.name].filter(Boolean).join(' · ').slice(0, 64)
      return { type: 'text', text: safe, _meta: { 'doubao/title': title } }
    })
  }
  // Known before the host has introduced itself: the page that frames this view.
  const inClaude = () => {
    const place = window.location
    return [place?.origin, ...Array.from(place?.ancestorOrigins || [])].some((site) => {
      try {
        return /(^|\.)(claude\.ai|claude\.com|claudemcpcontent\.com)$/.test(new URL(site).hostname)
      } catch {
        return false
      }
    })
  }
  let displayMode
  // How the view gets its data: resources where the host lets a view read
  // them (Codex), the server's own tool where it may only call tools.
  const base = 'cocut-lab://editor/'
  let lane = 'resource'
  // Matches the page address in panel.js.
  const build = '097'
  let hostInfo
  // One line that tells a screenshot which page ran, where, and with what.
  const diagnose = () =>
    [
      '面板 ' + build,
      lane === 'tool' ? '工具通道' : '资源通道',
      [hostInfo?.name, hostInfo?.version].filter(Boolean).join(' ') || '未知宿主',
      Object.keys(caps || {}).join(',') || '无能力声明',
      (displayMode || '?') + ' ' + window.innerWidth + '×' + window.innerHeight,
    ].join(' · ')
  // What this host offered and how the last hand-over went, kept on this
  // machine so a missing reference can be explained. No project content.
  function report(event, data) {
    // Hosts that take no context have nothing to explain.
    if ((!caps?.updateModelContext && !doubao()) || openai()) return
    // Every call costs the person a wait. Say only what is new.
    const news = JSON.stringify([event, data])
    if (report.last === news) return
    report.last = news
    tool('studio-trace', { ...(videoProject ? { project: videoProject } : {}), event, ...data }).catch(
      () => {}
    )
  }
  // An inline view starts as a short strip. Ask for room, and offer the
  // side pane where the host has one. Entering it needs the user's own tap.
  function room(context) {
    if (openai() || !context) return
    if (context.displayMode) displayMode = context.displayMode
    // A host that does not say starts a view as a short strip in the conversation.
    else if (displayMode === undefined && window.innerHeight < 420) displayMode = room.guessed = 'inline'
    const modes = context.availableDisplayModes
    if (Array.isArray(modes)) room.modes = modes
    const inline = displayMode === 'inline'
    // The page fills its viewport, so an inline frame has no height of its
    // own to grow to. Give it one, and tell the host.
    const limit = context.containerDimensions?.maxHeight ?? room.limit
    if (Number.isFinite(limit)) room.limit = limit
    const height = inline ? Math.min(room.limit ?? 720, 720) : 0
    for (const el of [document.documentElement, document.body])
      if (el?.style) el.style.height = height ? height + 'px' : ''
    if (inline)
      post({ method: 'ui/notifications/size-changed', params: { width: window.innerWidth, height } })
    let button = room.button
    // Doubao moves a card to its side pane on request and does not always
    // list that mode, so the way out of the card is offered there regardless.
    const wider = room.modes?.includes('fullscreen') || doubao()
    const card = inline || (doubao() && displayMode !== 'fullscreen')
    if (card && wider && !button && document.body?.append) {
      button = room.button = document.createElement('button')
      button.className = 'primary hostExpand'
      button.textContent = '在侧边展开'
      button.title = '在对话旁边打开完整的剪辑台'
      button.onclick = () =>
        rpc('ui/request-display-mode', { mode: 'fullscreen' })
          .then((r) => room({ displayMode: r?.mode }))
          .catch((e) => report('display', { ok: false, message: e.message }))
      // Sit in the top bar beside the menu. A page without one still shows it.
      const more = document.getElementById('more')
      if (more?.before) more.before(button)
      else {
        button.classList?.add('floating')
        document.body.append(button)
      }
    }
    if (button) button.hidden = !card
    expandNew()
  }
  // Doubao mounts a new editor as a card in the conversation. Ask once for
  // the side pane, for a panel that was just opened. Never for a card that
  // is only being redrawn from the conversation's history.
  let requestedAt
  function expandNew() {
    // Doubao does not always say a new card is inline. Anything short of the
    // side pane counts.
    // Moving a view while it is still loading leaves it blank. Wait for it.
    if (!expandNew.ready) return
    if (expandNew.asked || !doubao() || !requestedAt || displayMode === 'fullscreen') return
    const age = Date.now() - requestedAt
    requestedAt = undefined
    // A cold start of the host can take most of a minute before the view runs.
    if (age < 0 || age > 90000) return
    expandNew.asked = true
    rpc('ui/request-display-mode', { mode: 'fullscreen' })
      .then((r) => {
        report('display', { ok: true, asked: 'fullscreen', got: r?.mode })
        if (r?.mode) room({ displayMode: r.mode })
      })
      // The card stays usable when the host declines.
      .catch((e) => report('display', { ok: false, message: e.message }))
  }
  function post(msg) {
    const data = { jsonrpc: '2.0', ...msg }
    const targetOrigin = origin && origin !== 'null' ? origin : '*'
    // Let the host see the press behind a request, where the platform can say so.
    try {
      window.parent.postMessage(data, { targetOrigin, includeUserActivation: true })
    } catch {
      window.parent.postMessage(data, targetOrigin)
    }
  }
  function rpc(method, params, ms = 15000) {
    return new Promise((resolve, reject) => {
      const key = ++id
      const timer = setTimeout(() => {
        pending.delete(key)
        reject(Error('桌面端连接超时，请重新打开 CoCut'))
      }, ms)
      pending.set(key, { resolve, reject, timer })
      post({ method, id: key, params })
    })
  }
  // The composer is a host overlay. Only the end of the track list and
  // transient notices need clearance. Keep the two sides usable for dragging.
  let occlusions,
    tail = 0
  function clearance(left = 0, right = window.innerWidth) {
    const h = window.innerHeight
    let gap = 0
    for (const rect of occlusions || []) {
      const { x = 0, y, width, height } = rect || {}
      if (![x, y, width, height].every(Number.isFinite) || width <= 0 || height <= 0) continue
      if (x >= right || x + width <= left || y >= h || y + height / 2 <= h * 0.5) continue
      gap = Math.max(gap, h - y + 8)
    }
    return gap ? Math.min(h * 0.48, gap) : 0
  }
  function fit(context) {
    const rects = context?.['openai/occludingRects']
    if (!Array.isArray(rects)) return
    occlusions = rects
    const scroll = document.getElementById('scroll')
    const gap = clearance()
    document.documentElement.style.setProperty('--composer-gap', gap + 'px')
    // Shrinking the composer while looking at the last track must not
    // snap the scroller back up. Release the spare tail after scrolling up.
    if (!scroll?.scrollTop || gap > tail) {
      tail = gap
      document.documentElement.style.setProperty('--scroll-tail', tail + 'px')
    }
  }
  window.addEventListener('resize', () => {
    if (occlusions) fit({ 'openai/occludingRects': occlusions })
    // Given more room than an inline view asks for, it has left the conversation.
    if (room.guessed && window.innerHeight > 760) {
      room.guessed = undefined
      room({ displayMode: 'fullscreen' })
    }
  })
  function remember(key) {
    if (!key) return
    seen.add(key)
    if (seen.size > 100) seen.delete(seen.values().next().value)
  }
  function changed(ctx) {
    // Only Codex shows one chip per reference and reports the ones removed.
    if (!openai()) return
    if (ctx === undefined || seen.has(ctx?.updateId)) return
    remember(ctx?.updateId)
    const blocks = ctx?.content ?? []
    if (!Array.isArray(blocks)) return
    const content = blocks.filter((b) => b?.type === 'text')
    const photos = blocks.filter((b) => b?.type === 'image')
    if (content.length + photos.length !== blocks.length || photos.length > 1) return
    const photo = photos[0]
    const photoId = photo?._meta?.['cocut/selectionId']
    if (last === undefined && content.length) {
      try {
        const refs = content.map((c) => JSON.parse(c.text))
        const { selectionId } = refs[0]
        if (!selectionId || (photoId && photoId !== selectionId)) return
        const frame = refs.some((r) => r.cocut?.type === 'frame')
        if (frame ? refs.length !== 1 : photo) return
        if (refs.every((r) => r.cocut?.editor === 'cocut-lab' && r.selectionId === selectionId))
          handlers.onRestore({ selectionId, refs: refs.map((r) => r.cocut) })
      } catch {}
      return
    }
    // The one visible text chip owns the optional assistant-only JPEG. An
    // image left behind by the host must not keep a dismissed frame alive.
    if (last?.frame || last?.asset) {
      if (
        content.length ||
        (photo &&
          (!lastPhoto || photo.data !== lastPhoto.data || (photoId && photoId !== last.selectionId)))
      )
        return
      return handlers.onRemove(last.selectionId, [])
    }
    if (photo || !last?.items?.length || content.length >= last.items.length) return
    const texts = references(last).map((c) => c.text)
    if (!content.every((c) => texts.includes(c.text))) return
    handlers.onRemove(
      last.selectionId,
      content.map((c) => JSON.parse(c.text).cocut.clip)
    )
  }
  window.addEventListener('message', (e) => {
    if (
      e.source !== window.parent ||
      (origin !== undefined && e.origin !== origin) ||
      e.data?.jsonrpc !== '2.0'
    )
      return
    const { method, params, id: key, result, error } = e.data
    // Older Desktop versions report only host-context changes. New ones
    // can send both forms. Do not replay an old URL on a context refresh.
    const contextLink =
      method === 'ui/notifications/host-context-changed' && params && Object.hasOwn(params, linkKey)
    if (
      globalViewer &&
      !stopped &&
      (method === 'openai/notifications/navigate' ||
        (contextLink && (typeof params[linkKey]?.url !== 'string' || params[linkKey].url !== lastUrl)))
    ) {
      incoming = (contextLink ? params[linkKey] : params) || {}
      lastUrl = incoming.url
      navigate?.()
    }
    if (method === 'ui/notifications/host-context-changed') {
      fit(params)
      if (caps && (params?.displayMode || params?.containerDimensions)) {
        room(params)
        if (params.displayMode) report('display', { displayMode })
      }
    }
    if (boundId && method === 'ui/notifications/tool-input') file = params?.arguments?.file
    if (method === 'ui/notifications/tool-result') {
      const at = params?.structuredContent?.requestedAt
      if (Number.isSafeInteger(at)) {
        requestedAt = at
        expandNew()
      }
    }
    if (boundId && method === 'ui/notifications/tool-result') launched(params || {})
    const item = pending.get(key)
    if (!method && item) {
      origin = e.origin
      pending.delete(key)
      clearTimeout(item.timer)
      if (error || result?.isError)
        item.reject(Error(error?.message || result?.content?.[0]?.text || '桌面端拒绝请求'))
      else item.resolve(result)
    } else if (method === 'ui/resource-teardown') {
      stopped = true
      for (const promise of files.values())
        promise.then(
          (url) => URL.revokeObjectURL(url),
          () => {}
        )
      post({ id: key, result: {} })
    } else if (
      caps &&
      method === 'ui/notifications/host-context-changed' &&
      params &&
      Object.hasOwn(params, slot)
    ) {
      const current = last
      queue = queue
        .then(() => {
          if (last === current) changed(params[slot])
        })
        .catch(() => {})
    }
  })
  // A host may refuse a view's call or hold it for the user's answer. Keep
  // its own words: they say what the person can do about it.
  async function send(route, body, ms = 60000) {
    const r = await rpc('tools/call', { name: 'cocut_lab_editor', arguments: { route, body } }, ms)
    const text = r?.content?.find?.((c) => typeof c?.text === 'string')?.text
    if (r?.isError || typeof text !== 'string') throw Error(text || '宿主没有返回结果')
    return JSON.parse(text)
  }
  // Such a host checks each call and carries them one after another, a
  // second or more apiece. So send one at a time: what the person just did
  // goes first, and the reads that are waiting travel together.
  const waiting = { acts: [], reads: [], busy: false }
  function pump() {
    if (waiting.busy) return
    let job = waiting.acts.shift()
    if (!job && waiting.reads.length) {
      const batch = []
      // About half a megabyte for a block of media, far less for the rest.
      for (let room = 12; waiting.reads.length && batch.length < 24;) {
        const cost = /\/media\//.test(waiting.reads[0].path) ? 1 : 0.25
        if (batch.length && cost > room) break
        room -= cost
        batch.push(waiting.reads.shift())
      }
      const ms = Math.max(...batch.map((item) => item.ms))
      job = () =>
        send('read', { paths: batch.map((item) => item.path) }, ms).then(
          (rows) =>
            batch.forEach((item, i) =>
              typeof rows?.[i]?.text === 'string'
                ? item.resolve(JSON.parse(rows[i].text))
                : item.reject(Error(rows?.[i]?.error || '读取失败'))
            ),
          (e) => batch.forEach((item) => item.reject(e))
        )
    }
    if (!job) return
    waiting.busy = true
    job().finally(() => {
      waiting.busy = false
      pump()
    })
  }
  function tool(route, body, ms) {
    // Other hosts carry calls side by side, and a long job must not hold the rest.
    if (lane !== 'tool' || ms > 60000) return send(route, body, ms)
    return new Promise((resolve, reject) => {
      waiting.acts.push(() => send(route, body, ms).then(resolve, reject))
      pump()
    })
  }
  function batched(path, ms = 60000) {
    return new Promise((resolve, reject) => {
      waiting.reads.push({ path, ms, resolve, reject })
      // Let the reads asked for in the same breath leave together.
      Promise.resolve().then(pump)
    })
  }
  async function read(path, ms) {
    const at = generation
    if (videoProject) path = 'video/' + videoProject + '/' + path
    let value
    if (lane === 'tool') value = await batched(path, ms)
    else
      try {
        const r = await rpc('resources/read', { uri: base + path }, 60000)
        value = JSON.parse(r.contents[0].text)
      } catch (e) {
        // A host that keeps resources from its views says so. Ask the tool.
        if (!/unavailable/i.test(e.message)) throw e
        lane = 'tool'
        value = await batched(path)
      }
    if (at !== generation) throw Error('已切换工程')
    return value
  }
  async function call(route, body) {
    if (blocked) throw Error('已暂停编辑，请核对当前工程')
    if (
      (videoProject && body.project !== videoProject) ||
      (globalViewer && body.project && body.project !== activeProject)
    )
      throw Error('当前视频工程已变化')
    writes++
    try {
      return await tool(route, body, route === 'export' ? 900000 : 60000)
    } finally {
      writes--
    }
  }
  async function api(route, body) {
    if (route === 'frame' && mode) return read('studio/frame/' + stamp + '/' + body.frame)
    if (route === 'still' && mode) return read('studio/still/' + stamp + '/' + body.frame)
    if (!body) {
      const value = await read(mode + route)
      if (route === 'state') {
        if (videoProject && value.p?.id !== videoProject) throw Error('当前视频工程已变化')
        activeProject = value.p?.id
        stamp = value.stamp
        controlsStamp = value.p?.controlsStamp
      }
      return value
    }
    if (mode) {
      if (route === 'studio-upload') return call(route, body)
      if (route === 'scene') return call('studio-scene', body)
      if (route === 'export') return call('studio-export', body)
      if (route === 'action' && ['undo', 'redo', 'manual'].includes(body.action)) {
        const { action, ...args } = body
        return call('studio-' + action, args)
      }
      if (route !== 'action' || body.action !== 'focus') throw Error('请在 Studio 中编辑此工程')
      return call('studio-focus', body)
    }
    if (route.startsWith('upload?')) {
      if (!body.size || body.size > 512 * 1024 * 1024) throw Error('请上传 512 MB 以下的素材')
      const params = new URLSearchParams(route.split('?')[1])
      const size = 192 * 1024
      let token
      for (let at = 0; at < body.size; at += size) {
        const reader = new FileReader()
        const data = await new Promise((resolve, reject) => {
          reader.onload = () => resolve(reader.result.split(',')[1])
          reader.onerror = () => reject(reader.error)
          reader.readAsDataURL(body.slice(at, at + size))
        })
        const done = at + size >= body.size
        const r = await call('upload', { token, at, done, data, name: body.name, type: params.get('type') })
        if (done) return r
        token = r.token
      }
    }
    return call(route, body)
  }
  async function loadMedia(path) {
    const bytes = (chunk) => Uint8Array.from(atob(chunk.data), (c) => c.charCodeAt(0))
    const first = await read(path + 0)
    if (first.count === 1 && first.mime.startsWith('image/'))
      return 'data:' + first.mime + ';base64,' + first.data
    const parts = [bytes(first)]
    if (lane === 'tool') {
      // The first block says how many follow. Ask for them all at once.
      const rest = await Promise.all(
        Array.from({ length: first.count - 1 }, (_, i) => read(path + (i + 1)))
      )
      for (const chunk of rest) parts.push(bytes(chunk))
    } else for (let i = 1; i < first.count && !stopped; i++) parts.push(bytes(await read(path + i)))
    if (!stopped) return URL.createObjectURL(new Blob(parts, { type: first.mime }))
  }
  // Bound outstanding thumbnail reads on the stdio transport. Leave space
  // for focus, frame and status RPCs even in projects with a large media bin.
  const mediaWaiters = []
  let loading = 0
  async function loadQueued(name) {
    if (loading >= (lane === 'tool' ? 24 : 5)) await new Promise((resolve) => mediaWaiters.push(resolve))
    else loading++
    try {
      return await loadMedia(name)
    } finally {
      const next = mediaWaiters.shift()
      if (next) next()
      else loading--
    }
  }
  function media(name) {
    const path = mode + 'media/' + (mode ? stamp + '/' : '') + encodeURIComponent(name) + '/'
    name = mode ? stamp.split('-v')[0] + '/' + name : path
    if (!files.has(name))
      files.set(
        name,
        loadQueued(path).catch((e) => {
          files.delete(name)
          throw e
        })
      )
    return files.get(name)
  }
  async function thumbnail(src) {
    if (src.length <= 5000) return src
    try {
      const image = new Image()
      image.src = src
      await image.decode()
      const scale = 80 / Math.max(image.naturalWidth, image.naturalHeight)
      const canvas = document.createElement('canvas')
      canvas.width = Math.max(1, Math.round(image.naturalWidth * scale))
      canvas.height = Math.max(1, Math.round(image.naturalHeight * scale))
      canvas.getContext('2d').drawImage(image, 0, 0, canvas.width, canvas.height)
      const small = canvas.toDataURL('image/jpeg', 0.68)
      if (small.startsWith('data:image/jpeg;base64,') && small.length <= 5000) return small
    } catch {}
  }
  function connectPanel(callbacks) {
    handlers = callbacks
    return {
      embedded: true,
      // Only Codex is known to keep the chip in every case. Elsewhere the
      // prompt hook carries the same reference as a safety net.
      handsOver: () => !!caps && !chips(),
      // These hosts take a reference only on a press inside the view.
      needsPress: () => !!caps && !chips() && takes(),
      send(s, src) {
        if (!s && !last) return
        last = s
        lastPhoto = undefined
        if (!takes()) return handlers.onStatus('unavailable')
        // A reload or an agent's edit re-sends the selection without a press.
        // A standard host refuses that. Leave what it already holds.
        const live = s && (s.frame || s.asset || s.items?.length)
        if (
          !chips() &&
          live &&
          typeof navigator !== 'undefined' &&
          navigator.userActivation?.isActive === false
        ) {
          if (held === s.selectionId) return handlers.onStatus('context')
          // Its press has lapsed, so this pick cannot be attached now. Do not
          // leave an earlier one in the message box as if it were current.
          if (held) {
            held = undefined
            queue = queue.then(() => rpc('ui/update-model-context', { content: [] })).catch(() => {})
          }
          return handlers.onStatus('idle')
        }
        handlers.onStatus('sending')
        queue = queue
          .then(async () => {
            if (last !== s || stopped) return
            let content
            try {
              content = doubao() && chips() ? doubaoBlocks(s) : references(s)
            } catch (e) {
              await rpc('ui/update-model-context', { content: [] })
              throw e
            }
            // One readable line for the person, one tool call for the model.
            if (!chips() && content.length) content = [{ type: 'text', text: handlers.describe(s) }]
            let wire = content
            if (
              openai() &&
              s?.frame &&
              typeof src === 'string' &&
              src.length <= 2 * 1024 * 1024 &&
              /^data:image\/jpeg;base64,\/9j\/[A-Za-z0-9+/]*={0,2}$/.test(src)
            ) {
              const icon = await thumbnail(src)
              if (last !== s || stopped) return
              const block = content[0]
              wire = [
                icon
                  ? {
                      ...block,
                      _meta: { ...block._meta, 'openai/thumbnail': { src: icon, mimeType: 'image/jpeg' } },
                    }
                  : block,
              ]
              if (caps.updateModelContext?.image || caps.experimental?.[slot]) {
                lastPhoto = {
                  type: 'image',
                  mimeType: 'image/jpeg',
                  data: src.slice(src.indexOf(',') + 1),
                  annotations: { audience: ['assistant'] },
                  _meta: { 'cocut/selectionId': s.selectionId },
                }
                wire.push(lastPhoto)
              }
            }
            let r
            try {
              r = await rpc('ui/update-model-context', { content: wire })
            } catch (e) {
              if (wire === content || last !== s || stopped) throw e
              // Some hosts advertise image support but reject a JPEG or
              // presentation metadata. Preserve the same exact coordinates.
              lastPhoto = undefined
              r = await rpc('ui/update-model-context', { content })
            }
            remember(r?._meta?.[slot]?.updateId)
            held = content.length ? s?.selectionId : undefined
            report('context', { ok: true, empty: !content.length })
            if (last === s)
              handlers.onStatus(
                openai() || (chips() && content.length) ? 'accepted' : content.length ? 'context' : 'idle'
              )
          })
          .catch((e) => {
            report('context', { ok: false, message: e.message })
            if (last !== s) return
            // The host said no: not a press, no message box, or not in front.
            if (!chips() && /^refused/i.test(e.message)) handlers.onStatus('refused')
            else handlers.onStatus('error', e.message)
          })
      },
    }
  }
  async function start(load, onStatus) {
    const appInfo = { name: 'cocut-lab', title: 'CoCut', version: '0.9.9' }
    const init = await rpc('ui/initialize', {
      protocolVersion: '2026-01-26',
      appInfo,
      // Claude keeps a view in the conversation and opens its side pane from
      // there, so the editor must also work inline. Codex opens it full size.
      appCapabilities:
        inClaude() || startedBy() === 'doubao'
          ? { availableDisplayModes: ['inline', 'fullscreen'], preferredDisplayMode: 'fullscreen' }
          : { availableDisplayModes: ['fullscreen'] },
    })
    caps = init.hostCapabilities || {}
    hostInfo = init.hostInfo
    lastUrl = init.hostContext?.[linkKey]?.url ?? '/'
    post({ method: 'ui/notifications/initialized', params: {} })
    document.getElementById('scroll')?.addEventListener?.(
      'scroll',
      (e) => {
        if (!e.target.scrollTop && tail > clearance()) fit({ 'openai/occludingRects': occlusions })
      },
      { passive: true }
    )
    fit(init.hostContext)
    // MCP Apps hosts give a view its server's tools, not its resources.
    if (caps.updateModelContext && !openai()) lane = 'tool'
    room(init.hostContext)
    let restore
    if (boundId) {
      const result = await Promise.race([
        launch,
        new Promise((_, reject) => setTimeout(() => reject(Error('未收到工程信息，请重开工程')), 12000)),
      ])
      const meta = result._meta || {}
      if (boundId === 'launch') {
        const info = result.structuredContent
        if (result.isError) throw Error('视频工程打开失败')
        // A default reply identifies the installed timeline, not the deep
        // link target. An explicit movie reply must agree with the URL.
        const link = init.hostContext?.[linkKey]
        const requested = link === undefined ? null : target(link)
        const fallback = meta['cocut/default'] === true || info?.defaultProject === true
        const explicit = meta['cocut/video'] ?? info?.project
        if (
          (fallback && (meta['cocut/video'] !== undefined || info?.defaultProject === false)) ||
          (!fallback &&
            (typeof explicit !== 'string' ||
              !videoId.test(explicit) ||
              (info?.project !== undefined && info.project !== explicit) ||
              (requested && requested !== explicit)))
        )
          throw Error('视频工程入口无效或与链接不一致')
        videoProject = fallback ? requested : explicit
        if (!videoProject) boundId = null
      } else if (meta['cocut/file']) {
        if (!file?.resourceUri || !/\.cocut$/i.test(file.name)) throw Error('工程入口无效')
        const uri = file.resourceUri
        const res = await rpc('resources/read', {
          uri,
          _meta: { 'openai/resource': { representation: 'text' } },
        })
        const item = res.contents.find((c) => c.uri === uri)
        if (!item || item.text?.length > 512 || item.blob?.length > 700) throw Error('无效的工程文件')
        const doc = JSON.parse(item.text ?? atob(item.blob))
        if (doc?.cocut !== 1 || doc.project !== boundId) throw Error('请先在 Studio 中打开对应工程')
        restore = doc.selectionId
      } else if (new URL(meta['cocut/frame']).searchParams.get('project') !== boundId) {
        throw Error('当前工程已切换')
      } else restore = new URL(meta['cocut/frame']).searchParams.get('selectionId')
    }
    // A host may hold a view's first call until the person allows it.
    const waiting =
      lane === 'tool' &&
      setTimeout(() => {
        const title = document.getElementById('project')
        if (title) title.textContent = '等待对话允许面板读取工程'
      }, 1500)
    try {
      hasStudio = !!videoProject || (await read('binding', lane === 'tool' ? 300000 : undefined))
    } finally {
      clearTimeout(waiting)
    }
    report('ready', {
      host: init.hostInfo,
      capabilities: Object.keys(caps),
      extensions: Object.keys(caps.experimental || {}),
      context: Object.keys(caps.updateModelContext || {}),
      displayMode,
      modes: init.hostContext?.availableDisplayModes,
      container: init.hostContext?.containerDimensions,
      viewport: [window.innerWidth, window.innerHeight],
    })
    if (hasStudio) mode = 'studio/'
    await load()
    expandNew.ready = true
    expandNew()
    blocked = false
    changed(init.hostContext?.[slot])
    if (restore && !init.hostContext?.[slot]?.content?.length) {
      const s = await read('studio/selection')
      if (s.selectionId === restore && (s.frame || s.asset || s.items?.length))
        await handlers.onRestore({
          selectionId: restore,
          refs: references(s).map((c) => JSON.parse(c.text).cocut),
        })
    }
    const live = document.getElementById('live')
    const online = appInfo.title + ' ' + appInfo.version + ' · 本机在线'
    live.textContent = online
    if (globalViewer) {
      // Desktop can reuse a global app for a subsequent link. Block input
      // during the handoff and use the editor's own unsaved-edit veto. Never
      // force a reload: a refused handoff must leave the original draft intact.
      let switching = false,
        warning
      navigate = async () => {
        if (switching || stopped) return
        switching = true
        while (incoming && !stopped) {
          const link = incoming
          incoming = undefined
          const previous = [videoProject, boundId, hasStudio, mode, stamp, controlsStamp, activeProject]
          try {
            const next = target(link)
            if (next === videoProject && !warning) continue
            if (
              writes ||
              window.dispatchEvent?.(new Event('beforeunload', { cancelable: true })) === false ||
              document.getElementById('dialog')?.open ||
              document.activeElement?.matches?.('input, textarea, [contenteditable=true], .stageText')
            )
              throw Error('请先完成当前输入或等待保存结束，再打开目标工程。')
            blocked = true
            if (document.body) document.body.inert = true
            generation++
            videoProject = next
            boundId = next ? 'launch' : null
            hasStudio = !!next || (await read('binding'))
            mode = hasStudio ? 'studio/' : ''
            stamp = undefined
            await load()
            if (!stamp) throw Error('请先完成当前编辑。')
            warning?.remove()
            warning = undefined
            blocked = false
            live.textContent = online
          } catch (e) {
            generation++
            ;[videoProject, boundId, hasStudio, mode, stamp, controlsStamp, activeProject] = previous
            blocked = true
            live.textContent = '切换失败，已暂停编辑'
            warning?.remove()
            if (document.body && !stopped) {
              const notice = document.createElement('dialog')
              warning = notice
              const message = document.createElement('p')
              message.textContent = '未切换工程。' + e.message
              const resume = document.createElement('button')
              resume.className = 'primary'
              resume.textContent = '返回原工程继续编辑'
              resume.onclick = () => {
                if (warning !== notice || switching || stopped) return
                notice.remove()
                warning = undefined
                blocked = false
                live.textContent = online
              }
              notice.oncancel = (event) => event.preventDefault()
              notice.append(message, resume)
              document.body.append(notice)
              notice.showModal()
            }
          } finally {
            if (document.body) document.body.inert = false
          }
        }
        switching = false
      }
      if (incoming) await navigate()
    }
    async function poll() {
      if (stopped) return
      const at = generation
      try {
        if (blocked) return
        if (!document.hidden && mode) {
          const info = await read('studio/status')
          if (mode) {
            if (info.stamp !== stamp || info.controlsStamp !== controlsStamp) {
              onStatus?.({ status: 'loading', at: info.at })
              await load()
            }
            onStatus?.(info)
          }
        } else if (!document.hidden && (await read('changed/' + stamp))) await load()
        live.textContent = online
      } catch {
        if (at !== generation || blocked) return
        live.textContent = '重连中'
        if (mode) onStatus?.({ status: 'retry' })
      } finally {
        if (!stopped) setTimeout(poll, pace())
      }
    }
    // Each call a host checks costs more than a resource read. Ask less often.
    const pace = () => (document.hidden ? 2000 : lane === 'tool' ? 4000 : mode ? 200 : 650)
    setTimeout(poll, pace())
  }
  async function switchProject(load) {
    if (blocked || videoProject) throw Error('请从对应工程入口打开')
    const prev = mode,
      old = stamp
    mode = mode ? '' : 'studio/'
    try {
      await load()
    } catch (e) {
      mode = prev
      stamp = old
      throw e
    }
  }
  // What the person can do when the host kept the view from its server.
  const advise = (message) =>
    lane === 'tool' &&
    /did(n't| not) run|not available|can't run|refus|permission|denied/i.test(message || '')
      ? '对话没有允许面板调用 CoCut。请在对话弹出的权限询问里选择允许，再让 Agent 重新打开一次。计划模式下面板不能读取数据。'
      : ''
  return {
    api,
    clearance,
    media,
    connectPanel,
    start,
    diagnose,
    advise,
    switchProject,
    get hasStudio() {
      return hasStudio && !boundId
    },
  }
}
