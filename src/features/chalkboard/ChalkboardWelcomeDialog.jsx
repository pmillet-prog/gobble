import React from "react";
import { createPortal } from "react-dom";
import useMobileBackTarget from "../mobile/useMobileBackTarget.js";

export default function ChalkboardWelcomeDialog({ onClose }) {
  const ref = React.useRef(null);
  useMobileBackTarget(onClose);
  React.useLayoutEffect(() => {
    const dialog = ref.current;
    dialog.showModal();
    return () => dialog.close();
  }, []);
  return createPortal(
    <dialog ref={ref} className="chalkboard-maintenance" aria-labelledby="chalkboard-welcome-title"
      onCancel={onClose} onKeyDown={event => event.stopPropagation()}>
      <h2 id="chalkboard-welcome-title">bienvenue sur Gobble !</h2>
      <p>gobble est un jeu libre et gratuit, entretenu bénévolement et soutenu par une petite communauté de passionnés.</p>
      <p>afin de préserver la convivialité des échanges, les espaces de discussion et de contribution sont réservés aux joueurs réguliers.</p>
      <p>En attendant, vous pouvez profiter librement de toutes les autres fonctionnalités du jeu.</p>
      <p>Bonne parties !</p>
      <button type="button" onClick={onClose} autoFocus>Retour au tableau</button>
    </dialog>,
    document.body
  );
}
