import type { PluginServerContext } from "@getpaseo/plugin/server";
import { telegramSettings } from "./shared/settings";
import { connectionRpc } from "./shared/control";
import { TelegramRuntime } from "./server/runtime";
import { createResources } from "./server/resources";

export default function contribute(server: PluginServerContext) {
  const settings = server.registerSettings(telegramSettings);
  const runtime = new TelegramRuntime(settings, createResources);
  const unsubscribe = settings.subscribe(async () => { await runtime.refresh(); });
  server.handle(connectionRpc, async (_input, { paseo }) => {
    await runtime.connect(paseo);
    return { state: runtime.state, ...(runtime.error ? { error: runtime.error } : {}) };
  });
  server.addHook("agent.turn.after", async (event, { paseo }) => {
    if (event.agent.background) return;
    await runtime.turn(paseo, event.agent.id, event.turnId ?? undefined);
  });
  server.addHook("agent.permission.before", async (event, { paseo }) => {
    if (event.agent.background) return;
    await runtime.permission(paseo, event.agent.id);
  });
  server.addHook("agent.permission.after", async (event, { paseo }) => {
    if (event.agent.background) return;
    await runtime.permission(paseo, event.agent.id);
  });
  return async () => { unsubscribe(); await runtime.close(); };
}
