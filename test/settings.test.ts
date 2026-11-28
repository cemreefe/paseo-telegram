import assert from "node:assert/strict";
import { test } from "node:test";
import { telegramSettings } from "../shared/settings";

const { schema } = telegramSettings;

test("Telegram settings default to a disabled host bot and queued messages", () => {
  assert.equal(telegramSettings.id, "telegram");
  assert.equal(telegramSettings.scope, "host");
  assert.equal(telegramSettings.version, 1);
  assert.deepEqual(schema.parse({}), {
    enabled: false,
    tokenEnv: "PASEO_TELEGRAM_BOT_TOKEN",
    allowedUserIds: [],
    allowedChatIds: [],
    allowGroups: false,
    defaultSendMode: "queue",
    defaultProvider: "",
    stateDirectory: "",
    maxAttachmentBytes: 10 * 1024 * 1024,
  });
});

test("Telegram settings accept an environment variable name and reject credential strings", () => {
  assert.equal(schema.parse({ tokenEnv: "_TelegramToken2" }).tokenEnv, "_TelegramToken2");
  for (const tokenEnv of ["123:test-token", "HAS SPACE", "", "TELEGRAM_TOKEN\n"]) {
    assert.equal(schema.safeParse({ tokenEnv }).success, false);
  }
});

test("Telegram settings require explicit allowlists for users and groups", () => {
  const result = schema.safeParse({ enabled: true, allowGroups: true });
  assert.equal(result.success, false);
  assert.deepEqual(result.error?.issues.map((issue) => issue.path), [["allowedUserIds"], ["allowedChatIds"]]);
  assert.equal(schema.safeParse({
    enabled: true,
    allowGroups: true,
    allowedUserIds: ["123456789"],
    allowedChatIds: ["-1001234567890", "123456789"],
  }).success, true);
  for (const id of ["-42", "0", "@alice", "1.5"]) {
    assert.equal(schema.safeParse({ allowedUserIds: [id] }).success, false);
  }
  assert.equal(schema.safeParse({ allowedChatIds: ["1.5"] }).success, false);
  assert.equal(schema.safeParse({ allowedChatIds: [-123] }).success, false);
});

test("Telegram settings enforce whole-byte attachment limits up to 20 MiB", () => {
  assert.equal(schema.safeParse({ maxAttachmentBytes: 20 * 1024 * 1024 }).success, true);
  for (const maxAttachmentBytes of [0, 1.5, 20 * 1024 * 1024 + 1, NaN, "1024"]) {
    assert.equal(schema.safeParse({ maxAttachmentBytes }).success, false);
  }
});
