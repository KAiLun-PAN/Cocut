// Spoken resets are cues, not commands. Only propose a deletion after a
// matching new take. Ambiguous phrases remain untouched. All times are source.
const normal = (s) =>
  s
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[\p{P}\s]/gu, '')
const reset =
  /^(?:重来这(?:一)?句|这(?:一)?句(?:重来|再来|重新来|重新录|再来一遍|从来|出来)|重录这句|重来一遍|重来|再录一遍|retake|takeagain|startagain|onemoretime)$/
const discard = /^(?:这(?:一)?句不要(?:了)?|这句删掉|scratchthat)$/
function prefixScore(attempt, next) {
  if (attempt.length < 2 || attempt.length > 70) return 0
  if (next.startsWith(attempt)) return attempt.length
  // A restarted sentence may have a word or two inserted or transposed.
  if (!next.startsWith(attempt.slice(0, 2))) return 0
  const b = next.slice(0, attempt.length + 3)
  let row = Array(b.length + 1).fill(0)
  for (const ch of attempt) {
    const next = [0]
    for (let j = 0; j < b.length; j++)
      next[j + 1] = ch === b[j] ? row[j] + 1 : Math.max(next[j], row[j + 1])
    row = next
  }
  return row.at(-1) / attempt.length >= 0.63 ? row.at(-1) - 0.5 : 0
}

// Whisper often assigns a long pause to the first word of the following cue.
// Move such an edge inside a measured pause, leaving a small head/tail handle.
export function fitWords(cues, gaps) {
  return cues.map((cue, i) => {
    const first = cue.words?.[0],
      last = cue.words?.at(-1)
    if (!first || !last) return cue
    const head = gaps.find(
      (g) => g.end > first.start + 0.08 && g.start < first.start + 0.12 && g.end <= first.end - 0.025
    )
    const tail = gaps.find(
      (g) => g.start < last.end - 0.08 && g.end > last.end - 0.1 && g.start >= last.start + 0.035
    )
    const start = head ? Math.max(cue.start, head.end - 0.035) : cue.start
    const end = tail ? Math.min(cue.end, tail.start + 0.04) : cue.end
    return end - start > 0.09
      ? { ...cue, start: Math.max(0, +start.toFixed(3)), end: +end.toFixed(3) }
      : cue
  })
}

// A prompt can disambiguate a partial retry like "I'll bring the re... /
// retake / report today". Keep the unique prefix only on a word boundary.
function partial(prev, after, guide, gaps) {
  const words = prev?.words || []
  if (!guide || !after || words.length < 2) return
  for (let j = words.length - 1; j > 0; j--) {
    const prefix = words
      .slice(0, j)
      .map((w) => w.text)
      .join('')
      .trim()
    const tail = words
      .slice(j)
      .map((w) => w.text)
      .join('')
      .trim()
    const anchor = normal(prefix) + after.slice(0, 10)
    if (
      normal(prefix).length < 2 ||
      anchor.length < 7 ||
      !normal(tail).startsWith(after[0]) ||
      !guide.includes(anchor)
    )
      continue
    const p = words[j - 1],
      n = words[j]
    const gap = gaps.find(
      (g) =>
        g.start > p.end - 0.09 &&
        g.start < p.end + 0.17 &&
        g.end < Math.max(n.end + 0.03, n.start + 0.1) &&
        g.end - g.start > 0.1
    )
    if (!gap) continue
    return {
      prefix,
      tail,
      boundary: (gap.start + gap.end) / 2,
      words: words.slice(0, j),
      remaining: words.slice(j),
    }
  }
}
export function retries(input, { script = '', gaps = [], duration = Infinity, emit = () => {} } = {}) {
  const guide = normal(script)
  const cues = input.map((c) => ({ ...c })),
    decisions = [],
    unresolved = []
  let nextId = cues.reduce((n, c) => Math.max(n, c.id), 0) + 1
  for (let i = 1; i < cues.length; i++) {
    const marker = cues[i],
      token = normal(marker.text),
      drop = discard.test(token)
    if (!drop && !reset.test(token)) continue
    const prev = cues[i - 1],
      next = cues[i + 1]
    if (marker.start - prev.end > 3.5 || (!drop && (!next || next.start - marker.end > 4.5))) continue
    const after = normal(
      cues
        .slice(i + 1, i + 5)
        .map((c) => c.text)
        .join('')
    )
    let first = drop ? i - 1 : null,
      best = 0
    if (!drop) {
      let attempt = ''
      for (let j = i - 1; j >= Math.max(0, i - 4); j--) {
        if (
          marker.start - cues[j].start > 12 ||
          reset.test(normal(cues[j].text)) ||
          discard.test(normal(cues[j].text))
        )
          break
        attempt = normal(cues[j].text) + attempt
        const score = prefixScore(attempt, after)
        if (score >= 2 && score > best) {
          first = j
          best = score
        }
      }
    }
    if (first === null) {
      const split = partial(prev, after, guide, gaps)
      if (!split) {
        unresolved.push(marker.id)
        emit('story', 'warn', marker.start, '重录范围不明，保留待审 · ' + marker.text)
        continue
      }
      const boundary = +split.boundary.toFixed(3)
      const suffix = {
        id: nextId++,
        text: split.tail,
        start: boundary,
        end: prev.end,
        words: split.remaining,
      }
      Object.assign(prev, { text: split.prefix, end: boundary, words: split.words })
      cues.splice(i, 0, suffix)
      first = i
      i++
    }
    const a = cues[first],
      prior = cues[first - 1]
    if ((prior && prior.end > a.start + 0.001) || (next && next.start < marker.end - 0.001)) continue
    const start = prior ? Math.min(a.start, prior.end + Math.min(0.17, (a.start - prior.end) * 0.56)) : 0
    const end = Math.min(duration, Math.max(marker.end, (next?.start ?? marker.end + 0.15) - 0.15))
    const removed = cues.slice(first, i + 1).map((c) => c.id)
    const reason = (drop ? '口头弃用' : '重录口令') + ' · ' + a.text + ' … ' + marker.text
    decisions.push({
      type: 'retake',
      start: +start.toFixed(3),
      end: +end.toFixed(3),
      cue: a.id,
      marker: marker.id,
      removed,
      reason,
    })
    emit('story', 'retake', a.start, reason)
  }
  return { cues, decisions, unresolved }
}

// Align characters to a supplied script after excluding false starts. Only
// small, high-confidence substitutions are eligible for display corrections.
// Score never deletes speech. Keep numbers exactly as transcribed.
export function align(cues, script, decisions = []) {
  if (!script) return { edits: {}, score: null }
  const excluded = new Set(decisions.flatMap((d) => d.removed || [d.cue]))
  const chosen = cues.filter((c) => !excluded.has(c.id)),
    a = [],
    b = []
  for (const cue of chosen) {
    for (const [i, ch] of Array.from(cue.text).entries()) {
      const key = normal(ch)
      if (key) a.push({ key, ch, id: cue.id, i })
    }
  }
  for (const ch of script) {
    const key = normal(ch)
    if (key) b.push({ key, ch })
  }
  const n = a.length,
    m = b.length
  if (!n || !m) return { edits: {}, score: 0 }
  if ((n + 1) * (m + 1) > 16e6)
    throw Error(
      'Script alignment exceeds 16 million character pairs. Split the programme into shorter chapters.'
    )
  const trace = new Uint8Array((n + 1) * (m + 1))
  let prev = Int32Array.from({ length: m + 1 }, (_, i) => -2 * i),
    cur = new Int32Array(m + 1)
  for (let i = 1; i <= n; i++) {
    cur[0] = -2 * i
    for (let j = 1; j <= m; j++) {
      const match = prev[j - 1] + (a[i - 1].key === b[j - 1].key ? 3 : -1)
      const left = cur[j - 1] - 2,
        up = prev[j] - 2
      const score = Math.max(match, left, up)
      cur[j] = score
      trace[i * (m + 1) + j] = match === score ? 1 : up === score ? 2 : 3
    }
    ;[prev, cur] = [cur, prev]
  }
  let i = n,
    j = m,
    hits = 0
  const map = new Map()
  while (i > 0 && j > 0) {
    const d = trace[i * (m + 1) + j]
    if (d === 1) {
      const item = a[--i],
        ref = b[--j]
      if (item.key === ref.key) hits++
      if (!map.has(item.id)) map.set(item.id, [])
      map.get(item.id).push({ item, ref })
    } else if (d === 2) i--
    else j--
  }
  const score = +((2 * hits) / (m + n)).toFixed(4)
  const edits = {},
    guide = normal(script)
  if (score > 0.76)
    for (const cue of chosen) {
      const row = map.get(cue.id) || [],
        chars = Array.from(cue.text)
      const corrections = row.filter((p) => p.item.key !== p.ref.key)
      if (
        row.length !== normal(cue.text).length ||
        !corrections.length ||
        corrections.length > Math.floor(row.length / 4)
      )
        continue
      if (
        !corrections.every(
          (p) => /^[\p{Script=Han}]$/u.test(p.item.ch) && /^[\p{Script=Han}]$/u.test(p.ref.ch)
        )
      )
        continue
      for (const { item, ref } of corrections) chars[item.i] = ref.ch
      if (!guide.includes(normal(chars.join('')))) continue
      if (
        corrections.some(({ item, ref }) =>
          /[零一二三四五六七八九十百千万亿两不没无]/.test(item.ch + ref.ch)
        )
      )
        continue
      edits[cue.id] = chars.join('')
    }
  return { edits, score }
}
