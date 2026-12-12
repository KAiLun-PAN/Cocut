# 参与可剪 Cocut

欢迎用中文或英文提交建议。最有帮助的反馈是可复现的**剪错位置**，例如应该保留的半句话、被切掉的吸气或偏了一帧的字幕。

## 本地运行

```sh
git clone https://github.com/KAiLun-PAN/Cocut.git
cd Cocut
npm ci
npm test
npm start
```

使用 Node.js 22.14 或更新版本。运行 `node bin/cocut.js doctor` 检查环境。浏览器打开终端输出的本机地址。测试会生成临时文件，并在结束时清理自己的项目。测试默认无需在线模型。

## 从一个具体问题开始

- **口播**。在 `test/editor.test.js` 写最小的字幕、静音和预期保留区间，再修改 `lib/speech.js` 或 `lib/edit.js`。
- **动作回放**。同一份 `actions.json` 应能还原每个源帧和所有输出坐标。用 `node scripts/preview.js` 生成固定画幅的演示，核对拖动终点。
- **平台适配**。写明操作系统、Node、FFmpeg 版本、素材帧率和编码。欢迎补充 Windows、Linux、Claude Code 和 XML 导入实测。
- **模型能力**。给出同一份素材在单角色、并发角色下的决策差异、耗时、失败数，以及哪一段更好听。

## 提交前

1. 用可公开、可再分发的短样本或程序生成的波形复现。请勿提交私人素材、完整日志、原始字幕、带本机路径的 XML、浏览器访问地址或模型文件。
2. 运行 `npm test` 以及 `npm pack --dry-run`。用户能看见的变化请附效果对比。对不确定的结果说明验证范围。
3. 保留 MIT 许可和第三方署名。修改剪辑行为时写清新的默认值、如何撤销及一个边界测试。

Small pull requests and reproducible cases are welcome. Include the expected edit, the observed edit and a redistributable fixture. Keep private media out of issues as well as commits.
