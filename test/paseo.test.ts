import assert from "node:assert/strict";
import { test } from "node:test";
import type {
  PaseoAgent,
  PaseoAgentListOptions,
  PaseoAgentSendOptions,
  PaseoAgentTimelineEvent,
  PaseoAgentTimelineHandle,
  PaseoAgentTimelineRefetchOptions,
  PaseoAgentTimelineSubscription,
  PaseoApi,
  PaseoWorkspace,
  PaseoWorkspaceAgentCreateOptions,
  PaseoWorkspaceListOptions,
} from "@getpaseo/client";
import { PaseoBridge, UnsupportedPaseoOperationError } from "../server/paseo";

function bridge(api: object) {
  return new PaseoBridge(api as PaseoApi);
}

const time = "2026-11-27T20:00:00Z";

function workspace(id: string): PaseoWorkspace {
  return {
    id, name: id, projectId: "project", projectDisplayName: "Project",
    projectRootPath: "/project", workspaceDirectory: `/project/${id}`,
    projectKind: "git", workspaceKind: "worktree", status: "done", activityAt: null,
    archivingAt: null, statusEnteredAt: null, scripts: [],
  };
}

function snapshot(overrides: Partial<PaseoAgent> = {}): PaseoAgent {
  return {
    id: "agent", title: "Agent", workspaceId: "workspace", provider: "codex", model: "model-1",
    cwd: "/project/workspace", status: "idle", lastUserMessageAt: null, createdAt: time, updatedAt: time,
    capabilities: {
      supportsStreaming: true, supportsSessionPersistence: true, supportsDynamicModes: false,
      supportsMcpServers: false, supportsReasoningStream: false, supportsToolInvocations: true,
      supportsRewindConversation: false, supportsRewindFiles: false, supportsRewindBoth: false,
    },
    currentModeId: null, availableModes: [], pendingPermissions: [], persistence: null, labels: {},
    ...overrides,
  };
}

function pageInfo(nextCursor: string | null = null) {
  return { hasMore: nextCursor !== null, nextCursor, prevCursor: null };
}

test("lists every page of workspaces and filters agents by workspace ID", async () => {
  const calls: (string | undefined)[] = [];
  const result = bridge({
    workspaces: {
      list: async (options: PaseoWorkspaceListOptions) => {
        const cursor = options.page?.cursor;
        calls.push(cursor);
        return {
          requestId: "request", entries: [workspace(cursor ? "second" : "first")],
          pageInfo: pageInfo(cursor ? null : "next"),
        };
      },
    },
    agents: {
      list: async (options: PaseoAgentListOptions) => {
        const cursor = options.page?.cursor;
        calls.push(cursor);
        const agent = snapshot(cursor ? { id: "match" } : { id: "other", workspaceId: "elsewhere" });
        return { requestId: "request", entries: [{ agent, project: null }], pageInfo: pageInfo(cursor ? null : "next") };
      },
    },
  });

  assert.deepEqual((await result.workspaces()).map(({ id }) => id), ["first", "second"]);
  assert.deepEqual(await result.agents("workspace"), [{
    id: "match", workspaceId: "workspace", title: "Agent", provider: "codex", model: "model-1", status: "idle",
  }]);
  assert.deepEqual(calls, [undefined, "next", undefined, "next"]);
});

test("discovers provider models for the workspace and forwards creation idempotency", async () => {
  const calls: unknown[] = [];
  const result = bridge({
    workspaces: {
      ref: (id: string) => ({
        refresh: async () => workspace(id),
        agents: {
          create: async (options: PaseoWorkspaceAgentCreateOptions) => {
            calls.push(options);
            return { current: () => snapshot({ workspaceId: id }) };
          },
        },
      }),
    },
    providers: {
      listAvailable: async () => ({ providers: [{ provider: "codex", available: true }] }),
      listModels: async (provider: string, options: { cwd: string }) => {
        calls.push({ provider, ...options });
        return { models: [
          { id: "unselectable", provider, label: "Hidden", isDefault: true, isSelectable: false },
          { id: "model-1", provider, label: "Model 1", isDefault: true },
          { id: "model-2", provider, label: "Model 2" },
        ] };
      },
    },
  });

  assert.deepEqual(await result.providers(), [{ provider: "codex", available: true, error: null }]);
  assert.equal((await result.create("workspace", "codex", "Agent", "telegram:1")).id, "agent");
  await result.create("workspace", "codex/model-2", null, "telegram:2");
  assert.deepEqual(calls, [
    { provider: "codex", cwd: "/project/workspace" },
    { config: { provider: "codex/model-1" }, title: "Agent", idempotencyKey: "telegram:1" },
    { config: { provider: "codex/model-2" }, title: null, idempotencyKey: "telegram:2" },
  ]);
});

test("surfaces provider discovery errors", async () => {
  const result = bridge({ providers: {
    listAvailable: async () => ({ error: "Catalog unavailable", providers: [] }),
    listModels: async () => ({ error: "Provider failed" }),
  } });
  await assert.rejects(result.providers(), /Catalog unavailable/);
  await assert.rejects(result.models("codex"), /Provider failed/);
});

test("stop uses handle cancellation when the running Paseo build exposes it", async () => {
  const canceled: string[] = [];
  const result = bridge({
    agents: { ref: (id: string) => ({ cancel: async () => { canceled.push(id); } }) },
  });
  assert.equal(await result.stop("agent"), "canceled");
  assert.deepEqual(canceled, ["agent"]);
});

test("stop reports unsupported without the optional cancellation API", async () => {
  const result = bridge({ agents: { ref: () => ({}) } });
  assert.equal(await result.stop("agent"), "unsupported");
});

test("uses human send options and preserves message IDs, attachments, and delivery modes", async () => {
  const calls: unknown[] = [];
  const result = bridge({
    agents: { ref: (id: string) => ({
      send: async (text: string, options: PaseoAgentSendOptions) => calls.push({ id, text, options }),
    }) },
  });
  const image = { type: "image", mimeType: "image/png", data: "aW1hZ2U=" } as const;
  const doc = { type: "text", mimeType: "text/plain", title: "notes.txt", text: "notes" } as const;

  await result.send("agent", "hello", "steer", "telegram:10", [image, doc]);
  await result.send("agent", "restart the turn", "interrupt", "telegram:11");
  await assert.rejects(result.send("agent", "hello", "queue", "telegram:12"), UnsupportedPaseoOperationError);
  await assert.rejects(result.send("agent", "hello", "steer", " "), /client message ID/);
  assert.equal(await result.stop("agent"), "unsupported");
  assert.equal(result.canQueue(), false);
  assert.deepEqual(calls, [
    {
      id: "agent", text: "hello", options: {
        activeTurnBehavior: "steer", messageId: "telegram:10",
        images: [{ mimeType: "image/png", data: "aW1hZ2U=" }], attachments: [doc],
      },
    },
    { id: "agent", text: "restart the turn", options: { activeTurnBehavior: "interrupt", messageId: "telegram:11" } },
  ]);
});

test("refreshes status and validates all option values before submitting a patch", async () => {
  const calls: unknown[] = [];
  const agent = snapshot({
    status: "running", activeTurn: { startedAt: time, turnId: "turn" }, currentModeId: "default",
    controls: [
      { type: "toggle", key: "fast_mode", label: "Fast", defaultValue: true },
      { type: "select", key: "service_tier", label: "Service tier", choices: [{ value: "default", label: "Default" }] },
    ],
    options: { fast_mode: false, service_tier: "default", hidden: { token: "hidden" } },
    pendingPermissions: [{ id: "tool", provider: "codex", kind: "tool", name: "shell", input: { private: true } }],
  });
  const result = bridge({ agents: { ref: (id: string) => ({
    id,
    refresh: async () => id === agent.id ? { agent } : null,
    setOptions: async (patch: Record<string, unknown>) => calls.push(patch),
  }) } });

  const status = await result.status("agent");
  assert.equal(status?.activeTurnId, "turn");
  assert.equal(status?.modeId, "default");
  assert.deepEqual(status?.optionControls.map(({ key, value }) => [key, value]), [
    ["fast_mode", false], ["service_tier", "default"],
  ]);
  assert.deepEqual(status?.pendingPermissions, [{ id: "tool", name: "shell", kind: "tool", title: null, description: null }]);
  assert.equal(await result.status("missing"), null);
  await assert.rejects(result.setOptions("agent", { fast_mode: true, model: "model-2" }), UnsupportedPaseoOperationError);
  await assert.rejects(result.setOptions("agent", { service_tier: "unsupported" }), /Invalid value/);
  await assert.rejects(result.setOptions("agent", { fast_mode: "true" }), /Invalid value/);
  await result.setOptions("agent", { fast_mode: null, service_tier: "default" });
  assert.deepEqual(calls, [{ fast_mode: null, service_tier: "default" }]);
});

test("submits only an unambiguous decision for a pending permission", async () => {
  const calls: unknown[] = [];
  const agent = snapshot({ pendingPermissions: [
    { id: "tool", provider: "codex", kind: "tool", name: "shell" },
    { id: "question", provider: "codex", kind: "question", name: "ask" },
    { id: "plan", provider: "codex", kind: "plan", name: "plan", actions: [
      { id: "go", label: "Implement", behavior: "allow" },
      { id: "resume", label: "Implement in fresh context", behavior: "allow" },
      { id: "decline", label: "Decline", behavior: "deny" },
    ] },
  ] });
  const result = bridge({ agents: { ref: () => ({
    refresh: async () => ({ agent }),
    respondToPermission: async (decision: unknown) => calls.push(decision),
  }) } });

  await result.permission("agent", "tool", true);
  await result.permission("agent", "plan", false);
  await assert.rejects(result.permission("agent", "plan", true), UnsupportedPaseoOperationError);
  await assert.rejects(result.permission("agent", "question", true), UnsupportedPaseoOperationError);
  await assert.rejects(result.permission("agent", "resolved", true), /no longer pending/);
  assert.deepEqual(calls, [
    { requestId: "tool", response: { behavior: "allow" } },
    { requestId: "plan", response: { behavior: "deny", selectedActionId: "decline" } },
  ]);
});

type TimelinePage = Awaited<ReturnType<PaseoAgentTimelineHandle["refetch"]>>;
type TimelineEntry = TimelinePage["entries"][number];

function row(seq: number, item: TimelineEntry["item"], turnId?: string): TimelineEntry {
  return {
    provider: "codex", item, turnId, timestamp: time, seqStart: seq, seqEnd: seq,
    sourceSeqRanges: [{ startSeq: seq, endSeq: seq }], collapsed: [],
  };
}

function timelinePage(entries: TimelineEntry[], hasOlder = false, epoch = "epoch"): TimelinePage {
  const first = entries.at(0);
  const last = entries.at(-1);
  return {
    requestId: "request", agentId: "agent", agent: null, direction: "tail", projection: "projected",
    epoch, reset: false, staleCursor: false, gap: false, hasOlder, hasNewer: false, error: null, entries,
    startCursor: first ? { epoch, seq: first.seqStart } : null,
    endCursor: last ? { epoch, seq: last.seqEnd } : null,
    window: { minSeq: 0, maxSeq: 20, nextSeq: 21 },
  };
}

test("reads a prior turn across pages and returns assistant text only", async () => {
  const pages = [
    timelinePage([
      row(7, { type: "assistant_message", text: "Target second." }, "target"),
      row(8, { type: "user_message", text: "New input" }, "latest"),
      row(9, { type: "assistant_message", text: "Latest." }, "latest"),
    ], true),
    timelinePage([
      row(1, { type: "assistant_message", text: "Old reply" }, "old"),
      row(2, { type: "user_message", text: "Input" }, "target"),
      row(3, { type: "assistant_message", text: "Target first." }, "target"),
      row(4, { type: "reasoning", text: "Hidden reasoning" }, "target"),
      row(5, { type: "tool_call", callId: "call", name: "tool", detail: { type: "plan", text: "Tool text" }, status: "running", error: null }, "target"),
      row(6, { type: "notification", level: "info", message: "Do not forward" }, "target"),
    ]),
  ];
  const calls: PaseoAgentTimelineRefetchOptions[] = [];
  const result = bridge({ agents: { ref: () => ({ timeline: {
    refetch: async (options: PaseoAgentTimelineRefetchOptions) => {
      calls.push(options);
      return pages[options.cursor ? 1 : 0];
    },
  } }) } });

  assert.equal(await result.output("agent", "target"), "Target first.\n\nTarget second.");
  assert.deepEqual(calls.map(({ direction, cursor, projection, wholeTurns }) => [direction, cursor, projection, wholeTurns]), [
    ["tail", undefined, "projected", true],
    ["before", { seq: 7, epoch: "epoch" }, "projected", true],
  ]);
  assert.equal(await result.output("agent"), "Latest.");
  assert.equal(await result.output("agent", "missing"), "");
});

test("bounds legacy output by the latest user prompt", async () => {
  const recent = timelinePage([
    row(1, { type: "assistant_message", text: "Old reply" }),
    row(2, { type: "user_message", text: "New prompt" }),
    row(3, { type: "reasoning", text: "hidden" }),
    row(4, { type: "assistant_message", text: "Current reply" }),
  ]);
  const result = bridge({ agents: { ref: () => ({ timeline: { refetch: async () => recent } }) } });
  assert.equal(await result.output("agent"), "Current reply");
  assert.equal(await result.output("agent", "unmatched"), "");
});

test("rejects history that changes epoch between pages", async () => {
  const result = bridge({ agents: { ref: () => ({ timeline: {
    refetch: async ({ cursor }: PaseoAgentTimelineRefetchOptions) => cursor
      ? timelinePage([], false, "replacement")
      : timelinePage([row(2, { type: "assistant_message", text: "Old history" }, "other")], true),
  } }) } });
  await assert.rejects(result.output("agent", "target"), /timeline changed/);
});

test("observes assistant deltas and exposes subscription readiness and cleanup", async () => {
  let listener: ((update: PaseoAgentTimelineEvent) => void) | undefined;
  const release = () => { listener = undefined; };
  const subscription: PaseoAgentTimelineSubscription = Object.assign(release, {
    ready: Promise.resolve(), release: async () => release(), subscriptionId: "subscription",
  });
  const result = bridge({ agents: { ref: () => ({ timeline: {
    subscribe: (handler: typeof listener) => {
      listener = handler;
      return subscription;
    },
  } }) } });
  const text: unknown[] = [];
  const errors: string[] = [];
  const observation = result.observe("agent", (delta, turn) => text.push([delta, turn]), (error) => errors.push(error.message));
  await observation.ready;
  const emit = (event: PaseoAgentTimelineEvent) => listener?.(event);
  emit({ agentId: "agent", timestamp: time, event: {
    type: "timeline", provider: "codex", turnId: "turn", item: { type: "reasoning", text: "hidden" },
  } });
  emit({ agentId: "agent", timestamp: time, event: {
    type: "timeline", provider: "codex", turnId: "turn", item: { type: "assistant_message", text: "Hello" },
  } });
  emit({ agentId: "agent", subscriptionId: "subscription", event: { type: "subscription_restored" } });
  assert.deepEqual(text, [["Hello", "turn"]]);
  assert.match(errors[0], /reconnected/);
  await observation.release();
  assert.equal(listener, undefined);
});
