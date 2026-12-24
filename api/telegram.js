/**
 * Two-Way Interactive NBA Telegram Bot + Live In-Play Conditional Quarter Engine + Gemini AI
 * Zero external npm dependencies (Vercel Node 20+ native fetch).
 */

const DEFAULT_DATA_URL = "https://godplz.github.io/nba-ai-predictor/data.json";
const DEFAULT_PATTERNS_URL = "https://godplz.github.io/nba-ai-predictor/quarter_patterns.json";
const DEFAULT_DASHBOARD_URL = "https://godplz.github.io/nba-ai-predictor/";
const ESPN_LIVE_URL = "https://site.api.espn.com/apis/site/v2/sports/basketball/nba/scoreboard";

const TEAM_ALIASES = {
  ATL: ["atl", "hawks", "애틀랜타", "애틀", "호크스"],
  BOS: ["bos", "celtics", "보스턴", "셀틱스", "보스"],
  BKN: ["bkn", "nets", "브루클린", "브룩", "네츠"],
  CHA: ["cha", "hornets", "샬럿", "호네츠"],
  CHI: ["chi", "bulls", "시카고", "불스"],
  CLE: ["cle", "cavaliers", "cavs", "클리블랜드", "클블", "캐브스"],
  DAL: ["dal", "mavericks", "mavs", "댈러스", "매브스"],
  DEN: ["den", "nuggets", "덴버", "너겟츠", "너게츠"],
  DET: ["det", "pistons", "디트로이트", "디트", "피스톤스"],
  GSW: ["gsw", "gs", "warriors", "골든스테이트", "골스", "워리어스"],
  HOU: ["hou", "rockets", "휴스턴", "로케츠", "로켓츠"],
  IND: ["ind", "pacers", "인디애나", "인디", "페이서스"],
  LAC: ["lac", "clippers", "클리퍼스", "클립", "la클리퍼스"],
  LAL: ["lal", "lakers", "레이커스", "라커", "la레이커스"],
  MEM: ["mem", "grizzlies", "멤피스", "그리즐리스"],
  MIA: ["mia", "heat", "마이애미", "히트"],
  MIL: ["mil", "bucks", "밀워키", "벅스"],
  MIN: ["min", "timberwolves", "wolves", "미네소타", "미네", "울브스"],
  NOP: ["nop", "no", "pelicans", "뉴올리언스", "뉴올", "펠리컨스"],
  NYK: ["nyk", "ny", "knicks", "뉴욕", "닉스"],
  OKC: ["okc", "thunder", "오클라호마시티", "오클라호마", "오클", "썬더"],
  ORL: ["orl", "magic", "올랜도", "매직"],
  PHI: ["phi", "sixers", "76ers", "필라델피아", "필라", "식서스"],
  PHX: ["phx", "pho", "suns", "피닉스", "선즈", "선스"],
  POR: ["por", "blazers", "포틀랜드", "포틀", "블레이저스"],
  SAC: ["sac", "kings", "새크라멘토", "새크", "킹스"],
  SAS: ["sas", "sa", "spurs", "샌안토니오", "샌안", "스퍼스"],
  TOR: ["tor", "raptors", "토론토", "랩터스"],
  UTA: ["uta", "utah", "jazz", "유타", "재즈"],
  WAS: ["was", "wsh", "wizards", "워싱턴", "위저즈"],
};

const TEAM_KO = {
  ATL: "애틀랜타", BOS: "보스턴", BKN: "브루클린", CHA: "샬럿", CHI: "시카고",
  CLE: "클리블랜드", DAL: "댈러스", DEN: "덴버", DET: "디트로이트", GSW: "골든스테이트",
  HOU: "휴스턴", IND: "인디애나", LAC: "LA 클리퍼스", LAL: "LA 레이커스", MEM: "멤피스",
  MIA: "마이애미", MIL: "밀워키", MIN: "미네소타", NOP: "뉴올리언스", NYK: "뉴욕",
  OKC: "오클라호마시티", ORL: "올랜도", PHI: "필라델피아", PHX: "피닉스", POR: "포틀랜드",
  SAC: "새크라멘토", SAS: "샌안토니오", TOR: "토론토", UTA: "유타", WAS: "워싱턴",
};

const ESPN_NORM = { GS: "GSW", NO: "NOP", NY: "NYK", SA: "SAS", UTAH: "UTA", WSH: "WAS", PHO: "PHX" };

function normAbbr(a) {
  const u = String(a || "").trim().toUpperCase();
  return ESPN_NORM[u] || u;
}

function teamKo(a) {
  const n = normAbbr(a);
  return TEAM_KO[n] || n;
}

function escHtml(s) {
  return String(s ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

function fmtSign(v) {
  if (v === null || v === undefined) return "-";
  const n = Number(v);
  return n > 0 ? `+${n.toFixed(1)}` : n.toFixed(1);
}

function fmtPct(v) {
  if (v === null || v === undefined) return "-";
  return `${(Number(v) * 100).toFixed(1)}%`;
}

function tierBadge(t) {
  if (t === "A") return "🔥A";
  if (t === "B") return "✅B";
  return "⚪C";
}

async function tgCall(token, method, payload) {
  const resp = await fetch(`https://api.telegram.org/bot${token}/${method}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  return resp.json();
}

async function sendMsg(token, chatId, text, replyMarkup = null, parseMode = "HTML") {
  const safeText = text.length > 3950 ? text.slice(0, 3920) + "\n...(이하 생략)" : text;
  const body = { chat_id: chatId, text: safeText, disable_web_page_preview: true };
  if (parseMode) body.parse_mode = parseMode;
  if (replyMarkup) body.reply_markup = replyMarkup;
  const res = await tgCall(token, "sendMessage", body);
  if (!res.ok && parseMode) {
    delete body.parse_mode;
    return tgCall(token, "sendMessage", body);
  }
  return res;
}

async function loadNbaData() {
  const baseUrl = (process.env.DATA_URL || DEFAULT_DATA_URL).trim();
  const sep = baseUrl.includes("?") ? "&" : "?";
  const bust = Math.floor(Date.now() / 60000);
  const resp = await fetch(`${baseUrl}${sep}t=${bust}`, { cache: "no-store" });
  if (!resp.ok) throw new Error(`Failed loading data.json (${resp.status})`);
  return resp.json();
}

async function loadQuarterPatterns() {
  const baseUrl = (process.env.PATTERNS_URL || DEFAULT_PATTERNS_URL).trim();
  const bust = Math.floor(Date.now() / 300000);
  try {
    const resp = await fetch(`${baseUrl}?t=${bust}`, { cache: "no-store" });
    if (!resp.ok) return null;
    return resp.json();
  } catch (_) {
    return null;
  }
}

async function fetchLiveScoreboard() {
  try {
    const resp = await fetch(ESPN_LIVE_URL, { cache: "no-store" });
    if (!resp.ok) return [];
    const data = await resp.json();
    const out = [];
    for (const ev of data.events || []) {
      const comp = (ev.competitions || [{}])[0];
      const comps = comp.competitors || [];
      const home = comps.find((c) => c.homeAway === "home");
      const away = comps.find((c) => c.homeAway === "away");
      if (!home || !away) continue;

      const hAbbr = normAbbr(home.team?.abbreviation);
      const aAbbr = normAbbr(away.team?.abbreviation);
      const st = comp.status || {};
      const state = st.type?.state || "pre"; // pre, in, post
      const period = Number(st.period || 0);
      const clock = st.displayClock || "";
      const detail = st.type?.shortDetail || st.type?.detail || "";
      const isHalftime = /halftime/i.test(detail) || st.type?.name === "STATUS_HALFTIME";

      const hQ = (home.linescores || []).map((x) => Number(x.value || 0));
      const aQ = (away.linescores || []).map((x) => Number(x.value || 0));

      out.push({
        id: String(ev.id || ""),
        home_team: hAbbr,
        away_team: aAbbr,
        home_ko: teamKo(hAbbr),
        away_ko: teamKo(aAbbr),
        state,
        period,
        clock,
        detail,
        is_halftime: isHalftime,
        home_score: Number(home.score || 0),
        away_score: Number(away.score || 0),
        home_q: hQ,
        away_q: aQ,
      });
    }
    return out;
  } catch (_) {
    return [];
  }
}

function matchBucket(buckets, val) {
  if (!Array.isArray(buckets)) return null;
  for (const b of buckets) {
    const okLo = b.min === null || b.min === undefined || val >= b.min;
    const okHi = b.max === null || b.max === undefined || val <= b.max;
    if (okLo && okHi) return b;
  }
  return buckets[0] || null;
}

function findTeamCodes(text) {
  const clean = text.toLowerCase().replace(/\s+/g, "");
  const matched = new Set();
  for (const [code, aliases] of Object.entries(TEAM_ALIASES)) {
    for (const alias of aliases) {
      if (clean.includes(alias)) {
        matched.add(code);
        break;
      }
    }
  }
  return matched;
}

function findMatchingGames(text, games) {
  const matchedCodes = findTeamCodes(text);
  if (!matchedCodes.size) return [];
  const scored = [];
  for (let i = 0; i < games.length; i++) {
    const g = games[i];
    let hits = 0;
    if (matchedCodes.has(g.home_team)) hits++;
    if (matchedCodes.has(g.away_team)) hits++;
    if (hits > 0) scored.push({ idx: i, game: g, hits });
  }
  scored.sort((a, b) => b.hits - a.hits);
  return scored;
}

function buildMainMenuKeyboard() {
  const dashUrl = (process.env.DASHBOARD_URL || DEFAULT_DASHBOARD_URL).trim();
  return {
    inline_keyboard: [
      [
        { text: "🔴 실시간 라이브 패턴", callback_data: "menu:live" },
        { text: "🏀 오늘 경기 목록", callback_data: "menu:today" },
      ],
      [
        { text: "🔥 A등급 핵심 픽", callback_data: "menu:tierA" },
        { text: "📊 누적 적중률", callback_data: "menu:stats" },
      ],
      [
        { text: "🤖 AI 질문 예시", callback_data: "menu:aihelp" },
        { text: "📱 웹 대시보드", url: dashUrl },
      ],
    ],
  };
}

function buildLiveListMessage(liveGames) {
  const active = liveGames.filter((g) => g.state === "in");
  const finished = liveGames.filter((g) => g.state === "post");
  const list = active.length ? active : finished.slice(0, 8);

  if (!list.length) {
    return {
      text: "🔴 현재 진행 중이거나 방금 종료된 NBA 경기가 없습니다.\n경기 시작 후 다시 눌러보시거나, 궁금한 가상 상황(예: <code>1쿼 70점 나고 애틀이 8점 졌으면 2쿼 어때?</code>)을 바로 질문해 보세요!",
      markup: buildMainMenuKeyboard(),
    };
  }

  const rows = [];
  for (const g of list) {
    const icon = g.state === "in" ? "🔴" : "✅";
    const lbl = `${icon} ${g.away_ko} ${g.away_score} - ${g.home_score} ${g.home_ko} (${g.detail})`;
    rows.push([{ text: lbl, callback_data: `live:${g.away_team}@${g.home_team}` }]);
  }
  rows.push([
    { text: "🔄 스코어 새로고침", callback_data: "menu:live" },
    { text: "🏀 사전 예측 목록", callback_data: "menu:today" },
  ]);

  const title = active.length
    ? `🔴 <b>실시간 진행 중 NBA 경기 (${active.length}경기)</b>\n경기를 누르면 <b>직전 쿼터 실제 점수 기반 다음 쿼터(7,013경기 실증) 언더오버·사이드 패턴</b>을 바로 분석합니다!`
    : `✅ <b>방금 종료된 경기 목록</b> (진행 중 경기 없음)`;
  return { text: title, markup: { inline_keyboard: rows } };
}

function formatLiveAnalysis(lg, preGame, patterns) {
  const h = lg.home_team;
  const a = lg.away_team;
  const hKo = lg.home_ko;
  const aKo = lg.away_ko;
  const base = patterns?.baselines || {};
  const totalSample = base.total_games || 7013;

  const lines = [
    `🔴 <b>[실시간 라이브] ${aKo}(${a}) ${lg.away_score} - ${lg.home_score} ${hKo}(${h})</b>`,
    `⏱️ 현재 상태: <b>${escHtml(lg.detail)}</b>`,
  ];

  // Quarter-by-quarter scoreboard so far
  if (lg.home_q.length) {
    const qParts = lg.home_q.map((hv, idx) => {
      const av = lg.away_q[idx] ?? 0;
      const qNum = idx + 1;
      const tot = hv + av;
      const mark = qNum === lg.period && lg.state === "in" && !lg.is_halftime ? "(진행)" : "";
      return `${qNum}Q${mark}: ${aKo} ${av}-${hv} ${hKo} (합 ${tot})`;
    });
    lines.push(`\n📋 <b>쿼터별 스코어</b>\n` + qParts.map((s) => `• ${s}`).join("\n"));
  }

  // Determine which completed period -> next target quarter to analyze
  let analyzed = false;
  if (patterns && lg.home_q.length >= 1) {
    const q1H = lg.home_q[0] ?? 0;
    const q1A = lg.away_q[0] ?? 0;
    const q1Tot = q1H + q1A;
    const q1Mgn = q1H - q1A;

    const q2H = lg.home_q[1] ?? 0;
    const q2A = lg.away_q[1] ?? 0;
    const h1H = q1H + q2H;
    const h1A = q1A + q2A;
    const h1Tot = h1H + h1A;
    const h1Mgn = h1H - h1A;

    const q3H = lg.home_q[2] ?? 0;
    const q3A = lg.away_q[2] ?? 0;
    const q3Tot = q3H + q3A;
    const cum3Mgn = h1Mgn + (q3H - q3A);

    // Case 1: In 2Q (or end of 1Q) -> 1Q -> 2Q conditional analysis
    if ((lg.period === 2 && !lg.is_halftime) || (lg.period === 1 && (lg.clock === "0.0" || lg.clock === "0:00" || /end/i.test(lg.detail)))) {
      analyzed = true;
      const tb = matchBucket(patterns.q1_to_q2?.by_total, q1Tot);
      const mb = matchBucket(patterns.q1_to_q2?.by_margin, q1Mgn);
      const preQ2 = preGame?.quarters?.q2;
      const blendTot = preQ2 && tb ? (0.55 * preQ2.total + 0.45 * tb.avg_next_total).toFixed(1) : tb?.avg_next_total;
      const leaderTxt = q1Mgn > 0 ? `${hKo} +${q1Mgn}` : q1Mgn < 0 ? `${aKo} +${Math.abs(q1Mgn)}` : "동점";

      lines.push(`\n📈 <b>[1Q → 2Q 조건부 실증 패턴]</b> (역대 ${totalSample.toLocaleString()}경기 기준)`);
      if (tb) {
        const ouLean = tb.delta_vs_league >= 0.6 ? "리그평균 대비 <b>오버 경향</b> (단, 1Q보단 하락)" : tb.delta_vs_league <= -0.6 ? "리그평균 대비 <b>언더 경향</b>" : "중립 구간";
        lines.push(
          `• <b>1Q 총점 ${q1Tot}점 구간 [${tb.label}]</b> (표본 ${tb.games}G)\n` +
            `  → 역대 2Q 평균 <b>${tb.avg_next_total}점</b> (리그평균 ${base.avg_q2_total} 대비 ${fmtSign(tb.delta_vs_league)})\n` +
            `  → 1Q보다 식을 확률 <b>${tb.drop_below_prev_pct}%</b> | 리그평균 오버 <b>${tb.over_league_avg_pct}%</b>\n` +
            `  → <b>2Q 예상 총점(모델+실증): 약 ${blendTot}점</b> (${ouLean})`
        );
      }
      if (mb) {
        const sidePick = mb.home_win_next_pct >= mb.away_win_next_pct ? `${hKo} (${mb.home_win_next_pct}%)` : `${aKo} (${mb.away_win_next_pct}%)`;
        lines.push(
          `• <b>1Q 점수차 ${leaderTxt} 구간 [${mb.label}]</b> (표본 ${mb.games}G)\n` +
            `  → 역대 2Q 승률: ${hKo} <b>${mb.home_win_next_pct}%</b> vs ${aKo} <b>${mb.away_win_next_pct}%</b>\n` +
            `  → 뒤진 팀 2Q 반격률 <b>${mb.trailing_bounceback_pct}%</b> | 2Q 평균마진 ${hKo} ${fmtSign(mb.avg_next_margin_home)}\n` +
            `  → <b>2Q 조건부 우세 사이드: ${sidePick}</b>`
        );
      }
      // Team-specific recent 2-season conditional quirk
      const htc = patterns.team_conditional?.[h];
      const atc = patterns.team_conditional?.[a];
      if (htc && atc && q1Mgn !== 0) {
        const hStat = q1Mgn > 0 ? htc.after_q1_lead : htc.after_q1_trail;
        const aStat = q1Mgn < 0 ? atc.after_q1_lead : atc.after_q1_trail;
        lines.push(
          `\n🧩 <b>팀별 최근 2시즌 동일 상황(2Q 성향)</b>\n` +
            `• ${hKo} (1Q ${q1Mgn > 0 ? "리드" : "열세"} 시 ${hStat.games}G): 2Q 승률 ${hStat.win_pct}%, 평균 ${fmtSign(hStat.avg_margin)}점 (2Q 총 ${hStat.avg_total})\n` +
            `• ${aKo} (1Q ${q1Mgn < 0 ? "리드" : "열세"} 시 ${aStat.games}G): 2Q 승률 ${aStat.win_pct}%, 평균 ${fmtSign(aStat.avg_margin)}점 (2Q 총 ${aStat.avg_total})`
        );
      }
    }
    // Case 2: Halftime or In 3Q -> 1H -> 3Q & 2H conditional analysis
    else if (lg.is_halftime || lg.period === 3) {
      analyzed = true;
      const tb3 = matchBucket(patterns.h1_to_q3?.by_total, h1Tot);
      const mb3 = matchBucket(patterns.h1_to_q3?.by_margin, h1Mgn);
      const tb2h = matchBucket(patterns.h1_to_h2?.by_total, h1Tot);
      const leaderTxt = h1Mgn > 0 ? `${hKo} +${h1Mgn}` : h1Mgn < 0 ? `${aKo} +${Math.abs(h1Mgn)}` : "동점";

      lines.push(`\n📈 <b>[전반(1H) → 3Q & 후반(2H) 조건부 패턴]</b> (역대 ${totalSample.toLocaleString()}경기)`);
      if (tb3 && tb2h) {
        lines.push(
          `• <b>전반 총점 ${h1Tot}점 [${tb3.label}]</b> (표본 ${tb3.games}G)\n` +
            `  → 역대 3Q 평균 <b>${tb3.avg_next_total}점</b> (리그대비 ${fmtSign(tb3.delta_vs_league)}, 오버 ${tb3.over_league_avg_pct}%)\n` +
            `  → 역대 후반(2H) 평균 <b>${tb2h.avg_next_total}점</b> (전반보다 식을 확률 ${tb2h.drop_below_prev_pct}%)`
        );
      }
      if (mb3) {
        const sidePick = mb3.home_win_next_pct >= mb3.away_win_next_pct ? `${hKo} (${mb3.home_win_next_pct}%)` : `${aKo} (${mb3.away_win_next_pct}%)`;
        lines.push(
          `• <b>전반 점수차 ${leaderTxt} [${mb3.label}]</b> (표본 ${mb3.games}G)\n` +
            `  → 3Q 승률: ${hKo} <b>${mb3.home_win_next_pct}%</b> vs ${aKo} <b>${mb3.away_win_next_pct}%</b> (반격률 ${mb3.trailing_bounceback_pct}%)\n` +
            `  → <b>3Q 조건부 우세 사이드: ${sidePick}</b>`
        );
      }
    }
    // Case 3: In 4Q -> 3Q & 3Q-Cumulative -> 4Q (Crunch vs Garbage Time!)
    else if (lg.period >= 4 && lg.home_q.length >= 3) {
      analyzed = true;
      const tb4 = matchBucket(patterns.q3_to_q4?.by_total, q3Tot);
      const mb4 = matchBucket(patterns.q3_to_q4?.by_cum_margin, cum3Mgn);
      const leaderTxt = cum3Mgn > 0 ? `${hKo} +${cum3Mgn}` : cum3Mgn < 0 ? `${aKo} +${Math.abs(cum3Mgn)}` : "동점";

      lines.push(`\n📈 <b>[3Q 누적 → 4Q 클러치/가비지 조건부 패턴]</b> (역대 ${totalSample.toLocaleString()}경기)`);
      if (tb4) {
        lines.push(
          `• <b>3Q 총점 ${q3Tot}점 [${tb4.label}]</b> (표본 ${tb4.games}G)\n` +
            `  → 역대 4Q 평균 <b>${tb4.avg_next_total}점</b> (리그대비 ${fmtSign(tb4.delta_vs_league)}, 3Q 대비 하락 ${tb4.drop_below_prev_pct}%)`
        );
      }
      if (mb4) {
        const sidePick = mb4.home_win_next_pct >= mb4.away_win_next_pct ? `${hKo} (${mb4.home_win_next_pct}%)` : `${aKo} (${mb4.away_win_next_pct}%)`;
        lines.push(
          `• <b>3Q 종료 점수차 ${leaderTxt} [${mb4.label}]</b> (표본 ${mb4.games}G)\n` +
            `  → 4Q 승률: ${hKo} <b>${mb4.home_win_next_pct}%</b> vs ${aKo} <b>${mb4.away_win_next_pct}%</b>\n` +
            `  → 뒤진 팀 4Q 반격률 <b>${mb4.trailing_bounceback_pct}%</b> (4Q 평균마진 ${hKo} ${fmtSign(mb4.avg_next_margin_home)})\n` +
            `  → <b>4Q 조건부 우세 사이드: ${sidePick}</b>`
        );
      }
    }
  }

  if (!analyzed) {
    lines.push(`\n⏳ 아직 1쿼터 진행 중입니다! 1쿼터 종료 직후(또는 2쿼터 진입 시) 눌러보시면 1Q 실제 점수 기반 2Q 실증 패턴이 바로 계산됩니다.`);
    if (preGame?.quarters) {
      const q = preGame.quarters;
      lines.push(`• 사전 AI 1Q 예상: ${aKo} ${q.q1.away} - ${q.q1.home} ${hKo} (합 ${q.q1.total})`);
      lines.push(`• 사전 AI 2Q 예상: ${aKo} ${q.q2.away} - ${q.q2.home} ${hKo} (합 ${q.q2.total})`);
    }
  }

  if (preGame) {
    lines.push(
      `\n📌 <b>경기 전 AI 기준선 참고</b>: 예상 ${aKo} ${Math.round(preGame.pred_away_score)}-${Math.round(preGame.pred_home_score)} ${hKo} (총 ${preGame.pred_total}, 사전 기준점 ${preGame.total?.market_total_line ?? "-"})`
    );
  }

  const key = `${a}@${h}`;
  const markup = {
    inline_keyboard: [
      [
        { text: "🔄 실시간 새로고침", callback_data: `live:${key}` },
        { text: "🤖 AI 라이브 심층분석", callback_data: `liveai:${key}` },
      ],
      [
        { text: "🔴 다른 라이브 경기", callback_data: "menu:live" },
        { text: "🏀 전체 사전 예측", callback_data: "menu:today" },
      ],
    ],
  };
  return { text: lines.join("\n"), markup };
}

function buildGameListMessage(data) {
  const games = data.today_predictions || [];
  if (!games.length) {
    return { text: "오늘은 예정된 NBA 경기가 없습니다.", markup: buildMainMenuKeyboard() };
  }
  const rows = [];
  for (let i = 0; i < games.length; i++) {
    const g = games[i];
    const timeShort = (g.tipoff_kst || "").replace(" KST", "").slice(-5);
    const label = `${g.away_ko} @ ${g.home_ko} (${timeShort || g.us_date.slice(5)})`;
    rows.push([{ text: label, callback_data: `game:${i}` }]);
  }
  rows.push([
    { text: "🔴 실시간 라이브", callback_data: "menu:live" },
    { text: "🔥 A등급 픽", callback_data: "menu:tierA" },
  ]);
  return {
    text:
      `🏀 <b>오늘의 NBA 경기 목록</b> (${data.slate_date}, ${games.length}경기)\n` +
      `원하는 경기를 터치하면 <b>상세 분석 · 1~4쿼터 예상 · AI 심층 분석</b>을 바로 볼 수 있습니다!`,
    markup: { inline_keyboard: rows },
  };
}

function formatGameDetail(g, idx) {
  const ml = g.moneyline || {};
  const sp = g.spread || {};
  const tot = g.total || {};
  const ctx = g.context || {};
  const q = g.quarters;
  const ds = g.deep_stats;

  const lines = [
    `🏀 <b>${g.away_ko}(${g.away_team}) @ ${g.home_ko}(${g.home_team})</b>`,
    `🕒 ${g.tipoff_kst || g.us_date} | 라인: ${escHtml(g.odds_source || "-")}`,
    `📈 전력: ${g.away_ko} ${g.away_record || ""} (Elo ${g.elo_away}) vs ${g.home_ko} ${g.home_record || ""} (Elo ${g.elo_home})`,
    `\n🎯 <b>AI 예상 스코어: ${g.away_ko} ${Math.round(g.pred_away_score)} - ${Math.round(g.pred_home_score)} ${g.home_ko}</b> (총점 ${g.pred_total})`,
    `• 승패: <b>${ml.pick_ko} 승</b> (${tierBadge(ml.tier)}, ${fmtPct(ml.pick_prob)}${ml.edge_pct != null ? `, 엣지 ${fmtSign(ml.edge_pct)}%` : ""})`,
  ];

  if (sp.pick_ko && sp.market_home_spread != null) {
    lines.push(
      `• 핸디: <b>${sp.pick_ko} ${fmtSign(sp.pick_line)}</b> (${tierBadge(sp.tier)}, 커버 ${fmtPct(sp.cover_prob)}, 엣지 ${sp.edge_pts}점)`
    );
  } else {
    lines.push(`• 핸디: 예상 마진 ${g.home_ko} ${fmtSign(sp.pred_home_margin)}`);
  }

  if (tot.pick && tot.market_total_line != null) {
    const dir = tot.pick === "OVER" ? "오버" : "언더";
    lines.push(
      `• 언오버: <b>${dir} ${tot.market_total_line}</b> (${tierBadge(tot.tier)}, 예상 ${tot.pred_total}, 확률 ${fmtPct(tot.hit_prob)})`
    );
  } else {
    lines.push(`• 언오버: 예상 총점 ${tot.pred_total}`);
  }

  if (q) {
    lines.push(
      `\n⏱️ <b>쿼터 요약</b>: 1Q <b>${q.q1.pick_ko}</b> (${q.q1.away}-${q.q1.home}) | 전반(1H) <b>${q.first_half.pick_ko}</b> (${q.first_half.away}-${q.first_half.home}, 총 ${q.first_half.total})`
    );
  }

  if (ds && ds.reasons && ds.reasons.length) {
    lines.push(`\n💡 <b>핵심 근거</b>`);
    for (const r of ds.reasons) lines.push(`• ${escHtml(r)}`);
  }

  if (ds && ds.team_compare) {
    const a = ds.team_compare.away;
    const h = ds.team_compare.home;
    lines.push(
      `\n📊 <b>최근 10경기 지표 (예상 페이스 ${ctx.exp_pace})</b>\n` +
        `• ${g.away_ko}: ORtg ${a.ortg_10} / DRtg ${a.drtg_10} / Net ${fmtSign(a.netrtg_10)} / eFG ${a.efg_pct_10}%\n` +
        `• ${g.home_ko}: ORtg ${h.ortg_10} / DRtg ${h.drtg_10} / Net ${fmtSign(h.netrtg_10)} / eFG ${h.efg_pct_10}%`
    );
  }

  if (ds && (ds.away_last5 || ds.home_last5)) {
    const f5 = (arr) => (arr || []).map((x) => `${x.wl}(${x.opp})`).join(" ");
    lines.push(
      `\n🔥 <b>최근 5경기</b>\n• ${g.away_ko}: ${f5(ds.away_last5)}\n• ${g.home_ko}: ${f5(ds.home_last5)}`
    );
  }

  const aOut = (g.injuries && g.injuries.away_key_out) || [];
  const hOut = (g.injuries && g.injuries.home_key_out) || [];
  if (aOut.length || hOut.length) {
    lines.push(`\n🏥 <b>주요 부상자</b>`);
    if (aOut.length) {
      lines.push(`• ${g.away_ko}: ` + aOut.slice(0, 3).map((p) => `${escHtml(p.name)}(${escHtml(p.status)})`).join(", "));
    }
    if (hOut.length) {
      lines.push(`• ${g.home_ko}: ` + hOut.slice(0, 3).map((p) => `${escHtml(p.name)}(${escHtml(p.status)})`).join(", "));
    }
  }

  const markup = {
    inline_keyboard: [
      [
        { text: "🔴 실시간 라이브 체크", callback_data: `live:${g.away_team}@${g.home_team}` },
        { text: "⏱️ 1~4쿼터 상세", callback_data: `quarter:${idx}` },
      ],
      [
        { text: "🤖 AI 심층 분석", callback_data: `ai:${idx}` },
        { text: "⬅️ 전체 경기 목록", callback_data: "menu:today" },
      ],
    ],
  };
  return { text: lines.join("\n"), markup };
}

function formatQuarterDetail(g, idx) {
  const q = g.quarters;
  if (!q) {
    return {
      text: `${g.away_ko} @ ${g.home_ko} 경기의 쿼터 데이터가 아직 생성되지 않았습니다.`,
      markup: { inline_keyboard: [[{ text: "⬅️ 경기 상세로", callback_data: `game:${idx}` }]] },
    };
  }
  const ap = q.away_profile || {};
  const hp = q.home_profile || {};

  const lines = [
    `⏱️ <b>${g.away_ko} @ ${g.home_ko} 쿼터별 AI 예측</b>`,
    `🕒 ${g.tipoff_kst || g.us_date}`,
    `\n<b>[쿼터별 예상 스코어 (원정 : 홈 | 합계)]</b>`,
    `• <b>1Q</b>: ${g.away_ko} ${q.q1.away} - ${q.q1.home} ${g.home_ko} (총 ${q.q1.total}) → <b>${q.q1.pick_ko}</b> ${fmtPct(q.q1.pick_prob)}`,
    `• <b>2Q</b>: ${g.away_ko} ${q.q2.away} - ${q.q2.home} ${g.home_ko} (총 ${q.q2.total}) → <b>${q.q2.pick_ko}</b> ${fmtPct(q.q2.pick_prob)}`,
    `• <b>전반(1H)</b>: ${g.away_ko} <b>${q.first_half.away} - ${q.first_half.home}</b> ${g.home_ko} (총 <b>${q.first_half.total}</b>) → <b>${q.first_half.pick_ko}</b> ${fmtPct(q.first_half.pick_prob)}`,
    `• <b>3Q</b>: ${g.away_ko} ${q.q3.away} - ${q.q3.home} ${g.home_ko} (총 ${q.q3.total}) → <b>${q.q3.pick_ko}</b> ${fmtPct(q.q3.pick_prob)}`,
    `• <b>4Q</b>: ${g.away_ko} ${q.q4.away} - ${q.q4.home} ${g.home_ko} (총 ${q.q4.total}) → <b>${q.q4.pick_ko}</b> ${fmtPct(q.q4.pick_prob)}`,
    `• <b>후반(2H)</b>: ${g.away_ko} <b>${q.second_half.away} - ${q.second_half.home}</b> ${g.home_ko} (총 <b>${q.second_half.total}</b>) → <b>${q.second_half.pick_ko}</b> ${fmtPct(q.second_half.pick_prob)}`,
    `\n📊 <b>팀별 최근 실제 쿼터 평균 (득점 / 마진)</b>`,
    `• ${g.away_ko} (${ap.games || 0}G): 1Q ${ap.avg_for?.[0]}(${fmtSign(ap.avg_margin?.[0])}) | 2Q ${ap.avg_for?.[1]}(${fmtSign(ap.avg_margin?.[1])}) | 3Q ${ap.avg_for?.[2]}(${fmtSign(ap.avg_margin?.[2])}) | 4Q ${ap.avg_for?.[3]}(${fmtSign(ap.avg_margin?.[3])})`,
    `• ${g.home_ko} (${hp.games || 0}G): 1Q ${hp.avg_for?.[0]}(${fmtSign(hp.avg_margin?.[0])}) | 2Q ${hp.avg_for?.[1]}(${fmtSign(hp.avg_margin?.[1])}) | 3Q ${hp.avg_for?.[2]}(${fmtSign(hp.avg_margin?.[2])}) | 4Q ${hp.avg_for?.[3]}(${fmtSign(hp.avg_margin?.[3])})`,
  ];

  const markup = {
    inline_keyboard: [
      [
        { text: "🔴 실시간 라이브 패턴", callback_data: `live:${g.away_team}@${g.home_team}` },
        { text: "🤖 AI 쿼터·흐름 분석", callback_data: `ai:${idx}` },
      ],
      [{ text: "⬅️ 전체 경기 목록", callback_data: "menu:today" }],
    ],
  };
  return { text: lines.join("\n"), markup };
}

function formatTierA(data) {
  const games = data.today_predictions || [];
  const mlList = [], spList = [], totList = [];
  for (const g of games) {
    const m = `${g.away_ko}@${g.home_ko}`;
    if (g.moneyline?.tier === "A") {
      mlList.push(`• <b>${g.moneyline.pick_ko} 승</b> (${fmtPct(g.moneyline.pick_prob)}) — ${m}`);
    }
    if (g.spread?.tier === "A" && g.spread.pick_ko) {
      spList.push(`• <b>${g.spread.pick_ko} ${fmtSign(g.spread.pick_line)}</b> (커버 ${fmtPct(g.spread.cover_prob)}, 엣지 ${g.spread.edge_pts}점) — ${m}`);
    }
    if (g.total?.tier === "A" && g.total.pick) {
      const d = g.total.pick === "OVER" ? "오버" : "언더";
      totList.push(`• <b>${d} ${g.total.market_total_line}</b> (예상 ${g.total.pred_total}, 확률 ${fmtPct(g.total.hit_prob)}) — ${m}`);
    }
  }
  const lines = [`🔥 <b>오늘의 A등급 핵심 추천 픽 (${data.slate_date})</b>`];
  lines.push("\n<b>[승패]</b>\n" + (mlList.length ? mlList.join("\n") : "• 해당 없음"));
  lines.push("\n<b>[점수 핸디캡]</b>\n" + (spList.length ? spList.join("\n") : "• 해당 없음"));
  lines.push("\n<b>[오버 / 언더]</b>\n" + (totList.length ? totList.join("\n") : "• 해당 없음"));
  return { text: lines.join("\n"), markup: buildMainMenuKeyboard() };
}

function formatStats(data) {
  const s = data.accuracy_summary || {};
  const m = data.backtest_metrics || {};
  const lines = [`📊 <b>실전 누적 적중률 & 백테스트 성능</b>`];
  if ((s.total_graded_games || 0) > 0) {
    lines.push(
      `\n🏆 <b>실전 채점 (${s.total_graded_games}경기)</b>\n` +
        `• 승패: <b>${s.moneyline.win_rate ?? "-"}%</b> (${s.moneyline.wins}승 ${s.moneyline.losses}패)\n` +
        `• 핸디캡: <b>${s.spread.win_rate ?? "-"}%</b> (${s.spread.wins}승 ${s.spread.losses}패 ${s.spread.pushes}적특)\n` +
        `• 언오버: <b>${s.total.win_rate ?? "-"}%</b> (${s.total.wins}승 ${s.total.losses}패 ${s.total.pushes}적특)`
    );
  } else {
    lines.push("\n🏆 실전 누적 채점은 오늘 경기 종료 다음 날 아침부터 자동으로 쌓입니다.");
  }
  if (m.win_model) {
    lines.push(
      `\n📈 <b>과거 시계열 백테스트 (${m.val_games}경기 검증)</b>\n` +
        `• 전체 승패 정확도: <b>${(m.win_model.accuracy * 100).toFixed(2)}%</b>\n` +
        `• 고신뢰(62%+) 승패: <b>${(m.win_model.high_conf_accuracy * 100).toFixed(2)}%</b>\n` +
        `• 핸디캡 MAE: ${m.spread_model.mae}점 | 총점 MAE: ${m.total_model.mae}점`
    );
  }
  return { text: lines.join("\n"), markup: buildMainMenuKeyboard() };
}

async function askGeminiAnalyst(userQuestion, data, focusGame = null, liveGames = null, patterns = null) {
  const apiKey = (process.env.GEMINI_API_KEY || "").trim();
  if (!apiKey) {
    return (
      "🤖 자유 질문 AI 분석을 쓰려면 <b>GEMINI_API_KEY</b> 설정이 필요합니다.\n" +
      "*(API 키 없이도 🔴 실시간 라이브 / 🏀 오늘 경기 버튼으로 모든 수치 분석이 가능합니다!)*"
    );
  }

  const games = focusGame ? [focusGame] : (data.today_predictions || []);
  const compactContext = {
    slate_date: data.slate_date,
    live_scoreboard: (liveGames || []).map((l) => ({
      matchup: `${l.away_ko}(${l.away_team}) @ ${l.home_ko}(${l.home_team})`,
      state: l.state,
      detail: l.detail,
      score: { away: l.away_score, home: l.home_score },
      quarters_so_far: { away: l.away_q, home: l.home_q },
    })),
    historical_quarter_patterns_7013g: patterns
      ? {
          baselines: patterns.baselines,
          q1_to_q2: patterns.q1_to_q2,
          h1_to_q3: patterns.h1_to_q3,
          h1_to_h2: patterns.h1_to_h2,
          q3_to_q4: patterns.q3_to_q4,
        }
      : null,
    pre_game_models: games.map((g) => ({
      matchup: `${g.away_ko}(${g.away_team}) @ ${g.home_ko}(${g.home_team})`,
      tipoff_kst: g.tipoff_kst,
      pred_score: { away: g.pred_away_score, home: g.pred_home_score, total: g.pred_total, margin_home: g.pred_margin_home },
      moneyline: g.moneyline,
      spread: g.spread,
      total: g.total,
      quarters: g.quarters,
      context: g.context,
      injuries: { away: g.injuries?.away_key_out?.slice(0, 3), home: g.injuries?.home_key_out?.slice(0, 3) },
      deep_stats: g.deep_stats ? { reasons: g.deep_stats.reasons, team_compare: g.deep_stats.team_compare } : null,
    })),
  };

  if (focusGame && patterns?.team_conditional) {
    compactContext.focus_team_conditional = {
      away: patterns.team_conditional[focusGame.away_team],
      home: patterns.team_conditional[focusGame.home_team],
    };
  }

  const systemPrompt =
    "당신은 NBA 정량 데이터 & 실시간 라이브 쿼터 전문 분석가입니다. 반드시 아래 JSON 데이터(실시간 ESPN 라이브 스코어, 역대 7,013경기 조건부 쿼터 전이 통계, 오늘 AI 사전 예측 모델)의 실제 수치만 근거로 한국어로 간결하고 직관적으로 답하세요. " +
    "없는 통계를 지어내지 마세요. 사용자가 라이브 상황(예: 1Q에 70점 이상 났을 때 2Q 언더오버/사이드, 3Q 가비지타임 4Q 등)을 물으면 반드시 7,013경기 실증 표본 수·평균 총점·하락확률·반격승률과 해당 팀 고유 성향을 구체적으로 인용해 명확한 결론(추천 사이드 + 언더/오버 기준점 가이드)을 제시하세요. " +
    "이모지와 줄바꿈을 활용해 모바일에서 읽기 좋게 950자 이내로 답하세요.";

  const models = ["gemini-3.5-flash-lite", "gemini-flash-lite-latest", "gemini-3.1-flash-lite"];
  for (const model of models) {
    try {
      const url = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${encodeURIComponent(apiKey)}`;
      const resp = await fetch(url, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          systemInstruction: { parts: [{ text: systemPrompt }] },
          contents: [
            {
              role: "user",
              parts: [
                {
                  text: `[실시간 라이브 + 7,013경기 쿼터 패턴 + 오늘 AI 모델 데이터]\n${JSON.stringify(compactContext)}\n\n[사용자 질문]\n${userQuestion}`,
                },
              ],
            },
          ],
          generationConfig: { temperature: 0.35, maxOutputTokens: 950 },
        }),
      });
      if (!resp.ok) continue;
      const json = await resp.json();
      const answer = json?.candidates?.[0]?.content?.parts?.[0]?.text;
      if (answer) return `🤖 <b>NBA AI 실시간 · 정량 분석</b>\n\n${escHtml(answer.trim())}`;
    } catch (_) {
      continue;
    }
  }
  return "⚠️ AI 분석 서버 응답이 일시적으로 지연되었습니다. 잠시 후 다시 질문해 주세요.";
}

module.exports = async function handler(req, res) {
  if (req.method === "GET") {
    return res.status(200).json({ ok: true, service: "NBA AI Two-Way + Live Quarter Bot" });
  }
  if (req.method !== "POST") {
    return res.status(405).json({ ok: false, error: "Method Not Allowed" });
  }

  const token = (process.env.TELEGRAM_BOT_TOKEN || "").trim();
  const allowedChatId = (process.env.TELEGRAM_CHAT_ID || "").trim();
  if (!token) return res.status(500).json({ ok: false, error: "TELEGRAM_BOT_TOKEN missing" });

  try {
    const update = typeof req.body === "string" ? JSON.parse(req.body) : req.body || {};

    // 1) Inline Button Callbacks
    if (update.callback_query) {
      const cb = update.callback_query;
      const chatId = String(cb.message?.chat?.id || "");
      const cbData = String(cb.data || "");

      await tgCall(token, "answerCallbackQuery", { callback_query_id: cb.id });
      if (allowedChatId && chatId !== allowedChatId) return res.status(200).json({ ok: true });

      if (cbData === "menu:live") {
        const liveGames = await fetchLiveScoreboard();
        const out = buildLiveListMessage(liveGames);
        await sendMsg(token, chatId, out.text, out.markup);
        return res.status(200).json({ ok: true });
      }

      if (cbData.startsWith("live:") || cbData.startsWith("liveai:")) {
        const isAi = cbData.startsWith("liveai:");
        const pair = cbData.split(":")[1] || "";
        const [aCode, hCode] = pair.split("@");
        const [liveGames, data, patterns] = await Promise.all([
          fetchLiveScoreboard(),
          loadNbaData(),
          loadQuarterPatterns(),
        ]);
        const lg = liveGames.find((x) => x.away_team === aCode && x.home_team === hCode);
        const preGame = (data.today_predictions || []).find((x) => x.away_team === aCode && x.home_team === hCode);

        if (!lg) {
          await sendMsg(token, chatId, "해당 경기의 실시간 스코어를 찾을 수 없습니다.", buildMainMenuKeyboard());
          return res.status(200).json({ ok: true });
        }

        if (!isAi) {
          const out = formatLiveAnalysis(lg, preGame, patterns);
          await sendMsg(token, chatId, out.text, out.markup);
        } else {
          await tgCall(token, "sendChatAction", { chat_id: chatId, action: "typing" });
          const prompt = `지금 실시간 진행 중인 ${lg.away_ko} @ ${lg.home_ko} 경기(현재 ${lg.detail}, 점수 ${lg.away_ko} ${lg.away_score}-${lg.home_score} ${lg.home_ko})의 직전 쿼터 점수를 바탕으로, 7,013경기 조건부 실증 통계를 적용해 다음 쿼터 언더/오버 경향과 유리한 사이드, 주의할 변수를 분석해줘.`;
          const aiText = await askGeminiAnalyst(prompt, data, preGame || null, [lg], patterns);
          await sendMsg(token, chatId, aiText, {
            inline_keyboard: [
              [
                { text: "🔄 실시간 스코어 갱신", callback_data: `live:${pair}` },
                { text: "🔴 라이브 목록", callback_data: "menu:live" },
              ],
            ],
          });
        }
        return res.status(200).json({ ok: true });
      }

      const data = await loadNbaData();
      const games = data.today_predictions || [];

      if (cbData === "menu:today") {
        const out = buildGameListMessage(data);
        await sendMsg(token, chatId, out.text, out.markup);
      } else if (cbData === "menu:tierA") {
        const out = formatTierA(data);
        await sendMsg(token, chatId, out.text, out.markup);
      } else if (cbData === "menu:stats") {
        const out = formatStats(data);
        await sendMsg(token, chatId, out.text, out.markup);
      } else if (cbData === "menu:aihelp") {
        await sendMsg(
          token,
          chatId,
          "🤖 <b>실시간 라이브 · AI 질문 예시</b>\n\n" +
            "• <code>라이브</code> 또는 🔴 버튼 → 현재 진행 중 경기별 다음 쿼터 실증 분석\n" +
            "• <code>애틀 라이브</code> / <code>애틀 2쿼</code> → 1Q 실제 점수 기반 2Q 언오버·사이드 분석\n" +
            "• <code>1쿼 70점 나고 홈이 8점 졌으면 2쿼 보통 어디 떠?</code>\n" +
            "• <code>지금 진행중인 경기 중 다음 쿼터 언더 각 제일 좋은 경기 뽑아줘</code>\n" +
            "• <code>보스턴 쿼터</code> → 경기 전 1Q~4Q & 전반(1H) 예상표",
          buildMainMenuKeyboard()
        );
      } else if (cbData.startsWith("game:")) {
        const idx = parseInt(cbData.split(":")[1], 10);
        if (games[idx]) {
          const out = formatGameDetail(games[idx], idx);
          await sendMsg(token, chatId, out.text, out.markup);
        }
      } else if (cbData.startsWith("quarter:")) {
        const idx = parseInt(cbData.split(":")[1], 10);
        if (games[idx]) {
          const out = formatQuarterDetail(games[idx], idx);
          await sendMsg(token, chatId, out.text, out.markup);
        }
      } else if (cbData.startsWith("ai:")) {
        const idx = parseInt(cbData.split(":")[1], 10);
        if (games[idx]) {
          const g = games[idx];
          await tgCall(token, "sendChatAction", { chat_id: chatId, action: "typing" });
          const [liveGames, patterns] = await Promise.all([fetchLiveScoreboard(), loadQuarterPatterns()]);
          const lg = liveGames.find((x) => x.away_team === g.away_team && x.home_team === g.home_team);
          const prompt = `${g.away_ko} @ ${g.home_ko} 경기의 승패, 핸디캡, 오버언더, 쿼터 흐름과 부상·피로 리스크를 종합해서 핵심 추천 전략을 분석해줘.`;
          const aiText = await askGeminiAnalyst(prompt, data, g, lg ? [lg] : [], patterns);
          await sendMsg(token, chatId, aiText, {
            inline_keyboard: [
              [
                { text: "🔴 실시간 라이브", callback_data: `live:${g.away_team}@${g.home_team}` },
                { text: "⏱️ 1~4쿼터 표", callback_data: `quarter:${idx}` },
              ],
              [{ text: "⬅️ 경기 목록", callback_data: "menu:today" }],
            ],
          });
        }
      }
      return res.status(200).json({ ok: true });
    }

    // 2) Text Message Handling
    const msg = update.message;
    if (!msg || !msg.text) return res.status(200).json({ ok: true });

    const chatId = String(msg.chat.id);
    if (allowedChatId && chatId !== allowedChatId) return res.status(200).json({ ok: true });

    const text = msg.text.trim();
    const low = text.toLowerCase();

    if (["/start", "/help", "/menu", "메뉴", "도움말"].includes(low)) {
      await sendMsg(
        token,
        chatId,
        "🏀 <b>NBA AI 양방향 & 실시간 라이브 분석 봇</b>\n\n" +
          "• <b>🔴 실시간 라이브 패턴</b>: 현재 진행 중인 경기의 직전 쿼터 점수로 다음 쿼터(7,013경기 실증) 언오버·사이드 즉시 분석!\n" +
          "• 팀 이름(<code>애틀 라이브</code>, <code>보스턴 쿼터</code>)이나 <b>자유 질문</b>을 보내면 Gemini AI가 실시간 스코어+실증 통계 기반으로 바로 답장합니다!",
        buildMainMenuKeyboard()
      );
      return res.status(200).json({ ok: true });
    }

    if (["/live", "/라이브", "라이브", "실시간", "진행중", "스코어"].includes(low)) {
      const liveGames = await fetchLiveScoreboard();
      const out = buildLiveListMessage(liveGames);
      await sendMsg(token, chatId, out.text, out.markup);
      return res.status(200).json({ ok: true });
    }

    const [data, liveGames, patterns] = await Promise.all([
      loadNbaData(),
      fetchLiveScoreboard(),
      loadQuarterPatterns(),
    ]);
    const games = data.today_predictions || [];

    if (["/today", "/오늘", "오늘", "경기", "경기목록", "목록"].includes(low)) {
      const out = buildGameListMessage(data);
      await sendMsg(token, chatId, out.text, out.markup);
      return res.status(200).json({ ok: true });
    }
    if (["/a", "/추천", "a등급", "추천픽", "핵심픽"].includes(low)) {
      const out = formatTierA(data);
      await sendMsg(token, chatId, out.text, out.markup);
      return res.status(200).json({ ok: true });
    }
    if (["/stats", "/적중", "/전적", "적중률", "전적"].includes(low)) {
      const out = formatStats(data);
      await sendMsg(token, chatId, out.text, out.markup);
      return res.status(200).json({ ok: true });
    }

    const matches = findMatchingGames(text, games);
    const liveMatches = findMatchingGames(text, liveGames);
    const wantsLive = /라이브|실시간|지금|현재|진행|2쿼|3쿼|4쿼|후반/i.test(text);
    const wantsQuarter = /쿼터|1q|2q|3q|4q|전반|후반|1h|2h/i.test(text);
    const isShortLookup = text.length <= 16 && !/[?？]|알려줘|분석|추천|어때|갈만|비교|왜|리스크|골라|언더|오버|사이드/i.test(text);

    // If user typed short lookup for a currently LIVE game with live/quarter intent (e.g. "애틀 라이브", "애틀 2쿼")
    if (liveMatches.length > 0 && isShortLookup && (wantsLive || liveMatches[0].game.state === "in")) {
      const lg = liveMatches[0].game;
      if (wantsLive || lg.state === "in") {
        const preGame = games.find((x) => x.away_team === lg.away_team && x.home_team === lg.home_team);
        const out = formatLiveAnalysis(lg, preGame, patterns);
        await sendMsg(token, chatId, out.text, out.markup);
        return res.status(200).json({ ok: true });
      }
    }

    if (matches.length > 0 && isShortLookup) {
      const top = matches[0];
      const out = wantsQuarter ? formatQuarterDetail(top.game, top.idx) : formatGameDetail(top.game, top.idx);
      await sendMsg(token, chatId, out.text, out.markup);
      return res.status(200).json({ ok: true });
    }

    // Free-form natural language question -> Gemini AI with live scores + 7,013-game empirical quarter patterns!
    await tgCall(token, "sendChatAction", { chat_id: chatId, action: "typing" });
    const focusGame = matches.length === 1 ? matches[0].game : null;
    const relevantLive = focusGame
      ? liveGames.filter((l) => l.away_team === focusGame.away_team && l.home_team === focusGame.home_team)
      : liveGames.filter((l) => l.state === "in");

    const aiReply = await askGeminiAnalyst(text, data, focusGame, relevantLive, patterns);
    const replyMarkup = focusGame
      ? {
          inline_keyboard: [
            [
              { text: "🔴 실시간 라이브 패턴", callback_data: `live:${focusGame.away_team}@${focusGame.home_team}` },
              { text: "⏱️ 1~4쿼터 표", callback_data: `quarter:${matches[0].idx}` },
            ],
            [{ text: "🏀 전체 경기 목록", callback_data: "menu:today" }],
          ],
        }
      : buildMainMenuKeyboard();

    await sendMsg(token, chatId, aiReply, replyMarkup);
    return res.status(200).json({ ok: true });
  } catch (err) {
    console.error("Webhook error:", err);
    return res.status(200).json({ ok: false, error: String(err) });
  }
};
