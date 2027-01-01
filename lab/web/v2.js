import { editStageText } from './core.js'
import { sceneLang } from './scene.js'
import { sceneEngine } from './scene-render.js'

// Optional editable artwork. Plain edits never acquire a new rendering layer.
// There is one timeline, one inspector and one undo history for both authors.
export function createArtwork(host) {
  const { $, make, icon, toast, api } = host
  const lang = sceneLang
  const NS = 'http://www.w3.org/2000/svg'
  const origins = { line: [0.4, 0.5], birds: [0.5, 0.3] }
  const startOf = (el, key) =>
    Number.isFinite(el.props[key])
      ? el.props[key]
      : key === 'base'
        ? 0.7
        : key === 'x'
          ? (origins[el.type]?.[0] ?? 0.5)
          : key === 'y'
            ? (origins[el.type]?.[1] ?? 0.5)
            : key === 'scale'
              ? 1
              : 0

  let code = '',
    model = lang.read(''),
    boxes = [],
    chosen = [],
    hover,
    drag,
    paramsKey = '',
    writing,
    timer,
    composing = false,
    sliding = false
  const side = $('v2params'),
    stage = $('stage'),
    monitor = $('monitor')
  const ov = document.createElementNS(NS, 'svg')
  ov.id = 'v2ov'
  ov.setAttribute('aria-label', '画面元素')
  monitor.append(ov)
  const canvases = new Map()
  const textOf = (p) => p?.edit?.liteScene || ''
  const dirty = () => code !== textOf(host.project())
  const editing = () => composing || sliding || !!drag
  const pending = () => !!writing || dirty()
  const element = (id) => model.elements.find((e) => e.id === id)
  const visible = (el) => {
    const span = el && range(el.scene)
    if (!span || now() < span[0] || now() >= span[1] || el.now.hidden || el.now.pickable === false)
      return false
    const t = now() - span[0]
    return !Array.isArray(el.now.at) || (t >= (el.now.at[0] ?? 0) && t < (el.now.at[1] ?? Infinity))
  }
  function range(scene) {
    const p = host.project()
    if (!p) return null
    const F = host.fps()
    if (typeof scene.opts.clip === 'string') {
      const c = p.clips.find((x) => x.id === scene.opts.clip)
      if (!c || p.tracks.some((t) => t.id === c.track && t.hidden)) return null
      return [c.at / F, (c.at + c.frames) / F]
    }
    const at = scene.opts.at
    return Array.isArray(at) && at.length === 2 && at[1] > at[0]
      ? [Number(at[0]) || 0, Number(at[1])]
      : null
  }
  const now = () => host.frame() / host.fps()

  function install(text) {
    const parsed = lang.read(text)
    if (!parsed.ok) throw Error('图形参数无效 · ' + parsed.error)
    code = text
    model = parsed
    chosen = chosen.filter((id) => visible(element(id)))
  }
  function bind(p, keep, receipt) {
    if (!keep) chosen = []
    // The unbound Lab player has no artwork render pass to retire Studio
    // canvases and hit targets when the project changes.
    if (!p.studio) {
      for (const canvas of canvases.values()) canvas.remove()
      canvases.clear()
      boxes = []
      chosen = []
      drag = null
      stage.style.cursor = ov.style.cursor = ''
      overlay()
    }
    const continued =
      receipt?.project === p.id && receipt.version === p.version && textOf(p) === receipt.sent
    if (!continued && textOf(p) !== code) {
      install(textOf(p))
      // A focused input may outlive an AI edit when the host loses focus.
      // Rebuild it on external changes, never on our own acknowledgements.
      paramsKey = ''
    } else chosen = chosen.filter((id) => visible(element(id)))
    hover = null
    params()
  }
  // Coalesce one gesture or IME composition, never a later edit from another
  // author. A write is checked against the exact Studio version it began on.
  function commit(next) {
    if (next === code) return
    install(next)
    paint()
    params()
    $('undo').disabled = false
    clearTimeout(timer)
    timer = setTimeout(autoSave, 420)
  }
  function autoSave() {
    if (editing() || !dirty()) return
    flush().catch((e) => toast(e.message))
  }
  async function save() {
    const p = host.project()
    const sent = code
    const res = await api('scene', { project: p.id, base: p.version, code: sent })
    await host.reload({ project: p.id, version: res.revision, sent })
    if (host.project().id !== p.id || host.project().version !== res.revision)
      throw Error('工程已更新，请核对最新版本')
  }
  async function flush() {
    clearTimeout(timer)
    if (writing) {
      await writing
      return flush()
    }
    if (!dirty()) return
    if (editing()) throw Error('请先完成当前输入或拖动')
    // Keep inputs live during the commit; later keystrokes form a new edit.
    side.setAttribute('aria-busy', 'true')
    writing = save()
      .catch(async (err) => {
        // Do not silently rebase stale local input over a concurrent edit.
        if (/版本|更新|变化|已修改|重新读/.test(err.message)) {
          install(textOf(host.project()))
          paramsKey = ''
          await host.reload({ conflict: true })
          paint()
          params()
        }
        throw err
      })
      .finally(() => {
        side.removeAttribute('aria-busy')
        writing = undefined
      })
    // Later keystrokes on a text field remain local until the first write confirms.
    const saved = writing
    await saved
    if (dirty() && !editing()) return flush()
    return writing
  }
  side.addEventListener('compositionstart', () => {
    composing = true
  })
  side.addEventListener('compositionend', () => {
    composing = false
    clearTimeout(timer)
    timer = setTimeout(autoSave, 350)
  })
  side.addEventListener('pointerdown', (e) => {
    if (!e.target.closest('input[type=range], [data-transform]')) return
    sliding = true
    const done = () => {
      sliding = false
      window.removeEventListener('pointerup', done)
      window.removeEventListener('pointercancel', done)
      autoSave()
    }
    window.addEventListener('pointerup', done)
    window.addEventListener('pointercancel', done)
  })
  window.addEventListener('blur', autoSave)
  function rewrite(src, ops) {
    for (const op of ops) {
      const m = lang.read(src)
      if (!m.ok) throw Error('scene.js 第 ' + m.line + ' 行有错，先改好再继续')
      if (op.op === 'top') src = lang.addTop(src, op.code)
      else if (op.op === 'add') {
        const scene = m.scenes.find((s) => s.name === op.scene) || m.scenes[0]
        src = scene
          ? lang.addToScene(src, scene, op.code)
          : lang.addTop(src, "scene('新场景', { at: [0, 3] }, [\n  " + op.code + ',\n])')
      } else if (op.op === 'control') {
        const c = m.controls.find((x) => x.id === op.id)
        if (c) src = lang.setProp(src, c.obj, 'value', op.value)
      } else if (op.op === 'scene') {
        const scene = m.scenes[op.index]
        if (scene) src = lang.setProp(src, scene.obj, op.key, op.value)
      } else {
        const el = m.elements.find((e) => e.id === op.id)
        if (!el) continue
        if (op.op === 'drop') src = lang.dropCall(src, el.node)
        else if (op.op === 'text') src = lang.setText(src, el.textNode, op.value)
        else if (op.op === 'unset') src = el.obj ? lang.dropProp(src, el.obj, op.key) : src
        else if (el.obj) src = lang.setProp(src, el.obj, op.key, op.value)
        else
          src =
            src.slice(0, el.node.e - 1) +
            (el.textNode ? ', ' : '') +
            '{ ' +
            op.key +
            ': ' +
            lang.write(op.value) +
            ' }' +
            src.slice(el.node.e - 1)
      }
    }
    return src
  }
  function apply(ops) {
    try {
      commit(rewrite(code, ops))
    } catch (e) {
      toast(e.message)
    }
  }
  function clearMarks() {
    const grid = $('grid')
    grid.querySelector('.v2track')?.remove()
    for (const el of grid.querySelectorAll('.clip.v2live')) {
      el.classList.remove('v2live')
      el.querySelector('.v2tag')?.remove()
      el.querySelector('.v2-still')?.remove()
    }
  }
  function timelineMarks() {
    const grid = $('grid'),
      p = host.project()
    if (!grid || !p) return
    clearMarks()
    if (!model?.ok) return
    const free = []
    for (const s of model.scenes) {
      if (s.opts.clip) {
        const el = [...grid.querySelectorAll('.clip')].find((x) => x.dataset.id === s.opts.clip)
        if (el) {
          el.classList.add('v2live')
          if (s.elements.some((item) => item.props.preview)) {
            const frame = stillFor(s)
            if (frame) {
              const thumb = make(el, 'canvas', 'v2-still')
              thumb.width = frame.still.width
              thumb.height = frame.still.height
              thumb.getContext('2d').drawImage(frame.still, 0, 0)
            }
          }
          el.title = s.name
        }
      } else if (range(s)) free.push(s)
    }
    const ruler = grid.querySelector('.track.ruler')
    if (!free.length || !ruler) return
    const row = document.createElement('div')
    row.className = 'track v2track'
    row.style.setProperty('--color', '#7fe0c0')
    const left = make(row, 'div', 'laneName')
    make(left, 'i')
    make(left, 'span', 'truncate', '图形')
    const lane = make(row, 'div', 'lane')
    const total = p.frames / host.fps()
    for (const s of free) {
      const [a, b] = range(s)
      const el = make(lane, 'div', 'v2clip')
      el.style.left = (100 * a) / total + '%'
      el.style.width = (100 * Math.min(total, b) - 100 * a) / total + '%'
      el.title = s.name + ' · ' + a + 's – ' + b + 's · 拖动改时间，拖两端改长短'
      make(el, 'span', '', s.name)
      el.onpointerdown = (e) => slide(e, s, el, lane, total)
    }
    ruler.after(row)
  }
  // A code scene moves and trims on its track like any clip. Each pull
  // rewrites the scene's at: [start, end].
  function slide(e, scene, el, lane, total) {
    if (e.button || writing) return
    e.preventDefault()
    e.stopPropagation()
    if (!host.ready()) return
    const index = model.scenes.indexOf(scene),
      [a, b] = range(scene),
      box = el.getBoundingClientRect(),
      width = lane.getBoundingClientRect().width
    const edge = e.clientX - box.left < 7 ? 'start' : box.right - e.clientX < 7 ? 'end' : 'both'
    sliding = true
    let moved = false
    const move = (ev) => {
      const d = ((ev.clientX - e.clientX) / width) * total
      if (!moved && Math.abs(ev.clientX - e.clientX) < 4) return
      moved = true
      const tidy = (v) => Math.round(v * 20) / 20
      let from = a,
        to = b
      if (edge === 'both') {
        from = tidy(Math.max(0, Math.min(total - (b - a), a + d)))
        to = tidy(from + (b - a))
      } else if (edge === 'start') from = tidy(Math.max(0, Math.min(b - 0.2, a + d)))
      else to = tidy(Math.max(a + 0.2, Math.min(total, b + d)))
      apply([{ op: 'scene', index, key: 'at', value: [from, to] }])
    }
    const up = () => {
      removeEventListener('pointermove', move)
      removeEventListener('pointerup', up)
      removeEventListener('pointercancel', up)
      sliding = false
      if (moved) return autoSave()
      host.seek(Math.min(Math.round((a + 0.3) * host.fps()), Math.ceil(b * host.fps()) - 1))
      choose(scene.elements.filter((x) => x.now.pickable !== false).map((x) => x.id))
    }
    addEventListener('pointermove', move)
    addEventListener('pointerup', up)
    addEventListener('pointercancel', up)
  }

  // ── Monitor: draw, pick, lasso, drag ─────────────────────────────────

  // Match the export compositing order, including scenes below text and
  // subtitles. The SVG is a hit surface only and is never part of a still.
  function paint(at = host.frame(), z = host.depth(), clips = host.project()?.clips) {
    const p = host.project()
    if (!p || !z) return
    if (!model.scenes.length && !canvases.size && !boxes.length) return
    const time = at / host.fps()
    const used = new Set()
    boxes = []
    const depth = (g) => z[g.track]
    const groups = sceneEngine.planes(model, clips, host.fps()).sort((a, b) => depth(a) - depth(b))
    for (const group of groups) {
      if (depth(group) < z.v1) continue
      const scenes = group.scenes.filter((s) => {
        const r = range(s)
        return r && time >= r[0] && time < r[1]
      })
      if (!scenes.length) continue
      const key = group.track
      let canvas = canvases.get(key)
      if (!canvas) {
        canvas = make(stage, 'canvas', 'art-plane')
        canvas.setAttribute('aria-hidden', 'true')
        canvases.set(key, canvas)
      }
      used.add(key)
      // Give editable foregrounds their own slot above their plate, including
      // after a seek creates a media node later than this canvas.
      canvas.style.zIndex =
        depth(group) + (group.track !== 'free' && scenes[0].opts.overlay === true ? 1 : 0)
      canvas.style.opacity = group.opacity(scenes[0])
      if (canvas.width !== p.width || canvas.height !== p.height) {
        canvas.width = p.width
        canvas.height = p.height
      }
      const ctx = canvas.getContext('2d')
      ctx.clearRect(0, 0, p.width, p.height)
      const objects = sceneEngine.paint(
        ctx,
        { ok: true, scenes },
        {
          time,
          W: p.width,
          H: p.height,
          range: group.range,
        }
      )
      if (!p.tracks.some((t) => t.id === key && t.locked)) boxes.push(...objects)
    }
    for (const [key, canvas] of canvases)
      if (!used.has(key)) {
        canvas.remove()
        canvases.delete(key)
      }
    const current = chosen.filter((id) => visible(element(id)))
    if (current.length !== chosen.length && !drag) choose(current)
    else overlay()
  }
  const node = (tag, attrs, parent = ov) => {
    const n = document.createElementNS(NS, tag)
    for (const k in attrs) n.setAttribute(k, attrs[k])
    parent.append(n)
    return n
  }
  function overlay() {
    const p = host.project()
    ov.replaceChildren()
    if (!p) return
    const m = monitor.getBoundingClientRect(),
      s = stage.getBoundingClientRect()
    const live = boxes.length > 0 && s.width > 0 && !stage.hidden
    ov.style.display = live ? 'block' : 'none'
    if (!live) return
    Object.assign(ov.style, {
      left: s.left - m.left + 'px',
      top: s.top - m.top + 'px',
      width: s.width + 'px',
      height: s.height + 'px',
    })
    ov.setAttribute('viewBox', '0 0 ' + p.width + ' ' + p.height)
    const px = p.width / s.width

    const pts = (b) => b.corners.map((c) => c.map((v) => v.toFixed(1)).join(',')).join(' ')
    const hot = !drag && hover && !chosen.includes(hover) && boxes.find((b) => b.id === hover)
    if (hot) node('polygon', { points: pts(hot), class: 'hover' })
    const mine = boxes.filter((b) => chosen.includes(b.id))
    for (const b of mine) node('polygon', { points: pts(b), class: 'pick' })
    if (mine.length === 1) {
      const b = mine[0],
        kind = lang.kinds[b.el.type]
      if (kind && !kind.still && !kind.wide) {
        const mid = [(b.corners[0][0] + b.corners[1][0]) / 2, (b.corners[0][1] + b.corners[1][1]) / 2]
        const up = [Math.sin(b.angle), -Math.cos(b.angle)]
        const knob = [mid[0] + up[0] * 26 * px, mid[1] + up[1] * 26 * px]
        node('line', { x1: mid[0], y1: mid[1], x2: knob[0], y2: knob[1], class: 'stem' })
        if (!b.el.driven?.rotate)
          node('circle', { cx: knob[0], cy: knob[1], r: 6 * px, class: 'knob', 'data-h': 'rotate' }).append(
            Object.assign(document.createElementNS(NS, 'title'), {
              textContent: '拖动旋转 · 按住 Shift 每 15°',
            })
          )
        if (!b.el.driven?.scale)
          for (const [x, y] of b.corners)
            node('rect', {
              x: x - 5 * px,
              y: y - 5 * px,
              width: 10 * px,
              height: 10 * px,
              class: 'grip',
              'data-h': 'scale',
              transform: 'rotate(' + (b.angle * 180) / Math.PI + ' ' + x + ' ' + y + ')',
            })
      }
    }
    if (drag?.kind === 'lasso' && drag.path.length > 1)
      node('polygon', {
        points: drag.path.map((q) => q.map((v) => v.toFixed(1)).join(',')).join(' '),
        class: 'lasso',
      })
  }
  const point = (e) => {
    const r = ov.getBoundingClientRect(),
      p = host.project()
    return [((e.clientX - r.left) / r.width) * p.width, ((e.clientY - r.top) / r.height) * p.height]
  }
  const pick = ([x, y]) => {
    for (let i = boxes.length - 1; i >= 0; i--)
      if (boxes[i].el.now.pickable !== false && boxes[i].hit(x, y)) return boxes[i]
  }

  function choose(ids, quiet) {
    chosen = ids.filter((id) => visible(element(id))).slice(0, 64)
    overlay()
    params()
    if (!quiet) host.focus(chosen)
  }
  const inside = (path, [x, y]) => {
    let hit = false
    for (let i = 0, j = path.length - 1; i < path.length; j = i++) {
      const [xi, yi] = path[i],
        [xj, yj] = path[j]
      if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) hit = !hit
    }
    return hit
  }
  function press(e) {
    if (e.button || writing || !boxes.length) return
    const at = point(e),
      handle = e.target.dataset?.h,
      hit = handle ? null : pick(at)
    if (e.altKey || (!hit && !handle && !e.shiftKey) || !host.ready()) return
    e.preventDefault()
    e.stopImmediatePropagation()
    host.pause()
    if (side.contains(document.activeElement)) document.activeElement.blur()
    try {
      ov.setPointerCapture(e.pointerId)
    } catch {}
    const one = boxes.find((b) => b.id === chosen[0])
    drag = {
      kind: 'press',
      id: e.pointerId,
      at,
      screen: [e.clientX, e.clientY],
      handle,
      hit,
      was: !!hit && chosen.includes(hit.id),
      shift: e.shiftKey,
      box: handle && one,
      path: [at],
    }
  }
  ov.addEventListener('pointerdown', press)
  stage.addEventListener(
    'pointerdown',
    (e) => {
      if (e.target === stage && boxes.length) press(e)
    },
    true
  )
  function movePointer(e) {
    if (!drag) {
      const h = pick(point(e))
      const id = h && !lang.kinds[h.el.type]?.still ? h.id : null
      stage.style.cursor = ov.style.cursor =
        e.target.dataset?.h === 'rotate'
          ? 'grab'
          : e.target.dataset?.h
            ? 'nwse-resize'
            : id
              ? 'move'
              : 'crosshair'
      if (id !== hover) {
        hover = id
        overlay()
      }
      return
    }
    if (e.pointerId !== drag.id) return
    const at = point(e)
    if (drag.kind === 'press') {
      if (Math.hypot(e.clientX - drag.screen[0], e.clientY - drag.screen[1]) < 4) return
      const kind = drag.hit && lang.kinds[drag.hit.el.type]
      if (drag.handle && drag.box) {
        const el = drag.box.el
        drag.kind = drag.handle
        drag.base = { rotate: startOf(el, 'rotate'), scale: startOf(el, 'scale') }
        drag.c = [drag.box.cx, drag.box.cy]
      } else if (drag.hit && kind && !kind.still && (drag.was || !kind.wide) && !drag.shift) {
        if (!drag.was) choose([drag.hit.id], true)
        drag.kind = 'move'
        drag.base = chosen
          .map(element)
          .filter((el) => el && !lang.kinds[el.type]?.still)
          .map((el) => ({ el, x: startOf(el, 'x'), y: startOf(el, el.type === 'ridge' ? 'base' : 'y') }))
      } else drag.kind = 'lasso'
    }
    const p = host.project()
    if (drag.kind === 'lasso') {
      drag.path.push(at)
      return overlay()
    }
    const ops = []
    if (drag.kind === 'move') {
      const dx = (at[0] - drag.at[0]) / p.width,
        dy = (at[1] - drag.at[1]) / p.height
      for (const { el, x, y } of drag.base) {
        const yKey = el.type === 'ridge' ? 'base' : 'y'
        if (el.type !== 'ridge' && !el.driven?.x)
          ops.push({ op: 'set', id: el.id, key: 'x', value: Math.round((x + dx) * 1000) / 1000 })
        if (!el.driven?.[yKey])
          ops.push({ op: 'set', id: el.id, key: yKey, value: Math.round((y + dy) * 1000) / 1000 })
        else if (!drag.told)
          drag.told = toast(yKey + ' 由控件「' + el.driven[yKey].label + '」驱动，拧那个控件来改') || true
      }
    } else if (drag.kind === 'rotate') {
      const a0 = Math.atan2(drag.at[1] - drag.c[1], drag.at[0] - drag.c[0]),
        a = Math.atan2(at[1] - drag.c[1], at[0] - drag.c[0])
      let deg = drag.base.rotate + ((a - a0) * 180) / Math.PI
      deg = ((((deg + 180) % 360) + 360) % 360) - 180
      ops.push({
        op: 'set',
        id: drag.box.id,
        key: 'rotate',
        value: e.shiftKey ? Math.round(deg / 15) * 15 : Math.round(deg * 10) / 10,
      })
    } else if (drag.kind === 'scale') {
      const d0 = Math.hypot(drag.at[0] - drag.c[0], drag.at[1] - drag.c[1]) || 1,
        d = Math.hypot(at[0] - drag.c[0], at[1] - drag.c[1])
      ops.push({
        op: 'set',
        id: drag.box.id,
        key: 'scale',
        value: Math.round(Math.max(0.05, Math.min(20, (drag.base.scale * d) / d0)) * 100) / 100,
      })
    }
    if (ops.length) apply(ops)
  }
  ov.addEventListener('pointermove', movePointer)
  stage.addEventListener('pointermove', (e) => {
    if (boxes.length && !drag) movePointer(e)
  })
  const release = (e) => {
    if (!drag || e.pointerId !== drag.id) return
    const d = drag
    drag = null
    if (d.kind === 'press') {
      if (d.handle) return overlay()
      if (!d.hit) {
        host.clearPicks()
        choose([])
      } else if (d.shift)
        choose(chosen.includes(d.hit.id) ? chosen.filter((id) => id !== d.hit.id) : [...chosen, d.hit.id])
      else {
        const b = d.hit
        choose([b.id])
        if (d.was && e.type === 'pointerup' && b.el.type === 'text' && b.el.textNode) {
          const field = $('v2fields').querySelector('[data-key="@text"] :is(input,textarea)')
          const p = host.project()
          editStageText(
            stage,
            field,
            {
              x: b.cx / p.width,
              y: b.cy / p.height,
              width: (b.box.w * b.scale) / p.width,
              size: (b.box.h * b.scale) / (1.2 * p.height),
              angle: b.angle,
            },
            b.el.props.edit || b.el.props.name || '画面文字'
          )
        }
      }
    } else if (d.kind === 'lasso') {
      const found = boxes
        .filter(
          (b) =>
            b.el.now.pickable !== false &&
            !lang.kinds[b.el.type]?.wide &&
            !lang.kinds[b.el.type]?.still &&
            inside(d.path, [b.cx, b.cy])
        )
        .map((b) => b.id)
      choose(d.shift ? [...new Set([...chosen, ...found])] : found)
    }
    if (!['press', 'lasso'].includes(d.kind)) {
      host.focus(chosen, dirty())
      if (dirty()) autoSave()
    }
    overlay()
  }
  ov.addEventListener('pointerup', release)
  ov.addEventListener('pointercancel', release)
  monitor.addEventListener('pointerleave', () => {
    if (!drag && hover) {
      hover = null
      overlay()
    }
  })
  new ResizeObserver(() => paint()).observe(monitor)

  // ── Controls: the GUI the code asks for ──────────────────────────────
  function selectedScene() {
    const picks = host.picks()
    const ids = Object.keys(picks)
    if (ids.length !== 1 || chosen.length || host.framePick() !== undefined) return
    const clip = host.project().clips.find((c) => c.id === ids[0])
    const part = picks[ids[0]]
    if (!clip || (part && (part[0] !== clip.at || part[1] !== clip.at + clip.frames))) return
    if (host.project().tracks.some((t) => t.id === clip.track && (t.locked || t.hidden))) return
    return lang.clipFields(model, clip.id)
  }
  function params() {
    const root = $('v2fields')
    if (!model) return
    const group = selectedScene()
    const els = chosen.map(element).filter(Boolean)
    const texts = group?.texts || []
    const controls =
      group?.controls ||
      model.controls.filter((c) => !lang.expiredEntrance(c) && c.targets.some((t) => els.includes(t.el)))
    // Values are deliberately excluded: do not rebuild an input during a
    // slider drag, keyboard edit or IME composition.
    const key = JSON.stringify([
      group?.scene.opts.clip,
      group?.scene.name,
      group?.scene.opts.styleTitle,
      texts.map((el) => [el.id, el.props.edit, el.props.preview]),
      group?.elements?.map((el) => [el.id, el.type, el.props.name]),
      els.map((el) => [el.id, el.type, el.props.edit, el.props.name, Object.keys(el.driven || {})]),
      controls.map(({ id, label, props: p }) => [
        id,
        label,
        p.type,
        p.min,
        p.max,
        p.step,
        p.unit,
        p.group,
        p.options,
      ]),
    ])
    if (key === paramsKey) return sync()
    paramsKey = key
    root.replaceChildren()
    $('inspectorPanel').scrollTop = 0
    if (!group && !els.length) return
    const head = make(root, 'div', 'row v2-title')
    const title = group
      ? group.scene.name
      : els.length > 1
        ? els.length + ' 个元素'
        : els[0].props.edit || els[0].props.name || lang.kinds[els[0].type]?.name || els[0].type
    make(head, 'b', 'truncate', title).title = title
    const close = make(head, 'button')
    close.title = '取消选择'
    close.setAttribute('aria-label', close.title)
    icon(close, 'close')
    close.onclick = () => (group ? host.clearPicks() : choose([]))
    const body = make(root, 'div', 'v2-settings')
    if (group) {
      // A title may need a thumbnail while an adjacent footnote only needs
      // an input. Preserve the authored order, including mixed layouts.
      let grid, previous
      for (const [i, el] of texts.entries()) {
        const preview = group.previews?.[i]
        const card = !!preview
        if (card !== previous) {
          grid = make(body, 'div', card ? 'v2-grid v2-cards' : 'v2-grid')
          previous = card
        }
        const title = el.props.edit || el.props.name || '文字 ' + (i + 1)
        const row = field(grid, { key: '@text', kind: 'text', label: title }, [el])
        if (!card) continue
        row.title = title
        const art = make(row, 'div', 'v2-art')
        art.setAttribute('aria-hidden', 'true')
        const thumb = make(art, 'canvas')
        thumb.width = thumb.height = 144
        thumb.dataset.preview = preview
        make(art, 'b', '', String(i + 1).padStart(2, '0'))
        row.prepend(art)
        row.querySelector('input,textarea').setAttribute('aria-label', title)
      }
      if (group.elements?.length) {
        const list = make(body, 'div', 'occurrences')
        for (const el of group.elements) {
          const open = make(list, 'button')
          make(open, 'span', 'truncate', lang.label(el))
          icon(make(open, 'i'), 'adjust')
          open.onclick = () => {
            const target = element(el.id)
            if (!target) return
            if (!visible(target)) {
              const [a, b] = range(target.scene)
              const [from, to] = Array.isArray(target.now.at) ? target.now.at : []
              const start = a + (from ?? 0),
                end = Math.min(b, a + (to ?? Infinity))
              host.seek(Math.floor(((start + end) / 2) * host.fps()))
            }
            if (visible(target)) choose([target.id])
          }
        }
      }
    } else {
      const grid = make(body, 'div', 'v2-grid')
      const sets = els.map((e) => lang.kinds[e.type]?.fields || [])
      if (
        els.length === 1 &&
        ['x', 'y', 'rotate'].every((key) => sets[0].some((f) => f.key === key) && !els[0].driven?.[key])
      ) {
        transformTools(body, els[0])
      }
      for (const f of sets[0]) {
        if (!sets.every((set) => set.some((g) => g.key === f.key))) continue
        if (els.length > 1 && ['@text', 'x', 'y'].includes(f.key)) continue
        if (els.some((el) => el.driven?.[f.key])) continue
        if (f.key === '@text' && !els[0].textNode) continue
        field(grid, f, els)
      }
    }
    // The agent groups and orders the fields. Only the presentation is shared.
    const sections = new Map()
    for (const c of controls) {
      const section = c.props.group || group?.scene.opts.styleTitle || ''
      if (!sections.has(section)) sections.set(section, [])
      sections.get(section).push(c)
    }
    for (const [name, fields] of sections) {
      const card = make(body, 'details', 'v2-style')
      card.open = true
      const heading = make(card, 'summary', 'v2-heading')
      icon(make(heading, 'i'), 'adjust')
      make(heading, 'b', '', name || '样式与动效')
      const style = make(card, 'div', 'v2-content')
      let container, last
      for (const c of fields) {
        const kind = c.props.type === 'color' ? 'colors' : c.props.type === 'choice' ? 'choice' : 'metrics'
        if (last !== kind) {
          container =
            kind === 'choice'
              ? style
              : make(style, 'div', kind === 'colors' ? 'v2-colors' : 'v2-grid v2-metrics')
          last = kind
        }
        control(container, c)
      }
    }
    sync()
  }
  // The pad and dial use the same edits and undo grouping as canvas drags.
  // Numeric fields remain available for keyboard entry and precise values.
  function transformTools(body, el) {
    const strip = make(body, 'div', 'v2-tools')
    body.prepend(strip)
    for (const dial of [false, true]) {
      const tile = make(strip, 'div', 'v2-tile')
      make(tile, 'span', '', dial ? '旋转' : '位置')
      const pad = make(tile, 'div', dial ? 'v2-dial' : 'v2-position')
      pad.title = dial ? '拖动旋转' : '拖动定位'
      pad.dataset.transform = el.id
      make(pad, 'i')
      const move = (e) => {
        if (!pad.hasPointerCapture(e.pointerId)) return
        const b = pad.getBoundingClientRect()
        const x = (e.clientX - b.left) / b.width
        const y = (e.clientY - b.top) / b.height
        const bound = (v) => Math.round(Math.max(0, Math.min(1, v)) * 1000) / 1000
        const values = dial
          ? { rotate: Math.round((Math.atan2(x - 0.5, 0.5 - y) * 1800) / Math.PI) / 10 }
          : { x: bound(x), y: bound(y) }
        apply(Object.entries(values).map(([key, value]) => ({ op: 'set', id: el.id, key, value })))
      }
      pad.onpointerdown = (e) => {
        if (e.button !== 0) return
        pad.setPointerCapture(e.pointerId)
        move(e)
      }
      pad.onpointermove = move
    }
  }
  const current = (el, f) =>
    f.key === '@text'
      ? el.text
      : (el.props[f.key] ?? (f.key === 'x' || f.key === 'y' ? startOf(el, f.key) : f.base))
  function field(grid, f, els) {
    const row = make(grid, 'label', 'v2-field')
    row.dataset.key = f.key
    row.dataset.kind = f.kind
    make(row, 'span', '', f.label)
    const ids = els.map((e) => e.id)
    row.dataset.element = ids[0]
    const send = (value) =>
      apply(
        ids.map((id) =>
          f.key === '@text' ? { op: 'text', id, value } : { op: 'set', id, key: f.key, value }
        )
      )
    const scale = f.unit === '%' ? 100 : 1
    if (f.kind === 'range') {
      const slide = make(row, 'input')
      slide.type = 'range'
      Object.assign(slide, { min: f.min, max: f.max, step: f.step })
      const box = make(row, 'input')
      box.type = 'number'
      slide.setAttribute('aria-label', f.label)
      box.setAttribute('aria-label', f.label + '数值' + (f.unit || ''))
      box.step = f.step * scale
      slide.oninput = () => send(Number(slide.value))
      box.onchange = () =>
        Number.isFinite(box.valueAsNumber) && send(Math.round((box.valueAsNumber / scale) * 1000) / 1000)
      if (f.unit) make(row, 'em', '', f.unit)
    } else if (f.kind === 'color') {
      const swatch = make(row, 'input')
      swatch.type = 'color'
      const box = make(row, 'input')
      box.type = 'text'
      swatch.setAttribute('aria-label', f.label)
      box.setAttribute('aria-label', f.label + '色值')
      box.maxLength = 9
      box.spellcheck = false
      swatch.oninput = () =>
        send(swatch.value + (/^#[\da-f]{8}$/i.test(box.value) ? box.value.slice(7) : ''))
      box.onchange = () =>
        /^#(?:[\da-f]{6}|[\da-f]{8})$/i.test(box.value.trim()) && send(box.value.trim().toLowerCase())
    } else if (f.kind === 'select') {
      const sel = make(row, 'select')
      const labels = {
        sans: '黑体',
        serif: '宋体',
        mono: '等宽',
        display: '标题体',
        none: '无',
        fade: '淡入',
        rise: '上移',
        slide: '滑入',
        stagger: '逐字上移',
        type: '打字',
      }
      for (const o of f.options) make(sel, 'option', '', labels[o] || o).value = o
      sel.onchange = () => send(sel.value)
    } else {
      // Wrap long labels without changing the single-line artwork or
      // recreating a focused input as the user types.
      const long = f.key === '@text' && (els[0].text || '').length >= 8
      const box = make(row, long ? 'textarea' : 'input')
      if (long) {
        box.rows = 1
        box.onkeydown = (e) => {
          if (e.key === 'Enter' && !e.isComposing && e.keyCode !== 229) {
            e.preventDefault()
            box.blur()
          }
        }
      } else box.type = 'text'
      box.maxLength = 400
      box.oninput = () => {
        if (long && /[\r\n]/.test(box.value)) box.value = box.value.replace(/[\r\n]+/g, ' ')
        send(box.value)
      }
    }
    return row
  }
  function control(box, c) {
    const type = c.props.type || 'slider'
    const row = make(box, type === 'choice' ? 'div' : 'label', 'v2-field v2-control')
    row.dataset.control = c.id
    make(row, 'span', '', c.label).title = c.label
    const send = (value) => apply([{ op: 'control', id: c.id, value }])
    if (type === 'choice') {
      row.classList.add('v2-choice')
      row.setAttribute('role', 'group')
      row.setAttribute('aria-label', c.label)
      for (const [value, label] of Object.entries(c.props.options || {})) {
        const b = make(row, 'button')
        b.dataset.value = value
        if (['slide', 'rise', 'fade', 'type'].includes(value)) {
          const sample = make(b, 'i', '', 'A')
          sample.setAttribute('aria-hidden', 'true')
        }
        make(b, 'span', '', String(label))
        b.onclick = () => send(value)
      }
    } else if (type === 'toggle') {
      const sw = make(row, 'input')
      sw.type = 'checkbox'
      sw.onchange = () => send(sw.checked)
    } else if (type === 'color') {
      const sw = make(row, 'input')
      sw.type = 'color'
      sw.setAttribute('aria-label', c.label)
      make(row, 'code', 'v2-hex').setAttribute('aria-hidden', 'true')
      sw.oninput = () => send(sw.value)
    } else {
      const slide = make(row, 'input')
      slide.type = 'range'
      slide.setAttribute('aria-label', c.label)
      Object.assign(slide, { min: c.props.min ?? 0, max: c.props.max ?? 1, step: c.props.step ?? 0.01 })
      const out = make(row, 'output')
      slide.oninput = () => {
        out.textContent = slide.value
        send(Number(slide.value))
      }
    }
  }
  // Cards and the matching timeline clip share a still even when the
  // playhead is before a delayed entrance. A rewrite creates a new scene.
  const stills = new WeakMap()
  function stillFor(scene) {
    const span = scene && range(scene)
    if (!span) return
    const cached = stills.get(scene)
    if (cached && cached.duration === span[1] - span[0]) return cached
    const still = document.createElement('canvas')
    const W = Math.min(1600, Math.round((432 * host.project().width) / host.project().height))
    const H = 432
    still.width = W
    still.height = H
    const layers = sceneEngine.paint(
      still.getContext('2d'),
      { ok: true, scenes: [scene] },
      {
        W,
        H,
        time:
          span[1] -
          Math.min((span[1] - span[0]) / 2, Math.max(0, Number(scene.opts.slideOut) || 0) + 0.001),
        range,
      }
    )
    const result = { still, layers, duration: span[1] - span[0] }
    stills.set(scene, result)
    return result
  }
  function syncCards(root) {
    const cards = root.querySelectorAll('canvas[data-preview]')
    if (!cards.length) return
    const frame = stillFor(selectedScene()?.scene)
    if (!frame) return
    const { still, layers } = frame
    for (const card of cards) {
      const c = card.getContext('2d')
      c.clearRect(0, 0, card.width, card.height)
      const layer = layers.find((b) => b.id === card.dataset.preview)
      if (!layer) continue
      const { cx, cy, corners } = layer
      const rx = Math.max(1, ...corners.map(([x]) => Math.abs(x - cx)))
      const ry = Math.max(1, ...corners.map(([, y]) => Math.abs(y - cy)))
      const base = layers.findLast((b) => ['sky', 'rect'].includes(b.el.type) && b.hit(cx, cy))?.el.now
      const color = base?.color || base?.top || layer.el.props.previewColor
      const [r8, g8, b8] = lang.hex(color)
      card.parentNode.style.backgroundColor = color || ''
      card.parentNode.style.color = color && r8 * 0.3 + g8 * 0.6 + b8 * 0.1 > 120 ? '#181816' : '#fff'
      // Clip to the element bounds so a short headline doesn't also include
      // nearby labels. Keep the aspect ratio inside the card.
      const scale = Math.min(card.width / (2 * rx), card.height / (2 * ry))
      c.drawImage(
        still,
        cx - rx,
        cy - ry,
        rx * 2,
        ry * 2,
        card.width / 2 - rx * scale,
        card.height / 2 - ry * scale,
        rx * 2 * scale,
        ry * 2 * scale
      )
    }
  }
  // Values follow the code without rebuilding a control that is being held.
  function sync() {
    const root = $('v2fields')
    syncCards(root)
    for (const pad of root.querySelectorAll('[data-transform]')) {
      const el = element(pad.dataset.transform)
      if (!el) continue
      pad.style.setProperty('--angle', startOf(el, 'rotate') + 'deg')
      pad.style.setProperty('--x', startOf(el, 'x') * 100 + '%')
      pad.style.setProperty('--y', startOf(el, 'y') * 100 + '%')
    }
    for (const row of root.querySelectorAll('.v2-field[data-key]')) {
      const el = element(row.dataset.element)
      const set = lang.kinds[el?.type]?.fields.find((f) => f.key === row.dataset.key)
      if (!set || !el) continue
      const shown = current(el, set)
      for (const input of row.querySelectorAll('input,textarea,select')) {
        if (input === document.activeElement && input.type !== 'range' && input.type !== 'color') continue
        if (input.type === 'range') {
          if (Number(input.min) > shown) input.min = shown
          if (Number(input.max) < shown) input.max = shown
          input.value = shown
        } else if (input.type === 'number')
          input.value = Math.round(shown * (set.unit === '%' ? 100 : 1) * 1000) / 1000
        else if (input.type === 'color')
          input.value = /^#[\da-f]{6}/i.test(shown || '') ? shown.slice(0, 7) : '#ffffff'
        else input.value = shown ?? ''
      }
    }
    for (const row of root.querySelectorAll('.v2-control')) {
      const c = model.controls.find((x) => x.id === row.dataset.control)
      if (!c) continue
      if (c.props.type === 'choice') {
        for (const b of row.querySelectorAll('button'))
          b.setAttribute('aria-pressed', String(b.dataset.value === c.props.value))
        continue
      }
      const input = row.querySelector('input')
      if (input.type === 'checkbox') input.checked = !!c.props.value
      else if (input.type === 'color') {
        input.value = /^#[\da-f]{6}/i.test(c.props.value || '') ? c.props.value.slice(0, 7) : '#ffffff'
        row.querySelector('code').textContent = input.value.toUpperCase()
      } else {
        input.value = c.props.value ?? 0
        const shown = input.value + (c.props.unit || '')
        row.querySelector('output').textContent = shown
        input.setAttribute('aria-valuetext', shown)
      }
    }
    for (const input of root.querySelectorAll('input[type=range]')) {
      const fraction = (input.valueAsNumber - Number(input.min)) / (input.max - input.min || 1)
      input.style.setProperty('--fill', Math.max(0, Math.min(1, fraction)) * 100 + '%')
    }
  }
  function remove() {
    if (!chosen.length) return
    const ids = chosen.slice()
    chosen = []
    apply(ids.map((id) => ({ op: 'drop', id })))
  }

  return {
    bind,
    paint,
    flush,
    pending,
    editing,
    timelineMarks,
    selected: () => [...chosen],
    bound: (id) => model.scenes.some((s) => s.opts.clip === id && s.elements.length),
    fields: () => !!$('v2fields').childElementCount,
    pickRegion(r) {
      if (!r || !boxes.length || !host.ready()) return false
      const p = host.project()
      const ids = boxes
        .filter(
          ({ cx, cy, el }) =>
            el.now.pickable !== false &&
            !lang.kinds[el.type]?.wide &&
            !lang.kinds[el.type]?.still &&
            cx >= r.x * p.width &&
            cy >= r.y * p.height &&
            cx < (r.x + r.width) * p.width &&
            cy < (r.y + r.height) * p.height
        )
        .map((b) => b.id)
      if (!ids.length) return false
      choose(ids)
      return true
    },
    select(ids = []) {
      choose(ids, true)
    },
    key(e) {
      const field = side.contains(e.target)
      const mod = e.metaKey || e.ctrlKey
      if (field && mod && ['KeyZ', 'KeyY'].includes(e.code) && !e.isComposing) {
        e.preventDefault()
        if (!e.repeat) $(e.code === 'KeyY' || e.shiftKey ? 'redo' : 'undo').click()
        return true
      }
      if (e.key === 'Escape' && field && !e.isComposing) e.target.blur()
      else if (field) return true
      if (e.key === 'Escape' && chosen.length && !e.isComposing) {
        choose([])
        return true
      }
      if (e.target.closest?.('input, textarea, select, dialog') || e.isComposing) return false
      if (!chosen.length || !boxes.length) return false
      if (e.key === 'Delete' || e.key === 'Backspace') {
        e.preventDefault()
        remove()
        return true
      }
      const dir = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[e.key]
      if (!dir || mod) return false
      e.preventDefault()
      const p = host.project(),
        k = e.shiftKey ? 10 : 1
      const ops = []
      for (const el of chosen.map(element)) {
        if (!el || lang.kinds[el.type]?.still) continue
        const yKey = el.type === 'ridge' ? 'base' : 'y'
        if (dir[0] && el.type !== 'ridge' && !el.driven?.x)
          ops.push({
            op: 'set',
            id: el.id,
            key: 'x',
            value: Math.round((startOf(el, 'x') + (dir[0] * k) / p.width) * 10000) / 10000,
          })
        if (dir[1] && !el.driven?.[yKey])
          ops.push({
            op: 'set',
            id: el.id,
            key: yKey,
            value: Math.round((startOf(el, yKey) + (dir[1] * k) / p.height) * 10000) / 10000,
          })
      }
      if (ops.length) apply(ops)
      return true
    },
  }
}
