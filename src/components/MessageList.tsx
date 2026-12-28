import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { channelLabel } from "../lib/utils";
import type { Channel, Message } from "../types";
import { MessageRow } from "./MessageRow";

const VIRTUALIZE_THRESHOLD = 60;
const OVERSCAN = 8;

export interface MessageListProps {
  messages: Message[];
  selectedIds: Set<string>;
  channelMap: Map<string, Channel>;
  selectedChannelIds: Set<string>;
  showChannelForAll: boolean;
  searched: boolean;
  busy: boolean;
  hasMore: boolean;
  onLoadMore: () => void;
  onToggleSelect: (messageId: string, checked: boolean) => void;
}

function estimateRowHeight(message: Message): number {
  let height = 88;
  if (message.content.length > 100) {
    height += Math.min(200, Math.ceil(message.content.length / 72) * 24);
  }
  if (message.attachments.length > 0) {
    height += message.attachments.length * 72 + 16;
  }
  return height;
}

function findIndexAtOffset(offsets: Float64Array, count: number, target: number): number {
  let low = 0;
  let high = count - 1;
  while (low <= high) {
    const mid = (low + high) >>> 1;
    if (offsets[mid + 1] <= target) {
      low = mid + 1;
    } else if (offsets[mid] > target) {
      high = mid - 1;
    } else {
      return mid;
    }
  }
  return Math.max(0, Math.min(count - 1, low));
}

interface MeasuredRowProps {
  message: Message;
  channelName?: string;
  showChannel: boolean;
  selected: boolean;
  onToggle: (messageId: string, checked: boolean) => void;
  registerRow: (messageId: string, element: HTMLDivElement | null) => void;
}

const MeasuredRow = memo(function MeasuredRow({
  message,
  channelName,
  showChannel,
  selected,
  onToggle,
  registerRow,
}: MeasuredRowProps) {
  const ref = useCallback(
    (node: HTMLDivElement | null) => {
      registerRow(message.id, node);
    },
    [message.id, registerRow],
  );

  return (
    <div ref={ref} data-message-id={message.id} className="virtual-item">
      <MessageRow
        message={message}
        channelName={channelName}
        showChannel={showChannel}
        selected={selected}
        onToggle={onToggle}
      />
    </div>
  );
});

export function MessageList({
  messages,
  selectedIds,
  channelMap,
  selectedChannelIds,
  showChannelForAll,
  searched,
  busy,
  hasMore,
  onLoadMore,
  onToggleSelect,
}: MessageListProps) {
  const viewportRef = useRef<HTMLDivElement>(null);
  const heightCacheRef = useRef<Map<string, number>>(new Map());
  const observedNodesRef = useRef<Map<string, HTMLDivElement>>(new Map());
  const rowObserverRef = useRef<ResizeObserver | null>(null);
  const rafRef = useRef<number | null>(null);

  const [scrollTop, setScrollTop] = useState(0);
  const [viewportHeight, setViewportHeight] = useState(480);
  const [measureVersion, setMeasureVersion] = useState(0);

  const shouldVirtualize = messages.length > VIRTUALIZE_THRESHOLD;

  const scheduleMeasureFlush = useCallback(() => {
    if (rafRef.current !== null) return;
    rafRef.current = window.requestAnimationFrame(() => {
      rafRef.current = null;
      setMeasureVersion((version) => version + 1);
    });
  }, []);

  useEffect(() => {
    if (messages.length === 0) {
      heightCacheRef.current.clear();
      if (viewportRef.current) viewportRef.current.scrollTop = 0;
      setScrollTop(0);
    }
  }, [messages.length]);

  useEffect(() => {
    const viewport = viewportRef.current;
    if (!viewport) return;

    const updateViewport = () => {
      const nextHeight = viewport.clientHeight;
      if (nextHeight > 0) setViewportHeight(nextHeight);
    };
    updateViewport();

    const handleScroll = () => {
      setScrollTop(viewport.scrollTop);
    };

    viewport.addEventListener("scroll", handleScroll, { passive: true });
    const observer = typeof ResizeObserver !== "undefined"
      ? new ResizeObserver(updateViewport)
      : null;
    observer?.observe(viewport);

    return () => {
      viewport.removeEventListener("scroll", handleScroll);
      observer?.disconnect();
    };
  }, []);

  useEffect(() => {
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver((entries) => {
      let changed = false;
      for (const entry of entries) {
        const target = entry.target as HTMLDivElement;
        const messageId = target.dataset.messageId;
        if (!messageId) continue;
        const height = entry.borderBoxSize?.[0]?.blockSize ?? target.getBoundingClientRect().height;
        if (height <= 0) continue;
        const previous = heightCacheRef.current.get(messageId);
        if (previous === undefined || Math.abs(previous - height) >= 1) {
          heightCacheRef.current.set(messageId, height);
          changed = true;
        }
      }
      if (changed) scheduleMeasureFlush();
    });
    rowObserverRef.current = observer;

    for (const node of observedNodesRef.current.values()) {
      observer.observe(node);
    }

    return () => {
      observer.disconnect();
      rowObserverRef.current = null;
      if (rafRef.current !== null) {
        window.cancelAnimationFrame(rafRef.current);
        rafRef.current = null;
      }
    };
  }, [scheduleMeasureFlush]);

  const registerRow = useCallback((messageId: string, element: HTMLDivElement | null) => {
    const existing = observedNodesRef.current.get(messageId);
    if (existing && existing !== element) {
      rowObserverRef.current?.unobserve(existing);
      observedNodesRef.current.delete(messageId);
    }
    if (element) {
      observedNodesRef.current.set(messageId, element);
      rowObserverRef.current?.observe(element);
      const height = element.getBoundingClientRect().height;
      if (height > 0) {
        const previous = heightCacheRef.current.get(messageId);
        if (previous === undefined || Math.abs(previous - height) >= 1) {
          heightCacheRef.current.set(messageId, height);
        }
      }
    }
  }, []);

  const { offsets, totalHeight } = useMemo(() => {
    const count = messages.length;
    const nextOffsets = new Float64Array(count + 1);
    if (!shouldVirtualize) {
      return { offsets: nextOffsets, totalHeight: 0 };
    }
    const cache = heightCacheRef.current;
    let accumulated = 0;
    for (let index = 0; index < count; index += 1) {
      nextOffsets[index] = accumulated;
      const message = messages[index];
      accumulated += cache.get(message.id) ?? estimateRowHeight(message);
    }
    nextOffsets[count] = accumulated;
    return { offsets: nextOffsets, totalHeight: accumulated };
  }, [messages, shouldVirtualize, measureVersion]);

  const { startIndex, endIndex, topSpacer, bottomSpacer } = useMemo(() => {
    if (!shouldVirtualize || messages.length === 0) {
      return {
        startIndex: 0,
        endIndex: messages.length,
        topSpacer: 0,
        bottomSpacer: 0,
      };
    }
    const count = messages.length;
    const firstVisible = findIndexAtOffset(offsets, count, scrollTop);
    const lastVisible = findIndexAtOffset(offsets, count, scrollTop + viewportHeight);
    const start = Math.max(0, firstVisible - OVERSCAN);
    const end = Math.min(count, lastVisible + OVERSCAN + 1);
    return {
      startIndex: start,
      endIndex: end,
      topSpacer: offsets[start],
      bottomSpacer: Math.max(0, totalHeight - offsets[end]),
    };
  }, [messages.length, offsets, scrollTop, shouldVirtualize, totalHeight, viewportHeight]);

  const visibleMessages = shouldVirtualize
    ? messages.slice(startIndex, endIndex)
    : messages;

  function resolveChannelDisplay(message: Message): { showChannel: boolean; channelName?: string } {
    const channel = channelMap.get(message.channel_id);
    const isThread = Boolean(
      channel && (channel.parent_id || channel.type === 10 || channel.type === 11 || channel.type === 12),
    );
    const showChannel = showChannelForAll
      || isThread
      || (channel !== undefined && !selectedChannelIds.has(message.channel_id));
    const channelName = channel ? channelLabel(channel) : (showChannel ? message.channel_id : undefined);
    return { showChannel, channelName };
  }

  return (
    <div ref={viewportRef} className={`message-list-viewport${messages.length === 0 ? " is-empty" : ""}`}>
      <div className={`message-list${messages.length === 0 ? " is-empty" : ""}`}>
        {!searched && <p className="empty-state">Messages will appear here.</p>}
        {searched && messages.length === 0 && !busy && (
          <p className="empty-state">No messages match your search and filters.</p>
        )}

        {shouldVirtualize && topSpacer > 0 && (
          <div style={{ height: `${topSpacer}px` }} aria-hidden="true" />
        )}

        {visibleMessages.map((message) => {
          const { showChannel, channelName } = resolveChannelDisplay(message);
          if (shouldVirtualize) {
            return (
              <MeasuredRow
                key={message.id}
                message={message}
                channelName={channelName}
                showChannel={showChannel}
                selected={selectedIds.has(message.id)}
                onToggle={onToggleSelect}
                registerRow={registerRow}
              />
            );
          }
          return (
            <MessageRow
              key={message.id}
              message={message}
              channelName={channelName}
              showChannel={showChannel}
              selected={selectedIds.has(message.id)}
              onToggle={onToggleSelect}
            />
          );
        })}

        {shouldVirtualize && bottomSpacer > 0 && (
          <div style={{ height: `${bottomSpacer}px` }} aria-hidden="true" />
        )}
      </div>

      {hasMore && !busy && (
        <div className="load-more-bar">
          <button type="button" className="btn" onClick={onLoadMore}>
            Load more
          </button>
        </div>
      )}
    </div>
  );
}
