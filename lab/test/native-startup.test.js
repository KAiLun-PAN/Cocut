import assert from 'node:assert/strict'
import test from 'node:test'
import { runInNewContext } from 'node:vm'
import { appHtml } from '../editor.js'

// Run the actual bootstrap until the first RPC. Syntax checks alone miss
// undeclared dependencies, which otherwise look like a host timeout.
function handshake(source) {
  const messages = []
  const noop = () => {}
  const el = {
    style: { setProperty: noop, removeProperty: noop },
    getBoundingClientRect: () => ({ height: 200 }),
    dataset: {},
    classList: { toggle: noop, contains: () => false },
    addEventListener: noop,
    setAttribute: noop,
    querySelectorAll: () => [],
    querySelector: (s) => (s.includes('lane') ? null : el),
    append: noop,
    prepend: noop,
    closest: () => el,
    getContext: () => ({}),
  }
  const window = { addEventListener: noop, parent: { postMessage: (m) => messages.push(m.method) } }
  const document = {
    ...el,
    documentElement: el,
    body: el,
    getElementById: () => el,
    createElement: () => el,
    createElementNS: () => el,
  }
  el.ownerDocument = document
  el.parentElement = el
  runInNewContext(
    source,
    {
      window,
      document,
      matchMedia: () => el,
      location: { hash: '', search: '' },
      URLSearchParams,
      localStorage: { getItem: noop },
      ResizeObserver: class {
        observe() {}
      },
      setTimeout: noop,
      clearTimeout: noop,
      requestAnimationFrame: noop,
    },
    { timeout: 2000 }
  )
  assert.deepEqual(messages, ['ui/initialize'])
}

test('对话面板与全局链接都能握手，兼容仍在使用 0.9.3 脚本列表的宿主', async () => {
  for (const mode of [null, 'launch']) {
    const html = await appHtml(undefined, mode)
    const script = html.split('<script>')[1].split('</script>')[0]
    handshake(script)
    // The old packer jumps straight from player.js to app.js.
    const modules = script.indexOf('const sceneLang =')
    const entry = script.indexOf('const crew = crewOverlay(')
    assert(modules > 0 && entry > modules)
    const legacy = script.slice(0, modules) + script.slice(entry)
    assert.doesNotMatch(legacy, /function (?:createArtwork|bindMediaDrop|arrangeControls)\(/)
    handshake(legacy)
  }
})
