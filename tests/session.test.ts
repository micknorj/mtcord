import test from "node:test";
import assert from "node:assert/strict";
import {
  createBackgroundController,
  prioritizeDiscordTabs,
  type BackgroundChromeApi,
  type BackgroundTab,
} from "../src/background.ts";
import {
  ensureHostPermissions,
  parseSessionResponse,
  requestDiscordSession,
} from "../src/lib/session.ts";
import {
  createContentMessageHandler,
  parseStoredToken,
  readTokenFromWindow,
} from "../src/lib/token-reader.ts";
import type { SessionResponse } from "../src/types.ts";

const VALID_TOKEN = "MTIzNDU2Nzg5MDEyMzQ1Njc4OTA.abcdef.1234567890abcdef";

test("parseStoredToken validates JSON-quoted and plain tokens and rejects malformed values", () => {
  assert.equal(parseStoredToken(JSON.stringify(VALID_TOKEN)), VALID_TOKEN);
  assert.equal(parseStoredToken(VALID_TOKEN), VALID_TOKEN);
  assert.equal(parseStoredToken(null), null);
  assert.equal(parseStoredToken(""), null);
  assert.equal(parseStoredToken(JSON.stringify("short")), null);
  assert.equal(parseStoredToken(JSON.stringify("has space inside token value")), null);
  assert.equal(parseStoredToken('{"not":"a-token"}'), null);
});

test("readTokenFromWindow falls back to a temporary same-origin iframe when localStorage is unavailable or shadowed", () => {
  const brokenWindow = {
    get localStorage(): Storage {
      throw new Error("deleted by page");
    },
  } as unknown as Window;

  let removed = false;
  let appended = false;
  const fakeIframe = {
    style: { display: "" },
    setAttribute() {},
    contentWindow: {
      localStorage: {
        getItem(key: string) {
          return key === "token" ? JSON.stringify(VALID_TOKEN) : null;
        },
      },
    },
    remove() {
      removed = true;
    },
  };
  const fakeDoc = {
    body: {
      appendChild() {
        appended = true;
      },
    },
    createElement(tag: string) {
      assert.equal(tag, "iframe");
      return fakeIframe;
    },
  } as unknown as Document;

  const result = readTokenFromWindow(brokenWindow, fakeDoc);
  assert.equal(appended, true);
  assert.equal(removed, true);
  assert.deepEqual(result, { ok: true, token: VALID_TOKEN });

  // Also test missing token returns not_signed_in
  const emptyWindow = {
    localStorage: { getItem: () => null },
  } as unknown as Window;
  const emptyDoc = {
    body: { appendChild() {} },
    createElement: () => ({
      style: { display: "" },
      setAttribute() {},
      contentWindow: { localStorage: { getItem: () => null } },
      remove() {},
    }),
  } as unknown as Document;
  const emptyResult = readTokenFromWindow(emptyWindow, emptyDoc);
  assert.equal(emptyResult.ok, false);
  if (!emptyResult.ok) assert.equal(emptyResult.code, "not_signed_in");
});

test("content handler validates sender.id and ignores unrelated requests", () => {
  let sent: SessionResponse | undefined;
  const handler = createContentMessageHandler({
    runtimeId: "ext-id-1",
    readToken: () => ({ ok: true, token: VALID_TOKEN }),
  });

  // Wrong sender
  handler(
    { type: "MTCORD_READ_SESSION" },
    { id: "other-ext" } as chrome.runtime.MessageSender,
    (res) => {
      sent = res;
    },
  );
  assert.equal(sent, undefined);

  // Wrong message type
  handler(
    { type: "OTHER" },
    { id: "ext-id-1" } as chrome.runtime.MessageSender,
    (res) => {
      sent = res;
    },
  );
  assert.equal(sent, undefined);

  // Valid request
  handler(
    { type: "MTCORD_READ_SESSION" },
    { id: "ext-id-1" } as chrome.runtime.MessageSender,
    (res) => {
      sent = res;
    },
  );
  assert.deepEqual(sent, { ok: true, token: VALID_TOKEN });
});

test("prioritizeDiscordTabs prefers /channels/ tabs over marketing/login pages", () => {
  const tabs: BackgroundTab[] = [
    { id: 1, url: "https://discord.com/", active: true },
    { id: 2, url: "https://discord.com/login", active: false },
    { id: 3, url: "https://discord.com/channels/@me", active: false },
    { id: 4, url: "https://discord.com/channels/123/456", active: true },
  ];
  assert.deepEqual(prioritizeDiscordTabs(tabs, 2), [4, 3, 2, 1]);
  assert.deepEqual(prioritizeDiscordTabs(tabs, 3), [3, 4, 1, 2]);
});

test("background controller validates sender, clears stale sourceTabId, and recovers via scripting fallback", async () => {
  let openTabs: BackgroundTab[] = [
    { id: 10, url: "https://discord.com/login", active: true },
    { id: 20, url: "https://discord.com/channels/@me", active: false },
  ];
  const scriptedTabs: number[] = [];

  const chromeApi: BackgroundChromeApi = {
    runtime: {
      id: "mtcord-ext",
      getURL: (path) => `chrome-extension://mtcord-ext/${path}`,
    },
    tabs: {
      create: async () => ({}),
      query: async () => openTabs,
      sendMessage: async (tabId) => {
        if (tabId === 20) {
          throw new Error("Could not establish connection. Receiving end does not exist.");
        }
        return { ok: false, code: "not_signed_in" };
      },
    },
    scripting: {
      executeScript: async ({ target }) => {
        scriptedTabs.push(target.tabId);
        if (target.tabId === 20) {
          return [{ result: { ok: true, token: VALID_TOKEN } }];
        }
        return [{ result: { ok: false, code: "not_signed_in" } }];
      },
    },
  };

  const controller = createBackgroundController(chromeApi);

  // Set a stale sourceTabId (99) via toolbar click
  await controller.handleActionClick({ id: 99, url: "https://discord.com/channels/1/2" });
  assert.equal(controller.getSourceTabId(), 99);

  // Foreign sender rejected
  let foreignReply: SessionResponse | undefined;
  const acceptedForeign = controller.handleMessage(
    { type: "MTCORD_GET_SESSION" },
    { id: "evil-ext" } as chrome.runtime.MessageSender,
    (res) => {
      foreignReply = res;
    },
  );
  assert.equal(acceptedForeign, false);
  assert.equal(foreignReply, undefined);

  // Own sender resolves: clears stale 99, prefers /channels/ tab 20, falls back to executeScript
  const response = await new Promise<SessionResponse>((resolve) => {
    const accepted = controller.handleMessage(
      { type: "MTCORD_GET_SESSION" },
      { id: "mtcord-ext" } as chrome.runtime.MessageSender,
      resolve,
    );
    assert.equal(accepted, true);
  });

  assert.deepEqual(response, { ok: true, token: VALID_TOKEN });
  assert.deepEqual(scriptedTabs, [20]);
  assert.equal(controller.getSourceTabId(), 20);

  // When no Discord tabs are open -> no_discord_tab
  openTabs = [];
  const noTabResult = await controller.resolveSession();
  assert.equal(noTabResult.ok, false);
  if (!noTabResult.ok) assert.equal(noTabResult.code, "no_discord_tab");
  assert.equal(controller.getSourceTabId(), undefined);
});

test("session.ts checks and requests Firefox MV3 host permissions and narrows responses", async () => {
  let requested = false;
  const granted = await ensureHostPermissions({
    contains: async () => false,
    request: async () => {
      requested = true;
      return false;
    },
  });
  assert.equal(requested, true);
  assert.equal(granted, false);

  const deniedSession = await requestDiscordSession({
    permissions: {
      contains: async () => false,
      request: async () => false,
    },
    runtime: {
      sendMessage: async () => {
        throw new Error("Should not call runtime when permissions denied");
      },
    },
  });
  assert.equal(deniedSession.ok, false);
  if (!deniedSession.ok) assert.equal(deniedSession.code, "permission_denied");

  const okSession = await requestDiscordSession({
    permissions: {
      contains: async () => true,
      request: async () => true,
    },
    runtime: {
      sendMessage: async () => ({ ok: true, token: VALID_TOKEN }),
    },
  });
  assert.deepEqual(okSession, { ok: true, token: VALID_TOKEN });

  assert.equal(parseSessionResponse(null).ok, false);
  assert.equal(parseSessionResponse({ ok: true, token: "short" }).ok, false);
});
