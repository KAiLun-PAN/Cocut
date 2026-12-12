# 从多光标演示到可以验收的剪辑

## 找到的参照

| 参照 | 可以验证的能力 | 可剪采用的做法 |
| --- | --- | --- |
| [Screen Swarm](https://github.com/currenttime/swarm-video-skill) | 以成片为输入，合成彩色光标与逐渐铺开的时间线。与用户描述的剪映背景、多鼠标视频最接近。仅凭描述无法确认原视频的具体出处。 | 复现上游工作台，提取 MIT 许可的动作节奏，保留署名。重新计算落点，驱动真实区间的拖放、切分、移除、吸附与字幕定位。 |
| [Swarm Cursors](https://github.com/DhvanilPatel/swarm-cursors) | 多指针的视觉语言。 | 在自己的剪辑台里画光标，无需系统级鼠标控制或桌面权限。 |
| [AIYOUMOVIE](https://github.com/yubowen123/AIYOUMOVIE) | 短剧剪辑、计划审阅、多光标、字幕和配乐。 | 把计划和执行分开，检查每条提议及最终结果。光标数量无法证明并行推理。 |
| [ChatCut 插件](https://github.com/ChatCut-Inc/agent-plugin) 和 [安装说明](https://chatcut.io/docs/agent-plugin) | 可为宿主 Agent 提供工具与剪辑技能，涵盖素材、自动剪辑和可编辑时间线等。口述的 Check 可能是这款软件，尚未得到确认。 | 一个 stdio MCP 服务同时提供本机 Studio。能复用宿主能力，基础剪辑无需单独注册。 |
| [FormCut](https://github.com/nodemode-dev/formcut) | 开源多轨编辑、MCP 与本机媒体处理。 | 先把口播、集锦、可核验的帧映射做好。 |
| [另一款 Cocut](https://github.com/siennachen2002/cocut) 和 [AI Cut](https://github.com/heshengtao/ai-cut) | 已有相近名称和工作流。 | 本项目用完整名称「可剪 Cocut」，分享完整仓库地址和带所有者的包名。 |

## 光标如何跟着剪辑记录走

光标外形参考 [Swarm Rebuild 的演示](https://github.com/DhvanilPatel/swarm-cursors/tree/eef4b5e38dcfe30064d5272d8ce5ee738d855f80)。保留朝左上的尖头、两条直边和无尾柄的轮廓，两翼之间用一条相切的内凹圆弧连接。[同一条矢量路径](../public/mark.js)用于拖放光标、协作回放和标志。左上角的[中英文字标](../public/wordmark.svg)和[应用图标](../public/cocut.svg)把这个轮廓旋转到正右方，像播放键。按下时以尖端为中心缩放，点击位置保持不动。

[Screen Swarm 的原始实现](https://github.com/currenttime/swarm-video-skill/blob/81f59ee91bc71c38a87a2be89c4ee8b2a43a81d2/assets/project/src/Swarm.tsx) 提供了移动、停留、点击的节奏。可剪将这些路径映射到当前素材库、时间线、检查器和播放控件。快速移动时的拖影取自前 2 帧和前 4 帧，切换动作时保留光标颜色和编号。

[动作清单](../public/sequence.js) 确定素材版本、原片区间、剪点和输出位置。[手势](../public/gestures.js) 把这些位置换算成当前界面的坐标，[路径分配](../public/motion.js) 让同一枚光标从按下到松开都跟着片段。繁忙时优先展示取材、切分和移除。空闲时的移动用于衔接相邻动作，不会修改工程或发起模型请求。浏览器和 60 fps MP4 共用[绘制代码](../public/stage.js)。

## 如何分工

1. 抽帧、静音检测、语音或字幕处理可同时读一份素材。工作线程只产出带源时间的证据。
2. 在同一版素材上并发提交独立提议。叙事处理重录，声音决定停顿，字幕做局部修订，画面可以保护指定区间，素材编排与声音设计分别提交画面轨和声音轨，图文角色按字幕编号提出分镜。改动同一个字段的角色必须先解决冲突。保留区和被半截切开的字幕会阻止对应的删除建议。
3. 单一合并器把确认的建议转换成半开区间的整数帧，在同一条输出坐标轴上重排。字幕按同一个偏移量移动。由动作清单反算保留区间后再生成 FFmpeg 滤镜。
4. 一次提交生成一个版本。检查帧数、音视频时长，并重新解码有声区间以捕获误静音。音质、语义、节奏和视觉表现仍需观看和回听。
5. 事件流记录工种、动作、时间、输入证据和结果。可视化展示可公开的工作记录，不收集或生成模型内部推理。动作回放按可读速度重新计时，着色光标可以代表同一工种中的多项工作。

## 成本与限制

- 最低成本路径为本地媒体分析和 SRT，不需要调用模型。转写可用 [faster-whisper](https://github.com/SYSTRAN/faster-whisper)，首次拉取代码和模型需要网络。
- 连接宿主时见 [Codex MCP](https://developers.openai.com/codex/mcp/) 和 [Claude Code MCP](https://code.claude.com/docs/en/mcp)。模型调用费用和宿主订阅取决于用户环境。把同一份长字幕完整送给多个模型会重复消耗上下文。
- 本地兼容接口可用 [MLX LM Server](https://github.com/ml-explore/mlx-lm/blob/main/mlx_lm/SERVER.md)。多个请求在客户端同时发出并不保证 GPU 并行执行。小任务可能更适合一次模型请求。
- FFmpeg [音视频滤镜](https://ffmpeg.org/ffmpeg-filters.html)负责裁剪、转码和压字幕。XML 按 [Apple 的旧版格式](https://developer.apple.com/library/archive/documentation/AppleApplications/Reference/FinalCutPro_XML/DTD/DTD.html)导出基础片段。跨软件导入需在目标版本中复核。

## 验收标准

测试时固定媒体、转写结果、简报、模型和参数，比较单角色与并发角色的保留帧、字幕、接缝、耗时和令牌量。结构相等仅证明这一份决策一致。要声称剪辑质量相当，仍需要在未用于开发的不同说话人、题材和收音条件上做盲听盲看。应记录切掉有效字、残留口令、错误数字、字幕超出安全区、失配的插图和音效掩盖说话等问题。


## 比较两种模型策略

从仓库根目录运行。先启动本机兼容服务并指定 `COCUT_URL`、`COCUT_MODEL`。先用默认规则创建工程。把控制台里的项目编号换进下面的路径，使用同一个版本做两次对照。

```sh
node bin/cocut.js demo --style studio --pace spoken --trim
node scripts/compare.js .cocut/<project-id> --brief "去重保留后一次，分章节保留语气，字幕保留原样。"
node scripts/compare.js .cocut/<project-id> --brief "去重保留后一次，分章节保留语气，字幕保留原样。" --solo-first
```

把 `<project-id>` 替换成 UUID，参数 `--version` 默认为 1。脚本复用一次分析，不读取视频，不改原工程，不导出 MP4。模型需在本机运行，输入为简报、重录数量、停顿和标点统计，动效角色还会收到可用字幕片段。普通口播使用三次策略请求，有可用动效字幕时增加一次。另一次请求合并执行同样的选择。宿主 MCP 可以分配更多工种，也可以直接按用户指令提交，无须再调用本地模型。

关注 `match.cuts`、`match.captions`、`match.storyboard`，分别比较剪点、字幕以及图文和声音的编排。任何角色失败时 `match` 为 `null`。耗时只含模型决策和合并。服务没有回传用量时令牌数为 `null`。`overlappingCalls` 表示客户端请求有重叠，服务器可能排队。交换次序、固定提示并重复测试，能减少缓存和预热造成的误判。质量仍须听看整片。
