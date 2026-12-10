"""Rattachement des zones d'un plan aux écoles de l'annuaire de l'éducation.

Étape 3 de l'import des plans image (voir outils/plans/README.md), première partie :

1. `ecoles` : les écoles publiques de la commune et du niveau du plan, lues dans
   l'annuaire de l'éducation (data.education.gouv.fr), rangées dans ecoles.json
   (dossier du plan) pour que la suite marche sans réseau et reste reproductible ;
2. `proposer` : chaque pictogramme d'école repéré sur le plan (zones.geojson) est
   apparié à une école de l'annuaire, au plus près (appariement global de
   distance minimale, méthode hongroise), au-delà de `DISTANCE_MAX_M` il reste
   sans école. Chaque zone reçoit les écoles de ses pictogrammes. Le résultat,
   validation.json, est une proposition : la page validation.html sert à la
   vérifier et à la corriger.

Usage :
    python outils/plans/rattacher.py ecoles plans/92012-boulogne-billancourt/maternelle-2024
    python outils/plans/rattacher.py proposer plans/92012-boulogne-billancourt/maternelle-2024
"""
from __future__ import annotations

import argparse
import datetime
import json
import sys
from pathlib import Path

import numpy as np
from scipy.optimize import linear_sum_assignment

sys.path.insert(0, str(Path(__file__).resolve().parent))
import calage  # noqa: E402

ANNUAIRE = "https://data.education.gouv.fr/api/explore/v2.1/catalog/datasets/fr-en-annuaire-education/records"
COLONNES = ("identifiant_de_l_etablissement,nom_etablissement,type_etablissement,statut_public_prive,"
            "ecole_maternelle,ecole_elementaire,adresse_1,code_commune,nom_commune,latitude,longitude,etat")
DISTANCE_MAX_M = 400.0
FORMAT = 1


def niveau_ok(e, niveaux):
    """Une école du plan : maternelle (ou primaire) pour un plan maternelle, élémentaire (ou primaire)
    pour un plan élémentaire."""
    return any(str(e.get("ecole_" + n, "")).strip() in ("1", "True", "true", "Oui", "OUI") for n in niveaux)


def lire_annuaire(commune, niveaux):
    import requests
    where = f'code_commune="{commune}" and type_etablissement="Ecole" and statut_public_prive="Public"'
    r = requests.get(ANNUAIRE, params={"select": COLONNES, "where": where, "limit": 100}, timeout=60)
    r.raise_for_status()
    lignes = r.json().get("results", [])
    ecoles = []
    for e in lignes:
        if str(e.get("etat", "OUVERT")).upper() not in ("OUVERT", "A OUVRIR", "À OUVRIR"):
            continue
        if not niveau_ok(e, niveaux) or e.get("latitude") is None:
            continue
        ecoles.append({
            "uai": e["identifiant_de_l_etablissement"], "nom": e["nom_etablissement"],
            "maternelle": niveau_ok(e, ["maternelle"]), "elementaire": niveau_ok(e, ["elementaire"]),
            "adresse": e.get("adresse_1"), "lon": round(float(e["longitude"]), 6), "lat": round(float(e["latitude"]), 6),
        })
    return sorted(ecoles, key=lambda e: e["nom"])


def ecrire_ecoles(dossier, meta, ecoles):
    d = {"format": FORMAT, "commune": meta["commune"], "niveaux": meta["niveaux"],
         "source": "Annuaire de l'éducation (data.education.gouv.fr), écoles publiques ouvertes",
         "date": datetime.date.today().isoformat(), "ecoles": ecoles}
    chemin = Path(dossier) / "ecoles.json"
    chemin.write_text(json.dumps(d, ensure_ascii=False, indent=1) + "\n", encoding="utf-8")
    return chemin


def apparier(pictos_px, ecoles, cal, distance_max=DISTANCE_MAX_M):
    """Appariement pictogrammes ↔ écoles de distance totale minimale. Renvoie, pour chaque pictogramme,
    (indice de l'école ou None, distance en mètres)."""
    if not pictos_px or not ecoles:
        return [(None, None)] * len(pictos_px)
    lon, lat = calage.pixel_vers_lonlat(cal["affine"], [p[0] for p in pictos_px], [p[1] for p in pictos_px])
    px, py = calage.vers_mercator(lon, lat)
    ex, ey = calage.vers_mercator([e["lon"] for e in ecoles], [e["lat"] for e in ecoles])
    k = calage.facteur_echelle(float(np.mean(lat)))
    d = np.hypot(px[:, None] - ex[None], py[:, None] - ey[None]) * k
    cout = np.where(d <= distance_max, d, 1e9)
    lignes, colonnes = linear_sum_assignment(cout)
    res = [(None, None)] * len(pictos_px)
    for i, j in zip(lignes, colonnes):
        if d[i, j] <= distance_max:
            res[i] = (int(j), round(float(d[i, j])))
    return res


def proposer(dossier):
    dossier = Path(dossier)
    cal = json.loads((dossier / "calage.json").read_text(encoding="utf-8"))
    zones = json.loads((dossier / "zones.geojson").read_text(encoding="utf-8"))
    ecoles = json.loads((dossier / "ecoles.json").read_text(encoding="utf-8"))["ecoles"]
    pictos = zones.get("pictogrammes", {}).get("px", [])
    paires = apparier(pictos, ecoles, cal)
    pictogrammes = [{"px": p, "uai": ecoles[j]["uai"] if j is not None else None, "distance_m": dist}
                    for p, (j, dist) in zip(pictos, paires)]
    sorties = []
    for f in zones["features"]:
        pr = f["properties"]
        uais = [pictogrammes[k]["uai"] for k in pr.get("pictogrammes", []) if pictogrammes[k]["uai"]]
        sorties.append({"zone": pr["zone"], "uai": uais, "statut": "propose",
                        "a_verifier": bool(pr.get("a_verifier")) or not uais})
    vues = {u for z in sorties for u in z["uai"]}
    d = {"format": FORMAT, "date": datetime.date.today().isoformat(), "image_sha256": zones["image_sha256"],
         "etiquettes": "zones.png", "pictogrammes": pictogrammes, "zones": sorties,
         "ecoles_sans_zone": [e["uai"] for e in ecoles if e["uai"] not in vues]}
    chemin = dossier / "validation.json"
    chemin.write_text(json.dumps(d, ensure_ascii=False, indent=1) + "\n", encoding="utf-8")
    return chemin, d, ecoles


def main(argv=None):
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    sub = ap.add_subparsers(dest="cmd", required=True)
    e = sub.add_parser("ecoles", help="écoles de la commune depuis l'annuaire → ecoles.json")
    e.add_argument("dossier")
    p = sub.add_parser("proposer", help="pictogrammes ↔ écoles → validation.json")
    p.add_argument("dossier")
    args = ap.parse_args(argv)
    dossier = Path(args.dossier)
    meta = json.loads((dossier / "plan.json").read_text(encoding="utf-8"))
    if args.cmd == "ecoles":
        ecoles = lire_annuaire(meta["commune"], meta["niveaux"])
        print(ecrire_ecoles(dossier, meta, ecoles), f"({len(ecoles)} écoles)")
        for x in ecoles:
            print(f"  {x['uai']}  {x['nom']}")
        return 0 if ecoles else 1
    chemin, d, ecoles = proposer(dossier)
    noms = {x["uai"]: x["nom"] for x in ecoles}
    print(chemin)
    for z in d["zones"]:
        print(f"  zone {z['zone']:2d}  " + (", ".join(noms[u] for u in z["uai"]) or "SANS ÉCOLE")
              + ("  (à vérifier)" if z["a_verifier"] else ""))
    for k, p in enumerate(d["pictogrammes"]):
        if not p["uai"]:
            print(f"  pictogramme {k} {p['px']} : aucune école à moins de {DISTANCE_MAX_M:.0f} m")
    if d["ecoles_sans_zone"]:
        print("  écoles sans zone :", ", ".join(noms[u] for u in d["ecoles_sans_zone"]))
    return 0


if __name__ == "__main__":
    sys.exit(main())
