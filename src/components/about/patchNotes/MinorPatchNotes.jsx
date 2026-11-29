import React from "react";

// The Markdown file is the editable source of the notes displayed in About.
function Emphasis({ text }) {
  return text.split("**").map((part, index) => index % 2
    ? <strong key={index}>{part}</strong> : part);
}

export default function MinorPatchNotes({ notes, menuDarkMode = false }) {
  const [heading, ...entries] = notes.trim().split(/\r?\n\s*\r?\n/);
  return (
    <article className={`rounded-xl border p-3 ${menuDarkMode
      ? "border-violet-300/25 bg-violet-400/10"
      : "border-violet-200 bg-violet-50/75"}`}>
      <h2 className="text-[12px] font-extrabold uppercase tracking-wide opacity-90">
        {heading.replace(/^#\s+/, "")}
      </h2>
      <ul className="mt-2 list-disc pl-5 space-y-2">
        {entries.map((entry, index) => <li key={index}><Emphasis text={entry.replace(/^-\s+/, "")} /></li>)}
      </ul>
    </article>
  );
}
