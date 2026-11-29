import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

export const FIXTURES_DIR = fileURLToPath(new URL("../fixtures", import.meta.url));

/** Every `.json` file under `fixtures/<subdir>`, as `[file name without .json, parsed JSON]`. */
export function loadFixtures(subdir: string): [string, unknown][] {
  const dir = join(FIXTURES_DIR, subdir);
  return readdirSync(dir)
    .filter((file) => file.endsWith(".json"))
    .sort()
    .map((file) => [
      file.slice(0, -".json".length),
      JSON.parse(readFileSync(join(dir, file), "utf8")),
    ]);
}
