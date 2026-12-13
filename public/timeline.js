import {
  retimeLayers,
  alignDecisions,
  waveBars,
  tracks,
  laneAccepts,
  lengthOf,
  findSpace,
  checkLayers,
  cutAt,
  primaryOf,
  adjustClip,
  placementGrip,
  snap,
} from './multitrack.js'
import { cueReference, referenceKey } from './references.js'
import { editCaption, verifyDecisions } from './changes.js'
const $ = (id) => document.getElementById(id)
const put = (parent, tag, cls, text) => {
  const e = document.createElement(tag)
  if (cls) e.className = cls
  if (text != null) e.textContent = text
  parent.append(e)
  return e
}
const uid = () => crypto.randomUUID()
const copy = structuredClone
const clamp = (v, max) => Math.max(0, Math.min(max, v))
export function timeline({
  get,
  options,
  draft,
  cursor,
  api,
  isCut,
  canStepProposal,
  mark,
  tab,
  toast,
  stop,
  bin,
  block,
  clock,
  seek,
}) {
  const incoming = new Set()
  let referenced = new Set()
  let undo = [],
    redo = [],
    selected = null,
    snapping = true,
    busy = false
  const fps = () => get().analysis?.meta.fps || 30
  const playingFrame = () => Math.round(cursor() * fps())
  const main = (e) =>
    e?.spans.map((s, i) => ({
      ...s,
      id: s.id || 's' + i,
      asset: 'main',
      track: 'v1',
      frames: s.to - s.from,
    })) || []
  const clips = () => [...main(draft()), ...(draft()?.layers || [])]
  const active = () => clips().find((c) => c.id === selected)
  function take(c) {
    return c?.track === 'v1'
      ? get().analysis?.reel?.shots.find((t) => t.pos <= c.from && c.to <= t.pos + t.count)
      : undefined
  }
  const enabled = () =>
    !!draft() && get().status !== 'working' && !document.body.classList.contains('showtime')
  const seconds = (f) => +(f / fps()).toFixed(3)
  const targets = () => [
    0,
    playingFrame(),
    draft().frames,
    ...clips()
      .filter((c) => c.id !== selected)
      .flatMap((c) => [c.at, c.at + c.frames]),
  ]
  function buttons() {
    const off = !enabled()
    const shared = !undo.length && !redo.length && canStepProposal()
    const back = shared && get().proposalUndo,
      forward = shared && get().proposalRedo
    $('undo').disabled = off || (!undo.length && !back)
    $('redo').disabled = off || (!redo.length && !forward)
    $('undo').title = back ? '撤销上一次协作提案 ⌘Z' : '撤销 ⌘Z'
    $('redo').title = forward ? '重做协作提案 ⇧⌘Z' : '重做 ⇧⌘Z'
    $('blade').disabled = off
    $('erase').disabled = $('duplicate').disabled = off || !active()
    $('magnet').setAttribute('aria-pressed', String(snapping))
  }
  function remember() {
    return { opt: copy(options()), selected, time: cursor() }
  }
  function rememberText() {
    undo.push(remember())
    redo = []
    if (undo.length > 80) undo.shift()
    buttons()
  }
  function reset() {
    undo = []
    redo = []
    selected = get().selection?.clip || null
    buttons()
    inspect()
  }
  // A single clip owns the inspector, but all referenced targets stay visible.
  function markReference(node, key) {
    node.dataset.ref = key
    node.setAttribute('oai-annotatable', node.getAttribute('aria-label') || node.title || key)
    node.setAttribute(
      'oai-annotation-metadata',
      JSON.stringify({
        project: get().id,
        version: get().version,
        revision: get().revision,
        reference: key,
      })
    )
    node.setAttribute('aria-pressed', String(referenced.has(key)))
  }
  function references(keys) {
    if (keys.length === referenced.size && keys.every((key) => referenced.has(key))) return
    referenced = new Set(keys)
    for (const node of document.querySelectorAll('#tracks [data-ref]'))
      node.setAttribute('aria-pressed', String(referenced.has(node.dataset.ref)))
  }
  function highlight() {
    for (const el of document.querySelectorAll('.clip[data-clip]'))
      el.classList.toggle('selected', el.dataset.clip === selected)
    buttons()
  }
  function select(c, show = true, event) {
    selected = c?.id ?? null
    bin.hide()
    const shot = take(c)
    bin.choose(
      c
        ? {
            asset: shot?.asset || c.asset,
            clip: c.id,
            track: c.track,
            at: c.at,
            frames: c.frames,
            from: c.from - (shot?.pos || 0),
          }
        : null,
      event
    )
    highlight()
    inspect()
    if (c && show) tab('inspector')
  }
  function chooseCaption(cue, event) {
    if (!cue) return
    bin.hide()
    selected = null
    highlight()
    bin.choose(cueReference(cue, fps()), event)
  }
  function chooseAsset(item) {
    selected = null
    highlight()
    inspect(item)
    if (item) tab('inspector')
  }
  // A box changes editing targets without seeking, opening a different tab
  // or replacing the image that the user just captured.
  function focusRegion(refs) {
    const items = refs.filter((r) => r.asset && !r.decision && !r.original)
    const prior = referenceKey(get().selection)
    const focus = items.find((r) => referenceKey(r) === prior) || items.find((r) => r.clip) || items[0]
    selected = focus?.clip || null
    if (focus) {
      const { asset, clip, track, at, frames, from, cue } = focus
      get().selection = { asset, clip, track, at, frames, from, cue }
    } else get().selection = null
    highlight()
    inspect()
    return get().selection
  }
  function line(frame) {
    $('snapLine').hidden = frame == null
    if (frame != null) {
      $('snapLine').style.left = (100 * frame) / draft().frames + '%'
      $('snapLine').dataset.time = clock(seconds(frame))
    }
  }
  const safe =
    (fn) =>
    async (...args) => {
      try {
        await fn(...args)
      } catch (e) {
        toast(e.message)
      }
    }
  async function apply(opt, id, t = cursor(), type = 'edit', check, editorRequest) {
    if (!enabled() || busy) throw Error('请等当前编辑完成')
    const prev = remember(),
      job = get()
    busy = true
    stop()
    $('movie').pause()
    try {
      const data = await api('preview', { options: opt, version: job.version, editorRequest })
      check?.()
      if (get() !== job) return
      if (type === 'undo') {
        redo.push(prev)
        undo.pop()
      } else if (type === 'redo') {
        undo.push(prev)
        redo.pop()
      } else {
        undo.push(prev)
        redo = []
        if (undo.length > 80) undo.shift()
      }
      selected = id
      mark(opt, data, Math.min(t, (data.frames - 1) / fps()), type)
      const restoring = type === 'undo' || type === 'redo'
      if (type === 'sync' || type === 'assistant' || restoring) {
        if (selected || (restoring && get().selection?.cue == null))
          select(active(), false, { keepReferences: true })
        else {
          bin.choose(get().selection, { keepReferences: true })
          highlight()
          inspect()
        }
      } else select(active(), !!selected && type !== 'settings')
      if (restoring) toast(type === 'undo' ? '已撤销' : '已重做')
      if (type === 'edit' && opt.layers?.length < prev.opt.layers?.length && !id)
        toast('已移除 ' + (prev.opt.layers.length - opt.layers.length) + ' 个附加片段，可撤销')
    } finally {
      busy = false
      if (incoming.size && enabled()) queueMicrotask(safe(flushAssets))
    }
  }
  function change(c, edit) {
    const opt = copy(options())
    if (c.track === 'v1') {
      const rows = primaryOf(draft()),
        index = rows.findIndex((r) => r.id === c.id)
      if (index < 0) throw Error('主片已变化，请重选')
      edit(rows, index)
      if (!rows.length) throw Error('主轨至少保留一个片段')
      if (draft().layers?.length) opt.layers = retimeLayers(draft(), rows, draft().layers)
      opt.primary = rows.map(({ id, from, to, gain }) => ({
        id,
        from,
        to,
        ...(gain != null ? { gain } : {}),
      }))
    } else {
      const layers = copy(draft().layers || []),
        index = layers.findIndex((r) => r.id === c.id)
      if (index < 0) throw Error('片段已变化，请重选')
      edit(layers, index)
      checkLayers(layers, draft().frames)
      opt.layers = layers
    }
    return opt
  }
  async function replace(c, next, at = cursor()) {
    return apply(
      change(c, (list, i) => {
        list[i] = next
      }),
      next.id,
      at
    )
  }
  async function add(item, track, frame) {
    if (!enabled()) return toast('分析完成后可添加素材')
    if (!item?.revision) return toast('等待素材生成完成')
    if (item.main) {
      seek('source', 0)
      return
    }
    const wanted = track || (item.kind === 'audio' ? 'a2' : 'v2')
    if (!laneAccepts(item, wanted)) throw Error('画面请拖到 V2 或 V3，声音请拖到 A2 或 A3')
    const ed = draft(),
      layers = copy(ed.layers || [])
    const total = ed.frames,
      start = clamp(frame ?? (isCut() ? playingFrame() : 0), total - 1)
    const length = Math.min(
      lengthOf(item, fps()),
      Math.round((item.kind === 'image' ? 3 : ed.duration) * fps())
    )
    const space = findSpace(layers, wanted, start, length, total)
    if (space.frames < 1) throw Error('该轨道空间不足，试试另一轨')
    const clip = {
      id: uid(),
      asset: item.id,
      revision: item.revision,
      track: wanted,
      follow: wanted !== 'a2',
      from: 0,
      ...space,
    }
    if (wanted.startsWith('v')) clip.fit = wanted === 'v3' ? 'pip' : 'cover'
    else clip.gain = wanted === 'a2' ? 0.32 : 1
    layers.push(clip)
    await apply({ ...options(), layers }, clip.id, space.at / fps())
  }
  async function split() {
    if (!enabled()) return
    const at = playingFrame()
    const c = active() ?? main(draft()).find((s) => s.at <= at && at < s.at + s.frames)
    if (!c || !isCut()) throw Error('先在成片时间线上定位剪点')
    const id = uid()
    const opt = change(c, (rows, i) => rows.splice(i, 1, ...cutAt(c, at, id)))
    await apply(opt, id, at / fps())
  }
  async function erase() {
    const c = active()
    if (!c) return
    const opt = change(c, (rows, i) => rows.splice(i, 1))
    await apply(opt, null, c.at / fps())
  }
  async function duplicate() {
    const c = active()
    if (!c) return
    const id = uid(),
      at = c.at + c.frames
    const opt = change(c, (rows, i) => {
      const next = { ...rows[i], id }
      if (c.track !== 'v1') {
        const space = findSpace(rows, c.track, at, c.frames, draft().frames)
        if (space.frames < c.frames) throw Error('后方空间不足，先移至空白处')
        next.at = space.at
      }
      rows.splice(i + 1, 0, next)
    })
    await apply(opt, id, at / fps())
  }
  async function move(c, delta) {
    if (c.track !== 'v1') return replace(c, { ...c, at: c.at + delta }, (c.at + delta) / fps())
    let t
    const opt = change(c, (rows, i) => {
      const k = clamp(i + delta, rows.length - 1)
      rows.splice(k, 0, rows.splice(i, 1)[0])
      t = rows.slice(0, k).reduce((s, r) => s + r.to - r.from, 0) / fps()
    })
    await apply(opt, c.id, t)
  }
  function inspect(item) {
    const box = $('inspector')
    delete box.dataset.ref
    box.replaceChildren()
    const c = active()
    const shot = take(c)
    item = item || bin.getItem(shot?.asset || c?.asset || get().selection?.asset, c?.revision)
    if (!item) {
      put(box, 'p', '', '点选素材查看预览。将素材拖到下方空轨，或选中片段后拖动两端进行裁剪。')
      if (options()?.primary) {
        const reset = put(box, 'button', '', '回到自动剪点')
        reset.onclick = safe(() => {
          const opt = copy(options())
          if (get().analysis?.reel) opt.primary = copy(get().analysis.reel.primary)
          else delete opt.primary
          return apply(opt, null)
        })
      }
      return
    }
    box.dataset.ref = c ? 'clip/' + c.id : 'asset/' + item.id
    put(box, 'h3', '', item.name)
    if (!c) {
      if (item.revision) put(box, 'img', '').src = bin.poster(item)
      const info = [
        item.width ? item.width + ' × ' + item.height : null,
        item.duration ? seconds(Math.round(item.duration * fps())) + ' 秒' : null,
        item.codec,
        item.message,
      ].filter(Boolean)
      put(box, 'p', '', info.join('  ·  ') || '等待生成')
      if (item.codeName) put(box, 'p', '', '关联源码  ·  ' + item.codeName)
      const group = put(box, 'div', 'group')
      for (const t of tracks.filter((t) => !item.main && item.revision && laneAccepts(item, t))) {
        const btn = put(
          group,
          'button',
          '',
          { v2: '覆盖画面', v3: '画中画', a2: '添加配乐', a3: '音效轨' }[t]
        )
        btn.onclick = safe(() => add(item, t))
      }
      if (item.main) put(group, 'button', '', '查看原片').onclick = () => seek('source', 0)
      return
    }
    put(
      box,
      'p',
      '',
      c.track.toUpperCase() +
        '   /   ' +
        c.frames +
        ' 帧   /   ' +
        clock(c.at / fps()) +
        ' – ' +
        clock((c.at + c.frames) / fps())
    )
    function field(label, value, change, props = {}) {
      const row = put(box, 'label', '', label)
      const el = put(row, 'input')
      Object.assign(el, { type: 'number', min: 0, step: 0.001, value, ...props })
      el.onchange = safe(async () => {
        if (el.value === '' || !Number.isFinite(+el.value)) {
          inspect()
          return
        }
        try {
          await change(+el.value)
        } finally {
          inspect()
        }
      })
    }
    function selectField(label, value, choices, fn) {
      const control = put(put(box, 'label', '', label), 'select')
      for (const [key, text] of Object.entries(choices)) put(control, 'option', '', text).value = key
      control.value = value
      control.onchange = safe(async () => {
        try {
          await fn(control.value)
        } finally {
          inspect()
        }
      })
    }
    const primary = c.track === 'v1',
      limit = shot ? shot.pos + shot.count : lengthOf(item, fps())
    if (shot)
      put(
        box,
        'p',
        '',
        '原视频 ' +
          clock((shot.first + c.from - shot.pos) / fps()) +
          ' – ' +
          clock((shot.first + c.to - shot.pos) / fps())
      )
    if (!primary) {
      selectField(
        '目标轨道',
        c.track,
        Object.fromEntries(tracks.filter((t) => t[0] === c.track[0]).map((t) => [t, t.toUpperCase()])),
        (track) => replace(c, { ...c, track })
      )
      selectField(
        '主轨调整时',
        c.follow ? 'follow' : 'fixed',
        { follow: '跟随主片段', fixed: '固定时间' },
        (v) => replace(c, { ...c, follow: v === 'follow' })
      )
      const latest = bin.getItem(c.asset)
      if (latest.revision > item.revision) {
        const relink = put(box, 'button', '', '改用新版 v' + latest.revision)
        relink.onclick = safe(() => {
          if (c.from + c.frames > lengthOf(latest, fps())) throw Error('新版素材更短，请先缩短片段')
          return replace(c, { ...c, revision: latest.revision })
        })
      }
      field('位置 / 秒', seconds(c.at), (t) => replace(c, { ...c, at: Math.round(t * fps()) }, t))
    }
    if (item.kind !== 'image')
      field('素材入点 / 秒', seconds(c.from - (shot?.pos || 0)), (t) => {
        const from = Math.round(t * fps()) + (shot?.pos || 0)
        if (t < 0 || from + c.frames > limit) throw Error('入点超出素材范围')
        return replace(c, { ...c, from, ...(primary ? { to: from + c.frames } : {}) })
      })
    field('时长 / 秒', seconds(c.frames), (t) => {
      const n = Math.round(t * fps())
      if (n < 1 || n + c.from > limit) throw Error('时长超出素材范围')
      return replace(c, primary ? { ...c, to: c.from + n } : { ...c, frames: n })
    })
    if (primary || c.track.startsWith('a'))
      field('音量 / %', Math.round((c.gain ?? 1) * 100), (v) => replace(c, { ...c, gain: v / 100 }), {
        max: 200,
        step: 1,
      })
    else {
      selectField(
        '画面填充',
        c.fit || 'cover',
        { cover: '铺满画面', contain: '完整显示', pip: '画中画' },
        (fit) => replace(c, { ...c, fit })
      )
      if (c.fit === 'pip') {
        for (const [k, name, d] of [
          ['scale', '缩放 / %', 0.36],
          ['x', '水平位置 / %', 0.96],
          ['y', '垂直位置 / %', 0.08],
        ])
          field(name, Math.round((c[k] ?? d) * 100), (v) => replace(c, { ...c, [k]: v / 100 }), {
            step: 1,
            max: 100,
            min: k === 'scale' ? 10 : 0,
          })
      }
      field(
        '不透明度 / %',
        Math.round((c.opacity ?? 1) * 100),
        (v) => replace(c, { ...c, opacity: v / 100 }),
        { step: 1, max: 100 }
      )
    }
    const actions = put(box, 'div', 'group')
    for (const [label, fn] of [
      [primary ? '前移一段' : '← 1 帧', () => move(c, -1)],
      [primary ? '后移一段' : '1 帧 →', () => move(c, 1)],
      ['分割', split],
      ['复制', duplicate],
      ['删除', erase],
    ]) {
      put(actions, 'button', '', label).onclick = safe(fn)
    }
    if (options().primary && primary)
      put(actions, 'button', '', '恢复自动剪点').onclick = safe(() => {
        const opt = copy(options())
        delete opt.primary
        return apply(opt, null)
      })
    if (item.codeName) put(box, 'p', '', '关联源码  ·  ' + item.codeName + '  /  素材版本 ' + item.revision)
  }

  function drag(e, c, node) {
    if (e.button !== 0 || !enabled()) return
    e.preventDefault()
    e.stopPropagation()
    stop()
    $('movie').pause()
    select(c, true, e)
    const rect = $('tracks').getBoundingClientRect(),
      total = draft().frames,
      scale = total / rect.width
    const what = e.target.dataset.side || 'move'
    const primary = c.track === 'v1',
      shot = take(c),
      limit = shot ? shot.pos + shot.count : lengthOf(bin.getItem(c.asset, c.revision), fps())
    const anchors = targets(),
      box = node.getBoundingClientRect()
    let delta = 0,
      next = c,
      ghost = null,
      dest,
      did = false
    function locate(x, y) {
      let raw = Math.round((x - e.clientX) * scale)
      if (what === 'move' && primary) {
        const k = clamp(Math.round(((x - rect.left) / rect.width) * total), total)
        const list = main(draft()).filter((s) => s.id !== c.id)
        const slot = list.filter((s) => s.at + s.frames / 2 < k).length
        dest = slot
        line(list[slot]?.at ?? total)
        return raw
      }
      const target = c.at + (what === 'right' ? c.frames : 0)
      if (snapping && !e.altKey) {
        const snapped = snap(target + raw, anchors, Math.min(10, scale * 7))
        raw = snapped - target
      }
      if (shot && what === 'left') raw = Math.max(raw, shot.pos - c.from)
      next = adjustClip(c, what, raw, total, limit)
      if (!primary && what === 'move') {
        const lane = document.elementFromPoint(x, y)?.closest('.extra')?.id
        if (lane?.[0] === c.track[0]) next.track = lane
      }
      line(
        what === 'right'
          ? c.at + (primary ? next.to - next.from : next.frames)
          : what === 'left' && primary
            ? c.at + next.from - c.from
            : next.at
      )
      return raw
    }
    node.setPointerCapture(e.pointerId)
    node.onpointermove = (ev) => {
      if (!did && Math.hypot(ev.clientX - e.clientX, ev.clientY - e.clientY) < 3) return
      did = true
      if (!ghost) {
        ghost = node.cloneNode(true)
        ghost.classList.add('floating')
        Object.assign(ghost.style, {
          position: 'fixed',
          left: box.left + 'px',
          top: box.top + 'px',
          height: box.height + 'px',
          width: box.width + 'px',
          bottom: 'auto',
          pointerEvents: 'none',
          zIndex: 20,
        })
        document.body.append(ghost)
        node.style.opacity = '.35'
      }
      delta = locate(ev.clientX, ev.clientY)
      const left =
        what === 'right' ? 0 : what === 'left' ? next.from - c.from : primary ? delta : next.at - c.at
      ghost.style.left = box.left + left / scale + 'px'
      ghost.style.width =
        (what === 'move' ? box.width : (primary ? next.to - next.from : next.frames) / scale) + 'px'
      if (what === 'move')
        ghost.style.top =
          (primary ? box.top + ev.clientY - e.clientY : $(next.track).getBoundingClientRect().top) + 'px'
    }
    const finish = safe(async (ev) => {
      node.onpointerup = node.onpointercancel = node.onlostpointercapture = node.onpointermove = null
      ghost?.remove()
      node.style.opacity = ''
      line(null)
      if (ev.type !== 'pointerup') return
      if (!did) {
        if (!e.target.dataset.side)
          seek('cut', (clamp((ev.clientX - rect.left) / rect.width, 1) * total) / fps())
        return
      }
      if (primary && what === 'move') {
        const index = main(draft()).findIndex((s) => s.id === c.id)
        if (dest !== index) await move(c, dest - index)
      } else {
        const t =
          (next.at + (what === 'right' ? (primary ? next.to - next.from : next.frames) - 1 : 0)) / fps()
        await replace(c, next, t)
      }
    })
    node.onpointerup = node.onpointercancel = node.onlostpointercapture = finish
  }
  function hook(node, c) {
    node.classList.add('clip')
    node.dataset.clip = c.id
    node.classList.toggle('selected', selected === c.id)
    node.title =
      (take(c)?.name || bin.getItem(c.asset)?.name || '素材') +
      ' · ' +
      clock(c.at / fps()) +
      '  /  拖动调整，拖两端裁剪'
    node.tabIndex = 0
    node.setAttribute('role', 'button')
    node.setAttribute('aria-label', node.title)
    markReference(node, 'clip/' + c.id)
    for (const side of ['left', 'right']) put(node, 'i', 'edge').dataset.side = side
    node.onpointerdown = (e) => drag(e, c, node)
    node.onkeydown = (e) => {
      if (e.code === 'Enter' || e.code === 'Space') {
        e.preventDefault()
        e.stopPropagation()
        select(c, true, e)
        seek('cut', c.at / fps())
      }
    }
  }
  function rows(ed) {
    const busy = new Set(ed?.layers?.map((c) => c.track) || [])
    for (const t of tracks) document.body.classList.toggle('has-' + t, busy.has(t))
    document.body.classList.toggle('noSubs', !ed?.captions?.length)
    document.body.classList.toggle('silentSource', !get().analysis?.meta.audio)
  }
  function draw(ed) {
    const edit = isCut() && !!ed
    document.body.classList.toggle('editView', edit)
    for (const track of tracks) {
      const lane = $(track)
      lane.replaceChildren()
      lane.classList.toggle('empty', !ed?.layers?.some((c) => c.track === track))
      lane.dataset.hint = { v3: '拖入画中画或图片', v2: '拖入覆盖镜头', a2: '拖入配乐', a3: '拖入音效' }[
        track
      ]
    }
    if (!edit) return buttons()
    const rows = main(ed)
    for (const [i, node] of [...$('shots').children].entries()) if (rows[i]) hook(node, rows[i])
    for (const c of ed.layers || []) {
      const it = bin.getItem(c.asset, c.revision)
      const b = block(c.track, 'placed', c.at, c.frames, ed.frames)
      if (it?.revision && c.track[0] === 'v') {
        const count = Math.max(1, Math.min(32, Math.ceil(b.offsetWidth / 98)))
        for (let i = 0; i < count; i++) put(b, 'img', '').src = bin.poster(it)
      } else if (c.track[0] === 'a' && it?.wave) {
        const canvas = put(b, 'canvas', 'placedWave')
        const W = (canvas.width = Math.max(2, Math.min(16384, b.clientWidth * 2))),
          H = (canvas.height = 84)
        const ctx = canvas.getContext('2d')
        const wave = waveBars(it.wave, lengthOf(it, fps()), c, Math.ceil(W / 5))
        ctx.fillStyle = c.track === 'a2' ? '#8fb2e1' : '#aab8db'
        wave.forEach((v, j) => {
          const h = Math.max(2, v * H * 0.88)
          ctx.fillRect(5 * j, (H - h) / 2, 3.5, h)
        })
      }
      b.classList.toggle('follows', !!c.follow)
      put(b, 'span', 'clipName', (it?.name || '素材') + (it?.revision > 1 ? ' · v' + it.revision : ''))
      hook(b, c)
    }
    for (const [i, node] of [...$('subs').querySelectorAll('.sub')].entries()) {
      const cue = ed.captions[i]
      if (!cue) continue
      node.tabIndex = 0
      node.setAttribute('role', 'button')
      node.setAttribute('aria-label', '字幕 ' + cue.id + ' · ' + clock(cue.start) + ' · ' + cue.text)
      markReference(node, referenceKey(cueReference(cue, fps())))
      const selectCaption = (e) => {
        e.stopPropagation()
        e.preventDefault()
        chooseCaption(cue, e)
        tab('script')
        seek('cut', cue.start)
        const input = document.querySelector('[data-cue="' + cue.id + '"] textarea')
        input?.focus()
        input?.scrollIntoView({ block: 'nearest' })
      }
      node.onpointerdown = selectCaption
      node.onkeydown = (e) => {
        if (e.code === 'Enter' || e.code === 'Space') selectCaption(e)
      }
    }
    $('audio').onpointerdown = (e) => {
      if (!isCut()) return
      const r = $('audio').getBoundingClientRect()
      const f = Math.floor(((e.clientX - r.left) / r.width) * ed.frames)
      const item = rows.find((c) => f >= c.at && f < c.at + c.frames)
      if (item) select(item, true, e)
    }
    buttons()
  }
  // Internal drags use pointer capture so a long trip out of the bin works
  // in embedded webviews as well as in a full browser. Finder drops stay native.
  function dragMaterial(button, item) {
    let moved = false
    button.draggable = false
    button.onpointerdown = (e) => {
      moved = false
      if (e.button !== 0 || !e.isPrimary || !enabled()) return
      const id = e.pointerId,
        job = get()
      let floating = null,
        dest = null,
        preview = null
      const clearTarget = () => {
        preview?.remove()
        preview = null
        dest?.lane.classList.remove('over')
        dest = null
        line(null)
      }
      const update = (ev) => {
        if (!moved && Math.hypot(ev.clientX - e.clientX, ev.clientY - e.clientY) < 5) return
        ev.preventDefault()
        if (!moved) {
          moved = true
          stop()
          bin.hide()
          $('movie').pause()
          if (!isCut()) seek('cut', 0)
          document.body.classList.add(
            item.kind === 'audio' ? 'dragAudio' : item.audio ? 'dragAV' : 'dragPicture'
          )
          floating = put(document.body, 'div', 'binFloating')
          put(floating, 'img').src = bin.poster(item)
          put(floating, 'span', '', item.name)
        }
        clearTarget()
        const { clientX: x, clientY: y } = ev
        floating.style.transform =
          'translate(' + Math.max(0, Math.min(x + 9, innerWidth - 124)) + 'px,' + (y - 34) + 'px)'
        const node = document.elementFromPoint(x, y)
        const target = node?.closest('.extra,#shots,#audio')
        const track = target?.id === 'shots' ? 'v2' : target?.id === 'audio' ? 'a2' : target?.id
        if (!track || !laneAccepts(item, track)) return
        const ed = draft(),
          lane = $(track),
          rect = lane.getBoundingClientRect()
        if (!rect.height || !rect.width) return
        const at = Math.round(((x - rect.x) * ed.frames) / rect.width)
        const start = clamp(
          snapping && !ev.altKey ? snap(at, targets(), Math.min(10, (7 * ed.frames) / rect.width)) : at,
          ed.frames - 1
        )
        const n = Math.min(
          lengthOf(item, fps()),
          Math.round((item.kind === 'image' ? 3 : ed.duration) * fps())
        )
        const space = findSpace(ed.layers || [], track, start, n, ed.frames)
        if (space.frames < 1) return
        dest = { lane, at: space.at }
        lane.classList.add('over')
        preview = block(track, 'landing', space.at, space.frames, ed.frames, item.name)
        line(space.at)
      }
      const finish = (ev) => {
        button.onpointerup =
          button.onpointercancel =
          button.onlostpointercapture =
          button.onpointermove =
            null
        if (moved && ev.type === 'pointerup') update(ev)
        const place = dest
        clearTarget()
        floating?.remove()
        document.body.classList.remove('dragPicture', 'dragAudio', 'dragAV')
        if (!moved || ev.type !== 'pointerup' || get() !== job) return
        if (place) add(item, place.lane.id, place.at).catch((e) => toast(e.message))
        else toast(item.kind === 'audio' ? '请拖到有空位的音轨' : '请拖到有空位的画面轨道')
      }
      button.onpointermove = update
      button.onpointerup = button.onpointercancel = button.onlostpointercapture = finish
      button.setPointerCapture(id)
    }
    button.addEventListener(
      'click',
      (e) => {
        if (!moved || !e.detail) return
        moved = false
        e.preventDefault()
        e.stopImmediatePropagation()
      },
      true
    )
  }

  async function stepProposal(direction) {
    if (!enabled() || busy || !canStepProposal()) return
    const { id, version, revision } = get()
    busy = true
    try {
      await api('proposal-history', { direction, version, revision }, id)
    } finally {
      busy = false
    }
  }
  $('undo').onclick = safe(() => {
    const old = undo.at(-1)
    if (old) return apply(old.opt, old.selected, old.time, 'undo')
    if (get().proposalUndo) return stepProposal('undo')
  })
  $('redo').onclick = safe(() => {
    const old = redo.at(-1)
    if (old) return apply(old.opt, old.selected, old.time, 'redo')
    if (get().proposalRedo) return stepProposal('redo')
  })
  $('magnet').onclick = () => {
    snapping = !snapping
    buttons()
  }
  $('blade').onclick = safe(split)
  $('erase').onclick = safe(erase)
  $('duplicate').onclick = safe(duplicate)
  document.addEventListener('keydown', (e) => {
    if (e.target.closest('input,select,textarea,dialog') || document.querySelector('dialog[open]')) return
    if (e.key === 'Escape') {
      if (document.querySelector('#selectionList:popover-open')) return
      if (bin.isOpen()) bin.hide()
      else select(null)
      return
    }
    if (bin.isOpen() || !enabled()) return
    const cmd = e.metaKey || e.ctrlKey
    const action = cmd
      ? { KeyB: 'blade', KeyD: 'duplicate', KeyZ: e.shiftKey ? 'redo' : 'undo', KeyY: 'redo' }[e.code]
      : ['Delete', 'Backspace'].includes(e.key) && selected
        ? 'erase'
        : null
    if (action) {
      e.preventDefault()
      $(action).click()
    }
  })
  async function updated(item) {
    incoming.add(item.id)
    await flushAssets()
  }
  async function flushAssets() {
    if (!draft() || busy || !enabled()) return
    const ids = new Set(incoming)
    incoming.clear()
    const invalid = new Set()
    const todo = (draft().layers || []).filter((c) => {
      const item = bin.getItem(c.asset)
      return ids.has(c.asset) && item?.revision && c.revision !== item.revision
    })
    for (const c of todo) {
      const item = bin.getItem(c.asset)
      if (!laneAccepts(item, c.track) || c.from + c.frames > lengthOf(item, fps())) invalid.add(c.asset)
    }
    const changed = todo.filter((c) => !invalid.has(c.asset))
    if (changed.length) {
      const layers = draft().layers.map((c) =>
        changed.includes(c) ? { ...c, revision: bin.getItem(c.asset).revision } : c
      )
      await apply({ ...options(), layers }, selected, cursor(), 'sync')
      toast('素材已更新 · 时间线同步 ' + changed.length + ' 处，应用后另存新版本')
    } else inspect()
    if (invalid.size) toast('新版长度或音轨有变，已保留原片段。可在属性中缩短后切换版本。')
  }
  // Animate the actual placed elements between two accepted proposal states.
  // These dimensions share the same coordinate space as manual trimming.
  function reconcile(before) {
    const next = draft()
    if (!before || !next || !isCut() || matchMedia('(prefers-reduced-motion: reduce)').matches) return
    const added = []
    for (const clip of next.layers || []) {
      const old = before.layers?.find((c) => c.id === clip.id)
      if (!old) {
        added.push(clip)
        continue
      }
      const grip = placementGrip(old, clip)
      if (grip === null) continue
      const lane = $(clip.track)
      const block = [...lane.children].find((node) => node.dataset.clip === clip.id)
      if (!block || !lane.offsetWidth) continue
      const pointer = put(lane, 'span', 'pointer editGrip')
      pointer.setAttribute('aria-hidden', 'true')
      pointer.innerHTML = '<svg><use href="#cursor"/></svg>'
      const tone = clip.track[0] === 'v' ? '#ffad75' : '#79dbf2'
      pointer.style.setProperty('--tone', tone)
      // Audio rows can be shorter than the pointer. Paint in viewport space
      // so the tip still hits the waveform without clipping the two wings.
      const rect = lane.getBoundingClientRect()
      pointer.style.top = rect.y + rect.height * 0.3 + 'px'
      const pct = (value, total) => (100 * value) / total + '%'
      const position = (c, n) => ({ left: pct(c.at, n), width: pct(c.frames, n) })
      const tip = (c, n) => rect.x + (rect.width * (c.at + grip * c.frames)) / n + 'px'
      const start = tip(old, before.frames),
        end = tip(clip, next.frames)
      const timing = { duration: 880, easing: 'linear' }
      const easing = 'cubic-bezier(.5,.08,.2,1)'
      const move = block.animate(
        [
          { ...position(old, before.frames), offset: 0 },
          { ...position(old, before.frames), offset: 0.16, easing, boxShadow: 'inset 0 0 0 2px ' + tone },
          { ...position(clip, next.frames), offset: 0.83, boxShadow: 'inset 0 0 0 2px ' + tone },
          { ...position(clip, next.frames) },
        ],
        timing
      )
      const cursor = pointer.animate(
        [
          { left: start, opacity: 0, transform: 'translate(8px, -5px)' },
          { left: start, opacity: 1, transform: 'none', offset: 0.16, easing },
          { left: end, opacity: 1, transform: 'none', offset: 0.83 },
          { left: end, opacity: 0, transform: 'translate(5px, -6px)' },
        ],
        timing
      )
      const finish = () => {
        cursor.cancel()
        pointer.remove()
        block.removeEventListener('pointerdown', interrupt)
        $('rail').removeEventListener('scroll', interrupt)
      }
      const interrupt = () => move.finish()
      block.addEventListener('pointerdown', interrupt, { once: true })
      $('rail').addEventListener('scroll', interrupt, { once: true })
      move.onfinish = move.oncancel = finish
    }
    deliver(added)
  }
  function deliver(layers = []) {
    if (!layers?.length || !draft() || matchMedia('(prefers-reduced-motion: reduce)').matches) return
    for (const [i, layer] of layers.entries()) {
      const item = bin.getItem(layer.asset, layer.revision)
      const origin = document.querySelector('[data-asset="' + layer.asset + '"] .assetTile')
      const target = $(layer.track)
      if (!origin || !item || !target) continue
      const a = origin.getBoundingClientRect(),
        b = target.getBoundingClientRect()
      if (!b.width || !a.width || !a.height) continue
      const width = Math.max(20, (b.width * layer.frames) / draft().frames)
      const x = b.x + (b.width * layer.at) / draft().frames
      const flight = put(document.body, 'div', 'materialFlight')
      flight.innerHTML = '<svg aria-hidden="true"><use href="#cursor"/></svg>'
      const thumb = put(flight, 'img')
      thumb.src = bin.poster(item)
      put(flight, 'span', '', item.name)
      const color = layer.track[0] === 'v' ? '#ffad75' : '#79dbf2'
      flight.style.setProperty('--tone', color)
      flight.style.visibility = 'hidden'
      const source = { left: a.x + 'px', top: a.y + 'px', width: a.width + 'px', height: a.height + 'px' }
      const destination = { left: x + 'px', top: b.y + 'px', width: width + 'px', height: b.height + 'px' }
      const timing = {
        duration: 950,
        delay: (i % 12) * 95,
        fill: 'none',
        easing: 'linear',
      }
      const placed = [...target.children].find((node) => node.dataset.clip === layer.id)
      placed?.animate([{ visibility: 'hidden' }, { visibility: 'hidden' }], {
        duration: timing.delay + timing.duration * 0.87,
      })
      const anim = flight.animate(
        [
          { ...source, visibility: 'visible' },
          { ...source, visibility: 'visible', offset: 0.12, easing: 'ease-in-out' },
          { ...destination, visibility: 'visible', offset: 0.87 },
          { ...destination, visibility: 'visible' },
        ],
        timing
      )
      anim.onfinish = anim.oncancel = () => flight.remove()
    }
  }
  return {
    async preview({ layers, primary, captions, settings, decisions, editorRequest }, at, check) {
      const before = draft(),
        next = copy(options())
      if (layers) next.layers = layers
      if (primary) next.primary = primary
      if (settings) {
        Object.assign(next, settings)
        const { layers: original, ...base } = next
        const after = await api('preview', { options: base, version: get().version, editorRequest })
        check()
        verifyDecisions(get().analysis, after, decisions)
        if (original?.length) next.layers = alignDecisions(before, after)
      }
      for (const { cue, text } of captions) editCaption(next, cue, text)
      await apply(next, settings ? null : selected, at / fps(), 'assistant', check, editorRequest)
      reconcile(before)
      toast('已更新选区 · 可撤销，应用后另存新版')
    },
    revise: (opt) => apply(opt, selected, cursor(), 'settings'),
    rememberText,
    references,
    focusRegion,
    draw,
    rows,
    select,
    dragMaterial,
    chooseAsset,
    chooseCaption,
    reset,
    reconcile,
    deliver,
    updated: safe(updated),
    add: safe(add),
    inspect,
    buttons,
  }
}
