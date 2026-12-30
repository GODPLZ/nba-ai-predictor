from __future__ import annotations

import json
from typing import Any

import requests

from config.settings import RAW_DIR

NAVER_SCHED_URL = "https://api-gw.sports.naver.com/schedule/games"
NAVER_HEADERS = {
    "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
    "Referer": "https://m.sports.naver.com/",
    "Origin": "https://m.sports.naver.com",
}

# League config: key -> (upperCategoryId, categoryId, Korean label, sport_type)
KR_LEAGUES: dict[str, dict[str, str]] = {
    "kbl": {"upper": "kbasketball", "cat": "kbl", "label": "KBL 남자농구", "sport": "basketball"},
    "wkbl": {"upper": "kbasketball", "cat": "wkbl", "label": "WKBL 여자농구", "sport": "basketball"},
    "kovo_m": {"upper": "kvolleyball", "cat": "kovo", "label": "V-리그 남자배구", "sport": "volleyball"},
    "kovo_w": {"upper": "kvolleyball", "cat": "wkovo", "label": "V-리그 여자배구", "sport": "volleyball"},
}

# Unique league-prefixed team codes (zero cross-league collisions!)
# code -> (short_ko, full_ko, aliases)
LEAGUE_TEAMS: dict[str, dict[str, tuple[str, str, list[str]]]] = {
    "kbl": {
        "KBL_DB": ("DB", "원주 DB", ["원주 db", "db", "디비", "동부", "원주"]),
        "KBL_KCC": ("KCC", "부산 KCC", ["부산 kcc", "전주 kcc", "kcc", "케씨", "부산"]),
        "KBL_KT": ("KT", "수원 KT", ["수원 kt", "kt", "케이티", "수원"]),
        "KBL_KGC": ("정관장", "안양 정관장", ["안양 정관장", "안양 kgc", "정관장", "안양", "인삼", "kgc"]),
        "KBL_SK": ("SK", "서울 SK", ["서울 sk", "sk", "에스케이"]),
        "KBL_LG": ("LG", "창원 LG", ["창원 lg", "lg", "엘지", "창원"]),
        "KBL_MOB": ("모비스", "울산 현대모비스", ["울산 현대모비스", "현대모비스", "모비스", "현모", "울산"]),
        "KBL_SONO": ("소노", "고양 소노", ["고양 소노", "고양 캐롯", "소노", "캐롯", "고양"]),
        "KBL_KOGAS": ("가스공사", "대구 한국가스공사", ["대구 한국가스공사", "한국가스공사", "가스공사", "가스", "대구"]),
        "KBL_SAM": ("삼성", "서울 삼성", ["서울 삼성", "삼성"]),
    },
    "wkbl": {
        "WKBL_WOORI": ("우리은행", "아산 우리은행", ["우리은행", "아산", "우리"]),
        "WKBL_KB": ("KB스타즈", "청주 KB스타즈", ["kb스타즈", "청주", "kb"]),
        "WKBL_SAM": ("삼성생명", "용인 삼성생명", ["삼성생명", "용인"]),
        "WKBL_SHIN": ("신한은행", "인천 신한은행", ["신한은행", "신한", "인천"]),
        "WKBL_HANA": ("하나은행", "부천 하나은행", ["하나은행", "하나원큐", "하나", "부천"]),
        "WKBL_BNK": ("BNK 썸", "부산 BNK 썸", ["bnk 썸", "bnk썸", "bnk", "썸"]),
    },
    "kovo_m": {
        "VM_KAL": ("대한항공", "대한항공", ["대한항공", "항공", "점보스"]),
        "VM_HYUN": ("현대캐피탈", "현대캐피탈", ["현대캐피탈", "현캐", "스카이워커스"]),
        "VM_KB": ("KB손해보험", "KB손해보험", ["kb손해보험", "kb손보", "손보", "스타즈"]),
        "VM_OK": ("OK저축은행", "OK저축은행", ["ok저축은행", "ok금융그룹", "ok", "오케이"]),
        "VM_SAM": ("삼성화재", "삼성화재", ["삼성화재", "삼화", "블루팡스"]),
        "VM_WOORI": ("우리카드", "우리카드", ["우리카드", "우카", "위비"]),
        "VM_KEPCO": ("한국전력", "한국전력", ["한국전력", "한전", "빅스톰"]),
    },
    "kovo_w": {
        "VW_HEUNG": ("흥국생명", "흥국생명", ["흥국생명", "흥국", "핑크스파이더스"]),
        "VW_HYUN": ("현대건설", "현대건설", ["현대건설", "현건", "힐스테이트"]),
        "VW_KGC": ("정관장(여배)", "정관장", ["정관장", "인삼공사", "레드스파크스"]),
        "VW_GS": ("GS칼텍스", "GS칼텍스", ["gs칼텍스", "gs", "지에스", "칼텍스"]),
        "VW_IBK": ("IBK기업은행", "IBK기업은행", ["ibk기업은행", "기업은행", "ibk", "알토스"]),
        "VW_HI": ("한국도로공사", "한국도로공사", ["한국도로공사", "도로공사", "도공", "하이패스"]),
        "VW_SOOP": ("SOOP(페퍼)", "SOOP", ["soop", "숲", "페퍼저축은행", "페퍼", "ai페퍼스"]),
    },
}


def normalize_kr_team(league_key: str, raw_name: str) -> str:
    s = str(raw_name or "").strip().lower()
    if not s:
        return ""
    teams = LEAGUE_TEAMS.get(league_key, {})
    for code, (short_ko, full_ko, _) in teams.items():
        if s == code.lower() or s == short_ko.lower() or s == full_ko.lower():
            return code
    for code, (_, _, aliases) in teams.items():
        for a in aliases:
            if a in s:
                return code
    return ""


def kr_team_ko(league_key: str, code: str) -> str:
    return LEAGUE_TEAMS.get(league_key, {}).get(code, (code, code, []))[0]


def load_cached_kr_schedule(league_key: str, from_date: str, to_date: str) -> list[dict[str, Any]]:
    """Fallback to pre-cached full 2026-27 Korean season schedule when cloud IPs are blocked by Naver."""
    p = RAW_DIR / "kr_season_schedule.json"
    if not p.exists():
        return []
    try:
        all_sched = json.loads(p.read_text(encoding="utf-8"))
        games = all_sched.get(league_key, []) or []
        return [g for g in games if from_date <= str(g.get("gameDate", ""))[:10] <= to_date]
    except Exception:
        return []


def fetch_naver_schedule(league_key: str, from_date: str, to_date: str) -> list[dict[str, Any]]:
    cfg = KR_LEAGUES[league_key]
    params = {
        "fields": "basic,schedule",
        "upperCategoryId": cfg["upper"],
        "categoryId": cfg["cat"],
        "fromDate": from_date,
        "toDate": to_date,
        "size": 120,
    }
    try:
        r = requests.get(NAVER_SCHED_URL, params=params, headers=NAVER_HEADERS, timeout=8)
        r.raise_for_status()
        games = r.json().get("result", {}).get("games", []) or []
        if games:
            return games
    except Exception:
        pass
    return load_cached_kr_schedule(league_key, from_date, to_date)
