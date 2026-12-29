from __future__ import annotations

import json
from collections import deque
from concurrent.futures import ThreadPoolExecutor, as_completed
from dataclasses import dataclass, field
from datetime import datetime, timedelta, timezone
from typing import Any

import numpy as np
import pandas as pd
import requests
from scipy.stats import norm
from sklearn.metrics import accuracy_score, mean_absolute_error

from config.settings import DOCS_DIR, MODELS_DIR, PREDICTIONS_DIR, RAW_DIR
from src.features.advanced import compute_league_odds_buckets, save_odds_buckets_entry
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


def _fetch_vball_record(league_key: str, game: dict[str, Any]) -> dict[str, Any] | None:
    gid = str(game.get("gameId", ""))
    h_code = normalize_kr_team(league_key, game.get("homeTeamName", ""))
    a_code = normalize_kr_team(league_key, game.get("awayTeamName", ""))
    if not gid or not h_code or not a_code or h_code == a_code:
        return None

    try:
        r_det = requests.get(f"{NAVER_SCHED_URL}/{gid}", headers=NAVER_HEADERS, timeout=12)
        r_rec = requests.get(f"{NAVER_SCHED_URL}/{gid}/record", headers=NAVER_HEADERS, timeout=12)
        if r_det.status_code != 200 or r_rec.status_code != 200:
            return None
        g_det = r_det.json().get("result", {}).get("game") or {}
        gr = (r_rec.json().get("result", {}).get("recordData") or {}).get("gameRecord") or {}
    except Exception:
        return None

    h_st = gr.get("home") or {}
    a_st = gr.get("away") or {}
    sets_raw = g_det.get("currentScoreBySet") or []
    h_sets = int(g_det.get("homeTeamScore") or game.get("homeTeamScore") or 0)
    a_sets = int(g_det.get("awayTeamScore") or game.get("awayTeamScore") or 0)
    total_sets = h_sets + a_sets
    if total_sets < 3 or total_sets > 5 or not h_st or not a_st:
        return None

    s_h = [0, 0, 0, 0, 0]
    s_a = [0, 0, 0, 0, 0]
    for item in sets_raw:
        sn = int(item.get("set", 0))
        if 1 <= sn <= 5:
            s_h[sn - 1] = int(item.get("homeScore") or 0)
            s_a[sn - 1] = int(item.get("awayScore") or 0)

    h_pts = sum(s_h)
    a_pts = sum(s_a)
    if h_pts < 40 or a_pts < 40:
        return None

    def _f(d: dict, k: str, default: float = 0.0) -> float:
        try:
            v = d.get(k, default)
            return float(v if v is not None else default)
        except (TypeError, ValueError):
            return default

    g_date = str(game.get("gameDate", ""))[:10]
    dt = datetime.strptime(g_date, "%Y-%m-%d")
    sy = dt.year if dt.month >= 9 else dt.year - 1

    h_atk_c = max(_f(h_st, "attackCount"), 1.0)
    a_atk_c = max(_f(a_st, "attackCount"), 1.0)
    h_dig_c = max(_f(h_st, "digCount"), 1.0)
    a_dig_c = max(_f(a_st, "digCount"), 1.0)

    return {
        "GAME_ID": gid, "GAME_DATE": g_date, "SEASON": f"{sy}-{str(sy + 1)[-2:]}",
        "HOME_TEAM": h_code, "AWAY_TEAM": a_code,
        "HOME_SETS": h_sets, "AWAY_SETS": a_sets, "TOTAL_SETS": total_sets,
        "HOME_PTS": h_pts, "AWAY_PTS": a_pts, "TOTAL_PTS": h_pts + a_pts,
        "H_S1": s_h[0], "A_S1": s_a[0], "H_S2": s_h[1], "A_S2": s_a[1],
        "H_S3": s_h[2], "A_S3": s_a[2], "H_S4": s_h[3], "A_S4": s_a[3], "H_S5": s_h[4], "A_S5": s_a[4],
        "H_ATK_RATE": _f(h_st, "attackSuccessRate") or (100.0 * _f(h_st, "attackSuccessCount") / h_atk_c),
        "A_ATK_RATE": _f(a_st, "attackSuccessRate") or (100.0 * _f(a_st, "attackSuccessCount") / a_atk_c),
        "H_BLK_SET": _f(h_st, "blockSuccessCount") / total_sets,
        "A_BLK_SET": _f(a_st, "blockSuccessCount") / total_sets,
        "H_SRV_SET": _f(h_st, "serveSuccessCount") / total_sets,
        "A_SRV_SET": _f(a_st, "serveSuccessCount") / total_sets,
        "H_RCV_RATE": _f(h_st, "receiveSuccessRate", 38.0),
        "A_RCV_RATE": _f(a_st, "receiveSuccessRate", 38.0),
        "H_DIG_RATE": 100.0 * _f(h_st, "digSuccessCount") / h_dig_c,
        "A_DIG_RATE": 100.0 * _f(a_st, "digSuccessCount") / a_dig_c,
        "H_ERR_SET": _f(h_st, "totalErrorCount") / total_sets,
        "A_ERR_SET": _f(a_st, "totalErrorCount") / total_sets,
    }


def fetch_kr_volleyball_history(league_key: str, seasons_back: int = 3) -> pd.DataFrame:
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
            for (y, m) in [(sy, 10), (sy, 11), (sy, 12), (sy + 1, 1), (sy + 1, 2), (sy + 1, 3), (sy + 1, 4)]:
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
        print(f"[{league_key.upper()}] Fetching {len(to_fetch)} volleyball boxscores...")
        with ThreadPoolExecutor(max_workers=12) as pool:
            futs = [pool.submit(_fetch_vball_record, league_key, g) for g in to_fetch]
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
        raise RuntimeError(f"No volleyball games found for {league_key}")

    combined["GAME_DATE"] = pd.to_datetime(combined["GAME_DATE"])
    return combined.sort_values(["GAME_DATE", "GAME_ID"]).reset_index(drop=True)


@dataclass
class VballTeamState:
    games: deque[dict[str, float]] = field(default_factory=lambda: deque(maxlen=25))
    home_games: deque[dict[str, float]] = field(default_factory=lambda: deque(maxlen=12))
    away_games: deque[dict[str, float]] = field(default_factory=lambda: deque(maxlen=12))
    dates: deque[pd.Timestamp] = field(default_factory=lambda: deque(maxlen=10))
    h2h_vs: dict[str, deque[dict[str, float]]] = field(default_factory=dict)
    streak: int = 0

    def _mean(self, key: str, prior: float, w: int, src: deque[dict[str, float]] | None = None) -> float:
        q = src if src is not None else self.games
        if not q:
            return prior
        rec = list(q)[-w:]
        n = len(rec)
        pw = max(0.0, min(3.0, (w - n) * 0.4))
        return float((sum(r[key] for r in rec) + pw * prior) / (n + pw))

    def rest(self, dt: pd.Timestamp) -> float:
        if not self.dates:
            return 4.0
        return float(min(7, max(0, int((dt - self.dates[-1]).days))))

    def games_in_7d(self, dt: pd.Timestamp) -> float:
        return float(sum(1 for d in self.dates if 0 < (dt - d).days <= 7))

    def h2h_snap(self, opp: str) -> dict[str, float]:
        dq = self.h2h_vs.get(opp)
        if not dq:
            return {"h2h_n": 0.0, "h2h_win_rate": 0.5, "h2h_set_mgn": 0.0, "h2h_pts_delta": 0.0}
        n = len(dq)
        pw = 3.0
        return {
            "h2h_n": float(n),
            "h2h_win_rate": float((sum(g["win"] for g in dq) + pw * 0.5) / (n + pw)),
            "h2h_set_mgn": float(sum(g["set_mgn"] for g in dq) / (n + pw)),
            "h2h_pts_delta": float(sum(g["pts_delta"] for g in dq) / (n + pw)),
        }

    def snap(self, dt: pd.Timestamp, is_women: bool, is_home: bool = True) -> dict[str, float]:
        atk_p = 38.5 if is_women else 50.5
        blk_p = 2.2 if is_women else 2.5
        srv_p = 1.1 if is_women else 1.5
        err_p = 4.8 if is_women else 6.8
        vsrc = self.home_games if is_home else self.away_games
        prev_5set = 1.0 if (self.games and self.games[-1]["tot_sets"] >= 5.0) else 0.0
        recent3 = list(self.games)[-3:]
        five_set_l3 = float(sum(1 for g in recent3 if g["tot_sets"] >= 5.0))
        rest_d = self.rest(dt)
        five_set_fatigue = prev_5set * (1.5 if rest_d <= 3.0 else (0.7 if rest_d <= 4.0 else 0.2))
        rec10 = list(self.games)[-10:]
        pt_std = float(np.std([g["pt_mgn_set"] * g["tot_sets"] for g in rec10])) if len(rec10) >= 4 else 11.0
        return {
            "atk_5": self._mean("atk", atk_p, 5), "atk_12": self._mean("atk", atk_p, 12),
            "opp_atk_12": self._mean("opp_atk", atk_p, 12),
            "blk_12": self._mean("blk", blk_p, 12), "srv_12": self._mean("srv", srv_p, 12),
            "rcv_12": self._mean("rcv", 38.0, 12), "dig_12": self._mean("dig", 75.0, 12),
            "err_12": self._mean("err", err_p, 12),
            "pt_mgn_set_5": self._mean("pt_mgn_set", 0.0, 5), "pt_mgn_set_12": self._mean("pt_mgn_set", 0.0, 12),
            "set_win_12": self._mean("set_win", 0.5, 12), "win_12": self._mean("win", 0.5, 12),
            "venue_win_10": self._mean("win", 0.5, 10, src=vsrc),
            "venue_set_win_10": self._mean("set_win", 0.5, 10, src=vsrc),
            "tot_pts_12": self._mean("tot_pts", 178.0, 12), "tot_sets_12": self._mean("tot_sets", 3.85, 12),
            "s1_win_12": self._mean("s1_win", 0.5, 12), "s1_tot_12": self._mean("s1_tot", 45.5, 12),
            "rest_days": rest_d,
            "games_last_7d": self.games_in_7d(dt),
            "prev_was_5set": prev_5set,
            "five_set_l3": five_set_l3,
            "five_set_fatigue": five_set_fatigue,
            "streak_signed": float(max(-5, min(5, self.streak))),
            "pt_mgn_std": pt_std,
        }

    def record(self, dt: pd.Timestamp, rec: dict[str, float], is_home: bool = True, opp: str = "") -> None:
        self.games.append(rec)
        if is_home:
            self.home_games.append(rec)
        else:
            self.away_games.append(rec)
        self.dates.append(dt)
        w = rec.get("win", 0.5)
        if w >= 0.5:
            self.streak = self.streak + 1 if self.streak > 0 else 1
        else:
            self.streak = self.streak - 1 if self.streak < 0 else -1
        if opp:
            dq = self.h2h_vs.setdefault(opp, deque(maxlen=8))
            dq.append({
                "win": float(w),
                "set_mgn": float(rec.get("set_mgn", 0.0)),
                "pts_delta": float(rec["tot_pts"] - 178.0),
            })


def _vball_matchup_row(
    hs: dict[str, float],
    as_: dict[str, float],
    h_elo: float,
    a_elo: float,
    h2h: dict[str, float] | None = None,
) -> dict[str, float]:
    elo_diff = (h_elo + 35.0) - a_elo
    elo_prob = 1.0 / (1.0 + 10.0 ** (-elo_diff / 400.0))
    row: dict[str, float] = {"elo_home": h_elo, "elo_away": a_elo, "elo_diff": elo_diff, "elo_win_prob": elo_prob}
    for k, v in hs.items():
        row[f"h_{k}"] = v
    for k, v in as_.items():
        row[f"a_{k}"] = v
    row["diff_atk_12"] = hs["atk_12"] - as_["atk_12"]
    row["diff_blk_12"] = hs["blk_12"] - as_["blk_12"]
    row["diff_srv_12"] = hs["srv_12"] - as_["srv_12"]
    row["diff_rcv_12"] = hs["rcv_12"] - as_["rcv_12"]
    row["diff_err_12"] = hs["err_12"] - as_["err_12"]
    row["diff_pt_mgn_12"] = hs["pt_mgn_set_12"] - as_["pt_mgn_set_12"]
    row["diff_set_win_12"] = hs["set_win_12"] - as_["set_win_12"]
    row["diff_venue_win_10"] = hs["venue_win_10"] - as_["venue_win_10"]
    row["diff_rest"] = hs["rest_days"] - as_["rest_days"]
    row["diff_five_set_fatigue"] = hs["five_set_fatigue"] - as_["five_set_fatigue"]
    row["diff_streak"] = hs["streak_signed"] - as_["streak_signed"]

    # Volleyball Style-Clash Interactions (Serve vs Opp Receive weakness, Block vs Opp Attack)
    row["clash_srv_rcv_diff"] = (
        hs["srv_12"] * (100.0 - as_["rcv_12"]) / 100.0
        - as_["srv_12"] * (100.0 - hs["rcv_12"]) / 100.0
    )
    row["clash_blk_atk_diff"] = (
        hs["blk_12"] * (100.0 - as_["atk_12"]) / 100.0
        - as_["blk_12"] * (100.0 - hs["atk_12"]) / 100.0
    )

    h2 = h2h or {"h2h_win_rate": 0.5, "h2h_set_mgn": 0.0, "h2h_pts_delta": 0.0}
    row["h2h_home_win_rate"] = h2["h2h_win_rate"]
    row["h2h_set_mgn"] = h2["h2h_set_mgn"]
    row["h2h_pts_delta"] = h2["h2h_pts_delta"]

    row["abs_elo_diff"] = abs(elo_diff)  # Closer Elo -> more 4~5 sets -> higher total points!
    row["avg_tot_pts_12"] = 0.5 * (hs["tot_pts_12"] + as_["tot_pts_12"])
    row["avg_tot_sets_12"] = 0.5 * (hs["tot_sets_12"] + as_["tot_sets_12"])
    row["avg_s1_tot_12"] = 0.5 * (hs["s1_tot_12"] + as_["s1_tot_12"])
    row["diff_s1_win_12"] = hs["s1_win_12"] - as_["s1_win_12"]
    return row


def run_kr_volleyball_league(league_key: str) -> dict[str, Any]:
    """Train & predict V-League Men ('kovo_m') or Women ('kovo_w')."""
    is_women = league_key == "kovo_w"
    df_raw = fetch_kr_volleyball_history(league_key, seasons_back=3)

    ratings: dict[str, float] = {}
    states: dict[str, VballTeamState] = {}
    last_s = ""
    rows: list[dict[str, float]] = []

    for r in df_raw.itertuples(index=False):
        s = str(r.SEASON)
        if last_s and s != last_s:
            for tm in list(ratings):
                ratings[tm] = ratings[tm] * 0.72 + 1500.0 * 0.28
        last_s = s

        h, a = str(r.HOME_TEAM), str(r.AWAY_TEAM)
        dt = pd.Timestamp(r.GAME_DATE)
        hs = states.setdefault(h, VballTeamState())
        as_ = states.setdefault(a, VballTeamState())
        h_elo, a_elo = ratings.get(h, 1500.0), ratings.get(a, 1500.0)

        rows.append(_vball_matchup_row(
            hs.snap(dt, is_women, is_home=True),
            as_.snap(dt, is_women, is_home=False),
            h_elo, a_elo, h2h=hs.h2h_snap(a),
        ))

        # Update Elo (3-0 sweep gets higher weight than 3-2)
        h_win = 1.0 if r.HOME_SETS > r.AWAY_SETS else 0.0
        set_diff = abs(int(r.HOME_SETS) - int(r.AWAY_SETS))
        mult = 1.25 if set_diff == 3 else (1.05 if set_diff == 2 else 0.80)
        p_h = 1.0 / (1.0 + 10.0 ** (-((h_elo + 35.0) - a_elo) / 400.0))
        delta = 26.0 * mult * (h_win - p_h)
        ratings[h] = h_elo + delta
        ratings[a] = a_elo - delta

        ts = float(r.TOTAL_SETS)
        pt_mgn_s = (float(r.HOME_PTS) - float(r.AWAY_PTS)) / ts
        s1_h, s1_a = float(r.H_S1), float(r.A_S1)
        set_mgn_h = float(r.HOME_SETS) - float(r.AWAY_SETS)
        hs.record(dt, {
            "atk": float(r.H_ATK_RATE), "opp_atk": float(r.A_ATK_RATE),
            "blk": float(r.H_BLK_SET), "srv": float(r.H_SRV_SET),
            "rcv": float(r.H_RCV_RATE), "dig": float(r.H_DIG_RATE), "err": float(r.H_ERR_SET),
            "pt_mgn_set": pt_mgn_s, "set_win": float(r.HOME_SETS) / ts, "win": h_win,
            "set_mgn": set_mgn_h, "tot_pts": float(r.TOTAL_PTS), "tot_sets": ts,
            "s1_win": 1.0 if s1_h > s1_a else 0.0, "s1_tot": s1_h + s1_a,
        }, is_home=True, opp=a)
        as_.record(dt, {
            "atk": float(r.A_ATK_RATE), "opp_atk": float(r.H_ATK_RATE),
            "blk": float(r.A_BLK_SET), "srv": float(r.A_SRV_SET),
            "rcv": float(r.A_RCV_RATE), "dig": float(r.A_DIG_RATE), "err": float(r.A_ERR_SET),
            "pt_mgn_set": -pt_mgn_s, "set_win": float(r.AWAY_SETS) / ts, "win": 1.0 - h_win,
            "set_mgn": -set_mgn_h, "tot_pts": float(r.TOTAL_PTS), "tot_sets": ts,
            "s1_win": 1.0 if s1_a > s1_h else 0.0, "s1_tot": s1_h + s1_a,
        }, is_home=False, opp=h)

    X_df = pd.DataFrame(rows)
    # Keep ML input lean (prevent overfitting on ~300G V-League) while keeping all rich signals for display
    drop_noisy = {
        "h_venue_win_10", "a_venue_win_10", "h_venue_set_win_10", "a_venue_set_win_10",
        "diff_venue_win_10", "h_games_last_7d", "a_games_last_7d",
        "h_prev_was_5set", "a_prev_was_5set", "h_five_set_l3", "a_five_set_l3",
        "h_five_set_fatigue", "a_five_set_fatigue", "diff_five_set_fatigue",
        "h_streak_signed", "a_streak_signed", "diff_streak", "h_pt_mgn_std", "a_pt_mgn_std",
        "clash_srv_rcv_diff", "clash_blk_atk_diff",
        "h2h_home_win_rate", "h2h_set_mgn", "h2h_pts_delta",
    }
    fcols = [c for c in X_df.columns if c not in drop_noisy]
    skip = 25 if len(df_raw) > 100 else 0
    X_all = X_df[fcols].iloc[skip:].reset_index(drop=True)
    sub = df_raw.iloc[skip:].reset_index(drop=True)

    y_win = (sub["HOME_SETS"] > sub["AWAY_SETS"]).to_numpy(int)
    y_set_mgn = (sub["HOME_SETS"] - sub["AWAY_SETS"]).to_numpy(float)
    y_pt_mgn = (sub["HOME_PTS"] - sub["AWAY_PTS"]).to_numpy(float)
    y_tot_pts = sub["TOTAL_PTS"].to_numpy(float)
    y_tot_sets = sub["TOTAL_SETS"].to_numpy(float)
    y_s1_win = (sub["H_S1"] > sub["A_S1"]).to_numpy(int)
    y_s1_tot = (sub["H_S1"] + sub["A_S1"]).to_numpy(float)

    split = int(len(sub) * 0.80)
    w_tr = _recency_weights(sub["GAME_DATE"].iloc[:split], half_life_days=365.0)

    win_bt = BlendClassifier(w_linear=0.95, w_tree=0.05).fit(X_all.iloc[:split], y_win[:split], sample_weight=w_tr)
    sm_bt = BlendRegressor(alpha=800.0, w_linear=0.95, w_tree=0.05).fit(X_all.iloc[:split], y_set_mgn[:split], sample_weight=w_tr)
    pm_bt = BlendRegressor(alpha=800.0, w_linear=0.95, w_tree=0.05).fit(X_all.iloc[:split], y_pt_mgn[:split], sample_weight=w_tr)
    tp_bt = BlendRegressor(alpha=1200.0, w_linear=0.95, w_tree=0.05).fit(X_all.iloc[:split], y_tot_pts[:split], sample_weight=w_tr)
    ts_bt = BlendRegressor(alpha=1000.0, w_linear=0.95, w_tree=0.05).fit(X_all.iloc[:split], y_tot_sets[:split], sample_weight=w_tr)
    s1w_bt = BlendClassifier(w_linear=0.95, w_tree=0.05).fit(X_all.iloc[:split], y_s1_win[:split], sample_weight=w_tr)
    s1t_bt = BlendRegressor(alpha=1200.0, w_linear=0.95, w_tree=0.05).fit(X_all.iloc[:split], y_s1_tot[:split], sample_weight=w_tr)

    p_val_c = win_bt.predict_proba(X_all.iloc[split:])[:, 1]
    p_val_e = X_all.iloc[split:]["elo_win_prob"].to_numpy(float)
    p_val = np.clip(0.55 * p_val_c + 0.45 * p_val_e, 0.08, 0.92)
    sm_val = sm_bt.predict(X_all.iloc[split:])
    pm_val = pm_bt.predict(X_all.iloc[split:])
    tp_val = tp_bt.predict(X_all.iloc[split:])
    s1w_val = s1w_bt.predict_proba(X_all.iloc[split:])[:, 1]

    pm_sigma = max(float(np.std(y_pt_mgn[split:] - pm_val)), 8.0)
    tp_sigma = max(float(np.std(y_tot_pts[split:] - tp_val)), 14.0)
    sm_sigma = max(float(np.std(y_set_mgn[split:] - sm_val)), 1.4)

    hc = np.abs(p_val - 0.5) >= 0.12
    metrics = {
        "league": league_key.upper(),
        "total_games": int(len(sub)),
        "val_games": int(len(sub) - split),
        "val_period": {"start": str(sub["GAME_DATE"].iloc[split].date()), "end": str(sub["GAME_DATE"].iloc[-1].date())},
        "win_model": {
            "accuracy": round(float(accuracy_score(y_win[split:], (p_val >= 0.5).astype(int))), 4),
            "elo_baseline_accuracy": round(float(accuracy_score(y_win[split:], (p_val_e >= 0.5).astype(int))), 4),
            "high_conf_accuracy": round(float(accuracy_score(y_win[split:][hc], (p_val[hc] >= 0.5).astype(int))), 4) if hc.any() else 0.0,
            "high_conf_coverage": round(float(hc.mean()), 4),
        },
        "set1_win_accuracy": round(float(accuracy_score(y_s1_win[split:], (s1w_val >= 0.5).astype(int))), 4),
        "point_margin_mae": round(float(mean_absolute_error(y_pt_mgn[split:], pm_val)), 2),
        "total_points_mae": round(float(mean_absolute_error(y_tot_pts[split:], tp_val)), 2),
        "total_points_sigma": round(tp_sigma, 2),
    }
    print(
        f"[{league_key.upper()} BACKTEST] {len(sub)}G (val {len(sub)-split}G) | "
        f"Win: {metrics['win_model']['accuracy']*100:.1f}% (HC {metrics['win_model']['high_conf_accuracy']*100:.1f}%) | "
        f"1S Win: {metrics['set1_win_accuracy']*100:.1f}% | TotPts MAE: {metrics['total_points_mae']}"
    )

    # Fit production models on 100% of data
    w_all = _recency_weights(sub["GAME_DATE"], half_life_days=365.0)
    win_p = BlendClassifier(w_linear=0.95, w_tree=0.05).fit(X_all, y_win, sample_weight=w_all)
    sm_p = BlendRegressor(alpha=800.0, w_linear=0.95, w_tree=0.05).fit(X_all, y_set_mgn, sample_weight=w_all)
    pm_p = BlendRegressor(alpha=800.0, w_linear=0.95, w_tree=0.05).fit(X_all, y_pt_mgn, sample_weight=w_all)
    tp_p = BlendRegressor(alpha=1200.0, w_linear=0.95, w_tree=0.05).fit(X_all, y_tot_pts, sample_weight=w_all)
    ts_p = BlendRegressor(alpha=1000.0, w_linear=0.95, w_tree=0.05).fit(X_all, y_tot_sets, sample_weight=w_all)
    s1w_p = BlendClassifier(w_linear=0.95, w_tree=0.05).fit(X_all, y_s1_win, sample_weight=w_all)
    s1t_p = BlendRegressor(alpha=1200.0, w_linear=0.95, w_tree=0.05).fit(X_all, y_s1_tot, sample_weight=w_all)

    # Save strictly out-of-sample empirical odds-bucket calibration for V-League M/W
    try:
        vb_bk = compute_league_odds_buckets(
            probs_home=X_all["elo_win_prob"].to_numpy(dtype=float),
            home_wins=y_win,
            margins_home=y_pt_mgn,
            totals=y_tot_pts,
            league_label=KR_LEAGUES[league_key]["label"],
        )
        save_odds_buckets_entry(league_key, vb_bk)
    except Exception as exc:
        print(f"[WARN] Could not save {league_key} odds buckets: {exc}")

    # Conditional set empirical stats (1st set winner -> match win % & 2nd set bounceback %)
    s1_h_won = df_raw["H_S1"] > df_raw["A_S1"]
    s1_winner_match_pct = round(float(np.mean((s1_h_won & (df_raw["HOME_SETS"] > df_raw["AWAY_SETS"])) | (~s1_h_won & (df_raw["AWAY_SETS"] > df_raw["HOME_SETS"])))) * 100.0, 1)
    s2_bounce_pct = round(float(np.mean((s1_h_won & (df_raw["A_S2"] > df_raw["H_S2"])) | (~s1_h_won & (df_raw["H_S2"] > df_raw["A_S2"])))) * 100.0, 1)
    five_set_pct = round(float(np.mean(df_raw["TOTAL_SETS"] == 5)) * 100.0, 1)
    avg_tot_pts = round(float(df_raw["TOTAL_PTS"].mean()), 1)

    # Upcoming slate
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
    for g in upcoming:
        h, a = g["home_team"], g["away_team"]
        dt = pd.Timestamp(slate_date)
        h_st_obj = states.get(h, VballTeamState())
        a_st_obj = states.get(a, VballTeamState())
        hs = h_st_obj.snap(dt, is_women, is_home=True)
        as_ = a_st_obj.snap(dt, is_women, is_home=False)
        h2h_inf = h_st_obj.h2h_snap(a)
        row = _vball_matchup_row(hs, as_, ratings.get(h, 1500.0), ratings.get(a, 1500.0), h2h=h2h_inf)
        X = pd.DataFrame([[row[c] for c in fcols]], columns=fcols)

        p_home = float(np.clip(0.55 * float(win_p.predict_proba(X)[0, 1]) + 0.45 * row["elo_win_prob"], 0.08, 0.92))
        pred_sm = float(sm_p.predict(X)[0])
        pred_pm = float(pm_p.predict(X)[0])
        pred_tp = float(np.clip(tp_p.predict(X)[0], 138.0, 212.0))
        pred_ts = float(np.clip(ts_p.predict(X)[0], 3.1, 4.7))
        p_s1_h = float(np.clip(0.6 * float(s1w_p.predict_proba(X)[0, 1]) + 0.4 * p_home, 0.12, 0.88))
        pred_s1_t = float(np.clip(s1t_p.predict(X)[0], 40.0, 49.5))

        pick_tm = h if p_home >= 0.5 else a
        pick_prob = p_home if p_home >= 0.5 else 1.0 - p_home
        tier = "A" if pick_prob >= 0.68 else ("B" if pick_prob >= 0.58 else "C")

        # Set handicap -1.5 probability (must win 3-0 or 3-1 -> set margin >= 2)
        p_home_m15 = float(np.clip(norm.cdf((pred_sm - 1.5) / sm_sigma), 0.08, 0.88))
        p_away_m15 = float(np.clip(norm.cdf((-pred_sm - 1.5) / sm_sigma), 0.08, 0.88))
        set_hc_pick = f"{g['home_ko']} -1.5" if p_home_m15 >= 0.55 else (f"{g['away_ko']} -1.5" if p_away_m15 >= 0.55 else (f"{g['away_ko']} +1.5" if p_home >= 0.5 else f"{g['home_ko']} +1.5"))
        set_hc_prob = p_home_m15 if p_home_m15 >= 0.55 else (p_away_m15 if p_away_m15 >= 0.55 else (1.0 - p_home_m15 if p_home >= 0.5 else 1.0 - p_away_m15))

        s1_pick = h if p_s1_h >= 0.5 else a
        s1_prob = p_s1_h if p_s1_h >= 0.5 else 1.0 - p_s1_h

        # Empirical H2H & Volleyball Pro Signal Tags (5-set fatigue, Serve-Receive clash, Streaks)
        h2h_sub = df_raw[
            ((df_raw["HOME_TEAM"] == h) & (df_raw["AWAY_TEAM"] == a))
            | ((df_raw["HOME_TEAM"] == a) & (df_raw["AWAY_TEAM"] == h))
        ].tail(6)
        h2h_hw = sum(
            1 for r in h2h_sub.itertuples(index=False)
            if (str(r.HOME_TEAM) == h and r.HOME_SETS > r.AWAY_SETS)
            or (str(r.AWAY_TEAM) == h and r.AWAY_SETS > r.HOME_SETS)
        )
        h2h_n = int(len(h2h_sub))
        h2h_avg_tot = round(float(h2h_sub["TOTAL_PTS"].mean()), 1) if h2h_n else None

        vb_tags: list[str] = []
        if hs["prev_was_5set"] >= 1.0 and hs["rest_days"] <= 4.0:
            vb_tags.append(f"{g['home_ko']} 직전 5세트 혈투 피로(휴식 {int(hs['rest_days'])}일)")
        if as_["prev_was_5set"] >= 1.0 and as_["rest_days"] <= 4.0:
            vb_tags.append(f"{g['away_ko']} 직전 5세트 혈투 피로(휴식 {int(as_['rest_days'])}일)")
        if h2h_n >= 3:
            vb_tags.append(f"최근 맞대결 {g['home_ko']} {h2h_hw}승{h2h_n - h2h_hw}패 (평균 {h2h_avg_tot}점)")
        if abs(row["clash_srv_rcv_diff"]) >= 0.25:
            tm_sr = g["home_ko"] if row["clash_srv_rcv_diff"] > 0 else g["away_ko"]
            vb_tags.append(f"서브-리시브 상성 {tm_sr} 우세")
        h_str = int(hs["streak_signed"])
        a_str = int(as_["streak_signed"])
        if abs(h_str) >= 3:
            vb_tags.append(f"{g['home_ko']} {abs(h_str)}{'연승' if h_str > 0 else '연패'}")
        if abs(a_str) >= 3:
            vb_tags.append(f"{g['away_ko']} {abs(a_str)}{'연승' if a_str > 0 else '연패'}")

        preds.append({
            "league": league_key.upper(),
            "sport": "volleyball",
            "game_key": g["game_key"], "naver_id": g["naver_id"],
            "us_date": slate_date, "tipoff_kst": g["tipoff_kst"],
            "home_team": h, "away_team": a,
            "home_ko": g["home_ko"], "away_ko": g["away_ko"],
            "elo_home": round(row["elo_home"], 1), "elo_away": round(row["elo_away"], 1),
            "pred_sets": round(pred_ts, 2),
            "pred_set_margin_home": round(pred_sm, 2),
            "pred_point_margin_home": round(pred_pm, 1),
            "pred_total": round(pred_tp, 1),
            "moneyline": {
                "home_win_prob": round(p_home, 4), "away_win_prob": round(1.0 - p_home, 4),
                "pick_team": pick_tm, "pick_ko": kr_team_ko(league_key, pick_tm),
                "pick_prob": round(pick_prob, 4), "tier": tier,
            },
            "set_handicap": {
                "home_minus_1_5_prob": round(p_home_m15, 4),
                "away_minus_1_5_prob": round(p_away_m15, 4),
                "pick_label": set_hc_pick,
                "pick_prob": round(set_hc_prob, 4),
                "tier": "A" if set_hc_prob >= 0.64 else ("B" if set_hc_prob >= 0.56 else "C"),
            },
            "spread": {"fair_home_point_spread": round(-pred_pm * 2) / 2, "pred_home_margin": round(pred_pm, 1), "sigma": round(pm_sigma, 2)},
            "total": {"pred_total": round(pred_tp, 1), "sigma": round(tp_sigma, 2)},
            "set1": {
                "pick_team": s1_pick, "pick_ko": kr_team_ko(league_key, s1_pick),
                "pick_prob": round(s1_prob, 4), "pred_total": round(pred_s1_t, 1),
                "tier": "A" if s1_prob >= 0.64 else ("B" if s1_prob >= 0.57 else "C"),
            },
            "signals": {
                "h2h_n": h2h_n,
                "h2h_home_wins": h2h_hw,
                "h2h_avg_total": h2h_avg_tot,
                "h_prev_5set": bool(hs["prev_was_5set"] >= 1.0),
                "a_prev_5set": bool(as_["prev_was_5set"] >= 1.0),
                "h_streak": h_str,
                "a_streak": a_str,
                "clash_srv_rcv_diff": round(row["clash_srv_rcv_diff"], 2),
                "clash_blk_atk_diff": round(row["clash_blk_atk_diff"], 2),
                "tags": vb_tags,
            },
            "team_stats": {
                "home": {"atk": round(hs["atk_12"], 1), "blk": round(hs["blk_12"], 2), "srv": round(hs["srv_12"], 2), "rcv": round(hs["rcv_12"], 1), "err": round(hs["err_12"], 1), "rest": int(hs["rest_days"])},
                "away": {"atk": round(as_["atk_12"], 1), "blk": round(as_["blk_12"], 2), "srv": round(as_["srv_12"], 2), "rcv": round(as_["rcv_12"], 1), "err": round(as_["err_12"], 1), "rest": int(as_["rest_days"])},
            },
            "result": None,
        })

    # History & auto-grade
    hist_path = PREDICTIONS_DIR / f"kr_{league_key}_history.json"
    history = json.loads(hist_path.read_text(encoding="utf-8")) if hist_path.exists() else []
    sc_map = {(str(r.GAME_DATE)[:10], str(r.AWAY_TEAM), str(r.HOME_TEAM)): (int(r.HOME_SETS), int(r.AWAY_SETS), int(r.TOTAL_PTS)) for r in df_raw.itertuples(index=False)}
    for item in history:
        if item.get("result") is None:
            k = (item.get("us_date"), item.get("away_team"), item.get("home_team"))
            if k in sc_map:
                hs_r, as_r, tot_r = sc_map[k]
                wtm = item["home_team"] if hs_r > as_r else item["away_team"]
                item["result"] = {"home_sets": hs_r, "away_sets": as_r, "total_pts": tot_r, "ml_grade": "WIN" if item["moneyline"]["pick_team"] == wtm else "LOSS"}
    by_k = {x["game_key"]: x for x in history}
    for p in preds:
        if p["game_key"] not in by_k or by_k[p["game_key"]].get("result") is None:
            by_k[p["game_key"]] = p
    history = sorted(by_k.values(), key=lambda x: (x.get("us_date", ""), x.get("tipoff_kst", "")), reverse=True)
    hist_path.write_text(json.dumps(history, indent=2, ensure_ascii=False), encoding="utf-8")

    graded = [x for x in history if x.get("result")]
    w_cnt = sum(1 for x in graded if x["result"]["ml_grade"] == "WIN")
    acc = {"total_graded_games": len(graded), "moneyline": {"wins": w_cnt, "losses": len(graded) - w_cnt, "win_rate": round(100.0 * w_cnt / len(graded), 1) if graded else None}}

    payload = {
        "league": league_key.upper(),
        "label": KR_LEAGUES[league_key]["label"],
        "sport": "volleyball",
        "slate_date": slate_date,
        "updated_kst": datetime.now(KST).strftime("%Y-%m-%d %H:%M KST"),
        "today_predictions": preds,
        "recent_history": history[:40],
        "accuracy_summary": acc,
        "backtest_metrics": metrics,
        "set_patterns": {
            "sample_games": int(len(df_raw)),
            "s1_winner_match_win_pct": s1_winner_match_pct,
            "s2_trailing_bounceback_pct": s2_bounce_pct,
            "five_set_rate_pct": five_set_pct,
            "avg_total_points": avg_tot_pts,
        },
    }
    (DOCS_DIR / f"kr_{league_key}.json").write_text(json.dumps(payload, indent=2, ensure_ascii=False), encoding="utf-8")
    (MODELS_DIR / f"kr_{league_key}_metrics.json").write_text(json.dumps(metrics, indent=2, ensure_ascii=False), encoding="utf-8")
    return payload
