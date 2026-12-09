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
          capabilities: ["skills", "plans", "schema_v2", "ocr_screen", "color_probe", "probe_selector", "debug_run"],
        })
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
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ status: "ok", logs: ["step n1 ok"], lastDebugReport: { steps: 1 } }));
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
  assert.deepEqual(debugRunReq.body, { skillId: "compact-hot", args: { targetTab: "发现" } });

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
