/**
 * Writes JSON Schema (draft 2020-12) for the device API, the station protocol, the game API and
 * the tennis contract into shared/json-schema/. The files are committed, because the photo service (Python)
 * and Unity (C#) validate against them. Run with `pnpm --filter @haier/shared export-json-schema`.
 * A test fails if the committed files are out of date.
 *
 * Schemas are exported in zod's "input" mode, which leaves out `additionalProperties: false`, so a
 * receiver validating against them never breaks on a new optional field. Rules that compare two
 * fields (Precision `pauseMinMs <= pauseMaxMs`) cannot be expressed and are checked by zod only.
 * Patterns use ECMA-262 `u` syntax (`\p{L}`); Python validators need the `regex` module.
 */
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import { deviceApiSchemas } from "../src/device-api.ts";
import { gameApiSchemas } from "../src/game-api.ts";
import {
  ClientMessageSchema,
  ServerMessageSchema,
  stationMessageSchemas,
} from "../src/station-protocol.ts";
import { TennisMessageSchema } from "../src/tennis-contract.ts";

export const JSON_SCHEMA_DIR = fileURLToPath(new URL("../json-schema", import.meta.url));

function toSchema(schema: z.ZodType, title: string): object {
  return { title, ...z.toJSONSchema(schema, { io: "input" }) };
}

/** Every schema file, keyed by its path under json-schema/. */
export function buildJsonSchemas(): Record<string, object> {
  const files: Record<string, object> = {};
  for (const [name, schema] of Object.entries(deviceApiSchemas)) {
    files[`device-api/${name}.json`] = toSchema(schema, name);
  }
  files["station-protocol/client-message.json"] = toSchema(ClientMessageSchema, "client-message");
  files["station-protocol/server-message.json"] = toSchema(ServerMessageSchema, "server-message");
  for (const [direction, byType] of Object.entries(stationMessageSchemas)) {
    for (const [type, schema] of Object.entries(byType)) {
      files[`station-protocol/${direction}/${type}.json`] = toSchema(schema, type);
    }
  }
  for (const [name, schema] of Object.entries(gameApiSchemas)) {
    files[`game-api/${name}.json`] = toSchema(schema, name);
  }
  files["tennis-contract/tennis-message.json"] = toSchema(TennisMessageSchema, "tennis-message");
  return files;
}

export function serialise(schema: object): string {
  return `${JSON.stringify(schema, null, 2)}\n`;
}

function main(): void {
  rmSync(JSON_SCHEMA_DIR, { recursive: true, force: true });
  const files = buildJsonSchemas();
  for (const [path, schema] of Object.entries(files)) {
    const target = join(JSON_SCHEMA_DIR, path);
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, serialise(schema));
  }
  console.log(`Wrote ${Object.keys(files).length} JSON Schema files to ${JSON_SCHEMA_DIR}`);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) main();
