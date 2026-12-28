import test from "node:test";
import assert from "node:assert/strict";
import { ApiError, DiscordApi, parseRetryAfterMs } from "../src/lib/api.ts";
import type { Message, SearchCriteria, SearchScope } from "../src/types.ts";

const SCOPE: SearchScope = { mode: "server", guildId: "g1", channelIds: ["c1"] };
const CRITERIA: SearchCriteria = {
  query: "",
  fromDate: "",
  toDate: "",
  myMessagesOnly: false,
  media: false,
  files: false,
};

function makeMessage(id: string, timestamp = "2026-09-18T10:00:00.000Z"): Message {
  return {
    id,
    channel_id: "c1",
    author: { id: "u1", username: "mick" },
    content: `msg-${id}`,
    timestamp,
    edited_timestamp: null,
    attachments: [],
    hit: true,
  };
}

function jsonResponse(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json", ...headers },
  });
}

test("parseRetryAfterMs handles JSON retry_after, numeric Retry-After, HTTP-date, and clamps >= 250ms", () => {
  assert.equal(parseRetryAfterMs(jsonResponse({}, 429), { retry_after: 0.05 }), 250);
  assert.equal(parseRetryAfterMs(jsonResponse({}, 429), { retry_after: 1.5 }), 1500);
  assert.equal(parseRetryAfterMs(jsonResponse({}, 429, { "Retry-After": "2" }), null), 2000);
  const futureDate = new Date(Date.now() + 2500).toUTCString();
  const parsedDateMs = parseRetryAfterMs(
    jsonResponse({}, 429, { "Retry-After": futureDate }),
    null,
  );
  assert.ok(parsedDateMs >= 250 && parsedDateMs <= 4000);
});

test("DiscordApi retries HTTP 202 search indexing and reports waiting state", async () => {
  let calls = 0;
  const indexingEvents: boolean[] = [];
  const api = new DiscordApi("synthetic-token-12345678901234567890", {
    onIndexing: (waiting) => indexingEvents.push(waiting),
    maxIndexingRetries: 3,
    fetchImpl: async () => {
      calls += 1;
      if (calls === 1) {
        return jsonResponse({ message: "Index not yet available", retry_after: 0.01 }, 202);
      }
      return jsonResponse({ total_results: 1, messages: [[makeMessage("m1")]], threads: [] });
    },
  });

  const page = await api.search(SCOPE, CRITERIA, "u1");
  assert.equal(calls, 2);
  assert.deepEqual(indexingEvents, [true, false]);
  assert.deepEqual(page.messages.map((m) => m.id), ["m1"]);
});

test("DiscordApi enforces bounded retry cap on persistent HTTP 202", async () => {
  let calls = 0;
  const api = new DiscordApi("synthetic-token-12345678901234567890", {
    maxIndexingRetries: 1,
    fetchImpl: async () => {
      calls += 1;
      return jsonResponse({ retry_after: 0.01 }, 202);
    },
  });

  await assert.rejects(
    () => api.search(SCOPE, CRITERIA, "u1"),
    (err: unknown) => err instanceof ApiError && err.status === 202,
  );
  assert.equal(calls, 2);
});

test("DiscordApi retries 429 from JSON retry_after and Retry-After header, then caps retries", async () => {
  let calls = 0;
  const rateEvents: boolean[] = [];
  const api = new DiscordApi("synthetic-token-12345678901234567890", {
    onRateLimit: (waiting) => rateEvents.push(waiting),
    maxRateLimitRetries: 2,
    fetchImpl: async () => {
      calls += 1;
      if (calls === 1) return jsonResponse({ retry_after: 0.01 }, 429);
      if (calls === 2) return new Response("rate limited", { status: 429, headers: { "Retry-After": "0.01" } });
      return jsonResponse({ id: "u1", username: "mick" });
    },
  });

  const user = await api.currentUser();
  assert.equal(user.id, "u1");
  assert.equal(calls, 3);
  assert.deepEqual(rateEvents, [true, false, true, false]);

  let capCalls = 0;
  const cappedApi = new DiscordApi("synthetic-token-12345678901234567890", {
    maxRateLimitRetries: 1,
    fetchImpl: async () => {
      capCalls += 1;
      return jsonResponse({ retry_after: 0.01 }, 429);
    },
  });
  await assert.rejects(
    () => cappedApi.currentUser(),
    (err: unknown) => err instanceof ApiError && err.status === 429,
  );
  assert.equal(capCalls, 2);
});

test("DiscordApi never auto-retries 401, 403, 5xx, or network failures on read or delete", async () => {
  for (const status of [401, 403, 500, 503]) {
    let calls = 0;
    const api = new DiscordApi("synthetic-token-12345678901234567890", {
      fetchImpl: async () => {
        calls += 1;
        return new Response("err", { status });
      },
    });
    await assert.rejects(
      () => api.deleteMessage("c1", "m1"),
      (err: unknown) => err instanceof ApiError && err.status === status,
    );
    assert.equal(calls, 1, `Expected zero retries for HTTP ${status}`);
  }

  let networkCalls = 0;
  const networkApi = new DiscordApi("synthetic-token-12345678901234567890", {
    fetchImpl: async () => {
      networkCalls += 1;
      throw new TypeError("Network failure");
    },
  });
  await assert.rejects(() => networkApi.deleteMessage("c1", "m1"), TypeError);
  assert.equal(networkCalls, 1);
});

test("DiscordApi aborts timed-out read requests cleanly", async () => {
  const api = new DiscordApi("synthetic-token-12345678901234567890", {
    timeoutMs: 40,
    fetchImpl: async (_url, init) =>
      new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener("abort", () => {
          reject(new DOMException("Aborted", "AbortError"));
        });
      }),
  });

  await assert.rejects(
    () => api.currentUser(),
    (err: unknown) => err instanceof ApiError && /timed out/i.test(err.message),
  );
});

test("DiscordApi paginates past MAX_OFFSET = 9975 and guards against empty or duplicate cursors", async () => {
  const api = new DiscordApi("synthetic-token-12345678901234567890", {
    fetchImpl: async () =>
      jsonResponse({
        total_results: 20_000,
        messages: [
          [makeMessage("m-new", "2026-09-18T12:00:00.000Z")],
          [makeMessage("m-old", "2026-09-18T11:00:00.000Z")],
        ],
      }),
  });

  const page = await api.search(SCOPE, CRITERIA, "u1", { offset: 9975 });
  assert.deepEqual(page.cursor, { offset: 0, before: "m-old" });

  // Duplicate before guard stops infinite loops
  const loopPage = await api.search(SCOPE, CRITERIA, "u1", { offset: 9975, before: "m-old" });
  assert.equal(loopPage.cursor, null);

  // Empty page stops pagination even if total_results is high
  const emptyApi = new DiscordApi("synthetic-token-12345678901234567890", {
    fetchImpl: async () => jsonResponse({ total_results: 500, messages: [] }),
  });
  const emptyPage = await emptyApi.search(SCOPE, CRITERIA, "u1", { offset: 25 });
  assert.equal(emptyPage.cursor, null);
});

test("DiscordApi batches refreshAttachmentUrls in groups of 50 and filters unsafe hosts", async () => {
  const batches: number[] = [];
  const api = new DiscordApi("synthetic-token-12345678901234567890", {
    fetchImpl: async (_url, init) => {
      const body = JSON.parse(String(init?.body ?? "{}")) as { attachment_urls: string[] };
      batches.push(body.attachment_urls.length);
      return jsonResponse({
        refreshed_urls: body.attachment_urls.map((original, i) => ({
          original,
          refreshed: i === 0
            ? "https://evil.example/hijack.png"
            : `${original}&refreshed=1`,
        })),
      });
    },
  });

  const urls = Array.from(
    { length: 55 },
    (_, i) => `https://cdn.discordapp.com/attachments/1/2/file-${i}.png?ex=old`,
  );
  urls.push("https://example.com/not-discord.png");

  const result = await api.refreshAttachmentUrls(urls);
  assert.deepEqual(batches, [50, 5]);
  assert.equal(result.has(urls[0]), false);
  assert.equal(result.get(urls[1]), `${urls[1]}&refreshed=1`);
  assert.equal(result.size, 53);
});
