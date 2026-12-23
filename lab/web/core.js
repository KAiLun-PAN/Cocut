// All time is in project frames. Endpoints are exclusive, never rounded seconds.
export function fps(rate) {
  const [n, d = 1] = rate.split('/').map(Number)
  if (!(n / d > 0 && n / d <= 120)) throw Error('无效帧率')
  return n / d
}
export function time(frame, rate) {
  const ms = Math.round((frame * 1000) / fps(rate))
  return (
    String(Math.floor(ms / 60000)).padStart(2, '0') +
    ':' +
    String(Math.floor(ms / 1000) % 60).padStart(2, '0') +
    '.' +
    String(ms % 1000).padStart(3, '0')
  )
}
export const stamp = (a, b, rate) => time(a, rate) + ' – ' + time(b, rate)
export function overlap(c, a, b) {
  return c.at < b && c.at + c.frames > a
}
export function rangeOf(c, range) {
  const a = Math.max(c.at, range?.[0] ?? c.at),
    b = Math.min(c.at + c.frames, range?.[1] ?? Infinity)
  return a < b ? [a, b] : null
}
export function normalizedRegion(region) {
  const { x, y, width, height } = region ?? {}
  if (
    ![x, y, width, height].every(Number.isFinite) ||
    x < 0 ||
    y < 0 ||
    width <= 0 ||
    height <= 0 ||
    x + width > 1 ||
    y + height > 1
  )
    throw Error('请在画面内重新框选区域')
  return { x, y, width, height, origin: 'top-left', unit: 'normalized' }
}

// Keep preview selection in the core bundle for running 0.8 panels.
// Apply the same crop to the composited JPEG in the editor and the local MCP
// reader. Never screenshot the UI, the selection outline or another frame.
export function cropFrame(canvas, image, region) {
  const { x, y, width, height } = normalizedRegion(region)
  const w = image.naturalWidth || image.width
  const h = image.naturalHeight || image.height
  if (!(w > 0 && h > 0)) throw Error('没有可用的画面')
  const left = Math.min(w - 1, Math.round(x * w))
  const top = Math.min(h - 1, Math.round(y * h))
  const cw = (canvas.width = Math.max(1, Math.round((x + width) * w) - left))
  const ch = (canvas.height = Math.max(1, Math.round((y + height) * h) - top))
  canvas.getContext('2d').drawImage(image, left, top, cw, ch, 0, 0, cw, ch)
  return canvas.toDataURL('image/jpeg', 0.93)
}

// Coordinates are always relative to the composited picture. The surrounding
// player can contain letterboxing, and has its own size and position.
export function frameRegion(bounds, start, end) {
  const { left, top, width, height } = bounds
  if (!(width > 0 && height > 0)) return
  const unit = (n) => Math.round(Math.min(1, Math.max(0, n)) * 1e6)
  const x1 = unit((start.clientX - left) / width)
  const y1 = unit((start.clientY - top) / height)
  const x2 = unit((end.clientX - left) / width)
  const y2 = unit((end.clientY - top) / height)
  const w = Math.abs(x1 - x2) / 1e6
  const h = Math.abs(y1 - y2) / 1e6
  if (w * width < 3 || h * height < 3) return
  return { x: Math.min(x1, x2) / 1e6, y: Math.min(y1, y2) / 1e6, width: w, height: h }
}

function paintRegion(box, region) {
  box.hidden = !region
  if (!region) return
  Object.assign(box.style, {
    left: region.x * 100 + '%',
    top: region.y * 100 + '%',
    width: region.width * 100 + '%',
    height: region.height * 100 + '%',
  })
}

export function bindFrameRegion(stage, { begin, submit, pick }) {
  const box = stage.ownerDocument.createElement('div')
  box.className = 'regionBox'
  box.hidden = true
  stage.append(box)
  let drag, selected, consumed
  function cancel() {
    if (!drag) return
    const { pointerId } = drag.start
    drag = undefined
    if (stage.hasPointerCapture(pointerId)) stage.releasePointerCapture(pointerId)
    stage.classList.remove('drawingRegion')
    paintRegion(box, selected)
  }
  stage.onpointerdown = (e) => {
    if (drag || !e.isPrimary || e.button !== 0) return
    // Editable captions have their own drag handle. Leave it in control.
    consumed = true
    if (e.target !== stage) return
    e.preventDefault()
    const context = begin()
    if (!context) return
    if (e.isTrusted) stage.setPointerCapture(e.pointerId)
    drag = { context, start: e, bounds: stage.getBoundingClientRect() }
    stage.classList.add('drawingRegion')
    paintRegion(box)
  }
  stage.onpointermove = (e) => {
    if (drag?.start.pointerId !== e.pointerId) return
    const region = frameRegion(drag.bounds, drag.start, e)
    if (region) drag.moved = true
    paintRegion(box, region)
  }
  stage.onpointerup = (e) => {
    if (drag?.start.pointerId !== e.pointerId) return
    const { bounds, start, context, moved } = drag
    const region = frameRegion(bounds, start, e)
    cancel()
    if (region || (!moved && Math.hypot(e.clientX - start.clientX, e.clientY - start.clientY) < 3))
      submit(context, region)
  }
  stage.onpointercancel = stage.onlostpointercapture = (e) => {
    if (drag?.start.pointerId === e.pointerId) cancel()
  }
  stage.onclick = (e) => {
    // A captured pointerup generates a click. Do not overwrite a region with
    // another reference to the whole frame.
    if (!consumed && e.target === stage) pick()
    consumed = false
  }
  return {
    cancel,
    get active() {
      return !!drag
    },
    show(region) {
      if (selected === region) return
      selected = region
      if (!drag) paintRegion(box, region)
    },
  }
}

// Map the actual source samples after cuts and trims. Both ends of a one-frame
// pick refer to the same sample even if Blender and the movie run at different rates.
function videoResultRange(project, start, end) {
  const result = project.videoResult
  if (!project.studio || !result) return
  const b = result.blender
  if (!b) return { file: result.file }
  const rate = fps(project.rate)
  const map = (f) => b.frameStart + Math.round((f / rate + b.offsetSeconds) * b.fps)
  return { file: result.file, blender: { ...b, start: map(start), endExclusive: map(end - 1) + 1 } }
}

export function selection(project, picks, frame, region) {
  const { rate, revision, id } = project
  if (region !== undefined && frame === undefined) throw Error('画面区域需要指定单帧')
  // Resolve a frame against this revision on the server. Client-provided
  // picks cannot add an off-screen clip or expand a one-frame reference.
  if (frame !== undefined) {
    if (!Number.isSafeInteger(frame) || frame < 0 || frame >= project.frames)
      throw Error('帧号超出工程范围')
    const active = new Set(project.tracks.filter((t) => !t.hidden).map((t) => t.id))
    picks = Object.fromEntries(
      project.clips
        .filter((c) => active.has(c.track) && overlap(c, frame, frame + 1))
        .map((c) => [c.id, [frame, frame + 1]])
    )
  }
  if (!picks || typeof picks !== 'object' || Array.isArray(picks)) throw Error('选区已失效')
  const span = (start, end) => ({ start, endExclusive: end, time: stamp(start, end, rate) })
  const items = Object.entries(picks).map(([key, range]) => {
    const c = project.clips.find((c) => c.id === key)
    if (
      !c ||
      (range !== null &&
        (!Array.isArray(range) || range.length !== 2 || !range.every(Number.isSafeInteger)))
    )
      throw Error('选区已失效')
    const track = project.tracks.find((t) => t.id === c.track)
    const hit = rangeOf(c, range)
    if (!hit) throw Error('选区和片段没有交集')
    const [a, b] = hit,
      from = c.from + a - c.at,
      asset = project.assets.find((m) => m.id === c.asset)
    const sources =
      project.studio && !asset && ['caption', 'title', 'camera'].includes(c.type)
        ? project.clips
            .filter((s) => s.track === 'v1' && overlap(s, a, b))
            .map((s) => {
              const [lo, hi] = rangeOf(s, [a, b])
              const from = s.from + lo - s.at - (s.metadata?.sourceOffset || 0)
              return {
                clip: s.id,
                asset: s.metadata?.sourceAsset || s.asset,
                timeline: span(lo, hi),
                source: span(from, from + hi - lo),
                videoResult: videoResultRange(project, from, from + hi - lo),
              }
            })
        : undefined
    const shot =
      c.type === 'caption' &&
      project.clips.find((s) => s.track === 'main' && s.at <= a && s.at + s.frames >= b)
    const original = shot ? shot.from + a - shot.at : undefined
    return {
      clip: c.id,
      track: track.name,
      trackId: c.track,
      locked: track.locked,
      type: c.type,
      name: c.name,
      asset: asset?.studioId ?? c.asset,
      mediaRevision: asset?.revision,
      sources,
      videoResult:
        asset?.id === 'main' || asset?.insertSource === 'main'
          ? videoResultRange(project, from, from + b - a)
          : sources?.length === 1
            ? sources[0].videoResult
            : undefined,
      sourceFile: asset?.file,
      code: asset?.code,
      timeline: span(a, b),
      source: ['video', 'audio'].includes(asset?.kind)
        ? span(from, from + b - a)
        : sources?.length === 1
          ? { ...sources[0].source, asset: sources[0].asset }
          : shot
            ? { ...span(original, original + b - a), asset: shot.asset }
            : undefined,
      clipBounds: span(c.at, c.at + c.frames),
      frames: b - a,
      durationSeconds: +((b - a) / fps(rate)).toFixed(6),
      text: c.text,
      gain: c.gain,
      opacity: c.opacity,
      fit: c.fit,
      x: c.x,
      y: c.y,
      scale: c.scale,
      metadata: c.metadata,
    }
  })
  return {
    project: id,
    ...(project.studio ? { version: project.version, projectName: project.name, origin: 'studio' } : {}),
    revision,
    rate,
    unit: 'project frames [start,endExclusive)',
    ...(frame !== undefined
      ? {
          frame: {
            at: frame,
            time: time(frame, rate),
            endExclusive: frame + 1,
            ...(region !== undefined ? { region: normalizedRegion(region) } : {}),
          },
        }
      : {}),
    items,
  }
}
// Re-resolve all visible layers for a frame. Rechecking the old IDs alone
// would miss a layer added by another editor under the same version number.
export function restoreSelection(p, saved) {
  if (
    !saved ||
    saved.project !== p.id ||
    saved.revision !== p.revision ||
    (p.studio && saved.version !== p.version) ||
    !saved.selectionId ||
    !Number.isSafeInteger(saved.updated) ||
    saved.updated > Date.now() ||
    Date.now() - saved.updated >= 900000 ||
    !Array.isArray(saved.items)
  )
    return
  try {
    const frame = saved.frame === undefined ? undefined : saved.frame.at
    const picks =
      frame === undefined
        ? Object.fromEntries(saved.items.map((i) => [i.clip, [i.timeline.start, i.timeline.endExclusive]]))
        : undefined
    const live = selection(p, picks, frame, saved.frame?.region)
    if (
      live.rate === saved.rate &&
      JSON.stringify(live.frame) === JSON.stringify(saved.frame) &&
      JSON.stringify(live.items) === JSON.stringify(saved.items)
    )
      return saved
  } catch {
    // A missing clip or malformed saved range is a stale reference.
  }
}
export const find = (list, id) => {
  const x = list.find((x) => x.id === id)
  if (!x) throw Error('找不到对象 ' + id)
  return x
}
const allowed = [
  'name',
  'text',
  'gain',
  'opacity',
  'color',
  'scale',
  'x',
  'y',
  'at',
  'from',
  'frames',
  'asset',
  'metadata',
]
function check(p) {
  const ids = new Set()
  for (const c of p.clips) {
    if (ids.has(c.id)) throw Error('片段编号重复')
    ids.add(c.id)
    find(p.tracks, c.track)
    if (
      ![c.at, c.from, c.frames].every((x) => Number.isSafeInteger(x) && x >= 0) ||
      !c.frames ||
      c.at + c.frames > p.frames
    )
      throw Error('时间范围超出工程')
    if (c.asset) {
      const m = find(p.assets, c.asset)
      if (m.frames && c.from + c.frames > m.frames) throw Error('超出原素材时长')
    }
    for (const k of ['gain', 'opacity', 'scale', 'x', 'y'])
      if (
        c[k] !== undefined &&
        (!Number.isFinite(c[k]) || c[k] < (k === 'scale' ? 0.05 : 0) || c[k] > (k === 'gain' ? 2 : 1))
      )
        throw Error('属性超出范围 ' + k)
    if (c.color !== undefined && !/^#[\da-f]{6}$/i.test(c.color)) throw Error('无效颜色')
    for (const k of ['text', 'name', 'type'])
      if (c[k] !== undefined && (typeof c[k] !== 'string' || c[k].length > 500)) throw Error('文字格式错误')
  }
  for (const t of p.tracks) {
    const lane = p.clips.filter((c) => c.track === t.id).sort((a, b) => a.at - b.at)
    if (lane.some((c, i) => i && c.at < lane[i - 1].at + lane[i - 1].frames))
      throw Error(t.name + ' 内片段重叠，请换轨或缩短')
  }
}
function patch(c, values) {
  if (!values || !Object.keys(values).length || Object.keys(values).some((k) => !allowed.includes(k)))
    throw Error('不支持的修改')
  if (values.asset !== undefined && (!values.asset || typeof values.asset !== 'string'))
    throw Error('素材编号无效')
  if (values.asset && c.asset !== values.asset) {
    delete c.poster
    c.from = 0
  }
  Object.assign(c, values)
}
export function change(base, ops, uuid = () => crypto.randomUUID()) {
  if (!Array.isArray(ops) || !ops.length || ops.length > 256) throw Error('请提供有效操作')
  const p = structuredClone(base)
  for (const op of ops) {
    if (op.action === 'reorder') {
      const { order } = op
      if (!Array.isArray(order) || order.length !== p.tracks.length || new Set(order).size !== order.length)
        throw Error('轨道顺序无效')
      p.tracks = order.map((id) => find(p.tracks, id))
      continue
    }
    if (op.action === 'track') {
      const t = find(p.tracks, op.id)
      if (typeof op.locked === 'boolean') t.locked = op.locked
      if (typeof op.hidden === 'boolean') t.hidden = op.hidden
      if (typeof op.name === 'string' && op.name.trim()) t.name = op.name.slice(0, 40)
      continue
    }
    if (op.action === 'add') {
      const item = op.asset ? find(p.assets, op.asset) : null
      const type = op.type || item?.type || 'text'
      const at = op.at ?? 0,
        frames = op.frames ?? Math.min(p.frames - at, item?.frames || Math.round(fps(p.rate) * 3))
      let lane = op.track
        ? find(p.tracks, op.track)
        : op.newTrack
          ? null
          : p.tracks.find(
              (t) =>
                t.type === type &&
                !t.locked &&
                !t.hidden &&
                !p.clips.some((c) => c.track === t.id && overlap(c, at, at + frames))
            )
      if (!lane) {
        lane = {
          id: uuid(),
          type,
          name: String(op.lane || item?.label || type).slice(0, 40),
          color: item?.color || '#bba2ff',
        }
        p.tracks.unshift(lane)
      }
      if (lane.locked) throw Error('轨道已锁定')
      const c = {
        id: uuid(),
        type,
        track: lane.id,
        at,
        from: 0,
        frames,
        name: op.name || item?.name || type,
        asset: item?.id,
      }
      if (op.values) patch(c, op.values)
      if (!c.asset && c.text === undefined) c.text = c.name
      p.clips.push(c)
      continue
    }
    const c = find(p.clips, op.id)
    if (find(p.tracks, c.track).locked) throw Error('轨道已锁定')
    if (op.action === 'move') {
      const target = find(p.tracks, op.track)
      if (target.locked || target.hidden || !canChangeTrack(p, c, op.track)) throw Error('不能移至该轨道')
      c.track = op.track
      c.at = op.at
      continue
    }
    if (op.action === 'split') {
      const delta = op.at - c.at
      if (!Number.isInteger(delta) || delta <= 0 || delta >= c.frames) throw Error('请将播放头移到片段中间')
      p.clips.push({ ...c, id: uuid(), at: op.at, from: c.from + delta, frames: c.frames - delta })
      c.frames = delta
      continue
    }
    if (op.action === 'remove') {
      p.clips.splice(p.clips.indexOf(c), 1)
      continue
    }
    if (op.action !== 'set') throw Error('未知操作')
    if (op.range) {
      const hit = rangeOf(c, op.range)
      if (!hit || hit.some((f, i) => f !== op.range[i]) || !hit.every(Number.isSafeInteger))
        throw Error('局部修改越界')
      const [a, b] = hit,
        end = c.at + c.frames
      if (['at', 'frames', 'from'].some((k) => k in op.values)) throw Error('调整位置与时长请选中整个片段')
      if (c.at < a) p.clips.push({ ...c, id: uuid(), frames: a - c.at })
      if (b < end) p.clips.push({ ...c, id: uuid(), at: b, from: c.from + b - c.at, frames: end - b })
      c.from += a - c.at
      c.at = a
      c.frames = b - a
      if (op.values.asset && op.values.asset !== c.asset) c.from = 0
    }
    patch(c, op.values)
  }
  check(p)
  p.revision++
  return p
}
// A proposal may only target the exact occurrences and frame windows the user sent.
export function scoped(p, context, edits) {
  if (context.project !== p.id || !edits?.length) throw Error('请先读取选区')
  const used = new Set()
  return edits.map(({ id, values }) => {
    const item = context.items.find((i) => i.clip === id)
    if (!item || used.has(id)) throw Error('未选中该片段或重复提交')
    used.add(id)
    const object = find(p.clips, id)
    if (object.asset && 'text' in values) throw Error('请修改素材源码或替换预览文件')
    if (
      values.asset &&
      object.asset &&
      find(p.assets, values.asset).kind !== find(p.assets, object.asset).kind
    )
      throw Error('替换素材类型不匹配')
    const { start, endExclusive } = item.timeline
    const range =
      start === item.clipBounds.start && endExclusive === item.clipBounds.endExclusive
        ? undefined
        : [start, endExclusive]
    return { action: 'set', id, range, values }
  })
}

// Predict both the exact drop and the guide line using the same integer
// frames. Only Studio's magnetic primary track can reorder neighbouring clips.
export function dragPlan(p, c, { edge = '', delta, playhead, tolerance = 0, track = c.track, pointer }) {
  const main = p.studio && c.track === 'v1'
  const target = p.tracks.find((t) => t.id === track)
  const error =
    target?.locked || target?.hidden
      ? '目标轨道已锁定或隐藏'
      : !canChangeTrack(p, c, track)
        ? '请拖至同类型的轨道'
        : undefined
  const peers = p.clips.filter((q) => q.id !== c.id && q.track === track)
  if (main && !edge) {
    const at = Math.max(0, Math.min(p.frames, Math.round(pointer ?? c.at + delta + c.frames / 2)))
    const before = peers.filter((q) => q.at + q.frames / 2 < at)
    const landing = before.reduce((n, q) => n + q.frames, 0)
    const shifts = new Map()
    for (const q of peers) {
      if (q.at >= landing && q.at < c.at) shifts.set(q.id, c.frames)
      if (q.at > c.at && q.at < landing + c.frames) shifts.set(q.id, -c.frames)
    }
    return {
      values: { at: landing, from: c.from, frames: c.frames },
      guide: landing,
      gesture: { type: 'move', at },
      shifts,
      track,
      error,
    }
  }
  const asset = p.assets.find((a) => a.id === c.asset)
  const freeStart = !main && (!c.asset || asset?.kind === 'image')
  const limit = !freeStart && asset?.frames ? asset.frames : Infinity
  const points = [0, p.frames, playhead, ...peers.flatMap((q) => [q.at, q.at + q.frames])]
  // Nearby primary cuts are useful snap targets when aligning captions or sound.
  if (!main)
    for (const q of p.clips) if (q.track === 'v1' || q.track === 'main') points.push(q.at, q.at + q.frames)
  const offsets = edge === 'left' ? [c.at] : edge === 'right' ? [c.at + c.frames] : [c.at, c.at + c.frames]
  let best = Infinity,
    dx = delta,
    guide
  if (delta !== 0 && tolerance > 0)
    for (const x of offsets)
      for (const pt of points) {
        const dist = Math.abs(pt - x - delta)
        if (Number.isInteger(pt) && dist <= tolerance && dist < best) {
          best = dist
          dx = pt - x
          guide = pt
        }
      }
  const clamp = (d, min, max) => Math.max(min, Math.min(d, max))
  let { at, from = 0, frames } = c
  if (edge === 'left') {
    const prev = main
      ? -Infinity
      : peers.reduce((n, q) => (q.at + q.frames <= c.at ? Math.max(n, q.at + q.frames) : n), 0)
    dx = clamp(dx, Math.max(prev - c.at, freeStart ? -Infinity : -from), frames - 1)
    at += dx
    if (!freeStart) from += dx
    frames -= dx
  } else if (edge === 'right') {
    const next = main
      ? Infinity
      : peers.reduce((n, q) => (q.at >= at + frames ? Math.min(n, q.at) : n), p.frames)
    frames = clamp(frames + dx, 1, Math.min(limit - from, next - at))
  } else at = clamp(at + dx, 0, p.frames - frames)
  const collision = !main && peers.some((q) => overlap(q, at, at + frames))
  if (guide !== at && guide !== at + frames) guide = undefined
  const gesture = edge
    ? { type: 'trim', from, frames, ...(c.track === 'sub' || freeStart ? { at } : {}) }
    : { type: 'move', at, ...(track !== c.track ? { track } : {}) }
  return {
    values: { at, from, frames },
    track,
    guide,
    gesture,
    error: error || (collision ? '同轨不能重叠，试试移到空位' : ''),
  }
}
function canChangeTrack(p, c, track) {
  if (c.track === track) return true
  if (p.studio)
    return /^(v[23]|a[23])$/.test(c.track) && /^(v[23]|a[23])$/.test(track) && c.track[0] === track[0]
  const from = p.tracks.find((t) => t.id === c.track),
    to = p.tracks.find((t) => t.id === track)
  return !!from?.type && from.type === to?.type
}
export function dragFrames(p, c, edge, delta, playhead, tolerance = 0) {
  return dragPlan(p, c, { edge, delta, playhead, tolerance }).values
}

const decodedAudio = new WeakMap()
export function waveColumns(asset, clip, rate, width) {
  const wave = asset.wave
  const legacy = Array.isArray(wave)
  let { data, reference } = decodedAudio.get(wave) || {}
  if (!data) {
    if (legacy) {
      data = new Uint8Array(wave.length * 2)
      wave.forEach((n, i) => (data[2 * i] = Math.round(255 * Math.sqrt(n / 128))))
    } else data = Uint8Array.from(atob(wave.packed), (v) => v.charCodeAt(0))
    // One visual scale for the entire source, never per cut or per zoom.
    // Suppress isolated spikes when choosing headroom, but still draw them.
    const sorted = data.filter((_, i) => !(i % 2)).sort()
    reference = Math.max(24, sorted[Math.floor(sorted.length * 0.998)] || 0)
    decodedAudio.set(wave, { data, reference })
  }
  const scale = legacy ? data.length / 2 / asset.frames : wave.hz / fps(rate)
  const start = (clip?.from || 0) * scale - (asset.audioOffset || 0) * (wave.hz || 0)
  const length = (clip?.frames ?? asset.frames) * scale
  const gain = Math.sqrt(clip?.gain ?? 1) / reference
  const columns = new Float32Array(width * 2)
  if (!gain) return columns
  // A rounding residue at an exact cut must not include the next bin.
  const boundary = (x) => Math.round((start + (x * length) / width) * 1e9) / 1e9
  for (let x = 0; x < width; x++) {
    const left = boundary(x),
      right = boundary(x + 1)
    let peak = 0,
      power = 0
    // Cover every sample in a pixel, including very short attacks at low zoom.
    for (let i = Math.max(0, Math.floor(left)); i < Math.min(data.length / 2, Math.ceil(right)); i++) {
      peak = Math.max(peak, data[2 * i])
      power += data[2 * i + 1] ** 4 * (Math.min(i + 1, right) - Math.max(i, left))
    }
    columns[x * 2] = Math.min(1, peak * gain)
    columns[x * 2 + 1] = Math.min(1, (power / (right - left)) ** 0.25 * gain)
  }
  return columns
}

// A bin drag always copies. The range stays in source coordinates, while
// pointer, guide and at are measured against the current timeline.
export function placementPlan(p, media, range, { track, pointer, playhead, tolerance = 0 }) {
  const { from, frames } = range ?? {
    from: 0,
    frames: media.kind === 'image' ? Math.round(fps(p.rate) * 3) : media.frames,
  }
  const lane = p.tracks.find((t) => t.id === track)
  const primary = p.studio && track === 'v1'
  const audio = media.kind === 'audio'
  const sound = audio || !!media.audio
  let error
  if (lane?.locked || lane?.hidden) error = '轨道已锁定或隐藏'
  else if (p.studio) {
    if (primary && media.id !== 'main') error = audio ? '请拖到音频轨' : '请拖到 V2 或 V3 画面轨'
    if (!primary && !(sound && /^a[23]$/.test(track)) && !(!audio && /^v[23]$/.test(track)))
      error = audio ? '请拖到音频轨' : '请拖到画面轨'
  } else if (track && lane?.type !== media.type) error = '请拖到同类型轨道或新轨道'
  if (
    ![frames, from].every(Number.isSafeInteger) ||
    frames < 1 ||
    from < 0 ||
    (media.kind === 'image' ? from !== 0 : from + frames > media.frames)
  )
    error = '素材选段已失效，请重新选择'
  if (error) return { error }
  const raw = Math.round(pointer)
  if (!Number.isSafeInteger(raw) || raw < 0 || raw > p.frames) return { error: '请拖回时间线' }
  const peers = p.clips.filter((c) => c.track === track)
  const points = new Set([playhead, 0, p.frames])
  for (const c of [...peers, ...p.clips.filter((c) => c.track === (p.studio ? 'v1' : 'main'))]) {
    points.add(c.at)
    points.add(c.at + c.frames)
  }
  // Search valid seams before falling back to the exact pointer. Insertion
  // into V1 shifts the remainder, so only its *start* should magnetize.
  const fits = (at) =>
    primary || (at >= 0 && at + frames <= p.frames && !peers.some((c) => overlap(c, at, at + frames)))
  let at = raw,
    distance = Infinity,
    guide
  if (tolerance > 0)
    for (const offset of primary ? [0] : [0, frames]) {
      for (const pt of points) {
        const candidate = pt - offset,
          d = Math.abs(candidate - raw)
        if (!Number.isInteger(pt) || d > tolerance || d >= distance || !fits(candidate)) continue
        at = candidate
        guide = pt
        distance = d
      }
    }
  if (!fits(at))
    error = at + frames > p.frames ? '超出片尾，请向左移动或先选段' : '同轨已有片段，请换轨或移到空位'
  return { gesture: { type: 'insert', asset: media.id, track, at, from, frames }, guide, error }
}
