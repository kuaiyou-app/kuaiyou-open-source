# autoace reference

配套主文件：[SKILL.md](SKILL.md)。Agent 仅在需要错误处理、完整工具表或无 MCP curl 时读取本文。

## Full MCP tool surface

`tools/list` 仍注册全部工具。配对成功 brief（`formatCliCapabilities()`）只列**默认自动化主路径**；本表才是完整面。缺工具 → 升级 CLI 并按 [SKILL.md](SKILL.md)「Cursor 如何真正重载 autoace」重载。

**默认主路径：** `pair_device` → `observe_screen` → `get_kuaiyou_prompts` + `get_kuaiyou_schema` → `validate_kuaiyou_skill` → `push_reactive_skill`（可 `run: true`）。`plans_*` 仅当用户明确要求学习计划 / 领域教练时使用。

### Session / contract

| Tool | 作用 |
| --- | --- |
| `pair_device` | `POST /api/mcp/pair`；用 `connectionInfo` 或结构化 `host`/`port`/`code`/`deviceLabel` 合成设备画像 + 能力摘要；覆盖本进程目标并写入本机 `device.json` |
| `get_kuaiyou_schema` | `GET /api/mcp/schema`（默认 `version: 1`；快游大师 3.0.0+ 传 `version: 2` 拉取 SkillV2 嵌套块权威契约 `/api/mcp/schema?version=2`） |
| `get_kuaiyou_prompts` | `GET /api/mcp/prompts`（技能/计划生成规则；支持可选 `scope: "compact" \| "skill" \| "plan" \| "all"`，写技能推荐 `scope: "compact"` 省 ~70% token；需 App 支持） |
| `plans_schema` | `GET /api/mcp/plans/schema`（计划权威契约；需 App 支持） |

### Screen & visual probes

| Tool | 作用 |
| --- | --- |
| `observe_screen` | **优先**：默认紧凑树（`compact: true`）+ 缩图（`maxWidth: 540, quality: 65`）省 ~70% token，含可交互节点摘要（text/id/bounds/centerPct/orientation/aspectRatio）+ 当前包名；需精确像素框可传 `compact: false` |
| `ocr_screen` | （3.0.0+）`GET/POST /api/mcp/ocr_screen`：整屏或指定归一化 `roi=[l,t,r,b]` 端侧离线 OCR，返回文字行、`centerPct`、`suggestedRoi` 与 `boundsPx` |
| `color_probe` | （3.0.0+）`POST /api/mcp/color_probe`：按 `points` 百分比点取色并返回 `suggestedSelector`，或按 `color`/`roi`/`tolerance`（`"STRICT"\|"NORMAL"\|"LOOSE"` 或 `0..255`）/`minRatio` 复核色块占比 |
| `probe_selector` | （3.0.0+）`POST /api/mcp/probe_selector`：推整套技能前对当前屏幕单点实测标准或紧凑 `TargetSelector` 对象/文本简写（支持可选 `package`） |
| `capture_screenshot` | 仅当前屏幕截图（支持可选 `maxWidth` `240..2160`、`quality` `30..95`，并在支持时附注 `X-Screen-*`/`X-Orientation`/`X-Foreground-Package` 元信息） |
| `get_ui_tree` | UI 节点树（默认完整导出；支持可选 `compact: true` 剪枝空容器；体积大且可能含敏感文案，摘要不够时再用） |

### Skills lifecycle

| Tool | 作用 |
| --- | --- |
| `validate_kuaiyou_skill` | 拉契约 + 校验 + 业务 lint；自动识别 V1 / V2（`schema_version: 2`）/ 紧凑 V2 DSL，3.0.0+ 联动 `POST /api/mcp/validate` 返回端侧结构校验与 `repairs` |
| `hydrate_kuaiyou_skill` | （3.0.0+）`POST /api/mcp/hydrate`：将紧凑 V2 DSL 展开为 100% 标准 `SkillV2` JSON（不入库） |
| `push_reactive_skill` | 校验后部署（支持 V1 / V2 / 紧凑 V2 DSL）；`skillJson` 可为 JSON 或 `.json` 路径；撞受保护资产 ID 时自动重映射并返回 `idRemapped: true` + 新生效 `skillId`/`assignedSkillId`（`run=true` 自动用新 ID 运行）；首次导入返回 `pendingConfirm: true` 与 `pendingTicket` 须手机确认（设备声明 `pending` 能力时自动轮询，遇 `REJECTED`/`FAILED` 秒级退出）；热更新已信任则返回 `pendingConfirm: false, applied: true`。可选 `run: true`、`args`、`debug: true`、`idempotencyKey` |
| `get_pending_confirm` | （只读）`GET /api/mcp/pending`：查询当前待确认队头（含 `ticket`、`assetId`、`securityWarningReason`）、队列长度及最近 5 条终态记录（`CONFIRMED`/`REJECTED`/`FAILED` 与 `ticket`/`persistedSkillId`） |
| `list_skills` | 列出设备上已装技能（含 `quota`/`schemaVersion`/`role`/`canRead`/`targetPackages`/`inputParams`）；传 `includeComponents: true` 可同时列出可复用组件 |
| `get_skill` | `GET /api/mcp/skills/{id}`：读取单条技能完整 JSON；3.0.0+ 传 `format: "compact"` 返回紧凑 V2 DSL（约省 75–80% token） |
| `delete_skill` | 按 id 删除（支持可选 `force: true` 绕过 `409 component_in_use` 组件引用拦截）；存量用户资产软删进手机端 7 天回收站（返回 `recoverable`/`recycleId`/`expiresAt`）；官方预置（`builtin_*`）或 `canRead=false` 只读资产返回 `403 protected_asset`（仅支持手机端删除） |
| `run_skill` | 开始执行（`POST /api/mcp/run`，3.0.0+ 传 `debug: true` 走 `POST /api/mcp/debug_run` 记录 `lastDebugReport`）。支持 `args` 传参、可选 `idempotencyKey`（`wait: true` 未传时单次自动生成 `cli_<uuid>` 防双跑）、`wait: true` 轮询或瞬时完成（失败/超时带缩图截屏） |
| `stop_skill` | 停止当前执行 |
| `get_skill_status` | 执行状态（`wait`/`run` 未开时的中途查看） |
| `get_execution_log` | 最近执行日志（3.0.0+ 含 `lastDebugReport` 结构化步骤轨迹）；支持可选 `executionId` 精准查看单次运行快照（仍必传 `skillId` 兼容旧 App） |

### Plans lifecycle

仅当用户明确要求领域教练 / 学习计划时使用；不要在写技能开场时调用。

| Tool | 设备路由 |
| --- | --- |
| `plans_list` | `GET /api/mcp/plans` |
| `plans_get` | `GET /api/mcp/plans/{id}` |
| `plans_validate` | schema + `POST /api/mcp/plans/validate`（不持久化） |
| `plans_deploy` | `POST /api/mcp/plans`（`pendingConfirm=true`） |
| `plans_delete` | `POST /api/mcp/plans/delete` `{ "planId" }`（无确认框，慎用） |

## Error decision tree

| 现象 | 处理 |
| --- | --- |
| 设备已断开 / 地址已失效 / 超时 / 连不上 | **先认断开**：请用户到 App 重新复制「复制给 Agent」，`pair_device`（connectionInfo 全文）。成功会覆盖本机保存的地址，无需改 mcp.json。不要用旧 IP 继续截屏/schema |
| `Not connected` / 工具调用失败但目录仍 ready | 第二层：mcp.json 冷启动仍是旧值或 stdio 死通道；按 [SKILL.md](SKILL.md) Cursor 重载步骤；curl 仅打**当前** App 地址 |
| `401` | 配对码错误或过期；让用户复制当前码；`pair_device`+`connectionInfo` 可临时覆盖。**不是**设备掉线 |
| `403` | `errorCode: "protected_asset"` 表示官方预置（`builtin_*`）或只读受保护资产禁止经 MCP 删除（请用户在手机端删除）；否则为 Host/Origin 校验失败，确认地址与 App 展示一致（USB 仅本机模式需 `adb forward tcp:8765 tcp:8765` 并连 `127.0.0.1:8765`） |
| `413` | 请求体超过设备 2MB 上限；精简载荷或拆分为组件 |
| `426` | 技能使用了高于当前手机 App 版本的特性（如 SkillV2 / 3.0.0+ 特性，`errorCode: "needs_upgrade"`）；请升级手机端快游大师 |
| `429` + `Retry-After` | 错码退避或设备重操作并发上限（`heavy_op_busy`）；等待指定秒数后再试，勿连打。**不是**设备掉线 |
| prompts / plans / V2 探针 `404`（health 通但业务路由无） | 当前 App 未暴露该路由；请升级 App（3.0.0+ 支持 SkillV2 与视觉探针），停止该分支，勿用仓库 schema / craft.md 顶替。**不是**断开 |
| plans `409` | 配额满；应先 `plans_list`；删除或覆盖已有 id 后再 deploy |
| `pair_device` / `get_kuaiyou_prompts` 不在 tools/list | CLI 过旧或缓存；`npx -y autoace-cli@<latest>` / 清缓存后重载 |
| validate 失败 | 按返回错误改 JSON；以设备 schema 为准，勿猜字段 |
| 推送成功但手机无技能 | 提醒用户点确认对话框；成功仅表示进入确认流；双推时第二份可能排队 |

## Fallback sync (no MCP process)

仅当本机**没有**可用 MCP 进程时用 curl。若 CLI 已回报断开，先按上表重新配对，**不要**用旧 `KUAIYOU_DEVICE_IP` 再 curl。必须带 `Authorization: Bearer <PAIRING_CODE>`，且 `<DEVICE_IP>:<PORT>` 必须是 App **当前**地址。

配对后仍按 [SKILL.md](SKILL.md) 向用户输出配对摘要（地址、设备画像、当前能做的事）。

```bash
curl -X POST "http://<DEVICE_IP>:<PORT>/api/mcp/pair" \
  -H "Authorization: Bearer <PAIRING_CODE>" \
  -H "Content-Type: application/json" \
  -d '{}'
```

```bash
curl "http://<DEVICE_IP>:<PORT>/api/mcp/schema?version=2" \
  -H "Authorization: Bearer <PAIRING_CODE>"
```

```bash
curl "http://<DEVICE_IP>:<PORT>/api/mcp/prompts" \
  -H "Authorization: Bearer <PAIRING_CODE>"
```

按返回契约校验本地 JSON 后再导入：

```bash
curl -X POST "http://<DEVICE_IP>:<PORT>/api/mcp/import" \
  -H "Authorization: Bearer <PAIRING_CODE>" \
  -H "Content-Type: application/json" \
  --data-binary @/tmp/generated_skill.json
```

成功形如 `{"status":"ok","skillId":"…","pendingConfirm":true}`。

计划（路由存在时）：

```bash
curl "http://<DEVICE_IP>:<PORT>/api/mcp/plans/schema" \
  -H "Authorization: Bearer <PAIRING_CODE>"

curl "http://<DEVICE_IP>:<PORT>/api/mcp/plans" \
  -H "Authorization: Bearer <PAIRING_CODE>"

curl -X POST "http://<DEVICE_IP>:<PORT>/api/mcp/plans" \
  -H "Authorization: Bearer <PAIRING_CODE>" \
  -H "Content-Type: application/json" \
  --data-binary @/tmp/learning_plan.json
```

## Security

- 配对码：仅用户/本地 MCP env；禁止写入仓库、文档、PR、日志、commit。
- 截图与 UI 树可能含账号/聊天等隐私：只在可信环境处理。
- 当前局域网 HTTP 通道无传输层加密；仅在可信隔离网络使用。

## Sync this Skill

权威目录：`agent-skills/autoace/`（默认分支 `develop`）。

```bash
npx -y skills add kuaiyou-app/kuaiyou-open-source --skill autoace -g -y
```

`skills add -g` 可能尝试同步多个客户端（Cursor / Claude / PromptScript 等）。**以你正在使用的目标客户端为准**；其它客户端（如 PromptScript）失败可忽略，不影响主路径。

仓库内：`node scripts/sync-autoace-skill.mjs`（可选 `--cursor-user`）。Pages：`https://kuaiyou-app.github.io/agent-skills/autoace/`（须整包，勿只拉单个文件）。
