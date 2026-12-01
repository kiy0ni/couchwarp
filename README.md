# Couchwarp

Jouer en multijoueur local à distance. L'hôte partage la fenêtre de son jeu, ses amis le rejoignent depuis un navigateur avec un code à six caractères, sans rien installer, et jouent avec leur manette ou leur clavier.

Couchwarp existe en trois formes : le **site** (rejoindre, parties publiques, amis, paramètres), l'**application pour Mac et Windows** (le site, plus le partage d'une fenêtre de jeu en quelques clics) et l'**hôte en ligne de commande**, pour les serveurs et les tests.

Statut : **jalon 1 en cours**. La chaîne complète fonctionne avec un hôte macOS : image et son du jeu, encodage matériel, WebRTC, client web. Les invités jouent au clavier (touches du jeu ou clavier converti en manette), à la manette, ou avec une manette tactile sur téléphone. Le cahier des charges est dans [docs/CAHIER-DES-CHARGES.md](docs/CAHIER-DES-CHARGES.md), le fonctionnement technique dans [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md).

## Mesures du jalon 0a

Hôte et invité sur un MacBook Air M3, fenêtre de 1728 × 1080 à 60 images par seconde, H.264 matériel à 12 Mbit/s :

| Mesure                                       | Valeur                                       |
| -------------------------------------------- | -------------------------------------------- |
| Capture jusqu'à l'envoi réseau (hôte)        | 8,8 ms en médiane                            |
| Capture jusqu'à l'affichage (invité)         | 28 ms en médiane, 40 ms pour 95 % des images |
| Clic sur « Jouer » jusqu'à la première image | 325 ms                                       |

Ces chiffres sont mesurés en local, sans réseau entre les deux.

## Mesurer la latence (jalon 0b)

Le critère du jalon 0b : moins de 40 ms en médiane entre deux réseaux différents. Deux façons de le mesurer.

**Pendant une vraie partie.** L'invité ouvre le menu de la pastille, puis **Test de latence** : chaque image est mesurée pendant une minute, puis un rapport s'affiche (médiane, 95 et 99 % des images, part de l'hôte, chemin direct ou par le relais, pertes, décodeur) avec « Copier le rapport » (JSON). Au-dessus, **Pourquoi ça lag ?** découpe la latence en temps passé chez l'hôte (capture et encodage, envoyé par l'hôte toutes les deux secondes), sur le réseau (la moitié de l'aller-retour), en attente avant décodage, au décodage et au reste, puis nomme ce qui cloche et qui peut y faire quelque chose (`apps/web/src/lib/diagnosis.ts`).

**Sur un seul ordinateur, automatiquement.** `tools/bench/latency.mjs` ouvre une mire qui bouge à chaque image, la partage avec l'hôte compilé du dépôt, rejoint la partie dans Chromium (Playwright) et lance le même test. Il faut un compte : la session se passe avec `--token` (cookie `cw_session`). Le terminal qui le lance doit avoir le droit d'enregistrer l'écran (macOS : Réglages > Confidentialité et sécurité > Enregistrement de l'écran).

```sh
cargo build --release -p couchwarp-host
pnpm --filter @couchwarp/bench exec playwright-core install chromium   # une fois
node tools/bench/latency.mjs --site http://localhost:8787 --token <session> --runs 3
node tools/bench/latency.mjs --site <site en ligne> --token <session> --relay-only
```

Avec `--relay-only`, l'image passe par le relais TURN, donc vraiment par Internet, même avec l'hôte et l'invité sur la même machine ; `--direct` l'en empêche (sans l'une ni l'autre, c'est le choix du salon : le relais, sur un serveur qui en a un). `--fullscreen` ouvre l'invité en plein écran.

Dans Chromium, le rapport coupe aussi chaque image à son arrivée (`receiveTime`) : de la capture à l'arrivée (hôte, réseau, relais), puis de l'arrivée à l'écran (attente, décodage, affichage).

Mesuré le 01/12/2026 sur un MacBook Air M3, hôte et invité sur la même machine, mire en 720p :

| Chemin            | Médiane    | 95 %       | Capture → arrivée            | Arrivée → écran |
| ----------------- | ---------- | ---------- | ---------------------------- | --------------- |
| Direct            | 43 à 45 ms | 63 à 77 ms | 8,5 ms                       | 34 à 37 ms      |
| Relais Cloudflare | 56 à 57 ms | 68 à 77 ms | 20,9 ms (aller-retour 23 ms) | 32,5 ms         |

L'hôte prend 7 ms, l'attente avant décodage 7,5 ms et le décodage 1,5 ms ; le reste de « arrivée → écran », 25 à 28 ms, est le circuit d'affichage de Chromium (deux images à 60 Hz), que le plein écran ne change pas. Le passer demandera de dessiner les images soi-même (WebCodecs). L'objectif des 40 ms entre deux réseaux n'est donc pas tenu dans un navigateur Chromium à 60 Hz.

## Lancer en local

Prérequis : Node 22 et pnpm (via mise), Rust stable. L'hôte tourne sur macOS 14 ou plus récent, sur Windows 10 (version 2004) ou plus récent, et sur Linux (x86-64, bureau X11 ou Wayland avec XWayland). Pour compiler l'application sous Linux : `libwebkit2gtk-4.1-dev`, `libayatana-appindicator3-dev`, `librsvg2-dev`, `libxdo-dev`, `libssl-dev`, `libudev-dev`.

```sh
pnpm install
pnpm dev                 # serveur de salons sur :8787, client web sur :5173
```

### L'application

Dans un autre terminal, `pnpm desktop:dev` ouvre l'application branchée sur le site local. Sa page **Héberger** liste les fenêtres avec un aperçu ; on en choisit une, on règle la partie (nom, jeu, places, visibilité, image), puis « Lancer la partie ». La même page montre ensuite le code, le lien, les mesures (images par seconde, délai de l'hôte, débit) et toute la console : joueurs, chat, réglages. La connexion à un compte passe par le navigateur du système.

`pnpm desktop:build` produit l'application et son installateur pour le système courant (`.dmg` sur Mac, `.exe` sous Windows, `.AppImage` et `.deb` sous Linux) dans `target/release/bundle`. Pousser une étiquette `v*` les construit tous sur GitHub Actions et publie la version (`.github/workflows/release.yml`, voir [docs/DEPLOIEMENT.md](docs/DEPLOIEMENT.md)).

L'appli s'appelle Couchwarp dans le Dock et la barre des tâches ; son icône est dans `docs/branding/couchwarp-app.svg`. Pendant une partie, une pastille ronde reste au-dessus du jeu (code, invités, permissions, arrêt) ; la capture ne prend que la fenêtre du jeu, donc les invités ne la voient pas. Quand quelqu'un demande à rejoindre, la pastille s'allonge quelques secondes en un bandeau avec son nom, « Accepter » et « Refuser », sans s'ouvrir par-dessus le jeu ; repliée, elle garde un anneau orange tant que la demande attend.

L'application affiche le site en ligne (`build.frontendDist` dans `apps/desktop/src-tauri/tauri.conf.json`) : une mise à jour du site lui parvient sans la réinstaller. Une nouvelle version de l'appli elle-même s'annonce par un bouton « Mettre à jour » dans la barre du haut ; Paramètres > Application montre la version installée et cherche une mise à jour à la demande.

### L'hôte en ligne de commande

```sh
cargo run -p couchwarp-host -- --list-windows
cargo run -p couchwarp-host -- --window "nom du jeu"
```

L'hôte affiche le code de la partie, le lien d'invitation, un QR code et le lien de sa **console**. Ouvre le lien d'invitation dans un navigateur récent (Chrome, Edge, Safari ou Firefox), choisis un pseudo, puis « Jouer ».

La console (`/<code>/console#key=…`) gère la partie depuis n'importe quel appareil : personnes qui demandent à entrer (accepter ou refuser), places de joueur, rôles (modérateur, joueur, spectateur), manette, clavier et souris autorisés ou non pour chaque invité, expulsion et bannissement, tour par tour, chat, fermeture. Garde ce lien pour toi : il donne les droits de l'hôte.

Les réglages de départ peuvent aussi se donner à l'hôte :

```sh
cargo run -p couchwarp-host -- --window "nom du jeu" --game "Overcooked 2" --players 4 --turn-minutes 5
```

| Option              | Effet                                                                             |
| ------------------- | --------------------------------------------------------------------------------- |
| `--title`           | Nom de la partie                                                                  |
| `--game`            | Jeu affiché dans la liste publique                                                |
| `--players`         | Places de joueur, de 1 à 8 ; les suivants regardent                               |
| `--public`          | Liste la partie dans « Parties publiques » (hôte connecté à un compte)            |
| `--relay-only`      | Tout passe par le relais TURN : personne ne voit l'adresse IP des autres          |
| `--let-everyone-in` | Tout le monde entre sans demander ; sinon chacun attend l'accord de la console    |
| `--turn-minutes`    | Tour par tour minuté : un spectateur en file prend une place toutes les N minutes |

Pour lister une partie publiquement, l'hôte se connecte une fois à un compte : `cargo run -p couchwarp-host -- login` ouvre le navigateur (Discord par défaut, `--provider google` sinon) et garde la session dans le dossier de configuration de l'utilisateur, une par site. `logout` la termine. Une partie publique montre dans la liste une petite image du jeu, prise toutes les 10 secondes ; une partie privée n'en envoie aucune.

Le site a aussi des comptes (Discord ou Google), des amis avec leur présence en jeu, un historique, les signalements avec une page de modération (`/moderation`, pour les comptes listés dans `ADMIN_USER_IDS`), et les pages Conditions et Confidentialité. La mise en ligne est décrite dans [docs/DEPLOIEMENT.md](docs/DEPLOIEMENT.md) ; le site tourne sur https://couchwarp.sachapastor34.workers.dev.

Par défaut, chaque personne qui arrive attend l'accord de l'hôte : elle ne voit rien de la partie tant qu'il ne l'a pas acceptée (réglage « Qui peut entrer » : chaque personne, les amis directement, ou tout le monde). Un invité accepté joue à la manette seulement : son clavier n'atteint le jeu que si l'hôte l'autorise dans la console. Ctrl+C ferme la partie pour tout le monde.

Le clavier des invités est mis en pause dès que la fenêtre du jeu n'est plus au premier plan. Pour tester l'hôte et l'invité sur le même Mac, où le navigateur passe forcément devant le jeu, lance l'hôte avec `--ignore-focus` : les touches continuent d'aller au jeu, et à lui seul.

À la première utilisation, macOS demande deux autorisations pour l'application (ou le terminal qui lance l'hôte) :

- **Enregistrement de l'écran** (Réglages Système > Confidentialité et sécurité), pour capturer la fenêtre ;
- **Accessibilité**, pour envoyer les touches des invités au jeu.

Sous Windows, le pare-feu bloque les invités tant que Couchwarp n'est pas autorisé : l'appli le vérifie et le demande au lancement d'une partie (une fenêtre d'accord administrateur de Windows), et le signale sur la page Héberger tant que ce n'est pas fait. Pour que les manettes des invités agissent sur le jeu, il faut [VIIPER](https://alia5.github.io/VIIPER/), qui crée les manettes virtuelles (Xbox 360 par défaut, DualShock 4 pour un invité qui choisit « PlayStation ») : l'appli l'installe d'un clic (Paramètres > Manettes, ou l'encart de la page Héberger), puis le démarre à chaque partie. Windows demande une fois l'accord administrateur pour son pilote. L'hôte en ligne de commande le cherche sur `127.0.0.1:3242`. Pense aussi à lancer l'hôte avec les mêmes droits que le jeu : Windows bloque les touches envoyées à un jeu lancé en administrateur depuis un programme qui ne l'est pas.

Sous Linux, l'hôte partage les fenêtres X11, et sous Wayland celles qui passent par XWayland : c'est le cas de Steam, Proton, Wine et des jeux SDL par défaut. Les touches, souris et manettes des invités passent par `uinput`, qui demande l'accès en écriture à `/dev/uinput`. Le paquet `steam-devices` le donne déjà ; sinon, le bouton « Autoriser » de l'appli installe la règle udev (le système demande le mot de passe une fois). À la main :

```sh
echo 'KERNEL=="uinput", SUBSYSTEM=="misc", TAG+="uaccess", OPTIONS+="static_node=uinput"' \
  | sudo tee /etc/udev/rules.d/60-couchwarp-uinput.rules
sudo udevadm control --reload && sudo udevadm trigger
```

Chaque manette d'invité apparaît comme une manette Xbox 360 filaire (sans gyroscope). Le son du jeu, et de tout processus qu'il a lancé, est enregistré seul avec `parec` (paquet `pulseaudio-utils`, sur PulseAudio comme sur PipeWire).

Pour les téléphones d'un même réseau, le client doit être servi en HTTPS (l'API Gamepad l'exige) : le plus simple est de déployer (`pnpm run deploy`) ou de passer par un tunnel.

## Limites connues

- **Manettes sur un hôte Mac** : macOS ne permet à aucune application de créer une manette virtuelle (il faudrait un pilote système qu'Apple n'autorise qu'au cas par cas). Les manettes des joueurs 1 et 2 jouent donc au clavier : joueur 1 sur la gauche (WASD, ZQSD sur un clavier français, Espace, Maj, E, Q, 1, 2, Entrée, Échap), joueur 2 sur la droite (flèches, pavé numérique, Retour arrière), comme les jeux à deux sur un clavier. À partir du joueur 3, il n'y a plus de touches. Avec un hôte Windows et VIIPER, ou un hôte Linux, ce sont de vraies manettes, une par joueur, branchées dès son arrivée et gardées jusqu'à la fin de la partie : un émulateur peut l'associer à un joueur dans ses réglages.
- **Hôte Windows** : il a tourné sur un vrai PC (partage d'une fenêtre, pare-feu, connexion directe et par le relais), mais la latence n'y est pas encore mesurée sur un vrai jeu. Il encode sur la carte graphique par Media Foundation quand elle le permet (NVIDIA, AMD, Intel), en logiciel (OpenH264) sinon ou si l'encodeur matériel échoue en cours de partie ; `COUCHWARP_ENCODER=software` force le logiciel. L'image garde la taille de la fenêtre : `--max-height` n'y a pas d'effet.
- **Hôte Linux** : compilé et testé en intégration continue (la capture lit une vraie fenêtre sur un serveur X virtuel), mais pas encore essayé sur un vrai bureau. La capture passe par X11 en mémoire partagée (MIT-SHM) et dessine le curseur dans l'image. Les fenêtres natives Wayland ne sont pas listées (il faudrait le portail de partage d'écran et PipeWire) ; les jeux Steam, Proton compris, tournent sous XWayland et se partagent. L'encodage passe par la carte graphique (VA-API) quand `ffmpeg` le permet, OpenH264 sinon ; `COUCHWARP_ENCODER=software` force le logiciel. VA-API n'a encore tourné sur aucune vraie carte.
- **Réseau** : l'hôte écoute sur toutes ses adresses, IPv6 et VPN (Tailscale par exemple) compris, en plus de l'adresse publique de sa box. Quand le serveur a un relais, l'hôte en garde aussi une adresse, offerte en dernier recours : un hôte derrière un réseau qui bloque l'UDP entrant reçoit quand même ses invités. Le relais demande une clé TURN (Cloudflare ou coturn, voir [docs/DEPLOIEMENT.md](docs/DEPLOIEMENT.md)).
- **Son** : sur Mac, celui de l'application qui possède la fenêtre ; un jeu qui joue son son dans un processus à part (jeux dans un navigateur, applications Electron) arrive muet. Sous Windows et Linux, le son du jeu et de tous les processus qu'il a lancés est capturé.
- **Navigateurs basés sur Firefox (Firefox, Zen)** : sur macOS, ils peuvent n'ouvrir aucune connexion WebRTC tant qu'ils n'ont pas l'autorisation « Réseau local ». L'invité voit alors un message qui dit où la donner ; Chrome, Edge et Safari fonctionnent.
- **Une seule qualité pour tous** : le débit s'adapte au réseau de l'invité le moins bien connecté (pertes et latence qu'il mesure, remontées chaque seconde). `--bitrate` fixe le plafond. Une qualité par invité demandera plusieurs encodages.
- **Souris** : l'hôte l'autorise invité par invité dans la console, comme le clavier et la manette ; l'invité clique sur l'image pour verrouiller le pointeur, Échap ou Ctrl+Maj+M le libère. Sous Windows et Linux, le curseur reste confiné à la fenêtre du jeu tant qu'une souris invitée agit. Sur Mac, la souris va au seul jeu ; pour les jeux qui lisent le curseur du système, l'option « Souris des invités : vrai curseur » (ou `--system-pointer`) déplace le vrai curseur, gardé dans la fenêtre du jeu.
- **Fenêtre fermée** : si le jeu se ferme, la partie reste ouverte 15 minutes et les invités attendent. L'appli relance le jeu toute seule (trois fois au plus en dix minutes, réglable dans Paramètres > Hôte), sinon elle propose « Relancer le jeu » ; le partage reprend dès qu'une fenêtre du même programme réapparaît.
- **Pause** : Ctrl+Alt+P, même depuis le jeu, ou « Pause » sur la page Héberger et dans la pastille. L'image des invités se fige, toutes les touches et manettes sont relâchées et rien n'atteint le jeu jusqu'à « Reprendre ». La ligne de commande n'a pas de pause.
- **Tes jeux** : l'appli lit les bibliothèques Steam (Mac, Windows, Linux) et Epic (Mac, Windows). Les autres jeux et les émulateurs se partagent par leur fenêtre.

## Vérifier

```sh
pnpm check                                     # lint, types, tests JavaScript
cargo test                                     # tests Rust
cargo clippy --all-targets -- -D warnings
```

Les règles du dépôt (code, textes, design) sont dans [CONTRIBUTING.md](CONTRIBUTING.md) et [DESIGN.md](DESIGN.md).
