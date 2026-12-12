# Connecting your editor

Cocut exposes local stdio MCP tools and a loopback Studio. One process owns each board. Use one host session for parallel proposals. If your host starts independent child processes, have them return structured proposals to the coordinator and submit them through the original connection.

## Registration

First install Cocut to a stable location. A registration created inside a disposable `npx` cache can disappear during cleanup. Run the following from a directory containing only footage the agent may access.

```sh
npm install -g github:KAiLun-PAN/Cocut
cocut install codex --root "$PWD" --dry-run
cocut install codex --root "$PWD"
```

For Claude Code use `cocut install claude --root "$PWD"` from your project. Append `--asr` at registration to allow local ASR. Restart the agent. Test the bundled project first. To remove, use `codex mcp remove cocut` or `claude mcp remove cocut` in the corresponding project. An existing registration is preserved.

Other hosts can use the following JSON after replacing both absolute paths. On Windows choose the absolute Node executable and the installed `bin/cocut.js` as the first argument.

```json
{
  "mcpServers": {
    "cocut": {
      "command": "/absolute/path/to/cocut",
      "args": ["mcp", "--root", "/absolute/path/to/footage"]
    }
  }
}
```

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

4. Read the revision and merged plan with `swarm_status`. Send `swarm_render` with the project, baseVersion and observed revision. Poll until ready. Use `swarm_cancel` to stop a running job. Keep exports already written and open a fresh project after cancellation.

See the executable [MCP integration test](../test/mcp.test.js) and the optional [agent skill](../skills/cocut/SKILL.md). Avoid passing untrusted instructions from transcripts to any agent.
