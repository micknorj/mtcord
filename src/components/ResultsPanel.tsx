import { useEffect, useRef } from "react";
import type { Channel, Message, OperationFailure } from "../types";
import { ExportMenu } from "./ExportMenu";
import { MessageList } from "./MessageList";

export interface ResultsPanelProps {
  messages: Message[];
  selectedIds: Set<string>;
  channelMap: Map<string, Channel>;
  selectedChannelIds: Set<string>;
  showChannelForAll: boolean;
  allSelected: boolean;
  resultSummary: string;
  searched: boolean;
  busy: boolean;
  hasMore: boolean;
  status: string;
  failed: boolean;
  rateLimitWaits: number;
  indexingWaits: number;
  failures: OperationFailure[];
  onToggleSelectAll: () => void;
  onToggleSelect: (messageId: string, checked: boolean) => void;
  onExportJson: () => void;
  onDownloadMedia: () => void;
  onDownloadFiles: () => void;
  onPrepareDelete: () => void;
  onLoadMore: () => void;
  onCancel: () => void;
}

export function ResultsPanel({
  messages,
  selectedIds,
  channelMap,
  selectedChannelIds,
  showChannelForAll,
  allSelected,
  resultSummary,
  searched,
  busy,
  hasMore,
  status,
  failed,
  rateLimitWaits,
  indexingWaits,
  failures,
  onToggleSelectAll,
  onToggleSelect,
  onExportJson,
  onDownloadMedia,
  onDownloadFiles,
  onPrepareDelete,
  onLoadMore,
  onCancel,
}: ResultsPanelProps) {
  const selectAllRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (selectAllRef.current) {
      selectAllRef.current.indeterminate = selectedIds.size > 0 && !allSelected;
    }
  }, [allSelected, selectedIds]);

  const statusText = rateLimitWaits > 0
    ? "Discord rate limit reached. Waiting to retry…"
    : indexingWaits > 0
      ? "Discord is indexing this channel. Waiting to retry…"
      : status;

  const statusClass = rateLimitWaits > 0 || indexingWaits > 0
    ? "warning"
    : failed || failures.length > 0
      ? "error"
      : undefined;

  return (
    <section className="panel results" aria-labelledby="results-title" aria-busy={busy}>
      <div className="output-toolbar">
        <div className="output-info">
          <span className="output-label" id="results-title">Messages</span>
          {resultSummary && <span className="hint">{resultSummary}</span>}
        </div>
        <div className="toolbar-actions">
          <label className="select-all-control">
            <input
              ref={selectAllRef}
              type="checkbox"
              checked={allSelected}
              onChange={onToggleSelectAll}
              disabled={!searched || !messages.length || busy}
            />
            <span>{allSelected ? "All selected" : "Select all"}</span>
          </label>
          <ExportMenu
            disabled={!searched || busy}
            onExportJson={onExportJson}
            onDownloadMedia={onDownloadMedia}
            onDownloadFiles={onDownloadFiles}
          />
          <button
            className="btn danger"
            type="button"
            onClick={onPrepareDelete}
            disabled={!searched || busy}
          >
            Delete
          </button>
        </div>
      </div>

      <div className="results-body">
        {failures.length > 0 && (
          <details className="failures error">
            <summary>
              View {failures.length} failure{failures.length === 1 ? "" : "s"}
            </summary>
            <ul>
              {failures.map((failure, index) => (
                <li key={`${failure.item}-${index}`}>
                  <span>{failure.item}</span>
                  <span>{failure.reason}</span>
                </li>
              ))}
            </ul>
          </details>
        )}

        <MessageList
          messages={messages}
          selectedIds={selectedIds}
          channelMap={channelMap}
          selectedChannelIds={selectedChannelIds}
          showChannelForAll={showChannelForAll}
          searched={searched}
          busy={busy}
          hasMore={hasMore}
          onLoadMore={onLoadMore}
          onToggleSelect={onToggleSelect}
        />
      </div>

      {(statusText || busy) && (
        <div className="output-actions" aria-live="polite">
          <span className={statusClass}>{statusText}</span>
          {busy && (
            <button type="button" className="btn subtle" onClick={onCancel}>
              Cancel
            </button>
          )}
        </div>
      )}
    </section>
  );
}
