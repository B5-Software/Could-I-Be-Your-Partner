# 推理显示与保留说明

## 推理内容与摘要

GUI（Chat / Code / Babe）、WebUI 和 TUI 共用同一套后端推理字段：
- 完整可读推理标为 **「推理内容」**，服务商提供的摘要标为 **「推理摘要」**。
- 已适配 OpenAI Responses 的 `summary_text`、兼容 API 的 `reasoning_content` / `reasoning.text` / `reasoning.summary` 以及 Claude 的 `thinking` 块。
- 只有加密推理块而没有可读文本时，界面不会显示空思考框或乱码。
- 手机端显示完整可读内容；Wear OS 手表端出于屏幕空间限制，最多显示 160 字符预览。

设置 → **Token 与上下文** 提供两个开关（与 TUI `/config` 同步）：

- **请求推理摘要（默认开）**：为支持的 OpenAI Responses / Codex 请求开启 `reasoning.summary=auto`，为 Claude 开启 `thinking.display=summarized`。不额外调第二个模型，也不会强开旧版已关闭的思考模式。
- **保留加密推理（默认关）**：开启后，聊天记录和导出文件（JSON / Markdown）会保存服务商返回的加密推理块与签名；关闭后仅新写入与导出不再包含，活跃工具轮次仍会在内存中保留必要的续接状态。

加密状态严格绑定原模型、端点和账号，切换模型或账号时不会跨源发送。

## 计费说明

- [Claude 官方说明](https://platform.claude.com/docs/en/build-with-claude/thinking-steering-and-cost)：生成思考摘要不另收费，但内部思考 token 仍按正常输出计费，关闭摘要显示不会省掉这部分费用。
- [OpenAI 官方说明](https://developers.openai.com/api/docs/guides/reasoning)：内部 reasoning token 按输出计费。

CIBYP 只展示服务商返回的可读内容与摘要，不会对加密推理块做任何破解或重放恢复。
