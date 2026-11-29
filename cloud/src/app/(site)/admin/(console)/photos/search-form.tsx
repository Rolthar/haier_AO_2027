"use client";

import { useActionState } from "react";
import { type PhotoSearchState, searchPhotosAction } from "../../actions.ts";
import { PhotoTable } from "./photo-table.tsx";

const initial: PhotoSearchState = { ok: false, message: null, rows: null };

/**
 * Find a guest's photos by their full number (exact match) or its last 3 digits. Sent as a
 * server action, so the number never goes into a URL or the browser history.
 */
export function PhotoSearchForm({ admin }: { admin: boolean }) {
  const [state, action, pending] = useActionState(searchPhotosAction, initial);
  return (
    <>
      <form action={action} className="inline-form">
        <input
          name="q"
          placeholder="Full mobile number, or last 3 digits"
          autoComplete="off"
          required
          aria-label="Search by number"
        />
        <button type="submit" className="small" disabled={pending}>
          Search
        </button>
        {state.message && <span className="error">{state.message}</span>}
      </form>
      {state.rows && (
        <>
          <h2>Search results</h2>
          <PhotoTable rows={state.rows} admin={admin} empty="No photos for that number." />
        </>
      )}
    </>
  );
}
