import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "@web/App";
import "@fontsource-variable/geist";
import "@fontsource-variable/geist-mono";
import "@web/styles.css";

const root = document.getElementById("root");

if (!root) {
  throw new Error("Morph root element was not found.");
}

createRoot(root).render(
  <StrictMode>
    <App />
  </StrictMode>
);
