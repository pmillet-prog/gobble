import React from "react";
import "./desktopResultsPane.css";

// Mounted in the feed slot and keyed by round, independently of the action bar.
export default function DesktopResultsPane({ enabled, target, renderSummary, onShowWords, onClearAnalysis, children }) {
  const [closed, setClosed] = React.useState(false);
  if (!enabled) return children;

  const summary = !closed && renderSummary?.();
  const title = target ? "Mot cible" : "Résultats de la manche";
  return (
    <section className="desktop-results-pane" aria-label="Détails de la manche">
      {summary ? (
        <>
          <div className="desktop-results-pane__header">
            <h2>{title}</h2>
            <button type="button" className="desktop-results-pane__close" aria-label="Fermer le résumé" title="Fermer le résumé"
              onClick={() => { onClearAnalysis?.(); onShowWords?.(); setClosed(true); }}>
              <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
                <path d="M3 3l10 10M13 3L3 13" />
              </svg>
            </button>
          </div>
          <div className="desktop-results-pane__scroll custom-scrollbar custom-scrollbar-gray">{summary}</div>
        </>
      ) : (
        <>
          {closed && <button type="button" className="desktop-results-pane__reopen"
            onClick={() => { onClearAnalysis?.(); setClosed(false); }}>Revoir le résumé</button>}
          {children}
        </>
      )}
    </section>
  );
}
