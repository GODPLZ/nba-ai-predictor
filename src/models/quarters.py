from __future__ import annotations

from typing import Any

import numpy as np
import pandas as pd
from scipy.stats import norm

from config.settings import team_ko

# League baseline average points per quarter (typical NBA scoring distribution)
LEAGUE_Q_PRIOR = np.array([28.8, 28.4, 28.2, 27.6], dtype=float)
LEAGUE_Q_SHARE = LEAGUE_Q_PRIOR / LEAGUE_Q_PRIOR.sum()

SIGMA_QUARTER = 7.2
SIGMA_HALF = 10.2


def build_team_quarter_profiles(quarters_df: pd.DataFrame) -> dict[str, dict[str, Any]]:
    """
    Build per-team offensive and defensive quarter profiles from recent games (exponentially weighted).
    """
    if quarters_df is None or quarters_df.empty:
        return {}

    team_rows: dict[str, list[dict[str, Any]]] = {}
    df = quarters_df.sort_values(["game_date", "game_id"])

    for row in df.itertuples(index=False):
        hq = np.array([row.h_q1, row.h_q2, row.h_q3, row.h_q4], dtype=float)
        aq = np.array([row.a_q1, row.a_q2, row.a_q3, row.a_q4], dtype=float)
        team_rows.setdefault(str(row.home_team), []).append({"for": hq, "against": aq})
        team_rows.setdefault(str(row.away_team), []).append({"for": aq, "against": hq})

    profiles: dict[str, dict[str, Any]] = {}
    for tm, recs in team_rows.items():
        recent = recs[-20:]
        n = len(recent)
        # Exponential recency weights (more weight on recent games)
        weights = np.exp(np.linspace(-0.8, 0.0, n))
        weights = weights / weights.sum()

        q_for_raw = sum(w * r["for"] for w, r in zip(weights, recent))
        q_ag_raw = sum(w * r["against"] for w, r in zip(weights, recent))

        # Empirical Bayes shrinkage toward league prior (prevents small-sample noise)
        shrink = n / (n + 6.0)
        q_for = shrink * q_for_raw + (1.0 - shrink) * LEAGUE_Q_PRIOR
        q_ag = shrink * q_ag_raw + (1.0 - shrink) * LEAGUE_Q_PRIOR

        profiles[tm] = {
            "games": n,
            "avg_for": [round(float(x), 1) for x in q_for],
            "avg_against": [round(float(x), 1) for x in q_ag],
            "avg_margin": [round(float(f - a), 1) for f, a in zip(q_for, q_ag)],
            "for_share": (q_for / q_for.sum()).tolist(),
            "against_share": (q_ag / q_ag.sum()).tolist(),
        }
    return profiles


def predict_game_quarters(
    home_team: str,
    away_team: str,
    pred_home_score: float,
    pred_away_score: float,
    home_b2b: bool,
    away_b2b: bool,
    q_profiles: dict[str, dict[str, Any]],
) -> dict[str, Any]:
    """
    Predict 1Q, 2Q, 3Q, 4Q, 1st Half (1H), and 2nd Half (2H) scores, margins, totals, and win probabilities,
    coherently constrained to sum to the full-game model prediction.
    """
    hp = q_profiles.get(home_team)
    ap = q_profiles.get(away_team)

    h_off_share = np.array(hp["for_share"]) if hp else LEAGUE_Q_SHARE.copy()
    h_def_share = np.array(hp["against_share"]) if hp else LEAGUE_Q_SHARE.copy()
    a_off_share = np.array(ap["for_share"]) if ap else LEAGUE_Q_SHARE.copy()
    a_def_share = np.array(ap["against_share"]) if ap else LEAGUE_Q_SHARE.copy()

    # Matchup quarter share = 60% team's own offensive distribution + 40% opponent's defensive allowed distribution
    h_share = 0.60 * h_off_share + 0.40 * a_def_share
    a_share = 0.60 * a_off_share + 0.40 * h_def_share

    # Subtle B2B late-game fatigue shift (slightly lower 4Q share, slightly higher 1Q/2Q relative share)
    if home_b2b:
        h_share = h_share * np.array([1.01, 1.005, 0.998, 0.985])
    if away_b2b:
        a_share = a_share * np.array([1.01, 1.005, 0.998, 0.985])

    # Home teams historically start slightly sharper in 1Q
    h_share = h_share * np.array([1.008, 1.00, 0.998, 0.994])

    h_share = h_share / h_share.sum()
    a_share = a_share / a_share.sum()

    h_q = pred_home_score * h_share
    a_q = pred_away_score * a_share

    def _pack_period(hs: float, as_: float, sigma: float) -> dict[str, Any]:
        margin = hs - as_
        p_home = float(np.clip(norm.cdf(margin / sigma), 0.12, 0.88))
        pick_tm = home_team if p_home >= 0.5 else away_team
        pick_prob = p_home if p_home >= 0.5 else (1.0 - p_home)
        return {
            "home": round(float(hs), 1),
            "away": round(float(as_), 1),
            "margin_home": round(float(margin), 1),
            "total": round(float(hs + as_), 1),
            "home_win_prob": round(p_home, 4),
            "pick_team": pick_tm,
            "pick_ko": team_ko(pick_tm),
            "pick_prob": round(pick_prob, 4),
        }

    q1 = _pack_period(h_q[0], a_q[0], SIGMA_QUARTER)
    q2 = _pack_period(h_q[1], a_q[1], SIGMA_QUARTER)
    q3 = _pack_period(h_q[2], a_q[2], SIGMA_QUARTER)
    q4 = _pack_period(h_q[3], a_q[3], SIGMA_QUARTER)
    first_half = _pack_period(h_q[0] + h_q[1], a_q[0] + a_q[1], SIGMA_HALF)
    second_half = _pack_period(h_q[2] + h_q[3], a_q[2] + a_q[3], SIGMA_HALF)

    return {
        "q1": q1,
        "q2": q2,
        "q3": q3,
        "q4": q4,
        "first_half": first_half,
        "second_half": second_half,
        "home_profile": {
            "games": hp["games"] if hp else 0,
            "avg_for": hp["avg_for"] if hp else [round(x, 1) for x in LEAGUE_Q_PRIOR],
            "avg_against": hp["avg_against"] if hp else [round(x, 1) for x in LEAGUE_Q_PRIOR],
            "avg_margin": hp["avg_margin"] if hp else [0.0, 0.0, 0.0, 0.0],
        },
        "away_profile": {
            "games": ap["games"] if ap else 0,
            "avg_for": ap["avg_for"] if ap else [round(x, 1) for x in LEAGUE_Q_PRIOR],
            "avg_against": ap["avg_against"] if ap else [round(x, 1) for x in LEAGUE_Q_PRIOR],
            "avg_margin": ap["avg_margin"] if ap else [0.0, 0.0, 0.0, 0.0],
        },
    }


def build_deep_matchup_stats(
    games_df: pd.DataFrame,
    home_team: str,
    away_team: str,
    feat_dict: dict[str, float],
    pred: dict[str, Any],
) -> dict[str, Any]:
    """
    Extract rich human- and AI-readable matchup details:
      - Last 5 games for Home & Away
      - Recent Head-to-Head meetings
      - Side-by-side Four Factors & Efficiency comparison
      - Key AI reasoning bullets in Korean
    """
    def _last_n(team: str, n: int = 5) -> list[dict[str, Any]]:
        mask = (games_df["TEAM_ABBREVIATION_HOME"] == team) | (games_df["TEAM_ABBREVIATION_AWAY"] == team)
        sub = games_df[mask].tail(n)
        out: list[dict[str, Any]] = []
        for r in sub.itertuples(index=False):
            is_h = str(r.TEAM_ABBREVIATION_HOME) == team
            opp = str(r.TEAM_ABBREVIATION_AWAY) if is_h else str(r.TEAM_ABBREVIATION_HOME)
            pts_f = int(r.PTS_HOME) if is_h else int(r.PTS_AWAY)
            pts_a = int(r.PTS_AWAY) if is_h else int(r.PTS_HOME)
            out.append(
                {
                    "date": str(r.GAME_DATE)[:10],
                    "opp": opp,
                    "opp_ko": team_ko(opp),
                    "venue": "홈" if is_h else "원정",
                    "wl": "W" if pts_f > pts_a else "L",
                    "score": f"{pts_f}-{pts_a}",
                    "margin": pts_f - pts_a,
                }
            )
        return list(reversed(out))  # Most recent first

    # Head-to-Head (last 4 meetings)
    h2h_mask = (
        ((games_df["TEAM_ABBREVIATION_HOME"] == home_team) & (games_df["TEAM_ABBREVIATION_AWAY"] == away_team))
        | ((games_df["TEAM_ABBREVIATION_HOME"] == away_team) & (games_df["TEAM_ABBREVIATION_AWAY"] == home_team))
    )
    h2h_rows = games_df[h2h_mask].tail(4)
    h2h: list[dict[str, Any]] = []
    for r in h2h_rows.itertuples(index=False):
        h_tm = str(r.TEAM_ABBREVIATION_HOME)
        a_tm = str(r.TEAM_ABBREVIATION_AWAY)
        h_pts = int(r.PTS_HOME)
        a_pts = int(r.PTS_AWAY)
        win_tm = h_tm if h_pts > a_pts else a_tm
        h2h.append(
            {
                "date": str(r.GAME_DATE)[:10],
                "matchup": f"{team_ko(a_tm)} {a_pts} - {h_pts} {team_ko(h_tm)}",
                "winner": win_tm,
                "winner_ko": team_ko(win_tm),
                "total": h_pts + a_pts,
            }
        )
    h2h.reverse()

    # Side-by-side 10-game rolling stats
    team_compare = {
        "home": {
            "ortg_10": round(feat_dict["h_ortg_10"], 1),
            "drtg_10": round(feat_dict["h_drtg_10"], 1),
            "netrtg_10": round(feat_dict["h_netrtg_10"], 1),
            "pace_10": round(feat_dict["h_pace_10"], 1),
            "efg_pct_10": round(feat_dict["h_efg_10"] * 100.0, 1),
            "tov_pct_10": round(feat_dict["h_tov_10"] * 100.0, 1),
            "orb_pct_10": round(feat_dict["h_orb_10"] * 100.0, 1),
            "ftr_10": round(feat_dict["h_ftr_10"] * 100.0, 1),
            "fg3_pct_10": round(feat_dict["h_fg3_pct_10"] * 100.0, 1),
            "win_pct_10": round(feat_dict["h_win_10"] * 100.0, 1),
            "pts_for_10": round(feat_dict["h_pts_for_10"], 1),
            "pts_against_10": round(feat_dict["h_pts_against_10"], 1),
        },
        "away": {
            "ortg_10": round(feat_dict["a_ortg_10"], 1),
            "drtg_10": round(feat_dict["a_drtg_10"], 1),
            "netrtg_10": round(feat_dict["a_netrtg_10"], 1),
            "pace_10": round(feat_dict["a_pace_10"], 1),
            "efg_pct_10": round(feat_dict["a_efg_10"] * 100.0, 1),
            "tov_pct_10": round(feat_dict["a_tov_10"] * 100.0, 1),
            "orb_pct_10": round(feat_dict["a_orb_10"] * 100.0, 1),
            "ftr_10": round(feat_dict["a_ftr_10"] * 100.0, 1),
            "fg3_pct_10": round(feat_dict["a_fg3_pct_10"] * 100.0, 1),
            "win_pct_10": round(feat_dict["a_win_10"] * 100.0, 1),
            "pts_for_10": round(feat_dict["a_pts_for_10"], 1),
            "pts_against_10": round(feat_dict["a_pts_against_10"], 1),
        },
    }

    # Structured Korean reasoning bullets
    reasons: list[str] = []
    h_ko, a_ko = team_ko(home_team), team_ko(away_team)
    net_diff = feat_dict["diff_netrtg_10"]
    if abs(net_diff) >= 2.5:
        better = h_ko if net_diff > 0 else a_ko
        reasons.append(f"최근 10경기 순효율(NetRtg)에서 {better}이(가) {abs(net_diff):.1f}점 우세")
    elo_diff = feat_dict["elo_diff"]
    if abs(elo_diff) >= 60:
        fav = h_ko if elo_diff > 0 else a_ko
        reasons.append(f"홈 어드밴티지 반영 전력 레이팅(Elo)에서 {fav}이(가) +{abs(elo_diff):.0f} 우위")
    if feat_dict["h_is_b2b"] >= 1.0 and feat_dict["a_is_b2b"] < 1.0:
        reasons.append(f"{h_ko} 백투백(체력 부담) vs {a_ko} 휴식 우위({int(feat_dict['a_rest_days'])}일)")
    elif feat_dict["a_is_b2b"] >= 1.0 and feat_dict["h_is_b2b"] < 1.0:
        reasons.append(f"{a_ko} 백투백(체력 부담) vs {h_ko} 휴식 우위({int(feat_dict['h_rest_days'])}일)")

    tot = pred.get("total", {})
    if tot.get("market_total_line") is not None and tot.get("edge_pts") is not None and tot["edge_pts"] >= 2.0:
        dir_ko = "오버" if tot["pick"] == "OVER" else "언더"
        reasons.append(
            f"예상 페이스 {feat_dict['exp_pace_ewm']:.1f} 기준 모델 총점({tot['pred_total']:.1f})이 기준선({tot['market_total_line']}) 대비 {dir_ko} {tot['edge_pts']:.1f}점 엣지"
        )
    if not reasons:
        reasons.append(f"전력·최근 폼이 팽팽한 매치업 (예상 마진 {h_ko} {pred['pred_margin_home']:+.1f}점)")

    return {
        "home_last5": _last_n(home_team, 5),
        "away_last5": _last_n(away_team, 5),
        "h2h_recent": h2h,
        "team_compare": team_compare,
        "reasons": reasons[:4],
    }
