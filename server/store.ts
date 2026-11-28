import { randomBytes } from "node:crypto";
import { mkdir, open, readFile, rename, rm, chmod } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import type { Action, Binding, ControllerStore, PendingMessage } from "./controller";

const bindingSchema = z.object({ userId: z.number().int().positive(), chatId: z.number().int(), threadId: z.number().int().optional(), workspaceId: z.string().optional(), agentId: z.string().optional() });
const actionSchema = z.object({ kind: z.enum(["workspace", "agent", "allow", "deny"]), target: z.string(), agentId: z.string().optional(), requestId: z.string().optional() });
const schema = z.object({
  version: z.literal(1), offset: z.number().int().nonnegative(),
  bindings: z.record(z.string(), bindingSchema),
  claims: z.array(z.string()).max(20000),
  pending: z.array(z.object({ id: z.string(), route: z.string(), binding: bindingSchema.extend({ agentId: z.string() }), text: z.string(), attachments: z.array(z.object({ type: z.literal("uploaded_file"), id: z.string(), fileName: z.string(), mimeType: z.string(), size: z.number(), path: z.string() })).optional(), state: z.enum(["waiting", "dispatching"]) })).max(1000),
  actions: z.record(z.string(), z.object({ userId: z.number(), chatId: z.number(), threadId: z.number().optional(), messageId: z.number(), expires: z.number(), action: actionSchema })),
});
type State = z.output<typeof schema>;
export class DurableStore implements ControllerStore {
  private serial: Promise<unknown> = Promise.resolve();
  private constructor(private directory: string, private state: State) {}
  static async open(directory: string): Promise<DurableStore> {
    await mkdir(directory, { recursive: true, mode: 0o700 });
    await chmod(directory, 0o700);
    // Never steal a lock automatically: a stale lock needs explicit local inspection.
    const lock = await open(join(directory, "poller.lock"), "wx", 0o600);
    try {
      await lock.writeFile(String(process.pid)); await lock.close();
      let state: State;
      try { state = schema.parse(JSON.parse(await readFile(join(directory, "state.json"), "utf8"))); }
      catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw new Error("Invalid Telegram state; preserve it and recover locally.");
        state = { version: 1, offset: 0, bindings: {}, claims: [], pending: [], actions: {} };
      }
      return new DurableStore(directory, state);
    } catch (error) { await lock.close().catch(() => {}); await rm(join(directory, "poller.lock"), { force: true }); throw error; }
  }
  private async mutate<T>(fn: (state: State) => T): Promise<T> {
    const work = this.serial.then(async () => {
      const next = structuredClone(this.state);
      const value = fn(next);
      schema.parse(next);
      const temporary = join(this.directory, `state.${randomBytes(8).toString("hex")}.tmp`);
      const file = await open(temporary, "wx", 0o600);
      try { await file.writeFile(JSON.stringify(next)); await file.sync(); } finally { await file.close(); }
      try { await rename(temporary, join(this.directory, "state.json")); } catch (error) { await rm(temporary, { force: true }); throw error; }
      this.state = next;
      return value;
    });
    this.serial = work.catch(() => {});
    return work;
  }
  binding(key: string): Binding | undefined { return structuredClone(this.state.bindings[key]); }
  bindings(): [string, Binding][] { return structuredClone(Object.entries(this.state.bindings)); }
  bind(key: string, value: Binding | undefined): Promise<void> { return this.mutate(state => { if (value) state.bindings[key] = value; else delete state.bindings[key]; }); }
  issue(scope: { userId: number; chatId: number; threadId?: number; messageId: number }, action: Action): Promise<string> {
    return this.mutate(state => {
      for (const [key, value] of Object.entries(state.actions)) if (value.expires < Date.now()) delete state.actions[key];
      if (Object.keys(state.actions).length >= 5000) throw new Error("Too many active controls.");
      const token = randomBytes(18).toString("base64url");
      state.actions[token] = { ...scope, expires: Date.now() + 15 * 60_000, action };
      return token;
    });
  }
  consume(token: string, scope: { userId: number; chatId: number; threadId?: number; messageId: number }): Promise<Action | undefined> {
    return this.mutate(state => {
      const value = state.actions[token];
      if (!value || value.expires < Date.now() || value.userId !== scope.userId || value.chatId !== scope.chatId || (value.threadId ?? 0) !== (scope.threadId ?? 0) || value.messageId !== scope.messageId) return;
      delete state.actions[token]; return value.action;
    });
  }
  enqueue(message: PendingMessage): Promise<void> {
    return this.mutate(state => {
      if (state.claims.includes(`queue:${message.id}`)) return;
      if (state.pending.length >= 1000) throw new Error("Queue is full.");
      state.pending.push(message as State["pending"][number]);
      state.claims.push(`queue:${message.id}`); state.claims = state.claims.slice(-20000);
    });
  }
  pending(): PendingMessage[] { return structuredClone(this.state.pending); }
  updatePending(id: string, status: "dispatching" | "remove", expected?: "waiting" | "dispatching"): Promise<boolean> {
    return this.mutate(state => {
      const item = state.pending.find(item => item.id === id);
      if (!item || (expected && item.state !== expected)) return false;
      if (status === "remove") state.pending = state.pending.filter(item => item.id !== id);
      else item.state = status;
      return true;
    });
  }
  claim(key: string): Promise<boolean> { return this.mutate(state => { if (state.claims.includes(key)) return false; state.claims.push(key); state.claims = state.claims.slice(-20000); return true; }); }
  offset(): number { return this.state.offset; }
  acknowledge(offset: number): Promise<void> { return this.mutate(state => { state.offset = Math.max(state.offset, offset); }); }
  async close(): Promise<void> { await this.serial; await rm(join(this.directory, "poller.lock"), { force: true }); }
}
