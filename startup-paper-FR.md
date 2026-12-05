# IntakeQC — Un assistant Web axé sur la confidentialité pour les courtiers d'assurance du Québec

### Essai de projet entrepreneurial

*Titre de travail. Le produit est une application Web fonctionnelle (première version, décembre 2026), présentement en essai terrain auprès d'une courtière d'assurance en exercice à Montréal.*

---

## Résumé

Les courtiers et agents d'assurance du Québec consacrent une grande partie de leur journée de travail à une tâche qui n'apporte aucune valeur à leurs clients : recueillir les renseignements des clients à partir de documents, puis les saisir de nouveau, à la main, dans les systèmes de tarification des assureurs. IntakeQC est un assistant accessible par navigateur qui automatise la moitié « collecte et vérification » de ce travail — lecture du permis de conduire par reconnaissance optique de caractères à partir d'une photo, décodage du numéro d'identification du véhicule (NIV), caractéristiques des propriétés tirées des rôles d'évaluation officiels, recherche d'adresse par code postal et estimation du coût d'assurance automobile fondée sur des données publiques — puis exporte des fichiers propres et structurés, prêts à être saisis dans le portail de n'importe quel assureur. Son choix de conception déterminant est la localité radicale des données : l'application est une page Web statique, sans serveur et sans comptes; toutes les données des clients restent dans le navigateur de l'utilisateur, et les bases de référence (les 1 105 municipalités du Québec, 2,59 millions de propriétés évaluées et 5,31 millions d'adresses postales) sont stockées sur l'appareil et interrogées hors ligne. Dans une province régie par la Loi 25, l'un des régimes de protection des renseignements personnels les plus stricts en Amérique du Nord, « les données de vos clients ne quittent jamais votre ordinateur » n'est pas une fonctionnalité — c'est le produit.

## 1. Le problème

Une soumission d'assurance automobile ou habitation commence bien avant la tarification. Le courtier doit rassembler les renseignements du permis de conduire du client, l'identification du véhicule, les caractéristiques de la propriété (année de construction, superficie, nombre de logements, valeurs évaluées) et une douzaine d'autres faits, puis les saisir — à la main, champ par champ — dans le système propre à chaque assureur. L'information arrive éparpillée : une photo de permis, un NIV sur un certificat d'immatriculation, une propriété que le client décrit de mémoire. Les données sur les propriétés sont particulièrement fastidieuses à vérifier, car les rôles d'évaluation municipaux du Québec sont publics, mais pratiquement inaccessibles : il n'existe aucune recherche provinciale par adresse, et chaque municipalité publie son propre fichier de données volumineux.

Les conséquences se mesurent en nature, sinon encore dans nos propres statistiques : du temps de courtier absorbé par la transcription, des erreurs introduites par la copie manuelle (un seul chiffre erroné dans un numéro de permis modifie une date de naissance), et aucun moyen rapide de vérifier l'ordre de grandeur du coût d'assurance d'un véhicule avant de lancer des soumissions complètes.

## 2. Le produit

IntakeQC organise la collecte en quatre espaces de travail — Conducteurs, Véhicules, Propriétés et Évaluation auto :

- **Collecte des conducteurs.** Une photo du recto d'un permis de conduire du Québec est lue par ROC directement sur l'appareil (français/anglais). Le numéro de permis encode lui-même le code du nom du titulaire et sa date de naissance; l'outil le décode et le compare au texte imprimé, ce qui permet de détecter automatiquement les erreurs de lecture et de transcription.
- **Collecte des véhicules.** Le NIV est décodé à l'aide de la base vPIC de la NHTSA, avec un analyseur structurel de repli pour les véhicules que vPIC ne couvre pas (certains véhicules importés de fabrication européenne).
- **Recherche de propriétés.** L'adresse du client est appariée à un index, stocké localement, des rôles d'évaluation officiels du Québec — les 1 105 municipalités. Un résultat positif retourne l'année de construction, les superficies du bâtiment et du terrain, le nombre d'étages, le nombre de logements (y compris pour l'ensemble de l'immeuble), le matricule cadastral et les valeurs évaluées du terrain, du bâtiment et le total. Un champ de code postal fonctionne en sens inverse : on saisit un code et on choisit l'adresse dans le référentiel officiel des adresses (5,31 millions d'adresses). Les correspondances ambiguës sont proposées comme candidates; l'outil ne « corrige » jamais une adresse en silence.
- **Évaluation auto.** Chaque véhicule est apparié à l'ensemble de données *How Cars Measure Up* du Bureau d'assurance du Canada (5 836 variantes de modèles) — la face publique du système de tarification CLEAR que les assureurs eux-mêmes utilisent — puis combiné aux statistiques du Groupement des assureurs automobiles (GAA) selon la tranche d'âge du conducteur et la région, afin de produire une estimation indicative de la prime, avec le détail du calcul affiché.
- **Exportation.** Le tout s'exporte en tableur structuré (quatre feuilles) ou en CSV, en français, en anglais ou en chinois, prêt pour la saisie dans les systèmes des assureurs.

![Flux de travail IntakeQC](workflow.png)

## 3. Technologie et données

L'application repose sur une technologie délibérément sobre, choisie pour la confiance et les coûts :

- **Application Web statique.** HTML/CSS/JavaScript ordinaires, hébergeable sur n'importe quel hébergeur statique (par exemple GitHub Pages) à un coût marginal pratiquement nul. Aucun serveur applicatif, aucun serveur de base de données, aucun compte utilisateur.
- **Paquets de données hors ligne d'abord.** Les données ouvertes gouvernementales (rôles d'évaluation du MAMH; Référentiel québécois des adresses, RQA) sont préassemblées sur un ordinateur en paquets compacts par municipalité, puis importées dans IndexedDB du navigateur. L'importation se fait en continu, paquet par paquet, de sorte qu'un téléphone peut charger l'ensemble des données provinciales (environ 440 Mo décompressés). La construction de l'index des rôles directement dans le navigateur est envisageable — la source autorise les requêtes interdomaines — et figure à la feuille de route; la source des données postales ne l'autorise pas, de sorte qu'elles demeurent un paquet préassemblé.
- **Données de référence publiées.** Les indices de risque des véhicules proviennent du BAC; les moyennes de marché, du GAA; les classements de vols, d'Équité Association. Les données d'évaluation sont livrées avec l'application sous forme d'un seul fichier JSON versionné, actualisé chaque année.
- **Confidentialité par l'architecture.** Puisqu'il n'y a pas de serveur, il n'y a rien à pirater, à contraindre ou à mal configurer. Les dossiers des clients n'existent que dans le stockage du navigateur de l'utilisateur; le numéro de permis est même exclu des instantanés locaux de l'application. C'est une réponse structurelle aux obligations de la Loi 25, là où les concurrents infonuagiques doivent répondre par des politiques et des contrats.

![Architecture du système IntakeQC](architecture.png)

## 4. Le marché

Le marché québécois privé de l'assurance automobile et de biens couvre environ cinq millions de véhicules assurés (GAA) et une prime automobile moyenne de 1 067 $ (2025, portion dommages matériels). La distribution passe largement par les courtiers et agents qui produisent des soumissions auprès de plusieurs assureurs — exactement le flux de travail qu'IntakeQC accélère. Le segment d'entrée est celui des cabinets de courtage indépendants et des petites agences du Québec : assez nombreux pour compter, mal desservis par les logiciels d'entreprise, et directement exposés aux coûts de conformité à la Loi 25 qu'un outil sans serveur élimine. La pratique de l'utilisatrice fondatrice — une courtière montréalaise dont la journée est dominée par la saisie manuelle — sert de modèle de conception. Les voies d'expansion comprennent les autres provinces (les données d'évaluation et d'adresses existent partout au Canada, sous des formats différents) et les professions voisines à forte collecte (courtage hypothécaire, services immobiliers).

## 5. Modèle d'affaires

- **Abonnement par poste** (à titre indicatif, de 15 $ à 25 $ CA par utilisateur par mois), incluant les actualisations annuelles des paquets de données (rôles d'évaluation, tableaux de véhicules) qui maintiennent l'outil exact — l'entretien des données est le moteur naturel de la valeur récurrente.
- **Palier gratuit** avec l'ensemble actuel des fonctions pour les agents individuels, afin de semer l'adoption et le bouche-à-oreille dans les cabinets; les paliers payants ajoutent la gestion de dossiers multiples, le partage de gabarits (stockés localement) à l'échelle du cabinet et les mises à jour de données prioritaires.
- **Aucuns frais de transaction et aucune monétisation des données** — la promesse de confidentialité est la marque; vendre des données la détruirait.

L'économie unitaire est inhabituellement favorable : l'hébergement est statique, le soutien constitue le principal coût variable, et la chaîne de données est automatisée, à l'exception d'un petit nombre de tableaux statistiques actualisés chaque année.

## 6. Concurrence et différenciation

Les portails des assureurs ne commencent qu'*après* la collecte; les CRM génériques stockent ce qu'on y tape, mais ne le vérifient pas auprès de sources officielles; les systèmes de gestion de courtage d'entreprise sont tarifés et déployés pour les grandes firmes. L'avantage d'IntakeQC tient à la combinaison de trois éléments : (1) des données officielles propres au Québec, prédigérées en un index hors ligne qu'aucun concurrent n'offre comme actif local; (2) une logique de vérification (décodage du numéro de permis, appariement aux rôles, repli NIV) accumulée à partir de cas réels; et (3) l'architecture de confidentialité sans serveur, qui transforme un fardeau de conformité en argument de vente.

## 7. Feuille de route

1. **Maintenant :** produit fonctionnel en essai terrain; déploiement public sur hébergement statique; interface trilingue (français/anglais/chinois).
2. **Ensuite :** construction de l'index des rôles dans le navigateur; journal des soumissions par dossier, afin d'étalonner les estimations par rapport aux soumissions réelles des assureurs (les facteurs que l'outil consigne déjà — kilométrage, usage, franchises, infractions — attendent cet ensemble de données).
3. **Plus tard :** modèles d'estimation étalonnés par assureur; provinces additionnelles; fonctions d'équipe qui préservent la garantie « local d'abord ».

## 8. Risques

- **Évolution des données sources.** Les formats des fichiers gouvernementaux changent; atténuation par des constructeurs automatisés et des points d'ancrage de régression qui vérifient des dossiers connus après chaque reconstruction.
- **Limites du stockage navigateur.** Les navigateurs mobiles peuvent évincer les ensembles de données locaux volumineux des sites inactifs; atténuation par des consignes d'installation sur l'écran d'accueil et une réimportation sans douleur.
- **Discipline du périmètre.** L'outil prépare et vérifie les données; il ne tarifie ni ne lie de couverture, ce qui le tient à l'écart des conflits avec les systèmes des assureurs et les questions de permis.
- **Attentes quant aux estimations.** Les montants indicatifs sont étiquetés comme tels, avec sources et intervalles affichés; l'étalonnage par rapport aux soumissions consignées est prévu avant toute prétention plus forte.

## 9. Conclusion

IntakeQC part d'une douleur petite et réelle — un courtier qui ressaisit les faits de ses clients toute la journée — et y répond par une idée démodée mais puissante : placer les données publiques de la province sur l'appareil même du professionnel, tout vérifier localement, et ne rien envoyer nulle part. Le résultat est un produit peu coûteux à exploiter, facile à croire sur parole, et précisément ajusté au paysage québécois des données et de la vie privée. Cet ajustement, c'est l'entreprise.

---

*Sources : Groupement des assureurs automobiles (GAA), Plan statistique automobile 2025; Bureau d'assurance du Canada, How Cars Measure Up 2026; Équité Association, classement 2025 des vols de véhicules au Québec; ministère des Affaires municipales et de l'Habitation (MAMH), rôles d'évaluation foncière; Référentiel québécois des adresses (RQA).*
