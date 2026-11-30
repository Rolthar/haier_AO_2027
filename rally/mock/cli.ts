/**
 * Runs the mock Unity game against a Rally station.
 *
 *   node mock/cli.ts [--url http://127.0.0.1:8080] [--speed 1] [--pending data/pending.json]
 *                    [--seed 42]
 *
 * Keys: c = crash (the rally in progress is lost; it comes back after 3 s), q or ctrl-c = quit.
 */
import { parseArgs } from "node:util";
import { MockUnity } from "./mock-unity.ts";

const { values } = parseArgs({
  options: {
    url: { type: "string", default: "http://127.0.0.1:8080" },
    speed: { type: "string", default: "1" },
    pending: { type: "string" },
    seed: { type: "string" },
  },
});

const speed = Number(values.speed);
if (!Number.isFinite(speed) || speed <= 0) throw new Error("--speed must be a positive number");

const log = (line: string) => console.log(`${new Date().toISOString().slice(11, 23)} ${line}`);

function create(): MockUnity {
  const mock = new MockUnity({
    baseUrl: values.url,
    speed,
    pendingFile: values.pending ?? null,
    ...(values.seed === undefined ? {} : { seed: Number(values.seed) }),
    log,
  });
  mock.on("phase", (phase) => log(`[mock unity] phase: ${phase}`));
  return mock.start();
}

let mock = create();

if (process.stdin.isTTY) {
  process.stdin.setRawMode(true);
  process.stdin.resume();
  process.stdin.on("data", (data) => {
    const key = data.toString();
    if (key === "\u0003" || key === "q") {
      mock.stop();
      process.exit(0);
    } else if (key === "c") {
      log("[mock unity] crash! back in 3 s");
      mock.crash();
      setTimeout(() => {
        mock = create();
      }, 3000);
    }
  });
  log("keys: c = crash, q = quit");
}

process.on("SIGINT", () => {
  mock.stop();
  process.exit(0);
});
