# <img src="public/cocut.svg" width="30" height="30" alt=""> CoCut · 可剪

An open-source, local-first video editor for speech and scenic montages. Preview non-destructive cuts in your browser or edit through Codex, Claude Code and other MCP clients. No Cocut account or paid model is required.

[![Cocut interactive editor](docs/workbench.gif)](docs/studio.jpg)

The sample replay reconstructs 45 recorded editing operations in 15.75 seconds. The cursor paths adapt to the visible editor, with up to 28 pointers on a wide display. See the project log for actual task and model activity. Run `node scripts/preview.js` to regenerate the GIF, cover and 60 fps MP4.

## CoCut Lab timeline

Click the preview or press **F** to reference one frame with its timecode. Pinch to zoom the timeline, drag clip edges to trim, or position a caption across the whole video. The desktop plugin can attach the frame in hosts with image support. A clean installation creates an editable five-track sample.

> Install or update the latest CoCut Lab using https://github.com/KAiLun-PAN/Cocut/blob/main/INSTALL.md#cocut-lab, preserve existing projects, enable auto-updates and video handoffs, then open the editor.

## Ask your agent to install classic CoCut

Open a dedicated media project in your agent and paste this request.

> Install Cocut for this agent using https://github.com/KAiLun-PAN/Cocut/blob/v0.17.3/INSTALL.md. Limit media to this project. Open the in-chat editor where available and verify a group of clips and a cropped frame with the bundled sample.

[Install and remove](INSTALL.md) · [Watch a 15-second edit across four selections](https://github.com/KAiLun-PAN/Cocut/releases/download/v0.13.0/Cocut-0.13.0-selection.mp4)

## Try the sample

With Node.js 22.14+ and npm, run the command below and open the private loopback URL printed by the CLI. The interface currently uses Chinese. **协作剪辑** replays actual edit operations, **原片** opens the source, **成片** shows the result and **导出** lists exports.

```sh
npx -y github:KAiLun-PAN/Cocut studio
```

## Edit from a terminal

```sh
npm install -g github:KAiLun-PAN/Cocut
cocut demo
cocut cut talk.mp4 --srt talk.srt --dedupe --burn
cocut cut talk.mp4 --asr --script reviewed.txt --script-captions --style studio --pace spoken --trim
cocut montage wide.mp4 detail.mov end.webm --target 16 --aspect landscape --music scenic
cocut studio wide.mp4 detail.mov end.webm --target 16
cocut cut travel.mp4 --mode montage --target 18
```

Run `cocut --help` for options. Automatic transcription uses uv and faster-whisper. Set `COCUT_WHISPER` to an existing model folder for offline use. Plan-only workflows need no language model. Optional model mode uses a loopback chat completions endpoint. Review local files before sharing. Project JSON and XML can contain sensitive transcript excerpts or source paths.

Use `--script-captions` only with a reviewed transcript, one phrase per line. The aligner uses word timings or interpolates inside SRT cues. It rejects weak matches and mismatched digits. Review suggested lines, names and negations. The `studio` style combines timed cards, punch-ins on portrait footage, speech processing, a generated score and sound effects. Set `--camera fixed --voice keep --no-sfx --music off` for titles alone. For highlighted captions choose `--style captions`. Install fonts for the language of your footage. Graphics and scores support up to 20 minutes of output.

For a scenic edit use **组接** in the bin or give the CLI 2–24 videos in story order. Cocut selects a continuous window per file, normalizes frame rate and crop, and cuts to the chosen track. Check the centered crop and listen to the final MP4 for ambience transitions. Reopen with `cocut studio --resume <project-uuid>` using the same output directory.

## Export a multi-cursor replay

Open **导出 → 协作回放 / MP4** or run `cocut replay <project-uuid> --from 0 --duration 16` in the project workspace. The monitor plays a continuous excerpt of the exported cut. Pointers replay the complete edit at a readable speed in a fixed layout. Add `--no-sfx` to mute pointer clicks. The replay uses generic asset names but may show source thumbnails and captions from other parts of the recording. Review before sharing.

## Shared editing

**Drag over the player to discuss a crop.** Press `R` once or hold Alt / Option to start a box on a clip, a bin card or the inspector. Hold Shift to add another region. Inspect the count or enlarge the thumbnail before sending. The editor resolves clips, assets, captions and cuts first. It includes the cropped frame along with its source references, and renders unlinked panel information as a separate image. Connected hosts can receive the selected images. See [selection transport and privacy](docs/mcp.md#marquee-selection).

For a quick test, box the first three V1 clips and their audio in the sample. Ask the agent to trim one frame from the first clip’s end, two from the second and three from the third. At 24 fps the preview should go from 15.75 s to 15.50 s. Undo once to restore all three.

**Try a single edit across picture, sound and text.** In the bundled sample, select the V2 intro, then Shift-click the A3 chime and the subtitle that begins with “光穿过薄雾”. When the Codex in-app browser exposes WebMCP, ask in the current conversation.

> Shorten the intro to 2.5 seconds. Change the selected subtitle to “薄雾中，山脊泛蓝。” and play the chime one second into that line at 46% volume. Show me the draft.

The three references stay highlighted. Undo all three changes with Cmd/Ctrl+Z, or choose **应用修改** to save a new version. [Browser draft API](docs/mcp.md#editing-the-active-browser-draft)

**Codex desktop plugin preview.** Run this in a dedicated media directory with Node 22.14+ and a Codex CLI that supports local plugin marketplaces.

```sh
npx -y github:KAiLun-PAN/Cocut studio --app
```

Keep the terminal open. Ask Codex to open Cocut in the current conversation, or open **可剪 CoCut** from Plugins to use the plugin’s own thread. A restart may be needed. Native fullscreen, attachment display and networking require client support.

### Register MCP

After installing the CLI, run one line from the media folder. The final command prints the JSON for other local clients.

~~~sh
cocut install codex --app --root .
cocut install claude --root . --follow-workspace .
cocut install openclaw --root .
cocut install stdio --root .
~~~

In Codex desktop, restart after a local plugin update and choose **可剪 CoCut** in the thread’s new-tab menu. A supported composer can show separate references. The composer’s own **+** menu is for manual mentions. In other MCP Apps hosts, open `swarm_studio`. Use Shift, Cmd, Ctrl or **多选** to select up to 128 items. Click the count to review or remove them. Keep the conversation in the host. In clients with MCP Apps context support, a click updates the conversation. To keep an existing browser timeline, request `swarm_studio` with `follow=true` and choose **跟随本机选区** in the companion panel. In a plain MCP client, ask the agent to read `swarm_selection`. The optional `--follow-workspace .` installs a project submit hook. Review it in the host. Context added on submission may have no visible chip.

For a desktop chat that accepts pasted image files, press **Shift+C** in Cocut and paste into an empty draft. Each selected clip gets a still with its ID and frame range. A crop keeps its original pixels. This was tested with three separate attachments in the macOS Doubao app. The images are static. Live edits require a connected agent. Review privacy before pasting, as the receiving app may upload attachments immediately.

The same MCP session can receive independent role patches concurrently. One coordinator validates locks, revision numbers, caption edges, and a source-to-output frame map. A verified export adds a new version. Use the [MCP guide](docs/mcp.md) or run `npm test` for an executable example. The optional local model mode makes one request for `--agents solo` or three concurrent requests for `--agents team`. A fourth request can select emphasis from eligible caption IDs in `studio` style. Multiple pointers visualize operations at a readable cadence. They do not count model calls or expose private reasoning.

## Bin and timeline

Use **可剪 CoCut → 新建剪辑** to choose the primary video. Drop other local video, image or audio files in the bin. Select a card to preview it, then drag it to V2 or V3 for pictures, A2 or A3 for audio. Trim handles, reorder linked picture and sound, split a clip, and edit captions. Press **应用修改** to save a verified version before closing. The menu contains saved versions. Browser imports are project copies, up to 4 GB per file.

An agent can report work in progress in the bin and link a generated clip to its local code. Rebuilding the linked media refreshes the draft. A browser can reconcile a new agent proposal with unsaved edits. See the [studio walkthrough](docs/studio.md) and [seven concurrent proposals](test/mcp.test.js).

There is one primary timeline, with up to 64 extra placements across four non-overlapping lanes. Legacy XML exports timing, media references and tracks. Use MP4 for the final mix, framing and text. Inspect continuity and speech manually before delivery.

[中文文档](README.md) · [Contributing](CONTRIBUTING.md) · [License](LICENSE) · [Credits](NOTICE.md)
