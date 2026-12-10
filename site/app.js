/* Carte scolaire : écoles, collèges et lycées de France métropolitaine, en calques. */
(function () {
  "use strict";

  // Couleurs : toutes lues dans la charte graphique (variables CSS du bloc :root de style.css),
  // pour que la carte suive l'interface. style.css est chargé avant ce script.
  const CHARTE = getComputedStyle(document.documentElement);
  function charte(nom) {
    const v = CHARTE.getPropertyValue("--" + nom).trim();
    if (!v) console.error("Variable de couleur absente de style.css : --" + nom);
    return v || "#888888";
  }
  const C = {
    encre: charte("encre"), encreDouce: charte("encre-douce"), texteInactif: charte("texte-inactif"),
    surEncre: charte("sur-encre"), grisClair: charte("gris-clair"),
    serie2: charte("graphe-serie-2"), serie2Texte: charte("graphe-serie-2-texte"),
    bande: charte("graphe-bande"), grille: charte("graphe-grille"),
    fondSecours: charte("carte-fond-secours"), contourPublic: charte("carte-contour-public"),
    zoneCommune: charte("carte-zone-commune"), ter: charte("carte-ter"), ligneDefaut: charte("carte-ligne-defaut"),
  };
  // Cividis, du plus bas (bleu nuit) au plus haut (jaune). Lisible pour les daltoniens.
  const ECHELLE = [1, 2, 3, 4, 5].map((i) => charte("donnees-" + i));
  // Valeur ajoutée : même palette cividis, valeurs basses côté bleu, valeurs hautes côté jaune, zéro en gris.
  const DIVERGENTE = [1, 2, 3, 4, 5].map((i) => charte("divergente-" + i));
  const ABSENT = charte("absent");

  // Réglages modifiables dans parametres.js (valeurs par défaut si le fichier manque).
  const VA = Object.assign({
    seuils: { va_reussite: 2, va_note: 0.3 },
    libelles: { proche: "proche de l'attendu", dessous: "en dessous de l'attendu", dessus: "au-dessus de l'attendu" },
    texteZone: "Entre {min} et {max} {unite}, l'écart est considéré comme faible.",
    texteRepartition: "{dessous} % des collèges en dessous de l'attendu, {proches} % proches, {dessus} % au-dessus.",
  }, (window.PARAMETRES && window.PARAMETRES.valeurAjoutee) || {});
  const remplir = (modele, valeurs) => modele.replace(/\{(\w+)\}/g, (m, k) => (k in valeurs ? valeurs[k] : m));

  // Indicateurs proposés pour chaque calque. "doc" pointe vers la section de documentation.
  const pct1 = (v) => fr(v, 1) + " %", pct0 = (v) => fr(v, 0) + " %";
  const INDICATEURS = [
    { cle: "taux_reussite", nom: "Réussite au brevet", type: "seq", fmt: pct1, doc: "brevet" },
    { cle: "taux_mentions", nom: "Mentions au brevet", type: "seq", fmt: pct1, doc: "brevet" },
    { cle: "note_ecrit", nom: "Note aux écrits du brevet", type: "seq", fmt: (v) => fr(v, 1) + " / 20", doc: "brevet" },
    { cle: "va_reussite", nom: "Valeur ajoutée (réussite)", type: "div", fmt: signe, doc: "valeur-ajoutee", unite: "points",
      note: "Écart entre la réussite obtenue et celle attendue au vu du profil des élèves." },
    { cle: "va_note", nom: "Valeur ajoutée (note écrite)", type: "div", fmt: signe, doc: "valeur-ajoutee", unite: "point",
      note: "Écart entre la note obtenue et celle attendue au vu du profil des élèves." },
    { cle: "ips", nom: "Indice de position sociale (IPS)", court: "IPS", type: "seq", fmt: (v) => fr(v, 1), doc: "ips",
      note: "Plus l'IPS est élevé, plus le milieu social des élèves est favorisé." },
    { cle: "eval_fr", nom: "Évaluations 6e (français)", type: "seq", fmt: (v) => fr(v, 0), doc: "evaluations" },
    { cle: "eval_ma", nom: "Évaluations 6e (maths)", type: "seq", fmt: (v) => fr(v, 0), doc: "evaluations" },
    { cle: "score", nom: "Score agrégé", court: "Score au brevet", type: "seq", fmt: (v) => fr(v, 1), doc: "score",
      note: "Moyenne des taux de réussite, de mentions et de mentions très bien. À lire avec précaution." },
  ];
  const GT = "Voie générale et technologique", PRO = "Voie professionnelle", SOCIAL = "Milieu social", SYNTHESE = "Synthèse";
  const NOTE_VA = "Écart entre le résultat obtenu et celui attendu au vu du profil des élèves.";
  const NOTE_ACCES = "Part des élèves de seconde qui obtiennent le bac en restant dans le lycée.";
  const INDICATEURS_LYCEES = [
    { cle: "gt_reussite", groupe: GT, nom: "Réussite au bac", court: "Réussite au bac GT", type: "seq", fmt: pct0 },
    { cle: "gt_mentions", groupe: GT, nom: "Mentions au bac", court: "Mentions au bac GT", type: "seq", fmt: pct0 },
    { cle: "gt_acces", groupe: GT, nom: "Accès de la seconde au bac", court: "Accès au bac GT", type: "seq", fmt: pct0, note: NOTE_ACCES },
    { cle: "gt_va_reussite", groupe: GT, nom: "Valeur ajoutée (réussite)", court: "Valeur ajoutée GT", type: "div", fmt: signe0, unite: "points", note: NOTE_VA },
    { cle: "gt_va_acces", groupe: GT, nom: "Valeur ajoutée (accès au bac)", court: "Valeur ajoutée accès GT", type: "div", fmt: signe0, unite: "points", note: NOTE_VA },
    { cle: "pro_reussite", groupe: PRO, nom: "Réussite au bac pro", court: "Réussite au bac pro", type: "seq", fmt: pct0 },
    { cle: "pro_mentions", groupe: PRO, nom: "Mentions au bac pro", court: "Mentions au bac pro", type: "seq", fmt: pct0 },
    { cle: "pro_acces", groupe: PRO, nom: "Accès de la seconde au bac pro", court: "Accès au bac pro", type: "seq", fmt: pct0, note: NOTE_ACCES },
    { cle: "pro_va_reussite", groupe: PRO, nom: "Valeur ajoutée (réussite)", court: "Valeur ajoutée pro", type: "div", fmt: signe0, unite: "points", note: NOTE_VA },
    { cle: "pro_va_acces", groupe: PRO, nom: "Valeur ajoutée (accès au bac)", court: "Valeur ajoutée accès pro", type: "div", fmt: signe0, unite: "points", note: NOTE_VA },
    { cle: "ips", groupe: SOCIAL, nom: "IPS du lycée", court: "IPS du lycée", type: "seq", fmt: (v) => fr(v, 1),
      note: "Plus l'IPS est élevé, plus le milieu social des élèves est favorisé." },
    { cle: "ips_gt", groupe: SOCIAL, nom: "IPS de la voie générale et techno", court: "IPS voie GT", type: "seq", fmt: (v) => fr(v, 1) },
    { cle: "ips_pro", groupe: SOCIAL, nom: "IPS de la voie pro", court: "IPS voie pro", type: "seq", fmt: (v) => fr(v, 1) },
    { cle: "score", groupe: SYNTHESE, nom: "Score de la voie générale", court: "Score voie générale", type: "seq", fmt: (v) => fr(v, 1),
      note: "Moyenne des taux de réussite, de mentions et de mentions très bien au bac général. À lire avec précaution." },
  ];

  // Écoles : aucun résultat d'évaluation n'est publié école par école ; l'IPS décrit le milieu social, pas le niveau.
  const INDICATEURS_ECOLES = [
    { cle: "ips", nom: "Indice de position sociale (IPS)", court: "IPS", type: "seq", fmt: (v) => fr(v, 1),
      note: "Plus l'IPS est élevé, plus le milieu social des élèves est favorisé. Ce n'est pas un indicateur de niveau : aucun résultat d'évaluation n'est publié école par école." },
    { cle: "classe", nom: "Taille des classes", court: "Élèves par classe", type: "seq", fmt: (v) => fr(v, 1),
      note: "Nombre moyen d'élèves par classe élémentaire (maternelles : classes de maternelle)." },
    // Évaluations de 6e du collège de secteur (pipeline/ecoles_6e.py), sur l'échelle du calque Collèges.
    { cle: "e6_fr", nom: "Entrée en 6e (français)", court: "6e, français", type: "seq", fmt: (v) => fr(v, 0),
      note: "Évaluations de 6e en français du collège de secteur : ce ne sont pas les résultats de l'école. Écoles privées et écoles sans collège de secteur connu : en gris." },
    { cle: "e6_ma", nom: "Entrée en 6e (maths)", court: "6e, maths", type: "seq", fmt: (v) => fr(v, 0),
      note: "Évaluations de 6e en mathématiques du collège de secteur : ce ne sont pas les résultats de l'école. Écoles privées et écoles sans collège de secteur connu : en gris." },
  ];

  // Les trois calques. Chaque type d'établissement a sa forme : cercle (écoles),
  // carré (collèges), triangle (lycées), de plus en plus grands.
  const CALQUES = [
    { cle: "colleges", nom: "Collèges", pluriel: "collèges", forme: "carre", indicateurs: INDICATEURS, defaut: "taux_reussite",
      perimetre: "Collèges de France métropolitaine ; couleurs réparties sur l'ensemble de ces collèges.",
      zones: { libelle: "Secteurs des collèges publics",
        note: "Les secteurs sont ceux des collèges publics. Ils restent affichés quand seuls les privés sont visibles, avec la couleur de leur collège. Ils apparaissent en zoomant sur un département ; quelques départements absents du fichier national de carte scolaire n'en ont pas." } },
    { cle: "lycees", nom: "Lycées", pluriel: "lycées", forme: "triangle", indicateurs: INDICATEURS_LYCEES, defaut: "ips", voies: true,
      perimetre: "Lycées de France métropolitaine ; couleurs réparties sur l'ensemble de ces lycées.",
      zones: { libelle: "Secteurs des lycées", indisponible: true,
        note: "Non publiés en open data : l'affectation en lycée passe par Affelnet, avec des règles propres à chaque académie." } },
    // Écoles : environ 46 000, chargées par département à partir du zoom ZOOM_ECOLES ; couleurs calculées
    // sur toute la France métropolitaine (meta.json, ecoles.couleurs) pour ne pas dépendre des départements chargés.
    { cle: "ecoles", nom: "Écoles", pluriel: "écoles", forme: "cercle", indicateurs: INDICATEURS_ECOLES, defaut: "ips",
      niveaux: true, parDepartement: true, libellePrive: "Privées",
      perimetre: "Écoles de France métropolitaine ; couleurs réparties sur l'ensemble de ces écoles. Elles apparaissent en zoomant sur une région, comme les secteurs des collèges.",
      // Remplacé au démarrage quand des secteurs d'écoles sont publiés (ajouterSecteursEcoles).
      zones: { libelle: "Secteurs des écoles publiques", indisponible: true,
        note: "Pas encore disponibles." } },
  ];
  const calque = (cle) => CALQUES.find((c) => c.cle === cle);

  const $ = (id) => document.getElementById(id);
  const etat = $("etat");
  let donnees = null;          // collèges (GeoJSON)
  const sources = {};          // données chargées par calque

  function fr(v, nd) {
    return Number(v).toLocaleString("fr-FR", { minimumFractionDigits: nd, maximumFractionDigits: nd });
  }
  function signe(v) {
    const s = fr(Math.abs(v), 1);
    return (v > 0 ? "+" : v < 0 ? "−" : "") + s;
  }
  // Rang : « 1er », « 2e », « 13 249e ».
  const eme = (n) => (Number(n) === 1 ? "1er" : fr(n, 0) + "e");
  function signe0(v) {
    return (v > 0 ? "+" : v < 0 ? "−" : "") + fr(Math.abs(v), 0);
  }
  function quantile(sorted, q) {
    if (!sorted.length) return 0;
    const i = (sorted.length - 1) * q, lo = Math.floor(i), hi = Math.ceil(i);
    return sorted[lo] + (sorted[hi] - sorted[lo]) * (i - lo);
  }
  function echapper(s) {
    return String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  }

  // ---------------------------------------------------------------- réglages des calques
  // Gardés d'une visite à l'autre dans le navigateur (sans effet si le stockage est bloqué).
  const CLE_STOCKAGE = "carte-scolaire-calques-v1";
  const reglages = {};
  (function chargerReglages() {
    let lu = {};
    try { lu = JSON.parse(localStorage.getItem(CLE_STOCKAGE) || "{}") || {}; } catch (e) { lu = {}; }
    CALQUES.filter((c) => !c.bientot).forEach((c) => {
      const r = Object.assign({ actif: true, indicateur: c.defaut, public: true, prive: true, voie_gt: true, voie_pro: true, mat: true, elem: true, zones: true }, lu[c.cle] || {});
      if (!c.indicateurs.some((i) => i.cle === r.indicateur)) r.indicateur = c.defaut;
      reglages[c.cle] = r;
    });
    reglages.transports = Object.assign({ actif: false }, lu.transports || {}); // masqué par défaut (22/11/2026)
  })();
  function sauverReglages() {
    try { localStorage.setItem(CLE_STOCKAGE, JSON.stringify(reglages)); } catch (e) { /* stockage indisponible */ }
  }
  const indicateurDe = (c) => c.indicateurs.find((i) => i.cle === reglages[c.cle].indicateur) || c.indicateurs[0];

  // ---------------------------------------------------------------- carte
  // Si le fond de carte ne répond pas, on garde au moins les points sur un fond uni.
  const STYLE_SECOURS = { version: 8, sources: {}, layers: [{ id: "fond", type: "background", paint: { "background-color": C.fondSecours } }] };
  const carte = new maplibregl.Map({
    container: "carte",
    style: "https://tiles.openfreemap.org/styles/positron",
    center: [2.4, 46.6],  // France métropolitaine ; cadrer() ajuste ensuite sur les établissements
    zoom: 5,
    attributionControl: { compact: true },
  });
  window.carteScolaire = carte;  // accès pour le test automatique (tests/verifier_site.py)
  let secours = false;
  carte.on("error", () => {
    if (!secours && !carte.isStyleLoaded()) { secours = true; carte.setStyle(STYLE_SECOURS); }
  });
  carte.addControl(new maplibregl.NavigationControl({ showCompass: false }), "top-right");
  carte.addControl(new maplibregl.GeolocateControl({ positionOptions: { enableHighAccuracy: true } }), "top-right");

  // Formes : images « champ de distance » (SDF), que MapLibre peut colorer selon l'indicateur
  // et entourer d'un contour (halo) dont l'épaisseur dépend du secteur public ou privé.
  // Tailles en pixels à icon-size 1 : cercle 10, carré 13, triangle 22 de côté.
  const FORMES = {
    cercle: { demi: 5, d: (x, y) => Math.hypot(x, y) - 5 },
    carre: { demi: 6.5, d: (x, y) => {
      const r = 1.5, qx = Math.abs(x) - (6.5 - r), qy = Math.abs(y) - (6.5 - r);
      return Math.hypot(Math.max(qx, 0), Math.max(qy, 0)) + Math.min(Math.max(qx, qy), 0) - r;
    } },
    triangle: { demi: 11, d: (x, y) => {
      // Triangle équilatéral pointe en haut, centré sur son centre de gravité (formule d'I. Quilez).
      const R = 11, k = Math.sqrt(3);
      let px = Math.abs(x) - R, py = -y + R / k;
      if (px + k * py > 0) { const nx = (px - k * py) / 2, ny = (-k * px - py) / 2; px = nx; py = ny; }
      px -= Math.min(Math.max(px, -2 * R), 0);
      return -Math.hypot(px, py) * Math.sign(py);
    } },
  };
  function ajouterFormes() {
    const ratio = 2, marge = 7;
    Object.entries(FORMES).forEach(([nom, f]) => {
      if (carte.hasImage("forme-" + nom)) return;
      const cote = Math.ceil((f.demi + marge) * 2), S = cote * ratio, data = new Uint8ClampedArray(S * S * 4);
      for (let j = 0; j < S; j++) for (let i = 0; i < S; i++) {
        const x = (i + 0.5) / ratio - cote / 2, y = (j + 0.5) / ratio - cote / 2;
        data[(j * S + i) * 4 + 3] = Math.max(0, Math.min(255, Math.round(255 * (0.75 - f.d(x, y) / 8))));
      }
      carte.addImage("forme-" + nom, { width: S, height: S, data }, { pixelRatio: ratio, sdf: true });
    });
  }
  // Petite icône de la forme, pour le panneau et les légendes.
  function iconeForme(forme, { couleur = ECHELLE[3], prive = false, taille = 22, gris = false } = {}) {
    const fill = gris ? C.grisClair : couleur;
    const trait = prive && !gris ? `stroke="${C.encre}" stroke-width="2.5"` : `stroke="${C.contourPublic}" stroke-width="1.5"`;
    const fig = forme === "cercle" ? `<circle cx="11" cy="11" r="7" fill="${fill}" ${trait}/>`
      : forme === "carre" ? `<rect x="3.5" y="3.5" width="15" height="15" rx="2" fill="${fill}" ${trait}/>`
      : `<path d="M11 2.5 L20 18.5 L2 18.5 Z" fill="${fill}" ${trait} stroke-linejoin="round"/>`;
    return `<svg class="forme" width="${taille}" height="${taille}" viewBox="0 0 22 22" aria-hidden="true">${fig}</svg>`;
  }

  // Échelles séquentielles : les couleurs sont posées sur les quantiles (5 %, 25 %, médiane,
  // 75 %, 95 %) pour que chaque teinte couvre à peu près autant d'établissements et que les écarts
  // restent lisibles même quand les valeurs sont serrées.
  function domaine(ind, features, fixes) {
    if (fixes && fixes[ind.cle]) return { stops: fixes[ind.cle].stops.slice(), n: fixes[ind.cle].n };
    const vals = features.map((f) => f.properties[ind.cle]).filter((v) => typeof v === "number").sort((a, b) => a - b);
    if (ind.type === "div") {
      // Zone neutre : entre -seuil et +seuil, l'établissement fait à peu près ce qui était attendu.
      const s = Number(VA.seuils[ind.cle] ?? 2) || 0;
      const m = Math.max(Math.abs(quantile(vals, 0.05)), Math.abs(quantile(vals, 0.95)), s * 2) || 1;
      return {
        stops: [-m, -s, 0, s, m], m, s, n: vals.length,
        dessous: vals.filter((v) => v < -s).length,
        proches: vals.filter((v) => Math.abs(v) <= s).length,
        dessus: vals.filter((v) => v > s).length,
      };
    }
    const stops = [0.05, 0.25, 0.5, 0.75, 0.95].map((q) => quantile(vals, q));
    for (let i = 1; i < stops.length; i++) if (stops[i] <= stops[i - 1]) stops[i] = stops[i - 1] + 1e-6;
    return { stops, n: vals.length };
  }

  function couleur(ind, features, fixes) {
    const d = domaine(ind, features, fixes);
    const pal = ind.type === "div" ? DIVERGENTE : ECHELLE;
    if (ind.type === "div") {
      const val = ["get", ind.cle];
      const expr = ["case",
        ["!", ["has", ind.cle]], ABSENT,
        ["<=", ["abs", val], d.s], pal[2],
        ["interpolate", ["linear"], val, -d.m, pal[0], -d.s, pal[1], d.s, pal[3], d.m, pal[4]]];
      return { expr, d, pal };
    }
    const stops = pal.flatMap((c, i) => [d.stops[i], c]);
    return { expr: ["case", ["has", ind.cle], ["interpolate", ["linear"], ["get", ind.cle], ...stops], ABSENT], d, pal };
  }

  function filtreSecteur(r) {
    const secteurs = [];
    if (r.public) secteurs.push("public");
    if (r.prive) secteurs.push("privé");
    return ["in", ["get", "secteur"], ["literal", secteurs]];
  }

  // Filière des lycées, d'après leur type dans l'annuaire de l'Éducation nationale.
  // Les lycées polyvalents (et agricoles, que l'annuaire ne distingue pas) ont les deux voies :
  // ils restent visibles tant qu'une des deux voies est cochée.
  const TYPE_GT = "Lycée général et technologique", TYPE_PRO = "Lycée professionnel";
  function filtreVoie(r) {
    if (!r.voie_gt && !r.voie_pro) return false;
    const caches = [];
    if (!r.voie_gt) caches.push(TYPE_GT);
    if (!r.voie_pro) caches.push(TYPE_PRO);
    return ["!", ["in", ["get", "type"], ["literal", caches]]];
  }
  // Niveau des écoles : les écoles primaires (maternelle et élémentaire) restent visibles tant qu'un des deux niveaux est coché.
  function filtreNiveau(r) {
    if (!r.mat && !r.elem) return false;
    const caches = [];
    if (!r.mat) caches.push("maternelle");
    if (!r.elem) caches.push("elementaire");
    return ["!", ["in", ["get", "niveau"], ["literal", caches]]];
  }
  const filtreCalque = (c, r) => (c.voies ? ["all", filtreSecteur(r), filtreVoie(r)] : c.niveaux ? ["all", filtreSecteur(r), filtreNiveau(r)] : filtreSecteur(r));

  // Calque de points d'un type d'établissement : sa forme, colorée selon l'indicateur.
  function ajouterCalqueCarte(c, avant) {
    carte.addSource(c.cle, { type: "geojson", data: sources[c.cle] });
    const prive = ["==", ["get", "secteur"], "privé"];
    const couche = (id, zooms, taille, halo, dessous) => carte.addLayer(Object.assign({
      id, type: "symbol", source: c.cle,
      layout: { "icon-image": "forme-" + c.forme, "icon-size": taille, "icon-allow-overlap": true, "icon-ignore-placement": true },
      paint: { "icon-color": ABSENT, "icon-halo-color": ["case", prive, C.encre, C.contourPublic], "icon-halo-width": halo },
    }, zooms), dessous);
    if (!c.parDepartement) {
      couche(c.cle, {}, ["interpolate", ["linear"], ["zoom"], 8, 0.55, 11, 0.85, 13, 1, 16, 1.4],
        ["interpolate", ["linear"], ["zoom"], 8, ["case", prive, 1.3, 0.6], 13, ["case", prive, 2.4, 1]], avant);
      return;
    }
    // Écoles : de ZOOM_ECOLES (une région) à ZOOM_ECOLES_DESSUS, petits points sous les collèges et les lycées
    // (couche « -loin ») pour voir la densité et les couleurs sans masquer les collèges ; au-delà, formes au-dessus.
    couche(c.cle + "-loin", { minzoom: ZOOM_ECOLES, maxzoom: ZOOM_ECOLES_DESSUS },
      ["interpolate", ["linear"], ["zoom"], ZOOM_ECOLES, 0.3, ZOOM_ECOLES_DESSUS, 0.65],
      ["case", prive, 0.9, 0.4], carte.getLayer("colleges") ? "colleges" : avant);
    couche(c.cle, { minzoom: ZOOM_ECOLES_DESSUS }, ["interpolate", ["linear"], ["zoom"], 8, 0.55, 11, 0.85, 13, 1, 16, 1.4],
      ["interpolate", ["linear"], ["zoom"], 8, ["case", prive, 1.3, 0.6], 13, ["case", prive, 2.4, 1]], avant);
  }
  // Couches d'un calque de points (les écoles en ont deux, selon le zoom).
  const couchesCalque = (c) => [c.cle, c.cle + "-loin"].filter((id) => carte.getLayer(id));

  const perimetre = (c) => (c.perimetre ? `<p class="note">${echapper(c.perimetre)}</p>` : "");

  // Légende d'un calque : courte (dégradé et bornes) et notes (affichées avec les réglages).
  function legende(c, ind, d, pal) {
    const features = sources[c.cle].features;
    const manquants = (c.parDepartement ? metaEcoles.total || 0 : features.length) - d.n;
    const sans = manquants > 0 ? `<p class="note">En gris : ${manquants} ${c.pluriel} sans donnée.</p>` : "";
    if (ind.type === "div") {
      const pos = (x) => (((x + d.m) / (2 * d.m)) * 100).toFixed(1) + "%";
      const p100 = (k) => Math.round((100 * k) / (d.n || 1));
      return {
        courte: `<div class="degrade" style="background:linear-gradient(90deg,${pal[0]} 0%,${pal[1]} ${pos(-d.s)},${pal[2]} ${pos(-d.s)},${pal[2]} ${pos(d.s)},${pal[3]} ${pos(d.s)},${pal[4]} 100%)"></div>` +
          `<div class="bornes"><span>${ind.fmt(-d.m)}</span><span>${echapper(VA.libelles.proche)}</span><span>${ind.fmt(d.m)}</span></div>`,
        notes: perimetre(c) + `<p class="note">${ind.note || ""} ${echapper(remplir(VA.texteZone, { min: ind.fmt(-d.s), max: ind.fmt(d.s), unite: ind.unite }))}</p>` +
          `<p class="note">${echapper(remplir(VA.texteRepartition, { dessous: p100(d.dessous), proches: p100(d.proches), dessus: p100(d.dessus), etablissements: c.pluriel }))}</p>` + sans,
      };
    }
    return {
      courte: `<div class="degrade" style="background:linear-gradient(90deg,${pal.join(",")})"></div>` +
        `<div class="bornes"><span>${ind.fmt(d.stops[0])}</span><span>${ind.fmt(d.stops[2])}</span><span>${ind.fmt(d.stops[4])}</span></div>`,
      notes: `<p class="note">La teinte du milieu correspond à la médiane : la moitié des ${c.pluriel} est au-dessus.</p>` +
        (ind.note ? `<p class="note">${ind.note}</p>` : "") + sans + perimetre(c),
    };
  }

  function appliquerCalque(c) {
    if (!sources[c.cle] || !carte.getLayer(c.cle)) return;
    const r = reglages[c.cle], ind = indicateurDe(c);
    const { expr, d, pal } = couleur(ind, sources[c.cle].features, c.parDepartement ? metaEcoles.couleurs : null);
    couchesCalque(c).forEach((id) => {
      carte.setPaintProperty(id, "icon-color", expr);
      carte.setFilter(id, filtreCalque(c, r));
      carte.setLayoutProperty(id, "visibility", r.actif ? "visible" : "none");
    });
    if (c.cle === "colleges" && carte.getLayer("secteurs-fond")) {
      carte.setPaintProperty("secteurs-fond", "fill-color", expr);
      const vis = r.actif && r.zones ? "visible" : "none";
      ["secteurs-fond", "secteurs-contour", "secteurs-surligne"].forEach((id) => carte.setLayoutProperty(id, "visibility", vis));
      if (carte.getLayer("secteurs-fond")) chargerSecteursVisibles();  // charge les départements visibles et met à jour l'indication
    }
    if (c.cle === "ecoles" && carte.getLayer("secteurs-ecoles-fond")) {
      carte.setPaintProperty("secteurs-ecoles-fond", "fill-color", expr);
      // « in » : une zone des communes peut valoir pour les deux niveaux (niveau « elementaire maternelle »).
      const niv = ["in", niveauZones(), ["get", "niveau"]];
      carte.setFilter("secteurs-ecoles-fond", niv);
      carte.setFilter("secteurs-ecoles-contour", ["all", niv, ["!", ["has", "regle"]]]);
      carte.setFilter("secteurs-ecoles-commune", ["all", niv, ["has", "regle"]]);
      const vis = r.actif && r.zones && (r.mat || r.elem) ? "visible" : "none";
      ["secteurs-ecoles-fond", "secteurs-ecoles-contour", "secteurs-ecoles-commune", "secteurs-ecoles-surligne"].forEach((id) => carte.setLayoutProperty(id, "visibility", vis));
      if (ficheCourante && ficheCourante.type === "ecole") surlignerSecteurEcole(ficheCourante.p);
    }
    if (c.parDepartement) chargerEcolesVisibles();
    const l = legende(c, ind, d, pal);
    const el = document.querySelector(`.calque[data-calque="${c.cle}"]`);
    if (!el) return;
    el.querySelector(".calque-legende").innerHTML = r.actif
      ? `<div class="legende-ligne">${iconeForme(c.forme, { taille: 16 })}<div class="legende-corps"><span class="legende-nom">${echapper(ind.court || ind.nom)}</span>${l.courte}</div></div>`
      : "";
    el.querySelector(".legende-notes").innerHTML = l.notes;
  }

  // ---------------------------------------------------------------- panneau des calques
  const estMobile = () => window.innerWidth < 760;

  function resume(c) {
    const r = reglages[c.cle];
    if (!r.actif) return "Masqués";
    const ind = indicateurDe(c);
    const morceaux = [ind.court || ind.nom];
    morceaux.push(r.public && r.prive ? "publics et privés" : r.public ? "publics" : r.prive ? "privés" : "aucun établissement");
    if (c.voies && r.voie_gt !== r.voie_pro) morceaux.push(r.voie_gt ? "voie générale et techno" : "voie pro");
    if (c.voies && !r.voie_gt && !r.voie_pro) morceaux.push("aucune voie");
    if (c.niveaux && r.mat !== r.elem) morceaux.push(r.mat ? "maternelles" : "élémentaires");
    if (c.niveaux && !r.mat && !r.elem) morceaux.push("aucun niveau");
    if (c.zones && !c.zones.indisponible && r.zones) morceaux.push("zones");
    return morceaux.join(", ");
  }

  function optionsIndicateurs(c) {
    const dispo = c.indicateurs.filter((i) => (c.parDepartement ? Boolean((metaEcoles.couleurs || {})[i.cle])
      : sources[c.cle].features.some((f) => typeof f.properties[i.cle] === "number")));
    const opt = (i) => `<option value="${i.cle}"${i.cle === reglages[c.cle].indicateur ? " selected" : ""}>${echapper(i.nom)}</option>`;
    if (!dispo.some((i) => i.groupe)) return dispo.map(opt).join("");
    const groupes = [...new Set(dispo.map((i) => i.groupe))];
    return groupes.map((g) => `<optgroup label="${echapper(g)}">${dispo.filter((i) => i.groupe === g).map(opt).join("")}</optgroup>`).join("");
  }

  function construirePanneau() {
    const html = CALQUES.map((c) => {
      if (c.bientot || !sources[c.cle]) {
        const raison = c.bientot ? "Bientôt disponible" : "Données indisponibles pour le moment";
        return `<section class="calque calque-inactif" data-calque="${c.cle}">
          <div class="calque-tete">
            <div class="calque-ouvrir">${iconeForme(c.forme, { gris: true })}<span class="calque-titres"><span class="calque-nom">${c.nom}</span><span class="calque-resume">${raison}</span></span></div>
            <button type="button" class="interrupteur" role="switch" aria-checked="false" disabled aria-label="Afficher les ${c.pluriel} (${raison.toLowerCase()})"></button>
          </div>
        </section>`;
      }
      const r = reglages[c.cle], id = "reglages-" + c.cle;
      const z = c.zones;
      return `<section class="calque" data-calque="${c.cle}">
        <div class="calque-tete">
          <button type="button" class="calque-ouvrir" aria-expanded="false" aria-controls="${id}">
            ${iconeForme(c.forme)}
            <span class="calque-titres"><span class="calque-nom">${c.nom}</span><span class="calque-resume"></span></span>
            <svg class="chevron" width="20" height="20" viewBox="0 0 24 24" aria-hidden="true"><path d="M6 9l6 6 6-6" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>
          </button>
          <button type="button" class="interrupteur" role="switch" data-reglage="actif" aria-checked="${r.actif}" aria-label="Afficher les ${c.pluriel}"></button>
        </div>
        <div class="calque-legende" aria-live="polite"></div>
        <div class="calque-reglages" id="${id}" hidden>
          <label class="champ" for="indicateur-${c.cle}">Couleur selon</label>
          <select id="indicateur-${c.cle}" data-reglage="indicateur">${optionsIndicateurs(c)}</select>
          <div class="champ">Établissements</div>
          <div class="puces" role="group" aria-label="Établissements affichés">
            <button type="button" data-reglage="public" aria-pressed="${r.public}">${iconeForme(c.forme, { taille: 18 })}Publics</button>
            <button type="button" data-reglage="prive" aria-pressed="${r.prive}">${iconeForme(c.forme, { taille: 18, prive: true })}${c.libellePrive || "Privés sous contrat"}</button>
          </div>
          ${c.niveaux ? `<div class="champ">Niveau</div>
          <div class="puces" role="group" aria-label="Niveaux affichés">
            <button type="button" data-reglage="mat" aria-pressed="${r.mat}">Maternelles</button>
            <button type="button" data-reglage="elem" aria-pressed="${r.elem}">Élémentaires</button>
          </div>
          <p class="note">Les écoles primaires (maternelle et élémentaire) restent affichées tant qu'un des deux niveaux est coché.</p>` : ""}
          ${c.voies ? `<div class="champ">Filière</div>
          <div class="puces" role="group" aria-label="Filières affichées">
            <button type="button" data-reglage="voie_gt" aria-pressed="${r.voie_gt}">Voie générale et techno</button>
            <button type="button" data-reglage="voie_pro" aria-pressed="${r.voie_pro}">Voie pro</button>
          </div>
          <p class="note">Selon le type du lycée dans l'annuaire de l'Éducation nationale. Les lycées polyvalents et agricoles restent affichés tant qu'une des deux voies est cochée.</p>` : ""}
          ${z ? `<div class="champ">Zones</div>
          <div class="ligne-zones${z.indisponible ? " indisponible" : ""}">
            <span>${z.libelle}</span>
            <button type="button" class="interrupteur" role="switch" data-reglage="zones" aria-checked="${z.indisponible ? "false" : r.zones}"${z.indisponible ? " disabled" : ""} aria-label="${z.libelle}"></button>
          </div>
          <p class="note">${z.note}</p>` : ""}
          <div class="legende-notes"></div>
        </div>
      </section>`;
    }).join("");
    $("calques").innerHTML = html + `<p class="cle-contour"><span>${iconeForme("carre", { taille: 16 })} contour fin : public</span>
      <span>${iconeForme("carre", { taille: 16, prive: true })} contour épais : privé</span></p>`;
    majPanneau();
    // Sur ordinateur, les réglages des calques affichés sont ouverts d'emblée.
    if (!estMobile()) CALQUES.forEach((c) => { if (reglages[c.cle] && reglages[c.cle].actif && sources[c.cle]) ouvrirReglages(c.cle, true); });
  }

  function majPanneau() {
    CALQUES.forEach((c) => {
      const el = document.querySelector(`.calque[data-calque="${c.cle}"]:not(.calque-inactif)`);
      if (!el) return;
      const r = reglages[c.cle];
      el.querySelector(".calque-resume").textContent = resume(c);
      el.querySelector('[data-reglage="actif"]').setAttribute("aria-checked", String(r.actif));
      el.querySelectorAll(".puces [data-reglage]").forEach((b) => b.setAttribute("aria-pressed", String(r[b.dataset.reglage])));
      const z = el.querySelector('[data-reglage="zones"]:not([disabled])');
      if (z) z.setAttribute("aria-checked", String(r.zones));
      el.classList.toggle("masque", !r.actif);
      appliquerCalque(c);
    });
    const n = CALQUES.filter((c) => reglages[c.cle] && reglages[c.cle].actif && sources[c.cle]).length;
    $("compte").textContent = n === 0 ? "aucun affiché" : n === 1 ? "1 affiché" : `${n} affichés`;
  }

  function ouvrirReglages(cle, ouvrir) {
    const el = document.querySelector(`.calque[data-calque="${cle}"]`);
    if (!el || el.classList.contains("calque-inactif")) return;
    const bouton = el.querySelector(".calque-ouvrir");
    if (ouvrir && estMobile()) {
      // Sur mobile, un seul calque ouvert à la fois pour garder la carte visible.
      document.querySelectorAll('.calque .calque-ouvrir[aria-expanded="true"]').forEach((b) => {
        if (b !== bouton) { b.setAttribute("aria-expanded", "false"); $(b.getAttribute("aria-controls")).hidden = true; }
      });
    }
    bouton.setAttribute("aria-expanded", String(ouvrir));
    $(bouton.getAttribute("aria-controls")).hidden = !ouvrir;
    el.classList.toggle("ouvert", ouvrir);
  }

  function initPanneau() {
    const zone = $("calques");
    zone.addEventListener("click", (e) => {
      if (e.target.closest("[data-transports-actif]")) {
        reglages.transports.actif = !reglages.transports.actif;
        sauverReglages();
        majTransports();
        return;
      }
      const ouvrir = e.target.closest(".calque-ouvrir");
      if (ouvrir && ouvrir.tagName === "BUTTON") {
        ouvrirReglages(ouvrir.closest(".calque").dataset.calque, ouvrir.getAttribute("aria-expanded") !== "true");
        $("panneau").classList.remove("replie");
        $("panneau-tete").setAttribute("aria-expanded", "true");
        return;
      }
      const b = e.target.closest("button[data-reglage]");
      if (!b || b.disabled) return;
      const cle = b.closest(".calque").dataset.calque, k = b.dataset.reglage;
      reglages[cle][k] = !reglages[cle][k];
      sauverReglages();
      majPanneau();
    });
    zone.addEventListener("change", (e) => {
      const sel = e.target.closest("select[data-reglage]");
      if (!sel) return;
      const cle = sel.closest(".calque").dataset.calque;
      reglages[cle].indicateur = sel.value;
      sauverReglages();
      majPanneau();
    });
    // Le titre « Calques » replie ou déplie tout le panneau (utile sur mobile).
    $("panneau-tete").addEventListener("click", () => {
      const replie = $("panneau").classList.toggle("replie");
      $("panneau-tete").setAttribute("aria-expanded", String(!replie));
    });
    // Les contrôles de la carte (attribution) restent au-dessus du panneau sur mobile.
    if (window.ResizeObserver) new ResizeObserver(() => {
      document.documentElement.style.setProperty("--panneau-h", $("panneau").offsetHeight + "px");
    }).observe($("panneau"));
  }

  // ---------------------------------------------------------------- fiche
  // La fiche montre un graphique d'évolution à la fois ; des boutons changent d'indicateur.
  // Médianes nationales (France métropolitaine) et par académie : la fiche collège compare à son académie.
  let medianes = { brevet: {}, ips: {}, eval6e: {} };
  let medianesAcademies = {};
  const medianesCollege = (p) => Object.assign({ brevet: {}, ips: {}, eval6e: {} }, medianesAcademies[p.academie] || medianes);
  // « académie de Lyon », « académie d'Aix-Marseille ».
  const academieDe = (a) => (/^[aeiouyéèêâîô]/i.test(a || "") ? "d'" : "de ") + (a || "");
  let medianesLycees = { gt: {}, pro: {}, ips: {} };
  let medianesLyceesAcademies = {};
  // Onglet choisi, gardé pour la fiche suivante du même type.
  const ongletsChoisis = { college: "brevet", lycee: "gt", ecole: "ips" };
  let ficheCourante = null;
  let adresseCourante = null;  // adresse affichée dans la fiche (pour « Signaler une erreur »)
  const BOUTON_SIGNALER = ' · <button type="button" class="lien-signaler" data-signaler>Signaler une erreur</button>';
  const ENCRE = C.encre, MAGENTA = C.serie2, MAGENTA_TEXTE = C.serie2Texte, MEDIANE = C.texteInactif, BANDE = C.bande;

  function seuilVA(cle) { return Number(VA.seuils[cle]) || 0; }
  function lectureVA(cle, v) {
    if (Math.abs(v) <= seuilVA(cle)) return VA.libelles.proche;
    return v > 0 ? VA.libelles.dessus : VA.libelles.dessous;
  }
  const num = (v) => typeof v === "number" && isFinite(v);
  const dernier = (lignes, cle) => { for (let i = lignes.length - 1; i >= 0; i--) if (num(lignes[i][cle])) return lignes[i]; return null; };
  const anneeCourte = (a) => String(a).replace(/^20(\d\d)-20(\d\d)$/, "$1-$2");

  function pasJoli(etendue) {
    const brut = etendue / 4, p = Math.pow(10, Math.floor(Math.log10(brut || 1)));
    for (const m of [1, 2, 2.5, 5, 10]) if (m * p >= brut) return m * p;
    return 10 * p;
  }
  function echelle(vals, o) {
    let lo = Math.min(...vals), hi = Math.max(...vals);
    if (o.sym) { const m = Math.max(Math.abs(lo), Math.abs(hi), o.demiMin || 1); lo = -m; hi = m; }
    if (hi - lo < (o.etendueMin || 0)) { const c = (hi + lo) / 2; lo = c - o.etendueMin / 2; hi = c + o.etendueMin / 2; }
    const pas = pasJoli(hi - lo);
    let min = Math.floor(lo / pas) * pas, max = Math.ceil(hi / pas) * pas;
    if (o.plancher !== undefined) min = Math.max(min, o.plancher);
    if (o.plafond !== undefined) max = Math.min(max, o.plafond);
    if (max <= min) max = min + pas;
    const ticks = [];
    for (let t = min; t <= max + pas / 1000; t += pas) ticks.push(Math.round(t * 1000) / 1000);
    return { min, max, ticks };
  }

  // Graphique en courbes. Un ou deux panneaux superposés partageant l'axe des années
  // (deux panneaux quand les unités diffèrent, par exemple % et note sur 20).
  // Chaque série a sa médiane en pointillés, de la même couleur.
  function graphique(g) {
    const W = 334, L = 40, R = 70, B = 26;
    const multi = g.panneaux.length > 1;
    const hPan = multi ? 120 : 176, titreH = multi ? 18 : 0, ecart = multi ? 30 : 0;
    const H = g.panneaux.length * (titreH + hPan) + (g.panneaux.length - 1) * ecart + 12 + B;
    const n = g.labels.length, pw = W - L - R;
    const x = (i) => (n > 1 ? L + (i * pw) / (n - 1) : L + pw / 2);
    let svg = `<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="${echapper(g.aria)}">`;
    g.panneaux.forEach((pan, k) => {
      const top = 12 + k * (titreH + hPan + ecart) + titreH;
      const tous = [].concat(...pan.series.map((s) => s.vals.concat(s.med || [])), pan.bande || []).filter(num);
      const e = echelle(tous, pan.echelle);
      const y = (v) => top + hPan * (1 - (v - e.min) / (e.max - e.min));
      const trace = (vals) => {
        let d = "", leve = true;
        vals.forEach((v, i) => { if (!num(v)) { leve = true; return; } d += (leve ? "M" : "L") + x(i).toFixed(1) + " " + y(v).toFixed(1) + " "; leve = false; });
        return d.trim();
      };
      if (multi) svg += `<text x="${L - 34}" y="${top - 8}" class="titre-panneau">${echapper(pan.titre)}</text>`;
      if (pan.bande) svg += `<rect x="${L}" y="${y(pan.bande[1]).toFixed(1)}" width="${pw}" height="${(y(pan.bande[0]) - y(pan.bande[1])).toFixed(1)}" fill="${BANDE}"/>`;
      e.ticks.forEach((t) => {
        svg += `<line x1="${L}" x2="${W - R}" y1="${y(t).toFixed(1)}" y2="${y(t).toFixed(1)}" stroke="${t === 0 && pan.zero ? C.encreDouce : C.grille}" stroke-width="1"/>`;
        svg += `<text x="${L - 6}" y="${(y(t) + 4).toFixed(1)}" text-anchor="end">${echapper(pan.tick(t))}</text>`;
      });
      pan.series.forEach((s) => {
        if (s.med && s.med.some(num)) svg += `<path d="${trace(s.med)}" fill="none" stroke="${s.couleur}" stroke-opacity="0.55" stroke-width="2" stroke-dasharray="4 3"/>`;
      });
      pan.series.slice().reverse().forEach((s) => {
        svg += `<path d="${trace(s.vals)}" fill="none" stroke="${s.couleur}" stroke-width="2.5" stroke-linejoin="round" stroke-linecap="round"/>`;
        s.vals.forEach((v, i) => { if (num(v)) svg += `<circle cx="${x(i).toFixed(1)}" cy="${y(v).toFixed(1)}" r="4" fill="${s.couleur}"/>`; });
      });
      // Noms des courbes au bout des lignes, écartés s'ils se chevauchent.
      const fins = [];
      pan.series.forEach((s) => { for (let i = s.vals.length - 1; i >= 0; i--) if (num(s.vals[i])) { fins.push({ txt: s.nom, y: y(s.vals[i]), couleur: s.texte || s.couleur }); break; } });
      fins.sort((a, b) => a.y - b.y);
      for (let i = 1; i < fins.length; i++) if (fins[i].y - fins[i - 1].y < 15) fins[i].y = fins[i - 1].y + 15;
      fins.forEach((f) => { svg += `<text x="${W - R + 8}" y="${(f.y + 4).toFixed(1)}" style="fill:${f.couleur};font-weight:700">${echapper(f.txt)}</text>`; });
    });
    // Au-delà de 6 années, une étiquette sur deux (la dernière toujours affichée).
    g.labels.forEach((l, i) => { if (n <= 6 || (n - 1 - i) % 2 === 0) svg += `<text x="${x(i).toFixed(1)}" y="${H - 8}" text-anchor="middle">${echapper(l)}</text>`; });
    return svg + "</svg>";
  }

  function tableau(colonnes, lignes) {
    if (!lignes || !lignes.length) return "";
    const th = colonnes.map((c) => `<th scope="col">${c.nom}</th>`).join("");
    const tr = lignes.map((l) => "<tr>" + colonnes.map((c, i) => {
      const v = l[c.cle];
      const txt = v === null || v === undefined ? "–" : (c.fmt ? c.fmt(v) : echapper(v));
      return i === 0 ? `<th scope="row">${txt}</th>` : `<td>${txt}</td>`;
    }).join("") + "</tr>").join("");
    return `<table class="historique"><thead><tr>${th}</tr></thead><tbody>${tr}</tbody></table>`;
  }

  // Contenu de chaque onglet, à partir de l'historique du collège et des médianes.
  function onglets(p, hist) {
    const medianes = medianesCollege(p);
    const pct = (v) => fr(v, 1) + " %";
    const signe1 = (v) => (v > 0 ? "+" : v < 0 ? "−" : "") + fr(Math.abs(v), 1);
    const tickSigne = (nd) => (t) => (t > 0 ? "+" : t < 0 ? "−" : "") + fr(Math.abs(t), nd);
    const br = hist.brevet || [], ip = hist.ips || [], ev = hist.eval6e || [];
    const medB = (cle) => br.map((r) => (medianes.brevet[r.session] || {})[cle]);
    const medE = (cle) => ev.map((r) => (medianes.eval6e[r.annee] || {})[cle]);
    const col = (lignes, cle) => lignes.map((r) => r[cle]);
    const decrire = (lignes, cleA, cle, fmt) => lignes.map((r) => `${r[cleA]} ${num(r[cle]) ? fmt(r[cle]) : "non publié"}`).join(", ");
    const res = [];

    if (br.some((r) => num(r.taux_reussite) || num(r.note_ecrit))) {
      const d = dernier(br, "taux_reussite") || dernier(br, "note_ecrit"), m = medianes.brevet[d.session] || {};
      const contexte = [];
      if (num(d.taux_mentions)) contexte.push(`Mentions : ${pct(d.taux_mentions)}.`);
      if (num(d.note_ecrit)) contexte.push(`Note aux écrits : ${fr(d.note_ecrit, 1)} / 20.`);
      const meds = [];
      if (num(m.taux_reussite)) meds.push(`réussite ${pct(m.taux_reussite)}`);
      if (num(m.taux_mentions)) meds.push(`mentions ${pct(m.taux_mentions)}`);
      if (num(m.note_ecrit)) meds.push(`écrits ${fr(m.note_ecrit, 1)}`);
      if (meds.length) contexte.push(`Médianes de l'académie : ${meds.join(", ")}.`);
      res.push({
        cle: "brevet", nom: "Brevet", titre: "Résultats au brevet",
        valeur: num(d.taux_reussite) ? pct(d.taux_reussite) : "–", unite: `réussite ${d.session}`, contexte: contexte.join(" "),
        graphe: { labels: br.map((r) => r.session),
          aria: `Réussite au brevet : ${decrire(br, "session", "taux_reussite", pct)}. Mentions : ${decrire(br, "session", "taux_mentions", pct)}. Note aux écrits : ${decrire(br, "session", "note_ecrit", (v) => fr(v, 1))}.`,
          panneaux: [
            { titre: "Réussite et mentions (%)", tick: (t) => fr(t, 0) + " %", echelle: { plancher: 0, plafond: 100, etendueMin: 20 }, series: [
              { vals: col(br, "taux_reussite"), med: medB("taux_reussite"), couleur: ENCRE, nom: "réussite" },
              { vals: col(br, "taux_mentions"), med: medB("taux_mentions"), couleur: MAGENTA, texte: MAGENTA_TEXTE, nom: "mentions" },
            ] },
            { titre: "Note aux écrits (sur 20)", tick: (t) => fr(t, 0), echelle: { plancher: 0, plafond: 20, etendueMin: 4 }, series: [
              { vals: col(br, "note_ecrit"), med: medB("note_ecrit"), couleur: ENCRE, nom: "écrits" },
            ] },
          ] },
        table: tableau([{ cle: "session", nom: "Session" }, { cle: "taux_reussite", nom: "Réussite", fmt: pct }, { cle: "taux_mentions", nom: "Mentions", fmt: pct },
          { cle: "note_ecrit", nom: "Écrits", fmt: (v) => fr(v, 1) }, { cle: "candidats", nom: "Candidats", fmt: (v) => fr(v, 0) }], br),
      });
    }

    if (ip.some((r) => num(r.ips))) {
      const d = dernier(ip, "ips"), m = medianes.ips[d.annee];
      const contexte = [];
      if (num(m)) contexte.push(`Médiane de l'académie : ${fr(m, 1)}.`);
      if (num(d.ecart_type)) contexte.push(`Écart-type : ${fr(d.ecart_type, 1)}.`);
      res.push({
        cle: "ips", nom: "IPS", titre: "Indice de position sociale",
        valeur: fr(d.ips, 1), unite: d.annee, contexte: contexte.join(" "),
        graphe: { labels: ip.map((r) => anneeCourte(r.annee)), aria: `IPS par année : ${decrire(ip, "annee", "ips", (v) => fr(v, 1))}.`,
          panneaux: [{ tick: (t) => fr(t, 0), echelle: { etendueMin: 20 }, series: [
            { vals: col(ip, "ips"), med: ip.map((r) => medianes.ips[r.annee]), couleur: ENCRE, nom: "IPS" },
          ] }] },
        table: tableau([{ cle: "annee", nom: "Année" }, { cle: "ips", nom: "IPS", fmt: (v) => fr(v, 1) }, { cle: "ecart_type", nom: "Écart-type", fmt: (v) => fr(v, 1) }], ip),
      });
    }

    if (br.some((r) => num(r.va_reussite) || num(r.va_note))) {
      const sR = seuilVA("va_reussite"), sN = seuilVA("va_note");
      const dR = dernier(br, "va_reussite"), dN = dernier(br, "va_note"), d = dR || dN;
      const contexte = [];
      if (dR) contexte.push(`Réussite : ${lectureVA("va_reussite", dR.va_reussite)}.`);
      if (dN) contexte.push(`Note aux écrits : ${signe1(dN.va_note)} point, ${lectureVA("va_note", dN.va_note)}.`);
      contexte.push(`Zones grisées : écart faible (${signe1(-sR)} à ${signe1(sR)} points pour la réussite, ${signe1(-sN)} à ${signe1(sN)} pour les écrits).`);
      res.push({
        cle: "va", nom: "Valeur ajoutée", titre: "Valeur ajoutée",
        valeur: dR ? signe(dR.va_reussite) : signe1(dN.va_note), unite: dR ? `points de réussite, ${d.session}` : `point aux écrits, ${d.session}`, contexte: contexte.join(" "),
        graphe: { labels: br.map((r) => r.session),
          aria: `Valeur ajoutée sur la réussite : ${decrire(br, "session", "va_reussite", signe)}. Sur la note aux écrits : ${decrire(br, "session", "va_note", signe1)}.`,
          panneaux: [
            { titre: "Sur la réussite (points de %)", tick: tickSigne(0), bande: [-sR, sR], zero: true, echelle: { sym: true, demiMin: Math.max(sR * 3, 4) }, series: [
              { vals: col(br, "va_reussite"), med: medB("va_reussite"), couleur: ENCRE, nom: "réussite" },
            ] },
            { titre: "Sur la note aux écrits (points sur 20)", tick: tickSigne(1), bande: [-sN, sN], zero: true, echelle: { sym: true, demiMin: Math.max(sN * 3, 0.5) }, series: [
              { vals: col(br, "va_note"), med: medB("va_note"), couleur: MAGENTA, texte: MAGENTA_TEXTE, nom: "écrits" },
            ] },
          ] },
        table: tableau([{ cle: "session", nom: "Session" }, { cle: "va_reussite", nom: "Réussite", fmt: signe }, { cle: "va_note", nom: "Écrits", fmt: signe1 }], br),
      });
    }

    if (ev.some((r) => num(r.fr) || num(r.ma))) {
      const d = dernier(ev, "fr") || dernier(ev, "ma"), m = medianes.eval6e[d.annee] || {};
      const contexte = [];
      if (num(d.ma)) contexte.push(`Mathématiques : ${fr(d.ma, 0)}.`);
      const meds = [];
      if (num(m.fr)) meds.push(`français ${fr(m.fr, 0)}`);
      if (num(m.ma)) meds.push(`maths ${fr(m.ma, 0)}`);
      if (meds.length) contexte.push(`Médianes de l'académie : ${meds.join(", ")}.`);
      res.push({
        cle: "eval", nom: "Évaluations 6e", titre: "Évaluations de 6e",
        valeur: num(d.fr) ? fr(d.fr, 0) : "–", unite: `français ${d.annee}`, contexte: contexte.join(" "),
        graphe: { labels: ev.map((r) => r.annee),
          aria: `Scores moyens à l'entrée en 6e. Français : ${decrire(ev, "annee", "fr", (v) => fr(v, 0))}. Mathématiques : ${decrire(ev, "annee", "ma", (v) => fr(v, 0))}.`,
          panneaux: [{ tick: (t) => fr(t, 0), echelle: { etendueMin: 40 }, series: [
            { vals: col(ev, "fr"), med: medE("fr"), couleur: ENCRE, nom: "français" },
            { vals: col(ev, "ma"), med: medE("ma"), couleur: MAGENTA, texte: MAGENTA_TEXTE, nom: "maths" },
          ] }] },
        table: tableau([{ cle: "annee", nom: "Année" }, { cle: "fr", nom: "Français", fmt: (v) => fr(v, 0) }, { cle: "ma", nom: "Maths", fmt: (v) => fr(v, 0) }], ev),
      });
    }

    if (br.some((r) => num(r.score))) {
      const d = dernier(br, "score"), m = (medianes.brevet[d.session] || {}).score;
      const contexte = [];
      if (num(d.rang)) contexte.push(`${eme(d.rang)} sur ${fr(d.nb, 0)} collèges de France métropolitaine en ${d.session}` +
        (num(d.rang_acad) ? `, ${eme(d.rang_acad)} sur ${fr(d.nb_acad, 0)} dans l'académie ${academieDe(p.academie)}.` : "."));
      if (num(m)) contexte.push(`Médiane de l'académie : ${fr(m, 1)}.`);
      contexte.push("Moyenne des taux de réussite, de mentions et de mentions très bien : à lire avec précaution.");
      res.push({
        cle: "score", nom: "Score", titre: "Score",
        valeur: fr(d.score, 1), unite: d.session, contexte: contexte.join(" "),
        graphe: { labels: br.map((r) => r.session), aria: `Score agrégé par session : ${decrire(br, "session", "score", (v) => fr(v, 1))}.`,
          panneaux: [{ tick: (t) => fr(t, 0), echelle: { plancher: 0, plafond: 100, etendueMin: 20 }, series: [
            { vals: col(br, "score"), med: medB("score"), couleur: ENCRE, nom: "score" },
          ] }] },
        table: tableau([{ cle: "session", nom: "Session" }, { cle: "score", nom: "Score", fmt: (v) => fr(v, 1) }, { cle: "rang", nom: "Rang national", fmt: (v) => fr(v, 0) }, { cle: "nb", nom: "Sur", fmt: (v) => fr(v, 0) },
          { cle: "rang_acad", nom: "Rang académie", fmt: (v) => fr(v, 0) }, { cle: "nb_acad", nom: "Sur", fmt: (v) => fr(v, 0) }], br),
      });
    }
    return res;
  }

  // Onglets de la fiche lycée. Voie générale et technologique en bleu foncé, voie pro en orange,
  // chaque courbe avec sa médiane (lycées des deux académies, même voie, même année).
  function tableauDetail(titre, colonnes, lignes) {
    if (!lignes || !lignes.length) return "";
    const th = colonnes.map((c) => `<th scope="col">${c.nom}</th>`).join("");
    const tr = lignes.map((l) => `<tr${l.sous ? ' class="sous"' : ""}>` + colonnes.map((c, i) => {
      const v = l[c.cle];
      const txt = v === null || v === undefined || v === "" ? "–" : (c.fmt ? c.fmt(v) : echapper(v));
      return i === 0 ? `<th scope="row">${txt}</th>` : `<td>${txt}</td>`;
    }).join("") + "</tr>").join("");
    return `<table class="historique detail"><caption>${titre}</caption><thead><tr>${th}</tr></thead><tbody>${tr}</tbody></table>`;
  }

  function ongletsLycee(p, hist) {
    const pct = (v) => fr(v, 0) + " %";
    const tickPct = (t) => fr(t, 0) + " %";
    const tickSigne = (t) => (t > 0 ? "+" : t < 0 ? "−" : "") + fr(Math.abs(t), 0);
    const M = Object.assign({ gt: {}, pro: {}, ips: {} }, medianesLyceesAcademies[p.academie] || medianesLycees);
    const gt = hist.gt || [], pro = hist.pro || [], ip = hist.ips || [], sc = hist.score || [];
    const decrire = (lignes, cleA, cle, fmt) => lignes.map((r) => `${r[cleA]} ${num(r[cle]) ? fmt(r[cle]) : "non publié"}`).join(", ");
    // Axe commun aux deux voies : toutes les sessions présentes dans l'une ou l'autre.
    const sessions = [...new Set(gt.concat(pro).map((r) => r.session))].sort();
    const parSession = (lignes) => new Map(lignes.map((r) => [r.session, r]));
    const gS = parSession(gt), pS = parSession(pro);
    const serie = (m, cle) => sessions.map((s) => (m.get(s) || {})[cle]);
    const med = (voie, cle, liste) => (liste || sessions).map((s) => ((M[voie] || {})[s] || {})[cle]);
    const res = [];
    const VOIES = [
      { cle: "gt", m: gS, lignes: gt, nom: "voie GT", couleur: ENCRE },
      { cle: "pro", m: pS, lignes: pro, nom: "voie pro", couleur: MAGENTA, texte: MAGENTA_TEXTE },
    ];

    // Bac général et technologique, puis bac pro : réussite et mentions.
    [
      { voie: VOIES[0], cle: "gt", nom: "Bac général", titre: "Bac général et technologique",
        detail: () => tableauDetail(`Par série, session ${gt[gt.length - 1].session}`,
          [{ cle: "nom", nom: "Série" }, { cle: "presents", nom: "Candidats", fmt: (v) => fr(v, 0) }, { cle: "reussite", nom: "Réussite", fmt: pct },
            { cle: "mentions", nom: "Mentions", fmt: pct }, { cle: "va", nom: "VA", fmt: signe0 }], hist.series_gt) },
      { voie: VOIES[1], cle: "pro", nom: "Bac pro", titre: "Bac professionnel",
        detail: () => tableauDetail(`Par domaine, session ${pro[pro.length - 1].session}`,
          [{ cle: "nom", nom: "Domaine" }, { cle: "presents", nom: "Candidats", fmt: (v) => fr(v, 0) }, { cle: "reussite", nom: "Réussite", fmt: pct }],
          (hist.domaines_pro || []).flatMap((d) => [d].concat((d.details || []).map((x) => Object.assign({ sous: true }, x))))) },
    ].forEach((o) => {
      const L = o.voie.lignes;
      if (!L.some((r) => num(r.reussite))) return;
      const d = dernier(L, "reussite"), m = (M[o.voie.cle] || {})[d.session] || {};
      const contexte = [];
      if (num(d.mentions)) contexte.push(`Mentions : ${pct(d.mentions)}.`);
      if (num(d.presents)) contexte.push(`${fr(d.presents, 0)} candidats.`);
      const meds = [];
      if (num(m.reussite)) meds.push(`réussite ${pct(m.reussite)}`);
      if (num(m.mentions)) meds.push(`mentions ${pct(m.mentions)}`);
      if (meds.length) contexte.push(`Médianes de l'académie : ${meds.join(", ")}.`);
      const lab = L.map((r) => r.session);
      res.push({
        cle: o.cle, nom: o.nom, titre: o.titre,
        valeur: pct(d.reussite), unite: `réussite ${d.session}`, contexte: contexte.join(" "),
        graphe: { labels: lab,
          aria: `${o.titre}. Réussite : ${decrire(L, "session", "reussite", pct)}. Mentions : ${decrire(L, "session", "mentions", pct)}.`,
          panneaux: [{ tick: tickPct, echelle: { plancher: 0, plafond: 100, etendueMin: 20 }, series: [
            { vals: L.map((r) => r.reussite), med: med(o.voie.cle, "reussite", lab), couleur: ENCRE, nom: "réussite" },
            { vals: L.map((r) => r.mentions), med: med(o.voie.cle, "mentions", lab), couleur: MAGENTA, texte: MAGENTA_TEXTE, nom: "mentions" },
          ] }] },
        detail: o.detail(),
        table: tableau([{ cle: "session", nom: "Session" }, { cle: "reussite", nom: "Réussite", fmt: pct }, { cle: "mentions", nom: "Mentions", fmt: pct },
          { cle: "presents", nom: "Candidats", fmt: (v) => fr(v, 0) }], L),
      });
    });

    // Accès de la seconde au bac, les deux voies sur le même graphique.
    const voiesAcces = VOIES.filter((v) => v.lignes.some((r) => num(r.acces)));
    if (voiesAcces.length) {
      const v0 = voiesAcces[0], d = dernier(v0.lignes, "acces");
      const contexte = ["Part des élèves de seconde qui obtiennent le bac en restant dans le lycée."];
      voiesAcces.slice(1).forEach((v) => { const x = dernier(v.lignes, "acces"); contexte.push(`Voie pro : ${pct(x.acces)} en ${x.session}.`); });
      res.push({
        cle: "acces", nom: "Accès au bac", titre: "Accès de la seconde au bac",
        valeur: pct(d.acces), unite: `${v0.nom}, ${d.session}`, contexte: contexte.join(" "),
        graphe: { labels: sessions,
          aria: "Taux d'accès de la seconde au bac. " + voiesAcces.map((v) => `${v.nom} : ${decrire(v.lignes, "session", "acces", pct)}.`).join(" "),
          panneaux: [{ tick: tickPct, echelle: { plancher: 0, plafond: 100, etendueMin: 20 }, series: voiesAcces.map((v) => (
            { vals: serie(v.m, "acces"), med: med(v.cle, "acces"), couleur: v.couleur, texte: v.texte, nom: v.nom })) }] },
        table: tableau([{ cle: "session", nom: "Session" }, { cle: "gt", nom: "Voie GT", fmt: pct }, { cle: "pro", nom: "Voie pro", fmt: pct }],
          sessions.map((s) => ({ session: s, gt: (gS.get(s) || {}).acces, pro: (pS.get(s) || {}).acces }))),
      });
    }

    // Valeur ajoutée : un panneau pour la réussite, un pour l'accès au bac.
    const aVA = (cle) => VOIES.filter((v) => v.lignes.some((r) => num(r[cle])));
    if (aVA("va_reussite").length || aVA("va_acces").length) {
      const s = Number(VA.seuils.gt_va_reussite ?? 2);
      const v0 = aVA("va_reussite")[0] || aVA("va_acces")[0];
      const cleV = aVA("va_reussite").length ? "va_reussite" : "va_acces";
      const d = dernier(v0.lignes, cleV);
      const contexte = [];
      VOIES.forEach((v) => {
        const x = dernier(v.lignes, "va_reussite");
        if (x) contexte.push(`Réussite ${v.nom} : ${signe0(x.va_reussite)}, ${lectureVA(v.cle + "_va_reussite", x.va_reussite)}.`);
      });
      contexte.push(`Zones grisées : écart faible (${tickSigne(-s)} à ${tickSigne(s)} points).`);
      const panneau = (cle, titre) => ({ titre, tick: tickSigne, bande: [-s, s], zero: true, echelle: { sym: true, demiMin: Math.max(s * 3, 6) },
        series: aVA(cle).map((v) => ({ vals: serie(v.m, cle), med: med(v.cle, cle), couleur: v.couleur, texte: v.texte, nom: v.nom })) });
      res.push({
        cle: "va", nom: "Valeur ajoutée", titre: "Valeur ajoutée",
        valeur: signe0(d[cleV]), unite: `${cleV === "va_reussite" ? "réussite" : "accès"} ${v0.nom}, ${d.session}`, contexte: contexte.join(" "),
        graphe: { labels: sessions,
          aria: "Valeur ajoutée. " + VOIES.map((v) => `Réussite ${v.nom} : ${decrire(v.lignes, "session", "va_reussite", signe0)}. Accès ${v.nom} : ${decrire(v.lignes, "session", "va_acces", signe0)}.`).join(" "),
          panneaux: [aVA("va_reussite").length && panneau("va_reussite", "Sur la réussite (points de %)"), aVA("va_acces").length && panneau("va_acces", "Sur l'accès au bac (points de %)")].filter(Boolean) },
        table: tableau([{ cle: "session", nom: "Session" }, { cle: "gr", nom: "Réussite GT", fmt: signe0 }, { cle: "ga", nom: "Accès GT", fmt: signe0 },
          { cle: "gm", nom: "Mentions GT", fmt: signe0 }, { cle: "pr", nom: "Réussite pro", fmt: signe0 }, { cle: "pa", nom: "Accès pro", fmt: signe0 }],
          sessions.map((x) => { const g = gS.get(x) || {}, q = pS.get(x) || {}; return { session: x, gr: g.va_reussite, ga: g.va_acces, gm: g.va_mentions, pr: q.va_reussite, pa: q.va_acces }; })),
      });
    }

    // IPS : voie GT et voie pro ; à défaut, IPS du lycée entier.
    if (ip.some((r) => num(r.etab) || num(r.gt) || num(r.pro))) {
      const ans = ip.map((r) => r.annee);
      const medI = (cle) => ans.map((a) => ((M.ips || {})[a] || {})[cle]);
      const series = [];
      if (ip.some((r) => num(r.gt))) series.push({ vals: ip.map((r) => r.gt), med: medI("gt"), couleur: ENCRE, nom: "voie GT" });
      if (ip.some((r) => num(r.pro))) series.push({ vals: ip.map((r) => r.pro), med: medI("pro"), couleur: MAGENTA, texte: MAGENTA_TEXTE, nom: "voie pro" });
      if (!series.length) series.push({ vals: ip.map((r) => r.etab), med: medI("etab"), couleur: ENCRE, nom: "lycée" });
      const d = ip[ip.length - 1], m = (M.ips || {})[d.annee] || {};
      const principal = num(d.gt) ? ["gt", "voie GT"] : num(d.pro) ? ["pro", "voie pro"] : ["etab", "lycée"];
      const contexte = [];
      if (num(d.gt) && num(d.pro)) contexte.push(`Voie pro : ${fr(d.pro, 1)}.`);
      if (num(d.etab)) contexte.push(`Lycée entier : ${fr(d.etab, 1)}${num(m.etab) ? ` (médiane de l'académie ${fr(m.etab, 1)})` : ""}.`);
      if (num(d.postbac)) contexte.push(`Post-bac : ${fr(d.postbac, 1)}.`);
      if (num(d.et_gt)) contexte.push(`Écart-type voie GT : ${fr(d.et_gt, 1)}.`);
      res.push({
        cle: "ips", nom: "IPS", titre: "Indice de position sociale",
        valeur: fr(d[principal[0]], 1), unite: `${principal[1]}, ${d.annee}`, contexte: contexte.join(" "),
        graphe: { labels: ans.map(anneeCourte),
          aria: `IPS par année. ${series.map((x) => `${x.nom} : ${x.vals.map((v, i) => `${ans[i]} ${num(v) ? fr(v, 1) : "non publié"}`).join(", ")}`).join(". ")}.`,
          panneaux: [{ tick: (t) => fr(t, 0), echelle: { etendueMin: 20 }, series }] },
        table: tableau([{ cle: "annee", nom: "Année" }, { cle: "gt", nom: "Voie GT", fmt: (v) => fr(v, 1) }, { cle: "pro", nom: "Voie pro", fmt: (v) => fr(v, 1) },
          { cle: "etab", nom: "Lycée", fmt: (v) => fr(v, 1) }, { cle: "postbac", nom: "Post-bac", fmt: (v) => fr(v, 1) }], ip),
      });
    }

    // Score de la voie générale.
    if (sc.some((r) => num(r.score))) {
      const d = dernier(sc, "score"), m = ((M.gt || {})[d.session] || {}).score;
      const contexte = [];
      if (num(d.rang)) contexte.push(`${eme(d.rang)} sur ${fr(d.nb, 0)} lycées de France métropolitaine en ${d.session}` +
        (num(d.rang_acad) ? `, ${eme(d.rang_acad)} sur ${fr(d.nb_acad, 0)} dans l'académie ${academieDe(p.academie)}.` : "."));
      if (num(m)) contexte.push(`Médiane de l'académie : ${fr(m, 1)}.`);
      contexte.push("Moyenne des taux de réussite, de mentions et de mentions très bien au bac général : à lire avec précaution.");
      const lab = sc.map((r) => r.session);
      res.push({
        cle: "score", nom: "Score", titre: "Score de la voie générale",
        valeur: fr(d.score, 1), unite: d.session, contexte: contexte.join(" "),
        graphe: { labels: lab, aria: `Score de la voie générale par session : ${decrire(sc, "session", "score", (v) => fr(v, 1))}.`,
          panneaux: [{ tick: (t) => fr(t, 0), echelle: { plancher: 0, plafond: 100, etendueMin: 20 }, series: [
            { vals: sc.map((r) => r.score), med: med("gt", "score", lab), couleur: ENCRE, nom: "score" },
          ] }] },
        table: tableau([{ cle: "session", nom: "Session" }, { cle: "score", nom: "Score", fmt: (v) => fr(v, 1) }, { cle: "tb", nom: "Mentions TB", fmt: (v) => fr(v, 1) + " %" },
          { cle: "rang", nom: "Rang national", fmt: (v) => fr(v, 0) }, { cle: "nb", nom: "Sur", fmt: (v) => fr(v, 0) },
          { cle: "rang_acad", nom: "Rang académie", fmt: (v) => fr(v, 0) }, { cle: "nb_acad", nom: "Sur", fmt: (v) => fr(v, 0) }], sc),
      });
    }
    return res;
  }

  function afficherOnglet() {
    const liste = ficheCourante.onglets;
    const o = liste.find((x) => x.cle === ongletsChoisis[ficheCourante.type]) || liste[0];
    document.querySelectorAll("#fiche .onglets button").forEach((b) => b.setAttribute("aria-pressed", String(b.dataset.onglet === o.cle)));
    const avecMediane = o.graphe && o.graphe.panneaux.some((pan) => pan.series.some((s) => s.med && s.med.some(num)));
    const ce = o.ce || { lycee: "ce lycée", ecole: "cette école" }[ficheCourante.type] || "ce collège";
    $("fiche-graphe").innerHTML = `
      <div class="graphe-tete">
        <h3>${o.titre}</h3>
        <p class="valeur">${echapper(o.valeur)} <small>${echapper(o.unite)}</small></p>
      </div>
      <p class="graphe-contexte">${echapper(o.contexte)}</p>
      ${o.graphe ? `<div class="graphe">${graphique(o.graphe)}</div>
      <div class="legende-graphe" aria-hidden="true">
        <span><svg width="22" height="8" viewBox="0 0 22 8"><path d="M1 4H21" stroke="${ENCRE}" stroke-width="2.5" stroke-linecap="round"/></svg>Trait plein : ${ce}</span>
        ${avecMediane ? `<span><svg width="22" height="8" viewBox="0 0 22 8"><path d="M1 4H21" stroke="${ENCRE}" stroke-opacity="0.55" stroke-width="2" stroke-dasharray="4 3"/></svg>Pointillés de même couleur : médiane de l'académie ${echapper(academieDe(ficheCourante.p.academie))}</span>` : ""}
      </div>` : ""}
      ${o.detail || ""}
      ${o.note ? `<p class="graphe-note">${echapper(o.note)}</p>` : ""}
      ${o.table ? `<details class="valeurs"><summary>${o.resumeTable || "Valeurs par année"}</summary>${o.table}</details>` : ""}`;
  }

  function surlignerSecteur(uai) {
    if (carte.getLayer("secteurs-surligne")) carte.setFilter("secteurs-surligne", ["==", ["get", "uai"], uai || ""]);
    surlignerSecteurEcole(null);
  }

  // Historiques des collèges et des lycées, un fichier par type et par département, chargé à la première fiche ouverte.
  const fichesDep = new Map();
  function chargerFiches(dep, type = "colleges") {
    const cle = `${type}-${dep}`;
    if (!fichesDep.has(cle)) {
      fichesDep.set(cle, fetch(`data/fiches/${cle}.json`.replace(/[^\w\-./]/g, encodeURIComponent))
        .then((r) => (r.ok ? r.json() : r.status === 404 ? {} : Promise.reject(r.status)))
        .catch((e) => { fichesDep.delete(cle); throw e; }));
    }
    return fichesDep.get(cle);
  }

  const secteurLibelle = (p) => p.secteur === "public" ? "public" : p.contrat === "hors" ? "privé hors contrat" : "privé sous contrat";

  // Mesure d'audience (GoatCounter, sans cookie) : nom de l'action et, pour les fiches, l'établissement ouvert.
  // Jamais le texte d'une adresse ni une position. Sans le script (bloqueur, test), rien ne se passe.
  function compter(chemin, titre) {
    try {
      if (window.goatcounter && typeof window.goatcounter.count === "function")
        window.goatcounter.count({ path: chemin, title: titre || chemin, event: true });
    } catch (e) { /* mesure facultative */ }
  }

  function ouvrirFiche(p) {
    compter(`fiche-college/${p.uai}`, `${p.nom} (${p.commune})`);
    surlignerSecteur(p.uai);
    const type = "Collège " + secteurLibelle(p);
    const tete = `
      <h2 id="fiche-nom">${echapper(p.nom)}</h2>
      <p class="lieu">${type}, ${echapper(p.commune)} (${echapper(p.departement)})</p>`;
    ficheCourante = { type: "college", p, onglets: [] };
    $("fiche-contenu").innerHTML = tete + `<p class="chargement">Chargement des indicateurs…</p>`;
    const fiche = $("fiche");
    fiche.hidden = false;
    document.body.classList.add("fiche-ouverte");
    fiche.scrollTop = 0;
    $("fermer").focus({ preventScroll: true });
    chargerFiches(p.dep).then((dep) => {
      if (!ficheCourante || ficheCourante.p.uai !== p.uai) return;  // une autre fiche a été ouverte entre-temps
      remplirFiche(p, tete, (dep[p.uai] || {}).hist || {});
    }).catch((e) => {
      console.warn("Fiches indisponibles", e);
      if (ficheCourante && ficheCourante.p.uai === p.uai)
        $("fiche-contenu").innerHTML = tete + `<p>Les indicateurs de ce collège n'ont pas pu être chargés. Vérifiez la connexion puis rouvrez la fiche.</p>`;
    });
  }

  // Pourquoi un collège n'a pas de résultats au brevet (pipeline/colleges.py, raison_sans_brevet).
  function raisonSansBrevet(p) {
    if (!p.sans_brevet) return "";
    const autres = [!num(p.ips) && "l'IPS", !num(p.eval_fr) && "les évaluations de 6e"].filter(Boolean);
    const textes = {
      hors_contrat: `Collège privé hors contrat : les données publiques ne donnent pas les résultats au brevet des établissements hors contrat${autres.length ? `, ni ${autres.join(" ni ")}` : ""}.`,
      recent: `Collège ouvert en ${p.ouverture} : aucune session du brevet n'est encore publiée pour lui.`,
      annexe: "Site rattaché à un autre collège : ses résultats au brevet sont en général publiés avec ceux du collège principal.",
      non_publie: "Résultats au brevet non publiés : les données publiques ne contiennent aucun collège de moins de 20 candidats, ce qui est sans doute le cas de celui-ci.",
    };
    return textes[p.sans_brevet] ? `<p class="sans-brevet">${textes[p.sans_brevet]}</p>` : "";
  }

  function remplirFiche(p, tete, hist) {
    const liste = onglets(p, hist);
    ficheCourante = { type: "college", p, onglets: liste };
    const raison = raisonSansBrevet(p);
    $("fiche-contenu").innerHTML = tete + raison + `
      ${liste.length ? `
        <div class="onglets" role="group" aria-label="Indicateur affiché">
          ${liste.map((o) => `<button type="button" data-onglet="${o.cle}" aria-pressed="false">${o.nom}</button>`).join("")}
        </div>
        <div id="fiche-graphe" aria-live="polite"></div>` :
        (raison ? "" : `<p>Aucun indicateur n'est publié pour ce collège. C'est souvent le cas des établissements récents ou à petit effectif.</p>`)}
      <p class="renvoi"><a href="documentation-colleges.html">Comprendre ces indicateurs</a>${BOUTON_SIGNALER}</p>`;
    if (liste.length) afficherOnglet();
  }

  $("fiche-contenu").addEventListener("click", (e) => {
    const b = e.target.closest("button[data-onglet]");
    if (!b || !ficheCourante) return;
    ongletsChoisis[ficheCourante.type] = b.dataset.onglet;  // gardé pour la fiche suivante
    afficherOnglet();
  });

  // Fiche lycée : effectifs, puis un graphique par indicateur, comme pour les collèges.
  function ouvrirFicheLycee(p) {
    compter(`fiche-lycee/${p.uai}`, `${p.nom} (${p.commune})`);
    surlignerSecteur(null);
    ficheCourante = { type: "lycee", p, onglets: [] };
    $("fiche-contenu").innerHTML = `<h2 id="fiche-nom">${echapper(p.nom)}</h2><p class="chargement">Chargement des indicateurs…</p>`;
    const fiche = $("fiche");
    fiche.hidden = false;
    document.body.classList.add("fiche-ouverte");
    fiche.scrollTop = 0;
    $("fermer").focus({ preventScroll: true });
    chargerFiches(p.dep, "lycees").then((dep) => {
      if (!ficheCourante || ficheCourante.p.uai !== p.uai) return;
      remplirFicheLycee(p, (dep[p.uai] || {}).hist || {});
    }).catch((e) => {
      console.warn("Fiches indisponibles", e);
      if (ficheCourante && ficheCourante.p.uai === p.uai)
        $("fiche-contenu").innerHTML = `<h2 id="fiche-nom">${echapper(p.nom)}</h2><p>Les indicateurs de ce lycée n'ont pas pu être chargés. Vérifiez la connexion puis rouvrez la fiche.</p>`;
    });
  }

  function remplirFicheLycee(p, hist) {
    const liste = ongletsLycee(p, hist);
    ficheCourante = { type: "lycee", p, onglets: liste };
    const secteur = secteurLibelle(p);
    const chiffres = [];
    if (num(p.eff_gt)) chiffres.push(["Voie générale et techno", fr(p.eff_gt, 0), "élèves"]);
    if (num(p.eff_pro)) chiffres.push(["Voie professionnelle", fr(p.eff_pro, 0), "élèves"]);
    if (num(p.score)) chiffres.push(["Score voie générale", fr(p.score, 1), num(p.rang) ? `${eme(p.rang)} sur ${fr(p.nb, 0)} en France` : p.session_score]);
    $("fiche-contenu").innerHTML = `
      <h2 id="fiche-nom">${echapper(p.nom)}</h2>
      <p class="lieu">${echapper(p.type || "Lycée")} ${secteur}, ${echapper(p.commune)} (${echapper(p.departement)})</p>
      ${chiffres.length ? `<dl class="cles">${chiffres.map(([t, v, d]) => `<div><dt>${t}</dt><dd>${v}</dd><dd class="detail">${echapper(d || "")}</dd></div>`).join("")}</dl>` : ""}
      ${liste.length ? `
        <div class="onglets" role="group" aria-label="Indicateur affiché">
          ${liste.map((o) => `<button type="button" data-onglet="${o.cle}" aria-pressed="false">${o.nom}</button>`).join("")}
        </div>
        <div id="fiche-graphe" aria-live="polite"></div>` :
        `<p>Aucun indicateur n'est publié pour ce lycée. C'est souvent le cas des établissements récents, à petit effectif, ou sans classe de terminale.</p>`}
      <p class="renvoi"><a href="documentation-lycees.html">Comprendre ces indicateurs</a>${BOUTON_SIGNALER}</p>`;
    if (liste.length) afficherOnglet();
  }

  // ---------------------------------------------------------------- fiche école
  // Aucun résultat d'évaluation n'est publié école par école : la fiche décrit l'école et ses élèves.
  // Onglets : IPS (courbe, médiane de l'académie, rangs comme le score des collèges et des lycées)
  // et taille des classes (comparée à la commune, la circonscription, l'académie et la France).
  const NIVEAUX = { maternelle: "École maternelle", elementaire: "École élémentaire", primaire: "École primaire" };
  let medianesEcoles = { ips: {} };
  let medianesEcolesAcademies = {};

  function barres(titre, valeurs, noms) {
    const max = 32;
    const lignes = valeurs.map((v, i) => (num(v) ? `<div class="barre-ligne${i === 0 ? " moi" : ""}"><span class="barre-nom">${echapper(noms[i])}</span>` +
      `<span class="barre-piste"><span style="width:${Math.min(100, (v / max) * 100).toFixed(1)}%"></span></span><span class="barre-val">${fr(v, 1)}</span></div>` : "")).join("");
    const aria = `${titre} : ${valeurs.map((v, i) => (num(v) ? `${noms[i]} ${fr(v, 1)}` : "")).filter(Boolean).join(", ")} élèves par classe.`;
    return `<div class="barres" role="img" aria-label="${echapper(aria)}"><p class="barres-titre" aria-hidden="true">${echapper(titre)}</p><div aria-hidden="true">${lignes}</div></div>`;
  }

  // Onglet « Entrée en 6e » : évaluations de 6e du collège de secteur, en repère du niveau des élèves en fin
  // d'école primaire dans le quartier (aucun résultat n'est publié école par école). Reprend l'onglet de la fiche collège.
  function ongletEntree6e(col, histCol) {
    const o = histCol && onglets(col.properties, histCol).find((x) => x.cle === "eval");
    if (!o) return null;
    return Object.assign({}, o, {
      cle: "entree6e", nom: "Entrée en 6e", titre: "Évaluations de 6e du collège de secteur",
      ce: col.properties.nom,
      contexte: `${col.properties.nom} : scores moyens de ses élèves à leur entrée en 6e. ${o.contexte}`,
      note: "Ce ne sont pas les résultats de cette école : le collège accueille les élèves de plusieurs écoles du secteur, et parfois d'ailleurs. Ces évaluations donnent un repère du niveau des élèves en fin d'école primaire dans le quartier.",
    });
  }

  function ongletsEcole(p, f) {
    const hist = f.hist || {}, res = [];
    const ip = hist.ips || [];
    if (ip.some((r) => num(r.ips))) {
      const M = (medianesEcolesAcademies[p.academie] || medianesEcoles).ips || {};
      const d = dernier(ip, "ips"), m = M[d.annee];
      const contexte = [];
      if (num(d.rang)) contexte.push(`${eme(d.rang)} sur ${fr(d.nb, 0)} écoles de France métropolitaine en ${d.annee}` +
        (num(d.rang_acad) ? `, ${eme(d.rang_acad)} sur ${fr(d.nb_acad, 0)} dans l'académie ${academieDe(p.academie)}.` : "."));
      if (num(m)) contexte.push(`Médiane de l'académie : ${fr(m, 1)}.`);
      res.push({
        cle: "ips", nom: "IPS", titre: "Indice de position sociale",
        valeur: fr(d.ips, 1), unite: d.annee, contexte: contexte.join(" "),
        graphe: { labels: ip.map((r) => anneeCourte(r.annee)),
          aria: `IPS par année : ${ip.map((r) => `${r.annee} ${num(r.ips) ? fr(r.ips, 1) : "non publié"}`).join(", ")}. Médiane de l'académie : ${ip.map((r) => (num(M[r.annee]) ? fr(M[r.annee], 1) : "non calculée")).join(", ")}.`,
          panneaux: [{ tick: (t) => fr(t, 0), echelle: { etendueMin: 20 }, series: [
            { vals: ip.map((r) => r.ips), med: ip.map((r) => M[r.annee]), couleur: ENCRE, nom: "IPS" }] }] },
        note: "Plus l'IPS est élevé, plus les familles sont favorisées (il est calculé à partir de la profession des parents). Il ne mesure pas le niveau des élèves. Rang 1 : IPS le plus élevé. Calcul revu en 2022 : les années précédentes ne sont pas comparables.",
        resumeTable: "Évolution du rang",
        table: tableau([{ cle: "annee", nom: "Année" }, { cle: "ips", nom: "IPS", fmt: (v) => fr(v, 1) },
          { cle: "rang", nom: "Rang national", fmt: (v) => fr(v, 0) }, { cle: "nb", nom: "Sur", fmt: (v) => fr(v, 0) },
          { cle: "rang_acad", nom: "Rang académie", fmt: (v) => fr(v, 0) }, { cle: "nb_acad", nom: "Sur", fmt: (v) => fr(v, 0) }], ip),
      });
    }
    const cl = hist.classes;
    if (cl && (cl.elem || cl.preel)) {
      const noms = ["Cette école", p.commune, f.circo || "Circonscription", "Académie " + academieDe(p.academie), "France"];
      const principal = cl.elem || cl.preel;
      res.push({
        cle: "classes", nom: "Taille des classes", titre: "Taille des classes",
        valeur: fr(principal[0], 1), unite: `élèves par classe, ${cl.annee}`,
        contexte: "Nombre moyen d'élèves par classe, comparé à la commune, à la circonscription, à l'académie et à la France.",
        detail: (cl.elem ? barres("Classes élémentaires", cl.elem, noms) : "") + (cl.preel ? barres("Classes de maternelle", cl.preel, noms) : ""),
        note: `Taille moyenne des classes dans le premier degré, rentrée ${cl.annee}.`,
      });
    }
    return res;
  }

  function ouvrirFicheEcole(p0, coord0) {
    surlignerSecteur(null);
    // Propriétés complètes et position exacte (celles renvoyées par la carte sont arrondies aux tuiles).
    const g = ecolesParUai.get(p0.uai);
    const p = g ? g.properties : p0, coord = g ? g.geometry.coordinates : coord0;
    compter(`fiche-ecole/${p.uai}`, `${p.nom} (${p.commune})`);
    ficheCourante = { type: "ecole", p, onglets: [] };
    $("fiche-contenu").innerHTML = `<h2 id="fiche-nom">${echapper(p.nom)}</h2><p class="chargement">Chargement de la fiche…</p>`;
    const fiche = $("fiche");
    fiche.hidden = false;
    document.body.classList.add("fiche-ouverte");
    fiche.scrollTop = 0;
    $("fermer").focus({ preventScroll: true });
    const secteursPrets = p.secteur === "public" && coord ? Promise.all(departementsAuPoint(coord).map(chargerSecteursDep)
      .concat(idsSecteursEcoles(p.dep).map(chargerSecteursEcoles), [chargerZonesCommunes(p.dep)])).catch(() => {}) : null;
    Promise.all([chargerFiches(p.dep, "ecoles"), secteursPrets]).then(([dep]) => {
      const col = collegeDeSecteur(p, coord);
      return (col ? chargerFiches(col.properties.dep, "colleges").catch(() => ({})) : Promise.resolve({})).then((fc) => {
        if (!ficheCourante || ficheCourante.p.uai !== p.uai) return;
        remplirFicheEcole(p, coord, dep[p.uai] || {}, col, col ? (fc[col.properties.uai] || {}).hist : null);
      });
    }).catch((e) => {
      console.warn("Fiches indisponibles", e);
      if (ficheCourante && ficheCourante.p.uai === p.uai)
        $("fiche-contenu").innerHTML = `<h2 id="fiche-nom">${echapper(p.nom)}</h2><p>Les informations de cette école n'ont pas pu être chargées. Vérifiez la connexion puis rouvrez la fiche.</p>`;
    });
  }

  // Collège de secteur d'une école publique : la zone de collège public où se trouve l'école.
  function collegeDeSecteur(p, coord) {
    if (p.secteur !== "public" || !coord) return null;
    const uai = secteurDe(coord);
    return (uai && donnees.features.find((x) => x.properties.uai === uai)) || null;
  }

  function remplirFicheEcole(p, coord, f, col, histCol) {
    const liste = p.contrat === "hors" ? [] : ongletsEcole(p, f);
    const entree = col ? ongletEntree6e(col, histCol) : null;
    if (entree) liste.push(entree);
    ficheCourante = { type: "ecole", p, coord, onglets: liste };
    const lieu = [`${NIVEAUX[p.niveau] || "École"} ${secteurLibelle(p).replace(/^public$/, "publique").replace("privé", "privée")}`, p.ep, `${p.commune} (${p.departement})`].filter(Boolean).join(", ");
    const chiffres = [];
    if (num(p.eleves)) chiffres.push(["Élèves", fr(p.eleves, 0), `rentrée ${p.rentree || metaEcoles.periodes.effectifs || ""}`]);
    if (num(p.ips)) chiffres.push(["IPS", fr(p.ips, 1), num(p.rang) ? `${eme(p.rang)} sur ${fr(p.nb, 0)} en France` : ""]);
    // Écoles à la même adresse (groupe scolaire maternelle + élémentaire).
    const memeAdresse = coord ? sources.ecoles.features.filter((x) => x.properties.uai !== p.uai &&
      Math.abs(x.geometry.coordinates[0] - coord[0]) < 1e-5 && Math.abs(x.geometry.coordinates[1] - coord[1]) < 1e-5) : [];
    let raison = "";
    if (p.contrat === "hors") raison = "École privée hors contrat : les données publiques ne donnent ni ses effectifs, ni son IPS, ni la taille de ses classes.";
    else if (!num(p.ips) && p.niveau === "maternelle") {
      const voisine = memeAdresse.find((x) => num(x.properties.ips));
      raison = "Pas d'IPS : il n'est calculé que pour les écoles qui ont des classes du CP au CM2." +
        (voisine ? ` Repère : ${voisine.properties.nom}, à la même adresse, a un IPS de ${fr(voisine.properties.ips, 1)}.` : "");
    } else if (!num(p.ips)) raison = "IPS non publié pour cette école.";
    // Collège de secteur : la zone de collège public où se trouve l'école (écoles publiques seulement).
    const liens = [];
    if (p.secteur === "public" && coord) {
      if (col) liens.push({ titre: "Collège de secteur", texte: col.properties.nom, detail: "d'après la position de l'école", college: col });
      else if (!indexSecteurs[normDep(p.dep)]) liens.push({ titre: "Collège de secteur", detail: "Non disponible : ce département ne figure pas dans le fichier national de carte scolaire." });
    }
    // Secteur de l'école (villes qui publient les secteurs de leurs écoles).
    const infoSect = infoSecteursEcole(p);
    if (p.secteur === "public" && infoSect) {
      const niveaux = niveauxSecteur(p).filter((n) => niveauxCouverts(infoSect).includes(n));
      // École primaire hors Paris : souvent seule la partie élémentaire a un secteur à son nom (une maternelle voisine
      // a le secteur maternelle) ; on ne signale alors pas l'absence de secteur maternelle.
      const trouves = niveaux.filter((niv) => zoneDeLEcole(p.uai, niv));
      const montres = infoSect.communes && trouves.length ? trouves : niveaux;
      montres.forEach((niv) => {
        const z = zoneDeLEcole(p.uai, niv);
        const titre = niveaux.length > 1 ? `Secteur ${NOMS_NIVEAU[niv]}` : "Secteur de l'école";
        if (!z) { liens.push({ titre, detail: `Pas de secteur trouvé pour cette école dans les données de ${infoSect.par || "la " + infoSect.source} (${periodeSecteurs(infoSect, niv)}).` }); return; }
        const autres = zoneUais(z).filter((u) => u !== p.uai).map((u) => (ecolesParUai.get(u) || { properties: { nom: u } }).properties.nom);
        liens.push({ titre, texte: "Voir le secteur sur la carte", zone: z, niveau: niv,
          detail: (autres.length ? `Secteur commun avec ${autres.join(", ")}. ` : "") + `${infoSect.source}, ${periodeSecteurs(infoSect, niv)}${mentionSecteurs(infoSect)}` });
      });
    }
    // Zone déduite de l'annuaire (seule école publique de la commune, regroupement pédagogique) : hors des villes
    // qui publient leurs secteurs. Une école primaire seule dans sa commune a la même zone pour les deux niveaux.
    if (p.secteur === "public" && !infoSect) {
      const zones = niveauxSecteur(p).map((niv) => ({ niv, z: zoneDeLEcole(p.uai, niv) })).filter((x) => x.z && x.z.properties.regle);
      const memeZone = zones.length === 2 && (zones[0].z === zones[1].z || (zones[0].z.properties.regle === "commune" && zones[1].z.properties.regle === "commune"));
      (memeZone ? [{ niv: null, z: (zones.find((x) => x.niv === niveauZones()) || zones[0]).z }] : zones).forEach(({ niv, z }) => {
        const titre = zones.length > 1 && !memeZone ? `Zone ${NOMS_NIVEAU[niv]}` : "Zone de l'école";
        const texte = z.properties.regle === "rpi" ? "Voir le regroupement sur la carte" : "Voir la commune sur la carte";
        liens.push({ titre, texte, zone: z, niveau: niv || (aNiveau(z, niveauZones()) ? niveauZones() : z.properties.niveau.split(" ")[0]), detail: texteZoneCommune(z, niv, p.uai) });
      });
    }
    memeAdresse.forEach((x) => liens.push({ titre: "Même adresse", texte: x.properties.nom, ecole: x }));
    if (p.secteur !== "public") liens.push({ titre: "Secteur", detail: "Pas de secteur : les écoles privées inscrivent les familles directement." });
    $("fiche-contenu").innerHTML = `
      <h2 id="fiche-nom">${echapper(p.nom)}</h2>
      <p class="lieu">${echapper(lieu)}${f.adresse ? `<br><small>${echapper(f.adresse)}</small>` : ""}</p>
      ${chiffres.length ? `<dl class="cles">${chiffres.map(([t, v, d]) => `<div><dt>${t}</dt><dd>${v}</dd><dd class="detail">${echapper(d || "")}</dd></div>`).join("")}</dl>` : ""}
      ${raison ? `<p class="sans-brevet">${echapper(raison)}</p>` : ""}
      ${p.contrat === "hors" ? "" : `<p class="note-ecole">Aucun résultat d'évaluation nationale (du CP au CM2) n'est publié école par école : cette fiche décrit l'école et ses élèves, pas leur niveau.${entree ? " En repère, l'onglet « Entrée en 6e » donne les résultats du collège de secteur à l'entrée en 6e." : ""}</p>`}
      ${liens.length ? `<ul class="liens-ecole">${liens.map((l, i) => `<li><span class="lien-titre">${l.titre}</span>${l.college || l.ecole || l.zone
        ? `<button type="button" data-lien="${i}"><span class="lien-nom">${echapper(l.texte)}</span>${l.detail ? `<small>${echapper(l.detail)}</small>` : ""}</button>`
        : `<span class="lien-texte">${echapper(l.detail || l.texte || "")}</span>`}</li>`).join("")}</ul>` : ""}
      ${liste.length ? `
        <div class="onglets" role="group" aria-label="Indicateur affiché">
          ${liste.map((o) => `<button type="button" data-onglet="${o.cle}" aria-pressed="false">${o.nom}</button>`).join("")}
        </div>
        <div id="fiche-graphe" aria-live="polite"></div>` : (raison || p.contrat === "hors" ? "" : "<p>Aucun indicateur n'est publié pour cette école.</p>")}
      <p class="renvoi"><a href="documentation-ecoles.html">Comprendre ces indicateurs</a>${BOUTON_SIGNALER}</p>`;
    $("fiche-contenu").querySelectorAll("[data-lien]").forEach((b) => b.addEventListener("click", () => {
      const l = liens[Number(b.dataset.lien)], x = l.college || l.ecole;
      if (l.zone) {
        if (l.niveau !== niveauZones() && reglages.ecoles.mat !== reglages.ecoles.elem) {
          // Le secteur demandé n'est pas celui affiché : les deux niveaux redeviennent visibles.
          reglages.ecoles.mat = reglages.ecoles.elem = true;
          sauverReglages(); majPanneau();
        }
        surlignerSecteurEcole(Object.assign({}, p, { niveau: l.niveau }));
        // Sur téléphone, la fiche couvre la carte : elle se replie (la zone reste surlignée ; toucher l'école la rouvre).
        if (window.innerWidth < 760) {
          $("fiche").hidden = true;
          document.body.classList.remove("fiche-ouverte");
          $("panneau").classList.add("replie");
          $("panneau-tete").setAttribute("aria-expanded", "false");
        }
        cadrerZone(l.zone);
        return;
      }
      centrer(x.geometry.coordinates, Math.max(carte.getZoom(), 14));
      if (l.college) ouvrirFiche(x.properties); else ouvrirFicheEcole(x.properties, x.geometry.coordinates);
    }));
    if (liste.length) afficherOnglet();
    surlignerSecteurEcole(p);
  }

  function fermerFiche() {
    surlignerSecteur(null);
    $("fiche").hidden = true;
    document.body.classList.remove("fiche-ouverte");
  }

  // ---------------------------------------------------------------- recherche
  // Un seul champ : collèges et communes cherchés dans les données chargées,
  // adresses via le service de géocodage de l'IGN (Géoplateforme).
  const GEOCODAGE_COMPLETION = "https://data.geopf.fr/geocodage/completion/";
  const GEOCODAGE_RECHERCHE = "https://data.geopf.fr/geocodage/search";
  // Adresses de France métropolitaine (l'outre-mer viendra plus tard).
  const enMetropole = (code) => /^(\d{2}|2[AB])/.test(code) && !/^9[78]/.test(code);
  const normaliser = (t) => String(t || "").normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
  let repereAdresse = null;

  // Centre la carte sur un point en laissant de la place à la fiche (en bas sur mobile, à droite sur ordinateur).
  function centrer(coord, zoom) {
    const mobile = window.innerWidth < 760;
    carte.flyTo({ center: coord, zoom, duration: 600,
      padding: mobile ? { top: 20, bottom: Math.round(window.innerHeight * 0.55), left: 0, right: 0 } : { top: 0, bottom: 0, left: 380, right: 420 } });
  }

  function distanceKm(a, b) {
    const R = 6371, rad = Math.PI / 180;
    const dLat = (b[1] - a[1]) * rad, dLon = (b[0] - a[0]) * rad;
    const h = Math.sin(dLat / 2) ** 2 + Math.cos(a[1] * rad) * Math.cos(b[1] * rad) * Math.sin(dLon / 2) ** 2;
    return 2 * R * Math.asin(Math.sqrt(h));
  }

  // Nom sans le type en tête (« Lycée polyvalent Louis Bascan » -> « louis bascan »), pour classer les résultats.
  const PREFIXE = /^(college|lycee)( (polyvalent|professionnel|general et technologique|general|technologique|des metiers|agricole|d enseignement general et technologique))? /;

  function chercherLocal(q) {
    const mots = normaliser(q).split(" ").filter(Boolean);
    const vide = { colleges: [], lycees: [], ecoles: [], communes: [] };
    if (!mots.length) return vide;
    const trouves = { colleges: [], lycees: [] }, communes = new Map();
    ["colleges", "lycees"].forEach((type) => {
      if (!sources[type]) return;
      sources[type].features.forEach((f) => {
        const p = f.properties;
        if (mots.every((m) => normaliser(p.nom + " " + p.commune).includes(m))) {
          trouves[type].push({ f, rang: normaliser(p.nom).replace(PREFIXE, "").startsWith(mots[0]) ? 0 : 1 });
        }
        const com = normaliser(p.commune);
        if (mots.every((m) => com.includes(m))) {
          const cle = p.commune + "|" + p.dep;
          if (!communes.has(cle)) communes.set(cle, { nom: p.commune, departement: p.departement, rang: com.startsWith(mots[0]) ? 0 : 1, features: [], colleges: 0, lycees: 0 });
          const c = communes.get(cle);
          c.features.push(f);
          c[type]++;
        }
      });
    });
    // Écoles : index chargé à la première recherche (voir chargerRechercheEcoles).
    const ecoles = [];
    (rechercheEcoles || []).forEach((e) => {
      if (mots.every((m) => e.texte.includes(m))) ecoles.push({ e, rang: e.court.startsWith(mots[0]) ? 0 : 1 });
      if (mots.every((m) => e.commune.n.includes(m))) {
        const cle = e.commune.nom + "|" + e.commune.dep;
        if (!communes.has(cle)) communes.set(cle, { nom: e.commune.nom, departement: (indexEcoles[e.commune.dep] || {}).departement || e.commune.dep,
          rang: e.commune.n.startsWith(mots[0]) ? 0 : 1, features: [], colleges: 0, lycees: 0, ecoles: 0 });
        const c = communes.get(cle);
        c.features.push({ geometry: { coordinates: e.coord } });
        c.ecoles = (c.ecoles || 0) + 1;
      }
    });
    const tri = (a, b) => a.rang - b.rang || a.f.properties.nom.localeCompare(b.f.properties.nom, "fr");
    const listeCom = [...communes.values()].sort((a, b) => a.rang - b.rang || a.nom.localeCompare(b.nom, "fr"));
    return {
      colleges: trouves.colleges.sort(tri).slice(0, 4).map((c) => c.f),
      lycees: trouves.lycees.sort(tri).slice(0, 4).map((c) => c.f),
      ecoles: ecoles.sort((a, b) => a.rang - b.rang || a.e.nom.localeCompare(b.e.nom, "fr")).slice(0, 4).map((x) => x.e),
      communes: listeCom.slice(0, 3),
    };
  }

  // Adresses : service d'autocomplétion, puis recherche classique en secours.
  async function chercherAdresses(q, signal) {
    try {
      const url = `${GEOCODAGE_COMPLETION}?text=${encodeURIComponent(q)}&type=StreetAddress&maximumResponses=5&terr=METROPOLE`;
      const r = await fetch(url, { signal });
      if (!r.ok) throw new Error(r.status);
      const j = await r.json();
      const res = (j.results || []).filter((a) => num(a.x) && num(a.y)).map((a) => ({
        libelle: a.fulltext, detail: a.zipcode && String(a.fulltext).includes(a.zipcode) ? "" : [a.zipcode, a.city].filter(Boolean).join(" "), coord: [a.x, a.y], ville: a.city || "",
      }));
      if (res.length) return res;
    } catch (e) { if (e.name === "AbortError") throw e; }
    const r = await fetch(`${GEOCODAGE_RECHERCHE}?q=${encodeURIComponent(q)}&limit=8&index=address`, { signal });
    if (!r.ok) throw new Error(r.status);
    const j = await r.json();
    return (j.features || [])
      .filter((f) => enMetropole(String(f.properties.postcode || f.properties.citycode || "")))
      .slice(0, 5)
      .map((f) => ({ libelle: f.properties.label, detail: f.properties.context || "", coord: f.geometry.coordinates, ville: f.properties.city || "" }));
  }

  function initRecherche() {
    const champ = $("recherche"), liste = $("suggestions"), effacer = $("effacer-recherche");
    let options = [], actif = -1, minuteur = null, controleur = null, local = { colleges: [], lycees: [], ecoles: [], communes: [] }, adresses = [], etatAdresses = "";

    function fermerListe() {
      liste.hidden = true; champ.setAttribute("aria-expanded", "false"); champ.removeAttribute("aria-activedescendant"); actif = -1;
    }
    function rendre() {
      options = [];
      let html = "";
      const groupe = (titre, items) => {
        if (!items.length) return;
        html += `<li class="groupe" role="presentation">${titre}</li>`;
        items.forEach((it) => {
          const i = options.length;
          options.push(it);
          html += `<li role="option" id="sugg-${i}" data-i="${i}" aria-selected="false">${echapper(it.libelle)}${it.detail ? `<small>${echapper(it.detail)}</small>` : ""}</li>`;
        });
      };
      groupe("Collèges", local.colleges.map((f) => ({ type: "college", f, libelle: f.properties.nom, detail: `${f.properties.commune} (${f.properties.departement})` })));
      groupe("Lycées", local.lycees.map((f) => ({ type: "lycee", f, libelle: f.properties.nom, detail: `${f.properties.commune} (${f.properties.departement})` })));
      groupe("Écoles", local.ecoles.map((e) => ({ type: "ecole", e, libelle: e.nom, detail: `${e.commune.nom} (${(indexEcoles[e.commune.dep] || {}).departement || e.commune.dep})` })));
      const nb = (n, mot) => (n ? `${n} ${mot}${n > 1 ? "s" : ""}` : "");
      groupe("Communes", local.communes.map((c) => ({ type: "commune", c, libelle: c.nom, detail: [c.departement, nb(c.ecoles, "école"), nb(c.colleges, "collège"), nb(c.lycees, "lycée")].filter(Boolean).join(", ") })));
      groupe("Adresses", adresses.map((a) => ({ type: "adresse", a, libelle: a.libelle, detail: a.detail })));
      if (etatAdresses) html += `<li class="info" role="presentation">${etatAdresses}</li>`;
      if (!html) html = `<li class="info" role="presentation">Aucun résultat. Essayez le nom d'une école, d'un collège ou d'un lycée, une commune ou une adresse avec son numéro.</li>`;
      liste.innerHTML = html;
      liste.hidden = false;
      champ.setAttribute("aria-expanded", "true");
      actif = -1;
    }
    function surligner(i) {
      liste.querySelectorAll('[role="option"]').forEach((el) => el.setAttribute("aria-selected", "false"));
      actif = i;
      if (i < 0) { champ.removeAttribute("aria-activedescendant"); return; }
      const el = $("sugg-" + i);
      el.setAttribute("aria-selected", "true");
      el.scrollIntoView({ block: "nearest" });
      champ.setAttribute("aria-activedescendant", el.id);
    }
    function choisir(it) {
      fermerListe();
      champ.value = it.libelle;
      majEffacer();
      champ.blur();
      compter(it.type === "commune" ? "recherche-commune" : it.type === "college" || it.type === "lycee" || it.type === "ecole" ? "recherche-etablissement" : "recherche-adresse");
      if (it.type === "college") {
        centrer(it.f.geometry.coordinates, Math.max(carte.getZoom(), 14));
        ouvrirFiche(it.f.properties);
      } else if (it.type === "lycee") {
        centrer(it.f.geometry.coordinates, Math.max(carte.getZoom(), 14));
        ouvrirFicheLycee(it.f.properties);
      } else if (it.type === "ecole") {
        ouvrirEcole(it.e);
      } else if (it.type === "commune") {
        const b = new maplibregl.LngLatBounds();
        it.c.features.forEach((f) => b.extend(f.geometry.coordinates));
        carte.fitBounds(b, { padding: 80, maxZoom: 15, duration: 600 });
        fermerFiche();
      } else {
        montrerAdresse(it.a);
      }
    }
    // Bouton « Effacer la recherche » : visible dès qu'il y a du texte ; vide le champ, ferme les suggestions et
    // remet le curseur dans le champ (la fiche ou l'adresse affichée restent ouvertes).
    const majEffacer = () => { if (effacer) effacer.hidden = !champ.value; };
    if (effacer) {
      effacer.addEventListener("mousedown", (e) => e.preventDefault());  // garde le focus dans le champ
      effacer.addEventListener("click", () => {
        clearTimeout(minuteur);
        if (controleur) controleur.abort();
        champ.value = "";
        options = []; adresses = []; etatAdresses = "";
        fermerListe();
        majEffacer();
        champ.focus();
      });
    }
    champ.addEventListener("input", () => {
      majEffacer();
      const q = champ.value.trim();
      clearTimeout(minuteur);
      if (controleur) controleur.abort();
      if (q.length < 2) { fermerListe(); return; }
      if (!rechercheEcoles) chargerRechercheEcoles().then(() => { if (rechercheEcoles && champ.value.trim() === q) { local = chercherLocal(q); rendre(); } });
      local = chercherLocal(q);
      adresses = [];
      etatAdresses = q.length >= 3 ? "Recherche des adresses…" : "";
      rendre();
      if (q.length < 3) return;
      minuteur = setTimeout(async () => {
        controleur = new AbortController();
        try {
          adresses = await chercherAdresses(q, controleur.signal);
          etatAdresses = "";
        } catch (e) {
          if (e.name === "AbortError") return;
          adresses = [];
          etatAdresses = "La recherche d'adresses ne répond pas pour le moment. Les établissements et les communes restent cherchables.";
        }
        if (champ.value.trim() === q) { local = chercherLocal(q); rendre(); }
      }, 300);
    });
    champ.addEventListener("keydown", (e) => {
      if (liste.hidden && e.key !== "Escape") return;
      if (e.key === "ArrowDown") { e.preventDefault(); if (options.length) surligner((actif + 1) % options.length); }
      else if (e.key === "ArrowUp") { e.preventDefault(); if (options.length) surligner(actif <= 0 ? options.length - 1 : actif - 1); }
      else if (e.key === "Enter") { e.preventDefault(); const it = options[actif >= 0 ? actif : 0]; if (it) choisir(it); }
      else if (e.key === "Escape") { e.stopPropagation(); fermerListe(); }
    });
    liste.addEventListener("mousedown", (e) => e.preventDefault());  // garde le focus dans le champ
    liste.addEventListener("click", (e) => {
      const el = e.target.closest('[role="option"]');
      if (el) choisir(options[Number(el.dataset.i)]);
    });
    champ.addEventListener("blur", () => setTimeout(fermerListe, 100));
    champ.addEventListener("focus", () => { if (champ.value.trim().length >= 2 && options.length) { liste.hidden = false; champ.setAttribute("aria-expanded", "true"); } });
  }

  // Adresse choisie : repère sur la carte et liste des collèges publics les plus proches.
  // Les secteurs des départements autour de l'adresse sont chargés avant de chercher son secteur.
  function montrerAdresse(a) {
    const ecolesAutour = sources.ecoles ? Object.keys(indexEcoles).filter((d) => dansBbox(indexEcoles[d].bbox, a.coord[0], a.coord[1], 0.02)) : [];
    Promise.all(departementsAuPoint(a.coord).map(chargerSecteursDep).concat(depsSecteursEcolesAuPoint(a.coord).map(chargerSecteursEcoles),
      depsZonesCommunesAuPoint(a.coord).map(chargerZonesCommunes), ecolesAutour.map(chargerEcolesDep)))
      .catch(() => {}).then(() => afficherAdresse(a));
  }

  // Adresse hors des villes qui publient leurs secteurs : zone de la règle de la commune (seule école publique,
  // regroupement pédagogique), sinon une phrase selon le nombre d'écoles publiques de la commune de l'adresse.
  function blocEcolesCommune(a, distance) {
    if (!sources.ecoles) return "";
    const zones = ["maternelle", "elementaire"].map((niv) => ({ niv, z: zoneEcoleAuPoint(a.coord, niv, true) })).filter((x) => x.z);
    if (zones.length) {
      // Une école par ligne ; une école primaire seule dans sa commune n'apparaît qu'une fois.
      const lignes = new Map();
      zones.forEach(({ niv, z }) => zoneUais(z).forEach((u) => {
        const e = ecolesParUai.get(u);
        if (!e) return;
        const l = lignes.get(u) || { e, niveaux: [], z };
        l.niveaux.push(niv);
        lignes.set(u, l);
      }));
      const rpi = zones.some(({ z }) => z.properties.regle === "rpi");
      const z0 = zones.find(({ niv }) => niv === niveauZones()) || zones[0];
      if (carte.getLayer("secteurs-ecoles-surligne"))
        carte.setFilter("secteurs-ecoles-surligne", ["all", ["in", z0.niv, ["get", "niveau"]], ["==", ["get", "uais"], z0.z.properties.uais]]);
      const etiquette = (l) => {
        if (l.z.properties.regle === "rpi") {
          const cl = classesZone(l.z)[l.e.properties.uai];
          return `Regroupement de communes${cl && cl.length ? ` : ${listeClasses(cl)}` : ""}`;
        }
        return l.niveaux.length > 1 ? "Seule école publique de la commune" : `Seule école ${NOMS_NIVEAU[l.niveaux[0]]} publique de la commune`;
      };
      const textes = [...new Set(zones.map(({ niv, z }) => texteZoneCommune(z, zones.length > 1 && z.properties.regle === "commune" ? null : niv)))];
      return `
      <h3>Écoles de la commune</h3>
      <ul class="proches">
        ${[...lignes.values()].map((l) => `<li class="secteur-adresse"><button type="button" data-ecole="${l.e.properties.uai}">
          <span><span class="etiquette">${echapper(etiquette(l))}</span><br>${echapper(l.e.properties.nom)}<small>${echapper(l.e.properties.commune)}</small></span>
          <span class="distance">${distance(distanceKm(a.coord, l.e.geometry.coordinates))}</span></button></li>`).join("")}
      </ul>
      <p class="avertissement">${echapper(rpi ? textes.find((t) => t.startsWith("Regroupement")) : textes[0])}</p>
      <h3>Collèges</h3>`;
    }
    // Pas de zone : la commune n'a aucune école publique, ou plusieurs sans secteurs publiés. Nom de la commune de
    // l'adresse comparé à celui des écoles (Lyon : « Lyon 3e Arrondissement ») ; « aucune école » seulement si aucune
    // école publique n'est à moins d'un kilomètre (un nom écrit autrement ne doit pas faire dire qu'il n'y en a pas).
    const ville = normaliser(a.ville);
    if (!ville) return "";
    const publiques = sources.ecoles.features.filter((f) => f.properties.secteur === "public");
    const ici = publiques.filter((f) => { const c = normaliser(f.properties.commune); return c === ville || c.startsWith(ville + " "); });
    const proche = publiques.some((f) => distanceKm(a.coord, f.geometry.coordinates) < 1);
    let phrase = "";
    if (!ici.length && !proche) phrase = `Aucune école publique à ${a.ville} d'après l'annuaire de l'Éducation nationale : les enfants vont à l'école d'une commune voisine ou d'un regroupement de communes. La mairie indique l'école de rattachement.`;
    else if (ici.length >= 2) phrase = `${a.ville} a plusieurs écoles publiques et ne publie pas ses secteurs en données ouvertes : la mairie indique l'école de secteur d'une adresse.`;
    return phrase ? `<h3>Écoles</h3><p class="avertissement">${echapper(phrase)}</p><h3>Collèges</h3>` : "";
  }

  function afficherAdresse(a) {
    if (!repereAdresse) {
      const el = document.createElement("div");
      el.className = "repere-adresse";
      el.setAttribute("aria-hidden", "true");
      repereAdresse = new maplibregl.Marker({ element: el });
    }
    repereAdresse.setLngLat(a.coord).addTo(carte);
    centrer(a.coord, 14);
    const uaiSecteur = secteurDe(a.coord);
    const tous = donnees.features
      .filter((f) => f.properties.secteur === "public")
      .map((f) => ({ f, d: distanceKm(a.coord, f.geometry.coordinates) }))
      .sort((x, y) => x.d - y.d);
    const deSecteur = tous.find((x) => x.f.properties.uai === uaiSecteur);
    compter(deSecteur ? "adresse-secteur-trouve" : "adresse-sans-secteur");
    const proches = (deSecteur ? [deSecteur] : []).concat(tous.filter((x) => x !== deSecteur).slice(0, deSecteur ? 4 : 5));
    surlignerSecteur(uaiSecteur);
    ficheCourante = null;
    adresseCourante = a.libelle;
    const distance = (d) => (d < 1 ? fr(d * 1000, 0).replace(/\s/g, " ") + " m" : fr(d, 1) + " km");
    const lycees = sources.lycees ? sources.lycees.features
      .filter((f) => f.properties.secteur === "public")
      .map((f) => ({ f, d: distanceKm(a.coord, f.geometry.coordinates) }))
      .sort((x, y) => x.d - y.d).slice(0, 3) : [];
    // Département de l'adresse : celui du collège public le plus proche.
    const depProche = tous.length ? normDep(tous[0].f.properties.dep) : null;
    const infoDep = depProche ? indexSecteurs[depProche] : null;
    const secteursIci = Boolean(infoDep);
    // Précision moindre quand les adresses viennent d'une source de secours (BANO) ou que peu d'adresses suivent une règle du fichier.
    const precision = infoDep && (/^BANO/.test(infoDep.source_adresses || "") || (infoDep.rattachees_par_regle || 1) < 0.8)
      ? " Dans ce département, les secteurs sont reconstitués à partir d'adresses moins complètes (OpenStreetMap, en attendant le retour de la Base Adresse Nationale) : ils sont moins précis."
      : "";
    // Écoles de secteur (villes qui publient les secteurs de leurs écoles).
    // Ville de l'adresse : celle dont une zone contient l'adresse, sinon la première dont l'emprise la contient.
    const idsIci = depsSecteursEcolesAuPoint(a.coord);
    const zoneIci = ["maternelle", "elementaire"].map((niv) => zoneEcoleAuPoint(a.coord, niv, false)).find((z) => z && idsIci.includes(z.properties.fichier));
    const depEcoles = zoneIci ? zoneIci.properties.fichier : idsIci[0];
    let infoEcoles = depEcoles ? indexSecteursEcoles[depEcoles] : null;
    const ecolesSecteur = [];
    if (infoEcoles) ["maternelle", "elementaire"].forEach((niv) => {
      // Niveau sans secteurs publiés dans cette ville : signalé, sans chercher de zone.
      if (!niveauxCouverts(infoEcoles).includes(niv)) { ecolesSecteur.push({ niv, nonCouvert: true, ecoles: [] }); return; }
      const z = zoneEcoleAuPoint(a.coord, niv, false);
      const uais = z && (!z.properties.fichier || z.properties.fichier === depEcoles) ? zoneUais(z) : [];
      ecolesSecteur.push({ niv, zone: uais.length > 0, commun: uais.length > 1, ecoles: uais.map((u) => ecolesParUai.get(u)).filter(Boolean) });
    });
    // Adresse dans l'emprise d'une ville mais hors de ses secteurs (commune voisine) : pas de bloc.
    if (infoEcoles && infoEcoles.communes && !ecolesSecteur.some((s) => s.zone)) infoEcoles = null;
    if (infoEcoles) {
      const z = zoneEcoleAuPoint(a.coord, niveauZones(), false);
      if (z && carte.getLayer("secteurs-ecoles-surligne"))
        carte.setFilter("secteurs-ecoles-surligne", ["all", ["in", niveauZones(), ["get", "niveau"]], ["==", ["get", "uais"], z.properties.uais]]);
    }
    const blocEcoles = infoEcoles ? `
      <h3>Écoles de secteur</h3>
      <ul class="proches">
        ${ecolesSecteur.map((s) => (s.ecoles.length ? s.ecoles.map((e) => `<li class="secteur-adresse"><button type="button" data-ecole="${e.properties.uai}">
          <span><span class="etiquette">${s.commun ? `Secteur ${NOMS_NIVEAU[s.niv]} commun` : `École ${NOMS_NIVEAU[s.niv]} de secteur`}</span><br>${echapper(e.properties.nom)}<small>${echapper(e.properties.commune)}</small></span>
          <span class="distance">${distance(distanceKm(a.coord, e.geometry.coordinates))}</span></button></li>`).join("")
          : s.nonCouvert ? `<li class="info-secteur">Secteurs ${NOMS_NIVEAU[s.niv]}s non disponibles pour cette ville : renseignez-vous auprès de la mairie.</li>`
          : `<li class="info-secteur">Aucun secteur ${NOMS_NIVEAU[s.niv]} trouvé pour cette adresse.</li>`)).join("")}
      </ul>
      <p class="avertissement">${ecolesSecteur.some((s) => s.commun) ? "Secteur commun : l'enfant est inscrit dans l'une de ces écoles. " : ""}${infoEcoles.methode === "plan"
        ? `${echapper(infoEcoles.source)}, ${echapper(periodeSecteurs(infoEcoles))} : ${echapper(infoEcoles.mention || "tracé d'après le plan de la Ville ; la mairie fait foi")}.`
        : `Secteurs publiés par ${echapper(infoEcoles.par || "la " + infoEcoles.source)} (${echapper(periodeSecteurs(infoEcoles))}). Pour l'inscription, la réponse qui fait foi est celle de la mairie.`}</p>
      <h3>Collèges</h3>` : blocEcolesCommune(a, distance);
    $("fiche-contenu").innerHTML = `
      <h2 id="fiche-nom">${echapper(a.libelle)}</h2>
      ${blocEcoles}
      <p class="lieu">${deSecteur ? "Collège de secteur et collèges publics les plus proches" : "Collèges publics les plus proches"}, distances à vol d'oiseau</p>
      <ul class="proches">
        ${proches.map((x, i) => `<li${x === deSecteur ? ' class="secteur-adresse"' : ""}><button type="button" data-proche="${i}">
          <span>${x === deSecteur ? '<span class="etiquette">Collège de secteur</span><br>' : ""}${echapper(x.f.properties.nom)}<small>${echapper(x.f.properties.commune)}</small></span>
          <span class="distance">${x.d < 1 ? fr(x.d * 1000, 0).replace(/\s/g, " ") + " m" : fr(x.d, 1) + " km"}</span>
        </button></li>`).join("")}
      </ul>
      <p class="avertissement">${deSecteur
        ? "Le secteur est reconstitué à partir de la carte scolaire officielle et peut différer à la marge, notamment en limite de secteur." + precision + " Pour une inscription, la réponse qui fait foi est celle de l'inspection académique."
        : secteursIci
          ? "Aucun secteur n'a été trouvé pour cette adresse. Le collège le plus proche n'est pas forcément le collège de secteur."
          : "Ce département ne figure pas dans le fichier national de carte scolaire : ses secteurs ne sont pas dessinés. Le collège le plus proche n'est pas forcément le collège de secteur : la mairie ou le conseil départemental indiquent le collège de rattachement."}</p>
      ${lycees.length ? `<h3>Lycées publics les plus proches</h3>
      <ul class="proches">
        ${lycees.map((x, i) => `<li><button type="button" data-lycee="${i}">
          <span>${echapper(x.f.properties.nom)}<small>${echapper(x.f.properties.commune)}</small></span>
          <span class="distance">${distance(x.d)}</span>
        </button></li>`).join("")}
      </ul>
      <p class="avertissement">L'affectation en lycée passe par Affelnet : le lycée le plus proche n'est pas forcément celui obtenu.</p>` : ""}
      <p class="renvoi"><button type="button" class="lien-signaler" data-signaler>Signaler une erreur</button></p>`;
    $("fiche-contenu").querySelectorAll("[data-ecole]").forEach((b) => b.addEventListener("click", () => {
      const f = ecolesParUai.get(b.dataset.ecole);
      if (!f) return;
      centrer(f.geometry.coordinates, Math.max(carte.getZoom(), 15));
      ouvrirFicheEcole(f.properties, f.geometry.coordinates);
    }));
    $("fiche-contenu").querySelectorAll("[data-lycee]").forEach((b) => b.addEventListener("click", () => {
      const f = lycees[Number(b.dataset.lycee)].f;
      centrer(f.geometry.coordinates, Math.max(carte.getZoom(), 14));
      ouvrirFicheLycee(f.properties);
    }));
    $("fiche-contenu").querySelectorAll("[data-proche]").forEach((b) => b.addEventListener("click", () => {
      const f = proches[Number(b.dataset.proche)].f;
      centrer(f.geometry.coordinates, Math.max(carte.getZoom(), 14));
      ouvrirFiche(f.properties);
    }));
    const fiche = $("fiche");
    fiche.hidden = false;
    document.body.classList.add("fiche-ouverte");
    fiche.scrollTop = 0;
  }

  // ---------------------------------------------------------------- secteurs
  // Zones calculées à partir de la carte scolaire officielle (voir pipeline/secteurs.py).
  // Un fichier par département (data/secteurs/<dep>.geojson), chargé quand le département est visible
  // à partir du zoom ZOOM_SECTEURS, ou quand une adresse y est cherchée. index.json donne l'emprise de chacun.
  // Zoom 7 : une région à l'écran. En dessous, aucun secteur n'est affiché et une indication invite à zoomer.
  const ZOOM_SECTEURS = 7;
  let secteurs = { type: "FeatureCollection", features: [] };
  let indexSecteurs = {};  // département normalisé ("3", "2A", "75") -> { fichier, bbox, source_adresses, ... }
  const secteursDep = new Map();
  // Les collèges ont "3" ; les fichiers de secteurs, "03".
  const normDep = (d) => (/^\d+$/.test(String(d)) ? String(Number(d)) : String(d || ""));

  function dansAnneau(pt, anneau) {
    let dedans = false;
    for (let i = 0, j = anneau.length - 1; i < anneau.length; j = i++) {
      const [xi, yi] = anneau[i], [xj, yj] = anneau[j];
      if ((yi > pt[1]) !== (yj > pt[1]) && pt[0] < ((xj - xi) * (pt[1] - yi)) / (yj - yi) + xi) dedans = !dedans;
    }
    return dedans;
  }
  function dansPolygone(pt, poly) { return dansAnneau(pt, poly[0]) && !poly.slice(1).some((trou) => dansAnneau(pt, trou)); }
  function secteurDe(pt) {
    for (const f of secteurs.features) {
      const g = f.geometry;
      const polys = g.type === "Polygon" ? [g.coordinates] : g.type === "MultiPolygon" ? g.coordinates : [];
      if (polys.some((poly) => dansPolygone(pt, poly))) return f.properties.uai;
    }
    return null;
  }

  // Chaque zone reçoit les indicateurs de son collège, pour être colorée comme lui.
  function enrichir(features) {
    const parUai = new Map(donnees.features.map((f) => [f.properties.uai, f.properties]));
    features.forEach((f) => {
      const p = parUai.get(f.properties.uai);
      if (p) INDICATEURS.forEach((i) => { if (typeof p[i.cle] === "number") f.properties[i.cle] = p[i.cle]; });
    });
    return features;
  }

  let majPrevue = false;
  function majSecteurs() {
    if (majPrevue) return;
    majPrevue = true;
    requestAnimationFrame(() => {
      majPrevue = false;
      const src = carte.getSource("secteurs");
      if (src) src.setData(secteurs);
      if (ficheCourante && ficheCourante.type === "college") surlignerSecteur(ficheCourante.p.uai);
    });
  }

  function chargerSecteursDep(dep) {
    const info = indexSecteurs[dep];
    if (!info) return Promise.resolve();
    if (!secteursDep.has(dep)) {
      secteursDep.set(dep, fetch(`data/secteurs/${encodeURIComponent(info.fichier)}.geojson?v=${info.date || ""}`)
        .then((r) => (r.ok ? r.json() : Promise.reject(r.status)))
        .then((geo) => { secteurs.features.push(...enrichir(geo.features)); majSecteurs(); })
        .catch((e) => { secteursDep.delete(dep); console.warn(`Secteurs du département ${dep} indisponibles`, e); }));
    }
    return secteursDep.get(dep);
  }

  const dansBbox = (b, lon, lat, marge = 0) => b && lon >= b[0] - marge && lon <= b[2] + marge && lat >= b[1] - marge && lat <= b[3] + marge;
  function departementsAuPoint(pt) {
    return Object.keys(indexSecteurs).filter((d) => dansBbox(indexSecteurs[d].bbox, pt[0], pt[1], 0.01));
  }
  function chargerSecteursVisibles() {
    const actifs = carte.getLayer("secteurs-fond") && carte.getLayoutProperty("secteurs-fond", "visibility") !== "none";
    majIndice();
    if (!actifs || carte.getZoom() < ZOOM_SECTEURS) return;
    const v = carte.getBounds();
    Object.keys(indexSecteurs).forEach((d) => {
      const b = indexSecteurs[d].bbox;
      if (b && b[0] <= v.getEast() && b[2] >= v.getWest() && b[1] <= v.getNorth() && b[3] >= v.getSouth()) chargerSecteursDep(d);
    });
  }

  function chargerSecteurs() {
    fetch("data/secteurs/index.json").then((r) => (r.ok ? r.json() : Promise.reject(r.status))).then((index) => {
      indexSecteurs = Object.fromEntries(Object.entries(index).map(([d, v]) => [normDep(d), Object.assign({ fichier: d }, v)]));
      carte.addSource("secteurs", { type: "geojson", data: secteurs });
      carte.addLayer({ id: "secteurs-fond", type: "fill", source: "secteurs", minzoom: ZOOM_SECTEURS, paint: { "fill-color": ABSENT, "fill-opacity": 0.35 } }, "colleges");
      carte.addLayer({ id: "secteurs-contour", type: "line", source: "secteurs", minzoom: ZOOM_SECTEURS, paint: { "line-color": C.encre, "line-width": ["interpolate", ["linear"], ["zoom"], 9, 0.3, 14, 1.2], "line-opacity": 0.55 } }, "colleges");
      carte.addLayer({ id: "secteurs-surligne", type: "line", source: "secteurs", minzoom: ZOOM_SECTEURS, filter: ["==", ["get", "uai"], ""], paint: { "line-color": C.encre, "line-width": 3 } }, "colleges");
      appliquerCalque(calque("colleges"));
      placerTransports();
      carte.on("moveend", chargerSecteursVisibles);
      chargerSecteursVisibles();
    }).catch((e) => console.warn("Secteurs indisponibles", e));
  }

  // ---------------------------------------------------------------- écoles
  // Environ 46 000 écoles : un fichier par département (data/ecoles/<dep>.geojson), chargé quand le
  // département est visible à partir du zoom ZOOM_ECOLES (une région à l'écran, comme les secteurs des collèges ;
  // choix de Bruno du 16/11/2026, auparavant zoom 12), ou quand une école est cherchée. index.json donne l'emprise
  // de chaque département. Les zones des écoles (secteurs des villes, communes), plus lourdes et illisibles à
  // l'échelle d'une région, viennent à partir de ZOOM_ZONES_ECOLES.
  const ZOOM_ECOLES = 7;
  const ZOOM_ECOLES_DESSUS = 10;
  const ZOOM_ZONES_ECOLES = 11;
  let indexEcoles = {};
  let metaEcoles = { total: 0, couleurs: {}, periodes: {} };
  const ecolesDep = new Map();
  const ecolesParUai = new Map();

  let majEcolesPrevue = false;
  function majEcoles() {
    if (majEcolesPrevue) return;
    majEcolesPrevue = true;
    requestAnimationFrame(() => {
      majEcolesPrevue = false;
      const src = carte.getSource("ecoles");
      if (src) src.setData(sources.ecoles);
    });
  }

  function chargerEcolesDep(dep) {
    if (!indexEcoles[dep]) return Promise.resolve();
    if (!ecolesDep.has(dep)) {
      ecolesDep.set(dep, fetch(`data/ecoles/${encodeURIComponent(dep)}.geojson`)
        .then((r) => (r.ok ? r.json() : Promise.reject(r.status)))
        .then((geo) => {
          geo.features.forEach((f) => {
            f.properties.departement = geo.departement;
            f.properties.academie = geo.academie;
            ecolesParUai.set(f.properties.uai, f);
          });
          sources.ecoles.features.push(...geo.features);
          majEcoles();
        })
        .catch((e) => { ecolesDep.delete(dep); console.warn(`Écoles du département ${dep} indisponibles`, e); }));
    }
    return ecolesDep.get(dep);
  }

  function chargerEcolesVisibles() {
    majIndice();
    if (!reglages.ecoles || !reglages.ecoles.actif || carte.getZoom() < ZOOM_ECOLES) return;
    const v = carte.getBounds();
    Object.keys(indexEcoles).forEach((d) => {
      const b = indexEcoles[d].bbox;
      if (b && b[0] <= v.getEast() && b[2] >= v.getWest() && b[1] <= v.getNorth() && b[3] >= v.getSouth()) chargerEcolesDep(d);
    });
    if (carte.getZoom() < ZOOM_ZONES_ECOLES) return;
    if (reglages.ecoles.zones) Object.keys(indexSecteursEcoles).forEach((d) => {
      const b = indexSecteursEcoles[d].bbox;
      if (b && b[0] <= v.getEast() && b[2] >= v.getWest() && b[1] <= v.getNorth() && b[3] >= v.getSouth()) chargerSecteursEcoles(d);
    });
    if (reglages.ecoles.zones) Object.keys(indexZonesCommunes).forEach((d) => {
      const b = indexZonesCommunes[d].bbox;
      if (b && b[0] <= v.getEast() && b[2] >= v.getWest() && b[1] <= v.getNorth() && b[3] >= v.getSouth()) chargerZonesCommunes(d);
    });
  }

  // Indication « Zoomez » : écoles (zoom ZOOM_ECOLES), secteurs des collèges (zoom ZOOM_SECTEURS) et, une fois les
  // écoles affichées, zones des écoles (zoom ZOOM_ZONES_ECOLES).
  function majIndice() {
    const z = carte.getZoom();
    const secteursActifs = carte.getLayer("secteurs-fond") && carte.getLayoutProperty("secteurs-fond", "visibility") !== "none";
    const ecolesActives = Boolean(sources.ecoles && reglages.ecoles && reglages.ecoles.actif);
    const zonesActives = ecolesActives && reglages.ecoles.zones && (reglages.ecoles.mat || reglages.ecoles.elem) && carte.getLayer("secteurs-ecoles-fond");
    const quoi = [ecolesActives && z < ZOOM_ECOLES && "les écoles", secteursActifs && z < ZOOM_SECTEURS && "les secteurs des collèges",
      zonesActives && z >= ZOOM_ECOLES && z < ZOOM_ZONES_ECOLES && "les secteurs des écoles"].filter(Boolean);
    $("indice-secteurs").hidden = !quoi.length;
    if (quoi.length) $("indice-secteurs").textContent = `Zoomez pour voir ${quoi.join(" et ")}`;
  }

  // Index de recherche des écoles (nom, commune, position), chargé à la première recherche.
  let rechercheEcoles = null, rechercheEcolesPromesse = null;
  function chargerRechercheEcoles() {
    if (!rechercheEcolesPromesse) {
      rechercheEcolesPromesse = fetch("data/ecoles/recherche.json").then((r) => (r.ok ? r.json() : Promise.reject(r.status)))
        .then((j) => {
          const communes = j.communes.map(([nom, dep]) => ({ nom, dep, n: normaliser(nom) }));
          const pref = j.prefixes || [];
          rechercheEcoles = j.ecoles.map(([uai, t, fin, ic, lon, lat]) => ({ uai, nom: (pref[t] || "") + fin, commune: communes[ic], coord: [lon, lat],
            texte: normaliser((pref[t] || "") + fin + " " + communes[ic].nom), court: normaliser(fin).replace(/^(publique|privee) /, "") }));
        })
        .catch((e) => { rechercheEcolesPromesse = null; console.warn("Recherche des écoles indisponible", e); });
    }
    return rechercheEcolesPromesse;
  }

  // Ouvre la fiche d'une école trouvée par la recherche : charge son département puis centre la carte.
  function ouvrirEcole(e) {
    chargerEcolesDep(e.commune.dep).then(() => {
      const f = ecolesParUai.get(e.uai);
      centrer(e.coord, Math.max(carte.getZoom(), 15));
      if (f) ouvrirFicheEcole(f.properties, f.geometry.coordinates);
    });
  }

  // ---------------------------------------------------------------- secteurs des écoles
  // Secteurs des écoles publiques publiés par les villes (Paris, Strasbourg, Nantes… : pipeline/secteurs_ecoles.py).
  // Un fichier par département (data/secteurs-ecoles/<dep>.geojson), chargé avec les écoles du département.
  // Maternelles et élémentaires ont chacune leurs secteurs, qui couvrent toute la ville : la carte n'en montre
  // qu'un jeu, selon le réglage Niveau du calque Écoles (élémentaires, ou maternelles si seules elles sont cochées).
  let indexSecteursEcoles = {};
  const secteursEcoles = { type: "FeatureCollection", features: [] };
  const secteursEcolesDep = new Map();
  const NOMS_NIVEAU = { maternelle: "maternelle", elementaire: "élémentaire" };

  function niveauZones() {
    const r = reglages.ecoles || {};
    return r.mat && !r.elem ? "maternelle" : "elementaire";
  }
  const zoneUais = (f) => (f.properties.uais || "").split(" ").filter(Boolean);
  // Niveau d'une zone : « elementaire », « maternelle », ou les deux pour une zone des communes (« elementaire maternelle »).
  const aNiveau = (f, niv) => String(f.properties.niveau || "").split(" ").includes(niv);

  // Chaque zone reçoit les indicateurs de sa première école, pour être colorée comme elle.
  function enrichirZonesEcoles(features) {
    features.forEach((f) => {
      const e = ecolesParUai.get(zoneUais(f)[0]);
      if (e) INDICATEURS_ECOLES.forEach((i) => { if (typeof e.properties[i.cle] === "number") f.properties[i.cle] = e.properties[i.cle]; });
    });
    return features;
  }

  // Un fichier par ville (identifiant « 75 », « 67-strasbourg »…), décrit dans index.json : département,
  // communes couvertes (toutes celles du département si absent), source, année scolaire ou date de mise à jour.
  function chargerSecteursEcoles(id) {
    const info = indexSecteursEcoles[id];
    if (!info) return Promise.resolve();
    if (!secteursEcolesDep.has(id)) {
      secteursEcolesDep.set(id, Promise.all([
        fetch(`data/secteurs-ecoles/${encodeURIComponent(id)}.geojson`).then((r) => (r.ok ? r.json() : Promise.reject(r.status))),
        chargerEcolesDep(info.dep || id),
      ]).then(([geo]) => {
        // Fichier d'origine de chaque zone : les emprises de deux villes voisines se recouvrent (Paris, Boulogne-Billancourt).
        geo.features.forEach((f) => { f.properties.fichier = id; });
        secteursEcoles.features.push(...enrichirZonesEcoles(geo.features));
        const src = carte.getSource("secteurs-ecoles");
        if (src) src.setData(secteursEcoles);
        if (ficheCourante && ficheCourante.type === "ecole") surlignerSecteurEcole(ficheCourante.p);
      }).catch((e) => { secteursEcolesDep.delete(id); console.warn(`Secteurs des écoles ${id} indisponibles`, e); }));
    }
    return secteursEcolesDep.get(id);
  }
  const idsSecteursEcoles = (dep) => Object.keys(indexSecteursEcoles).filter((id) => (indexSecteursEcoles[id].dep || id) === dep);

  // Zones déduites de l'annuaire (pipeline/zones_communes.py) : commune qui n'a qu'une école publique du niveau
  // (la zone est la commune) et regroupements pédagogiques intercommunaux dispersés (RPI : les communes du
  // regroupement partagent leurs écoles). Un fichier par département (data/zones-communes/<dep>.geojson), dans la même
  // couche que les secteurs publiés par les villes, avec un contour plein ; propriété « regle » : commune | rpi.
  let indexZonesCommunes = {};
  const zonesCommunesDep = new Map();
  function chargerZonesCommunes(dep) {
    if (!indexZonesCommunes[dep]) return Promise.resolve();
    if (!zonesCommunesDep.has(dep)) {
      zonesCommunesDep.set(dep, Promise.all([
        fetch(`data/zones-communes/${encodeURIComponent(dep)}.geojson`).then((r) => (r.ok ? r.json() : Promise.reject(r.status))),
        chargerEcolesDep(dep),
      ]).then(([geo]) => {
        secteursEcoles.features.push(...enrichirZonesEcoles(geo.features));
        const src = carte.getSource("secteurs-ecoles");
        if (src) src.setData(secteursEcoles);
        if (ficheCourante && ficheCourante.type === "ecole") surlignerSecteurEcole(ficheCourante.p);
      }).catch((e) => { zonesCommunesDep.delete(dep); console.warn(`Secteurs des écoles (communes) ${dep} indisponibles`, e); }));
    }
    return zonesCommunesDep.get(dep);
  }
  const depsZonesCommunesAuPoint = (pt) => Object.keys(indexZonesCommunes).filter((d) => dansBbox(indexZonesCommunes[d].bbox, pt[0], pt[1], 0.005));
  // Classes accueillies par chaque école d'un RPI (« UAI:CP,CE1;UAI:CE2,CM1,CM2 »), d'après les effectifs de la dernière rentrée.
  const classesZone = (z) => Object.fromEntries(String(z.properties.classes || "").split(";").filter(Boolean)
    .map((x) => x.split(":")).map(([u, c]) => [u, (c || "").split(",").filter(Boolean)]));
  const nomEcole = (u) => { const e = ecolesParUai.get(u); return e ? `${e.properties.nom} (${e.properties.commune})` : u; };
  const listeClasses = (c) => (c && c.length ? c.join(", ") : "classes non publiées");
  // Texte d'une zone de la règle de la commune, pour la fiche d'une école ou une adresse.
  function texteZoneCommune(z, niv, uai) {
    const pr = z.properties, rentree = (metaEcoles.zones_communes || {}).rentree_classes;
    if (pr.regle === "rpi") {
      const communes = String(pr.noms || "").split(" / ");
      const cl = classesZone(z);
      const repart = Object.keys(cl).length ? ` Rentrée ${rentree || "la plus récente"} : ` + Object.entries(cl)
        .map(([u, c]) => `${u === uai ? "ici" : nomEcole(u)}, ${listeClasses(c)}`).join(" ; ") + "." : "";
      return `Regroupement pédagogique intercommunal de ${communes.length > 1 ? communes.length + " communes (" + communes.join(", ") + ")" : communes[0]} : les classes sont réparties entre les écoles, l'école dépend de la classe de l'enfant.${repart} D'après l'annuaire de l'Éducation nationale ; la mairie fait foi.`;
    }
    return `Seule école publique ${niv ? NOMS_NIVEAU[niv] : ""} de ${pr.noms} : elle accueille en principe les enfants de toute la commune.`.replace("  ", " ")
      + (pr.concentre ? " Elle accueille aussi des enfants de communes voisines (regroupement d'écoles sur un seul site)." : "")
      + " D'après l'annuaire de l'Éducation nationale ; un hameau peut dépendre d'une autre école, la mairie fait foi.";
  }
  // Fichier de secteurs qui couvre une école (même département, et commune couverte).
  // Une ville peut ne couvrir qu'un niveau (index.json : niveaux ; Boulogne-Billancourt, maternelles seulement) : une
  // école dont aucun niveau n'est couvert est traitée comme dans une ville sans secteurs publiés.
  const niveauxCouverts = (info) => info.niveaux || ["maternelle", "elementaire"];
  function infoSecteursEcole(p) {
    const id = idsSecteursEcoles(p.dep).find((i) => (!indexSecteursEcoles[i].communes || indexSecteursEcoles[i].communes.includes(p.commune))
      && niveauxSecteur(p).some((n) => niveauxCouverts(indexSecteursEcoles[i]).includes(n)));
    return id ? indexSecteursEcoles[id] : null;
  }
  // Secteurs tracés d'après un plan publié en image (outils/plans/) : mention à montrer avec la source.
  const mentionSecteurs = (info) => (info.methode === "plan" ? ` : ${info.mention || "tracé d'après le plan de la Ville ; la mairie fait foi"}` : "");
  const MOIS = ["janvier", "février", "mars", "avril", "mai", "juin", "juillet", "août", "septembre", "octobre", "novembre", "décembre"];
  // Date par niveau quand elle diffère (Tours : élémentaires 2026, maternelles 2022-2023), sinon la plus récente.
  function periodeSecteurs(info, niv) {
    if (info.annee) return `année scolaire ${info.annee}`;
    const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(((niv && info.maj_niveaux) ? info.maj_niveaux[niv] : null) || info.maj || "");
    return m ? `données mises à jour le ${eme(Number(m[3])).replace(/e$/, "")} ${MOIS[Number(m[2]) - 1]} ${m[1]}` : "date de mise à jour inconnue";
  }

  const depsSecteursEcolesAuPoint = (pt) => Object.keys(indexSecteursEcoles).filter((d) => dansBbox(indexSecteursEcoles[d].bbox, pt[0], pt[1], 0.005));

  // Zone d'un niveau contenant un point, ou zone d'une école. Sur téléphone, cadrerZone suppose la fiche repliée.
  // regle : false = secteurs publiés par les villes seulement ; true = zones des communes seulement ; absent = toutes.
  function zoneEcoleAuPoint(pt, niveau, regle) {
    return secteursEcoles.features.find((f) => {
      if (!aNiveau(f, niveau)) return false;
      if (regle !== undefined && Boolean(f.properties.regle) !== regle) return false;
      const g = f.geometry, polys = g.type === "Polygon" ? [g.coordinates] : g.type === "MultiPolygon" ? g.coordinates : [];
      return polys.some((poly) => dansPolygone(pt, poly));
    });
  }
  const zoneDeLEcole = (uai, niveau) => secteursEcoles.features.find((f) => aNiveau(f, niveau) && zoneUais(f).includes(uai));
  // Niveaux de secteur d'une école : une école primaire a un secteur élémentaire et un secteur maternelle.
  const niveauxSecteur = (p) => (p.niveau === "primaire" ? ["elementaire", "maternelle"] : [p.niveau === "maternelle" ? "maternelle" : "elementaire"]);

  function surlignerSecteurEcole(p) {
    if (!carte.getLayer("secteurs-ecoles-surligne")) return;
    if (!p) { carte.setFilter("secteurs-ecoles-surligne", ["==", ["get", "uais"], "-"]); return; }
    const niv = niveauxSecteur(p).includes(niveauZones()) ? niveauZones() : niveauxSecteur(p)[0];
    carte.setFilter("secteurs-ecoles-surligne", ["all", ["in", niv, ["get", "niveau"]], ["in", p.uai, ["get", "uais"]]]);
  }

  function cadrerZone(f) {
    let b = null;
    const parcourir = (c) => { if (typeof c[0] === "number") b = b ? [Math.min(b[0], c[0]), Math.min(b[1], c[1]), Math.max(b[2], c[0]), Math.max(b[3], c[1])] : [c[0], c[1], c[0], c[1]]; else c.forEach(parcourir); };
    parcourir(f.geometry.coordinates);
    const mobile = window.innerWidth < 760;
    // centrer() laisse une marge persistante (padding de flyTo) que fitBounds ajouterait à la sienne.
    carte.setPadding({ top: 0, right: 0, bottom: 0, left: 0 });
    if (!b) return;
    const padding = mobile ? { top: 20, bottom: 90, left: 16, right: 16 } : { top: 40, bottom: 40, left: 380, right: 420 };
    const cam = carte.cameraForBounds([[b[0], b[1]], [b[2], b[3]]], { maxZoom: 16, padding });
    // Une zone d'école n'est dessinée qu'à partir de ZOOM_ZONES_ECOLES (un grand regroupement de communes peut
    // demander moins) : ne pas cadrer plus large.
    if (cam && f.properties.uais !== undefined && cam.zoom < ZOOM_ZONES_ECOLES) cam.zoom = ZOOM_ZONES_ECOLES;
    if (cam) carte.easeTo(Object.assign({ duration: 600 }, cam));
    else carte.fitBounds([[b[0], b[1]], [b[2], b[3]]], { maxZoom: 16, duration: 600, padding });
  }

  function ajouterSecteursEcoles(index) {
    indexSecteursEcoles = Object.fromEntries(Object.entries(index).map(([d, v]) => [String(d), v]));
    const villes = Object.values(indexSecteursEcoles).map((v) => (v.communes ? v.communes.join(", ") : v.source.replace(/^Ville d(e |')/, "")));
    const liste = villes.length > 1 ? `${villes.slice(0, -1).join(", ")} et ${villes[villes.length - 1]}` : villes.join("");
    const communes = Object.keys(indexZonesCommunes).length
      ? " Ailleurs, dans les communes qui n'ont qu'une école publique, ou qui ont regroupé leurs écoles avec d'autres communes, la zone est la commune ou le regroupement (contour plein) ; les communes à plusieurs écoles qui ne publient pas leurs secteurs n'en ont pas."
      : "";
    calque("ecoles").zones = { libelle: "Secteurs des écoles publiques",
      note: `${liste ? `À ${liste}, secteurs publiés par chaque ville (contour en pointillés).` : ""}${communes} Les zones suivent le réglage Niveau : celles des élémentaires, ou celles des maternelles quand seules les maternelles sont cochées. Elles apparaissent en zoomant sur une ville.`.trim() };
    carte.addSource("secteurs-ecoles", { type: "geojson", data: secteursEcoles });
    const avant = carte.getLayer("colleges") ? "colleges" : undefined;
    carte.addLayer({ id: "secteurs-ecoles-fond", type: "fill", source: "secteurs-ecoles", minzoom: ZOOM_ZONES_ECOLES,
      paint: { "fill-color": ABSENT, "fill-opacity": ["case", ["has", "regle"], 0.22, 0.3] } }, avant);
    carte.addLayer({ id: "secteurs-ecoles-contour", type: "line", source: "secteurs-ecoles", minzoom: ZOOM_ZONES_ECOLES, filter: ["!", ["has", "regle"]], paint: { "line-color": C.encre, "line-width": 1, "line-opacity": 0.6, "line-dasharray": [3, 2] } }, avant);
    // Zones des communes (une seule école, regroupement) : contour plein, plus discret que les secteurs publiés.
    carte.addLayer({ id: "secteurs-ecoles-commune", type: "line", source: "secteurs-ecoles", minzoom: ZOOM_ZONES_ECOLES, filter: ["has", "regle"], paint: { "line-color": C.zoneCommune, "line-width": 1.2, "line-opacity": 0.55 } }, avant);
    carte.addLayer({ id: "secteurs-ecoles-surligne", type: "line", source: "secteurs-ecoles", minzoom: ZOOM_ZONES_ECOLES, filter: ["==", ["get", "uais"], "-"], paint: { "line-color": C.encre, "line-width": 3 } }, avant);
  }

  // ---------------------------------------------------------------- transports (fond de carte)
  // Calque Transports (pipeline/transports.py, OpenStreetMap) : lignes de métro, tram, tram-train, RER, Transilien
  // et Léman Express à leurs couleurs, téléphériques urbains en tirets, réseau TER en gris, gares et stations ; au clic,
  // les lignes qui desservent la gare, TER compris (option A choisie par Bruno le 18/11/2026). Indépendant des calques
  // d'établissements. Masqué par défaut (choix de Bruno, 22/11/2026) : les fichiers ne sont chargés qu'à la première
  // activation, puis le choix est mémorisé dans le navigateur.
  const COUCHES_TRANSPORTS = ["transports-ter", "transports-lignes", "transports-telepheriques", "transports-gares",
    "transports-stations", "transports-noms-gares", "transports-noms-stations"];
  const TYPES_GARES = { gare: "Gare", halte: "Halte ferroviaire", metro: "Station de métro", tram: "Arrêt de tram",
    "tram-train": "Station de tram-train", funiculaire: "Station de funiculaire" };
  const ICONE_TRANSPORTS = '<svg class="forme" width="22" height="22" viewBox="0 0 24 24" aria-hidden="true"><rect x="5" y="3" width="14" height="15" rx="3" fill="var(--encre)"/><rect x="7.5" y="6" width="9" height="5" rx="1" fill="var(--sur-encre)"/><circle cx="9" cy="14.5" r="1.3" fill="var(--sur-encre)"/><circle cx="15" cy="14.5" r="1.3" fill="var(--sur-encre)"/><path d="M8 18l-2 3M16 18l2 3" stroke="var(--encre)" stroke-width="1.8" stroke-linecap="round"/></svg>';
  let metaTransports = null, popupGare = null, etatTransports = "absent"; // absent | chargement | charge | erreur

  // Les lignes passent au-dessus des zones (secteurs) et sous les établissements.
  function placerTransports() {
    if (!carte.getLayer("colleges")) return;
    COUCHES_TRANSPORTS.forEach((id) => { if (carte.getLayer(id)) carte.moveLayer(id, "colleges"); });
  }
  const transportsVisibles = () => reglages.transports.actif && !!carte.getLayer("transports-gares");

  function majTransports() {
    const actif = reglages.transports.actif;
    if (actif && etatTransports === "absent") chargerDonneesTransports();
    const vis = actif ? "visible" : "none";
    COUCHES_TRANSPORTS.forEach((id) => { if (carte.getLayer(id)) carte.setLayoutProperty(id, "visibility", vis); });
    const el = document.querySelector("[data-transports]");
    if (el) {
      el.querySelector("[data-transports-actif]").setAttribute("aria-checked", String(actif));
      el.classList.toggle("masque", !actif);
    }
    if (!actif && popupGare) popupGare.remove();
  }

  function ajouterTransports(lignes, gares, ter) {
    const attribution = "Transports : © contributeurs OpenStreetMap";
    carte.addSource("transports-lignes", { type: "geojson", data: lignes, attribution });
    carte.addSource("transports-gares", { type: "geojson", data: gares });
    const avant = carte.getLayer("colleges") ? "colleges" : undefined;
    // Réseau TER en gris fin, sous les lignes urbaines (les lignes de chaque gare sont dans sa fenêtre).
    if (ter) {
      carte.addSource("transports-ter", { type: "geojson", data: ter });
      carte.addLayer({ id: "transports-ter", type: "line", source: "transports-ter", minzoom: 7,
        layout: { "line-cap": "round", "line-join": "round" },
        paint: { "line-color": C.ter, "line-opacity": 0.8,
          "line-width": ["interpolate", ["linear"], ["zoom"], 7, 0.5, 10, 0.9, 13, 1.6, 16, 2.4] } }, avant);
    }
    const cat = ["get", "cat"];
    const poids = ["match", cat, ["rer", "transilien", "banlieue"], 1.3, "metro", 1.1, 0.85];
    const largeur = ["interpolate", ["linear"], ["zoom"], 8, ["*", poids, 0.8], 11, ["*", poids, 1.8], 14, ["*", poids, 3.2], 17, ["*", poids, 5]];
    carte.addLayer({ id: "transports-lignes", type: "line", source: "transports-lignes", minzoom: 8,
      filter: ["!=", cat, "telepherique"],
      layout: { "line-cap": "round", "line-join": "round", "line-sort-key": ["match", cat, "metro", 3, ["rer", "transilien", "banlieue"], 2, 1] },
      paint: { "line-color": ["coalesce", ["get", "couleur"], C.ligneDefaut], "line-width": largeur,
        "line-opacity": ["interpolate", ["linear"], ["zoom"], 8, 0.55, 12, 0.85] } }, avant);
    // Téléphériques urbains (Brest, Toulouse…) en tirets.
    carte.addLayer({ id: "transports-telepheriques", type: "line", source: "transports-lignes", minzoom: 10,
      filter: ["==", cat, "telepherique"],
      paint: { "line-color": ["coalesce", ["get", "couleur"], C.zoneCommune], "line-width": largeur, "line-dasharray": [2, 1.2] } }, avant);
    const type = ["get", "type"], halte = ["==", type, "halte"];
    // Gares dès le zoom 9 (les haltes à partir de 11) ; stations de métro et arrêts de tram à partir de 12.
    const visible = ["step", ["zoom"], ["case", halte, 0, 1], 11, 1];
    carte.addLayer({ id: "transports-gares", type: "circle", source: "transports-gares", minzoom: 9,
      filter: ["in", type, ["literal", ["gare", "halte"]]],
      paint: { "circle-radius": ["interpolate", ["linear"], ["zoom"], 9, ["case", halte, 1.4, 2.4], 13, ["case", halte, 3, 4.5], 16, ["case", halte, 4.5, 6.5]],
        "circle-color": C.contourPublic, "circle-stroke-color": C.encre, "circle-opacity": visible, "circle-stroke-opacity": visible,
        "circle-stroke-width": ["interpolate", ["linear"], ["zoom"], 9, 0.8, 13, 1.6] } }, avant);
    carte.addLayer({ id: "transports-stations", type: "circle", source: "transports-gares", minzoom: 12,
      filter: ["in", type, ["literal", ["metro", "tram", "tram-train", "funiculaire"]]],
      paint: { "circle-radius": ["interpolate", ["linear"], ["zoom"], 12, 1.8, 15, 4, 17, 5.5], "circle-color": C.contourPublic,
        "circle-stroke-color": C.zoneCommune, "circle-stroke-width": ["interpolate", ["linear"], ["zoom"], 12, 0.7, 15, 1.3] } }, avant);
    // Noms : gares à partir du zoom 11, stations à partir de 14 (fond de carte en ligne seulement : polices).
    if (!secours) {
      const texte = (id, minzoom, types) => carte.addLayer({ id, type: "symbol", source: "transports-gares", minzoom,
        filter: ["in", type, ["literal", types]],
        layout: { "text-field": ["get", "nom"], "text-font": ["Noto Sans Regular"], "text-size": ["interpolate", ["linear"], ["zoom"], 11, 10, 16, 12.5],
          "text-anchor": "top", "text-offset": [0, 0.7], "text-optional": true, "text-max-width": 8 },
        paint: { "text-color": C.encre, "text-halo-color": "rgba(255,255,255,0.9)", "text-halo-width": 1.4 } }, avant);
      texte("transports-noms-gares", 11, ["gare"]);
      texte("transports-noms-stations", 14, ["halte", "metro", "tram", "tram-train", "funiculaire"]);
    }
    ["transports-gares", "transports-stations"].forEach((id) => {
      carte.on("mouseenter", id, () => (carte.getCanvas().style.cursor = "pointer"));
      carte.on("mouseleave", id, () => (carte.getCanvas().style.cursor = ""));
    });
  }

  function chargerDonneesTransports() {
    etatTransports = "chargement";
    const ter = metaTransports && metaTransports.ter ? charger("data/transports/ter.geojson").catch(() => null) : Promise.resolve(null);
    Promise.all([charger("data/transports/lignes.geojson"), charger("data/transports/gares.geojson"), ter])
      .then(([l, g, t]) => { ajouterTransports(l, g, t); etatTransports = "charge"; majTransports(); })
      .catch((e) => { etatTransports = "erreur"; console.info("Calque Transports non chargé", e); });
  }

  // Interrupteur dans le panneau des calques (si le build a produit le calque) ; données chargées à l'activation.
  function chargerTransports() {
    if (!metaTransports) return;
    const date = metaTransports.donnees_osm ? new Date(metaTransports.donnees_osm).toLocaleDateString("fr-FR") : null;
    const html = `<section class="calque calque-transports" data-transports>
        <div class="calque-tete">
          <div class="calque-ouvrir">${ICONE_TRANSPORTS}<span class="calque-titres"><span class="calque-nom">Transports</span><span class="calque-resume">Métro, tram, RER, TER et gares</span></span></div>
          <button type="button" class="interrupteur" role="switch" data-transports-actif aria-checked="${reglages.transports.actif}" aria-label="Afficher les transports"></button>
        </div>
        <p class="note">Lignes urbaines à leurs couleurs, téléphériques en tirets, TER en gris ; gares et stations en zoomant.
          Touchez une gare pour voir ses lignes. Source : OpenStreetMap${date ? `, données du ${date}` : ""} (<a href="documentation-carte.html#transports">en savoir plus</a>).</p>
      </section>`;
    $("calques").insertAdjacentHTML("beforeend", html);
    majTransports();
  }

  // Texte lisible sur la couleur d'une ligne (blanc ou encre selon la luminosité).
  function texteSur(c) {
    const n = parseInt(c.slice(1), 16), r = n >> 16, g = (n >> 8) & 255, b = n & 255;
    return 0.299 * r + 0.587 * g + 0.114 * b > 160 ? C.encre : C.surEncre;
  }

  function ouvrirGare(f) {
    const p = f.properties;
    const lignes = (p.lignes || "").split(";").filter(Boolean).map((s) => {
      const [ref, c, titre] = s.split("~");
      return { ref, c: /^#[0-9a-f]{6}$/i.test(c || "") ? c : null, titre: titre || ref };
    });
    const badges = lignes.map((l) => `<span class="ligne-badge"${l.c ? ` style="background:${l.c};color:${texteSur(l.c)}"` : ""} title="${echapper(l.titre)}">${echapper(l.ref)}</span>`).join("");
    // Trajets (TER surtout) : le nom complet aide à comprendre un numéro comme « K12 ».
    const trajets = lignes.filter((l) => l.titre !== l.ref && /[-–↔→:]/.test(l.titre)).slice(0, 6)
      .map((l) => `<li><span class="ligne-badge petit"${l.c ? ` style="background:${l.c};color:${texteSur(l.c)}"` : ""}>${echapper(l.ref)}</span> ${echapper(l.titre.replace(/^[^:]*:\s*/, ""))}</li>`).join("");
    const html = `<div class="popup-gare"><strong>${echapper(p.nom)}</strong><span class="popup-type">${TYPES_GARES[p.type] || ""}</span>
      ${badges ? `<div class="badges">${badges}</div>` : `<p>Lignes non renseignées dans OpenStreetMap.</p>`}
      ${trajets ? `<ul class="trajets">${trajets}</ul>` : ""}</div>`;
    if (popupGare) popupGare.remove();
    popupGare = new maplibregl.Popup({ maxWidth: "290px", offset: 8 }).setLngLat(f.geometry.coordinates).setHTML(html).addTo(carte);
  }

  // ---------------------------------------------------------------- démarrage
  function cadrer() {
    const b = new maplibregl.LngLatBounds();
    donnees.features.forEach((f) => b.extend(f.geometry.coordinates));
    if (!b.isEmpty()) carte.fitBounds(b, { padding: { top: 40, bottom: estMobile() ? 260 : 40, left: estMobile() ? 20 : 400, right: 40 }, duration: 0 });
  }

  const charger = (url) => fetch(url).then((r) => { if (!r.ok) throw new Error(r.status); return r.json(); });
  initPanneau();
  Promise.all([
    charger("data/colleges.geojson"),
    charger("data/lycees.geojson").catch((e) => { console.warn("Lycées indisponibles", e); return null; }),
    new Promise((res) => carte.on("load", res)),
    fetch("data/meta.json").then((r) => (r.ok ? r.json() : {})).catch(() => ({})),
    charger("data/ecoles/index.json").catch((e) => { console.warn("Écoles indisponibles", e); return null; }),
    charger("data/secteurs-ecoles/index.json").catch(() => null),
    charger("data/zones-communes/index.json").catch(() => null),
  ]).then(([geo, lyc, , meta, idxEcoles, idxSectEcoles, idxZonesCommunes]) => {
    donnees = geo;
    sources.colleges = geo;
    if (lyc) sources.lycees = lyc;
    if (meta && meta.transports) metaTransports = meta.transports;
    if (meta && meta.medianes) medianes = Object.assign(medianes, meta.medianes);
    if (meta && meta.medianes_academies) medianesAcademies = meta.medianes_academies;
    if (meta && meta.lycees && meta.lycees.medianes) medianesLycees = Object.assign(medianesLycees, meta.lycees.medianes);
    if (meta && meta.lycees && meta.lycees.medianes_academies) medianesLyceesAcademies = meta.lycees.medianes_academies;
    if (idxEcoles && meta && meta.ecoles && meta.ecoles.couleurs) {
      indexEcoles = Object.fromEntries(Object.entries(idxEcoles).map(([d, v]) => [String(d), v]));
      metaEcoles = Object.assign(metaEcoles, meta.ecoles);
      if (meta.ecoles.medianes) medianesEcoles = Object.assign(medianesEcoles, meta.ecoles.medianes);
      if (meta.ecoles.medianes_academies) medianesEcolesAcademies = meta.ecoles.medianes_academies;
      sources.ecoles = { type: "FeatureCollection", features: [] };
    } else if (idxEcoles) console.warn("Écoles indisponibles : meta.json sans bloc écoles");
    ajouterFormes();
    ajouterCalqueCarte(calque("colleges"));
    if (lyc) ajouterCalqueCarte(calque("lycees"));  // au-dessus des collèges
    if (sources.ecoles) ajouterCalqueCarte(calque("ecoles"));  // au-dessus : les plus petites formes
    if (sources.ecoles && idxZonesCommunes) indexZonesCommunes = Object.fromEntries(Object.entries(idxZonesCommunes).map(([d, v]) => [String(d), v]));
    if (sources.ecoles && ((idxSectEcoles && Object.keys(idxSectEcoles).length) || Object.keys(indexZonesCommunes).length)) ajouterSecteursEcoles(idxSectEcoles || {});
    construirePanneau();
    cadrer();
    initRecherche();
    chargerSecteurs();
    chargerTransports();
    if (sources.ecoles) { carte.on("moveend", chargerEcolesVisibles); chargerEcolesVisibles(); }
    etat.textContent = "";
    const couches = () => ["ecoles", "lycees", "colleges", "ecoles-loin"].filter((id) => carte.getLayer(id));
    carte.on("click", (e) => {
      // Petite marge autour du doigt : les formes sont petites sur mobile.
      const zone = [[e.point.x - 6, e.point.y - 6], [e.point.x + 6, e.point.y + 6]];
      const pt = carte.queryRenderedFeatures(zone, { layers: couches() })[0];
      if (pt) {
        if (pt.layer.id === "ecoles" || pt.layer.id === "ecoles-loin") ouvrirFicheEcole(pt.properties, pt.geometry.coordinates);
        else if (pt.layer.id === "lycees") ouvrirFicheLycee(pt.properties);
        else ouvrirFiche(pt.properties);
        return;
      }
      // Gare ou station (calque Transports) : lignes qui la desservent.
      const gare = transportsVisibles() ? carte.queryRenderedFeatures(zone, { layers: ["transports-gares", "transports-stations"] })
        .find((f) => f.properties.type !== "halte" || carte.getZoom() >= 11) : null;
      if (gare) { ouvrirGare(gare); return; }
      const ze = carte.getLayer("secteurs-ecoles-fond") && carte.getLayoutProperty("secteurs-ecoles-fond", "visibility") !== "none"
        ? carte.queryRenderedFeatures(e.point, { layers: ["secteurs-ecoles-fond"] })[0] : null;
      const ecoleZone = ze && ecolesParUai.get((ze.properties.uais || "").split(" ")[0]);
      if (ecoleZone) { ouvrirFicheEcole(ecoleZone.properties, ecoleZone.geometry.coordinates); return; }
      if (!carte.getLayer("secteurs-fond") || carte.getLayoutProperty("secteurs-fond", "visibility") === "none") return;
      const z = carte.queryRenderedFeatures(e.point, { layers: ["secteurs-fond"] })[0];
      const f = z && donnees.features.find((x) => x.properties.uai === z.properties.uai);
      if (f) ouvrirFiche(f.properties);
    });
    couches().forEach((id) => {
      carte.on("mouseenter", id, () => (carte.getCanvas().style.cursor = "pointer"));
      carte.on("mouseleave", id, () => (carte.getCanvas().style.cursor = ""));
    });
  }).catch((err) => {
    etat.textContent = "Les données n'ont pas pu être chargées. Rechargez la page ; si le problème continue, les données sont peut-être en cours de mise à jour.";
    console.error(err);
  });

  // ---------------------------------------------------------------- formulaire de contact
  // Les messages passent par Web3Forms, qui les transfère à l'adresse email associée à la clé (parametres.js) :
  // cette adresse n'apparaît pas sur le site. Sans clé, la fenêtre renvoie vers les issues GitHub.
  const CLE_CONTACT = ((window.PARAMETRES || {}).contact || {}).cleWeb3Forms || "";
  const NOMS_TYPE = { college: "Collège", lycee: "Lycée", ecole: "École" };
  let contexteContact = "";

  function ouvrirContact(contexte, type) {
    const dlg = $("contact");
    contexteContact = contexte || "";
    $("contact-form").hidden = !CLE_CONTACT;
    $("contact-repli").hidden = !!CLE_CONTACT;
    $("contact-contexte").hidden = !contexteContact;
    $("contact-contexte").textContent = contexteContact ? "À propos de : " + contexteContact : "";
    if (type) $("contact-type").value = type;
    $("contact-etat").textContent = "";
    $("contact-etat").className = "contact-etat";
    if (!dlg.open) dlg.showModal();
    if (CLE_CONTACT) $("contact-message").focus();
  }

  function contexteFiche() {
    if (ficheCourante) {
      const p = ficheCourante.p;
      const nom = /^(coll|lyc|[ée]cole)/i.test(p.nom || "") ? p.nom : `${NOMS_TYPE[ficheCourante.type] || ""} ${p.nom}`.trim();
      return `${nom} (UAI ${p.uai})${p.commune ? ", " + p.commune : ""}`;
    }
    return adresseCourante ? "adresse " + adresseCourante : "";
  }

  $("ouvrir-contact").addEventListener("click", () => ouvrirContact("", "Question"));
  $("contact-fermer").addEventListener("click", () => $("contact").close());
  // Clic sur le fond (hors de la fenêtre) : fermeture.
  $("contact").addEventListener("click", (e) => { if (e.target === $("contact")) $("contact").close(); });
  $("fiche-contenu").addEventListener("click", (e) => {
    if (e.target.closest("[data-signaler]")) ouvrirContact(contexteFiche(), "Donnée erronée (établissement, secteur…)");
  });
  if (location.hash === "#contact") ouvrirContact("", "Question");

  $("contact-form").addEventListener("submit", (e) => {
    e.preventDefault();
    const etatEl = $("contact-etat"), bouton = $("contact-envoyer");
    const message = $("contact-message").value.trim(), email = $("contact-email").value.trim();
    if (!message) { etatEl.textContent = "Écrivez votre message avant d'envoyer."; etatEl.className = "contact-etat erreur"; $("contact-message").focus(); return; }
    if (email && !$("contact-email").checkValidity()) { etatEl.textContent = "L'adresse email ne semble pas valide (vous pouvez aussi la laisser vide)."; etatEl.className = "contact-etat erreur"; $("contact-email").focus(); return; }
    const fini = () => {
      etatEl.textContent = "Merci, votre message a bien été envoyé." + (email ? " Une réponse vous sera faite à l'adresse indiquée." : "");
      etatEl.className = "contact-etat ok";
      $("contact-message").value = "";
      etatEl.scrollIntoView({ block: "nearest" });
    };
    if ($("contact-piege").checked) { fini(); return; }  // robot : on fait comme si
    const type = $("contact-type").value;
    const c = carte.getCenter();
    const corps = {
      access_key: CLE_CONTACT,
      subject: `Carte scolaire · ${type}${contexteContact ? " · " + contexteContact : ""}`.slice(0, 200),
      from_name: "Carte scolaire",
      Objet: type,
      Message: message,
      "À propos de": contexteContact || "(rien)",
      Page: location.href,
      Carte: `${c.lat.toFixed(5)}, ${c.lng.toFixed(5)}, zoom ${carte.getZoom().toFixed(1)}`,
      Navigateur: navigator.userAgent,
    };
    if (email) corps.email = email;
    bouton.disabled = true;
    etatEl.textContent = "Envoi en cours…";
    etatEl.className = "contact-etat";
    fetch("https://api.web3forms.com/submit", {
      method: "POST", headers: { "Content-Type": "application/json", Accept: "application/json" }, body: JSON.stringify(corps),
    }).then((r) => r.json().catch(() => ({})).then((j) => {
      if (!r.ok || !j.success) throw new Error(j.message || "HTTP " + r.status);
      fini();
    })).catch((err) => {
      console.warn("Contact : envoi impossible", err);
      etatEl.innerHTML = "Le message n'a pas pu être envoyé. Réessayez dans un moment, ou ouvrez une " +
        '<a href="https://github.com/Elmetayer/colleges_lycees.github.io/issues">demande sur GitHub</a>.';
      etatEl.className = "contact-etat erreur";
      etatEl.scrollIntoView({ block: "nearest" });
    }).finally(() => { bouton.disabled = false; });
  });

  $("fermer").addEventListener("click", fermerFiche);
  document.addEventListener("keydown", (e) => { if (e.key === "Escape" && !$("contact").open) fermerFiche(); });
})();
