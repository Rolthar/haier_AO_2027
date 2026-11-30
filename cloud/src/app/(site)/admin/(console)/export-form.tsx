"use client";

import { useActionState, useEffect } from "react";
import { createExportAction, type ExportState } from "../actions.ts";

const initial: ExportState = { ok: false, message: null, downloadUrl: null };

export interface ExportOption {
  value: string;
  label: string;
}

/**
 * The CSV export form. The server action makes a one-time link; this component then sends the
 * browser to it, so the browser's own request is the one that uses the link up and gets the file.
 */
export function ExportForm({ options }: { options: ExportOption[] }) {
  const [state, action, pending] = useActionState(createExportAction, initial);
  useEffect(() => {
    if (state.downloadUrl) window.location.assign(state.downloadUrl);
  }, [state]);
  return (
    <form action={action} className="inline-form">
      <select name="dataset" defaultValue={options[0]?.value} aria-label="Dataset">
        {options.map((o) => (
          <option key={o.value} value={o.value}>
            {o.label}
          </option>
        ))}
      </select>
      <button type="submit" disabled={pending}>
        {pending ? "Preparing…" : "Download CSV"}
      </button>
      {state.message && <span className="error">{state.message}</span>}
    </form>
  );
}
