from __future__ import annotations

import math
from typing import Any

import pandas as pd

from config.settings import (
    ELO_HOME_ADVANTAGE,
    ELO_INITIAL,
    ELO_K,
    ELO_SEASON_REGRESSION,
)


def expected_win_prob(home_elo: float, away_elo: float, home_adv: float = ELO_HOME_ADVANTAGE) -> float:
    diff = (home_elo + home_adv) - away_elo
    return 1.0 / (1.0 + 10.0 ** (-diff / 400.0))


def mov_multiplier(point_margin: float, elo_diff_winner: float) -> float:
    """FiveThirtyEight-style NBA Margin of Victory multiplier."""
    return ((abs(point_margin) + 3.0) ** 0.8) / (7.5 + 0.006 * elo_diff_winner)


def compute_elo_history(games_df: pd.DataFrame) -> tuple[pd.DataFrame, dict[str, float]]:
    """
    Sequentially compute pre-game Elo ratings for every historical game (zero leakage).
    Returns:
      - DataFrame with pre-game Elo columns aligned with games_df index
      - Dict of latest post-game Elo rating per team for upcoming predictions
    """
    ratings: dict[str, float] = {}
    last_season: str | None = None

    elo_home_list: list[float] = []
    elo_away_list: list[float] = []
    elo_diff_list: list[float] = []
    elo_prob_list: list[float] = []

    for row in games_df.itertuples(index=False):
        season = str(row.SEASON)
        if last_season is not None and season != last_season:
            # Regress ratings toward mean at start of a new season
            for tm in list(ratings.keys()):
                ratings[tm] = (
                    ratings[tm] * (1.0 - ELO_SEASON_REGRESSION)
                    + ELO_INITIAL * ELO_SEASON_REGRESSION
                )
        last_season = season

        h_team = str(row.TEAM_ABBREVIATION_HOME)
        a_team = str(row.TEAM_ABBREVIATION_AWAY)

        h_elo = ratings.get(h_team, ELO_INITIAL)
        a_elo = ratings.get(a_team, ELO_INITIAL)
        prob_h = expected_win_prob(h_elo, a_elo)

        elo_home_list.append(h_elo)
        elo_away_list.append(a_elo)
        elo_diff_list.append((h_elo + ELO_HOME_ADVANTAGE) - a_elo)
        elo_prob_list.append(prob_h)

        # Post-game update
        margin = float(row.POINT_MARGIN)
        actual_h = 1.0 if margin > 0 else 0.0
        if margin > 0:
            winner_elo_diff = (h_elo + ELO_HOME_ADVANTAGE) - a_elo
        else:
            winner_elo_diff = a_elo - (h_elo + ELO_HOME_ADVANTAGE)

        k_eff = ELO_K * mov_multiplier(margin, winner_elo_diff)
        delta = k_eff * (actual_h - prob_h)
        ratings[h_team] = h_elo + delta
        ratings[a_team] = a_elo - delta

    elo_df = pd.DataFrame(
        {
            "elo_home": elo_home_list,
            "elo_away": elo_away_list,
            "elo_diff": elo_diff_list,
            "elo_win_prob": elo_prob_list,
        },
        index=games_df.index,
    )
    return elo_df, ratings


def elo_snapshot_features(ratings: dict[str, float], home_team: str, away_team: str) -> dict[str, float]:
    h_elo = ratings.get(home_team, ELO_INITIAL)
    a_elo = ratings.get(away_team, ELO_INITIAL)
    return {
        "elo_home": h_elo,
        "elo_away": a_elo,
        "elo_diff": (h_elo + ELO_HOME_ADVANTAGE) - a_elo,
        "elo_win_prob": expected_win_prob(h_elo, a_elo),
    }
