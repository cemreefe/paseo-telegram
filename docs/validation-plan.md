# Live validation before cutover

Local tests and compiler validation do not establish Telegram end-to-end behavior. Use a separate test bot; never run Jep and this plugin against the same token.

1. Confirm the target daemon and explicitly approve trusted-plugin installation. Do not restart an active daemon to make environment changes without scheduling it.
2. Configure a private test chat, one allowed user, and a separate bot token in the daemon environment. Install the local directory and check `paseo plugin ls` and plugin logs.
3. Verify settings in wide and compact layouts and both light and dark themes. Save stale drafts from two clients and confirm conflict handling preserves them.
4. Select two agents from two chats/topics. Queue messages while the agents run, change selection, and confirm accepted work still reaches the original agent. Inspect and drop a waiting item.
5. Test steering with each intended provider; unsupported steering can interrupt. Verify `/stop` reports its limitation and does not claim success.
6. Trigger a harmless tool permission. Reject from Telegram, allow once, resolve in Paseo before tapping an old card, and tap cards as an unauthorized user. Unsupported questions must remain actionable in Paseo.
7. Send an image, a small document, an oversized file, a voice note, and a filename containing path separators. Confirm limits and private staging. Voice must not silently submit an empty prompt.
8. Interrupt network access during poll, message send, preview edit, permission answer, and final delivery. Confirm no token-bearing URL reaches logs. Use `/last` for latest output after a missed event.
9. Reload only the plugin with waiting work. Reconnect from settings and inspect `/queue_list`. Dispatching/uncertain records must not replay automatically. After verifying Paseo history, `/forget id` must unblock later work without resending or canceling anything.
10. Disable and re-enable the plugin. Confirm old pollers, timers, subscriptions, and locks release. Start a competing instance against the same state directory and confirm it refuses the lock; competing external bot polling must report an error rather than delete webhooks.

Do not enable group mode until all members understand that agent output and permission descriptions are visible to the group. A user allowlist restricts control, not readership.
