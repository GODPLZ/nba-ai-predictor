from __future__ import annotations

from concurrent.futures import ThreadPoolExecutor, as_completed
from datetime import datetime, timedelta, timezone
from typing import Any

import pandas as pd
import requests

from config.settings import NBA_TEAMS, RAW_DIR, normalize_team
from src.data.fetch_nba import current_nba_season

ESPN_SCOREBOARD_URL = "https://site.api.espn.com/apis/site/v2/sports/basketball/nba/scoreboard"


def _fetch_one_date_quarters(date_str: str) -> list[dict[str, Any]]:
    """Fetch completed NBA 1Q-4Q linescores for one YYYYMMDD date."""
    rows: list[dict[str, Any]] = []
    try:
        resp = requests.get(ESPN_SCOREBOARD_URL, params={"dates": date_str}, timeout=12)
        resp.raise_for_status()
        data = resp.json()
    except Exception:
        return rows

    iso_date = f"{date_str[:4]}-{date_str[4:6]}-{date_str[6:8]}"
    for ev in data.get("events", []):
        season_type = ev.get("season", {}).get("type", 2)
        if season_type not in (2, 3):
            continue
        comp = (ev.get("competitions") or [{}])[0]
        if not comp.get("status", {}).get("type", {}).get("completed"):
            continue
        competitors = comp.get("competitors") or []
        home = next((c for c in competitors if c.get("homeAway") == "home"), None)
        away = next((c for c in competitors if c.get("homeAway") == "away"), None)
        if not home or not away:
            continue

        h_abbr = normalize_team(home["team"].get("abbreviation", ""))
        a_abbr = normalize_team(away["team"].get("abbreviation", ""))
        if h_abbr not in NBA_TEAMS or a_abbr not in NBA_TEAMS:
            continue

        h_ls = home.get("linescores") or []
        a_ls = away.get("linescores") or []
        if len(h_ls) < 4 or len(a_ls) < 4:
            continue

        try:
            hq = [float(h_ls[i].get("value", 0)) for i in range(4)]
            aq = [float(a_ls[i].get("value", 0)) for i in range(4)]
        except (TypeError, ValueError):
            continue

        if sum(hq) < 40 or sum(aq) < 40:
            continue

        rows.append(
            {
                "game_id": str(ev.get("id", "")),
                "game_date": iso_date,
                "home_team": h_abbr,
                "away_team": a_abbr,
                "h_q1": hq[0], "h_q2": hq[1], "h_q3": hq[2], "h_q4": hq[3],
                "a_q1": aq[0], "a_q2": aq[1], "a_q3": aq[2], "a_q4": aq[3],
            }
        )
    return rows


def fetch_quarter_linescores(lookback_days: int = 65) -> pd.DataFrame:
    """
    Fetch and incrementally cache NBA 1Q-4Q linescores for the active season.
    Concurrent requests complete in ~3-5 seconds on cold start and <1s when cached.
    """
    season = current_nba_season()
    cache_path = RAW_DIR / f"quarters_{season}.csv"

    existing_df = pd.DataFrame()
    cached_dates: set[str] = set()
    if cache_path.exists():
        try:
            existing_df = pd.read_csv(cache_path, dtype={"game_id": str})
            if not existing_df.empty:
                cached_dates = set(existing_df["game_date"].astype(str))
        except Exception:
            existing_df = pd.DataFrame()

    now_utc = datetime.now(timezone.utc).date()
    dates_to_fetch: list[str] = []
    for offset in range(1, lookback_days + 1):
        d = now_utc - timedelta(days=offset)
        iso = d.strftime("%Y-%m-%d")
        # Always refresh the last 2 days; skip older dates already in cache
        if offset <= 2 or iso not in cached_dates:
            dates_to_fetch.append(d.strftime("%Y%m%d"))

    new_rows: list[dict[str, Any]] = []
    if dates_to_fetch:
        with ThreadPoolExecutor(max_workers=10) as pool:
            futs = [pool.submit(_fetch_one_date_quarters, ds) for ds in dates_to_fetch]
            for f in as_completed(futs):
                new_rows.extend(f.result())

    if new_rows:
        new_df = pd.DataFrame(new_rows)
        combined = pd.concat([existing_df, new_df], ignore_index=True) if not existing_df.empty else new_df
        combined = combined.drop_duplicates(subset=["game_id"]).sort_values(["game_date", "game_id"]).reset_index(drop=True)
        combined.to_csv(cache_path, index=False)
        print(f"[QUARTERS] Loaded {len(combined)} games with 1Q-4Q linescores (+{len(new_rows)} fetched)")
        return combined

    if not existing_df.empty:
        print(f"[QUARTERS] Loaded {len(existing_df)} cached games with 1Q-4Q linescores")
        return existing_df

    return pd.DataFrame(
        columns=["game_id", "game_date", "home_team", "away_team",
                 "h_q1", "h_q2", "h_q3", "h_q4", "a_q1", "a_q2", "a_q3", "a_q4"]
    )
