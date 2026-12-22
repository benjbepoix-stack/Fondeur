/* Éléments d'affichage partagés. */
import { levelOf } from '../core/score.js';
import { isFavorite } from '../core/favorites.js';

const isApple = () => /iPad|iPhone|iPod|Macintosh/.test(navigator.userAgent);

/** Lien d'itinéraire : Plans sur iPhone / Mac, Google Maps ailleurs. */
export function directionsUrl(s, origin) {
  if (isApple()) return `https://maps.apple.com/?daddr=${s.lat},${s.lon}${origin ? `&saddr=${origin.lat},${origin.lon}` : ''}&dirflg=d`;
  return `https://www.google.com/maps/dir/?api=1${origin ? `&origin=${origin.lat},${origin.lon}` : ''}&destination=${s.lat},${s.lon}&travelmode=driving`;
}

/** Anneau de note (0-100). */
export function ring(score, size = 64) {
  const lvl = levelOf(score);
  return `<span class="ring is-${lvl}" style="--p:${score ?? 0};--s:${size}px" role="img" aria-label="Note ${score ?? 'inconnue'} sur 100"><b>${score ?? '—'}</b></span>`;
}

export const flag = c => (c === 'CH' ? '🇨🇭' : '🇫🇷');

export const shortDate = iso => (iso ? new Date(`${iso}T12:00:00`).toLocaleDateString('fr-FR', { day: 'numeric', month: 'short' }).replace('.', '') : '—');

/** « aujourd’hui 16:41 », « hier 07:00 » ou « 19 déc. 16:41 ». */
export function stampLabel(at) {
  const d = at instanceof Date ? at : new Date(at);
  if (Number.isNaN(d.getTime())) return '';
  const days = Math.round((new Date().setHours(0, 0, 0, 0) - new Date(d).setHours(0, 0, 0, 0)) / 86400000);
  const day = days === 0 ? 'aujourd’hui' : days === 1 ? 'hier' : d.toLocaleDateString('fr-FR', { day: 'numeric', month: 'short' }).replace('.', '');
  return `${day} ${d.toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' })}`;
}

/** Bouton étoile (favori). */
export function favButton(id, extra = '') {
  const on = isFavorite(id);
  return `<button type="button" class="fav-btn ${extra} ${on ? 'is-on' : ''}" data-fav="${id}" aria-pressed="${on}" aria-label="${on ? 'Retirer des favoris' : 'Ajouter aux favoris'}">${on ? '★' : '☆'}</button>`;
}
export function setFavButton(btn, on) {
  btn.classList.toggle('is-on', on);
  btn.setAttribute('aria-pressed', String(on));
  btn.setAttribute('aria-label', on ? 'Retirer des favoris' : 'Ajouter aux favoris');
  btn.textContent = on ? '★' : '☆';
}
