import { type StationSettings, StationSettingsSchema } from "@haier/shared/station-protocol";
import { type FormEvent, useEffect, useState } from "react";
import { ConnectionBanner } from "./AmbassadorPage.tsx";
import { settingLabel } from "./format.ts";
import type { UseStation } from "./use-station.ts";

type Draft = Record<string, string>;

/** Settings edited as dates (`YYYY-MM-DD`); empty means none. */
const DATE_KEYS = ["eventStartDate"];

/** Settings picked from a list. Precision only; absent means the first choice. */
const CHOICES: Record<string, number[]> = { displayRotationDeg: [0, 90, 180, 270] };

function toDraft(settings: StationSettings): Draft {
  const draft: Draft = {};
  for (const [key, value] of Object.entries(settings)) {
    if (typeof value === "number") draft[key] = String(value);
  }
  for (const key of DATE_KEYS) {
    const value = (settings as Record<string, unknown>)[key];
    draft[key] = typeof value === "string" ? value : "";
  }
  if (settings.station === "precision") {
    for (const [key, choices] of Object.entries(CHOICES)) draft[key] ??= String(choices[0]);
  }
  return draft;
}

/**
 * Every numeric setting as a field, plus the event start date (results from earlier days are
 * left off the event board). Saving sends the whole settings object as a new version; the
 * current game keeps the version it started with.
 */
export function SettingsPage({ view }: { view: UseStation }) {
  const current = view.settings;
  const [draft, setDraft] = useState<Draft>({});
  const [problem, setProblem] = useState<string | null>(null);
  const [request, setRequest] = useState<string | null>(null);
  const [savedVersion, setSavedVersion] = useState<number | null>(null);

  useEffect(() => {
    if (current) setDraft(toDraft(current.settings));
  }, [current]);

  useEffect(() => {
    if (request && view.lastError?.replyTo === request) setProblem(view.lastError.message);
  }, [request, view.lastError]);

  if (!current) {
    return (
      <main className="hpl-page">
        <ConnectionBanner status={view.status} downSince={view.downSince} />
        <p className="hpl-loading">Connecting to the station…</p>
      </main>
    );
  }

  const save = (event: FormEvent) => {
    event.preventDefault();
    const candidate: Record<string, unknown> = { ...current.settings };
    for (const [key, value] of Object.entries(draft)) {
      candidate[key] = DATE_KEYS.includes(key) ? value || null : Number(value);
    }
    const parsed = StationSettingsSchema.safeParse(candidate);
    if (!parsed.success) {
      setProblem(
        parsed.error.issues
          .map((i) => `${settingLabel(String(i.path[0]))}: ${i.message}`)
          .join(". "),
      );
      return;
    }
    setProblem(null);
    setSavedVersion(current.version);
    setRequest(view.send({ type: "settings.set", settings: parsed.data }));
  };

  const saved = savedVersion !== null && current.version > savedVersion && !problem;

  return (
    <main className="hpl-page">
      <ConnectionBanner status={view.status} downSince={view.downSince} />
      <header className="hpl-header">
        <a className="hpl-back" href="#/">
          ‹ Back
        </a>
        <span className="hpl-header__title">Settings (version {current.version})</span>
      </header>
      <form className="hpl-settings" onSubmit={save}>
        {Object.keys(draft).map((key) => (
          <label key={key} className="hpl-settings__field" htmlFor={`setting-${key}`}>
            <span>{settingLabel(key)}</span>
            {CHOICES[key] ? (
              <select
                id={`setting-${key}`}
                value={draft[key]}
                onChange={(e) => setDraft({ ...draft, [key]: e.target.value })}
              >
                {CHOICES[key].map((choice) => (
                  <option key={choice}>{choice}</option>
                ))}
              </select>
            ) : (
              <input
                id={`setting-${key}`}
                {...(DATE_KEYS.includes(key)
                  ? { type: "date" }
                  : { inputMode: "decimal" as const })}
                value={draft[key]}
                onChange={(e) => setDraft({ ...draft, [key]: e.target.value })}
              />
            )}
          </label>
        ))}
        {problem ? <p className="hpl-error">{problem}</p> : null}
        {saved ? <p className="hpl-ok">Saved as version {current.version}.</p> : null}
        <button type="submit" className="hpl-btn hpl-btn--play" disabled={view.status !== "open"}>
          Save settings
        </button>
      </form>
    </main>
  );
}
