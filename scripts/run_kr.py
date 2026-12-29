from __future__ import annotations

import json
import sys
from datetime import datetime, timedelta, timezone
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from config.settings import DOCS_DIR
from src.kr.basketball import run_kr_basketball_league
from src.kr.volleyball import run_kr_volleyball_league

KST = timezone(timedelta(hours=9))


def main() -> None:
    print("=== Running Korean 4-League AI Pipeline (Silent Mode — No Push Spam) ===")
    results = {}
    for lk in ("kbl", "wkbl"):
        try:
            results[lk] = run_kr_basketball_league(lk)
        except Exception as exc:
            print(f"[ERROR] {lk} failed: {exc}")

    for lk in ("kovo_m", "kovo_w"):
        try:
            results[lk] = run_kr_volleyball_league(lk)
        except Exception as exc:
            print(f"[ERROR] {lk} failed: {exc}")

    summary = {
        "updated_kst": datetime.now(KST).strftime("%Y-%m-%d %H:%M KST"),
        "leagues": {
            k: {
                "label": v["label"],
                "sport": v["sport"],
                "slate_date": v["slate_date"],
                "games_count": len(v.get("today_predictions", [])),
                "backtest_win_acc": v.get("backtest_metrics", {}).get("win_model", {}).get("accuracy"),
            }
            for k, v in results.items()
        },
    }
    (DOCS_DIR / "kr_summary.json").write_text(json.dumps(summary, indent=2, ensure_ascii=False), encoding="utf-8")
    print("\n[DONE] Updated all 4 Korean domestic leagues silently -> docs/kr_*.json")


if __name__ == "__main__":
    main()
