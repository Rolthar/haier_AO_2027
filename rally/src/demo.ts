/**
 * The Rally station plus the mock Unity game in one process, for a demo with no Unity
 * (`pnpm --filter @haier/rally demo`). Not part of the package.
 */
import { MockUnity } from "../mock/mock-unity.ts";
import { serveRally } from "./serve.ts";

let mock: MockUnity | null = null;
const { station, port } = await serveRally(import.meta.url, () => mock?.stop());
mock = new MockUnity({
  baseUrl: `http://127.0.0.1:${port}`,
  log: (line) => station.log.info(line),
}).start();
