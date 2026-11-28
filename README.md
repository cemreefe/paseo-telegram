# Paseo Telegram

A native Paseo plugin for controlling coding agents from Telegram. Built against the public Paseo 0.18.1 plugin and client APIs. This is a new implementation, not a fork of Jep or the older Telegram plugin.

## Safety and setup

The plugin starts disabled and rejects users not explicitly listed in its settings. No bot is connected by building or testing this project.

1. Create a separate bot with BotFather. Do not reuse a token currently polled by Jep or another client.
2. Set `PASEO_TELEGRAM_BOT_TOKEN` in the daemon process environment. The plugin settings hold the variable name, never the token. Restarting a daemon to change its environment can interrupt agents: schedule this yourself.
3. Run `npm ci --ignore-scripts` and `npm run check` in this directory.
4. Install this local directory with `paseo plugin install /absolute/path/to/paseo-telegram` only after approving the trusted-plugin boundary. If plugins are globally disabled, enabling them is a separate explicit action.
5. Open Settings > Plugins > Paseo Telegram. Add your numeric Telegram user ID. Leave groups disabled initially. Select a default `provider/model` for `/new` if desired, enable the bot, save, and press Connect / refresh.
6. Send `/start`, then `/workspaces` and `/agents` to the bot. Each chat or forum topic has an independent selection.

The SDK is provided to server handlers, not the entry setup function. After a plugin or daemon restart, open the settings screen and connect once. Agent lifecycle activity can also bootstrap the connection. This is a documented host-API limitation, not a background login service.

## Conversation controls

- `/workspaces`, `/agents`: choose the exact workspace and agent using expiring, user-scoped controls.
- `/new [title]`: create an agent using the selected workspace and configured provider/model.
- `/models`: discover selectable provider/model identifiers.
- `/status`: inspect the selected agent and its pending decisions. `/last` retrieves the latest assistant text, including after a missed completion notification.
- `/steer text`, `/interrupt text`: use Paseo's native human-message behavior. Unsupported steering can interrupt a provider.
- `/queue text`: persist send-after work bound to the agent selected when accepted.
- `/queue_list`, `/drop id`: inspect queued work and remove a waiting message. After checking Paseo, `/forget id` clears an uncertain delivery record; it neither cancels nor resends the work.
- `/unbind`: disconnect this chat/topic. Accepted queued messages retain their original destination.
- `/stop`: stops the current turn when the running Paseo build exposes handle cancellation. On stock 0.18.1 it says so, links the upstream proposal, and sends you back to Paseo. Nothing is archived, and no success is claimed.

Plain messages use the configured mode; the default is queue. Images and documents are downloaded with a size limit and staged as private files. Voice transcription is not included. Structured questions and unsupported permission decisions remain in Paseo rather than being converted into ordinary prompts.

## Important limits

Paseo 0.18.1 does not expose native human-message queueing through its public SDK. The plugin checks for an idle agent and dispatches one persistent item, then waits for the next turn outcome. Another client can race the idle check; use Paseo's UI when atomic cross-client queue semantics matter. Uncertain dispatches are retained for inspection and never replayed automatically.

Stock Paseo 0.18.1 also does not expose turn cancellation or changing an existing agent's provider/model through the public agent handle. `/stop` detects the optional `cancel()` addition at runtime, so the plugin works with or without it. This plugin does not fake provenance, archive an agent to simulate Stop, or import private host internals.

### Optional: working turn cancellation

`/stop` works by feature detection, not by a version check:

- On stock Paseo 0.18.1, the agent handle has no `cancel()`. `/stop` replies that this build does not expose cancellation and points to Paseo. It does not archive the agent or guess.
- On a Paseo build that carries the handle `cancel()` addition, `/stop` calls it and reports that a stop was requested. The plugin needs no rebuild or configuration change; the host supplies `PaseoApi` at runtime.

The addition is proposed upstream in [getpaseo/paseo#11123](https://github.com/getpaseo/paseo/pull/11123). Until a release includes it, running a daemon built from that branch is enough for `/stop` to become live. Provider errors during a stop are reported as failures, never as success.

Lifecycle hooks are live and best effort. Missed final-output events during downtime are not a durable daemon outbox. `/status` reconciles current pending permissions; `/last` retrieves the latest assistant text. Use Paseo to inspect older transcripts. Telegram delivery is not exactly-once: uncertain output attempts are not silently retried. Live previews are best effort and separate from final answers.

Lists currently show the first 40 results; select a workspace to narrow the agent list. No Git push, workspace deletion, arbitrary file export, automatic topic deletion, or arbitrary shell command interface is included.

## Data and trust

Plugins are trusted, unsandboxed code with the daemon user's file and network access. Authorized Telegram users can prompt agents with those agents' configured privileges. Group mode requires an explicit chat allowlist as well as a user allowlist; agent output and permission descriptions are visible to all group members, not just authorized actors. Keep sensitive agents in private chats.

Messages, agent output, permission descriptions, filenames, and uploaded bytes pass through Telegram. Bot tokens are sent only to Telegram's Bot API. The local private state contains routes, callback actions, update offsets, dedupe records, and queued prompt text. Attachments are staged under the state directory and are not automatically deleted while agents may still reference them; review and clean them when no longer needed. State is plaintext local JSON, not encrypted secret storage. Do not commit it. A `poller.lock` file prevents concurrent instances in one state directory. A process crash can leave that lock behind: verify the recorded process is no longer the bot before removing the lock locally. The plugin never steals a lock automatically. Recent dedupe records are bounded to 20,000 entries; this is not an unbounded exactly-once journal.

## Development

`npm run check` runs strict typechecking and local fake-transport/SDK tests. `npm run check:plugin` validates both bundles using the installed Paseo CLI compiler without installing or starting the plugin. It does not prove live bot behavior. No live daemon installation or Telegram end-to-end test is performed automatically.

See `docs/jep-audit.md` for the source audit, evidence, and interaction changes. See `docs/adapter-contract.md` for the public SDK adapter's supported operations and limits.
