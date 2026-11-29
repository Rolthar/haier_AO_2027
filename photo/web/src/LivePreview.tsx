import { useEffect, useRef, useState } from "react";

/**
 * MJPEG from the Pi in a plain <img>. If the stream fails, falls back to polling
 * /snapshot.jpg. Coming back to the page (Safari suspends hidden tabs) restarts the stream.
 * The Pi only encodes frames while this is mounted.
 */
export function LivePreview() {
  const [mode, setMode] = useState<"mjpeg" | "snapshot">("mjpeg");
  const [generation, setGeneration] = useState(0);
  const [snapshotUrl, setSnapshotUrl] = useState<string | null>(null);
  const img = useRef<HTMLImageElement>(null);

  useEffect(() => {
    const onVisible = () => {
      if (document.visibilityState === "visible") {
        setMode("mjpeg");
        setGeneration((g) => g + 1);
      }
    };
    document.addEventListener("visibilitychange", onVisible);
    const current = img.current;
    return () => {
      document.removeEventListener("visibilitychange", onVisible);
      // Safari keeps an MJPEG connection open until the src changes.
      if (current) current.src = "";
    };
  }, []);

  useEffect(() => {
    if (mode !== "snapshot") return;
    setSnapshotUrl(`/snapshot.jpg?t=${Date.now()}`);
  }, [mode]);

  const nextSnapshot = () => {
    if (mode === "snapshot") {
      window.setTimeout(() => setSnapshotUrl(`/snapshot.jpg?t=${Date.now()}`), 200);
    }
  };

  const src = mode === "mjpeg" ? `/stream.mjpg?g=${generation}` : (snapshotUrl ?? undefined);

  return (
    <div className="preview">
      <img
        ref={img}
        src={src}
        alt="Live camera preview"
        onLoad={nextSnapshot}
        onError={() => {
          if (mode === "mjpeg") setMode("snapshot");
          else nextSnapshot();
        }}
      />
      <button
        type="button"
        className="preview-refresh"
        onClick={() => {
          setMode("mjpeg");
          setGeneration((g) => g + 1);
        }}
      >
        Refresh preview
      </button>
    </div>
  );
}
