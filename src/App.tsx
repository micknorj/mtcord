import { useCallback, useMemo, useRef, useState, useEffect } from "react";
import { AboutDialog } from "./components/AboutDialog";
import { ConfirmDeleteDialog } from "./components/ConfirmDeleteDialog";
import { ControlsPanel } from "./components/ControlsPanel";
import { ResultsPanel } from "./components/ResultsPanel";
import { abortableDelay, ApiError, DiscordApi } from "./lib/api";
import { downloadAttachments, exportJson, type ExportContext } from "./lib/export";
import { requestDiscordSession } from "./lib/session";
import {
  applyLocalFilters,
  buildChannelMap,
  deletionCandidates,
  uniqueMessages,
} from "./lib/utils";
import type {
  AttachmentKind,
  Channel,
  DiscordUser,
  Guild,
  Message,
  OperationFailure,
  ScopeMode,
  SearchCriteria,
  SearchCursor,
  SearchScope,
} from "./types";

const EMPTY_CRITERIA: SearchCriteria = {
  query: "",
  fromDate: "",
  toDate: "",
  myMessagesOnly: false,
  media: false,
  files: false,
};

function mergeChannelList(existing: Channel[], incoming: Channel[]): Channel[] {
  if (incoming.length === 0) return existing;
  const merged = new Map<string, Channel>();
  for (const channel of existing) merged.set(channel.id, channel);
  for (const channel of incoming) merged.set(channel.id, channel);
  return [...merged.values()];
}

function cursorKey(cursor: SearchCursor): string {
  return `${cursor.offset}:${cursor.before ?? ""}`;
}

export default function App() {
  const aboutRef = useRef<HTMLDialogElement>(null);
  const operation = useRef<AbortController | null>(null);

  const [rateLimitWaits, setRateLimitWaits] = useState(0);
  const [indexingWaits, setIndexingWaits] = useState(0);
  const [failed, setFailed] = useState(false);
  const [api, setApi] = useState<DiscordApi | null>(null);
  const [user, setUser] = useState<DiscordUser | null>(null);
  const [guilds, setGuilds] = useState<Guild[]>([]);
  const [dms, setDms] = useState<Channel[]>([]);
  const [channels, setChannels] = useState<Channel[]>([]);
  const [knownChannels, setKnownChannels] = useState<Channel[]>([]);
  const [mode, setMode] = useState<ScopeMode>("server");
  const [guildId, setGuildId] = useState("");
  const [dmId, setDmId] = useState("");
  const [channelIds, setChannelIds] = useState<Set<string>>(new Set());
  const [criteria, setCriteria] = useState<SearchCriteria>(EMPTY_CRITERIA);
  const [messages, setMessages] = useState<Message[]>([]);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [cursor, setCursor] = useState<SearchCursor | null>(null);
  const [discordTotal, setDiscordTotal] = useState(0);
  const [complete, setComplete] = useState(false);
  const [searched, setSearched] = useState(false);
  const [status, setStatus] = useState("");
  const [busy, setBusy] = useState(false);
  const [failures, setFailures] = useState<OperationFailure[]>([]);
  const [deleteCandidates, setDeleteCandidates] = useState<Message[] | null>(null);

  const selectedGuild = useMemo(
    () => guilds.find((guild) => guild.id === guildId) ?? null,
    [guildId, guilds],
  );
  const selectedDm = useMemo(
    () => dms.find((dm) => dm.id === dmId) ?? null,
    [dmId, dms],
  );
  const selectedChannels = useMemo(
    () => (mode === "server"
      ? channels.filter((channel) => channelIds.has(channel.id))
      : selectedDm ? [selectedDm] : []),
    [channelIds, channels, mode, selectedDm],
  );
  const selectedChannelIds = useMemo(
    () => new Set(selectedChannels.map((channel) => channel.id)),
    [selectedChannels],
  );
  const channelMap = useMemo(
    () => buildChannelMap([...knownChannels, ...dms]),
    [dms, knownChannels],
  );
  const scope = useMemo<SearchScope>(() => ({
    mode,
    guildId: mode === "server" ? guildId : undefined,
    channelIds: mode === "server" ? [...channelIds] : dmId ? [dmId] : [],
  }), [channelIds, dmId, guildId, mode]);

  const allSelected = complete && messages.length > 0 && selectedIds.size === messages.length;
  const canSearch = Boolean(api && user && scope.channelIds.length && !busy);
  const resultSummary = searched
    ? `${complete ? `${messages.length} results` : `${messages.length} loaded`}${selectedIds.size ? ` · ${selectedIds.size} selected` : ""}`
    : "";

  useEffect(() => () => {
    operation.current?.abort();
  }, []);

  function buildExportContext(allChannels: Channel[]): ExportContext {
    const ordered = mergeChannelList(selectedChannels, allChannels);
    return {
      guild: mode === "server" ? selectedGuild : null,
      channels: ordered,
      channelMap: buildChannelMap(ordered),
    };
  }

  function reportError(error: unknown, detail?: string) {
    setFailed(!(error instanceof DOMException && error.name === "AbortError"));
    setStatus(errorMessage(error, detail));
  }

  function resetResults() {
    operation.current?.abort();
    setMessages([]);
    setSelectedIds(new Set());
    setCursor(null);
    setDiscordTotal(0);
    setComplete(false);
    setSearched(false);
    setFailures([]);
    setStatus("");
    setFailed(false);
  }

  async function connect() {
    setBusy(true);
    setFailed(false);
    setFailures([]);
    setRateLimitWaits(0);
    setIndexingWaits(0);
    setStatus("Connecting…");
    try {
      const response = await requestDiscordSession();
      if (!response.ok) {
        setApi(null);
        setUser(null);
        setFailed(true);
        setStatus(response.message);
        return;
      }

      const nextApi = new DiscordApi(response.token, {
        onRateLimit: (waiting) => {
          setRateLimitWaits((count) => Math.max(0, count + (waiting ? 1 : -1)));
        },
        onIndexing: (waiting) => {
          setIndexingWaits((count) => Math.max(0, count + (waiting ? 1 : -1)));
        },
      });
      const controller = new AbortController();
      operation.current = controller;
      const [nextUser, nextGuilds, nextDms] = await Promise.all([
        nextApi.currentUser(controller.signal),
        nextApi.guilds(controller.signal),
        nextApi.directMessages(controller.signal),
      ]);
      setApi(nextApi);
      setUser(nextUser);
      setGuilds(nextGuilds.slice().sort((a, b) => a.name.localeCompare(b.name)));
      setDms(nextDms.filter((dm) => dm.type === 1 || dm.type === 3));
      setStatus("");
    } catch (error) {
      operation.current?.abort();
      setApi(null);
      setUser(null);
      reportError(error);
    } finally {
      operation.current = null;
      setBusy(false);
    }
  }

  async function changeGuild(nextGuildId: string) {
    setGuildId(nextGuildId);
    setChannelIds(new Set());
    setChannels([]);
    setKnownChannels([]);
    resetResults();
    if (!api || !nextGuildId) return;
    setBusy(true);
    setFailed(false);
    const controller = new AbortController();
    operation.current = controller;
    try {
      const [foundChannels, foundThreads] = await Promise.all([
        api.channels(nextGuildId, controller.signal),
        api.activeThreads(nextGuildId, controller.signal).catch((error: unknown) => {
          if (error instanceof DOMException && error.name === "AbortError") throw error;
          return [] as Channel[];
        }),
      ]);
      const selectable = foundChannels
        .filter((channel) => channel.type === 0 || channel.type === 5 || channel.type === 15)
        .sort((a, b) => (a.position ?? 0) - (b.position ?? 0));
      setChannels(selectable);
      setKnownChannels(mergeChannelList(foundChannels, foundThreads));
    } catch (error) {
      reportError(error);
    } finally {
      operation.current = null;
      setBusy(false);
    }
  }

  function changeMode(nextMode: ScopeMode) {
    setMode(nextMode);
    setGuildId("");
    setDmId("");
    setChannels([]);
    setKnownChannels([]);
    setChannelIds(new Set());
    resetResults();
  }

  function updateCriteria<K extends keyof SearchCriteria>(key: K, value: SearchCriteria[K]) {
    setCriteria((current) => ({ ...current, [key]: value }));
    resetResults();
  }

  function toggleChannel(channelId: string) {
    setChannelIds((current) => {
      const next = new Set(current);
      if (next.has(channelId)) next.delete(channelId);
      else next.add(channelId);
      return next;
    });
    resetResults();
  }

  async function resolveMissingChannels(
    client: DiscordApi,
    targetMessages: readonly Message[],
    existingMap: Map<string, Channel>,
    signal: AbortSignal,
  ): Promise<Channel[]> {
    const missingIds: string[] = [];
    const seen = new Set<string>();
    for (const message of targetMessages) {
      if (!existingMap.has(message.channel_id) && !seen.has(message.channel_id)) {
        seen.add(message.channel_id);
        missingIds.push(message.channel_id);
        if (missingIds.length >= 10) break;
      }
    }
    if (missingIds.length === 0) return [];
    const resolved: Channel[] = [];
    for (const missingId of missingIds) {
      if (signal.aborted) throw new DOMException("Cancelled", "AbortError");
      const found = await client.channel(missingId, signal);
      if (found) {
        existingMap.set(found.id, found);
        resolved.push(found);
      }
    }
    return resolved;
  }

  async function search(nextPage?: SearchCursor) {
    if (!api || !user || !scope.channelIds.length || busy) return;
    setBusy(true);
    setFailed(false);
    if (!nextPage) {
      setFailures([]);
      setSelectedIds(new Set());
      setStatus("Searching…");
    }
    const controller = new AbortController();
    operation.current = controller;
    try {
      const page = await api.search(scope, criteria, user.id, nextPage, controller.signal);
      const filtered = applyLocalFilters(page.messages, criteria, user.id);
      const localMap = buildChannelMap([...knownChannels, ...dms, ...page.threads]);
      const extraChannels = await resolveMissingChannels(
        api,
        filtered,
        localMap,
        controller.signal,
      );
      if (page.threads.length > 0 || extraChannels.length > 0) {
        setKnownChannels((current) =>
          mergeChannelList(current, [...page.threads, ...extraChannels]),
        );
      }
      setMessages(nextPage ? uniqueMessages([...messages, ...filtered]) : filtered);
      setCursor(page.cursor);
      if (!nextPage) setDiscordTotal(page.total);
      setComplete(page.cursor === null);
      setSearched(true);
      setStatus("");
    } catch (error) {
      reportError(error);
    } finally {
      operation.current = null;
      setBusy(false);
    }
  }

  async function resolveAll(
    controller: AbortController,
  ): Promise<{ messages: Message[]; known: Channel[] }> {
    if (!api || !user) throw new Error("Discord session is unavailable.");
    const currentKnown = mergeChannelList(knownChannels, dms);
    if (complete) return { messages, known: currentKnown };

    const accumulated = new Map<string, Message>();
    for (const message of messages) accumulated.set(message.id, message);

    const threadMap = new Map<string, Channel>();
    for (const channel of currentKnown) threadMap.set(channel.id, channel);

    const seenCursors = new Set<string>();
    let nextCursor = cursor;
    let checked = messages.length;

    while (nextCursor) {
      const key = cursorKey(nextCursor);
      if (seenCursors.has(key)) break;
      seenCursors.add(key);

      const page = await api.search(scope, criteria, user.id, nextCursor, controller.signal);
      for (const thread of page.threads) threadMap.set(thread.id, thread);

      if (page.messages.length === 0) break;

      checked += page.messages.length;
      const filtered = applyLocalFilters(page.messages, criteria, user.id);
      for (const message of filtered) accumulated.set(message.id, message);

      nextCursor = page.cursor;
      const totalLabel = Math.max(discordTotal, checked);
      setStatus(`Resolving all matches · ${checked} of ${totalLabel} checked`);
    }

    const resolved = uniqueMessages([...accumulated.values()]);
    await resolveMissingChannels(api, resolved, threadMap, controller.signal);
    const mergedKnown = [...threadMap.values()];
    setKnownChannels(mergedKnown);
    setMessages(resolved);
    setCursor(null);
    setComplete(true);
    setStatus("");
    return { messages: resolved, known: mergedKnown };
  }

  async function withCompleteSet(
    action: (
      resolved: Message[],
      context: ExportContext,
      controller: AbortController,
    ) => Promise<void>,
    respectSelection = true,
  ) {
    if (!api || !user || !searched || busy) return;
    setBusy(true);
    setFailed(false);
    setFailures([]);
    const controller = new AbortController();
    operation.current = controller;
    try {
      const { messages: resolved, known } = await resolveAll(controller);
      const chosen = respectSelection && selectedIds.size
        ? resolved.filter((message) => selectedIds.has(message.id))
        : resolved;
      await action(chosen, buildExportContext(known), controller);
    } catch (error) {
      reportError(error);
    } finally {
      operation.current = null;
      setBusy(false);
    }
  }

  async function toggleSelectAll() {
    if (allSelected) {
      setSelectedIds(new Set());
      return;
    }
    await withCompleteSet(async (resolved) => {
      setSelectedIds(new Set(resolved.map((message) => message.id)));
      setStatus("");
    }, false);
  }

  async function runJsonExport() {
    await withCompleteSet(async (resolved, context, controller) => {
      if (!resolved.length) throw new Error("No messages are available to export.");
      setStatus(`Exporting ${resolved.length} messages…`);
      await exportJson(resolved, context, controller.signal);
      setStatus(`${resolved.length} messages exported`);
    });
  }

  async function runAttachmentDownload(kind: AttachmentKind) {
    await withCompleteSet(async (resolved, context, controller) => {
      if (!api) throw new Error("Discord session is unavailable.");
      const label = kind === "media" ? "media files" : "files";
      const result = await downloadAttachments(
        resolved,
        context,
        kind,
        controller.signal,
        (done, total, failedCount) =>
          setStatus(
            `${done} of ${total} ${label} downloaded${failedCount ? ` · ${failedCount} failed` : ""}`,
          ),
        {
          refreshUrls: (urls, signal) => api.refreshAttachmentUrls(urls, signal),
        },
      );
      setFailures(result.failures);
      if (!result.completed && !result.failures.length) {
        setStatus(`No matching ${label} found.`);
      }
    });
  }

  async function prepareDelete() {
    await withCompleteSet(async (resolved) => {
      if (!user) return;
      const candidates = deletionCandidates(resolved, user.id);
      if (!candidates.length) {
        throw new Error("No deletable messages belonging to you were found.");
      }
      setDeleteCandidates(candidates);
      setStatus("");
    });
  }

  async function confirmDelete() {
    if (!api || !user || !deleteCandidates?.length) return;
    const candidates = deleteCandidates;
    setDeleteCandidates(null);
    setBusy(true);
    setFailed(false);
    setFailures([]);
    const controller = new AbortController();
    operation.current = controller;
    const deleteFailures: OperationFailure[] = [];
    let deleted = 0;

    try {
      for (let index = 0; index < candidates.length; index += 1) {
        const message = candidates[index];
        if (controller.signal.aborted) throw new DOMException("Cancelled", "AbortError");
        if (message.author.id !== user.id) {
          deleteFailures.push({ item: message.id, reason: "Ownership validation failed" });
          continue;
        }
        try {
          await api.deleteMessage(message.channel_id, message.id, controller.signal);
          deleted += 1;
          setMessages((current) => current.filter((item) => item.id !== message.id));
          setSelectedIds((current) => {
            if (!current.has(message.id)) return current;
            const next = new Set(current);
            next.delete(message.id);
            return next;
          });
          setStatus(
            `${deleted} of ${candidates.length} deleted${deleteFailures.length ? ` · ${deleteFailures.length} failed` : ""}`,
          );
          if (index < candidates.length - 1) {
            await abortableDelay(750, controller.signal);
          }
        } catch (error) {
          if (error instanceof DOMException && error.name === "AbortError") throw error;
          if (error instanceof ApiError && error.status === 401) throw error;
          deleteFailures.push({ item: message.id, reason: errorMessage(error) });
          setStatus(
            `${deleted} of ${candidates.length} deleted · ${deleteFailures.length} failed`,
          );
        }
      }
      setFailures(deleteFailures);
    } catch (error) {
      setFailures(deleteFailures);
      reportError(error, `${deleted} deleted before cancellation`);
    } finally {
      operation.current = null;
      setBusy(false);
    }
  }

  function clearCriteria() {
    setCriteria(EMPTY_CRITERIA);
    resetResults();
  }

  const handleToggleSelect = useCallback((messageId: string, checked: boolean) => {
    setSelectedIds((current) => {
      const next = new Set(current);
      if (checked) next.add(messageId);
      else next.delete(messageId);
      return next;
    });
  }, []);

  const handleCancelOperation = useCallback(() => {
    operation.current?.abort();
  }, []);

  return (
    <>
      <main className="tool-panels">
        <header className="tool-header">
          <h1>MTcord</h1>
          <button
            className="about-open"
            type="button"
            aria-label="About MTcord"
            onClick={() => aboutRef.current?.showModal()}
          >
            ⓘ
          </button>
        </header>

        <section className="shell" aria-label="MTcord message manager">
          <ControlsPanel
            user={user}
            mode={mode}
            guilds={guilds}
            dms={dms}
            channels={channels}
            guildId={guildId}
            dmId={dmId}
            channelIds={channelIds}
            criteria={criteria}
            busy={busy}
            canSearch={canSearch}
            onConnect={() => void connect()}
            onModeChange={changeMode}
            onGuildChange={(nextGuildId) => void changeGuild(nextGuildId)}
            onDmChange={(nextDmId) => {
              setDmId(nextDmId);
              resetResults();
            }}
            onToggleChannel={toggleChannel}
            onSelectAllChannels={() => {
              setChannelIds(new Set(channels.map((channel) => channel.id)));
              resetResults();
            }}
            onClearChannels={() => {
              setChannelIds(new Set());
              resetResults();
            }}
            onCriteriaChange={updateCriteria}
            onClear={clearCriteria}
            onSearch={() => void search()}
          />

          <ResultsPanel
            messages={messages}
            selectedIds={selectedIds}
            channelMap={channelMap}
            selectedChannelIds={selectedChannelIds}
            showChannelForAll={mode === "server" && selectedChannels.length > 1}
            allSelected={allSelected}
            resultSummary={resultSummary}
            searched={searched}
            busy={busy}
            hasMore={Boolean(cursor)}
            status={status}
            failed={failed}
            rateLimitWaits={rateLimitWaits}
            indexingWaits={indexingWaits}
            failures={failures}
            onToggleSelectAll={() => void toggleSelectAll()}
            onToggleSelect={handleToggleSelect}
            onExportJson={() => void runJsonExport()}
            onDownloadMedia={() => void runAttachmentDownload("media")}
            onDownloadFiles={() => void runAttachmentDownload("file")}
            onPrepareDelete={() => void prepareDelete()}
            onLoadMore={() => {
              if (cursor) void search(cursor);
            }}
            onCancel={handleCancelOperation}
          />
        </section>
      </main>

      <AboutDialog dialogRef={aboutRef} />

      <ConfirmDeleteDialog
        count={deleteCandidates?.length ?? null}
        onCancel={() => setDeleteCandidates(null)}
        onConfirm={() => void confirmDelete()}
      />
    </>
  );
}

function errorMessage(error: unknown, cancellationDetail = "Operation cancelled"): string {
  if (error instanceof DOMException && error.name === "AbortError") return cancellationDetail;
  if (error instanceof ApiError && error.status === 401) {
    return "Discord session expired. Refresh Discord and reconnect.";
  }
  return error instanceof Error ? error.message : "The operation could not be completed.";
}
