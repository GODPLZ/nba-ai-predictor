from __future__ import annotations

import json
import math
from concurrent.futures import ThreadPoolExecutor, as_completed
from typing import Any

import numpy as np
import pandas as pd
import requests

from config.settings import DOCS_DIR, normalize_team

ESPN_SUMMARY_URL = "https://site.api.espn.com/apis/site/v2/sports/basketball/nba/summary"

# All 30 NBA arenas: (lat, lon, utc_standard_offset, altitude_ft)
NBA_ARENAS: dict[str, tuple[float, float, int, int]] = {
    "ATL": (33.7573, -84.3963, -5, 1050),
    "BOS": (42.3662, -71.0621, -5, 20),
    "BKN": (40.6826, -73.9754, -5, 50),
    "CHA": (35.2251, -80.8392, -5, 750),
    "CHI": (41.8807, -87.6742, -6, 600),
    "CLE": (41.4965, -81.6882, -5, 650),
    "DAL": (32.7905, -96.8103, -6, 430),
    "DEN": (39.7487, -105.0077, -7, 5280),
    "DET": (42.3410, -83.0550, -5, 600),
    "GSW": (37.7680, -122.3877, -8, 15),
    "HOU": (29.7508, -95.3621, -6, 50),
    "IND": (39.7639, -86.1555, -5, 715),
    "LAC": (33.9445, -118.3422, -8, 130),
    "LAL": (34.0430, -118.2673, -8, 285),
    "MEM": (35.1382, -90.0506, -6, 260),
    "MIA": (25.7814, -80.1870, -5, 10),
    "MIL": (43.0451, -87.9172, -6, 615),
    "MIN": (44.9795, -93.2760, -6, 830),
    "NOP": (29.9490, -90.0821, -6, 5),
    "NYK": (40.7505, -73.9934, -5, 35),
    "OKC": (35.4634, -97.5151, -6, 1200),
    "ORL": (28.5392, -81.3839, -5, 100),
    "PHI": (39.9012, -75.1720, -5, 40),
    "PHX": (33.4457, -112.0712, -7, 1085),
    "POR": (45.5316, -122.6668, -8, 50),
    "SAC": (38.5802, -121.4997, -8, 30),
    "SAS": (29.4270, -98.4375, -6, 650),
    "TOR": (43.6435, -79.3791, -5, 250),
    "UTA": (40.7683, -111.9011, -7, 4226),
    "WAS": (38.8981, -77.0209, -5, 40),
}

# Notable NBA referee tendencies (empirical multi-season O/U & whistle lean)
NOTABLE_NBA_REFS: dict[str, tuple[str, str]] = {
    "Scott Foster": ("UNDER", "타이트/클러치 변수 심판"),
    "Tony Brothers": ("OVER", "파울 콜 다수 · 자유투 증가 성향"),
    "Marc Davis": ("UNDER", "수비 허용 · 언더 성향"),
    "Zach Zarba": ("OVER", "파울 빈도 높음 · 오버 성향"),
    "James Capers": ("UNDER", "로우 템포 · 언더 성향"),
    "Bill Kennedy": ("OVER", "자유투 유도 · 오버 성향"),
    "Josh Tiven": ("OVER", "오버 성향"),
    "Kane Fitzgerald": ("OVER", "파울 콜 다수 · 오버 성향"),
    "Ben Taylor": ("OVER", "홈 어드밴티지/자유투 다수 성향"),
    "Ed Malloy": ("OVER", "템포 빠름 · 오버 성향"),
    "David Guthrie": ("UNDER", "언더 성향"),
    "Sean Wright": ("UNDER", "언더 성향"),
    "Courtney Kirkland": ("UNDER", "언더 성향"),
}


def arena_travel_features(prev_city_team: str | None, curr_city_team: str) -> dict[str, float]:
    """Compute flight miles, timezone shift (West->East jet lag), and altitude factor."""
    curr = NBA_ARENAS.get(curr_city_team)
    if not curr:
        return {"travel_miles": 0.0, "tz_shift": 0.0, "eastbound_jetlag": 0.0, "altitude_kft": 0.0}

    alt_kft = curr[3] / 1000.0
    if not prev_city_team or prev_city_team == curr_city_team or prev_city_team not in NBA_ARENAS:
        return {
            "travel_miles": 0.0,
            "tz_shift": 0.0,
            "eastbound_jetlag": 0.0,
            "altitude_kft": round(alt_kft, 2),
        }

    lat1, lon1, tz1, _ = NBA_ARENAS[prev_city_team]
    lat2, lon2, tz2, _ = curr
    r = 3958.8  # miles
    p1, p2 = math.radians(lat1), math.radians(lat2)
    dp = math.radians(lat2 - lat1)
    dl = math.radians(lon2 - lon1)
    a = math.sin(dp / 2.0) ** 2 + math.cos(p1) * math.cos(p2) * math.sin(dl / 2.0) ** 2
    miles = 2.0 * r * math.asin(min(1.0, math.sqrt(a)))

    # Positive tz_delta means flying East (losing sleep hours -> stronger NBA fatigue)
    tz_delta = float(tz2 - tz1)
    eastbound = max(0.0, tz_delta)
    return {
        "travel_miles": round(miles, 1),
        "tz_shift": tz_delta,
        "eastbound_jetlag": eastbound,
        "altitude_kft": round(alt_kft, 2),
    }


def american_to_decimal(odds_val: Any) -> float | None:
    """Convert American odds (e.g. -179, +150, 'EVEN') to decimal odds."""
    if odds_val is None:
        return None
    s = str(odds_val).strip().upper()
    if not s:
        return None
    if s in ("EVEN", "EV"):
        return 2.0
    try:
        v = float(s)
    except ValueError:
        return None
    if v == 0:
        return None
    if abs(v) < 10.0 and v > 1.0:
        return round(v, 3)  # already decimal
    if v > 0:
        return round(1.0 + v / 100.0, 3)
    return round(1.0 + 100.0 / abs(v), 3)


def devig_prob(dec_a: float | None, dec_b: float | None) -> float | None:
    if not dec_a or not dec_b or dec_a <= 1.0 or dec_b <= 1.0:
        return None
    pa, pb = 1.0 / dec_a, 1.0 / dec_b
    return round(pa / (pa + pb), 4)


def _parse_line_float(raw: Any) -> float | None:
    if raw is None:
        return None
    s = str(raw).strip().lower().lstrip("ou")
    if s in ("even", "pk", "pick"):
        return 0.0
    try:
        return float(s)
    except ValueError:
        return None


def _fetch_single_espn_summary(game: dict[str, Any]) -> tuple[str, dict[str, Any]]:
    gkey = game["game_key"]
    eid = str(game.get("espn_id") or "")
    if not eid:
        return gkey, {}

    try:
        r = requests.get(ESPN_SUMMARY_URL, params={"event": eid}, timeout=12)
        if r.status_code != 200:
            return gkey, {}
        data = r.json()
    except Exception:
        return gkey, {}

    out: dict[str, Any] = {}

    # 1) Pickcenter: Opening vs Current (Close) Spread, Total, Moneyline
    pcs = data.get("pickcenter") or []
    if pcs:
        pc = pcs[0]
        provider = (pc.get("provider") or {}).get("name", "ESPN")
        ps = pc.get("pointSpread") or {}
        tot = pc.get("total") or {}
        ml = pc.get("moneyline") or {}

        open_sp = _parse_line_float(((ps.get("home") or {}).get("open") or {}).get("line"))
        close_sp = _parse_line_float(((ps.get("home") or {}).get("close") or {}).get("line"))
        if close_sp is None and pc.get("spread") is not None:
            close_sp = _parse_line_float(pc.get("spread"))

        open_tot = _parse_line_float(((tot.get("over") or {}).get("open") or {}).get("line"))
        close_tot = _parse_line_float(((tot.get("over") or {}).get("close") or {}).get("line"))
        if close_tot is None and pc.get("overUnder") is not None:
            close_tot = _parse_line_float(pc.get("overUnder"))

        open_h_ml = american_to_decimal(((ml.get("home") or {}).get("open") or {}).get("odds"))
        open_a_ml = american_to_decimal(((ml.get("away") or {}).get("open") or {}).get("odds"))
        close_h_ml = american_to_decimal(((ml.get("home") or {}).get("close") or {}).get("odds"))
        close_a_ml = american_to_decimal(((ml.get("away") or {}).get("close") or {}).get("odds"))

        open_h_prob = devig_prob(open_h_ml, open_a_ml)
        close_h_prob = devig_prob(close_h_ml, close_a_ml)

        out["soft_book"] = provider
        out["open_spread_home"] = open_sp
        out["close_spread_home"] = close_sp
        out["spread_move"] = round(close_sp - open_sp, 1) if (open_sp is not None and close_sp is not None) else None
        out["open_total"] = open_tot
        out["close_total"] = close_tot
        out["total_move"] = round(close_tot - open_tot, 1) if (open_tot is not None and close_tot is not None) else None
        out["soft_home_ml"] = close_h_ml
        out["soft_away_ml"] = close_a_ml
        out["open_home_prob"] = open_h_prob
        out["soft_home_prob"] = close_h_prob
        out["ml_prob_move_pp"] = (
            round((close_h_prob - open_h_prob) * 100.0, 1)
            if (open_h_prob is not None and close_h_prob is not None)
            else None
        )

    # 2) Against The Spread (ATS) team records
    ats_list = data.get("againstTheSpread") or []
    ats_info: dict[str, str] = {}
    for entry in ats_list:
        abbr = normalize_team((entry.get("team") or {}).get("abbreviation", ""))
        recs = entry.get("records") or []
        if abbr and recs:
            summary = recs[0].get("summary") or ""
            if summary:
                ats_info[abbr] = summary
    if ats_info:
        out["ats_records"] = ats_info

    # 3) Season H2H series summary
    series = data.get("seasonseries") or []
    if series:
        s0 = series[0]
        out["season_series"] = s0.get("summary") or s0.get("shortSummary") or ""

    # 4) Officials / Referees + notable tendency tags
    officials = (data.get("gameInfo") or {}).get("officials") or []
    ref_names = [o.get("displayName") or o.get("fullName") for o in officials if o.get("displayName") or o.get("fullName")]
    if ref_names:
        out["referees"] = ref_names[:3]
        ref_lean_score = 0
        ref_notes: list[str] = []
        for rn in ref_names[:3]:
            if rn in NOTABLE_NBA_REFS:
                lean, desc = NOTABLE_NBA_REFS[rn]
                ref_lean_score += 1 if lean == "OVER" else -1
                ref_notes.append(f"{rn}({lean})")
        out["ref_ou_lean"] = "OVER" if ref_lean_score > 0 else ("UNDER" if ref_lean_score < 0 else "NEUTRAL")
        out["ref_notes"] = ref_notes

    return gkey, out


def fetch_espn_slate_signals(games: list[dict[str, Any]]) -> dict[str, dict[str, Any]]:
    """Fetch ESPN opening/closing line movement, ATS records, H2H, and referees in parallel."""
    if not games:
        return {}
    results: dict[str, dict[str, Any]] = {}
    with ThreadPoolExecutor(max_workers=8) as pool:
        futs = [pool.submit(_fetch_single_espn_summary, g) for g in games]
        for f in as_completed(futs):
            try:
                gkey, payload = f.result()
                results[gkey] = payload
            except Exception:
                pass
    return results


# ---------------------------------------------------------------------------
# Empirical Odds-Bucket Calibration (Works for ALL 5 Leagues!)
# ---------------------------------------------------------------------------

# Fair implied probability buckets -> equivalent fair decimal odds & KR Proto (~87% payout) odds
ODDS_BUCKETS: list[tuple[str, float, float, str]] = [
    ("1.01~1.30", 0.769, 1.001, "초정배 (프로토 ~1.15이하)"),
    ("1.30~1.50", 0.667, 0.769, "강정배 (프로토 1.15~1.32)"),
    ("1.50~1.70", 0.588, 0.667, "중정배 (프로토 1.32~1.50)"),
    ("1.70~1.95", 0.513, 0.588, "약정배 (프로토 1.50~1.72)"),
    ("1.95~2.30", 0.435, 0.513, "박빙/약역배 (프로토 1.72~2.02)"),
    ("2.30~3.00", 0.333, 0.435, "중역배 (프로토 2.02~2.65)"),
    ("3.00+", 0.000, 0.333, "대역배 (프로토 2.65+)"),
]


def compute_league_odds_buckets(
    probs_home: np.ndarray,
    home_wins: np.ndarray,
    margins_home: np.ndarray,
    totals: np.ndarray,
    league_label: str,
) -> dict[str, Any]:
    """
    Build empirical calibration table by fair-odds bucket for BOTH Home and Away sides.
    Applies a 1-parameter league home-rate logit intercept so buckets reveal TRUE
    favorite-vs-underdog distortions (not static Elo home-court offset).
    """
    p_raw = np.clip(np.asarray(probs_home, dtype=float), 0.03, 0.97)
    w_h = np.asarray(home_wins, dtype=float)
    m_h = np.asarray(margins_home, dtype=float)
    tot = np.asarray(totals, dtype=float)
    med_total = float(np.median(tot)) if len(tot) else 0.0

    # 1-DOF logit intercept shift so overall mean expected prob == actual league home win rate
    if len(w_h) >= 30:
        logits = np.log(p_raw / (1.0 - p_raw))
        target_mean = float(np.clip(w_h.mean(), 0.25, 0.75))
        lo_s, hi_s = -1.5, 1.5
        for _ in range(30):
            mid = 0.5 * (lo_s + hi_s)
            m_p = float(np.mean(1.0 / (1.0 + np.exp(-(logits + mid)))))
            if m_p < target_mean:
                lo_s = mid
            else:
                hi_s = mid
        p_h = np.clip(1.0 / (1.0 + np.exp(-(logits + 0.5 * (lo_s + hi_s)))), 0.03, 0.97)
    else:
        p_h = p_raw

    def _agg_side(probs: np.ndarray, wins: np.ndarray, margins: np.ndarray) -> list[dict[str, Any]]:
        rows: list[dict[str, Any]] = []
        for label, lo, hi, desc in ODDS_BUCKETS:
            mask = (probs >= lo) & (probs < hi)
            n = int(mask.sum())
            if n == 0:
                continue
            actual = float(wins[mask].mean())
            expected = float(probs[mask].mean())
            bias_pp = round((actual - expected) * 100.0, 1)
            avg_m = round(float(margins[mask].mean()), 2)
            avg_t = round(float(tot[mask].mean()), 1)
            over_r = round(float((tot[mask] > med_total).mean()), 4)
            # Fair ROI if betting at fair implied odds (1/expected): actual / expected - 1
            fair_roi_pct = round((actual / max(expected, 0.05) - 1.0) * 100.0, 1)
            tag = "정상"
            if n >= 20:
                if bias_pp <= -3.5:
                    tag = "정배거품/주의"
                elif bias_pp >= 3.5:
                    tag = "꿀구간/밸류"
            rows.append({
                "bucket": label,
                "desc": desc,
                "prob_lo": lo,
                "prob_hi": hi,
                "n": n,
                "actual_win_rate": round(actual, 4),
                "expected_win_rate": round(expected, 4),
                "bias_pp": bias_pp,
                "fair_roi_pct": fair_roi_pct,
                "avg_margin": avg_m,
                "avg_total": avg_t,
                "over_rate": over_r,
                "tag": tag,
            })
        return rows

    return {
        "label": league_label,
        "total_games": int(len(w_h)),
        "median_total": round(med_total, 1),
        "home_win_rate_overall": round(float(w_h.mean()), 4) if len(w_h) else 0.5,
        "home_buckets": _agg_side(p_h, w_h, m_h),
        "away_buckets": _agg_side(1.0 - p_h, 1.0 - w_h, -m_h),
    }


def save_odds_buckets_entry(league_key: str, entry: dict[str, Any]) -> None:
    """Merge a league's empirical odds-bucket table into docs/odds_buckets.json without overwriting other leagues."""
    DOCS_DIR.mkdir(parents=True, exist_ok=True)
    path = DOCS_DIR / "odds_buckets.json"
    existing: dict[str, Any] = {}
    if path.exists():
        try:
            existing = json.loads(path.read_text(encoding="utf-8"))
        except Exception:
            existing = {}
    existing[league_key] = entry
    path.write_text(json.dumps(existing, ensure_ascii=False, indent=2), encoding="utf-8")
