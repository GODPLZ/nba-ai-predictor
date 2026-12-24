from __future__ import annotations

import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from src.data.fetch_nba import fetch_all_seasons
from src.features.engineer import build_feature_dataset
from src.models.train import train_and_evaluate


def main() -> None:
    print("=== [1/3] Collecting NBA Historical Game Logs ===")
    games_df = fetch_all_seasons(refresh_current=True)
    print(f"[INFO] Total paired historical games: {len(games_df)}")

    print("\n=== [2/3] Engineering Leakage-Free NBA Features & Elo ===")
    feature_df, feature_cols, _, _ = build_feature_dataset(games_df)
    print(f"[INFO] Engineered {len(feature_cols)} features across {len(feature_df)} games")

    print("\n=== [3/3] Training & Backtesting Win / Spread / Total Models ===")
    train_and_evaluate(feature_df, feature_cols)
    print("\n[DONE] Models saved to models/nba_models.joblib")


if __name__ == "__main__":
    main()
