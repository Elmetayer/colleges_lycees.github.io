# Plans de secteurs publiés en image

Certaines villes ne publient leurs secteurs scolaires que sous forme d'image (plan
JPEG ou PDF). Ces outils transforment un tel plan en secteurs géographiques, en
quatre étapes :

1. **Calage** (géoréférencement) : relier les pixels du plan aux coordonnées. *(ici)*
2. Segmentation des aplats de couleur et vectorisation en polygones. *(à venir)*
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

`python tests/verifier_plans.py` (calculs et fichiers des plans) ;
`python tests/verifier_plans.py --navigateur` ajoute un test de la page de calage
dans Chromium (Playwright). Le workflow « Outils des plans image » les lance à
chaque modification de `outils/plans/`, `plans/` ou du test.
