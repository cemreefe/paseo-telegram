# Telegram server adapter

`new PaseoBridge(api)` accepts the `PaseoApi` supplied by the server plugin context. Import the bridge and its types from `server/paseo.ts`.

- `workspaces(): Promise<WorkspaceSummary[]>` returns `{ id, name, projectId, projectName, directory, status }`. The directory may be `null`.
- `agents(workspaceId?: string): Promise<AgentSummary[]>` returns `{ id, workspaceId, title, provider, model, status }`. Workspace ID, title, and model may be `null`.
- `create(workspaceId, provider, title, idempotencyKey): Promise<AgentSummary>` creates an idle agent inside the selected workspace. `provider` accepts a `provider/model` selection or a provider ID with an advertised default model. A sole selectable model also works. `title` may be `null`.
- `send(agentId, text, mode, clientMessageId, attachments?): Promise<void>` sends `steer` or `interrupt` with the SDK message ID and optional attachments. Both start a turn on an idle agent. The SDK can interrupt on steer if the provider lacks steering. `queue` requires agent provenance in 0.18.1 and throws `UnsupportedPaseoOperationError` for Telegram messages. `canQueue(): false` reports native queue availability for Telegram messages.
- `stop(agentId): Promise<"canceled" | "unsupported">` feature-detects `cancel()` on the agent handle. Stock 0.18.1 has no such method and returns `"unsupported"`; a Paseo build carrying the upstream cancellation addition (PR #11123) is called and returns `"canceled"`. Provider failures reject and are reported without claiming success.
- `status(agentId): Promise<AgentStatus | null>` returns the agent summary plus `activeTurnId`, `lastError`, `archivedAt`, `modeId`, `pendingPermissions`, and `optionControls`. Pending permissions contain `id`, `name`, `kind`, `title`, and `description`.
- `providers(): Promise<ProviderSummary[]>` returns `{ provider, available, error }`.
- `models(provider, workspaceId?): Promise<ModelSummary[]>` returns `{ id, provider, label, isDefault, isSelectable }`. Pass the workspace ID for directory-specific discovery.
- `setOptions(agentId, patch): Promise<void>` accepts advertised toggle and select controls. Use `null` to reset an option. Changing an existing agent's provider, model, or session mode has no dedicated public setter in 0.18.1.
- `permission(agentId, requestId, allow): Promise<void>` submits a binary decision for a pending request. Questions and ambiguous explicit actions throw `UnsupportedPaseoOperationError`. The SDK submits the response without waiting for confirmation.
- `output(agentId, turnId?): Promise<string>` reads projected assistant text for the requested turn or the latest turn. It returns an empty string when there is no matching assistant text. Pass the hook's turn ID when available.
- `observe(agentId, onText, onError)` returns the SDK cleanup function with `.ready` and `.release()`. The text callback receives `(delta, turnId)` with a nullable turn ID. Subscribe before sending, await `.ready`, and use `output` to reconcile on completion. The SDK streams live updates. A reconnect or history replacement is reported to `onError` so callers can reconcile missed text.

## Attachments and local queues

The optional attachment argument is `readonly PaseoAttachment[]`. For a downloaded Telegram photo, pass `{ type: "image", mimeType: "image/jpeg", data: bytes.toString("base64") }`, using the actual MIME type. The bridge sends it through the SDK's `images` field. For a UTF-8 text document, pass `{ type: "text", mimeType: "text/plain", title: fileName, text: decodedText }`. The protocol also accepts `{ type: "uploaded_file", id, fileName, mimeType, size, path }` from a Paseo upload result. The public SDK exposes no file upload method, so Telegram byte buffers, file IDs, and URLs cannot be converted directly into that attachment.

The SDK lifecycle statuses are `initializing`, `idle`, `running`, `error`, and `closed`. For a locally managed queue, `status.status === "idle"`, `activeTurnId === null`, `archivedAt === null`, and an empty `pendingPermissions` array indicate an available agent at the time of the read. The SDK has no atomic send-if-idle operation. A turn from another client can start between a status check and `send`. An interrupt can cancel that new turn, and a steer can join it or interrupt it if steering is unavailable.
