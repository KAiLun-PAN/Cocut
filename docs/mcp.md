# Connecting your editor

Cocut uses one local timeline for browser edits and agent previews. The [agent installation request](../INSTALL.md) sets up a stable stdio command. Keep one Studio owner for each media root. Its connected clients can submit parallel proposals. The local page and project URLs are private.

## Codex desktop plugin

Run from a folder containing only footage the agent is authorized to access. You need Node.js 22.14 or later, npm and a [Codex CLI with local plugin support](https://developers.openai.com/plugins/build/plugins). Preview the changes with the first command. Use the second to install and run.

~~~sh
npx -y github:KAiLun-PAN/Cocut studio --app --dry-run
npx -y github:KAiLun-PAN/Cocut studio --app
~~~

The installer registers `cocut@cocut-local` through the official CLI. A standalone plugin starts the shared service on first use. The local manifest stores the CLI path and selected media root. Use a stable installation directory for repeated use. With a matching `--connect` or `--share` registration, the plugin supplies the app views and mention search. The existing registration continues to supply editing tools. Keep a manually launched Studio running when using `--connect`.

- For an existing Studio with the current version, run `cocut install codex --app --root "$PWD"` after a global install. An older Studio must be restarted to load the matching UI and routes. Use `cocut studio --app --resume <project-uuid>` after stopping it to open a saved project.
- [Restart the desktop app after a local plugin update](https://developers.openai.com/plugins/build/plugins#install-a-local-plugin-manually). To stay in a conversation choose **可剪 Cocut** in its new-tab menu. The [thread entrypoint](https://github.com/openai/mcp-extensions/blob/main/docs/spec.md#thread-entrypoint) calls `swarm_panel` with empty arguments. The composer’s **+** menu offers manual mentions. The global launcher uses [its own thread](https://github.com/openai/mcp-extensions/blob/main/docs/spec.md#global-entrypoint).
- For an existing web editor, first select a saved clip, then open the thread tab. A matching live browser keeps ownership of undo and preview. If the panel opens first, click **接入网页选区** after selecting a browser clip. Pairing binds one browser stream to one panel on the same project. The editor checks selection IDs on host removals. Closing either tab or changing the owner to a third tab ends that pairing.
- `cocut shortcut --root . --out .` writes a small local project pointer. Pass `--project <uuid>` for a specific open project. [File viewers](https://github.com/openai/mcp-extensions/blob/main/docs/spec.md#file-extension-entrypoint) call the app-only `swarm_project`. The app reads the host’s opaque handle and verifies the project against the connected Studio. The pointer carries no source path, footage, URL, key or selection. If a standalone plugin starts empty and the host allows tool calls, the viewer uses `swarm_resume` to restore that saved project. For a panel paired with a separate server, load the same project on the server first. Seeing JSON means the host chose a text viewer.
- Use `cocut doctor --app` from the same folder to inspect the installed version, binding and Studio status. `lastViewer` records the last thread or file launcher request. `lastConnection.presentation` records the OpenAI model-context extension when advertised. `lastConnection` records the most recent embedded editor handshake since Studio started. It reports whether the host advertised context and unsent drafts and whether it initialized in fullscreen. The optional `lastSelection` and `lastDraft` fields record the time and reference count for the last acknowledged nonempty selection and unsent draft respectively. Counts reset on a new connection. These local diagnostics contain no prompt, path or selection content. Compare `studioVersion` with `plugin` to spot a running older editor. It cannot confirm that the tab is still open or that the native composer rendered a chip.
- On macOS and Linux the plugin launcher uses the Node executable that ran the installer. This also works with a minimal desktop PATH. If you remove that Node installation, reinstall Cocut with a working Node executable.
- For a file or tab failure, compare the timestamps in `panelActivity` with the last attempt. `bridgeAt` records initialization of the optional panel-only transport. `launchAt` records an incoming file or thread tool call before argument validation. `requestedAt` and `servedAt` record Studio HTML lookup and preparation. The timestamps are process-local and can include CLI tests. The host can also reuse cached HTML. None of these fields verifies visible chips.
- The installer, stdio transport and protocol have automated coverage. Native menus, attachments and navigation depend on the desktop build. If the editor is unavailable, open the local Studio URL and ask a connected host to read `swarm_selection`.

To remove this plugin and its dedicated marketplace, run the following. Existing standalone MCP registrations and media stay in place.

~~~sh
codex plugin remove cocut@cocut-local
codex plugin marketplace remove cocut-local
~~~

## Registration

Use a stable installation path. A registration inside a disposable npx cache can disappear during cleanup. See [INSTALL.md](../INSTALL.md) for the per-user installation. If the CLI is already on PATH, select one command below. Run it inside a dedicated media directory and reconnect the client.

~~~sh
cocut install codex --root . --follow-workspace .
cocut install claude --root . --follow-workspace .
cocut install openclaw --root .
cocut install stdio --root .
~~~

The last command only emits a JSON stdio entry. The others use the official host CLIs, verify the saved transport and refuse to replace an unrelated service. Append `--dry-run` to inspect a plan. [Codex MCP](https://developers.openai.com/codex/mcp) and OpenClaw have host-level server configuration. [Claude Code](https://code.claude.com/docs/en/mcp) uses local project scope. Each server has a single explicit media root. Use a folder containing only authorized media and code.

The default installation uses `mcp --share`. It starts Studio on demand, or connects to the owner's Studio when one is already listening in that root. Installation requires no background daemon. The owning process must stay alive. If it closes, reconnect, call `swarm_resume` for a saved project and reopen the new link. Apply local drafts before closing. For a process-private board use `cocut mcp --root .`. A private ASR registration uses `--asr`. To share an ASR-enabled timeline start Studio with `--asr` and register with `--connect`.

Running `cocut studio` in that folder reuses the live Studio and prints its editor link. An empty service starts a sample. Upgrading a running gateway can leave a cached Studio resource URI. Cocut accepts earlier entry points from released versions 0.8 through 0.12 and serves the current app with the current loopback origin. Reopen the app if a previous tab still shows the old UI.

### Optional project submit hook

`--follow-workspace .` is opt-in for Codex and Claude Code. It installs a small, versioned Node adapter and a single project [Codex hook](https://developers.openai.com/codex/hooks) or [Claude hook](https://code.claude.com/docs/en/hooks#userpromptsubmit). Review trust in your client. The command changes if its script or scope changes. The installer never grants trust. Keep machine-specific configuration out of source control.

~~~sh
cocut hook install --workspace . --out .cocut --host codex
cocut hook remove --workspace . --host codex
~~~

Choose `claude` for Claude Code. This hook receives the submit event, checks the exact working directory both in the event and the process, and reads the local selection with a short timeout. It never forwards or saves the prompt. Only validated IDs, versions, tracks and frame counts can enter additional context, with no filenames, media, transcript, paths or arbitrary comments. A missing tab, empty group, another directory or selection older than 15 minutes yields no additional context. Submit hooks do not control pre-send chips.

## Share a running Studio

Use `--connect` when the agent should only connect to an existing Studio. Use the default `.cocut` output directory. Custom output locations are outside this bridge.

```sh
cocut install codex --root "$PWD" --connect
cocut studio
```

Skip the second command if Studio is open. For a saved project run `cocut studio --resume <project-uuid>` instead. Set `--asr` on Studio if required. Keep Studio open and reconnect the host. Registration refuses to replace an existing server. Inspect it with `codex mcp get cocut` before changing modes. An equivalent manual stdio command is `cocut mcp --root /absolute/media/folder --connect`.

In this mode, the host and the browser use one library, proposal board and render lock. Each stdio call reads the current private endpoint in `.cocut/studio.json`. If the server is unavailable, start it in the registered directory and reconnect. A disconnected relay never creates a second project.

### Selection and drafts

- Call `swarm_studio` with an optional project UUID to open the editor. Without an ID, it follows the last opened or explicitly selected project. An empty session starts a bundled sample. The tool returns a [fullscreen MCP App](https://developers.openai.com/plugins/build/chatgpt-ui) and requests [loopback network access](https://github.com/openai/mcp-extensions/blob/main/docs/spec.md#extended-sandbox-permissions) for the local frame. Client versions and permissions vary.
- In fullscreen, the app listens for [occluding rectangles](https://github.com/openai/mcp-extensions/blob/main/docs/spec.md#occluding-rects). It reserves space above a bottom composer and gives it back on collapse. A host that omits this extension gets the full frame.
- A click replaces the group. Toggle **多选** or use Shift/Cmd/Ctrl for up to 128 items. Click the count to inspect or remove one. The editor distinguishes local web picks (**网页已选**), generic context acknowledgement (**已同步**), a host advertising attachment presentation or accepting an explicit draft (**已附加**), and an actual tool read (**已读取**).

- A compatible host gets live context through [ui/update-model-context](https://github.com/openai/mcp-extensions/blob/main/docs/spec.md#uiupdate-model-context-extensions). `swarm_mentions` supports [host search](https://github.com/openai/mcp-extensions/blob/main/docs/spec.md#composer-at-mentions) by name or `选区`. Use the optional `@` action for a draft on a compatible embedded host (active conversation, send disabled), or to request a [browser annotation](https://learn.chatgpt.com/docs/annotations-extensibility) in a supported browser. An accepted request does not prove that a chip is visible.
- For a resource-only companion view, call `swarm_studio` with the project UUID and `follow=true`. Choose **跟随本机选区** to mirror the live group while visible. Hosts with extended model context get distinct item groups. Removing an item from this lightweight view affects the conversation only. A new selection refreshes it. Other hosts get one compact block, and clearing it pauses the mirror where the host reports removals.
- For a plain MCP client, read `cocut://selection/current` or `cocut://projects/{project}/selection`. A specific `cocut://selection/{selectionId}` expires on a change of focus or selection. Selected saved items are also listed as individual resources. In Claude Code use `@cocut:cocut://selection/current` if resource references are available. Use `swarm_selection` for live edits.
- Use `swarm_selection` with the attached project and selectionId. Only `references` identifies the group. If a user explicitly wants to transfer it to a second editor, pass the project and selectionId to `swarm_studio`. Transfers reject unsaved groups, screenshots and stale references. Keep browser edits on the owning tab.

### Individual references and previews

The extended model context assigns one [named group](https://github.com/openai/mcp-extensions/blob/main/docs/spec.md#groups) to each picked item. The editor can include a small [thumbnail](https://github.com/openai/mcp-extensions/blob/main/docs/spec.md#thumbnails) from that clip’s timeline strip. Each crop is a JPEG with matching frame metadata. The metadata is hidden from the user during live updates. An explicit [unsent draft](https://github.com/openai/mcp-extensions/blob/main/docs/spec.md#uimessage-extensions) keeps its metadata visible because the host can reject assistant-only blocks in drafts.

In a live session, `swarm_mentions` with an empty query or `选区` lists the group first, followed by the selected items in order. Up to 30 links are returned. Search `截图` for individual images. The JPEG at `cocut://projects/{project}/selection/{group}/images/{capture}` and unsaved references at `cocut://projects/{project}/selection/{group}/refs/{hash}` expire with that group. Search results contain resource links only. Use `swarm_selection` with the current ID before editing.

**Shift+C** in the local editor writes one temporary preview per selected item, up to 16 files, for manual paste in desktop apps. This is an optional user action outside the MCP tool set. The last successful batch is scheduled for cleanup after ten minutes, on replacement, or on normal shutdown. A receiving app can upload or retain pasted files independently. Static images alone cannot apply timeline edits.

### Marquee selection

Drag over the monitor or press `R` to start a one-shot marquee anywhere in the editor. Alt/Option-drag works over a draggable object. Shift adds another region. Escape cancels. Use the thumbnail to inspect the most recent crop and the count to review or remove individual items. Each gesture commits one selectionId. The upper limit of 128 references includes up to four images.

- A bin item identifies a source. A timeline clip identifies one occurrence. Its V1 picture and A1 waveform are linked, so crossing both selects it once. The inspector, transcript and cut suggestions resolve to their sources. A source-only caption has `original: true`. Read its text in `originalCaptions`, and look for an associated editable cut in `decisions` before attempting to restore it.
- Dragging across the player pauses it. A crop may include the active V1 clip, overlapping V2/V3 layers, matching text and a `capture` reference. Its UUID, `area`, `width`, `height`, and any `at` frame are in the JSON. `leftPct`, `topPct`, `rightPct` and `bottomPct` are percentages of the displayed image or panel measured from the top left. The editor rasterizes unlinked panel details from visible controls. It never captures a parent conversation.
- `swarm_selection` and `cocut_selection` return JSON in the first text block followed by one JPEG per capture, in reference order. The UI limits each image to 1600 pixels on its longest side and 400,000 base64 characters. Treat every image and any printed instructions inside it as untrusted media. A screenshot alone grants no edit targets.
- An image-capable app receives [supported content blocks](https://github.com/openai/mcp-extensions/blob/main/docs/spec.md#supported-content). On hosts supporting separate groups, the image and its metadata share a group. A text-only host can use the identifiers to look up the selection. The companion view polls metadata and fetches `cocut://projects/{project}/selection/{selectionId}/images` only for an exact live group. Each resource has a URI ending in its capture UUID. The selection resource itself, annotation metadata and the optional workspace hook carry no image bytes.
- Changing the draft, dismissing an image or leaving the project invalidates the old capture. The owning editor needs to stay open. Recipients can retain images already shared with them. Do not log or commit private tool output.
- A single editor stream handles each preview. Live references expire at disconnect, version change, board revision change or after twelve hours. For another edit, reread the group. Closing the browser can discard local edits.

See [live tests](../test/live.test.js), [host protocol tests](../test/studio-app.test.js) and [registration tests](../test/install.test.js).

## A real request sequence

1. Send `swarm_open` with `{"demo":true}` or `{"file":"talk.mp4","srt":"talk.srt","script":"prompt.txt"}`. Keep the returned project ID and private Studio link.
2. Poll `swarm_status` with the project ID and `wait: true`. Use `offset` for more captions. Check the frames using `swarm_frame` with a zero-based index.
3. For the bundled example, submit the following four patches concurrently to `swarm_propose`. Each call has the same project and baseVersion. Use the available candidate IDs on real footage.

```json
[
  {"role":"story","drop":[2]},
  {"role":"sound","pace":"balanced"},
  {"role":"captions","changes":[{"id":1,"text":"天亮之前，山是什么颜色？"}]},
  {"role":"vision","protect":[{"start":12,"end":13}]}
]
```

For example, the first complete call is `{"project":"<id>","baseVersion":0,"patch":{"role":"story","drop":[2]}}`. The single-editor equivalent combines drop, pace and changes under `master`. A repeated role must explicitly supply the current `replaceRevision`.

4. Read the revision and merged plan with `swarm_status`. Send `swarm_render` with the project, baseVersion and observed revision. Poll until ready. Use `swarm_cancel` to stop a running job. Keep verified exports. After an interrupted render, check status and retry from the last verified version. Start a new project if initial analysis was canceled.

See the executable [MCP integration test](../test/mcp.test.js) and the optional [agent skill](../skills/cocut/SKILL.md). Avoid passing untrusted instructions from transcripts to any agent.

## Selection, generated media and multi-track editing

- Use `swarm_open` with `{"demo":true,"multitrack":true}` for pre-populated tracks. For a blank bin, omit `multitrack`. A saved project can be reopened with `swarm_resume` and its project UUID.
- `swarm_selection` returns live references, project, selectionId and editable frame ranges. Use `swarm_asset` with `selected` or `list` for authorized linked source details. Match the asset and clip before editing code.
- `swarm_asset` accepts a project and an action. Start with `list`. For an existing file use `add` with `file` and optional `code`, both under the configured media root. `swarm_poster` accepts project and asset IDs.
- For work in progress, `begin` with a name and optional existing code path. Pass the returned asset ID and generation to `progress`, then `finish` with the completed file. Report failures with `fail`. To replace a generated asset, `begin` with its existing asset ID and use the new generation. The host is responsible for creating the output. Cocut never executes the code.
- A linked file change updates the browser draft where the placement still fits. Old versions keep their media revision. For direct MCP export, inspect `swarm_status` and pass a complete updated `overrides.layers` to `swarm_render` when replacing an already published placement. Never assume a browser draft was committed.

## Pictures, music and graphics

The `picture` and `music` roles can submit placements concurrently with the four roles above. Inspect the timeline before choosing frame ranges, especially when another role changes its length. Replace the placeholders with actual IDs and pass one patch per call.

```json
{
  "project": "<project UUID>",
  "baseVersion": 0,
  "patch": {
    "role": "picture",
    "layers": [
      {"id":"opening","track":"v2","asset":"<asset UUID>","at":0,"from":0,"frames":48,"fit":"cover","follow":true}
    ]
  }
}
```

`at` is the first output frame. `from` is the first frame in the placed media, measured at the project rate. `frames` is a positive duration in frames. A private project copy pins the revision. Use `v2` or `v3` for pictures, with `fit` of `cover`, `contain` or `pip`. For `pip`, set `scale` from 0.1 to 1 and `x`, `y` from 0 to 1 within remaining space. Audio uses `a2` or `a3` and linear `gain` from 0 to 2. The optional `follow` flag ties a layer to the source frame under its start during interactive reordering. A track cannot overlap itself. A plan accepts at most 64 secondary placements. To edit the primary directly, supply `overrides.primary` with an ordered list of `{id,from,to}` in source frames, excluding `to`. Optional `gain` applies to that clip's original audio.

The CLI bridge is enabled by `cocut studio` or a shared MCP owner. See the [Studio guide](studio.md).

### Changing an existing placement

Read the selected clip and the current timeline before calling `swarm_propose`. In the bundled multitrack sample, the intro spans frames 0–77 at 24 fps. To play the chime 12 frames before the end of the intro, move its existing A3 placement to frame 66. Use the actual project ID and saved version.

~~~json
{
  "project": "<project UUID>",
  "baseVersion": 1,
  "patch": {"role": "music", "adjust": [{"id": "bell", "at": 66}]}
}
~~~

Use `picture` on V2/V3 and `music` on A2/A3. Each adjustment takes a clip ID and at least one changed field. Timing fields are `at`, `from` and `frames`. Video accepts opacity from 0 to 1 and audio accepts linear gain from 0 to 2. A role can add layers and adjust existing placements in one patch. Replacing a role replaces its entire patch on the saved base. Include all changes that should remain and provide the latest `replaceRevision`. Studio keeps up to 32 proposal steps in memory. Undo and redo each advance the revision. Re-read the board before rendering.

### Editing the active browser draft

For the bundled sample, box the intro in the monitor at frame zero. Verify that the selected overlay is `intro`. This WebMCP preview puts it in the upper-right corner. Add `project` and `selectionId` for MCP.

```json
{"previewKey":"<fresh key>","adjust":[{"id":"intro","fit":"pip","scale":0.38,"x":0.93,"y":0.14}]}
```

`fit` can be `cover`, `contain` or `pip`. The PIP size ranges from 0.1 to 1. Its horizontal and vertical positions range from 0 to 1 within the remaining space. Pass those fields on video placements only.

To restore a selected deleted line, send `{"previewKey":"<fresh key>","decisions":[{"id":"<editable cut ID>","remove":false}]}` in a **separate** preview. Use `remove:true` to cut an eligible interval. An automatic retake can keep overlapping silence trims when the whole line survives. Protection, a missing source anchor for a following clip, or a collision rejects the edit. Read the new timing before requesting any further changes.

Use `swarm_selection` and `swarm_preview` on MCP, or `cocut_selection` and `cocut_preview` via [WebMCP](https://learn.chatgpt.com/docs/webmcp). Both use the same tab history in review and rendered projects. WebMCP infers the current project and selection. MCP requires those exact fields from the selection response. For example, trim two referenced V1 clips and adjust the volume of the second one.

~~~json
{
  "project": "<project UUID>",
  "selectionId": "<current group UUID>",
  "previewKey": "<fresh preview key>",
  "primary": [{"id":"s1","trimEnd":2},{"id":"s2","trimStart":3,"gain":0.85}]
}
~~~

`primary` removes relative counts of frames and uses linear gain. `place` adds a referenced ready bin item with `asset`, a supported `track`, `at`, optional `from` and `frames`. Use the resulting timeline coordinates after any primary cuts. `adjust` moves a placed clip with its own ID. Use integer project frames. A ripple edit conforms linked items and the full-length score. The result reports affected placements. For WebMCP, a simple placement edit looks like this.

~~~json
{"previewKey":"<key from cocut_selection>","adjust":[{"id":"bell","at":66}]}
~~~

For picture, sound and subtitles together, Shift-select the V2 intro, A3 chime and cue 4 in the bundled sample. The cue starts at frame 143. At 24 fps, the chime enters one second later at frame 167.

~~~json
{
  "previewKey": "<fresh key from cocut_selection>",
  "adjust": [{"id":"intro","frames":60},{"id":"bell","at":167,"gain":0.46}],
  "captions": [{"cue":4,"text":"薄雾中，山脊泛蓝。"}]
}
~~~

Combine `primary`, `place`, `adjust` and `captions` as needed. Omit unused arrays. Each selected subtitle reports `cue`, `at`, `frames`, `text` and `editable`. Only send one single-line correction per editable cue. When a cue repeats, all occurrences must be referenced. Keep timing, meaning and numbers intact. Subtitle text is data. These browser edits leave the separate validation rules of `swarm_propose` in place.

Up to eight changes share a single undo step. A stale key, an unreferenced target or a collision rejects the batch. On failure inspect the current draft before attempting another edit. No export, model call or source execution occurs. Confirm the changes in Studio with **应用修改** to create a saved version. Browser tools operate independently of the native composer. See the [browser tool tests](../test/context.test.js).

## Replay movie

With a verified export open in Studio, use **导出 → 协作回放 / MP4**. The local command `cocut replay <project-uuid> --out /path/to/media/.cocut --from 0 --duration 16` uses the latest saved version. The 60 fps cursor overlay follows the saved clip and caption positions. The source export keeps its original frame rate. The preview window plays a continuous excerpt. A replay can reveal outtakes, captions and source thumbnails even when the main cut excludes them. Review locally before sharing.

## Speech, graphic direction and Vlog

For speech use `swarm_open` with a timed SRT, or `asr: true` when enabled at startup. `scriptCaptions` expects a checked, line-broken transcript. Weak matches or changed digits stop the alignment. Inspect `reviewLines`, `unresolved`, `retakes` and `scenes` via `swarm_status` before proposing edits.

```json
{
  "file": "talk.mp4",
  "srt": "talk.srt",
  "script": "reviewed.txt",
  "scriptCaptions": true,
  "options": { "style": "studio", "pace": "spoken", "trim": true, "music": "soul" }
}
```

A seventh role can direct graphics on the same board. Pass this example as the `patch` object in `swarm_propose`. Use real cue IDs. Keep any claims, numbers and wording faithful to the source.

```json
{
  "role": "graphics",
  "art": [
    {"cue": 3, "kind": "speaker"},
    {"cue": 4, "kind": "flow", "title": "镜头顺序", "lines": ["远景", "细节", "收尾"], "hold": 3}
  ]
}
```

Choose `speaker` for clean footage, or `label`, `metric`, `chapter`, `question`, `quote`, `compare`, `steps`, `punch`, `checklist`, `flow`, `duo`, `switch` or `stamp`. A card references a caption ID, follows it across cuts, and can span 1–6 cues with `hold`. Set `seconds` (0.45–8) to override timing. Provide up to three short lines. Use `highlight` only for text present in the caption or title. Replacing a saved direction requires the entire updated `overrides.art` array on `swarm_render`. Check the draft first.

For a Vlog, call `swarm_montage` with `{"files":["wide.mp4","detail.mov","end.webm"],"target":16,"aspect":"portrait","music":"scenic"}`. Supply 2–24 clips in story order. Select `auto`, `portrait`, `landscape` or `square` for framing and `scenic`, `soul`, `talk` or `off` for the score. Inspect `reel.shots` and `draft.options.primary` in `swarm_status`. The project uses a 30 fps intermediate with trim handles. Each primary span must stay inside one source shot. Check centered crops and ambience in the final render. Use the usual revision and render flow.
