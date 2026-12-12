# 用可剪改一条片子

## 先试一遍

从空文件夹执行 `npx -y github:KAiLun-PAN/Cocut studio`，打开终端显示的本机链接。它会准备好一条有意保留了重录的示例。素材库有主片、带源码的片头、一张远山、配乐和钟声。看 **协作剪辑**，再停下来亲手改。

| 想做的事 | 操作 |
| --- | --- |
| 加自己的素材 | 直接拖进左侧，或点导入。单击卡片预览。加号把片段放在播放头附近的空位 |
| 加主片 | 左上角 **可剪 Cocut → 新建剪辑**，选主片与可选的字幕、提词稿 |
| 裁短和重排 | 拖片段两端。拖动主片段中间重排，原声一起移动 |
| 分割、复制、删除 | 选中后用工具栏，或按 Ctrl / ⌘ 加 B、D，删除用退格键 |
| 撤销或重做 | Ctrl / ⌘ 加 Z、Shift Z。输入字幕时由文本框处理快捷键 |
| 校对字幕 | 点字幕条，改字后直接看预览。清空文本仅隐藏这一句，原声不变 |
| 放大检查接缝 | 时间线右上角缩放，左右方向键逐帧移动，空格播放 |
| 选择来源 | 点击生成素材，检查器显示关联的源码文件名。用下面的命令把选择交给宿主 |
| 版本与导出 | **应用修改** 写入新版本，随后点 **导出**。左上方项目菜单可重新载入历史设置 |

## 怎么分轨

V1 和 A1 是同一条主片的画面和声音。V2 放覆盖画面，V3 放画中画，A2 放配乐，A3 放音效。视频放在画面轨默认静音，有声音的视频也能拖到音频轨使用。点空轨道按钮可以展开折叠的轨道。拖入后检查实际占用的长度，遇到已有片段或成片末尾会裁短。同轨不能重叠。

手动添加的覆盖画面、画中画和音效默认跟随主片段。重排主片时它们跟着移动，删除关联主片段也会删掉相应的附加片段。配乐默认按成片时间固定。可以在属性中更换跟随方式。调整超出范围时请先裁短附加片段。手动调整主轨后，切回自动剪点可以重新选择节奏。

草稿用浏览器解码原片和独立素材。浏览器不支持某些编码，预览接缝、音量和字幕排版可能与导出略有不同。检查交付质量请播放最终 MP4。传统 Final Cut XML v5 提供基本轨道和片段位置，未验证每个剪辑软件的导入效果。移动项目可能需要重新链接媒体。

## 让本机 Agent 改当前动画

命令行示例假定已安装 `npm install -g github:KAiLun-PAN/Cocut`。让 `cocut studio` 保持运行，在同一工作目录打开另一个终端。选择「晨光 · 片头」或时间线上的同名片段，再执行

```sh
cocut selected
cocut asset list
cocut asset timeline
```

`selected.item.code` 指向当前项目的 `example/dawn.mjs`。可以在宿主里说“把我在可剪里选中的片头换成浅蓝色，先读取选择，再只改这段动画，运行示例生成器，保留时间线长度”。检查过代码后，用 `node "<项目内的 dawn.mjs 路径>"` 生成相邻的 `dawn.mp4`。素材库监听成片文件的变化。若新片段过短或缺少对应音轨，旧版会保留。核对后应用修改。素材文件、旧版输出和关联源码互相独立。

支持 WebMCP 的浏览器可只读调用 `cocut_selection` 和 `cocut_timeline`。通过 MCP 启动的剪辑台使用 `swarm_selection` 和 `swarm_asset`。宿主能否在输入框显示附件取决于宿主本身。`cocut hook` 只输出可选的 UserPromptSubmit 结构化上下文，内容限于 ID 和帧范围，默认没有安装任何钩子。

## 让一个生成任务先出现在素材库

以下操作针对用 `cocut studio` 启动的项目。默认素材根目录是启动时的当前目录。可用 `--root` 指定专用素材目录，`--out` 指定项目目录，后续命令也使用同一 `--out`。多个项目可用 `--project` 指定目标 ID。

```sh
cocut asset begin --name "地图动画" --code map.mjs
cocut asset progress --asset <id> --generation 1 --progress 45
cocut asset finish --asset <id> --generation 1 --file map.mp4
```

把占位符换成第一条命令返回的 ID 和 generation。代码文件应已存在。生成工作由宿主执行，等视频写完再通知 finish。生成出错时用 `asset fail`，重新生成用 `asset begin --asset <id>`，再读取新的 generation。已有文件可直接 `cocut asset add --file map.mp4 --code map.mjs`。追加 `--no-watch` 关闭后续文件监听。可剪只读取授权目录中的文件，不会自动运行任意代码。

使用 `cocut asset timeline` 核对当前版本和帧率后，把 [MCP 指南](mcp.md) 中的提案保存为 JSON，去掉 project 字段，再执行 `cocut asset place --file patch.json`。浏览器将显示新提案，应用前可继续调整。未应用的手动草稿需要先在浏览器核对合并，宿主读取的服务端时间线只包含已保存内容和待确认提案。

## 重新打开

保留原素材和整个 `.cocut` 目录。用 `cocut studio --resume <项目 UUID>` 从已保存的版本恢复。可在控制台、`cocut asset timeline` 或 `.cocut` 下的项目文件夹名里找到 UUID。如果主片在工作目录之外，用 `cocut studio /path/to/original.mp4 --resume <项目 UUID>` 明确指出原文件。示例生成器使用本地安装时的依赖路径，清理临时 npx 缓存或移动安装后可能需要重新导入。一次性 `cocut cut` 的输出不是 Studio 工程。
