/**
 * Vercel Blob: a private store in Sydney (syd1). Uses BLOB_READ_WRITE_TOKEN, set by the Vercel
 * integration; the token stays on the server. Blobs are never served by URL: reads go through
 * `get()` here and out through our own image route.
 */
import { BlobNotFoundError, del, get, head, put } from "@vercel/blob";
import type { PhotoStorage, StoredObject } from "./types.ts";

export interface VercelBlobStorageOptions {
  token: string;
}

export class VercelBlobPhotoStorage implements PhotoStorage {
  readonly name = "vercel-blob" as const;
  private readonly token: string;

  constructor(options: VercelBlobStorageOptions) {
    this.token = options.token;
  }

  private async exists(path: string): Promise<boolean> {
    try {
      await head(path, { token: this.token });
      return true;
    } catch (error) {
      if (error instanceof BlobNotFoundError) return false;
      throw error;
    }
  }

  async putObject(
    path: string,
    data: Uint8Array,
    contentType: string,
  ): Promise<"created" | "exists"> {
    try {
      await put(path, Buffer.from(data), {
        access: "private",
        addRandomSuffix: false,
        allowOverwrite: false,
        contentType,
        token: this.token,
      });
      return "created";
    } catch (error) {
      // With allowOverwrite: false an existing blob makes put() fail; that counts as stored.
      if (await this.exists(path)) return "exists";
      throw error;
    }
  }

  async openObject(path: string): Promise<StoredObject | null> {
    const result = await get(path, { access: "private", token: this.token, useCache: false });
    if (result?.statusCode !== 200) return null;
    return { stream: result.stream, size: result.blob.size };
  }

  async getObject(path: string): Promise<Uint8Array | null> {
    const object = await this.openObject(path);
    if (!object) return null;
    return new Uint8Array(await new Response(object.stream).arrayBuffer());
  }

  async deleteObject(path: string): Promise<void> {
    try {
      await del(path, { token: this.token });
    } catch (error) {
      if (!(error instanceof BlobNotFoundError)) throw error;
    }
  }
}
