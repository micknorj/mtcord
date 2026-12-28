import { memo } from "react";
import { attachmentKind, formatBytes, safeDiscordUrl } from "../lib/utils";
import type { Message } from "../types";

export interface MessageRowProps {
  message: Message;
  channelName?: string;
  showChannel: boolean;
  selected: boolean;
  onToggle: (messageId: string, checked: boolean) => void;
}

function getMessagePlaceholder(message: Message): string {
  const stickers = message.sticker_items?.length ? message.sticker_items : message.stickers;
  if (stickers?.length) {
    const names = stickers.map((sticker) => sticker.name).filter(Boolean).join(", ");
    return names ? `Sticker: ${names}` : "Sticker";
  }
  if (message.embeds?.length) {
    const title = message.embeds.find((embed) => embed.title?.trim())?.title?.trim();
    return title ? `Embed: ${title}` : "Embedded content";
  }
  if (message.type !== undefined && message.type !== 0 && message.type !== 19) {
    return "System message";
  }
  return "No text content";
}

function MessageRowComponent({
  message,
  channelName,
  showChannel,
  selected,
  onToggle,
}: MessageRowProps) {
  const authorName = message.author.global_name ?? message.author.username;
  const hasReply = Boolean(message.message_reference?.message_id);
  const isEdited = Boolean(message.edited_timestamp);
  const showPlaceholder = !message.content && message.attachments.length === 0;

  return (
    <article className={`message-row${selected ? " selected" : ""}`}>
      <input
        className="message-checkbox"
        type="checkbox"
        checked={selected}
        onChange={(event) => onToggle(message.id, event.target.checked)}
        aria-label={`Select message from ${authorName}`}
      />
      <div className="message-body">
        <div className="message-meta">
          <span className="message-author-group">
            <strong>{authorName}</strong>
            {hasReply && <span className="reply-badge">Reply</span>}
            {isEdited && <span className="meta-badge">Edited</span>}
          </span>
          <time dateTime={message.timestamp}>
            {new Date(message.timestamp).toLocaleString()}
          </time>
        </div>

        {showChannel && channelName && <p className="channel-name">#{channelName}</p>}

        {message.content && <p className="message-content">{message.content}</p>}

        {showPlaceholder && (
          <p className="message-placeholder">{getMessagePlaceholder(message)}</p>
        )}

        {message.attachments.length > 0 && (
          <div className="attachments">
            {message.attachments.map((attachment) => {
              const href = safeDiscordUrl(attachment.url) ? attachment.url : undefined;
              const media = attachmentKind(attachment) === "media";
              const image = Boolean(attachment.content_type?.toLowerCase().startsWith("image/"));
              return (
                <a
                  key={attachment.id}
                  className="attachment"
                  href={href}
                  target="_blank"
                  rel="noreferrer"
                  aria-disabled={!href}
                >
                  {media && image && href ? (
                    <img src={href} alt="" loading="lazy" referrerPolicy="no-referrer" />
                  ) : (
                    <span className="attachment-badge" aria-hidden="true">
                      {media ? "Media" : "File"}
                    </span>
                  )}
                  <span className="attachment-info">
                    <strong>{attachment.filename}</strong>
                    <small>
                      {attachment.content_type || (media ? "Media" : "File")} · {formatBytes(attachment.size)}
                    </small>
                  </span>
                </a>
              );
            })}
          </div>
        )}
      </div>
    </article>
  );
}

export const MessageRow = memo(MessageRowComponent);
