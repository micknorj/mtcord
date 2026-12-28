import type {
  Attachment,
  AttachmentKind,
  Channel,
  Message,
  SearchCriteria,
} from "../types.ts";

const MEDIA_PREFIXES = ["image/", "video/", "audio/"];
const MEDIA_EXTENSIONS = new Set([
  "avif", "bmp", "gif", "heic", "jpeg", "jpg", "png", "svg", "webp",
  "m4a", "mkv", "mov", "mp3", "mp4", "ogg", "opus", "wav", "webm",
]);
const COMPRESSED_MEDIA_EXTENSIONS = new Set([
  "jpg", "jpeg", "png", "gif", "webp", "avif", "heic",
  "mp4", "webm", "mov", "mkv",
  "mp3", "ogg", "opus", "m4a", "zip",
]);
const DATE_BOUND_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/;
const DISCORD_EPOCH_MS = 1420070400000n;

export const NON_DELETABLE_MESSAGE_TYPES: ReadonlySet<number> = new Set([
  1, 2, 3, 4, 5, 14, 15, 16, 17, 21, 32, 38, 39,
]);

export function isDeletableMessage(message: Message): boolean {
  return message.type === undefined || !NON_DELETABLE_MESSAGE_TYPES.has(message.type);
}

export function attachmentKind(attachment: Attachment): AttachmentKind {
  const type = attachment.content_type?.toLowerCase() ?? "";
  if (MEDIA_PREFIXES.some((prefix) => type.startsWith(prefix))) return "media";
  const extension = extensionOf(attachment.filename).slice(1).toLowerCase();
  return MEDIA_EXTENSIONS.has(extension) ? "media" : "file";
}

export function isCompressedMedia(filename: string): boolean {
  const extension = extensionOf(filename).slice(1).toLowerCase();
  return COMPRESSED_MEDIA_EXTENSIONS.has(extension);
}

export function parseDateBound(date: string, endOfDay = false): number | null {
  const match = DATE_BOUND_PATTERN.exec(date);
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const ms = Date.UTC(
    year,
    month - 1,
    day,
    endOfDay ? 23 : 0,
    endOfDay ? 59 : 0,
    endOfDay ? 59 : 0,
    endOfDay ? 999 : 0,
  );
  const check = new Date(ms);
  if (
    check.getUTCFullYear() !== year
    || check.getUTCMonth() !== month - 1
    || check.getUTCDate() !== day
  ) {
    return null;
  }
  return ms;
}

export function applyLocalFilters(
  messages: Message[],
  criteria: SearchCriteria,
  currentUserId: string,
): Message[] {
  const fromMs = criteria.fromDate ? parseDateBound(criteria.fromDate, false) : null;
  const toMs = criteria.toDate ? parseDateBound(criteria.toDate, true) : null;

  return messages.filter((message) => {
    if (criteria.myMessagesOnly && message.author.id !== currentUserId) return false;
    if (fromMs !== null || toMs !== null) {
      const timestampMs = Date.parse(message.timestamp);
      if (Number.isNaN(timestampMs)) return false;
      if (fromMs !== null && timestampMs < fromMs) return false;
      if (toMs !== null && timestampMs > toMs) return false;
    }
    if (!criteria.media && !criteria.files) return true;
    const kinds = new Set(message.attachments.map(attachmentKind));
    return (criteria.media && kinds.has("media")) || (criteria.files && kinds.has("file"));
  });
}

export function uniqueMessages(messages: Message[]): Message[] {
  const map = new Map<string, Message>();
  for (const message of messages) map.set(message.id, message);
  return [...map.values()].sort(
    (a, b) => (Date.parse(b.timestamp) || 0) - (Date.parse(a.timestamp) || 0),
  );
}

export function deletionCandidates(messages: Message[], currentUserId: string): Message[] {
  return messages.filter(
    (message) => message.author.id === currentUserId && isDeletableMessage(message),
  );
}

export function buildChannelMap(channels: Iterable<Channel>): Map<string, Channel> {
  const map = new Map<string, Channel>();
  for (const channel of channels) map.set(channel.id, channel);
  return map;
}

export function channelLabel(channel: Channel): string {
  if (channel.name) return channel.name;
  const names = channel.recipients?.map((recipient) => recipient.username).filter(Boolean);
  return names?.length ? names.join(", ") : `Conversation ${channel.id}`;
}

export function sanitizeFilename(input: string, fallback = "untitled"): string {
  const cleaned = input
    .normalize("NFKC")
    .replace(/\.\./g, "")
    .replace(/[<>:"/\\|?*\u0000-\u001f]/g, "-")
    .replace(/-+/g, "-")
    .replace(/[. ]+$/g, "")
    .replace(/^[. -]+/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 120);
  const candidate = cleaned || fallback;
  const reserved = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i;
  return reserved.test(candidate) ? `_${candidate}` : candidate;
}

export function extensionOf(filename: string): string {
  const match = /\.([a-z0-9]{1,12})$/i.exec(filename);
  return match ? `.${match[1].toLowerCase()}` : "";
}

export function sanitizedAttachmentFilename(attachment: Attachment): string {
  return sanitizeFilename(attachment.filename, "attachment");
}

export function uniquePath(
  baseFilename: string,
  usedPaths: Set<string>,
  folder = "",
): string {
  const ext = extensionOf(baseFilename);
  const stem = ext ? baseFilename.slice(0, -ext.length) : baseFilename;
  let candidate = `${folder}${baseFilename}`;
  let duplicate = 2;
  while (usedPaths.has(candidate)) {
    candidate = `${folder}${stem}-${duplicate}${ext}`;
    duplicate += 1;
  }
  usedPaths.add(candidate);
  return candidate;
}

export function attachmentFilename(
  message: Message,
  attachment: Attachment,
  sequence: number,
): string {
  const date = new Date(message.timestamp);
  const day = String(date.getUTCDate()).padStart(2, "0");
  const month = String(date.getUTCMonth() + 1).padStart(2, "0");
  const year = String(date.getUTCFullYear()).slice(-2);
  const author = sanitizeFilename(message.author.username, "user").replace(/\s+/g, "-");
  const sequenceText = String(sequence).padStart(3, "0");
  return `${author}-${day}-${month}-${year}-${sequenceText}${extensionOf(attachment.filename)}`;
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  const units = ["KB", "MB", "GB"];
  let value = bytes / 1024;
  let unit = units[0];
  for (let index = 1; index < units.length && value >= 1024; index += 1) {
    value /= 1024;
    unit = units[index];
  }
  return `${value.toFixed(value >= 10 ? 1 : 2)} ${unit}`;
}

export function toSnowflake(date: string, endOfDay = false): string {
  const parsed = parseDateBound(date, endOfDay);
  let ms = parsed;
  if (ms === null) {
    const suffix = endOfDay ? "T23:59:59.999Z" : "T00:00:00.000Z";
    const withSuffix = Date.parse(`${date}${suffix}`);
    ms = Number.isFinite(withSuffix) ? withSuffix : Date.parse(date);
  }
  if (!Number.isFinite(ms)) return "0";
  const delta = BigInt(Math.trunc(ms)) - DISCORD_EPOCH_MS;
  return (delta > 0n ? delta << 22n : 0n).toString();
}

export function safeDiscordUrl(value: string): boolean {
  try {
    const url = new URL(value);
    return url.protocol === "https:" && [
      "cdn.discordapp.com",
      "media.discordapp.net",
      "discord.com",
    ].includes(url.hostname);
  } catch {
    return false;
  }
}

export function publicAttachmentUrl(value: string): string | null {
  if (!safeDiscordUrl(value)) return null;
  const url = new URL(value);
  url.search = "";
  url.hash = "";
  return url.toString();
}
