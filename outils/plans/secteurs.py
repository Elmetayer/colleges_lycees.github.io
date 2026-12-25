"""Secteurs validés d'un plan : zones corrigées + écoles → secteurs.geojson.

Étape 3 de l'import des plans image (voir outils/plans/README.md), dernière partie.
Lit validation.json (écrit par rattacher.py puis corrigé dans validation.html) et
l'image des zones qu'il désigne (zones.png, ou zones-corrigees.png après
corrections), revectorise les zones comme zones.py, et écrit secteurs.geojson :
un polygone par secteur, avec ses écoles (UAI et noms) et son statut.

Contrôles (bloquants, sortie en erreur) : chaque zone a au moins une école, une
école n'a qu'un secteur, l'image des zones correspond au plan calé. Les écoles
de l'annuaire sans secteur, les zones non validées et les zones en plusieurs
morceaux sont signalées ; le fichier
est « complet » quand toutes les zones sont validées.

Usage :
    python outils/plans/secteurs.py plans/92012-boulogne-billancourt/maternelle-2024 [--contour f.geojson]
"""
from __future__ import annotations

import argparse
import datetime
import json
import sys
from pathlib import Path

from scipy import ndimage
from shapely.geometry import mapping, shape

sys.path.insert(0, str(Path(__file__).resolve().parent))
import calage  # noqa: E402
import zones as Z  # noqa: E402

FORMAT = 1


def construire(dossier, contour_fichier=None):
    dossier = Path(dossier)
    meta = json.loads((dossier / "plan.json").read_text(encoding="utf-8"))
    cal = json.loads((dossier / "calage.json").read_text(encoding="utf-8"))
    val = json.loads((dossier / "validation.json").read_text(encoding="utf-8"))
    ecoles = {e["uai"]: e for e in json.loads((dossier / "ecoles.json").read_text(encoding="utf-8"))["ecoles"]}
    zones_auto = json.loads((dossier / "zones.geojson").read_text(encoding="utf-8"))
    couleurs = {f["properties"]["zone"]: f["properties"]["couleur"] for f in zones_auto["features"]}
    problemes = []
    if val.get("image_sha256") != cal["image"]["sha256"]:
        problemes.append("validation.json ne correspond pas à l'image calée")
    etiq = Z.lire_etiquettes(dossier / val.get("etiquettes", "zones.png"))
    if etiq.shape != (cal["image"]["hauteur"], cal["image"]["largeur"]):
        problemes.append(f"image des zones de taille {etiq.shape[::-1]}, attendue {cal['image']['largeur']}×{cal['image']['hauteur']}")
        return None, problemes, []
    par_zone = {z["zone"]: z for z in val["zones"]}
    presentes = sorted(int(i) for i in set(etiq.flat) if i)
    manque = [n for n in presentes if n not in par_zone]
    if manque:
        problemes.append(f"zones sans entrée dans validation.json : {manque}")
    vues = {}
    for n in presentes:
        for u in par_zone.get(n, {}).get("uai", []):
            if u not in ecoles:
                problemes.append(f"zone {n} : école {u} absente de ecoles.json")
            if u in vues:
                problemes.append(f"école {u} dans deux zones ({vues[u]} et {n})")
            vues[u] = n
        if n in par_zone and not par_zone[n].get("uai"):
            problemes.append(f"zone {n} sans école")
    liste = [{"id": n, "couleur": par_zone.get(n, {}).get("couleur") or couleurs.get(n, "#cccccc")} for n in presentes]
    contour = calage.charger_contour(meta["commune"], contour_fichier)
    sortie = Z.vectoriser(etiq, liste, cal, contour)
    avertissements = [f"école sans secteur : {u} {e['nom']}" for u, e in ecoles.items() if u not in vues]
    non_valides = [n for n in presentes if par_zone.get(n, {}).get("statut") != "valide"]
    if non_valides:
        avertissements.append(f"zones non validées : {non_valides}")
    morceaux = {n: ndimage.label(etiq == n)[1] for n in presentes}
    coupees = {n: k for n, k in morceaux.items() if k > 1}
    if coupees:
        avertissements.append("zones en plusieurs morceaux : " + ", ".join(f"{n} ({k})" for n, k in coupees.items()))
    feats = []
    for z, g, s in sortie:
        v = par_zone.get(z["id"], {})
        feats.append({"type": "Feature", "geometry": mapping(g), "properties": {
            "uai": v.get("uai", []), "noms": [ecoles[u]["nom"] for u in v.get("uai", []) if u in ecoles],
            "statut": v.get("statut", "propose"), "zone": z["id"], "surface_m2": round(s)}})
    geom = shape(contour["geometry"])
    k = calage.facteur_echelle(geom.centroid.y)
    commune_m2 = Z.transform(lambda x, y: calage.vers_mercator(x, y), geom).area * k * k
    ctrl = Z.controles(sortie, commune_m2)
    ctrl.update({"ecoles": len(ecoles), "ecoles_sans_secteur": len(ecoles) - len(vues), "non_valides": len(non_valides)})
    fc = {"type": "FeatureCollection", "format": FORMAT, "etape": "secteurs",
          "commune": meta["commune"], "ville": meta["ville"], "niveaux": meta["niveaux"], "rentree": meta["rentree"],
          "source": meta["source"], "page": meta["page"], "methode": "plan image calé et vectorisé, validé à la main",
          "date": datetime.date.today().isoformat(), "image_sha256": cal["image"]["sha256"],
          "complet": not non_valides and not problemes, "controle": ctrl, "features": feats}
    return fc, problemes, avertissements


def main(argv=None):
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("dossier")
    ap.add_argument("--contour", help="fichier GeoJSON du contour (sinon geo.api.gouv.fr)")
    args = ap.parse_args(argv)
    fc, problemes, avertissements = construire(args.dossier, args.contour)
    for p in problemes:
        print("PROBLÈME :", p)
    for a in avertissements:
        print("NOTE :", a)
    if problemes:
        return 1
    chemin = Path(args.dossier) / "secteurs.geojson"
    chemin.write_text(json.dumps(fc, ensure_ascii=False, separators=(",", ":")) + "\n", encoding="utf-8")
    print(chemin, json.dumps(fc["controle"], ensure_ascii=False), "complet" if fc["complet"] else "à compléter")
    return 0


if __name__ == "__main__":
    sys.exit(main())
