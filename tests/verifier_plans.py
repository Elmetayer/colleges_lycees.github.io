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


# ------------------------------------------------------------------ plans rangés

def test_plans(reseau=False, contour=None, sortie=None):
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


# ------------------------------------------------------------------ page de calage

def test_navigateur(maplibre=None):
    from playwright.sync_api import sync_playwright
    dossier = plans()[0]
    image = dossier / "plan.jpg"
    ref = json.loads((dossier / "calage.json").read_text(encoding="utf-8"))["affine"]

    class Silencieux(http.server.SimpleHTTPRequestHandler):
        def log_message(self, *a):
            pass
    serveur = http.server.ThreadingHTTPServer(("127.0.0.1", 0), functools.partial(Silencieux, directory=str(RACINE)))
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
    test_plans(args.reseau or bool(args.contour), args.contour, args.sortie)
    if args.navigateur:
        test_navigateur(args.maplibre)
    print(f"\n{len(echecs)} échec(s)")
    return 1 if echecs else 0


if __name__ == "__main__":
    sys.exit(main())
