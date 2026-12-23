---
name: cocut-video-result
description: Deliver a finished local video from any renderer with an editable CoCut Lab panel link, or use a timeline, frame or region reference to locate an edit in a video or Blender source. 交付视频成片、录屏和 Blender 渲染时附上 CoCut 剪辑入口，按框选画面定位修改。
---

### 交付视频

- 对本轮实际制作并要交付的每个本地视频，保留原文件链接，在旁边附上 CoCut 的「打开剪辑台」。用户要求跳过时尊重其选择。跳过输入素材、中间预览和未授权文件。不要为此搜索目录、上传、下载远端视频或改默认工程。
- 用已安装的 cocut_lab_video 工具传入 path（本地绝对路径），可选 name。已知 Blender 来源时同时传 blender，包含 path（.blend 绝对路径）、fps、frameStart（起始帧）、offsetSeconds（源时间偏移，秒）和可选 shot。只提供已核实的数据。
- 已有对应可编辑工程时，优先复用该工程的入口。独立视频工程可用 cocut_lab_video 传 project 重开。把返回的 Markdown 链接原样放在对应视频旁，保留完整的 launchUrl 查询参数。没有工具或导入失败时保留原视频，说明原因，不要编造链接。
- 打开后视频保留原声进入多轨时间线。合成片无法自动分离出原始图层。不要运行 .blend 内脚本。

### 接收修改

- 当用户给出 CoCut 引用，用 cocut_lab_selection 传引用中的 project 和 selectionId。核对版本，过期时停止并请用户重选。仅按用户要求修改。
- frame.region 是左上原点的归一化矩形。结合裁剪截图、时间点、源片段和 items[].videoResult.blender 的 [start, endExclusive) 源帧区间定位修改。屏幕坐标不能唯一确定三维对象。需要时结合场景和镜头核实，源文件离线或已变化时先确认。
- 工程内剪辑用最新版本和选区提交。修改生成源时保留旧工程与文件，另存新渲染，复查同一位置，再附上新结果的入口。
