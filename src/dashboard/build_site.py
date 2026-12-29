from __future__ import annotations

import json
from datetime import datetime, timedelta, timezone
from typing import Any

from config.settings import DOCS_DIR, MODELS_DIR

KST = timezone(timedelta(hours=9))

INDEX_HTML = r"""<!DOCTYPE html>
<html lang="ko">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0, maximum-scale=1.0" />
  <meta name="theme-color" content="#0b1020" />
  <title>NBA AI Predictor — 승패 · 핸디캡 · 언더오버</title>
  <style>
    :root {
      --bg: #0b1020;
      --surface: #131b31;
      --surface-2: #1b2645;
      --border: #26355d;
      --text: #eef2ff;
      --muted: #93a4c7;
      --accent: #38bdf8;
      --green: #22c55e;
      --amber: #f59e0b;
      --red: #ef4444;
      --purple: #a78bfa;
    }
    * { box-sizing: border-box; margin: 0; padding: 0; }
    body {
      font-family: -apple-system, BlinkMacSystemFont, "Pretendard", "Segoe UI", Roboto, sans-serif;
      background: var(--bg);
      color: var(--text);
      line-height: 1.45;
      padding-bottom: 48px;
    }
    .container { max-width: 760px; margin: 0 auto; padding: 14px; }
    header {
      display: flex; flex-direction: column; gap: 6px;
      padding: 14px 16px; border-radius: 16px;
      background: linear-gradient(135deg, #162244, #10172d);
      border: 1px solid var(--border);
      margin-bottom: 14px;
    }
    .title-row { display: flex; align-items: center; justify-content: space-between; gap: 8px; }
    h1 { font-size: 1.2rem; font-weight: 800; letter-spacing: -0.3px; }
    .pill {
      font-size: 0.72rem; font-weight: 700; padding: 3px 9px;
      border-radius: 999px; background: rgba(56,189,248,0.16); color: var(--accent);
      white-space: nowrap;
    }
    .meta { font-size: 0.78rem; color: var(--muted); }
    .kpi-grid {
      display: grid; grid-template-columns: repeat(3, 1fr); gap: 8px;
      margin-bottom: 14px;
    }
    .kpi {
      background: var(--surface); border: 1px solid var(--border);
      border-radius: 12px; padding: 10px 12px; text-align: center;
    }
    .kpi-label { font-size: 0.72rem; color: var(--muted); }
    .kpi-val { font-size: 1.15rem; font-weight: 800; margin-top: 2px; }
    .kpi-sub { font-size: 0.68rem; color: var(--muted); }
    .tabs {
      display: grid; grid-template-columns: repeat(3, 1fr); gap: 6px;
      background: var(--surface); padding: 4px; border-radius: 12px;
      border: 1px solid var(--border); margin-bottom: 12px;
    }
    .tab-btn {
      background: transparent; color: var(--muted); border: none;
      padding: 9px 6px; border-radius: 9px; font-size: 0.85rem; font-weight: 700;
      cursor: pointer; transition: 0.15s;
    }
    .tab-btn.active { background: var(--accent); color: #061325; }
    .filters { display: flex; gap: 6px; flex-wrap: wrap; margin-bottom: 12px; }
    .chip {
      background: var(--surface); color: var(--muted); border: 1px solid var(--border);
      padding: 5px 11px; border-radius: 999px; font-size: 0.76rem; font-weight: 600; cursor: pointer;
    }
    .chip.active { background: rgba(56,189,248,0.18); color: var(--accent); border-color: var(--accent); }
    .card {
      background: var(--surface); border: 1px solid var(--border);
      border-radius: 16px; padding: 14px; margin-bottom: 12px;
    }
    .card-top {
      display: flex; justify-content: space-between; align-items: center;
      font-size: 0.75rem; color: var(--muted); margin-bottom: 10px;
    }
    .matchup {
      display: grid; grid-template-columns: 1fr auto 1fr; align-items: center;
      gap: 8px; margin-bottom: 10px;
    }
    .team { display: flex; flex-direction: column; }
    .team.home { text-align: right; }
    .team-name { font-size: 1rem; font-weight: 800; }
    .team-sub { font-size: 0.72rem; color: var(--muted); }
    .score-box {
      background: var(--surface-2); border: 1px solid var(--border);
      border-radius: 10px; padding: 6px 12px; text-align: center;
    }
    .score-val { font-size: 1.05rem; font-weight: 800; letter-spacing: 0.5px; }
    .score-lbl { font-size: 0.65rem; color: var(--muted); }
    .prob-bar-wrap { margin-bottom: 12px; }
    .prob-labels { display: flex; justify-content: space-between; font-size: 0.72rem; color: var(--muted); margin-bottom: 4px; }
    .prob-bar { height: 7px; border-radius: 999px; background: #26355d; overflow: hidden; display: flex; }
    .prob-away { background: var(--purple); height: 100%; }
    .prob-home { background: var(--accent); height: 100%; }
    .picks-grid { display: grid; grid-template-columns: repeat(3, 1fr); gap: 8px; }
    @media (max-width: 520px) { .picks-grid { grid-template-columns: 1fr; } }
    .pick-box {
      background: var(--surface-2); border: 1px solid var(--border);
      border-radius: 12px; padding: 10px;
    }
    .pick-head { display: flex; justify-content: space-between; align-items: center; margin-bottom: 4px; }
    .pick-type { font-size: 0.72rem; color: var(--muted); font-weight: 700; }
    .tier { font-size: 0.68rem; font-weight: 800; padding: 2px 7px; border-radius: 999px; }
    .tier-A { background: rgba(34,197,94,0.2); color: #4ade80; border: 1px solid rgba(34,197,94,0.4); }
    .tier-B { background: rgba(56,189,248,0.18); color: #38bdf8; border: 1px solid rgba(56,189,248,0.35); }
    .tier-C { background: rgba(148,163,184,0.15); color: #cbd5e1; border: 1px solid rgba(148,163,184,0.25); }
    .pick-main { font-size: 0.94rem; font-weight: 800; margin-bottom: 2px; }
    .pick-detail { font-size: 0.72rem; color: var(--muted); }
    .notes { display: flex; flex-wrap: wrap; gap: 5px; margin-top: 10px; }
    .note-tag {
      font-size: 0.7rem; padding: 3px 8px; border-radius: 8px;
      background: rgba(245,158,11,0.15); color: #fbbf24; border: 1px solid rgba(245,158,11,0.3);
    }
    .grade-WIN { color: #4ade80; font-weight: 800; }
    .grade-LOSS { color: #f87171; font-weight: 800; }
    .grade-PUSH { color: #fbbf24; font-weight: 800; }
    details { margin-top: 10px; font-size: 0.76rem; color: var(--muted); background: rgba(11,16,32,0.45); border: 1px solid var(--border); border-radius: 10px; padding: 8px 10px; }
    summary { cursor: pointer; color: var(--accent); font-weight: 700; list-style: none; }
    .sub-title { font-size: 0.74rem; font-weight: 800; color: var(--text); margin: 10px 0 5px; }
    .q-table { width: 100%; border-collapse: collapse; font-size: 0.73rem; text-align: center; }
    .q-table th, .q-table td { padding: 5px 4px; border-bottom: 1px solid var(--border); text-align: center; }
    .q-table th:first-child, .q-table td:first-child { text-align: left; font-weight: 700; color: var(--text); }
    .q-highlight { background: rgba(56,189,248,0.08); font-weight: 700; color: var(--text); }
    .wl-row { display: flex; gap: 4px; align-items: center; flex-wrap: wrap; margin: 3px 0; }
    .wl-badge { font-size: 0.68rem; font-weight: 800; padding: 2px 6px; border-radius: 6px; }
    .wl-W { background: rgba(34,197,94,0.2); color: #4ade80; }
    .wl-L { background: rgba(239,68,68,0.2); color: #f87171; }
    .reason-list, .inj-list { margin-top: 4px; padding-left: 16px; }
    .reason-list li, .inj-list li { margin-bottom: 3px; }
    .empty { text-align: center; padding: 36px 16px; color: var(--muted); background: var(--surface); border-radius: 16px; border: 1px solid var(--border); }
    .panel { display: none; }
    .panel.active { display: block; }
    table { width: 100%; border-collapse: collapse; font-size: 0.78rem; }
    th, td { padding: 9px 6px; border-bottom: 1px solid var(--border); text-align: left; }
    th { color: var(--muted); font-weight: 700; }
  </style>
</head>
<body>
  <div class="container">
    <header>
      <div class="title-row">
        <h1>🏀 AI Sports Predictor</h1>
        <span class="pill" id="slate-badge">로딩 중...</span>
      </div>
      <div class="filters" style="margin:4px 0 2px;">
        <button class="chip active" id="lg-nba" onclick="switchLeague('nba')">🇺🇸 NBA</button>
        <button class="chip" id="lg-kbl" onclick="switchLeague('kbl')">🏀 KBL</button>
        <button class="chip" id="lg-wkbl" onclick="switchLeague('wkbl')">🏀 WKBL</button>
        <button class="chip" id="lg-kovo_m" onclick="switchLeague('kovo_m')">🏐 남배</button>
        <button class="chip" id="lg-kovo_w" onclick="switchLeague('kovo_w')">🏐 여배</button>
      </div>
      <div class="meta" id="updated-meta">데이터를 불러오는 중입니다...</div>
    </header>

    <div class="kpi-grid" id="kpi-grid"></div>

    <div class="tabs">
      <button class="tab-btn active" data-tab="today">오늘의 예측</button>
      <button class="tab-btn" data-tab="history">적중 기록</button>
      <button class="tab-btn" data-tab="model">모델 성능</button>
    </div>

    <section id="panel-today" class="panel active">
      <div class="filters">
        <button class="chip active" data-filter="all">전체 경기</button>
        <button class="chip" data-filter="tierA">🔥 A등급 픽만</button>
      </div>
      <div id="today-list"></div>
    </section>

    <section id="panel-history" class="panel">
      <div id="history-list"></div>
    </section>

    <section id="panel-model" class="panel">
      <div id="model-info"></div>
    </section>
  </div>

  <script>
    const fmtSign = (v) => v == null ? "-" : (v > 0 ? `+${Number(v).toFixed(1)}` : Number(v).toFixed(1));
    const fmtPct = (v) => v == null ? "-" : `${(Number(v) * 100).toFixed(1)}%`;

    let APP_DATA = null;
    let currentFilter = "all";
    let currentLeague = "nba";

    function switchLeague(lg) {
      currentLeague = lg;
      ["nba","kbl","wkbl","kovo_m","kovo_w"].forEach(k => {
        const el = document.getElementById("lg-" + k);
        if (el) el.classList.toggle("active", k === lg);
      });
      const file = lg === "nba" ? "./data.json?t=" + Date.now() : `./kr_${lg}.json?t=` + Date.now();
      fetch(file)
        .then(r => r.json())
        .then(data => {
          APP_DATA = data;
          const lbl = data.label || lg.toUpperCase();
          document.getElementById("slate-badge").textContent = `${lbl} ${data.slate_date} · ${(data.today_predictions || []).length}경기`;
          document.getElementById("updated-meta").textContent = `마지막 업데이트: ${data.updated_kst}`;
          renderKPIs(data);
          renderToday();
          renderHistory(data);
          renderModel(data);
        })
        .catch(err => {
          document.getElementById("updated-meta").textContent = "데이터 로드 실패: " + err;
        });
    }
    window.switchLeague = switchLeague;

    document.querySelectorAll(".tab-btn").forEach(btn => {
      btn.addEventListener("click", () => {
        document.querySelectorAll(".tab-btn").forEach(b => b.classList.remove("active"));
        document.querySelectorAll(".panel").forEach(p => p.classList.remove("active"));
        btn.classList.add("active");
        document.getElementById("panel-" + btn.dataset.tab).classList.add("active");
      });
    });

    document.querySelectorAll(".chip").forEach(ch => {
      ch.addEventListener("click", () => {
        document.querySelectorAll(".chip").forEach(c => c.classList.remove("active"));
        ch.classList.add("active");
        currentFilter = ch.dataset.filter;
        renderToday();
      });
    });

    function renderKPIs(data) {
      const s = data.accuracy_summary || {};
      const m = data.backtest_metrics || {};
      const graded = s.total_graded_games || 0;
      const mlVal = graded > 0 && s.moneyline.win_rate != null ? `${s.moneyline.win_rate}%` : (m.win_model ? `${(m.win_model.accuracy*100).toFixed(1)}%` : "-");
      const mlSub = graded > 0 ? `실전 ${s.moneyline.wins}승 ${s.moneyline.losses}패` : "백테스트 승패 정확도";
      const spVal = graded > 0 && s.spread.win_rate != null ? `${s.spread.win_rate}%` : (m.spread_model ? `${m.spread_model.mae}점` : "-");
      const spSub = graded > 0 ? `핸디 ${s.spread.wins}승 ${s.spread.losses}패` : "백테스트 마진 MAE";
      const totVal = graded > 0 && s.total.win_rate != null ? `${s.total.win_rate}%` : (m.total_model ? `${m.total_model.mae}점` : "-");
      const totSub = graded > 0 ? `언오버 ${s.total.wins}승 ${s.total.losses}패` : "백테스트 총점 MAE";

      document.getElementById("kpi-grid").innerHTML = `
        <div class="kpi"><div class="kpi-label">승패 적중률</div><div class="kpi-val">${mlVal}</div><div class="kpi-sub">${mlSub}</div></div>
        <div class="kpi"><div class="kpi-label">핸디캡</div><div class="kpi-val">${spVal}</div><div class="kpi-sub">${spSub}</div></div>
        <div class="kpi"><div class="kpi-label">오버/언더</div><div class="kpi-val">${totVal}</div><div class="kpi-sub">${totSub}</div></div>
      `;
    }

    function renderToday() {
      const wrap = document.getElementById("today-list");
      let games = (APP_DATA && APP_DATA.today_predictions) || [];
      if (currentFilter === "tierA") {
        games = games.filter(g => g.moneyline.tier === "A" || g.spread.tier === "A" || g.total.tier === "A");
      }
      if (!games.length) {
        wrap.innerHTML = `<div class="empty">표시할 경기가 없습니다.</div>`;
        return;
      }
      wrap.innerHTML = games.map(g => {
        if (g.sport === "volleyball") {
          const ml = g.moneyline || {}, sh = g.set_handicap || {}, s1 = g.set1 || {};
          const awayPct = ((ml.away_win_prob || 0.5) * 100).toFixed(1);
          const homePct = ((ml.home_win_prob || 0.5) * 100).toFixed(1);
          const hts = (g.team_stats && g.team_stats.home) || {}, ats = (g.team_stats && g.team_stats.away) || {};
          return `
            <div class="card">
              <div class="card-top"><span>🏐 ${g.tipoff_kst || g.us_date}</span><span>예상 ${g.pred_sets}세트 · 총점 ${g.pred_total}점</span></div>
              <div class="matchup">
                <div class="team"><div class="team-name">${g.away_ko}</div><div class="team-sub">원정 · Elo ${g.elo_away}</div></div>
                <div class="score-box"><div class="score-val">${g.pred_sets}세트</div><div class="score-lbl">예상 총 ${g.pred_total}점</div></div>
                <div class="team home"><div class="team-name">${g.home_ko}</div><div class="team-sub">홈 · Elo ${g.elo_home}</div></div>
              </div>
              <div class="prob-bar-wrap">
                <div class="prob-labels"><span>${g.away_ko} ${awayPct}%</span><span>${g.home_ko} ${homePct}%</span></div>
                <div class="prob-bar"><div class="prob-away" style="width:${awayPct}%"></div><div class="prob-home" style="width:${homePct}%"></div></div>
              </div>
              <div class="picks-grid">
                <div class="pick-box"><div class="pick-head"><span class="pick-type">승패</span><span class="tier tier-${ml.tier}">${ml.tier}등급</span></div><div class="pick-main">${ml.pick_ko} 승</div><div class="pick-detail">승률 ${fmtPct(ml.pick_prob)}</div></div>
                <div class="pick-box"><div class="pick-head"><span class="pick-type">세트 핸디캡</span><span class="tier tier-${sh.tier}">${sh.tier}등급</span></div><div class="pick-main">${sh.pick_label}</div><div class="pick-detail">확률 ${fmtPct(sh.pick_prob)}</div></div>
                <div class="pick-box"><div class="pick-head"><span class="pick-type">1세트 · 총점</span><span class="tier tier-${s1.tier}">${s1.tier}등급</span></div><div class="pick-main">1S ${s1.pick_ko}</div><div class="pick-detail">1S ${fmtPct(s1.pick_prob)} · 총 ${g.pred_total}점</div></div>
              </div>
              ${(g.signals && g.signals.tags && g.signals.tags.length) ? `<div class="notes">${g.signals.tags.map(t => `<span class="note-tag" style="background:rgba(56,189,248,0.14);color:#7dd3fc;">⚡ ${t}</span>`).join("")}</div>` : ""}
              <details><summary>📊 공격성공률 · 블로킹 · 서브 · 리시브 · 범실 비교 ▾</summary>
                <table class="q-table" style="margin-top:6px;">
                  <thead><tr><th>팀</th><th>공격%</th><th>블로킹</th><th>서브</th><th>리시브%</th><th>범실</th></tr></thead>
                  <tbody>
                    <tr><td>${g.away_ko}</td><td>${ats.atk}%</td><td>${ats.blk}</td><td>${ats.srv}</td><td>${ats.rcv}%</td><td>${ats.err}</td></tr>
                    <tr><td>${g.home_ko}</td><td>${hts.atk}%</td><td>${hts.blk}</td><td>${hts.srv}</td><td>${hts.rcv}%</td><td>${hts.err}</td></tr>
                  </tbody>
                </table>
              </details>
            </div>
          `;
        }
        const ml = g.moneyline, sp = g.spread, tot = g.total, ctx = g.context || {};
        const awayPct = (ml.away_win_prob * 100).toFixed(1);
        const homePct = (ml.home_win_prob * 100).toFixed(1);

        const spMain = sp.pick_ko ? `${sp.pick_ko} ${fmtSign(sp.pick_line)}` : `예상 ${g.home_ko} ${fmtSign(sp.pred_home_margin)}`;
        const spDet = sp.market_home_spread != null
          ? `기준 ${g.home_ko} ${fmtSign(sp.market_home_spread)} · 커버 ${fmtPct(sp.cover_prob)} · 엣지 ${sp.edge_pts}점`
          : `기준선 미발표`;

        const totLabel = tot.pick === "OVER" ? "오버 (OVER)" : (tot.pick === "UNDER" ? "언더 (UNDER)" : `예상 ${tot.pred_total}`);
        const totMain = tot.market_total_line != null ? `${totLabel} ${tot.market_total_line}` : totLabel;
        const totDet = tot.market_total_line != null
          ? `예상 총점 ${tot.pred_total} · 확률 ${fmtPct(tot.hit_prob)} · 엣지 ${tot.edge_pts}점`
          : `기준점 미발표`;

        const proTags = (g.market_signals && g.market_signals.tags) || (g.signals && g.signals.tags) || [];
        const notesHtml = ((ctx.notes || []).length || proTags.length)
          ? `<div class="notes">${proTags.map(t => `<span class="note-tag" style="background:rgba(56,189,248,0.14);color:#7dd3fc;">⚡ ${t}</span>`).join("")}${(ctx.notes || []).map(n => `<span class="note-tag">⚠️ ${n}</span>`).join("")}</div>` : "";

        const ms = g.market_signals;
        let marketHtml = "";
        if (ms && (ms.open_spread_home != null || ms.pinnacle_home_prob != null || ms.ats_home || (ms.referees && ms.referees.length))) {
          const mRows = [];
          if (ms.open_spread_home != null && ms.close_spread_home != null) {
            mRows.push(`<tr><th>핸디 무빙</th><td>${fmtSign(ms.open_spread_home)} → <b>${fmtSign(ms.close_spread_home)}</b> (${fmtSign(ms.spread_move || 0)}p)</td></tr>`);
          }
          if (ms.open_total != null && ms.close_total != null) {
            mRows.push(`<tr><th>총점 무빙</th><td>${ms.open_total} → <b>${ms.close_total}</b> (${fmtSign(ms.total_move || 0)}p)</td></tr>`);
          }
          if (ms.pinnacle_home_prob != null) {
            mRows.push(`<tr><th>피나클 샤프 vs 소프트</th><td>피나클 홈 <b>${(ms.pinnacle_home_prob*100).toFixed(1)}%</b>${ms.soft_home_prob != null ? ` vs 소프트 ${(ms.soft_home_prob*100).toFixed(1)}% (차이 ${fmtSign(ms.sharp_prob_diff_pp || 0)}%p)` : ""}</td></tr>`);
          }
          if (ms.ats_away || ms.ats_home) {
            mRows.push(`<tr><th>ATS(핸디전적)</th><td>${g.away_ko} ${ms.ats_away || "-"} · ${g.home_ko} ${ms.ats_home || "-"}</td></tr>`);
          }
          if (ms.referees && ms.referees.length) {
            mRows.push(`<tr><th>배정 심판</th><td>${ms.referees.join(", ")}${ms.ref_ou_lean && ms.ref_ou_lean !== "NEUTRAL" ? ` (${ms.ref_ou_lean})` : ""}</td></tr>`);
          }
          marketHtml = `<div class="sub-title">⚡ 시장 무빙 · 피나클 샤프 · 심판·ATS</div><table class="q-table"><tbody>${mRows.join("")}</tbody></table>`;
        }

        const hOut = (g.injuries && g.injuries.home_key_out) || [];
        const aOut = (g.injuries && g.injuries.away_key_out) || [];
        const injItems = [
          ...aOut.map(p => `<li>[${g.away_ko}] ${p.name} (${p.status}, 영향 ${p.weighted_impact}점)</li>`),
          ...hOut.map(p => `<li>[${g.home_ko}] ${p.name} (${p.status}, 영향 ${p.weighted_impact}점)</li>`)
        ].join("");

        const q = g.quarters;
        const quarterHtml = q ? `
          <div class="sub-title">⏱️ 쿼터별 & 전반(1H) AI 예상 스코어</div>
          <table class="q-table">
            <thead><tr><th>팀</th><th>1Q</th><th>2Q</th><th class="q-highlight">전반(1H)</th><th>3Q</th><th>4Q</th><th>최종</th></tr></thead>
            <tbody>
              <tr>
                <td>${g.away_ko}</td>
                <td>${q.q1.away}</td><td>${q.q2.away}</td><td class="q-highlight">${q.first_half.away}</td>
                <td>${q.q3.away}</td><td>${q.q4.away}</td><td><b>${g.pred_away_score}</b></td>
              </tr>
              <tr>
                <td>${g.home_ko}</td>
                <td>${q.q1.home}</td><td>${q.q2.home}</td><td class="q-highlight">${q.first_half.home}</td>
                <td>${q.q3.home}</td><td>${q.q4.home}</td><td><b>${g.pred_home_score}</b></td>
              </tr>
              <tr>
                <td>합계</td>
                <td>${q.q1.total}</td><td>${q.q2.total}</td><td class="q-highlight">${q.first_half.total}</td>
                <td>${q.q3.total}</td><td>${q.q4.total}</td><td><b>${g.pred_total}</b></td>
              </tr>
            </tbody>
          </table>
          <div style="margin-top:6px;font-size:0.72rem;color:var(--text);">
            • 1Q: <b>${q.q1.pick_ko}</b> (${fmtPct(q.q1.pick_prob)}${q.q1.tier ? `, ${q.q1.tier}` : ""}) · 전반(1H): <b>${q.first_half.pick_ko}</b> (${fmtPct(q.first_half.pick_prob)}${q.first_half.tier ? `, ${q.first_half.tier}` : ""})${q.best_quarter_pick ? `<br/>• 🎯 <b>최우선 쿼터 픽</b>: <b>${q.best_quarter_pick.label} ${q.best_quarter_pick.pick_ko}</b> (${fmtPct(q.best_quarter_pick.pick_prob)}, ${q.best_quarter_pick.tier}등급)` : ""}
          </div>
        ` : "";

        const ds = g.deep_stats;
        let deepHtml = "";
        if (ds) {
          const fmtLast5 = (arr, label) => `<div class="wl-row"><span style="min-width:68px;color:var(--text);font-weight:700;">${label}</span>` +
            (arr || []).map(x => `<span class="wl-badge wl-${x.wl}" title="${x.date} vs ${x.opp_ko} (${x.score})">${x.wl} ${x.opp}</span>`).join("") + `</div>`;
          const tc = ds.team_compare;
          const reasonsHtml = (ds.reasons || []).length
            ? `<div class="sub-title">💡 AI 핵심 분석 근거</div><ul class="reason-list">${ds.reasons.map(r => `<li>${r}</li>`).join("")}</ul>` : "";
          const h2hHtml = (ds.h2h_recent || []).length
            ? `<div class="sub-title">⚔️ 최근 맞대결</div><ul class="reason-list">${ds.h2h_recent.map(m => `<li>${m.date}: ${m.matchup} (총 ${m.total}점)</li>`).join("")}</ul>` : "";
          deepHtml = `
            ${reasonsHtml}
            <div class="sub-title">📊 최근 10경기 공수 지표 비교 (예상 페이스 ${ctx.exp_pace})</div>
            <table class="q-table">
              <thead><tr><th>팀</th><th>ORtg</th><th>DRtg</th><th>Net</th><th>eFG%</th><th>3P%</th><th>Pace</th></tr></thead>
              <tbody>
                <tr><td>${g.away_ko}</td><td>${tc.away.ortg_10}</td><td>${tc.away.drtg_10}</td><td>${fmtSign(tc.away.netrtg_10)}</td><td>${tc.away.efg_pct_10}%</td><td>${tc.away.fg3_pct_10}%</td><td>${tc.away.pace_10}</td></tr>
                <tr><td>${g.home_ko}</td><td>${tc.home.ortg_10}</td><td>${tc.home.drtg_10}</td><td>${fmtSign(tc.home.netrtg_10)}</td><td>${tc.home.efg_pct_10}%</td><td>${tc.home.fg3_pct_10}%</td><td>${tc.home.pace_10}</td></tr>
              </tbody>
            </table>
            <div class="sub-title">🔥 최근 5경기 흐름</div>
            ${fmtLast5(ds.away_last5, g.away_ko)}
            ${fmtLast5(ds.home_last5, g.home_ko)}
            ${h2hHtml}
          `;
        }

        return `
          <div class="card">
            <div class="card-top">
              <span>🕒 ${g.tipoff_kst || g.us_date}</span>
              <span>라인: ${g.odds_source || "No Line"}</span>
            </div>
            <div class="matchup">
              <div class="team">
                <div class="team-name">${g.away_ko} <span style="color:var(--muted);font-weight:600;font-size:0.8rem">${g.away_team}</span></div>
                <div class="team-sub">원정 ${g.away_record || ""} · Elo ${g.elo_away}</div>
              </div>
              <div class="score-box">
                <div class="score-val">${Math.round(g.pred_away_score)} : ${Math.round(g.pred_home_score)}</div>
                <div class="score-lbl">AI 예상 스코어</div>
              </div>
              <div class="team home">
                <div class="team-name"><span style="color:var(--muted);font-weight:600;font-size:0.8rem">${g.home_team}</span> ${g.home_ko}</div>
                <div class="team-sub">홈 ${g.home_record || ""} · Elo ${g.elo_home}</div>
              </div>
            </div>

            <div class="prob-bar-wrap">
              <div class="prob-labels"><span>${g.away_ko} ${awayPct}%</span><span>${g.home_ko} ${homePct}%</span></div>
              <div class="prob-bar">
                <div class="prob-away" style="width:${awayPct}%"></div>
                <div class="prob-home" style="width:${homePct}%"></div>
              </div>
            </div>

            <div class="picks-grid">
              <div class="pick-box">
                <div class="pick-head"><span class="pick-type">승패 (ML)</span><span class="tier tier-${ml.tier}">${ml.tier}등급</span></div>
                <div class="pick-main">${ml.pick_ko} 승</div>
                <div class="pick-detail">승률 ${fmtPct(ml.pick_prob)}${ml.edge_pct != null ? ` · 엣지 ${fmtSign(ml.edge_pct)}%` : ""}</div>
              </div>
              <div class="pick-box">
                <div class="pick-head"><span class="pick-type">점수 핸디캡</span><span class="tier tier-${sp.tier}">${sp.tier}등급</span></div>
                <div class="pick-main">${spMain}</div>
                <div class="pick-detail">${spDet}</div>
              </div>
              <div class="pick-box">
                <div class="pick-head"><span class="pick-type">오버 / 언더</span><span class="tier tier-${tot.tier}">${tot.tier}등급</span></div>
                <div class="pick-main">${totMain}</div>
                <div class="pick-detail">${totDet}</div>
              </div>
            </div>

            ${notesHtml}
            <details>
              <summary>📊 쿼터별 예상(1Q~4Q · 전반 1H) · 시장무빙 · 상세 분석 ▾</summary>
              ${marketHtml}
              ${quarterHtml}
              ${deepHtml}
              ${injItems ? `<div class="sub-title">🏥 부상 리포트</div><ul class="inj-list">${injItems}</ul>` : ""}
            </details>
          </div>
        `;
      }).join("");
    }

    function renderHistory(data) {
      const wrap = document.getElementById("history-list");
      const graded = (data.recent_history || []).filter(h => h.result);
      if (!graded.length) {
        wrap.innerHTML = `<div class="empty">아직 종료 후 자동 채점된 경기가 없습니다. 첫 경기 종료 다음 날부터 적중 기록이 자동으로 쌓입니다.</div>`;
        return;
      }
      wrap.innerHTML = `<div class="card"><table>
        <thead><tr><th>날짜</th><th>경기 (실제 점수)</th><th>승패</th><th>핸디</th><th>언오버</th></tr></thead>
        <tbody>
          ${graded.slice(0, 40).map(g => {
            const r = g.result;
            return `<tr>
              <td>${g.us_date.slice(5)}</td>
              <td><b>${g.away_ko} ${r.away_score} - ${r.home_score} ${g.home_ko}</b></td>
              <td class="grade-${r.ml_grade}">${g.moneyline.pick_ko} (${r.ml_grade})</td>
              <td class="grade-${r.spread_grade || ''}">${g.spread.pick_ko ? `${g.spread.pick_ko} ${fmtSign(g.spread.pick_line)} (${r.spread_grade || '-'})` : '-'}</td>
              <td class="grade-${r.total_grade || ''}">${g.total.pick ? `${g.total.pick === 'OVER' ? '오버' : '언더'} (${r.total_grade || '-'})` : '-'}</td>
            </tr>`;
          }).join("")}
        </tbody>
      </table></div>`;
    }

    let ODDS_BUCKETS_CACHE = null;
    async function renderOddsBuckets(leagueKey) {
      const box = document.getElementById("odds-bucket-box");
      if (!box) return;
      try {
        if (!ODDS_BUCKETS_CACHE) {
          const r = await fetch(`./odds_buckets.json?t=${Date.now()}`);
          if (r.ok) ODDS_BUCKETS_CACHE = await r.json();
        }
        const lg = ODDS_BUCKETS_CACHE && ODDS_BUCKETS_CACHE[leagueKey];
        if (!lg) { box.innerHTML = ""; return; }
        const mkRows = (arr) => (arr || []).filter(b => b.n >= 5).map(b => {
          const cls = b.tag.includes("꿀") ? "grade-WIN" : (b.tag.includes("거품") ? "grade-LOSS" : "");
          return `<tr><td><b>${b.bucket}</b></td><td>${b.n}G</td><td><b>${(b.actual_win_rate*100).toFixed(1)}%</b></td><td class="${cls}">${fmtSign(b.bias_pp)}%p (${b.tag})</td></tr>`;
        }).join("");
        box.innerHTML = `
          <div class="card">
            <h3 style="margin-bottom:8px;">📊 [${lg.label}] 배당 구간별 실측 승률 (${lg.total_games}G)</h3>
            <div style="font-size:0.74rem;color:var(--muted);margin-bottom:8px;">홈팀 공정배당 기준 실측 승률 (프로토 ≈ 공정배당 × 0.87)</div>
            <table><thead><tr><th>공정배당 구간</th><th>표본</th><th>실측 승률</th><th>기대대비 편차</th></tr></thead><tbody>${mkRows(lg.home_buckets)}</tbody></table>
          </div>`;
      } catch (_) { box.innerHTML = ""; }
    }

    function renderModel(data) {
      const m = data.backtest_metrics || {};
      const qm = data.quarter_backtest_metrics || {};
      const qs = (data.accuracy_summary && data.accuracy_summary.quarters) || {};
      const wrap = document.getElementById("model-info");
      if (!m.win_model) {
        wrap.innerHTML = `<div class="empty">백테스트 지표가 아직 없습니다.</div>`;
        return;
      }
      const qOrder = [["q1","1Q"],["q2","2Q"],["first_half","전반(1H)"],["q3","3Q"],["q4","4Q"],["second_half","후반(2H)"]];
      let qHtml = "";
      if (qm.periods) {
        qHtml = `<div class="card"><h3 style="margin-bottom:10px;">⏱️ 전용 쿼터 AI 모델 성능 (7,013경기 학습 · ${qm.val_games}경기 검증)</h3>
          <table><thead><tr><th>구간</th><th>백테스트 승패</th><th>고신뢰</th><th>총점 MAE</th><th>실전 누적</th></tr></thead><tbody>
          ${qOrder.map(([k, lbl]) => {
            const p = qm.periods[k];
            const live = qs[k];
            const liveTxt = live && live.decided > 0 ? `${live.win_rate}% (${live.wins}승${live.losses}패)` : "-";
            return p ? `<tr><td><b>${lbl}</b></td><td>${(p.win_accuracy*100).toFixed(1)}%</td><td><b>${(p.high_conf_accuracy*100).toFixed(1)}%</b></td><td>${p.total_mae}점</td><td>${liveTxt}</td></tr>` : "";
          }).join("")}
          </tbody></table></div>`;
      }
      wrap.innerHTML = `
        <div class="card">
          <h3 style="margin-bottom:10px;">📈 풀게임 시계열 백테스트 결과</h3>
          <table>
            <tr><th>학습 경기 수</th><td>${m.total_games}경기 (검증 ${m.val_games}경기: ${m.val_period.start} ~ ${m.val_period.end})</td></tr>
            <tr><th>승패 예측 정확도</th><td><b>${(m.win_model.accuracy*100).toFixed(2)}%</b> (Elo 단독 기준선 ${(m.win_model.elo_baseline_accuracy*100).toFixed(2)}%)</td></tr>
            <tr><th>고신뢰(62%+) 승패 정확도</th><td><b>${(m.win_model.high_conf_accuracy*100).toFixed(2)}%</b> (전체 경기의 ${(m.win_model.high_conf_coverage*100).toFixed(1)}%)</td></tr>
            <tr><th>ROC-AUC / LogLoss</th><td>${m.win_model.roc_auc} / ${m.win_model.log_loss}</td></tr>
            <tr><th>점수 핸디캡 MAE</th><td>${m.spread_model.mae}점 (표준편차 σ=${m.spread_model.residual_sigma})</td></tr>
            <tr><th>총점(언더오버) MAE</th><td>${m.total_model.mae}점 (표준편차 σ=${m.total_model.residual_sigma})</td></tr>
          </table>
        </div>
        ${qHtml}
        <div id="odds-bucket-box"></div>
      `;
      renderOddsBuckets(currentLeague);
    }

    switchLeague("nba");
  </script>
</body>
</html>
"""


def build_dashboard(
    slate_date: str,
    today_predictions: list[dict[str, Any]],
    history: list[dict[str, Any]],
    accuracy_summary: dict[str, Any],
) -> None:
    """Write mobile-first GitHub Pages static dashboard into docs/."""
    metrics_path = MODELS_DIR / "metrics.json"
    backtest_metrics: dict[str, Any] = {}
    if metrics_path.exists():
        try:
            backtest_metrics = json.loads(metrics_path.read_text(encoding="utf-8"))
        except Exception:
            pass

    q_metrics_path = MODELS_DIR / "quarter_metrics.json"
    quarter_backtest_metrics: dict[str, Any] = {}
    if q_metrics_path.exists():
        try:
            quarter_backtest_metrics = json.loads(q_metrics_path.read_text(encoding="utf-8"))
        except Exception:
            pass

    payload = {
        "slate_date": slate_date,
        "updated_kst": datetime.now(KST).strftime("%Y-%m-%d %H:%M KST"),
        "today_predictions": today_predictions,
        "recent_history": history[:80],
        "accuracy_summary": accuracy_summary,
        "backtest_metrics": backtest_metrics,
        "quarter_backtest_metrics": quarter_backtest_metrics,
    }

    (DOCS_DIR / "data.json").write_text(
        json.dumps(payload, indent=2, ensure_ascii=False),
        encoding="utf-8",
    )
    (DOCS_DIR / "index.html").write_text(INDEX_HTML, encoding="utf-8")
    print(f"[DASHBOARD] Updated {DOCS_DIR / 'index.html'} and {DOCS_DIR / 'data.json'}")
