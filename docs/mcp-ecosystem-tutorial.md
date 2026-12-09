# 快游大师 MCP / Agent Skill 使用教程

用自然语言编写**技能**，校验后下发到手机「快游大师」执行。

**Agent 安装入口**：https://kuaiyou-app.github.io/autoace-cli-installation-guide.md  

安装步骤以该指南为准；本文仅补充名称与使用要点。

## 名称

| 名称 | 是什么 |
| --- | --- |
| **autoace-cli** | 电脑端 MCP CLI |
| **autoace** | Agent Skill（工作流说明） |
| **技能** | 手机端自动化 JSON |

## 安装摘要

```bash
npm install -g autoace-cli@latest
npx -y skills add kuaiyou-app/kuaiyou-open-source --skill autoace -g -y
```

MCP 名称建议 `autoace`。在手机端快游大师（**3.0.0+** 推荐）点击 **技能库顶栏「MCP」胶囊**（或 **我的 → 应用设置 → 开发者与高阶协同 → 电脑 AI 协同 (MCP)**）开启服务并点击「复制给 Agent」。env 可填 `KUAIYOU_DEVICE_IP`（含端口）与 `KUAIYOU_MCP_PAIRING_CODE`，也可留空后把复制文案交给 `pair_device`（成功后写入本机配置）。配对码不进仓库。无 USB 自动发现（如需 USB 可自行 `adb forward` 转发本机端口）。

端口/配对码每次开启 MCP 会变。会话缺工具但 CLI `tools/list` 已有 → 新开对话。

## 写技能

`pair_device` → `get_kuaiyou_prompts` + `get_kuaiyou_schema(version: 2)`（3.0.0+ SkillV2 嵌套积木；旧版 App 用默认 V1）→ `observe_screen`（自绘界面/Canvas 改用 `ocr_screen` / `color_probe` + `probe_selector`；无此工具则截屏 + UI 树）→ 起草（支持标准 V2 或紧凑 V2 DSL，`hydrate_kuaiyou_skill` 可展开查看）→ `validate_kuaiyou_skill` → `push_reactive_skill`（首次须手机确认，3.0.0+ 同会话已信任热更新可即时生效；可带 `run: true`、`args` 与 `debug: true` 等到结束）→ 不准则看返回的 log（`lastDebugReport`）/ 截屏后再 `observe_screen` 或 `probe_selector`。读取已有技能修改时可用 `get_skill(format: "compact")` 节省上下文 token。

契约只认设备；`examples/` 与 `skills/` 是用法参考和社区目录，不是契约。引擎回归夹具在 `autoace-cli/fixtures/device/`。领域教练仅在用户明确要求学习计划时使用 `plans_*`（需 App 支持）。
