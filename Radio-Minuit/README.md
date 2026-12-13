# Radio Minuit RX–06

Un tuner rétro pour écouter les récepteurs **KiwiSDR publics**, avec une cible **iPhone 4S sous iOS 6.1.3**. Pas de radio-émetteur, de compte, de serveur intermédiaire ou de clé à configurer. Réception à distance par Internet.

## Écouter

1. Choisis un des cinq Kiwi : Suisse, États-Unis, Canada, Japon ou Nouvelle-Zélande.
2. Appuie sur **Écouter**. Si le récepteur est plein ou injoignable, essaie le suivant.
3. Tape par exemple `6070` ou `6,07 MHz`, puis **OK**. Les boutons **− / +** déplacent la fréquence selon le pas choisi. **AM** pour la radiodiffusion, **USB/LSB** pour la phonie en bande latérale, **CW** pour la télégraphie.
4. **Adresse perso** accepte la base d'un Kiwi public, par exemple `http://hote:8073` ou `hote:8073`. N'y colle pas de mot de passe.

Le cadran bleu affiche le signal réellement reçu (dBm), pas un spectre simulé. Le flux audio, le mode et l'accord utilisent le WebSocket KiwiSDR. L'accord ne rouvre pas la connexion. Les cinq adresses intégrées répondent ou non selon la capacité et la disponibilité du moment. La propagation décide si une station est audible à une fréquence donnée.

**Périmètre :** 0,1–30 000 kHz en réception, audio mono, écoute au premier plan. La cascade utilise le canal W/F du même Kiwi. Pas de bande FM 88–108 MHz, ni du DAB, ni d'autres protocoles (OpenWebRX, WebSDR Twente, RTL-TCP). Audio PCM non compressé : environ 85 Mo/heure pour un flux à 12 kHz, hors surcoût réseau. Wi-Fi conseillé. Les serveurs publics voient l'adresse IP du client ; les connexions WS non chiffrées ne transportent aucun identifiant personnel envoyé par l'app.

## Essai sur Mac ou PC

Ouvre `web/index.html` dans un navigateur moderne (ou le fichier autonome `Radio-Minuit.html`). Le fichier local ouvre les récepteurs directement. Un hébergement **HTTPS** peut bloquer les récepteurs `ws://` (contenu mixte). Pour tester sur ton propre Wi-Fi sans compiler : depuis la racine, lance `python3 -m http.server 8080 --bind 0.0.0.0 --directory web`, puis ouvre `http://ADRESSE_LOCALE_DU_MAC:8080` dans Safari sur le même réseau. Coupe le serveur avec Ctrl+C après le test et ne l'expose pas sur Internet.

## Compiler une IPA iPhone 4S

Le build cible **ARMv7 et iOS 6.0**, y compris iOS 6.1.3. Le package contient une pseudo-signature SHA-1 et le sceau des ressources. L’installation dépend de la prise en charge des IPA pseudo-signées par le jailbreak déjà présent.

Sur Mac, utilise un Xcode capable de lier ARMv7 avec un ancien SDK iPhoneOS. Sélectionne-le avec `DEVELOPER_DIR` pour cette commande uniquement. Installe une version de `ldid` qui sait signer un dossier `.app`, puis lance `./build-ipa.sh`. Le résultat est `build/RadioMinuit.ipa`.

La compilation croisée a aussi été effectuée sous Linux x86-64 avec [Clang 11.1 et ld64-609](https://github.com/L1ghtmann/llvm-project/releases), [le SDK iPhoneOS 8.4 archivé](https://github.com/Lessica/iPhoneOS-SDKs/tree/master/iPhoneOS8.4.sdk) et [ldid 2.1.5-procursus8](https://github.com/ProcursusTeam/ldid/releases/tag/v2.1.5-procursus8). Le script accepte `SDKROOT`, `IOS_CLANG` et `IOS_LDID`, ainsi que `IOS_LD` et `IOS_LINKER_VERSION` pour ce linker autonome.

Sur iOS, UIWebView rend l’interface locale. SocketRocket 0.5.1 gère le WebSocket en Objective-C et Audio Queue joue le PCM mono au débit annoncé par le Kiwi. Le même code JavaScript pilote les commandes Kiwi dans l’app et le navigateur. Les connexions `wss://` utilisent la validation de la chaîne et du nom d’hôte du système. Les récepteurs `ws://` sont en clair. L’écoute s’arrête lorsque l’app passe en arrière-plan.

SocketRocket est distribué sous Apache 2.0. Les adaptations locales concernent l’encodage Base64 d’iOS 6, la validation TLS et le délai de fermeture. [Source de SocketRocket 0.5.1](https://github.com/facebookincubator/SocketRocket/tree/0.5.1)

## Tests

```sh
node --test tests/kiwi.test.js
node tests/browser-smoke.cjs
node tests/public-probe.cjs ws://HOTE:8073
```

Node.js 22+ est nécessaire pour les scripts WebSocket. Le test Chromium utilise un serveur local et vérifie l’affichage à 320 points, la réaction à un Kiwi complet, le choix d’un autre récepteur, le S-mètre, l’accord 6070 → 9570 kHz, l’USB et la fermeture de la connexion après STOP. La sonde publique requiert une connexion WebSocket au vrai récepteur et attend du PCM non nul après chaque commande d’accord.

Lors de cette livraison, les essais locaux et la compilation ont abouti. Le proxy du Cloud a renvoyé HTTP 403 lors de l’ouverture WebSocket vers les Kiwi publics. Aucune réception publique ni lecture sur iPhone 4S n’a donc été validée. Sur l’appareil, vérifier le son sur deux récepteurs, l’accord 6070 → 9570 kHz sur la même session et le retour à l’arrêt après STOP.

[Client officiel KiwiSDR](https://github.com/jks-prv/kiwiclient) · [Annuaire public KiwiSDR](https://rx.kiwisdr.com/)


## Stations, observations en direct et carte

- **Balises WSPR** consulte WSPR.live par défaut et montre les signaux reçus par des stations distantes dans les 30 dernières minutes, à ±500 kHz. Sur un appareil dont le TLS bloque l’accès direct, indique l’adresse de ton serveur de recherche pour passer par lui. L’accord se fait 1,5 kHz sous la fréquence WSPR en USB pour placer le signal dans la bande audio. Maps ouvre le locator déclaré, dont la précision dépend du nombre de caractères.
- **Chercher sur le Web** nécessite le serveur Python fourni et une clé OpenAI. Les résultats sont des correspondances sourcées. Le lien Maps apparaît lorsqu’une source localise le site émetteur. La fréquence reçue ne permet pas à elle seule d’identifier l’émetteur.

Lance `python3 server/discovery.py` après avoir configuré `OPENAI_API_KEY` dans l’environnement du serveur. Par défaut, il écoute uniquement sur `127.0.0.1:8765`. Pour le rendre accessible depuis le 4S sur ton réseau, configure `RADIO_DISCOVERY_BIND=0.0.0.0` et un `RADIO_DISCOVERY_TOKEN`. Renseigne l’adresse et ce code d’accès dans **Stations**. La clé OpenAI reste sur le serveur. Garde ce serveur sur ton réseau privé ou place-le derrière un service HTTPS si tu l’exposes. `OPENAI_MODEL` permet de choisir un modèle compatible avec la recherche Web.

La cascade affiche uniquement des trames W/F du récepteur. Si ce canal est indisponible, l’écoute continue. Les tests locaux vérifient le rendu de ces trames et la fermeture des deux canaux au STOP. Le fonctionnement sur iOS 6 reste à vérifier sur le 4S.
