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

Cocut currently works on one source per project. Legacy Final Cut XML exports basic audio and video cuts. The project has its own timeline. Inspect continuity and speech manually before delivery.

[中文文档](README.md) · [Contributing](CONTRIBUTING.md) · [License](LICENSE) · [Credits](NOTICE.md)
