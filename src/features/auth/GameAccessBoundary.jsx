import React from "react";
import socket from "../../socket.js";
import { gameAccess, reportGameBan } from "./gameAccess.js";

export default function GameAccessBoundary({ children }) {
  const ban = React.useSyncExternalStore(gameAccess.subscribe, gameAccess.getSnapshot);
  React.useEffect(() => {
    const onError = error => reportGameBan(error?.data);
    socket.on("connect_error", onError);
    socket.on("moderation:notice", reportGameBan);
    return () => {
      socket.off("connect_error", onError);
      socket.off("moderation:notice", reportGameBan);
    };
  }, []);
  React.useEffect(() => {
    if (!ban) return;
    socket.disconnect();
    if (!ban.until) return;
    const timer = setTimeout(() => window.location.reload(), Math.max(1000, ban.until - Date.now() + 500));
    return () => clearTimeout(timer);
  }, [ban]);
  if (!ban) return children;
  return <main className="fixed inset-0 grid place-items-center bg-slate-950 p-6 text-slate-100">
    <section className="max-w-md rounded-2xl border border-white/20 bg-slate-900 p-6 text-center shadow-xl" role="alert">
      <h1 className="mb-3 text-xl font-bold">Accès à Gobble suspendu</h1>
      <p>{ban.until ? <>La modération a suspendu ton accès jusqu’à <strong>{new Date(ban.until).toLocaleTimeString("fr-FR")}</strong>.</> : ban.message}</p>
      <button type="button" className="mt-5 rounded-lg bg-amber-300 px-4 py-2 font-bold text-slate-900"
        onClick={() => window.location.reload()}>Vérifier mon accès</button>
    </section>
  </main>;
}
