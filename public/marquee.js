import { capturePart, fit, intersect, monitorBox, rect } from './capture.js'
import {
  cueKeys,
  cueReference,
  referenceKey,
  references,
  maxRefs,
  maxCaptures,
  visibleFrame,
} from './references.js'
import { itemAt } from './multitrack.js'
import { drawTitles, titleState } from './graphics.js'

const $ = (id) => document.getElementById(id)
const bounds = (node) => node?.getBoundingClientRect()
const viewport = () => rect(0, 0, innerWidth, innerHeight)
export function dragRect(a, b) {
  const x = Math.min(a.x, b.x),
    y = Math.min(a.y, b.y)
  return rect(x, y, Math.max(1, Math.abs(b.x - a.x)), Math.max(1, Math.abs(b.y - a.y)))
}
export function hitKeys(box, candidates) {
  const keys = new Set()
  for (const item of candidates) if (intersect(box, item.box)) for (const key of item.keys) keys.add(key)
  return [...keys]
}
// Ask the same renderer used by the monitor and export for the bounds of
// visible words. Titles can move and can refer to an earlier caption.
export function titleTargets(output, time, frame, fps, canvas) {
  const state = titleState(output, time)
  const layout = []
  if (!state.cue && !state.scene) return layout
  const scale = Math.min(1, 1280 / Math.max(frame.width, frame.height))
  canvas.width = Math.max(1, Math.round(frame.width * scale))
  canvas.height = Math.max(1, Math.round(frame.height * scale))
  const sx = frame.width / canvas.width,
    sy = frame.height / canvas.height
  const sources = new Map()
  for (const cue of output.captions) {
    if (cue.id !== state.scene?.cue && cue.id !== state.cue?.id) continue
    const stamp = cue.id === state.cue?.id ? state.cue.start : state.scene.start
    const previous = sources.get(cue.id)
    if (!previous || Math.abs(previous.start - stamp) > Math.abs(cue.start - stamp))
      sources.set(cue.id, cue)
  }
  drawTitles(
    canvas.getContext('2d'),
    time,
    canvas.width,
    canvas.height,
    output,
    state,
    (id, x, y, w, h) => {
      const cue = sources.get(id)
      if (!cue) return
      const box = intersect(frame, rect(frame.left + x * sx, frame.top + y * sy, w * sx, h * sy))
      if (box) layout.push({ box, keys: [referenceKey(cueReference(cue, fps))] })
    }
  )
  return layout
}
// Only visible pictures are related to a crop. An active audio track elsewhere
// on the timeline does not become editable by selecting a picture.
export function frameKeys(context, at, crop, frame, caption, rows, titles) {
  const { view, asset, state, output } = context
  if (asset) return ['asset/' + asset]
  if (view === 'source') {
    const shot = state.analysis.reel?.shots?.find((t) => at >= t.pos && at < t.pos + t.count)
    const sourceKeys = ['asset/' + (shot?.asset || 'main')]
    const time = at / state.analysis.meta.fps
    const cue = state.analysis.cues?.find((c) => time >= c.start && time < c.end)
    if (cue && intersect(crop, caption)) sourceKeys.push(...cueKeys(cue.id, rows || references(context)))
    return sourceKeys
  }
  const keys = []
  const index = output?.spans?.findIndex((s) => s.at <= at && at < s.at + s.to - s.from) ?? -1
  if (index >= 0) keys.push('clip/' + (output.spans[index].id || 's' + index))
  for (const layer of output?.layers || []) {
    if (
      !['v2', 'v3'].includes(layer.track) ||
      layer.opacity === 0 ||
      at < layer.at ||
      at >= layer.at + layer.frames
    )
      continue
    const item = state.assets?.find((x) => x.id === layer.asset)
    const source = itemAt(item, layer.revision)
    let box = frame
    if (layer.fit === 'pip') {
      const s = layer.scale ?? 0.36
      const size = fit(rect(0, 0, frame.width * s, frame.height * s), source?.width, source?.height)
      box = rect(
        frame.left + (frame.width - size.width) * (layer.x ?? 0.96),
        frame.top + (frame.height - size.height) * (layer.y ?? 0.08),
        size.width,
        size.height
      )
    } else if (layer.fit === 'contain') box = fit(frame, source?.width, source?.height)
    if (intersect(crop, box)) keys.push('clip/' + layer.id)
  }
  const fps = state.analysis.meta.fps
  if (titles) return [...new Set([...keys, ...hitKeys(crop, titles)])]
  const cue = output?.captions?.find((c) => c.start <= at / fps && at / fps < c.end)
  if (cue) {
    const burned = ['studio', 'captions'].includes(output.storyboard?.style) || state.published?.burn
    const band = caption?.height
      ? caption
      : burned
        ? rect(
            frame.left + frame.width * 0.06,
            frame.top + frame.height * 0.69,
            frame.width * 0.88,
            frame.height * 0.22
          )
        : null
    if (intersect(crop, band)) keys.push(referenceKey(cueReference(cue, fps)))
  }
  return keys
}
function collect(context) {
  const targets = [],
    unlinked = []
  const index = references(context)
  const available = new Set(index.map((x) => x.key))
  const screen = monitorBox(context.asset)
  const restrict = viewport()
  const fullscreen = document.fullscreenElement
  function visible(node) {
    if (!node || (fullscreen && !fullscreen.contains(node))) return null
    let result = intersect(bounds(node), restrict)
    if (!result) return null
    const scroll = node.closest('.scroll,#rail')
    if (scroll) result = intersect(result, bounds(scroll))
    return result
  }
  function add(node, keys, box = visible(node)) {
    if (!box) return
    keys = keys.filter((key) => available.has(key))
    if (keys.length) targets.push({ box, keys })
    else if (node.closest('.review')) unlinked.push(box)
  }
  for (const card of document.querySelectorAll('#bank [data-asset]'))
    add(card, ['asset/' + card.dataset.asset])
  for (const node of document.querySelectorAll('#tracks [data-ref]')) add(node, [node.dataset.ref])
  if (context.view === 'source') {
    const reel = context.state.analysis.reel?.shots
    for (const id of ['shots', 'audio', 'samples']) {
      const lane = $(id),
        full = bounds(lane),
        range = visible(lane)
      if (!reel?.length) add(lane, ['asset/main'])
      else if (range) {
        const unit = full.width / (context.state.analysis.meta.duration * context.state.analysis.meta.fps)
        for (const take of reel)
          add(
            lane,
            ['asset/' + (take.asset || 'main')],
            intersect(range, rect(full.left + take.pos * unit, full.top, take.count * unit, full.height))
          )
      }
    }
    const cues = context.state.analysis.cues || []
    for (const [i, node] of [...$('subs').querySelectorAll('.sub')].entries()) {
      if (cues[i] && visible(node)) add(node, cueKeys(cues[i].id, index))
    }
  } else {
    const audio = visible($('audio'))
    if (audio) {
      const lane = bounds($('audio'))
      for (const [i, span] of (context.output?.spans || []).entries()) {
        const unit = lane.width / context.output.frames
        const piece = rect(lane.left + unit * span.at, lane.top, unit * (span.to - span.from), lane.height)
        add($('audio'), ['clip/' + (span.id || 's' + i)], intersect(piece, audio))
      }
    }
  }
  const inspector = $('inspector')
  for (const node of inspector.children) add(node, [inspector.dataset.ref])
  for (const row of document.querySelectorAll('#textList [data-cue]')) {
    const box = visible(row)
    if (box) add(row, cueKeys(Number(row.dataset.cue), index), box)
  }
  for (const row of document.querySelectorAll('#changes .proposal, #log .event, #crew .member'))
    add(row, [row.dataset.ref])
  for (const row of document.querySelectorAll(
    '.review .tabs,.review .help,#status,#changes > p,#custom,#records > summary,#textList > p'
  ))
    if (row.textContent.trim()) add(row, [])
  if (context.asset) {
    add($('assetTop'), ['asset/' + context.asset])
    for (const node of $('assetBody').querySelectorAll('audio')) add(node, ['asset/' + context.asset])
  }
  const review = document.querySelector('.review')
  const reviewArea = visible(review)
  const caption = $('caption').textContent ? bounds($('caption')) : null
  let titles
  const areas = [
    ['review', review],
    ['bin', document.querySelector('.bin')],
    ['timeline', document.querySelector('.timeline')],
  ]
  return (box, click = false) => {
    const keys = new Set(hitKeys(box, targets))
    const parts = []
    const crop = intersect(box, screen)
    if (crop && (click || (crop.width >= 4 && crop.height >= 4))) {
      const area = context.asset ? 'asset' : context.view
      const player = context.asset ? $('assetBody').querySelector('video,audio') : null
      const time = context.asset ? player?.currentTime : context.time
      const at =
        time == null
          ? undefined
          : visibleFrame(
              time,
              context.state.analysis.meta.fps,
              area === 'cut'
                ? context.output.frames
                : area === 'source'
                  ? context.state.analysis.meta.frames
                  : undefined
            )
      const region = click ? intersect(screen, restrict) : crop
      parts.push({ area, crop: region, basis: screen, at, frame: true })
      if (
        area === 'cut' &&
        ['studio', 'captions'].includes(context.output.storyboard?.style) &&
        Array.isArray(context.output.storyboard.scenes)
      ) {
        titles ??= titleTargets(
          context.output,
          at / context.state.analysis.meta.fps,
          screen,
          context.state.analysis.meta.fps,
          document.createElement('canvas')
        )
      }
      for (const key of frameKeys(context, at, region, screen, caption, index, titles))
        if (available.has(key)) keys.add(key)
    }
    const side = intersect(box, reviewArea)
    if (side && side.width >= 4 && side.height >= 4 && unlinked.some((r) => intersect(side, r))) {
      parts.push({ area: 'review', root: review, basis: bounds(review), crop: side })
    }
    if (!keys.size && !parts.length && !click && box.width >= 4 && box.height >= 4) {
      const root = areas.find(([, node]) => {
        const r = visible(node)
        return r && box.left >= r.left && box.right <= r.right && box.top >= r.top && box.bottom <= r.bottom
      })
      parts.push({
        area: root?.[0] || 'editor',
        root: root?.[1],
        basis: root ? bounds(root[1]) : restrict,
        crop: box,
      })
    }
    return { keys: [...keys], parts, targets }
  }
}

function place(node, box) {
  Object.assign(node.style, {
    left: box.left + 'px',
    top: box.top + 'px',
    width: box.width + 'px',
    height: box.height + 'px',
  })
}
function feedback() {
  const root = document.createElement('div')
  root.dataset.marquee = ''
  root.setAttribute('aria-hidden', 'true')
  root.innerHTML =
    '<div class="marqueeHits"></div><div class="marqueeBox"></div><div class="marqueeCount"></div>'
  const [hits, outline, count] = root.children
  ;(document.fullscreenElement || document.body).append(root)
  let previous
  return {
    remove: () => root.remove(),
    draw(box, plan, extend) {
      place(outline, box)
      const current = plan.keys.join(' ')
      if (previous !== current) {
        previous = current
        hits.replaceChildren()
        const keys = new Set(plan.keys)
        for (const entry of plan.targets)
          if (entry.keys.some((key) => keys.has(key))) {
            const item = document.createElement('i')
            place(item, entry.box)
            hits.append(item)
          }
      }
      count.textContent =
        (extend ? '加选 · ' : '') +
          [
            plan.keys.length ? plan.keys.length + ' 项引用' : '',
            plan.parts.length ? plan.parts.length + ' 张截图' : '',
          ]
            .filter(Boolean)
            .join('  +  ') || '拖动框选'
      count.classList.toggle(
        'over',
        plan.keys.length + plan.parts.length > maxRefs || plan.parts.length > maxCaptures
      )
      count.style.left = Math.max(5, Math.min(box.left, innerWidth - count.offsetWidth - 6)) + 'px'
      count.style.top = (box.top >= 35 ? box.top - 31 : Math.min(innerHeight - 30, box.bottom + 6)) + 'px'
    },
  }
}

export function installMarquee({ read, chat, toast, tapTrack }) {
  const button = $('boxPick')
  let armed = false,
    gesture,
    suppress = false
  function arm(on) {
    armed = on
    button.setAttribute('aria-pressed', String(on))
    document.body.classList.toggle('boxArmed', on)
  }
  button.onclick = () => arm(!armed)
  const stop = (e) => {
    if (e.cancelable) e.preventDefault()
    e.stopImmediatePropagation()
  }
  const finish = () => {
    if (!gesture) return
    const action = gesture
    gesture = undefined
    action.ui?.remove()
    if (action.node.hasPointerCapture?.(action.id)) action.node.releasePointerCapture(action.id)
    document.body.classList.remove('boxDragging')
    if (action.forced || action.ui) {
      suppress = true
      setTimeout(() => {
        suppress = false
      }, 0)
      arm(false)
    }
  }
  const cancel = () => {
    finish()
    arm(false)
  }
  window.addEventListener(
    'keydown',
    (e) => {
      if (e.key === 'Escape' && (gesture || armed)) {
        stop(e)
        cancel()
        return
      }
      if (e.isComposing || e.target.closest('input,textarea,select,dialog,[contenteditable]')) return
      if (
        e.code === 'KeyR' &&
        !e.repeat &&
        !(e.altKey || e.metaKey || e.ctrlKey || e.shiftKey) &&
        !read().blocked
      ) {
        stop(e)
        arm(!armed)
      }
    },
    true
  )
  window.addEventListener(
    'click',
    (e) => {
      if (suppress && e.detail) {
        suppress = false
        stop(e)
      }
    },
    true
  )
  window.addEventListener(
    'pointerdown',
    (e) => {
      if (
        e.button !== 0 ||
        !e.isPrimary ||
        gesture ||
        e.target.closest('#boxPick,dialog,[popover],#projectMenu')
      )
        return
      const node = e.target,
        forced = armed || e.altKey
      const track = node.closest('#tracks') && !node.closest('#ruler,#audio,[data-ref],.clip,.sub,#needle')
      if (!forced) {
        if (
          e.pointerType === 'touch' ||
          node.closest(
            'a,button,input,textarea,select,label,summary,audio,[contenteditable],[role=button],.assetCard'
          )
        )
          return
        if (!track && !node.closest('#screen,.bin,.review,.timeline .labels')) return
        if (node.matches('#assetBody video') && e.clientY > bounds(node).bottom - 52) return
      }
      const data = read()
      if (data.blocked || !data.state.analysis) {
        if (armed) {
          stop(e)
          cancel()
          toast('请先回到可编辑的项目')
        }
        return
      }
      if (forced || track) stop(e)
      const extend = chat.isMultiple() || e.shiftKey || e.metaKey || e.ctrlKey
      gesture = {
        id: e.pointerId,
        node,
        forced,
        extend,
        track,
        start: { x: e.clientX, y: e.clientY },
        data,
        group: chat.selectionId(),
      }
      if (forced) node.setPointerCapture(e.pointerId)
    },
    true
  )
  function motion(e) {
    const g = gesture
    if (!g || e.pointerId !== g.id) return
    const end = { x: e.clientX, y: e.clientY }
    const click = !g.ui && Math.hypot(end.x - g.start.x, end.y - g.start.y) < 5
    if (click && e.type !== 'pointerup') return
    if (click && !g.forced) {
      finish()
      if (g.track) tapTrack?.(end.x)
      return
    }
    stop(e)
    const data = read()
    if (
      data.blocked ||
      data.state !== g.data.state ||
      g.data.draft !== data.draft ||
      data.view !== g.data.view ||
      data.asset !== g.data.asset ||
      chat.selectionId() !== g.group
    ) {
      cancel()
      toast('画面或选区发生变化，请重新框选')
      return
    }
    if (!g.ui) {
      document.body.classList.add('boxDragging')
      getSelection()?.removeAllRanges()
      if (e.type !== 'pointerup') g.node.setPointerCapture(g.id)
      g.ui = feedback()
    }
    const box = intersect(dragRect(g.start, end), viewport())
    if (!box) return cancel()
    if (!g.frozen && intersect(box, bounds($('screen')))) {
      $('movie').pause()
      $('assetBody').querySelector('video,audio')?.pause()
      g.frozen = true
      g.plan = null
    }
    g.plan ||= collect(data)
    const plan = g.plan(box, click)
    if (e.type !== 'pointerup') return g.ui.draw(box, plan, g.extend)
    finish()
    try {
      if (!plan.keys.length && !plan.parts.length) {
        if (!click) toast('请框住片段、素材或更大的画面区域')
        return
      }
      const shots = plan.parts.map((part) => capturePart(part, data))
      chat.region(plan.keys, shots, g.extend)
    } catch (err) {
      toast(err.name === 'SecurityError' ? '无法读取这部分画面，请换用本地素材' : err.message)
    }
  }
  window.addEventListener('pointermove', motion, true)
  window.addEventListener('pointerup', motion, true)
  window.addEventListener(
    'pointercancel',
    (e) => {
      if (e.pointerId === gesture?.id) cancel()
    },
    true
  )
  window.addEventListener(
    'lostpointercapture',
    (e) => {
      if (e.pointerId === gesture?.id) cancel()
    },
    true
  )
  window.addEventListener('blur', cancel)
  window.addEventListener('resize', cancel)
  document.addEventListener(
    'scroll',
    () => {
      if (gesture?.ui) cancel()
    },
    true
  )
  document.addEventListener(
    'dragstart',
    (e) => {
      if (gesture) stop(e)
    },
    true
  )
}
