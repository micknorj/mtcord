import type { RefObject } from "react";

export interface AboutDialogProps {
  dialogRef: RefObject<HTMLDialogElement | null>;
}

export function AboutDialog({ dialogRef }: AboutDialogProps) {
  return (
    <dialog
      ref={dialogRef}
      className="about"
      aria-label="About MTcord"
      onCancel={(event) => event.preventDefault()}
    >
      <button
        className="about-close"
        type="button"
        aria-label="Close"
        onClick={() => dialogRef.current?.close()}
      >
        ×
      </button>
      <div className="about-copy">
        <p>MTcord lets you search, export and delete your Discord messages.</p>
        <p>
          Connect reads your Discord session on demand from an open Discord tab and sends requests
          directly to Discord. Attachment previews and downloads contact Discord’s media servers.
          Session details and results stay in memory until this tab closes, with no accounts,
          analytics or persistent storage. Styles are bundled.
        </p>
        <p>
          Discord restricts{" "}
          <a
            href="https://support.discord.com/hc/en-us/articles/115002192352"
            target="_blank"
            rel="noreferrer"
          >
            normal-account automation
          </a>
          . MTcord is independent of Discord.
        </p>
        <p>
          © 2026 micknorj · Mick’s Tools ·{" "}
          <a href="https://github.com/micknorj/mtcord" target="_blank" rel="noreferrer">
            GitHub
          </a>
        </p>
      </div>
    </dialog>
  );
}
