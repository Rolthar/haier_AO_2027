import type { ReactNode } from "react";

/**
 * Its own root layout: the kiosk renders its own styles (`hk-` classes and the `html, body`
 * rules), so none of the admin or download page CSS is loaded here.
 */
export default function PlayLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en-AU">
      <body>{children}</body>
    </html>
  );
}
