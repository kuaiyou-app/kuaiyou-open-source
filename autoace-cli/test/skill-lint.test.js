const { test } = require("node:test");
const assert = require("node:assert/strict");
const { detectSkillPayloadFormat, validateSkillPayload } = require("../build/skill-lint.js");
const { createContractValidator } = require("../build/contract-schema-validator.js");
const { schemaForAction } = require("../fixtures/runtime-contract.js");

function baseSkill() {
  return {
    id: "s1",
    name: "n",
    description: "d",
    termination: { type: "allGoalsDone" },
    goals: [
      {
        id: "g1",
        name: "Goal",
        trigger: { type: "immediate" },
        action: { type: "delay", durationMs: 100 },
        constraints: { maxExecutions: 1, cooldownMs: 0, continueOnFailure: false, enabled: true },
      },
    ],
  };
}

test("rejects forbidden local-only action aliases", () => {
  for (const action of [
    { type: "readText", target: { type: "text", text: "x" }, variableName: "v" },
    { type: "setClipboard", text: "x" },
    { type: "askAgent", question: "?" },
  ]) {
    const skill = baseSkill();
    skill.goals[0].action = action;
    const result = validateSkillPayload(skill);
    assert.equal(result.ok, false, action.type);
    assert.ok(result.errors.some((error) => error.includes(action.type)), result.errors.join(";"));
  }
});

test("rejects dangling afterGoal and detects cycles", () => {
  const skill = baseSkill();
  skill.goals.push({
    id: "g2",
    name: "g2",
    trigger: { type: "afterGoal", goalId: "missing" },
    action: { type: "delay", durationMs: 1 },
  });
  let result = validateSkillPayload(skill);
  assert.equal(result.ok, false);
  assert.ok(result.errors.some((error) => error.includes("missing")));

  const cyclic = baseSkill();
  cyclic.goals = [
    {
      id: "a",
      name: "a",
      trigger: { type: "afterGoal", goalId: "b" },
      action: { type: "delay", durationMs: 1 },
    },
    {
      id: "b",
      name: "b",
      trigger: { type: "afterGoal", goalId: "a" },
      action: { type: "delay", durationMs: 1 },
    },
  ];
  result = validateSkillPayload(cyclic);
  assert.equal(result.ok, false);
  assert.ok(result.errors.some((error) => error.includes("cycle")));
});

test("applies a contract validator supplied by the running client", () => {
  const validator = createContractValidator(schemaForAction("notify"));
  const skill = baseSkill();
  skill.goals[0].action = { type: "futureAction" };

  const result = validateSkillPayload(skill, validator);
  assert.equal(result.ok, false);
  assert.match(result.errors.join("\n"), /unknown or invalid action type "futureAction"/);
});

test("warns on infinite REPEAT without timeout termination", () => {
  const skill = baseSkill();
  skill.goals[0].constraints = {
    maxExecutions: 0,
    executionMode: "REPEAT",
    cooldownMs: 1000,
    continueOnFailure: true,
    enabled: true,
  };
  delete skill.termination;
  const result = validateSkillPayload(skill);
  assert.equal(result.ok, true);
  assert.ok(result.warnings.some((warning) => /forever|unlimited/i.test(warning)));
});

test("business lint does not reject forEach payloads before device validation", () => {
  const variants = [
    {
      type: "fixedTargets",
      targets: [
        {
          displayName: "row 1",
          selector: { type: "text", text: "row 1", matchMode: "CONTAINS" },
        },
      ],
    },
    {
      type: "matchRule",
      item: { type: "text", text: "openai", matchMode: "CONTAINS" },
      excludeTexts: ["广告"],
      findTimeoutMs: 15000,
    },
  ];

  for (const source of variants) {
    const skill = baseSkill();
    skill.goals[0].action = {
      type: "forEach",
      source,
      actions: [{ type: "notify", message: "{{item}}", speakVoice: false }],
    };
    const result = validateSkillPayload(skill);
    assert.equal(result.ok, true, JSON.stringify(result.errors));
  }
});

test("business lint does not classify storeValue sources as policy errors", () => {
  const cases = [
    { type: "screen", target: { type: "text", text: "row 1" } },
    { type: "template", text: "{{item}}" },
  ];

  for (const source of cases) {
    const skill = baseSkill();
    skill.goals[0].action = {
      type: "storeValue",
      source,
      variableName: "value",
    };
    const result = validateSkillPayload(skill);
    assert.equal(result.ok, true, JSON.stringify(result.errors));
  }
});

function baseV2Skill() {
  return {
    schema_version: 2,
    id: "v2_demo",
    name: "V2 Demo",
    limits: { maxDurationMs: 60000 },
    body: {
      kind: "sequence",
      id: "root_seq",
      items: [
        {
          kind: "action",
          id: "step_1",
          action: { type: "notify", message: "hello", speakVoice: false },
        },
      ],
    },
  };
}

test("detectSkillPayloadFormat distinguishes v1, canonical v2, and compact v2", () => {
  assert.equal(detectSkillPayloadFormat(baseSkill()), "v1");
  assert.equal(detectSkillPayloadFormat(baseV2Skill()), "v2");
  assert.equal(
    detectSkillPayloadFormat({ id: "c1", name: "Compact", format: "compact", body: { kind: "sequence", items: [] } }),
    "compact"
  );
  assert.equal(
    detectSkillPayloadFormat({ id: "c2", name: "Compact steps", steps: [{ tap: "签到" }] }),
    "compact"
  );
  assert.equal(
    detectSkillPayloadFormat({
      schema_version: 2,
      id: "c3",
      name: "Compact body",
      body: { kind: "sequence", items: [{ tap: "确认" }] },
    }),
    "compact"
  );
});

test("lints V2 structure: duplicate ids (including if.else), forbidden kinds, nested forbidden actions, and forever repeat warning", () => {
  const valid = validateSkillPayload(baseV2Skill());
  assert.equal(valid.ok, true);
  assert.equal(valid.format, "v2");

  const dup = baseV2Skill();
  dup.body.items.push({
    kind: "if",
    id: "if_1",
    cases: [{ when: { type: "elementVisible", target: { type: "text", text: "A" } }, then: [] }],
    else: [{ kind: "action", id: "step_1", action: { type: "delay", durationMs: 100 } }],
  });
  const dupRes = validateSkillPayload(dup);
  assert.equal(dupRes.ok, false);
  assert.ok(dupRes.errors.some((e) => e.includes('duplicate V2 block id "step_1"')));

  const badKind = baseV2Skill();
  badKind.body.items.push({ kind: "forEach", id: "fe_1" });
  badKind.body.items.push({ kind: "continue", id: "ct_1" });
  const badKindRes = validateSkillPayload(badKind);
  assert.equal(badKindRes.ok, false);
  assert.ok(badKindRes.errors.some((e) => e.includes('mode: "each"')));
  assert.ok(badKindRes.errors.some((e) => e.includes('no "continue" kind')));

  const badAction = baseV2Skill();
  badAction.body.items[0].action = { type: "askAgent", question: "?" };
  const badActionRes = validateSkillPayload(badAction);
  assert.equal(badActionRes.ok, false);
  assert.ok(badActionRes.errors.some((e) => e.includes("askAgent")));

  const forever = baseV2Skill();
  delete forever.limits;
  forever.body.items.push({ kind: "repeat", id: "loop_forever", mode: "forever", items: [] });
  const foreverRes = validateSkillPayload(forever);
  assert.equal(foreverRes.ok, true);
  assert.ok(foreverRes.warnings.some((w) => w.includes('repeat(mode="forever")')));
});

test("contract validator filters mismatched V2 kind discriminator branches cleanly", () => {
  const v2Schema = {
    $schema: "http://json-schema.org/draft-07/schema#",
    type: "object",
    required: ["schema_version", "id", "name", "body"],
    properties: {
      schema_version: { const: 2 },
      id: { type: "string" },
      name: { type: "string" },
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
              action: { type: "object", required: ["type"] },
            },
          },
          {
            type: "object",
            required: ["kind", "id", "var", "op"],
            properties: {
              kind: { const: "setVar" },
              id: { type: "string" },
              var: { type: "string" },
              op: { type: "object" },
            },
          },
        ],
      },
    },
  };
  const validator = createContractValidator(v2Schema);
  const broken = baseV2Skill();
  delete broken.body.items[0].action;
  const res = validateSkillPayload(broken, validator);
  assert.equal(res.ok, false);
  assert.deepEqual(res.errors, ['body.items[0].action: kind "action" requires "action"']);
});

test("detectSkillPayloadFormat handles bundled_components compact nesting and canonical callSkill args", () => {
  assert.equal(
    detectSkillPayloadFormat({
      schema_version: 2,
      id: "main_1",
      name: "Main",
      body: { kind: "sequence", id: "s1", items: [{ kind: "callSkill", id: "c1", skillId: "comp_1" }] },
      bundled_components: [{ id: "comp_1", name: "Comp", role: "component", steps: [{ tap: "OK" }] }],
    }),
    "compact"
  );

  assert.equal(
    detectSkillPayloadFormat({
      schema_version: 2,
      id: "call_args",
      name: "Call Args",
      body: {
        kind: "sequence",
        id: "s1",
        items: [
          {
            kind: "callSkill",
            id: "c1",
            skillId: "sub_1",
            args: { group: "daily", steps: 3, roi: "top" },
            returns: { steps: "out_steps" },
          },
        ],
      },
    }),
    "v2"
  );
});

test("lintV2Structure honours configPanel.stopWhen and limits.maxDurationMsVar and validates bundled_components", () => {
  const guardedByConfigPanel = baseV2Skill();
  delete guardedByConfigPanel.limits;
  guardedByConfigPanel.configPanel = {
    stopWhen: [
      {
        id: "g1",
        label: "stop on done",
        condition: { type: "elementVisible", target: { type: "text", text: "完成" } },
      },
    ],
  };
  guardedByConfigPanel.body.items.push({ kind: "repeat", id: "loop_1", mode: "forever", items: [] });
  assert.deepEqual(validateSkillPayload(guardedByConfigPanel).warnings, []);

  const guardedByVar = baseV2Skill();
  guardedByVar.limits = { maxDurationMsVar: "max_run_ms" };
  guardedByVar.body.items.push({ kind: "repeat", id: "loop_2", mode: "forever", items: [] });
  assert.deepEqual(validateSkillPayload(guardedByVar).warnings, []);

  const badBundled = baseV2Skill();
  badBundled.bundled_components = [
    {
      schema_version: 2,
      id: "comp_bad",
      name: "Bad Comp",
      role: "component",
      body: { kind: "sequence", id: "cs1", items: [{ kind: "forEach", id: "fe1" }] },
    },
  ];
  const badBundledRes = validateSkillPayload(badBundled);
  assert.equal(badBundledRes.ok, false);
  assert.ok(badBundledRes.errors.some((e) => e.includes('mode: "each"')));
});

test("contract validator filters mismatched mode discriminator branches (SubSkillTimeTrigger)", () => {
  const triggerSchema = {
    $schema: "http://json-schema.org/draft-07/schema#",
    type: "object",
    required: ["trigger"],
    properties: {
      trigger: {
        type: "object",
        required: ["mode"],
        oneOf: [
          {
            type: "object",
            additionalProperties: false,
            properties: {
              mode: { const: "clockWindow" },
              clockTime: { type: "string" },
            },
            required: ["mode", "clockTime"],
          },
          {
            type: "object",
            additionalProperties: false,
            properties: {
              mode: { const: "periodic" },
              intervalMs: { type: "integer", minimum: 60000 },
            },
            required: ["mode", "intervalMs"],
          },
        ],
      },
    },
  };
  const validator = createContractValidator(triggerSchema);
  const res = validator({ trigger: { mode: "periodic" } });
  assert.equal(res.ok, false);
  assert.deepEqual(res.issues, [
    {
      path: ["trigger", "intervalMs"],
      message: 'mode "periodic" requires "intervalMs"',
      keyword: "required",
    },
  ]);
});
