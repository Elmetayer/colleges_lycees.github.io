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
5. les limites sont recalées sur celles du plan : chaque pixel d'aplat (rues
   comprises, elles sont peintes comme leur zone) prend la zone du voisinage dont
   il a la couleur ; sous une étiquette, la limite continue tout droit ;
6. chaque zone devient un polygone ; les limites communes sont simplifiées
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
    "recalage_px": 30,          # une limite n'est recalée que jusqu'à cette distance du premier tracé
    "recalage_mediane_px": 5,   # filtre sur les écarts de couleur au recalage (bruit de compression)
    "simplification_px": 1.0,
    "picto_clarte_max": 50.0,   # pictogrammes des écoles : taches sombres (L* sous ce seuil)…
    "picto_chaud_min": 8.0,     # … de teinte chaude (a* et b* au-dessus de ce seuil)
    "picto_min_px": 15,         # surface minimale d'un pictogramme
    "picto_fusion_px": 15,      # deux taches plus proches que ça = un seul pictogramme
    "picto_rayon_px": 12,       # disque retiré des aplats autour d'un pictogramme
    "etiquette_distance_px": 90,  # une étiquette passe à moins de la moitié de cette distance d'un pictogramme
    "etiquette_teinte_de": 2.5,   # écart (ΔE, L* atténué) à la couleur commune des étiquettes
    "redressement_px": 6,       # rayon du filtre majoritaire qui redresse les limites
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


def detecter_pictogrammes(lab, commune, r=REGLAGES):
    """Pictogrammes des écoles : petites taches sombres de teinte chaude (marron, rouge, orange), que ni
    les rues (grises) ni les aplats (clairs) n'ont. Renvoie leurs centres (col, lig) dans la commune ;
    deux taches très proches (pictogramme coupé par un trait) n'en font qu'un."""
    L, a, b = lab[..., 0], lab[..., 1], lab[..., 2]
    tache = (L < r["picto_clarte_max"]) & (a > r["picto_chaud_min"]) & (b > r["picto_chaud_min"])
    cc, n = ndimage.label(tache)
    if n == 0:
        return []
    tailles = ndimage.sum(tache, cc, range(1, n + 1))
    centres = ndimage.center_of_mass(tache, cc, range(1, n + 1))
    pts = []
    for t, (lig, col) in sorted(zip(tailles, centres), reverse=True):
        if t < r["picto_min_px"] or not commune[int(round(lig)), int(round(col))]:
            continue
        if all(np.hypot(col - c, lig - l) > r["picto_fusion_px"] for c, l in pts):
            pts.append((float(col), float(lig)))
    return sorted(pts, key=lambda p: (p[1], p[0]))


def masque_etiquettes(lab, pictos, r=REGLAGES):
    """Étiquettes des écoles : encadrés clairs, opaques, tous de la même couleur, posés près des pictogrammes.
    On les retire des aplats (avec les pictogrammes) pour qu'ils ne fassent ni fausse zone ni décrochement
    dans les limites.

    La couleur des étiquettes est la couleur claire présente autour du plus grand nombre de pictogrammes :
    un aplat, lui, n'entoure que les écoles de son secteur. Chaque tache de cette couleur qui a la taille d'un
    encadré et qui passe près d'un pictogramme est retirée avec tout son rectangle (texte compris).
    """
    masque = np.zeros(lab.shape[:2], bool)
    if not pictos:
        return masque
    yy, xx = np.mgrid[:lab.shape[0], :lab.shape[1]]
    pres = np.zeros(lab.shape[:2], bool)
    cases = np.floor(lab / 3).astype(int)
    vues, d_max = {}, r["etiquette_distance_px"] / 2
    for k, (col, lig) in enumerate(pictos):
        d = np.hypot(yy - lig, xx - col)
        masque |= d < r["picto_rayon_px"]          # pictogramme et son disque blanc
        autour = (d < d_max) & (d >= r["picto_rayon_px"] + 2) & (lab[..., 0] > 80)
        pres |= d < d_max
        # Une case de couleur et ses voisines, pour ne pas dépendre du découpage en cases.
        for case, n in zip(*np.unique(cases[autour], axis=0, return_counts=True)):
            if n >= 25 and np.hypot(case[1] * 3, case[2] * 3) > 6:       # ni blanc ni gris
                vues.setdefault(tuple(case), set()).add(k)
    if not vues:
        return masque
    case = max(vues, key=lambda c: len(vues[c]))
    if len(vues[case]) < max(2, len(pictos) / 2):
        return masque                                # pas d'étiquettes de couleur commune sur ce plan
    poids = np.array([0.5, 1.0, 1.0])
    teinte = np.median(lab[pres & (cases == case).all(-1)], axis=0)
    teintes = np.linalg.norm((lab - teinte) * poids, axis=-1) < r["etiquette_teinte_de"]
    # Le texte est rebouché, puis on ne garde que les taches épaisses (pas la queue de l'encadré ni le bruit).
    encadre = ndimage.binary_closing(teintes, np.ones((9, 9)))
    encadre = ndimage.binary_opening(encadre, np.ones((9, 9)))
    cc, _ = ndimage.label(encadre)
    for i, sl in enumerate(ndimage.find_objects(cc), 1):
        m = cc[sl] == i
        h, w = m.shape
        if 150 <= m.sum() and w <= 150 and h <= 60 and m.sum() / (w * h) >= 0.5 and (pres[sl] & m).any() \
                and teintes[sl].mean() >= 0.1:        # un aplat de teinte voisine n'a que des pixels épars de cette couleur
            masque[max(0, sl[0].start - 2):sl[0].stop + 2, max(0, sl[1].start - 2):sl[1].stop + 2] = True
    return masque


def segmenter(img, commune, r=REGLAGES, pictos=None):
    """Étiquettes par pixel (0 = hors commune, 1..n = zones), description des zones, pictogrammes.

    Plutôt que de classer les couleurs sur tout le plan (deux secteurs de teintes voisines se
    confondent alors, et un même secteur posé sur un parc se coupe en deux), on cherche les
    limites : là où la couleur des aplats change d'un coup. Puis on applique les règles des
    secteurs scolaires : chaque zone a au moins une école, et les limites sont plutôt droites.
    """
    rgb = np.asarray(img.convert("RGB"), float) / 255
    lab = calage.rgb_vers_lab(rgb)
    if pictos is None:
        pictos = detecter_pictogrammes(lab, commune, r)
    chroma = np.hypot(lab[..., 1], lab[..., 2])
    aplat = commune & (lab[..., 0] > r["clarte_min"]) & (chroma > r["saturation_min"])
    aplat &= ~masque_etiquettes(lab, pictos, r)
    aplat = ndimage.binary_erosion(aplat)          # retire le liseré anticrénelé des traits
    # 1. Plan « nettoyé » : rues, traits, étiquettes et pictogrammes prennent la couleur de l'aplat le plus
    #    proche, puis un filtre médian efface le bruit de compression. Il ne reste que des champs de couleur.
    _, (li, co) = ndimage.distance_transform_edt(~aplat, return_indices=True)
    net = lab[li, co]
    net = np.stack([ndimage.median_filter(net[..., i], r["mediane_px"]) for i in range(3)], -1)
    # 2. Limites : saut de couleur (gradient de Sobel ; L* compte moins que la teinte, car un même aplat
    #    est plus ou moins clair selon le fond dessous).
    poids = np.array([0.5, 1.0, 1.0])
    c = net * poids
    gradient = np.sqrt(sum(ndimage.sobel(c[..., i], 0) ** 2 + ndimage.sobel(c[..., i], 1) ** 2 for i in range(3))) / 8
    relief = np.clip(gradient * 10, 0, 65535).astype(np.uint16)
    # 3. Partage des eaux : des germes au cœur des champs de couleur unie (gradient faible, assez grands)
    #    s'étendent jusqu'aux lignes de plus fort gradient, qui deviennent les limites. Contrairement à un
    #    simple seuil, une limite peu marquée par endroits ne laisse pas deux zones se rejoindre.
    calme = ndimage.binary_erosion(commune & (gradient < r["calme_max"]), iterations=2)
    germes, n = ndimage.label(calme)
    tailles = ndimage.sum(calme, germes, range(1, n + 1))
    garder = np.zeros(n + 1, bool)
    garder[1:] = tailles >= r["germe_min"] * commune.sum()
    germes = np.where(garder[germes], germes, 0)
    etiq = partage(relief, germes, commune)
    # 4. Deux zones voisines de teinte presque égale (bord d'un parc sous l'aplat) n'en font qu'une.
    moyennes = {i: np.median(net[(etiq == i)] * poids, axis=0) for i in np.unique(etiq) if i}
    etiq = fusionner_voisins(etiq, moyennes, r["fusion_voisins"])
    couleurs = {i: np.median(net[etiq == i] * poids, axis=0) for i in np.unique(etiq) if i}
    etiq = absorber_petits_zones(etiq, couleurs, r["surface_min"] * commune.sum())
    # 5. Règles des secteurs : pas de zone sans école ; une zone à plusieurs écoles est recoupée s'il y a
    #    une vraie limite de couleur entre elles (sinon c'est un secteur commun, signalé).
    a_verifier = []
    ecole_de = {}                                 # pictogramme → zone, quand il n'est pas dans sa zone
    if pictos:
        couleurs = {i: np.median(net[etiq == i] * poids, axis=0) for i in np.unique(etiq) if i}
        ecole_de = confier_ecoles(etiq, pictos)
        etiq, ecole_de = absorber_sans_ecole(etiq, couleurs, pictos, ecole_de)
        etiq, a_verifier = recouper_multi_ecoles(etiq, relief, net * poids, pictos, ecole_de, commune, r)
    # 6. Limites plus droites : un filtre majoritaire efface les décrochements étroits (étiquette, trait),
    #    sans faire disparaître une zone.
    ecoles_de_zone = {}
    for k in range(len(pictos)):
        ecoles_de_zone.setdefault(zone_de(etiq, pictos, ecole_de, k), []).append(k)
    etiq = redresser(etiq, commune, r["redressement_px"])
    etiq = d_un_seul_tenant(etiq, commune, pictos, ecoles_de_zone)
    # 7. Limites recalées sur celles du plan (les filtres ci-dessus les ont arrondies).
    etiq = recaler_limites(etiq, lab * poids, aplat, commune, r)
    etiq = d_un_seul_tenant(etiq, commune, pictos, ecoles_de_zone)
    zones = []
    finales = np.zeros_like(etiq)
    for i in [i for i in np.unique(etiq) if i]:
        m = etiq == i
        ecoles = ecoles_de_zone.get(int(i), [])
        zones.append({"id": len(zones) + 1, "lab": np.median(net[m], axis=0), "pixels": int(m.sum()),
                      "pictogrammes": ecoles, "a_verifier": i in a_verifier})
        finales[m] = len(zones)
    if not zones:
        raise ValueError("aucune zone trouvée : réglages à revoir")
    for z in zones:
        z["couleur"] = lab_vers_hex(z["lab"])
    return finales, zones, pictos


def recaler_limites(etiq, couleur, aplat, commune, r=REGLAGES):
    """Déplace les limites des zones là où le plan les dessine : en général le bord ou le milieu d'une rue.

    Chaque pixel d'aplat choisit, parmi les zones à moins de `recalage_px`, celle dont la couleur est la plus proche
    de la sienne. Les autres pixels (traits, étiquettes, pictogrammes) suivent l'aplat le plus proche, puis la
    limite y est tendue : sous une étiquette, elle joint en ligne droite les deux points où elle disparaît."""
    ids = [int(i) for i in np.unique(etiq) if i]
    if len(ids) < 2:
        return etiq
    _, (li, co) = ndimage.distance_transform_edt(~aplat, return_indices=True)
    pleine = couleur[li, co]
    ecarts = np.full((len(ids),) + etiq.shape, np.inf, np.float32)
    for n, i in enumerate(ids):
        coeur = (etiq == i) & aplat
        if not coeur.any():
            coeur = etiq == i
        teinte = np.median(couleur[coeur], axis=0)
        proche = ndimage.distance_transform_edt(etiq != i) <= r["recalage_px"]
        ecart = ndimage.median_filter(np.linalg.norm(pleine - teinte, axis=-1), r["recalage_mediane_px"])
        ecarts[n][proche] = ecart[proche]
    sortie = np.where(commune, np.array(ids)[ecarts.argmin(0)], 0)
    sortie = remplir(np.where(aplat, sortie, 0), commune)
    # Pixels cachés : un lissage répété (chaque pixel prend la zone la plus présente autour de lui) raccourcit la
    # limite jusqu'à la ligne droite.
    caches = commune & ndimage.binary_opening(~aplat, structure=np.ones((5, 5)))
    for _ in range(40):
        votes = np.stack([ndimage.gaussian_filter((sortie == i).astype(np.float32), 5, truncate=2.5) for i in ids])
        nouveau = np.where(caches, np.array(ids)[votes.argmax(0)], sortie)
        if (nouveau != sortie).sum() < 3:
            break
        sortie = nouveau
    for i in ids:                                   # une zone ne disparaît pas au recalage
        if not (sortie == i).any():
            return etiq
    return sortie


def partage(relief, germes, commune):
    """Partage des eaux depuis des germes (0 = rien), limité à la commune ; tout pixel de la commune reçoit
    l'étiquette d'un germe."""
    dehors = int(germes.max()) + 1
    g = germes.astype(np.int32).copy()
    g[~commune] = dehors
    etiq = ndimage.watershed_ift(relief, g)
    etiq = np.where(commune & (etiq != dehors), etiq, 0)
    return remplir(etiq, commune)


def zone_de(etiq, pictos, ecole_de, k):
    """Zone de l'école k : celle qu'on lui a confiée, sinon celle où tombe son pictogramme."""
    if k in ecole_de:
        return ecole_de[k]
    col, lig = pictos[k]
    return int(etiq[int(round(lig)), int(round(col))])


def confier_ecoles(etiq, pictos):
    """Une zone sans pictogramme, voisine d'une zone qui en a plusieurs, reçoit l'école de cette zone dont
    le pictogramme est le plus près d'elle : le pictogramme est souvent posé au bord de son secteur, voire
    de l'autre côté de la limite (Primaire du Numérique à Boulogne)."""
    ecole_de = {}
    while True:
        zones = {k: zone_de(etiq, pictos, ecole_de, k) for k in range(len(pictos))}
        par_zone = {}
        for k, z in zones.items():
            par_zone.setdefault(z, []).append(k)
        sans = [i for i in np.unique(etiq) if i and i not in par_zone]
        choix = None
        for i in sans:
            voisins = {b if a == i else a for (a, b) in voisinages(etiq) if i in (a, b)}
            multi = [k for v in voisins for k in par_zone.get(v, []) if len(par_zone[v]) >= 2]
            if not multi:
                continue
            dist = ndimage.distance_transform_edt(etiq != i)
            k = min(multi, key=lambda k: dist[int(round(pictos[k][1])), int(round(pictos[k][0]))])
            d = dist[int(round(pictos[k][1])), int(round(pictos[k][0]))]
            if choix is None or d < choix[0]:
                choix = (d, k, int(i))
        if choix is None:
            return ecole_de
        ecole_de[choix[1]] = choix[2]


def absorber_sans_ecole(etiq, couleurs, pictos, ecole_de):
    """Une zone sans école rejoint un voisin (parmi ceux qui la bordent assez, le plus proche en teinte).
    On traite les plus petites d'abord."""
    while True:
        ids, tailles = np.unique(etiq[etiq > 0], return_counts=True)
        ecoles = {zone_de(etiq, pictos, ecole_de, k) for k in range(len(pictos))}
        sans = sorted((t, i) for i, t in zip(ids, tailles) if i not in ecoles)
        if not sans or len(ids) == 1:
            return etiq, ecole_de
        _, i = sans[0]
        long = {(b if a == i else a): n for (a, b), n in voisinages(etiq).items() if i in (a, b)}
        if not long:
            return etiq, ecole_de
        bord_max = max(long.values())
        cible = min((v for v, n in long.items() if n >= 0.2 * bord_max),
                    key=lambda v: np.linalg.norm(couleurs[v] - couleurs[i]))
        etiq = np.where(etiq == i, cible, etiq)


def recouper_multi_ecoles(etiq, relief, couleur, pictos, ecole_de, commune, r):
    """Zone de plusieurs écoles : partage des eaux limité à la zone, un germe par école. La coupe n'est
    gardée que si les deux côtés ont des teintes nettement différentes (au moins `fusion_voisins`,
    comme entre deux secteurs voisins) ; sinon la zone est un secteur commun, signalé à vérifier."""
    a_verifier = []
    suivant = int(etiq.max()) + 1
    yy, xx = np.ogrid[:etiq.shape[0], :etiq.shape[1]]
    for i in [i for i in np.unique(etiq) if i]:
        zone = etiq == i
        dedans = [k for k in range(len(pictos)) if zone_de(etiq, pictos, ecole_de, k) == i]
        if len(dedans) < 2:
            continue
        germes = np.zeros(etiq.shape, np.int32)
        for n, k in enumerate(dedans, 1):
            c, l = pictos[k]
            germes[(np.hypot(yy - l, xx - c) <= r["picto_rayon_px"]) & zone] = n
        parts = partage(relief, germes, zone)
        teintes = [np.median(couleur[parts == n], axis=0) for n in range(1, len(dedans) + 1) if (parts == n).any()]
        ecart = min((np.linalg.norm(a - b) for x, a in enumerate(teintes) for b in teintes[x + 1:]), default=0)
        if len(teintes) == len(dedans) and ecart >= r["fusion_voisins"]:
            for n in range(2, len(dedans) + 1):
                etiq = np.where(parts == n, suivant, etiq)
                suivant += 1
        else:
            a_verifier.append(i)
    return etiq, a_verifier


def d_un_seul_tenant(etiq, commune, pictos, ecoles_de_zone):
    """Chaque zone garde un seul morceau : celui de ses écoles (sinon le plus grand). Les îlots détachés
    (laissés par le filtre majoritaire ou une étiquette) reviennent à la zone qui les entoure."""
    sortie = etiq.copy()
    for i in [i for i in np.unique(etiq) if i]:
        cc, n = ndimage.label(etiq == i)
        if n <= 1:
            continue
        garder = set()
        for k in ecoles_de_zone.get(int(i), []):
            c, l = pictos[k]
            v = cc[int(round(l)), int(round(c))]
            if v:
                garder.add(int(v))
        if not garder:
            garder = {1 + int(np.argmax(ndimage.sum(etiq == i, cc, range(1, n + 1))))}
        sortie[(cc > 0) & ~np.isin(cc, list(garder))] = 0
    return remplir(sortie, commune)


def redresser(etiq, commune, rayon):
    """Filtre majoritaire (disque de `rayon` pixels), répété : les décrochements plus étroits que le disque
    disparaissent ; une zone que le filtre ferait disparaître garde ses pixels."""
    if rayon <= 0:
        return etiq
    ids = [i for i in np.unique(etiq) if i]
    y, x = np.ogrid[-rayon:rayon + 1, -rayon:rayon + 1]
    disque = (x * x + y * y <= rayon * rayon).astype(np.float32)
    for _ in range(2):
        votes = np.stack([ndimage.convolve((etiq == i).astype(np.float32), disque, mode="constant") for i in ids])
        nouveau = np.where(commune, np.array(ids)[votes.argmax(0)], 0)
        for i in ids:
            if not (nouveau == i).any():
                nouveau = np.where(etiq == i, i, nouveau)
        etiq = nouveau
    return etiq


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
        # L'arrondi des coordonnées (6 décimales) peut rendre un polygone invalide : on le répare.
        ll = _polygones(shapely.make_valid(transform(vers_lonlat, p)))
        sortie.append((z, ll, p.area * k * k))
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


def ecrire(dossier, sortie, cal, controle, contour_nom, pictos=(), origine="détectés"):
    feats = []
    for z, g, s in sortie:
        c = g.representative_point()
        col, lig = calage.lonlat_vers_pixel(cal["affine"], c.x, c.y)
        feats.append({"type": "Feature", "geometry": mapping(g), "properties": {
            "zone": z["id"], "couleur": z["couleur"], "surface_m2": round(s),
            "point_px": [round(float(col)), round(float(lig))],
            "pictogrammes": z["pictogrammes"], "a_verifier": z["a_verifier"]}})
    fc = {"type": "FeatureCollection", "format": FORMAT, "etape": "zones",
          "date": datetime.date.today().isoformat(), "image_sha256": cal["image"]["sha256"],
          "contour": contour_nom, "reglages": REGLAGES, "controle": controle,
          "pictogrammes": {"origine": origine, "px": [[round(c, 1), round(l, 1)] for c, l in pictos]},
          "features": feats}
    chemin = Path(dossier) / "zones.geojson"
    chemin.write_text(json.dumps(fc, ensure_ascii=False, separators=(",", ":")) + "\n", encoding="utf-8")
    return chemin


def ecrire_etiquettes(chemin, etiquettes):
    """Zones en image (PNG en niveaux de gris, valeur = numéro de zone, 0 = hors commune) : c'est ce que
    la page de validation corrige au pinceau, avant que secteurs.py ne revectorise."""
    if etiquettes.max() > 255:
        raise ValueError("plus de 255 zones : format d'image à revoir")
    Image.fromarray(etiquettes.astype(np.uint8), mode="L").save(chemin, optimize=True)
    return chemin


def lire_etiquettes(chemin):
    return np.asarray(Image.open(chemin).convert("L")).astype(int)


def apercu(img, etiquettes, sortie, cal, chemin, pictos=()):
    """Plan éclairci, limites des zones en noir, numéro de chaque zone (cadre rouge : à vérifier),
    pictogrammes des écoles repérés en bleu."""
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
        d.rectangle([col - 9, lig - 8, col + 9, lig + 8], fill=z["couleur"],
                    outline=(210, 40, 40) if z["a_verifier"] else (20, 20, 20), width=2 if z["a_verifier"] else 1)
        d.text((col - 3.5 * len(t), lig - 6), t, fill=(0, 0, 0))
    for col, lig in pictos:
        d.ellipse([col - 11, lig - 11, col + 11, lig + 11], outline=(30, 70, 220), width=2)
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
    imposes = meta.get("pictogrammes")           # pictogrammes corrigés à la main : [[col, lig], …]
    etiquettes, zones, pictos = segmenter(img, commune, pictos=[tuple(p) for p in imposes] if imposes else None)
    sortie = vectoriser(etiquettes, zones, cal, contour)
    geom = shape(contour["geometry"])
    lat = geom.centroid.y
    k = calage.facteur_echelle(lat)
    commune_m2 = transform(lambda x, y, z=None: calage.vers_mercator(x, y), geom).area * k * k
    ctrl = controles(sortie, commune_m2)
    contour_nom = Path(args.contour).name if args.contour else "geo.api.gouv.fr"
    ctrl["pictogrammes"] = len(pictos)
    ctrl["a_verifier"] = sum(1 for z, _, _ in sortie if z["a_verifier"])
    print(ecrire(dossier, sortie, cal, ctrl, contour_nom, pictos, "plan.json" if imposes else "détectés"))
    ecrire_etiquettes(dossier / "zones.png", etiquettes)
    print(json.dumps(ctrl, ensure_ascii=False))
    for z, _, s in sortie:
        print(f"  zone {z['id']:2d}  {z['couleur']}  {s / 1e4:6.1f} ha  écoles {len(z['pictogrammes'])}"
              + ("  à vérifier (plusieurs écoles sans limite visible)" if z["a_verifier"] else ""))
    if args.apercu:
        apercu(img, etiquettes, sortie, cal, args.apercu, pictos)
    return 0


if __name__ == "__main__":
    sys.exit(main())
