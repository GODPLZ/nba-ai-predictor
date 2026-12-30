from __future__ import annotations

import json
from datetime import datetime, timedelta, timezone
from io import StringIO
from typing import Any

import numpy as np
import pandas as pd
import requests

from config.settings import DOCS_DIR, RAW_DIR, normalize_team, team_ko
from src.data.fetch_nba import HOOPR_PLAYER_BOX_URL, current_nba_season, season_to_end_year

KST = timezone(timedelta(hours=9))


def _pos_bucket(raw_pos: Any) -> str:
    s = str(raw_pos or "").upper().strip()
    if s in ("C",):
        return "C"
    if s in ("PF", "SF", "F"):
        return "F"
    return "G"


def fetch_player_gamelogs(season: str | None = None, force_refresh: bool = True) -> pd.DataFrame:
    """Download & cache current-season NBA game-by-game player boxscores from hoopR (0 API quota)."""
    season = season or current_nba_season()
    cache_path = RAW_DIR / f"player_box_gamelogs_{season}.csv"
    if cache_path.exists() and not force_refresh:
        mtime = datetime.fromtimestamp(cache_path.stat().st_mtime)
        if (datetime.now() - mtime).total_seconds() < 12 * 3600:
            try:
                return pd.read_csv(cache_path, low_memory=False)
            except Exception:
                pass

    end_year = season_to_end_year(season)
    url = HOOPR_PLAYER_BOX_URL.format(end_year=end_year)
    try:
        resp = requests.get(url, timeout=45)
        resp.raise_for_status()
        raw = pd.read_csv(StringIO(resp.text), low_memory=False)
        if not raw.empty:
            if "season_type" in raw.columns:
                raw = raw[raw["season_type"].isin([2, 3])].copy()
            keep = [
                "game_id", "game_date", "athlete_display_name", "athlete_short_name",
                "team_abbreviation", "opponent_team_abbreviation", "home_away",
                "athlete_position_abbreviation", "starter", "minutes",
                "points", "rebounds", "assists", "three_point_field_goals_made",
                "three_point_field_goals_attempted", "field_goals_attempted",
                "free_throws_attempted", "steals", "blocks", "turnovers",
            ]
            cols = [c for c in keep if c in raw.columns]
            sub = raw[cols].copy()
            sub.to_csv(cache_path, index=False)
            return sub
    except Exception as exc:
        print(f"[WARN] Could not refresh player box gamelogs: {exc}")

    if cache_path.exists():
        return pd.read_csv(cache_path, low_memory=False)
    return pd.DataFrame()


def _compute_dvp_multipliers(played: pd.DataFrame) -> dict[tuple[str, str], dict[str, float]]:
    """
    Compute Bayesian-shrunk Defense vs Position (DvP) multipliers per (opp_team, pos_bucket).
    Shows how much more/less each opponent allows to Guards/Forwards/Centers vs league avg.
    """
    stats = ("points", "rebounds", "assists", "fg3m")
    # Per-game team totals allowed to each position bucket
    grp = played.groupby(["game_id", "opp_abbr", "pos_b"], as_index=False).agg(
        points=("points", "sum"),
        rebounds=("rebounds", "sum"),
        assists=("assists", "sum"),
        fg3m=("fg3m", "sum"),
    )
    lg_avg = grp.groupby("pos_b")[list(stats)].mean().to_dict("index")
    opp_agg = grp.groupby(["opp_abbr", "pos_b"], as_index=False).agg(
        n=("game_id", "count"),
        points=("points", "mean"),
        rebounds=("rebounds", "mean"),
        assists=("assists", "mean"),
        fg3m=("fg3m", "mean"),
    )

    dvp: dict[tuple[str, str], dict[str, float]] = {}
    prior_n = 12.0  # Bayesian shrinkage weight
    for r in opp_agg.itertuples(index=False):
        pb = str(r.pos_b)
        base = lg_avg.get(pb, {})
        n = float(r.n)
        mults: dict[str, float] = {}
        for st in stats:
            bval = max(float(base.get(st, 1.0)), 1.0)
            shrunk = (n * float(getattr(r, st)) + prior_n * bval) / (n + prior_n)
            mults[st] = round(float(np.clip(shrunk / bval, 0.89, 1.13)), 3)
        dvp[(str(r.opp_abbr), pb)] = mults
    return dvp


def build_nba_player_props(
    slate_date: str,
    predictions: list[dict[str, Any]],
    injuries: dict[str, dict[str, Any]],
    force_refresh: bool = True,
) -> dict[str, Any]:
    """
    Build quantitative NBA Player Props projections (PTS, REB, AST, 3PM, PRA) for today's slate:
      - Recency-weighted rate (45% L5 + 35% L10 + 20% Season)
      - Teammate-Out Usage Boost (fresh OUT high-scoring teammates redistribute usage)
      - Defense vs Position (DvP) matchup multiplier
      - Game Pace & Home/Away split
      - Blowout (Garbage-Time) starter minute reduction & B2B fatigue
      - Exact last-10 game logs & empirical sigma for instant EV% & hit-rate evaluation
    Saves docs/props.json.
    """
    raw = fetch_player_gamelogs(force_refresh=force_refresh)
    if raw.empty or not predictions:
        payload = {
            "slate_date": slate_date,
            "updated_kst": datetime.now(KST).strftime("%Y-%m-%d %H:%M KST"),
            "top_over_picks": [],
            "top_under_picks": [],
            "games": [],
            "players": [],
        }
        (DOCS_DIR / "props.json").write_text(json.dumps(payload, ensure_ascii=False, indent=2), encoding="utf-8")
        return payload

    df = raw.copy()
    df["minutes"] = pd.to_numeric(df["minutes"], errors="coerce").fillna(0.0)
    played = df[df["minutes"] >= 4.0].copy()
    for src, dst in [
        ("points", "points"),
        ("rebounds", "rebounds"),
        ("assists", "assists"),
        ("three_point_field_goals_made", "fg3m"),
        ("field_goals_attempted", "fga"),
        ("free_throws_attempted", "fta"),
    ]:
        played[dst] = pd.to_numeric(played.get(src, 0.0), errors="coerce").fillna(0.0)

    played["pra"] = played["points"] + played["rebounds"] + played["assists"]
    played["team_abbr"] = played["team_abbreviation"].astype(str).map(normalize_team)
    played["opp_abbr"] = played["opponent_team_abbreviation"].astype(str).map(normalize_team)
    played["pos_b"] = played.get("athlete_position_abbreviation", "G").map(_pos_bucket)
    played["game_date"] = pd.to_datetime(played["game_date"], errors="coerce")
    played = played.dropna(subset=["game_date"]).sort_values(["game_date", "game_id"])

    dvp_map = _compute_dvp_multipliers(played)
    max_dt = played["game_date"].max()

    # Pre-index per-player game logs (latest team for trades)
    player_groups: dict[str, pd.DataFrame] = {}
    player_team: dict[str, str] = {}
    for name, grp in played.groupby("athlete_display_name"):
        if len(grp) < 4:
            continue
        last_tm = str(grp["team_abbr"].iloc[-1])
        player_groups[str(name)] = grp
        player_team[str(name)] = last_tm

    # Build quick team-level season PPG map for OUT teammates
    team_players: dict[str, list[str]] = {}
    for pname, tm in player_team.items():
        team_players.setdefault(tm, []).append(pname)

    all_players_out: list[dict[str, Any]] = []
    games_out: list[dict[str, Any]] = []
    over_cands: list[dict[str, Any]] = []
    under_cands: list[dict[str, Any]] = []

    for g in predictions:
        h = g["home_team"]
        a = g["away_team"]
        ctx = g.get("context") or {}
        ds_tc = (g.get("deep_stats") or {}).get("team_compare") or {}
        exp_pace = float(ctx.get("exp_pace") or 99.0)
        pred_mgn = abs(float(g.get("pred_margin_home") or 0.0))
        mkt_sp = abs(float((g.get("spread") or {}).get("market_home_spread") or pred_mgn))
        eff_blowout = max(pred_mgn, mkt_sp)

        game_entry = {
            "game_key": g["game_key"],
            "matchup": f"{g['away_ko']} @ {g['home_ko']}",
            "away_team": a,
            "home_team": h,
            "away_ko": g["away_ko"],
            "home_ko": g["home_ko"],
            "tipoff_kst": g.get("tipoff_kst", ""),
            "exp_pace": round(exp_pace, 1),
            "blowout_risk": eff_blowout >= 11.5,
            "players": [],
        }

        for side_tm, opp_tm, is_home in [(a, h, False), (h, a, True)]:
            tm_pace = float(((ds_tc.get("home" if is_home else "away")) or {}).get("pace_10") or 99.0)
            pace_mult = float(np.clip(exp_pace / max(tm_pace, 88.0), 0.95, 1.06))
            is_b2b = bool(ctx.get("home_b2b" if is_home else "away_b2b", False))

            # Identify OUT / Doubtful players on this team right now!
            inj_list = (injuries.get(side_tm) or {}).get("players", [])
            out_names_lower: set[str] = set()
            fresh_out_names: list[str] = []
            missing_pts = 0.0
            for p_inj in inj_list:
                st_str = str(p_inj.get("status", "")).lower()
                if "out" in st_str or "doubt" in st_str:
                    nm = str(p_inj.get("name", ""))
                    out_names_lower.add(nm.lower())
                    # Check if this OUT player actually played recently (<= 16 days) to avoid double-counting long-term OUT!
                    p_df = player_groups.get(nm)
                    if p_df is not None and not p_df.empty:
                        days_ago = int((max_dt - p_df["game_date"].iloc[-1]).days)
                        avg_p = float(p_df["points"].tail(15).mean())
                        if days_ago <= 16 and avg_p >= 11.0:
                            missing_pts += avg_p
                            fresh_out_names.append(f"{nm.split()[-1]}({avg_p:.0f}p)")

            # Bounded team usage boost from fresh missing scoring!
            usage_pts_boost = float(np.clip(missing_pts * 0.0042, 0.0, 0.13))  # up to +13%
            usage_ast_boost = float(np.clip(missing_pts * 0.0035, 0.0, 0.10))
            usage_reb_boost = float(np.clip(missing_pts * 0.0022, 0.0, 0.07))

            # Collect active rotation players for this team (top 6 by recent minutes)
            cands = []
            for pname in team_players.get(side_tm, []):
                if pname.lower() in out_names_lower:
                    continue
                p_df = player_groups[pname]
                # Skip inactive players who haven't played in 18+ days
                if int((max_dt - p_df["game_date"].iloc[-1]).days) > 18:
                    continue
                l10 = p_df.tail(10)
                l5 = p_df.tail(5)
                min_10 = float(l10["minutes"].mean())
                min_5 = float(l5["minutes"].mean())
                if min_10 < 19.0 and min_5 < 20.0:
                    continue
                cands.append((min_5 * 0.55 + min_10 * 0.45, pname, p_df))

            cands.sort(key=lambda x: x[0], reverse=True)
            for _, pname, p_df in cands[:6]:
                l5 = p_df.tail(5)
                l10 = p_df.tail(10)
                pos_b = str(p_df["pos_b"].iloc[-1])
                short_name = str(p_df["athlete_short_name"].iloc[-1]) if "athlete_short_name" in p_df.columns else pname
                is_starter = bool(p_df["starter"].tail(5).astype(bool).mean() >= 0.5) if "starter" in p_df.columns else (float(l5["minutes"].mean()) >= 26.0)

                min_s = float(p_df["minutes"].mean())
                min_10 = float(l10["minutes"].mean())
                min_5 = float(l5["minutes"].mean())
                base_min = 0.45 * min_5 + 0.35 * min_10 + 0.20 * min_s

                # Apply blowout garbage-time minute trim for starters & B2B fatigue
                min_mult = 1.0
                if eff_blowout >= 14.0 and is_starter:
                    min_mult *= 0.93
                elif eff_blowout >= 11.5 and is_starter:
                    min_mult *= 0.96
                if is_b2b:
                    min_mult *= 0.97
                # If fresh high-usage teammate is OUT, active starters get +3~5% minute bump
                if missing_pts >= 15.0 and is_starter:
                    min_mult *= 1.035

                proj_min = float(np.clip(base_min * min_mult, 14.0, 39.5))
                min_ratio = proj_min / max(base_min, 12.0)

                dvp = dvp_map.get((opp_tm, pos_b), {"points": 1.0, "rebounds": 1.0, "assists": 1.0, "fg3m": 1.0})
                venue_mult = 1.015 if is_home else 0.985

                def _proj_stat(col: str, dvp_key: str, u_boost: float, min_sig: float) -> dict[str, Any]:
                    s_avg = float(p_df[col].mean())
                    avg10 = float(l10[col].mean())
                    avg5 = float(l5[col].mean())
                    base = 0.42 * avg5 + 0.36 * avg10 + 0.22 * s_avg
                    mult = min_ratio * pace_mult * dvp[dvp_key] * venue_mult * (1.0 + u_boost)
                    if is_b2b and col in ("points", "fg3m"):
                        mult *= 0.975
                    proj = max(0.3, base * mult)
                    vals10 = [int(round(v)) for v in l10[col].tolist()]
                    std_raw = float(np.std(p_df[col].tail(20))) if len(p_df) >= 6 else min_sig
                    sigma = max(min_sig, std_raw)
                    # Net contextual edge % vs season/10G anchor
                    anchor = 0.6 * avg10 + 0.4 * s_avg
                    delta = proj - anchor
                    delta_pct = (delta / max(anchor, 1.5)) * 100.0
                    return {
                        "proj": round(proj, 1),
                        "season": round(s_avg, 1),
                        "l10": round(avg10, 1),
                        "l5": round(avg5, 1),
                        "sigma": round(sigma, 2),
                        "delta": round(delta, 1),
                        "delta_pct": round(delta_pct, 1),
                        "last10": vals10,
                    }

                pts_p = _proj_stat("points", "points", usage_pts_boost, 4.8)
                reb_p = _proj_stat("rebounds", "rebounds", usage_reb_boost, 2.2)
                ast_p = _proj_stat("assists", "assists", usage_ast_boost, 1.8)
                fg3_p = _proj_stat("fg3m", "fg3m", usage_pts_boost * 0.75, 1.25)

                pra_proj = round(pts_p["proj"] + reb_p["proj"] + ast_p["proj"], 1)
                pra_s = round(float(p_df["pra"].mean()), 1)
                pra_10 = round(float(l10["pra"].mean()), 1)
                pra_5 = round(float(l5["pra"].mean()), 1)
                pra_sig = round(max(6.2, float(np.std(p_df["pra"].tail(20)))), 2)
                pra_anchor = 0.6 * pra_10 + 0.4 * pra_s
                pra_p = {
                    "proj": pra_proj,
                    "season": pra_s,
                    "l10": pra_10,
                    "l5": pra_5,
                    "sigma": pra_sig,
                    "delta": round(pra_proj - pra_anchor, 1),
                    "delta_pct": round(((pra_proj - pra_anchor) / max(pra_anchor, 5.0)) * 100.0, 1),
                    "last10": [int(round(v)) for v in l10["pra"].tolist()],
                }

                # Check GTD/Questionable status for this player themselves
                self_gtd = any(
                    str(p_inj.get("name", "")).lower() == pname.lower()
                    for p_inj in inj_list
                )

                flags: list[str] = []
                if fresh_out_names and is_starter:
                    flags.append(f"동료결장 수혜({', '.join(fresh_out_names[:2])} OUT → 사용률 +{round(usage_pts_boost*100)}%)")
                if dvp["points"] >= 1.05:
                    flags.append(f"상대 {pos_b}포지션 득점허용 약점(+{round((dvp['points']-1)*100)}%)")
                elif dvp["points"] <= 0.94:
                    flags.append(f"상대 {pos_b}포지션 수비 강함({round((dvp['points']-1)*100)}%)")
                if dvp["rebounds"] >= 1.06 and reb_p["l10"] >= 6.0:
                    flags.append(f"상대 리바 허용 약점(+{round((dvp['rebounds']-1)*100)}%)")
                if dvp["assists"] >= 1.06 and ast_p["l10"] >= 4.5:
                    flags.append(f"상대 어시 허용 약점(+{round((dvp['assists']-1)*100)}%)")
                if pace_mult >= 1.025:
                    flags.append(f"템포 상승(페이스 {exp_pace:.1f})")
                elif pace_mult <= 0.975:
                    flags.append(f"저템포 경기(페이스 {exp_pace:.1f})")
                if eff_blowout >= 12.0 and is_starter:
                    flags.append(f"가비지 리스크(예상마진 {eff_blowout:.1f}점 → 4Q 휴식 주의)")
                if is_b2b:
                    flags.append("백투백 피로")
                if self_gtd:
                    flags.append("⚠️ 본인 GTD/출전여부 직전 확인 필수")

                p_obj = {
                    "name": pname,
                    "short_name": short_name,
                    "team": side_tm,
                    "team_ko": team_ko(side_tm),
                    "opp": opp_tm,
                    "opp_ko": team_ko(opp_tm),
                    "is_home": is_home,
                    "game_key": g["game_key"],
                    "matchup": game_entry["matchup"],
                    "tipoff_kst": g.get("tipoff_kst", ""),
                    "pos": pos_b,
                    "starter": is_starter,
                    "gtd": self_gtd,
                    "proj_min": round(proj_min, 1),
                    "avg_min_10": round(min_10, 1),
                    "pts": pts_p,
                    "reb": reb_p,
                    "ast": ast_p,
                    "fg3m": fg3_p,
                    "pra": pra_p,
                    "dvp": dvp,
                    "flags": flags,
                }
                all_players_out.append(p_obj)
                game_entry["players"].append(p_obj)

                # Collect high-conviction OVER & UNDER prop spots (skip self-GTD players from top picks!)
                if not self_gtd and is_starter:
                    for stat_key, stat_ko, obj, min_anchor, cut_step in [
                        ("pts", "득점", pts_p, 13.0, 1.5),
                        ("reb", "리바운드", reb_p, 5.5, 0.8),
                        ("ast", "어시스트", ast_p, 4.5, 0.8),
                        ("fg3m", "3점성공", fg3_p, 2.0, 0.5),
                        ("pra", "PRA(득+리+어)", pra_p, 24.0, 2.0),
                    ]:
                        if obj["l10"] < min_anchor:
                            continue
                        # Strong OVER candidate: context boost + hot recent trend + no heavy blowout risk
                        if obj["delta_pct"] >= 6.5 and eff_blowout < 13.5:
                            cutoff = round((obj["proj"] - cut_step) * 2) / 2
                            if cutoff == int(cutoff):
                                cutoff -= 0.5
                            hit10 = sum(1 for v in obj["last10"] if v > cutoff)
                            score = obj["delta_pct"] + (hit10 - 5) * 1.6 + (3.0 if fresh_out_names else 0.0)
                            over_cands.append({
                                "score": round(score, 2),
                                "name": pname,
                                "short_name": short_name,
                                "team_ko": team_ko(side_tm),
                                "opp_ko": team_ko(opp_tm),
                                "matchup": game_entry["matchup"],
                                "stat": stat_key,
                                "stat_ko": stat_ko,
                                "dir": "OVER",
                                "proj": obj["proj"],
                                "cutoff": cutoff,
                                "l10": obj["l10"],
                                "l5": obj["l5"],
                                "hit10": f"{hit10}/{len(obj['last10'])}",
                                "delta_pct": obj["delta_pct"],
                                "reasons": flags[:2],
                            })
                        # Strong UNDER candidate: blowout / B2B / tough DvP / slow pace
                        elif obj["delta_pct"] <= -5.5:
                            cutoff = round((obj["proj"] + cut_step) * 2) / 2
                            if cutoff == int(cutoff):
                                cutoff += 0.5
                            hit10 = sum(1 for v in obj["last10"] if v < cutoff)
                            score = abs(obj["delta_pct"]) + (hit10 - 5) * 1.5 + (2.5 if eff_blowout >= 12.0 else 0.0)
                            under_cands.append({
                                "score": round(score, 2),
                                "name": pname,
                                "short_name": short_name,
                                "team_ko": team_ko(side_tm),
                                "opp_ko": team_ko(opp_tm),
                                "matchup": game_entry["matchup"],
                                "stat": stat_key,
                                "stat_ko": stat_ko,
                                "dir": "UNDER",
                                "proj": obj["proj"],
                                "cutoff": cutoff,
                                "l10": obj["l10"],
                                "l5": obj["l5"],
                                "hit10": f"{hit10}/{len(obj['last10'])}",
                                "delta_pct": obj["delta_pct"],
                                "reasons": flags[:2],
                            })

        games_out.append(game_entry)

    # Deduplicate to max 1 best stat per player in top lists
    def _dedup_top(cands: list[dict[str, Any]], limit: int) -> list[dict[str, Any]]:
        cands.sort(key=lambda x: x["score"], reverse=True)
        seen: set[str] = set()
        out: list[dict[str, Any]] = []
        for c in cands:
            if c["name"] in seen:
                continue
            seen.add(c["name"])
            out.append(c)
            if len(out) >= limit:
                break
        return out

    top_over = _dedup_top(over_cands, 8)
    top_under = _dedup_top(under_cands, 6)

    payload = {
        "slate_date": slate_date,
        "updated_kst": datetime.now(KST).strftime("%Y-%m-%d %H:%M KST"),
        "player_count": len(all_players_out),
        "top_over_picks": top_over,
        "top_under_picks": top_under,
        "games": games_out,
        "players": all_players_out,
    }
    (DOCS_DIR / "props.json").write_text(json.dumps(payload, ensure_ascii=False, indent=2), encoding="utf-8")
    print(f"[PROPS] Saved NBA player props ({len(all_players_out)} players, {len(top_over)} OVER / {len(top_under)} UNDER spots) -> docs/props.json")
    return payload
