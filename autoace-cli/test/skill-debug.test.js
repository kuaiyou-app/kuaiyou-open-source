const { test } = require("node:test");
const assert = require("node:assert/strict");
const {
  PHONE_CONFIRM_NOTICE,
  asBool,
  bodyIndicatesAppliedImmediately,
  bodyIndicatesPendingConfirm,
  extractExecutionId,
  formatDebugLoopText,
  isAlreadyRunningFailure,
  isRetryableConfirmFailure,
  matchPendingSnapshot,
  parseDeployResponse,
  parsePendingStatus,
  parseSkillStatus,
  recentPendingItemKey,
  resolveWaitTimeoutMs,
  startThenWaitForSkill,
  summarizeExecutionLog,
  waitForSkillTerminal,
} = require("../build/skill-debug.js");

test("parseSkillStatus reads running / success flags", () => {
  assert.equal(parseSkillStatus(JSON.stringify({ running: true })).phase, "running");
  assert.equal(parseSkillStatus(JSON.stringify({ running: false, success: true })).phase, "succeeded");
  assert.equal(
    parseSkillStatus(JSON.stringify({ running: false, success: false, errorMessage: "missed" })).phase,
    "failed"
  );
  assert.equal(parseSkillStatus(JSON.stringify({ running: false, success: false })).reason, undefined);
});

test("parseSkillStatus reads nested execution state and envelope status=ok", () => {
  assert.equal(parseSkillStatus(JSON.stringify({ status: "ok", running: true })).phase, "running");
  assert.equal(
    parseSkillStatus(JSON.stringify({ lastExecution: { state: "FAILED", error: "gone" } })).phase,
    "failed"
  );
  assert.equal(parseSkillStatus(JSON.stringify({ execution: { state: "COMPLETED" } })).phase, "succeeded");
  assert.equal(
    parseSkillStatus(JSON.stringify({ pendingConfirm: true, running: false })).phase,
    "idle"
  );
});

test("resolveWaitTimeoutMs clamps and rejects junk", () => {
  assert.equal(resolveWaitTimeoutMs(undefined), 90_000);
  assert.equal(resolveWaitTimeoutMs(5000), 5000);
  assert.throws(() => resolveWaitTimeoutMs(12.5), /integer/);
  assert.throws(() => resolveWaitTimeoutMs(50), /between/);
  assert.throws(() => resolveWaitTimeoutMs(200_000), /between/);
});

test("asBool only accepts true/false-like values", () => {
  assert.equal(asBool(true), true);
  assert.equal(asBool("true"), true);
  assert.equal(asBool(false), false);
  assert.equal(asBool("yes"), undefined);
});

test("pending-confirm and already-running heuristics", () => {
  assert.equal(bodyIndicatesPendingConfirm(JSON.stringify({ pendingConfirm: true })), true);
  assert.equal(bodyIndicatesPendingConfirm(JSON.stringify({ ok: true })), false);
  assert.equal(isAlreadyRunningFailure(409, "skill is already running"), true);
  assert.equal(isRetryableConfirmFailure(404, ""), true);
  assert.equal(isRetryableConfirmFailure(409, "pendingConfirm=true 未确认"), true);
  assert.equal(isRetryableConfirmFailure(409, "already running"), false);
  assert.equal(isRetryableConfirmFailure(401, "pendingConfirm"), false);
});

test("summarizeExecutionLog keeps the tail", () => {
  assert.equal(summarizeExecutionLog("   "), "(no log lines)");
  assert.equal(summarizeExecutionLog("abc"), "abc");
  assert.equal(summarizeExecutionLog("x".repeat(50), 10), "x".repeat(10));
});

test("waitForSkillTerminal returns succeeded after running", async () => {
  const statuses = [
    JSON.stringify({ running: true }),
    JSON.stringify({ running: false, success: true }),
  ];
  const result = await waitForSkillTerminal({
    getStatus: async () => ({ ok: true, text: statuses.shift() }),
    getLog: async () => ({ ok: true, text: "goal g1 done" }),
    timeoutMs: 1000,
    pollIntervalMs: 0,
    sleep: async () => {},
  });
  assert.equal(result.outcome, "succeeded");
  assert.equal(result.logSummary, "goal g1 done");
  assert.equal(result.screenshot, undefined);
});

test("waitForSkillTerminal attaches screenshot on failure", async () => {
  const result = await waitForSkillTerminal({
    getStatus: async () => ({
      ok: true,
      text: JSON.stringify({ running: false, success: false, error: "no node" }),
    }),
    getLog: async () => ({ ok: true, text: "ERROR tap missed" }),
    getScreenshot: async () => ({ data: "aaa", mimeType: "image/png" }),
    timeoutMs: 1000,
    pollIntervalMs: 0,
    sleep: async () => {},
  });
  assert.equal(result.outcome, "failed");
  assert.deepEqual(result.screenshot, { data: "aaa", mimeType: "image/png" });
  assert.match(result.logSummary, /tap missed/);
});

test("waitForSkillTerminal times out while still running", async () => {
  let now = 0;
  const result = await waitForSkillTerminal({
    getStatus: async () => ({ ok: true, text: JSON.stringify({ running: true }) }),
    getLog: async () => ({ ok: true, text: "still going" }),
    timeoutMs: 5,
    pollIntervalMs: 5,
    sleep: async (ms) => {
      now += ms;
    },
    now: () => now,
  });
  assert.equal(result.outcome, "timeout");
});

test("startThenWaitForSkill retries confirm failures then waits", async () => {
  let starts = 0;
  const statuses = [JSON.stringify({ running: true }), JSON.stringify({ state: "COMPLETED" })];
  const result = await startThenWaitForSkill({
    start: async () => {
      starts += 1;
      if (starts === 1) {
        return { ok: false, status: 404, body: "not confirmed", logs: "run 404\n" };
      }
      return { ok: true, status: 200, body: JSON.stringify({ started: true }), logs: "run 200\n" };
    },
    getStatus: async () => ({ ok: true, text: statuses.shift() || JSON.stringify({ state: "COMPLETED" }) }),
    getLog: async () => ({ ok: true, text: "done" }),
    timeoutMs: 1000,
    pollIntervalMs: 0,
    sleep: async () => {},
    waitForConfirm: true,
  });
  assert.equal(result.kind, "waited");
  assert.equal(result.pendingConfirmWaited, true);
  assert.equal(result.waited.outcome, "succeeded");
  assert.equal(starts, 2);
});

test("waitForSkillTerminal stops polling when the request is cancelled", async () => {
  const controller = new AbortController();
  let polls = 0;
  let logFetches = 0;
  const result = await waitForSkillTerminal({
    getStatus: async () => {
      polls += 1;
      if (polls === 2) controller.abort();
      return { ok: true, text: JSON.stringify({ running: true }) };
    },
    getLog: async () => {
      logFetches += 1;
      return { ok: true, text: "" };
    },
    timeoutMs: 60_000,
    pollIntervalMs: 0,
    sleep: async () => {},
    signal: controller.signal,
  });
  assert.equal(result.outcome, "cancelled");
  assert.equal(polls, 2);
  assert.equal(logFetches, 0);
});

test("startThenWaitForSkill honours cancel while waiting for phone confirmation", async () => {
  const controller = new AbortController();
  let starts = 0;
  const result = await startThenWaitForSkill({
    start: async () => {
      starts += 1;
      if (starts === 3) controller.abort();
      return { ok: false, status: 409, body: "pendingConfirm", logs: "" };
    },
    getStatus: async () => ({ ok: true, text: "{}" }),
    getLog: async () => ({ ok: true, text: "" }),
    timeoutMs: 60_000,
    pollIntervalMs: 0,
    sleep: async () => {},
    waitForConfirm: true,
    signal: controller.signal,
  });
  assert.equal(result.kind, "start-failed");
  assert.equal(result.cancelled, true);
  assert.equal(starts, 3);
});

test("waitForSkillTerminal reports throttled progress while running", async () => {
  let now = 0;
  const progress = [];
  const result = await waitForSkillTerminal({
    getStatus: async () => ({ ok: true, text: JSON.stringify({ running: true }) }),
    getLog: async () => ({ ok: true, text: "" }),
    timeoutMs: 10_000,
    pollIntervalMs: 400,
    sleep: async (ms) => {
      now += ms;
    },
    now: () => now,
    onProgress: (elapsedMs, totalMs, message) => progress.push({ elapsedMs, totalMs, message }),
  });
  assert.equal(result.outcome, "timeout");
  // 10s of 400ms polls, throttled to one notification per 2s.
  assert.ok(progress.length >= 4 && progress.length <= 6, `got ${progress.length}`);
  assert.ok(progress.every((p) => p.totalMs === 10_000));
  for (let i = 1; i < progress.length; i++) {
    assert.ok(progress[i].elapsedMs > progress[i - 1].elapsedMs);
  }
});

test("formatDebugLoopText is honest about phone confirmation", () => {
  const text = formatDebugLoopText({
    skillId: "open_wechat",
    outcome: "failed",
    elapsedMs: 1200,
    logSummary: "missed 签到",
    screenshotAttached: true,
    pendingConfirmWaited: true,
  });
  assert.match(text, /finished: failed/);
  assert.match(text, /不能跳过 App 确认框/);
  assert.match(text, /no developer-mode auto-confirm/);
  assert.match(text, /screenshot of the phone/);
  assert.ok(text.includes(PHONE_CONFIRM_NOTICE.split("\n")[0]));
  assert.doesNotMatch(text, /already skipped|免确认已生效/);
});

test("bodyIndicatesAppliedImmediately detects 3.0.0 hot-reload responses only", () => {
  assert.equal(
    bodyIndicatesAppliedImmediately(JSON.stringify({ status: "ok", pendingConfirm: false, applied: true })),
    true
  );
  assert.equal(
    bodyIndicatesAppliedImmediately(JSON.stringify({ status: "ok", pendingConfirm: true, applied: false })),
    false
  );
  assert.equal(
    bodyIndicatesAppliedImmediately(JSON.stringify({ status: "ok", pendingConfirm: false })),
    false
  );
  assert.equal(bodyIndicatesAppliedImmediately("not json"), false);
});

test("parseSkillStatus handles completedImmediately and executionStatus without polling timeout", () => {
  assert.equal(
    parseSkillStatus(
      JSON.stringify({
        status: "ok",
        running: false,
        completedImmediately: true,
        executionStatus: "completed",
      })
    ).phase,
    "succeeded"
  );
  const failed = parseSkillStatus(
    JSON.stringify({
      status: "ok",
      running: false,
      completedImmediately: true,
      executionStatus: "failed",
      executionMessage: "button missing",
    })
  );
  assert.equal(failed.phase, "failed");
  assert.equal(failed.reason, "button missing");
  assert.equal(
    parseSkillStatus(JSON.stringify({ status: "ok", running: false, completedImmediately: true })).phase,
    "succeeded"
  );
});

test("parseDeployResponse resolves resp.skillId ?? resp.assignedSkillId ?? req.skillId and pendingTicket", () => {
  const remapped = parseDeployResponse(
    JSON.stringify({
      status: "ok",
      skillId: "mcp_builtin_5_abcd",
      assignedSkillId: "mcp_builtin_5_abcd",
      requestedSkillId: "builtin_5",
      idRemapped: true,
      pendingConfirm: true,
      pendingTicket: "ticket-99",
      notice: "已自动重映射",
    }),
    "builtin_5"
  );
  assert.equal(remapped.effectiveSkillId, "mcp_builtin_5_abcd");
  assert.equal(remapped.idRemapped, true);
  assert.equal(remapped.pendingTicket, "ticket-99");
  assert.equal(remapped.appliedImmediately, false);

  const assignedOnly = parseDeployResponse(
    JSON.stringify({ status: "ok", assignedSkillId: "mcp_alt_1", pendingConfirm: true }),
    "orig_1"
  );
  assert.equal(assignedOnly.effectiveSkillId, "mcp_alt_1");
  assert.equal(assignedOnly.idRemapped, true);
});

test("startThenWaitForSkill exits immediately on REJECTED/FAILED, retries /run after CONFIRMED, and passes executionId to getLog", async () => {
  // 1) REJECTED exits immediately without calling start()
  let startCalls = 0;
  const rejected = await startThenWaitForSkill({
    start: async () => {
      startCalls += 1;
      return { ok: true, status: 200, body: "{}", logs: "" };
    },
    getStatus: async () => ({ ok: true, text: "{}" }),
    getLog: async () => ({ ok: true, text: "" }),
    timeoutMs: 60_000,
    pollIntervalMs: 0,
    sleep: async () => {},
    waitForConfirm: true,
    pendingConfirm: {
      assetId: "s_repeat",
      ticket: "t-2",
      getPending: async () => ({
        ok: true,
        text: JSON.stringify({
          status: "ok",
          queueLength: 0,
          pending: null,
          recent: [
            { ticket: "t-1", assetId: "s_repeat", status: "CONFIRMED", persistedSkillId: "s_repeat" },
            { ticket: "t-2", assetId: "s_repeat", status: "REJECTED" },
          ],
        }),
      }),
    },
  });
  assert.equal(rejected.kind, "start-failed");
  assert.equal(rejected.pendingDecision, "REJECTED");
  assert.equal(startCalls, 0);

  // 2) FAILED also exits immediately
  const failedConfirm = await startThenWaitForSkill({
    start: async () => ({ ok: true, status: 200, body: "{}", logs: "" }),
    getStatus: async () => ({ ok: true, text: "{}" }),
    getLog: async () => ({ ok: true, text: "" }),
    timeoutMs: 60_000,
    pollIntervalMs: 0,
    sleep: async () => {},
    waitForConfirm: true,
    pendingConfirm: {
      assetId: "s_fail",
      ticket: "t-fail",
      getPending: async () => ({
        ok: true,
        text: JSON.stringify({
          status: "ok",
          queueLength: 0,
          pending: null,
          recent: [{ ticket: "t-fail", assetId: "s_fail", status: "FAILED" }],
        }),
      }),
    },
  });
  assert.equal(failedConfirm.kind, "start-failed");
  assert.equal(failedConfirm.pendingDecision, "FAILED");

  // 3) Same skillId pushed 3rd time (after prior t-1 REJECTED) matches ONLY t-3 CONFIRMED,
  //    updates persistedSkillId, absorbs a 404 disk flush delay via retryable /run,
  //    completes immediately on fast skill, and scopes getLog with executionId!
  const pendingResponses = [
    JSON.stringify({
      status: "ok",
      queueLength: 1,
      pending: { ticket: "t-3", assetId: "s_repeat", securityWarningReason: "PACKAGE_CHANGED" },
      recent: [{ ticket: "t-1", assetId: "s_repeat", status: "REJECTED" }],
    }),
    JSON.stringify({
      status: "ok",
      queueLength: 0,
      pending: null,
      recent: [
        { ticket: "t-3", assetId: "s_repeat", status: "CONFIRMED", persistedSkillId: "s_repeat_persisted" },
        { ticket: "t-1", assetId: "s_repeat", status: "REJECTED" },
      ],
    }),
  ];
  let resolvedId = "";
  let runAttempts = 0;
  let loggedExecId = "";
  const progressMsgs = [];
  let now = 0;
  const confirmed = await startThenWaitForSkill({
    start: async () => {
      runAttempts += 1;
      if (runAttempts === 1) {
        return { ok: false, status: 404, body: "disk flush lag", logs: "" };
      }
      return {
        ok: true,
        status: 200,
        body: JSON.stringify({
          status: "ok",
          skillId: resolvedId,
          running: false,
          completedImmediately: true,
          executionStatus: "completed",
          executionId: "exec_fast_99",
        }),
        logs: "",
      };
    },
    getStatus: async () => {
      throw new Error("should not poll /status after completedImmediately=true");
    },
    getLog: async (_limit, executionId) => {
      loggedExecId = executionId || "";
      return { ok: true, text: "fast step ok" };
    },
    timeoutMs: 10_000,
    pollIntervalMs: 100,
    sleep: async (ms) => {
      now += ms;
    },
    now: () => now,
    onProgress: (_e, _t, msg) => progressMsgs.push(msg),
    waitForConfirm: true,
    pendingConfirm: {
      assetId: "s_repeat",
      ticket: "t-3",
      getPending: async () => ({ ok: true, text: pendingResponses.shift() }),
      onResolvedSkillId: (id) => {
        resolvedId = id;
      },
    },
  });
  assert.equal(confirmed.kind, "waited");
  assert.equal(confirmed.waited.outcome, "succeeded");
  assert.equal(resolvedId, "s_repeat_persisted");
  assert.equal(runAttempts, 2, "must still retry /run after CONFIRMED to absorb disk flush delay");
  assert.equal(loggedExecId, "exec_fast_99");
  assert.ok(progressMsgs.some((m) => m.includes("PACKAGE_CHANGED")), `got ${progressMsgs}`);
});

test("startThenWaitForSkill degrades gracefully on plain-text 404 from /api/mcp/pending and supports baseline diff without ticket", async () => {
  // Plain-text 404 fallback
  let starts = 0;
  const fallback = await startThenWaitForSkill({
    start: async () => {
      starts += 1;
      return {
        ok: true,
        status: 200,
        body: JSON.stringify({ status: "ok", running: false, completedImmediately: true, executionStatus: "completed" }),
        logs: "",
      };
    },
    getStatus: async () => ({ ok: true, text: "{}" }),
    getLog: async () => ({ ok: true, text: "ok" }),
    timeoutMs: 5_000,
    pollIntervalMs: 0,
    sleep: async () => {},
    waitForConfirm: true,
    pendingConfirm: {
      assetId: "legacy_s",
      getPending: async () => ({ ok: false, status: 404, logs: "HTTP 404 Not Found" }),
    },
  });
  assert.equal(fallback.kind, "waited");
  assert.equal(fallback.waited.outcome, "succeeded");
  assert.equal(starts, 1);

  // Baseline diff without ticket ignores prior REJECTED entry
  const oldItem = { assetId: "s1", status: "REJECTED", updatedAt: 100 };
  const baseline = new Set([recentPendingItemKey(oldItem)]);
  const snap1 = parsePendingStatus(JSON.stringify({ queueLength: 1, pending: { assetId: "s1" }, recent: [oldItem] }));
  assert.equal(matchPendingSnapshot(snap1, "s1", undefined, baseline).state, "PENDING");
  const snap2 = parsePendingStatus(
    JSON.stringify({
      queueLength: 0,
      pending: null,
      recent: [{ assetId: "s1", status: "CONFIRMED", updatedAt: 200, persistedSkillId: "s1" }, oldItem],
    })
  );
  const res2 = matchPendingSnapshot(snap2, "s1", undefined, baseline);
  assert.equal(res2.state, "CONFIRMED");
  assert.equal(extractExecutionId(JSON.stringify({ executionId: "e_1" })), "e_1");

  // Without pendingTicket AND without baselineRecentKeys, MUST NOT falsely match stale REJECTED in recent[]
  const noBaselineRes = matchPendingSnapshot(snap1, "s1", undefined, undefined);
  assert.equal(noBaselineRes.state, "PENDING");
});

test("waitForSkillTerminal upgrades ambiguous stopped outcome using executionId-scoped /logs executionStatus (including failure screenshot)", async () => {
  // 1) Skill fails after running -> /status returns running:false without state/success -> /logs has executionStatus: "failed"
  let screenshotCalls = 0;
  const failedRes = await waitForSkillTerminal({
    initialStatusText: JSON.stringify({ status: "ok", running: true, executionId: "exec_fail_42" }),
    getStatus: async () => ({ ok: true, text: JSON.stringify({ running: false }) }),
    getLog: async (_limit, executionId) => {
      assert.equal(executionId, "exec_fail_42");
      return {
        ok: true,
        text: JSON.stringify({
          skillId: "s_fail",
          executionId: "exec_fail_42",
          executionStatus: "failed",
          executionMessage: "button not found",
          lines: ["step 1 failed"],
        }),
      };
    },
    getScreenshot: async () => {
      screenshotCalls += 1;
      return { data: "ZmFpbA==", mimeType: "image/jpeg" };
    },
    timeoutMs: 5_000,
    pollIntervalMs: 0,
    sleep: async () => {},
  });
  assert.equal(failedRes.outcome, "failed");
  assert.equal(screenshotCalls, 1, "upgraded failed outcome must attach failure screenshot");
  assert.deepEqual(failedRes.screenshot, { data: "ZmFpbA==", mimeType: "image/jpeg" });

  // 2) Fast skill completes right after markAccepted -> /status returns running:false -> /logs has executionStatus: "completed"
  const okRes = await waitForSkillTerminal({
    initialStatusText: JSON.stringify({ status: "ok", running: true, executionId: "exec_ok_7" }),
    getStatus: async () => ({ ok: true, text: JSON.stringify({ running: false }) }),
    getLog: async () => ({
      ok: true,
      text: JSON.stringify({
        skillId: "s_ok",
        executionId: "exec_ok_7",
        executionStatus: "completed",
        lines: ["done"],
      }),
    }),
    timeoutMs: 5_000,
    pollIntervalMs: 0,
    sleep: async () => {},
  });
  assert.equal(okRes.outcome, "succeeded");

  // 3) Mismatched executionId in /logs must NOT override outcome
  const mismatchRes = await waitForSkillTerminal({
    initialStatusText: JSON.stringify({ status: "ok", running: true, executionId: "exec_mine" }),
    getStatus: async () => ({ ok: true, text: JSON.stringify({ running: false }) }),
    getLog: async () => ({
      ok: true,
      text: JSON.stringify({
        skillId: "s_other",
        executionId: "exec_someone_else",
        executionStatus: "failed",
      }),
    }),
    timeoutMs: 5_000,
    pollIntervalMs: 0,
    sleep: async () => {},
  });
  assert.equal(mismatchRes.outcome, "stopped");

  // 4) parseSkillStatus recognizes executionStatus="rejected" as failed
  assert.equal(
    parseSkillStatus(JSON.stringify({ status: "ok", running: false, completedImmediately: true, executionStatus: "rejected" })).phase,
    "failed"
  );

  // 5) GATE-01: /logs without executionId must NOT upgrade stopped when effectiveExecutionId is known
  const missingExecLogRes = await waitForSkillTerminal({
    initialStatusText: JSON.stringify({ status: "ok", running: true, executionId: "exec_expected_1" }),
    getStatus: async () => ({ ok: true, text: JSON.stringify({ running: false }) }),
    getLog: async () => ({
      ok: true,
      text: JSON.stringify({
        skillId: "s_other",
        executionStatus: "failed",
      }),
    }),
    timeoutMs: 5_000,
    pollIntervalMs: 0,
    sleep: async () => {},
  });
  assert.equal(missingExecLogRes.outcome, "stopped");

  // 6) GATE-02: stale lastExecution with mismatched/missing executionId is ignored during wait loop
  assert.equal(
    parseSkillStatus(
      JSON.stringify({
        running: false,
        lastExecution: { executionId: "exec_old", state: "failed", success: false },
      }),
      "exec_new"
    ).phase,
    "idle"
  );
  assert.equal(
    parseSkillStatus(
      JSON.stringify({
        running: false,
        lastExecution: { state: "failed", success: false },
      }),
      "exec_new"
    ).phase,
    "idle"
  );
  assert.equal(
    parseSkillStatus(
      JSON.stringify({
        running: false,
        lastExecution: { executionId: "exec_new", state: "completed", success: true },
      }),
      "exec_new"
    ).phase,
    "succeeded"
  );
});
