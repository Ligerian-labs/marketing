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
| `UNSUBSCRIBE_PUBLIC_KEY` | Facultative. Remplace la clé publique qui vérifie les liens de désinscription. Voir « Désinscription ». |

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

Les e-mails partent de deux endroits, et chacun a sa sortie.

**La copie du guide, envoyée par le site.** L'e-mail dit de répondre « stop », et porte un
en-tête `List-Unsubscribe` vers `bonjour@ligerianlabs.fr`. Le retrait est manuel : ajouter le
contact au libellé « Désinscrits ». Le libellé « Guide skills & prompts » reste, il dit qui a
demandé le guide.

**Les envois suivants, faits par l'application d'envoi sur le Mac du propriétaire.** Chaque
e-mail porte un lien de désinscription propre à son lecteur, traité par le site sans
intervention.

### Le lien

`https://ligerianlabs.fr/api/freemium/unsubscribe?t=<jeton>`

| Appel | Effet |
| --- | --- |
| `POST` | Désinscrit l'adresse du jeton. C'est l'appel que font les messageries depuis leur propre bouton « Se désabonner » (RFC 8058) : un formulaire `List-Unsubscribe=One-Click`, sans cookie ni autre preuve que le jeton. Le jeton peut aussi venir dans le champ `t` d'un corps de formulaire ou JSON. |
| `GET` | Ne désinscrit jamais : les antivirus des messageries suivent tous les liens d'un e-mail. Redirige (303) vers `/desinscription/?t=<jeton>`. |

La page `/desinscription/` lit le jeton, montre le bouton « Me désinscrire » et fait le `POST`
au clic. Sans jeton, sans JavaScript ou après un échec, elle propose d'écrire à
`bonjour@ligerianlabs.fr`. Elle est en `noindex`, hors du plan du site et du pied de page.

Réponses du `POST` : 200 `{ "ok": true }` quand la demande est enregistrée, que l'adresse ait
été connue ou non ; 400 pour un jeton invalide ; 429 au-delà de la limite ; 503 quand rien n'a
pu être enregistré.

### Le jeton

`<contenu>.<signature>`, les deux en base64url sans remplissage. Le contenu est le JSON
`{"e":"<adresse en minuscules>","v":1}`. La signature Ed25519 porte sur le texte base64url du
contenu. Un jeton n'expire pas.

La clé privée ne quitte pas le Mac qui envoie. Le site n'a que la clé publique, écrite dans
`src/lib/unsubscribe-token.ts` : il vérifie un lien, il ne peut pas en fabriquer, et il n'a
aucun secret de plus à garder. La variable `UNSUBSCRIBE_PUBLIC_KEY` (PEM, tel quel ou en base64)
remplace cette clé ; elle sert aux tests et n'est pas réglée en production. Changer de paire de
clés invalide tous les liens déjà envoyés.

### Le libellé « Désinscrits »

Le site range l'adresse sous le libellé « Désinscrits » des contacts de
`bonjour@ligerianlabs.fr`, et le crée s'il manque. L'application d'envoi écarte de chaque envoi
tous les membres de ce libellé.

- Une adresse déjà présente dans les contacts reçoit seulement le libellé. Elle garde
  « Guide skills & prompts ». Si plusieurs fiches portent la même adresse, toutes le reçoivent.
- Une adresse inconnue devient un contact sous ce libellé, avec une note qui donne la date de
  la demande : l'exclusion tient même si l'adresse revient plus tard dans la liste.
- La recherche de Google a du retard sur les écritures. Une adresse enregistrée quelques
  instants plus tôt peut ne pas être retrouvée : une seconde fiche est alors créée sous
  « Désinscrits ». L'application d'envoi doit donc écarter par adresse e-mail, pas par fiche.

Une personne désinscrite qui redemande le guide reçoit le guide et sa copie par e-mail, mais
reste sous « Désinscrits » : le formulaire n'enlève aucun libellé. Elle ne reçoit plus les
envois tant que le propriétaire n'a pas retiré ce libellé à la main.

### Quand Google ne répond pas

| Panne | Ce que voit le lecteur | Ce qui est gardé |
| --- | --- | --- |
| Google refuse, ou met plus de 12 secondes | « C'est fait. Vous ne recevrez plus nos e-mails. » | Un e-mail part à `bonjour@ligerianlabs.fr` avec l'adresse à ajouter au libellé à la main. Tant qu'elle n'y est pas, elle reçoit encore les envois. |
| Google et l'e-mail au propriétaire échouent | « Votre désinscription n'a pas pu être enregistrée », et un lien pour écrire à `bonjour@ligerianlabs.fr` | Rien. Le serveur répond 503 et les logs disent `[UNSUBSCRIBE] request refused`. |

Les logs `[UNSUBSCRIBE]` ne contiennent ni l'adresse ni le jeton.

### Limite

5 demandes par adresse et par heure, comptées en mémoire. Il n'y a pas de limite par visiteur :
une messagerie appelle depuis ses propres serveurs pour tous ses utilisateurs, et une limite par
visiteur bloquerait leurs désinscriptions. Un jeton ne vaut que pour son adresse, la limite par
adresse suffit à empêcher qu'un lien rejoué occupe Google Contacts.

### Le formulaire des messageries et Astro

Astro refuse (403) tout formulaire posté depuis un autre site, avant que la route ne soit
appelée, et ce contrôle ne se lève pas pour une seule route. Or une messagerie poste justement
un formulaire, sans en-tête `Origin`. L'entrée de production (`scripts/server/entry.mjs`,
lancée par `npm start`) laisse donc passer ce formulaire pour `POST /api/freemium/unsubscribe`
seulement : la route ne se fie à aucun cookie, seulement au jeton signé. Toutes les autres
routes gardent le contrôle. Sous `astro dev`, le bouton de la page marche (il envoie du JSON),
mais un formulaire posté à la main reçoit 403.

## Changer le guide

Remplacer le PDF dans le dépôt privé, au même chemin. Le serveur prend la nouvelle version
dans l'heure. Pour un autre nom de fichier, modifier `GUIDE` dans `src/lib/guide.ts`.

## Tests

```sh
node --test tests/guide.test.ts tests/unsubscribe.test.ts        # sans réseau ni serveur
npm run build && node --test tests/guide-http.test.ts tests/unsubscribe-http.test.ts
```
