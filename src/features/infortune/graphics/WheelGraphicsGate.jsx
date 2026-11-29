import React from "react";
import { INFORTUNE_CLIENT_ENABLED } from "../infortuneAvailability.js";
import { readWheelGraphics, readWheelGraphicsPreference, interruptedWheelGraphicsCheck, saveWheelGraphics } from "./wheelGraphicsStorage.js";
const Setup = React.lazy(() => import("./WheelGraphicsSetup.jsx"));

class SetupBoundary extends React.Component {
  state = { failed: false };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  componentDidCatch() {
    saveWheelGraphics({ profile: "flat", reason: "needs_measurement" });
    this.props.onContinue();
  }

  render() {
    return this.state.failed ? null : this.props.children;
  }
}

function ActiveGate({ children }) {
  const [ready, setReady] = React.useState(() => (Boolean(readWheelGraphics()) || readWheelGraphicsPreference() !== "auto")
    && !interruptedWheelGraphicsCheck());
  if (ready) return children;
  const onContinue = () => setReady(true);
  return (
    <SetupBoundary onContinue={onContinue}>
      <React.Suspense fallback={<p role="status">Préparation du réglage de la roue…</p>}>
        <Setup onComplete={onContinue} />
      </React.Suspense>
    </SetupBoundary>
  );
}

// Before mounting the game: no round or automatic room resume can start behind
// a compulsory measurement. The current public release keeps this gate off.
export default function WheelGraphicsGate({ children }) {
  return INFORTUNE_CLIENT_ENABLED ? <ActiveGate>{children}</ActiveGate> : children;
}
