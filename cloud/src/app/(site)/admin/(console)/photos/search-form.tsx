"use client";

import { useActionState } from "react";
import { type PhotoSearchState, searchPhotosAction } from "../../actions.ts";
import { PhotoTable } from "./photo-table.tsx";

const initial: PhotoSearchState = { ok: false, message: null, rows: null };

/**
 * Find a guest's photos by their full email address (exact match). Sent as a server action, so
 * the address never goes into a URL or the browser history.
 */
export function PhotoSearchForm({ admin }: { admin: boolean }) {
  const [state, action, pending] = useActionState(searchPhotosAction, initial);
  return (
    <>
      <form action={action} className="inline-form">
        <input
          name="q"
          type="email"
          placeholder="Guest's full email address"
          autoComplete="off"
          required
          aria-label="Search by email address"
        />
        <button type="submit" className="small" disabled={pending}>
          Search
        </button>
        {state.message && <span className="error">{state.message}</span>}
      </form>
      {state.rows && (
        <>
          <h2>Search results</h2>
          <PhotoTable rows={state.rows} admin={admin} empty="No photos for that address." />
        </>
      )}
    </>
  );
}
