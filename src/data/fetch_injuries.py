from __future__ import annotations

from datetime import datetime, timezone
import re
from typing import Any

import pandas as pd
import requests

from config.settings import normalize_team

ESPN_INJURIES_URL = "https://site.api.espn.com/apis/site/v2/sports/basketball/nba/injuries"

STATUS_PROBABILITY_OUT: dict[str, float] = {
    "OUT": 1.00,
    "SUSPENSION": 1.00,
    "DOUBTFUL": 0.75,
    "QUESTIONABLE": 0.35,
    "DAY-TO-DAY": 0.30,
    "PROBABLE": 0.10,
}


def _norm_name(name: str) -> str:
    return re.sub(r"[^a-z]", "", name.lower())


def fetch_injury_report(player_impact_df: pd.DataFrame | None = None) -> dict[str, dict[str, Any]]:
    """
    Fetch live NBA injury report from ESPN and compute estimated team missing-impact (points).
    Only fresh absences (played within last 14 days) carry full weight; long-term injured players
    are heavily discounted because their absence is already priced into rolling team stats & Elo.
    """
    impact_lookup: dict[tuple[str, str], tuple[float, float]] = {}
    name_only_lookup: dict[str, tuple[float, float]] = {}
    today_ts = pd.Timestamp(datetime.now(timezone.utc).date())

    if player_impact_df is not None and not player_impact_df.empty:
        for _, row in player_impact_df.iterrows():
            nm = _norm_name(str(row.get("PLAYER_NAME", "")))
            tm = normalize_team(str(row.get("TEAM_ABBREVIATION", "")))
            val = float(row.get("IMPACT_PTS", 0.5))

            # Freshness multiplier: 1.0 if played <= 10d ago, 0.5 if 11-21d ago, 0.15 if >21d ago
            freshness = 0.25
            lp = row.get("LAST_PLAYED")
            if pd.notna(lp) and str(lp).strip():
                try:
                    days_since = max(0, int((today_ts - pd.Timestamp(str(lp)[:10])).days))
                    if days_since <= 10:
                        freshness = 1.0
                    elif days_since <= 21:
                        freshness = 0.50
                    else:
                        freshness = 0.15
                except Exception:
                    freshness = 0.35

            if nm:
                impact_lookup[(tm, nm)] = (val, freshness)
                prev = name_only_lookup.get(nm)
                if prev is None or val > prev[0]:
                    name_only_lookup[nm] = (val, freshness)

    try:
        resp = requests.get(ESPN_INJURIES_URL, timeout=20)
        resp.raise_for_status()
        payload = resp.json()
    except Exception as exc:
        print(f"[WARN] Could not fetch ESPN injury report: {exc}")
        return {}

    team_injuries: dict[str, dict[str, Any]] = {}
    for team_block in payload.get("injuries", []):
        team_name = team_block.get("displayName", "")
        team_abbr = normalize_team(team_name)
        if not team_abbr:
            continue

        players_out: list[dict[str, Any]] = []
        total_penalty = 0.0

        for inj in team_block.get("injuries", []):
            athlete = inj.get("athlete", {})
            p_name = athlete.get("displayName", "Unknown")
            status_raw = str(inj.get("status", "")).strip()
            status_key = status_raw.upper()
            prob_out = STATUS_PROBABILITY_OUT.get(status_key, 0.25)

            nm = _norm_name(p_name)
            # If player has 0 games played this season (not in impact table), treat as long-term out (0.15 freshness)
            base_impact, freshness = impact_lookup.get(
                (team_abbr, nm),
                name_only_lookup.get(nm, (0.6, 0.15)),
            )
            weighted_impact = round(base_impact * prob_out * freshness, 2)
            total_penalty += weighted_impact

            short_comment = str(inj.get("shortComment") or "").strip()
            players_out.append(
                {
                    "name": p_name,
                    "status": status_raw or "Unknown",
                    "base_impact": round(base_impact, 2),
                    "freshness": freshness,
                    "weighted_impact": weighted_impact,
                    "note": short_comment[:120],
                }
            )

        capped_penalty = round(min(total_penalty, 7.5), 2)
        players_out.sort(key=lambda x: x["weighted_impact"], reverse=True)
        team_injuries[team_abbr] = {
            "penalty_pts": capped_penalty,
            "players": players_out,
        }

    return team_injuries
