import { useCallback, useEffect, useRef, useState } from "react";
import { useApplicationKernel } from "../../app/react/ApplicationRuntimeProvider.jsx";
import { requestModeration } from "./chatAuditClient.js";

const errors = {
  cannot_target_self: "Action impossible sur ton propre compte.",
  target_offline: "Ce joueur est déjà déconnecté. Tu peux encore le bannir.",
  chat_archive_unavailable: "Impossible de vérifier l’auteur de ce message. Réessaie dans un instant.",
  target_not_found: "Joueur ou message introuvable. Actualise la liste.",
  already_banned: "Ce compte est déjà banni.",
  ban_not_found: "Cette sanction n’est plus active. Actualise la liste.",
  account_not_allowed: "Accès réservé à la modération.",
  auth_required: "Reconnecte-toi à ton compte.",
  disconnected: "Connexion interrompue. Vérifie le résultat après reconnexion.",
  timeout: "Le serveur ne répond pas. Vérifie le résultat avant de réessayer.",
};
const empty = { busy: false, message: "", error: "", bans: [] };
const label = target => `« ${target.nick} » (compte #${target.userId})`;

export function useModerationActions(tab, onRefresh) {
  const connection = useApplicationKernel().ports.realtime;
  const [state, setState] = useState(empty);
  const cancel = useRef(null);
  const request = useCallback((event, payload, message = "", onSuccess) => {
    cancel.current?.();
    setState(previous => ({ ...previous, busy: true, message: "", error: "" }));
    cancel.current = requestModeration(connection, event, payload, result => {
      if (!result?.ok) {
        setState({ ...empty, error: errors[result?.error] || "Action impossible. Actualise la liste." });
        return;
      }
      const feedback = typeof message === "function" ? message(result) : message;
      setState({ ...empty, message: feedback, bans: result.bans || [], error: result.chatHidden === false
        ? `${feedback} Le masquage des messages n’a pas pu être enregistré.` : "" });
      onSuccess?.();
    });
  }, [connection]);
  const refresh = useCallback(() => request("moderation:permanent-bans", {}), [request]);
  useEffect(() => {
    setState(empty);
    if (!tab) return;
    if (tab === "bans") refresh();
    const disconnect = () => {
      cancel.current?.();
      setState({ ...empty, error: errors.disconnected });
    };
    connection.on("disconnect", disconnect);
    return () => { cancel.current?.(); connection.off("disconnect", disconnect); };
  }, [tab, connection, refresh]);

  function actOnAuthor(target, action) {
    if (action === "ban_permanent") return ban(target);
    const kick = action === "kick";
    const question = kick
      ? `Déconnecter ${label(target)} du live et du chat ? Le joueur pourra se reconnecter immédiatement.`
      : `Bannir ${label(target)} du live et du chat pendant 5 minutes à partir de maintenant ? Ses anciens messages resteront masqués après le ban.`;
    if (!window.confirm(question)) return;
    const { userId, nick, seq, roomId } = target;
    request("moderation:action", { action, userId, nick, seq, roomId },
      kick ? `${label(target)} a été déconnecté.` : `${label(target)} a été banni pour 5 minutes.`, onRefresh);
  }
  function ban(target) {
    if (!window.confirm(`Bannir définitivement ${label(target)} du live et du chat dans toutes les salles ? Ses anciens messages resteront masqués.\n\nL’installation utilisée sera également bloquée si elle est identifiable, y compris pour les autres comptes qui l’utilisent. Tu pourras lever la sanction dans « Bannis ».`)) return;
    const { userId, nick, socketId, seq, roomId } = target;
    request("moderation:permanent-ban", { userId, nick, socketId, seq, roomId },
      result => result.installationBlocked
        ? `${label(target)} et son installation sont bannis du live et du chat.`
        : `${label(target)} a été banni. Seul le compte est bloqué car l’installation n’a pas pu être identifiée.`, onRefresh);
  }
  function unban(target) {
    if (!window.confirm(`Lever le ban permanent de ${label(target)}${target.installationBlocked ? " et le blocage de l’installation lié à cette sanction" : ""} ?`)) return;
    request("moderation:unban", { id: target.id, userId: target.userId },
      `Ban permanent levé pour ${label(target)}.`);
  }
  return { ...state, refresh, ban, unban, actOnAuthor };
}
