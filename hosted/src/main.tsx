import { createRoot } from "react-dom/client";
import { AdminMetrics, isAdminMetricsPath } from "./AdminMetrics";
import { App } from "./App";
import { takeCheckout, takeConfirmation } from "./billing";
import { keptEnrollment, takeEnrollment } from "./enrollment";
import { takeTheme } from "./theme";
import "./index.css";

const root = createRoot(document.getElementById("root")!);
if (isAdminMetricsPath(location.pathname)) root.render(<AdminMetrics />);
else {
  takeTheme();
  // Taken before anything renders; a later fragment change on `/enroll` is App's.
  const enrollment = takeEnrollment() ?? keptEnrollment();
  const toWithdraw = location.pathname === "/billing" && location.hash === "#withdraw";
  const confirming = takeConfirmation();
  const checkout = enrollment ? null : takeCheckout();
  root.render(<App enrollment={enrollment} checkout={checkout} confirming={confirming} toWithdraw={toWithdraw} />);
}
