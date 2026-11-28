import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm, readFile, writeFile, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DurableStore } from "../server/store";

test("store persists routes, offsets and deduped queue across reload", async () => {
  const dir = await mkdtemp(join(tmpdir(), "paseo-store-"));
  try {
    let store = await DurableStore.open(dir);
    await assert.rejects(DurableStore.open(dir), /EEXIST/);
    const binding = { chatId: 123, userId: 123, agentId: "a" };
    await store.bind("123:0", binding);
    await store.enqueue({ id: "id", route: "123:0", binding, text: "hello", state: "waiting" });
    await store.updatePending("id", "remove");
    await store.enqueue({ id: "id", route: "123:0", binding, text: "hello", state: "waiting" });
    assert.equal(store.pending().length, 0);
    await store.acknowledge(15);
    await store.close();
    store = await DurableStore.open(dir);
    assert.equal(store.offset(), 15);
    assert.equal(store.binding("123:0")?.agentId, "a");
    assert.equal((await stat(join(dir, "state.json"))).mode & 0o777, 0o600);
    await store.close();
  } finally { await rm(dir, { recursive: true, force: true }); }
});
test("callback capabilities reject wrong scope without consuming and are one-use", async () => {
  const dir = await mkdtemp(join(tmpdir(), "paseo-callback-"));
  try {
    const store = await DurableStore.open(dir);
    const scope = { chatId: 123, userId: 123, threadId: 4, messageId: 99 };
    const token = await store.issue(scope, { kind: "agent", target: "a" });
    assert.ok(Buffer.byteLength(token) < 64);
    assert.equal(await store.consume(token, { ...scope, userId: 9 }), undefined);
    assert.equal(await store.consume(token, { ...scope, threadId: 5 }), undefined);
    assert.equal(await store.consume(token, { ...scope, messageId: 98 }), undefined);
    assert.equal((await store.consume(token, scope))?.target, "a");
    assert.equal(await store.consume(token, scope), undefined);
    await store.close();
  } finally { await rm(dir, { recursive: true, force: true }); }
});
test("malformed state fails closed and is not overwritten", async () => {
  const dir = await mkdtemp(join(tmpdir(), "paseo-bad-state-"));
  try {
    await writeFile(join(dir, "state.json"), "not json");
    await assert.rejects(DurableStore.open(dir), /Invalid Telegram state/);
    assert.equal(await readFile(join(dir, "state.json"), "utf8"), "not json");
  } finally { await rm(dir, { recursive: true, force: true }); }
});
test("concurrent claims serialize and expose only persisted state", async () => {
  const dir = await mkdtemp(join(tmpdir(), "paseo-claims-"));
  try {
    const store = await DurableStore.open(dir);
    const results = await Promise.all(Array.from({ length: 10 }, () => store.claim("same")));
    assert.equal(results.filter(Boolean).length, 1);
    await store.close();
  } finally { await rm(dir, { recursive: true, force: true }); }
});
