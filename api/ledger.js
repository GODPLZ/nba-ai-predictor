/**
 * 100% Private Auto-Settling Bet Ledger stored inside the user's own 1:1 Telegram chat
 * as a silently pinned JSON document (bet_ledger.json).
 * Zero public exposure, zero extra accounts/DBs, zero npm dependencies.
 */

const LEDGER_FILENAME = "bet_ledger.json";
const DEFAULT_SEED_KRW = 600000;
const ESPN_SB_URL = "https://site.api.espn.com/apis/site/v2/sports/basketball/nba/scoreboard";
const NAVER_URL = "https://api-gw.sports.naver.com/schedule/games";
const NAVER_HDR = { "User-Agent": "Mozilla/5.0", "Referer": "https://m.sports.naver.com/" };

async function fetchT(url, opts = {}, ms = 3500) {
  const ctrl = new AbortController();
  const id = setTimeout(() => ctrl.abort(), ms);
  try {
    return await fetch(url, { ...opts, signal: ctrl.signal });
  } finally {
    clearTimeout(id);
  }
}

function esc(s) {
  return String(s ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

function fmtWon(n) {
  const v = Math.round(Number(n || 0));
  return `${v > 0 ? "+" : ""}${v.toLocaleString("en-US")}원`;
}

function fmtStake(n) {
  return `${Math.round(Number(n || 0)).toLocaleString("en-US")}원`;
}

function fmtSign(v) {
  if (v === null || v === undefined || Number.isNaN(Number(v))) return "";
  const n = Number(v);
  return n > 0 ? `+${n}` : `${n}`;
}

async function tgJson(token, method, payload) {
  const r = await fetchT(`https://api.telegram.org/bot${token}/${method}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  }, 4000);
  return r.json();
}

function getCurrentBankroll(ledger) {
  const initialSeed = Number(ledger?.seed || DEFAULT_SEED_KRW);
  const settled = (ledger?.bets || []).filter((b) => b.status !== "PENDING");
  const net = settled.reduce((a, b) => a + Number(b.profit || 0), 0);
  return {
    initial_seed: initialSeed,
    net_profit: net,
    current_bankroll: Math.max(50000, initialSeed + net),
  };
}

function calcRecommendedStake(evPct, pWin, odds, bankroll = DEFAULT_SEED_KRW, isParlay = false) {
  const br = Math.max(50000, Number(bankroll || DEFAULT_SEED_KRW));
  // Hard cap: 5% max per single bet, 2% max for multi-leg parlays
  const maxPct = isParlay ? 0.02 : 0.05;
  let pct = 0;
  let tierLabel = "패스 (0%)";

  if (evPct !== null && evPct !== undefined) {
    if (evPct < 3.0) {
      pct = 0;
      tierLabel = "패스 (EV 부족)";
    } else if (evPct < 7.0) {
      pct = isParlay ? 0.01 : 0.02;
      tierLabel = isParlay ? "다폴 소액 1%" : "기본 1유닛 (2%)";
    } else if (evPct < 12.0) {
      pct = isParlay ? 0.015 : 0.035;
      tierLabel = isParlay ? "다폴 1.5%" : "강한 밸류 (3.5%)";
    } else {
      pct = maxPct;
      tierLabel = isParlay ? "다폴 상한 (2%)" : "최상급 상한 (5%)";
    }
  } else {
    // No odds provided -> conservative probability-based guide
    if (pWin >= 0.65) {
      pct = isParlay ? 0.015 : 0.03;
      tierLabel = "모델 고신뢰 (3%)";
    } else if (pWin >= 0.57) {
      pct = isParlay ? 0.01 : 0.02;
      tierLabel = "기본 1유닛 (2%)";
    } else {
      pct = 0;
      tierLabel = "관망/패스 (배당 확인 필요)";
    }
  }

  // Round cleanly to nearest 1,000 KRW
  const amount = pct > 0 ? Math.max(1000, Math.round((br * pct) / 1000) * 1000) : 0;
  return {
    bankroll: br,
    pct: Number((pct * 100).toFixed(1)),
    amount,
    tier_label: tierLabel,
    unit_2pct: Math.round((br * 0.02) / 1000) * 1000,
    max_5pct: Math.round((br * 0.05) / 1000) * 1000,
  };
}

async function loadLedger(token, chatId) {
  try {
    const chatRes = await tgJson(token, "getChat", { chat_id: chatId });
    const pin = chatRes?.result?.pinned_message;
    const doc = pin?.document;
    if (!doc || doc.file_name !== LEDGER_FILENAME) {
      return { ledger: { version: 1, seed: DEFAULT_SEED_KRW, next_id: 1, bets: [] }, pinMsgId: null };
    }
    const fileRes = await tgJson(token, "getFile", { file_id: doc.file_id });
    const fpath = fileRes?.result?.file_path;
    if (!fpath) return { ledger: { version: 1, seed: DEFAULT_SEED_KRW, next_id: 1, bets: [] }, pinMsgId: pin.message_id };
    const dl = await fetchT(`https://api.telegram.org/file/bot${token}/${fpath}`, { cache: "no-store" }, 3500);
    if (!dl.ok) return { ledger: { version: 1, seed: DEFAULT_SEED_KRW, next_id: 1, bets: [] }, pinMsgId: pin.message_id };
    const parsed = await dl.json();
    if (!Array.isArray(parsed.bets)) parsed.bets = [];
    if (!parsed.seed) parsed.seed = DEFAULT_SEED_KRW;
    if (!parsed.next_id) parsed.next_id = (parsed.bets.reduce((m, b) => Math.max(m, Number(b.id || 0)), 0) || 0) + 1;
    return { ledger: parsed, pinMsgId: pin.message_id };
  } catch (e) {
    console.error("loadLedger error:", e);
    return { ledger: { version: 1, seed: DEFAULT_SEED_KRW, next_id: 1, bets: [] }, pinMsgId: null };
  }
}

async function saveLedger(token, chatId, ledger, pinMsgId = null) {
  ledger.updated_at = new Date().toISOString();
  const settled = ledger.bets.filter((b) => b.status !== "PENDING");
  const net = settled.reduce((a, b) => a + Number(b.profit || 0), 0);
  const caption = `📒 비공개 배팅 가계부 저장소 (총 ${ledger.bets.length}건 · 순손익 ${fmtWon(net)} · 삭제금지)`;
  const jsonBytes = JSON.stringify(ledger, null, 2);

  // Try updating existing pinned document in-place (zero chat clutter!)
  if (pinMsgId) {
    try {
      const form = new FormData();
      form.append("chat_id", String(chatId));
      form.append("message_id", String(pinMsgId));
      form.append("media", JSON.stringify({ type: "document", media: "attach://ledgerfile", caption }));
      form.append("ledgerfile", new Blob([jsonBytes], { type: "application/json" }), LEDGER_FILENAME);
      const r = await fetch(`https://api.telegram.org/bot${token}/editMessageMedia`, { method: "POST", body: form });
      const j = await r.json();
      if (j.ok) return pinMsgId;
    } catch (_) {
      // Fall through to create a fresh pinned document
    }
  }

  // First time (or if old pin was deleted): send silently & pin silently
  const form = new FormData();
  form.append("chat_id", String(chatId));
  form.append("caption", caption);
  form.append("disable_notification", "true");
  form.append("document", new Blob([jsonBytes], { type: "application/json" }), LEDGER_FILENAME);
  const r = await fetch(`https://api.telegram.org/bot${token}/sendDocument`, { method: "POST", body: form });
  const j = await r.json();
  const newId = j?.result?.message_id;
  if (newId) {
    await tgJson(token, "pinChatMessage", {
      chat_id: chatId,
      message_id: newId,
      disable_notification: true,
    });
  }
  return newId || null;
}

function parseStakeAmount(text) {
  // Supports: "5만", "5만원", "3.5만", "100,000원", "50000", "5천원", "2u"
  const mMan = text.match(/(\d+(?:\.\d+)?)\s*만\s*원?/);
  if (mMan) return Math.round(Number(mMan[1]) * 10000);
  const mCheon = text.match(/(\d+(?:\.\d+)?)\s*천\s*원?/);
  if (mCheon) return Math.round(Number(mCheon[1]) * 1000);
  const mWon = text.match(/(\d{1,3}(?:,\d{3})+|\d{4,8})\s*원?/);
  if (mWon) return Math.round(Number(mWon[1].replace(/,/g, "")));
  const mUnit = text.match(/(\d+(?:\.\d+)?)\s*(?:u|유닛)/i);
  if (mUnit) return Math.round(Number(mUnit[1]) * 10000);
  return null;
}

function parseSingleLeg(segText, nbaGames, krAll, krModule, nbaFindTeamCodes) {
  const noStake = segText.trim();
  if (!noStake) return null;

  // Detect period (FULL, Q1..Q4, 1H, 2H, S1)
  let period = "FULL";
  let periodLabel = "풀게임";
  if (/1\s*쿼|1q/i.test(noStake)) { period = "Q1"; periodLabel = "1Q"; }
  else if (/2\s*쿼|2q/i.test(noStake)) { period = "Q2"; periodLabel = "2Q"; }
  else if (/3\s*쿼|3q/i.test(noStake)) { period = "Q3"; periodLabel = "3Q"; }
  else if (/4\s*쿼|4q/i.test(noStake)) { period = "Q4"; periodLabel = "4Q"; }
  else if (/전반|1h/i.test(noStake)) { period = "1H"; periodLabel = "전반"; }
  else if (/후반|2h/i.test(noStake)) { period = "2H"; periodLabel = "후반"; }
  else if (/1\s*세트|1s/i.test(noStake)) { period = "S1"; periodLabel = "1세트"; }

  const cleaned = noStake.replace(/풀쿼터?|[1-4]\s*쿼터?|[1-5]\s*세트|[1-4]q|[12]h|전반|후반/gi, " ");

  let market = "MONEYLINE", line = null, totalDir = null, odds = null, span = "";
  const ouM = cleaned.match(/(오버|언더|over|under)\s*(\d{2,3}(?:\.\d)?)/i) || cleaned.match(/(\d{2,3}(?:\.\d)?)\s*(오버|언더|over|under)/i);
  if (ouM) {
    market = "TOTAL";
    span = ouM[0];
    const firstIsWord = Number.isNaN(Number(ouM[1]));
    totalDir = /오버|over/i.test(firstIsWord ? ouM[1] : ouM[2]) ? "OVER" : "UNDER";
    line = Number(firstIsWord ? ouM[2] : ouM[1]);
  } else {
    const spM = cleaned.match(/([+-]\s*\d{1,2}(?:\.\d)?)\s*(?:플핸|마핸|프핸|핸디|세트|점)?/);
    if (spM) {
      market = "SPREAD";
      span = spM[0];
      line = Number(spM[1].replace(/\s+/g, ""));
    } else {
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
  for (const m of forOdds.matchAll(/(?:^|[^\d.+-])(\d{1,2}\.\d{1,2})(배)?(?=$|[^\d.])/g)) {
    if (m[1].endsWith(".5") && !m[2]) continue;
    const v = Number(m[1]);
    if (v >= 1.05 && v <= 50.0) { odds = v; break; }
  }

  // Match KR league first if KR team detected, else NBA
  let league = "NBA", sport = "basketball", game = null, pickSide = "HOME", pickKo = "";
  const krIntent = krModule.detectKrIntent(noStake);
  if (krIntent && krIntent.type === "team") {
    league = krIntent.league.toUpperCase();
    sport = krModule.KR_LEAGUE_META[krIntent.league]?.sport || "basketball";
    const kd = krAll?.[krIntent.league];
    const games = kd?.today_predictions || [];
    game = games.find((g) => g.home_team === krIntent.code || g.away_team === krIntent.code) || null;
    if (game) {
      pickSide = game.home_team === krIntent.code ? "HOME" : "AWAY";
      pickKo = pickSide === "HOME" ? game.home_ko : game.away_ko;
    } else {
      pickKo = krIntent.ko;
    }
  } else {
    const codes = nbaFindTeamCodes(noStake);
    if (codes.size > 0) {
      const codeArr = [...codes];
      game = (nbaGames || []).find((g) => codes.has(g.home_team) || codes.has(g.away_team)) || null;
      if (game) {
        const picked = codeArr.find((c) => c === game.home_team || c === game.away_team) || game.home_team;
        pickSide = picked === game.home_team ? "HOME" : "AWAY";
        pickKo = pickSide === "HOME" ? game.home_ko : game.away_ko;
      } else {
        pickKo = codeArr[0];
      }
    }
  }

  if (sport === "volleyball" && market === "SPREAD" && line !== null && Math.abs(line) <= 2.5) {
    market = "SET_SPREAD";
  }

  const label = market === "TOTAL"
    ? `${game ? `${game.away_ko}@${game.home_ko}` : pickKo} ${periodLabel} ${totalDir === "OVER" ? "오버" : "언더"} ${line}`
    : market === "SET_SPREAD"
      ? `${pickKo} 세트핸디 ${fmtSign(line)}`
      : market === "SPREAD"
        ? `${pickKo} ${period === "FULL" ? "" : `${periodLabel} `}핸디 ${fmtSign(line)}`
        : `${pickKo || noStake.slice(0, 12)} ${period === "FULL" ? "승" : `${periodLabel} 승`}`;

  const nowKst = new Date(Date.now() + 9 * 3600 * 1000).toISOString().slice(0, 10);
  return {
    league,
    sport,
    game_key: game?.game_key || null,
    espn_id: game?.espn_id || null,
    naver_id: game?.naver_id || null,
    us_date: game?.us_date || nowKst,
    home_team: game?.home_team || null,
    away_team: game?.away_team || null,
    home_ko: game?.home_ko || null,
    away_ko: game?.away_ko || null,
    pick_side: pickSide,
    pick_ko: pickKo,
    market,
    period,
    line,
    total_dir: totalDir,
    leg_odds: odds,
    label: label.trim(),
    status: "PENDING",
    result_score: null,
  };
}

function parseBetRecordInput(text, nbaGames, krAll, krModule, nbaFindTeamCodes) {
  // Strip leading command keyword ("기록", "배팅", "벳", "진입", "매수", "/bet")
  const body = text.replace(/^(?:\/?bet|기록|배팅|베팅|벳|진입|매수)\s*/i, "").trim();
  if (!body) return null;

  const stake = parseStakeAmount(body);
  // Strip stake text so numbers in stake never collide with odds/lines!
  const noStake = body
    .replace(/\d+(?:\.\d+)?\s*만\s*원?/g, " ")
    .replace(/\d+(?:\.\d+)?\s*천\s*원?/g, " ")
    .replace(/(?:\d{1,3}(?:,\d{3})+|\d{4,8})\s*원?/g, " ")
    .replace(/\d+(?:\.\d+)?\s*(?:u|유닛)/gi, " ")
    .trim();

  // Split multi-leg parlays cleanly by "/", ",", " + ", "랑", "하고", newline
  // Note: protect "+5.5" handicap sign by ONLY splitting "+" when NOT immediately followed by a digit!
  const rawSegs = noStake
    .split(/\s*(?:\/|,|\n|\+(?!\s*\d)|랑\s+|하고\s+|이랑\s+|및\s+)\s*/g)
    .map((s) => s.trim())
    .filter(Boolean);

  const nowKst = new Date(Date.now() + 9 * 3600 * 1000).toISOString().slice(0, 10);

  // Check if last segment is ONLY a combined parlay odds number (e.g. "대한항공 -1.5 / 흥국 언더180.5 / 3.24")
  let explicitTotalOdds = null;
  const segs = [...rawSegs];
  if (segs.length >= 2 && /^@?\s*\d{1,2}\.\d{1,2}\s*배?$/.test(segs[segs.length - 1])) {
    explicitTotalOdds = Number(segs.pop().replace(/[@배\s]/g, ""));
  }

  // Multi-leg Parlay (다폴: 2+ legs)
  if (segs.length >= 2) {
    const legs = segs
      .map((s) => parseSingleLeg(s, nbaGames, krAll, krModule, nbaFindTeamCodes))
      .filter(Boolean);
    if (legs.length >= 2) {
      let totalOdds = explicitTotalOdds;
      if (!totalOdds) {
        // Case A: every leg has its own odds -> multiply them!
        if (legs.every((l) => l.leg_odds && l.leg_odds > 1.0)) {
          totalOdds = Number(legs.reduce((acc, l) => acc * l.leg_odds, 1.0).toFixed(2));
        } else {
          // Case B: user put combined odds at the end of the last leg (e.g. "대한항공 -1.5 + 흥국 언더180.5 3.24 5만")
          const lastOdds = legs[legs.length - 1].leg_odds;
          if (lastOdds && lastOdds >= 1.5) {
            totalOdds = lastOdds;
            legs[legs.length - 1].leg_odds = null;
          } else {
            totalOdds = Number(Math.pow(1.85, legs.length).toFixed(2));
          }
        }
      }
      const uniqueLeagues = [...new Set(legs.map((l) => l.league))];
      const parlayLeague = uniqueLeagues.length === 1 ? uniqueLeagues[0] : "PARLAY";
      return {
        date_kst: nowKst,
        is_parlay: true,
        league: parlayLeague,
        sport: "parlay",
        game_key: legs.some((l) => l.game_key) ? `PARLAY_${legs.length}` : null,
        legs,
        odds: Number(totalOdds),
        stake: stake || 10000,
        label: `[${legs.length}폴] ${legs.map((l) => l.label).join(" + ")}`,
        status: "PENDING",
        profit: 0,
        result_score: null,
      };
    }
  }

  // Single-leg bet
  const leg = parseSingleLeg(noStake, nbaGames, krAll, krModule, nbaFindTeamCodes);
  if (!leg) return null;
  return {
    date_kst: nowKst,
    is_parlay: false,
    ...leg,
    odds: Number(leg.leg_odds || explicitTotalOdds || 1.85),
    stake: stake || 10000,
    status: "PENDING",
    profit: 0,
    result_score: null,
  };
}

function gradeOutcome(bet, homeScore, awayScore, homeQ = null, awayQ = null, homeSets = null, awaySets = null) {
  // Determine relevant home/away score for the bet's period & market
  let hVal = homeScore, aVal = awayScore;
  if (bet.market === "SET_SPREAD") {
    if (homeSets == null || awaySets == null) return null;
    hVal = homeSets; aVal = awaySets;
  } else if (bet.period === "S1") {
    if (!homeQ || homeQ.length < 1) return null;
    hVal = homeQ[0]; aVal = awayQ[0];
  } else if (["Q1", "Q2", "Q3", "Q4"].includes(bet.period)) {
    const idx = Number(bet.period[1]) - 1;
    if (!homeQ || homeQ.length <= idx) return null;
    hVal = homeQ[idx]; aVal = awayQ[idx];
  } else if (bet.period === "1H") {
    if (!homeQ || homeQ.length < 2) return null;
    hVal = (homeQ[0] || 0) + (homeQ[1] || 0);
    aVal = (awayQ[0] || 0) + (awayQ[1] || 0);
  } else if (bet.period === "2H") {
    if (!homeQ || homeQ.length < 4) return null;
    hVal = (homeQ[2] || 0) + (homeQ[3] || 0);
    aVal = (awayQ[2] || 0) + (awayQ[3] || 0);
  } else if (bet.sport === "volleyball" && bet.market === "MONEYLINE") {
    if (homeSets != null && awaySets != null) { hVal = homeSets; aVal = awaySets; }
  }

  let status = "LOSS";
  if (bet.market === "TOTAL") {
    const tot = hVal + aVal;
    if (tot === bet.line) status = "PUSH";
    else if (bet.total_dir === "OVER") status = tot > bet.line ? "WIN" : "LOSS";
    else status = tot < bet.line ? "WIN" : "LOSS";
  } else if (bet.market === "SPREAD" || bet.market === "SET_SPREAD") {
    const pickMgn = bet.pick_side === "HOME" ? (hVal - aVal) : (aVal - hVal);
    const net = pickMgn + Number(bet.line || 0);
    if (net === 0) status = "PUSH";
    else status = net > 0 ? "WIN" : "LOSS";
  } else {
    const pickMgn = bet.pick_side === "HOME" ? (hVal - aVal) : (aVal - hVal);
    if (pickMgn === 0) status = "PUSH";
    else status = pickMgn > 0 ? "WIN" : "LOSS";
  }

  const profit = status === "WIN"
    ? Math.round(bet.stake * (bet.odds - 1.0))
    : status === "PUSH"
      ? 0
      : -Math.round(bet.stake);

  const scoreStr = bet.sport === "volleyball" && homeSets != null
    ? `${awaySets}-${homeSets} (총 ${awayScore + homeScore}점)`
    : `${aVal}-${hVal}`;
  return { status, profit, result_score: scoreStr };
}

async function settleSingleUnit(unit, espnEvents, nbaData) {
  if (unit.league === "NBA") {
    let ev = espnEvents.find((e) => unit.espn_id && String(e.id) === String(unit.espn_id));
    if (!ev && unit.home_team && unit.away_team) {
      ev = espnEvents.find((e) => {
        const comps = e.competitions?.[0]?.competitors || [];
        const h = comps.find((c) => c.homeAway === "home")?.team?.abbreviation;
        const a = comps.find((c) => c.homeAway === "away")?.team?.abbreviation;
        return h && a && (h === unit.home_team || unit.home_team.startsWith(h)) && (a === unit.away_team || unit.away_team.startsWith(a));
      });
    }
    const comp = ev?.competitions?.[0];
    if (comp?.status?.type?.completed) {
      const h = comp.competitors.find((c) => c.homeAway === "home");
      const a = comp.competitors.find((c) => c.homeAway === "away");
      const hs = Number(h?.score || 0), as_ = Number(a?.score || 0);
      const hq = (h?.linescores || []).map((x) => Number(x.value || 0));
      const aq = (a?.linescores || []).map((x) => Number(x.value || 0));
      return gradeOutcome({ ...unit, stake: unit.stake || 10000, odds: unit.odds || unit.leg_odds || 1.85 }, hs, as_, hq, aq);
    }
    const hItem = (nbaData?.recent_history || []).find((x) => x.game_key === unit.game_key && x.result);
    if (hItem?.result) {
      const r = hItem.result;
      return gradeOutcome({ ...unit, stake: unit.stake || 10000, odds: unit.odds || unit.leg_odds || 1.85 }, r.home_score, r.away_score, r.home_q || null, r.away_q || null);
    }
    return null;
  }
  if (unit.naver_id) {
    try {
      const r = await fetchT(`${NAVER_URL}/${encodeURIComponent(unit.naver_id)}`, { headers: NAVER_HDR, cache: "no-store" }, 2800);
      if (r.ok) {
        const g = (await r.json())?.result?.game;
        if (g && g.statusCode === "RESULT") {
          const fakeBet = { ...unit, stake: unit.stake || 10000, odds: unit.odds || unit.leg_odds || 1.85 };
          if (unit.sport === "volleyball") {
            const sets = g.currentScoreBySet || [];
            const hSets = Number(g.homeTeamScore || 0), aSets = Number(g.awayTeamScore || 0);
            const hS = sets.map((s) => Number(s.homeScore || 0)), aS = sets.map((s) => Number(s.awayScore || 0));
            return gradeOutcome(fakeBet, hS.reduce((x, y) => x + y, 0), aS.reduce((x, y) => x + y, 0), hS, aS, hSets, aSets);
          }
          const hs = Number(g.homeTeamScore || 0), as_ = Number(g.awayTeamScore || 0);
          const hq = (g.homeTeamScoreByQuarter || []).map((x) => Number(x || 0));
          const aq = (g.awayTeamScoreByQuarter || []).map((x) => Number(x || 0));
          return gradeOutcome(fakeBet, hs, as_, hq, aq);
        }
      }
    } catch (_) {}
  }
  return null;
}

async function autoSettleLedger(ledger, nbaData, krAll) {
  const pending = ledger.bets.filter((b) => b.status === "PENDING");
  if (!pending.length) return [];

  const newlySettled = [];
  // Collect all NBA dates across both single bets and parlay legs
  const dateSet = new Set();
  for (const b of pending) {
    if (b.is_parlay && Array.isArray(b.legs)) {
      for (const l of b.legs) if (l.league === "NBA" && l.us_date) dateSet.add(l.us_date.replace(/-/g, ""));
    } else if (b.league === "NBA" && b.us_date) {
      dateSet.add(b.us_date.replace(/-/g, ""));
    }
  }
  const espnEvents = [];
  await Promise.all(
    [...dateSet].slice(0, 4).map(async (d) => {
      try {
        const r = await fetchT(`${ESPN_SB_URL}?dates=${d}`, { cache: "no-store" }, 3500);
        if (r.ok) {
          const j = await r.json();
          for (const ev of j.events || []) espnEvents.push(ev);
        }
      } catch (_) {}
    })
  );

  for (const bet of pending) {
    if (bet.is_parlay && Array.isArray(bet.legs)) {
      for (const leg of bet.legs) {
        if (leg.status !== "PENDING") continue;
        const res = await settleSingleUnit(leg, espnEvents, nbaData);
        if (res) {
          leg.status = res.status;
          leg.result_score = res.result_score;
        }
      }
      // Standard parlay rules: any LOSS -> entire parlay LOSS immediately!
      if (bet.legs.some((l) => l.status === "LOSS")) {
        bet.status = "LOSS";
        bet.profit = -Math.round(bet.stake);
        bet.result_score = bet.legs.map((l) => `${l.status === "WIN" ? "✅" : l.status === "LOSS" ? "❌" : l.status === "PUSH" ? "➖" : "⏳"}`).join("");
        bet.settled_at = new Date().toISOString();
        newlySettled.push(bet);
      } else if (bet.legs.every((l) => l.status === "WIN" || l.status === "PUSH")) {
        const allPush = bet.legs.every((l) => l.status === "PUSH");
        if (allPush) {
          bet.status = "PUSH";
          bet.profit = 0;
        } else {
          // If individual leg odds exist and any leg pushed, recompute effective odds (push leg = 1.0)
          let effOdds = bet.odds;
          if (bet.legs.some((l) => l.status === "PUSH") && bet.legs.every((l) => l.leg_odds)) {
            effOdds = Number(bet.legs.reduce((acc, l) => acc * (l.status === "PUSH" ? 1.0 : l.leg_odds), 1.0).toFixed(2));
          }
          bet.status = "WIN";
          bet.profit = Math.round(bet.stake * (effOdds - 1.0));
        }
        bet.result_score = bet.legs.map((l) => (l.status === "WIN" ? "✅" : "➖")).join("");
        bet.settled_at = new Date().toISOString();
        newlySettled.push(bet);
      }
    } else {
      const res = await settleSingleUnit(bet, espnEvents, nbaData);
      if (res) {
        Object.assign(bet, res, { settled_at: new Date().toISOString() });
        newlySettled.push(bet);
      }
    }
  }
  return newlySettled;
}

function formatLedgerDashboard(ledger, newlySettled = []) {
  const bets = ledger.bets || [];
  const brInfo = getCurrentBankroll(ledger);
  const unit2 = Math.round((brInfo.current_bankroll * 0.02) / 1000) * 1000;
  const max5 = Math.round((brInfo.current_bankroll * 0.05) / 1000) * 1000;
  if (!bets.length) {
    return {
      text:
        `📒 <b>내 비공개 배팅 가계부</b> (100% 본인 텔레그램 전용)\n` +
        `🏦 현재 시드: <b>${fmtStake(brInfo.current_bankroll)}</b> (기본 2% <b>${fmtStake(unit2)}</b> · 최대 5% <b>${fmtStake(max5)}</b>)\n\n` +
        "아직 기록된 배팅이 없습니다.\n" +
        "아래처럼 한 줄만 보내면 <b>자동 기록 + 경기 종료 후 자동 정산</b>됩니다!\n\n" +
        "• <code>기록 대한항공 -1.5 1.75 2만</code> (단폴)\n" +
        "• <code>기록 대한항공 -1.5 / 흥국생명 180.5언더 3.24 1만</code> (다폴·합산배당)\n" +
        "• <code>기록 애틀 -5.5 1.85 / 보스턴 승 1.60 1만</code> (다폴·배당 자동곱셈)\n" +
        "• <code>시드 100만</code> → 기준 시드 언제든 변경 가능",
      markup: {
        inline_keyboard: [[{ text: "🏀 NBA 오늘 경기", callback_data: "menu:today" }, { text: "🇰🇷 국내 4종목", callback_data: "kr:hub" }]],
      },
    };
  }

  const settled = bets.filter((b) => b.status !== "PENDING");
  const pending = bets.filter((b) => b.status === "PENDING");
  const wins = settled.filter((b) => b.status === "WIN").length;
  const losses = settled.filter((b) => b.status === "LOSS").length;
  const pushes = settled.filter((b) => b.status === "PUSH").length;
  const decided = wins + losses;
  const wr = decided > 0 ? ((wins / decided) * 100).toFixed(1) : "-";
  const totalStaked = settled.reduce((a, b) => a + Number(b.stake || 0), 0);
  const netProfit = settled.reduce((a, b) => a + Number(b.profit || 0), 0);
  const roi = totalStaked > 0 ? ((netProfit / totalStaked) * 100).toFixed(1) : "-";

  const lines = [`📒 <b>내 비공개 배팅 가계부 & ROI</b>`];
  if (newlySettled.length) {
    lines.push(`🎉 <b>방금 자동 정산 ${newlySettled.length}건 완료!</b>`);
    for (const s of newlySettled.slice(0, 4)) {
      const em = s.status === "WIN" ? "✅" : s.status === "PUSH" ? "➖" : "❌";
      lines.push(`  ${em} #${s.id} ${esc(s.label)} → ${fmtWon(s.profit)} (${s.result_score || ""})`);
    }
    lines.push("");
  }

  lines.push(
    `🏦 <b>현재 시드</b>: <b>${fmtStake(brInfo.current_bankroll)}</b> (기본 2% ${fmtStake(unit2)} · 최대 5% ${fmtStake(max5)})\n` +
      `💰 <b>누적 성적</b>: <b>${wins}승 ${losses}패</b>${pushes ? ` ${pushes}적특` : ""} (승률 <b>${wr}%</b>)\n` +
      `• 총 배팅금: ${fmtStake(totalStaked)} | 순손익: <b>${fmtWon(netProfit)}</b>\n` +
      `• 누적 수익률(ROI): <b>${roi === "-" ? "-" : `${Number(roi) > 0 ? "+" : ""}${roi}%`}</b>`
  );

  // League breakdown
  const byLg = {};
  for (const b of settled) {
    const k = b.league || "ETC";
    if (!byLg[k]) byLg[k] = { w: 0, l: 0, stake: 0, profit: 0 };
    if (b.status === "WIN") byLg[k].w++;
    else if (b.status === "LOSS") byLg[k].l++;
    byLg[k].stake += Number(b.stake || 0);
    byLg[k].profit += Number(b.profit || 0);
  }
  const lgNames = { NBA: "🇺🇸 NBA", KBL: "🏀 KBL", WKBL: "🏀 WKBL", KOVO_M: "🏐 남배", KOVO_W: "🏐 여배", PARLAY: "🎯 혼합다폴" };
  const lgEntries = Object.entries(byLg);
  if (lgEntries.length) {
    lines.push(`\n📊 <b>종목별 수익률</b>`);
    for (const [k, v] of lgEntries) {
      const r = v.stake > 0 ? ((v.profit / v.stake) * 100).toFixed(1) : "0.0";
      lines.push(`• ${lgNames[k] || k}: ${v.w}승${v.l}패 · <b>${fmtWon(v.profit)}</b> (ROI ${Number(r) > 0 ? "+" : ""}${r}%)`);
    }
  }

  // Pending bets
  if (pending.length) {
    lines.push(`\n⏳ <b>진행/대기 중 (${pending.length}건)</b>`);
    for (const b of pending.slice(-6).reverse()) {
      if (b.is_parlay && Array.isArray(b.legs)) {
        const legProg = b.legs.map((l) => `${l.status === "WIN" ? "✅" : l.status === "PUSH" ? "➖" : "⏳"}${esc(l.label)}`).join(" + ");
        lines.push(`• #${b.id} [${b.legs.length}폴] ${legProg} @${b.odds} (${fmtStake(b.stake)})`);
      } else {
        lines.push(`• #${b.id} [${b.league}] ${esc(b.label)} @${b.odds} (${fmtStake(b.stake)})`);
      }
    }
  }

  // Recent settled
  if (settled.length) {
    lines.push(`\n🧾 <b>최근 정산 5건</b>`);
    for (const b of settled.slice(-5).reverse()) {
      const em = b.status === "WIN" ? "✅" : b.status === "PUSH" ? "➖" : "❌";
      lines.push(`• ${em} #${b.id} ${esc(b.label)} @${b.odds} → <b>${fmtWon(b.profit)}</b>`);
    }
  }

  const kb = [
    [
      { text: "🔄 자동 정산 새로고침", callback_data: "ledger:view" },
      ...(pending.length ? [{ text: `⚙️ 대기 ${pending.length}건 수동정산/삭제`, callback_data: "ledger:manage" }] : []),
    ],
    [
      { text: "🏀 NBA 경기", callback_data: "menu:today" },
      { text: "🇰🇷 국내 4종목", callback_data: "kr:hub" },
    ],
  ];
  return { text: lines.join("\n"), markup: { inline_keyboard: kb } };
}

function formatLedgerManage(ledger) {
  const recent = (ledger.bets || []).slice(-8).reverse();
  if (!recent.length) {
    return { text: "관리할 배팅 기록이 없습니다.", markup: { inline_keyboard: [[{ text: "📒 가계부로", callback_data: "ledger:view" }]] } };
  }
  const rows = [];
  for (const b of recent) {
    const st = b.status === "PENDING" ? "⏳" : b.status === "WIN" ? "✅" : b.status === "PUSH" ? "➖" : "❌";
    rows.push([{ text: `${st} #${b.id} ${b.label} (${fmtStake(b.stake)})`, callback_data: `ledger:pick:${b.id}` }]);
  }
  rows.push([{ text: "⬅️ 가계부 요약으로", callback_data: "ledger:view" }]);
  return {
    text: "⚙️ <b>배팅 수동 정산 / 삭제</b>\n수정하거나 삭제할 배팅을 선택하세요.",
    markup: { inline_keyboard: rows },
  };
}

function formatLedgerItemActions(bet) {
  return {
    text:
      `⚙️ <b>#${bet.id} [${bet.league}] ${esc(bet.label)}</b>\n` +
      `• 배당 ${bet.odds} | 금액 ${fmtStake(bet.stake)} | 상태: <b>${bet.status}</b>\n\n처리할 상태를 눌러주세요.`,
    markup: {
      inline_keyboard: [
        [
          { text: "✅ 적중 처리", callback_data: `ledger:set:${bet.id}:WIN` },
          { text: "❌ 미적 처리", callback_data: `ledger:set:${bet.id}:LOSS` },
          { text: "➖ 적특 처리", callback_data: `ledger:set:${bet.id}:PUSH` },
        ],
        [
          { text: "🗑️ 기록 삭제", callback_data: `ledger:del:${bet.id}` },
          { text: "⬅️ 목록으로", callback_data: "ledger:manage" },
        ],
      ],
    },
  };
}

module.exports = {
  DEFAULT_SEED_KRW,
  getCurrentBankroll,
  calcRecommendedStake,
  parseStakeAmount,
  loadLedger,
  saveLedger,
  parseBetRecordInput,
  autoSettleLedger,
  formatLedgerDashboard,
  formatLedgerManage,
  formatLedgerItemActions,
  fmtWon,
  fmtStake,
};
