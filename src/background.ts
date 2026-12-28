import { parseSessionResponse, sessionErrorMessage } from "./lib/session.ts";
import type { SessionResponse } from "./types.ts";

const DISCORD_ORIGIN_PREFIX = "https://discord.com/";
const DISCORD_CHANNELS_PREFIX = "https://discord.com/channels/";

export interface BackgroundTab {
  id?: number;
  url?: string;
  active?: boolean;
}

export interface BackgroundChromeApi {
  runtime: {
    id: string;
    getURL(path: string): string;
  };
  tabs: {
    create(createProperties: { url: string }): Promise<unknown>;
    query(queryInfo: { url: string }): Promise<BackgroundTab[]>;
    sendMessage(tabId: number, message: unknown): Promise<unknown>;
  };
  scripting?: {
    executeScript(injection: {
      target: { tabId: number };
      func: () => SessionResponse;
    }): Promise<Array<{ result?: unknown }>>;
  };
}

function isGetSessionRequest(request: unknown): boolean {
  return (
    typeof request === "object" &&
    request !== null &&
    "type" in request &&
    (request as { type?: unknown }).type === "MTCORD_GET_SESSION"
  );
}

export function readDiscordTokenInPage(): SessionResponse {
  const notSignedInMessage =
    "Discord tab is open, but no active signed-in session was found. Sign in to Discord and try again.";

  const parseToken = (raw: string | null | undefined): string | null => {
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
  };

  let token: string | null = null;

  try {
    const storage = window.localStorage;
    if (storage && typeof storage.getItem === "function") {
      token = parseToken(storage.getItem("token"));
    }
  } catch {
    token = null;
  }

  if (!token) {
    let iframe: HTMLIFrameElement | null = null;
    try {
      const container = document.body ?? document.documentElement;
      if (container && typeof document.createElement === "function") {
        iframe = document.createElement("iframe");
        iframe.style.display = "none";
        iframe.setAttribute("aria-hidden", "true");
        container.appendChild(iframe);
        token = parseToken(
          iframe.contentWindow?.localStorage?.getItem("token") ?? null,
        );
      }
    } catch {
      token = null;
    } finally {
      if (iframe) {
        if (typeof iframe.remove === "function") {
          iframe.remove();
        } else if (iframe.parentNode) {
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
    message: notSignedInMessage,
  };
}

export function prioritizeDiscordTabs(
  tabs: readonly BackgroundTab[],
  sourceTabId?: number,
): number[] {
  const discordTabs = tabs.filter(
    (tab): tab is BackgroundTab & { id: number } =>
      typeof tab.id === "number" &&
      (tab.url === undefined || tab.url.startsWith(DISCORD_ORIGIN_PREFIX)),
  );

  const isChannelsTab = (tab: BackgroundTab): boolean =>
    typeof tab.url === "string" && tab.url.startsWith(DISCORD_CHANNELS_PREFIX);

  const tiers: Array<Array<BackgroundTab & { id: number }>> = [
    discordTabs.filter((tab) => tab.id === sourceTabId && isChannelsTab(tab)),
    discordTabs.filter((tab) => Boolean(tab.active) && isChannelsTab(tab)),
    discordTabs.filter((tab) => isChannelsTab(tab)),
    discordTabs.filter((tab) => tab.id === sourceTabId),
    discordTabs.filter((tab) => Boolean(tab.active)),
    discordTabs,
  ];

  const seen = new Set<number>();
  const ordered: number[] = [];

  for (const tier of tiers) {
    for (const tab of tier) {
      if (!seen.has(tab.id)) {
        seen.add(tab.id);
        ordered.push(tab.id);
      }
    }
  }

  return ordered;
}

export function createBackgroundController(chromeApi: BackgroundChromeApi) {
  let sourceTabId: number | undefined;

  async function handleActionClick(tab: BackgroundTab): Promise<void> {
    if (
      typeof tab.id === "number" &&
      typeof tab.url === "string" &&
      tab.url.startsWith(DISCORD_ORIGIN_PREFIX)
    ) {
      sourceTabId = tab.id;
    }
    await chromeApi.tabs.create({ url: chromeApi.runtime.getURL("index.html") });
  }

  async function readTabViaScripting(tabId: number): Promise<unknown> {
    if (!chromeApi.scripting || typeof chromeApi.scripting.executeScript !== "function") {
      return undefined;
    }
    const results = await chromeApi.scripting.executeScript({
      target: { tabId },
      func: readDiscordTokenInPage,
    });
    return Array.isArray(results) ? results[0]?.result : undefined;
  }

  async function resolveSession(): Promise<SessionResponse> {
    let tabs: BackgroundTab[];
    try {
      tabs = await chromeApi.tabs.query({ url: "https://discord.com/*" });
    } catch {
      return {
        ok: false,
        code: "unknown",
        message: sessionErrorMessage("unknown"),
      };
    }

    const discordTabIds = new Set(
      tabs
        .filter(
          (tab): tab is BackgroundTab & { id: number } =>
            typeof tab.id === "number" &&
            (tab.url === undefined || tab.url.startsWith(DISCORD_ORIGIN_PREFIX)),
        )
        .map((tab) => tab.id),
    );

    if (sourceTabId !== undefined && !discordTabIds.has(sourceTabId)) {
      sourceTabId = undefined;
    }

    const candidates = prioritizeDiscordTabs(tabs, sourceTabId);
    if (candidates.length === 0) {
      return {
        ok: false,
        code: "no_discord_tab",
        message: sessionErrorMessage("no_discord_tab"),
      };
    }

    let sawNotSignedIn = false;

    for (const tabId of candidates) {
      let rawResponse: unknown;
      let usedFallback = false;

      try {
        rawResponse = await chromeApi.tabs.sendMessage(tabId, {
          type: "MTCORD_READ_SESSION",
        });
      } catch {
        usedFallback = true;
        try {
          rawResponse = await readTabViaScripting(tabId);
        } catch {
          continue;
        }
      }

      if (rawResponse === undefined || rawResponse === null) {
        if (!usedFallback) {
          try {
            rawResponse = await readTabViaScripting(tabId);
          } catch {
            continue;
          }
        }
        if (rawResponse === undefined || rawResponse === null) {
          continue;
        }
      }

      const parsed = parseSessionResponse(rawResponse);
      if (parsed.ok) {
        sourceTabId = tabId;
        return parsed;
      }

      if (parsed.code === "not_signed_in") {
        sawNotSignedIn = true;
      }
    }

    if (sawNotSignedIn) {
      return {
        ok: false,
        code: "not_signed_in",
        message: sessionErrorMessage("not_signed_in"),
      };
    }

    return {
      ok: false,
      code: "content_script_unavailable",
      message: sessionErrorMessage("content_script_unavailable"),
    };
  }

  function handleMessage(
    request: unknown,
    sender: chrome.runtime.MessageSender | undefined,
    sendResponse: (response: SessionResponse) => void,
  ): boolean {
    if (!sender || sender.id !== chromeApi.runtime.id) {
      return false;
    }
    if (!isGetSessionRequest(request)) {
      return false;
    }

    void resolveSession()
      .then((response) => {
        sendResponse(response);
      })
      .catch(() => {
        sendResponse({
          ok: false,
          code: "unknown",
          message: sessionErrorMessage("unknown"),
        });
      });

    return true;
  }

  return {
    handleActionClick,
    handleMessage,
    resolveSession,
    getSourceTabId: () => sourceTabId,
  };
}

if (
  typeof chrome !== "undefined" &&
  chrome.runtime &&
  chrome.action &&
  chrome.tabs
) {
  const controller = createBackgroundController({
    runtime: {
      id: chrome.runtime.id,
      getURL: (path) => chrome.runtime.getURL(path),
    },
    tabs: {
      create: (createProperties) => chrome.tabs.create(createProperties),
      query: (queryInfo) => chrome.tabs.query(queryInfo),
      sendMessage: (tabId, message) => chrome.tabs.sendMessage(tabId, message),
    },
    scripting: chrome.scripting
      ? {
          executeScript: (injection) => chrome.scripting.executeScript(injection),
        }
      : undefined,
  });

  chrome.action.onClicked.addListener((tab) => {
    void controller.handleActionClick(tab);
  });

  chrome.runtime.onMessage.addListener((request, sender, sendResponse) =>
    controller.handleMessage(request, sender, sendResponse),
  );
}
