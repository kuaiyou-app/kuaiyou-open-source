# autoace-cli

**The Agentic Skills** - 快游大师电脑端 MCP CLI（npm 包名：`autoace-cli`）。让 Claude Code / Codex / Cursor 等连接 Android 上的「快游大师」App，编写并推送**智能体技能**与**领域教练学习计划**。

配套 Agent Skill：`npx -y skills add kuaiyou-app/kuaiyou-open-source --skill autoace -g -y`。CLI：`npm install -g autoace-cli@latest`。

- **npm**：https://www.npmjs.com/package/autoace-cli
- **源码**：https://github.com/kuaiyou-app/kuaiyou-open-source/tree/main/autoace-cli
- **官网文档**：https://kuaiyou-app.github.io/docs/
- **接入教程**：https://github.com/kuaiyou-app/kuaiyou-open-source/blob/main/docs/mcp-ecosystem-tutorial.md

兼容旧命令名：`kuaiyou-mcp-server`（同一二进制）。

> 旧 npm 包 `kuaiyou-mcp-server` 已废弃，不再更新。请改用 `autoace-cli`；`kuaiyou-mcp-server` 命令本身仍随本包安装，无需改动现有 MCP 配置。

## 要求

- Node.js ≥ 20、npm ≥ 10
- 手机已安装快游大师（**3.0.0+** 完整支持 SkillV2 嵌套积木、紧凑 V2 DSL、视觉探针与 `debug_run`），并开启 **MCP 服务**（技能库顶栏「MCP」胶囊，或 我的 → 应用设置 → 开发者与高阶协同 → 电脑 AI 协同 (MCP)）
- 局域网模式：手机与电脑同一 Wi‑Fi；点击「复制给 Agent」可获取完整连接配置（亦支持 USB `adb forward` 转发本机端口）

## 安装 / 配置

```bash
npm install -g autoace-cli@latest
```

`autoace-cli` 是 stdio MCP server。请在 AI 客户端中注册，而不是只在普通终端前台运行：

```text
serverName: autoace
transport: stdio
command: autoace-cli
args: []
env:
  KUAIYOU_DEVICE_IP: "192.168.1.100:41899"
  KUAIYOU_MCP_PAIRING_CODE: "482917"
```

也可用 `command: npx` + `args: ["-y","autoace-cli@1"]`（钉住主版本，避免每次启动静默拉取新的大版本）。env 可省略，首次把 App 复制文案交给 `pair_device` 即可。

如果客户端提供 TLS 地址，可改用 `KUAIYOU_DEVICE_URL=https://host:port`。当前仅提供 IP 的客户端仍通过兼容的局域网 HTTP 通道连接；此时应使用可信、隔离的网络，因为配对码和屏幕数据不会获得传输层加密保护。

端口与配对码每次开启 MCP 服务都会变化；配对码不要写入项目仓库、日志或 Git 提交。本机 `device.json` 权限应为 600。连续错码返回 `429` 时，按 `Retry-After` 等待后再试。

## 契约获取

CLI **不内置**技能或学习计划 Schema。

- 技能：`get_kuaiyou_schema` → `GET /api/mcp/schema`（默认 V1；快游大师 3.0.0+ 传 `version: 2` 请求 `/api/mcp/schema?version=2` 获取 SkillV2 嵌套积木契约）；`validate_kuaiyou_skill` / `push_reactive_skill` 自动识别 V1 / V2 / 紧凑 V2 DSL，运行时拉取对应契约并联动设备校验。
- 紧凑 V2 DSL 与视觉探针（3.0.0+）：`hydrate_kuaiyou_skill`（`POST /api/mcp/hydrate`）、`get_skill(format: "compact")`（`GET /api/mcp/skills/{id}?format=compact`）、`ocr_screen`（`/api/mcp/ocr_screen`）、`color_probe`（`/api/mcp/color_probe`）、`probe_selector`（`/api/mcp/probe_selector`）。
- 调试传参、幂等与待确认闭环（3.0.0+ / CLI 1.2.0+）：`observe_screen` 默认走紧凑树（`compact: true`）与缩图（`maxWidth: 540, quality: 65`）省 ~70% token；`get_pending_confirm` 可只读查询待确认队列与最近终态；`push_reactive_skill(run: true)` 撞受保护 ID 时自动按生效 `skillId` 执行、遇手机拒绝（`REJECTED`/`FAILED`）立即中止等待；`run_skill` 与 `push_reactive_skill` 支持 `args`、`debug: true` 与 `idempotencyKey`（`wait/run` 自动生成单次幂等键防重试双跑）；`get_execution_log` 支持可选 `executionId`；`list_skills(includeComponents: true)` 可见可复用组件；`delete_skill(force: true)` 软删进入 7 天回收站（官方/只读受保护资产返 `403 protected_asset`）。
- 生成规则：`get_kuaiyou_prompts` → `GET /api/mcp/prompts`（推荐写技能时传 `scope: "compact"` 省 ~70% token；设备权威；勿缓存/写入仓库；404 请升级 App，禁止用仓内 markdown 兜底）。
- 领域教练计划：`plans_schema` → `GET /api/mcp/plans/schema`；`plans_validate` / `plans_deploy` 运行时拉取该端点。**禁止**把 `learning-plan.schema.json` 镜像进本仓当权威。

客户端是唯一契约源；未连接设备时不能执行完整契约校验。若设备返回 `404`（旧版 App 未暴露新路由）或 `426`（技能依赖更高版本 App，如 `needs_upgrade`），工具会明确提示升级手机端快游大师。

### 配对与会话开场

`pair_device` 成功后会综合展示：

1. **配对成功**（`POST /api/mcp/pair`）
2. **用户提供的连接/配对材料**（`connectionInfo`：App 复制文案中的地址与 `设备：品牌 · Android · 分辨率 · App` 等；也可传结构化 `host`/`port`/`code`/`deviceLabel`）——设备画像来自用户材料，**不**由 CLI 假定 pair 响应体结构
3. **CLI 能力摘要**

传入的地址/配对码会覆盖本 MCP 进程的目标，并写入本机配置（默认 `~/.config/autoace/device.json`，可用 `KUAIYOU_CONFIG_DIR` 覆盖）。下次冷启动优先使用该记录，无需改 mcp.json。换设备或 App 重新开启 MCP 时再 `pair_device` 即可覆盖。

设备工具在请求前会探活 `GET /api/mcp/health`（免鉴权）。超时、连接拒绝或网络失败会**立刻停止**，提示设备已断开、需要重新配对，并清掉进程内的旧地址覆盖与 pair 缓存——不会继续对失效 IP 截屏/拉 schema。HTTP `401`/`429` 是配对码或限流，不是掉线；业务路由 `404` 是 App 过旧，请升级。

配套 Agent Skill（`autoace`）要求：配对后先展示该综合上下文（默认自动化主路径，不要把 `plans_*` 当并列主功能）；若用户同条消息已给出编写任务则立即继续，否则等待指示。写技能前优先调用 `observe_screen`（截屏 + 可交互节点），不要一上来拉取完整 `get_ui_tree`。调试时 `push_reactive_skill` 可带 `run: true`（或随后 `run_skill` 带 `wait: true`），CLI 会等到技能结束或失败并返回 log 摘要，失败附带截屏；手机确认框仍须用户点，CLI 不能跳过。

### 计划 MCP tools（仅当用户明确要求领域教练 / 学习计划）

| Tool | 设备路由 |
|------|----------|
| `plans_schema` | `GET /api/mcp/plans/schema` |
| `plans_list` | `GET /api/mcp/plans` |
| `plans_get` | `GET /api/mcp/plans/{id}` |
| `plans_validate` | schema + `POST /api/mcp/plans/validate` |
| `plans_deploy` | `POST /api/mcp/plans`（`pendingConfirm=true`，须手机确认） |
| `plans_delete` | `POST /api/mcp/plans/delete` `{ "planId" }` |

部署成功仅表示进入确认流；同 id 覆盖含进度；新 id 无保有槽返回 HTTP 409。

也可全局安装：`npm install -g autoace-cli`，客户端 command 使用 `autoace-cli`。

## License

Apache-2.0
