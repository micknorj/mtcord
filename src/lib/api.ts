import type {
  Attachment,
  Channel,
  DiscordUser,
  Guild,
  Message,
  SearchCriteria,
  SearchCursor,
  SearchPage,
  SearchScope,
} from "../types.ts";
import { safeDiscordUrl, toSnowflake, uniqueMessages } from "./utils.ts";

const API = "https://discord.com/api/v10";
const PAGE_SIZE = 25;
const MAX_OFFSET = 9975;
const REFRESH_BATCH_SIZE = 50;
const DEFAULT_TIMEOUT_MS = 30_000;
const DEFAULT_MAX_RATE_LIMIT_RETRIES = 8;
const DEFAULT_MAX_INDEXING_RETRIES = 10;
const MIN_RETRY_DELAY_MS = 250;

export interface DiscordApiOptions {
  onRateLimit?: (waiting: boolean) => void;
  onIndexing?: (waiting: boolean) => void;
  timeoutMs?: number;
  maxRateLimitRetries?: number;
  maxIndexingRetries?: number;
  fetchImpl?: typeof fetch;
}

interface RequestConfig {
  allowIndexingRetry?: boolean;
  applyTimeout?: boolean;
}

export class ApiError extends Error {
  readonly status?: number;

  constructor(message: string, status?: number) {
    super(message);
    this.status = status;
  }
}

export function parseRetryAfterMs(
  response: Response,
  body?: { retry_after?: unknown } | null,
  defaultMs = 1000,
): number {
  if (
    body
    && typeof body.retry_after === "number"
    && Number.isFinite(body.retry_after)
    && body.retry_after >= 0
  ) {
    return Math.max(MIN_RETRY_DELAY_MS, Math.ceil(body.retry_after * 1000));
  }

  const header = response.headers.get("retry-after");
  if (header !== null) {
    const trimmed = header.trim();
    if (trimmed !== "") {
      const numericSeconds = Number(trimmed);
      if (Number.isFinite(numericSeconds) && numericSeconds >= 0) {
        return Math.max(MIN_RETRY_DELAY_MS, Math.ceil(numericSeconds * 1000));
      }
      const parsedDate = Date.parse(trimmed);
      if (Number.isFinite(parsedDate)) {
        return Math.max(MIN_RETRY_DELAY_MS, Math.max(0, parsedDate - Date.now()));
      }
    }
  }

  return Math.max(MIN_RETRY_DELAY_MS, defaultMs);
}

export class DiscordApi {
  private readonly token: string;

  private readonly onRateLimit?: (waiting: boolean) => void;

  private readonly onIndexing?: (waiting: boolean) => void;

  private readonly timeoutMs: number;

  private readonly maxRateLimitRetries: number;

  private readonly maxIndexingRetries: number;

  private readonly fetchImpl?: typeof fetch;

  constructor(
    token: string,
    optionsOrCallback?: DiscordApiOptions | ((waiting: boolean) => void),
  ) {
    const options: DiscordApiOptions = typeof optionsOrCallback === "function"
      ? { onRateLimit: optionsOrCallback }
      : (optionsOrCallback ?? {});
    this.token = token;
    this.onRateLimit = options.onRateLimit;
    this.onIndexing = options.onIndexing;
    this.timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    this.maxRateLimitRetries = options.maxRateLimitRetries ?? DEFAULT_MAX_RATE_LIMIT_RETRIES;
    this.maxIndexingRetries = options.maxIndexingRetries ?? DEFAULT_MAX_INDEXING_RETRIES;
    this.fetchImpl = options.fetchImpl;
  }

  private async request<T>(
    path: string,
    options: RequestInit = {},
    signal?: AbortSignal,
    config: RequestConfig = {},
  ): Promise<T> {
    const allowIndexingRetry = config.allowIndexingRetry ?? false;
    const applyTimeout = config.applyTimeout ?? true;
    let rateLimitRetries = 0;
    let indexingRetries = 0;

    for (;;) {
      if (signal?.aborted) {
        throw new DOMException("Cancelled", "AbortError");
      }

      const controller = applyTimeout && this.timeoutMs > 0 ? new AbortController() : null;
      let timedOut = false;
      let timer: ReturnType<typeof globalThis.setTimeout> | undefined;
      const onExternalAbort = () => controller?.abort();

      if (controller) {
        signal?.addEventListener("abort", onExternalAbort, { once: true });
        timer = globalThis.setTimeout(() => {
          timedOut = true;
          controller.abort();
        }, this.timeoutMs);
      }

      const cleanup = () => {
        if (timer !== undefined) {
          globalThis.clearTimeout(timer);
          timer = undefined;
        }
        if (controller) {
          signal?.removeEventListener("abort", onExternalAbort);
        }
      };

      try {
        const init: RequestInit = {
          ...options,
          signal: controller ? controller.signal : signal,
          headers: {
            Accept: "application/json",
            "Content-Type": "application/json",
            Authorization: this.token,
            ...options.headers,
          },
        };
        const response = this.fetchImpl
          ? await this.fetchImpl(`${API}${path}`, init)
          : await globalThis.fetch(`${API}${path}`, init);

        if (response.status === 202 && allowIndexingRetry) {
          const body = await readRetryBody(response);
          cleanup();
          if (signal?.aborted) {
            throw new DOMException("Cancelled", "AbortError");
          }
          if (timedOut) {
            throw new ApiError("Discord request timed out.");
          }
          indexingRetries += 1;
          if (indexingRetries > this.maxIndexingRetries) {
            throw new ApiError(
              "Discord is still indexing this channel. Try again shortly.",
              202,
            );
          }
          const delay = parseRetryAfterMs(response, body, 2000);
          this.onIndexing?.(true);
          try {
            await abortableDelay(delay, signal);
          } finally {
            this.onIndexing?.(false);
          }
          continue;
        }

        if (response.status === 429) {
          const body = await readRetryBody(response);
          cleanup();
          if (signal?.aborted) {
            throw new DOMException("Cancelled", "AbortError");
          }
          if (timedOut) {
            throw new ApiError("Discord request timed out.");
          }
          rateLimitRetries += 1;
          if (rateLimitRetries > this.maxRateLimitRetries) {
            throw new ApiError(
              "Discord rate limit persisted after multiple retries.",
              429,
            );
          }
          const delay = parseRetryAfterMs(response, body);
          this.onRateLimit?.(true);
          try {
            await abortableDelay(delay, signal);
          } finally {
            this.onRateLimit?.(false);
          }
          continue;
        }

        if (response.ok) {
          if (response.status === 204) return undefined as T;
          return (await response.json()) as T;
        }

        if (response.status === 401) throw new ApiError("Discord session expired.", 401);
        if (response.status === 403) throw new ApiError("Discord denied this action.", 403);
        throw new ApiError(`Discord request failed (${response.status}).`, response.status);
      } catch (error) {
        if (signal?.aborted) {
          throw new DOMException("Cancelled", "AbortError");
        }
        if (timedOut) {
          throw new ApiError("Discord request timed out.");
        }
        throw error;
      } finally {
        cleanup();
      }
    }
  }

  async currentUser(signal?: AbortSignal): Promise<DiscordUser> {
    const payload = await this.request<unknown>("/users/@me", {}, signal);
    if (!isDiscordUser(payload)) {
      throw new ApiError("Discord returned malformed user data.");
    }
    return payload;
  }

  async guilds(signal?: AbortSignal): Promise<Guild[]> {
    const payload = await this.request<unknown>("/users/@me/guilds", {}, signal);
    if (!Array.isArray(payload)) {
      throw new ApiError("Discord returned malformed server data.");
    }
    return payload.filter(isGuild);
  }

  async directMessages(signal?: AbortSignal): Promise<Channel[]> {
    const payload = await this.request<unknown>("/users/@me/channels", {}, signal);
    if (!Array.isArray(payload)) {
      throw new ApiError("Discord returned malformed channel data.");
    }
    return payload.filter(isChannel);
  }

  async channels(guildId: string, signal?: AbortSignal): Promise<Channel[]> {
    const payload = await this.request<unknown>(`/guilds/${guildId}/channels`, {}, signal);
    if (!Array.isArray(payload)) {
      throw new ApiError("Discord returned malformed channel data.");
    }
    return payload.filter(isChannel);
  }

  async activeThreads(guildId: string, signal?: AbortSignal): Promise<Channel[]> {
    try {
      const payload = await this.request<unknown>(
        `/guilds/${guildId}/threads/active`,
        {},
        signal,
      );
      if (!isRecord(payload) || !Array.isArray(payload.threads)) return [];
      return payload.threads.filter(isChannel);
    } catch (error) {
      if (error instanceof ApiError && (error.status === 403 || error.status === 404)) {
        return [];
      }
      throw error;
    }
  }

  async archivedPublicThreads(channelId: string, signal?: AbortSignal): Promise<Channel[]> {
    try {
      const payload = await this.request<unknown>(
        `/channels/${channelId}/threads/archived/public?limit=100`,
        {},
        signal,
      );
      if (!isRecord(payload) || !Array.isArray(payload.threads)) return [];
      return payload.threads.filter(isChannel);
    } catch (error) {
      if (error instanceof ApiError && (error.status === 403 || error.status === 404)) {
        return [];
      }
      throw error;
    }
  }

  async channel(channelId: string, signal?: AbortSignal): Promise<Channel | null> {
    try {
      const payload = await this.request<unknown>(`/channels/${channelId}`, {}, signal);
      return isChannel(payload) ? payload : null;
    } catch (error) {
      if (error instanceof ApiError && (error.status === 403 || error.status === 404)) {
        return null;
      }
      throw error;
    }
  }

  async search(
    scope: SearchScope,
    criteria: SearchCriteria,
    currentUserId: string,
    cursor: SearchCursor = { offset: 0 },
    signal?: AbortSignal,
  ): Promise<SearchPage> {
    const params = new URLSearchParams({ include_nsfw: "true" });
    if (criteria.query.trim()) params.set("content", criteria.query.trim());
    if (criteria.myMessagesOnly) params.append("author_id", currentUserId);
    if (criteria.media || criteria.files) params.append("has", "file");
    if (criteria.fromDate) params.set("min_id", toSnowflake(criteria.fromDate));
    if (criteria.toDate) params.set("max_id", toSnowflake(criteria.toDate, true));
    if (cursor.before) params.set("max_id", cursor.before);
    if (cursor.offset) params.set("offset", String(cursor.offset));

    let path: string;
    if (scope.mode === "server" && scope.guildId) {
      for (const channelId of scope.channelIds) params.append("channel_id", channelId);
      path = `/guilds/${scope.guildId}/messages/search?${params.toString()}`;
    } else {
      const channelId = scope.channelIds[0];
      path = `/channels/${channelId}/messages/search?${params.toString()}`;
    }

    const payload = await this.request<unknown>(path, {}, signal, {
      allowIndexingRetry: true,
    });
    const parsed = parseSearchResponse(payload);

    if (parsed.messages.length === 0) {
      return {
        messages: parsed.messages,
        threads: parsed.threads,
        total: parsed.total,
        cursor: null,
      };
    }

    const nextOffset = cursor.offset + PAGE_SIZE;
    let next: SearchCursor | null;
    if (nextOffset >= parsed.total) {
      next = null;
    } else if (nextOffset > MAX_OFFSET) {
      const oldest = parsed.messages.at(-1);
      next = !oldest || oldest.id === cursor.before
        ? null
        : { offset: 0, before: oldest.id };
    } else {
      next = { offset: nextOffset, before: cursor.before };
    }

    return {
      messages: parsed.messages,
      threads: parsed.threads,
      total: parsed.total,
      cursor: next,
    };
  }

  async refreshAttachmentUrls(
    urls: string[],
    signal?: AbortSignal,
  ): Promise<Map<string, string>> {
    const uniqueUrls = [...new Set(urls.filter((url) => safeDiscordUrl(url)))];
    const refreshed = new Map<string, string>();
    if (uniqueUrls.length === 0) return refreshed;

    for (let index = 0; index < uniqueUrls.length; index += REFRESH_BATCH_SIZE) {
      const chunk = uniqueUrls.slice(index, index + REFRESH_BATCH_SIZE);
      const payload = await this.request<unknown>(
        "/attachments/refresh-urls",
        {
          method: "POST",
          body: JSON.stringify({ attachment_urls: chunk }),
        },
        signal,
      );
      if (!isRecord(payload) || !Array.isArray(payload.refreshed_urls)) continue;
      for (const entry of payload.refreshed_urls) {
        if (
          isRecord(entry)
          && typeof entry.original === "string"
          && typeof entry.refreshed === "string"
          && safeDiscordUrl(entry.refreshed)
        ) {
          refreshed.set(entry.original, entry.refreshed);
        }
      }
    }

    return refreshed;
  }

  deleteMessage(channelId: string, messageId: string, signal?: AbortSignal): Promise<void> {
    return this.request<void>(
      `/channels/${channelId}/messages/${messageId}`,
      { method: "DELETE" },
      signal,
      { applyTimeout: false },
    );
  }
}

export function parseSearchResponse(payload: unknown): Omit<SearchPage, "cursor"> {
  if (!isRecord(payload)) {
    throw new ApiError("Discord returned malformed search data.");
  }
  const { total_results: totalResults, messages, threads: rawThreads } = payload;
  if (
    typeof totalResults !== "number"
    || !Number.isFinite(totalResults)
    || !Array.isArray(messages)
  ) {
    throw new ApiError("Discord returned malformed search data.");
  }

  const hits: Message[] = [];
  for (const entry of messages) {
    const group = Array.isArray(entry) ? entry : [entry];
    const candidate = group.find((item) => isMessage(item) && item.hit) ?? group.find(isMessage);
    if (candidate && isMessage(candidate)) hits.push(candidate);
  }

  const threads = Array.isArray(rawThreads) ? rawThreads.filter(isChannel) : [];
  return {
    messages: uniqueMessages(hits),
    threads,
    total: totalResults,
  };
}

async function readRetryBody(response: Response): Promise<{ retry_after?: unknown } | null> {
  const parsed: unknown = await response.json().catch(() => null);
  return isRecord(parsed) ? { retry_after: parsed.retry_after } : null;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object";
}

function isDiscordUser(value: unknown): value is DiscordUser {
  if (!isRecord(value)) return false;
  return typeof value.id === "string" && typeof value.username === "string";
}

function isGuild(value: unknown): value is Guild {
  if (!isRecord(value)) return false;
  return typeof value.id === "string" && typeof value.name === "string";
}

function isChannel(value: unknown): value is Channel {
  if (!isRecord(value)) return false;
  if (
    typeof value.id !== "string"
    || typeof value.type !== "number"
    || !Number.isFinite(value.type)
  ) {
    return false;
  }
  if (value.guild_id !== undefined && typeof value.guild_id !== "string") return false;
  if (
    value.parent_id !== undefined
    && value.parent_id !== null
    && typeof value.parent_id !== "string"
  ) {
    return false;
  }
  if (value.name !== undefined && value.name !== null && typeof value.name !== "string") {
    return false;
  }
  if (value.position !== undefined && typeof value.position !== "number") return false;
  if (value.recipients !== undefined && !Array.isArray(value.recipients)) return false;
  return true;
}

function isAttachment(value: unknown): value is Attachment {
  if (!isRecord(value)) return false;
  return typeof value.id === "string"
    && typeof value.filename === "string"
    && typeof value.size === "number"
    && typeof value.url === "string";
}

function isMessage(value: unknown): value is Message {
  if (!isRecord(value)) return false;
  if (
    typeof value.id !== "string"
    || typeof value.channel_id !== "string"
    || typeof value.content !== "string"
    || typeof value.timestamp !== "string"
    || !isRecord(value.author)
    || typeof value.author.id !== "string"
    || !Array.isArray(value.attachments)
  ) {
    return false;
  }
  if (value.type !== undefined && typeof value.type !== "number") return false;
  if (
    value.edited_timestamp !== undefined
    && value.edited_timestamp !== null
    && typeof value.edited_timestamp !== "string"
  ) {
    return false;
  }
  if (value.embeds !== undefined && !Array.isArray(value.embeds)) return false;
  if (value.sticker_items !== undefined && !Array.isArray(value.sticker_items)) return false;
  if (value.stickers !== undefined && !Array.isArray(value.stickers)) return false;
  if (
    value.message_reference !== undefined
    && value.message_reference !== null
    && !isRecord(value.message_reference)
  ) {
    return false;
  }
  return value.attachments.every(isAttachment);
}

export function abortableDelay(milliseconds: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new DOMException("Cancelled", "AbortError"));
      return;
    }
    const timer = globalThis.setTimeout(() => {
      signal?.removeEventListener("abort", cancel);
      resolve();
    }, milliseconds);
    function cancel() {
      globalThis.clearTimeout(timer);
      reject(new DOMException("Cancelled", "AbortError"));
    }
    signal?.addEventListener("abort", cancel, { once: true });
  });
}
