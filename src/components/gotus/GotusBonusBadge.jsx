import React from "react";
import "./gotusResults.css";

export default function GotusBonusBadge({ summary, recap = false }) {
  const count = Number(summary?.wordsFound) || (summary?.won ? 1 : 0);
  if (!recap && !count) return null;
  const label = `Gotus, ${count} ${count > 1 ? "mots trouvés" : "mot trouvé"}`;
  return <span className="gotus-bonus" role="img" title={label} aria-label={label}>
    <img src="/gotus/gotus-logo.webp" alt="" width="30" height="24" />
    {count > 0 && <strong>× {count}</strong>}
  </span>;
}
