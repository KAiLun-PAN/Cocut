import { normalizedRegion } from './core.js'

// Only public coordinates and display names belong in a reference. Local
// source paths and any future sidecar fields must stay on the host.
function sourceResult(result) {
  if (!result) return
  const name = (v) => (typeof v === 'string' && !/[\\/]/.test(v) ? v : undefined)
  const { file, blender } = result
  if (!blender) return { file: name(file) }
  const { fps, frameStart, offsetSeconds, shot, start, endExclusive } = blender
  return {
    file: name(file),
    blender: {
      file: name(blender.file),
      fps,
      frameStart,
      offsetSeconds,
      shot: name(shot),
      start,
      endExclusive,
    },
  }
}

// Use the host's default Context group, as in CoCut. Keep timecodes and
// object names on the individual attachments, never on a second group.
export function references(s) {
  if (s?.asset) {
    const { id, name, kind, revision, from, frames, endExclusive, time } = s.asset
    if (s.frame || s.items.length || !id || !name) throw Error('请重新选择素材')
    const ref = {
      editor: 'cocut-lab',
      type: 'asset',
      asset: id,
      kind,
      name,
      mediaRevision: revision,
      project: s.project,
      projectName: s.projectName,
      origin: s.origin,
      revision: s.revision,
      version: s.version,
      rate: s.rate,
      unit: s.unit,
      from,
      frames,
      sourceEndExclusive: endExclusive,
      sourceTime: time,
    }
    return [
      {
        type: 'text',
        text: JSON.stringify({ selectionId: s.selectionId, cocut: ref }),
        _meta: {
          'openai/title': '素材 · ' + name.slice(0, 32) + (time ? ' · ' + time : ''),
          'openai/description': [s.projectName, 'v' + s.revision, frames ? frames + ' 帧' : '图片']
            .filter(Boolean)
            .join(' · '),
        },
      },
    ]
  }
  if (!s?.items?.length && !s?.frame) return []
  if (s.items.length > 128) throw Error('单次最多引用 128 个片段')
  const span = (range) =>
    range && { start: range.start, endExclusive: range.endExclusive, time: range.time }
  const sources = (i) =>
    i.sources?.map((q) => ({
      clip: q.clip,
      asset: q.asset,
      source: span(q.source),
      timeline: span(q.timeline),
      videoResult: sourceResult(q.videoResult),
    }))
  if (s.frame) {
    const { at, endExclusive, time } = s.frame
    const region = s.frame.region === undefined ? undefined : normalizedRegion(s.frame.region)
    const [n, d = 1] = s.rate.split('/').map(Number)
    if (
      !Number.isSafeInteger(at) ||
      at < 0 ||
      endExclusive !== at + 1 ||
      !time ||
      !(n / d > 0 && n / d <= 120) ||
      s.items.some((i) => i.timeline.start !== at || i.timeline.endExclusive !== endExclusive)
    )
      throw Error('单帧引用已过期，请重新选择')
    // Explicitly project the public coordinates. The selected items may also
    // contain sourceFile, code or metadata belonging only to this machine.
    const items = s.items.map((i) => ({
      clip: i.clip,
      track: i.track,
      trackId: i.trackId,
      role: i.role,
      type: i.type,
      name: i.name,
      at,
      endExclusive,
      frames: 1,
      text: i.text,
      cue: i.metadata?.cue,
      asset: i.asset,
      mediaRevision: i.mediaRevision,
      sourceAsset: i.source?.asset ?? i.asset,
      from: i.source?.start,
      sourceEndExclusive: i.source?.endExclusive,
      sourceTime: i.source?.time,
      sources: sources(i),
      videoResult: sourceResult(i.videoResult),
      clipBounds: span(i.clipBounds),
      x: i.x,
      y: i.y,
      scale: i.scale,
      opacity: i.opacity,
      gain: i.gain,
      fit: i.fit,
    }))
    const cocut = {
      editor: 'cocut-lab',
      type: 'frame',
      ...(s.elements?.length
        ? {
            elements: s.elements.map(({ id, name, type, scene, clip, text, start, endExclusive }) => ({
              id,
              name,
              type,
              scene,
              clip,
              text,
              start,
              endExclusive,
            })),
          }
        : {}),
      project: s.project,
      projectName: s.projectName,
      origin: s.origin,
      revision: s.revision,
      version: s.version,
      unit: s.unit,
      rate: s.rate,
      fps: n / d,
      at,
      endExclusive,
      frames: 1,
      time,
      region,
      items,
    }
    const text = JSON.stringify({ selectionId: s.selectionId, cocut }, (_, value) =>
      typeof value === 'string' && /^(?:file:|https?:|[a-z]:[\\/]|[~.]?\/|\.\.\/|\\\\)/i.test(value)
        ? undefined
        : value
    )
    return [
      {
        type: 'text',
        text,
        _meta: {
          'openai/title': s.elements?.length
            ? (s.elements.length === 1
                ? s.elements[0].name + (s.elements[0].text ? ' · ' + s.elements[0].text.slice(0, 24) : '')
                : s.elements.length + ' 个元素') +
              ' · ' +
              time
            : (region ? '画面区域 · ' : '单帧 · ') + time,
          'openai/description': s.elements?.length
            ? s.elements[0].scene + ' · v' + s.version + ' · 第 ' + at + ' 帧'
            : (s.version ? 'Studio v' + s.version + ' · ' : '') +
              s.rate +
              ' fps · ' +
              items.length +
              ' 个片段',
        },
      },
    ]
  }
  return s.items.map((i) => {
    const ref = {
      editor: 'cocut-lab',
      project: s.project,
      revision: s.revision,
      version: s.version,
      origin: s.origin,
      projectName: s.projectName,
      unit: s.unit,
      mediaRevision: i.mediaRevision,
      clipBounds: i.clipBounds,
      sourceAsset: i.source?.asset ?? i.asset,
      sources: sources(i),
      videoResult: sourceResult(i.videoResult),
      durationSeconds: i.durationSeconds,
      gain: i.gain,
      opacity: i.opacity,
      fit: i.fit,
      x: i.x,
      y: i.y,
      scale: i.scale,
      ...(s.origin === 'studio' ? { cue: i.metadata?.cue, metadata: i.metadata, codeName: i.code } : {}),
      rate: s.rate,
      clip: i.clip,
      track: i.track,
      trackId: i.trackId,
      role: i.role,
      type: i.type,
      name: i.name,
      asset: i.asset,
      at: i.timeline.start,
      endExclusive: i.timeline.endExclusive,
      frames: i.frames,
      from: i.source?.start,
      sourceEndExclusive: i.source?.endExclusive,
      time: i.timeline.time,
      sourceTime: i.source?.time,
      text: i.text,
    }
    const name = (i.text || i.name || i.track).replace(/\s+/g, ' ').trim().slice(0, 26)
    return {
      type: 'text',
      text: JSON.stringify({ selectionId: s.selectionId, cocut: ref }),
      _meta: {
        'openai/title': (s.origin === 'studio' ? i.track + ' · ' : '') + name + ' · ' + i.timeline.time,
        'openai/description':
          (s.version ? 'Studio v' + s.version + ' · ' : '') +
          i.track +
          ' · ' +
          i.frames +
          ' 帧' +
          (i.source ? ' · 素材 ' + i.source.time : ''),
      },
    }
  })
}

export function annotationMetadata(s) {
  const a = s.frame?.at ?? Math.min(...s.items.map((i) => i.timeline.start)),
    b = s.frame?.endExclusive ?? Math.max(...s.items.map((i) => i.timeline.endExclusive))
  return {
    project: s.project,
    revision: s.revision,
    selectionId: s.selectionId,
    count: s.frame ? 1 : s.items.length,
    ...(s.frame ? { time: s.frame.time } : s.items.length === 1 ? { time: s.items[0].timeline.time } : {}),
    ...(s.frame?.region ? { region: JSON.stringify(normalizedRegion(s.frame.region)) } : {}),
    frames: '[' + a + ',' + b + ') @ ' + s.rate,
    clips: s.items
      .map((i) => i.clip)
      .join(',')
      .slice(0, 200),
  }
}
