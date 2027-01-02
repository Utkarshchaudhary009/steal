import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  consumePreviewRateLimit,
  decodeHtmlEntities,
  extractLinkPreviewMeta,
  fetchPinnedHtml,
  resetPreviewRateLimitForTests,
  resolveAndPinPublicHost,
} from "../src/lib/link-preview.ts";

describe("link-preview SSRF and DNS pinning", () => {
  it("blocks private, loopback, link-local, and mixed public+private DNS records", async () => {
    assert.equal(await resolveAndPinPublicHost("http://127.0.0.1/admin"), null);
    assert.equal(
      await resolveAndPinPublicHost("http://169.254.169.254/latest/meta-data/"),
      null,
    );
    assert.equal(
      await resolveAndPinPublicHost("https://rebind.example", async () => [
        { address: "93.184.216.34", family: 4 },
        { address: "127.0.0.1", family: 4 },
      ]),
      null,
    );
  });

  it("pins a single validated public DNS record per host", async () => {
    let calls = 0;
    const pinned = await resolveAndPinPublicHost(
      "https://example.com/post",
      async () => {
        calls += 1;
        return [{ address: "93.184.216.34", family: 4 }];
      },
    );
    assert.deepEqual(pinned, { address: "93.184.216.34", family: 4 });
    assert.equal(calls, 1);
  });

  it("rejects disallowed URL schemes and blocked hosts before opening a socket", async () => {
    const controller = new AbortController();
    const js = await fetchPinnedHtml("javascript:alert(1)", {
      signal: controller.signal,
    });
    assert.equal(js.kind, "blocked");

    const meta = await fetchPinnedHtml(
      "http://169.254.169.254/latest/meta-data/",
      { signal: controller.signal },
    );
    assert.equal(meta.kind, "blocked");
  });
  it("aborts stalled DNS lookups when the AbortSignal fires", async () => {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 25);
    try {
      const start = Date.now();
      const pinned = await resolveAndPinPublicHost(
        "https://slow.example",
        () => new Promise(() => {}),
        controller.signal,
      );
      const elapsed = Date.now() - start;
      assert.equal(pinned, null);
      assert.ok(elapsed < 500, `Expected fast abort, got ${elapsed}ms`);
    } finally {
      clearTimeout(timer);
    }
  });
});

describe("link-preview metadata extraction and entities", () => {
  it("decodes named, decimal, and hex HTML entities", () => {
    assert.equal(
      decodeHtmlEntities("A &amp; B &quot;C&quot; &#39;D&#39; &#x2014; E"),
      "A & B \"C\" 'D' — E",
    );
  });

  it("extracts OG metadata and drops unsafe image/favicon URLs", () => {
    const html = `
      <html><head>
        <meta property="og:title" content="Dia &amp; Craft" />
        <meta property="og:description" content="Calm workspace tools" />
        <meta property="og:site_name" content="Dia Browser" />
        <meta property="og:image" content="/og.png" />
        <link rel="icon" href="javascript:alert(1)" />
        <title>Fallback</title>
      </head></html>
    `;
    const meta = extractLinkPreviewMeta(html, "https://www.diabrowser.com/");
    assert.equal(meta.title, "Dia & Craft");
    assert.equal(meta.description, "Calm workspace tools");
    assert.equal(meta.siteName, "Dia Browser");
    assert.equal(meta.imageUrl, "https://www.diabrowser.com/og.png");
    assert.equal(meta.faviconUrl, null);
  });
});

describe("link-preview rate limiting", () => {
  it("caps requests per key within the active window", () => {
    resetPreviewRateLimitForTests();
    const now = 1_000_000;
    assert.equal(consumePreviewRateLimit("user:a", now, 2), true);
    assert.equal(consumePreviewRateLimit("user:a", now + 10, 2), true);
    assert.equal(consumePreviewRateLimit("user:a", now + 20, 2), false);
    assert.equal(consumePreviewRateLimit("user:b", now + 20, 2), true);
    // Resets after window elapses
    assert.equal(consumePreviewRateLimit("user:a", now + 61_000, 2), true);
  });
});
