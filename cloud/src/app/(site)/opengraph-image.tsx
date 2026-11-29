import { ImageResponse } from "next/og";

/**
 * One generic preview image for every page, so link scanners and chat apps never fetch or cache
 * a guest's photo.
 */
export const alt = "Haier Performance Lab";
export const size = { width: 1200, height: 630 };
export const contentType = "image/png";

export default function OpenGraphImage() {
  return new ImageResponse(
    <div
      style={{
        width: "100%",
        height: "100%",
        display: "flex",
        flexDirection: "column",
        justifyContent: "center",
        alignItems: "center",
        background: "#0057a8",
        color: "#ffffff",
        fontSize: 72,
        fontWeight: 800,
      }}
    >
      <div>Haier</div>
      <div style={{ fontSize: 44, fontWeight: 500, marginTop: 16 }}>Performance Lab</div>
    </div>,
    size,
  );
}
