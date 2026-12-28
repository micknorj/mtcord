import {
  strToU8,
  zip,
  Zip,
  ZipDeflate,
  ZipPassThrough,
  type AsyncZippable,
} from "fflate";
import type {
  ArchiveMessage,
  Attachment,
  AttachmentKind,
  Channel,
  Guild,
  Message,
  OperationFailure,
} from "../types.ts";
import {
  attachmentKind,
  buildChannelMap,
  channelLabel,
  isCompressedMedia,
  publicAttachmentUrl,
  safeDiscordUrl,
  sanitizeFilename,
  sanitizedAttachmentFilename,
  uniquePath,
} from "./utils.ts";

const MAX_DOWNLOAD_BYTES = 512 * 1024 * 1024;
const ZIP_CHUNK_BYTES = 256 * 1024;
const OBJECT_URL_REVOKE_DELAY_MS = 1_500;

export interface ExportContext {
  guild: Guild | null;
  channels: Channel[];
  channelMap?: ReadonlyMap<string, Channel>;
}

export interface DownloadResult {
  completed: number;
  failures: OperationFailure[];
}

export type AttachmentUrlRefresher = (
  urls: string[],
  signal?: AbortSignal,
) => Promise<Map<string, string>>;

export interface DownloadOptions {
  refreshUrls?: AttachmentUrlRefresher;
  fetchImpl?: typeof fetch;
  saveBlobImpl?: (blob: Blob, filename: string) => void;
  maxBytes?: number;
}

const pendingObjectUrls = new Map<string, ReturnType<typeof globalThis.setTimeout>>();
let pagehideRegistered = false;

export function archiveMessage(message: Message): ArchiveMessage {
  return {
    id: message.id,
    author: {
      id: message.author.id,
      username: message.author.username,
      displayName: message.author.global_name ?? null,
    },
    timestamp: new Date(message.timestamp).toISOString(),
    editedTimestamp: message.edited_timestamp
      ? new Date(message.edited_timestamp).toISOString()
      : null,
    content: message.content,
    replyTo: message.message_reference?.message_id
      ? { messageId: message.message_reference.message_id }
      : null,
    attachments: message.attachments.map((attachment) => ({
      id: attachment.id,
      filename: sanitizeFilename(attachment.filename, "attachment"),
      contentType: attachment.content_type ?? null,
      size: attachment.size,
    })),
  };
}

export function resolveChannelFolders(
  channelIds: Iterable<string>,
  channelMap: ReadonlyMap<string, Channel>,
): Map<string, string> {
  const folders = new Map<string, string>();
  const usedFolders = new Set<string>();

  for (const channelId of channelIds) {
    if (folders.has(channelId)) continue;
    const channel = channelMap.get(channelId);
    const baseName = sanitizeFilename(
      channel ? channelLabel(channel) : channelId,
      "channel",
    );
    let folder = baseName;
    if (usedFolders.has(folder.toLowerCase())) {
      const idSuffix = `-${sanitizeFilename(channelId, "id")}`;
      const trimmedBase = baseName.slice(0, Math.max(1, 120 - idSuffix.length));
      folder = sanitizeFilename(`${trimmedBase}${idSuffix}`, `channel${idSuffix}`);
      let suffix = 2;
      while (usedFolders.has(folder.toLowerCase())) {
        const numericSuffix = `${idSuffix}-${suffix}`;
        const truncatedBase = baseName.slice(0, Math.max(1, 120 - numericSuffix.length));
        folder = sanitizeFilename(
          `${truncatedBase}${numericSuffix}`,
          `channel${numericSuffix}`,
        );
        suffix += 1;
      }
    }
    usedFolders.add(folder.toLowerCase());
    folders.set(channelId, folder);
  }

  return folders;
}

export function createJsonFiles(
  messages: Message[],
  context: ExportContext,
): Record<string, Uint8Array> {
  const files: Record<string, Uint8Array> = {};
  const channelMap = context.channelMap ?? buildChannelMap(context.channels);
  const byChannel = groupByChannel(messages);
  const multipleChannels = byChannel.size > 1;
  const channelFolders = multipleChannels
    ? resolveChannelFolders(byChannel.keys(), channelMap)
    : null;

  for (const [channelId, channelMessages] of byChannel) {
    const channel = channelMap.get(channelId);
    const payload = {
      schemaVersion: 1,
      server: context.guild
        ? { id: context.guild.id, name: context.guild.name }
        : null,
      channel: { id: channelId, name: channel ? channelLabel(channel) : channelId },
      messages: channelMessages
        .slice()
        .sort((a, b) => Date.parse(a.timestamp) - Date.parse(b.timestamp))
        .map(archiveMessage),
    };
    const path = channelFolders
      ? `${channelFolders.get(channelId) ?? sanitizeFilename(channelId, "channel")}/messages.json`
      : "messages.json";
    files[path] = strToU8(`${JSON.stringify(payload, null, 2)}\n`);
  }

  return files;
}

export async function createZipArchive(
  files: Record<string, Uint8Array>,
  signal?: AbortSignal,
): Promise<Uint8Array> {
  if (signal?.aborted) throw createAbortError();

  try {
    return await zipAsync(files, signal);
  } catch (error) {
    if (isAbortError(error) || signal?.aborted) {
      throw createAbortError();
    }
    return await zipChunkedFallback(files, signal);
  }
}

export async function exportJson(
  messages: Message[],
  context: ExportContext,
  signal?: AbortSignal,
  saveBlobImpl: (blob: Blob, filename: string) => void = saveBlob,
): Promise<void> {
  if (signal?.aborted) throw createAbortError();

  const files = createJsonFiles(messages, context);
  const entries = Object.entries(files);
  if (entries.length === 0) return;

  const scopeName = resolveScopeName(context, "mtcord-export");
  if (entries.length === 1) {
    saveBlobImpl(
      new Blob([entries[0][1] as BlobPart], { type: "application/json" }),
      `${scopeName}.json`,
    );
  } else {
    const archive = await createZipArchive(files, signal);
    if (signal?.aborted) throw createAbortError();
    saveBlobImpl(
      new Blob([archive as BlobPart], { type: "application/zip" }),
      `${scopeName}.zip`,
    );
  }
}

export async function downloadAttachments(
  messages: Message[],
  context: ExportContext,
  kind: AttachmentKind,
  signal: AbortSignal,
  onProgress: (completed: number, total: number, failed: number) => void,
  options?: DownloadOptions,
): Promise<DownloadResult> {
  const candidates: Array<{ message: Message; attachment: Attachment }> = [];
  for (const message of messages) {
    for (const attachment of message.attachments) {
      if (attachmentKind(attachment) === kind) candidates.push({ message, attachment });
    }
  }

  if (candidates.length === 0) return { completed: 0, failures: [] };
  if (signal.aborted) throw createAbortError();

  let refreshedUrls = new Map<string, string>();
  if (options?.refreshUrls) {
    const validUrls: string[] = [];
    const seenUrls = new Set<string>();
    for (const { attachment } of candidates) {
      if (safeDiscordUrl(attachment.url) && !seenUrls.has(attachment.url)) {
        seenUrls.add(attachment.url);
        validUrls.push(attachment.url);
      }
    }
    if (validUrls.length > 0) {
      try {
        refreshedUrls = await options.refreshUrls(validUrls, signal);
      } catch (error) {
        if (isAbortError(error) || signal.aborted) throw createAbortError();
        refreshedUrls = new Map<string, string>();
      }
    }
  }

  const channelMap = context.channelMap ?? buildChannelMap(context.channels);
  const candidateChannelIds = new Set<string>();
  for (const { message } of candidates) {
    candidateChannelIds.add(message.channel_id);
  }
  const channelFolders = candidateChannelIds.size > 1
    ? resolveChannelFolders(candidateChannelIds, channelMap)
    : null;

  const saveFn = options?.saveBlobImpl ?? saveBlob;
  const maxBytes = options?.maxBytes ?? MAX_DOWNLOAD_BYTES;
  const limitMessage = memoryLimitMessage(maxBytes);

  const files: Record<string, Uint8Array> = {};
  const failures: OperationFailure[] = [];
  const paths = new Set<string>();
  let completed = 0;
  let totalBytes = 0;

  for (const candidate of candidates) {
    if (signal.aborted) throw createAbortError();
    const { message, attachment } = candidate;
    const baseFilename = sanitizedAttachmentFilename(attachment);
    const folderName = channelFolders?.get(message.channel_id);
    const folder = folderName ? `${folderName}/` : "";

    const refreshed = refreshedUrls.get(attachment.url);
    const downloadUrl = refreshed && safeDiscordUrl(refreshed)
      ? refreshed
      : attachment.url;

    try {
      if (!safeDiscordUrl(downloadUrl)) {
        throw new Error("Unsupported attachment host");
      }
      if (attachment.size > maxBytes || totalBytes + attachment.size > maxBytes) {
        throw new Error(limitMessage);
      }
      const response = options?.fetchImpl
        ? await options.fetchImpl(downloadUrl, { signal, credentials: "omit" })
        : await globalThis.fetch(downloadUrl, { signal, credentials: "omit" });
      if (!response.ok) throw new Error(`Download failed (${response.status})`);
      const declaredSize = Number(response.headers.get("content-length") ?? 0);
      if (
        Number.isFinite(declaredSize) &&
        declaredSize > 0 &&
        (declaredSize > maxBytes || totalBytes + declaredSize > maxBytes)
      ) {
        throw new Error(limitMessage);
      }
      const bytes = new Uint8Array(await response.arrayBuffer());
      if (bytes.byteLength > maxBytes || totalBytes + bytes.byteLength > maxBytes) {
        throw new Error(limitMessage);
      }
      totalBytes += bytes.byteLength;
      const path = uniquePath(baseFilename, paths, folder);
      files[path] = bytes;
      completed += 1;
    } catch (error) {
      if (isAbortError(error) || signal.aborted) throw createAbortError();
      failures.push({
        item: publicAttachmentUrl(attachment.url) ? attachment.filename : "Unsupported attachment",
        reason: error instanceof Error ? error.message : "Download failed",
      });
    }
    onProgress(completed, candidates.length, failures.length);
  }

  if (signal.aborted) throw createAbortError();

  const entries = Object.entries(files);
  if (entries.length === 1) {
    const filename = entries[0][0].split("/").at(-1) ?? "attachment";
    saveFn(
      new Blob([entries[0][1] as BlobPart]),
      sanitizeFilename(filename, "attachment"),
    );
  } else if (entries.length > 1) {
    const scopeName = resolveScopeName(context, "mtcord-download");
    const archive = await createZipArchive(files, signal);
    if (signal.aborted) throw createAbortError();
    saveFn(
      new Blob([archive as BlobPart], { type: "application/zip" }),
      `${scopeName}.zip`,
    );
  }

  return { completed, failures };
}

export function revokePendingObjectUrls(): void {
  for (const [url, timer] of pendingObjectUrls) {
    globalThis.clearTimeout(timer);
    pendingObjectUrls.delete(url);
    URL.revokeObjectURL(url);
  }
}

function groupByChannel(messages: Message[]): Map<string, Message[]> {
  const groups = new Map<string, Message[]>();
  for (const message of messages) {
    let bucket = groups.get(message.channel_id);
    if (!bucket) {
      bucket = [];
      groups.set(message.channel_id, bucket);
    }
    bucket.push(message);
  }
  return groups;
}

function resolveScopeName(context: ExportContext, fallback: string): string {
  const firstChannel = context.channels[0];
  const rawName = context.guild?.name ?? (firstChannel ? channelLabel(firstChannel) : "");
  return sanitizeFilename(rawName, fallback);
}

function memoryLimitMessage(maxBytes: number): string {
  return maxBytes === MAX_DOWNLOAD_BYTES
    ? "Download exceeds the 512 MB memory limit"
    : "Download exceeds the memory limit";
}

function createAbortError(): DOMException {
  return new DOMException("Cancelled", "AbortError");
}

function isAbortError(error: unknown): boolean {
  return error instanceof DOMException && error.name === "AbortError";
}

function zipAsync(
  files: Record<string, Uint8Array>,
  signal?: AbortSignal,
): Promise<Uint8Array> {
  if (signal?.aborted) {
    return Promise.reject(createAbortError());
  }

  const zippable: AsyncZippable = {};
  for (const [path, bytes] of Object.entries(files)) {
    const level: 0 | 6 = isCompressedMedia(path) ? 0 : 6;
    zippable[path] = [bytes, { level }];
  }

  return new Promise<Uint8Array>((resolve, reject) => {
    let settled = false;
    let terminate: (() => void) | null = null;

    const cleanup = () => {
      signal?.removeEventListener("abort", onAbort);
    };

    const onAbort = () => {
      if (settled) return;
      settled = true;
      cleanup();
      try {
        terminate?.();
      } catch {
        // Ignore worker termination errors during cancellation.
      }
      reject(createAbortError());
    };

    signal?.addEventListener("abort", onAbort, { once: true });

    try {
      terminate = zip(zippable, (err, data) => {
        if (settled) return;
        settled = true;
        cleanup();
        if (err) {
          reject(err);
          return;
        }
        resolve(data);
      });
      if (signal?.aborted) {
        try {
          terminate();
        } catch {
          // Ignore worker termination errors during cancellation.
        }
      }
    } catch (error) {
      if (settled) return;
      settled = true;
      cleanup();
      reject(error);
    }
  });
}

async function zipChunkedFallback(
  files: Record<string, Uint8Array>,
  signal?: AbortSignal,
): Promise<Uint8Array> {
  if (signal?.aborted) throw createAbortError();

  const chunks: Uint8Array[] = [];
  let totalLength = 0;

  let settled = false;
  let resolveArchive!: (data: Uint8Array) => void;
  let rejectArchive!: (error: unknown) => void;

  const done = new Promise<Uint8Array>((resolve, reject) => {
    resolveArchive = resolve;
    rejectArchive = reject;
  });

  const archive = new Zip((err, chunk, final) => {
    if (settled) return;
    if (err) {
      settled = true;
      rejectArchive(err);
      return;
    }
    if (chunk.byteLength > 0) {
      chunks.push(chunk);
      totalLength += chunk.byteLength;
    }
    if (final) {
      settled = true;
      resolveArchive(concatUint8Arrays(chunks, totalLength));
    }
  });

  const onAbort = () => {
    if (settled) return;
    settled = true;
    rejectArchive(createAbortError());
  };

  signal?.addEventListener("abort", onAbort, { once: true });

  try {
    for (const [path, bytes] of Object.entries(files)) {
      if (signal?.aborted) {
        throw createAbortError();
      }
      const entry = isCompressedMedia(path)
        ? new ZipPassThrough(path)
        : new ZipDeflate(path, { level: 6 });
      archive.add(entry);

      if (bytes.byteLength === 0) {
        entry.push(bytes, true);
      } else {
        for (let offset = 0; offset < bytes.byteLength; offset += ZIP_CHUNK_BYTES) {
          if (signal?.aborted) {
            throw createAbortError();
          }
          const end = Math.min(offset + ZIP_CHUNK_BYTES, bytes.byteLength);
          const finalChunk = end >= bytes.byteLength;
          entry.push(bytes.subarray(offset, end), finalChunk);
          if (!finalChunk) {
            await yieldToEventLoop(signal);
          }
        }
      }
      await yieldToEventLoop(signal);
    }

    if (signal?.aborted) {
      throw createAbortError();
    }
    archive.end();
    return await done;
  } catch (error) {
    void done.catch(() => {});
    if (isAbortError(error) || signal?.aborted) {
      throw createAbortError();
    }
    throw error;
  } finally {
    signal?.removeEventListener("abort", onAbort);
  }
}

function concatUint8Arrays(chunks: Uint8Array[], totalLength: number): Uint8Array {
  if (chunks.length === 1 && chunks[0].byteLength === totalLength) {
    return chunks[0];
  }
  const output = new Uint8Array(totalLength);
  let offset = 0;
  for (const chunk of chunks) {
    output.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return output;
}

function yieldToEventLoop(signal?: AbortSignal): Promise<void> {
  if (signal?.aborted) return Promise.reject(createAbortError());
  return new Promise<void>((resolve, reject) => {
    const onAbort = () => {
      globalThis.clearTimeout(timer);
      reject(createAbortError());
    };
    const timer = globalThis.setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, 0);
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

function registerPagehideCleanup(): void {
  if (pagehideRegistered || typeof window === "undefined") return;
  pagehideRegistered = true;
  window.addEventListener("pagehide", () => {
    pagehideRegistered = false;
    revokePendingObjectUrls();
  }, { once: true });
}

function saveBlob(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  try {
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = sanitizeFilename(filename, "download");
    anchor.rel = "noopener";
    anchor.click();
  } catch (error) {
    URL.revokeObjectURL(url);
    throw error;
  }

  registerPagehideCleanup();
  const timer = globalThis.setTimeout(() => {
    pendingObjectUrls.delete(url);
    URL.revokeObjectURL(url);
  }, OBJECT_URL_REVOKE_DELAY_MS);
  pendingObjectUrls.set(url, timer);
}
