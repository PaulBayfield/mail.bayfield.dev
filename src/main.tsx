import React from "react";
import ReactDOM from "react-dom/client";
import App from "./App";
import { registerPrefsDesktop, setLinkOpener } from "@paulbayfield/ui";
import { invoke, isTauri, openExternal } from "./lib/desktop";
import "@paulbayfield/ui/styles.css";
import "./mail.css";

// Desktop app: connecting to prefs.bayfield.dev and the shared pages' links go through the system
// browser. Without this they would replace the app in its own window.
if (isTauri) {
  registerPrefsDesktop({ invoke, openUrl: async (url) => openExternal(url) });
  setLinkOpener(openExternal);
}

ReactDOM.createRoot(document.getElementById("root") as HTMLElement).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
);
