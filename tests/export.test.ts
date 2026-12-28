import test from "node:test";
import assert from "node:assert/strict";
import { strToU8, unzipSync } from "fflate";
import {
  createZipArchive,
  downloadAttachments,
  type ExportContext,
} from "../src/lib/export.ts";
import type { Attachment, Channel, Message } from "../src/types.ts";

function makeAttachment(overrides: Partial<Attachment> = {}): Attachment {
  return {
    id: "a1",
    filename: "Vacation Photo.JPG",
    content_type: "image/jpeg",
    size: 4,
    url: "https://cdn.discordapp.com/attachments/1/2/Vacation%20Photo.JPG?ex=old",
    ...overrides,
  };
}

function makeMessage(overrides: Partial<Message> = {}): Message {
  return {
    id: "m1",
    channel_id: "c1",
    author: { id: "u1", username: "mick" },
    content: "hi",
    timestamp: "2026-09-18T10:00:00.000Z",
    edited_timestamp: null,
    attachments: [],
    ...overrides,
  };
}

function zipCompressionMethods(zipBytes: Uint8Array): Map<string, number> {
  const view = new DataView(zipBytes.buffer, zipBytes.byteOffset, zipBytes.byteLength);
  const decoder = new TextDecoder();
  const methods = new Map<string, number>();
  let offset = 0;
  while (offset + 30 <= zipBytes.byteLength) {
    const signature = view.getUint32(offset, true);
    if (signature !== 0x04034b50) break;
    const method = view.getUint16(offset + 8, true);
    const compressedSize = view.getUint32(offset + 18, true);
    const nameLen = view.getUint16(offset + 26, true);
    const extraLen = view.getUint16(offset + 28, true);
    const name = decoder.decode(zipBytes.subarray(offset + 30, offset + 30 + nameLen));
    methods.set(name, method);
    offset += 30 + nameLen + extraLen + compressedSize;
  }
  return methods;
}

test("createZipArchive uses level 0 (STORE) for compressed media and DEFLATE for JSON", async () => {
  const archive = await createZipArchive({
    "media/photo.jpg": new Uint8Array(2048).fill(0x41),
    "media/clip.mp4": new Uint8Array(2048).fill(0x42),
    "general/messages.json": strToU8(JSON.stringify({ repeated: "hello ".repeat(300) })),
  });

  const methods = zipCompressionMethods(archive);
  assert.equal(methods.get("media/photo.jpg"), 0);
  assert.equal(methods.get("media/clip.mp4"), 0);
  assert.equal(methods.get("general/messages.json"), 8);

  const unzipped = unzipSync(archive);
  assert.equal(unzipped["media/photo.jpg"].byteLength, 2048);
  assert.equal(unzipped["media/clip.mp4"].byteLength, 2048);
  assert.ok(unzipped["general/messages.json"].byteLength > 0);
});

test("downloadAttachments preserves sanitized original filenames and fixes -2/-3 collisions", async () => {
  const saved: Array<{ blob: Blob; filename: string }> = [];
  const context: ExportContext = {
    guild: { id: "g1", name: "My Server" },
    channels: [{ id: "c1", type: 0, name: "general" }],
  };
  const messages = [
    makeMessage({
      id: "m1",
      attachments: [
        makeAttachment({ id: "a1", filename: "../bad:photo.jpg" }),
        makeAttachment({ id: "a2", filename: "../bad:photo.jpg" }),
        makeAttachment({ id: "a3", filename: "../bad:photo.jpg" }),
      ],
    }),
  ];

  const result = await downloadAttachments(
    messages,
    context,
    "media",
    new AbortController().signal,
    () => {},
    {
      fetchImpl: async () => new Response(new Uint8Array([1, 2, 3, 4])),
      saveBlobImpl: (blob, filename) => saved.push({ blob, filename }),
    },
  );

  assert.equal(result.completed, 3);
  assert.equal(result.failures.length, 0);
  assert.equal(saved.length, 1);
  assert.equal(saved[0].filename, "My Server.zip");

  const entries = unzipSync(new Uint8Array(await saved[0].blob.arrayBuffer()));
  assert.deepEqual(
    Object.keys(entries).sort(),
    ["bad-photo-2.jpg", "bad-photo-3.jpg", "bad-photo.jpg"],
  );
});

test("downloadAttachments disambiguates colliding multi-channel folder names", async () => {
  const saved: Array<{ blob: Blob; filename: string }> = [];
  const channels: Channel[] = [
    { id: "c1", type: 0, name: "general" },
    { id: "c2", type: 0, name: "general" },
  ];
  const messages = [
    makeMessage({ id: "m1", channel_id: "c1", attachments: [makeAttachment({ id: "a1", filename: "a.png" })] }),
    makeMessage({ id: "m2", channel_id: "c2", attachments: [makeAttachment({ id: "a2", filename: "b.png" })] }),
  ];

  const result = await downloadAttachments(
    messages,
    { guild: { id: "g1", name: "Server" }, channels },
    "media",
    new AbortController().signal,
    () => {},
    {
      fetchImpl: async () => new Response(new Uint8Array([9, 8, 7, 6])),
      saveBlobImpl: (blob, filename) => saved.push({ blob, filename }),
    },
  );

  assert.equal(result.completed, 2);
  const entries = unzipSync(new Uint8Array(await saved[0].blob.arrayBuffer()));
  assert.deepEqual(
    Object.keys(entries).sort(),
    ["general-c2/b.png", "general/a.png"],
  );
});

test("downloadAttachments refreshes signed CDN URLs and falls back cleanly if refresh fails", async () => {
  const fetchedUrls: string[] = [];
  const originalUrl = "https://cdn.discordapp.com/attachments/1/2/pic.png?ex=expired";
  const freshUrl = "https://cdn.discordapp.com/attachments/1/2/pic.png?ex=fresh";
  const context: ExportContext = {
    guild: null,
    channels: [{ id: "c1", type: 1, name: "dm" }],
  };
  const msg = makeMessage({
    attachments: [makeAttachment({ filename: "pic.png", url: originalUrl })],
  });

  const okResult = await downloadAttachments(
    [msg],
    context,
    "media",
    new AbortController().signal,
    () => {},
    {
      refreshUrls: async () => new Map([[originalUrl, freshUrl]]),
      fetchImpl: async (input) => {
        fetchedUrls.push(String(input));
        return new Response(new Uint8Array([1, 2, 3, 4]));
      },
      saveBlobImpl: () => {},
    },
  );
  assert.equal(okResult.completed, 1);
  assert.deepEqual(fetchedUrls, [freshUrl]);

  // Fallback on refresh error
  fetchedUrls.length = 0;
  const fallbackResult = await downloadAttachments(
    [msg],
    context,
    "media",
    new AbortController().signal,
    () => {},
    {
      refreshUrls: async () => {
        throw new Error("Refresh unavailable");
      },
      fetchImpl: async (input) => {
        fetchedUrls.push(String(input));
        return new Response(new Uint8Array([1, 2, 3, 4]));
      },
      saveBlobImpl: () => {},
    },
  );
  assert.equal(fallbackResult.completed, 1);
  assert.deepEqual(fetchedUrls, [originalUrl]);
});

test("downloadAttachments enforces memory limit and supports immediate abort", async () => {
  const context: ExportContext = {
    guild: null,
    channels: [{ id: "c1", type: 1, name: "dm" }],
  };
  const messages = [
    makeMessage({
      attachments: [
        makeAttachment({ id: "a1", filename: "big.png", size: 100 }),
        makeAttachment({ id: "a2", filename: "small.png", size: 4 }),
      ],
    }),
  ];

  const capResult = await downloadAttachments(
    messages,
    context,
    "media",
    new AbortController().signal,
    () => {},
    {
      maxBytes: 10,
      fetchImpl: async () => new Response(new Uint8Array([1, 2, 3, 4])),
      saveBlobImpl: () => {},
    },
  );
  assert.equal(capResult.completed, 1);
  assert.equal(capResult.failures.length, 1);
  assert.match(capResult.failures[0].reason, /memory limit/i);

  const abortController = new AbortController();
  abortController.abort();
  await assert.rejects(
    () =>
      downloadAttachments(
        messages,
        context,
        "media",
        abortController.signal,
        () => {},
        {
          fetchImpl: async () => new Response(new Uint8Array([1, 2, 3, 4])),
          saveBlobImpl: () => {},
        },
      ),
    (err: unknown) => err instanceof DOMException && err.name === "AbortError",
  );
});
