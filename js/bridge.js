// The DM's device links the apps together.
//
// It reads Session Notes and the magic item app from your Google Drive (their private sync files),
// copies what each player should see onto their sheet, and writes a small party file
// (charsheet-party.json) that Session Notes and the Bestiary read for HP, AC and the sheet files.
import { db } from './db.js';
import * as L from './library.js';
import * as R from './rules.js';
import { stamp, hpOp } from './model.js';
import * as T from './tables.js';

const SN_FILE = 'session-notes-sync.json';
const MI_FILE = 'omnithel-items.json';
const BE_FILE = 'bestiary-sync.json';
export const PARTY_FILE = 'charsheet-party.json';
const DAY = 1440, DAWN = 6 * 60;

// What the last read found, for the Linked apps settings
export const sources = { sn: null, mi: null, seed: null, read: 0, error: '', miCounts: {}, miSaved: '', seedOk: null };

// The magic item app's item list: the DM's own library from their Drive (private), or the SRD list in the magic
// item app's data.js on the same site
const LIB_FILE = 'omnithel-items-library.json';
let libIo = null;
// The 2024 rules' SRD items (the magic item app's data2024.js), added to whichever list is in use
async function fetchSeedFile(name) {
  for (const path of [`../Magic-Items/${name}`, `../magic-items/${name}`]) {
    let r = null; try { r = await fetch(path, { cache: 'no-cache' }); } catch { r = null; }
    if (r?.ok) { const t = await r.text(); return JSON.parse(t.slice(t.indexOf('=') + 1).trim().replace(/;\s*$/, '')); }
  }
  return null;
}
async function withSrd2024(map) {
  try { const s = await fetchSeedFile('data2024.js'); for (const i of s?.items || []) if (!map.has(i.id)) map.set(i.id, i); } catch { /* the 2014 list still works */ }
  return map;
}
async function loadSeed(io = libIo) {
  if (io) libIo = io;
  if (sources.seed) return sources.seed;
  const seed = await loadSeedOnly();
  if (seed) await withSrd2024(seed);
  return seed;
}
async function loadSeedOnly() {
  if (libIo) {
    try {
      const lib = await libIo.readAppdata(LIB_FILE);
      if (lib?.app === 'omnithel-items-library' && Array.isArray(lib.items)) {
        sources.seed = new Map(lib.items.map(i => [i.id, i])); sources.seedOk = true; sources.seedAt = Date.now(); return sources.seed;
      }
    } catch (e) { if (e.auth) throw e; }
  }
  try {
    // GitHub Pages addresses follow the repository name's capitals (yours is Magic-Items); try both spellings
    let r = null;
    for (const path of ['../Magic-Items/data.js', '../magic-items/data.js']) {
      try { r = await fetch(path, { cache: 'no-cache' }); } catch { r = null; }
      if (r?.ok) break;
    }
    if (!r?.ok) { sources.seedOk = false; return null; }
    const t = await r.text();
    const json = t.slice(t.indexOf('=') + 1).trim().replace(/;\s*$/, '');
    const seed = JSON.parse(json);
    sources.seed = new Map(seed.items.map(i => [i.id, i])); sources.seedAt = Date.now();
    sources.seedOk = true;
    return sources.seed;
  } catch { sources.seedOk = false; return null; }
}

// DM: every item the magic item app knows (its list plus your own items and edits), for linking Replicate Magic Item options
export async function magicItemList() {
  const seed = await loadSeed();
  const st = sources.mi?.state || {};
  const items = new Map();
  if (seed) for (const [id, i] of seed) items.set(id, i);
  for (const c of st.custom || []) items.set(c.id, c);
  return [...items.entries()].map(([id, i]) => {
    const e = st.edits?.[id]; const x = e ? { ...i, ...e } : i;
    return { id, ...itemSnapOf(x) };
  }).filter(x => x.name).sort((a, b) => a.name.localeCompare(b.name));
}
// What a sheet needs of an item (never its value)
export function itemSnapOf(i) {
  const a = i.attune || {};
  return {
    name: i.name, type: [i.type, i.rarity].filter(Boolean).join(', '),
    attune: a.mode === 'required' ? `Requires attunement${a.by ? ` ${a.by}` : ''}` : a.mode === 'optional' ? 'Attunement optional' : '',
    desc: i.desc || '', weight: weightLb(i.weight),
  };
}
export { loadSeed };

const norm = s => String(s || '').toLowerCase().replace(/[^a-z0-9 ]/g, '').trim();
const firstWord = s => norm(s).split(' ')[0];
// Find the record in another app that is this character: the one carrying this character's permanent id.
// Only while that app hasn't joined the suite yet (none of its records carry an id) does the old way apply:
// a link set on this device, then the same name.
function matchBy(list, linkId, name, charId) {
  if (list.some(x => x.charId)) return (charId && list.find(x => x.charId === charId)) || null;
  if (linkId === 'none') return null;
  if (linkId) return list.find(x => x.id === linkId) || null;
  const n = norm(name), f = firstWord(name);
  return list.find(x => norm(x.name) === n) || (f ? list.find(x => firstWord(x.name) === f) : null) || null;
}

function snLivePcs(sn) { return (sn?.pcs || []).filter(p => !p.deleted); }
export function linkOptions() {
  return {
    sn: snLivePcs(sources.sn).map(p => ({ id: p.id, name: p.name })),
    mi: (sources.mi?.state?.pcs || []).map(p => ({ id: p.id, name: p.name })),
  };
}
export async function getLinks() { return (await db.getMeta('links')) || {}; }
export async function setLink(charId, app, id) {
  const links = await getLinks();
  links[charId] = { ...(links[charId] || {}), [app]: id };
  await db.setMeta('links', links);
}
export function resolvedLinks(c, links) {
  const l = links[c.id] || {};
  const sn = matchBy(snLivePcs(sources.sn), l.sn, c.name, c.id);
  const mi = matchBy(sources.mi?.state?.pcs || [], l.mi, c.name, c.id);
  return { sn, mi };
}

/* ---------- what a sheet shows from each app ---------- */
/* ---------- Loot the DM gave this character (Session Notes' Loot tab). Never its true value: only what they were told
   (an appraisal the DM revealed, which may not be the truth). Coins are their share. The sheet adds each find once. */
function lootView(sn, pc) {
  const out = [];
  for (const l of sn?.loot || []) {
    if (l.deleted || !l.given) continue;
    if (l.kind === 'coins') { const share = l.given.shares?.[pc.id]; if (share) out.push({ id: l.id, coins: share, place: l.place || '' }); continue; }
    if (l.given.to !== pc.id) continue;
    out.push({ id: l.id, name: l.name || 'Something', sec: l.sec || 'treasure', wt: Number(l.wt) || 0, qty: Math.max(1, Number(l.qty) || 1), desc: l.desc || '', eqId: l.eqId || '', shown: l.shown || '' });
  }
  return out;
}

function snView(sn, pc) {
  if (!pc) return null;
  const dis = new Map((sn.diseases || []).map(d => [d.id, d]));
  // A disease shows once symptoms start (on its own), or while incubating only if the DM revealed it
  const cases = (sn.cases || []).filter(cs => cs.pcId === pc.id && !cs.deleted
    && (['sick', 'declining'].includes(cs.state) || (cs.state === 'incubating' && cs.revealed)));
  const sv = pc.survival || {};
  return {
    pcId: pc.id,
    deaths: (pc.deaths || []).length,
    favorSpent: !!pc.favor?.spent,
    levelOk: Number(pc.levelOk) || 0,
    loot: lootView(sn, pc),
    survival: sv.hunger != null ? { hunger: sv.hunger, thirst: sv.thirst, fatigue: sv.fatigue } : null,
    // Only what's affecting them right now: every effect in force at the current stage (stages build on each
    // other), never the stages still to come, the save DC, or how their saves have gone
    diseases: cases.map(cs => {
      const d = dis.get(cs.diseaseId) || {};
      const stage = cs.state === 'incubating' ? 0 : Math.max(0, cs.stage || 0);
      return { id: cs.id, name: d.name || 'Disease', state: cs.state, effects: (d.stages || []).slice(0, stage) };
    }),
  };
}
const weightLb = w => { const m = /([\d.]+)\s*lb/i.exec(String(w || '')); return m ? Number(m[1]) : 0; };
function miView(mi, seed, holder) {
  if (!holder) return null;
  const st = mi.state || {};
  const items = new Map();
  if (seed) for (const [id, i] of seed) items.set(id, i);
  for (const c of st.custom || []) items.set(c.id, c);
  const get = id => { const i = items.get(id); const e = st.edits?.[id]; return i ? (e ? { ...i, ...e } : i) : null; };
  const held = (st.inv || []).filter(x => x.holder === holder.id);
  const list = held.map(x => {
    const i = get(x.itemId); if (!i) return null;
    const a = i.attune || {};
    // value deliberately left out: players shouldn't know what items are worth
    return {
      cid: x.cid, name: i.name, type: [i.type, i.rarity].filter(Boolean).join(', '),
      attune: a.mode === 'required' ? `Requires attunement${a.by ? ` ${a.by}` : ''}` : a.mode === 'optional' ? 'Attunement optional' : '',
      attuned: !!x.attuned, desc: i.desc || '', weight: weightLb(i.weight),
    };
  }).filter(Boolean);
  return { items: list, limit: Number(holder.limit) || 3, held: held.length };
}

// Dawn counter from Session Notes' clock (minutes; dawn is 6:00)
const dawnIndex = mins => Math.floor((Number(mins) - DAWN) / DAY);
function campaignOf(sn, pc) {
  const list = (sn?.campaigns || []).filter(c => !c.deleted);
  return list.find(c => c.id === pc?.campaignId) || list.sort((a, b) => (b.updatedAt || b.createdAt || 0) - (a.updatedAt || a.createdAt || 0))[0] || null;
}

/* ---------- the Bestiary: stat blocks for Wild Shape, familiars, companions ---------- */
// Its built-in SRD monsters live in srd-monsters.json on the same site; yours (and SRD ones you edited) in its Drive sync file.
let srdMonsters = null;
async function loadSrdMonsters() {
  if (srdMonsters) return srdMonsters;
  for (const path of ['../Bestiary/srd-monsters.json', '../bestiary/srd-monsters.json']) {
    try { const r = await fetch(path, { cache: 'no-cache' }); if (r.ok) { srdMonsters = await r.json(); return srdMonsters; } } catch { /* try the other spelling */ }
  }
  return null;
}
export const bestiary = { list: null, byId: new Map(), ok: null, mine: 0 };
async function loadBestiary(io) {
  const [srd, be] = await Promise.all([loadSrdMonsters(), io.readAppdata(BE_FILE).catch(e => { if (e.auth) throw e; return null; })]);
  if (!srd && !be) { bestiary.ok = false; return bestiary; }
  const gone = new Set((be?.deletedSrd || []).map(d => d.id));
  const byId = new Map();
  for (const m of srd || []) if (!gone.has(m.id)) byId.set(m.id, m);
  const mine = be?.app === 'bestiary' ? (be.monsters || []) : [];
  for (const m of mine) if (m?.id && m.name && !m.deleted) byId.set(m.id, m);
  bestiary.byId = byId; bestiary.list = [...byId.values()].sort((a, b) => a.name.localeCompare(b.name));
  bestiary.ok = true; bestiary.mine = mine.length;
  return bestiary;
}
export { loadBestiary };
export const crNum = cr => { const t = String(cr ?? '').trim(); if (t.includes('/')) { const [a, b] = t.split('/').map(Number); return b ? a / b : NaN; } return t === '' || t === '—' ? NaN : Number(t); };
// Just the stat block, without lore, pictures or the DM's notes
const SNAP_KEYS = ['id', 'name', 'size', 'type', 'subtype', 'alignment', 'ac', 'hp', 'hpFormula', 'speed', 'str', 'dex', 'con', 'int', 'wis', 'cha',
  'saves', 'skills', 'vulnerabilities', 'resistances', 'immunities', 'conditionImmunities', 'senses', 'languages', 'cr', 'pb',
  'traits', 'actions', 'bonusActions', 'reactions', 'source'];
export function snapOf(m) {
  const o = {};
  for (const k of SNAP_KEYS) if (m[k] !== undefined && m[k] !== '' && !(Array.isArray(m[k]) && !m[k].length)) o[k] = m[k];
  return o;
}
// The highest Wild Shape CR this character's classes ever reach, so a level up doesn't have to wait for your device
function wildCap(c) {
  let cap = NaN;
  for (const k of c.classes || []) for (const src of [L.get(k.clsId), L.get(k.subId)]) for (const col of src?.table || []) {
    if (!/wild shape max cr/i.test(col.name || '')) continue;
    for (const v of col.vals || []) { const n = crNum(v); if (Number.isFinite(n)) cap = Number.isFinite(cap) ? Math.max(cap, n) : n; }
  }
  return cap;
}
const isBeast = m => /^beast/i.test(String(m.type || '').trim());

/* ---------- the pass ---------- */
const sentBoons = new Map();
function newLiveKey() {
  const abc = 'abcdefghijklmnopqrstuvwxyz0123456789';
  return Array.from(crypto.getRandomValues(new Uint8Array(32)), b => abc[b % abc.length]).join('');
}
// io: { readAppdata(name), writeAppdata(name, data), sheetFileId(charId), folderId }
export async function runBridge(io) {
  sources.error = '';
  try {
    const [sn, mi] = await Promise.all([io.readAppdata(SN_FILE), io.readAppdata(MI_FILE)]);
    sources.sn = sn?.app === 'session-notes' ? sn : null;
    sources.mi = mi?.app === 'omnithel-items' ? mi : null;
    sources.miSaved = sources.mi?.stamp ? new Date(sources.mi.stamp).toLocaleString() : '';
  } catch (e) {
    if (e.auth || e.scope) throw e;
    sources.error = e.message; return { changed: [] };
  }
  if (sources.seed && Date.now() - (sources.seedAt || 0) > 10 * 60000) sources.seed = null; // pick up library changes now and then
  const seed = sources.mi ? await loadSeed(io) : null;
  if (seed && !sources.seedAt) sources.seedAt = Date.now();
  sources.read = Date.now();
  const links = await getLinks();
  const boons = L.all('boon');
  try { await loadBestiary(io); } catch (e) { if (e.auth) throw e; }
  const changed = [];
  const all = await db.all();
  // A character with no campaign yet joins the suite's current campaign (new characters, and everyone the first time)
  const cur = io.currentCampaignId || '';
  if (cur) for (const c of all) if (!c.campaignId) { c.campaignId = cur; stamp(c, 'campaignId'); await db.put(c); changed.push(c.name || 'a character'); }
  // the party roster players see (names only), so an artificer can hand an infused item to someone: their own campaign's party
  const roster = all.filter(c => c.name && (!cur || c.campaignId === cur)).map(c => ({ id: c.id, name: c.name })).sort((a, b) => a.name.localeCompare(b.name));
  if (JSON.stringify(L.tableSettings().party || []) !== JSON.stringify(roster)) await L.setTableSetting('party', roster);
  // infused items held by someone other than the artificer who made them
  const heldBy = new Map();
  for (const x of all) for (const inf of x.infused || []) {
    if (!inf.holder || inf.holder === x.id) continue;
    if (!heldBy.has(inf.holder)) heldBy.set(inf.holder, []);
    heldBy.get(inf.holder).push({ ...inf, key: `${x.id}:${inf.id}`, by: x.name || 'an artificer', byId: x.id });
  }
  for (const c of all) {
    let dirty = false;
    const put = (path, val) => {
      if (JSON.stringify(c[path] ?? null) === JSON.stringify(val ?? null)) return;
      c[path] = val; stamp(c, path); dirty = true;
    };
    // every character gets its own secret key for the live link (only this sheet's player and the DM know it)
    if (!c.liveKey) put('liveKey', newLiveKey());
    const { sn: pc, mi: holder } = resolvedLinks(c, links);
    const V = io.views || { snView, miView }; // the suite core's shared rules when available
    if (sources.sn) put('sn', V.snView(sources.sn, pc));
    // the Table Rules the DM shared in Session Notes (slide sets switched on for the players' sheets)
    if (sources.sn) put('tableRules', tableRules(sources.sn, pc?.campaignId || c.campaignId || ''));
    if (sources.mi) {
      const v = V.miView(sources.mi, seed, holder);
      sources.miCounts[c.id] = v ? { held: v.held, shown: v.items.length } : null;
      put('magicItems', v ? v.items : []);
      // a magic item bought in a shop sat in the inventory as a placeholder: its real card is here now, so it goes
      if (v) {
        const names = v.items.map(m => String(m.name || '').toLowerCase());
        const arrived = r => r.fromShop && names.some(n => n === String(r.name).toLowerCase() || n.startsWith(String(r.name).toLowerCase()));
        for (const [k, rows] of Object.entries(c.inv || {})) {
          const keep = (rows || []).filter(r => !arrived(r));
          if (keep.length !== (rows || []).length) { c.inv[k] = keep; stamp(c, `inv.${k}`); dirty = true; }
        }
        // a potion or scroll bought in a shop waited in Consumables
        const ck = (c.consumables || []).filter(r => !(r.magic && arrived(r)));
        if (ck.length !== (c.consumables || []).length) { c.consumables = ck; stamp(c, 'consumables'); dirty = true; }
      }
      if (v && Number(c.attuneMax) !== v.limit) { c.attuneMax = v.limit; stamp(c, 'attuneMax'); dirty = true; }
    }
    // Boons the DM gave this character (or the whole party)
    const mine = boons.filter(b => b.given === 'party' || (Array.isArray(b.given) && b.given.includes(c.id)));
    // with what each does to the numbers (read from its text by the suite core), so the sheet applies it
    const boonList = mine.map(b => ({ id: b.id, name: b.name, text: b.desc || '', dawnTemp: Number(b.dawnTemp) || 0, fx: io.views?.boonFx ? io.views.boonFx(b) : [] }));
    put('boons', boonList);
    // boons reach the player's sheet at once over the live link (only when they changed)
    if (io.live && c.liveKey) {
      const k = JSON.stringify(boonList);
      if (sentBoons.get(c.id) !== k) { sentBoons.set(c.id, k); io.live.channel(c.liveKey, 'boons', { boons: boonList }); }
    }
    // Dawn effects: temp HP when Session Notes' clock passes dawn (never stacks: keeps the higher)
    const camp = campaignOf(sources.sn, pc);
    if (camp && camp.current != null) {
      const idx = dawnIndex(camp.current);
      c.boonDawn = c.boonDawn || {};
      for (const b of mine.filter(b => Number(b.dawnTemp) > 0)) {
        const last = c.boonDawn[b.id];
        if (last == null || idx < last) { c.boonDawn[b.id] = idx; stamp(c, 'boonDawn'); dirty = true; continue; }
        if (idx > last) {
          hpOp(c, { k: 'temp', n: Number(b.dawnTemp), by: `boon:${b.id}` });
          c.boonDawn[b.id] = idx; stamp(c, 'boonDawn'); dirty = true;
        }
      }
    }
    const held = heldBy.get(c.id) || [];
    if (held.length || (c.infusedHeld || []).length) put('infusedHeld', held);
    // Bestiary stat blocks: every beast a Wild Shaper could take, and fresh copies of the creatures you gave them
    if (bestiary.ok) {
      const cap = wildCap(c);
      const wild = Number.isFinite(cap) && cap > 0 ? bestiary.list.filter(m => isBeast(m) && crNum(m.cr) <= cap).map(snapOf) : [];
      if (wild.length || (c.wildBeasts || []).length) put('wildBeasts', wild);
      if ((c.creatures || []).length) {
        const next = c.creatures.map(x => { const m = bestiary.byId.get(x.monId); return m ? { ...x, snap: snapOf(m) } : x; });
        put('creatures', next);
      }
    }
    if (dirty) { await db.put(c); changed.push(c.name || 'a character'); }
  }
  if (sources.mi) await handOver(all, sources.mi, changed);
  return { changed };
}

// A magic item given to someone else in the Magic Items app takes what's tied to it along: what's inside it (a Bag of
// Holding's contents), its charges left, whatever was put inside it. When it's gone from the Magic Items app altogether
// (destroyed, removed), those go too. An item held by someone without a sheet (the party stash) keeps them where they are.
async function handOver(all, mi, changed) {
  const inv = mi.state?.inv || [];
  const exists = new Set(inv.map(x => x.cid));
  const holderOf = new Map(); // cid -> character now holding it (by its card on their sheet)
  for (const c of all) for (const m of c.magicItems || []) holderOf.set(m.cid, c);
  const touched = new Set();
  const cidOfKey = k => (String(k).startsWith('mi:') ? String(k).split(':')[1] : '');
  for (const c of all) {
    const moves = [];
    for (const k of Object.keys(c.bags || {})) { const cid = cidOfKey(k); if (cid) moves.push(['bags', k, cid]); }
    for (const cid of Object.keys(c.charges || {})) moves.push(['charges', cid, cid]);
    // a magic item put inside another: if either one left this character, it's just carried again
    for (const [cid, k] of Object.entries(c.inside || {})) {
      const host = cidOfKey(k);
      if ((host && holderOf.get(host) !== c) || holderOf.get(cid) !== c) { delete c.inside[cid]; stamp(c, 'inside'); touched.add(c); }
    }
    for (const [what, k, cid] of moves) {
      if (holderOf.get(cid) === c) continue; // still here
      const to = holderOf.get(cid);
      if (!exists.has(cid)) { delete c[what][k]; stamp(c, what); touched.add(c); continue; } // destroyed or removed
      if (!to) continue; // held by someone without a sheet: keep it here until it comes back
      const val = c[what][k];
      to[what] = { ...(to[what] || {}) };
      if (what === 'bags') to.bags[k] = [...(to.bags[k] || []), ...(val || [])];
      else to[what][k] = val;
      delete c[what][k];
      stamp(c, what); stamp(to, what); touched.add(c); touched.add(to);
    }
  }
  for (const c of touched) { await db.put(c); if (!changed.includes(c.name || 'a character')) changed.push(c.name || 'a character'); }
}

// The write-ups the DM shared from Session Notes' Slides, for one campaign, in the DM's order
function tableRules(sn, campaignId) {
  return (sn.slides || []).filter(s => !s.deleted && s.campaignId === campaignId && s.rules?.on && String(s.rules.text || '').trim())
    .sort((a, b) => (a.order ?? 0) - (b.order ?? 0) || (a.createdAt || 0) - (b.createdAt || 0))
    .map(s => ({ id: s.id, title: s.title || 'Table rule', text: s.rules.text, at: s.rules.at || s.updatedAt || 0 }));
}

// The party file other apps read: one line per character with the numbers they need
export async function writeParty(io) {
  const links = await getLinks();
  // a sheet with no name yet isn't a character for the other apps (it would show up there as "Unnamed")
  const chars = (await db.all()).filter(c => String(c.name || '').trim()).map(c => {
    const { sn, mi } = resolvedLinks(c, links);
    return {
      id: c.id, fileId: io.sheetFileId(c.id) || '', name: c.name || '', player: c.player || '', campaignId: c.campaignId || '', liveKey: c.liveKey || '',
      level: R.totalLevel(c), classes: (c.classes || []).filter(k => k.name).map(k => `${k.name} ${k.level}`).join(' / '),
      race: c.race || '', maxHp: Number(c.hp?.max) || 0, hp: Number(c.hp?.cur) || 0, temp: Number(c.hp?.temp) || 0,
      ac: R.armorClass(c).withTemp, pp: R.passivePerception(c), pi: R.passiveInsight(c), ip: c.ip || 'ready', exhaustion: Number(c.exhaustion) || 0,
      snPcId: sn?.id || '', miPcId: mi?.id || '',
      // for the DM's character arcs (Session Notes): the Character tab's Backstory and goals
      story: { backstory: c.notes || '', goalsPlayer: c.goalsPlayer || '', goalsChar: c.goalsChar || '' },
    };
  });
  await io.writeAppdata(PARTY_FILE, { app: 'charsheet-party', v: 1, updated: Date.now(), folderId: io.folderId || '', chars });
}
