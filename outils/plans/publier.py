"""Publie les pages des outils des plans image sur le site (lancé par le build, avant la vérification).

    python outils/plans/publier.py site

Copie calage.html, validation.html et leurs scripts dans <site>/outils/plans/, et les fichiers web
de chaque plan rangé dans <site>/plans/<code INSEE>-<ville>/<niveau>-<rentrée>/ (image, plan.json,
calage, zones, écoles, validation, secteurs s'ils existent), avec <site>/plans/index.json qui les
liste. Les chemins sont les mêmes que dans le dépôt : outils/plans/validation.html?plan=plans/...
marche donc en local (dépôt servi par python -m http.server) comme sur le site.

Tout le monde peut utiliser les pages et enregistrer ses fichiers ; seuls les plans rangés dans le
dépôt (après relecture) sont publiés sur la carte.
"""
from __future__ import annotations

import json
import shutil
import sys
from pathlib import Path

RACINE = Path(__file__).resolve().parents[2]
PAGES = ["calage.html", "calage.js", "validation.html", "validation.js"]
FICHIERS_PLAN = ["plan.json", "calage.json", "zones.geojson", "zones.png", "ecoles.json", "validation.json",
                 "zones-corrigees.png", "secteurs.geojson"]


def publier(site: Path, racine: Path = RACINE) -> dict:
    outils = site / "outils" / "plans"
    outils.mkdir(parents=True, exist_ok=True)
    for nom in PAGES:
        shutil.copy2(racine / "outils" / "plans" / nom, outils / nom)
    liste = []
    for meta_f in sorted((racine / "plans").glob("*/*/plan.json")):
        dossier = meta_f.parent
        rel = dossier.relative_to(racine).as_posix()
        meta = json.loads(meta_f.read_text(encoding="utf-8"))
        cible = site / rel
        cible.mkdir(parents=True, exist_ok=True)
        for nom in FICHIERS_PLAN + [meta.get("image", "plan.jpg")]:
            if (dossier / nom).exists():
                shutil.copy2(dossier / nom, cible / nom)
        liste.append({"dossier": rel, "commune": meta.get("commune"), "ville": meta.get("ville"), "niveaux": meta.get("niveaux"),
                      "rentree": meta.get("rentree"), "titre": meta.get("titre"), "page": meta.get("page"),
                      "zones": (dossier / "zones.png").exists(), "valide": (dossier / "secteurs.geojson").exists()})
    (site / "plans").mkdir(exist_ok=True)
    (site / "plans" / "index.json").write_text(json.dumps(liste, ensure_ascii=False, indent=1), encoding="utf-8")
    return {"pages": len(PAGES), "plans": len(liste)}


if __name__ == "__main__":
    if len(sys.argv) != 2:
        sys.exit(__doc__)
    print("outils des plans publiés :", publier(Path(sys.argv[1])))
