import type { SessionErrorCode, SessionResponse } from "../types.ts";

export const REQUIRED_HOST_ORIGINS = [
  "https://discord.com/*",
  "https://cdn.discordapp.com/*",
  "https://media.discordapp.net/*",
] as const;

const SESSION_ERROR_MESSAGES: Record<SessionErrorCode, string> = {
  permission_denied: "Grant Discord site permissions when prompted to connect.",
  no_discord_tab: "Open a signed-in Discord tab (discord.com) first, then click Connect.",
  content_script_unavailable:
    "Could not reach the Discord tab. Refresh Discord and try Connect again.",
  not_signed_in:
    "Discord tab is open, but no active signed-in session was found. Sign in to Discord and try again.",
  session_expired: "Discord session expired. Refresh Discord and reconnect.",
  unknown: "Could not connect to Discord.",
};

function isSessionErrorCode(value: unknown): value is SessionErrorCode {
  return (
    typeof value === "string" &&
    Object.prototype.hasOwnProperty.call(SESSION_ERROR_MESSAGES, value)
  );
}

export function sessionErrorMessage(code: SessionErrorCode): string {
  return SESSION_ERROR_MESSAGES[code];
}

export function parseSessionResponse(value: unknown): SessionResponse {
  if (typeof value !== "object" || value === null) {
    return {
      ok: false,
      code: "unknown",
      message: sessionErrorMessage("unknown"),
    };
  }

  const record = value as Record<string, unknown>;
  if (record.ok === true) {
    if (
      typeof record.token === "string" &&
      record.token.length > 20 &&
      !/[\s\x00-\x1f\x7f]/.test(record.token)
    ) {
      return { ok: true, token: record.token };
    }
    return {
      ok: false,
      code: "unknown",
      message: sessionErrorMessage("unknown"),
    };
  }

  if (record.ok === false) {
    const code: SessionErrorCode = isSessionErrorCode(record.code)
      ? record.code
      : "unknown";
    const message =
      typeof record.message === "string" && record.message.trim().length > 0
        ? record.message.trim()
        : sessionErrorMessage(code);
    return { ok: false, code, message };
  }

  return {
    ok: false,
    code: "unknown",
    message: sessionErrorMessage("unknown"),
  };
}

export interface HostPermissionsApi {
  contains(permissions: { origins?: string[] }): Promise<boolean>;
  request(permissions: { origins?: string[] }): Promise<boolean>;
}

export interface RuntimeSendMessageApi {
  sendMessage(message: unknown): Promise<unknown>;
}

function getDefaultPermissionsApi(): HostPermissionsApi | undefined {
  if (
    typeof chrome === "undefined" ||
    !chrome.permissions ||
    typeof chrome.permissions.contains !== "function" ||
    typeof chrome.permissions.request !== "function"
  ) {
    return undefined;
  }
  return {
    contains: (permissions) => chrome.permissions.contains(permissions),
    request: (permissions) => chrome.permissions.request(permissions),
  };
}

function getDefaultRuntimeApi(): RuntimeSendMessageApi | undefined {
  if (
    typeof chrome === "undefined" ||
    !chrome.runtime ||
    typeof chrome.runtime.sendMessage !== "function"
  ) {
    return undefined;
  }
  return {
    sendMessage: (message) => chrome.runtime.sendMessage(message),
  };
}

export async function ensureHostPermissions(
  permissionsApi?: HostPermissionsApi,
): Promise<boolean> {
  const api = permissionsApi ?? getDefaultPermissionsApi();

  if (!api || typeof api.contains !== "function" || typeof api.request !== "function") {
    return true;
  }

  const query = {
    origins: [...REQUIRED_HOST_ORIGINS],
  };

  try {
    const granted = await api.contains(query);
    if (granted) return true;
    return Boolean(await api.request(query));
  } catch {
    return false;
  }
}

export async function requestDiscordSession(deps?: {
  permissions?: HostPermissionsApi;
  runtime?: RuntimeSendMessageApi;
}): Promise<SessionResponse> {
  const permissionsGranted = await ensureHostPermissions(deps?.permissions);

  if (!permissionsGranted) {
    return {
      ok: false,
      code: "permission_denied",
      message: sessionErrorMessage("permission_denied"),
    };
  }

  const runtime = deps?.runtime ?? getDefaultRuntimeApi();

  if (!runtime || typeof runtime.sendMessage !== "function") {
    return {
      ok: false,
      code: "unknown",
      message: sessionErrorMessage("unknown"),
    };
  }

  try {
    const response: unknown = await runtime.sendMessage({
      type: "MTCORD_GET_SESSION",
    });
    return parseSessionResponse(response);
  } catch {
    return {
      ok: false,
      code: "unknown",
      message: sessionErrorMessage("unknown"),
    };
  }
}
