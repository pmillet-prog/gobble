import React from "react";
import { createRoot } from "react-dom/client";
import ChalkboardApplication from "../../src/features/chalkboard/ChalkboardApplication.jsx";
import "./workshop.css";

const formats = {
  full: ["Écran actuel"],
  portrait: ["Téléphone · 390 × 844", 390, 844],
  landscape: ["Paysage · 844 × 390", 844, 390],
};

function Workshop() {
  const [status, setStatus] = React.useState({});
  const [format, setFormat] = React.useState("full");
  const [open, setOpen] = React.useState(true);
  const [version, reload] = React.useReducer(n => n + 1, 0);
  const stage = React.useRef(null);
  const [, width, height] = formats[format];

  React.useLayoutEffect(() => {
    const node = stage.current;
    const observer = new ResizeObserver(([{ contentRect }]) => {
      const zoom = width ? Math.min(1, contentRect.width / width, contentRect.height / height) : 1;
      node.style.setProperty("--zoom", zoom);
    });
    observer.observe(node);
    return () => observer.disconnect();
  }, [width, height]);

  React.useEffect(() => {
    const controller = new AbortController();
    let timer;
    async function check() {
      try {
        const response = await fetch("/atelier/status", { signal: controller.signal });
        const data = await response.json();
        if (!data.workshop) throw new Error();
        setStatus(data);
      } catch {
        if (!controller.signal.aborted) setStatus(last => ({ ...last, failed: true }));
      }
      if (!controller.signal.aborted) timer = setTimeout(check, 2000);
    }
    check();
    const close = event => {
      if (event.origin === location.origin && event.data === "close-board") setOpen(false);
    };
    window.addEventListener("message", close);
    return () => {
      window.removeEventListener("message", close);
      controller.abort();
      clearTimeout(timer);
    };
  }, [version]);

  async function reset() {
    if (!confirm("Effacer tous les essais locaux et le brouillon en cours ? Le tableau des joueurs restera intact.")) return;
    try {
      const response = await fetch("/atelier/reset", {
        method: "POST", headers: { "Content-Type": "application/json" }, body: "{}",
      });
      if (!response.ok) throw new Error();
      setOpen(true);
      reload();
    } catch { alert("Impossible de réinitialiser l’atelier. Vérifie la connexion et réessaie."); }
  }

  return <main className="workshop">
    <header>
      <div>
        <strong>Atelier · Grand Tableau</strong>
        <span role="status" className={status.failed ? "error" : ""}>
          {status.failed ? "Synchronisation interrompue" : status.lastSync
            ? `Live · ${status.count} entrées · ${new Date(status.lastSync).toLocaleTimeString("fr-FR")}`
            : "Connexion au live…"}
        </span>
      </div>
      <p>« Publier » reste local · {status.trials || 0} essai{status.trials > 1 ? "s" : ""}</p>
      <select aria-label="Format d’écran" value={format} onChange={event => setFormat(event.target.value)}>
        {Object.entries(formats).map(([id, [label]]) => <option key={id} value={id}>{label}</option>)}
      </select>
      <button onClick={reset} disabled={!status.trials}>Effacer mes essais</button>
    </header>
    <div className="stage" ref={stage}>
      {open ? <iframe key={version} title="Grand Tableau · essais locaux" src="./?board"
        style={{ width: width || "100%", height: height || "100%" }} />
        : <button onClick={() => setOpen(true)}>Rouvrir le Grand Tableau</button>}
    </div>
  </main>;
}

// A normal Vite session proxies /api to the game. Never mount this editor there.
const dedicated = typeof __CHALKBOARD_WORKSHOP__ !== "undefined" && __CHALKBOARD_WORKSHOP__;
createRoot(document.getElementById("root")).render(!dedicated
  ? <p>Lance npm run tableau:dev et ouvre http://127.0.0.1:8773/.</p>
  : location.search === "?board" && window.parent !== window
    ? <ChalkboardApplication canPublish accountId="atelier" onClose={() => parent.postMessage("close-board", location.origin)} />
    : <Workshop />);
