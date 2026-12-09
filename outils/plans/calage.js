// Calage d'un plan de secteurs publié en image : paires de points image ↔ carte,
// transformation affine en Web Mercator (mêmes formules que calage.py), aperçu du
// plan superposé à la carte et export de calage.json (format décrit dans README.md).
(() => {
  "use strict";
  const R = 6378137, FORMAT = 1, ERREUR_MAX = 60;
  const GEO_API = (code) => `https://geo.api.gouv.fr/communes/${encodeURIComponent(code)}?fields=code,nom,contour&format=geojson&geometry=contour`;
  const $ = (id) => document.getElementById(id);

  // ------------------------------------------------------------ calculs
  const versMerc = (lon, lat) => [R * lon * Math.PI / 180, R * Math.log(Math.tan(Math.PI / 4 + lat * Math.PI / 360))];
  const depuisMerc = (x, y) => [x / R * 180 / Math.PI, (2 * Math.atan(Math.exp(y / R)) - Math.PI / 2) * 180 / Math.PI];
  const appliquer = ([a, b, c, d, e, f], col, lig) => [a * col + b * lig + c, d * col + e * lig + f];
  function inverser([a, b, c, d, e, f]) {
    const det = a * e - b * d;
    const ia = e / det, ib = -b / det, id = -d / det, ie = a / det;
    return [ia, ib, -(ia * c + ib * f), id, ie, -(id * c + ie * f)];
  }
  const pixelVersLonLat = (aff, col, lig) => depuisMerc(...appliquer(aff, col, lig));
  const lonLatVersPixel = (aff, lon, lat) => appliquer(inverser(aff), ...versMerc(lon, lat));

  // Moindres carrés : on résout les équations normales (3 × 3) pour x puis pour y.
  function ajuster(points) {
    if (points.length < 3) return null;
    const M = [[0, 0, 0], [0, 0, 0], [0, 0, 0]], bx = [0, 0, 0], by = [0, 0, 0];
    points.forEach((p) => {
      const v = [p.col, p.lig, 1], [x, y] = versMerc(p.lon, p.lat);
      for (let i = 0; i < 3; i++) { bx[i] += v[i] * x; by[i] += v[i] * y; for (let j = 0; j < 3; j++) M[i][j] += v[i] * v[j]; }
    });
    const sx = resoudre(M, bx), sy = resoudre(M, by);
    return sx && sy ? [...sx, ...sy] : null;
  }
  function resoudre(M, b) {
    const A = M.map((l, i) => [...l, b[i]]);
    for (let k = 0; k < 3; k++) {
      let p = k;
      for (let i = k + 1; i < 3; i++) if (Math.abs(A[i][k]) > Math.abs(A[p][k])) p = i;
      if (Math.abs(A[p][k]) < 1e-9 * (1 + Math.abs(A[k][k]))) return null;  // points alignés
      [A[k], A[p]] = [A[p], A[k]];
      for (let i = 0; i < 3; i++) if (i !== k) { const r = A[i][k] / A[k][k]; for (let j = k; j < 4; j++) A[i][j] -= r * A[k][j]; }
    }
    return [0, 1, 2].map((i) => A[i][3] / A[i][i]);
  }
  function ecart(aff, p) {
    const [x, y] = appliquer(aff, p.col, p.lig), [px, py] = versMerc(p.lon, p.lat);
    return Math.hypot(x - px, y - py) * Math.cos(p.lat * Math.PI / 180);
  }
  function decrire(aff, w, h) {
    const [a, b, , d, e] = aff, lat = pixelVersLonLat(aff, w / 2, h / 2)[1], k = Math.cos(lat * Math.PI / 180);
    const sx = Math.hypot(a, d) * k, sy = Math.hypot(b, e) * k;
    const cos = (a * b + d * e) / (Math.hypot(a, d) * Math.hypot(b, e));
    return {
      m_par_pixel: +((sx + sy) / 2).toFixed(3), rapport_axes: +(sx / sy).toFixed(4),
      rotation_deg: +(Math.atan2(d, a) * 180 / Math.PI).toFixed(2),
      cisaillement_deg: +(90 - Math.acos(Math.max(-1, Math.min(1, cos))) * 180 / Math.PI).toFixed(2),
    };
  }
  const coins = (aff, w, h) => [[0, 0], [w, 0], [w, h], [0, h]].map(([c, l]) => pixelVersLonLat(aff, c, l).map((v) => +v.toFixed(7)));

  // ------------------------------------------------------------ état
  const etat = {
    image: null, url: null, nom: null, sha256: null,
    points: [],            // {nom, col, lig, lon, lat}
    attente: null,          // {col, lig} ou {lon, lat} : moitié d'une paire
    affineChargee: null,    // affine d'un calage repris (auto) tant qu'il y a moins de 3 points
    commune: null, recouvrement: null, methodeChargee: null,
  };
  const affine = () => ajuster(etat.points) || etat.affineChargee;

  // ------------------------------------------------------------ vue de l'image
  const toile = $("toile"), ctx = toile.getContext("2d"), vue = { s: 1, ox: 0, oy: 0 };
  function redimensionner() {
    const r = toile.getBoundingClientRect(), dpr = window.devicePixelRatio || 1;
    toile.width = r.width * dpr; toile.height = r.height * dpr;
    dessiner();
  }
  function cadrerImage() {
    const r = toile.getBoundingClientRect();
    vue.s = Math.min(r.width / etat.image.width, r.height / etat.image.height);
    vue.ox = (r.width - etat.image.width * vue.s) / 2; vue.oy = (r.height - etat.image.height * vue.s) / 2;
  }
  const versEcran = (col, lig) => [vue.ox + col * vue.s, vue.oy + lig * vue.s];
  const versImage = (x, y) => [(x - vue.ox) / vue.s, (y - vue.oy) / vue.s];
  function croix(x, y, couleur, texte) {
    ctx.strokeStyle = "#fff"; ctx.lineWidth = 4; trait(x, y);
    ctx.strokeStyle = couleur; ctx.lineWidth = 2; trait(x, y);
    if (texte) { ctx.font = "600 12px Roboto, sans-serif"; ctx.lineWidth = 3; ctx.strokeStyle = "#fff"; ctx.strokeText(texte, x + 7, y - 6); ctx.fillStyle = couleur; ctx.fillText(texte, x + 7, y - 6); }
  }
  function trait(x, y) { ctx.beginPath(); ctx.moveTo(x - 7, y); ctx.lineTo(x + 7, y); ctx.moveTo(x, y - 7); ctx.lineTo(x, y + 7); ctx.stroke(); }
  function dessiner() {
    const dpr = window.devicePixelRatio || 1;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, toile.width, toile.height);
    if (!etat.image) return;
    ctx.imageSmoothingEnabled = vue.s < 2;
    ctx.drawImage(etat.image, vue.ox, vue.oy, etat.image.width * vue.s, etat.image.height * vue.s);
    const aff = affine();
    etat.points.forEach((p, i) => {
      const [x, y] = versEcran(p.col, p.lig);
      if (aff) {  // où la carte place ce point : le trait montre l'écart
        const [c, l] = lonLatVersPixel(aff, p.lon, p.lat), [x2, y2] = versEcran(c, l);
        ctx.strokeStyle = "#d2453a"; ctx.lineWidth = 1.5; ctx.beginPath(); ctx.moveTo(x, y); ctx.lineTo(x2, y2); ctx.stroke();
      }
      croix(x, y, "#1e2f6b", String(i + 1));
    });
    if (etat.attente && "col" in etat.attente) croix(...versEcran(etat.attente.col, etat.attente.lig), "#e8590c", "?");
  }
  let glisse = null;
  toile.addEventListener("pointerdown", (e) => { glisse = { x: e.clientX, y: e.clientY, ox: vue.ox, oy: vue.oy, bouge: false }; toile.setPointerCapture(e.pointerId); });
  toile.addEventListener("pointermove", (e) => {
    if (!glisse) return;
    const dx = e.clientX - glisse.x, dy = e.clientY - glisse.y;
    if (Math.hypot(dx, dy) > 4) glisse.bouge = true;
    if (glisse.bouge) { vue.ox = glisse.ox + dx; vue.oy = glisse.oy + dy; dessiner(); }
  });
  toile.addEventListener("pointerup", (e) => {
    const g = glisse; glisse = null;
    if (!g || g.bouge || !etat.image) return;
    const r = toile.getBoundingClientRect(), [col, lig] = versImage(e.clientX - r.left, e.clientY - r.top);
    if (col < 0 || lig < 0 || col > etat.image.width || lig > etat.image.height) return;
    clicImage(+col.toFixed(1), +lig.toFixed(1));
  });
  toile.addEventListener("wheel", (e) => {
    e.preventDefault();
    const r = toile.getBoundingClientRect(), x = e.clientX - r.left, y = e.clientY - r.top;
    const k = Math.exp(-e.deltaY * 0.0015), [c, l] = versImage(x, y);
    vue.s = Math.max(0.05, Math.min(40, vue.s * k)); vue.ox = x - c * vue.s; vue.oy = y - l * vue.s;
    dessiner();
  }, { passive: false });
  new ResizeObserver(redimensionner).observe(toile);

  // ------------------------------------------------------------ carte
  const carte = new maplibregl.Map({ container: "carte", style: "https://tiles.openfreemap.org/styles/positron", center: [2.35, 46.6], zoom: 5 });
  carte.addControl(new maplibregl.NavigationControl({ showCompass: false }), "top-right");
  let marqueurs = [], fantome = null, attenteCarte = null;
  const pastille = (texte, couleur) => {
    const el = document.createElement("div");
    el.style.cssText = `width:18px;height:18px;border-radius:50%;background:${couleur};color:#fff;font:600 11px Roboto,sans-serif;display:grid;place-items:center;border:2px solid #fff;box-shadow:0 0 2px #0008`;
    el.textContent = texte; return el;
  };
  carte.on("click", (e) => clicCarte(+e.lngLat.lng.toFixed(7), +e.lngLat.lat.toFixed(7)));
  carte.on("load", () => {
    carte.addSource("commune", { type: "geojson", data: { type: "FeatureCollection", features: [] } });
    carte.addLayer({ id: "commune", type: "line", source: "commune", paint: { "line-color": "#d2453a", "line-width": 2 } });
    majCarte();
  });
  function majPlanSurCarte() {
    if (!carte.isStyleLoaded()) return;
    const aff = affine(), src = carte.getSource("plan");
    if (!aff || !etat.url) { if (carte.getLayer("plan")) carte.removeLayer("plan"); if (src) carte.removeSource("plan"); return; }
    const c = coins(aff, etat.image.width, etat.image.height);
    if (src) src.setCoordinates(c);
    else {
      carte.addSource("plan", { type: "image", url: etat.url, coordinates: c });
      carte.addLayer({ id: "plan", type: "raster", source: "plan", paint: { "raster-opacity": +$("opacite").value, "raster-fade-duration": 0 } }, "commune");
    }
  }
  function majCarte() {
    marqueurs.forEach((m) => m.remove());
    marqueurs = etat.points.map((p, i) => new maplibregl.Marker({ element: pastille(i + 1, "#1e2f6b") }).setLngLat([p.lon, p.lat]).addTo(carte));
    if (attenteCarte) attenteCarte.remove();
    attenteCarte = etat.attente && "lon" in etat.attente ? new maplibregl.Marker({ element: pastille("?", "#e8590c") }).setLngLat([etat.attente.lon, etat.attente.lat]).addTo(carte) : null;
    majPlanSurCarte();
  }
  $("opacite").addEventListener("input", (e) => { if (carte.getLayer("plan")) carte.setPaintProperty("plan", "raster-opacity", +e.target.value); });

  // ------------------------------------------------------------ paires de points
  function clicImage(col, lig) {
    if (etat.attente && "lon" in etat.attente) return completer({ col, lig, ...etat.attente });
    etat.attente = { col, lig };
    const aff = affine();
    if (fantome) fantome.remove();
    if (aff) {  // calage déjà connu : on montre où ce pixel tombe sur la carte
      const [lon, lat] = pixelVersLonLat(aff, col, lig);
      fantome = new maplibregl.Marker({ element: pastille("?", "#e8590c99") }).setLngLat([lon, lat]).addTo(carte);
      if (!carte.getBounds().contains([lon, lat])) carte.easeTo({ center: [lon, lat] });
    }
    majTout("Cliquez le même repère sur la carte.");
  }
  function clicCarte(lon, lat) {
    if (!etat.image) return;
    if (etat.attente && "col" in etat.attente) return completer({ lon, lat, ...etat.attente });
    etat.attente = { lon, lat };
    majTout("Cliquez le même repère sur l'image.");
  }
  function completer(p) {
    etat.points.push({ nom: "", col: p.col, lig: p.lig, lon: p.lon, lat: p.lat });
    etat.attente = null;
    if (fantome) { fantome.remove(); fantome = null; }
    majTout();
  }
  function majTout(message) {
    const aff = affine(), n = etat.points.length;
    const el = $("etat");
    el.className = etat.attente ? "attente" : "";
    el.textContent = message || (!etat.image ? "Ouvrez l'image du plan."
      : n < 3 && !aff ? `Cliquez un repère net (carrefour, angle de pont) sur l'image puis sur la carte. ${n} point${n > 1 ? "s" : ""}, il en faut au moins 3, idéalement 6 répartis sur tout le plan.`
      : n < 3 ? "Calage repris : vérifiez la superposition, ajoutez des points pour l'affiner (3 au moins remplacent le calage repris)."
      : n < 4 ? "3 points : le calage passe exactement par eux, l'erreur n'est pas mesurable. Ajoutez-en au moins un." : "Calage par les points. Un écart en rouge signale un point mal placé : supprimez-le ou refaites-le.");
    const corps = $("points"); corps.textContent = "";
    etat.points.forEach((p, i) => {
      const tr = document.createElement("tr"), e = aff && n >= 4 ? ecart(aff, p) : null;
      tr.innerHTML = `<td>${i + 1}</td><td><input aria-label="Repère ${i + 1}" placeholder="ex. pont de Sèvres"></td><td>${p.col}, ${p.lig}</td><td>${p.lon.toFixed(5)}, ${p.lat.toFixed(5)}</td><td class="${e > ERREUR_MAX ? "loin" : ""}">${e == null ? "–" : e.toFixed(0) + " m"}</td><td><button type="button">Supprimer</button></td>`;
      const champ = tr.querySelector("input"); champ.value = p.nom; champ.addEventListener("input", () => { p.nom = champ.value; });
      tr.querySelector("button").addEventListener("click", () => { etat.points.splice(i, 1); majTout(); });
      corps.appendChild(tr);
    });
    let ctrl = "";
    if (aff && etat.image) {
      const d = decrire(aff, etat.image.width, etat.image.height);
      ctrl = `${d.m_par_pixel} m par pixel · rotation ${d.rotation_deg}° · rapport des axes ${d.rapport_axes} · cisaillement ${d.cisaillement_deg}°`;
      if (n >= 4) { const es = etat.points.map((p) => ecart(aff, p)); ctrl += ` · écart moyen ${(es.reduce((s, v) => s + v, 0) / n).toFixed(0)} m, max ${Math.max(...es).toFixed(0)} m`; }
      if (Math.abs(d.rapport_axes - 1) > 0.05 || Math.abs(d.cisaillement_deg) > 3) ctrl += " · ⚠ déformation forte : un point est sans doute faux";
    }
    $("controle").textContent = ctrl;
    $("exporter").disabled = !(aff && etat.image);
    dessiner(); majCarte();
  }

  // ------------------------------------------------------------ fichiers
  async function empreinte(fichier) {
    const h = await crypto.subtle.digest("SHA-256", await fichier.arrayBuffer());
    return [...new Uint8Array(h)].map((b) => b.toString(16).padStart(2, "0")).join("");
  }
  $("fichier-image").addEventListener("change", async (e) => {
    const f = e.target.files[0]; if (!f) return;
    if (etat.url) URL.revokeObjectURL(etat.url);
    const img = new Image(); img.src = URL.createObjectURL(f); await img.decode();
    Object.assign(etat, { image: img, url: img.src, nom: f.name, sha256: await empreinte(f) });
    if (carte.getSource("plan")) { carte.removeLayer("plan"); carte.removeSource("plan"); }
    if (etat.calageSha && etat.calageSha !== etat.sha256) alert("Cette image n'est pas celle du calage repris (empreinte différente).");
    cadrerImage(); majTout();
  });
  $("fichier-calage").addEventListener("change", async (e) => {
    const f = e.target.files[0]; if (!f) return;
    const c = JSON.parse(await f.text());
    if (c.format !== FORMAT) { alert(`Format de calage ${c.format} inconnu.`); return; }
    etat.points = (c.points || []).map((p) => ({ nom: p.nom || "", col: p.col, lig: p.lig, lon: p.lon, lat: p.lat }));
    Object.assign(etat, { affineChargee: c.affine, commune: c.commune || null, recouvrement: c.recouvrement ?? null, methodeChargee: c.methode, calageSha: c.image && c.image.sha256 });
    if (etat.sha256 && etat.calageSha !== etat.sha256) alert("Ce calage a été fait sur une autre image (empreinte différente).");
    if (c.commune) { $("commune").value = c.commune; voirCommune(false); }
    const aff = affine();
    if (aff && c.image) carte.fitBounds(coins(aff, c.image.largeur, c.image.hauteur).reduce((b, p) => b.extend(p), new maplibregl.LngLatBounds()), { padding: 20, duration: 0 });
    majTout();
  });
  async function voirCommune(cadrer = true) {
    const code = $("commune").value.trim(); if (!code) return;
    try {
      const r = await fetch(GEO_API(code)); if (!r.ok) throw new Error(r.status);
      const f = await r.json();
      if (!f.geometry && f.properties && f.properties.contour) f.geometry = f.properties.contour;
      etat.commune = code;
      const pose = () => {
        carte.getSource("commune").setData(f);
        if (cadrer) {
          const b = new maplibregl.LngLatBounds();
          (f.geometry.type === "Polygon" ? [f.geometry.coordinates] : f.geometry.coordinates).forEach((poly) => poly[0].forEach((p) => b.extend(p)));
          carte.fitBounds(b, { padding: 30 });
        }
      };
      if (carte.isStyleLoaded() && carte.getSource("commune")) pose(); else carte.once("load", pose);
    } catch (err) { $("etat").textContent = `Contour de la commune ${code} indisponible (${err.message}).`; }
  }
  $("voir-commune").addEventListener("click", () => voirCommune());
  $("exporter").addEventListener("click", () => {
    const aff = affine(), w = etat.image.width, h = etat.image.height, n = etat.points.length;
    const cal = {
      format: FORMAT,
      image: { fichier: etat.nom, sha256: etat.sha256, largeur: w, hauteur: h },
      projection: "EPSG:3857",
      methode: n >= 3 ? "points" : etat.methodeChargee || "points",
      affine: aff.map((v) => +v.toFixed(6)),
      points: etat.points.map((p) => ({ nom: p.nom, col: p.col, lig: p.lig, lon: p.lon, lat: p.lat })),
      date: new Date().toISOString().slice(0, 10),
    };
    if (etat.commune) cal.commune = etat.commune;
    if (etat.recouvrement != null && cal.methode === "auto") cal.recouvrement = etat.recouvrement;
    cal.controle = decrire(aff, w, h);
    if (n >= 1) {
      const es = etat.points.map((p) => ecart(aff, p));
      Object.assign(cal.controle, { points: n, erreur_moyenne_m: +(es.reduce((s, v) => s + v, 0) / n).toFixed(1), erreur_max_m: +Math.max(...es).toFixed(1) });
    }
    cal.controle.coins = coins(aff, w, h);
    const a = document.createElement("a");
    a.href = URL.createObjectURL(new Blob([JSON.stringify(cal, null, 2) + "\n"], { type: "application/json" }));
    a.download = "calage.json"; a.click(); URL.revokeObjectURL(a.href);
  });

  window.calagePlan = { etat, carte, versEcran, cadrer: () => { cadrerImage(); dessiner(); }, ajuster, ecart, pixelVersLonLat, lonLatVersPixel, decrire, affine };  // pour le test (tests/verifier_plans.py)
})();
