import type {
  PaseoAgent,
  PaseoAgentHandle,
  PaseoAgentProvider,
  PaseoAgentSendOptions,
  PaseoAgentTimelineRefetchOptions,
  PaseoAgentTimelineSubscription,
  PaseoApi,
  PaseoWorkspace,
} from "@getpaseo/client";
import type { AgentPermissionResponse } from "@getpaseo/protocol/agent-types";
import type { AgentAttachment } from "@getpaseo/protocol/messages";

export type SendMode = NonNullable<PaseoAgentSendOptions["activeTurnBehavior"]>;
type SendImage = NonNullable<PaseoAgentSendOptions["images"]>[number];
export type PaseoAttachment = AgentAttachment | (SendImage & { type: "image" });
export type OptionValue = string | boolean | null;

export interface WorkspaceSummary {
  id: string;
  name: string;
  projectId: string;
  projectName: string;
  directory: string | null;
  status: PaseoWorkspace["status"];
}

export interface AgentSummary {
  id: string;
  workspaceId: string | null;
  title: string | null;
  provider: PaseoAgentProvider;
  model: string | null;
  status: PaseoAgent["status"];
}

type PendingPermission = PaseoAgent["pendingPermissions"][number];

/**
 * The optional handle cancellation from the upstream SDK addition. Stock 0.18.1
 * omits it, so callers must feature-detect at runtime.
 */
type CancellableHandle = { cancel?: () => Promise<void> };
export type StopResult = "canceled" | "unsupported";

export interface PermissionSummary {
  id: string;
  name: string;
  kind: PendingPermission["kind"];
  title: string | null;
  description: string | null;
}

export type OptionControl = {
  key: string;
  label: string;
} & (
  | { type: "toggle"; value: boolean | null }
  | { type: "select"; value: string | null; choices: { value: string; label: string }[] }
);

export interface AgentStatus extends AgentSummary {
  activeTurnId: string | null;
  lastError: string | null;
  archivedAt: string | null;
  modeId: string | null;
  pendingPermissions: PermissionSummary[];
  optionControls: OptionControl[];
}

export interface ProviderSummary {
  provider: PaseoAgentProvider;
  available: boolean;
  error: string | null;
}

export interface ModelSummary {
  id: string;
  provider: PaseoAgentProvider;
  label: string;
  isDefault: boolean;
  isSelectable: boolean;
}

export class UnsupportedPaseoOperationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "UnsupportedPaseoOperationError";
  }
}

const DIRECTORY_PAGE_SIZE = 100;
const TIMELINE_PAGE_SIZE = 100;

function summarizeAgent(agent: PaseoAgent): AgentSummary {
  const { id, title, provider, model, status } = agent;
  return { id, workspaceId: agent.workspaceId ?? null, title, provider, model, status };
}

function summarizeStatus(agent: PaseoAgent): AgentStatus {
  return {
    ...summarizeAgent(agent),
    activeTurnId: agent.activeTurn?.turnId ?? null,
    lastError: agent.lastError ?? null,
    archivedAt: agent.archivedAt ?? null,
    modeId: agent.currentModeId,
    pendingPermissions: agent.pendingPermissions.map(({ id, name, kind, title, description }) => ({
      id, name, kind, title: title ?? null, description: description ?? null,
    })),
    optionControls: (agent.controls ?? []).map((control): OptionControl => {
      const { key, label, type } = control;
      const value = agent.options?.[key] ?? control.defaultValue;
      if (type === "toggle") {
        return { key, label, type, value: typeof value === "boolean" ? value : null };
      }
      return {
        key, label, type,
        value: typeof value === "string" ? value : null,
        choices: control.choices.map(({ value, label }) => ({ value, label })),
      };
    }),
  };
}

type DirectoryPage<Entry> = {
  entries: Entry[];
  pageInfo: { hasMore: boolean; nextCursor: string | null };
};

async function directoryEntries<Entry>(
  list: (cursor?: string) => Promise<DirectoryPage<Entry>>,
): Promise<Entry[]> {
  const entries: Entry[] = [];
  const visited = new Set<string>();
  let cursor: string | undefined;
  for (;;) {
    const page = await list(cursor);
    entries.push(...page.entries);
    if (!page.pageInfo.hasMore) return entries;
    const next = page.pageInfo.nextCursor;
    if (!next || visited.has(next)) throw new Error("Paseo returned an invalid directory cursor");
    visited.add(next);
    cursor = next;
  }
}

export class PaseoBridge {
  constructor(private readonly api: PaseoApi) {}

  async workspaces(): Promise<WorkspaceSummary[]> {
    const workspaces = await directoryEntries((cursor) =>
      this.api.workspaces.list({ page: { limit: DIRECTORY_PAGE_SIZE, cursor } }),
    );
    return workspaces.map((workspace) => ({
      id: workspace.id,
      name: workspace.name,
      projectId: workspace.projectId,
      projectName: workspace.projectDisplayName,
      directory: workspace.workspaceDirectory ?? null,
      status: workspace.status,
    }));
  }

  async agents(workspaceId?: string): Promise<AgentSummary[]> {
    const entries = await directoryEntries((cursor) =>
      this.api.agents.list({ page: { limit: DIRECTORY_PAGE_SIZE, cursor } }),
    );
    return entries.flatMap(({ agent }) => (
      workspaceId === undefined || agent.workspaceId === workspaceId ? [summarizeAgent(agent)] : []
    ));
  }

  async create(
    workspaceId: string,
    provider: string,
    title: string | null,
    idempotencyKey: string,
  ): Promise<AgentSummary> {
    if (!idempotencyKey.trim()) throw new Error("Agent creation requires an idempotency key");
    if (!provider.includes("/")) {
      const selectable = (await this.models(provider, workspaceId)).filter((model) => model.isSelectable);
      const model = selectable.find((entry) => entry.isDefault) ?? (selectable.length === 1 ? selectable[0] : undefined);
      if (!model) throw new Error(`Choose a model for ${provider} using provider/model`);
      provider = `${provider}/${model.id}`;
    }
    const agent = await this.api.workspaces.ref(workspaceId).agents.create({
      config: { provider }, title, idempotencyKey,
    });
    const snapshot = agent.current();
    if (!snapshot) throw new Error(`Paseo returned no snapshot for created agent ${agent.id}`);
    return summarizeAgent(snapshot);
  }

  canQueue(): false {
    return false;
  }

  async send(
    agentId: string,
    text: string,
    mode: SendMode,
    clientMessageId: string,
    attachments: readonly PaseoAttachment[] = [],
  ): Promise<void> {
    if (mode === "queue") {
      throw new UnsupportedPaseoOperationError("Paseo's native queue requires an agent sender");
    }
    if (!clientMessageId.trim()) throw new Error("Sending a message requires a client message ID");
    const images: SendImage[] = [];
    const otherAttachments: AgentAttachment[] = [];
    for (const attachment of attachments) {
      if (attachment.type === "image") {
        images.push({ data: attachment.data, mimeType: attachment.mimeType });
      } else {
        otherAttachments.push(attachment);
      }
    }
    await this.api.agents.ref(agentId).send(text, {
      activeTurnBehavior: mode,
      messageId: clientMessageId,
      ...(images.length ? { images } : {}),
      ...(otherAttachments.length ? { attachments: otherAttachments } : {}),
    });
  }

  async stop(agentId: string): Promise<StopResult> {
    const agent = this.api.agents.ref(agentId) as PaseoAgentHandle & CancellableHandle;
    // Stock 0.18.1 has no handle cancellation. A build with the upstream `cancel()`
    // addition (PR #11123) exposes it, so detect instead of assuming either shape.
    if (typeof agent.cancel !== "function") return "unsupported";
    await agent.cancel.call(agent);
    return "canceled";
  }

  async status(agentId: string): Promise<AgentStatus | null> {
    const snapshot = await this.api.agents.ref(agentId).refresh();
    return snapshot ? summarizeStatus(snapshot.agent) : null;
  }

  async providers(): Promise<ProviderSummary[]> {
    const result = await this.api.providers.listAvailable();
    if (result.error) throw new Error(result.error);
    return result.providers.map(({ provider, available, error }) => ({
      provider, available, error: error ?? null,
    }));
  }

  async models(provider: PaseoAgentProvider, workspaceId?: string): Promise<ModelSummary[]> {
    let cwd: string | undefined;
    if (workspaceId !== undefined) {
      const workspace = await this.api.workspaces.ref(workspaceId).refresh();
      if (!workspace?.workspaceDirectory) throw new Error(`Workspace ${workspaceId} has no available directory`);
      cwd = workspace.workspaceDirectory;
    }
    const result = await this.api.providers.listModels(provider, cwd ? { cwd } : undefined);
    if (result.error) throw new Error(result.error);
    return (result.models ?? []).map(({ id, provider, label, isDefault, isSelectable }) => ({
      id, provider, label, isDefault: isDefault === true, isSelectable: isSelectable !== false,
    }));
  }

  async setOptions(agentId: string, patch: Readonly<Record<string, OptionValue>>): Promise<void> {
    const entries = Object.entries(patch);
    if (!entries.length) return;
    const agent = this.api.agents.ref(agentId);
    const { controls } = await this.requireAgent(agent);
    for (const [key, value] of entries) {
      const control = controls?.find((entry) => entry.key === key);
      if (!control) throw new UnsupportedPaseoOperationError(`Paseo does not advertise agent option ${key}`);
      if (value === null) continue;
      const valid = control.type === "toggle"
        ? typeof value === "boolean"
        : control.choices.some((choice) => choice.value === value);
      if (!valid) throw new Error(`Invalid value for Paseo agent option ${key}`);
    }
    await agent.setOptions(Object.fromEntries(entries));
  }

  async permission(agentId: string, requestId: string, allow: boolean): Promise<void> {
    const agent = this.api.agents.ref(agentId);
    const { pendingPermissions } = await this.requireAgent(agent);
    const request = pendingPermissions.find(({ id }) => id === requestId);
    if (!request) throw new Error(`Permission request ${requestId} is no longer pending`);
    if (request.kind === "question") {
      throw new UnsupportedPaseoOperationError("This Paseo question needs an answer in the app");
    }
    const behavior = allow ? "allow" : "deny";
    const actions = request.actions ?? [];
    const matchingActions = actions.filter((action) => action.behavior === behavior);
    if (actions.length && matchingActions.length !== 1) {
      throw new UnsupportedPaseoOperationError("Choose an explicit permission action in the Paseo app");
    }
    const selectedActionId = matchingActions[0]?.id;
    const response: AgentPermissionResponse = selectedActionId ? { behavior, selectedActionId } : { behavior };
    await agent.respondToPermission({ requestId, response });
  }

  async output(agentId: string, turnId?: string): Promise<string> {
    const { timeline } = this.api.agents.ref(agentId);
    const pieces: string[] = [];
    const result = () => pieces.reverse().join("\n\n").trim();
    let selectedTurn = turnId;
    let matchedTurn = false;
    let cursor: PaseoAgentTimelineRefetchOptions["cursor"];

    for (;;) {
      const page = await timeline.refetch({
        direction: cursor ? "before" : "tail",
        ...(cursor ? { cursor } : {}),
        limit: TIMELINE_PAGE_SIZE,
        projection: "projected",
        wholeTurns: true,
      });
      if (cursor && (page.epoch !== cursor.epoch || page.staleCursor || page.reset)) {
        throw new Error("Paseo timeline changed while reading the turn");
      }
      for (let index = page.entries.length - 1; index >= 0; index--) {
        const entry = page.entries[index];
        if (selectedTurn === undefined) {
          // Legacy rows have no turn ID. The latest user prompt bounds their reply.
          if (entry.turnId === undefined && entry.item.type === "user_message") return result();
          if (entry.turnId !== undefined && pieces.length) return result();
          selectedTurn = entry.turnId;
        }
        if (entry.turnId !== selectedTurn) {
          if (matchedTurn && entry.turnId !== undefined) return result();
          continue;
        }
        matchedTurn = selectedTurn !== undefined;
        if (entry.item.type === "assistant_message" && entry.item.text) pieces.push(entry.item.text);
      }
      if (!page.hasOlder) return result();
      if (!page.startCursor || (cursor && page.startCursor.seq >= cursor.seq)) {
        throw new Error("Paseo returned an invalid timeline cursor");
      }
      cursor = page.startCursor;
    }
  }

  observe(
    agentId: string,
    onText: (delta: string, turnId: string | null) => void,
    onError: (error: Error) => void,
  ): PaseoAgentTimelineSubscription {
    return this.api.agents.ref(agentId).timeline.subscribe(({ event }) => {
      switch (event.type) {
        case "timeline":
          if (event.item.type === "assistant_message" && event.item.text) {
            onText(event.item.text, event.turnId ?? null);
          }
          break;
        case "error":
        case "turn_failed":
          onError(new Error(event.error));
          break;
        case "subscription_restored":
          onError(new Error("Paseo timeline reconnected. Read turn output to recover missed text."));
          break;
        case "replacement":
          onError(new Error("Paseo timeline was replaced. Read turn output to refresh the text."));
          break;
      }
    });
  }

  private async requireAgent(agent: PaseoAgentHandle): Promise<PaseoAgent> {
    const snapshot = await agent.refresh();
    if (!snapshot) throw new Error(`Paseo agent ${agent.id} was not found`);
    return snapshot.agent;
  }
}
