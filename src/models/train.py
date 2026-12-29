from __future__ import annotations

import inspect
import json
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

import joblib
import numpy as np
import pandas as pd
from sklearn.ensemble import HistGradientBoostingClassifier, HistGradientBoostingRegressor
from sklearn.impute import SimpleImputer
from sklearn.linear_model import LogisticRegression, Ridge
from sklearn.metrics import accuracy_score, brier_score_loss, log_loss, mean_absolute_error, roc_auc_score
from sklearn.pipeline import Pipeline
from sklearn.preprocessing import StandardScaler

from config.settings import MODELS_DIR, PROCESSED_DIR
from src.features.advanced import compute_league_odds_buckets, save_odds_buckets_entry


def _make_logistic(c_val: float = 0.02) -> LogisticRegression:
    sig = inspect.signature(LogisticRegression.__init__).parameters
    if "alpha" in sig:
        return LogisticRegression(alpha=1.0 / c_val, max_iter=1500)
    return LogisticRegression(C=c_val, max_iter=1500)


class BlendClassifier:
    """Weighted probability ensemble of regularized Logistic Regression + HistGradientBoosting."""

    def __init__(self, w_linear: float = 0.90, w_tree: float = 0.10):
        self.w_linear = w_linear
        self.w_tree = w_tree
        self.linear = Pipeline(
            [
                ("imputer", SimpleImputer(strategy="median")),
                ("scaler", StandardScaler()),
                ("clf", _make_logistic(0.02)),
            ]
        )
        self.tree = HistGradientBoostingClassifier(
            max_iter=150,
            learning_rate=0.025,
            max_depth=3,
            min_samples_leaf=60,
            l2_regularization=10.0,
            random_state=42,
        )

    def fit(self, X: pd.DataFrame, y: np.ndarray, sample_weight: np.ndarray | None = None) -> "BlendClassifier":
        if sample_weight is not None:
            self.linear.fit(X, y, clf__sample_weight=sample_weight)
            self.tree.fit(X, y, sample_weight=sample_weight)
        else:
            self.linear.fit(X, y)
            self.tree.fit(X, y)
        return self

    def predict_proba(self, X: pd.DataFrame) -> np.ndarray:
        p1 = self.linear.predict_proba(X)[:, 1]
        p2 = self.tree.predict_proba(X)[:, 1]
        p = np.clip(self.w_linear * p1 + self.w_tree * p2, 0.02, 0.98)
        return np.column_stack([1.0 - p, p])


class BlendRegressor:
    """Weighted ensemble of Ridge Regression + HistGradientBoostingRegressor."""

    def __init__(self, alpha: float = 600.0, w_linear: float = 0.90, w_tree: float = 0.10):
        self.w_linear = w_linear
        self.w_tree = w_tree
        self.linear = Pipeline(
            [
                ("imputer", SimpleImputer(strategy="median")),
                ("scaler", StandardScaler()),
                ("reg", Ridge(alpha=alpha)),
            ]
        )
        self.tree = HistGradientBoostingRegressor(
            max_iter=150,
            learning_rate=0.025,
            max_depth=3,
            min_samples_leaf=60,
            l2_regularization=10.0,
            random_state=42,
        )

    def fit(self, X: pd.DataFrame, y: np.ndarray, sample_weight: np.ndarray | None = None) -> "BlendRegressor":
        if sample_weight is not None:
            self.linear.fit(X, y, reg__sample_weight=sample_weight)
            self.tree.fit(X, y, sample_weight=sample_weight)
        else:
            self.linear.fit(X, y)
            self.tree.fit(X, y)
        return self

    def predict(self, X: pd.DataFrame) -> np.ndarray:
        y1 = self.linear.predict(X)
        y2 = self.tree.predict(X)
        return self.w_linear * y1 + self.w_tree * y2


def _recency_weights(dates: pd.Series, half_life_days: float = 540.0) -> np.ndarray:
    max_dt = dates.max()
    age_days = (max_dt - dates).dt.days.to_numpy(dtype=float)
    return np.exp(-np.log(2.0) * age_days / half_life_days)


def train_and_evaluate(feature_df: pd.DataFrame, feature_cols: list[str]) -> dict[str, Any]:
    """
    Time-ordered train/validation split (strictly no future leakage):
      - Warm-up drop: skip very first 120 games of oldest season so rolling windows stabilize
      - Validation set: latest 20% of games chronologically (out-of-time backtest)
      - Final production models: retrained on 100% of data with recency weighting
    """
    df = feature_df.sort_values(["GAME_DATE", "GAME_ID"]).reset_index(drop=True)
    if len(df) > 400:
        df = df.iloc[120:].reset_index(drop=True)

    X_all = df[feature_cols].astype(float)
    y_win = df["HOME_WIN"].to_numpy(dtype=int)
    y_margin = df["POINT_MARGIN"].to_numpy(dtype=float)
    y_total = df["TOTAL_POINTS"].to_numpy(dtype=float)

    split_idx = int(len(df) * 0.80)
    X_tr, X_val = X_all.iloc[:split_idx], X_all.iloc[split_idx:]
    y_win_tr, y_win_val = y_win[:split_idx], y_win[split_idx:]
    y_margin_tr, y_margin_val = y_margin[:split_idx], y_margin[split_idx:]
    y_total_tr, y_total_val = y_total[:split_idx], y_total[split_idx:]
    w_tr = _recency_weights(df["GAME_DATE"].iloc[:split_idx])

    # 1) Backtest Win Model
    win_bt = BlendClassifier().fit(X_tr, y_win_tr, sample_weight=w_tr)
    p_val = win_bt.predict_proba(X_val)[:, 1]
    win_preds_val = (p_val >= 0.5).astype(int)

    # 2) Backtest Spread (Point Margin) Model
    margin_bt = BlendRegressor(alpha=600.0).fit(X_tr, y_margin_tr, sample_weight=w_tr)
    margin_pred_val = margin_bt.predict(X_val)
    margin_resid = y_margin_val - margin_pred_val
    margin_sigma = float(np.std(margin_resid))

    # 3) Backtest Over/Under (Total Points) Model
    total_bt = BlendRegressor(alpha=3000.0).fit(X_tr, y_total_tr, sample_weight=w_tr)
    total_pred_val = total_bt.predict(X_val)
    total_resid = y_total_val - total_pred_val
    total_sigma = float(np.std(total_resid))

    # High-confidence accuracy slice (prob >= 62% or <= 38%)
    hc_mask = np.abs(p_val - 0.5) >= 0.12
    hc_acc = float(accuracy_score(y_win_val[hc_mask], win_preds_val[hc_mask])) if hc_mask.sum() > 0 else 0.0

    # Elo-only baseline for comparison
    elo_acc = float(accuracy_score(y_win_val, (X_val["elo_win_prob"].to_numpy() >= 0.5).astype(int)))

    metrics: dict[str, Any] = {
        "trained_at_utc": datetime.now(timezone.utc).isoformat(),
        "total_games": int(len(df)),
        "train_games": int(len(X_tr)),
        "val_games": int(len(X_val)),
        "val_period": {
            "start": str(df["GAME_DATE"].iloc[split_idx].date()),
            "end": str(df["GAME_DATE"].iloc[-1].date()),
        },
        "win_model": {
            "accuracy": round(float(accuracy_score(y_win_val, win_preds_val)), 4),
            "elo_baseline_accuracy": round(elo_acc, 4),
            "high_conf_accuracy": round(hc_acc, 4),
            "high_conf_coverage": round(float(hc_mask.mean()), 4),
            "roc_auc": round(float(roc_auc_score(y_win_val, p_val)), 4),
            "log_loss": round(float(log_loss(y_win_val, p_val)), 4),
            "brier_score": round(float(brier_score_loss(y_win_val, p_val)), 4),
        },
        "spread_model": {
            "mae": round(float(mean_absolute_error(y_margin_val, margin_pred_val)), 2),
            "rmse": round(float(np.sqrt(np.mean(margin_resid ** 2))), 2),
            "residual_sigma": round(margin_sigma, 2),
            "direction_accuracy": round(float(np.mean((margin_pred_val > 0) == (y_margin_val > 0))), 4),
        },
        "total_model": {
            "mae": round(float(mean_absolute_error(y_total_val, total_pred_val)), 2),
            "rmse": round(float(np.sqrt(np.mean(total_resid ** 2))), 2),
            "residual_sigma": round(total_sigma, 2),
        },
    }

    # Fit final production models on 100% of historical games
    w_all = _recency_weights(df["GAME_DATE"])
    win_prod = BlendClassifier().fit(X_all, y_win, sample_weight=w_all)
    margin_prod = BlendRegressor(alpha=600.0).fit(X_all, y_margin, sample_weight=w_all)
    total_prod = BlendRegressor(alpha=3000.0).fit(X_all, y_total, sample_weight=w_all)

    bundle = {
        "feature_cols": feature_cols,
        "win_model": win_prod,
        "margin_model": margin_prod,
        "total_model": total_prod,
        "margin_sigma": margin_sigma,
        "total_sigma": total_sigma,
        "metrics": metrics,
    }

    model_path = MODELS_DIR / "nba_models.joblib"
    joblib.dump(bundle, model_path)

    metrics_path = MODELS_DIR / "metrics.json"
    metrics_path.write_text(json.dumps(metrics, indent=2, ensure_ascii=False), encoding="utf-8")

    # Build & save strictly out-of-sample NBA empirical odds-bucket calibration (6,900+ games)
    try:
        nba_buckets = compute_league_odds_buckets(
            probs_home=df["elo_win_prob"].to_numpy(dtype=float),
            home_wins=y_win,
            margins_home=y_margin,
            totals=y_total,
            league_label="NBA 미국프로농구",
        )
        save_odds_buckets_entry("nba", nba_buckets)
    except Exception as exc:
        print(f"[WARN] Could not save NBA odds buckets: {exc}")

    # Save processed feature table summary
    df.tail(500).to_csv(PROCESSED_DIR / "recent_features.csv", index=False)

    print("\n=== NBA Model Backtest Summary (Out-of-Time Validation) ===")
    print(f"Period       : {metrics['val_period']['start']} ~ {metrics['val_period']['end']} ({metrics['val_games']} games)")
    print(f"Win Accuracy : {metrics['win_model']['accuracy']*100:.2f}% (Elo baseline: {metrics['win_model']['elo_baseline_accuracy']*100:.2f}%)")
    print(f"High-Conf Win: {metrics['win_model']['high_conf_accuracy']*100:.2f}% (coverage {metrics['win_model']['high_conf_coverage']*100:.1f}%)")
    print(f"Spread MAE   : {metrics['spread_model']['mae']:.2f} pts (sigma {metrics['spread_model']['residual_sigma']:.2f})")
    print(f"Total MAE    : {metrics['total_model']['mae']:.2f} pts (sigma {metrics['total_model']['residual_sigma']:.2f})")
    return metrics


def load_model_bundle(path: Path | None = None) -> dict[str, Any]:
    target = path or (MODELS_DIR / "nba_models.joblib")
    if not target.exists():
        raise FileNotFoundError(f"Model bundle not found at {target}. Run scripts/run_train.py first.")
    return joblib.load(target)
