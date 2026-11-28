// React Native's ambient AbortSignal declaration omits modern Node static helpers.
export const NodeAbortSignal = AbortSignal as unknown as {
  any(signals: AbortSignal[]): AbortSignal;
  timeout(milliseconds: number): AbortSignal;
};

export class TelegramError extends Error {
  constructor(readonly code: number, readonly retryAfter?: number) { super(`Telegram request failed (${code}).`); }
}
export function splitText(text: string, size = 4000): string[] {
  const result: string[] = [];
  while (text.length) {
    let end = Math.min(size, text.length);
    if (end < text.length && /[\uD800-\uDBFF]/.test(text[end - 1])) end--;
    result.push(text.slice(0, end)); text = text.slice(end);
  }
  return result.length ? result : [" "];
}
export class TelegramApi {
  constructor(private token: string, private request: typeof fetch = fetch) {}
  async call<T>(method: string, body: Record<string, unknown>, signal?: AbortSignal): Promise<T> {
    for (let attempt = 0; ; attempt++) {
      let response: Response;
      try {
        response = await this.request(`https://api.telegram.org/bot${this.token}/${method}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body), signal: signal ? NodeAbortSignal.any([signal, NodeAbortSignal.timeout(45_000)]) : NodeAbortSignal.timeout(45_000) });
      } catch { throw new TelegramError(0); }
      let envelope: { ok: boolean; result: T; error_code?: number; parameters?: { retry_after?: number } };
      try { envelope = await response.json() as typeof envelope; } catch { throw new TelegramError(response.status); }
      if (envelope.ok) return envelope.result;
      const code = envelope.error_code ?? response.status;
      const retry = envelope.parameters?.retry_after;
      if (code === 429 && retry && retry <= 30 && attempt < 2) { await delay(retry * 1000, signal); continue; }
      throw new TelegramError(code, retry);
    }
  }
  async download(fileId: string, maxBytes: number, signal?: AbortSignal): Promise<Uint8Array> {
    const file = await this.call<{ file_path?: string; file_size?: number }>("getFile", { file_id: fileId }, signal);
    if (!file.file_path || file.file_path.split("/").some(part => part === "..") || file.file_path.startsWith("/") || (file.file_size ?? 0) > maxBytes) throw new Error("Attachment unavailable or too large.");
    let response: Response;
    try { response = await this.request(`https://api.telegram.org/file/bot${this.token}/${file.file_path}`, { signal: signal ? NodeAbortSignal.any([signal, NodeAbortSignal.timeout(30_000)]) : NodeAbortSignal.timeout(30_000) }); }
    catch { throw new TelegramError(0); }
    if (!response.ok || !response.body) throw new TelegramError(response.status);
    if (Number(response.headers.get("content-length")) > maxBytes) { await response.body.cancel(); throw new Error("Attachment too large."); }
    const reader = response.body.getReader();
    const chunks: Uint8Array[] = []; let total = 0;
    try {
      for (;;) { const { done, value } = await reader.read(); if (done) break; total += value.byteLength; if (total > maxBytes) { await reader.cancel(); throw new Error("Attachment too large."); } chunks.push(value); }
    } catch { throw new Error("Attachment download failed or exceeds its size limit."); }
    const bytes = new Uint8Array(total); let offset = 0;
    for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.length; }
    return bytes;
  }
}
export function delay(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) { reject(new Error("Aborted")); return; }
    const abort = () => { clearTimeout(timer); reject(new Error("Aborted")); };
    const timer = setTimeout(() => { signal?.removeEventListener("abort", abort); resolve(); }, ms);
    signal?.addEventListener("abort", abort, { once: true });
  });
}
