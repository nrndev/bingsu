import React from "react";
import ReactDOM from "react-dom/client";
import { MotionConfig } from "motion/react";
import "@fontsource/fredoka/600.css";
import App from "./App";
import { Pill } from "./Pill";
import { followTheme } from "./prefs";
import "./App.css";

if (import.meta.env.DEV && !("__TAURI_INTERNALS__" in window)) await import("./devMock");

// The pill window loads index.html#pill (P4.7).
const isPill = location.hash === "#pill";
if (!isPill) followTheme();
ReactDOM.createRoot(document.getElementById("root") as HTMLElement).render(
  // Animated icons sit still when macOS asks for less motion.
  <React.StrictMode><MotionConfig reducedMotion="user">{isPill ? <Pill /> : <App />}</MotionConfig></React.StrictMode>,
);
