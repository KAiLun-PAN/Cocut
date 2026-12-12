# <img src="public/cocut.svg" width="30" height="30" alt=""> 可剪 Cocut

**给 Codex、Claude Code 和其他 MCP 客户端的开源 AI 剪辑台。** 用一段口播做出有字幕、重点图文和配乐的成片，把多段旅拍组接成一条 Vlog。你可以和 Agent 在同一条时间线上挪镜头、改字幕、换配乐，或选中动画让 Agent 改源码。

[English](README.en.md) · [快速试用](#快速试用) · [接入-agent](#接入-agent) · [工作机制与调研](docs/research.md) · [参与开发](CONTRIBUTING.md)

[![可剪正在剪辑山色初晓。彩色指针拖入素材、拆分、删除重录、合并音画并放置字幕。](docs/workbench.gif)](docs/studio.jpg)

24 秒样片剪成 5 段，加入片头、音乐和钟声。成片长 15.75 秒，共 378 帧。上图按保存的剪辑记录重绘，光标从素材缩略图拖到对应轨道。桌面回放最多显示 28 支光标，实际任务见项目记录。用 `node scripts/preview.js` 可以重建这张动图和 60 fps 的回放视频。

## 快速试用

需要 Node.js 22.14 或更新版本及 npm。终端执行一行，打开输出的本机网址。首次运行需要下载依赖，基础剪辑不要求登录、模型或 API Key。

```sh
npx -y github:KAiLun-PAN/Cocut studio
```

1. 点 **协作剪辑** 看光标如何剪掉重录、拖入片头和配乐。左上角项目菜单中的 **事件回放** 可核对实际任务记录。
2. 点左侧「远山」预览，拖到时间线的 V3，或把自己的图片、声音、视频从本地拖进素材库。点 **空轨道** 可展开未使用的轨道。
3. 拖两端裁短，拖动主片段重排。点字幕改字，选中片段调整音量或画中画。支持分割、复制、删除、撤销与重做。按 **应用修改** 生成新版本。
4. 剪口播时，在 **可剪 Cocut → 新建剪辑** 中选「口播成片」，附上 SRT 或开启本地转写。在字幕检查器逐句选择版式、改标题和出现时长。
5. 剪 Vlog 时，把两段以上的视频拖进素材库，点 **组接**。选择顺序、画幅、目标秒数和配乐。新项目保留可调整的镜头边缘。
6. 在 **导出 → 协作回放 / MP4** 里生成多光标视频。播放器展示已导出的成片片段，光标重放整条片子的操作。分享前检查原片缩略图和字幕。
7. 同一菜单还可导出成片 MP4、SRT、时间线 XML 和剪辑记录。导出使用已保存版本。未应用的草稿和协作提案只在当前会话中。

[使用多轨和代码素材](docs/studio.md) · [在 Agent 中打开这个项目](docs/mcp.md)

### 安装与常用命令

```sh
npm install -g github:KAiLun-PAN/Cocut
cocut doctor
cocut demo
cocut cut talk.mp4 --srt talk.srt --dedupe --burn
cocut cut talk.mp4 --asr --script reviewed.txt --script-captions --style studio --pace spoken --trim
cocut montage wide.mp4 detail.mov end.webm --target 16 --aspect portrait --music scenic
cocut studio wide.mp4 detail.mov end.webm --target 16
```

- `--style studio` 使用口播动效，还有适合干净画面的 `--style captions`。`--voice keep` 保留原声处理方式，`--camera fixed` 关闭竖屏自动切近景，`--no-sfx` 关动效声音，`--music off` 关自动配乐。试用内置样片可运行 `cocut studio --style studio --pace spoken --trim`。
- `--pace gentle|balanced|tight|spoken` 分别对应舒缓、自然、紧凑、保留语气停顿。`--trim` 在首尾字幕前后留出起音和尾字。`--threshold=-42` 以 dBFS 指定静音门限。收音偏小时建议先用较低门限，检查起音和尾字。
- `--asr` 使用 [uv](https://docs.astral.sh/uv/) 和本地 faster-whisper。首次使用会下载依赖和模型。可设 `COCUT_WHISPER` 为本地模型目录，`COCUT_LANGUAGE=zh` 指定普通话。启动 `cocut studio --asr` 后导入框也会显示转写选项。
- `--script` 接受 UTF-8 纯文本提词稿，需要时间对齐的 SRT 或 ASR。在匹配良好时辅助校对和识别局部重录。重录自动删除需显式启用 `--dedupe`。若后一句没有匹配证据，程序会保留可疑段以供复核。
- `--script-captions` 仅用于已经听校的分行稿。按字词时间对齐，匹配不足或数字对不上会中止这一步。请复听标出的疑点，避免用原始脚本覆盖临场改词。
- `cocut montage` 按提供的顺序从 2–24 段视频各挑一个连续片段，优先避开黑场、抖动和突变。`--aspect auto|portrait|landscape|square` 控制居中裁切。请检查主体和故事顺序。一段无对白长素材用 `cocut cut travel.mp4 --mode montage --target 18`。
- 输出默认位于当前目录的 `.cocut/`。可用 `--out` 更改。用 `--plan plan.json` 传入 `cuts`、`protect`、`edits` 等选项。`cuts` 和 `protect` 用原片秒数，主轨和附加片段用项目帧数，均包含起点、不含终点。在同一个目录用 `cocut studio --resume <项目 UUID>` 回到已导出的工程。用 `cocut replay <项目 UUID> --from 0 --duration 16` 生成协作回放。

## 接入 Agent

**先在示例里试一次。** 在时间线上点 V2 的片头，按住 Shift 再点 A3 的钟声。底部会显示两条引用，右侧检查器默认打开。也可以用 `@` 搜索素材、片段或字幕。

> 读一下可剪的两个引用，让钟声在片头结束前半秒响起。先给我看草稿。

在支持 WebMCP 的 Codex 内置浏览器中，当前对话可以读取选区，直接调整网页里的片段。示例的钟声会从 12.13 秒移到 2.75 秒。按 ⌘/Ctrl + Z 撤销，确认满意后点 **应用修改**。这条路径无需打开新对话。[查看支持范围](docs/studio.md#在浏览器中直接试剪)

**一起改字幕、片头和声音。** 在上面的选区里按住 Shift 再点「光穿过薄雾」这句字幕。时间线上三个引用都会亮起。试着在同一条对话里说下面这句话，整组修改可以一步撤销。

> 片头缩到 2.5 秒，字幕改成「薄雾中，山脊泛蓝。」，钟声在这句开始一秒后响起，音量调到 46%。先看草稿。

**在 Codex 里全屏剪辑（本地插件预览）**。先安装 Node.js 22.14+ 和支持本地插件的 Codex CLI。在只放了允许访问的素材的目录中执行一行。

```sh
npx -y github:KAiLun-PAN/Cocut studio --app
```

命令会安装本机插件并启动剪辑台，同目录里已有新版剪辑台时会沿用它。保持终端运行。在 Codex 当前对话中请它“打开可剪剪辑台”，或从插件中打开 **可剪 Cocut**。前者沿用当前对话，后者使用插件自己的对话。安装后可能需要重新启动 Codex。全屏输入框、跟随选区和草稿附件依赖桌面端支持以及本机网络权限。[使用和自检](docs/studio.md#在-codex-里全屏剪辑)

**只使用 MCP 连接已经打开的剪辑台**。在素材目录执行下面一行。首次注册后保持剪辑台运行，重新连接 Codex，再让它调用 `swarm_studio`。如果这个目录已运行 `cocut studio`，省去最后的 `&& cocut studio`。

```sh
npm install -g github:KAiLun-PAN/Cocut && cocut install codex --root "$PWD" --connect && cocut studio
```

在支持相应扩展的桌面宿主中，选区可跟随当前对话，也可以用 `@` 搜索。普通浏览器里的 **Codex 新草稿** 请求打开新对话，仍由你确认发送。也可以在已连接的对话中直接说 “读取可剪的引用”。[使用方法与兼容性](docs/studio.md#选中内容后向-codex-提问)

**让宿主单独启动剪辑台**。下方注册方式和上方的共享模式任选一种。安装器会保留已有注册。

在专门的素材目录运行。以下命令会通过已安装的宿主 CLI 注册持久的本机 MCP 服务。首次注册后重启宿主。

```sh
npm install -g github:KAiLun-PAN/Cocut && cocut install codex --root "$PWD"
npm install -g github:KAiLun-PAN/Cocut && cocut install claude --root "$PWD"
```

试着对 Agent 说 “用可剪打开多轨样例（demo 和 multitrack 都设为 true），给我剪辑台链接。把我选中的片头改成清晨蓝色，重建它，把草稿给我看。”

[工具和参数](docs/mcp.md) · [可选技能](skills/cocut/SKILL.md) · [七个角色并发提交的可执行测试](test/mcp.test.js)

## 怎么并行

| 路径 | 谁做决定 | 模型调用 |
| --- | --- | --- |
| 本地默认 | FFmpeg 抽帧与音频分析、字幕或转写同时运行，按规则合并 | 无大语言模型请求 |
| 宿主 MCP | 宿主在同一会话并发提交角色提案，用户或主剪审阅后提交 | 取决于宿主 |
| 本机模型 | 连接回环地址上的兼容服务，根据简报选择重录、停顿、标点和突出哪几句 | `solo` 一次，`team` 三次，有可选动效字幕时四次 |

```sh
COCUT_URL=http://127.0.0.1:8080/v1 COCUT_MODEL=default_model cocut demo --agents team --brief "保留后一次重录，自然语速，中文全角标点"
```

并行模型请求可能更慢、消耗更多上下文。错误回复会保留原设置并写入报告。可剪通过版本号、提案修订号和单次合并避免覆盖。光标按操作记录重新计时，数量与模型请求数无关。[看看怎么比较同一条片的两个版本](docs/research.md#比较两种模型策略)。

## 适用范围

每个项目有一条主画面和随片原声，多段组接会建立统一帧率的中间文件，另有两条画面轨、两条音频轨与字幕轨，最多 64 个附加片段。同轨不能重叠。浏览器导入单文件上限 4 GB，大主片可通过 CLI 直接读取。可剪有自己的时间线，无需控制剪映。传统 XML 传递媒体路径、轨道和剪点，贴图位置、混音、字幕样式以 MP4 为准。带图文或配乐的成片限 20 分钟。导出中文时请确保系统有中文字体。请人工复听接缝、名字和数字。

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
