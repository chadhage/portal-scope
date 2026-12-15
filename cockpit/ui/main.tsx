import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App.tsx";
import { HostedApp } from "./HostedApp.tsx";
import "./style.css";

declare const __PORTALSCOPE_HOSTED__: boolean;
const root = document.getElementById("root");
if (!root) throw new Error("The cockpit root element is missing.");
createRoot(root).render(<StrictMode>{__PORTALSCOPE_HOSTED__ ? <HostedApp /> : <App />}</StrictMode>);
