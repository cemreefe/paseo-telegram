import test from "node:test";
import assert from "node:assert/strict";
import { TelegramController, type Binding, type ControllerBridge, type ControllerStore, type ControllerTransport, type PendingMessage, type Action } from "../server/controller";

function fixture() {
  const bindings = new Map<string, Binding>([["123:0", { chatId: 123, userId: 123, agentId: "a", workspaceId: "w" }]]);
  const pending: PendingMessage[] = [];
  const claimed = new Set<string>();
  const tokens = new Map<string, { scope: unknown; action: Action }>();
  const sent: string[] = [];
  const prompts: { agent: string; text: string; mode: string }[] = [];
  let status = "running";
  const store: ControllerStore = {
    binding: key => bindings.get(key), bindings: () => [...bindings],
    bind: async (key, value) => { if (value) bindings.set(key, value); else bindings.delete(key); },
    issue: async (scope, action) => { const token = `t${tokens.size}`; tokens.set(token, { scope, action }); return token; },
    consume: async (token, scope) => { const value = tokens.get(token); if (!value || !["userId", "chatId", "threadId", "messageId"].every(key => (value.scope as Record<string, unknown>)[key] === (scope as unknown as Record<string, unknown>)[key])) return; tokens.delete(token); return value?.action; },
    enqueue: async value => { if (!pending.some(item => item.id === value.id)) pending.push(value); },
    pending: () => structuredClone(pending),
    updatePending: async (id, state, expected) => { const index = pending.findIndex(item => item.id === id); if (index < 0 || (expected && pending[index].state !== expected)) return false; if (state === "remove") pending.splice(index, 1); else pending[index].state = state; return true; },
    claim: async key => { if (claimed.has(key)) return false; claimed.add(key); return true; },
  };
  const telegram: ControllerTransport = {
    send: async (_chat, text) => { sent.push(text); return sent.length; }, edit: async () => {}, answer: async () => {}, attachment: async () => undefined,
  };
  const bridge: ControllerBridge = {
    workspaces: async () => [{ id: "w", name: "Workspace" }], agents: async () => [{ id: "a", title: "Agent", workspaceId: "w", status }],
    create: async () => ({ id: "b" }), providers: async () => [], models: async () => [],
    send: async (agent, text, mode) => { prompts.push({ agent, text, mode }); status = "running"; },
    stop: async () => "unsupported" as const,
    status: async () => ({ id: "a", title: "Agent", status, archivedAt: null, pendingPermissions: [] }),
    permission: async () => {}, output: async () => "Finished output",
  };
  const config = { allowedUserIds: ["123"], allowedChatIds: [], allowGroups: false, defaultSendMode: "queue" as const, defaultProvider: "codex/model" };
  const controller = new TelegramController(config, store, telegram, bridge);
  const message = (text: string, update_id = 1, user = 123) => ({ update_id, message: { message_id: update_id, chat: { id: 123, type: "private" }, from: { id: user }, text } });
  return { controller, config, store, bridge, telegram, message, bindings, pending, sent, prompts, tokens, setStatus: (value: string) => { status = value; } };
}

test("unauthorized updates and anonymous group senders cannot send prompts", async () => {
  const f = fixture();
  await f.controller.handle(f.message("evil", 1, 999));
  await f.controller.handle({ ...f.message("evil"), message: { ...f.message("evil").message, sender_chat: { id: 123 } } });
  assert.equal(f.prompts.length, 0);
  assert.equal(f.pending.length, 0);
});
test("queued work stays bound to original agent after route changes", async () => {
  const f = fixture();
  await f.controller.handle(f.message("hello"));
  assert.equal(f.pending.length, 1);
  await f.store.bind("123:0", { chatId: 123, userId: 123, agentId: "b" });
  f.setStatus("idle");
  await f.controller.drain("a");
  assert.deepEqual(f.prompts, [{ agent: "a", text: "hello", mode: "steer" }]);
  assert.equal(f.pending.length, 0);
});
test("duplicate queue update does not duplicate waiting work", async () => {
  const f = fixture();
  await f.controller.handle(f.message("hello"));
  await f.controller.handle(f.message("hello"));
  assert.equal(f.pending.length, 1);
});
test("revoked users cannot drain waiting work", async () => {
  const f = fixture();
  await f.controller.handle(f.message("hello"));
  f.config.allowedUserIds = [];
  f.setStatus("idle");
  await f.controller.drain("a");
  assert.equal(f.prompts.length, 0);
});
test("uncertain sends stay dispatching, never automatically replay", async () => {
  const f = fixture();
  await f.controller.handle(f.message("hello"));
  f.setStatus("idle");
  let calls = 0;
  f.bridge.send = async () => { calls++; throw new Error("connection lost"); };
  await f.controller.drain("a");
  await f.controller.drain("a");
  assert.equal(calls, 1);
  assert.equal(f.pending[0].state, "dispatching");
  assert.ok(f.sent.some(text => text.includes("uncertain")));
});
test("stop reports the public SDK limit without pretending to cancel", async () => {
  const f = fixture();
  await f.controller.handle(f.message("/stop"));
  const message = f.sent.find(text => text.includes("nothing was canceled"));
  assert.ok(message?.includes("https://github.com/getpaseo/paseo/pull/11123"));
  assert.equal(f.prompts.length, 0);
});
test("stop requests cancellation when the SDK build supports it", async () => {
  const f = fixture();
  const stopped: string[] = [];
  f.bridge.stop = async (agentId) => { stopped.push(agentId); return "canceled"; };
  await f.controller.handle(f.message("/stop"));
  assert.deepEqual(stopped, ["a"]);
  assert.ok(f.sent.some(text => text.includes("Stop requested")));
});
test("stop reports a provider failure without claiming success", async () => {
  const f = fixture();
  f.bridge.stop = async () => { throw new Error("provider refused"); };
  await f.controller.handle(f.message("/stop"));
  assert.ok(f.sent.some(text => text.includes("could not stop")));
  assert.ok(!f.sent.some(text => text.includes("Stop requested")));
});
test("uncertain delivery can be explicitly forgotten without resending", async () => {
  const f = fixture();
  await f.controller.handle(f.message("hello"));
  f.pending[0].state = "dispatching";
  await f.controller.handle(f.message("/forget tg:123:1", 2));
  assert.equal(f.pending.length, 0);
  assert.equal(f.prompts.length, 0);
});
test("failed preview acknowledgement leaves queued work durable", async () => {
  const f = fixture();
  f.telegram.send = async () => { throw new Error("Telegram offline"); };
  await assert.rejects(f.controller.handle(f.message("hello")));
  assert.equal(f.pending.length, 1);
});
test("direct steering has a durable pre-send dedupe claim", async () => {
  const f = fixture();
  await f.controller.handle(f.message("/steer correction"));
  await f.controller.handle(f.message("/steer correction"));
  assert.equal(f.prompts.length, 1);
  assert.equal(f.prompts[0].mode, "steer");
});
test("pending permission blocks local queue dispatch", async () => {
  const f = fixture();
  await f.controller.handle(f.message("hello"));
  f.bridge.status = async () => ({ id: "a", title: "Agent", status: "idle", archivedAt: null, pendingPermissions: [{ id: "req", kind: "tool", title: "Shell", description: "ls" }] });
  await f.controller.drain("a");
  assert.equal(f.prompts.length, 0);
});
test("completed output delivers only once per turn and route", async () => {
  const f = fixture();
  await f.controller.turnFinished("a", "turn1");
  await f.controller.turnFinished("a", "turn1");
  assert.equal(f.sent.filter(text => text === "Finished output").length, 1);
});


test("permission buttons are rejected after the selected agent changes", async () => {
  const f = fixture();
  let decisions = 0;
  f.bridge.permission = async () => { decisions++; };
  f.bridge.status = async () => ({ id: "a", title: "Agent", status: "running", archivedAt: null, pendingPermissions: [{ id: "req", kind: "tool", title: "Shell", description: "ls" }] });
  await f.controller.permissions("123:0");
  const [token, entry] = [...f.tokens][0];
  await f.store.bind("123:0", { chatId: 123, userId: 123, agentId: "b" });
  const scope = entry.scope as { messageId: number };
  await f.controller.handle({ update_id: 2, callback_query: { id: "cb", from: { id: 123 }, data: token, message: { message_id: scope.messageId, chat: { id: 123, type: "private" } } } });
  assert.equal(decisions, 0);
  assert.ok(f.sent.some(text => text.includes("conversation changed")));
});

test("a stale resolved permission never reaches the response API", async () => {
  const f = fixture();
  let decisions = 0;
  f.bridge.permission = async () => { decisions++; };
  f.bridge.status = async () => ({ id: "a", title: "Agent", status: "running", archivedAt: null, pendingPermissions: [{ id: "req", kind: "tool", title: "Shell", description: "ls" }] });
  await f.controller.permissions("123:0");
  const [token, entry] = [...f.tokens][0];
  f.bridge.status = async () => ({ id: "a", title: "Agent", status: "idle", archivedAt: null, pendingPermissions: [] });
  const scope = entry.scope as { messageId: number };
  await f.controller.handle({ update_id: 2, callback_query: { id: "cb", from: { id: 123 }, data: token, message: { message_id: scope.messageId, chat: { id: 123, type: "private" } } } });
  assert.equal(decisions, 0);
  assert.ok(f.sent.some(text => text.includes("no longer pending")));
});

 test("drop during idle check prevents later dispatch", async () => {
  const f = fixture();
  await f.controller.handle(f.message("queued"));
  f.bridge.status = async () => {
    await f.controller.handle(f.message("/drop tg:123:1", 2));
    return { id: "a", title: "Agent", status: "idle", archivedAt: null, pendingPermissions: [] };
  };
  await f.controller.drain("a");
  assert.equal(f.pending.length, 0);
  assert.equal(f.prompts.length, 0);
});
