# Security policy

The latest published release receives security fixes. Use [GitHub private vulnerability reporting](https://github.com/micknorj/mtcord/security/advisories/new) when it is available. Include the extension version, browser, reproduction steps and sanitized evidence. Keep tokens, cookies, private messages and signed attachment URLs out of reports.

The [README](README.md#privacy-and-permissions) describes session access, host permissions, storage and export boundaries. MTcord uses `activeTab` and `scripting` strictly on demand when you click **Connect**, validates message senders to the extension origin, and keeps session tokens, results and selections strictly in memory with zero telemetry or persistent storage.

Message content and metadata are rendered strictly as text. Export paths and attachment filenames are sanitized, fresh attachment CDN URL refreshes are requested directly from `discord.com`, and attachment previews and downloads are restricted to Discord's media hosts (`cdn.discordapp.com` and `media.discordapp.net`) without browser credentials.

Deletion filters out non-deletable system messages, verifies message ownership and requires confirmation of the exact count. It runs sequentially. A rate-limit response can be retried after the specified delay. An ambiguous failure is reported without retry. Cancellation leaves completed operations in place.
