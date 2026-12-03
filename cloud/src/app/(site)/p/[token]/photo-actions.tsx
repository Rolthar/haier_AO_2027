"use client";

import { type FormEvent, useState } from "react";

/** Download and Share. Share sends the image file where the browser can, else the page link. */
export function PhotoActions({ imageUrl, downloadUrl }: { imageUrl: string; downloadUrl: string }) {
  const [note, setNote] = useState<string | null>(null);

  async function share() {
    setNote(null);
    try {
      if (typeof navigator.share === "function") {
        try {
          const blob = await (await fetch(imageUrl, { referrerPolicy: "no-referrer" })).blob();
          const file = new File([blob], "haier-performance-lab.jpg", { type: "image/jpeg" });
          if (navigator.canShare?.({ files: [file] })) {
            await navigator.share({ files: [file], title: "Haier Performance Lab" });
            return;
          }
        } catch (error) {
          if ((error as Error).name === "AbortError") return;
        }
        await navigator.share({ title: "Haier Performance Lab", url: window.location.href });
        return;
      }
      await navigator.clipboard.writeText(window.location.href);
      setNote("Link copied. Paste it to share your photo.");
    } catch (error) {
      if ((error as Error).name === "AbortError") return;
      setNote("Sharing isn't available here. Download the photo, then share it from your phone.");
    }
  }

  return (
    <>
      <div className="actions">
        <a className="button" href={downloadUrl} download="haier-performance-lab.jpg">
          Download
        </a>
        <button type="button" className="secondary" onClick={share}>
          Share
        </button>
      </div>
      {note && <p className="notice">{note}</p>}
    </>
  );
}

/**
 * "Delete my photo" and "Not your photo?". Plain forms, so they work without JavaScript; with it
 * they ask for confirmation first. The action is relative so it works on both hostnames.
 */
export function RemoveButtons({ token }: { token: string }) {
  function confirmFirst(message: string) {
    return (event: FormEvent<HTMLFormElement>) => {
      if (!window.confirm(message)) event.preventDefault();
    };
  }
  return (
    <div className="remove">
      <form
        method="post"
        action={`${token}/remove`}
        onSubmit={confirmFirst(
          "Delete your photo and this link? This can't be undone. The copy in your email stays.",
        )}
      >
        <input type="hidden" name="reason" value="guest_delete" />
        <button type="submit" className="quiet">
          Delete my photo
        </button>
      </form>
      <form
        method="post"
        action={`${token}/remove`}
        onSubmit={confirmFirst(
          "Not your photo? We'll delete it and let our team know. This can't be undone.",
        )}
      >
        <input type="hidden" name="reason" value="not_mine" />
        <button type="submit" className="quiet">
          Not your photo?
        </button>
      </form>
    </div>
  );
}
