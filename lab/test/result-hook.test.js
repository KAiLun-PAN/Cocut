import assert from 'node:assert/strict'
import test from 'node:test'
import { execFileSync } from 'node:child_process'
import { join } from 'node:path'
const invoke = (event) => {
  const output = execFileSync(process.execPath, [join(import.meta.dirname, '../hooks/video-result.cjs')], {
    input: JSON.stringify(event),
    encoding: 'utf8',
  })
  return output ? JSON.parse(output) : undefined
}
const stop = (text, extra) => invoke({ hook_event_name: 'Stop', last_assistant_message: text, ...extra })
const video = '[成片](/Users/test/测试 clip.MOV)'
const link =
  '[打开剪辑台](codex://plugins/cocut-lab@cocut-lab-local/app/cocut_lab_open?path=%2Fvideo%2F75e34b96-9a58-8554-ae6d-1f342ff072fc)'
test('trusted session context requests an editable result and only reminds once for missing local links', () => {
  const start = invoke({ hook_event_name: 'SessionStart' })
  assert.match(start.hookSpecificOutput.additionalContext, /cocut_lab_video/)
  assert.equal(stop(video).decision, 'block')
  assert.equal(stop('[file](/tmp/video.ts)'), undefined)
  assert.equal(stop('[file](/tmp/readme.md) [remote](https://demo.invalid/movie.mp4)'), undefined)
  assert.equal(stop('[movie](/tmp/demo (1).mp4)').decision, 'block')
  assert(!stop(video).reason.includes('/Users/test'))
  assert.equal(stop(video + link), undefined)
  assert.equal(stop(video + link + ' [第二个](/b.mp4)').decision, 'block')
  assert.equal(stop(video, { stop_hook_active: true }), undefined)
  assert.equal(stop(video, { agent_id: 'worker' }), undefined)
  for (const text of [
    '[远程](https://example.org/file.mov)',
    '[示例](/file.jpg)',
    'discussion of files.mp4',
    '```\n' + video + '\n```',
    null,
  ])
    assert.equal(stop(text), undefined)
})
