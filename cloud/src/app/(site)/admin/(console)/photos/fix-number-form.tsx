"use client";

import { useActionState, useState } from "react";
import { type ActionState, fixPhotoNumber } from "../../actions.ts";

const initial: ActionState = { ok: false, message: null };

/** Edit number: revokes the old link and sends a new one to the corrected number. */
export function FixNumberForm({ photoId }: { photoId: string }) {
  const [open, setOpen] = useState(false);
  const [state, action, pending] = useActionState(fixPhotoNumber, initial);
  if (!open) {
    return (
      <button type="button" className="small secondary" onClick={() => setOpen(true)}>
        Edit number
      </button>
    );
  }
  return (
    <form action={action} className="stack">
      <input type="hidden" name="photoId" value={photoId} />
      <input name="phone" placeholder="0412 345 678 or +64…" required aria-label="Mobile number" />
      <label>
        <input type="checkbox" name="adult" /> The guest confirmed they are 18 or over
      </label>
      <div className="inline-form">
        <button type="submit" className="small" disabled={pending}>
          Save and send
        </button>
        <button type="button" className="small quiet" onClick={() => setOpen(false)}>
          Cancel
        </button>
      </div>
      {state.message && <span className={state.ok ? "muted" : "error"}>{state.message}</span>}
    </form>
  );
}
