import type { AgentAttachment } from "@getpaseo/protocol/messages";
import { authorized, HELP, parseCommand, routeKey } from "./routing";

export interface BotMessage {
  message_id: number;
  chat: { id: number; type: string };
  from?: { id: number; is_bot?: boolean };
  sender_chat?: unknown;
  message_thread_id?: number;
  text?: string;
  caption?: string;
  document?: { file_id: string; file_size?: number; file_name?: string; mime_type?: string };
  photo?: { file_id: string; file_size?: number }[];
  voice?: unknown;
  audio?: unknown;
}
export interface BotUpdate {
  update_id: number;
  message?: BotMessage;
  callback_query?: { id: string; from: { id: number; is_bot?: boolean }; message?: BotMessage; data?: string };
}
export interface Binding { workspaceId?: string; agentId?: string; userId: number; chatId: number; threadId?: number }
export interface Action {
  kind: "workspace" | "agent" | "allow" | "deny";
  target: string;
  agentId?: string;
  requestId?: string;
}
export interface PendingMessage {
  id: string;
  route: string;
  binding: Binding & { agentId: string };
  text: string;
  attachments?: AgentAttachment[];
  state: "waiting" | "dispatching";
}
export interface ControllerStore {
  binding(key: string): Binding | undefined;
  bindings(): [string, Binding][];
  bind(key: string, value: Binding | undefined): Promise<void>;
  issue(scope: { userId: number; chatId: number; threadId?: number; messageId: number }, action: Action): Promise<string>;
  consume(token: string, scope: { userId: number; chatId: number; threadId?: number; messageId: number }): Promise<Action | undefined>;
  enqueue(message: PendingMessage): Promise<void>;
  pending(): PendingMessage[];
  updatePending(id: string, state: "dispatching" | "remove", expected?: "waiting" | "dispatching"): Promise<boolean>;
  claim(key: string): Promise<boolean>;
}
export interface ControllerTransport {
  send(chatId: number, text: string, threadId?: number, keyboard?: { text: string; callback_data: string }[][]): Promise<number>;
  edit(chatId: number, messageId: number, text: string, keyboard?: { text: string; callback_data: string }[][]): Promise<void>;
  answer(id: string, text: string): Promise<void>;
  attachment(message: BotMessage): Promise<AgentAttachment[] | undefined>;
}
export interface ControllerBridge {
  workspaces(): Promise<{ id: string; name: string | null }[]>;
  agents(workspaceId?: string): Promise<{ id: string; workspaceId: string | null; title: string | null; status: string }[]>;
  create(workspaceId: string, provider: string, title: string | null, idempotencyKey: string): Promise<{ id: string }>;
  providers(): Promise<{ provider: string; available: boolean }[]>;
  models(provider: string, workspaceId?: string): Promise<{ id: string; label: string; isSelectable: boolean }[]>;
  send(agentId: string, text: string, mode: "steer" | "interrupt", messageId: string, attachments?: AgentAttachment[]): Promise<void>;
  stop(agentId: string): Promise<"canceled" | "unsupported">;
  status(agentId: string): Promise<{
    id: string; title: string | null; status: string; archivedAt: string | null;
    pendingPermissions: { id: string; kind: string; title: string | null; description: string | null }[];
  } | null>;
  permission(agentId: string, requestId: string, allow: boolean): Promise<void>;
  output(agentId: string, turnId?: string): Promise<string>;
}
export interface ControllerConfig {
  allowedUserIds: string[];
  allowedChatIds: string[];
  allowGroups: boolean;
  defaultSendMode: "steer" | "queue";
  defaultProvider: string;
}

// Plain text with a bare URL: Telegram links it without a parse mode, so agent text stays unescaped.
export const STOP_PROPOSAL_URL = "https://github.com/getpaseo/paseo/pull/11123";

export class TelegramController {
  private draining = new Set<string>();
  constructor(
    readonly config: ControllerConfig,
    readonly store: ControllerStore,
    readonly telegram: ControllerTransport,
    readonly bridge: ControllerBridge,
  ) {}

  private canAccess(binding: Binding): boolean {
    return authorized(this.config, { id: binding.chatId, type: binding.chatId > 0 ? "private" : "supergroup" }, { id: binding.userId });
  }

  async handle(update: BotUpdate): Promise<void> {
    const callback = update.callback_query;
    const message = callback?.message ?? update.message;
    const user = callback?.from ?? message?.from;
    if (!message || message.sender_chat || !authorized(this.config, message.chat, user)) {
      if (callback) await this.telegram.answer(callback.id, "Not authorized.");
      return;
    }
    const actor = user!;
    const key = routeKey(message.chat.id, message.message_thread_id);
    const reply = (text: string) => this.telegram.send(message.chat.id, text, message.message_thread_id);
    if (callback) {
      const action = await this.store.consume(callback.data ?? "", { userId: actor.id, chatId: message.chat.id, threadId: message.message_thread_id, messageId: message.message_id });
      await this.telegram.answer(callback.id, action ? "Working…" : "This button expired. Open a fresh menu.").catch(() => {});
      if (!action) return;
      if (action.kind === "workspace") {
        const workspace = (await this.bridge.workspaces()).find((item) => item.id === action.target);
        if (!workspace) { await reply("Workspace no longer exists."); return; }
        await this.store.bind(key, { workspaceId: workspace.id, userId: actor.id, chatId: message.chat.id, threadId: message.message_thread_id });
        await reply(`Workspace: ${workspace.name ?? workspace.id}. Use /agents or /new.`);
      } else if (action.kind === "agent") {
        const agent = (await this.bridge.agents()).find((item) => item.id === action.target);
        if (!agent) { await reply("Agent no longer exists."); return; }
        await this.store.bind(key, { workspaceId: agent.workspaceId ?? undefined, agentId: agent.id, userId: actor.id, chatId: message.chat.id, threadId: message.message_thread_id });
        await reply(`Connected to ${agent.title ?? agent.id}. Plain messages: ${this.config.defaultSendMode}.`);
        await this.permissions(key);
      } else {
        const binding = this.store.binding(key);
        if (!binding || binding.agentId !== action.agentId || !action.requestId) { await reply("The conversation changed. Use /status for fresh controls."); return; }
        const status = await this.bridge.status(action.agentId!);
        if (!status?.pendingPermissions.some(request => request.id === action.requestId && request.kind === "tool")) {
          await reply("This permission is no longer pending. Use /status."); return;
        }
        await this.bridge.permission(action.agentId!, action.requestId, action.kind === "allow");
        await this.telegram.edit(message.chat.id, message.message_id, "Decision submitted. Use /status to check whether it was accepted.");
      }
      return;
    }
    const text = message.text ?? message.caption ?? "";
    const command = parseCommand(text);
    const binding = this.store.binding(key);
    const scope: Binding = { chatId: message.chat.id, threadId: message.message_thread_id, userId: actor.id };
    if (command) {
      switch (command.name) {
        case "start": case "help": await reply(HELP); return;
        case "workspaces": {
          const items = await this.bridge.workspaces();
          await this.menu(scope, "Choose a workspace", items.map((item) => ({ title: item.name ?? item.id, action: { kind: "workspace", target: item.id } })));
          return;
        }
        case "agents": {
          const items = await this.bridge.agents(binding?.workspaceId);
          await this.menu(scope, "Choose an agent", items.map((item) => ({ title: `${item.title ?? item.id} · ${item.status}`, action: { kind: "agent", target: item.id } })));
          return;
        }
        case "unbind": await this.store.bind(key, undefined); await reply("Disconnected. Already accepted queued work stays bound to its original agent; use /queue_list to inspect it."); return;
        case "new": {
          if (!binding?.workspaceId) { await reply("Choose /workspaces first."); return; }
          if (!this.config.defaultProvider) { await reply("Choose a default provider/model in the plugin settings first. Use /models to discover choices."); return; }
          const agent = await this.bridge.create(binding.workspaceId, this.config.defaultProvider, command.args || "Telegram", `telegram:${message.chat.id}:${update.update_id}`);
          await this.store.bind(key, { ...scope, workspaceId: binding.workspaceId, agentId: agent.id });
          await reply(`Created and selected ${agent.id}.`); return;
        }
        case "models": {
          const providers = await this.bridge.providers();
          const lines: string[] = [];
          for (const provider of providers.filter((item) => item.available)) {
            const models = await this.bridge.models(provider.provider, binding?.workspaceId);
            lines.push(...models.filter((model) => model.isSelectable).map((model) => `${provider.provider}/${model.id} — ${model.label}`));
          }
          await reply(lines.join("\n") || "No available models."); return;
        }
        case "queue_list": {
          const entries = this.store.pending().filter((item) => item.route === key && item.binding.userId === actor.id);
          await reply(entries.map((item) => `${item.id} · ${item.state} · ${item.binding.agentId}\n${item.text.slice(0, 180)}`).join("\n\n") || "No queued work."); return;
        }
        case "forget": {
          const item = this.store.pending().find((item) => item.id === command.args && item.route === key && item.binding.userId === actor.id);
          if (!item || item.state !== "dispatching") { await reply("No matching uncertain delivery. Use /queue_list."); return; }
          await this.store.updatePending(item.id, "remove");
          await reply("Uncertain record cleared. This does not cancel any work already running in Paseo, and does not resend it."); return;
        }
        case "drop": {
          const item = this.store.pending().find((item) => item.id === command.args && item.route === key && item.binding.userId === actor.id);
          if (!item || item.state !== "waiting") { await reply("No matching waiting item. Dispatching items cannot be canceled here."); return; }
          const removed = await this.store.updatePending(item.id, "remove", "waiting");
          await reply(removed ? "Removed waiting message." : "Item is no longer waiting; nothing was canceled."); return;
        }
        case "last": {
          if (!binding?.agentId) { await reply("No selected agent. Use /agents."); return; }
          await reply(await this.bridge.output(binding.agentId) || "No assistant text in the latest turn. Check Paseo for full history."); return;
        }
        case "status": {
          if (!binding?.agentId) { await reply("No selected agent. Use /agents."); return; }
          const status = await this.bridge.status(binding.agentId);
          await reply(status ? `${status.title ?? status.id}\n${status.status}\n${this.store.pending().filter((item) => item.binding.agentId === status.id).length} queued` : "Agent is unavailable.");
          await this.permissions(key); return;
        }
        case "stop": {
          if (!binding?.agentId) { await reply("No selected agent."); return; }
          let result: "canceled" | "unsupported";
          try { result = await this.bridge.stop(binding.agentId); }
          catch { await reply("Paseo could not stop this turn. Check the app; the turn may still be running."); return; }
          await reply(result === "canceled"
            ? `Stop requested for ${binding.agentId}. If no turn was running, nothing changed.`
            : `This Paseo build does not expose turn cancellation to plugins. Stop the turn in Paseo; nothing was canceled here.\nUpstream proposal: ${STOP_PROPOSAL_URL}`);
          return;
        }
        case "steer": case "queue": case "interrupt":
          if (!command.args && !message.document && !message.photo) { await reply(`Usage: /${command.name} message`); return; }
          break;
        default: await reply("Unknown command. Use /help."); return;
      }
    }
    if (!binding?.agentId) { await reply("Choose an agent with /agents first. Nothing was sent."); return; }
    if (message.voice || message.audio) { await reply("Voice transcription is not configured. Send text or a document instead; nothing was sent."); return; }
    if (!text && !message.document && !message.photo) { await reply("This message type is not supported."); return; }
    const attachments = await this.telegram.attachment(message);
    const prompt = command?.args ?? text;
    const mode = command?.name === "interrupt" ? "interrupt" : command?.name === "steer" ? "steer" : command?.name === "queue" ? "queue" : this.config.defaultSendMode;
    const id = `tg:${message.chat.id}:${update.update_id}`;
    if (mode === "queue") {
      await this.store.enqueue({ id, route: key, binding: { ...binding, userId: actor.id, agentId: binding.agentId }, text: prompt || "Please inspect the attachment.", attachments, state: "waiting" });
      await reply(`Queued for ${binding.agentId}. /queue_list to inspect; /drop ${id} to remove while waiting.`);
      await this.drain(binding.agentId);
    } else {
      // Mark before sending: an uncertain RPC outcome must never silently replay a prompt.
      if (!await this.store.claim(`send:${id}`)) { await reply("This update was already accepted; check /status."); return; }
      await this.bridge.send(binding.agentId, prompt || "Please inspect the attachment.", mode, id, attachments);
    }
  }

  async menu(scope: Binding, title: string, choices: { title: string; action: Action }[]): Promise<void> {
    if (!choices.length) { await this.telegram.send(scope.chatId, "No matching entries.", scope.threadId); return; }
    const messageId = await this.telegram.send(scope.chatId, title, scope.threadId);
    const keyboard = [];
    for (const choice of choices.slice(0, 40)) {
      const token = await this.store.issue({ ...scope, messageId }, choice.action);
      keyboard.push([{ text: choice.title.slice(0, 90), callback_data: token }]);
    }
    await this.telegram.edit(scope.chatId, messageId, `${title}${choices.length > 40 ? " (first 40; narrow by selecting a workspace)" : ""}`, keyboard);
  }

  async permissions(key: string): Promise<void> {
    const binding = this.store.binding(key);
    if (!binding?.agentId || !this.canAccess(binding)) return;
    const status = await this.bridge.status(binding.agentId);
    for (const request of status?.pendingPermissions ?? []) {
      if (request.kind !== "tool") {
        await this.telegram.send(binding.chatId, `Needs attention in Paseo: ${request.title}\n${request.description ?? ""}`, binding.threadId);
        continue;
      }
      await this.menu(binding, `${request.title ?? "Permission request"}\n${request.description ?? ""}`.slice(0, 3500), [
        { title: "Allow (provider-defined scope)", action: { kind: "allow", target: request.id, agentId: binding.agentId, requestId: request.id } },
        { title: "Deny", action: { kind: "deny", target: request.id, agentId: binding.agentId, requestId: request.id } },
      ]);
    }
  }

  async turnFinished(agentId: string, turnId?: string): Promise<void> {
    const routes = this.store.bindings().filter(([, binding]) => binding.agentId === agentId && this.canAccess(binding));
    if (!routes.length) { await this.drain(agentId); return; }
    const text = await this.bridge.output(agentId, turnId).catch(() => "Could not retrieve this turn's output. Use /last or inspect the timeline in Paseo.");
    for (const [key, binding] of routes) {
      if (binding.agentId !== agentId || !this.canAccess(binding)) continue;
      if (await this.store.claim(`output:${key}:${agentId}:${turnId ?? "unknown"}`)) {
        try {
          await this.telegram.send(binding.chatId, text || "Turn ended without text output. Check Paseo for tools, errors, or canceled work.", binding.threadId);
        } catch { /* An uncertain Telegram receipt must not replay the answer or block queued work. */ }
      }
    }
    await this.drain(agentId);
  }

  async drain(agentId: string): Promise<void> {
    if (this.draining.has(agentId)) return;
    this.draining.add(agentId);
    try {
      const item = this.store.pending().find((pending) => pending.binding.agentId === agentId);
      if (!item || item.state === "dispatching" || !this.canAccess(item.binding)) return;
      const status = await this.bridge.status(agentId);
      if (!status || status.archivedAt || status.pendingPermissions.length || status.status !== "idle") return;
      if (!await this.store.updatePending(item.id, "dispatching", "waiting")) return;
      try {
        // Queue dispatch uses the human SDK. Another client can race this idle check.
        await this.bridge.send(agentId, item.text, "steer", item.id, item.attachments);
        await this.store.updatePending(item.id, "remove");
      } catch {
        await this.telegram.send(item.binding.chatId, `Delivery of ${item.id} is uncertain. It will not be replayed automatically. Check Paseo before resending. After checking, /forget ${item.id} clears this record and unblocks later queued work.`, item.binding.threadId);
      }
    } finally { this.draining.delete(agentId); }
  }
}
