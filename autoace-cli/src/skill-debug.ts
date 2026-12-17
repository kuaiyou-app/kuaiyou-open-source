/**
 * Debug-loop helpers for run_skill / push_reactive_skill.
 *
 * Polls the existing App routes (status + logs + screenshot). This is not a
 * parallel tool surface, and it does not skip the phone confirmation dialog.
 */

export const DEBUG_WAIT_DEFAULT_MS = 90_000;
export const DEBUG_WAIT_MAX_MS = 180_000;
export const DEBUG_WAIT_MIN_MS = 1_000;
export const DEBUG_POLL_INTERVAL_MS = 400;
export const DEBUG_LOG_LIMIT = 100;
export const DEBUG_LOG_MAX_CHARS = 4000;
/** Throttle for notifications/progress while waiting (polls are every 400ms). */
const PROGRESS_INTERVAL_MS = 2_000;

export const PHONE_CONFIRM_NOTICE =
  "仍须在手机上点确认；本 CLI 不能跳过 App 确认框（当前通道没有「开发者模式免确认」）。正在等待你确认，然后等到技能结束或失败。\n" +
  "Phone confirmation is still required. This CLI cannot skip the App dialog (no developer-mode auto-confirm on this channel). Waiting until you tap Confirm, then until the skill stops or fails.";

export type SkillPhase = "idle" | "running" | "succeeded" | "failed" | "unknown";

export type ParsedSkillStatus = {
  phase: SkillPhase;
  reason?: string;
  pendingConfirm?: boolean;
  raw: unknown;
};

export type DebugOutcome =
  | "succeeded"
  | "failed"
  | "stopped"
  | "timeout"
  | "disconnected"
  | "cancelled"
  | "error";

/**
 * Hooks from the MCP request: `signal` aborts when the client cancels, and
 * `onProgress` keeps clients with short tool timeouts from giving up mid-wait.
 */
export type WaitControl = {
  signal?: AbortSignal;
  onProgress?: (elapsedMs: number, totalMs: number, message: string) => void;
};

export type DeviceGetResult =
  | { ok: true; text: string }
  | { ok: false; logs: string; status?: number; disconnected?: boolean };

export type DevicePostResult = {
  ok: boolean;
  status: number;
  body: string;
  logs: string;
  disconnected?: boolean;
};

export type FailureScreenshot = { data: string; mimeType: string };

const RUNNING_BOOL_KEYS = ["running", "isRunning", "executing", "isExecuting", "started", "active"];
const SUCCESS_BOOL_KEYS = ["success", "lastSuccess", "succeeded"];
const ERROR_STRING_KEYS = ["error", "errorMessage", "executionMessage", "reason", "failureReason", "message"];
const STATE_KEYS = ["state", "phase", "executionState", "executionStatus", "runState"];
const NESTED_KEYS = ["data", "result", "execution", "lastExecution", "lastResult"];

const FAIL_STATE = /^(failed|fail|error|crashed|aborted|cancelled|canceled|rejected)$/i;
const SUCCESS_STATE = /^(completed|complete|done|success|succeeded|finished|terminated)$/i;
const RUNNING_STATE = /^(running|executing|active|started|in_progress|in-progress)$/i;
const IDLE_STATE = /^(idle|stopped|none|ready)$/i;

export function asBool(value: unknown): boolean | undefined {
  if (value === true || value === "true") return true;
  if (value === false || value === "false") return false;
  return undefined;
}

export function resolveWaitTimeoutMs(raw: unknown): number {
  if (raw === undefined || raw === null || raw === "") return DEBUG_WAIT_DEFAULT_MS;
  const n = typeof raw === "number" ? raw : typeof raw === "string" ? Number(raw) : Number.NaN;
  if (!Number.isFinite(n) || !Number.isInteger(n)) {
    throw new Error(`timeoutMs must be an integer between ${DEBUG_WAIT_MIN_MS} and ${DEBUG_WAIT_MAX_MS}`);
  }
  if (n < DEBUG_WAIT_MIN_MS || n > DEBUG_WAIT_MAX_MS) {
    throw new Error(`timeoutMs must be an integer between ${DEBUG_WAIT_MIN_MS} and ${DEBUG_WAIT_MAX_MS}`);
  }
  return n;
}

function readBool(record: Record<string, unknown>, keys: string[]): boolean | undefined {
  for (const key of keys) {
    const value = asBool(record[key]);
    if (value !== undefined) return value;
  }
  return undefined;
}

function readString(record: Record<string, unknown>, keys: string[]): string | undefined {
  for (const key of keys) {
    const value = record[key];
    if (typeof value === "string" && value.trim()) return value.trim();
  }
  return undefined;
}

function unwrapRecords(value: unknown, expectedExecutionId?: string): Record<string, unknown>[] {
  if (!value || typeof value !== "object" || Array.isArray(value)) return [];
  const record = value as Record<string, unknown>;
  const out = [record];
  const expectedExec = expectedExecutionId?.trim();
  for (const key of NESTED_KEYS) {
    const nested = record[key];
    if (nested && typeof nested === "object" && !Array.isArray(nested)) {
      const nestedRec = nested as Record<string, unknown>;
      // GATE-02: when polling for a known executionId, ignore stale lastExecution/lastResult
      // objects belonging to a different execution so we treat /status as idle instead of misclassifying.
      if (expectedExec && (key === "lastExecution" || key === "lastResult")) {
        const nestedExecId = typeof nestedRec.executionId === "string" ? nestedRec.executionId.trim() : "";
        if (key === "lastExecution" ? nestedExecId !== expectedExec : nestedExecId !== "" && nestedExecId !== expectedExec) {
          continue;
        }
      }
      out.push(nestedRec);
    }
  }
  return out;
}

function classifyState(state: string | undefined): SkillPhase | undefined {
  if (!state) return undefined;
  if (FAIL_STATE.test(state)) return "failed";
  if (SUCCESS_STATE.test(state)) return "succeeded";
  if (RUNNING_STATE.test(state)) return "running";
  if (IDLE_STATE.test(state)) return "idle";
  return undefined;
}

export function parseSkillStatus(text: string, expectedExecutionId?: string): ParsedSkillStatus {
  let raw: unknown = text;
  try {
    raw = JSON.parse(text);
  } catch {
    const lowered = text.toLowerCase();
    if (/\bfailed\b|\berror\b|失败/.test(lowered)) {
      return { phase: "failed", reason: text.slice(0, 300), raw };
    }
    if (/\brunning\b|执行中/.test(lowered)) {
      return { phase: "running", raw };
    }
    return { phase: "unknown", raw };
  }

  const records = unwrapRecords(raw, expectedExecutionId);
  if (records.length === 0) return { phase: "unknown", raw };

  let running: boolean | undefined;
  let success: boolean | undefined;
  let pendingConfirm: boolean | undefined;
  let completedImmediately: boolean | undefined;
  let state: string | undefined;
  let reason: string | undefined;

  for (const record of records) {
    if (running === undefined) running = readBool(record, RUNNING_BOOL_KEYS);
    if (success === undefined) success = readBool(record, SUCCESS_BOOL_KEYS);
    if (pendingConfirm === undefined) pendingConfirm = readBool(record, ["pendingConfirm"]);
    if (completedImmediately === undefined) completedImmediately = readBool(record, ["completedImmediately"]);
    if (state === undefined) state = readString(record, STATE_KEYS);
    if (reason === undefined) reason = readString(record, ERROR_STRING_KEYS);
    // Envelope `status: "ok"` is not an execution state; only treat it as
    // state when it looks like one of the execution vocabularies.
    if (state === undefined && typeof record.status === "string" && record.status !== "ok") {
      const classified = classifyState(record.status);
      if (classified) state = record.status;
    }
  }

  const fromState = classifyState(state);
  if (pendingConfirm === true && running !== true && fromState !== "running") {
    return { phase: "idle", reason, pendingConfirm: true, raw };
  }
  if (fromState === "failed" || success === false) {
    return { phase: "failed", reason, pendingConfirm, raw };
  }
  if (fromState === "succeeded" || success === true || completedImmediately === true) {
    return { phase: "succeeded", reason, pendingConfirm, raw };
  }
  if (fromState === "running" || running === true) {
    return { phase: "running", reason, pendingConfirm, raw };
  }
  if (fromState === "idle" || running === false) {
    return { phase: "idle", reason, pendingConfirm, raw };
  }
  return { phase: "unknown", reason, pendingConfirm, raw };
}

export function extractExecutionId(body: string): string | undefined {
  if (!body || !body.trim().startsWith("{")) return undefined;
  try {
    const parsed = JSON.parse(body) as Record<string, unknown>;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return undefined;
    const raw = parsed.executionId;
    return typeof raw === "string" && raw.trim() ? raw.trim() : undefined;
  } catch {
    return undefined;
  }
}

export type ParsedDeployResponse = {
  effectiveSkillId: string;
  requestedSkillId: string;
  idRemapped: boolean;
  pendingConfirm: boolean;
  appliedImmediately: boolean;
  pendingTicket?: string;
  notice?: string;
};

/**
 * Parse POST /api/mcp/import (or /api/mcp/skills) response body.
 * CLI-REV-02: effectiveSkillId follows `resp.skillId ?? resp.assignedSkillId ?? req.skillId`.
 */
export function parseDeployResponse(body: string, requestedSkillId: string): ParsedDeployResponse {
  const fallback: ParsedDeployResponse = {
    effectiveSkillId: requestedSkillId,
    requestedSkillId,
    idRemapped: false,
    pendingConfirm: true,
    appliedImmediately: false,
  };
  if (!body || !body.trim().startsWith("{")) return fallback;
  try {
    const parsed = JSON.parse(body) as Record<string, unknown>;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return fallback;
    const respSkillId = typeof parsed.skillId === "string" && parsed.skillId.trim() ? parsed.skillId.trim() : undefined;
    const assignedSkillId =
      typeof parsed.assignedSkillId === "string" && parsed.assignedSkillId.trim()
        ? parsed.assignedSkillId.trim()
        : undefined;
    const effectiveSkillId = respSkillId ?? assignedSkillId ?? requestedSkillId;
    const appliedImmediately = parsed.applied === true && parsed.pendingConfirm === false;
    const pendingConfirm = parsed.pendingConfirm === true || !appliedImmediately;
    const idRemapped = parsed.idRemapped === true || effectiveSkillId !== requestedSkillId;
    const pendingTicket =
      typeof parsed.pendingTicket === "string" && parsed.pendingTicket.trim()
        ? parsed.pendingTicket.trim()
        : undefined;
    const notice = typeof parsed.notice === "string" && parsed.notice.trim() ? parsed.notice.trim() : undefined;
    return {
      effectiveSkillId,
      requestedSkillId,
      idRemapped,
      pendingConfirm,
      appliedImmediately,
      pendingTicket,
      notice,
    };
  } catch {
    return fallback;
  }
}

export type PendingQueueHead = {
  ticket?: string;
  kind?: string;
  assetId?: string;
  name?: string;
  wouldOverwrite?: boolean;
  securityWarningReason?: string | null;
};

export type PendingRecentItem = {
  ticket?: string;
  kind?: string;
  assetId?: string;
  name?: string;
  status: string;
  persistedSkillId?: string;
  updatedAt?: number;
};

export type PendingStatusSnapshot = {
  queueLength: number;
  pending: PendingQueueHead | null;
  recent: PendingRecentItem[];
};

export function recentPendingItemKey(item: PendingRecentItem): string {
  return `${item.ticket ?? ""}|${item.assetId ?? ""}|${item.status}|${item.updatedAt ?? ""}|${item.persistedSkillId ?? ""}`;
}

/** Safely parse GET /api/mcp/pending response JSON; returns null on non-JSON (e.g. plain-text 404). */
export function parsePendingStatus(text: string): PendingStatusSnapshot | null {
  if (!text || !text.trim().startsWith("{")) return null;
  try {
    const parsed = JSON.parse(text) as Record<string, unknown>;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
    const queueLength =
      typeof parsed.queueLength === "number" && Number.isFinite(parsed.queueLength) ? parsed.queueLength : 0;
    let pending: PendingQueueHead | null = null;
    if (parsed.pending && typeof parsed.pending === "object" && !Array.isArray(parsed.pending)) {
      const p = parsed.pending as Record<string, unknown>;
      pending = {
        ticket: typeof p.ticket === "string" && p.ticket.trim() ? p.ticket.trim() : undefined,
        kind: typeof p.kind === "string" ? p.kind : undefined,
        assetId: typeof p.assetId === "string" ? p.assetId : undefined,
        name: typeof p.name === "string" ? p.name : undefined,
        wouldOverwrite: typeof p.wouldOverwrite === "boolean" ? p.wouldOverwrite : undefined,
        securityWarningReason:
          typeof p.securityWarningReason === "string"
            ? p.securityWarningReason
            : p.securityWarningReason === null
              ? null
              : undefined,
      };
    }
    const recent: PendingRecentItem[] = [];
    if (Array.isArray(parsed.recent)) {
      for (const rawItem of parsed.recent) {
        if (!rawItem || typeof rawItem !== "object" || Array.isArray(rawItem)) continue;
        const r = rawItem as Record<string, unknown>;
        const rawStatus = typeof r.status === "string" ? r.status.trim().toUpperCase() : "";
        if (!rawStatus) continue;
        const persisted =
          typeof r.persistedSkillId === "string" && r.persistedSkillId.trim()
            ? r.persistedSkillId.trim()
            : typeof r.finalPersistedId === "string" && r.finalPersistedId.trim()
              ? r.finalPersistedId.trim()
              : undefined;
        recent.push({
          ticket: typeof r.ticket === "string" && r.ticket.trim() ? r.ticket.trim() : undefined,
          kind: typeof r.kind === "string" ? r.kind : undefined,
          assetId: typeof r.assetId === "string" ? r.assetId : undefined,
          name: typeof r.name === "string" ? r.name : undefined,
          status: rawStatus,
          persistedSkillId: persisted,
          updatedAt: typeof r.updatedAt === "number" && Number.isFinite(r.updatedAt) ? r.updatedAt : undefined,
        });
      }
    }
    return { queueLength, pending, recent };
  } catch {
    return null;
  }
}

export type PendingMatchResult =
  | { state: "PENDING"; summary: string }
  | { state: "CONFIRMED"; persistedSkillId: string; item: PendingRecentItem }
  | { state: "REJECTED" | "FAILED"; item: PendingRecentItem };

/**
 * Match a pushed asset against a GET /api/mcp/pending snapshot.
 * - With `pendingTicket` (App JR-04): exact match by `ticket` (immune to same-ID history).
 * - Without `pendingTicket`: diff `recent[]` against `baselineRecentKeys` captured pre-push.
 */
export function matchPendingSnapshot(
  snapshot: PendingStatusSnapshot,
  targetAssetId: string,
  pendingTicket?: string,
  baselineRecentKeys?: ReadonlySet<string>
): PendingMatchResult {
  let matched: PendingRecentItem | undefined;
  if (pendingTicket) {
    matched = snapshot.recent.find((item) => item.ticket === pendingTicket);
  } else if (baselineRecentKeys !== undefined) {
    matched = snapshot.recent.find(
      (item) => item.assetId === targetAssetId && !baselineRecentKeys.has(recentPendingItemKey(item))
    );
  }
  if (matched) {
    if (matched.status === "CONFIRMED") {
      return {
        state: "CONFIRMED",
        persistedSkillId: matched.persistedSkillId || targetAssetId,
        item: matched,
      };
    }
    if (matched.status === "REJECTED" || matched.status === "FAILED") {
      return {
        state: matched.status,
        item: matched,
      };
    }
  }

  const head = snapshot.pending;
  const parts = [`queue=${snapshot.queueLength}`];
  if (head?.assetId) parts.push(`head=${head.assetId}`);
  if (head?.securityWarningReason) parts.push(`warning=${head.securityWarningReason}`);
  return {
    state: "PENDING",
    summary: `waiting for phone confirmation (${parts.join(", ")})`,
  };
}

export function bodyIndicatesPendingConfirm(body: string): boolean {
  if (!body.trim()) return false;
  try {
    const parsed = JSON.parse(body);
    if (parsed && typeof parsed === "object" && (parsed as { pendingConfirm?: unknown }).pendingConfirm === true) {
      return true;
    }
  } catch {
    // fall through to text match
  }
  return /pendingConfirm\s*"?\s*:\s*true/i.test(body);
}

/** True when Kuaiyou Master 3.0.0+ hot-reload auto-synced the skill without a confirmation dialog. */
export function bodyIndicatesAppliedImmediately(body: string): boolean {
  if (!body.trim()) return false;
  try {
    const parsed = JSON.parse(body);
    if (parsed && typeof parsed === "object") {
      const rec = parsed as { pendingConfirm?: unknown; applied?: unknown };
      if (rec.applied === true && rec.pendingConfirm === false) return true;
    }
  } catch {
    // ignore
  }
  return false;
}

export function isAlreadyRunningFailure(_status: number, body: string): boolean {
  return /already running|alreadyRunning|is already running|正在运行/i.test(body);
}

export function isRetryableConfirmFailure(status: number, body: string): boolean {
  if (status === 401 || status === 429) return false;
  if (status !== 400 && status !== 404 && status !== 409 && status !== 425) return false;
  if (isAlreadyRunningFailure(status, body)) return false;
  if (status === 404) return true;
  return /pendingConfirm|not confirmed|awaiting confirm|waiting for confirm|未确认|请确认|确认框/i.test(body);
}

export function summarizeExecutionLog(text: string, maxChars = DEBUG_LOG_MAX_CHARS): string {
  const trimmed = text.trim();
  if (!trimmed) return "(no log lines)";
  if (trimmed.length <= maxChars) return trimmed;
  return trimmed.slice(trimmed.length - maxChars);
}

export function formatDebugLoopText(opts: {
  skillId: string;
  outcome: DebugOutcome;
  elapsedMs: number;
  statusText?: string;
  logSummary: string;
  screenshotAttached?: boolean;
  screenshotNote?: string;
  pendingConfirmWaited?: boolean;
  extraLogs?: string;
}): string {
  const outcomeLine: Record<DebugOutcome, string> = {
    succeeded: `Skill ${opts.skillId} finished: succeeded`,
    failed: `Skill ${opts.skillId} finished: failed`,
    stopped: `Skill ${opts.skillId} stopped (no explicit success/fail flag; inspect the log)`,
    timeout: `Timed out after ${Math.round(opts.elapsedMs / 1000)}s waiting for ${opts.skillId} to finish`,
    disconnected: `Lost the device while waiting for ${opts.skillId}`,
    cancelled: `Stopped waiting for ${opts.skillId}: the client cancelled the request (the skill may still be running on the phone)`,
    error: `Could not wait for ${opts.skillId} to finish`,
  };
  const lines = [outcomeLine[opts.outcome], `Elapsed: ${opts.elapsedMs}ms`];
  if (opts.pendingConfirmWaited) {
    lines.push("", PHONE_CONFIRM_NOTICE);
  }
  if (opts.screenshotAttached) {
    lines.push("", "A screenshot of the phone at failure/timeout is attached. Use it with the log to fix selectors; do not guess.");
  } else if (opts.screenshotNote) {
    lines.push("", opts.screenshotNote);
  }
  if (opts.statusText?.trim()) {
    lines.push("", "Last status:", opts.statusText.trim().slice(0, 1500));
  }
  lines.push("", "Log summary:", opts.logSummary);
  if (opts.extraLogs?.trim()) {
    lines.push("", "Logs:", opts.extraLogs.trim());
  }
  return lines.join("\n");
}

export type DebugWaitResult = {
  outcome: DebugOutcome;
  statusText: string;
  logSummary: string;
  screenshot?: FailureScreenshot;
  screenshotNote?: string;
  elapsedMs: number;
  logs: string;
};

function defaultSleep(ms: number): Promise<void> {
  if (ms <= 0) return Promise.resolve();
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export async function waitForSkillTerminal(opts: {
  getStatus: () => Promise<DeviceGetResult>;
  getLog: (limit: number, executionId?: string) => Promise<DeviceGetResult>;
  getScreenshot?: () => Promise<FailureScreenshot | undefined>;
  timeoutMs: number;
  pollIntervalMs?: number;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
  initialStatusText?: string;
  executionId?: string;
} & WaitControl): Promise<DebugWaitResult> {
  const pollIntervalMs = opts.pollIntervalMs ?? DEBUG_POLL_INTERVAL_MS;
  const sleep = opts.sleep ?? defaultSleep;
  const now = opts.now ?? Date.now;
  const startedAt = now();
  let lastProgressAt = Number.NEGATIVE_INFINITY;
  const deadline = startedAt + opts.timeoutMs;
  let seenRunning = false;
  let lastStatusText = opts.initialStatusText ?? "";
  let lastPhase: SkillPhase = "unknown";
  let logs = "";
  const effectiveExecutionId =
    opts.executionId ?? (opts.initialStatusText ? extractExecutionId(opts.initialStatusText) : undefined);

  const extractTerminalOutcomeFromLog = (logText: string): "succeeded" | "failed" | undefined => {
    if (!effectiveExecutionId || !logText.trim().startsWith("{")) return undefined;
    try {
      const parsed = JSON.parse(logText) as Record<string, unknown>;
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return undefined;
      // GATE-01: strictly require exact executionId match in /logs response before upgrading stopped.
      const respExecId = typeof parsed.executionId === "string" ? parsed.executionId.trim() : "";
      if (respExecId !== effectiveExecutionId) {
        return undefined;
      }
      const statusStr = typeof parsed.executionStatus === "string" ? parsed.executionStatus.trim() : undefined;
      const phase = classifyState(statusStr);
      return phase === "succeeded" || phase === "failed" ? phase : undefined;
    } catch {
      return undefined;
    }
  };

  const finish = async (outcome: DebugOutcome, extraLogs = "") => {
    const elapsedMs = Math.max(0, now() - startedAt);
    let finalOutcome: DebugOutcome = outcome;
    let logSummary = "(log unavailable)";
    const logRes = await opts.getLog(DEBUG_LOG_LIMIT, effectiveExecutionId);
    if (logRes.ok) {
      logSummary = summarizeExecutionLog(logRes.text);
      if (finalOutcome === "stopped") {
        const logTerminal = extractTerminalOutcomeFromLog(logRes.text);
        if (logTerminal) {
          finalOutcome = logTerminal;
        }
      }
    } else if (logRes.disconnected) {
      return {
        outcome: "disconnected" as const,
        statusText: lastStatusText,
        logSummary,
        elapsedMs,
        logs: logs + extraLogs + (logRes.logs || ""),
      };
    } else if (logRes.status === 404) {
      logSummary = "(GET /api/mcp/logs is not on this App build)";
    } else {
      logSummary = `(could not read logs${logRes.status ? `, HTTP ${logRes.status}` : ""})`;
    }

    let screenshot: FailureScreenshot | undefined;
    let screenshotNote: string | undefined;
    if (finalOutcome === "failed" || finalOutcome === "timeout") {
      if (opts.getScreenshot) {
        screenshot = await opts.getScreenshot();
        if (!screenshot) {
          screenshotNote = "Screenshot unavailable; log summary is still below.";
        }
      }
    }

    return {
      outcome: finalOutcome,
      statusText: lastStatusText,
      logSummary,
      screenshot,
      screenshotNote,
      elapsedMs,
      logs: logs + extraLogs,
    };
  };

  if (opts.initialStatusText) {
    const parsed = parseSkillStatus(opts.initialStatusText);
    lastPhase = parsed.phase;
    if (parsed.phase === "running") seenRunning = true;
    if (parsed.phase === "failed") return finish("failed");
    if (parsed.phase === "succeeded") return finish("succeeded");
  }

  do {
    // Cancelled: skip log/screenshot fetches; the client is no longer listening.
    if (opts.signal?.aborted) {
      return {
        outcome: "cancelled",
        statusText: lastStatusText,
        logSummary: "(not fetched: request cancelled)",
        elapsedMs: Math.max(0, now() - startedAt),
        logs,
      };
    }
    if (opts.onProgress && now() - lastProgressAt >= PROGRESS_INTERVAL_MS) {
      lastProgressAt = now();
      opts.onProgress(lastProgressAt - startedAt, opts.timeoutMs, `waiting: ${lastPhase}`);
    }
    const statusRes = await opts.getStatus();
    if (!statusRes.ok) {
      if (statusRes.disconnected) return finish("disconnected", statusRes.logs);
      if (statusRes.status === 404) {
        return finish(
          "error",
          (statusRes.logs || "") +
            "GET /api/mcp/status is not on this App build; started the skill but cannot wait here.\n"
        );
      }
      logs += statusRes.logs || "";
      await sleep(pollIntervalMs);
      continue;
    }

    lastStatusText = statusRes.text;
    const parsed = parseSkillStatus(statusRes.text, effectiveExecutionId);
    lastPhase = parsed.phase;
    if (parsed.phase === "running") seenRunning = true;
    if (parsed.phase === "failed") return finish("failed");
    if (parsed.phase === "succeeded") return finish("succeeded");
    if (seenRunning && parsed.phase === "idle") return finish("stopped");
    if (now() >= deadline) break;
    await sleep(pollIntervalMs);
  } while (now() < deadline);

  if (lastPhase === "running" || seenRunning) return finish("timeout");
  return finish("timeout");
}

export async function startThenWaitForSkill(opts: {
  start: () => Promise<DevicePostResult>;
  getStatus: () => Promise<DeviceGetResult>;
  getLog: (limit: number, executionId?: string) => Promise<DeviceGetResult>;
  getScreenshot?: () => Promise<FailureScreenshot | undefined>;
  timeoutMs: number;
  pollIntervalMs?: number;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
  waitForConfirm?: boolean;
  pendingConfirm?: {
    assetId: string;
    ticket?: string;
    baselineRecentKeys?: ReadonlySet<string>;
    getPending: () => Promise<DeviceGetResult>;
    onResolvedSkillId?: (persistedSkillId: string) => void;
  };
} & WaitControl): Promise<
  | { kind: "waited"; waited: Awaited<ReturnType<typeof waitForSkillTerminal>>; pendingConfirmWaited: boolean; startLogs: string }
  | {
      kind: "start-failed";
      start: DevicePostResult;
      pendingConfirmWaited: boolean;
      cancelled?: boolean;
      pendingDecision?: "REJECTED" | "FAILED";
    }
> {
  const pollIntervalMs = opts.pollIntervalMs ?? DEBUG_POLL_INTERVAL_MS;
  const sleep = opts.sleep ?? defaultSleep;
  const now = opts.now ?? Date.now;
  const deadline = now() + opts.timeoutMs;
  let pendingConfirmWaited = Boolean(opts.waitForConfirm);
  let lastStart: DevicePostResult | undefined;
  let startLogs = "";

  const startedAt = now();
  let lastProgressAt = Number.NEGATIVE_INFINITY;

  // Phase 1 (optional, when device advertises `pending` capability): poll GET /api/mcp/pending
  // so REJECTED/FAILED exits immediately instead of waiting out the full timeout,
  // and CONFIRMED hands off to the retryable /run loop below to absorb disk flush latency.
  if (opts.waitForConfirm && opts.pendingConfirm) {
    const pc = opts.pendingConfirm;
    while (now() < deadline) {
      if (opts.signal?.aborted) {
        return {
          kind: "start-failed",
          start: {
            ok: false,
            status: 0,
            body: "",
            logs: startLogs + "Request cancelled by the client while waiting for phone confirmation.\n",
          },
          pendingConfirmWaited: true,
          cancelled: true,
        };
      }
      const pRes = await pc.getPending();
      if (!pRes.ok) {
        if (pRes.disconnected) {
          return {
            kind: "start-failed",
            start: { ok: false, status: 0, body: "", logs: startLogs + (pRes.logs || ""), disconnected: true },
            pendingConfirmWaited: true,
          };
        }
        if (pRes.status === 404) {
          // Legacy App without /api/mcp/pending: fall back cleanly to retryable /run loop.
          startLogs += "GET /api/mcp/pending returned 404; falling back to retryable /run polling.\n";
          break;
        }
        startLogs += pRes.logs || "";
        await sleep(pollIntervalMs);
        continue;
      }
      const snapshot = parsePendingStatus(pRes.text);
      if (!snapshot) {
        startLogs += "GET /api/mcp/pending returned non-JSON; falling back to retryable /run polling.\n";
        break;
      }
      const matched = matchPendingSnapshot(snapshot, pc.assetId, pc.ticket, pc.baselineRecentKeys);
      if (matched.state === "REJECTED" || matched.state === "FAILED") {
        const verb = matched.state === "REJECTED" ? "rejected by user" : "failed during confirmation";
        startLogs += `Phone confirmation ${matched.state} (${verb}) for ${pc.assetId}.\n`;
        return {
          kind: "start-failed",
          start: {
            ok: false,
            status: 409,
            body: JSON.stringify(matched.item),
            logs: startLogs,
          },
          pendingConfirmWaited: true,
          pendingDecision: matched.state,
        };
      }
      if (matched.state === "CONFIRMED") {
        startLogs += `Phone confirmation CONFIRMED (persistedSkillId=${matched.persistedSkillId}).\n`;
        pc.onResolvedSkillId?.(matched.persistedSkillId);
        break;
      }
      if (opts.onProgress && now() - lastProgressAt >= PROGRESS_INTERVAL_MS) {
        lastProgressAt = now();
        const msg = matched.state === "PENDING" ? matched.summary : "waiting for phone confirmation";
        opts.onProgress(lastProgressAt - startedAt, opts.timeoutMs, msg);
      }
      await sleep(pollIntervalMs);
    }
  }

  while (now() < deadline) {
    if (opts.signal?.aborted) {
      return {
        kind: "start-failed",
        start: {
          ok: false,
          status: 0,
          body: "",
          logs: startLogs + "Request cancelled by the client while waiting for phone confirmation.\n",
        },
        pendingConfirmWaited,
        cancelled: true,
      };
    }
    if (opts.onProgress && pendingConfirmWaited && now() - lastProgressAt >= PROGRESS_INTERVAL_MS) {
      lastProgressAt = now();
      opts.onProgress(lastProgressAt - startedAt, opts.timeoutMs, "waiting for phone confirmation");
    }
    lastStart = await opts.start();
    startLogs += lastStart.logs || "";
    if (lastStart.disconnected) {
      return { kind: "start-failed", start: lastStart, pendingConfirmWaited };
    }
    if (lastStart.ok || isAlreadyRunningFailure(lastStart.status, lastStart.body)) {
      const executionId = extractExecutionId(lastStart.body);
      const waited = await waitForSkillTerminal({
        getStatus: opts.getStatus,
        getLog: opts.getLog,
        getScreenshot: opts.getScreenshot,
        timeoutMs: Math.max(1, deadline - now()),
        pollIntervalMs,
        sleep,
        now,
        initialStatusText: lastStart.body,
        executionId,
        signal: opts.signal,
        onProgress: opts.onProgress
          ? // Report elapsed from the confirm phase start so progress never goes backwards.
            (_elapsed, _total, message) => opts.onProgress!(now() - startedAt, opts.timeoutMs, message)
          : undefined,
      });
      return { kind: "waited", waited, pendingConfirmWaited, startLogs };
    }
    if (opts.waitForConfirm && isRetryableConfirmFailure(lastStart.status, lastStart.body)) {
      pendingConfirmWaited = true;
      await sleep(pollIntervalMs);
      continue;
    }
    return { kind: "start-failed", start: lastStart, pendingConfirmWaited };
  }

  return {
    kind: "start-failed",
    start: lastStart ?? {
      ok: false,
      status: 0,
      body: "",
      logs: startLogs + "Timed out waiting for phone confirmation before run.\n",
    },
    pendingConfirmWaited,
  };
}
