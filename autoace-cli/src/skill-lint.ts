import { pathToString, type ContractValidator } from "./contract-schema-validator.js";

export type SkillPayloadFormat = "v1" | "v2" | "compact";

export type SkillLintResult = {
  ok: boolean;
  parsed: unknown | null;
  format?: SkillPayloadFormat;
  errors: string[];
  warnings: string[];
};

const COMPACT_CONSTRUCT_KEYS = new Set([
  "tap",
  "longTap",
  "typeText",
  "swipe",
  "scrollTo",
  "setVar",
  "call",
  "group",
  "steps",
  "ocr",
  "roi",
  "pick",
  "visible",
  "gone",
  "fg",
  "not",
]);

function containsCompactConstruct(elem: unknown): boolean {
  if (Array.isArray(elem)) return elem.some(containsCompactConstruct);
  if (!elem || typeof elem !== "object") return false;
  const rec = elem as Record<string, unknown>;
  if ("kind" in rec && rec.id == null) return true;
  for (const key of COMPACT_CONSTRUCT_KEYS) {
    if (key in rec) return true;
  }
  if (
    Array.isArray(rec.scrollPath) ||
    Array.isArray(rec.scrollRegion) ||
    Array.isArray(rec.searchRegion)
  ) {
    return true;
  }
  // Canonical callSkill nodes carry user-defined variable maps in args/returns;
  // parameter names like "group" or "steps" are not compact DSL shorthands.
  const skipKeys = rec.kind === "callSkill" ? new Set(["args", "returns"]) : null;
  for (const [k, v] of Object.entries(rec)) {
    if (skipKeys?.has(k)) continue;
    if (containsCompactConstruct(v)) return true;
  }
  return false;
}

function isCompactVarDeclEntry(elem: unknown): boolean {
  if (!elem || typeof elem !== "object" || Array.isArray(elem)) return false;
  const rec = elem as Record<string, unknown>;
  if ("scope" in rec) return true;
  if (Array.isArray(rec.options)) {
    return rec.options.some((opt) => !opt || typeof opt !== "object" || Array.isArray(opt));
  }
  return false;
}

function isCompactScheduledEntry(elem: unknown): boolean {
  if (!elem || typeof elem !== "object" || Array.isArray(elem)) return false;
  const rec = elem as Record<string, unknown>;
  if (rec.id == null || "call" in rec || "with" in rec) return true;
  if (typeof rec.onError === "string") return true;
  const trigger = rec.trigger;
  if (trigger && typeof trigger === "object" && !Array.isArray(trigger)) {
    const t = trigger as Record<string, unknown>;
    if (t.mode == null || "intervalMinutes" in t || "everyMinutes" in t) return true;
  }
  return false;
}

function isCompactV2Object(rec: Record<string, unknown>): boolean {
  if ("goals" in rec || "actions" in rec) return false;
  if (typeof rec.format === "string" && rec.format.toLowerCase() === "compact") return true;
  if (
    "steps" in rec ||
    "vars" in rec ||
    "package" in rec ||
    "targetPackage" in rec ||
    "launch" in rec
  ) {
    return true;
  }
  const ver =
    typeof rec.schema_version === "number"
      ? rec.schema_version
      : typeof rec.version === "number"
        ? rec.version
        : undefined;
  if (ver !== undefined && ver !== 2) return false;
  if ("components" in rec) return true;
  const bundled = Array.isArray(rec.bundled_components)
    ? rec.bundled_components
    : Array.isArray(rec.bundledComponents)
      ? rec.bundledComponents
      : null;
  if (
    bundled &&
    bundled.some(
      (c) => c && typeof c === "object" && !Array.isArray(c) && isCompactV2Object(c as Record<string, unknown>)
    )
  ) {
    return true;
  }
  if (Array.isArray(rec.scheduledSubSkills) && rec.scheduledSubSkills.some(isCompactScheduledEntry)) {
    return true;
  }
  if (rec.variables !== undefined) {
    if (rec.variables && typeof rec.variables === "object" && !Array.isArray(rec.variables)) {
      return true;
    }
    if (Array.isArray(rec.variables) && rec.variables.some(isCompactVarDeclEntry)) {
      return true;
    }
  }
  if (rec.body === undefined) return false;
  return (ver === undefined && !("version" in rec)) || containsCompactConstruct(rec.body);
}

export function detectSkillPayloadFormat(parsed: unknown): SkillPayloadFormat {
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return "v1";
  const rec = parsed as Record<string, unknown>;
  if (isCompactV2Object(rec)) return "compact";
  if (
    rec.schema_version === 2 ||
    (rec.body !== undefined && rec.body !== null && typeof rec.body === "object" && !Array.isArray(rec.body))
  ) {
    return "v2";
  }
  return "v1";
}

/** Types that must never ship for local execution. */
export const FORBIDDEN_ACTION_TYPES = new Set([
  "askAgent",
  "readText",
  "setClipboard",
  "ClickAction",
  "SetClipboardAction",
  "ReadTextAction",
]);

const FORBIDDEN_TRIGGER_TYPES = new Set([
  "AllGoalsComplete", // misuse as trigger
]);

const FORBIDDEN_TERMINATION_TYPES = new Set([
  "AllGoalsComplete",
  "Timeout", // V1 used Timeout + timeoutMs; v2 is timeout + maxDurationMs
]);


function walk(obj: unknown, visit: (node: Record<string, unknown>, path: string) => void, path = ""): void {
  if (!obj || typeof obj !== "object") return;
  if (Array.isArray(obj)) {
    obj.forEach((item, i) => walk(item, visit, `${path}[${i}]`));
    return;
  }
  const rec = obj as Record<string, unknown>;
  visit(rec, path);
  for (const [k, v] of Object.entries(rec)) {
    walk(v, visit, path ? `${path}.${k}` : k);
  }
}

function collectGoalIds(skill: Record<string, unknown>): string[] {
  const goals = skill.goals;
  if (!Array.isArray(goals)) return [];
  return goals
    .map((g) => (g && typeof g === "object" ? (g as Record<string, unknown>).id : undefined))
    .filter((id): id is string => typeof id === "string" && id.length > 0);
}

function collectAfterGoalEdges(skill: Record<string, unknown>): Array<{ from: string; to: string }> {
  const edges: Array<{ from: string; to: string }> = [];
  const goals = skill.goals;
  if (!Array.isArray(goals)) return edges;

  const visitTrigger = (trigger: unknown, fromId: string) => {
    if (!trigger || typeof trigger !== "object") return;
    const t = trigger as Record<string, unknown>;
    if ((t.type === "afterGoal" || t.type === "delayedAfterGoal") && typeof t.goalId === "string") {
      edges.push({ from: fromId, to: t.goalId });
    }
    if (Array.isArray(t.triggers)) {
      t.triggers.forEach((child) => visitTrigger(child, fromId));
    }
  };

  for (const goal of goals) {
    if (!goal || typeof goal !== "object") continue;
    const g = goal as Record<string, unknown>;
    if (typeof g.id !== "string") continue;
    visitTrigger(g.trigger, g.id);
  }
  return edges;
}

function findCycles(edges: Array<{ from: string; to: string }>): string[] | null {
  const adj = new Map<string, string[]>();
  for (const { from, to } of edges) {
    if (!adj.has(from)) adj.set(from, []);
    adj.get(from)!.push(to);
  }
  const visiting = new Set<string>();
  const visited = new Set<string>();
  const stack: string[] = [];

  const dfs = (node: string): string[] | null => {
    if (visiting.has(node)) {
      const idx = stack.indexOf(node);
      return stack.slice(idx).concat(node);
    }
    if (visited.has(node)) return null;
    visiting.add(node);
    stack.push(node);
    for (const next of adj.get(node) ?? []) {
      const cycle = dfs(next);
      if (cycle) return cycle;
    }
    stack.pop();
    visiting.delete(node);
    visited.add(node);
    return null;
  };

  for (const node of adj.keys()) {
    const cycle = dfs(node);
    if (cycle) return cycle;
  }
  return null;
}

function lintReferences(skill: Record<string, unknown>, errors: string[]): void {
  const goalIds = collectGoalIds(skill);
  const idSet = new Set(goalIds);
  const seen = new Set<string>();
  for (const id of goalIds) {
    if (seen.has(id)) errors.push(`Duplicate goal id "${id}"`);
    seen.add(id);
  }

  walk(skill, (node, path) => {
    if (typeof node.type !== "string") return;
    if (
      (node.type === "afterGoal" || node.type === "delayedAfterGoal" || node.type === "runStep") &&
      typeof node.goalId === "string" &&
      !idSet.has(node.goalId)
    ) {
      errors.push(`${path || "root"}: ${node.type} references missing goalId "${node.goalId}"`);
    }
  });

  const cycle = findCycles(collectAfterGoalEdges(skill));
  if (cycle) {
    errors.push(`afterGoal cycle detected: ${cycle.join(" -> ")}`);
  }
}

function lintGoals(skill: Record<string, unknown>, warnings: string[]): void {
  const goals = skill.goals;
  if (!Array.isArray(goals)) return;

  for (let i = 0; i < goals.length; i++) {
    const goal = goals[i];
    if (!goal || typeof goal !== "object") continue;
    const g = goal as Record<string, unknown>;
    const constraints = (g.constraints ?? {}) as Record<string, unknown>;
    const maxExecutions = constraints.maxExecutions;
    const executionMode = constraints.executionMode ?? skill.executionMode;
    const termination = skill.termination as Record<string, unknown> | undefined;
    if (
      executionMode === "REPEAT" &&
      (maxExecutions === 0 || maxExecutions === undefined) &&
      (!termination || termination.type === "allGoalsDone" || termination.type === undefined)
    ) {
      warnings.push(
        `goals[${i}] (${g.id ?? "?"}): REPEAT with unlimited maxExecutions and no timeout termination may run forever`
      );
    }
  }
}

function lintTypes(skill: unknown, errors: string[], warnings: string[]): void {
  walk(skill, (node, path) => {
    if (typeof node.type !== "string") return;
    const type = node.type;

    if (FORBIDDEN_ACTION_TYPES.has(type)) {
      errors.push(
        `${path || "root"}: forbidden action type "${type}"` +
          (type === "readText" || type === "setClipboard"
            ? '; use storeValue (source.screen / source.template)'
            : "")
      );
      return;
    }
    if (FORBIDDEN_TERMINATION_TYPES.has(type) && (path === "termination" || path.endsWith(".termination"))) {
      const hint = type === "Timeout" ? "timeout" : "allGoalsDone";
      errors.push(`${path}: forbidden termination type "${type}" (did you mean "${hint}"?)`);
      return;
    }
    if (FORBIDDEN_TRIGGER_TYPES.has(type)) {
      errors.push(`${path}: forbidden trigger type "${type}"`);
      return;
    }

    const isTargetPath =
      /(^|\.)target$/.test(path) ||
      path.endsWith(".when") ||
      path.endsWith(".dismiss") ||
      path.endsWith(".selector") ||
      path.endsWith(".scope") ||
      path.endsWith(".item") ||
      path.endsWith(".value") ||
      /\.fallbacks\[\d+\]$/.test(path);

    if (isTargetPath && type === "pos") {
      warnings.push(`${path}: prefer semantic/text/id selectors over fragile pos coordinates`);
    }
  });
}

const FORBIDDEN_V2_BLOCK_KINDS: Record<string, string> = {
  forEach: 'V2 blocks have no "forEach" kind; use kind: "repeat" with mode: "each"',
  continue: 'V2 blocks have no "continue" kind; use "if" or "break"',
};

function lintV2Structure(skill: Record<string, unknown>, errors: string[], warnings: string[]): void {
  const body = skill.body;
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    errors.push('body: SkillV2 payload must contain a "body" object (root kind "sequence" or "whenSeen")');
    return;
  }
  const root = body as Record<string, unknown>;
  if (root.kind !== "sequence" && root.kind !== "whenSeen") {
    errors.push(
      `body.kind: root block kind must be "sequence" or "whenSeen" (got ${JSON.stringify(root.kind)})`
    );
  }

  const limits = skill.limits && typeof skill.limits === "object" && !Array.isArray(skill.limits)
    ? (skill.limits as Record<string, unknown>)
    : undefined;
  const hasMaxDuration =
    (typeof limits?.maxDurationMs === "number" && limits.maxDurationMs > 0) ||
    (typeof limits?.maxDurationMsVar === "string" && limits.maxDurationMsVar.trim().length > 0);
  const configPanel =
    skill.configPanel && typeof skill.configPanel === "object" && !Array.isArray(skill.configPanel)
      ? (skill.configPanel as Record<string, unknown>)
      : undefined;
  const hasStopWhen =
    (Array.isArray(configPanel?.stopWhen) && configPanel.stopWhen.length > 0) ||
    (skill.stopWhen !== undefined && skill.stopWhen !== null);

  const seenNodeIds = new Set<string>();
  const visitNode = (node: unknown, path: string): void => {
    if (!node || typeof node !== "object" || Array.isArray(node)) return;
    const rec = node as Record<string, unknown>;
    if (typeof rec.id === "string" && rec.id.length > 0) {
      if (seenNodeIds.has(rec.id)) {
        errors.push(`${path}: duplicate V2 block id "${rec.id}"`);
      }
      seenNodeIds.add(rec.id);
    }
    if (typeof rec.kind === "string" && rec.kind in FORBIDDEN_V2_BLOCK_KINDS) {
      errors.push(`${path}: ${FORBIDDEN_V2_BLOCK_KINDS[rec.kind]}`);
    }
    if (rec.kind === "repeat" && rec.mode === "forever" && !hasMaxDuration && !hasStopWhen) {
      warnings.push(
        `${path} (${String(rec.id ?? "?")}): repeat(mode="forever") without limits.maxDurationMs or stopWhen may run forever`
      );
    }
    if (Array.isArray(rec.items)) {
      rec.items.forEach((child, idx) => visitNode(child, `${path}.items[${idx}]`));
    }
    if (Array.isArray(rec.cases)) {
      rec.cases.forEach((branch, idx) => {
        if (branch && typeof branch === "object" && Array.isArray((branch as Record<string, unknown>).then)) {
          ((branch as Record<string, unknown>).then as unknown[]).forEach((child, cIdx) =>
            visitNode(child, `${path}.cases[${idx}].then[${cIdx}]`)
          );
        }
      });
    }
    if (Array.isArray(rec.else)) {
      rec.else.forEach((child, idx) => visitNode(child, `${path}.else[${idx}]`));
    }
    if (Array.isArray(rec.elseItems)) {
      rec.elseItems.forEach((child, idx) => visitNode(child, `${path}.elseItems[${idx}]`));
    }
  };

  visitNode(root, "body");

  if (Array.isArray(skill.bundled_components)) {
    skill.bundled_components.forEach((comp, idx) => {
      if (comp && typeof comp === "object" && !Array.isArray(comp)) {
        const compBody = (comp as Record<string, unknown>).body;
        if (compBody && typeof compBody === "object" && !Array.isArray(compBody)) {
          lintV2Structure(comp as Record<string, unknown>, errors, warnings);
        } else {
          errors.push(
            `bundled_components[${idx}].body: bundled SkillV2 component must contain a "body" object`
          );
        }
      }
    });
  }
}

/**
 * Parse and lint a skill. When supplied, contractValidator is compiled from
 * the schema returned by the running client.
 */
export function validateSkillPayload(
  input: unknown,
  contractValidator?: ContractValidator
): SkillLintResult {
  const errors: string[] = [];
  const warnings: string[] = [];

  let parsed: unknown = input;
  if (typeof input === "string") {
    try {
      parsed = JSON.parse(input);
    } catch (e: any) {
      return { ok: false, parsed: null, errors: [`Invalid JSON format: ${e.message}`], warnings: [] };
    }
  }

  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    return { ok: false, parsed: null, errors: ["Skill payload must be a JSON object"], warnings: [] };
  }

  const format = detectSkillPayloadFormat(parsed);

  if (contractValidator) {
    const contract = contractValidator(parsed);
    if (!contract.ok) {
      for (const issue of contract.issues) {
        errors.push(`${pathToString(issue.path)}: ${issue.message}`);
      }
    }
  }

  const skill = parsed as Record<string, unknown>;
  lintTypes(skill, errors, warnings);
  if (format === "v2") {
    lintV2Structure(skill, errors, warnings);
  } else if (format === "v1") {
    lintReferences(skill, errors);
    lintGoals(skill, warnings);
  }

  const dedupe = (items: string[]) => [...new Set(items)];

  return {
    ok: errors.length === 0,
    parsed,
    format,
    errors: dedupe(errors),
    warnings: dedupe(warnings),
  };
}

export function formatLintResult(result: SkillLintResult): string {
  const lines: string[] = [];
  if (result.ok) {
    lines.push("Validation successful! The JSON is a valid Kuaiyou skill.");
  } else {
    lines.push("Validation failed with errors:");
    lines.push(...result.errors.map((e) => `- ${e}`));
  }
  if (result.warnings.length > 0) {
    lines.push("Warnings:");
    lines.push(...result.warnings.map((w) => `- ${w}`));
  }
  return lines.join("\n");
}
