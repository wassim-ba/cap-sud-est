# Cap Sud-Est

Le dashboard de voyage de Wass & Mélina : compte à rebours, cagnotte, carte des étapes et des endroits visités, objectifs, mur d'idées et réglages.

- `public/` : la page (HTML, carte du monde, icônes). Elle s'installe sur l'écran d'accueil du téléphone.
- `api/db.js` : la petite API qui lit et écrit les données.
- `lib/store.js` : le stockage. Utilise Supabase/Postgres si le projet en a un, sinon Upstash Redis. La table se crée toute seule.
- `lib/seed.js` : les données de départ, chargées une seule fois quand la base est vide.

## Mise en ligne sur Vercel (une seule fois)

1. **Créer le compte** : va sur https://vercel.com/signup et choisis « Continue with GitHub ». Le plan Hobby (gratuit) suffit.
2. **Importer le projet** : sur https://vercel.com/new, clique sur « Import » à côté du dépôt `cap-sud-est`. Si le dépôt n'apparaît pas, clique sur « Adjust GitHub App Permissions » et autorise ce dépôt.
3. **Déployer** : ne change aucun réglage (Framework Preset : *Other*), puis clique sur « Deploy ». Le site est en ligne, mais il affiche « La base de données n'est pas encore branchée ».
4. **Ajouter la base** : dans le projet, ouvre l'onglet **Storage**. Choisis une base **Supabase** (ou Upstash Redis), existante ou nouvelle, plan gratuit, région Europe, puis clique sur « Connect Project » pour la relier à ce projet. Aucune table à créer : l'API s'en charge.
5. **Redéployer** : onglet **Deployments**, menu `…` du dernier déploiement, puis « Redeploy ». C'est prêt.
6. **Sur le téléphone** : ouvre l'adresse `https://<ton-projet>.vercel.app`.
   - iPhone (Safari) : bouton Partager › « Sur l'écran d'accueil ».
   - Android (Chrome) : menu › « Installer l'application ».

   Chacun choisit « Wass » ou « Mélina » à la première ouverture.

Chaque `git push` sur `main` redéploie automatiquement le site.

## Bon à savoir

- **Pas de mot de passe** : toute personne qui a l'adresse peut voir et modifier le dashboard. Ne la partagez qu'entre vous.
- Les changements de l'autre apparaissent en quelques secondes (la page vérifie toutes les 4 secondes).
- Les données de départ ne sont chargées qu'une fois. Pour repartir de zéro avec Supabase, supprime les tables `capse_docs` et `capse_meta` dans le Table Editor de Supabase.

## Appli Android (APK)

Le dossier `android/` contient une petite appli qui affiche https://wassmel.vercel.app en plein écran : icône Cap Sud-Est, envoi de photos depuis la galerie, liens externes ouverts dans leur appli.

- GitHub la compile automatiquement à chaque modification du dossier `android/` (onglet **Actions**). On peut aussi la relancer à la main : Actions › « APK Android » › **Run workflow**.
- Le fichier se télécharge dans **Releases › Appli Android Cap Sud-Est › `cap-sud-est.apk`**.
- Pour l'installer, ouvre le `.apk` sur le téléphone et autorise « Installer des applis inconnues » quand Android le demande.
- Le contenu vient du site : une mise à jour sur Vercel apparaît dans l'appli sans réinstaller l'APK.
- L'APK est signé avec une clé de test qui change à chaque compilation. Pour installer une nouvelle version de l'appli, désinstalle d'abord l'ancienne. Les données sont sur le serveur, rien n'est perdu ; il faut juste rechoisir « Wass » ou « Mélina ».
- Pour changer d'adresse, modifie `HOME` dans `android/app/src/main/java/app/capsudest/MainActivity.java`.
