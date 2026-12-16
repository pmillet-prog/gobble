# Atelier du Grand Tableau

Depuis la racine du projet, lancer `npm run tableau:dev` et ouvrir
<http://127.0.0.1:8773/>. L’atelier utilise les dépendances du client et de
`server/`. Il fonctionne sans serveur de jeu et sans compte. Ctrl+C l’arrête.

Le tableau visible se synchronise avec le site public toutes les dix secondes
en consultation. L’atelier lit les contributions anonymes et génère les images
avec le code local. Le premier rendu inclut donc la préparation de ces images.
Les archives sont consultables en lecture seule.

**+ Nouvelle intervention** ouvre les onglets **Écrire** et **Dessiner**.
Le sélecteur d’écran permet de changer de format sans perdre le brouillon.
**Publier** et **Tout publier** ne modifient que l’atelier. L’**Éponge** agit
uniquement sur les essais locaux. Ils sont partagés entre les onglets du
navigateur et conservés en mémoire jusqu’à **Effacer mes essais**, l’arrêt de
l’atelier ou le changement de semaine. Un brouillon non publié reste dans sa page.

Pour tester la synchronisation sans contacter le site, lancer
`node --test dev/chalkboard-live/mirror.test.mjs`.
