/**
 * Private object storage for the framed photos. Nothing is ever served straight from storage:
 * the Pi uploads through `PUT /api/v1/device/photos/{id}/upload` and guests read through
 * `GET /p/{token}/image`, both of which check access first.
 */

/** Upload URLs given to the Pi are valid for 2 hours. */
export const UPLOAD_URL_TTL_S = 2 * 60 * 60;

export interface StoredObject {
  stream: ReadableStream<Uint8Array>;
  size: number;
}

export interface PhotoStorage {
  readonly name: "local" | "vercel-blob";
  /** Stores a file. Never overwrites: a path that already has a file answers `exists`. */
  putObject(path: string, data: Uint8Array, contentType: string): Promise<"created" | "exists">;
  /** The whole file, or null when there is none (complete checks its size and hash). */
  getObject(path: string): Promise<Uint8Array | null>;
  /** The file as a stream, for the image route, or null when there is none. */
  openObject(path: string): Promise<StoredObject | null>;
  /** Deletes the file. Deleting a missing file is not an error. */
  deleteObject(path: string): Promise<void>;
}
