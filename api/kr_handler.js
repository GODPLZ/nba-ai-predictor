/**
 * Korean Domestic 4-League Handler (KBL, WKBL, V-League Men, V-League Women)
 * Completely modular & isolated from NBA logic; zero npm dependencies.
 */

const BASE_DOCS = "https://godplz.github.io/nba-ai-predictor";
const NAVER_URL = "https://api-gw.sports.naver.com/schedule/games";
const NAVER_HDR = { "User-Agent": "Mozilla/5.0", "Referer": "https://m.sports.naver.com/" };

async function fetchT(url, opts = {}, ms = 3000) {
  const ctrl = new AbortController();
  const id = setTimeout(() => ctrl.abort(), ms);
  try {
    return await fetch(url, { ...opts, signal: ctrl.signal });
  } finally {
    clearTimeout(id);
  }
}

const KR_LEAGUE_META = {
  kbl: { upper: "kbasketball", cat: "kbl", label: "KBL 남자농구", icon: "🏀", sport: "basketball" },
  wkbl: { upper: "kbasketball", cat: "wkbl", label: "WKBL 여자농구", icon: "🏀", sport: "basketball" },
  kovo_m: { upper: "kvolleyball", cat: "kovo", label: "V-리그 남자배구", icon: "🏐", sport: "volleyball" },
  kovo_w: { upper: "kvolleyball", cat: "wkovo", label: "V-리그 여자배구", icon: "🏐", sport: "volleyball" },
};

// Specific unambiguous Korean keywords -> { league, code, ko }
const KR_TEAM_LOOKUP = [
  // KBL
  { league: "kbl", code: "KBL_DB", ko: "DB", keys: ["원주db", "디비", "동부", "db"] },
  { league: "kbl", code: "KBL_KCC", ko: "KCC", keys: ["부산kcc", "케이씨씨", "케씨", "kcc"] },
  { league: "kbl", code: "KBL_KT", ko: "KT", keys: ["수원kt", "케이티", "kt"] },
  { league: "kbl", code: "KBL_KGC", ko: "정관장(남농)", keys: ["안양정관장", "안양kgc", "안양", "인삼"] },
  { league: "kbl", code: "KBL_SK", ko: "SK", keys: ["서울sk", "에스케이", "sk"] },
  { league: "kbl", code: "KBL_LG", ko: "LG", keys: ["창원lg", "엘지", "창원", "lg"] },
  { league: "kbl", code: "KBL_MOB", ko: "모비스", keys: ["현대모비스", "모비스", "현모", "울산"] },
  { league: "kbl", code: "KBL_SONO", ko: "소노", keys: ["고양소노", "소노", "고양"] },
  { league: "kbl", code: "KBL_KOGAS", ko: "가스공사", keys: ["한국가스공사", "가스공사", "가스", "대구"] },
  { league: "kbl", code: "KBL_SAM", ko: "서울삼성", keys: ["서울삼성"] },
  // WKBL
  { league: "wkbl", code: "WKBL_WOORI", ko: "우리은행", keys: ["우리은행", "아산"] },
  { league: "wkbl", code: "WKBL_KB", ko: "KB스타즈", keys: ["kb스타즈", "청주"] },
  { league: "wkbl", code: "WKBL_SAM", ko: "삼성생명", keys: ["삼성생명", "용인"] },
  { league: "wkbl", code: "WKBL_SHIN", ko: "신한은행", keys: ["신한은행", "신한"] },
  { league: "wkbl", code: "WKBL_HANA", ko: "하나은행", keys: ["하나은행", "하나원큐", "부천"] },
  { league: "wkbl", code: "WKBL_BNK", ko: "BNK 썸", keys: ["bnk썸", "bnk", "썸"] },
  // V-League Men
  { league: "kovo_m", code: "VM_KAL", ko: "대한항공", keys: ["대한항공", "항공", "점보스"] },
  { league: "kovo_m", code: "VM_HYUN", ko: "현대캐피탈", keys: ["현대캐피탈", "현캐", "스카이워커스"] },
  { league: "kovo_m", code: "VM_KB", ko: "KB손해보험", keys: ["kb손해보험", "kb손보", "손보"] },
  { league: "kovo_m", code: "VM_OK", ko: "OK저축은행", keys: ["ok저축은행", "오케이", "ok금융"] },
  { league: "kovo_m", code: "VM_SAM", ko: "삼성화재", keys: ["삼성화재", "삼화", "블루팡스"] },
  { league: "kovo_m", code: "VM_WOORI", ko: "우리카드", keys: ["우리카드", "우카"] },
  { league: "kovo_m", code: "VM_KEPCO", ko: "한국전력", keys: ["한국전력", "한전", "빅스톰"] },
  // V-League Women
  { league: "kovo_w", code: "VW_HEUNG", ko: "흥국생명", keys: ["흥국생명", "흥국"] },
  { league: "kovo_w", code: "VW_HYUN", ko: "현대건설", keys: ["현대건설", "현건"] },
  { league: "kovo_w", code: "VW_KGC", ko: "정관장(여배)", keys: ["여배정관장", "레드스파크스"] },
  { league: "kovo_w", code: "VW_GS", ko: "GS칼텍스", keys: ["gs칼텍스", "칼텍스", "지에스"] },
  { league: "kovo_w", code: "VW_IBK", ko: "IBK기업은행", keys: ["ibk기업은행", "기업은행", "ibk"] },
  { league: "kovo_w", code: "VW_HI", ko: "한국도로공사", keys: ["한국도로공사", "도로공사", "도공"] },
  { league: "kovo_w", code: "VW_SOOP", ko: "SOOP(페퍼)", keys: ["soop", "페퍼저축은행", "페퍼"] },
];

function esc(s) {
  return String(s ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}
function fSign(v) {
  if (v === null || v === undefined || Number.isNaN(Number(v))) return "-";
  const n = Number(v);
  return n > 0 ? `+${n.toFixed(1)}` : n.toFixed(1);
}
function fPct(v) {
  return v == null ? "-" : `${(Number(v) * 100).toFixed(1)}%`;
}
function tierB(t) {
  return t === "A" ? "🔥A" : t === "B" ? "✅B" : "⚪C";
}
function normalCdf(z) {
  const sign = z < 0 ? -1 : 1;
  const x = Math.abs(z) / Math.SQRT2;
  const t = 1.0 / (1.0 + 0.3275911 * x);
  const erf = 1.0 - (((((1.061405429 * t - 1.453152027) * t + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t) * Math.exp(-x * x);
  return 0.5 * (1.0 + sign * erf);
}

async function loadKrLeagueData(lk) {
  const bust = Math.floor(Date.now() / 60000);
  try {
    const r = await fetchT(`${BASE_DOCS}/kr_${lk}.json?t=${bust}`, { cache: "no-store" }, 3500);
    if (!r.ok) return null;
    return r.json();
  } catch (_) {
    return null;
  }
}

async function loadKrAllData() {
  const [kbl, wkbl, kovo_m, kovo_w] = await Promise.all([
    loadKrLeagueData("kbl"),
    loadKrLeagueData("wkbl"),
    loadKrLeagueData("kovo_m"),
    loadKrLeagueData("kovo_w"),
  ]);
  return { kbl, wkbl, kovo_m, kovo_w };
}

async function loadOddsBuckets() {
  const bust = Math.floor(Date.now() / 300000);
  try {
    const r = await fetchT(`${BASE_DOCS}/odds_buckets.json?t=${bust}`, { cache: "no-store" }, 3500);
    if (!r.ok) return null;
    return r.json();
  } catch (_) {
    return null;
  }
}

function lookupOddsBucket(bucketsData, leagueKey, isHome, decimalOdds, isProto = false) {
  const lg = bucketsData?.[leagueKey];
  if (!lg || !decimalOdds || decimalOdds <= 1.01) return null;
  const payout = isProto ? 0.87 : 0.96;
  const impliedFair = Math.max(0.05, Math.min(0.95, payout / decimalOdds));
  const list = isHome ? lg.home_buckets : lg.away_buckets;
  if (!Array.isArray(list)) return null;
  const hit = list.find((b) => impliedFair >= b.prob_lo && impliedFair < b.prob_hi) || list[0];
  if (!hit) return null;
  return {
    ...hit,
    league_label: lg.label,
    side_ko: isHome ? "홈" : "원정",
    implied_fair_pct: Number((impliedFair * 100).toFixed(1)),
  };
}

function formatOddsBucketTable(bucketsData, leagueKey = "nba") {
  const lg = bucketsData?.[leagueKey];
  if (!lg) {
    return { text: "배당 구간 실측 데이터가 아직 없습니다.", markup: buildKrHubMenu().markup };
  }
  const fmtRows = (arr) =>
    (arr || [])
      .filter((b) => b.n >= 5)
      .map((b) => {
        const icon = b.tag.includes("꿀") ? "🔥" : b.tag.includes("거품") ? "⚠️" : "•";
        const bias = b.bias_pp > 0 ? `+${b.bias_pp}` : `${b.bias_pp}`;
        return `${icon} <b>${b.bucket}</b> (${b.n}G): 실측 <b>${(b.actual_win_rate * 100).toFixed(1)}%</b> (기대대비 ${bias}%p · ${b.tag})`;
      })
      .join("\n");

  const lines = [
    `📊 <b>[${lg.label}] 배당 구간별 실측 승률</b> (${lg.total_games}경기)`,
    `<i>홈 전체 승률 ${(lg.home_win_rate_overall * 100).toFixed(1)}% · 기준 총점 중앙값 ${lg.median_total}점</i>`,
    `\n🏠 <b>홈팀 배당 구간 (공정배당 기준)</b>\n${fmtRows(lg.home_buckets)}`,
    `\n✈️ <b>원정팀 배당 구간 (공정배당 기준)</b>\n${fmtRows(lg.away_buckets)}`,
    `\n<i>💡 프로토(환급 ~87%) 배당은 공정배당 × 0.87 수준(예: 프로토 1.50 ≈ 공정 1.72)으로 매칭하세요.</i>`,
  ];
  return {
    text: lines.join("\n"),
    markup: {
      inline_keyboard: [
        [
          { text: "🇺🇸 NBA", callback_data: "odds:nba" },
          { text: "🏀 KBL", callback_data: "odds:kbl" },
          { text: "🏀 WKBL", callback_data: "odds:wkbl" },
        ],
        [
          { text: "🏐 남배", callback_data: "odds:kovo_m" },
          { text: "🏐 여배", callback_data: "odds:kovo_w" },
          { text: "🇰🇷 국내허브", callback_data: "kr:hub" },
        ],
      ],
    },
  };
}

async function fetchKrLiveGames(onlyLeague = null) {
  const nowKst = new Date(Date.now() + 9 * 3600 * 1000);
  const todayStr = nowKst.toISOString().slice(0, 10);
  const keys = onlyLeague ? [onlyLeague] : ["kbl", "wkbl", "kovo_m", "kovo_w"];
  const all = await Promise.all(
    keys.map(async (lk) => {
      const m = KR_LEAGUE_META[lk];
      const url = `${NAVER_URL}?fields=basic,schedule&upperCategoryId=${m.upper}&categoryId=${m.cat}&fromDate=${todayStr}&toDate=${todayStr}&size=20`;
      try {
        const resp = await fetchT(url, { headers: NAVER_HDR, cache: "no-store" }, 1800);
        if (!resp.ok) return [];
        const gs = (await resp.json())?.result?.games || [];
        return gs.map((g) => ({
          league_key: lk,
          league_label: m.label,
          sport: m.sport,
          icon: m.icon,
          id: String(g.gameId || ""),
          home_name: g.homeTeamName || "",
          away_name: g.awayTeamName || "",
          home_score: Number(g.homeTeamScore || 0),
          away_score: Number(g.awayTeamScore || 0),
          state: g.statusCode === "RESULT" ? "post" : g.statusCode === "STARTED" ? "in" : "pre",
          status_info: String(g.statusInfo || ""),
          time_kst: String(g.gameDateTime || "").slice(11, 16),
          home_q: Array.isArray(g.homeTeamScoreByQuarter) ? g.homeTeamScoreByQuarter.map((x) => Number(x || 0)) : [],
          away_q: Array.isArray(g.awayTeamScoreByQuarter) ? g.awayTeamScoreByQuarter.map((x) => Number(x || 0)) : [],
          sets: Array.isArray(g.currentScoreBySet) ? g.currentScoreBySet : [],
        }));
      } catch (_) {
        return [];
      }
    })
  );
  return all.flat();
}

async function fetchKrPreTipoffLiveReport(lk, g) {
  if (!g?.naver_id) return null;
  try {
    const [rLu, rPv] = await Promise.all([
      fetchT(`${NAVER_URL}/${encodeURIComponent(g.naver_id)}/lineup`, { headers: NAVER_HDR, cache: "no-store" }, 1800),
      fetchT(`${NAVER_URL}/${encodeURIComponent(g.naver_id)}/preview`, { headers: NAVER_HDR, cache: "no-store" }, 1800),
    ]);
    const lu = rLu.ok ? (await rLu.json())?.result?.lineUpData : null;
    const pv = rPv.ok ? (await rPv.json())?.result?.previewData : null;

    const extractNames = (arr) => {
      if (!Array.isArray(arr)) return [];
      return arr
        .map((p) => p?.playerName || p?.name || p?.korName)
        .filter(Boolean)
        .slice(0, 7);
    };
    const homeStarters = extractNames(lu?.homeLineUp || lu?.home || lu?.homePlayers);
    const awayStarters = extractNames(lu?.awayLineUp || lu?.away || lu?.awayPlayers);

    const pickAce = (side) => {
      const tp = pv?.teamTopPlayer?.[side] || pv?.topPlayer?.[side] || pv?.hotPlayer?.[side];
      if (!tp) return null;
      if (tp.playerName) return `${tp.playerName}(${tp.statValue ?? ""})`;
      const first = Object.values(tp).find((v) => v && typeof v === "object" && v.playerName);
      return first ? `${first.playerName}(${first.statValue ?? ""})` : null;
    };

    const homeAce = pickAce("home");
    const awayAce = pickAce("away");
    if (!homeStarters.length && !awayStarters.length && !homeAce && !awayAce) return null;
    return { home_starters: homeStarters, away_starters: awayStarters, home_ace: homeAce, away_ace: awayAce };
  } catch (_) {
    return null;
  }
}

async function fetchKrLiveDetail(lg) {
  try {
    const [rDet, rRec] = await Promise.all([
      fetchT(`${NAVER_URL}/${encodeURIComponent(lg.id)}`, { headers: NAVER_HDR, cache: "no-store" }, 2800),
      fetchT(`${NAVER_URL}/${encodeURIComponent(lg.id)}/record`, { headers: NAVER_HDR, cache: "no-store" }, 2800),
    ]);
    const det = rDet.ok ? (await rDet.json())?.result?.game : null;
    const rec = rRec.ok ? (await rRec.json())?.result?.recordData : null;
    return { det, rec };
  } catch (_) {
    return { det: null, rec: null };
  }
}

function buildKrHubMenu() {
  return {
    text: "🇰🇷 <b>국내 4대 스포츠 AI 분석 허브</b>\n종목을 선택하시면 오늘 경기 예측(승패 · 핸디 · 언오버 · 쿼터/세트)과 실시간 라이브를 바로 보실 수 있습니다!",
    markup: {
      inline_keyboard: [
        [
          { text: "🏀 KBL 남자농구", callback_data: "kr:list:kbl" },
          { text: "🏀 WKBL 여자농구", callback_data: "kr:list:wkbl" },
        ],
        [
          { text: "🏐 V-리그 남자배구", callback_data: "kr:list:kovo_m" },
          { text: "🏐 V-리그 여자배구", callback_data: "kr:list:kovo_w" },
        ],
        [
          { text: "🔴 국내 실시간 라이브", callback_data: "kr:live" },
          { text: "📊 배당구간 실측", callback_data: "odds:kbl" },
        ],
        [
          { text: "📒 내 배팅 가계부", callback_data: "ledger:view" },
          { text: "🇺🇸 NBA 메뉴로", callback_data: "menu:today" },
        ],
      ],
    },
  };
}

function buildKrLeagueList(lk, data) {
  const m = KR_LEAGUE_META[lk];
  const games = data?.today_predictions || [];
  if (!games.length) {
    return {
      text: `${m.icon} <b>${m.label}</b>: 예정된 경기가 없습니다.`,
      markup: buildKrHubMenu().markup,
    };
  }
  const rows = games.map((g, i) => [
    {
      text: `${m.icon} ${g.away_ko} @ ${g.home_ko} (${(g.tipoff_kst || "").replace(" KST", "")})`,
      callback_data: `kr:game:${lk}:${i}`,
    },
  ]);
  rows.push([
    { text: "🔴 국내 라이브", callback_data: "kr:live" },
    { text: "🇰🇷 국내 4종목 허브", callback_data: "kr:hub" },
  ]);
  const acc = data?.backtest_metrics?.win_model?.accuracy;
  const accTxt = acc ? ` | 백테스트 승패 ${(acc * 100).toFixed(1)}%` : "";
  return {
    text: `${m.icon} <b>${m.label} AI 예측</b> (${data.slate_date}, ${games.length}경기${accTxt})\n경기를 터치하면 상세 예측을 볼 수 있습니다.`,
    markup: { inline_keyboard: rows },
  };
}

function formatKrGameCard(lk, g, idx, preLive = null) {
  const m = KR_LEAGUE_META[lk];
  const ml = g.moneyline || {};
  if (m.sport === "volleyball") {
    const sh = g.set_handicap || {};
    const s1 = g.set1 || {};
    const hts = g.team_stats?.home || {};
    const ats = g.team_stats?.away || {};
    const lines = [
      `🏐 <b>[${m.label}] ${g.away_ko} @ ${g.home_ko}</b> (${g.tipoff_kst})`,
      `• 승패: <b>${ml.pick_ko} 승</b> (${tierB(ml.tier)}, ${fPct(ml.pick_prob)})`,
      `• 세트핸디: <b>${esc(sh.pick_label)}</b> (${tierB(sh.tier)}, ${fPct(sh.pick_prob)}) | 예상 ${g.pred_sets}세트`,
      `• 점수핸디/총점: 적정마진 ${g.home_ko} ${fSign(g.pred_point_margin_home)} · 예상 총점 <b>${g.pred_total}점</b>`,
      `• 1세트: <b>${s1.pick_ko} 우세</b> (${fPct(s1.pick_prob)}, 1S 예상 ${s1.pred_total}점)`,
      `\n📊 <b>최근 12G 핵심 지표 (공격% / 블로킹 / 서브 / 리시브% / 범실)</b>`,
      `• ${g.away_ko}: ${ats.atk}% / ${ats.blk} / ${ats.srv} / ${ats.rcv}% / 범실 ${ats.err}`,
      `• ${g.home_ko}: ${hts.atk}% / ${hts.blk} / ${hts.srv} / ${hts.rcv}% / 범실 ${hts.err}`,
    ];
    if (g.signals?.tags?.length) {
      lines.push(`\n⚡ <b>프로 시그널 (피로·상성·상대전적)</b>\n` + g.signals.tags.slice(0, 3).map((t) => `• ${esc(t)}`).join("\n"));
    }
    if (preLive) {
      const luLines = [];
      if (preLive.away_starters?.length || preLive.home_starters?.length) {
        if (preLive.away_starters?.length) luLines.push(`• ${g.away_ko} 선발: ${esc(preLive.away_starters.join(", "))}`);
        if (preLive.home_starters?.length) luLines.push(`• ${g.home_ko} 선발: ${esc(preLive.home_starters.join(", "))}`);
      } else if (preLive.away_ace || preLive.home_ace) {
        luLines.push(`• 핵심 에이스: ${g.away_ko} ${esc(preLive.away_ace || "-")} vs ${g.home_ko} ${esc(preLive.home_ace || "-")} (선발은 경기 직전 공개)`);
      }
      if (luLines.length) lines.push(`\n📋 <b>직전 라인업·에이스 체크</b>\n` + luLines.join("\n"));
    }
    return {
      text: lines.join("\n"),
      markup: {
        inline_keyboard: [
          [
            { text: "🔴 실시간 라이브 체크", callback_data: `kr:livegame:${lk}:${g.naver_id}` },
            { text: "🤖 AI 의견", callback_data: `kr:ai:${lk}:${idx}` },
          ],
          [
            { text: `⬅️ ${m.label}`, callback_data: `kr:list:${lk}` },
            { text: "🇰🇷 국내 허브", callback_data: "kr:hub" },
          ],
        ],
      },
    };
  }

  // Korean Basketball (KBL / WKBL)
  const q = g.quarters || {};
  const lines = [
    `🏀 <b>[${m.label}] ${g.away_ko} @ ${g.home_ko}</b> (${g.tipoff_kst})`,
    `🎯 예상 스코어: <b>${g.away_ko} ${Math.round(g.pred_away_score)} - ${Math.round(g.pred_home_score)} ${g.home_ko}</b> (총 <b>${g.pred_total}점</b>)`,
    `• 승패: <b>${ml.pick_ko} 승</b> (${tierB(ml.tier)}, ${fPct(ml.pick_prob)})`,
    `• 적정 핸디: ${g.home_ko} <b>${fSign(g.spread?.fair_home_spread)}</b> (예상 마진 ${fSign(g.pred_margin_home)}점)`,
  ];
  if (q.q1) {
    lines.push(
      `\n⏱️ <b>쿼터별 예상</b>\n` +
        `• 1Q: ${g.away_ko} ${q.q1.away}-${q.q1.home} ${g.home_ko} (합 ${q.q1.total}) → <b>${q.q1.pick_ko}</b> ${fPct(q.q1.pick_prob)}\n` +
        `• 2Q: ${g.away_ko} ${q.q2.away}-${q.q2.home} ${g.home_ko} (합 ${q.q2.total}) | 전반 합 <b>${q.first_half.total}</b>\n` +
        `• 3Q: ${g.away_ko} ${q.q3.away}-${q.q3.home} ${g.home_ko} (합 ${q.q3.total}) | 4Q 합 ${q.q4.total}`
    );
  }
  if (g.signals?.tags?.length) {
    lines.push(`\n⚡ <b>프로 시그널</b>\n` + g.signals.tags.slice(0, 3).map((t) => `• ${esc(t)}`).join("\n"));
  }
  if (preLive) {
    const luLines = [];
    if (preLive.away_starters?.length || preLive.home_starters?.length) {
      if (preLive.away_starters?.length) luLines.push(`• ${g.away_ko} 선발: ${esc(preLive.away_starters.join(", "))}`);
      if (preLive.home_starters?.length) luLines.push(`• ${g.home_ko} 선발: ${esc(preLive.home_starters.join(", "))}`);
    } else if (preLive.away_ace || preLive.home_ace) {
      luLines.push(`• 핵심 에이스: ${g.away_ko} ${esc(preLive.away_ace || "-")} vs ${g.home_ko} ${esc(preLive.home_ace || "-")}`);
    }
    if (luLines.length) lines.push(`\n📋 <b>직전 라인업·에이스 체크</b>\n` + luLines.join("\n"));
  }
  return {
    text: lines.join("\n"),
    markup: {
      inline_keyboard: [
        [
          { text: "🔴 실시간 라이브 체크", callback_data: `kr:livegame:${lk}:${g.naver_id}` },
          { text: "🤖 AI 의견", callback_data: `kr:ai:${lk}:${idx}` },
        ],
        [
          { text: `⬅️ ${m.label}`, callback_data: `kr:list:${lk}` },
          { text: "🇰🇷 국내 허브", callback_data: "kr:hub" },
        ],
      ],
    },
  };
}

function buildKrLiveList(liveGames) {
  const active = liveGames.filter((g) => g.state === "in");
  const todayPre = liveGames.filter((g) => g.state === "pre");
  const list = active.length ? active : todayPre;
  if (!list.length) {
    return {
      text: "🔴 현재 진행 중이거나 오늘 남은 국내 4종목 경기가 없습니다.",
      markup: buildKrHubMenu().markup,
    };
  }
  const rows = list.map((g) => {
    const tag = g.state === "in" ? "🔴" : "🕒";
    const sc = g.state === "in" ? `${g.away_score}-${g.home_score} (${g.status_info})` : g.time_kst;
    return [{ text: `${tag} [${g.league_label.split(" ")[0]}] ${g.away_name} @ ${g.home_name} ${sc}`, callback_data: `kr:livegame:${g.league_key}:${g.id}` }];
  });
  rows.push([
    { text: "🔄 새로고침", callback_data: "kr:live" },
    { text: "🇰🇷 국내 4종목 허브", callback_data: "kr:hub" },
  ]);
  return {
    text: active.length
      ? `🔴 <b>국내 4종목 실시간 진행 중 (${active.length}경기)</b>\n경기를 누르면 실시간 야투율/공격성공률·범실 기반 가이드가 뜹니다!`
      : `🕒 <b>오늘 예정된 국내 4종목 경기 (${todayPre.length}경기)</b>\n경기 시작 후 누르면 실시간 분석이 뜹니다.`,
    markup: { inline_keyboard: rows },
  };
}

async function formatKrLiveGameCard(lk, gameId, leagueData) {
  const m = KR_LEAGUE_META[lk];
  const liveGames = await fetchKrLiveGames(lk);
  const lg = liveGames.find((x) => x.id === gameId);
  const pre = (leagueData?.today_predictions || []).find((x) => x.naver_id === gameId);
  if (!lg) {
    return { text: "해당 경기의 실시간 정보를 찾을 수 없습니다.", markup: buildKrHubMenu().markup };
  }
  if (lg.state === "pre") {
    const idx = (leagueData?.today_predictions || []).findIndex((x) => x.naver_id === gameId);
    if (pre && idx >= 0) return formatKrGameCard(lk, pre, idx);
    return { text: `🕒 ${lg.away_name} @ ${lg.home_name} (${lg.time_kst} 시작 예정)`, markup: buildKrHubMenu().markup };
  }

  const { det, rec } = await fetchKrLiveDetail(lg);
  const lines = [`🔴 <b>[${m.label}] ${lg.away_name} ${lg.away_score} - ${lg.home_score} ${lg.home_name}</b> (${esc(det?.statusInfo || lg.status_info)})`];

  if (m.sport === "volleyball") {
    const sets = (det?.currentScoreBySet || lg.sets || []).filter((s) => (s.homeScore || 0) + (s.awayScore || 0) > 0);
    if (sets.length) {
      lines.push("<code>" + sets.map((s) => `${s.set}S ${s.awayScore}-${s.homeScore}`).join(" | ") + "</code>");
    }
    const gr = rec?.gameRecord;
    if (gr?.home && gr?.away) {
      const h = gr.home, a = gr.away;
      const hAtk = Number(h.attackSuccessRate || 0).toFixed(1);
      const aAtk = Number(a.attackSuccessRate || 0).toFixed(1);
      const hErr = Number(h.totalErrorCount || 0), aErr = Number(a.totalErrorCount || 0);
      const hBlk = Number(h.blockSuccessCount || 0), aBlk = Number(a.blockSuccessCount || 0);
      const hRcv = Number(h.receiveSuccessRate || 0).toFixed(1), aRcv = Number(a.receiveSuccessRate || 0).toFixed(1);

      const curSetsTot = sets.reduce((acc, s) => acc + Number(s.homeScore || 0) + Number(s.awayScore || 0), 0);
      const curSetIdx = sets.length;
      const setDiff = lg.home_score - lg.away_score;
      const expRemSets = lg.state === "post" ? 0 : (Math.abs(setDiff) >= 2 ? 1.2 : Math.abs(setDiff) === 1 ? 1.8 : 2.3);
      const projTotPts = curSetsTot + expRemSets * 45.0;

      lines.push(
        `\n⚡ <b>실시간 배구 핵심 스탯</b>\n` +
          `• ${lg.away_name}: 공격 <b>${aAtk}%</b> · 블로킹 ${aBlk} · 리시브 ${aRcv}% · 범실 ${aErr}\n` +
          `• ${lg.home_name}: 공격 <b>${hAtk}%</b> · 블로킹 ${hBlk} · 리시브 ${hRcv}% · 범실 ${hErr}`
      );
      if (lg.state === "in") {
        const atkEdge = Number(hAtk) - Number(aAtk);
        const errEdge = aErr - hErr; // positive favors home
        const momTeam = (atkEdge * 0.6 + errEdge * 1.1) >= 0 ? lg.home_name : lg.away_name;
        lines.push(
          `\n🎯 <b>실시간 배구 가이드 (${curSetIdx}세트 진행)</b>\n` +
            `• 경기력 우세(공격·범실): <b>${momTeam}</b> (공격차 ${fSign(atkEdge)}%, 범실차 ${aErr - hErr >= 0 ? `${lg.away_name} +${aErr - hErr}많음` : `${lg.home_name} +${hErr - aErr}많음`})\n` +
            `• 잔여 포함 예상 총점: <b>약 ${Math.round(projTotPts)}점</b> (사전 예상 ${pre?.pred_total ?? "-"}점)`
        );
      }
    }
  } else {
    // KBL / WKBL live basketball
    const hq = (det?.homeTeamScoreByQuarter || lg.home_q || []).filter((x) => x !== "-" && Number(x) >= 0).map(Number);
    const aq = (det?.awayTeamScoreByQuarter || lg.away_q || []).filter((x) => x !== "-" && Number(x) >= 0).map(Number);
    if (hq.length) {
      lines.push("<code>" + hq.slice(0, 4).map((hv, i) => `${i + 1}Q ${aq[i] ?? 0}-${hv}`).join(" | ") + "</code>");
    }
    if (rec?.home && rec?.away) {
      const ps = (s) => {
        const fgm = Number(s.normalFg || (Number(s.fg || 0) + Number(s.threep || 0)));
        const fga = Number(s.normalFgA || (Number(s.fgA || 0) + Number(s.threepA || 0)));
        const t3 = Number(s.threep || 0), t3a = Number(s.threepA || 0);
        const efg = fga > 0 ? ((100 * (fgm + 0.5 * t3)) / fga).toFixed(1) : "-";
        return { fg: `${fgm}-${fga}`, fgP: fga > 0 ? ((100 * fgm) / fga).toFixed(0) : "-", t3: `${t3}-${t3a}`, efg, tov: Number(s.to || 0) };
      };
      const hs = ps(rec.home), as = ps(rec.away);
      lines.push(
        `\n⚡ <b>실시간 야투율</b>\n` +
          `• ${lg.away_name}: FG ${as.fg}(${as.fgP}%) · 3P ${as.t3} · eFG <b>${as.efg}%</b> · TOV ${as.tov}\n` +
          `• ${lg.home_name}: FG ${hs.fg}(${hs.fgP}%) · 3P ${hs.t3} · eFG <b>${hs.efg}%</b> · TOV ${hs.tov}`
      );
      if (pre) {
        lines.push(`• 사전 AI 예상: ${pre.away_ko} ${Math.round(pre.pred_away_score)}-${Math.round(pre.pred_home_score)} ${pre.home_ko} (총 ${pre.pred_total})`);
      }
    }
  }

  return {
    text: lines.join("\n"),
    markup: {
      inline_keyboard: [
        [
          { text: "🔄 새로고침", callback_data: `kr:livegame:${lk}:${gameId}` },
          { text: "🔴 국내 라이브", callback_data: "kr:live" },
        ],
        [{ text: "🇰🇷 국내 4종목 허브", callback_data: "kr:hub" }],
      ],
    },
  };
}

function detectKrIntent(text) {
  const low = text.toLowerCase().replace(/\s+/g, "");
  if (/^\/?kr$|^\/?국내|국내종목|국내스포츠|국농|국배/.test(low)) return { type: "hub" };
  if (/^\/?kbl$|남농|남자농구/.test(low)) return { type: "league", league: "kbl" };
  if (/^\/?wkbl$|여농|여자농구/.test(low)) return { type: "league", league: "wkbl" };
  if (/남배|남자배구|kovo남/.test(low)) return { type: "league", league: "kovo_m" };
  if (/여배|여자배구|wkovo/.test(low)) return { type: "league", league: "kovo_w" };

  // Check specific KR team names (only unambiguous ones, or with context)
  for (const item of KR_TEAM_LOOKUP) {
    for (const k of item.keys) {
      // Avoid short 2-char ASCII collision inside English words (e.g., 'kt','sk','lg','db','ok','gs')
      if (/^[a-z]{2,3}$/.test(k)) {
        const re = new RegExp(`(?:^|[^a-z])${k}(?=$|[^a-z])`, "i");
        if (re.test(text)) return { type: "team", league: item.league, code: item.code, ko: item.ko };
      } else if (low.includes(k)) {
        return { type: "team", league: item.league, code: item.code, ko: item.ko };
      }
    }
  }
  // Ambiguous shared Korean words: 정관장, 삼성, 우리, KB -> check if 배구/농구 mentioned
  if (/정관장/.test(low)) return { type: "team", league: /여배|배구|세트/.test(low) ? "kovo_w" : "kbl", code: /여배|배구|세트/.test(low) ? "VW_KGC" : "KBL_KGC", ko: "정관장" };
  if (/배구|세트핸디|3-0|3-1|v리그/.test(low)) return { type: "hub" };
  return null;
}

function evaluateKrBet(text, lk, g, oddsBuckets = null, preLive = null, bankroll = 600000) {
  // Quick quantitative EV evaluation for KR Basketball OR Volleyball bets!
  const cleaned = text.replace(/[1-4]\s*쿼터?|[1-5]\s*세트|[1-4]q|[12]h/gi, " ");
  let market = null, dir = null, line = null, odds = null, span = "";

  const ouM = cleaned.match(/(오버|언더|over|under)\s*(\d{2,3}(?:\.\d)?)/i) || cleaned.match(/(\d{2,3}(?:\.\d)?)\s*(오버|언더|over|under)/i);
  if (ouM) {
    market = "TOTAL"; span = ouM[0];
    const f = isNaN(Number(ouM[1]));
    dir = /오버|over/i.test(f ? ouM[1] : ouM[2]) ? "OVER" : "UNDER";
    line = Number(f ? ouM[2] : ouM[1]);
  }
  if (!market) {
    const spM = cleaned.match(/([+-]\s*\d{1,2}(?:\.\d)?)\s*(?:플핸|마핸|프핸|핸디|세트|점)?/);
    if (spM) { market = "SPREAD"; span = spM[0]; line = Number(spM[1].replace(/\s+/g, "")); }
    else {
      const k1 = cleaned.match(/(플핸|마핸|프핸)\s*(\d{1,2}(?:\.\d)?)/);
      const k2 = cleaned.match(/(\d{1,2}(?:\.\d)?)\s*(플핸|마핸|프핸)/);
      const k = k1 || k2;
      if (k) {
        market = "SPREAD";
        span = k[0];
        const w = k1 ? k[1] : k[2];
        const v = Number(k1 ? k[2] : k[1]);
        line = w === "마핸" ? -v : v;
      }
    }
  }
  let forOdds = span ? cleaned.replace(span, " ") : cleaned;
  forOdds = forOdds.replace(/[+-]\s*\d{1,2}(?:\.\d)?/g, " ");
  for (const m of forOdds.matchAll(/(?:^|[^\d.+-])(\d\.\d{1,2})(배)?(?=$|[^\d.])/g)) {
    if (m[1].endsWith(".5") && !m[2]) continue;
    const v = Number(m[1]);
    if (v >= 1.05 && v <= 9.99) { odds = v; break; }
  }
  if (!market && (odds || /승/.test(cleaned))) market = "MONEYLINE";
  if (!market || (line === null && odds === null)) return null;

  // Determine picked team
  const low = text.toLowerCase();
  const pickHome = low.includes(g.home_ko.toLowerCase().replace(/\(.*\)/, "")) || !low.includes(g.away_ko.toLowerCase().replace(/\(.*\)/, ""));
  const pickKo = pickHome ? g.home_ko : g.away_ko;
  const isVball = KR_LEAGUE_META[lk].sport === "volleyball";

  let pWin = 0.5, title = "", detail = "";
  if (isVball) {
    if (market === "SPREAD" && Math.abs(line) <= 2.5) {
      // Set handicap -1.5 / +1.5
      const pHomeM15 = g.set_handicap?.home_minus_1_5_prob ?? 0.4;
      const pAwayM15 = g.set_handicap?.away_minus_1_5_prob ?? 0.4;
      if (line < 0) pWin = pickHome ? pHomeM15 : pAwayM15;
      else pWin = pickHome ? (1.0 - pAwayM15) : (1.0 - pHomeM15);
      title = `${pickKo} 세트핸디 ${fSign(line)}`;
      detail = `예상 세트마진 ${g.home_ko} ${fSign(g.pred_set_margin_home)} (예상 ${g.pred_sets}세트)`;
    } else if (market === "SPREAD") {
      const mu = pickHome ? g.pred_point_margin_home : -g.pred_point_margin_home;
      pWin = Math.max(0.08, Math.min(0.92, normalCdf((mu + line) / (g.spread?.sigma || 12.0))));
      title = `${pickKo} 점수핸디 ${fSign(line)}`;
      detail = `예상 점수마진 ${pickKo} ${fSign(mu)}점`;
    } else if (market === "TOTAL") {
      const isS1 = /1세트|1s/i.test(text) || (line >= 38 && line <= 54);
      const muT = isS1 ? (g.set1?.pred_total || 45.5) : g.pred_total;
      const sigT = isS1 ? 5.2 : (g.total?.sigma || 16.0);
      const diff = dir === "OVER" ? muT - line : line - muT;
      pWin = Math.max(0.08, Math.min(0.92, normalCdf(diff / sigT)));
      title = `${g.away_ko}@${g.home_ko} ${isS1 ? "1세트" : "총점"} ${dir === "OVER" ? "오버" : "언더"} ${line}`;
      detail = `모델 예상 ${muT}점 (기준 대비 ${fSign(diff)}점)`;
    } else {
      pWin = pickHome ? g.moneyline.home_win_prob : g.moneyline.away_win_prob;
      title = `${pickKo} 승`;
      detail = `모델 승률 ${fPct(pWin)}`;
    }
  } else {
    // KBL / WKBL basketball
    const isQ = /[1-4]쿼|[1-4]q/i.test(text) || (market === "TOTAL" && line >= 22 && line <= 58);
    if (market === "TOTAL") {
      const muT = isQ ? (g.quarters?.q1?.total || g.pred_total / 4) : g.pred_total;
      const sigT = isQ ? 7.2 : (g.total?.sigma || 14.0);
      const diff = dir === "OVER" ? muT - line : line - muT;
      pWin = Math.max(0.08, Math.min(0.92, normalCdf(diff / sigT)));
      title = `${g.away_ko}@${g.home_ko} ${isQ ? "쿼터" : "풀게임"} ${dir === "OVER" ? "오버" : "언더"} ${line}`;
      detail = `모델 예상 ${muT.toFixed(1)}점 (차이 ${fSign(diff)}점)`;
    } else if (market === "SPREAD") {
      const mu = (pickHome ? g.pred_margin_home : -g.pred_margin_home) * (isQ ? 0.25 : 1.0);
      const sig = isQ ? 5.8 : (g.spread?.sigma || 10.5);
      pWin = Math.max(0.08, Math.min(0.92, normalCdf((mu + line) / sig)));
      title = `${pickKo} ${isQ ? "쿼터" : ""}핸디 ${fSign(line)}`;
      detail = `모델 예상 마진 ${pickKo} ${fSign(mu)}점`;
    } else {
      pWin = pickHome ? g.moneyline.home_win_prob : g.moneyline.away_win_prob;
      title = `${pickKo} 승`;
      detail = `모델 예상 마진 ${pickKo} ${fSign(pickHome ? g.pred_margin_home : -g.pred_margin_home)}점`;
    }
  }

  const fairOdds = (1.0 / Math.max(pWin, 0.05)).toFixed(2);
  let evTxt = "", verdict = pWin >= 0.57 ? "✅ 모델 우세" : pWin >= 0.50 ? "⚠️ 근소 우세" : "❌ 비추천";
  let evVal = null;
  if (odds) {
    const be = (100.0 / odds).toFixed(1);
    evVal = (pWin * odds - 1.0) * 100.0;
    verdict = evVal >= 4.0 ? "✅ 진입 추천 (밸류)" : evVal >= -1.5 ? "⚠️ 보합 (신중)" : "❌ 패스 (배당 부족)";
    evTxt = `\n• 배당 ${odds} 손익분기 ${be}% → <b>EV ${evVal > 0 ? "+" : ""}${evVal.toFixed(1)}%</b>`;
  }
  // Bankroll-aware recommended stake (default 600,000 KRW, 2% base ~ 5% hard cap)
  const br = Math.max(50000, Number(bankroll || 600000));
  let recPct = 0, recLbl = "패스 (0%)";
  if (evVal !== null) {
    if (evVal >= 12.0) { recPct = 0.05; recLbl = "최상급 상한 5%"; }
    else if (evVal >= 7.0) { recPct = 0.035; recLbl = "강한 밸류 3.5%"; }
    else if (evVal >= 3.0) { recPct = 0.02; recLbl = "기본 1유닛 2%"; }
    else { recPct = 0; recLbl = "패스 (EV 부족)"; }
  } else if (pWin >= 0.65) { recPct = 0.03; recLbl = "고신뢰 3%"; }
  else if (pWin >= 0.57) { recPct = 0.02; recLbl = "기본 2%"; }
  const recAmt = recPct > 0 ? Math.max(1000, Math.round((br * recPct) / 1000) * 1000) : 0;
  const stakeTxt = `\n• 💰 권장 금액(시드 ${Math.round(br).toLocaleString("en-US")}원): <b>${recAmt > 0 ? `${recAmt.toLocaleString("en-US")}원` : "0원 (패스)"}</b> (${recLbl})`;

  let extra = "";
  if (odds && oddsBuckets && market === "MONEYLINE") {
    const bk = lookupOddsBucket(oddsBuckets, lk, pickHome, odds, true);
    if (bk) {
      const bSign = bk.bias_pp > 0 ? `+${bk.bias_pp}` : `${bk.bias_pp}`;
      extra += `\n• 📊 배당구간 실측(${bk.side_ko} ${bk.bucket}, ${bk.n}G): <b>${(bk.actual_win_rate * 100).toFixed(1)}%</b> (기대대비 ${bSign}%p · ${bk.tag})`;
    }
  }
  if (g.signals?.tags?.length) {
    extra += `\n• ⚡ 참고: ${esc(g.signals.tags.slice(0, 2).join(" | "))}`;
  }
  if (preLive?.home_starters?.length || preLive?.away_starters?.length) {
    extra += `\n• 📋 선발확정: ${g.away_ko}(${esc((preLive.away_starters || []).slice(0, 4).join(","))}) vs ${g.home_ko}(${esc((preLive.home_starters || []).slice(0, 4).join(","))})`;
  }
  return `🧮 <b>[${KR_LEAGUE_META[lk].label}] ${esc(title)}${odds ? ` @ ${odds}` : ""}</b>\n🎯 <b>${verdict}</b>\n• 모델 확률 <b>${(pWin * 100).toFixed(1)}%</b> (적정 ${fairOdds})${evTxt}${stakeTxt}\n• ${esc(detail)}${extra}`;
}

module.exports = {
  KR_LEAGUE_META,
  loadKrLeagueData,
  loadKrAllData,
  loadOddsBuckets,
  lookupOddsBucket,
  formatOddsBucketTable,
  fetchKrLiveGames,
  fetchKrPreTipoffLiveReport,
  buildKrHubMenu,
  buildKrLeagueList,
  formatKrGameCard,
  buildKrLiveList,
  formatKrLiveGameCard,
  detectKrIntent,
  evaluateKrBet,
};
