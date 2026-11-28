import test from "node:test";
import assert from "node:assert/strict";
import type { PaseoApi } from "@getpaseo/client";
import { TelegramRuntime } from "../server/runtime";
import { telegramSettings } from "../shared/settings";

function setup(values: unknown) {
  let calls = 0;
  const settings = { read: async () => ({ status: "ready" as const, revision: "1", values }), subscribe: () => () => {} };
  const runtime = new TelegramRuntime(settings, async () => { calls++; throw new Error("private secret token should not leak"); });
  return { runtime, calls: () => calls };
}

test("runtime is disabled by default and never opens a bot", async () => {
  const f = setup(telegramSettings.schema.parse({}));
  await f.runtime.connect({} as PaseoApi);
  assert.equal(f.runtime.state, "Disabled");
  assert.equal(f.calls(), 0);
  await f.runtime.close();
});
test("runtime rejects missing token without calling transport", async () => {
  const f = setup(telegramSettings.schema.parse({ enabled: true, allowedUserIds: ["123"], tokenEnv: "PASEO_TEST_MISSING_TOKEN" }));
  await f.runtime.connect({} as PaseoApi);
  assert.equal(f.runtime.state, "Missing bot token");
  assert.equal(f.calls(), 0);
  await f.runtime.close();
});
test("runtime rejects invalid settings without connecting", async () => {
  const f = setup({ enabled: true, allowedUserIds: [] });
  await f.runtime.connect({} as PaseoApi);
  assert.equal(f.runtime.state, "Invalid settings");
  assert.equal(f.calls(), 0);
  await f.runtime.close();
});
test("runtime sanitizes resource creation failures", async () => {
  const name = "PASEO_TEST_RUNTIME_TOKEN";
  process.env[name] = "123:FAKE_TEST_ONLY";
  try {
    const f = setup(telegramSettings.schema.parse({ enabled: true, allowedUserIds: ["123"], tokenEnv: name }));
    await f.runtime.connect({} as PaseoApi);
    assert.equal(f.runtime.state, "Connection failed");
    assert.equal(f.calls(), 1);
    assert.ok(!f.runtime.error?.includes("secret"));
    await f.runtime.close();
  } finally { delete process.env[name]; }
});
