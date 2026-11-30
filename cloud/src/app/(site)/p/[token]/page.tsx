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
    // The image is the generic (site)/opengraph-image.tsx, never the guest's photo.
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

/** The pending page refreshes every 30 s, 20 times (10 minutes), then stops. */
const REFRESH_EVERY_S = 30;
const REFRESH_MAX = 20;

function Message({
  view,
  refreshes,
}: {
  view: Exclude<DownloadView, { state: "ready" }>;
  refreshes: number;
}) {
  switch (view.state) {
    case "pending":
      return (
        <div className="card">
          {refreshes < REFRESH_MAX && (
            <meta httpEquiv="refresh" content={`${REFRESH_EVERY_S};url=?r=${refreshes + 1}`} />
          )}
          <h1>Uploading, check back in a minute</h1>
          {refreshes < REFRESH_MAX ? (
            <p>Your photo is on its way from the booth. This page checks again by itself.</p>
          ) : (
            <p>Your photo is still on its way. Please open the link from your SMS again later.</p>
          )}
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

export default async function DownloadPage({
  params,
  searchParams,
}: {
  params: Promise<{ token: string }>;
  searchParams: Promise<{ r?: string }>;
}) {
  const { token } = await params;
  const { r } = await searchParams;
  const refreshes = Math.min(REFRESH_MAX, Math.max(0, Number.parseInt(r ?? "0", 10) || 0));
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
    body = <Message view={view} refreshes={refreshes} />;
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
