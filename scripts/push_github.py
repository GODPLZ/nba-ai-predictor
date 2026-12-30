from __future__ import annotations

import base64
import os
import sys
from pathlib import Path

import requests
from dotenv import load_dotenv

ROOT = Path(__file__).resolve().parent.parent
load_dotenv(ROOT / ".env")

REPO_OWNER = os.getenv("GITHUB_OWNER", "GODPLZ").strip()
REPO_NAME = os.getenv("GITHUB_REPO", "nba-ai-predictor").strip()
BRANCH = os.getenv("GITHUB_BRANCH", "main").strip()
TOKEN = os.getenv("GITHUB_TOKEN", "").strip()

DEPLOY_FILES = [
    ".github/workflows/daily_predict.yml",
    ".github/workflows/daily_kr.yml",
    ".gitignore",
    ".env.example",
    "README.md",
    "requirements.txt",
    "vercel.json",
    ".vercelignore",
    "package.json",
    "api/telegram.js",
    "api/kr_handler.js",
    "api/ledger.js",
    "api/props_handler.js",
    "config/__init__.py",
    "config/settings.py",
    "src/__init__.py",
    "src/data/__init__.py",
    "src/data/fetch_nba.py",
    "src/data/fetch_schedule.py",
    "src/data/fetch_injuries.py",
    "src/data/fetch_odds.py",
    "src/data/fetch_quarters.py",
    "src/features/__init__.py",
    "src/features/advanced.py",
    "src/features/elo.py",
    "src/features/engineer.py",
    "src/models/__init__.py",
    "src/models/train.py",
    "src/models/predict.py",
    "src/models/player_props.py",
    "src/models/quarters.py",
    "src/models/quarter_ml.py",
    "src/models/quarter_patterns.py",
    "src/kr/__init__.py",
    "src/kr/teams.py",
    "src/kr/basketball.py",
    "src/kr/volleyball.py",
    "src/evaluate/__init__.py",
    "src/evaluate/track_results.py",
    "src/notify/__init__.py",
    "src/notify/telegram_bot.py",
    "src/dashboard/__init__.py",
    "src/dashboard/build_site.py",
    "scripts/run_train.py",
    "scripts/run_daily.py",
    "scripts/run_kr.py",
    "docs/index.html",
    "docs/data.json",
    "docs/props.json",
    "docs/odds_buckets.json",
    "docs/quarter_patterns.json",
    "docs/kr_summary.json",
    "docs/kr_kbl.json",
    "docs/kr_wkbl.json",
    "docs/kr_kovo_m.json",
    "docs/kr_kovo_w.json",
    "docs/kr_kbl_patterns.json",
    "docs/kr_wkbl_patterns.json",
    "models/metrics.json",
    "models/quarter_metrics.json",
    "models/kr_kbl_metrics.json",
    "models/kr_wkbl_metrics.json",
    "models/kr_kovo_m_metrics.json",
    "models/kr_kovo_w_metrics.json",
    "data/raw/kr_kbl_gamelogs.csv",
    "data/raw/kr_wkbl_gamelogs.csv",
    "data/raw/kr_kovo_m_gamelogs.csv",
    "data/raw/kr_kovo_w_gamelogs.csv",
    "data/raw/kr_season_schedule.json",
    "data/predictions/history.json",
    "data/predictions/kr_kbl_history.json",
    "data/predictions/kr_wkbl_history.json",
    "data/predictions/kr_kovo_m_history.json",
    "data/predictions/kr_kovo_w_history.json",
]


def push_all(commit_message: str = "feat: update NBA AI predictor") -> None:
    if not TOKEN:
        raise RuntimeError("GITHUB_TOKEN is not set in .env")

    api = f"https://api.github.com/repos/{REPO_OWNER}/{REPO_NAME}"
    headers = {
        "Authorization": f"Bearer {TOKEN}",
        "Accept": "application/vnd.github+json",
        "X-GitHub-Api-Version": "2022-11-28",
    }

    # 1) Get latest commit SHA & base tree SHA on branch
    ref_resp = requests.get(f"{api}/git/ref/heads/{BRANCH}", headers=headers, timeout=20)
    ref_resp.raise_for_status()
    parent_commit_sha = ref_resp.json()["object"]["sha"]

    commit_resp = requests.get(f"{api}/git/commits/{parent_commit_sha}", headers=headers, timeout=20)
    commit_resp.raise_for_status()
    base_tree_sha = commit_resp.json()["tree"]["sha"]

    # 2) Create blobs for all deploy files
    tree_items = []
    for rel in DEPLOY_FILES:
        file_path = ROOT / rel
        if not file_path.exists():
            print(f"[SKIP] Missing {rel}")
            continue
        raw_bytes = file_path.read_bytes()
        b64 = base64.b64encode(raw_bytes).decode("ascii")
        blob_resp = requests.post(
            f"{api}/git/blobs",
            headers=headers,
            json={"content": b64, "encoding": "base64"},
            timeout=20,
        )
        blob_resp.raise_for_status()
        blob_sha = blob_resp.json()["sha"]
        tree_items.append(
            {
                "path": rel,
                "mode": "100644",
                "type": "blob",
                "sha": blob_sha,
            }
        )

    # 3) Create new tree (overlaying on base_tree so any other files like daily_predict snapshots stay intact)
    tree_resp = requests.post(
        f"{api}/git/trees",
        headers=headers,
        json={"base_tree": base_tree_sha, "tree": tree_items},
        timeout=20,
    )
    tree_resp.raise_for_status()
    new_tree_sha = tree_resp.json()["sha"]

    # 4) Create single atomic commit
    new_commit_resp = requests.post(
        f"{api}/git/commits",
        headers=headers,
        json={
            "message": commit_message,
            "tree": new_tree_sha,
            "parents": [parent_commit_sha],
        },
        timeout=20,
    )
    new_commit_resp.raise_for_status()
    new_commit_sha = new_commit_resp.json()["sha"]

    # 5) Fast-forward branch ref
    patch_resp = requests.patch(
        f"{api}/git/refs/heads/{BRANCH}",
        headers=headers,
        json={"sha": new_commit_sha},
        timeout=20,
    )
    patch_resp.raise_for_status()
    print(f"[GITHUB] Pushed {len(tree_items)} files in 1 commit: {new_commit_sha[:8]} -> {REPO_OWNER}/{REPO_NAME}:{BRANCH}")


if __name__ == "__main__":
    msg = " ".join(sys.argv[1:]) if len(sys.argv) > 1 else "feat: add quarter predictions, deep stats & two-way AI Telegram bot"
    push_all(msg)
