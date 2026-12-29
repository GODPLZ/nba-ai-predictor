from __future__ import annotations

import json
from concurrent.futures import ThreadPoolExecutor, as_completed
from datetime import datetime, timedelta, timezone
from typing import Any

import numpy as np
import pandas as pd
import requests
from scipy.stats import norm
from sklearn.metrics import accuracy_score, mean_absolute_error

from config.settings import DOCS_DIR, MODELS_DIR, PREDICTIONS_DIR, RAW_DIR
from src.features.advanced import compute_league_odds_buckets, save_odds_buckets_entry
from src.features.engineer import build_feature_dataset, build_live_feature_row
from src.kr.teams import (
    KR_LEAGUES,
    NAVER_HEADERS,
    NAVER_SCHED_URL,
    fetch_naver_schedule,
    kr_team_ko,
    normalize_kr_team,
)
from src.models.train import BlendClassifier, BlendRegressor, _recency_weights

KST = timezone(timedelta(hours=9))


def _fetch_bball_record(league_key: str, game: dict[str, Any]) -> dict[str, Any] | None:
    gid = str(game.get("gameId", ""))
    h_code = normalize_kr_team(league_key, game.get("homeTeamName", ""))
    a_code = normalize_kr_team(league_key, game.get("awayTeamName", ""))
    if not gid or not h_code or not a_code or h_code == a_code:
        return None

    try:
        r = requests.get(f"{NAVER_SCHED_URL}/{gid}/record", headers=NAVER_HEADERS, timeout=12)
        if r.status_code != 200:
            return None
        rec = r.json().get("result", {}).get("recordData") or {}
    except Exception:
        return None

    h_stat = rec.get("home") or {}
    a_stat = rec.get("away") or {}
    if not h_stat or not a_stat:
        return None

    def _f(d: dict, k: str, default: float = 0.0) -> float:
        try:
            v = d.get(k, default)
            return float(v if v is not None else default)
        except (TypeError, ValueError):
            return default

    # Naver basketball: fg/fgA = 2PT, threep/threepA = 3PT, normalFg/normalFgA = total FG (if present)
    h_fgm = _f(h_stat, "normalFg") or (_f(h_stat, "fg") + _f(h_stat, "threep"))
    h_fga = _f(h_stat, "normalFgA") or (_f(h_stat, "fgA") + _f(h_stat, "threepA"))
    a_fgm = _f(a_stat, "normalFg") or (_f(a_stat, "fg") + _f(a_stat, "threep"))
    a_fga = _f(a_stat, "normalFgA") or (_f(a_stat, "fgA") + _f(a_stat, "threepA"))

    h_pts = _f(rec, "homeScore") or _f(h_stat, "score") or float(game.get("homeTeamScore") or 0)
    a_pts = _f(rec, "awayScore") or _f(a_stat, "score") or float(game.get("awayTeamScore") or 0)
    if h_pts < 25 or a_pts < 25 or h_fga <= 0 or a_fga <= 0:
        return None

    g_date = str(game.get("gameDate", ""))[:10]
    dt = datetime.strptime(g_date, "%Y-%m-%d")
    sy = dt.year if dt.month >= 9 else dt.year - 1

    return {
        "GAME_ID": gid,
        "GAME_DATE": g_date,
        "SEASON": f"{sy}-{str(sy + 1)[-2:]}",
        "TEAM_ABBREVIATION_HOME": h_code,
        "TEAM_ABBREVIATION_AWAY": a_code,
        "PTS_HOME": h_pts, "PTS_AWAY": a_pts,
        "FGM_HOME": h_fgm, "FGA_HOME": h_fga,
        "FG3M_HOME": _f(h_stat, "threep"), "FG3A_HOME": _f(h_stat, "threepA"),
        "FTM_HOME": _f(h_stat, "ft"), "FTA_HOME": _f(h_stat, "ftA"),
        "OREB_HOME": _f(h_stat, "oR"), "DREB_HOME": _f(h_stat, "dR"),
        "TOV_HOME": _f(h_stat, "to"),
        "FGM_AWAY": a_fgm, "FGA_AWAY": a_fga,
        "FG3M_AWAY": _f(a_stat, "threep"), "FG3A_AWAY": _f(a_stat, "threepA"),
        "FTM_AWAY": _f(a_stat, "ft"), "FTA_AWAY": _f(a_stat, "ftA"),
        "OREB_AWAY": _f(a_stat, "oR"), "DREB_AWAY": _f(a_stat, "dR"),
        "TOV_AWAY": _f(a_stat, "to"),
        "H_Q1": _f(rec, "homeQ1Score"), "H_Q2": _f(rec, "homeQ2Score"),
        "H_Q3": _f(rec, "homeQ3Score"), "H_Q4": _f(rec, "homeQ4Score"),
        "A_Q1": _f(rec, "awayQ1Score"), "A_Q2": _f(rec, "awayQ2Score"),
        "A_Q3": _f(rec, "awayQ3Score"), "A_Q4": _f(rec, "awayQ4Score"),
    }


def fetch_kr_basketball_history(league_key: str, seasons_back: int = 3) -> pd.DataFrame:
    cache_path = RAW_DIR / f"kr_{league_key}_gamelogs.csv"
    existing = pd.DataFrame()
    existing_ids: set[str] = set()
    if cache_path.exists():
        try:
            existing = pd.read_csv(cache_path, dtype={"GAME_ID": str})
            existing_ids = set(existing["GAME_ID"].astype(str))
        except Exception:
            existing = pd.DataFrame()

    now_kst = datetime.now(KST).date()
    windows: list[tuple[str, str]] = []
    if existing.empty:
        cur_sy = now_kst.year if now_kst.month >= 10 else now_kst.year - 1
        for sy in range(cur_sy - seasons_back + 1, cur_sy + 1):
            for (y, m) in [(sy, 10), (sy, 11), (sy, 12), (sy + 1, 1), (sy + 1, 2), (sy + 1, 3), (sy + 1, 4), (sy + 1, 5)]:
                d_s = datetime(y, m, 1).date()
                if d_s > now_kst:
                    continue
                d_e = min(now_kst, (d_s.replace(day=28) + timedelta(days=4)).replace(day=1) - timedelta(days=1))
                windows.append((d_s.strftime("%Y-%m-%d"), d_e.strftime("%Y-%m-%d")))
    else:
        windows.append(((now_kst - timedelta(days=12)).strftime("%Y-%m-%d"), now_kst.strftime("%Y-%m-%d")))

    raw_games: list[dict[str, Any]] = []
    with ThreadPoolExecutor(max_workers=8) as pool:
        futs = [pool.submit(fetch_naver_schedule, league_key, a, b) for a, b in windows]
        for f in as_completed(futs):
            raw_games.extend(f.result())

    to_fetch, seen = [], set()
    for g in raw_games:
        gid = str(g.get("gameId", ""))
        if not gid or gid in existing_ids or gid in seen or g.get("statusCode") != "RESULT":
            continue
        seen.add(gid)
        to_fetch.append(g)

    new_rows: list[dict[str, Any]] = []
    if to_fetch:
        print(f"[{league_key.upper()}] Fetching {len(to_fetch)} completed boxscores...")
        with ThreadPoolExecutor(max_workers=15) as pool:
            futs = [pool.submit(_fetch_bball_record, league_key, g) for g in to_fetch]
            for f in as_completed(futs):
                res = f.result()
                if res:
                    new_rows.append(res)

    if new_rows:
        combined = pd.concat([existing, pd.DataFrame(new_rows)], ignore_index=True) if not existing.empty else pd.DataFrame(new_rows)
        combined = combined.drop_duplicates(subset=["GAME_ID"]).sort_values(["GAME_DATE", "GAME_ID"]).reset_index(drop=True)
        combined.to_csv(cache_path, index=False)
    else:
        combined = existing

    if combined.empty:
        raise RuntimeError(f"No historical games found for {league_key}")

    m = combined.copy()
    m["GAME_DATE"] = pd.to_datetime(m["GAME_DATE"])
    m["SEASON_TYPE"] = "Regular Season"
    m["IS_PLAYOFFS"] = 0

    for side in ("HOME", "AWAY"):
        poss = np.maximum(m[f"FGA_{side}"] + 0.44 * m[f"FTA_{side}"] - m[f"OREB_{side}"] + m[f"TOV_{side}"], 1.0)
        m[f"POSS_{side}"] = poss
        m[f"EFG_PCT_{side}"] = np.where(m[f"FGA_{side}"] > 0, (m[f"FGM_{side}"] + 0.5 * m[f"FG3M_{side}"]) / m[f"FGA_{side}"], 0.48)
        m[f"TOV_PCT_{side}"] = m[f"TOV_{side}"] / poss
        m[f"FTR_{side}"] = np.where(m[f"FGA_{side}"] > 0, m[f"FTA_{side}"] / m[f"FGA_{side}"], 0.24)
        m[f"FG3_RATE_{side}"] = np.where(m[f"FGA_{side}"] > 0, m[f"FG3A_{side}"] / m[f"FGA_{side}"], 0.35)
        m[f"FG3_PCT_CALC_{side}"] = np.where(m[f"FG3A_{side}"] > 0, m[f"FG3M_{side}"] / m[f"FG3A_{side}"], 0.32)
        m[f"FT_PCT_CALC_{side}"] = np.where(m[f"FTA_{side}"] > 0, m[f"FTM_{side}"] / m[f"FTA_{side}"], 0.74)

    m["GAME_POSS"] = 0.5 * (m["POSS_HOME"] + m["POSS_AWAY"])
    m["PACE"] = m["GAME_POSS"].clip(54.0, 92.0)
    m["ORTG_HOME"] = 100.0 * m["PTS_HOME"] / m["GAME_POSS"]
    m["DRTG_HOME"] = 100.0 * m["PTS_AWAY"] / m["GAME_POSS"]
    m["NETRTG_HOME"] = m["ORTG_HOME"] - m["DRTG_HOME"]
    m["ORTG_AWAY"] = m["DRTG_HOME"]
    m["DRTG_AWAY"] = m["ORTG_HOME"]
    m["NETRTG_AWAY"] = -m["NETRTG_HOME"]
    m["ORB_PCT_HOME"] = np.where((m["OREB_HOME"] + m["DREB_AWAY"]) > 0, m["OREB_HOME"] / (m["OREB_HOME"] + m["DREB_AWAY"]), 0.27)
    m["ORB_PCT_AWAY"] = np.where((m["OREB_AWAY"] + m["DREB_HOME"]) > 0, m["OREB_AWAY"] / (m["OREB_AWAY"] + m["DREB_HOME"]), 0.27)
    m["HOME_WIN"] = (m["PTS_HOME"] > m["PTS_AWAY"]).astype(int)
    m["POINT_MARGIN"] = m["PTS_HOME"] - m["PTS_AWAY"]
    m["TOTAL_POINTS"] = m["PTS_HOME"] + m["PTS_AWAY"]
    return m.sort_values(["GAME_DATE", "GAME_ID"]).reset_index(drop=True)


def _build_quarter_patterns(league_key: str, df: pd.DataFrame) -> dict[str, Any]:
    valid = (df["H_Q1"] > 0) & (df["H_Q2"] > 0) & (df["H_Q3"] > 0) & (df["H_Q4"] > 0) & (df["A_Q1"] > 0)
    sub = df[valid].copy()
    for q in (1, 2, 3, 4):
        sub[f"q{q}_tot"] = sub[f"H_Q{q}"] + sub[f"A_Q{q}"]
        sub[f"q{q}_mgn"] = sub[f"H_Q{q}"] - sub[f"A_Q{q}"]
    sub["h1_tot"] = sub["q1_tot"] + sub["q2_tot"]
    sub["h1_mgn"] = sub["q1_mgn"] + sub["q2_mgn"]
    sub["cum3_mgn"] = sub["h1_mgn"] + sub["q3_mgn"]

    base = {
        "total_games": int(len(sub)),
        "avg_q1_total": round(float(sub["q1_tot"].mean()), 1),
        "avg_q2_total": round(float(sub["q2_tot"].mean()), 1),
        "avg_q3_total": round(float(sub["q3_tot"].mean()), 1),
        "avg_q4_total": round(float(sub["q4_tot"].mean()), 1),
        "avg_1h_total": round(float(sub["h1_tot"].mean()), 1),
    }

    is_w = league_key == "wkbl"
    q_specs = [("25↓", None, 25), ("26~30", 26, 30), ("31~35", 31, 35), ("36~40", 36, 40), ("41+", 41, None)] if is_w else [
        ("33↓", None, 33), ("34~38", 34, 38), ("39~43", 39, 43), ("44~48", 44, 48), ("49+", 49, None)
    ]
    h1_specs = [("57↓", None, 57), ("58~64", 58, 64), ("65~71", 65, 71), ("72~78", 72, 78), ("79+", 79, None)] if is_w else [
        ("71↓", None, 71), ("72~79", 72, 79), ("80~87", 80, 87), ("88~95", 88, 95), ("96+", 96, None)
    ]
    m_specs = [("원정+8↑", None, -8), ("원정+4~7", -7, -4), ("박빙", -3, 3), ("홈+4~7", 4, 7), ("홈+8↑", 8, None)]
    c3_specs = [("원정+12↑", None, -12), ("원정+6~11", -11, -6), ("박빙", -5, 5), ("홈+6~11", 6, 11), ("홈+12↑", 12, None)]

    def _tb(cp: str, cn: str, lg: float, sp: list) -> list[dict]:
        res = []
        for lbl, lo, hi in sp:
            m = pd.Series(True, index=sub.index)
            if lo is not None: m &= sub[cp] >= lo
            if hi is not None: m &= sub[cp] <= hi
            g = sub[m]
            if not len(g):
                res.append({"label": lbl, "min": lo, "max": hi, "games": 0})
                continue
            nxt, prv = g[cn].to_numpy(float), g[cp].to_numpy(float)
            avg_n = float(np.mean(nxt))
            res.append({
                "label": lbl, "min": lo, "max": hi, "games": int(len(g)),
                "avg_next_total": round(avg_n, 1),
                "delta_vs_league": round(avg_n - lg, 1),
                "drop_below_prev_pct": round(float(np.mean(nxt < prv)) * 100.0, 1),
                "over_league_avg_pct": round(float(np.mean(nxt > lg)) * 100.0, 1),
            })
        return res

    def _mb(cp: str, cn: str, cnt: str, sp: list) -> list[dict]:
        res = []
        for lbl, lo, hi in sp:
            m = pd.Series(True, index=sub.index)
            if lo is not None: m &= sub[cp] >= lo
            if hi is not None: m &= sub[cp] <= hi
            g = sub[m]
            if not len(g):
                res.append({"label": lbl, "min": lo, "max": hi, "games": 0})
                continue
            nm, pm, nt = g[cn].to_numpy(float), g[cp].to_numpy(float), g[cnt].to_numpy(float)
            dec = nm != 0
            hwp = float(np.mean(nm[dec] > 0)) * 100.0 if dec.any() else 50.0
            hl = (pm != 0) & dec
            bb = float(np.mean(((pm[hl] > 0) & (nm[hl] < 0)) | ((pm[hl] < 0) & (nm[hl] > 0)))) * 100.0 if hl.any() else 50.0
            res.append({
                "label": lbl, "min": lo, "max": hi, "games": int(len(g)),
                "home_win_next_pct": round(hwp, 1), "away_win_next_pct": round(100.0 - hwp, 1),
                "trailing_bounceback_pct": round(bb, 1),
                "avg_next_margin_home": round(float(np.mean(nm)), 2),
                "avg_next_total": round(float(np.mean(nt)), 1),
            })
        return res

    payload = {
        "league": league_key.upper(),
        "updated_kst": datetime.now(KST).strftime("%Y-%m-%d %H:%M KST"),
        "baselines": base,
        "q1_to_q2": {"by_total": _tb("q1_tot", "q2_tot", base["avg_q2_total"], q_specs), "by_margin": _mb("q1_mgn", "q2_mgn", "q2_tot", m_specs)},
        "h1_to_q3": {"by_total": _tb("h1_tot", "q3_tot", base["avg_q3_total"], h1_specs), "by_margin": _mb("h1_mgn", "q3_mgn", "q3_tot", m_specs)},
        "q3_to_q4": {"by_total": _tb("q3_tot", "q4_tot", base["avg_q4_total"], q_specs), "by_cum_margin": _mb("cum3_mgn", "q4_mgn", "q4_tot", c3_specs)},
    }
    (DOCS_DIR / f"kr_{league_key}_patterns.json").write_text(json.dumps(payload, indent=2, ensure_ascii=False), encoding="utf-8")
    return payload


def run_kr_basketball_league(league_key: str) -> dict[str, Any]:
    """Train & predict one Korean basketball league ('kbl' or 'wkbl')."""
    df_raw = fetch_kr_basketball_history(league_key, seasons_back=3)
    feat_df, feat_cols, team_states, elo_ratings = build_feature_dataset(df_raw)
    df = feat_df.sort_values(["GAME_DATE", "GAME_ID"]).reset_index(drop=True)
    if len(df) > 100:
        df = df.iloc[30:].reset_index(drop=True)

    # Compact high-signal feature set to avoid small-sample overfitting (WKBL has ~120g, KBL ~670g)
    core_cols = [
        c for c in feat_cols
        if any(k in c for k in (
            "elo_", "diff_netrtg_", "diff_margin_", "diff_win_", "exp_pace",
            "proj_", "sum_pts_", "rest_days", "is_b2b", "diff_efg_10",
            "h_netrtg_10", "a_netrtg_10", "h_ortg_10", "a_ortg_10", "h_drtg_10", "a_drtg_10",
        ))
    ]
    X_all = df[core_cols].astype(float)
    y_win = df["HOME_WIN"].to_numpy(int)
    y_mgn = df["POINT_MARGIN"].to_numpy(float)
    y_tot = df["TOTAL_POINTS"].to_numpy(float)

    split = int(len(df) * 0.80)
    w_tr = _recency_weights(df["GAME_DATE"].iloc[:split], half_life_days=365.0)
    win_bt = BlendClassifier(w_linear=0.95, w_tree=0.05).fit(X_all.iloc[:split], y_win[:split], sample_weight=w_tr)
    mgn_bt = BlendRegressor(alpha=1200.0, w_linear=0.95, w_tree=0.05).fit(X_all.iloc[:split], y_mgn[:split], sample_weight=w_tr)
    tot_bt = BlendRegressor(alpha=1600.0, w_linear=0.95, w_tree=0.05).fit(X_all.iloc[:split], y_tot[:split], sample_weight=w_tr)

    p_val_clf = win_bt.predict_proba(X_all.iloc[split:])[:, 1]
    m_val = mgn_bt.predict(X_all.iloc[split:])
    t_val = tot_bt.predict(X_all.iloc[split:])
    m_sigma = max(float(np.std(y_mgn[split:] - m_val)), 7.5)
    t_sigma = max(float(np.std(y_tot[split:] - t_val)), 10.0)
    p_val_elo = X_all.iloc[split:]["elo_win_prob"].to_numpy(float)
    p_val = np.clip(0.45 * p_val_clf + 0.30 * norm.cdf(m_val / m_sigma) + 0.25 * p_val_elo, 0.08, 0.92)

    hc_mask = np.abs(p_val - 0.5) >= 0.10
    metrics = {
        "league": league_key.upper(),
        "total_games": int(len(df)),
        "val_games": int(len(df) - split),
        "val_period": {"start": str(df["GAME_DATE"].iloc[split].date()), "end": str(df["GAME_DATE"].iloc[-1].date())},
        "win_model": {
            "accuracy": round(float(accuracy_score(y_win[split:], (p_val >= 0.5).astype(int))), 4),
            "elo_baseline_accuracy": round(float(accuracy_score(y_win[split:], (p_val_elo >= 0.5).astype(int))), 4),
            "high_conf_accuracy": round(float(accuracy_score(y_win[split:][hc_mask], (p_val[hc_mask] >= 0.5).astype(int))), 4) if hc_mask.any() else 0.0,
            "high_conf_coverage": round(float(hc_mask.mean()), 4),
        },
        "spread_model": {"mae": round(float(mean_absolute_error(y_mgn[split:], m_val)), 2), "residual_sigma": round(m_sigma, 2)},
        "total_model": {"mae": round(float(mean_absolute_error(y_tot[split:], t_val)), 2), "residual_sigma": round(t_sigma, 2)},
    }
    print(
        f"[{league_key.upper()} BACKTEST] {len(df)}G (val {len(df)-split}G) | "
        f"Win: {metrics['win_model']['accuracy']*100:.1f}% (Elo {metrics['win_model']['elo_baseline_accuracy']*100:.1f}%, HC {metrics['win_model']['high_conf_accuracy']*100:.1f}%) | "
        f"Spread MAE: {metrics['spread_model']['mae']} | Total MAE: {metrics['total_model']['mae']}"
    )

    # Fit production models on 100% of data
    w_all = _recency_weights(df["GAME_DATE"], half_life_days=365.0)
    win_prod = BlendClassifier(w_linear=0.95, w_tree=0.05).fit(X_all, y_win, sample_weight=w_all)
    mgn_prod = BlendRegressor(alpha=1200.0, w_linear=0.95, w_tree=0.05).fit(X_all, y_mgn, sample_weight=w_all)
    tot_prod = BlendRegressor(alpha=1600.0, w_linear=0.95, w_tree=0.05).fit(X_all, y_tot, sample_weight=w_all)

    # Save strictly out-of-sample empirical odds-bucket calibration for KBL/WKBL
    try:
        bk = compute_league_odds_buckets(
            probs_home=df["elo_win_prob"].to_numpy(dtype=float),
            home_wins=y_win,
            margins_home=y_mgn,
            totals=y_tot,
            league_label=KR_LEAGUES[league_key]["label"],
        )
        save_odds_buckets_entry(league_key, bk)
    except Exception as exc:
        print(f"[WARN] Could not save {league_key} odds buckets: {exc}")

    # Quarter patterns & team profiles
    _build_quarter_patterns(league_key, df_raw)
    valid_q = (df_raw["H_Q1"] > 0) & (df_raw["H_Q4"] > 0)
    q_prior = np.array([16.5, 16.3, 16.5, 16.2] if league_key == "wkbl" else [20.2, 20.0, 20.1, 19.7])
    q_share_prior = q_prior / q_prior.sum()
    t_q_recs: dict[str, list[dict[str, np.ndarray]]] = {}
    for r in df_raw[valid_q].itertuples(index=False):
        hq = np.array([r.H_Q1, r.H_Q2, r.H_Q3, r.H_Q4], float)
        aq = np.array([r.A_Q1, r.A_Q2, r.A_Q3, r.A_Q4], float)
        t_q_recs.setdefault(str(r.TEAM_ABBREVIATION_HOME), []).append({"f": hq, "a": aq})
        t_q_recs.setdefault(str(r.TEAM_ABBREVIATION_AWAY), []).append({"f": aq, "a": hq})
    q_profiles = {}
    for tm, recs in t_q_recs.items():
        rec = recs[-20:]
        n = len(rec)
        wt = np.exp(np.linspace(-0.7, 0.0, n)); wt /= wt.sum()
        qf = (n / (n + 5.0)) * sum(wi * x["f"] for wi, x in zip(wt, rec)) + (5.0 / (n + 5.0)) * q_prior
        qa = (n / (n + 5.0)) * sum(wi * x["a"] for wi, x in zip(wt, rec)) + (5.0 / (n + 5.0)) * q_prior
        q_profiles[tm] = {
            "games": n, "avg_for": [round(float(x), 1) for x in qf],
            "avg_against": [round(float(x), 1) for x in qa],
            "avg_margin": [round(float(f - a), 1) for f, a in zip(qf, qa)],
            "for_share": (qf / qf.sum()).tolist(), "against_share": (qa / qa.sum()).tolist(),
        }

    # Fetch upcoming slate (today ~ +2 days, pick first date with uncompleted games or today)
    now_kst = datetime.now(KST).date()
    slate_date = now_kst.strftime("%Y-%m-%d")
    upcoming: list[dict[str, Any]] = []
    for off in range(0, 4):
        d = (now_kst + timedelta(days=off)).strftime("%Y-%m-%d")
        raw = fetch_naver_schedule(league_key, d, d)
        parsed = []
        for g in raw:
            hc = normalize_kr_team(league_key, g.get("homeTeamName", ""))
            ac = normalize_kr_team(league_key, g.get("awayTeamName", ""))
            if not hc or not ac:
                continue
            dt_s = str(g.get("gameDateTime", ""))
            parsed.append({
                "game_key": f"{league_key.upper()}_{d.replace('-', '')}_{ac}@{hc}",
                "naver_id": str(g.get("gameId", "")),
                "us_date": d,
                "tipoff_kst": f"{d[5:].replace('-', '/')} {dt_s[11:16]} KST" if len(dt_s) >= 16 else d,
                "home_team": hc, "away_team": ac,
                "home_ko": kr_team_ko(league_key, hc), "away_ko": kr_team_ko(league_key, ac),
                "status": g.get("statusCode", "BEFORE"),
            })
        if parsed and any(x["status"] != "RESULT" for x in parsed):
            slate_date, upcoming = d, parsed
            break
        if parsed and not upcoming:
            slate_date, upcoming = d, parsed

    preds: list[dict[str, Any]] = []
    q_sig = 5.4 if league_key == "wkbl" else 6.0
    h_sig = 7.6 if league_key == "wkbl" else 8.5

    for g in upcoming:
        h, a = g["home_team"], g["away_team"]
        feat = build_live_feature_row(team_states, elo_ratings, h, a, slate_date, is_playoffs=0)
        X = pd.DataFrame([[feat[c] for c in core_cols]], columns=core_cols)

        p_clf = float(win_prod.predict_proba(X)[0, 1])
        pred_mgn = float(mgn_prod.predict(X)[0])
        pred_tot = float(tot_prod.predict(X)[0])
        p_home = float(np.clip(0.45 * p_clf + 0.30 * float(norm.cdf(pred_mgn / m_sigma)) + 0.25 * feat["elo_win_prob"], 0.10, 0.90))

        pred_h = round((pred_tot + pred_mgn) / 2.0, 1)
        pred_a = round((pred_tot - pred_mgn) / 2.0, 1)
        pick_tm = h if p_home >= 0.5 else a
        pick_prob = p_home if p_home >= 0.5 else 1.0 - p_home
        tier = "A" if pick_prob >= 0.65 else ("B" if pick_prob >= 0.57 else "C")

        hp, ap = q_profiles.get(h), q_profiles.get(a)
        h_sh = 0.6 * (np.array(hp["for_share"]) if hp else q_share_prior) + 0.4 * (np.array(ap["against_share"]) if ap else q_share_prior)
        a_sh = 0.6 * (np.array(ap["for_share"]) if ap else q_share_prior) + 0.4 * (np.array(hp["against_share"]) if hp else q_share_prior)
        h_sh /= h_sh.sum(); a_sh /= a_sh.sum()
        hq, aq = pred_h * h_sh, pred_a * a_sh

        def _pk(hs: float, as_: float, sig: float) -> dict[str, Any]:
            mg = hs - as_
            ph = float(np.clip(norm.cdf(mg / sig), 0.12, 0.88))
            pt = h if ph >= 0.5 else a
            pp = ph if ph >= 0.5 else 1.0 - ph
            return {
                "home": round(float(hs), 1), "away": round(float(as_), 1),
                "margin_home": round(float(mg), 1), "total": round(float(hs + as_), 1),
                "home_win_prob": round(ph, 4), "pick_team": pt, "pick_ko": kr_team_ko(league_key, pt),
                "pick_prob": round(pp, 4), "tier": "A" if pp >= 0.62 else ("B" if pp >= 0.56 else "C"),
                "margin_sigma": sig, "total_sigma": round(sig * 1.25, 1),
            }

        def _last5(tm: str) -> list[dict[str, Any]]:
            sub = df_raw[(df_raw["TEAM_ABBREVIATION_HOME"] == tm) | (df_raw["TEAM_ABBREVIATION_AWAY"] == tm)].tail(5)
            out = []
            for r in sub.itertuples(index=False):
                ih = str(r.TEAM_ABBREVIATION_HOME) == tm
                opp = str(r.TEAM_ABBREVIATION_AWAY) if ih else str(r.TEAM_ABBREVIATION_HOME)
                pf, pa = (int(r.PTS_HOME), int(r.PTS_AWAY)) if ih else (int(r.PTS_AWAY), int(r.PTS_HOME))
                out.append({"date": str(r.GAME_DATE)[:10], "opp": kr_team_ko(league_key, opp), "wl": "W" if pf > pa else "L", "score": f"{pf}-{pa}"})
            return list(reversed(out))

        # Empirical H2H & Naver Preview (teamVsTeam + top player) + Pro Signal Tags
        h2h_sub = df_raw[
            ((df_raw["TEAM_ABBREVIATION_HOME"] == h) & (df_raw["TEAM_ABBREVIATION_AWAY"] == a))
            | ((df_raw["TEAM_ABBREVIATION_HOME"] == a) & (df_raw["TEAM_ABBREVIATION_AWAY"] == h))
        ].tail(6)
        h2h_hw = sum(
            1 for r in h2h_sub.itertuples(index=False)
            if (str(r.TEAM_ABBREVIATION_HOME) == h and r.PTS_HOME > r.PTS_AWAY)
            or (str(r.TEAM_ABBREVIATION_AWAY) == h and r.PTS_AWAY > r.PTS_HOME)
        )
        h2h_n = int(len(h2h_sub))
        h2h_avg_tot = round(float((h2h_sub["PTS_HOME"] + h2h_sub["PTS_AWAY"]).mean()), 1) if h2h_n else None

        naver_h2h: dict[str, Any] = {}
        try:
            rp = requests.get(f"{NAVER_SCHED_URL}/{g['naver_id']}/preview", headers=NAVER_HEADERS, timeout=8)
            if rp.status_code == 200:
                pv = rp.json().get("result", {}).get("previewData") or {}
                tvt = pv.get("teamVsTeam") or {}
                if tvt.get("home") and tvt.get("away"):
                    naver_h2h = {
                        "home_avg": tvt["home"].get("vsScoreAvg"),
                        "away_avg": tvt["away"].get("vsScoreAvg"),
                        "home_fg_pct": tvt["home"].get("vsFieldGoalsPct"),
                        "away_fg_pct": tvt["away"].get("vsFieldGoalsPct"),
                    }
        except Exception:
            pass

        sig_tags: list[str] = []
        if feat["h_is_b2b"] >= 1.0:
            sig_tags.append(f"{g['home_ko']} 백투백 피로")
        if feat["a_is_b2b"] >= 1.0:
            sig_tags.append(f"{g['away_ko']} 백투백 피로")
        if h2h_n >= 3:
            sig_tags.append(f"최근 맞대결 {g['home_ko']} {h2h_hw}승{h2h_n - h2h_hw}패 (평균 {h2h_avg_tot}점)")
        h_str = int(feat.get("h_streak_signed", 0))
        a_str = int(feat.get("a_streak_signed", 0))
        if abs(h_str) >= 3:
            sig_tags.append(f"{g['home_ko']} {abs(h_str)}{'연승' if h_str > 0 else '연패'}")
        if abs(a_str) >= 3:
            sig_tags.append(f"{g['away_ko']} {abs(a_str)}{'연승' if a_str > 0 else '연패'}")
        if abs(feat.get("clash_orb_diff", 0.0)) >= 0.06:
            tm_orb = g["home_ko"] if feat["clash_orb_diff"] > 0 else g["away_ko"]
            sig_tags.append(f"공격리바운드 상성 {tm_orb} 우세")

        preds.append({
            "league": league_key.upper(),
            "sport": "basketball",
            "game_key": g["game_key"], "naver_id": g["naver_id"],
            "us_date": slate_date, "tipoff_kst": g["tipoff_kst"],
            "home_team": h, "away_team": a,
            "home_ko": g["home_ko"], "away_ko": g["away_ko"],
            "elo_home": round(feat["elo_home"], 1), "elo_away": round(feat["elo_away"], 1),
            "pred_home_score": pred_h, "pred_away_score": pred_a,
            "pred_margin_home": round(pred_mgn, 1), "pred_total": round(pred_tot, 1),
            "moneyline": {
                "home_win_prob": round(p_home, 4), "away_win_prob": round(1.0 - p_home, 4),
                "pick_team": pick_tm, "pick_ko": kr_team_ko(league_key, pick_tm),
                "pick_prob": round(pick_prob, 4), "tier": tier,
            },
            "spread": {"fair_home_spread": round(-pred_mgn * 2) / 2, "pred_home_margin": round(pred_mgn, 1), "sigma": round(m_sigma, 2)},
            "total": {"pred_total": round(pred_tot, 1), "sigma": round(t_sigma, 2)},
            "signals": {
                "h2h_n": h2h_n,
                "h2h_home_wins": h2h_hw,
                "h2h_avg_total": h2h_avg_tot,
                "h_streak": h_str,
                "a_streak": a_str,
                "h_margin_std": round(feat.get("h_margin_std_10", 10.0), 1),
                "a_margin_std": round(feat.get("a_margin_std_10", 10.0), 1),
                "naver_h2h": naver_h2h,
                "tags": sig_tags,
            },
            "context": {
                "home_rest_days": int(feat["h_rest_days"]), "away_rest_days": int(feat["a_rest_days"]),
                "home_b2b": bool(feat["h_is_b2b"] >= 1.0), "away_b2b": bool(feat["a_is_b2b"] >= 1.0),
                "exp_pace": round(feat["exp_pace_ewm"], 1),
                "notes": [n for n in [f"{g['home_ko']} 백투백" if feat["h_is_b2b"] >= 1 else "", f"{g['away_ko']} 백투백" if feat["a_is_b2b"] >= 1 else ""] if n],
            },
            "quarters": {
                "q1": _pk(hq[0], aq[0], q_sig), "q2": _pk(hq[1], aq[1], q_sig),
                "q3": _pk(hq[2], aq[2], q_sig), "q4": _pk(hq[3], aq[3], q_sig + 0.3),
                "first_half": _pk(hq[0] + hq[1], aq[0] + aq[1], h_sig),
                "second_half": _pk(hq[2] + hq[3], aq[2] + aq[3], h_sig + 0.3),
                "home_profile": hp, "away_profile": ap,
            },
            "deep_stats": {
                "home_last5": _last5(h), "away_last5": _last5(a),
                "team_compare": {
                    "home": {"ortg_10": round(feat["h_ortg_10"], 1), "drtg_10": round(feat["h_drtg_10"], 1), "netrtg_10": round(feat["h_netrtg_10"], 1), "efg_pct_10": round(feat["h_efg_10"] * 100, 1), "pace_10": round(feat["h_pace_10"], 1)},
                    "away": {"ortg_10": round(feat["a_ortg_10"], 1), "drtg_10": round(feat["a_drtg_10"], 1), "netrtg_10": round(feat["a_netrtg_10"], 1), "efg_pct_10": round(feat["a_efg_10"] * 100, 1), "pace_10": round(feat["a_pace_10"], 1)},
                },
            },
            "result": None,
        })

    # History & auto-grade
    hist_path = PREDICTIONS_DIR / f"kr_{league_key}_history.json"
    history = json.loads(hist_path.read_text(encoding="utf-8")) if hist_path.exists() else []
    sc_map = {(str(r.GAME_DATE)[:10], str(r.TEAM_ABBREVIATION_AWAY), str(r.TEAM_ABBREVIATION_HOME)): (int(r.PTS_HOME), int(r.PTS_AWAY)) for r in df_raw.itertuples(index=False)}
    for item in history:
        if item.get("result") is None:
            k = (item.get("us_date"), item.get("away_team"), item.get("home_team"))
            if k in sc_map:
                hs, as_ = sc_map[k]
                win_tm = item["home_team"] if hs > as_ else item["away_team"]
                item["result"] = {"home_score": hs, "away_score": as_, "ml_grade": "WIN" if item["moneyline"]["pick_team"] == win_tm else "LOSS"}
    by_k = {x["game_key"]: x for x in history}
    for p in preds:
        if p["game_key"] not in by_k or by_k[p["game_key"]].get("result") is None:
            by_k[p["game_key"]] = p
    history = sorted(by_k.values(), key=lambda x: (x.get("us_date", ""), x.get("tipoff_kst", "")), reverse=True)
    hist_path.write_text(json.dumps(history, indent=2, ensure_ascii=False), encoding="utf-8")

    graded = [x for x in history if x.get("result")]
    w_cnt = sum(1 for x in graded if x["result"]["ml_grade"] == "WIN")
    acc = {
        "total_graded_games": len(graded),
        "moneyline": {"wins": w_cnt, "losses": len(graded) - w_cnt, "win_rate": round(100.0 * w_cnt / len(graded), 1) if graded else None},
    }

    payload = {
        "league": league_key.upper(),
        "label": KR_LEAGUES[league_key]["label"],
        "sport": "basketball",
        "slate_date": slate_date,
        "updated_kst": datetime.now(KST).strftime("%Y-%m-%d %H:%M KST"),
        "today_predictions": preds,
        "recent_history": history[:40],
        "accuracy_summary": acc,
        "backtest_metrics": metrics,
    }
    (DOCS_DIR / f"kr_{league_key}.json").write_text(json.dumps(payload, indent=2, ensure_ascii=False), encoding="utf-8")
    (MODELS_DIR / f"kr_{league_key}_metrics.json").write_text(json.dumps(metrics, indent=2, ensure_ascii=False), encoding="utf-8")
    return payload
