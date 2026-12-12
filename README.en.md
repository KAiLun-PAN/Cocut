# <img src="public/cocut.svg" width="30" height="30" alt=""> Cocut · 可剪

An open-source, local-first video editor for speech and scenic montages. Preview non-destructive cuts in your browser or edit through Codex, Claude Code and other MCP clients. No Cocut account or paid model is required.

[![Cocut interactive editor](docs/workbench.gif)](docs/studio.jpg)

The sample replay reconstructs 45 recorded editing operations in 15.75 seconds. The cursor paths adapt to the visible editor, with up to 28 pointers on a wide display. See the project log for actual task and model activity. Run `node scripts/preview.js` to regenerate the GIF, cover and 60 fps MP4.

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

**Try a single edit across picture, sound and text.** In the bundled sample, select the V2 intro, then Shift-click the A3 chime and the subtitle that begins with “光穿过薄雾”. When the Codex in-app browser exposes WebMCP, ask in the current conversation.

> Shorten the intro to 2.5 seconds. Change the selected subtitle to “薄雾中，山脊泛蓝。” and play the chime one second into that line at 46% volume. Show me the draft.

The three references stay highlighted. Undo all three changes with Cmd/Ctrl+Z, or choose **应用修改** to save a new version. [Browser draft API](docs/mcp.md#editing-the-active-browser-draft)

**Codex desktop plugin preview.** Run this in a dedicated media directory with Node 22.14+ and a Codex CLI that supports local plugin marketplaces.

```sh
npx -y github:KAiLun-PAN/Cocut studio --app
```

Keep the terminal open. Ask Codex to open Cocut in the current thread, or open **可剪 Cocut** from Plugins to use the plugin’s own thread. You may need to restart Codex after the initial install. The fullscreen view, native composer, selection attachments and access to the local frame require host support. [Setup, diagnostics and removal](docs/mcp.md#codex-desktop-plugin).

### MCP without the plugin

To connect Codex to an existing Studio, install Cocut in a stable location. Run the following in a dedicated media folder with the Codex CLI available. Leave off the last `&& cocut studio` if Studio is already running in that folder.

```sh
npm install -g github:KAiLun-PAN/Cocut && cocut install codex --root "$PWD" --connect && cocut studio
```

Reconnect Codex and ask it to open `swarm_studio`. Select a clip, subtitle or asset, then Shift-click to add another. Compatible desktop hosts support live context, explicit attachment to an unsent draft, and `@` search. In a browser, type `@` in the bottom bar or press Cmd/Ctrl+J to toggle it. **Codex 新草稿** requests a new local draft. To stay in an existing connected conversation, ask for `swarm_selection`. [Setup and host support](docs/mcp.md#share-a-running-studio).

The same MCP session can receive independent role patches concurrently. One coordinator validates locks, revision numbers, caption edges, and a source-to-output frame map. A verified export adds a new version. Use the [MCP guide](docs/mcp.md) or run `npm test` for an executable example. The optional local model mode makes one request for `--agents solo` or three concurrent requests for `--agents team`. A fourth request can select emphasis from eligible caption IDs in `studio` style. Multiple pointers visualize operations at a readable cadence. They do not count model calls or expose private reasoning.

## Bin and timeline

Use **可剪 Cocut → 新建剪辑** to choose the primary video. Drop other local video, image or audio files in the bin. Select a card to preview it, then drag it to V2 or V3 for pictures, A2 or A3 for audio. Trim handles, reorder linked picture and sound, split a clip, and edit captions. Press **应用修改** to save a verified version before closing. The menu contains saved versions. Browser imports are project copies, up to 4 GB per file.

An agent can report work in progress in the bin and link a generated clip to its local code. Rebuilding the linked media refreshes the draft. A browser can reconcile a new agent proposal with unsaved edits. See the [studio walkthrough](docs/studio.md) and [seven concurrent proposals](test/mcp.test.js).

There is one primary timeline, with up to 64 extra placements across four non-overlapping lanes. Legacy XML exports timing, media references and tracks. Use MP4 for the final mix, framing and text. Inspect continuity and speech manually before delivery.

[中文文档](README.md) · [Contributing](CONTRIBUTING.md) · [License](LICENSE) · [Credits](NOTICE.md)
