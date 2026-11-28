import type { PaseoApi } from "@getpaseo/client";
import type { PluginServerContext } from "@getpaseo/plugin/server";
import type { z } from "zod";
import { homedir } from "node:os";
import { createHash } from "node:crypto";
import { join, isAbsolute } from "node:path";
import { telegramSettings } from "../shared/settings";
import { TelegramController, type BotUpdate, type ControllerStore, type ControllerTransport } from "./controller";
import { PaseoBridge } from "./paseo";
import { StreamingPreviews } from "./streaming";
import { authorized } from "./routing";

export type TelegramConfig = z.output<typeof telegramSettings.schema>;
export interface RuntimeResources {
  store: ControllerStore;
  transport: ControllerTransport;
  poll(signal: AbortSignal, handle: (update: BotUpdate) => Promise<void>): Promise<void>;
  close(): Promise<void>;
}
export type ResourceFactory = (token: string, directory: string, config: TelegramConfig) => Promise<RuntimeResources>;

export class TelegramRuntime {
  private api?: PaseoApi;
  private current?: TelegramController;
  private resources?: RuntimeResources;
  private previews?: StreamingPreviews;
  private abort?: AbortController;
  private task?: Promise<void>;
  private maintenance?: ReturnType<typeof setInterval>;
  private serial: Promise<unknown> = Promise.resolve();
  private fingerprint?: string;
  private stopped = false;
  state = "Not connected";
  error?: string;

  constructor(private settings: ReturnType<PluginServerContext["registerSettings"]>, private factory: ResourceFactory) {}

  connect(api: PaseoApi): Promise<void> {
    this.api = api;
    const next = this.serial.then(() => this.reconcile());
    this.serial = next.catch(() => {});
    return next;
  }

  refresh(): Promise<void> {
    if (!this.api) return Promise.resolve();
    return this.connect(this.api);
  }

  private async reconcile(): Promise<void> {
    if (this.stopped || !this.api) return;
    let state;
    try { state = await this.settings.read(); }
    catch {
      await this.release(); this.state = "Settings unavailable";
      this.error = "Could not read settings. The bot is stopped until a valid configuration can be read.";
      return;
    }
    if (state.status !== "ready") { await this.release(); this.state = "Invalid settings"; this.error = "Fix the saved plugin settings before connecting."; return; }
    const parsed = telegramSettings.schema.safeParse(state.values);
    if (!parsed.success) { await this.release(); this.state = "Invalid settings"; this.error = "Fix the saved plugin settings before connecting."; return; }
    const config = parsed.data;
    const token = process.env[config.tokenEnv];
    const fingerprint = JSON.stringify(config) + (token ?? "");
    if (fingerprint === this.fingerprint && this.current) return;
    await this.release();
    this.error = undefined;
    this.fingerprint = fingerprint;
    if (!config.enabled) { this.state = "Disabled"; return; }
    if (!token || !/^\d+:[a-zA-Z0-9_-]+$/.test(token)) { this.state = "Missing bot token"; this.error = "Set the configured token environment variable in the daemon process."; return; }
    const botIdentity = createHash("sha256").update(token).digest("hex").slice(0, 24);
    const directory = config.stateDirectory || join(homedir(), ".paseo", "telegram", botIdentity);
    if (!isAbsolute(directory)) { this.state = "Invalid state directory"; this.error = "State directory must be an absolute path."; return; }
    try {
      const resources = await this.factory(token, directory, config);
      this.resources = resources;
      this.abort = new AbortController();
      const bridge = new PaseoBridge(this.api);
      const controller = new TelegramController(config, resources.store, resources.transport, bridge);
      this.current = controller;
      this.previews = new StreamingPreviews(bridge, resources.store, resources.transport, config);
      await this.previews.sync();
      let maintaining = false;
      const maintain = async () => {
        if (maintaining || this.current !== controller) return;
        maintaining = true;
        try {
          await this.previews?.sync();
          const agents = new Set(resources.store.pending().map(item => item.binding.agentId));
          for (const agentId of agents) await controller.drain(agentId);
        } finally { maintaining = false; }
      };
      this.maintenance = setInterval(() => { void maintain().catch(() => { this.error = "Queue maintenance failed; check agent status in Paseo."; }); }, 5000);
      this.state = "Polling Telegram";
      const previews = this.previews;
      const pollSignal = this.abort.signal;
      this.task = resources.poll(pollSignal, async update => {
        try { await controller.handle(update); }
        catch {
          this.error = "An operation failed. Check /status in Telegram and Paseo before retrying.";
          const message = update.message ?? update.callback_query?.message;
          // Authorization failures never echo private state or raw vendor errors.
          if (message && authorized(config, message.chat, update.callback_query?.from ?? message.from)) {
            await resources.transport.send(message.chat.id, "Operation failed or delivery is uncertain. Check Paseo and /status before retrying. Unsupported controls must be completed in Paseo.", message.message_thread_id).catch(() => {});
          }
        }
        await previews.sync();
      }).catch(async () => {
        if (pollSignal.aborted) return;
        this.state = "Polling stopped";
        this.error = "Telegram polling stopped. Check token, network, and whether another client is polling this bot; reconnect from settings.";
        this.current = undefined;
      });
      void maintain().catch(() => {});
    } catch {
      await this.release();
      this.state = "Connection failed";
      this.error = "Could not open private state or connect. Check state directory permissions, bot configuration, and competing pollers.";
    }
  }

  async turn(api: PaseoApi, agentId: string, turnId?: string): Promise<void> {
    await this.connect(api);
    await this.current?.turnFinished(agentId, turnId);
  }
  async permission(api: PaseoApi, agentId: string): Promise<void> {
    await this.connect(api);
    for (const [key, binding] of this.resources?.store.bindings() ?? []) if (binding.agentId === agentId) await this.current?.permissions(key);
  }
  private async release(): Promise<void> {
    if (this.maintenance) clearInterval(this.maintenance);
    this.maintenance = undefined;
    this.abort?.abort();
    this.previews?.close();
    await this.task;
    await this.resources?.close();
    this.current = undefined;
    this.previews = undefined;
    this.resources = undefined;
    this.task = undefined;
  }
  async close(): Promise<void> { this.stopped = true; await this.serial; await this.release(); }
}
