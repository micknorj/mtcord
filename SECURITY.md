# Security policy

The latest published release receives security fixes. Use [GitHub private vulnerability reporting](https://github.com/micknorj/mtcord/security/advisories/new) when it is available. Include the extension version, browser, reproduction steps and sanitized evidence. Keep tokens, cookies, private messages and signed attachment URLs out of reports.

The [README](README.md#privacy-and-permissions) describes session access, host permissions, storage and export boundaries. Message content is rendered as text. Export paths are sanitized and attachment requests are restricted to Discord's media hosts.

Deletion checks message ownership and requires confirmation of the exact count. It runs sequentially. A rate-limit response can be retried after the specified delay. An ambiguous failure is reported without retry. Cancellation leaves completed operations in place.
