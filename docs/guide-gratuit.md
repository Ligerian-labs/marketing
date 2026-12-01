# Guide gratuit contre une adresse e-mail

La page `/freemium/guide-skills-prompt/` donne le guide « Six skills, cinq phrases » en échange
d'une adresse e-mail. Ce document décrit le parcours, les variables à régler et ce qui se passe
quand un service ne répond pas.

## Le parcours

1. Le visiteur saisit son adresse. Le formulaire appelle `POST /api/freemium/guide`.
2. Le serveur **enregistre d'abord l'adresse** : il l'ajoute au libellé « Guide skills & prompts »
   des contacts de `bonjour@ligerianlabs.fr` (API People de Google). Si Google ne la prend pas,
   il l'envoie par e-mail à `bonjour@ligerianlabs.fr`. Si aucun des deux ne marche, la demande
   est refusée : pas d'adresse enregistrée, pas de guide.
3. Le serveur répond avec un lien de téléchargement signé, valable 30 jours. La page le suit
   aussitôt : le téléchargement démarre sans passer par la boîte mail.
4. En arrière-plan, une copie part par e-mail depuis `bonjour@ligerianlabs.fr` (Resend), avec le
   même lien. Un échec de cet e-mail ne retire rien au visiteur, qui a déjà le fichier.

Le lien pointe vers `GET /api/freemium/guide-download?t=…`. Le serveur lit le PDF dans le dépôt
privé `Ligerian-labs/ai-learning-content` (`freemium/six-skills-cinq-phrases.pdf`) et le garde
une heure sur disque.

Le PDF n'est jamais dans ce dépôt : il est public, et un fichier sous `public/` se
téléchargerait sans donner d'adresse. Un test vérifie qu'aucun PDF ne se trouve dans `dist/client`.

## Variables

| Variable | Rôle |
| --- | --- |
| `RESEND_API_KEY` | Envoi de l'e-mail. Déjà utilisée par le formulaire de contact. |
| `GITHUB_CONTENT_TOKEN` | Lecture du PDF dans le dépôt privé. Déjà utilisée par les formations. |
| `GUIDE_LINK_SECRET` | Signe les liens de téléchargement. Une longue chaîne aléatoire. La changer invalide tous les liens déjà envoyés. |
| `GOOGLE_SERVICE_ACCOUNT_KEY` | Clé JSON du compte de service Google, telle quelle ou en base64. |
| `GOOGLE_CONTACTS_USER` | Le compte Workspace dont on écrit les contacts : `bonjour@ligerianlabs.fr`. |

Sans `RESEND_API_KEY` ou sans `GUIDE_LINK_SECRET`, le serveur répond 503 et n'enregistre rien.
Il répond aussi 503 tant qu'il ne peut pas lire le PDF : aucun lien ne part s'il ne marcherait pas. `GITHUB_CONTENT_TOKEN` doit donc pouvoir lire `Ligerian-labs/ai-learning-content`
(jeton à accès fin, dépôt sélectionné, « Contents : lecture seule »).

## Google Contacts

Le site se connecte avec un compte de service. Un super administrateur du Workspace
l'autorise à agir pour `bonjour@ligerianlabs.fr`, pour les contacts seulement :

1. Dans Google Cloud : activer l'API People sur le projet du compte de service, puis créer une clé JSON.
2. Dans admin.google.com : Sécurité > Contrôle des accès et des données > Commandes des API >
   Gérer la délégation au niveau du domaine > Ajouter. Saisir l'**ID client numérique** du compte
   de service (pas son adresse e-mail) et le champ d'application
   `https://www.googleapis.com/auth/contacts`.
3. La délégation prend en général quelques minutes, parfois jusqu'à 24 heures.

Une adresse déjà présente dans les contacts reçoit seulement le libellé. Une adresse inconnue
devient un contact, avec une note qui donne la date de la demande et ce que la personne a
accepté. La recherche de Google a du retard sur les écritures : deux demandes rapprochées pour
une adresse nouvelle peuvent créer deux contacts, que Google Contacts propose de fusionner.

## Quand un service ne répond pas

| Panne | Ce que voit le visiteur | Ce qui est gardé |
| --- | --- | --- |
| Google refuse, ou met plus de 12 secondes | Rien : le téléchargement démarre | Un e-mail part d'abord à `bonjour@ligerianlabs.fr` avec l'adresse à ajouter à la main. |
| Google et l'e-mail au propriétaire échouent | « Votre demande n'a pas pu être enregistrée » | Rien, et le guide n'est pas donné. Les logs disent `[GUIDE] request refused`. |
| Resend refuse la copie par e-mail | Rien : il a déjà le fichier | Le contact est enregistré. Les logs disent `[GUIDE] email copy failed`. |
| GitHub ne répond pas | « Le guide est momentanément indisponible » | Rien n'est enregistré. La copie sur disque sert tant qu'elle existe, et le serveur attend une minute avant de redemander à GitHub. |

Le serveur ne garde aucun fichier par demande. Google Contacts est le registre.

## Limites

- 10 demandes par visiteur et par heure. Le visiteur est l'adresse vue par notre proxy, la dernière de `X-Forwarded-For`. Au-delà, la demande est refusée avant tout enregistrement.
- 3 copies par e-mail par adresse et par 24 heures. Une variante `nom+autre@` compte pour la même adresse, et un envoi raté ne compte pas. Au-delà, le visiteur télécharge quand même le guide ; seul l'e-mail ne part pas. Cette limite évite que le formulaire serve à inonder la boîte de quelqu'un d'autre.
- 300 copies par e-mail par 24 heures pour tout le site.

Les compteurs sont en mémoire et repartent de zéro à chaque redémarrage. Un champ piège écarte
les robots les plus simples. Une adresse inventée donne accès au guide : la page ne vérifie pas
que la boîte existe, c'est le prix du téléchargement immédiat.

## Désinscription

L'e-mail dit de répondre « stop », et porte un en-tête `List-Unsubscribe` vers
`bonjour@ligerianlabs.fr`. Le retrait est manuel : enlever le libellé du contact.

## Changer le guide

Remplacer le PDF dans le dépôt privé, au même chemin. Le serveur prend la nouvelle version
dans l'heure. Pour un autre nom de fichier, modifier `GUIDE` dans `src/lib/guide.ts`.

## Tests

```sh
node --test tests/guide.test.ts        # sans réseau ni serveur
npm run build && node --test tests/guide-http.test.ts
```
