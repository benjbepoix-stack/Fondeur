/*
 * Relief : bandes d'altitude de 100 m (courbes de niveau, maîtresses tous les 500 m),
 * calculées dans le navigateur à partir des tuiles d'élévation libres « Terrain Tiles »
 * (format Terrarium, AWS Open Data). Un toucher sur la carte donne l'altitude du point.
 */
import { icon } from '../ui/icons.js';
import { readText, write } from '../services/storage.js';

const SRC = 'https://s3.amazonaws.com/elevation-tiles-prod/terrarium/{z}/{x}/{y}.png';
const NATIVE_MAX = 14;
const STEP = 100;
const PREF = 'glisse-relief';
const ATTRIB =
  'Relief <a href="https://github.com/tilezen/joerd/blob/master/docs/attribution.md" target="_blank" rel="noopener">Mapzen</a>, EU-DEM, SRTM';

// Teintes hypsométriques (altitude en m -> couleur), lues au milieu de chaque tranche.
// Entre 1000 et 2000 m (moyenne montagne, Jura), une teinte franche tous les 200 m :
// jaune, orange, rouge, lie-de-vin, violet, pour lire les reliefs d'un coup d'œil.
const STOPS = [
  [0, [104, 170, 98]],
  [500, [160, 200, 112]],
  [900, [208, 218, 118]],
  [1000, [246, 230, 96]],
  [1200, [248, 178, 58]],
  [1400, [232, 112, 46]],
  [1600, [196, 62, 52]],
  [1800, [150, 44, 92]],
  [2000, [112, 66, 150]],
  [2500, [140, 124, 168]],
  [3000, [178, 172, 178]],
  [3500, [228, 228, 232]],
  [4800, [255, 255, 255]]
];

function colorAt(h) {
  if (h <= STOPS[0][0]) return STOPS[0][1];
  for (let i = 1; i < STOPS.length; i++) {
    const [h1, c1] = STOPS[i];
    if (h <= h1) {
      const [h0, c0] = STOPS[i - 1];
      const t = (h - h0) / (h1 - h0);
      return c0.map((v, k) => Math.round(v + (c1[k] - v) * t));
    }
  }
  return STOPS[STOPS.length - 1][1];
}

// Palette précalculée par tranche ; une tranche sur deux assombrie pour distinguer deux
// tranches voisines même sans regarder les courbes (plus nettement entre 1000 et 2000 m).
const PALETTE = new Map();
function bandColor(band) {
  let c = PALETTE.get(band);
  if (!c) {
    const base = colorAt(band * STEP + STEP / 2);
    const k = band % 2 ? (band >= 10 && band < 20 ? 0.84 : 0.92) : 1;
    c = base.map(v => Math.round(v * k));
    PALETTE.set(band, c);
  }
  return c;
}

const decode = (d, i) => d[i] * 256 + d[i + 1] + d[i + 2] / 256 - 32768;

// Altitudes des tuiles déjà chargées (pour la lecture au toucher), bornées en nombre.
const heights = new Map();
function remember(key, h) {
  heights.delete(key);
  heights.set(key, h);
  if (heights.size > 160) heights.delete(heights.keys().next().value);
}

function loadTile(z, x, y) {
  const key = `${z}/${x}/${y}`;
  if (heights.has(key)) return Promise.resolve(heights.get(key));
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => {
      const c = document.createElement('canvas');
      c.width = c.height = 256;
      const ctx = c.getContext('2d', { willReadFrequently: true });
      ctx.drawImage(img, 0, 0);
      const d = ctx.getImageData(0, 0, 256, 256).data;
      const h = new Float32Array(256 * 256);
      for (let i = 0; i < h.length; i++) h[i] = decode(d, i * 4);
      remember(key, h);
      resolve(h);
    };
    img.onerror = () => reject(new Error('tuile relief indisponible'));
    img.src = SRC.replace('{z}', z).replace('{x}', x).replace('{y}', y);
  });
}

/**
 * Dessine une tuile : tranches colorées + courbes (marquées tous les 500 m ; les fines, tous les
 * 100 m, seulement à partir du zoom 11, sinon elles noient la haute montagne).
 */
function paint(canvas, h, minor) {
  const ctx = canvas.getContext('2d');
  const out = ctx.createImageData(256, 256);
  const o = out.data;
  const band = new Int16Array(256 * 256);
  for (let i = 0; i < band.length; i++) band[i] = Math.floor(Math.max(h[i], 0) / STEP);
  for (let y = 0; y < 256; y++) {
    for (let x = 0; x < 256; x++) {
      const i = y * 256 + x;
      const b = band[i];
      const r = x < 255 ? band[i + 1] : b;
      const dn = y < 255 ? band[i + 256] : b;
      const j = i * 4;
      if (r !== b || dn !== b) {
        const top = Math.max(b, r, dn);
        const lo = Math.min(b, r, dn);
        // Une courbe maîtresse est franchie si une altitude multiple de 500 m sépare les deux tranches.
        const major = Math.floor((top * STEP) / 500) > Math.floor((lo * STEP) / 500);
        if (major || minor) {
          o[j] = o[j + 1] = o[j + 2] = major ? 40 : 70;
          o[j + 3] = major ? 220 : 120;
          continue;
        }
      }
      const c = bandColor(b);
      o[j] = c[0];
      o[j + 1] = c[1];
      o[j + 2] = c[2];
      o[j + 3] = 255;
    }
  }
  ctx.putImageData(out, 0, 0);
}

function makeLayer(L) {
  const Layer = L.GridLayer.extend({
    createTile(coords, done) {
      const canvas = L.DomUtil.create('canvas', 'relief-tile');
      canvas.width = canvas.height = 256;
      loadTile(coords.z, coords.x, coords.y)
        .then(h => {
          paint(canvas, h, coords.z >= 11);
          done(null, canvas);
        })
        .catch(err => done(err, canvas));
      return canvas;
    }
  });
  return new Layer({ maxNativeZoom: NATIVE_MAX, maxZoom: 18, opacity: 0.7, attribution: ATTRIB, className: 'relief-layer' });
}

/** Altitude (m) au point, depuis la tuile native la plus fine. */
async function heightAt(latlng) {
  const z = NATIVE_MAX;
  const n = 2 ** z;
  const lat = (latlng.lat * Math.PI) / 180;
  const fx = ((latlng.lng + 180) / 360) * n;
  const fy = ((1 - Math.log(Math.tan(lat) + 1 / Math.cos(lat)) / Math.PI) / 2) * n;
  const x = Math.floor(fx);
  const y = Math.floor(fy);
  const h = await loadTile(z, x, y);
  const px = Math.min(255, Math.floor((fx - x) * 256));
  const py = Math.min(255, Math.floor((fy - y) * 256));
  return h[py * 256 + px];
}

function legendHtml() {
  const marks = [500, 1000, 1500, 2000, 2500, 3000];
  const bands = [];
  for (let b = 2; b < 34; b++) {
    const [r, g, bl] = bandColor(b);
    bands.push(`<i style="background:rgb(${r},${g},${bl})"></i>`);
  }
  // 32 tranches de 100 m, de 200 à 3 400 m : un repère tous les 500 m.
  const ticks = marks.map(m => `<span style="left:${((m - 200) / 3200) * 100}%">${m}</span>`).join('');
  return `<div class="relief-legend__bar">${bands.join('')}</div><div class="relief-legend__ticks">${ticks}</div>`;
}

/** Ajoute le bouton Relief et ses comportements à la carte (une seule fois). */
export function setupRelief(L, map) {
  const layer = makeLayer(L);
  let popup = null;

  const legend = L.control({ position: 'topleft' });
  legend.onAdd = () => {
    const el = L.DomUtil.create('div', 'relief-legend');
    el.setAttribute('aria-label', 'Altitude en mètres');
    el.innerHTML = legendHtml();
    return el;
  };

  const toggle = L.control({ position: 'topright' });
  let btn;
  toggle.onAdd = () => {
    const box = L.DomUtil.create('div', 'leaflet-bar relief-toggle');
    btn = L.DomUtil.create('button', '', box);
    btn.type = 'button';
    btn.innerHTML = icon('mountain', 18);
    btn.setAttribute('aria-label', 'Altitudes');
    L.DomEvent.disableClickPropagation(box);
    L.DomEvent.on(btn, 'click', () => set(!map.hasLayer(layer)));
    return box;
  };

  function set(on) {
    if (on) {
      layer.addTo(map);
      legend.addTo(map);
    } else {
      map.removeLayer(layer);
      legend.remove();
      if (popup) map.closePopup(popup);
    }
    btn.setAttribute('aria-pressed', String(on));
    btn.classList.toggle('is-on', on);
    write(PREF, on ? '1' : '0');
  }

  map.on('click', async e => {
    if (!map.hasLayer(layer)) return;
    try {
      const h = await heightAt(e.latlng);
      const text = `${Math.round(h).toLocaleString('fr-FR')} m`;
      popup = L.popup({ closeButton: false, className: 'relief-pop', offset: [0, -4] }).setLatLng(e.latlng).setContent(text).openOn(map);
    } catch {
      /* hors ligne : pas de lecture */
    }
  });

  toggle.addTo(map);
  set(readText(PREF) === '1');
}
