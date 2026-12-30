import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";

describe("SQL migrations and live Postgres verification", () => {
  it("wires the postgres-migrations job into CI", () => {
    const ci = readFileSync(".github/workflows/ci.yml", "utf8");
    assert.match(ci, /postgres-migrations:/);
    assert.match(ci, /run_migration_tests\.sh/);
  });

  it("runs live Postgres migration assertions when DATABASE_URL is configured", (t) => {
    const databaseUrl = process.env.DATABASE_URL;
    if (!databaseUrl) {
      t.skip(
        "DATABASE_URL not set; executed in CI postgres-migrations job via tests/sql/run_migration_tests.sh",
      );
      return;
    }

    const result = spawnSync("bash", ["tests/sql/run_migration_tests.sh"], {
      env: { ...process.env, DATABASE_URL: databaseUrl },
      encoding: "utf8",
    });
    assert.equal(
      result.status,
      0,
      `run_migration_tests.sh failed:\n${result.stdout}\n${result.stderr}`,
    );
    assert.match(result.stdout, /ALL POSTGRES MIGRATION ASSERTIONS PASSED/);
  });
});
