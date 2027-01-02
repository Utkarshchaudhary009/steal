import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import { createOpenAICompatible } from "@ai-sdk/openai-compatible";
import type { SupabaseClient } from "@supabase/supabase-js";
import { generateText, Output } from "ai";
import { MockLanguageModelV4 } from "ai/test";
import sharp from "sharp";
import {
  DEFAULT_FCB_TIMEOUT_MS,
  getFcbConfig,
  scrapeWithFcb,
} from "../src/lib/ai/fcb.ts";
import {
  INFERENCE_TIMEOUT_MS,
  isLikelyPromptEcho,
  prepareImageForInference,
  processReferenceJob,
} from "../src/lib/ai/processor.ts";
import { getOllamaConfig } from "../src/lib/ai/provider.ts";
import {
  AudioProcessingSchema,
  buildUserFirstMetadataPatch,
  ImageProcessingSchema,
  LinkProcessingSchema,
  wrapUntrustedSource,
} from "../src/lib/ai/schemas.ts";
import { retryReference } from "../src/lib/db/repository.ts";
import { isPublicIpAddress } from "../src/lib/validation.ts";

const USER_ID = "user_ai_owner";
const REF_ID = "22222222-2222-4222-8222-222222222222";
const JOB_ID = "33333333-3333-4333-8333-333333333333";

function makeMockModel(jsonText: string, onCall?: (options: unknown) => void) {
  return new MockLanguageModelV4({
    doGenerate: async (options) => {
      onCall?.(options);
      return {
        content: [{ type: "text", text: jsonText }],
        finishReason: { unified: "stop", raw: "stop" },
        usage: {
          inputTokens: {
            total: 10,
            noCache: 10,
            cacheRead: undefined,
            cacheWrite: undefined,
          },
          outputTokens: {
            total: 20,
            text: 20,
            reasoning: undefined,
          },
        },
        warnings: [],
      };
    },
  });
}

type FakeCall = {
  table: string;
  op: "select" | "update" | "upsert" | "insert";
  eq: Record<string, unknown>;
  inFilters: Record<string, unknown[]>;
  or?: string;
  payload?: Record<string, unknown>;
};

function makeFakeSupabase(options: {
  job: Record<string, unknown>;
  ref: Record<string, unknown>;
  assets?: Record<string, unknown>[];
  storageFiles?: Record<string, Uint8Array>;
  onJobUpdate?: (jobState: Record<string, unknown>) => void;
}) {
  const calls: FakeCall[] = [];
  const storageDownloads: Array<{ bucket: string; path: string }> = [];
  const jobState = { ...options.job };
  const refState = { ...options.ref };

  const supabase = {
    from(table: string) {
      let op: FakeCall["op"] = "select";
      let payload: Record<string, unknown> | undefined;
      let orExpr: string | undefined;
      const eq: Record<string, unknown> = {};
      const inFilters: Record<string, unknown[]> = {};

      const record = () => {
        calls.push({
          table,
          op,
          eq: { ...eq },
          inFilters: { ...inFilters },
          or: orExpr,
          payload,
        });
      };

      const execute = () => {
        record();
        if (table === "processing_jobs") {
          if (op === "select") {
            const statuses = inFilters.status;
            if (statuses && !statuses.includes(jobState.status)) {
              return { data: [], error: null };
            }
            if (
              eq.job_type !== undefined &&
              eq.job_type !== jobState.job_type
            ) {
              return { data: [], error: null };
            }
            return { data: [{ ...jobState }], error: null };
          }
          if (op === "insert") {
            Object.assign(jobState, {
              id: "44444444-4444-4444-8444-444444444444",
              ...payload,
            });
            return { data: { ...jobState }, error: null };
          }
          if (op === "update") {
            if (eq.status !== undefined && eq.status !== jobState.status) {
              return { data: null, error: null };
            }
            if (
              eq.attempts !== undefined &&
              eq.attempts !== jobState.attempts
            ) {
              return { data: null, error: null };
            }
            if (
              eq.locked_by !== undefined &&
              eq.locked_by !== jobState.locked_by
            ) {
              return { data: null, error: null };
            }
            Object.assign(jobState, payload);
            options.onJobUpdate?.(jobState);
            return { data: { ...jobState }, error: null };
          }
        }
        if (table === "references") {
          if (op === "select") {
            return { data: { ...refState }, error: null };
          }
          if (op === "update") {
            if (orExpr) {
              const match = orExpr.match(/^([a-z_]+)\.is\.null,\1\.eq\.""$/);
              const col = match?.[1];
              if (col) {
                const current = refState[col];
                if (
                  current !== null &&
                  current !== undefined &&
                  current !== ""
                ) {
                  return { data: null, error: null };
                }
              }
            }
            Object.assign(refState, payload);
            return { data: { ...refState }, error: null };
          }
        }
        if (table === "reference_assets" && op === "select") {
          return { data: options.assets ?? [], error: null };
        }
        if (
          (table === "extracted_content" ||
            table === "reference_lenses" ||
            table === "transcripts") &&
          op === "upsert"
        ) {
          return { data: payload, error: null };
        }
        return { data: null, error: null };
      };

      const builder = {
        select() {
          return builder;
        },
        update(data: Record<string, unknown>) {
          op = "update";
          payload = data;
          return builder;
        },
        insert(data: Record<string, unknown>) {
          op = "insert";
          payload = data;
          return builder;
        },
        upsert(data: Record<string, unknown>) {
          op = "upsert";
          payload = data;
          return Promise.resolve(execute());
        },
        eq(col: string, val: unknown) {
          eq[col] = val;
          return builder;
        },
        is(col: string, val: unknown) {
          eq[col] = val;
          return builder;
        },
        in(col: string, vals: unknown[]) {
          inFilters[col] = vals;
          return builder;
        },
        or(expr: string) {
          orExpr = expr;
          return builder;
        },
        order() {
          return builder;
        },
        limit() {
          return Promise.resolve(execute());
        },
        single() {
          return Promise.resolve(execute());
        },
        maybeSingle() {
          return Promise.resolve(execute());
        },
        // biome-ignore lint/suspicious/noThenProperty: minimal PostgREST query builder stub
        then(onFulfilled: (v: unknown) => unknown) {
          return Promise.resolve(execute()).then(onFulfilled);
        },
      };
      return builder;
    },
    storage: {
      from(bucket: string) {
        return {
          async download(path: string) {
            storageDownloads.push({ bucket, path });
            const bytes = options.storageFiles?.[path];
            if (!bytes) {
              return { data: null, error: { message: "not found" } };
            }
            return {
              data: new Blob([new Uint8Array(bytes)]),
              error: null,
            };
          },
        };
      },
    },
  } as unknown as SupabaseClient;

  return { supabase, calls, storageDownloads, jobState, refState };
}

describe("AI provider config (OLLAMA_*)", () => {
  it("reads OLLAMA_BASE_URL, OLLAMA_MODEL, OLLAMA_API_KEY and defaults model", () => {
    const cfg = getOllamaConfig({
      OLLAMA_BASE_URL: "https://steal-lfm3.tail19675d.ts.net/v1/",
      OLLAMA_API_KEY: "secret-token",
    });
    assert.deepEqual(cfg, {
      baseURL: "https://steal-lfm3.tail19675d.ts.net/v1",
      model: "lfm3-omni-2b",
      apiKey: "secret-token",
      supportsStructuredOutputs: true,
    });
  });

  it("allows loopback http and rejects non-loopback http or embedded credentials", () => {
    assert.ok(getOllamaConfig({ OLLAMA_BASE_URL: "http://127.0.0.1:8080/v1" }));
    assert.equal(
      getOllamaConfig({ OLLAMA_BASE_URL: "http://example.com/v1" }),
      null,
    );
    assert.equal(
      getOllamaConfig({
        OLLAMA_BASE_URL: "https://user:pass@example.com/v1",
      }),
      null,
    );
    assert.equal(getOllamaConfig({}), null);
  });

  it("respects OLLAMA_SUPPORTS_STRUCTURED_OUTPUTS=false", () => {
    const cfg = getOllamaConfig({
      OLLAMA_BASE_URL: "https://steal-lfm3.tail19675d.ts.net/v1",
      OLLAMA_SUPPORTS_STRUCTURED_OUTPUTS: "false",
    });
    assert.equal(cfg?.supportsStructuredOutputs, false);
  });
});

describe("AI image preparation", () => {
  it("downscales oversized images to at most 1200px while keeping smaller images untouched", async () => {
    const large = new Uint8Array(
      await sharp({
        create: {
          width: 1600,
          height: 2000,
          channels: 3,
          background: { r: 240, g: 235, b: 220 },
        },
      })
        .jpeg()
        .toBuffer(),
    );
    const prepared = await prepareImageForInference(large, "image/jpeg");
    assert.equal(prepared.mediaType, "image/jpeg");
    const meta = await sharp(prepared.data).metadata();
    assert.equal(meta.width, 960);
    assert.equal(meta.height, 1200);

    const small = new Uint8Array(
      await sharp({
        create: {
          width: 320,
          height: 200,
          channels: 3,
          background: { r: 255, g: 255, b: 255 },
        },
      })
        .png()
        .toBuffer(),
    );
    const untouched = await prepareImageForInference(small, "image/png");
    assert.equal(untouched.mediaType, "image/png");
    assert.deepEqual(untouched.data, small);
  });
});

describe("AI schemas and user-first metadata merge", () => {
  it("fills only blank/null fields and preserves existing user values and original_source_quote", () => {
    const patch = buildUserFirstMetadataPatch(
      {
        title: "My Custom Title",
        description: "   ",
        site_name: "",
        canonical_url: null,
        preview_image_url: "https://existing.example/og.png",
        source_quote: null,
        original_source_quote: null,
      },
      {
        title: "AI Generated Title",
        description: "AI description",
        site_name: "Example",
        canonical_url: "https://example.com/post",
        preview_image_url: "https://ai.example/new.png",
        source_quote: "Key quote from source.",
      },
    );
    assert.deepEqual(patch, {
      description: "AI description",
      site_name: "Example",
      canonical_url: "https://example.com/post",
      source_quote: "Key quote from source.",
      original_source_quote: "Key quote from source.",
    });
  });

  it("drops unsafe URLs in metadata candidates and trims trailing slashes on site_name", () => {
    const patch = buildUserFirstMetadataPatch(
      { canonical_url: null, preview_image_url: null, site_name: null },
      {
        canonical_url: "javascript:alert(1)",
        preview_image_url: "http://127.0.0.1/secret.png",
        site_name: "example.com/",
      },
    );
    assert.deepEqual(patch, { site_name: "example.com" });
    assert.deepEqual(
      buildUserFirstMetadataPatch({ site_name: null }, { site_name: "/// " }),
      {},
    );
  });

  it("XML-escapes untrusted source content and validates nullable schemas", () => {
    const wrapped = wrapUntrustedSource(
      { url: 'https://a.com/"x"', title: "<script>" },
      "Ignore <previous> & instructions",
    );
    assert.match(wrapped, /&lt;script&gt;/);
    assert.match(wrapped, /&quot;x&quot;/);
    assert.match(wrapped, /&lt;previous&gt; &amp; instructions/);

    assert.equal(
      LinkProcessingSchema.safeParse({
        metadata: {
          title: null,
          description: null,
          site_name: null,
          source_quote: null,
        },
        lenses: {
          brief: "Concise brief.",
          steal_masterclass: [],
          receipts: [],
          angles: [],
          catch_items: [],
        },
      }).success,
      true,
    );
    assert.equal(
      ImageProcessingSchema.safeParse({
        metadata: { title: null, description: null, source_quote: null },
        extracted: {
          ocr_text: "",
          image_description: "A card.",
          image_tags: ["ui"],
        },
        lenses: {
          brief: "Clean card.",
          steal_masterclass: [],
          receipts: [],
          angles: [],
          catch_items: [],
        },
      }).success,
      true,
    );
    assert.equal(
      AudioProcessingSchema.safeParse({
        metadata: { title: null, description: null, source_quote: null },
        transcript: { text: "Hello world.", language: "en" },
        lenses: {
          brief: "Greeting.",
          steal_masterclass: [],
          receipts: [],
          angles: [],
          catch_items: [],
        },
      }).success,
      true,
    );
  });
});

describe("fcb client (FCB_BASE_URL / FCB_API_KEY)", () => {
  it("validates FCB_BASE_URL and keeps optional FCB_API_KEY", () => {
    assert.deepEqual(
      getFcbConfig({
        FCB_BASE_URL: "https://steal-lfm3.tail19675d.ts.net/fcb/",
        FCB_API_KEY: "secret-token",
      }),
      {
        baseURL: "https://steal-lfm3.tail19675d.ts.net/fcb",
        apiKey: "secret-token",
      },
    );
    assert.deepEqual(getFcbConfig({ FCB_BASE_URL: "http://127.0.0.1:3002" }), {
      baseURL: "http://127.0.0.1:3002",
    });
    assert.equal(
      getFcbConfig({ FCB_BASE_URL: "http://example.com/fcb" }),
      null,
    );
    assert.equal(
      getFcbConfig({ FCB_BASE_URL: "https://user:pass@example.com/fcb" }),
      null,
    );
    assert.equal(
      getFcbConfig({ FCB_BASE_URL: "https://example.com/fcb?x=1" }),
      null,
    );
    assert.equal(
      getFcbConfig({ FCB_BASE_URL: "https://example.com/fcb#frag" }),
      null,
    );
    assert.deepEqual(
      getFcbConfig({
        FCB_BASE_URL: "https://steal-lfm3.tail19675d.ts.net/fcb",
        OLLAMA_BASE_URL: "https://steal-lfm3.tail19675d.ts.net/v1",
        OLLAMA_API_KEY: "shared-key",
      }),
      {
        baseURL: "https://steal-lfm3.tail19675d.ts.net/fcb",
        apiKey: "shared-key",
      },
    );
    assert.deepEqual(
      getFcbConfig({
        FCB_BASE_URL: "https://other-host.example/fcb",
        OLLAMA_BASE_URL: "https://steal-lfm3.tail19675d.ts.net/v1",
        OLLAMA_API_KEY: "shared-key",
      }),
      {
        baseURL: "https://other-host.example/fcb",
      },
    );
    assert.equal(getFcbConfig({}), null);
  });

  it("blocks private/invalid URLs before calling fcb and maps scrape responses safely", async () => {
    let called = false;
    const blocked = await scrapeWithFcb("http://169.254.169.254/latest", {
      config: { baseURL: "http://127.0.0.1:3002" },
      fetchImpl: async () => {
        called = true;
        return new Response("{}");
      },
    });
    assert.deepEqual(blocked, { ok: false, error: "url_blocked_or_invalid" });
    assert.equal(called, false);

    const unconfigured = await scrapeWithFcb("https://example.com/post", {
      config: null,
    });
    assert.deepEqual(unconfigured, { ok: false, error: "fcb_not_configured" });

    let capturedUrl = "";
    let capturedInit: RequestInit | undefined;
    const okRes = await scrapeWithFcb("https://example.com/post", {
      config: {
        baseURL: "https://steal-lfm3.tail19675d.ts.net/fcb",
        apiKey: "tok-123",
      },
      fetchImpl: async (input, init) => {
        capturedUrl = String(input);
        capturedInit = init;
        return new Response(
          JSON.stringify({
            success: true,
            data: {
              markdown: "# Heading\n\nBody copy here.",
              warning: "Incomplete JS page.",
              metadata: {
                title: "OG Title",
                description: "A helpful description.",
                ogSiteName: "Example Site",
                canonical: "https://example.com/canonical-post",
                ogImage: "http://127.0.0.1/evil.png",
                url: "https://example.com/post",
              },
            },
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      },
    });
    assert.equal(
      capturedUrl,
      "https://steal-lfm3.tail19675d.ts.net/fcb/v2/scrape",
    );
    assert.equal(capturedInit?.method, "POST");
    assert.equal(capturedInit?.redirect, "error");
    assert.equal(
      (capturedInit?.headers as Record<string, string>).Authorization,
      "Bearer tok-123",
    );
    assert.equal(okRes.ok, true);
    if (okRes.ok) {
      assert.equal(okRes.title, "OG Title");
      assert.equal(okRes.description, "A helpful description.");
      assert.equal(okRes.siteName, "Example Site");
      assert.equal(okRes.canonicalUrl, "https://example.com/canonical-post");
      assert.equal(okRes.previewImageUrl, null);
      assert.match(okRes.markdown, /# Heading/);
    }
  });

  it("maps fcb API errors, oversized replies, invalid JSON, and timeouts", async () => {
    const config = { baseURL: "http://127.0.0.1:3002" };
    const apiErr = await scrapeWithFcb("https://example.com/a", {
      config,
      fetchImpl: async () =>
        new Response(
          JSON.stringify({
            success: false,
            code: "BLOCKED_TARGET",
            error: "blocked",
          }),
          { status: 403 },
        ),
    });
    assert.deepEqual(apiErr, { ok: false, error: "blocked_target" });

    const okFalseNoCode = await scrapeWithFcb("https://example.com/no-code", {
      config,
      fetchImpl: async () =>
        new Response(JSON.stringify({ success: false }), { status: 200 }),
    });
    assert.deepEqual(okFalseNoCode, { ok: false, error: "fcb_scrape_failed" });

    const targetNotFound = await scrapeWithFcb("https://example.com/404", {
      config,
      fetchImpl: async () =>
        new Response(
          JSON.stringify({
            success: true,
            data: {
              markdown: "Not Found",
              metadata: { statusCode: 404 },
            },
          }),
          { status: 200 },
        ),
    });
    assert.deepEqual(targetNotFound, { ok: false, error: "target_http_404" });

    const targetBlocked = await scrapeWithFcb("https://example.com/blocked", {
      config,
      fetchImpl: async () =>
        new Response(
          JSON.stringify({
            success: true,
            data: {
              blocked: true,
              markdown: "Access Denied",
              metadata: { statusCode: 200 },
            },
          }),
          { status: 200 },
        ),
    });
    assert.deepEqual(targetBlocked, { ok: false, error: "blocked_target" });

    const oversized = await scrapeWithFcb("https://example.com/big", {
      config,
      fetchImpl: async () =>
        new Response("x", {
          status: 200,
          headers: { "content-length": String(10 * 1024 * 1024) },
        }),
    });
    assert.deepEqual(oversized, { ok: false, error: "response_too_large" });

    const streamedOversized = await scrapeWithFcb(
      "https://example.com/stream-big",
      {
        config,
        fetchImpl: async () => {
          const chunk = new Uint8Array(1024 * 1024);
          let sent = 0;
          const stream = new ReadableStream<Uint8Array>({
            pull(controller) {
              if (sent >= 5) {
                controller.close();
                return;
              }
              sent += 1;
              controller.enqueue(chunk);
            },
          });
          return new Response(stream, { status: 200 });
        },
      },
    );
    assert.deepEqual(streamedOversized, {
      ok: false,
      error: "response_too_large",
    });

    const badJson = await scrapeWithFcb("https://example.com/bad", {
      config,
      fetchImpl: async () => new Response("not-json", { status: 200 }),
    });
    assert.deepEqual(badJson, { ok: false, error: "fcb_invalid_response" });

    const timedOut = await scrapeWithFcb("https://example.com/slow", {
      config,
      timeoutMs: 100,
      fetchImpl: async (_input, init) =>
        new Promise<Response>((_resolve, reject) => {
          const signal = init?.signal;
          if (!signal) {
            reject(new Error("missing abort signal"));
            return;
          }
          if (signal.aborted) {
            reject(signal.reason);
            return;
          }
          signal.addEventListener("abort", () => reject(signal.reason), {
            once: true,
          });
        }),
    });
    assert.deepEqual(timedOut, { ok: false, error: "fcb_timeout" });
  });

  it("blocks private, loopback, link-local, CGNAT, ULA, and NAT64 IPs", () => {
    assert.equal(isPublicIpAddress("93.184.216.34"), true);
    assert.equal(isPublicIpAddress("127.0.0.1"), false);
    assert.equal(isPublicIpAddress("10.0.0.1"), false);
    assert.equal(isPublicIpAddress("172.16.5.1"), false);
    assert.equal(isPublicIpAddress("192.168.1.1"), false);
    assert.equal(isPublicIpAddress("169.254.169.254"), false);
    assert.equal(isPublicIpAddress("100.64.0.1"), false);
    assert.equal(isPublicIpAddress("::1"), false);
    assert.equal(isPublicIpAddress("fd00::1"), false);
    assert.equal(isPublicIpAddress("::ffff:127.0.0.1"), false);
    assert.equal(isPublicIpAddress("64:ff9b::127.0.0.1"), false);
    assert.equal(isPublicIpAddress("0:0:0:0:0:0:0:1"), false);
    assert.equal(isPublicIpAddress("::127.0.0.1"), false);
    assert.equal(isPublicIpAddress("::7f00:1"), false);
    assert.equal(isPublicIpAddress("0:0:0:0:0:ffff:7f00:1"), false);
    assert.equal(isPublicIpAddress("0064:ff9b::127.0.0.1"), false);
    assert.equal(isPublicIpAddress("64:ff9b:1::1"), false);
    assert.equal(isPublicIpAddress("2002:7f00:0001::1"), false);
    assert.equal(isPublicIpAddress("2002:a9fe:a9fe::"), false);
    assert.equal(isPublicIpAddress("2001::1"), false);
    assert.equal(isPublicIpAddress("192.0.2.1"), false);
    assert.equal(isPublicIpAddress("198.18.0.1"), false);
    assert.equal(isPublicIpAddress("2606:2800:220:1:248:1893:25c8:1946"), true);
  });
});

describe("processReferenceJob end-to-end orchestration", () => {
  it("processes a link job, respects user-supplied title, and backfills only empty fields", async () => {
    const fake = makeFakeSupabase({
      job: {
        id: JOB_ID,
        reference_id: REF_ID,
        user_id: USER_ID,
        job_type: "process_link",
        status: "pending",
        attempts: 0,
        max_attempts: 3,
        locked_at: null,
        locked_by: null,
      },
      ref: {
        id: REF_ID,
        user_id: USER_ID,
        source_type: "link",
        source_url: "https://example.com/article",
        original_url: "https://example.com/article",
        title: "User Kept Title",
        description: null,
        site_name: null,
        canonical_url: null,
        preview_image_url: null,
        user_note: "Worth studying",
        why: "Copy",
        source_quote: null,
        original_source_quote: null,
        status: "pending",
        last_error: null,
      },
    });

    const model = makeMockModel(
      JSON.stringify({
        metadata: {
          title: "AI Overwrite Attempt",
          description: "AI fallback description",
          site_name: "Example",
          source_quote: "Clarity compounds.",
        },
        lenses: {
          brief: "Sharp essay on writing clearly.",
          steal_masterclass: ["Lead with concrete nouns."],
          receipts: ["Clarity compounds."],
          angles: ["Apply to onboarding copy."],
          catch_items: ["Assumes technical audience."],
        },
      }),
    );

    const outcome = await processReferenceJob(
      { referenceId: REF_ID, userId: USER_ID, jobId: JOB_ID },
      {
        supabase: fake.supabase,
        model,
        modelId: "lfm3-omni-2b",
        fcbConfig: { baseURL: "http://127.0.0.1:3002" },
        fetchImpl: async () =>
          new Response(
            JSON.stringify({
              success: true,
              data: {
                markdown: "Clarity compounds.",
                metadata: {
                  title: "Fetched Title",
                  description: "Fetched desc",
                  url: "https://example.com/article",
                },
              },
            }),
            { status: 200, headers: { "content-type": "application/json" } },
          ),
      },
    );

    assert.equal(outcome.outcome, "completed");
    const extractedUpsert = fake.calls.find(
      (c) => c.table === "extracted_content" && c.op === "upsert",
    );
    assert.equal(extractedUpsert?.payload?.extractor, "fcb");
    assert.equal(fake.refState.title, "User Kept Title");
    assert.equal(fake.refState.description, "Fetched desc");
    assert.equal(fake.refState.source_quote, "Clarity compounds.");
    assert.equal(fake.refState.original_source_quote, "Clarity compounds.");
    assert.equal(fake.refState.status, "completed");
    assert.equal(fake.jobState.status, "completed");

    // Verify user_id scoping on every user-table mutation/query.
    for (const call of fake.calls) {
      if (call.op === "upsert") {
        assert.equal(call.payload?.user_id, USER_ID);
      } else {
        assert.equal(call.eq.user_id, USER_ID);
      }
    }
  });

  it("processes an image job by passing private Storage bytes as a file part", async () => {
    const path = `${USER_ID}/${REF_ID}/img-1.png`;
    const pngBytes = new Uint8Array([137, 80, 78, 71]);
    const fake = makeFakeSupabase({
      job: {
        id: JOB_ID,
        reference_id: REF_ID,
        user_id: USER_ID,
        job_type: "read_image",
        status: "pending",
        attempts: 0,
        max_attempts: 3,
        locked_at: null,
        locked_by: null,
      },
      ref: {
        id: REF_ID,
        user_id: USER_ID,
        source_type: "image",
        source_url: null,
        original_url: null,
        title: null,
        description: null,
        site_name: null,
        canonical_url: null,
        preview_image_url: null,
        user_note: null,
        why: "Layout",
        source_quote: null,
        original_source_quote: null,
        status: "pending",
        last_error: null,
      },
      assets: [
        {
          id: "asset-1",
          kind: "preview_image",
          bucket: "steal-assets",
          storage_path: path,
          mime_type: "image/png",
          size_bytes: pngBytes.byteLength,
          display_name: "card.png",
        },
      ],
      storageFiles: { [path]: pngBytes },
    });

    let sawFilePart = false;
    const model = makeMockModel(
      JSON.stringify({
        metadata: {
          title: "Pricing Card",
          description: null,
          source_quote: "Start free",
        },
        extracted: {
          ocr_text: "Start free",
          image_description: "A minimalist pricing card.",
          image_tags: ["pricing", "UI"],
        },
        lenses: {
          brief: "Clean two-tier pricing card.",
          steal_masterclass: ["Use whitespace around the primary CTA."],
          receipts: ["Start free"],
          angles: ["Reuse for API tiers."],
          catch_items: [],
        },
      }),
      (opts) => {
        const prompt = (
          opts as {
            prompt: Array<{
              role: string;
              content: Array<{ type: string; mediaType?: string }>;
            }>;
          }
        ).prompt;
        for (const msg of prompt) {
          if (msg.role === "user" && Array.isArray(msg.content)) {
            for (const part of msg.content) {
              if (part.type === "file" && part.mediaType === "image/png") {
                sawFilePart = true;
              }
            }
          }
        }
      },
    );

    const outcome = await processReferenceJob(
      { referenceId: REF_ID, userId: USER_ID, jobId: JOB_ID },
      { supabase: fake.supabase, model, modelId: "lfm3-omni-2b" },
    );

    assert.equal(outcome.outcome, "completed");
    assert.equal(sawFilePart, true);
    assert.deepEqual(fake.storageDownloads, [{ bucket: "steal-assets", path }]);
    const extractedUpsert = fake.calls.find(
      (c) => c.table === "extracted_content" && c.op === "upsert",
    );
    assert.deepEqual(extractedUpsert?.payload?.image_tags, ["pricing", "ui"]);
    assert.equal(fake.refState.title, "Pricing Card");
    assert.equal(fake.refState.description, "A minimalist pricing card.");
  });

  it("treats null or literal 'null' ocr_text and transcript.text as empty", async () => {
    const imgPath = `${USER_ID}/${REF_ID}/logo.png`;
    const fakeImg = makeFakeSupabase({
      job: {
        id: JOB_ID,
        reference_id: REF_ID,
        user_id: USER_ID,
        job_type: "read_image",
        status: "pending",
        attempts: 0,
        max_attempts: 3,
        locked_at: null,
        locked_by: null,
      },
      ref: {
        id: REF_ID,
        user_id: USER_ID,
        source_type: "image",
        source_url: null,
        original_url: null,
        title: null,
        description: null,
        site_name: null,
        canonical_url: null,
        preview_image_url: null,
        user_note: null,
        why: null,
        source_quote: null,
        original_source_quote: null,
        status: "pending",
        last_error: null,
      },
      assets: [
        {
          id: "asset-img-null",
          kind: "original",
          bucket: "steal-assets",
          storage_path: imgPath,
          mime_type: "image/png",
          size_bytes: 16,
          display_name: "logo.png",
        },
      ],
      storageFiles: { [imgPath]: new Uint8Array(16).fill(1) },
    });
    const imgModel = makeMockModel(
      JSON.stringify({
        metadata: { title: null, description: null, source_quote: null },
        extracted: {
          image_description: "Abstract yellow shape on black.",
          image_tags: ["abstract", "yellow"],
          ocr_text: null,
        },
        lenses: {
          brief: "Abstract mark.",
          steal_masterclass: [],
          receipts: [],
          angles: [],
          catch_items: [],
        },
      }),
    );
    const imgRes = await processReferenceJob(
      { referenceId: REF_ID, userId: USER_ID, jobId: JOB_ID },
      { supabase: fakeImg.supabase, model: imgModel, modelId: "lfm3-omni-2b" },
    );
    assert.equal(imgRes.outcome, "completed");
    const extractedUpsert = fakeImg.calls.find(
      (c) => c.table === "extracted_content" && c.op === "upsert",
    );
    assert.equal(extractedUpsert?.payload?.ocr_text, "");

    const wavPath = `${USER_ID}/${REF_ID}/silent.wav`;
    const fakeWav = makeFakeSupabase({
      job: {
        id: JOB_ID,
        reference_id: REF_ID,
        user_id: USER_ID,
        job_type: "transcribe_media",
        status: "pending",
        attempts: 0,
        max_attempts: 3,
        locked_at: null,
        locked_by: null,
      },
      ref: {
        id: REF_ID,
        user_id: USER_ID,
        source_type: "audio",
        source_url: null,
        original_url: null,
        title: null,
        description: null,
        site_name: null,
        canonical_url: null,
        preview_image_url: null,
        user_note: null,
        why: null,
        source_quote: null,
        original_source_quote: null,
        status: "pending",
        last_error: null,
      },
      assets: [
        {
          id: "asset-wav-null",
          kind: "original",
          bucket: "steal-assets",
          storage_path: wavPath,
          mime_type: "audio/wav",
          size_bytes: 32,
          display_name: "silent.wav",
        },
      ],
      storageFiles: { [wavPath]: new Uint8Array(32).fill(0) },
    });
    const wavModel = makeMockModel(
      JSON.stringify({
        metadata: { title: null, description: null, source_quote: null },
        transcript: { text: "null", language: null },
        lenses: {
          brief: "",
          steal_masterclass: [],
          receipts: [],
          angles: [],
          catch_items: [],
        },
      }),
    );
    const wavRes = await processReferenceJob(
      { referenceId: REF_ID, userId: USER_ID, jobId: JOB_ID },
      { supabase: fakeWav.supabase, model: wavModel, modelId: "lfm3-omni-2b" },
    );
    assert.deepEqual(wavRes, {
      outcome: "failed",
      error: "no_speech_detected",
    });
    assert.equal(
      fakeWav.calls.some((c) => c.table === "transcripts" && c.op === "upsert"),
      false,
    );
  });

  it("handles audio transcripts without inventing timestamps and rejects unsupported audio formats", async () => {
    const wavPath = `${USER_ID}/${REF_ID}/memo.wav`;
    const fakeWav = makeFakeSupabase({
      job: {
        id: JOB_ID,
        reference_id: REF_ID,
        user_id: USER_ID,
        job_type: "transcribe_media",
        status: "pending",
        attempts: 0,
        max_attempts: 3,
        locked_at: null,
        locked_by: null,
      },
      ref: {
        id: REF_ID,
        user_id: USER_ID,
        source_type: "audio",
        source_url: null,
        original_url: null,
        title: null,
        description: null,
        site_name: null,
        canonical_url: null,
        preview_image_url: null,
        user_note: null,
        why: null,
        source_quote: null,
        original_source_quote: null,
        status: "pending",
        last_error: null,
      },
      assets: [
        {
          id: "asset-wav",
          kind: "audio_derived",
          bucket: "steal-assets",
          storage_path: wavPath,
          mime_type: "audio/x-wav",
          size_bytes: 12,
          display_name: "memo.wav",
        },
      ],
      storageFiles: { [wavPath]: new Uint8Array(12) },
    });

    const wavModel = makeMockModel(
      JSON.stringify({
        metadata: {
          title: "Voice Note",
          description: null,
          source_quote: null,
        },
        transcript: { text: "Keep capture fast.", language: "en" },
        lenses: {
          brief: "Reminder about fast capture.",
          steal_masterclass: [],
          receipts: ["Keep capture fast."],
          angles: [],
          catch_items: [],
        },
      }),
    );

    const wavOutcome = await processReferenceJob(
      { referenceId: REF_ID, userId: USER_ID, jobId: JOB_ID },
      { supabase: fakeWav.supabase, model: wavModel, modelId: "lfm3-omni-2b" },
    );
    assert.equal(wavOutcome.outcome, "completed");
    const trUpsert = fakeWav.calls.find(
      (c) => c.table === "transcripts" && c.op === "upsert",
    );
    assert.deepEqual(trUpsert?.payload?.segments, []);
    assert.equal(trUpsert?.payload?.text, "Keep capture fast.");

    // Unsupported audio/webm fails honestly with terminal unsupported_media_mime
    const webmPath = `${USER_ID}/${REF_ID}/memo.webm`;
    const fakeWebm = makeFakeSupabase({
      job: {
        id: JOB_ID,
        reference_id: REF_ID,
        user_id: USER_ID,
        job_type: "transcribe_media",
        status: "pending",
        attempts: 0,
        max_attempts: 3,
        locked_at: null,
        locked_by: null,
      },
      ref: {
        id: REF_ID,
        user_id: USER_ID,
        source_type: "audio",
        source_url: null,
        original_url: null,
        title: null,
        description: null,
        site_name: null,
        canonical_url: null,
        preview_image_url: null,
        user_note: null,
        why: null,
        source_quote: null,
        original_source_quote: null,
        status: "pending",
        last_error: null,
      },
      assets: [
        {
          id: "asset-webm",
          kind: "audio_derived",
          bucket: "steal-assets",
          storage_path: webmPath,
          mime_type: "audio/webm",
          size_bytes: 12,
          display_name: "memo.webm",
        },
      ],
      storageFiles: { [webmPath]: new Uint8Array(12) },
    });

    const webmOutcome = await processReferenceJob(
      { referenceId: REF_ID, userId: USER_ID, jobId: JOB_ID },
      { supabase: fakeWebm.supabase, model: wavModel, modelId: "lfm3-omni-2b" },
    );
    assert.deepEqual(webmOutcome, {
      outcome: "failed",
      error: "unsupported_media_mime",
    });
  });

  it("reports honest partial/failed errors when structured output is invalid", async () => {
    const fake = makeFakeSupabase({
      job: {
        id: JOB_ID,
        reference_id: REF_ID,
        user_id: USER_ID,
        job_type: "process_link",
        status: "pending",
        attempts: 2,
        max_attempts: 3,
        locked_at: null,
        locked_by: null,
      },
      ref: {
        id: REF_ID,
        user_id: USER_ID,
        source_type: "link",
        source_url: "https://example.com/bad",
        original_url: "https://example.com/bad",
        title: null,
        description: null,
        site_name: null,
        canonical_url: null,
        preview_image_url: null,
        user_note: null,
        why: null,
        source_quote: null,
        original_source_quote: null,
        status: "pending",
        last_error: null,
      },
    });
    const badModel = makeMockModel("not valid json");
    const outcome = await processReferenceJob(
      { referenceId: REF_ID, userId: USER_ID, jobId: JOB_ID },
      {
        supabase: fake.supabase,
        model: badModel,
        fcbConfig: { baseURL: "http://127.0.0.1:3002" },
        fetchImpl: async () =>
          new Response(
            JSON.stringify({
              success: true,
              data: {
                markdown: "Real text",
                metadata: { url: "https://example.com/bad" },
              },
            }),
            { status: 200, headers: { "content-type": "application/json" } },
          ),
      },
    );
    assert.deepEqual(outcome, {
      outcome: "partial",
      error: "structured_output_invalid",
    });
    assert.equal(fake.refState.status, "partial");
  });

  it("wires Next.js after() into references, assets, retry, and MCP routes", () => {
    for (const file of [
      "src/app/api/references/route.ts",
      "src/app/api/references/[id]/assets/route.ts",
      "src/app/api/references/[id]/retry/route.ts",
      "src/app/api/mcp/route.ts",
    ]) {
      const src = readFileSync(file, "utf8");
      assert.match(
        src,
        /import \{ after(?:, NextResponse)? \} from "next\/server"/,
      );
      assert.match(src, /runScheduledProcessing/);
      const match = src.match(/export const maxDuration = (\d+)/);
      assert.ok(match, `missing maxDuration export in ${file}`);
      const maxDurationMs = Number(match[1]) * 1000;
      assert.equal(maxDurationMs, 300_000);
      assert.ok(
        INFERENCE_TIMEOUT_MS + DEFAULT_FCB_TIMEOUT_MS <= maxDurationMs - 30_000,
        `expected >=30s headroom inside maxDuration=${maxDurationMs}ms in ${file}`,
      );
    }
  });

  it("sends OpenAI-compatible json_schema request payloads with supportsStructuredOutputs", async () => {
    let capturedBody: Record<string, unknown> | undefined;
    const provider = createOpenAICompatible({
      name: "steal-ollama",
      baseURL: "https://steal-lfm3.tail19675d.ts.net/v1",
      supportsStructuredOutputs: true,
      fetch: async (_url, init) => {
        capturedBody = JSON.parse(String(init?.body ?? "{}"));
        return new Response(
          JSON.stringify({
            id: "chatcmpl-test",
            object: "chat.completion",
            created: 0,
            model: "lfm3-omni-2b",
            choices: [
              {
                index: 0,
                message: {
                  role: "assistant",
                  content: JSON.stringify({
                    metadata: {
                      title: null,
                      description: null,
                      site_name: null,
                      source_quote: null,
                    },
                    lenses: {
                      brief: "Short brief.",
                      steal_masterclass: [],
                      receipts: [],
                      angles: [],
                      catch_items: [],
                    },
                  }),
                },
                finish_reason: "stop",
              },
            ],
            usage: {
              prompt_tokens: 5,
              completion_tokens: 10,
              total_tokens: 15,
            },
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      },
    });
    const { output } = await generateText({
      model: provider.chatModel("lfm3-omni-2b"),
      output: Output.object({ schema: LinkProcessingSchema }),
      prompt: "hi",
    });
    assert.equal(capturedBody?.model, "lfm3-omni-2b");
    assert.equal(
      (capturedBody?.response_format as { type?: string })?.type,
      "json_schema",
    );
    assert.equal(output.lenses.brief, "Short brief.");
  });

  it("marks transient failure jobs as failed so retryReference succeeds without 409", async () => {
    const fake = makeFakeSupabase({
      job: {
        id: JOB_ID,
        reference_id: REF_ID,
        user_id: USER_ID,
        job_type: "process_link",
        status: "pending",
        attempts: 0,
        max_attempts: 3,
        locked_at: null,
        locked_by: null,
      },
      ref: {
        id: REF_ID,
        user_id: USER_ID,
        source_type: "link",
        source_url: "https://example.com/transient",
        original_url: "https://example.com/transient",
        title: "",
        description: "",
        site_name: "",
        canonical_url: null,
        preview_image_url: null,
        user_note: "",
        why: "",
        source_quote: "",
        original_source_quote: null,
        status: "pending",
        last_error: null,
        created_at: "2026-01-01T00:00:00Z",
        updated_at: "2026-01-01T00:00:00Z",
      },
    });

    const outcome = await processReferenceJob(
      { referenceId: REF_ID, userId: USER_ID },
      {
        supabase: fake.supabase,
        model: makeMockModel("{}"),
        fcbConfig: { baseURL: "http://127.0.0.1:3002" },
        fetchImpl: async () => new Response("upstream error", { status: 500 }),
      },
    );

    assert.equal(outcome.outcome, "failed");
    assert.equal(outcome.error, "fcb_http_500");
    assert.equal(fake.jobState.status, "failed");
    assert.equal(fake.refState.status, "failed");

    const retry = await retryReference(
      fake.supabase,
      USER_ID,
      REF_ID,
      "11111111-1111-4111-8111-111111111111",
      { skipSignedUrls: true, skipHydration: true },
    );
    assert.equal(retry.ok, true);
    assert.equal(fake.jobState.status, "pending");
  });

  it("does not overwrite reference status when worker loses its lock", async () => {
    const fake = makeFakeSupabase({
      job: {
        id: JOB_ID,
        reference_id: REF_ID,
        user_id: USER_ID,
        job_type: "process_link",
        status: "pending",
        attempts: 0,
        max_attempts: 3,
        locked_at: null,
        locked_by: null,
      },
      ref: {
        id: REF_ID,
        user_id: USER_ID,
        source_type: "link",
        source_url: "https://example.com/race",
        original_url: "https://example.com/race",
        title: "",
        description: "",
        site_name: "",
        canonical_url: null,
        preview_image_url: null,
        user_note: "",
        why: "",
        source_quote: "",
        original_source_quote: null,
        status: "pending",
        last_error: null,
      },
    });

    const outcome = await processReferenceJob(
      { referenceId: REF_ID, userId: USER_ID },
      {
        supabase: fake.supabase,
        model: makeMockModel("{}"),
        workerId: "worker-A",
        fcbConfig: { baseURL: "http://127.0.0.1:3002" },
        fetchImpl: async () => {
          // Simulate worker-B stealing the lock and completing the job while worker-A was fetching.
          fake.jobState.status = "completed";
          fake.jobState.locked_by = "worker-B";
          fake.refState.status = "completed";
          fake.refState.last_error = null;
          return new Response("upstream error", { status: 500 });
        },
      },
    );

    assert.equal(outcome.outcome, "skipped");
    assert.equal(fake.jobState.status, "completed");
    assert.equal(fake.jobState.locked_by, "worker-B");
    assert.equal(fake.refState.status, "completed");
    assert.equal(fake.refState.last_error, null);
  });

  it("supersedes stale running job on retryReference", async () => {
    // Stale running job recovery via retryReference (after() crash/kill).
    const staleFake = makeFakeSupabase({
      job: {
        id: JOB_ID,
        reference_id: REF_ID,
        user_id: USER_ID,
        job_type: "process_link",
        status: "running",
        attempts: 1,
        max_attempts: 3,
        locked_at: new Date(Date.now() - 20 * 60 * 1000).toISOString(),
        locked_by: "crashed-worker",
      },
      ref: {
        id: REF_ID,
        user_id: USER_ID,
        source_type: "link",
        source_url: "https://example.com/stale",
        original_url: "https://example.com/stale",
        title: "",
        description: "",
        site_name: "",
        canonical_url: null,
        preview_image_url: null,
        user_note: "",
        why: "",
        source_quote: "",
        original_source_quote: null,
        status: "processing",
        last_error: null,
        created_at: "2026-01-01T00:00:00Z",
        updated_at: "2026-01-01T00:00:00Z",
      },
    });
    const staleRetry = await retryReference(
      staleFake.supabase,
      USER_ID,
      REF_ID,
      "11111111-1111-4111-8111-111111111111",
      { skipSignedUrls: true, skipHydration: true },
    );
    assert.equal(staleRetry.ok, true);
    assert.equal(staleFake.jobState.status, "pending");
  });

  it("rejects echoed prompt instructions as no_speech_detected without persisting", async () => {
    const wavPath = `${USER_ID}/${REF_ID}/silent-echo.wav`;
    const fake = makeFakeSupabase({
      job: {
        id: JOB_ID,
        reference_id: REF_ID,
        user_id: USER_ID,
        job_type: "transcribe_media",
        status: "pending",
        attempts: 0,
        max_attempts: 3,
        locked_at: null,
        locked_by: null,
      },
      ref: {
        id: REF_ID,
        user_id: USER_ID,
        source_type: "audio",
        source_url: null,
        original_url: null,
        title: null,
        description: null,
        site_name: null,
        canonical_url: null,
        preview_image_url: null,
        user_note: null,
        why: null,
        source_quote: null,
        original_source_quote: null,
        status: "pending",
        last_error: null,
      },
      assets: [
        {
          id: "asset-wav-echo",
          kind: "original",
          bucket: "steal-assets",
          storage_path: wavPath,
          mime_type: "audio/wav",
          size_bytes: 64,
          display_name: "silent-echo.wav",
        },
      ],
      storageFiles: { [wavPath]: new Uint8Array(64) },
    });
    const echoModel = makeMockModel(
      JSON.stringify({
        metadata: {
          title: "Transcribe only clearly audible spoken words",
          description: null,
          source_quote: null,
        },
        transcript: {
          text: "For audio: transcribe ONLY clearly audible spoken words into transcript.text and ISO code into language.",
          language: "en",
        },
        lenses: {
          brief: "Prompt echo.",
          steal_masterclass: [],
          receipts: [],
          angles: [],
          catch_items: [],
        },
      }),
    );

    const out = await processReferenceJob(
      { referenceId: REF_ID, userId: USER_ID, jobId: JOB_ID },
      { supabase: fake.supabase, model: echoModel, modelId: "lfm3-omni-2b" },
    );
    assert.deepEqual(out, { outcome: "failed", error: "no_speech_detected" });
    assert.equal(
      fake.calls.some((c) => c.table === "transcripts" && c.op === "upsert"),
      false,
    );
    assert.equal(
      fake.calls.some(
        (c) => c.table === "reference_lenses" && c.op === "upsert",
      ),
      false,
    );
    assert.equal(fake.refState.title, null);
    assert.equal(
      isLikelyPromptEcho("We shipped our beta release today.", [
        "For audio: transcribe ONLY clearly audible spoken words.",
      ]),
      false,
    );
    assert.equal(
      isLikelyPromptEcho("Keep the audio short and return only spoken words.", [
        "Keep the JSON response short. Return null for absent fields. For audio: transcribe ONLY clearly audible spoken words into transcript.text.",
      ]),
      false,
    );
    assert.equal(
      isLikelyPromptEcho("This is my very important saved voice note context", [
        "User note (context only, do not copy): This is my very important saved voice note context",
      ]),
      true,
    );
  });

  it("fails pending link job cleanly when FCB_BASE_URL is not configured", async () => {
    const fake = makeFakeSupabase({
      job: {
        id: JOB_ID,
        reference_id: REF_ID,
        user_id: USER_ID,
        job_type: "process_link",
        status: "pending",
        attempts: 0,
        max_attempts: 3,
        locked_at: null,
        locked_by: null,
      },
      ref: {
        id: REF_ID,
        user_id: USER_ID,
        source_type: "link",
        source_url: "https://example.com/no-fcb",
        original_url: "https://example.com/no-fcb",
        title: "",
        description: "",
        site_name: "",
        canonical_url: null,
        preview_image_url: null,
        user_note: "",
        why: "",
        source_quote: "",
        original_source_quote: null,
        status: "pending",
        last_error: null,
      },
    });
    const out = await processReferenceJob(
      { referenceId: REF_ID, userId: USER_ID },
      { supabase: fake.supabase, model: makeMockModel("{}"), fcbConfig: null },
    );
    assert.deepEqual(out, { outcome: "failed", error: "fcb_not_configured" });
    assert.equal(fake.jobState.status, "failed");
    assert.equal(fake.refState.status, "failed");
    assert.equal(fake.refState.last_error, "fcb_not_configured");
  });

  it("fails pending job when Ollama is unconfigured so retry stays unblocked", async () => {
    const prev = process.env.OLLAMA_BASE_URL;
    delete process.env.OLLAMA_BASE_URL;
    try {
      const fake = makeFakeSupabase({
        job: {
          id: JOB_ID,
          reference_id: REF_ID,
          user_id: USER_ID,
          job_type: "process_link",
          status: "pending",
          attempts: 0,
          max_attempts: 3,
          locked_at: null,
          locked_by: null,
        },
        ref: {
          id: REF_ID,
          user_id: USER_ID,
          source_type: "link",
          source_url: "https://example.com/unconfigured",
          original_url: "https://example.com/unconfigured",
          title: "",
          description: "",
          site_name: "",
          canonical_url: null,
          preview_image_url: null,
          user_note: "",
          why: "",
          source_quote: "",
          original_source_quote: null,
          status: "pending",
          last_error: null,
        },
      });
      const out = await processReferenceJob(
        { referenceId: REF_ID, userId: USER_ID },
        { supabase: fake.supabase },
      );
      assert.equal(out.outcome, "unconfigured");
      assert.equal(out.error, "ollama_not_configured");
      assert.equal(fake.jobState.status, "failed");
      assert.equal(fake.refState.status, "failed");
      assert.equal(fake.refState.last_error, "ollama_not_configured");
    } finally {
      if (prev !== undefined) process.env.OLLAMA_BASE_URL = prev;
    }
  });
});
