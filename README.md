# MTcord

A Chromium and Firefox extension for searching, exporting, downloading and deleting your Discord messages. Part of Mick's Tools.

## Install

Download the package for your browser from [GitHub Releases](https://github.com/micknorj/mtcord/releases).

- **Chromium** — Extract the ZIP. Open the browser's extensions page, enable **Developer mode**, select **Load unpacked** and choose the extracted folder containing `manifest.json`. Keep the folder in place while the extension is installed.
- **Firefox 140+** — Open `about:debugging#/runtime/this-firefox`, choose **Load Temporary Add-on** and select the ZIP. Firefox removes the unsigned extension on restart. Android is outside the supported release targets.

## Use

Open a signed-in Discord tab, select **MTcord** in the browser toolbar and choose **Connect**. Select a server and channels or a direct message. Search by text or date and filter by author, media or files. Use **Load more** to see more results.

Select individual messages or all matches, then export their JSON or download their Discord-hosted attachments. Deletion is available for messages you own. MTcord checks ownership and shows the exact count before you confirm. Cancellation stops remaining work.

### Export format

A single-channel export is a JSON file. An export spanning multiple channels is a ZIP with one sanitized folder and `messages.json` per channel. Colliding folder names are disambiguated by channel ID. Messages are ordered oldest first.

`schemaVersion` is `1`. Each document has `server` (an ID and name, or `null` for direct messages), `channel` (an ID and name), and `messages`. Each message includes its ID, author `id`, `username` and `displayName`, timestamps, content, optional reply `messageId` and attachment metadata (`id`, `filename`, `contentType` and `size`). Attachment URLs and bytes are excluded.

## Privacy and permissions

When you choose **Connect**, the extension reads the session from your Discord tab and sends API requests directly to Discord. MTcord has no accounts, intermediary server, analytics or persistent application storage. MTcord saves no preferences. The token, results and selections stay in memory until you close the extension page. JSON exports omit credentials and internal state.

The extension uses `activeTab` for toolbar context, `discord.com` for session access and API requests, and `cdn.discordapp.com` and `media.discordapp.net` for attachment previews and downloads. Downloads omit browser credentials. External embedded media is excluded and attachment downloads are limited to 512 MB in memory per operation.

MTcord relies on Discord's private user-session interface. Changes to that interface can break compatibility. Discord's normal-account automation policy applies to this integration. [Discord policy](https://support.discord.com/hc/en-us/articles/115002192352-Automated-User-Accounts-Self-Bots)

Report security issues through the [security policy](SECURITY.md).

## Develop and package

Use Node.js 22.18 or later with npm. Keep the [design repository](https://github.com/micknorj/design) beside this checkout as `../design`. Development serves its two local stylesheets. Packaging embeds the same bytes and MIT notice in each ZIP and records their SHA-256 digests in `design-sha256.txt`. The extension makes no design-host requests. Rebuild both packages to adopt a design update.

```sh
npm ci
npm test
npm run package
npm audit
```

The package command type-checks, builds both browsers and writes versioned Chromium and Firefox ZIPs and `sha256sums.txt` in the repository root. Run `npm run verify:packages` to recheck archive contents and hashes. Both packages include the project and runtime dependency license terms.

For browser testing, open the Chromium build in `dist/chromium` as an unpacked extension or load `dist/firefox/manifest.json` temporarily in Firefox. Use offline fixtures for session, search, pagination, export, ownership checks and deletion cancellation. The Vite development server (`npm run dev`) previews the interface without a Discord session.

## Credits

MTcord derives from MIT-licensed [Discrub Classic](https://github.com/pratherbytecraft/discrub-ext) by Prather Bytecraft, baseline commit `86a2b4570a29432c2fb9355b5ba7bcb086d4d978`. It builds both browser packages from one source tree and uses React and fflate. See [third-party notices](third-party-notices.md) and the [MIT License](LICENSE).

MTcord is independent of Discord.
