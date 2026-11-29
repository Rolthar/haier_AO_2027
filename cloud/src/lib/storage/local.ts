/**
 * Local-filesystem storage for development and tests. Signed URLs point at the dev storage
 * route (`/api/dev/storage/...`) and carry an HMAC of the path, the operation and the expiry.
 */
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import type { SignedUpload } from "@haier/shared";
import { hmacHex, randomBase62, safeEqual } from "../crypto.ts";
import { type PhotoStorage, type SignedReadOptions, UPLOAD_URL_TTL_S } from "./types.ts";

export type LocalOperation = "upload" | "read";

export const DEV_STORAGE_ROUTE = "/api/dev/storage";

export interface LocalStorageOptions {
  rootDir: string;
  secret: string;
  /** Origin the signed URLs point at, e.g. `http://localhost:3000`. */
  baseUrl: string;
  now?: () => Date;
}

/** Object paths are made by the server, but check them anyway so a URL can't escape the root. */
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

export class LocalPhotoStorage implements PhotoStorage {
  readonly name = "local" as const;
  private readonly rootDir: string;
  private readonly secret: string;
  private readonly baseUrl: string;
  private readonly now: () => Date;

  constructor(options: LocalStorageOptions) {
    this.rootDir = path.resolve(options.rootDir);
    this.secret = options.secret;
    this.baseUrl = options.baseUrl.replace(/\/+$/, "");
    this.now = options.now ?? (() => new Date());
  }

  private filePath(objectPath: string): string {
    assertSafeObjectPath(objectPath);
    return path.join(this.rootDir, ...objectPath.split("/"));
  }

  sign(operation: LocalOperation, objectPath: string, exp: number): string {
    return hmacHex(this.secret, `${operation}\n${objectPath}\n${exp}`);
  }

  /** Checks a signed URL's parameters. */
  verify(operation: LocalOperation, objectPath: string, exp: string | null, sig: string | null) {
    if (!exp || !sig || !/^\d+$/.test(exp)) return false;
    if (Number(exp) * 1000 < this.now().getTime()) return false;
    try {
      assertSafeObjectPath(objectPath);
    } catch {
      return false;
    }
    return safeEqual(this.sign(operation, objectPath, Number(exp)), sig);
  }

  private signedUrl(operation: LocalOperation, objectPath: string, ttlS: number) {
    const exp = Math.floor(this.now().getTime() / 1000) + ttlS;
    const sig = this.sign(operation, objectPath, exp);
    const url = `${this.baseUrl}${DEV_STORAGE_ROUTE}/${operation}/${objectPath}?exp=${exp}&sig=${sig}`;
    return { url, sig, exp };
  }

  async createSignedUploadUrl(objectPath: string): Promise<SignedUpload> {
    assertSafeObjectPath(objectPath);
    const { url, sig, exp } = this.signedUrl("upload", objectPath, UPLOAD_URL_TTL_S);
    return {
      signedUrl: url,
      token: sig,
      path: objectPath,
      expiresAt: new Date(exp * 1000).toISOString(),
    };
  }

  async createSignedReadUrl(
    objectPath: string,
    ttlS: number,
    options: SignedReadOptions = {},
  ): Promise<string> {
    const { url } = this.signedUrl("read", objectPath, ttlS);
    return options.downloadName
      ? `${url}&download=${encodeURIComponent(options.downloadName)}`
      : url;
  }

  async putObject(objectPath: string, data: Uint8Array): Promise<void> {
    const target = this.filePath(objectPath);
    await mkdir(path.dirname(target), { recursive: true });
    const temp = `${target}.${randomBase62(8)}.tmp`;
    await writeFile(temp, data);
    await rename(temp, target);
  }

  async getObject(objectPath: string): Promise<Uint8Array | null> {
    try {
      return new Uint8Array(await readFile(this.filePath(objectPath)));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
      throw error;
    }
  }

  async deleteObject(objectPath: string): Promise<void> {
    await rm(this.filePath(objectPath), { force: true });
  }
}
