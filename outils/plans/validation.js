// Validation d'un plan de secteurs (étape 3) : vérifier et corriger le découpage en zones et l'école
// de chaque zone, puis enregistrer zones.png (corrigé) et validation.json, que secteurs.py transforme en
// secteurs.geojson. Les corrections se font sur l'image des zones (un numéro de zone par pixel du plan) :
// fusionner, recouper par un trait, peindre au pinceau. Le pavage reste donc sans trou ni chevauchement.
// Ouvrir avec ?plan=plans/<code INSEE>-<ville>/<niveau>-<rentrée> (dépôt servi par python -m http.server, ou site :
// publier.py copie la page et les plans aux mêmes chemins). Sans ?plan, la page liste les plans de plans/index.json.
(() => {
  "use strict";
  const R = 6378137, FORMAT = 1, HISTOIRE_MAX = 30;
  const $ = (id) => document.getElementById(id);
  const plan = new URLSearchParams(location.search).get("plan");
  const base = `../../${plan}/`;

  // ------------------------------------------------------------ calage (mêmes formules que calage.py)
  const versMerc = (lon, lat) => [R * lon * Math.PI / 180, R * Math.log(Math.tan(Math.PI / 4 + lat * Math.PI / 360))];
  const depuisMerc = (x, y) => [x / R * 180 / Math.PI, (2 * Math.atan(Math.exp(y / R)) - Math.PI / 2) * 180 / Math.PI];
  const appliquer = ([a, b, c, d, e, f], x, y) => [a * x + b * y + c, d * x + e * y + f];
  function inverser([a, b, c, d, e, f]) {
    const det = a * e - b * d, ia = e / det, ib = -b / det, id = -d / det, ie = a / det;
    return [ia, ib, -(ia * c + ib * f), id, ie, -(id * c + ie * f)];
  }

  // ------------------------------------------------------------ état
  const E = {
    image: null, W: 0, H: 0, cal: null, inv: null, meta: null,
    etiq: null,            // Uint8Array W×H : numéro de zone, 0 = hors commune
    zones: new Map(),      // numéro → {uai: [], statut, couleur, a_verifier}
    ecoles: [],            // {uai, nom, lon, lat, col, lig}
    pictos: [],            // [col, lig]
    choisie: null, outil: "choisir", trait: [], histoire: [], sha: null,
  };
  const pixelVersLonLat = (c, l) => depuisMerc(...appliquer(E.cal.affine, c, l));
  const lonLatVersPixel = (lon, lat) => appliquer(E.inv, ...versMerc(lon, lat));
  const zoneEn = (c, l) => {
    const x = Math.floor(c), y = Math.floor(l);
    return x < 0 || y < 0 || x >= E.W || y >= E.H ? 0 : E.etiq[y * E.W + x];
  };

  // ------------------------------------------------------------ chargement
  async function json(nom, facultatif) {
    const r = await fetch(base + nom);
    if (!r.ok) { if (facultatif) return null; throw new Error(`${nom} : ${r.status}`); }
    return r.json();
  }
  async function charger() {
    if (!plan) {
      // Sur le site : liste des plans publiés (plans/index.json, écrit par publier.py).
      const r = await fetch("../../plans/index.json").catch(() => null);
      const liste = r && r.ok ? await r.json() : null;
      if (!liste) throw new Error("ajouter ?plan=plans/<code>-<ville>/<niveau>-<rentrée> à l'adresse");
      const esc = (t) => String(t ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
      const a = (p) => `<li><a href="?plan=${encodeURIComponent(p.dossier)}">${esc(p.ville)} : ${esc(p.titre || p.dossier)}</a>${p.valide ? " (secteurs validés, publiés sur la carte)" : ""}</li>`;
      $("zones").innerHTML = `<p>Plans disponibles :</p><ul class="plans">${liste.filter((p) => p.zones).map(a).join("")}</ul>`;
      const e = new Error("choisissez un plan");
      e.liste = true;
      throw e;
    }
    const [meta, cal, zones, ecoles, valid] = await Promise.all([
      json("plan.json"), json("calage.json"), json("zones.geojson"), json("ecoles.json", true), json("validation.json", true)]);
    Object.assign(E, { meta, cal, inv: inverser(cal.affine), sha: cal.image.sha256 });
    const img = new Image(); img.src = base + meta.image; await img.decode();
    Object.assign(E, { image: img, W: img.width, H: img.height });
    const etiqImg = new Image(); etiqImg.src = base + ((valid && valid.etiquettes) || "zones.png"); await etiqImg.decode();
    const c = document.createElement("canvas"); c.width = E.W; c.height = E.H;
    const cx = c.getContext("2d"); cx.drawImage(etiqImg, 0, 0);
    const px = cx.getImageData(0, 0, E.W, E.H).data;
    E.etiq = new Uint8Array(E.W * E.H);
    for (let i = 0; i < E.etiq.length; i++) E.etiq[i] = px[i * 4];
    E.pictos = (zones.pictogrammes && zones.pictogrammes.px) || [];
    E.ecoles = ((ecoles && ecoles.ecoles) || []).map((e) => { const [col, lig] = lonLatVersPixel(e.lon, e.lat); return { ...e, col, lig }; });
    const parValid = new Map(((valid && valid.zones) || []).map((z) => [z.zone, z]));
    zones.features.forEach((f) => {
      const p = f.properties, v = parValid.get(p.zone);
      E.zones.set(p.zone, { couleur: p.couleur, uai: v ? [...v.uai] : [], statut: v ? v.statut : "propose", a_verifier: v ? !!v.a_verifier : !!p.a_verifier });
    });
    // Zones créées lors d'une validation précédente (recoupe) : absentes de zones.geojson.
    parValid.forEach((v, n) => { if (!E.zones.has(n)) E.zones.set(n, { couleur: v.couleur || "#cccccc", uai: [...v.uai], statut: v.statut, a_verifier: !!v.a_verifier }); });
    nettoyerZones();
  }

  // ------------------------------------------------------------ rendu des zones
  const hex = (h) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16));
  function couleurVive(h) {   // les aplats du plan sont très pâles : on renforce la teinte pour la carte
    const [r, g, b] = hex(h), m = Math.min(r, g, b);
    return [r, g, b].map((v) => Math.round(Math.max(0, Math.min(255, (v - m) * 1.8 + m * 0.75))));
  }
  const calqueZones = document.createElement("canvas");
  function dessinerCalque() {
    calqueZones.width = E.W; calqueZones.height = E.H;
    const cx = calqueZones.getContext("2d"), im = cx.createImageData(E.W, E.H), d = im.data;
    const couleurs = new Map([...E.zones].map(([n, z]) => [n, couleurVive(z.couleur)]));
    for (let y = 0; y < E.H; y++) for (let x = 0; x < E.W; x++) {
      const i = y * E.W + x, n = E.etiq[i];
      if (!n) continue;
      const bord = (x > 0 && E.etiq[i - 1] !== n) || (y > 0 && E.etiq[i - E.W] !== n) || (x < E.W - 1 && E.etiq[i + 1] !== n) || (y < E.H - 1 && E.etiq[i + E.W] !== n);
      const c = couleurs.get(n) || [200, 200, 200], k = i * 4;
      if (bord) { d[k] = 20; d[k + 1] = 20; d[k + 2] = 30; d[k + 3] = 255; continue; }
      const choisie = n === E.choisie;
      d[k] = c[0]; d[k + 1] = c[1]; d[k + 2] = c[2]; d[k + 3] = choisie ? 150 : 95;
    }
    cx.putImageData(im, 0, 0);
  }

  // ------------------------------------------------------------ vue du plan
  const toile = $("toile"), ctx = toile.getContext("2d"), vue = { s: 1, ox: 0, oy: 0 };
  const versEcran = (c, l) => [vue.ox + c * vue.s, vue.oy + l * vue.s];
  const versImage = (x, y) => [(x - vue.ox) / vue.s, (y - vue.oy) / vue.s];
  function cadrer() {
    const r = toile.getBoundingClientRect();
    vue.s = Math.min(r.width / E.W, r.height / E.H); vue.ox = (r.width - E.W * vue.s) / 2; vue.oy = (r.height - E.H * vue.s) / 2;
  }
  function redimensionner() {
    const r = toile.getBoundingClientRect(), dpr = window.devicePixelRatio || 1;
    toile.width = r.width * dpr; toile.height = r.height * dpr; dessiner();
  }
  function dessiner() {
    const dpr = window.devicePixelRatio || 1;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0); ctx.clearRect(0, 0, toile.width, toile.height);
    if (!E.image) return;
    ctx.imageSmoothingEnabled = vue.s < 2;
    ctx.drawImage(E.image, vue.ox, vue.oy, E.W * vue.s, E.H * vue.s);
    if ($("voir-zones").checked) ctx.drawImage(calqueZones, vue.ox, vue.oy, E.W * vue.s, E.H * vue.s);
    E.ecoles.forEach((e) => {
      const [x, y] = versEcran(e.col, e.lig), prise = [...E.zones.values()].some((z) => z.uai.includes(e.uai));
      ctx.beginPath(); ctx.arc(x, y, 5, 0, 2 * Math.PI);
      ctx.fillStyle = prise ? "#1e2f6b" : "#d2453a"; ctx.fill(); ctx.strokeStyle = "#fff"; ctx.lineWidth = 2; ctx.stroke();
      if (vue.s > 1.2) { ctx.font = "600 11px Roboto, sans-serif"; ctx.lineWidth = 3; ctx.strokeText(e.nom, x + 7, y + 4); ctx.fillStyle = "#1e2f6b"; ctx.fillText(e.nom, x + 7, y + 4); }
    });
    if (E.trait.length) {
      ctx.strokeStyle = "#e8590c"; ctx.lineWidth = 2.5; ctx.beginPath();
      E.trait.forEach(([c, l], i) => { const [x, y] = versEcran(c, l); if (i) ctx.lineTo(x, y); else ctx.moveTo(x, y); });
      ctx.stroke();
    }
  }
  let glisse = null;
  toile.addEventListener("pointerdown", (e) => {
    toile.setPointerCapture(e.pointerId);
    glisse = { x: e.clientX, y: e.clientY, ox: vue.ox, oy: vue.oy, bouge: false, peint: false };
    if (E.outil === "pinceau" && E.choisie) { memoriser(); glisse.peint = true; peindreEcran(e); }
  });
  toile.addEventListener("pointermove", (e) => {
    if (!glisse) return;
    if (glisse.peint) { peindreEcran(e); return; }
    const dx = e.clientX - glisse.x, dy = e.clientY - glisse.y;
    if (Math.hypot(dx, dy) > 4) glisse.bouge = true;
    if (glisse.bouge) { vue.ox = glisse.ox + dx; vue.oy = glisse.oy + dy; dessiner(); }
  });
  toile.addEventListener("pointerup", (e) => {
    const g = glisse; glisse = null;
    if (!g) return;
    if (g.peint) { nettoyerZones(); majTout(); return; }
    if (g.bouge) return;
    const r = toile.getBoundingClientRect();
    clic(...versImage(e.clientX - r.left, e.clientY - r.top));
  });
  toile.addEventListener("dblclick", () => { if (E.outil === "recouper") couperAuTrait(); });
  toile.addEventListener("wheel", (e) => {
    e.preventDefault();
    const r = toile.getBoundingClientRect(), x = e.clientX - r.left, y = e.clientY - r.top, [c, l] = versImage(x, y);
    vue.s = Math.max(0.1, Math.min(30, vue.s * Math.exp(-e.deltaY * 0.0015))); vue.ox = x - c * vue.s; vue.oy = y - l * vue.s; dessiner();
  }, { passive: false });
  document.addEventListener("keydown", (e) => {
    if (e.key === "Enter" && E.outil === "recouper") couperAuTrait();
    if (e.key === "Escape") { E.trait = []; dessiner(); }
    if ((e.ctrlKey || e.metaKey) && e.key === "z") { e.preventDefault(); annuler(); }
  });
  function peindreEcran(e) {
    const r = toile.getBoundingClientRect(), [c, l] = versImage(e.clientX - r.left, e.clientY - r.top);
    peindre(c, l, +$("taille-pinceau").value);
    dessinerCalque(); dessiner();
  }

  // ------------------------------------------------------------ carte
  const carte = new maplibregl.Map({ container: "carte", style: "https://tiles.openfreemap.org/styles/positron", center: [2.35, 46.6], zoom: 5 });
  carte.addControl(new maplibregl.NavigationControl({ showCompass: false }), "top-right");
  carte.on("click", (e) => { const [c, l] = lonLatVersPixel(e.lngLat.lng, e.lngLat.lat); clic(c, l); });
  function coins() { return [[0, 0], [E.W, 0], [E.W, E.H], [0, E.H]].map(([c, l]) => pixelVersLonLat(c, l)); }
  function majCarte() {
    if (!pret.carte || !E.image) return;
    const url = calqueZones.toDataURL("image/png"), src = carte.getSource("zones");
    if (src) src.updateImage({ url, coordinates: coins() });
    else {
      carte.addSource("zones", { type: "image", url, coordinates: coins() });
      carte.addLayer({ id: "zones", type: "raster", source: "zones", paint: { "raster-opacity": 0.85, "raster-fade-duration": 0, "raster-resampling": "nearest" } });
    }
    const pts = { type: "FeatureCollection", features: E.ecoles.map((e) => ({ type: "Feature", geometry: { type: "Point", coordinates: [e.lon, e.lat] },
      properties: { nom: e.nom, prise: [...E.zones.values()].some((z) => z.uai.includes(e.uai)) } })) };
    if (carte.getSource("ecoles")) carte.getSource("ecoles").setData(pts);
    else {
      carte.addSource("ecoles", { type: "geojson", data: pts });
      carte.addLayer({ id: "ecoles", type: "circle", source: "ecoles", paint: { "circle-radius": 5, "circle-color": ["case", ["get", "prise"], "#1e2f6b", "#d2453a"], "circle-stroke-color": "#fff", "circle-stroke-width": 2 } });
      carte.addLayer({ id: "ecoles-noms", type: "symbol", source: "ecoles", minzoom: 14, layout: { "text-field": ["get", "nom"], "text-size": 11, "text-offset": [0, 1.1], "text-anchor": "top" }, paint: { "text-color": "#1e2f6b", "text-halo-color": "#fff", "text-halo-width": 1.5 } });
    }
  }
  const pret = { carte: false, donnees: false };
  function demarrerCarte() { if (pret.carte && pret.donnees) { majCarte(); cadrerCarte(); } }
  carte.on("load", () => { pret.carte = true; demarrerCarte(); });
  function cadrerCarte() {
    const b = new maplibregl.LngLatBounds(); coins().forEach((p) => b.extend(p));
    carte.fitBounds(b, { padding: 10, duration: 0 });
  }

  // ------------------------------------------------------------ opérations
  function memoriser() {
    E.histoire.push({ etiq: E.etiq.slice(), zones: JSON.stringify([...E.zones]), choisie: E.choisie });
    if (E.histoire.length > HISTOIRE_MAX) E.histoire.shift();
  }
  function annuler() {
    const h = E.histoire.pop(); if (!h) return;
    E.etiq = h.etiq; E.zones = new Map(JSON.parse(h.zones)); E.choisie = h.choisie; majTout("Annulé.");
  }
  function clic(c, l) {
    const n = zoneEn(c, l);
    if (E.outil === "recouper") { if (E.choisie) { E.trait.push([c, l]); dessiner(); } else majTout("Choisissez d'abord la zone à recouper."); return; }
    if (!n) return;
    if (E.outil === "fusionner" && E.choisie && n !== E.choisie) { fusionner(E.choisie, n); return; }
    E.choisie = n; majTout();
    const el = document.querySelector(`.zone[data-zone="${n}"]`); if (el) el.scrollIntoView({ block: "nearest" });
  }
  function fusionner(a, b) {
    if (a === b || !E.zones.has(a) || !E.zones.has(b)) return false;
    memoriser();
    for (let i = 0; i < E.etiq.length; i++) if (E.etiq[i] === b) E.etiq[i] = a;
    const za = E.zones.get(a), zb = E.zones.get(b);
    za.uai = [...new Set([...za.uai, ...zb.uai])]; za.statut = "propose";
    E.zones.delete(b); E.choisie = a;
    majTout(`Zone ${b} fondue dans la zone ${a}.`);
    return true;
  }
  // Recoupe : le trait (épais de 2 pixels) sert de barrière dans la zone ; chaque morceau d'un seul tenant
  // devient une zone (le plus grand garde le numéro), puis les pixels du trait rejoignent le morceau voisin.
  function recouper(n, trait) {
    if (!E.zones.has(n) || trait.length < 2) return 0;
    const barriere = new Uint8Array(E.W * E.H);
    for (let k = 1; k < trait.length; k++) {
      const [c0, l0] = trait[k - 1], [c1, l1] = trait[k], pas = Math.ceil(Math.hypot(c1 - c0, l1 - l0) * 2) + 1;
      for (let s = 0; s <= pas; s++) {
        const c = c0 + (c1 - c0) * s / pas, l = l0 + (l1 - l0) * s / pas;
        for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
          const x = Math.round(c) + dx, y = Math.round(l) + dy;
          if (x >= 0 && y >= 0 && x < E.W && y < E.H && E.etiq[y * E.W + x] === n) barriere[y * E.W + x] = 1;
        }
      }
    }
    const morceau = new Int32Array(E.W * E.H), tailles = [0];
    let nb = 0;
    for (let i = 0; i < E.etiq.length; i++) {
      if (E.etiq[i] !== n || barriere[i] || morceau[i]) continue;
      nb++; tailles.push(0);
      const pile = [i]; morceau[i] = nb;
      while (pile.length) {
        const j = pile.pop(); tailles[nb]++;
        const x = j % E.W, y = (j - x) / E.W;
        for (const v of [x > 0 ? j - 1 : -1, x < E.W - 1 ? j + 1 : -1, y > 0 ? j - E.W : -1, y < E.H - 1 ? j + E.W : -1]) {
          if (v >= 0 && !morceau[v] && !barriere[v] && E.etiq[v] === n) { morceau[v] = nb; pile.push(v); }
        }
      }
    }
    if (nb < 2) return 0;
    memoriser();
    const garde = tailles.indexOf(Math.max(...tailles.slice(1)));
    let suivant = Math.max(...E.zones.keys()) + 1;
    if (suivant + nb > 256) { majTout("Trop de zones (255 au plus)."); return 0; }
    const numero = new Map();
    const zn = E.zones.get(n);
    for (let m = 1; m <= nb; m++) {
      if (m === garde) { numero.set(m, n); continue; }
      numero.set(m, suivant);
      E.zones.set(suivant, { couleur: zn.couleur, uai: [], statut: "propose", a_verifier: true });
      suivant++;
    }
    for (let i = 0; i < E.etiq.length; i++) if (morceau[i]) E.etiq[i] = numero.get(morceau[i]);
    // Pixels du trait : au morceau voisin (quelques balayages suffisent pour un trait de 3 pixels).
    for (let passe = 0; passe < 6; passe++) {
      for (let i = 0; i < E.etiq.length; i++) {
        if (!barriere[i]) continue;
        const x = i % E.W, y = (i - x) / E.W;
        const v = [x > 0 ? i - 1 : -1, x < E.W - 1 ? i + 1 : -1, y > 0 ? i - E.W : -1, y < E.H - 1 ? i + E.W : -1]
          .find((j) => j >= 0 && !barriere[j] && E.etiq[j]);
        if (v !== undefined) { E.etiq[i] = E.etiq[v]; barriere[i] = 0; }
      }
    }
    // Les écoles suivent le morceau où elles se trouvent (celles hors de la zone restent au morceau principal).
    const morceaux = new Set(numero.values()), uais = zn.uai;
    zn.uai = []; zn.statut = "propose"; zn.a_verifier = true;
    uais.forEach((u) => {
      const e = E.ecoles.find((x) => x.uai === u), cible = e ? zoneEn(e.col, e.lig) : n;
      E.zones.get(morceaux.has(cible) ? cible : n).uai.push(u);
    });
    nettoyerZones();
    majTout(`Zone ${n} recoupée en ${nb} morceaux.`);
    return nb;
  }
  function couperAuTrait() {
    const n = E.choisie, t = E.trait; E.trait = [];
    if (!recouper(n, t)) majTout("Le trait doit traverser la zone choisie de part en part.");
  }
  function peindre(c, l, rayon) {
    const n = E.choisie; if (!n) return;
    for (let y = Math.max(0, Math.floor(l - rayon)); y <= Math.min(E.H - 1, Math.ceil(l + rayon)); y++)
      for (let x = Math.max(0, Math.floor(c - rayon)); x <= Math.min(E.W - 1, Math.ceil(c + rayon)); x++)
        if ((x - c) ** 2 + (y - l) ** 2 <= rayon * rayon && E.etiq[y * E.W + x]) E.etiq[y * E.W + x] = n;
    const z = E.zones.get(n); if (z) z.statut = "propose";
  }
  // Une zone effacée au pinceau disparaît de la liste ; ses écoles sont signalées comme sans zone.
  function nettoyerZones() {
    const presentes = new Set(E.etiq);
    [...E.zones.keys()].forEach((n) => { if (!presentes.has(n)) E.zones.delete(n); });
    if (E.choisie && !E.zones.has(E.choisie)) E.choisie = null;
  }
  function ajouterEcole(n, uai) {
    memoriser();
    E.zones.forEach((z) => { z.uai = z.uai.filter((u) => u !== uai); });   // une école n'a qu'un secteur
    E.zones.get(n).uai.push(uai); E.zones.get(n).statut = "propose"; majTout();
  }
  function retirerEcole(n, uai) { memoriser(); const z = E.zones.get(n); z.uai = z.uai.filter((u) => u !== uai); z.statut = "propose"; majTout(); }
  function valider(n, oui) { const z = E.zones.get(n); if (oui && !z.uai.length) { majTout("Une zone sans école ne peut pas être validée.", "erreur"); return; } z.statut = oui ? "valide" : "propose"; if (oui) z.a_verifier = false; majTout(); }

  // Nombre de morceaux de chaque zone (pixels voisins par un côté) : une zone doit être d'un seul tenant, mais un
  // coup de pinceau ou la fusion de deux zones qui ne se touchent pas peut la couper.
  function compterMorceaux() {
    const vu = new Uint8Array(E.etiq.length), pile = new Int32Array(E.etiq.length), nb = new Map();
    for (let i = 0; i < E.etiq.length; i++) {
      const n = E.etiq[i];
      if (!n || vu[i]) continue;
      nb.set(n, (nb.get(n) || 0) + 1);
      let h = 0; pile[h++] = i; vu[i] = 1;
      while (h) {
        const j = pile[--h], c = j % E.W;
        const essai = (v) => { if (!vu[v] && E.etiq[v] === n) { vu[v] = 1; pile[h++] = v; } };
        if (c > 0) essai(j - 1);
        if (c < E.W - 1) essai(j + 1);
        if (j >= E.W) essai(j - E.W);
        if (j < E.etiq.length - E.W) essai(j + E.W);
      }
    }
    return nb;
  }

  // ------------------------------------------------------------ panneau
  function majTout(message, classe) {
    dessinerCalque(); dessiner(); majCarte();
    const nom = new Map(E.ecoles.map((e) => [e.uai, e.nom]));
    const prises = new Set([...E.zones.values()].flatMap((z) => z.uai));
    const sansZone = E.ecoles.filter((e) => !prises.has(e.uai));
    const valides = [...E.zones.values()].filter((z) => z.statut === "valide").length;
    $("resume").textContent = `${E.zones.size} zones, ${valides} validées · ${E.ecoles.length} écoles dans l'annuaire, ${sansZone.length} sans zone` + (sansZone.length ? ` (${sansZone.map((e) => e.nom).join(", ")})` : "");
    const morceaux = compterMorceaux(), coupees = [...E.zones.keys()].filter((n) => morceaux.get(n) > 1).sort((a, b) => a - b);
    $("morceaux").hidden = !coupees.length;
    $("morceaux").textContent = coupees.length ? `En plusieurs morceaux : ${coupees.map((n) => `zone ${n} (${morceaux.get(n)})`).join(", ")}. Reliez-les au pinceau, ou donnez les morceaux isolés à la zone voisine.` : "";
    const el = $("etat"); el.className = classe || (E.trait.length ? "attente" : "");
    el.textContent = message || ({ choisir: "Cliquez une zone sur le plan ou la carte.", fusionner: "Cliquez la zone à fondre dans la zone choisie.",
      recouper: "Cliquez les points d'un trait qui traverse la zone choisie, puis double-clic ou Entrée.", pinceau: "Glissez sur le plan pour donner des pixels à la zone choisie." })[E.outil];
    const liste = $("zones"); liste.textContent = "";
    [...E.zones.keys()].sort((a, b) => a - b).forEach((n) => {
      const z = E.zones.get(n), div = document.createElement("div");
      div.className = "zone" + (n === E.choisie ? " choisie" : ""); div.dataset.zone = n;
      const marques = (z.a_verifier && z.statut !== "valide" ? '<span class="marque verifier">à vérifier</span>' : "") + (z.statut === "valide" ? '<span class="marque valide">validée</span>' : "")
        + (morceaux.get(n) > 1 ? `<span class="marque verifier coupee">${morceaux.get(n)} morceaux</span>` : "");
      div.innerHTML = `<div class="tete"><span class="pastille" style="background:${z.couleur}"></span><strong>Zone ${n}</strong>${marques}</div><ul class="ecoles"></ul>`;
      const ul = div.querySelector("ul");
      if (!z.uai.length) ul.innerHTML = '<li><em>sans école</em></li>';
      z.uai.forEach((u) => {
        const li = document.createElement("li"); li.innerHTML = `<span>${nom.get(u) || u} <small>${u}</small></span><button type="button" aria-label="Retirer">×</button>`;
        li.querySelector("button").addEventListener("click", (e) => { e.stopPropagation(); retirerEcole(n, u); }); ul.appendChild(li);
      });
      const sel = document.createElement("select");
      sel.innerHTML = '<option value="">Ajouter une école…</option>' + E.ecoles.filter((e) => !z.uai.includes(e.uai)).map((e) => `<option value="${e.uai}">${prises.has(e.uai) ? "" : "● "}${e.nom}</option>`).join("");
      sel.addEventListener("click", (e) => e.stopPropagation());
      sel.addEventListener("change", () => { if (sel.value) ajouterEcole(n, sel.value); });
      div.appendChild(sel);
      const lab = document.createElement("label"); lab.innerHTML = `<input type="checkbox" ${z.statut === "valide" ? "checked" : ""}> Validée`;
      lab.addEventListener("click", (e) => e.stopPropagation());
      lab.querySelector("input").addEventListener("change", (e) => valider(n, e.target.checked));
      div.appendChild(lab);
      div.addEventListener("click", () => { E.choisie = n; majTout(); });
      liste.appendChild(div);
    });
    $("annuler").disabled = !E.histoire.length;
  }
  document.querySelectorAll("[data-outil]").forEach((b) => b.addEventListener("click", () => {
    E.outil = b.dataset.outil; E.trait = [];
    document.querySelectorAll("[data-outil]").forEach((x) => x.setAttribute("aria-pressed", x === b));
    majTout();
  }));
  $("voir-zones").addEventListener("change", dessiner);
  $("annuler").addEventListener("click", annuler);

  // ------------------------------------------------------------ enregistrement
  function telecharger(nom, blob) {
    const a = document.createElement("a"); a.href = URL.createObjectURL(blob); a.download = nom; a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  }
  function etiquettesPNG() {
    const c = document.createElement("canvas"); c.width = E.W; c.height = E.H;
    const cx = c.getContext("2d"), im = cx.createImageData(E.W, E.H);
    for (let i = 0; i < E.etiq.length; i++) { const v = E.etiq[i]; im.data.set([v, v, v, 255], i * 4); }
    cx.putImageData(im, 0, 0);
    return new Promise((ok) => c.toBlob(ok, "image/png"));
  }
  function validationJSON() {
    const prises = new Set([...E.zones.values()].flatMap((z) => z.uai));
    return {
      format: FORMAT, date: new Date().toISOString().slice(0, 10), image_sha256: E.sha, etiquettes: "zones-corrigees.png",
      zones: [...E.zones.keys()].sort((a, b) => a - b).map((n) => { const z = E.zones.get(n); return { zone: n, uai: z.uai, statut: z.statut, a_verifier: z.a_verifier, couleur: z.couleur }; }),
      ecoles_sans_zone: E.ecoles.filter((e) => !prises.has(e.uai)).map((e) => e.uai),
    };
  }
  $("exporter").addEventListener("click", async () => {
    telecharger("zones-corrigees.png", await etiquettesPNG());
    telecharger("validation.json", new Blob([JSON.stringify(validationJSON(), null, 1) + "\n"], { type: "application/json" }));
    majTout("Enregistré : rangez zones-corrigees.png et validation.json dans le dossier du plan, puis lancez secteurs.py.");
  });

  // ------------------------------------------------------------ démarrage
  new ResizeObserver(redimensionner).observe(toile);
  charger().then(() => { cadrer(); majTout(); pret.donnees = true; demarrerCarte(); })
    .catch((err) => {
      if (err.liste) { $("etat").textContent = "Choisissez un plan à vérifier."; return; }
      $("etat").className = "erreur"; $("etat").textContent = "Chargement impossible : " + err.message;
    });

  window.validationPlan = { E, fusionner, recouper, peindre, ajouterEcole, retirerEcole, valider, annuler, validationJSON, etiquettesPNG,
    versEcran, zoneEn, carte, nettoyer: () => { nettoyerZones(); majTout(); } };   // pour le test (tests/verifier_plans.py)
})();
