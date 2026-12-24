from __future__ import annotations

from datetime import datetime, timedelta, timezone
from io import StringIO
from typing import Iterable

import numpy as np
import pandas as pd
import requests

from config.settings import NBA_TEAMS, RAW_DIR, TRAINING_SEASONS, normalize_team

HOOPR_TEAM_BOX_URL = (
    "https://github.com/sportsdataverse/sportsdataverse-data/releases/download/"
    "espn_nba_team_boxscores/team_box_{end_year}.csv"
)
HOOPR_PLAYER_BOX_URL = (
    "https://github.com/sportsdataverse/sportsdataverse-data/releases/download/"
    "espn_nba_player_boxscores/player_box_{end_year}.csv"
)
ESPN_SCOREBOARD_URL = "https://site.api.espn.com/apis/site/v2/sports/basketball/nba/scoreboard"
ESPN_SUMMARY_URL = "https://site.api.espn.com/apis/site/v2/sports/basketball/nba/summary"


def season_to_end_year(season: str) -> int:
    """Convert '2026-27' -> 2027."""
    start_year = int(season.split("-")[0])
    return start_year + 1


def current_nba_season(now: datetime | None = None) -> str:
    """Return active NBA season label like '2026-27' (NBA season starts in Oct)."""
    now = now or datetime.now()
    start_year = now.year if now.month >= 10 else now.year - 1
    return f"{start_year}-{str(start_year + 1)[-2:]}"


def _download_hoopr_team_box(season: str) -> pd.DataFrame:
    end_year = season_to_end_year(season)
    url = HOOPR_TEAM_BOX_URL.format(end_year=end_year)
    resp = requests.get(url, timeout=45)
    resp.raise_for_status()
    raw = pd.read_csv(StringIO(resp.text), low_memory=False)
    if raw.empty:
        return pd.DataFrame()

    # Keep Regular Season (2) and Playoffs (3); drop Preseason (1) / All-Star
    if "season_type" in raw.columns:
        raw = raw[raw["season_type"].isin([2, 3])].copy()

    tov_col = "total_turnovers" if "total_turnovers" in raw.columns else "turnovers"

    df = pd.DataFrame(
        {
            "GAME_ID": raw["game_id"].astype(str),
            "GAME_DATE": pd.to_datetime(raw["game_date"]).dt.strftime("%Y-%m-%d"),
            "SEASON": season,
            "SEASON_TYPE": np.where(raw["season_type"] == 3, "Playoffs", "Regular Season"),
            "TEAM_ABBREVIATION": raw["team_abbreviation"].astype(str).map(normalize_team),
            "IS_HOME": raw["team_home_away"].astype(str).str.lower() == "home",
            "PTS": pd.to_numeric(raw["team_score"], errors="coerce"),
            "FGM": pd.to_numeric(raw["field_goals_made"], errors="coerce"),
            "FGA": pd.to_numeric(raw["field_goals_attempted"], errors="coerce"),
            "FG3M": pd.to_numeric(raw["three_point_field_goals_made"], errors="coerce"),
            "FG3A": pd.to_numeric(raw["three_point_field_goals_attempted"], errors="coerce"),
            "FTM": pd.to_numeric(raw["free_throws_made"], errors="coerce"),
            "FTA": pd.to_numeric(raw["free_throws_attempted"], errors="coerce"),
            "OREB": pd.to_numeric(raw["offensive_rebounds"], errors="coerce"),
            "DREB": pd.to_numeric(raw["defensive_rebounds"], errors="coerce"),
            "REB": pd.to_numeric(raw["total_rebounds"], errors="coerce"),
            "AST": pd.to_numeric(raw["assists"], errors="coerce"),
            "STL": pd.to_numeric(raw["steals"], errors="coerce"),
            "BLK": pd.to_numeric(raw["blocks"], errors="coerce"),
            "TOV": pd.to_numeric(raw[tov_col], errors="coerce"),
            "PF": pd.to_numeric(raw["fouls"], errors="coerce"),
            "SC_POSS": pd.to_numeric(raw["sc_poss"], errors="coerce") if "sc_poss" in raw.columns else np.nan,
        }
    )

    df = df[df["TEAM_ABBREVIATION"].isin(NBA_TEAMS.keys())]
    df = df.dropna(subset=["PTS", "FGA"])
    df = df.drop_duplicates(subset=["GAME_ID", "TEAM_ABBREVIATION"])
    return df


def _parse_stat_pair(val: str) -> tuple[float, float]:
    """Parse ESPN boxscore string like '41-85' -> (41.0, 85.0)."""
    try:
        a, b = str(val).split("-")
        return float(a), float(b)
    except Exception:
        return 0.0, 0.0


def _fetch_recent_espn_boxscores(existing_game_ids: set[str], season: str, days_back: int = 2) -> pd.DataFrame:
    """
    Fill any brand-new completed NBA games from the last 1-2 days that have not yet
    landed in the nightly hoopR release, using ESPN's live summary API.
    """
    rows: list[dict] = []
    now_utc = datetime.now(timezone.utc)
    for offset in range(0, days_back + 1):
        d_str = (now_utc - timedelta(days=offset)).strftime("%Y%m%d")
        try:
            sb = requests.get(ESPN_SCOREBOARD_URL, params={"dates": d_str}, timeout=15).json()
        except Exception:
            continue

        for ev in sb.get("events", []):
            gid = str(ev.get("id", ""))
            if not gid or gid in existing_game_ids:
                continue
            comp = (ev.get("competitions") or [{}])[0]
            if not comp.get("status", {}).get("type", {}).get("completed"):
                continue

            season_type_id = ev.get("season", {}).get("type", 2)
            if season_type_id not in (2, 3):
                continue

            competitors = comp.get("competitors", [])
            home_c = next((c for c in competitors if c.get("homeAway") == "home"), None)
            away_c = next((c for c in competitors if c.get("homeAway") == "away"), None)
            if not home_c or not away_c:
                continue

            # Fetch detailed boxscore from ESPN summary
            try:
                summary = requests.get(ESPN_SUMMARY_URL, params={"event": gid}, timeout=15).json()
            except Exception:
                continue

            box_teams = summary.get("boxscore", {}).get("teams", [])
            stats_by_abbr: dict[str, dict[str, str]] = {}
            for bt in box_teams:
                abbr = normalize_team(bt.get("team", {}).get("abbreviation", ""))
                smap = {s.get("name", ""): s.get("displayValue", "") for s in bt.get("statistics", [])}
                stats_by_abbr[abbr] = smap

            g_date = f"{d_str[:4]}-{d_str[4:6]}-{d_str[6:8]}"
            for c_obj, is_home in ((home_c, True), (away_c, False)):
                abbr = normalize_team(c_obj["team"].get("abbreviation", ""))
                if abbr not in NBA_TEAMS:
                    continue
                smap = stats_by_abbr.get(abbr, {})
                fgm, fga = _parse_stat_pair(smap.get("fieldGoalsMade-fieldGoalsAttempted", "0-0"))
                fg3m, fg3a = _parse_stat_pair(smap.get("threePointFieldGoalsMade-threePointFieldGoalsAttempted", "0-0"))
                ftm, fta = _parse_stat_pair(smap.get("freeThrowsMade-freeThrowsAttempted", "0-0"))
                oreb = float(smap.get("offensiveRebounds", 0) or 0)
                dreb = float(smap.get("defensiveRebounds", 0) or 0)
                reb = float(smap.get("totalRebounds", oreb + dreb) or (oreb + dreb))
                ast = float(smap.get("assists", 0) or 0)
                stl = float(smap.get("steals", 0) or 0)
                blk = float(smap.get("blocks", 0) or 0)
                tov = float(smap.get("totalTurnovers", smap.get("turnovers", 0)) or 0)
                pf = float(smap.get("fouls", 0) or 0)
                pts = float(c_obj.get("score", 0) or 0)
                if fga <= 0 or pts <= 0:
                    continue
                rows.append(
                    {
                        "GAME_ID": gid,
                        "GAME_DATE": g_date,
                        "SEASON": season,
                        "SEASON_TYPE": "Playoffs" if season_type_id == 3 else "Regular Season",
                        "TEAM_ABBREVIATION": abbr,
                        "IS_HOME": is_home,
                        "PTS": pts,
                        "FGM": fgm,
                        "FGA": fga,
                        "FG3M": fg3m,
                        "FG3A": fg3a,
                        "FTM": ftm,
                        "FTA": fta,
                        "OREB": oreb,
                        "DREB": dreb,
                        "REB": reb,
                        "AST": ast,
                        "STL": stl,
                        "BLK": blk,
                        "TOV": tov,
                        "PF": pf,
                        "SC_POSS": np.nan,
                    }
                )

    return pd.DataFrame(rows)


def fetch_season_gamelogs(
    season: str,
    force_refresh: bool = False,
) -> pd.DataFrame:
    """Fetch and cache one NBA season of team game logs (2 rows per game)."""
    cache_path = RAW_DIR / f"gamelogs_{season}.csv"
    if cache_path.exists() and not force_refresh:
        cached = pd.read_csv(cache_path, dtype={"GAME_ID": str})
        if not cached.empty:
            return cached

    try:
        df = _download_hoopr_team_box(season)
    except Exception as exc:
        print(f"[WARN] Could not download hoopR season {season}: {exc}")
        if cache_path.exists():
            return pd.read_csv(cache_path, dtype={"GAME_ID": str})
        return pd.DataFrame()

    # For active season, patch any ultra-recent completed games from ESPN live summary
    if season == current_nba_season():
        existing_ids = set(df["GAME_ID"].astype(str)) if not df.empty else set()
        recent = _fetch_recent_espn_boxscores(existing_ids, season=season, days_back=2)
        if not recent.empty:
            print(f"[DATA] Patched {len(recent)//2} newly completed game(s) from ESPN live API")
            df = pd.concat([df, recent], ignore_index=True)
            df = df.drop_duplicates(subset=["GAME_ID", "TEAM_ABBREVIATION"])

    if not df.empty:
        df.to_csv(cache_path, index=False)
    return df


def fetch_all_seasons(
    seasons: Iterable[str] | None = None,
    refresh_current: bool = True,
) -> pd.DataFrame:
    """Load multiple NBA seasons, refreshing only the active season by default."""
    active_season = current_nba_season()
    target_seasons = list(seasons or TRAINING_SEASONS)
    if active_season not in target_seasons:
        target_seasons.append(active_season)

    all_dfs: list[pd.DataFrame] = []
    for s in target_seasons:
        is_current = (s == active_season)
        df = fetch_season_gamelogs(s, force_refresh=(refresh_current and is_current))
        if not df.empty:
            all_dfs.append(df)
            print(f"[DATA] Season {s}: {len(df)} team-games ({len(df)//2} games)")

    if not all_dfs:
        raise RuntimeError("No NBA game logs could be fetched.")

    combined = pd.concat(all_dfs, ignore_index=True)
    return build_paired_games(combined)


def build_paired_games(team_logs: pd.DataFrame) -> pd.DataFrame:
    """
    Pair two team rows per GAME_ID into a single game-level table with
    home/away stats and advanced Four Factors / Efficiency metrics.
    """
    df = team_logs.copy()
    df["GAME_DATE"] = pd.to_datetime(df["GAME_DATE"])
    df["IS_HOME"] = df["IS_HOME"].astype(bool)

    num_cols = [
        "PTS", "FGM", "FGA", "FG3M", "FG3A",
        "FTM", "FTA", "OREB", "DREB", "REB", "AST",
        "STL", "BLK", "TOV", "PF", "SC_POSS",
    ]
    for col in num_cols:
        if col in df.columns:
            df[col] = pd.to_numeric(df[col], errors="coerce")

    for col in num_cols:
        if col != "SC_POSS":
            df[col] = df[col].fillna(0.0)

    # Boxscore possession estimate (Dean Oliver formula)
    est_poss = np.maximum(df["FGA"] + 0.44 * df["FTA"] - df["OREB"] + df["TOV"], 1.0)
    # Use play-by-play sc_poss when valid (between 75 and 140), else formula estimate
    sc_valid = df["SC_POSS"].where((df["SC_POSS"] >= 75.0) & (df["SC_POSS"] <= 140.0))
    df["POSS"] = sc_valid.fillna(est_poss)

    # Offensive Four Factors
    df["EFG_PCT"] = np.where(df["FGA"] > 0, (df["FGM"] + 0.5 * df["FG3M"]) / df["FGA"], 0.54)
    df["TOV_PCT"] = df["TOV"] / df["POSS"]
    df["FTR"] = np.where(df["FGA"] > 0, df["FTA"] / df["FGA"], 0.24)
    df["FG3_RATE"] = np.where(df["FGA"] > 0, df["FG3A"] / df["FGA"], 0.38)
    df["FG3_PCT_CALC"] = np.where(df["FG3A"] > 0, df["FG3M"] / df["FG3A"], 0.36)
    df["FT_PCT_CALC"] = np.where(df["FTA"] > 0, df["FTM"] / df["FTA"], 0.78)

    home = df[df["IS_HOME"]].copy()
    away = df[~df["IS_HOME"]].copy()

    merged = pd.merge(
        home,
        away,
        on=["GAME_ID", "GAME_DATE", "SEASON", "SEASON_TYPE"],
        suffixes=("_HOME", "_AWAY"),
        how="inner",
    )

    # Exclude malformed games (e.g. score 0 or identical team)
    merged = merged[
        (merged["PTS_HOME"] > 40)
        & (merged["PTS_AWAY"] > 40)
        & (merged["TEAM_ABBREVIATION_HOME"] != merged["TEAM_ABBREVIATION_AWAY"])
    ].copy()

    merged["GAME_POSS"] = 0.5 * (merged["POSS_HOME"] + merged["POSS_AWAY"])
    merged["PACE"] = merged["GAME_POSS"].clip(82.0, 125.0)

    merged["ORTG_HOME"] = 100.0 * merged["PTS_HOME"] / merged["GAME_POSS"]
    merged["DRTG_HOME"] = 100.0 * merged["PTS_AWAY"] / merged["GAME_POSS"]
    merged["NETRTG_HOME"] = merged["ORTG_HOME"] - merged["DRTG_HOME"]

    merged["ORTG_AWAY"] = merged["DRTG_HOME"]
    merged["DRTG_AWAY"] = merged["ORTG_HOME"]
    merged["NETRTG_AWAY"] = -merged["NETRTG_HOME"]

    merged["ORB_PCT_HOME"] = np.where(
        (merged["OREB_HOME"] + merged["DREB_AWAY"]) > 0,
        merged["OREB_HOME"] / (merged["OREB_HOME"] + merged["DREB_AWAY"]),
        0.24,
    )
    merged["ORB_PCT_AWAY"] = np.where(
        (merged["OREB_AWAY"] + merged["DREB_HOME"]) > 0,
        merged["OREB_AWAY"] / (merged["OREB_AWAY"] + merged["DREB_HOME"]),
        0.24,
    )

    merged["HOME_WIN"] = (merged["PTS_HOME"] > merged["PTS_AWAY"]).astype(int)
    merged["POINT_MARGIN"] = merged["PTS_HOME"] - merged["PTS_AWAY"]
    merged["TOTAL_POINTS"] = merged["PTS_HOME"] + merged["PTS_AWAY"]
    merged["IS_PLAYOFFS"] = (merged["SEASON_TYPE"] == "Playoffs").astype(int)

    merged = merged.sort_values(["GAME_DATE", "GAME_ID"]).reset_index(drop=True)
    return merged


def fetch_player_impact_table(season: str | None = None, force_refresh: bool = False) -> pd.DataFrame:
    """
    Build per-player impact scores from current-season hoopR player boxscores.
    Cached locally in data/raw/players_{season}.csv (refreshed daily).
    """
    season = season or current_nba_season()
    cache_path = RAW_DIR / f"players_{season}.csv"
    if cache_path.exists() and not force_refresh:
        mtime = datetime.fromtimestamp(cache_path.stat().st_mtime)
        if (datetime.now() - mtime).total_seconds() < 18 * 3600:
            return pd.read_csv(cache_path)

    end_year = season_to_end_year(season)
    url = HOOPR_PLAYER_BOX_URL.format(end_year=end_year)
    try:
        resp = requests.get(url, timeout=45)
        resp.raise_for_status()
        raw = pd.read_csv(StringIO(resp.text), low_memory=False)
        if not raw.empty:
            if "season_type" in raw.columns:
                raw = raw[raw["season_type"].isin([2, 3])].copy()
            raw["minutes"] = pd.to_numeric(raw["minutes"], errors="coerce").fillna(0.0)
            played = raw[raw["minutes"] > 0].copy()
            for c in ("points", "rebounds", "assists", "steals", "blocks", "turnovers", "plus_minus"):
                played[c] = pd.to_numeric(played[c], errors="coerce").fillna(0.0)
            played["team_abbr"] = played["team_abbreviation"].astype(str).map(normalize_team)

            # Use each player's latest team in case of mid-season trades
            played = played.sort_values("game_date")
            latest_team = played.groupby("athlete_display_name")["team_abbr"].last()

            agg = played.groupby("athlete_display_name", as_index=False).agg(
                GP=("game_id", "nunique"),
                LAST_PLAYED=("game_date", "max"),
                MIN=("minutes", "mean"),
                PTS=("points", "mean"),
                REB=("rebounds", "mean"),
                AST=("assists", "mean"),
                STL=("steals", "mean"),
                BLK=("blocks", "mean"),
                TOV=("turnovers", "mean"),
                PLUS_MINUS=("plus_minus", "mean"),
            )
            agg["TEAM_ABBREVIATION"] = agg["athlete_display_name"].map(latest_team)
            agg = agg.rename(columns={"athlete_display_name": "PLAYER_NAME"})

            raw_score = (
                0.12 * agg["PTS"]
                + 0.08 * agg["AST"]
                + 0.06 * agg["REB"]
                + 0.15 * agg["STL"]
                + 0.12 * agg["BLK"]
                - 0.10 * agg["TOV"]
                + 0.10 * agg["PLUS_MINUS"].clip(-8, 12)
            )
            min_factor = (agg["MIN"] / 34.0).clip(0.0, 1.15)
            agg["IMPACT_PTS"] = (raw_score * min_factor).clip(0.0, 6.5).round(2)
            agg.to_csv(cache_path, index=False)
            return agg
    except Exception as exc:
        print(f"[WARN] Could not refresh player impact stats: {exc}")

    if cache_path.exists():
        return pd.read_csv(cache_path)
    return pd.DataFrame(columns=["PLAYER_NAME", "TEAM_ABBREVIATION", "MIN", "PTS", "IMPACT_PTS"])
