import { randomUUID } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import { basename, join } from "node:path";
import type { AgentAttachment } from "@getpaseo/protocol/messages";

export interface IncomingFile {
  file_id: string;
  file_size?: number;
  file_name?: string;
  mime_type?: string;
}

export async function saveAttachment(
  directory: string,
  file: IncomingFile,
  bytes: Uint8Array,
  maxBytes: number,
): Promise<AgentAttachment> {
  if (bytes.byteLength > maxBytes) throw new Error("Attachment exceeds the configured size limit.");
  await mkdir(directory, { recursive: true, mode: 0o700 });
  const id = randomUUID();
  const fileName = basename(file.file_name ?? "telegram-attachment").replace(/[^a-zA-Z0-9._-]/g, "_").slice(0, 120) || "attachment";
  const path = join(directory, `${id}-${fileName}`);
  await writeFile(path, bytes, { mode: 0o600, flag: "wx" });
  return { type: "uploaded_file", id, fileName, mimeType: file.mime_type ?? "application/octet-stream", size: bytes.byteLength, path };
}
