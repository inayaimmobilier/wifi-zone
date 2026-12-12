# Mon Wi-Fi sur iPhone

L'application iPhone est la même « coquille » que sur Android : elle ouvre `https://smartconnection.app/client/`.
Les écrans viennent toujours du serveur. Une amélioration de Mon Wi-Fi arrive donc sur iPhone sans nouvelle
version sur l'App Store. Il ne faut en publier une nouvelle que si la coquille elle-même change (icône, nom, réglages).

- **Projet Xcode :** `mobile-client/ios/App` (Capacitor 7, Swift Package Manager, iOS 14 minimum).
- **Identifiant :** `com.wavewifi.monwifi`. C'est le même que sur Android ; il doit être libre sur l'App Store.
- **Fabrication :** sur un Mac de GitHub, gratuit puisque le dépôt est public (fichier `.github/workflows/ios-monwifi.yml`).
  Aucun Mac n'est nécessaire chez toi.

## Ce qu'il te faut (une seule fois)

1. **Un compte développeur Apple :** <https://developer.apple.com/programs/>, 99 USD par an.
   - Pour une entreprise, Apple demande un numéro D-U-N-S, gratuit, à obtenir avant l'inscription.
   - Sinon, inscris-toi en tant que particulier, à ton nom.
2. **L'application dans App Store Connect :** <https://appstoreconnect.apple.com>, puis Apps → « + » → Nouvelle app.
   - Plateforme : iOS.
   - Nom : « Mon Wi-Fi », ou « Mon Wi-Fi – Smart Connection » si le nom est déjà pris.
   - Langue : français.
   - Identifiant de lot : `com.wavewifi.monwifi`. Crée-le d'abord dans developer.apple.com → Identifiers s'il n'apparaît pas dans la liste.
   - SKU : `monwifi`.
3. **Une clé API App Store Connect :** Utilisateurs et accès → Intégrations → Clés API d'équipe → « + ».
   - Rôle : **Admin**. Il faut ce rôle pour que GitHub crée tout seul le certificat de signature.
   - Note l'**identifiant de la clé** et l'**identifiant de l'émetteur**.
   - Télécharge le fichier `AuthKey_XXXX.p8`. Apple ne le donne **qu'une seule fois** : garde-le en lieu sûr.
4. **Quatre secrets dans GitHub :** dépôt → Settings → Secrets and variables → Actions → New repository secret.
   - `APPLE_TEAM_ID` : ton identifiant d'équipe (developer.apple.com → Membership, 10 caractères).
   - `ASC_KEY_ID` : l'identifiant de la clé.
   - `ASC_ISSUER_ID` : l'identifiant de l'émetteur.
   - `ASC_KEY_P8_BASE64` : le contenu du fichier `.p8` encodé en base64. Dans PowerShell :
     `[Convert]::ToBase64String([IO.File]::ReadAllBytes("C:\chemin\AuthKey_XXXX.p8")) | Set-Clipboard`,
     puis colle le résultat.

   Ces secrets restent chez GitHub : ne les envoie à personne, ni par message ni dans une discussion.

## Envoyer une version sur TestFlight puis sur l'App Store

1. GitHub → onglet **Actions** → « Mon Wi-Fi iPhone » → **Run workflow** → coche « Signer et envoyer sur TestFlight » → Run.
2. Environ 15 minutes plus tard, la version apparaît dans App Store Connect → TestFlight.
   - Ajoute-toi comme testeur pour l'installer sur un iPhone avec l'application TestFlight.
3. Pour la publier sur l'App Store, va dans App Store Connect → ton app → version 1.0 :
   - captures d'écran iPhone (6,7" et 6,5") ;
   - description, mots-clés, catégorie « Utilitaires » ;
   - adresse du support : `https://smartconnection.app` ;
   - **règles de confidentialité** (une page web à fournir) ;
   - choisis la version envoyée, puis « Soumettre pour vérification ».
4. **Pour la vérification Apple :** donne aux vérificateurs un code d'essai valable et explique que l'application sert à suivre
   et acheter du temps Wi-Fi sur les zones Smart Connection. Apple refuse parfois les applications qui ne sont qu'un site web :
   insiste sur ce qu'elle apporte (suivi du temps restant, codes gardés, recharge, messagerie avec le gérant).

## Limites connues sur iPhone

- **La fenêtre Wi-Fi de l'iPhone** (portail captif) n'ouvre ni Safari ni d'autres applications. Le client la quitte avec
  « Annuler » puis « Utiliser sans Internet » : le Wi-Fi reste connecté.
- **Sans forfait,** l'iPhone peut passer par les données mobiles au lieu du Wi-Fi s'il juge que le Wi-Fi n'a pas internet
  (réglage « Assistance Wi-Fi »). Sur Android, l'application force le passage par le Wi-Fi de la zone ; iOS ne le permet pas.
- **Pas de mise à jour par fichier** comme l'APK Android : les nouvelles versions de la coquille passent par l'App Store.
