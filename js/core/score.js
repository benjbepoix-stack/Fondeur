/*
 * Note « skating » sur 100, expliquée facteur par facteur.
 *
 * Le skating demande une neige damée, ferme et regelée :
 *  - Neige (35)      : épaisseur suffisante pour damer (mesurée par la station si le
 *                      bulletin est à jour, sinon estimée par le modèle météo).
 *  - Pistes (20)     : pistes de fond ouvertes (état temps réel Nordic France) : quelques
 *                      pistes ouvertes suffisent pour une sortie, donc le nombre compte
 *                      autant que la proportion (début de saison) ; km ouverts en Suisse.
 *  - Regel (15)      : minimum de la nuit ; une nuit froide donne une neige dure et rapide.
 *  - Journée (10)    : maximum du jour ; au-delà de +4 °C la neige ramollit.
 *  - Damage (10)     : damage récent (aujourd'hui ou hier) ; Nordic France ne publie pas
 *                      la date de damage, mais une piste déclarée ouverte ce jour est tracée.
 *  - Avis (±5)       : message des pisteurs (« excellentes conditions »…).
 *  - Météo (10)      : pas de pluie sur 48 h, vent modéré.
 *  - Malus           : grosse chute de neige non damée (défavorable au skating).
 * Le trajet n'entre pas dans la note : il est seulement affiché.
 */
import { todayKey, fromKey } from './dates.js';

/** Neige minimale supposée sous une piste déclarée ouverte (cm). */
const OPEN_MIN_DEPTH = 20;
const clamp = (x, a = 0, b = 1) => Math.min(b, Math.max(a, x));
const lerp = (x, x0, x1) => clamp((x - x0) / (x1 - x0));
const daysAgo = iso => (iso ? Math.round((fromKey(todayKey()) - fromKey(iso)) / 86400000) : null);

/** Bulletin normalisé et « frais » (mis à jour depuis moins de 4 jours). */
export function bulletinFor(station, bulletins) {
  if (!bulletins) return null;
  if (station.country === 'FR') {
    const b = station.nfx ? bulletins.france?.[station.nfx] : null;
    if (!b || b.error) return null;
    const age = daysAgo(b.updated);
    // Relevé de neige ancien (saisi il y a plus de 3 jours) : on retombe sur le modèle météo.
    const snowAge = daysAgo(b.snowUpdated);
    const snow = snowAge !== null && snowAge <= 3 ? {} : { snowMin: null, snowMax: null };
    return { ...b, ...snow, source: 'fr', live: age !== null && age <= 3, age };
  }
  const b = station.ch ? bulletins.suisse?.[station.ch] : null;
  if (!b) return null;
  return { ...b, source: 'ch', live: !b.noSeason && (b.kmOpen !== null || b.snow !== null) };
}

export function computeScore(wx, b) {
  const factors = [];
  const add = (key, label, pts, max, note) => factors.push({ key, label, pts: Math.round(pts), max, note });
  if (!wx) return { score: null, factors, verdict: 'Météo indisponible', level: 'unknown' };

  // 1. Neige
  // Domaine ouvert : le relevé le plus haut est celui des pistes (le bas est souvent au foyer).
  const hasSnow = b?.live && b.snowMax !== null && b.snowMax !== undefined;
  const measured = hasSnow ? (b.open ? Number(b.snowMax) : (Number(b.snowMin || 0) + Number(b.snowMax)) / 2) : b?.live && b.snow ? b.snow : null;
  // Pistes déclarées ouvertes sans hauteur publiée (cas des bulletins suisses) : le modèle
  // météo sous-estime souvent la neige damée, et une piste tracée en a au moins ~20 cm.
  const tracksOpen = b?.live && ((b.source === 'fr' && b.xcOpen > 0) || (b.source === 'ch' && b.kmOpen > 0));
  const model = wx.depth ?? 0;
  const floored = measured === null && tracksOpen && model < OPEN_MIN_DEPTH;
  const depth = measured ?? (floored ? OPEN_MIN_DEPTH : model);
  add('snow', 'Épaisseur de neige', 35 * lerp(depth, 5, 40), 35, measured !== null ? `${Math.round(depth)} cm mesurés par la station` : floored ? `Pistes ouvertes : au moins ${OPEN_MIN_DEPTH} cm damés (modèle : ${Math.round(model)} cm)` : `${Math.round(depth)} cm estimés (modèle météo)`);

  // 2. Pistes ouvertes
  let closed = false;
  if (b?.live && b.source === 'fr' && b.xcTotal && b.xcOpen !== null && b.xcOpen !== undefined) {
    const n = b.xcOpen;
    closed = n === 0;
    const reach = Math.max(Math.sqrt(n / b.xcTotal), Math.min(1, n / 6));
    add('open', 'Pistes ouvertes', n ? 10 + 10 * reach : 0, 20, `${n} / ${b.xcTotal} pistes de fond${b.status && !n ? ` · ${b.status}` : ''}`);
  } else if (b?.live && b.kmTotal) {
    const ratio = clamp((b.kmOpen || 0) / b.kmTotal);
    closed = (b.kmOpen || 0) === 0 && !b.open;
    add('open', 'Pistes ouvertes', 20 * Math.sqrt(ratio), 20, `${Math.round(b.kmOpen || 0)} / ${Math.round(b.kmTotal)} km`);
  } else {
    add('open', 'Pistes ouvertes', 10 * lerp(depth, 10, 35), 20, 'Pas de bulletin du jour : estimé d’après la neige');
  }

  // 3. Regel nocturne
  const tmin = wx.tMinNight;
  add('night', 'Regel de la nuit', 15 * lerp(-tmin, -1, 6), 15, `${fmt(tmin)} cette nuit${tmin <= -4 ? ' : neige dure le matin' : tmin > 0 ? ' : pas de regel' : ''}`);

  // 4. Température de la journée
  const tmax = wx.tMaxToday;
  add('day', 'Température du jour', 10 * (1 - lerp(tmax, 0, 8)), 10, `${fmt(tmax)} au plus chaud${tmax > 4 ? ' : neige qui ramollit' : ''}`);

  // 5. Damage récent
  const groomAge = b?.live ? daysAgo(b.lastGrooming) : null;
  const tracedToday = groomAge === null && b?.live && b.source === 'fr' && b.xcOpen > 0 && b.age === 0;
  const groom = tracedToday ? 8 : groomAge === null ? (b?.live ? 2 : 4) : groomAge <= 1 ? 10 : groomAge === 2 ? 6 : groomAge <= 4 ? 3 : 0;
  add('groom', 'Damage', groom, 10, tracedToday ? 'Pistes ouvertes aujourd’hui' : groomAge === null ? (b?.live ? 'Date de damage non indiquée' : 'Inconnu (pas de bulletin du jour)') : groomAge === 0 ? 'Damé aujourd’hui' : groomAge === 1 ? 'Damé hier' : `Damé il y a ${groomAge} jours`);

  // 6. Météo : pluie et vent
  const rainPenalty = lerp(wx.rain48, 0.5, 8) * 8;
  const windPenalty = lerp(wx.windMax, 30, 60) * 2;
  add('weather', 'Pluie et vent', 10 - rainPenalty - windPenalty, 10, `${wx.rain48 > 0.4 ? `${String(wx.rain48).replace('.', ',')} mm de pluie sur 48 h` : 'Pas de pluie sur 48 h'} · vent ${Math.round(wx.windMax)} km/h`);

  // Avis des pisteurs : leur message du jour prime sur le modèle quand il qualifie les conditions.
  const mood = b?.live && b.open ? opinion(b.message) : 0;
  if (mood) add('opinion', 'Avis des pisteurs', 5 * mood, 0, mood > 0 ? 'Bonnes conditions selon les pisteurs' : 'Conditions difficiles selon les pisteurs');

  // Malus : neige fraîche abondante non damée
  if (wx.fresh24 >= 12 && !(groomAge !== null && groomAge <= 0) && !tracedToday) add('fresh', 'Neige fraîche non damée', -6, 0, `+${wx.fresh24} cm en 24 h : attendre le damage pour le skating`);

  let score = clamp(factors.reduce((s, f) => s + f.pts, 0) / 100) * 100;
  if (closed) score = Math.min(score, 15);
  if (depth < 5) score = Math.min(score, 10);
  score = Math.round(score);

  let verdict;
  let level;
  if (closed) [verdict, level] = ['Fermé selon le bulletin', 'bad'];
  else if (depth < 5) [verdict, level] = ['Pas assez de neige', 'bad'];
  else if (score >= 80) [verdict, level] = ['Excellentes conditions', 'good'];
  else if (score >= 65) [verdict, level] = ['Très bonnes conditions', 'good'];
  else if (score >= 50) [verdict, level] = ['Conditions correctes', 'mid'];
  else if (score >= 35) [verdict, level] = ['Conditions moyennes', 'mid'];
  else [verdict, level] = ['Conditions médiocres', 'bad'];
  return { score, factors, verdict, level, depth: Math.round(depth), measured: measured !== null, depthFloor: floored, closed };
}

/** +1 / −1 / 0 selon le ton du message des pisteurs. */
export function opinion(message) {
  const m = (message || '').toLowerCase();
  if (/(excellent|tr[eè]s bonnes? (conditions|glisse|neige)|super(be)?s? conditions|conditions (id[ée]ales|parfaites|top)|parfaitement dam)/.test(m)) return 1;
  if (/(conditions (difficiles|d[ée]licates|m[ée]diocres)|neige (lourde|mouill[ée]e|glac[ée]e|tr[eè]s dure)|vigilance|verglac)/.test(m)) return -1;
  return 0;
}

export const levelOf = score => (score === null ? 'unknown' : score >= 65 ? 'good' : score >= 35 ? 'mid' : 'bad');
const fmt = t => (t === null || t === undefined ? '—' : `${t > 0 ? '+' : ''}${Math.round(t)} °C`.replace('-', '−'));
export { fmt as fmtTemp };
