import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import type { SupabaseClient } from "@supabase/supabase-js";
import { listReferences } from "../src/lib/db/repository.ts";
import {
  parseReferenceFilterQuery,
  parseReferenceListQuery,
  VALID_ITEM_KINDS,
} from "../src/lib/validation.ts";

const USER_ID = "user_s6_test";
const UNSORTED_ID = "00000000-0000-0000-0000-000000000001";
const COLLECTION_ID = "11111111-2222-3333-4444-555555555555";

type QueryRecord = {
  table: string;
  eqs: Array<[string, unknown]>;
  ors: string[];
  limitVal: number | null;
  rangeVal: [number, number] | null;
};

function makeRecordingSupabase() {
  const queries: QueryRecord[] = [];
  const supabase = {
    from(table: string) {
      const rec: QueryRecord = {
        table,
        eqs: [],
        ors: [],
        limitVal: null,
        rangeVal: null,
      };
      const builder = {
        select() {
          return builder;
        },
        eq(col: string, val: unknown) {
          rec.eqs.push([col, val]);
          return builder;
        },
        or(expr: string) {
          rec.ors.push(expr);
          return builder;
        },
        order() {
          return builder;
        },
        limit(n: number) {
          rec.limitVal = n;
          return builder;
        },
        range(from: number, to: number) {
          rec.rangeVal = [from, to];
          return builder;
        },
        // biome-ignore lint/suspicious/noThenProperty: fake PostgREST thenable builder for unit tests
        then(
          onFulfilled?: (v: { data: unknown[]; error: null }) => unknown,
          onRejected?: (err: unknown) => unknown,
        ) {
          queries.push(rec);
          return Promise.resolve({ data: [], error: null }).then(
            onFulfilled,
            onRejected,
          );
        },
      };
      return builder;
    },
  } as unknown as SupabaseClient;
  return { supabase, queries };
}

describe("parseReferenceFilterQuery", () => {
  it("uses defaults when kind and collectionId are omitted", () => {
    assert.deepEqual(parseReferenceFilterQuery(new URLSearchParams()), {
      ok: true,
      data: { kind: "all", collectionId: null },
    });
  });

  it("accepts all valid item kinds case-insensitively, plus ALL and empty string", () => {
    for (const kind of VALID_ITEM_KINDS) {
      assert.deepEqual(
        parseReferenceFilterQuery(new URLSearchParams({ kind })),
        {
          ok: true,
          data: { kind, collectionId: null },
        },
      );
      assert.deepEqual(
        parseReferenceFilterQuery(
          new URLSearchParams({ kind: kind.toUpperCase() }),
        ),
        {
          ok: true,
          data: { kind, collectionId: null },
        },
      );
    }

    assert.deepEqual(
      parseReferenceFilterQuery(new URLSearchParams({ kind: "ALL" })),
      {
        ok: true,
        data: { kind: "all", collectionId: null },
      },
    );
    assert.deepEqual(
      parseReferenceFilterQuery(new URLSearchParams({ kind: "" })),
      {
        ok: true,
        data: { kind: "all", collectionId: null },
      },
    );
  });

  it("rejects invalid kind values", () => {
    for (const badKind of ["bad", "podcast", "article", "   "]) {
      assert.deepEqual(
        parseReferenceFilterQuery(new URLSearchParams({ kind: badKind })),
        { ok: false, error: "Invalid kind filter" },
      );
    }
  });

  it("accepts uppercase UUIDs lowercased, empty string as null, and rejects invalid collectionId", () => {
    assert.deepEqual(
      parseReferenceFilterQuery(
        new URLSearchParams({ collectionId: COLLECTION_ID.toUpperCase() }),
      ),
      {
        ok: true,
        data: { kind: "all", collectionId: COLLECTION_ID },
      },
    );
    assert.deepEqual(
      parseReferenceFilterQuery(new URLSearchParams({ collectionId: "" })),
      {
        ok: true,
        data: { kind: "all", collectionId: null },
      },
    );

    for (const badCol of ["not-a-uuid", "unsorted", "1234", "   "]) {
      assert.deepEqual(
        parseReferenceFilterQuery(
          new URLSearchParams({ collectionId: badCol }),
        ),
        { ok: false, error: "Invalid collectionId" },
      );
    }
  });
});

describe("parseReferenceListQuery", () => {
  it("uses defaults when query parameters are omitted", () => {
    const parsed = parseReferenceListQuery(new URLSearchParams());
    assert.deepEqual(parsed, {
      ok: true,
      data: { kind: "all", collectionId: null, limit: 100, offset: 0 },
    });
  });

  it("accepts all valid item kinds, case-insensitively, plus all and empty", () => {
    for (const kind of VALID_ITEM_KINDS) {
      const lower = parseReferenceListQuery(new URLSearchParams({ kind }));
      assert.deepEqual(lower, {
        ok: true,
        data: { kind, collectionId: null, limit: 100, offset: 0 },
      });
      const upper = parseReferenceListQuery(
        new URLSearchParams({ kind: kind.toUpperCase() }),
      );
      assert.deepEqual(upper, {
        ok: true,
        data: { kind, collectionId: null, limit: 100, offset: 0 },
      });
    }

    assert.deepEqual(
      parseReferenceListQuery(new URLSearchParams({ kind: "ALL" })),
      {
        ok: true,
        data: { kind: "all", collectionId: null, limit: 100, offset: 0 },
      },
    );
    assert.deepEqual(
      parseReferenceListQuery(new URLSearchParams({ kind: "" })),
      {
        ok: true,
        data: { kind: "all", collectionId: null, limit: 100, offset: 0 },
      },
    );
  });

  it("rejects invalid kind values", () => {
    for (const badKind of ["podcast", "article", "   "]) {
      const parsed = parseReferenceListQuery(
        new URLSearchParams({ kind: badKind }),
      );
      assert.deepEqual(parsed, { ok: false, error: "Invalid kind filter" });
    }
  });

  it("accepts valid UUID collectionId (lowercased), empty as null, and rejects invalid values", () => {
    assert.deepEqual(
      parseReferenceListQuery(
        new URLSearchParams({ collectionId: COLLECTION_ID.toUpperCase() }),
      ),
      {
        ok: true,
        data: {
          kind: "all",
          collectionId: COLLECTION_ID,
          limit: 100,
          offset: 0,
        },
      },
    );
    assert.deepEqual(
      parseReferenceListQuery(new URLSearchParams({ collectionId: "" })),
      {
        ok: true,
        data: { kind: "all", collectionId: null, limit: 100, offset: 0 },
      },
    );

    for (const badCol of ["not-a-uuid", "unsorted", "1234"]) {
      const parsed = parseReferenceListQuery(
        new URLSearchParams({ collectionId: badCol }),
      );
      assert.deepEqual(parsed, { ok: false, error: "Invalid collectionId" });
    }
  });

  it("validates offset boundaries and rejects negative, non-integer, and oversized values", () => {
    assert.deepEqual(
      parseReferenceListQuery(new URLSearchParams({ offset: "" })),
      {
        ok: true,
        data: { kind: "all", collectionId: null, limit: 100, offset: 0 },
      },
    );
    assert.deepEqual(
      parseReferenceListQuery(new URLSearchParams({ offset: "0" })),
      {
        ok: true,
        data: { kind: "all", collectionId: null, limit: 100, offset: 0 },
      },
    );
    assert.deepEqual(
      parseReferenceListQuery(new URLSearchParams({ offset: "200" })),
      {
        ok: true,
        data: { kind: "all", collectionId: null, limit: 100, offset: 200 },
      },
    );
    assert.deepEqual(
      parseReferenceListQuery(new URLSearchParams({ offset: "10000" })),
      {
        ok: true,
        data: { kind: "all", collectionId: null, limit: 100, offset: 10000 },
      },
    );

    for (const badOffset of [
      "-1",
      "abc",
      "10.5",
      "10abc",
      "10001",
      "99999999999999999999999",
    ]) {
      const parsed = parseReferenceListQuery(
        new URLSearchParams({ offset: badOffset }),
      );
      assert.deepEqual(parsed, { ok: false, error: "Invalid offset" });
    }
  });

  it("clamps limit to [1, 200] and falls back to 100 for non-numeric values", () => {
    assert.deepEqual(
      parseReferenceListQuery(new URLSearchParams({ limit: "0" })),
      {
        ok: true,
        data: { kind: "all", collectionId: null, limit: 1, offset: 0 },
      },
    );
    assert.deepEqual(
      parseReferenceListQuery(new URLSearchParams({ limit: "-5" })),
      {
        ok: true,
        data: { kind: "all", collectionId: null, limit: 1, offset: 0 },
      },
    );
    assert.deepEqual(
      parseReferenceListQuery(new URLSearchParams({ limit: "25" })),
      {
        ok: true,
        data: { kind: "all", collectionId: null, limit: 25, offset: 0 },
      },
    );
    assert.deepEqual(
      parseReferenceListQuery(new URLSearchParams({ limit: "500" })),
      {
        ok: true,
        data: { kind: "all", collectionId: null, limit: 200, offset: 0 },
      },
    );
    assert.deepEqual(
      parseReferenceListQuery(new URLSearchParams({ limit: "abc" })),
      {
        ok: true,
        data: { kind: "all", collectionId: null, limit: 100, offset: 0 },
      },
    );
    assert.deepEqual(
      parseReferenceListQuery(new URLSearchParams({ limit: "" })),
      {
        ok: true,
        data: { kind: "all", collectionId: null, limit: 100, offset: 0 },
      },
    );
  });
});

describe("listReferences server-side filtering and offset", () => {
  it("applies kind, collectionId, and offset range to the references query", async () => {
    const fake = makeRecordingSupabase();
    await listReferences(fake.supabase, USER_ID, UNSORTED_ID, 50, {
      kind: "video",
      collectionId: COLLECTION_ID.toUpperCase(),
      offset: 200,
    });

    assert.equal(fake.queries.length, 1);
    const q = fake.queries[0];
    assert.equal(q.table, "references");
    assert.deepEqual(q.eqs, [
      ["user_id", USER_ID],
      ["source_type", "video"],
      ["collection_id", COLLECTION_ID],
    ]);
    assert.deepEqual(q.rangeVal, [200, 249]);
    assert.equal(q.limitVal, null);
  });

  it("matches null collection_id when filtering by unsorted collection UUID", async () => {
    const fake = makeRecordingSupabase();
    await listReferences(fake.supabase, USER_ID, UNSORTED_ID, 25, {
      kind: "all",
      collectionId: UNSORTED_ID,
      offset: 0,
    });

    assert.equal(fake.queries.length, 1);
    const q = fake.queries[0];
    assert.deepEqual(q.eqs, [["user_id", USER_ID]]);
    assert.deepEqual(q.ors, [
      `collection_id.eq.${UNSORTED_ID},collection_id.is.null`,
    ]);
    assert.equal(q.limitVal, 25);
    assert.equal(q.rangeVal, null);
  });

  it("throws INVALID_COLLECTION for non-UUID collectionId", async () => {
    const fake = makeRecordingSupabase();
    await assert.rejects(
      () =>
        listReferences(fake.supabase, USER_ID, UNSORTED_ID, 25, {
          collectionId: "not-a-uuid",
        }),
      /INVALID_COLLECTION/,
    );
    assert.equal(fake.queries.length, 0);
  });
});

describe("GET /api/references route wiring", () => {
  it("validates query params, forwards limit/filters/offset, and returns 400 on invalid input", () => {
    const src = readFileSync("src/app/api/references/route.ts", "utf8");
    const getBody = src.split("export async function POST")[0] ?? "";
    assert.match(getBody, /parseReferenceListQuery\(searchParams\)/);
    assert.match(
      getBody,
      /if \(!parsed\.ok\) \{\s*return NextResponse\.json\(\{ error: parsed\.error \}, \{ status: 400 \}\);/,
    );
    assert.match(getBody, /parsed\.data\.limit/);
    assert.match(getBody, /kind:\s*parsed\.data\.kind/);
    assert.match(getBody, /collectionId:\s*parsed\.data\.collectionId/);
    assert.match(getBody, /offset:\s*parsed\.data\.offset/);
    assert.match(
      getBody,
      /if \(message === "INVALID_COLLECTION"\) \{\s*return NextResponse\.json\(\s*\{ error: "Collection not found" \},\s*\{ status: 400 \},/,
    );
    assert.match(getBody, /NextResponse\.json\(\{ items \}\)/);
  });
});

describe("GET /api/search route wiring", () => {
  it("reuses parseReferenceFilterQuery, returns 400 on invalid filters, and forwards parsed filters", () => {
    const src = readFileSync("src/app/api/search/route.ts", "utf8");
    assert.match(src, /parseReferenceFilterQuery\(searchParams\)/);
    assert.doesNotMatch(src, /\bVALID_ITEM_KINDS\b/);
    assert.doesNotMatch(src, /\bisUuid\b/);
    assert.match(
      src,
      /if \(!filters\.ok\) \{\s*return NextResponse\.json\(\{ error: filters\.error \}, \{ status: 400 \}\);/,
    );
    assert.match(src, /const \{ kind, collectionId \} = filters\.data;/);
    assert.match(
      src,
      /searchReferences\(\s*auth\.supabase,\s*auth\.userId,\s*unsorted\.id,\s*\{ query, kind, collectionId, limit: 50 \},/,
    );
  });
});
