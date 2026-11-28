import test from "node:test";
import assert from "node:assert/strict";
import { TelegramApi, splitText } from "../server/telegram";

test("UTF16 chunking preserves astral characters and all text", () => {
  const text = "x".repeat(3999) + "😀" + "z".repeat(7000);
  const parts = splitText(text);
  assert.equal(parts.join(""), text);
  assert.ok(parts.every(part => part.length <= 4000 && !/[\uD800-\uDBFF]$/.test(part)));
});
test("transport strips credentials from network and API errors", async () => {
  const api = new TelegramApi("123:SECRET", (async () => { throw new Error("https://api.telegram.org/bot123:SECRET/foo"); }) as typeof fetch);
  await assert.rejects(api.call("sendMessage", {}), error => error instanceof Error && !error.message.includes("SECRET"));
  const rejected = new TelegramApi("123:SECRET", (async () => new Response(JSON.stringify({ ok: false, error_code: 409, description: "SECRET" }), { status: 409 })) as typeof fetch);
  await assert.rejects(rejected.call("getUpdates", {}), /409/);
});
test("ambiguous failures do not retry potentially accepted messages", async () => {
  let calls = 0;
  const api = new TelegramApi("123:FAKE", (async () => { calls++; return new Response("broken json", { status: 502 }); }) as typeof fetch);
  await assert.rejects(api.call("sendMessage", {}));
  assert.equal(calls, 1);
});
test("download enforces byte cap even without content length", async () => {
  let calls = 0;
  const api = new TelegramApi("123:FAKE", (async () => {
    calls++;
    return calls === 1 ? new Response(JSON.stringify({ ok: true, result: { file_path: "documents/file" } })) : new Response(new Uint8Array(11));
  }) as typeof fetch);
  await assert.rejects(api.download("file", 10), /size limit/);
});
