/**
 * Builds the Rally station package for the Windows mini PC:
 *
 *   rally/dist/rally-station/
 *     server.mjs                  the station server, bundled by esbuild into one file
 *     ui/                         the ambassador UI (the station-ui Vite build)
 *     node_modules/better-sqlite3 the one native module, with its prebuilt Windows binary
 *     rally-station.xml           the WinSW service config
 *     node.exe                    only with --node-exe (the portable Windows Node.js 22+)
 *     VERSION
 *
 * Run `pnpm --filter @haier/rally package` (it builds station-ui first). Then add WinSW as
 * `rally-station.exe` (see rally/README.md) and copy the folder to the mini PC.
 *
 *   node scripts/package.ts [--node-exe C:/path/node.exe] [--version 0.1.0]
 */
import { execFileSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { build } from "esbuild";

const RALLY_DIR = join(dirname(fileURLToPath(import.meta.url)), "..");
const OUT = join(RALLY_DIR, "dist", "rally-station");
/** Prebuilt better-sqlite3 binaries to ship: Windows for the mini PC, Linux for a local check. */
const SQLITE_TARGETS = ["win32-x64", "linux-x64"];

const { values } = parseArgs({
  options: {
    "node-exe": { type: "string" },
    version: { type: "string" },
  },
});

function packageDir(name: string): string {
  return dirname(fileURLToPath(import.meta.resolve(`${name}/package.json`)));
}

function gitVersion(): string {
  try {
    return execFileSync("git", ["describe", "--always", "--dirty"], { cwd: RALLY_DIR })
      .toString()
      .trim();
  } catch {
    return "unknown";
  }
}

const version = values.version ?? `0.1.0+${gitVersion()}`;
rmSync(OUT, { recursive: true, force: true });
mkdirSync(OUT, { recursive: true });

// 1. The server, in one ESM file. better-sqlite3 loads a native binary, so it stays outside.
await build({
  entryPoints: [join(RALLY_DIR, "src", "main.ts")],
  outfile: join(OUT, "server.mjs"),
  bundle: true,
  platform: "node",
  target: "node22",
  format: "esm",
  external: ["better-sqlite3"],
  // CommonJS dependencies call require(); give the ESM bundle one.
  banner: {
    js: 'import { createRequire as __createRequire } from "node:module"; const require = __createRequire(import.meta.url);',
  },
  legalComments: "none",
  logLevel: "warning",
});

// 2. better-sqlite3 (a dependency of the station server): its JavaScript and the prebuilt
//    binaries we need, nothing else.
const stationServerDir = join(
  dirname(fileURLToPath(import.meta.resolve("@haier/station-server"))),
  "..",
);
const sqliteSrc = dirname(
  createRequire(join(stationServerDir, "package.json")).resolve("better-sqlite3/package.json"),
);
const sqliteOut = join(OUT, "node_modules", "better-sqlite3");
mkdirSync(join(sqliteOut, "prebuilds"), { recursive: true });
cpSync(join(sqliteSrc, "package.json"), join(sqliteOut, "package.json"));
cpSync(join(sqliteSrc, "LICENSE"), join(sqliteOut, "LICENSE"));
cpSync(join(sqliteSrc, "lib"), join(sqliteOut, "lib"), { recursive: true });
for (const target of SQLITE_TARGETS) {
  const binary = join(sqliteSrc, "prebuilds", `${target}.node`);
  if (!existsSync(binary)) throw new Error(`better-sqlite3 has no prebuilt binary for ${target}`);
  cpSync(binary, join(sqliteOut, "prebuilds", `${target}.node`));
}

// 3. The ambassador UI.
const uiDist = join(packageDir("@haier/station-ui"), "dist");
if (!existsSync(join(uiDist, "index.html"))) {
  throw new Error("station-ui is not built: run `pnpm --filter @haier/station-ui build` first");
}
cpSync(uiDist, join(OUT, "ui"), { recursive: true });

// 4. The service config, the version and, if given, node.exe.
cpSync(join(RALLY_DIR, "service", "rally-station.xml"), join(OUT, "rally-station.xml"));
writeFileSync(join(OUT, "VERSION"), `${version}\n`);
if (values["node-exe"]) cpSync(values["node-exe"], join(OUT, "node.exe"));

const size = (readFileSync(join(OUT, "server.mjs")).length / 1024).toFixed(0);
console.log(`Packaged ${version} in ${OUT} (server.mjs ${size} KB)`);
if (!values["node-exe"]) console.log("No --node-exe given: add node.exe before copying it over.");
console.log("Add WinSW as rally-station.exe next to rally-station.xml (see rally/README.md).");
