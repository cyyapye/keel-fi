import { StrictMode, Suspense, type ReactNode } from "react";
import { createRoot } from "react-dom/client";

import "@keel/ui/styles.css";
import { AppRecovery, ErrorBoundary } from "./AppRecovery";
import { InitialShell } from "./InitialShell";
import { startInitialDataPreload } from "./initial-data";
import "./styles.css";

const root = document.querySelector<HTMLDivElement>("#root");

if (root === null) {
  throw new Error("Keel root element is missing.");
}

startInitialDataPreload();
const appRoot = createRoot(root);

function render(content: ReactNode) {
  appRoot.render(
    <StrictMode>
      <ErrorBoundary fallback={<AppRecovery />}>
        <Suspense fallback={<InitialShell />}>{content}</Suspense>
      </ErrorBoundary>
    </StrictMode>,
  );
}

// Show the shell while the code loads. A normal root update can use the
// preloaded data immediately, without waiting for a Suspense retry.
render(<InitialShell />);
void import("./App").then(
  ({ App }) => render(<App />),
  () => render(<AppRecovery />),
);
