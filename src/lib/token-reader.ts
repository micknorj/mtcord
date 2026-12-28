import type { SessionResponse } from "../types.ts";

const NOT_SIGNED_IN_MESSAGE =
  "Discord tab is open, but no active signed-in session was found. Sign in to Discord and try again.";

export function parseStoredToken(raw: string | null | undefined): string | null {
  if (!raw) return null;

  let candidate: string | null = null;
  try {
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed === "string") {
      candidate = parsed.trim();
    }
  } catch {
    // Fall back to plain token parsing below.
  }

  if (candidate === null) {
    const trimmed = raw.trim();
    if (trimmed.length === 0 || /[\s{\[\x00-\x1f\x7f]/.test(trimmed)) {
      return null;
    }
    const unquoted =
      trimmed.length >= 2 && trimmed.startsWith('"') && trimmed.endsWith('"')
        ? trimmed.slice(1, -1)
        : trimmed;
    if (unquoted.includes('"')) {
      return null;
    }
    candidate = unquoted;
  }

  if (candidate.length <= 20) return null;
  if (/[\s\x00-\x1f\x7f]/.test(candidate)) return null;
  return candidate;
}

export function readTokenFromWindow(
  win: Window | undefined = typeof window !== "undefined" ? window : undefined,
  doc: Document | undefined = typeof document !== "undefined" ? document : undefined,
): SessionResponse {
  let token: string | null = null;

  if (win) {
    try {
      const storage = win.localStorage;
      if (storage && typeof storage.getItem === "function") {
        token = parseStoredToken(storage.getItem("token"));
      }
    } catch {
      token = null;
    }
  }

  if (!token && doc) {
    let iframe: HTMLIFrameElement | null = null;
    try {
      const container = doc.body ?? doc.documentElement;
      if (container && typeof doc.createElement === "function") {
        iframe = doc.createElement("iframe");
        if (iframe.style) {
          iframe.style.display = "none";
        }
        if (typeof iframe.setAttribute === "function") {
          iframe.setAttribute("aria-hidden", "true");
        }
        container.appendChild(iframe);
        token = parseStoredToken(
          iframe.contentWindow?.localStorage?.getItem("token") ?? null,
        );
      }
    } catch {
      token = null;
    } finally {
      if (iframe) {
        if (typeof iframe.remove === "function") {
          iframe.remove();
        } else if (iframe.parentNode && typeof iframe.parentNode.removeChild === "function") {
          iframe.parentNode.removeChild(iframe);
        }
      }
    }
  }

  if (token) {
    return { ok: true, token };
  }

  return {
    ok: false,
    code: "not_signed_in",
    message: NOT_SIGNED_IN_MESSAGE,
  };
}

export interface ContentHandlerDeps {
  runtimeId?: string;
  readToken?: () => SessionResponse;
}

function isReadSessionRequest(request: unknown): boolean {
  return (
    typeof request === "object" &&
    request !== null &&
    "type" in request &&
    (request as { type?: unknown }).type === "MTCORD_READ_SESSION"
  );
}

export function createContentMessageHandler(deps: ContentHandlerDeps = {}) {
  return (
    request: unknown,
    sender: chrome.runtime.MessageSender | undefined,
    sendResponse: (response: SessionResponse) => void,
  ): boolean => {
    const expectedId =
      deps.runtimeId ??
      (typeof chrome !== "undefined" ? chrome.runtime?.id : undefined);

    if (
      sender?.id !== undefined &&
      expectedId !== undefined &&
      sender.id !== expectedId
    ) {
      return false;
    }

    if (!isReadSessionRequest(request)) {
      return false;
    }

    const readToken = deps.readToken ?? (() => readTokenFromWindow());
    sendResponse(readToken());
    return false;
  };
}
