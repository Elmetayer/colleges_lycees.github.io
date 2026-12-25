"""Vérification des outils des plans image (outils/plans/) et des plans rangés dans plans/.

    python tests/verifier_plans.py                 calculs, fichiers des plans
    python tests/verifier_plans.py --reseau        + calage automatique refait avec le contour de geo.api.gouv.fr
    python tests/verifier_plans.py --navigateur    + page de calage dans Chromium (Playwright)

Options de mise au point hors ligne : --contour FICHIER (contour à la place de
geo.api.gouv.fr), --maplibre DOSSIER (dist de maplibre-gl servi à la place
d'unpkg), --sortie DOSSIER (calages et aperçus refaits, pour les garder).
Variable CHROMIUM : navigateur à utiliser à la place de celui de Playwright.
"""
from __future__ import annotations

import argparse
import functools
import http.server
import json
import math
import os
import sys
import tempfile
import threading
from pathlib import Path

RACINE = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(RACINE / "outils" / "plans"))
import calage  # noqa: E402
import zones  # noqa: E402
import rattacher  # noqa: E402

import numpy as np  # noqa: E402

ECART_REFAIT_MAX = 60.0   # m : calage automatique refait / calage rangé
echecs: list[str] = []


def verifier(cond, message):
    print(("OK      " if cond else "ÉCHEC   ") + message)
    if not cond:
        echecs.append(message)


def plans():
    return sorted(p.parent for p in (RACINE / "plans").glob("*/*/plan.json"))


def distance_m(lon1, lat1, lon2, lat2):
    x1, y1 = calage.vers_mercator(lon1, lat1)
    x2, y2 = calage.vers_mercator(lon2, lat2)
    return float(math.hypot(x1 - x2, y1 - y2) * calage.facteur_echelle((lat1 + lat2) / 2))


# ------------------------------------------------------------------ calculs

def test_calculs():
    aff = [6.27, 0.0055, 247269.0, 0.0085, -6.254, 6250796.0]
    pts = []
    for col, lig in [(50, 80), (700, 90), (380, 500), (60, 1000), (720, 990), (400, 1050)]:
        lon, lat = calage.pixel_vers_lonlat(aff, col, lig)
        pts.append({"nom": f"p{col}", "col": col, "lig": lig, "lon": float(lon), "lat": float(lat)})
    trouve = calage.ajuster_points(pts)
    verifier(np.allclose(trouve, aff, rtol=1e-6, atol=1e-3), "affine retrouvée à partir de 6 points exacts")
    verifier(max(calage.residus(trouve, pts)) < 0.01, "écarts nuls sur des points exacts")
    col, lig = calage.lonlat_vers_pixel(aff, *calage.pixel_vers_lonlat(aff, 123.4, 567.8))
    verifier(abs(col - 123.4) < 1e-6 and abs(lig - 567.8) < 1e-6, "aller-retour pixel → lon/lat → pixel")
    d = calage.decrire(aff, 764, 1080)
    verifier(abs(d["m_par_pixel"] - 4.12) < 0.02 and abs(d["rotation_deg"]) < 0.2, f"échelle et rotation décrites ({d})")
    try:
        calage.ajuster_points([{"col": i, "lig": i, "lon": 2 + i / 1000, "lat": 48 + i / 1000} for i in range(4)])
        verifier(False, "points alignés refusés")
    except ValueError:
        verifier(True, "points alignés refusés")
    # Un point déplacé de ~200 m doit être signalé.
    faux = [dict(p) for p in pts]
    faux[2]["lon"] += 200 / (calage.R * math.cos(math.radians(faux[2]["lat"]))) * 180 / math.pi
    cal = {"format": 1, "projection": "EPSG:3857", "methode": "points", "points": faux,
           "image": {"largeur": 764, "hauteur": 1080, "sha256": ""}, "affine": calage.ajuster_points(faux)}
    pb = calage.verifier(cal)
    verifier(any("p380" in x for x in pb), f"point faux signalé ({pb})")
    cal["affine"] = aff
    verifier(any("ne correspond pas aux points" in x for x in calage.verifier(cal)), "affine retouchée signalée")


def test_masque_synthetique():
    """Plan fabriqué : commune en aplats pastel striés de rues sombres, sur un fond coloré relié au bord."""
    from PIL import Image, ImageDraw
    im = Image.new("RGB", (400, 400), (205, 225, 190))       # fond de carte vert (parc)
    d = ImageDraw.Draw(im)
    d.rectangle([0, 300, 400, 400], fill=(170, 210, 235))     # fleuve, relié au bord
    poly = [(80, 60), (330, 90), (300, 330), (100, 300)]
    d.polygon(poly, fill=(200, 190, 245), outline=(60, 60, 60))
    d.polygon([(200, 75), (330, 90), (300, 330), (205, 315)], fill=(245, 200, 200), outline=(60, 60, 60))
    for x in range(90, 330, 25):
        d.line([(x, 60), (x, 330)], fill=(70, 70, 70), width=2)
    d.line(poly + [poly[0]], fill=(40, 40, 40), width=3)
    m = calage.masque_couleur(im)
    attendu = Image.new("1", im.size, 0)
    ImageDraw.Draw(attendu).polygon(poly, fill=1)
    a = np.asarray(attendu, bool)
    iou = (m & a).sum() / (m | a).sum()
    verifier(iou > 0.95, f"masque des aplats sur un plan fabriqué (recouvrement {iou:.3f}), fond et fleuve exclus")


def plan_fabrique():
    """Plan fabriqué, calé et avec son contour : 4 secteurs pastel (deux de teintes voisines), rues
    claires bordées de traits gris, étiquettes jaunes, un parc sous l'aplat d'un secteur, fond hors commune."""
    from PIL import Image, ImageDraw
    W = H = 420
    im = Image.new("RGB", (W, H), (214, 230, 200))
    d = ImageDraw.Draw(im)
    secteurs = {  # couleurs proches de celles des vrais plans
        "A": ((190, 192, 252), [(40, 40), (210, 40), (210, 210), (40, 210)]),
        "B": ((251, 182, 239), [(210, 40), (380, 40), (380, 210), (210, 210)]),
        "C": ((236, 210, 250), [(40, 210), (210, 210), (210, 380), (40, 380)]),   # voisine de B en teinte
        "D": ((193, 252, 186), [(210, 210), (380, 210), (380, 380), (210, 380)]),
    }
    for couleur, poly in secteurs.values():
        d.polygon(poly, fill=couleur)
    # Parc sous l'aplat A : même teinte, un peu plus sombre et plus verte.
    d.rectangle([60, 60, 140, 120], fill=(178, 190, 236))
    # Rues : chaussée claire teintée, bordée de gris, en quadrillage (y compris sur les limites).
    for x in range(40, 381, 34):
        d.line([(x, 40), (x, 380)], fill=(95, 95, 95), width=6)
        d.line([(x, 40), (x, 380)], fill=(245, 245, 245), width=3)
    for y in range(40, 381, 34):
        d.line([(40, y), (380, y)], fill=(95, 95, 95), width=6)
        d.line([(40, y), (380, y)], fill=(245, 245, 245), width=3)
    # Étiquettes jaunes avec du texte, et pictogrammes (à l'échelle des vrais plans : 0,4 % de la commune).
    for x, y in ((70, 150), (250, 90), (90, 300), (300, 300)):
        d.rectangle([x, y, x + 36, y + 13], fill=(255, 255, 190))
        d.text((x + 3, y + 1), "Ecole", fill=(30, 30, 30))
        d.ellipse([x - 14, y + 4, x - 2, y + 16], fill=(120, 70, 40), outline=(255, 255, 255))
    d.line([(40, 40), (380, 40), (380, 380), (40, 380), (40, 40)], fill=(40, 40, 40), width=3)
    aff = [6.0, 0.0, 256000.0, 0.0, -6.0, 6243000.0]
    lonlat = lambda pts: [list(map(float, calage.pixel_vers_lonlat(aff, x, y))) for x, y in pts]
    contour = {"type": "Feature", "properties": {"code": "00000"},
               "geometry": {"type": "Polygon", "coordinates": [lonlat([(40, 40), (380, 40), (380, 380), (40, 380), (40, 40)])]}}
    verites = {k: lonlat(p + [p[0]]) for k, (_, p) in secteurs.items()}
    cal = {"affine": aff, "image": {"sha256": "", "largeur": W, "hauteur": H}}
    return im, cal, contour, verites


def test_zones_synthetique():
    from shapely.geometry import Polygon
    im, cal, contour, verites = plan_fabrique()
    commune = zones.masque_commune(cal, contour, im.width, im.height)
    etiq, zs, pictos = zones.segmenter(im, commune)
    verifier(len(pictos) == 4, f"plan fabriqué : {len(pictos)} pictogrammes d'écoles repérés, 4 attendus")
    sortie = zones.vectoriser(etiq, zs, cal, contour)
    verifier(len(sortie) == 4, f"zones d'un plan fabriqué : {len(sortie)} trouvées, 4 attendues")
    for nom, coords in verites.items():
        v = Polygon(coords)
        meilleur = max((g.intersection(v).area / g.union(v).area for _, g, _ in sortie), default=0)
        verifier(meilleur > 0.9, f"plan fabriqué : secteur {nom} retrouvé (recouvrement {meilleur:.3f})")
    geom = Polygon(contour["geometry"]["coordinates"][0])
    k = calage.facteur_echelle(geom.centroid.y)
    commune_m2 = zones.transform(lambda x, y: calage.vers_mercator(x, y), geom).area * k * k
    c = zones.controles(sortie, commune_m2)
    verifier(abs(c["couverture"] - 1) < 0.005 and c["chevauchement"] < 1e-4 and c["invalides"] == 0,
             f"plan fabriqué : pavage sans trou ni chevauchement ({c})")
    verifier(all(len(z["pictogrammes"]) == 1 for z in zs), "plan fabriqué : une école par zone")
    # Limites calées sur la rue qui sépare les secteurs (colonne et ligne 210), hors des étiquettes.
    ecart = max(min(abs(c - 210) for c in np.flatnonzero(np.diff(etiq[l, 60:360])) + 61) for l in list(range(50, 85)) + list(range(330, 370)))
    verifier(ecart <= 3, f"plan fabriqué : limites à {ecart} pixels au plus du milieu de la rue")
    # Règle « pas de zone sans école » : sans le pictogramme du secteur D, D rejoint un voisin.
    etiq, zs, _ = zones.segmenter(im, commune, pictos=[p for p in pictos if not (p[0] > 210 and p[1] > 210)])
    verifier(len(zs) == 3 and all(z["pictogrammes"] for z in zs), f"plan fabriqué : zone sans école rattachée à un voisin ({len(zs)} zones)")


# ------------------------------------------------------------------ plans rangés

def test_plans(reseau=False, contour=None, sortie=None, annuaire=False):
    liste = plans()
    verifier(len(liste) >= 1, f"{len(liste)} plan(s) dans plans/")
    for dossier in liste:
        nom = dossier.relative_to(RACINE)
        meta = json.loads((dossier / "plan.json").read_text(encoding="utf-8"))
        manque = {"commune", "ville", "niveaux", "rentree", "source", "page", "image", "recupere_le"} - set(meta)
        verifier(not manque, f"{nom}/plan.json complet{' (manque ' + ', '.join(sorted(manque)) + ')' if manque else ''}")
        image = dossier / meta["image"]
        verifier(image.exists(), f"{nom} : image {meta['image']} présente")
        fichier = dossier / "calage.json"
        if not fichier.exists():
            print(f"NOTE    {nom} : pas encore calé")
            continue
        cal = json.loads(fichier.read_text(encoding="utf-8"))
        pb = calage.verifier(cal, image if image.exists() else None)
        verifier(not pb, f"{nom}/calage.json valide{' : ' + ' ; '.join(pb) if pb else ''}")
        verifier(cal.get("commune") in (None, meta["commune"]), f"{nom} : même commune dans plan.json et calage.json")
        if cal.get("methode") == "auto":
            verifier(cal.get("recouvrement", 0) >= 0.9, f"{nom} : recouvrement du calage automatique ≥ 0,9 ({cal.get('recouvrement')})")
        if reseau and image.exists():
            refaire_auto(nom, image, meta["commune"], cal, contour, sortie)
        fz = dossier / "zones.geojson"
        if not fz.exists():
            print(f"NOTE    {nom} : zones pas encore tracées")
            continue
        z = json.loads(fz.read_text(encoding="utf-8"))
        c = z.get("controle", {})
        verifier(z.get("format") == 1 and z.get("image_sha256") == cal["image"]["sha256"],
                 f"{nom}/zones.geojson : format et image du calage")
        verifier(len(z["features"]) == c.get("zones") and len(z["features"]) >= 2, f"{nom} : {len(z['features'])} zones")
        verifier(abs(c.get("couverture", 0) - 1) < 0.01 and c.get("chevauchement", 1) < 1e-4 and c.get("invalides", 1) == 0,
                 f"{nom} : zones sans trou ni chevauchement ({c})")
        if z.get("pictogrammes", {}).get("px"):
            vides = [f["properties"]["zone"] for f in z["features"] if not f["properties"].get("pictogrammes")]
            verifier(not vides, f"{nom} : chaque zone a au moins une école{' (vides : ' + str(vides) + ')' if vides else ''}")
        if reseau and image.exists():
            refaire_zones(nom, dossier, z, contour, sortie)
        if annuaire:
            relire_ecoles(nom, dossier, meta, sortie)
        fv = dossier / "validation.json"
        if fv.exists():
            v = json.loads(fv.read_text(encoding="utf-8"))
            verifier(v.get("image_sha256") == cal["image"]["sha256"] and (dossier / v.get("etiquettes", "zones.png")).exists(),
                     f"{nom}/validation.json : image du calage et image des zones présentes")


def refaire_auto(nom, image, commune, cal, contour, sortie):
    from PIL import Image
    img = Image.open(image)
    feat = calage.charger_contour(commune, contour)
    aff, iou = calage.caler_auto(calage.masque_couleur(img), feat)
    w, h = img.width, img.height
    ecarts = [distance_m(*a, *b) for a, b in zip(calage.coins(aff, w, h), calage.coins(cal["affine"], w, h))]
    print(f"        {nom} : refait avec {'le fichier ' + contour if contour else 'geo.api.gouv.fr'}, recouvrement {iou:.4f}, "
          f"écart aux coins {', '.join(f'{e:.0f}' for e in ecarts)} m")
    verifier(iou >= 0.9, f"{nom} : calage automatique refait, recouvrement ≥ 0,9")
    verifier(max(ecarts) <= ECART_REFAIT_MAX, f"{nom} : calage refait à moins de {ECART_REFAIT_MAX:.0f} m du calage rangé")
    if sortie:
        dest = Path(sortie) / str(nom).replace("/", "_")
        dest.mkdir(parents=True, exist_ok=True)
        nouveau = calage.nouveau_calage(image, w, h, aff, "auto", commune=str(commune), recouvrement=round(iou, 4),
                                        contour=Path(contour).name if contour else "geo.api.gouv.fr")
        nouveau["image"]["fichier"] = image.name
        (dest / "calage.json").write_text(json.dumps(nouveau, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
        calage.apercu(nouveau, image, feat, str(dest / "apercu.png"))


def refaire_zones(nom, dossier, rangees, contour, sortie):
    """Retrace les zones (avec le contour de geo.api.gouv.fr en CI) et les compare aux zones rangées."""
    from shapely.geometry import shape
    import shutil
    tmp = Path(tempfile.mkdtemp())
    for f in ("plan.json", "calage.json"):
        shutil.copy(dossier / f, tmp / f)
    meta = json.loads((dossier / "plan.json").read_text(encoding="utf-8"))
    shutil.copy(dossier / meta["image"], tmp / meta["image"])
    args = [str(tmp), "--apercu", str(tmp / "zones.png")] + (["--contour", contour] if contour else [])
    zones.main(args)
    nouvelles = json.loads((tmp / "zones.geojson").read_text(encoding="utf-8"))
    a = [shape(f["geometry"]) for f in rangees["features"]]
    b = [shape(f["geometry"]) for f in nouvelles["features"]]
    verifier(len(a) == len(b), f"{nom} : zones retracées, même nombre ({len(b)} / {len(a)})")
    pires = min(max(x.intersection(y).area / x.union(y).area for y in b) for x in a)
    verifier(pires >= 0.9, f"{nom} : chaque zone rangée retrouvée au retraçage (pire recouvrement {pires:.3f})")
    if sortie:
        dest = Path(sortie) / str(nom).replace("/", "_")
        dest.mkdir(parents=True, exist_ok=True)
        shutil.copy(tmp / "zones.geojson", dest / "zones.geojson")
        shutil.copy(tmp / "zones.png", dest / "zones.png")


def relire_ecoles(nom, dossier, meta, sortie):
    """Relit les écoles dans l'annuaire et les compare à ecoles.json (une école ouverte ou fermée depuis
    est signalée, sans échec : il faut alors refaire le rattachement)."""
    ecoles = rattacher.lire_annuaire(meta["commune"], meta["niveaux"])
    verifier(len(ecoles) >= 1, f"{nom} : {len(ecoles)} écoles dans l'annuaire")
    if sortie:
        dest = Path(sortie) / str(nom).replace("/", "_")
        dest.mkdir(parents=True, exist_ok=True)
        rattacher.ecrire_ecoles(dest, meta, ecoles)
    print("        ecoles.json relu :", json.dumps(ecoles, ensure_ascii=False))
    f = dossier / "ecoles.json"
    if f.exists():
        avant = {e["uai"] for e in json.loads(f.read_text(encoding="utf-8"))["ecoles"]}
        apres = {e["uai"] for e in ecoles}
        if avant != apres:
            print(f"NOTE    {nom} : l'annuaire a changé (en plus : {sorted(apres - avant)}, en moins : {sorted(avant - apres)})")


# ------------------------------------------------------------------ page de calage

def test_navigateur(maplibre=None, racine=RACINE):
    """Page de calage, servie depuis le dépôt ou depuis le site publié (publier.py : mêmes chemins)."""
    from playwright.sync_api import sync_playwright
    dossier = plans()[0]
    image = dossier / "plan.jpg"
    ref = json.loads((dossier / "calage.json").read_text(encoding="utf-8"))["affine"]

    class Silencieux(http.server.SimpleHTTPRequestHandler):
        def log_message(self, *a):
            pass
    serveur = http.server.ThreadingHTTPServer(("127.0.0.1", 0), functools.partial(Silencieux, directory=str(racine)))
    threading.Thread(target=serveur.serve_forever, daemon=True).start()
    url = f"http://127.0.0.1:{serveur.server_port}/outils/plans/calage.html"
    erreurs = []
    with sync_playwright() as p, tempfile.TemporaryDirectory() as tmp:
        nav = p.chromium.launch(executable_path=os.environ.get("CHROMIUM") or None)
        page = nav.new_page(viewport={"width": 1400, "height": 900}, accept_downloads=True)
        page.on("pageerror", lambda e: erreurs.append(str(e)))
        if maplibre:
            page.route("https://unpkg.com/maplibre-gl@*/dist/**",
                       lambda r: r.fulfill(path=str(Path(maplibre) / r.request.url.rsplit("/", 1)[1])))
            page.route("https://tiles.openfreemap.org/**", lambda r: r.fulfill(
                content_type="application/json", body=json.dumps({"version": 8, "sources": {}, "layers": []})))
        page.goto(url)
        page.wait_for_function("window.calagePlan && window.calagePlan.carte")
        page.set_input_files("#fichier-image", str(image))
        page.wait_for_function("window.calagePlan.etat.sha256")
        verifier(page.evaluate("window.calagePlan.etat.sha256") == calage.empreinte(image), "page : empreinte de l'image calculée comme en Python")


        def paire(col, lig, lon, lat):
            # Le tableau des points grandit et réduit la vue : on recadre l'image avant chaque clic.
            boite = page.locator("#toile").bounding_box()
            carte_boite = page.locator("#carte").bounding_box()
            x, y = page.evaluate("([c, l]) => { window.calagePlan.cadrer(); return window.calagePlan.versEcran(c, l); }", [col, lig])
            page.mouse.click(boite["x"] + x, boite["y"] + y)
            # Clic réel sur la carte : on la centre sur le repère au zoom 18 (moins d'un mètre par pixel).
            mx, my = page.evaluate("([lon, lat]) => { const c = window.calagePlan.carte; c.jumpTo({ center: [lon, lat], zoom: 18 });"
                                   " const p = c.project([lon, lat]); return [p.x, p.y]; }", [lon, lat])
            page.mouse.click(carte_boite["x"] + mx, carte_boite["y"] + my)

        reperes = [(60, 140), (700, 150), (380, 560), (100, 960), (690, 900), (420, 1000)]
        for col, lig in reperes:
            lon, lat = calage.pixel_vers_lonlat(ref, col, lig)
            paire(col, lig, float(lon), float(lat))
        verifier(page.locator("#points tr").count() == len(reperes), f"page : {len(reperes)} paires de points saisies")
        aff = page.evaluate("window.calagePlan.affine()")
        ecarts = [distance_m(*a, *b) for a, b in zip(calage.coins(aff, 764, 1080), calage.coins(ref, 764, 1080))]
        # Les clics tombent au pixel d'écran près (≈ 1,5 pixel d'image à cette taille, soit quelques mètres).
        verifier(max(ecarts) < 25, f"page : calage par les points conforme (écart aux coins {max(ecarts):.1f} m)")
        verifier(page.locator("td.loin").count() == 0, "page : aucun point signalé sur des repères justes")
        # Un repère faux (~300 m) doit apparaître en rouge et faire échouer la vérification Python.
        lon, lat = calage.pixel_vers_lonlat(ref, 250, 700)
        paire(250, 700, float(lon) + 0.004, float(lat))
        verifier(page.locator("td.loin").count() >= 1, "page : repère faux signalé en rouge")
        page.locator("#points tr").nth(len(reperes)).locator("input").fill("repère faux")
        with page.expect_download() as tele:
            page.click("#exporter")
        chemin = Path(tmp) / "calage.json"
        tele.value.save_as(chemin)
        cal = json.loads(chemin.read_text(encoding="utf-8"))
        verifier(cal["methode"] == "points" and len(cal["points"]) == len(reperes) + 1, "page : calage.json enregistré avec les points")
        pb = calage.verifier(cal, image)
        verifier(any("repère faux" in x for x in pb) and not any("empreinte" in x or "ne correspond pas" in x for x in pb),
                 f"page : le fichier enregistré passe la vérification Python, sauf le repère faux ({pb})")
        page.locator("#points tr").nth(len(reperes)).locator("button").click()
        verifier(page.locator("td.loin").count() == 0, "page : repère faux supprimé")
        nav.close()
    serveur.shutdown()
    verifier(not erreurs, f"page : aucune erreur JavaScript{' (' + ' ; '.join(erreurs) + ')' if erreurs else ''}")


def test_validation(maplibre=None, contour=None, racine=RACINE):
    """Page de validation : recoupe, fusion annulée, pinceau, écoles, validation, enregistrement, puis
    secteurs.py sur les fichiers enregistrés."""
    import shutil
    from playwright.sync_api import sync_playwright
    import secteurs
    dossier = next((d for d in plans() if (d / "validation.json").exists()), None)
    if dossier is None:
        print("NOTE    aucun plan avec validation.json : page de validation non testée")
        return
    rel = dossier.relative_to(RACINE).as_posix()

    class Silencieux(http.server.SimpleHTTPRequestHandler):
        def log_message(self, *a):
            pass
    serveur = http.server.ThreadingHTTPServer(("127.0.0.1", 0), functools.partial(Silencieux, directory=str(racine)))
    threading.Thread(target=serveur.serve_forever, daemon=True).start()
    erreurs = []
    with sync_playwright() as p, tempfile.TemporaryDirectory() as tmp:
        nav = p.chromium.launch(executable_path=os.environ.get("CHROMIUM") or None)
        page = nav.new_page(viewport={"width": 1500, "height": 900}, accept_downloads=True)
        page.on("pageerror", lambda e: erreurs.append(str(e)))
        if maplibre:
            page.route("https://unpkg.com/maplibre-gl@*/dist/**",
                       lambda r: r.fulfill(path=str(Path(maplibre) / r.request.url.rsplit("/", 1)[1])))
            page.route("https://tiles.openfreemap.org/**", lambda r: r.fulfill(
                content_type="application/json", body=json.dumps({"version": 8, "sources": {}, "layers": []})))
        page.goto(f"http://127.0.0.1:{serveur.server_port}/outils/plans/validation.html?plan={rel}")
        page.wait_for_function("window.validationPlan && window.validationPlan.E.etiq && document.querySelectorAll('.zone').length > 0")
        V = "window.validationPlan"
        n0 = page.locator(".zone").count()
        val = json.loads((dossier / "validation.json").read_text(encoding="utf-8"))
        verifier(n0 == len(val["zones"]), f"validation : {n0} zones listées")
        verifier(page.evaluate(f"{V}.E.ecoles.length") == len(json.loads((dossier / "ecoles.json").read_text(encoding="utf-8"))["ecoles"]),
                 "validation : écoles de ecoles.json chargées")
        # Clic réel sur le plan : choisit la zone sous le pictogramme de la première école.
        e0 = page.evaluate(f"{V}.E.ecoles[0]")
        boite = page.locator("#toile").bounding_box()
        x, y = page.evaluate(f"([c, l]) => {V}.versEcran(c, l)", [e0["col"], e0["lig"]])
        page.mouse.click(boite["x"] + x, boite["y"] + y)
        z0 = page.evaluate(f"([c, l]) => {V}.zoneEn(c, l)", [e0["col"], e0["lig"]])
        verifier(page.evaluate(f"{V}.E.choisie") == z0 and page.locator(f".zone.choisie[data-zone='{z0}']").count() == 1,
                 "validation : clic sur le plan, zone choisie et surlignée dans la liste")
        # Recoupe de la zone à vérifier qui a deux écoles, par un trait entre leurs pictogrammes.
        multi = [z for z in val["zones"] if len(z["uai"]) >= 2]
        if multi:
            z = multi[0]
            pos = page.evaluate(f"(u) => {V}.E.ecoles.filter(e => u.includes(e.uai)).map(e => [e.col, e.lig])", z["uai"])
            (c1, l1), (c2, l2) = pos[:2]
            mc, ml, dc, dl = (c1 + c2) / 2, (l1 + l2) / 2, -(l2 - l1), (c2 - c1)   # perpendiculaire au milieu
            k = 400 / max(1e-6, math.hypot(dc, dl))
            trait = [[mc - dc * k, ml - dl * k], [mc + dc * k, ml + dl * k]]
            nb = page.evaluate(f"([n, t]) => {V}.recouper(n, t)", [z["zone"], trait])
            zs = page.evaluate(f"(u) => u.map(x => [...{V}.E.zones].find(([n, z]) => z.uai.includes(x))[0])", z["uai"][:2])
            verifier(nb >= 2 and zs[0] != zs[1], f"validation : zone {z['zone']} recoupée ({nb} morceaux), une école de chaque côté")
        n1 = page.locator(".zone").count()
        # Fusion puis annulation.
        ids = page.evaluate(f"[...{V}.E.zones.keys()].sort((a, b) => a - b)")
        page.evaluate(f"([a, b]) => {V}.fusionner(a, b)", ids[:2])
        verifier(page.locator(".zone").count() == n1 - 1, "validation : fusion de deux zones")
        page.click("#annuler")
        verifier(page.locator(".zone").count() == n1, "validation : fusion annulée")
        # Pinceau : quelques pixels passent d'une zone à sa voisine.
        page.evaluate(f"(n) => {{ {V}.E.choisie = n; }}", ids[0])
        e1 = page.evaluate(f"(n) => {{ const E = {V}.E; for (let i = 0; i < E.etiq.length; i++) if (E.etiq[i] && E.etiq[i] !== n && E.etiq[i - 1] === n) return [i % E.W, Math.floor(i / E.W)]; }}", ids[0])
        page.evaluate(f"([c, l]) => {{ {V}.peindre(c, l, 3); {V}.nettoyer(); }}", e1)
        verifier(page.evaluate(f"([c, l]) => {V}.zoneEn(c, l)", e1) == ids[0], "validation : pinceau")
        # Zone coupée : un coup de pinceau au milieu d'une autre zone est signalé ; repeint, l'avertissement disparaît.
        coupees = lambda: page.locator(".marque.coupee").count()
        verifier(coupees() == 0 and page.locator("#morceaux").is_hidden(), "validation : zones d'un seul tenant, pas d'avertissement")
        cible = page.evaluate(f"(n) => {{ const V = {V}, E = V.E; for (let l = 10; l < E.H - 10; l++) for (let c = 10; c < E.W - 10; c++) {{ const z = V.zoneEn(c, l); if (z && z !== n && [-9, 9].every((d) => V.zoneEn(c + d, l) === z && V.zoneEn(c, l + d) === z && V.zoneEn(c + d, l + d) === z && V.zoneEn(c + d, l - d) === z)) return [c, l, z]; }} }}", ids[0])
        peindre = lambda n: page.evaluate(f"([c, l, n]) => {{ {V}.E.choisie = n; {V}.peindre(c, l, 4); {V}.nettoyer(); }}", [cible[0], cible[1], n])
        peindre(ids[0])
        verifier(coupees() == 1 and "plusieurs morceaux" in page.locator("#morceaux").inner_text(), f"validation : zone en plusieurs morceaux signalée ({page.locator('#morceaux').inner_text()})")
        peindre(cible[2])
        verifier(coupees() == 0 and page.locator("#morceaux").is_hidden(), "validation : avertissement levé une fois le morceau rendu")
        # Écoles : retirer puis remettre ; une zone sans école ne se valide pas.
        u0 = page.evaluate(f"(n) => {V}.E.zones.get(n).uai[0]", ids[0])
        page.evaluate(f"([n, u]) => {V}.retirerEcole(n, u)", [ids[0], u0])
        page.evaluate(f"(n) => {V}.valider(n, true)", ids[0])
        verifier(page.evaluate(f"(n) => {V}.E.zones.get(n).statut", ids[0]) != "valide", "validation : zone sans école refusée")
        page.evaluate(f"([n, u]) => {V}.ajouterEcole(n, u)", [ids[0], u0])
        # Tout valider (cases à cocher), puis enregistrer.
        for case in page.locator(".zone input[type=checkbox]").all():
            if not case.is_checked():
                case.check()
        verifier(page.locator(".marque.valide").count() == page.locator(".zone").count(), "validation : toutes les zones validées")
        copie = Path(tmp) / "plan"
        shutil.copytree(dossier, copie)
        recus = []
        page.on("download", lambda d: recus.append(d))
        page.click("#exporter")
        for _ in range(50):
            if len(recus) >= 2:
                break
            page.wait_for_timeout(100)
        for t in recus:
            t.save_as(copie / t.suggested_filename)
        verifier((copie / "zones-corrigees.png").exists() and json.loads((copie / "validation.json").read_text())["etiquettes"] == "zones-corrigees.png",
                 "validation : zones-corrigees.png et validation.json enregistrés")
        fc, pb, notes = secteurs.construire(copie, contour)
        verifier(fc is not None and not pb and fc["complet"], f"validation : secteurs.py accepte l'enregistrement ({pb}, {notes})")
        if fc:
            verifier(len(fc["features"]) == n1 and abs(fc["controle"]["couverture"] - 1) < 0.01 and fc["controle"]["chevauchement"] < 1e-4,
                     f"validation : {len(fc['features'])} secteurs sans trou ni chevauchement")
        nav.close()
    serveur.shutdown()
    verifier(not erreurs, f"validation : aucune erreur JavaScript{' (' + ' ; '.join(erreurs) + ')' if erreurs else ''}")


def test_secteurs_controles(contour=None):
    """secteurs.py refuse une zone sans école et une école dans deux zones."""
    import shutil
    import secteurs
    dossier = next((d for d in plans() if (d / "validation.json").exists()), None)
    if dossier is None:
        return
    with tempfile.TemporaryDirectory() as tmp:
        copie = Path(tmp) / "plan"
        shutil.copytree(dossier, copie)
        v = json.loads((copie / "validation.json").read_text(encoding="utf-8"))
        v["zones"][0]["uai"], v["zones"][1]["uai"] = [], v["zones"][1]["uai"] + v["zones"][2]["uai"]
        (copie / "validation.json").write_text(json.dumps(v), encoding="utf-8")
        _, pb, _ = secteurs.construire(copie, contour)
        verifier(any("sans école" in x for x in pb) and any("deux zones" in x for x in pb),
                 f"secteurs.py : zone sans école et école en double refusées ({pb})")


def test_site_publie(maplibre=None, contour=None):
    """Pages publiées sur le site par publier.py : mêmes tests que dans le dépôt, plus la liste des plans
    (validation.html sans ?plan)."""
    import publier
    from playwright.sync_api import sync_playwright
    with tempfile.TemporaryDirectory() as tmp:
        site = Path(tmp)
        n = publier.publier(site)
        index = json.loads((site / "plans" / "index.json").read_text(encoding="utf-8"))
        verifier(n["plans"] == len(plans()) and all((site / p["dossier"] / "plan.json").exists() for p in index),
                 f"publier.py : pages et {n['plans']} plan(s) copiés dans le site")
        print("--- pages servies depuis le site publié")
        test_navigateur(maplibre, site)
        test_validation(maplibre, contour, site)

        class Silencieux(http.server.SimpleHTTPRequestHandler):
            def log_message(self, *a):
                pass
        serveur = http.server.ThreadingHTTPServer(("127.0.0.1", 0), functools.partial(Silencieux, directory=str(site)))
        threading.Thread(target=serveur.serve_forever, daemon=True).start()
        with sync_playwright() as p:
            nav = p.chromium.launch(executable_path=os.environ.get("CHROMIUM") or None)
            page = nav.new_page()
            if maplibre:
                page.route("https://unpkg.com/maplibre-gl@*/dist/**",
                           lambda r: r.fulfill(path=str(Path(maplibre) / r.request.url.rsplit("/", 1)[1])))
            page.goto(f"http://127.0.0.1:{serveur.server_port}/outils/plans/validation.html")
            page.wait_for_selector("ul.plans a", timeout=15000)
            liens = page.eval_on_selector_all("ul.plans a", "l => l.map((a) => a.getAttribute('href'))")
            verifier(len(liens) == sum(1 for p in index if p["zones"]) and all(x.startswith("?plan=plans%2F") for x in liens),
                     f"validation.html sans ?plan : liste des plans publiés ({liens})")
            nav.close()
        serveur.shutdown()


def ecoles_annuaire(dossier):
    """Tableau des écoles comme pipeline/ecoles.py le donne (uai, nom, niveau, secteur, dep, commune, lon, lat),
    d'après ecoles.json du plan : de quoi faire tourner pipeline/secteurs_ecoles.py sans télécharger l'annuaire."""
    import pandas as pd
    meta = json.loads((dossier / "plan.json").read_text(encoding="utf-8"))
    ecoles = json.loads((dossier / "ecoles.json").read_text(encoding="utf-8"))["ecoles"]
    niveau = lambda e: "primaire" if e["maternelle"] and e["elementaire"] else "maternelle" if e["maternelle"] else "elementaire"
    return pd.DataFrame([{"uai": e["uai"], "nom": e["nom"], "niveau": niveau(e), "secteur": "public", "dep": meta["commune"][:2],
                          "commune": meta["ville"], "lon": e["lon"], "lat": e["lat"]} for e in ecoles])


def test_integration_site(contour=None, reseau=False):
    """Étape 4 : les plans déclarés dans pipeline/secteurs_ecoles.py (VILLES, clé « plans ») existent et correspondent
    à leur ville ; un plan validé est publié (zones, UAI, contrôles, index, sources) ; un plan absent ou incomplet ne
    l'est pas. Le plan rangé est d'abord validé d'office (copie) pour tester la chaîne avant la validation à la main."""
    import shutil
    import secteurs as SE  # outils/plans/secteurs.py (pipeline/ a aussi un secteurs.py : ajouté après)
    sys.path.append(str(RACINE / "pipeline"))
    import secteurs_ecoles as S
    villes = {vid: v for vid, v in S.VILLES.items() if v.get("plans")}
    verifier(bool(villes), f"secteurs_ecoles.VILLES : villes à plans {sorted(villes)}")
    verifier(all(not k.startswith("secteurs_" + vid.split("-", 1)[1]) for vid in villes for k in S.sources()),
             "secteurs_ecoles.sources() : rien à télécharger pour les villes à plans")
    for vid, v in villes.items():
        for rel in v["plans"]:
            dossier = S.PLANS / rel
            meta = json.loads((dossier / "plan.json").read_text(encoding="utf-8"))
            verifier(meta["commune"][:2] == v["dep"] and meta["ville"] in v["communes"] and meta["source"] == v["source"],
                     f"{vid} : plan {rel} de la même ville ({meta['commune']} {meta['ville']}, {meta['source']})")
            df = ecoles_annuaire(dossier)
            log = lambda *_: None
            if (dossier / "secteurs.geojson").exists():
                pb = []
                res = S.construire_plan(vid, v, df, pb, log)
                verifier(res is not None and not pb, f"{vid} : plan validé {rel} publié ({pb})")
                if res:
                    for niv in res[1]["niveaux"]:
                        c = res[1][niv]
                        verifier(c["rattachement"] >= 0.95 and c["couverture"] >= 0.9 and c["coherence"] >= 0.9,
                                 f"{vid} {niv} : contrôles du site {{rattachement {c['rattachement']}, couverture {c['couverture']}, cohérence {c['coherence']}}}")
            if not (contour or reseau):
                continue
            with tempfile.TemporaryDirectory() as tmp:
                racine = Path(tmp)
                copie = racine / rel
                shutil.copytree(dossier, copie)
                (copie / "secteurs.geojson").unlink(missing_ok=True)
                pb = []
                verifier(S.construire_plan(vid, v, df, pb, log, racine) is None and not pb, f"{vid} : plan non validé non publié, sans erreur")
                val = json.loads((copie / "validation.json").read_text(encoding="utf-8"))
                for z in val["zones"]:
                    z["statut"] = "valide"
                (copie / "validation.json").write_text(json.dumps(val), encoding="utf-8")
                fc, pbs, _ = SE.construire(copie, contour)
                verifier(fc is not None and fc["complet"] and not pbs, f"{vid} : secteurs.py sur le plan validé d'office ({pbs})")
                if not fc:
                    continue
                (copie / "secteurs.geojson").write_text(json.dumps(fc), encoding="utf-8")
                res = S.construire_plan(vid, v, df, pb, log, racine)
                verifier(res is not None and not pb, f"{vid} : plan validé publié ({pb})")
                if not res:
                    continue
                feats, m = res
                verifier(len(feats) == len(fc["features"]) and all(f["properties"]["uais"] for f in feats)
                         and all(f["properties"]["niveau"] in m["niveaux"] for f in feats),
                         f"{vid} : {len(feats)} zones publiées, toutes rattachées à une école")
                c = m[m["niveaux"][0]]
                verifier(c["rattachement"] == 1.0 and c["couverture"] >= 0.9 and c["coherence"] >= 0.9 and c["annee"] == f"{meta['rentree']}-{meta['rentree'] + 1}",
                         f"{vid} : contrôles {{rattachement {c['rattachement']}, couverture {c['couverture']}, cohérence {c['coherence']}, année {c['annee']}}}")
                verifier(m["methode"] == "plan" and "la mairie fait foi" in m["mention"], f"{vid} : mention « {m['mention']} »")
                src = S.sources_plans({vid: dict(m, source=v["source"], licence=v["licence"], ville=v["communes"][0])})
                verifier(len(src) == 1 and src[0]["ville"]["methode"] == "plan" and src[0]["ville"]["niveaux"] == m["niveaux"] and src[0]["page"],
                         f"{vid} : source décrite pour les pages Sources et Suivi ({src[0]['cle'] if src else '—'})")
                fc["complet"] = False
                (copie / "secteurs.geojson").write_text(json.dumps(fc), encoding="utf-8")
                pb = []
                verifier(S.construire_plan(vid, v, df, pb, log, racine) is None and pb, f"{vid} : plan incomplet refusé ({pb})")


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--reseau", action="store_true")
    ap.add_argument("--navigateur", action="store_true")
    ap.add_argument("--contour")
    ap.add_argument("--maplibre")
    ap.add_argument("--sortie")
    args = ap.parse_args()
    test_calculs()
    test_masque_synthetique()
    test_zones_synthetique()
    test_plans(args.reseau or bool(args.contour), args.contour, args.sortie, annuaire=args.reseau)
    test_secteurs_controles(args.contour)
    test_integration_site(args.contour, args.reseau)
    if args.navigateur:
        test_navigateur(args.maplibre)
        test_validation(args.maplibre, args.contour)
        test_site_publie(args.maplibre, args.contour)
    print(f"\n{len(echecs)} échec(s)")
    return 1 if echecs else 0


if __name__ == "__main__":
    sys.exit(main())
