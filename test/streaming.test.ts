import test from "node:test";
import assert from "node:assert/strict";
import { StreamingPreviews } from "../server/streaming";
import type { PaseoBridge } from "../server/paseo";
import type { ControllerStore, ControllerTransport } from "../server/controller";

test("streaming subscribes once per selected agent and releases removed bindings", async () => {
  let bindings: [string, { agentId: string; chatId: number; userId: number }][] = [["123:0", { agentId: "a", chatId: 123, userId: 123 }], ["124:0", { agentId: "a", chatId: 124, userId: 124 }]];
  let subscribed = 0;
  let released = 0;
  const bridge = { observe: () => {
    subscribed++;
    return Object.assign(() => { released++; }, { ready: Promise.resolve() });
  } } as unknown as PaseoBridge;
  const store = { bindings: () => bindings } as ControllerStore;
  const previews = new StreamingPreviews(bridge, store, {} as ControllerTransport, { allowedUserIds: ["123"], allowedChatIds: [], allowGroups: false, defaultSendMode: "queue", defaultProvider: "" });
  await Promise.all([previews.sync(), previews.sync()]);
  await previews.sync();
  assert.equal(subscribed, 1);
  bindings = [];
  await previews.sync();
  assert.equal(released, 1);
  previews.close();
  assert.equal(released, 1);
});
