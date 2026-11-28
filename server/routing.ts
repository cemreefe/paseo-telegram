export interface Conversation {
  chatId: number;
  threadId?: number;
  userId: number;
}

export interface AccessPolicy {
  allowedUserIds: string[];
  allowedChatIds: string[];
  allowGroups: boolean;
}

export function authorized(
  policy: AccessPolicy,
  chat: { id: number; type: string },
  user: { id: number; is_bot?: boolean } | undefined,
): boolean {
  if (!user || user.is_bot || !policy.allowedUserIds.includes(String(user.id))) return false;
  if (policy.allowedChatIds.length && !policy.allowedChatIds.includes(String(chat.id))) return false;
  return chat.type === "private" || (policy.allowGroups && policy.allowedChatIds.includes(String(chat.id)));
}

export function routeKey(chatId: number, threadId?: number): string {
  return `${chatId}:${threadId ?? 0}`;
}

export function parseCommand(text: string): { name: string; args: string } | null {
  const match = /^\/([a-z_]+)(?:@[a-z0-9_]+)?(?:\s+([\s\S]*))?$/i.exec(text.trim());
  return match ? { name: match[1].toLowerCase(), args: match[2]?.trim() ?? "" } : null;
}

export const HELP = [
  "Paseo · Telegram",
  "Each chat or topic has its own selected agent.",
  "",
  "/workspaces — select a workspace",
  "/agents — select an existing agent",
  "/new [title] — create an agent in the selected workspace",
  "/models — discover available providers/models",
  "/status — selected agent and pending requests",
  "/last — retrieve the latest assistant text",
  "/steer text — steer the current turn (may interrupt unsupported providers)",
  "/queue text — send after the current turn",
  "/queue_list — inspect waiting or uncertain work",
  "/drop id — remove a waiting message",
  "/forget id — clear an uncertain delivery after checking Paseo",
  "/interrupt text — interrupt and send",
  "/stop — stop the current turn when this Paseo build supports it",
  "/unbind — stop forwarding this conversation",
  "/help — this guide",
  "",
  "Plain messages use the configured send mode. Images and documents can accompany a caption.",
  "Voice transcription, arbitrary shell commands, and automatic permission approval are deliberately not enabled.",
].join("\n");
