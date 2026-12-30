from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from config.settings import MODELS_DIR, PREDICTIONS_DIR
from src.dashboard.build_site import build_dashboard
from src.data.fetch_injuries import fetch_injury_report
from src.data.fetch_nba import fetch_all_seasons, fetch_player_impact_table
from src.data.fetch_odds import fetch_nba_odds
from src.data.fetch_quarters import fetch_quarter_linescores
from src.data.fetch_schedule import fetch_upcoming_games
from src.evaluate.track_results import grade_pending_predictions, upsert_predictions
from src.features.advanced import fetch_espn_slate_signals
from src.features.engineer import build_feature_dataset
from src.models.player_props import build_nba_player_props
from src.models.predict import predict_slate
from src.models.quarter_ml import (
    build_quarter_feature_dataset,
    load_quarter_model_bundle,
    train_and_evaluate_quarter_models,
)
from src.models.quarter_patterns import build_conditional_quarter_patterns, fetch_multiseason_quarters
from src.models.quarters import build_team_quarter_profiles
from src.models.train import load_model_bundle, train_and_evaluate
from src.notify.telegram_bot import send_telegram_report


def main() -> None:
    parser = argparse.ArgumentParser(description="Daily NBA Win / Spread / Over-Under Predictor")
    parser.add_argument("--date", type=str, default=None, help="Target US date YYYY-MM-DD (optional)")
    parser.add_argument("--retrain", action="store_true", help="Retrain models on latest season data")
    parser.add_argument("--no-telegram", action="store_true", help="Skip sending Telegram message")
    args = parser.parse_args()

    print("=== [1/6] Grading Previous Predictions ===")
    grading_info = grade_pending_predictions()
    print(
        f"[GRADE] Newly graded: {len(grading_info['newly_graded'])} | "
        f"Total graded: {grading_info['summary']['total_graded_games']}"
    )

    print("\n=== [2/6] Updating Latest NBA Team Game Logs & Team States ===")
    games_df = fetch_all_seasons(refresh_current=True)
    feature_df, feature_cols, team_states, elo_ratings = build_feature_dataset(games_df)

    model_path = MODELS_DIR / "nba_models.joblib"
    if args.retrain or not model_path.exists():
        print("\n=== [2.5/6] Training / Refreshing Full-Game Models ===")
        train_and_evaluate(feature_df, feature_cols)
    bundle = load_model_bundle(model_path)

    # Multi-season quarter linescores -> Dedicated 6-period Quarter ML models + Conditional Patterns
    ms_q = fetch_multiseason_quarters(refresh_current=True)
    q_feat_df, q_cols, q_states = build_quarter_feature_dataset(feature_df, ms_q)
    q_model_path = MODELS_DIR / "nba_quarter_models.joblib"
    if args.retrain or not q_model_path.exists():
        print("\n=== [2.6/6] Training / Refreshing Dedicated Quarter ML Models ===")
        q_bundle, _ = train_and_evaluate_quarter_models(q_feat_df, q_cols)
    else:
        q_bundle = load_quarter_model_bundle(q_model_path)

    print("\n=== [3/6] Fetching Today's NBA Slate, Injuries & Odds ===")
    slate_date, upcoming_games = fetch_upcoming_games(target_us_date=args.date)
    print(f"[SLATE] US Date {slate_date}: {len(upcoming_games)} game(s)")

    player_impacts = fetch_player_impact_table()
    injuries = fetch_injury_report(player_impacts)
    odds_map = fetch_nba_odds()
    espn_signals = fetch_espn_slate_signals(upcoming_games)
    print(f"[SIGNALS] ESPN open/close movement, ATS & referees fetched for {len(espn_signals)} game(s)")

    print("\n=== [4/6] Predicting Win / Spread / Over-Under / Dedicated ML Quarters ===")
    predictions = predict_slate(
        games=upcoming_games,
        bundle=bundle,
        team_states=team_states,
        elo_ratings=elo_ratings,
        injuries=injuries,
        odds_map=odds_map,
        games_df=games_df,
        q_bundle=q_bundle,
        q_states=q_states,
        espn_signals=espn_signals,
    )

    # Save daily JSON snapshot & merge into history.json
    daily_file = PREDICTIONS_DIR / f"predictions_{slate_date}.json"
    daily_file.write_text(json.dumps(predictions, indent=2, ensure_ascii=False), encoding="utf-8")
    history = upsert_predictions(predictions)

    print("\n=== [5/6] Building Mobile Web Dashboard & Conditional Quarter Patterns (docs/) ===")
    build_dashboard(
        slate_date=slate_date,
        today_predictions=predictions,
        history=history,
        accuracy_summary=grading_info["summary"],
    )
    try:
        build_conditional_quarter_patterns(ms_q)
    except Exception as exc:
        print(f"[WARN] Could not refresh conditional quarter patterns: {exc}")
    try:
        build_nba_player_props(slate_date=slate_date, predictions=predictions, injuries=injuries, force_refresh=True)
    except Exception as exc:
        print(f"[WARN] Could not build NBA player props: {exc}")

    print("\n=== [6/6] Sending Telegram Notification ===")
    if not args.no_telegram:
        send_telegram_report(slate_date, predictions, grading_info)
    else:
        print("[INFO] --no-telegram flag set; skipping Telegram push.")

    print(f"\n[DONE] Daily pipeline completed for {slate_date} ({len(predictions)} games).")


if __name__ == "__main__":
    main()
