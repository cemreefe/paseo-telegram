import test from "node:test";
import assert from "node:assert/strict";
import { authorized, parseCommand, routeKey } from "../server/routing";

const policy = { allowedUserIds: ["123"], allowedChatIds: [] as string[], allowGroups: false };
test("authorization is deny-by-default and rejects bots, anonymous actors and groups", () => {
  assert.equal(authorized(policy, { id: 123, type: "private" }, { id: 123 }), true);
  assert.equal(authorized(policy, { id: 123, type: "private" }, undefined), false);
  assert.equal(authorized(policy, { id: 123, type: "private" }, { id: 123, is_bot: true }), false);
  assert.equal(authorized(policy, { id: 123, type: "private" }, { id: 999 }), false);
  assert.equal(authorized(policy, { id: -1, type: "supergroup" }, { id: 123 }), false);
  assert.equal(authorized({ ...policy, allowGroups: true }, { id: -1, type: "supergroup" }, { id: 123 }), false);
  assert.equal(authorized({ ...policy, allowGroups: true, allowedChatIds: ["-1"] }, { id: -1, type: "supergroup" }, { id: 123 }), true);
});
test("chat allowlist also constrains private chats", () => {
  assert.equal(authorized({ ...policy, allowedChatIds: ["999"] }, { id: 123, type: "private" }, { id: 123 }), false);
});
test("routes separate forum topics and parse multiline explicit commands", () => {
  assert.notEqual(routeKey(-100, 1), routeKey(-100, 2));
  assert.equal(routeKey(123), "123:0");
  assert.deepEqual(parseCommand("/queue@PaseoBot hello\nworld"), { name: "queue", args: "hello\nworld" });
  assert.equal(parseCommand("hello /queue"), null);
});
