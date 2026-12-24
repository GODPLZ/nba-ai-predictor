/**
 * Two-Way Interactive NBA Telegram Bot + Gemini AI Analyst (Vercel Serverless Function)
 * Zero external npm dependencies (uses Node 20+ native fetch).
 *
 * Environment Variables (set in Vercel Project Settings -> Environment Variables):
 *   TELEGRAM_BOT_TOKEN  : Telegram Bot Token from @BotFather
 *   TELEGRAM_CHAT_ID    : Allowed user's Chat ID (security guard)
 *   GEMINI_API_KEY      : (Optional) Free Google AI Studio Gemini API key for free-form AI Q&A
 *   DATA_URL            : (Optional) Defaults to https://godplz.github.io/nba-ai-predictor/data.json
 */

const DEFAULT_DATA_URL = "https://godplz.github.io/nba-ai-predictor/data.json";
const DEFAULT_DASHBOARD_URL = "https://godplz.github.io/nba-ai-predictor/";

// Korean slang & nickname -> NBA tricode lookup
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
  GSW: ["gsw", "warriors", "골든스테이트", "골스", "워리어스"],
  HOU: ["hou", "rockets", "휴스턴", "로케츠", "로켓츠"],
  IND: ["ind", "pacers", "인디애나", "인디", "페이서스"],
  LAC: ["lac", "clippers", "클리퍼스", "클립", "la클리퍼스"],
  LAL: ["lal", "lakers", "레이커스", "라커", "la레이커스"],
  MEM: ["mem", "grizzlies", "멤피스", "그리즐리스"],
  MIA: ["mia", "heat", "마이애미", "히트"],
  MIL: ["mil", "bucks", "밀워키", "벅스"],
  MIN: ["min", "timberwolves", "wolves", "미네소타", "미네", "울브스"],
  NOP: ["nop", "pelicans", "뉴올리언스", "뉴올", "펠리컨스"],
  NYK: ["nyk", "knicks", "뉴욕", "닉스"],
  OKC: ["okc", "thunder", "오클라호마시티", "오클라호마", "오클", "썬더"],
  ORL: ["orl", "magic", "올랜도", "매직"],
  PHI: ["phi", "sixers", "76ers", "필라델피아", "필라", "식서스"],
  PHX: ["phx", "suns", "피닉스", "선즈", "선스"],
  POR: ["por", "blazers", "포틀랜드", "포틀", "블레이저스"],
  SAC: ["sac", "kings", "새크라멘토", "새크", "킹스"],
  SAS: ["sas", "spurs", "샌안토니오", "샌안", "스퍼스"],
  TOR: ["tor", "raptors", "토론토", "랩터스"],
  UTA: ["uta", "jazz", "유타", "재즈"],
  WAS: ["was", "wizards", "워싱턴", "위저즈"],
};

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
  const body = {
    chat_id: chatId,
    text: safeText,
    disable_web_page_preview: true,
  };
  if (parseMode) body.parse_mode = parseMode;
  if (replyMarkup) body.reply_markup = replyMarkup;
  const res = await tgCall(token, "sendMessage", body);
  // Fallback without HTML parse mode if formatting ever fails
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

function findMatchingGames(text, games) {
  const clean = text.toLowerCase().replace(/\s+/g, "");
  const matchedCodes = new Set();
  for (const [code, aliases] of Object.entries(TEAM_ALIASES)) {
    for (const alias of aliases) {
      if (clean.includes(alias)) {
        matchedCodes.add(code);
        break;
      }
    }
  }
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
        { text: "🏀 오늘 경기 목록", callback_data: "menu:today" },
        { text: "🔥 A등급 핵심 픽", callback_data: "menu:tierA" },
      ],
      [
        { text: "📊 누적 적중률", callback_data: "menu:stats" },
        { text: "🤖 AI 질문 예시", callback_data: "menu:aihelp" },
      ],
      [{ text: "📱 모바일 웹 대시보드 열기", url: dashUrl }],
    ],
  };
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
    { text: "🔥 A등급 픽", callback_data: "menu:tierA" },
    { text: "📊 적중률", callback_data: "menu:stats" },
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
        { text: "⏱️ 1~4쿼터 상세", callback_data: `quarter:${idx}` },
        { text: "🤖 AI 심층 분석", callback_data: `ai:${idx}` },
      ],
      [{ text: "⬅️ 전체 경기 목록", callback_data: "menu:today" }],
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
        { text: "📊 경기 전체 상세", callback_data: `game:${idx}` },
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

async function askGeminiAnalyst(userQuestion, data, focusGame = null) {
  const apiKey = (process.env.GEMINI_API_KEY || "").trim();
  if (!apiKey) {
    return (
      "🤖 자유 질문 AI 심층 분석을 쓰려면 무료 <b>GEMINI_API_KEY</b> 설정이 필요합니다.\n\n" +
      "1) https://aistudio.google.com/apikey 에서 무료 API 키 발급\n" +
      "2) Vercel 프로젝트 Settings → Environment Variables에 <code>GEMINI_API_KEY</code> 추가 후 Redeploy!\n\n" +
      "*(API 키 없이도 아래 버튼이나 팀 이름 입력으로 쿼터 예상·상세 지표는 바로 조회할 수 있습니다!)*"
    );
  }

  // Build compact grounded JSON context so Gemini cites exact live numbers
  const games = focusGame ? [focusGame] : (data.today_predictions || []);
  const compactContext = {
    slate_date: data.slate_date,
    updated_kst: data.updated_kst,
    games: games.map((g) => ({
      matchup: `${g.away_ko}(${g.away_team}) @ ${g.home_ko}(${g.home_team})`,
      tipoff_kst: g.tipoff_kst,
      records: { away: g.away_record, home: g.home_record },
      elo: { away: g.elo_away, home: g.elo_home },
      pred_score: { away: g.pred_away_score, home: g.pred_home_score, total: g.pred_total, margin_home: g.pred_margin_home },
      moneyline: g.moneyline,
      spread: g.spread,
      total: g.total,
      quarters: g.quarters,
      context: g.context,
      injuries: g.injuries,
      deep_stats: g.deep_stats,
    })),
  };

  const systemPrompt =
    "당신은 NBA 정량 데이터 분석가입니다. 반드시 아래 제공된 오늘의 실제 AI 모델 데이터(JSON)의 수치만 근거로 한국어로 간결하고 명확하게 답하세요. " +
    "없는 통계나 선수 기록을 지어내지 마세요. 사용자가 쿼터/전반/핸디/오버언더/리스크를 물어보면 구체적인 수치(예상 스코어, 1Q~4Q, 1H, 엣지, 페이스, ORtg/DRtg, 백투백, 부상자)를 인용해 핵심 3~5줄과 최종 의견을 깔끔하게 정리해 주세요. " +
    "Telegram 일반 텍스트 가독성 좋게 작성하고(마크다운 ** 대신 이모지와 줄바꿈 활용), 길이는 900자 이내로 유지하세요.";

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
                  text: `[오늘의 NBA AI 모델 데이터]\n${JSON.stringify(compactContext)}\n\n[사용자 질문]\n${userQuestion}`,
                },
              ],
            },
          ],
          generationConfig: { temperature: 0.4, maxOutputTokens: 900 },
        }),
      });
      if (!resp.ok) continue;
      const json = await resp.json();
      const answer = json?.candidates?.[0]?.content?.parts?.[0]?.text;
      if (answer) return `🤖 <b>NBA AI 심층 분석</b>\n\n${escHtml(answer.trim())}`;
    } catch (_) {
      continue;
    }
  }
  return "⚠️ AI 분석 서버 응답이 일시적으로 지연되었습니다. 잠시 후 다시 질문해 주세요.";
}

module.exports = async function handler(req, res) {
  if (req.method === "GET") {
    return res.status(200).json({ ok: true, service: "NBA AI Two-Way Telegram Bot" });
  }
  if (req.method !== "POST") {
    return res.status(405).json({ ok: false, error: "Method Not Allowed" });
  }

  const token = (process.env.TELEGRAM_BOT_TOKEN || "").trim();
  const allowedChatId = (process.env.TELEGRAM_CHAT_ID || "").trim();
  if (!token) {
    return res.status(500).json({ ok: false, error: "TELEGRAM_BOT_TOKEN missing" });
  }

  try {
    const update = typeof req.body === "string" ? JSON.parse(req.body) : req.body || {};

    // Handle inline button click (callback_query)
    if (update.callback_query) {
      const cb = update.callback_query;
      const chatId = String(cb.message?.chat?.id || "");
      const cbData = String(cb.data || "");

      await tgCall(token, "answerCallbackQuery", { callback_query_id: cb.id });
      if (allowedChatId && chatId !== allowedChatId) {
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
          "🤖 <b>이렇게 편하게 물어보세요!</b>\n\n" +
            "• <code>레이커스</code> → 경기 전체 상세 분석\n" +
            "• <code>보스턴 쿼터</code> → 1Q~4Q & 전반(1H) 예상\n" +
            "• <code>오늘 1쿼터 가장 확실한 경기 3개 골라줘</code>\n" +
            "• <code>덴버 vs 레이커스 핸디랑 언오버 리스크 분석해줘</code>\n" +
            "• <code>오늘 백투백 걸린 팀 중에 피해야 할 픽 알려줘</code>",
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
          const prompt = `${g.away_ko} @ ${g.home_ko} 경기의 승패, 핸디캡, 오버언더, 1쿼터/전반 흐름과 부상·피로 리스크를 종합해서 핵심 추천 전략을 분석해줘.`;
          const aiText = await askGeminiAnalyst(prompt, data, g);
          await sendMsg(token, chatId, aiText, {
            inline_keyboard: [
              [
                { text: "⏱️ 1~4쿼터 표", callback_data: `quarter:${idx}` },
                { text: "⬅️ 경기 목록", callback_data: "menu:today" },
              ],
            ],
          });
        }
      }
      return res.status(200).json({ ok: true });
    }

    // Handle text message
    const msg = update.message;
    if (!msg || !msg.text) {
      return res.status(200).json({ ok: true });
    }

    const chatId = String(msg.chat.id);
    if (allowedChatId && chatId !== allowedChatId) {
      return res.status(200).json({ ok: true });
    }

    const text = msg.text.trim();
    const low = text.toLowerCase();

    if (["/start", "/help", "/menu", "메뉴", "도움말"].includes(low)) {
      await sendMsg(
        token,
        chatId,
        "🏀 <b>NBA AI 양방향 분석 봇입니다!</b>\n\n" +
          "• 아래 <b>버튼</b>을 눌러 오늘 경기 상세 / 1~4쿼터 예측 / A등급 픽을 바로 보거나\n" +
          "• 팀 이름(예: <code>레이커스</code>, <code>보스턴 쿼터</code>) 또는 <b>자유로운 질문</b>을 입력하시면 AI가 오늘 모델 데이터 기반으로 바로 답변해 드립니다!",
        buildMainMenuKeyboard()
      );
      return res.status(200).json({ ok: true });
    }

    const data = await loadNbaData();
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

    // Check if user is asking for a specific team's direct card or quarter table vs free-form AI question
    const matches = findMatchingGames(text, games);
    const wantsQuarter = /쿼터|1q|2q|3q|4q|전반|후반|1h|2h/i.test(text);
    const isShortLookup = text.length <= 16 && !/[?？]|알려줘|분석|추천|어때|갈만|비교|왜|리스크|골라/i.test(text);

    if (matches.length > 0 && isShortLookup) {
      const top = matches[0];
      const out = wantsQuarter ? formatQuarterDetail(top.game, top.idx) : formatGameDetail(top.game, top.idx);
      await sendMsg(token, chatId, out.text, out.markup);
      return res.status(200).json({ ok: true });
    }

    // Free-form natural-language question -> Gemini AI grounded in live data.json!
    await tgCall(token, "sendChatAction", { chat_id: chatId, action: "typing" });
    const focusGame = matches.length === 1 ? matches[0].game : null;
    const aiReply = await askGeminiAnalyst(text, data, focusGame);
    const replyMarkup = focusGame
      ? {
          inline_keyboard: [
            [
              { text: "📊 이 경기 상세", callback_data: `game:${matches[0].idx}` },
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
}
