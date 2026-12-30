/**
 * NBA Player Props Engine Handler (PTS / REB / AST / 3PM / PRA)
 * Completely modular & isolated; zero npm dependencies.
 */

const PROPS_URL = "https://godplz.github.io/nba-ai-predictor/props.json";

// Popular Korean NBA player names & community nicknames -> English name substring
const PLAYER_KO_ALIASES = {
  "테이텀": "tatum", "제이슨테이텀": "tatum",
  "브라운": "jaylen brown", "제일런브라운": "jaylen brown",
  "화이트": "derrick white", "데릭화이트": "derrick white",
  "할러데이": "holiday", "홀리데이": "holiday",
  "포르징기스": "porzingis", "프릿차드": "pritchard", "프리차드": "pritchard",
  "요키치": "jokic", "머레이": "jamal murray", "포터": "porter", "고든": "aaron gordon",
  "르브론": "lebron", "제임스": "lebron", "갈매기": "anthony davis", "데이비스": "anthony davis",
  "리브스": "reaves", "하치무라": "hachimura",
  "돈치치": "doncic", "루카": "doncic", "어빙": "irving", "카이리": "irving", "클레이": "klay thompson",
  "커리": "stephen curry", "스테픈커리": "stephen curry", "드레이먼드": "draymond",
  "포지엠스키": "podziemski", "포젬": "podziemski", "쿠밍가": "kuminga", "버틀러": "butler",
  "듀란트": "durant", "케듀": "durant", "부커": "booker", "빌": "bradley beal",
  "샤이": "gilgeous", "길저스": "gilgeous", "sga": "gilgeous",
  "제일런윌리엄스": "jalen williams", "홀름그렌": "holmgren", "쳇": "holmgren",
  "에드워즈": "anthony edwards", "앤트": "anthony edwards", "랜들": "randle", "고베어": "gobert", "리드": "naz reid",
  "웸비": "wembanyama", "웸반야마": "wembanyama", "폭스": "de'aaron fox", "캐슬": "castle", "바셀": "vassell",
  "야니스": "antetokounmpo", "쿤보": "antetokounmpo", "아데토쿤보": "antetokounmpo", "릴라드": "lillard",
  "엠비드": "embiid", "맥시": "maxey", "폴조지": "paul george",
  "브런슨": "brunson", "타운스": "towns", "kat": "towns", "브리지스": "mikal bridges", "아누노비": "anunoby", "하트": "josh hart",
  "미첼": "donovan mitchell", "가랜드": "garland", "모블리": "mobley", "재럿알렌": "jarrett allen", "알렌": "allen",
  "할리버튼": "haliburton", "시아캄": "siakam", "터너": "myles turner", "매서린": "mathurin",
  "트레이영": "trae young", "트레이": "trae young", "제일런존슨": "jalen johnson", "다니엘스": "daniels",
  "아데바요": "adebayo", "히로": "herro", "파웰": "norman powell", "포웰": "norman powell",
  "사보니스": "sabonis", "드로잔": "derozan", "라빈": "lavine", "몽크": "monk",
  "하든": "harden", "레너드": "kawhi", "카와이": "kawhi", "주바츠": "zubac",
  "모란트": "morant", "자모란트": "morant", "베인": "bane", "자렌잭슨": "jaren jackson",
  "자이언": "zion", "잉그램": "ingram", "머피": "trey murphy", "맥컬럼": "mccollum",
  "센군": "sengun", "솅군": "sengun", "제일런그린": "jalen green", "아멘": "amen thompson", "반블릿": "vanvleet",
  "커닝햄": "cunningham", "케이드": "cunningham", "듀렌": "duren", "아이비": "ivey",
  "반케로": "banchero", "바그너": "franz wagner", "서그스": "suggs",
  "라멜로": "lamelo", "브랜든밀러": "brandon miller",
  "기디": "giddey", "코비화이트": "coby white", "부세비치": "vucevic", "부체비치": "vucevic", "부젤리스": "buzelis",
  "마카넨": "markkanen", "키온테": "keyonte", "케슬러": "kessler", "베일리": "ace bailey",
  "반즈": "scottie barnes", "스코티반즈": "scottie barnes", "바렛": "barrett", "퀴클리": "quickley", "포엘틀": "poeltl", "퍼틀": "poeltl",
  "사르": "alex sarr", "알렉스사르": "alex sarr", "풀": "jordan poole", "쿠즈마": "kuzma",
  "플래그": "flagg", "쿠퍼플래그": "flagg", "하퍼": "harper", "디반차": "dybantsa",
  "캠토마스": "cam thomas", "클랙스턴": "claxton", "시몬스": "simons", "샤프": "sharpe", "아브디야": "avdija",
};

const STAT_META = {
  pts: { ko: "득점", short: "득" },
  reb: { ko: "리바운드", short: "리바" },
  ast: { ko: "어시스트", short: "어시" },
  fg3m: { ko: "3점성공", short: "3P" },
  pra: { ko: "PRA(득+리+어)", short: "PRA" },
};

function esc(s) {
  return String(s ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

function normalCdf(z) {
  const sign = z < 0 ? -1 : 1;
  const x = Math.abs(z) / Math.SQRT2;
  const t = 1.0 / (1.0 + 0.3275911 * x);
  const erf = 1.0 - (((((1.061405429 * t - 1.453152027) * t + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t) * Math.exp(-x * x);
  return 0.5 * (1.0 + sign * erf);
}

async function fetchT(url, ms = 3500) {
  const ctrl = new AbortController();
  const id = setTimeout(() => ctrl.abort(), ms);
  try {
    return await fetch(url, { cache: "no-store", signal: ctrl.signal });
  } finally {
    clearTimeout(id);
  }
}

async function loadPropsData() {
  const bust = Math.floor(Date.now() / 60000);
  try {
    const r = await fetchT(`${PROPS_URL}?t=${bust}`, 3500);
    if (!r.ok) return null;
    return r.json();
  } catch (_) {
    return null;
  }
}

function buildPropsHub(propsData) {
  if (!propsData || !(propsData.players || []).length) {
    return {
      text: "⛹️ <b>NBA 선수뱃 AI 데이터</b>가 아직 준비되지 않았습니다.",
      markup: { inline_keyboard: [[{ text: "🏀 NBA 오늘 경기", callback_data: "menu:today" }]] },
    };
  }

  const overs = (propsData.top_over_picks || []).slice(0, 5);
  const unders = (propsData.top_under_picks || []).slice(0, 4);
  const lines = [
    `⛹️ <b>오늘의 NBA 선수뱃(Player Props) AI 추천</b> (${propsData.slate_date})`,
    `<i>동료 결장 사용률(Usage) · 포지션별 수비(DvP) · 페이스 · 가비지타임 반영</i>`,
  ];

  if (overs.length) {
    lines.push(`\n🔥 <b>[OVER 추천 TOP ${overs.length}]</b>`);
    overs.forEach((p, i) => {
      const why = (p.reasons || []).slice(0, 2).join(" · ");
      lines.push(
        `${i + 1}. <b>${esc(p.name)}</b>(${p.team_ko}) — <b>${p.stat_ko} OVER</b>\n` +
          `   └ 예상 <b>${p.proj}</b> (기준 <b>${p.cutoff}↓</b> 진입 · 10G <b>${p.hit10}</b>)${why ? `\n   └ ${esc(why)}` : ""}`
      );
    });
  }

  if (unders.length) {
    lines.push(`\n🧊 <b>[UNDER 추천 TOP ${unders.length}]</b>`);
    unders.forEach((p, i) => {
      const why = (p.reasons || []).slice(0, 2).join(" · ");
      lines.push(
        `${i + 1}. <b>${esc(p.name)}</b>(${p.team_ko}) — <b>${p.stat_ko} UNDER</b>\n` +
          `   └ 예상 <b>${p.proj}</b> (기준 <b>${p.cutoff}↑</b> 진입 · 10G <b>${p.hit10}</b>)${why ? `\n   └ ${esc(why)}` : ""}`
      );
    });
  }

  lines.push(`\n💡 <b>직접 질문/캡처 가능</b>: <code>테이텀 26.5오버 1.85 어때?</code> 또는 선수뱃 화면 캡처 전송!`);

  const kb = [];
  const games = propsData.games || [];
  for (let i = 0; i < games.length; i += 2) {
    const row = [{ text: `⛹️ ${games[i].matchup}`, callback_data: `prop:game:${i}` }];
    if (games[i + 1]) row.push({ text: `⛹️ ${games[i + 1].matchup}`, callback_data: `prop:game:${i + 1}` });
    kb.push(row);
  }
  kb.push([
    { text: "🏀 NBA 오늘 경기", callback_data: "menu:today" },
    { text: "📒 내 가계부", callback_data: "ledger:view" },
  ]);

  return { text: lines.join("\n"), markup: { inline_keyboard: kb } };
}

function formatGamePropsCard(propsData, gameIdx) {
  const g = propsData?.games?.[gameIdx];
  if (!g) return buildPropsHub(propsData);

  const lines = [
    `⛹️ <b>[선수뱃 예상표] ${g.matchup}</b> (${g.tipoff_kst})`,
    `<i>예상 페이스 ${g.exp_pace}${g.blowout_risk ? " · ⚠️ 대승/가비지 리스크(주전 4Q 휴식 주의)" : ""}</i>`,
  ];

  for (const [tmCode, tmKo] of [[g.away_team, g.away_ko], [g.home_team, g.home_ko]]) {
    const plist = (g.players || []).filter((p) => p.team === tmCode).slice(0, 5);
    lines.push(`\n<b>[${tmKo}]</b> (예상 득 / 리 / 어 / 3P · PRA)`);
    for (const p of plist) {
      const gtdTag = p.gtd ? "⚠️GTD " : "";
      const boostTag = p.pts.delta_pct >= 7 ? "🔥" : p.pts.delta_pct <= -6 ? "🧊" : "•";
      lines.push(
        `${boostTag} ${gtdTag}<b>${esc(p.short_name || p.name)}</b>(${p.pos}): ` +
          `<b>${p.pts.proj}</b> / ${p.reb.proj} / ${p.ast.proj} / ${p.fg3m.proj} (PRA ${p.pra.proj})`
      );
    }
  }
  lines.push(`\n💬 특정 선수 EV 체크: <code>선수이름 기준점오버 배당 어때?</code>`);

  return {
    text: lines.join("\n"),
    markup: {
      inline_keyboard: [
        [
          { text: "⬅️ 선수뱃 TOP 추천", callback_data: "prop:hub" },
          { text: "🏀 NBA 경기 목록", callback_data: "menu:today" },
        ],
      ],
    },
  };
}

function matchPlayerInText(text, propsData) {
  const players = propsData?.players || [];
  if (!players.length) return null;
  const cleanKo = text.toLowerCase().replace(/\s+/g, "");
  const cleanEn = text.toLowerCase();

  // 1) Korean alias table (longest match first)
  const koKeys = Object.keys(PLAYER_KO_ALIASES).sort((a, b) => b.length - a.length);
  for (const k of koKeys) {
    if (cleanKo.includes(k)) {
      const enSub = PLAYER_KO_ALIASES[k];
      const hit = players.find((p) => p.name.toLowerCase().includes(enSub));
      if (hit) return hit;
    }
  }

  // 2) Direct English full name or unique last name (>= 4 chars)
  for (const p of players) {
    const full = p.name.toLowerCase();
    const parts = full.split(/\s+/);
    const last = parts[parts.length - 1] || "";
    if (cleanEn.includes(full)) return p;
    if (last.length >= 4 && new RegExp(`(?:^|[^a-z])${last.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?=$|[^a-z])`, "i").test(cleanEn)) {
      return p;
    }
  }
  return null;
}

function evaluatePlayerPropQuery(text, propsData, ledgerMod, bankroll = 600000) {
  const p = matchPlayerInText(text, propsData);
  if (!p) return null;

  // Detect stat type (PTS / REB / AST / 3PM / PRA)
  let statKey = null;
  if (/pra|득리어|득리|합산/i.test(text)) statKey = "pra";
  else if (/3점|삼점|3p|쓰리|외곽/i.test(text)) statKey = "fg3m";
  else if (/리바|reb/i.test(text)) statKey = "reb";
  else if (/어시|ast/i.test(text)) statKey = "ast";
  else if (/득점|점수|pts/i.test(text)) statKey = "pts";

  // Detect Over/Under line & direction
  const ouM =
    text.match(/(오버|언더|over|under)\s*(\d{1,2}(?:\.\d)?)/i) ||
    text.match(/(\d{1,2}(?:\.\d)?)\s*(오버|언더|over|under)/i);

  // If no explicit O/U line -> return full player projection card!
  if (!ouM) {
    const lines = [
      `⛹️ <b>${esc(p.name)}</b> (${p.team_ko} vs ${p.opp_ko} · ${p.pos} · 예상 ${p.proj_min}분)`,
      `• 득점: <b>${p.pts.proj}점</b> (최근5G ${p.pts.l5} / 10G ${p.pts.l10})`,
      `• 리바: <b>${p.reb.proj}개</b> (최근5G ${p.reb.l5} / 10G ${p.reb.l10})`,
      `• 어시: <b>${p.ast.proj}개</b> (최근5G ${p.ast.l5} / 10G ${p.ast.l10})`,
      `• 3점: <b>${p.fg3m.proj}개</b> (최근5G ${p.fg3m.l5} / 10G ${p.fg3m.l10})`,
      `• PRA(득+리+어): <b>${p.pra.proj}</b> (최근10G ${p.pra.l10})`,
    ];
    if (p.flags?.length) {
      lines.push(`\n⚡ <b>핵심 변수</b>\n` + p.flags.slice(0, 3).map((f) => `• ${esc(f)}`).join("\n"));
    }
    lines.push(`\n💡 배당 판정 예시: <code>${esc(p.name.split(" ").slice(-1)[0])} ${(Math.round(p.pts.proj) - 0.5).toFixed(1)}오버 1.85 어때?</code>`);
    return {
      text: lines.join("\n"),
      markup: {
        inline_keyboard: [[{ text: "⛹️ 오늘 선수뱃 TOP", callback_data: "prop:hub" }, { text: "🏀 NBA 경기", callback_data: "menu:today" }]],
      },
    };
  }

  const firstIsWord = Number.isNaN(Number(ouM[1]));
  const dir = /오버|over/i.test(firstIsWord ? ouM[1] : ouM[2]) ? "OVER" : "UNDER";
  const line = Number(firstIsWord ? ouM[2] : ouM[1]);

  // Infer stat type if user didn't specify (e.g. "테이텀 26.5오버" -> PTS)
  if (!statKey) {
    if (line >= 34 && p.pra.proj >= 28 && p.pts.proj < line - 7) statKey = "pra";
    else statKey = "pts";
  }

  // Extract decimal odds (exclude consumed O/U line)
  const forOdds = text.replace(ouM[0], " ");
  let odds = null;
  for (const m of forOdds.matchAll(/(?:^|[^\d.+-])(\d\.\d{1,2})(배)?(?=$|[^\d.])/g)) {
    if (m[1].endsWith(".5") && !m[2]) continue;
    const v = Number(m[1]);
    if (v >= 1.05 && v <= 15.0) { odds = v; break; }
  }

  const st = p[statKey];
  const stKo = STAT_META[statKey].ko;
  const diff = dir === "OVER" ? st.proj - line : line - st.proj;
  const pModel = Math.max(0.06, Math.min(0.94, normalCdf(diff / Math.max(st.sigma, 1.2))));

  const l10 = st.last10 || [];
  const hits10 = l10.filter((v) => (dir === "OVER" ? v > line : v < line)).length;
  const pEmp = l10.length >= 5 ? (hits10 + 1.5) / (l10.length + 3.0) : pModel; // Bayesian shrunk hit-rate
  const pWin = Math.max(0.08, Math.min(0.92, 0.68 * pModel + 0.32 * pEmp));
  const fairOdds = (1.0 / pWin).toFixed(2);

  let evVal = null;
  let evLine = "";
  let verdict = pWin >= 0.58 ? "✅ 모델 우세" : pWin >= 0.50 ? "⚠️ 근소 우세" : "❌ 비추천";
  if (odds) {
    const be = (100.0 / odds).toFixed(1);
    evVal = (pWin * odds - 1.0) * 100.0;
    verdict = evVal >= 4.0 ? "✅ 진입 추천 (선수뱃 밸류+)" : evVal >= -1.5 ? "⚠️ 보합 (소액 신중)" : "❌ 비추천 / 패스 (배당 부족)";
    evLine = `\n• 배당 ${odds} 손익분기 ${be}% → <b>EV ${evVal > 0 ? "+" : ""}${evVal.toFixed(1)}%</b>`;
  }

  const stake = ledgerMod.calcRecommendedStake(evVal, pWin, odds, bankroll, false);
  const dirKo = dir === "OVER" ? "오버" : "언더";
  const lines = [
    `⛹️ <b>[선수뱃 EV] ${esc(p.name)}(${p.team_ko}) ${stKo} ${dirKo} ${line}${odds ? ` @ ${odds}` : ""}</b>`,
    `🎯 <b>${verdict}</b>`,
    `• 예상 ${stKo}: <b>${st.proj}</b> (기준 대비 ${diff > 0 ? "+" : ""}${diff.toFixed(1)} · 적정 ${fairOdds}) | 확률 <b>${(pWin * 100).toFixed(1)}%</b>${evLine}`,
    `• 💰 권장 금액(시드 ${ledgerMod.fmtStake(stake.bankroll)}): <b>${stake.amount > 0 ? ledgerMod.fmtStake(stake.amount) : "0원 (패스)"}</b> (${stake.tier_label})`,
    `• 📊 최근 10G 적중: <b>${hits10}/${l10.length}경기</b> (5G평균 ${st.l5} / 10G평균 ${st.l10})`,
    `  └ 기록: <code>[${l10.join(", ")}]</code>`,
  ];
  if (p.flags?.length) {
    lines.push(`• ⚡ 변수: ${esc(p.flags.slice(0, 2).join(" | "))}`);
  }

  return {
    text: lines.join("\n"),
    markup: {
      inline_keyboard: [
        [
          { text: "⛹️ 오늘 선수뱃 TOP", callback_data: "prop:hub" },
          { text: "📒 내 가계부", callback_data: "ledger:view" },
        ],
      ],
    },
  };
}

module.exports = {
  loadPropsData,
  buildPropsHub,
  formatGamePropsCard,
  matchPlayerInText,
  evaluatePlayerPropQuery,
};
