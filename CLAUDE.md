# Agrégateur d'événements — Fontainebleau

Application web statique qui collecte automatiquement les événements autour de Fontainebleau
(**deux cercles** depuis le 05/10 : toutes les communes à moins de 15 km, puis jusqu'à 20 km —
`MAX_RADIUS_KM` — seulement les villes de plus de 4 000 habitants et les grands sites, Vaux-le-Vicomte,
Blandy et Courances ; Montereau exclue. Table `COMMUNE_TABLE` et `inZone()` dans `scripts/fetch-events.js`) et les affiche sur une carte
et un calendrier. Cinq sources : Gemini, DATAtourisme, OpenAgenda, les sites des organisateurs et Fnac Spectacles.

## À lire en premier

**[Events-calendar-DesignTechdoc.md](Events-calendar-DesignTechdoc.md) fait autorité.** Il contient
l'architecture, le schéma de données, le journal des décisions, les risques et la roadmap
priorisée. Consulte-le avant toute modification, et **mets-le à jour dans le même commit que le
code** — journal des décisions (§7) et roadmap (§9). Le doc a déjà dérivé du code par le passé.

## Structure

| Fichier | Rôle |
|---|---|
| `scripts/fetch-events.js` | Pipeline de collecte : scans Gemini + DATAtourisme → validation → fusion → géocodage → vérification des URL |
| `scripts/datatourisme.js` | Bibliothèque partagée DATAtourisme (téléchargement, parsing, correspondance) — utilisée par le pipeline **et** par la sonde |
| `scripts/openagenda.js` | Troisième source : OpenAgenda via le portail Île-de-France. Sans clé, filtrage côté serveur. Les agendas emploi sont exclus par éditeur |
| `scripts/francebillet.js` | **Cinquième source** (item 83e, §3.AA) : flux produit Awin de Fnac Spectacles, catalogue national lu en flux, gardé dans la zone. Chaque date porte le lien de la page Fnac (`url`) et le lien d'affilié (`ticketUrl`, accepté seulement au format Awin exact), qui devient le bouton « Billets » via `feeds` dans `affiliates.json`. Clé dans le secret `AWIN_FEED_URL`, jamais affichée ; sans lui, source sautée |
| `scripts/feedback.js` | Lecture du formulaire de signalement (CSV publié). Seul le masquage est automatique ; tout le reste part en relecture humaine |
| `scripts/translate.js` | Descriptions anglaises. Appel Gemini **non grounded**, cache par hash du texte français |
| `scripts/translate-data.js` | Utilitaire hors bande : traduit les descriptions de `data.json` sans lancer de scan (`--sample` pour relire avant publication) |
| `scripts/domain-age.js` | Âge du domaine des liens (item 92b, RDAP via l'annuaire IANA, sans clé) : une fiche **Gemini seule** dont le domaine a moins de 120 jours (`YOUNG_DOMAIN_DAYS`) n'est pas publiée, elle est listée dans le rapport. `DOMAIN_AGE=0` pour désactiver |
| `scripts/concerts.js` | Règle des concerts (24/11, §7) : salles et grands lieux toujours ; bars seulement pour un concert ponctuel annoncé par une source lue ; jamais les soirées récurrentes (3 dates en 30 jours hors grands lieux), karaoké, blind test, scène ouverte, soirée DJ sans nom. Candlelight seulement si l'office l'annonce. Appliquée après le géocodage, fiches listées au rapport (« 🎸 ») |
| `domain-age-cache.json` | **Généré et commité.** Date de création par domaine, gardée à vie (une requête par domaine) ; échec retenté après 7 jours |
| `translate-cache.json` | **Généré et commité.** Cache de traduction — sans lui, chaque run CI retraduirait tout |
| `overrides.json` | **Édité à la main, jamais généré.** Corrections durables, appliquées à chaque run et clées par id d'événement |
| `venues.json` | **Édité à la main.** Coordonnées exactes des lieux récurrents, consultées avant la BAN — qui ne connaît que des adresses, pas des noms de salles |
| `affiliates.json` | **Édité à la main.** Offres partenaires (affiliation, §3.AA) : un bouton « Réserver » à côté du lien de l'organisateur, si le lieu **et** le tarif correspondent, jamais sur une fiche Gemini seule. Une offre est inactive tant que son lien d'affilié n'est pas collé. Les `places` (§3.AA, 83c) sont l'autre sorte : billet d'un monument dans un bloc « À visiter », sans événement, borné par la saison et les fermetures |
| `scripts/affiliates.js` | Calcule le champ `booking` (dérivé dans `serializeEvent()`, comme `pageUrl`). `node scripts/affiliates.js` = aperçu, `--write` = appliquer à `data.json` sans scan |
| `scripts/generate-pages.js` | Pages statiques indexables (§3.X) : une fiche par événement, une page par commune, `sitemap.xml`. N'écrit **jamais** `data.json` ; dans `index.html`, seulement le bloc entre les marqueurs `home-picks`. Une fiche fondue dans une autre redirige vers elle (`absorbedBy()`, balises `fl-event` / `fl-redirect`, item 106) au lieu d'une 404 ; une fiche masquée dont l'entrée d'`overrides.json` porte un `page` garde son adresse jusqu'à ses dates, avec le constat et les sorties de ces jours-là (`withdrawnPage()`, 25/11) ; une fiche annuelle terminée mène à sa page de saison (`seasonOf()`, 28/12) ; une commune de la zone sans sortie garde sa page (`quietCityPage()`, 28/12) |
| `evenements/`, `que-faire/`, `sorties/`, `ce-week-end/`, `aujourdhui/`, `agenda/`, `sitemap.xml` | **Générés** par `generate-pages.js` à chaque run — ne pas éditer. `sorties/` : pages de saison (marchés de Noël, brame…), la page permanente « Que faire avec des enfants ? » (`en-famille/`, 21/12, item 116q : la carte du jeu en tête, liée depuis « Idées de sortie »), la page permanente des concerts (`concerts/`, item du 24/11, jamais en tuile ni en pastille ; liée depuis « Idées de sortie » de l’accueil), `themes.json` (ids des sorties de chaque thème : le lien « Tous les concerts » des cartes de l’accueil) et les pages de vacances scolaires (dates dans `HOLIDAYS`, à compléter chaque année), jamais supprimées ; `fontainebleau-outdoor-festival/` (28/12, item 117, faits à tenir à jour à la main) ; et `offrir-un-spectacle/` (item 113, `giftPage()`) : les spectacles confirmés après Noël, bouton Fnac là où il existe, jamais choisis par le partenaire. `ce-week-end/` : le week-end qui vient, reconstruit chaque jour. `aujourdhui/` : le jour même **et le lendemain** (masqué), un script montre le bloc de la date du téléphone. `agenda/` : flux `.ics` (§3.Y), en CRLF protégé par `.gitattributes` |
| `scripts/balades.js` | **Écrit à la main** (item 104 bis, §7 du 01/11). Texte des trois fiches balades du chef de projet (à pied, à vélo, en voiture), repris de ses PDF sans rien ajouter, et les liens de paiement Stripe (`PAY`, prix libre ; lien vide = téléchargement gratuit seul, rien sur le paiement) |
| `balades/` | **Généré** par `generate-pages.js` : une page par fiche avec tout le texte des étapes (FR/EN), l'index, et `merci/` (retour de Stripe, `noindex` mais compté). L'encart `guidesPromo()` les annonce sur `/ce-week-end/`, `/aujourdhui/`, les vacances et les communes traversées ; sur l'accueil, le bloc écrit à la main (`.home-guides`) est déplacé dans la liste après le 4ᵉ événement |
| `public/balades/` | PDF français **copiés à la main** (Google Docs du chef de projet), PDF anglais (`*-en.pdf`) **générés** par `scripts/guides-pdf.js`, cartes réduites à 1 200 px et vignettes. Une correction se fait dans le PDF français **et** dans `scripts/balades.js`, le même jour, puis `node scripts/guides-pdf.js` (Edge, poste local) |
| `scripts/foret.js` | **Écrit à la main** (item 107). Les animaux du jeu « Qui suis-je ? » : devinette, trois choix, anecdote, FR/EN ; et les quatre arbres de la page « Quelle est cette feuille ? » du carnet (`LEAVES`, dessins SVG dans `public/foret/img/feuilles/` ; pas dans le jeu web). Faits naturalistes rédigés par Claude, **relus par le chef de projet** (ONF, INPN) avant toute publication ; seulement des espèces de la forêt |
| `scripts/carnet-pdf.js` | Carnet d'explorateur de la forêt (item 107), première version : 13 pages A4 à partir de `scripts/foret.js`, imprimées par Edge en local. Mots mêlés et labyrinthe générés (graine fixe). **Depuis le 02/11, le PDF publié n'en sort plus** : depuis le 03/11, `public/foret/carnet-explorateur-foret.pdf` et `-en.pdf` sont les exports des deux Word du chef de projet (`public/foret/word/Carnet_explorateur_foret_FR.docx` et `_EN.docx`, **dans le dépôt depuis le 19/11**, donc publics comme tout le dépôt ; copie de travail du chef de projet dans `Fiches\CarnetExplorateur-Jeux\Derniere-version-2026-11-19\`). Une retouche du carnet : modifier le Word, réexporter le PDF par Word, commiter **les deux**. Ne pas relancer le script par-dessus ; `--feuilles` imprime seulement la page « Quelle est cette feuille ? » (FR et EN), insérée dans ces PDF le 03/11 Gravures de Ridinger (CC0) dans `public/foret/img/` |
| `scripts/avent.js` | **Écrit à la main** (item 112). Les 24 cases du calendrier de l'Avent : devinettes reprises de `scripts/foret.js`, textes « en hiver », pic vert et lièvre (faits relus par le chef de projet avant publication, comme `foret.js`), dessins de Noël des façades |
| `calendrier-de-l-avent/` | **Généré** par `generate-pages.js` : une case par jour du 1er au 24 décembre (date du visiteur), la sortie de Noël du jour tirée de l'agenda ; `?apercu=AAAA-MM-JJ` pour essayer |
| `foret/` | **Généré** par `generate-pages.js` : le mini-jeu des animaux de la forêt pour les 6-11 ans, sans dépendance, construit en `textContent` ; toutes les anecdotes aussi dans la page (indexables, lisibles sans JavaScript) |
| `sources.json` | **Édité à la main.** Registre des sites d'organisateurs lus directement (§3.Z) : type de lecteur, URL, raison d'une désactivation ; `exclude` écarte des titres, `keep` ne garde que ceux qui correspondent (paroisses : seulement Noël) |
| `scripts/sources.js` | Lecture directe des sites des organisateurs (sans grounding, `robots.txt` respecté) : **quatrième source publiée** depuis le 24/09 (§3.Z2). Dont l'agenda de la CC Moret Seine & Loing (lecteur `ccmsl`, villages du Loing et de la confluence). Une confirmation par un site ne change jamais les dates |
| `scripts/check-grounding.js` | Diagnostic en lecture seule : fait tourner les 5 vrais scans sans rien publier (dont `villages` : une question par secteur de villages, `VILLAGE_AREAS` ; **ce scan ne publie jamais seul**, il reconfirme seulement, `confirmOnly`). Workflow `grounding-check.yml`, un clic dans Actions. Les scans Gemini sont **en deux temps** (questions courtes cherchées, puis mise en JSON sans recherche) ; une question sans recherche est écartée (`ALLOW_UNGROUNDED=1` pour lever) |
| `scripts/snapshot-city-feed.js` | **En sommeil depuis le 23/11** : la Ville a ouvert son pare-feu le 21/11 (item 72c), le flux est lu directement à chaque scan. Servait à copier le flux RSS de la Ville depuis le poste du chef de projet (item 101), tous les 15 jours, lancé par Claude en séance (pas de tâche planifiée, choix du 03/11), dans un clone réservé (`%LOCALAPPDATA%FontainebleauLiveobot-repo`), commit et push. La tâche planifiée Windows « FontainebleauLive - Agenda Ville » (`scripts/install-city-robot.ps1`) était restée active : **désactivée le 06/12**. Journal : `%LOCALAPPDATA%FontainebleauLiveobot.log` |
| `city-feed-snapshot.json` | **Généré par le robot local, commité.** Copie du flux de la Ville ; le lecteur `city-rss` s'en sert quand la lecture directe échoue, tant qu'elle a ≤ 35 jours |
| `scripts/check-city-feed.js` | **Plus de contrôle manuel depuis le 02/12** : chaque scan lit le flux de la Ville, et le rapport liste en « 🎭 » les spectacles du Théâtre municipal trouvés par Gemini seul et absents de la saison de la Ville (à masquer après vérification). Le script reste en lecture seule pour un contrôle ponctuel : fiches Gemini de Fontainebleau contre le flux de la Ville |
| `scripts/compare-models.js` | Comparatif en lecture seule (item 39) : mise en forme des scans, sites et fiches de l'office passés à deux modèles, dates comparées. Workflow `models-compare.yml`, un clic dans Actions. Décide `GEMINI_LITE_MODEL` |
| `scripts/compare-sources.js` | Comparatif hebdomadaire en mode observation : part des événements retrouvés par des sources légitimes (critère de sortie du grounding, ≥ 90 %) |
| `scripts/probe-francebillet.js` | Sonde du flux Fnac Spectacles (Awin, item 83d), lecture seule. Clé dans `AWIN_FEED_URL`, jamais affichée ; flux national (~500 Mo) lu en flux ; rapport dans `reports/` (`REUSE_SNAPSHOT=1` pour relire sans retélécharger) |
| `sources-cache.json` | **Généré et commité.** Fiches de l'office de tourisme complétées par Gemini (sans grounding), par URL + empreinte du texte |
| `scripts/dedupe-judge.js` | Doublons « frères » (§3.W2) : paires repérées sur les mots distinctifs, jugées par Gemini **sans grounding** |
| `dedupe-cache.json` | **Généré et commité.** Verdicts des doublons jugés, par paire d'ids — sans lui, chaque scan reposerait les mêmes questions |
| `nos-sources/` | **Généré.** Comment l'agenda est collecté et vérifié (item 79), avec les compteurs du jour. Chaque phrase doit rester vraie pour `fetch-events.js` |
| `publier/` | **Généré.** Brouillons de posts pour les groupes Facebook locaux, par commune. Page privée : `noindex`, hors plan du site, jamais liée |
| `professionnels/` | **Généré** (`proPage()`, item 114, §3.AC). Test de demande : ce qui est gratuit et ce qui est « en préparation » pour mairies, commerçants, hébergeurs, organisateurs ; bouton « Ça m'intéresse » par courriel, compté `pro-contact/…`. Rien n'y est vendu ni chiffré : une ligne ne passe de « en préparation » à l'offre qu'une fois construite |
| `Live-Collection-GDD.md` | **Écrit à la main.** Game design document de Fontainebleau Live Collection (ex-Bleau Quest) (item 116) : jeu de collection géolocalisé, solo, couches (lieux, événements, quêtes, « 5 Must Climb »), benchmark, garde-fous, jalons. Le doc de conception reste l'autorité pour la technique et les règles de confiance |
| `scripts/live-collection.js` | **Écrit à la main** (item 116d). Contenu du jeu Fontainebleau Live Collection : les 40 lieux du M1 (texte et question FR/EN, sources avec lien, état `check` : sources recoupées, question vérifiée sur place, relu par le chef de projet), les sept séries, les cinq fils de l'histoire, les Invaders. Jamais un fait sans source. `node scripts/live-collection.js` liste ce qui reste avant publication ; la maquette le lit |
| `scripts/live-collection-group.js` | **Écrit à la main** (item 116o, 23/11). Partie de groupe sans serveur, injectée dans le client de `/jeu/` : code `FLC-GRP-…`, lien d'invitation `?partie=`, étapes dans l'ordre et chronomètre, résultat envoyé en lien `?resultat=` qui remplit le classement de l'organisateur. Rien n'est envoyé par le jeu lui-même |
| `scripts/live-collection-page.js` | Page du jeu **`/jeu/`** (item 116e), appelée par `generate-pages.js` : contenu de `live-collection.js`, sorties confirmées de `data.json`, Leaflet de `vendor/`. **En ligne depuis le 23/11** (décision du chef de projet) : indexée, dans le plan du site, carte « Jouer » sur l'accueil (sous les tuiles de saison) et sur les pages générées (`gamePromo()`, avec la carte du jeu des animaux) ; « bêta » dans le profil. Position comparée sur le téléphone, jamais envoyée ; progression en `localStorage` et code de sauvegarde |
| `jeu/` | **Généré** par `generate-pages.js` (`live-collection-page.js`), chaque jour : la page et `manifest.json` (le jeu s'installe sur l'écran d'accueil comme une application à part, icônes `public/assets/img/brand/Icon-FLC-*.png`). Dans la liste des dossiers des deux workflows (`daily-check.yml`, `pages.yml`). `version.json` : empreinte du code du jeu et date de son dernier changement, affichée dans le profil (« Version du … », 26/11) |
| `scripts/live-collection-mock.js` | Maquette M0 de Fontainebleau Live Collection (116a), **poste local** : `reports/live-collection/maquette.html` (jamais commité), **servie sur `http://localhost:8517/`** par le script (OSM refuse les tuiles en `file://`), `--file` pour l'écrire seulement. Parcours d'entrée, couches, événements en direct et de Noël tirés de `data.json` (sources lues seulement), lieux à positions OSM. Textes, barème et boutique provisoires : rien n'est à publier tel quel. Icônes dans `scripts/live-collection-icons.js` (trait, style du site ; pixel art écarté le 21/11), avatars dessinés et cadres du pack collectionneur dans `scripts/live-collection-avatars.js` ; `?onglet=dex` ouvre un onglet pour une capture |
| `scripts/carousel.js` | Carrousel du jeudi (item 115, §3.AC) : le week-end qui vient en images 1080×1350 (`--story` 1080×1920) et légende. En local (Edge), dans `reports/carrousel/` (jamais commité), avec l'aperçu. `--publier` (workflow `carousel.yml`, Chrome) : images JPEG et `post.json` dans `carrousel/<samedi>/`, texte de l'issue d'aperçu. Seulement des fiches confirmées par une source lue ; `PICK=id,id` pour choisir. **La règle de sélection vit dans `generate-pages.js`** (`carouselPicks`, item 115 bis) : les mêmes cartes ouvrent `/ce-week-end/`, les pages de vacances et de saison |
| `scripts/publish-social.js` | Publication du carrousel sur Instagram et sur la page Facebook par l'API officielle de Meta (item 115 d, 06/12), lancée par `carousel.yml` le mercredi soir (depuis le 10/12). Jeton de la page dans le secret `META_PAGE_TOKEN` (n'expire pas, jamais affiché) ; identifiants de la page et du compte Instagram dans le workflow. `--essai` envoie les images sans rien publier |
| `scripts/social-stats.js` | Abonnés et derniers posts de Facebook et d’Instagram, déposés chaque jour par `reseaux.yml` dans le tableau de bord privé du chef de projet (« Dashboard Apps Hugo », 01/01/2027). Lecture seule chez Meta. **Aucun chiffre d’audience dans le dépôt ni dans les journaux** : les deux sont publics |
| `posts/<date>/` | Posts à date fixe (Noël, bonne année), **écrits à la main** : une image JPEG et `post.json`. Publiés sur Instagram et Facebook le jour dit par `posts-programmes.yml` ; l'issue « Post du <date> » garde la trace, dossier supprimé = annulé |
| `carrousel/` | **Généré** par `carousel.js --publier` (workflow `carousel.yml`) : les images JPEG et `post.json` du carrousel de chaque week-end, servies par le site parce que l'API d'Instagram lit les images à une adresse publique. Quatre semaines gardées |
| `widget/` | **Écrit à la main.** `widget/` = l'encart pour iframe partenaire (lit `data.json`), `widget/integrer/` = la page qui donne le code (§3.Y) |
| `vendor/` | Leaflet et FullCalendar, copies exactes des fichiers CDN (empreintes SRI dans `index.html`, `-text` dans `.gitattributes`). Ne pas éditer |
| `conditions-de-vente/` | **Écrit à la main** (item 116o, 23/11). Conditions de la boutique du jeu : soutien à prix libre (badge Mécène et pack d'avatars, le pack aussi sans payer : rien n'est vendu à prix fixe) et sessions de groupe sur réservation. Chaque phrase doit rester vraie pour `SHOP` (`scripts/live-collection.js`) |
| `mentions-legales/` | **Écrit à la main** (item 93). Mentions légales (LCEN) et confidentialité, liées depuis tous les pieds de page. Chaque phrase doit rester vraie : un nouveau tiers (script, tuiles, formulaire) ou un nouveau programme partenaire s'y ajoute le jour même |
| `404.html` | **Écrit à la main.** Servi par GitHub Pages pour toute adresse absente, notamment les fiches d'événements terminés |
| `index.html` | Frontend complet (HTML + CSS + JS dans un seul fichier), Leaflet + FullCalendar. **Écrit à la main, sauf deux blocs** : les suggestions sous la carte, entre `<!-- home-picks:start -->` et `<!-- home-picks:end -->` (item 86), et depuis le 20/11 les tuiles de saison sous le bandeau (marchés de Noël, idées de cadeaux, Avent…), entre `<!-- home-seasons:start -->` et `<!-- home-seasons:end -->` ; tous deux réécrits par `generate-pages.js` — ne pas éditer entre les marqueurs ni les supprimer. Le texte « Fontainebleau et ses environs » (`homeAbout1`/`homeAbout2`) doit rester vrai pour le pipeline |
| `data.json` | **Généré.** Source de vérité des événements — ne jamais éditer à la main |
| `manifest.json` / `sw.js` | PWA (installable, hors ligne). Le service worker est **réseau d’abord** : jamais de cache servi en priorité, sauf les tuiles OpenStreetMap du jeu (cache `fl-tiles`, 14 jours, 2 500 tuiles au plus, 25/11) |
| `CNAME` | Domaine perso `fontainebleaulive.fr` servi par GitHub Pages |
| `og-image.png` | Visuel de marque (1200×630) pour les aperçus de lien, composé depuis `BackgroundDeco-FL-v1.png` |
| `favicon.ico` | Favicon 16/32/48 à la racine — celui que Google Search et les robots demandent directement |
| `geocode-cache.json` | **Généré.** Cache de géocodage BAN |
| `dead-urls.json` | **Généré et commité.** Liens morts (404/410, domaine inexistant) déjà vérifiés, oubliés après 14 jours (`DEAD_URL_TTL_DAYS`, item 31) : un lien que Gemini repropose est écarté sans requête |
| `.github/workflows/` | `daily-check.yml` (collecte), `translate.yml` (traduction à la demande), `grounding-check.yml` (diagnostic de la recherche, lecture seule), `carousel.yml` (« Carrousel du week-end » : fabriqué le mercredi matin avec une issue d'aperçu, label `carrousel` ; publié le mercredi soir sauf si l'issue a été fermée ; créneaux de rattrapage), `reseaux.yml` (chiffres des réseaux vers le tableau de bord privé) |

`app.js` et `style.css` sont des reliquats vides : tout le frontend vit dans `index.html`.

`overrides.json`, `venues.json` et `affiliates.json` sont les **seuls** fichiers de données modifiables à la main. `data.json` est
régénéré à chaque scan : toute correction faite directement dedans est perdue au run suivant.

## Contraintes à respecter

- **Zéro dépendance** dans `scripts/` : bibliothèque standard Node uniquement (`fs`, `path`,
  `crypto`, `fetch` global). Node ≥ 18 requis, les workflows utilisent Node 22.
- **Pas de build** : `index.html` est servi tel quel par GitHub Pages. Leaflet et FullCalendar
  sont servis depuis `vendor/` (29/09 : un CDN lent laissait une page blanche sur Android) ; le
  seul tiers chargé est GoatCounter si `ANALYTICS.code` est renseigné.
  Décision du 21/09 : **pas de CDN de polices ni de fournisseur de tuiles tiers.**
- **Sécurité du frontend** : tout contenu venant du LLM ou du web est hostile. Passe les textes
  par `escapeHtml()` et les liens par `safeUrl()` (schémas `http(s)` uniquement). Ne jamais
  injecter de champ de `data.json` via `innerHTML` sans échappement.
- **Fins de ligne CRLF** sur les fichiers existants — les préserver lors des éditions.
- **Langue** : interface bilingue FR/EN (dictionnaire `STRINGS` dans `index.html` ; pour `/ce-week-end/` et
  `/sorties/`, attributs `data-en` écrits par `generate-pages.js`, jamais sur la liste des événements), dates en
  `Europe/Paris`. Côté données, **seule la `description` est traduite** (`descriptionEn`) : les
  titres, horaires, tarifs et noms de lieux restent en français pour rester reconnaissables sur
  une affiche ou un guichet. Les commentaires de code sont en anglais, sauf dans les workflows.
- **`data.json` accepte deux formes** : l'objet `{ schemaVersion, generatedAt, windowEnd, events }`
  et le tableau nu hérité de la v1. Les deux lecteurs (script et frontend) doivent continuer à
  gérer les deux.

## Commandes

```bash
# Essai local sans rien écrire (fait de vrais appels Gemini, donc facturés)
GEMINI_API_KEY=… DRY_RUN=1 node scripts/fetch-events.js

# Forcer un scan malgré la cadence de 60 h
GEMINI_API_KEY=… FORCE_RUN=1 node scripts/fetch-events.js

# Le pipeline principal importe aussi DATAtourisme, OpenAgenda, les sites des organisateurs et
# Fnac Spectacles (secret AWIN_FEED_URL) ; DATATOURISME=0, OPENAGENDA=0, SITES=0, FRANCEBILLET=0
# pour les désactiver. FRANCEBILLET_FILE=reports/francebillet-feed.csv.gz lit le flux de la sonde
GEMINI_API_KEY=… DATATOURISME=0 OPENAGENDA=0 DRY_RUN=1 node scripts/fetch-events.js

# Lecture du formulaire de signalement. Sans FEEDBACK_CSV_URL, la fonctionnalité est simplement
# inactive. L'URL vit dans le secret GitHub du même nom, jamais dans le dépôt : une réponse peut
# contenir le contact facultatif du visiteur.
FEEDBACK_CSV_URL=… GEMINI_API_KEY=… DRY_RUN=1 node scripts/fetch-events.js

# Relire quelques traductions AVANT quoi que ce soit (rien n’est écrit, coût marginal).
# Le pipeline publie sans relecture humaine : vérifier la formulation une fois, ici, coûte
# moins cher que de la découvrir sur 171 cartes en ligne.
GEMINI_API_KEY=… node scripts/translate-data.js --sample 8

# Remplir data.json maintenant, sans attendre le prochain scan (~7 000 tokens, pas de grounding).
# Remplit aussi translate-cache.json : le scan suivant ne repaiera rien. Commiter les DEUX.
GEMINI_API_KEY=… node scripts/translate-data.js --write

# Comparatif des sources légitimes, sans rien publier. Sans GEMINI_API_KEY, les sites lus par
# Gemini sont sautés (le reste tourne). REUSE_SNAPSHOT=1 recompare sans rien retélécharger.
GEMINI_API_KEY=… node scripts/compare-sources.js

# Régénérer les pages statiques à partir de data.json (gratuit, aucun appel réseau)
node scripts/generate-pages.js

# Désactiver la traduction sur un run
TRANSLATE=0 GEMINI_API_KEY=… node scripts/fetch-events.js
```

## Cadence et coûts

Le workflow se déclenche chaque jour mais le script ne scanne réellement que si `data.json` a plus
de 60 h (`MIN_RUN_INTERVAL_HOURS`), soit **un scan tous les ~3 jours**. Depuis le 03/11 (item 39),
les **questions à Gemini** (scans cherchés, l'essentiel du coût) ne tournent qu'**une fois par semaine**
(`GEMINI_EVERY_DAYS`), et une page d'organisateur inchangée n'est pas renvoyée au modèle (cache
`pages` de `sources-cache.json`). Un déclenchement manuel force le scan, **mais pas Gemini** : case
« gemini » du workflow pour cela. Chaque scan consomme des tokens Gemini facturés : ne pas lancer de run réel sans
raison.

## Ce qui n'est pas automatisé

Les runs publient directement sur `main`, sans relecture humaine. La confiance dans les données
est le produit : une date fausse coûte plus cher qu'un événement manquant. La validation, la
vérification des URL et les contrôles de cohérence sont des fonctionnalités de premier plan, pas
du polish — voir §5 du doc de conception.
