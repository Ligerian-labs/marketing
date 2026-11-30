# Guide gratuit contre une adresse e-mail

La page `/freemium/guide-skills-prompt/` envoie le guide « Six skills, cinq phrases » à
l'adresse que le visiteur donne, et range cette adresse dans Google Contacts. Ce document
décrit le parcours, les variables à régler et ce qui se passe quand un service ne répond pas.

## Le parcours

1. Le visiteur saisit son adresse. Le formulaire appelle `POST /api/freemium/guide`.
2. Le serveur fait deux choses en même temps :
   - il envoie un e-mail depuis `bonjour@ligerianlabs.fr` (Resend) avec un lien de téléchargement ;
   - il ajoute l'adresse au libellé « Guide skills & prompts » des contacts de
     `bonjour@ligerianlabs.fr` (API People de Google).

   La réponse au visiteur dépend seulement de l'e-mail. L'ajout du contact continue en
   arrière-plan : Google demande que les écritures d'un même compte se suivent une à une.
3. Le lien de l'e-mail pointe vers `GET /api/freemium/guide-download?t=…`. Il est signé et
   valable 30 jours. Le serveur lit le PDF dans le dépôt privé `Ligerian-labs/ai-learning-content`
   (`freemium/six-skills-cinq-phrases.pdf`) et le garde une heure sur disque.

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
Il répond aussi 503 tant qu'il ne peut pas lire le PDF : aucun e-mail ne part avec un lien qui ne
marcherait pas. `GITHUB_CONTENT_TOKEN` doit donc pouvoir lire `Ligerian-labs/ai-learning-content`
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
| Google refuse ou ne répond pas | Rien : il reçoit le guide | Un e-mail part à `bonjour@ligerianlabs.fr` avec l'adresse à ajouter à la main. Si cet e-mail échoue aussi, l'adresse est dans les logs (`[GUIDE] owner alert failed`). |
| Resend refuse ou ne répond pas | « L'e-mail n'a pas pu être envoyé » | Le contact est quand même ajouté si Google a répondu. |
| Resend et Google refusent tous les deux | « L'e-mail n'a pas pu être envoyé » | L'alerte au propriétaire a peu de chances de partir : l'adresse est dans les logs. |
| GitHub ne répond pas au téléchargement | Retour sur la page, avec un message | La copie sur disque sert tant qu'elle existe. Le serveur attend une minute avant de redemander à GitHub. |

Le serveur ne garde aucun fichier par demande. Google Contacts est le seul registre.

## Limites d'envoi

Ce point d'entrée envoie un e-mail à une adresse saisie par un inconnu. Pour qu'il ne serve
pas à inonder la boîte de quelqu'un d'autre :

- 3 envois par adresse et par 24 heures. Une variante `nom+autre@` compte pour la même adresse, et un envoi raté ne compte pas.
- 10 demandes par visiteur et par heure. Le visiteur est l'adresse vue par notre proxy, la dernière de `X-Forwarded-For`.
- 300 envois par 24 heures pour tout le site. Au-delà, le serveur répond 503 et l'écrit dans les logs.

Les compteurs sont en mémoire et repartent de zéro à chaque redémarrage. Un champ piège écarte
les robots les plus simples.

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
