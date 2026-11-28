import { join } from "node:path";
import { DurableStore } from "./store";
import { TelegramApi, TelegramError, NodeAbortSignal, delay, splitText } from "./telegram";
import { saveAttachment } from "./attachments";
import type { BotUpdate, ControllerTransport } from "./controller";
import type { ResourceFactory } from "./runtime";

export const createResources: ResourceFactory = async (token, directory, config) => {
  const store = await DurableStore.open(directory);
  const api = new TelegramApi(token);
  const abort = new AbortController();
  const signal = abort.signal;
  const transport: ControllerTransport = {
    async send(chatId, text, threadId, keyboard) {
      let id = 0;
      const parts = splitText(text);
      for (let index = 0; index < parts.length; index++) {
        const message = await api.call<{ message_id: number }>("sendMessage", { chat_id: chatId, text: parts[index], ...(threadId ? { message_thread_id: threadId } : {}), ...(keyboard && index === parts.length - 1 ? { reply_markup: { inline_keyboard: keyboard } } : {}), link_preview_options: { is_disabled: true } }, signal);
        id = message.message_id;
      }
      return id;
    },
    async edit(chatId, messageId, text, keyboard) {
      await api.call("editMessageText", { chat_id: chatId, message_id: messageId, text: splitText(text)[0], ...(keyboard ? { reply_markup: { inline_keyboard: keyboard } } : {}) }, signal);
    },
    async answer(id, text) { await api.call("answerCallbackQuery", { callback_query_id: id, text }, signal); },
    async attachment(message) {
      const photo = message.photo?.[message.photo.length - 1];
      const file = message.document ?? (photo ? { ...photo, file_name: "telegram-photo.jpg", mime_type: "image/jpeg" } : undefined);
      if (!file) return;
      if ((file.file_size ?? 0) > config.maxAttachmentBytes) throw new Error("Attachment too large.");
      const bytes = await api.download(file.file_id, config.maxAttachmentBytes, signal);
      return [await saveAttachment(join(directory, "attachments"), file, bytes, config.maxAttachmentBytes)];
    },
  };
  return {
    store, transport,
    async poll(externalSignal, handle) {
      const pollSignal = NodeAbortSignal.any([signal, externalSignal]);
      const webhook = await api.call<{ url: string }>("getWebhookInfo", {}, pollSignal);
      if (webhook.url) throw new Error("Bot has an active webhook; no webhook was removed.");
      let failures = 0;
      while (!pollSignal.aborted) {
        let updates: BotUpdate[];
        try {
          updates = await api.call<BotUpdate[]>("getUpdates", { offset: store.offset(), timeout: 25, limit: 50, allowed_updates: ["message", "callback_query"] }, pollSignal);
          failures = 0;
        } catch (error) {
          if (pollSignal.aborted) return;
          if (error instanceof TelegramError && [401, 403, 409].includes(error.code)) throw error;
          await delay(Math.min(30_000, 1000 * 2 ** Math.min(failures++, 5)), pollSignal); continue;
        }
        for (const update of updates) {
          if (pollSignal.aborted) return;
          if (!Number.isSafeInteger(update.update_id) || update.update_id < store.offset()) continue;
          await handle(update);
          // Persist after processing. Handler side effects use source IDs to suppress replays.
          await store.acknowledge(update.update_id + 1);
        }
      }
    },
    async close() { abort.abort(); await store.close(); },
  };
};
