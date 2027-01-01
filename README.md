# <img src="public/cocut.svg" width="30" height="30" alt=""> 可剪 CoCut

**给 Codex、Claude Code 和其他 MCP 客户端的开源 AI 剪辑台。** 用一段口播做出有字幕、重点图文和配乐的成片，把多段旅拍组接成一条 Vlog。你可以和 Agent 在同一条时间线上挪镜头、改字幕、换配乐，或选中动画让 Agent 改源码。

[English](README.en.md) · [快速试用](#快速试用) · [接入-agent](#接入-agent) · [工作机制与调研](docs/research.md) · [参与开发](CONTRIBUTING.md)

[![可剪正在剪辑山色初晓。彩色指针拖入素材、拆分、删除重录、合并音画并放置字幕。](docs/workbench.gif)](docs/studio.jpg)

24 秒样片剪成 5 段，加入片头、音乐和钟声。成片长 15.75 秒，共 378 帧。上图按保存的剪辑记录重绘，光标从素材缩略图拖到对应轨道。桌面回放最多显示 28 支光标，实际任务见项目记录。用 `node scripts/preview.js` 可以重建这张动图和 60 fps 的回放视频。

## CoCut Lab 多轨剪辑台

点预览或按 **F**，把单帧画面和时间码引用到对话。双指捏合缩放时间轴，拖片段两端裁剪，拖字幕调整全片位置。AI 改动前会核对当前版本。协作回放从空轨开始，后续更新只标记有改动的部分。支持的原生面板可附上图像，其他客户端可以读取时间点。

> 请按 https://github.com/KAiLun-PAN/Cocut/blob/main/INSTALL.md#cocut-lab 安装或升级最新版 CoCut，接入你自己和这台电脑上的其他 Agent，保留已有工程，启用自动更新，然后在当前对话打开剪辑台。

[安装说明](INSTALL.md#cocut-lab) · [操作与快捷键](lab/README.md)

## 让 Agent 安装经典版

先打开一个只放剪辑素材的项目，把下面这句话发给本机 Agent 即可。支持 Codex、Claude Code、新版 OpenClaw 和其他本机 stdio MCP 客户端。

> 按 https://github.com/KAiLun-PAN/Cocut/blob/v0.18.0/INSTALL.md 给这个 Agent 安装可剪，只接当前项目。支持时打开当前对话的可剪面板，用自带样片验证框选片段和画面截图。

[安装与撤销](INSTALL.md) · [15 秒四项选区试剪对照](https://github.com/KAiLun-PAN/Cocut/releases/download/v0.13.0/Cocut-0.13.0-selection.mp4)

## 快速试用

需要 Node.js 22.14 或更新版本及 npm。终端执行一行，打开输出的本机网址。首次运行需要下载依赖，基础剪辑不要求登录、模型或 API Key。

```sh
npx -y github:KAiLun-PAN/Cocut studio
```

1. 点 **协作剪辑** 看光标如何剪掉重录、拖入片头和配乐。左上角项目菜单中的 **事件回放** 可核对实际任务记录。
2. 点左侧「远山」预览，拖到时间线的 V3，或把自己的图片、声音、视频从本地拖进素材库。点 **空轨道** 可展开未使用的轨道。
3. 拖两端裁短，拖动主片段重排。点字幕改字，选中片段调整音量或画中画。支持分割、复制、删除、撤销与重做。按 **应用修改** 生成新版本。
4. 剪口播时，在 **可剪 CoCut → 新建剪辑** 中选「口播成片」，附上 SRT 或开启本地转写。在字幕检查器逐句选择版式、改标题和出现时长。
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

**框出想改的地方，在原对话说怎么剪。** 直接拖框截取播放器中的局部画面。按一次 `R`、点 **框选** 或按住 ⌥ / Alt 拖动，可以从片段、素材和右侧面板起笔。按 Shift 加选，Esc 取消。点时间线上方的数量查看每项，点缩略图放大截图。

| 在样片里框选                 | 发给已接入的 Agent                                              |
| ---------------------------- | --------------------------------------------------------------- |
| 主轨前三段和下面对应的波形   | 读取可剪选区，三段结尾分别裁掉 1、2、3 帧，先预览。             |
| 第 0 秒画面里的太阳          | 把我框到的片头缩成 38% 的画中画，放到右上角，主轨音量调到 80%。 |
| 右侧字幕面板中被删掉的第二句 | 恢复这句重录，保留两边剪短的停顿。                              |

可剪优先引用匹配的素材、片段、字幕和剪点。画面截图会附带命中的来源。没有对应来源的面板信息以局部图补充。一次可选 128 项，其中最多 4 张图。选中后，支持图像的宿主可收到所框内容。详见[框选范围和隐私](docs/studio.md#框选和截图)。

**试一次跨轨剪辑**　选中示例里的 V2 片头、A3 钟声和「光穿过薄雾」这句字幕。接着发出这条要求。

> 读取可剪选区，把片头缩到 2.5 秒，字幕改成「薄雾中，山脊泛蓝。」，钟声放在这句开始一秒后，音量调到 46%。先看草稿。

整组修改一次撤销。可剪还支持主轨裁剪、音量调整、把选中素材放上新轨道和调整叠加层。确认后点 **应用修改**，另存为新版本。[图文说明](docs/studio.md#在浏览器中直接试剪)

| 使用方式                    | 选区怎样进入对话                                                                                                                                                                             |
| --------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Codex 桌面端                | 在当前对话右侧的 **＋** 中打开 **可剪 CoCut**。支持引用的客户端会分别收到每一项。在左下角的 **＋** 里搜索素材可手动添加单条消息的引用。参见[安装和排查](docs/studio.md#在-codex-里全屏剪辑)  |
| 支持 MCP Apps 的客户端      | 在对话里请 Agent 调用 `swarm_studio`。宿主支持选区上下文时，点选会同步到对话。已有剪辑窗口时可请求 `follow=true`，在小面板点 **跟随本机选区**                                                |
| Codex、Claude Code 项目钩子 | 安装时选择开启。完成宿主要求的信任审核后，提交消息时附带本工作目录最近的选区编号和帧范围。不会自动发消息，发送前也可能看不到标签                                                             |
| 其他 MCP 或 WebMCP 客户端   | 在原对话说“读取可剪选区”，调用 `swarm_selection` 或 `cocut_selection`。支持资源选择的客户端还能选 `cocut://selection/current`                                                                |
| 可粘贴多张图片的桌面应用    | 在可剪按 **Shift+C**，回到对话框粘贴。每个片段生成一张带时间码的图，截图保持原样。在 macOS 豆包桌面版的未发送草稿中验证过三张独立附件。[操作和隐私说明](docs/studio.md#把选区粘贴到其他应用) |

**手动注册 MCP**　安装 CLI 后，在素材目录选择一条。`--follow-workspace .` 可选。使用共享模式时，首个 MCP 连接启动剪辑台，同目录后续连接可以复用。安装后重新连接宿主。

```sh
cocut install codex --app --root .
cocut install claude --root . --follow-workspace .
cocut install openclaw --root .
cocut install stdio --root .
```

只使用 Codex CLI 时可运行 `cocut install codex --root .`。已启动的剪辑台可以用 `--connect` 连接。全屏和输入框的呈现由宿主控制。[MCP 接口和兼容说明](docs/mcp.md) · [Agent 操作指南](skills/cocut/SKILL.md)

## 怎么并行

| 路径     | 谁做决定                                                           | 模型调用                                       |
| -------- | ------------------------------------------------------------------ | ---------------------------------------------- |
| 本地默认 | FFmpeg 抽帧与音频分析、字幕或转写同时运行，按规则合并              | 无大语言模型请求                               |
| 宿主 MCP | 宿主在同一会话并发提交角色提案，用户或主剪审阅后提交               | 取决于宿主                                     |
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
