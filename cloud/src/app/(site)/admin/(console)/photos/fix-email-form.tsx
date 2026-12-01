"use client";

import { useActionState, useState } from "react";
import { type ActionState, fixPhotoEmail } from "../../actions.ts";

const initial: ActionState = { ok: false, message: null };

/**
 * Fix email: revokes the old link and emails the photo, with a new link, to the corrected
 * address. A copy already emailed to the old address can't be recalled; its link stops working.
 */
export function FixEmailForm({ photoId, bounced }: { photoId: string; bounced: boolean }) {
  const [open, setOpen] = useState(false);
  const [state, action, pending] = useActionState(fixPhotoEmail, initial);
  if (!open) {
    return (
      <button
        type="button"
        className={bounced ? "small" : "small secondary"}
        onClick={() => setOpen(true)}
      >
        Fix email
      </button>
    );
  }
  return (
    <form action={action} className="stack">
      <input type="hidden" name="photoId" value={photoId} />
      <input
        name="email"
        type="email"
        placeholder="name@example.com"
        autoComplete="off"
        required
        aria-label="Email address"
      />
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
