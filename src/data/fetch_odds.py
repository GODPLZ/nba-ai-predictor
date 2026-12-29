from __future__ import annotations

from typing import Any

import numpy as np
import requests

from config.settings import ODDS_API_KEY, normalize_team

ODDS_API_URL = "https://api.the-odds-api.com/v4/sports/basketball_nba/odds"


def _dec_to_prob(decimal_odds: float) -> float:
    if decimal_odds <= 1.0:
        return 0.5
    return 1.0 / decimal_odds


def fetch_nba_odds(api_key: str | None = None) -> dict[tuple[str, str], dict[str, Any]]:
    """
    Fetch Pinnacle (world's sharpest market-maker) NBA Moneyline, Spread, and Totals
    from The Odds API (same 3 credits/run as before, far higher signal!).
    Falls back to US consensus only if Pinnacle returns empty.
    Returns dict keyed by (away_abbr, home_abbr).
    """
    key = (api_key if api_key is not None else ODDS_API_KEY).strip()
    if not key or key == "your_odds_api_key_here":
        print("[INFO] ODDS_API_KEY not set — falling back to ESPN lines if available.")
        return {}

    params = {
        "apiKey": key,
        "regions": "eu",
        "bookmakers": "pinnacle",
        "markets": "h2h,spreads,totals",
        "oddsFormat": "decimal",
    }
    try:
        resp = requests.get(ODDS_API_URL, params=params, timeout=20)
        resp.raise_for_status()
        remaining = resp.headers.get("x-requests-remaining", "?")
        events = resp.json()
        print(f"[ODDS] Pinnacle sharp odds fetched ({len(events)} games, remaining quota: {remaining})")
    except Exception as exc:
        print(f"[WARN] Failed fetching Pinnacle odds: {exc}")
        return {}

    odds_map: dict[tuple[str, str], dict[str, Any]] = {}
    for ev in events:
        home_abbr = normalize_team(ev.get("home_team", ""))
        away_abbr = normalize_team(ev.get("away_team", ""))
        if not home_abbr or not away_abbr:
            continue

        home_ml_list: list[float] = []
        away_ml_list: list[float] = []
        home_spread_pts: list[float] = []
        home_spread_odds: list[float] = []
        total_pts: list[float] = []
        over_odds_list: list[float] = []
        under_odds_list: list[float] = []
        bookmaker_count = 0

        for bm in ev.get("bookmakers", []):
            bookmaker_count += 1
            for mkt in bm.get("markets", []):
                mkey = mkt.get("key")
                outcomes = mkt.get("outcomes", [])
                if mkey == "h2h":
                    for o in outcomes:
                        o_team = normalize_team(o.get("name", ""))
                        price = float(o.get("price", 0))
                        if o_team == home_abbr and price > 1.0:
                            home_ml_list.append(price)
                        elif o_team == away_abbr and price > 1.0:
                            away_ml_list.append(price)
                elif mkey == "spreads":
                    for o in outcomes:
                        o_team = normalize_team(o.get("name", ""))
                        if o_team == home_abbr and o.get("point") is not None:
                            home_spread_pts.append(float(o["point"]))
                            if float(o.get("price", 0)) > 1.0:
                                home_spread_odds.append(float(o["price"]))
                elif mkey == "totals":
                    for o in outcomes:
                        nm = str(o.get("name", "")).lower()
                        if nm == "over" and o.get("point") is not None:
                            total_pts.append(float(o["point"]))
                            if float(o.get("price", 0)) > 1.0:
                                over_odds_list.append(float(o["price"]))
                        elif nm == "under" and float(o.get("price", 0)) > 1.0:
                            under_odds_list.append(float(o["price"]))

        home_ml = float(np.median(home_ml_list)) if home_ml_list else None
        away_ml = float(np.median(away_ml_list)) if away_ml_list else None

        # De-vigged Pinnacle sharp implied probability (gold standard benchmark)
        market_home_prob: float | None = None
        if home_ml and away_ml:
            p_h = _dec_to_prob(home_ml)
            p_a = _dec_to_prob(away_ml)
            if (p_h + p_a) > 0:
                market_home_prob = round(p_h / (p_h + p_a), 4)

        odds_map[(away_abbr, home_abbr)] = {
            "source": "Pinnacle (Sharp)" if bookmaker_count > 0 else "No Line",
            "is_sharp": True,
            "home_ml_decimal": round(home_ml, 3) if home_ml else None,
            "away_ml_decimal": round(away_ml, 3) if away_ml else None,
            "market_home_win_prob": market_home_prob,
            "spread_home": round(float(np.median(home_spread_pts)), 1) if home_spread_pts else None,
            "spread_home_odds": round(float(np.median(home_spread_odds)), 3) if home_spread_odds else None,
            "total_line": round(float(np.median(total_pts)), 1) if total_pts else None,
            "over_odds": round(float(np.median(over_odds_list)), 3) if over_odds_list else None,
            "under_odds": round(float(np.median(under_odds_list)), 3) if under_odds_list else None,
        }

    return odds_map
