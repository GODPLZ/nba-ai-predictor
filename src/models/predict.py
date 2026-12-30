from __future__ import annotations

from typing import Any

import numpy as np
import pandas as pd
from scipy.stats import norm

from config.settings import team_ko
from src.features.engineer import TeamHistoryState, build_live_feature_row
from src.models.quarter_ml import TeamQuarterState, predict_quarters_ml
from src.models.quarters import build_deep_matchup_stats, predict_game_quarters


def _confidence_tier(prob: float, edge_pts: float | None = None) -> str:
    """Assign A/B/C confidence tier based on calibrated probability & point edge."""
    if edge_pts is not None:
        ae = abs(edge_pts)
        if ae >= 3.5 and prob >= 0.58:
            return "A"
        if ae >= 1.8 and prob >= 0.54:
            return "B"
        return "C"
    if prob >= 0.68:
        return "A"
    if prob >= 0.58:
        return "B"
    return "C"


def _ml_value_tier(prob: float, pick_odds: float | None) -> str:
    """Assign Moneyline A/B/C tier strictly by VALUE (ban <1.45 low-odds trash favorites from A-tier!)."""
    if pick_odds is not None and pick_odds > 1.0:
        ev_pct = (prob * pick_odds - 1.0) * 100.0
        if pick_odds < 1.45:
            return "B" if ev_pct >= 3.0 else "C"
        if ev_pct >= 3.5:
            return "A"
        if ev_pct >= 0.0:
            return "B"
        return "C"
    return _confidence_tier(prob)


def predict_slate(
    games: list[dict[str, Any]],
    bundle: dict[str, Any],
    team_states: dict[str, TeamHistoryState],
    elo_ratings: dict[str, float],
    injuries: dict[str, dict[str, Any]],
    odds_map: dict[tuple[str, str], dict[str, Any]],
    games_df: pd.DataFrame | None = None,
    quarter_profiles: dict[str, dict[str, Any]] | None = None,
    q_bundle: dict[str, Any] | None = None,
    q_states: dict[str, TeamQuarterState] | None = None,
    espn_signals: dict[str, dict[str, Any]] | None = None,
) -> list[dict[str, Any]]:
    """
    Generate Win (Moneyline), Point Spread (핸디캡), and Over/Under (오버언더) predictions
    for each game in today's slate, incorporating live injury penalties and bookmaker lines.
    """
    feature_cols: list[str] = bundle["feature_cols"]
    win_model = bundle["win_model"]
    margin_model = bundle["margin_model"]
    total_model = bundle["total_model"]
    margin_sigma = max(float(bundle.get("margin_sigma", 12.5)), 8.0)
    total_sigma = max(float(bundle.get("total_sigma", 17.5)), 11.0)

    predictions: list[dict[str, Any]] = []

    for g in games:
        h = g["home_team"]
        a = g["away_team"]
        us_date = g["us_date"]

        feat_dict = build_live_feature_row(
            team_states=team_states,
            elo_ratings=elo_ratings,
            home_team=h,
            away_team=a,
            game_date=us_date,
            is_playoffs=0,
        )
        X = pd.DataFrame([[feat_dict[c] for c in feature_cols]], columns=feature_cols)

        # Raw model outputs
        raw_home_win_prob = float(win_model.predict_proba(X)[0, 1])
        raw_margin = float(margin_model.predict(X)[0])  # Home - Away
        raw_total = float(total_model.predict(X)[0])

        # Live injury adjustment
        h_inj = injuries.get(h, {"penalty_pts": 0.0, "players": []})
        a_inj = injuries.get(a, {"penalty_pts": 0.0, "players": []})
        h_pen = float(h_inj["penalty_pts"])
        a_pen = float(a_inj["penalty_pts"])

        # Net spread shift: if away loses more fresh impact than home, home margin improves
        injury_margin_shift = round((a_pen - h_pen) * 0.65, 2)
        # Centered total adjustment: only unusually heavy fresh injuries push totals down (avoids systematic Under bias)
        excess_inj = (h_pen + a_pen) - 2.2
        injury_total_shift = round(float(np.clip(-excess_inj * 0.22, -3.5, 1.5)), 2)

        adj_margin = raw_margin + injury_margin_shift
        adj_total = raw_total + injury_total_shift

        # Blend classifier probability with margin-implied Normal CDF probability (keeps Win & Spread coherent)
        margin_win_prob = float(norm.cdf(adj_margin / margin_sigma))
        # Adjust raw_home_win_prob slightly for injury shift too
        inj_prob_delta = float(norm.cdf(adj_margin / margin_sigma) - norm.cdf(raw_margin / margin_sigma))
        adj_home_win_prob = float(np.clip(0.55 * np.clip(raw_home_win_prob + inj_prob_delta, 0.03, 0.97) + 0.45 * margin_win_prob, 0.04, 0.96))

        pred_home_score = round((adj_total + adj_margin) / 2.0, 1)
        pred_away_score = round((adj_total - adj_margin) / 2.0, 1)

        # Market odds lookup (Pinnacle Sharp -> ESPN Pickcenter/Scoreboard fallback)
        odds = odds_map.get((a, h), {})
        esig = (espn_signals or {}).get(g["game_key"], {})
        spread_home = odds.get("spread_home")
        total_line = odds.get("total_line")
        odds_source = odds.get("source")

        if spread_home is None:
            spread_home = esig.get("close_spread_home") if esig.get("close_spread_home") is not None else g.get("espn_spread_home")
            if spread_home is not None:
                odds_source = odds_source or esig.get("soft_book") or g.get("espn_odds_source", "ESPN")
        if total_line is None:
            total_line = esig.get("close_total") if esig.get("close_total") is not None else g.get("espn_total_line")
            if total_line is not None:
                odds_source = odds_source or esig.get("soft_book") or g.get("espn_odds_source", "ESPN")

        # Sharp (Pinnacle) vs Soft (ESPN/DraftKings) Discrepancy + Opening->Current Line Movement
        pin_prob = odds.get("market_home_win_prob")
        soft_prob = esig.get("soft_home_prob")
        sharp_prob_diff_pp = (
            round((pin_prob - soft_prob) * 100.0, 1)
            if (pin_prob is not None and soft_prob is not None)
            else None
        )
        sharp_spread_diff = (
            round(odds["spread_home"] - esig["close_spread_home"], 1)
            if (odds.get("spread_home") is not None and esig.get("close_spread_home") is not None)
            else None
        )
        sharp_total_diff = (
            round(odds["total_line"] - esig["close_total"], 1)
            if (odds.get("total_line") is not None and esig.get("close_total") is not None)
            else None
        )

        pro_tags: list[str] = []
        sp_move = esig.get("spread_move")
        tot_move = esig.get("total_move")
        if sp_move is not None and abs(sp_move) >= 1.0:
            side_txt = f"{team_ko(h)}쪽 자금" if sp_move < 0 else f"{team_ko(a)}쪽 자금"
            pro_tags.append(f"핸디무빙 {esig.get('open_spread_home'):+.1f}→{esig.get('close_spread_home'):+.1f} ({side_txt})")
        if tot_move is not None and abs(tot_move) >= 1.5:
            ou_txt = "오버 유입" if tot_move > 0 else "언더 유입"
            pro_tags.append(f"총점무빙 {esig.get('open_total'):.1f}→{esig.get('close_total'):.1f} ({ou_txt})")
        if sharp_prob_diff_pp is not None and abs(sharp_prob_diff_pp) >= 1.5:
            sh_tm = team_ko(h) if sharp_prob_diff_pp > 0 else team_ko(a)
            pro_tags.append(f"피나클 샤프 {sh_tm} 선호 ({sharp_prob_diff_pp:+.1f}%p)")
        if esig.get("ref_notes"):
            pro_tags.append(f"심판 {'·'.join(esig['ref_notes'][:2])}")
        if feat_dict.get("a_eastbound_jetlag", 0.0) >= 2.0:
            pro_tags.append(f"{team_ko(a)} 서→동 시차피로(+{int(feat_dict['a_eastbound_jetlag'])}h)")
        if feat_dict.get("altitude_fatigue_away", 0.0) >= 4.0:
            pro_tags.append(f"{team_ko(a)} 고지대 원정 피로")

        market_signals_obj: dict[str, Any] = {
            "soft_book": esig.get("soft_book"),
            "open_spread_home": esig.get("open_spread_home"),
            "close_spread_home": esig.get("close_spread_home"),
            "spread_move": sp_move,
            "open_total": esig.get("open_total"),
            "close_total": esig.get("close_total"),
            "total_move": tot_move,
            "open_home_prob": esig.get("open_home_prob"),
            "soft_home_prob": soft_prob,
            "pinnacle_home_prob": pin_prob,
            "ml_prob_move_pp": esig.get("ml_prob_move_pp"),
            "sharp_prob_diff_pp": sharp_prob_diff_pp,
            "sharp_spread_diff": sharp_spread_diff,
            "sharp_total_diff": sharp_total_diff,
            "ats_home": (esig.get("ats_records") or {}).get(h),
            "ats_away": (esig.get("ats_records") or {}).get(a),
            "season_series": esig.get("season_series"),
            "referees": esig.get("referees", []),
            "ref_ou_lean": esig.get("ref_ou_lean"),
            "ref_notes": esig.get("ref_notes", []),
            "h_travel_miles": round(feat_dict.get("h_travel_kmiles", 0.0) * 1000.0),
            "a_travel_miles": round(feat_dict.get("a_travel_kmiles", 0.0) * 1000.0),
            "a_eastbound_jetlag": int(feat_dict.get("a_eastbound_jetlag", 0.0)),
            "h_margin_std": round(feat_dict.get("h_margin_std_10", 11.5), 1),
            "a_margin_std": round(feat_dict.get("a_margin_std_10", 11.5), 1),
            "h_streak": int(feat_dict.get("h_streak_signed", 0.0)),
            "a_streak": int(feat_dict.get("a_streak_signed", 0.0)),
            "tags": pro_tags,
        }

        # 1) Moneyline (승패)
        if adj_home_win_prob >= 0.5:
            ml_pick_team = h
            ml_pick_side = "HOME"
            ml_pick_prob = adj_home_win_prob
        else:
            ml_pick_team = a
            ml_pick_side = "AWAY"
            ml_pick_prob = 1.0 - adj_home_win_prob

        market_home_prob = odds.get("market_home_win_prob") or esig.get("soft_home_prob")
        home_ml_dec = odds.get("home_ml_decimal") or esig.get("soft_home_ml")
        away_ml_dec = odds.get("away_ml_decimal") or esig.get("soft_away_ml")
        ml_edge_pct: float | None = None
        if market_home_prob is not None:
            if ml_pick_side == "HOME":
                ml_edge_pct = round((adj_home_win_prob - market_home_prob) * 100.0, 1)
            else:
                ml_edge_pct = round(((1.0 - adj_home_win_prob) - (1.0 - market_home_prob)) * 100.0, 1)

        # 2) Point Spread (점수 핸디캡)
        # Convention: spread_home = -5.5 means Home must win by 6+ (Home + spread_home > 0)
        # Edge for Home cover = adj_margin + spread_home
        spread_pick_team: str | None = None
        spread_pick_line: float | None = None
        spread_edge: float | None = None
        spread_cover_prob: float | None = None
        spread_tier = "C"

        if spread_home is not None:
            home_cover_margin = adj_margin + float(spread_home)
            p_home_cover = float(norm.cdf(home_cover_margin / margin_sigma))
            if home_cover_margin >= 0:
                spread_pick_team = h
                spread_pick_line = round(float(spread_home), 1)
                spread_edge = round(home_cover_margin, 1)
                spread_cover_prob = round(p_home_cover, 4)
            else:
                spread_pick_team = a
                spread_pick_line = round(-float(spread_home), 1)
                spread_edge = round(-home_cover_margin, 1)
                spread_cover_prob = round(1.0 - p_home_cover, 4)
            spread_tier = _confidence_tier(spread_cover_prob, spread_edge)

        # 3) Over/Under (오버/언더)
        total_pick: str | None = None
        total_edge: float | None = None
        total_hit_prob: float | None = None
        total_tier = "C"

        if total_line is not None:
            diff_total = adj_total - float(total_line)
            p_over = float(norm.cdf(diff_total / total_sigma))
            if diff_total >= 0:
                total_pick = "OVER"
                total_edge = round(diff_total, 1)
                total_hit_prob = round(p_over, 4)
            else:
                total_pick = "UNDER"
                total_edge = round(-diff_total, 1)
                total_hit_prob = round(1.0 - p_over, 4)
            total_tier = _confidence_tier(total_hit_prob, total_edge)

        # Key contextual flags for user explanation
        notes: list[str] = []
        if feat_dict["h_is_b2b"] >= 1.0:
            notes.append(f"{team_ko(h)} 백투백(피로)")
        if feat_dict["a_is_b2b"] >= 1.0:
            notes.append(f"{team_ko(a)} 백투백(피로)")
        if h_pen >= 2.0:
            top_h = ", ".join(p["name"] for p in h_inj["players"][:2])
            notes.append(f"{team_ko(h)} 부상변수({top_h})")
        if a_pen >= 2.0:
            top_a = ", ".join(p["name"] for p in a_inj["players"][:2])
            notes.append(f"{team_ko(a)} 부상변수({top_a})")

        pred_item: dict[str, Any] = {
            "game_key": g["game_key"],
            "espn_id": g.get("espn_id", ""),
            "us_date": us_date,
            "tipoff_kst": g["tipoff_kst"],
            "tipoff_utc": g["tipoff_utc"],
            "home_team": h,
            "away_team": a,
            "home_ko": g["home_ko"],
            "away_ko": g["away_ko"],
            "home_record": g["home_record"],
            "away_record": g["away_record"],
            "elo_home": round(feat_dict["elo_home"], 1),
            "elo_away": round(feat_dict["elo_away"], 1),
            "pred_home_score": pred_home_score,
            "pred_away_score": pred_away_score,
            "pred_margin_home": round(adj_margin, 1),
            "pred_total": round(adj_total, 1),
            "moneyline": {
                "home_win_prob": round(adj_home_win_prob, 4),
                "away_win_prob": round(1.0 - adj_home_win_prob, 4),
                "pick_team": ml_pick_team,
                "pick_ko": team_ko(ml_pick_team),
                "pick_prob": round(ml_pick_prob, 4),
                "tier": _ml_value_tier(ml_pick_prob, home_ml_dec if ml_pick_side == "HOME" else away_ml_dec),
                "home_ml_decimal": home_ml_dec,
                "away_ml_decimal": away_ml_dec,
                "market_home_prob": market_home_prob,
                "edge_pct": ml_edge_pct,
            },
            "spread": {
                "market_home_spread": spread_home,
                "pred_home_margin": round(adj_margin, 1),
                "pick_team": spread_pick_team,
                "pick_ko": team_ko(spread_pick_team) if spread_pick_team else None,
                "pick_line": spread_pick_line,
                "edge_pts": spread_edge,
                "cover_prob": spread_cover_prob,
                "tier": spread_tier,
            },
            "total": {
                "market_total_line": total_line,
                "pred_total": round(adj_total, 1),
                "pick": total_pick,
                "edge_pts": total_edge,
                "hit_prob": total_hit_prob,
                "tier": total_tier,
            },
            "odds_source": odds_source or "No Line",
            "market_signals": market_signals_obj,
            "injuries": {
                "home_penalty_pts": h_pen,
                "away_penalty_pts": a_pen,
                "home_key_out": h_inj["players"][:5],
                "away_key_out": a_inj["players"][:5],
            },
            "context": {
                "home_rest_days": int(feat_dict["h_rest_days"]),
                "away_rest_days": int(feat_dict["a_rest_days"]),
                "home_b2b": bool(feat_dict["h_is_b2b"] >= 1.0),
                "away_b2b": bool(feat_dict["a_is_b2b"] >= 1.0),
                "home_netrtg_10": round(feat_dict["h_netrtg_10"], 1),
                "away_netrtg_10": round(feat_dict["a_netrtg_10"], 1),
                "exp_pace": round(feat_dict["exp_pace_ewm"], 1),
                "notes": notes,
            },
            "result": None,  # Populated automatically after game finishes
        }

        # Attach 1Q-4Q & 1H/2H quarter predictions (prefer dedicated 7,013-game Quarter ML models!)
        if q_bundle is not None and q_states is not None:
            pred_item["quarters"] = predict_quarters_ml(
                home_team=h,
                away_team=a,
                full_feat_dict=feat_dict,
                q_states=q_states,
                q_bundle=q_bundle,
                home_inj_pen=h_pen,
                away_inj_pen=a_pen,
                pred_home_score=pred_home_score,
                pred_away_score=pred_away_score,
            )
        else:
            pred_item["quarters"] = predict_game_quarters(
                home_team=h,
                away_team=a,
                pred_home_score=pred_home_score,
                pred_away_score=pred_away_score,
                home_b2b=bool(feat_dict["h_is_b2b"] >= 1.0),
                away_b2b=bool(feat_dict["a_is_b2b"] >= 1.0),
                q_profiles=quarter_profiles or {},
            )

        # Attach deep stats (Last 5 games, H2H, Four Factors, AI reasoning bullets)
        if games_df is not None and not games_df.empty:
            pred_item["deep_stats"] = build_deep_matchup_stats(
                games_df=games_df,
                home_team=h,
                away_team=a,
                feat_dict=feat_dict,
                pred=pred_item,
            )

        predictions.append(pred_item)

    return predictions
