// Editorial decisions never change the audio. Each card stays attached to
// an output cue ID, so a second edit naturally moves or removes that card.
export const layoutKinds = [
  'speaker',
  'label',
  'metric',
  'chapter',
  'question',
  'quote',
  'compare',
  'steps',
  'punch',
  'checklist',
  'flow',
  'duo',
  'switch',
  'stamp',
]
const strip = (t) => t.replace(/[。，、,;；!！\s.]+$/u, '').trim()
export const metric =
  /(?:[0-9]+(?:[.,][\d]+)?|[一二三四五六七八九十百千万两]{1,4})(?:小时|个月|分钟|天|秒|周|张|年|倍|次|种|步|万|个|%|％|元|块|分)/u
const ordinal =
  /^(?:第[一二三四五六七八九十\d]+[个步次种条点项章天]?|[①②③④⑤⑥⑦⑧⑨]|(?:first|second|third)\b)/iu
const question =
  /(?:[?？]$|凭什么|为什么|到底|如何|多少|怎么|怎样|什么是|什么适合|吗$|\b(?:why|how|what|when|where)\b)/iu
const contrast = /^(不过|可是|结果|然而|但|不代表|反而|却|而是|其实|并不|instead\b|but\b)/iu
const summary = /^(所以|最后|记住|总之|最终|重点|关键|一句话|结论|finally\b|remember\b)/iu
const action = /^(?:例如|举个例子|比如|先是|接下来|接着|然后|再看|for example\b|next\b)/iu
const en = /\b[A-Z][A-Za-z0-9.-]{1,18}\b/u
export function keyPhrase(text) {
  const explicit = text.match(/「([^」]{1,12})」|“([^”]{1,12})”|「([^」]+)」/u)
  const found =
    explicit?.slice(1).find(Boolean) ||
    text.match(metric)?.[0] ||
    text.match(ordinal)?.[0] ||
    text.match(en)?.[0]
  if (found) return found
  const stress = text.match(
    /(?:凭什么|为什么|怎么|不代表|不一定|没做出来|值得|想清楚|最[大重要]+|交给|每[天周月年]|马上|不需要|停下来|最[后初]|关键)/u
  )
  if (stress) return stress[0]
  const selected = text.match(
    /(?:要|叫做|叫|适合|负责|就是|必须|先|关键是|终于)([^，。！？、,!?\s]{2,7})[，。！？、,!?\s]*$/u
  )
  if (selected) return selected[1]
  const terms = strip(text)
    .split(/[，。！？、,!?\s]+/u)
    .filter(Boolean)
  if (terms.length > 1 && terms.at(-1).length <= 7) return terms.at(-1)
  return ''
}
const segmenter =
  typeof Intl.Segmenter === 'function' ? new Intl.Segmenter('zh', { granularity: 'word' }) : null
export function splitTitle(value, budget = 8, verbatim = false) {
  const title = (verbatim ? value.trim() : strip(value)).replace(/\s+/g, ' ')
  if (Array.from(title).length <= budget) return [title]
  const parts = title.split(/(?<=[，,、：:？！。])|\s+/u).filter(Boolean)
  if (parts.length > 1) {
    const joiner = /[a-zA-Z] /.test(title) ? ' ' : ''
    let best = 1
    for (let i = 1; i < parts.length; i++) {
      const distance = (n) => Math.abs(parts.slice(0, n).join(joiner).length - title.length * 0.5)
      if (distance(i) < distance(best)) best = i
    }
    const first = parts.slice(0, best).join(joiner)
    return [verbatim ? first : strip(first), parts.slice(best).join(joiner)].filter(Boolean)
  }
  if (!/\p{Script=Han}/u.test(title)) return [title]
  const words = segmenter
    ? [...segmenter.segment(title)].map((x) => x.segment)
    : title.match(/[a-zA-Z0-9._%]+|./gu) || []
  if (words.length <= 1) return [title]
  let best,
    score = -Infinity
  for (let i = 1; i < words.length; i++) {
    const a = words.slice(0, i).join(''),
      b = words.slice(i).join('')
    if (a.length < 2 || b.length < 2) continue
    let rank = -Math.abs(a.length - b.length) * 1.45
    if (
      /^(?:但是|不代表|不一定|到底|凭什么|怎么|为什么|如何|就能|真的|值得|才是|还得|正在|还是|原本|其实|需要|应该|让我|必须|更容易|是不是|越来越|能|得|才|都|也|在|要|到|没有|会|必须|交给|适合|中的|做对|自己|就)/u.test(
        b
      )
    )
      rank += 4.8
    if (/(?:的|和|把|在|到|很|都|就|让|是|越|我|你|得|还|想|不|没|要|能|可|应|会|做|里|既|越来)$/u.test(a))
      rank -= 6
    if (/^(?:的|了|着|过|于|地|得|么|来|们|中|正|里)/u.test(b)) rank -= 7
    if (/^(?:这件事|这条|这个|这些|那件事|但是|所以|如果|我|他|她|你|你也|听说)$/u.test(a)) rank -= 8
    if (
      /(?:事情|问题|内容|结果|时候|判断|任务|自己|感觉|之前|以后|之前|到底|了吗|是不是|代表|凭什么|为什么|如何)$/u.test(
        a
      )
    )
      rank += 2
    if (rank > score) {
      best = [a, b]
      score = rank
    }
  }
  return best || [title]
}

const pairText = (text) =>
  strip(text)
    .split(/ +|、|，|,/)
    .filter(Boolean)
const cleanPrefix = (text) =>
  strip(text).replace(/^(?:所以|然后|不过|例如|比如|其实|举个例子|接下来|结果|但是|那么|但)(?=.{4})/u, '')
const paired = (a, b) => !!(a && b && b.start - a.end < 0.7 && b.start >= a.start)
function chapterLine(cue, next, after) {
  const title = strip(cue.text),
    order = title.match(ordinal)?.[0]
  if (!order) return
  const rest = title.slice(order.length).replace(/^[，、, ]+/, '')
  if (rest && !/^[一二三四五六七八九十百千万\d]/u.test(rest) && !title.match(/^第一[束眼印象时间]/u))
    return { title: order, lines: [rest], seconds: Math.min(3.3, Math.max(1.5, cue.end - cue.start)) }
  if (
    !rest &&
    next &&
    next.start - cue.end < 1.2 &&
    paired(next, after) &&
    contrast.test(after.text) &&
    next.text.length < 15 &&
    after.text.length < 16
  )
    return { title: order, lines: [strip(next.text), strip(after.text)], hold: 3 }
  if (!rest && next && next.start - cue.end < 1.2)
    return {
      title: order,
      lines: [strip(next.text)],
      seconds: Math.min(3.3, Math.max(1.55, next.end - cue.start)),
    }
}
function suggestion(cue, i, cues, until) {
  const title = strip(cue.text),
    size = Array.from(title).length
  if (!size || size > 42) return
  const next = cues[i + 1],
    before = cues[i - 1],
    n = title.match(metric)?.[0]
  const after = cues[i + 2]
  const chapter = chapterLine(cue, next, after)
  if (chapter) return { kind: 'chapter', ...chapter }
  if (i === 0)
    return { kind: 'label', title: cleanPrefix(title), seconds: Math.min(2.45, cue.end - cue.start + 0.05) }
  if (i === cues.length - 1 && size <= 30)
    return { kind: 'punch', title: cleanPrefix(title), seconds: Math.max(1.4, cue.end - cue.start + 0.37) }
  if (cue.start < until - 0.07 || cue.end - cue.start < 0.43) return
  const pair = pairText(cleanPrefix(title))
  if (
    /^(?:例如|比如|如果)/u.test(title) &&
    paired(cue, next) &&
    paired(next, after) &&
    /^(?:更|就|才|也|会|可以|能)/u.test(after.text) &&
    next.text.length < 16 &&
    after.text.length < 16
  )
    return {
      kind: 'checklist',
      title: '',
      lines: [cleanPrefix(title), strip(next.text), strip(after.text)],
      hold: 3,
    }
  if (
    pair.length === 2 &&
    pair.every((x) => x.length > 1 && x.length <= 7) &&
    paired(cue, next) &&
    paired(next, after) &&
    /^(?:就|再|从|才|然后|就能)/u.test(after.text)
  )
    return { kind: 'flow', title: strip(next.text), lines: [...pair, cleanPrefix(after.text)], hold: 3 }
  if (/(?:开关|开启|关闭|打开|关掉|启用|自动化|自动托管|自动模式)/u.test(title) && title.length < 20)
    return {
      kind: 'switch',
      title,
      lines: [
        title.match(/(?:全自动托管|自动托管|自动化|自动模式|开启|关闭|打开|关掉|启用)/u)?.[0] || title,
      ],
    }
  if (
    paired(cue, next) &&
    next.text.length <= 14 &&
    /^(?:我|我们|你|自己|团队|公司)(?:自己)?(?:来|负责|做|执行)$/u.test(next.text) &&
    paired(next, after) &&
    paired(after, cues[i + 3]) &&
    /^(?:交给|由|让)/u.test(cues[i + 3].text)
  )
    return {
      kind: 'duo',
      title: '分工',
      lines: [strip(next.text) + '：' + title, strip(cues[i + 3].text) + '：' + strip(after.text)],
      hold: 4,
    }
  if (
    /^(?:结果|但是|但)?[^，。！？]{1,12}(?:没做出来|没做到|失败了|没有实现|不成立|取消了)$/u.test(title) &&
    before &&
    before.text.length <= 15
  )
    return { kind: 'stamp', title: cleanPrefix(title) }

  if (cue.start < until + 0.42 && !n && !question.test(title)) return
  if (
    pair.length > 1 &&
    pair.length <= 3 &&
    pair.every((p) => p.length >= 2 && p.length <= 8) &&
    (/[、 ]/u.test(title) || /^(?:比如|例如|包括|可以)/u.test(title)) &&
    /[\u4e00-\u9fff]/u.test(title)
  )
    return { kind: pair.every((x) => x.endsWith('一下')) ? 'flow' : 'steps', title, lines: pair }
  if (n && size <= 25) {
    const teaser = title.match(/[一二三四五六七八九十\d]+(?:个|种|条|步)[\u4e00-\u9fff]{1,3}$/u)
    if (teaser && i > 1)
      return { kind: 'metric', title: teaser[0], lines: [title.slice(0, -teaser[0].length)] }
    return { kind: 'metric', title: n, lines: [title], seconds: Math.min(2.9, cue.end - cue.start + 0.12) }
  }
  if (question.test(title) && size <= 28) return { kind: 'question', title: cleanPrefix(title) }
  if (
    contrast.test(title) &&
    size <= 19 &&
    paired(before, cue) &&
    before.text.length <= 15 &&
    !ordinal.test(before.text) &&
    !/(?:事情|的话|才|才能|不如|还是|所以|之后|因为|如果|你看|这种|后来|的)$/u.test(title) &&
    !/^(?:结果|所以|但是|但|比如).{0,4}$/u.test(title) &&
    !/(?:就是|其实|结果|变成)$/u.test(title)
  )
    return { kind: 'compare', title, lines: [cleanPrefix(before.text), cleanPrefix(title)] }
  if (summary.test(title) && size >= 7 && size <= 25) return { kind: 'quote', title: cleanPrefix(title) }
  if (
    /^(?:我|我们|他|你|它)?(?:全|都)?(?:交给|负责|选择|决定|轮到|需要|必须)/u.test(title) &&
    size >= 3 &&
    size < 13 &&
    cue.start - until > 1.1
  )
    return { kind: 'label', title }
  if (
    (action.test(title) || cue.start - until > 4.3) &&
    size >= 5 &&
    size <= 20 &&
    !/^(?:结果|比如|但是|所以|最后).{0,4}$/u.test(title) &&
    !/(?:的|把|变成|结果|就是|例如|比如|出来|意思|接下来)$/u.test(title)
  )
    return { kind: 'label', title: cleanPrefix(title) }
}
// A change of shot can cover a removed pause. Prefer a cut under a
// full-screen title, then hold a composition long enough to see the speaker.
export function closeShots(edit, fps, scenes) {
  const candidates = [...edit.spans.slice(1).map((s) => s.at)]
  for (const m of scenes) {
    if (['compare', 'steps', 'question', 'quote', 'chapter'].includes(m.kind))
      candidates.push(Math.round((m.start + (m.end - m.start) * 0.5) * fps))
  }
  candidates.push(
    ...edit.captions
      .filter((c) => /^(?:所以|总之|然后|你看|我|接下来|但是|可是|最后|如果)/u.test(c.text))
      .map((c) => Math.round(c.start * fps))
  )
  candidates.sort((a, b) => a - b)
  const shots = []
  let at = 0,
    zoom = true
  for (const frame of new Set(candidates)) {
    const sec = (frame - at) / fps
    if (sec < 3.8 || edit.frames - frame < fps * 2.2) continue
    if (edit.layers?.some((c) => c.track[0] === 'v' && frame >= c.at && frame < c.at + c.frames)) continue
    if (zoom) shots.push({ at, frames: frame - at, zoom: 1.115 })
    zoom = !zoom
    at = frame
  }
  if (zoom && at && edit.frames > at) shots.push({ at, frames: edit.frames - at, zoom: 1.115 })
  return shots.filter(
    (s) => !edit.layers?.some((l) => l.track[0] === 'v' && l.at < s.at + s.frames && l.at + l.frames > s.at)
  )
}
export const calendarNumber = (title) => title.match(/^(\d+(?:\.\d+)?)(天|日|days?)$/iu)
// Cut directly between adjacent panels. Fade only when entering or leaving
// the underlying shot, preserving the timing of inner animations and SFX.
const panels = new Set([
  'chapter',
  'question',
  'quote',
  'compare',
  'steps',
  'checklist',
  'flow',
  'duo',
  'switch',
])
const isPanel = (card) => panels.has(card.kind) || (card.kind === 'metric' && calendarNumber(card.title))
function joinPanels(cards, layers, fps) {
  const covers = (layers || []).filter(
    (clip) => clip.track[0] === 'v' && (!clip.fit || clip.fit === 'cover') && (clip.opacity ?? 1) === 1
  )
  const adjacent = (gap) => gap >= -1e-7 && gap <= 1 / fps + 0.0005
  for (const [i, card] of cards.entries()) {
    if (!isPanel(card)) continue
    const prev = cards[i - 1]
    if (prev && isPanel(prev) && adjacent(card.start - prev.end)) {
      prev.solidUntil = card.start
      card.solidFrom = card.start
    }
    for (const clip of covers) {
      const start = clip.at / fps,
        end = (clip.at + clip.frames) / fps
      if (adjacent(card.start - end) && (!prev || end >= prev.end)) card.solidFrom = end
      if (adjacent(start - card.end) && (!cards[i + 1] || start <= cards[i + 1].start))
        card.solidUntil = start
    }
  }
}
export function storyboard(edit, opts = {}, meta = {}) {
  const { captions: cues, duration } = edit
  const override = new Map((opts.art || []).map((card) => [card.cue, card]))
  if (override.size !== (opts.art?.length || 0)) throw Error('每句字幕只能指定一种动效')
  const scenes = [],
    sounds = []
  const style = opts.style ?? (override.size ? 'studio' : 'plain')
  const titles = style === 'studio'
  let until = -20,
    previous = ''
  const [n, d = 1] = String(edit.rate || '30/1')
      .split('/')
      .map(Number),
    fps = n / d
  const covered = (a, b) =>
    edit.layers?.some((c) => c.track[0] === 'v' && c.at < b * fps && c.at + c.frames > a * fps)
  for (const [i, cue] of cues.entries()) {
    const preset = override.get(cue.id)
    if (!titles) continue
    const prior = scenes.at(-1)
    if (!preset && prior?.hold && cue.start < prior.end - 0.03) continue
    const choice = preset || suggestion(cue, i, cues, until)
    if (!choice) continue
    const start = cue.start
    if (choice.kind === 'speaker') {
      if (prior && prior.end > start) prior.end = start
      until = cue.end
      continue
    }
    let kind = choice.kind
    if (kind === previous && !preset && kind !== 'chapter' && kind !== 'metric')
      kind = kind === 'label' ? 'quote' : 'label'
    const title = choice.title ?? strip(cue.text)
    const group = cues.slice(i, i + (choice.hold || 1))
    const autoEnd = choice.hold
      ? Math.min(start + 8, group.at(-1).end + 0.1, cues[i + group.length]?.start ?? duration)
      : start + Math.min(3.15, Math.max(1.26, cue.end - start + 0.15))
    const end = Math.min(duration, choice.seconds ? start + choice.seconds : autoEnd)
    if (end - start < 0.39 || (!preset && covered(start, end))) continue
    const last = scenes.at(-1)
    if (last && last.end > start) last.end = start
    const lineList = choice.lines?.length
      ? choice.lines
      : kind === 'compare' || kind === 'duo'
        ? [cues[i - 1]?.text || '', title]
        : ['steps', 'flow', 'checklist'].includes(kind)
          ? group.length > 1
            ? group.map((x) => strip(x.text))
            : pairText(title)
          : []
    const lines = lineList.slice(0, 3)
    const timing = lines.map((_, k) => {
      const j = kind === 'duo' ? k * 2 : kind === 'chapter' ? k + 1 : k
      const value = group[j]?.start ?? start + 0.17 * k
      return +(Math.min(end - 0.2, Math.max(start, value)) - start).toFixed(3)
    })
    const highlight = choice.highlight || keyPhrase(cue.text)
    if (choice.highlight && !cue.text.includes(choice.highlight) && !title.includes(choice.highlight))
      throw Error('强调词在对应字幕和标题中都不存在')
    scenes.push({
      cue: cue.id,
      kind,
      start,
      end: +end.toFixed(3),
      title,
      lines,
      highlight,
      ...(choice.hold || (choice.seconds && preset) ? { hold: group.length, timing } : {}),
    })
    previous = kind
    until = end
  }
  const cards = scenes.filter((m) => m.end - m.start >= 0.33)
  joinPanels(cards, edit.layers, fps)
  // Avoid adding a second bed when the user already placed music.
  const music = opts.music ?? (titles && !edit.layers?.some((l) => l.track === 'a2') ? 'soul' : 'off')
  if (opts.sfx !== false && titles) {
    for (const m of cards) {
      const type =
        {
          chapter: 'sweep',
          metric: 'chime',
          punch: 'stamp',
          compare: 'stamp',
          question: 'sweep',
          steps: 'tap',
          switch: 'tap',
          flow: 'tap',
          duo: 'sweep',
          stamp: 'stamp',
          checklist: 'key',
        }[m.kind] || 'tap'
      const delay =
        m.kind === 'switch'
          ? Math.min(0.63, (m.end - m.start) * 0.44)
          : m.kind === 'stamp'
            ? Math.min(0.46, (m.end - m.start) * 0.35)
            : 0.12
      sounds.push({ time: +(m.start + delay).toFixed(3), type, gain: type === 'tap' ? 1.04 : 0.79 })
      if (['steps', 'flow', 'checklist', 'duo', 'chapter'].includes(m.kind))
        for (let i = 1; i < m.lines.length; i++) {
          const time = +(m.start + 0.085 + (m.timing?.[i] ?? i * 0.17)).toFixed(3)
          if (time < m.end - 0.02) sounds.push({ time, type: 'key', gain: 0.72 })
        }
    }
  }
  const voice = opts.voice ?? (titles ? 'studio' : 'keep')
  if (style === 'plain' && music === 'off' && voice === 'keep' && !cards.length) return
  if ((style !== 'plain' || music !== 'off' || cards.length) && duration > 1200)
    throw Error('图文或配乐模式单次支持 20 分钟以内的成片')
  const shots =
    titles && opts.camera !== 'fixed' && meta.height > meta.width && duration >= 8 && cues.length >= 4
      ? closeShots(edit, fps, cards)
      : []
  return { schema: 1, duration, style, music, voice, scenes: cards, sounds, shots }
}
