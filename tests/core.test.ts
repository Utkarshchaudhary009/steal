import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  contrastRatio,
  darkenHex,
  hexToRgb,
  hexToSpectrumXY,
  resolveCollectionColor,
  xyToSpectrumHex,
} from "../src/lib/colors.ts";
import {
  mapCollectionRow,
  mapPreferencesRow,
  mapReferenceRow,
} from "../src/lib/db/mappers.ts";
import {
  buildAgentCopy,
  deriveTitle,
  extractAllUrls,
  extractFirstUrl,
  formatBytes,
  formatTimer,
  generateSparks,
  getAllItemUrls,
  getDomain,
  hasWhyChip,
  pluralize,
  replaceUrlToken,
  searchItemsLocal,
  stripFirstUrl,
  stripUrls,
  toggleWhyChip,
} from "../src/lib/items.ts";
import { SEED_COLLECTIONS, SEED_ITEMS } from "../src/lib/seed-data.ts";
import {
  isHexColor,
  isUuid,
  parseCollectionCreate,
  parseCollectionPatch,
  parsePreferencesPatch,
  parseReferenceCreate,
  parseReferencePatch,
  validateSafeHttpUrl,
} from "../src/lib/validation.ts";

describe("colors & spectrum picker math", () => {
  it("clamps far-right hue to 359 instead of wrapping to 0", () => {
    const left = xyToSpectrumHex(0, 0.5);
    const right = xyToSpectrumHex(1, 0.5);
    assert.notEqual(left, right);
    assert.match(right, /^#[0-9a-f]{6}$/);
    const rightXy = hexToSpectrumXY(right);
    assert.ok(rightXy.x > 0.99);
  });

  it("round-trips spectrum XY coordinates cleanly", () => {
    const hex = xyToSpectrumHex(0.55, 0.45);
    const xy = hexToSpectrumXY(hex);
    assert.ok(xy.x > 0.5 && xy.x < 0.6);
    assert.ok(xy.y > 0.38 && xy.y < 0.52);
  });

  it("derives readable contrast ink for light and dark custom hexes", () => {
    const lime = resolveCollectionColor({
      colorId: "stone",
      customHex: "#d9f46c",
    });
    assert.equal(lime.textInk, "#181614");
    assert.equal(lime.back, darkenHex("#d9f46c", 0.2));

    const indigo = resolveCollectionColor({
      colorId: "stone",
      customHex: "#5b17ee",
    });
    assert.equal(indigo.textInk, "#ffffff");
  });

  it("falls back to preset palette when customHex is missing or invalid", () => {
    const yellow = resolveCollectionColor({
      colorId: "yellow",
      customHex: "bad",
    });
    assert.equal(yellow.front, "#ffd428");
  });

  it("keeps custom magenta readable with >= 4.5:1 text and subtext contrast", () => {
    const magenta = resolveCollectionColor({
      colorId: "stone",
      customHex: "#ed38f0",
    });
    assert.equal(magenta.textInk, "#181614");
    assert.ok(contrastRatio(magenta.front, magenta.textInk) >= 4.5);

    const rgba = /^rgba\((\d+),\s*(\d+),\s*(\d+),\s*([\d.]+)\)$/.exec(
      magenta.subInk,
    );
    assert.ok(rgba, `expected rgba subInk, got ${magenta.subInk}`);
    const ink = [Number(rgba[1]), Number(rgba[2]), Number(rgba[3])];
    const alpha = Number(rgba[4]);
    const bg = hexToRgb(magenta.front);
    const toHex = (v: number) => Math.round(v).toString(16).padStart(2, "0");
    const blended = `#${toHex(ink[0] * alpha + bg[0] * (1 - alpha))}${toHex(
      ink[1] * alpha + bg[1] * (1 - alpha),
    )}${toHex(ink[2] * alpha + bg[2] * (1 - alpha))}`;
    assert.ok(
      contrastRatio(blended, magenta.front) >= 4.5,
      `subInk contrast was ${contrastRatio(blended, magenta.front).toFixed(2)}`,
    );
  });
});

describe("item helpers & search evidence", () => {
  it("extracts and strips the first URL without dropping surrounding prose", () => {
    const raw =
      "Check this hero https://www.diabrowser.com/pricing, super calm.";
    const url = extractFirstUrl(raw);
    assert.equal(url, "https://www.diabrowser.com/pricing");
    assert.equal(getDomain(url), "diabrowser.com");
    assert.equal(stripFirstUrl(raw, url), "Check this hero , super calm.");
  });

  it("extracts multiple URLs separated by spaces, commas, or newlines and deduplicates them", () => {
    const raw =
      "Check https://www.diabrowser.com, https://www.craft.do https://www.diabrowser.com/\nhttps://60fps.design/apps.";
    const urls = extractAllUrls(raw);
    assert.deepEqual(urls, [
      "https://www.diabrowser.com",
      "https://www.craft.do",
      "https://www.diabrowser.com/",
      "https://60fps.design/apps",
    ]);
    assert.equal(
      stripUrls("Check https://a.com, https://b.com", [
        "https://a.com",
        "https://b.com",
      ]),
      "Check",
    );
    assert.deepEqual(
      getAllItemUrls({
        url: "https://a.com",
        extraUrls: ["https://b.com", "https://a.com", "not-a-url"],
      }),
      ["https://a.com", "https://b.com"],
    );
  });

  it("toggles Why chips with word boundaries", () => {
    let why = toggleWhyChip("", "Layout");
    assert.equal(why, "Layout");
    assert.equal(hasWhyChip(why, "Layout"), true);
    assert.equal(hasWhyChip("relayout test", "Layout"), false);
    why = toggleWhyChip(why, "Motion");
    assert.equal(why, "Layout, Motion");
    why = toggleWhyChip(why, "Layout");
    assert.equal(why, "Motion");
  });

  it("toggles Why chips after sentence punctuation back to the original text", () => {
    const original = "Love the grid. So calm.";
    const withChip = toggleWhyChip(original, "Layout");
    assert.equal(withChip, "Love the grid. So calm. Layout");
    assert.equal(toggleWhyChip(withChip, "Layout"), original);
  });

  it("pluralizes counts for 0, 1, and 2", () => {
    assert.equal(pluralize(0, "item"), "0 items");
    assert.equal(pluralize(1, "item"), "1 item");
    assert.equal(pluralize(2, "item"), "2 items");
    assert.equal(pluralize(2, "match", "matches"), "2 matches");
  });

  it("builds complete agent copy with transcript, lenses, and attachment names", () => {
    const item = {
      ...SEED_ITEMS[0],
      voiceMemo: {
        durationSec: 12,
        transcriptStatus: "ready" as const,
        note: "Keep the dock quiet.",
      },
    };
    const copy = buildAgentCopy(item, "Hero & Nav");
    assert.match(copy, /^ref_id: ref-dia-01$/m);
    assert.match(copy, /^collection: Hero & Nav$/m);
    assert.match(copy, /^why_saved: Floating pill chrome/m);
    assert.match(copy, /^transcript: Keep the dock quiet\.$/m);
    assert.match(copy, /^lenses:\n- Receipts:/m);
    assert.match(copy, /^attachments: dia-hero\.svg, dia-sidebar\.svg$/m);
  });

  it("derives concise titles and formats bytes/timers", () => {
    assert.equal(
      deriveTitle("", "https://60fps.design/apps", "link"),
      "60fps.design",
    );
    assert.equal(
      deriveTitle("First line\nSecond line", undefined, "note"),
      "First line",
    );
    assert.equal(deriveTitle("", undefined, "image", 3), "3 saved images");
    assert.equal(formatBytes(512), "512 B");
    assert.equal(formatBytes(2048), "2 KB");
    assert.equal(formatTimer(75), "01:15");
  });

  it("mines sparks and produces evidence tags for local search", () => {
    const sparks = generateSparks(SEED_ITEMS, 6);
    assert.ok(sparks.length > 0);
    const colMap = Object.fromEntries(SEED_COLLECTIONS.map((c) => [c.id, c]));
    const hits = searchItemsLocal(SEED_ITEMS, colMap, "dia", "all");
    assert.ok(hits.length >= 1);
    assert.equal(hits[0].item.id, "ref-dia-01");
    assert.ok(hits[0].evidence.includes("Title"));
    assert.ok(hits[0].evidence.includes("Link"));
  });
});

describe("validation & SSRF URL guard", () => {
  it("accepts public http/https URLs and blocks private/unsafe URLs", () => {
    assert.equal(
      validateSafeHttpUrl("https://diabrowser.com"),
      "https://diabrowser.com/",
    );
    assert.equal(validateSafeHttpUrl("javascript:alert(1)"), null);
    assert.equal(validateSafeHttpUrl("data:text/html,hi"), null);
    assert.equal(validateSafeHttpUrl("http://127.0.0.1:8080"), null);
    assert.equal(validateSafeHttpUrl("http://localhost:3000"), null);
    assert.equal(validateSafeHttpUrl("http://169.254.169.254/latest"), null);
    assert.equal(validateSafeHttpUrl("http://192.168.1.1"), null);
    assert.equal(validateSafeHttpUrl("http://10.0.0.5"), null);
    assert.equal(validateSafeHttpUrl("https://user:pass@example.com"), null);
    assert.equal(validateSafeHttpUrl("http://[::ffff:169.254.169.254]/"), null);
    assert.equal(validateSafeHttpUrl("http://[::ffff:127.0.0.1]/"), null);
    assert.equal(validateSafeHttpUrl("http://[fd00:ec2::254]/"), null);
    assert.equal(validateSafeHttpUrl("http://[fe80::1]/"), null);
    assert.equal(validateSafeHttpUrl("http://0.0.0.0/"), null);
    assert.equal(validateSafeHttpUrl("http://0177.0.0.1/"), null);
    assert.equal(validateSafeHttpUrl("http://2130706433/"), null);
    assert.equal(validateSafeHttpUrl("http://127.1/"), null);
    assert.equal(validateSafeHttpUrl("http://[::ffff:7f00:1]/"), null);
    assert.equal(validateSafeHttpUrl("http://[::127.0.0.1]/"), null);
    assert.equal(validateSafeHttpUrl("http://[::7f00:1]/"), null);
    assert.equal(validateSafeHttpUrl("http://[0:0:0:0:0:0:0:1]/"), null);
    assert.equal(validateSafeHttpUrl("http://[0:0:0:0:0:ffff:7f00:1]/"), null);
    assert.equal(validateSafeHttpUrl("http://[0064:ff9b::127.0.0.1]/"), null);
    assert.equal(validateSafeHttpUrl("http://[64:ff9b:1::1]/"), null);
    assert.equal(validateSafeHttpUrl("http://[2002:7f00:0001::1]/"), null);
    assert.equal(validateSafeHttpUrl("http://[2002:a9fe:a9fe::]/"), null);
    assert.equal(validateSafeHttpUrl("http://[2001::1]/"), null);
    assert.equal(validateSafeHttpUrl("http://192.0.2.1/"), null);
    assert.equal(validateSafeHttpUrl("http://198.18.0.1/"), null);
    assert.equal(validateSafeHttpUrl("http://localhost./"), null);
    assert.equal(
      validateSafeHttpUrl("http://metadata.google.internal./"),
      null,
    );
    assert.equal(validateSafeHttpUrl("http://[fec0::1]/"), null);
  });

  it("validates UUIDs, hex colors, collections, references, and preferences", () => {
    assert.equal(isUuid("550e8400-e29b-41d4-a716-446655440000"), true);
    assert.equal(isUuid("ref-dia-01"), false);
    assert.equal(isHexColor("#D9F46C"), true);
    assert.equal(isHexColor("#fff"), false);

    assert.equal(parseCollectionCreate({ name: "   " }).ok, false);
    const colOk = parseCollectionCreate({
      name: "Shaders",
      colorId: "coral",
      customHex: "#46B2F1",
      icon: "Rocket",
    });
    assert.equal(colOk.ok, true);
    if (colOk.ok) assert.equal(colOk.data.customHex, "#46b2f1");

    const colPatch = parseCollectionPatch({ customHex: null, name: "GLSL" });
    assert.equal(colPatch.ok, true);
    assert.equal(parseCollectionPatch({}).ok, false);
    assert.equal(parseReferencePatch({}).ok, false);

    assert.equal(
      parseReferenceCreate({ kind: "link", url: "http://127.0.0.1" }).ok,
      false,
    );
    const refOk = parseReferenceCreate({
      kind: "link",
      url: "https://60fps.design/apps",
      title: "60fps",
      collectionId: "550e8400-e29b-41d4-a716-446655440000",
    });
    assert.equal(refOk.ok, true);

    const refPatch = parseReferencePatch({
      collectionId: "unsorted",
      why: "Motion, Layout",
    });
    assert.equal(refPatch.ok, true);
    if (refPatch.ok) assert.equal(refPatch.data.collectionId, null);

    assert.equal(parsePreferencesPatch({}).ok, false);
    assert.equal(parsePreferencesPatch({ avatarPack: "unknown" }).ok, false);
    assert.equal(
      parsePreferencesPatch({ soundEnabled: true, avatarPack: "stamps" }).ok,
      true,
    );
  });
});

describe("database row mappers", () => {
  it("preserves originalUrl, routes null collection_id to Unsorted, and separates evidence vs AI lenses", () => {
    const unsortedCol = mapCollectionRow({
      id: "550e8400-e29b-41d4-a716-446655440001",
      user_id: "550e8400-e29b-41d4-a716-446655440099",
      name: "Unsorted",
      color_id: "stone",
      custom_hex: null,
      icon: "Inbox",
      is_system: true,
      system_key: "unsorted",
      sort_order: 0,
    });
    assert.equal(unsortedCol.isSystem, true);
    assert.equal(unsortedCol.systemKey, "unsorted");

    const ref = mapReferenceRow(
      {
        id: "550e8400-e29b-41d4-a716-446655440002",
        user_id: "550e8400-e29b-41d4-a716-446655440099",
        collection_id: null,
        source_type: "link",
        source_url: "https://edited.example.com",
        original_url: "https://original.example.com",
        canonical_url: null,
        title: "Example",
        description: null,
        site_name: null,
        preview_image_url: null,
        user_note: "Saved note",
        why: "Layout",
        source_quote: "Exact quoted text",
        status: "pending",
        last_error: null,
        created_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
      },
      {
        unsortedCollectionId: unsortedCol.id,
        lenses: {
          reference_id: "550e8400-e29b-41d4-a716-446655440002",
          brief: "AI brief summary",
          steal_masterclass: [],
          receipts: [],
          angles: [],
          catch_items: [],
        },
      },
    );

    assert.equal(ref.collectionId, unsortedCol.id);
    assert.equal(ref.url, "https://edited.example.com");
    assert.equal(ref.originalUrl, "https://original.example.com");
    assert.equal(ref.status, "queued");
    assert.equal(
      ref.lenses?.find((l) => l.kind === "evidence")?.body,
      "Exact quoted text",
    );
    assert.equal(
      ref.lenses?.find((l) => l.kind === "ai")?.body,
      "AI brief summary",
    );

    assert.deepEqual(mapPreferencesRow(null), {
      soundEnabled: false,
      avatarPack: "blots",
    });
  });

  it("keeps source_quote evidence strictly separate from AI-generated lenses.receipts", () => {
    const unsortedId = "550e8400-e29b-41d4-a716-446655440001";
    const now = new Date().toISOString();
    const baseRow = {
      id: "550e8400-e29b-41d4-a716-446655440030",
      user_id: "550e8400-e29b-41d4-a716-446655440099",
      collection_id: null,
      source_type: "link" as const,
      source_url: "https://example.com/post",
      original_url: "https://example.com/post",
      canonical_url: null,
      title: "Example",
      description: null,
      site_name: null,
      preview_image_url: null,
      user_note: null,
      why: null,
      status: "completed" as const,
      last_error: null,
      created_at: now,
      updated_at: now,
    };

    const withSourceOnly = mapReferenceRow(
      { ...baseRow, source_quote: "Real verbatim quote." },
      { unsortedCollectionId: unsortedId, lenses: null },
    );
    assert.deepEqual(
      withSourceOnly.lenses?.map((l) => ({
        key: l.key,
        kind: l.kind,
        body: l.body,
      })),
      [
        {
          key: "receipts",
          kind: "evidence",
          body: "Real verbatim quote.",
        },
      ],
    );

    const withAiOnly = mapReferenceRow(
      { ...baseRow, source_quote: null },
      {
        unsortedCollectionId: unsortedId,
        lenses: {
          reference_id: baseRow.id,
          brief: "",
          steal_masterclass: [],
          receipts: ["AI extracted claim."],
          angles: [],
          catch_items: [],
        },
      },
    );
    assert.deepEqual(
      withAiOnly.lenses?.map((l) => ({
        key: l.key,
        label: l.label,
        kind: l.kind,
        body: l.body,
      })),
      [
        {
          key: "ai_receipts",
          label: "AI Receipts",
          kind: "ai",
          body: "AI extracted claim.",
        },
      ],
    );
    const aiSearchHits = searchItemsLocal([withAiOnly], {}, "AI extracted");
    assert.equal(aiSearchHits.length, 1);
    assert.deepEqual(aiSearchHits[0].evidence, ["Lens"]);

    const withBoth = mapReferenceRow(
      { ...baseRow, source_quote: "Real verbatim quote." },
      {
        unsortedCollectionId: unsortedId,
        lenses: {
          reference_id: baseRow.id,
          brief: "Brief summary.",
          steal_masterclass: [],
          receipts: ["AI extracted claim."],
          angles: [],
          catch_items: [],
        },
      },
    );
    assert.deepEqual(
      withBoth.lenses?.map((l) => ({
        key: l.key,
        kind: l.kind,
        body: l.body,
      })),
      [
        {
          key: "receipts",
          kind: "evidence",
          body: "Real verbatim quote.",
        },
        {
          key: "brief",
          kind: "ai",
          body: "Brief summary.",
        },
        {
          key: "ai_receipts",
          kind: "ai",
          body: "AI extracted claim.",
        },
      ],
    );
  });

  it("exposes video transcripts independently without fabricating a voiceMemo", () => {
    const unsortedId = "550e8400-e29b-41d4-a716-446655440001";
    const videoId = "550e8400-e29b-41d4-a716-446655440010";
    const videoAssetId = "550e8400-e29b-41d4-a716-446655440011";
    const audioId = "550e8400-e29b-41d4-a716-446655440020";
    const audioAssetId = "550e8400-e29b-41d4-a716-446655440021";
    const now = new Date().toISOString();

    const baseRow = {
      user_id: "550e8400-e29b-41d4-a716-446655440099",
      collection_id: null,
      source_url: null,
      canonical_url: null,
      title: "Demo capture",
      description: null,
      site_name: null,
      preview_image_url: null,
      user_note: null,
      status: "completed" as const,
      last_error: null,
      created_at: now,
      updated_at: now,
    };

    const transcribedVideo = mapReferenceRow(
      { ...baseRow, id: videoId, source_type: "video" },
      {
        unsortedCollectionId: unsortedId,
        assets: [
          {
            id: videoAssetId,
            reference_id: videoId,
            kind: "original",
            bucket: "steal-assets",
            storage_path: `u/${videoId}/clip.mp4`,
            mime_type: "video/mp4",
            size_bytes: 2048,
            display_name: "clip.mp4",
          },
        ],
        transcript: {
          reference_id: videoId,
          text: "Spoken words from the video clip.",
          provider: "whisper",
          model: "large-v3",
        },
      },
    );
    assert.equal(transcribedVideo.voiceMemo, undefined);
    assert.deepEqual(transcribedVideo.transcript, {
      text: "Spoken words from the video clip.",
      provider: "whisper",
      model: "large-v3",
    });
    assert.equal(transcribedVideo.attachments?.length, 1);
    assert.match(
      buildAgentCopy(transcribedVideo, "Unsorted"),
      /^transcript: Spoken words from the video clip\.$/m,
    );

    const transcribedAudio = mapReferenceRow(
      { ...baseRow, id: audioId, source_type: "audio" },
      {
        unsortedCollectionId: unsortedId,
        assets: [
          {
            id: audioAssetId,
            reference_id: audioId,
            kind: "original",
            bucket: "steal-assets",
            storage_path: `u/${audioId}/memo.m4a`,
            mime_type: "audio/mp4",
            size_bytes: 1024,
            duration_sec: 14,
          },
        ],
        signedUrls: { [audioAssetId]: "https://signed.example/memo.m4a" },
        transcript: {
          reference_id: audioId,
          text: "Spoken audio memo.",
          provider: "transcribe-cpp",
          model: "small",
        },
      },
    );
    assert.deepEqual(transcribedAudio.voiceMemo, {
      durationSec: 14,
      audioUrl: "https://signed.example/memo.m4a",
      transcriptStatus: "ready",
      note: "Spoken audio memo.",
      assetId: audioAssetId,
    });
    assert.deepEqual(transcribedAudio.transcript, {
      text: "Spoken audio memo.",
      provider: "transcribe-cpp",
      model: "small",
    });

    const untranscribedVideo = mapReferenceRow(
      { ...baseRow, id: videoId, source_type: "video" },
      {
        unsortedCollectionId: unsortedId,
        assets: [
          {
            id: videoAssetId,
            reference_id: videoId,
            kind: "original",
            bucket: "steal-assets",
            storage_path: `u/${videoId}/clip.mp4`,
            mime_type: "video/mp4",
            size_bytes: 2048,
          },
        ],
        transcript: { reference_id: videoId, text: "   " },
      },
    );
    assert.equal(untranscribedVideo.voiceMemo, undefined);
    assert.equal(untranscribedVideo.transcript, undefined);
    assert.doesNotMatch(
      buildAgentCopy(untranscribedVideo, "Unsorted"),
      /^transcript:/m,
    );

    const legacyAudioCopy = buildAgentCopy(
      {
        ...transcribedVideo,
        transcript: { text: "   " },
        voiceMemo: {
          durationSec: 5,
          transcriptStatus: "ready",
          note: "Fallback memo transcript.",
        },
      },
      "Unsorted",
    );
    assert.match(legacyAudioCopy, /^transcript: Fallback memo transcript\.$/m);
  });
});

describe("multi-URL parsing, stripping, and note restoration", () => {
  it("preserves semicolons inside URLs and handles comma/space/newline separators", () => {
    const urls = extractAllUrls(
      "https://example.com/app;jsessionid=ABC, https://www.diabrowser.com\nhttps://craft.do",
    );
    assert.deepEqual(urls, [
      "https://example.com/app;jsessionid=ABC",
      "https://www.diabrowser.com",
      "https://craft.do",
    ]);
  });

  it("removes longer URLs before prefixes and preserves newlines when urls is empty", () => {
    assert.equal(
      stripUrls("Title\n\nBody paragraph", []),
      "Title\n\nBody paragraph",
    );
    assert.equal(
      stripUrls("Check https://a.com https://a.com/path", [
        "https://a.com",
        "https://a.com/path",
      ]),
      "Check",
    );
  });

  it("does not corrupt longer URLs that share a prefix when stripping or replacing", () => {
    assert.equal(
      stripUrls("Docs: https://example.com and https://example.com/page", [
        "https://example.com",
      ]),
      "Docs: and https://example.com/page",
    );
    assert.equal(
      replaceUrlToken(
        "Docs: https://example.com and https://example.com/page",
        "https://example.com",
        "https://new.com",
      ),
      "Docs: https://new.com and https://example.com/page",
    );
  });

  it("restores secondary URLs persisted in note text via getAllItemUrls", () => {
    assert.deepEqual(
      getAllItemUrls({
        url: "https://www.diabrowser.com",
        note: "Cool links\nhttps://www.craft.do\nhttps://developer.mozilla.org",
      }),
      [
        "https://www.diabrowser.com",
        "https://www.craft.do",
        "https://developer.mozilla.org",
      ],
    );
  });
});
