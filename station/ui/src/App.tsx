import { useEffect, useState } from "react";
import { AmbassadorPage } from "./AmbassadorPage.tsx";
import { SettingsPage } from "./SettingsPage.tsx";
import { useStation } from "./use-station.ts";

function useHashRoute(): string {
  const [hash, setHash] = useState(window.location.hash);
  useEffect(() => {
    const onChange = () => setHash(window.location.hash);
    window.addEventListener("hashchange", onChange);
    return () => window.removeEventListener("hashchange", onChange);
  }, []);
  return hash.replace(/^#/, "") || "/";
}

/** The ambassador app: `#/` is the ambassador page, `#/settings` the settings page. */
export function App() {
  const view = useStation({ role: "ambassador", build: import.meta.env.MODE });
  const route = useHashRoute();
  return route === "/settings" ? <SettingsPage view={view} /> : <AmbassadorPage view={view} />;
}
