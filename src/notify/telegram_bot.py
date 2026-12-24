from __future__ import annotations

from datetime import datetime, timedelta, timezone
from typing import Any

import requests

from config.settings import DASHBOARD_URL, TELEGRAM_BOT_TOKEN, TELEGRAM_CHAT_ID

KST = timezone(timedelta(hours=9))


def _fmt_signed(val: float | None) -> str:
    if val is None:
        return "-"
    return f"+{val:.1f}" if val > 0 else f"{val:.1f}"


def _tier_badge(tier: str | None) -> str:
    if tier == "A":
        return "🔥A"
    if tier == "B":
        return "✅B"
    return "⚪C"


def build_telegram_messages(
    slate_date: str,
    predictions: list[dict[str, Any]],
    grading_info: dict[str, Any] | None = None,
) -> list[str]:
    """Build mobile-friendly Korean HTML Telegram messages (auto-chunked under 3900 chars)."""
    now_kst = datetime.now(KST).strftime("%Y-%m-%d %H:%M KST")
    lines: list[str] = [
        f"🏀 <b>NBA 오늘의 경기 AI 예측</b>",
        f"📅 미국 경기일: <code>{slate_date}</code> ({len(predictions)}경기)",
        f"🕒 생성 시각: {now_kst}",
    ]

    # Cumulative / yesterday recap
    if grading_info:
        summary = grading_info.get("summary", {})
        newly = grading_info.get("newly_graded", [])
        if newly:
            ml_w = sum(1 for g in newly if g["result"]["ml_grade"] == "WIN")
            sp_g = [g["result"]["spread_grade"] for g in newly if g["result"]["spread_grade"] in ("WIN", "LOSS")]
            tot_g = [g["result"]["total_grade"] for g in newly if g["result"]["total_grade"] in ("WIN", "LOSS")]
            sp_txt = f"{sp_g.count('WIN')}/{len(sp_g)}" if sp_g else "-"
            tot_txt = f"{tot_g.count('WIN')}/{len(tot_g)}" if tot_g else "-"
            lines.append(
                f"📊 <b>전일 채점</b>: 승패 {ml_w}/{len(newly)} | 핸디 {sp_txt} | 언오버 {tot_txt}"
            )
        if summary.get("total_graded_games", 0) > 0:
            ml_s = summary["moneyline"]
            sp_s = summary["spread"]
            tot_s = summary["total"]
            ml_r = f"{ml_s['win_rate']}%" if ml_s["win_rate"] is not None else "-"
            sp_r = f"{sp_s['win_rate']}%" if sp_s["win_rate"] is not None else "-"
            tot_r = f"{tot_s['win_rate']}%" if tot_s["win_rate"] is not None else "-"
            lines.append(
                f"🏆 <b>누적 적중률 ({summary['total_graded_games']}G)</b>: 승패 {ml_r} | 핸디 {sp_r} | 언오버 {tot_r}"
            )

    if not predictions:
        lines.append("\n오늘은 예정된 NBA 경기가 없습니다.")
        return ["\n".join(lines)]

    # Highlight Top Picks (Tier A)
    top_picks: list[str] = []
    for p in predictions:
        matchup = f"{p['away_ko']}@{p['home_ko']}"
        if p["moneyline"]["tier"] == "A":
            top_picks.append(
                f"• [승패] <b>{p['moneyline']['pick_ko']} 승</b> ({p['moneyline']['pick_prob']*100:.0f}%) — {matchup}"
            )
        if p["spread"]["tier"] == "A" and p["spread"]["pick_ko"]:
            top_picks.append(
                f"• [핸디] <b>{p['spread']['pick_ko']} {_fmt_signed(p['spread']['pick_line'])}</b> (엣지 +{_fmt_signed(p['spread']['edge_pts']).lstrip('+')}점) — {matchup}"
            )
        if p["total"]["tier"] == "A" and p["total"]["pick"]:
            lbl = "오버" if p["total"]["pick"] == "OVER" else "언더"
            top_picks.append(
                f"• [언오버] <b>{lbl} {p['total']['market_total_line']}</b> (예상 {p['total']['pred_total']:.1f}) — {matchup}"
            )

    if top_picks:
        lines.append("\n🔥 <b>오늘의 A등급 핵심 픽</b>")
        lines.extend(top_picks[:8])

    lines.append("\n━━━━━━━━━━━━━━━")

    header_block = "\n".join(lines)
    chunks: list[str] = []
    current = header_block

    for p in predictions:
        ml = p["moneyline"]
        sp = p["spread"]
        tot = p["total"]
        ctx = p["context"]

        if sp["pick_ko"] and sp["market_home_spread"] is not None:
            sp_line = (
                f"핸디: <b>{sp['pick_ko']} {_fmt_signed(sp['pick_line'])}</b> "
                f"({_tier_badge(sp['tier'])}, 커버 {sp['cover_prob']*100:.0f}%, 엣지 {sp['edge_pts']:.1f}점)"
            )
        else:
            sp_line = f"핸디: 기준선 미정 (예상 마진 {p['home_ko']} {_fmt_signed(sp['pred_home_margin'])})"

        if tot["pick"] and tot["market_total_line"] is not None:
            tot_ko = "오버" if tot["pick"] == "OVER" else "언더"
            tot_line = (
                f"언오버: <b>{tot_ko} {tot['market_total_line']}</b> "
                f"({_tier_badge(tot['tier'])}, 예상 {tot['pred_total']:.1f}, 확률 {tot['hit_prob']*100:.0f}%)"
            )
        else:
            tot_line = f"언오버: 기준점 미정 (예상 총점 {tot['pred_total']:.1f})"

        note_str = f"\n⚠️ {', '.join(ctx['notes'])}" if ctx.get("notes") else ""

        card = (
            f"\n<b>{p['away_ko']}({p['away_team']}) @ {p['home_ko']}({p['home_team']})</b>  "
            f"<code>{p['tipoff_kst']}</code>\n"
            f"예상스코어: {p['away_ko']} {p['pred_away_score']:.0f} - {p['pred_home_score']:.0f} {p['home_ko']}\n"
            f"승패: <b>{ml['pick_ko']} 승</b> ({_tier_badge(ml['tier'])}, {ml['pick_prob']*100:.1f}%)\n"
            f"{sp_line}\n"
            f"{tot_line}"
            f"{note_str}\n"
        )

        if len(current) + len(card) > 3800:
            chunks.append(current)
            current = card.lstrip("\n")
        else:
            current += card

    if DASHBOARD_URL:
        footer = f"\n📱 <a href=\"{DASHBOARD_URL}\">모바일 웹 대시보드에서 자세히 보기</a>"
        if len(current) + len(footer) > 3950:
            chunks.append(current)
            chunks.append(footer.strip())
        else:
            current += footer
            chunks.append(current)
    else:
        chunks.append(current)

    return chunks


def send_telegram_report(
    slate_date: str,
    predictions: list[dict[str, Any]],
    grading_info: dict[str, Any] | None = None,
) -> bool:
    """Send Telegram notification if credentials are configured. Returns True on success."""
    messages = build_telegram_messages(slate_date, predictions, grading_info)

    if (
        not TELEGRAM_BOT_TOKEN
        or not TELEGRAM_CHAT_ID
        or TELEGRAM_BOT_TOKEN == "your_telegram_bot_token_here"
    ):
        print("[INFO] TELEGRAM_BOT_TOKEN / TELEGRAM_CHAT_ID not configured — printing preview only.")
        print("\n--- TELEGRAM PREVIEW ---")
        for m in messages:
            print(m)
        print("--- END PREVIEW ---\n")
        return False

    url = f"https://api.telegram.org/bot{TELEGRAM_BOT_TOKEN}/sendMessage"
    reply_markup: dict[str, Any] = {
        "inline_keyboard": [
            [
                {"text": "🏀 경기별 쿼터 · 상세 보기", "callback_data": "menu:today"},
                {"text": "🔥 A등급 픽만", "callback_data": "menu:tierA"},
            ]
        ]
    }
    if DASHBOARD_URL:
        reply_markup["inline_keyboard"].append(
            [{"text": "📱 모바일 웹 대시보드 열기", "url": DASHBOARD_URL}]
        )

    ok = True
    for idx, msg in enumerate(messages):
        payload: dict[str, Any] = {
            "chat_id": TELEGRAM_CHAT_ID,
            "text": msg,
            "parse_mode": "HTML",
            "disable_web_page_preview": True,
        }
        if idx == len(messages) - 1:
            payload["reply_markup"] = reply_markup
        try:
            resp = requests.post(url, json=payload, timeout=20)
            resp.raise_for_status()
        except Exception as exc:
            print(f"[ERROR] Failed sending Telegram message: {exc}")
            ok = False
    if ok:
        print(f"[TELEGRAM] Sent {len(messages)} message(s) successfully.")
    return ok
