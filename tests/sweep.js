/* Whole-card-pool parser sweep for the Layer Inspector.
   Runs under macOS's built-in JavaScriptCore shell (jsc) or Node — no DOM, no network.
   Driven by tests/sweep.py; not loaded by index.html.

   Usage:  <engine> tests/sweep.js -- <scripts.json> <cards.json>
   Output: one line per card face, prefixed "@@SWEEP ", holding
     { name, face, layout, typeLine, nEffects, errors[], nonsense[], sentences[] }
     sentences[]: { ctx, text, line, covered, probes?, dead?[{ k, what }] }
     subject?[]:  { ctx, text, rows[{ k, what, verdict, hit, tried?, hitAfter?, msg? }] }

   For every face it (1) adds the card through the real add pipeline next to a vanilla
   2/2 and points its targeted effects at that creature, (2) fires every triggered and
   activated ability the way the site's buttons do, (3) evaluates the board after each
   step, and (4) for every sentence of rules text, re-parses with that sentence removed.
   A sentence whose removal leaves the parsed effects unchanged produced no effect.
   (5) A sentence that did produce an effect is probed part by part (see probeSentence).
   (6) A sentence whose subject is a group of permanents is probed for who it reaches, on a
       board of witnesses (see probeSubject); rec.subject holds every check made.
   (7) An Aura's or Equipment's "enchanted / equipped …" sentence is probed attached to a
       witness of each side and unattached (see attachedFace); its checks go in rec.subject.
   (8) A sentence that produced an effect is checked against the layers its own words call for
       (see layerJudge); sentences[].ly = { g: layers made, a: layers allowed, b?: findings }.
       Each word swapped and clause removed in (5) is checked against its own layers
       (see probeSentence); sentences[].lyw = [{ k: 'word' | 'clause', kind, what, layer, want, tried }].
   (10) A sentence of a fired ability or spell whose subject is a target the site lets you pick
       ("Target creature gets …", "that creature / it / each of them …" after it; one of several
       targets on its slot's picker; a mode's on the picker the Modes pop-up leaves) is judged on
       each pick (see targetFace); its checks go in rec.subject.
   (9) The card as printed, and each ability as fired in full, is checked for printed lines the
       parser joined or lost (see lineJoins); rec.lines = [{ ctx, k, line, into, printed, working, events }].
   (11) A text that names no group of permanents, with nothing picked and nothing attached, must
       leave every witness as it was (see nobodyElseFace); its checks go in rec.subject.
   (12) A sentence with two subjects ("Alandra and Drakes you control each get …") must leave the
       board as the two written apart do (see joinedFace); its checks go in rec.subject. */

/* ─── Engine shims (same as tests/harness.js) ─── */
var _args;
if (typeof load === 'function' && typeof readFile === 'function') {
  _args = Array.prototype.slice.call(arguments);
} else {
  const fs = require('fs'), vm = require('vm');
  globalThis.readFile = (p) => fs.readFileSync(p, 'utf8');
  globalThis.load = (p) => vm.runInThisContext(fs.readFileSync(p, 'utf8'), { filename: p });
  globalThis.print = (...a) => console.log(...a);
  _args = process.argv.slice(2).filter(a => a !== '--');
}

const DUMMY = {
  name: 'Sweep Dummy', layout: 'normal', type_line: 'Creature — Bear', oracle_text: '',
  mana_cost: '{1}{G}', cmc: 2, power: '2', toughness: '2', colors: ['G'], color_identity: ['G'], keywords: [],
};

const X_VALUE = 2;
// The permanent's abilities have X already substituted; oracle lines still say X.
const withX = (s) => s.replace(/\bX\b/g, String(X_VALUE));

/* ─── Sentence splitting ─── */
// Splits on newlines and on sentence-ending periods outside double quotes.
// Returns [{ start, end, line, text }] with offsets into the input.
function splitSentences(text) {
  const out = [];
  let line = 0, start = 0, inQuote = false;
  const push = (end) => {
    const raw = text.slice(start, end);
    if (raw.trim()) out.push({ start, end, line, text: raw.trim() });
    start = end;
  };
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (c === '\n') { push(i); start = i + 1; line++; inQuote = false; continue; }
    if (c === '"' || c === '“' || c === '”') { inQuote = !inQuote; }
    if (inQuote) continue;
    // ("Ms. Marvel gains …" is one sentence, and so is "Whenever U.S.S. Prometheus deals …":
    // a dot closing two or more dotted capitals is an abbreviation's, before a capitalized word.
    // The text here still has the card's name, which the site replaces before it splits anything.
    // Blind spot: such an abbreviation ending a sentence, "named S.N.O.T. If you do", an Un-card.)
    const endsHere = (c === '.' || (c === '"' && text[i - 1] === '.')) && text[i + 1] === ' ' &&
      !(c === '.' && /\b(?:Ms|Mrs|Mr|Dr)$/.test(text.slice(Math.max(0, i - 4), i))) &&
      !(c === '.' && /(?:^|[^\p{L}\p{N}.])(?:\p{Lu}\.){1,}\p{Lu}$/u.test(text.slice(Math.max(0, i - 12), i)) && /^ \p{Lu}/u.test(text.slice(i + 1, i + 3)));
    if (endsHere) push(i + 1);
  }
  push(text.length);
  return out;
}

function removeSpan(text, s) {
  return (text.slice(0, s.start) + text.slice(s.end))
    .split('\n').map(l => l.replace(/\s{2,}/g, ' ').trim())
    // A line reduced to a bare cost / trigger condition no longer says anything.
    .filter(l => l && !/^[^.]*[:,—]$/.test(l))
    .join('\n');
}

/* ─── Effect signatures ─── */
function _sigVal(v) {
  if (typeof v === 'function') return '"[fn]"';
  if (v instanceof Map || v instanceof Set) return '"[coll]"';
  if (Array.isArray(v)) return '[' + v.map(_sigVal).join(',') + ']';
  if (v && typeof v === 'object') {
    return '{' + Object.keys(v).sort().filter(k => v[k] !== undefined && k[0] !== '_')
      .map(k => k + ':' + _sigVal(v[k])).join(',') + '}';
  }
  if (typeof v === 'string') return JSON.stringify(v.replace(/\b(?:c|trig|act|spell|perm)_[\w]+/g, '@'));
  return String(v);
}
// What the layer probe compares: the effects without the inert ones that only carry a picker or
// track an attachment (never applied, engine-deps.js).
const _isInertEffect = (e) => !!(e._isAttachTracker || e._isAttachHolder || e._attachMarker || e._phaseMarker || e._faceMarker || e._tapMarker || e._ringMarker || e._emblemMarker || e._playerRule);
function layerSigs(effs) { return effectSigs(effs.filter(e => !_isInertEffect(e))); }
function effectSigs(effs) {
  // (What the emblem The Ring gives is the emblem's, not the sentence's that tempts: ringFace.)
  return effs.filter(e => !/^emblem_/.test(e.sourceId || '')).map(e => [e.layer, e.type, e.scope, e.selfTarget ? 'self' : '', e.asLongAsCondition ? 'cond' : '',
    e.duration || '', _sigVal(e.params || {})].join('|')).sort().join('\n');
}

/* ─── Probing inside a sentence ───
   A sentence that produced an effect can still have a part the parser never read
   ('It's goaded … and it gains "…"' with the quoted ability dropped). Two probes, neither
   of which calls the parser to decide what the text says:
     parts   - every number of a +N/+N or N/N, keyword of a granted list, quoted ability,
               type word and colour word is swapped for a different one of its kind;
     clauses - every "and …" / ", …" clause with its own verb is removed.
   A swap or removal that leaves the parsed effects unchanged marks a part that was not read. */
const P_KEYWORDS = ['first strike', 'double strike', 'flying', 'deathtouch', 'defender', 'haste', 'hexproof',
  'indestructible', 'lifelink', 'menace', 'reach', 'trample', 'vigilance', 'flash', 'shroud', 'fear', 'intimidate',
  'skulk', 'shadow', 'horsemanship', 'flanking', 'infect', 'wither', 'prowess', 'banding', 'phasing', 'changeling',
  'devoid', 'convoke', 'delve', 'cascade', 'exalted', 'undying', 'persist', 'storm', 'islandwalk', 'swampwalk',
  'forestwalk', 'mountainwalk', 'plainswalk'];
const P_KW = '(?:' + P_KEYWORDS.join('|') + ')';
const P_COLORS = ['white', 'blue', 'black', 'red', 'green'];
const P_CARD_TYPES = ['artifact', 'creature', 'enchantment', 'land', 'planeswalker'];
const P_NOT_EFFECT = [
  /\bcreates?\b.*/gi,
  /^\s*(?:when(?:ever)?|at)\b[^,]*,/gi,
  /^\s*until [^,.]*,/gi,
  /\bas though\b[^,.]*/gi,
  /\bwhere \d+ is\b[^.]*/gi,                                  // "where X is …" once X has a value
  /\byour choice of\b.*/gi,                                   // offered as options, parsed one by one
  /[+\-\u2212]\d+\/[+\-\u2212]\d+ or [+\-\u2212]\d+\/[+\-\u2212]\d+/gi,
  /\b(?:as long as|if|unless|while|for each|where x is|equal to|except|instead of|rather than)\b[^,.]*/gi,
  /\b(?:that|which|who)\s+(?:has|have|had|is|are|was|were|isn't|aren't|shares?|became|becomes?)\b[^,.]*/gi,
  /\b(?:doesn't|don't|does not|do not) have\b[^,.]*/gi,
];
const P_BECOMES_NOT = /^(?:tapped|untapped|blocked|unblocked|the target|a target|targeted|the monarch|attached|unattached|renowned|monstrous|day\b|night\b|saddled|crewed|suspected|goaded|plotted|prepared|solved|unlocked|locked|exerted|(?:an? )?cop(?:y|ies)\b|the color|the basic land type|that type|the chosen|your choice)/i;
const P_TAIL = /\s+(?:until end of turn|until your next turn|until the end of your next turn|this turn|for as long as [^."]*|for the rest of the game)\s*\.?\s*$/i;
const P_CLAUSE_HEAD = /^(?:(?:it|they|that \w+|those \w+|each \w+|this \w+)\s+)?(?:it's|they're|gets?|gains?|ha(?:s|ve)|loses?|becomes?|is|are|can't|doesn't|don't|must)\b/i;
const P_OWN_SUBJECT = /^(?:it|they|that|those|each|this|it's|they're)\b/i;

const _blank = (s) => s.replace(/[^\n]/g, ' ');
// The sentence with quoted runs and everything that only describes (conditions, counts,
// token descriptions) blanked out, offsets unchanged. Quoted runs are returned separately.
function _effectMask(text) {
  const quotes = [];
  let m = text.replace(/["“][^"”]*["”]/g, (q, at) => { quotes.push({ a: at, b: at + q.length }); return '\u0001'.repeat(q.length); });
  for (const re of P_NOT_EFFECT) m = m.replace(re, _blank);
  return { m, quotes: quotes.filter(q => m[q.a] === '\u0001') };
}

let _subtypeKind = null;
function _subtypeOf(word) {
  if (!_subtypeKind) {
    _subtypeKind = new Map();
    for (const k of ['creatureTypes', 'landTypes', 'artifactTypes', 'enchantmentTypes']) for (const t of TypeCatalog[k]) if (!_subtypeKind.has(t)) _subtypeKind.set(t, k);
  }
  return _subtypeKind.get(word);
}
const P_SWAP_SUBTYPE = { creatureTypes: ['Goblin', 'Elf'], landTypes: ['Island', 'Forest'], artifactTypes: ['Clue', 'Food'], enchantmentTypes: ['Shrine', 'Curse'] };
const _other = (list, not) => list.find(x => !not.includes(x.toLowerCase()));

// Every swappable part of one sentence: [{ k, what, a, b, to }] with offsets into the sentence.
function sentenceParts(text) {
  const { m, quotes } = _effectMask(text);
  const lower = text.toLowerCase(), parts = [];
  let x;
  // +N/+N, each number on its own.
  const mod = /([+\-−])(\d+|X)\/([+\-−])(\d+|X)(?!\s*counter)/g;
  while ((x = mod.exec(m))) {
    // (An X stays: its value comes from elsewhere in the text, so a swap says nothing.)
    const p0 = x.index + 1, t0 = x.index + x[1].length + x[2].length + 2;
    if (x[2] !== 'X') parts.push({ k: 'power', what: x[0], a: p0, b: p0 + x[2].length, to: x[2] === '7' ? '8' : '7' });
    if (x[4] !== 'X') parts.push({ k: 'toughness', what: x[0], a: t0, b: t0 + x[4].length, to: x[4] === '9' ? '8' : '9' });
  }
  // N/N after "becomes" or "base power and toughness".
  const setPt = /(?<![+\-−\d\/])(\d+)\/(\d+)(?![\d\/])/g;
  while ((x = setPt.exec(m))) {
    if (!/\bbecomes?\b|\bbase power and toughness\b/i.test(m.slice(0, x.index))) continue;
    parts.push({ k: 'base power', what: x[0], a: x.index, b: x.index + x[1].length, to: x[1] === '7' ? '8' : '7' });
    const t0 = x.index + x[1].length + 1;
    parts.push({ k: 'base toughness', what: x[0], a: t0, b: t0 + x[2].length, to: x[2] === '9' ? '8' : '9' });
  }
  // Keywords of a granted list ("with" only describes, except after "becomes").
  const list = new RegExp('\\b(gains?|ha(?:s|ve)|loses?|with)\\s+(?:both\\s+)?(' + P_KW + '(?:(?:,\\s+(?:and\\s+)?|\\s+and\\s+|\\s+or\\s+)' + P_KW + ')*)\\b(?!\\s+(?:from|counters?)\\b)', 'gi');
  while ((x = list.exec(m))) {
    if (/^with$/i.test(x[1]) && !/\bbecomes?\b/i.test(m.slice(0, x.index))) continue;
    const at = x.index + x[0].length - x[2].length, one = new RegExp('\\b' + P_KW + '\\b', 'gi');
    let y;
    while ((y = one.exec(x[2]))) parts.push({ k: 'keyword', what: y[0], a: at + y.index, b: at + y.index + y[0].length, to: _other(['reach', 'flying', 'haste'], lower) || 'shroud' });
  }
  // "Protection from <color>".
  const prot = new RegExp('\\bprotection from (?:\\w+ and from )?(' + P_COLORS.join('|') + ')\\b', 'gi');
  while ((x = prot.exec(m))) {
    if (!/\b(?:gains?|ha(?:s|ve)|loses?)\b/i.test(m.slice(0, x.index))) continue;
    const at = x.index + x[0].length - x[1].length;
    // (A sentence naming all five colours — Dominaria's Judgment — leaves none to swap in; the
    // swap takes the colour from another of its own grants, which changes the effects all the same.)
    const to = _other(P_COLORS, lower) || P_COLORS.find(c => c !== x[1].toLowerCase());
    parts.push({ k: 'keyword', what: 'protection from ' + x[1], a: at, b: at + x[1].length, to });
  }
  // Quoted abilities that something gains or has.
  for (const q of quotes) {
    if (!/\b(?:gains?|ha(?:s|ve)|loses?)\b[^.:]*$/i.test(m.slice(0, q.a))) continue;
    const inner = text.slice(q.a + 1, q.b - 1);
    parts.push({ k: 'quoted ability', what: text.slice(q.a, q.b), a: q.a + 1, b: q.b - 1, to: /Add \{C\}\{C\}/.test(inner) ? '{T}: Draw a card.' : '{T}: Add {C}{C}.' });
  }
  // Type and colour words after "becomes" / "is (also) a …".
  const region = /\b(?:becomes?|(?:is|are|it's|they're)(?:\s+(?:also|still|now))?(?=\s+(?:an?\s+)?[^.,]*\b(?:artifacts?|creatures?|enchantments?|lands?|white|blue|black|red|green|colorless)\b))\s+/gi;
  while ((x = region.exec(m))) {
    const from = x.index + x[0].length;
    const rest = m.slice(from);
    if (/^the\b/i.test(rest) || (/^becomes?/i.test(x[0]) && P_BECOMES_NOT.test(rest))) continue;
    const stop = rest.search(/,|\.|\u0001|\s+(?:with|until|in addition|and\s+(?:it\s+|they\s+)?(?:gets?|gains?|ha(?:s|ve)|loses?|is|are|becomes?|can't)|that's|that are|for as long)\b/i);
    const seg = m.slice(from, stop < 0 ? m.length : from + stop);
    const word = /[A-Za-z][A-Za-z'\-]*/g;
    let w;
    while ((w = word.exec(seg))) {
      const lw = w[0].toLowerCase(), a = from + w.index, b = a + w[0].length;
      if (P_COLORS.includes(lw)) parts.push({ k: 'color', what: w[0], a, b, to: _other(P_COLORS, lower) || 'white' });
      // ("It's an Aura enchantment with enchant creature you control": the two words and the enchant ability go together, CR 303.4a; no other word fits there.)
      else if (/^(?:Aura )?enchantment with enchant\b/.test(text.slice(a)) && /\bAura (?:enchantment )?$/.test(text.slice(0, a) + (w[0] === 'Aura' ? 'Aura ' : ''))) continue;
      else if (P_CARD_TYPES.includes(lw)) parts.push({ k: 'card type', what: w[0], a, b, to: _other(['enchantment', 'artifact', 'planeswalker'], lower) });
      else if (/^[A-Z]/.test(w[0]) && a > 0) {
        const kind = _subtypeOf(w[0]) || _subtypeOf(w[0].replace(/s$/, ''));
        if (kind) parts.push({ k: 'subtype', what: w[0], a, b, to: P_SWAP_SUBTYPE[kind].find(t => !text.includes(t)) || 'Wall' });
      }
    }
  }
  return parts;
}

// Every removable clause of one sentence: [{ what, a, b, cap }]; removing [a, b) drops the clause.
function sentenceClauses(text) {
  const { m } = _effectMask(text);
  const tail = m.match(P_TAIL);
  const end = tail ? tail.index : text.replace(/[\s.]+$/, '').length;
  const body = m.slice(0, end);
  const cuts = [];   // { sepAt, at } accepted separators
  const sep = /,\s+and\s+|\s+and\s+|,\s+then\s+|,\s+/gi;
  let x;
  while ((x = sep.exec(body))) {
    const prevAt = cuts.length ? cuts[cuts.length - 1].at : 0;
    if (!body.slice(prevAt, x.index).trim()) continue;
    if (P_CLAUSE_HEAD.test(body.slice(x.index + x[0].length))) cuts.push({ sepAt: x.index, at: x.index + x[0].length });
  }
  if (!cuts.length) return [];
  const out = [];
  cuts.forEach((c, i) => {
    const b = i + 1 < cuts.length ? cuts[i + 1].sepAt : end;
    out.push({ what: text.slice(c.at, b).trim(), a: c.sepAt, b });
  });
  // The first clause: whole when the next one names its own subject, else from its verb on.
  const first = body.slice(0, cuts[0].sepAt), start = first.search(/\S/);
  if (P_OWN_SUBJECT.test(body.slice(cuts[0].at))) {
    out.unshift({ what: text.slice(start, cuts[0].sepAt).trim(), a: start, b: cuts[0].at, cap: start === 0 });
  } else {
    const v = first.search(/\b(?:gets?|gains?|ha(?:s|ve)|loses?|becomes?|is|are)\b/i);
    if (v >= 0) out.unshift({ what: text.slice(v, cuts[0].sepAt).trim(), a: v, b: cuts[0].at });
  }
  return out;
}

const P_RESTATES_SET = /^(?:(?:it|they)\s+)?loses?\s+all\s+other\s+card\s+types$/i;
// The layer each swappable word of a sentence belongs to (sentenceParts kinds), for the layer
// check of a swap: what changes when one word is swapped must be in that word's layer.
const L_PART_LAYER = { power: ['7c'], toughness: ['7c'], 'base power': ['7b'], 'base toughness': ['7b'], keyword: ['6'],
  'quoted ability': ['6'], color: ['5'], 'card type': ['4'], subtype: ['4'] };
// The layers whose effects differ between two layer signatures (either side).
function _layersChanged(a, b) {
  const count = (sigs) => { const c = new Map(); for (const l of sigs ? sigs.split('\n') : []) c.set(l, (c.get(l) || 0) + 1); return c; };
  const ca = count(a), cb = count(b), out = new Set();
  for (const [l, n] of ca) if (n !== (cb.get(l) || 0)) out.add(l.split('|')[0]);
  for (const [l, n] of cb) if (n !== (ca.get(l) || 0)) out.add(l.split('|')[0]);
  return out;
}
// One clause of a sentence (sentenceClauses) as a sentence of its own: the sentence's subject
// unless the clause names its own, the clause, and the sentence's duration.
function clauseAlone(text, c) {
  const m = _effectMask(text).m, tm = m.match(P_TAIL);
  const tail = tm ? text.slice(tm.index).trim() : '';
  const v = m.search(/\b(?:gets?|gains?|ha(?:s|ve)|loses?|becomes?|is|are)\b/i);
  const head = c.cap || P_OWN_SUBJECT.test(c.what) || v < 0 ? '' : text.slice(0, v);
  let out = (head + ' ' + c.what.replace(/[\s.,]+$/, '') + (tail ? ' ' + tail.replace(/\.?$/, '') : '') + '.').replace(/\s{2,}/g, ' ').trim();
  return out.replace(/^[a-z]/, ch => ch.toUpperCase());
}
// unit: the text that gets re-parsed; s: one of its sentences; effsOf(text) re-parses and returns
// the effects; baseEffs are the unit's own.
// Returns { n: probes made, dead: [{ k, what, tried }], wrong: [{ k, kind, what, layer, want, tried }] }:
// tried is the sentence as re-parsed. wrong is the layer check inside the sentence: layerJudge
// allows a layer if any word of the sentence calls for it, so an effect a word made in a layer
// that another word of the sentence calls for passes it. Here each swapped word must change only
// its own layer, and each "and ..." clause removed must take only effects its own words call for.
function probeSentence(unit, s, effsOf, baseEffs, extra) {
  const lead = unit.slice(s.start, s.end).search(/\S/), at = s.start + Math.max(0, lead);
  const text = unit.slice(at, s.end);
  const baseSigs = effectSigs(baseEffs), baseLayer = layerSigs(baseEffs);
  const variant = (changed) => { try { const e = effsOf(changed); return { s: effectSigs(e), l: layerSigs(e) }; } catch (e) { return null; } };
  // A copy's exceptions are part of what it copies (CR 707.9b): any word of it may be layer 1.
  const isCopy = /\bcop(?:y|ies) of\b/i.test(_effectMask(text).m);
  const dead = [], gone = [], wrong = [];
  let n = 0, alone = null;
  for (const c of sentenceClauses(text)) {
    // "… is a Vehicle artifact with crew 5 and it loses all other card types" (Swift
    // Reconfiguration): with no "in addition", "is a <card type>" already replaces the card
    // types (CR 205.1a), so this clause is read whether or not it is there.
    if (P_RESTATES_SET.test(c.what) && !/\bin addition\b/i.test(text)) continue;
    n++;
    let rest = text.slice(0, c.a) + text.slice(c.b);
    if (c.cap) rest = rest.replace(/^\s*[a-z]/, ch => ch.toUpperCase());
    rest = rest.replace(/\s{2,}/g, ' ').replace(/\s+\./g, '.');
    const v = variant(unit.slice(0, at) + rest + unit.slice(s.end));
    if (v && v.s === baseSigs) { dead.push({ k: 'clause', what: c.what, tried: rest.trim() }); gone.push(c); continue; }
    if (!v) continue;
    // The clause's own effects: those it takes with it (an effect of another clause that only
    // changed is not its own, _addedEffects).
    const { allow } = layerWords(c.what, 'clause', false);
    if (!allow.size) continue;
    if (isCopy) allow.add('1');
    for (const l of extra || []) allow.add(l);
    // A later sentence that points back ("It's a Dragon …") lives or dies with this one.
    for (const t of laterTexts(unit, s)) for (const l of layerWords(t, 'clause', false).allow) allow.add(l);
    const off = _addedEffects(baseLayer, v.l).filter(e => !e.changed && !allow.has(e.layer));
    if (!off.length) continue;
    // Taking the clause out can also leave the rest unread ("Each other non-Aura enchantment is a
    // creature … and has base power …", Opalescence: no base P/T for a noncreature). So the clause
    // is parsed alone, with the sentence's subject and duration: only what it makes then is its own.
    if (!alone) alone = { gone: variant(unit.slice(0, at) + unit.slice(s.end)) };
    const own = clauseAlone(text, c);
    const va = alone.gone && variant(unit.slice(0, at) + own + unit.slice(s.end));
    if (!va) continue;
    const seen = new Set();
    for (const e of _addedEffects(va.l, alone.gone.l)) {
      if (e.changed || allow.has(e.layer) || seen.has(e.layer) || !off.some(o => o.layer === e.layer)) continue;
      seen.add(e.layer);
      wrong.push({ k: 'clause', kind: 'clause', what: c.what, layer: e.layer, type: e.type, want: [...allow].sort().join(' '), tried: own });
    }
  }
  for (const p of sentenceParts(text)) {
    if (gone.some(c => p.a >= c.a && p.b <= c.b)) continue;   // already reported with its clause
    n++;
    const tried = text.slice(0, p.a) + p.to + text.slice(p.b);
    const v = variant(unit.slice(0, at + p.a) + p.to + unit.slice(at + p.b));
    if (v && v.s === baseSigs) { dead.push({ k: p.k, what: p.what, tried: tried.trim() }); continue; }
    if (!v || !L_PART_LAYER[p.k]) continue;
    const want = new Set(L_PART_LAYER[p.k].concat(isCopy ? ['1'] : [], extra || []));
    // A quoted static ability's own words have layers of their own, applied by the permanent
    // with it ('have "Creature tokens you control get +2/+2."'); a quoted triggered or activated
    // ability's do nothing until it is fired, so a boost made from one is wrong ('has "Whenever
    // a creature you control enters, this creature gets +1/+1 until end of turn."').
    if (p.k === 'quoted ability' && !/^\s*(?:when|whenever|at)\b|^[^"]*?:\s/i.test(p.what.replace(/^["\u201c]/, ''))) {
      for (const l of layerWords(p.what.replace(/^["\u201c]|["\u201d]$/g, ''), 'quote', false).allow) want.add(l);
      if (/\btext\s*$/i.test(text.slice(0, p.a - 1))) want.add('3');
    }
    let others = null;   // the layers the sentence's other words call for, read when needed
    for (const l of _layersChanged(baseLayer, v.l)) {
      if (want.has(l)) continue;
      // An effect that carries the whole ability's text ("This creature loses this ability",
      // a level's granted abilities) changes with any word of it.
      const own = (x) => x.toLowerCase().includes(text.replace(/[\s.]+$/, '').toLowerCase()) || x.toLowerCase().includes(tried.replace(/[\s.]+$/, '').toLowerCase());
      const lines = (sig) => (sig ? sig.split('\n') : []).filter(x => x.split('|')[0] === l && !own(x));
      const before = lines(baseLayer), after = lines(v.l);
      const minus = before.filter(x => !after.includes(x)), plus = after.filter(x => !before.includes(x));
      // Only the swapped text made something: the card's own effects are not the word's.
      if (!minus.length) continue;
      // An effect lost and not changed may be another word's that the swapped text no longer
      // reads ("is black and is a Goblin", Chainer): a finding only if no other word of the
      // sentence (or of a sentence it points back to, laterTexts) calls for its layer.
      if (!plus.length) {
        if (!others) {
          others = new Set(layerWords(text.slice(0, p.a) + ' ' + text.slice(p.b), 'clause', false).allow);
          for (const t of laterTexts(unit, s)) for (const x of layerWords(t, 'clause', false).allow) others.add(x);
        }
        if (others.has(l)) continue;
      }
      const diff = minus.map(x => '- ' + x.slice(0, 300)).concat(plus.map(x => '+ ' + x.slice(0, 300)));
      wrong.push({ k: 'word', kind: p.k, what: p.what, layer: l, want: [...want].sort().join(' '), tried: tried.trim(), diff: diff.slice(0, 4) });
    }
  }
  return { n, dead, wrong };
}

/* ─── Probing which layer a sentence's effects land in ───
   Every other probe compares effect signatures, so an effect that is read but put in the wrong
   layer (and so ordered wrongly, CR 613) passes them all. The effects a sentence made are the
   ones the card (or the fired ability) has with the sentence and not without it. The sentence's
   own words, from a closed vocabulary that never asks the parser, say which layers it may reach:
     1 a copy · 2 control of / exchange control / "you control enchanted …" · 3 text, instances,
     a name · 4 a card type, supertype, subtype, "types", an N/N creature after its verb · 5 a
     colour after its verb (not "from <colour>") · 6 gains / has / loses / can't / must / with,
     a keyword, a quoted ability · 7a "this <card>'s power [and toughness] is / are [each] equal
     to …" in its own static ability with no condition, or given to a created token or by a copy
     (CR 604.3a), and then not 7b · 7b base power, an unsigned N/N, and every other "power [and
     toughness] is / are / become …" (conditional, or a quote an object grants itself), and then
     not 7a · 7c a signed +N/-N, double, triple, counters · 7d switch.
   Findings:
     stray   - an effect in a layer none of the sentence's words call for;
     missing - words that read only one way ("gets +2/+2", "gains control of", "switch … power
               and toughness", "becomes a copy of", "base power and toughness N/N", "gains
               <keyword>", "is <colour>", "in addition to its other types") with no effect in
               that layer.
   Both judge the sentence as a whole, so an effect a word made in a layer that another word of
   the sentence calls for passes them; probeSentence judges each swapped word and each removed
   clause on its own words. */
const L_VERB = /\b(?:gets?|gains?|ha(?:s|ve)|loses?|lose|becomes?|become|is|are|it's|they're|isn't|aren't|can't|cannot|doesn't|don't|must|remains?|stays?|switch)\b/i;
const L_COLOR = /\b(?:white|blue|black|red|green|colorless|colou?rs?|monocolored|multicolored)\b/;
const L_TYPE_WORD = /\b(?:types?|artifacts?|creatures?|lands?|enchantments?|planeswalkers?|battles?|legendary|snow|basic|world|changeling|tribal|kindred|instants?|sorcer(?:y|ies))\b/;
const L_UNSIGNED_PT = /(?<![+\-−\d\w])(?:\d+|x|\*)\/(?:\d+|x|\*)(?![\w])/;
const L_SIGNED_PT = /[+\-−](?:\d+|x)\/[+\-−](?:\d+|[xy])\b/;
const L_DEMANDS = [
  ['7c', /\bgets? [+\-−](?:\d+|x)\/[+\-−](?:\d+|[xy])\b/],
  ['2', /(?<!n't |not )\b(?:gains?|gain) control of\b|\bexchange control\b/],
  ['7d', /\bswitch\b[^.]*\bpower and toughness\b/],
  ['1', /\bbecomes? a copy of\b/],
  ['7b', /\bbase power and toughness (?:\d+|x)\/(?:\d+|x)\b/],
  ['6', new RegExp("(?<!n't |not |didn't )\\b(?:gains?|gain|ha(?:s|ve))\\s+" + P_KW + '\\b')],
  ['5', /\b(?:is|are|becomes?|become) (?:all colors|colorless|(?:white|blue|black|red|green)(?:,? (?:and )?(?:white|blue|black|red|green))*)(?: until\b| as long\b|[.,]|$)/],
  ['4', /\bin addition to (?:its|their) other (?:creature |card |land )?types\b/],
  // ("… loses all abilities and is a creature with power and toughness each equal to the number of loyalty counters on it", Spark Rupture)
  ['4', /^(?!.*\b(?:it's|it is|that's|is|are) still\b).*\b(?:is|are|becomes?|become) (?!attached\b)(?:an? )?(?:[a-z0-9/-]+ ){0,5}creatures?(?= with\b| until\b|[.,]|$)/],
  ['7b', /\bcreatures? with (?:base )?power and toughness (?:each )?equal to\b/],
];

function _isSubtypeWord(w) {
  if (_subtypeOf(w)) return true;
  const s = w.replace(/(?:es|s)$/, '');
  return !!(_subtypeOf(s) || _subtypeOf(w.replace(/s$/, '')) || _subtypeOf(singularizeCreatureType(w)));
}

// The layers one sentence's words call for: { allow: Set, demand: Set }.
function layerWords(text, ctx, star) {
  const raw = String(text).replace(/\u2019/g, "'");
  const low = raw.toLowerCase();
  // Lighter than _effectMask: only the trigger condition, a leading duration and the token a
  // sentence creates are blanked. Words in a condition or a quoted ability may widen what is
  // allowed; that only makes the probe miss, never report wrongly.
  const m = raw.replace(/^\s*(?:when(?:ever)?|at)\b[^,]*,/i, _blank).replace(/^\s*until [^,.]*,/i, _blank).replace(/\bcreates?\b[^.]*?(?=,? then\b|$)/gi, _blank);
  const ml = m.toLowerCase();
  // Demands are read where nothing only describes: no quote, condition or count (_effectMask).
  const hm = _effectMask(raw).m.toLowerCase();
  const hv = hm.search(L_VERB);
  const htail = hv >= 0 ? hm.slice(hv) : hm;
  if (/^\s*as an additional cost\b/.test(low)) return { allow: new Set(), demand: new Set() };
  // ("Overload {4}{U}{U}", "Awaken 4\u2014{6}{R}", "Level up {1}": a line that is a keyword and its cost gives nobody that keyword.)
  const ownLine = /^\s*[a-z' -]+?(?: \d+)?(?:\u2014| )(?:\{[^}]+\})+\s*\.?\s*$/.test(low);
  const v = ml.search(L_VERB);
  const tail = v >= 0 ? ml.slice(v) : ml;
  const tailRaw = v >= 0 ? m.slice(v) : m;
  const allow = new Set(), demand = new Set();
  // (Keywords whose rules text is a type change, CR 702.161a, 702.176a, and a solved Case's ability, which it has.)
  if (/^\s*(?:living metal|impending \d)/.test(low)) allow.add('4');
  if (/^\s*solved \u2014/.test(low)) allow.add('6');
  // ("Amass Orcs 2": the Army becomes an Orc, 701.47a.)
  if (/\bamass(?:es)? [a-z]/.test(hm)) { allow.add('4'); if (!/\beach player amass/.test(low)) demand.add('4'); }
  // ("Y is equal to X or to …": the number of the "-X/-Y" before it, Snowblind.)
  if (/^\s*[xyz] is equal to\b/.test(low)) allow.add('7c');
  if (/\bcop(?:y|ies)\b/.test(ml)) allow.add('1');
  if (/\bcontrol of\b|\bexchange control\b|\bcontrols? (?:enchanted|equipped|fortified|it|that|this)\b|\bunder (?:your|its owner's|their owner's) control\b/.test(ml)) allow.add('2');
  if (/\btext\b|\binstances?\b|\bnamed?\b|\bname\b/.test(ml)) allow.add('3');
  // ("Exchange your life total with this creature's toughness": the toughness is set to a number, 7b.)
  if (/\bexchange [^.]*\blife total with [^.]*\b(?:power|toughness)\b/.test(ml)) { allow.add('7b'); demand.add('7b'); }
  if (L_TYPE_WORD.test(tail) || L_UNSIGNED_PT.test(tail) ||
      (tailRaw.match(/\b[A-Z][\w'-]*(?:\s[A-Z][\w'-]*)?/g) || []).some(w => _isSubtypeWord(w) || w.split(' ').some(_isSubtypeWord))) allow.add('4');
  if (L_COLOR.test(tail.replace(/\b(?:protection|hexproof) from\b[^,.]*/g, '').replace(/\bfrom (?:white|blue|black|red|green|\w+ colou?rs?)\b/g, ''))) allow.add('5');
  if (/\b(?:gains?|gain|ha(?:s|ve)|loses?|lose|can't|cannot|doesn't|don't|must|with|without|attacks?|blocks?|blocked|goad(?:ed|s)?|suspect(?:ed|s)?|detain(?:ed|s)?|protection|able|phases?|untaps?|abilit(?:y|ies)|target|cast|activate|tap)\b/.test(tail) ||
      /["\u201c]/.test(m) || tail.split(/[^a-z' -]+/).some((w, i) => w.trim() && KEYWORD_SET.has(w.trim()) && !(i === 0 && ownLine))) allow.add('6');
  const powerWords = /\b(?:power|toughness)\b/.test(low);
  // Words that define power or toughness are a CDA, layer 7a only, or not, layer 7b only (CR 604.3a):
  // a CDA is (2) printed on the card, given to a token by the effect that created it, or acquired by
  // a copy or text change, (4) not granted by the object to itself, and (5) not set only under a
  // condition. So "During your turn, this card's power …" (Angry Mob) and "As long as this card
  // isn't attacking, its power …" (Gaea's Liege) are 7b; a * is then 0 in every other zone.
  // ("Domain — this card's power …": the ability word is no part of the ability.)
  const plain = low.replace(/^[^—"]{1,40}—\s*/, '');
  const selfPT = new RegExp("^(?:(?:during|as long as)\\b[^,]*,\\s*)?(?:this [\\w-]+'s|its" + (star ? "|[\\w .,'-]+'s" : '') + ") (?:power|toughness)(?: and toughness)? (?:is|are) ").test(plain);
  const ownCda = powerWords && ctx === 'static' && selfPT && !/^(?:during|as long as)\b/.test(plain) &&
    (star || /\bequal to\b|\bnumber of\b|\bfor each\b/.test(plain));
  if (ownCda) { allow.add('7a'); demand.add('7a'); }
  // A token made with that ability has it as a CDA (604.3a(2)); one an object grants itself does not (604.3a(4)).
  // So is one a copy effect gives it (Colossal Clone Master's "except it has "This creature's power …"").
  const qm = low.match(/(?:\bcreates?\b|\bcop(?:y|ies) of\b)[^.]*?(["“]this (?:token|creature)'s power\b[^"”]*["”]?)/);
  if (qm) allow.add('7a');
  // The P/T words of a CDA call for 7a and not 7b.
  const ptWords = ownCda ? '' : qm ? low.replace(qm[1], '') : low;
  if (/\bbase (?:power|toughness)\b/.test(low) || L_UNSIGNED_PT.test(tail) ||
      /\b(?:power|toughness)(?: and toughness)? (?:is|are|becomes?|become|each become)\b|\bpower (?:and toughness )?(?:each )?equal to\b|\bthe power(?:, toughness)?\b[^.]*\bof\b/.test(ptWords)) allow.add('7b');
  // Keyword actions with layered results: earthbend N (a land becomes a 0/0 creature with haste
  // and gets N +1/+1 counters).
  if (/\bearthbends?\b/.test(ml)) for (const l of ['4', '6', '7b', '7c']) allow.add(l);
  if (L_SIGNED_PT.test(ml) || /\b(?:doubles?|triples?|twice|counters?)\b/.test(ml)) allow.add('7c');
  if (/\bswitch/.test(ml)) allow.add('7d');
  // A copy's exceptions are part of what it copies (CR 707.9b): layer 1 only.
  const isCopy = /\bcop(?:y|ies) of\b/.test(hm);
  for (const [layer, re] of L_DEMANDS) {
    if (isCopy && layer !== '1') continue;
    if (re.test(layer === '7b' || layer === '5' ? htail : hm)) { demand.add(layer); allow.add(layer); }
  }
  // A sentence defining its own card's P/T is a CDA or not by its own words: a later sentence
  // that points back does not make it the other (layerJudge).
  return { allow, demand, ownPT: powerWords && ctx === 'static' && selfPT ? (ownCda ? '7a' : '7b') : null };
}

// The effects in fullSigs and not in restSigs, as { layer, type }. One that only changed (the
// same layer and type is in restSigs and not in fullSigs: "Enchant creature" narrows the Aura's
// other effects) is not the sentence's own.
function _addedEffects(fullSigs, restSigs) {
  const count = (sigs) => { const c = new Map(); for (const l of sigs ? sigs.split('\n') : []) c.set(l, (c.get(l) || 0) + 1); return c; };
  const full = count(fullSigs), rest = count(restSigs);
  const added = new Map(), removed = new Map();
  const lt = (l) => l.split('|')[0];
  for (const [l, n] of full) { const d = n - (rest.get(l) || 0); if (d > 0) added.set(lt(l), (added.get(lt(l)) || 0) + d); }
  for (const [l, n] of rest) { const d = n - (full.get(l) || 0); if (d > 0) removed.set(lt(l), (removed.get(lt(l)) || 0) + d); }
  const out = [];
  for (const l of full.keys()) {
    const k = lt(l);
    if (!added.has(k) || out.some(e => e.layer === k && e.type === l.split('|')[1])) continue;
    out.push({ layer: k, type: l.split('|')[1], changed: added.get(k) - (removed.get(k) || 0) <= 0 });
  }
  return out;
}

// The sentences after s in its unit that point back to it ("If you do, it gains …", "Otherwise,
// it can't block", "That creature …"): taking s out can take their effects with it.
// When s points back itself, the sentences before it count too: its words may only finish theirs
// ("That enchantment gains …" after "Change the text of target … enchantment").
const L_POINTS_BACK = /^(?:if|otherwise|then)\b|\b(?:it|its|it's|they|them|their|they're|that|those|this way|also|the new|the chosen|chosen|he|she|him|his|her)\b/i;
function laterTexts(unit, s, norm) {
  const own = unit.slice(s.start, s.end).trim();
  const back = L_POINTS_BACK.test(own);
  // A mode ("• Hellmasker — {3} — 7/2.") finishes the words before the first mode.
  const modeAt = /^(?:\u2022|\d+(?:\u2014\d+)? \|)/.test(own) ? unit.search(/\n\s*(?:\u2022|\d+(?:\u2014\d+)? \|)/) : -1;
  return splitSentences(unit).filter(t => (t.start >= s.end && L_POINTS_BACK.test(t.text)) || (back && t.end <= s.start) ||
    (modeAt >= 0 && t.end <= modeAt)).map(t => norm ? norm(t.text) : t.text);
}

// A LEVEL block, or a station symbol ("8+ | Flying", CR 722.2: its striation may hold the card's power/toughness box, which
// makes it a creature with that base P/T, 722.2b), gives the card's sentences layers 4, 6 and 7b.
function _structureLayers(W) {
  return /^(?:LEVEL|STATION) \d|^\d+\+ \|/im.test(W) ? ['4', '6', '7b'] : null;
}

// { g: layers made, a: layers allowed, b: [{ k: 'stray' | 'missing', layer, type? }] }
// extra: layers the card's structure gives every sentence (a LEVEL block or station symbol is a static
// ability that sets base P/T and grants its abilities: CR 711.2, 722.2b; `_structureLayers`).
function layerJudge(text, ctx, fullSigs, restSigs, star, later, extra) {
  const made = _addedEffects(fullSigs, restSigs);
  if (!made.length) return null;
  const { allow, demand, ownPT } = layerWords(text, ctx, star);
  // Words that only structure the card (Level up, Station, "Choose one", a keyword action such
  // as earthbend) call for no layer at all: nothing to judge.
  if (!allow.size) return { g: [...new Set(made.map(e => e.layer))].sort().join(' '), a: '' };
  const notPT = ownPT === '7a' ? '7b' : ownPT === '7b' ? '7a' : null;
  for (const t of later || []) for (const l of layerWords(t, ctx, star).allow) if (l !== notPT) allow.add(l);
  for (const l of extra || []) allow.add(l);
  const got = new Set(made.map(e => e.layer));
  const b = [];
  const seen = new Set();
  for (const e of made) {
    if (e.changed || allow.has(e.layer) || seen.has(e.layer + e.type)) continue;
    seen.add(e.layer + e.type);
    b.push({ k: 'stray', layer: e.layer, type: e.type });
  }
  for (const l of demand) if (!got.has(l)) b.push({ k: 'missing', layer: l });
  const r = { g: [...got].sort().join(' '), a: [...allow].sort().join(' ') };
  if (b.length) r.b = b;
  return r;
}

/* ─── Sanity checks ─── */
// Filled in main() once the app scripts are loaded.
let VALID_LAYERS, VALID_TYPES;

function _badValue(v, path, out, depth) {
  if (depth > 6) return;
  if (typeof v === 'number' && isNaN(v)) out.push(path + ' is NaN');
  else if (typeof v === 'string' && /\b(?:undefined|NaN)\b/.test(v)) out.push(path + ' contains "' + v.slice(0, 60) + '"');
  else if (Array.isArray(v)) v.forEach((x, i) => {
    if (x === undefined || x === null || x === '') out.push(path + '[' + i + '] is ' + JSON.stringify(x === undefined ? 'undefined' : x));
    else _badValue(x, path + '[' + i + ']', out, depth + 1);
  });
  else if (v && typeof v === 'object' && !(v instanceof Map) && !(v instanceof Set)) {
    for (const k of Object.keys(v)) if (k[0] !== '_') _badValue(v[k], path + '.' + k, out, depth + 1);
  }
}

function checkEffects(effs, out) {
  for (const e of effs) {
    const tag = (e.type || '?') + ': ';
    if (!VALID_LAYERS.has(e.layer)) out.push(tag + 'effect has no valid layer (' + JSON.stringify(e.layer === undefined ? null : e.layer) + ')');
    if (!VALID_TYPES.has(e.type)) out.push(tag + 'unknown effect type');
    if (e.scope !== 'targeted' && e.scope !== 'global') out.push(tag + 'effect scope is ' + JSON.stringify(e.scope === undefined ? null : e.scope));
    if (e.scope === 'global' && typeof e.appliesTo !== 'function') out.push(tag + 'global effect with no filter function');
    if (!e.params || typeof e.params !== 'object') out.push(tag + 'effect has no params');
    else _badValue(e.params, tag + 'params', out, 0);
    // A keyword that took the words after it: "First strike until end of turn. other creatures … get +1/+0" (Crown of Fury), "Protection from red until end of turn".
    const ab = e.type === 'add_ability' && e.params && typeof e.params.ability === 'string' ? e.params.ability.replace(/"[^"]*"/g, '') : '';
    if (/[a-z]\. [a-z]/.test(ab)) out.push(tag + 'an ability runs on into the next sentence');
    // A keyword cut out of a longer word ("gains flashback" as "Flash").
    const said = KEYWORD_SET.has(ab.toLowerCase()) && !e._fromCopy && Battlefield.getPermById(e.sourceId);
    if (said && new RegExp('\\b' + ab + '[a-z]', 'i').test(said.oracleText || '') && !new RegExp('\\b' + ab + '\\b', 'i').test(said.oracleText || '')) out.push(tag + '"' + ab + '" is only part of a word of the text');
    else if (!/^(?:when|at |if |this |[^:]*:)|,/i.test(ab) && ab.split(' ').length < 9 && !/\b(?:gets?|gains?|has|have|can't|is|are|becomes?|attacks?|blocks?|deals?)\b/i.test(ab) && /\buntil (?:end of turn|your next turn)\.?$/i.test(ab))
      out.push(tag + 'an ability keeps its duration');
  }
}

function checkStates(out) {
  const states = Battlefield.getAllFinalStates();
  for (const p of Battlefield.permanents) {
    if (p.isManualEffect) continue;
    const st = states.get(p.id);
    if (!st) { out.push('no final state for ' + (p.id === dummyId ? 'the target creature' : 'the card')); continue; }
    const who = p.id === dummyId ? 'target creature: ' : '';
    for (const k of ['power', 'toughness']) {
      const v = st[k];
      if (v === null || v === undefined) {
        if ((st.types || []).includes('Creature') && !p.isSpell) out.push(who + k + ' is ' + v + ' on a creature');
      } else if (typeof v !== 'number' || isNaN(v)) {
        // Unsubstituted "*" / "X" strings are legitimate printed values; anything else is not.
        if (!(typeof v === 'string' && /^[-+]?(?:\d+|\*|X|\d*[+-]?\*|\?)$/.test(v))) out.push(who + k + ' is ' + JSON.stringify(typeof v === 'number' ? 'NaN' : v));
      }
    }
    _badValue({ types: st.types, subtypes: st.subtypes, supertypes: st.supertypes, colors: st.colors, abilities: st.abilities },
      who + 'state', out, 0);
    // "Protection from each of its colors" left as it stands protects from nothing: the quality must be one the board can have.
    for (const a of st.abilities || []) {
      if (!/^(?:protection|hexproof) from /i.test(a) || (p.printedAbilities || []).includes(a)) continue;
      if (/\bmost votes\b|\brandom\b/i.test(a)) continue;   // (A vote's or a die's result: the site asks as it is fired.)
      const lost = /\bfrom (?:each of )?(?:that|those|its|their|the) /i.test(a) && !/\bchosen\b/i.test(a)
        || _parseProtectionAbility(a).some(q => q && q.kind === 'subtype' && !_knownTypeWord(String(q.value).toLowerCase()))
        || /^hexproof/i.test(a) && _parseHexproofEntries([a]).some(q => q.kind === 'all');   // (An unread quality counts as all of hexproof.)
      if (lost) out.push(who + 'no such quality: ' + a);
    }
    // A color nobody was asked for, or written in where a color can't stand ("creatures of red").
    for (const a of st.traits || []) if (/\bof (?:that color|(?:white|blue|black|red|green)\b(?! or \w+ (?:spells|sources|abilities)| (?:spells|sources|abilities|creatures|permanents)))/i.test(a)) out.push(who + 'no such quality: ' + a);
    // "Can't be blocked … except by creatures with haste, where X is the number of Bobbleheads you control": the words of a count are no rule's.
    for (const a of (st.traits || []).concat(st.abilities || [])) {
      if (/\bwhere (?:X|\d+) is\b/i.test(a.replace(/["\u201c][^"\u201d]*["\u201d]/g, '')) && !/[:.\u2014]|^(?:when|whenever|at)\b/i.test(a.slice(0, -1)) && !(p.printedAbilities || []).includes(a)) out.push(who + 'a rule with a count in it: ' + a);
    }
    // Exercise the per-layer log path the inspector uses.
    evaluatePermanent(p, Battlefield.permanents, Battlefield.effects, p.id);
  }
  return states;
}

function errInfo(stage, e) {
  const stack = String((e && e.stack) || '').split('\n').map(s => s.trim()).filter(Boolean);
  // First frame that names an app file tells us where it blew up.
  const frame = stack.find(s => /\.js/.test(s) && !/sweep\.js/.test(s)) || stack[0] || '';
  const m = frame.match(/([\w$.<>]*)@?.*?([\w-]+\.js):(\d+)/);
  return { stage, msg: String(e && e.message || e).slice(0, 200), where: m ? m[2] + ':' + m[3] + (m[1] ? ' ' + m[1] : '') : frame.slice(0, 120) };
}

/* ─── One card face ─── */
let dummyId = null;

function resetBoard() {
  Battlefield.clear();
  // Abilities are fired without tapping their source for a {T} / {Q} cost (_payTapCost):
  // the sweep reads what the text does, not its cost, and a tapped source would change what its other abilities do.
  Battlefield._noTapCosts = Battlefield._ownIfsMet = true;
  // Nor is a "for as long as …" duration recorded as begun or over (cards-durations.js): its condition is set up after the ability is fired.
  Battlefield._noDurationEnds = true;
  Battlefield.exile = [];
  Battlefield.nextExileId = 1;
  Battlefield.bestowTargets = new Map();
  if (Battlefield.triggerCounts) Battlefield.triggerCounts = new Map();
  if (Battlefield.activateCounts) Battlefield.activateCounts = new Map();
  if (witnessBoard) { addWitnesses(); return; }
  const d = Battlefield.addPermanent(JSON.parse(JSON.stringify(DUMMY)), { suppressPrompt: true, controller: 'player_0', owner: 'player_0' });
  dummyId = d.id;
}

// The sweep reads a card's text without its reminder text (`_stripReminderText`), as the parser does. A few
// facts are read from the reminder itself, off the raw oracle (a Spacecraft's "It's an artifact creature at
// N+.", which names the station symbol its P/T box is printed in: U.S.S. Prometheus, CR 722.2b), so each line
// of `text` that is still a printed line as stripped gets that line's reminder text back. A line the probe
// changed or removed gets none.
function _withReminders(printed, text) {
  const back = new Map();
  for (const line of String(printed || '').split('\n')) {
    const reminders = line.match(/\([^)]+\)/g);
    if (!reminders) continue;
    const key = _stripReminderText(line);
    if (key && !back.has(key)) back.set(key, reminders.join(' '));
  }
  if (!back.size) return text;
  return String(text).split('\n').map(l => back.has(l.trim()) ? l + ' ' + back.get(l.trim()) : l).join('\n');
}

function withOracle(card, faceIndex, text) {
  const c = JSON.parse(JSON.stringify(card));
  const face = c.card_faces && c.card_faces[faceIndex];
  text = _withReminders(face && face.oracle_text !== undefined ? face.oracle_text : c.oracle_text, text);
  if (c.card_faces && c.card_faces[faceIndex] && c.card_faces[faceIndex].oracle_text !== undefined) {
    // A Room is swept as one face holding both doors' text, so the other door must not
    // keep its own copy or removing one of its sentences would change nothing.
    if (c.card_faces.some(f => (f.type_line || '').includes('Room'))) c.card_faces.forEach(f => { f.oracle_text = ''; });
    c.card_faces[faceIndex].oracle_text = text;
    if (typeof c.oracle_text === 'string') c.oracle_text = text;
  } else {
    c.oracle_text = text;
  }
  return c;
}

// Adds the card the way ui-core's _doAddCardToBattlefield does. Returns the permanent.
function addCard(card, faceIndex, isSpell) {
  resetBoard();
  // X is given a value, as the site's prompt would; unsubstituted X text parses to nothing.
  const opts = { suppressPrompt: true, controller: 'player_0', owner: 'player_0', xValue: X_VALUE };
  if (card.card_faces && card.card_faces.length >= 2) opts.faceIndex = faceIndex;
  if (isSpell) {
    const spell = Battlefield.addSpell(card, opts);
    if (spell.needsChosenColor) Battlefield.setChosenColor(spell.id, 'red');
    if (spell.needsChosenCreatureType) Battlefield.setChosenCreatureType(spell.id, 'Goblin');
    if (spell.needsChosenLandType) Battlefield.setChosenLandType(spell.id, 'Forest');
    if (spell.needsChosenOption) Battlefield.setChosenOption(spell.id, _optionWords(spell.optionChoice)[0]);
    return spell;
  }
  opts.isToken = _isTokenCard(card);
  const perm = Battlefield.addPermanent(card, opts);
  // A Room enters with both doors locked and no abilities; the sweep reads it with both open.
  if (perm.isRoom && perm.roomFaces) perm.roomFaces.forEach((_, i) => Battlefield.toggleRoomLock(perm.id, i));
  // The subject probe reads a Class at its last level, and a leveler or Spacecraft with
  // counters past its last threshold, so every line of the card is in force.
  if (witnessBoard) {
    if (perm._classLevelThresholds) Battlefield.setClassLevel(perm.id, 99);
    if (perm._levelerData) Battlefield.addCounter(perm.id, 'level', 20);
    if (perm._spacecraftData) Battlefield.addCounter(perm.id, 'charge', 20);
    // A Vehicle crewed, so what its text does to its power and toughness shows (CR 208.3).
    try {
      const st = Battlefield.getAllFinalStates().get(perm.id);
      const crew = Battlefield.extractActivatedAbilities((st && st.abilities) || []).find(a => a.isCrew);
      if (crew && !(perm.printedSubtypes || []).some(t => /^(?:Equipment|Aura|Fortification)$/.test(t))) Battlefield.applyCrew(perm.id, crew.index, crew.fullText);
    } catch (e) { /* stays uncrewed */ }
    // A Saga with every chapter reached: each chapter waits for its lore counter.
    const lore = (perm._sagaMaxChapter || 0) - ((perm.counters && perm.counters.lore) || 0);
    if (lore > 0) Battlefield.addCounter(perm.id, 'lore', lore);
  }
  // "As this enters, choose a …" cards parse to nothing until the choice is made.
  if (perm.needsChosenColor) Battlefield.setChosenColor(perm.id, 'red');
  if (perm.needsChosenCreatureType) Battlefield.setChosenCreatureType(perm.id, 'Goblin');
  if (perm.needsChosenLandType) Battlefield.setChosenLandType(perm.id, 'Forest');
  if (perm.needsChosenCardType) Battlefield.setChosenCardType(perm.id, 'artifact');
  if (perm.needsChosenCardName) Battlefield.setChosenCardName(perm.id, 'Grizzly Bears');
  if (perm.needsChosenAbilities) Battlefield.setChosenAbilities(perm.id, perm.abilityChoices.slice(0, perm.abilityChoiceCount).join(' and '));
  // The last side (Frostcliff Siege's static one); the other's lines are fired all the same (otherSideLines).
  if (perm.needsChosenSide) Battlefield.setChosenSide(perm.id, perm._sideData.words[perm._sideData.words.length - 1]);
  if (perm.needsChosenForm && !perm.formChoices[0].cast) Battlefield.setChosenForm(perm.id, perm.formChoices[1].words);
  if (perm.needsChosenParity) Battlefield.setChosenParity(perm.id, 'even');
  if (perm.needsChosenOption) Battlefield.setChosenOption(perm.id, perm.optionChoice.kind === 'players' ? Battlefield.players.map(pl => `${pl.id}:${perm.optionChoice.words[0]}`).join(',') : _optionWords(perm.optionChoice)[0]);
  if (perm._refPick && perm._refPick.live) { const c = getRefCandidates(perm.id)[0]; if (c) Battlefield.setRefPerm(perm.id, c.id); }
  if (perm.needsChosenPlayer) Battlefield.setChosenPlayer(perm.id, (Battlefield.players.find(pl => pl.id !== 'player_0') || {}).id);
  // An "Enchant player" Aura reaches nobody until it is attached to a player: you, as the site
  // once assumed ("Enchant opponent": the other player).
  if (perm._isEnchantPlayer && !perm._enchantedPlayerId) {
    const other = (Battlefield.players || []).find(pl => pl.id !== 'player_0');
    const pick = perm._enchantOpponentOnly ? (other && other.id) : 'player_0';
    if (pick) Battlefield.setEnchantedPlayer(perm.id, pick);
  }
  return perm;
}

// The lines of a permanent's side that was not chosen ("• Abzan — Whenever …"), which it does not have (CR 614.12c).
function otherSideLines(perm) {
  const side = perm && perm._sideData;
  return side ? [...side.lines].filter(([, w]) => w !== perm.chosenSide).map(([i]) => perm.printedAbilities[i]) : [];
}

function ownEffects(perm) { return Battlefield.effects.filter(e => e.sourceId === perm.id); }

// Fires one ability with the given effect text; returns its effects and removes it again.
// With read, returns what read() makes of the board while the fired ability is still on it.
function fireAbility(perm, ab, kind, effectText, states, check, read) {
  const savedPerms = Battlefield.permanents.slice(), savedEffects = Battlefield.effects.slice();
  const before = new Set(savedEffects);
  let effs = [];
  try {
    let text = effectText;
    // The site asks for a colour as it is fired: red.
    if (_colorQuestion(text)) text = _colorQuestion(text)('red');
    if (_SPELL_COLORS_RE.test(text)) text = _writeSpellColors(text, ['red']);
    const pseudo = kind === 'trigger'
      ? Battlefield.addTriggeredAbility(perm.id, ab.index, text, ab.fullText, states)
      : Battlefield.addActivatedAbility(perm.id, ab.index, text, ab.fullText, states);
    // A fired ability that asks for its own X (times a cost was paid, a number off a card that
    // is not on the battlefield) gets the same value a card's X does.
    if (pseudo && pseudo.hasXValue) Battlefield.setXValue(pseudo.id, X_VALUE);
    if (pseudo && pseudo.needsChosenColor) Battlefield.setChosenColor(pseudo.id, 'red');
    if (pseudo && pseudo.needsChosenCardType) Battlefield.setChosenCardType(pseudo.id, 'artifact');
    if (pseudo && pseudo.needsChosenCreatureType) Battlefield.setChosenCreatureType(pseudo.id, 'Goblin');
    if (pseudo && pseudo.needsChosenLandType) Battlefield.setChosenLandType(pseudo.id, 'Forest');
    if (pseudo && pseudo.needsChosenParity) Battlefield.setChosenParity(pseudo.id, 'even');
    if (pseudo && kind === 'trigger') {
      Battlefield.injectTriggeredExchange(pseudo, perm.id, text);
      Battlefield.injectTriggeredBecomesLand(pseudo, perm.id, text);
    }
    effs = Battlefield.effects.filter(e => !before.has(e));
    if (check) {
      if (pseudo) { try { Battlefield.setTarget(pseudo.id, dummyId); } catch (e) { check.errors.push(errInfo('target ' + kind, e)); } }
      checkEffects(effs, check.nonsense);
      checkStates(check.nonsense);
    }
    if (read) { Battlefield._invalidate(); effs = read(pseudo); }
  } finally {
    Battlefield.permanents = savedPerms;
    Battlefield.effects = savedEffects;
    Battlefield.triggerCounts = new Map();
    Battlefield.activateCounts = new Map();
    Battlefield._invalidate();
  }
  return effs;
}

/* ─── Printed lines kept apart ───
   From the point where the condition markers are cleaned (cards-parser.js, _parserLineHook) line i
   of the parser's working text must be printed line i: _lineConditionMap, the saga / class /
   leveler maps and _conditionalAbilityIndices all count lines. A regex whose \s eats the newline
   before a later line glues that line onto the one before and shifts every line after it
   (Multiclass Baldric's Equip line was taken for a conditional ability). The check never asks the
   parser what the text means: each printed line must still hold a run of its own words (three, or
   all of a shorter line) in its own slot. One that is found in another line instead is "joined"
   when that line still holds its own words too, else "moved" (shifted by a join or a lost line
   above it); a working text with fewer lines than the printed one is "fewer lines". Lines the
   parser adds at the end (Tek split, branches, "The same is true for") are not printed lines.
   Every replace during the parse that left its string with fewer newlines is recorded with its
   regex and call site, so a finding names the regex that did it. */
let lineCheck = null;           // while set: { found: Map }
let _parseEvents = null;        // replaces of the parseCardEffects call in progress that ate a newline
const _nlCount = (s) => { let n = 0, i = -1; while ((i = s.indexOf('\n', i + 1)) >= 0) n++; return n; };
function _callSite() {
  const frames = String(new Error().stack || '').split('\n');
  for (let i = 2; i < frames.length; i++) {
    const m = frames[i].match(/([\w.\-]+\.js):(\d+):\d+/);
    if (m && m[1] !== 'sweep.js') return m[1] + ':' + m[2];
  }
  return '?';
}
function _wrapReplace(orig) {
  return function (pattern) {
    'use strict';
    const out = orig.apply(this, arguments);
    if (_parseEvents && typeof this === 'string' && typeof out === 'string' && this.indexOf('\n') >= 0 && _nlCount(out) < _nlCount(this)) {
      const re = pattern instanceof RegExp ? String(pattern) : JSON.stringify(String(pattern));
      _parseEvents.push({ re: re.length > 160 ? re.slice(0, 157) + '...' : re, site: _callSite() });
    }
    return out;
  };
}
function installLineCheck() {
  String.prototype.replace = _wrapReplace(String.prototype.replace);
  if (String.prototype.replaceAll) String.prototype.replaceAll = _wrapReplace(String.prototype.replaceAll);
  const parse = globalThis.parseCardEffects;
  globalThis.parseCardEffects = function () {
    if (!lineCheck) return parse.apply(this, arguments);
    const saved = _parseEvents;
    _parseEvents = [];
    try { return parse.apply(this, arguments); } finally { _parseEvents = saved; }
  };
  globalThis._parserLineHook = (h) => {
    if (!lineCheck || !_parseEvents) return;
    // The printed lines as the parser first reads them (oracleRaw before its rewrites).
    const raw = _replaceProperNounSelfRef(h.name, _stripReminderText(h.printed), h.isToken, h.legendary);
    const events = [];
    for (const e of _parseEvents) if (!events.some(x => x.re === e.re && x.site === e.site)) events.push(e);
    for (const f of lineJoins(raw, h.working, h.appendedFrom, h.modalHeaderLines)) {
      f.events = events; f.text = h.working;
      const key = JSON.stringify([f.k, f.line, f.into, f.printed]);
      if (!lineCheck.found.has(key)) lineCheck.found.set(key, f);
    }
  };
}
const _lnTok = (s) => s.toLowerCase().replace(/[’']/g, '').split(/[^a-z0-9{}+\-\/]+/).filter(Boolean);
// How much of a printed line a working line holds: the share of the printed line's runs of three
// words (all its words, for a shorter line) found in it. A line of one or two words ("Flying",
// "Cycling {3}") is held only by a line of about its own length, not by any line naming it.
function _lineShare(wt, rt) {
  const n = Math.min(3, rt.length);
  if (!n) return 0;
  if (rt.length < 3 && wt.length > rt.length + 2) return 0;
  const w = ' ' + wt.join(' ') + ' ';
  let hit = 0, all = 0;
  for (let i = 0; i + n <= rt.length; i++, all++) if (w.includes(' ' + rt.slice(i, i + n).join(' ') + ' ')) hit++;
  return hit / all;
}
const LINE_HELD = 0.4;   // a line elsewhere holds the printed line when it has this share of its runs
// appendedFrom: the first line the parser added at the end (branches, Tek split), when it did;
// headers: the "Choose one —" / "Spree" / "Tiered" lines of a modal card, which it drops on purpose
// (_modalHeaderLines; the lines after them move up, and its mode map counts the moved lines). Only a
// printed one counts: a header the parser wrote itself (a d20 table's, "your choice of") was never a
// printed line, and the lines it wrote with it are.
function lineJoins(raw, working, appendedFrom, headers) {
  const R = raw.split('\n'), Wl = working.split('\n');
  const rt = R.map(_lnTok), wt = Wl.map(_lnTok);
  const limit = appendedFrom == null ? Infinity : appendedFrom;
  const dropped = new Set();
  let hi = 0;
  // (By the header's words: the parser may have rewritten it a little before dropping it.)
  for (let j = 0; j < R.length && hi < (headers || []).length; j++) {
    if (R[j].trim() === headers[hi] || (rt[j].length && _lineShare(_lnTok(headers[hi]), rt[j]) >= 0.6)) { dropped.add(j); hi++; }
  }
  const want = [], rawAt = new Map();
  let gone = 0;
  for (let j = 0; j < R.length; j++) {
    if (dropped.has(j)) { gone++; want.push(-1); continue; }
    want.push(j - gone);
    rawAt.set(j - gone, j);
  }
  const out = [];
  for (let j = 0; j < R.length; j++) {
    const w = want[j];
    if (w < 0 || !rt[j].length) continue;
    // Its own slot holding any run of its words is enough: the parser rewrites a line in place
    // (a condition cut, "this creature" for the name) and another line can share its phrases.
    const ownShare = w < Wl.length ? _lineShare(wt[w], rt[j]) : 0;
    if (ownShare > 0) continue;
    let at = -1, best = LINE_HELD;
    wt.forEach((x, k) => { if (k !== w && k < limit) { const sh = _lineShare(x, rt[j]); if (sh > ownShare && (sh > best || (at < 0 && sh >= best))) { best = sh; at = k; } } });
    if (at < 0) continue;
    const own = rawAt.get(at);
    const joined = own !== undefined && _lineShare(wt[at], rt[own]) > 0;
    out.push({ k: joined ? 'joined' : 'moved', line: j, want: w, into: at, printed: R[j], working: Wl[at] });
  }
  const expect = R.length - dropped.size;
  if (!out.length && Wl.length < expect) out.push({ k: 'fewer lines', line: Wl.length, want: -1, into: -1, printed: expect + ' lines', working: Wl.length + ' lines' });
  return out;
}
function takeLineFindings(ctx, into) {
  if (!lineCheck) return;
  for (const f of lineCheck.found.values()) into.push(Object.assign({ ctx }, f));
  lineCheck = null;
}

// probes: how many parts and clauses were tried; dead: the ones the parser did not read.
function withProbes(sentence, pr) {
  if (pr && pr.n) { sentence.probes = pr.n; if (pr.dead.length) sentence.dead = pr.dead; if (pr.wrong && pr.wrong.length) sentence.lyw = pr.wrong; }
  return sentence;
}

// The ability with one stretch of its text changed. The parser reads some effects off the
// ability's full text, so a probe has to change that along with the effect text it fires.
function withText(ab, from, to) {
  return Object.assign({}, ab, { fullText: String(ab.fullText || '').split(from).join(to) });
}

function sweepFace(card, faceIndex) {
  const face = _resolveCardFace(card, faceIndex);
  const typeLine = face.type_line || card.type_line || '';
  const isSpell = /\b(instant|sorcery)\b/i.test(typeLine);
  const isToken = _isTokenCard(card);
  const rec = { name: face.name || card.name, face: faceIndex, layout: card.layout, typeLine,
                nEffects: 0, errors: [], nonsense: [], sentences: [] };
  const norm = (s) => _replaceProperNounSelfRef(face.name || card.name, s, isToken, _hasShortName(card, face));

  /* 1. The card exactly as printed. */
  let perm;
  const lineFindings = [];
  try {
    lineCheck = { found: new Map() };
    try { perm = addCard(card, faceIndex, isSpell); } finally { takeLineFindings('card', lineFindings); }
    if (lineFindings.length) rec.lines = lineFindings;
    rec.nEffects = ownEffects(perm).length;
    checkEffects(ownEffects(perm), rec.nonsense);
  } catch (e) { rec.errors.push(errInfo('add', e)); return rec; }
  try { checkStates(rec.nonsense); } catch (e) { rec.errors.push(errInfo('evaluate', e)); }
  try {
    Battlefield.setTarget(perm.id, dummyId);
    checkStates(rec.nonsense);
  } catch (e) { rec.errors.push(errInfo('evaluate with target', e)); }

  /* 2. Sentence-by-sentence: does the parse change when the sentence is removed? */
  const W = _stripReminderText(face.oracle_text || '');
  if (!W.trim()) return rec;
  let base, baseSigs, baseEffs, states;
  try {
    base = addCard(withOracle(card, faceIndex, W), faceIndex, isSpell);
    baseEffs = ownEffects(base);
    baseSigs = effectSigs(baseEffs);
    // Everything this face parsed to, so two runs can be compared card by card.
    rec.fx = baseSigs ? baseSigs.split('\n') : [];
    states = Battlefield.getAllFinalStates();
  } catch (e) { rec.errors.push(errInfo('add (reminder text stripped)', e)); return rec; }

  // Fire every triggered / activated ability, as the site's ability popup would.
  const fired = [];   // { kind, text (normalised sentence), line, covered }
  try {
    const fState = states.get(base.id);
    const abilities = ((fState && fState.abilities) || []).concat(otherSideLines(base));
    // Abilities the site currently hides ("If this creature is a Spirit, …") are still text
    // the parser must understand, so fire those straight from the oracle lines too.
    const have = new Set(abilities.map(a => String(a).trim().toLowerCase()));
    for (const l of W.split('\n').map(norm)) {
      const k = l.trim().toLowerCase();
      if (k && !have.has(k) && !have.has(withX(l.trim()).toLowerCase())) abilities.push(l);
    }
    const jobs = [
      ...Battlefield.extractTriggeredAbilities(abilities).map(a => ['trigger', a]),
      ...Battlefield.extractActivatedAbilities(abilities)
        .filter(a => !(a.isMonstrosity || a.isCrew || a.isSaddle || a.isEquip || a.isReconfigure || a.isFortify))
        .map(a => ['activated', a]),
    ];
    for (const [kind, ab] of jobs) {
      try {
        const check = { errors: rec.errors, nonsense: rec.nonsense };
        lineCheck = { found: new Map() };
        let full;
        try { full = fireAbility(base, ab, kind, ab.effectText, states, check); } finally { takeLineFindings(kind + ' ' + ab.index, lineFindings); }
        if (lineFindings.length) rec.lines = lineFindings;
        const fullSigs = effectSigs(full);
        for (const l of fullSigs ? fullSigs.split('\n') : []) rec.fx.push(kind + ' ' + ab.index + '|' + l);
        // "+1/-1 or -1/+1"-style abilities are offered as separate options in the site.
        let optionHit = false;
        // A "choose one —" trigger's modes are whole effects of their own: judge each mode's
        // sentences by firing that mode.
        // The result rows of a d20 table are judged the same way, by firing that result.
        const bulletModes = ab.options && /\n\s*(?:\u2022|\d+(?:\u2014\d+)? \|)/.test(ab.fullText);
        if (bulletModes) {
          ab.options.forEach((opt, oi) => {
            const optEffs = fireAbility(base, ab, kind, opt, states, check);
            const optSigs = effectSigs(optEffs);
            if (oi > 0 || /^\d/.test(opt)) for (const l of optSigs ? optSigs.split('\n') : []) rec.fx.push(kind + ' ' + ab.index + ' mode ' + oi + '|' + l);
            for (const s of splitSentences(opt)) {
              const rest = removeSpan(opt, s);
              const restEffs = rest ? fireAbility(base, ab, kind, rest, states, null) : [];
              const covered = rest ? effectSigs(restEffs) !== optSigs : optEffs.length > 0;
              const pr = covered ? probeSentence(opt, s, (t) => fireAbility(base, withText(ab, opt, t), kind, t, states, null), optEffs) : null;
              const ly = covered ? layerJudge(s.text, kind, layerSigs(optEffs), layerSigs(restEffs), false, laterTexts(opt, s)) : null;
              fired.push({ kind, text: norm(s.text), line: norm(/^\d/.test(opt) ? opt : '\u2022 ' + opt), covered, pr, ly });
            }
          });
          continue;
        }
        (ab.options || []).forEach((opt, oi) => {
          const optEffs = fireAbility(base, ab, kind, opt, states, check);
          if (optEffs.length) optionHit = true;
          // A trigger's one-line options ("become 4/1 or 1/4", Master of Winds) are recorded
          // like modes, so a diff shows when one of them changes.
          if (kind === 'trigger') for (const l of effectSigs(optEffs).split('\n').filter(Boolean)) rec.fx.push(kind + ' ' + ab.index + ' mode ' + oi + '|' + l);
        });
        const sents = splitSentences(ab.effectText);
        for (const s of sents) {
          let covered = optionHit, pr = null, ly = null;
          if (!covered) {
            const rest = removeSpan(ab.effectText, s);
            const restEffs = rest ? fireAbility(base, ab, kind, rest, states, null) : [];
            covered = rest ? effectSigs(restEffs) !== fullSigs : full.length > 0;
            // (An ability offered as options is parsed option by option; nothing to probe here.)
            if (covered) {
              pr = probeSentence(ab.effectText, s, (t) => fireAbility(base, withText(ab, ab.effectText, t), kind, t, states, null), full);
              ly = layerJudge(s.text, kind, layerSigs(full), layerSigs(restEffs), false, laterTexts(ab.effectText, s));
            }
          }
          fired.push({ kind, text: norm(s.text), line: norm(ab.fullText), covered, pr, ly });
        }
      } catch (e) { rec.errors.push(errInfo('fire ' + kind, e)); }
    }
  } catch (e) { rec.errors.push(errInfo('extract abilities', e)); }

  // Which oracle lines are abilities (so their sentences are judged by firing too)?
  const lines = W.split('\n');
  const abilityLine = new Set();
  // Classified as the site reads them: with the card's own name as "this card" ("You may exert
  // Themberchaud as he attacks. When you do, …" is a trigger only once it says "this card").
  const selfLines = lines.map(norm);
  try {
    for (const a of Battlefield.extractTriggeredAbilities(selfLines)) {
      abilityLine.add(a.index);
      // The "• …" mode lines of a "choose one —" trigger belong to it.
      if (/\n\s*(?:\u2022|\d+(?:\u2014\d+)? \|)/.test(a.fullText)) a.options.forEach((_, oi) => abilityLine.add(a.index + 1 + oi));
    }
    for (const a of Battlefield.extractActivatedAbilities(selfLines)) {
      abilityLine.add(a.index);
      if (a.options && /\n\s*(?:\u2022|\d+(?:\u2014\d+)? \|)/.test(a.fullText)) a.options.forEach((_, oi) => abilityLine.add(a.index + 1 + oi));
    }
  } catch (e) { /* classification only */ }

  const usedFired = new Set();
  for (const s of splitSentences(W)) {
    let covered = false, pr = null, wasFired = false, restSigs = null, ly = null;
    try {
      const rest = removeSpan(W, s);
      const p2 = addCard(withOracle(card, faceIndex, rest), faceIndex, isSpell);
      const restEffs = ownEffects(p2);
      restSigs = layerSigs(restEffs);
      covered = effectSigs(restEffs) !== baseSigs;
    } catch (e) { rec.errors.push(errInfo('add (sentence removed)', e)); covered = true; }
    const text = norm(s.text);
    let ctx = isSpell ? 'spell' : 'static';
    if (abilityLine.has(s.line)) {
      ctx = 'ability';
      // The fired copy of this sentence has its cost / trigger condition cut off the front.
      const lc = text.toLowerCase();
      fired.forEach((f, i) => {
        const ft = f.text.toLowerCase();
        // (_readAsTrigger: a line fired in other words, "If enchanted land would be destroyed, instead …".)
        if (lc.endsWith(ft) || withX(text).toLowerCase().endsWith(ft) || String(_readAsTrigger(text)).toLowerCase().endsWith(ft)) { usedFired.add(i); ctx = f.kind; wasFired = true; covered = covered || f.covered; pr = pr || f.pr; ly = ly || f.ly; }
      });
    }
    // A sentence of an ability is probed where it was fired; any other, in the card's own text.
    if (covered && !wasFired) {
      try { pr = probeSentence(W, s, (t) => ownEffects(addCard(withOracle(card, faceIndex, t), faceIndex, isSpell)), baseEffs, _structureLayers(W)); }
      catch (e) { rec.errors.push(errInfo('probe', e)); }
      if (restSigs !== null) ly = layerJudge(text, ctx, layerSigs(baseEffs), restSigs, /\*/.test(String(face.power || card.power || '') + String(face.toughness || card.toughness || '')), laterTexts(W, s, norm), _structureLayers(W));
    }
    const sent = withProbes({ ctx, text, line: norm(lines[s.line] || ''), covered }, pr);
    if (ly) sent.ly = ly;
    rec.sentences.push(sent);
  }
  // Abilities the permanent has that are not lines of its own text (saga chapters, levels, …).
  fired.forEach((f, i) => {
    if (usedFired.has(i)) return;
    const sent = withProbes({ ctx: f.kind, text: f.text, line: f.line, covered: f.covered }, f.pr);
    if (f.ly) sent.ly = f.ly;
    rec.sentences.push(sent);
  });
  return rec;
}

/* ─── Probing who a sentence reaches ───
   The probes above read the parsed effects, which hold who is affected as a function and so
   cannot show it. This one reads the board instead: the same 22 blank witnesses on each side
   of a two-player board, and which of them change against the same text with the sentence
   (or, when it has two subjects, that subject's clause) taken out. For a sentence whose
   subject is a group of permanents ("Other Elves you control get …"):
     side  - "you control" reaches nothing of theirs, "your opponents control" nothing of
             mine, and a subject naming no controller reaches both sides alike;
     words - the controller phrase, "other", colour, card type, subtype, token, legendary,
             "with <keyword>" and "power N or less" are each swapped for another of their kind.
             A word is unread when no swap of it changes which witnesses are affected.
   Without "other" the source is affected too; when it is not one of the group, or already
   has what is granted, the board cannot show that and the check is inert, as is any check
   on a sentence that reaches no witness (the board has no chosen types).
   A mode's sentence is read with that mode picked, a Saga with every chapter reached, and a
   sentence behind something the site asks about (kicked, "{G} was spent", "if you do") with
   that answered Yes.
   A subject that asks for a state no witness is in (attacking, blocking, tapped, with a counter,
   modified) gets a witness in that state added to each side.
   A sentence that reaches nobody because no witness has its subtype ("Dragons you control") is
   judged again with a witness of that subtype added to each side; when it still reaches nobody,
   with a subtype of the board standing in. Reaching the stand-in's witnesses and not its own
   is "unread" for the subtype word. */
const W_CARDS = [
  ['Goblin', 'Creature — Goblin', ['R'], ''],
  ['Elf', 'Creature — Elf', ['G'], ''],
  ['Zombie', 'Creature — Zombie', ['B'], ''],
  // (The two keywords in one line, as 1,159 cards print theirs: "with flying" must see the second.)
  ['Bird', 'Creature — Bird', ['U'], 'Banding, flying'],
  ['Human', 'Creature — Human Soldier', ['W'], ''],
  ['Spider', 'Creature — Spider', ['G'], 'Banding, reach'],
  ['Golem', 'Artifact Creature — Golem', [], ''],
  ['Eldrazi', 'Creature — Eldrazi', [], ''],
  ['Nymph', 'Enchantment Creature — Nymph', ['U'], ''],
  ['Giant', 'Legendary Creature — Giant', ['R'], ''],
  // The creatures that are not 2/2, from 1 to 10 in power and in toughness: "base power and
  // toughness 2/2" and X/X with the sweep's X = 2 show on them, and "power 4 or greater" has
  // somebody to reach. Two are lopsided, to tell power from toughness.
  ['Kobold', 'Creature — Kobold', ['R'], '', null, [1, 1]],
  ['Ogre', 'Creature — Ogre', ['B'], '', null, [3, 3]],
  ['Crab', 'Creature — Crab', ['U'], '', null, [1, 4]],
  ['Boar', 'Creature — Boar', ['G'], '', null, [4, 1]],
  ['Rhino', 'Creature — Rhino', ['W'], '', null, [5, 5]],
  ['Leviathan', 'Creature — Leviathan', ['U'], '', null, [10, 10]],
  ['Soldier Token', 'Token Creature — Soldier', ['W'], ''],
  ['Gear', 'Artifact — Equipment', [], ''],
  ['Treasure Token', 'Token Artifact — Treasure', [], ''],
  ['Shrine', 'Enchantment — Shrine', ['W'], ''],
  ['Forest', 'Basic Land — Forest', [], ''],
  ['Tower', 'Land', [], ''],
];
const W_N = W_CARDS.length;
let witnessBoard = false, witnessIds = [];
// Witnesses one sentence asks for on top of the standing ones (see probeSubject), in W_CARDS form.
let extraW = [];
// A leveler's brackets shut each other out, so one of its lines reaching nobody means nothing.
let levelerFace = false;
// A creature witness is a 2/2 (the Ogre a 3/3, a made one what its subject asks) with mana
// value 3, so "power and toughness equal to its mana value" (March of the Machines) shows on
// one that is reached.
function witnessCard(w, side) {
  const free = /Land|Token/.test(w[1]), creature = /Creature/.test(w[1]);
  const c = { name: 'Witness ' + w[0] + ' ' + side, layout: /Token/.test(w[1]) ? 'token' : 'normal', type_line: w[1], oracle_text: w[3],
    mana_cost: free ? '' : creature ? '{3}' : '{2}', cmc: free ? 0 : creature ? 3 : 2, colors: w[2], color_identity: w[2], keywords: w[3] ? w[3].split(', ') : [] };
  if (creature) { c.power = String((w[5] || [2, 2])[0]); c.toughness = String((w[5] || [2, 2])[1]); }
  if (/Planeswalker/.test(w[1])) c.loyalty = '3';
  return c;
}
function addWitnesses() {
  const opp = Battlefield.addPlayer('Opponent');
  witnessIds = [];
  for (const side of ['player_0', opp.id]) {
    Battlefield.activePlayerId = side;
    for (const w of W_CARDS.concat(extraW)) {
      const p = Battlefield.addPermanent(witnessCard(w, side), { suppressPrompt: true, controller: side, owner: side, isToken: /Token/.test(w[1]) });
      witnessIds.push(p.id);
      // An added witness in the state its subject asks for (see subjectWitness).
      const st = w[4] || {};
      // (Set on both sides at once, which no game allows: only the player whose turn it is
      // attacks, Battlefield.toggleAttacking. The probe reads words, and "attacking creatures
      // you control" shows its "you control" only on a board where both sides attack.)
      if (st.attacking) p.traits = (p.traits || []).filter(t => t !== 'Blocking').concat('Attacking');
      if (st.blocking) p.traits = (p.traits || []).filter(t => t !== 'Attacking').concat('Blocking');
      if (st.tapped) Battlefield.toggleTapped(p.id);
      if (st.counter) Battlefield.addCounter(p.id, st.counter, 1);
      if (st.commander) Battlefield.commanders.push({ card: null, name: p.name, imageUri: null, castCount: 0, linkedPermId: p.id });
    }
  }
  Battlefield.activePlayerId = 'player_0';
  dummyId = witnessIds[0];
}

const _stateSig = (st) => st ? JSON.stringify([st.types, st.supertypes, st.subtypes, st.colors, st.abilities, st.power, st.toughness, st.traits || []]) : 'none';
// [my witnesses…, their witnesses…, the source]. The source's own text is left out of its
// abilities, so that a sentence shows on its source only by what it does to it.
function boardSig(sourceId) {
  const states = Battlefield.getAllFinalStates();
  const perm = sourceId && Battlefield.getPermById(sourceId), st = states.get(sourceId);
  const own = new Set(((perm && perm.printedAbilities) || []).map(a => String(a).trim().toLowerCase()));
  const src = st && Object.assign({}, st, { abilities: (st.abilities || []).filter(a => !own.has(String(a).trim().toLowerCase())) });
  return witnessIds.map(id => _stateSig(states.get(id))).concat([_stateSig(src)]);
}

const S_VERB = /\b(?:gets?|gains?|ha(?:s|ve)|loses?|becomes?|is|are|can't)\b/i;
const S_NOT_GROUP = /^(?:you|it|they|that|those|this|these|enchanted|equipped|fortified|target|up to|put|destroy|exile|sacrifice|return|choose|tap|untap|draw|create|search|reveal|counter|then|if|when|whenever|at|as|its|their|your|his|her|one|two|three|x|a|an|the)\b/i;
const S_NOT_SUBJECT = /,|\u0001|\btarget\b|:/i;
const S_TYPE_TO = { creature: ['artifact', 'enchantment', 'land'], artifact: ['enchantment', 'land', 'creature'], enchantment: ['artifact', 'land', 'creature'], land: ['artifact', 'enchantment', 'creature'] };
// The witnesses' own types last: a subject joined to a wider one ("Slivers you control and
// nontoken creatures you control" - Rukarumel) only shows a swap to a type that widens it.
const S_SUB_TO = { creatureTypes: ['Goblin', 'Elf', 'Soldier'], landTypes: ['Forest', 'Island', 'Goblin'], artifactTypes: ['Treasure', 'Equipment', 'Goblin'], enchantmentTypes: ['Shrine', 'Aura', 'Goblin'] };
// Words that sit in the subject without naming permanents on the battlefield.
const S_OFF_BOARD = [
  /\b[\w\-]+\s+cards?\s+(?:in|from)\s+[^,.]*?\b(?:librar(?:y|ies)|graveyards?|hands?|exile)\b/gi,   // "land cards in your library"
  /\b[\w\-]+\s+spells?\b(?:\s+you\s+(?:cast|control))?/gi,
];
// _effectMask, with an ability word ("Synapse Creature — …") and those words blanked as well.
function _subjectMask(text) {
  let { m } = _effectMask(text.replace(/^\s*[A-Z][^{\n.;:"“”—]{0,40}—\s*/, _blank));
  for (const re of S_OFF_BOARD) m = m.replace(re, _blank);
  return m;
}

// The sentence cut into one clause per subject: "creatures you control get +1/+1 and creatures
// your opponents control get -1/-1" (Zealous Persecution) is two. Each is
// { a, v: its subject is [a, v), cut: [from, to) removes the clause, cap } - offsets into text.
function subjectClauses(text) {
  const m = _subjectMask(text);
  const lead = m.search(/\S/), v0 = S_VERB.exec(m);
  if (lead < 0 || !v0) return { m, clauses: [] };
  const end = text.replace(/[\s.]+$/, '').length;
  const starts = [{ sepAt: lead, a: lead, v: v0.index }];
  const sep = /,?\s+and\s+/gi;
  sep.lastIndex = v0.index;
  let x;
  while ((x = sep.exec(m))) {
    const a = x.index + x[0].length, v = S_VERB.exec(m.slice(a));
    if (!v) break;
    const subj = m.slice(a, a + v.index).trim();
    if (!subj || S_NOT_SUBJECT.test(subj) || S_NOT_GROUP.test(subj)) continue;
    starts.push({ sepAt: x.index, a, v: a + v.index });
  }
  return { m, clauses: starts.map((c, i) => ({ a: c.a, v: c.v, alone: starts.length === 1,
    cut: i === 0 ? [lead, starts.length > 1 ? starts[1].a : end] : [c.sepAt, i + 1 < starts.length ? starts[i + 1].sepAt : end], cap: i === 0 })) };
}

// The swappable words of one subject, m[a, v): { parts: [{ k, what, a, b, to: [candidates], cap }], side, S }.
function subjectParts(text, m, a, v) {
  const S = ' '.repeat(a) + m.slice(a, v), lead = S.search(/\S/);
  if (lead < 0 || S_NOT_SUBJECT.test(S) || S_NOT_GROUP.test(S.slice(lead))) return null;
  // One permanent, not a group: the card's own power and toughness, or the card by name
  // ("Faerie Swarm's power and toughness are each equal to …", "Winter Soldier gets +2/+0 …").
  // (Not "Creatures with power less than this creature's power", a group compared with the card.)
  const own = S.trim().toLowerCase().match(/^(.+?)'s\s+(?:base\s+)?(?:power|toughness)\b/);
  if ((own && (/^(?:this \w+|it)$/.test(own[1]) || subjectCardNames.includes(own[1]))) || subjectCardNames.some(n => n && S.trim().toLowerCase() === n)) return null;
  const lower = text.toLowerCase(), parts = [];
  let x;
  const each = (re, fn) => { re.lastIndex = 0; while ((x = re.exec(S))) fn(x); };
  each(/\byou control\b|\byour team controls\b/gi, x => parts.push({ k: 'controller', what: x[0], a: x.index, b: x.index + x[0].length, to: ['your opponents control'] }));
  each(/\byour opponents control\b|\ban opponent controls\b|\byou don't control\b/gi, x => parts.push({ k: 'controller', what: x[0], a: x.index, b: x.index + x[0].length, to: ['you control'] }));
  // ("Henry Wu and other Human creatures you control": the card is named beside the others.)
  each(/\bother\s+/gi, x => /\band\s+$/i.test(S.slice(0, x.index)) || parts.push({ k: 'other', what: 'other', a: x.index, b: x.index + x[0].length, to: [''], cap: x.index === lead }));
  each(/\b(non)?(white|blue|black|red|green)\b/gi, x => {
    const at = x.index + (x[1] || '').length;
    const to = P_COLORS.filter(c => !lower.includes(c));
    parts.push({ k: 'color', what: x[0], a: at, b: at + x[2].length, to: to.length ? to : ['white'] });
  });
  each(/\b(non)?(artifact|creature|enchantment|land)(s?)\b/gi, x => {
    const at = x.index + (x[1] || '').length;
    // ("Creatures blocking or blocked by this creature": the card, not the group.)
    if (/\bthis\s+$/i.test(S.slice(0, x.index))) return;
    // ("Each equipped creature and Equipment you control": nobody is equipped here; joinedFace judges both subjects.)
    if (/\beach (?:equipped|enchanted) $/i.test(S.slice(0, x.index))) return;
    // ("Artifact creatures" must not become "artifact artifacts".)
    let to = S_TYPE_TO[x[2].toLowerCase()].filter(t => !new RegExp('\\b' + t, 'i').test(S));
    if (!to.length) return;
    if (x[2][0] !== x[2][0].toLowerCase()) to = to.map(t => t[0].toUpperCase() + t.slice(1));
    parts.push({ k: 'card type', what: x[0], a: at, b: at + x[2].length, to });
  });
  each(/\bnontoken creatures\b|\bcreature tokens\b/gi, x => {
    let to = /^non/i.test(x[0]) ? 'creature tokens' : 'nontoken creatures';
    if (/^[A-Z]/.test(x[0])) to = to[0].toUpperCase() + to.slice(1);
    parts.push({ k: 'token', what: x[0], a: x.index, b: x.index + x[0].length, to: [to] });
  });
  each(/\b(non)?legendary\b/gi, x => parts.push({ k: 'legendary', what: x[0], a: x.index, b: x.index + x[0].length,
    to: [x[1] ? (/^N/.test(x[0]) ? 'Legendary' : 'legendary') : (/^L/.test(x[0]) ? 'Nonlegendary' : 'nonlegendary')] }));
  each(new RegExp('\\bwith(?:out)?\\s+(' + P_KW + ')\\b', 'gi'), x => {
    const at = x.index + x[0].length - x[1].length;
    parts.push({ k: 'has keyword', what: x[0], a: at, b: at + x[1].length, to: ['flying', 'reach'].filter(k => k !== x[1].toLowerCase()) });
  });
  // The creature witnesses run from 1 to 10 in power and toughness: 0 leaves all of them on one
  // side of the line and 11 on the other.
  each(/\b(?:power|toughness)\s+(\d+)\s+or\s+(less|greater)\b/gi, x => {
    const at = x.index + x[0].indexOf(x[1]);
    parts.push({ k: 'size', what: x[0], a: at, b: at + x[1].length, to: ['0', '11'] });
  });
  each(/[A-Z][A-Za-z'\-]*/g, x => {
    const w = x[0], lw = w.toLowerCase();
    if (P_CARD_TYPES.includes(lw.replace(/s$/, '')) || P_COLORS.includes(lw)) return;
    let sing = w, kind = _subtypeOf(w);
    if (!kind) { sing = _ownSingular(w); kind = _subtypeOf(sing); }
    if (!kind) { sing = singularizeCreatureType(w); kind = _subtypeOf(sing); }
    if (!kind && /s$/.test(w)) { sing = w.slice(0, -1); kind = _subtypeOf(sing); }
    if (!kind || /\bthis $/i.test(text.slice(0, x.index))) return;   // ("this Vehicle" is the card itself, whatever word is written)
    const plural = sing !== w;
    const to = S_SUB_TO[kind].filter(t => !text.includes(t)).map(t => !plural ? t : _subtypeOf(t) === 'creatureTypes' ? pluralizeCreatureType(t) : t + 's');
    if (to.length) parts.push({ k: 'subtype', what: w, a: x.index, b: x.index + w.length, to, sing, kind, S });
  });
  if (!parts.length) return null;
  // Whose permanents the subject can reach, when its words settle that.
  const mine = /\byou control\b|\byour team controls\b/i.test(S), theirs = /\byour opponents control\b|\ban opponent controls\b|\byou don't control\b/i.test(S);
  const side = mine && !theirs ? 'mine' : theirs && !mine ? 'theirs' : (!mine && !theirs && !/\b(?:you|your|opponents?|players?|controller|owner)\b/i.test(S)) ? 'both' : null;
  return { parts, side, S };
}

// The card being probed, by its full and short name, lower case (set by subjectFace).
let subjectCardNames = [];
const _capFirst = (t) => t.replace(/^\s*[a-z]/, ch => ch.toUpperCase());

// The singular of a subtype's plural, worked out here and not by the parser's own helper: a
// witness built from the parser's reading of "Dwarves" would agree with the parser when both are wrong.
const S_SINGULAR = { dwarves: 'Dwarf', elves: 'Elf', wolves: 'Wolf', werewolves: 'Werewolf', mice: 'Mouse', oxen: 'Ox',
  heroes: 'Hero', fungi: 'Fungus', pegasi: 'Pegasus', cyclopes: 'Cyclops', geese: 'Goose', faeries: 'Faerie',
  zombies: 'Zombie', pixies: 'Pixie', genies: 'Genie', kavu: 'Kavu', thieves: 'Thief', octopuses: 'Octopus' };
function _ownSingular(w) {
  const l = w.toLowerCase();
  if (S_SINGULAR[l]) return S_SINGULAR[l];
  if (/ies$/.test(l)) return w.slice(0, -3) + 'y';
  if (/men$/.test(l)) return w.slice(0, -3) + 'man';
  if (/(?:x|ch|sh|ss)es$/.test(l)) return w.slice(0, -2);
  return /s$/.test(l) ? w.slice(0, -1) : w;
}
// What a subject asks of its permanents beyond what they are: "Attacking creatures you control",
// "Other tapped creatures", "Each creature you control with a +1/+1 counter on it", "Modified creatures".
function subjectState(S) {
  const st = {};
  if (/(?<!non)\battacking\b/i.test(S)) st.attacking = true;
  else if (/\bblocking\b/i.test(S)) st.blocking = true;
  if (/(?<!un)\btapped\b/i.test(S)) st.tapped = true;
  const c = S.match(/\bwith\s+(?:an?\s+|one or more\s+)?(?:([+-]\d\/[+-]\d|[a-z]+)\s+)?counters?\s+on\s+(?:it|them)\b/i);
  if (c) st.counter = c[1] || '+1/+1';
  else if (/\bmodified\b/i.test(S)) st.counter = '+1/+1';
  if (/\bcommanders?\b/i.test(S)) st.commander = true;
  return Object.keys(st).length ? st : null;
}
// One witness (W_CARDS form, with its state fifth) for a subject S that reached nobody: of the
// subtypes ps that S names (none: a plain one), with the rest of what the subject asks of it -
// "white Knights", "Zombie tokens", "legendary Dragons", "attacking Vampires".
function subjectWitness(S, ps, st) {
  const has = (re) => re.test(S);
  const head = { creatureTypes: 'Creature', artifactTypes: 'Artifact', landTypes: 'Land', enchantmentTypes: 'Enchantment' };
  const types = [...new Set(ps.map(p => head[p.kind]))];
  for (const t of ['Artifact', 'Enchantment', 'Land', 'Planeswalker', 'Creature']) if (!types.includes(t) && has(new RegExp('(?<!non)\\b' + t + '(?:s)?\\b', 'i')) && (t === 'Creature' || !ps.length || has(new RegExp('\\b' + t + ' creatures?\\b', 'i')))) types.push(t);
  // Only a creature attacks or blocks, and a subject that names no type ("attacking tokens") means one.
  if (!types.length || ((st && (st.attacking || st.blocking || st.commander)) && !types.includes('Creature') && !types.includes('Planeswalker'))) types.push('Creature');
  types.sort((a, b) => (a === 'Creature') - (b === 'Creature'));
  let named = P_COLORS.filter(c => has(new RegExp('(?<!non)\\b' + c + '\\b', 'i')));
  // A creature witness has a colour unless the subject says otherwise: "All Slivers are
  // colorless" (Ghostflame Sliver) shows on nothing that is colourless already.
  if (!named.length && types.includes('Creature') && !has(/(?<!non)\bcolorless\b/i)) named = P_COLORS.filter(c => !has(new RegExp('non' + c, 'i'))).slice(0, 1);
  if (has(/(?<!non)\bmulticolored\b/i)) named = ['white', 'blue'];
  const colors = named.map(c => c === 'blue' ? 'U' : c[0].toUpperCase());
  // "with defender", "with power 4 or greater": the witness has it.
  const kw = (S.match(new RegExp('\\bwith\\s+(' + P_KW + ')\\b', 'i')) || [])[1];
  const size = S.match(/\bwith\s+(power|toughness)\s+(\d+)\s+or\s+(?:greater|less)\b/i);
  const pt = size && types.includes('Creature') ? [+size[2], +size[2]] : null;
  const subs = ps.length ? ps.map(p => p.sing) : [types.includes('Creature') ? 'Scout' : types[0] === 'Artifact' ? 'Clue' : types[0] === 'Land' ? 'Desert' : 'Rune'];
  const legendary = has(/(?<!non)\blegendary\b/i) || types.includes('Planeswalker');
  const line = (has(/\btokens?\b/i) ? 'Token ' : '') + (legendary ? 'Legendary ' : '') + (has(/(?<!non)\bsnow\b/i) ? 'Snow ' : '') + types.join(' ') + ' — ' + subs.join(' ');
  const how = st ? Object.keys(st).map(k => k === 'counter' ? 'with a ' + st.counter + ' counter' : k) : [];
  const name = how.filter(h => !/^with/.test(h)).concat(P_COLORS.filter(c => has(new RegExp('(?<!non)\\b' + c + '\\b', 'i'))), has(/(?<!non)\blegendary\b/i) ? ['legendary'] : [],
    subs, has(/\btokens?\b/i) ? ['token'] : [], how.filter(h => /^with/.test(h))).join(' ');
  const text = kw ? kw[0].toUpperCase() + kw.slice(1) : '';
  return [name + (kw ? ' with ' + kw : '') + (pt ? ' ' + pt.join('/') : ''), line, colors, text, st, pt];
}

// A sentence whose amount is zero on the witness board ("+1/+1 for each charge counter on this
// artifact", "+X/+X, where X is the number of experience counters you have") reaches nobody and
// says nothing. amountSetup reads the amount's own words, not the parser's, and returns what
// puts some of it on the board: { early(card), late(perm), what } or null. early runs on the
// card and the board before the sentence is read (for a fired ability, before it is fired,
// as X is counted then); late on the permanent the sentence is on (the spell, the card or
// the fired ability). The setup is the one the words ask for: counters "on this creature" go
// on the card and counters "on it" on the creatures it reaches, so an amount read off the
// wrong permanent still reaches nobody.
const AMOUNT_RE = /\b(?:for each|where (?:X|\d+) is(?: the (?:total )?number of)?|equal to the (?:total )?number of)\s+([^.;"]+)/i;
const AMOUNT_GRAVEYARD = [
  { name: 'Graveyard Bear', type_line: 'Creature — Bear', mana_cost: '{1}{G}', cmc: 2, layout: 'normal', oracle_text: '', colors: ['G'], power: '2', toughness: '2' },
  { name: 'Graveyard Shock', type_line: 'Instant', mana_cost: '{R}', cmc: 1, layout: 'normal', oracle_text: '', colors: ['R'] },
  { name: 'Graveyard Land', type_line: 'Land', mana_cost: '', cmc: 0, layout: 'normal', oracle_text: '', colors: [] },
  { name: 'Graveyard Relic', type_line: 'Artifact', mana_cost: '{3}', cmc: 3, layout: 'normal', oracle_text: '', colors: [] },
];
// ownCard, given for a sentence whose subject is the card itself, makes "it" the card ("for each
// oil counter on it", "for each Aura attached to it") and adds what the count's own kind asks for
// (countKindSetup: "named <the card>", "Assassin card in your graveyard", "Officer token").
/* The spells on the board as cast into the board as it is now, as fired abilities are fired after a setup. */
function _castInto() {
  const spells = Battlefield.permanents.filter(p => p.isSpell && p._castStates);
  if (!spells.length) return;
  Battlefield._invalidate();
  const all = Battlefield.permanents, effs = Battlefield.effects, ids = new Set(spells.map(p => p.id));
  Battlefield.permanents = all.filter(p => !ids.has(p.id)); Battlefield.effects = effs.filter(e => !ids.has(e.sourceId));
  let now;
  try { now = Battlefield.getAllFinalStates(); } finally { Battlefield.permanents = all; Battlefield.effects = effs; Battlefield._invalidate(); }
  for (const p of spells) p._castStates = now;
}
function amountSetup(text, shortName, ownCard) {
  const am = text.match(AMOUNT_RE);
  if (!am) return null;
  const A = am[1], early = [], late = [], what = [];
  // ("for each oil counter on it": the card; "each other creature with a +1/+1 counter on it": not.)
  const itIsCard = !!ownCard && !/\bwith(?:out)?\b/i.test(A);
  const self = new RegExp("^(?:this \\w+|him|her|" + (itIsCard ? 'it|' : '') + (shortName ? shortName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') : 'this') + ")\\b", 'i');
  const c = A.match(/(?:(?:^|\s)([+-]\d+\/[+-]\d+|[a-z]+)\s+)?counters?\s+on\s+(.+)$/i);
  if (c && !/^(?:experience|poison|energy|rad|lore)$/i.test(c[1] || '') && !/\bamong\b/i.test(A)) {
    const kind = c[1] && !/^(?:of|the|a|an|each|more)$/i.test(c[1]) ? c[1].toLowerCase() : 'charge';
    if (/^(?:it|them)\b/i.test(c[2]) && !(itIsCard && /^it\b/i.test(c[2]))) {
      what.push(kind + ' counter on each creature witness');
      early.push(() => { for (const id of witnessIds) { const p = Battlefield.getPermById(id); if (p && (p.printedTypes || []).includes('Creature')) Battlefield.addCounter(id, kind, 1); } });
    } else if (self.test(c[2].trim())) {
      what.push('2 ' + kind + ' counters on the card');
      early.push((card) => Battlefield.addCounter(card.id, kind, 2));
    }
  }
  if (/\bexperience counters?\b/i.test(A)) {
    what.push('2 experience counters');
    early.push(() => { Battlefield.gameState.experienceCounters = 2; for (const pl of Battlefield.players) if (pl.gameState) pl.gameState.experienceCounters = 2; });
  }
  if (/\bcast (?:your|a) commander\b/i.test(A)) {
    what.push('a commander cast twice');
    early.push(() => Battlefield.commanders.push({ card: null, name: 'Amount Commander', imageUri: null, castCount: 2, linkedPermId: null }));
  }
  const att = A.match(/\battached to (.+)$/i);
  if (att) {
    // The board's Equipment (the Gear), each side's own, looked up on the board as it is then.
    const gears = () => witnessIds.filter(id => /Gear/.test((Battlefield.getPermById(id) || {}).name || ''));
    if (itIsCard && /^it\b/i.test(att[1]) && /\bAuras?\b/.test(A)) {
      what.push('an Aura attached to the card');
      early.push((card) => {
        const a = Battlefield.addPermanent({ name: 'Amount Aura', layout: 'normal', type_line: 'Enchantment — Aura', oracle_text: 'Enchant creature',
          mana_cost: '{1}', cmc: 1, colors: [], color_identity: [], keywords: [] }, { suppressPrompt: true, controller: 'player_0', owner: 'player_0' });
        Battlefield.setTarget(a.id, card.id);
      });
    }
    if (/^(?:it|them)\b/i.test(att[1]) && !(itIsCard && /^it\b/i.test(att[1]))) {
      what.push('the Gear attached to a creature witness');
      early.push(() => gears().forEach((g, i) => Battlefield.applyEquipAttachment(g, 0, witnessIds[i * (witnessIds.length / 2)])));
    } else if (self.test(att[1].trim())) {
      what.push('the Gear attached to the card');
      early.push((card) => { const g = gears()[0]; if (g) Battlefield.applyEquipAttachment(g, 0, card.id); });
    }
  }
  if (/\bgraveyards?\b/i.test(A)) {
    // ("each graveyard with seven or more cards in it": that many.)
    const atLeast = (A.match(/\b(\w+) or more cards\b/i) || [])[1], nCards = Math.max(4, (atLeast && _parseWordNumber(atLeast)) || 0);
    what.push(nCards + ' cards in each graveyard');
    early.push(() => {
      for (const pl of Battlefield.players) for (let i = 0; i < nCards; i++) Battlefield.addToGraveyard(pl.id, JSON.parse(JSON.stringify(AMOUNT_GRAVEYARD[i % AMOUNT_GRAVEYARD.length])));
      // A spell already cast reads the graveyards it was cast into (_firedAtGraveyards): it is
      // cast into these, as a fired ability is fired after them.
      for (const p of Battlefield.permanents) if (p._firedAtGraveyards) p._firedAtGraveyards = _snapshotGraveyards();
    });
  }
  // A permanent the board does not have: one on each side ("Swamp you control", "Vampires you
  // control", "snow permanents", "Cowards your opponents control").
  if (!/\bgraveyards?\b|\bcards?\b|\bcounters?\b|\battached\b/i.test(A)) {
    const made = [];
    for (const m of A.matchAll(/[A-Z][A-Za-z'\-]*/g)) {
      let sing = m[0], kind = _subtypeOf(sing);
      if (!kind) { sing = _ownSingular(m[0]); kind = _subtypeOf(sing); }
      if (!kind || W_CARDS.some(w => w[1].endsWith('— ' + sing))) continue;
      const basic = kind === 'landTypes' && ['Plains', 'Island', 'Swamp', 'Mountain', 'Forest'].includes(sing);
      made.push([sing, (new RegExp('\\b' + m[0] + ' tokens?\\b').test(A) ? 'Token ' : '') + { creatureTypes: 'Creature', landTypes: basic ? 'Basic Land' : 'Land', artifactTypes: 'Artifact', enchantmentTypes: 'Enchantment' }[kind] + ' — ' + sing, kind === 'creatureTypes' ? ['B'] : [], '']);
    }
    // ("snow lands you control": a snow land; "snow permanents": any snow permanent.)
    if (/(?<!non)\bsnow\s+lands?\b/i.test(A)) made.push(['Snow Tundra', 'Snow Land', [], '']);
    else if (/(?<!non)\bsnow\s+creatures?\b/i.test(A)) made.push(['Snow Yeti', 'Snow Creature — Yeti', ['G'], '']);
    else if (/(?<!non)\bsnow\b/i.test(A)) made.push(['Snow Clue', 'Snow Artifact — Clue', [], '']);
    if (made.length) {
      what.push(made.map(w => w[1]).join('; ') + ' on each side');
      early.push(() => {
        const sides = Battlefield.players.map(pl => pl.id), was = Battlefield.activePlayerId;
        for (const side of sides) { Battlefield.activePlayerId = side; for (const w of made) Battlefield.addPermanent(witnessCard(w, side), { suppressPrompt: true, controller: side, owner: side }); }
        Battlefield.activePlayerId = was;
      });
    }
  }
  // "For each other attacking Pirate": everybody the board has or was given attacks. "Defending player controls": the card itself attacks.
  const fights = ownCard && (/\battacking\b/i.test(A) ? 'attacking' : /\bdefending player\b/i.test(A) ? 'defended' : null);
  if (ownCard) {
    // (Named only when it put something on the board or in a graveyard.)
    const size = () => Battlefield.permanents.length + Battlefield.players.reduce((n, pl) => n + (pl.graveyard || []).length, 0);
    early.push((card) => { const n0 = size(); countKindSetup(card, A, ownCard); if (size() !== n0 && !what.includes('what the count names')) what.push('what the count names'); });
  }
  // A count the site asks for by hand ("for each card discarded this way").
  late.push((p) => { if (Battlefield.effects.some(e => e.sourceId === p.id && e.params && e.params.byHandCount)) { Battlefield.setCDAValue(p.id, 2); what.includes('a count of 2 typed in') || what.push('a count of 2 typed in'); } });
  const run = (fns, p) => { for (const f of fns) f(p); Battlefield._invalidate(); };
  // (A spell counts as it resolves, CR 608.2h: one already cast is cast into the board the steps make, _castInto.)
  if (fights) {
    what.push(fights === 'attacking' ? 'your creatures attacking' : 'the card attacking');
    early.push((card) => { for (const p of fights === 'attacking' ? Battlefield.permanents.slice() : [card]) if (p.id === card.id || (p.controller === card.controller && (p.printedTypes || []).includes('Creature'))) attackWith(p.id); });
  }
  const setup = (p) => { setup.early(p); run(late, p); };
  setup.early = (card) => { run(early, card); _castInto(); };
  setup.late = (p) => run(late, p);
  setup.what = what;
  return setup;
}

// A sentence a made-to-fit witness must show: its subject is made only of words the witness
// is built from, and what it does is a plain +N/+N or a list of keywords, with no amount,
// condition or choice that could be zero or unmet on the board.
const S_PLAIN_SUBJECT = new RegExp("^(?:\\s|,|\\b(?:all|each|other|and|or|non|nontoken|tokens?|legendary|snow|multicolored|creatures?|artifacts?|enchantments?|lands?|permanents?|planeswalkers?|"
  + "you control|your team controls|your opponents control|an opponent controls|you don't control|attacking|blocking|tapped|modified|commanders?|with|" + P_KW + "|" + P_COLORS.join('|') + ")\\b|-|\u0002)*$", 'i');
const S_PLAIN_GRANT = "(?:gets? [+-]\\d+\\/[+-]\\d+|(?:ha(?:s|ve)|gains?) " + P_KW + "(?:(?:,| and|, and) " + P_KW + ")*)";
const S_PLAIN_EFFECT = new RegExp("^" + S_PLAIN_GRANT + "(?: and " + S_PLAIN_GRANT + ")?(?: until end of turn)?\\.?$", 'i');
function plainSentence(text, c) {
  let S = c.S;
  for (const p of c.ps.slice().sort((x, y) => y.a - x.a)) S = S.slice(0, p.a) + '\u0002' + S.slice(p.b);
  // Not a named or conditional line ("Threshold — …", "IV — Oblivion — …"), which the board may
  // not have reached (a Saga's own chapters it has: the card is read with every lore counter on
  // it); not a subject with spells or cards in it; and not a keyword given to those that have it
  // ("with flanking have flanking"), which shows on nobody.
  const chapter = (text.match(/^\s*[IVX]+(?:\s*,\s*[IVX]+)*\s*—\s*/) || [''])[0].length;
  if (/—/.test(text.slice(chapter)) || c.S.replace(/\s+/g, '') !== text.slice(chapter, c.v).replace(/\s+/g, '')) return false;
  const kw = (S.match(new RegExp('\\bwith\\s+(' + P_KW + ')\\b', 'i')) || [])[1];
  if (kw && new RegExp('\\b' + kw + '\\b', 'i').test(text.slice(c.v))) return false;
  return S_PLAIN_SUBJECT.test(S) && S_PLAIN_EFFECT.test(text.slice(c.v).trim());
}

// sigOf(sentence) -> the board with the sentence replaced by that text. Returns the checks made.
// absent, when given, collects the subtype words of each subject that reached no witness.
let groupAlone = null;   // sentence -> the board with a spell or permanent of that sentence alone, for a printed line being judged
function judgeSubject(text, sigOf, absent) {
  const rows = [], WC = W_CARDS.concat(extraW), n = WC.length;
  const { m, clauses } = subjectClauses(text);
  let before = null;
  for (const c of clauses) {
    const sp = subjectParts(text, m, c.a, c.v);
    if (!sp) continue;
    // The reference keeps every other sentence, mode and subject where it was: this sentence
    // saying nothing about the board, or saying everything but this subject's clause.
    let without = 'Draw a card.';
    if (!c.alone) {
      const rest = text.slice(c.cut[1]);
      without = (text.slice(0, c.cut[0]) + (c.cap ? _capFirst(rest) : rest)).replace(/\s{2,}/g, ' ').replace(/\s+\./g, '.');
    }
    let ref;
    try { ref = sigOf(without); before = before || sigOf(text); }
    catch (e) { rows.push({ k: 'error', what: sp.S.trim(), verdict: 'error', msg: String(e && e.message) }); continue; }
    const affected = (sig) => sig.slice(0, 2 * n).map((s, i) => s !== ref[i]);
    const any = (sig) => affected(sig).some(Boolean);
    const names = (sig) => affected(sig).map((y, i) => y ? (i < n ? 'my ' : 'their ') + WC[i % n][0] : null).filter(Boolean).join(', ') || 'nothing';
    const witnesses = (sig) => sig.slice(0, 2 * n).join('\n');
    const hit = names(before);
    if (absent && !any(before)) absent.push({ S: sp.S, v: c.v, alone: c.alone, ps: sp.parts.filter(p => p.k === 'subtype' && !/non-$/i.test(text.slice(0, p.a))) });
    if (sp.side) {
      const aff = affected(before);
      // A rule against attacking you says nothing about your own creatures, whoever the
      // subject is ("Creatures can't attack you unless …").
      const side = sp.side === 'both' && /^\s*can't attack (?:you|planeswalkers you control)\b/i.test(text.slice(c.v)) ? 'theirs' : sp.side;
      let good = true;
      for (let i = 0; i < n; i++) if (side === 'mine' ? aff[i + n] : side === 'theirs' ? aff[i] : aff[i] !== aff[i + n]) good = false;
      // Confirmed on the sentence alone: without it a later "those creatures" (Unbreakable Formation) names nothing, and changes others.
      if (!good && groupAlone) {
        const r1 = groupAlone(without), g1 = groupAlone(text), a1 = g1.slice(0, 2 * n).map((s, i) => s !== r1[i]);
        good = a1.some(Boolean) && a1.every((y, i) => !y || (side === 'mine' ? i < n : side === 'theirs' ? i >= n : a1[(i + n) % (2 * n)]));
      }
      rows.push({ k: 'side: ' + side, what: sp.S.trim(), verdict: !any(before) ? 'inert' : good ? 'ok' : 'wrong side', hit });
    }
    for (const p of sp.parts) {
      const row = { k: p.k, what: p.what, hit };
      if (/non-?$/i.test(text.slice(0, p.a))) row.neg = true;
      try {
        for (const to of p.to) {
          let tried = text.slice(0, p.a) + to + text.slice(p.b);
          if (p.cap) tried = text.slice(0, p.a) + _capFirst(text.slice(p.b));
          const after = sigOf(tried);
          // Without "other" the source is one of the group. Read with it there, the source
          // was reached all along; reached neither way, the board cannot tell.
          const read = p.k === 'other' ? after[2 * n] !== before[2 * n] : witnesses(after) !== witnesses(before);
          if (!row.tried || read) { row.tried = tried; row.hitAfter = names(after); }
          row.verdict = read ? 'ok' : p.k === 'other' ? (before[2 * n] !== ref[2 * n] ? 'unread' : 'inert') : any(before) ? 'unread' : 'inert';
          if (read) break;
        }
      } catch (e) { row.verdict = 'error'; row.msg = String(e && e.message); }
      rows.push(row);
    }
  }
  return rows;
}

function probeSubject(text, sigOf) {
  // A mode's bullet (or its Spree or pawprint cost, or a die-roll row's range) stays where it is.
  const pre = (text.match(/^\s*(?:•\s*|\+\s*(?:\{[^}]*\})+\s*—\s*|(?:\{P\})+\s*—\s*|\d+(?:—\d+)? \|\s*)/) || [''])[0];
  if (pre) { const whole = sigOf; sigOf = (t) => whole(pre + t); text = text.slice(pre.length); }
  const absent = [];
  const rows = judgeSubject(text, sigOf, absent);
  const parts = absent.flatMap(c => c.ps);
  const reached = (list) => list.some(r => r.hit && r.hit !== 'nothing');
  const twin = (list, row) => list.filter(r => r.k === row.k)[rows.filter(r => r.k === row.k).indexOf(row)];
  const settled = (r) => r && r.verdict !== 'inert' && r.verdict !== 'error';
  const witnessLabel = (ws) => ws.map(w => w[1] + (w[3] ? ' with ' + w[3].toLowerCase() : '') + (w[5] ? ' ' + w[5].join('/') : '') + (w[4] ? ' (' + Object.keys(w[4]).map(k => k === 'counter' ? w[4].counter + ' counter' : k).join(', ') + ')' : '')).join('; ');

  // "Creatures of the chosen color without flying" (Teferi's Moat): no red witness flies or has
  // reach, so the keyword swapped for another reaches the same creatures. A witness of the
  // subject that has the keyword is added to each side and the sentence judged again ("the
  // chosen color" being the sweep's red).
  if (rows.some(r => r.k === 'has keyword' && (r.verdict === 'unread' || r.verdict === 'inert'))) {
    const { m, clauses } = subjectClauses(text), kwMade = [];
    for (const c of clauses) {
      const sp = subjectParts(text, m, c.a, c.v);
      if (!sp || !sp.parts.some(p => p.k === 'has keyword')) continue;
      const S = sp.S.replace(new RegExp('\\bwithout\\s+(' + P_KW + ')\\b', 'gi'), 'with $1').replace(/\bthe chosen colou?r\b/gi, 'red');
      kwMade.push(subjectWitness(S, sp.parts.filter(p => p.k === 'subtype'), subjectState(sp.S)));
    }
    if (kwMade.length) {
      let withKw = [];
      const was = extraW;
      extraW = was.concat(kwMade);
      try { withKw = judgeSubject(text, sigOf, null); } catch (e) { withKw = []; } finally { extraW = was; }
      rows.forEach((row, i) => {
        const t = twin(withKw, row);
        if (row.k === 'has keyword' && (row.verdict === 'unread' || row.verdict === 'inert') && settled(t)) rows[i] = Object.assign({}, t, { witness: witnessLabel(kwMade) });
      });
    }
  }
  if (!absent.length) return rows;

  // "Dragons you control get +1/+0" reaches no witness because none is a Dragon, which says
  // nothing about "you control". Each side gets a Dragon and the sentence is judged again.
  // Subtype words side by side are one witness ("Elf Warriors"). The same for a state no
  // witness is in: "Attacking creatures you control" gets an attacking creature on each side.
  const made = [];
  for (const c of absent) {
    const st = subjectState(c.S), groups = [];
    for (const p of c.ps) {
      const g = groups[groups.length - 1], last = g && g[g.length - 1];
      if (last && p.kind === last.kind && !text.slice(last.b, p.a).trim()) g.push(p); else groups.push([p]);
    }
    // (No subtype of its own: one witness of whatever else the subject asks - "Land creatures
    // you control", "Creatures you control with defender".)
    if (!groups.length) groups.push([]);
    for (const g of groups) made.push(subjectWitness(c.S, g, st));
  }
  let withW = [];
  const same = (o, w) => o[1] === w[1] && String(o[2]) === String(w[2]) && JSON.stringify(o[4] || null) === JSON.stringify(w[4] || null);
  const added = made.filter((w, i, all) => !W_CARDS.concat(extraW, all.slice(0, i)).some(o => same(o, w)));
  if (added.length) {
    const was = extraW;
    extraW = was.concat(added);
    try { withW = judgeSubject(text, sigOf, null); } catch (e) { withW = []; } finally { extraW = was; }
  }
  const label = witnessLabel(added);
  rows.forEach((row, i) => {
    const t = twin(withW, row);
    // (A witness made for the subject is nothing that a "non-" word leaves out, so that word
    // swapped for another still reaches it: "nonland creature with an everything counter".)
    if ((row.verdict === 'inert' || row.k === 'subtype') && settled(t) && !(t.neg && t.verdict === 'unread')) rows[i] = Object.assign({}, t, { witness: label });
  });
  if (reached(withW)) return rows;
  // Witnesses made to be what the subject names, a plain effect, and still nobody is reached.
  if (!/\|/.test(pre) && !levelerFace && absent.length === 1 && absent[0].alone && plainSentence(text, absent[0]))
    rows.push({ k: 'reach', what: absent[0].S.trim(), verdict: 'nobody', hit: 'nothing', witness: label || 'none needed' });

  // Still nobody: a subtype the board has stands in for each of them. (Each gets a stand-in of
  // its own: "Goblin creatures and other Goblin creatures" would hide a word of one half behind
  // the other.) A sentence that reaches the stand-in's witnesses and not the ones made for its
  // own words did not read those words.
  let stood = text;
  if (!parts.length) return rows;
  parts.forEach((p, i) => { p.as = p.to[i % p.to.length]; });
  for (const p of parts.slice().sort((x, y) => y.a - x.a)) stood = stood.slice(0, p.a) + p.as + stood.slice(p.b);
  let again = [];
  try { again = judgeSubject(stood, sigOf, null); } catch (e) { /* the sentence stays inert */ }
  rows.forEach((row, i) => {
    const t = twin(again, row);
    if (row.k === 'subtype' && parts.some(p => p.what === row.what) && added.length && reached(again))
      rows[i] = { k: 'subtype', what: row.what, verdict: 'unread', hit: 'nothing', witness: label, tried: stood, hitAfter: (again.find(r => r.hit !== 'nothing') || {}).hit };
    else if (row.verdict === 'inert' && row.k !== 'subtype' && settled(t)) rows[i] = Object.assign({}, t, { standIn: stood });
  });
  return rows;
}

/* ─── Probing a sentence whose subject is the card itself ───
   "This creature gets +1/+1 …", "Until end of turn, this land becomes a 3/3 …", "Winter Soldier
   gains …", and in a fired ability "it" after a trigger condition about the card alone ("Whenever
   this creature attacks, it gets +1/+0") or after a sentence of the same unit about the card. The
   group probe leaves these out (S_NOT_GROUP), so a self effect that reached nobody, or another
   permanent, went unseen (Xathrid Slyblade, 2026-12-11). On the witness board, against the same
   text with the sentence replaced by "Draw a card.", the card must change and no witness may
   (elsewhere). A sentence that changes nothing is inert, unless it is plain (no condition or
   ability word, only +N/+N and keyword lists, at least one of them given): then it is nobody. A
   sentence with a second, group subject ("This creature and other Elves you control get …") is
   judged on the card alone; its group half is the group probe's. */
const SELF_SKIP = '(?:turn|way|ability|abilities|spell|emblem|card|combat|effect|game|phase|step)\\b';
const SELF_OTHER_OBJ = /\b(?:another|other|target|enchanted|equipped|fortified|each|all)\b|\b(?:a|an|one or more|that|those|any|two or more)\s+(?:[\w\-]+\s+){0,2}?(?:creatures?|permanents?|artifacts?|lands?|enchantments?|tokens?|planeswalkers?|battles?)\b/i;
// ("becomes a Human", "becomes a 2/2 creature with all creature types": no copy, no choice, and
// no colour: "becomes a random color" is no type.)
const SELF_GRANT = "(?:gets? [+-]\\d+\\/[+-]\\d+|(?:ha(?:s|ve)|gains?|loses?) " + P_KW + "(?:(?:,| and|, and) " + P_KW + ")*"
  + "|becomes? an? (?!cop(?:y|ies)\\b|target\\b|monarch\\b|(?:random )?colou?r\\b)(?:\\d+\\/\\d+ )?[\\w'\\-]+(?: (?!until\\b)[\\w'\\-]+)*?)";
const SELF_PLAIN = new RegExp("^" + SELF_GRANT + "(?:(?:,| and|, and) " + SELF_GRANT + ")*(?: until end of turn)?\\.?$", 'i');
const _reEsc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
// Does the sentence open with the card as its subject? -> { subj, plain, cond } or null.
// In a fired ability's text the card's own name reads "this card" (_replaceProperNounSelfRef), so
// there "this card" is the card too: cardOk. Not where the ability speaks of the card in another
// zone (FIRED_ZONE_CARD: "Return this card from your graveyard …", "this card is in your hand"),
// and never in printed static text, where "this card" is the card off the battlefield.
const FIRED_ZONE_CARD = /\bthis card(?:\s+(?:is|was|would be|is still))?\s+(?:from|in|into|on (?:the )?(?:top|bottom) of)\s+(?:your|a|an|its owner's|their|that player's|the)?\s*(?:\w+'s\s+)?(?:graveyard|hand|library|exile|command zone)\b/i;
function selfHead(text, itOk, cardOk) {
  let t = text.replace(/^\s*[IVX]+(?:\s*,\s*[IVX]+)*\s*—\s*/, '');
  let cond = t !== text;
  const aw = t.replace(/^\s*[A-Z][^{\n.;:"“”—]{0,40}—\s*/, '');
  if (aw !== t) { cond = true; t = aw; }
  t = t.trim();
  const dur = (t.match(/^until (?:end of turn|your next turn)\s*,\s*/i) || [''])[0];
  t = t.slice(dur.length);
  const pre = (t.match(/^(?:as long as|during|if|while|for as long as)\b[^,]*,\s*/i) || [''])[0];
  if (pre) cond = true;
  t = t.slice(pre.length);
  const names = subjectCardNames.filter(n => n && n.length > 2).map(_reEsc);
  const subj = '(?:this\\s+(?!' + SELF_SKIP + ")[A-Za-z][\\w\\-]*" + (cardOk ? '|this\\s+card' : '') + (names.length ? '|' + names.join('|') : '') + (itOk ? '|it' : '') + ')';
  const m = t.match(new RegExp('^(' + subj + ")(?:'s\\s+(?:base\\s+)?(?:power|toughness)\\b[^.]*?\\b(?:is|are)\\b|\\s+(?:gets?|gains?|has|loses?|becomes?|is|can't)\\b)", 'i'));
  if (!m) return null;
  const rest = t.slice(m[1].length).trim();
  return { subj: m[1], cond, plain: !cond && SELF_PLAIN.test(rest) && /^(?:gets?|has|gains?|becomes?)\b|(?:,| and) (?:gets?|has|gains?|becomes?)\b/i.test(rest) };
}
// The self check of one sentence: [{ k: 'self', what, verdict, hit, plain? }]. A self clause after
// a group subject (selfAfterGroup) is judged against the sentence without that clause (head.ref)
// and read from its own words (head.own): { k: 'self clause', … }.
function judgeSelf(text, sigOf, head) {
  const row = { k: head.k || 'self', what: head.subj };
  const refText = head.ref || 'Draw a card.', own = head.own || text;
  try {
    const ref = sigOf(refText), got = sigOf(text);
    const src = got.length - 1, WC = W_CARDS.concat(extraW), n = WC.length;
    const aff = got.map((s, i) => s !== ref[i]);
    row.hit = aff.map((y, i) => !y ? null : i === src ? 'the card' : (i < n ? 'my ' : 'their ') + WC[i % n][0]).filter(Boolean).join(', ') || 'nothing';
    let others = (head.ref ? true : subjectClauses(text).clauses.length < 2) && aff.slice(0, src).some(Boolean);
    // Confirmed on the card with this sentence alone: another of its sentences may read what this
    // one changes ("Creatures with power less than this creature's power can't block it").
    if (others && head.alone) {
      const r1 = head.alone(refText), g1 = head.alone(text);
      if (!g1.slice(0, g1.length - 1).some((s1, i) => s1 !== r1[i])) { others = false; row.alone = true; }
    }
    if (others) row.verdict = 'elsewhere';
    else if (aff[src]) row.verdict = 'ok';
    else {
      row.verdict = 'inert';
      // Only what can show on the card as it is on the board: power and toughness on a creature
      // (CR 208.3: a noncreature has none), "becomes a …" in words it does not have already.
      let st = null;
      try { st = JSON.parse(ref[src]); } catch (e) { /* no state */ }
      const has = st ? [].concat(st[0] || [], st[1] || [], st[2] || []).map(w => String(w).toLowerCase()) : [];
      row.creature = has.includes("creature");
      const pt = /\bgets? [+-](?:\d+|X)\/[+-](?:\d+|X)\b/i.test(own), grants = /\b(?:gains?|has)\b/i.test(own);
      const bec = (own.match(/\bbecomes? an? ([\w'\- ]+?)(?: until\b|\.|$)/i) || [])[1];
      const becShows = bec && bec.toLowerCase().split(/\s+/).some(w => !has.includes(w) && !has.includes(w.replace(/s$/, '')));
      if (head.plain && (grants || becShows || (pt && row.creature))) row.plain = true;
    }
  } catch (e) { row.verdict = 'error'; row.msg = String(e && e.message); }
  return [row];
}

/* A self clause after another subject: "Other Elves you control get +1/+1 and this creature gains
   flying" (a group: no printed card words it so, 2026-12-11), "Target creature gets -0/-X until end
   of turn and Drana gets +X/+0 until end of turn", "If you do, draw a card and this creature gets
   +2/+0 until end of turn". selfHead reads only a sentence that opens with the card, so these went
   unjudged. A group half is the group probe's; the clause is judged with judgeSelf against the
   sentence without it (a trailing duration or "as long as …" stays, as it reads on both halves).
   The clause is found in the subject mask (not inside quotes), introduced by "and" or "then", its
   subject "this <word>" or the card's name; not one inside a condition ("If it's heads and this
   creature has deathtouch", "if … and this enchantment has two or more quest counters on it").
   Returns a head for judgeSelf ({ k, subj, cond, plain, plainRest, ref, own }) or null. */
const SELF_TAIL = /\s+(?:until end of turn|until your next turn|this turn|(?:for )?as long as [^.]*|during [^.]*|while [^.]*)\s*\.?\s*$/i;
function selfAfterGroup(text) {
  const { m, clauses } = subjectClauses(text);
  const names = subjectCardNames.filter(n => n && n.length > 2).map(_reEsc);
  // (A fired ability's text has the card's name as "this card": Drana, Gollum.)
  const subj = '(?:this\\s+card|this\\s+(?!' + SELF_SKIP + ")[A-Za-z][\\w\\-]*" + (names.length ? '|' + names.join('|') : '') + ')';
  const re = new RegExp(',?\\s+(?:and|then)\\s+(' + subj + ")\\s+(?:gets?|gains?|has|loses?|becomes?|is|can't)\\b", 'gi');
  const x = re.exec(m);
  if (!x || !m.slice(0, x.index).trim()) return null;
  // (The words since the last comma before the clause: a condition's, or an effect's.)
  if (/^\s*(?:if|when|whenever|at|as long as|for as long as|while|unless|any time|during)\b/i.test(m.slice(0, x.index).split(/,\s*/).pop())) return null;
  const at = x.index + x[0].length - x[0].replace(/^,?\s+(?:and|then)\s+/i, '').length;
  // The clause runs to the next group clause, or to the end of the sentence less its tail.
  const next = clauses.find(c => c.a > at);
  const body = text.replace(/[\s.]+$/, '');
  let end = next ? next.cut[0] : body.length;
  const tail = next ? '' : ((body.slice(at).match(SELF_TAIL) || [''])[0]);
  if (!next) end -= tail.length;
  // (Kept once: "Target creature gets -0/-X until end of turn and Drana gets +X/+0 until end of turn".)
  const keep = SELF_TAIL.test(text.slice(0, x.index)) ? '' : tail;
  const ref = (text.slice(0, x.index) + keep + text.slice(end + tail.length)).replace(/\s{2,}/g, ' ').replace(/\s+\./g, '.');
  const own = text.slice(at, end).trim();
  const ownSubj = text.slice(at, at + x[1].length), rest = own.slice(ownSubj.length).trim();
  // (A condition or ability word anywhere in the sentence, or a chapter.)
  const cond = /^\s*[IVX]+(?:\s*,\s*[IVX]+)*\s*—/.test(text) || /^\s*[A-Z][^{\n.;:"“”—]{0,40}—/.test(text) ||
    /^\s*(?:until (?:end of turn|your next turn)\s*,\s*)?(?:as long as|during|if|while|for as long as)\b/i.test(text) || /^\s*(?:as long as|during|while|for as long as)\b/i.test(tail.trim());
  const plainRest = SELF_PLAIN.test(rest + (/^\s*until end of turn/i.test(tail) ? ' until end of turn' : '')) && /^(?:gets?|has|gains?|becomes?)\b|(?:,| and) (?:gets?|has|gains?|becomes?)\b/i.test(rest);
  return { k: 'self clause', subj: ownSubj, cond, plain: !cond && plainRest, plainRest, ref, own };
}

/* The preamble of a modal ability, from its own words: the first line of its full text after the
   trigger condition (an ability word first) or the cost, less a closing dash. "Whenever you scry,
   choose one and Glorfindel gets +1/+1 until end of turn." (with "• …" modes below) gives "choose
   one and this card gets +1/+1 until end of turn."; "When …, choose one —" gives "choose one".
   Only the modes were units, so a self clause there went unjudged (2026-12-12). preambleRest
   takes "choose …" (and the "and" after it) off the start of each sentence: what is fired besides
   the picked mode. */
function modalPreamble(full, kind) {
  let head = String(full || '').split('\n')[0].trim();
  if (kind === 'trigger') {
    head = head.replace(/^[^{\n.;"—]+—\s*(?=(?:when(?:ever)?|at)\b)/i, '');
    const comma = _triggerConditionCommaIndex(head);
    if (comma < 0) return null;
    head = head.slice(comma + 1);
  } else {
    let q = false, colon = -1;
    for (let i = 0; i < head.length && colon < 0; i++) { if (head[i] === '"') q = !q; else if (head[i] === ':' && !q) colon = i; }
    if (colon < 0) return null;
    head = head.slice(colon + 1);
  }
  head = head.replace(/\s*—\s*$/, '').trim();
  return head || null;
}
const preambleRest = (t) => String(t || '').split(/(?<=\.)\s+/)
  .map(x => x.replace(/^\s*(?:you may\s+)?choose\s+[^.—]*?(?:\s+and\s+|\s*[.—]\s*$|\s*$)/i, '')).filter(x => x.trim()).join(' ');

/* ─── A condition on the card itself, set up on the board ───
   "As long as you control an Island, this creature gets +1/+1", "Threshold — As long as seven or
   more cards are in your graveyard, …", "This creature has first strike as long as it's attacking".
   The self check above leaves a sentence whose condition the witness board does not meet inert.
   conditionSetup reads the condition's own words (never the parser's reading) and puts on the
   board what they ask for, as amountSetup does for an amount; every part of the condition must be
   read (parts joined by "and" each, the first of "or" alternatives), else null. The setup is
   { early(card), late(perm), what, plain, failed }: plain when the sentence without its condition
   is a plain self sentence (then the card still unchanged is "nobody"), failed when the board
   refused a step (a noncreature cannot attack).
   att, given for an Aura's or Equipment's "enchanted / equipped …" sentence, returns the id of the
   permanent the card is attached to (null when unattached): there "it" and "enchanted creature" in
   the condition are that permanent, and a step about it is skipped while the card is unattached.
   A quality of that permanent ("as long as it's white / legendary / an enchantment / a Goblin")
   is no step but setup.pick, a test of a W_CARDS entry: attachedFace attaches the card to a
   witness that passes it.
   member, given for a group sentence whose subject is "each / every …" ({ S, ps }: the subject's
   words and subtype parts), makes "it" in the condition each one of the group: "it has an odor
   counter on it" puts that counter on every witness, "it's a creature" adds a witness of the
   subject that is also a creature to each side (setup.witnesses, put in extraW while judged).
   A trailing "if …" is a condition as well ("… doesn't untap during your untap step if this Aura
   has a pupa counter on it", whose "during" is the rule's own), unless the rest has another "if". */
const C_NUM = { a: 1, an: 1, one: 1, another: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12, fifteen: 15, twenty: 20 };
const _cNum = (w) => C_NUM[String(w).toLowerCase()] || parseInt(w, 10) || null;
const C_CARD_TYPES = ['Creature', 'Instant', 'Sorcery', 'Land', 'Artifact', 'Enchantment', 'Planeswalker', 'Battle'];
const C_PERMANENT_TYPES = ['Creature', 'Artifact', 'Enchantment', 'Land', 'Planeswalker'];
const C_COLOR = { white: 'W', blue: 'U', black: 'B', red: 'R', green: 'G' };
/* A sentence with a condition per part: "This creature has trample as long as you control a Beast,
   haste as long as you control a Goblin, …" (Tribal Golem, Tek), "Equipped creature has lifelink
   if you control a Cleric, deathtouch if you control a Rogue, …" (Multiclass Baldric), "Each
   creature you control has vigilance if it's white, hexproof if it's blue, …" (Scion of Draco),
   "… gain protection from white if you control a Plains, from blue if you control an Island, …"
   (Dominaria's Judgment). Read from the text's shape alone: one subject, then two or more parts,
   each "<what> as long as / if <condition>", joined by "," / ", and" / "and"; a part without a verb
   takes the one before it ("haste" -> "has haste"; "from blue" -> "gain protection from blue").
   Not a sentence that opens with a condition, mixes "as long as" and "if", or whose later part
   has a subject of its own ("…, and creatures you control get +1/+0 if {R} was spent": two
   clauses, which the group probe judges apart). -> { lead, subject, kind, parts: [{ text, cond }] }
   or null. Each part's text is a sentence of its own, with the lead ("Until end of turn, ") and
   the subject in front; part.content is its words after the subject, without the condition.
   With free, items of no condition before the first part are parts too, with cond null ("that
   creature gets +2/+0, gains trample if it's red, and gains vigilance if it's white", Aurelia,
   Exemplar of Justice; only targetFace asks for them). */
const PART_VERB = /\b(?:gets?|has|have|gains?|loses?)\b/i;
function conditionParts(text, free) {
  const raw = String(text || '').trim().replace(/\.\s*$/, '');
  const lead = (raw.match(/^(?:[IVX]+(?:\s*,\s*[IVX]+)*\s*—\s*)?(?:[A-Z][^{\n.;:"“”—]{0,40}—\s*)?(?:[Uu]ntil (?:end of turn|your next turn)\s*,\s*)?/) || [''])[0];
  const body = raw.slice(lead.length);
  if (/^(?:as long as|for as long as|if|when|whenever|at|during|while|unless|as)\b/i.test(body)) return null;
  const mask = body.replace(/"[^"]*"|“[^”]*”/g, (q) => 'Q'.repeat(q.length));
  const keys = [...mask.matchAll(/\s((?:for\s+)?as long as|if)\s/gi)];
  if (keys.length < 2) return null;
  const kinds = new Set(keys.map(k => /^if$/i.test(k[1]) ? 'if' : 'as long as'));
  if (kinds.size > 1) return null;
  const v = mask.slice(0, keys[0].index).search(PART_VERB);
  if (v <= 0) return null;
  const subject = body.slice(0, v).trim(), contents = [], conds = [], freeItems = [];
  let from = v;
  for (let i = 0; i < keys.length; i++) {
    const kEnd = keys[i].index + keys[i][0].length;
    // (With free, the items before the first conditioned one, each with its own verb.)
    if (i === 0 && free && /,/.test(mask.slice(from, keys[i].index))) {
      const seps = [...mask.slice(from, keys[i].index).matchAll(/,\s*(?:and\s+)?/g)], last = seps[seps.length - 1];
      let at = from;
      for (const sp of seps) {
        const item = body.slice(at, from + sp.index).trim();
        if (!item || !PART_VERB.test(item.split(/\s+/)[0])) return null;
        freeItems.push(item);
        at = from + sp.index + sp[0].length;
      }
      from = from + last.index + last[0].length;
    }
    const content = body.slice(from, keys[i].index).trim(), cMask = mask.slice(from, keys[i].index).trim();
    // (A later part with a verb past its first word has a subject of its own.)
    // (Nor a part with an item of no condition: "gets +2/+0, gains trample if it's red".)
    if ((i > 0 && cMask.search(PART_VERB) > 0) || /,/.test(cMask)) return null;
    let condEnd = body.length;
    if (i + 1 < keys.length) {
      const seps = [...mask.slice(kEnd, keys[i + 1].index).matchAll(/,\s*(?:and\s+)?|\s+and\s+/g)];
      if (!seps.length) return null;
      const last = seps[seps.length - 1];
      condEnd = kEnd + last.index;
      from = condEnd + last[0].length;
    }
    const cond = body.slice(kEnd, condEnd).trim();
    if (!content || !cond || /[,;:]/.test(mask.slice(kEnd, condEnd))) return null;
    contents.push(content); conds.push(cond);
  }
  const full = [];
  contents.forEach((c, i) => {
    if (i === 0 || PART_VERB.test(c.split(/\s+/)[0])) { full.push(c); return; }
    const prev = full[i - 1], w = ' ' + c.split(/\s+/)[0] + ' ', at = prev.indexOf(w);
    full.push(at > 0 ? prev.slice(0, at + 1) + c : prev.match(/^\S+/)[0] + ' ' + c);
  });
  return { lead, subject, kind: [...kinds][0], parts: freeItems.map(c => ({ text: lead + subject + ' ' + c + '.', cond: null, content: c }))
    .concat(full.map((c, i) => ({ text: lead + subject + ' ' + c + ' ' + keys[i][1] + ' ' + conds[i] + '.', cond: conds[i], content: c }))) };
}

// The sentence cut into its condition and the rest, or null. (Not a sentence with a condition per
// part: read by its last condition alone, every other part was judged under the wrong one.)
function _selfCondition(text) {
  if (conditionParts(text)) return null;
  // ("Max speed — This creature has lifelink": the condition is in the lead, CR 702.179.)
  const fast = text.match(/^\s*Max speed —\s*((?!when|at\b)[^:]+)$/i);
  if (fast) return { kind: 'as long as', cond: 'you have max speed', rest: fast[1] };
  let t =text.replace(/^\s*[IVX]+(?:\s*,\s*[IVX]+)*\s*—\s*/, '').replace(/^\s*[A-Z][^{\n.;:"“”—]{0,40}—\s*/, '').trim();
  t = t.replace(/^until (?:end of turn|your next turn)\s*,\s*/i, '');
  let m = t.match(/^(as long as|for as long as|during|while)\s+([^,]+),\s*(.+)$/i);
  if (m) return { kind: m[1].toLowerCase(), cond: m[2].trim(), rest: m[3] };
  // ("Enchanted creature doesn't untap during your untap step if this Aura has a pupa counter on
  // it": that "during" belongs to the rule, and the trailing "if …" is the condition.)
  const hid = t.replace(/\bdo(?:es)?n't untap during\b(?=[^,.;"]*?\buntap steps?\b)/gi, (x) => x.replace(/during$/i, '\u0003'));
  const back = (x) => x.replace(/\u0003/g, 'during');
  m = hid.match(/^(.+?)\s+(as long as|for as long as|during|while)\s+([^,.;"]+)\.?$/i);
  if (m) return { kind: m[2].toLowerCase(), cond: back(m[3].trim()), rest: back(m[1]) + '.' };
  // (Not "lifelink if you control a Cleric, …, and flying if you control a Wizard": each part has its own.)
  m = hid.match(/^(.+?)\s+if\s+([^,.;"]+)\.?$/i);
  if (m && !/\bif\b/i.test(m[1])) return { kind: 'if', cond: back(m[2].trim()), rest: back(m[1]) + '.' };
  return null;
}
// The type line a noun phrase of the condition names ("Island", "Jace planeswalker", "another
// multicolored permanent", "legendary creatures", "snow land"), or null for words not read.
function _condPermanent(np) {
  np = np.replace(/^(?:other|more)\s+/i, '');
  const named = np.match(/^permanents? named (.+)$/i);
  if (named) return { name: named[1].trim(), line: 'Artifact', colors: [] };
  const mate = np.match(/^creatures? named (.+)$/i);
  if (mate) return { name: mate[1].trim(), line: 'Creature — Shapeshifter', colors: ['B'] };
  if (/^outlaws?$/i.test(np)) np = 'Rogue';   // (CR 700.12)
  const pw = np.match(/^([A-Z][\w'\-]*) planeswalkers?$/);
  if (pw) return { name: pw[1], line: 'Legendary Planeswalker — ' + pw[1], colors: [] };
  const words = np.split(/\s+/);
  let sup = [], type = null, sub = null, colors = [], state = {};
  for (const w0 of words) {
    const w = w0.toLowerCase();
    if (/^(?:legendary|snow|basic)$/.test(w)) sup.push(w[0].toUpperCase() + w.slice(1));
    else if (w === 'multicolored') colors = ['W', 'U'];
    else if (C_COLOR[w]) colors = [C_COLOR[w]];
    else if (w === 'modified') state.counter = '+1/+1';
    else if (w === 'untapped') { /* a new witness is untapped */ }
    else if (w === 'tapped') state.tapped = true;
    else if (/^(?:creatures?|lands?|artifacts?|enchantments?|planeswalkers?|permanents?)$/.test(w)) type = type || w.replace(/s$/, '');
    else if (/^[A-Z]/.test(w0)) {
      let s = w0, k = _subtypeOf(s);
      if (!k) { s = _ownSingular(w0); k = _subtypeOf(s); }
      if (!k) return null;
      sub = s; type = type || { creatureTypes: 'creature', landTypes: 'land', artifactTypes: 'artifact', enchantmentTypes: 'enchantment' }[k];
      if (k === 'landTypes' && ['Plains', 'Island', 'Swamp', 'Mountain', 'Forest'].includes(s) && !sup.includes('Basic')) sup.push('Basic');
    } else return null;
  }
  if (!type) return null;
  if (type === 'permanent') type = 'creature';
  const T = type[0].toUpperCase() + type.slice(1);
  return { name: sub || T, line: (sup.length ? sup.join(' ') + ' ' : '') + T + (sub ? ' — ' + sub : ''), colors: T === 'Creature' && !colors.length ? ['B'] : colors, state };
}
// The graveyard cards a qualifier names ("seven or more cards", "four or more card types among
// cards", "a Lesson card", "an instant card and a sorcery card", "a creature card with flying").
function _condGraveyardCards(Q) {
  const q = Q.replace(/\s+cards?$/i, '');
  let n = 1, rest = q;
  const nm = q.match(/^(?:at least\s+)?(\w+)(?:\s+or more)?(?:\s+(.*))?$/i);
  if (nm && _cNum(nm[1])) { n = _cNum(nm[1]); rest = nm[2] || ''; }
  let types = [], sub = null, flying = false;
  if (/^(?:card types|mana values) among(?: cards)?$/i.test(rest)) types = C_CARD_TYPES;
  else {
    rest = rest.replace(/\bcards?\b/gi, ' ').replace(/\b(?:and\/or|and|or)\b/gi, ' ').replace(/\b(?:an?)\b/gi, ' ');
    if (/\bwith flying\b/i.test(rest)) { flying = true; rest = rest.replace(/\bwith flying\b/i, ' '); }
    for (const w0 of rest.split(/\s+/).filter(Boolean)) {
      const w = w0.toLowerCase();
      if (w === 'permanent') types.push(...C_PERMANENT_TYPES);
      else if (w === 'historic') types.push('Legendary Artifact');
      else if (C_CARD_TYPES.includes(w0[0].toUpperCase() + w.slice(1))) types.push(w0[0].toUpperCase() + w.slice(1));
      else if (/^[A-Z]/.test(w0)) {
        const k = _subtypeOf(w0) || (TypeCatalog.spellTypes.has(w0) ? 'spellTypes' : null);
        if (!k) return null;
        sub = w0; types.push({ creatureTypes: 'Creature', landTypes: 'Land', artifactTypes: 'Artifact', enchantmentTypes: 'Enchantment', spellTypes: 'Sorcery' }[k]);
      } else return null;
    }
  }
  if (flying) types = ['Creature'];
  if (!types.length) types = C_CARD_TYPES;
  n = Math.max(n, new Set(types).size === types.length ? types.length : 1);
  const cards = [];
  for (let i = 0; i < n; i++) {
    const T = types[i % types.length], land = /Land/.test(T), creature = /Creature/.test(T);
    const c = { name: 'Condition Card ' + (i + 1), type_line: T + (sub ? ' — ' + sub : ''), mana_cost: land ? '' : '{' + (i + 1) + '}', cmc: land ? 0 : i + 1,
      layout: 'normal', oracle_text: flying ? 'Flying' : '', colors: [], keywords: flying ? ['Flying'] : [] };
    if (creature) { c.power = '2'; c.toughness = '2'; }
    if (/Planeswalker/.test(T)) c.loyalty = '3';
    if (/Battle/.test(T)) c.defense = '3';
    cards.push(c);
  }
  return cards;
}
// Only the player whose turn it is attacks (Battlefield.toggleAttacking): the turn is the attacker's controller's.
function attackWith(id) {
  const ctl = (Battlefield.getPermById(id) || {}).controller || 'player_0';
  if (!(Battlefield.players.find(pl => pl.id === ctl).gameState || {}).isYourTurn) Battlefield.setTurnPlayer(ctl);
  return (Battlefield.getPermById(id).traits || []).includes('Attacking') || Battlefield.toggleAttacking(id);
}
function conditionSetup(text, shortName, ownCard, att, member) {
  const sc = _selfCondition(text);
  if (!sc) return null;
  const opp = () => (Battlefield.players.find(pl => pl.id !== 'player_0') || {}).id;
  const gs = (id) => (Battlefield.players.find(pl => pl.id === id) || {}).gameState || {};
  const me = new RegExp("^(?:" + (att || member ? '' : 'it|') + "this \\w+|" + _reEsc(shortName || 'this') + ")(?:'s|\\s+is)?\\s*", 'i');
  const held = /^(?:it|(?:enchanted|equipped|fortified) \w+)(?:'s|\s+is)?\s*/i;
  const steps = [], what = [];
  // [order, what, fn(card) -> false when the board refused it]: whose turn first, then the rest.
  const read = (c) => {
    let m;
    if (/^(?:your turn|it's your turn)$/i.test(c)) return [0, 'your turn', () => { Battlefield.setTurnPlayer('player_0'); return true; }];
    if (/^(?:turns other than yours|an opponent's turn|it's not your turn)$/i.test(c)) return [0, "an opponent's turn", () => { Battlefield.setTurnPlayer(opp()); return true; }];
    if ((m = c.match(/^(?:you|(an opponent)) ha(?:ve|s) no cards in hand$/i))) return [1, 'no cards in hand', () => { gs(m[1] ? opp() : 'player_0').handSize = 0; return true; }];
    if ((m = c.match(/^you have (\w+) or more life$/i)) && _cNum(m[1])) return [1, m[1] + ' life', () => { gs('player_0').currentLife = _cNum(m[1]); return true; }];
    if ((m = c.match(/^an opponent has (\w+) or less life$/i)) && _cNum(m[1])) return [1, 'an opponent at ' + m[1] + ' life', () => { gs(opp()).currentLife = _cNum(m[1]); return true; }];
    if ((m = c.match(/^your life total is (?:at least (\w+) )?greater than your starting life total$/i))) return [1, 'life above the starting total', () => { const g = gs('player_0'); g.currentLife = (g.startingLife || 20) + ((m[1] && _cNum(m[1])) || 1); return true; }];
    if ((m = c.match(/^an opponent (?:has (\w+) or more poison counters|is poisoned)$/i))) return [1, 'an opponent poisoned', () => { gs(opp()).poisonCounters = (m[1] && _cNum(m[1])) || 1; return true; }];
    if ((m = c.match(/^you've drawn (\w+) or more cards this turn$/i)) && _cNum(m[1])) return [1, m[1] + ' cards drawn', () => { gs('player_0').drawsThisTurn = _cNum(m[1]); return true; }];
    if (/^you have the city's blessing$/i.test(c)) return [1, "the city's blessing", () => { gs('player_0').hasCityBlessing = true; return true; }];
    if (/^you have max speed$/i.test(c)) return [1, 'max speed', () => { gs('player_0').hasMaxSpeed = true; return true; }];
    if (/^you have an enduring story$/i.test(c)) return [1, 'an enduring story', () => { gs('player_0').hasEnduringStory = true; return true; }];
    if ((m = c.match(/^you have (\w+) or fewer cards in hand$/i)) && _cNum(m[1])) return [1, m[1] + ' in hand', () => { gs('player_0').handSize = _cNum(m[1]); return true; }];
    if (/^you have more life than an opponent$/i.test(c)) return [1, 'an opponent at 5 life', () => { gs(opp()).currentLife = 5; return true; }];
    if (/^a player has more life than each other player$/i.test(c)) return [1, 'an opponent at 90 life', () => { gs(opp()).currentLife = 90; return true; }];
    if (/^a player has more cards in hand than each other player$/i.test(c)) return [1, 'nine cards in an opponent\'s hand', () => { gs(opp()).handSize = 9; return true; }];
    if (/^you have at least (\w+) life more than your starting life total$/i.test(c)) return [1, 'life far above the starting total', () => { gs('player_0').currentLife = 90; return true; }];
    if (/^you(?:'ve| have) completed a dungeon$/i.test(c)) return [1, 'a completed dungeon', () => { gs('player_0').hasCompletedDungeon = true; return true; }];
    if (/^defending player is poisoned$/i.test(c)) return [1, 'the opponent poisoned, the card attacking', (card) => { gs(opp()).poisonCounters = 1; return attackWith(card.id); }];
    if ((m = c.match(/^defending player has (\w+) or fewer cards in hand$/i))) return [1, 'no cards in the opponent\'s hand, the card attacking', (card) => { gs(opp()).handSize = 0; return attackWith(card.id); }];
    const group = /^you have a full party$/i.test(c) ? ['Cleric', 'Rogue', 'Warrior', 'Wizard'].map(s => ['Party ' + s, 'Creature — ' + s, [], ''])
      : /^creatures you control have total power 8 or greater$/i.test(c) ? [['Condition Titan', 'Creature — Giant', [], '', { power: '9', toughness: '9' }]]
      : (m = c.match(/^your team controls another (\w+)$/i)) ? [['Teammate', 'Creature — ' + m[1], [], '']] : null;
    if (group) return [3, group.map(g => g[0]).join(', '), () => {
      for (const g of group) {
        const wc = witnessCard(g.slice(0, 4), 'player_0');
        if (g[4]) Object.assign(wc, g[4]);
        Battlefield.addPermanent(wc, { suppressPrompt: true, controller: 'player_0', owner: 'player_0' });
      }
      return true;
    }];
    if (/^you're the monarch$/i.test(c)) return [1, 'the monarch', () => { gs('player_0').isMonarch = true; return true; }];
    if (/^you have the initiative$/i.test(c)) return [1, 'the initiative', () => { gs('player_0').hasInitiative = true; return true; }];
    // Graveyard cards: "there are seven or more cards in your graveyard", "a Lesson card is in your
    // graveyard", "an opponent has eight or more cards in their graveyard".
    let gy = null;
    if ((m = c.match(/^there (?:are|is|'s)\s+(.+?)\s+(?:in|among cards in) (your|a single|a|their) graveyards?$/i))) gy = [m[1].replace(/ among$/i, ' among cards'), m[2]];
    else if ((m = c.match(/^there's\s+(.+?)\s+in (your) graveyard$/i))) gy = [m[1], m[2]];
    else if ((m = c.match(/^(.+?\bcards?(?: with flying)?) (?:is|are) in (your|a) graveyard$/i))) gy = [m[1], m[2]];
    else if ((m = c.match(/^an opponent has (.+?) in their graveyard$/i))) gy = [m[1], 'opp'];
    else if ((m = c.match(/^there are (.+?) among cards in (your) graveyard$/i))) gy = [m[1] + ' among cards', m[2]];
    if (gy) {
      const cards = _condGraveyardCards(gy[0].replace(/\s+among cards$/i, ' among cards').replace(/^(.+? (?:card types|mana values))$/i, '$1 among cards'));
      if (!cards) return null;
      return [1, cards.length + ' card' + (cards.length > 1 ? 's' : '') + ' (' + [...new Set(cards.map(c => c.type_line))].join(', ') + ') in ' + (gy[1] === 'opp' ? "an opponent's" : 'your') + ' graveyard', () => {
        const who = gy[1] === 'opp' ? opp() : 'player_0';
        for (const card of cards) Battlefield.addToGraveyard(who, JSON.parse(JSON.stringify(card)));
        for (const p of Battlefield.permanents) if (p._firedAtGraveyards) p._firedAtGraveyards = _snapshotGraveyards();
        return true;
      }];
    }
    // The card itself (or, with att, the permanent it is attached to): attacking, enchanted,
    // equipped, modified, tapped, counters on it.
    const self = c.match(me), heldBy = att && !self ? c.match(held) : null;
    // (With member, "it" in "Each Vehicle you control gets +1/+1 as long as it's a creature" is
    // each one of the group.)
    const each = member && !self ? c.match(/^it(?:'s|\s+is)?\s*/i) : null;
    if (each) return memberStep(c.slice(each[0].length).trim());
    if (self || heldBy || /^attacking(?: alone)?$/i.test(c)) {
      const s = self ? c.slice(self[0].length).trim() : heldBy ? c.slice(heldBy[0].length).trim() : c;
      let got = selfStep(s);
      if (got && heldBy) { got[1] = got[1].replace(/\bthe card\b/g, 'the permanent it is attached to'); got[3] = true; }
      if (!got && heldBy) got = qualityStep(s);
      return got;
    }
    return otherStep(c);
  };
  // A quality of the permanent the card is attached to ("as long as it's white / legendary / an
  // enchantment"): the witness the card goes on is one that has it (pick), not a changed one.
  const qualityStep = (s) => {
    let m, pick = null, desc = s.toLowerCase();
    if ((m = s.match(/^(white|blue|black|red|green)$/i))) pick = (w) => w[2].includes(C_COLOR[m[1].toLowerCase()]);
    else if (/^colorless$/i.test(s)) pick = (w) => !w[2].length;
    else if (/^multicolored$/i.test(s)) pick = (w) => w[2].length > 1;
    else if (/^(?:legendary|snow)$/i.test(s)) pick = (w) => new RegExp('\\b' + s + '\\b', 'i').test(w[1].split('—')[0]);
    else if ((m = s.match(/^an? (artifact|enchantment|land|creature|planeswalker)$/i))) pick = (w) => new RegExp('\\b' + m[1] + '\\b', 'i').test(w[1].split('—')[0]);
    else if ((m = s.match(/^an? ([A-Z][\w'\-]*)$/)) && _subtypeOf(m[1])) pick = (w) => (w[1].split('—')[1] || '').trim().split(/\s+/).includes(m[1]);
    if (!pick) return null;
    const got = [2, 'attached to a witness that is ' + desc, () => true, true];
    got.pick = pick;
    return got;
  };
  // A condition on each one of the group (member: { S, ps }, the subject's words): a counter on
  // every witness ("for as long as it has an odor counter on it"), or a witness of the subject
  // that is also a creature on each side ("as long as it's a creature").
  const memberStep = (s) => {
    let m;
    if ((m = s.match(/^has (a|an|one|\w+ or more|at least \w+) ([+-]\d+\/[+-]\d+|[a-z]+) counters? on it$/i))) {
      const n = _cNum(m[1].replace(/^at least /i, '').replace(/ or more$/i, '')) || 1, kind = m[2].toLowerCase();
      return [2, n + ' ' + kind + ' counter' + (n > 1 ? 's' : '') + ' on every witness', () => { for (const id of witnessIds) Battlefield.addCounter(id, kind, n); return true; }];
    }
    if (/^a creature$/i.test(s)) {
      const S = /\bcreatures?\b/i.test(member.S) ? member.S : member.S + ' creature';
      const w = subjectWitness(S, member.ps, subjectState(member.S));
      const got = [2, w[1] + ' witness on each side', () => true];
      got.witness = w;
      return got;
    }
    // A quality of each one ("Each creature you control has vigilance if it's white"): no step, but
    // which witnesses meet it (memberPick); the board has one of every colour.
    if ((m = s.match(/^(white|blue|black|red|green)$/i))) {
      const got = [2, 'the ' + m[1].toLowerCase() + ' witnesses', () => true];
      got.memberPick = (w) => w[2].includes(C_COLOR[m[1].toLowerCase()]);
      return got;
    }
    return null;
  };
  const selfStep = (s) => {
    let m;
    if (/^attacking(?: alone)?$/i.test(s)) return [2, 'the card attacking', (card) => attackWith(card.id)];
    if (/^(?:enchanted|modified)$/i.test(s)) return [2, 'an Aura attached to the card', (card) => {
      const a = Battlefield.addPermanent({ name: 'Condition Aura', layout: 'normal', type_line: 'Enchantment — Aura', oracle_text: 'Enchant creature',
        mana_cost: '{1}', cmc: 1, colors: [], color_identity: [], keywords: [] }, { suppressPrompt: true, controller: 'player_0', owner: 'player_0' });
      Battlefield.setTarget(a.id, card.id);
      return true;
    }];
    if (/^equipped$/i.test(s)) return [2, 'the Gear attached to the card', (card) => {
      const g = witnessIds.find(id => /Gear player_0/.test((Battlefield.getPermById(id) || {}).name || ''));
      if (!g) return false;
      Battlefield.applyEquipAttachment(g, 0, card.id);
      return true;
    }];
    if (/^(?:tapped|untapped)$/i.test(s)) return [2, 'the card ' + s.toLowerCase(), (card) => {
      if (!!Battlefield.getPermById(card.id).tapped !== /^tapped$/i.test(s)) Battlefield.toggleTapped(card.id);
      return true;
    }];
    if ((m = s.match(/^has (a|an|one|\w+ or more|at least \w+) ([+-]\d+\/[+-]\d+|[a-z]+) counters? on it$/i))) {
      const n = _cNum(m[1].replace(/^at least /i, '').replace(/ or more$/i, '')) || 1, kind = m[2].toLowerCase();
      return [2, n + ' ' + kind + ' counter' + (n > 1 ? 's' : '') + ' on the card', (card) => { Battlefield.addCounter(card.id, kind, n); return true; }];
    }
    return null;
  };
  const otherStep = (c) => {
    let m;
    // Permanents: "you control an Island", "you control another multicolored permanent", "you
    // control three or more Gates", "you control no untapped lands", "an opponent controls a
    // planeswalker", "defending player controls an artifact" (the card attacking).
    if ((m = c.match(/^(you|an opponent|defending player) controls? (.+)$/i))) {
      const side = /^you$/i.test(m[1]) ? 'you' : 'opp', np0 = m[2];
      if (/^no untapped lands$/i.test(np0)) return [3, 'your lands tapped', (card) => {
        for (const p of Battlefield.permanents) if (p.controller === 'player_0' && p.id !== card.id && (p.printedTypes || []).includes('Land') && !p.tapped) Battlefield.toggleTapped(p.id);
        return true;
      }];
      if (side === 'you' && /^your commander$/i.test(np0)) return [3, 'your commander', () => {
        const p = Battlefield.addPermanent(witnessCard(['Commander', 'Legendary Creature — Human', ['W'], ''], 'player_0'), { suppressPrompt: true, controller: 'player_0', owner: 'player_0' });
        Battlefield.commanders.push({ card: null, name: p.name, imageUri: null, castCount: 0, linkedPermId: p.id });
        return true;
      }];
      const nm = np0.match(/^(a|an|another|(\w+) or more|at least (\w+)(?: other)?)\s+(.+)$/i);
      if (!nm) return null;
      const n = nm[2] ? _cNum(nm[2]) : nm[3] ? _cNum(nm[3]) : 1;
      if (!n) return null;
      const np = nm[4].split(/\s+or\s+(?:an?\s+)?/i)[0];
      const w = _condPermanent(np);
      if (!w) return null;
      const def = /^defending/i.test(m[1]);
      return [3, n + ' ' + np + ' (' + w.line + (/named/.test(np) ? ' named ' + w.name : '') + ')' + (side === 'you' ? ' of yours' : " of the opponent's") + (def ? ', the card attacking' : ''), (card) => {
        const who = side === 'you' ? 'player_0' : opp(), was = Battlefield.activePlayerId;
        Battlefield.activePlayerId = who;
        for (let i = 0; i < n; i++) {
          const wc = witnessCard([w.name, w.line, w.colors, '', w.state], who);
          if (/named/.test(np)) wc.name = w.name;
          const p = Battlefield.addPermanent(wc, { suppressPrompt: true, controller: who, owner: who });
          if (w.state && w.state.counter) Battlefield.addCounter(p.id, w.state.counter, 1);
          if (w.state && w.state.tapped) Battlefield.toggleTapped(p.id);
        }
        Battlefield.activePlayerId = was;
        if (!def) return true;
        return attackWith(card.id);
      }];
    }
    return null;
  };
  for (const part of sc.cond.split(/\s+and\s+(?=(?:you|it|it's|an opponent|there|your|defending|this)\b)/i)) {
    let got = null;
    for (const alt of part.split(/\s+or\s+(?=(?:you|it|it's|an opponent|there|your|defending|this)\b)/i)) if ((got = read(alt.trim()))) break;
    if (!got) return null;
    steps.push(got); what.push(got[1]);
  }
  if (sc.kind === 'during' && !steps.every(s => s[0] === 0)) return null;
  steps.sort((a, b) => a[0] - b[0]);
  const restHead = selfHead(sc.rest.trim(), true);
  const setup = (p) => { setup.early(p); setup.late(p); };
  setup.early = (card) => {
    for (const s of steps) {
      // (A step about the permanent the card is attached to waits for one: skipped while unattached.)
      const on = !s[3] ? card : att() ? Battlefield.getPermById(att()) : null;
      if (on && s[2](on) === false) setup.failed = true;
    }
    Battlefield._invalidate();
  };
  setup.late = () => {};
  // A spell already cast is cast into the board the steps make: its one-time condition is read off the states it was cast into (_castStates).
  const early = setup.early;
  setup.early = (card) => {
    early(card);
    _castInto();
  };
  setup.what = what;
  // Witnesses the condition asks for on each side (extraW while the sentence is judged), and
  // which witness the card is attached to.
  setup.witnesses = steps.filter(s => s.witness).map(s => s.witness);
  const picks = steps.filter(s => s.pick).map(s => s.pick);
  setup.pick = picks.length ? (w) => picks.every(f => f(w)) : null;
  const mPicks = steps.filter(s => s.memberPick).map(s => s.memberPick);
  setup.memberPick = mPicks.length ? (w) => mPicks.every(f => f(w)) : null;
  setup.failed = false;
  setup.plain = !!(restHead && restHead.plain);
  setup.rest = sc.rest.trim();
  // The steps about the permanent att names, run on one given permanent (targetFace: each pick in turn).
  setup.held = (id) => {
    const on = Battlefield.getPermById(id);
    for (const s of steps) if (s[3] && on && s[2](on) === false) setup.failed = true;
    Battlefield._invalidate();
  };
  setup.boardSteps = steps.filter(s => !s.pick && !s.memberPick).length;
  return setup;
}

// A group subject of "each / every …" ({ S, ps }: its words and subtype parts), for which "it" in
// a condition is each one of the group (conditionSetup's member); else null.
function memberOf(text) {
  const sc0 = subjectClauses(text), c00 = sc0.clauses[0], sp0 = c00 && subjectParts(text, sc0.m, c00.a, c00.v);
  return sp0 && /^\s*(?:each|every)\b/i.test(sp0.S) ? { S: sp0.S.trim(), ps: sp0.parts.filter(p => p.k === 'subtype') } : null;
}

/* A sentence with a condition per part (conditionParts), against its parts written apart, one line
   each (a line carries one condition, so the parts each keep theirs): with no condition set up, and
   then with each part's condition alone set up, the board must be the same either way, so no part
   shows under another part's condition and none is lost ("differs", where they differ). A part's
   condition the setup cannot read is "inert". A condition on each one of the group ("if it's
   white", memberPick) also asks that the part alone reach only the witnesses that meet it
   ("elsewhere" if it reaches one that does not). Each part is also judged alone as a sentence, by
   the caller. sig(text, setup) -> the board with the sentence replaced by text; setupOf(partText)
   -> conditionSetup's setup or null. -> rows { k: 'parts', what, verdict, hit, apartHit, condition }. */
function judgeParts(whole, cp, sig, setupOf, on) {
  const apart = cp.parts.map(p => p.text).join('\n'), rows = [];
  const label = (aff) => { const WC = W_CARDS.concat(extraW), n = WC.length;
    return aff.map((y, i) => !y ? null : i >= 2 * n ? 'the card' : (i < n ? 'my ' : 'their ') + WC[i % n][0]).filter(Boolean).join(', ') || 'nothing'; };
  const tries = [[null, 'no condition set up', null]].concat(cp.parts.map((p, i) => [setupOf(p.text) || false, 'part ' + (i + 1) + ' of ' + cp.parts.length + ': ' + p.cond, p.text]));
  for (const [su, what, partText] of tries) {
    const row = { k: 'parts', what };
    if (on) row.on = on;
    if (su === false) { rows.push(Object.assign(row, { verdict: 'inert', hit: 'condition not read' })); continue; }
    const was = extraW;
    extraW = was.concat((su && su.witnesses) || []);
    try {
      if (su) su.failed = false;
      const got = sig(whole, su), want = sig(apart, su), none = sig('Draw a card.', su);
      const diff = got.map((x, i) => x !== want[i]), shown = want.map((x, i) => x !== none[i]);
      row.hit = label(got.map((x, i) => x !== none[i]));
      row.apartHit = label(shown);
      if (diff.some(Boolean)) { row.verdict = 'differs'; row.differ = label(diff); }
      else row.verdict = su && !shown.some(Boolean) ? 'inert' : 'ok';
      if (su) row.condition = su.what.join('; ') + (su.failed ? ' (refused)' : '');
      if (su && su.memberPick && row.verdict !== 'differs') {
        // The part alone: only witnesses with the quality, and some of them.
        const one = sig(partText, su), WC = W_CARDS.concat(extraW), n = WC.length;
        const reached = one.slice(0, 2 * n).map((x, i) => x !== none[i]);
        row.partHit = label(reached);
        if (reached.some((y, i) => y && !su.memberPick(WC[i % n]))) { row.verdict = 'elsewhere'; row.tried = partText; }
        else if (!reached.some(Boolean)) row.verdict = 'inert';
      }
    } catch (e) { row.verdict = 'error'; row.msg = String(e && e.message); } finally { extraW = was; }
    rows.push(row);
  }
  return rows;
}

// Every sentence of one face on the witness board: [{ ctx, text, rows }].
function subjectFace(card, faceIndex) {
  const face = _resolveCardFace(card, faceIndex);
  const isSpell = /\b(instant|sorcery)\b/i.test(face.type_line || card.type_line || '');
  // (A sticker sheet is no permanent: "this creature" on it is whatever it is stuck to.)
  const noSelf = isSpell || /\bStickers\b/.test(face.type_line || card.type_line || '');
  const W = _stripReminderText(face.oracle_text || '');
  const out = [];
  if (!W.trim()) return out;
  // A legend's short name that is also a creature type ("Fear Gas — Wraith can't be blocked",
  // Wraith, Vicious Vigilante) is the card, not a group: its subtype check says nothing.
  const shortName = (card.name || '').split(/,| \/\/ /)[0].trim().toLowerCase();
  subjectCardNames = [shortName, (_resolveCardFace(card, faceIndex).name || '').toLowerCase()];
  // Cheap look before any parsing: is there a group subject anywhere, or (on a permanent) the card itself?
  const hasSubject = (t) => { const { m, clauses } = subjectClauses(t); return clauses.some(c => subjectParts(t, m, c.a, c.v)) || (!noSelf && (!!selfHead(t, true) || !!selfAfterGroup(t))); };
  if (!splitSentences(W).some(s => hasSubject(s.text) || hasSubject(s.text.replace(/^[^:"]*:\s*/, '')) || hasSubject(s.text.replace(/^(?:[^\n\u2014"]{1,40}\u2014 )?(?:when(?:ever)?|at)\b.*?,\s*(?=(?:it|this|until|if)\b)/i, '')))) return out;
  // sigOf(t, setup): setup(perm) is run on the spell, permanent or fired ability before the board
  // is read. A sentence that reaches nobody is judged again with each thing the site asks about
  // the card answered Yes (kicked, "{G} was spent", "if you do"), one at a time and then all at
  // once; the first answer under which it reaches somebody is the one its checks are made under.
  const toggles = (p) => [1, 2, 3, 4, 5, 6].map(n => [n, p && p['additionalCostLabel' + (n > 1 ? n : '')]]).filter(l => l[1]);
  // (Nor "nobody" for a sentence a later line replaces on this board, "Coven — If …, … instead" of Ritual of Hope: insteadFace judges that one.)
  const replaced = (insteadParts(W) || {}).first;
  const notOwnName = (rows, text) => rows.filter(r => !(r.k === 'subtype' && String(r.what || '').toLowerCase() === shortName) && !(r.k === 'reach' && text && text === replaced));
  const isSelf = (r) => /^self/.test(r.k);
  const probe = (ctx, text, sigOf, labelsOf, head, after) => {
    const settled = (r) => r.verdict !== 'inert' && r.verdict !== 'error';
    // The group probe, then (when the card is the subject, or the subject of a clause after the
    // group's) the self check.
    const sh = head || after;
    const judge = (t, sg) => sh ? probeSubject(t, sg).concat(judgeSelf(t, sg, sh)) : probeSubject(t, sg);
    let rows = notOwnName(judge(text, (t) => sigOf(t, null)), text);
    if (rows.length && !rows.every(settled)) {
      let labels = [];
      try { labels = [...new Set(labelsOf().map(l => l[1]))]; } catch (e) { /* nothing is asked */ }
      const asks = labels.map(l => [l]);
      if (labels.length > 1) asks.push(labels);
      for (const ask of asks) {
        // (By what is asked, not by its place: with a clause taken out, the text asks one thing fewer.)
        const setup = (p) => { for (const [slot, label] of toggles(p)) if (ask.includes(label)) Battlefield.setAdditionalCostPaid(p.id, true, slot); };
        let again = [];
        try { again = notOwnName(judge(text, (t) => sigOf(t, setup))); } catch (e) { continue; }
        // Each subject of the sentence keeps the first answer under which it reaches somebody.
        if (again.length !== rows.length) continue;
        rows = rows.map((r, i) => !settled(r) && again[i].k === r.k && settled(again[i]) ? Object.assign({}, again[i], { asked: ask.join(' + ') }) : r);
        if (rows.every(settled)) break;
      }
    }
    // Still nobody, and the sentence has an amount: judged again with some of it on the board.
    const amt = rows.length && !rows.every(settled) ? amountSetup(text, shortName, head ? card : null) : null;
    if (amt) {
      let again = [];
      try { again = notOwnName(judge(text, (t) => sigOf(t, amt))); } catch (e) { again = []; }
      // ("When you do, each other creature gets -X/-X …, where X is the number of cards exiled
      // this way": the amount and what the site asks, together.)
      let asked = [];
      try { asked = [...new Set(labelsOf().map(l => l[1]))]; } catch (e) { /* nothing is asked */ }
      if (asked.length && again.length === rows.length && !again.some(settled)) {
        const both = (p) => { amt(p); for (const [slot, label] of toggles(p)) if (asked.includes(label)) Battlefield.setAdditionalCostPaid(p.id, true, slot); };
        both.early = amt.early;
        both.late = (p) => { amt.late(p); for (const [slot, label] of toggles(p)) if (asked.includes(label)) Battlefield.setAdditionalCostPaid(p.id, true, slot); };
        try {
          const withAsked = notOwnName(judge(text, (t) => sigOf(t, both)));
          if (withAsked.length === rows.length) again = withAsked.map(r => Object.assign(r, { asked: asked.join(' + ') }));
        } catch (e) { /* keep the first answer */ }
      }
      if (again.length === rows.length && amt.what.length) {
        rows = rows.map((r, i) => !settled(r) && again[i].k === r.k && settled(again[i]) ? Object.assign({}, again[i], { amount: amt.what.join('; ') }) : r);
        // A plain +N/+N by an amount that the board now has, and still nobody is reached: the
        // amount was not read, or read off the wrong permanent.
        const side = rows.find(r => /^side: /.test(r.k));
        if (!rows.some(settled) && side && /\bgets? [+-](?:\d+|X)\/[+-](?:\d+|X)\b/i.test(text) && !/—/.test(text))
          rows.push({ k: 'amount', what: side.what, verdict: 'nobody', hit: 'nothing', amount: amt.what.join('; ') });
      }
    }
    // A group subject still reaching nobody under a condition the board does not meet ("Creatures
    // you control get +1/+1 as long as you have the city's blessing"): judged again with the
    // condition set up as its own words ask (conditionSetup), then with the amount as well. A plain
    // sentence (its words without the condition) that still reaches nobody is "nobody".
    // ("Each land gets +2/+2 as long as it's a creature": "it" is each one of the group.)
    const gc = rows.some(r => !isSelf(r) && r.verdict === 'inert') ? conditionSetup(text, shortName, card, null, memberOf(text)) : null;
    if (gc) {
      const tries = [gc];
      if (amt) {
        const both = (p) => { both.early(p); both.late(p); };
        both.early = (c) => { gc.early(c); amt.early(c); };
        both.late = (p) => { gc.late(p); amt.late(p); };
        tries.push(both);
      }
      let reached = rows.some(r => !isSelf(r) && r.hit && r.hit !== 'nothing');
      for (const su of tries) {
        gc.failed = false;
        let again = [];
        const was = extraW;
        extraW = was.concat(gc.witnesses);
        try { again = notOwnName(judge(text, (t) => sigOf(t, su))); } catch (e) { continue; } finally { extraW = was; }
        if (again.length !== rows.length) continue;
        const label = { condition: gc.what.join('; ') };
        if (su !== gc) label.amount = amt.what.join('; ');
        rows = rows.map((r, i) => isSelf(r) || r.verdict !== 'inert' ? r
          : again[i].k === r.k && settled(again[i]) ? Object.assign({}, again[i], label)
          : Object.assign({}, r, { condTried: gc.what.join('; ') + (gc.failed ? ' (refused)' : '') }));
        if (again.some(r => !isSelf(r) && r.hit && r.hit !== 'nothing')) reached = true;
        if (rows.every(r => isSelf(r) || settled(r))) break;
      }
      // (The made-to-fit witness, for a subtype the board lacks, was added by probeSubject.)
      const rest = _capFirst(gc.rest), rc = subjectClauses(rest);
      const c0 = rc.clauses.length === 1 ? rc.clauses[0] : null, sp = c0 && subjectParts(rest, rc.m, c0.a, c0.v);
      if (!reached && !gc.failed && sp && plainSentence(rest, { S: sp.S, v: c0.v, ps: sp.parts.filter(p => p.k === 'subtype') }))
        rows.push({ k: 'reach', what: sp.S.trim(), verdict: 'nobody', hit: 'nothing', condition: gc.what.join('; ') });
    }
    // The card itself, still unchanged under a condition the board does not meet: judged again with
    // the condition set up as its own words ask (conditionSetup), then with the amount as well. A
    // plain sentence that still leaves the card as it was is "nobody", unless the board refused a step.
    const cnd = sh && rows.some(r => isSelf(r) && r.verdict === 'inert') ? conditionSetup(text, shortName, card) : null;
    if (cnd) {
      const tries = [cnd];
      if (amt) {
        const both = (p) => { both.early(p); both.late(p); };
        both.early = (c) => { cnd.early(c); amt.early(c); };
        both.late = (p) => { cnd.late(p); amt.late(p); };
        both.what = cnd.what.concat(amt.what);
        tries.push(both);
      }
      for (const su of tries) {
        cnd.failed = false;
        let a = null;
        try { a = judgeSelf(text, (t) => sigOf(t, su), Object.assign({}, sh, { plain: sh === after ? sh.plainRest : cnd.plain }))[0]; } catch (e) { continue; }
        const label = { condition: cnd.what.join('; ') };
        if (su !== cnd) label.amount = amt.what.join('; ');
        const done = settled(a) || (a.plain && !cnd.failed);
        rows = rows.map(r => !isSelf(r) || r.verdict !== 'inert' ? r
          : settled(a) ? Object.assign({}, a, label)
          : a.plain && !cnd.failed ? Object.assign({}, a, label, { verdict: 'nobody' })
          : Object.assign({}, r, { condTried: cnd.what.join('; ') + (cnd.failed ? ' (refused)' : '') }));
        if (done) break;
      }
    }
    // The card itself, still unchanged: a plain sentence is a finding, and so is a +N/+N by an
    // amount the board now has (not under a condition or an ability word).
    rows = rows.map(r => !isSelf(r) || r.verdict !== 'inert' ? r
      : r.plain ? Object.assign({}, r, { verdict: 'nobody' })
      : r.k !== 'self' ? r
      : amt && amt.what.length && r.creature && !head.cond && /^\S+(?:\s+\S+)*?\s+gets? [+-](?:\d+|X)\/[+-](?:\d+|X)\b/i.test(text) ? Object.assign({}, r, { verdict: 'nobody', amount: amt.what.join('; ') }) : r);
    const half = rows.length ? halfReached(text, (t) => sigOf(t, null)) : null;
    if (half) rows.push(half);
    if (rows.length) out.push({ ctx, text, rows });
  };
  // A sentence with a condition per part: each part judged alone as a sentence (marked "part i of
  // n"), then the sentence against its parts written apart (judgeParts). Only a sentence whose parts
  // have a subject the probes judge.
  const probeParts = (ctx, whole, cp, sigOf, labelsFor, alone) => {
    const start = out.length, n = cp.parts.length;
    cp.parts.forEach((part, i) => {
      const head = noSelf ? null : selfHead(part.text, false);
      if (head) head.alone = alone;
      const after = noSelf || head ? null : selfAfterGroup(part.text);
      const before = out.length;
      probe(ctx, part.text, sigOf, labelsFor(part.text), head, after);
      for (let j = before; j < out.length; j++) Object.assign(out[j], { part: (i + 1) + ' of ' + n, whole });
    });
    if (out.length === start) return;
    out.push({ ctx, text: whole, rows: judgeParts(whole, cp, sigOf, (t) => conditionSetup(t, shortName, card, null, memberOf(t))) });
  };
  // A sentence on a mode's line ("• …", Spree's "+ {1} — …", "{P}{P} — …") is read with that
  // mode picked and no other. Which mode a line is comes from counting the lines, not from the parser.
  const pickMode = (p, mode) => {
    if (mode < 0 || !p.isModalSpell) return;
    if (p.modalRepeatable) Battlefield.setModalModeCounts(p.id, { [mode]: 1 }); else Battlefield.setModalModeSelections(p.id, [mode]);
  };
  witnessBoard = true;
  try {
    let base = addCard(withOracle(card, faceIndex, W), faceIndex, isSpell);
    levelerFace = !!base._levelerData;
    let states = Battlefield.getAllFinalStates(), boardOf = '';
    // An ability is fired on the board its card is on; a sentence that asks for witnesses of
    // its own (extraW) gets the card on that board.
    const onBoard = () => {
      const key = JSON.stringify(extraW);
      if (key !== boardOf) { base = addCard(withOracle(card, faceIndex, W), faceIndex, isSpell); states = Battlefield.getAllFinalStates(); boardOf = key; }
    };
    boardOf = JSON.stringify(extraW);
    const lines = W.split('\n');
    const abilityLine = new Set();
    try {
      for (const a of Battlefield.extractTriggeredAbilities(lines)) { abilityLine.add(a.index); if (/\n\s*•/.test(a.fullText)) a.options.forEach((_, oi) => abilityLine.add(a.index + 1 + oi)); }
      for (const a of Battlefield.extractActivatedAbilities(lines)) abilityLine.add(a.index);
    } catch (e) { /* classification only */ }

    try {
      const fState = states.get(base.id);
      const abilities = ((fState && fState.abilities) || []).concat(otherSideLines(base));
      const jobs = [
        ...Battlefield.extractTriggeredAbilities(abilities).map(a => ['trigger', a]),
        ...Battlefield.extractActivatedAbilities(abilities)
          .filter(a => !(a.isMonstrosity || a.isCrew || a.isSaddle || a.isEquip || a.isReconfigure || a.isFortify)).map(a => ['activated', a]),
      ];
      for (const [kind, ab] of jobs) {
        const bullets = ab.options && /\n\s*•/.test(ab.fullText);
        // "It" is the card after a trigger condition about the card alone, or after a sentence of
        // the same unit about the card alone.
        const full = String(ab.fullText || ''), cardOk = !FIRED_ZONE_CARD.test(full), condText = full.indexOf(ab.effectText) > 0 ? full.slice(0, full.indexOf(ab.effectText)) : '';
        const condIt = kind === 'trigger' && !bullets && /^\s*(?:when(?:ever)?|at)\b/i.test(condText) &&
          new RegExp('\\b(?:this\\s+(?!' + SELF_SKIP + ')[a-z][\\w\\-]*' + (cardOk ? '|this\\s+card' : '') + subjectCardNames.filter(n => n && n.length > 2).map(n => '|' + _reEsc(n)).join('') + ')\\b', 'i').test(condText) &&
          !SELF_OTHER_OBJ.test(condText.replace(/\bthis\s+[a-z][\w\-]*/gi, ''));
        // The preamble of a modal ability: its words before the modes, after the trigger condition or
        // the cost ("Whenever you scry, choose one and this card gets +1/+1 until end of turn."). Its
        // own sentences are units, judged with the first mode picked (modalPreamble, below).
        const modeTexts = bullets ? full.split('\n').slice(1).map(l => l.replace(/^\s*•\s*/, '').trim()) : [];
        if (bullets) {
          const pre = modalPreamble(full, kind);
          for (const s of pre ? splitSentences(pre) : []) {
            const lead = pre.slice(s.start, s.end).search(/\S/), st = pre.slice(s.start + Math.max(0, lead), s.end);
            if (!st.trim() || !hasSubject(st)) continue;
            const head = noSelf ? null : selfHead(st, false, cardOk);
            const after = noSelf || head ? null : selfAfterGroup(st);
            // What the site fires for mode 1 is the original; any other wording of the sentence
            // is fired as its words without the "choose …" before them, then mode 1's own line.
            const fireText = (t) => t === st ? ab.options[0] : [preambleRest(pre.slice(0, s.start) + t), modeTexts[0]].filter(x => x && x.trim()).join(' ');
            probe(kind, st, (t, setup) => {
              const u = fireText(t);
              let at0;
              if (setup && setup.early) { base = addCard(withOracle(card, faceIndex, W), faceIndex, isSpell); setup.early(base); at0 = Battlefield.getAllFinalStates(); boardOf = null; }
              else { onBoard(); at0 = states; }
              return fireAbility(base, ab, kind, u, at0, null, (pseudo) => { if (setup) (setup.late || setup)(pseudo); return boardSig(base.id); });
            }, () => { onBoard(); return fireAbility(base, ab, kind, ab.options[0], states, null, toggles); }, head, after);
          }
        }
        for (const [oi, unit] of (bullets ? ab.options : [ab.effectText]).entries()) {
          if (!unit) continue;
          // (A mode the site fires with the preamble's effect in it: those sentences were judged above.)
          const own = bullets && modeTexts[oi] && unit !== modeTexts[oi] ? unit.indexOf(modeTexts[oi]) : -1;
          let itOk = condIt;
          for (const s of splitSentences(unit)) {
            if (own >= 0 && (s.end <= own || s.start >= own + modeTexts[oi].length)) continue;
            const lead = unit.slice(s.start, s.end).search(/\S/), at = s.start + Math.max(0, lead);
            const st = unit.slice(at, s.end), head = noSelf ? null : selfHead(st, itOk, cardOk);
            itOk = !!head && !SELF_OTHER_OBJ.test(st.slice(st.indexOf(head.subj) + head.subj.length));
            // (The card holding this ability alone: Elusive Otter's prowess, beside "Creatures with power less than this creature's power can't block it".)
            if (head) head.alone = (t) => {
              const only = addCard(withOracle(card, faceIndex, full), faceIndex, isSpell); boardOf = null;
              return fireAbility(only, withText(ab, unit, unit.slice(0, at) + t + unit.slice(s.end)), kind, unit.slice(0, at) + t + unit.slice(s.end), Battlefield.getAllFinalStates(), null, () => boardSig(only.id));
            };
            const after = noSelf || head ? null : selfAfterGroup(st);
            probe(kind, st, (t, setup) => {
              const u = unit.slice(0, at) + t + unit.slice(s.end);
              // An amount set up on the board is there before the ability is fired: X is counted then.
              let at0;
              if (setup && setup.early) { base = addCard(withOracle(card, faceIndex, W), faceIndex, isSpell); setup.early(base); at0 = Battlefield.getAllFinalStates(); boardOf = null; }
              else { onBoard(); at0 = states; }
              return fireAbility(base, withText(ab, unit, u), kind, u, at0, null, (pseudo) => { if (setup) (setup.late || setup)(pseudo); return boardSig(base.id); });
            }, () => { onBoard(); return fireAbility(base, ab, kind, unit, states, null, toggles); }, head, after);
          }
        }
      }
    } catch (e) { out.push({ ctx: 'ability', text: '', rows: [{ k: 'error', what: '', verdict: 'error', msg: String(e && e.message) }] }); }

    const modeLines = lines.map((l, i) => /^\s*(?:\u2022|\+\s*\{|(?:\{P\})+\s*\u2014)/.test(l) ? i : -1).filter(i => i >= 0);
    let itLine = -1;
    for (const s of splitSentences(W)) {
      if (abilityLine.has(s.line)) continue;
      const lead = W.slice(s.start, s.end).search(/\S/), at = s.start + Math.max(0, lead);
      const mode = modeLines.indexOf(s.line);
      const st = W.slice(at, s.end), head = noSelf ? null : selfHead(st, itLine === s.line);
      if (head) head.alone = (t) => boardSig(addCard(withOracle(card, faceIndex, t), faceIndex, isSpell).id);
      itLine = head && !SELF_OTHER_OBJ.test(st.slice(st.indexOf(head.subj) + head.subj.length)) ? s.line : -1;
      const after = noSelf || head ? null : selfAfterGroup(st);
      if (after) after.alone = (t) => boardSig(addCard(withOracle(card, faceIndex, t), faceIndex, isSpell).id);
      const put = (t) => { const p = addCard(withOracle(card, faceIndex, W.slice(0, at) + t + W.slice(s.end)), faceIndex, isSpell); pickMode(p, mode); return p; };
      const sigOf = (t, setup) => { const p = put(t); if (setup) setup(p); return boardSig(p.id); };
      groupAlone = (t) => boardSig(addCard(withOracle(card, faceIndex, t), faceIndex, isSpell).id);
      const cp = conditionParts(st);
      if (cp) probeParts(isSpell ? 'spell' : 'static', st, cp, sigOf, (t) => () => toggles(put(t)),
        (t) => boardSig(addCard(withOracle(card, faceIndex, t), faceIndex, isSpell).id));
      else probe(isSpell ? 'spell' : 'static', W.slice(at, s.end), sigOf, () => toggles(put(W.slice(at, s.end))), head, after);
      groupAlone = null;
    }
  } finally { witnessBoard = false; }
  return out;
}

/* ─── Probing "enchanted / equipped / fortified …" ───
   The group probe above leaves out subjects that are one permanent. An Aura's, Equipment's or
   Fortification's "Enchanted creature gets …" is judged on the same witness board: the card is
   attached to one of my witnesses, then to one of theirs, and each time the sentence must reach
   that witness and no other, against the same text with the sentence taken out. Unattached, it
   must reach nobody. The witness is the first the card can be attached to (setTarget), those of
   the subject's own card type first. A sentence of a fired ability is read the same way, the
   card attached before it is fired; so is a trigger's "it" when its condition names the
   enchanted or equipped permanent ("Whenever equipped creature attacks, it gets +1/+0").
   Verdicts: ok; elsewhere (reaches a witness it is not attached to); nobody (reaches no one,
   for a plain +N/+N or keyword list with no condition); inert (reaches no one otherwise, or the
   card could not be attached). Bestow creatures are not Auras until bestowed and are left out. */
const A_SUBJECT = /^(?:(?:as long as|during|if)\b[^,]*,\s*)?(?:enchanted|equipped|fortified)\s+(creature|permanent|land|artifact|enchantment|planeswalker|battle)\b(?!'s)/i;
const A_IT = /^it\s+(?:gets?|gains?|ha(?:s|ve)|loses?|becomes?|is|can't)\b/i;
const A_IN_CONDITION = /\b(?:enchanted|equipped|fortified)\s+(?:creature|permanent|land|artifact|enchantment|planeswalker|battle)\b(?!'s)/i;
const A_PREFER = { creature: ['Goblin'], permanent: ['Goblin'], land: ['Forest', 'Tower'], artifact: ['Golem', 'Gear'], enchantment: ['Nymph', 'Shrine'] };

function attachedFace(card, faceIndex) {
  const face = _resolveCardFace(card, faceIndex);
  const typeLine = face.type_line || card.type_line || '';
  if (!/\b(?:Aura|Equipment|Fortification)\b/.test(typeLine) || /\b(?:Instant|Sorcery)\b/.test(typeLine)) return [];
  const W = _stripReminderText(face.oracle_text || '');
  const out = [];
  if (!A_IN_CONDITION.test(W)) return out;
  const n = W_N, WC = W_CARDS;
  // On each side two creatures (one flies: "… and loses flying") and a land are already enchanted and equipped by something else: a later clause of the card's own
  // sentence ("… and has shroud", Whispersilk Cloak) read as "every equipped creature" reaches them ("elsewhere").
  const put = (text) => {
    const p = addCard(withOracle(card, faceIndex, text), faceIndex, false);
    for (const nm of ['Zombie', 'Bird', 'Tower']) for (const off of [0, n]) {
      const w = Battlefield.getPermById(witnessIds[WC.findIndex(x => x[0] === nm) + off]);
      if (w) w.traits = (w.traits || []).concat('Enchanted', 'Equipped');
    }
    Battlefield._invalidate();
    return p;
  };
  const attach = (p, idx) => {
    if (idx < 0) return true;
    try {
      // An Equipment or Fortification is attached as the Equip pop-up does it (applyEquipModal):
      // its tracker effect holds the attachment when no static effect of its own is targeted.
      const st = Battlefield.getAllFinalStates().get(p.id);
      const eq = Battlefield.extractActivatedAbilities((st && st.abilities) || []).find(a => a.isEquip || a.isFortify || a.isReconfigure);
      if (eq) Battlefield.applyEquipAttachment(p.id, eq.index, witnessIds[idx]);
      else Battlefield.setTarget(p.id, witnessIds[idx]);
    } catch (e) { return false; }
    return Battlefield._attachedTo(witnessIds[idx]).includes(p.id);
  };
  const names = (aff) => aff.map((y, i) => y ? (i < n ? 'my ' : 'their ') + WC[i % n][0] : null).filter(Boolean).join(', ') || 'nothing';
  const diff = (a, b) => a.slice(0, 2 * n).map((s, i) => s !== b[i]);
  const shortName = (card.name || '').split(/,| \/\/ /)[0].trim().toLowerCase();
  // The permanent the card is attached to while a condition is set up (conditionSetup's att): its
  // place among the witnesses, as every board is built anew with new ids.
  let attachedIdx = -1;
  witnessBoard = true;
  try {
    // The witness of each side the card goes on: the subject's own card type first.
    const noun = ((W.match(A_IN_CONDITION) || [''])[0].split(/\s+/)[1] || 'creature').toLowerCase();
    const order = (A_PREFER[noun] || []).map(nm => WC.findIndex(w => w[0] === nm))
      .concat(WC.map((w, i) => /Creature/.test(w[1]) ? i : -1), WC.map((_, i) => i)).filter((i, k, all) => i >= 0 && all.indexOf(i) === k);
    const pickSides = (ok) => {
      const sides = [];
      for (const off of [0, n]) {
        let got = -1;
        for (const i of order) { if (ok(WC[i]) && attach(put(W), i + off)) { got = i + off; break; } }
        sides.push(got);
      }
      return sides;
    };
    const sideOf = pickSides(() => true);

    const plain = (t) => /^it loses all abilities and (?:has|gains) "/i.test(t) || !/—/.test(t) && !/^(?:as long as|during|if)\b/i.test(t) &&
      S_PLAIN_EFFECT.test(t.replace(/^(?:(?:enchanted|equipped|fortified)\s+\w+|it)\s+/i, '').trim());
    // sigOf(text, idx, setup) -> the board with the card's sentence replaced by text, attached to
    // witness idx (-1: unattached), setup (when given) run on the card once it is attached.
    const judge = (ctx, t, sigOf) => {
      const under = (setup, isPlain) => {
        const rows = [];
        // (A condition about a quality of the permanent the card is attached to puts it on a
        // witness that has that quality: setup.pick.)
        const sides = setup && setup.pick ? pickSides(setup.pick) : sideOf;
        for (const [k, idx] of [['attached: yours', sides[0]], ['attached: theirs', sides[1]], ['unattached', -1]]) {
          const row = { k, what: t.match(A_IN_CONDITION) ? t.match(A_IN_CONDITION)[0] : 'it' };
          try {
            if (k !== 'unattached' && idx < 0) { row.verdict = 'inert'; row.hit = 'could not attach'; if (setup && setup.pick) row.refused = true; rows.push(row); continue; }
            if (setup) { attachedIdx = idx; setup.failed = false; }
            const aff = diff(sigOf(t, idx, setup), sigOf('Draw a card.', idx, setup));
            row.hit = names(aff);
            if (idx >= 0) row.on = (idx < n ? 'my ' : 'their ') + WC[idx % n][0];
            // ("Enchanted creature and other creatures that share a creature type with it …": the others are joinedFace's to judge.)
            const others = !joinedParts(t, []) && aff.some((y, i) => y && i !== idx);
            if (k === 'unattached') row.verdict = aff.some(Boolean) ? 'elsewhere' : 'ok';
            else row.verdict = others ? 'elsewhere' : aff[idx] ? 'ok' : isPlain && !(setup && setup.failed) ? 'nobody' : 'inert';
            if (setup && setup.failed) row.refused = true;
          } catch (e) { row.verdict = 'error'; row.msg = String(e && e.message); }
          rows.push(row);
        }
        // Unattached says something only when attached it reached somebody.
        const un = rows[2];
        if (un.verdict === 'ok' && !rows.slice(0, 2).some(r => r.verdict === 'ok' || r.verdict === 'elsewhere')) un.verdict = 'inert';
        return rows;
      };
      let rows = under(null, plain(t));
      // Another clause of the sentence passes a boost by an amount that is 0 on this board ("has first strike and gets +1/+0 for
      // each instant and sorcery card …", Glamdring): judged with the amount set up too, for whom it reaches.
      const amt0 = rows.every(r => r.verdict === 'ok') ? amountSetup(t, shortName, null) : null;
      if (amt0) {
        let again = [];
        try { again = under(amt0, false); } catch (e) { /* the amount could not be set up */ }
        rows = rows.map((r, i) => again[i] && again[i].verdict === 'elsewhere' ? Object.assign({}, again[i], { amount: amt0.what.join('; ') }) : r);
      }
      // Still nobody under a condition the board does not meet ("as long as you control a Gate",
      // "as long as you have 30 or more life"): judged again with the condition set up as its own
      // words ask (conditionSetup; "it" and "enchanted creature" there are the permanent the card
      // is attached to), then with the amount as well. Plain without its condition, a sentence
      // that still reaches nobody is "nobody".
      const cnd = rows.some(r => r.verdict === 'inert' && r.hit !== 'could not attach') ? conditionSetup(t, shortName, card, () => attachedIdx >= 0 ? witnessIds[attachedIdx] : null) : null;
      if (cnd) {
        const amt = amountSetup(t, shortName, null), tries = [cnd];
        if (amt) {
          const both = (p) => { both.early(p); both.late(p); };
          both.early = (c) => { cnd.early(c); amt.early(c); };
          both.late = (p) => { cnd.late(p); amt.late(p); };
          Object.defineProperty(both, 'failed', { get: () => cnd.failed, set: (v) => { cnd.failed = v; } });
          both.pick = cnd.pick;
          tries.push(both);
        }
        for (const su of tries) {
          let again;
          try { again = under(su, plain(_capFirst(cnd.rest))); } catch (e) { continue; } finally { attachedIdx = -1; }
          const label = { condition: cnd.what.join('; ') };
          if (su !== cnd) label.amount = amt.what.join('; ');
          rows = rows.map((r, i) => r.verdict !== 'inert' || r.hit === 'could not attach' ? r
            : again[i].verdict !== 'inert' && again[i].verdict !== 'error' ? Object.assign({}, again[i], label)
            : Object.assign({}, r, { condTried: cnd.what.join('; ') + (again[i].refused ? ' (refused)' : '') }));
          if (!rows.some(r => r.verdict === 'inert' && r.hit !== 'could not attach')) break;
        }
        // The condition set up and met on both sides, and the card reaches the permanent it is attached
        // to on one side only: "you" in the condition read as that permanent's controller, not the
        // card's (CR 109.5), or "another" as other than that permanent.
        const [y, th] = rows;
        for (const [r, o] of [[y, th], [th, y]])
          if (r.verdict === 'inert' && r.condTried && !/\(refused\)$/.test(r.condTried) && o.verdict === 'ok')
            Object.assign(r, { verdict: 'nobody', condition: cnd.what.join('; '), mirror: o.on });
      }
      out.push({ ctx, text: t, rows });
    };

    const lines = W.split('\n');
    const abilityLine = new Set();
    try {
      for (const a of Battlefield.extractTriggeredAbilities(lines)) { abilityLine.add(a.index); if (/\n\s*•/.test(a.fullText)) a.options.forEach((_, oi) => abilityLine.add(a.index + 1 + oi)); }
      for (const a of Battlefield.extractActivatedAbilities(lines)) abilityLine.add(a.index);
    } catch (e) { /* classification only */ }

    // Fired abilities: the card attached first, then the ability fired from it.
    try {
      const base0 = put(W), st0 = Battlefield.getAllFinalStates().get(base0.id);
      const abilities = ((st0 && st0.abilities) || []).concat(otherSideLines(base0));
      const jobs = [
        ...Battlefield.extractTriggeredAbilities(abilities).map(a => ['trigger', a]),
        ...Battlefield.extractActivatedAbilities(abilities)
          .filter(a => !(a.isMonstrosity || a.isCrew || a.isSaddle || a.isEquip || a.isReconfigure || a.isFortify)).map(a => ['activated', a]),
      ];
      for (const [kind, ab] of jobs) {
        const unit = ab.effectText;
        if (!unit || (ab.options && /\n\s*•/.test(ab.fullText))) continue;
        const cond = kind === 'trigger' && A_IN_CONDITION.test(String(ab.fullText || '').slice(0, String(ab.fullText || '').indexOf(unit)));
        for (const s of splitSentences(unit)) {
          const lead = unit.slice(s.start, s.end).search(/\S/), at = s.start + Math.max(0, lead);
          const t = unit.slice(at, s.end);
          // ("That creature" after such a condition is the other creature: Barrow-Blade.)
          if (!A_SUBJECT.test(t) && !(cond && A_IT.test(t))) continue;
          judge(kind, t, (tt, idx, setup) => {
            const u = unit.slice(0, at) + tt + unit.slice(s.end);
            const base = put(W);
            attach(base, idx);
            if (setup) setup.early(base);
            const states = Battlefield.getAllFinalStates();
            return fireAbility(base, withText(ab, unit, u), kind, u, states, null, (pseudo) => { if (setup) setup.late(pseudo); return boardSig(base.id); });
          });
        }
      }
    } catch (e) { out.push({ ctx: 'ability', text: '', rows: [{ k: 'error', what: '', verdict: 'error', msg: String(e && e.message) }] }); }

    // Static sentences of the card's own text.
    for (const s of splitSentences(W)) {
      if (abilityLine.has(s.line)) continue;
      const lead = W.slice(s.start, s.end).search(/\S/), at = s.start + Math.max(0, lead);
      const t = W.slice(at, s.end);
      // ("Enchanted creature can't attack or block. It loses all abilities and has "…"": "it" is that creature.)
      const itIs = A_IT.test(t) && A_SUBJECT.test(W.slice(W.lastIndexOf('\n', at - 1) + 1, at));
      if (!A_SUBJECT.test(t) && !itIs) continue;
      const sigOf = (tt, idx, setup) => {
        const p = put(W.slice(0, at) + tt + W.slice(s.end));
        attach(p, idx);
        if (setup) setup(p);
        return boardSig(p.id);
      };
      const cp = conditionParts(t);
      if (!cp) { judge('static', t, sigOf); continue; }
      // A condition per part (Multiclass Baldric): each part judged alone, then the sentence
      // against its parts written apart (judgeParts), attached to my witness, then to theirs.
      cp.parts.forEach((part, i) => {
        const before = out.length;
        judge('static', part.text, sigOf);
        for (let j = before; j < out.length; j++) Object.assign(out[j], { part: (i + 1) + ' of ' + cp.parts.length, whole: t });
      });
      const rows = [];
      for (const side of [0, 1]) {
        const idxOf = (su) => (su && su.pick ? pickSides(su.pick) : sideOf)[side];
        if (sideOf[side] < 0) continue;
        rows.push(...judgeParts(t, cp, (tt, su) => {
          const idx = idxOf(su);
          attachedIdx = idx;
          try { return sigOf(tt, idx, su); } finally { attachedIdx = -1; }
        }, (pt) => conditionSetup(pt, shortName, card, () => attachedIdx >= 0 ? witnessIds[attachedIdx] : null),
          (side ? 'their ' : 'my ') + WC[sideOf[side] % n][0]));
      }
      out.push({ ctx: 'static', text: t, rows });
    }
  } finally { witnessBoard = false; }
  return out;
}

/* ─── Nobody else is reached ───
   A text that names no group of permanents can change only what is picked, what the card is attached to and the card itself. With
   nothing picked and nothing attached, no witness may change: "put a flying counter on it and it becomes a Spirit Warrior Angel"
   (Ascendant Spirit) once made every creature one, as the words before "it becomes" were read as its subject. The probes above
   judge a sentence by its subject and pass over one whose subject they do not recognise; this one needs no subject. A text
   with any word for more than one permanent (a plural noun, each, all, every, other, they, those) is not judged. */
const NG_PLURAL = /\b(?:each|all|every|both|others?|they|them|those|their|everything)\b|\b(?:creatures|permanents|artifacts|enchantments|lands|planeswalkers|tokens|battles|vehicles|spells|cards|players|opponents)\b|\b[\w'-]+s\s+(?:(?:you|your|an|that|target|defending|attacking|blocking|of|with|without|in)\b|(?:get|have|gain|are|become|lose|can't|don't|attack|block)\b)|\byou control\s+(?:get|have|gain|are|become|lose|can't)\b/i;
function namesNoGroup(text) {
  const t = _stripReminderText(String(text || ''))
    // (What a trigger's condition or a count names is not what the effect reaches.)
    .replace(/\b(?:for each|where x is|equal to|as long as|if|unless|activate|spend|this ability costs|except|instead of|rather than|in addition to)\b[^.,]*/gi, ' ')
    .replace(/\b(?:its|his|her|the|their) others?\b/gi, 'its').replace(/\bcounters? on\b/gi, 'on')
    .replace(/\bcreate[^."]*/gi, ' ');
  return !NG_PLURAL.test(t) && !/\bperpetually\b/i.test(t);   // (digital-only words, about cards in other zones)
}
/* "Gain control of all creatures target opponent controls until end of turn. Untap those creatures. They gain haste" (Call for Aid): whoever changed
   hands, read off the board, must have the keywords the next sentence gives them, the opponent it asks for being picked. */
function takenFace(card, faceIndex) {
  const face = _resolveCardFace(card, faceIndex), W = _stripReminderText(face.oracle_text || ''), out = [];
  const re = /\bgains? control of (?:all|each) [^.\n]*\.(?: Untap [^.\n]*\.)? (?:They|Those \w+) (?:each )?gain ([a-z ,]+?) until\b/i;
  if (!re.test(W)) return out;
  const isSpell = /\b(?:instant|sorcery)\b/i.test(face.type_line || card.type_line || '');
  witnessBoard = true;
  try {
    const read = (p) => {
      if (p && p._targetsOpponentPlayer) Battlefield.setTargetOpponent(p.id, Battlefield.players[1].id);
      if (p && p._targetsChosenPlayer) Battlefield.setTargetPlayer(p.id, Battlefield.players[1].id);
      Battlefield._invalidate();
      const st = Battlefield.getAllFinalStates();
      return witnessIds.map(id => { const s = st.get(id) || {}; return { ctrl: s.controller, abs: (s.abilities || []).map(a => a.toLowerCase()) }; });
    };
    const judge = (ctx, text, after) => {
      const words = text.match(re)[1].split(/,\s*(?:and\s+)?|\s+and\s+/).map(w => w.trim().toLowerCase()).filter(Boolean);
      const was = witnessIds.map(id => Battlefield.getPermById(id).owner);
      const moved = after.map((a, i) => a.ctrl !== was[i] ? i : -1).filter(i => i >= 0);
      const bare = moved.filter(i => !words.every(w => after[i].abs.includes(w)));
      out.push({ ctx, text, rows: [{ k: 'taken', what: words.join(', '), verdict: !moved.length ? 'inert' : bare.length ? 'some' : 'ok',
        hit: bare.map(i => (i < W_N ? 'my ' : 'their ') + W_CARDS[i % W_N][0]).join(', ') }] });
    };
    const base = addCard(withOracle(card, faceIndex, W), faceIndex, isSpell);
    if (isSpell) {
      const mode = (base.modalModeTexts || []).findIndex(t => re.test(t));
      if (mode >= 0) Battlefield.setModalModeSelections(base.id, [mode]);
      judge('spell', W, read(base));
    } else {
      const states = Battlefield.getAllFinalStates(), abs = (states.get(base.id) || {}).abilities || [];
      for (const [kind, ab] of [...Battlefield.extractTriggeredAbilities(abs).map(a => ['trigger', a]), ...Battlefield.extractActivatedAbilities(abs).map(a => ['activated', a])]) {
        for (const unit of ab.options || [ab.effectText]) if (unit && re.test(unit)) judge(kind, unit, fireAbility(base, ab, kind, unit, states, null, read));
      }
    }
  } catch (e) { out.push({ ctx: 'card', text: W, rows: [{ k: 'error', what: 'taken', verdict: 'error', msg: String(e && e.message) }] }); }
  finally { witnessBoard = false; }
  return out;
}
/* ─── "As though it didn't have hexproof" opens the pickers ───
   Nowhere to Run, Glaring Spotlight, Autumn Willow: with the sentence's keyword on a creature of the opponent's (on the card itself when it is the
   subject), a spell of the player the sentence names must be offered that creature, and must not be without the sentence. */
const AS_THOUGH = /\bcan be the targets? of spells and abilities( you control| controlled by target player)? as though (?:it|they) didn't have (hexproof|shroud)\b/i;
const _AIMED = { name: 'Sweep Arrow', layout: 'normal', type_line: 'Instant', oracle_text: 'Target creature gets +1/+1 until end of turn.', mana_cost: '{R}', colors: ['R'], keywords: [] };
function asThoughFace(card, faceIndex) {
  const face = _resolveCardFace(card, faceIndex), W = _stripReminderText(face.oracle_text || ''), m = W.match(AS_THOUGH);
  if (!m) return [];
  const sent = W.split(/(?<=\.)\s+|\n/).find(t => AS_THOUGH.test(t)), out = [];
  witnessBoard = true;
  try {
    const keyword = m[2].toLowerCase(), caster = /target player/i.test(m[1] || '') ? 1 : 0, own = !/\bopponents\b/i.test(sent);
    const listed = (text) => {
      const c = addCard(withOracle(card, faceIndex, text), faceIndex, false), players = Battlefield.players;
      const shy = Battlefield.addPermanent({ name: 'Sweep Recluse', layout: 'normal', type_line: 'Creature — Elf', oracle_text: keyword[0].toUpperCase() + keyword.slice(1), colors: ['G'], power: '2', toughness: '2', keywords: [] }, { suppressPrompt: true, controller: players[1].id, owner: players[1].id });
      shy.controller = shy.owner = players[1].id; Battlefield._invalidate();
      const aim = () => {
        const z = Battlefield.addSpell(_AIMED, { suppressPrompt: true, controller: players[caster].id, owner: players[caster].id });
        z.controller = z.owner = players[caster].id; Battlefield._invalidate();
        return (getTargetCandidates(z.id, { kind: 'single' }).candidates || []).some(x => x.id === (own ? c.id : shy.id));
      };
      const abs = (Battlefield.getAllFinalStates().get(c.id) || {}).abilities || [];
      const ab = Battlefield.extractActivatedAbilities(abs).find(x => AS_THOUGH.test(x.effectText || ''));
      return ab ? fireAbility(c, ab, 'activated', ab.effectText, Battlefield.getAllFinalStates(), null, (p) => { if (p._targetsChosenPlayer) Battlefield.setTargetPlayer(p.id, players[caster].id); Battlefield._invalidate(); return [aim()]; })[0] : aim();
    };
    const plain = W.replace(sent, own ? '{G}: Draw a card.' : 'Draw a card.'), row = { k: 'as though', what: keyword, verdict: 'ok', hit: '' };
    if (!listed(W)) Object.assign(row, { verdict: 'nobody', hit: 'a spell is not offered it' });
    else if (listed(plain)) Object.assign(row, { verdict: 'elsewhere', hit: 'a spell is offered it without the sentence too' });
    out.push({ ctx: 'static', text: sent, rows: [row] });
  } catch (e) { out.push({ ctx: 'card', text: sent, rows: [{ k: 'error', what: 'as though', verdict: 'error', msg: String(e && e.message) }] }); }
  finally { witnessBoard = false; }
  return out;
}

/* ─── "Until your next turn, whenever a creature attacks, …" reaches a creature that attacks later ───
   A spell's or fired ability's delayed trigger about any creature that attacks, blocks or enters (Tamiyo, Garruk, Consuming Rage, First Day of
   Class): creatures added after it was cast or fired, one a side of the subject's own kind and marked as the sentence says, must be changed by
   it on one side at least, against the same text without the sentence; and the same creatures unmarked must not be. */
const LATER = /\b(?:until your next turn|this turn), whenever (?:an?|one or more) [^,.]*?\b(attack|block|enter)s?\b[^,.]*, (?:it|that creature|those creatures) (?:gets?|gains?)\b[^.]*|\bwhenever (?:an?|one or more) [^,.]*?\b(attack|block|enter)s?\b[^,.]* this turn, [^.]*\bit (?:gets|gains)\b[^.]*/i;
function laterFace(card, faceIndex) {
  const face = _resolveCardFace(card, faceIndex), W = _stripReminderText(face.oracle_text || ''), out = [];
  if (!LATER.test(W) || /\bsaga\b/i.test(face.type_line || '')) return out;
  const isSpell = /\b(?:instant|sorcery)\b/i.test(face.type_line || '');
  witnessBoard = true;
  try {
    // What the later creatures are, by whether the sentence is there and whether they do what it says.
    const does = (W.match(LATER)[1] || W.match(LATER)[2]).toLowerCase(), kind = W.match(LATER)[0].match(/whenever (?:an?|one or more) (\w+)/i)[1].replace(/s$/, '');
    const come = (from, marked) => Battlefield.players.slice(0, 2).map(pl => {
      const type = /^creature$/i.test(kind) ? 'Goblin' : kind[0].toUpperCase() + kind.slice(1);
      const p = Battlefield.addPermanent({ name: 'Sweep Latecomer', layout: 'normal', type_line: 'Creature \u2014 ' + type, oracle_text: '', colors: ['R'], power: '2', toughness: '2' }, { suppressPrompt: true });
      p.controller = p.owner = pl.id;
      if (marked && does !== 'enter') p.traits = [...(p.traits || []), does === 'attack' ? 'Attacking' : 'Blocking'];
      Battlefield._invalidate();
      // (Song of Blood's and Battle Cry's are picked from the board as it is.)
      if (from._pickFromLiveBoard && (getTargetCandidates(from.id, { kind: 'multi', slotIndex: 0 }).candidates || []).some(x => x.id === p.id)) Battlefield.setMultiTarget(from.id, 0, p.id);
      return p.id;
    }).map(id => { const st = Battlefield.getAllFinalStates().get(id); return JSON.stringify([st.power, st.toughness, st.abilities]); });
    const later = (text, marked) => {
      const c = addCard(withOracle(card, faceIndex, text), faceIndex, isSpell);
      if (isSpell) { if (getEffectInfo(c.id, Battlefield.getAllFinalStates().get(c.id)).hasX || c.hasXValue || /\bfor each\b/i.test(text)) Battlefield.setXValue(c.id, 2); if (/\bfor each\b/i.test(text)) Battlefield.setCDAValue(c.id, 2); return come(c, marked); }
      const abs = Battlefield.extractActivatedAbilities(Battlefield.getAllFinalStates().get(c.id).abilities);
      const ab = abs.find(x => LATER.test(x.effectText || '')) || abs.find(x => /^Draw a card\.$/.test(x.effectText || ''));
      return ab ? fireAbility(c, ab, 'activated', ab.effectText, Battlefield.getAllFinalStates(), null, (p) => come(p, marked)) : null;
    };
    const sent = W.match(LATER)[0], plain = W.replace(sent, 'Draw a card'), row = { k: 'later', what: 'later', verdict: 'ok', hit: '' };
    const got = later(W, true), base = later(plain, true), un = later(W, false), enters = /\benters?\b/i.test(sent);
    if (!got || !base) Object.assign(row, { verdict: 'inert' });
    else if (!got.some((x, i) => x !== base[i])) Object.assign(row, { verdict: 'nobody', hit: 'a creature that does it later is left as it was' });
    else if (!enters && un.some((x, i) => x !== later(plain, false)[i])) Object.assign(row, { verdict: 'elsewhere', hit: 'a later creature that does not do it is reached' });
    out.push({ ctx: isSpell ? 'static' : 'fired', text: sent, rows: [row] });
  } catch (e) { out.push({ ctx: 'card', text: W, rows: [{ k: 'error', what: 'later', verdict: 'error', msg: String(e && e.message) }] }); }
  finally { witnessBoard = false; }
  return out;
}

/* ─── "The Ring tempts you" tempts ───
   Every spell, ability as fired and Saga's chapter with these words must tempt its controller, once for each time they are there, when all the site
   asks about it is answered Yes; then the creature chosen is legendary, and removing the spell or ability takes the temptation back. One said under an
   "if …" of its own ("If it was a legendary spell, the Ring tempts you") tempts nobody while that is answered No. */
function ringFace(card, faceIndex) {
  const face = _resolveCardFace(card, faceIndex), out = [];
  // (What a spell's card does from the graveyard is no part of the spell: Gollum's Bite.)
  const spellCard = /\b(?:instant|sorcery)\b/i.test(face.type_line || '');
  const W = _stripReminderText(face.oracle_text || '').split('\n').filter(l => !spellCard || !/^[^":]*\bfrom your graveyard:/i.test(l)).join('\n');
  const plain = (t) => t.replace(/"[^"]*"/g, '""'), said = (t) => (plain(t).match(/(?<!\b(?:when|whenever) )\bthe Ring tempts you\b/gi) || []).length;
  // (Not the emblem's own card, nor the marker card on its back.)
  if (!said(W) || /^The Ring(?: \/\/ |$)/.test(card.name || '')) return out;
  const isSpell = /\b(?:instant|sorcery)\b/i.test(face.type_line || ''), isSaga = /\bSaga\b/.test(face.type_line || '');
  const row = (ctx, text, bad) => out.push({ ctx, text, rows: [{ k: 'the Ring', what: 'the Ring tempts you', verdict: bad ? 'nobody' : 'ok', hit: bad || '' }] });
  const judge = (p, times, asks) => {
    const me = 'player_0', toggles = [1, 2, 3, 4, 5, 6].filter(n => p['additionalCostLabel' + (n > 1 ? n : '')]);
    if (asks && Battlefield.ringTempted(me)) return 'it tempts before its question is answered';
    for (const n of toggles) Battlefield.setAdditionalCostPaid(p.id, true, n);
    if (Battlefield.ringTempted(me) !== times) return `it tempts ${Battlefield.ringTempted(me)} times, not ${times}`;
    const c = getRingCandidates(ringTemptedBy(p.id) || '?')[0];
    if (!c) return 'its row lists no creature';
    Battlefield.setRingBearer(me, c.id);
    if (!(Battlefield.getAllFinalStates().get(c.id).supertypes || []).includes('Legendary')) return 'the creature chosen is not legendary';
    if (!isSaga) { Battlefield.removePermanent(p.id); if (Battlefield.ringTempted(me)) return 'removed, it still tempts'; }
    return '';
  };
  // ("If you don't control a Ring-bearer" is read off the board, which has none: it is not asked.)
  const ownIf = (t) => /\bif (?!you don't control a Ring-bearer)[^.]*, the Ring tempts you\b/i.test(plain(t));
  witnessBoard = true;
  try {
    const c = addCard(card, faceIndex, isSpell);
    if (isSpell) row('spell', W, judge(c, said(W), ownIf(W)));
    else if (isSaga) {
      const each = W.split('\n').filter(l => said(l)).reduce((n, l) => n + (l.split('\u2014')[0].match(/[IVX]+/g) || []).length, 0);
      for (let i = 0; i < 6; i++) Battlefield.addCounter(c.id, 'lore');
      row('static', W, judge(c, each, false));
    } else {
      const states = Battlefield.getAllFinalStates(), abs = states.get(c.id).abilities;
      for (const [kind, list] of [['trigger', Battlefield.extractTriggeredAbilities(abs)], ['activated', Battlefield.extractActivatedAbilities(abs)]])
        for (const ab of list) for (const text of ab.options || [ab.effectText]) if (said(text)) fireAbility(c, ab, kind, text, states, null, (p) => { if (p) row(kind, text, judge(p, said(text), ownIf(text))); });
      if (!out.length && !/^(?:[^:]*\bgraveyard: )/im.test(W)) row('card', W, 'no ability with these words is fired');
    }
  } catch (e) { out.push({ ctx: 'card', text: W, rows: [{ k: 'error', what: 'the Ring', verdict: 'error', msg: String(e && e.message) }] }); }
  finally { witnessBoard = false; }
  return out;
}

/* ─── What a Saga's chapters did stays when the Saga loses its abilities afterwards ───
   "II — Creatures you control get +1/+1 and gain vigilance until end of turn." (The Super Hero Civil War) has resolved: an effect that comes later
   and takes the Saga's abilities ends nothing of it (CR 113.7a). One that was there first leaves no chapter to resolve: the Saga changes nobody.
   (Of its effects in layers 6 and 7 only: abilities are lost in layer 6, and the site evaluates what a chapter does before that as it does a
   static ability's, CR 613.6.)
   Judged on the witnesses only, with every lore counter on the Saga and its targets picked. */
function sagaFace(card, faceIndex) {
  const face = _resolveCardFace(card, faceIndex), out = [];
  if (!/\bSaga\b/.test(face.type_line || '') || !/^[IVX]+/m.test(face.oracle_text || '')) return out;
  const taker = { name: 'Sweep Silence', layout: 'normal', type_line: 'Battle', mana_cost: '', cmc: 0, colors: [], color_identity: [], keywords: [], oracle_text: 'Each Saga loses all abilities.' };
  const text = _stripReminderText(face.oracle_text);
  // (steps: 'S' the Saga with its counters and picks, 'T' what takes its abilities.)
  const board = (steps) => {
    resetBoard();
    const mine = [];
    for (const step of steps) {
      const p = Battlefield.addPermanent(step === 'S' ? card : taker, { suppressPrompt: true, controller: 'player_0', owner: 'player_0', xValue: X_VALUE, ...(step === 'S' && card.card_faces && card.card_faces.length >= 2 ? { faceIndex } : {}) });
      mine.push(p.id);
      if (step !== 'S') continue;
      for (let i = 0; i < 6; i++) Battlefield.addCounter(p.id, 'lore');
      const picker = getTargetPickerKind(p.id, Battlefield.getAllFinalStates().get(p.id));
      if (picker.kind === 'single') {
        const c = (getTargetCandidates(p.id, { kind: 'single' }).candidates || [])[0];
        if (c) Battlefield.setTarget(p.id, c.id);
      }
    }
    Battlefield._invalidate();
    const seen = [];
    for (const [id, st] of Battlefield.getAllFinalStates()) if (!mine.includes(id)) seen.push([st.name, st.controller, st.power, st.toughness, st.types, st.subtypes, st.colors, st.abilities, st.traits]);
    return JSON.stringify(seen);
  };
  witnessBoard = true;
  try {
    const none = board([]), saga = board(['S']), after = board(['S', 'T']), before = board(['T', 'S']);
    const late = !Battlefield.effects.some(e => e.sourceName !== taker.name && /^[1-5]/.test(e.layer));
    const bad = after !== saga ? 'what its chapters did ends as it loses its abilities' : before !== none && late ? 'its chapters work though it has no abilities' : '';
    if (saga !== none) out.push({ ctx: 'static', text, rows: [{ k: 'a chapter', what: 'the Saga loses its abilities', verdict: bad ? 'nobody' : 'ok', hit: bad }] });
  } catch (e) { out.push({ ctx: 'card', text, rows: [{ k: 'error', what: 'a chapter', verdict: 'error', msg: String(e && e.message) }] }); }
  finally { witnessBoard = false; }
  return out;
}

/* ─── What a card chooses as it enters is asked for, and does nothing before it is chosen ───
   "As this creature enters, choose another creature you control. … The chosen creature gets +3/+3" (Tyrannical Pitlord): the static lines
   about what was chosen reach no witness before the choice is made (CR 607.5a), and once it is made some choice the site offers must change
   something. What there is to choose is read off the witnesses, not asked of the parser: every name, type and color on the board. */
const CHOSEN_LINE = /\bchosen\b|\bwho chose\b/i;
const CHOSEN_UNSEEN = /\bspells?\b|\bcosts?\b|\bdamage\b|\badds?\b|\bdraw|\blife\b|\bcards?\b|\battack only\b|\btriggers?\b|\bcast\b|^(?:when|whenever|at|if)\b|^[^"]*:|\byou have protection\b|\bhand size\b|\blast chosen number\b/i;
function choiceFace(card, faceIndex) {
  const face = _resolveCardFace(card, faceIndex), W = _stripReminderText(face.oracle_text || ''), out = [];
  if (!/^[^\n]*\b(?:as|when) [^.\n]*\benters?\b[^\n]*\bchooses? /im.test(W) || !CHOSEN_LINE.test(W) || /\b(?:instant|sorcery)\b/i.test(face.type_line || '')) return out;
  const lines = W.split('\n').filter(l => CHOSEN_LINE.test(l) && !/\benters\b[^.]*choose/i.test(l) && !CHOSEN_UNSEEN.test(l.replace(/^[^.\u2014"]*\u2014 /, '')));
  if (!lines.length) return out;
  witnessBoard = true;
  try {
    const add = (text) => {
      addCard(withOracle({ name: 'Sweep Filler', layout: 'normal', type_line: 'Artifact', oracle_text: '' }, 0, ''), 0, false);
      const opts = { suppressPrompt: true, controller: 'player_0', owner: 'player_0', xValue: X_VALUE };
      if (card.card_faces && card.card_faces.length >= 2) opts.faceIndex = faceIndex;
      const p = Battlefield.addPermanent(withOracle(card, faceIndex, text), opts);
      if (p._sagaMaxChapter) Battlefield.addCounter(p.id, 'lore', p._sagaMaxChapter);
      if (/\baura\b/i.test(face.type_line || '')) { const land = /^enchant land\b/im.test(W) && witnessIds.find(id => (Battlefield.getPermById(id).printedTypes || []).includes('Land')); try { Battlefield.setTarget(p.id, land || witnessIds[0]); } catch (e) { /* attached to nothing */ } }
      for (const k of text.matchAll(/\bfor each (\w+) counter on this\b/gi)) Battlefield.addCounter(p.id, k[1].toLowerCase(), 2);
      Battlefield._invalidate();
      return p;
    };
    const read = (withCard) => {
      const m = Battlefield.getAllFinalStates();
      return Battlefield.permanents.filter(p => (withCard || witnessIds.includes(p.id)) && m.get(p.id)).map(p => {
        const st = m.get(p.id);
        return [p.name, JSON.stringify([st.name, st.types, st.subtypes, st.power, st.toughness, st.colors, st.abilities, st.traits])];
      });
    };
    const differs = (a, b) => (a.find((x, i) => !b[i] || x[1] !== b[i][1]) || [])[0];
    const plain = W.split('\n').map(l => lines.includes(l) ? 'Draw a card.' : l).join('\n');
    add(plain);
    const without = read(false);
    for (const line of lines) {
      const row = { k: 'choice', what: 'chosen', verdict: 'ok', hit: '' };
      out.push({ ctx: 'static', text: line, rows: [row] });
      const p = add(W), before = read(true), early = differs(read(false), without);
      // (Protection from a choice not made shows in its own words and protects from nothing.)
      if (early && !/\bprotection from [^.]*\bchosen\b/i.test(line)) { Object.assign(row, { verdict: 'elsewhere', hit: `${early} is reached before anything is chosen` }); continue; }
      const states = Battlefield.getAllFinalStates(), all = (key) => [...new Set(witnessIds.flatMap(id => (states.get(id) || {})[key] || []))];
      const tries = [];
      const each = (flag, setter, values) => { if (p[flag]) for (const v of values) tries.push(() => Battlefield[setter](p.id, v)); };
      each('needsChosenCardName', 'setChosenCardName', all('name'));
      each('needsChosenCreatureType', 'setChosenCreatureType', all('subtypes').filter(t => TypeCatalog.isCreatureType(t)));
      each('needsChosenLandType', 'setChosenLandType', ['Forest', 'Island', 'Plains']);
      each('needsChosenColor', 'setChosenColor', ['white', 'blue', 'black', 'red', 'green']);
      each('needsChosenCardType', 'setChosenCardType', ['creature', 'artifact', 'land']);
      each('needsChosenAbilities', 'setChosenAbilities', [(p.abilityChoices || []).slice(0, p.abilityChoiceCount).join(' and ')]);
      each('needsChosenParity', 'setChosenParity', ['odd', 'even']);
      each('needsChosenSide', 'setChosenSide', p._sideData ? p._sideData.words : []);
      each('needsChosenPlayer', 'setChosenPlayer', Battlefield.players.map(pl => pl.id));
      if (p.needsChosenOption) each('needsChosenOption', 'setChosenOption', p.optionChoice.kind === 'players' ? p.optionChoice.words.map(w => `player_0:${w}`) : _optionWords(p.optionChoice));
      if (p._refPick) for (const c of getRefCandidates(p.id)) tries.push(() => Battlefield.setRefPerm(p.id, c.id));
      const copies = getEffectInfo(p.id, states.get(p.id)).hasCopy ? getCopyCandidates(p.id) : [];
      for (const c of (copies.candidates || copies).slice(0, 4)) tries.push(() => Battlefield.setCopySource(p.id, (c.perm || c).scryfallData, (c.perm || c).id));
      if (!tries.length) { Object.assign(row, { verdict: 'nobody', hit: 'the card does not ask' }); continue; }
      if (!tries.some(t => { t(); Battlefield._invalidate(); return differs(read(true), before); })) {
        // (No planeswalker is on the witness board, nor what a condition or a count asks for.)
        Object.assign(row, /\bplaneswalkers?\b|\bas long as\b|\bthe number of\b/i.test(line) ? { verdict: 'inert', hit: '' } : { verdict: 'nobody', hit: 'nothing it can choose changes anything' });
      }
    }
  } catch (e) { out.push({ ctx: 'card', text: W, rows: [{ k: 'error', what: 'choice', verdict: 'error', msg: String(e && e.message) }] }); }
  finally { witnessBoard = false; }
  return out;
}

/* Everything a spell's or fired ability's row asks, answered: Yes to every toggle, the opponent for a player, and in each of the site's own
   pickers another permanent it lists (one of the opponent's when first is 'theirs'). { missed: a picker had nobody left, picked: ids } */
function answerAndPick(p) {
  let missed = false;
  for (let i = 1; i <= 6; i++) if (p['additionalCostLabel' + (i > 1 ? i : '')]) Battlefield.setAdditionalCostPaid(p.id, true, i);
  if (p._targetsOpponentPlayer) Battlefield.setTargetOpponent(p.id, Battlefield.players[1].id);
  if (p._targetsChosenPlayer && !p._targetPlayerId) Battlefield.setTargetPlayer(p.id, Battlefield.players[1].id);
  Battlefield._invalidate();
  const { kind, slots, maxTargets } = getTargetPickerKind(p.id, Battlefield.getAllFinalStates().get(p.id));
  const used = new Set(), mine = (id) => (Battlefield.getPermById(id) || {}).controller === 'player_0';
  const pick = (o) => { const l = (getTargetCandidates(p.id, o).candidates || []).map(c => c.id).filter(id => !used.has(id)); const id = l.find(i => mine(i)) || l[0]; if (id) used.add(id); else missed = true; return id; };
  const n = Array.isArray(slots) ? slots.length : slots;
  // (The picker with the shortest list first, or another takes the one creature it can have.)
  const count = (slot) => (getTargetCandidates(p.id, { kind, slot }).candidates || []).length;
  if (kind === 'slotted') for (const slot of [...Array(n).keys()].sort((x, y) => count(x) - count(y))) { const id = pick({ kind, slot }); if (id) Battlefield.setSlottedTarget(p.id, slot, id); }
  else if (kind === 'multi') for (let i = 0; i < Math.min(2, maxTargets || 1); i++) { const id = pick({ kind, slotIndex: i }); if (id) Battlefield.setMultiTarget(p.id, i, id); else if (i) missed = false; }
  else if (kind === 'single') { const id = pick({ kind }); if (id) Battlefield.setTarget(p.id, id); }
  Battlefield._invalidate();
  return { missed, picked: [...used], kind, maxTargets };
}

/* ─── A sentence leaves what it says on the board ───
   Sentences no other check asks about, each with what its own words say must then be so (2026-12-24). An entry of OUTCOMES: which sentences
   (re), what the board needs first (setUp), and holds(seen), true or what is wrong. seen: { before, after } the final states without and
   with the sentence, { m } the match, { row } the spell or fired ability, { picked } what its pickers were given. */
const _markWitness = (id, t) => { const p = Battlefield.getPermById(id); if (p) p.traits = [...new Set([...(p.traits || []), t])]; };
const _traitOf = (states, id, re) => ((states.get(id) || {}).traits || []).some(t => re.test(t));
/* The cards a graveyard is given for "each instant and sorcery card in your graveyard has flashback", and which of them the words mean (a closed
   vocabulary; null for a word it does not have). */
const GY_CARDS = [['Gy Bolt', 'Instant', '{R}'], ['Gy Rite', 'Sorcery', '{1}{U}'], ['Gy Bear', 'Legendary Creature \u2014 Sliver Dinosaur Rogue Druid', '{1}{G}'], ['Gy Charm', 'Instant', '{U}{R}'], ['Gy Golem', 'Artifact Creature \u2014 Golem', '{3}'],
  ['Gy Relic', 'Artifact', '{2}'], ['Gy Aura', 'Enchantment', '{W}'], ['Gy Land', 'Land', '']];
function _gyMeant(words) {
  const ws = words.toLowerCase().replace(/^.*?\b(?:each|every|target)\b/, '').split(/[^a-z-]+/).filter(w => w && !/^(?:and|or|card|cards)$/.test(w));
  const tests = ws.map(w => /^(?:instant|sorcery|creature|artifact|enchantment|land|legendary|sliver|dinosaur|druid)$/.test(w) ? (t) => t.toLowerCase().includes(w)
    : /^non(?:land|creature)$/.test(w) ? (t) => !t.toLowerCase().includes(w.slice(3)) : w === 'permanent' ? (t) => !/Instant|Sorcery/.test(t) : null);
  if (tests.includes(null)) return null;
  return /\b(?:and|or)\b/i.test(words) ? (t) => tests.some(f => f(t)) : (t) => tests.every(f => f(t));
}
const OUTCOMES = [
  // "Each instant and sorcery card in your graveyard has flashback" (Lier), "target … card in your graveyard gains flashback" (Snapcaster Mage: its list).
  { what: 'graveyard cards gain a keyword', re: /(?<!"[^"\n]*)(?<=^|[.,;\n\u2014:\u2022] *)((?:(?!\bif\b)[^.,;:\n"\u2014\u2022])*\bcards?) in your graveyard( that[^.\n"]*?)? (?:has|have|gains?) (?!the |an? |all |its |mana value)([a-z][a-z-]*)(?=[^.\n]*(?:\.|$))/im,
    setUp: () => { Battlefield.players[0].graveyard = GY_CARDS.map(([name, type_line, mana_cost], i) => ({ name, type_line, mana_cost, oracle_text: '', id: 'gy' + i,
      colors: ['W', 'U', 'B', 'R', 'G'].filter(c => mana_cost.includes(c)), cmc: _cmcFromManaCost(mana_cost) || 0, power: '2', toughness: '2', layout: 'normal' })); },
    holds: ({ m, row }) => {
      const meant = m[2] ? null : _gyMeant(m[1]), type = new Map(GY_CARDS), gy = Battlefield.players[0].graveyard;
      const has = () => { Battlefield._invalidate(); return gy.filter(c => (computeZoneCardState(c, 'graveyard', 'player_0').final.abilities || []).some(a => a.toLowerCase().startsWith(m[3].toLowerCase()))).map(c => c.name); };
      const names = (l) => l.join(', ') || 'none', want = meant && gy.filter(c => meant(type.get(c.name))).map(c => c.name);
      let got;
      if (/\btarget\b/i.test(m[1])) {
        const list = getZoneCardCandidates(row.id).map(c => c.name);
        if (!list.length || want && list.join() !== want.join()) return 'its list is ' + names(list);
        if (has().length) return 'given with none picked';
        Battlefield.setZoneCardPick(row.id, list[0]);
        got = has();
        return got.join() === list[0] || 'with ' + list[0] + ' picked, given to ' + names(got);
      }
      got = has();
      return got.length && (!want || got.join() === want.join()) ? true : 'given to ' + names(got);
    } },
  // "All suspected creatures are no longer suspected" (Absolving Lammasu), "it's no longer goaded" (Serene Sleuth).
  { what: 'no longer', re: /\bno longer (suspected|goaded)\b/i,
    setUp: (m) => { for (const p of Battlefield.permanents) if (!p.isSpell && !p.isManualEffect && (p.printedTypes || []).includes('Creature')) _markWitness(p.id, m[1].toLowerCase() === 'goaded' ? 'Goaded by Player 2' : 'Suspected'); },
    holds: ({ before, after, m }) => {
      const re = new RegExp('^' + m[1], 'i'), lost = [...before.keys()].filter(id => _traitOf(before, id, re) && after.has(id) && !_traitOf(after, id, re));
      if (!lost.length) return 'nobody loses it';
      const wrong = lost.find(id => /\b(?:creature|permanent)s? you control\b/i.test(m.input) ? after.get(id).controller !== 'player_0' : /\byour opponents control\b/i.test(m.input) && after.get(id).controller === 'player_0');
      return wrong ? after.get(wrong).name + ' loses it' : true;
    } },
  // "Ward abilities of those creatures don't trigger" (Nowhere to Run), "can't be enchanted by other Auras" (Consecrate Land), "can't be equipped"
  // (Goblin Brawler): a rule on whoever the sentence is about. A token's own is the token's (Tetravus).
  { what: 'a rule nobody asks for', re: /\bward abilities of [^.\n]+ don't trigger\b|(?<!token )\bcan't be (?:enchanted|equipped)\b/i,
    holds: ({ before, after, m }) => {
      const re = /ward/i.test(m[0]) ? /^ward abilities don't trigger/i : null;
      const has = (st) => re ? (st.traits || []).some(t => re.test(t)) : !!(st.cantBeAttached || []).length;
      const got = [...after].filter(([, st]) => has(st));
      if (!got.length) return 'nobody has the rule';
      const mine = re && got.find(([, st]) => st.controller === 'player_0');
      return mine ? mine[1].name + ' has it' : [...before.values()].some(has) ? 'it was there without the sentence' : true;
    } },
  // "Put those cards onto the battlefield …. They're black Zombies …" (Ghouls' Night Out): the player adds the cards, then says which they are.
  { what: 'cards put onto the battlefield', firedOnly: true,
    // ("If they were a creature, return them …", Tom, Bert, and William: the card itself, the next entry.)
    re: /(?<!\bif they were an? \w+, )\b(?:put|return)\b(?![^.]*\bface down\b)(?:[^.]*?\b(?:cards?|those \w+|them)\b[^.]*\b(?:on)?to the battlefield\b| onto the battlefield\b[^.]*?\bcards\b)(?![^.]*\bface down\b)[^.]*\.\s+(?:(?!They\b|Those\b)[^.\n]*\bput onto the battlefield this way\.\s+)?(?:They|Those \w+)(?:'re| are| become| gain)\b/i,
    holds: ({ before, after, m, picked, row }) => {
      if (!picked.length) return 'no pick stands for them';
      const said = (id) => JSON.stringify([after.get(id), before.get(id)].map(s => s && [s.types, s.subtypes, s.colors, s.abilities, s.traits, s.power, s.toughness, s.controller]).map(String));
      const changed = [...after.keys()].filter(id => id !== 'card' || !row.isSpell).filter(id => { const [x, y] = JSON.parse(said(id)); return x !== y; });
      const left = picked.find(id => !changed.includes(id)), other = changed.find(id => !picked.includes(id));
      if (left != null) return after.get(left).name + ' is picked and stays as it was';
      if (other != null) return after.get(other).name + ' changes unpicked';
      return /\bunder your control\b/i.test(m[0]) && picked.some(id => before.get(id).controller !== 'player_0') ? "an opponent's is offered" : true;
    } },
  // "Is every creature type" (Runed Stalactite), "gains all creature types": all of them, and the ones it had.
  { what: 'every creature type', re: /(?:\b(?:is|are|gains?|have|has|becomes?) |\band )(?:every|all) creature types?\b/i,
    // (Omo's creature with the counter her text names, Undercover Skrull's two creature cards in your graveyard.)
    setUp: (m) => {
      const counter = /with an? ([\w-]+) counter on it is every/i.exec(m.input);
      if (counter) for (const id of witnessIds) Battlefield.addCounter(id, counter[1].toLowerCase());
      if (/in your graveyard/i.test(m.input)) Battlefield.players[0].graveyard = [1, 2].map(i => ({ name: 'Dead ' + i, type_line: 'Creature', mana_cost: '{1}', oracle_text: '', id: 'dead' + i }));
    },
    holds: ({ before, after }) => {
      const all = [...TypeCatalog.officialCreatureTypes].length, has = [...after.values()].filter(st => st && st.subtypes.filter(t => TypeCatalog.officialCreatureTypes.has(t)).length >= all);
      const lost = [...after.keys()].find(id => before.get(id) && after.get(id) && after.get(id).types.includes('Creature') && before.get(id).subtypes.some(t => !after.get(id).subtypes.includes(t)));
      return !has.length ? 'no permanent has every creature type' : lost != null ? after.get(lost).name + ' loses a type it had' : true;
    } },
  // "Can't be turned face up" (Unable to Scream, Karlov Watchdog), "can't transform" (Immerwolf): the control is refused for a face-down permanent, a Werewolf.
  { what: "can't be turned over", re: /\bcan't (be turned face up|transform)\b/i,
    setUp: (m, c) => {
      for (const side of [0, 1]) {
        const p = Battlefield.addPermanent(witnessCard(['Howler', 'Creature \u2014 Werewolf', ['R'], ''], side), { suppressPrompt: true, controller: Battlefield.players[side].id, owner: Battlefield.players[side].id });
        witnessIds.push(p.id);
      }
      for (const id of [witnessIds[0], witnessIds[W_N]]) Battlefield.setFaceDown(id, 'manifest');
      if ((c.printedSubtypes || []).includes('Aura')) Battlefield.setTarget(c.id, witnessIds[0]);
    },
    holds: ({ before, after, m }) => {
      const how = /up$/i.test(m[1]) ? 'up' : 'transform', stopped = [...after.keys()].filter(id => (after.get(id)?.cantTurn || []).some(e => e.how === how));
      if (!stopped.length) return 'nothing is refused';
      return [...before.values()].some(st => (st.cantTurn || []).length) ? 'refused without the sentence' : true;
    } },
  // A card another card puts there as something else is picked, and is what the words say it is: face down "a Forest land" (Yedora), "2/2 Cyberman artifact
  // creatures" (Cybership); "a Treasure artifact with …" (Vraska, the Silencer), "a Skeleton in addition to its other types and has no abilities"
  // (Xu-Ifit); assimilated, what the reminder text says. (Not with quoted abilities: Magar's card stays the player's to put there.)
  { what: 'put there face down as something else', firedOnly: true,
    re: /\b(?:return|put)\b[^.]*?\b(?:on)?to the battlefield\b[^.]*?\bface down\b[^.]*\. (?:It's|They're) (?:an? )?(?:(\d+)\/(\d+) )?([^."]+?)\./i,
    holds: ({ before, after, m, picked }) => {
      if (!picked.length) return 'no pick stands for it';
      for (const id of picked) {
        const st = after.get(id), are = [...st.types, ...st.subtypes].map(w => w.toLowerCase()).sort().join(' '), said = m[3].toLowerCase().split(/\s+/).map(w => w.replace(/s$/, '')).sort().join(' ');
        if (!st.isFaceDown) return after.get(id).name + ' is not turned face down';
        if (are !== said) return `it is ${are || 'nothing'}, not ${said}`;
        if (m[1] ? !(st.power >= +m[1] && st.toughness >= +m[2]) : st.types.includes('Creature')) return `it is ${st.power}/${st.toughness}`;
      }
      const other = [...after.keys()].find(id => !picked.includes(id) && after.get(id)?.isFaceDown && !before.get(id)?.isFaceDown);
      return other != null ? after.get(other).name + ' is turned face down unpicked' : true;
    } },
  { what: 'assimilated', firedOnly: true, re: /\bassimilates?\b[^.]*\./i,
    holds: ({ after, picked, row }) => {
      const its = /\bIt's an? (\S+) (\w+) creature and loses all other creature types\b/.exec(row.isSpell ? (row.scryfallData || {}).oracle_text : (Battlefield.getPermById(row.abilitySourceId)?.scryfallData || {}).oracle_text);
      if (!picked.length) return 'no pick stands for it';
      const st = picked.map(id => after.get(id)).find(st => st.subtypes.filter(t => TypeCatalog.isCreatureType(t)).join() !== its[1] || !st.types.map(t => t.toLowerCase()).includes(its[2]));
      return st ? `${st.name} is ${[...st.types, ...st.subtypes].join(' ')}` : true;
    } },
  { what: 'a card put there is something else', firedOnly: true,
    re: /\b(?:return|put)\b (?!it\b|this card\b|them\b)[^."]*?\bcard\b[^."]*?\b(?:on)?to the battlefield\b(?![^.]*\bface down\b)[^."]*\. It's (an? [^."]+)/i,
    holds: ({ after, m, picked }) => {
      if (!picked.length) return 'no pick stands for it';
      const words = (m[1].split(/ in addition | with /)[0].match(/\b[A-Z][\w'-]+/g) || []), st = after.get(picked[0]);
      const not = words.find(w => !st.subtypes.includes(w));
      if (not) return `it is no ${not}`;
      return /\bhas no abilities\b/.test(m[1]) && st.abilities.length ? 'it has abilities' : true;
    } },
  // "When Enduring Innocence dies, if it was a creature, return it to the battlefield under its owner's control. It's an enchantment": the card, alone.
  { what: 'the card returns as something else', firedOnly: true,
    re: /\breturn (?:it|them|this card) to the battlefield\b(?![^.]*\bface down\b)[^.]*\.\s+(?:It's|They're|He's|She's) an? (?:(enchantment|artifact|land)|((?:[A-Z][\w'-]+ ?)+))/, 
    holds: ({ before, after, m }) => {
      const st = after.get('card'), moved = [...after.keys()].find(id => id !== 'card' && JSON.stringify(after.get(id)?.types) !== JSON.stringify(before.get(id)?.types));
      if (moved != null) return after.get(moved).name + ' changes';
      if (m[1] ? (st.types || []).join() !== m[1][0].toUpperCase() + m[1].slice(1) : !m[2].trim().split(' ').every(w => (st.subtypes || []).includes(w))) return 'the card stays ' + [...(st.types || []), ...(st.subtypes || [])].join(' ');
      return true;
    } },
  // "Target creature becomes the color or colors of your choice" (Scuttlemutt): it can be given two.
  { what: 'the color or colors of your choice', firedOnly: true, re: /\bthe colors(?: or colors)? of your choice(?! in addition)|\bthe color or colors of your choice(?! in addition)/i,
    holds: ({ row }) => {
      if (!row || !row.chosenColorMany) return 'only one color is asked for';
      Battlefield.setChosenColor(row.id, 'White, Red');
      const both = [...Battlefield.getAllFinalStates()].filter(([, st]) => String(st.colors) === 'W,R' && (st.types || []).length);
      return both.length === 1 ? true : both.length ? 'more than one permanent has both colors' : 'nobody has both colors';
    } },
  // "Creatures you control that entered this turn have double strike" (Deathleaper): the marks of a card's menu, offered and reaching the marked only.
  { what: 'what the player marks as done this turn', re: /^(?:[^.:"\n]* \u2014 )?(?:each )?(?:creature|permanent)s? you control that (?:entered this turn|you've put one or more \+1\/\+1 counters on this turn) (?:have|has|gets?|gains?)\b/im,
    setUp: (m) => { Battlefield.setTurnMark(witnessIds[0], /entered/.test(m[0]) ? 'entered' : 'counters', true); },
    holds: ({ before, after }) => {
      if (!Battlefield.turnMarksOf(witnessIds[1]).length) return 'the menu offers no mark';
      const key = (s) => s && JSON.stringify([s.abilities, s.power, s.toughness, s.types]);
      const hit = [...after.keys()].filter(id => id !== 'card' && key(after.get(id)) !== key(before.get(id)));
      return hit.length === 1 && hit[0] === 0 ? true : hit.length ? 'others change' : 'nobody changes';
    } },
  // Wordings that once reached nobody, each with a group or permanent only its own words name (memory: project_leftovers_named_by_their_own_words):
  // whatever the site's pickers were given, somebody must change, and with no one of theirs attacking no one but a pick or the group.
  { what: 'reaches somebody', firedOnly: true,
    re: /\bcreatures banded with\b|\bthat hasn't been phased out with this\b|\battacks the monarch this turn\b|\band the other can't\b|\bThey get an additional\b[^.]*\bunless any player\b|\bcontrolled by the player to their right\b|\ball creatures named [^.]*, then an opponent gains control\b|\bEach of those creatures attacks that combat\b|\btarget player controls get [^.]* and gain all creature types\b|\bIt's an Aura enchantment with enchant (?=creature|\w+)|\btap all attacking creatures\. Those creatures don't untap\b/i,
    setUp: (m) => {
      Battlefield.setTurnPlayer(/\bthat combat\b/i.test(m[0]) ? Battlefield.players[1].id : Battlefield.players[0].id);
      for (const id of witnessIds) { const p = Battlefield.getPermById(id); if (p && (p.printedTypes || []).includes('Creature') && !(p.traits || []).includes('Attacking')) Battlefield.toggleAttacking(id); }
      Battlefield.players[0].gameState.currentLife = 5; Battlefield._invalidate();
    },
    holds: ({ before, after, picked, row }) => {
      const key = (s) => s && String(JSON.stringify([s.types, s.subtypes, s.colors, s.abilities, (s.traits || []).filter(t => !/^(attacking|blocking)$/i.test(t)), s.power, s.toughness, s.controller]));
      const gone = picked.find(id => (Battlefield.getPermById(witnessIds[id]) || {}).phasedOut);
      return gone != null || [...after.keys()].some(id => (id !== 'card' || !row.isSpell) && key(after.get(id)) !== key(before.get(id))) ? true : 'nobody changes';
    } },
];
/* A spell set up after it was cast is judged as if cast on that board: who was attacking then (Illusionist's Gambit) is read off its cast states. */
function recast(spell) {
  if (!spell || !spell._castStates) return;
  Battlefield._invalidate();
  if (spell._firedAtGraveyards) spell._firedAtGraveyards = _snapshotGraveyards();
  if (spell._firedAtPlayers) spell._firedAtPlayers = _snapshotPlayers();
  spell._castStates = new Map([...Battlefield.getAllFinalStates()].filter(([id]) => id !== spell.id).map(([id, st]) => [id, snapshotState(st)]));
  // ("Remove all attacking creatures from combat": the player has done so by now, so only the cast states still say who they were.)
  if (/\bremove all attacking creatures from combat\b/i.test(spell.scryfallData && spell.scryfallData.oracle_text || spell.oracleText || '')) {
    for (const p of Battlefield.permanents) if (p.traits) p.traits = p.traits.filter(t => t !== 'Attacking');
  }
  Battlefield._invalidate();
}

function outcomeFace(card, faceIndex) {
  const face = _resolveCardFace(card, faceIndex), W = _stripReminderText(face.oracle_text || ''), out = [];
  const entries = OUTCOMES.filter(e => e.re.test(W));
  if (!entries.length) return out;
  const isSpell = /\b(?:instant|sorcery)\b/i.test(face.type_line || card.type_line || '');
  witnessBoard = true;
  try {
    for (const e of entries) {
      const m = W.match(e.re), without = W.replace(/[^.\n]*\.?/g, (s) => e.re.test(s) ? '' : s);
      // (Every board is built anew, so a permanent goes by its place among the witnesses; 'card' is the card itself.)
      let self = null;
      const keyOf = (id) => id === self ? 'card' : witnessIds.indexOf(id);
      const seen = () => { const out = new Map(); for (const [id, st] of Battlefield.getAllFinalStates()) if (id === self || witnessIds.includes(id)) out.set(keyOf(id), st); return out; };
      const judge = (ctx, text, p) => {
        const got = p ? answerAndPick(p) : { picked: [] };
        got.picked = got.picked.map(keyOf);
        const after = seen();
        const mm = text.match(e.re) || m, said = e.holds({ before: judge.before, after, m: mm, row: p, picked: got.picked, kind: got.kind, maxTargets: got.maxTargets });
        out.push({ ctx, text: text.trim(), rows: [{ k: 'outcome', what: e.what, verdict: said === true ? 'ok' : got.missed ? 'inert' : 'nobody', hit: said === true ? '' : got.missed ? 'no permanent here can be picked' : said }] });
      };
      const put = (text) => {
        const c = addCard(withOracle(card, faceIndex, text), faceIndex, isSpell);
        self = c.id;
        if (!isSpell && /\b(?:enchanted|equipped) (?:creature|permanent|land|artifact)\b/i.test(W)) {
          // (An Aura goes on the first permanent its own picker lists.)
          const on = (getTargetCandidates(c.id, { kind: 'single' }).candidates || []).map(x => x.id);
          (c.printedSubtypes || []).includes('Aura') ? Battlefield.setTarget(c.id, on.includes(witnessIds[0]) ? witnessIds[0] : on[0])
            : Battlefield.applyEquipAttachment(c.id, (Battlefield.extractActivatedAbilities(c.printedAbilities || []).find(a => a.isEquip) || {}).index ?? 0, witnessIds[0]);
        }
        if (e.setUp) { e.setUp(m, c); recast(c); }
        Battlefield._invalidate();
        return c;
      };
      // ("Forecast \u2014 {1}{U}, Reveal this card from your hand: …", Govern the Guildless, is no part of the spell as cast.)
      if (isSpell && !e.re.test(W.replace(/^Forecast \u2014 .*$/gm, ''))) continue;
      if (isSpell) {
        put('Draw a card.'); judge.before = seen();
        const c = put(W), modes = c.modalModeTexts || [];
        if (!modes.length) judge('spell', W, c);
        modes.forEach((t, i) => { if (!e.re.test(t)) return; const cm = put(W); Battlefield.setModalModeSelections(cm.id, [i]); judge('spell', t, cm); });
        continue;
      }
      const c = put(W);
      const states = Battlefield.getAllFinalStates(), before = seen(), abs = (states.get(c.id) || {}).abilities || [];
      let fired = false;
      for (const [kind, ab] of [...Battlefield.extractTriggeredAbilities(abs).map(x => ['trigger', x]), ...Battlefield.extractActivatedAbilities(abs).map(x => ['activated', x])]) {
        for (const unit of ab.options || [ab.effectText]) {
          if (!unit || !e.re.test(unit)) continue;
          fired = true; judge.before = before;
          fireAbility(c, ab, kind, unit, states, null, (p) => { if (p) judge(kind, unit, p); });
        }
      }
      if (fired || e.firedOnly) continue;
      put(without); judge.before = seen();
      // (What its row asks is answered Yes: Scotty's main phase.)
      const asked = put(W); for (const q of Battlefield.questionsOf(asked.id)) Battlefield.setAdditionalCostPaid(asked.id, true, q.slot);
      judge('static', m[0], null);
    }
  } catch (err) { out.push({ ctx: 'card', text: W, rows: [{ k: 'error', what: 'outcome', verdict: 'error', msg: String(err && err.message) }] }); }
  finally { witnessBoard = false; }
  return out;
}

/* ─── A requirement leaves its rule on somebody ───
   "Target creature blocks target creature this turn if able" (Hunt Down), "This creature attacks that player this combat if able" (Ruhan),
   "That land doesn't untap …" (Vorinclex): a spell or fired ability with such a sentence must, once the site's own pickers have each been
   given something they list, leave some permanent with the rule, in words that name everyone ("Blocks Hill Giant if able"). The kind of
   rule is read off the sentence's own verb. So are "can block only creatures with flying" (Dense Canopy) and what others are allowed: "can attack as
   though it didn't have defender" (Assault Formation), "can be blocked as though they didn't have plainswalk" (Great Wall), printed ones too. */
const RULE_SENTENCE = /\b(attacks? or blocks?|attacks?|blocks?|must be blocked)\b([^.\n"]*?) if able\b|\b(doesn't|don't) untap during\b|\bcan (?:(block only)\b|(attack|block|be blocked)\b[^.\n"]*? as though )/i;
const PERMISSION = /\bcan (?:block only\b|(?:attack|block|be blocked)\b[^.\n"]*? as though )/i;
// (Dread Wight's lasts "for as long as it has a paralyzation counter on it", which is put on by hand.)
const RULE_NOT_ONE = /\btokens?\b|^if [^,]*\battacks?,|\bchosen creatures\b|\bthis way\b|\bfor as long as it has an? [\w-]+ counter on it\b/i;
function requirementFace(card, faceIndex) {
  const face = _resolveCardFace(card, faceIndex), W = _stripReminderText(face.oracle_text || ''), out = [];
  if (!RULE_SENTENCE.test(W)) return out;
  // (One that the words ask for: "target creature with defender", "Wall creatures", "creatures with landwalk abilities".)
  const asks = W.match(/\b(?:with|has) (defender|(?:[a-z]+)walk)\b/i), wall = /\bWall\b/.test(W), wasExtra = extraW;
  if (PERMISSION.test(W) && (asks || wall)) extraW = [['Asked for', wall ? 'Creature \u2014 Wall' : 'Creature \u2014 Human', ['W'], capitalizeFirst(asks ? asks[1].toLowerCase().replace(/^landwalk$/, 'islandwalk') : 'defender')]];
  const isSpell = /\b(?:instant|sorcery)\b/i.test(face.type_line || card.type_line || '');
  witnessBoard = true;
  try {
    const read = (p) => {
      if (!p) return [];
      const { missed } = answerAndPick(p), all = [];
      for (const [, st] of Battlefield.getAllFinalStates()) all.push(...(st.traits || []));
      return { rules: all, empty: missed };
    };
    // What the words ask of the board: attackers and blockers, the card tapped, attacking or attached, five life, cards in the graveyard.
    const setUp = (text, c) => {
      const mark = (id, t) => { const p = Battlefield.getPermById(id); if (p) p.traits = [...new Set([...(p.traits || []), t])]; };
      if (/\battacking creatures?\b/i.test(text)) witnessIds.slice(W_N, W_N + 3).forEach(id => mark(id, 'Attacking'));
      else if (/^when(?:ever)? [^,]*\battacks\b/im.test(text)) mark(witnessIds[0], 'Attacking');
      if (c && !isSpell) {
        if (/\bremains tapped\b/i.test(text)) c.tapped = true;
        if (/\b(?:enchanted|equipped) creature\b/i.test(text)) { try { (c.printedSubtypes || []).includes('Aura') ? Battlefield.setTarget(c.id, witnessIds[0]) : Battlefield.applyEquipAttachment(c.id, Battlefield.extractActivatedAbilities(c.printedAbilities || []).find(x => x.isEquip || /^equip/i.test(x.fullText || '')).index, witnessIds[0]); } catch (e) { /* It stays off. */ } }
        if (extraW.length && /\b(?:enchanted|equipped) (?:creature|Wall)\b/i.test(text)) { const on = witnessIds[W_CARDS.length]; (c.printedSubtypes || []).includes('Aura') ? Battlefield.setTarget(c.id, on) : Battlefield.applyEquipAttachment(c.id, Battlefield.extractActivatedAbilities(c.printedAbilities || []).find(a => a.isEquip).index, on); }
        if (/\bblocked this creature\b/i.test(text)) { mark(c.id, 'Attacking'); mark(witnessIds[W_N], 'Blocking'); Battlefield.getPermById(witnessIds[W_N]).blockingId = c.id; }
      }
      if (/^tapped creatures\b/im.test(text)) Battlefield.toggleTapped(witnessIds[0]);
      if (/^modified creatures\b/im.test(text)) Battlefield.addCounter(witnessIds[0], '+1/+1', 1);
      if (/\b5 or less life\b/i.test(text)) Battlefield.players[0].gameState.currentLife = 5;
      if (/\bin your graveyard\b/i.test(text)) Battlefield.players[0].graveyard.push(..._condGraveyardCards('two or more instant and/or sorcery cards') || []);
      for (const p of Battlefield.permanents) if (p._firedAtGraveyards) p._firedAtGraveyards = _snapshotGraveyards();
      if (/\bwith a counter on it\b/i.test(text)) Battlefield.addCounter(witnessIds[0], '+1/+1', 1);
      Battlefield._invalidate();
    };
    const judge = (ctx, text, got) => {
      for (const sent of text.split(/(?<=\.)\s+|\n/)) {
        const m = !/"/.test(sent) && sent.match(RULE_SENTENCE);
        if (!m || RULE_NOT_ONE.test(sent)) continue;
        const kind = m[4] ? /^can block only\b/i : m[5] ? new RegExp('^can ' + m[5] + '\\b.* as though\\b', 'i') : m[3] ? /^doesn't untap\b/i : /^must/i.test(m[1]) ? /^must be blocked\b/i : /\bor\b/.test(m[1]) ? /^attacks or blocks\b/i : /^a/i.test(m[1]) ? /^attacks\b/i : /^blocks\b/i;
        const hit = (got.rules || []).filter(t => kind.test(t));
        const bad = hit.find(t => /\b(?:target|that|chosen|picked)\b/i.test(t));
        out.push({ ctx, text: sent, rows: [{ k: 'requirement', what: m[0], verdict: bad ? 'elsewhere' : hit.length ? 'ok' : got.empty ? 'inert' : 'nobody', hit: bad || (hit.length ? hit[0] : got.empty ? 'no permanent here can be picked' : 'nobody has the rule') }] });
      }
    };
    if (isSpell) {
      const base = addCard(withOracle(card, faceIndex, W), faceIndex, true), modes = base.modalModeTexts || [];
      setUp(W, null); recast(base);
      if (!modes.length) judge('spell', W, read(base));
      modes.forEach((t, i) => {
        if (!RULE_SENTENCE.test(t)) return;
        const c = addCard(withOracle(card, faceIndex, W), faceIndex, true); Battlefield.setModalModeSelections(c.id, [i]); judge('spell', t, read(c));
      });
    } else {
      const base = addCard(withOracle(card, faceIndex, W), faceIndex, false);
      setUp(W, base);
      const states = Battlefield.getAllFinalStates(), abs = (states.get(base.id) || {}).abilities || [];
      // (What the card itself is allowed stays its rules text.)
      for (const line of W.split('\n')) {
        if (!PERMISSION.test(line) || line.startsWith(card.name + ' can ') || /^(?:when|whenever|at)\b|^[^"]*?:|\u2014|\bthis (?:creature|card)\b|"/i.test(line)) continue;
        judge('static', line, read(base));
      }
      for (const [kind, ab] of [...Battlefield.extractTriggeredAbilities(abs).map(a => ['trigger', a]), ...Battlefield.extractActivatedAbilities(abs).map(a => ['activated', a])]) {
        for (const unit of ab.options || [ab.effectText]) if (unit && RULE_SENTENCE.test(unit)) judge(kind, unit, fireAbility(base, ab, kind, unit, states, null, read));
      }
    }
  } catch (e) { out.push({ ctx: 'card', text: W, rows: [{ k: 'error', what: 'requirement', verdict: 'error', msg: String(e && e.message) }] }); }
  finally { witnessBoard = false; extraW = wasExtra; }
  return out;
}
/* A quoted static ability given to permanents ('Commander creatures you own have "Creature tokens you control get +2/+2."', 'Equipped creature … has "Other
   commanders you control get +2/+2 and have lifelink"'; 'As long as enchanted permanent is an Equipment, it has "Equipped creature gets +1/+1"') does what
   the same words printed on each of them do: for its controller, for "other" permanents than itself, once for each that has it, and not at all while nobody
   does. The card gives an ability that does nothing in place of the quote, and whoever has that one gets the quote as its own printed text. */
const QUOTED_STATIC = /\b(?:has|have|gains?) (?:[^".\n]*?(?:\band |, ))?"([^"\n]+)"/i, QUOTED_NOT = /\b(?:tokens? (?:with|that)|create|creates|emblem|except|copy of|perpetually|choose|sticker)\b/i;
function quotedFace(card, faceIndex) {
  const face = _resolveCardFace(card, faceIndex), W = _stripReminderText(face.oracle_text || ''), out = [], INERT = '{9}: Draw a card.', bare = (a) => a.toLowerCase().replace(/[.,]$/, '').replace(/\b(it|that|you)'(s|re)\b/g, (_, w, x) => w + (x === 's' ? ' is' : ' are'));
  const tl = face.type_line || card.type_line || '';
  if (!/"/.test(W) || /\b(?:Instant|Sorcery|Stickers)\b/.test(tl)) return out;
  for (const line of W.split('\n')) {
    const m = line.match(QUOTED_STATIC);
    if (!m || QUOTED_NOT.test(line) || /^(?:when|whenever|at)\b|^[^"]*?:|^[^"]*\u2014 (?:when|at)/i.test(line) || /^(?:when|whenever|at)\b|^[^"]*?:|^\W/i.test(m[1]) || !/\b(?:gets?|has|have|can't|is|are)\b/.test(m[1])) continue;
    const quote = m[1].replace(/,$/, '').replace(/([^.])$/, '$1.');
    // On an Equipment for "it has "Equipped creature …"", an Aura or Equipment on a creature of mine, then on one of theirs (on nobody, for nothing).
    const attaches = /\b(?:Aura|Equipment|Fortification)\b/.test(tl), onGear = /\bequipped creature\b/i.test(quote);
    for (const where of attaches ? ['yours', 'theirs', 'nobody'] : ['']) {
      const board = (text, print) => {
        extraW = /\bcommanders?\b/i.test(line) ? [['Commander', 'Legendary Creature \u2014 Human', ['W'], '', { commander: true }], ['Second', 'Legendary Creature \u2014 Cat', ['W'], '', { commander: true }]] : [];
        const sub = _knownTypeWord((line.match(/^(?:Each |Other )?([A-Z][a-z]+) you control\b/) || ['', ''])[1].toLowerCase());
        if (sub && !W_CARDS.some(w => w[1].includes(sub))) extraW.push([sub, (TypeCatalog.officialSubtypes.artifact.has(sub) ? 'Token Artifact' : 'Creature') + ' \u2014 ' + sub, [], '']);
        const p = addCard(withOracle(card, faceIndex, text), faceIndex, false), N = W_N + extraW.length;
        const at = (nm, off) => witnessIds[W_CARDS.concat(extraW).findIndex(w => w[0] === nm) + off];
        const off = where === 'theirs' ? N : 0, gear = at('Gear', off), wearer = at('Ogre', off);
        const gearLine = /\bEquipment\b/.test(tl) ? null : onGear;
        if (onGear) for (const id of [gear, sub && !/Creature/.test((extraW[0] || [''])[1]) && at(sub, off)]) if (id) { Battlefield.setTarget(id, wearer); Battlefield._ensureEquipTracker(id).targetId = wearer; }
        if (attaches && where !== 'nobody') {
          const target = gearLine ? gear : at(/\bcommanders?\b/i.test(line) ? 'Commander' : 'Goblin', off);
          const eq = Battlefield.extractActivatedAbilities(p.printedAbilities || []).find(a => a.isEquip || a.isFortify || a.isReconfigure);
          if (eq) Battlefield.applyEquipAttachment(p.id, eq.index, target); else Battlefield.setTarget(p.id, target);
        }
        Battlefield._invalidate();
        const carriers = [...Battlefield.getAllFinalStates()].filter(([id, st]) => id !== p.id && (st.abilities || []).some(a => bare(a) === bare(INERT))).map(([id]) => id);
        if (print) for (const id of carriers) {
          const c = Battlefield.getPermById(id), own = Object.assign({}, c, { oracleText: quote, printedAbilities: [quote] });
          const wears = [...Battlefield.effects].find(e => e._isEquipTargetEff && e.sourceId === id);
          for (const e of parseCardEffects(own, { name: c.name, oracle_text: quote, type_line: (c.scryfallData || {}).type_line || '' })) {
            if (e.scope === 'targeted' && !e.selfTarget && !e.targetId) { if (!wears) continue; e.targetId = wears.targetId; }
            Battlefield.effects.push(e);
          }
        }
        Battlefield._invalidate();
        const states = Battlefield.getAllFinalStates(), given = new Set([quote, m[1], INERT].map(bare));
        const sig = new Map();
        for (const id of [...witnessIds, p.id]) {
          const st = states.get(id);
          sig.set(id, JSON.stringify([st.types, st.subtypes, st.colors, st.power, st.toughness, [...(st.traits || [])].sort(),
            st.abilities.filter(a => !given.has(bare(a)) && !(id === p.id && a.includes('"'))).sort()]));
        }
        const names = [...sig.keys()].map(id => id === p.id ? 'the card' : (witnessIds.indexOf(id) < N ? 'my ' : 'their ') + W_CARDS.concat(extraW)[witnessIds.indexOf(id) % N][0]);
        return { sig, carriers: carriers.map(id => names[[...sig.keys()].indexOf(id)]).join(', ') || 'nobody', names };
      };
      const row = { k: 'quoted', what: quote };
      witnessBoard = true;
      try {
        const got = board(W, false), want = board(W.replace('"' + m[1] + '"', '"' + INERT + '"'), true), none = board(W.replace('"' + m[1] + '"', '"' + INERT + '"'), false);
        const ids = [...want.sig.keys()], other = [...got.sig.keys()].findIndex((id, i) => got.sig.get(id) !== want.sig.get(ids[i]));
        const shows = ids.some((id, i) => want.sig.get(id) !== [...none.sig.values()][i]);
        row.verdict = other >= 0 ? 'differs' : shows ? 'ok' : 'inert';
        row.hit = other >= 0 ? `${got.names[other]}: ${[...got.sig.values()][other].slice(0, 160)}, printed on who has it: ${want.sig.get(ids[other]).slice(0, 160)}` : want.carriers + ' with it';
        if (where) row.on = where;
      } catch (e) { row.verdict = 'error'; row.msg = String(e && e.message); }
      finally { witnessBoard = false; extraW = []; }
      out.push({ ctx: 'static', text: line, rows: [row] });
    }
  }
  return out;
}

/* What an ability does waits until it is fired: with the lines of its activated and triggered abilities taken out, a card must make the same effects
   (Commander Mustard's grant worked unfired; Liquimetal Torque's stood in the timestamp list reaching nobody; Gollum's Bite tempted you as it was
   cast, by the ability it has in the graveyard). And one ability is given once to one subject, not by two readers (Vronos). */
const INERT_MARKS = ['_isAttachTracker', '_isAttachHolder', '_attachMarker', '_phaseMarker', '_faceMarker', '_tapMarker'];
/* A spell or fired ability that has cards put into a graveyard and then reads one ("Mill four cards, then that creature gets -1/-1 … for each land card in
   your graveyard") counts the cards put there after it was cast, as the player puts them there by hand: the board must be the one it makes when cast on
   that graveyard. Any other keeps the graveyard it was cast into. Whether it fills one is read here off its own words, a trigger's condition left out.
   (A modal spell's modes are not judged: the site does not know whether a mode of no effect was picked.) */
const GY_FILLERS = /\b(?:mill|surveil|discard|dredge|manifest dread|explore|connive|learn|sacrifice|destroy|put[^.]*? into [^.]*?graveyard)s?\b/i;
const GY_ADDED = [['Creature \u2014 Goblin', 3], ['Creature \u2014 Elf', 5], ['Basic Land \u2014 Forest', 0], ['Instant \u2014 Lesson', 1], ['Sorcery', 2], ['Artifact', 4], ['Enchantment', 3], ['Creature \u2014 Zombie', 6]]
  .map(([type_line, cmc], i) => ({ name: 'Sweep Milled ' + i, layout: 'normal', type_line, oracle_text: '', mana_cost: cmc ? `{${cmc}}` : '', cmc, colors: [], color_identity: [], keywords: [], ...(/Creature/.test(type_line) ? { power: '2', toughness: '2' } : {}) }));
function graveyardFace(card, faceIndex) {
  const face = _resolveCardFace(card, faceIndex), W = _stripReminderText(face.oracle_text || ''), out = [];
  if (!/\bgraveyards?\b/i.test(W) || /^\s*\u2022/m.test(W)) return out;
  const isSpell = /\b(?:instant|sorcery)\b/i.test(face.type_line || card.type_line || '');
  const look = (srcId) => { Battlefield._invalidate(); return boardSig(srcId) + JSON.stringify(GY_ADDED.map(c => (computeZoneCardState(c, 'graveyard', 'player_0') || { final: {} }).final.abilities)); };
  const judge = (ctx, text, row, srcId) => {
    if (!row || !row._firedAtGraveyards) return;
    answerAndPick(row);
    const said = _stripAbilityWord(text).replace(/^\s*(?:when(?:ever)?|at)\b[^,]*,/i, ''), m = GY_FILLERS.exec(said);
    const fills = !!m && /\bgraveyards?\b/i.test(said.slice(m.index + m[0].length));
    const before = look(srcId), kept = JSON.stringify(row._firedAtGraveyards);
    for (const pl of Battlefield.players) for (const c of GY_ADDED) Battlefield.addToGraveyard(pl.id, JSON.parse(JSON.stringify(c)));
    const after = look(srcId), follows = JSON.stringify(row._firedAtGraveyards) !== kept;
    row._firedAtGraveyards = _snapshotGraveyards();
    const cast = look(srcId), shows = cast !== before;
    const bad = fills && after !== cast ? 'the cards it put there are not counted' : !fills && follows ? 'cards put there later are counted' : '';
    out.push({ ctx, text: text.trim(), rows: [{ k: 'milled', what: fills ? m[0] : 'nothing put there', verdict: bad ? (fills ? 'nobody' : 'elsewhere') : fills && !shows ? 'inert' : 'ok', hit: bad }] });
  };
  witnessBoard = true;
  try {
    const c = addCard(withOracle(card, faceIndex, W), faceIndex, isSpell);
    if (isSpell) { judge('spell', W, c, c.id); return out; }
    const states = Battlefield.getAllFinalStates(), abs = (states.get(c.id) || {}).abilities || [];
    const fire = [...Battlefield.extractTriggeredAbilities(abs).map(x => ['trigger', x]), ...Battlefield.extractActivatedAbilities(abs).map(x => ['activated', x])];
    fire.forEach(([kind, ab], n) => {
      if (!/\bgraveyards?\b/i.test(ab.effectText || '') || (ab.options && ab.options.length > 1)) return;
      const src = n ? addCard(withOracle(card, faceIndex, W), faceIndex, false) : c;
      fireAbility(src, ab, kind, ab.effectText, Battlefield.getAllFinalStates(), null, (p) => judge(kind, ab.fullText || ab.effectText, p, src.id));
    });
  } catch (e) { out.push({ ctx: 'card', text: W, rows: [{ k: 'error', what: 'milled', verdict: 'error', msg: String(e && e.message) }] }); }
  finally { witnessBoard = false; }
  return out;
}
/* "During your main phase, …", "During your end step, …": the board shows whose turn it is and not the phase, so a static line under one asks, does nothing
   until the answer is Yes, and nothing on another player's turn. */
function phaseFace(card, faceIndex) {
  const face = _resolveCardFace(card, faceIndex), W = _stripReminderText(face.oracle_text || ''), out = [];
  if (/\b(?:instant|sorcery)\b/i.test(face.type_line || card.type_line || '')) return out;
  const lines = W.split('\n').filter(l => /^(?:[A-Z][\w' ]* \u2014 )?During your (?!turn\b)[a-z ]*\b(?:phase|step|upkeep|combat), (?!you\b|players?\b)/i.test(l) && !/\brandom\b/.test(l));
  for (const line of lines) {
    try {
      const p = addCard(withOracle(card, faceIndex, line), faceIndex, false), own = Battlefield.effects.filter(e => e.sourceId === p.id);
      const holds = () => { Battlefield._invalidate(); const st = Battlefield.getAllFinalStates(); return own.some(e => !e.asLongAsCondition || e.asLongAsCondition(st.get(p.id), st)); };
      const asks = Battlefield.questionsOf(p.id).length, no = holds();
      for (const q of Battlefield.questionsOf(p.id)) Battlefield.setAdditionalCostPaid(p.id, true, q.slot);
      const yes = holds();
      Battlefield.setTurnPlayer(Battlefield.addPlayer('Sweep Other').id);
      const theirs = holds();
      const bad = !own.length ? '' : !asks ? 'the phase is not asked' : no ? 'it applies with the answer No' : !yes ? 'it does not apply with the answer Yes' : theirs ? "it applies on another player's turn" : '';
      out.push({ ctx: 'static', text: line, rows: [{ k: 'phase', what: line.slice(0, line.indexOf(',')), verdict: bad ? 'nobody' : own.length ? 'ok' : 'inert', hit: bad }] });
    } catch (e) { out.push({ ctx: 'card', text: line, rows: [{ k: 'error', what: 'phase', verdict: 'error', msg: String(e && e.message) }] }); }
  }
  return out;
}
function unfiredFace(card, faceIndex) {
  const face = _resolveCardFace(card, faceIndex), W = _stripReminderText(face.oracle_text || ''), out = [], tl = face.type_line || card.type_line || '';
  if (!W.trim() || /\b(?:Stickers|Saga|Class)\b/.test(tl) || /^(?:LEVEL|STATION|\d+\+ \|)/m.test(W)) return out;
  const isSpell = /\b(?:Instant|Sorcery)\b/.test(tl), lines = W.split('\n');
  const own = (p) => Battlefield.effects.filter(e => e.sourceId === p.id && !INERT_MARKS.some(m => e[m]) && !((e.params || {}).power === 0 && e.params.toughness === 0));
  const say = (e) => [e.layer, e.type, e.scope, JSON.stringify(e.params || {}).slice(0, 200)].join('|');
  const twice = (ctx, text, p) => {
    const seen = new Map();
    for (const e of own(p)) {
      if (e.type !== 'add_ability' || e.disabled || e.asLongAsCondition || e.modalModeIndex !== undefined) continue;
      const k = [e.scope, e.params.ability, e._targetSlot, !!e.selfTarget, !!e._sourceHalf, (/Applies to: [^]*$/.exec(e.desc || '') || [''])[0]].join('|');
      if (seen.has(k)) out.push({ ctx, text, rows: [{ k: 'given twice', what: e.params.ability, verdict: 'differs', hit: `${seen.get(k)} / ${e.desc}` }] });
      seen.set(k, e.desc);
    }
  };
  try {
    // ("Solved — …" is the Case's own condition; the card Koh's ability chooses is chosen on Koh's row, as each activation replaces the last.)
    if (/^Solved \u2014/m.test(W)) return out;
    const waits = (l) => /^[^"\n]*?(?:\{[^}]+\}|\b(?:sacrifice|discard|exile|pay|tap|remove)\b)[^"\n]*?:\s/i.test(l) || (!isSpell && /^(?:[A-Z][\w' ]* \u2014 )?(?:when|whenever|at)\b/i.test(l)) || /^[+\u2212-]?(?:\d+|X):/.test(l);
    let on = false;
    const stay = lines.filter(l => { if (/^\s*\u2022/.test(l)) return !on; on = waits(l); return !on; });
    const p = addCard(withOracle(card, faceIndex, W), faceIndex, isSpell), all = own(p);
    twice('card', W, p);
    if (stay.length < lines.length) {
      const q = addCard(withOracle(card, faceIndex, stay.join('\n')), faceIndex, isSpell), rest = own(q).map(say);
      const extra = all.filter(e => { if ((e.params || {}).chosenExileOnly) return false; const i = rest.indexOf(say(e)); if (i >= 0) rest.splice(i, 1); return i < 0; });
      out.push({ ctx: 'static', text: lines.filter(l => !stay.includes(l)).join(' / '), rows: [{ k: 'unfired', what: 'its abilities taken out', verdict: extra.length ? 'elsewhere' : 'ok', hit: extra.map(say).join('; ') }] });
    }
    if (isSpell) return out;
    const base = addCard(withOracle(card, faceIndex, W), faceIndex, false), st = Battlefield.getAllFinalStates(), abs = (st.get(base.id) || {}).abilities || [];
    for (const [kind, ab] of [...Battlefield.extractTriggeredAbilities(abs).map(a => ['trigger', a]), ...Battlefield.extractActivatedAbilities(abs).map(a => ['activated', a])])
      if (!(ab.isMonstrosity || ab.isCrew || ab.isSaddle || ab.isEquip || ab.isReconfigure || ab.isFortify)) for (const unit of ab.options || [ab.effectText]) {
        const f = kind === 'trigger' ? Battlefield.addTriggeredAbility(base.id, ab.index, unit, ab.fullText, st) : Battlefield.addActivatedAbility(base.id, ab.index, unit, ab.fullText, st);
        if (f) { twice(kind + ' ' + ab.index, unit, f); Battlefield.removePermanent(f.id); }
      }
  } catch (e) { out.push({ ctx: 'card', text: W, rows: [{ k: 'error', what: 'unfired', verdict: 'error', msg: String(e && e.message) }] }); }
  return out;
}

/* Every keyword a sentence gives permanents ("has menace and mobilize X, where X is its power", "have outlast {2}") is given, with the number, cost
   or words that belong to it. The names are Scryfall's catalog as saved with the card file, never the parser's list. */
let _catalogNames = null;
const KW_AMOUNT = /^(?:\s+(?:X, where X is [^,.;]+|X|\d+(?:\u2014.+)?|(?:\{[^}]+\})+|(?:for|with|over|onto|an?) .+)|\u2014.+)?$/i;
function grantedKeywordFace(card, faceIndex) {
  const face = _resolveCardFace(card, faceIndex), W = _stripReminderText(face.oracle_text || ''), out = [], tl = face.type_line || card.type_line || '';
  if (!/\b(?:has|have|gains?|becomes?)\b/i.test(W) || /\bStickers\b/.test(tl)) return out;
  if (!_catalogNames) _catalogNames = JSON.parse(readFile('tests/cards/type-catalogs.json')).catalogs['keyword-abilities'].map(n => n.toLowerCase())
    .filter(n => !/^(?:max speed|protection|hexproof from|enchant)$/.test(n)).sort((a, b) => b.length - a.length);
  const itemOf = (t) => { const k = _catalogNames.find(n => t.toLowerCase().startsWith(n) && KW_AMOUNT.test(t.slice(n.length))); return k ? t : null; };
  // ("Create a … token. It gains haste" is about the token; "When you do" on the card waits for its ability to be fired.)
  const given = (text) => {
    const found = [];
    text = text.replace(/(\bcreates?\b[^.\n]*\btokens?\b[^.\n]*\. )(?:it|they|those)\b[^.\n]*/gi, '$1').replace(/(^|[.\n] ?)When you do,[^.\n]*/g, '$1');
    for (const s of text.replace(/"[^"]*"/g, '\u0001').split(/\n|(?<=[.;])\s+/)) {
      const t = s.replace(/[.;]\s*$/, '').replace(/^(?:[A-Z][\w' ]*\u2014 )?(?:if|as long as|during|while|until|for as long as|when|whenever|at)\b[^,]*, /i, '').replace(/ (?:until|this turn|for as long as|as long as|if|unless)\b.*$/i, '');
      // (A creature that has none of them, and a spell cast later, get nothing.)
      if (/\b(?:doesn't|don't) have\b/i.test(t) || /^When you (?:next cast|spend)\b/i.test(s)) continue;
      if (/\b(?:create|creates|tokens?|copy|copies|emblem|cards?|spells?|loses?|lose|perpetually|conjure|seek|choose|choice|chosen|instead|same is true|as though)\b|\u0001|\/\//i.test(t)) continue;
      // ("becomes a … with base power and toughness 8/8, flying, and first strike", "a 3/3 creature with vigilance and all creature types")
      const as = t.match(/\bbecomes? an? [^".]*? with (?:base power and toughness \d+\/\d+,? (?:and )?)?(?!base\b)([^"]+)$/i);
      if (as) for (const item of as[1].split(/, (?:and )?| and (?!from\b)/)) {
        const w = item.trim(), kw = /^(?:all creature types|protection from .+)$/i.test(w) ? w : itemOf(w);
        if (!kw) break;
        found.push([s, kw]);
      }
      const m = t.match(/^(.*?)\b(?:has|have|gains?) (.+)$/i);
      if (!m || !/\b(?:creatures?|permanents?|lands?|artifacts?|enchantments?|equipment|auras?|vehicles?|planeswalkers?|it|they|[A-Z][a-z]+s?)\b/.test(m[1]) || /\b(?:you|player|opponent|opponents|players|that|who|if|when)$/i.test(m[1].trim())) continue;
      for (const item of m[2].replace(/, where X is /g, '\u0002').split(/, (?:and )?| and /)) {
        const kw = itemOf(item.replace('\u0002', ', where X is ').trim());
        if (!kw) break;
        found.push([s, kw]);
      }
    }
    return found;
  };
  const judge = (ctx, text, perm) => {
    const has = Battlefield.effects.filter(e => e.sourceId === perm.id || e.sourceId === perm.abilitySourceId).map(e => (String((e.params || {}).ability || '') + ((e.params || {}).xCount ? ', where X is the number of ' + e.params.xCount : '')).toLowerCase());
    if (Battlefield.effects.some(e => (e.sourceId === perm.id || e.sourceId === perm.abilitySourceId) && (e.params || {}).gainsAllCreatureTypes)) has.push('all creature types');
    for (const e of Battlefield.effects) if (e.sourceId === perm.id) has.push(...((e.params || {}).addAbilities || []).map(x => String(x).toLowerCase()));
    const bare = (a) => a.toLowerCase().replace(/\bthis (?:card|creature)\b/g, 'it');
    // (Suspend is a card's in exile, CR 702.62a: whatever gives it must reach no permanent - Epochrasite, Jhoira.)
    if (/\bgains? suspend\b/i.test(text)) out.push({ ctx, text, rows: [{ k: 'granted keyword', what: 'suspend, for a card in exile', verdict: has.includes('suspend') ? 'elsewhere' : 'ok', hit: has.includes('suspend') ? 'a permanent is given it' : '' }] });
    // ("Exile a card from your hand and put three refine counters on it. It gains "…"", Uvilda, Alaundo: the same.)
    const inExile = (text.match(/[^\n.]*\bexiles? (?:an?|one|the top) [^."\n]*\bcards?\b[^."\n]*\. (?:It|They|That card|Those cards) (?:gains?|has|have) (?:"[^"]*"|[^."\n]*)/gi) || []).find(s => !/\b(?:target|return|battlefield|token|suspend)\b/i.test(s.split('"')[0]));
    if (inExile) {
      const hit = Battlefield.effects.find(e => e.sourceId === perm.id && e.type === EFFECT_TYPE.ADD_ABILITY);
      out.push({ ctx, text: inExile.trim(), rows: [{ k: 'granted keyword', what: 'an ability, for a card in exile', verdict: hit ? 'elsewhere' : 'ok', hit: hit ? 'a permanent is given it' : '' }] });
    }
    for (const [s, kw] of given(text)) {
      if (kw.toLowerCase() === 'suspend' || (inExile && inExile.includes(s))) continue;
      const ok = has.some(a => bare(a) === bare(kw)), part = !ok && has.find(a => a && kw.toLowerCase().startsWith(a));
      out.push({ ctx, text: s, rows: [{ k: 'granted keyword', what: kw, verdict: ok ? 'ok' : 'nobody', hit: ok ? '' : part ? `only "${part}" is given` : 'no effect gives it' }] });
    }
  };
  witnessBoard = true;
  try {
    if (/\b(?:Instant|Sorcery)\b/.test(tl)) { if (!/\n\s*\u2022/.test(W)) judge('spell', W, addCard(withOracle(card, faceIndex, W), faceIndex, true)); }
    else {
      const base = addCard(withOracle(card, faceIndex, W), faceIndex, false);
      const lines = W.split('\n').filter(l => !/^(?:when|whenever|at)\b|^[^"]*?:|^\W|^Visit|\u2014 (?:when|at|choose)|^LEVEL|^(?:[IVX]+(?:, )?)+ \u2014|^\d/i.test(l));
      judge('static', lines.join('\n'), base);
      const abs = (Battlefield.getAllFinalStates().get(base.id) || {}).abilities || [];
      for (const [kind, ab] of [...Battlefield.extractTriggeredAbilities(abs).map(a => ['trigger', a]), ...Battlefield.extractActivatedAbilities(abs).map(a => ['activated', a])])
        for (const unit of ab.options || [ab.effectText]) if (unit && !/^[^:"]*\bwhen(?:ever)? you cast [^,]*\b(?:instant|sorcery)\b/i.test(ab.fullText || '') && !/\u2022/.test(unit)) fireAbility(base, ab, kind, unit, Battlefield.getAllFinalStates(), null, (c) => judge(kind, unit, c || base));
    }
  } catch (e) { out.push({ ctx: 'card', text: W, rows: [{ k: 'error', what: 'granted keyword', verdict: 'error', msg: String(e && e.message) }] }); }
  finally { witnessBoard = false; }
  return out;
}

function nobodyElseFace(card, faceIndex) {
  const face = _resolveCardFace(card, faceIndex);
  const typeLine = face.type_line || card.type_line || '', W = _stripReminderText(face.oracle_text || '');
  if (!W.trim()) return [];
  const isSpell = /\b(instant|sorcery)\b/i.test(typeLine), out = [];
  const names = (a, b) => a.slice(0, 2 * W_N).map((s, i) => s !== b[i] ? (i < W_N ? 'my ' : 'their ') + W_CARDS[i % W_N][0] : null).filter(Boolean).join(', ');
  const put = (text) => addCard(withOracle(card, faceIndex, text), faceIndex, isSpell);
  witnessBoard = true;
  try {
    const abLines = new Set();
    try {
      for (const a of Battlefield.extractTriggeredAbilities(W.split('\n'))) abLines.add(a.index);
      for (const a of Battlefield.extractActivatedAbilities(W.split('\n'))) abLines.add(a.index);
    } catch (e) { /* classification only */ }
    const own = W.split('\n').filter((_, i) => !abLines.has(i)).join('\n');
    // ("The chosen creature gets +3/+3", Tyrannical Pitlord: choiceFace judges it.)
    if (namesNoGroup(own) && !/\bthe chosen (?:creature|permanent)\b/i.test(own)) {
      const p = put(W);
      const hit = names(boardSig(p.id), boardSig(put('').id));
      if (hit) out.push({ ctx: isSpell ? 'spell' : 'static', text: own || W, rows: [{ k: 'nobody else', what: 'no group named', verdict: 'elsewhere', hit }] });
    }
    if (isSpell) return out;
    const base = put(W), states = Battlefield.getAllFinalStates(), before = boardSig(base.id);
    const abilities = ((states.get(base.id) || {}).abilities || []).concat(otherSideLines(base));
    const jobs = [...Battlefield.extractTriggeredAbilities(abilities).map(a => ['trigger', a]),
      ...Battlefield.extractActivatedAbilities(abilities).filter(a => !(a.isMonstrosity || a.isCrew || a.isSaddle || a.isEquip || a.isReconfigure || a.isFortify)).map(a => ['activated', a])];
    for (const [kind, ab] of jobs) for (const unit of ab.options || [ab.effectText]) {
      if (!unit || !namesNoGroup(unit)) continue;
      let hit = names(fireAbility(base, ab, kind, unit, states, null, () => boardSig(base.id)), before);
      // (Another line of the card may read what this one changes, "Creatures with power less than this creature's power can't block it":
      // Elusive Otter. The ability is judged on a card that has no other.)
      if (hit) { const only = put(ab.fullText), at0 = Battlefield.getAllFinalStates(), b0 = boardSig(only.id); hit = names(fireAbility(only, ab, kind, unit, at0, null, () => boardSig(only.id)), b0); put(W); }
      if (hit) out.push({ ctx: kind, text: unit, rows: [{ k: 'nobody else', what: 'no group named', verdict: 'elsewhere', hit }] });
    }
  } catch (e) { out.push({ ctx: 'card', text: W, rows: [{ k: 'error', what: 'nobody else', verdict: 'error', msg: String(e && e.message) }] }); }
  finally { witnessBoard = false; }
  return out;
}

/* ─── Both halves of one sentence ───
   "Until your next turn, creatures you control get +1/+0 and gain lifelink" (Sorin, Solemn Visitor) gave the lifelink and not the +1/+0: a
   sentence that reaches somebody passed. With +0/+0 written for the number, everyone the sentence reaches must change. */
function halfReached(text, sigOf) {
  const m = /^((?:(?!\b(?:gets?|gains?|have|has)\b)[^."])*?\bgets? )([+-]\d+\/[+-]\d+)(?=(?: until (?:end of turn|your next turn))?,? and (?:gains?|have|has)\b)/i.exec(text);
  if (!m || /^[+-]0\/[+-]0$/.test(m[2]) || /\btarget\b/i.test(m[1])) return null;
  let whole, zero, none;
  try { whole = sigOf(text); zero = sigOf(m[1] + '+0/+0' + text.slice(m[0].length)); none = sigOf('Draw a card.'); } catch (e) { return null; }
  const left = whole.slice(0, 2 * W_N).map((s, i) => s !== none[i] && s === zero[i] ? (i < W_N ? 'my ' : 'their ') + W_CARDS[i % W_N][0] : null).filter(Boolean);
  return left.length ? { k: 'both halves', what: m[2], verdict: 'nobody', hit: 'not ' + left.join(', ') } : null;
}

/* ─── The creatures a trigger names ───
   "Whenever one or more creatures attack one of your opponents, those creatures gain menace" (Frontier Warmonger) once gave it to every
   creature; "Whenever this creature blocks a creature, that creature can't attack …" (Wall of Dust) to itself, and Wall of Frost did
   nothing. No probe above judges "those creatures" or "that creature", as they are no words for a group. Read from the trigger's own words:
   attackers named: some of them attack, on both sides in turn, and only those may change (and, for a plain effect, some must);
   another creature named: nobody changes before it is picked, the card least of all, and something must be there to pick. */
const TN_THOSE = /^(?:until (?:end of turn|your next turn), )?(?:they|those (?:attacking )?creatures|those \w+) (?:each )?(gets?|gain|have|become|lose|can't|don't|attack|block)\b/i;
const TN_THAT = /(?:^|[.,] )(?:the other|that|the blocking) creature (gets?|gains?|has|loses?|becomes?|can't|doesn't)\b/i;
function triggerNamesFace(card, faceIndex) {
  const face = _resolveCardFace(card, faceIndex), typeLine = face.type_line || card.type_line || '', W = _stripReminderText(face.oracle_text || ''), out = [];
  if (/\b(?:instant|sorcery)\b/i.test(typeLine) || !/\b(?:they|those|that creature|the other creature|the blocking creature)\b/i.test(W)) return out;
  const nameOf = (i) => i >= 2 * W_N ? 'the card' : (i < W_N ? 'my ' : 'their ') + W_CARDS[i % W_N][0];
  const put = () => addCard(withOracle(card, faceIndex, W), faceIndex, false);
  witnessBoard = true;
  try {
    let base = put();
    const lines = (Battlefield.getAllFinalStates().get(base.id) || {}).abilities || [], nestedRe = /^until your next turn, (whenever [^,]+, )/i;
    // (Garruk, Curse Breaker's -4 makes such a trigger: "Until your next turn, whenever one or more creatures attack …, those creatures get …".)
    const jobs = Battlefield.extractTriggeredAbilities(lines).map(a => ['trigger', a])
      .concat(Battlefield.extractActivatedAbilities(lines).filter(a => nestedRe.test(a.effectText || '')).map(a => ['activated', a]));
    for (const [kind, ab] of jobs) {
      const full = String(ab.fullText || '').split('\n')[0], nested = kind === 'activated' && nestedRe.exec(ab.effectText);
      const cond = nested ? nested[1] : full.slice(0, Math.max(0, full.length - String(ab.effectText || '').length));
      for (const unit of ab.options || [ab.effectText]) {
        if (!unit || /"/.test(unit)) continue;
        if (/\b(?:one or more|two or more|three or more|exactly \w+)\b[^,]*\battacks?\b|\byou attack with\b/i.test(cond) && TN_THOSE.test(nested ? unit.slice(nested[0].length) : unit)) {
          let some = false, wrong = '';
          for (const side of [0, 1]) {
            base = put();
            Battlefield.setTurnPlayer(Battlefield.players[side].id);
            const on = [];
            witnessIds.forEach((id, i) => { if (i < 2 * W_N && Math.floor(i / W_N) === side && i % 2 === 0 && /creature/i.test(W_CARDS[i % W_N][1] || '') && Battlefield.toggleAttacking(id) !== false) on.push(i); });
            const states = Battlefield.getAllFinalStates(), before = boardSig(base.id), isOn = (i) => i < 2 * W_N && ((states.get(witnessIds[i]) || {}).traits || []).includes('Attacking');
            const hit = fireAbility(base, ab, kind, unit, states, null, () => boardSig(base.id)).map((s, i) => s !== before[i] ? i : -1).filter(i => i >= 0);
            if (hit.some(isOn)) some = true;
            const off = hit.filter(i => !isOn(i));
            if (off.length) wrong = off.map(nameOf).join(', ');
          }
          const plain = /^(?:they|those creatures) (?:each )?(?:get [+-]\d+\/[+-]\d+|gain [\w ]+)(?: and gain [\w ,]+)? until end of turn\.?$/i.test(unit) && /\b(?:one or more creatures|creatures you control)\b/i.test(cond);
          out.push({ ctx: kind, text: full, rows: [{ k: 'attackers named', what: 'those creatures', verdict: wrong ? 'elsewhere' : some ? 'ok' : plain ? 'nobody' : 'inert', hit: wrong || (some ? 'attackers alone' : 'nothing') }] });
        } else if (/\b(?:blocks|blocked by) (?:an? |one or more )?[^,]*\bcreatures?\b|\bcounters? on a creature\b/i.test(cond) && !nested && TN_THAT.test(unit) && !/\btarget\b/i.test(unit)) {
          base = put();
          const states = Battlefield.getAllFinalStates(), before = boardSig(base.id), alone = !/\b(?:this (?:creature|card)|it|he|she)\b/i.test(unit.replace(/\b(?:its (?:controller|untap)|blocks it)\b/gi, ''));
          let picks = 0;
          const after = fireAbility(base, ab, kind, unit, states, null, (ps) => { picks = ps ? Battlefield.effects.filter(e => e.sourceId === ps.id && e.scope === 'targeted' && !e.selfTarget && !e._autoTargetSource).length : 0; return boardSig(base.id); });
          const hit = after.map((s, i) => s !== before[i] && (alone || i < 2 * W_N) ? nameOf(i) : null).filter(Boolean).join(', ');
          const kept = !/regenerated/i.test(unit);
          out.push({ ctx: kind, text: full, rows: [{ k: 'creature named', what: 'that creature', verdict: hit ? 'elsewhere' : picks || !kept ? 'ok' : 'nobody', hit: hit || (picks ? 'only what is picked' : 'nothing to pick') }] });
        }
      }
    }
  } catch (e) { out.push({ ctx: 'card', text: W, rows: [{ k: 'error', what: 'creatures a trigger names', verdict: 'error', msg: String(e && e.message) }] }); }
  finally { witnessBoard = false; if (Battlefield.players[0]) try { Battlefield.setTurnPlayer(Battlefield.players[0].id); } catch (e) { /* the next board is made anew */ } }
  return out;
}

/* ─── The "if" of a trigger ───
   "When this creature enters, if it was kicked, …" (CR 603.4; Goblin Bushwhacker) once worked kicked or not: a condition the site could not
   read was dropped. Read from the trigger's own words, for an ability that changes something: one the site does not judge must be asked,
   and do nothing until it is answered; one it says is not true must become true once the board is set up as its words say (conditionSetup). */
function triggerIfFace(card, faceIndex) {
  const face = _resolveCardFace(card, faceIndex), W = _stripReminderText(face.oracle_text || ''), out = [];
  if (/\b(?:instant|sorcery)\b/i.test(face.type_line || card.type_line || '') || !/^.*\b(?:when|whenever|at)\b[^\n]*, if /im.test(W)) return out;
  const shortName = (card.name || '').split(/,| \/\/ /)[0].trim().toLowerCase();
  const put = () => addCard(withOracle(card, faceIndex, W), faceIndex, false);
  witnessBoard = true;
  try {
    let base = put();
    for (const ab of Battlefield.extractTriggeredAbilities((Battlefield.getAllFinalStates().get(base.id) || {}).abilities || [])) {
      const full = String(ab.fullText || '').split('\n')[0], clause = /^[^"]*?\b(?:when|whenever|at)\b[^"]*?, if ([^"]+?),\s(?!(?:an?|or|and) )/i.exec(full);
      if (!clause || /^if\b/i.test(ab.effectText) === !!ab.options) continue;
      base = put();
      const states = Battlefield.getAllFinalStates(), before = boardSig(base.id), site = triggerIf(base.id, ab.fullText, states);
      let asked = false, sig = before;
      const unit = (ab.options || [ab.effectText])[0], made = fireAbility(base, ab, 'trigger', unit, states, null, (p) => {
        asked = !!(p && p.additionalCostLabel); sig = boardSig(base.id);
        return p ? Battlefield.effects.filter(e => e.sourceId === p.id).length : 0;
      });
      if (!made && !(site && site.holds === false)) continue;
      const row = { k: 'trigger if', what: clause[1], verdict: 'ok', hit: '' };
      if (!site || site.holds === null) {
        if (!asked) Object.assign(row, { verdict: 'unread', hit: 'neither judged nor asked' });
        else if (sig.some((s, i) => s !== before[i])) Object.assign(row, { verdict: 'unread', hit: 'works before it is answered' });
      } else if (site.holds === false) {
        const cond = clause[1].replace(/^defending player/i, 'defending player');
        const su = conditionSetup('This creature gets +1/+1 as long as ' + cond + '.', shortName, card);
        if (!su) row.verdict = 'inert';
        else {
          su.failed = false;
          base = put(); su(base); Battlefield._invalidate();
          const now = triggerIf(base.id, ab.fullText, Battlefield.getAllFinalStates());
          row.condition = su.what.join('; ');
          if (su.failed) row.verdict = 'inert';
          else if (!now || now.holds !== true) Object.assign(row, { verdict: 'nobody', hit: 'still not true' });
        }
      }
      out.push({ ctx: 'trigger', text: full, rows: [row] });
    }
  } catch (e) { out.push({ ctx: 'card', text: W, rows: [{ k: 'error', what: 'the "if" of a trigger', verdict: 'error', msg: String(e && e.message) }] }); }
  finally { witnessBoard = false; extraW = []; }
  return out;
}

/* ─── "A. If …, B instead." ───
   The sentence is one of two: A while the condition is false, B while it is true, never both and never B on another object. Each is written
   out alone (B with A's subject for its "that creature") and the card must leave the board as one of them does: as A or B on the plain
   board, as B once everything asked is answered Yes or the condition is set up. */
function insteadParts(text) {
  // (Sentences across lines: "Target creature gets -1/-1 until end of turn. / Morbid — That creature gets -13/-13 … instead if …".)
  const ss = text.split(/\n|(?<=\.)\s+/).map(s => s.trim()).filter(Boolean);
  for (let k = 1; k < ss.length; k++) {
    const s = ss[k].replace(/^[A-Z][\w']*(?: [\w']+)* — /, ''), prev = ss[k - 1].replace(/^[A-Z][\w']*(?: [\w']+)* — /, '');
    // ("[You may pay {1}{G}.] If you do, A. Otherwise, B." - Spitting Slug: B until the condition holds, then A.)
    const other = !/"/.test(s + prev) && s.match(/^Otherwise, (.+)\.$/i), pm = other && (prev.match(/^If (.+?), (.+)\.$/i) || (x => x && [x[0], x[2], x[1]])(prev.match(/^(.+?) if ([^.]+)\.$/i)));
    if (pm) {
      const V = /^((?:until end of turn, )?.+?) (?=(?:each )?(?:gets?|gains?|has|have|becomes?) )/i, a = pm[2].match(V), b = other[1].match(V);
      if (!a || !b || /^(?:you|its controller|each opponent|that player|put|create|draw)\b/i.test(a[1] + '|' + b[1]) || /\|(?:you|its controller|each opponent|they|that player|put|create|draw)\b/i.test(a[1] + '|' + b[1]) || /\blife\b|\bbecomes (?:day|night)\b/i.test(pm[2] + other[1])) continue;
      const up = (x) => x.charAt(0).toUpperCase() + x.slice(1) + '.', offer = /^you do$/i.test(pm[1]) && k > 1 && /^you may\b/i.test(ss[k - 2]) ? 2 : 1;
      const B = /^(?:that (?:creature|permanent)|it)$/i.test(b[1]) ? a[1] + other[1].slice(b[1].length) : other[1];
      return { cond: pm[1], first: ss[k - 1], A: [...ss.slice(0, k - offer), up(B), ...ss.slice(k + 1)].join('\n'), B: [...ss.slice(0, k - offer), up(pm[2]), ...ss.slice(k + 1)].join('\n') };
    }
    if (!/\binstead\b/i.test(s) || /"|\bwould\b/i.test(s + prev) || /\b(?:if|unless)\b/i.test(prev)) continue;
    const m = s.match(/^If (.+?), (.+)\.$/i), n = !m && s.match(/^(.+?) if ([^.]+)\.$/i);
    if (!m && !n) continue;
    const cond = m ? m[1] : n[2], body = (m ? m[2] : n[1]).replace(/^instead\s+|\s+instead\b/i, '');
    const V = /^((?:until end of turn, )?.+?) (?=(?:each )?(?:gets?|gains?|has|have|becomes?) )/i, a = prev.match(V), b = body.match(V);
    if (!a || !b || /^(?:you|its controller|put|create|draw)\b/i.test(b[1]) || /^(?:you|create)\b/i.test(a[1]) || /\blife\b/i.test(body) || /,/.test(m ? m[1] : '')) continue;
    const pronoun = /^(?:that (?:creature|permanent)|it|those (?:creatures|permanents)|they)$/i.test(b[1]);
    let B = pronoun ? a[1] + body.slice(b[1].length) : body;
    // ("… becomes an artifact creature with base power and toughness 4/3. If …, it has base power and toughness 1/1 instead": the numbers only.)
    const pt = /\bhas base power and toughness (\d+\/\d+)/i.exec(body);
    if (pt && /\bbecomes?\b.*\bbase power and toughness \d+\/\d+/i.test(prev)) B = prev.replace(/\bbase power and toughness \d+\/\d+/i, 'base power and toughness ' + pt[1]).replace(/\.$/, '');
    B = B.charAt(0).toUpperCase() + B.slice(1);
    if (!/\buntil\b/i.test(B) && /\buntil end of turn\b/i.test(prev)) B += ' until end of turn';
    return { cond, first: ss[k - 1], A: [...ss.slice(0, k), ...ss.slice(k + 1)].join('\n'), B: [...ss.slice(0, k - 1), B.replace(/^only (\w)/i, (_, c) => c.toUpperCase()) + '.', ...ss.slice(k + 1)].join('\n') };
  }
  return null;
}
function insteadFace(card, faceIndex) {
  const face = _resolveCardFace(card, faceIndex), W = _stripReminderText(face.oracle_text || ''), out = [];
  if (!/\binstead\b|\bOtherwise,/i.test(W) || /^[•+]/m.test(W)) return out;
  const isSpell = /\b(?:instant|sorcery)\b/i.test(face.type_line || card.type_line || ''), shortName = (card.name || '').split(/,| \/\/ /)[0].trim().toLowerCase();
  witnessBoard = true;
  try {
    const units = [], put = (text) => addCard(withOracle(card, faceIndex, text), faceIndex, isSpell);
    if (isSpell) { put(W); units.push(['spell', W, null]); }   // (The witnesses are on the board from here on.)
    else {
      const base = put(W), abs = (Battlefield.getAllFinalStates().get(base.id) || {}).abilities || [];
      for (const ab of Battlefield.extractTriggeredAbilities(abs)) if (!ab.options) units.push(['trigger', ab.effectText, ab]);
      for (const ab of Battlefield.extractActivatedAbilities(abs)) if (!ab.options) units.push(['activated', ab.effectText, ab]);
    }
    for (const [kind, text, ab] of units) {
      const two = insteadParts(text);
      if (!two) continue;
      let told = false;   // (whether the site judges or asks anything)
      // Every board the text leaves, one per witness its picker offers (or one with no picker).
      const boards = (t, yes, setup) => {
        const read = (c, pick) => {
          const use = (p) => {
            if (!p) return null;
            // (The spell's or ability's own questions, then the pick: "target creature" is the same witness in every wording.)
            if (yes) for (let i = 1; i <= 6; i++) if (p['additionalCostLabel' + (i > 1 ? i : '')]) Battlefield.setAdditionalCostPaid(p.id, true, i);
            Battlefield._invalidate();
            if (t === text) told = told || !!p.additionalCostLabel || Battlefield.effects.some(e => e.sourceId === p.id && e.asLongAsCondition);
            const kindOf = getTargetPickerKind(p.id, Battlefield.getAllFinalStates().get(p.id)).kind;
            if (kindOf === 'none' && pick != null) return null;
            if (pick != null) {
              const ids = ((getTargetCandidates(p.id, { kind: kindOf, slot: 0, slotIndex: 0 }) || {}).candidates || []).map(x => x.id);
              if (!ids.includes(witnessIds[pick])) return null;
              kindOf === 'multi' ? Battlefield.setMultiTarget(p.id, 0, witnessIds[pick]) : kindOf === 'slotted' ? Battlefield.setSlottedTarget(p.id, 0, witnessIds[pick]) : Battlefield.setTarget(p.id, witnessIds[pick]);
              Battlefield._invalidate();
            }
            return JSON.stringify(boardSig(kind === 'spell' ? null : c.id));
          };
          if (kind === 'spell') return use(c);
          return fireAbility(c, ab, kind, t, Battlefield.getAllFinalStates(), null, use);
        };
        const fresh = (pick) => {
          let c;
          if (kind === 'spell' && setup) {
            c = put(t); const sp = c; if (setup.held && pick != null) setup.held(witnessIds[pick]); setup(sp);
            Battlefield.removePermanent(sp.id);
            c = Battlefield.addSpell(withOracle(card, faceIndex, t), { suppressPrompt: true, controller: 'player_0', owner: 'player_0', xValue: X_VALUE });
          } else { c = put(kind === 'spell' ? t : W); if (setup) { if (setup.held && pick != null) setup.held(witnessIds[pick]); setup(c); } }
          Battlefield._invalidate();
          return read(c, pick);
        };
        const list = [];
        if (/\btarget\b/i.test(text)) for (const i of picks) list.push(fresh(i));
        else list.push(fresh(null));
        return list;
      };
      // (Four witnesses of each side; all of them when the condition is about the one picked.)
      const half = witnessIds.length / 2, own = /^(?:it|that (?:creature|permanent))\b/i.test(two.cond);
      const picks = witnessIds.map((_, i) => i).filter(i => own ? i % 2 === 0 || i % half < 12 : i % half < 4);
      const row = { k: 'instead', what: two.cond, verdict: 'ok', hit: '' };
      const judge = (yes, setup) => {
        const U = boards(text, yes, setup), A = boards(two.A, false, setup), B = boards(two.B, false, setup);
        let neither = 0, asA = 0, asB = 0;
        U.forEach((u, i) => {
          if (u == null && A[i] == null) return;
          if (u === A[i] && u === B[i]) return;
          if (u === B[i]) asB++; else if (u === A[i]) asA++; else neither++;
        });
        return { neither, asA, asB };
      };
      const plain = judge(false, null);
      if (plain.neither) Object.assign(row, { verdict: 'unread', hit: 'as neither sentence alone' });
      else if (plain.asB && !told) Object.assign(row, { verdict: 'unread', hit: 'as if the condition held: neither judged nor asked' });
      else if (!plain.asB) {
        let now = judge(true, null);
        if (!now.neither && !now.asB) {
          const su = conditionSetup('This creature gets +1/+1 as long as ' + two.cond + '.', shortName, card);
          if (su) { su.failed = false; now = judge(true, su); row.condition = su.what.join('; '); if (su.failed && !now.asB) now = null; } else now = null;
        }
        if (!now) { if (told) row.verdict = 'inert'; else Object.assign(row, { verdict: 'unread', hit: 'neither judged nor asked' }); }
        else if (now.neither) Object.assign(row, { verdict: 'unread', hit: 'as neither sentence alone, once the condition is true' });
        else if (!now.asB) Object.assign(row, { verdict: 'nobody', hit: 'never replaced' });
      }
      out.push({ ctx: kind, text, rows: [row] });
    }
  } catch (e) { out.push({ ctx: 'card', text: W, rows: [{ k: 'error', what: '"instead"', verdict: 'error', msg: String(e && e.message) }] }); }
  finally { witnessBoard = false; extraW = []; }
  return out;
}

/* ─── A keyword does what its reminder says ───
   A keyword on a line of its own is no sentence to any probe above, so one the site does nothing with passed them all. Its reminder text is
   printed on the card: when that says the card is or is not a creature, or gets, gains or has something, the line must make a difference to
   the card on some board: as it is, on the opponent's turn, with everything asked answered Yes, cast as the smaller card, or with a counter
   of the kind it names; or it gives the card something to fire.
   And what a Case has "Solved —" must make none before that is answered. */
const KEYWORD_SAYS = new RegExp([/\b(?:is also a creature|isn't a creature|is an artifact creature)\b/, /\b(?:it|this [a-z]+|that creature) (?:also )?(?:gains?|gets|becomes an?|has haste)\b/,
  /\bcan't block as long as\b/, /\ba \+1\/\+1 counter or haste\b/, /\bblock it if able\b/, /\badd its power to\b/, /\bdifferent mana cost\b/, /\bchange "target" in its text\b/].map(r => r.source).join('|'), 'i');
// (Overload shows only on a spell whose target gets something: Cyclonic Rift.)
const OVERLOAD_SHOWS = /\btarget\b[^.\n"]*\b(?:gets|gains|becomes|can't|attacks)\b|\bgoad\b/i;
// (Keywords with a button or menu item of their own, which the audit fires.)
const KEYWORD_BUTTONS = /^(?:bestow|crew|equip|fortify|level up|mutate|reconfigure|saddle|station)\b/i;
function keywordFace(card, faceIndex) {
  const face = _resolveCardFace(card, faceIndex), full = face.oracle_text || '', out = [];
  const isSpell = /\b(?:instant|sorcery)\b/i.test(face.type_line || '');
  if (isSpell && !/^(?:Awaken\b|Overload\b(?![^]*\bdealt\b))/m.test(full)) return out;
  const lines = full.split('\n');
  witnessBoard = true;
  try {
    lines.forEach((line, li) => {
      if (isSpell && !(/^Awaken\b/.test(line) || (/^Overload\b/.test(line) && OVERLOAD_SHOWS.test(_stripReminderText(full))))) return;
      const kw = line.match(/^([^("]*?)\s*\(([^)]+)\)\s*$/), solved = /^Solved [\u2014-] /.test(line);
      // ("It gains haste" on a card that has haste anyway, Hell's Thunder: nothing to see.)
      const gains = kw && (kw[2].match(/\bit gains (\w+)\./i) || [])[1];
      if (gains && lines.some((l, i) => i !== li && l.split('(')[0].split(/\s*[,;]\s*/).some(w => w.trim().toLowerCase() === gains.toLowerCase()))) return;
      if (!solved && !(kw && !/[.:]/.test(kw[1]) && !KEYWORD_BUTTONS.test(kw[1]) && !/\{TK\}/.test(kw[1]) && KEYWORD_SAYS.test(kw[2]))) return;
      const kinds = kw ? [...new Set((kw[2].match(/(?<=^|\s)[\w+/-]+ counters?\b/gi) || []).map(m => m.split(' ')[0]).filter(k => !/^(?:more|a|the|that|many|counters?)$/i.test(k)))] : [];
      const without = lines.filter((_, i) => i !== li).join('\n');
      // The board and what the card offers to fire, with and without the line.
      const sig = (text, { yes, theirs, counter, cast }) => {
        const c = addCard(withOracle(card, faceIndex, _stripReminderText(text)), faceIndex, isSpell);
        if (cast && c.formChoices) Battlefield.setChosenForm(c.id, c.formChoices[0].words);
        if (yes) for (let i = 1; i <= 6; i++) if (c['additionalCostLabel' + (i > 1 ? i : '')]) Battlefield.setAdditionalCostPaid(c.id, true, i);
        if (counter) Battlefield.addCounter(c.id, counter, 2);
        // (Awaken's land: the first the site offers in each picker.)
        if (isSpell && yes) {
          const fs = () => Battlefield.getAllFinalStates().get(c.id), first = (o) => ((getTargetCandidates(c.id, o).candidates || [])[0] || {}).id;
          const { kind, slots } = getTargetPickerKind(c.id, fs());
          if (kind === 'slotted') for (let slot = 0; slot < (Array.isArray(slots) ? slots.length : slots); slot++) { const id = first({ kind, slot }); if (id) Battlefield.setSlottedTarget(c.id, slot, id); }
          else if (kind === 'single') { const id = first({ kind }); if (id) Battlefield.setTarget(c.id, id); }
        }
        const were = Battlefield.players.map(p => p.gameState && p.gameState.isYourTurn);
        if (theirs) Battlefield.players.forEach((p, i) => { if (p.gameState) p.gameState.isYourTurn = i === 1; });
        Battlefield._invalidate();
        const st = Battlefield.getAllFinalStates().get(c.id) || {};
        const own = new Set((c.printedAbilities || []).map(a => String(a).trim()));
        const s = JSON.stringify([boardSig(null), st.types, st.subtypes, st.power, st.toughness, st.colors, (st.abilities || []).filter(a => !own.has(String(a).trim())), st.traits,
          isSpell ? 0 : Battlefield.triggersOf(c.id, st.abilities || []).map(t => t.effectText)]);
        if (theirs) { Battlefield.players.forEach((p, i) => { if (p.gameState) p.gameState.isYourTurn = were[i]; }); Battlefield._invalidate(); }
        return s;
      };
      const differs = (how) => sig(full, how) !== sig(without, how);
      const row = { k: 'keyword', what: solved ? 'solved' : kw[1], verdict: 'ok', hit: '' };
      if (solved) {
        const base = addCard(withOracle(card, faceIndex, _stripReminderText(full)), faceIndex, false);
        const abs = ((Battlefield.getAllFinalStates().get(base.id) || {}).abilities || []).some(a => /^Solved\b/i.test(a));
        if (abs || differs({})) Object.assign(row, { verdict: 'elsewhere', hit: 'before it is solved' });
      }
      if (row.verdict === 'ok') {
        const hows = [{}, { theirs: true }, { yes: true }, { cast: true }, ...kinds.flatMap(counter => [{ counter }, { yes: true, counter }])];
        if (!hows.some(differs)) Object.assign(row, { verdict: 'nobody', hit: 'the line changes nothing' });
      }
      out.push({ ctx: 'static', text: line, rows: [row] });
    });
  } catch (e) { out.push({ ctx: 'card', text: full, rows: [{ k: 'error', what: 'a keyword', verdict: 'error', msg: String(e && e.message) }] }); }
  finally { witnessBoard = false; extraW = []; }
  return out;
}

/* ─── An amount follows the board ───
   The sweep types X = 2 wherever the site asks for X, so "where X is your devotion to green" passes every probe above though nobody counted
   anything, and a power of "*" shown as the printed 0 is no change of its own. Here the board is given n more of what the amount's words
   count (AMOUNT_STEPS, read from the words, never asked of the parser): the power, the toughness, the bonus or the number of targets the
   sentence gives must move by n. */
const AMOUNT_STEPS = [
  // "your devotion to green": a permanent of yours with three such symbols in its cost.
  [/\byour devotion to (white|blue|black|red|green)\b(?! and )/i, 3, (m, who) => {
    const c = { white: 'W', blue: 'U', black: 'B', red: 'R', green: 'G' }[m[1].toLowerCase()];
    _stepCard({ name: 'Step Banner', type_line: 'Artifact', mana_cost: `{${c}}{${c}}{${c}}`, cmc: 3, colors: [c] }, who);
  }],
  // The whole amount must be these words, as "the greatest power among other Dragons you control and …" is another.
  [/\bis (?:twice )?the greatest (power|toughness|mana value) among creatures you control(?=$|[.\n]| until )/i, 3, (m, who) => {
    const at = m[1].toLowerCase(), most = Math.max(0, ...[...Battlefield.getAllFinalStates().values()].filter(s => s.controller === 'player_0' && (s.types || []).includes('Creature')).map(s => (at === 'mana value' ? s.manaValue : s[at]) || 0));
    const big = most + 3;
    _stepCard({ name: 'Step Beast', type_line: 'Creature — Goblin Elf Human', mana_cost: `{${at === 'mana value' ? big : 1}}`, cmc: at === 'mana value' ? big : 1, colors: ['R'], power: String(at === 'power' ? big : 1), toughness: String(at === 'toughness' ? big : 1) }, who);
  }],
  [/\bis (?:twice )?(?:the total power of|the number of) creatures you control(?=$|[.\n]| until )/i, 3, (m, who) => {
    for (let i = 0; i < 3; i++) _stepCard({ name: 'Step Beast', type_line: 'Creature — Goblin', mana_cost: '{1}', cmc: 1, colors: ['R'], power: '1', toughness: '1' }, who);
  }],
  [/\bis your life total(?=$|[.\n]| until )/i, 3, (m, who) => { const g = Battlefield.getPlayer(who).gameState; g.currentLife = (g.currentLife || 0) + 3; Battlefield._invalidate(); }],
  [/\bis (?:twice )?the number of cards in your hand(?=$|[.\n]| until )/i, 3, (m, who) => { const g = Battlefield.getPlayer(who).gameState; g.handSize = (g.handSize || 0) + 3; Battlefield._invalidate(); }],
  // "for each artifact you control", "for each +1/+1 counter on other creatures you control" (Gleam of Authority), "the number of +1/+1 counters on
  // lands you control" (Toph, which counted the opponent's until 2026-12-24).
  [/\bfor each (?:other )?(artifact|creature|enchantment|land) you control(?=$|[.\n]| until )/i, 3, (m, who) => {
    for (let i = 0; i < 3; i++) _stepCard(_stepOfType(m[1]), who);
  }],
  [/\b(?:is the number of|equal to the number of|for each) (?:([+-]1\/[+-]1|[a-z]+) )?counters? on (?:other )?(artifact|creature|enchantment|land|permanent)s you control(?=$|[.\n]| until )/i, 3, (m, who) => {
    const c = _stepCard(_stepOfType(m[2]), who);
    for (let i = 0; i < 3; i++) Battlefield.addCounter(c.id, m[1] || 'charge');
  }],
];
/* An amount no board shows (what was paid, revealed, rolled, sacrificed, gained, spent; another card's number): the site has to ask for it. Any
   other "where X is …" names something on the board, so it must be counted. Written from the words alone. */
const AMOUNT_UNSEEN = /\b(?:this way|this turn|result|rolled?|sacrificed|discarded|revealed|milled|exiled|returned|tapped|chosen|spent|paid|gained|lost|excess|speed|kicked|sticker|stored|\{E\}|(?:that|the) (?:card|spell)\b|that (?:artifact|land|enchantment|token|creature)['\u2019]s|the creature['\u2019]s|counters? removed|amassed)\b|\{E\}/i;
const X_SHOWS = /[+-]X\/|\/[+-]X\b|\bX\/X\b|\b(?:up to )?X (?:other )?target (?:[a-z]+ )*?(?:creatures?|lands?|permanents?)\b[^.]*\b(?:gets?|gains?|becomes?|can't|has|have)\b/i;
/* Who has to say what X is: a card without {X} in its cost is asked for no X unless its own text (not an ability to be fired, a quote or a cost)
   uses one the board does not show, and a fired ability whose X shows has it counted or asked for. */
function xFace(card, faceIndex) {
  const face = _resolveCardFace(card, faceIndex), W = _stripReminderText(face.oracle_text || ''), out = [];
  if (!/\bX\b/.test(W.replace(/\{X\}/g, ''))) return out;
  const isSpell = /\b(?:instant|sorcery)\b/i.test(face.type_line || card.type_line || ''), bare = (t) => t.replace(/"[^"]*"/g, '""').replace(/\{X\}/g, '');
  const noTokens = (t) => bare(t).replace(/\bcreates?\b[^.]*/gi, 'creates');
  const amountOf = (t) => (bare(t).match(/\bwhere X is ([^."\n]+)/i) || [])[1];
  const row = (ctx, text, what, bad, hit) => out.push({ ctx, text, rows: [{ k: 'who says X', what, verdict: bad ? 'unread' : 'ok', hit: bad ? hit : '' }] });
  try {
    const c = addCard(withOracle(card, faceIndex, W), faceIndex, isSpell);
    if (!c) return out;
    const own = W.split('\n').filter(l => isSpell || !(/^(?:[^."\n]{0,40}\u2014 ?)?(?:when|whenever|at)\b/i.test(l) || /^[^"]*:\s/.test(l) || /^(?:[IVX]+(?:, )?)+ \u2014/.test(l)));
    const ownX = own.filter(l => /\bX\b/.test(bare(l))), costX = /\{X\}/.test(face.mana_cost || card.mana_cost || '');
    if (!costX) {
      const shows = ownX.filter(l => X_SHOWS.test(noTokens(l))), seen = shows.length && shows.every(l => amountOf(l) && !AMOUNT_UNSEEN.test(amountOf(l)));
      if (c.hasXValue) row('card', ownX[0] || W.split('\n').find(l => /\bX\b/.test(l)), 'the X of the card', !ownX.length || seen, ownX.length ? 'the site asks for X, though the board shows it' : 'the site asks for X as the card is added, though only an ability to be fired, a quote or a cost has one');
      else if (shows.length) row('card', shows[0], 'the X of the card', shows.some(l => !amountOf(l) && !/\bX (?:can't|is)\b/.test(l)), 'X is neither counted nor asked for');
    }
    if (isSpell) return out;
    const states = Battlefield.getAllFinalStates(), abs = (states.get(c.id) || {}).abilities || [];
    for (const [kind, list] of [['trigger', Battlefield.extractTriggeredAbilities(abs)], ['activated', Battlefield.extractActivatedAbilities(abs)]]) {
      for (const ab of list) for (const text of ab.options || [ab.effectText]) {
        if (!X_SHOWS.test(noTokens(text))) continue;
        const said = amountOf(text) || amountOf(ab.fullText || '');
        fireAbility(c, ab, kind, text, states, null, (p) => {
          if (!p) return;
          const left = X_SHOWS.test(noTokens(p.oracleText || '')), read = Battlefield.effects.some(e => e.sourceId === p.id && e.params && (e.params.forEachDesc || e.params.ptFactor || e.params.charBoost || e.params.fromRollResults));
          if (p.hasXValue) row(kind, text, said || 'X', !!said && !AMOUNT_UNSEEN.test(said), 'the site asks for X, though the board shows it');
          else row(kind, text, said || 'X', left && !read, 'X is neither counted nor asked for');
        });
      }
    }
  } catch (e) { out.push({ ctx: 'card', text: W, rows: [{ k: 'error', what: 'who says X', verdict: 'error', msg: String(e && e.message) }] }); }
  return out;
}
const _stepOfType = (t) => ({ name: 'Step ' + t, type_line: { artifact: 'Artifact', enchantment: 'Enchantment', land: 'Land' }[t.toLowerCase()] || 'Creature \u2014 Goblin', mana_cost: '{1}', cmc: 1, colors: [],
  ...(/creature|permanent/i.test(t) ? { power: '1', toughness: '1' } : {}) });
function _stepCard(over, who = 'player_0') {
  Battlefield.activePlayerId = who;   // (whose board it is added to)
  try { return Battlefield.addPermanent({ layout: 'normal', oracle_text: '', color_identity: [], keywords: [], ...over }, { suppressPrompt: true, controller: who, owner: who }); }
  finally { Battlefield.activePlayerId = 'player_0'; }
}
// Words that are no group on the battlefield: cards in other zones, players, spells, a line with its cost (its ability is asked as fired), a
// rule that sets no trait ("creatures with plainswalk can be blocked as though they didn't have plainswalk"), and digital-only words.
const UNREAD_ELSEWHERE = /\bcards?\b(?! named)|^(?:[a-z ]*\b)?(?:players?|spells?)$|\bspells? (?:you cast|that)\b|^[+\u2212-]?\d*x?:|^(?:\{[^}]+\})+[^a-z]|\bas though they didn't\b|\bperpetually\b|\btoken\b|\bthe other controls\b|^an? [a-z ]+ you don't control$|\blife total\b|\bequal to the greatest\b|\byou get an emblem\b|\bcan't attack unless there$|\bhas been chosen$|\bthis way\b|^(?:destroy|exile|return|tap|untap|put|sacrifice|if|whenever) /i;
/* A group or target whose words hold one the site's reader does not know ("creatures with power or toughness 1 or less", "each blocked creature"
   before 2026-12-24): nothing has such a "type", so nobody is reached and nothing says so. The reader says which word it tested
   (_unreadWordHook, never set on the site); here it is asked of each effect the card, or an ability of it as fired, really has. */
function unreadWordFace(card, faceIndex) {
  const face = _resolveCardFace(card, faceIndex), out = [];
  const isSpell = /\b(?:instant|sorcery)\b/i.test(face.type_line || card.type_line || '');
  const heard = new Map(), marker = (e) => e._attachMarker || e._phaseMarker || e._faceMarker || e._tapMarker || e._ringMarker || e._playerRule;
  let ctx = 'card';
  const listen = (read) => { globalThis._unreadWordHook = (w, t) => { if (!heard.has(ctx + '|' + t)) heard.set(ctx + '|' + t, { ctx, w, t }); }; try { read(); } finally { globalThis._unreadWordHook = null; } };
  const ask = (effs, holder) => {
    const st = Battlefield.getAllFinalStates();
    listen(() => {
      for (const e of effs) if (e.appliesTo && e.scope === 'global' && !marker(e)) {
        const ctrl = (Battlefield.getPermById(e.sourceId) || {}).controller || 'player_0';
        for (const [id, s] of st) if (id !== e.sourceId) e.appliesTo(s, e._firedAtStates || st, ctrl, e.sourceId);
      }
      if (!holder) return;
      const kind = getTargetPickerKind(holder.id, st.get(holder.id));
      if (kind.kind === 'single' || kind.kind === 'multi') getTargetCandidates(holder.id, { kind: kind.kind });
      if (kind.kind === 'slotted') for (let s = 0; s < (kind.slots || 0); s++) getTargetCandidates(holder.id, { kind: 'slotted', slot: s });
    });
  };
  try {
    const c = addCard(card, faceIndex, isSpell);
    if (Battlefield.players.length < 2) Battlefield.addPlayer('Two');
    const blank = (name, type, more) => ({ name, type_line: type, oracle_text: '', mana_cost: '{1}', cmc: 1, colors: ['G'], ...more });
    for (const who of ['player_0', 'player_1']) {
      Battlefield.activePlayerId = who;
      for (const k of [blank('Heard Bear', 'Legendary Creature \u2014 Bear', { power: '2', toughness: '2' }), blank('Heard Relic', 'Artifact Creature \u2014 Golem', { power: '1', toughness: '1' }), blank('Heard Field', 'Land \u2014 Forest', { mana_cost: '' }), blank('Heard Seal', 'Enchantment')]) {
        const p = Battlefield.addPermanent(k, { suppressPrompt: true, controller: who, owner: who });
        if (/Bear/.test(p.name)) p.traits = ['Attacking'];
      }
      Battlefield.activePlayerId = 'player_0';
    }
    Battlefield._invalidate();
    ask(ownEffects(c), c);
    if (!isSpell) {
      const st = Battlefield.getAllFinalStates(), abs = (st.get(c.id) || {}).abilities || [];
      for (const [kind, list] of [['trigger', Battlefield.triggersOf ? Battlefield.triggersOf(c.id, abs) : Battlefield.extractTriggeredAbilities(abs)], ['activated', Battlefield.extractActivatedAbilities(abs)]]) {
        for (const ab of list) for (const text of ab.options || [ab.effectText]) {
          if (!text) continue;
          ctx = kind;
          fireAbility(c, ab, kind, text, st, null, (pseudo) => { if (pseudo) ask(ownEffects(pseudo), pseudo); return []; });
        }
      }
    }
    for (const h of heard.values()) if (!UNREAD_ELSEWHERE.test(h.t)) out.push({ ctx: h.ctx, text: h.t, rows: [{ k: 'unread word', what: h.t, verdict: 'unread', hit: `"${h.w}" is no word the reader knows, so nobody is reached` }] });
  } catch (e) { out.push({ ctx: 'card', text: '', rows: [{ k: 'error', what: 'unread word', verdict: 'error', msg: String(e && e.message) }] }); }
  finally { globalThis._unreadWordHook = null; resetBoard(); }
  return out;
}

/* "All artifacts that player controls", "creatures that player controls can't block": one player's group, on a board of three players with the same
   creature, artifact and land each. With each way the site has of saying which player (its player list, its questions one at a time, the target
   picked, the player attacked) only one player's permanents may change, and some way must change somebody's. The words alone say what is judged. */
const THAT_GROUP = (() => {
  const g = String.raw`(?:all|each|every|other|creatures|permanents|lands|artifacts|enchantments|planeswalkers)\b(?:(?!\btarget\b|\battacking a player\b)[^.,;"])*? that (?:player|opponent) controls\b`;
  return new RegExp(String.raw`\b(?:goad|gain control of) ${g}|(?:^|[^\w'])(?<!\bby )${g}(?= (?:(?:with|without) \w+ )?(?:gets?|gains?|has|have|can't|don't|doesn't|becomes?|attacks?|blocks?|phase)\b)`, 'i');
})();
function playerGroupFace(card, faceIndex) {
  const face = _resolveCardFace(card, faceIndex), W = _stripReminderText(face.oracle_text || ''), out = [];
  const saysOf = (t) => t.split(/(?<=\.)\s+|\n/).find(x => THAT_GROUP.test(x) && !/"/.test(x));
  const named = (t) => /\bfor each (?:player|opponent|other player)\b|\b(?:target|chosen|enchanted) (?:player|opponent)\b/i.test(t);
  if (!saysOf(W)) return out;
  const isSpell = /\b(?:instant|sorcery)\b/i.test(face.type_line || card.type_line || '');
  const blank = (name, type, more) => ({ name, type_line: type, oracle_text: '', mana_cost: '{1}', cmc: 1, colors: [], ...more });
  const kinds = [blank('Group Bear', 'Creature \u2014 Bear', { power: '2', toughness: '2' }), blank('Group Twin', 'Creature \u2014 Bear', { power: '2', toughness: '2' }), blank('Group Relic', 'Artifact'), blank('Group Field', 'Land', { mana_cost: '', cmc: 0 })];
  let ids = [];
  const put = (k, who) => { Battlefield.activePlayerId = who; const p = Battlefield.addPermanent(k, { suppressPrompt: true, controller: who, owner: who }); Battlefield.activePlayerId = 'player_0'; return p; };
  try {
    const setUp = () => {
      const c = addCard(card, faceIndex, isSpell), of = new Map();
      while (Battlefield.players.length < 3) Battlefield.addPlayer('Third');
      ids = Battlefield.players.slice(0, 3).map(p => p.id);
      if (isSpell) Battlefield.removePermanent(c.id);
      for (const who of ids) for (const k of kinds) of.set(put(k, who).id, who);
      return { c, of };
    };
    const says = (st) => JSON.stringify([st.controller, st.power, st.toughness, st.types, st.abilities, (st.traits || []).filter(t => !/^(?:Attacking|Blocking)$/.test(t))]);
    const units = [];
    const { c } = setUp();
    if (isSpell) units.push(['spell', W, null]);
    else {
      const abs = (Battlefield.getAllFinalStates().get(c.id) || {}).abilities || [];
      for (const [kind, list] of [['trigger', Battlefield.extractTriggeredAbilities(abs)], ['activated', Battlefield.extractActivatedAbilities(abs)]]) {
        for (const ab of list) if (!ab.options && saysOf(ab.effectText || '')) units.push([kind, ab.effectText, ab]);
      }
    }
    for (const [kind, text, ab] of units) {
      if (named(text)) continue;
      const reached = [];
      // One of the site's ways of saying who: the k-th opponent, by `how`.
      const run = (how, k) => {
        const { c, of } = setUp(), who = ids[k];
        if (kind !== 'spell' && how === 'attacked') { Battlefield.toggleAttacking(c.id); Battlefield.setAttackingPlayer(c.id, who); }
        const st = Battlefield.getAllFinalStates(), was = new Map([...of.keys()].map(id => [id, says(st.get(id))]));
        const z = kind === 'spell' ? Battlefield.addSpell(card, { suppressPrompt: true, controller: ids[0], owner: ids[0], ...(card.card_faces && card.card_faces.length >= 2 ? { faceIndex } : {}) })
          : kind === 'trigger' ? Battlefield.addTriggeredAbility(c.id, ab.index, ab.effectText, ab.fullText, st) : Battlefield.addActivatedAbility(c.id, ab.index, ab.effectText, ab.fullText, st);
        if (!z) return;
        const toggles = [1, 2, 3, 4, 5, 6].filter(n => z['additionalCostLabel' + (n > 1 ? n : '')]);
        if (how === 'asked') { if (!toggles[k - 1]) return; Battlefield.setAdditionalCostPaid(z.id, true, toggles[k - 1]); }
        else for (const n of toggles) Battlefield.setAdditionalCostPaid(z.id, true, n);
        if (how === 'listed') { if (!z._targetsOpponentPlayer && !z._targetsChosenPlayer) return; z._targetsOpponentPlayer ? Battlefield.setTargetOpponent(z.id, who) : Battlefield.setTargetPlayer(z.id, who); }
        let picked = null;
        if (how === 'target') {
          if (getTargetPickerKind(z.id, Battlefield.getAllFinalStates().get(z.id)).kind !== 'single') return;
          const to = (getTargetCandidates(z.id, { kind: 'single' }).candidates || []).find(x => of.get(x.id) === who);
          if (!to) return;
          Battlefield.setTarget(z.id, picked = to.id);
        }
        const now = Battlefield.getAllFinalStates();
        reached.push({ how, who, hit: new Set([...of].filter(([id]) => id !== picked && says(now.get(id)) !== was.get(id)).map(([, w]) => w)) });
      };
      for (const how of ['listed', 'target', 'asked', 'attacked']) { for (const k of [1, 2]) run(how, k); if (reached.some(r => r.how === how && r.hit.size)) break; }
      const wrong = reached.find(r => r.hit.size > 1 || (r.hit.size && !r.hit.has(r.who))), some = reached.some(r => r.hit.size);
      out.push({ ctx: kind, text, rows: [{ k: 'that player', what: saysOf(text).match(THAT_GROUP)[0].trim(), verdict: wrong || !some ? 'unread' : 'ok',
        hit: wrong ? `${wrong.how === 'listed' ? 'with a player picked' : 'with one player meant'} it changes ${wrong.hit.size > 1 ? 'the permanents of several players' : "another player's"}` : some ? '' : 'no way of saying which player reaches anybody' }] });
    }
  } catch (e) { out.push({ ctx: 'card', text: W, rows: [{ k: 'error', what: 'that player', verdict: 'error', msg: String(e && e.message) }] }); }
  finally { resetBoard(); }
  return out;
}
/* What a unit gives on a board, as numbers: every witness's and the card's change of power and toughness, and how many targets it takes. */
function _amountGiven(ids, before, p) {
  const st = Battlefield.getAllFinalStates(), out = [];
  for (const id of ids) {
    const s = st.get(id) || {}, b = (before && before.get(id)) || {};
    out.push((s.power || 0) - (b.power || 0), (s.toughness || 0) - (b.toughness || 0));
  }
  if (p) out.push(getTargetPickerKind(p.id, st.get(p.id)).maxTargets || 0);
  return out;
}
function amountFace(card, faceIndex) {
  const face = _resolveCardFace(card, faceIndex), W = _stripReminderText(face.oracle_text || ''), out = [];
  const said = /(?:\bwhere X is|\b(?:power|toughness|power and toughness) (?:is|are)(?: each)? equal to|\bbecomes? equal to|[+-]\d+\/[+-]\d+(?: until end of turn)?(?= for each\b)) [^."\n]*/i;
  if (!said.test(W) || !AMOUNT_STEPS.some(([re]) => re.test(W))) return out;
  const isSpell = /\b(?:instant|sorcery)\b/i.test(face.type_line || card.type_line || '');
  // Only a sentence whose number shows on the board: a size, a bonus, or how many targets.
  // (Not a number inside a quote, which is a token's or what another permanent gets: Urza's Command.)
  const shows = (q) => { const s = q.replace(/"[^"]*"/g, '""'); return said.test(s) && /[+-]X\/|\/[+-]X|\bX\/X\b|\bup to X\b|\b(?:power|toughness) (?:is|are)(?: each)? equal to|[+-]\d+\/[+-]\d+(?: until end of turn)? for each\b/i.test(s); };
  const put = (step) => {
    const c = addCard(withOracle(card, faceIndex, W), faceIndex, isSpell);
    if (/\bAura\b/.test(face.type_line || '') && !isSpell) Battlefield.setTarget(c.id, witnessIds[0]);
    if (/\bEquipment\b/.test(face.type_line || '')) Battlefield.applyEquipAttachment(c.id, 0, witnessIds[0]);
    if (isSpell) Battlefield.removePermanent(c.id);
    if (step) step();
    if (isSpell) return Battlefield.addSpell(withOracle(card, faceIndex, W), { suppressPrompt: true, controller: 'player_0', owner: 'player_0', xValue: X_VALUE, ...(card.card_faces && card.card_faces.length >= 2 ? { faceIndex } : {}) });
    Battlefield._invalidate();
    return c;
  };
  const pick = (p) => {
    const st = Battlefield.getAllFinalStates().get(p.id), kind = getTargetPickerKind(p.id, st).kind;
    if (kind !== 'single' && kind !== 'multi') return;
    const c = getTargetCandidates(p.id, { kind }).candidates || [];
    const to = c.find(x => witnessIds.includes(x.id) && (x.state.types || []).includes('Creature'));
    if (to) kind === 'single' ? Battlefield.setTarget(p.id, to.id) : Battlefield.setMultiTarget(p.id, 0, to.id);
    Battlefield._invalidate();
  };
  // An X the board shows is not asked for as the card is added.
  for (const line of W.split('\n')) {
    const words = (line.match(said) || [''])[0], stepOf = AMOUNT_STEPS.find(([re]) => re.test(words));
    if (stepOf && /\bX\b/.test(line) && !/\{X\}/.test(line) && Battlefield._faceHasX({ ...face, mana_cost: '', oracle_text: line })) {
      out.push({ ctx: 'card', text: line, rows: [{ k: 'amount', what: words.match(stepOf[0])[0], verdict: 'unread', hit: 'the site asks for X' }] });
    }
  }
  witnessBoard = true;
  try {
    const units = [];
    if (isSpell) { if (shows(W)) units.push(['spell', W, null]); }
    else {
      const base = put(null), abs = (Battlefield.getAllFinalStates().get(base.id) || {}).abilities || [];
      for (const [kind, list] of [['trigger', Battlefield.extractTriggeredAbilities(abs)], ['activated', Battlefield.extractActivatedAbilities(abs)]]) {
        for (const ab of list) if (!ab.options && shows(ab.effectText)) units.push([kind, ab.effectText, ab]);
      }
      const fired = units.map(u => u[2].fullText).join('\n');
      for (const s of W.split(/\n|(?<=\.)\s+/)) if (shows(s) && !/"/.test(s) && !fired.includes(s) && !/^(?:when|whenever|at|if)\b|^[^"]*:/i.test(_stripAbilityWord(s))) units.push(['static', s, null]);
    }
    for (const [kind, text, ab] of units) {
      const words = (text.match(said) || [''])[0], stepOf = AMOUNT_STEPS.find(([re]) => re.test(words));
      if (!stepOf) continue;
      const [re, n, add] = stepOf, m = words.match(re);
      const run = (step) => {
        const c = put(step);
        if (kind === 'static') return _amountGiven([...witnessIds, c.id], null, null);
        if (kind === 'spell') { const b = new Map([...Battlefield.getAllFinalStates()].map(([id, s]) => [id, { power: (Battlefield.getPermById(id) || {}).printedPower, toughness: (Battlefield.getPermById(id) || {}).printedToughness }])); pick(c); return _amountGiven(witnessIds, b, c); }
        const states = Battlefield.getAllFinalStates(), was = new Map([...states].map(([id, s]) => [id, { power: s.power, toughness: s.toughness }]));
        return fireAbility(c, ab, kind, ab.effectText, states, null, (p) => { if (!p) return []; pick(p); return _amountGiven([...witnessIds, c.id], was, p); });
      };
      const without = run(null), withMore = run(() => add(m, 'player_0'));
      const by = (now) => now.map((v, i) => Math.abs(v - (without[i] || 0))), moved = by(withMore);
      // ("+2/+2 for each": twice as much.)
      const each = (text.match(/[+-](\d+)\/[+-](\d+)(?: until end of turn)? for each\b/i) || []).slice(1).map(Number), size = Math.max(1, ...each) * n;
      // The same more on the opponent's side is none of yours, and on the permanent the card is attached to it is not "other".
      const theirs = Math.max(0, ...by(run(() => add(m, 'player_1'))));
      const bearer = /\+1\/\+1 counters? on other\b/i.test(words) && /\b(?:Aura|Equipment)\b/.test(face.type_line || '')
        && Math.max(0, ...by(run(() => { for (let i = 0; i < 3; i++) Battlefield.addCounter(witnessIds[0], '+1/+1'); }))) > 3;
      // (Nothing given either way: nobody to pick, or no such permanent here.)
      const sizes = (l) => l.slice(0, l.length - l.length % 2), none = ![...sizes(without), ...sizes(withMore)].some(Boolean) && !/\bup to X (?:other )?target\b/i.test(text);
      const row = { k: 'amount', what: m[0], verdict: 'ok', hit: '' };
      if (theirs) Object.assign(row, { verdict: 'elsewhere', hit: `it moves by ${theirs} with ${n} more on the opponent's side` });
      else if (bearer) Object.assign(row, { verdict: 'elsewhere', hit: 'it counts the counters of the permanent it is attached to' });
      else if (!moved.includes(size)) Object.assign(row, { verdict: none ? 'inert' : 'unread', hit: `with ${n} more the number stays (moved by ${Math.max(0, ...moved)})` });
      out.push({ ctx: kind, text, rows: [row] });
    }
  } catch (e) { out.push({ ctx: 'card', text: W, rows: [{ k: 'error', what: 'an amount', verdict: 'error', msg: String(e && e.message) }] }); }
  finally { witnessBoard = false; extraW = []; }
  return out;
}

/* ─── Two subjects joined by "and" ───
   "Alandra and Drakes you control each get +X/+X" is "Alandra gets +X/+X" and "Drakes you control get +X/+X": the sentence must leave
   the board as the two written apart do. The probes above judge the group of such a sentence only when its words stand alone, and its
   card only as "nobody": the words lost ("creatures you control" for "Drakes you control") pass both. Read from the text's shape: one
   permanent (the card, "it", what it is attached to), or "you", then "and" and a group, then the verb. */
const J_SELF = "this (?:creature|artifact|enchantment|land|permanent|planeswalker|vehicle|spacecraft|equipment|aura|card)|it|he|she|(?:each )?(?:enchanted|equipped|fortified) \\w+|you";
function joinedParts(text, names) {
  const own = names.filter(n => n && n.length > 2).map(_reEsc).join('|');
  const m = new RegExp("^((?:(?:until|during|as long as|if|for as long as)\\b[^,.\"]*,\\s*)?(?:[A-Z][^{.;:\"—]{0,40}—\\s*)?(?:(?:until|during|as long as|if)\\b[^,.\"]*,\\s*)?)(" + J_SELF + (own ? '|' + own : '') +
    ")((?:, [^.;:\",]*?)*),? and ((?:up to|target)?[^.;:\",]*?)\\s+(each\\s+)?(gets?|gains?|has|have|loses?|becomes?|is|are|can't|attacks?|blocks?|doesn't|don't)\\b(.*)$", 'i').exec(text.replace(/\n/g, ' '));
  if (!m) return null;
  const [, lead, a, mid, b, , verb, rest] = m;
  if (/\btarget\b|\b(?:gets?|gains?|has|have|loses?|becomes?|is|are|you're|can't|attack|deals?)\b/i.test(mid + ' ' + b) || S_VERB.test(mid)) return null;
  const V = verb.toLowerCase(), plural = { gets: 'get', gains: 'gain', has: 'have', loses: 'lose', becomes: 'become', is: 'are', attacks: 'attack', blocks: 'block', "doesn't": "don't" };
  const many = plural[V] || V, one = Object.keys(plural).find(k => plural[k] === many) || V;
  const subs = [a, ...mid.split(/,\s*/).map(x => x.trim()).filter(Boolean), b];
  const single = (s) => /^(?:an?|another|each|every|the|this|that|enchanted|equipped|fortified|it$|he$|she$)\b/i.test(s) || own && new RegExp('^(?:' + own + ')$', 'i').test(s);
  return subs.map(s => /^you$/i.test(s) ? null : _capFirst(lead + s + ' ' + (single(s) ? one : many) + (single(s)
    ? rest.replace(/\btheir\b/g, 'its').split(/("[^"]*")/).map((x, i) => i % 2 ? x : x.replace(/\b(and|or) (get|gain|have|lose|become|attack|block)\b/g,
      (_, w, v) => w + ' ' + Object.keys(plural).find(k => plural[k] === v))).join('')
    : rest))).filter(Boolean);
}
// "This creature and those creatures get …" (Noble Banneret), "this card and that creature each get …" (Gogo): who "that" is stands in another
// sentence, so the part says nothing alone. With nobody picked, the sentence must leave everyone but the card as it was.
const J_PRONOUN = /\band (?:that|those|these) \w+\s+(?:each\s+)?(?:gets?|gains?|has|have|loses?|becomes?|is|are|can't)\b/i;
function joinedFace(card, faceIndex) {
  const face = _resolveCardFace(card, faceIndex), typeLine = face.type_line || card.type_line || '', W = _stripReminderText(face.oracle_text || ''), out = [];
  const isSpell = /\b(instant|sorcery)\b/i.test(typeLine), shortName = (card.name || '').split(/,| \/\/ /)[0].trim(), names = [shortName, face.name || ''];
  if (!/ and /.test(W) || /\bStickers\b/.test(typeLine)) return out;
  const names2 = (a, b) => a.map((s, i) => s !== b[i] ? (i >= 2 * W_N ? 'the card' : (i < W_N ? 'my ' : 'their ') + W_CARDS[i % W_N][0]) : null).filter(Boolean).join(', ');
  const put = (text) => {
    const p = addCard(withOracle(card, faceIndex, text), faceIndex, isSpell);
    if (/\b(?:Equipment|Fortification|Aura)\b/.test(typeLine)) for (const w of Battlefield.permanents.filter(x => x.id !== p.id)) { Battlefield.setTarget(p.id, w.id); if (Battlefield.effects.some(e => e.sourceId === p.id && e.targetId === w.id) || p.targetId === w.id) break; }
    return p;
  };
  const judge = (ctx, st, parts, sigOf, labelsOf) => {
    const pronoun = J_PRONOUN.test(st);
    const cs = conditionSetup(st, shortName.toLowerCase(), card), am = amountSetup(st, shortName.toLowerCase(), card);
    const ask = (p) => { for (const n of [1, 2, 3, 4, 5, 6]) if (p && p['additionalCostLabel' + (n > 1 ? n : '')]) Battlefield.setAdditionalCostPaid(p.id, true, n); };
    let row = null, seen = false;
    for (const [label, su] of [['', null], ['condition set up', cs], ['amount set up', am], ['answered Yes', ask]]) {
      if (label && !su) continue;
      let whole, apart, none;
      try { whole = sigOf(st, su); apart = sigOf(parts.join(ctx === 'static' ? '\n' : ' '), su); none = sigOf('Draw a card.', su); } catch (e) { continue; }
      const d = pronoun ? names2(whole, none).split(', ').filter(x => x && x !== 'the card').join(', ') : names2(whole, apart);
      if (d) { row = { k: 'joined', what: parts.join(' / '), verdict: 'differs', hit: names2(whole, none), apartHit: names2(apart, none), differ: d, condition: label }; break; }
      if (names2(whole, none)) seen = true;
    }
    out.push({ ctx, text: st, rows: [row || { k: 'joined', what: parts.join(' / '), verdict: seen ? 'ok' : 'inert' }] });
  };
  witnessBoard = true;
  try {
    const all = splitSentences(W);
    let base = put(W), states = Battlefield.getAllFinalStates();
    const abLines = new Set(), lines = W.split('\n');
    try { for (const a of Battlefield.extractTriggeredAbilities(lines)) abLines.add(a.index); for (const a of Battlefield.extractActivatedAbilities(lines)) abLines.add(a.index); } catch (e) { /* classification only */ }
    for (const s of all) {
      if (abLines.has(s.line)) continue;
      const at = s.start + Math.max(0, W.slice(s.start, s.end).search(/\S/)), st = W.slice(at, s.end), parts = joinedParts(st, names);
      if (parts) judge(isSpell ? 'spell' : 'static', st, parts, (t, su) => { const p = put(W.slice(0, at) + t + W.slice(s.end)); if (su) su(p); return boardSig(p.id); });
    }
    if (isSpell) return out;
    base = put(W); states = Battlefield.getAllFinalStates();
    const abilities = ((states.get(base.id) || {}).abilities || []).concat(otherSideLines(base));
    const jobs = [...Battlefield.extractTriggeredAbilities(abilities).map(a => ['trigger', a]),
      ...Battlefield.extractActivatedAbilities(abilities).filter(a => !(a.isMonstrosity || a.isCrew || a.isSaddle || a.isEquip || a.isReconfigure || a.isFortify)).map(a => ['activated', a])];
    for (const [kind, ab] of jobs) for (const unit of ab.options || [ab.effectText]) {
      if (!unit) continue;
      for (const s of splitSentences(unit)) {
        const at = s.start + Math.max(0, unit.slice(s.start, s.end).search(/\S/)), st = unit.slice(at, s.end), parts = joinedParts(st, names.concat('this card'));
        if (parts) judge(kind, st, parts, (t, su) => {
          const u = unit.slice(0, at) + t + unit.slice(s.end);
          base = put(W); if (su && su.early) su.early(base);
          return fireAbility(base, withText(ab, unit, u), kind, u, Battlefield.getAllFinalStates(), null, (ps) => { if (su) (su.late || su)(ps); return boardSig(base.id); });
        });
      }
    }
  } catch (e) { out.push({ ctx: 'card', text: W, rows: [{ k: 'error', what: 'joined subjects', verdict: 'error', msg: String(e && e.message) }] }); }
  finally { witnessBoard = false; }
  return out;
}

/* ─── A target the site lets you pick, as a sentence's subject ───
   "Choose up to one target creature you control. Until end of turn, that creature gets +2/+0, gains
   trample if it's red, and gains vigilance if it's white." (Aurelia, Exemplar of Justice), "Put a
   +1/+1 counter on target creature. It gains trample", "Untap up to two target creatures. Each of
   them gets +1/+1", "Target creature gets +3/+3 until end of turn". A sentence of a fired ability
   or a spell whose subject is "target …", or "it / they / that <noun> / those <nouns> / each of
   them / each of those <nouns>" after a target, or "the [chosen] creature you control / you don't
   control / an opponent controls" after a target named by those words (Blizzard Brawl, Tail Swipe:
   judged as a pronoun), after an ability word and a leading "If …, " (read then as a trailing
   condition, condText), the verbs including the requirements "attacks / blocks … if able" and
   "must be blocked", read from the text's shape: a permanent target (not
   a card, spell, player or opponent: the words after "target" up to their first noun), and nothing
   between that target and the sentence brings in another object (create, a token, reveal, search,
   exile, return, copy, cast, sacrifice, destroy, "onto the battlefield"). One permanent target: the
   single or multi picker. Two or more, each of one: slot k is the k-th permanent target of the text
   (as tests/audit.js classifyTargets reads it), a direct subject names its own, a pronoun the one
   target before it (or the one whose words have "that <noun>"'s noun), judged on getTargetPickerKind
   'slotted' with getTargetCandidates { slot: k } when the site has a slot per target, the other slots
   held on a witness each (the last their picker lists; rows "slotted target: …"). A sentence with
   two target subjects ("Target creature you control gets +1/+1 and target creature an opponent
   controls gets -1/-1") is a unit per clause, its baseline the clause's target given +0/+0 in
   place. When the text makes only one of them a subject ("… It deals damage equal to its power to
   target creature you don't control"), that one is judged on whichever picker the site gives. A
   modal spell: each mode's line alone, picked as the Modes pop-up does (one mode: the single or
   multi picker), and, when two modes may be picked, beside another mode whose target is a subject
   (getTargetPickerKind 'modal', getTargetCandidates { modeIndex }, the other mode's target held);
   a fired modal ability: each option the site fires, judged on its own mode line (rows "mode
   target: …"). A plural pronoun ("They", "Those creatures") after two or more targets, every earlier
   one of one, stands for all of them: a witness picked in each of its slots in turn, the others held
   on a witness each, and each pick must change exactly the witnesses its slots hold ("some" when one
   is left as it was; rows "targets together: …"). A plural pronoun after one target of several
   ("up to three other target creatures") among targets of one each acted on once (the verb right
   before them destroys, exiles, taps, untaps, sacrifices, deals damage to or fights: T_ONCE) stands
   for that one, whose noun it fits (Rhino, Terrible Trampler's "They gain trample"): judged on
   whatever picker the site gives it, which must be a multi picker of that many picks or its slot
   ("elsewhere" otherwise: the pronoun went to another target; rows "slotted target: …", the
   site's picker printed). A pronoun that could be either of two targets, a mode of two targets,
   or several targets one of which is "up to N" with two of them subjects are listed "target: not judged". Fired on the witness board as
   the site does it, its picker read, and each
   witness the picker lists (getTargetCandidates, the site's own check on a target) picked in turn:
   the sentence must change that witness and nothing else, against the same unit with the sentence
   replaced by "Draw a card." (by "<subject> gets +0/+0 until end of turn." for a direct subject, a
   slot's or a mode's, so the picker stays; when that loses the slot or mode picker, by the same
   "+0/+0" kept in the sentence's own lead and trailing "if", then, for a predicate kept as a trait,
   by a no-op trait of the same kind, "blocks Sweepnoops … if able" (Boros Battleshaper, whose
   "+0/+0" clause is read as one target with the other; Chandra's Revolution's "That land"): it
   must keep the original's picker kind and slots, and land on each pick alone, or the clause goes
   elsewhere; a baseline whose picker still differs is not judged) with the
   same pick ("elsewhere" otherwise; a plain +N/+N that leaves a
   picked creature as it was is "nobody", and so is a plain keyword list that reaches no pick of a
   side). With no pick it must change nothing, and so must a sentence the site gives no picker at
   all (Savage Punch's "The creature you control gets +2/+2" read as every creature you control).
   Rows "target: yours / theirs / none". A side whose
   picks all stay unchanged under a condition the board does not meet ("for as long as it has an
   awakening counter on it", "if you control a Dwarf") is judged again with it set up
   (conditionSetup, "it" in the condition being the picked witness: setup.held runs on each pick).
   A sentence with a condition per part (conditionParts with its free items, or one condition in all)
   is also checked part by part (row "target parts"): on each pick, and with each part's board
   condition set up in turn, it must leave the board as the sentence written out with only the parts
   whose condition is met, and those without their condition, does ("differs" otherwise): a quality
   of the target ("if it's red") is met by the witnesses that have it (setup.pick).
   Still blind, as nothing on the board can be picked: a revealed card or one put onto the battlefield
   from a library, hand or graveyard (Doors of Durin), a created token, a card returned or exiled
   and returned, a chosen permanent that is no target ("choose a creature you control", "the chosen
   creature"), "each of those creatures" after a group no one picks (counters put on each creature a
   player controls), a pronoun that could stand for either of two targets, a mode of two targets, several
   targets one of which is "up to N", and a sentence of no trait whose baselines all lose its slot
   picker. */
const T_LEAD = /^(?:(?:until (?:end of turn|your next turn|the end of your next turn)|this turn)\s*,\s*)?/i;
// Before the subject: an ability word ("Adamant — ") and a leading condition ("If you control three
// or more snow permanents, "), which is then read as a trailing one (_judgeTargetOnce's condText).
const T_WORD = /^(?:[A-Z][^{\n.;:"“”—]{0,40}—\s*)?/;
const T_IF = /^if\s+([^,.;"]+),\s*/i;
// ("doesn't untap", but not "target creature you don't control": that is still the subject. The
// requirements "attacks / blocks … if able" and "must be blocked" are kept as traits, as "can't" is.)
const T_VERB = "(?:gets?|gains?|ha(?:s|ve)|loses?|becomes?|is|are|can't|doesn't(?! (?:control|own)\\b)|don't(?! (?:control|own)\\b)|attacks?|blocks?|must)\\b";
const T_BACK = new RegExp("^(?:it|they|that (?:creature|permanent|land|artifact|enchantment|planeswalker|token|vehicle)|those (?:creatures|permanents|lands|artifacts|enchantments|tokens)|each of (?:those|them)(?: (?:creatures|permanents|lands|artifacts))?)\\s+(?=" + T_VERB + ")", 'i');
const T_DIRECT = new RegExp("^(?:up to (?:one|two|three|four|five|x|\\d+) |one or two |(?:one|two|three|x|\\d+) )?(?:other )?target [^.,;\"]*?\\s+(?=" + T_VERB + ")", 'i');
// A target named again by its own words, not by "it": "Choose target creature you control and target
// creature you don't control. … the creature you control gets +1/+0" (Blizzard Brawl, Tail Swipe).
const T_CHOSEN = new RegExp("^the (?:chosen )?((?:creature|permanent|artifact|land|enchantment|planeswalker)s? (?:you (?:don't )?control|an opponent controls))\\s+(?=" + T_VERB + ")", 'i');
// The words a target is named by ("creature you control"): after "target", up to the next comma or
// "and / then / or"; "the <words>" names it when those words open the target's and end at a word break.
const _targetPhrase = (tail) => tail.split(/,|\s+(?:and|then|or)\s+/)[0].trim().toLowerCase().replace(/\s+/g, ' ');
const _namesTarget = (want, tail) => { const p = _targetPhrase(tail); return p === want || (p.startsWith(want + ' ') && !/^(?:you|an?|that|target)\b/.test(p.slice(want.length + 1))); };
// A predicate kept as a trait ("can't block this turn", "attacks each combat if able", "doesn't
// untap during …"), and the no-op of the same kind its baseline uses when "+0/+0" would lose the
// slot picker (a trait no witness can show, as no permanent is named Sweepnoop; _readPicks leaves
// it out of the board and checks it reached the pick alone).
const T_TRAIT = /^(?:can't(?! be regenerated)|cannot|do(?:es)?n't untap|(?:attacks?|blocks?)\b[^.]*\bif able\b|must be blocked\b)/i;
const T_NOOP_WORD = 'Sweepnoop';
const _noopPred = (pred, plural) => {
  const dur = (pred.match(/\b(?:this (?:turn|combat)|until (?:end of turn|your next turn))\b/i) || [''])[0];
  return (plural ? 'block ' : 'blocks ') + T_NOOP_WORD + 's' + (dur ? ' ' + dur : '') + ' if able';
};
const _pluralSubject = (subj) => /\beach$/i.test(subj.trim()) || /^(?:up to (?:two|three|four|five|x|\d+)|one or two|two|three|x|\d+|they|those|each of)\b/i.test(subj.trim());
const T_OBJECT = /\b(?:create|creates|token|reveal|reveals|search|exile|exiles|return|returns|cop(?:y|ies)|cast|onto the battlefield|sacrifice|sacrifices|destroy|destroys)\b/i;
const T_COUNT_WORDS = { two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10 };
// A target acted on once, never the subject of what follows: the verb right before "target".
const T_ONCE = /\b(?:destroy|exile|tap|untap|sacrifice|deals? [^.;"]{0,40}?damage(?: [^.;"]{0,40}?)? to|fights?)\s+(?:up to one\s+)?(?:another\s+|other\s+)?$/i;
const T_NOUN = /^(?:creatures?|permanents?|lands?|artifacts?|enchantments?|planeswalkers?|battles?|vehicles?|cards?|spells?|players?|opponents?|abilit(?:y|ies)|tokens?|emblems?)$/i;
const T_NOT_PERMANENT = /^(?:cards?|spells?|players?|opponents?|abilit(?:y|ies)|emblems?)$/i;
const T_PLAIN = new RegExp("^" + S_PLAIN_GRANT + "(?: and " + S_PLAIN_GRANT + ")?(?: until end of turn)?\\.?$", 'i');
// The words after "target" up to their first noun name a permanent (a subtype word counts as one).
function _targetIsPermanent(tail) {
  const words = tail.replace(/[,]/g, ' ').split(/\s+/).filter(Boolean).slice(0, 7);
  for (let i = 0; i < words.length; i++) {
    const w = words[i].replace(/[^\w'\-]/g, '');
    if (T_NOUN.test(w) || (/^[A-Z]/.test(w) && _subtypeOf(w.replace(/s$/, '')))) {
      if (T_NOT_PERMANENT.test(w)) return false;
      const next = (words[i + 1] || '').replace(/[^\w]/g, '');
      return !/^(?:cards?|spells?)$/i.test(next);
    }
  }
  return false;
}
const _listJoin = (a) => a.length < 3 ? a.join(' and ') : a.slice(0, -1).join(', ') + ', and ' + a[a.length - 1];

const T_RADIANCE = /\btarget creature and each other creature that shares a color with it\b/i;
function targetFace(card, faceIndex) {
  const face = _resolveCardFace(card, faceIndex);
  const typeLine = face.type_line || card.type_line || '';
  const isSpell = /\b(?:Instant|Sorcery)\b/.test(typeLine);
  if (/\bStickers\b/.test(typeLine)) return [];
  const W = _stripReminderText(face.oracle_text || '');
  const out = [];
  if (!/\btarget\b|\bonto the battlefield\b/i.test(W)) return out;
  const shortName = (card.name || '').split(/,| \/\/ /)[0].trim().toLowerCase();
  // The sentences of one unit (a fired ability's effect text, or a spell's text) to judge: [{ at, end, t, rest, pick }].
  // scope, when given: { from, to, mi } - only the sentences inside [from, to) are judged, and with mi
  // (a modal spell's mode, picked alone) only the targets there count. pick says which picker holds
  // the sentence's target: { kind: 'plain' } (single or multi), { kind: 'slot', slot, of } (the k-th
  // permanent target of a unit of several, each of one) or { kind: 'mode', mi }.
  const sentencesOf = (unit, scope) => {
    const mask = unit.replace(/"[^"]*"|“[^”]*”/g, (q) => 'Q'.repeat(q.length));
    const from = scope ? scope.from : 0, to = scope ? scope.to : unit.length, mode = scope && scope.mi !== undefined;
    if (/\n\s*•|\bchoose (?:one|two|three|one or more|one or both|any number)(?: or more)?\s*[—-]/i.test(unit.slice(from, to))) return [];
    // The unit's targets, in order (a mode's: those on its own line). Not "the target of", "new targets".
    const tFrom = mode ? from : 0, tTo = mode ? to : unit.length;
    const tg = [...mask.slice(tFrom, tTo).matchAll(/\btarget\b/gi)].map(m => ({ at: tFrom + m.index }))
      .filter(h => !/\b(?:the|a|new|its|that|single) $/i.test(mask.slice(Math.max(0, h.at - 8), h.at)) && !/^ of\b/i.test(mask.slice(h.at + 6, h.at + 10)));
    for (const h of tg) {
      const before = mask.slice(0, h.at).toLowerCase();
      let x;
      h.count = (x = before.match(/\bup to (\w+) (?:other )?$/)) ? (x[1] === 'one' ? 1 : x[1])
        : /\bany number of (?:other )?$/.test(before) ? 'any' : /\beach (?:of )?$/.test(before) ? 'each'
        : (x = before.match(/\b(two|three|four|five|x|\d+) (?:other )?$/)) ? x[1] : 1;
      h.tail = unit.slice(h.at + 6, tTo).split(/[.;:]/)[0];
      h.perm = _targetIsPermanent(h.tail);
    }
    const P = tg.filter(h => h.perm);
    // (A card put onto the battlefield from elsewhere, which the site may offer as a pick of its own:
    // "put it onto the battlefield … It gains haste". Judged only if the site gives it a picker.)
    const put = !mode && !tg.length && mask.match(/\bput [^.;]{0,60}? onto the battlefield\b/i);
    if (!P.length && !put) return [];
    // One permanent target: the single or multi picker (a mode's picker when picked alone). Several,
    // each of one: slot k is the k-th of them (one picker per target, as the audit's classifyTargets
    // reads it). Several of which one is "up to N" or more, or a mode of several: not judged (listed).
    // (When only one of several targets is ever a subject - "It deals damage … to target creature
    // you don't control", "Destroy target artifact." - the site may give it the single picker: a
    // slot marked only, judged on whichever of the two the site shows. Decided after the loop.)
    const slotted = P.length >= 2;
    const pickOf = (k) => mode ? { kind: 'mode', mi: scope.mi } : slotted ? { kind: 'slot', slot: k, of: P.length } : { kind: 'plain' };
    const got = [];
    const keepOf = (subj) => _capFirst(subj.trim()) + ' ' + (_pluralSubject(subj) ? 'get' : 'gets') + ' +0/+0 until end of turn. ';
    for (const s of splitSentences(unit)) {
      // (A mode's first sentence starts at its bullet or cost: read from the mode's own words.)
      if (s.end <= from || s.start >= to) continue;
      const s0 = Math.max(s.start, from), lead = unit.slice(s0, s.end).search(/\S/), at = s0 + Math.max(0, lead);
      const t = unit.slice(at, s.end);
      // (An ability word, then a leading "If …, ", then a duration.)
      const lw = (t.match(T_WORD) || [''])[0], li = t.slice(lw.length).match(T_IF);
      const lif = li ? li[0] : '', ifCond = li ? li[1].trim() : null;
      const lt = lw + lif + (t.slice(lw.length + lif.length).match(T_LEAD) || [''])[0], body = t.slice(lt.length);
      const bAt = at + lt.length;
      // Which target the sentence's subject is: a direct "target …" names the first one inside it; a
      // pronoun one before it (put: the card put onto the battlefield); "the creature you control"
      // the one before it named by those words.
      let k = -1, direct = false, back = false, blind = null, chosen = false, cm, slots = null, plural = false;
      if (put) {
        const tAt = put.index;
        direct = false;
        back = at > tAt && T_BACK.test(body) && !/\b(?:create|token|target)\b/i.test(mask.slice(tAt, at));
      } else if (T_DIRECT.test(body) && !/\btarget\b[\s\S]*\btarget\b/i.test(body.match(T_DIRECT)[0])) {
        // (Not a subject that runs on to a second target: "Target creature you control deals damage
        // … to target creature you don't control" has no verb of T_VERB before "don't".)
        k = P.findIndex(h => h.at >= bAt && h.at < bAt + body.match(T_DIRECT)[0].length + 6);
        direct = k >= 0;
      } else if (T_BACK.test(body)) {
        const prior = P.map((h, i) => [h, i]).filter(([h]) => h.at < at);
        let cand = prior;
        const noun = (body.match(/^(?:that|those|each of those) (\w+)/i) || [])[1];
        if (noun && prior.length > 1) cand = prior.filter(([h]) => new RegExp('\\b' + noun.replace(/s$/i, '') + 's?\\b', 'i').test(h.tail));
        if (cand.length === 1) { k = cand[0][1]; back = !T_OBJECT.test(mask.slice(cand[0][0].at, at)); }
        // A plural pronoun ("They", "Those creatures", "Each of them") after two or more targets,
        // every earlier one of one, stands for all of them (Arm the Cathars' "Those creatures gain
        // vigilance", Plague Spores' "They"): judged on every slot together.
        // (Not in a mode of several targets: listed, as the mode's other sentences are.)
        else if (!mode && cand.length > 1 && cand.length === prior.length && /^(?:they|those|each of)\b/i.test(body)
          && prior.every(([h]) => h.count === 1) && !T_OBJECT.test(mask.slice(cand[0][0].at, at))) { back = true; slots = cand.map(([, i]) => i); }
        // A plural pronoun after one target of several ("up to three other target creatures") and
        // targets of one that are only acted on once ("destroy target artifact or land", "deals 2
        // damage to target creature"): it stands for the plural one, whose noun it fits (Rhino,
        // Terrible Trampler's "They gain trample"). Nothing after that target brings in another object.
        else if (!mode && cand.length > 1 && /^(?:they|those|each of)\b/i.test(body)
          && cand.filter(([h]) => h.count !== 1).length === 1
          && prior.every(([h]) => h.count !== 1 || cand.some(([c]) => c === h))
          && prior.filter(([h]) => h.count === 1).every(([h]) => T_ONCE.test(mask.slice(Math.max(0, h.at - 60), h.at)))
          && !T_OBJECT.test(mask.slice(cand.find(([h]) => h.count !== 1)[0].at, at))) { const pl = cand.find(([h]) => h.count !== 1); k = pl[1]; back = true; plural = true; }
        else if (cand.length > 1 && !T_OBJECT.test(mask.slice(cand[cand.length - 1][0].at, at)))
          blind = 'the pronoun could be target ' + _listJoin(cand.map(([, i]) => String(i + 1))).replace(' and ', ' or ');
      } else if ((cm = body.match(T_CHOSEN))) {
        const want = cm[1].toLowerCase().replace(/\s+/g, ' ');
        const cand = P.map((h, i) => [h, i]).filter(([h]) => h.at < at && _namesTarget(want, h.tail));
        if (cand.length === 1) { k = cand[0][1]; chosen = true; back = !T_OBJECT.test(mask.slice(cand[0][0].at, at)); }
      }
      if (blind) { got.push({ at, end: s.end, t, subj: (body.match(T_BACK) || [''])[0].trim(), blind, pick: { kind: slotted ? 'slot' : mode ? 'mode' : 'plain' } }); continue; }
      // A sentence with two target subjects ("Target creature gets +2/+0 and target creature an
      // opponent controls gets -2/-0", "… attacks or blocks this combat if able and up to one target
      // creature can't attack or block"): one unit per clause whose subject is a target, its baseline
      // the sentence with that clause's target given +0/+0 in place, so every slot stays.
      if (slotted && !put && !back) {
        const bm = body.replace(/"[^"]*"|“[^”]*”/g, (q) => 'Q'.repeat(q.length));
        const cuts = [];
        for (const m of bm.matchAll(/,\s+(?:and\s+|then\s+)?|\s+and\s+/gi)) if (T_DIRECT.test(body.slice(m.index + m[0].length))) cuts.push([m.index, m.index + m[0].length]);
        if (cuts.length) {
          const clauses = [];
          let st = 0;
          for (const [a, b] of cuts) { clauses.push([st, a]); st = b; }
          clauses.push([st, body.length]);
          clauses.forEach((c, j) => {
            const ct = body.slice(c[0], c[1]), cs = (ct.match(T_DIRECT) || [''])[0];
            const ck = P.findIndex(h => h.at >= bAt + c[0] && h.at < bAt + c[0] + cs.length + 6);
            if (!cs || ck < 0 || /\btarget\b[\s\S]*\btarget\b/i.test(cs)) return;
            // (The clause changed in place, its target given +0/+0: the sentence keeps its shape, and a
            // duration or "where X is …" ending the clause stays.)
            const tail = (ct.match(/\s+(?:until end of turn|this turn|until your next turn)(?:,\s*where X is [^.]*)?\.?\s*$|,\s*where X is [^.]*\.?\s*$|\.\s*$/i) || [''])[0];
            const base = _capFirst(lt + body.slice(0, c[0]) + keepOf(cs).replace(/ until end of turn\. $/, '') + tail.replace(/\.?\s*$/, j === clauses.length - 1 ? '.' : '') + body.slice(c[1]));
            // (A trait clause's no-op of the same kind, for when "+0/+0" loses the slots: Boros
            // Battleshaper's "… attacks or blocks this combat if able and up to one target creature
            // gets +0/+0" is read as one target.)
            const pred = ct.slice(cs.length);
            const noopBase = T_TRAIT.test(pred.trim()) ? _capFirst(lt + body.slice(0, c[0]) + cs.trim() + ' ' + _noopPred(pred, _pluralSubject(cs)) + (j === clauses.length - 1 ? '.' : '') + body.slice(c[1])) : null;
            got.push({ at, end: s.end, t, lt, subj: cs.trim(), rest: pred.replace(/\.?\s*$/, '.'), other: null, clause: true, base, noopBase, direct: true, k: ck,
              put: false, pick: pickOf(ck), hedged: !!lif || /\binstead\b/i.test(unit.slice(s.end)) || /\b(?:if|unless|when you do|as long as|you may)\b/i.test(unit.slice(0, at)) });
          });
          continue;
        }
      }
      if (!direct && !back) continue;
      const pick = slots ? { kind: 'slots', slots, of: P.length } : pickOf(Math.max(0, k));
      if (plural) { pick.ofSeveral = true; pick.count = P[k].count; }
      const subj = (body.match(direct ? T_DIRECT : chosen ? T_CHOSEN : T_BACK) || [''])[0];
      let rest = body.slice(subj.length), other = null;
      // (The site keeps no regeneration: "It can't be regenerated" shows on no state.)
      if (/^can't be regenerated\b/i.test(rest.trim())) continue;
      // A second subject in the same sentence ("… and this card gets +X/+0", "… and other creatures
      // you control get +1/+1"): only the target's clause is judged; the other stays in the baseline.
      const rm = rest.replace(/"[^"]*"|“[^”]*”/g, (q) => 'Q'.repeat(q.length));
      const om = rm.match(new RegExp("(,?\\s+and\\s+|,\\s+then\\s+)(?!(?:it|its|they|that \\w+|those \\w+)\\s)((?:[\\w'’\\-+\\/]+\\s+){1,6}?)(?=" + T_VERB + ")", 'i'));
      if (om && !/\b(?:gets?|gains?|ha(?:s|ve)|loses?|becomes?|is|are|can't|and|or)\b/i.test(om[2])) {
        other = rest.slice(om.index + om[1].length);
        rest = rest.slice(0, om.index) + (/\.\s*$/.test(rest) ? '.' : '');
      }
      // The baseline: the sentence gone, but a target named by it still picked, so that what points
      // back to it later ("Goad it", "that creature gets +4/+4 instead") still does: "<the target> gets
      // +0/+0 until end of turn." (a target effect that changes nothing).
      // (A pronoun's target in a unit of several, or a mode's, keeps its picker the same way: "It gets
      // +0/+0 until end of turn.", so no slot or mode picker is lost with the sentence.)
      const keep = direct || pick.kind !== 'plain' ? keepOf(subj) : '';
      const base = (keep + (other ? _capFirst(lt + other) : '')).trim() || 'Draw a card.';
      // (A trait's no-op of the same kind, kept for when "+0/+0" loses the picker: "That land gets
      // +0/+0" after "Tap target land" is no target effect at all, Chandra's Revolution.)
      const noopBase = T_TRAIT.test(rest.trim()) ? (_capFirst(subj.trim()) + ' ' + _noopPred(rest, _pluralSubject(subj)) + '. ' + (other ? _capFirst(lt + other) : '')).trim() : null;
      // (And "+0/+0" kept in the sentence's own frame, its lead and a trailing "if …": "The creature
      // you control gets +0/+0 until end of turn if it's a Knight." is the target, Joust; without
      // the "if" the parser reads "the creature you control" as no target.)
      const tc = _selfCondition(t), trail = tc && tc.kind === 'if' && !ifCond ? ' if ' + tc.cond : '';
      const inPlaceBase = lt || trail ? (_capFirst(lt + subj.trim() + ' ' + (_pluralSubject(subj) ? 'get' : 'gets') + ' +0/+0 until end of turn' + trail + '.') + (other ? ' ' + _capFirst(lt + other) : '')).trim() : null;
      // A leading "If …, " is read as a trailing condition, where the condition readers look for it.
      const condText = ifCond ? _capFirst(lw + t.slice(lw.length + lif.length).replace(/\.?\s*$/, '')) + ' if ' + ifCond + '.' : null;
      // (Something later in the unit may set the sentence aside: "… instead".)
      const later = unit.slice(s.end), before = unit.slice(0, at);
      got.push({ at, end: s.end, t, lt, lt0: lw + lt.slice(lw.length + lif.length), subj: subj.trim(), rest, other, base, inPlaceBase, noopBase, condText, direct, put: !!put, pick, k,
        hedged: !!lif || /\binstead\b/i.test(later) || /\b(?:if|unless|when you do|as long as|you may)\b/i.test(before) });
    }
    if (slotted) {
      const ks = new Set(got.filter(g => !g.blind && g.k >= 0).map(g => g.k));
      for (const g of got) if (!g.blind && g.pick.kind === 'slots') g.pick.slots.forEach(s => ks.add(s));
      for (const g of got) {
        if (g.blind) continue;
        if (ks.size === 1) { if (!mode) g.pick.only = true; }
        else if (mode) g.blind = 'a mode of ' + P.length + ' targets';
        else if (P.some(h => h.count !== 1)) g.blind = 'several targets, one of several picks';
      }
    }
    return got;
  };
  // Jobs: [ctx, unit, fire(u, setup) -> source id] where fire builds a fresh board with the unit's
  // text changed to u, fires or casts it, and returns { src, id } (id: what holds the picker).
  const jobs = [];
  witnessBoard = true;
  try {
    if (isSpell) {
      // A modal spell: each mode's line is a unit of its own, picked alone as the Modes pop-up does
      // (which mode a line is comes from counting the mode lines, as the group probe does).
      const lines = W.split('\n');
      let off = 0;
      const modeAt = [];
      for (const l of lines) {
        const b = l.match(/^\s*(?:•\s*|\+\s*\{[^}]*\}(?:\{[^}]*\})*\s*—\s*|(?:\{P\})+\s*—\s*)/);
        if (b) modeAt.push({ from: off + b[0].length, to: off + l.length, mi: modeAt.length });
        off += l.length + 1;
      }
      const fireSpell = (modes) => (u, setup) => {
        const sp = addCard(withOracle(card, faceIndex, u), faceIndex, true);
        if (modes) _pickModes(sp, modes);
        if (setup) { setup.early(sp); setup.late(sp); }
        return { src: sp.id, id: sp.id };
      };
      if (!modeAt.length) for (const sn of sentencesOf(W)) jobs.push(['spell', W, sn, fireSpell()]);
      else {
        // (The mode lines must be the site's modes, one for one.)
        const sp0 = addCard(withOracle(card, faceIndex, W), faceIndex, true);
        const nModes = (sp0.modalModeTexts || []).length, two = sp0.isModalSpell && (sp0.modalMaxActive ?? 1) >= 2;
        // A mode that names one permanent target: the partner a mode is picked beside.
        // (A mode whose own words make its one target the subject of an effect, read as for any mode;
        // not one whose target is only acted on once: "Put a +1/+1 counter on target creature".)
        const targeted = modeAt.filter(sc => sentencesOf(W, sc).some(sn => !sn.blind));
        for (const sc of modeAt) {
          const sns = sentencesOf(W, sc);
          if (sns.length && nModes !== modeAt.length) { for (const sn of sns) jobs.push(['spell mode ' + (sc.mi + 1), W, Object.assign({}, sn, { blind: 'the site has ' + nModes + ' modes for ' + modeAt.length + ' mode lines' }), null]); continue; }
          for (const sn of sns) jobs.push(['spell mode ' + (sc.mi + 1), W, sn, fireSpell([sc.mi])]);
          const partner = two && targeted.find(o => o.mi !== sc.mi);
          if (partner) for (const sn of sentencesOf(W, sc)) if (!sn.blind) {
            sn.pick = { kind: 'mode', mi: sc.mi, with: partner.mi };
            jobs.push(['spell modes ' + (Math.min(sc.mi, partner.mi) + 1) + '+' + (Math.max(sc.mi, partner.mi) + 1), W, sn, fireSpell([sc.mi, partner.mi])]);
          }
        }
      }
    } else {
      const base0 = addCard(withOracle(card, faceIndex, W), faceIndex, false), st0 = Battlefield.getAllFinalStates().get(base0.id);
      const abilities = ((st0 && st0.abilities) || []).concat(otherSideLines(base0));
      const abs = [
        ...Battlefield.extractTriggeredAbilities(abilities).map(a => ['trigger', a]),
        ...Battlefield.extractActivatedAbilities(abilities)
          .filter(a => !(a.isMonstrosity || a.isCrew || a.isSaddle || a.isEquip || a.isReconfigure || a.isFortify)).map(a => ['activated', a]),
      ];
      for (const [kind, ab] of abs) {
        if (!ab.effectText) continue;
        // A modal ability: the site fires one mode at a time (its option, the preamble's effect
        // with it), so each option is a unit whose own mode line is judged.
        const bullets = ab.options && /\n\s*•/.test(ab.fullText);
        const modeTexts = bullets ? String(ab.fullText).split('\n').slice(1).map(l => l.replace(/^\s*•\s*/, '').trim()) : [];
        const units = bullets ? ab.options.map((o, oi) => [o, oi]) : [[ab.effectText, -1]];
        for (const [unit, oi] of units) {
          if (!unit) continue;
          const own = oi >= 0 && modeTexts[oi] ? unit.indexOf(modeTexts[oi]) : -1;
          if (oi >= 0 && own < 0) continue;
          const sc = oi >= 0 ? { from: own, to: own + modeTexts[oi].length } : null;
          for (const sn of sentencesOf(unit, sc)) jobs.push([oi >= 0 ? kind + ' mode ' + (oi + 1) : kind, unit, sn, (u, setup, read) => {
            const base = addCard(withOracle(card, faceIndex, W), faceIndex, false);
            if (setup) setup.early(base);
            const states = Battlefield.getAllFinalStates();
            return fireAbility(base, withText(ab, unit, u), kind, u, states, null, (pseudo) => {
              if (setup) setup.late(pseudo);
              return read({ src: base.id, id: pseudo ? pseudo.id : null });
            });
          }]);
        }
      }
    }
    for (const [ctx, unit, sn, fire] of jobs) {
      try { out.push(judgeTarget(ctx, unit, sn, fire, shortName, card)); }
      catch (e) { out.push({ ctx, text: sn.t, rows: [{ k: 'error', what: sn.subj, verdict: 'error', msg: String(e && e.message) }] }); }
    }
  } finally { witnessBoard = false; }
  return out;
}

// These modes of a modal spell picked and no other, as the Modes pop-up does (auditModes' pickModes).
function _pickModes(p, modes) {
  if (!p || !p.isModalSpell) return;
  if (p.modalRepeatable) { const c = {}; for (const m of modes) c[m] = (c[m] || 0) + 1; Battlefield.setModalModeCounts(p.id, c); p._unparseableCounts = {}; }
  else { Battlefield.setModalModeSelections(p.id, new Set(modes)); p._unparseableActive = new Set(); }
  Battlefield._invalidate();
}

// Reads the board for no pick and for each pick: { kind, judged, cands, none, at: Map(witness index -> sig) }.
// picks null: every witness the picker lists. held, when given, is run on each pick before it is read.
// pick (sentencesOf): which picker holds the target. A slot's other slots are held on a witness each
// (the last their own picker lists, so seldom the pick itself; chosen when picks is null and kept for the reads after it).
function _readPicks(h, picks, held, ask, pick) {
  // (A source whose power and toughness count the board, Gaea's Liege counting Forests, or change under
  // a condition the board meets, Tide Shaper's "+1/+1 as long as an opponent controls an Island", may
  // change with what the sentence does to a witness: its power and toughness are left out.)
  const PT_TYPES = [EFFECT_TYPE.CDA_PT, EFFECT_TYPE.SET_PT, EFFECT_TYPE.MODIFY_PT];
  const countPT = Battlefield.effects.some(e => e.sourceId === h.src && (e.type === EFFECT_TYPE.CDA_PT || (e.params && (e.params.forEachDesc || e.params.useCountOf))
    || (e.asLongAsCondition && PT_TYPES.includes(e.type))));
  // (A no-op trait of a baseline, T_NOOP_WORD, is left out of the board; noop holds where it was.)
  let noop = [];
  const sig = () => {
    const g = boardSig(h.src);
    if (countPT) { const st = JSON.parse(g[g.length - 1] === 'none' ? 'null' : g[g.length - 1]); if (st) { st[5] = st[6] = null; g[g.length - 1] = JSON.stringify(st); } }
    noop = [];
    g.forEach((x, i) => {
      if (!x.includes(T_NOOP_WORD)) return;
      const st = JSON.parse(x), keep = (a) => (a || []).filter(y => !String(y).includes(T_NOOP_WORD));
      st[4] = keep(st[4]); st[7] = keep(st[7]);
      g[i] = JSON.stringify(st);
      noop.push(i);
    });
    return g;
  };
  // Everything the site asks about the fired ability or spell answered Yes ("When you do", kicked).
  if (ask && h.id) {
    const p = Battlefield.getPermById(h.id);
    for (const n of [1, 2, 3, 4, 5, 6]) if (p && p['additionalCostLabel' + (n > 1 ? n : '')]) Battlefield.setAdditionalCostPaid(h.id, true, n);
    Battlefield._invalidate();
  }
  const res = { kind: 'none', cands: [], none: sig(), at: new Map(), noopAt: new Map() };
  if (!h.id) return res;
  const fs = Battlefield.getAllFinalStates();
  const pk = getTargetPickerKind(h.id, fs.get(h.id));
  res.kind = pk.kind;
  res.slots = pk.slots;
  res.maxTargets = pk.maxTargets;
  const listed = (opts) => { const r = getTargetCandidates(h.id, opts); return ((r && r.candidates) || []).map(c => witnessIds.indexOf(c.id)).filter(i => i >= 0); };
  let opts, set;
  const kind = pick ? pick.kind : 'plain';
  // (A mode picked alone has the single or multi picker, as the Modes pop-up leaves it; picked beside
  // another targeted mode, one picker per mode: 'modal'.)
  if (kind === 'plain' || (kind === 'mode' && pick.with === undefined) || (kind === 'slot' && pick.only && (pk.kind === 'single' || pk.kind === 'multi'))) {
    // (A baseline with no picker, "Draw a card.", is still read pick by pick when each pick has a
    // setup of its own: Sewers of Estark's "If it's attacking" makes each pick attack in turn.)
    // (The one target beside a list of Equipment to attach to it, Battlefield Improvisation: the only slot.)
    const lone = pk.kind === 'slotted' && pk.slots === 1 && pk.many;
    if (pk.kind !== 'single' && pk.kind !== 'multi' && !lone) {
      if (picks && held) for (const i of picks) { held(witnessIds[i]); res.at.set(i, sig()); }
      return res;
    }
    opts = lone ? { kind: 'slotted', slot: 0 } : pk.kind === 'multi' ? { kind: 'multi', slotIndex: 0 } : { kind: 'single' };
    set = (wid) => { if (lone) Battlefield.setSlottedTarget(h.id, 0, wid); else if (pk.kind === 'multi') Battlefield.setMultiTarget(h.id, 0, wid); else Battlefield.setTarget(h.id, wid); };
  } else if (kind === 'slot') {
    if (pk.kind !== 'slotted') return res;
    // (Slot k stands for the k-th target only when the site has a slot for each.)
    if (pk.slots !== pick.of) { res.kind = 'slotted (' + pk.slots + ' slots for ' + pick.of + ' targets)'; return res; }
    opts = { kind: 'slotted', slot: pick.slot };
    set = (wid) => Battlefield.setSlottedTarget(h.id, pick.slot, wid);
    if (!picks) {
      pick.hold = {};
      for (let s = 0; s < pk.slots; s++) if (s !== pick.slot) { const l = listed({ kind: 'slotted', slot: s }); pick.hold[s] = l.length ? l[l.length - 1] : null; }
    }
    for (const [s, i] of Object.entries(pick.hold || {})) if (i !== null) Battlefield.setSlottedTarget(h.id, +s, witnessIds[i]);
    Battlefield._invalidate();
    res.none = sig();
    res.held = pick.hold;
  } else if (kind === 'slots') {
    // A plural pronoun standing for several targets: a witness picked in each of its slots in turn,
    // the others held (its other slots too), each pick keyed slot * T_KEY + witness; pickedOf says
    // which witnesses its slots then hold. With no pick its slots are empty, the rest held.
    if (pk.kind !== 'slotted') return res;
    if (pk.slots !== pick.of) { res.kind = 'slotted (' + pk.slots + ' slots for ' + pick.of + ' targets)'; return res; }
    if (!picks) {
      pick.hold = {};
      // (Each slot on a witness of its own, so a slot the sentence misses shows by its witness.)
      const used = new Set();
      for (let s = 0; s < pk.slots; s++) {
        const l = listed({ kind: 'slotted', slot: s }), free = l.filter(i => !used.has(i));
        pick.hold[s] = free.length ? free[free.length - 1] : l.length ? l[l.length - 1] : null;
        if (pick.hold[s] !== null) used.add(pick.hold[s]);
      }
    }
    const holdAll = (except) => {
      for (const [s, i] of Object.entries(pick.hold || {})) if (+s !== except) Battlefield.setSlottedTarget(h.id, +s, i === null ? null : witnessIds[i]);
    };
    for (const s of pick.slots) Battlefield.setSlottedTarget(h.id, s, null);
    for (const [s, i] of Object.entries(pick.hold || {})) if (!pick.slots.includes(+s) && i !== null) Battlefield.setSlottedTarget(h.id, +s, witnessIds[i]);
    Battlefield._invalidate();
    res.none = sig();
    res.held = pick.hold;
    res.judged = true;
    res.pickedOf = new Map();
    res.cands = [];
    for (const s of pick.slots) for (const i of listed({ kind: 'slotted', slot: s })) res.cands.push(s * T_KEY + i);
    for (const c of picks || res.cands) {
      const s = Math.floor(c / T_KEY), i = c % T_KEY;
      holdAll(s);
      Battlefield.setSlottedTarget(h.id, s, witnessIds[i]);
      Battlefield._invalidate();
      if (held) held(witnessIds[i]);
      res.pickedOf.set(c, [...new Set(pick.slots.map(t => t === s ? i : (pick.hold || {})[t]).filter(x => x !== null && x !== undefined))]);
      res.at.set(c, sig());
      res.noopAt.set(c, noop);
    }
    return res;
  } else if (kind === 'mode') {
    if (pk.kind !== 'modal' || !(pk.modes || []).includes(pick.mi)) { if (pk.kind === 'modal') res.kind = 'modal (mode ' + (pick.mi + 1) + ' has no picker)'; return res; }
    const slotOf = (m) => ((pk.modeMaxTargets || {})[m] || 1) > 1 ? 0 : undefined;
    opts = { kind: 'modal', modeIndex: pick.mi, slotIndex: slotOf(pick.mi) };
    set = (wid) => Battlefield.setModalModeTarget(h.id, pick.mi, wid, slotOf(pick.mi));
    // The other mode's target held on a witness, as a slot's is.
    if (!picks) {
      pick.hold = {};
      for (const m of pk.modes) if (m !== pick.mi) { const l = listed({ kind: 'modal', modeIndex: m, slotIndex: slotOf(m) }); pick.hold[m] = l.length ? l[l.length - 1] : null; }
    }
    for (const [m, i] of Object.entries(pick.hold || {})) if (i !== null) Battlefield.setModalModeTarget(h.id, +m, witnessIds[i], slotOf(+m));
    Battlefield._invalidate();
    res.none = sig();
    res.held = pick.hold;
    res.heldWord = 'mode';
  } else return res;
  res.judged = true;
  res.cands = listed(opts);
  for (const i of picks || res.cands) {
    const wid = witnessIds[i];
    set(wid);
    Battlefield._invalidate();
    if (held) held(wid);
    res.at.set(i, sig());
    res.noopAt.set(i, noop);
  }
  return res;
}

// A target no witness fits ("target attacking Zombie", "target Kavu creature", "target creature with
// a +1/+1 counter on it"): judged again with a witness made from the target's own words added to
// each side (subjectWitness, as for a group subject).
// A slot's target is keyed "slotted target", a mode's "mode target" (a fired modal ability's option,
// or a modal spell's mode picked alone); a sentence sentencesOf could not tie to one picker is listed
// as "target: not judged".
// A plural pronoun standing for every target is keyed "targets together"; its picks are keyed
// slot * T_KEY + witness index (_readPicks), so a witness picked in two slots is two picks.
const T_PICKED = /^(?:(?:slotted |mode )?target|targets together): (?:yours|theirs)$/;
const T_KEY = 1000;
function _targetKey(ctx, sn) { return sn.pick && sn.pick.kind === 'slots' ? 'targets together' : sn.pick && sn.pick.kind === 'slot' ? 'slotted target' : (sn.pick && sn.pick.kind === 'mode') || / mode \d/.test(ctx) ? 'mode target' : 'target'; }
function judgeTarget(ctx, unit, sn, fire, shortName, card) {
  if (sn.blind) return { ctx, text: sn.t, rows: [{ k: 'target: not judged', what: sn.subj, verdict: 'inert', hit: sn.blind }] };
  const got = _judgeTargetOnce(ctx, unit, sn, fire, shortName, card);
  const pr = got.rows.filter(r => T_PICKED.test(r.k));
  if (pr.length !== 2 || !pr.every(r => r.hit === 'no witness of this side listed') || sn.pick.kind === 'slots') return got;
  const S = sn.subj.replace(/^(?:up to \w+ |one or two |\w+ )?(?:other )?target\s+/i, '').replace(/\s+each$/i, '');
  const ps = (S.match(/\b[A-Z][\w'\-]*\b/g) || []).map(w => { const sing = _subtypeOf(w) ? w : _ownSingular(w); const kind = _subtypeOf(sing); return kind ? { kind, sing } : null; }).filter(Boolean);
  const w = subjectWitness(S, ps, subjectState(S));
  const was = extraW;
  extraW = was.concat([w]);
  try {
    const again = _judgeTargetOnce(ctx, unit, sn, fire, shortName, card);
    again.rows.forEach(r => { r.witness = w[0] + ' (' + w[1] + ')'; });
    return again;
  } catch (e) { return got; } finally { extraW = was; }
}

function _judgeTargetOnce(ctx, unit, sn, fire, shortName, card) {
  const WC = W_CARDS.concat(extraW), n = WC.length;
  // (A pick of a plural pronoun is keyed slot * T_KEY + witness: wOf gives the witness.)
  const wOf = (c) => c % T_KEY;
  const nameOf = (c) => { const i = wOf(c); return i >= 2 * n ? 'the card' : (i < n ? 'my ' : 'their ') + WC[i % n][0]; };
  const names = (aff) => aff.map((y, i) => y ? nameOf(i) : null).filter(Boolean).join(', ') || 'nothing';
  const diff = (a, b) => a.map((x, i) => x !== b[i]);
  const isCreature = (i) => /Creature/.test(WC[wOf(i) % n][1]);
  // read(u, picks, setup) -> _readPicks on a board with the sentence replaced by u.
  let curPick = null, ask = false;
  const read = (u, picks, setup) => {
    const text = unit.slice(0, sn.at) + u + unit.slice(sn.end);
    const go = (h) => _readPicks(h, picks, setup && setup.held ? (wid) => { curPick = wid; setup.held(wid); } : null, ask, sn.pick);
    curPick = null;
    if (setup) setup.failed = false;
    const h = fire(text, setup, go);
    return h && h.at ? h : go(h);
  };
  const rows = [];
  const said = (su) => su.what.join('; ').replace(/the permanent it is attached to/g, 'the picked target').replace(/attached to a witness that is/g, 'a picked target that is') + (su.failed ? ' (refused)' : '');
  const boost = /^gets? [+-]?(\d+)\/[+-]?(\d+)\b/i.test(sn.rest) && !/^gets? [+-]?0\/[+-]?0\b/i.test(sn.rest);
  const plain = !/—/.test(sn.t) && !sn.hedged && T_PLAIN.test(sn.rest.trim());
  const K = _targetKey(ctx, sn);
  const what = sn.subj + (sn.pick && sn.pick.kind === 'slots' ? ' (targets ' + _listJoin(sn.pick.slots.map(s => String(s + 1))) + ' of ' + sn.pick.of + ')'
    : sn.pick && sn.pick.kind === 'slot' ? ' (target ' + (sn.pick.slot + 1) + ' of ' + sn.pick.of + ')'
    : sn.pick && sn.pick.kind === 'mode' ? ' (mode ' + (sn.pick.mi + 1) + (sn.pick.with !== undefined ? ' with mode ' + (sn.pick.with + 1) : ' alone') + ')' : '');
  const cp = sn.other || sn.clause ? null : conditionParts(sn.t, true);
  // (A leading "If …, " read as a trailing one: sentencesOf's condText.)
  const ct = sn.condText || sn.t;
  const sc = cp ? null : _selfCondition(ct);
  const conditional = !!(cp || sc || sn.condText) || /\b(?:if|as long as|unless)\b/i.test(sn.rest.replace(/"[^"]*"/g, ''));
  // The baseline: sn.base, or the trait's no-op (sn.noopBase) when sn.base loses the slot or mode
  // picker; chosen on the first reading and kept for the rest.
  let baseText = sn.base, altTried = false, noopUsed = false;
  // The witnesses a pick holds: itself, or for a plural pronoun every slot it stands for.
  const pickedOf = (r, c) => (r.pickedOf && r.pickedOf.get(c)) || [wOf(c)];
  const reach = (setup) => {
    const orig = read(sn.t, null, setup);
    if (!orig.judged) {
      // (With no picker nothing can be picked, so the sentence must change nothing: Savage Punch's
      // "The creature you control gets +2/+2" read as every creature, not the target.)
      if (orig.kind === 'none') {
        const aff0 = diff(orig.none, read(baseText, [], setup).none);
        if (aff0.some(Boolean)) return { orig, rows: [{ k: K + ': none', what, verdict: 'elsewhere', hit: names(aff0), noPicker: true }] };
      }
      return { orig, rows: [{ k: K + ': yours', what, verdict: 'inert', hit: orig.kind === 'none' ? 'no target picker' : orig.kind + ' picker, not judged' }] };
    }
    // (A plural pronoun's target of several picks must have a picker of that many: multi, or its own
    // slot. A single picker, or a multi one of another count, is another target's: "They" went there.)
    if (sn.pick && sn.pick.ofSeveral) {
      const want = /^\d+$/.test(String(sn.pick.count)) ? +sn.pick.count : T_COUNT_WORDS[String(sn.pick.count).toLowerCase()] || null;
      const fits = orig.kind === 'slotted' || (orig.kind === 'multi' && (want ? orig.maxTargets === want : orig.maxTargets > 1));
      if (!fits) return { orig, rows: [{ k: K + ': yours', what, verdict: 'elsewhere', picker: orig.kind === 'multi' ? 'multi, up to ' + orig.maxTargets : orig.kind,
        wrongPicker: 'up to ' + (want || 'several'), hit: 'the site\'s picker is not the one of target ' + (sn.pick.slot + 1) }] };
    }
    let rest = read(baseText, orig.cands, setup);
    // (A baseline that loses the slot or mode picker cannot be read pick by pick: a trait's is then
    // its no-op of the same kind, which must keep the original's picker and reach each pick alone.)
    const same = (r) => r.judged && r.kind === orig.kind && r.slots === orig.slots;
    const picked = sn.pick && sn.pick.kind !== 'plain';
    if (!same(rest) && picked && !altTried) {
      altTried = true;
      const kinds = [rest.kind];
      for (const b of [sn.inPlaceBase, sn.noopBase]) {
        if (!b || b === baseText) continue;
        const r2 = read(b, orig.cands, setup);
        if (same(r2)) { rest = r2; baseText = b; noopUsed = b === sn.noopBase; break; }
        kinds.push(r2.kind);
      }
      if (!same(rest)) return { orig, rows: [{ k: K + ': yours', what, verdict: 'inert', hit: 'the baseline has no such picker (' + kinds.join('; ') + ')' }] };
    }
    if (!same(rest) && picked)
      return { orig, rows: [{ k: K + ': yours', what, verdict: 'inert', hit: 'the baseline has no such picker (' + rest.kind + ')' }] };
    if (noopUsed) {
      const off = orig.cands.find(i => { const at = (rest.noopAt.get(i) || []).slice().sort(), want = pickedOf(orig, i).slice().sort(); return at.join() !== want.join(); });
      if (off !== undefined)
        // (Where the no-op lands is where the site puts this clause's target: off the pick, the clause goes elsewhere too.)
        return { orig, rows: [{ k: K + (wOf(off) < n ? ': yours' : ': theirs'), what, on: nameOf(off), verdict: 'elsewhere', baseline: baseText, noopOff: true, hit: names(Array.from({ length: 2 * n + 1 }, (_, j) => (rest.noopAt.get(off) || []).includes(j))) }] };
    }
    const rs = [];
    const heldOn = orig.held && Object.keys(orig.held).length ? Object.entries(orig.held).map(([s, i]) => (orig.heldWord || 'target') + ' ' + (+s + 1) + ' on ' + (i === null ? 'nothing' : nameOf(i))).join(', ') : null;
    for (const [k, mine] of [[K + ': yours', true], [K + ': theirs', false]]) {
      const picks = orig.cands.filter(i => (wOf(i) < n) === mine);
      const row = { k, what };
      if (heldOn) row.held = heldOn;
      if (baseText !== sn.base) row.baseline = baseText;
      // (One target of several that a plural pronoun stands for: the picker the site gives it.)
      if (sn.pick && sn.pick.ofSeveral) row.picker = orig.kind === 'multi' ? 'multi, up to ' + orig.maxTargets : orig.kind === 'slotted' ? 'slot ' + (sn.pick.slot + 1) + ' of ' + orig.slots : orig.kind;
      if (!picks.length) { rs.push(Object.assign(row, { verdict: 'inert', hit: 'no witness of this side listed' })); continue; }
      let worst = null;
      const rank = { elsewhere: 4, some: 3, nobody: 2, ok: 1, quiet: 0 };
      // (A plural pronoun's pick must change every witness its slots hold: one left as it was, though
      // the sentence changes it when it is the pick, is "some". A witness that already has what is
      // given, changed by no pick, says nothing.)
      const changes = new Set();
      if (orig.pickedOf) for (const i of orig.cands) if (diff(orig.at.get(i), rest.at.get(i) || rest.none)[wOf(i)]) changes.add(wOf(i));
      for (const i of picks) {
        const aff = diff(orig.at.get(i), rest.at.get(i) || rest.none);
        let ps = pickedOf(orig, i);
        // "Target creature and each other creature that shares a color with it" (radiance): the witnesses with a color of the pick's, too.
        if (T_RADIANCE.test(unit)) {
          const cs = WC[wOf(i) % n][2];
          ps = ps.concat(WC.concat(WC).map((w, j) => /Creature/.test(w[1]) && w[2].some(c => cs.includes(c)) && !ps.includes(j) ? j : -1).filter(j => j >= 0));
          for (const j of ps) changes.add(j);
        }
        const missed = ps.filter(j => !aff[j]);
        const v = aff.some((y, j) => y && !ps.includes(j)) ? 'elsewhere'
          : !missed.length ? 'ok'
          : missed.length < ps.length && missed.some(j => changes.has(j)) ? 'some'
          : !aff.some(Boolean) && boost && plain && ps.every(j => isCreature(j)) ? 'nobody'
          : aff.some(Boolean) ? 'ok' : 'quiet';
        if (!worst || rank[v] > rank[worst.v]) worst = { v, i, aff, missed };
      }
      row.on = orig.pickedOf ? 'target ' + (Math.floor(worst.i / T_KEY) + 1) + ' on ' + nameOf(worst.i) : nameOf(worst.i);
      row.hit = names(worst.aff);
      if (worst.v === 'some') row.missed = worst.missed.map(nameOf).join(', ');
      row.verdict = worst.v !== 'quiet' ? worst.v : plain && !conditional ? 'nobody' : 'inert';
      if (setup && setup.failed) row.refused = true;
      rs.push(row);
    }
    // With no pick the sentence changes nothing (said only when a pick reached somebody).
    const aff0 = diff(orig.none, rest.none);
    rs.push(Object.assign({ k: K + ': none', what, hit: names(aff0) }, heldOn ? { held: heldOn } : {}, baseText !== sn.base ? { baseline: baseText } : {}, {
      verdict: aff0.some(Boolean) ? 'elsewhere' : rs.some(r => r.verdict === 'ok' || r.verdict === 'elsewhere') ? 'ok' : 'inert' }));
    return { orig, rows: rs };
  };
  let { rows: rr } = reach(null);
  // Every pick unchanged: judged again with what the site asks answered Yes ("When you do").
  const quiet = (r) => r.verdict === 'inert' && T_PICKED.test(r.k) && r.on;
  if (rr.some(quiet)) {
    ask = true;
    try {
      const again = reach(null).rows;
      rr = rr.map((r, i) => quiet(r) && again[i] && again[i].k === r.k && again[i].verdict !== 'inert' ? Object.assign({}, again[i], { asked: 'everything asked' }) : r);
      if (!rr.some(r => r.asked)) ask = false;
    } catch (e) { ask = false; }
  }
  // Every pick unchanged under a condition the board does not meet: judged again with it set up.
  if (sc && rr.some(r => r.verdict === 'inert' && T_PICKED.test(r.k) && r.on)) {
    const su = conditionSetup(ct, shortName, card, () => curPick);
    if (su && su.boardSteps) {
      try {
        const again = reach(su).rows;
        rr = rr.map((r, i) => r.verdict !== 'inert' || !r.on || !again[i] || again[i].k !== r.k ? r
          : again[i].verdict !== 'inert' ? Object.assign({}, again[i], { condition: said(su) })
          : Object.assign({}, r, { condTried: said(su) }));
      } catch (e) { /* keep the first reading */ }
    }
  }
  // Every pick unchanged and the sentence has an amount: judged again with some of it on the board
  // (amountSetup: counters on the card, permanents of the counted kind, graveyard cards, a count
  // typed in). A +N/+N by an amount that still changes no pick is "nobody".
  const amt = rr.some(quiet) ? amountSetup(sn.t, shortName, null) : null;
  if (amt && amt.what.length) {
    try {
      const again = reach(amt).rows;
      rr = rr.map((r, i) => !quiet(r) || !again[i] || again[i].k !== r.k ? r
        : again[i].verdict !== 'inert' ? Object.assign({}, again[i], { amount: amt.what.join('; ') })
        : /^gets? [+-](?:\d+|X)\/[+-](?:\d+|X)\b/i.test(sn.rest) && !conditional && !sn.hedged && !/—/.test(sn.t)
          ? Object.assign({}, r, { verdict: 'nobody', amount: amt.what.join('; ') }) : Object.assign({}, r, { amountTried: amt.what.join('; ') }));
      // (With no pick, then, as the picks were read.)
      const ni = rr.findIndex(r => r.k === K + ': none');
      if (ni >= 0 && rr[ni].verdict === 'inert' && rr.some(r => r.amount && r.verdict !== 'nobody') && again[ni] && again[ni].k === K + ': none')
        rr[ni] = Object.assign({}, again[ni], { amount: amt.what.join('; ') });
    } catch (e) { /* keep the first reading */ }
  }
  rows.push(...rr);
  // A condition per part, or one for the whole about a quality of the target: the sentence against
  // itself written apart. A part whose condition is a quality of the target ("if it's red") is
  // written with no condition on the picks that have the quality and left out on the others; a
  // part with any other condition is a sentence of its own that keeps it ("If you control an Elf,
  // it gains hexproof until your next turn.", the subject a pronoun once the target is named),
  // and each such condition is set up in turn (conditionSetup, "it" being the pick).
  const parts = cp ? cp.parts : sc ? [{ text: ct, cond: sc.cond, content: null }] : null;
  const setups = parts ? parts.map(p => p.cond ? conditionSetup(p.text, shortName, card, () => curPick) : null) : [];
  if (parts && parts.some(p => p.cond) && (cp || (setups[0] && setups[0].pick))) {
    const lead = cp ? cp.lead : sn.lt, subject = cp ? cp.subject : null;
    if (setups.some((su, j) => parts[j].cond && !su)) {
      rows.push({ k: 'target parts', what: parts.filter(p => p.cond).map(p => p.cond).join('; '), verdict: 'inert', hit: 'condition not read' });
    } else {
      const until = lead ? ' ' + lead.replace(/,\s*$/, '').trim().toLowerCase() : '';
      const writeOut = (met) => {
        if (!cp) return met[0] ? _capFirst(sn.lt0 + _selfCondition(ct).rest.replace(/^until (?:end of turn|your next turn)\s*,\s*/i, '')) : baseText;
        const plainItems = parts.filter((p, j) => met[j] && (!p.cond || setups[j].pick)).map(p => p.content);
        const own = parts.filter((p, j) => p.cond && !setups[j].pick);
        const out = [];
        let named = false;
        if (plainItems.length) { out.push(_capFirst(lead + subject + ' ' + _listJoin(plainItems) + '.')); named = true; }
        else if (sn.direct && own.length) { out.push(baseText.replace(/\s*Draw a card\.\s*$/, '').trim()); named = true; }
        const pron = named && sn.direct ? 'it' : subject.toLowerCase();
        for (const p of own) out.push(cp.kind === 'if' ? 'If ' + p.cond + ', ' + pron + ' ' + p.content + until + '.'
          : _capFirst(pron + ' ' + p.content + until + ' ' + (/^for /i.test(p.text.slice((lead + subject + ' ' + p.content).length).trim()) ? 'for ' : '') + 'as long as ' + p.cond + '.'));
        return out.join(' ').trim() || baseText;
      };
      const tries = [[-1, 'no condition set up']].concat(setups.map((su, j) => su && su.boardSteps ? [j, 'part ' + (j + 1) + ' of ' + parts.length + ': ' + parts[j].cond] : null).filter(Boolean));
      for (const [tj, what] of tries) {
        const su = tj >= 0 ? setups[tj] : null, row = { k: 'target parts', what };
        try {
          const orig = read(sn.t, null, su);
          if (!orig.cands.length) { rows.push(Object.assign(row, { verdict: 'inert', hit: 'no pick' })); continue; }
          // Which qualities each pick has (setup.pick); every other part keeps its condition.
          const byText = new Map();
          for (const i of orig.cands) {
            const met = parts.map((p, j) => !p.cond || !setups[j].pick || setups[j].pick(WC[wOf(i) % n]));
            const t = writeOut(met);
            if (!byText.has(t)) byText.set(t, []);
            byText.get(t).push(i);
          }
          const none = read(baseText, orig.cands, su);
          let bad = null, reached = false;
          for (const [t, picks] of byText) {
            const want = read(t, picks, su);
            for (const i of picks) {
              const got = orig.at.get(i), w = want.at.get(i) || want.none;
              if (diff(got, none.at.get(i) || none.none).some(Boolean)) reached = true;
              const d = diff(got, w);
              if (d.some(Boolean) && !bad) bad = { i, d, t, aff: diff(got, none.at.get(i) || none.none), wantAff: diff(w, none.at.get(i) || none.none) };
            }
          }
          if (bad) Object.assign(row, { verdict: 'differs', on: nameOf(bad.i), hit: names(bad.aff), apartHit: names(bad.wantAff), differ: names(bad.d), tried: bad.t });
          else Object.assign(row, { verdict: reached ? 'ok' : 'inert', hit: reached ? 'as written apart' : 'nothing' });
          if (su) row.condition = said(su);
        } catch (e) { Object.assign(row, { verdict: 'error', msg: String(e && e.message) }); }
        rows.push(row);
      }
    }
  }
  return { ctx: ctx === 'spell' ? 'spell' : ctx, text: sn.t, rows };
}

/* ─── Count probe (python3 tests/sweep.py --counts) ───
   Every "for each …" / "the number of …" count the parser hands to _computeForEachCount
   (params.forEachDesc, params.useCountOf) and every "where X is the number of …" of a fired
   ability (counted as it is fired) is read on a board where the count should not be 0: the
   witness board on both sides, with what the count's own words ask for set up (amountSetup:
   counters, graveyard cards, subtypes the board lacks, a commander cast, Gear attached), plus
   cards in every hand, poison and experience counters, unequal life totals, cards in exile
   (exiled with the card too), and, when the words ask, combat (my creatures attacking, theirs
   blocking) and tapped permanents. The count is read with the card, its first creature
   witness and its attacking witness as "it", and the greatest is kept. null means no reader:
   unless the site asks for the number (byHandCount, userAdjustable, isChosenAmount), it is
   counted as 0 without a word. 0 on this board is either an honest 0 or a wrong reader. */
const COUNT_FLAGS = ['isGraveyardCount', 'isExileCount', 'isGreatestMV', 'isManaValueSum', 'byHandCount', 'userAdjustable',
  'isChosenAmount', 'carrierCount', 'besideGraveyardCount'];
const WHERE_X_RE = /,?\s*where\s+X\s+is\s+the\s+number\s+of\s+([^.;\n]+)/i;

function countUnitsOf(effs, ctx, ab, opt) {
  const out = [];
  for (const e of effs) {
    const p = e.params || {};
    for (const key of ['forEachDesc', 'useCountOf']) {
      if (typeof p[key] !== 'string' || !p[key].trim()) continue;
      const flags = COUNT_FLAGS.filter(f => p[f]);
      out.push({ ctx, key, desc: p[key], type: e.type, flags, ab, opt });
    }
  }
  return out;
}

// What a count's own words name that the witness board lacks, put on each side (and, for a
// graveyard count, in each graveyard), read from the words and never from the parser:
// "named <name>" (the card itself when it is its own name), "<type / subtype> card(s) in …
// graveyard(s)", "card with <keyword>", "<colour> mana symbols", "snow lands", "that shares a
// creature type with it" (a second Goblin beside the first witness), "you control but don't own".
function countKindSetup(perm, desc, ownCard) {
  const d = desc.toLowerCase(), sides = Battlefield.players.map(pl => pl.id);
  const typeWords = (d.match(/\b(?:creature|artifact|enchantment|land|planeswalker|instant|sorcery|battle)s?\b/g) || []).map(w => w.replace(/s$/, ''));
  const cap = (w) => w[0].toUpperCase() + w.slice(1);
  const subs = [];
  for (const m of desc.matchAll(/[A-Z][A-Za-z'\-]*/g)) {
    for (const s of [m[0], _ownSingular(m[0])]) if (_subtypeOf(s) || (TypeCatalog.spellTypes && TypeCatalog.spellTypes.has(s))) { subs.push(s); break; }
  }
  const named = (desc.match(/\bnamed\s+(.+?)(?=\s+(?:you control|in (?:your|all|each|a)\b|on the battlefield|that|your opponents)|$)/) || [])[1];
  const make = (name, side, inGrave) => {
    if (named && ownCard && named === (ownCard.name || '').split(' // ')[0]) return JSON.parse(JSON.stringify(ownCard));
    let types = typeWords.length ? typeWords.map(cap) : [];
    const sub = subs.find(s => s !== named);
    const kind = sub && (_subtypeOf(sub) || 'spellTypes');
    if (sub && !types.length) types = [{ creatureTypes: 'Creature', landTypes: 'Land', artifactTypes: 'Artifact', enchantmentTypes: 'Enchantment', spellTypes: 'Sorcery' }[kind]];
    if (!types.length) types = [inGrave ? 'Sorcery' : 'Creature'];
    const snow = /(?<!non)\bsnow\b/.test(d) ? 'Snow ' : '';
    const kw = (d.match(/\bwith (cycling|flashback|flying|trample|haste)\b/) || [])[1];
    const black = /\bblack mana symbols?\b/.test(d);
    const c = { name, layout: 'normal', type_line: snow + types.join(' ') + (sub ? ' — ' + sub : ''), oracle_text: kw ? cap(kw) + (kw === 'cycling' || kw === 'flashback' ? ' {2}' : '') : '',
      mana_cost: types.includes('Land') ? '' : black ? '{1}{B}{B}' : '{2}', cmc: types.includes('Land') ? 0 : 3, colors: black ? ['B'] : [], color_identity: black ? ['B'] : [], keywords: kw ? [cap(kw)] : [] };
    if (types.includes('Creature')) { c.power = '2'; c.toughness = '2'; }
    return c;
  };
  const wantGrave = /\bgraveyards?\b/.test(d) && (named || subs.length || /\b(?:sorcery|instant|enchantment|artifact|creature|land)\s+cards?\b|\bcards? with\b|\bmana symbols?\b/.test(d));
  if (wantGrave) {
    for (const side of sides) for (let i = 0; i < 2; i++) Battlefield.addToGraveyard(side, make(named || 'Count Card ' + i, side, true));
    for (const p of Battlefield.permanents) if (p._firedAtGraveyards) p._firedAtGraveyards = _snapshotGraveyards();
  }
  const onBoard = !/\bgraveyards?\b|\bexile\b/.test(d);
  const was = Battlefield.activePlayerId;
  if (onBoard && (named || /(?<!non)\bsnow\b/.test(d))) {
    for (const side of sides) {
      Battlefield.activePlayerId = side;
      for (let i = 0; i < 2; i++) Battlefield.addPermanent(make(named || 'Count Snow ' + i, side, false), { suppressPrompt: true, controller: side, owner: side });
    }
  }
  // "Officer token you control", "Blood token defending player controls": tokens of that subtype.
  const tokSub = onBoard && /\btokens?\b/.test(d) && subs[0];
  if (tokSub) {
    const kind = _subtypeOf(tokSub);
    const type = { creatureTypes: 'Creature', landTypes: 'Land', artifactTypes: 'Artifact', enchantmentTypes: 'Enchantment' }[kind];
    if (type) for (const side of sides) {
      Battlefield.activePlayerId = side;
      Battlefield.addPermanent(witnessCard(['Count ' + tokSub + ' Token', 'Token ' + type + ' — ' + tokSub, [], ''], side), { suppressPrompt: true, controller: side, owner: side, isToken: true });
    }
  }
  if (/\bshares? a creature type with\b/.test(d)) {
    for (const side of sides) {
      Battlefield.activePlayerId = side;
      Battlefield.addPermanent(witnessCard(['Kin Goblin', 'Creature — Goblin', ['R'], ''], side), { suppressPrompt: true, controller: side, owner: side });
    }
  }
  if (/\byou control but don'?t own\b/.test(d) && sides.length > 1) {
    // (addPermanent makes the active player the owner: the card is the other player's, put onto
    // the battlefield under yours, CR 110.2a.)
    Battlefield.activePlayerId = sides[1];
    const borrowed = Battlefield.addPermanent(make('Borrowed ' + (typeWords[0] || 'permanent'), sides[0], false), { suppressPrompt: true });
    borrowed._enteredUnderControlOf = sides[0];
  }
  Battlefield.activePlayerId = was;
  Battlefield._invalidate();
}

function richCountBoard(perm, desc, ownCard) {
  const pls = Battlefield.players;
  pls.forEach((pl, i) => {
    if (!pl.gameState) return;
    Object.assign(pl.gameState, { handSize: 3 + i, poisonCounters: 2, experienceCounters: 2, currentLife: 15 + 10 * i });
  });
  Battlefield.setTurnPlayer('player_0');
  const exiled = [AMOUNT_GRAVEYARD[0], AMOUNT_GRAVEYARD[1]];
  for (const pl of pls) for (const gc of exiled) Battlefield.addToExile(JSON.parse(JSON.stringify(gc)), { owner: pl.id, exiledWithId: perm.id });
  const d = desc.toLowerCase();
  // Counters of the kind the words name, on every permanent ("+1/+1 counters on creatures you control").
  const cm = d.match(/(?:^|\s)([+-]\d+\/[+-]\d+|[a-z]+)\s+counters?\b/);
  if (cm && !/^(?:experience|poison|energy|of|the|a|an|each|more)$/.test(cm[1])) {
    for (const id of witnessIds) Battlefield.addCounter(id, cm[1], 1);
    Battlefield.addCounter(perm.id, cm[1], 2);
  }
  // Auras and Equipment attached to each side's first creature ("Aura you control that's attached
  // to a creature", "equipped creature you control").
  if (/\battached\b|\bequipped\b|\benchanted\b|\bauras?\b/.test(d)) {
    const half = witnessIds.length / 2;
    [0, 1].forEach((side) => {
      const ids = witnessIds.slice(side * half, (side + 1) * half), ctrl = pls[side] && pls[side].id;
      const gear = ids.find(id => /Gear/.test((Battlefield.getPermById(id) || {}).name || ''));
      if (gear && !_attachedPermIdOf(gear)) Battlefield.applyEquipAttachment(gear, 0, ids[0]);
      const aura = Battlefield.addPermanent({ name: 'Witness Aura ' + ctrl, layout: 'normal', type_line: 'Enchantment — Aura', oracle_text: 'Enchant creature',
        mana_cost: '{1}', cmc: 1, colors: ['W'], color_identity: ['W'], keywords: [] }, { suppressPrompt: true, controller: ctrl, owner: ctrl });
      Battlefield.setTarget(aura.id, ids[0]);
    });
  }
  // Counters of no named kind, modified and face-down creatures, Auras and Equipment on the card itself.
  if (/\bcounters?\b/.test(d) && !cm) { for (const id of witnessIds) Battlefield.addCounter(id, 'charge', 1); }
  if (/\bmodified\b/.test(d)) [0, witnessIds.length / 2].forEach(i => Battlefield.addCounter(witnessIds[i + 1], '+1/+1', 1));
  if (/\bface-down\b/.test(d)) [0, witnessIds.length / 2].forEach(i => Battlefield.setFaceDown(witnessIds[i + 2], 'morph'));
  if (/\battached to (?:it|him|her|this \w+)$/.test(d) && (perm.printedTypes || []).includes('Creature')) {
    const aura = Battlefield.addPermanent({ name: 'Witness Aura Own', layout: 'normal', type_line: 'Enchantment — Aura', oracle_text: 'Enchant creature',
      mana_cost: '{1}', cmc: 1, colors: ['W'], color_identity: ['W'], keywords: [] }, { suppressPrompt: true, controller: 'player_0', owner: 'player_0' });
    Battlefield.setTarget(aura.id, perm.id);
    const gear = witnessIds.find(id => /Gear/.test((Battlefield.getPermById(id) || {}).name || ''));
    if (gear) Battlefield.applyEquipAttachment(gear, 0, perm.id);
  }
  if (/\btapped\b/.test(d)) witnessIds.forEach((id, i) => { if (i % 2 === 0) Battlefield.toggleTapped(id); });
  countKindSetup(perm, desc, ownCard);
  if (/\battack|\bblock|\bdefending\b/.test(d)) {
    const states = Battlefield.getAllFinalStates();
    const mine = witnessIds.slice(0, witnessIds.length / 2), theirs = witnessIds.slice(witnessIds.length / 2);
    for (const id of mine.concat(perm.id)) { const st = states.get(id); if (st && st.types.includes('Creature')) Battlefield.toggleAttacking(id); }
    for (const id of theirs) {
      const p = Battlefield.getPermById(id), st = states.get(id);
      if (p && st && st.types.includes('Creature')) p.traits = (p.traits || []).filter(t => t !== 'Attacking').concat('Blocking');
    }
    Battlefield._invalidate();
    Battlefield.syncCombat({ fillOnly: true });
  }
  Battlefield._invalidate();
}

function readCount(desc, key, eff, states, extraSelf) {
  const vals = [];
  const selves = [];
  if (eff && eff.sourceId && states.get(eff.sourceId)) selves.push(states.get(eff.sourceId));
  for (const id of extraSelf) if (states.get(id)) selves.push(states.get(id));
  for (const st of selves) {
    try { vals.push(_computeForEachCount(desc, states, st, eff)); } catch (e) { return { err: String(e && e.message) }; }
  }
  const nums = vals.filter(v => typeof v === 'number' && !isNaN(v));
  return { val: nums.length ? Math.max(...nums) : null };
}

function countsFace(card, faceIndex) {
  const face = _resolveCardFace(card, faceIndex);
  const typeLine = face.type_line || card.type_line || '';
  const isSpell = /\b(instant|sorcery)\b/i.test(typeLine);
  const W = _stripReminderText(face.oracle_text || '');
  const rec = { name: face.name || card.name, face: faceIndex, typeLine, units: [], errors: [] };
  if (!/\bfor each\b|\bnumber of\b|\bequal to\b|\bamong\b|\btotal\b/i.test(W)) return rec;
  const norm = (s) => _replaceProperNounSelfRef(face.name || card.name, s, _isTokenCard(card), _hasShortName(card, face));
  const shortName = String(face.name || card.name).split(',')[0];
  // The card is added with its reminder text, as the site has it: a reader may need it (a
  // party's types are read from "Your party consists of up to one each of …").
  const fullText = face.oracle_text || card.oracle_text || '';

  // 1. Collect the counts on a plain board: the card's own effects and its fired abilities'.
  let units = [], jobs = [];
  try {
    const base = addCard(withOracle(card, faceIndex, fullText), faceIndex, isSpell);
    units = countUnitsOf(ownEffects(base), isSpell ? 'spell' : 'static', null, null);
    const states = Battlefield.getAllFinalStates();
    const fState = states.get(base.id);
    const abilities = ((fState && fState.abilities) || []).concat(otherSideLines(base));
    const have = new Set(abilities.map(a => String(a).trim().toLowerCase()));
    for (const l of W.split('\n').map(norm)) { const k = l.trim().toLowerCase(); if (k && !have.has(k) && !have.has(withX(l.trim()).toLowerCase())) abilities.push(l); }
    jobs = [
      ...Battlefield.extractTriggeredAbilities(abilities).map(a => ['trigger', a]),
      ...Battlefield.extractActivatedAbilities(abilities)
        .filter(a => !(a.isMonstrosity || a.isCrew || a.isSaddle || a.isEquip || a.isReconfigure || a.isFortify)).map(a => ['activated', a]),
    ];
    for (const [kind, ab] of jobs) {
      for (const opt of [null].concat(ab.options || [])) {
        const text = opt == null ? ab.effectText : opt;
        try { units = units.concat(countUnitsOf(fireAbility(base, ab, kind, text, states, null), kind, ab, opt)); }
        catch (e) { rec.errors.push(errInfo('fire ' + kind, e)); }
        const wx = WHERE_X_RE.exec(text || '');
        // (One the site asks for by hand, as the parser's _isByHandCount says, stays an X typed in.)
        const wd = wx && wx[1].trim().replace(/\.$/, '').replace(/,\s*then\b.*$/i, '');
        if (wx) units.push({ ctx: kind, key: 'whereX', desc: wd, type: 'fire-time X', flags: _isByHandCount(wd) ? ['byHandCount'] : [], ab, opt });
      }
    }
  } catch (e) { rec.errors.push(errInfo('collect', e)); return rec; }

  // A fired "where X is the number of …" that X is not counted for as it is fired keeps its
  // count as an effect's (a graveyard count is read from the graveyards as fired): read there.
  units = units.filter(u => u.key !== 'whereX' || !units.some(v => v !== u && v.ab === u.ab && v.key !== 'whereX' && v.desc === u.desc));

  // 2. Read each distinct count on a board set up for it.
  const seen = new Set();
  for (const u of units) {
    const k = [u.ctx, u.key, u.desc, u.ab ? u.ab.index : '', u.opt || ''].join('|');
    if (seen.has(k)) continue;
    seen.add(k);
    const row = { ctx: u.ctx, key: u.key, desc: u.desc, type: u.type, flags: u.flags };
    witnessBoard = true;
    try {
      const setup = amountSetup('for each ' + u.desc, shortName);
      const perm = addCard(withOracle(card, faceIndex, fullText), faceIndex, isSpell);
      if (setup) { setup.early(perm); setup.late(perm); }
      richCountBoard(perm, u.desc, withOracle(card, faceIndex, fullText));
      const states0 = Battlefield.getAllFinalStates();
      const attacker = witnessIds.find(id => { const st = states0.get(id); return st && (st.traits || []).includes('Attacking'); });
      const extraSelf = [witnessIds[0]].concat(attacker ? [attacker] : []);
      const judge = (effs, states, srcId) => {
        if (u.key === 'whereX') return readCount(u.desc, u.key, { sourceId: srcId }, states, extraSelf);
        const eff = effs.find(e => e.params && e.params[u.key] === u.desc);
        if (!eff) return { val: null, missing: true };
        return readCount(u.desc, u.key, eff, states, extraSelf);
      };
      let res;
      if (!u.ab) {
        res = judge(ownEffects(perm), Battlefield.getAllFinalStates(), perm.id);
      } else {
        const text = u.opt == null ? u.ab.effectText : u.opt;
        // A "where X" count is read off the board as the ability is fired (cards-battlefield.js),
        // with the ability's source as "this".
        if (u.key === 'whereX') res = judge([], Battlefield.getAllFinalStates(), perm.id);
        else res = fireAbility(perm, u.ab, u.ctx, text, Battlefield.getAllFinalStates(), null, (pseudo) => {
          const effs = Battlefield.effects.filter(e => pseudo && e.sourceId === pseudo.id);
          return judge(effs, Battlefield.getAllFinalStates(), pseudo && pseudo.id);
        });
      }
      Object.assign(row, res);
      if (setup && setup.what.length) row.setup = setup.what.join('; ');
    } catch (e) { row.err = String(e && e.message); }
    finally { witnessBoard = false; extraW = []; }
    rec.units.push(row);
  }
  return rec;
}

/* ─── Main ─── */
(function main() {
  const scripts = JSON.parse(readFile(_args[0]));
  for (const f of scripts) load(f);
  const catalog = JSON.parse(readFile('tests/type-catalog.json'));
  for (const k of Object.keys(catalog)) {
    TypeCatalog[k] = new Set([...(TypeCatalog[k] || []), ...catalog[k]]);
  }
  TypeCatalog.loaded = true;
  installLineCheck();
  VALID_LAYERS = new Set(Object.keys(LAYER_MAP));
  VALID_TYPES = new Set(Object.values(EFFECT_TYPE));
  globalThis.prompt = () => { throw new Error('prompt() called headlessly'); };
  // "A random color" (Prismatic Dragon) must come out the same on every run, or each diff lists it.
  Battlefield._randomPick = (options) => options[0];
  globalThis.console = globalThis.console || {};
  for (const k of ['log', 'warn', 'error', 'info', 'debug']) console[k] = () => {};

  // The witness board must be the same on both sides, or the subject probe means nothing.
  witnessBoard = true;
  resetBoard();
  const blank = boardSig(null);
  for (let i = 0; i < W_N; i++) if (blank[i] !== blank[i + W_N]) throw new Error('Witness board is not symmetric at ' + W_CARDS[i][0]);
  witnessBoard = false;

  print('@@KEYWORDS ' + JSON.stringify([...KEYWORD_SET]));
  const cards = JSON.parse(readFile(_args[1]));
  if (_args[2] === 'counts') {
    for (const card of cards) {
      const isRoom = (card.card_faces || []).some(f => (f.type_line || '').includes('Room'));
      const multi = card.card_faces && card.card_faces.length >= 2 && !isRoom &&
        (TRANSFORMABLE_LAYOUTS.has(card.layout) || _hasChooseableFaces(card) || _isTransformingToken(card) || card.layout === 'battle' || card.layout === 'flip');
      for (let fi = 0; fi < (multi ? card.card_faces.length : 1); fi++) {
        let rec;
        try { rec = countsFace(card, fi); }
        catch (e) { rec = { name: card.name, face: fi, units: [], errors: [errInfo('counts', e)] }; }
        if (rec.units.length || rec.errors.length) print('@@COUNT ' + JSON.stringify(rec));
      }
    }
    return;
  }
  // A dungeon is in the command zone and its rooms are fired from its menu: each is read as the trigger it is, on an enchantment.
  const asPlayed = (card) => !_dungeonFace(card) ? card : { ...card, card_faces: undefined, layout: 'normal', type_line: 'Enchantment', mana_cost: '',
    oracle_text: _roomTriggers(String(_dungeonFace(card).oracle_text || '').split('\n')).filter(Boolean).join('\n') };
  for (const card of cards.map(asPlayed)) {
    const isRoom = (card.card_faces || []).some(f => (f.type_line || '').includes('Room'));
    const multi = card.card_faces && card.card_faces.length >= 2 && !isRoom &&
      (TRANSFORMABLE_LAYOUTS.has(card.layout) || _hasChooseableFaces(card) || _isTransformingToken(card) || card.layout === 'battle' || card.layout === 'flip');
    const nFaces = multi ? card.card_faces.length : 1;
    for (let fi = 0; fi < nFaces; fi++) {
      let rec;
      try { rec = sweepFace(card, fi); }
      catch (e) { rec = { name: card.name, face: fi, layout: card.layout, typeLine: card.type_line || '', nEffects: 0, errors: [errInfo('sweep', e)], nonsense: [], sentences: [] }; }
      rec.nonsense = [...new Set(rec.nonsense)];
      try { const subject = subjectFace(card, fi); if (subject.length) rec.subject = subject; }
      catch (e) { rec.subject = [{ ctx: 'face', text: '', rows: [{ k: 'error', what: '', verdict: 'error', msg: String(e && e.message) }] }]; }
      try { const att = attachedFace(card, fi); if (att.length) rec.subject = (rec.subject || []).concat(att); }
      catch (e) { rec.subject = (rec.subject || []).concat([{ ctx: 'face', text: '', rows: [{ k: 'error', what: '', verdict: 'error', msg: String(e && e.message) }] }]); }
      try { const tgt = targetFace(card, fi); if (tgt.length) rec.subject = (rec.subject || []).concat(tgt); }
      catch (e) { rec.subject = (rec.subject || []).concat([{ ctx: 'face', text: '', rows: [{ k: 'error', what: 'target', verdict: 'error', msg: String(e && e.message) }] }]); }
      const nobody = nobodyElseFace(card, fi); if (nobody.length) rec.subject = (rec.subject || []).concat(nobody);
      const quoted = quotedFace(card, fi); if (quoted.length) rec.subject = (rec.subject || []).concat(quoted);
      const gkw = grantedKeywordFace(card, fi); if (gkw.length) rec.subject = (rec.subject || []).concat(gkw);
      const unf = unfiredFace(card, fi); if (unf.length) rec.subject = (rec.subject || []).concat(unf);
      const taken = takenFace(card, fi); if (taken.length) rec.subject = (rec.subject || []).concat(taken);
      const though = asThoughFace(card, fi); if (though.length) rec.subject = (rec.subject || []).concat(though);
      const after = laterFace(card, fi); if (after.length) rec.subject = (rec.subject || []).concat(after);
      const milled = graveyardFace(card, fi).concat(phaseFace(card, fi)); if (milled.length) rec.subject = (rec.subject || []).concat(milled);
      const sag = sagaFace(card, fi); if (sag.length) rec.subject = (rec.subject || []).concat(sag);
      const ring = ringFace(card, fi); if (ring.length) rec.subject = (rec.subject || []).concat(ring);
      const chosen = choiceFace(card, fi); if (chosen.length) rec.subject = (rec.subject || []).concat(chosen);
      const outc = outcomeFace(card, fi); if (outc.length) rec.subject = (rec.subject || []).concat(outc);
      const req = requirementFace(card, fi); if (req.length) rec.subject = (rec.subject || []).concat(req);
      const joined = joinedFace(card, fi); if (joined.length) rec.subject = (rec.subject || []).concat(joined);
      const ifs = triggerIfFace(card, fi); if (ifs.length) rec.subject = (rec.subject || []).concat(ifs);
      const kws = keywordFace(card, fi); if (kws.length) rec.subject = (rec.subject || []).concat(kws);
      const inst = insteadFace(card, fi); if (inst.length) rec.subject = (rec.subject || []).concat(inst);
      const grp = playerGroupFace(card, fi); if (grp.length) rec.subject = (rec.subject || []).concat(grp);
      const unread = unreadWordFace(card, fi); if (unread.length) rec.subject = (rec.subject || []).concat(unread);
      const amts = amountFace(card, fi).concat(xFace(card, fi)); if (amts.length) rec.subject = (rec.subject || []).concat(amts);
      const named = triggerNamesFace(card, fi); if (named.length) rec.subject = (rec.subject || []).concat(named);
      print('@@SWEEP ' + JSON.stringify(rec));
    }
  }
})();
