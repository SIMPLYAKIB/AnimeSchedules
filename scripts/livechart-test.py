import datetime as dt
import json
import os
import re
import time
import urllib.parse
import xml.etree.ElementTree as ET
from email.utils import parsedate_to_datetime
from pathlib import Path

import requests
from bs4 import BeautifulSoup

OUTPUT_DIR = Path("datav2")
MONTHS_BACK = int(os.environ.get("MONTHS_BACK", "3"))
FLARESOLVERR_URL = os.environ.get("FLARESOLVERR_URL", "http://127.0.0.1:8191/v1")
ANILIST_GQL_URL = "https://graphql.anilist.co"
BASE_URL = "https://www.livechart.me"

HEADERS = {
    "Accept": "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
    "Accept-Language": "en-US,en;q=0.9",
    "Referer": f"{BASE_URL}/",
}


def now_unix() -> int:
    return int(time.time())


def cutoff_unix(months_back: int) -> int:
    return now_unix() - (months_back * 30 * 24 * 60 * 60)


def is_cloudflare_block(status: int, html: str) -> bool:
    if status in (403, 429, 503):
        return True
    lower = (html or "").lower()
    markers = (
        "just a moment...",
        "cf-browser-verification",
        "challenge-platform",
        "__cf_chl_",
        "attention required! | cloudflare",
        "enable javascript and cookies to continue",
    )
    return any(m in lower for m in markers)


def fetch_with_curl_cffi(url: str) -> tuple[bool, int, str, str]:
    try:
        from curl_cffi import requests as cffi_requests

        resp = cffi_requests.get(
            url,
            headers=HEADERS,
            impersonate="chrome124",
            timeout=25,
            allow_redirects=True,
        )
        html = resp.text or ""
        ok = resp.status_code == 200 and not is_cloudflare_block(resp.status_code, html)
        return ok, resp.status_code, html, ""
    except Exception as exc:
        return False, 0, "", str(exc)


def fetch_with_flaresolverr(url: str) -> tuple[bool, int, str, str]:
    try:
        payload = {
            "cmd": "request.get",
            "url": url,
            "maxTimeout": 60000,
        }
        resp = requests.post(FLARESOLVERR_URL, json=payload, timeout=70)
        data = resp.json()
        if data.get("status") != "ok":
            return False, resp.status_code, "", data.get("message", "FlareSolverr failed")
        solution = data.get("solution") or {}
        status = int(solution.get("status") or 200)
        html = solution.get("response") or ""
        ok = status == 200 and not is_cloudflare_block(status, html)
        return ok, status, html, ""
    except Exception as exc:
        return False, 0, "", str(exc)


def fetch_with_patchright(url: str) -> tuple[bool, int, str, str]:
    try:
        from patchright.sync_api import sync_playwright

        with sync_playwright() as p:
            browser = p.chromium.launch(
                headless=False,
                args=["--no-sandbox", "--disable-dev-shm-usage"],
            )
            context = browser.new_context(
                locale="en-US",
                viewport={"width": 1366, "height": 900},
            )
            page = context.new_page()
            response = page.goto(url, wait_until="domcontentloaded", timeout=45000)
            status = response.status if response else 0
            # Give Cloudflare Turnstile/JS challenge time to clear if present.
            for _ in range(8):
                html = page.content() or ""
                if not is_cloudflare_block(status, html) and len(html) > 500:
                    browser.close()
                    return True, status or 200, html, ""
                page.wait_for_timeout(2000)
                status = 200
            html = page.content() or ""
            browser.close()
            ok = not is_cloudflare_block(status, html) and len(html) > 500
            return ok, status, html, "" if ok else "Still blocked after wait"
    except Exception as exc:
        return False, 0, "", str(exc)


def fetch_page(url: str, report_entry: dict) -> str | None:
    attempts = []
    solvers = [
        ("curl_cffi", fetch_with_curl_cffi),
        ("flaresolverr", fetch_with_flaresolverr),
        ("patchright", fetch_with_patchright),
    ]
    for name, fn in solvers:
        ok, status, html, err = fn(url)
        attempts.append({
            "solver": name,
            "ok": ok,
            "status": status,
            "htmlLength": len(html),
            "error": err or None,
        })
        if ok:
            report_entry["solver"] = name
            report_entry["status"] = status
            report_entry["htmlLength"] = len(html)
            report_entry["attempts"] = attempts
            return html
    report_entry["solver"] = None
    report_entry["attempts"] = attempts
    return None


def parse_timestamp(raw: str | int | None) -> int | None:
    if raw is None:
        return None
    s = str(raw).strip()
    if not s:
        return None
    if s.isdigit():
        num = int(s)
        return num // 1000 if num > 10**12 else num
    try:
        iso = s.replace("Z", "+00:00")
        return int(dt.datetime.fromisoformat(iso).timestamp())
    except Exception:
        pass
    try:
        return int(parsedate_to_datetime(s).timestamp())
    except Exception:
        return None


def parse_episode_number(text: str | None) -> int | None:
    if not text:
        return None
    # Match "EP13", "Episode 13", "EP23–24" (uses first episode), or RSS "#1225"
    match = re.search(r"\b(?:ep(?:isode)?\.?\s*#?\s*)(\d+)\b", text, re.IGNORECASE)
    if match:
        return int(match.group(1))
    hash_match = re.search(r"(?:^|\s)#(\d+)(?:\b|$)", text)
    if hash_match:
        return int(hash_match.group(1))
    return None


def detect_air_types(text: str | None) -> list[str]:
    lower = (text or "").lower()
    has_dub = bool(re.search(r"\b(english\s+dub|dubbed|dub)\b", lower))
    has_sub = bool(re.search(r"\b(subtitled|sub)\b", lower))
    if has_dub and has_sub:
        return ["sub", "dub"]
    if has_dub:
        return ["dub"]
    return ["sub"]


def extract_external_ids(container) -> tuple[int | None, int | None]:
    anilist_id = None
    mal_id = None
    for a in container.select("a[href]"):
        href = a.get("href", "")
        if anilist_id is None:
            m = re.search(r"anilist\.co/anime/(\d+)", href)
            if m:
                anilist_id = int(m.group(1))
        if mal_id is None:
            m = re.search(r"myanimelist\.net/anime/(\d+)", href)
            if m:
                mal_id = int(m.group(1))
    return anilist_id, mal_id


def parse_timetable_block(block, inherited_ts: int | None, source_url: str) -> list[dict]:
    link = block.select_one("a.lc-timetable-anime-block__title, a[href*='/anime/']")
    if not link:
        return []
    href = link.get("href", "")
    id_attr = block.get("data-anime-item-id")
    id_match = re.search(r"/anime/(\d+)", href)
    lc_id = int(id_attr) if (id_attr and str(id_attr).isdigit()) else (int(id_match.group(1)) if id_match else None)

    title = (
        link.get_text(" ", strip=True)
        or block.get("data-anime-item-english-title")
        or block.get("data-anime-item-romanized-native-title")
        or ""
    ).strip()
    if not title:
        return []

    ts = inherited_ts
    if ts is None:
        time_el = block.select_one("time[datetime], [data-timestamp], [data-airing-at]")
        if time_el:
            ts = parse_timestamp(
                time_el.get("datetime")
                or time_el.get("data-timestamp")
                or time_el.get("data-airing-at")
            )

    label_el = block.select_one(".lc-timetable-anime-block__label")
    label_text = label_el.get_text(" ", strip=True) if label_el else block.get_text(" ", strip=True)
    ep = parse_episode_number(label_text)
    air_types = detect_air_types(label_text)
    anilist_id, mal_id = extract_external_ids(block)

    results = []
    for air_type in air_types:
        results.append({
            "livechartId": lc_id,
            "title": title,
            "url": urllib.parse.urljoin(BASE_URL, href),
            "episode": ep,
            "airingAt": ts,
            "airType": air_type,
            "label": label_text,
            "anilistId": anilist_id,
            "malId": mal_id,
            "source": source_url,
        })
    return results


def parse_timetable_html(html: str, source_url: str) -> list[dict]:
    soup = BeautifulSoup(html, "lxml")
    entries = []

    # Real LiveChart timetable places data-timestamp on the parent timeslot container.
    timeslots = soup.select("[data-timetable-day-target='timeslot']")
    if timeslots:
        for slot in timeslots:
            slot_ts = parse_timestamp(slot.get("data-timestamp"))
            if slot_ts is None:
                time_el = slot.select_one("time[datetime], time[data-timestamp]")
                if time_el:
                    slot_ts = parse_timestamp(time_el.get("datetime") or time_el.get("data-timestamp"))
            for block in slot.select(".lc-timetable-anime-block"):
                entries.extend(parse_timetable_block(block, slot_ts, source_url))
        return entries

    # Fallback if layout omits the timeslot wrapper.
    for block in soup.select(".lc-timetable-anime-block, [data-schedule-anime-id], .timetable-anime-block"):
        parent_ts = None
        parent_slot = block.find_parent(attrs={"data-timestamp": True})
        if parent_slot:
            parent_ts = parse_timestamp(parent_slot.get("data-timestamp"))
        entries.extend(parse_timetable_block(block, parent_ts, source_url))
    return entries


def parse_season_html(html: str, source_url: str) -> list[dict]:
    soup = BeautifulSoup(html, "lxml")
    entries = []
    cards = soup.select("article.lc-anime-details-card, article[data-anime-id], article.anime, .anime-card")
    for card in cards:
        link = card.select_one("a.lc-anime-details-card__title, h3.main-title a, a[href*='/anime/']")
        if not link:
            continue
        href = link.get("href", "")
        id_attr = card.get("data-anime-id") or card.get("data-anime-item-id")
        id_match = re.search(r"/anime/(\d+)", href)
        lc_id = int(id_attr) if (id_attr and str(id_attr).isdigit()) else (int(id_match.group(1)) if id_match else None)

        title = (
            link.get_text(" ", strip=True)
            or card.get("data-anime-item-english-title")
            or card.get("data-anime-item-romanized-native-title")
            or ""
        ).strip()
        if not title:
            continue

        # Prefer upcoming episode countdown timestamp; fall back to season premiere timestamp.
        ts = None
        ep = None
        label_text = ""
        countdown_el = card.select_one("time[data-timestamp]")
        if countdown_el:
            ts = parse_timestamp(countdown_el.get("data-timestamp"))
            parent_a = countdown_el.find_parent("a")
            if parent_a:
                label_text = parent_a.get_text(" ", strip=True)
                ep = parse_episode_number(label_text)

        if ts is None:
            premiere_val = card.get("data-anime-item-premiere-value")
            if premiere_val:
                ts = parse_timestamp(premiere_val)
                if ep is None:
                    ep = 1

        air_types = detect_air_types(label_text)
        anilist_id, mal_id = extract_external_ids(card)

        for air_type in air_types:
            entries.append({
                "livechartId": lc_id,
                "title": title,
                "url": urllib.parse.urljoin(BASE_URL, href),
                "episode": ep,
                "airingAt": ts,
                "airType": air_type,
                "label": label_text or None,
                "anilistId": anilist_id,
                "malId": mal_id,
                "source": source_url,
            })
    return entries


def parse_rss_xml(xml_text: str, source_url: str) -> list[dict]:
    entries = []
    candidate = xml_text.strip()
    try:
        root = ET.fromstring(candidate)
    except ET.ParseError:
        # Browser solvers (FlareSolverr / Patchright) sometimes wrap XML feeds in HTML/<pre>.
        soup = BeautifulSoup(candidate, "html.parser")
        pre = soup.find("pre")
        if pre:
            candidate = pre.get_text()
        rss_match = re.search(r"<rss[\s\S]*</rss>", candidate, re.IGNORECASE)
        if rss_match:
            candidate = rss_match.group(0)
        try:
            root = ET.fromstring(candidate)
        except ET.ParseError:
            return entries

    for item in root.findall(".//item"):
        raw_title = (item.findtext("title") or "").strip()
        link = (item.findtext("link") or "").strip()
        pub_date = (item.findtext("pubDate") or "").strip()
        description = (item.findtext("description") or "").strip()

        id_match = re.search(r"/anime/(\d+)", link)
        lc_id = int(id_match.group(1)) if id_match else None

        # LiveChart RSS titles look like "Meitantei Conan #1225" or "Show Title EP 5"
        ep = parse_episode_number(raw_title) or parse_episode_number(description)
        clean_title = re.sub(
            r"\s*(?:[-–]?\s*(?:ep(?:isode)?\.?\s*#?\s*\d+)|#\d+).*$",
            "",
            raw_title,
            flags=re.IGNORECASE,
        ).strip() or raw_title

        for air_type in detect_air_types(f"{raw_title} {description}"):
            entries.append({
                "livechartId": lc_id,
                "title": clean_title,
                "url": link,
                "episode": ep,
                "airingAt": parse_timestamp(pub_date),
                "airType": air_type,
                "label": raw_title,
                "anilistId": None,
                "malId": None,
                "source": source_url,
            })
    return entries


def season_slugs_for_range(months_back: int) -> list[str]:
    """Return LiveChart season slugs covering `months_back` ago through the upcoming season."""
    today = dt.datetime.now(dt.timezone.utc).date()
    seasons = ("winter", "spring", "summer", "fall")

    def to_season(d: dt.date) -> tuple[int, int]:
        return d.year, (d.month - 1) // 3

    start_date = today - dt.timedelta(days=months_back * 31)
    end_date = today + dt.timedelta(days=45)

    sy, si = to_season(start_date)
    ey, ei = to_season(end_date)

    slugs = []
    y, i = sy, si
    while (y, i) <= (ey, ei):
        slugs.append(f"{seasons[i]}-{y}")
        i += 1
        if i >= 4:
            i = 0
            y += 1
    return slugs


def resolve_anilist_id_by_title(title: str, cache: dict[str, int | None]) -> int | None:
    key = title.strip().lower()
    if key in cache:
        return cache[key]
    query = """
    query($search: String) {
      Media(search: $search, type: ANIME) {
        id
      }
    }
    """
    try:
        resp = requests.post(
            ANILIST_GQL_URL,
            json={"query": query, "variables": {"search": title}},
            timeout=15,
        )
        if resp.status_code == 429:
            wait = int(resp.headers.get("Retry-After", "30")) + 1
            time.sleep(min(wait, 60))
            resp = requests.post(
                ANILIST_GQL_URL,
                json={"query": query, "variables": {"search": title}},
                timeout=15,
            )
        if resp.ok:
            media = (resp.json().get("data") or {}).get("Media")
            aid = int(media["id"]) if media and media.get("id") else None
            cache[key] = aid
            time.sleep(0.7)  # Stay well under AniList 90 req/min limit.
            return aid
    except Exception:
        pass
    cache[key] = None
    return None


def resolve_anilist_id_by_mal(mal_id: int, cache: dict[int, int | None]) -> int | None:
    if mal_id in cache:
        return cache[mal_id]
    query = """
    query($idMal: Int) {
      Media(idMal: $idMal, type: ANIME) {
        id
      }
    }
    """
    try:
        resp = requests.post(
            ANILIST_GQL_URL,
            json={"query": query, "variables": {"idMal": mal_id}},
            timeout=15,
        )
        if resp.status_code == 429:
            wait = int(resp.headers.get("Retry-After", "30")) + 1
            time.sleep(min(wait, 60))
            resp = requests.post(
                ANILIST_GQL_URL,
                json={"query": query, "variables": {"idMal": mal_id}},
                timeout=15,
            )
        if resp.ok:
            media = (resp.json().get("data") or {}).get("Media")
            aid = int(media["id"]) if media and media.get("id") else None
            cache[mal_id] = aid
            time.sleep(0.7)
            return aid
    except Exception:
        pass
    cache[mal_id] = None
    return None


def main() -> None:
    OUTPUT_DIR.mkdir(parents=True, exist_ok=True)
    min_ts = cutoff_unix(MONTHS_BACK)
    slugs = season_slugs_for_range(MONTHS_BACK)

    # Fetch season pages first so direct livechartId -> AniList/MAL mappings are ready
    # before timetable and RSS entries are processed. Avoid duplicate /schedule fetch
    # since /timetable redirects directly to /schedule?layout=timetable.
    targets = []
    for slug in slugs:
        targets.append({"url": f"{BASE_URL}/{slug}/tv", "kind": "season"})
    targets.extend([
        {"url": f"{BASE_URL}/schedule?layout=timetable", "kind": "timetable"},
        {"url": f"{BASE_URL}/feeds/episodes", "kind": "rss"},
    ])

    report = {
        "generatedAt": dt.datetime.now(dt.timezone.utc).isoformat(),
        "monthsBack": MONTHS_BACK,
        "cutoffIso": dt.datetime.fromtimestamp(min_ts, dt.timezone.utc).isoformat(),
        "seasonSlugs": slugs,
        "pages": [],
        "summary": {},
    }

    all_entries = []
    lc_id_to_anilist: dict[int, int] = {}
    lc_id_to_mal: dict[int, int] = {}

    for target in targets:
        url = target["url"]
        kind = target["kind"]
        entry_report = {"url": url, "kind": kind, "parsedCount": 0}
        print(f"[LiveChart] Fetching ({kind}): {url}")
        content = fetch_page(url, entry_report)
        if content:
            if kind == "rss":
                parsed = parse_rss_xml(content, url)
            elif kind == "timetable":
                parsed = parse_timetable_html(content, url)
            else:
                parsed = parse_season_html(content, url)
            entry_report["parsedCount"] = len(parsed)
            print(f"  -> OK via {entry_report['solver']} ({len(parsed)} entries)")
            for item in parsed:
                lc_id = item.get("livechartId")
                if lc_id is not None:
                    if item.get("anilistId") is not None:
                        lc_id_to_anilist[lc_id] = item["anilistId"]
                    if item.get("malId") is not None:
                        lc_id_to_mal[lc_id] = item["malId"]
            all_entries.extend(parsed)
        else:
            print("  -> FAILED on all solvers")
        report["pages"].append(entry_report)
        time.sleep(1.0)

    # Share direct ID mappings learned from season pages with timetable and RSS entries.
    direct_mapped_count = 0
    for item in all_entries:
        lc_id = item.get("livechartId")
        if lc_id is not None:
            if item.get("anilistId") is None and lc_id in lc_id_to_anilist:
                item["anilistId"] = lc_id_to_anilist[lc_id]
                direct_mapped_count += 1
            if item.get("malId") is None and lc_id in lc_id_to_mal:
                item["malId"] = lc_id_to_mal[lc_id]

    # Filter to entries from `months_back` ago onward (keep entries missing airingAt in raw output only).
    deduped = {}
    for item in all_entries:
        ts = item.get("airingAt")
        if ts is not None and ts < min_ts:
            continue
        key = (item.get("livechartId") or item["title"].lower(), item.get("episode"), ts, item.get("airType"))
        if key not in deduped:
            deduped[key] = item

    raw_list = sorted(
        deduped.values(),
        key=lambda x: (x["airingAt"] is None, x["airingAt"] or 0, x["title"].lower()),
    )

    # Resolve AniList IDs (direct link / season map first, then MAL ID, then GraphQL title search).
    mal_cache: dict[int, int | None] = {}
    title_cache: dict[str, int | None] = {}
    resolved_count = 0
    sub_map: dict[int, list[dict]] = {}
    dub_map: dict[int, list[dict]] = {}

    mal_lookups = 0
    unique_titles_resolved = 0
    MAX_TITLE_LOOKUPS = 200
    for item in raw_list:
        aid = item.get("anilistId")
        if aid is None and item.get("malId") is not None and mal_lookups < MAX_TITLE_LOOKUPS:
            mid = item["malId"]
            if mid not in mal_cache:
                mal_lookups += 1
            aid = resolve_anilist_id_by_mal(mid, mal_cache)
            if aid is not None:
                item["anilistId"] = aid
        if aid is None and unique_titles_resolved < MAX_TITLE_LOOKUPS:
            key = item["title"].strip().lower()
            if key not in title_cache:
                unique_titles_resolved += 1
            aid = resolve_anilist_id_by_title(item["title"], title_cache)
            if aid is not None:
                item["anilistId"] = aid
        if aid is None or item.get("airingAt") is None:
            continue
        resolved_count += 1
        node = {
            "episode": item["episode"] if item["episode"] is not None else 1,
            "airingAt": item["airingAt"],
        }
        target_map = dub_map if item["airType"] == "dub" else sub_map
        existing = target_map.setdefault(aid, [])
        if not any(n["episode"] == node["episode"] and n["airingAt"] == node["airingAt"] for n in existing):
            existing.append(node)

    updated_at = now_unix()
    sub_out = [
        {"id": aid, "schedule": {"sub": sorted(eps, key=lambda n: (n["airingAt"], n["episode"]))}}
        for aid, eps in sorted(sub_map.items())
    ]
    dub_out = [
        {"id": aid, "schedule": {"dub": sorted(eps, key=lambda n: (n["airingAt"], n["episode"]))}}
        for aid, eps in sorted(dub_map.items())
    ]
    all_ids = sorted(set(sub_map.keys()) | set(dub_map.keys()))
    all_out = [
        {
            "id": aid,
            "schedule": {
                "sub": sorted(sub_map[aid], key=lambda n: (n["airingAt"], n["episode"])) if aid in sub_map else None,
                "dub": sorted(dub_map[aid], key=lambda n: (n["airingAt"], n["episode"])) if aid in dub_map else None,
            },
        }
        for aid in all_ids
    ]

    report["summary"] = {
        "totalParsedEntries": len(all_entries),
        "dedupedEntriesSinceCutoff": len(raw_list),
        "directAnilistIdsInSeasonMap": len(lc_id_to_anilist),
        "directMalIdsInSeasonMap": len(lc_id_to_mal),
        "entriesBackfilledFromSeasonMap": direct_mapped_count,
        "resolvedWithTimestamp": resolved_count,
        "subAnimeCount": len(sub_out),
        "dubAnimeCount": len(dub_out),
        "allAnimeCount": len(all_out),
        "malLookupsPerformed": mal_lookups,
        "titleLookupsPerformed": unique_titles_resolved,
        "pagesSucceeded": sum(1 for p in report["pages"] if p.get("solver")),
        "pagesTotal": len(report["pages"]),
    }

    (OUTPUT_DIR / "livechart-raw.json").write_text(json.dumps(raw_list, indent=2), encoding="utf-8")
    (OUTPUT_DIR / "sub.json").write_text(json.dumps([*sub_out, {"lastUpdated": updated_at}], indent=2), encoding="utf-8")
    (OUTPUT_DIR / "dub.json").write_text(json.dumps([*dub_out, {"lastUpdated": updated_at}], indent=2), encoding="utf-8")
    (OUTPUT_DIR / "all.json").write_text(json.dumps([*all_out, {"lastUpdated": updated_at}], indent=2), encoding="utf-8")
    (OUTPUT_DIR / "report.json").write_text(json.dumps(report, indent=2), encoding="utf-8")

    print("[LiveChart] Summary:", json.dumps(report["summary"], indent=2))


if __name__ == "__main__":
    main()
