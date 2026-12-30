/**
 * Two-Way Interactive NBA Telegram Bot
 *  - Pre-game AI predictions (Win / Spread / Over-Under / 1Q-4Q / 1H)
 *  - Live ESPN Scoreboard + Live Boxscore (Live Pace, FG%, 3P%, eFG%, FT, TOV, Shooting Regression)
 *  - 7,013-Game Empirical Conditional Quarter Transition Patterns
 *  - Quantitative Bet EV & Entry Evaluator (e.g., "산왕 2쿼+5.5 1.64 들어가는거 어때?")
 *  - Grounded Gemini 3.5 Flash Lite AI Sports Analyst
 */

const kr = require("./kr_handler");
const ledgerMod = require("./ledger");
const propsMod = require("./props_handler");
const DEFAULT_DATA_URL = "https://godplz.github.io/nba-ai-predictor/data.json";
const DEFAULT_PATTERNS_URL = "https://godplz.github.io/nba-ai-predictor/quarter_patterns.json";
const DEFAULT_DASHBOARD_URL = "https://godplz.github.io/nba-ai-predictor/";
const ESPN_LIVE_URL = "https://site.api.espn.com/apis/site/v2/sports/basketball/nba/scoreboard";
const ESPN_SUMMARY_URL = "https://site.api.espn.com/apis/site/v2/sports/basketball/nba/summary";

async function fetchT(url, opts = {}, ms = 4000) {
  const ctrl = new AbortController();
  const id = setTimeout(() => ctrl.abort(), ms);
  try {
    return await fetch(url, { ...opts, signal: ctrl.signal });
  } finally {
    clearTimeout(id);
  }
}

// Extensive Korean community nicknames & abbreviations -> NBA tricode
const TEAM_ALIASES = {
  ATL: ["atl", "hawks", "애틀랜타", "애틀", "아틀", "호크스"],
  BOS: ["bos", "celtics", "보스턴", "셀틱스", "보스"],
  BKN: ["bkn", "nets", "브루클린", "브룩", "네츠"],
  CHA: ["cha", "hornets", "샬럿", "호네츠"],
  CHI: ["chi", "bulls", "시카고", "시카", "불스"],
  CLE: ["cle", "cavaliers", "cavs", "클리블랜드", "클블", "캐브스"],
  DAL: ["dal", "mavericks", "mavs", "댈러스", "댈러", "매브스"],
  DEN: ["den", "nuggets", "덴버", "너겟츠", "너게츠"],
  DET: ["det", "pistons", "디트로이트", "디트", "피스톤스"],
  GSW: ["gsw", "gs", "warriors", "골든스테이트", "골스", "워리어스"],
  HOU: ["hou", "rockets", "휴스턴", "휴스", "로케츠", "로켓츠"],
  IND: ["ind", "pacers", "인디애나", "인디", "페이서스"],
  LAC: ["lac", "clippers", "클리퍼스", "클립", "클퍼", "la클리퍼스"],
  LAL: ["lal", "lakers", "레이커스", "라커", "la레이커스"],
  MEM: ["mem", "grizzlies", "멤피스", "멤피", "그리즐리스"],
  MIA: ["mia", "heat", "마이애미", "마이", "히트"],
  MIL: ["mil", "bucks", "밀워키", "밀워", "벅스"],
  MIN: ["min", "timberwolves", "wolves", "미네소타", "미네", "울브스"],
  NOP: ["nop", "no", "pelicans", "뉴올리언스", "뉴올", "펠리컨스"],
  NYK: ["nyk", "ny", "knicks", "뉴욕", "닉스"],
  OKC: ["okc", "thunder", "오클라호마시티", "오클라호마", "오클", "썬더"],
  ORL: ["orl", "magic", "올랜도", "올랜", "매직"],
  PHI: ["phi", "sixers", "76ers", "필라델피아", "필라", "식서스"],
  PHX: ["phx", "pho", "suns", "피닉스", "피닉", "선즈", "선스"],
  POR: ["por", "blazers", "포틀랜드", "포틀", "블레이저스"],
  SAC: ["sac", "kings", "새크라멘토", "새크", "킹스"],
  SAS: ["sas", "sa", "spurs", "샌안토니오", "샌안", "산왕", "스퍼스"],
  TOR: ["tor", "raptors", "토론토", "토론", "랩터스"],
  UTA: ["uta", "utah", "jazz", "유타", "재즈"],
  WAS: ["was", "wsh", "wizards", "워싱턴", "워싱", "위저즈"],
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
  if (v === null || v === undefined || Number.isNaN(Number(v))) return "-";
  const n = Number(v);
  return n > 0 ? `+${n.toFixed(1)}` : n.toFixed(1);
}

function fmtPct(v) {
  if (v === null || v === undefined || Number.isNaN(Number(v))) return "-";
  return `${(Number(v) * 100).toFixed(1)}%`;
}

function tierBadge(t) {
  if (t === "A") return "🔥A";
  if (t === "B") return "✅B";
  return "⚪C";
}

// Fast accurate Normal CDF (Abramowitz & Stegun approximation)
function normalCdf(z) {
  const sign = z < 0 ? -1 : 1;
  const x = Math.abs(z) / Math.SQRT2;
  const t = 1.0 / (1.0 + 0.3275911 * x);
  const a1 = 0.254829592, a2 = -0.284496736, a3 = 1.421413741, a4 = -1.453152027, a5 = 1.061405429;
  const erf = 1.0 - (((((a5 * t + a4) * t + a3) * t + a2) * t + a1) * t) * Math.exp(-x * x);
  return 0.5 * (1.0 + sign * erf);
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
  const resp = await fetchT(`${baseUrl}${sep}t=${bust}`, { cache: "no-store" }, 4000);
  if (!resp.ok) throw new Error(`Failed loading data.json (${resp.status})`);
  return resp.json();
}

async function loadQuarterPatterns() {
  const baseUrl = (process.env.PATTERNS_URL || DEFAULT_PATTERNS_URL).trim();
  const bust = Math.floor(Date.now() / 300000);
  try {
    const resp = await fetchT(`${baseUrl}?t=${bust}`, { cache: "no-store" }, 3500);
    if (!resp.ok) return null;
    return resp.json();
  } catch (_) {
    return null;
  }
}

async function fetchLiveScoreboard() {
  try {
    const resp = await fetchT(ESPN_LIVE_URL, { cache: "no-store" }, 3500);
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
      const state = st.type?.state || "pre";
      const period = Number(st.period || 0);
      const clock = String(st.displayClock || "");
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

function parsePair(str) {
  const parts = String(str || "0-0").split("-");
  return [Number(parts[0] || 0), Number(parts[1] || 0)];
}

function calcElapsedMinutes(lg) {
  if (!lg || lg.state === "pre") return 0;
  if (lg.state === "post") return Math.max(48, 48 + Math.max(0, lg.period - 4) * 5);
  if (lg.is_halftime) return 24.0;
  const p = Math.max(1, lg.period);
  const clk = String(lg.clock || "0:00");
  let remMin = 0;
  if (clk.includes(":")) {
    const [m, s] = clk.split(":").map(Number);
    remMin = (m || 0) + (s || 0) / 60.0;
  } else {
    remMin = Number(clk || 0) / 60.0;
  }
  const perLen = p <= 4 ? 12.0 : 5.0;
  const completedMin = p <= 4 ? (p - 1) * 12.0 : 48.0 + (p - 5) * 5.0;
  return Math.max(1.0, completedMin + Math.max(0, perLen - remMin));
}

async function fetchPreTipoffLiveReport(preGame, liveGame = null) {
  const espnId = preGame?.espn_id || liveGame?.id;
  if (!espnId) return null;
  try {
    const resp = await fetchT(`${ESPN_SUMMARY_URL}?event=${encodeURIComponent(espnId)}`, { cache: "no-store" }, 3200);
    if (!resp.ok) return null;
    const sm = await resp.json();

    const hCode = preGame?.home_team || liveGame?.home_team;
    const aCode = preGame?.away_team || liveGame?.away_team;

    // 1) Real-time Injuries (Out / Doubtful / Questionable / Day-To-Day)
    const injByTeam = { [hCode]: { out: [], gtd: [] }, [aCode]: { out: [], gtd: [] } };
    for (const block of sm.injuries || []) {
      const abbr = normAbbr(block.team?.abbreviation);
      if (!injByTeam[abbr]) continue;
      for (const item of block.injuries || []) {
        const name = item.athlete?.shortName || item.athlete?.displayName || "";
        const st = String(item.status || "").toLowerCase();
        if (!name) continue;
        if (st.includes("out")) injByTeam[abbr].out.push(name);
        else if (st.includes("doubt") || st.includes("quest") || st.includes("day-to-day")) {
          const tag = st.includes("doubt") ? "D" : "GTD";
          injByTeam[abbr].gtd.push(`${name}(${tag})`);
        }
      }
    }

    // Compare against 05:00 KST snapshot -> detect NEW late OUTs!
    const oldOutNames = new Set([
      ...(preGame?.injuries?.home_key_out || []).map((p) => String(p.name || "").split(" ").slice(-1)[0].toLowerCase()),
      ...(preGame?.injuries?.away_key_out || []).map((p) => String(p.name || "").split(" ").slice(-1)[0].toLowerCase()),
    ]);
    const lateChanges = [];
    for (const [code, label] of [[aCode, preGame?.away_ko || aCode], [hCode, preGame?.home_ko || hCode]]) {
      for (const nm of injByTeam[code]?.out || []) {
        const last = nm.split(" ").slice(-1)[0].toLowerCase();
        if (last && !oldOutNames.has(last)) lateChanges.push(`${label} ${nm} 신규 OUT`);
      }
    }

    // 2) Confirmed Starting 5 (~30 min before tip-off)
    const starters = { [hCode]: [], [aCode]: [] };
    for (const pb of sm.boxscore?.players || []) {
      const abbr = normAbbr(pb.team?.abbreviation);
      if (!starters[abbr]) continue;
      for (const grp of pb.statistics || []) {
        for (const ath of grp.athletes || []) {
          if (ath.starter && ath.athlete?.shortName) starters[abbr].push(ath.athlete.shortName);
        }
      }
    }

    // 3) Up-to-the-second Pickcenter spread & total (catch last-minute sharp line swings!)
    const pc = (sm.pickcenter || [])[0];
    const parseLn = (v) => {
      if (v == null) return null;
      const s = String(v).trim().toLowerCase().replace(/^[ou]/, "");
      if (s === "even" || s === "pk") return 0;
      const n = Number(s);
      return Number.isNaN(n) ? null : n;
    };
    const liveSpreadHome = parseLn(pc?.pointSpread?.home?.close?.line ?? pc?.spread);
    const liveTotal = parseLn(pc?.total?.over?.close?.line ?? pc?.overUnder);
    const baseSpread = preGame?.spread?.market_home_spread;
    const baseTotal = preGame?.total?.market_total_line;
    const lateSpreadShift = (liveSpreadHome != null && baseSpread != null)
      ? Number((liveSpreadHome - baseSpread).toFixed(1))
      : null;
    const lateTotalShift = (liveTotal != null && baseTotal != null)
      ? Number((liveTotal - baseTotal).toFixed(1))
      : null;

    return {
      home_out: (injByTeam[hCode]?.out || []).slice(0, 6),
      home_gtd: (injByTeam[hCode]?.gtd || []).slice(0, 5),
      away_out: (injByTeam[aCode]?.out || []).slice(0, 6),
      away_gtd: (injByTeam[aCode]?.gtd || []).slice(0, 5),
      late_changes: lateChanges.slice(0, 4),
      home_starters: [...new Set(starters[hCode] || [])].slice(0, 5),
      away_starters: [...new Set(starters[aCode] || [])].slice(0, 5),
      live_spread_home: liveSpreadHome,
      live_total: liveTotal,
      late_spread_shift: lateSpreadShift,
      late_total_shift: lateTotalShift,
    };
  } catch (_) {
    return null;
  }
}

async function fetchLiveBoxscore(lg, preGame = null) {
  if (!lg || !lg.id || lg.state === "pre") return null;
  try {
    const resp = await fetchT(`${ESPN_SUMMARY_URL}?event=${encodeURIComponent(lg.id)}`, { cache: "no-store" }, 3200);
    if (!resp.ok) return null;
    const sm = await resp.json();
    const teams = sm?.boxscore?.teams || [];
    if (teams.length < 2) return null;

    const parsed = {};
    for (const bt of teams) {
      const abbr = normAbbr(bt.team?.abbreviation);
      const smap = {};
      for (const st of bt.statistics || []) {
        smap[st.name] = st.displayValue;
      }
      const [fgm, fga] = parsePair(smap["fieldGoalsMade-fieldGoalsAttempted"]);
      const [fg3m, fg3a] = parsePair(smap["threePointFieldGoalsMade-threePointFieldGoalsAttempted"]);
      const [ftm, fta] = parsePair(smap["freeThrowsMade-freeThrowsAttempted"]);
      const oreb = Number(smap.offensiveRebounds || 0);
      const dreb = Number(smap.defensiveRebounds || 0);
      const tov = Number(smap.totalTurnovers || smap.turnovers || 0);
      const paint = Number(smap.pointsInPaint || 0);
      const fastbreak = Number(smap.fastBreakPoints || 0);

      const fgPct = fga > 0 ? (100 * fgm) / fga : 0;
      const fg3Pct = fg3a > 0 ? (100 * fg3m) / fg3a : 0;
      const efgPct = fga > 0 ? (100 * (fgm + 0.5 * fg3m)) / fga : 54.0;
      const poss = Math.max(1, fga + 0.44 * fta - oreb + tov);

      parsed[abbr] = {
        fg: `${fgm}-${fga}`,
        fg_pct: Number(fgPct.toFixed(1)),
        fg3: `${fg3m}-${fg3a}`,
        fg3_pct: Number(fg3Pct.toFixed(1)),
        efg_pct: Number(efgPct.toFixed(1)),
        ft: `${ftm}-${fta}`,
        fta,
        oreb,
        dreb,
        tov,
        paint,
        fastbreak,
        poss: Number(poss.toFixed(1)),
      };
    }

    const hStats = parsed[lg.home_team];
    const aStats = parsed[lg.away_team];
    if (!hStats || !aStats) return null;

    const elapsedMin = calcElapsedMinutes(lg);
    const avgPoss = 0.5 * (hStats.poss + aStats.poss);
    const livePace = Number(((avgPoss * 48.0) / Math.max(elapsedMin, 2.0)).toFixed(1));
    const prePace = Number(preGame?.context?.exp_pace || 99.0);
    const paceDiff = Number((livePace - prePace).toFixed(1));

    // Shooting regression signals vs league/team baseline (~54.2% eFG)
    const hBaseEfg = Number(preGame?.deep_stats?.team_compare?.home?.efg_pct_10 || 54.2);
    const aBaseEfg = Number(preGame?.deep_stats?.team_compare?.away?.efg_pct_10 || 54.2);
    const hEfgOver = Number((hStats.efg_pct - hBaseEfg).toFixed(1));
    const aEfgOver = Number((aStats.efg_pct - aBaseEfg).toFixed(1));

    const flags = [];
    if (paceDiff >= 4.0) flags.push(`⚡ 라이브 페이스 ${livePace} (사전예상 ${prePace}보다 +${paceDiff} 빠름 → 고득점 지속 요인)`);
    else if (paceDiff <= -4.0) flags.push(`🐢 라이브 페이스 ${livePace} (사전예상 ${prePace}보다 ${paceDiff} 느림 → 언더 요인)`);
    else flags.push(`⏱️ 라이브 페이스 ${livePace} (사전예상 ${prePace} 수준 정상 템포)`);

    if (hEfgOver >= 8.0) flags.push(`🔥 ${lg.home_ko} 슈팅 극심한 과열 (eFG ${hStats.efg_pct}%, 평소 대비 +${hEfgOver}% → 하락 회귀 주의)`);
    else if (hEfgOver <= -8.0) flags.push(`🧊 ${lg.home_ko} 슈팅 극심한 난조 (eFG ${hStats.efg_pct}%, 평소 대비 ${hEfgOver}% → 반등 회귀 가능)`);

    if (aEfgOver >= 8.0) flags.push(`🔥 ${lg.away_ko} 슈팅 극심한 과열 (eFG ${aStats.efg_pct}%, 평소 대비 +${aEfgOver}% → 하락 회귀 주의)`);
    else if (aEfgOver <= -8.0) flags.push(`🧊 ${lg.away_ko} 슈팅 극심한 난조 (eFG ${aStats.efg_pct}%, 평소 대비 ${aEfgOver}% → 반등 회귀 가능)`);

    // Quantitative next-quarter regression adjustments (conservative, bounded)
    // Hot shooting tends to cool down slightly in next quarter; true high pace persists slightly
    const regHomeMarginNextQ = Number(Math.max(-2.5, Math.min(2.5, (aEfgOver - hEfgOver) * 0.12)).toFixed(2));
    const regTotalNextQ = Number(Math.max(-3.0, Math.min(3.0, paceDiff * 0.28 - (hEfgOver + aEfgOver) * 0.08)).toFixed(2));

    return {
      elapsed_min: Number(elapsedMin.toFixed(1)),
      live_pace: livePace,
      pre_pace: prePace,
      pace_diff: paceDiff,
      home: hStats,
      away: aStats,
      home_efg_over: hEfgOver,
      away_efg_over: aEfgOver,
      reg_home_margin_next_q: regHomeMarginNextQ,
      reg_total_next_q: regTotalNextQ,
      flags,
    };
  } catch (_) {
    return null;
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

/**
 * Parse a single bet segment (e.g. "애틀 54.5언더" or "산왕 2쿼+5.5 1.64")
 * Safely distinguishes point lines (.5, +/-, 핸디/언더/오버) from decimal odds (1.64, 1.85, @2.1).
 */
function parseSingleBetSegment(segText, liveGame = null) {
  const teamCodes = Array.from(findTeamCodes(segText));
  if (!teamCodes.length) return null;

  let period = "AUTO";
  let periodLabel = "풀게임";
  if (/1쿼|1q/i.test(segText)) { period = "Q1"; periodLabel = "1쿼터"; }
  else if (/2쿼|2q/i.test(segText)) { period = "Q2"; periodLabel = "2쿼터"; }
  else if (/3쿼|3q/i.test(segText)) { period = "Q3"; periodLabel = "3쿼터"; }
  else if (/4쿼|4q/i.test(segText)) { period = "Q4"; periodLabel = "4쿼터"; }
  else if (/전반|1h/i.test(segText)) { period = "1H"; periodLabel = "전반(1H)"; }
  else if (/후반|2h/i.test(segText)) { period = "2H"; periodLabel = "후반(2H)"; }
  else if (/풀쿼터?|풀게임|풀겜|전체|최종/i.test(segText)) { period = "FULL"; periodLabel = "풀게임"; }

  const cleaned = segText.replace(/풀쿼터?|[1-4]\s*쿼터?|[1-4]q|[12]h/gi, " ");
  let market = null;
  let totalDir = null;
  let line = null;
  let odds = null;
  let consumedSpan = "";

  // 1) Over/Under check (e.g. "54.5언더", "오버 224.5")
  const ouMatch =
    cleaned.match(/(오버|언더|over|under)\s*(\d{2,3}(?:\.\d)?)/i) ||
    cleaned.match(/(\d{2,3}(?:\.\d)?)\s*(오버|언더|over|under)/i);
  if (ouMatch) {
    market = "TOTAL";
    consumedSpan = ouMatch[0];
    const isFirstDir = isNaN(Number(ouMatch[1]));
    const dirWord = isFirstDir ? ouMatch[1] : ouMatch[2];
    line = Number(isFirstDir ? ouMatch[2] : ouMatch[1]);
    totalDir = /오버|over/i.test(dirWord) ? "OVER" : "UNDER";
  }

  // 2) Spread check: "+5.5", "-5.5핸디", "플핸 13", "13플핸", "13.0플핸", "5.5마핸"
  if (!market) {
    const spMatch = cleaned.match(/([+-]\s*\d{1,2}(?:\.\d)?)\s*(?:플핸|마핸|프핸|핸디|핸|점)?/);
    if (spMatch) {
      market = "SPREAD";
      consumedSpan = spMatch[0];
      line = Number(spMatch[1].replace(/\s+/g, ""));
    } else {
      const koSpBefore = cleaned.match(/(플핸|마핸|프핸)\s*(\d{1,2}(?:\.\d)?)/);
      const koSpAfter = cleaned.match(/(\d{1,2}(?:\.\d)?)\s*(플핸|마핸|프핸)/);
      const koSp = koSpBefore || koSpAfter;
      if (koSp) {
        market = "SPREAD";
        consumedSpan = koSp[0];
        const word = koSpBefore ? koSp[1] : koSp[2];
        const val = Number(koSpBefore ? koSp[2] : koSp[1]);
        line = word === "마핸" ? -val : val;
      }
    }
  }

  // 3) Strict decimal odds extraction:
  //    - Exclude consumed line span & anything signed (+/-) or followed by 핸디/언더/오버/점
  //    - Prefer 2-decimal numbers like 1.64, 1.85, 2.15 OR explicit "배"/"@"
  let forOdds = consumedSpan ? cleaned.replace(consumedSpan, " ") : cleaned;
  forOdds = forOdds.replace(/[+-]\s*\d{1,2}(?:\.\d)?\s*(?:핸디|핸|점)?/g, " ");
  const oddsCandidates = Array.from(forOdds.matchAll(/(?:^|[^\d.+-])(\d{1,2}\.\d{1,2})(배)?(?=$|[^\d.])/g));
  for (const m of oddsCandidates) {
    const raw = m[1];
    const hasBae = Boolean(m[2]);
    const v = Number(raw);
    const decimals = (raw.split(".")[1] || "").length;
    // Reject half-point lines like 5.5 / 13.5 unless explicitly suffixed with "배"
    if (decimals === 1 && raw.endsWith(".5") && !hasBae) continue;
    if (v >= 1.05 && v <= 50.0) {
      odds = v;
      break;
    }
  }

  // 4) Moneyline check
  if (!market && (odds !== null || /승|승리|머니라인|ml/i.test(cleaned))) {
    market = "MONEYLINE";
  }
  if (!market) return null;
  if (line === null && odds === null && market !== "MONEYLINE") return null;

  // 5) Smart AUTO period inference from line magnitude & live game state!
  if (period === "AUTO") {
    if (market === "TOTAL" && line !== null) {
      if (line >= 35 && line <= 82) {
        // Single-quarter total! Infer active/next quarter from live game
        if (liveGame && liveGame.state === "in") {
          if (liveGame.is_halftime || (liveGame.period === 2 && (liveGame.clock === "0.0" || liveGame.clock === "0:00"))) {
            period = "Q3"; periodLabel = "3쿼터(자동추론)";
          } else if (liveGame.period === 1 && (liveGame.clock === "0.0" || liveGame.clock === "0:00")) {
            period = "Q2"; periodLabel = "2쿼터(자동추론)";
          } else if (liveGame.period === 3 && (liveGame.clock === "0.0" || liveGame.clock === "0:00")) {
            period = "Q4"; periodLabel = "4쿼터(자동추론)";
          } else {
            const p = Math.min(4, Math.max(1, liveGame.period));
            period = `Q${p}`; periodLabel = `${p}쿼터(자동추론)`;
          }
        } else {
          period = "Q1"; periodLabel = "1쿼터(자동추론)";
        }
      } else if (line >= 85 && line <= 155) {
        if (liveGame && liveGame.state === "in" && (liveGame.is_halftime || liveGame.period >= 3)) {
          period = "2H"; periodLabel = "후반(2H·자동추론)";
        } else {
          period = "1H"; periodLabel = "전반(1H·자동추론)";
        }
      } else {
        period = "FULL"; periodLabel = "풀게임";
      }
    } else {
      period = "FULL"; periodLabel = "풀게임";
    }
  }

  return {
    team: teamCodes[0],
    team_ko: teamKo(teamCodes[0]),
    all_teams: teamCodes,
    period,
    period_label: periodLabel,
    market,
    total_dir: totalDir,
    line,
    odds,
  };
}

/**
 * Split multi-leg messages like "애틀 54.5언더 산왕-5.5핸디 묶었어" into individual team segments!
 */
function parseMultiBetQuery(text, games, liveGames) {
  // Find all team alias occurrences with their start index in the text
  const lower = text.toLowerCase();
  const hits = [];
  for (const [code, aliases] of Object.entries(TEAM_ALIASES)) {
    // Check longer aliases first to avoid partial duplicate matches
    const sortedAliases = [...aliases].sort((a, b) => b.length - a.length);
    for (const alias of sortedAliases) {
      let pos = lower.indexOf(alias);
      while (pos !== -1) {
        hits.push({ pos, end: pos + alias.length, code, alias });
        pos = lower.indexOf(alias, pos + alias.length);
      }
    }
  }
  if (!hits.length) return [];

  // Deduplicate overlapping alias matches at same position
  hits.sort((a, b) => a.pos - b.pos || b.end - a.end);
  const cleanHits = [];
  for (const h of hits) {
    if (cleanHits.length && h.pos < cleanHits[cleanHits.length - 1].end) continue;
    cleanHits.push(h);
  }

  // Group into segments starting at each distinct team mention (if two teams belong to DIFFERENT games)
  const gameOf = (code) => games.find((g) => g.home_team === code || g.away_team === code) || null;
  const splitPoints = [0];
  for (let i = 1; i < cleanHits.length; i++) {
    const prevGame = gameOf(cleanHits[i - 1].code);
    const curGame = gameOf(cleanHits[i].code);
    if (!prevGame || !curGame || prevGame.game_key !== curGame.game_key) {
      splitPoints.push(cleanHits[i].pos);
    }
  }

  const parsedLegs = [];
  for (let i = 0; i < splitPoints.length; i++) {
    const start = splitPoints[i];
    const end = i + 1 < splitPoints.length ? splitPoints[i + 1] : text.length;
    const seg = text.slice(start, end).trim();
    const segCodes = Array.from(findTeamCodes(seg));
    if (!segCodes.length) continue;
    const preGame = gameOf(segCodes[0]);
    const liveGame = preGame
      ? (liveGames || []).find((x) => x.away_team === preGame.away_team && x.home_team === preGame.home_team) || null
      : null;
    const bet = parseSingleBetSegment(seg, liveGame);
    if (bet && preGame) {
      // Avoid accidental moneyline parse on pure chatter with no explicit bet keyword/line/odds
      if (bet.market === "MONEYLINE" && bet.odds === null && !/승|묶|폴|조합|갈까|어때|들어/i.test(text)) continue;
      parsedLegs.push({ bet, preGame, liveGame });
    }
  }
  return parsedLegs;
}

function evaluateBetEV(bet, preGame, liveGame, liveBox, patterns) {
  if (!preGame) return null;
  const isHomePick = bet.team === preGame.home_team;
  const pickKo = isHomePick ? preGame.home_ko : preGame.away_ko;
  const oppKo = isHomePick ? preGame.away_ko : preGame.home_ko;

  // Base mean & sigma for requested period
  let muHomeMargin = Number(preGame.pred_margin_home || 0);
  let muTotal = Number(preGame.pred_total || 220);
  let sigmaMargin = 14.8;
  let sigmaTotal = 18.8;
  const q = preGame.quarters || {};

  if (bet.period === "Q1" && q.q1) {
    muHomeMargin = q.q1.margin_home; muTotal = q.q1.total; sigmaMargin = Number(q.q1.margin_sigma || 8.5); sigmaTotal = Number(q.q1.total_sigma || 8.2);
  } else if (bet.period === "Q2" && q.q2) {
    muHomeMargin = q.q2.margin_home; muTotal = q.q2.total; sigmaMargin = Number(q.q2.margin_sigma || 8.3); sigmaTotal = Number(q.q2.total_sigma || 8.4);
  } else if (bet.period === "Q3" && q.q3) {
    muHomeMargin = q.q3.margin_home; muTotal = q.q3.total; sigmaMargin = Number(q.q3.margin_sigma || 8.4); sigmaTotal = Number(q.q3.total_sigma || 8.7);
  } else if (bet.period === "Q4" && q.q4) {
    muHomeMargin = q.q4.margin_home; muTotal = q.q4.total; sigmaMargin = Number(q.q4.margin_sigma || 8.1); sigmaTotal = Number(q.q4.total_sigma || 8.6);
  } else if (bet.period === "1H" && q.first_half) {
    muHomeMargin = q.first_half.margin_home; muTotal = q.first_half.total; sigmaMargin = Number(q.first_half.margin_sigma || 11.4); sigmaTotal = Number(q.first_half.total_sigma || 12.2);
  } else if (bet.period === "2H" && q.second_half) {
    muHomeMargin = q.second_half.margin_home; muTotal = q.second_half.total; sigmaMargin = Number(q.second_half.margin_sigma || 11.0); sigmaTotal = Number(q.second_half.total_sigma || 12.9);
  }

  const adjustments = [];

  // If FULL game bet while game is ALREADY LIVE, anchor to actual live score + remaining time projection!
  if (bet.period === "FULL" && liveGame && liveGame.state === "in") {
    const elapsed = calcElapsedMinutes(liveGame);
    const remFrac = Math.max(0.06, (48.0 - Math.min(47.0, elapsed)) / 48.0);
    const curHomeMgn = liveGame.home_score - liveGame.away_score;
    const curTot = liveGame.home_score + liveGame.away_score;
    const regM = liveBox ? liveBox.reg_home_margin_next_q * (remFrac * 3.0) : 0;
    const regT = liveBox ? liveBox.reg_total_next_q * (remFrac * 3.0) : 0;

    muHomeMargin = curHomeMgn + Number(preGame.pred_margin_home || 0) * remFrac + regM;
    muTotal = curTot + Number(preGame.pred_total || 220) * remFrac + regT;
    sigmaMargin = Math.max(3.5, 14.8 * Math.sqrt(remFrac));
    sigmaTotal = Math.max(4.5, 18.8 * Math.sqrt(remFrac));
    adjustments.push(`라이브 현재(${liveGame.away_score}-${liveGame.home_score}, 경과 ${elapsed.toFixed(0)}분) 잔여시간 반영`);
  }

  // Apply 7,013-game live conditional quarter shift if game is live & prior period completed
  if (liveGame && liveGame.state === "in" && patterns) {
    const hq = liveGame.home_q || [];
    const aq = liveGame.away_q || [];
    if (bet.period === "Q2" && hq.length >= 1 && (liveGame.period >= 2 || liveGame.clock === "0.0" || liveGame.clock === "0:00")) {
      const q1Tot = (hq[0] || 0) + (aq[0] || 0);
      const q1Mgn = (hq[0] || 0) - (aq[0] || 0);
      const tb = matchBucket(patterns.q1_to_q2?.by_total, q1Tot);
      const mb = matchBucket(patterns.q1_to_q2?.by_margin, q1Mgn);
      if (tb) {
        const shiftT = (tb.avg_next_total - patterns.baselines.avg_q2_total) * 0.5;
        muTotal += shiftT;
        adjustments.push(`1Q ${q1Tot}점 실증보정(총점 ${fmtSign(shiftT)})`);
      }
      if (mb) {
        const shiftM = (mb.avg_next_margin_home - 0.3) * 0.55;
        muHomeMargin += shiftM;
        adjustments.push(`1Q 마진 ${fmtSign(q1Mgn)} 반격보정(홈 ${fmtSign(shiftM)})`);
      }
    } else if (bet.period === "Q3" && hq.length >= 2 && (liveGame.is_halftime || liveGame.period >= 3)) {
      const h1Tot = (hq[0] || 0) + (aq[0] || 0) + (hq[1] || 0) + (aq[1] || 0);
      const h1Mgn = ((hq[0] || 0) - (aq[0] || 0)) + ((hq[1] || 0) - (aq[1] || 0));
      const tb = matchBucket(patterns.h1_to_q3?.by_total, h1Tot);
      const mb = matchBucket(patterns.h1_to_q3?.by_margin, h1Mgn);
      if (tb) {
        const shiftT = (tb.avg_next_total - patterns.baselines.avg_q3_total) * 0.5;
        muTotal += shiftT;
        adjustments.push(`전반 ${h1Tot}점 실증보정(3Q 총점 ${fmtSign(shiftT)})`);
      }
      if (mb) {
        const shiftM = mb.avg_next_margin_home * 0.5;
        muHomeMargin += shiftM;
        adjustments.push(`전반 마진 ${fmtSign(h1Mgn)} 3Q 보정(홈 ${fmtSign(shiftM)})`);
      }
    } else if (bet.period === "Q4" && hq.length >= 3 && liveGame.period >= 4) {
      const q3Tot = (hq[2] || 0) + (aq[2] || 0);
      const cum3 = (hq[0] - aq[0]) + (hq[1] - aq[1]) + (hq[2] - aq[2]);
      const tb = matchBucket(patterns.q3_to_q4?.by_total, q3Tot);
      const mb = matchBucket(patterns.q3_to_q4?.by_cum_margin, cum3);
      if (tb) {
        const shiftT = (tb.avg_next_total - patterns.baselines.avg_q4_total) * 0.5;
        muTotal += shiftT;
        adjustments.push(`3Q ${q3Tot}점 실증보정(4Q 총점 ${fmtSign(shiftT)})`);
      }
      if (mb) {
        const shiftM = mb.avg_next_margin_home * 0.65;
        muHomeMargin += shiftM;
        adjustments.push(`3Q 누적 ${fmtSign(cum3)} 4Q 가비지/반격 보정(홈 ${fmtSign(shiftM)})`);
      }
    }
  }

  // Apply live boxscore shooting regression & pace shift if available
  if (liveBox && ["Q2", "Q3", "Q4", "2H"].includes(bet.period)) {
    const scale = bet.period === "2H" ? 1.5 : 1.0;
    muHomeMargin += liveBox.reg_home_margin_next_q * scale;
    muTotal += liveBox.reg_total_next_q * scale;
    if (Math.abs(liveBox.reg_home_margin_next_q) >= 0.3 || Math.abs(liveBox.reg_total_next_q) >= 0.4) {
      adjustments.push(
        `실시간 페이스(${liveBox.live_pace})·슈팅회귀 보정(마진 ${fmtSign(liveBox.reg_home_margin_next_q * scale)}, 총점 ${fmtSign(liveBox.reg_total_next_q * scale)})`
      );
    }
  }

  const muPickMargin = isHomePick ? muHomeMargin : -muHomeMargin;

  // Compute model win probability for the specific bet
  let pWin = 0.5;
  let betTitle = "";
  let modelLineText = "";

  if (bet.market === "SPREAD") {
    const coverMargin = muPickMargin + bet.line;
    pWin = Math.max(0.05, Math.min(0.95, normalCdf(coverMargin / sigmaMargin)));
    betTitle = `${pickKo} ${bet.period_label} 핸디 ${fmtSign(bet.line)}`;
    modelLineText = `모델 예상 ${bet.period_label} 마진: ${pickKo} ${fmtSign(muPickMargin)} (커버 여유 ${fmtSign(coverMargin)}점)`;
  } else if (bet.market === "TOTAL") {
    const diff = bet.total_dir === "OVER" ? (muTotal - bet.line) : (bet.line - muTotal);
    pWin = Math.max(0.05, Math.min(0.95, normalCdf(diff / sigmaTotal)));
    const dirKo = bet.total_dir === "OVER" ? "오버" : "언더";
    betTitle = `${preGame.away_ko}@${preGame.home_ko} ${bet.period_label} ${dirKo} ${bet.line}`;
    modelLineText = `모델 예상 ${bet.period_label} 총점: ${muTotal.toFixed(1)}점 (기준선 대비 ${dirKo} ${fmtSign(diff)}점)`;
  } else {
    // Moneyline: use LIVE margin/sigma probability whenever game is already live!
    if (bet.period === "FULL" && (!liveGame || liveGame.state === "pre")) {
      pWin = isHomePick ? preGame.moneyline.home_win_prob : preGame.moneyline.away_win_prob;
    } else if (bet.period === "FULL" && liveGame && liveGame.state === "in") {
      pWin = Math.max(0.005, Math.min(0.995, normalCdf(muPickMargin / sigmaMargin)));
    } else {
      pWin = Math.max(0.05, Math.min(0.95, normalCdf(muPickMargin / sigmaMargin)));
    }
    betTitle = `${pickKo} ${bet.period_label} 승`;
    modelLineText = `모델 예상 ${bet.period_label} 마진: ${pickKo} ${fmtSign(muPickMargin)}점`;
  }

  const fairOdds = Number((1.0 / pWin).toFixed(2));
  let breakEven = null;
  let evPct = null;
  let verdict = "";
  let kellyQuarter = null;

  if (bet.odds) {
    breakEven = 1.0 / bet.odds;
    evPct = Number(((pWin * bet.odds - 1.0) * 100.0).toFixed(1));
    const b = bet.odds - 1.0;
    const rawKelly = b > 0 ? ((pWin * bet.odds - 1.0) / b) : 0;
    kellyQuarter = rawKelly > 0 ? Number((rawKelly * 25.0).toFixed(1)) : 0;

    if (evPct >= 4.0) verdict = "✅ 진입 추천 (플러스 기대값 밸류)";
    else if (evPct >= -1.5) verdict = "⚠️ 보합 구간 (소액 또는 조건부 신중 접근)";
    else verdict = "❌ 비추천 / 패스 (배당 대비 승률 부족)";
  } else {
    verdict = pWin >= 0.58 ? "✅ 모델 우세 구간" : pWin >= 0.50 ? "⚠️ 근소 우세 (배당 확인 필요)" : "❌ 비추천 구간";
  }

  return {
    bet_title: betTitle,
    pick_ko: pickKo,
    opp_ko: oppKo,
    is_home_pick: isHomePick,
    market: bet.market,
    period: bet.period,
    period_label: bet.period_label,
    odds: bet.odds,
    model_prob: Number((pWin * 100).toFixed(1)),
    break_even_prob: breakEven !== null ? Number((breakEven * 100).toFixed(1)) : null,
    ev_pct: evPct,
    fair_odds: fairOdds,
    kelly_quarter_pct: kellyQuarter,
    verdict,
    model_line_text: modelLineText,
    adjustments,
  };
}

function formatBetEvCard(ev, liveGame, liveBox, preGame = null, oddsBuckets = null, preLive = null, bankroll = 600000) {
  const stake = ledgerMod.calcRecommendedStake(ev.ev_pct, ev.model_prob / 100.0, ev.odds, bankroll, false);
  const lines = [
    `🧮 <b>${escHtml(ev.bet_title)}${ev.odds ? ` @ ${ev.odds}` : ""}</b>`,
    `🎯 <b>${ev.verdict}</b>` + (ev.ev_pct !== null ? ` (<b>EV ${ev.ev_pct > 0 ? "+" : ""}${ev.ev_pct}%</b>)` : ""),
    `• 모델 확률 <b>${ev.model_prob}%</b> (적정 ${ev.fair_odds})` + (ev.odds ? ` vs 손익분기 ${ev.break_even_prob}%` : ""),
    `• 💰 권장 금액(시드 ${ledgerMod.fmtStake(stake.bankroll)}): <b>${stake.amount > 0 ? ledgerMod.fmtStake(stake.amount) : "0원 (패스)"}</b> (${stake.tier_label})`,
    `• ${escHtml(ev.model_line_text)}`,
  ];
  if (ev.odds && oddsBuckets && ev.market === "MONEYLINE" && ev.period === "FULL") {
    const bk = kr.lookupOddsBucket(oddsBuckets, "nba", !!ev.is_home_pick, ev.odds, false);
    if (bk) {
      const bSign = bk.bias_pp > 0 ? `+${bk.bias_pp}` : `${bk.bias_pp}`;
      lines.push(`• 📊 NBA 배당구간(${bk.side_ko} ${bk.bucket}, ${bk.n}G): 실측 <b>${(bk.actual_win_rate * 100).toFixed(1)}%</b> (기대대비 ${bSign}%p · ${bk.tag})`);
    }
  }
  if (preLive && (!liveGame || liveGame.state === "pre")) {
    const alerts = [];
    if (preLive.late_changes?.length) alerts.push(`🚨직전변동: ${preLive.late_changes.slice(0, 2).join(", ")}`);
    if (preLive.late_spread_shift != null && Math.abs(preLive.late_spread_shift) >= 1.5) {
      alerts.push(`⚡직전핸디급변 ${fmtSign(preGame?.spread?.market_home_spread)}→${fmtSign(preLive.live_spread_home)}`);
    }
    if (alerts.length) lines.push(`• ${escHtml(alerts.join(" | "))}`);
    const outSummary = [
      preLive.away_out?.length ? `${preGame?.away_ko} OUT(${preLive.away_out.slice(0, 3).join(",")})` : "",
      preLive.home_out?.length ? `${preGame?.home_ko} OUT(${preLive.home_out.slice(0, 3).join(",")})` : "",
    ].filter(Boolean);
    if (outSummary.length) lines.push(`• 🏥 최신결장: ${escHtml(outSummary.join(" / "))}`);
    if (preLive.home_starters?.length === 5 && preLive.away_starters?.length === 5) {
      lines.push(`• 📋 선발확정: ${preGame?.away_ko}(${escHtml(preLive.away_starters.join(","))}) vs ${preGame?.home_ko}(${escHtml(preLive.home_starters.join(","))})`);
    }
  }
  if (preGame?.market_signals?.tags?.length) {
    lines.push(`• ⚡ 시장/프로 시그널: ${escHtml(preGame.market_signals.tags.slice(0, 2).join(" | "))}`);
  }
  if (liveGame && liveGame.state === "in") {
    const boxLine = liveBox
      ? ` | 페이스 ${liveBox.live_pace}, eFG ${liveBox.away.efg_pct}%/${liveBox.home.efg_pct}%`
      : "";
    lines.push(`• 🔴 라이브(${escHtml(liveGame.detail)}): ${liveGame.away_ko} ${liveGame.away_score}-${liveGame.home_score} ${liveGame.home_ko}${boxLine}`);
  }
  return lines.join("\n");
}

function buildMainMenuKeyboard() {
  const dashUrl = (process.env.DASHBOARD_URL || DEFAULT_DASHBOARD_URL).trim();
  return {
    inline_keyboard: [
      [
        { text: "🔴 NBA 실시간 라이브", callback_data: "menu:live" },
        { text: "🇰🇷 국내 4종목 (농구·배구)", callback_data: "kr:hub" },
      ],
      [
        { text: "⏱️ NBA 쿼터 스나이퍼", callback_data: "menu:qpicks" },
        { text: "⛹️ NBA 선수뱃 추천", callback_data: "prop:hub" },
      ],
      [
        { text: "🎯 NBA 두폴 추천", callback_data: "menu:combo" },
        { text: "📒 내 배팅 가계부", callback_data: "ledger:view" },
      ],
      [
        { text: "🏀 NBA 오늘 경기", callback_data: "menu:today" },
        { text: "📊 배당구간 실측", callback_data: "odds:nba" },
      ],
      [
        { text: "📈 NBA 누적 적중률", callback_data: "menu:stats" },
        { text: "📱 웹 대시보드", url: dashUrl },
      ],
    ],
  };
}

function formatQuarterSniperPicks(data, liveGames = []) {
  const games = data.today_predictions || [];
  const liveByPair = new Map();
  for (const lg of liveGames || []) liveByPair.set(`${lg.away_team}@${lg.home_team}`, lg);

  const periods = [
    ["first_half", "전반(1H)", 0.61],
    ["q1", "1Q", 0.58],
    ["q2", "2Q", 0.58],
    ["q3", "3Q", 0.58],
    ["second_half", "후반(2H)", 0.60],
  ];

  const picks = [];
  for (const g of games) {
    const lg = liveByPair.get(`${g.away_team}@${g.home_team}`);
    if (lg && lg.state === "post") continue; // Skip finished games
    const q = g.quarters;
    if (!q) continue;
    for (const [k, lbl, minP] of periods) {
      const pq = q[k];
      if (!pq || pq.pick_prob < minP) continue;
      // Skip 1Q/1H if game already passed halftime
      if (lg && lg.state === "in" && (k === "q1" || k === "first_half") && lg.period >= 2) continue;
      const pickMgn = pq.pick_team === g.home_team ? pq.margin_home : -pq.margin_home;
      picks.push({
        prob: pq.pick_prob,
        tier: pq.tier || (pq.pick_prob >= 0.62 ? "A" : "B"),
        lbl,
        matchup: `${g.away_ko}@${g.home_ko}`,
        time: (g.tipoff_kst || "").replace(" KST", "").slice(-5),
        pickKo: pq.pick_ko,
        pickMgn,
        total: pq.total,
        scoreTxt: `${pq.away}-${pq.home}`,
      });
    }
  }
  picks.sort((a, b) => b.prob - a.prob);
  const top = picks.slice(0, 8);
  if (!top.length) {
    return { text: "⏱️ 현재 미시작/진행 경기 중 고신뢰(58%+) 쿼터 스나이퍼 픽이 없습니다.", markup: buildMainMenuKeyboard() };
  }
  const lines = [
    `⏱️ <b>오늘의 전용 쿼터 AI 스나이퍼 픽</b> (${data.slate_date})`,
    `<i>(7,013경기 전용 ML 모델 · 1H 고신뢰 68.4% / 1Q·2Q 62.9%)</i>\n`,
  ];
  top.forEach((p, i) => {
    lines.push(
      `${i + 1}. ${tierBadge(p.tier)} <b>[${p.lbl}] ${p.pickKo} 우세</b> (${(p.prob * 100).toFixed(1)}%) — ${p.matchup} (${p.time})\n` +
        `   └ 예상 ${p.scoreTxt} (마진 ${p.pickKo} ${fmtSign(p.pickMgn)} · 총 ${p.total}점)`
    );
  });
  return {
    text: lines.join("\n"),
    markup: {
      inline_keyboard: [
        [
          { text: "🔴 실시간 라이브", callback_data: "menu:live" },
          { text: "📊 쿼터별 적중률", callback_data: "menu:stats" },
        ],
        [{ text: "🏀 전체 경기 목록", callback_data: "menu:today" }],
      ],
    },
  };
}

async function buildComboRecommendation(mode, count, data, liveGames, patterns) {
  const legs = count === 3 ? 3 : 2;
  const labelN = legs === 3 ? "세폴(3폴더)" : "두폴(2폴더)";
  const preGames = data.today_predictions || [];
  const liveByPair = new Map();
  for (const lg of liveGames || []) liveByPair.set(`${lg.away_team}@${lg.home_team}`, lg);

  // 1) LIVE COMBO MODE
  if (mode === "live") {
    const active = (liveGames || []).filter((g) => g.state === "in");
    if (!active.length) {
      return {
        text: `🔴 현재 진행 중인 라이브 경기가 없어 <b>예정 경기 기준 ${labelN} 추천</b>으로 대신 보여드립니다!\n\n` +
          (await buildComboRecommendation("pre", legs, data, liveGames, patterns)).text,
        markup: buildMainMenuKeyboard(),
      };
    }

    // Fetch live boxscores in parallel for all active games (up to 8)
    const targetActive = active.slice(0, 8);
    const boxes = await Promise.all(
      targetActive.map((lg) => {
        const pg = preGames.find((x) => x.away_team === lg.away_team && x.home_team === lg.home_team);
        return fetchLiveBoxscore(lg, pg);
      })
    );

    const candidates = [];
    for (let i = 0; i < targetActive.length; i++) {
      const lg = targetActive[i];
      const box = boxes[i];
      const pg = preGames.find((x) => x.away_team === lg.away_team && x.home_team === lg.home_team);
      const pair = `${lg.away_ko}@${lg.home_ko}`;

      // Target next period name
      const nextPeriod = lg.period <= 1 ? "2Q" : (lg.is_halftime || lg.period === 2) ? "3Q" : lg.period === 3 ? "4Q" : "잔여구간";

      // Evaluate Live Shooting Regression / Pace Total spot
      if (box) {
        const totalSignal = box.reg_total_next_q; // negative => UNDER, positive => OVER
        const sideSignal = box.reg_home_margin_next_q; // positive => HOME, negative => AWAY
        const baseQ = lg.period <= 1 ? (pg?.quarters?.q2?.total || 56.5) : lg.period === 2 ? (pg?.quarters?.q3?.total || 56.5) : (pg?.quarters?.q4?.total || 54.5);
        const projNextTot = (baseQ + totalSignal).toFixed(1);

        if (Math.abs(totalSignal) >= 0.8) {
          const dir = totalSignal < 0 ? "언더" : "오버";
          const prob = Math.min(0.68, 0.52 + Math.abs(totalSignal) * 0.045);
          const why =
            totalSignal < 0
              ? `라이브 페이스 ${box.live_pace}(사전 ${box.pre_pace}) + 슈팅 과열(eFG ${lg.away_ko} ${box.away.efg_pct}% / ${lg.home_ko} ${box.home.efg_pct}%) → ${nextPeriod} 평균회귀 예상(약 ${projNextTot}점)`
              : `라이브 페이스 ${box.live_pace}(+${box.pace_diff} 빠름) + 저효율 슈팅 반등 여지 → ${nextPeriod} 다득점 흐름(약 ${projNextTot}점)`;
          candidates.push({
            game_key: `${lg.away_team}@${lg.home_team}`,
            score: Math.abs(totalSignal) * 2.2 + (prob - 0.5) * 10,
            prob,
            title: `${pair} <b>${nextPeriod} ${dir} 경향</b> (예상 ${projNextTot}점)`,
            live_status: `${lg.away_ko} ${lg.away_score}-${lg.home_score} ${lg.home_ko} (${lg.detail})`,
            reason: why,
          });
        }

        if (Math.abs(sideSignal) >= 0.7) {
          const pickKo = sideSignal > 0 ? lg.home_ko : lg.away_ko;
          const hotOpp = sideSignal > 0 ? `${lg.away_ko} eFG ${box.away.efg_pct}% 과열` : `${lg.home_ko} eFG ${box.home.efg_pct}% 과열`;
          const prob = Math.min(0.66, 0.52 + Math.abs(sideSignal) * 0.05);
          candidates.push({
            game_key: `${lg.away_team}@${lg.home_team}`,
            score: Math.abs(sideSignal) * 2.0 + (prob - 0.5) * 10,
            prob,
            title: `${pair} <b>${nextPeriod} ${pickKo} 플핸/사이드 우세</b>`,
            live_status: `${lg.away_ko} ${lg.away_score}-${lg.home_score} ${lg.home_ko} (${lg.detail})`,
            reason: `상대 슈팅 과열(${hotOpp}) 대비 슈팅 회귀 반격 시그널 (+${Math.abs(sideSignal).toFixed(1)}점 보정)`,
          });
        }
      }

      // Evaluate 7,013-game empirical conditional quarter bounceback (e.g. 3Q blowout -> 4Q trailing 60%!)
      if (patterns && lg.home_q.length >= 1) {
        if (lg.period === 3 || lg.period === 4) {
          const cumMgn = lg.home_score - lg.away_score;
          if (Math.abs(cumMgn) >= 10) {
            const mb = matchBucket(patterns.q3_to_q4?.by_cum_margin, cumMgn);
            if (mb && mb.trailing_bounceback_pct >= 54.0) {
              const trailKo = cumMgn > 0 ? lg.away_ko : lg.home_ko;
              const prob = mb.trailing_bounceback_pct / 100.0;
              candidates.push({
                game_key: `${lg.away_team}@${lg.home_team}`,
                score: (mb.trailing_bounceback_pct - 50) * 0.45,
                prob,
                title: `${pair} <b>4Q ${trailKo} 사이드(플핸) 반격</b>`,
                live_status: `${lg.away_ko} ${lg.away_score}-${lg.home_score} ${lg.home_ko} (${lg.detail})`,
                reason: `7,013경기 실증 [${mb.label}]: 뒤진 팀 4Q 반격 승률 ${mb.trailing_bounceback_pct}% (표본 ${mb.games}G)`,
              });
            }
          }
        } else if (lg.period === 2 && lg.home_q.length >= 1) {
          const q1Tot = (lg.home_q[0] || 0) + (lg.away_q[0] || 0);
          const tb = matchBucket(patterns.q1_to_q2?.by_total, q1Tot);
          if (tb && Math.abs(tb.delta_vs_league) >= 1.2) {
            const dir = tb.delta_vs_league > 0 ? "오버(기준선 58↓)" : "언더(기준선 56↑)";
            const prob = Math.max(tb.over_league_avg_pct, tb.under_league_avg_pct) / 100.0;
            candidates.push({
              game_key: `${lg.away_team}@${lg.home_team}`,
              score: Math.abs(tb.delta_vs_league) * 1.4,
              prob,
              title: `${pair} <b>2Q ${dir}</b> (역대 2Q평균 ${tb.avg_next_total}점)`,
              live_status: `${lg.away_ko} ${lg.away_score}-${lg.home_score} ${lg.home_ko} (${lg.detail})`,
              reason: `1Q ${q1Tot}점 [${tb.label}] 표본 ${tb.games}G 실증 (1Q 대비 하락 ${tb.drop_below_prev_pct}%)`,
            });
          }
        }
      }
    }

    // Deduplicate to 1 best pick per game, sorted by signal strength
    candidates.sort((a, b) => b.score - a.score);
    const chosen = [];
    const seenGames = new Set();
    for (const c of candidates) {
      if (seenGames.has(c.game_key)) continue;
      seenGames.add(c.game_key);
      chosen.push(c);
      if (chosen.length >= legs) break;
    }

    // If fewer than requested live edges, pad with strongest unstarted pre-game A-tier pick
    if (chosen.length < legs) {
      const preOnly = preGames
        .filter((g) => {
          const lg = liveByPair.get(`${g.away_team}@${g.home_team}`);
          return !lg || lg.state === "pre";
        })
        .sort((a, b) => (b.moneyline?.pick_prob || 0) - (a.moneyline?.pick_prob || 0));
      for (const g of preOnly) {
        const key = `${g.away_team}@${g.home_team}`;
        if (seenGames.has(key)) continue;
        seenGames.add(key);
        chosen.push({
          game_key: key,
          prob: g.moneyline.pick_prob,
          title: `${g.away_ko}@${g.home_ko} <b>${g.moneyline.pick_ko} 승</b> (경기 전 코어픽)`,
          live_status: `시작 예정 (${g.tipoff_kst})`,
          reason: `사전 AI 모델 승률 ${(g.moneyline.pick_prob * 100).toFixed(1)}% (${tierBadge(g.moneyline.tier)})`,
        });
        if (chosen.length >= legs) break;
      }
    }

    const combProb = chosen.reduce((acc, x) => acc * x.prob, 1.0);
    const lines = [
      `🔴 <b>실시간 라이브 ${labelN} AI 추천 조합</b>`,
      `*(진행 중 ${active.length}경기 실시간 페이스·야투율·7,013경기 실증 통합 스캔)*\n`,
    ];
    chosen.forEach((c, i) => {
      lines.push(
        `<b>${i + 1}폴.</b> ${c.title}\n` +
          `   ⏱️ ${c.live_status}\n` +
          `   💡 ${c.reason} (추정 확률 <b>${(c.prob * 100).toFixed(1)}%</b>)\n`
      );
    });
    lines.push(`📊 <b>조합 합산 추정 확률</b>: <b>${(combProb * 100).toFixed(1)}%</b> (적정 합산배당 ${(1 / Math.max(combProb, 0.05)).toFixed(2)}+)`);
    lines.push(`⚠️ 라이브 배당/기준선은 실시간 변동되므로, 진입 전 <code>팀명 2쿼+5.5 1.85 어때?</code>로 최종 EV 체크 추천!`);

    return {
      text: lines.join("\n"),
      markup: {
        inline_keyboard: [
          [
            { text: "🔄 실시간 조합 재스캔", callback_data: "menu:livecombo" },
            { text: "🎯 사전 경기 두폴", callback_data: "menu:combo" },
          ],
          [{ text: "🔴 전체 라이브 경기 보기", callback_data: "menu:live" }],
        ],
      },
    };
  }

  // 2) PRE-GAME COMBO MODE (only upcoming/unstarted games — STRICT BAN on <1.45 low-odds trash favorites!)
  const upcoming = preGames.filter((g) => {
    const lg = liveByPair.get(`${g.away_team}@${g.home_team}`);
    return !lg || lg.state === "pre";
  });
  const pool = upcoming.length >= legs ? upcoming : preGames;

  // Value combo: highest Spread / Total / playable ML (odds >= 1.45 & EV+) — 1 best pick per game!
  const valCands = [];
  for (const g of pool) {
    if (g.spread?.pick_ko && g.spread.edge_pts != null && (g.spread.cover_prob || 0) >= 0.53) {
      const ev = ((g.spread.cover_prob * 1.90) - 1.0) * 100.0;
      valCands.push({
        key: g.game_key,
        ev,
        prob: g.spread.cover_prob,
        odds: 1.90,
        text: `${g.away_ko}@${g.home_ko} → <b>${g.spread.pick_ko} ${fmtSign(g.spread.pick_line)}</b> (커버 ${fmtPct(g.spread.cover_prob)}, EV <b>+${ev.toFixed(1)}%</b>)`,
      });
    }
    if (g.total?.pick && g.total.edge_pts != null && (g.total.hit_prob || 0) >= 0.53) {
      const dir = g.total.pick === "OVER" ? "오버" : "언더";
      const ev = ((g.total.hit_prob * 1.90) - 1.0) * 100.0;
      valCands.push({
        key: g.game_key,
        ev,
        prob: g.total.hit_prob,
        odds: 1.90,
        text: `${g.away_ko}@${g.home_ko} → <b>${dir} ${g.total.market_total_line}</b> (예상 ${g.total.pred_total}, 확률 ${fmtPct(g.total.hit_prob)}, EV <b>+${ev.toFixed(1)}%</b>)`,
      });
    }
    const ml = g.moneyline || {};
    const mlOdds = ml.pick_team === g.home_team ? ml.home_ml_decimal : ml.away_ml_decimal;
    if (mlOdds && mlOdds >= 1.45 && ml.pick_prob) {
      const ev = (ml.pick_prob * mlOdds - 1.0) * 100.0;
      if (ev >= 1.5) {
        valCands.push({
          key: g.game_key,
          ev,
          prob: ml.pick_prob,
          odds: mlOdds,
          text: `${g.away_ko}@${g.home_ko} → <b>${ml.pick_ko} 승</b> @${mlOdds.toFixed(2)} (승률 ${fmtPct(ml.pick_prob)}, EV <b>+${ev.toFixed(1)}%</b>)`,
        });
      }
    }
  }
  valCands.sort((a, b) => b.ev - a.ev || b.prob - a.prob);
  const valChosen = [];
  const seen = new Set();
  for (const v of valCands) {
    if (seen.has(v.key)) continue;
    seen.add(v.key);
    valChosen.push(v);
    if (valChosen.length >= legs) break;
  }
  const valProb = valChosen.reduce((acc, v) => acc * v.prob, 1.0);
  const valEstOdds = valChosen.reduce((acc, v) => acc * v.odds, 1.0);

  // Quarter 1H/1Q sniper combo as 2nd option (zero 1.1~1.3 low-odds trash!)
  const qCands = [];
  for (const g of pool) {
    const h1 = g.quarters?.first_half;
    if (h1 && h1.pick_prob >= 0.60) {
      qCands.push({
        key: g.game_key,
        prob: h1.pick_prob,
        text: `${g.away_ko}@${g.home_ko} → <b>전반(1H) ${h1.pick_ko}</b> (${fmtPct(h1.pick_prob)}, 예상 ${h1.away}-${h1.home})`,
      });
    }
  }
  qCands.sort((a, b) => b.prob - a.prob);
  const qChosen = qCands.slice(0, legs);
  const qProb = qChosen.reduce((acc, x) => acc * x.prob, 1.0);

  const lines = [
    `🎯 <b>오늘의 NBA 실전 밸류 ${labelN} 추천</b> (${upcoming.length ? `미시작 ${upcoming.length}경기` : `전체 ${pool.length}경기`} · <i>1.45↓ 똥배 제외</i>)`,
  ];

  if (valChosen.length) {
    lines.push(`\n🔥 <b>[실전 밸류 ${labelN} — 핸디·언오버·밸류승 최고 EV]</b>`);
    valChosen.forEach((v, i) => lines.push(`${i + 1}폴. ${v.text}`));
    lines.push(`• 합산 적중률 <b>${(valProb * 100).toFixed(1)}%</b> | 예상 합산배당 ~<b>${valEstOdds.toFixed(2)}배</b> (적정 ${(1 / Math.max(valProb, 0.05)).toFixed(2)}+)`);
  } else {
    lines.push(`\n⚠️ 오늘은 EV+ 조건을 충족하는 핸디·언오버 조합 자리가 부족합니다. 무리한 진입보다 라이브 체크 추천!`);
  }

  if (qChosen.length >= 2) {
    lines.push(`\n⏱️ <b>[전반(1H) 스나이퍼 ${labelN}]</b>`);
    qChosen.forEach((v, i) => lines.push(`${i + 1}폴. ${v.text}`));
    lines.push(`• 합산 적중률 <b>${(qProb * 100).toFixed(1)}%</b> (적정 ${(1 / Math.max(qProb, 0.05)).toFixed(2)}+)`);
  }

  return {
    text: lines.join("\n"),
    markup: {
      inline_keyboard: [
        [
          { text: "🔴 실시간 라이브 두폴", callback_data: "menu:livecombo" },
          { text: "🔥 A등급 픽 전체", callback_data: "menu:tierA" },
        ],
        [{ text: "🏀 오늘 경기 목록", callback_data: "menu:today" }],
      ],
    },
  };
}

function buildLiveListMessage(liveGames) {
  const active = liveGames.filter((g) => g.state === "in");
  const finished = liveGames.filter((g) => g.state === "post");
  const list = active.length ? active : finished.slice(0, 8);

  if (!list.length) {
    return {
      text: "🔴 현재 진행 중이거나 방금 종료된 NBA 경기가 없습니다.\n예: <code>산왕 2쿼+5.5 1.64 어때?</code> 처럼 배당·핸디 질문을 보내면 사전 모델 기준으로도 즉시 EV 계산해 드립니다!",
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
    ? `🔴 <b>실시간 진행 중 NBA 경기 (${active.length}경기)</b>\n경기를 누르면 <b>실시간 페이스·야투율·슈팅과열 진단 + 7,013경기 다음 쿼터 실증 패턴</b>을 바로 보여드립니다!`
    : `✅ <b>방금 종료된 경기 목록</b> (진행 중 경기 없음)`;
  return { text: title, markup: { inline_keyboard: rows } };
}

function parseClockMinutes(clockStr) {
  const s = String(clockStr || "0:00");
  if (s.includes(":")) {
    const [m, sec] = s.split(":").map(Number);
    return (m || 0) + (sec || 0) / 60.0;
  }
  return Number(s || 0) / 60.0;
}

/**
 * Slim 10-line live betting card showing BOTH:
 *  1) Current/Next Quarter Guide (side + O/U entry cutoff)
 *  2) Full-Game Guide (side + O/U entry cutoff)
 *  3) Concise 2-line core reason
 * Detailed boxscore & 7,013-game sample stats are moved behind the [📊 상세 스탯] button.
 */
function buildLiveAutoRecommendation(lg, preGame, patterns, liveBox) {
  if (!lg || lg.state !== "in") return null;

  const hKo = lg.home_ko;
  const aKo = lg.away_ko;
  const elapsed = calcElapsedMinutes(lg);
  const remMin = Math.max(1.0, 48.0 - Math.min(47.0, elapsed));
  const remFrac = remMin / 48.0;

  const curHomeMgn = lg.home_score - lg.away_score;
  const curTot = lg.home_score + lg.away_score;
  const preHomeMgn = Number(preGame?.pred_margin_home || 0);
  const preTot = Number(preGame?.pred_total || 222.0);
  const preLineTot = Number(preGame?.total?.market_total_line || preTot);
  const preLineHomeSpread = preGame?.spread?.market_home_spread != null ? Number(preGame.spread.market_home_spread) : -preHomeMgn;

  const regHomeMgnRem = liveBox ? liveBox.reg_home_margin_next_q * (remFrac * 3.0) : 0;
  const regTotRem = liveBox ? liveBox.reg_total_next_q * (remFrac * 3.0) : 0;

  // --- A) FULL GAME PROJECTION ---
  const fairFinalHomeMgn = curHomeMgn + preHomeMgn * remFrac + regHomeMgnRem;
  const fairFinalTot = curTot + preTot * remFrac + regTotRem;
  const naiveLinearTot = elapsed >= 6 ? curTot + (curTot / elapsed) * remMin : preLineTot;
  const marketProxyTot = 0.45 * naiveLinearTot + 0.55 * (curTot + preLineTot * remFrac);
  const marketProxyHomeMgn = curHomeMgn + (-preLineHomeSpread) * remFrac;

  const sideEdgeHome = fairFinalHomeMgn - marketProxyHomeMgn;
  const totEdgeOver = fairFinalTot - marketProxyTot;

  const fgFavorHome = sideEdgeHome >= 0;
  const fgSideTeam = fgFavorHome ? hKo : aKo;
  const fgSideCurMgn = fgFavorHome ? curHomeMgn : -curHomeMgn;
  const fgSideFairMgn = fgFavorHome ? fairFinalHomeMgn : -fairFinalHomeMgn;
  const fgHandi = fgSideCurMgn > 0 ? "마핸" : fgSideCurMgn < 0 ? "플핸" : "승";
  const fgSideCut = Math.round((-fgSideFairMgn + 1.5) * 2) / 2;
  const fgSideTier = Math.abs(sideEdgeHome) >= 3.2 ? "🔥A" : Math.abs(sideEdgeHome) >= 1.6 ? "✅B" : "⚪관망";

  const fgLeanOver = totEdgeOver >= 0;
  const fgOuDir = fgLeanOver ? "오버" : "언더";
  const fgFairTotR = Math.round(fairFinalTot * 2) / 2;
  const fgTotCut = fgLeanOver ? fgFairTotR - 1.5 : fgFairTotR + 1.5;
  const fgOuTier = Math.abs(totEdgeOver) >= 4.5 ? "🔥A" : Math.abs(totEdgeOver) >= 2.2 ? "✅B" : "⚪관망";

  // Actual live full-game win probability!
  const liveSigmaFull = Math.max(2.5, 14.8 * Math.sqrt(remFrac));
  const liveHomeWinProb = Math.max(0.001, Math.min(0.999, normalCdf(fairFinalHomeMgn / liveSigmaFull)));
  const liveAwayWinProb = 1.0 - liveHomeWinProb;
  const liveWinLine = liveHomeWinProb >= 0.5
    ? `${hKo} <b>${(liveHomeWinProb * 100).toFixed(1)}%</b> vs ${aKo} ${(liveAwayWinProb * 100).toFixed(1)}%`
    : `${aKo} <b>${(liveAwayWinProb * 100).toFixed(1)}%</b> vs ${hKo} ${(liveHomeWinProb * 100).toFixed(1)}%`;

  // --- B) ACTIVE OR UPCOMING QUARTER GUIDE ---
  const remQMin = lg.is_halftime ? 0 : parseClockMinutes(lg.clock);
  const p = Math.max(1, Math.min(4, lg.period));
  const isMidQuarter = !lg.is_halftime && remQMin >= 2.5 && lg.period <= 4;
  const targetQNum = isMidQuarter ? p : Math.min(4, p + (lg.is_halftime ? 1 : (remQMin < 2.5 ? 1 : 0)));
  const targetQKey = `q${targetQNum}`;
  const qTitle = isMidQuarter ? `${targetQNum}Q 가이드 (남은 ${lg.clock})` : `다음 ${targetQNum}Q 가이드`;

  // Base full-quarter expectation from pre-game model + 7,013-game conditional stats + live boxscore
  const preQObj = preGame?.quarters?.[targetQKey];
  let baseQTot = Number(preQObj?.total || (targetQNum === 4 ? 54.5 : 56.5));
  let baseQHomeMgn = Number(preQObj?.margin_home || preHomeMgn * 0.25);
  let patternBullet = "";

  if (patterns) {
    if (targetQNum === 2 && lg.home_q.length >= 1) {
      const q1Tot = (lg.home_q[0] || 0) + (lg.away_q[0] || 0);
      const q1Mgn = (lg.home_q[0] || 0) - (lg.away_q[0] || 0);
      const tb = matchBucket(patterns.q1_to_q2?.by_total, q1Tot);
      const mb = matchBucket(patterns.q1_to_q2?.by_margin, q1Mgn);
      if (tb) {
        baseQTot = 0.52 * baseQTot + 0.48 * tb.avg_next_total;
        patternBullet = `1Q ${q1Tot}점 구간 역대 2Q 평균 ${tb.avg_next_total}점 (1Q대비 하락 ${tb.drop_below_prev_pct}%)`;
      }
      if (mb) baseQHomeMgn = 0.55 * baseQHomeMgn + 0.45 * mb.avg_next_margin_home;
    } else if (targetQNum === 3 && lg.home_q.length >= 2) {
      const h1Tot = (lg.home_q[0] || 0) + (lg.away_q[0] || 0) + (lg.home_q[1] || 0) + (lg.away_q[1] || 0);
      const h1Mgn = ((lg.home_q[0] || 0) - (lg.away_q[0] || 0)) + ((lg.home_q[1] || 0) - (lg.away_q[1] || 0));
      const tb = matchBucket(patterns.h1_to_q3?.by_total, h1Tot);
      const mb = matchBucket(patterns.h1_to_q3?.by_margin, h1Mgn);
      if (tb) {
        baseQTot = 0.52 * baseQTot + 0.48 * tb.avg_next_total;
        patternBullet = `전반 ${h1Tot}점 구간 역대 3Q 평균 ${tb.avg_next_total}점 (오버 ${tb.over_league_avg_pct}%)`;
      }
      if (mb) baseQHomeMgn = 0.55 * baseQHomeMgn + 0.45 * mb.avg_next_margin_home;
    } else if (targetQNum === 4 && lg.home_q.length >= 3) {
      const q3Tot = (lg.home_q[2] || 0) + (lg.away_q[2] || 0);
      const tb = matchBucket(patterns.q3_to_q4?.by_total, q3Tot);
      const mb = matchBucket(patterns.q3_to_q4?.by_cum_margin, curHomeMgn);
      if (tb) baseQTot = 0.52 * baseQTot + 0.48 * tb.avg_next_total;
      if (mb) {
        baseQHomeMgn = 0.35 * baseQHomeMgn + 0.65 * mb.avg_next_margin_home;
        if (Math.abs(curHomeMgn) >= 8) {
          patternBullet = `3Q 누적 ${Math.abs(curHomeMgn)}점차 역대 4Q 뒤진팀 반격률 ${mb.trailing_bounceback_pct}%`;
        }
      }
    }
  }

  if (liveBox) {
    baseQTot += liveBox.reg_total_next_q;
    baseQHomeMgn += liveBox.reg_home_margin_next_q;
  }

  // If mid-quarter, blend current quarter actual score + remaining quarter time!
  let fairQTot = baseQTot;
  let fairQHomeMgn = baseQHomeMgn;
  let qOuLeanOver = baseQTot >= Number(preQObj?.total || 56.5);
  let qCurHomeMgn = 0;

  if (isMidQuarter && lg.home_q.length >= p) {
    const curQH = lg.home_q[p - 1] || 0;
    const curQA = lg.away_q[p - 1] || 0;
    const qRemFrac = remQMin / 12.0;
    const qElapMin = Math.max(0.5, 12.0 - remQMin);
    qCurHomeMgn = curQH - curQA;
    fairQTot = (curQH + curQA) + baseQTot * qRemFrac;
    fairQHomeMgn = qCurHomeMgn + baseQHomeMgn * qRemFrac;
    const naiveQTot = (curQH + curQA) * (12.0 / qElapMin);
    const qMarketProxy = 0.4 * naiveQTot + 0.6 * ((curQH + curQA) + Number(preQObj?.total || 56.5) * qRemFrac);
    qOuLeanOver = fairQTot >= qMarketProxy;
  }

  const qFavorHome = fairQHomeMgn >= 0;
  const qSideTeam = qFavorHome ? hKo : aKo;
  const qSideFairMgn = qFavorHome ? fairQHomeMgn : -fairQHomeMgn;
  const qSideCurMgn = qFavorHome ? qCurHomeMgn : -qCurHomeMgn;
  const qHandi = isMidQuarter
    ? (qSideCurMgn > 0 ? "마핸" : qSideCurMgn < 0 ? "플핸" : "승")
    : (qSideFairMgn >= 1.5 ? "마핸" : "플핸/승");
  const qSideCut = Math.round((-qSideFairMgn + 1.0) * 2) / 2;
  const qSideTier = qSideFairMgn >= 2.8 ? "🔥A" : qSideFairMgn >= 1.4 ? "✅B" : "⚪";

  const qFairTotR = Math.round(fairQTot * 2) / 2;
  const qOuDir = qOuLeanOver ? "오버" : "언더";
  const qTotCut = qOuLeanOver ? qFairTotR - 1.0 : qFairTotR + 1.0;
  const qOuDiff = Math.abs(fairQTot - Number(preQObj?.total || 56.5));
  const qOuTier = qOuDiff >= 2.5 ? "🔥A" : qOuDiff >= 1.2 ? "✅B" : "⚪";

  // --- C) CONCISE 2-LINE REASON ---
  const bullets = [];
  if (liveBox) {
    const paceTag = liveBox.pace_diff >= 3.5 ? "빠름" : liveBox.pace_diff <= -3.5 ? "느림" : "보통";
    const hotParts = [];
    if (liveBox.away_efg_over >= 7) hotParts.push(`${aKo} eFG ${liveBox.away.efg_pct}% 과열`);
    else if (liveBox.away_efg_over <= -7) hotParts.push(`${aKo} eFG ${liveBox.away.efg_pct}% 난조`);
    if (liveBox.home_efg_over >= 7) hotParts.push(`${hKo} eFG ${liveBox.home.efg_pct}% 과열`);
    else if (liveBox.home_efg_over <= -7) hotParts.push(`${hKo} eFG ${liveBox.home.efg_pct}% 난조`);
    bullets.push(`• 페이스 ${liveBox.live_pace}(${paceTag})` + (hotParts.length ? ` · ${hotParts.join(", ")}` : ` · 양팀 슈팅 정상(eFG ${liveBox.away.efg_pct}%/${liveBox.home.efg_pct}%)`));
  }
  if (patternBullet) bullets.push(`• ${patternBullet}`);
  if (!bullets.length) bullets.push(`• 잔여 ${remMin.toFixed(0)}분 사전모델+라이브 보정 기준`);

  const fgSideSummary =
    Math.abs(curHomeMgn) >= 18 && remMin <= 10
      ? `• 사이드(⚪가비지): 승패 사실상 확정 (풀게임 핸디 비추천)`
      : `• 사이드(${fgSideTier}): <b>${fgSideTeam} ${fgHandi}</b> (적정 ${fmtSign(fgSideFairMgn)} · ${fmtSign(fgSideCut)}↑ 진입)`;

  return [
    `📊 <b>실시간 승률</b>: ${liveWinLine}`,
    `\n⏱️ <b>${qTitle}</b>`,
    `• 사이드(${qSideTier}): <b>${qSideTeam} ${qHandi}</b> (예상 ${fmtSign(qSideFairMgn)} · ${fmtSign(qSideCut)}↑ 진입)`,
    `• 언오버(${qOuTier}): <b>${targetQNum}Q ${qOuDir}</b> (예상 <b>${qFairTotR.toFixed(1)}점</b> · ${qTotCut.toFixed(1)}${qOuLeanOver ? "↓ 오버" : "↑ 언더"})`,
    `\n🏁 <b>풀게임 가이드</b>`,
    fgSideSummary,
    `• 언오버(${fgOuTier}): <b>풀게임 ${fgOuDir}</b> (적정 <b>${fgFairTotR.toFixed(1)}점</b> · ${fgTotCut.toFixed(1)}${fgLeanOver ? "↓ 오버" : "↑ 언더"})`,
    `\n📌 <b>핵심 근거</b>\n${bullets.slice(0, 2).join("\n")}`,
  ].join("\n");
}

function formatLiveAnalysis(lg, preGame, patterns, liveBox = null) {
  const h = lg.home_team, a = lg.away_team;
  const hKo = lg.home_ko, aKo = lg.away_ko;

  const qLine = lg.home_q.length
    ? lg.home_q.map((hv, idx) => `${idx + 1}Q ${lg.away_q[idx] ?? 0}-${hv}`).join(" | ")
    : "";

  const lines = [
    `🔴 <b>${aKo} ${lg.away_score} - ${lg.home_score} ${hKo}</b> (${escHtml(lg.detail)})`,
  ];
  if (qLine) lines.push(`<code>${qLine}</code>`);

  const autoRec = buildLiveAutoRecommendation(lg, preGame, patterns, liveBox);
  if (autoRec) {
    lines.push(`\n${autoRec}`);
  } else {
    lines.push(`\n✅ 종료된 경기입니다.`);
  }

  const key = `${a}@${h}`;
  const markup = {
    inline_keyboard: [
      [
        { text: "🔄 새로고침", callback_data: `live:${key}` },
        { text: "📊 상세 스탯", callback_data: `livedetail:${key}` },
        { text: "🤖 AI 의견", callback_data: `liveai:${key}` },
      ],
      [
        { text: "🔴 다른 라이브", callback_data: "menu:live" },
        { text: "🎯 실시간 두폴", callback_data: "menu:livecombo" },
      ],
    ],
  };
  return { text: lines.join("\n"), markup };
}

function formatLiveDetailStats(lg, preGame, patterns, liveBox = null) {
  const h = lg.home_team, a = lg.away_team;
  const hKo = lg.home_ko, aKo = lg.away_ko;
  const lines = [
    `📊 <b>[상세 스탯] ${aKo} ${lg.away_score} - ${lg.home_score} ${hKo}</b> (${escHtml(lg.detail)})`,
  ];

  if (liveBox) {
    lines.push(
      `\n⚡ <b>실시간 박스스코어 (페이스 ${liveBox.live_pace} / 사전 ${liveBox.pre_pace})</b>\n` +
        `• ${aKo}: FG ${liveBox.away.fg}(${liveBox.away.fg_pct}%) | 3P ${liveBox.away.fg3}(${liveBox.away.fg3_pct}%) | eFG ${liveBox.away.efg_pct}% | FT ${liveBox.away.ft} | TOV ${liveBox.away.tov}\n` +
        `• ${hKo}: FG ${liveBox.home.fg}(${liveBox.home.fg_pct}%) | 3P ${liveBox.home.fg3}(${liveBox.home.fg3_pct}%) | eFG ${liveBox.home.efg_pct}% | FT ${liveBox.home.ft} | TOV ${liveBox.home.tov}`
    );
    if (liveBox.flags.length) lines.push(liveBox.flags.map((f) => `• ${f}`).join("\n"));
  }

  if (patterns && lg.home_q.length >= 1) {
    const q1Tot = (lg.home_q[0] || 0) + (lg.away_q[0] || 0);
    const q1Mgn = (lg.home_q[0] || 0) - (lg.away_q[0] || 0);
    const tb = matchBucket(patterns.q1_to_q2?.by_total, q1Tot);
    const mb = matchBucket(patterns.q1_to_q2?.by_margin, q1Mgn);
    lines.push(`\n📈 <b>역대 7,013경기 실증 참고</b>`);
    if (tb) lines.push(`• 1Q ${q1Tot}점(${tb.games}G): 2Q 평균 ${tb.avg_next_total}점, 하락 ${tb.drop_below_prev_pct}%, 리그오버 ${tb.over_league_avg_pct}%`);
    if (mb) lines.push(`• 1Q 마진 ${fmtSign(q1Mgn)}(${mb.games}G): 2Q ${hKo} ${mb.home_win_next_pct}% vs ${aKo} ${mb.away_win_next_pct}% (반격 ${mb.trailing_bounceback_pct}%)`);
    if (lg.home_q.length >= 2) {
      const h1Tot = q1Tot + (lg.home_q[1] || 0) + (lg.away_q[1] || 0);
      const tb3 = matchBucket(patterns.h1_to_q3?.by_total, h1Tot);
      if (tb3) lines.push(`• 전반 ${h1Tot}점(${tb3.games}G): 3Q 평균 ${tb3.avg_next_total}점 (오버 ${tb3.over_league_avg_pct}%)`);
    }
    const htc = patterns.team_conditional?.[h], atc = patterns.team_conditional?.[a];
    if (htc && atc && q1Mgn !== 0) {
      const hs = q1Mgn > 0 ? htc.after_q1_lead : htc.after_q1_trail;
      const as = q1Mgn < 0 ? atc.after_q1_lead : atc.after_q1_trail;
      lines.push(`• 최근 2시즌 2Q 성향: ${hKo} ${hs.win_pct}%(${fmtSign(hs.avg_margin)}) / ${aKo} ${as.win_pct}%(${fmtSign(as.avg_margin)})`);
    }
  }

  if (preGame) {
    lines.push(`\n📌 사전 AI: ${aKo} ${Math.round(preGame.pred_away_score)}-${Math.round(preGame.pred_home_score)} ${hKo} (기준총점 ${preGame.total?.market_total_line ?? "-"})`);
  }

  const key = `${a}@${h}`;
  return {
    text: lines.join("\n"),
    markup: {
      inline_keyboard: [
        [
          { text: "⬅️ 요약 카드로", callback_data: `live:${key}` },
          { text: "🤖 AI 의견", callback_data: `liveai:${key}` },
        ],
      ],
    },
  };
}

function buildGameListMessage(data) {
  const games = data.today_predictions || [];
  if (!games.length) return { text: "오늘은 예정된 NBA 경기가 없습니다.", markup: buildMainMenuKeyboard() };
  const rows = [];
  for (let i = 0; i < games.length; i++) {
    const g = games[i];
    const timeShort = (g.tipoff_kst || "").replace(" KST", "").slice(-5);
    rows.push([{ text: `${g.away_ko} @ ${g.home_ko} (${timeShort || g.us_date.slice(5)})`, callback_data: `game:${i}` }]);
  }
  rows.push([
    { text: "🔴 실시간 라이브", callback_data: "menu:live" },
    { text: "🔥 A등급 픽", callback_data: "menu:tierA" },
  ]);
  return {
    text: `🏀 <b>오늘의 NBA 경기 목록</b> (${data.slate_date}, ${games.length}경기)\n경기를 터치해 상세 분석과 쿼터 예상을 확인하세요!`,
    markup: { inline_keyboard: rows },
  };
}

function formatGameDetail(g, idx, preLive = null) {
  const ml = g.moneyline || {}, sp = g.spread || {}, tot = g.total || {}, ctx = g.context || {}, q = g.quarters, ds = g.deep_stats;
  const lines = [
    `🏀 <b>${g.away_ko}(${g.away_team}) @ ${g.home_ko}(${g.home_team})</b>`,
    `🕒 ${g.tipoff_kst || g.us_date} | 라인: ${escHtml(g.odds_source || "-")}`,
    `📈 전력: ${g.away_ko} ${g.away_record || ""} (Elo ${g.elo_away}) vs ${g.home_ko} ${g.home_record || ""} (Elo ${g.elo_home})`,
    `\n🎯 <b>AI 예상 스코어: ${g.away_ko} ${Math.round(g.pred_away_score)} - ${Math.round(g.pred_home_score)} ${g.home_ko}</b> (총점 ${g.pred_total})`,
    `• 승패: <b>${ml.pick_ko} 승</b> (${tierBadge(ml.tier)}, ${fmtPct(ml.pick_prob)}${ml.edge_pct != null ? `, 엣지 ${fmtSign(ml.edge_pct)}%` : ""})`,
    sp.pick_ko && sp.market_home_spread != null
      ? `• 핸디: <b>${sp.pick_ko} ${fmtSign(sp.pick_line)}</b> (${tierBadge(sp.tier)}, 커버 ${fmtPct(sp.cover_prob)}, 엣지 ${sp.edge_pts}점)`
      : `• 핸디: 예상 마진 ${g.home_ko} ${fmtSign(sp.pred_home_margin)}`,
    tot.pick && tot.market_total_line != null
      ? `• 언오버: <b>${tot.pick === "OVER" ? "오버" : "언더"} ${tot.market_total_line}</b> (${tierBadge(tot.tier)}, 예상 ${tot.pred_total}, 확률 ${fmtPct(tot.hit_prob)})`
      : `• 언오버: 예상 총점 ${tot.pred_total}`,
  ];
  if (q) lines.push(`\n⏱️ <b>쿼터 요약</b>: 1Q <b>${q.q1.pick_ko}</b> (${q.q1.away}-${q.q1.home}) | 전반(1H) <b>${q.first_half.pick_ko}</b> (${q.first_half.away}-${q.first_half.home}, 총 ${q.first_half.total})`);
  const ms = g.market_signals;
  if (ms) {
    const msLines = [];
    if (ms.open_spread_home != null && ms.close_spread_home != null) {
      const sm = ms.spread_move ? ` (${fmtSign(ms.spread_move)})` : "";
      const tm = (ms.open_total != null && ms.close_total != null)
        ? ` | 총점 ${ms.open_total}→${ms.close_total}${ms.total_move ? `(${fmtSign(ms.total_move)})` : ""}`
        : "";
      msLines.push(`• 배당무빙: 핸디 ${fmtSign(ms.open_spread_home)}→${fmtSign(ms.close_spread_home)}${sm}${tm}`);
    }
    if (ms.pinnacle_home_prob != null && ms.soft_home_prob != null) {
      const shDiff = ms.sharp_prob_diff_pp != null ? ` (차이 ${fmtSign(ms.sharp_prob_diff_pp)}%p)` : "";
      msLines.push(`• 피나클 샤프 vs 소프트: 홈 ${(ms.pinnacle_home_prob * 100).toFixed(1)}% vs ${(ms.soft_home_prob * 100).toFixed(1)}%${shDiff}`);
    }
    const metaParts = [];
    if (ms.ats_away || ms.ats_home) metaParts.push(`ATS ${g.away_ko} ${ms.ats_away || "-"} · ${g.home_ko} ${ms.ats_home || "-"}`);
    if (ms.referees?.length) metaParts.push(`심판 ${ms.referees.slice(0, 2).join("·")}${ms.ref_ou_lean && ms.ref_ou_lean !== "NEUTRAL" ? `(${ms.ref_ou_lean})` : ""}`);
    if (ms.a_eastbound_jetlag >= 2) metaParts.push(`${g.away_ko} 서→동 시차+${ms.a_eastbound_jetlag}h`);
    if (metaParts.length) msLines.push(`• ${metaParts.join(" | ")}`);
    if (ms.tags?.length) msLines.push(`• 🔥 <b>${escHtml(ms.tags.slice(0, 2).join(" · "))}</b>`);
    if (msLines.length) lines.push(`\n⚡ <b>시장·프로 시그널</b>\n` + msLines.join("\n"));
  }
  if (preLive) {
    const plLines = [];
    if (preLive.late_changes?.length) {
      plLines.push(`• 🚨 <b>직전 변동</b>: ${escHtml(preLive.late_changes.join(", "))}`);
    }
    if (preLive.live_spread_home != null && preLive.late_spread_shift != null && Math.abs(preLive.late_spread_shift) >= 1.0) {
      plLines.push(`• 📉 <b>실시간 라인</b>: 핸디 ${fmtSign(preLive.live_spread_home)} (오전대비 ${fmtSign(preLive.late_spread_shift)}p) · 총점 ${preLive.live_total ?? "-"}`);
    }
    const aInj = [...(preLive.away_out || []), ...(preLive.away_gtd || [])];
    const hInj = [...(preLive.home_out || []), ...(preLive.home_gtd || [])];
    if (aInj.length) plLines.push(`• ${g.away_ko} 결장/GTD: ${escHtml(aInj.slice(0, 5).join(", "))}`);
    if (hInj.length) plLines.push(`• ${g.home_ko} 결장/GTD: ${escHtml(hInj.slice(0, 5).join(", "))}`);
    if (preLive.away_starters?.length === 5 && preLive.home_starters?.length === 5) {
      plLines.push(`• 📋 선발(${g.away_ko}): ${escHtml(preLive.away_starters.join(", "))}`);
      plLines.push(`• 📋 선발(${g.home_ko}): ${escHtml(preLive.home_starters.join(", "))}`);
    }
    if (plLines.length) lines.push(`\n🏥 <b>방금 시점 결장 · 선발 · 최신 배당</b>\n` + plLines.join("\n"));
  }
  if (ds?.reasons?.length) lines.push(`\n💡 <b>핵심 근거</b>\n` + ds.reasons.map((r) => `• ${escHtml(r)}`).join("\n"));
  if (ds?.team_compare) {
    const a = ds.team_compare.away, h = ds.team_compare.home;
    lines.push(
      `\n📊 <b>최근 10경기 지표 (예상 페이스 ${ctx.exp_pace})</b>\n` +
        `• ${g.away_ko}: ORtg ${a.ortg_10} / DRtg ${a.drtg_10} / Net ${fmtSign(a.netrtg_10)} / eFG ${a.efg_pct_10}%\n` +
        `• ${g.home_ko}: ORtg ${h.ortg_10} / DRtg ${h.drtg_10} / Net ${fmtSign(h.netrtg_10)} / eFG ${h.efg_pct_10}%`
    );
  }
  const markup = {
    inline_keyboard: [
      [
        { text: "🔴 실시간 라이브·슈팅분석", callback_data: `live:${g.away_team}@${g.home_team}` },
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
  if (!q) return { text: "쿼터 데이터가 없습니다.", markup: buildMainMenuKeyboard() };
  const ap = q.away_profile || {}, hp = q.home_profile || {};
  const tTag = (o) => (o?.tier ? ` ${tierBadge(o.tier)}` : "");
  const lines = [
    `⏱️ <b>${g.away_ko} @ ${g.home_ko} 전용 ML 쿼터 예측</b> (${g.tipoff_kst || g.us_date})`,
    q.best_quarter_pick
      ? `🎯 <b>최우선 쿼터 픽: [${q.best_quarter_pick.label}] ${q.best_quarter_pick.pick_ko}</b> (${fmtPct(q.best_quarter_pick.pick_prob)}${tTag(q.best_quarter_pick)})\n`
      : "",
    `• <b>1Q</b>: ${g.away_ko} ${q.q1.away}-${q.q1.home} ${g.home_ko} (총 ${q.q1.total}) → <b>${q.q1.pick_ko}</b> ${fmtPct(q.q1.pick_prob)}${tTag(q.q1)}`,
    `• <b>2Q</b>: ${g.away_ko} ${q.q2.away}-${q.q2.home} ${g.home_ko} (총 ${q.q2.total}) → <b>${q.q2.pick_ko}</b> ${fmtPct(q.q2.pick_prob)}${tTag(q.q2)}`,
    `• <b>전반(1H)</b>: ${g.away_ko} <b>${q.first_half.away}-${q.first_half.home}</b> ${g.home_ko} (총 <b>${q.first_half.total}</b>) → <b>${q.first_half.pick_ko}</b> ${fmtPct(q.first_half.pick_prob)}${tTag(q.first_half)}`,
    `• <b>3Q</b>: ${g.away_ko} ${q.q3.away}-${q.q3.home} ${g.home_ko} (총 ${q.q3.total}) → <b>${q.q3.pick_ko}</b> ${fmtPct(q.q3.pick_prob)}${tTag(q.q3)}`,
    `• <b>4Q</b>: ${g.away_ko} ${q.q4.away}-${q.q4.home} ${g.home_ko} (총 ${q.q4.total}) → <b>${q.q4.pick_ko}</b> ${fmtPct(q.q4.pick_prob)}${tTag(q.q4)}`,
    `• <b>후반(2H)</b>: ${g.away_ko} <b>${q.second_half.away}-${q.second_half.home}</b> ${g.home_ko} (총 <b>${q.second_half.total}</b>) → <b>${q.second_half.pick_ko}</b> ${fmtPct(q.second_half.pick_prob)}${tTag(q.second_half)}`,
    `\n📊 <b>최근 20G 실제 쿼터 평균 (득점/마진)</b>`,
    `• ${g.away_ko}: 1Q ${ap.avg_for?.[0]}(${fmtSign(ap.avg_margin?.[0])}) | 2Q ${ap.avg_for?.[1]}(${fmtSign(ap.avg_margin?.[1])}) | 3Q ${ap.avg_for?.[2]}(${fmtSign(ap.avg_margin?.[2])}) | 4Q ${ap.avg_for?.[3]}(${fmtSign(ap.avg_margin?.[3])})`,
    `• ${g.home_ko}: 1Q ${hp.avg_for?.[0]}(${fmtSign(hp.avg_margin?.[0])}) | 2Q ${hp.avg_for?.[1]}(${fmtSign(hp.avg_margin?.[1])}) | 3Q ${hp.avg_for?.[2]}(${fmtSign(hp.avg_margin?.[2])}) | 4Q ${hp.avg_for?.[3]}(${fmtSign(hp.avg_margin?.[3])})`,
  ].filter(Boolean);
  return {
    text: lines.join("\n"),
    markup: {
      inline_keyboard: [
        [
          { text: "🔴 실시간 가이드", callback_data: `live:${g.away_team}@${g.home_team}` },
          { text: "⏱️ 오늘 쿼터 스나이퍼", callback_data: "menu:qpicks" },
        ],
        [{ text: "⬅️ 전체 경기 목록", callback_data: "menu:today" }],
      ],
    },
  };
}

function formatTierA(data) {
  const games = data.today_predictions || [];
  const spList = [], totList = [], mlList = [], qList = [];

  for (const g of games) {
    const m = `${g.away_ko}@${g.home_ko}`;

    // 1) Spread: A-tier OR strong B-tier (cover >= 55% => EV +4.5%+ at 1.90!)
    if (g.spread?.pick_ko && g.spread.market_home_spread != null) {
      const cp = Number(g.spread.cover_prob || 0);
      if (g.spread.tier === "A" || cp >= 0.55) {
        const ev = (cp * 1.90 - 1.0) * 100.0;
        const badge = g.spread.tier === "A" ? "🔥A" : "✅B+";
        spList.push({
          ev,
          line: `• ${badge} <b>${g.spread.pick_ko} ${fmtSign(g.spread.pick_line)}</b> (커버 ${fmtPct(cp)} · 1.90기준 EV <b>+${ev.toFixed(1)}%</b>) — ${m}`,
        });
      }
    }

    // 2) Over/Under: A-tier OR strong B-tier (hit >= 55% => EV +4.5%+ at 1.90!)
    if (g.total?.pick && g.total.market_total_line != null) {
      const hp = Number(g.total.hit_prob || 0);
      if (g.total.tier === "A" || hp >= 0.55) {
        const ev = (hp * 1.90 - 1.0) * 100.0;
        const badge = g.total.tier === "A" ? "🔥A" : "✅B+";
        const dir = g.total.pick === "OVER" ? "오버" : "언더";
        totList.push({
          ev,
          line: `• ${badge} <b>${dir} ${g.total.market_total_line}</b> (예상 ${g.total.pred_total} · 확률 ${fmtPct(hp)} · EV <b>+${ev.toFixed(1)}%</b>) — ${m}`,
        });
      }
    }

    // 3) Moneyline: STRICT BAN on < 1.45 low-odds trash favorites & negative-EV picks!
    const ml = g.moneyline || {};
    const pickOdds = ml.pick_team === g.home_team ? ml.home_ml_decimal : ml.away_ml_decimal;
    if (pickOdds && pickOdds >= 1.45 && ml.pick_prob) {
      const ev = (ml.pick_prob * pickOdds - 1.0) * 100.0;
      if (ev >= 2.0) {
        mlList.push({
          ev,
          line: `• 🔥 <b>${ml.pick_ko} 승</b> @<b>${pickOdds.toFixed(2)}배</b> (승률 ${fmtPct(ml.pick_prob)} · EV <b>+${ev.toFixed(1)}%</b>) — ${m}`,
        });
      }
    }

    // 4) High-confidence 1H Quarter pick (playable ~1.85-1.90 handicap/ML!)
    const h1 = g.quarters?.first_half;
    if (h1 && h1.pick_prob >= 0.64) {
      qList.push({
        p: h1.pick_prob,
        line: `• ⏱️ <b>전반(1H) ${h1.pick_ko}</b> (${fmtPct(h1.pick_prob)}, 예상 ${h1.away}-${h1.home}) — ${m}`,
      });
    }
  }

  spList.sort((a, b) => b.ev - a.ev);
  totList.sort((a, b) => b.ev - a.ev);
  mlList.sort((a, b) => b.ev - a.ev);
  qList.sort((a, b) => b.p - a.p);

  return {
    text: [
      `🔥 <b>오늘의 NBA 실전 밸류 A등급 픽 (${data.slate_date})</b>`,
      `<i>(1.45배 미만 똥배·마이너스 EV 일반승 자동 제외!)</i>`,
      "\n<b>[점수 핸디캡 — 실전 메인]</b>\n" + (spList.length ? spList.map((x) => x.line).join("\n") : "• 해당 없음"),
      "\n<b>[오버 / 언더 — 실전 메인]</b>\n" + (totList.length ? totList.map((x) => x.line).join("\n") : "• 해당 없음"),
      "\n<b>[승패 밸류 (1.45배↑ · EV+만)]</b>\n" + (mlList.length ? mlList.map((x) => x.line).join("\n") : "• 오늘 1.45배+ 가치 승패 없음 (똥배 제외 → 위 핸디/언오버 추천)"),
      ...(qList.length ? ["\n<b>[전반(1H) 고신뢰 스나이퍼]</b>\n" + qList.slice(0, 3).map((x) => x.line).join("\n")] : []),
    ].join("\n"),
    markup: buildMainMenuKeyboard(),
  };
}

function formatStats(data) {
  const s = data.accuracy_summary || {}, m = data.backtest_metrics || {}, qm = data.quarter_backtest_metrics || {};
  const lines = [`📊 <b>실전 누적 적중률 (풀게임 · 쿼터)</b>`];
  if ((s.total_graded_games || 0) > 0) {
    lines.push(
      `\n🏆 <b>풀게임 실전 (${s.total_graded_games}경기)</b>\n` +
        `• 승패: <b>${s.moneyline.win_rate ?? "-"}%</b> (${s.moneyline.wins}승 ${s.moneyline.losses}패)\n` +
        `• 핸디: <b>${s.spread.win_rate ?? "-"}%</b> (${s.spread.wins}승 ${s.spread.losses}패) | 언오버: <b>${s.total.win_rate ?? "-"}%</b>`
    );
    if (s.tier_a?.moneyline?.decided > 0) {
      lines.push(`• 🔥A등급: 승패 <b>${s.tier_a.moneyline.win_rate}%</b> | 핸디 <b>${s.tier_a.spread.win_rate ?? "-"}%</b> | 언오버 <b>${s.tier_a.total.win_rate ?? "-"}%</b>`);
    }
    if (s.quarters && s.quarters.q1?.decided > 0) {
      const q = s.quarters;
      lines.push(
        `\n⏱️ <b>쿼터 실전 누적</b>\n` +
          `• 1Q <b>${q.q1.win_rate}%</b> | 2Q <b>${q.q2.win_rate}%</b> | 전반(1H) <b>${q.first_half.win_rate}%</b>\n` +
          `• 3Q <b>${q.q3.win_rate}%</b> | 4Q <b>${q.q4.win_rate}%</b> | 후반(2H) <b>${q.second_half.win_rate}%</b>`
      );
    }
  } else {
    lines.push("\n🏆 실전 채점은 경기 종료 다음 날 아침부터 자동으로 누적됩니다.");
  }
  if (qm.periods) {
    const p = qm.periods;
    lines.push(
      `\n📈 <b>전용 쿼터 ML 백테스트 (${qm.val_games}경기)</b>\n` +
        `• 1Q ${(p.q1.win_accuracy * 100).toFixed(1)}%(고신뢰 ${(p.q1.high_conf_accuracy * 100).toFixed(1)}%) | 2Q ${(p.q2.win_accuracy * 100).toFixed(1)}%(고신뢰 ${(p.q2.high_conf_accuracy * 100).toFixed(1)}%)\n` +
        `• <b>전반(1H) ${(p.first_half.win_accuracy * 100).toFixed(1)}% (고신뢰 ${(p.first_half.high_conf_accuracy * 100).toFixed(1)}%)</b> | 3Q ${(p.q3.win_accuracy * 100).toFixed(1)}%`
    );
  }
  return { text: lines.join("\n"), markup: buildMainMenuKeyboard() };
}

async function askGeminiAnalyst(userQuestion, data, focusGame = null, liveGames = null, patterns = null, liveBox = null, betEv = null, liveBoxMap = null, preLive = null) {
  const apiKey = (process.env.GEMINI_API_KEY || "").trim();
  if (!apiKey) return null;

  const allLive = liveGames || [];
  const liveByPair = new Map();
  for (const l of allLive) liveByPair.set(`${l.away_team}@${l.home_team}`, l);

  const rawGames = focusGame ? [focusGame] : (data.today_predictions || []);

  // Build unified, truth-grounded game list:
  //  - LIVE games: STRIP stale pre-game moneyline/score! Compute REAL live leader & live win probability!
  //  - FINISHED games: mark FINISHED and exclude stale picks so Gemini NEVER recommends finished games!
  //  - PRE-GAME (unstarted): keep pre-game model predictions!
  const liveGamesContext = [];
  const upcomingGamesContext = [];
  const finishedGamesContext = [];

  for (const g of rawGames) {
    const pair = `${g.away_team}@${g.home_team}`;
    const lg = liveByPair.get(pair);
    const box = (liveBoxMap && liveBoxMap.get(pair)) || (focusGame && liveBox) || null;

    if (lg && lg.state === "post") {
      finishedGamesContext.push({
        matchup: `${g.away_ko} @ ${g.home_ko}`,
        status: "FINISHED (이미 종료됨 - 추천 금지)",
        final_score: `${g.away_ko} ${lg.away_score} - ${lg.home_score} ${g.home_ko}`,
        winner: lg.home_score > lg.away_score ? g.home_ko : g.away_ko,
      });
    } else if (lg && lg.state === "in") {
      const elapsed = calcElapsedMinutes(lg);
      const remFrac = Math.max(0.04, (48.0 - Math.min(47.0, elapsed)) / 48.0);
      const curHomeMgn = lg.home_score - lg.away_score;
      const curTot = lg.home_score + lg.away_score;
      const regM = box ? box.reg_home_margin_next_q * (remFrac * 3.0) : 0;
      const regT = box ? box.reg_total_next_q * (remFrac * 3.0) : 0;
      const fairFinalHomeMgn = curHomeMgn + Number(g.pred_margin_home || 0) * remFrac + regM;
      const fairFinalTot = curTot + Number(g.pred_total || 220) * remFrac + regT;
      const liveSigma = Math.max(2.5, 14.8 * Math.sqrt(remFrac));
      const pHome = Math.max(0.001, Math.min(0.999, normalCdf(fairFinalHomeMgn / liveSigma)));
      const pAway = 1.0 - pHome;

      const leaderStr = curHomeMgn > 0
        ? `${g.home_ko} +${curHomeMgn}점 리드 중`
        : curHomeMgn < 0
          ? `${g.away_ko} +${Math.abs(curHomeMgn)}점 리드 중`
          : "동점";

      const liveRecSummary = buildLiveAutoRecommendation(lg, g, patterns, box);
      const isCloseForMl = Math.max(pHome, pAway) <= 0.72;

      liveGamesContext.push({
        matchup: `${g.away_ko}(${g.away_team}) @ ${g.home_ko}(${g.home_team})`,
        status: `LIVE (${lg.detail}, 경과 ${elapsed.toFixed(1)}분)`,
        current_score: `${g.away_ko} ${lg.away_score} - ${lg.home_score} ${g.home_ko}`,
        currently_winning: leaderStr,
        moneyline_playable: isCloseForMl
          ? `박빙 경기 (승패 배당 가치 있음: ${g.away_ko} ${(pAway * 100).toFixed(1)}% vs ${g.home_ko} ${(pHome * 100).toFixed(1)}%)`
          : `승패 저배당 구간(${Math.max(pHome, pAway) >= 0.72 ? "일반승 추천 금지!" : ""}) → 핸디캡/언오버/쿼터 픽만 추천할 것`,
        live_projected_final: {
          expected_margin_home: Number(fairFinalHomeMgn.toFixed(1)),
          expected_total: Number(fairFinalTot.toFixed(1)),
        },
        actionable_live_guide: liveRecSummary,
        live_boxscore: box
          ? {
              live_pace: box.live_pace,
              pre_pace: box.pre_pace,
              away_fg_efg: `${box.away.fg_pct}% / eFG ${box.away.efg_pct}%`,
              home_fg_efg: `${box.home.fg_pct}% / eFG ${box.home.efg_pct}%`,
              flags: box.flags,
            }
          : null,
      });
    } else {
      upcomingGamesContext.push({
        matchup: `${g.away_ko}(${g.away_team}) @ ${g.home_ko}(${g.home_team})`,
        status: `UPCOMING (${g.tipoff_kst})`,
        pred_score: `${g.away_ko} ${Math.round(g.pred_away_score)} - ${Math.round(g.pred_home_score)} ${g.home_ko} (총 ${g.pred_total})`,
        moneyline: { pick: g.moneyline?.pick_ko, prob: `${((g.moneyline?.pick_prob || 0.5) * 100).toFixed(1)}%`, tier: g.moneyline?.tier },
        spread: g.spread,
        total: g.total,
        market_signals: g.market_signals ? {
          spread_move: g.market_signals.spread_move,
          total_move: g.market_signals.total_move,
          sharp_prob_diff_pp: g.market_signals.sharp_prob_diff_pp,
          ats_home: g.market_signals.ats_home,
          ats_away: g.market_signals.ats_away,
          ref_ou_lean: g.market_signals.ref_ou_lean,
          tags: g.market_signals.tags,
        } : null,
        quarters: g.quarters ? { q1: g.quarters.q1, q2: g.quarters.q2, first_half: g.quarters.first_half } : null,
      });
    }
  }

  const compactContext = {
    slate_date: data.slate_date,
    bet_ev_calculation: betEv,
    latest_pre_tipoff_lineup_and_injuries: preLive,
    currently_live_games: liveGamesContext,
    upcoming_not_started_games: upcomingGamesContext,
    already_finished_games_do_not_pick: finishedGamesContext,
    historical_quarter_baselines: patterns?.baselines || null,
  };

  const systemPrompt = betEv
    ? "당신은 NBA 정량 분석가입니다. 위에 이미 계산표가 있으니 숫자를 반복하지 말고, 핵심 판단(실제 현재 스코어, 슈팅 과열/냉각, 페이스, 리스크)과 최종 한 줄 결론만 딱 2~3줄(200자 이내)로 간결하게 한국어로 답하세요."
    : "당신은 실전 NBA 라이브 밸류(기대값) 전문 분석가입니다. 절대 규칙:\n" +
      "1) already_finished_games(종료 경기)는 절대 추천 금지.\n" +
      "2) 저배당 뻔한 일반승(이미 리드해 승률 72%를 넘는 팀의 단순 승, 예: 1.05~1.30배 승)은 배당 가치가 없으므로 절대 추천하지 마세요! 그런 경기에서는 반드시 actionable_live_guide에 있는 [핸디캡(마핸/플핸), 풀게임/쿼터 오버·언더] 중 엣지가 가장 큰 픽과 구체적인 진입 기준선을 추천하세요.\n" +
      "3) 크게 지고 있는 팀의 풀게임 승리를 절대 추천하지 마세요.\n" +
      "4) 군더더기 없이 '추천 픽 + 진입 기준선 + 핵심 근거(페이스/슈팅과열/실증)'만 4~5줄(350자 이내)로 딱 깔끔하게 답하세요.";

  const models = ["gemini-3.5-flash-lite", "gemini-flash-lite-latest"];
  for (const model of models) {
    try {
      const url = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${encodeURIComponent(apiKey)}`;
      const resp = await fetchT(url, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          systemInstruction: { parts: [{ text: systemPrompt }] },
          contents: [{ role: "user", parts: [{ text: `[실시간+통계 데이터]\n${JSON.stringify(compactContext)}\n\n[질문]\n${userQuestion}` }] }],
          generationConfig: { temperature: 0.35, maxOutputTokens: betEv ? 400 : 750 },
        }),
      }, 8500);
      if (!resp.ok) continue;
      const json = await resp.json();
      const answer = json?.candidates?.[0]?.content?.parts?.[0]?.text;
      if (answer) return answer.trim();
    } catch (_) {
      continue;
    }
  }
  return null;
}

async function analyzeBetScreenshot(token, chatId, fileId, mimeType, captionText) {
  const apiKey = (process.env.GEMINI_API_KEY || "").trim();
  if (!apiKey) return "⚠️ GEMINI_API_KEY가 설정되지 않아 이미지를 분석할 수 없습니다.";

  // 1) Download image + load NBA/KR/Props/Live/Bankroll in parallel!
  const [fileRes, nbaData, liveGames, krAll, propsData, ldWrap] = await Promise.all([
    tgCall(token, "getFile", { file_id: fileId }).catch(() => null),
    loadNbaData().catch(() => null),
    fetchLiveScoreboard().catch(() => []),
    kr.loadKrAllData().catch(() => ({})),
    propsMod.loadPropsData().catch(() => null),
    ledgerMod.loadLedger(token, chatId).catch(() => ({ ledger: { seed: 600000, bets: [] } })),
  ]);

  const fpath = fileRes?.result?.file_path;
  if (!fpath) return "⚠️ 이미지를 불러오지 못했습니다. 다시 캡처해서 보내주세요.";

  const imgResp = await fetchT(`https://api.telegram.org/file/bot${token}/${fpath}`, { cache: "no-store" }, 5000);
  if (!imgResp.ok) return "⚠️ 이미지 다운로드에 실패했습니다.";
  const imgBuf = Buffer.from(await imgResp.arrayBuffer());
  const imgB64 = imgBuf.toString("base64");

  // Fetch live boxscores for active NBA games (if any)
  const nbaGames = nbaData?.today_predictions || [];
  const activeLive = (liveGames || []).filter((l) => l.state === "in").slice(0, 5);
  const liveBoxMap = new Map();
  if (activeLive.length) {
    const boxes = await Promise.all(
      activeLive.map((lg) => {
        const pg = nbaGames.find((x) => x.away_team === lg.away_team && x.home_team === lg.home_team);
        return fetchLiveBoxscore(lg, pg);
      })
    );
    activeLive.forEach((lg, i) => {
      if (boxes[i]) liveBoxMap.set(`${lg.away_team}@${lg.home_team}`, boxes[i]);
    });
  }

  // Build compact quant sheet for NBA + KR 4 leagues
  const liveByPair = new Map((liveGames || []).map((l) => [`${l.away_team}@${l.home_team}`, l]));
  const nbaSheet = nbaGames.map((g) => {
    const pair = `${g.away_team}@${g.home_team}`;
    const lg = liveByPair.get(pair);
    const box = liveBoxMap.get(pair);
    if (lg && lg.state === "in") {
      const elapsed = calcElapsedMinutes(lg);
      const remFrac = Math.max(0.04, (48.0 - Math.min(47.0, elapsed)) / 48.0);
      const curMgn = lg.home_score - lg.away_score;
      const curTot = lg.home_score + lg.away_score;
      const regM = box ? box.reg_home_margin_next_q * (remFrac * 3.0) : 0;
      const regT = box ? box.reg_total_next_q * (remFrac * 3.0) : 0;
      const fairMgn = Number((curMgn + Number(g.pred_margin_home || 0) * remFrac + regM).toFixed(1));
      const fairTot = Number((curTot + Number(g.pred_total || 220) * remFrac + regT).toFixed(1));
      const sig = Math.max(2.5, 14.8 * Math.sqrt(remFrac));
      const pHome = Number((normalCdf(fairMgn / sig) * 100).toFixed(1));
      return {
        matchup: `${g.away_ko}@${g.home_ko}`,
        state: `LIVE ${lg.detail} (${lg.away_score}-${lg.home_score})`,
        live_win_pct: { home: pHome, away: Number((100 - pHome).toFixed(1)) },
        live_fair_home_margin: fairMgn,
        live_fair_total: fairTot,
        rem_sigma_margin: Number(sig.toFixed(1)),
        rem_sigma_total: Number((Math.max(3.5, 18.5 * Math.sqrt(remFrac))).toFixed(1)),
        pace_efg: box ? { live_pace: box.live_pace, pre_pace: box.pre_pace, away_efg: box.away.efg_pct, home_efg: box.home.efg_pct, flags: box.flags } : null,
        q_ml: g.quarters ? { q2: g.quarters.q2?.total, q3: g.quarters.q3?.total, q4: g.quarters.q4?.total } : null,
      };
    }
    return {
      matchup: `${g.away_ko}@${g.home_ko}`,
      state: lg?.state === "post" ? "FINISHED" : `PRE (${g.tipoff_kst})`,
      home_win_pct: Number(((g.moneyline?.home_win_prob || 0.5) * 100).toFixed(1)),
      fair_home_margin: g.pred_margin_home,
      fair_total: g.pred_total,
      q1: g.quarters?.q1 ? { pick: g.quarters.q1.pick_ko, prob: Math.round(g.quarters.q1.pick_prob * 100), tot: g.quarters.q1.total } : null,
      h1: g.quarters?.first_half ? { pick: g.quarters.first_half.pick_ko, prob: Math.round(g.quarters.first_half.pick_prob * 100), tot: g.quarters.first_half.total } : null,
      signals: g.market_signals?.tags || [],
    };
  });

  const compactKr = (kd) =>
    (kd?.today_predictions || []).map((g) => ({
      matchup: `${g.away_ko}@${g.home_ko}`,
      date: g.tipoff_kst,
      home_win_pct: Number(((g.moneyline?.home_win_prob || 0.5) * 100).toFixed(1)),
      fair_home_margin: g.pred_margin_home ?? g.pred_point_margin_home,
      fair_total: g.pred_total,
      set_hc: g.set_handicap ? { home_m15_pct: Math.round(g.set_handicap.home_minus_1_5_prob * 100), away_m15_pct: Math.round(g.set_handicap.away_minus_1_5_prob * 100), pred_sets: g.pred_sets } : undefined,
      set1: g.set1 ? { pick: g.set1.pick_ko, prob: Math.round(g.set1.pick_prob * 100), tot: g.set1.pred_total } : undefined,
      signals: g.signals?.tags || [],
    }));

  const brInfo = ledgerMod.getCurrentBankroll(ldWrap.ledger);
  const br = brInfo.current_bankroll;
  const u2 = Math.round((br * 0.02) / 1000) * 1000;
  const u35 = Math.round((br * 0.035) / 1000) * 1000;
  const u5 = Math.round((br * 0.05) / 1000) * 1000;
  const pMax = Math.round((br * 0.02) / 1000) * 1000;

  const compactProps = (propsData?.players || []).map((p) => ({
    name: p.name,
    team: p.team_ko,
    pts: [p.pts.proj, p.pts.sigma, p.pts.l10],
    reb: [p.reb.proj, p.reb.sigma],
    ast: [p.ast.proj, p.ast.sigma],
    fg3m: [p.fg3m.proj, p.fg3m.sigma],
    pra: [p.pra.proj, p.pra.sigma],
    flags: (p.flags || []).slice(0, 2),
  }));

  const quantCtx = {
    bankroll: {
      current_krw: br,
      rules: `EV +3%미만: 0원(패스) | EV +3~7%: ${u2.toLocaleString()}원(2%) | EV +7~12%: ${u35.toLocaleString()}원(3.5%) | EV +12%+: 최대 ${u5.toLocaleString()}원(5%) | 다폴: 최대 ${pMax.toLocaleString()}원(2%)`,
    },
    nba: nbaSheet,
    nba_player_props: compactProps,
    kbl: compactKr(krAll.kbl),
    wkbl: compactKr(krAll.wkbl),
    kovo_m: compactKr(krAll.kovo_m),
    kovo_w: compactKr(krAll.kovo_w),
  };

  const sysPrompt =
    "당신은 스포츠 배당판(팀 경기 + NBA 선수뱃/Player Props 포함) 스크린샷 분석 전문 퀀트 AI입니다.\n" +
    "절대 규칙:\n" +
    "1) 이미지에 보이는 팀명·선수명·마켓(승패/핸디캡/언더오버/쿼터/세트핸디/선수 득점·리바·어시·3점·PRA)·기준점·배당률을 정확히 읽으세요.\n" +
    "2) 아래 제공된 우리 AI 모델 데이터(nba/nba_player_props/kbl/wkbl/kovo_m/kovo_w)와 매칭해 각 선택지의 추정 적중확률(p)과 EV = (p × 배당 - 1) × 100% 를 계산하세요. (선수뱃은 nba_player_props의 [예상치, σ]로 정규분포 근사, 팀 경기는 NBA 풀게임 마진14.9/총점18.8, 쿼터 마진8.3/총점8.4, KBL 마진10/총점14, 배구 총점18 사용)\n" +
    "3) 화면의 선택지 중 EV +3.5% 이상인 '가장 먹을 게 있는 픽' 1~2개만 추려 추천하고, bankroll.rules 기준 권장 금액(시드 2%~최대 5%)을 함께 제시하세요.\n" +
    "4) 만약 화면에 보이는 모든 배당이 EV +3% 미만(먹을 게 없음)이거나 이미 종료된 경기면, 억지로 추천하지 말고 솔직하게 '❌ 이 화면엔 EV+ 가치 배당 없음 → 패스 추천'이라고 답하세요.\n" +
    "5) 이미 72% 이상으로 승패가 기운 저배당 일반승(1.05~1.30배)은 절대 추천 금지!\n" +
    "6) 화면에 없는 팀이나 없는 종목(예: 축구·야구 등 우리 모델에 없는 경기)이면, '우리 AI 모델 데이터에 없는 경기라 배당 구조(마진·손익분기 승률) 기준 참고 의견'임을 솔직히 밝히고 답하세요.\n" +
    "7) 출력 형식은 모바일에서 한눈에 보이게 군더더기 없이 딱 아래 구조(450자 이내)로 작성:\n" +
    "📸 인식: (경기명 · 주요 기준점/배당 1줄)\n" +
    "🏆 최우선 추천: (픽 · 기준점 @ 배당 | 모델확률 vs 손익분기 → EV +% | 권장 금액)\n" +
    "• 근거: (핵심 1~2줄)\n" +
    "⚠️ 비추천/함정: (피해야 할 선택지 1줄)";

  const userPrompt = captionText
    ? `[사용자 질문] ${captionText}\n\n[우리 AI 모델·실시간·시드 데이터]\n${JSON.stringify(quantCtx)}`
    : `[사용자 요청] 이 캡처 화면의 기준점과 배당률을 보고, EV 기준으로 가장 진입 가치가 높은 픽(없으면 패스)과 권장 금액을 딱 핵심만 알려줘.\n\n[우리 AI 모델·실시간·시드 데이터]\n${JSON.stringify(quantCtx)}`;

  const models = ["gemini-3.5-flash-lite", "gemini-flash-lite-latest"];
  for (const model of models) {
    try {
      const url = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${encodeURIComponent(apiKey)}`;
      const resp = await fetchT(url, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          systemInstruction: { parts: [{ text: sysPrompt }] },
          contents: [{
            role: "user",
            parts: [
              { inlineData: { mimeType: mimeType || "image/jpeg", data: imgB64 } },
              { text: userPrompt },
            ],
          }],
          generationConfig: { temperature: 0.2, maxOutputTokens: 850 },
        }),
      }, 12000);
      if (!resp.ok) continue;
      const json = await resp.json();
      const answer = json?.candidates?.[0]?.content?.parts?.[0]?.text;
      if (answer) return answer.trim();
    } catch (_) {
      continue;
    }
  }
  return "⚠️ 이미지 분석 응답이 지연되었습니다. 잠시 후 다시 보내주세요.";
}

module.exports = async function handler(req, res) {
  if (req.method === "GET") {
    if (req.query?.diag === "1") {
      const probe = async (name, fn) => {
        const t0 = Date.now();
        try {
          const out = await fn();
          return { name, ok: true, ms: Date.now() - t0, info: out };
        } catch (e) {
          return { name, ok: false, ms: Date.now() - t0, err: String(e?.name || e) };
        }
      };
      const checks = await Promise.all([
        probe("data_json", async () => (await loadNbaData()).slate_date),
        probe("espn_sb", async () => (await fetchLiveScoreboard()).length),
        probe("naver_kr", async () => (await kr.fetchKrLiveGames("kbl")).length),
      ]);
      return res.status(200).json({ ok: true, service: "NBA + KR 4-League (KBL/WKBL/V-League) AI Bot", checks });
    }
    return res.status(200).json({ ok: true, service: "NBA + KR 4-League (KBL/WKBL/V-League) AI Bot" });
  }
  if (req.method !== "POST") return res.status(405).json({ ok: false, error: "Method Not Allowed" });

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

      // 1A) Korean 4-League Callbacks (completely isolated from NBA!)
      if (cbData.startsWith("kr:")) {
        const parts = cbData.split(":");
        const action = parts[1];
        if (action === "hub") {
          const out = kr.buildKrHubMenu();
          await sendMsg(token, chatId, out.text, out.markup);
        } else if (action === "list") {
          const lk = parts[2];
          const kd = await kr.loadKrLeagueData(lk);
          const out = kr.buildKrLeagueList(lk, kd);
          await sendMsg(token, chatId, out.text, out.markup);
        } else if (action === "game") {
          const lk = parts[2], idx = parseInt(parts[3], 10);
          const kd = await kr.loadKrLeagueData(lk);
          const g = kd?.today_predictions?.[idx];
          if (g) {
            const preLive = await kr.fetchKrPreTipoffLiveReport(lk, g);
            const out = kr.formatKrGameCard(lk, g, idx, preLive);
            await sendMsg(token, chatId, out.text, out.markup);
          }
        } else if (action === "live") {
          const lgs = await kr.fetchKrLiveGames();
          const out = kr.buildKrLiveList(lgs);
          await sendMsg(token, chatId, out.text, out.markup);
        } else if (action === "livegame") {
          const lk = parts[2], gid = parts[3];
          const kd = await kr.loadKrLeagueData(lk);
          const out = await kr.formatKrLiveGameCard(lk, gid, kd);
          await sendMsg(token, chatId, out.text, out.markup);
        } else if (action === "ai") {
          const lk = parts[2], idx = parseInt(parts[3], 10);
          const kd = await kr.loadKrLeagueData(lk);
          const g = kd?.today_predictions?.[idx];
          if (g) {
            await tgCall(token, "sendChatAction", { chat_id: chatId, action: "typing" });
            const apiKey = (process.env.GEMINI_API_KEY || "").trim();
            let ans = "⚠️ GEMINI_API_KEY가 설정되지 않았습니다.";
            if (apiKey) {
              const prompt = `국내 ${kr.KR_LEAGUE_META[lk].label} ${g.away_ko} @ ${g.home_ko} 경기 핵심 승패/핸디/언오버 전략을 아래 데이터만 근거로 딱 3~4줄로 요약해줘.\n${JSON.stringify(g)}`;
              const r = await fetchT(`https://generativelanguage.googleapis.com/v1beta/models/gemini-3.5-flash-lite:generateContent?key=${encodeURIComponent(apiKey)}`, {
                method: "POST", headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ contents: [{ role: "user", parts: [{ text: prompt }] }], generationConfig: { temperature: 0.35, maxOutputTokens: 450 } }),
              });
              const j = r.ok ? await r.json() : null;
              ans = j?.candidates?.[0]?.content?.parts?.[0]?.text || "⚠️ AI 응답 지연";
            }
            await sendMsg(token, chatId, `🤖 <b>[${kr.KR_LEAGUE_META[lk].label}] AI 분석</b>\n${escHtml(ans.trim())}`, {
              inline_keyboard: [[{ text: "⬅️ 경기 카드", callback_data: `kr:game:${lk}:${idx}` }, { text: "🇰🇷 국내 허브", callback_data: "kr:hub" }]],
            });
          }
        }
        return res.status(200).json({ ok: true });
      }

      if (cbData === "menu:live") {
        const liveGames = await fetchLiveScoreboard();
        const out = buildLiveListMessage(liveGames);
        await sendMsg(token, chatId, out.text, out.markup);
        return res.status(200).json({ ok: true });
      }

      if (cbData === "menu:qpicks") {
        const [data, liveGames] = await Promise.all([loadNbaData(), fetchLiveScoreboard()]);
        const out = formatQuarterSniperPicks(data, liveGames);
        await sendMsg(token, chatId, out.text, out.markup);
        return res.status(200).json({ ok: true });
      }

      if (cbData === "menu:combo" || cbData === "menu:livecombo") {
        await tgCall(token, "sendChatAction", { chat_id: chatId, action: "typing" });
        const [data, liveGames, patterns] = await Promise.all([
          loadNbaData(),
          fetchLiveScoreboard(),
          loadQuarterPatterns(),
        ]);
        const mode = cbData === "menu:livecombo" ? "live" : "pre";
        const out = await buildComboRecommendation(mode, 2, data, liveGames, patterns);
        await sendMsg(token, chatId, out.text, out.markup);
        return res.status(200).json({ ok: true });
      }

      if (cbData.startsWith("ledger:")) {
        const parts = cbData.split(":");
        const act = parts[1];
        const { ledger, pinMsgId } = await ledgerMod.loadLedger(token, chatId);
        if (act === "view") {
          const [nbaData, krAll] = await Promise.all([loadNbaData().catch(() => null), kr.loadKrAllData().catch(() => null)]);
          const settledNow = await ledgerMod.autoSettleLedger(ledger, nbaData, krAll);
          if (settledNow.length) await ledgerMod.saveLedger(token, chatId, ledger, pinMsgId);
          const out = ledgerMod.formatLedgerDashboard(ledger, settledNow);
          await sendMsg(token, chatId, out.text, out.markup);
        } else if (act === "manage") {
          const out = ledgerMod.formatLedgerManage(ledger);
          await sendMsg(token, chatId, out.text, out.markup);
        } else if (act === "pick") {
          const id = Number(parts[2]);
          const bet = ledger.bets.find((b) => b.id === id);
          if (bet) {
            const out = ledgerMod.formatLedgerItemActions(bet);
            await sendMsg(token, chatId, out.text, out.markup);
          }
        } else if (act === "set") {
          const id = Number(parts[2]), st = parts[3];
          const bet = ledger.bets.find((b) => b.id === id);
          if (bet && ["WIN", "LOSS", "PUSH"].includes(st)) {
            bet.status = st;
            bet.profit = st === "WIN" ? Math.round(bet.stake * (bet.odds - 1.0)) : st === "PUSH" ? 0 : -Math.round(bet.stake);
            bet.settled_at = new Date().toISOString();
            await ledgerMod.saveLedger(token, chatId, ledger, pinMsgId);
            const out = ledgerMod.formatLedgerDashboard(ledger, [bet]);
            await sendMsg(token, chatId, out.text, out.markup);
          }
        } else if (act === "del") {
          const id = Number(parts[2]);
          ledger.bets = ledger.bets.filter((b) => b.id !== id);
          await ledgerMod.saveLedger(token, chatId, ledger, pinMsgId);
          const out = ledgerMod.formatLedgerDashboard(ledger, []);
          await sendMsg(token, chatId, `🗑️ #${id} 배팅 기록을 삭제했습니다.\n\n` + out.text, out.markup);
        }
        return res.status(200).json({ ok: true });
      }

      if (cbData.startsWith("prop:")) {
        const parts = cbData.split(":");
        const pd = await propsMod.loadPropsData();
        const out = parts[1] === "game"
          ? propsMod.formatGamePropsCard(pd, parseInt(parts[2], 10))
          : propsMod.buildPropsHub(pd);
        await sendMsg(token, chatId, out.text, out.markup);
        return res.status(200).json({ ok: true });
      }

      if (cbData.startsWith("odds:")) {
        const lk = cbData.split(":")[1] || "nba";
        const buckets = await kr.loadOddsBuckets();
        const out = kr.formatOddsBucketTable(buckets, lk);
        await sendMsg(token, chatId, out.text, out.markup);
        return res.status(200).json({ ok: true });
      }

      if (cbData.startsWith("live:") || cbData.startsWith("liveai:") || cbData.startsWith("livedetail:")) {
        const isAi = cbData.startsWith("liveai:");
        const isDetail = cbData.startsWith("livedetail:");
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
        const liveBox = await fetchLiveBoxscore(lg, preGame);

        if (isDetail) {
          const out = formatLiveDetailStats(lg, preGame, patterns, liveBox);
          await sendMsg(token, chatId, out.text, out.markup);
        } else if (!isAi) {
          const out = formatLiveAnalysis(lg, preGame, patterns, liveBox);
          await sendMsg(token, chatId, out.text, out.markup);
        } else {
          await tgCall(token, "sendChatAction", { chat_id: chatId, action: "typing" });
          const prompt = `지금 ${lg.away_ko} @ ${lg.home_ko} (${lg.detail}) 경기의 현재/다음 쿼터와 풀게임 중 가장 유리한 한 픽과 이유를 딱 3줄로 찍어줘.`;
          const aiRaw = await askGeminiAnalyst(prompt, data, preGame || null, [lg], patterns, liveBox, null);
          const text = aiRaw ? `🤖 <b>AI 핵심 의견</b>\n${escHtml(aiRaw)}` : "⚠️ AI 응답 지연";
          await sendMsg(token, chatId, text, {
            inline_keyboard: [
              [
                { text: "🔄 요약 카드", callback_data: `live:${pair}` },
                { text: "📊 상세 스탯", callback_data: `livedetail:${pair}` },
              ],
            ],
          });
        }
        return res.status(200).json({ ok: true });
      }

      const data = await loadNbaData();
      const games = data.today_predictions || [];

      if (cbData === "menu:today") await sendMsg(token, chatId, ...Object.values(buildGameListMessage(data)));
      else if (cbData === "menu:tierA") { const out = formatTierA(data); await sendMsg(token, chatId, out.text, out.markup); }
      else if (cbData === "menu:stats") { const out = formatStats(data); await sendMsg(token, chatId, out.text, out.markup); }
      else if (cbData === "menu:aihelp") {
        await sendMsg(
          token,
          chatId,
          "🧮 <b>배당 EV 진입 판정 & 라이브 질문 예시</b>\n\n" +
            "• <code>산왕 2쿼+5.5 1.64 들어가는거 어때?</code>\n" +
            "• <code>애틀 2쿼 언더 58.5 1.85 어때?</code>\n" +
            "• <code>보스턴 -10.5 1.90 갈만해?</code>\n" +
            "• <code>애틀 라이브</code> → 실시간 페이스·야투율·슈팅과열 진단\n" +
            "• <code>지금 라이브 경기 중 슈팅 과열로 다음쿼터 언더 각 좋은 경기 뽑아줘</code>",
          buildMainMenuKeyboard()
        );
      } else if (cbData.startsWith("game:")) {
        const idx = parseInt(cbData.split(":")[1], 10);
        if (games[idx]) {
          const liveGames = await fetchLiveScoreboard();
          const lg = liveGames.find((x) => x.away_team === games[idx].away_team && x.home_team === games[idx].home_team);
          const preLive = (!lg || lg.state === "pre") ? await fetchPreTipoffLiveReport(games[idx], lg) : null;
          const out = formatGameDetail(games[idx], idx, preLive);
          await sendMsg(token, chatId, out.text, out.markup);
        }
      } else if (cbData.startsWith("quarter:")) {
        const idx = parseInt(cbData.split(":")[1], 10);
        if (games[idx]) { const out = formatQuarterDetail(games[idx], idx); await sendMsg(token, chatId, out.text, out.markup); }
      } else if (cbData.startsWith("ai:")) {
        const idx = parseInt(cbData.split(":")[1], 10);
        if (games[idx]) {
          const g = games[idx];
          await tgCall(token, "sendChatAction", { chat_id: chatId, action: "typing" });
          const [liveGames, patterns] = await Promise.all([fetchLiveScoreboard(), loadQuarterPatterns()]);
          const lg = liveGames.find((x) => x.away_team === g.away_team && x.home_team === g.home_team);
          const liveBox = lg ? await fetchLiveBoxscore(lg, g) : null;
          const aiRaw = await askGeminiAnalyst(`${g.away_ko} @ ${g.home_ko} 경기 승패/핸디/언오버/쿼터 핵심 전략 분석해줘.`, data, g, lg ? [lg] : [], patterns, liveBox, null);
          await sendMsg(token, chatId, aiRaw ? `🤖 <b>NBA AI 심층 분석</b>\n\n${escHtml(aiRaw)}` : "⚠️ AI 응답 지연", {
            inline_keyboard: [[{ text: "🔴 실시간 라이브", callback_data: `live:${g.away_team}@${g.home_team}` }, { text: "⬅️ 경기 목록", callback_data: "menu:today" }]],
          });
        }
      }
      return res.status(200).json({ ok: true });
    }

    // 2) Photo / Screenshot OR Text Messages
    const msg = update.message;
    if (!msg) return res.status(200).json({ ok: true });
    const chatId = String(msg.chat.id);
    if (allowedChatId && chatId !== allowedChatId) return res.status(200).json({ ok: true });

    // 2.0) Screenshot / Photo Bet Screen Analyzer!
    const hasPhoto = Array.isArray(msg.photo) && msg.photo.length > 0;
    const hasImgDoc = msg.document && String(msg.document.mime_type || "").startsWith("image/");
    if (hasPhoto || hasImgDoc) {
      await tgCall(token, "sendChatAction", { chat_id: chatId, action: "typing" });
      const chosenPhoto = hasPhoto
        ? msg.photo[Math.min(msg.photo.length - 1, Math.max(0, msg.photo.length - 1))]
        : null;
      const fileId = hasPhoto ? chosenPhoto.file_id : msg.document.file_id;
      const mimeType = hasPhoto ? "image/jpeg" : msg.document.mime_type;
      const caption = String(msg.caption || "").trim();

      const analysis = await analyzeBetScreenshot(token, chatId, fileId, mimeType, caption);
      await sendMsg(token, chatId, `📸 <b>캡처 화면 배당 · EV 분석</b>\n\n${escHtml(analysis)}`, {
        inline_keyboard: [
          [
            { text: "🔴 실시간 라이브", callback_data: "menu:live" },
            { text: "📒 내 가계부", callback_data: "ledger:view" },
          ],
          [
            { text: "🏀 NBA 경기", callback_data: "menu:today" },
            { text: "🇰🇷 국내 4종목", callback_data: "kr:hub" },
          ],
        ],
      });
      return res.status(200).json({ ok: true });
    }

    if (!msg.text) return res.status(200).json({ ok: true });

    const text = msg.text.trim();
    const low = text.toLowerCase();

    if (["/start", "/help", "/menu", "메뉴", "도움말"].includes(low)) {
      await sendMsg(
        token,
        chatId,
        "🏀 <b>NBA AI 라이브 · 배당 EV 판정 봇</b>\n\n" +
          "• <b>🔴 실시간 라이브</b>: 라이브 페이스·야투율·3점%·슈팅과열 진단 + 7,013경기 조건부 다음 쿼터 분석\n" +
          "• <b>🧮 배당 EV 진입 판정</b>: <code>산왕 2쿼+5.5 1.64 어때?</code> 처럼 보내면 손익분기 승률 vs 모델·실시간 확률로 EV%와 진입 여부를 바로 판정합니다!",
        buildMainMenuKeyboard()
      );
      return res.status(200).json({ ok: true });
    }

    if (["/live", "/라이브", "라이브", "실시간", "진행중", "스코어"].includes(low)) {
      const [nbaLive, krLive] = await Promise.all([fetchLiveScoreboard(), kr.fetchKrLiveGames()]);
      const nbaActive = nbaLive.filter((g) => g.state === "in");
      const krActive = krLive.filter((g) => g.state === "in");
      if (krActive.length && !nbaActive.length) {
        const out = kr.buildKrLiveList(krLive);
        await sendMsg(token, chatId, out.text, out.markup);
      } else {
        const out = buildLiveListMessage(nbaLive);
        if (krActive.length) {
          out.markup.inline_keyboard.unshift([{ text: `🔴 국내 4종목 라이브 (${krActive.length}경기 진행중!)`, callback_data: "kr:live" }]);
        }
        await sendMsg(token, chatId, out.text, out.markup);
      }
      return res.status(200).json({ ok: true });
    }

    if (/^(?:\/?seed|시드|자본금|뱅크롤)\s+\d/i.test(text)) {
      const newSeed = ledgerMod.parseStakeAmount(text);
      if (!newSeed || newSeed < 10000) {
        await sendMsg(token, chatId, "⚠️ 시드 금액을 다시 입력해 주세요. 예: <code>시드 60만</code> 또는 <code>시드 100만</code>");
        return res.status(200).json({ ok: true });
      }
      const { ledger, pinMsgId } = await ledgerMod.loadLedger(token, chatId);
      ledger.seed = newSeed;
      await ledgerMod.saveLedger(token, chatId, ledger, pinMsgId);
      const brInfo = ledgerMod.getCurrentBankroll(ledger);
      const u2 = Math.round((brInfo.current_bankroll * 0.02) / 1000) * 1000;
      const u5 = Math.round((brInfo.current_bankroll * 0.05) / 1000) * 1000;
      await sendMsg(
        token,
        chatId,
        `🏦 <b>기준 시드 설정 완료!</b>\n` +
          `• 초기 시드: <b>${ledgerMod.fmtStake(newSeed)}</b> (손익 반영 현재 시드: <b>${ledgerMod.fmtStake(brInfo.current_bankroll)}</b>)\n` +
          `• 기본 1유닛(2%): <b>${ledgerMod.fmtStake(u2)}</b> | 1경기 최대(5%): <b>${ledgerMod.fmtStake(u5)}</b>\n` +
          `• 이제 모든 배팅 질문에 자동으로 권장 금액을 계산해 드립니다!`,
        { inline_keyboard: [[{ text: "📒 내 가계부 보기", callback_data: "ledger:view" }]] }
      );
      return res.status(200).json({ ok: true });
    }

    if (/^\/?(?:ledger|가계부|수익률|배팅내역|정산)$|가계부\s*보/i.test(text)) {
      await tgCall(token, "sendChatAction", { chat_id: chatId, action: "typing" });
      const [{ ledger, pinMsgId }, nbaData, krAll] = await Promise.all([
        ledgerMod.loadLedger(token, chatId),
        loadNbaData().catch(() => null),
        kr.loadKrAllData().catch(() => null),
      ]);
      const settledNow = await ledgerMod.autoSettleLedger(ledger, nbaData, krAll);
      if (settledNow.length) await ledgerMod.saveLedger(token, chatId, ledger, pinMsgId);
      const out = ledgerMod.formatLedgerDashboard(ledger, settledNow);
      await sendMsg(token, chatId, out.text, out.markup);
      return res.status(200).json({ ok: true });
    }

    if (/^(?:\/?bet|기록|배팅|베팅|벳|진입|매수)\s+\S+/i.test(text)) {
      await tgCall(token, "sendChatAction", { chat_id: chatId, action: "typing" });
      const [{ ledger, pinMsgId }, nbaData, krAll] = await Promise.all([
        ledgerMod.loadLedger(token, chatId),
        loadNbaData().catch(() => null),
        kr.loadKrAllData().catch(() => null),
      ]);
      const item = ledgerMod.parseBetRecordInput(text, nbaData?.today_predictions || [], krAll, kr, findTeamCodes);
      if (!item) {
        await sendMsg(token, chatId, "⚠️ 형식을 인식하지 못했습니다. 예: <code>기록 대한항공 -1.5 1.75 5만</code>");
        return res.status(200).json({ ok: true });
      }
      item.id = ledger.next_id || 1;
      ledger.next_id = item.id + 1;
      ledger.bets.push(item);
      await ledgerMod.saveLedger(token, chatId, ledger, pinMsgId);
      const potWin = Math.round(item.stake * (item.odds - 1.0));
      await sendMsg(
        token,
        chatId,
        `✅ <b>배팅 기록 완료 (#${item.id})</b>\n` +
          `• [${item.league}] <b>${escHtml(item.label)}</b> @ <b>${item.odds}</b>\n` +
          `• 배팅금: <b>${ledgerMod.fmtStake(item.stake)}</b> (적중 시 순수익 ${ledgerMod.fmtWon(potWin)})\n` +
          `• ${item.game_key ? "🤖 경기 종료 후 <b>/ledger</b>(가계부) 누르면 자동 정산됩니다!" : "⚙️ 매칭된 오늘 경기가 없어 수동 정산으로 처리할 수 있습니다."}`,
        {
          inline_keyboard: [
            [
              { text: "📒 내 가계부 & ROI", callback_data: "ledger:view" },
              { text: "🗑️ 방금 기록 취소", callback_data: `ledger:del:${item.id}` },
            ],
          ],
        }
      );
      return res.status(200).json({ ok: true });
    }

    if (/^\/?(?:prop|props|선수|선수뱃|선수픽|선수추천|프랍)$|선수뱃\s*추천|선수\s*추천/i.test(text)) {
      const pd = await propsMod.loadPropsData();
      const out = propsMod.buildPropsHub(pd);
      await sendMsg(token, chatId, out.text, out.markup);
      return res.status(200).json({ ok: true });
    }

    if (/^\/?odds$|배당\s*통계|배당\s*구간|배당\s*승률|배당별|거품\s*구간/i.test(text)) {
      const buckets = await kr.loadOddsBuckets();
      const targetLk = /여배|wkovo/.test(low) ? "kovo_w" : /남배|배구|kovo/.test(low) ? "kovo_m" : /wkbl|여농/.test(low) ? "wkbl" : /kbl|남농|국내/.test(low) ? "kbl" : "nba";
      const out = kr.formatOddsBucketTable(buckets, targetLk);
      await sendMsg(token, chatId, out.text, out.markup);
      return res.status(200).json({ ok: true });
    }

    // 1.5) Korean 4-League Text Intent Router (KBL, WKBL, V-League Men/Women — isolated from NBA!)
    const krIntent = kr.detectKrIntent(text);
    if (krIntent) {
      if (krIntent.type === "hub") {
        // If user asked a question about KR sports ("오늘 배구 추천해줘" etc.), answer with Gemini grounded in KR data!
        if (/추천|분석|어때|좋은|골라|픽/i.test(text) && text.length > 6) {
          await tgCall(token, "sendChatAction", { chat_id: chatId, action: "typing" });
          const allKr = await kr.loadKrAllData();
          const apiKey = (process.env.GEMINI_API_KEY || "").trim();
          if (apiKey) {
            const ctx = {
              kbl: allKr.kbl?.today_predictions, wkbl: allKr.wkbl?.today_predictions,
              kovo_m: allKr.kovo_m?.today_predictions, kovo_w: allKr.kovo_w?.today_predictions,
            };
            const r = await fetchT(`https://generativelanguage.googleapis.com/v1beta/models/gemini-3.5-flash-lite:generateContent?key=${encodeURIComponent(apiKey)}`, {
              method: "POST", headers: { "Content-Type": "application/json" },
              body: JSON.stringify({
                systemInstruction: { parts: [{ text: "당신은 한국 프로농구(KBL/WKBL) 및 프로배구(V-리그 남녀) 정량 분석가입니다. 제공된 데이터만 근거로 군더더기 없이 4~5줄(350자 이내)로 핵심 추천 픽과 근거를 한국어로 답하세요." }] },
                contents: [{ role: "user", parts: [{ text: `[국내 4종목 데이터]\n${JSON.stringify(ctx)}\n\n[질문]\n${text}` }] }],
                generationConfig: { temperature: 0.35, maxOutputTokens: 600 },
              }),
            });
            const j = r.ok ? await r.json() : null;
            const ans = j?.candidates?.[0]?.content?.parts?.[0]?.text;
            if (ans) {
              await sendMsg(token, chatId, `🤖 <b>국내 4종목 AI 분석</b>\n${escHtml(ans.trim())}`, kr.buildKrHubMenu().markup);
              return res.status(200).json({ ok: true });
            }
          }
        }
        const out = kr.buildKrHubMenu();
        await sendMsg(token, chatId, out.text, out.markup);
        return res.status(200).json({ ok: true });
      }
      if (krIntent.type === "league") {
        const kd = await kr.loadKrLeagueData(krIntent.league);
        const out = kr.buildKrLeagueList(krIntent.league, kd);
        await sendMsg(token, chatId, out.text, out.markup);
        return res.status(200).json({ ok: true });
      }
      if (krIntent.type === "team") {
        const kd = await kr.loadKrLeagueData(krIntent.league);
        const games = kd?.today_predictions || [];
        const idx = games.findIndex((g) => g.home_team === krIntent.code || g.away_team === krIntent.code);
        if (idx >= 0) {
          const g = games[idx];
          const [oddsBuckets, preLive, ldWrap] = await Promise.all([
            kr.loadOddsBuckets(),
            kr.fetchKrPreTipoffLiveReport(krIntent.league, g),
            ledgerMod.loadLedger(token, chatId),
          ]);
          const curBr = ledgerMod.getCurrentBankroll(ldWrap.ledger).current_bankroll;
          const evCard = kr.evaluateKrBet(text, krIntent.league, g, oddsBuckets, preLive, curBr);
          if (evCard) {
            await sendMsg(token, chatId, evCard, {
              inline_keyboard: [[{ text: "📊 경기 상세", callback_data: `kr:game:${krIntent.league}:${idx}` }, { text: "🔴 라이브 체크", callback_data: `kr:livegame:${krIntent.league}:${g.naver_id}` }]],
            });
            return res.status(200).json({ ok: true });
          }
          if (/라이브|실시간|지금/i.test(text)) {
            const out = await kr.formatKrLiveGameCard(krIntent.league, g.naver_id, kd);
            await sendMsg(token, chatId, out.text, out.markup);
            return res.status(200).json({ ok: true });
          }
          const out = kr.formatKrGameCard(krIntent.league, g, idx, preLive);
          await sendMsg(token, chatId, out.text, out.markup);
          return res.status(200).json({ ok: true });
        }
        const out = kr.buildKrLeagueList(krIntent.league, kd);
        await sendMsg(token, chatId, `${krIntent.ko}은(는) 다음 일정(${kd?.slate_date || "-"})에 경기가 없습니다.\n\n` + out.text, out.markup);
        return res.status(200).json({ ok: true });
      }
    }

    const [data, liveGames, patterns] = await Promise.all([
      loadNbaData(),
      fetchLiveScoreboard(),
      loadQuarterPatterns(),
    ]);
    const games = data.today_predictions || [];

    if (["/today", "/오늘", "오늘", "경기", "경기목록", "목록"].includes(low)) {
      const out = buildGameListMessage(data); await sendMsg(token, chatId, out.text, out.markup); return res.status(200).json({ ok: true });
    }
    if (["/a", "/추천", "a등급", "추천픽", "핵심픽"].includes(low)) {
      const out = formatTierA(data); await sendMsg(token, chatId, out.text, out.markup); return res.status(200).json({ ok: true });
    }
    if (["/q", "/쿼터", "쿼터추천", "쿼터픽", "쿼터스나이퍼", "전반추천"].includes(low)) {
      const out = formatQuarterSniperPicks(data, liveGames); await sendMsg(token, chatId, out.text, out.markup); return res.status(200).json({ ok: true });
    }
    if (["/stats", "/적중", "/전적", "적중률", "전적"].includes(low)) {
      const out = formatStats(data); await sendMsg(token, chatId, out.text, out.markup); return res.status(200).json({ ok: true });
    }

    const matches = findMatchingGames(text, games);
    const liveMatches = findMatchingGames(text, liveGames);
    const hasExplicitTeams = findTeamCodes(text).size > 0;

    // 1.9) Direct NBA Player Prop Query (e.g. "테이텀 26.5오버 1.85 어때?", "보스턴 테이텀 리바 7.5언더")
    {
      const pd = await propsMod.loadPropsData();
      if (pd && propsMod.matchPlayerInText(text, pd)) {
        const ldWrap = await ledgerMod.loadLedger(token, chatId).catch(() => ({ ledger: { seed: 600000, bets: [] } }));
        const curBr = ledgerMod.getCurrentBankroll(ldWrap.ledger).current_bankroll;
        const propOut = propsMod.evaluatePlayerPropQuery(text, pd, ledgerMod, curBr);
        if (propOut) {
          await sendMsg(token, chatId, propOut.text, propOut.markup);
          return res.status(200).json({ ok: true });
        }
      }
    }

    // 2.0) Generic Parlay / Combo recommendation ONLY when user did NOT specify their own teams!
    if (!hasExplicitTeams && /두폴|2폴|투폴|세폴|3폴|쓰리폴|조합|라이브\s*추천|실시간\s*추천/i.test(text)) {
      await tgCall(token, "sendChatAction", { chat_id: chatId, action: "typing" });
      const isLiveCombo = /실시간|라이브|지금|현재|진행/i.test(text);
      const legCount = /세폴|3폴|쓰리폴/i.test(text) ? 3 : 2;
      const out = await buildComboRecommendation(isLiveCombo ? "live" : "pre", legCount, data, liveGames, patterns);
      await sendMsg(token, chatId, out.text, out.markup);
      return res.status(200).json({ ok: true });
    }

    // 2A) Structured Single OR Multi-Leg Bet Evaluation (e.g. "산왕 2쿼+5.5 1.64 어때?" OR "애틀 54.5언더 산왕-5.5핸디 묶었어")
    const parsedLegs = parseMultiBetQuery(text, games, liveGames);
    if (parsedLegs.length > 0) {
      await tgCall(token, "sendChatAction", { chat_id: chatId, action: "typing" });
      const liveBoxes = await Promise.all(
        parsedLegs.map((item) => (item.liveGame ? fetchLiveBoxscore(item.liveGame, item.preGame) : Promise.resolve(null)))
      );

      if (parsedLegs.length === 1) {
        const { bet, preGame, liveGame } = parsedLegs[0];
        const liveBox = liveBoxes[0];
        const ev = evaluateBetEV(bet, preGame, liveGame, liveBox, patterns);
        if (ev) {
          const [oddsBuckets, preLive, ldWrap] = await Promise.all([
            ev.odds ? kr.loadOddsBuckets() : Promise.resolve(null),
            (!liveGame || liveGame.state === "pre") ? fetchPreTipoffLiveReport(preGame, liveGame) : Promise.resolve(null),
            ledgerMod.loadLedger(token, chatId),
          ]);
          const curBr = ledgerMod.getCurrentBankroll(ldWrap.ledger).current_bankroll;
          const card = formatBetEvCard(ev, liveGame, liveBox, preGame, oddsBuckets, preLive, curBr);
          const aiComment = await askGeminiAnalyst(text, data, preGame, liveGame ? [liveGame] : [], patterns, liveBox, ev, null, preLive);
          const fullText = aiComment ? `${card}\n\n🤖 <b>AI 핵심 의견</b>\n${escHtml(aiComment)}` : card;
          const pair = `${preGame.away_team}@${preGame.home_team}`;
          const gIdx = games.findIndex((x) => x.game_key === preGame.game_key);
          await sendMsg(token, chatId, fullText, {
            inline_keyboard: [
              [
                { text: "🔴 실시간 페이스·야투율", callback_data: `live:${pair}` },
                { text: "⏱️ 1~4쿼터 표", callback_data: `quarter:${Math.max(0, gIdx)}` },
              ],
              [{ text: "🔴 다른 라이브 경기", callback_data: "menu:live" }],
            ],
          });
          return res.status(200).json({ ok: true });
        }
      } else {
        // Multi-leg parlay evaluation!
        // Detect if user provided ONE combined parlay odds at the end (e.g. "시카고 13플핸 휴스턴 221오버 3.4 어때?")
        let combinedOdds = null;
        const legsWithOdds = parsedLegs.filter((x) => x.bet.odds !== null);
        if (legsWithOdds.length === 1 && parsedLegs[parsedLegs.length - 1].bet.odds >= 2.1) {
          combinedOdds = parsedLegs[parsedLegs.length - 1].bet.odds;
          parsedLegs[parsedLegs.length - 1].bet.odds = null;
        } else if (legsWithOdds.length === parsedLegs.length) {
          combinedOdds = Number(parsedLegs.reduce((acc, x) => acc * x.bet.odds, 1.0).toFixed(2));
        }

        const evResults = parsedLegs.map((item, i) => ({
          ...item,
          liveBox: liveBoxes[i],
          ev: evaluateBetEV(item.bet, item.preGame, item.liveGame, liveBoxes[i], patterns),
        })).filter((x) => x.ev);

        if (evResults.length >= 2) {
          const combProb = evResults.reduce((acc, x) => acc * (x.ev.model_prob / 100.0), 1.0);
          const combFairOdds = (1.0 / Math.max(combProb, 0.02)).toFixed(2);
          const ldWrap = await ledgerMod.loadLedger(token, chatId);
          const curBr = ledgerMod.getCurrentBankroll(ldWrap.ledger).current_bankroll;

          let parlayEvLine = "";
          let parlayVerdict = combProb >= 0.32 ? "✅ 조합 구조 양호" : "⚠️ 확률 다소 낮음";
          let stakeLine = "";
          if (combinedOdds) {
            const combBe = (100.0 / combinedOdds).toFixed(1);
            const combEv = (combProb * combinedOdds - 1.0) * 100.0;
            parlayVerdict = combEv >= 4.0 ? "✅ 진입 추천 (다폴 밸류+)" : combEv >= -1.5 ? "⚠️ 보합 (소액 신중)" : "❌ 비추천 / 패스 (합산배당 부족)";
            parlayEvLine = `• 합산 배당 <b>${combinedOdds}배</b> (손익분기 ${combBe}%) → <b>조합 EV ${combEv > 0 ? "+" : ""}${combEv.toFixed(1)}%</b>`;
            const st = ledgerMod.calcRecommendedStake(combEv, combProb, combinedOdds, curBr, true);
            stakeLine = `• 💰 다폴 권장 금액(시드 ${ledgerMod.fmtStake(curBr)}): <b>${st.amount > 0 ? ledgerMod.fmtStake(st.amount) : "0원 (패스)"}</b> (${st.tier_label})\n`;
          } else {
            const parlayMax = Math.round((curBr * 0.02) / 1000) * 1000;
            const parlayBase = Math.round((curBr * 0.01) / 1000) * 1000;
            stakeLine = `• 💰 다폴 권장 금액(시드 ${ledgerMod.fmtStake(curBr)}): <b>${ledgerMod.fmtStake(parlayBase)} ~ 최대 ${ledgerMod.fmtStake(parlayMax)}</b> (1~2%)\n`;
          }

          const lines = [
            `🧮 <b>[${evResults.length}폴 조합 정량 분석${combinedOdds ? ` @ ${combinedOdds}배` : ""}]</b>`,
            `🎯 <b>${parlayVerdict}</b>`,
            `• 합산 적중 확률: <b>${(combProb * 100).toFixed(1)}%</b> (적정 합산배당 <b>${combFairOdds}</b>)`,
            ...(parlayEvLine ? [parlayEvLine] : []),
            stakeLine,
          ];
          evResults.forEach((r, idx) => {
            const { ev, liveGame, liveBox } = r;
            lines.push(
              `<b>${idx + 1}폴. ${escHtml(ev.bet_title)}${ev.odds ? ` @ ${ev.odds}` : ""}</b>\n` +
                `• 판정: <b>${ev.verdict}</b> | 추정 확률 <b>${ev.model_prob}%</b> (적정 ${ev.fair_odds})\n` +
                `• ${escHtml(ev.model_line_text)}`
            );
            if (liveGame && liveGame.state === "in") {
              lines.push(`• 🔴 라이브(${escHtml(liveGame.detail)}): ${liveGame.away_ko} ${liveGame.away_score}-${liveGame.home_score} ${liveGame.home_ko}` +
                (liveBox ? ` | 페이스 ${liveBox.live_pace}, eFG ${liveBox.away.efg_pct}%/${liveBox.home.efg_pct}%` : ""));
            }
            lines.push("");
          });

          const multiContext = evResults.map((r) => ({
            leg: r.ev.bet_title,
            prob_pct: r.ev.model_prob,
            verdict: r.ev.verdict,
            adjustments: r.ev.adjustments,
            live_status: r.liveGame ? `${r.liveGame.detail} (${r.liveGame.away_ko} ${r.liveGame.away_score}-${r.liveGame.home_score} ${r.liveGame.home_ko})` : "pre",
            live_box: r.liveBox ? { pace: r.liveBox.live_pace, pre_pace: r.liveBox.pre_pace, away_efg: r.liveBox.away.efg_pct, home_efg: r.liveBox.home.efg_pct, flags: r.liveBox.flags } : null,
          }));
          const aiComment = await askGeminiAnalyst(
            `${text} — 위 ${evResults.length}폴 조합의 각 폴 강점/리스크와 전체 조합 평가를 핵심 3~4줄로 요약해줘.`,
            data,
            null,
            evResults.map((r) => r.liveGame).filter(Boolean),
            patterns,
            null,
            { parlay_combined_prob_pct: Number((combProb * 100).toFixed(1)), parlay_fair_odds: Number(combFairOdds), legs: multiContext }
          );
          const fullText = aiComment ? `${lines.join("\n")}🤖 <b>AI 조합 종합 의견</b>\n${escHtml(aiComment)}` : lines.join("\n");
          await sendMsg(token, chatId, fullText, {
            inline_keyboard: [
              [
                { text: "🔴 실시간 라이브 목록", callback_data: "menu:live" },
                { text: "🎯 실시간 두폴 추천", callback_data: "menu:livecombo" },
              ],
            ],
          });
          return res.status(200).json({ ok: true });
        }
      }
    }

    // 2B) Short team / live / quarter lookup
    const wantsLive = /라이브|실시간|지금|현재|진행|페이스|야투|슈팅|2쿼|3쿼|4쿼|후반/i.test(text);
    const wantsQuarter = /쿼터|1q|2q|3q|4q|전반|후반|1h|2h/i.test(text);
    const isShortLookup = text.length <= 16 && !/[?？]|알려줘|분석|추천|어때|갈만|비교|왜|리스크|골라|언더|오버|사이드|들어/i.test(text);

    if (liveMatches.length > 0 && isShortLookup && (wantsLive || liveMatches[0].game.state === "in")) {
      const lg = liveMatches[0].game;
      const preGame = games.find((x) => x.away_team === lg.away_team && x.home_team === lg.home_team);
      const liveBox = await fetchLiveBoxscore(lg, preGame);
      const out = formatLiveAnalysis(lg, preGame, patterns, liveBox);
      await sendMsg(token, chatId, out.text, out.markup);
      return res.status(200).json({ ok: true });
    }

    if (matches.length > 0 && isShortLookup) {
      const top = matches[0];
      if (wantsQuarter) {
        const out = formatQuarterDetail(top.game, top.idx);
        await sendMsg(token, chatId, out.text, out.markup);
      } else {
        const lg = liveGames.find((x) => x.away_team === top.game.away_team && x.home_team === top.game.home_team);
        const preLive = (!lg || lg.state === "pre") ? await fetchPreTipoffLiveReport(top.game, lg) : null;
        const out = formatGameDetail(top.game, top.idx, preLive);
        await sendMsg(token, chatId, out.text, out.markup);
      }
      return res.status(200).json({ ok: true });
    }

    // 2C) Free-form natural language question -> Gemini AI with TRUE live scores, live win probs & live boxscores!
    await tgCall(token, "sendChatAction", { chat_id: chatId, action: "typing" });
    const focusGame = matches.length === 1 ? matches[0].game : null;
    const focusLive = focusGame
      ? liveGames.find((l) => l.away_team === focusGame.away_team && l.home_team === focusGame.home_team) || null
      : null;

    // Fetch live boxscores in parallel for focused live game OR all currently active live games (up to 6)
    const activeForBox = focusLive
      ? (focusLive.state === "in" ? [focusLive] : [])
      : liveGames.filter((l) => l.state === "in").slice(0, 6);
    const liveBoxMap = new Map();
    if (activeForBox.length) {
      const boxList = await Promise.all(
        activeForBox.map((lg) => {
          const pg = games.find((x) => x.away_team === lg.away_team && x.home_team === lg.home_team);
          return fetchLiveBoxscore(lg, pg);
        })
      );
      activeForBox.forEach((lg, idx) => {
        if (boxList[idx]) liveBoxMap.set(`${lg.away_team}@${lg.home_team}`, boxList[idx]);
      });
    }
    const liveBox = focusLive ? (liveBoxMap.get(`${focusLive.away_team}@${focusLive.home_team}`) || null) : null;
    const focusPreLive = (focusGame && (!focusLive || focusLive.state === "pre"))
      ? await fetchPreTipoffLiveReport(focusGame, focusLive)
      : null;

    const aiRaw = await askGeminiAnalyst(text, data, focusGame, liveGames, patterns, liveBox, null, liveBoxMap, focusPreLive);
    const aiText = aiRaw ? `🤖 <b>NBA AI 실시간 · 정량 분석</b>\n\n${escHtml(aiRaw)}` : "⚠️ AI 응답이 지연되었습니다. 잠시 후 다시 시도해 주세요.";
    const replyMarkup = focusGame
      ? {
          inline_keyboard: [
            [
              { text: "🔴 실시간 페이스·야투율", callback_data: `live:${focusGame.away_team}@${focusGame.home_team}` },
              { text: "⏱️ 1~4쿼터 표", callback_data: `quarter:${matches[0].idx}` },
            ],
            [{ text: "🏀 전체 경기 목록", callback_data: "menu:today" }],
          ],
        }
      : buildMainMenuKeyboard();

    await sendMsg(token, chatId, aiText, replyMarkup);
    return res.status(200).json({ ok: true });
  } catch (err) {
    console.error("Webhook error:", err);
    return res.status(200).json({ ok: false, error: String(err) });
  }
};
