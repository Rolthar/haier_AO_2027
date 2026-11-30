/** Local-filesystem storage for development and tests: the same contract as Vercel Blob. */
import { link, mkdir, open, readFile, rm, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { Readable } from "node:stream";
import { randomBase62 } from "../crypto.ts";
import type { PhotoStorage, StoredObject } from "./types.ts";

export interface LocalStorageOptions {
  rootDir: string;
}

/** Object paths are made by the server, but check them anyway so a path can't escape the root. */
export function assertSafeObjectPath(objectPath: string): void {
  if (
    objectPath.length === 0 ||
    objectPath.length > 300 ||
    !/^[A-Za-z0-9][A-Za-z0-9._/-]*$/.test(objectPath) ||
    objectPath.split("/").some((part) => part === "" || part === "." || part === "..")
  ) {
    throw new Error("Invalid storage path");
  }
}

function isMissing(error: unknown): boolean {
  return (error as NodeJS.ErrnoException).code === "ENOENT";
}

export class LocalPhotoStorage implements PhotoStorage {
  readonly name = "local" as const;
  private readonly rootDir: string;

  constructor(options: LocalStorageOptions) {
    this.rootDir = path.resolve(options.rootDir);
  }

  private filePath(objectPath: string): string {
    assertSafeObjectPath(objectPath);
    return path.join(this.rootDir, ...objectPath.split("/"));
  }

  async putObject(objectPath: string, data: Uint8Array): Promise<"created" | "exists"> {
    const target = this.filePath(objectPath);
    await mkdir(path.dirname(target), { recursive: true });
    const temp = `${target}.${randomBase62(8)}.tmp`;
    // Write a temp file, then hard-link it into place: link() fails if the name is taken, so a
    // stored file is never replaced and never seen half-written.
    await writeFile(temp, data, { flag: "wx" });
    try {
      await link(temp, target);
      return "created";
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "EEXIST") return "exists";
      throw error;
    } finally {
      await rm(temp, { force: true });
    }
  }

  async getObject(objectPath: string): Promise<Uint8Array | null> {
    try {
      return new Uint8Array(await readFile(this.filePath(objectPath)));
    } catch (error) {
      if (isMissing(error)) return null;
      throw error;
    }
  }

  async openObject(objectPath: string): Promise<StoredObject | null> {
    const file = this.filePath(objectPath);
    try {
      const { size } = await stat(file);
      const handle = await open(file, "r");
      const stream = Readable.toWeb(handle.createReadStream()) as ReadableStream<Uint8Array>;
      return { stream, size };
    } catch (error) {
      if (isMissing(error)) return null;
      throw error;
    }
  }

  async deleteObject(objectPath: string): Promise<void> {
    await rm(this.filePath(objectPath), { force: true });
  }
}
