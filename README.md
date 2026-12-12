# 可剪 Cocut

**开源 AI 自动剪辑台，给 Codex、Claude Code 和其他 MCP 客户端。** 多个角色并行分析同一条视频，在一条时间线上合并剪点。你可以暂停回放，检查哪句被删了、哪段挪了位置，再导出新版本。

[English](README.en.md) · [快速试用](#快速试用) · [接入-agent](#接入-agent) · [工作机制与调研](docs/research.md) · [参与开发](CONTRIBUTING.md)

[![可剪正在剪辑山色初晓。彩色指针拖入素材、拆分、删除重录、合并音画并放置字幕。](docs/workbench.gif)](docs/studio.jpg)

这段演示由内置样例和实际导出的动作记录生成。24 秒原片保留 5 段，共 378 帧、15.75 秒。彩色光标表示操作，数量随工作量变化。模型请求数和实际耗时可在运行报告里查看。演示可用 `node scripts/preview.js` 重建。

## 快速试用

需要 Node.js 22.14 或更新版本及 npm。终端执行一行，打开输出的本机网址。首次运行需要下载依赖，基础剪辑不要求登录、模型或 API Key。

```sh
npx -y github:KAiLun-PAN/Cocut studio
```

1. 点击 **协作剪辑** 回放示例，暂停后拖动进度。另一项 **事件回放** 还原分析和导出记录。
2. 点击 **原片** 检查删除区间。在 **剪点** 恢复内容，在 **字幕** 校对文字。应用修改会新增版本。
3. 导入一条本机视频。口播可以附加 SRT 或启用本地转写。试剪前先确认是否要识别重录。没有字幕时，默认仅处理明显的静音。
4. 导出 MP4、SRT、基础时间线 XML、剪辑与动作 JSON。XML 含本机源路径。旧版本和原片保留在本地。

### 安装与常用命令

```sh
npm install -g github:KAiLun-PAN/Cocut
cocut doctor
cocut demo
cocut cut talk.mp4 --srt talk.srt --dedupe --burn
cocut cut talk.mp4 --asr --script prompt.txt --dedupe --pace gentle
cocut cut travel.mp4 --mode montage --target 18
```

- `--pace gentle|balanced|tight` 分别对应舒缓、自然、紧凑。`--threshold=-42` 以 dBFS 指定静音门限。收音偏小时建议先用较低门限，检查起音和尾字。
- `--asr` 使用 [uv](https://docs.astral.sh/uv/) 和本地 faster-whisper。首次使用会下载依赖和模型。可设 `COCUT_WHISPER` 为本地模型目录，`COCUT_LANGUAGE=zh` 指定普通话。启动 `cocut studio --asr` 后导入框也会显示转写选项。
- `--script` 接受 UTF-8 纯文本提词稿，需要时间对齐的 SRT 或 ASR。在匹配良好时辅助校对和识别局部重录。重录自动删除需显式启用 `--dedupe`。若后一句没有匹配证据，程序会保留可疑段以供复核。
- `--mode montage` 针对一条无对白素材。按画面变化、亮度和对比度筛选片段，目标时长近似。剪辑师仍需检查故事顺序与完整性。
- 输出默认位于当前目录的 `.cocut/`。可用 `--out` 更改。用 `--plan plan.json` 传入 `cuts`、`protect`、`edits` 等选项。所有源区间使用秒，包含起点、不含终点。

## 接入 Agent

在专门的素材目录运行。以下命令会在已安装且可用的宿主 CLI 中注册持久的本机 MCP 服务。首次注册后重启宿主。只需要其中一行。

```sh
npm install -g github:KAiLun-PAN/Cocut && cocut install codex --root "$PWD"
npm install -g github:KAiLun-PAN/Cocut && cocut install claude --root "$PWD"
```

试着对 Agent 说 “用可剪打开 demo，给我工作台链接。让叙事、声音、字幕、画面分别提案。先展示要删的区间，再渲染已确认的版本。”

[工具和参数](docs/mcp.md) · [可选技能](skills/cocut/SKILL.md) · [四个角色并发提交的可执行测试](test/mcp.test.js)

## 怎么并行

| 路径 | 谁做决定 | 模型调用 |
| --- | --- | --- |
| 本地默认 | FFmpeg 抽帧与音频分析、字幕或转写同时运行，按规则合并 | 无大语言模型请求 |
| 宿主 MCP | 宿主在同一会话并发提交角色提案，用户或主剪审阅后提交 | 取决于宿主 |
| 本机模型 | 连接回环地址上的兼容服务，根据简报选择重录、停顿和标点策略 | `solo` 一次，`team` 三次 |

```sh
COCUT_URL=http://127.0.0.1:8080/v1 COCUT_MODEL=default_model cocut demo --agents team --brief "保留后一次重录，自然语速，中文全角标点"
```

并行模型请求可能更慢、消耗更多上下文。错误回复会保留原设置并写入报告。可剪通过版本号、提案修订号和单次合并避免覆盖。图形回放重排了动作的展示时间，不代表真实墙钟时长。

## 适用范围

当前聚焦单个媒体文件的非破坏性剪辑。浏览器导入上限 4 GB。大文件优先用命令行直接读取。XML 仅描述基础音画剪点，未在所有第三方软件实测。可剪有独立时间线，无需控制剪映客户端。保护区、字幕边界、帧数、音画时长和有声区间检查无法代替人工审片。

服务监听 127.0.0.1。请保护带随机路径的 Studio 地址。把字幕、截图等交给外部宿主时，请单独确认该宿主的数据处理方式。详见 [安全与隐私](SECURITY.md)。

## 开发

```sh
git clone https://github.com/KAiLun-PAN/Cocut.git
cd Cocut
npm ci
npm test
npm start
```

欢迎提交一个剪错的例子。[贡献指南](CONTRIBUTING.md) · [MIT](LICENSE) · [素材与上游署名](NOTICE.md)

本项目的完整标识为 **KAiLun-PAN/Cocut · 可剪**。与其他同名项目独立开发。
