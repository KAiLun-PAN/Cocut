// Runs only inside the packaged MCP App. Its parent is the only transport.
export function createNative(references, boundId = null) {
  let mode = '',
    hasStudio = false,
    stamp,
    origin,
    id = 0,
    caps,
    handlers,
    last,
    lastPhoto,
    stopped = false,
    queue = Promise.resolve()
  const pending = new Map(),
    seen = new Set(),
    files = new Map()
  let file, launched, videoProject
  const launch = new Promise((resolve) => {
    launched = resolve
  })
  const slot = 'openai/modelContext'
  function post(msg) {
    window.parent.postMessage({ jsonrpc: '2.0', ...msg }, origin && origin !== 'null' ? origin : '*')
  }
  function rpc(method, params, ms = 15000) {
    return new Promise((resolve, reject) => {
      const key = ++id
      const timer = setTimeout(() => {
        pending.delete(key)
        reject(Error('桌面端连接超时，请重新打开 CoCut Lab'))
      }, ms)
      pending.set(key, { resolve, reject, timer })
      post({ method, id: key, params })
    })
  }
  function fit(context) {
    const rects = context?.['openai/occludingRects']
    if (!Array.isArray(rects)) return
    const h = window.innerHeight
    const gap = Math.max(
      0,
      ...rects
        .filter(
          (r) => r?.width > 0 && r?.height > 0 && Number.isFinite(r.y) && r.y + r.height / 2 > h * 0.5
        )
        .map((r) => h - r.y + 6)
    )
    document.documentElement.style.setProperty('--composer-gap', Math.min(h * 0.48, gap) + 'px')
  }
  function remember(key) {
    if (!key) return
    seen.add(key)
    if (seen.size > 100) seen.delete(seen.values().next().value)
  }
  function changed(ctx) {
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
    if (last?.frame) {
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
    if (method === 'ui/notifications/host-context-changed') fit(params)
    if (boundId && method === 'ui/notifications/tool-input') file = params?.arguments?.file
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
  async function read(path) {
    if (videoProject) path = 'video/' + videoProject + '/' + path
    const r = await rpc('resources/read', { uri: 'cocut-lab://editor/' + path }, 60000)
    return JSON.parse(r.contents[0].text)
  }
  async function call(route, body) {
    if (videoProject && body.project !== videoProject) throw Error('当前视频工程已变化')
    const r = await rpc(
      'tools/call',
      { name: 'cocut_lab_editor', arguments: { route, body } },
      route === 'export' ? 900000 : 60000
    )
    return JSON.parse(r.content[0].text)
  }
  async function api(route, body) {
    if (route === 'frame' && mode) return read('studio/frame/' + stamp + '/' + body.frame)
    if (route === 'still' && mode) return read('studio/still/' + stamp + '/' + body.frame)
    if (!body) {
      const value = await read(mode + route)
      if (route === 'state') {
        stamp = value.stamp
      }
      return value
    }
    if (mode) {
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
    const parts = []
    for (let i = 0; !stopped; i++) {
      const chunk = await read(path + i)
      if (chunk.count === 1 && chunk.mime.startsWith('image/'))
        return 'data:' + chunk.mime + ';base64,' + chunk.data
      parts.push(Uint8Array.from(atob(chunk.data), (c) => c.charCodeAt(0)))
      if (i + 1 === chunk.count) return URL.createObjectURL(new Blob(parts, { type: chunk.mime }))
    }
  }
  // Bound outstanding thumbnail reads on the stdio transport. Leave space
  // for focus, frame and status RPCs even in projects with a large media bin.
  const mediaWaiters = []
  let loading = 0
  async function loadQueued(name) {
    if (loading >= 5) await new Promise((resolve) => mediaWaiters.push(resolve))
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
      send(s, src) {
        if (!s && !last) return
        last = s
        lastPhoto = undefined
        if (!(caps?.updateModelContext?.text || caps?.experimental?.[slot]))
          return handlers.onStatus('unavailable')
        handlers.onStatus('sending')
        queue = queue
          .then(async () => {
            if (last !== s || stopped) return
            let content
            try {
              content = references(s)
            } catch (e) {
              await rpc('ui/update-model-context', { content: [] })
              throw e
            }
            let wire = content
            if (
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
            if (last === s) handlers.onStatus(caps.experimental?.[slot] ? 'accepted' : 'context')
          })
          .catch((e) => {
            if (last === s) handlers.onStatus('error', e.message)
          })
      },
    }
  }
  async function start(load, onStatus) {
    const init = await rpc('ui/initialize', {
      protocolVersion: '2026-01-26',
      appInfo: { name: 'cocut-lab', version: '0.9.3' },
      appCapabilities: { availableDisplayModes: ['fullscreen'] },
    })
    caps = init.hostCapabilities || {}
    post({ method: 'ui/notifications/initialized', params: {} })
    fit(init.hostContext)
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
        // Some hosts forward structuredContent but omit private tool metadata.
        if (meta['cocut/default'] || info?.defaultProject === true) boundId = null
        else {
          videoProject = meta['cocut/video'] || info?.project
          if (!/^[a-f0-9-]{36}$/.test(videoProject) || (info?.project && info.project !== videoProject))
            throw Error('视频工程入口无效')
        }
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
    hasStudio = !!videoProject || (await read('binding'))
    if (hasStudio) mode = 'studio/'
    await load()
    changed(init.hostContext?.[slot])
    if (restore && !init.hostContext?.[slot]?.content?.length) {
      const s = await read('studio/selection')
      if (s.selectionId === restore && (s.frame || s.items?.length))
        await handlers.onRestore({
          selectionId: restore,
          refs: references(s).map((c) => JSON.parse(c.text).cocut),
        })
    }
    const live = document.getElementById('live')
    live.textContent = 'Lab 0.9.3 · 本机在线'
    async function poll() {
      if (stopped) return
      try {
        if (!document.hidden && mode) {
          const info = await read('studio/status')
          if (mode) {
            if (info.stamp !== stamp) {
              onStatus?.({ status: 'loading', at: info.at })
              await load()
            }
            onStatus?.(info)
          }
        } else if (!document.hidden && (await read('changed/' + stamp))) await load()
        live.textContent = 'Lab 0.9.3 · 本机在线'
      } catch {
        live.textContent = '重连中'
        if (mode) onStatus?.({ status: 'retry' })
      }
      setTimeout(poll, document.hidden ? 2000 : mode ? 200 : 650)
    }
    setTimeout(poll, document.hidden ? 2000 : mode ? 200 : 650)
  }
  async function switchProject(load) {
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
  return {
    api,
    media,
    connectPanel,
    start,
    switchProject,
    get hasStudio() {
      return hasStudio && !boundId
    },
  }
}
