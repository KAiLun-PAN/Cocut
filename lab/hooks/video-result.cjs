// A trusted plugin hook only supplies instructions. Never open a path from a
// message, read chat logs, scan the filesystem or run commands on the user's behalf.
const { readFileSync } = require('node:fs')
const instruction =
  'When delivering a local video you made in this turn, use cocut_lab_link for each finished file without opening a panel and include its exact returned Markdown editing link alongside that file. Include known Blender source and frame mapping. For explicit open requests use open_in_codex placement right with the returned browser URL. Follow the cocut-video-result skill. Skip inputs, interim files, remote URLs, opt-outs and unavailable tools. Never invent a link.'
function response(event) {
  if (event.hook_event_name === 'SessionStart') {
    return { hookSpecificOutput: { hookEventName: 'SessionStart', additionalContext: instruction } }
  }
  if (event.hook_event_name !== 'Stop' || event.stop_hook_active || event.agent_id) return
  const message = event.last_assistant_message
  if (typeof message !== 'string' || message.length > 200000) return
  const text = message.replace(/```[\s\S]*?```/g, '')
  const movies = new Set(
    Array.from(
      text.matchAll(
        /\]\(<?((?:file:\/\/)?\/(?!\/)(?:[^\r\n<>()]|\([^()\r\n]*\))*?\.(?:mp4|m4v|mov|mkv|webm|avi|mpeg|mpg|3gp|m2ts|flv|ogv|wmv))>?\)/gi
      ),
      (m) => m[1]
    )
  )
  if (!movies.size) return
  const links = new Set(text.match(/http:\/\/127\.0\.0\.1:\d{1,5}\/cocut\/[a-f0-9-]{36}\/[a-f0-9]{64}\//gi))
  if (links.size < movies.size) {
    return {
      decision: 'block',
      reason: 'A local video link may be missing its CoCut entry. ' + instruction,
    }
  }
}
try {
  const out = response(JSON.parse(readFileSync(0, 'utf8')))
  if (out) console.log(JSON.stringify(out))
} catch {
  /* An invalid event must never stop a turn. */
}
