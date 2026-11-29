import { describe, expect, it } from "vitest";
import { deviceApiSchemas } from "../src/device-api.ts";
import {
  parseMessage,
  stationMessageSchemas,
  UNITY_RECEIVES,
  UNITY_SENDS,
} from "../src/station-protocol.ts";
import { parseTennisMessage, TennisMessageSchema } from "../src/tennis-contract.ts";
import { loadFixtures } from "./helpers.ts";

describe("device API fixtures", () => {
  const fixtures = loadFixtures("device-api");

  it.each(fixtures)("%s parses", (name, data) => {
    const key = name.split("--")[0] as keyof typeof deviceApiSchemas;
    const schema = deviceApiSchemas[key];
    expect(schema, `no schema named ${key}`).toBeDefined();
    const result = schema.safeParse(data);
    expect(result.error).toBeUndefined();
  });

  it("covers every request and response schema", () => {
    const covered = new Set(fixtures.map(([name]) => name.split("--")[0]));
    expect([...covered].sort()).toEqual(Object.keys(deviceApiSchemas).sort());
  });
});

describe.each(["client", "server"] as const)("station protocol fixtures from the %s", (from) => {
  const fixtures = loadFixtures(`station-protocol/${from}`);

  it.each(fixtures)("%s parses", (type, data) => {
    const result = parseMessage(data, from);
    if (!result.ok) throw new Error(result.error);
    expect(result.message.type).toBe(type);
  });

  it("covers every message type", () => {
    expect(fixtures.map(([type]) => type).sort()).toEqual(
      Object.keys(stationMessageSchemas[from]).sort(),
    );
  });
});

describe("Unity messages", () => {
  it("has a fixture for every message Unity sends and receives", () => {
    const client = new Set(loadFixtures("station-protocol/client").map(([type]) => type));
    const server = new Set(loadFixtures("station-protocol/server").map(([type]) => type));
    for (const type of UNITY_SENDS) expect(client.has(type), type).toBe(true);
    for (const type of UNITY_RECEIVES) expect(server.has(type), type).toBe(true);
  });
});

describe("tennis contract fixtures", () => {
  const fixtures = loadFixtures("tennis-contract");

  it.each(fixtures)("%s parses", (name, data) => {
    const message = TennisMessageSchema.parse(data);
    expect(message.type).toBe(name.replace("-", ":"));
    expect(parseTennisMessage(data, message.sessionId)).not.toBeNull();
  });

  it("covers every message type", () => {
    expect(fixtures.map(([name]) => name).sort()).toEqual([
      "game-activity",
      "game-error",
      "game-over",
      "game-ready",
    ]);
  });
});
