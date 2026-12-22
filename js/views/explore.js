/*
 * Ailleurs en France (Alpes, Pyrénées, Vosges, Massif central) : consultation seulement.
 * Ces sites n'ont ni note ni place dans le classement du Jura, et n'apparaissent pas dans
 * les widgets : on y lit l'ouverture des pistes, le bulletin des pisteurs et la météo.
 */
import { $, esc } from '../core/utils.js';
import { bulletinFor } from '../core/score.js';
import { siteWeather } from '../services/weather.js';
import { haversineKm, durationLabel } from '../services/routes.js';
import { openSheet } from '../ui/dialog.js';
import { icon } from '../ui/icons.js';
import { directionsUrl } from './common.js';
import { bulletinBlock, forecastBlock } from './station.js';

const data = { massifs: [], sites: [], bulletins: null };
let sitesLoaded = null;
let bulletinsLoaded = null;
let current = null;
let getOrigin = () => null;

const bulletin = s => bulletinFor({ country: 'FR', nfx: s.nfx }, data.bulletins);
const openCount = b => (b?.live && b.xcOpen > 0 ? b.xcOpen : 0);

/** « 6/15 pistes · 40 cm », « Fermé » ou rien si le bulletin manque. */
function statusOf(b) {
  if (!b) return { label: '', open: false };
  const n = openCount(b);
  const snow = b.snowMax ? `${Math.round(b.snowMax)} cm` : '';
  if (n) return { label: [`${n}/${b.xcTotal} pistes`, snow].filter(Boolean).join(' · '), open: true };
  return { label: b.live ? 'Fermé' : '', open: false };
}

function renderSection() {
  const host = $('#elsewhereList');
  if (!data.sites.length) return;
  $('#elsewhere').hidden = false;
  host.innerHTML = data.massifs
    .map(m => {
      const sites = data.sites.filter(s => s.massif === m);
      const open = data.bulletins ? sites.filter(s => openCount(bulletin(s))).length : null;
      return `<button type="button" class="row row--link" data-massif="${esc(m)}">
        <div class="row__body"><span class="row__title">${esc(m)}</span><span class="row__sub">${open === null ? `${sites.length} sites` : `${open} ouvert${open > 1 ? 's' : ''} sur ${sites.length}`}</span></div>
        <span class="row__go" aria-hidden="true">${icon('chevronRight', 16)}</span>
      </button>`;
    })
    .join('');
}

function renderMassif() {
  const rows = data.sites
    .filter(s => s.massif === current)
    .map(s => ({ s, b: bulletin(s) }))
    .sort((x, y) => openCount(y.b) - openCount(x.b) || x.s.name.localeCompare(y.s.name, 'fr'));
  $('#exploreTitle').textContent = current;
  $('#exploreList').innerHTML = rows
    .map(({ s, b }, i) => {
      const st = statusOf(b);
      return `<button type="button" class="row row--link" data-site="${esc(s.id)}" style="--i:${Math.min(i, 12)}">
        <div class="row__body"><span class="row__title">${esc(s.name)}</span><span class="row__sub">${esc(s.region)}</span></div>
        ${st.label ? `<span class="level ${st.open ? 'is-good' : 'is-none'}">${esc(st.label)}</span>` : ''}
      </button>`;
    })
    .join('');
}

export function openMassif(massif) {
  current = massif;
  renderMassif();
  $('#exploreList').scrollTop = 0;
  openSheet('exploreSheet', { focus: false });
}

export async function openSite(id) {
  const s = data.sites.find(x => x.id === id);
  if (!s) return;
  const station = { ...s, country: 'FR', bulletin: `https://explore.nordicfrance.fr/fr/domaines-nordiques/${s.nfx}` };
  const b = bulletin(s);
  const st = statusOf(b);
  const origin = getOrigin();
  const minutes = origin ? Math.round(((haversineKm(origin, s) * 1.35) / 55) * 60) : null;
  const meta = [s.region, s.alt ? `${s.alt} m` : null, minutes ? `≈ ${durationLabel(minutes)}` : null].filter(Boolean).join(' · ');
  const tabs = [
    ['bulletin', 'Bulletin'],
    ['forecast', '5 jours']
  ];
  $('#stationTitle').textContent = s.name;
  $('#stationContent').innerHTML = `<section class="fiche-head">
      <div class="fiche-head__text"><p class="lab">${esc(meta)}</p>${st.label ? `<p class="answer__verdict is-${st.open ? 'good' : 'none'}">${esc(st.label)}</p>` : ''}</div>
    </section>
    <div class="segmented fiche-tabs fiche-tabs--2" role="tablist" aria-label="Volets de la fiche">${tabs
      .map(([key, label], i) => `<button type="button" role="tab" id="tab-${key}" aria-controls="panel-${key}" aria-selected="${i === 0}" data-panel-tab="${key}">${label}</button>`)
      .join('')}<span class="fiche-tabs__thumb" aria-hidden="true"></span></div>
    <div class="fiche-panel" role="tabpanel" id="panel-bulletin" aria-labelledby="tab-bulletin">${bulletinBlock({ station, bulletin: b }, data.bulletins?.fetchedAt)}</div>
    <div class="fiche-panel" role="tabpanel" id="panel-forecast" aria-labelledby="tab-forecast" hidden><p class="card__sub section">Prévisions en cours de chargement…</p></div>
    <div class="fiche-cta"><a class="btn btn--primary btn--lg btn--block" href="${esc(directionsUrl(s, origin))}" target="_blank" rel="noopener">Itinéraire${minutes ? ` · ≈ ${esc(durationLabel(minutes))}` : ''}</a></div>`;
  $('#stationContent').scrollTop = 0;
  openSheet('stationSheet', { focus: false });
  const panel = $('#panel-forecast');
  try {
    const wx = await siteWeather(s);
    if (panel.isConnected) panel.innerHTML = forecastBlock(s, wx);
  } catch (error) {
    if (panel.isConnected) panel.innerHTML = `<p class="card__sub section">${esc(error.message)}</p>`;
  }
}

/** Charge la liste des sites puis leurs bulletins (fichier à part, sans retarder le classement). */
export async function loadExplore({ origin } = {}) {
  if (origin) getOrigin = origin;
  sitesLoaded ||= fetch('data/explore.json')
    .then(r => r.json())
    .then(list => {
      data.massifs = list.massifs;
      data.sites = list.sites;
      renderSection();
    })
    .catch(() => (sitesLoaded = null)); // hors ligne : nouvel essai au prochain chargement
  bulletinsLoaded = fetch(`data/bulletins-france.json?t=${Math.floor(Date.now() / 60000)}`)
    .then(r => (r.ok ? r.json() : null))
    .catch(() => null)
    .then(json => json && (data.bulletins = json));
  await Promise.all([sitesLoaded, bulletinsLoaded]);
  renderSection();
  if (current && $('#exploreSheet').classList.contains('is-open')) renderMassif();
}

/** Liste des sites et bulletins prêts (lien direct #site=…). */
export const exploreReady = () => Promise.all([sitesLoaded, bulletinsLoaded]);

export function initExplore() {
  $('#elsewhereList').addEventListener('click', e => {
    const m = e.target.closest('[data-massif]');
    if (m) openMassif(m.dataset.massif);
  });
  $('#exploreList').addEventListener('click', e => {
    const r = e.target.closest('[data-site]');
    if (r) openSite(r.dataset.site);
  });
}

export const hasSite = id => data.sites.some(s => s.id === id);
