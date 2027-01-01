// Optional panel for Studio hosts that have already loaded the Cocut file viewer.
// Keep the existing MCP identity and limit access to the one live, bound project.
import { binding, studioSelection } from './studio.js'
import { appHtml, registerEditor } from './editor.js'
import { createNative } from './native.js'
import { references } from './web/references.js'
import { realpath } from 'node:fs/promises'

export async function studioPanel(app) {
  if (app.jobs.size !== 1) return
  const [job] = app.jobs.values()
  const dir = await binding()
  if (!job.p || !dir || (await realpath(dir)) !== job.dir) return
  return {
    async selection(project, id) {
      const selected = await studioSelection(id)
      if (
        selected.project !== project ||
        (id && selected.selectionId !== id) ||
        (!selected.asset && !selected.frame && !selected.items.length)
      )
        return null
      return {
        project,
        version: selected.version,
        selectionId: selected.selectionId,
        editor: 'cocut-lab',
        live: true,
        references: references(selected).map((block) => JSON.parse(block.text).cocut),
      }
    },
    register(mcp) {
      registerEditor(mcp, null, job.id)
    },
    html: () => appHtml(createNative, job.id),
  }
}
