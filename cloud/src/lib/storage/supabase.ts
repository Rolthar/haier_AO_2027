/** Supabase Storage: a private bucket in Sydney. Only the server holds the service role key. */
import type { SignedUpload } from "@haier/shared";
import { createClient } from "@supabase/supabase-js";
import { type PhotoStorage, type SignedReadOptions, UPLOAD_URL_TTL_S } from "./types.ts";

export interface SupabaseStorageOptions {
  url: string;
  serviceRoleKey: string;
  bucket: string;
  now?: () => Date;
}

function isNotFound(error: unknown): boolean {
  if (typeof error !== "object" || error === null) return false;
  const e = error as { status?: unknown; statusCode?: unknown; message?: unknown };
  return (
    e.status === 404 ||
    e.statusCode === "404" ||
    (typeof e.message === "string" && /not found/i.test(e.message))
  );
}

export class SupabasePhotoStorage implements PhotoStorage {
  readonly name = "supabase" as const;
  private readonly bucket;
  private readonly now: () => Date;

  constructor(options: SupabaseStorageOptions) {
    const client = createClient(options.url, options.serviceRoleKey, {
      auth: { persistSession: false, autoRefreshToken: false },
    });
    this.bucket = client.storage.from(options.bucket);
    this.now = options.now ?? (() => new Date());
  }

  async createSignedUploadUrl(path: string): Promise<SignedUpload> {
    // No overwrite: a repeat upload of a file that is already there fails with "exists", which
    // the Pi treats as done; "complete" re-checks the hash and deletes a bad file.
    const { data, error } = await this.bucket.createSignedUploadUrl(path, { upsert: false });
    if (error) throw new Error(`Storage: could not create upload URL: ${error.message}`);
    return {
      signedUrl: data.signedUrl,
      token: data.token,
      path: data.path,
      expiresAt: new Date(this.now().getTime() + UPLOAD_URL_TTL_S * 1000).toISOString(),
    };
  }

  async createSignedReadUrl(
    path: string,
    ttlS: number,
    options: SignedReadOptions = {},
  ): Promise<string> {
    const { data, error } = await this.bucket.createSignedUrl(
      path,
      ttlS,
      options.downloadName ? { download: options.downloadName } : undefined,
    );
    if (error) throw new Error(`Storage: could not sign read URL: ${error.message}`);
    return data.signedUrl;
  }

  async getObject(path: string): Promise<Uint8Array | null> {
    const { data, error } = await this.bucket.download(path);
    if (error) {
      if (isNotFound(error)) return null;
      throw new Error(`Storage: could not read object: ${error.message}`);
    }
    return new Uint8Array(await data.arrayBuffer());
  }

  async deleteObject(path: string): Promise<void> {
    const { error } = await this.bucket.remove([path]);
    if (error && !isNotFound(error)) {
      throw new Error(`Storage: could not delete object: ${error.message}`);
    }
  }
}
