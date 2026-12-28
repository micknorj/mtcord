import test from "node:test";
import assert from "node:assert/strict";
import { abortableDelay, ApiError, parseSearchResponse } from "../src/lib/api.ts";
import { archiveMessage, createJsonFiles } from "../src/lib/export.ts";
import createManifest from "../src/manifest.ts";
import packageInfo from "../package.json" with { type: "json" };
import {
  applyLocalFilters,
  attachmentKind,
  buildChannelMap,
  deletionCandidates,
  isCompressedMedia,
  isDeletableMessage,
  NON_DELETABLE_MESSAGE_TYPES,
  parseDateBound,
  publicAttachmentUrl,
  safeDiscordUrl,
  sanitizedAttachmentFilename,
  sanitizeFilename,
  toSnowflake,
  uniqueMessages,
  uniquePath,
} from "../src/lib/utils.ts";
import type { Attachment, Channel, Message, SearchCriteria } from "../src/types.ts";

const image: Attachment = {
  id: "a1",
  filename: "photo.JPG",
  content_type: "image/jpeg",
  size: 1200,
  url: "https://cdn.discordapp.com/attachments/1/2/photo.JPG?ex=secret",
};

const documentFile: Attachment = {
  id: "a2",
  filename: "report.pdf",
  content_type: "application/pdf",
  size: 2200,
  url: "https://cdn.discordapp.com/attachments/1/2/report.pdf",
};

function message(overrides: Partial<Message> = {}): Message {
  return {
    id: "m1",
    channel_id: "c1",
    author: { id: "u1", username: "mick" },
    content: "hello",
    timestamp: "2026-09-18T10:00:00.000Z",
    edited_timestamp: null,
    attachments: [],
    ...overrides,
  };
}

const noFilters: SearchCriteria = {
  query: "",
  fromDate: "",
  toDate: "",
  myMessagesOnly: false,
  media: false,
  files: false,
};

test("sanitizes path traversal, Windows-invalid characters, and reserved names", () => {
  assert.equal(sanitizeFilename("../../bad:<name>?.json"), "bad-name-.json");
  assert.equal(sanitizeFilename("CON"), "_CON");
  assert.equal(sanitizeFilename("..."), "untitled");
  assert.equal(sanitizedAttachmentFilename(image), "photo.JPG");
  assert.equal(sanitizedAttachmentFilename({ ...image, filename: "../evil:name?.png" }), "evil-name-.png");
});

test("uniquePath increments duplicate stems cleanly without stacking suffixes", () => {
  const used = new Set<string>();
  assert.equal(uniquePath("photo.jpg", used), "photo.jpg");
  assert.equal(uniquePath("photo.jpg", used), "photo-2.jpg");
  assert.equal(uniquePath("photo.jpg", used), "photo-3.jpg");
  assert.equal(uniquePath("notes", used, "general/"), "general/notes");
  assert.equal(uniquePath("notes", used, "general/"), "general/notes-2");
});

test("classifies media, compressed media, and files accurately", () => {
  assert.equal(attachmentKind(image), "media");
  assert.equal(attachmentKind(documentFile), "file");
  assert.equal(attachmentKind({ ...image, content_type: null, filename: "clip.webm" }), "media");
  assert.equal(isCompressedMedia("photo.JPG"), true);
  assert.equal(isCompressedMedia("clip.mp4"), true);
  assert.equal(isCompressedMedia("archive.zip"), true);
  assert.equal(isCompressedMedia("messages.json"), false);
  assert.equal(isCompressedMedia("notes.txt"), false);
});

test("filters by owner, exact epoch-ms date boundaries, media, and files", () => {
  const input = [
    message({ id: "midnight-offset", timestamp: "2026-09-18T00:00:00+00:00", attachments: [image] }),
    message({ id: "end-of-day", timestamp: "2026-09-18T23:59:59.999Z", attachments: [image] }),
    message({ id: "just-before", timestamp: "2026-09-17T23:59:59.999Z", attachments: [image] }),
    message({ id: "just-after", timestamp: "2026-09-19T00:00:00+00:00", attachments: [documentFile] }),
    message({ id: "tz-inside", timestamp: "2026-09-18T01:30:00+01:30", attachments: [image] }),
    message({ id: "other-image", author: { id: "u2", username: "other" }, attachments: [image] }),
  ];

  const matched = applyLocalFilters(
    input,
    { ...noFilters, myMessagesOnly: true, media: true, fromDate: "2026-09-18", toDate: "2026-09-18" },
    "u1",
  );
  assert.deepEqual(
    matched.map((item) => item.id),
    ["midnight-offset", "end-of-day", "tz-inside"],
  );
  assert.deepEqual(
    applyLocalFilters(input, { ...noFilters, files: true }, "u1").map((item) => item.id),
    ["just-after"],
  );
  assert.equal(parseDateBound("2026-02-30"), null);
});

test("toSnowflake produces exact Discord snowflakes and clamps pre-2015 dates", () => {
  assert.equal(toSnowflake("2015-01-01", false), "0");
  assert.equal(toSnowflake("2014-06-01", false), "0");
  const start = BigInt(toSnowflake("2026-09-18", false));
  const end = BigInt(toSnowflake("2026-09-18", true));
  assert.ok(end > start);
  assert.equal((end >> 22n) - (start >> 22n), 86_399_999n);
});

test("deduplicates messages and orders newest first", () => {
  const result = uniqueMessages([
    message({ id: "old", timestamp: "2026-09-17T00:00:00.000Z" }),
    message({ id: "new", timestamp: "2026-09-18T00:00:00.000Z" }),
    message({ id: "old" }),
  ]);
  assert.deepEqual(result.map((item) => item.id), ["old", "new"]);
  assert.equal(result.length, 2);
});

test("restricts deletion candidates to owned, deletable message types", () => {
  const input = [
    message({ id: "default-msg", type: 0 }),
    message({ id: "reply-msg", type: 19 }),
    message({ id: "slash-msg", type: 20 }),
    message({ id: "no-type-msg" }),
    message({ id: "call-msg", type: 3 }),
    message({ id: "recipient-add", type: 1 }),
    message({ id: "thread-starter", type: 21 }),
    message({ id: "other-user", author: { id: "u2", username: "other" }, type: 0 }),
  ];
  assert.deepEqual(
    deletionCandidates(input, "u1").map((item) => item.id),
    ["default-msg", "reply-msg", "slash-msg", "no-type-msg"],
  );
  for (const type of NON_DELETABLE_MESSAGE_TYPES) {
    assert.equal(isDeletableMessage(message({ type })), false);
  }
});

test("builds O(1) channel maps", () => {
  const map = buildChannelMap([
    { id: "c1", type: 0, name: "general" },
    { id: "t1", type: 11, name: "release-thread", parent_id: "c1" },
  ]);
  assert.equal(map.get("t1")?.name, "release-thread");
});

test("accepts only approved Discord attachment hosts", () => {
  assert.equal(safeDiscordUrl(image.url), true);
  assert.equal(safeDiscordUrl("https://example.com/file.png"), false);
  assert.equal(safeDiscordUrl("javascript:alert(1)"), false);
  assert.equal(publicAttachmentUrl(image.url), "https://cdn.discordapp.com/attachments/1/2/photo.JPG");
});

test("parses search groups, keeps the hit, and extracts thread metadata", () => {
  const hit = message({ id: "hit", channel_id: "t1", hit: true });
  const context = message({ id: "context", channel_id: "t1" });
  const result = parseSearchResponse({
    total_results: 1,
    messages: [[context, hit]],
    threads: [{ id: "t1", type: 11, name: "Forum Thread Title", parent_id: "f1" }],
  });
  assert.equal(result.total, 1);
  assert.deepEqual(result.messages.map((item) => item.id), ["hit"]);
  assert.deepEqual(result.threads.map((item) => item.name), ["Forum Thread Title"]);
});

test("rejects malformed search responses", () => {
  assert.throws(() => parseSearchResponse({ messages: [] }), ApiError);
});

test("JSON archive excludes attachment URLs and private request data", () => {
  const archived = archiveMessage(message({ attachments: [image] }));
  const text = JSON.stringify(archived);
  assert.equal(text.includes("cdn.discordapp.com"), false);
  assert.equal(text.includes("Authorization"), false);
  assert.equal(text.includes("token"), false);
});

test("creates one JSON file per channel and prevents colliding paths", () => {
  const channels: Channel[] = [
    { id: "c1", type: 0, name: "general" },
    { id: "c2", type: 0, name: "general" },
  ];
  const files = createJsonFiles(
    [
      message({ id: "m1", channel_id: "c1" }),
      message({ id: "m2", channel_id: "c2" }),
    ],
    { guild: { id: "g1", name: "Server" }, channels },
  );
  assert.deepEqual(Object.keys(files).sort(), ["general-c2/messages.json", "general/messages.json"]);
});

test("cancels rate-limit waits immediately", async () => {
  const controller = new AbortController();
  const waiting = abortableDelay(10_000, controller.signal);
  controller.abort();
  await assert.rejects(
    waiting,
    (error: unknown) => error instanceof DOMException && error.name === "AbortError",
  );
});

test("extension manifests request activeTab + scripting and wire desktop icons", () => {
  for (const target of ["chromium", "firefox"]) {
    const manifest = createManifest(target) as unknown as {
      permissions: string[];
      version: string;
      icons: Record<string, string>;
      action: { default_icon: Record<string, string> };
    };
    assert.deepEqual(manifest.permissions, ["activeTab", "scripting"]);
    assert.equal(manifest.version, packageInfo.version);
    assert.equal(manifest.icons["128"], "icons/icon-128.png");
    assert.equal(manifest.action.default_icon["32"], "icons/icon-32.png");
  }
});

test("Firefox manifest declares gecko settings without gecko_android", () => {
  const manifest = createManifest("firefox") as unknown as {
    browser_specific_settings: {
      gecko: {
        id: string;
        strict_min_version: string;
        data_collection_permissions: { required: string[] };
      };
      gecko_android?: unknown;
    };
  };
  assert.equal(manifest.browser_specific_settings.gecko.id, "@micknorj.tools-mtcord");
  assert.equal(manifest.browser_specific_settings.gecko.strict_min_version, "140.0");
  assert.deepEqual(manifest.browser_specific_settings.gecko.data_collection_permissions.required, ["none"]);
  assert.equal(manifest.browser_specific_settings.gecko_android, undefined);
});
