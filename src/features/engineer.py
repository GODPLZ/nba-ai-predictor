from __future__ import annotations

from collections import deque
from dataclasses import dataclass, field
from typing import Any

import numpy as np
import pandas as pd

from config.settings import ROLLING_WINDOWS
from src.features.advanced import arena_travel_features
from src.features.elo import compute_elo_history, elo_snapshot_features

# League baseline priors for early-season / cold-start smoothing
PRIOR_STATS: dict[str, float] = {
    "ortg": 114.0,
    "drtg": 114.0,
    "netrtg": 0.0,
    "pace": 99.0,
    "pts_for": 113.5,
    "pts_against": 113.5,
    "margin": 0.0,
    "win": 0.5,
    "efg": 0.542,
    "tov": 0.132,
    "orb": 0.245,
    "ftr": 0.245,
    "fg3_rate": 0.395,
    "fg3_pct": 0.365,
    "ft_pct": 0.782,
    "opp_efg": 0.542,
    "opp_tov": 0.132,
    "opp_orb": 0.245,
    "opp_ftr": 0.245,
}


@dataclass
class TeamHistoryState:
    """Chronological team state used identically for training and live inference."""

    games: deque[dict[str, Any]] = field(default_factory=lambda: deque(maxlen=40))
    home_games: deque[dict[str, Any]] = field(default_factory=lambda: deque(maxlen=15))
    away_games: deque[dict[str, Any]] = field(default_factory=lambda: deque(maxlen=15))
    dates: deque[pd.Timestamp] = field(default_factory=lambda: deque(maxlen=15))
    h2h_vs: dict[str, deque[dict[str, float]]] = field(default_factory=dict)
    last_city: str | None = None
    streak: int = 0
    season_games: int = 0
    current_season: str = ""

    def reset_if_new_season(self, season: str) -> None:
        if self.current_season != season:
            self.current_season = season
            self.season_games = 0

    def _window_mean(self, key: str, window: int, source: deque[dict[str, Any]] | None = None) -> float:
        src = source if source is not None else self.games
        prior = PRIOR_STATS[key]
        if not src:
            return prior
        recent = list(src)[-window:]
        n = len(recent)
        vals = [g[key] for g in recent]
        # Shrink gently toward league prior when sample size < window (prevents noisy early-season swings)
        prior_weight = max(0.0, min(3.0, (window - n) * 0.4))
        return float((sum(vals) + prior_weight * prior) / (n + prior_weight))

    def _ewm_mean(self, key: str, alpha: float = 0.22) -> float:
        prior = PRIOR_STATS[key]
        if not self.games:
            return prior
        val = prior
        for g in list(self.games)[-20:]:
            val = alpha * g[key] + (1.0 - alpha) * val
        return float(val)

    def rest_features(self, game_date: pd.Timestamp) -> dict[str, float]:
        if not self.dates:
            return {
                "rest_days": 4.0,
                "is_b2b": 0.0,
                "games_last_4d": 0.0,
                "games_last_7d": 0.0,
            }
        last_dt = self.dates[-1]
        delta_days = max(0, int((game_date - last_dt).days))
        rest_days = float(min(delta_days, 7))
        is_b2b = 1.0 if delta_days <= 1 else 0.0
        g_4d = float(sum(1 for d in self.dates if 0 < (game_date - d).days <= 4))
        g_7d = float(sum(1 for d in self.dates if 0 < (game_date - d).days <= 7))
        return {
            "rest_days": rest_days,
            "is_b2b": is_b2b,
            "games_last_4d": g_4d,
            "games_last_7d": g_7d,
        }

    def snapshot(self, game_date: pd.Timestamp, is_home: bool) -> dict[str, float]:
        feats: dict[str, float] = {}
        for w in ROLLING_WINDOWS:
            for k in ("ortg", "drtg", "netrtg", "pace", "pts_for", "pts_against", "margin", "win"):
                feats[f"{k}_{w}"] = self._window_mean(k, w)

        # Exponentially weighted recent form
        for k in ("ortg", "drtg", "netrtg", "pace", "pts_for", "pts_against"):
            feats[f"{k}_ewm"] = self._ewm_mean(k)

        # Four Factors (10-game rolling)
        for k in ("efg", "tov", "orb", "ftr", "fg3_rate", "fg3_pct", "ft_pct",
                  "opp_efg", "opp_tov", "opp_orb", "opp_ftr"):
            feats[f"{k}_10"] = self._window_mean(k, 10)

        # Home/Away venue-specific split (last 10 venue games)
        venue_src = self.home_games if is_home else self.away_games
        feats["venue_netrtg_10"] = self._window_mean("netrtg", 10, source=venue_src)
        feats["venue_pts_for_10"] = self._window_mean("pts_for", 10, source=venue_src)
        feats["venue_pts_against_10"] = self._window_mean("pts_against", 10, source=venue_src)
        feats["venue_win_10"] = self._window_mean("win", 10, source=venue_src)

        # Rest & schedule density
        feats.update(self.rest_features(game_date))
        feats["season_games"] = float(self.season_games)

        # Volatility (consistency vs boom-or-bust) & Momentum / Streak
        recent10 = list(self.games)[-10:]
        if len(recent10) >= 4:
            feats["margin_std_10"] = float(np.std([g["margin"] for g in recent10]))
            feats["total_std_10"] = float(np.std([g["pts_for"] + g["pts_against"] for g in recent10]))
        else:
            feats["margin_std_10"] = 11.5
            feats["total_std_10"] = 16.0
        feats["momentum_netrtg"] = feats["netrtg_5"] - feats["netrtg_20"]
        feats["streak_signed"] = float(max(-5, min(5, self.streak)))
        return feats

    def h2h_snapshot(self, opp_team: str) -> dict[str, float]:
        dq = self.h2h_vs.get(opp_team)
        if not dq:
            return {"h2h_n": 0.0, "h2h_win_rate": 0.5, "h2h_margin": 0.0, "h2h_total_delta": 0.0}
        n = len(dq)
        pw = 3.0  # Bayesian shrinkage prior weight
        wr = (sum(g["win"] for g in dq) + pw * 0.5) / (n + pw)
        mg = sum(g["margin"] for g in dq) / (n + pw)
        td = sum(g["total_delta"] for g in dq) / (n + pw)
        return {
            "h2h_n": float(n),
            "h2h_win_rate": float(wr),
            "h2h_margin": float(mg),
            "h2h_total_delta": float(td),
        }

    def record_game(
        self,
        game_date: pd.Timestamp,
        is_home: bool,
        stats: dict[str, float],
        opp_team: str = "",
        venue_city_team: str = "",
    ) -> None:
        self.games.append(stats)
        if is_home:
            self.home_games.append(stats)
        else:
            self.away_games.append(stats)
        self.dates.append(game_date)
        self.season_games += 1
        if venue_city_team:
            self.last_city = venue_city_team
        w = stats.get("win", 0.5)
        if w >= 0.5:
            self.streak = self.streak + 1 if self.streak > 0 else 1
        else:
            self.streak = self.streak - 1 if self.streak < 0 else -1
        if opp_team:
            if opp_team not in self.h2h_vs:
                self.h2h_vs[opp_team] = deque(maxlen=8)
            avg_prior_tot = 2.0 * PRIOR_STATS["pts_for"]
            tot_val = stats["pts_for"] + stats["pts_against"]
            self.h2h_vs[opp_team].append({
                "win": float(w),
                "margin": float(stats["margin"]),
                "total_delta": float(tot_val - avg_prior_tot),
            })


def _combine_matchup_features(
    home_snap: dict[str, float],
    away_snap: dict[str, float],
    elo_snap: dict[str, float],
    is_playoffs: int,
    h2h_snap: dict[str, float] | None = None,
    h_travel: dict[str, float] | None = None,
    a_travel: dict[str, float] | None = None,
) -> dict[str, float]:
    row: dict[str, float] = {}
    row.update(elo_snap)

    for k, v in home_snap.items():
        row[f"h_{k}"] = v
    for k, v in away_snap.items():
        row[f"a_{k}"] = v

    # Key differentials (Home - Away)
    for w in ROLLING_WINDOWS:
        row[f"diff_netrtg_{w}"] = home_snap[f"netrtg_{w}"] - away_snap[f"netrtg_{w}"]
        row[f"diff_ortg_{w}"] = home_snap[f"ortg_{w}"] - away_snap[f"ortg_{w}"]
        row[f"diff_drtg_{w}"] = home_snap[f"drtg_{w}"] - away_snap[f"drtg_{w}"]
        row[f"diff_win_{w}"] = home_snap[f"win_{w}"] - away_snap[f"win_{w}"]
        row[f"diff_margin_{w}"] = home_snap[f"margin_{w}"] - away_snap[f"margin_{w}"]
        row[f"avg_pace_{w}"] = 0.5 * (home_snap[f"pace_{w}"] + away_snap[f"pace_{w}"])

    row["diff_netrtg_ewm"] = home_snap["netrtg_ewm"] - away_snap["netrtg_ewm"]
    row["diff_venue_netrtg_10"] = home_snap["venue_netrtg_10"] - away_snap["venue_netrtg_10"]
    row["diff_rest_days"] = home_snap["rest_days"] - away_snap["rest_days"]
    row["diff_b2b"] = home_snap["is_b2b"] - away_snap["is_b2b"]
    row["both_b2b"] = float(home_snap["is_b2b"] * away_snap["is_b2b"])
    row["any_b2b"] = float(max(home_snap["is_b2b"], away_snap["is_b2b"]))
    row["diff_games_4d"] = home_snap["games_last_4d"] - away_snap["games_last_4d"]

    # Four Factors differentials
    row["diff_efg_10"] = home_snap["efg_10"] - away_snap["efg_10"]
    row["diff_tov_10"] = home_snap["tov_10"] - away_snap["tov_10"]
    row["diff_orb_10"] = home_snap["orb_10"] - away_snap["orb_10"]
    row["diff_ftr_10"] = home_snap["ftr_10"] - away_snap["ftr_10"]

    # Physics-style matchup scoring projections (strong anchors for Spread & Total)
    exp_pace = 0.5 * (home_snap["pace_ewm"] + away_snap["pace_ewm"])
    exp_pace_10 = 0.5 * (home_snap["pace_10"] + away_snap["pace_10"])
    home_off_vs_away_def = 0.5 * (home_snap["ortg_ewm"] + away_snap["drtg_ewm"])
    away_off_vs_home_def = 0.5 * (away_snap["ortg_ewm"] + home_snap["drtg_ewm"])

    proj_home_pts = home_off_vs_away_def * exp_pace / 100.0
    proj_away_pts = away_off_vs_home_def * exp_pace / 100.0

    row["exp_pace_ewm"] = exp_pace
    row["exp_pace_10"] = exp_pace_10
    row["proj_home_pts"] = proj_home_pts
    row["proj_away_pts"] = proj_away_pts
    row["proj_total_pts"] = proj_home_pts + proj_away_pts
    row["proj_margin_pts"] = proj_home_pts - proj_away_pts

    # Combined shooting/pace totals proxies
    row["sum_pts_for_10"] = home_snap["pts_for_10"] + away_snap["pts_for_10"]
    row["sum_pts_against_10"] = home_snap["pts_against_10"] + away_snap["pts_against_10"]
    row["sum_pts_ewm"] = (
        0.5 * (home_snap["pts_for_ewm"] + away_snap["pts_against_ewm"])
        + 0.5 * (away_snap["pts_for_ewm"] + home_snap["pts_against_ewm"])
    )
    row["sum_venue_pts_10"] = (
        0.5 * (home_snap["venue_pts_for_10"] + away_snap["venue_pts_against_10"])
        + 0.5 * (away_snap["venue_pts_for_10"] + home_snap["venue_pts_against_10"])
    )
    row["sum_ortg_10"] = home_snap["ortg_10"] + away_snap["ortg_10"]
    row["sum_drtg_10"] = home_snap["drtg_10"] + away_snap["drtg_10"]
    row["sum_efg_10"] = home_snap["efg_10"] + away_snap["efg_10"]
    row["sum_opp_efg_10"] = home_snap["opp_efg_10"] + away_snap["opp_efg_10"]
    row["sum_fg3_rate_10"] = home_snap["fg3_rate_10"] + away_snap["fg3_rate_10"]
    row["sum_ftr_10"] = home_snap["ftr_10"] + away_snap["ftr_10"]

    # Style-clash matchup interactions (3P vs opp defense, ORB clash, TOV pressure, FT whistle)
    row["clash_3p_diff"] = (
        home_snap["fg3_rate_10"] * away_snap["opp_efg_10"]
        - away_snap["fg3_rate_10"] * home_snap["opp_efg_10"]
    )
    row["clash_orb_diff"] = (
        (home_snap["orb_10"] + away_snap["opp_orb_10"])
        - (away_snap["orb_10"] + home_snap["opp_orb_10"])
    )
    row["clash_tov_diff"] = (
        (away_snap["tov_10"] + home_snap["opp_tov_10"])
        - (home_snap["tov_10"] + away_snap["opp_tov_10"])
    )
    row["clash_ftr_sum"] = (
        home_snap["ftr_10"] + away_snap["opp_ftr_10"]
        + away_snap["ftr_10"] + home_snap["opp_ftr_10"]
    )

    # Volatility & momentum differentials
    row["diff_momentum_netrtg"] = home_snap["momentum_netrtg"] - away_snap["momentum_netrtg"]
    row["diff_streak"] = home_snap["streak_signed"] - away_snap["streak_signed"]
    row["sum_margin_std_10"] = home_snap["margin_std_10"] + away_snap["margin_std_10"]
    row["sum_total_std_10"] = home_snap["total_std_10"] + away_snap["total_std_10"]

    # H2H matchup memory (Bayesian shrunk)
    h2h = h2h_snap or {"h2h_n": 0.0, "h2h_win_rate": 0.5, "h2h_margin": 0.0, "h2h_total_delta": 0.0}
    row["h2h_home_win_rate"] = h2h["h2h_win_rate"]
    row["h2h_home_margin"] = h2h["h2h_margin"]
    row["h2h_total_delta"] = h2h["h2h_total_delta"]

    # Travel, West->East jet-lag, and Altitude fatigue (NBA arena physics; 0.0 for KR)
    ht = h_travel or {"travel_miles": 0.0, "eastbound_jetlag": 0.0, "altitude_kft": 0.0}
    at = a_travel or {"travel_miles": 0.0, "eastbound_jetlag": 0.0, "altitude_kft": 0.0}
    row["h_travel_kmiles"] = ht["travel_miles"] / 1000.0
    row["a_travel_kmiles"] = at["travel_miles"] / 1000.0
    row["diff_travel_kmiles"] = row["h_travel_kmiles"] - row["a_travel_kmiles"]
    row["a_eastbound_jetlag"] = at["eastbound_jetlag"]
    row["h_eastbound_jetlag"] = ht["eastbound_jetlag"]
    row["altitude_fatigue_away"] = (
        at["altitude_kft"] * (1.5 if away_snap["rest_days"] <= 1.0 else (1.0 if away_snap["rest_days"] <= 2.0 else 0.4))
        if at["altitude_kft"] >= 3.5
        else 0.0
    )

    row["is_playoffs"] = float(is_playoffs)
    return row


def build_feature_dataset(
    games_df: pd.DataFrame,
) -> tuple[pd.DataFrame, list[str], dict[str, TeamHistoryState], dict[str, float]]:
    """
    Build strictly leakage-free training dataset from chronological paired games.
    Returns:
      - feature_df: metadata + engineered features + targets (HOME_WIN, POINT_MARGIN, TOTAL_POINTS)
      - feature_cols: ordered list of numeric model feature column names
      - team_states: latest TeamHistoryState per team (for live daily predictions)
      - elo_ratings: latest post-game Elo per team (for live daily predictions)
    """
    df = games_df.sort_values(["GAME_DATE", "GAME_ID"]).reset_index(drop=True)
    elo_df, elo_ratings = compute_elo_history(df)

    team_states: dict[str, TeamHistoryState] = {}
    feature_rows: list[dict[str, float]] = []

    for idx, row in enumerate(df.itertuples(index=False)):
        season = str(row.SEASON)
        g_date = pd.Timestamp(row.GAME_DATE)
        h_tm = str(row.TEAM_ABBREVIATION_HOME)
        a_tm = str(row.TEAM_ABBREVIATION_AWAY)

        if h_tm not in team_states:
            team_states[h_tm] = TeamHistoryState()
        if a_tm not in team_states:
            team_states[a_tm] = TeamHistoryState()

        h_state = team_states[h_tm]
        a_state = team_states[a_tm]
        h_state.reset_if_new_season(season)
        a_state.reset_if_new_season(season)

        # 1) Capture PRE-GAME features
        h_snap = h_state.snapshot(g_date, is_home=True)
        a_snap = a_state.snapshot(g_date, is_home=False)
        h2h_snap = h_state.h2h_snapshot(a_tm)
        h_trv = arena_travel_features(h_state.last_city, h_tm)
        a_trv = arena_travel_features(a_state.last_city, h_tm)
        elo_snap = {
            "elo_home": float(elo_df.at[idx, "elo_home"]),
            "elo_away": float(elo_df.at[idx, "elo_away"]),
            "elo_diff": float(elo_df.at[idx, "elo_diff"]),
            "elo_win_prob": float(elo_df.at[idx, "elo_win_prob"]),
        }
        feat_row = _combine_matchup_features(
            h_snap, a_snap, elo_snap, int(row.IS_PLAYOFFS),
            h2h_snap=h2h_snap, h_travel=h_trv, a_travel=a_trv,
        )
        feature_rows.append(feat_row)

        # 2) Update POST-GAME states
        h_stats = {
            "ortg": float(row.ORTG_HOME),
            "drtg": float(row.DRTG_HOME),
            "netrtg": float(row.NETRTG_HOME),
            "pace": float(row.PACE),
            "pts_for": float(row.PTS_HOME),
            "pts_against": float(row.PTS_AWAY),
            "margin": float(row.POINT_MARGIN),
            "win": float(row.HOME_WIN),
            "efg": float(row.EFG_PCT_HOME),
            "tov": float(row.TOV_PCT_HOME),
            "orb": float(row.ORB_PCT_HOME),
            "ftr": float(row.FTR_HOME),
            "fg3_rate": float(row.FG3_RATE_HOME),
            "fg3_pct": float(row.FG3_PCT_CALC_HOME),
            "ft_pct": float(row.FT_PCT_CALC_HOME),
            "opp_efg": float(row.EFG_PCT_AWAY),
            "opp_tov": float(row.TOV_PCT_AWAY),
            "opp_orb": float(row.ORB_PCT_AWAY),
            "opp_ftr": float(row.FTR_AWAY),
        }
        a_stats = {
            "ortg": float(row.ORTG_AWAY),
            "drtg": float(row.DRTG_AWAY),
            "netrtg": float(row.NETRTG_AWAY),
            "pace": float(row.PACE),
            "pts_for": float(row.PTS_AWAY),
            "pts_against": float(row.PTS_HOME),
            "margin": float(-row.POINT_MARGIN),
            "win": float(1 - row.HOME_WIN),
            "efg": float(row.EFG_PCT_AWAY),
            "tov": float(row.TOV_PCT_AWAY),
            "orb": float(row.ORB_PCT_AWAY),
            "ftr": float(row.FTR_AWAY),
            "fg3_rate": float(row.FG3_RATE_AWAY),
            "fg3_pct": float(row.FG3_PCT_CALC_AWAY),
            "ft_pct": float(row.FT_PCT_CALC_AWAY),
            "opp_efg": float(row.EFG_PCT_HOME),
            "opp_tov": float(row.TOV_PCT_HOME),
            "opp_orb": float(row.ORB_PCT_HOME),
            "opp_ftr": float(row.FTR_HOME),
        }
        h_state.record_game(g_date, is_home=True, stats=h_stats, opp_team=a_tm, venue_city_team=h_tm)
        a_state.record_game(g_date, is_home=False, stats=a_stats, opp_team=h_tm, venue_city_team=h_tm)

    X_df = pd.DataFrame(feature_rows, index=df.index)
    feature_cols = list(X_df.columns)

    meta = df[
        [
            "GAME_ID", "GAME_DATE", "SEASON", "SEASON_TYPE",
            "TEAM_ABBREVIATION_HOME", "TEAM_ABBREVIATION_AWAY",
            "PTS_HOME", "PTS_AWAY",
            "HOME_WIN", "POINT_MARGIN", "TOTAL_POINTS",
        ]
    ].copy()

    out_df = pd.concat([meta, X_df], axis=1)
    return out_df, feature_cols, team_states, elo_ratings


def build_live_feature_row(
    team_states: dict[str, TeamHistoryState],
    elo_ratings: dict[str, float],
    home_team: str,
    away_team: str,
    game_date: str | pd.Timestamp,
    is_playoffs: int = 0,
) -> dict[str, float]:
    """Generate the exact same feature vector for an upcoming NBA matchup."""
    g_date = pd.Timestamp(game_date)
    h_state = team_states.get(home_team, TeamHistoryState())
    a_state = team_states.get(away_team, TeamHistoryState())
    h_snap = h_state.snapshot(g_date, is_home=True)
    a_snap = a_state.snapshot(g_date, is_home=False)
    h2h_snap = h_state.h2h_snapshot(away_team)
    h_trv = arena_travel_features(h_state.last_city, home_team)
    a_trv = arena_travel_features(a_state.last_city, home_team)
    elo_snap = elo_snapshot_features(elo_ratings, home_team, away_team)
    return _combine_matchup_features(
        h_snap, a_snap, elo_snap, is_playoffs=is_playoffs,
        h2h_snap=h2h_snap, h_travel=h_trv, a_travel=a_trv,
    )
