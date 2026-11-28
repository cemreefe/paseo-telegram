import type { PaseoBridge } from "./paseo";
import type { ControllerStore, ControllerTransport } from "./controller";
import type { ControllerConfig } from "./controller";
import { authorized } from "./routing";

// Preview edits are deliberately separate from final delivery. Failed previews never block a turn.
export class StreamingPreviews {
  private stops = new Map<string, () => void>();
  private syncing: Promise<void> | undefined;
  private closed = false;
  constructor(private bridge: PaseoBridge, private store: ControllerStore, private transport: ControllerTransport, private config: ControllerConfig) {}

  sync(): Promise<void> {
    if (this.closed) return Promise.resolve();
    if (this.syncing) return this.syncing;
    this.syncing = this.reconcile().finally(() => { this.syncing = undefined; });
    return this.syncing;
  }

  private async reconcile(): Promise<void> {
    const ids = new Set(this.store.bindings()
      .filter(([, binding]) => authorized(this.config, { id: binding.chatId, type: binding.chatId > 0 ? "private" : "supergroup" }, { id: binding.userId }))
      .map(([, binding]) => binding.agentId).filter((id): id is string => !!id));
    for (const [id, stop] of this.stops) if (!ids.has(id)) { stop(); this.stops.delete(id); }
    for (const id of ids) {
      if (this.closed) return;
      if (this.stops.has(id)) continue;
      let text = "";
      let turn: string | null = null;
      let timer: ReturnType<typeof setTimeout> | undefined;
      let closed = false;
      let rendering = false;
      let generation = 0;
      const messages = new Map<string, number>();
      const render = async () => {
        if (closed || rendering) return;
        rendering = true;
        const frameGeneration = generation;
        try {
          for (const [key, binding] of this.store.bindings()) {
            if (binding.agentId !== id || !authorized(this.config, { id: binding.chatId, type: binding.chatId > 0 ? "private" : "supergroup" }, { id: binding.userId })) continue;
            if (closed || frameGeneration !== generation) break;
            const preview = `Live preview · final answer follows\n\n${text.slice(-3500)}`;
            const messageId = messages.get(key);
            try {
              if (messageId) await this.transport.edit(binding.chatId, messageId, preview);
              else {
                const created = await this.transport.send(binding.chatId, preview, binding.threadId);
                if (!closed && frameGeneration === generation) messages.set(key, created);
              }
            } catch { /* Final output is reconciled through the turn hook. */ }
          }
        } finally { rendering = false; }
      };
      const subscription = this.bridge.observe(id, (delta, turnId) => {
        if (turnId !== turn) { generation++; turn = turnId; text = ""; messages.clear(); }
        text = (text + delta).slice(-7000);
        if (!timer && !closed) timer = setTimeout(() => { timer = undefined; void render(); }, 1800);
      }, () => { generation++; text = ""; messages.clear(); });
      this.stops.set(id, () => { closed = true; if (timer) clearTimeout(timer); subscription(); });
      try { await subscription.ready; }
      catch { this.stops.get(id)?.(); this.stops.delete(id); }
    }
  }

  close(): void { this.closed = true; for (const stop of this.stops.values()) stop(); this.stops.clear(); }
}
