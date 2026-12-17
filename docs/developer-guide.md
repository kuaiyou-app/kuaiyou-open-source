# 技能编写与联调手册

如何用 AI 编写并联调 Android 端侧**技能**。权威契约由已开启 MCP 服务的 App 通过 `GET /api/mcp/schema?version=2`（**快游大师 3.0.0+ SkillV2 嵌套积木**）或 `GET /api/mcp/schema`（兼容 V1）提供；本文示例仅说明用法，不构成字段或默认值定义。

## 1. 执行模型（V2 嵌套积木 vs 传统 V1）

- **快游大师 3.0.0+ 推荐使用 SkillV2（`schema_version: 2`）**：以嵌套积木树 `body`（根节点 `kind: "sequence"` 按顺序做，或 `kind: "whenSeen"` 看到就做）统一表达顺序流程、条件分支（`if`）、次数/条件/逐项循环（`repeat`，支持 `mode: "times" | "while" | "forever" | "each"`）、变量运算（`setVar`）、子技能调用（`callSkill`）、多指手势（`gesture`）、等待（`wait`）、跳出/结束（`break` / `end`），并配合顶层 `autoDismiss`（全局拦截弹窗）、`scheduledSubSkills`（执行期定时/周期子技能）与 `variables`（支持 `args` 外部传参）。
- **紧凑 V2 DSL（节省 75–80% token）**：3.0.0+ 端侧内置入站水合器（`hydrate_kuaiyou_skill` / `POST /api/mcp/hydrate`），`validate_kuaiyou_skill` 与 `push_reactive_skill` 均直接接受紧凑 V2 简写，落盘时统一展开为标准 `SkillV2`；回读已有技能可用 `get_skill(format: "compact")`。
- **兼容 V1（`goals` 数组）**：旧版基于 `Goal` + `Interrupt` 的状态驱动结构仍完全兼容，可按需导入运行。

### 1.1 不要再使用的字段与动作
- **`agentId`**：已剔除，生成的 JSON 不要带此字段。
- **`readText` / `setClipboard`**：已移除；V1 请用 `storeValue`（`source.type=screen|template`），V2 请用 `setVar` 节点。
- **V2 节点 `kind` 禁区**：`Node` 层没有 `forEach` 或 `continue` kind；逐项遍历请用 `kind: "repeat"` + `mode: "each"`，条件跳过请用 `if` / `break`。
- **校验**：CLI 实时获取客户端 Schema 并追加引用、重复 ID、循环等业务 lint，详见 [reactive-skill-api-reference.md](./reactive-skill-api-reference.md)。
- **`askAgent`**：执行期外联大模型已拦截；逻辑请用本地动作（`tap` / `swipe` / `launchApp` / `wait` 等）闭环。

## 2. 编写规范（基于 Schema）

编写前请调用 `get_kuaiyou_schema(version: 2)`（3.0.0+）或 `get_kuaiyou_schema`（V1），不要在项目中保存长期副本。

### 2.1 SkillV2 最小顺序示例（3.0.0+）
完整示例见 [`examples/03_V2按顺序做打开应用并等待.json`](../examples/03_V2按顺序做打开应用并等待.json)。核心结构：
- `schema_version: 2`
- `limits.maxDurationMs`：给包含循环的技能设置超时保护
- `body`：`{ "kind": "sequence", "id": "root_seq", "items": [...] }`（每个节点 `id` 唯一；动作节点为 `kind: "action"`）

### 2.2 自绘界面 / Canvas 视觉探针与选择策略（3.0.0+）
- **常规原生 App**：先用 `observe_screen` 拿截屏 + 可交互节点摘要，优先使用稳定的文本、`contentDescription`、`resourceId` 或语义定位。
- **自绘界面 / Canvas（无障碍树空白）**：先用 `ocr_screen`（支持归一化 `roi=[l,t,r,b]`）或 `color_probe`（点采样 + 色块占比复核）提取特征，再调用 `probe_selector` 在当前屏幕单点实测选择器命中后，再写入技能 JSON。
- **滑动与范围定位**：需要限定滑动起止路径或查找区域时，使用契约中声明的归一化路径/搜索区域字段（以当次 `get_kuaiyou_schema` 为准，勿编造未在契约中定义的字段）。

### 2.3 兼容 V1：目标 (Goal) 与 触发器 (Trigger)
核心是 `goals` 数组。每个目标有触发条件 `trigger`：
- `{"type": "immediate"}`：启动时立刻触发，或条件满足时尝试。
- `{"type": "afterGoal", "goalId": "xxx"}`：前一个目标完成后再触发。

### 2.4 兼容 V1：循环控制与逐项执行 (`forEach`)
需要重复执行时，用 `Goal` 的 `maxExecutions` 与 `cooldownMs`，不要写代码循环。目录技能应给出有限次数；`maxExecutions: 0`（无限）不要作为示范。`forEach` 详细字段、限制与默认值始终以 `GET /api/mcp/schema` 返回内容为准（3.0.0+ V2 请直接用 `kind: "repeat"` + `mode: "each"`）。
```json
{
  "id": "tap_checkin",
  "name": "点击签到",
  "trigger": {
    "type": "elementVisible",
    "target": { "type": "text", "text": "签到" }
  },
  "action": {
    "type": "tap",
    "target": { "type": "text", "text": "签到" },
    "timeoutMs": 3000
  },
  "constraints": {
    "maxExecutions": 1,
    "cooldownMs": 0
  }
}
```

### 2.5 全局拦截器 (Interrupts / autoDismiss)
弹窗打断主流程时，在 `interrupts` 中声明拦截器：
```json
{
  "name": "青少年模式弹窗",
  "when": { "type": "semantic", "description": "青少年模式弹窗提醒" },
  "dismiss": { "type": "semantic", "description": "我知道了按钮或关闭弹窗的叉号" },
  "priority": 10
}
```

## 3. 避坑

1. **不要用 `askAgent`**：会被拦截；只使用本地动作。
2. **少用绝对分辨率**：优先文本/ID/语义、OCR+ROI 或色块选择器；推送前可用 `probe_selector` 实测。
3. **`priority`**：多个拦截器同时命中时，数值更高的先处理。
4. **善用 `debug: true` 排错**：3.0.0+ 调用 `run_skill` 或 `push_reactive_skill` 时传入 `debug: true`，再通过 `get_execution_log` 查看结构化 `lastDebugReport` 定位精确失败节点。

## 4. 示例

见 `examples/`。
