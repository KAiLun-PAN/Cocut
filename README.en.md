# Cocut · 可剪

An open-source, local-first video editor for speech and scenic montages. Preview non-destructive cuts in your browser or edit through Codex, Claude Code and other MCP clients. No Cocut account or paid model is required.

[![Cocut interactive editor](docs/studio.jpg)](docs/workbench.gif)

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
cocut cut talk.mp4 --asr --script prompt.txt --pace gentle
cocut cut travel.mp4 --mode montage --target 18
```

Run `cocut --help` for options. Automatic transcription uses uv and faster-whisper. Set `COCUT_WHISPER` to an existing model folder for offline use. Plan-only workflows need no language model. Optional model mode uses a loopback chat completions endpoint. Review local files before sharing. Project JSON and XML can contain sensitive transcript excerpts or source paths.

## Shared editing

The same MCP session can receive independent role patches concurrently. One coordinator validates locks, revision numbers, caption edges, and a source-to-output frame map. A verified export adds a new version. Use the [MCP guide](docs/mcp.md) or run `npm test` for an executable example. Multiple pointers visualize operations at a readable cadence. They do not count model calls or expose private reasoning.

## Bin and timeline

Use **可剪 Cocut → 新建剪辑** to choose the primary video. Drop other local video, image or audio files in the bin. Select a card to preview it, then drag it to V2 or V3 for pictures, A2 or A3 for audio. Trim handles, reorder linked picture and sound, split a clip, and edit captions. Press **应用修改** to save a verified version before closing. The menu contains saved versions. Browser imports are project copies, up to 4 GB per file.

An agent can report work in progress in the bin and link a generated clip to its local code. Rebuilding the linked media refreshes the draft. A browser can reconcile a new agent proposal with unsaved edits. See the [studio walkthrough](docs/studio.md) and [six concurrent proposals](test/mcp.test.js).

There is one primary recording, with up to 64 extra placements across four non-overlapping lanes. Legacy XML exports timing, media references and tracks. Use MP4 for the final mix, framing and text. Inspect continuity and speech manually before delivery.

[中文文档](README.md) · [Contributing](CONTRIBUTING.md) · [License](LICENSE) · [Credits](NOTICE.md)
