const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const { Client } = require("@modelcontextprotocol/sdk/client/index.js");
const { StdioClientTransport } = require("@modelcontextprotocol/sdk/client/stdio.js");
const path = require("node:path");
const fsSync = require("node:fs");
const os = require("node:os");
const http = require("node:http");

const SERVER_ENTRY = path.join(__dirname, "..", "build", "index.js");

function v2ContractSchema() {
  return {
    $schema: "http://json-schema.org/draft-07/schema#",
    type: "object",
    required: ["schema_version", "id", "name", "body"],
    properties: {
      schema_version: { const: 2 },
      id: { type: "string", minLength: 1 },
      name: { type: "string", minLength: 1 },
      description: { type: "string" },
      body: { $ref: "#/definitions/Node" },
    },
    definitions: {
      Node: {
        oneOf: [
          {
            type: "object",
            required: ["kind", "id"],
            properties: {
              kind: { const: "sequence" },
              id: { type: "string" },
              items: { type: "array", items: { $ref: "#/definitions/Node" } },
            },
          },
          {
            type: "object",
            required: ["kind", "id", "action"],
            properties: {
              kind: { const: "action" },
              id: { type: "string" },
              action: {
                type: "object",
                required: ["type"],
                properties: {
                  type: { enum: ["notify", "delay"] },
                  message: { type: "string" },
                  durationMs: { type: "integer" },
                },
              },
            },
          },
        ],
      },
    },
  };
}

function validV2Skill(id = "v2-demo") {
  return {
    schema_version: 2,
    id,
    name: "V2 Demo Skill",
    description: "Test V2 skill",
    body: {
      kind: "sequence",
      id: "root_seq",
      items: [
        {
          kind: "action",
          id: "n1",
          action: { type: "notify", message: "ok" },
        },
      ],
    },
  };
}

function readJsonBody(req) {
  return new Promise((resolve) => {
    const chunks = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", () => {
      const raw = Buffer.concat(chunks).toString("utf8");
      try {
        resolve(raw ? JSON.parse(raw) : {});
      } catch {
        resolve({ _raw: raw });
      }
    });
  });
}

let client;
let transport;
let mockServer;
let port;
const recorded = [];
let nextImportMode = "pending";
let nextValidateStatus = 200;

before(async () => {
  mockServer = http.createServer(async (req, res) => {
    const url = new URL(req.url, "http://127.0.0.1");
    const pathname = url.pathname;

    if (pathname === "/api/mcp/health") {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(
        JSON.stringify({
          status: "ok",
          protocolVersion: "2.0",
          bindMode: "all",
          lanReachable: true,
          capabilities: [
            "skills",
            "plans",
            "schema_v2",
            "ui_tree",
            "screenshot",
            "ocr_screen",
            "color_probe",
            "probe_selector",
            "debug_run",
            "pending",
            "components",
          ],
        })
      );
      return;
    }

    if (pathname === "/api/mcp/prompts" && req.method === "GET") {
      const scope = url.searchParams.get("scope");
      recorded.push({ route: pathname, scope, method: "GET" });
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ status: "ok", scope: scope || "all", skill: { template: "ok" } }));
      return;
    }

    if (pathname === "/api/mcp/skills" && req.method === "GET") {
      const includeComponents = url.searchParams.get("includeComponents");
      recorded.push({ route: pathname, includeComponents, method: "GET" });
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(
        JSON.stringify({
          status: "ok",
          skills: [
            { id: "v2-demo", name: "V2 Demo", role: "skill", canRead: true },
            ...(includeComponents === "true" ? [{ id: "comp-1", name: "Comp 1", role: "component", canRead: true }] : []),
          ],
          quota: { skillsUsed: 1, skillsLimit: 5, componentsUsed: 1, componentsLimit: 5 },
        })
      );
      return;
    }

    if (pathname === "/api/mcp/skills/delete" && req.method === "POST") {
      const body = await readJsonBody(req);
      recorded.push({ route: pathname, method: "POST", body });
      if (body.skillId === "builtin_5") {
        res.writeHead(403, { "Content-Type": "application/json" });
        res.end(
          JSON.stringify({
            status: "error",
            errorCode: "protected_asset",
            errorMessage: "官方预置或受保护技能仅支持在手机端删除",
          })
        );
        return;
      }
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(
        JSON.stringify({
          status: "ok",
          skillId: body.skillId,
          deleted: true,
          recoverable: true,
          recycleId: "rb_mock_01",
          expiresAt: 1900000000000,
        })
      );
      return;
    }

    if (pathname === "/api/mcp/pending" && req.method === "GET") {
      recorded.push({ route: pathname, method: "GET" });
      res.writeHead(200, { "Content-Type": "application/json" });
      if (nextImportMode === "pending-reject-next") {
        res.end(
          JSON.stringify({
            status: "ok",
            queueLength: 0,
            pending: null,
            recent: [{ ticket: "ticket-reject-1", assetId: "reject-me", status: "REJECTED" }],
          })
        );
        return;
      }
      res.end(
        JSON.stringify({
          status: "ok",
          queueLength: 1,
          pending: { ticket: "ticket-live-1", kind: "skill", assetId: "pending-skill", securityWarningReason: null },
          recent: [],
        })
      );
      return;
    }

    if (pathname === "/api/mcp/ui_tree" && req.method === "GET") {
      const compact = url.searchParams.get("compact");
      recorded.push({ route: pathname, compact, method: "GET" });
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(
        JSON.stringify({
          className: "FrameLayout",
          packageName: "com.demo.v3",
          screenWidth: 1080,
          screenHeight: 2400,
          orientation: "portrait",
          aspectRatio: 0.45,
          compact: compact === "true",
          children: [
            {
              className: "Button",
              text: "开始",
              isClickable: true,
              ...(compact === "true"
                ? { boundsPct: [0.2, 0.4, 0.8, 0.5] }
                : { bounds: { left: 216, top: 960, right: 864, bottom: 1200 }, boundsPct: [0.2, 0.4, 0.8, 0.5] }),
            },
          ],
        })
      );
      return;
    }

    if (pathname === "/api/mcp/screenshot" && req.method === "GET") {
      recorded.push({
        route: pathname,
        maxWidth: url.searchParams.get("maxWidth"),
        quality: url.searchParams.get("quality"),
        method: "GET",
      });
      res.writeHead(200, {
        "Content-Type": "image/png",
        "X-Screen-Width": "1080",
        "X-Screen-Height": "2400",
        "X-Capture-Width": url.searchParams.get("maxWidth") || "1080",
        "X-Orientation": "portrait",
        "X-Foreground-Package": "com.demo.v3",
      });
      res.end(
        Buffer.from(
          "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
          "base64"
        )
      );
      return;
    }

    if (pathname === "/api/mcp/pair" && req.method === "POST") {
      await readJsonBody(req);
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ status: "ok", paired: true, pairedAt: Date.now() }));
      return;
    }

    if (pathname === "/api/mcp/schema" && req.method === "GET") {
      const ver = url.searchParams.get("version") || "1";
      recorded.push({ route: `/api/mcp/schema?version=${ver}`, method: "GET" });
      res.writeHead(200, { "Content-Type": "application/json" });
      if (ver === "2") {
        res.end(JSON.stringify(v2ContractSchema()));
      } else {
        res.end(JSON.stringify({ $schema: "http://json-schema.org/draft-07/schema#", type: "object", properties: { v: { const: 1 } } }));
      }
      return;
    }

    if (pathname === "/api/mcp/validate" && req.method === "POST") {
      const body = await readJsonBody(req);
      recorded.push({ route: pathname, method: "POST", body });
      if (nextValidateStatus === 426) {
        nextValidateStatus = 200;
        res.writeHead(426, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ status: "error", valid: false, errorCode: "needs_upgrade", minAppVersion: "3.1.0", errorMessage: "需要更新 App" }));
        return;
      }
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(
        JSON.stringify({
          status: "ok",
          valid: true,
          skillId: body.id || "compact-id",
          skillName: body.name || "Compact",
          repairs: ["normalized default pacingPreset"],
        })
      );
      return;
    }

    if (pathname === "/api/mcp/hydrate" && req.method === "POST") {
      const body = await readJsonBody(req);
      recorded.push({ route: pathname, method: "POST", body });
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify(validV2Skill(body.id || "hydrated-skill")));
      return;
    }

    if (pathname === "/api/mcp/import" && req.method === "POST") {
      const body = await readJsonBody(req);
      recorded.push({ route: pathname, method: "POST", body });
      if (nextImportMode === "413") {
        nextImportMode = "pending";
        res.writeHead(413, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ status: "error", errorMessage: "Payload Too Large" }));
        return;
      }
      if (nextImportMode === "remap-hot") {
        nextImportMode = "pending";
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(
          JSON.stringify({
            status: "ok",
            skillId: "mcp_remapped_99",
            assignedSkillId: "mcp_remapped_99",
            requestedSkillId: body.id,
            idRemapped: true,
            notice: "与受保护资产重名，已自动重映射为新 ID mcp_remapped_99，请使用新 ID 运行",
            skillName: body.name || body.id,
            updated: false,
            pendingConfirm: false,
            applied: true,
          })
        );
        return;
      }
      if (nextImportMode === "pending-reject-next") {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(
          JSON.stringify({
            status: "ok",
            skillId: body.id,
            skillName: body.name || body.id,
            updated: false,
            pendingConfirm: true,
            applied: false,
            pendingTicket: "ticket-reject-1",
          })
        );
        return;
      }
      const hotReload = nextImportMode === "hot-reload";
      nextImportMode = "pending";
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(
        JSON.stringify({
          status: "ok",
          skillId: body.id,
          skillName: body.name || body.id,
          updated: hotReload,
          pendingConfirm: !hotReload,
          applied: hotReload,
        })
      );
      return;
    }

    if (pathname.startsWith("/api/mcp/skills/") && req.method === "GET") {
      const id = decodeURIComponent(pathname.slice("/api/mcp/skills/".length));
      const format = url.searchParams.get("format");
      recorded.push({ route: pathname, format, method: "GET" });
      if (id === "missing-skill") {
        res.writeHead(404, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ status: "error", errorMessage: `技能不存在：${id}` }));
        return;
      }
      if (id === "protected-market") {
        res.writeHead(403, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ status: "error", errorMessage: "受保护的市场技能不支持经 MCP 读取" }));
        return;
      }
      res.writeHead(200, { "Content-Type": "application/json" });
      if (format === "compact") {
        res.end(JSON.stringify({ format: "compact", id, name: "Compact View", steps: [{ tap: "签到" }] }));
      } else {
        res.end(JSON.stringify(validV2Skill(id)));
      }
      return;
    }

    if (pathname === "/api/mcp/ocr_screen") {
      const body = req.method === "POST" ? await readJsonBody(req) : undefined;
      recorded.push({ route: pathname, method: req.method, body });
      if (nextValidateStatus === 503) {
        nextValidateStatus = 200;
        res.writeHead(503, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ status: "error", errorCode: "model_missing", errorMessage: "离线文字识别模型未下载" }));
        return;
      }
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(
        JSON.stringify({
          status: "ok",
          captureWidth: 1080,
          captureHeight: 2400,
          lineCount: 1,
          lines: [{ text: "进入游戏", centerPct: [0.5, 0.8], suggestedRoi: [0.35, 0.75, 0.65, 0.85] }],
        })
      );
      return;
    }

    if (pathname === "/api/mcp/color_probe" && req.method === "POST") {
      const body = await readJsonBody(req);
      recorded.push({ route: pathname, method: "POST", body });
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(
        JSON.stringify({
          status: "ok",
          samples: [{ pointPct: [0.5, 0.5], hex: "#FF4500" }],
          match: { matched: true, ratio: 0.42 },
        })
      );
      return;
    }

    if (pathname === "/api/mcp/probe_selector" && req.method === "POST") {
      const body = await readJsonBody(req);
      recorded.push({ route: pathname, method: "POST", body });
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ status: "ok", matched: true, selectorType: "ByScreenText", costMs: 120 }));
      return;
    }

    if ((pathname === "/api/mcp/run" || pathname === "/api/mcp/debug_run") && req.method === "POST") {
      const body = await readJsonBody(req);
      recorded.push({ route: pathname, method: "POST", body });
      if (body.skillId === "fast-skill") {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(
          JSON.stringify({
            status: "ok",
            skillId: body.skillId,
            running: false,
            completedImmediately: true,
            executionStatus: "completed",
            state: "completed",
            success: true,
            executionId: "exec-fast-123",
          })
        );
        return;
      }
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(
        JSON.stringify({
          status: "ok",
          skillId: body.skillId,
          running: true,
          debug: pathname === "/api/mcp/debug_run",
          executionId: "exec-300",
        })
      );
      return;
    }

    if (pathname === "/api/mcp/status" && req.method === "GET") {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ running: false, success: true }));
      return;
    }

    if (pathname === "/api/mcp/logs" && req.method === "GET") {
      recorded.push({
        route: pathname,
        skillId: url.searchParams.get("skillId"),
        executionId: url.searchParams.get("executionId"),
        method: "GET",
      });
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(
        JSON.stringify({
          status: "ok",
          executionId: url.searchParams.get("executionId") || undefined,
          logs: ["step n1 ok"],
          lastDebugReport: { steps: 1 },
        })
      );
      return;
    }

    res.writeHead(404, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ status: "error", errorMessage: "Not found" }));
  });

  await new Promise((resolve) => mockServer.listen(0, "127.0.0.1", resolve));
  port = mockServer.address().port;

  const cfgDir = fsSync.mkdtempSync(path.join(os.tmpdir(), "autoace-v3-cfg-"));
  transport = new StdioClientTransport({
    command: "node",
    args: [SERVER_ENTRY],
    env: {
      ...process.env,
      KUAIYOU_CONFIG_DIR: cfgDir,
      KUAIYOU_DEVICE_URL: `http://127.0.0.1:${port}`,
      KUAIYOU_DEVICE_IP: "",
    },
  });
  client = new Client({ name: "v3-test-client", version: "1.0.0" }, { capabilities: {} });
  await client.connect(transport);
});

after(async () => {
  await client?.close();
  await new Promise((resolve) => mockServer?.close(resolve));
});

test("tools/list exposes all 3.0.0 SkillV2 and visual probe tools", async () => {
  const { tools } = await client.listTools();
  const names = tools.map((t) => t.name);
  for (const expected of [
    "hydrate_kuaiyou_skill",
    "get_pending_confirm",
    "get_skill",
    "ocr_screen",
    "color_probe",
    "probe_selector",
  ]) {
    assert.ok(names.includes(expected), `missing 3.0.0 tool: ${expected}`);
  }
});

test("get_kuaiyou_schema supports version=2 and rejects unsupported version", async () => {
  const v2Res = await client.callTool({ name: "get_kuaiyou_schema", arguments: { version: 2 } });
  assert.notEqual(v2Res.isError, true);
  assert.equal(JSON.parse(v2Res.content[0].text).properties.schema_version.const, 2);

  await assert.rejects(
    client.callTool({ name: "get_kuaiyou_schema", arguments: { version: 3 } }),
    /Unsupported schema version/
  );
});

test("validate_kuaiyou_skill validates canonical V2 with device repairs, compact V2, and surfaces HTTP 426", async () => {
  const v2Res = await client.callTool({
    name: "validate_kuaiyou_skill",
    arguments: { skillJson: JSON.stringify(validV2Skill("v2-ok")) },
  });
  assert.notEqual(v2Res.isError, true, v2Res.content[0].text);
  assert.match(v2Res.content[0].text, /Device validate response:/);
  assert.match(v2Res.content[0].text, /normalized default pacingPreset/);

  const compactRes = await client.callTool({
    name: "validate_kuaiyou_skill",
    arguments: {
      skillJson: JSON.stringify({ id: "compact-1", name: "Compact", steps: [{ tap: "签到" }] }),
    },
  });
  assert.notEqual(compactRes.isError, true, compactRes.content[0].text);
  assert.match(compactRes.content[0].text, /"valid":true/);

  nextValidateStatus = 426;
  const upgradeRes = await client.callTool({
    name: "validate_kuaiyou_skill",
    arguments: {
      skillJson: JSON.stringify({ id: "future-1", name: "Future", steps: [{ tap: "新特性" }] }),
    },
  });
  assert.equal(upgradeRes.isError, true);
  assert.match(upgradeRes.content[0].text, /HTTP 426/);
  assert.match(upgradeRes.content[0].text, /newer version of 快游大师/);
});

test("hydrate_kuaiyou_skill expands compact V2 DSL and blocks forbidden actions locally", async () => {
  const res = await client.callTool({
    name: "hydrate_kuaiyou_skill",
    arguments: {
      skillJson: JSON.stringify({ id: "my-compact", name: "Compact", steps: [{ tap: "确定" }] }),
    },
  });
  assert.notEqual(res.isError, true);
  const hydrated = JSON.parse(res.content[0].text);
  assert.equal(hydrated.schema_version, 2);
  assert.equal(hydrated.id, "my-compact");

  const forbidden = await client.callTool({
    name: "hydrate_kuaiyou_skill",
    arguments: {
      skillJson: JSON.stringify({ id: "bad", name: "Bad", steps: [{ type: "askAgent", question: "?" }] }),
    },
  });
  assert.equal(forbidden.isError, true);
  assert.match(forbidden.content[0].text, /askAgent/);
});

test("push_reactive_skill supports V2, compact DSL, hot-reload applied=true, args, debug=true, and HTTP 413 hint", async () => {
  recorded.length = 0;
  nextImportMode = "hot-reload";
  const res = await client.callTool({
    name: "push_reactive_skill",
    arguments: {
      skillId: "compact-hot",
      skillJson: JSON.stringify({ name: "Compact Hot", steps: [{ tap: "开始" }] }),
      run: true,
      debug: true,
      args: { targetTab: "发现" },
      timeoutMs: 5000,
    },
  });
  const text = res.content.map((c) => c.text || "").join("\n");
  assert.notEqual(res.isError, true, text);
  assert.match(text, /finished: succeeded/);
  assert.doesNotMatch(text, /不能跳过 App 确认框/);

  const importReq = recorded.find((r) => r.route === "/api/mcp/import");
  assert.equal(importReq.body.id, "compact-hot");
  const debugRunReq = recorded.find((r) => r.route === "/api/mcp/debug_run");
  assert.ok(debugRunReq, "expected /api/mcp/debug_run");
  assert.equal(debugRunReq.body.skillId, "compact-hot");
  assert.deepEqual(debugRunReq.body.args, { targetTab: "发现" });
  assert.match(debugRunReq.body.idempotencyKey, /^cli_/);
  const logsReq = recorded.find((r) => r.route === "/api/mcp/logs");
  assert.equal(logsReq.executionId, "exec-300");

  nextImportMode = "413";
  const tooLarge = await client.callTool({
    name: "push_reactive_skill",
    arguments: {
      skillId: "v2-big",
      skillJson: JSON.stringify(validV2Skill("v2-big")),
    },
  });
  assert.equal(tooLarge.isError, true);
  assert.match(tooLarge.content[0].text, /2MB/);
});

test("get_skill fetches canonical and compact views and rejects invalid inputs", async () => {
  const canonical = await client.callTool({ name: "get_skill", arguments: { skillId: "v2-demo" } });
  assert.notEqual(canonical.isError, true);
  assert.equal(JSON.parse(canonical.content[0].text).schema_version, 2);

  const compact = await client.callTool({
    name: "get_skill",
    arguments: { skillId: "v2-demo", format: "compact" },
  });
  assert.notEqual(compact.isError, true);
  assert.equal(JSON.parse(compact.content[0].text).format, "compact");

  await assert.rejects(
    client.callTool({ name: "get_skill", arguments: { skillId: "v2-demo", format: "xml" } }),
    /format must be/
  );
  await assert.rejects(
    client.callTool({ name: "get_skill", arguments: { skillId: "../etc" } }),
    /valid skillId is required/
  );

  // Structured JSON 404/403 from GET /api/mcp/skills/{id} must surface the device error body,
  // not falsely claim get_skill is unimplemented on the App build.
  const missing = await client.callTool({ name: "get_skill", arguments: { skillId: "missing-skill" } });
  assert.equal(missing.isError, true);
  assert.match(missing.content[0].text, /HTTP 404/);
  assert.match(missing.content[0].text, /技能不存在：missing-skill/);
  assert.doesNotMatch(missing.content[0].text, /not available yet on this App build/);

  const forbidden = await client.callTool({ name: "get_skill", arguments: { skillId: "protected-market" } });
  assert.equal(forbidden.isError, true);
  assert.match(forbidden.content[0].text, /HTTP 403/);
  assert.match(forbidden.content[0].text, /受保护的市场技能不支持经 MCP 读取/);
});

test("ocr_screen supports full screen GET, ROI POST, surfaces GET 503 error body, and validates ROI bounds", async () => {
  recorded.length = 0;
  const full = await client.callTool({ name: "ocr_screen", arguments: {} });
  assert.notEqual(full.isError, true);
  assert.equal(JSON.parse(full.content[0].text).lines[0].text, "进入游戏");
  assert.equal(recorded[0].method, "GET");

  nextValidateStatus = 503;
  const modelMissing = await client.callTool({ name: "ocr_screen", arguments: {} });
  assert.equal(modelMissing.isError, true);
  assert.match(modelMissing.content[0].text, /HTTP 503/);
  assert.match(modelMissing.content[0].text, /model_missing/);
  assert.match(modelMissing.content[0].text, /离线文字识别模型未下载/);

  const withRoi = await client.callTool({
    name: "ocr_screen",
    arguments: { roi: [0.1, 0.2, 0.9, 0.8] },
  });
  assert.notEqual(withRoi.isError, true);
  assert.equal(recorded[2].method, "POST");
  assert.deepEqual(recorded[2].body, { roi: [0.1, 0.2, 0.9, 0.8] });

  await assert.rejects(
    client.callTool({ name: "ocr_screen", arguments: { roi: [0.8, 0.2, 0.2, 0.8] } }),
    /left < right/
  );
  await assert.rejects(
    client.callTool({ name: "ocr_screen", arguments: { roi: [-0.1, 0, 0.5, 0.5] } }),
    /\[0, 1\]/
  );
});

test("color_probe validates inputs and accepts both numeric and STRICT/NORMAL/LOOSE tolerance", async () => {
  recorded.length = 0;
  const res = await client.callTool({
    name: "color_probe",
    arguments: {
      points: [[0.5, 0.5]],
      color: "#FF4500",
      roi: [0.2, 0.2, 0.8, 0.8],
      tolerance: 24,
      minRatio: 0.1,
    },
  });
  assert.notEqual(res.isError, true);
  assert.equal(JSON.parse(res.content[0].text).match.matched, true);
  assert.deepEqual(recorded[0].body, {
    points: [[0.5, 0.5]],
    color: "#FF4500",
    roi: [0.2, 0.2, 0.8, 0.8],
    tolerance: 24,
    minRatio: 0.1,
  });

  const enumRes = await client.callTool({
    name: "color_probe",
    arguments: {
      color: "#FF4500",
      roi: [0.2, 0.2, 0.8, 0.8],
      tolerance: "strict",
    },
  });
  assert.notEqual(enumRes.isError, true);
  assert.equal(recorded[1].body.tolerance, "STRICT");

  await assert.rejects(
    client.callTool({ name: "color_probe", arguments: { color: "#FF4500", tolerance: "ULTRA" } }),
    /STRICT.*NORMAL.*LOOSE/
  );
  await assert.rejects(
    client.callTool({ name: "color_probe", arguments: {} }),
    /at least one of points or color/
  );
});

test("probe_selector accepts both selector object and compact text string shorthand", async () => {
  recorded.length = 0;
  const res = await client.callTool({
    name: "probe_selector",
    arguments: {
      selector: { ocr: "进入游戏", roi: [0.2, 0.6, 0.8, 0.9] },
      package: "com.example.game",
    },
  });
  assert.notEqual(res.isError, true);
  assert.equal(JSON.parse(res.content[0].text).matched, true);
  assert.deepEqual(recorded[0].body, {
    selector: { ocr: "进入游戏", roi: [0.2, 0.6, 0.8, 0.9] },
    package: "com.example.game",
  });

  const strRes = await client.callTool({
    name: "probe_selector",
    arguments: { selector: "签到" },
  });
  assert.notEqual(strRes.isError, true);
  assert.deepEqual(recorded[1].body, { selector: "签到" });
});

test("run_skill passes args and debug=true to /api/mcp/debug_run and rejects non-object args", async () => {
  recorded.length = 0;
  const res = await client.callTool({
    name: "run_skill",
    arguments: {
      skillId: "v2-demo",
      args: { count: 3 },
      debug: true,
    },
  });
  assert.notEqual(res.isError, true);
  assert.equal(recorded[0].route, "/api/mcp/debug_run");
  assert.deepEqual(recorded[0].body, { skillId: "v2-demo", args: { count: 3 } });

  await assert.rejects(
    client.callTool({
      name: "run_skill",
      arguments: { skillId: "v2-demo", args: ["not", "an", "object"] },
    }),
    /args must be a JSON object/
  );
});

test("v1.2.0 tools: prompts scope, observe_screen compact+resize, get_ui_tree compact, capture_screenshot headers, list_skills components, delete_skill force/recycle/403", async () => {
  // 1) get_kuaiyou_prompts scope validation
  recorded.length = 0;
  const pCompact = await client.callTool({ name: "get_kuaiyou_prompts", arguments: { scope: "compact" } });
  assert.notEqual(pCompact.isError, true);
  assert.equal(recorded.find((r) => r.route === "/api/mcp/prompts").scope, "compact");
  await assert.rejects(
    client.callTool({ name: "get_kuaiyou_prompts", arguments: { scope: "bogus" } }),
    /Unsupported prompt scope/
  );

  // 2) observe_screen defaults to compact=true & maxWidth=540&quality=65, and allows compact=false fallback
  recorded.length = 0;
  const obsDefault = await client.callTool({ name: "observe_screen", arguments: {} });
  assert.notEqual(obsDefault.isError, true);
  const treeReq1 = recorded.find((r) => r.route === "/api/mcp/ui_tree");
  const shotReq1 = recorded.find((r) => r.route === "/api/mcp/screenshot");
  assert.equal(treeReq1.compact, "true");
  assert.equal(shotReq1.maxWidth, "540");
  assert.equal(shotReq1.quality, "65");
  const obsText = obsDefault.content.find((c) => c.type === "text").text;
  assert.match(obsText, /portrait/);
  assert.match(obsText, /开始/);

  recorded.length = 0;
  const obsFull = await client.callTool({
    name: "observe_screen",
    arguments: { compact: false, maxWidth: 720, quality: 80 },
  });
  assert.notEqual(obsFull.isError, true);
  assert.equal(recorded.find((r) => r.route === "/api/mcp/ui_tree").compact, null);
  assert.equal(recorded.find((r) => r.route === "/api/mcp/screenshot").maxWidth, "720");
  assert.equal(recorded.find((r) => r.route === "/api/mcp/screenshot").quality, "80");

  // 3) get_ui_tree optional compact
  recorded.length = 0;
  const rawTree = await client.callTool({ name: "get_ui_tree", arguments: { compact: true } });
  assert.notEqual(rawTree.isError, true);
  assert.equal(recorded.find((r) => r.route === "/api/mcp/ui_tree").compact, "true");

  // 4) capture_screenshot passes bounds-checked maxWidth/quality & attaches header metadata
  recorded.length = 0;
  const shot = await client.callTool({ name: "capture_screenshot", arguments: { maxWidth: 640, quality: 75 } });
  assert.notEqual(shot.isError, true);
  assert.equal(recorded.find((r) => r.route === "/api/mcp/screenshot").maxWidth, "640");
  assert.match(shot.content.find((c) => c.type === "text").text, /screen=1080x2400.*orientation=portrait.*package=com\.demo\.v3/);
  await assert.rejects(
    client.callTool({ name: "capture_screenshot", arguments: { maxWidth: 100 } }),
    /maxWidth must be an integer between 240 and 2160/
  );
  await assert.rejects(
    client.callTool({ name: "capture_screenshot", arguments: { maxWidth: [540] } }),
    /maxWidth must be an integer between 240 and 2160/
  );
  await assert.rejects(
    client.callTool({ name: "capture_screenshot", arguments: { quality: [65] } }),
    /quality must be an integer between 30 and 95/
  );

  // 5) list_skills includeComponents
  recorded.length = 0;
  const listWithComp = await client.callTool({ name: "list_skills", arguments: { includeComponents: true } });
  assert.notEqual(listWithComp.isError, true);
  assert.equal(recorded.find((r) => r.route === "/api/mcp/skills").includeComponents, "true");
  assert.equal(JSON.parse(listWithComp.content[0].text).skills.length, 2);

  // 6) delete_skill force + 7-day recycle hint + 403 protected_asset
  recorded.length = 0;
  const delOk = await client.callTool({ name: "delete_skill", arguments: { skillId: "comp-1", force: true } });
  assert.notEqual(delOk.isError, true);
  assert.deepEqual(recorded.find((r) => r.route === "/api/mcp/skills/delete").body, { skillId: "comp-1", force: true });
  assert.match(delOk.content[0].text, /rb_mock_01/);
  assert.match(delOk.content[0].text, /7 天回收站/);

  const delProtected = await client.callTool({ name: "delete_skill", arguments: { skillId: "builtin_5", force: true } });
  assert.equal(delProtected.isError, true);
  assert.match(delProtected.content[0].text, /HTTP 403/);
  assert.match(delProtected.content[0].text, /protected_asset/);
});

test("v1.2.0 reliability: get_pending_confirm, push ID remap runs effectiveSkillId, REJECTED exits immediately, fast-skill & executionId logs", async () => {
  // 1) get_pending_confirm returns queue JSON
  const pendingRes = await client.callTool({ name: "get_pending_confirm", arguments: {} });
  assert.notEqual(pendingRes.isError, true);
  assert.equal(JSON.parse(pendingRes.content[0].text).pending.ticket, "ticket-live-1");

  // 2) push_reactive_skill(run=true) with idRemapped runs effectiveSkillId (NOT old requested ID)
  recorded.length = 0;
  nextImportMode = "remap-hot";
  const remapRes = await client.callTool({
    name: "push_reactive_skill",
    arguments: {
      skillId: "builtin_5",
      skillJson: JSON.stringify(validV2Skill("builtin_5")),
      run: true,
      timeoutMs: 5000,
    },
  });
  assert.notEqual(remapRes.isError, true, remapRes.content[0].text);
  assert.match(remapRes.content[0].text, /ID 已自动重映射/);
  assert.match(remapRes.content[0].text, /mcp_remapped_99/);
  const runAfterRemap = recorded.find((r) => r.route === "/api/mcp/run");
  assert.equal(runAfterRemap.body.skillId, "mcp_remapped_99");

  // 3) push_reactive_skill(run=true) exits immediately on REJECTED via /api/mcp/pending
  recorded.length = 0;
  nextImportMode = "pending-reject-next";
  const rejectedRes = await client.callTool({
    name: "push_reactive_skill",
    arguments: {
      skillId: "reject-me",
      skillJson: JSON.stringify(validV2Skill("reject-me")),
      run: true,
      timeoutMs: 5000,
    },
  });
  nextImportMode = "pending";
  assert.equal(rejectedRes.isError, true);
  assert.match(rejectedRes.content[0].text, /REJECTED/);
  assert.equal(recorded.some((r) => r.route === "/api/mcp/run"), false);

  // 4) run_skill(wait=true) fast skill finishes immediately & fresh idempotencyKey per call
  recorded.length = 0;
  const fast1 = await client.callTool({
    name: "run_skill",
    arguments: { skillId: "fast-skill", wait: true, timeoutMs: 5000 },
  });
  const fast2 = await client.callTool({
    name: "run_skill",
    arguments: { skillId: "fast-skill", wait: true, timeoutMs: 5000 },
  });
  assert.notEqual(fast1.isError, true);
  assert.notEqual(fast2.isError, true);
  assert.match(fast1.content[0].text, /finished: succeeded/);
  const runCalls = recorded.filter((r) => r.route === "/api/mcp/run");
  assert.equal(runCalls.length, 2);
  assert.match(runCalls[0].body.idempotencyKey, /^cli_/);
  assert.match(runCalls[1].body.idempotencyKey, /^cli_/);
  assert.notEqual(runCalls[0].body.idempotencyKey, runCalls[1].body.idempotencyKey, "must NOT reuse idempotencyKey across separate tool calls");
  const logCall = recorded.find((r) => r.route === "/api/mcp/logs");
  assert.equal(logCall.executionId, "exec-fast-123");

  // 5) get_execution_log forwards executionId while still requiring skillId (CLI-REV-06)
  recorded.length = 0;
  const explicitLog = await client.callTool({
    name: "get_execution_log",
    arguments: { skillId: "fast-skill", executionId: "exec-fast-123", limit: 20 },
  });
  assert.notEqual(explicitLog.isError, true);
  assert.equal(recorded.find((r) => r.route === "/api/mcp/logs").executionId, "exec-fast-123");
  await assert.rejects(
    client.callTool({ name: "get_execution_log", arguments: { executionId: "exec-only" } }),
    /valid skillId is required/
  );
});

test("Matrix #2: v1.2.0 CLI degrades cleanly against legacy v3.0.0 App (plain-text 404 /pending & ignored params)", async () => {
  const legacyServer = http.createServer(async (req, res) => {
    const url = new URL(req.url, "http://127.0.0.1");
    if (url.pathname === "/api/mcp/health") {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ status: "ok", protocolVersion: "2.0", capabilities: ["skills", "schema_v2"] }));
      return;
    }
    if (url.pathname === "/api/mcp/pair" && req.method === "POST") {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ status: "ok", paired: true }));
      return;
    }
    if (url.pathname === "/api/mcp/pending") {
      // Real v3.0.0 NanoHTTPD returns plain-text "Not Found"
      res.writeHead(404, { "Content-Type": "text/plain" });
      res.end("Not Found");
      return;
    }
    if (url.pathname === "/api/mcp/ui_tree") {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(
        JSON.stringify({
          packageName: "com.legacy.app",
          bounds: { left: 0, top: 0, right: 1080, bottom: 2400 },
          children: [
            { text: "旧版按钮", isClickable: true, bounds: { left: 100, top: 200, right: 300, bottom: 260 } },
          ],
        })
      );
      return;
    }
    if (url.pathname === "/api/mcp/screenshot") {
      res.writeHead(200, { "Content-Type": "image/png" });
      res.end(
        Buffer.from(
          "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
          "base64"
        )
      );
      return;
    }
    if (url.pathname === "/api/mcp/logs") {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ skillId: url.searchParams.get("skillId"), lines: ["legacy log"] }));
      return;
    }
    res.writeHead(404, { "Content-Type": "text/plain" });
    res.end("Not Found");
  });
  await new Promise((resolve) => legacyServer.listen(0, "127.0.0.1", resolve));
  const legacyPort = legacyServer.address().port;
  const legacyCfg = fsSync.mkdtempSync(path.join(os.tmpdir(), "autoace-legacy-cfg-"));
  const legacyTransport = new StdioClientTransport({
    command: "node",
    args: [SERVER_ENTRY],
    env: {
      ...process.env,
      KUAIYOU_CONFIG_DIR: legacyCfg,
      KUAIYOU_DEVICE_URL: `http://127.0.0.1:${legacyPort}`,
      KUAIYOU_DEVICE_IP: "",
    },
  });
  const legacyClient = new Client({ name: "legacy-probe", version: "1.0.0" }, { capabilities: {} });
  await legacyClient.connect(legacyTransport);
  try {
    // Plain-text 404 on /api/mcp/pending must not crash JSON.parse and must return upgrade hint
    const pendingRes = await legacyClient.callTool({ name: "get_pending_confirm", arguments: {} });
    assert.equal(pendingRes.isError, true);
    assert.match(pendingRes.content[0].text, /不支持 \/api\/mcp\/pending|请升级快游大师/);

    // observe_screen ignores compact/maxWidth on legacy App and still parses isClickable nodes
    const obsRes = await legacyClient.callTool({ name: "observe_screen", arguments: {} });
    assert.notEqual(obsRes.isError, true);
    assert.match(obsRes.content.find((c) => c.type === "text").text, /旧版按钮/);

    // get_execution_log with executionId against legacy App still works cleanly
    const logRes = await legacyClient.callTool({
      name: "get_execution_log",
      arguments: { skillId: "s1", executionId: "ignored-by-legacy" },
    });
    assert.notEqual(logRes.isError, true);
    assert.match(logRes.content[0].text, /legacy log/);
  } finally {
    await legacyClient.close();
    await new Promise((resolve) => legacyServer.close(resolve));
  }
});

test("pair_device preserves /health capability cache and push_reactive_skill without ticket+baseline avoids stale REJECTED", async () => {
  let healthCalls = 0;
  let pendingCalls = 0;
  let runCalls = 0;
  const edgeServer = http.createServer(async (req, res) => {
    const url = new URL(req.url, "http://127.0.0.1");
    if (url.pathname === "/api/mcp/health") {
      healthCalls += 1;
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(
        JSON.stringify({
          status: "ok",
          protocolVersion: "2.0",
          bindMode: "loopback",
          lanReachable: false,
          capabilities: ["skills", "schema_v2", "pending"],
        })
      );
      return;
    }
    if (url.pathname === "/api/mcp/pair" && req.method === "POST") {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ status: "ok", paired: true, pairedAt: 123456 }));
      return;
    }
    if (url.pathname === "/api/mcp/schema") {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ type: "object", properties: { id: { type: "string" } } }));
      return;
    }
    if (url.pathname === "/api/mcp/pending") {
      pendingCalls += 1;
      if (pendingCalls === 1) {
        // Pre-push baseline snapshot fails transiently
        res.writeHead(500, { "Content-Type": "text/plain" });
        res.end("temporary error");
        return;
      }
      // Subsequent /pending would contain a stale REJECTED entry for same skillId
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(
        JSON.stringify({
          status: "ok",
          queueLength: 0,
          pending: null,
          recent: [{ assetId: "edge-skill", status: "REJECTED", updatedAt: 100 }],
        })
      );
      return;
    }
    if (url.pathname === "/api/mcp/import" && req.method === "POST") {
      // Simulate intermediate build that returns pendingConfirm=true WITHOUT pendingTicket
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ status: "ok", skillId: "edge-skill", pendingConfirm: true }));
      return;
    }
    if (url.pathname === "/api/mcp/run" && req.method === "POST") {
      runCalls += 1;
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(
        JSON.stringify({
          status: "ok",
          skillId: "edge-skill",
          running: false,
          completedImmediately: true,
          executionStatus: "completed",
          state: "completed",
          success: true,
          executionId: "exec-edge-1",
        })
      );
      return;
    }
    if (url.pathname === "/api/mcp/logs") {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ skillId: "edge-skill", executionId: "exec-edge-1", executionStatus: "completed", lines: ["ok"] }));
      return;
    }
    res.writeHead(404, { "Content-Type": "text/plain" });
    res.end("Not Found");
  });
  await new Promise((resolve) => edgeServer.listen(0, "127.0.0.1", resolve));
  const edgePort = edgeServer.address().port;
  const edgeCfg = fsSync.mkdtempSync(path.join(os.tmpdir(), "autoace-edge-cfg-"));
  const edgeTransport = new StdioClientTransport({
    command: "node",
    args: [SERVER_ENTRY],
    env: {
      ...process.env,
      KUAIYOU_CONFIG_DIR: edgeCfg,
      KUAIYOU_DEVICE_URL: `http://127.0.0.1:${edgePort}`,
      KUAIYOU_DEVICE_IP: "",
    },
  });
  const edgeClient = new Client({ name: "edge-probe", version: "1.0.0" }, { capabilities: {} });
  await edgeClient.connect(edgeTransport);
  try {
    const pairRes = await edgeClient.callTool({ name: "pair_device", arguments: {} });
    assert.notEqual(pairRes.isError, true);
    assert.equal(healthCalls, 1, "pair_device should probe /health once");

    // Immediately calling push_reactive_skill(run=true) within 3s TTL reuses the cached /health capability snapshot
    // (healthCalls stays 1!) and, because pre-push /pending failed AND no pendingTicket was returned,
    // falls back safely to retryable /run instead of falsely aborting on stale REJECTED!
    const pushRes = await edgeClient.callTool({
      name: "push_reactive_skill",
      arguments: {
        skillId: "edge-skill",
        skillJson: JSON.stringify({ format: "compact", id: "edge-skill", name: "Edge", steps: [{ wait: 10 }] }),
        run: true,
        timeoutMs: 5000,
      },
    });
    assert.notEqual(pushRes.isError, true, pushRes.content[0].text);
    assert.equal(healthCalls, 1, "pair_device must preserve fresh /health cache for subsequent calls within TTL");
    assert.equal(pendingCalls, 1, "must NOT poll /pending blindly when both ticket and baseline are missing");
    assert.equal(runCalls, 1, "must fall back cleanly to retryable /run");
    assert.match(pushRes.content[0].text, /finished: succeeded/);
  } finally {
    await edgeClient.close();
    await new Promise((resolve) => edgeServer.close(resolve));
  }
});
