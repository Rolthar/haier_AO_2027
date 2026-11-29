/**
 * The photo download page (`p.<domain>/<token>`, or `/p/<token>`). No marketing, no analytics,
 * not indexed, no referrer, and a generic preview image.
 */
import type { Metadata } from "next";
import type { ReactNode } from "react";
import { getAppContext } from "@/lib/context.ts";
import { type DownloadView, recordOpen, resolveDownloadToken } from "@/lib/download.ts";
import { READ_URL_TTL_S } from "@/lib/storage/types.ts";
import { PhotoActions, RemoveButtons } from "./photo-actions.tsx";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "Your Haier Performance Lab photo",
  robots: { index: false, follow: false, nocache: true, googleBot: { index: false } },
  referrer: "no-referrer",
  openGraph: {
    title: "Haier Performance Lab",
    description: "Your photo from the Haier Performance Lab",
    images: [{ url: "/opengraph-image", width: 1200, height: 630 }],
  },
};

function longDate(date: Date): string {
  return new Intl.DateTimeFormat("en-AU", {
    timeZone: "Australia/Melbourne",
    day: "numeric",
    month: "long",
    year: "numeric",
  }).format(date);
}

function Message({ view }: { view: Exclude<DownloadView, { state: "ready" }> }) {
  switch (view.state) {
    case "pending":
      return (
        <div className="card">
          <meta httpEquiv="refresh" content="30" />
          <h1>Uploading, check back in a minute</h1>
          <p>
            Your photo is on its way from the booth. This page checks again by itself every 30
            seconds.
          </p>
        </div>
      );
    case "expired":
      return (
        <div className="card">
          <h1>This photo is no longer available</h1>
          <p>Photos were kept for a limited time after the event and have now been deleted.</p>
        </div>
      );
    case "revoked":
      return (
        <div className="card">
          <h1>This link is no longer active</h1>
          <p>If you were sent a newer link, please use that one.</p>
        </div>
      );
    case "deleted":
      return (
        <div className="card">
          <h1>This photo has been deleted</h1>
          <p>The photo and this link have been removed.</p>
        </div>
      );
    case "not_found":
      return (
        <div className="card">
          <h1>Link not found</h1>
          <p>Please check the link in your SMS.</p>
        </div>
      );
  }
}

export default async function DownloadPage({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  const ctx = getAppContext();
  const view = await resolveDownloadToken(ctx, token);

  let body: ReactNode;
  if (view.state === "ready") {
    await recordOpen(ctx, view.linkId);
    const [imageUrl, downloadUrl] = await Promise.all([
      ctx.storage.createSignedReadUrl(view.storagePath, READ_URL_TTL_S),
      ctx.storage.createSignedReadUrl(view.storagePath, READ_URL_TTL_S, {
        downloadName: "haier-performance-lab.jpg",
      }),
    ]);
    body = (
      <>
        <div className="card">
          <h1>Your photo is ready</h1>
          {/* biome-ignore lint/performance/noImgElement: a short-lived signed URL, not optimisable */}
          <img
            className="photo"
            src={imageUrl}
            alt="You at the Haier Performance Lab"
            referrerPolicy="no-referrer"
          />
          <PhotoActions imageUrl={imageUrl} downloadUrl={downloadUrl} />
          <p className="notice">Available until {longDate(view.expiresAt)}, then deleted.</p>
        </div>
        <RemoveButtons token={token} />
      </>
    );
  } else {
    body = <Message view={view} />;
  }

  return (
    <div className="guest">
      <header>
        <span className="mark">Haier</span> Performance Lab
      </header>
      {body}
      <footer>
        <p>
          This photo service is provided by Haier Australia.{" "}
          <a href={ctx.config.privacyPolicyUrl} rel="noreferrer">
            Privacy policy
          </a>
        </p>
      </footer>
    </div>
  );
}
