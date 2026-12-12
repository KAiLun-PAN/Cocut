// Frame-accurate actions shared by the renderer, the MCP export and the inspector.
// Intervals are half open. Clips never change source coordinates during a ripple.
export function sequence(edit, analysis) {
  const { meta, thumbs } = analysis
  const frames = Math.round(meta.duration * meta.fps)
  const reels = [],
    parts = [],
    splits = [],
    actions = []
  function record(action) {
    const id = actions.length + 1
    actions.push({ id, ...action })
    return id
  }
  const reelCount = Math.max(1, Math.min(12, thumbs.length, frames))
  for (let i = 0; i < reelCount; i++) {
    const from = Math.round((i * frames) / reelCount),
      to = Math.round(((i + 1) * frames) / reelCount)
    const sample = Math.min(thumbs.length - 1, Math.floor(((i + 0.5) * thumbs.length) / reelCount))
    reels.push({ from, to, sample, id: record({ op: 'inspect', from, to, sample }) })
  }
  record({ op: 'insert', from: 0, to: frames, linked: !!meta.audio })
  const boundaries = new Set([0, frames])
  for (const s of edit.spans) {
    boundaries.add(s.from)
    boundaries.add(s.to)
  }
  const grid = [...boundaries].sort((a, b) => a - b)
  for (const at of grid.slice(1, -1)) splits.push({ at, id: record({ op: 'split', at }) })
  const clips = edit.spans.map((s, index) => ({ ...s, index }))
  for (let i = 0; i < grid.length - 1; i++) {
    const from = grid[i],
      to = grid[i + 1],
      span = clips.find((s) => s.from <= from && s.to >= to)
    if (!span) {
      const reasons = edit.proposals
        .filter((p) => !p.blocked && p.from < to && p.to > from)
        .map((p) => p.id)
      parts.push({ from, to, remove: true, reasons, id: record({ op: 'lift', from, to, reasons }) })
    }
  }
  const overlap = (i) => Math.round(((edit.ambience?.[i] || 0) * 48000) / meta.fps)
  for (const s of clips) {
    const { from, to, at, index, gain } = s
    const part = { from, to, at, index }
    part.id = record({ op: 'ripple', from, to, at, ...(gain != null ? { gain } : {}) })
    if (meta.audio)
      part.fade = record({
        op: 'fade',
        from: at,
        to: at + to - from,
        inSamples:
          overlap(index) ||
          (edit.ambience && index === 0
            ? Math.min(11520, Math.floor((((to - from) * 48000) / meta.fps) * 0.28))
            : 288),
        outSamples:
          overlap(index + 1) ||
          (edit.ambience && index === clips.length - 1
            ? Math.min(
                29280,
                Math.floor((((to - from + (edit.ambience[index] || 0)) * 48000) / meta.fps) * 0.3)
              )
            : 384),
        ...(edit.ambience?.[index] ? { prelap: edit.ambience[index] } : {}),
        rate: 48000,
      })
    parts.push(part)
  }
  parts.sort((a, b) => a.from - b.from)
  const layers = (edit.layers || []).map((layer) => ({ ...layer, seq: record({ op: 'place', layer }) }))
  const captions = edit.captions.map((cue) => ({ ...cue, seq: record({ op: 'caption', cue }) }))
  if (edit.storyboard) {
    const { scenes, shots, ...mix } = edit.storyboard
    record({ op: 'mix', mix })
    for (const scene of scenes) record({ op: 'graphic', scene })
    for (const shot of shots || []) record({ op: 'reframe', shot })
  }
  return {
    schema: 1,
    frames,
    rate: edit.rate,
    output: edit.frames,
    reels,
    parts,
    splits,
    captions,
    layers,
    actions,
  }
}

// Reconstruct an edit from source-side split/lift actions, independently of the
// original span list. A mistaken clip coordinate must fail before rendering.
export function assemble(sequence) {
  const { actions } = sequence,
    master = actions.find((a) => a.op === 'insert')
  if (!master || master.from !== 0 || master.to !== sequence.frames) throw Error('Invalid source clip')
  const grid = [0, ...actions.filter((a) => a.op === 'split').map((a) => a.at), master.to]
  const removed = new Map(actions.filter((a) => a.op === 'lift').map((a) => [a.from, a.to]))
  const ripple = actions.filter((a) => a.op === 'ripple')
  const spans = []
  let at = 0
  const endpoints = new Set(grid),
    kept = new Set()
  for (let i = 1; i < grid.length; i++) {
    const from = grid[i - 1],
      to = grid[i]
    if (!Number.isInteger(to) || to <= from) throw Error('Invalid blade position')
    if (removed.get(from) === to) removed.delete(from)
    else kept.add(from)
  }
  for (const s of ripple) {
    const { from, to, gain } = s
    if (from >= to || !endpoints.has(from) || !endpoints.has(to) || s.at !== at)
      throw Error('Ripple mismatch')
    for (let i = grid.indexOf(from); grid[i] < to; i++) {
      const key = grid[i]
      if (!kept.has(key)) throw Error('Ripple crosses a deleted interval')
    }
    spans.push({ from, to, at, ...(gain != null ? { gain } : {}) })
    at += to - from
  }
  if (
    removed.size ||
    at !== sequence.output ||
    [...kept].some((f) => !spans.some((s) => s.from <= f && f < s.to))
  )
    throw Error('Inconsistent edit length')
  const layers = actions.filter((a) => a.op === 'place').map((a) => a.layer)
  const mix = actions.find((a) => a.op === 'mix')?.mix
  const board = mix
    ? {
        ...mix,
        scenes: actions.filter((a) => a.op === 'graphic').map((a) => a.scene),
        shots: actions.filter((a) => a.op === 'reframe').map((a) => a.shot),
      }
    : null
  return {
    spans,
    frames: at,
    captions: actions.filter((a) => a.op === 'caption').map((a) => a.cue),
    ...(layers.length ? { layers } : {}),
    ...(board ? { storyboard: board } : {}),
  }
}
