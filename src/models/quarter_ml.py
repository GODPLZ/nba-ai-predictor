from __future__ import annotations

import json
from collections import deque
from dataclasses import dataclass, field
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

import joblib
import numpy as np
import pandas as pd
from scipy.stats import norm
from sklearn.metrics import accuracy_score, mean_absolute_error

from config.settings import MODELS_DIR, team_ko
from src.models.quarter_patterns import fetch_multiseason_quarters
from src.models.train import BlendClassifier, BlendRegressor, _recency_weights

PERIOD_SPECS: list[tuple[str, str, float]] = [
    ("q1", "1Q", 28.6),
    ("q2", "2Q", 28.4),
    ("first_half", "1H", 57.0),
    ("q3", "3Q", 28.2),
    ("q4", "4Q", 27.6),
    ("second_half", "2H", 55.8),
]

# Period-specific injury scaling (starters play most of 1Q/3Q/1H; 4Q has garbage-time dilution)
INJURY_PERIOD_SCALE: dict[str, tuple[float, float]] = {
    "q1": (0.28, 0.25),
    "q2": (0.24, 0.25),
    "first_half": (0.52, 0.50),
    "q3": (0.28, 0.25),
    "q4": (0.20, 0.25),
    "second_half": (0.48, 0.50),
}

# Core full-game features to combine with quarter-specific features (keeps dimensionality compact & generalizes better)
CORE_FULLGAME_FEATURES = [
    "elo_home", "elo_away", "elo_diff", "elo_win_prob",
    "h_ortg_10", "h_drtg_10", "h_netrtg_10", "h_pace_10", "h_efg_10", "h_tov_10", "h_orb_10", "h_ftr_10", "h_fg3_rate_10",
    "a_ortg_10", "a_drtg_10", "a_netrtg_10", "a_pace_10", "a_efg_10", "a_tov_10", "a_orb_10", "a_ftr_10", "a_fg3_rate_10",
    "h_ortg_ewm", "h_drtg_ewm", "h_netrtg_ewm", "h_pace_ewm",
    "a_ortg_ewm", "a_drtg_ewm", "a_netrtg_ewm", "a_pace_ewm",
    "h_venue_netrtg_10", "a_venue_netrtg_10", "diff_venue_netrtg_10",
    "h_rest_days", "a_rest_days", "diff_rest_days",
    "h_is_b2b", "a_is_b2b", "diff_b2b", "any_b2b", "diff_games_4d",
    "diff_netrtg_5", "diff_netrtg_10", "diff_netrtg_20", "diff_netrtg_ewm",
    "exp_pace_ewm", "exp_pace_10", "proj_total_pts", "proj_margin_pts",
    "sum_pts_ewm", "sum_venue_pts_10", "is_playoffs",
]


@dataclass
class TeamQuarterState:
    """Strictly chronological per-team quarter history (zero data leakage)."""
    games: deque[dict[str, float]] = field(default_factory=lambda: deque(maxlen=30))
    home_games: deque[dict[str, float]] = field(default_factory=lambda: deque(maxlen=15))
    away_games: deque[dict[str, float]] = field(default_factory=lambda: deque(maxlen=15))

    def _mean(self, key: str, prior: float, window: int, src: deque[dict[str, float]] | None = None) -> float:
        buf = src if src is not None else self.games
        if not buf:
            return prior
        rec = list(buf)[-window:]
        n = len(rec)
        vals = [r[key] for r in rec]
        pw = max(0.0, min(4.0, (window - n) * 0.45))
        return float((sum(vals) + pw * prior) / (n + pw))

    def snapshot(self, is_home: bool) -> dict[str, float]:
        out: dict[str, float] = {}
        venue_buf = self.home_games if is_home else self.away_games
        for pkey, _, prior_pts in PERIOD_SPECS:
            out[f"{pkey}_for_10"] = self._mean(f"{pkey}_for", prior_pts, 10)
            out[f"{pkey}_ag_10"] = self._mean(f"{pkey}_ag", prior_pts, 10)
            out[f"{pkey}_mgn_10"] = self._mean(f"{pkey}_mgn", 0.0, 10)
            out[f"{pkey}_win_10"] = self._mean(f"{pkey}_win", 0.5, 10)
            out[f"{pkey}_for_20"] = self._mean(f"{pkey}_for", prior_pts, 20)
            out[f"{pkey}_ag_20"] = self._mean(f"{pkey}_ag", prior_pts, 20)
            out[f"{pkey}_mgn_20"] = self._mean(f"{pkey}_mgn", 0.0, 20)
            out[f"{pkey}_venue_mgn_10"] = self._mean(f"{pkey}_mgn", 0.0, 10, src=venue_buf)
            out[f"{pkey}_venue_for_10"] = self._mean(f"{pkey}_for", prior_pts, 10, src=venue_buf)
        return out

    def record(self, is_home: bool, rec: dict[str, float]) -> None:
        self.games.append(rec)
        if is_home:
            self.home_games.append(rec)
        else:
            self.away_games.append(rec)

    def profile_summary(self) -> dict[str, Any]:
        n = len(self.games)
        recent = list(self.games)[-20:]
        if not recent:
            return {"games": 0, "avg_for": [28.6, 28.4, 28.2, 27.6], "avg_against": [28.6, 28.4, 28.2, 27.6], "avg_margin": [0.0, 0.0, 0.0, 0.0]}
        w = np.exp(np.linspace(-0.7, 0.0, len(recent)))
        w /= w.sum()
        avg_f, avg_a, avg_m = [], [], []
        for qk, prior in (("q1", 28.6), ("q2", 28.4), ("q3", 28.2), ("q4", 27.6)):
            qf = float(sum(wi * r[f"{qk}_for"] for wi, r in zip(w, recent)))
            qa = float(sum(wi * r[f"{qk}_ag"] for wi, r in zip(w, recent)))
            avg_f.append(round(qf, 1))
            avg_a.append(round(qa, 1))
            avg_m.append(round(qf - qa, 1))
        return {"games": n, "avg_for": avg_f, "avg_against": avg_a, "avg_margin": avg_m}


def _combine_quarter_matchup_features(h_q: dict[str, float], a_q: dict[str, float]) -> dict[str, float]:
    row: dict[str, float] = {}
    for k, v in h_q.items():
        row[f"hq_{k}"] = v
    for k, v in a_q.items():
        row[f"aq_{k}"] = v
    for pkey, _, _ in PERIOD_SPECS:
        row[f"diff_{pkey}_mgn_10"] = h_q[f"{pkey}_mgn_10"] - a_q[f"{pkey}_mgn_10"]
        row[f"diff_{pkey}_mgn_20"] = h_q[f"{pkey}_mgn_20"] - a_q[f"{pkey}_mgn_20"]
        row[f"diff_{pkey}_venue_mgn_10"] = h_q[f"{pkey}_venue_mgn_10"] - a_q[f"{pkey}_venue_mgn_10"]
        row[f"diff_{pkey}_win_10"] = h_q[f"{pkey}_win_10"] - a_q[f"{pkey}_win_10"]
        # Matchup-adjusted expected period points (offense vs opponent defense)
        h_proj = 0.5 * (h_q[f"{pkey}_for_10"] + a_q[f"{pkey}_ag_10"])
        a_proj = 0.5 * (a_q[f"{pkey}_for_10"] + h_q[f"{pkey}_ag_10"])
        row[f"proj_{pkey}_home_pts"] = h_proj
        row[f"proj_{pkey}_away_pts"] = a_proj
        row[f"proj_{pkey}_total"] = h_proj + a_proj
        row[f"proj_{pkey}_margin"] = h_proj - a_proj
    return row


def build_quarter_feature_dataset(
    feature_df: pd.DataFrame,
    q_df: pd.DataFrame | None = None,
) -> tuple[pd.DataFrame, list[str], dict[str, TeamQuarterState]]:
    """
    Merge multi-season 1Q-4Q linescores onto the full-game feature table and engineer
    strictly leakage-free quarter-specific rolling features + latest per-team quarter states.
    """
    if q_df is None or q_df.empty:
        q_df = fetch_multiseason_quarters(refresh_current=True)

    q_clean = q_df.copy()
    q_clean["GAME_ID"] = q_clean["game_id"].astype(str)
    q_clean = q_clean.drop_duplicates(subset=["GAME_ID"])

    base = feature_df.copy()
    base["GAME_ID"] = base["GAME_ID"].astype(str)

    merged = pd.merge(
        base,
        q_clean[["GAME_ID", "h_q1", "h_q2", "h_q3", "h_q4", "a_q1", "a_q2", "a_q3", "a_q4"]],
        on="GAME_ID",
        how="inner",
    ).sort_values(["GAME_DATE", "GAME_ID"]).reset_index(drop=True)

    states: dict[str, TeamQuarterState] = {}
    q_feat_rows: list[dict[str, float]] = []

    for r in merged.itertuples(index=False):
        h_tm = str(r.TEAM_ABBREVIATION_HOME)
        a_tm = str(r.TEAM_ABBREVIATION_AWAY)
        h_st = states.setdefault(h_tm, TeamQuarterState())
        a_st = states.setdefault(a_tm, TeamQuarterState())

        # 1) Capture PRE-GAME quarter features
        q_feat_rows.append(_combine_quarter_matchup_features(h_st.snapshot(True), a_st.snapshot(False)))

        # 2) Update POST-GAME quarter states
        hq1, hq2, hq3, hq4 = float(r.h_q1), float(r.h_q2), float(r.h_q3), float(r.h_q4)
        aq1, aq2, aq3, aq4 = float(r.a_q1), float(r.a_q2), float(r.a_q3), float(r.a_q4)
        hh1, ah1 = hq1 + hq2, aq1 + aq2
        hh2, ah2 = hq3 + hq4, aq3 + aq4

        def _make_rec(vals_f: dict[str, float], vals_a: dict[str, float]) -> dict[str, float]:
            d: dict[str, float] = {}
            for k in vals_f:
                f_v, a_v = vals_f[k], vals_a[k]
                d[f"{k}_for"] = f_v
                d[f"{k}_ag"] = a_v
                d[f"{k}_mgn"] = f_v - a_v
                d[f"{k}_win"] = 1.0 if f_v > a_v else (0.5 if f_v == a_v else 0.0)
            return d

        h_vals = {"q1": hq1, "q2": hq2, "first_half": hh1, "q3": hq3, "q4": hq4, "second_half": hh2}
        a_vals = {"q1": aq1, "q2": aq2, "first_half": ah1, "q3": aq3, "q4": aq4, "second_half": ah2}
        h_st.record(True, _make_rec(h_vals, a_vals))
        a_st.record(False, _make_rec(a_vals, h_vals))

    q_feat_df = pd.DataFrame(q_feat_rows, index=merged.index)
    core_present = [c for c in CORE_FULLGAME_FEATURES if c in merged.columns]
    q_cols = list(q_feat_df.columns)
    all_q_feature_cols = core_present + q_cols

    out = pd.concat([merged, q_feat_df], axis=1)
    # Add explicit targets for all 6 periods
    for pkey, h_expr, a_expr in [
        ("q1", out["h_q1"], out["a_q1"]),
        ("q2", out["h_q2"], out["a_q2"]),
        ("first_half", out["h_q1"] + out["h_q2"], out["a_q1"] + out["a_q2"]),
        ("q3", out["h_q3"], out["a_q3"]),
        ("q4", out["h_q4"], out["a_q4"]),
        ("second_half", out["h_q3"] + out["h_q4"], out["a_q3"] + out["a_q4"]),
    ]:
        out[f"TARGET_{pkey}_MGN"] = h_expr - a_expr
        out[f"TARGET_{pkey}_TOT"] = h_expr + a_expr
        out[f"TARGET_{pkey}_WIN"] = (h_expr > a_expr).astype(int)

    return out, all_q_feature_cols, states


def _period_feature_subset(all_cols: list[str], pkey: str) -> list[str]:
    """Select core full-game features + features relevant to this specific period (reduces noise)."""
    keep: list[str] = []
    for c in all_cols:
        if c in CORE_FULLGAME_FEATURES:
            keep.append(c)
        elif f"_{pkey}_" in c or c.startswith(f"hq_{pkey}_") or c.startswith(f"aq_{pkey}_"):
            keep.append(c)
        elif pkey in ("q1", "q2") and "_first_half_" in c:
            keep.append(c)
        elif pkey in ("q3", "q4") and "_second_half_" in c:
            keep.append(c)
    return keep


def train_and_evaluate_quarter_models(
    q_feature_df: pd.DataFrame,
    all_q_feature_cols: list[str],
) -> tuple[dict[str, Any], dict[str, Any]]:
    """
    Train & out-of-time backtest dedicated ML models for 1Q, 2Q, 1H, 3Q, 4Q, 2H.
    Saves bundle to models/nba_quarter_models.joblib and metrics to models/quarter_metrics.json.
    """
    df = q_feature_df.sort_values(["GAME_DATE", "GAME_ID"]).reset_index(drop=True)
    if len(df) > 400:
        df = df.iloc[120:].reset_index(drop=True)

    split_idx = int(len(df) * 0.80)
    w_tr = _recency_weights(df["GAME_DATE"].iloc[:split_idx], half_life_days=540.0)
    w_all = _recency_weights(df["GAME_DATE"], half_life_days=540.0)

    metrics: dict[str, Any] = {
        "trained_at_utc": datetime.now(timezone.utc).isoformat(),
        "total_games": int(len(df)),
        "val_games": int(len(df) - split_idx),
        "val_period": {
            "start": str(df["GAME_DATE"].iloc[split_idx].date()),
            "end": str(df["GAME_DATE"].iloc[-1].date()),
        },
        "periods": {},
    }

    period_models: dict[str, Any] = {}

    print("\n=== Dedicated Quarter ML Backtest (Out-of-Time Validation) ===")
    for pkey, plabel, _ in PERIOD_SPECS:
        pcols = _period_feature_subset(all_q_feature_cols, pkey)
        X_all = df[pcols].astype(float)
        X_tr, X_val = X_all.iloc[:split_idx], X_all.iloc[split_idx:]

        y_mgn = df[f"TARGET_{pkey}_MGN"].to_numpy(float)
        y_tot = df[f"TARGET_{pkey}_TOT"].to_numpy(float)
        y_win = df[f"TARGET_{pkey}_WIN"].to_numpy(int)

        # Exclude exact quarter ties when training/evaluating binary win classifier
        tr_dec = y_mgn[:split_idx] != 0
        val_dec = y_mgn[split_idx:] != 0

        # Stronger regularization for single quarters (higher variance than full game)
        is_half = pkey in ("first_half", "second_half")
        alpha_m = 1000.0 if is_half else 1400.0
        alpha_t = 2200.0 if is_half else 2600.0

        mgn_bt = BlendRegressor(alpha=alpha_m, w_linear=0.90, w_tree=0.10).fit(X_tr, y_mgn[:split_idx], sample_weight=w_tr)
        tot_bt = BlendRegressor(alpha=alpha_t, w_linear=0.90, w_tree=0.10).fit(X_tr, y_tot[:split_idx], sample_weight=w_tr)
        win_bt = BlendClassifier(w_linear=0.90, w_tree=0.10).fit(
            X_tr.iloc[tr_dec], y_win[:split_idx][tr_dec], sample_weight=w_tr[tr_dec]
        )

        m_pred = mgn_bt.predict(X_val)
        t_pred = tot_bt.predict(X_val)
        p_clf = win_bt.predict_proba(X_val)[:, 1]

        m_sigma = float(np.std(y_mgn[split_idx:] - m_pred))
        t_sigma = float(np.std(y_tot[split_idx:] - t_pred))
        p_mgn = norm.cdf(m_pred / max(m_sigma, 4.0))
        p_blend = np.clip(0.50 * p_clf + 0.50 * p_mgn, 0.08, 0.92)

        y_w_val = y_win[split_idx:][val_dec]
        p_val_dec = p_blend[val_dec]
        acc = float(accuracy_score(y_w_val, (p_val_dec >= 0.5).astype(int)))

        # High-confidence slice (prob >= 58% for single Q, >= 60% for half)
        hc_thresh = 0.10 if is_half else 0.08
        hc_mask = np.abs(p_val_dec - 0.5) >= hc_thresh
        hc_acc = float(accuracy_score(y_w_val[hc_mask], (p_val_dec[hc_mask] >= 0.5).astype(int))) if hc_mask.any() else 0.0
        hc_cov = float(hc_mask.mean())

        m_mae = float(mean_absolute_error(y_mgn[split_idx:], m_pred))
        t_mae = float(mean_absolute_error(y_tot[split_idx:], t_pred))

        metrics["periods"][pkey] = {
            "label": plabel,
            "win_accuracy": round(acc, 4),
            "high_conf_accuracy": round(hc_acc, 4),
            "high_conf_coverage": round(hc_cov, 4),
            "margin_mae": round(m_mae, 2),
            "margin_sigma": round(m_sigma, 2),
            "total_mae": round(t_mae, 2),
            "total_sigma": round(t_sigma, 2),
        }
        print(
            f"  {plabel:<4} | Win: {acc*100:.2f}% | HighConf: {hc_acc*100:.2f}% (cov {hc_cov*100:.1f}%) "
            f"| MgnMAE: {m_mae:.2f} (σ={m_sigma:.2f}) | TotMAE: {t_mae:.2f} (σ={t_sigma:.2f})"
        )

        # Fit production models on 100% of data
        all_dec = y_mgn != 0
        mgn_prod = BlendRegressor(alpha=alpha_m, w_linear=0.90, w_tree=0.10).fit(X_all, y_mgn, sample_weight=w_all)
        tot_prod = BlendRegressor(alpha=alpha_t, w_linear=0.90, w_tree=0.10).fit(X_all, y_tot, sample_weight=w_all)
        win_prod = BlendClassifier(w_linear=0.90, w_tree=0.10).fit(
            X_all.iloc[all_dec], y_win[all_dec], sample_weight=w_all[all_dec]
        )
        period_models[pkey] = {
            "feature_cols": pcols,
            "margin_model": mgn_prod,
            "total_model": tot_prod,
            "win_model": win_prod,
            "margin_sigma": m_sigma,
            "total_sigma": t_sigma,
        }

    bundle = {"periods": period_models, "metrics": metrics}
    joblib.dump(bundle, MODELS_DIR / "nba_quarter_models.joblib")
    (MODELS_DIR / "quarter_metrics.json").write_text(json.dumps(metrics, indent=2, ensure_ascii=False), encoding="utf-8")
    return bundle, metrics


def load_quarter_model_bundle(path: Path | None = None) -> dict[str, Any] | None:
    target = path or (MODELS_DIR / "nba_quarter_models.joblib")
    if not target.exists():
        return None
    return joblib.load(target)


def _quarter_tier(prob: float, is_half: bool) -> str:
    if is_half:
        return "A" if prob >= 0.63 else ("B" if prob >= 0.56 else "C")
    return "A" if prob >= 0.60 else ("B" if prob >= 0.55 else "C")


def predict_quarters_ml(
    home_team: str,
    away_team: str,
    full_feat_dict: dict[str, float],
    q_states: dict[str, TeamQuarterState],
    q_bundle: dict[str, Any],
    home_inj_pen: float = 0.0,
    away_inj_pen: float = 0.0,
    pred_home_score: float | None = None,
    pred_away_score: float | None = None,
) -> dict[str, Any]:
    """
    Predict 1Q, 2Q, 1H, 3Q, 4Q, 2H using dedicated trained ML models + live injury scaling,
    with soft reconciliation toward full-game score and per-quarter confidence tiers.
    """
    h_st = q_states.get(home_team, TeamQuarterState())
    a_st = q_states.get(away_team, TeamQuarterState())
    q_match_feats = _combine_quarter_matchup_features(h_st.snapshot(True), a_st.snapshot(False))

    combined_feats = dict(full_feat_dict)
    combined_feats.update(q_match_feats)

    raw_periods: dict[str, dict[str, Any]] = {}
    for pkey, plabel, _ in PERIOD_SPECS:
        pm = q_bundle["periods"][pkey]
        pcols: list[str] = pm["feature_cols"]
        X = pd.DataFrame([[combined_feats.get(c, 0.0) for c in pcols]], columns=pcols)

        mgn_raw = float(pm["margin_model"].predict(X)[0])
        tot_raw = float(pm["total_model"].predict(X)[0])
        p_clf = float(pm["win_model"].predict_proba(X)[0, 1])
        m_sig = max(float(pm["margin_sigma"]), 4.5)
        t_sig = max(float(pm["total_sigma"]), 5.5)

        # Period-specific live injury adjustment
        m_scale, t_scale = INJURY_PERIOD_SCALE[pkey]
        inj_m_shift = (away_inj_pen - home_inj_pen) * 0.65 * m_scale
        excess_inj = (home_inj_pen + away_inj_pen) - 2.2
        inj_t_shift = float(np.clip(-excess_inj * 0.22, -3.5, 1.5)) * t_scale

        adj_mgn = mgn_raw + inj_m_shift
        adj_tot = tot_raw + inj_t_shift

        p_mgn = float(norm.cdf(adj_mgn / m_sig))
        inj_dp = float(norm.cdf(adj_mgn / m_sig) - norm.cdf(mgn_raw / m_sig))
        p_home = float(np.clip(0.45 * np.clip(p_clf + inj_dp, 0.05, 0.95) + 0.55 * p_mgn, 0.10, 0.90))

        is_half = pkey in ("first_half", "second_half")
        pick_tm = home_team if p_home >= 0.5 else away_team
        pick_prob = p_home if p_home >= 0.5 else (1.0 - p_home)

        h_pts = round((adj_tot + adj_mgn) / 2.0, 1)
        a_pts = round((adj_tot - adj_mgn) / 2.0, 1)

        raw_periods[pkey] = {
            "home": h_pts,
            "away": a_pts,
            "margin_home": round(adj_mgn, 1),
            "total": round(adj_tot, 1),
            "home_win_prob": round(p_home, 4),
            "pick_team": pick_tm,
            "pick_ko": team_ko(pick_tm),
            "pick_prob": round(pick_prob, 4),
            "tier": _quarter_tier(pick_prob, is_half),
            "margin_sigma": round(m_sig, 2),
            "total_sigma": round(t_sig, 2),
            "fair_home_spread": round(-adj_mgn * 2) / 2,
        }

    # Softly reconcile 1Q+2Q+3Q+4Q totals toward full-game model (35% anchor) so quarters stay realistic
    if pred_home_score is not None and pred_away_score is not None:
        q_sum_h = sum(raw_periods[k]["home"] for k in ("q1", "q2", "q3", "q4"))
        q_sum_a = sum(raw_periods[k]["away"] for k in ("q1", "q2", "q3", "q4"))
        if q_sum_h > 40 and q_sum_a > 40:
            blend_h = 0.65 * q_sum_h + 0.35 * pred_home_score
            blend_a = 0.65 * q_sum_a + 0.35 * pred_away_score
            rh = blend_h / q_sum_h
            ra = blend_a / q_sum_a
            for k in ("q1", "q2", "q3", "q4"):
                nh = round(raw_periods[k]["home"] * rh, 1)
                na = round(raw_periods[k]["away"] * ra, 1)
                nm = round(nh - na, 1)
                nt = round(nh + na, 1)
                raw_periods[k]["home"] = nh
                raw_periods[k]["away"] = na
                raw_periods[k]["margin_home"] = nm
                raw_periods[k]["total"] = nt
                raw_periods[k]["fair_home_spread"] = round(-nm * 2) / 2

    # Identify the single sharpest sniper quarter pick for this game
    best_q = max(
        [(k, raw_periods[k]) for k in ("q1", "q2", "first_half", "q3", "q4", "second_half")],
        key=lambda kv: kv[1]["pick_prob"] + (0.015 if kv[0] in ("first_half", "second_half") else 0.0),
    )
    label_map = {"q1": "1Q", "q2": "2Q", "first_half": "전반(1H)", "q3": "3Q", "q4": "4Q", "second_half": "후반(2H)"}

    raw_periods["best_quarter_pick"] = {
        "period": best_q[0],
        "label": label_map[best_q[0]],
        "pick_team": best_q[1]["pick_team"],
        "pick_ko": best_q[1]["pick_ko"],
        "pick_prob": best_q[1]["pick_prob"],
        "tier": best_q[1]["tier"],
        "margin_home": best_q[1]["margin_home"],
        "total": best_q[1]["total"],
    }
    raw_periods["home_profile"] = h_st.profile_summary()
    raw_periods["away_profile"] = a_st.profile_summary()
    raw_periods["model_type"] = "Dedicated Quarter ML (7,013G)"
    return raw_periods


if __name__ == "__main__":
    from src.data.fetch_nba import fetch_all_seasons
    from src.features.engineer import build_feature_dataset

    games_df = fetch_all_seasons(refresh_current=False)
    feat_df, _, _, _ = build_feature_dataset(games_df)
    q_feat_df, q_cols, _ = build_quarter_feature_dataset(feat_df)
    print(f"[INFO] Built quarter ML dataset: {len(q_feat_df)} games, {len(q_cols)} total features")
    train_and_evaluate_quarter_models(q_feat_df, q_cols)
