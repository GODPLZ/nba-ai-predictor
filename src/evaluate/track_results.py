from __future__ import annotations

import json
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any

from config.settings import PREDICTIONS_DIR
from src.data.fetch_schedule import fetch_scoreboard_by_date

HISTORY_PATH = PREDICTIONS_DIR / "history.json"


def load_history() -> list[dict[str, Any]]:
    if not HISTORY_PATH.exists():
        return []
    try:
        data = json.loads(HISTORY_PATH.read_text(encoding="utf-8"))
        return data if isinstance(data, list) else []
    except Exception:
        return []


def save_history(records: list[dict[str, Any]]) -> None:
    # Keep sorted newest-first by us_date then tipoff_utc
    records.sort(key=lambda r: (r.get("us_date", ""), r.get("tipoff_utc", "")), reverse=True)
    HISTORY_PATH.write_text(json.dumps(records, indent=2, ensure_ascii=False), encoding="utf-8")


def upsert_predictions(new_preds: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """Insert or update today's predictions in history.json (preserving any already-graded games)."""
    history = load_history()
    by_key = {item["game_key"]: item for item in history}
    for p in new_preds:
        key = p["game_key"]
        existing = by_key.get(key)
        if existing and existing.get("result") is not None:
            continue  # Never overwrite already-completed & graded games
        by_key[key] = p

    updated = list(by_key.values())
    save_history(updated)
    return updated


def grade_pending_predictions(lookback_days: int = 5) -> dict[str, Any]:
    """
    Fetch completed NBA final scores from ESPN for ungraded predictions in history.json,
    grade Moneyline / Spread / Over-Under, and return grading summary + cumulative stats.
    """
    history = load_history()
    if not history:
        return {"newly_graded": [], "summary": compute_accuracy_summary([])}

    pending_dates = sorted(
        {
            item["us_date"]
            for item in history
            if item.get("result") is None and item.get("us_date")
        }
    )

    # Also limit to recent dates to avoid excessive API calls
    cutoff = (datetime.now(timezone.utc) - timedelta(days=lookback_days)).strftime("%Y-%m-%d")
    dates_to_check = [d for d in pending_dates if d >= cutoff]

    score_lookup: dict[tuple[str, str, str], tuple[int, int]] = {}
    for d in dates_to_check:
        try:
            games = fetch_scoreboard_by_date(d.replace("-", ""))
            for g in games:
                if g["completed"] and g["home_score"] is not None and g["away_score"] is not None:
                    score_lookup[(d, g["away_team"], g["home_team"])] = (
                        int(g["home_score"]),
                        int(g["away_score"]),
                    )
        except Exception as exc:
            print(f"[WARN] Could not fetch completed scores for {d}: {exc}")

    newly_graded: list[dict[str, Any]] = []
    for item in history:
        if item.get("result") is not None:
            continue
        key = (item["us_date"], item["away_team"], item["home_team"])
        if key not in score_lookup:
            continue

        h_score, a_score = score_lookup[key]
        actual_margin = h_score - a_score
        actual_total = h_score + a_score
        actual_winner = item["home_team"] if actual_margin > 0 else item["away_team"]

        # Grade Moneyline
        ml_hit = "WIN" if item["moneyline"]["pick_team"] == actual_winner else "LOSS"

        # Grade Spread
        sp = item["spread"]
        sp_hit: str | None = None
        if sp.get("pick_team") and sp.get("market_home_spread") is not None:
            home_adj = actual_margin + float(sp["market_home_spread"])
            if abs(home_adj) < 1e-6:
                sp_hit = "PUSH"
            else:
                home_covered = home_adj > 0
                picked_home = sp["pick_team"] == item["home_team"]
                sp_hit = "WIN" if (home_covered == picked_home) else "LOSS"

        # Grade Total
        tot = item["total"]
        tot_hit: str | None = None
        if tot.get("pick") and tot.get("market_total_line") is not None:
            diff = actual_total - float(tot["market_total_line"])
            if abs(diff) < 1e-6:
                tot_hit = "PUSH"
            else:
                went_over = diff > 0
                picked_over = tot["pick"] == "OVER"
                tot_hit = "WIN" if (went_over == picked_over) else "LOSS"

        item["result"] = {
            "home_score": h_score,
            "away_score": a_score,
            "actual_margin": actual_margin,
            "actual_total": actual_total,
            "actual_winner": actual_winner,
            "ml_grade": ml_hit,
            "spread_grade": sp_hit,
            "total_grade": tot_hit,
            "graded_at_utc": datetime.now(timezone.utc).isoformat(),
        }
        newly_graded.append(item)

    if newly_graded:
        save_history(history)

    return {
        "newly_graded": newly_graded,
        "summary": compute_accuracy_summary(history),
    }


def _tally(grades: list[str | None]) -> dict[str, Any]:
    wins = sum(1 for g in grades if g == "WIN")
    losses = sum(1 for g in grades if g == "LOSS")
    pushes = sum(1 for g in grades if g == "PUSH")
    decided = wins + losses
    pct = round(100.0 * wins / decided, 1) if decided > 0 else None
    return {"wins": wins, "losses": losses, "pushes": pushes, "decided": decided, "win_rate": pct}


def compute_accuracy_summary(history: list[dict[str, Any]]) -> dict[str, Any]:
    graded = [h for h in history if h.get("result") is not None]
    ml_all = _tally([h["result"]["ml_grade"] for h in graded])
    sp_all = _tally([h["result"]["spread_grade"] for h in graded])
    tot_all = _tally([h["result"]["total_grade"] for h in graded])

    ml_a = _tally([h["result"]["ml_grade"] for h in graded if h["moneyline"].get("tier") == "A"])
    sp_a = _tally([h["result"]["spread_grade"] for h in graded if h["spread"].get("tier") == "A"])
    tot_a = _tally([h["result"]["total_grade"] for h in graded if h["total"].get("tier") == "A"])

    return {
        "total_graded_games": len(graded),
        "moneyline": ml_all,
        "spread": sp_all,
        "total": tot_all,
        "tier_a": {
            "moneyline": ml_a,
            "spread": sp_a,
            "total": tot_a,
        },
    }
