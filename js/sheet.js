// Renders a character's pages and keeps the math live as fields change.
import * as R from './rules.js';
import { getPath, setPath, stamp, uid, hpOp } from './model.js';
import { fmt as fmtText } from './text.js';
import { PRESETS, CLASS_ACCENTS, HEAD_FONTS, BODY_FONTS, FRAMES, applyTheme } from './theme.js';
import * as L from './library.js';
import { choiceList, featChoices } from './autofill.js';
import * as M from './magic.js';
import * as O from './options.js';
import * as T from './tables.js';
import * as CR from './creatures.js';
import * as INF from './infuse.js';
import * as WM from './mastery.js';
import * as N from './notches.js';
import { renderThumb, openInkEditor } from './ink.js';

let ctx; // { save(c), toast(msg), rerender() }
export function initSheet(helpers) { ctx = helpers; }

export const esc = s => String(s ?? '').replace(/[&<>"']/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));

/* ---------- little field builders ---------- */
const val = (c, p) => getPath(c, p) ?? '';
const txt = (c, p, ph = '', cls = '') => `<input class="f ${cls}" data-k="${p}" value="${esc(val(c, p))}" placeholder="${esc(ph)}" autocomplete="off" spellcheck="false">`;
const nfield = (c, p, ph = '', cls = '') => `<input class="f n ${cls}" data-k="${p}" data-type="num" inputmode="numeric" value="${esc(val(c, p))}" placeholder="${esc(ph)}" autocomplete="off">`;
const area = (c, p, ph = '', rows = 3) => `<textarea class="f" data-k="${p}" rows="${rows}" placeholder="${esc(ph)}">${esc(val(c, p))}</textarea>`;
const chk = (c, p, label = '', extra = '') => `<label class="chk"><input type="checkbox" data-k="${p}" ${getPath(c, p) ? 'checked' : ''} ${extra}><span>${label}</span></label>`;
const sel = (c, p, opts, extra = '') => `<select class="f" data-k="${p}" ${extra}>${opts.map(([v, l]) => `<option value="${esc(v)}" ${String(val(c, p)) === String(v) ? 'selected' : ''}>${esc(l)}</option>`).join('')}</select>`;
// typed text with **bold**, *italic*, ***both*** and indented lines (one shared copy in text.js)
const fmt = fmtText;
const calc = (key, arg = '') => `<span data-calc="${key}" data-arg="${arg}"></span>`;
const panel = (title, body, cls = '', extra = '') => `<section class="panel ${cls}" ${extra}><h3 class="ph">${title}</h3>${body}</section>`;
// Active Initiative (Darker Dungeons): one Interrupt Point, Ready / Spent / Recharging
function interruptPoint(c) {
  const st = ['ready', 'spent', 'recharging'].includes(c.ip) ? c.ip : 'ready';
  const label = { ready: 'Ready', spent: 'Spent', recharging: 'Recharging' }[st];
  const hint = { ready: 'Tap when you use it', spent: 'Taking HP damage recharges it', recharging: 'Usable next round. Tap at the start of the round.' }[st];
  return `<button class="stat ipt" type="button" data-act="ip" data-state="${st}" aria-label="Interrupt Point: ${label}. ${hint}">
    <span class="lbl">Interrupt Point</span><i class="token" aria-hidden="true"></i><b class="ipl">${label}</b><small>${hint}</small></button>`;
}
/* ---------- reminders: features flagged to show up where they matter ---------- */
export const REMIND_ON = [['', 'No reminder'], ['saves', 'Saving throws'], ['checks', 'Ability checks'], ['attacks', 'Attacks'], ['turn', 'Start of my turn'], ['conc', 'Concentration spells']];
const REMIND_LISTS = ['racial', 'classFeat', 'feats', 'extraFeat'];
export function reminderText(c, f) {
  const t = f.remind?.text || f.name || '';
  return T.fillAll(c, t);
}
export function remindersFor(c, on) {
  const out = [];
  for (const l of REMIND_LISTS) for (const f of c[l] || []) if (f.remind?.on === on) out.push(reminderText(c, f));
  for (const p of c.options || []) { const o = L.get(p.id); if (o?.remind?.on === on) out.push(reminderText(c, { ...o, remind: { ...o.remind, text: o.remind.text || o.name } })); }
  return out;
}
const remindBox = (c, on) => { const r = remindersFor(c, on); return r.length ? `<ul class="reminders">${r.map(x => `<li>${esc(x)}</li>`).join('')}</ul>` : ''; };
/* ---------- what players can't change ----------
   Anything that comes from the DM's Library (race, class, subclass, background, feats, spells, languages, boons)
   is read-only on a player's device. The DM's device can change everything. */
const isPlayer = () => !!ctx.isPlayer?.();
const ro = (v, ph = '') => `<div class="rofield">${v ? esc(v) : `<span class="empty">${esc(ph || '—')}</span>`}</div>`;
const roArea = (v, ph = '') => `<div class="rofield area">${v ? esc(v).replace(/\n/g, '<br>') : `<span class="empty">${esc(ph || '—')}</span>`}</div>`;
const lockedSkill = (c, k) => isPlayer() && (c.autoFlags || []).includes(`skills.${k}`);
// saves from the class are locked; players can add saves they earn through training
const lockedSave = (c, k) => isPlayer() && (c.autoFlags || []).includes(`saves.${k}`);
// text box for the DM, plain text for players
const txtL = (c, p, ph = '') => (isPlayer() ? ro(val(c, p), ph) : txt(c, p, ph));
const areaL = (c, p, ph = '', rows = 3) => (isPlayer() ? roArea(val(c, p), ph) : area(c, p, ph, rows));
const chkL = (c, p, label = '', extra = '') => chk(c, p, label, `${extra} ${isPlayer() ? 'disabled' : ''}`);
const ABIL_OPTS = [['', '—'], ...R.ABILS.map(([k, n]) => [k, n])];

/* ---------- page: the main sheet ---------- */
function header(c) {
  const classes = (c.classes || []).map((k, i) => `
    <div class="clsrow">
      <span class="pickf">${pickInput(`classes.${i}.name`, k.name, 'Class', 'dl-class', k.clsId)}</span>
      <span class="pickf">${pickInput(`classes.${i}.sub`, k.sub, subReady(k) || !L.get(k.clsId) ? 'Subclass' : `Subclass at level ${subAt(k)}`, `dl-sub-${i}`, k.subId, subReady(k))}</span>
      ${isPlayer() ? `<span class="mini">Lvl <b>${esc(k.level)}</b></span><span class="mini">Hit die <b>d${esc(k.hd)}</b></span>` : `
      <label class="mini">Lvl <input class="f n" data-k="classes.${i}.level" data-type="num" inputmode="numeric" value="${esc(k.level)}" data-pick></label>
      <label class="mini">Hit die <select class="f" data-k="classes.${i}.hd" data-type="num" data-rerender>${[6, 8, 10, 12].map(d => `<option value="${d}" ${Number(k.hd) === d ? 'selected' : ''}>d${d}</option>`).join('')}</select></label>
      ${c.classes.length > 1 ? `<button class="x" type="button" data-act="rowdel" data-list="classes" data-i="${i}" aria-label="Remove this class">×</button>` : ''}`}
    </div>`).join('');
  return `
  ${levelAllowed(c) ? '<div class="lvlbanner" role="status">⭐ <b>Your DM says you can level up!</b> Tap <b>Level up</b> below your name.</div>' : ''}
  <header class="sheethead panel">
    <div class="nameblock">
      <input class="charname" data-k="name" value="${esc(c.name)}" placeholder="Character name" autocomplete="off" spellcheck="false">
      <div class="lvlline">Level ${calc('level')} · Proficiency ${calc('prof')}</div>
      <div class="restbar">
        ${levelLocked(c) ? '<button class="btn small" type="button" data-act="levelup" disabled title="Your DM allows each level up">Level up</button><span class="hint">Waiting for your DM</span>'
          : `<button class="btn small primary${levelAllowed(c) ? ' glow' : ''}" type="button" data-act="levelup">Level up</button>${readyToLevel(c) && !levelAllowed(c) ? '<span class="readybadge">Ready to level up</span>' : ''}`}
        <button class="btn small" type="button" data-act="shortrest">Short rest</button>
        <button class="btn small" type="button" data-act="longrest">Long rest</button>
      </div>
      ${combatBar(c)}
    </div>
    <div class="headgrid">
      <div class="hf wide"><span class="lbl">Class &amp; level</span><div data-list="classes">${classes}</div>
        ${isPlayer() ? '' : '<button class="linkbtn" type="button" data-act="rowadd" data-list="classes">Add a class (multiclass)</button>'}</div>
${raceFields(c)}
      <div class="hf"><span class="lbl">Background</span>${pickInput('background', c.background, 'Pick or type', 'dl-bg', c.bgId)}${bgVariantSel(c)}</div>
      <label class="hf"><span class="lbl">Alignment</span>${txt(c, 'alignment')}</label>
      <label class="hf"><span class="lbl">Player name</span>${txt(c, 'player')}</label>
      ${xpBlock(c)}
    </div>
    ${datalists(c)}
    ${(() => { const ch = choiceList(c); return ch.length ? `<ul class="choices">${ch.map(x => `<li><span>${esc(x.text)}</span>${x.soft ? `<button class="x" type="button" data-act="choicedone" data-t="${esc(x.text)}" aria-label="Done, hide this reminder">×</button>` : ''}</li>`).join('')}</ul>` : ''; })()}
  </header>`;
}
// Experience points (table-wide switch): Next Level comes from the XP table
function xpBlock(c) {
  if (L.tableSettings().leveling === 'milestone') return `<div class="hf wide2"><span class="lbl">Experience</span><p class="milestone">Milestone leveling. Level up when your DM says so.</p></div>`;
  const lvl = R.totalLevel(c), next = R.XP_TABLE[lvl] ?? null, prev = R.XP_TABLE[lvl - 1] || 0, xp = Number(c.xp) || 0;
  const pct = next ? Math.max(0, Math.min(100, ((xp - prev) / (next - prev)) * 100)) : 100;
  return `<div class="hf"><span class="lbl">Experience</span><input class="f n xpf" data-k="xp" data-type="num" inputmode="numeric" value="${esc(c.xp)}" data-rerender autocomplete="off"></div>
    <div class="hf"><span class="lbl">Next level</span><div class="nextlvl">${next ? next.toLocaleString() : 'Max level'}</div><div class="xpbar" aria-hidden="true"><i style="width:${pct}%"></i></div></div>
    <div class="hf xpadd"><span class="lbl">Add XP</span><div class="row"><input class="f n" id="xpAdd" inputmode="numeric" placeholder="0" aria-label="XP to add" autocomplete="off"><button class="btn small" type="button" data-act="xpadd">Add</button></div></div>`;
}
export function readyToLevel(c) {
  if (L.tableSettings().leveling === 'milestone') return false;
  const next = R.XP_TABLE[R.totalLevel(c)];
  return next != null && (Number(c.xp) || 0) >= next && R.totalLevel(c) < 20;
}
// A background with variants (Sailor → Pirate) gets a small Variant menu under it
function bgVariantSel(c) {
  const vs = (L.get(c.bgId)?.variants || []).filter(v => v.name);
  if (!vs.length) return '';
  const locked = isPlayer() && c.bgVariant && CHOOSE_ONCE.includes('background') && c.background;
  return `<select class="f bgvar" data-k="bgVariant" data-pick aria-label="Background variant"${locked ? ' disabled title="Your DM can change this"' : ''}><option value="">No variant</option>${vs.map(v => `<option value="${esc(v.name)}" ${c.bgVariant === v.name ? 'selected' : ''}>${esc(v.name)}</option>`).join('')}</select>`;
}
const CHOOSE_ONCE = ['raceBase', 'race', 'background', 'classes.0.name'];
// The level a class picks its subclass at (the Library's "Subclass chosen at level": 1 for a Cleric, Sorcerer or Warlock)
const subAt = k => Number(L.get(k.clsId)?.subclassLevel) || 3;
// A player picks their own subclass, once, when their class reaches that level (at 1st level for those three)
const subReady = k => !!L.get(k.clsId) && (Number(k.level) || 0) >= subAt(k) && L.subclassesOf(k.clsId).length > 0;
// Race, then subrace: the main races in one list, and that race's subraces (or lineages) in a second, when it has any
function raceFields(c) {
  const r = c.raceId ? L.get(c.raceId) : L.findByName('race', c.race);
  const base = r ? L.baseRaceOf(r) : L.findByName('race', c.raceBase);
  const baseName = base?.name || c.raceBase || (r ? '' : c.race);
  const subs = base ? L.subracesOf(base.id) : [];
  const subName = r?.parent ? r.name : '';
  const sub = R.F.is2024() ? 'Lineage' : 'Subrace';
  return `<div class="hf"><span class="lbl">${R.F.is2024() ? 'Species' : 'Race'}</span>${pickInput('raceBase', baseName, 'Pick or type', 'dl-race', base?.id || '')}</div>
    ${subs.length ? `<div class="hf"><span class="lbl">${sub}</span>${pickInput('race', subName, isPlayer() && !subName ? 'Pick or type' : `Choose a ${sub.toLowerCase()}`, 'dl-subrace', subName ? r.id : '')}</div>` : ''}`;
}
// A text box that suggests library entries; the info button opens the full entry
function pickInput(path, value, ph, list, id, chooseOk = false) {
  const info = id ? `<button class="info" type="button" data-act="libview" data-id="${id}" aria-label="Read ${esc(value)}">i</button>` : '';
  // A player picks their own race, background and first class, once: while it's empty it's a list to choose from,
  // and once chosen it's locked (the DM can still change it)
  const choose = isPlayer() && !value && (CHOOSE_ONCE.includes(path) || chooseOk);
  if (isPlayer() && !choose) return `<span class="pick">${ro(value, ph === 'Pick or type' ? 'Your DM sets this' : ph)}${info}</span>`;
  if (choose) return `<span class="pick"><input class="f" data-k="${path}" data-pick data-choose list="${list}" value="" placeholder="Choose…" autocomplete="off" spellcheck="false"></span>`;
  return `<span class="pick"><input class="f" data-k="${path}" data-pick list="${list}" value="${esc(value)}" placeholder="${esc(ph)}" autocomplete="off" spellcheck="false">${id ? `<button class="info" type="button" data-act="libview" data-id="${id}" aria-label="Read ${esc(value)}">i</button>` : ''}</span>`;
}
function datalists(c) {
  const opts = list => list.map(e => `<option value="${esc(e.name)}">${e.parent && e.type === 'race' ? esc(L.get(e.parent)?.name || '') : ''}</option>`).join('');
  const rb = L.baseRaceOf(c.raceId ? L.get(c.raceId) : L.findByName('race', c.race)) || L.findByName('race', c.raceBase);
  return `<datalist id="dl-race">${opts(L.mainRaces())}</datalist><datalist id="dl-subrace">${opts(rb ? L.subracesOf(rb.id) : [])}</datalist><datalist id="dl-bg">${opts(L.all('background'))}</datalist><datalist id="dl-class">${opts(L.all('class'))}</datalist>
    ${(c.classes || []).map((k, i) => `<datalist id="dl-sub-${i}">${opts(k.clsId ? L.subclassesOf(k.clsId) : L.all('subclass'))}</datalist>`).join('')}`;
}

function abilities(c) {
  const todo = c.abilGen && !c.abilGen.done;
  // 2024: the background's ability increases, once a background is picked
  const bg = !todo && L.edition() === '2024' && L.get(c.bgId)?.abilScores?.length && !Object.values(c.abil || {}).some(a => (a.adj || []).some(x => x.bg24)) ? L.get(c.bgId) : null;
  return `${todo ? `<div class="scorescall"><button class="btn primary" type="button" data-act="scores">Set your ability scores</button><small>Roll, use the standard array or point buy, whichever your table allows${L.edition() === '2024' ? ', then your background\'s increases' : ''}.</small></div>` : bg ? `<div class="scorescall"><button class="btn primary" type="button" data-act="scores">Background increases</button><small>${esc(bg.name)}: +2 and +1, or +1 to each of ${bg.abilScores.map(a => R.ABIL_SHORT[a]).join(', ')}.</small></div>` : ''}<section class="panel abilities" aria-label="Ability scores">
    ${R.ABILS.map(([k, n]) => `
      <button class="abil" type="button" data-act="abil" data-a="${k}" aria-label="${n}: edit score and sources">
        <span class="an">${n}</span>
        <span class="am">${calc('amod', k)}</span>
        <span class="as">${calc('score', k)}</span>
      </button>`).join('')}
  </section>`;
}

function savesSkills(c) {
  const saves = R.ABILS.map(([k, n]) => `
    <div class="sk">${chk(c, `saves.${k}`, '', `aria-label="Proficient in ${n} saves" ${lockedSave(c, k) ? 'disabled title="From your class"' : ''}`)}<b class="sv">${calc('save', k)}</b><span>${n}</span></div>`).join('');
  const skills = R.SKILLS.map(([k, n, a]) => {
    const rank = Number(c.skills?.[k]) || 0;
    const lk = lockedSkill(c, k);
    return `<div class="sk"><button type="button" class="rank r${rank} ${lk ? 'locked' : ''}" data-act="rank" data-s="${k}" ${lk ? 'disabled title="From your race, class or background"' : ''} aria-label="${n}: ${['not proficient', 'proficient', 'expertise'][rank]}.${lk ? ' Set by your race, class or background.' : ' Tap to change.'}"></button><b class="sv">${calc('skill', k)}</b><span>${n} <small>${R.ABIL_SHORT[a]}</small></span></div>`;
  }).join('');
  return {
    pair: `<div class="pair">
      ${panel('Inspiration', `<button class="insp ${c.inspiration ? 'on' : ''}" type="button" data-act="insp" aria-pressed="${!!c.inspiration}">${c.inspiration ? 'Inspired' : 'None'}</button>`, 'tiny')}
      ${panel('Proficiency bonus', `<div class="big">${calc('prof')}</div><label class="mini">Override ${nfield(c, 'profOverride', 'auto')}</label>`, 'tiny')}
    </div>`,
    saves: panel('Saving throws', `${remindBox(c, 'saves')}<div class="sklist">${saves}</div>`),
    skills: panel('Skills', `${remindBox(c, 'checks')}<div class="sklist">${skills}</div><div class="skfoot">${chk(c, 'jack', 'Jack of All Trades (half proficiency)')}<span class="legend"><i class="rank r1"></i> proficient <i class="rank r2"></i> expertise</span></div>`),
    passive: panel('Passive Wisdom (Perception)', `<div class="big">${calc('passive')}</div>`, 'tiny'),
    profs: panel('Proficiencies', `
      <div class="pgroup"><span class="lbl">Armor</span>${chkL(c, 'profs.light', 'Light')}${chkL(c, 'profs.medium', 'Medium')}${chkL(c, 'profs.heavy', 'Heavy')}${chkL(c, 'profs.shields', 'Shields')}</div>
      <div class="pgroup"><span class="lbl">Weapons</span>${chkL(c, 'profs.simple', 'Simple')}${chkL(c, 'profs.martial', 'Martial')}</div>
      <div class="hf"><span class="lbl">Other weapons</span>${txtL(c, 'profs.weaponsOther')}</div>
      <div class="hf"><span class="lbl">Tools</span>${areaL(c, 'profs.tools', '', 2)}</div>`),
    langs: panel('Languages', area(c, 'languages', 'Common, …', 2)), // players keep their own list
  };
}

function combat(c) {
  const hd = (c.classes || []).map((k, i) => `
    <div class="hdrow"><span>d${esc(k.hd)}${k.name ? ` <small>${esc(k.name)}</small>` : ''}</span>
      <button class="step" type="button" data-act="hd" data-i="${i}" data-d="-1" aria-label="Regain one hit die">−</button>
      <b>${Math.max(0, (Number(k.level) || 0) - (Number(k.hdUsed) || 0))}<small>/${esc(k.level)}</small></b>
      <button class="step" type="button" data-act="hd" data-i="${i}" data-d="1" aria-label="Spend one hit die">+</button>
    </div>`).join('');
  const pips = (key, n, label) => `<div class="pips" role="group" aria-label="${label}">${[1, 2, 3].map(i => `<button type="button" class="pip ${n >= i ? 'on' : ''}" data-act="death" data-w="${key}" data-n="${i}" aria-label="${label} ${i}"></button>`).join('')}</div>`;
  return `
  <section class="panel combatcore">${remindBox(c, 'turn') ? `<div class="turnrem"><span class="lbl">Start of your turn</span>${remindBox(c, 'turn')}</div>` : ''}
    <div class="trio">
      <div class="stat ac"><button class="acnum" type="button" data-act="ac"><span class="lbl">Armor class</span><b>${calc('ac')}</b>${calc('actemp')}</button>
        ${Number(c.ac?.shield) ? `<button class="shtog" type="button" data-act="shield" aria-pressed="${c.ac.shieldOff !== true}"><i aria-hidden="true"></i>Shield ${c.ac.shieldOff !== true ? 'in hand' : 'stowed'}</button><small class="acalt">${calc('acalt')}</small>` : ''}</div>
      ${L.tableSettings().initiative === 'active' ? interruptPoint(c) : `<label class="stat"><span class="lbl">Initiative</span><b>${calc('init')}</b></label>`}
      ${isPlayer() ? `<div class="stat"><span class="lbl">Speed</span><b class="spd" data-calc="speed">${speedHtml(c)}</b></div>` : `<label class="stat"><span class="lbl">Speed</span><textarea class="f center spdta" data-plain data-k="speed" rows="${Math.min(4, Math.max(1, String(c.speed || '').split(',').length))}" autocomplete="off" placeholder="30 ft, swim 30 ft">${esc(c.speed)}</textarea><small class="spdnow" data-calc="speednow">${speedNow(c)}</small></label>`}
    </div>
    ${rageBar(c)}
    <div class="featfx" data-calc="featfx">${featFxHtml(c)}</div>
    ${CR.formBannerHtml(c)}
    <div class="hpbox">
      <div class="hpnums">
        <label><span class="lbl">Current HP</span><input class="f hpcur n" data-k="hp.cur" data-type="num" inputmode="numeric" value="${esc(c.hp.cur)}"></label>
        <span class="slash">/</span>
        <label><span class="lbl">Max HP</span><input class="f n" data-k="hp.max" data-type="num" inputmode="numeric" value="${esc(c.hp.max)}"></label>
        <label><span class="lbl">Temp HP</span><input class="f n" data-k="hp.temp" data-type="num" inputmode="numeric" value="${esc(c.hp.temp)}"></label>
      </div>
      <div class="hpquick">
        <input class="f n" id="hpAmt" inputmode="numeric" placeholder="Amount" aria-label="Amount of damage or healing" autocomplete="off">
        <button class="btn" type="button" data-act="hp" data-how="dmg">Damage</button>
        <button class="btn" type="button" data-act="hp" data-how="heal">Heal</button>
        <button class="btn" type="button" data-act="hp" data-how="temp">Temp HP</button>
      </div>
      <div class="hpbar" aria-hidden="true"><i data-calc="hpbar"></i></div>
    </div>
    <div class="trio">
      <div class="stat"><span class="lbl">Hit dice</span>${hd}</div>
      <div class="stat"><span class="lbl">Death saves</span>
        <div class="ds"><small>Successes</small>${pips('s', c.death.s, 'Success')}</div>
        <div class="ds"><small>Failures</small>${pips('f', c.death.f, 'Failure')}</div></div>
      <div class="stat"><span class="lbl">Exhaustion</span>
        ${sel(c, 'exhaustion', [0, 1, 2, 3, 4, 5, 6].map(n => [n, n === 0 ? 'None' : `Level ${n}`]), 'data-type="num" data-rerender')}
        <small class="exh">${esc(exhaustionText(c))}</small></div>
    </div>
    <div class="hf"><span class="lbl">Vision</span>${txtL(c, 'vision', isPlayer() ? 'Normal' : 'Darkvision 60 ft')}</div>
  </section>`;
}
// Speed after class features, armor and exhaustion (the typed speed is the race's, before any of that)
function speedHtml(c) { return String(R.speedInfo(c).text || '—').split(/\s*[,;]\s*/).filter(Boolean).map(esc).join('<br>'); }
function speedNow(c) { const s = R.speedInfo(c); return s.walk !== s.typed ? `Walking ${s.walk} ft right now` : ''; }
// Rage: a switch on the sheet, with the rages left until a long rest
function rageBar(c) {
  const F = R.F; if (!F.canRage(c)) return '';
  const max = F.ragesMax(c), used = Number(c.rage?.used) || 0, on = F.raging(c);
  const left = max === Infinity ? 'unlimited' : `${Math.max(0, max - used)} of ${max} left`;
  return `<div class="ragebar ${on ? 'on' : ''}"><button class="btn ${on ? 'primary' : ''}" type="button" data-act="rage" aria-pressed="${on}">${on ? 'Raging: end rage' : 'Rage'}</button><small>${on ? `+${F.rageDamage(c)} melee damage · resistant to bludgeoning, piercing, slashing` : `Rages: ${left}`}</small></div>`;
}
// What class and race features are doing to the numbers right now
function featFxHtml(c) {
  const sc = x => R.score(c, x), lines = [];
  const ac = R.armorClass(c);
  if (/Unarmored Defense|Draconic Resilience/.test(ac.how || '')) lines.push({ name: 'AC', txt: ac.how });
  for (const b of ac.feat || []) lines.push({ name: b.name, txt: `+${b.v} AC` });
  for (const p of R.speedInfo(c).parts) lines.push({ name: p.name, txt: p.v ? `${p.v > 0 ? '+' : '−'}${Math.abs(p.v)} ft speed` : '' });
  lines.push(...R.F.summary(c, sc));
  if (!lines.length) return '';
  return `<span class="lbl">Features at work</span>${lines.map(l => `<div class="fxrow"><b>${esc(l.name)}</b><span>${esc(l.txt)}</span></div>`).join('')}`;
}
// SRD 5.1 exhaustion levels (each level includes the ones before it)
// 2024 (SRD 5.2): every level is −2 to d20 tests and −5 ft of speed; 6 levels is death
function exhaustionText(c) {
  const n = Number(c.exhaustion) || 0;
  if (!R.F.is2024()) return EXHAUSTION[n] || '';
  return n >= 6 ? 'Death' : n ? `−${2 * n} to d20 tests, −${5 * n} ft speed` : '';
}
const EXHAUSTION = ['', 'Disadvantage on ability checks', 'Speed halved', 'Disadvantage on attack rolls and saving throws', 'Hit point maximum halved', 'Speed reduced to 0', 'Death'];

// Weapon Mastery (2024): the kinds of weapon this character has chosen, and each one's property
function masteryBox(c) {
  if (!WM.has(c)) return '';
  const n = WM.slots(c), picks = WM.chosen(c), swap = c.mastery?.swap;
  const chip = name => { const w = L.findByName('item', name), p = WM.propOf(w); return `<button class="mchip" type="button" data-act="mprop" data-p="${esc(p)}" title="${esc(WM.PROPS[p] || '')}"><b>${esc(name)}</b> ${esc(p)}</button>`; };
  return `<div class="masterybox"><div class="mhead"><span class="lbl">Weapon Mastery</span><span class="mcount">${picks.length} of ${n}</span>
      <button class="linkbtn" type="button" data-act="mastery">${picks.length < n ? 'Choose weapons' : isPlayer() && !swap ? 'See choices' : 'Change'}</button></div>
    <div class="mchips">${picks.map(chip).join('') || '<span class="empty">No weapons chosen yet.</span>'}</div>
    ${swap && picks.length >= n ? `<small class="hint">After your long rest you can change ${swap === 'all' ? 'your weapon choices' : 'one weapon choice'}.</small>` : ''}
    ${WM.tactical(c) ? '<small class="hint">Tactical Master: when you attack with one of these, you can use Push, Sap or Slow instead of its own property.</small>' : ''}</div>`;
}
function masteryTag(c, a) {
  const m = WM.forAttack(c, a); if (!m) return '';
  return `<span class="mtag" title="${esc(m.text)}">${esc(m.prop)}${m.dc ? ` DC ${m.dc}` : ''}${m.graze != null ? ` ${m.graze}` : ''}</span>`;
}
function masteryLine(c, a) {
  const m = WM.forAttack(c, a); if (!m) return '';
  return `<div class="hf wide mline"><span class="lbl">Mastery: ${esc(m.prop)}${m.dc ? ` (DC ${m.dc})` : ''}${m.graze != null ? ` (${m.graze} damage on a miss)` : ''}</span><p>${esc(m.text)}</p></div>`;
}
function attacks(c) {
  const rows = (c.attacks || []).map((a, i) => `
    <details class="atk" ${a._new ? 'open' : ''}>
      <summary${N.attackBroken(c, a) ? ' class="atkbroken"' : ''}><span class="an">${esc(a.name) || 'New attack'}${masteryTag(c, a)}${N.attackBroken(c, a) ? ' <span class="tag bad">Broken</span>' : ''}</span><b>${calc('atkbonus', i)}</b><span class="atkdmgtxt">${calc('atkdmg', i)}</span></summary>
      <div class="atkedit">${masteryLine(c, a)}
        <label class="hf"><span class="lbl">Name</span><input class="f" data-k="attacks.${i}.name" value="${esc(a.name)}" autocomplete="off"${WM.has(c) ? ' data-rerender' : ''}></label>
        <label class="hf"><span class="lbl">Ability</span>${sel(c, `attacks.${i}.abil`, [['str', 'Strength'], ['dex', 'Dexterity'], ['finesse', 'Finesse (best of Str/Dex)'], ['spell', 'Spellcasting ability'], ['con', 'Constitution'], ['int', 'Intelligence'], ['wis', 'Wisdom'], ['cha', 'Charisma'], ['', 'None']])}</label>
        <label class="hf"><span class="lbl">Extra to-hit</span><input class="f n" data-k="attacks.${i}.bonus" data-type="num" inputmode="numeric" value="${esc(a.bonus)}"></label>
        <label class="hf"><span class="lbl">Damage dice</span><input class="f" data-k="attacks.${i}.dmg" value="${esc(a.dmg)}" placeholder="1d8" autocomplete="off"></label>
        <label class="hf"><span class="lbl">Damage type</span><input class="f" data-k="attacks.${i}.type" value="${esc(a.type)}" placeholder="slashing" autocomplete="off"></label>
        <div class="hf checks">${chk(c, `attacks.${i}.prof`, 'Proficient')}${chk(c, `attacks.${i}.addMod`, 'Add ability to damage')}${chk(c, `attacks.${i}.ranged`, 'Ranged')}</div>
        <label class="hf wide"><span class="lbl">Notes</span><input class="f" data-k="attacks.${i}.notes" value="${esc(a.notes)}" placeholder="Range, properties, riders" autocomplete="off"></label>
        <button class="linkbtn danger" type="button" data-act="rowdel" data-list="attacks" data-i="${i}">Remove attack</button>
      </div>
    </details>`).join('');
  return panel('Attacks &amp; spellcasting', `${remindBox(c, 'attacks')}${masteryBox(c)}
    <div data-list="attacks" class="atklist">${rows || '<p class="empty">No attacks yet.</p>'}</div>
    <button class="linkbtn" type="button" data-act="rowadd" data-list="attacks">Add an attack</button>
    <div class="spellbox">
      <label class="hf"><span class="lbl">Spellcasting ability</span>${sel(c, 'spell.abil', ABIL_OPTS, 'data-rerender')}</label>
      <div class="stat"><span class="lbl">Spell save DC</span><b>${calc('spelldc')}</b></div>
      <div class="stat"><span class="lbl">Spell attack</span><b>${calc('spellatk')}</b></div>
    </div>
    ${L.tableSettings().ammo === 'dice' ? ammoDice(c) : simpleList(c, 'ammo', 'Ammunition', [['name', 'Ammunition', 'f'], ['n', 'Left', 'n']])}`);
}

function equipment(c) {
  const a = c.ac;
  return panel('Equipment', `
    <div class="armorline">
      <span class="lbl">Armor</span>
      <span>${esc(a.mode === 'unarmored' ? 'Unarmored' : (a.armorName || 'Armor'))}</span>
      <span>AC ${calc('acbase')}</span>
      ${a.mode !== 'unarmored' ? `<span>Max Dex ${a.maxDex === '' ? '—' : esc(a.maxDex)}</span><span>Str ${esc(a.str) || '—'}</span>${a.stealthDis ? '<span>Stealth disadv.</span>' : ''}` : ''}
      <span>Shield ${R.sign(Number(a.shield) || 0)}</span>
      <button class="linkbtn" type="button" data-act="ac">Edit</button>
    </div>
    ${consumablesBox(c)}
    ${(c.magicItems || []).some(m => !m.consumable) ? `<div class="miblock"><span class="lbl">Magic items from your DM</span>${c.magicItems.filter(m => !m.consumable).map(m => `<details class="mi"><summary><b>${esc(m.name)}</b>${m.attuned ? '<span class="attb">Attuned</span>' : ''}${miState(c, m)}</summary>
      <p class="sub">${esc([m.type, m.base && m.base !== m.name ? m.base : '', m.attune].filter(Boolean).join(' · '))}</p>${miActs(c, m)}${notchBox(c, `mi.${m.cid}`, miNotch(c, m))}${fmt(m.desc)}</details>`).join('')}</div>` : ''}
    ${infusedBlock(c)}
    <div class="attune">
      <div class="lh"><span class="lbl">Attuned magic items</span><span class="count">${calc('attuned')}</span></div>
      ${simpleList(c, 'attuned', '', [['name', 'Item', 'f'], ['notes', 'Notes', 'f']], true)}
      <label class="mini">Attunement limit ${nfield(c, 'attuneMax')}</label>
    </div>`);
}

/* ---------- Ammunition dice (a Table Rules option, from Giffyglyph's Darker Dungeons) ----------
   Each stack has a die instead of a count: d12 → d10 → d8 → d6 → d4 → the last one → gone. Players roll a real die
   after each shot and tap "Rolled 1 or 2" to step it down. Ammo recovered after a fight goes to the DM for an OK
   (their request box), and a shop can refill a stack. Special ammo can still be counted one by one. */
export const AMMO_STEPS = [0, 1, 4, 6, 8, 10, 12, 20];
export const ammoName = n => (n >= 4 ? `d${n}` : n === 1 ? 'Last one' : 'Gone');
export const ammoMax = r => (AMMO_STEPS.includes(Number(r.max)) && Number(r.max) >= 4 ? Number(r.max) : 12);
export const ammoDie = r => (r.die == null || r.die === '' ? ammoMax(r) : Math.min(ammoMax(r), AMMO_STEPS.includes(Number(r.die)) ? Number(r.die) : ammoMax(r)));
const ammoKey = n => String(n || '').toLowerCase().replace(/\([^)]*\)/g, '').replace(/[^a-z ]/g, '').trim().replace(/s$/, '');
function ammoDice(c) {
  const list = c.ammo || [];
  // more than one stack of the same ammunition: roll the smallest
  const groups = new Map();
  list.forEach((r, i) => { if (r.each || !ammoKey(r.name) || ammoDie(r) <= 0) return; const k = ammoKey(r.name); (groups.get(k) || groups.set(k, []).get(k)).push(i); });
  const rollThis = new Set();
  for (const ids of groups.values()) if (ids.length > 1) rollThis.add(ids.reduce((a, b) => (ammoDie(list[b]) < ammoDie(list[a]) ? b : a)));
  const rows = list.map((r, i) => {
    const die = ammoDie(r), max = ammoMax(r), up = AMMO_STEPS.filter(s => s > die && s <= max && s >= 4);
    const each = !!r.each;
    return `<div class="ammo${die <= 0 && !each ? ' gone' : ''}">
      <div class="ammo-top"><input class="f" data-k="ammo.${i}.name" value="${esc(r.name)}" placeholder="Arrows" aria-label="Ammunition" autocomplete="off">
        ${each ? `<input class="f n" data-k="ammo.${i}.n" data-type="num" inputmode="numeric" value="${esc(r.n)}" placeholder="Left" aria-label="How many left">`
          : `<span class="ammo-die" title="Ammunition die">${ammoName(die)}</span>`}
        <button class="x" type="button" data-act="rowdel" data-list="ammo" data-i="${i}" aria-label="Remove">×</button></div>
      ${each ? '' : `<div class="ammo-acts">
        ${rollThis.has(i) ? '<span class="tag">Roll this one</span>' : ''}
        ${die > 0 ? `<button class="btn small" type="button" data-act="ammodown" data-i="${i}" title="Roll this die after a shot. On a 1 or 2 it gets one size smaller.">Rolled 1 or 2</button>` : '<span class="hint">All used up.</span>'}
        ${r.rq ? `<span class="hint">Waiting for your DM: ${ammoName(r.rq.from)} → ${ammoName(r.rq.to)}</span><button class="linkbtn" type="button" data-act="ammocancel" data-i="${i}">Cancel</button>`
          : up.length ? `<select class="f ammo-rec" data-ammoto="${i}" aria-label="Recover ammunition"><option value="">Recovered ammo…</option>${up.map(s => `<option value="${s}">Back up to ${ammoName(s)}</option>`).join('')}</select>` : ''}
      </div>`}
      <div class="ammo-set">${each ? '' : `<label class="mini">Full stack <select class="f" data-k="ammo.${i}.max" data-type="num" aria-label="Largest die for this stack">${[20, 12, 10, 8, 6, 4].map(s => `<option value="${s}" ${max === s ? 'selected' : ''}>d${s}</option>`).join('')}</select></label>`}
        ${chk(c, `ammo.${i}.each`, 'Count each one (special ammo)', 'data-rerender')}</div>
    </div>`;
  }).join('');
  return `<div class="slist ammolist"><span class="lbl">Ammunition</span><p class="hint">Ammunition dice: roll a stack's die after each shot. On a 1 or 2 it drops a size (d12 → d10 → d8 → d6 → d4 → the last one). Roll the smallest stack first.</p>
    <div data-list="ammo">${rows || '<p class="empty">No ammunition yet.</p>'}</div>
    <button class="linkbtn" type="button" data-act="rowadd" data-list="ammo">Add ammunition</button></div>`;
}
// Recovered ammunition: the DM's OK first (their request box), unless this is the DM's own device
async function ammoRecover(c, i, to) {
  const r = c.ammo?.[i]; if (!r || !to) return;
  const from = ammoDie(r);
  if (!isPlayer()) { r.die = to; delete r.rq; stamp(c, 'ammo'); ctx.save(c); ctx.rerender(); ctx.toast(`${r.name || 'Ammunition'}: back up to ${ammoName(to)}.`); return; }
  if (!c.liveKey || !ctx.liveAsk) { ctx.toast("Can't reach your DM right now. Ask them at the table."); ctx.rerender(); return; }
  const id = uid();
  const ok = await ctx.liveAsk(c.liveKey, id, { kind: 'ammo', who: c.name || '', name: r.name || 'ammunition', from, to, t: Date.now() });
  if (!ok) { ctx.toast("Couldn't send that to your DM. Check your connection, or ask them at the table."); ctx.rerender(); return; }
  r.rq = { id, from, to, t: Date.now() };
  stamp(c, 'ammo'); ctx.save(c); ctx.rerender();
  ctx.toast('Sent to your DM. Your die goes up when they approve it.');
}

/* ---------- Consumables: everything that's used up, in stacks, with a Use button ----------
   Mundane ones (alchemist's fire, torches, rations) are the character's own rows. Magic ones (potions, scrolls) come from
   the DM's Magic Items app: Use takes one off here right away and, a few seconds later (time to Undo), tells that app,
   which counts it and keeps the history. The sheet never rolls dice or changes HP. */
const MUNDANE_USED_UP = /^(alchemist'?s fire|acid|antitoxin|holy water|oil|torch|rations?|healer'?s kit|poison|basic poison|candle|caltrops|ball bearings|potion)\b/i;
export const consumableName = n => MUNDANE_USED_UP.test(String(n || '').trim());
const miLeft = (c, m) => (Number(m.qty) || 1) - (c.miUse || []).filter(u => u.cid === m.cid && !(m.usedIds || []).includes(u.id)).length;
const USE_WAIT = 6000;
// the character as it is now, if it's still the one on screen (else the one given)
const fresh = c => { const n = curChar(); return n && n.id === c.id ? n : c; };
function sendMiUse(c0, u) {
  const c = fresh(c0);
  if (!c.liveKey || !ctx.liveUse) return;
  ctx.liveUse(c.liveKey, u.id, { cid: u.cid, who: c.name || '', t: u.t }).then(ok => {
    if (!ok) return;
    const n = fresh(c), x = (n.miUse || []).find(y => y.id === u.id); if (!x || x.sent) return;
    x.sent = true; stamp(n, 'miUse'); ctx.save(n);
  });
}
/** Uses not sent yet (the link was down, or the sheet closed during the Undo wait): send them; drop the ones already counted */
export function flushMiUses(c) {
  const mis = new Map((c.magicItems || []).map(m => [m.cid, m]));
  const keep = (c.miUse || []).filter(u => { const m = mis.get(u.cid); return m ? !(m.usedIds || []).includes(u.id) : !u.sent; });
  if (keep.length !== (c.miUse || []).length) { c.miUse = keep; stamp(c, 'miUse'); ctx.save(c); }
  for (const u of keep) if (!u.sent && Date.now() - u.t > USE_WAIT) sendMiUse(c, u);
}
function consumablesBox(c) {
  const magic = (c.magicItems || []).filter(m => m.consumable).map(m => ({ m, left: miLeft(c, m) })).filter(x => x.left > 0);
  const rows = (c.consumables || []).map((r, i) => {
    const n = r.n === '' || r.n == null ? 1 : Number(r.n) || 0, wait = r.magic && r.fromShop;
    return `<div class="crow">
      <input class="f" data-k="consumables.${i}.name" value="${esc(r.name)}" placeholder="Torches" aria-label="Consumable" autocomplete="off">
      <input class="f n" data-k="consumables.${i}.n" data-type="num" inputmode="numeric" value="${esc(r.n)}" placeholder="1" aria-label="How many">
      ${wait ? '<span class="hint">Card on its way</span>' : `<button class="btn small" type="button" data-act="cuse" data-i="${i}" ${n > 0 ? '' : 'disabled'}>Use</button>`}
      ${!r.magic && n > 0 ? `<select class="f movesel givesel" data-cgive="${i}" aria-label="Give or drop ${esc(r.name || 'this')}"><option value="">${giveTargets(c).length ? 'Give or drop…' : 'Drop…'}</option>${giveTargets(c).map(p => `<option value="${esc(p.id)}">Give to ${esc(p.name)}</option>`).join('')}<option value="drop">Drop it</option></select>` : ''}
      <button class="x" type="button" data-act="rowdel" data-list="consumables" data-i="${i}" aria-label="Remove">×</button></div>`;
  }).join('');
  const mrows = magic.map(({ m, left }) => `<details class="mi crow-mi"><summary><b>${esc(m.name)}</b> <span class="cnum">×${left}</span><button class="btn small" type="button" data-act="cmuse" data-cid="${esc(m.cid)}">Use</button></summary>
      <p class="sub">${esc([m.type, m.attune].filter(Boolean).join(' · '))}</p>${fmt(m.desc)}</details>`).join('');
  return `${givingBox(c)}<div class="slist conslist"><span class="lbl">Consumables</span>
    ${mrows ? `<div class="cmagic">${mrows}</div>` : ''}
    <div data-list="consumables">${rows || (mrows ? '' : '<p class="empty">Nothing yet. Potions, scrolls, torches, rations and the like go here.</p>')}</div>
    <button class="linkbtn" type="button" data-act="rowadd" data-list="consumables">Add a consumable</button></div>`;
}

function simpleList(c, path, title, cols, bare = false) {
  const list = getPath(c, path) || [];
  const rows = list.map((r, i) => `<div class="srow">${cols.map(([k, ph, kind]) => kind === 'n'
    ? `<input class="f n" data-k="${path}.${i}.${k}" data-type="num" inputmode="numeric" value="${esc(r[k])}" placeholder="${esc(ph)}" aria-label="${esc(ph)}">`
    : `<input class="f" data-k="${path}.${i}.${k}" value="${esc(r[k])}" placeholder="${esc(ph)}" aria-label="${esc(ph)}" autocomplete="off">`).join('')}
    <button class="x" type="button" data-act="rowdel" data-list="${path}" data-i="${i}" aria-label="Remove">×</button></div>`).join('');
  return `<div class="slist">${title && !bare ? `<span class="lbl">${title}</span>` : ''}<div data-list="${path}">${rows}</div>
    <button class="linkbtn" type="button" data-act="rowadd" data-list="${path}">Add ${title ? title.toLowerCase().replace(/s$/, '') : 'one'}</button></div>`;
}

/* ---------- Charges on magic items from the DM (a Wand of Web's 7 charges; once a day for a Javelin of Lightning) ----------
   Kept per item (c.charges[cid] = { used }), so they go with the item if the DM gives it to someone else. */
export const chargeLeft = (c, m) => Math.max(0, (Number(m.charges?.max) || 0) - (Number(c.charges?.[m.cid]?.used) || 0));
/* ---------- Leveling up when the DM allows it (Table Rules) ----------
   Session Notes sends when the DM last allowed it (c.sn.levelOk). One level each time: leveling up (c.leveledAt) uses it. */
const lockOn = () => L.tableSettings().levelLock === 'on';
export const levelAllowed = c => lockOn() && (Number(c.sn?.levelOk) || 0) > (Number(c.leveledAt) || 0);
export const levelLocked = c => lockOn() && isPlayer() && !levelAllowed(c);

function itemCharges(c) {
  const list = (c.magicItems || []).filter(m => m.charges?.max > 0);
  return list.map(m => {
    const ch = m.charges, max = Number(ch.max), left = chargeLeft(c, m), locked = m.needsAttune && !m.attuned;
    const dots = max <= 12
      ? `<div class="uses">${Array.from({ length: max }, (_, n) => `<button type="button" class="use ${n < left ? 'on' : ''}" data-act="chg" data-cid="${esc(m.cid)}" data-n="${n}" aria-label="Charge ${n + 1}" ${locked ? 'disabled' : ''}></button>`).join('')}</div>`
      : `<span class="chgnum"><button class="btn small" type="button" data-act="chg1" data-cid="${esc(m.cid)}" ${locked || !left ? 'disabled' : ''}>Use 1</button> <b>${left}</b> of ${max}</span>`;
    const back = ch.rec === 'None' ? "Doesn't come back" : `${ch.regain === 'all' ? (max === 1 ? 'Comes back' : 'All come back') : `Regains ${esc(ch.regain)}`} ${ch.rec === 'Dawn' ? 'at dawn' : `on a ${esc(ch.rec.toLowerCase())}`}`;
    const pend = c.chargeReq?.[m.cid];
    return `<div class="lim chg${locked ? ' locked' : ''}">
      <span class="chgname"><b>${esc(m.name)}</b><small>${max === 1 && ch.regain === 'all' ? 'Once a day' : `${max} charges`} · ${back}${locked ? ' · <b>Attune to use</b>' : ''}</small></span>
      ${dots}
      ${!left && ch.last ? `<p class="chglast">${esc(ch.last)} ${pend ? '<span class="hint">Sent to your DM.</span>' : `<button class="linkbtn" type="button" data-act="chgdead" data-cid="${esc(m.cid)}">It was destroyed</button>`}</p>` : ''}
    </div>`;
  }).join('');
}

function limited(c) {
  const rec = [['Short rest', 'Short rest'], ['Long rest', 'Long rest'], ['Dawn', 'Dawn'], ['Other', 'Other']];
  const rows = (c.limited || []).map((f, i) => {
    const total = Math.max(0, Number(f.total) || 0), left = Math.max(0, Math.min(total, Number(f.left) || 0));
    const dots = total && total <= 12
      ? `<div class="uses">${Array.from({ length: total }, (_, n) => `<button type="button" class="use ${n < left ? 'on' : ''}" data-act="use" data-i="${i}" data-n="${n}" aria-label="Use ${n + 1}"></button>`).join('')}</div>`
      : `<input class="f n" data-k="limited.${i}.left" data-type="num" inputmode="numeric" value="${esc(f.left)}" aria-label="Uses left">`;
    return `<div class="lim">
      <input class="f" data-k="limited.${i}.name" value="${esc(f.name)}" placeholder="Feature" autocomplete="off" aria-label="Feature name">
      <select class="f" data-k="limited.${i}.rec" aria-label="Recovers on">${rec.map(([v, l]) => `<option ${f.rec === v ? 'selected' : ''}>${l}</option>`).join('')}</select>
      <label class="mini">Total <input class="f n" data-k="limited.${i}.total" data-type="num" inputmode="numeric" value="${esc(f.total)}" data-rerender></label>
      ${dots}
      <button class="x" type="button" data-act="rowdel" data-list="limited" data-i="${i}" aria-label="Remove">×</button>
    </div>`;
  }).join('');
  const items = itemCharges(c);
  return panel('Limited features', `${items}<div data-list="limited">${rows || (items ? '' : '<p class="empty">Rage, Ki, Channel Divinity, Bardic Inspiration…</p>')}</div>
    <button class="linkbtn" type="button" data-act="rowadd" data-list="limited">Add a limited feature</button>
    <div class="abdc">
      <label class="hf"><span class="lbl">Ability save DC for</span>${txt(c, 'abilityDc.label', 'Ki, maneuvers…')}</label>
      <label class="hf"><span class="lbl">Ability</span>${sel(c, 'abilityDc.abil', ABIL_OPTS, 'data-rerender')}</label>
      <div class="stat"><span class="lbl">DC</span><b>${calc('abdc')}</b></div>
    </div>`);
}

function featureList(c, path, title, opts = {}) {
  const list = getPath(c, path) || [];
  if (isPlayer() && opts.locked) {
    // players read these; only the DM adds or changes them
    const rows = list.map(f => `
    <details class="feat ${f.rule ? 'rule' : ''}">
      <summary><span>${esc(f.name) || 'Untitled'}</span>${f.src ? `<small class="src">${esc(f.src)}</small>` : ''}</summary>
      ${f.text ? `<div class="ftext">${fmt(T.fillTokens(c, f.text))}</div>` : ''}${featTables(c, f)}
    </details>`).join('');
    return panel(title, (opts.top || '') + (rows || `<p class="empty">${esc(opts.emptyPlayer || 'None yet.')}</p>`), opts.cls || '');
  }
  const rows = list.map((f, i) => `
    <details class="feat ${f.rule ? 'rule' : ''}" ${f._new ? 'open' : ''}>
      <summary><span>${esc(f.name) || 'Untitled'}</span>${f.src ? `<small class="src">${esc(f.src)}</small>` : ''}</summary>
      ${f.text ? `<div class="ftext">${fmt(T.fillTokens(c, f.text))}</div>` : ''}${featTables(c, f)}
      <div class="featedit">
        <input class="f" data-k="${path}.${i}.name" value="${esc(f.name)}" placeholder="Name" autocomplete="off" aria-label="Name">
        ${opts.src ? `<input class="f" data-k="${path}.${i}.src" value="${esc(f.src)}" placeholder="Where it came from (Background, Level 4…)" autocomplete="off" aria-label="Source">` : ''}
        <textarea class="f" data-k="${path}.${i}.text" rows="4" placeholder="Full text" aria-label="Text">${esc(f.text)}</textarea>
        <div class="remedit">
          <label class="hf"><span class="lbl">Remind me during</span><select class="f" data-k="${path}.${i}.remind.on" data-rerender>${REMIND_ON.map(([v, l]) => `<option value="${v}" ${(f.remind?.on || '') === v ? 'selected' : ''}>${l}</option>`).join('')}</select></label>
          ${f.remind?.on ? `<label class="hf"><span class="lbl">Reminder text <small>({cha}, {prof} and the like fill in your numbers)</small></span><input class="f" data-k="${path}.${i}.remind.text" value="${esc(f.remind.text || '')}" placeholder="${esc(f.name)}: +{cha} to saves within 10 ft" autocomplete="off"></label>` : ''}
        </div>
        <button class="linkbtn danger" type="button" data-act="rowdel" data-list="${path}" data-i="${i}">Remove</button>
      </div>
    </details>`).join('');
  return panel(title, `${opts.top || ''}<div data-list="${path}">${rows || `<p class="empty">${opts.empty || 'Nothing yet.'}</p>`}</div>
    <button class="linkbtn" type="button" data-act="rowadd" data-list="${path}">Add ${opts.one || 'one'}</button>`, opts.cls || '');
}

function defenses(c) {
  const groups = R.DEFENSE_KINDS.map(([k, n]) => {
    const items = (c.defenses || []).map((d, i) => [d, i]).filter(([d]) => d.kind === k);
    return `<div class="dgroup"><span class="lbl">${n}</span>${items.length ? items.map(([d, i]) => isPlayer() && d.auto ? `
      <div class="srow rorow"><span>${esc(d.what)}</span><small>${esc(d.src || '')}</small></div>` : `
      <div class="srow"><input class="f" data-k="defenses.${i}.what" value="${esc(d.what)}" placeholder="${k === 'cond' ? 'Poisoned' : 'Fire'}" aria-label="${n}" autocomplete="off">
      <input class="f" data-k="defenses.${i}.src" value="${esc(d.src)}" placeholder="From (Tiefling, ring…)" aria-label="Source" autocomplete="off">
      <button class="x" type="button" data-act="rowdel" data-list="defenses" data-i="${i}" aria-label="Remove">×</button></div>`).join('') : '<p class="empty">None</p>'}
      <button class="linkbtn" type="button" data-act="defadd" data-kind="${k}">Add</button></div>`;
  }).join('');
  return panel('Defenses', `<div data-list="defenses" class="defs">${groups}</div>`);
}

// The fight, as the DM's combat tracker (Bestiary) sees it: whose turn it is, and this character's turn buttons.
// It arrives two ways: instantly over the live link, and a few seconds later in the sheet file on Drive.
// Whichever is newer wins. A tap goes to the tracker, which checks it's allowed and moves the fight on.
const liveViews = new Map();
export function setLiveView(id, v) { if (v) liveViews.set(id, v); else liveViews.delete(id); }
export function combatView(c) {
  const a = c.combat, b = liveViews.get(c.id);
  return b && (!a || (b.t || 0) >= (a.t || 0)) ? b : a;
}
export function refreshCombatBar(root, c) {
  const slot = root.querySelector(`.cbslot[data-cb="${CSS.escape(c.id)}"]`);
  if (slot) slot.innerHTML = combatBarInner(c);
}
// Ask the combat tracker: straight over the live link, and in the sheet file as a backup (the tracker uses whichever
// reaches it first and ignores the other, since both carry the same id)
function combatRequest(c, kind, target = '') {
  const v = combatView(c);
  c.combatReq = { id: uid(), kind, round: v?.round || 0, at: Date.now(), ...(target ? { target: String(target) } : {}) };
  stamp(c, 'combatReq'); ctx.save(c); ctx.rerender();
  if (c.liveKey) ctx.liveSend?.(c.liveKey, c.combatReq);
  ctx.syncSoon?.();
}
const combatBar = c => `<div class="cbslot" data-cb="${esc(c.id)}">${combatBarInner(c)}</div>`;
function combatBarInner(c) {
  const v = combatView(c);
  if (!v?.on) return '';
  const waiting = c.combatReq?.id && c.combatReq.id !== v.done && Date.now() - (c.combatReq.at || 0) < 60000;
  const status = v.mine ? 'Your turn' : v.picks ? 'You pick who goes next' : v.acted ? "You've acted this round"
    : v.current ? `${esc(v.current)} is acting` : 'Waiting for the next turn';
  const b = (k, label, cls = '') => `<button class="btn small ${cls}" type="button" data-act="cbt" data-k="${k}"${waiting ? ' disabled' : ''}>${label}</button>`;
  const btns = [
    v.mine ? b('end', 'End my turn', 'primary') : '',
    v.start ? b('start', 'Start my turn', 'primary') : '',
    v.point && (c.ip || 'ready') === 'ready' ? b('point', 'Interrupt (use my point)') : '',
    v.free ? b('free', 'Interrupt (free, I was hurt)') : '',
  ].join('');
  // Picking who goes next (when the DM's Table Rules allow it): everyone who hasn't acted yet
  const choose = v.picks && Array.isArray(v.choices) && v.choices.length && !v.pend
    ? `<div class="cbpick"><span class="lbl">Who goes next?</span><span class="cbbtns">${v.choices.map(x => `<button class="btn small" type="button" data-act="cbt" data-k="pick" data-t="${esc(x.k)}"${waiting ? ' disabled' : ''}>${esc(x.n)}</button>`).join('')}</span></div>` : '';
  const pend = v.pend ? `<small class="cbpend"><b>${esc(v.pend.n)}</b> goes next${v.pend.by ? ` (${esc(v.pend.by)}'s pick)` : ''}, unless your DM steps in.</small>` : '';
  return `<div class="combatbar${v.mine ? ' mine' : ''}" role="status"><span class="cbround">Round ${esc(v.round)}</span><b>${status}</b>
    ${btns ? `<span class="cbbtns">${btns}</span>` : ''}${waiting ? '<small class="cbwait">Sent to your DM…</small>' : ''}${choose}${pend}</div>`;
}

// What the DM's apps send to this sheet: conditions from the Bestiary's combat tracker, Session Notes (deaths,
// Favor of Fate, diseases, survival) and boons
function dmPanel(c) {
  const sn = c.sn, boons = c.boons || [], conds = (c.conditions || []).filter(x => x?.name), fx = R.activeFx(c);
  if (!sn && !boons.length && !conds.length && !fx.length) return '<div class="dmempty"></div>';
  // what items, diseases and boons are doing to the numbers right now, by source
  const bySrc = new Map();
  for (const e of fx) { if (!bySrc.has(e.src)) bySrc.set(e.src, []); bySrc.get(e.src).push(e.txt || ''); }
  const fxList = [...bySrc].map(([src, lines]) => `<div class="fxrow"><b>${esc(src)}</b><span>${lines.filter(Boolean).map(esc).join('; ')}</span></div>`).join('');
  const STAGE = n => ['', 'Fine', 'Fine', 'Fine', 'Hindered', 'Exhausting', 'Exhausting', 'Critical'][Math.max(0, Math.min(7, Number(n) || 0))] || '';
  const surv = sn?.survival ? `<div class="survrow">${['hunger', 'thirst', 'fatigue'].map(k => `<span><small>${k[0].toUpperCase() + k.slice(1)}</small><b>${esc(sn.survival[k])}</b></span>`).join('')}</div>` : '';
  // Only what's affecting the character right now: no stages to come, no DC, no save tally
  const dis = (sn?.diseases || []).map(d => `<details class="dis" open><summary><b>${esc(d.name)}</b>${d.state === 'declining' ? '<small>getting better</small>' : ''}</summary>
    ${(d.effects || []).length ? `<ul>${d.effects.map(e => `<li>${esc(e)}</li>`).join('')}</ul>` : '<p class="hint">No symptoms yet.</p>'}</details>`).join('');
  const cnd = conds.map(x => `<details class="dis cond"><summary><b>${esc(x.name)}</b>${x.note ? `<small>${esc(x.note)}</small>` : ''}</summary>${x.text ? fmt(x.text) : ''}</details>`).join('');
  const bn = boons.map(b => `<details class="dis boon"><summary><b>${esc(b.name)}</b>${b.dawnTemp ? `<small>${b.dawnTemp} temp HP at dawn</small>` : ''}</summary>${fmt(b.text)}</details>`).join('');
  return panel('From your DM', `
    ${fxList ? `<span class="lbl">Effects on your numbers (already applied)</span><div class="fxlist">${fxList}</div>` : ''}
    ${cnd ? `<span class="lbl">Conditions</span>${cnd}` : ''}
    ${sn ? `<div class="dmrow"><span class="lbl">Favor of Fate</span><b class="${sn.favorSpent ? 'spent' : 'fresh'}">${sn.favorSpent ? 'Spent' : 'Available'}</b>
      <span class="lbl">Deaths</span><b>${esc(sn.deaths)}</b></div>` : ''}
    ${bn ? `<span class="lbl">Boons</span>${bn}` : ''}
    ${dis ? `<span class="lbl">Diseases</span>${dis}` : ''}
    ${surv ? `<span class="lbl">Survival</span>${surv}` : ''}`, 'dmpanel');
}

// The class table's current values for this character ("Rogue 5: Sneak Attack 3d6"), one line per class
function classTableStrip(c) {
  const vals = T.valuesFor(c).filter(v => v.sheet);
  if (!vals.length) return '';
  const by = new Map();
  for (const v of vals) { const k = `${v.cls} ${v.level}`; if (!by.has(k)) by.set(k, []); by.get(k).push(v); }
  return `<div class="ctstrip">${[...by.entries()].map(([k, vs]) => `<div class="ctline">${by.size > 1 ? `<span class="ctcls">${esc(k)}</span>` : ''}${vs.map(v => `<span class="ctval"><small>${esc(v.name)}</small><b>${esc(v.value || '—')}</b></span>`).join('')}</div>`).join('')}</div>`;
}

// Class options (Invocations, Metamagic, Fighting Styles…): picked from the DM's Library, never typed in
function optionsPanel(c) {
  const groups = O.groupsFor(c);
  if (!groups.length) return '<div class="dmempty"></div>';
  return panel('Class options', groups.map(g => `
    <div class="optgroup">
      <div class="lh"><span class="lbl">${esc(g.group)}</span><span class="count ${g.chosen.length > g.count ? 'over' : ''}">${g.chosen.length} of ${g.count}</span></div>
      ${g.chosen.map(o => `<details class="feat"><summary><span>${esc(o.name)}</span><button class="x" type="button" data-act="optdel" data-id="${esc(o.id)}" aria-label="Remove ${esc(o.name)}">×</button></summary>
        ${o.prereq ? `<p class="hint">Prerequisite: ${esc(o.prereq)}</p>` : ''}<div class="ftext">${fmt(T.fillTokens(c, o.desc))}</div>
        ${(o.features || []).filter(f => (f.name || f.text) && O.ownerLevel(c, o) >= (Number(f.lvl) || 0)).sort((a, b) => (Number(a.lvl) || 0) - (Number(b.lvl) || 0)).map(f => `<div class="optfeat"><b>${esc(f.name || '')}</b>${f.lvl ? ` <span class="hint">level ${esc(f.lvl)}</span>` : ''}<div class="ftext">${fmt(T.fillTokens(c, f.text || ''))}</div></div>`).join('')}
        ${o.note ? `<aside class="rulenote"><b>Table Rules</b>${fmt(o.note)}</aside>` : ''}</details>`).join('')}
      ${g.chosen.length < g.count ? `<button class="linkbtn" type="button" data-act="optpick" data-group="${esc(g.group)}">Choose ${g.count - g.chosen.length === 1 ? 'one' : g.count - g.chosen.length} from the Library</button>` : ''}
    </div>`).join(''), 'optpanel');
}

// Pick-one class features (Favored Enemy or Favored Foe…): read each, then choose. Players choose once; the DM can change it.
function featChoiceHtml(c) {
  const gs = featChoices(c);
  if (!gs.length) return '';
  return gs.map(g => g.pick
    ? (isPlayer() ? '' : `<p class="featchosen hint">${esc(g.label)}: <b>${esc(g.pick)}</b> <button class="linkbtn" type="button" data-act="featpick" data-key="${esc(g.key)}">Change</button></p>`)
    : `<div class="featchoice"><div class="lh"><span class="lbl">Choose one: ${esc(g.label)}</span><small class="src">${esc(g.src)} ${g.lvl}</small></div>
      ${g.alts.map(f => `<details class="feat"><summary><span>${esc(f.name)}</span></summary>
        ${f.text ? `<div class="ftext">${fmt(T.fillTokens(c, f.text))}</div>` : ''}
        <button class="btn sm pri" type="button" data-act="featpick" data-key="${esc(g.key)}" data-name="${esc(f.name)}">Choose ${esc(f.name)}</button></details>`).join('')}
    </div>`).join('');
}

// Extra tables from the Library (random rolls, by level, plain): inside their feature, or in the Tables section
const lastRoll = {};
const tblHtml = (c, x) => T.extraTableHtml(x.t, esc, { lvl: x.lvl, roll: lastRoll[x.t.id], rollable: true, fill: s => T.fillAll(c, s) });
const featTables = (c, f) => T.tablesForFeature(c, f).map(x => tblHtml(c, x)).join('');
function tablesPanel(c) {
  const list = T.looseTables(c);
  if (!list.length) return '<div class="dmempty"></div>';
  return panel('Tables', list.map(x => `<details class="feat" ${lastRoll[x.t.id] ? 'open' : ''}><summary><span>${esc(x.t.title || 'Table')}</span><small class="src">${esc(x.e.name)}</small></summary>${tblHtml(c, x)}</details>`).join(''), 'tblpanel');
}

// Artificer infusions: what's infused, in what, and who has it
// Infused items this character holds (theirs or another artificer's), shown with their magic items
function infusedBlock(c) {
  const items = INF.heldHere(c);
  if (!items.length) return '';
  return `<div class="miblock"><span class="lbl">Infused items</span>${items.map(m => `<details class="mi"><summary><b>${esc(m.name)}</b>${m.attuned ? '<span class="attb">Attuned</span>' : ''}${m.by ? `<small class="src">from ${esc(m.by)}</small>` : ''}</summary>
    <p class="sub">${esc([m.type, m.attune, m.by ? `infused by ${m.by}` : ''].filter(Boolean).join(' · '))}</p>${fmt(m.desc)}${m.extra ? fmt(m.extra) : ''}
    ${m.attune ? `<button class="btn small" type="button" data-act="infatt" data-key="${esc(m.key)}">${m.attuned ? 'End attunement' : 'Attune'}</button>` : ''}</details>`).join('')}</div>`;
}
function infusionsPanel(c) {
  const known = INF.known(c), list = c.infused || [];
  if (!known.length && !list.length) return '<div class="dmempty"></div>';
  const max = INF.limit(c);
  return panel('Infusions', `
    <div class="lh"><span class="lbl">Infused items</span><span class="count ${max != null && list.length > max ? 'over' : ''}">${list.length}${max != null ? ` of ${max}` : ''}</span></div>
    ${list.map(i => { const v = INF.view(i); return `<details class="feat"><summary><span>${esc(v.name)}</span><small class="src">${esc(INF.holderName(c, i.holder))}</small>
        <button class="x" type="button" data-act="infend" data-id="${esc(i.id)}" aria-label="End the infusion on ${esc(v.name)}">×</button></summary>
      <p class="hint">${esc(i.name)}${v.attune ? ` · ${esc(v.attune)}` : ''}</p><div class="ftext">${fmt(v.desc)}</div>${v.extra ? `<div class="ftext">${fmt(v.extra)}</div>` : ''}</details>`; }).join('') || '<p class="empty">Nothing infused right now.</p>'}
    ${known.length ? '<button class="linkbtn" type="button" data-act="infnew">Infuse an item</button>' : ''}
    <p class="hint">${known.length} infusion${known.length === 1 ? '' : 's'} known. Change them on a long rest.</p>`, 'infpanel');
}

// Sections of the main sheet a player can move around (Arrange). Ability scores and the header stay put.
export const SECTION_NAMES = {
  pair: 'Inspiration and proficiency', saves: 'Saving throws', skills: 'Skills', passive: 'Passive Perception', profs: 'Proficiencies', langs: 'Languages',
  combat: 'Combat', dm: 'From your DM', attacks: 'Attacks and spellcasting', equipment: 'Equipment',
  limited: 'Limited features', bgfeat: 'Background feature', racial: 'Racial traits', classfeat: 'Class features', options: 'Class options', infusions: 'Infusions', tables: 'Tables', feats: 'Feats', defenses: 'Defenses',
};
export const DEFAULT_LAYOUT = { A: ['pair', 'saves', 'skills', 'passive', 'profs', 'langs'], B: ['combat', 'dm', 'attacks', 'equipment'], C: ['limited', 'bgfeat', 'racial', 'classfeat', 'options', 'infusions', 'tables', 'feats', 'defenses'] };
export const isSmall = () => matchMedia('(max-width: 700px)').matches;
// The character's saved arrangement for this screen size, with any new or missing sections filled back in
export function layoutFor(c) {
  const all = Object.keys(SECTION_NAMES);
  if (isSmall()) {
    const list = (c.layout?.small || []).filter(k => all.includes(k));
    const def = [...DEFAULT_LAYOUT.A, ...DEFAULT_LAYOUT.B, ...DEFAULT_LAYOUT.C];
    for (const k of def) if (!list.includes(k)) list.splice(def.indexOf(k), 0, k);
    return { small: [...new Set(list)] };
  }
  const big = c.layout?.big || {};
  const out = { A: [], B: [], C: [] }, seen = new Set();
  for (const col of ['A', 'B', 'C']) for (const k of big[col] || []) if (all.includes(k) && !seen.has(k)) { out[col].push(k); seen.add(k); }
  for (const col of ['A', 'B', 'C']) for (const k of DEFAULT_LAYOUT[col]) if (!seen.has(k)) { out[col].push(k); seen.add(k); }
  return out;
}

function sectionHtml(c) {
  const ss = savesSkills(c);
  return {
    ...ss, combat: combat(c), dm: dmPanel(c), attacks: attacks(c), equipment: equipment(c), limited: limited(c),
    bgfeat: (() => {
      // a background variant (Myriad Operative of the Clasp Member): what it is, under the feature
      const v = c.bgVariant ? (L.get(c.bgId)?.variants || []).find(x => x.name === c.bgVariant) : null;
      const vbox = (v ? `<details class="feat"><summary><span>${esc(v.name)}</span> <i class="tag">variant</i></summary><div class="ftext">${v.desc ? fmt(v.desc) : '<span class="hint">A variant of this background.</span>'}</div></details>` : '')
        // a background that gives more than one feature (the Whitestone Rifle Corps)
        + (L.get(c.bgId)?.moreFeatures || []).filter(f => f.name || f.text).map(f => `<details class="feat"><summary><span>${esc(f.name || 'Feature')}</span></summary><div class="ftext">${fmt(T.fillTokens(c, f.text || ''))}</div></details>`).join('');
      return isPlayer()
        ? panel('Background feature', (c.bgFeature?.name || c.bgFeature?.text ? `<details class="feat"><summary><span>${esc(c.bgFeature.name || 'Feature')}</span></summary><div class="ftext">${fmt(c.bgFeature.text)}</div></details>` : (v ? '' : '<p class="empty">None yet.</p>')) + vbox)
        : panel('Background feature', `${txt(c, 'bgFeature.name', 'Feature name')}${area(c, 'bgFeature.text', 'Full text', 3)}${vbox}`);
    })(),
    racial: featureList(c, 'racial', R.F.is2024() ? 'Species traits' : 'Racial traits', { one: 'a trait', empty: 'Darkvision, ancestry traits…', locked: true }),
    classfeat: featureList(c, 'classFeat', 'Class features', { one: 'a feature', locked: true, top: featChoiceHtml(c) + classTableStrip(c) }),
    options: optionsPanel(c),
    infusions: infusionsPanel(c),
    tables: tablesPanel(c),
    feats: featureList(c, 'feats', 'Feats', { one: 'a feat', src: true, empty: 'Your background feat goes here.', locked: true }),
    defenses: defenses(c),
  };
}
const arrangeBar = (k, col) => `<div class="arrbar"><button type="button" class="handle" data-drag="${k}" aria-label="Drag ${esc(SECTION_NAMES[k])}">⠿</button><span>${esc(SECTION_NAMES[k])}</span>
  <button type="button" data-arr="up" data-sec="${k}" aria-label="Move up">↑</button><button type="button" data-arr="down" data-sec="${k}" aria-label="Move down">↓</button>
  ${col ? `<button type="button" data-arr="left" data-sec="${k}" aria-label="Move to the column on the left" ${col === 'A' ? 'disabled' : ''}>←</button><button type="button" data-arr="right" data-sec="${k}" aria-label="Move to the column on the right" ${col === 'C' ? 'disabled' : ''}>→</button>` : ''}</div>`;
const wrap = (k, html, col) => `<div class="sec" data-sec="${k}">${ctx.arranging ? arrangeBar(k, col) : ''}${html}</div>`;

function pageSheet(c) {
  const H = sectionHtml(c), lay = layoutFor(c);
  const bar = ctx.arranging ? `<div class="arrangehint"><b>Arrange</b> Drag ⠿ or use the arrows to move sections. ${isSmall() ? 'This order is for phones.' : 'This layout is for tablets and computers; phones keep their own order.'}
    <button class="btn small" type="button" data-arr="reset">Reset layout</button><button class="btn small primary" type="button" data-arr="done">Done</button></div>` : '';
  if (lay.small) return `${header(c)}${bar}<div class="cols arrangeable" data-arrange="small"><div class="col colA">${abilities(c)}</div><div class="col" data-col="S">${lay.small.map(k => wrap(k, H[k])).join('')}</div></div>`;
  return `${header(c)}${bar}
  <div class="cols arrangeable">
    <div class="col colA">${abilities(c)}<div class="stack" data-col="A">${lay.A.map(k => wrap(k, H[k], 'A')).join('')}</div></div>
    <div class="col colB" data-col="B">${lay.B.map(k => wrap(k, H[k], 'B')).join('')}</div>
    <div class="col colC" data-col="C">${lay.C.map(k => wrap(k, H[k], 'C')).join('')}</div>
  </div>`;
}

// Save the order the sections are in on screen right now
function readLayout(root, c) {
  c.layout = c.layout || {};
  if (isSmall()) c.layout.small = [...root.querySelectorAll('[data-col="S"] > .sec')].map(e => e.dataset.sec);
  else {
    const big = {};
    for (const col of ['A', 'B', 'C']) big[col] = [...root.querySelectorAll(`[data-col="${col}"] > .sec`)].map(e => e.dataset.sec);
    c.layout.big = big;
  }
  stamp(c, 'layout');
  ctx.save(c);
}
function arrangeClick(b, c, root) {
  const how = b.dataset.arr;
  if (how === 'done') { ctx.arranging = false; return ctx.rerender(); }
  if (how === 'reset') {
    if (!confirm(`Put every section back where it started${isSmall() ? ' on phones' : ''}?`)) return;
    c.layout = c.layout || {};
    if (isSmall()) delete c.layout.small; else delete c.layout.big;
    stamp(c, 'layout'); ctx.save(c); return ctx.rerender();
  }
  const el = root.querySelector(`.sec[data-sec="${b.dataset.sec}"]`); if (!el) return;
  const colEl = el.parentElement;
  if (how === 'up' && el.previousElementSibling) colEl.insertBefore(el, el.previousElementSibling);
  else if (how === 'down' && el.nextElementSibling) colEl.insertBefore(el.nextElementSibling, el);
  else if (how === 'left' || how === 'right') {
    const order = ['A', 'B', 'C'], i = order.indexOf(colEl.dataset.col) + (how === 'left' ? -1 : 1);
    const dest = root.querySelector(`[data-col="${order[i]}"]`); if (!dest) return;
    dest.append(el);
  } else return;
  readLayout(root, c);
  ctx.rerender();
  root.querySelector(`.sec[data-sec="${b.dataset.sec}"]`)?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
}
// Dragging by the handle: works with a finger, a pen or a mouse
function startDrag(e, c, root) {
  const handle = e.target.closest('[data-drag]'); if (!handle) return;
  e.preventDefault();
  const el = handle.closest('.sec'); const r = el.getBoundingClientRect();
  const ghost = el.cloneNode(true); ghost.classList.add('dragghost');
  Object.assign(ghost.style, { width: `${r.width}px`, left: `${r.left}px`, top: `${r.top}px` });
  document.body.append(ghost);
  el.classList.add('dragging');
  const dy = e.clientY - r.top, dx = e.clientX - r.left;
  const scroller = root.closest('.sheet') || document.scrollingElement;
  let raf = 0, lastY = e.clientY;
  const move = ev => {
    ghost.style.top = `${ev.clientY - dy}px`; ghost.style.left = `${ev.clientX - dx}px`;
    lastY = ev.clientY;
    ghost.style.display = 'none';
    const under = document.elementFromPoint(ev.clientX, ev.clientY);
    ghost.style.display = '';
    const col = under?.closest('[data-col]'); if (!col || !root.contains(col)) return;
    const sibs = [...col.querySelectorAll(':scope > .sec')].filter(x => x !== el);
    const after = sibs.find(x => { const b = x.getBoundingClientRect(); return ev.clientY < b.top + b.height / 2; });
    if (after) col.insertBefore(el, after); else col.append(el);
  };
  // scroll the sheet when dragging near the top or bottom edge
  const tick = () => {
    const h = innerHeight;
    if (lastY < 90) scroller.scrollTop -= 14; else if (lastY > h - 70) scroller.scrollTop += 14;
    raf = requestAnimationFrame(tick);
  };
  raf = requestAnimationFrame(tick);
  const up = () => {
    cancelAnimationFrame(raf);
    removeEventListener('pointermove', move); removeEventListener('pointerup', up); removeEventListener('pointercancel', up);
    ghost.remove(); el.classList.remove('dragging');
    readLayout(root, c); ctx.rerender();
  };
  addEventListener('pointermove', move); addEventListener('pointerup', up); addEventListener('pointercancel', up);
}

/* ---------- page: spells ---------- */
function pageSpells(c) {
  const mode = L.tableSettings().spellMode;
  const info = M.casterInfo(c), m = M.ensureMagic(c);
  const filter = ctx.spellFilter || 'mine';
  const casters = (c.classes || []).map(k => ({ k, cls: L.get(k.clsId), sub: L.get(k.subId) }))
    .map(x => ({ ...x, abil: x.sub?.spellAbil || x.cls?.spellAbil })).filter(x => x.abil);
  const ABN = Object.fromEntries(R.ABILS);
  // A Wizard keeps a spellbook: the Wizard list → their spellbook → what's prepared today
  const wizRow = (c.classes || []).find(k => /^wizard$/i.test(L.get(k.clsId)?.name || k.name || ''));
  // on the Wizard's list (even when another class has it too)
  const wizSpell = s => !!wizRow && Number(s.level) > 0 && M.onList(wizRow, s);
  // the other spellcasting class that has it too (a Cleric/Wizard's Detect Magic), if any
  const otherRow = s => (c.classes || []).find(k => k !== wizRow && L.get(k.clsId)?.caster && M.onList(k, s));
  const prepAs = id => c.prepAs?.[id] || '';
  const asWizard = s => mine.has(s.id) && (prepAs(s.id) ? prepAs(s.id) === wizRow?.clsId : !otherRow(s));
  if (wizRow && !Array.isArray(c.spellbook)) { // the first time: what they'd marked becomes their spellbook
    c.spellbook = (c.mySpells || []).filter(id => { const s = L.get(id); return s && wizSpell(s); });
    stamp(c, 'spellbook'); ctx.save(c);
  }
  const book = new Set(c.spellbook || []);
  // How many cantrips and spells each class gets (from its level table), and how many they have now
  const valsOf = x => T.valuesFor(c).filter(v => v.cls === (x.k.name || x.cls.name));
  const counts = x => {
    const vals = valsOf(x), col = n => { const v = vals.find(y => y.name.toLowerCase() === n)?.value; return v === '' || v == null || v === '—' ? null : Number(v); };
    const lvl = Number(x.k.level) || 0, type = x.sub?.caster || x.cls?.caster || '';
    const marked = (c.mySpells || []).map(id => L.get(id)).filter(s => s && !M.alwaysPrepared(c, s) && M.spellClass(c, s)?.k === x.k);
    // spells from other lists the DM marked as counting (a Bard's Magical Secrets): toward the first class that knows its spells
    const firstKnown = casters.find(y => valsOf(y).some(v => v.name.toLowerCase() === 'spells known' && v.value !== '' && v.value !== '—'));
    const counted = firstKnown?.k === x.k ? (c.otherCounts || []).map(id => L.get(id)).filter(s => s && Number(s.level) > 0 && (c.otherSpells || []).includes(s.id) && M.spellClass(c, s)?.k !== x.k) : [];
    const parts = [];
    const cant = col('cantrips known');
    if (cant != null) parts.push(`Cantrips <b>${marked.filter(s => !Number(s.level)).length}</b> of ${cant}`);
    const known = col('spells known');
    const lv = marked.filter(s => Number(s.level) > 0).length + counted.length;
    if (known != null) parts.push(`Spells known <b>${lv}</b> of ${known}`);
    else {
      const base = type === 'full' ? lvl : type === 'artificer' ? Math.ceil(lvl / 2) : type === 'half' ? (lvl >= 2 ? Math.floor(lvl / 2) : 0) : 0;
      if (base) parts.push(`Prepared <b>${lv}</b> of ${Math.max(1, R.amod(c, x.abil) + base)}`);
    }
    if (x.k === wizRow) parts.push(`Spellbook <b>${book.size}</b> spell${book.size === 1 ? '' : 's'}`);
    return parts.length ? `<div class="castcount">${parts.map(p => `<span>${p}</span>`).join('')}</div>` : '';
  };
  const statLine = casters.map(x => `<div class="castline"><b>${esc(x.cls.name)}</b><span>${ABN[x.abil]}</span><span>Save DC <b>${R.saveDc(c, x.abil)}</b></span><span>Attack <b>${R.sign(R.spellAttack(c, x.abil))}</b></span></div>${counts(x)}`).join('')
    || '<p class="empty">Pick a spellcasting class on the Sheet page and its spells show up here.</p>';

  let resource = '';
  if (mode === 'points' && info.points) {
    const { max, left } = M.pointsLeft(c);
    const strain = [5, 6].filter(l => l <= info.maxLevel).map(l => {
      const used = Number(m.strain[l]) || 0;
      return `<span class="strain ${used >= M.FREE_STRAIN ? 'out' : ''}">Level ${l}: ${Math.max(0, M.FREE_STRAIN - used)} of ${M.FREE_STRAIN} casts before the strain save</span>`;
    }).join('');
    resource = `<div class="spts">
      <div class="sptnum"><span class="lbl">Spell points</span><b>${left}</b><small>of ${max}</small></div>
      <div class="sptbar"><i style="width:${max ? (left / max) * 100 : 0}%"></i></div>
      <div class="row"><button class="btn small" type="button" data-act="sp" data-d="-1" aria-label="Spend 1 point">−1</button><button class="btn small" type="button" data-act="sp" data-d="1" aria-label="Get 1 point back">+1</button>
      <label class="mini">Max override <input class="f n" data-k="magic.maxOverride" data-type="num" inputmode="numeric" value="${esc(m.maxOverride ?? '')}" placeholder="${info.points}" data-rerender></label></div>
      ${strain ? `<div class="strains">${strain}<span class="hint">Levels 7 to 9 always need the save. Strain save: DC 10 + spell level; a failure adds exhaustion equal to half the spell level.</span></div>` : ''}
      <p class="hint">Cost by spell level: ${Object.entries(M.COST).filter(([l]) => Number(l) <= info.maxLevel).map(([l, v]) => `${l}: ${v}`).join(' · ')}</p>
    </div>`;
  } else if (mode === 'slots' && info.slots.length) {
    resource = `<div class="slotgrid">${info.slots.map((n, i) => {
      const lvl = i + 1, used = Number(m.slots[lvl]) || 0;
      return `<div class="slotrow"><span class="lbl">Level ${lvl}</span><div class="uses">${Array.from({ length: n }, (_, k) => `<button type="button" class="use ${k < n - used ? 'on' : ''}" data-act="slot" data-l="${lvl}" data-on="${k < n - used ? 1 : 0}" aria-label="Level ${lvl} slot ${k + 1}: ${k < n - used ? 'available, tap to use' : 'used, tap to get back'}"></button>`).join('')}</div></div>`;
    }).join('')}</div>`;
  }
  if (info.pact.slots) {
    resource += `<div class="slotrow pact"><span class="lbl">Pact Magic (level ${info.pact.level} slots, back on a short rest)</span><div class="uses">${Array.from({ length: info.pact.slots }, (_, k) => `<button type="button" class="use ${k < info.pact.slots - m.pact ? 'on' : ''}" data-act="pactslot" data-on="${k < info.pact.slots - m.pact ? 1 : 0}" aria-label="Pact slot ${k + 1}"></button>`).join('')}</div></div>`;
  }

  const mine = new Set(c.mySpells || []);
  const other = (c.otherSpells || []).map(id => L.get(id)).filter(Boolean);
  const avail = [...M.availableSpells(c), ...other.filter(s => !M.availableSpells(c).some(x => x.id === s.id))];
  const maxLvl = M.maxCastLevel(c);
  // a Wizard's spellbook rituals can be cast as rituals without being prepared
  const ritualOnly = s => wizSpell(s) && book.has(s.id) && s.ritual && !asWizard(s) && !mine.has(s.id);
  const view = filter === 'book' && !wizRow ? 'mine' : filter;
  const shown = avail.filter(s => view === 'all' || (view === 'book' ? wizSpell(s) && book.has(s.id) : mine.has(s.id) || M.alwaysPrepared(c, s) || ritualOnly(s)));
  const groups = [];
  for (let l = 0; l <= 9; l++) {
    const list = shown.filter(s => Number(s.level) === l).sort((a, b) => a.name.localeCompare(b.name));
    if (!list.length) continue;
    const head = l === 0 ? 'Cantrips' : `Level ${l}${mode === 'points' ? ` · ${M.COST[l]} points` : ''}`;
    groups.push(`<section class="splvl ${l > maxLvl && l > 0 ? 'beyond' : ''}"><h4>${head}${l > maxLvl && l > 0 ? ' <small>not yet</small>' : ''}</h4>${list.map(s => {
      const always = M.alwaysPrepared(c, s), isMine = mine.has(s.id) || always;
      const isOther = other.some(o => o.id === s.id), wiz = wizSpell(s), inBook = wiz && book.has(s.id), rit = ritualOnly(s);
      const counts = isOther && (c.otherCounts || []).includes(s.id);
      // a Wizard spell on the full list: 📖 copies it into the spellbook (preparing happens in the spellbook)
      const alt = wiz ? otherRow(s) : null, altName = alt ? (L.get(alt.clsId)?.name || alt.name) : '';
      // which class the star prepares it as: the Wizard in the spellbook, the other class on the full list
      const starAs = wiz ? (view === 'book' ? wizRow.clsId : view === 'all' ? alt?.clsId || '' : prepAs(s.id) || (alt ? alt.clsId : wizRow.clsId)) : '';
      const starOn = mine.has(s.id) && (!wiz || !alt || view === 'mine' || (view === 'book' ? asWizard(s) : !asWizard(s)));
      const star = `<button type="button" class="star ${starOn ? 'on' : ''}" data-act="mine" data-id="${s.id}"${starAs ? ` data-as="${esc(starAs)}"` : ''} aria-pressed="${starOn}" aria-label="${starOn ? (wiz ? 'Unprepare' : 'Remove from my spells') : (wiz ? 'Prepare' : 'Add to my spells')}${alt && view !== 'mine' ? ` as a ${esc(view === 'book' ? 'Wizard' : altName)} spell` : ''}: ${esc(s.name)}" title="${alt && view === 'all' ? `Prepare it as a ${esc(altName)} spell` : wiz ? (starOn ? 'Prepared' : 'Prepare it') : ''}">★</button>`;
      const mark = always ? `<span class="always" title="${always === 'known' ? 'Always known (subclass); doesn\'t count against your spells known' : 'Always prepared (subclass)'}">Always</span>`
        : wiz && view === 'all' ? `<span class="marks"><button type="button" class="star book ${inBook ? 'on' : ''}" data-act="book" data-id="${s.id}" aria-pressed="${inBook}" aria-label="${inBook ? 'Take out of' : 'Copy into'} your spellbook: ${esc(s.name)}" title="${inBook ? 'In your spellbook' : 'Copy into your spellbook'}">📖</button>${alt ? star : ''}</span>`
        : star;
      return `<div class="sprow ${isMine ? 'mine' : ''}${rit ? ' ritonly' : ''}">
        ${mark}
        <button type="button" class="spname" data-act="libview" data-id="${s.id}">${esc(s.name)}${s.conc ? ' <i class="tag">C</i>' : ''}${s.ritual ? ' <i class="tag">R</i>' : ''}${isOther ? ` <i class="tag">${counts ? 'other list · counts as known' : 'other list'}</i>` : ''}${rit && view === 'mine' ? ' <i class="tag">ritual only</i>' : ''}${inBook && view === 'all' ? ' <i class="tag">in spellbook</i>' : ''}${casters.length > 1 && isMine && !always && view === 'mine' ? ` <i class="tag">${esc(M.spellClass(c, s)?.cls?.name || '')}</i>` : ''}</button>
        <span class="spmeta">${esc(s.time || '')} · ${esc(s.range || '')}</span>
        ${l > 0 ? `<button class="btn small" type="button" data-act="cast" data-id="${s.id}"${rit ? ' data-ritual="1"' : ''}>Cast</button>` : '<span></span>'}
        ${isOther && !isPlayer() ? `<span class="spother">${l > 0 ? `<button class="btn small ${counts ? 'on' : ''}" type="button" data-act="othercount" data-id="${s.id}" aria-pressed="${counts}" title="Magical Secrets counts toward spells known; racial and feat spells, and Additional Magical Secrets, don't">${counts ? 'Counts as known' : 'Extra'}</button>` : ''}<button class="x" type="button" data-act="otherdel" data-id="${s.id}" aria-label="Remove ${esc(s.name)} from the other lists" title="Remove from this sheet">×</button></span>` : ''}
      </div>`;
    }).join('')}</section>`);
  }
  return `
  <div class="cols spcols">
    <div class="col">
      ${panel('Spellcasting', `${statLine}${resource}<p class="hint">Table Rules: ${mode === 'points' ? 'spell points' : 'spell slots'}. Your DM sets this for the whole table.</p>`)}
      ${isPlayer() ? '' : panel('Spells from other lists', `<p class="hint">Racial spells, feats, Magical Secrets and the like. On each one in the spell list, <b>Extra</b> means it doesn't count toward spells known (racial and feat spells, Additional Magical Secrets); tap it to make it <b>Counts as known</b> (Magical Secrets).</p>
        <div class="row"><input class="f" id="otherSpell" list="dl-allspells" placeholder="Spell name" autocomplete="off" style="flex:1"><button class="btn small" type="button" data-act="otherspell">Add</button></div>
        <datalist id="dl-allspells">${L.all('spell').map(s => `<option value="${esc(s.name)}">${s.level ? `Level ${s.level}` : 'Cantrip'}</option>`).join('')}</datalist>`)}
    </div>
    <div class="col">
      ${panel('Spells', `
        <div class="seg spf" role="group" aria-label="Which spells"><button type="button" data-act="spfilter" data-v="mine" aria-pressed="${view === 'mine'}">My spells</button>${wizRow ? `<button type="button" data-act="spfilter" data-v="book" aria-pressed="${view === 'book'}">Spellbook</button>` : ''}<button type="button" data-act="spfilter" data-v="all" aria-pressed="${view === 'all'}">Everything I can learn</button></div>
        <p class="hint">${view === 'book' ? 'Every spell in your spellbook. Tap ★ to prepare it (after a long rest). Tap a name to read it.'
          : view === 'all' ? (wizRow ? 'Tap 📖 to copy a Wizard spell into your spellbook, then prepare it there. Tap ★ for cantrips and spells from your other classes.' : 'Tap ★ to mark spells you know or have prepared. Tap a name to read it.')
          : wizRow ? 'Your cantrips and prepared spells. Rituals in your spellbook can be cast as rituals without preparing them.' : 'Tap ★ under "Everything I can learn" to add spells you know or have prepared.'}</p>
        ${groups.join('') || `<p class="empty">${view === 'book' ? 'Your spellbook is empty. Copy spells into it from "Everything I can learn" with 📖.' : view === 'mine' ? 'No spells marked yet.' : 'No spells for your classes in the library yet.'}</p>`}`)}
    </div>
  </div>`;
}

/* ---------- page: table rules ---------- */
// The rules your DM shared (from Session Notes). A new or changed one shows Updated until you open it.
export const rulesUnread = c => (c.tableRules || []).filter(r => (c.rulesSeen?.[r.id] || 0) < (r.at || 0)).length;
function pageRules(c) {
  const list = c.tableRules || [], seen = c.rulesSeen || {};
  return `<div class="rulespage">${panel('Table Rules', list.length
    ? `<p class="hint">Your DM's rules for this table. Tap one to read it.</p>${list.map(r => {
      const upd = (seen[r.id] || 0) < (r.at || 0);
      return `<details class="rule${upd ? ' upd' : ''}" data-rule="${esc(r.id)}"><summary><span>${esc(r.title || 'Table rule')}</span>${upd ? '<span class="tag upd">Updated</span>' : ''}</summary><div class="rulebody">${fmtText(r.text)}</div></details>`;
    }).join('')}`
    : '<p class="empty">Your DM hasn\'t shared any table rules yet.</p>')}</div>`;
}

/* ---------- page: notes ---------- */
// A big typing area plus handwritten pages (S Pen, finger or mouse)
function pageNotes(c) {
  const pages = c.inkPages || [];
  return `<div class="notespage">
    ${panel('Notes', `<textarea class="f" data-k="journal" placeholder="Anything you want to remember: names, clues, plans, loot to sell…">${esc(c.journal || '')}</textarea>`)}
    ${panel('Handwritten pages', `<div class="ink-grid">
      ${pages.map((p, i) => `<button type="button" class="ink-thumb" data-act="inkopen" data-id="${esc(p.id)}" aria-label="Open page ${i + 1}"><canvas data-ink="${esc(p.id)}"></canvas><span>Page ${i + 1}</span>${p.updated ? `<small>${esc(new Date(p.updated).toLocaleDateString())}</small>` : ''}</button>`).join('')}
      <button type="button" class="ink-thumb add" data-act="inknew"><span class="plus">+</span><span>New page</span></button>
    </div>`)}
  </div>`;
}
function openInk(c, id) {
  const view = document.querySelector('#inkView');
  const page = (c.inkPages || []).find(p => p.id === id); if (!page || !view) return;
  view.hidden = false; document.body.classList.add('ink-open');
  openInkEditor(view, page, {
    onChange: (strokes, prefs) => {
      const pg = (c.inkPages || []).find(p => p.id === id); if (!pg) return;
      pg.strokes = strokes; pg.lastColor = prefs.color; pg.lastSize = prefs.size; pg.updated = Date.now();
      stamp(c, 'inkPages'); ctx.save(c);
    },
    onClose: () => { view.hidden = true; view.innerHTML = ''; document.body.classList.remove('ink-open'); ctx.rerender(); },
    onDelete: () => {
      if (!confirm('Delete this page? This can\'t be undone.')) return;
      c.inkPages = (c.inkPages || []).filter(p => p.id !== id); stamp(c, 'inkPages'); ctx.save(c);
      view.hidden = true; view.innerHTML = ''; document.body.classList.remove('ink-open'); ctx.rerender();
    },
  });
}

/* ---------- page: character ---------- */
function imgSlot(c, path, label) {
  const src = getPath(c, path);
  return `<div class="imgslot">${src ? `<img src="${src}" alt="${esc(label)}">` : `<span class="empty">${esc(label)}</span>`}
    <div class="row"><label class="btn small"><input type="file" accept="image/*" data-img="${path}" hidden>${src ? 'Replace picture' : 'Add picture'}</label>
    ${src ? `<button class="btn small" type="button" data-act="imgdel" data-p="${path}">Remove</button>` : ''}</div></div>`;
}
function pageCharacter(c) {
  return `
  <header class="sheethead panel">
    <div class="nameblock"><div class="charname static">${esc(c.name) || 'Unnamed character'}</div></div>
    <div class="headgrid six seven">
      ${['gender', 'age', 'height', 'weight', 'eyes', 'skin', 'hair'].map(k => `<label class="hf"><span class="lbl">${k[0].toUpperCase() + k.slice(1)}</span>${txt(c, `desc.${k}`)}</label>`).join('')}
    </div>
  </header>
  <div class="cols three">
    <div class="col">${panel('Character appearance', `${imgSlot(c, 'desc.portrait', 'Portrait')}${area(c, 'desc.appearance', 'What others see', 5)}`)}
      ${panel('Faction', `<label class="hf"><span class="lbl">Name</span>${txt(c, 'faction.name')}</label>${imgSlot(c, 'faction.symbol', 'Symbol')}${area(c, 'faction.notes', 'Rank, contacts, standing', 5)}`)}
      ${featureList(c, 'extraFeat', 'Additional features &amp; traits', { one: 'a feature' })}</div>
    <div class="col">${panel('Backstory', area(c, 'notes', 'Where they come from, who they were, what happened to them', 10))}
      ${panel('Secrets', area(c, 'secrets', 'What no one else knows: a hidden noble, a lost prince, an ancient dragon cursed to live a humanoid life', 5))}
      ${panel('Player goals for the character', area(c, 'goalsPlayer', 'What you, the player, want for this character: moments, growth, how their story could go', 4))}
      ${panel('Character goals', area(c, 'goalsChar', 'What the character wants, in their own eyes', 4))}</div>
    <div class="col">${[
      ['personality', 'Personality traits', 'How they act and come across: habits, quirks, the way they talk'],
      ['ideals', 'Ideals', 'What they believe in and try to live by'],
      ['bonds', 'Bonds', 'The people, places and things they care about most'],
      ['flaws', 'Flaws', 'Weaknesses, vices and fears that could get the better of them'],
      ['enemies', 'Enemies', 'Who wants them stopped, hurt or gone, and why'],
    ].map(([k, n, ph]) => panel(n, area(c, k, ph, 3))).join('')}</div>
  </div>`;
}

/* ---------- page: inventory ---------- */
// Armor and weapons from the equipment list: wear the armor, hold the shield, make an attack for the weapon
// A magic weapon, armor or shield: make its attack, wear it, hold it
const miWorn = (c, m) => m.base === 'Shield' ? c.ac?.shieldFrom === `mi:${m.cid}` && Number(c.ac?.shield) > 0 : c.ac?.armorFrom === `mi:${m.cid}` && c.ac?.mode !== 'unarmored';
const miNotch = (c, m) => { const st = N.miState(c, m); return st ? { ...st, m } : null; };
function miState(c, m) {
  if (m.baseKind === 'armor') return miWorn(c, m) ? `<span class="attb">${m.base === 'Shield' ? 'In hand' : 'Worn'}</span>` : '';
  return '';
}
function miActs(c, m) {
  if (!m.base) return '';
  const known = L.findByName('item', m.base);
  if (m.baseKind === 'weapon') {
    if ((c.attacks || []).some(a => a.miCid === m.cid)) return '<p class="eqnote">In your attacks.</p>';
    return known ? `<button class="eqbtn" type="button" data-act="miattack" data-cid="${esc(m.cid)}">Make an attack</button>` : '';
  }
  if (m.baseKind === 'armor' && known) {
    const on = miWorn(c, m);
    return `<button class="eqbtn ${on ? 'on' : ''}" type="button" data-act="miwear" data-cid="${esc(m.cid)}">${m.base === 'Shield' ? (on ? 'Using this shield' : 'Use this shield') : (on ? 'Wearing · take off' : 'Wear')}</button>`;
  }
  return '';
}
function eqActs(c, k, i, r) {
  const e = r.eqId ? L.get(r.eqId) : null; if (!e) return '';
  const a = c.ac || {};
  if (e.cat === 'armor' && e.armor?.kind === 'shield') {
    const on = a.shieldFrom === r.id && Number(a.shield);
    return `<button class="eqbtn ${on ? 'on' : ''}" type="button" data-act="eqshield" data-cat="${k}" data-i="${i}">${on ? 'Using this shield' : 'Use this shield'}</button>`;
  }
  if (e.cat === 'armor') {
    const on = a.armorFrom === r.id && a.mode !== 'unarmored';
    return `<button class="eqbtn ${on ? 'on' : ''}" type="button" data-act="eqwear" data-cat="${k}" data-i="${i}">${on ? 'Wearing · take off' : 'Wear'}</button>`;
  }
  if (e.cat === 'weapon') {
    const has = (c.attacks || []).some(x => x.eqRow === r.id);
    return has ? '<span class="eqnote">In your attacks</span>' : `<button class="eqbtn" type="button" data-act="eqattack" data-cat="${k}" data-i="${i}">Make an attack</button>`;
  }
  return '';
}
// Notches (Table Rules): a small tracker for a weapon, armor or shield. key: 'inv.<section>.<i>' or 'mi.<cid>'
function notchBox(c, key, st) {
  if (!st || !N.enabled()) return '';
  const dm = !isPlayer();
  const tag = st.broken ? `<span class="tag bad">Broken${st.magic ? (st.m && N.breakFate(st.m) === 'lost' ? ': its magic will be lost' : ': its magic is dormant') : ''}</span>`
    : st.st === 'dormant' ? '<span class="tag">Magic dormant: an Artificer can awaken it</span>' : st.st === 'lost' ? '<span class="tag">Magic lost: an ordinary item now</span>' : '';
  return `<span class="notches ${st.broken ? 'broken' : ''}"><span class="lbl">Notches</span> <b>${st.n}/${st.max}</b>
    <button class="eqbtn nb" type="button" data-act="notch" data-key="${esc(key)}" data-d="1" aria-label="Add a notch" ${st.broken ? 'disabled' : ''}>+</button><button class="eqbtn nb" type="button" data-act="notch" data-key="${esc(key)}" data-d="-1" aria-label="Take a notch off" ${st.n ? '' : 'disabled'}>−</button>
    ${st.n ? `<button class="linkbtn" type="button" data-act="repair" data-key="${esc(key)}">Repair</button>` : ''}${st.st === 'dormant' && dm ? `<button class="linkbtn" type="button" data-act="awaken" data-key="${esc(key)}">Awakened</button>` : ''}${tag}</span>`;
}
// + / − a notch, repair it, or (DM) mark its magic awakened
function notchAct(c, act, key, delta, touch) {
  const [, rest] = /^(?:inv|mi)\.(.*)$/.exec(key) || [];
  const isMi = key.startsWith('mi.');
  let st, name, rec;
  if (isMi) { const m = (c.magicItems || []).find(x => x.cid === rest); if (!m) return; st = N.miState(c, m); name = m.name; c.wear = { ...(c.wear || {}) }; rec = c.wear[m.cid] = { n: 0, st: '', ...(c.wear[m.cid] || {}) }; st.m = m; }
  else { const [sec, i] = rest.split('.'); const r = c.inv?.[sec]?.[Number(i)]; if (!r) return; st = N.rowState(sec, r); name = r.name || 'It'; rec = r; }
  if (!st) return;
  const path = isMi ? 'wear' : `inv.${rest.split('.')[0]}`;
  const setN = n => { if (isMi) { rec.n = n; rec.mx = st.max; } else if (n) { rec.nt = n; rec.mx = st.max; } else { delete rec.nt; } }; // mx: the limit, for the Shops app to tell broken from notched
  if (act === 'notch') {
    const n = Math.max(0, Math.min(st.max, st.n + delta)); setN(n);
    if (n >= st.max && delta > 0) ctx.toast(`${name} breaks! It can't be used until a blacksmith repairs it.`);
    return touch(path);
  }
  if (act === 'awaken') { if (isMi) rec.st = ''; else delete rec.mst; ctx.toast(`${name}'s magic is awake again.`); return touch(path); }
  // repair: a blacksmith for a broken item (8 hours at least); mending or tools otherwise, 30 minutes a notch
  const how = st.broken ? `It's broken: only a blacksmith can repair it${st.magic ? '' : ' (8 hours at least)'}.`
    : `${st.n} notch${st.n === 1 ? '' : 'es'}: ${st.n * 30 >= 60 ? `${st.n * 30 / 60} hour${st.n * 30 === 60 ? '' : 's'}` : '30 minutes'} with ${st.magic ? 'the <i>mending</i> cantrip (magic items can only be mended)' : '<i>mending</i> or the right tools (Smith\'s tools; Leatherworker\'s tools for armor)'}.`;
  if (!confirm(`Repair ${name}?\n\n${how.replace(/<\/?i>/g, '')}`)) return;
  if (st.broken && st.magic && !isMi) { rec.mst = 'dormant'; ctx.toast(`${name} is repaired. Its magic is dormant until an Artificer awakens it.`); }
  else if (st.broken && st.magic && isMi) {
    rec.st = N.breakFate(st.m);
    ctx.toast(rec.st === 'lost' ? `${name} is repaired, but its magic is gone: it's an ordinary item now. An Enchanter can put a new enchantment on it.` : `${name} is repaired. Its magic is dormant until an Artificer awakens it.`);
  } else ctx.toast(`${name} is repaired.`);
  setN(0);
  return touch(path);
}
function pageInventory(c) {
  const cats = R.INV_CATS.map(([k, n]) => {
    const rows = (c.inv[k] || []).map((r, i) => `
      <tr>
        <td><input class="f" data-k="inv.${k}.${i}.name" value="${esc(r.name)}" aria-label="Item name" autocomplete="off">${eqActs(c, k, i, r)}${k === 'armor' || k === 'weapons' ? notchBox(c, `inv.${k}.${i}`, N.rowState(k, r)) : ''}${apprTag(c, r)}${moveSel(c, `inv:${k}`, i)}</td>
        <td><input class="f n" data-k="inv.${k}.${i}.wt" data-type="num" inputmode="decimal" value="${esc(r.wt)}" aria-label="Weight each"></td>
        <td><input class="f n" data-k="inv.${k}.${i}.qty" data-type="num" inputmode="numeric" value="${esc(r.qty)}" aria-label="Quantity"></td>
        <td class="num">${calc('rowwt', `${k}.${i}`)}</td>
        <td><button class="x" type="button" data-act="rowdel" data-list="inv.${k}" data-i="${i}" aria-label="Remove">×</button></td>
      </tr>
      <tr class="descrow"><td colspan="5"><textarea class="f invdesc" data-k="inv.${k}.${i}.desc" rows="1" placeholder="Description" aria-label="Description of ${esc(r.name || 'this item')}">${esc(r.desc)}</textarea></td></tr>`).join('');
    return panel(n, `<div class="tablewrap"><table class="inv">
      <thead><tr><th>Item</th><th>Weight each</th><th>Qty</th><th>Weight</th><th></th></tr></thead>
      <tbody data-list="inv.${k}">${rows}</tbody></table></div>
      <div class="invfoot"><button class="linkbtn" type="button" data-act="rowadd" data-list="inv.${k}">Add to ${esc(n)}</button><button class="linkbtn" type="button" data-act="eqpick" data-cat="${k}">Add from the equipment list</button><span class="sub">${calc('catwt', k)}</span></div>`, 'invcat');
  }).join('');
  const coins = R.COINS.map(([k, n]) => `<label class="coin c-${k}"><span class="lbl">${n}</span><input class="f n" data-k="coins.${k}" data-type="num" inputmode="numeric" value="${esc(c.coins[k])}"></label>`).join('');
  return `
  <section class="panel carry">
    <div class="carrynums">
      <div class="stat"><span class="lbl">Current weight</span><b>${calc('carried')}</b></div>
      <div class="stat"><span class="lbl">Carrying capacity</span><b>${calc('capacity')}</b></div>
      ${chk(c, 'powerful', 'Powerful Build (double)')}
    </div>
    <div class="carrybar"><i data-calc="carrybar"></i></div>
    <p class="warn" data-calc="carrywarn"></p>
    ${INF.heldHere(c).length ? infusedBlock(c) : ''}
    ${(c.magicItems || []).some(m => m.weight) ? `<p class="hint">Includes ${(c.magicItems || []).reduce((t, m) => t + (Number(m.weight) || 0), 0)} lb of magic items from your DM.</p>` : ''}
  </section>
  ${panel('Coins', `<div class="coins">${coins}</div>
    <div class="coinfoot"><span class="sub">100 coins weigh 1 lb · ${calc('coinwt')}</span></div>
    <p class="hint">10 copper = 1 silver · 5 silver = 1 electrum · 2 electrum = 1 gold · 10 gold = 1 platinum.</p>`)}
  ${(c.magicItems || []).length ? panel('Magic items from your DM', `<div class="tablewrap"><table class="inv"><thead><tr><th>Item</th><th>Weight</th><th>Attunement</th></tr></thead><tbody>
    ${c.magicItems.filter(m => !m.consumable || miLeft(c, m) > 0).map(m => `<tr><td><details class="mi"><summary><b>${esc(m.name)}</b>${m.consumable ? ` ×${miLeft(c, m)}` : ''}</summary><p class="sub">${esc(m.type || '')}</p>${m.consumable ? '' : miActs(c, m)}${notchBox(c, `mi.${m.cid}`, miNotch(c, m))}${fmt(m.desc)}</details></td><td class="num">${m.weight ? `${m.weight} lb` : '—'}</td><td>${m.attuned ? '<span class="attb">Attuned</span>' : esc(m.attune || 'None')}</td></tr>`).join('')}
    </tbody></table></div><p class="hint">Your DM manages these in the magic item app.</p>`, 'invcat') : ''}
  ${givingBox(c) ? panel('Giving', givingBox(c), 'invcat') : ''}
  ${containersHtml(c)}
  <div class="invgrid">${cats}</div>`;
}

/* ---------- Containers: a Bag of Holding (and the like) from the DM, and ordinary ones (a backpack, a sack) ----------
   What's in a container lives in c.bags[key]: 'mi:<cid>' (or 'mi:<cid>:<pouch>') for a magic one, 'own:<id>' for the
   player's own (c.containers). Each row remembers the section it came from (r.from) to go back to. A magic container
   can be put inside another (c.inside[cid] = key). The contents of a magic container travel with it: when the DM gives
   it to someone else, the DM's device moves them to that sheet. */
function bagsOf(c) {
  const out = [];
  for (const m of c.magicItems || []) {
    const ct = m.container; if (!ct) continue;
    if (ct.pouches) for (const p of ct.pouches) out.push({ key: `mi:${m.cid}:${p.id}`, name: `${m.name}: ${p.name}`, cap: Number(p.cap) || 0, count: Number(p.count) || 0, counts: !!ct.counts, m });
    else out.push({ key: `mi:${m.cid}`, name: m.name, cap: Number(ct.cap) || 0, count: 0, counts: !!ct.counts, m });
  }
  for (const x of c.containers || []) out.push({ key: `own:${x.id}`, name: x.name || 'Container', cap: R.ownCap(x), count: 0, counts: true, own: x });
  return out;
}
const bagWeight = (c, b) => (c.bags?.[b.key] || []).reduce((t, r) => t + R.rowWeight(r), 0)
  + (c.magicItems || []).filter(m => c.inside?.[m.cid] === b.key).reduce((t, m) => t + (Number(m.weight) || 0), 0);
const bagCount = (c, b) => (c.bags?.[b.key] || []).reduce((t, r) => t + (r.qty === '' || r.qty == null ? 1 : Number(r.qty) || 0), 0);
function bagLoad(c, b) {
  if (b.count) { const n = bagCount(c, b); return { text: `${n} / ${b.count}`, over: n > b.count }; }
  const w = Math.round(bagWeight(c, b) * 100) / 100;
  return { text: b.cap ? `${w} / ${b.cap} lb` : `${w} lb`, over: !!b.cap && w > b.cap };
}
const catName = k => (R.INV_CATS.find(x => x[0] === R.invKey(k)) || [k, 'Gear'])[1];
// "Move to…" for a row: into any container (and out, back to its section)
// Loot from the DM: what it was appraised at, if the DM told them (never its true value)
function apprTag(c, r) {
  if (!r.lootId) return '';
  const l = (c.sn?.loot || []).find(x => x.id === r.lootId);
  return l?.shown ? `<span class="appr">Appraised: ${esc(l.shown)}</span>` : '';
}
// Who an item can be handed to: the rest of the party (the DM's roster for this campaign)
const giveTargets = c => INF.party(c);
function moveSel(c, src, i) {
  const bags = bagsOf(c), row = src.startsWith('inv:') ? c.inv?.[src.slice(4)]?.[i] : c.bags?.[src.slice(4)]?.[i];
  const mates = row && !row.magic ? giveTargets(c) : []; // magic items are handed over in the DM's Magic Items app
  if (!row) return '';
  const opts = bags.filter(b => `bag:${b.key}` !== src).map(b => `<option value="bag:${esc(b.key)}">Into ${esc(b.name)}</option>`);
  if (src.startsWith('bag:')) opts.unshift(`<option value="inv:${esc(R.invKey(row?.from))}">Take out (to ${esc(catName(R.invKey(row?.from)))})</option>`);
  if (mates.length) opts.push(`<optgroup label="Give to">${mates.map(p => `<option value="give:${esc(p.id)}">Give to ${esc(p.name)}</option>`).join('')}</optgroup>`);
  if (!row.magic) opts.push('<option value="drop">Drop it</option>');
  return opts.length ? `<select class="f movesel" data-move="${esc(src)}|${i}" aria-label="Move, give or drop"><option value="">Move…</option>${opts.join('')}</select>` : '';
}
// Hand some (or all) of an inventory row, or of a consumable, to another character
async function giveTo(c, toId, item, take) {
  const to = giveTargets(c).find(p => p.id === toId); if (!to) return;
  const n = Math.max(1, Number(item.qty) || 1);
  let give = n;
  if (n > 1) {
    const v = prompt(`How many ${item.name || 'of them'} will you give ${to.name}? (1 to ${n})`, String(n));
    if (v == null) { ctx.rerender(); return; }
    give = Math.min(n, Math.floor(Number(v)) || 0);
    if (give < 1) { ctx.rerender(); return; }
  }
  const ok = await ctx.giveItem(c, to, { ...item, qty: give });
  if (!ok) { ctx.toast("Can't hand it over right now: the live link isn't reachable. Try again in a moment."); ctx.rerender(); return; }
  take(give, give >= n);
  ctx.save(c); ctx.rerender();
}
function giveRow(c, src, i, toId) {
  const [sk, sKey] = [src.slice(0, 3), src.slice(4)];
  const list = sk === 'inv' ? c.inv?.[sKey] : c.bags?.[sKey], row = list?.[i]; if (!row || row.magic) return;
  const qty = row.qty === '' || row.qty == null ? 1 : Number(row.qty) || 1;
  const item = { name: row.name || '', wt: row.wt, qty, desc: row.desc || '', sec: R.invKey(sk === 'inv' ? sKey : row.from), ...(row.eqId ? { eqId: row.eqId } : {}) };
  return giveTo(c, toId, item, (given, all) => {
    const at = list.indexOf(row); if (at < 0) return;
    if (all) {
      list.splice(at, 1);
      // its attack goes with it
      if ((c.attacks || []).some(a => a.eqRow && a.eqRow === row.id)) { c.attacks = c.attacks.filter(a => !(a.eqRow && a.eqRow === row.id)); stamp(c, 'attacks'); }
    } else row.qty = qty - given;
    stamp(c, sk === 'inv' ? `inv.${sKey}` : 'bags');
  });
}
// Drop some (or all) of something: it's simply gone from the sheet
function dropItem(c, name, n, take) {
  let drop = n;
  if (n > 1) {
    const v = prompt(`How many ${name || 'of them'} will you drop? (1 to ${n})`, String(n));
    if (v == null) { ctx.rerender(); return; }
    drop = Math.min(n, Math.floor(Number(v)) || 0);
    if (drop < 1) { ctx.rerender(); return; }
  } else if (!confirm(`Drop ${name || 'this'}? It's gone from your sheet.`)) { ctx.rerender(); return; }
  take(drop, drop >= n);
  ctx.save(c); ctx.rerender();
  ctx.toast(`Dropped ${drop > 1 ? `${drop} × ` : ''}${name || 'it'}.`);
}
function dropRow(c, src, i) {
  const [sk, sKey] = [src.slice(0, 3), src.slice(4)];
  const list = sk === 'inv' ? c.inv?.[sKey] : c.bags?.[sKey], row = list?.[i]; if (!row || row.magic) return;
  const qty = row.qty === '' || row.qty == null ? 1 : Number(row.qty) || 1;
  dropItem(c, row.name, qty, (n, all) => {
    const at = list.indexOf(row); if (at < 0) return;
    if (all) {
      list.splice(at, 1);
      if ((c.attacks || []).some(a => a.eqRow && a.eqRow === row.id)) { c.attacks = c.attacks.filter(a => !(a.eqRow && a.eqRow === row.id)); stamp(c, 'attacks'); }
    } else row.qty = qty - n;
    stamp(c, sk === 'inv' ? `inv.${sKey}` : 'bags');
  });
}
function giveConsumable(c, i, toId) {
  const r = (c.consumables || [])[i]; if (!r || r.magic) return;
  const n = r.n === '' || r.n == null ? 1 : Number(r.n) || 0; if (n < 1) return;
  return giveTo(c, toId, { name: r.name || '', qty: n, desc: r.desc || '', sec: 'consumables' }, (given, all) => {
    const at = c.consumables.indexOf(r); if (at < 0) return;
    if (all) c.consumables.splice(at, 1); else r.n = n - given;
    stamp(c, 'consumables');
  });
}
// Items on their way to someone (waiting for the DM's device to hand them over)
function givingBox(c) {
  const g = c.giving || []; if (!g.length) return '';
  return `<div class="givebox"><span class="lbl">On the way</span>${g.map(x => `<div class="giverow"><span>${Number(x.item?.qty) > 1 ? `${Number(x.item.qty)} × ` : ''}<b>${esc(x.item?.name || 'Something')}</b> to ${esc(x.toName || 'someone')}</span>
    <button class="btn small" type="button" data-act="givecancel" data-id="${esc(x.id)}">Take it back</button></div>`).join('')}
    <p class="hint">Handed over as soon as your DM's device is online with any of their apps open.</p></div>`;
}
// Which containers are folded shut, remembered on this device only
const FOLD_KEY = 'cs-bag-folded';
const folded = (() => { try { return new Set(JSON.parse(localStorage.getItem(FOLD_KEY) || '[]')); } catch { return new Set(); } })();
const foldId = (c, b) => `${c.id}|${b.key}`;
// an ordinary container's limit and its own weight: blank uses the SRD's for its name (Backpack 30 lb, Pouch 6 lb…)
function ownSizes(c, x) {
  const i = (c.containers || []).indexOf(x), sc = R.stdCap(x.name), sw = R.stdWt(x.name);
  return `<div class="bagsize"><label class="mini">Holds <input class="f n" data-k="containers.${i}.cap" data-type="num" inputmode="decimal" value="${esc(x.cap ?? '')}" placeholder="${sc || 'any'}" aria-label="How many pounds it holds" data-rerender> lb</label>
    <label class="mini">It weighs <input class="f n" data-k="containers.${i}.wt" data-type="num" inputmode="decimal" value="${esc(x.wt ?? '')}" placeholder="${sw || 0}" aria-label="What the container itself weighs" data-rerender> lb</label></div>`;
}
function containersHtml(c) {
  const bags = bagsOf(c);
  const mags = (c.magicItems || []).filter(m => m.container);
  const block = b => {
    const rows = (c.bags?.[b.key] || []).map((r, i) => `<tr>
        <td><input class="f" data-k="bags.${b.key}.${i}.name" value="${esc(r.name)}" aria-label="Item name" autocomplete="off">${moveSel(c, `bag:${b.key}`, i)}</td>
        <td><input class="f n" data-k="bags.${b.key}.${i}.wt" data-type="num" inputmode="decimal" value="${esc(r.wt)}" aria-label="Weight each"></td>
        <td><input class="f n" data-k="bags.${b.key}.${i}.qty" data-type="num" inputmode="numeric" value="${esc(r.qty)}" aria-label="Quantity"></td>
        <td class="num">${Math.round(R.rowWeight(r) * 100) / 100}</td>
        <td><button class="x" type="button" data-act="rowdel" data-list="bags.${b.key}" data-i="${i}" aria-label="Remove">×</button></td></tr>`).join('');
    const nested = (c.magicItems || []).filter(m => c.inside?.[m.cid] === b.key).map(m => `<li>${esc(m.name)}</li>`).join('');
    const load = bagLoad(c, b), shut = folded.has(foldId(c, b));
    const n = (c.bags?.[b.key] || []).length + (c.magicItems || []).filter(m => c.inside?.[m.cid] === b.key).length;
    return `<div class="bag${load.over ? ' over' : ''}${shut ? ' shut' : ''}">
      <div class="baghead"><button class="bagfold" type="button" data-act="bagfold" data-key="${esc(b.key)}" aria-expanded="${!shut}" aria-label="${shut ? 'Open' : 'Fold'} ${esc(b.name)}" title="${shut ? 'Show what\'s inside' : 'Fold it up'}">${shut ? '▸' : '▾'}</button>${b.own ? `<input class="f" data-k="containers.${(c.containers || []).indexOf(b.own)}.name" value="${esc(b.own.name)}" aria-label="Container name" autocomplete="off" data-rerender>` : `<b>${esc(b.name)}</b>`}
        ${shut ? `<span class="bagcount">${n ? `${n} item${n === 1 ? '' : 's'}` : 'empty'}</span>` : ''}<span class="bagload">${esc(load.text)}</span>
        ${b.own ? `<button class="x" type="button" data-act="bagdel" data-id="${esc(b.own.id)}" aria-label="Remove this container">×</button>` : ''}</div>
      ${shut ? (load.over ? '<p class="warn">Too full.</p>' : '') : `${b.own ? ownSizes(c, b.own) : ''}${load.over ? `<p class="warn">${b.count ? 'More than it holds.' : `Over ${b.cap} lb${b.m && /bag of holding/i.test(b.m.name) ? ': the bag would burst' : ': more than it can hold'}.`}</p>` : ''}
      <p class="hint">${b.counts ? "What's inside counts toward your weight." : `What's inside doesn't count toward your weight${b.m?.weight ? ` (the ${esc(b.m.name)} itself does: ${b.m.weight} lb)` : ''}.`}</p>
      ${rows ? `<div class="tablewrap"><table class="inv"><thead><tr><th>Item</th><th>Weight each</th><th>Qty</th><th>Weight</th><th></th></tr></thead><tbody data-list="bags.${b.key}">${rows}</tbody></table></div>` : '<p class="empty">Empty. Use Move… on any item to put it in here.</p>'}
      ${nested ? `<p class="sub">Also inside:</p><ul class="bagnest">${nested}</ul>` : ''}`}
    </div>`;
  };
  // a magic container can itself go inside another container
  const insideSel = m => {
    const opts = bags.filter(b => b.m?.cid !== m.cid && !(b.m && c.inside?.[b.m.cid] && String(c.inside[b.m.cid]).startsWith(`mi:${m.cid}`)));
    return `<label class="mini">${esc(m.name)} is <select class="f" data-inside="${esc(m.cid)}" aria-label="Where ${esc(m.name)} is"><option value="">carried</option>${opts.map(b => `<option value="${esc(b.key)}" ${c.inside?.[m.cid] === b.key ? 'selected' : ''}>inside ${esc(b.name)}</option>`).join('')}</select></label>`;
  };
  return panel('Containers', `${bags.length ? `<div class="bags">${bags.map(block).join('')}</div>` : '<p class="empty">No containers yet. Add a backpack or a sack to keep things organized. A Bag of Holding (or the like) from your DM shows up here on its own.</p>'}
    ${mags.length && bags.length > 1 ? `<div class="bagwhere">${mags.map(insideSel).join('')}</div>` : ''}
    <button class="linkbtn" type="button" data-act="bagadd">Add a container (backpack, sack, chest…)</button>`, 'invcat bagpanel');
}
function moveRow(c, src, i, dest) {
  const [sk, sKey] = [src.slice(0, 3), src.slice(4)], [dk, dKey] = [dest.slice(0, 3), dest.slice(4)];
  const from = sk === 'inv' ? c.inv?.[sKey] : c.bags?.[sKey]; if (!from?.[i]) return;
  const row = from.splice(i, 1)[0];
  if (dk === 'bag') { if (sk === 'inv') row.from = sKey; ((c.bags ||= {})[dKey] ||= []).push(row); }
  else { const cat = R.invKey(dKey); delete row.from; (c.inv[cat] ||= []).push(row); }
  if (sk === 'inv' || dk === 'inv') stamp(c, `inv.${sk === 'inv' ? sKey : dKey}`);
  stamp(c, 'bags'); ctx.save(c); ctx.rerender();
  const b = bagsOf(c).find(x => x.key === dKey);
  if (dk === 'bag' && b && bagLoad(c, b).over) ctx.toast(`${row.name || 'That'} is in ${b.name}, but it's ${b.count ? 'more than it holds' : `over ${b.cap} lb now`}.`);
  else ctx.toast(dk === 'bag' ? `${row.name || 'Item'} is in ${b?.name || 'the container'}.` : `${row.name || 'Item'} is back in ${catName(dKey)}.`);
}
// Put a magic container inside another. A Bag of Holding with another extradimensional space: the move happens and your
// DM hears about it (their request box), nothing more here.
async function putInside(c, cid, key) {
  const m = (c.magicItems || []).find(x => x.cid === cid); if (!m) return;
  c.inside = { ...(c.inside || {}) };
  if (key) c.inside[cid] = key; else delete c.inside[cid];
  stamp(c, 'inside'); ctx.save(c); ctx.rerender();
  const host = key && String(key).startsWith('mi:') ? (c.magicItems || []).find(x => x.cid === String(key).split(':')[1]) : null;
  if (host && m.container?.rift && host.container?.rift && c.liveKey && ctx.liveAsk) {
    ctx.liveAsk(c.liveKey, uid(), { kind: 'rift', who: c.name || '', a: m.name, b: host.name, cids: [m.cid, host.cid], t: Date.now() });
  }
  ctx.toast(key ? `${m.name} is inside ${bagsOf(c).find(b => b.key === key)?.name || 'the container'}.` : `${m.name} is carried.`);
}

/* ---------- the Look drawer ---------- */
export function lookPanel(c) {
  const t = c.theme;
  return `
  <div class="lookin">
    <div class="lookhead"><h2>Look</h2><button class="btn icon" type="button" data-act="lookclose" aria-label="Close Look">×</button></div>
    <p class="hint">Only this character changes. Every device you open it on shows the same look.</p>

    <h3>Palette</h3>
    ${[['Dark', true], ['Light', false]].map(([label, dark]) => `<span class="lbl">${label}</span><div class="swatches">${Object.entries(PRESETS).filter(([, p]) => p.dark === dark).map(([k, p]) => `
      <button type="button" class="preset ${t.preset === k ? 'on' : ''}" data-act="preset" data-v="${k}" style="--sw-a:${p.page};--sw-b:${p.panel};--sw-c:${p.accent};--sw-t:${p.text}">
        <span class="chip"><i></i><i></i><i></i></span>${p.name}</button>`).join('')}</div>`).join('')}

    <h3>Accent color</h3>
    <div class="accents">${CLASS_ACCENTS.map(([n, h]) => `<button type="button" class="acc ${t.accent === h ? 'on' : ''}" data-act="accent" data-v="${h}" style="--sw:${h}" title="${n}" aria-label="${n} accent"></button>`).join('')}
      <label class="acc custom" title="Any color"><input type="color" data-theme-k="accent" value="${t.accent || (PRESETS[t.preset] || PRESETS.night).accent}" aria-label="Pick any accent color"></label>
      <button type="button" class="linkbtn" data-act="accent" data-v="">Palette default</button></div>

    <h3>Heading font</h3>
    <div class="fonts">${Object.entries(HEAD_FONTS).map(([k, [n, fam]]) => `<button type="button" class="fontbtn ${t.head === k ? 'on' : ''}" data-act="font" data-w="head" data-v="${k}" style="font-family:${esc(fam)}" title="${esc(n)}">${esc(c.name || n)}</button>`).join('')}</div>
    <h3>Text font</h3>
    <div class="fonts">${['Sans', 'Serif'].map(g => `<span class="lbl grp">${g === 'Sans' ? 'Sans serif' : 'Serif'}</span>${Object.entries(BODY_FONTS).filter(([, f]) => (g === 'Sans' ? f[2].startsWith('Sans') : !f[2].startsWith('Sans'))).map(([k, [n, fam, kind]]) => `<button type="button" class="fontbtn body ${t.body === k ? 'on' : ''}" data-act="font" data-w="body" data-v="${k}" style="font-family:${esc(fam)}">${esc(n)}<small>${esc(kind.includes('easy') ? 'Made for easy reading' : kind === 'Slab serif' ? 'Slab serif' : '')}</small></button>`).join('')}`).join('')}</div>

    <h3>Frame</h3>
    <div class="frames">${Object.entries(FRAMES).map(([k, n]) => `<button type="button" class="framebtn ${t.frame === k ? 'on' : ''}" data-act="frame" data-v="${k}" aria-label="${esc(n)} frame">
      <span class="panel fdemo" data-fd="${k}"><span class="ph">${esc(n)}</span><i></i><i></i></span></button>`).join('')}</div>

    <h3>Background picture</h3>
    <div class="bgpick">
      ${t.bg.img ? `<img src="${t.bg.img}" alt="Current background">` : '<span class="empty">No picture. The palette color shows instead.</span>'}
      <div class="row"><label class="btn small"><input type="file" accept="image/*" data-bgimg hidden>${t.bg.img ? 'Replace picture' : 'Choose a picture'}</label>
      ${t.bg.img ? '<button class="btn small" type="button" data-act="bgdel">Remove</button>' : ''}</div>
    </div>
    ${t.bg.img ? `
    <div class="seg" role="group" aria-label="How the picture fits">${[['cover', 'Fill'], ['contain', 'Fit whole picture'], ['tile', 'Tile']].map(([v, l]) => `<button type="button" data-act="bgfit" data-v="${v}" aria-pressed="${t.bg.fit === v}">${l}</button>`).join('')}</div>
    <label class="range"><span>Blur</span><input type="range" min="0" max="20" step="1" data-theme-k="bg.blur" value="${t.bg.blur}"></label>
    <label class="range"><span>Darken</span><input type="range" min="0" max="85" step="5" data-theme-k="bg.dim" value="${t.bg.dim}"></label>` : ''}
    <label class="range"><span>Panel see-through</span><input type="range" min="40" max="100" step="2" data-theme-k="panel" value="${t.panel}" style="direction:rtl"></label>
    <p class="hint">Slide left for solid panels, right to let the picture show through.</p>
  </div>`;
}

/* ---------- render + live math ---------- */
let painting = false;
export function renderPage(root, c, page) {
  // redrawing removes the box being typed in, which fires its change event: don't start a second redraw inside the first
  if (painting) return;
  painting = true;
  try { paintPage(root, c, page); } finally { painting = false; }
}
function paintPage(root, c, page) {
  root.innerHTML = page === 'character' ? pageCharacter(c) : page === 'inventory' ? pageInventory(c) : page === 'spells' ? pageSpells(c) : page === 'notes' ? pageNotes(c)
    : page === 'creatures' ? CR.pageCreatures(c, { isPlayer, panel }) : page === 'rules' ? pageRules(c) : pageSheet(c);
  if (page === 'notes') for (const cv of root.querySelectorAll('canvas[data-ink]')) renderThumb(cv, (c.inkPages || []).find(p => p.id === cv.dataset.ink)?.strokes);
  root.dataset.page = page;
  updateCalcs(root, c);
}

export function updateCalcs(root, c) {
  for (const el of root.querySelectorAll('[data-calc]')) {
    const k = el.dataset.calc, a = el.dataset.arg;
    let out = '';
    switch (k) {
      case 'level': out = R.totalLevel(c); break;
      case 'prof': out = R.sign(R.prof(c)); break;
      case 'amod': out = R.sign(R.amod(c, a)); break;
      case 'score': out = R.score(c, a); break;
      case 'save': out = R.sign(R.save(c, a)); break;
      case 'skill': out = R.sign(R.skill(c, a)); break;
      case 'passive': out = R.passivePerception(c); break;
      case 'init': out = R.sign(R.initiative(c)); break;
      case 'ac': { const ac = R.armorClass(c); out = ac.withTemp; break; }
      case 'acbase': out = R.armorClass(c).total; break;
      case 'speed': el.innerHTML = speedHtml(c); continue;
      case 'speednow': out = speedNow(c); break;
      case 'featfx': el.innerHTML = featFxHtml(c); continue;
      case 'acalt': { const ac = R.armorClass(c); out = ac.other == null ? '' : `${ac.other} ${ac.shieldOn ? 'without' : 'with'} shield`; break; }
      case 'actemp': { const t = Number(c.ac.temp) || 0; out = t ? `<small>includes ${R.sign(t)} temp</small>` : ''; el.innerHTML = out; continue; }
      case 'spelldc': out = c.spell.abil ? R.saveDc(c, c.spell.abil) : '—'; break;
      case 'spellatk': out = c.spell.abil ? R.sign(R.spellAttack(c, c.spell.abil)) : '—'; break;
      case 'abdc': out = c.abilityDc.abil ? R.saveDc(c, c.abilityDc.abil, 'ki') : '—'; break;
      case 'atkbonus': { const atk = c.attacks[a]; out = atk ? R.sign(R.attackBonus(c, atk)) : ''; break; }
      case 'atkdmg': { const atk = c.attacks[a]; out = atk ? R.damageText(c, atk) : ''; break; }
      case 'attuned': { const n = (c.attuned || []).filter(x => x.name).length + (c.magicItems || []).filter(x => x.attuned).length + INF.heldHere(c).filter(x => x.attuned).length, max = Number(c.attuneMax) || 3; out = `${n} of ${max}`; el.classList.toggle('over', n > max); break; }
      case 'hpbar': {
        const max = Number(c.hp.max) || 0, cur = Math.max(0, Number(c.hp.cur) || 0), tmp = Math.max(0, Number(c.hp.temp) || 0);
        const pct = max ? Math.min(100, (cur / max) * 100) : 0;
        el.style.width = `${pct}%`; el.parentElement.style.setProperty('--tmp', max ? `${Math.min(100 - pct, (tmp / max) * 100)}%` : '0%');
        el.parentElement.dataset.low = pct <= 25 ? 'y' : pct <= 50 ? 'm' : '';
        continue;
      }
      case 'rowwt': { const [cat, i] = a.split('.'); const r = c.inv[cat]?.[i]; out = r ? fmtLb(R.rowWeight(r)) : ''; break; }
      case 'catwt': out = `${fmtLb((c.inv[a] || []).reduce((t, r) => t + R.rowWeight(r), 0))} in this section`; break;
      case 'coinwt': out = `${fmtLb(R.coinWeight(c))} in coins`; break;
      case 'carried': out = fmtLb(R.carried(c)); break;
      case 'capacity': out = fmtLb(R.capacity(c)); break;
      case 'carrybar': { const cap = R.capacity(c) || 1, w = R.carried(c); el.style.width = `${Math.min(100, (w / cap) * 100)}%`; el.parentElement.dataset.over = w > cap ? 'y' : ''; continue; }
      case 'carrywarn': { const cap = R.capacity(c), w = R.carried(c); out = w > cap ? `Over capacity by ${fmtLb(Math.round((w - cap) * 100) / 100)}. Ask your DM how that slows you down.` : ''; el.hidden = !out; break; }
      default: continue;
    }
    el.textContent = out;
  }
}
const fmtLb = n => `${Math.round(n * 100) / 100} lb`;

/* ---------- editing ---------- */
// Which path a change should stamp: a list edit stamps the whole list
function stampPathFor(el, path) {
  const list = el.closest('[data-list]');
  return list ? list.dataset.list : path;
}

let curChar = () => null; // the character on screen now (timers use it, not a copy from earlier)
// Item descriptions show in full: each box grows to fit its text
const growDesc = el => { el.style.height = 'auto'; el.style.height = `${el.scrollHeight + 2}px`; };
export function bindSheet(root, getChar) {
  curChar = getChar;
  root.addEventListener('input', e => { if (e.target.matches?.('textarea.invdesc')) growDesc(e.target); });
  new MutationObserver(() => requestAnimationFrame(() => root.querySelectorAll('textarea.invdesc').forEach(growDesc))).observe(root, { childList: true, subtree: true });
  window.addEventListener('resize', () => root.querySelectorAll('textarea.invdesc').forEach(growDesc));
  root.addEventListener('change', e => { const s = e.target.closest?.('[data-ammoto]'); if (s && s.value) ammoRecover(getChar(), Number(s.dataset.ammoto), Number(s.value)); });
  root.addEventListener('change', e => {
    const mv = e.target.closest?.('[data-move]');
    if (mv && mv.value) {
      const [src, i] = mv.dataset.move.split('|');
      if (mv.value.startsWith('give:')) { giveRow(getChar(), src, Number(i), mv.value.slice(5)); return; }
      if (mv.value === 'drop') { dropRow(getChar(), src, Number(i)); return; }
      moveRow(getChar(), src, Number(i), mv.value); return;
    }
    const cg = e.target.closest?.('[data-cgive]');
    if (cg && cg.value === 'drop') {
      const c = getChar(), r = (c.consumables || [])[Number(cg.dataset.cgive)]; if (!r) return;
      const n = r.n === '' || r.n == null ? 1 : Number(r.n) || 0;
      dropItem(c, r.name, n, (k, all) => { const at = c.consumables.indexOf(r); if (at < 0) return; if (all) c.consumables.splice(at, 1); else r.n = n - k; stamp(c, 'consumables'); });
      return;
    }
    if (cg && cg.value) { giveConsumable(getChar(), Number(cg.dataset.cgive), cg.value); return; }
    const ins = e.target.closest?.('[data-inside]');
    if (ins) putInside(getChar(), ins.dataset.inside, ins.value);
  });
  // opening a table rule marks it read
  root.addEventListener('toggle', e => {
    const d = e.target; if (!d.matches?.('details[data-rule]') || !d.open) return;
    const c = getChar(), r = (c.tableRules || []).find(x => x.id === d.dataset.rule); if (!r) return;
    if ((c.rulesSeen?.[r.id] || 0) >= (r.at || 0)) return;
    c.rulesSeen = { ...(c.rulesSeen || {}), [r.id]: r.at || Date.now() };
    stamp(c, 'rulesSeen'); ctx.save(c);
    d.classList.remove('upd'); d.querySelector('.tag.upd')?.remove();
    ctx.rulesTab?.();
  }, true);
  root.addEventListener('input', e => {
    const el = e.target;
    if (el.matches('[data-theme-k]')) return themeInput(el, getChar());
    if (el.matches('[data-wsq]')) {
      const c = getChar(); CR.setQuery(el.value);
      const q = el.value.trim().toLowerCase(), favs = new Set(c.wildFav || []);
      const shown = CR.wildChoices(c).filter(m => !q || m.name.toLowerCase().includes(q)).sort((a, b) => (favs.has(b.id) - favs.has(a.id)) || CR.crNum(b.cr) - CR.crNum(a.cr) || a.name.localeCompare(b.name));
      const box = root.querySelector('#wsList'); if (box) box.innerHTML = CR.wildRows(c, shown, favs);
      return;
    }
    if (!el.dataset.k || el.type === 'checkbox' || el.tagName === 'SELECT') return;
    if (el.dataset.k === 'hp.cur' || el.dataset.k === 'hp.temp') return; // saved on change, as an adjustment
    if (el.hasAttribute('data-choose')) return; // a player's one-time pick is saved when they choose, not as they type
    const c = getChar();
    let v = el.value;
    if (el.dataset.type === 'num') v = v.trim() === '' ? '' : (Number.isFinite(Number(v)) ? Number(v) : v);
    setPath(c, el.dataset.k, v);
    stamp(c, stampPathFor(el, el.dataset.k));
    // keep summary labels in step while typing
    const det = el.closest('details');
    if (det && /\.name$/.test(el.dataset.k)) { const s = det.querySelector('summary > span'); if (s) s.textContent = v || (det.classList.contains('atk') ? 'New attack' : 'Untitled'); }
    if (el.dataset.k === 'name') ctx.titleChanged();
    updateCalcs(root, c);
    ctx.save(c);
    // choosing a suggestion from the list fills the sheet right away
    if (el.hasAttribute('data-pick') && el.type !== 'checkbox' && (!e.inputType || e.inputType === 'insertReplacementText')) ctx.picked();
  });
  root.addEventListener('change', e => {
    const el = e.target;
    if (el.matches('[data-theme-k]')) return themeInput(el, getChar(), true);
    if (el.matches('[data-img]')) return pickImage(el, getChar(), el.dataset.img, 800);
    if (el.matches('[data-bgimg]')) return pickImage(el, getChar(), 'theme.bg.img', 1920);
    if (!el.dataset.k) return;
    const c = getChar();
    if (el.dataset.k === 'hp.cur' || el.dataset.k === 'hp.temp') {
      const n = el.value.trim() === '' ? 0 : Number(el.value);
      if (!Number.isFinite(n)) return;
      hpOp(c, el.dataset.k === 'hp.cur' ? { k: 'set', cur: n } : { k: 'set', temp: n });
      updateCalcs(root, c); ctx.save(c); return;
    }
    let v = el.type === 'checkbox' ? el.checked : el.value;
    if (el.dataset.type === 'num' && el.type !== 'checkbox') v = Number(v);
    if (el.type === 'checkbox' || el.tagName === 'SELECT' || el.hasAttribute('data-choose')) {
      setPath(c, el.dataset.k, v);
      stamp(c, stampPathFor(el, el.dataset.k));
    }
    updateCalcs(root, c);
    ctx.save(c);
    if (el.hasAttribute('data-pick')) return ctx.picked(el.hasAttribute('data-choose') ? el.dataset.k : '');
    if (el.hasAttribute('data-rerender')) ctx.rerender();
  });
  root.addEventListener('click', e => {
    const ar = e.target.closest('[data-arr]');
    if (ar) return arrangeClick(ar, getChar(), root);
    const b = e.target.closest('[data-act]');
    if (!b) return;
    if (b.closest('summary')) e.preventDefault(); // a button in a row's title shouldn't also open or close the row
    act(b, getChar(), root);
  });
  root.addEventListener('pointerdown', e => { if (ctx.arranging && e.target.closest('[data-drag]')) startDrag(e, getChar(), root); });
}

const LOCKED_LISTS = ['classes', 'racial', 'classFeat', 'feats', 'creatures'];
function act(b, c, root) {
  const d = b.dataset;
  if (isPlayer()) {
    if ((d.act === 'rowadd' || d.act === 'rowdel') && LOCKED_LISTS.includes(d.list)) return;
    if (d.act === 'rowdel' && d.list === 'defenses' && c.defenses?.[d.i]?.auto) return;
    if (d.act === 'rank' && lockedSkill(c, d.s)) return;
    if (d.act === 'otherspell' || d.act === 'otherdel') return;
  }
  const touch = (path, rerender = true) => { stamp(c, path); ctx.save(c); if (rerender) ctx.rerender(); else updateCalcs(root, c); };
  switch (d.act) {
    case 'rowadd': {
      const list = getPath(c, d.list) || [];
      const blank = {
        classes: { name: '', sub: '', level: 1, hd: 8, hdUsed: 0 },
        attacks: { name: '', abil: 'str', prof: true, bonus: 0, dmg: '', addMod: true, type: '', notes: '' },
        limited: { name: '', rec: 'Long rest', total: 1, left: 1 },
      }[d.list] || (d.list.startsWith('inv.') ? { name: '', wt: '', qty: 1, magic: false, desc: '' } : { name: '', text: '' });
      list.push({ ...blank, id: uid() });
      setPath(c, d.list, list);
      ctx.openNew = `${d.list}.${list.length - 1}`;
      return touch(d.list);
    }
    case 'rowdel': {
      const list = getPath(c, d.list) || [];
      const item = list[d.i];
      const named = item && (item.name || item.what);
      if (named && !confirm(`Remove ${named}?`)) return;
      list.splice(Number(d.i), 1);
      return touch(d.list);
    }
    case 'defadd': c.defenses.push({ kind: d.kind, what: '', src: '', id: uid() }); ctx.openNew = `defenses.${c.defenses.length - 1}`; return touch('defenses');
    case 'givecancel': return ctx.giveCancel(c, d.id);
    case 'rank': { const k = d.s; c.skills[k] = ((Number(c.skills[k]) || 0) + 1) % 3; return touch(`skills.${k}`); }
    case 'insp': c.inspiration = !c.inspiration; return touch('inspiration');
    case 'death': {
      const cur = Number(c.death[d.w]) || 0, n = Number(d.n);
      c.death[d.w] = cur === n ? n - 1 : n;
      return touch(`death.${d.w}`);
    }
    case 'hd': {
      const k = c.classes[d.i]; if (!k) return;
      k.hdUsed = Math.max(0, Math.min(Number(k.level) || 0, (Number(k.hdUsed) || 0) + Number(d.d)));
      return touch('classes');
    }
    case 'bagfold': {
      const id = `${c.id}|${d.key}`;
      if (folded.has(id)) folded.delete(id); else folded.add(id);
      try { localStorage.setItem(FOLD_KEY, JSON.stringify([...folded].slice(-200))); } catch { /* fine: it just won't be remembered */ }
      return ctx.rerender();
    }
    case 'bagadd': {
      c.containers = [...(c.containers || []), { id: uid(), name: 'Backpack' }]; // a Backpack: holds 30 lb and weighs 5 until they change it
      return touch('containers');
    }
    case 'bagdel': {
      const x = (c.containers || []).find(y => y.id === d.id); if (!x) return;
      const key = `own:${x.id}`, rows = c.bags?.[key] || [];
      if (rows.length && !confirm(`Remove ${x.name || 'this container'}? What's in it goes back to your inventory.`)) return;
      for (const r of rows) { const cat = R.invKey(r.from); delete r.from; (c.inv[cat] ||= []).push(r); stamp(c, `inv.${cat}`); }
      if (c.bags) delete c.bags[key];
      for (const [cid, k] of Object.entries(c.inside || {})) if (k === key) delete c.inside[cid];
      c.containers = c.containers.filter(y => y !== x);
      stamp(c, 'bags'); stamp(c, 'inside');
      return touch('containers');
    }
    case 'cuse': {
      const list = c.consumables || [], r = list[d.i]; if (!r) return;
      const before = JSON.parse(JSON.stringify(list)), n = (r.n === '' || r.n == null ? 1 : Number(r.n) || 0) - 1;
      if (n <= 0) list.splice(d.i, 1); else r.n = n;
      touch('consumables');
      ctx.toast(n <= 0 ? `Used your last ${r.name || 'one'}.` : `Used ${r.name || 'one'}: ${n} left.`, () => { const x = fresh(c); x.consumables = before; stamp(x, 'consumables'); ctx.save(x); ctx.rerender(); });
      return;
    }
    case 'cmuse': {
      const m = (c.magicItems || []).find(x => x.cid === d.cid); if (!m || miLeft(c, m) <= 0) return;
      const u = { id: uid(), cid: m.cid, t: Date.now(), sent: false };
      c.miUse = [...(c.miUse || []), u]; stamp(c, 'miUse'); ctx.save(c); ctx.rerender();
      const left = miLeft(c, m);
      setTimeout(() => { const n = fresh(c), x = (n.miUse || []).find(y => y.id === u.id); if (x && !x.sent) sendMiUse(n, x); }, USE_WAIT);
      ctx.toast(left > 0 ? `Used ${m.name}: ${left} left.` : `Used your last ${m.name}.`, () => {
        const n = fresh(c), x = (n.miUse || []).find(y => y.id === u.id); if (!x) return;
        if (x.sent) { ctx.toast('Too late to undo: your DM\'s app already has it. Ask your DM.'); return; }
        n.miUse = n.miUse.filter(y => y.id !== u.id); stamp(n, 'miUse'); ctx.save(n); ctx.rerender();
      });
      return;
    }
    case 'ammodown': {
      const r = c.ammo?.[d.i]; if (!r) return;
      const die = ammoDie(r), next = AMMO_STEPS[Math.max(0, AMMO_STEPS.indexOf(die) - 1)];
      r.die = next;
      if (next === 0) ctx.toast(`That was the last of your ${r.name || 'ammunition'}.`);
      else if (next === 1) ctx.toast(`${r.name || 'Ammunition'}: down to the last one.`);
      return touch('ammo');
    }
    case 'ammocancel': {
      const r = c.ammo?.[d.i]; if (!r?.rq) return;
      if (c.liveKey) ctx.liveAsk?.(c.liveKey, r.rq.id, null);
      delete r.rq; return touch('ammo');
    }
    case 'chg': case 'chg1': {
      const m = (c.magicItems || []).find(x => x.cid === d.cid); if (!m?.charges) return;
      const max = Number(m.charges.max), before = chargeLeft(c, m);
      const left = d.act === 'chg1' ? Math.max(0, before - 1) : (Number(d.n) < before ? Number(d.n) : Number(d.n) + 1);
      c.charges = { ...(c.charges || {}), [m.cid]: { used: Math.max(0, max - left) } };
      if (!left && before && m.charges.last) ctx.toast(`That was the last charge. ${m.charges.last}`);
      return touch('charges');
    }
    case 'chgdead': {
      const m = (c.magicItems || []).find(x => x.cid === d.cid); if (!m) return;
      if (!c.liveKey || !ctx.liveAsk) { ctx.toast("Can't reach your DM right now. Tell them at the table."); return; }
      const id = uid();
      ctx.liveAsk(c.liveKey, id, { kind: 'destroy', who: c.name || '', name: m.name, cid: m.cid, t: Date.now() }).then(ok => {
        if (!ok) { ctx.toast("Couldn't send that to your DM. Tell them at the table."); return; }
        c.chargeReq = { ...(c.chargeReq || {}), [m.cid]: id }; stamp(c, 'chargeReq'); ctx.save(c); ctx.rerender();
        ctx.toast('Sent to your DM.');
      });
      return;
    }
    case 'use': {
      const f = c.limited[d.i]; const n = Number(d.n);
      f.left = n < (Number(f.left) || 0) ? n : n + 1; // tap a filled dot to spend down to it, an empty one to fill up to it
      return touch('limited');
    }
    case 'hp': {
      const amt = Math.abs(parseInt(document.querySelector('#hpAmt')?.value, 10));
      if (!amt) { ctx.toast('Type an amount first.'); document.querySelector('#hpAmt')?.focus(); return; }
      const hp = c.hp;
      if (d.how === 'dmg') {
        const fromTemp = Math.min(Number(hp.temp) || 0, amt);
        const form = hp.form ? { ...hp.form } : null;
        hpOp(c, { k: 'dmg', n: amt });
        if (amt - fromTemp > 0 && c.ip === 'spent') { c.ip = 'recharging'; stamp(c, 'ip'); }
        const t = fromTemp ? ` (${fromTemp} from temp HP)` : '';
        if (form && !c.hp.form) ctx.toast(`Took ${amt}${t}. ${form.name} dropped to 0 and you're back to yourself${c.hp.formEnded?.over ? `, taking the ${c.hp.formEnded.over} left over` : ''}.`);
        else if (form) ctx.toast(`Took ${amt}${t}. ${form.name}: ${c.hp.form.cur} of ${c.hp.form.max} HP left.`);
        else ctx.toast(fromTemp ? `Took ${amt}: ${fromTemp} from temp HP, ${amt - fromTemp} from HP.` : `Took ${amt} damage.`);
      } else if (d.how === 'heal') {
        hpOp(c, { k: 'heal', n: amt });
        ctx.toast(`Healed ${amt}.`);
      } else {
        // temp HP doesn't stack: keep the higher
        const before = Number(hp.temp) || 0;
        hpOp(c, { k: 'temp', n: amt });
        ctx.toast(amt > before ? `Temp HP is now ${amt}.` : `Kept your current ${before} temp HP (temp HP doesn't stack).`);
      }
      ctx.save(c); return ctx.rerender();
    }
    /* ---------- creatures ---------- */
    case 'wsform': case 'cform': {
      if (c.hp?.form) { ctx.toast(`Revert from ${c.hp.form.name} first.`); return; }
      let name, n, ac, cid;
      if (d.act === 'wsform') {
        const m = (c.wildBeasts || []).find(x => x.id === d.id); if (!m) return;
        name = m.name; n = Math.max(1, Number(m.hp) || 1); ac = CR.acNum(m.ac); cid = m.id;
        const ui = CR.wildUses(c);
        if (ui >= 0) {
          const f = c.limited[ui], left = Number(f.left) || 0;
          if (left <= 0 && !confirm(`No ${f.name} uses left. Transform anyway?`)) return;
          if (left > 0) { f.left = left - 1; stamp(c, 'limited'); }
        }
      } else {
        const x = (c.creatures || []).find(y => y.id === d.id); if (!x) return;
        name = x.ov?.name || x.name; n = CR.maxHpOf(c, x); ac = CR.acNum(CR.acOf(c, x)); cid = x.id;
      }
      hpOp(c, { k: 'form', n, name, ac, cid });
      ctx.toast(`You're a ${name}: ${n} HP. Damage comes off its HP first.`);
      ctx.save(c); return ctx.rerender();
    }
    case 'crevert': {
      const f = c.hp?.form; if (!f) return;
      hpOp(c, { k: 'revert' });
      ctx.toast(`Back to yourself (${c.hp.cur} HP).`);
      ctx.save(c); return ctx.rerender();
    }
    case 'wsfav': {
      const set = new Set(c.wildFav || []);
      set.has(d.id) ? set.delete(d.id) : set.add(d.id);
      c.wildFav = [...set]; return touch('wildFav');
    }
    case 'csum': case 'chp': {
      const x = (c.creatures || []).find(y => y.id === d.id); if (!x) return;
      const s = CR.compState(c, x);
      c.compHp = c.compHp || {};
      const rec = { cur: s.cur, temp: s.temp, out: s.out };
      if (d.act === 'csum') { rec.out = !s.out; if (rec.out && s.cur <= 0) rec.cur = s.max; }
      else if (d.how === 'full') { rec.cur = s.max; rec.temp = 0; }
      else {
        const amt = Math.abs(parseInt(root.querySelector(`[data-camt="${CSS.escape(d.id)}"]`)?.value, 10));
        if (!amt) { ctx.toast('Type an amount first.'); root.querySelector(`[data-camt="${CSS.escape(d.id)}"]`)?.focus(); return; }
        if (d.how === 'dmg') { const ft = Math.min(rec.temp, amt); rec.temp -= ft; rec.cur = Math.max(0, rec.cur - (amt - ft)); if (rec.cur === 0) ctx.toast(`${x.ov?.name || x.name} drops to 0 HP.`); }
        else if (d.how === 'heal') rec.cur = Math.min(s.max, rec.cur + amt);
        else rec.temp = Math.max(rec.temp, amt);
      }
      c.compHp[x.id] = rec;
      return touch(`compHp.${x.id}`);
    }
    case 'cadd': if (isPlayer()) return; return ctx.addCreature?.(d.kind);
    case 'cdel': {
      if (isPlayer()) return;
      const i = (c.creatures || []).findIndex(y => y.id === d.id); if (i < 0) return;
      if (!confirm(`Remove ${c.creatures[i].ov?.name || c.creatures[i].name} from this sheet?`)) return;
      c.creatures.splice(i, 1); if (c.compHp) delete c.compHp[d.id];
      stamp(c, 'compHp');
      return touch('creatures');
    }
    case 'rage': {
      const F = R.F;
      if (F.raging(c)) { c.rage = { ...(c.rage || {}), on: false }; ctx.toast('Rage ended.'); return touch('rage'); }
      const max = F.ragesMax(c), used = Number(c.rage?.used) || 0;
      if (used >= max) { ctx.toast('No rages left. They come back after a long rest.'); return; }
      c.rage = { on: true, used: used + 1 };
      ctx.toast(`Raging! +${F.rageDamage(c)} damage on Strength melee attacks.`); return touch('rage');
    }
    case 'shield': c.ac.shieldOff = c.ac.shieldOff !== true; ctx.toast(c.ac.shieldOff ? 'Shield stowed.' : 'Shield in hand.'); return touch('ac.shieldOff');
    case 'choicedone': c.choicesDone = [...new Set([...(c.choicesDone || []), d.t])]; return touch('choicesDone');
    case 'troll': {
      const x = T.tablesFor(c).find(y => y.t.id === d.tid); if (!x) return;
      const n = T.rollDie(x.t.die); if (n == null) return ctx.toast(`Can't roll "${x.t.die}".`);
      const row = T.rowForRoll(x.t, n);
      lastRoll[x.t.id] = { n, row };
      const res = row >= 0 ? (x.t.rows[row].slice(1).filter(Boolean).join(' · ') || x.t.rows[row][0]) : '';
      ctx.toast(row >= 0 ? `${x.t.title || 'Rolled'}: ${n}. ${T.fillAll(c, res)}` : `Rolled ${n}: no row covers that number.`);
      ctx.rerender();
      // bring the result row into view inside the table
      const hi = document.querySelector(`.xtable[data-xt="${CSS.escape(x.t.id)}"] tr.hi`), wrap = hi?.closest('.ctable-wrap');
      if (hi && wrap) wrap.scrollTop = hi.offsetTop - wrap.clientHeight / 2 + hi.offsetHeight / 2;
      return;
    }
    case 'infnew': return ctx.infuse?.();
    case 'infend': {
      const i = (c.infused || []).findIndex(x => x.id === d.id); if (i < 0) return;
      const v = INF.view(c.infused[i]);
      if (!confirm(`End the infusion on ${v.name}?${c.infused[i].holder ? ` ${INF.holderName(c, c.infused[i].holder)} loses it.` : ''}`)) return;
      c.infused.splice(i, 1); ctx.toast(`${v.name} is no longer infused.`);
      return touch('infused');
    }
    case 'infatt': {
      c.infAttuned = c.infAttuned || {};
      if (c.infAttuned[d.key]) delete c.infAttuned[d.key]; else c.infAttuned[d.key] = true;
      return touch('infAttuned');
    }
    case 'notch': case 'repair': case 'awaken': return notchAct(c, d.act, d.key, Number(d.d) || 0, touch);
    case 'consolidate': c.coins = R.consolidateCoins(c.coins); ctx.toast('Coins consolidated.'); return touch('coins');
    case 'imgdel': setPath(c, d.p, ''); return touch(d.p);
    case 'abil': return ctx.openAbility(d.a);
    case 'scores': return ctx.openScores();
    case 'mastery': return ctx.mastery();
    case 'mprop': return ctx.masteryInfo(b.dataset.p);
    case 'eqpick': return ctx.pickEquipment(d.cat);
    case 'miattack': case 'miwear': { const m = (c.magicItems || []).find(x => x.cid === d.cid); if (m) ctx.useMagicGear(d.act, m); return; }
    case 'eqwear': case 'eqshield': case 'eqattack': { const r = c.inv[d.cat]?.[Number(d.i)]; if (r) ctx.useEquipment(d.act, r); return; }
    case 'libview': return ctx.viewEntry(d.id);
    case 'levelup': if (levelLocked(c)) { ctx.toast('Your DM allows each level up. Ask them at the table.'); return; } return ctx.levelUp();
    case 'optpick': return ctx.pickOption(d.group);
    case 'featpick': return ctx.pickFeature(d.key, d.name || '');
    case 'inknew': { const p = { id: uid(), strokes: [], updated: Date.now() }; c.inkPages = [...(c.inkPages || []), p]; stamp(c, 'inkPages'); ctx.save(c); return openInk(c, p.id); }
    case 'inkopen': return openInk(c, d.id);
    case 'optdel': {
      const o = L.get(d.id);
      if (!confirm(`Remove ${o?.name || 'this option'}? You can choose it again later.`)) return;
      c.options = (c.options || []).filter(p => p.id !== d.id); return touch('options');
    }
    case 'xpadd': {
      const n = parseInt(document.querySelector('#xpAdd')?.value, 10);
      if (!n) { ctx.toast('Type how much XP to add.'); return; }
      c.xp = (Number(c.xp) || 0) + n; stamp(c, 'xp'); ctx.save(c); ctx.rerender();
      ctx.toast(readyToLevel(c) ? `+${n} XP. Ready to level up!` : `+${n} XP.`); return;
    }
    case 'shortrest': return ctx.shortRest();
    case 'longrest': return ctx.longRest();
    case 'cbt': return combatRequest(c, d.k, d.t || '');
    case 'ip': {
      // In a fight, using the point is an interrupt: it asks the combat tracker to start this character's turn
      const cv = combatView(c);
      if (cv?.on && (c.ip || 'ready') === 'ready') {
        if (!cv.point) { ctx.toast('You can use your Interrupt Point right after an enemy finishes their turn, if you haven\'t acted this round.'); return; }
        return combatRequest(c, 'point');
      }
      const st = c.ip || 'ready'; c.ip = st === 'ready' ? 'spent' : 'ready'; return touch('ip'); }
    case 'cast': return ctx.cast(d.id, d.ritual === '1');
    case 'othercount': {
      if (isPlayer()) return;
      const set = new Set(c.otherCounts || []);
      set.has(d.id) ? set.delete(d.id) : set.add(d.id);
      c.otherCounts = [...set]; return touch('otherCounts');
    }
    case 'book': { // a Wizard's spellbook: taking a spell out also unprepares it
      const bk = new Set(c.spellbook || []);
      // out of the spellbook: no longer prepared as a Wizard spell (prepared as their other class, it stays)
      const wr = (c.classes || []).find(k => /^wizard$/i.test(L.get(k.clsId)?.name || k.name || ''));
      const asOther = c.prepAs?.[d.id] && c.prepAs[d.id] !== wr?.clsId;
      if (bk.has(d.id)) { bk.delete(d.id); if (!asOther && (c.mySpells || []).includes(d.id)) { c.mySpells = c.mySpells.filter(x => x !== d.id); stamp(c, 'mySpells'); } }
      else bk.add(d.id);
      c.spellbook = [...bk]; return touch('spellbook');
    }
    case 'mine': {
      const set = new Set(c.mySpells || []), was = c.prepAs?.[d.id] || '';
      // on two of their lists: prepared as the class the star was pressed for (switching class keeps it prepared)
      if (d.as && set.has(d.id) && was && was !== d.as) { c.prepAs = { ...c.prepAs, [d.id]: d.as }; stamp(c, 'prepAs'); return touch('mySpells'); }
      if (set.has(d.id)) { set.delete(d.id); if (was) { const pa = { ...c.prepAs }; delete pa[d.id]; c.prepAs = pa; stamp(c, 'prepAs'); } }
      else { set.add(d.id); if (d.as) { c.prepAs = { ...(c.prepAs || {}), [d.id]: d.as }; stamp(c, 'prepAs'); } }
      c.mySpells = [...set]; return touch('mySpells');
    }
    case 'spfilter': ctx.spellFilter = d.v; return ctx.rerender();
    case 'slot': {
      const m = M.ensureMagic(c), lvl = Number(d.l), have = M.casterInfo(c).slots[lvl - 1] || 0;
      m.slots[lvl] = Math.max(0, Math.min(have, (Number(m.slots[lvl]) || 0) + (d.on === '1' ? 1 : -1))); return touch('magic');
    }
    case 'pactslot': { const m = M.ensureMagic(c), have = M.casterInfo(c).pact.slots; m.pact = Math.max(0, Math.min(have, m.pact + (d.on === '1' ? 1 : -1))); return touch('magic'); }
    case 'sp': { const m = M.ensureMagic(c); const { max } = M.pointsLeft(c); m.spent = Math.max(0, Math.min(max, m.spent - Number(d.d))); return touch('magic'); }
    case 'otherspell': {
      const inp = document.querySelector('#otherSpell'); const sp = L.findByName('spell', inp?.value);
      if (!sp) { ctx.toast('Pick a spell from the suggestions.'); inp?.focus(); return; }
      c.otherSpells = [...new Set([...(c.otherSpells || []), sp.id])];
      c.mySpells = [...new Set([...(c.mySpells || []), sp.id])];
      stamp(c, 'otherSpells'); ctx.toast(`Added ${sp.name}.`); return touch('mySpells');
    }
    case 'otherdel': c.otherSpells = (c.otherSpells || []).filter(x => x !== d.id); c.mySpells = (c.mySpells || []).filter(x => x !== d.id); stamp(c, 'otherSpells'); return touch('mySpells');
    case 'ac': return ctx.openAc();
    // Look drawer
    case 'preset': c.theme.preset = d.v; return themeTouch(c, 'theme.preset');
    case 'accent': c.theme.accent = d.v; return themeTouch(c, 'theme.accent');
    case 'font': c.theme[d.w] = d.v; return themeTouch(c, `theme.${d.w}`);
    case 'frame': c.theme.frame = d.v; return themeTouch(c, 'theme.frame');
    case 'bgfit': c.theme.bg.fit = d.v; return themeTouch(c, 'theme.bg.fit');
    case 'bgdel': c.theme.bg.img = ''; return themeTouch(c, 'theme.bg.img');
    case 'lookclose': return ctx.closeLook();
  }
}

function themeTouch(c, path) { stamp(c, path); ctx.save(c); ctx.themeChanged(true); }
function themeInput(el, c, done) {
  const p = `theme.${el.dataset.themeK}`;
  setPath(c, p, el.type === 'range' ? Number(el.value) : el.value);
  stamp(c, p);
  ctx.save(c);
  ctx.themeChanged(!!done && el.type === 'color');
}

/* ---------- pictures: shrink before storing so sheets stay light enough to sync ---------- */
async function pickImage(input, c, path, maxEdge) {
  const file = input.files?.[0];
  if (!file) return;
  try {
    const url = await shrink(file, maxEdge, path === 'faction.symbol');
    setPath(c, path, url);
    stamp(c, path);
    ctx.save(c);
    if (path === 'theme.bg.img') ctx.themeChanged(true); else ctx.rerender();
  } catch {
    ctx.toast("That picture couldn't be opened. Try a JPG or PNG.");
  }
}
export function shrink(file, maxEdge, keepAlpha = false) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => {
      const s = Math.min(1, maxEdge / Math.max(img.width, img.height));
      const cv = document.createElement('canvas');
      cv.width = Math.round(img.width * s); cv.height = Math.round(img.height * s);
      cv.getContext('2d').drawImage(img, 0, 0, cv.width, cv.height);
      URL.revokeObjectURL(img.src);
      resolve(keepAlpha ? cv.toDataURL('image/png') : cv.toDataURL('image/jpeg', 0.82));
    };
    img.onerror = reject;
    img.src = URL.createObjectURL(file);
  });
}

export { applyTheme };
