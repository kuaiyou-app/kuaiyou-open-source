# Changelog

本仓库按 [Keep a Changelog](https://keepachangelog.com/zh-CN/1.1.0/) 记录面向用户的变更。`autoace-cli` 的 npm 版本见 `autoace-cli/package.json`。

## Unreleased

## [1.2.0] - 2026-12-17

1.1.0 未单独发布到 npm，与本版一起发布（`npm i -g autoace-cli@1.2.0`）。

### Added

- 新增 `get_pending_confirm` 工具：查询「待手机确认」的导入状态。`push_reactive_skill` 会解析返回的 `skillId` / `assignedSkillId` 与 `pendingTicket`，确认被拒绝或失败时立即返回，确认通过后再进入可重试的运行流程。
- `run_skill` 与 `push_reactive_skill(run=true)` 支持单次调用的 `idempotencyKey`，重试不会重复执行；`get_execution_log` 支持透传 `executionId`。
- 新增工具参数：`get_kuaiyou_prompts(scope)`、`list_skills(includeComponents)`、`delete_skill(force)`（附回收站说明）、`capture_screenshot(maxWidth, quality)`，截图响应附带屏幕尺寸信息。

### Changed

- `observe_screen` 默认请求紧凑屏幕树（`compact=true`）与压缩截图（`maxWidth=540&quality=65`），减少上下文 token；可传 `compact=false` 取回完整树。兼容平铺树、外层 `tree` 包裹与旧版树结构，过滤零尺寸节点。
- 读取并缓存 `/api/mcp/health` 的 `capabilities` / `bindMode` / `lanReachable`，旧版 App 不支持新接口（返回 404）时自动降级，不报错。
- 调试执行严格按 `executionId` 区分本次与历史执行记录，识别 `completedImmediately` / `executionStatus` 终态。
- 同步更新 `agent-skills/autoace/`（覆盖全部 26 个 MCP 工具）。

### Fixed

- `observe_screen` 漏认可点击节点（`isClickable`）。

## [1.1.0] - 2026-12-17（未单独发布，随 1.2.0 发布；适配快游大师 3.0.0）

### Added

- **SkillV2（`schema_version: 2`）与紧凑 V2 DSL 完整支持**：
  - `get_kuaiyou_schema` 新增可选参数 `version`（`1` | `2`，默认 `1`），支持拉取快游大师 3.0.0 `/api/mcp/schema?version=2` 嵌套积木权威契约。
  - 新增 `hydrate_kuaiyou_skill`（`POST /api/mcp/hydrate`）：将紧凑 V2 DSL 展开为标准 `SkillV2` JSON。
  - 新增 `get_skill`（`GET /api/mcp/skills/{id}`，支持 `format: "canonical" | "compact"`）：拉取单条技能，`compact` 视图可节省约 75–80% 上下文 token。
  - `validate_kuaiyou_skill` 与 `push_reactive_skill` 自动识别 V1 / V2 / 紧凑 V2 DSL，V2/紧凑载荷联动端侧 `POST /api/mcp/validate` 返回结构校验结果与 `repairs`。
- **自绘界面 / Canvas 视觉探针三件套**（快游大师 3.0.0+）：
  - 新增 `ocr_screen`（`GET/POST /api/mcp/ocr_screen`，支持归一化 `roi`）、`color_probe`（`POST /api/mcp/color_probe`）与 `probe_selector`（`POST /api/mcp/probe_selector`），默认 15s 超时。
- **调试传参与结构化 Trace**：
  - `run_skill` 与 `push_reactive_skill` 新增可选参数 `args`（SkillV2 输入参数覆写）与 `debug: true`（走 `POST /api/mcp/debug_run` 采集结构化 `lastDebugReport`）。
  - `push_reactive_skill` 识别 3.0.0 会话信任热更新响应（`pendingConfirm: false, applied: true`），避免无谓等待确认重试（首次导入仍须手机确认）。
- 新增 V2 示例 `examples/03_V2按顺序做打开应用并等待.json`。

### Changed

- `contract-schema-validator` 新增对 SkillV2 `Node` 层 `kind` 判别字段的错误分支折叠，V2 校验失败时仅聚焦真实出错路径，不再输出兄弟节点噪音。
- `deviceRejected` 新增 HTTP `426`（`needs_upgrade`，技能依赖新版 App）与 `413`（请求体超 2MB 上限）精准提示，并补充 `429` 重操作并发限流说明。
- `scripts/build-skill-index.js` 支持对 V2 技能生成 `V2_SEQUENCE` / `V2_WHEN_SEEN` / `SKILL_V2` 索引类型。
- 同步更新 `agent-skills/autoace/`（覆盖全部 25 个 MCP 工具）及全套文档中的 3.0.0 App MCP 入口路径。

## [1.0.12] - 2026-10-01

### Fixed

- MCP stdout 不再混入非 JSON-RPC 内容：移除 dotenv（v17 启动时会向 stdout 打印提示行，并会读取客户端 cwd 下任意 `.env`，可能改写设备地址）。配置只来自 MCP 客户端 env 与 `pair_device` 本机记录。
- `push_reactive_skill` 仅在 HTTP 415 时回退表单提交；设备返回 400（技能被拒）时直接报告真实原因，不再二次提交掩盖错误。
- 单次网络抖动不再被判为断线：健康探测失败会重试一次后才要求重新配对。
- 移除钉死在易受攻击版本的 `overrides`（fast-uri / hono / ip-address），升级 `@modelcontextprotocol/sdk` 至 1.31，生产依赖 `npm audit` 清零。

### Changed

- `run_skill wait:true` / `push_reactive_skill run:true` 在客户端提供 progressToken 时发送 `notifications/progress` 保活；客户端取消请求后立即停止轮询（技能在手机上可能仍在运行）。
- `skillJson` / `planJson` 文件路径输入限制 1 MiB。
- 文档推荐 npx 启动时钉住主版本 `autoace-cli@1`。
- npm 发布改为 Trusted Publishing（OIDC）+ provenance，不再使用长期 `NPM_TOKEN`。

## [1.0.11] - 2026-08-15

### Added

- MCP 工具 `observe_screen`：一次返回截屏 + 可交互节点摘要（文案 / id / bounds / centerPct）和当前包名。写选择器时优先用它，而不是完整 `get_ui_tree`。
- `pair_device` 成功后把地址与配对码写入本机 `~/.config/autoace/device.json`（可用 `KUAIYOU_CONFIG_DIR` 覆盖）。冷启动优先用这份记录，不必为换地址改 mcp.json。
- `push_reactive_skill` 可选 `run: true`、`run_skill` 可选 `wait: true`：等到技能结束或失败后返回 log 摘要；失败/超时附带截屏。仍须手机确认，CLI 不会跳过 App 确认框。

### Changed

- 社区技能目录去测试化：`skills/` 改为打开微信/支付宝、关弹窗、文案签到；头条回归 JSON 与抖音无限上滑移到 `autoace-cli/fixtures/device/`。`examples/` 同步改为打开应用与拦截弹窗并签到。
- 配对成功后的能力清单改为默认自动化主路径（pair / observe / 校验推送 / 可选等到结束）；`plans_*` 仅在用户明确要求领域教练时再用。MCP 仍注册全部工具，不改名。

### Fixed

- `push_reactive_skill` 现在与 `validate_kuaiyou_skill` 一样接受 `.json` 文件路径；此前 validate 能过、push 会把路径当 JSON 正文拒绝。
- 文档与代码对齐：去掉已删除的 ADB 通道表述；贡献指南 clone URL 改为 `kuaiyou-open-source`；Node 基线改为 ≥20（CI 20/22）。
