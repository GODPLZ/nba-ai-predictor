from __future__ import annotations

import os
from pathlib import Path
from dotenv import load_dotenv

BASE_DIR = Path(__file__).resolve().parent.parent
load_dotenv(BASE_DIR / ".env")

DATA_DIR = BASE_DIR / "data"
RAW_DIR = DATA_DIR / "raw"
PROCESSED_DIR = DATA_DIR / "processed"
PREDICTIONS_DIR = DATA_DIR / "predictions"
MODELS_DIR = BASE_DIR / "models"
DOCS_DIR = BASE_DIR / "docs"

for _d in (RAW_DIR, PROCESSED_DIR, PREDICTIONS_DIR, MODELS_DIR, DOCS_DIR):
    _d.mkdir(parents=True, exist_ok=True)

# Environment variables
ODDS_API_KEY = os.getenv("ODDS_API_KEY", "").strip()
TELEGRAM_BOT_TOKEN = os.getenv("TELEGRAM_BOT_TOKEN", "").strip()
TELEGRAM_CHAT_ID = os.getenv("TELEGRAM_CHAT_ID", "").strip()
DASHBOARD_URL = os.getenv("DASHBOARD_URL", "").strip()

# Training seasons (NBA season format: "2021-22", etc.)
# Dynamic current season calculation based on calendar year/month
TRAINING_SEASONS = [
    "2021-22",
    "2022-23",
    "2023-24",
    "2024-25",
    "2025-26",
    "2026-27",
]

# Elo rating hyperparameters
ELO_INITIAL = 1500.0
ELO_K = 20.0
ELO_HOME_ADVANTAGE = 70.0
ELO_SEASON_REGRESSION = 0.25  # Regress 25% toward 1500 between seasons

# Rolling windows for feature engineering
ROLLING_WINDOWS = (5, 10, 20)

# Standard 30 NBA teams: NBA Tricode -> (Full Name, Korean Short Name)
NBA_TEAMS: dict[str, tuple[str, str]] = {
    "ATL": ("Atlanta Hawks", "애틀랜타"),
    "BOS": ("Boston Celtics", "보스턴"),
    "BKN": ("Brooklyn Nets", "브루클린"),
    "CHA": ("Charlotte Hornets", "샬럿"),
    "CHI": ("Chicago Bulls", "시카고"),
    "CLE": ("Cleveland Cavaliers", "클리블랜드"),
    "DAL": ("Dallas Mavericks", "댈러스"),
    "DEN": ("Denver Nuggets", "덴버"),
    "DET": ("Detroit Pistons", "디트로이트"),
    "GSW": ("Golden State Warriors", "골든스테이트"),
    "HOU": ("Houston Rockets", "휴스턴"),
    "IND": ("Indiana Pacers", "인디애나"),
    "LAC": ("Los Angeles Clippers", "LA 클리퍼스"),
    "LAL": ("Los Angeles Lakers", "LA 레이커스"),
    "MEM": ("Memphis Grizzlies", "멤피스"),
    "MIA": ("Miami Heat", "마이애미"),
    "MIL": ("Milwaukee Bucks", "밀워키"),
    "MIN": ("Minnesota Timberwolves", "미네소타"),
    "NOP": ("New Orleans Pelicans", "뉴올리언스"),
    "NYK": ("New York Knicks", "뉴욕"),
    "OKC": ("Oklahoma City Thunder", "오클라호마시티"),
    "ORL": ("Orlando Magic", "올랜도"),
    "PHI": ("Philadelphia 76ers", "필라델피아"),
    "PHX": ("Phoenix Suns", "피닉스"),
    "POR": ("Portland Trail Blazers", "포틀랜드"),
    "SAC": ("Sacramento Kings", "새크라멘토"),
    "SAS": ("San Antonio Spurs", "샌안토니오"),
    "TOR": ("Toronto Raptors", "토론토"),
    "UTA": ("Utah Jazz", "유타"),
    "WAS": ("Washington Wizards", "워싱턴"),
}

# Normalize alternate abbreviations (ESPN / Odds API / legacy) -> NBA Tricode
TEAM_ALIAS_MAP: dict[str, str] = {
    "GS": "GSW",
    "NO": "NOP",
    "NY": "NYK",
    "SA": "SAS",
    "UTAH": "UTA",
    "WSH": "WAS",
    "PHO": "PHX",
    "BRK": "BKN",
    "CHO": "CHA",
    "LA CLIPPERS": "LAC",
    "LOS ANGELES CLIPPERS": "LAC",
    "LA LAKERS": "LAL",
    "LOS ANGELES LAKERS": "LAL",
}

for _abbr, (_full, _ko) in NBA_TEAMS.items():
    TEAM_ALIAS_MAP[_abbr] = _abbr
    TEAM_ALIAS_MAP[_full.upper()] = _abbr
    # Last word (nickname) e.g. "CELTICS", "LAKERS"
    TEAM_ALIAS_MAP[_full.split()[-1].upper()] = _abbr


def normalize_team(name_or_abbr: str) -> str:
    """Convert full team name or ESPN/Odds abbreviation to standard 3-letter NBA tricode."""
    if not name_or_abbr:
        return ""
    key = name_or_abbr.strip().upper()
    if key in TEAM_ALIAS_MAP:
        return TEAM_ALIAS_MAP[key]
    for full_key, abbr in TEAM_ALIAS_MAP.items():
        if len(full_key) > 3 and full_key in key:
            return abbr
    return key


def team_ko(abbr: str) -> str:
    norm = normalize_team(abbr)
    return NBA_TEAMS.get(norm, (norm, norm))[1]


def team_full(abbr: str) -> str:
    norm = normalize_team(abbr)
    return NBA_TEAMS.get(norm, (norm, norm))[0]
