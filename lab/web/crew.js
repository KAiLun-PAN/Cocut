import { assemblyPlan, swarmReplay, avoidInspector } from './swarm.js'

const carryMs = 1020
// A silent, independent playback surface leaves the editor's playhead untouched.
function replayFilm(p) {
  const stage = document.getElementById('stage')
  const player = stage.querySelector('video')
  if (!p.studio || !player?.paused) return
  const opening = stage.animate([{ visibility: 'hidden' }, { visibility: 'hidden' }], { duration: 1570 })
  const film = document.createElement('video')
  film.className = 'crewFilm'
  film.setAttribute('aria-hidden', 'true')
  film.muted = true
  film.playsInline = true
  const start = () => {
    if (!player.src || !player.isConnected) return
    film.src = player.src
    stage.append(film)
    film.preload = 'auto'
    if (!film.hidden) film.play().catch(() => film.remove())
  }
  film.hidden = true
  const timer = setTimeout(() => {
    film.hidden = false
    if (film.src) film.play().catch(() => film.remove())
  }, 1570)
  if (player.src) start()
  else player.addEventListener('loadedmetadata', start, { once: true })
  return () => {
    player.removeEventListener('loadedmetadata', start)
    clearTimeout(timer)
    opening.cancel()
    film.pause()
    film.removeAttribute('src')
    film.load()
    film.remove()
  }
}

// The submitted IDs take precedence over synthetic pieces created when a range
// is split. Undo merges those pieces, so retain just the previous inner range.
export function updatePlan(prior, p, changed) {
  const old = new Map(prior.clips.map((c) => [c.id, c]))
  const present = new Map(p.clips.map((c) => [c.id, c]))
  const contains = (whole, piece) =>
    whole.track === piece.track &&
    whole.frames > piece.frames &&
    whole.at <= piece.at &&
    whole.at + whole.frames >= piece.at + piece.frames
  const fragment = (whole, piece) =>
    contains(whole, piece) &&
    whole.asset === piece.asset &&
    (piece.from ?? 0) === (whole.from ?? 0) + piece.at - whole.at
  const ids = changed?.length ? new Set(changed) : null
  const cards = new Map(prior.assets.map((a) => [a.id, a]))
  const assets = p.assets
    .filter((a) => {
      const was = cards.get(a.id)
      return !was || was.revision !== a.revision || was.name !== a.name
    })
    .map((a) => a.id)
  const updates = []
  for (const c of p.clips) {
    const before = old.get(c.id)
    if (ids && !ids.has(c.id)) continue
    if (
      !before &&
      !ids &&
      prior.clips.some((whole) => {
        const center = present.get(whole.id)
        return center && contains(whole, center) && fragment(whole, c)
      })
    )
      continue
    const pickup = c.asset && (!before || c.asset !== before.asset || assets.includes(c.asset))
    if (!pickup && JSON.stringify(before) === JSON.stringify(c)) continue
    const merged =
      before && contains(c, before) && prior.clips.some((x) => !present.has(x.id) && fragment(c, x))
    const range = merged ? before : c
    updates.push({
      clip: c.id,
      track: c.track,
      actor: pickup
        ? { v1: '主剪', v2: '动效', v3: '动效', score: '配乐', a2: '音频', a3: '音频' }[c.track] || '选材'
        : '已更新',
      completed: true,
      at: range.at,
      start: range.at,
      end: range.at + range.frames,
      partial: !!merged,
      ...(pickup ? { pickup: c.asset } : {}),
    })
  }
  return { assets, updates }
}

const operatorFor = (c) =>
  ({ sub: '字幕', title: '图文', v1: '主剪', score: '配乐', camera: '镜头' })[c.track] ||
  (c.track.startsWith('a') ? '音频' : c.text ? '字幕' : '动效')

// Use the diff as the complete input. Frames outside it remain visible,
// including both sides of a clip created by a range-only edit.
export function revisionPlan(p, updates) {
  const byId = new Map(p.clips.map((c) => [c.id, c]))
  const clips = updates
    .filter((row) => !row.partial && byId.has(row.clip))
    .sort((a, b) => a.at - b.at)
    .map((row, i) => {
      const clip = byId.get(row.clip)
      const lift = 420 + i * 103
      const event = { ...row, actor: operatorFor(clip) }
      return { id: clip.id, clip, event, lift, delay: lift + 590 }
    })
  return { frames: p.frames, assets: [], clips, end: (clips.at(-1)?.delay || 0) + 545 }
}

// Only a selection-bound report identifies a live worker. Render targets,
// pending reviews and the encoding head have separate status indicators.
export function reportedHands(rows) {
  return rows
    .filter((row) => row.selectionId && row.clip && row.track !== 'ruler' && !row.done && !row.review)
    .slice(0, 8)
}

export function crewOverlay(classic) {
  const { markPath } = classic
  const button = document.getElementById('crew')
  const label = button.querySelector('span')
  const layer = document.getElementById('hands')
  const scroll = document.getElementById('scroll')
  const reduced = matchMedia('(prefers-reduced-motion: reduce)')
  const arrows = new Map()
  const palette = ['#85c5ff', '#c6a6ff', '#70e3c3', '#ff9ebb', '#ffd58c', '#9edbea']
  let rows = [],
    p,
    ticker,
    closeFilm,
    swarm,
    animations = [],
    live = [],
    positions = [],
    busy = false,
    waitingForView = false,
    generation,
    settling,
    frameId
  const svg = '<svg viewBox="-2 -2 21 22" aria-hidden="true"><path d="' + markPath + '"/></svg>'
  button.querySelector('i').innerHTML = svg + svg
  function caption() {
    button.hidden = !p?.clips.length && !live.length
    button.disabled = busy || !!live.length || reduced.matches
    button.classList.toggle('running', !!ticker || busy || !!live.length)
    button.setAttribute('aria-pressed', String(!!ticker))
    label.textContent = settling
      ? '已更新'
      : busy
        ? '更新中'
        : live.length
          ? live.length === 1
            ? live[0].actor + ' · 处理中'
            : live.length + ' 项协作中'
          : ticker
            ? '停止回放'
            : '协作回放'
    button.title = live.length
      ? live.map((r) => r.actor + ' · ' + (r.label || '处理中')).join('\n')
      : ticker
        ? '从左向右搭建时间线 · 点击停止'
        : '按记录回放本版操作，不改变工程'
  }
  function pointer(color) {
    const el = document.createElement('div')
    el.className = 'agentHand'
    el.innerHTML = '<i></i>' + svg + '<span><b></b><em></em></span>'
    el.style.setProperty('--tone', color)
    layer.append(el)
    return { el, tag: el.querySelector('b') }
  }
  // A temporary, non-interactive copy travels in viewport coordinates. Source and
  // destination elements stay in place, including when the timeline is zoomed.
  function pickup(hand, row, x, y, width, height, duration) {
    const asset = [...document.querySelectorAll('#assets .asset')].find(
      (a) => a.dataset.assetId === row.pickup
    )
    const cover = asset?.querySelector('.cover')
    if (!cover) return false
    const bin = document.getElementById('assets').getBoundingClientRect()
    const box = cover.getBoundingClientRect()
    if (!box.width || box.bottom <= bin.top || box.top >= bin.bottom) return false
    const sx = box.left + box.width * 0.41
    const sy = (Math.max(bin.top, box.top) + Math.min(bin.bottom, box.bottom)) * 0.5
    const ghost = document.createElement('div')
    ghost.className = 'agentFlight'
    ghost.style.setProperty('--tone', hand.el.style.getPropertyValue('--tone'))
    const tile = document.createElement('div')
    tile.className = 'agentTile'
    const original = cover.querySelector('canvas,img')
    if (original) {
      const image = original.cloneNode(false)
      if (original.tagName === 'CANVAS') image.getContext('2d').drawImage(original, 0, 0)
      tile.append(image)
    }
    const name = document.createElement('div')
    name.textContent = asset.querySelector('label').textContent
    tile.append(name)
    const cursor = hand.el.cloneNode(true)
    cursor.style.transform = ''
    cursor.querySelector('.agentRange')?.remove()
    cursor.querySelector('span').style.transform = 'translate(14px,13px)'
    ghost.append(tile, cursor)
    hand.ghost = ghost
    document.body.append(ghost)
    const move = (x, y) => 'translate3d(' + x + 'px,' + y + 'px,0)'
    const curve = 'cubic-bezier(.35,0,.29,1)'
    const bow = (row.track.startsWith('a') ? 1 : -1) * Math.min(144, Math.max(45, (y - sy) * 0.14))
    const panel = document.querySelector('.inspector').getBoundingClientRect()
    const flight = ghost.animate(
      [
        { transform: move(-130, sy - 16) },
        { transform: move(sx, sy), opacity: 1, offset: 0.1 },
        { transform: move(sx, sy), opacity: 1, offset: 0.23 },
        ...Array.from({ length: 24 }, (_, i) => {
          const t = (i + 1) / 24
          const u = t * t * (3 - 2 * t)
          const px = sx + (x - sx) * u + bow * Math.sin(Math.PI * u)
          const py = sy + (y - sy) * u - 48 * Math.sin(2 * Math.PI * u)
          const pos = avoidInspector({ x: px, y: py }, panel)
          return {
            transform: move(Math.max(30, Math.min(innerWidth - 34, pos.x)), pos.y),
            opacity: 1,
            offset: 0.23 + 0.74 * t,
          }
        }),
        { transform: move(x, y), opacity: 1 },
      ],
      { duration, fill: 'forwards' }
    )
    const active = cover.animate(
      [
        { boxShadow: '0 0 0 0 transparent' },
        {
          boxShadow: '0 0 0 2px var(--pick), 0 0 16px color-mix(in srgb,var(--pick) 30%, transparent)',
          offset: 0.24,
        },
        { boxShadow: '0 0 0 0 transparent' },
      ],
      { duration: duration * 0.75 }
    )
    cover.style.setProperty('--pick', ghost.style.getPropertyValue('--tone'))
    const w = Math.max(88, Math.min(136, box.width))
    const start = 'translate(-36%,-116%) scale(.86) rotate(0deg)'
    const lifted = 'translate(-36%,-116%) scale(1.1) rotate(-7deg)'
    tile.style.width = w + 'px'
    tile.animate(
      [
        { visibility: 'hidden', transform: start },
        { visibility: 'hidden', transform: start, offset: 0.15, easing: curve },
        { visibility: 'visible', transform: start, offset: 0.151 },
        { transform: lifted, offset: 0.31 },
        { opacity: 1, transform: 'translate(-30%,-110%) rotate(2deg)', offset: 0.72, easing: curve },
        {
          visibility: 'visible',
          transform:
            'translate(-2px,-' +
            height * 0.38 +
            'px) scale(' +
            Math.min(2, width / w) +
            ',' +
            height / 78 +
            ')',
          offset: 0.94,
        },
        {
          visibility: 'hidden',
          transform:
            'translate(0,-' +
            height * 0.38 +
            'px) scale(' +
            Math.min(2, width / w) +
            ',' +
            height / 78 +
            ')',
        },
      ],
      { duration, fill: 'forwards' }
    )
    cursor
      .querySelector('svg')
      .animate([{ transform: 'scale(1)' }, { transform: 'scale(.76)' }, { transform: 'scale(1)' }], {
        delay: duration * 0.08,
        duration: 280,
      })
    hand.el.style.visibility = 'hidden'
    const finish = () => {
      hand.el.style.visibility = ''
      active.cancel()
      hand.ghost = null
      ghost.remove()
      hand.cancelPickup = null
    }
    hand.cancelPickup = () => {
      flight.cancel()
      finish()
    }
    flight.onfinish = finish
    return true
  }

  function paint(next, snap = false) {
    positions = next
    if (!next.length && !arrows.size) return
    const bounds = layer.getBoundingClientRect()
    const lanes = new Map([...scroll.querySelectorAll('.lane')].map((el) => [el.dataset.id || 'ruler', el]))
    const used = new Set(),
      labels = []
    for (const [index, row] of next.entries()) {
      const lane = lanes.get(row.track)
      if (!lane || !p) continue
      const rect = lane.getBoundingClientRect()
      const unit = rect.width / p.frames
      const left = lane.previousElementSibling.getBoundingClientRect().right - bounds.left
      const point = rect.left - bounds.left + (row.at + 0.5) * unit
      const x = row.track === 'ruler' ? Math.max(left, Math.min(bounds.width - 18, point)) : point
      const y = rect.top - bounds.top + rect.height * 0.38
      if (x < left - 1 || x > bounds.width || y < 0 || y > bounds.height - 3) continue
      const key = row.selectionId ? row.selectionId + '/' + row.actor : row.track + '/' + row.actor
      used.add(key)
      let hand = arrows.get(key)
      if (!hand) {
        hand = pointer(palette[index % palette.length])
        arrows.set(key, hand)
      }
      const trackTone = p.tracks.find((t) => t.id === row.track)?.color
      if (trackTone) hand.el.style.setProperty('--tone', trackTone)
      const { el, tag } = hand
      el.classList.toggle('result', !!row.completed && !row.pickup)
      el.querySelector('em').hidden = true
      const action = [row.clip, row.operation, row.label].join('/')
      const started = action !== hand.action
      hand.action = action
      const name = row.actor.slice(0, 12)
      if (tag.textContent !== name) tag.textContent = name
      const width = tag.parentElement.offsetWidth
      let tx = x + 15 + width > bounds.width ? -width - 5 : 14,
        ty = y + 36 > bounds.height ? -21 : 12
      for (const box of labels)
        if (Math.abs(y + ty - box.y) < 21 && x + tx < box.x + box.w + 4 && x + tx + width > box.x - 4)
          ty = ty === 12 && y > 23 ? -21 : Math.min(bounds.height - y - 21, box.y - y + 22)
      tx = Math.max(-x, Math.min(tx, bounds.width - x - width - 3))
      labels.push({ x: x + tx, y: y + ty, w: width })
      tag.parentElement.style.transform = 'translate(' + tx + 'px,' + ty + 'px)'
      const dest = 'translate3d(' + Math.round(x) + 'px,' + Math.round(y) + 'px,0)'
      const from =
        (hand.dest && getComputedStyle(el).transform) ||
        'translate3d(-130px,' + Math.round(y - 14) + 'px,0)'
      const id = row.pickup && [row.pickup, row.clip, row.ms].join('/')
      const lift = id && hand.pickup !== id
      if (snap || lift || hand.dest !== dest) hand.cancelPickup?.()
      hand.pickup = id
      if (hand.dest !== dest || lift) {
        hand.anim?.cancel()
        el.querySelector('i')
          .getAnimations()
          .forEach((a) => a.cancel())
        el.style.transform = dest
        hand.dest = dest
        if (!snap && !reduced.matches && (!row.completed || lift)) {
          const carried =
            lift &&
            pickup(
              hand,
              row,
              bounds.left + x,
              bounds.top + y,
              (row.end - row.start) * unit,
              rect.height - 5,
              carryMs
            )
          const duration = carried
            ? carryMs
            : (row.travel ?? (hand.x == null ? 240 : Math.min(460, 180 + Math.abs(x - hand.x) * 0.65)))
          if (!carried)
            hand.anim = el.animate([{ transform: from }, { transform: dest }], {
              duration,
              easing: 'cubic-bezier(.36,-.05,.16,1.12)',
            })
          if (started && !row.completed) {
            el.querySelector('i').animate(
              [
                { opacity: 0.8, transform: 'scale(.25)' },
                { opacity: 0, transform: 'scale(1.6)' },
              ],
              { delay: duration, duration: 480 }
            )
            el.querySelector('svg').animate(
              [{ transform: 'scale(1)' }, { transform: 'scale(.8)' }, { transform: 'scale(1)' }],
              { delay: duration, duration: 220 }
            )
          }
        }
        hand.x = x
      }
      const range = el.querySelector('.agentRange') || el.appendChild(document.createElement('div'))
      range.className = 'agentRange'
      const first = Math.max(left, rect.left - bounds.left + row.start * unit)
      range.hidden = !!ticker || !Number.isFinite(first) || row.track === 'ruler'
      if (!range.hidden)
        Object.assign(range.style, {
          left: first - x + 'px',
          top: rect.top - bounds.top - y + 2 + 'px',
          width:
            Math.max(2, Math.min(bounds.width, rect.left - bounds.left + row.end * unit) - first - 1) +
            'px',
          height: rect.height - 5 + 'px',
        })
    }
    for (const [key, h] of arrows)
      if (!used.has(key)) {
        arrows.delete(key)
        const pointer = h.ghost?.querySelector('.agentHand') || h.el
        const pos = pointer.getBoundingClientRect()
        h.cancelPickup?.()
        h.anim?.cancel()
        if (snap || reduced.matches || h.el.classList.contains('result')) h.el.remove()
        else {
          // Move the hand out of the clipped track viewport before departure.
          h.el.querySelector('.agentRange')?.remove()
          h.el.querySelector('i')?.remove()
          Object.assign(h.el.style, { position: 'fixed', zIndex: 19, pointerEvents: 'none' })
          document.body.append(h.el)
          const move = (x, y) => 'translate3d(' + x + 'px,' + y + 'px,0)'
          h.el.animate(
            [{ transform: move(pos.left, pos.top) }, { transform: move(innerWidth + 160, pos.top + 18) }],
            { duration: 490, easing: 'cubic-bezier(.52,0,.85,.55)', fill: 'forwards' }
          ).onfinish = () => h.el.remove()
        }
      }
  }
  function clearMotion() {
    for (const effect of animations) effect.cancel()
    animations = []
  }
  function stop() {
    if (ticker) {
      cancelAnimationFrame(ticker)
      closeFilm?.()
      swarm?.remove()
      closeFilm = swarm = null
      ticker = null
      clearMotion()
      paint([], true)
    }
    paint(live)
    caption()
  }
  function land(el, delay) {
    if (!el || reduced.matches) return
    // The clip has no visible extent before release. Its whole rectangle
    // takes the weight of the drop in one short, damped movement.
    if (delay > 0)
      animations.push(el.animate([{ visibility: 'hidden' }, { visibility: 'hidden' }], { duration: delay }))
    animations.push(
      el.animate(
        [
          { transform: 'translateY(-2px) scale(.98)' },
          { transform: 'translateY(1px) scale(1.02)', offset: 0.4 },
          { transform: 'none' },
        ],
        { delay, duration: 174, easing: 'ease-out' }
      )
    )
  }
  function markChange(el, carry, delay = 0) {
    if (!el || reduced.matches) return
    if (carry) land(el, carryMs)
    animations.push(
      el.animate(
        [
          { boxShadow: 'inset 0 0 0 1.5px var(--color)' },
          { boxShadow: 'inset 0 0 0 1.5px var(--color)', offset: 0.2 },
          { boxShadow: 'inset 0 0 0 1px transparent' },
        ],
        { delay: carry ? carryMs : delay, duration: 540, easing: 'ease-out' }
      )
    )
  }
  function nodes(selector, key) {
    return new Map([...document.querySelectorAll(selector)].map((el) => [el.dataset[key], el]))
  }
  function replay() {
    waitingForView = false
    if (busy || live.length || !p?.clips.length) return
    clearMotion()
    // Projects without a Studio log can still replay their actual edit list.
    const events = new Map(rows.map((row) => [row.clip, row]))
    for (const c of p.clips) {
      if (events.has(c.id) || c.track === 'sfx') continue
      const actor = operatorFor(c)
      events.set(c.id, { actor, clip: c.id, track: c.track, at: c.at })
    }
    runPlan(assemblyPlan(p, [...events.values()], classic.paths))
  }
  function runPlan(plan, local = false) {
    const cards = nodes('#assets .asset', 'assetId')
    const blocks = nodes('#grid .clip', 'id')
    if (reduced.matches) return
    swarm = swarmReplay(plan, classic)
    if (!local) {
      closeFilm = replayFilm(p)
      // The ruler marks assembly progress without moving the user's playhead.
      const head = document.getElementById('head')
      const clock = plan.clock.map(({ offset, fraction }) => ({
        offset,
        left: 'calc(' + fraction * 100 + '% + var(--name) * ' + (1 - fraction) + ')',
      }))
      animations.push(
        head.animate([{ ...clock[0], offset: 0 }, ...clock, { ...clock.at(-1), offset: 1 }], {
          duration: plan.end,
        })
      )
    }
    for (const a of plan.assets) land(cards.get(a.id), a.delay)
    for (const item of plan.clips) {
      const block = blocks.get(item.id)
      if (!local || item.event.pickup) land(block, item.delay)
      else markChange(block, false, item.delay)
    }
    swarm.draw(0)
    const started = performance.now()
    function advance() {
      const ms = performance.now() - started
      if (ms >= plan.end) return stop()
      swarm?.draw(ms)
      ticker = requestAnimationFrame(advance)
    }
    ticker = requestAnimationFrame(advance)
    caption()
  }
  button.onclick = () => (ticker ? stop() : replay())
  // Direct manipulation always wins, including a drag starting on a hidden clip.
  document.addEventListener(
    'pointerdown',
    (e) => {
      if (ticker && !button.contains(e.target)) stop()
    },
    true
  )
  function place() {
    if (!positions.length || frameId) return
    frameId = requestAnimationFrame(() => {
      frameId = null
      paint(positions, true)
    })
  }
  scroll.addEventListener('scroll', place, { passive: true })
  document.getElementById('assets').addEventListener('scroll', place, { passive: true })
  window.addEventListener('resize', place)
  document.addEventListener('visibilitychange', () => {
    if (document.hidden && ticker) stop()
    if (!document.hidden && waitingForView) replay()
  })
  new ResizeObserver(place).observe(document.getElementById('grid'))
  document.addEventListener('keydown', (e) => {
    if (ticker && (e.key === 'Escape' || e.code === 'Space' || e.code === 'KeyF')) stop()
  })
  // A render is not an agent. Illuminate just the affected interval(s)
  // while the encoder runs, including multiple edits on the same track.
  let pendingRanges = []
  function illuminate(agents) {
    const bands = nodes('#grid .pendingRange', 'range')
    const lanes = nodes('#grid .lane[data-id]', 'id')
    for (const r of agents) {
      const lane = lanes.get(r.track)
      if (!lane || !(r.end > r.start) || !p?.frames) continue
      const id = JSON.stringify([r.track, r.start, r.end])
      if (bands.delete(id)) continue
      const el = document.createElement('i')
      el.className = 'pendingRange'
      el.dataset.range = id
      el.style.left = (100 * r.start) / p.frames + '%'
      el.style.width = (100 * (r.end - r.start)) / p.frames + '%'
      lane.append(el)
    }
    for (const el of bands.values()) el.remove()
  }
  function update(agents, working = false) {
    pendingRanges = working ? agents.filter((r) => !r.selectionId && r.clip && r.track !== 'ruler') : []
    illuminate(pendingRanges)
    busy = working
    if (settling) {
      if (!agents.length && !busy) return
      clearMotion()
      clearTimeout(settling)
      settling = null
    }
    live = reportedHands(agents)
    if (busy || live.length) waitingForView = false
    if (busy || live.length || !ticker) stop()
  }
  return {
    afterDraw() {
      if (pendingRanges.length) illuminate(pendingRanges)
      // A host resize can replace the grid during startup. Keep the same clock.
      if (!ticker) return
      swarm?.invalidate()
      const blocks = nodes('#grid .clip', 'id')
      for (const animation of animations) {
        if (animation.effect.target?.id === 'head')
          animation.effect.target = document.getElementById('head')
        const id = animation.effect.target?.dataset.id
        if (blocks.has(id)) animation.effect.target = blocks.get(id)
      }
      place()
    },
    bind(state) {
      const id = state.p.id + '@' + state.p.revision
      if (generation !== id) {
        pendingRanges = []
        illuminate([])
        const prior = p
        waitingForView = false
        busy = false
        generation = id
        p = state.p
        rows = state.replay || []
        clearTimeout(settling)
        settling = null
        live = []
        stop()
        clearMotion()
        const activity = state.activity
        if (activity?.status === 'rendering' || activity?.agents?.length) {
          update(
            activity.agents.filter((row) => row.track !== 'ruler'),
            activity.status === 'rendering'
          )
          return
        }
        if (prior?.id === p.id) {
          const { assets, updates } = updatePlan(prior, p, state.changed)
          const cards = nodes('#assets .asset', 'assetId')
          const blocks = nodes('#grid .clip', 'id')
          for (const id of assets) land(cards.get(id), 0)
          if (
            !reduced.matches &&
            !document.hidden &&
            activity?.author === 'ai' &&
            !activity.direction &&
            updates.length &&
            !updates.some((u) => u.partial)
          ) {
            runPlan(revisionPlan(p, updates), true)
            return
          }
          const hands = new Map()
          for (const item of updates) {
            const el = blocks.get(item.clip)
            const carry = item.pickup && !hands.has(item.track)
            if (!item.partial) markChange(el, carry)
            if ((carry || item.partial) && !hands.has(item.track)) hands.set(item.track, item)
          }
          live = [...hands.values()].slice(0, 8)
          if (updates.length || assets.length) {
            settling = setTimeout(
              () => {
                settling = null
                live = []
                clearMotion()
                stop()
              },
              live.some((r) => r.pickup) ? 1390 : 680
            )
            stop()
          }
        } else if (!prior && !reduced.matches) {
          if (document.hidden) waitingForView = true
          else replay()
        }
      }
    },
    update,
  }
}
