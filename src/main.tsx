import React from "react";
import ReactDOM from "react-dom/client";
import App from "./app/App";
import { AppErrorBoundary } from "./app/AppErrorBoundary";
import "./index.css";
import { installKeepAwake } from "./lib/machine/keepAwake";
import { installStopKey } from "./lib/stopKey";
import { installFirstClickGuard } from "./lib/firstClick";

// WS4: install the keep-awake subscription once at app startup.
// This single listener covers both the main job loop (MachinePanel) and the
// material-test grid (MaterialTestDialog) via the shared jobRunning flag.
installKeepAwake();

// The Stop keys, installed before React renders so they outlive any crash of the tree.
installStopKey();

// A click that only brings Kerf forward presses nothing but STOP.
installFirstClickGuard();

ReactDOM.createRoot(document.getElementById("root")!).render(
  <React.StrictMode>
    <AppErrorBoundary>
      <App />
    </AppErrorBoundary>
  </React.StrictMode>
);
