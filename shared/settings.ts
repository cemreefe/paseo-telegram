import { defineSettings } from "@getpaseo/plugin";
import { z } from "zod";

export const DEFAULT_TOKEN_ENV = "PASEO_TELEGRAM_BOT_TOKEN";
export const TOKEN_ENV_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;
export const MAX_ATTACHMENT_BYTES = 20 * 1024 * 1024;

export const telegramSettings = defineSettings({
  id: "telegram",
  scope: "host",
  version: 1,
  schema: z.object({
    enabled: z.boolean().default(false),
    tokenEnv: z.string()
      .regex(TOKEN_ENV_NAME, "Enter an environment variable name such as PASEO_TELEGRAM_BOT_TOKEN.")
      .default(DEFAULT_TOKEN_ENV),
    allowedUserIds: z.array(z.string().regex(/^[1-9][0-9]*$/, "Use positive numeric Telegram user IDs.")).default([]),
    allowedChatIds: z.array(z.string().regex(/^(?:0|-?[1-9][0-9]*)$/, "Use numeric Telegram chat IDs, including the minus sign for group IDs.")).default([]),
    allowGroups: z.boolean().default(false),
    defaultSendMode: z.enum(["steer", "queue"]).default("queue"),
    defaultProvider: z.string().default(""),
    stateDirectory: z.string().default(""),
    maxAttachmentBytes: z.number({ error: "Enter a whole number of bytes." })
      .int("Enter a whole number of bytes.")
      .min(1, "Enter at least 1 byte.")
      .max(MAX_ATTACHMENT_BYTES, "Enter at most 20 MiB (20,971,520 bytes).")
      .default(10 * 1024 * 1024),
  }).superRefine((values, ctx) => {
    if (values.enabled && values.allowedUserIds.length === 0) {
      ctx.addIssue({
        code: "custom",
        path: ["allowedUserIds"],
        message: "Add at least one Telegram user ID to enable the bot.",
      });
    }
    if (values.allowGroups && values.allowedChatIds.length === 0) {
      ctx.addIssue({
        code: "custom",
        path: ["allowedChatIds"],
        message: "Add at least one Telegram chat ID to allow groups.",
      });
    }
  }),
});

export type TelegramSettings = z.output<typeof telegramSettings.schema>;
