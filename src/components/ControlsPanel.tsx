import type { FormEvent } from "react";
import { channelLabel } from "../lib/utils";
import type { Channel, DiscordUser, Guild, ScopeMode, SearchCriteria } from "../types";

export interface ControlsPanelProps {
  user: DiscordUser | null;
  mode: ScopeMode;
  guilds: Guild[];
  dms: Channel[];
  channels: Channel[];
  guildId: string;
  dmId: string;
  channelIds: Set<string>;
  criteria: SearchCriteria;
  busy: boolean;
  canSearch: boolean;
  onConnect: () => void;
  onModeChange: (mode: ScopeMode) => void;
  onGuildChange: (guildId: string) => void;
  onDmChange: (dmId: string) => void;
  onToggleChannel: (channelId: string) => void;
  onSelectAllChannels: () => void;
  onClearChannels: () => void;
  onCriteriaChange: <K extends keyof SearchCriteria>(key: K, value: SearchCriteria[K]) => void;
  onClear: () => void;
  onSearch: () => void;
}

export function ControlsPanel({
  user,
  mode,
  guilds,
  dms,
  channels,
  guildId,
  dmId,
  channelIds,
  criteria,
  busy,
  canSearch,
  onConnect,
  onModeChange,
  onGuildChange,
  onDmChange,
  onToggleChannel,
  onSelectAllChannels,
  onClearChannels,
  onCriteriaChange,
  onClear,
  onSearch,
}: ControlsPanelProps) {
  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (canSearch) onSearch();
  }

  return (
    <form className="panel controls" aria-label="Search controls" onSubmit={handleSubmit}>
      <div className="toolbar">
        <div className="toolbar-info">
          <span className="toolbar-title">Controls</span>
          <span className="hint">{user ? user.global_name ?? user.username : "Not connected"}</span>
        </div>
        <button type="button" className="btn subtle" onClick={onConnect} disabled={busy}>
          {user ? "Reconnect" : "Connect"}
        </button>
      </div>

      <div className="controls-body">
        <section className="section">
          <p className="section-heading">Scope</p>
          <div className="scope-switch" role="group" aria-label="Scope">
            <button
              type="button"
              className="category"
              aria-pressed={mode === "server"}
              onClick={() => onModeChange("server")}
              disabled={busy}
            >
              <strong>Server</strong>
              <span>One server</span>
            </button>
            <button
              type="button"
              className="category"
              aria-pressed={mode === "dm"}
              onClick={() => onModeChange("dm")}
              disabled={busy}
            >
              <strong>Direct Message</strong>
              <span>One conversation</span>
            </button>
          </div>

          {mode === "server" ? (
            <>
              <div className="field">
                <label htmlFor="server">Server</label>
                <select
                  className="select"
                  id="server"
                  value={guildId}
                  onChange={(event) => onGuildChange(event.target.value)}
                  disabled={!user || busy}
                >
                  <option value="">Choose server</option>
                  {guilds.map((guild) => (
                    <option key={guild.id} value={guild.id}>
                      {guild.name}
                    </option>
                  ))}
                </select>
              </div>

              {guildId && (
                <div className="channels" aria-labelledby="channels-title">
                  <div className="section-head">
                    <p className="field-title" id="channels-title">Channels</p>
                    <div className="compact-actions">
                      <button type="button" onClick={onSelectAllChannels} disabled={busy || !channels.length}>
                        Select all
                      </button>
                      <button type="button" onClick={onClearChannels} disabled={busy || !channelIds.size}>
                        Clear
                      </button>
                    </div>
                  </div>
                  <div className="channel-list">
                    {channels.length ? channels.map((channel) => (
                      <label key={channel.id} className="check-row">
                        <input
                          type="checkbox"
                          checked={channelIds.has(channel.id)}
                          onChange={() => onToggleChannel(channel.id)}
                          disabled={busy}
                        />
                        <span>#{channelLabel(channel)}</span>
                      </label>
                    )) : <p className="muted">No supported text channels found.</p>}
                  </div>
                </div>
              )}
            </>
          ) : (
            <div className="field">
              <label htmlFor="dm">Direct Message</label>
              <select
                className="select"
                id="dm"
                value={dmId}
                onChange={(event) => onDmChange(event.target.value)}
                disabled={!user || busy}
              >
                <option value="">Choose conversation</option>
                {dms.map((dm) => (
                  <option key={dm.id} value={dm.id}>
                    {channelLabel(dm)}
                  </option>
                ))}
              </select>
            </div>
          )}
        </section>

        <section className="section">
          <p className="section-heading">Search</p>
          <div className="field">
            <label htmlFor="query">Message content</label>
            <input
              className="input"
              id="query"
              type="search"
              value={criteria.query}
              onChange={(event) => onCriteriaChange("query", event.target.value)}
              placeholder="Search messages…"
            />
          </div>
        </section>

        <section className="section">
          <p className="section-heading">Filters</p>
          <div className="field-grid">
            <div className="field">
              <label htmlFor="from-date">From date</label>
              <input
                className="input"
                id="from-date"
                type="date"
                value={criteria.fromDate}
                max={criteria.toDate || undefined}
                onChange={(event) => onCriteriaChange("fromDate", event.target.value)}
              />
            </div>
            <div className="field">
              <label htmlFor="to-date">To date</label>
              <input
                className="input"
                id="to-date"
                type="date"
                value={criteria.toDate}
                min={criteria.fromDate || undefined}
                onChange={(event) => onCriteriaChange("toDate", event.target.value)}
              />
            </div>
          </div>
          <div className="option-list">
            <div className="row">
              <span>My messages only</span>
              <label className="switch">
                <input
                  type="checkbox"
                  checked={criteria.myMessagesOnly}
                  onChange={(event) => onCriteriaChange("myMessagesOnly", event.target.checked)}
                  aria-label="My messages only"
                />
              </label>
            </div>
            <div className="row">
              <span>Media</span>
              <label className="switch">
                <input
                  type="checkbox"
                  checked={criteria.media}
                  onChange={(event) => onCriteriaChange("media", event.target.checked)}
                  aria-label="Media"
                />
              </label>
            </div>
            <div className="row">
              <span>Files</span>
              <label className="switch">
                <input
                  type="checkbox"
                  checked={criteria.files}
                  onChange={(event) => onCriteriaChange("files", event.target.checked)}
                  aria-label="Files"
                />
              </label>
            </div>
          </div>
        </section>
      </div>

      <div className="actions">
        <button className="btn subtle" type="button" onClick={onClear} disabled={busy}>
          Clear
        </button>
        <button className="btn primary" type="submit" disabled={!canSearch}>
          Search
        </button>
      </div>
    </form>
  );
}
