(function () {
  const CFG = {
    key: 'splat_review_note_v6',
    lowCountThreshold: 5,
    shortLifeSec: 20,
    afterKillSec: 10,
    staggerSec: 15,
    alertThreshold: 3,
    weights: {
      disadvantage2: 4, disadvantage1: 3, comebackLoss: 3.5,
      repeatEnemy: 2, shortLife: 2, afterKill: 1,
      spHold: { high: 2.2, mid: 1.3, low: 0.7 }
    }
  };
  const DICT = window.SPLAT_DICT_JP || { rules: {}, stages: {}, weapons: {} };
  const THEMES = window.SPLAT_THEMES || {};
  const SP_GROUP = window.SPLAT_SP_GROUP || {};
  const ADVICE = window.SPLAT_ADVICE || [];
  const PROMPT_TPL = window.SPLAT_PROMPT_TEMPLATE;
  const WEAPON_DICT = [...new Set([...Object.values(DICT.weapons || {}), 'スプラシューター', 'N-ZAP89', 'ホットブラスターカスタム'])];
  const RULES = ['ガチエリア', 'ガチヤグラ', 'ガチホコ', 'ガチアサリ'];

  let state = loadState();
  let showAllMatches = false, activeCell = null, openMatchId = null;

  function defaultState() {
    return {
      matches: [],
      filters: { rule: 'ALL', range: 'ALL' },
      theme: { currentId: null, prevId: null, prevRate: null, keepPrev: false },
      palette: 'neon'
    };
  }
  function loadState() {
    try {
      const p = JSON.parse(localStorage.getItem(CFG.key) || 'null');
      return p && Array.isArray(p.matches) ? { ...defaultState(), ...p } : defaultState();
    } catch { return defaultState(); }
  }
  function saveState() { localStorage.setItem(CFG.key, JSON.stringify(state)); }
  function setStatus(m) { document.getElementById('status').textContent = m; }
  function esc(s) { const d = document.createElement('div'); d.textContent = s == null ? '' : String(s); return d.innerHTML; }
  function ea(s) { return esc(s).replace(/"/g, '&quot;'); }
  function fmtRemain(sec) {
    if (sec == null || Number.isNaN(sec)) return '--:--';
    const s = Math.max(0, Math.floor(sec));
    return String(Math.floor(s / 60)).padStart(2, '0') + ':' + String(s % 60).padStart(2, '0');
  }
  function toRuleJp(r) { return (DICT.rules && DICT.rules[r]) || r || 'ガチエリア'; }
  function toStageJp(s) { return (DICT.stages && DICT.stages[s]) || s || '不明ステージ'; }
  function toWeaponJp(w) { return (DICT.weapons && DICT.weapons[w]) || w || '不明'; }

  function parseFileDate(fname, fallbackMs) {
    const m = /(\d{4}-\d{2}-\d{2})_(\d{2})-(\d{2})-(\d{2})/.exec(fname || '');
    if (m) return `${m[1].replace(/-/g, '/')} ${m[2]}:${m[3]}`;
    const d = new Date(fallbackMs || Date.now());
    const p = n => String(n).padStart(2, '0');
    return `${d.getFullYear()}/${p(d.getMonth() + 1)}/${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
  }

  function applyPalette(p) {
    const pal = ['neon', 'paper', 'matcha'].includes(p) ? p : 'neon';
    state.palette = pal;
    if (pal === 'neon') document.documentElement.removeAttribute('data-palette');
    else document.documentElement.setAttribute('data-palette', pal);
    document.querySelectorAll('[data-palette]').forEach(b => b.setAttribute('aria-pressed', b.dataset.palette === pal));
    saveState();
  }

  function parseCsv(text) {
    const rows = []; let r = [], f = '', q = false;
    text = text.replace(/^\uFEFF/, '');
    for (let i = 0; i < text.length; i++) {
      const c = text[i];
      if (q) { if (c === '"') { if (text[i + 1] === '"') { f += '"'; i++; } else q = false; } else f += c; }
      else if (c === '"') q = true;
      else if (c === ',') { r.push(f); f = ''; }
      else if (c === '\n') { r.push(f.replace(/\r$/, '')); rows.push(r); r = []; f = ''; }
      else f += c;
    }
    if (f || r.length) { r.push(f); rows.push(r); }
    const h = rows.shift() || [];
    return rows.filter(a => a.length > 1).map(a => {
      const o = {}; h.forEach((k, i) => o[k] = a[i] || '');
      o.t = parseFloat(o.t_seconds); return o;
    }).filter(o => !Number.isNaN(o.t));
  }

  function parseObjective(playersStr) {
    const m = /^(\d+:\d\d)\s*·\s*(\d+|\?)(?:\s*ctrl)?\s+vs\s+(\d+|\?)/.exec(playersStr || '');
    if (!m) return null;
    const a = m[2] === '?' ? null : +m[2];
    const e = m[3] === '?' ? null : +m[3];
    if (a == null || e == null) return null;
    return { remain: m[1], allyRem: a, enemyRem: e };
  }

  function parseMatches(text, fname) {
    const O = parseCsv(text), addedAt = Date.now();
    const ser = O.filter(o => o.type === 'PlayerStatus').map(o => {
      const m = /^(\d+:\d\d)\s*·\s*(\S+)\s+vs\s+(\S+)/.exec(o.players || '');
      return m ? { t: o.t, remain: m[1], a: m[2], e: m[3] } : null;
    }).filter(Boolean);
    const at = t => { let b = null; for (const x of ser) { if (x.t <= t) b = x; else break; } return b; };

    const starts = O.filter(o => o.type === 'MapStart'), out = [];
    starts.forEach((s, idx) => {
      const end = starts[idx + 1] ? starts[idx + 1].t : 1e9;
      const seg = O.filter(o => o.t >= s.t && o.t < end);
      const ss = ser.filter(x => x.t >= s.t && x.t < end);
      const t0 = ss.length ? ss[0].t : s.t;

      const sb = seg.find(o => o.type === 'Scoreboard' && o.complete === 'yes') || O.find(o => o.type === 'Scoreboard' && o.winner_score);
      let result = 'unknown', sbInfo = null, enemies = [];
      if (sb && sb.players) {
        const pl = sb.players.split('; ').map(p => /^([WL])\s+(.*?)\s*·[^·]*·\s*(\d+)p\s+(\S+)\/(\S+)\/(\S+)$/.exec(p)).filter(Boolean)
          .map(x => ({ t: x[1], n: x[2], p: +x[3], k: x[4], d: x[5], s: x[6] }));
        const me = pl.find(p => p.n === sb.pov) || pl[0];
        if (me) {
          result = me.t === 'W' ? 'win' : 'loss';
          sbInfo = { k: me.k, d: me.d, sp: me.s, p: me.p };
          enemies = pl.filter(p => p.t !== me.t).map((p, i) => ({ label: p.n || `相手${i + 1}`, weapon: '' }));
        }
      }
      const sw = seg.find(o => o.type === 'StripWeapons' && o.players);
      if (sw) {
        const parts = sw.players.split(' vs ');
        if (parts.length === 2) {
          const eWeapons = parts[1].split('|').map(x => toWeaponJp(x.trim()));
          if (!enemies.length) enemies = eWeapons.map((w, i) => ({ label: `相手${i + 1}`, weapon: w }));
          else enemies.forEach((e, i) => { if (!e.weapon && eWeapons[i]) e.weapon = eWeapons[i]; });
        }
      }
      if (!enemies.length) enemies = [1, 2, 3, 4].map(i => ({ label: `相手${i}`, weapon: '' }));

      const objs = seg.filter(o => o.type === 'Objective').map(o => ({ t: o.t, ...parseObjective(o.players) })).filter(x => x.allyRem != null);
      let hadLead = false, comebackMoment = null;
      for (const o of objs) {
        if (o.allyRem < o.enemyRem) hadLead = true;
        if (hadLead && o.allyRem > o.enemyRem && !comebackMoment) comebackMoment = o.remain;
      }
      const comebackLoss = (result === 'loss' && hadLead);

      const staggers = [];
      let disStart = null, lastDisT = null;
      ss.forEach(x => {
        const a = x.a.split('').filter(c => c !== '✕').length;
        const e = x.e.split('').filter(c => c !== '✕').length;
        if (a < e) { if (disStart == null) disStart = x.t; lastDisT = x.t; }
        else {
          if (disStart != null && (lastDisT - disStart) >= CFG.staggerSec) staggers.push({ dur: Math.round(lastDisT - disStart), remain: x.remain });
          disStart = null; lastDisT = null;
        }
      });
      if (disStart != null && lastDisT != null && (lastDisT - disStart) >= CFG.staggerSec) {
        staggers.push({ dur: Math.round(lastDisT - disStart), remain: ss[ss.length - 1]?.remain || '--:--' });
      }

      const deaths = [], kills = []; let lastDeathT = -999;
      seg.forEach(o => {
        if (o.type === 'Death') {
          const prev = at(o.t - 2), now = at(o.t);
          const ally = prev ? prev.a.split('').filter(c => c !== '✕').length : null;
          const enemy = prev ? prev.e.split('').filter(c => c !== '✕').length : null;
          const sinceRespawn = (o.t - lastDeathT) > 0 && lastDeathT > 0 ? Math.round(o.t - lastDeathT) : null;
          const remSec = now ? (() => { const p = now.remain.split(':'); return (+p[0]) * 60 + (+p[1]); })() : null;
          deaths.push({
            t: o.t, r: Math.round(o.t - t0), remain: now ? now.remain : fmtRemain(Math.max(0, 300 - (o.t - t0))),
            remSec, killer: o.name || '相手', weapon: toWeaponJp(o.weapon || '不明'),
            ally, enemy, sinceRespawn, spHeld: !!(now && now.a.includes('★'))
          });
          lastDeathT = o.t;
        } else if (o.type === 'Kill') kills.push({ t: o.t });
      });

      const wipes = { ally: 0, enemy: 0 }; let pa = false, pe = false;
      ss.forEach(x => { const a = x.a === '✕✕✕✕', e = x.e === '✕✕✕✕'; if (a && !pa) wipes.ally++; if (e && !pe) wipes.enemy++; pa = a; pe = e; });

      out.push({
        id: `${fname}@${Math.round(s.t)}`, file: fname,
        dateLabel: `${parseFileDate(fname, addedAt + idx * 60000)}（${s.time || fmtRemain(s.t)}）`,
        stage: toStageJp(s.stage), rule: toRuleJp(s.mode),
        result, sb: sbInfo, assists: 0, enemies, deaths, kills, wipes,
        staggers, comebackLoss, comebackMoment,
        tl: ss.map(x => [Math.round(x.t - t0), x.a, x.e])
      });
    });
    return out;
  }

  function getFilteredMatches() {
    let list = [...state.matches];
    if (state.filters.rule !== 'ALL') list = list.filter(m => m.rule === state.filters.rule);
    if (activeCell) list = list.filter(m => m.stage === activeCell.stage && m.rule === activeCell.rule);
    if (state.filters.range === '20') list = list.slice(-20);
    return list;
  }

  function computeBestTheme(matches) {
    const tally = { disadvantage: 0, short_life: 0, repeat_enemy: 0, after_kill: 0, first_death: 0, late_death: 0, sp_hold: 0, comeback_loss: 0 };
    matches.forEach(m => {
      if (m.comebackLoss) tally.comeback_loss += 3;
      const seen = {};
      m.deaths.forEach(d => {
        if (d.ally != null && d.enemy != null) { if (d.ally < d.enemy) tally.disadvantage += 1.2; if (d.enemy === 4) tally.first_death += 1.1; }
        if (d.sinceRespawn != null && d.sinceRespawn <= CFG.shortLifeSec) tally.short_life += 1.2;
        const k = d.killer || '不明'; seen[k] = (seen[k] || 0) + 1; if (seen[k] >= 2) tally.repeat_enemy += 1;
        if (m.kills.some(x => d.t - x.t >= 0 && d.t - x.t <= CFG.afterKillSec)) tally.after_kill += 1;
        if (d.remSec != null && d.remSec <= 60) tally.late_death += 1.1;
        if (d.spHeld) tally.sp_hold += CFG.weights.spHold[SP_GROUP[d.weapon] || 'mid'] * 0.6;
      });
    });
    const best = Object.entries(tally).sort((a, b) => b[1] - a[1])[0];
    return (best && best[1] > 0) ? best[0] : 'disadvantage';
  }

  function themeMetricValue(themeId, m) {
    const ds = m.deaths || [];
    if (themeId === 'disadvantage') {
      const wn = ds.filter(d => d.ally != null && d.enemy != null);
      return wn.length ? (wn.filter(d => d.ally < d.enemy).length / wn.length) * 100 : 0;
    }
    if (themeId === 'short_life') return ds.filter(d => d.sinceRespawn != null && d.sinceRespawn <= CFG.shortLifeSec).length;
    if (themeId === 'repeat_enemy') { const c = {}; ds.forEach(d => { const k = d.killer || '不明'; c[k] = (c[k] || 0) + 1; }); return Object.values(c).filter(v => v >= 2).length; }
    if (themeId === 'after_kill') return ds.filter(d => m.kills.some(k => d.t - k.t >= 0 && d.t - k.t <= CFG.afterKillSec)).length;
    if (themeId === 'first_death') return ds.filter(d => d.enemy === 4).length;
    if (themeId === 'late_death') return ds.filter(d => d.remSec != null && d.remSec <= 60).length;
    if (themeId === 'sp_hold') return ds.filter(d => d.spHeld).length;
    if (themeId === 'comeback_loss') return m.comebackLoss ? 100 : 0;
    return 0;
  }

  function scoreScenes(matches) {
    const list = [];
    matches.forEach(m => {
      const seen = {};
      m.deaths.forEach(d => {
        const key = d.killer || '不明'; seen[key] = (seen[key] || 0) + 1;
        let score = 0; const reasons = [];
        const diff = (d.ally != null && d.enemy != null) ? d.ally - d.enemy : 0;
        if (diff <= -2) { score += CFG.weights.disadvantage2; reasons.push('人数不利（2人以上）'); }
        else if (diff === -1) { score += CFG.weights.disadvantage1; reasons.push('人数不利（1人）'); }
        if (seen[key] >= 2) { score += CFG.weights.repeatEnemy; reasons.push(`同じ相手${seen[key]}回目`); }
        if (d.sinceRespawn != null && d.sinceRespawn <= CFG.shortLifeSec) { score += CFG.weights.shortLife; reasons.push(`復帰後${d.sinceRespawn}秒`); }
        if (m.kills.some(k => d.t - k.t >= 0 && d.t - k.t <= CFG.afterKillSec)) { score += CFG.weights.afterKill; reasons.push('キル直後'); }
        if (d.spHeld) { score += CFG.weights.spHold[SP_GROUP[d.weapon] || 'mid']; reasons.push('SP抱え落ち'); }
        if (score > 0) list.push({ score, dateLabel: m.dateLabel, rule: m.rule, stage: m.stage, remain: d.remain, reason: reasons.join('・') });
      });
      if (m.comebackLoss) {
        list.push({ score: CFG.weights.comebackLoss, dateLabel: m.dateLabel, rule: m.rule, stage: m.stage, remain: m.comebackMoment || '終盤', reason: '逆転された場面' });
      }
    });
    return list.sort((a, b) => b.score - a.score).slice(0, 3);
  }

  function drawLine(boxId, headId, matches, vals, unit, color, maxV, gid) {
    const head = document.getElementById(headId), box = document.getElementById(boxId);
    if (!matches.length) { head.textContent = 'データなし'; box.innerHTML = ''; return; }
    const ms = matches.slice(-20), vs = vals.slice(-20);
    const avg = a => a.length ? (a.reduce((s, x) => s + x, 0) / a.length).toFixed(1) : '-';
    head.textContent = ms.length >= 11
      ? `前の10試合 ${avg(vs.slice(0, 10))}${unit} → 直近10試合 ${avg(vs.slice(10))}${unit}`
      : `直近${ms.length}試合 平均 ${avg(vs)}${unit}`;
    const w = 620, h = 158, padL = 54, x = i => ms.length === 1 ? w / 2 : padL + i * ((w - padL - 16) / (ms.length - 1)), y = v => 130 - (Math.min(v, maxV) / maxV) * 104;
    let svg = `<svg class="line" viewBox="0 0 ${w} ${h}"><defs><linearGradient id="${gid}" x1="0" x2="0" y1="0" y2="1"><stop offset="0%" stop-color="${color}" stop-opacity=".28"/><stop offset="100%" stop-color="${color}" stop-opacity="0"/></linearGradient></defs>`;
    [0, maxV / 2, maxV].forEach(v => { const py = y(v); svg += `<line x1="${padL - 6}" x2="${w - 10}" y1="${py}" y2="${py}" stroke="var(--line)" stroke-dasharray="3 3"/><text x="0" y="${py + 4}" fill="var(--sub)" font-size="11.5">${Number.isInteger(v) ? v : v.toFixed(1)}${unit}</text>`; });
    if (ms.length >= 2) {
      const pts = vs.map((v, i) => `${x(i)},${y(v)}`).join(' ');
      svg += `<polygon fill="url(#${gid})" points="${x(0)},130 ${pts} ${x(vs.length - 1)},130"/>`;
      svg += `<polyline fill="none" stroke="${color}" stroke-width="2.8" stroke-linecap="round" stroke-linejoin="round" points="${pts}"/>`;
    }
    vs.forEach((v, i) => {
      const px = x(i), py = y(v), r = ms[i].result;
      if (r === 'win') svg += `<circle cx="${px}" cy="${py}" r="4.8" fill="${color}" stroke="var(--panel)" stroke-width="1.5"/>`;
      else if (r === 'loss') svg += `<path d="M${px - 4.2} ${py - 4.2}l8.4 8.4m0-8.4l-8.4 8.4" stroke="var(--ink)" stroke-width="2.2" stroke-linecap="round"/>`;
      else svg += `<circle cx="${px}" cy="${py}" r="4.5" fill="var(--panel)" stroke="var(--sub)" stroke-width="2"/>`;
    });
    svg += '</svg>'; box.innerHTML = svg;
  }

  function renderThemeCard(matches) {
    const prevBox = document.getElementById('prevThemeBox');
    const keepCb = document.getElementById('keepPrevTheme');
    keepCb.checked = !!state.theme.keepPrev;
    if (!matches.length) {
      document.getElementById('themeTitle').textContent = '（未判定）';
      document.getElementById('themeSub').textContent = 'CSVを追加すると、次のプレイで意識したいテーマが表示されます。';
      prevBox.textContent = '';
      return;
    }
    const curId = state.theme.currentId || computeBestTheme(matches);
    const t = THEMES[curId] || THEMES.disadvantage;
    document.getElementById('themeTitle').textContent = t.title;
    document.getElementById('themeSub').textContent = t.sub;
    if (state.theme.prevId) {
      const pt = THEMES[state.theme.prevId];
      const rateTxt = state.theme.prevRate != null ? `（前回達成度 ${state.theme.prevRate}）` : '';
      prevBox.textContent = `前回のテーマ：${pt ? pt.title : state.theme.prevId}${rateTxt}`;
    } else {
      prevBox.textContent = '前回のテーマ：なし';
    }
  }

  function renderMatrix() {
    const stages = [...new Set(state.matches.map(m => m.stage))];
    const cols = state.filters.rule !== 'ALL' ? [state.filters.rule] : RULES;
    if (!stages.length) { document.getElementById('matrixBox').innerHTML = '<div class="sub">CSVを追加すると表示されます。</div>'; return; }
    let h = '<table class="mtx"><thead><tr><th>ステージ</th>' + cols.map(c => `<th>${esc(c)}</th>`).join('') + '</tr></thead><tbody>';
    stages.forEach(st => {
      h += `<tr><td>${esc(st)}</td>`;
      cols.forEach(rl => {
        const list = state.matches.filter(m => m.stage === st && m.rule === rl);
        if (!list.length) { h += '<td>―</td>'; return; }
        const w = list.filter(m => m.result === 'win').length, l = list.filter(m => m.result === 'loss').length;
        const avgD = (list.reduce((s, m) => s + (m.sb ? +m.sb.d : m.deaths.length), 0) / list.length).toFixed(1);
        const low = list.length < CFG.lowCountThreshold, active = activeCell && activeCell.stage === st && activeCell.rule === rl;
        h += `<td class="cell ${low ? 'low' : ''} ${active ? 'active' : ''}" data-st="${ea(st)}" data-rl="${ea(rl)}">${w}勝${l}敗・デス${avgD}${low ? '<br><span class="sub">まだ少ない</span>' : ''}</td>`;
      });
      h += '</tr>';
    });
    h += '</tbody></table>';
    const box = document.getElementById('matrixBox'); box.innerHTML = h;
    box.querySelectorAll('td.cell').forEach(td => td.addEventListener('click', () => {
      const st = td.dataset.st, rl = td.dataset.rl;
      activeCell = (activeCell && activeCell.stage === st && activeCell.rule === rl) ? null : { stage: st, rule: rl };
      render();
    }));
    document.getElementById('clearCellFilter').hidden = !activeCell;
  }

  function tlSvg(m) {
    if (!m.tl || !m.tl.length) return '<div class="sub">タイムライン記録なし</div>';
    const T = m.tl[m.tl.length - 1][0] || 1, x0 = 56, W = 556, X = t => x0 + (t / T) * W, H = 8 * 16 + 28;
    let s = `<div class="tl"><svg viewBox="0 0 640 ${H}">`;
    for (let r = 0; r < 8; r++) {
      const y = 4 + r * 16 + (r >= 4 ? 8 : 0), label = r < 4 ? `味方${r + 1}` : (m.enemies[r - 4]?.label || `敵${r - 3}`);
      s += `<text class="tx" x="2" y="${y + 9}">${esc(label.slice(0, 8))}</text>`;
      let cur = null, st = 0;
      const flush = t2 => { if (cur !== null) s += `<rect class="c-${cur}" x="${X(st)}" y="${y}" width="${Math.max(1, X(t2) - X(st))}" height="11" rx="2.5"/>`; };
      m.tl.forEach(e => { const ch = (r < 4 ? e[1] : e[2]).charAt(r % 4), stt = ch === '✕' ? 'd' : ch === '★' ? 's' : 'a'; if (stt !== cur) { flush(e[0]); cur = stt; st = e[0]; } });
      flush(T + 1);
    }
    m.deaths.forEach(d => { if (d.r != null) s += `<line class="dm" x1="${X(d.r)}" x2="${X(d.r)}" y1="0" y2="${H - 20}"/>`; });
    s += `<text class="tx" x="${x0}" y="${H - 5}">開始</text><text class="tx" x="${x0 + W}" y="${H - 5}" text-anchor="end">終了</text></svg></div>`;
    return s;
  }

  function renderMore(matches) {
    const totalD = matches.reduce((s, m) => s + (m.sb ? +m.sb.d : m.deaths.length), 0);
    const wins = matches.filter(m => m.result === 'win').length, losses = matches.filter(m => m.result === 'loss').length;
    const assists = matches.reduce((s, m) => s + (+m.assists || 0), 0);
    document.getElementById('kpis').innerHTML = `<div class="kpi"><span class="sub">試合</span><b>${matches.length}</b></div><div class="kpi"><span class="sub">勝敗</span><b>${wins}勝${losses}敗</b></div><div class="kpi"><span class="sub">デス</span><b>${totalD}</b></div><div class="kpi"><span class="sub">アシスト</span><b>${assists}</b></div>`;

    const causeCount = {}; matches.forEach(m => m.deaths.forEach(d => { causeCount[d.weapon] = (causeCount[d.weapon] || 0) + 1; }));
    const notes = []; ADVICE.forEach(a => { const cnt = Object.entries(causeCount).filter(([k]) => a.re.test(k)).reduce((s, [, v]) => s + v, 0); if (cnt >= CFG.alertThreshold) notes.push(`<li>${esc(a.text)}（${cnt}回）</li>`); });
    document.getElementById('notes').innerHTML = notes.length ? notes.join('') : '<li class="sub">まだ目立った注意はありません。</li>';

    const wAlly = matches.reduce((s, m) => s + (m.wipes?.ally || 0), 0), wEnemy = matches.reduce((s, m) => s + (m.wipes?.enemy || 0), 0);
    const stCnt = matches.reduce((s, m) => s + (m.staggers?.length || 0), 0), revCnt = matches.filter(m => m.comebackLoss).length;
    document.getElementById('wipeBox').innerHTML = `味方全滅：<b>${wAlly}回</b> ／ 敵全滅：<b>${wEnemy}回</b> ／ Stagger（15秒以上）：<b>${stCnt}回</b> ／ 逆転負け：<b>${revCnt}試合</b>`;
    renderMatrix();

    const visible = (activeCell || showAllMatches) ? matches : matches.slice(-5).reverse();
    document.getElementById('matchListTitle').textContent = activeCell ? `${activeCell.stage} × ${activeCell.rule}（${matches.length}試合）` : (showAllMatches ? `全${matches.length}試合` : `直近${visible.length}試合`);
    document.getElementById('showMoreMatches').hidden = !!(activeCell || showAllMatches || matches.length <= 5);

    const listEl = document.getElementById('matchList');
    if (!visible.length) { listEl.innerHTML = '<div class="sub">試合がありません。</div>'; return; }
    listEl.innerHTML = visible.map(m => {
      const resLabel = m.result === 'win' ? '勝ち' : m.result === 'loss' ? '負け' : '不明';
      const kds = m.sb ? ` ${m.sb.k}/${m.sb.d}/${m.sb.sp}` : '';
      return `<details class="m" data-id="${ea(m.id)}" ${m.id === openMatchId ? 'open' : ''}>
        <summary><span>${esc(m.dateLabel)} ${esc(m.rule)} ${esc(m.stage)}（${esc(resLabel)}${kds}${m.comebackLoss ? '・逆転負け' : ''}）</span><span class="sub">デス ${m.deaths.length}</span></summary>
        <div class="detail-body">
          <div class="sub chart-meta">イカランプのタイムライン</div>
          ${tlSvg(m)}
          <div class="f2"><span class="sub">アシスト（手入力）</span><input type="number" min="0" class="assistInp assist-input" data-id="${ea(m.id)}" value="${ea(m.assists)}"></div>
          <div class="sub detail-section">相手ブキ（CSV自動反映・手直し可）</div>
          ${m.enemies.map((e, ei) => `<div class="f2"><span>${esc(e.label)}</span><div class="cb"><input type="text" class="wpnInp" data-id="${ea(m.id)}" data-ei="${ei}" value="${ea(e.weapon)}" placeholder="ブキを検索" autocomplete="off"><div class="sg" hidden></div></div></div>`).join('')}
          <div class="sub detail-section">気になるデス（残り時間）</div>
          ${m.deaths.map(d => `<div class="sc">残り <b>${esc(d.remain)}</b> ${esc(d.weapon)}${d.spHeld ? '<span class="tg">SP抱え落ち</span>' : ''}</div>`).join('') || '<div class="sub">デス記録なし</div>'}
          <div class="detail-body"><button class="sm delBtn" data-id="${ea(m.id)}">この試合を削除</button></div>
        </div>
      </details>`;
    }).join('');

    listEl.querySelectorAll('details.m').forEach(d => d.addEventListener('toggle', () => { if (d.open) openMatchId = d.dataset.id; }));
    listEl.querySelectorAll('.assistInp').forEach(inp => inp.addEventListener('change', () => { const m = state.matches.find(x => x.id === inp.dataset.id); if (m) { m.assists = Math.max(0, +inp.value || 0); saveState(); renderMore(getFilteredMatches()); } }));
    listEl.querySelectorAll('.wpnInp').forEach(inp => {
      const m = state.matches.find(x => x.id === inp.dataset.id), ei = +inp.dataset.ei, sg = inp.parentElement.querySelector('.sg');
      const show = () => {
        const q = inp.value.trim().toLowerCase(), hits = WEAPON_DICT.filter(w => w.toLowerCase().includes(q));
        sg.innerHTML = hits.map(w => `<button type="button" data-w="${ea(w)}">${esc(w)}</button>`).join('');
        sg.hidden = !hits.length;
        sg.querySelectorAll('button').forEach(b => b.addEventListener('mousedown', ev => { ev.preventDefault(); if (m) { m.enemies[ei].weapon = b.dataset.w; saveState(); } inp.value = b.dataset.w; sg.hidden = true; }));
      };
      inp.addEventListener('focus', show); inp.addEventListener('input', () => { if (m) { m.enemies[ei].weapon = inp.value; saveState(); } show(); }); inp.addEventListener('blur', () => setTimeout(() => sg.hidden = true, 120));
    });
    let armed = null;
    listEl.querySelectorAll('.delBtn').forEach(btn => btn.addEventListener('click', () => {
      const id = btn.dataset.id;
      if (armed !== id) { armed = id; btn.textContent = 'もう一度押すと削除'; setTimeout(() => { armed = null; if (btn.isConnected) btn.textContent = 'この試合を削除'; }, 3000); return; }
      state.matches = state.matches.filter(x => x.id !== id); if (openMatchId === id) openMatchId = null; saveState(); render();
    }));
  }

  function render() {
    const matches = getFilteredMatches();
    renderThemeCard(matches);
    const tid = state.theme.currentId || 'disadvantage';
    const isRate = tid === 'disadvantage' || tid === 'comeback_loss';
    drawLine('gTheme', 'tTheme', matches, matches.map(m => themeMetricValue(tid, m)), isRate ? '%' : '回', 'var(--acc)', isRate ? 100 : 6, 'gradT');

    const disRates = matches.map(m => { const wn = m.deaths.filter(d => d.ally != null && d.enemy != null); return wn.length ? (wn.filter(d => d.ally < d.enemy).length / wn.length) * 100 : 0; });
    const shortCounts = matches.map(m => m.deaths.filter(d => d.sinceRespawn != null && d.sinceRespawn <= CFG.shortLifeSec).length);
    const revVals = matches.map(m => m.comebackLoss ? 100 : 0);
    drawLine('g1', 't1', matches, disRates, '%', 'var(--c2)', 100, 'grad1');
    drawLine('g2', 't2', matches, shortCounts, '回', 'var(--c3)', 6, 'grad2');
    drawLine('gRev', 'tRev', matches, revVals, '%', 'var(--c4)', 100, 'gradR');

    const top3 = scoreScenes(matches);
    document.getElementById('topScenes').innerHTML = top3.length
      ? top3.map(s => `<li><b>${esc(s.dateLabel)} ${esc(s.rule)} ${esc(s.stage)}</b>（残り ${esc(s.remain)}）<br><span class="sub">${esc(s.reason)}</span></li>`).join('')
      : '<li class="sub">CSVを追加すると、気になるシーンが3つ表示されます。</li>';
    renderMore(matches);
  }

  function switchTab(tab) { document.querySelectorAll('[data-tab]').forEach(b => { const on = b.dataset.tab === tab; b.setAttribute('aria-pressed', on); document.getElementById(b.dataset.tab).hidden = !on; }); }
  document.querySelectorAll('[data-palette]').forEach(b => b.addEventListener('click', () => applyPalette(b.dataset.palette)));
  document.querySelectorAll('[data-tab]').forEach(b => b.addEventListener('click', () => switchTab(b.dataset.tab)));
  document.getElementById('keepPrevTheme').addEventListener('change', e => { state.theme.keepPrev = e.target.checked; saveState(); });
  document.getElementById('filterRule').addEventListener('change', e => { state.filters.rule = e.target.value; saveState(); render(); });
  document.getElementById('filterRange').addEventListener('change', e => { state.filters.range = e.target.value; saveState(); render(); });
  document.getElementById('clearCellFilter').addEventListener('click', () => { activeCell = null; render(); });
  document.getElementById('showMoreMatches').addEventListener('click', () => { showAllMatches = true; render(); });

  document.getElementById('csvInput').addEventListener('change', async e => {
    const files = [...(e.target.files || [])]; if (!files.length) return;
    const oldId = state.theme.currentId, oldMatches = [...state.matches];
    let added = 0, lastId = null;
    for (const f of files) { parseMatches(await f.text(), f.name).forEach(m => { if (!state.matches.some(x => x.id === m.id)) { state.matches.push(m); added++; lastId = m.id; } }); }
    if (added > 0) {
      if (oldId && oldMatches.length) {
        state.theme.prevId = oldId;
        const isRate = oldId === 'disadvantage' || oldId === 'comeback_loss';
        const avg = oldMatches.reduce((s, m) => s + themeMetricValue(oldId, m), 0) / oldMatches.length;
        state.theme.prevRate = isRate ? `${avg.toFixed(1)}%` : `${avg.toFixed(1)}回/試合`;
      }
      if (!state.theme.keepPrev || !state.theme.currentId) state.theme.currentId = computeBestTheme(state.matches);
    }
    if (lastId) openMatchId = lastId;
    saveState(); setStatus(`${added}試合を追加しました。`); switchTab('top'); render(); e.target.value = '';
  });

  document.getElementById('copyPrompt').addEventListener('click', async () => {
    const matches = getFilteredMatches(), top3 = scoreScenes(matches), t = THEMES[state.theme.currentId] || { title: '（未判定）' };
    const text = PROMPT_TPL ? PROMPT_TPL.build({ matchCount: matches.length, themeTitle: t.title, top3 }) : '';
    const ta = document.getElementById('promptOut'); ta.value = text; ta.hidden = false;
    try { await navigator.clipboard.writeText(text); setStatus('プロンプトをコピーしました。'); }
    catch { ta.select(); setStatus('テキストエリアからコピーしてください。'); }
  });

  document.getElementById('exportJson').addEventListener('click', () => {
    const blob = new Blob([JSON.stringify(state, null, 2)], { type: 'application/json' });
    const a = document.createElement('a'); a.href = URL.createObjectURL(blob);
    a.download = `splat-note-${new Date().toISOString().slice(0, 10)}.json`; a.click();
  });
  document.getElementById('importJson').addEventListener('change', async e => {
    const f = e.target.files?.[0]; if (!f) return;
    try { const d = JSON.parse(await f.text()); if (!Array.isArray(d.matches)) throw new Error(); state = { ...defaultState(), ...d }; applyPalette(state.palette); saveState(); render(); setStatus('JSONを読み込みました。'); }
    catch { setStatus('JSONの読み込みに失敗しました。'); }
    e.target.value = '';
  });

  document.getElementById('filterRule').value = state.filters.rule;
  document.getElementById('filterRange').value = state.filters.range;
  applyPalette(state.palette);
  render();
})();