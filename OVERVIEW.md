# Paseo Telegram

Control Paseo agents from an allowlisted Telegram account. Select workspaces and agents separately in each chat or forum topic. Send prompts, steer a running turn, inspect status, upload images and documents, and respond to supported tool permission requests.

The daemon-side plugin polls Telegram. An explicit user allowlist is required. Groups are off by default and require both chat and user allowlists. Inline actions expire and are tied to their user, chat, topic, message, and exact target.

## Setup

Requires Paseo 0.18.1 and a separate Telegram bot token available in the daemon process environment as `PASEO_TELEGRAM_BOT_TOKEN`. Tokens are not saved in the plugin settings. Configure the token variable name, your numeric Telegram user ID, and an optional default provider/model in the plugin settings. Enable, save, and connect. Reconnect from settings after a plugin or daemon restart if no agent lifecycle event has bootstrapped the connection.

## Capabilities and limits

Queued messages are persisted locally and retain their originally selected agent. The public SDK does not provide native human queueing. Turn cancellation exists only in builds that carry the upstream `cancel()` addition (PR #11123); `/stop` detects it at runtime and otherwise reports the limitation. Send-after dispatch checks for idle state but cannot exclude races with other clients. Uncertain dispatches require manual inspection. Stop always remains available in Paseo itself.

Assistant text is streamed as best-effort previews and reconciled on live turn completion. Questions and unsupported permission types remain in Paseo. Voice transcription, Git push, arbitrary file exports, and destructive workspace controls are not included.

## Data and permissions

This is trusted, unsandboxed daemon code. Authorized bot users can prompt agents with their configured privileges. Messages, output, permission descriptions, filenames, and uploaded bytes pass through Telegram. Group members can see messages even if they cannot control the bot. Local private state stores routing, queued prompts, offsets, and action records. Downloaded attachments remain in private local staging until manually cleaned after use. No exactly-once delivery or replay of missed lifecycle events is promised.
