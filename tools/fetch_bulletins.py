#!/usr/bin/env python3
"""
Relevé des bulletins nordiques -> data/bulletins.json

- France : carte Nordic France (explore.nordicfrance.fr), une page par
  domaine nordique (identifiant « nfx » de data/stations.json) : message
  des pisteurs, hauteurs et qualité de neige, dernière chute, pistes de
  ski nordique et leur état ouvert/fermé en temps réel.
- Messages des pisteurs du Jura français : page « bulletin neige » de l'Espace
  Nordique Jurassien (ENJ), source d'origine, datée à la seconde. Nordic France
  ne la reprend qu'avec plusieurs heures de retard et ne date pas le message :
  quand l'ENJ a un bulletin pour le domaine, son texte et sa date de parution
  (« publishedAt ») remplacent ceux de Nordic France.
- Suisse (Jura) : bulletin d'enneigement de Suisse Tourisme (ski de fond
  Suisse romande) : état et informations disponibles par site.

Bibliothèque standard uniquement (exécuté par GitHub Actions).
- Autres massifs (data/explore.json : Alpes, Pyrénées, Vosges, Massif central) :
  même source Nordic France, écrits à part dans data/bulletins-france.json
  (consultation seulement : ni note, ni classement, ni widgets).

Usage : python3 tools/fetch_bulletins.py [--offline DOSSIER]
"""
import datetime as dt
import html
import json
import os
import re
import sys
import time
import unicodedata
import urllib.request
from zoneinfo import ZoneInfo

CH_URL = "https://snow.myswitzerland.com/bulletin_enneigement/ski_fond/ski-de-fond-de-suisse-romande/?sort=openlifts&noidx=1"
ENJ_URL = "https://www.espacenordiquejurassien.com/bulletin-neige.html"
# Le site de l'ENJ ne répond pas aux robots déclarés (connexion coupée) : agent de navigateur.
BROWSER_UA = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Safari/605.1.15"
UA = "Mozilla/5.0 (compatible; Fondeur/1.0; +https://github.com/benjbepoix-stack/Fondeur)"
ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
OUT = os.path.join(ROOT, "data", "bulletins.json")
OUT_EXPLORE = os.path.join(ROOT, "data", "bulletins-france.json")


def fetch(url, ua=UA):
    req = urllib.request.Request(url, headers={"User-Agent": ua, "Accept": "text/html", "Accept-Language": "fr-FR,fr"})
    with urllib.request.urlopen(req, timeout=40) as r:
        return r.read().decode("utf-8", errors="replace")


def text(fragment):
    """HTML -> texte propre sur une ligne."""
    t = re.sub(r"<svg.*?</svg>|<script.*?</script>|<style.*?</style>", " ", fragment, flags=re.S)
    t = re.sub(r"<[^>]+>", " ", t)
    return re.sub(r"\s+", " ", html.unescape(t)).strip()


def num(s):
    try:
        return float(str(s).replace(",", "."))
    except (TypeError, ValueError):
        return None


# ---------------------------------------------------------------- France
# Carte Nordic France (explore.nordicfrance.fr) : une page par domaine nordique, rendue côté
# serveur (message des pisteurs, relevés de neige, liste des pistes par secteur). L'état
# ouvert/fermé de chaque piste vient du service temps réel de la carte (realtime.resalocal.com),
# interrogé avec les identifiants présents dans la page. L'ancien widget www.nordicfrance.fr
# ne renvoie plus que les données de la saison 2025-2026 : il n'est plus utilisé.
NFX = "https://explore.nordicfrance.fr"
REALTIME = "https://realtime.resalocal.com/api/v1/statuses?lang=fr"
UUID = re.compile(r"[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}")


def statuses(uuids):
    """État temps réel {uuid: (nom, code, libellé)} ; 200-299 = ouvert, 300 = ouvert aujourd'hui à heure fixe, 1xx = fermé."""
    body = json.dumps({"uuids": sorted(set(uuids))}).encode()
    req = urllib.request.Request(REALTIME, data=body, headers={"User-Agent": UA, "Content-Type": "application/json", "Origin": NFX})
    with urllib.request.urlopen(req, timeout=40) as r:
        return json.loads(r.read().decode("utf-8"))


def iso_from_fr(s):
    m = re.search(r"(\d{1,2})/(\d{1,2})/(\d{4})", s or "")
    return dt.date(int(m.group(3)), int(m.group(2)), int(m.group(1))).isoformat() if m else None


NOT_XC = re.compile(r"raquette|piéton|pieton|chiens|luge|fat ?bike", re.I)


def is_open(code):
    # 300 = « Ouvre de 09h00 à 17h00 » : piste ouverte aujourd'hui, avant son heure d'ouverture.
    # Le compter comme fermé faisait passer tout domaine pour fermé avant 9 h (note plafonnée à 15).
    return 200 <= int(code) < 400


def parse_domain(page, rt):
    """Page d'un domaine nordique + états temps réel -> bulletin normalisé."""
    body = page.split("<body", 1)[-1]
    body = re.sub(r"<svg.*?</svg>|<script.*?</script>", " ", body, flags=re.S)
    title = re.search(r"<h1[^>]*>(.*?)</h1>", body, re.S)
    name = text(title.group(1)) if title else ""

    msg = re.search(r'product-rt-message__content[^>]*>(.*?)</p>', body, re.S)
    message = html.unescape(re.sub(r"<[^>]+>", "", msg.group(1))).strip() if msg else ""
    message = re.sub(r"\n{3,}", "\n\n", re.sub(r"[ \t]+", " ", message))

    reports = []
    for card in body.split('class="stat-card snow-report-card"')[1:]:
        card = card.split("</article>")[0]
        label = re.search(r'stat-card__title">(.*?)</h3>', card, re.S)
        alt = re.search(r'stat-card__aside">\s*(\d+)\s*m', card)
        height = re.search(r'stat-value__value">\s*([\d.,]+)\s*</span>\s*<span class="stat-value__unit">\s*cm', card)
        quality = re.search(r'Qualité de la neige.*?snow-report-card__text[^>]*>(.*?)</span>', card, re.S)
        reports.append({
            "name": text(label.group(1)) if label else "",
            "alt": int(alt.group(1)) if alt else None,
            "snow": num(height.group(1)) if height else None,
            "quality": text(quality.group(1)).strip("- ") if quality else "",
        })
    heights = [r["snow"] for r in reports if r["snow"] is not None]
    fall = re.search(r"Dernière chute :([^<]*)", body)
    fall_txt = text(fall.group(1)) if fall else ""
    fall_cm = re.search(r"-\s*(\d+)\s*cm", fall_txt)
    # Date des relevés de neige (dans les données de la page, pas dans le HTML visible).
    stamps = sorted(re.findall(r'updated_at:"(\d{4}-\d{2}-\d{2})T', page))
    # Parution du bulletin : heure de la dernière saisie de la station (la carte ne date pas le message).
    published = sorted(re.findall(r'updated_at:"(\d{4}-\d{2}-\d{2}T[\d:]+(?:\+00:00|Z)?)"', page))

    # Pistes de ski nordique, par secteur, dans l'ordre de la page.
    by_name = {}
    for st in rt:
        by_name.setdefault(st.get("name", "").strip().lower(), []).append(st)
    trails, sector = [], None
    for tok in re.split(r'(?=<details[^>]*class="product-node")|(?=<a href="/fr/)', body):
        node = re.match(r'<details[^>]*class="product-node".*?product-node__title">(.*?)</strong>', tok, re.S)
        if node:
            sector = text(node.group(1))
            continue
        link = re.match(r'<a href="/fr/pistes-de-ski-nordique/[^"]*" class="btn product-child">.*?product-child__name">(.*?)</strong>', tok, re.S)
        if not link:
            continue
        tname = text(link.group(1))
        if NOT_XC.search(tname):  # raquettes, itinéraires piétons… rangés avec les pistes nordiques
            continue
        match = by_name.get(tname.lower())
        st = match.pop(0) if match else None
        trails.append({"name": tname, "sector": sector, "open": bool(st and is_open(st["status"])), "known": st is not None})

    resort = by_name.get(name.lower(), [None])[0] if name else None
    badge = re.search(r'class="product-realtime"[^>]*>.*?product-realtime__label[^>]*>(.*?)</span>', body, re.S)
    xc_open = sum(t["open"] for t in trails)
    known = any(t["known"] for t in trails)
    today = dt.date.today().isoformat()
    return {
        "name": name,
        "open": xc_open > 0,
        "status": resort["status_label"].get("fr", "") if resort else (text(badge.group(1)) if badge else ""),
        "message": message[:1500],
        "snowMin": min(heights) if heights else None,
        "snowMax": max(heights) if heights else None,
        "snowReports": reports,
        "quality": next((r["quality"] for r in reports if r["quality"]), ""),
        "lastSnowfall": iso_from_fr(fall_txt),
        "lastSnowfallCm": num(fall_cm.group(1)) if fall_cm else None,
        "snowUpdated": stamps[-1] if stamps else None,
        "publishedAt": published[-1] if published else None,
        # « updated » = jour du relevé si la carte publie un état temps réel des pistes : c'est
        # l'information du jour (l'ancien widget renvoyait la date de la dernière saisie).
        "updated": today if known else (stamps[-1] if stamps else None),
        "lastGrooming": None,
        "kmOpen": None,
        "kmTotal": None,
        "xcOpen": xc_open if known else None,
        "xcTotal": len(trails),
        "openTrails": [t["name"] for t in trails if t["open"]][:40],
        "url": None,
    }


def slugs_of(name, key):
    items = json.load(open(os.path.join(ROOT, "data", name), encoding="utf-8"))[key]
    return sorted({s["nfx"] for s in items if s.get("nfx")})


def france(slugs, offline=None):
    result = {}
    for slug in slugs:
        url = f"{NFX}/fr/domaines-nordiques/{slug}"
        try:
            if offline:
                path = os.path.join(offline, f"{slug}.html")
                if not os.path.exists(path):
                    continue
                page = open(path, encoding="utf-8").read()
                rt_path = os.path.join(offline, f"{slug}.status.json")
                rt = json.load(open(rt_path, encoding="utf-8")) if os.path.exists(rt_path) else []
            else:
                page = fetch(url)
                rt = statuses(UUID.findall(page))
                time.sleep(0.6)  # courtoisie envers le serveur
            result[slug] = {**parse_domain(page, rt), "url": url}
        except Exception as exc:  # un site en erreur n'empêche pas les autres
            print(f"[FR] {slug} : {exc}", file=sys.stderr)
            result[slug] = {"name": slug, "open": False, "error": True, "url": url}
    if result and all(v.get("error") for v in result.values()):
        raise RuntimeError("aucun domaine lisible")
    return result


# ---------------------------------------------------------------- ENJ
# Noms de l'ENJ qui ne ressemblent pas assez à ceux de data/stations.json.
ENJ_ALIASES = {
    "giron": "giron-1000",
    "pontarlier larmont": "grand-pontarlier",
    "pontarlier malmaison": "grand-pontarlier",
    "monts jura la vattay la valserine": "monts-jura-domaine-nordique-de-la-vattay-la-valserine",
    "hautes combes du jura": "domaine-nordique-des-hautes-combes",
    "plateau d hauteville terre ronde": "plateau-d-hauteville",
    "les fourgs l herba la seigne": "les-fourgs",
}
NOT_NORDIC = re.compile(r"descente|snowtubing|alpin", re.I)
STOP = {"de", "des", "du", "la", "le", "les", "l", "d", "et", "en", "domaine", "nordique", "station"}


def norm(s):
    s = unicodedata.normalize("NFKD", s).encode("ascii", "ignore").decode().lower()
    return " ".join(re.sub(r"[^a-z0-9]+", " ", s).split())


def enj_slug(name, stations):
    """Nom d'un domaine sur l'ENJ -> slug Nordic France (nfx), ou None."""
    key = norm(name)
    if key in ENJ_ALIASES:
        return ENJ_ALIASES[key]
    words = set(key.split()) - STOP
    best, score = None, 0.0
    for st in stations:
        cand = set(norm(st["name"] + " " + st["nfx"].replace("-", " ")).split()) - STOP
        common = len(words & cand)
        if common and common / len(words) > score:
            best, score = st["nfx"], common / len(words)
    return best if score >= 0.99 else None


def enj_message(cell):
    """Texte complet du bulletin (bloc « Voir plus » s'il existe), sauts de ligne conservés."""
    block = re.search(r'id="fulltext[^"]*"[^>]*>(.*?)<a class="link-post', cell, re.S) or \
        re.search(r'id="resume[^"]*"[^>]*>(.*?)(?:<a class="link-post|</div>)', cell, re.S)
    raw = block.group(1) if block else cell
    raw = re.sub(r"\s*\n\s*", " ", raw)
    raw = re.sub(r"<br\s*/?>", "\n", raw)
    t = html.unescape(re.sub(r"<[^>]+>", "", raw)).replace("\u200b", "")
    t = "\n".join(re.sub(r"[ \t\xa0]+", " ", line).strip() for line in t.split("\n"))
    return re.sub(r"\n{3,}", "\n\n", t).strip()


def enj(stations, offline=None):
    """Bulletins de l'ENJ -> {slug: {"message", "publishedAt"}} (le plus récent par domaine)."""
    if offline:
        path = os.path.join(offline, "enj.html")
        if not os.path.exists(path):
            return {}
        page = open(path, encoding="utf-8").read()
    else:
        page = fetch(ENJ_URL, BROWSER_UA)
    paris = ZoneInfo("Europe/Paris")
    out = {}
    for row in re.findall(r"<tr>(.*?)</tr>", page.split('id="bulletinNeige"', 1)[-1], re.S):
        head = re.search(r"<strong>(.*?)</strong>\s*<br\s*/?>\s*(\d{2})/(\d{2})/(\d{4})\s+(\d{2}):(\d{2}):(\d{2})", row)
        if not head:
            continue
        name = text(head.group(1))
        if NOT_NORDIC.search(name):
            continue
        slug = enj_slug(name, stations)
        if not slug:
            print(f"[ENJ] domaine non reconnu : {name}", file=sys.stderr)
            continue
        d, m, y, hh, mm, ss = (int(x) for x in head.groups()[1:])
        at = dt.datetime(y, m, d, hh, mm, ss, tzinfo=paris).astimezone(dt.timezone.utc).isoformat()
        cells = row.split("</td>", 1)
        message = enj_message(cells[1]) if len(cells) > 1 else ""
        if slug not in out or at > out[slug]["publishedAt"]:
            out[slug] = {"message": message[:1500], "publishedAt": at, "enjName": name}
    return out


# ---------------------------------------------------------------- Suisse
def switzerland(offline=None):
    page = open(os.path.join(offline, "ch.html"), encoding="utf-8").read() if offline else fetch(CH_URL)
    result = {}
    for row in page.split('class="FilterGridTable--row"')[1:]:
        title = re.search(r'FilterGridTable--title"[^>]*>([^<]+)', row)
        if not title:
            continue
        name = html.unescape(title.group(1)).strip()
        info = re.search(r'FilterGridTable--info">([^<]+)', row)
        link = re.search(r'FilterGridTable--link" href="([^"?]+)', row)
        cells = [text(c) for c in re.findall(r'<td class="FilterGridTable--cell[^"]*">(.*?)</td>', row, re.S)]
        body = " · ".join(c for c in cells if c)
        km = re.findall(r"(\d+(?:[.,]\d+)?)\s*(?:/\s*(\d+(?:[.,]\d+)?)\s*)?km", body)
        snow = re.search(r"(\d+)\s*cm", body)
        result[name] = {
            "place": html.unescape(info.group(1)).strip() if info else "",
            "noSeason": "Pas de saison" in body,
            "summary": body[:400],
            "kmOpen": num(km[0][0]) if km else None,
            "kmTotal": num(km[0][1]) if km and km[0][1] else None,
            "snow": num(snow.group(1)) if snow else None,
            "url": "https://snow.myswitzerland.com" + link.group(1) if link else None,
        }
    return result


def explore(offline=None):
    """Autres massifs (consultation) : un échec ici ne touche pas les bulletins du Jura."""
    try:
        sites = france(slugs_of("explore.json", "sites"), offline)
    except Exception as exc:
        print(f"[FR autres massifs] relevé impossible : {exc}", file=sys.stderr)
        return
    data = {"source": "Nordic France", "france": sites, "fetchedAt": dt.datetime.now(dt.timezone.utc).replace(microsecond=0).isoformat()}
    with open(OUT_EXPLORE, "w", encoding="utf-8") as f:
        json.dump(data, f, ensure_ascii=False, indent=1)
    print(f"Autres massifs : {len(sites)} sites.")


def main():
    # --jura-only : ne relève que le Jura et la Suisse (relevés rapprochés) ; les autres massifs,
    # en consultation, sont relevés à part, moins souvent (ils prennent les trois quarts du temps).
    jura_only = "--jura-only" in sys.argv
    args = [a for a in sys.argv[1:] if a != "--jura-only"]
    offline = args[1] if len(args) > 1 and args[0] == "--offline" else None
    data = {"source": "Espace Nordique Jurassien · Nordic France · Suisse Tourisme", "france": {}, "suisse": {}}
    try:
        data["france"] = france(slugs_of("stations.json", "stations"), offline)
    except Exception as exc:
        print(f"[FR] relevé impossible : {exc}", file=sys.stderr)
    # Messages et dates de parution de l'ENJ (un échec laisse ceux de Nordic France).
    try:
        stations = [s for s in json.load(open(os.path.join(ROOT, "data", "stations.json"), encoding="utf-8"))["stations"] if s.get("nfx")]
        for slug, b in enj(stations, offline).items():
            site = data["france"].get(slug)
            if site is None or site.get("error"):
                continue
            if b["message"]:
                site["message"] = b["message"]
            site["publishedAt"] = b["publishedAt"]
            site["messageSource"] = "ENJ"
    except Exception as exc:
        print(f"[ENJ] relevé impossible : {exc}", file=sys.stderr)
    try:
        data["suisse"] = switzerland(offline)
    except Exception as exc:
        print(f"[CH] relevé impossible : {exc}", file=sys.stderr)
    if not data["france"] and not data["suisse"]:
        sys.exit("Aucune donnée : fichier existant conservé.")

    # fetchedAt enregistre l'heure de CE relevé réussi, à chaque exécution — y compris quand le
    # contenu est identique au précédent (hors saison, rien ne change d'un jour à l'autre). Avant,
    # le script n'écrivait (et donc ne publiait) rien dans ce cas, et la date affichée dans l'app
    # finissait par dater de plusieurs jours alors que les bulletins avaient bien été revérifiés
    # entre-temps — trompeur. On écrit désormais systématiquement, pour que « bulletins relevés
    # le... » reflète toujours la dernière vérification réussie, pas le dernier changement constaté.
    previous = None
    if os.path.exists(OUT):
        try:
            previous = json.load(open(OUT, encoding="utf-8"))
        except ValueError:
            previous = None
    unchanged = previous is not None and {k: v for k, v in previous.items() if k != "fetchedAt"} == data
    data["fetchedAt"] = dt.datetime.now(dt.timezone.utc).replace(microsecond=0).isoformat()
    os.makedirs(os.path.dirname(OUT), exist_ok=True)
    with open(OUT, "w", encoding="utf-8") as f:
        json.dump(data, f, ensure_ascii=False, indent=1)
    if not jura_only:
        explore(offline)
    if unchanged:
        print(f"Bulletins inchangés, date de relevé mise à jour : {len(data['france'])} sites FR, {len(data['suisse'])} sites CH.")
    else:
        print(f"Bulletins écrits : {len(data['france'])} sites FR, {len(data['suisse'])} sites CH.")


if __name__ == "__main__":
    main()
