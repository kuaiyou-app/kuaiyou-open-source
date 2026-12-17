# 快游大师技能库：AI 自动化案例

下面的案例用于展示 Agent 与手机协作的思路，不提供固定 JSON 模板。技能字段、动作类型和默认值必须以当前 App 的 `get_kuaiyou_schema` 返回结果为准。

## 案例一：自动签到与领取积分

场景：多个 App 每天需要重复查找签到和领取入口。

推荐流程：

1. 开启快游大师（**3.0.0+** 推荐）MCP 服务，调用 `get_kuaiyou_schema(version: 2)` 获取 SkillV2 实时契约（旧版 App 用默认 V1）。
2. 调用 `observe_screen`（截屏 + 可交互节点摘要）确认当前页面上与签到、领取相关的可交互元素。完整树仅在摘要不够时再用 `get_ui_tree`。
3. Agent 根据实时契约生成技能（标准 V2 或紧凑 V2 DSL），优先使用稳定的文本、资源 ID 或语义选择方式，避免依赖绝对屏幕坐标。
4. 调用 `validate_kuaiyou_skill`。CLI 会重新获取客户端契约并联动端侧校验返回具体错误。
5. 校验通过后调用 `push_reactive_skill`（可带 `run: true, debug: true`）；首次在手机端审阅并确认导入。

适配新版本 App 或目标应用页面变化时，应重新读取契约和 UI 树，而不是沿用旧 JSON 结构。

## 案例二：当前页面答题辅助

场景：用户希望 Agent 分析当前题目，并生成一次性的本地点击技能。

推荐流程：

1. 调用 `observe_screen` 获取当前题目画面与可点击候选项；摘要不够时再 `get_ui_tree`。
2. 调用 `get_kuaiyou_schema`，按当前客户端支持的动作和选择器生成临时技能。
3. 使用 `validate_kuaiyou_skill` 校验后再推送，手机端确认内容无误后执行。

截图和节点树可能包含敏感信息。只在可信环境中处理，不要把配对码、截图或页面文本提交到仓库。

## 案例三：自绘界面 / Canvas 视觉探针编排（3.0.0+）

场景：目标页面为 Canvas / 自绘控件，无障碍树里几乎没有可点击文字节点。

推荐流程：

1. 调用 `ocr_screen`（全屏或指定 `roi: [left, top, right, bottom]`）获取文字行、`centerPct` 与 `suggestedRoi`；需要判断按钮高亮或状态灯时再调 `color_probe` 取样十六进制色值与匹配占比。
2. 调用 `probe_selector` 对拟写入的 OCR / 色块选择器做单点实测，确认当前画面稳定命中后再组装成 SkillV2。
3. 使用 `validate_kuaiyou_skill` 校验并通过 `push_reactive_skill(run: true, debug: true)` 联调；若步骤未命中，调 `get_execution_log` 查看 `lastDebugReport` 精准定位。

## 分享案例

提交技能前，请遵循[贡献指南](../CONTRIBUTING.md)：注明快游大师版本和目标 App 版本，提供真机演示，并确认技能已经通过当前客户端契约校验。仓库示例只用于交流实现思路，不是可替代 `GET /api/mcp/schema` 的契约副本。
