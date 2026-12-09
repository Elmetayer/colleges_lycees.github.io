"""Géoréférencement (calage) d'un plan de secteurs scolaires publié en image.

Étape 1 de l'import des plans image. Le calage relie les pixels de l'image aux
coordonnées géographiques par une transformation affine en Web Mercator
(EPSG:3857) : ces plans sont presque toujours exportés d'un SIG dans cette
projection (fonds Esri, OSM, IGN), où une affine est exacte.

    x_merc = a·col + b·lig + c
    y_merc = d·col + e·lig + f

Deux façons d'obtenir le calage, que l'on peut enchaîner :

- auto : la sectorisation couvre toute la commune, donc la zone colorée du plan
  a la forme du contour de la commune. On cherche l'affine qui superpose au
  mieux ce contour (geo.api.gouv.fr) au masque des pixels colorés.
- points : des paires (pixel, lon/lat) cliquées dans outils/plans/calage.html ;
  l'affine est ajustée par moindres carrés et l'erreur de chaque point est
  donnée en mètres.

Usage :
    python outils/plans/calage.py auto plan.jpg --commune 92012 -o calage.json
    python outils/plans/calage.py verifier calage.json [--image plan.jpg]
    python outils/plans/calage.py apercu calage.json plan.jpg -o apercu.png

Le fichier calage.json est décrit dans outils/plans/README.md.
"""
from __future__ import annotations

import argparse
import datetime
import hashlib
import json
import math
import sys
from pathlib import Path

import numpy as np
from PIL import Image, ImageDraw
from scipy import ndimage, optimize

R = 6378137.0  # rayon de la sphère Web Mercator
FORMAT = 1
GEO_API = "https://geo.api.gouv.fr/communes/{code}?fields=code,nom,contour&format=geojson&geometry=contour"


# ---------------------------------------------------------------- projections

def vers_mercator(lon, lat):
    lon, lat = np.asarray(lon, float), np.asarray(lat, float)
    return R * np.radians(lon), R * np.log(np.tan(np.pi / 4 + np.radians(lat) / 2))


def depuis_mercator(x, y):
    x, y = np.asarray(x, float), np.asarray(y, float)
    return np.degrees(x / R), np.degrees(2 * np.arctan(np.exp(y / R)) - np.pi / 2)


def facteur_echelle(lat):
    """Mètres réels par mètre Mercator à cette latitude."""
    return math.cos(math.radians(lat))


# ---------------------------------------------------------------- affine

def appliquer(affine, col, lig):
    a, b, c, d, e, f = affine
    col, lig = np.asarray(col, float), np.asarray(lig, float)
    return a * col + b * lig + c, d * col + e * lig + f


def inverser(affine):
    a, b, c, d, e, f = affine
    det = a * e - b * d
    if abs(det) < 1e-12:
        raise ValueError("transformation dégénérée")
    ia, ib, id_, ie = e / det, -b / det, -d / det, a / det
    return [ia, ib, -(ia * c + ib * f), id_, ie, -(id_ * c + ie * f)]


def pixel_vers_lonlat(affine, col, lig):
    return depuis_mercator(*appliquer(affine, col, lig))


def lonlat_vers_pixel(affine, lon, lat):
    return appliquer(inverser(affine), *vers_mercator(lon, lat))


def ajuster_points(points):
    """Affine par moindres carrés sur des paires {col, lig, lon, lat} (au moins 3)."""
    if len(points) < 3:
        raise ValueError("il faut au moins 3 points pour une affine")
    col = np.array([p["col"] for p in points], float)
    lig = np.array([p["lig"] for p in points], float)
    x, y = vers_mercator([p["lon"] for p in points], [p["lat"] for p in points])
    A = np.column_stack([col, lig, np.ones_like(col)])
    if np.linalg.matrix_rank(A) < 3:
        raise ValueError("points alignés : impossible de caler")
    (a, b, c), *_ = np.linalg.lstsq(A, x, rcond=None)
    (d, e, f), *_ = np.linalg.lstsq(A, y, rcond=None)
    return [float(v) for v in (a, b, c, d, e, f)]


def residus(affine, points):
    """Écart en mètres (au sol) entre chaque point cliqué et sa position calée."""
    out = []
    for p in points:
        x, y = appliquer(affine, p["col"], p["lig"])
        px, py = vers_mercator(p["lon"], p["lat"])
        out.append(float(math.hypot(x - px, y - py) * facteur_echelle(p["lat"])))
    return out


def decrire(affine, largeur, hauteur):
    """Échelle (m/pixel au sol), rotation (degrés) et cisaillement, pour repérer un calage aberrant."""
    a, b, c, d, e, f = affine
    _, lat = pixel_vers_lonlat(affine, largeur / 2, hauteur / 2)
    k = facteur_echelle(float(lat))
    sx, sy = math.hypot(a, d) * k, math.hypot(b, e) * k
    rotation = math.degrees(math.atan2(d, a))
    cos_angle = (a * b + d * e) / (math.hypot(a, d) * math.hypot(b, e))
    return {
        "m_par_pixel": round((sx + sy) / 2, 3),
        "rapport_axes": round(sx / sy, 4),
        "rotation_deg": round(rotation, 2),
        "cisaillement_deg": round(90 - math.degrees(math.acos(max(-1, min(1, cos_angle)))), 2),
    }


def coins(affine, largeur, hauteur):
    """Coins de l'image en lon/lat (haut-gauche, haut-droit, bas-droit, bas-gauche), pour MapLibre."""
    cols, ligs = [0, largeur, largeur, 0], [0, 0, hauteur, hauteur]
    lon, lat = pixel_vers_lonlat(affine, cols, ligs)
    return [[round(float(o), 7), round(float(a), 7)] for o, a in zip(lon, lat)]


# ---------------------------------------------------------------- image

def empreinte(chemin):
    return hashlib.sha256(Path(chemin).read_bytes()).hexdigest()


def masque_couleur(img, saturation=10.0, seuils=range(50, 92, 4)):
    """Pixels de la zone sectorisée : la réunion des aplats colorés, trous bouchés.

    Sur ces plans, chaque îlot coloré est entouré par le trait sombre des rues
    et par le contour extérieur des secteurs, alors que le fond de carte (parcs,
    fleuve, communes voisines) forme une seule grande région reliée au bord de
    l'image. On découpe donc l'image en régions claires séparées par les traits
    plus sombres qu'un seuil de clarté, et l'on garde les régions colorées qui
    ne touchent pas le bord. Le seuil dépend du plan (épaisseur et gris des
    traits, compression JPEG) : on essaie une série de seuils et l'on retient le
    masque le plus grand qui ne touche pas le bord.
    """
    rgb = np.asarray(img.convert("RGB"), float) / 255
    lab = rgb_vers_lab(rgb)
    sat = np.hypot(lab[..., 1], lab[..., 2])
    meilleur = None
    for seuil in seuils:
        clair = lab[..., 0] > seuil
        cc, n = ndimage.label(clair)
        if n == 0:
            continue
        bord = np.unique(np.r_[cc[0], cc[-1], cc[:, 0], cc[:, -1]])
        idx = np.arange(1, n + 1)
        garder = np.zeros(n + 1, bool)
        garder[1:] = (ndimage.median(sat, cc, idx) > saturation) & (ndimage.sum(clair, cc, idx) >= 20)
        garder[bord] = False
        m = garder[cc]
        m = ndimage.binary_closing(m, structure=np.ones((5, 5)), iterations=2)
        m = ndimage.binary_fill_holes(m)
        lab_cc, k = ndimage.label(m)
        if k == 0:
            continue
        m = lab_cc == 1 + int(np.argmax(ndimage.sum(m, lab_cc, range(1, k + 1))))
        if m[:2].any() or m[-2:].any() or m[:, :2].any() or m[:, -2:].any():
            continue
        if meilleur is None or m.sum() > meilleur.sum():
            meilleur = m
    if meilleur is None:
        raise ValueError("aucune zone colorée fermée trouvée dans l'image")
    return meilleur


def rgb_vers_lab(rgb):
    """sRGB [0, 1] → CIE Lab (D65), sans dépendre de scikit-image."""
    lin = np.where(rgb > 0.04045, ((rgb + 0.055) / 1.055) ** 2.4, rgb / 12.92)
    M = np.array([[0.4124, 0.3576, 0.1805], [0.2126, 0.7152, 0.0722], [0.0193, 0.1192, 0.9505]])
    xyz = lin @ M.T / np.array([0.95047, 1.0, 1.08883])
    f = np.where(xyz > (6 / 29) ** 3, np.cbrt(xyz), xyz / (3 * (6 / 29) ** 2) + 4 / 29)
    return np.stack([116 * f[..., 1] - 16, 500 * (f[..., 0] - f[..., 1]), 200 * (f[..., 1] - f[..., 2])], -1)


def anneaux(geom):
    """Anneaux extérieurs d'un Polygon / MultiPolygon GeoJSON, en lon/lat."""
    if geom["type"] == "Polygon":
        return [geom["coordinates"][0]]
    if geom["type"] == "MultiPolygon":
        return [p[0] for p in geom["coordinates"]]
    raise ValueError(f"géométrie non gérée : {geom['type']}")


def rasteriser(anneaux_px, largeur, hauteur):
    im = Image.new("1", (largeur, hauteur), 0)
    dessin = ImageDraw.Draw(im)
    for a in anneaux_px:
        if len(a) >= 3:
            dessin.polygon([tuple(p) for p in a], fill=1)
    return np.asarray(im, bool)


# ---------------------------------------------------------------- calage automatique

def charger_contour(commune=None, fichier=None):
    """Contour de la commune (Feature GeoJSON) : fichier local ou geo.api.gouv.fr."""
    if fichier:
        d = json.loads(Path(fichier).read_text(encoding="utf-8"))
        feats = d["features"] if d.get("type") == "FeatureCollection" else [d]
        if commune:
            feats = [f for f in feats if str(f.get("properties", {}).get("code")) == str(commune)] or feats
        return feats[0]
    import requests
    r = requests.get(GEO_API.format(code=commune), timeout=60)
    r.raise_for_status()
    d = r.json()
    if d.get("type") == "Feature" and d.get("geometry") is None and "contour" in d.get("properties", {}):
        d["geometry"] = d["properties"].pop("contour")
    return d


def caler_auto(masque, contour):
    """Affine qui superpose le contour (Feature lon/lat) au masque, par maximisation du recouvrement.

    Départ : boîtes englobantes alignées (nord en haut). Puis optimisation en
    deux temps : similitude (échelle, rotation, translation) puis affine
    complète, sur un recouvrement lissé (masque flouté) pour que l'optimiseur
    ait une pente à suivre.
    """
    hauteur, largeur = masque.shape
    ext = [np.array(vers_mercator(*np.array(a, float).T)).T for a in anneaux(contour["geometry"])]
    tous = np.vstack(ext)
    xmin, ymin = tous.min(0)
    xmax, ymax = tous.max(0)
    lignes, colonnes = np.nonzero(masque)
    c0, c1, l0, l1 = colonnes.min(), colonnes.max(), lignes.min(), lignes.max()
    s = max((xmax - xmin) / (c1 - c0), (ymax - ymin) / (l1 - l0))
    cx, cy = (xmin + xmax) / 2, (ymin + ymax) / 2
    cc, lc = (c0 + c1) / 2, (l0 + l1) / 2
    depart = [s, 0.0, cx - s * cc, 0.0, -s, cy + s * lc]

    doux = ndimage.gaussian_filter(masque.astype(float), 3)
    cible = masque.sum()

    def cout(affine):
        try:
            inv = inverser(affine)
        except ValueError:
            return 1.0
        px = [np.column_stack(appliquer(inv, a[:, 0], a[:, 1])) for a in ext]
        r = rasteriser(px, largeur, hauteur)
        inter = (doux * r).sum()
        return 1 - inter / (cible + r.sum() - inter + 1e-9)

    def depuis_sim(p):
        k, theta, tx, ty = p
        return [k * math.cos(theta), k * math.sin(theta), tx, k * math.sin(theta), -k * math.cos(theta), ty]

    sim = optimize.minimize(lambda p: cout(depuis_sim(p)), [s, 0.0, depart[2], depart[5]], method="Powell",
                            options={"xtol": 1e-4, "ftol": 1e-6, "maxfev": 4000})
    a0 = depuis_sim(sim.x)
    # Affine complète : paramètres normalisés (échelle pour les termes linéaires, pixel·échelle pour la translation).
    norm = np.array([s, s, s * 10, s, s, s * 10])
    aff = optimize.minimize(lambda q: cout(list(q * norm)), np.array(a0) / norm, method="Powell",
                            options={"xtol": 1e-5, "ftol": 1e-7, "maxfev": 8000})
    affine = [float(v) for v in aff.x * norm]
    px = [np.column_stack(appliquer(inverser(affine), a[:, 0], a[:, 1])) for a in ext]
    r = rasteriser(px, largeur, hauteur)
    iou = float((masque & r).sum() / (masque | r).sum())
    return affine, iou


# ---------------------------------------------------------------- fichier de calage

def nouveau_calage(image, largeur, hauteur, affine, methode, **extra):
    d = {
        "format": FORMAT,
        "image": {"fichier": Path(image).name, "sha256": empreinte(image), "largeur": largeur, "hauteur": hauteur},
        "projection": "EPSG:3857",
        "methode": methode,
        "affine": [round(v, 6) for v in affine],
        "points": [],
        "date": datetime.date.today().isoformat(),
    }
    d.update(extra)
    d["controle"] = controle(d)
    return d


def controle(cal):
    """Chiffres de contrôle recalculés à partir du fichier (échelle, rotation, erreurs des points)."""
    img = cal["image"]
    c = decrire(cal["affine"], img["largeur"], img["hauteur"])
    if cal.get("points"):
        res = residus(cal["affine"], cal["points"])
        c.update({"points": len(res), "erreur_moyenne_m": round(float(np.mean(res)), 1),
                  "erreur_max_m": round(float(np.max(res)), 1)})
    c["coins"] = coins(cal["affine"], img["largeur"], img["hauteur"])
    return c


def verifier(cal, image=None, erreur_max=60.0):
    """Liste des problèmes d'un calage (vide si tout va bien)."""
    pb = []
    if cal.get("format") != FORMAT:
        pb.append(f"format {cal.get('format')} inconnu (attendu {FORMAT})")
    if cal.get("projection") != "EPSG:3857":
        pb.append("projection autre que EPSG:3857")
    if image and empreinte(image) != cal["image"]["sha256"]:
        pb.append("l'image ne correspond pas à l'empreinte du calage (plan modifié ?)")
    if cal.get("points"):
        if len(cal["points"]) < 4:
            pb.append("moins de 4 points : l'erreur n'est pas mesurable de façon fiable")
        recalc = ajuster_points(cal["points"]) if cal.get("methode") == "points" else cal["affine"]
        if cal.get("methode") == "points" and np.max(np.abs(np.array(recalc) - np.array(cal["affine"])) / (np.abs(recalc) + 1)) > 1e-4:
            pb.append("l'affine ne correspond pas aux points (fichier retouché à la main ?)")
        res = residus(cal["affine"], cal["points"])
        for p, r in zip(cal["points"], res):
            if r > erreur_max:
                pb.append(f"point {p.get('nom') or (p['col'], p['lig'])} : écart de {r:.0f} m (> {erreur_max:.0f} m)")
    d = decrire(cal["affine"], cal["image"]["largeur"], cal["image"]["hauteur"])
    if abs(d["rapport_axes"] - 1) > 0.05:
        pb.append(f"échelles très différentes selon les axes ({d['rapport_axes']}) : image déformée ou calage faux")
    if abs(d["cisaillement_deg"]) > 3:
        pb.append(f"cisaillement de {d['cisaillement_deg']}° : calage douteux")
    return pb


def apercu(cal, image, contour=None, sortie="apercu.png"):
    """Image du plan avec le contour de la commune calé (rouge) et les points (croix bleues)."""
    im = Image.open(image).convert("RGB")
    dessin = ImageDraw.Draw(im)
    if contour:
        for a in anneaux(contour["geometry"]):
            a = np.array(a, float)
            col, lig = lonlat_vers_pixel(cal["affine"], a[:, 0], a[:, 1])
            dessin.line(list(zip(col.tolist(), lig.tolist())), fill=(220, 30, 30), width=2)
    for p in cal.get("points", []):
        col, lig = lonlat_vers_pixel(cal["affine"], p["lon"], p["lat"])
        dessin.line([(p["col"], p["lig"]), (float(col), float(lig))], fill=(0, 60, 200), width=1)
        for dx, dy in ((-5, 0), (0, -5)):
            dessin.line([(p["col"] + dx, p["lig"] + dy), (p["col"] - dx, p["lig"] - dy)], fill=(0, 60, 200), width=2)
    im.save(sortie)
    return sortie


# ---------------------------------------------------------------- ligne de commande

def main(argv=None):
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    sub = ap.add_subparsers(dest="cmd", required=True)
    a = sub.add_parser("auto", help="calage automatique sur le contour de la commune")
    a.add_argument("image")
    a.add_argument("--commune", required=True, help="code INSEE")
    a.add_argument("--contour", help="fichier GeoJSON du contour (sinon geo.api.gouv.fr)")
    a.add_argument("-o", "--sortie", default="calage.json")
    a.add_argument("--apercu", help="image de contrôle à écrire")
    v = sub.add_parser("verifier", help="contrôler un fichier de calage")
    v.add_argument("calage")
    v.add_argument("--image")
    v.add_argument("--erreur-max", type=float, default=60.0)
    p = sub.add_parser("apercu", help="dessiner le contour calé sur le plan")
    p.add_argument("calage")
    p.add_argument("image")
    p.add_argument("--commune")
    p.add_argument("--contour")
    p.add_argument("-o", "--sortie", default="apercu.png")
    args = ap.parse_args(argv)

    if args.cmd == "auto":
        img = Image.open(args.image)
        masque = masque_couleur(img)
        contour = charger_contour(args.commune, args.contour)
        affine, iou = caler_auto(masque, contour)
        cal = nouveau_calage(args.image, img.width, img.height, affine, "auto",
                             commune=str(args.commune), recouvrement=round(iou, 4),
                             contour=Path(args.contour).name if args.contour else "geo.api.gouv.fr")
        Path(args.sortie).write_text(json.dumps(cal, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
        print(f"recouvrement contour / aplats : {iou:.3f}")
        print(json.dumps(cal["controle"], ensure_ascii=False))
        if args.apercu:
            apercu(cal, args.image, contour, args.apercu)
        return 0 if iou >= 0.9 else 1

    cal = json.loads(Path(args.calage).read_text(encoding="utf-8"))
    if args.cmd == "verifier":
        pb = verifier(cal, args.image, args.erreur_max)
        print(json.dumps(controle(cal), ensure_ascii=False, indent=2))
        for x in pb:
            print("PROBLÈME :", x)
        return 1 if pb else 0
    contour = charger_contour(args.commune or cal.get("commune"), args.contour) if (args.contour or args.commune or cal.get("commune")) else None
    print(apercu(cal, args.image, contour, args.sortie))
    return 0


if __name__ == "__main__":
    sys.exit(main())
