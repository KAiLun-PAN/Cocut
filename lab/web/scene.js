// CoCut keeps editable graphics as optional scene text. The text is the only
// truth: the monitor draws what it says, and every GUI gesture or agent step
// is a small rewrite of it. The language is the call-and-literal subset of
// JavaScript, read by this parser and never evaluated, so a scene file can
// not run anything in the page.
export const sceneLang = (() => {
  const ident = /[A-Za-z_$\u4e00-\u9fff][\w$\u4e00-\u9fff]*/y
  const number = /-?(?:\d+\.?\d*|\.\d+)(?:e[-+]?\d+)?/iy

  function parse(src) {
    let i = 0
    const fail = (message, at = i) => {
      const e = Error(message)
      e.at = at
      throw e
    }
    function space() {
      for (;;) {
        const ch = src[i]
        if (ch === ' ' || ch === '\n' || ch === '\t' || ch === '\r' || ch === ';') i++
        else if (ch === '/' && src[i + 1] === '/') {
          const end = src.indexOf('\n', i)
          i = end < 0 ? src.length : end
        } else if (ch === '/' && src[i + 1] === '*') {
          const end = src.indexOf('*/', i + 2)
          if (end < 0) fail('注释没有结束')
          i = end + 2
        } else return
      }
    }
    function string() {
      const quote = src[i],
        s = i
      let v = ''
      i++
      for (;;) {
        const ch = src[i]
        if (ch === undefined || ch === '\n') fail('字符串没有结束', s)
        if (ch === quote) break
        if (ch === '\\') {
          const next = src[i + 1]
          v += next === 'n' ? '\n' : next === 't' ? '\t' : next
          i += 2
        } else {
          v += ch
          i++
        }
      }
      i++
      return { t: 'str', v, s, e: i }
    }
    function value() {
      space()
      const s = i,
        ch = src[i]
      if (ch === undefined) fail('代码不完整')
      if (ch === "'" || ch === '"') return string()
      if (ch === '[') {
        i++
        const items = []
        for (;;) {
          space()
          if (src[i] === ']') break
          items.push(value())
          space()
          if (src[i] === ',') i++
          else if (src[i] !== ']') fail('这里需要 , 或 ]')
        }
        i++
        return { t: 'arr', items, s, e: i }
      }
      if (ch === '{') {
        i++
        const props = []
        for (;;) {
          space()
          if (src[i] === '}') break
          const ks = i
          let key
          if (src[i] === "'" || src[i] === '"') key = string().v
          else {
            ident.lastIndex = i
            const m = ident.exec(src)
            if (!m) fail('这里需要属性名')
            key = m[0]
            i += key.length
          }
          const ke = i
          space()
          if (src[i] !== ':') fail('属性名后面需要 :')
          i++
          const v = value()
          props.push({ key, ks, ke, value: v, s: ks, e: v.e })
          space()
          if (src[i] === ',') i++
          else if (src[i] !== '}') fail('这里需要 , 或 }')
        }
        i++
        return { t: 'obj', props, s, e: i }
      }
      number.lastIndex = i
      const n = number.exec(src)
      if (n) {
        i += n[0].length
        return { t: 'num', v: Number(n[0]), s, e: i }
      }
      ident.lastIndex = i
      const m = ident.exec(src)
      if (!m) fail('看不懂这里的写法')
      i += m[0].length
      const name = m[0]
      if (name === 'true' || name === 'false') return { t: 'bool', v: name === 'true', s, e: i }
      if (name === 'null') return { t: 'null', v: null, s, e: i }
      space()
      if (src[i] !== '(') fail('只支持 名称(参数) 形式的调用', s)
      i++
      const args = []
      for (;;) {
        space()
        if (src[i] === ')') break
        args.push(value())
        space()
        if (src[i] === ',') i++
        else if (src[i] !== ')') fail('这里需要 , 或 )')
      }
      i++
      return { t: 'call', name, args, s, e: i }
    }
    const calls = []
    for (;;) {
      space()
      if (i >= src.length) break
      const node = value()
      if (node.t !== 'call') fail('最外层只能写 scene(…) 或 control(…)', node.s)
      calls.push(node)
    }
    return calls
  }

  const plain = (n) =>
    n.t === 'arr'
      ? n.items.map(plain)
      : n.t === 'obj'
        ? Object.fromEntries(n.props.map((p) => [p.key, plain(p.value)]))
        : n.t === 'call'
          ? { call: n.name, args: n.args.map(plain) }
          : n.v

  const hex = (c) => {
    const m = /^#([\da-f]{3,8})$/i.exec(c || '')
    if (!m) return [255, 255, 255, 1]
    let h = m[1]
    if (h.length <= 4) h = [...h].map((x) => x + x).join('')
    const n = (k) => parseInt(h.slice(k, k + 2), 16)
    return [n(0), n(2), n(4), h.length >= 8 ? n(6) / 255 : 1]
  }
  const two = (v) =>
    Math.round(Math.max(0, Math.min(255, v)))
      .toString(16)
      .padStart(2, '0')
  const rgb = ([r, g, b, a = 1]) => '#' + two(r) + two(g) + two(b) + (a < 0.999 ? two(a * 255) : '')
  const blend = (a, b, f) => {
    if (typeof a === 'number' && typeof b === 'number') return a + (b - a) * f
    if (typeof a === 'string' && typeof b === 'string' && a[0] === '#' && b[0] === '#') {
      const x = hex(a),
        y = hex(b)
      return rgb(x.map((v, k) => v + (y[k] - v) * f))
    }
    return f < 0.5 ? a : b
  }

  // One pass from syntax to what the engine draws. A control rewrites nothing:
  // its value is laid over the element's own properties at draw time.
  function read(src) {
    let calls
    try {
      calls = parse(src)
    } catch (e) {
      const at = e.at ?? 0
      return { ok: false, error: e.message, at, line: src.slice(0, at).split('\n').length }
    }
    const scenes = [],
      controls = [],
      elements = [],
      counts = {}
    const fresh = (type, wanted) => {
      if (typeof wanted === 'string' && wanted && !elements.some((x) => x.id === wanted)) return wanted
      let id
      do {
        counts[type] = (counts[type] || 0) + 1
        id = type + counts[type]
      } while (elements.some((x) => x.id === id))
      return id
    }
    for (const call of calls) {
      if (call.name === 'scene') {
        const [name, opts, list] = call.args
        if (name?.t !== 'str' || opts?.t !== 'obj' || list?.t !== 'arr')
          return fault(src, 'scene 的写法是 scene(名称, { at 或 clip }, [元素…])', call.s)
        const scene = { name: name.v, opts: plain(opts), node: call, obj: opts, list, elements: [] }
        for (const item of list.items) {
          if (item.t !== 'call') return fault(src, '场景里只能放元素，例如 text(…)、sun(…)', item.s)
          const hasText = item.args[0]?.t === 'str'
          const obj = item.args[hasText ? 1 : 0]
          if (item.args.length > (hasText ? 2 : 1) || (obj && obj.t !== 'obj'))
            return fault(src, item.name + ' 的参数需要写成 { 属性: 值 }', item.s)
          const props = obj ? plain(obj) : {}
          const el = {
            type: item.name,
            id: fresh(item.name, props.id),
            props,
            text: hasText ? item.args[0].v : undefined,
            textNode: hasText ? item.args[0] : undefined,
            node: item,
            obj,
            scene,
          }
          el.now = { ...props }
          scene.elements.push(el)
          elements.push(el)
        }
        scenes.push(scene)
      } else if (call.name === 'control') {
        const [label, opts] = call.args
        if (label?.t !== 'str' || opts?.t !== 'obj')
          return fault(src, 'control 的写法是 control(名称, { type, value, drive })', call.s)
        const props = plain(opts)
        controls.push({
          label: label.v,
          id: props.id || 'control' + (controls.length + 1),
          props,
          node: call,
          obj: opts,
        })
      } else return fault(src, '不认识 ' + call.name + '(…)，最外层可以写 scene 或 control', call.s)
    }
    for (const c of controls) {
      const { type = 'slider', min = 0, max = 1, drive, bind } = c.props
      const v = c.props.value
      const targets =
        drive && typeof drive === 'object' && !Array.isArray(drive)
          ? Object.entries(drive)
          : Array.isArray(drive)
            ? drive.map((k) => [k, null])
            : []
      if (typeof bind === 'string') targets.push([bind, null])
      c.targets = []
      for (const [path, range] of targets) {
        const dot = String(path).lastIndexOf('.')
        const el = elements.find((x) => x.id === String(path).slice(0, dot))
        if (!el || dot < 0) continue
        const key = String(path).slice(dot + 1)
        let out = v
        if (Array.isArray(range) && range.length === 2) {
          const f =
            type === 'toggle'
              ? v
                ? 1
                : 0
              : max === min
                ? 0
                : Math.max(0, Math.min(1, (Number(v) - min) / (max - min)))
          out = blend(range[0], range[1], f)
        }
        if (out === undefined) continue
        el.now[key] = out
        ;(el.driven ||= {})[key] = c
        c.targets.push({ el, key })
      }
    }
    return { ok: true, scenes, controls, elements, src }
  }
  function fault(src, error, at) {
    return { ok: false, error, at, line: src.slice(0, at).split('\n').length }
  }

  // Sliders may use subpixel steps even above 100. Display rounding must
  // never change the literal persisted to the scene.
  function write(v) {
    if (typeof v === 'number') return Number.isFinite(v) ? String(v) : '0'
    if (typeof v === 'string')
      return "'" + v.replace(/\\/g, '\\\\').replace(/'/g, "\\'").replace(/\n/g, '\\n') + "'"
    if (Array.isArray(v)) return '[' + v.map(write).join(', ') + ']'
    if (v && typeof v === 'object')
      return (
        '{ ' +
        Object.entries(v)
          .map(([k, x]) => (/^[A-Za-z_$][\w$]*$/.test(k) ? k : write(k)) + ': ' + write(x))
          .join(', ') +
        ' }'
      )
    return String(v)
  }
  const lineStart = (src, at) => src.lastIndexOf('\n', at - 1) + 1
  const indentAt = (src, at) => /^[ \t]*/.exec(src.slice(lineStart(src, at)))[0]

  // Every rewrite returns new text and touches only the token it names.
  function setProp(src, obj, key, value) {
    const text = write(value)
    const old = obj.props.find((p) => p.key === key)
    if (old) return src.slice(0, old.value.s) + text + src.slice(old.value.e)
    const last = obj.props.at(-1)
    if (!last) return src.slice(0, obj.s) + '{ ' + key + ': ' + text + ' }' + src.slice(obj.e)
    const multi = src.slice(obj.s, obj.e).includes('\n')
    const tail = src.slice(last.e, obj.e - 1)
    const comma = tail.includes(',')
    if (multi) {
      const pad = indentAt(src, last.s)
      const at = last.e + (comma ? tail.indexOf(',') + 1 : 0)
      return src.slice(0, at) + (comma ? '' : ',') + '\n' + pad + key + ': ' + text + ',' + src.slice(at)
    }
    return src.slice(0, last.e) + ', ' + key + ': ' + text + src.slice(last.e)
  }
  function dropProp(src, obj, key) {
    const k = obj.props.findIndex((p) => p.key === key)
    if (k < 0) return src
    const p = obj.props[k]
    let s = p.s,
      e = p.e
    const after = /^\s*,/.exec(src.slice(e))
    if (after) e += after[0].length
    else if (k > 0) s = obj.props[k - 1].e
    if (src[lineStart(src, s) - 1] === '\n' && !src.slice(lineStart(src, s), s).trim()) {
      const rest = /^[ \t]*\n/.exec(src.slice(e))
      if (rest) {
        s = lineStart(src, s)
        e += rest[0].length
      }
    }
    return src.slice(0, s) + src.slice(e)
  }
  const setText = (src, node, value) => src.slice(0, node.s) + write(value) + src.slice(node.e)
  function dropCall(src, node) {
    let s = node.s,
      e = node.e
    const after = /^[ \t]*,?[ \t]*/.exec(src.slice(e))
    e += after[0].length
    if (!src.slice(lineStart(src, s), s).trim()) {
      s = lineStart(src, s)
      if (src[e] === '\n') e++
    }
    return src.slice(0, s) + src.slice(e)
  }
  function addToScene(src, scene, code) {
    const last = scene.list.items.at(-1)
    const pad = last ? indentAt(src, last.s) : indentAt(src, scene.node.s) + '  '
    const body = code
      .trim()
      .split('\n')
      .map((l) => pad + l)
      .join('\n')
    if (!last)
      return (
        src.slice(0, scene.list.s) +
        '[\n' +
        body +
        ',\n' +
        indentAt(src, scene.node.s) +
        ']' +
        src.slice(scene.list.e)
      )
    const tail = src.slice(last.e, scene.list.e - 1)
    const at = last.e + (tail.includes(',') ? tail.indexOf(',') + 1 : 0)
    return src.slice(0, at) + (tail.includes(',') ? '' : ',') + '\n' + body + ',' + src.slice(at)
  }
  const addTop = (src, code) => src.replace(/\s*$/, '') + '\n\n' + code.trim() + '\n'

  // What the GUI can turn. Anything else stays reachable through the code.
  const move = [
    { key: 'x', label: 'X', kind: 'range', min: 0, max: 1, step: 0.001, unit: '%' },
    { key: 'y', label: 'Y', kind: 'range', min: 0, max: 1, step: 0.001, unit: '%' },
  ]
  const turn = [
    { key: 'scale', label: '缩放', kind: 'range', min: 0.2, max: 3, step: 0.01, base: 1 },
    { key: 'rotate', label: '旋转', kind: 'range', min: -180, max: 180, step: 1, base: 0, unit: '°' },
    { key: 'opacity', label: '不透明度', kind: 'range', min: 0, max: 1, step: 0.01, base: 1 },
  ]
  const kinds = {
    vector: {
      name: '矢量图形',
      fields: [
        { key: 'size', label: '尺寸', kind: 'range', min: 8, max: 720, step: 1, base: 200 },
        ...move,
        ...turn,
      ],
    },
    sky: {
      name: '天空',
      still: true,
      wide: true,
      fields: [
        { key: 'top', label: '顶部', kind: 'color' },
        { key: 'mid', label: '中段', kind: 'color' },
        { key: 'bottom', label: '地平线', kind: 'color' },
        { key: 'split', label: '中段位置', kind: 'range', min: 0.1, max: 0.9, step: 0.01, base: 0.55 },
        turn[2],
      ],
    },
    stars: {
      name: '星星',
      still: true,
      wide: true,
      fields: [
        { key: 'count', label: '数量', kind: 'range', min: 0, max: 600, step: 1, base: 330 },
        { key: 'size', label: '大小', kind: 'range', min: 0.3, max: 4, step: 0.05, base: 1 },
        { key: 'color', label: '颜色', kind: 'color', base: '#ebe0d7' },
        turn[2],
      ],
    },
    sun: {
      name: '太阳',
      fields: [
        { key: 'color', label: '颜色', kind: 'color', base: '#fff0b9' },
        { key: 'r', label: '半径', kind: 'range', min: 20, max: 320, step: 1, base: 117 },
        { key: 'glow', label: '光晕', kind: 'range', min: 0, max: 800, step: 1, base: 390 },
        { key: 'glowColor', label: '光晕颜色', kind: 'color', base: '#ffb486' },
        { key: 'rays', label: '光芒数', kind: 'range', min: 0, max: 96, step: 1, base: 48 },
        { key: 'bands', label: '水纹', kind: 'range', min: 0, max: 30, step: 1, base: 15 },
        ...move,
        ...turn,
      ],
    },
    ridge: {
      name: '山脊',
      wide: true,
      axis: 'y',
      fields: [
        { key: 'color', label: '颜色', kind: 'color', base: '#575174' },
        { key: 'base', label: '高度', kind: 'range', min: 0.3, max: 1, step: 0.002, base: 0.7, unit: '%' },
        { key: 'amp', label: '起伏', kind: 'range', min: 0, max: 3, step: 0.01, base: 1 },
        { key: 'speed', label: '视差速度', kind: 'range', min: 0, max: 4, step: 0.01, base: 1 },
        turn[2],
      ],
    },
    text: {
      name: '文字',
      fields: [
        { key: '@text', label: '内容', kind: 'text' },
        { key: 'color', label: '颜色', kind: 'color', base: '#ffffff' },
        { key: 'size', label: '字号', kind: 'range', min: 8, max: 260, step: 1, base: 48 },
        { key: 'weight', label: '字重', kind: 'range', min: 300, max: 900, step: 100, base: 600 },
        { key: 'spacing', label: '字距', kind: 'range', min: -10, max: 80, step: 1, base: 0 },
        {
          key: 'face',
          label: '字体',
          kind: 'select',
          options: ['sans', 'serif', 'mono', 'display'],
          base: 'sans',
        },
        {
          key: 'enter',
          label: '入场',
          kind: 'select',
          options: ['none', 'fade', 'rise', 'slide', 'stagger', 'type'],
          base: 'none',
        },
        ...move,
        ...turn,
      ],
    },
    line: {
      name: '线条',
      fields: [
        { key: 'color', label: '颜色', kind: 'color', base: '#ffffff' },
        { key: 'w', label: '长度', kind: 'range', min: 0.01, max: 1, step: 0.001, base: 0.2, unit: '%' },
        { key: 'width', label: '粗细', kind: 'range', min: 0.5, max: 24, step: 0.5, base: 2 },
        { key: 'dot', label: '端点', kind: 'range', min: 0, max: 24, step: 0.5, base: 0 },
        ...move,
        ...turn,
      ],
    },
    birds: {
      name: '飞鸟',
      fields: [
        { key: 'color', label: '颜色', kind: 'color', base: '#131d35' },
        { key: 'count', label: '数量', kind: 'range', min: 1, max: 24, step: 1, base: 4 },
        { key: 'size', label: '大小', kind: 'range', min: 0.3, max: 5, step: 0.05, base: 1 },
        { key: 'speed', label: '速度', kind: 'range', min: 0, max: 4, step: 0.05, base: 1 },
        ...move,
        ...turn,
      ],
    },
    rect: {
      name: '矩形',
      fields: [
        { key: 'color', label: '颜色', kind: 'color', base: '#ffffff' },
        { key: 'w', label: '宽', kind: 'range', min: 0.01, max: 1, step: 0.001, base: 0.2, unit: '%' },
        { key: 'h', label: '高', kind: 'range', min: 0.01, max: 1, step: 0.001, base: 0.1, unit: '%' },
        { key: 'radius', label: '圆角', kind: 'range', min: 0, max: 200, step: 1, base: 0 },
        ...move,
        ...turn,
      ],
    },
    circle: {
      name: '圆',
      fields: [
        { key: 'color', label: '颜色', kind: 'color', base: '#ffffff' },
        { key: 'r', label: '半径', kind: 'range', min: 2, max: 400, step: 1, base: 40 },
        ...move,
        ...turn,
      ],
    },
  }
  const label = (el) => {
    if (el.props.name) return String(el.props.name)
    if (el.type === 'text') return el.text?.trim().replace(/\s+/g, ' ').slice(0, 14) || '文字'
    const same = el.scene.elements.filter((x) => x.type === el.type)
    return (kinds[el.type]?.name || el.type) + (same.length > 1 ? ' ' + (same.indexOf(el) + 1) : '')
  }

  // A timeline selection can expose a small form without a custom widget.
  // Only include controls whose targets all belong to the selected scene.
  // A negative delay can put a whole entrance before frame zero. A
  // staggered entrance has its own per-character clock and is exempt.
  function expiredEntrance(c) {
    return (
      c.props.type === 'choice' &&
      !Object.hasOwn(c.props.options || {}, 'stagger') &&
      c.targets.length > 0 &&
      c.targets.every(
        ({ el, key }) =>
          el.type === 'text' &&
          key === 'enter' &&
          el.now.enter !== 'stagger' &&
          (el.now.delay ?? 0) + (el.now.dur ?? 0.63) <= 0 &&
          !el.driven?.delay &&
          !el.driven?.dur
      )
    )
  }
  function clipFields(model, clip) {
    const scene = model?.scenes.find((s) => s.opts.clip === clip)
    if (!scene) return
    const texts = scene.elements.filter(
      (el) => el.type === 'text' && el.textNode && typeof el.props.edit === 'string' && el.props.edit.trim()
    )
    const own = model.controls.filter(
      (c) => c.targets.length && c.targets.every(({ el }) => el.scene === scene)
    )
    const inactive = own.filter(expiredEntrance)
    const controls = own.filter((c) => !inactive.includes(c))
    if (texts.length || controls.length) {
      const previews = texts.map(({ props: { preview } }) =>
        typeof preview === 'string' && scene.elements.some((el) => el.id === preview) ? preview : null
      )
      return { scene, texts, controls, inactive, previews, authored: true }
    }
    // No explicit panel was authored. Give ordinary graphics a usable
    // inspector as well. Leave decorative and locked elements alone.
    const elements = scene.elements.filter(
      (el) =>
        !el.now.hidden &&
        el.now.pickable !== false &&
        el.props.edit !== false &&
        kinds[el.type]?.fields?.length
    )
    if (!elements.length) return
    const inline = elements.filter((el) => el.type === 'text' && el.textNode).slice(0, 6)
    return {
      scene,
      texts: inline,
      controls,
      inactive,
      authored: false,
      elements: elements.filter((el) => !inline.includes(el)),
    }
  }

  return {
    parse,
    read,
    write,
    setProp,
    dropProp,
    setText,
    dropCall,
    addToScene,
    addTop,
    kinds,
    expiredEntrance,
    clipFields,
    label,
    hex,
    rgb,
    blend,
  }
})()
