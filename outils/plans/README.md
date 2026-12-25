# Plans de secteurs publiés en image

Certaines villes ne publient leurs secteurs scolaires que sous forme d'image (plan
JPEG ou PDF). Ces outils transforment un tel plan en secteurs géographiques, en
quatre étapes :

1. **Calage** (géoréférencement) : relier les pixels du plan aux coordonnées.
2. **Zones** : segmentation des aplats de couleur et vectorisation en polygones.
3. **Validation** : rattachement des zones aux écoles de l'annuaire, vérification et
   ajustement manuel du découpage, secteurs validés.
4. **Publication** : le site lit les secteurs validés comme ceux des autres villes.

Ces outils se lancent à la main, une fois par plan. Le build de la carte ne traite
jamais d'image : il lit le résultat validé, versionné dans `plans/`.

## Pages en ligne

Les pages `calage.html` et `validation.html` sont aussi publiées sur le site, aux
mêmes chemins que dans le dépôt (`outils/plans/`), avec les plans rangés
(`plans/…`, liste dans `plans/index.json`) : `python outils/plans/publier.py site`,
lancé par le build. Tout le monde peut s'en servir ; les fichiers enregistrés
restent sur l'ordinateur de chacun. Seuls les plans rangés dans le dépôt, après
relecture, sont publiés sur la carte. `validation.html` sans `?plan=` liste les
plans disponibles.

## Un dossier par plan

```
plans/<code INSEE>-<ville>/<niveau>-<rentrée>/
  plan.jpg       l'image telle que publiée par la ville
  plan.json      d'où vient le plan : ville, niveaux, rentrée, page, date de récupération
  calage.json    le calage (étape 1)
  zones.geojson  les zones tracées (étape 2), pas encore rattachées aux écoles
  zones.png      les mêmes zones en image (un numéro de zone par pixel du plan)
  ecoles.json    les écoles publiques de la commune et du niveau (annuaire, étape 3)
  validation.json  l'école et le statut de chaque zone (proposés, puis validés)
  zones-corrigees.png  les zones après ajustement manuel (étape 3)
  secteurs.geojson     les secteurs validés, lus par le site (étape 4)
```

## Étape 1 : caler le plan

Installer les dépendances : `pip install -r outils/plans/requirements.txt`.

### Calage automatique

La sectorisation couvre toute la commune : la réunion des aplats colorés a la forme
du contour de la commune. Le script cherche la transformation qui superpose au mieux
le contour (geo.api.gouv.fr) aux aplats :

```
python outils/plans/calage.py auto plans/92012-boulogne-billancourt/maternelle-2024/plan.jpg \
    --commune 92012 -o plans/92012-boulogne-billancourt/maternelle-2024/calage.json --apercu apercu.png
```

Il affiche le recouvrement (part commune du contour et des aplats ; sortie en erreur
sous 0,9) et écrit une image de contrôle avec le contour calé en rouge. Il ne
convient pas quand le plan ne couvre qu'une partie de la commune ou que les secteurs
ne sont pas des aplats colorés : passer alors au calage par points.

### Calage par points (et vérification)

Servir le dépôt (`python -m http.server` à la racine) et ouvrir
<http://localhost:8000/outils/plans/calage.html> :

- ouvrir l'image du plan, et éventuellement reprendre un `calage.json` (le plan
  calé s'affiche alors sur la carte : régler l'opacité pour vérifier) ;
- cliquer un repère net sur l'image (carrefour, pont, angle de parc) puis le même
  repère sur la carte, ou l'inverse ; recommencer pour 4 à 6 repères répartis sur
  tout le plan. Avec un calage déjà connu, un clic sur l'image montre où il tombe
  sur la carte ;
- l'écart de chaque point s'affiche en mètres dès 4 points (en rouge au-delà de
  60 m) : supprimer ou refaire un point aberrant ;
- « Enregistrer calage.json » télécharge le fichier, à ranger dans le dossier du plan.

Avec 3 points ou plus, le calage par points remplace le calage repris.

### Vérifier un calage

```
python outils/plans/calage.py verifier plans/…/calage.json --image plans/…/plan.jpg
python outils/plans/calage.py apercu plans/…/calage.json plans/…/plan.jpg -o apercu.png
```

`verifier` contrôle l'empreinte de l'image, la cohérence de l'affine avec les
points, l'écart de chaque point (60 m au plus), et signale un calage déformé
(échelles des deux axes différentes de plus de 5 %, cisaillement de plus de 3°).

## Étape 2 : tracer les zones

```
python outils/plans/zones.py plans/92012-boulogne-billancourt/maternelle-2024 --apercu zones.png
```

Le script vérifie d'abord le calage, puis écrit `zones.geojson` dans le dossier du
plan : des zones qui pavent toute la commune, sans trou ni chevauchement, chacune
avec son numéro, sa couleur sur le plan, sa surface et un point intérieur en pixels.
L'aperçu montre le plan éclairci, les limites trouvées et le numéro de chaque zone.

Méthode :

1. on garde les pixels de la commune (contour de geo.api.gouv.fr, calé sur l'image) ;
2. on repère les **pictogrammes des écoles** (petites taches sombres de teinte chaude)
   et leurs **étiquettes** (encadrés clairs, tous de la même couleur : c'est la couleur
   présente autour du plus grand nombre de pictogrammes). Pictogrammes et étiquettes sont retirés des aplats, pour
   ne faire ni fausse zone ni décrochement dans les limites ;
3. on « nettoie » le plan : rues, traits, étiquettes et pictogrammes prennent la
   couleur de l'aplat le plus proche, puis un filtre médian efface le bruit de
   compression ;
4. les limites sont les lignes où la couleur change d'un coup : des germes posés au
   cœur des champs de couleur unie s'étendent jusqu'aux lignes de plus fort gradient
   (partage des eaux). Une limite peu marquée par endroits ne laisse donc pas deux
   zones se rejoindre ;
5. deux morceaux voisins de teinte presque égale (aplat posé sur un parc ou coupé
   par une rue) sont fusionnés ; les morceaux de moins de 0,8 % de la commune
   rejoignent le voisin qui les borde, de la teinte la plus proche ;
6. **règles des secteurs scolaires** :
   - pas de zone sans école : une zone sans pictogramme, voisine d'une zone qui en a
     plusieurs, reçoit l'école dont le pictogramme est le plus près d'elle (le
     pictogramme est souvent posé au bord de son secteur) ; sinon elle rejoint un voisin ;
   - une zone qui garde plusieurs écoles est recoupée (un germe par école) si les deux
     côtés ont des teintes nettement différentes ; sinon c'est un secteur commun, marqué
     `a_verifier` ;
   - limites plutôt droites : un filtre majoritaire efface les décrochements étroits ;
7. les limites, arrondies par ces filtres, sont **recalées sur celles du plan** : chaque
   pixel d'aplat prend, parmi les zones à moins de 30 pixels, celle dont il a la couleur.
   Les rues sont peintes comme leur zone : la limite suit donc la rue du côté où le plan
   la met. Sous une étiquette, elle continue en ligne droite ;
8. les zones deviennent des polygones, simplifiés ensemble (les limites communes
   restent communes), découpés au contour exact de la commune et convertis en lon/lat.

Si des pictogrammes sont mal repérés, on peut les donner à la main dans `plan.json` :
`"pictogrammes": [[col, lig], …]` (en pixels de l'image).

On ne classe pas les couleurs sur tout le plan : deux secteurs de teintes voisines
se confondraient, et un même secteur posé sur un parc se couperait en deux. Les
réglages sont en tête de `zones.py` (`REGLAGES`) et recopiés dans `zones.geojson`.
Chaque zone y porte la liste de ses pictogrammes (indices dans `pictogrammes.px`)
et `a_verifier`.

Limites connues : sous une étiquette, le tracé est une supposition (ligne droite) ; deux secteurs voisins de même couleur
ne sont séparés que s'ils ont chacun leur école et une différence de teinte. Un
ajustement manuel du découpage viendra avec la validation (étape 3).

## Étape 3 : rattacher, vérifier, ajuster, valider

```
python outils/plans/rattacher.py ecoles   plans/…   # écoles de la commune → ecoles.json (réseau)
python outils/plans/rattacher.py proposer plans/…   # pictogrammes ↔ écoles → validation.json
```

`ecoles` lit dans l'annuaire de l'éducation les écoles publiques ouvertes de la commune
et du niveau du plan (maternelles et primaires pour un plan maternelle). `proposer`
apparie chaque pictogramme à une école, au plus près (appariement global de distance
minimale, 400 m au plus) : chaque zone reçoit les écoles de ses pictogrammes. À
Boulogne, les 16 pictogrammes trouvent leurs 16 écoles, à 13 à 133 m, et les noms
concordent avec les étiquettes du plan.

Puis, dépôt servi (`python -m http.server` à la racine), ouvrir
<http://localhost:8000/outils/plans/validation.html?plan=plans/92012-boulogne-billancourt/maternelle-2024> :

- le plan (avec les zones en couleur, à masquer) et la carte (zones superposées) ; les
  écoles de l'annuaire en points bleus, en rouge celles qui n'ont pas de zone ;
- à droite, chaque zone avec ses écoles : retirer (×), ajouter (liste, ● = école sans
  zone ; une école n'a qu'un secteur), cocher « Validée » (refusé sans école) ;
- outils d'ajustement du découpage, sur la zone choisie (clic sur le plan, la carte ou
  la liste) :
  - **Fusionner** : cliquer la zone à fondre dans la zone choisie ;
  - **Recouper** : cliquer les points d'un trait qui traverse la zone, puis double-clic
    ou Entrée ; chaque morceau devient une zone, les écoles suivent leur morceau ;
  - **Pinceau** : glisser sur le plan pour donner des pixels à la zone choisie (déplacer
    une limite, effacer un décrochement) ;
  - **Annuler** (ou Ctrl+Z) ;
- un avertissement quand une zone est en plusieurs morceaux (coup de pinceau, fusion de
  deux zones qui ne se touchent pas), dans la liste et sous le résumé ;
- **Enregistrer** télécharge `zones-corrigees.png` et `validation.json`, à ranger dans
  le dossier du plan.

Les corrections portent sur l'image des zones : le pavage reste sans trou ni
chevauchement. Enfin :

```
python outils/plans/secteurs.py plans/…
```

revectorise les zones (comme `zones.py`) et écrit `secteurs.geojson` : un polygone par
secteur, avec les UAI et noms de ses écoles et son statut. Il refuse une zone sans école,
une école dans deux zones ou une image des zones qui ne correspond pas au plan ; il
signale les écoles sans secteur, les zones non validées et celles en plusieurs morceaux (`complet` vaut vrai quand
tout est validé).

## Étape 4 : publier sur le site

Le site lit `secteurs.geojson` au build, sans rien télécharger ni retraiter
(`pipeline/secteurs_ecoles.py`, fonction `construire_plan`). Pour publier une
ville, déclarer ses plans dans `VILLES` avec la clé `plans` (dossiers relatifs
à `plans/`) à la place des jeux open data :

```python
"92-boulogne-billancourt": {
    "dep": "92", "communes": ["Boulogne-Billancourt"], "source": "Ville de Boulogne-Billancourt",
    "licence": "plan publié sur le site de la Ville", "plans": ["92012-boulogne-billancourt/maternelle-2024"],
},
```

- Un plan sans `secteurs.geojson` (pas encore validé) n'est pas publié ; un
  plan dont `complet` est faux est refusé et signalé dans les problèmes du build.
- Les UAI du fichier sont gardés s'ils sont toujours des écoles publiques de
  l'annuaire ; les contrôles du site (rattachement, couverture, cohérence :
  école située dans son secteur à 150 m près) s'appliquent comme pour les
  autres villes.
- Seuls les niveaux des plans rangés sont couverts (`niveaux` dans
  `index.json`) : ailleurs la fiche indique que les secteurs de ce niveau ne
  sont pas disponibles. L'année affichée est celle de la rentrée du plan.
- La fiche porte la mention « tracé d'après le plan de la Ville ; la mairie
  fait foi » ; la page Suivi a une ligne par plan, les pages Sources et Écoles
  le citent avec la page de la Ville.
- Un nouveau plan (rentrée suivante) : nouveau dossier, refaire les étapes
  1 à 3, puis remplacer le dossier dans `plans`.

## Format de calage.json

| Clé | Contenu |
| --- | --- |
| `format` | 1 |
| `image` | `fichier`, `sha256` (empreinte de l'image calée), `largeur`, `hauteur` en pixels |
| `projection` | `EPSG:3857` (Web Mercator) |
| `methode` | `auto` (contour de la commune) ou `points` |
| `affine` | `[a, b, c, d, e, f]` : `x = a·col + b·lig + c`, `y = d·col + e·lig + f`, en mètres Web Mercator ; `col`, `lig` en pixels depuis le coin haut-gauche |
| `points` | paires `{nom, col, lig, lon, lat}` (vides en calage automatique) |
| `commune`, `recouvrement`, `contour` | code INSEE ; en calage automatique, recouvrement obtenu et contour utilisé |
| `controle` | recalculé à chaque enregistrement : mètres par pixel au sol, rotation, rapport des axes, cisaillement, erreurs des points, coins de l'image en lon/lat |

Pourquoi une affine en Web Mercator : ces plans sont presque toujours exportés d'un
SIG sur un fond de carte web (Esri, OSM, IGN), donc dans cette projection, où une
transformation affine (échelle, rotation, translation, légère déformation) est
exacte. Un plan scanné ou redessiné à la main ne l'est pas : l'écart des points le
montre.

## Tests

`python tests/verifier_plans.py` (calculs, zones d'un plan fabriqué, fichiers des plans ;
avec `--reseau`, calage et zones refaits avec le contour de geo.api.gouv.fr et comparés
aux fichiers rangés) ;
`python tests/verifier_plans.py --navigateur` ajoute un test des pages de calage et de
validation dans Chromium (Playwright) : recoupe de la zone à deux écoles, fusion annulée,
pinceau, écoles, validation, enregistrement relu par `secteurs.py`. Avec `--reseau`, les
écoles sont aussi relues dans l'annuaire et comparées à `ecoles.json`. Le workflow « Outils des plans image » les lance à
chaque modification de `outils/plans/`, `plans/` ou du test.
