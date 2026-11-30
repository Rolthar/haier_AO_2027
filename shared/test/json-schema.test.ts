import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";
import { buildJsonSchemas, JSON_SCHEMA_DIR, serialise } from "../scripts/export-json-schema.ts";

function listFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    return entry.isDirectory() ? listFiles(path) : [path];
  });
}

describe("committed JSON Schema files", () => {
  const expected = buildJsonSchemas();

  it("match the zod schemas (run `pnpm --filter @haier/shared export-json-schema`)", () => {
    for (const [path, schema] of Object.entries(expected)) {
      const committed = readFileSync(join(JSON_SCHEMA_DIR, path), "utf8");
      expect(committed, path).toBe(serialise(schema));
    }
  });

  it("allow unknown properties, so new optional fields never break receivers", () => {
    for (const [path, schema] of Object.entries(expected)) {
      expect(JSON.stringify(schema), path).not.toContain('"additionalProperties":false');
    }
  });

  it("include no stale files", () => {
    const committed = listFiles(JSON_SCHEMA_DIR).map((p) => relative(JSON_SCHEMA_DIR, p));
    expect(committed.sort()).toEqual(Object.keys(expected).sort());
  });
});
