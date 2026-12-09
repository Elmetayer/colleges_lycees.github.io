# Plans de secteurs publiés en image

Certaines villes ne publient leurs secteurs scolaires que sous forme d'image (plan
JPEG ou PDF). Ces outils transforment un tel plan en secteurs géographiques, en
quatre étapes :

1. **Calage** (géoréférencement) : relier les pixels du plan aux coordonnées.
2. **Zones** : segmentation des aplats de couleur et vectorisation en polygones.
3. Rattachement des zones aux écoles de l'annuaire et validation. *(à venir)*
4. Intégration au site comme les autres villes. *(à venir)*

Ces outils se lancent à la main, une fois par plan. Le build de la carte ne traite
jamais d'image : il lira le résultat validé, versionné dans `plans/`.

## Un dossier par plan

```
plans/<code INSEE>-<ville>/<niveau>-<rentrée>/
  plan.jpg       l'image telle que publiée par la ville
  plan.json      d'où vient le plan : ville, niveaux, rentrée, page, date de récupération
  calage.json    le calage (étape 1)
  zones.geojson  les zones tracées (étape 2), pas encore rattachées aux écoles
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
   et leurs **étiquettes** (encadrés clairs : on apprend leur teinte, leur taille et leur
   position par rapport au pictogramme sur celles qui sont bien isolées, puis on retrouve
   les autres au même endroit). Pictogrammes et étiquettes sont retirés des aplats, pour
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
7. les zones deviennent des polygones, simplifiés ensemble (les limites communes
   restent communes), découpés au contour exact de la commune et convertis en lon/lat.

Si des pictogrammes sont mal repérés, on peut les donner à la main dans `plan.json` :
`"pictogrammes": [[col, lig], …]` (en pixels de l'image).

On ne classe pas les couleurs sur tout le plan : deux secteurs de teintes voisines
se confondraient, et un même secteur posé sur un parc se couperait en deux. Les
réglages sont en tête de `zones.py` (`REGLAGES`) et recopiés dans `zones.geojson`.
Chaque zone y porte la liste de ses pictogrammes (indices dans `pictogrammes.px`)
et `a_verifier`.

Limites connues : une étiquette placée autrement que les autres (sous son
pictogramme, par exemple) n'est pas retirée ; deux secteurs voisins de même couleur
ne sont séparés que s'ils ont chacun leur école et une différence de teinte. Un
ajustement manuel du découpage viendra avec la validation (étape 3).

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
`python tests/verifier_plans.py --navigateur` ajoute un test de la page de calage
dans Chromium (Playwright). Le workflow « Outils des plans image » les lance à
chaque modification de `outils/plans/`, `plans/` ou du test.
