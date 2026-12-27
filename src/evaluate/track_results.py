from __future__ import annotations

import json
from datetime import datetime, timedelta, timezone
from typing import Any

import requests

from config.settings import PREDICTIONS_DIR, normalize_team

HISTORY_PATH = PREDICTIONS_DIR / "history.json"
ESPN_SCOREBOARD_URL = "https://site.api.espn.com/apis/site/v2/sports/basketball/nba/scoreboard"
QUARTER_KEYS = ("q1", "q2", "first_half", "q3", "q4", "second_half")


def load_history() -> list[dict[str, Any]]:
    if not HISTORY_PATH.exists():
        return []
    try:
        data = json.loads(HISTORY_PATH.read_text(encoding="utf-8"))
        return data if isinstance(data, list) else []
    except Exception:
        return []


def save_history(records: list[dict[str, Any]]) -> None:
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
            continue
        by_key[key] = p

    updated = list(by_key.values())
    save_history(updated)
    return updated


def _fetch_completed_with_quarters(us_date: str) -> dict[tuple[str, str, str], dict[str, Any]]:
    out: dict[tuple[str, str, str], dict[str, Any]] = {}
    try:
        resp = requests.get(ESPN_SCOREBOARD_URL, params={"dates": us_date.replace("-", "")}, timeout=15)
        resp.raise_for_status()
        data = resp.json()
    except Exception as exc:
        print(f"[WARN] Could not fetch completed scores for {us_date}: {exc}")
        return out

    for ev in data.get("events", []):
        comp = (ev.get("competitions") or [{}])[0]
        if not comp.get("status", {}).get("type", {}).get("completed"):
            continue
        comps = comp.get("competitors") or []
        hm = next((c for c in comps if c.get("homeAway") == "home"), None)
        aw = next((c for c in comps if c.get("homeAway") == "away"), None)
        if not hm or not aw:
            continue
        h_abbr = normalize_team(hm["team"].get("abbreviation", ""))
        a_abbr = normalize_team(aw["team"].get("abbreviation", ""))
        hq = [int(float(x.get("value", 0))) for x in (hm.get("linescores") or [])[:4]]
        aq = [int(float(x.get("value", 0))) for x in (aw.get("linescores") or [])[:4]]
        out[(us_date, a_abbr, h_abbr)] = {
            "home_score": int(hm.get("score", 0)),
            "away_score": int(aw.get("score", 0)),
            "home_q": hq if len(hq) == 4 else None,
            "away_q": aq if len(aq) == 4 else None,
        }
    return out


def _grade_quarters_for_item(item: dict[str, Any], hq: list[int] | None, aq: list[int] | None) -> dict[str, Any] | None:
    if not hq or not aq or not item.get("quarters"):
        return None
    act = {
        "q1": (hq[0], aq[0]),
        "q2": (hq[1], aq[1]),
        "first_half": (hq[0] + hq[1], aq[0] + aq[1]),
        "q3": (hq[2], aq[2]),
        "q4": (hq[3], aq[3]),
        "second_half": (hq[2] + hq[3], aq[2] + aq[3]),
    }
    q_grades: dict[str, Any] = {}
    for k in QUARTER_KEYS:
        pq = item["quarters"].get(k)
        if not pq:
            continue
        ah, aa = act[k]
        amgn = ah - aa
        if amgn == 0:
            grade = "PUSH"
        else:
            winner = item["home_team"] if amgn > 0 else item["away_team"]
            grade = "WIN" if pq.get("pick_team") == winner else "LOSS"
        q_grades[k] = {
            "actual_home": ah,
            "actual_away": aa,
            "actual_total": ah + aa,
            "grade": grade,
        }
    return q_grades


def grade_pending_predictions(lookback_days: int = 10) -> dict[str, Any]:
    """
    Fetch completed NBA final & 1Q-4Q scores from ESPN for ungraded predictions (or games missing quarter grades),
    grade Moneyline / Spread / Over-Under / 1Q-4Q / 1H / 2H, and return summary.
    """
    history = load_history()
    if not history:
        return {"newly_graded": [], "summary": compute_accuracy_summary([])}

    cutoff = (datetime.now(timezone.utc) - timedelta(days=lookback_days)).strftime("%Y-%m-%d")
    dates_to_check = sorted(
        {
            item["us_date"]
            for item in history
            if item.get("us_date")
            and item["us_date"] >= cutoff
            and (
                item.get("result") is None
                or (item.get("quarters") and not item["result"].get("quarter_grades"))
            )
        }
    )

    score_lookup: dict[tuple[str, str, str], dict[str, Any]] = {}
    for d in dates_to_check:
        score_lookup.update(_fetch_completed_with_quarters(d))

    newly_graded: list[dict[str, Any]] = []
    modified = False

    for item in history:
        key = (item.get("us_date", ""), item.get("away_team", ""), item.get("home_team", ""))
        if key not in score_lookup:
            continue
        sc = score_lookup[key]

        # Backfill quarter grades if full-game result already existed
        if item.get("result") is not None:
            if item.get("quarters") and not item["result"].get("quarter_grades"):
                qg = _grade_quarters_for_item(item, sc["home_q"], sc["away_q"])
                if qg:
                    item["result"]["quarter_grades"] = qg
                    modified = True
            continue

        h_score, a_score = sc["home_score"], sc["away_score"]
        actual_margin = h_score - a_score
        actual_total = h_score + a_score
        actual_winner = item["home_team"] if actual_margin > 0 else item["away_team"]

        ml_hit = "WIN" if item["moneyline"]["pick_team"] == actual_winner else "LOSS"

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
            "quarter_grades": _grade_quarters_for_item(item, sc["home_q"], sc["away_q"]),
            "graded_at_utc": datetime.now(timezone.utc).isoformat(),
        }
        newly_graded.append(item)
        modified = True

    if modified:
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

    q_summary: dict[str, Any] = {}
    for k in QUARTER_KEYS:
        q_grades = [
            h["result"]["quarter_grades"][k]["grade"]
            for h in graded
            if h["result"].get("quarter_grades") and k in h["result"]["quarter_grades"]
        ]
        q_summary[k] = _tally(q_grades)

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
        "quarters": q_summary,
    }
