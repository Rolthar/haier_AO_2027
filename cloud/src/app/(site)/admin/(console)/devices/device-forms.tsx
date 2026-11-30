"use client";

import { useActionState } from "react";
import { type ActionState, createDeviceAction, rotateDeviceAction } from "../../actions.ts";

const initial: ActionState = { ok: false, message: null };

/** Shows a new token once. It is not stored anywhere but the device. */
function TokenOnce({ state }: { state: ActionState }) {
  if (!state.token) return null;
  return (
    <div className="stack">
      <strong>Token for {state.slug}. Copy it now: it will not be shown again.</strong>
      <div className="token">{state.token}</div>
    </div>
  );
}

export function CreateDeviceForm() {
  const [state, action, pending] = useActionState(createDeviceAction, initial);
  return (
    <form action={action} className="stack">
      <input
        name="slug"
        placeholder="slug, e.g. bench-4"
        required
        pattern="[a-z0-9][a-z0-9-]{0,62}"
      />
      <input name="label" placeholder="label (optional)" />
      <select name="kind" defaultValue="" required aria-label="Kind">
        <option value="" disabled>
          Kind…
        </option>
        <option value="station">station (Precision, Rally): heartbeat</option>
        <option value="photo">photo (Photo Pi): heartbeat, photos</option>
        <option value="bench">bench (tennis iPad): heartbeat, entries</option>
      </select>
      <button type="submit" disabled={pending}>
        Create device
      </button>
      {state.message && !state.token && <p className="error">{state.message}</p>}
      <TokenOnce state={state} />
    </form>
  );
}

export function RotateTokenForm({ deviceId, slug }: { deviceId: string; slug: string }) {
  const [state, action, pending] = useActionState(rotateDeviceAction, initial);
  return (
    <form
      action={action}
      onSubmit={(e) => {
        if (!window.confirm(`Make a new token for ${slug}? The current one stops working.`)) {
          e.preventDefault();
        }
      }}
    >
      <input type="hidden" name="deviceId" value={deviceId} />
      <input type="hidden" name="slug" value={slug} />
      <button type="submit" className="small secondary" disabled={pending}>
        New token
      </button>
      {state.message && !state.token && <p className="error">{state.message}</p>}
      <TokenOnce state={state} />
    </form>
  );
}
