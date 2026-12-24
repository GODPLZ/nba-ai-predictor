from __future__ import annotations

from datetime import datetime, timedelta, timezone
from typing import Any

import requests

from config.settings import normalize_team, team_full, team_ko

KST = timezone(timedelta(hours=9))
EST = timezone(timedelta(hours=-5))
ESPN_SCOREBOARD_URL = "https://site.api.espn.com/apis/site/v2/sports/basketball/nba/scoreboard"


def _parse_espn_odds(comp: dict[str, Any], home_abbr: str) -> dict[str, float | None]:
    """Extract fallback consensus spread & over/under if present on ESPN scoreboard."""
    odds_list = comp.get("odds") or []
    if not odds_list:
        return {"spread_home": None, "total_line": None, "source": None}

    item = odds_list[0]
    total_line = item.get("overUnder")
    spread_home: float | None = None

    # ESPN 'details' looks like "BOS -6.5" or "EVEN"
    details = str(item.get("details") or "").strip()
    if details.upper() == "EVEN":
        spread_home = 0.0
    elif details:
        parts = details.split()
        if len(parts) >= 2:
            fav_team = normalize_team(parts[0])
            try:
                val = float(parts[1])
                # val is usually negative for favorite, e.g. -6.5
                spread_home = val if fav_team == home_abbr else -val
            except ValueError:
                pass

    if spread_home is None and item.get("spread") is not None:
        try:
            # ESPN 'spread' is typically home spread directly
            spread_home = float(item["spread"])
        except (TypeError, ValueError):
            pass

    return {
        "spread_home": spread_home,
        "total_line": float(total_line) if total_line is not None else None,
        "source": item.get("provider", {}).get("name", "ESPN"),
    }


def fetch_scoreboard_by_date(us_date_str: str) -> list[dict[str, Any]]:
    """
    Fetch NBA games for a specific US Eastern date (YYYYMMDD).
    Returns normalized dicts with KST tip-off time, teams, status, scores, and fallback odds.
    """
    resp = requests.get(ESPN_SCOREBOARD_URL, params={"dates": us_date_str}, timeout=20)
    resp.raise_for_status()
    payload = resp.json()

    games: list[dict[str, Any]] = []
    for ev in payload.get("events", []):
        comp = (ev.get("competitions") or [{}])[0]
        competitors = comp.get("competitors") or []
        home = next((c for c in competitors if c.get("homeAway") == "home"), None)
        away = next((c for c in competitors if c.get("homeAway") == "away"), None)
        if not home or not away:
            continue

        home_abbr = normalize_team(home["team"].get("abbreviation", ""))
        away_abbr = normalize_team(away["team"].get("abbreviation", ""))

        iso_utc = ev.get("date", "")
        tipoff_kst = ""
        tipoff_utc = iso_utc
        try:
            dt_utc = datetime.fromisoformat(iso_utc.replace("Z", "+00:00"))
            dt_kst = dt_utc.astimezone(KST)
            tipoff_kst = dt_kst.strftime("%m/%d %H:%M KST")
        except Exception:
            pass

        status_type = comp.get("status", {}).get("type", {})
        state = status_type.get("state", "pre")  # pre, in, post
        completed = bool(status_type.get("completed", False))

        home_rec = next((r.get("summary", "") for r in home.get("records", []) if r.get("type") == "total"), "")
        away_rec = next((r.get("summary", "") for r in away.get("records", []) if r.get("type") == "total"), "")

        espn_odds = _parse_espn_odds(comp, home_abbr)

        games.append(
            {
                "game_key": f"{us_date_str}_{away_abbr}@{home_abbr}",
                "espn_id": str(ev.get("id", "")),
                "us_date": f"{us_date_str[:4]}-{us_date_str[4:6]}-{us_date_str[6:8]}",
                "tipoff_utc": tipoff_utc,
                "tipoff_kst": tipoff_kst,
                "home_team": home_abbr,
                "away_team": away_abbr,
                "home_name": team_full(home_abbr),
                "away_name": team_full(away_abbr),
                "home_ko": team_ko(home_abbr),
                "away_ko": team_ko(away_abbr),
                "home_record": home_rec,
                "away_record": away_rec,
                "state": state,
                "completed": completed,
                "home_score": int(home.get("score", 0)) if state in ("in", "post") else None,
                "away_score": int(away.get("score", 0)) if state in ("in", "post") else None,
                "espn_spread_home": espn_odds["spread_home"],
                "espn_total_line": espn_odds["total_line"],
                "espn_odds_source": espn_odds["source"],
            }
        )

    games.sort(key=lambda g: g["tipoff_utc"])
    return games


def fetch_upcoming_games(target_us_date: str | None = None) -> tuple[str, list[dict[str, Any]]]:
    """
    Fetch today's upcoming NBA slate.
    Note: NBA games scheduled for US date D tip off on KST morning of D+1.
    If no unstarted games remain on current US date, checks next US date.
    """
    if target_us_date:
        clean = target_us_date.replace("-", "")
        return f"{clean[:4]}-{clean[4:6]}-{clean[6:8]}", fetch_scoreboard_by_date(clean)

    now_est = datetime.now(timezone.utc).astimezone(EST)
    candidates = [
        now_est.strftime("%Y%m%d"),
        (now_est + timedelta(days=1)).strftime("%Y%m%d"),
    ]
    for d in candidates:
        games = fetch_scoreboard_by_date(d)
        upcoming = [g for g in games if not g["completed"]]
        if upcoming:
            return f"{d[:4]}-{d[4:6]}-{d[6:8]}", games

    # Fallback: return today's board even if completed or empty
    d = candidates[0]
    return f"{d[:4]}-{d[4:6]}-{d[6:8]}", fetch_scoreboard_by_date(d)
