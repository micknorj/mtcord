import { createContentMessageHandler } from "./lib/token-reader.ts";

if (typeof chrome !== "undefined" && chrome.runtime?.onMessage) {
  chrome.runtime.onMessage.addListener(createContentMessageHandler());
}
