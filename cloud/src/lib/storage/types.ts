import type { SignedUpload } from "@haier/shared";

/** Signed upload URLs are valid for 2 hours (the Supabase Storage default). */
export const UPLOAD_URL_TTL_S = 2 * 60 * 60;
/** Signed read URLs on the download page are valid for 5 minutes. */
export const READ_URL_TTL_S = 5 * 60;

export interface SignedReadOptions {
  /** When set, the URL downloads the file under this name instead of showing it. */
  downloadName?: string;
}

/** Private object storage for the framed photos. */
export interface PhotoStorage {
  readonly name: "local" | "supabase";
  /**
   * A URL the Photo Pi uploads the file to with a single PUT. It never overwrites: uploading to
   * a path that already has a file fails with 409 ("exists"), which the Pi treats as done.
   */
  createSignedUploadUrl(path: string): Promise<SignedUpload>;
  /** A short-lived URL that reads the file. */
  createSignedReadUrl(path: string, ttlS: number, options?: SignedReadOptions): Promise<string>;
  /** The stored file, or null when there is none. */
  getObject(path: string): Promise<Uint8Array | null>;
  /** Deletes the file. Deleting a missing file is not an error. */
  deleteObject(path: string): Promise<void>;
}
