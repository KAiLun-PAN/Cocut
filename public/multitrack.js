// One integer frame grid across primary edits and placed media. The default
// video and its sound are linked. Connected clips can follow a source frame.
export const tracks = ['v3', 'v2', 'a2', 'a3']
export function laneAccepts(item, track) {
  return (
    tracks.includes(track) &&
    (track.startsWith('v') ? ['video', 'image'].includes(item?.kind) : !!item?.audio)
  )
}
export function lengthOf(item, fps) {
  return item.kind === 'image' ? Infinity : Math.round(item.duration * fps)
}
export const primaryOf = (edit) =>
  edit.spans.map((s, i) => ({
    id: s.id || 's' + i,
    from: s.from,
    to: s.to,
    ...(s.gain != null ? { gain: s.gain } : {}),
  }))
export function primarySpans(rows, fps) {
  let at = 0
  const sec = (f) => Math.round((1000 * f) / fps) / 1000
  const ids = new Set()
  return rows.map((row) => {
    const { from, to, id } = row
    if (ids.has(id) || from >= to || !Number.isInteger(from) || !Number.isInteger(to) || from < 0)
      throw Error('无效的主轨片段')
    ids.add(id)
    const value = { ...row, at, start: sec(from), end: sec(to), duration: sec(to - from), output: sec(at) }
    at += to - from
    return value
  })
}
// Edits can change timing, level and presentation of a selected placement.
// Keep clip identity, track, source revision and all unrelated fields intact.
export function adjustLayers(layers = [], changes, role) {
  const result = layers.map((c) => ({ ...c })),
    seen = new Set()
  for (const { id, ...delta } of changes) {
    if (seen.has(id)) throw Error('Duplicate clip adjustment: ' + id)
    seen.add(id)
    const clip = result.find((c) => c.id === id)
    if (!clip) throw Error('Unknown placed clip: ' + id)
    const video = clip.track.startsWith('v')
    if (role && video !== (role === 'picture'))
      throw Error('Use picture for video lanes and music for audio')
    if (video ? 'gain' in delta : 'opacity' in delta)
      throw Error('Use gain for audio and opacity for video')
    const fit = delta.fit ?? clip.fit
    if ('fit' in delta && (!video || !['cover', 'contain', 'pip'].includes(delta.fit)))
      throw Error('Only video accepts cover, contain or pip')
    if (!Object.keys(delta).length) throw Error('Specify a change for ' + id)
    for (const [k, v] of Object.entries(delta)) {
      if (k === 'fit') {
        clip.fit = v
        continue
      } else if (['x', 'y', 'scale'].includes(k)) {
        if (!video || fit !== 'pip' || !Number.isFinite(v) || v < (k === 'scale' ? 0.1 : 0) || v > 1)
          throw Error('Use normalized position and scale only on picture-in-picture clips')
      } else if (k === 'gain' || k === 'opacity') {
        if (!Number.isFinite(v) || v < 0 || v > (video ? 1 : 2)) throw Error('Invalid clip level')
      } else if (
        !['at', 'from', 'frames'].includes(k) ||
        !Number.isSafeInteger(v) ||
        v < (k === 'frames' ? 1 : 0) ||
        v > 1000000
      )
        throw Error('Invalid clip adjustment')
      clip[k] = v
    }
  }
  return result
}
// Automatic cuts can renumber every V1 span. Re-anchor by source frame,
// never by the old ordinal, and reject a cut that removes an attachment.
export function alignDecisions(before, after) {
  const layers = (before.layers || []).map((c) => {
    let at = c.at,
      frames = c.frames
    if (c.follow) {
      const span = before.spans.find((s) => c.at >= s.at && c.at < s.at + s.to - s.from)
      const source = span && span.from + c.at - span.at
      const next = span && after.spans.find((s) => s.from <= source && source < s.to)
      if (!next) throw Error('该剪点会移除附加素材的连接帧，请先挪开素材')
      at = next.at + source - next.from
    } else if (c.track === 'a2' && at === 0 && frames === before.frames)
      frames = Math.min(frames, after.frames)
    return { ...c, at, frames }
  })
  checkLayers(layers, after.frames)
  return layers
}
export function checkLayers(layers, frames) {
  const ids = new Set()
  for (const clip of layers) {
    const { id, at, from, frames: n, track } = clip
    if (
      ids.has(id) ||
      !tracks.includes(track) ||
      ![at, n, from].every(Number.isInteger) ||
      at < 0 ||
      from < 0 ||
      n < 1 ||
      at + n > frames
    )
      throw Error('素材超出成片范围，请先移动或裁短片段')
    ids.add(id)
    if (layers.some((c) => c !== clip && c.track === track && c.at < at + n && at < c.at + c.frames))
      throw Error('同轨片段不能重叠，请移到空白处或另一轨')
  }
}
// A draft can follow a new render while its undo item and older exports
// still reference the previous bytes. Never substitute a different revision.
export function itemAt(item, revision) {
  if (!item || !revision || item.revision === revision) return item
  const old = item.history?.find((h) => h.revision === revision)
  return old ? { ...item, ...old, wave: old.wave } : undefined
}
export function resolveLayers(layers, assets, frames, fps) {
  checkLayers(layers, frames)
  return layers.map((c) => {
    const it = itemAt(
      assets.find((a) => a.id === c.asset),
      c.revision
    )
    if (!it?.revision || !laneAccepts(it, c.track)) throw Error('素材未就绪，或该轨道不支持此类型')
    if (c.from + c.frames > lengthOf(it, fps)) throw Error('素材长度不足，请缩短片段')
    return { ...c, revision: it.revision }
  })
}
export function findSpace(layers, track, at, frames, total) {
  let pos = Math.max(0, Math.min(at, total - 1))
  for (const clip of layers.filter((c) => c.track === track).sort((a, b) => a.at - b.at)) {
    if (clip.at >= pos + frames) break
    if (clip.at > pos) return { at: pos, frames: clip.at - pos }
    pos = Math.max(pos, clip.at + clip.frames)
  }
  return { at: pos, frames: Math.min(frames, total - pos) }
}
export function cutAt(clip, frame, id) {
  const main = clip.to != null
  const distance = frame - clip.at,
    n = main ? clip.to - clip.from : clip.frames
  if (!Number.isInteger(distance) || distance <= 0 || distance >= n) throw Error('请将播放头移到片段中间')
  if (main) {
    const { id: uid, from, to, gain } = clip
    return [
      { id: uid, from, to: from + distance, gain },
      { id, from: from + distance, to, gain },
    ]
  }
  return [
    { ...clip, frames: distance },
    { ...clip, id, at: frame, from: clip.from + distance, frames: n - distance },
  ]
}
export function adjustClip(clip, what, dx, total, limit) {
  const main = clip.to != null,
    n = main ? clip.to - clip.from : clip.frames
  let { from, at } = clip
  if (what === 'left') {
    dx = Math.max(-Math.min(from, main ? from : at), Math.min(n - 1, dx))
    return main ? { ...clip, from: from + dx } : { ...clip, at: at + dx, from: from + dx, frames: n - dx }
  }
  if (what === 'right') {
    const size = Math.max(1, Math.min(n + dx, limit - from, main ? Infinity : total - at))
    return main ? { ...clip, to: from + size } : { ...clip, frames: size }
  }
  if (main) throw Error('拖动主轨片段可以重排顺序')
  return { ...clip, at: Math.max(0, Math.min(total - n, at + dx)) }
}
// Match the grip to the edited edge. Keep a slide anchored inside the clip.
// Volume, opacity and unrelated timing changes should never imply a drag.
export function placementGrip(before, after) {
  if (!before || before.id !== after.id || before.track !== after.track || before.asset !== after.asset)
    return null
  if (before.frames === after.frames) return before.at === after.at ? null : 0.4
  if (before.at === after.at) return 1
  if (before.at + before.frames === after.at + after.frames) return 0
  return 0.4
}
export function snap(value, points, tolerance) {
  return points.reduce(
    (best, p) =>
      Math.abs(p - value) <= tolerance && (best === value || Math.abs(p - value) < Math.abs(best - value))
        ? p
        : best,
    value
  )
}

// Anchor connected overlays and effects to the source frame under their
// leading edge. An unrelated copy of the same media has its own clip ID.
export function retimeLayers(before, after, layers = []) {
  const old = primarySpans(primaryOf(before), 1),
    next = primarySpans(after, 1)
  const ids = new Set(old.map((s) => s.id))
  const total = next.reduce((n, s) => n + s.to - s.from, 0)
  const result = []
  for (const c of layers) {
    let at = c.at,
      from = c.from,
      frames = c.frames
    if (c.follow) {
      const parent = old.find((s) => s.at <= at && at < s.at + s.to - s.from)
      if (!parent) throw Error('片段连接点已不在主轨内')
      const source = parent.from + at - parent.at
      let target = next.find((s) => s.id === parent.id)
      if (!target) continue
      if (source >= target.to && target.to < parent.to) {
        const n = next[next.indexOf(target) + 1]
        if (n && !ids.has(n.id) && n.from === target.to && n.to === parent.to) target = n
      }
      // Slip (an unchanged length) keeps the relative offset inside its parent.
      if (target.to - target.from === parent.to - parent.from) at = target.at + (c.at - parent.at)
      else {
        const missed = Math.max(0, target.from - source)
        if (source >= target.to || missed >= frames) continue
        at = target.at + source + missed - target.from
        frames -= missed
        from += missed
      }
    }
    if (at >= total) throw Error('固定素材将超出片尾，请先移动它或选择跟随主轨')
    result.push({ ...c, at, from, frames: Math.min(frames, total - at) })
  }
  checkLayers(result, total)
  return result
}

// Reduce decoded samples into just the visible portion, preserving short
// transients when the timeline is zoomed far out.
export function waveBars(wave, limit, clip, count) {
  if (!wave?.length || limit <= 0 || !Number.isFinite(limit) || count < 1) return []
  const scale = wave.length / limit
  const max = Math.max(20, ...wave)
  const result = []
  for (let i = 0; i < count; i++) {
    const start = Math.floor((clip.from + (clip.frames * i) / count) * scale)
    const end = Math.min(wave.length, Math.ceil((clip.from + (clip.frames * (i + 1)) / count) * scale))
    let height = 0
    for (let j = start; j < end; j++) height = Math.max(height, wave[j])
    result.push(Math.min(1, (height * (clip.gain ?? 1)) / max))
  }
  return result
}
