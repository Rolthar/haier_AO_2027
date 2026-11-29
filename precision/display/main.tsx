import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { Display } from "./Display.tsx";
import "@haier/station-ui/styles.css";
import "./display.css";

const root = document.getElementById("root");
if (root) {
  createRoot(root).render(
    <StrictMode>
      <Display />
    </StrictMode>,
  );
}
