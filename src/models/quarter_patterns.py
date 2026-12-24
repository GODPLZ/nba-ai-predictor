from __future__ import annotations

import json
import re
from datetime import datetime, timedelta, timezone
from io import StringIO
from typing import Any

import numpy as np
import pandas as pd
import requests

from config.settings import DOCS_DIR, NBA_TEAMS, RAW_DIR, normalize_team

KST = timezone(timedelta(hours=9))
HOOPR_SCHED_URL = (
    "https://github.com/sportsdataverse/sportsdataverse-data/releases/download/"
    "espn_nba_schedules/nba_schedule_{end_year}.csv"
)
LINESCORE_RE = re.compile(r"'value':\s*([0-9]+(?:\.[0-9]+)?)")
HISTORICAL_END_YEARS = [2022, 2023, 2024, 2025, 2026, 2027]


def _parse_q4(raw_val: Any) -> list[float] | None:
    if not isinstance(raw_val, str) or "value" not in raw_val:
        return None
    nums = LINESCORE_RE.findall(raw_val)
    if len(nums) < 4:
        return None
    vals = [float(x) for x in nums[:4]]
    if sum(vals) < 40 or any(v < 5 or v > 65 for v in vals):
        return None
    return vals


def fetch_multiseason_quarters(refresh_current: bool = True) -> pd.DataFrame:
    """
    Download and cache multi-season NBA 1Q-4Q linescores from hoopR schedules (~6,000+ games).
    """
    now = datetime.now()
    active_end_year = now.year + 1 if now.month >= 10 else now.year
    frames: list[pd.DataFrame] = []

    for yr in HISTORICAL_END_YEARS:
        cache_path = RAW_DIR / f"sched_quarters_{yr}.csv"
        if cache_path.exists() and not (refresh_current and yr == active_end_year):
            cached = pd.read_csv(cache_path, dtype={"game_id": str})
            if not cached.empty:
                frames.append(cached)
                continue

        url = HOOPR_SCHED_URL.format(end_year=yr)
        try:
            resp = requests.get(url, timeout=45)
            resp.raise_for_status()
            raw = pd.read_csv(
                StringIO(resp.text),
                usecols=[
                    "id", "season", "season_type", "date",
                    "home_abbreviation", "away_abbreviation",
                    "home_score", "away_score",
                    "home_linescores", "away_linescores",
                ],
                low_memory=False,
            )
        except Exception as exc:
            print(f"[WARN] Could not fetch schedule quarters for {yr}: {exc}")
            if cache_path.exists():
                frames.append(pd.read_csv(cache_path, dtype={"game_id": str}))
            continue

        raw = raw[raw["season_type"].isin([2, 3])].copy()
        rows: list[dict[str, Any]] = []
        for r in raw.itertuples(index=False):
            h_abbr = normalize_team(str(r.home_abbreviation))
            a_abbr = normalize_team(str(r.away_abbreviation))
            if h_abbr not in NBA_TEAMS or a_abbr not in NBA_TEAMS or h_abbr == a_abbr:
                continue
            hq = _parse_q4(r.home_linescores)
            aq = _parse_q4(r.away_linescores)
            if not hq or not aq:
                continue
            rows.append(
                {
                    "game_id": str(r.id),
                    "season_end": int(yr),
                    "game_date": str(r.date)[:10],
                    "home_team": h_abbr,
                    "away_team": a_abbr,
                    "h_q1": hq[0], "h_q2": hq[1], "h_q3": hq[2], "h_q4": hq[3],
                    "a_q1": aq[0], "a_q2": aq[1], "a_q3": aq[2], "a_q4": aq[3],
                }
            )

        if rows:
            df_yr = pd.DataFrame(rows).drop_duplicates(subset=["game_id"])
            df_yr.to_csv(cache_path, index=False)
            frames.append(df_yr)
            print(f"[Q-PATTERNS] Season end {yr}: {len(df_yr)} games with 1Q-4Q linescores")

    if not frames:
        raise RuntimeError("No multi-season quarter linescores available.")
    all_df = pd.concat(frames, ignore_index=True).drop_duplicates(subset=["game_id"])
    return all_df.sort_values(["game_date", "game_id"]).reset_index(drop=True)


def _total_bucket_stats(
    sub: pd.DataFrame,
    prev_total_col: str,
    next_total_col: str,
    league_next_avg: float,
    label: str,
    min_v: float | None,
    max_v: float | None,
) -> dict[str, Any]:
    n = int(len(sub))
    if n == 0:
        return {"label": label, "min": min_v, "max": max_v, "games": 0}
    nxt = sub[next_total_col].to_numpy(dtype=float)
    prv = sub[prev_total_col].to_numpy(dtype=float)
    avg_nxt = float(np.mean(nxt))
    med_nxt = float(np.median(nxt))
    return {
        "label": label,
        "min": min_v,
        "max": max_v,
        "games": n,
        "avg_next_total": round(avg_nxt, 1),
        "median_next_total": round(med_nxt, 1),
        "delta_vs_league": round(avg_nxt - league_next_avg, 1),
        "drop_below_prev_pct": round(float(np.mean(nxt < prv)) * 100.0, 1),
        "over_league_avg_pct": round(float(np.mean(nxt > league_next_avg)) * 100.0, 1),
        "under_league_avg_pct": round(float(np.mean(nxt < league_next_avg)) * 100.0, 1),
    }


def _margin_bucket_stats(
    sub: pd.DataFrame,
    prev_margin_col: str,
    next_margin_col: str,
    next_total_col: str,
    label: str,
    min_v: float | None,
    max_v: float | None,
) -> dict[str, Any]:
    n = int(len(sub))
    if n == 0:
        return {"label": label, "min": min_v, "max": max_v, "games": 0}
    nm = sub[next_margin_col].to_numpy(dtype=float)
    pm = sub[prev_margin_col].to_numpy(dtype=float)
    nt = sub[next_total_col].to_numpy(dtype=float)

    decided = nm != 0
    home_win_pct = float(np.mean(nm[decided] > 0)) * 100.0 if decided.any() else 50.0
    away_win_pct = 100.0 - home_win_pct

    # Bounceback: team trailing after previous period wins the next quarter
    has_leader = (pm != 0) & decided
    if has_leader.any():
        trailing_won = ((pm[has_leader] > 0) & (nm[has_leader] < 0)) | ((pm[has_leader] < 0) & (nm[has_leader] > 0))
        bounceback_pct = float(np.mean(trailing_won)) * 100.0
    else:
        bounceback_pct = 50.0

    return {
        "label": label,
        "min": min_v,
        "max": max_v,
        "games": n,
        "home_win_next_pct": round(home_win_pct, 1),
        "away_win_next_pct": round(away_win_pct, 1),
        "trailing_bounceback_pct": round(bounceback_pct, 1),
        "avg_next_margin_home": round(float(np.mean(nm)), 2),
        "avg_next_total": round(float(np.mean(nt)), 1),
    }


def _apply_buckets(df: pd.DataFrame, col: str, specs: list[tuple[str, float | None, float | None]]) -> list[tuple[str, float | None, float | None, pd.DataFrame]]:
    out = []
    for label, lo, hi in specs:
        mask = pd.Series(True, index=df.index)
        if lo is not None:
            mask &= df[col] >= lo
        if hi is not None:
            mask &= df[col] <= hi
        out.append((label, lo, hi, df[mask]))
    return out


def build_conditional_quarter_patterns(q_df: pd.DataFrame) -> dict[str, Any]:
    """
    Compute empirical conditional next-quarter transition tables across thousands of NBA games:
      - 1Q -> 2Q (by 1Q total & by 1Q margin)
      - 1H -> 3Q and 1H -> 2H (by 1H total & by 1H margin)
      - 3Q/Cum3 -> 4Q (by 3Q total & by cumulative 3Q margin: clutch vs blowout)
      - Team-specific recent conditional tendencies (last 2 seasons)
    """
    df = q_df.copy()
    for q in (1, 2, 3, 4):
        df[f"q{q}_tot"] = df[f"h_q{q}"] + df[f"a_q{q}"]
        df[f"q{q}_mgn"] = df[f"h_q{q}"] - df[f"a_q{q}"]

    df["h1_tot"] = df["q1_tot"] + df["q2_tot"]
    df["h2_tot"] = df["q3_tot"] + df["q4_tot"]
    df["h1_mgn"] = df["q1_mgn"] + df["q2_mgn"]
    df["h2_mgn"] = df["q3_mgn"] + df["q4_mgn"]
    df["cum3_mgn"] = df["h1_mgn"] + df["q3_mgn"]

    baselines = {
        "total_games": int(len(df)),
        "avg_q1_total": round(float(df["q1_tot"].mean()), 1),
        "avg_q2_total": round(float(df["q2_tot"].mean()), 1),
        "avg_q3_total": round(float(df["q3_tot"].mean()), 1),
        "avg_q4_total": round(float(df["q4_tot"].mean()), 1),
        "avg_1h_total": round(float(df["h1_tot"].mean()), 1),
        "avg_2h_total": round(float(df["h2_tot"].mean()), 1),
        "home_q1_win_pct": round(float((df["q1_mgn"] > 0).sum() / (df["q1_mgn"] != 0).sum()) * 100.0, 1),
        "home_q2_win_pct": round(float((df["q2_mgn"] > 0).sum() / (df["q2_mgn"] != 0).sum()) * 100.0, 1),
        "home_q3_win_pct": round(float((df["q3_mgn"] > 0).sum() / (df["q3_mgn"] != 0).sum()) * 100.0, 1),
        "home_q4_win_pct": round(float((df["q4_mgn"] > 0).sum() / (df["q4_mgn"] != 0).sum()) * 100.0, 1),
    }

    q_total_specs = [
        ("47점 이하 (초저득점)", None, 47),
        ("48~53점 (저득점)", 48, 53),
        ("54~59점 (평균)", 54, 59),
        ("60~65점 (고득점)", 60, 65),
        ("66~71점 (초고득점)", 66, 71),
        ("72점 이상 (폭발)", 72, None),
    ]
    h1_total_specs = [
        ("99점 이하 (초저득점)", None, 99),
        ("100~109점 (저득점)", 100, 109),
        ("110~119점 (평균)", 110, 119),
        ("120~129점 (고득점)", 120, 129),
        ("130~139점 (초고득점)", 130, 139),
        ("140점 이상 (폭발)", 140, None),
    ]
    q1_mgn_specs = [
        ("원정 +10점 이상 대승", None, -10),
        ("원정 +5~9점 우세", -9, -5),
        ("박빙 (-4~+4점)", -4, 4),
        ("홈 +5~9점 우세", 5, 9),
        ("홈 +10점 이상 대승", 10, None),
    ]
    h1_mgn_specs = [
        ("원정 +12점 이상 리드", None, -12),
        ("원정 +5~11점 리드", -11, -5),
        ("박빙 (-4~+4점)", -4, 4),
        ("홈 +5~11점 리드", 5, 11),
        ("홈 +12점 이상 리드", 12, None),
    ]
    cum3_mgn_specs = [
        ("원정 +15점 이상 (가비지)", None, -15),
        ("원정 +8~14점 리드", -14, -8),
        ("박빙 (-7~+7점 접전)", -7, 7),
        ("홈 +8~14점 리드", 8, 14),
        ("홈 +15점 이상 (가비지)", 15, None),
    ]

    # 1Q -> 2Q
    q1_to_q2 = {
        "by_total": [
            _total_bucket_stats(sub, "q1_tot", "q2_tot", baselines["avg_q2_total"], lbl, lo, hi)
            for lbl, lo, hi, sub in _apply_buckets(df, "q1_tot", q_total_specs)
        ],
        "by_margin": [
            _margin_bucket_stats(sub, "q1_mgn", "q2_mgn", "q2_tot", lbl, lo, hi)
            for lbl, lo, hi, sub in _apply_buckets(df, "q1_mgn", q1_mgn_specs)
        ],
    }

    # 1H -> 3Q and 1H -> 2H
    h1_to_q3 = {
        "by_total": [
            _total_bucket_stats(sub, "h1_tot", "q3_tot", baselines["avg_q3_total"], lbl, lo, hi)
            for lbl, lo, hi, sub in _apply_buckets(df, "h1_tot", h1_total_specs)
        ],
        "by_margin": [
            _margin_bucket_stats(sub, "h1_mgn", "q3_mgn", "q3_tot", lbl, lo, hi)
            for lbl, lo, hi, sub in _apply_buckets(df, "h1_mgn", h1_mgn_specs)
        ],
    }
    h1_to_h2 = {
        "by_total": [
            _total_bucket_stats(sub, "h1_tot", "h2_tot", baselines["avg_2h_total"], lbl, lo, hi)
            for lbl, lo, hi, sub in _apply_buckets(df, "h1_tot", h1_total_specs)
        ],
        "by_margin": [
            _margin_bucket_stats(sub, "h1_mgn", "h2_mgn", "h2_tot", lbl, lo, hi)
            for lbl, lo, hi, sub in _apply_buckets(df, "h1_mgn", h1_mgn_specs)
        ],
    }

    # 3Q / Cum3 -> 4Q
    q3_to_q4 = {
        "by_total": [
            _total_bucket_stats(sub, "q3_tot", "q4_tot", baselines["avg_q4_total"], lbl, lo, hi)
            for lbl, lo, hi, sub in _apply_buckets(df, "q3_tot", q_total_specs)
        ],
        "by_cum_margin": [
            _margin_bucket_stats(sub, "cum3_mgn", "q4_mgn", "q4_tot", lbl, lo, hi)
            for lbl, lo, hi, sub in _apply_buckets(df, "cum3_mgn", cum3_mgn_specs)
        ],
    }

    # Team-specific recent conditional tendencies (latest 2 seasons: 2025-26 & 2026-27)
    recent_df = df[df["season_end"] >= max(df["season_end"].max() - 1, 2025)].copy()
    team_cond: dict[str, Any] = {}
    for tm in sorted(NBA_TEAMS.keys()):
        h_part = recent_df[recent_df["home_team"] == tm]
        a_part = recent_df[recent_df["away_team"] == tm]

        # Build team-perspective arrays
        q1_m = np.concatenate([h_part["q1_mgn"].to_numpy(), -a_part["q1_mgn"].to_numpy()])
        q2_m = np.concatenate([h_part["q2_mgn"].to_numpy(), -a_part["q2_mgn"].to_numpy()])
        q2_t = np.concatenate([h_part["q2_tot"].to_numpy(), a_part["q2_tot"].to_numpy()])
        h1_m = np.concatenate([h_part["h1_mgn"].to_numpy(), -a_part["h1_mgn"].to_numpy()])
        q3_m = np.concatenate([h_part["q3_mgn"].to_numpy(), -a_part["q3_mgn"].to_numpy()])
        q3_t = np.concatenate([h_part["q3_tot"].to_numpy(), a_part["q3_tot"].to_numpy()])

        def _grp(mask: np.ndarray, m_arr: np.ndarray, t_arr: np.ndarray) -> dict[str, Any]:
            cnt = int(mask.sum())
            if cnt == 0:
                return {"games": 0, "avg_margin": 0.0, "win_pct": 50.0, "avg_total": 56.5}
            mv = m_arr[mask]
            tv = t_arr[mask]
            dec = mv != 0
            wp = float(np.mean(mv[dec] > 0)) * 100.0 if dec.any() else 50.0
            return {
                "games": cnt,
                "avg_margin": round(float(np.mean(mv)), 1),
                "win_pct": round(wp, 1),
                "avg_total": round(float(np.mean(tv)), 1),
            }

        team_cond[tm] = {
            "sample_games": int(len(q1_m)),
            "after_q1_lead": _grp(q1_m > 0, q2_m, q2_t),
            "after_q1_trail": _grp(q1_m < 0, q2_m, q2_t),
            "after_1h_lead": _grp(h1_m > 0, q3_m, q3_t),
            "after_1h_trail": _grp(h1_m < 0, q3_m, q3_t),
        }

    payload = {
        "updated_kst": datetime.now(KST).strftime("%Y-%m-%d %H:%M KST"),
        "baselines": baselines,
        "q1_to_q2": q1_to_q2,
        "h1_to_q3": h1_to_q3,
        "h1_to_h2": h1_to_h2,
        "q3_to_q4": q3_to_q4,
        "team_conditional": team_cond,
    }

    out_path = DOCS_DIR / "quarter_patterns.json"
    out_path.write_text(json.dumps(payload, indent=2, ensure_ascii=False), encoding="utf-8")
    print(f"[Q-PATTERNS] Saved empirical conditional quarter stats ({baselines['total_games']} games) -> {out_path}")
    return payload


if __name__ == "__main__":
    qdf = fetch_multiseason_quarters(refresh_current=True)
    res = build_conditional_quarter_patterns(qdf)
    print("\n=== 1Q Total -> 2Q Empirical Pattern ===")
    for b in res["q1_to_q2"]["by_total"]:
        print(f"  {b['label']:<18} ({b['games']:>4}G): 2Q평균 {b['avg_next_total']}점 (리그대비 {b['delta_vs_league']:+.1f}) | 1Q보다 하락 {b['drop_below_prev_pct']}% | 리그평균 오버 {b['over_league_avg_pct']}%")
    print("\n=== 1Q Margin -> 2Q Bounceback Pattern ===")
    for b in res["q1_to_q2"]["by_margin"]:
        print(f"  {b['label']:<18} ({b['games']:>4}G): 2Q 홈승 {b['home_win_next_pct']}% vs 원정승 {b['away_win_next_pct']}% | 뒤진팀 반격 {b['trailing_bounceback_pct']}% | 2Q평균마진 홈 {b['avg_next_margin_home']:+.2f}")
    print("\n=== 3Q Cum Margin -> 4Q Pattern ===")
    for b in res["q3_to_q4"]["by_cum_margin"]:
        print(f"  {b['label']:<18} ({b['games']:>4}G): 4Q평균총점 {b['avg_next_total']}점 | 뒤진팀 4Q승 {b['trailing_bounceback_pct']}% | 4Q평균마진 홈 {b['avg_next_margin_home']:+.2f}")
