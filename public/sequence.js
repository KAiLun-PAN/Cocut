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
  const spans = new Map(edit.spans.map((s, i) => [s.from, { ...s, index: i }]))
  for (let i = 0; i < grid.length - 1; i++) {
    const from = grid[i],
      to = grid[i + 1],
      span = spans.get(from)
    if (!span) {
      const reasons = edit.proposals
        .filter((p) => !p.blocked && p.from < to && p.to > from)
        .map((p) => p.id)
      parts.push({ from, to, remove: true, reasons, id: record({ op: 'lift', from, to, reasons }) })
    } else parts.push({ from, to, at: span.at, index: span.index })
  }
  for (const part of parts)
    if (!part.remove) {
      const { from, to, at } = part
      part.id = record({ op: 'ripple', from, to, at })
      if (meta.audio)
        part.fade = record({
          op: 'fade',
          from: at,
          to: at + to - from,
          inSamples: 288,
          outSamples: 384,
          rate: 48000,
        })
    }
  const captions = edit.captions.map((cue) => ({ ...cue, seq: record({ op: 'caption', cue }) }))
  return {
    schema: 1,
    frames,
    rate: edit.rate,
    output: edit.frames,
    reels,
    parts,
    splits,
    captions,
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
  for (let i = 1; i < grid.length; i++) {
    const from = grid[i - 1],
      to = grid[i]
    if (!Number.isInteger(to) || to <= from) throw Error('Invalid blade position')
    if (removed.get(from) === to) {
      removed.delete(from)
      continue
    }
    const s = ripple[spans.length]
    if (!s || s.from !== from || s.to !== to || s.at !== at) throw Error('Ripple mismatch')
    spans.push({ from, to, at })
    at += to - from
  }
  if (removed.size || spans.length !== ripple.length || at !== sequence.output)
    throw Error('Inconsistent edit length')
  return { spans, frames: at, captions: actions.filter((a) => a.op === 'caption').map((a) => a.cue) }
}
