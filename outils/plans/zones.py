"""Segmentation d'un plan de secteurs calé et vectorisation des zones.

Étape 2 de l'import des plans image (voir outils/plans/README.md). À partir de
l'image et de son calage (étape 1), produit des zones géographiques qui pavent
la commune sans trou ni chevauchement :

1. on garde les pixels situés dans la commune (contour calé sur l'image) ;
2. on « nettoie » le plan : rues, traits, étiquettes et pictogrammes prennent
   la couleur de l'aplat le plus proche, puis un filtre médian efface le bruit ;
3. les limites sont les lignes où la couleur change d'un coup : partage des
   eaux sur le gradient de couleur, à partir de germes posés au cœur des
   champs de couleur unie ;
4. les morceaux voisins de teinte presque égale sont fusionnés (aplat posé sur
   un parc), puis les trop petits (étiquettes) rejoignent un voisin ;
5. chaque zone devient un polygone ; les limites communes sont simplifiées
   ensemble (pas de trou ni de recouvrement), découpées au contour exact de la
   commune, puis converties en lon/lat par le calage.

On ne classe pas les couleurs sur tout le plan : deux secteurs de teintes
voisines se confondraient, et un même secteur posé sur un parc se couperait.

Les zones ne sont pas encore rattachées aux écoles (étape 3) : elles portent un
numéro, leur couleur sur le plan et leur surface.

Usage :
    python outils/plans/zones.py plans/92012-boulogne-billancourt/maternelle-2024 [--contour f.geojson] [--apercu zones.png]

Écrit zones.geojson dans le dossier du plan.
"""
from __future__ import annotations

import argparse
import datetime
import json
import sys
from pathlib import Path

import numpy as np
from PIL import Image, ImageDraw
from scipy import ndimage
import shapely
from shapely.geometry import MultiPolygon, Polygon, mapping, shape
from shapely.ops import unary_union

sys.path.insert(0, str(Path(__file__).resolve().parent))
import calage  # noqa: E402

FORMAT = 1
REGLAGES = {
    "clarte_min": 70.0,      # L* minimal d'un aplat (les traits des rues sont plus sombres)
    "saturation_min": 8.0,   # chroma minimal d'un aplat (les rues blanches et le gris sont exclus)
    "mediane_px": 7,         # taille du filtre médian du plan nettoyé
    "calme_max": 1.5,        # gradient (ΔE par pixel, L* atténué) sous lequel un pixel est au cœur d'un aplat
    "germe_min": 0.0005,     # part de la commune qu'un cœur d'aplat doit couvrir pour faire germer une zone
    "fusion_voisins": 9.0,   # deux zones voisines de teinte plus proche que ça (ΔE, L* atténué) n'en font qu'une
    "surface_min": 0.008,    # part de la commune sous laquelle un morceau n'est pas une zone (étiquette…)
    "simplification_px": 1.2,
}


# ------------------------------------------------------------------ couleurs

def lab_vers_hex(lab):
    L, a, b = lab
    fy = (L + 16) / 116
    fx, fz = fy + a / 500, fy - b / 200
    f = np.array([fx, fy, fz])
    xyz = np.where(f > 6 / 29, f ** 3, 3 * (6 / 29) ** 2 * (f - 4 / 29)) * np.array([0.95047, 1.0, 1.08883])
    M = np.array([[3.2406, -1.5372, -0.4986], [-0.9689, 1.8758, 0.0415], [0.0557, -0.2040, 1.0570]])
    lin = M @ xyz
    rgb = np.where(lin > 0.0031308, 1.055 * np.clip(lin, 0, None) ** (1 / 2.4) - 0.055, 12.92 * lin)
    return "#" + "".join(f"{int(round(v * 255)):02x}" for v in np.clip(rgb, 0, 1))


# ------------------------------------------------------------------ segmentation

def masque_commune(cal, contour, largeur, hauteur):
    anneaux = []
    for a in calage.anneaux(contour["geometry"]):
        a = np.array(a, float)
        col, lig = calage.lonlat_vers_pixel(cal["affine"], a[:, 0], a[:, 1])
        anneaux.append(np.column_stack([col, lig]))
    return calage.rasteriser(anneaux, largeur, hauteur)


def segmenter(img, commune, r=REGLAGES):
    """Étiquettes par pixel (0 = hors commune, 1..n = zones) et description des zones.

    Plutôt que de classer les couleurs sur tout le plan (deux secteurs de teintes voisines se
    confondent alors, et un même secteur posé sur un parc se coupe en deux), on cherche les
    limites : là où la couleur des aplats change d'un coup.
    """
    rgb = np.asarray(img.convert("RGB"), float) / 255
    lab = calage.rgb_vers_lab(rgb)
    chroma = np.hypot(lab[..., 1], lab[..., 2])
    aplat = commune & (lab[..., 0] > r["clarte_min"]) & (chroma > r["saturation_min"])
    aplat = ndimage.binary_erosion(aplat)          # retire le liseré anticrénelé des traits
    # 1. Plan « nettoyé » : rues, traits, étiquettes et pictogrammes prennent la couleur de l'aplat le plus
    #    proche, puis un filtre médian efface le bruit de compression. Il ne reste que des champs de couleur.
    _, (li, co) = ndimage.distance_transform_edt(~aplat, return_indices=True)
    net = lab[li, co]
    net = np.stack([ndimage.median_filter(net[..., i], r["mediane_px"]) for i in range(3)], -1)
    # 2. Limites : saut de couleur (gradient de Sobel ; L* compte moins que la teinte, car un même aplat
    #    est plus ou moins clair selon le fond dessous).
    c = net * np.array([0.5, 1.0, 1.0])
    gradient = np.sqrt(sum(ndimage.sobel(c[..., i], 0) ** 2 + ndimage.sobel(c[..., i], 1) ** 2 for i in range(3))) / 8
    # 3. Partage des eaux : des germes au cœur des champs de couleur unie (gradient faible, assez grands)
    #    s'étendent jusqu'aux lignes de plus fort gradient, qui deviennent les limites. Contrairement à un
    #    simple seuil, une limite peu marquée par endroits ne laisse pas deux zones se rejoindre.
    calme = ndimage.binary_erosion(commune & (gradient < r["calme_max"]), iterations=2)
    germes, n = ndimage.label(calme)
    tailles = ndimage.sum(calme, germes, range(1, n + 1))
    garder = np.zeros(n + 1, bool)
    garder[1:] = tailles >= r["germe_min"] * commune.sum()
    germes = np.where(garder[germes], germes, 0)
    germes[~commune] = n + 1                       # le dehors est un germe à part, retiré ensuite
    relief = np.clip(gradient * 10, 0, 65535).astype(np.uint16)
    etiq = ndimage.watershed_ift(relief, germes.astype(np.int32))
    etiq = np.where(commune & (etiq != n + 1), etiq, 0)
    etiq = remplir(etiq, commune)
    # 4. Deux zones voisines de teinte presque égale (bord d'un parc sous l'aplat) n'en font qu'une.
    poids = np.array([0.5, 1.0, 1.0])
    moyennes = {i: np.median(net[(etiq == i)] * poids, axis=0) for i in np.unique(etiq) if i}
    etiq = fusionner_voisins(etiq, moyennes, r["fusion_voisins"])
    couleurs = {i: np.median(net[etiq == i] * poids, axis=0) for i in np.unique(etiq) if i}
    etiq = absorber_petits_zones(etiq, couleurs, r["surface_min"] * commune.sum())
    zones = []
    finales = np.zeros_like(etiq)
    for i in [i for i in np.unique(etiq) if i]:
        m = etiq == i
        zones.append({"id": len(zones) + 1, "lab": np.median(net[m], axis=0), "pixels": int(m.sum())})
        finales[m] = len(zones)
    if not zones:
        raise ValueError("aucune zone trouvée : réglages à revoir")
    for z in zones:
        z["couleur"] = lab_vers_hex(z["lab"])
    return finales, zones


def remplir(etiq, commune):
    """Chaque pixel de la commune à 0 prend l'étiquette du pixel étiqueté le plus proche."""
    _, (li, co) = ndimage.distance_transform_edt(etiq == 0, return_indices=True)
    return np.where(commune, etiq[li, co], 0)


def voisinages(etiq):
    """Longueur de limite commune (en pixels) entre chaque paire d'étiquettes voisines."""
    long = {}
    for a, b in ((etiq[:, :-1], etiq[:, 1:]), (etiq[:-1, :], etiq[1:, :])):
        m = (a != b) & (a > 0) & (b > 0)
        for x, y in zip(np.minimum(a[m], b[m]).tolist(), np.maximum(a[m], b[m]).tolist()):
            long[(x, y)] = long.get((x, y), 0) + 1
    return long


def fusionner_voisins(etiq, moyennes, seuil):
    """Fusionne pas à pas les deux zones voisines de teintes les plus proches, tant qu'elles sont à moins de
    `seuil` ; la teinte d'une zone fusionnée est la moyenne pondérée par la surface (lien moyen : une
    chaîne de petits écarts ne relie pas deux secteurs de couleurs différentes)."""
    taille = dict(zip(*np.unique(etiq[etiq > 0], return_counts=True)))
    moy = {i: np.array(moyennes[i], float) for i in moyennes}
    voisins = {i: set() for i in moy}
    for a, b in voisinages(etiq):
        voisins[a].add(b)
        voisins[b].add(a)
    table = {i: i for i in moy}
    while True:
        meilleure = min(((np.linalg.norm(moy[a] - moy[b]), a, b) for a in voisins for b in voisins[a] if a < b),
                        default=None)
        if meilleure is None or meilleure[0] >= seuil:
            break
        _, a, b = meilleure
        moy[a] = (moy[a] * taille[a] + moy[b] * taille[b]) / (taille[a] + taille[b])
        taille[a] += taille.pop(b)
        for v in voisins.pop(b):
            voisins[v].discard(b)
            if v != a:
                voisins[v].add(a)
                voisins[a].add(v)
        voisins[a].discard(b)
        del moy[b]
        for k, v in table.items():
            if v == b:
                table[k] = a
    lut = np.arange(etiq.max() + 1)
    for k, v in table.items():
        lut[k] = v
    return lut[etiq]


def absorber_petits_zones(etiq, couleurs, seuil):
    """Les zones de moins de `seuil` pixels (étiquettes, morceaux coupés par une étiquette) rejoignent un
    voisin : parmi ceux qui les bordent assez (au moins 20 % de la plus longue limite), celui dont la
    teinte est la plus proche. On traite les plus petites d'abord."""
    while True:
        ids, tailles = np.unique(etiq[etiq > 0], return_counts=True)
        petits = sorted((t, i) for i, t in zip(ids, tailles) if t < seuil)
        if not petits:
            return etiq
        _, i = petits[0]
        long = {(b if a == i else a): n for (a, b), n in voisinages(etiq).items() if i in (a, b)}
        if not long:
            return etiq
        bord_max = max(long.values())
        candidats = [v for v, n in long.items() if n >= 0.2 * bord_max]
        cible = min(candidats, key=lambda v: np.linalg.norm(couleurs[v] - couleurs[i]))
        couleurs[cible] = (couleurs[cible] * (etiq == cible).sum() + couleurs[i] * (etiq == i).sum()) / \
            ((etiq == cible).sum() + (etiq == i).sum())
        etiq = np.where(etiq == i, cible, etiq)


def transform(fn, g):
    """Applique fn(x, y) → (x', y') aux coordonnées d'une géométrie."""
    return shapely.transform(g, lambda xy: np.column_stack(fn(xy[:, 0], xy[:, 1])))


# ------------------------------------------------------------------ vectorisation

def vectoriser(etiquettes, zones, cal, contour, r=REGLAGES):
    """Polygones lon/lat des zones : pavage simplifié ensemble, découpé au contour exact de la commune."""
    from rasterio import features
    polys = {}
    for geom, val in features.shapes(etiquettes.astype(np.int32), mask=etiquettes > 0, connectivity=4):
        polys.setdefault(int(val), []).append(shape(geom))
    ids = [z["id"] for z in zones]
    pavage = [unary_union(polys.get(i, [])) for i in ids]
    # Simplification commune des limites (shapely ≥ 2.1, GEOS ≥ 3.12) : les zones voisines gardent la même limite.
    pavage = list(shapely.coverage_simplify(pavage, tolerance=r["simplification_px"], simplify_boundary=False))

    def vers_merc(x, y, z=None):
        return calage.appliquer(cal["affine"], x, y)
    merc = [transform(vers_merc, p) for p in pavage]
    a = np.array  # contour de la commune en Web Mercator
    commune = unary_union([Polygon(np.column_stack(calage.vers_mercator(*a(an, float).T)))
                           for an in calage.anneaux(contour["geometry"])])
    commune = shapely.make_valid(commune)
    merc = [shapely.make_valid(p).intersection(commune) for p in merc]
    # Reste de la commune hors des zones (bord du contour à moins d'un pixel) : rattaché à la zone qui le borde le plus.
    reste = commune.difference(unary_union(merc))
    for morceau in getattr(reste, "geoms", [reste]):
        if morceau.is_empty or morceau.area == 0:
            continue
        bordure = [p.buffer(1e-6).intersection(morceau.boundary).length for p in merc]
        i = int(np.argmax(bordure)) if max(bordure) > 0 else int(np.argmin([p.distance(morceau) for p in merc]))
        merc[i] = unary_union([merc[i], morceau])
    merc = [_polygones(p) for p in merc]

    def vers_lonlat(x, y, z=None):
        lon, lat = calage.depuis_mercator(x, y)
        return np.round(lon, 6), np.round(lat, 6)
    sortie = []
    for z, p in zip(zones, merc):
        _, lat = calage.depuis_mercator(*p.centroid.coords[0])
        k = calage.facteur_echelle(float(lat))
        sortie.append((z, transform(vers_lonlat, p), p.area * k * k))
    return sortie


def _polygones(g):
    """Garde les seules parties surfaciques (l'intersection peut laisser des segments)."""
    if isinstance(g, (Polygon, MultiPolygon)):
        return g
    parts = [x for x in getattr(g, "geoms", []) if isinstance(x, (Polygon, MultiPolygon))]
    return unary_union(parts) if parts else Polygon()


# ------------------------------------------------------------------ contrôles et sorties

def controles(sortie, commune_m2):
    surfaces = [s for _, _, s in sortie]
    geoms = [g for _, g, _ in sortie]
    chevauchement = 0.0
    for i in range(len(geoms)):
        for j in range(i + 1, len(geoms)):
            if geoms[i].intersects(geoms[j]):
                chevauchement += geoms[i].intersection(geoms[j]).area
    total = unary_union(geoms).area or 1
    return {
        "zones": len(sortie),
        "couverture": round(sum(surfaces) / commune_m2, 4),
        "chevauchement": round(chevauchement / total, 6),
        "multi": sum(1 for g in geoms if g.geom_type == "MultiPolygon"),
        "surface_min_m2": round(min(surfaces)),
        "invalides": sum(1 for g in geoms if not g.is_valid),
    }


def ecrire(dossier, sortie, cal, controle, contour_nom):
    feats = []
    for z, g, s in sortie:
        c = g.representative_point()
        col, lig = calage.lonlat_vers_pixel(cal["affine"], c.x, c.y)
        feats.append({"type": "Feature", "geometry": mapping(g), "properties": {
            "zone": z["id"], "couleur": z["couleur"], "surface_m2": round(s),
            "point_px": [round(float(col)), round(float(lig))]}})
    fc = {"type": "FeatureCollection", "format": FORMAT, "etape": "zones",
          "date": datetime.date.today().isoformat(), "image_sha256": cal["image"]["sha256"],
          "contour": contour_nom, "reglages": REGLAGES, "controle": controle, "features": feats}
    chemin = Path(dossier) / "zones.geojson"
    chemin.write_text(json.dumps(fc, ensure_ascii=False, separators=(",", ":")) + "\n", encoding="utf-8")
    return chemin


def apercu(img, etiquettes, sortie, cal, chemin):
    """Plan éclairci, limites des zones en noir, numéro de chaque zone."""
    base = Image.blend(img.convert("RGB"), Image.new("RGB", img.size, (255, 255, 255)), 0.45)
    d = ImageDraw.Draw(base)
    for z, g, _ in sortie:
        for p in getattr(g, "geoms", [g]):
            if p.is_empty:
                continue
            x, y = np.array(p.exterior.coords).T
            col, lig = calage.lonlat_vers_pixel(cal["affine"], x, y)
            d.line(list(zip(col.tolist(), lig.tolist())), fill=(20, 20, 20), width=2)
        c = g.representative_point()
        col, lig = calage.lonlat_vers_pixel(cal["affine"], c.x, c.y)
        t = str(z["id"])
        d.rectangle([col - 9, lig - 8, col + 9, lig + 8], fill=z["couleur"], outline=(20, 20, 20))
        d.text((col - 3.5 * len(t), lig - 6), t, fill=(0, 0, 0))
    base.save(chemin)


def main(argv=None):
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("dossier")
    ap.add_argument("--contour", help="fichier GeoJSON du contour (sinon geo.api.gouv.fr)")
    ap.add_argument("--apercu", help="image de contrôle à écrire")
    args = ap.parse_args(argv)
    dossier = Path(args.dossier)
    meta = json.loads((dossier / "plan.json").read_text(encoding="utf-8"))
    cal = json.loads((dossier / "calage.json").read_text(encoding="utf-8"))
    image = dossier / meta["image"]
    pb = calage.verifier(cal, image)
    if pb:
        print("Calage à revoir :", " ; ".join(pb))
        return 1
    img = Image.open(image)
    contour = calage.charger_contour(meta["commune"], args.contour)
    commune = masque_commune(cal, contour, img.width, img.height)
    etiquettes, zones = segmenter(img, commune)
    sortie = vectoriser(etiquettes, zones, cal, contour)
    geom = shape(contour["geometry"])
    lat = geom.centroid.y
    k = calage.facteur_echelle(lat)
    commune_m2 = transform(lambda x, y, z=None: calage.vers_mercator(x, y), geom).area * k * k
    ctrl = controles(sortie, commune_m2)
    contour_nom = Path(args.contour).name if args.contour else "geo.api.gouv.fr"
    print(ecrire(dossier, sortie, cal, ctrl, contour_nom))
    print(json.dumps(ctrl, ensure_ascii=False))
    for z, _, s in sortie:
        print(f"  zone {z['id']:2d}  {z['couleur']}  {s / 1e4:6.1f} ha")
    if args.apercu:
        apercu(img, etiquettes, sortie, cal, args.apercu)
    return 0


if __name__ == "__main__":
    sys.exit(main())
