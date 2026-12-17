/**
 * DeskSpawn marketing site entry point.
 *
 * Renders the static landing page only. URLs from the retired browser demo are
 * normalized to the site root before React mounts.
 */

import React from "react";
import ReactDOM from "react-dom/client";
import "@deskspawn/shared/lib/i18n";
import "./index.css";
import { LandingPage } from "./routes/landing";
import { legacyRedirect } from "./lib/legacy-route";

const target = legacyRedirect(window.location.pathname, window.location.search);
if (target) window.history.replaceState(null, "", target);

ReactDOM.createRoot(document.getElementById("root")!).render(
  <React.StrictMode>
    <LandingPage />
  </React.StrictMode>,
);
