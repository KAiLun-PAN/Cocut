# 安装 CoCut

<a id="cocut-lab"></a>

## CoCut

> 请按 https://github.com/KAiLun-PAN/Cocut/blob/main/INSTALL.md#cocut-lab 安装或升级最新版 CoCut，接入你自己和这台电脑上的其他 Agent，保留已有工程，启用自动更新，然后在当前对话打开剪辑台。

本节适用于 **macOS**。一条指令安装 CoCut，并接入本机检测到的每个 Agent，不执行下方经典版步骤。无需管理员权限。没有检测到任何 Agent 时安装照常完成，并给出一段可粘贴的通用配置。旧版用户需要运行一次。

| Agent                     | 接入方式                                                                        | 选中的内容怎样进入对话                                                                                                   |
| ------------------------- | ------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------ |
| Codex                     | 本地插件                                                                        | 剪辑台作为对话面板打开，选中的内容直接成为输入框里的引用。在右侧浏览窗里打开时随下一条消息带入，需先在 设置 → Hooks 信任 |
| Claude Code               | 本地插件，终端与桌面端共用                                                      | 桌面端在浏览器面板里打开，选区随下一条消息带入，引用条可拖进输入框。终端里同样随下一条消息带入                           |
| Antigravity               | `~/.gemini/config/` 下的 MCP 配置和提交钩子                                     | 随下一条消息带入                                                                                                         |
| Qwen Code                 | `~/.qwen/settings.json`                                                         | 随下一条消息带入                                                                                                         |
| Cursor                    | `~/.cursor/mcp.json`                                                            | 按 **⇧C** 复制后粘贴。宽屏下可点「发到 Cursor」，在新对话的输入框里填好                                                  |
| WorkBuddy                 | `~/.workbuddy/mcp.json`，写入后在客户端确认信任                                 | 按 **⇧C** 复制后粘贴                                                                                                     |
| OpenClaw                  | `openclaw mcp add`                                                              | 按 **⇧C** 复制后粘贴                                                                                                     |
| 豆包                      | 在 插件 · 技能 → 添加 里新建 STDIO 自定义连接器，安装结果会列出要填的命令和参数 | 剪辑台作为对话面板打开，选中的内容直接成为输入框里的引用                                                                 |
| 其他支持本机 MCP 的客户端 | 把安装结果末尾的 `mcpServers` 配置合并进去                                      | 按 **⇧C** 复制后粘贴                                                                                                     |

Claude Code 的插件已用其自带校验器检查。Antigravity、Qwen Code、WorkBuddy 和 OpenClaw 按各自公开文档接入，发布前请在对应客户端实测一次。在输入框里显示引用标签取决于客户端是否支持 MCP Apps 的上下文更新，其余客户端的引用在发送时附上。

1. 确认 `node -v` 至少为 22.14，`npm -v` 可用。使用当前用户的 HOME，保留原有状态目录。不需要预先安装某个特定的 Agent。
2. 从本仓库的 GitHub 最新稳定版获取独立引导脚本。下列命令下载脚本，检查语法，运行安装并查看版本。需要审核时先查看脚本内容。若下载或校验失败，报告具体错误，不重置工程，不切换到演示工程。

```sh
(
  set -eu
  tmp="$(mktemp -d)"
  trap 'rm -f "$tmp/install-cocut.mjs"; rmdir "$tmp"' EXIT
  curl --proto '=https' --proto-redir '=https' -fsSL --retry 2 \
    https://github.com/KAiLun-PAN/Cocut/releases/latest/download/install-cocut.mjs \
    -o "$tmp/install-cocut.mjs"
  node --check "$tmp/install-cocut.mjs"
  node "$tmp/install-cocut.mjs" --install
  node "$HOME/.cocut/lab-desktop/launcher.mjs" --status
)
```

3. 读安装结果。每个 Agent 一行，✓ 表示已接入，→ 表示还差一步，✗ 给出失败原因，– 表示未检测到。一家失败不影响其他家。标 → 的如果正是你自己所在的客户端（例如豆包），先用客户端自带的能力把这一步做完：按结果里的命令、参数和环境变量新建本机 STDIO 连接器，名称填 CoCut。客户端不允许你自己添加时，把要填的内容原样交给用户，说明在哪个页面添加，等用户确认后再继续。只接入指定的 Agent 可加 `--agents claude,cursor`，可选 codex、claude、cursor、antigravity、openclaw、qwen、workbuddy、doubao。只要通用配置可加 `--print`。已有的其他 MCP 服务和钩子保持原样，首次改动某个配置文件前会在旁边留一份 `.cocut-backup`。读不懂的配置文件不会被改写。
4. 检查 `--status` 中的 current.version 和 autoUpdate。若曾手动暂停更新或回退，只有用户明确要求重新启用时才移除 `~/.cocut/lab-desktop/no-auto-update` 并取消 `COCUT_LAB_AUTO_UPDATE=0`。安装不改变已绑定工程。源码版的 runs 和显式指定的 COCUT_LAB_HOME 会沿用。仅在没有绑定时生成可编辑的示例「CoCut · 七问七答」。
5. 重新打开已接入的 Agent。先调用 `cocut_lab_link` 取得工程。对话里已有在剪的工程就传 `project`，有用户给的或 Agent 生成的本地视频就传它的 `path`（多个时取最新的成片），打开用户自己的视频。对话里没有任何视频时才传空对象，显示示例。Codex 和豆包接着调用 `cocut_lab_open`，由本地视频创建的工程传 `path: "/video/<project>"`，默认工程不传参数，剪辑台作为当前对话的面板打开，选中的内容直接进入输入框。Claude 桌面端在浏览器面板里打开 `launchUrl`。其他客户端有内置浏览窗就在里面打开，没有就把返回的链接原样交给用户。复用当前对话中的同一工程。Codex 用户在 **设置 → Hooks** 审阅 CoCut 的 SessionStart、Stop 和 UserPromptSubmit，或在 CLI 中使用 `/hooks`。不要代替用户设置信任。
6. 用户在剪辑台里点选片段、按 Shift 加选或在画面上拖框。时间线上方的引用条显示选中了什么，以及它是已附到输入框、会随下一条消息带入，还是需要复制粘贴。收到带有 project 和 selectionId 的引用后，用 `cocut_lab_selection` 读取，只修改用户要求的内容。再次选择或修改之后，较早的引用仍然可读，片段被删除后才失效。可在「更多」里关闭自动带入。
7. 交付本轮生成的本地视频时，对每份成片用 `cocut_lab_link` 传绝对路径 path，已有可编辑工程仅传 project，不主动开窗，将工具返回的剪辑入口放在原视频旁。已知 Blender 来源时附上文件、起始帧和帧率。用户拖框后，用 `cocut_lab_selection` 传 project 和 selectionId 读取局部 JPEG、时间、坐标和源帧。只有用户要求修改时才提交，提交前核对版本。[剪辑和引用](lab/README.md)

撤销接入可执行 `node "$HOME/.cocut/lab-desktop/launcher.mjs" --install --remove`，只移除 CoCut 自己写入的插件、配置项和钩子，保留本机工程。

### 自动更新与回退

稳定启动器位于 `~/.cocut/lab-desktop/launcher.mjs`。每次启动本地 MCP 时后台检查 GitHub 稳定版，自动检查最短间隔 10 分钟。通过 SHA-256 校验、隔离安装和 MCP 启动测试后才切换版本指针。**下次启动 MCP 生效**，不打断当前剪辑。未联网时仍可使用已安装版本。插件外壳、启动器、技能和 Hooks 的变更可重新执行上方安装指令。脚本变动可能需要再次审阅。

- 立即检查可执行 `node "$HOME/.cocut/lab-desktop/launcher.mjs" --check-update`。回到已保留的上一版可执行 `node "$HOME/.cocut/lab-desktop/launcher.mjs" --rollback`。回退暂停自动更新，首次安装尚无上一版。
- 仅暂停自动更新可执行 `touch "$HOME/.cocut/lab-desktop/no-auto-update"`。只卸载 Codex 插件可执行 `codex plugin remove cocut-lab@cocut-lab-local`。两者均保留本机工程。
- 如果要切换工程，明确指定时才用 `--install --project "/素材目录/.cocut/工程UUID"`。同一工程的素材、旧版本和编辑历史无需迁移。新安装的版本目录为 `~/.cocut/versions/`，状态在 `~/.cocut/lab-desktop/state/`，示例在 `~/.cocut/lab-demo/`。
- 在支持插件的宿主中，Skill 和 MCP 提供交付指引。[经用户信任的 Hooks](https://learn.chatgpt.com/docs/hooks) 会在会话开始时补充指引，检测到本地视频链接缺少入口时可提醒 Agent 一次。入口由 Agent 写入回复。客户端限制、用户禁用、工具缺失或没有本地文件时无法保证自动附上。

## 经典版 CoCut

把下面这句话发给能运行本机命令的 Agent。请先把当前工作目录切到准备用来剪片的项目。

> 按 https://github.com/KAiLun-PAN/Cocut/blob/v0.18.4/INSTALL.md 给这个 Agent 安装可剪，只接当前项目。支持时打开当前对话的可剪面板，用自带样片验证框选片段和画面截图。

## 安装流程

1. 确认当前 Agent 和项目目录。只接入用户指定的客户端和素材目录。不要把整个用户目录或系统根目录当素材库。需要 Node.js 22.14+、npm 和相应客户端的 CLI。已有同名连接时先检查，保留原配置。
2. 安装固定版本到用户自己的工具目录。无需管理员权限、独立账号或 API Key。以下示例在 macOS / Linux 下执行。Windows 用 PowerShell 的 `$HOME` 和实际 Node 可执行文件。遇到没有可执行 CLI 的客户端，使用下方的标准配置。
3. 在当前项目中选择一行注册命令。只有在用户要求自动跟随时才加 `--follow-workspace .`。它写入项目级的提交钩子。由用户在客户端审核信任。不要替用户信任、发送对话或打开额外权限。

```sh
dir="$HOME/.cocut/versions/v0.18.4"
npm install --prefix "$dir" --no-save --no-package-lock --no-audit --no-fund github:KAiLun-PAN/Cocut#v0.18.4
cli="$dir/node_modules/@kailun-pan/cocut/bin/cocut.js"
node "$cli" doctor
```

| 当前宿主                   | 选择一行                                                                                       |
| -------------------------- | ---------------------------------------------------------------------------------------------- |
| Codex 桌面端               | `node "$cli" install codex --app --root .`                                                     |
| 仅 Codex CLI               | `node "$cli" install codex --root .`                                                           |
| Claude Code                | `node "$cli" install claude --root .`                                                          |
| 支持 `mcp add` 的 OpenClaw | `node "$cli" install openclaw --root .`                                                        |
| 其他本机 stdio 客户端      | `node "$cli" install stdio --root .`，把返回的 `cocut` 项合并到该宿主的 MCP 配置中，保留其他项 |

桌面插件会登记到 `cocut-local`。在没有独立注册时，插件本身会启动共享剪辑服务。已有 `--connect` 连接时，要保留对应的本地服务。可剪插件每次只绑定一个媒体目录。发现已绑定另一个目录，先说明会切换到哪个目录并保留用户原有配置。

加 `--dry-run` 查看注册计划。Codex 的 `mcp add` 和 OpenClaw 使用客户端的服务配置，Claude Code 使用当前项目的 local 范围。素材根目录由 `--root` 限定，提交钩子另外校验工作目录。OpenClaw 旧版若无 `mcp` 命令，先报告版本和限制。不要自动升级。远程客户端需要在能访问素材和剪辑台的同一台机器上运行服务。

如需提交消息时自动带上选区，可在 Codex 或 Claude Code 的安装命令中加 `--follow-workspace .`。此选项与桌面端可见引用相互独立。它会在项目里的 `.codex/hooks.json` 或 `.claude/settings.local.json` 写入本机命令。保留文件中的其他配置，请勿把本机路径、私人素材或 `.cocut` 目录提交到公开仓库。

## 验收

- Codex 桌面端更新本地插件后由用户重启客户端，回到要剪片的对话，选择右侧标签栏的 **＋ → 可剪 CoCut**。[OpenAI 本地插件说明](https://developers.openai.com/plugins/build/plugins#install-a-local-plugin-manually)介绍了安装、缓存和重启。不要关闭用户的客户端或代为确认权限。
- 重新连接 MCP。应能列出 `swarm_studio`、`swarm_selection` 和 `swarm_preview`。当前对话不能热加载时，说明客户端需要的最少重连步骤。不要中断用户正在做的事。
- 空会话调用 `swarm_studio({})`。若客户端没有应用视图，使用 `swarm_open` 的 `{"demo":true,"multitrack":true}`，在当前对话里提供返回的本机 `studio` 链接。已有项目时保留它，单独打开示例。等待 `swarm_status` 进入 `review` 或 `ready`。测试只用自带素材。
- 宿主未重连时也可以用 `node "$cli" studio --root . --out .cocut` 启动本机剪辑台。命令会复用已有服务，保留当前项目。打开命令返回的本机网址。若提示按 Ctrl+C 停止，工作时请保留此进程。之后接入的 Agent 会共享这个窗口。
- 在样片中选择片头和钟声。能操作页面的 Agent 可以完成这一步。用 `swarm_selection` 核对两个片段及起点。用户要求试剪时，用刚读到的 `project`、`selectionId`、`previewKey` 调用 `swarm_preview`。仅在用户要求时应用或导出。明确报告已经验证的步骤和客户端仍需用户确认的步骤。
- 区分三件事。`swarm_selection` 读到片段说明数据可读。`node "$cli" doctor --app --root .` 中 `lastConnection.lastSelection` 表示嵌入面板收到宿主回执。要验证可见引用，还需在发送前检查输入框里的两项，移除一项，然后再点同一个片段。没有观察到界面时明确说明，不代发消息。
- 接到选区的请求时，优先使用随消息携带的组编号。切换选区、版本变化或失去连接后重新核对。可剪不仿制宿主输入框。原生标签、全屏和跟随支持见[兼容说明](docs/mcp.md#selection-and-drafts)。

- 检查框选时，用 `R` 框住样片前三段 V1 和关联波形，预期收到三个独立片段。再在样片开头拖框选中画面，调用 `swarm_selection` 或同一标签的 `cocut_selection`。支持图片时应收到对应片段和一张 JPEG。确认清除后不能再读到上一组。请勿将截图数据写入调试日志。
- 若文件面板显示 **Couldn’t display 可剪工程**，按[分步诊断](docs/studio.md#在-codex-里全屏剪辑)检查本次打开请求。保留可操作的网页选区。另有一个可选的手动途径，选区里按 **Shift+C** 可复制预览图片。用户粘贴时目标应用可能立刻上传附件，安装验证不需要把图片发到外部。

## 撤销

桌面端可运行 `codex plugin remove cocut@cocut-local`，再用 `codex plugin marketplace remove cocut-local` 移除专用目录注册。若启用了提交钩子，使用 `node "$cli" hook remove --workspace . --host codex` 或把末尾替换成 `claude`，只移除可剪在此项目的跟随项。按实际注册方式运行 `codex mcp remove cocut`、`claude mcp remove cocut -s local` 或 `openclaw mcp unset cocut`。对手工配置，只删除对应服务。请保留素材目录里的 `.cocut`，其中有工程和成片。

## English

> Install Cocut for this agent using https://github.com/KAiLun-PAN/Cocut/blob/v0.18.4/INSTALL.md. Limit media to this project. Open the in-chat editor where available and verify a group of clips and a cropped frame with the bundled sample.

Use the stable installation above, then choose the row for the active client. Omit `--follow-workspace .` unless the user wants a project submit hook. Preserve existing registrations and leave host trust decisions to the user. Reconnect, list the tools and open `swarm_studio`, or use `swarm_open` with `demo` and `multitrack` both true. Confirm two selected sample clips through `swarm_selection` before claiming live integration. See the [MCP guide](docs/mcp.md) for scope and client differences.
