import React from "react";
import { createRoot } from "react-dom/client";
import "./index.css";
import { App } from "./App";
import { init } from "./core/session";

createRoot(document.getElementById("root")!).render(<App />);
init();
