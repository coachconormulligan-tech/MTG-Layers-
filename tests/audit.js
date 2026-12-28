/* Behavioural audit of the target pickers for the Layer Inspector.
   Runs under macOS's built-in JavaScriptCore shell (jsc) or Node — no DOM, no network.
   Driven by tests/audit.py; not loaded by index.html.

   Usage:  <engine> tests/audit.js -- <scripts.json> <cards.json>
   Output: one line per card face, prefixed "@@AUDIT ", holding
     { name, face, layout, typeLine, units[], skipped[], errors[] }
   and one "@@KEYWORDS " line.

   Every card is added last to a fixed two-player board (tests/audit-board.json) and each thing a
   user fires and then targets (a spell, a triggered ability, an activated ability, an "or" option)
   is a unit. Abilities are fired with exactly the arguments the site passes (ui-abilities.js).
   For every unit whose text names one permanent target:
     Check 2 - the picker kind is "single", and the permanents it lists are the ones the text allows
               (worked out by a small interpreter below that does NOT use the parser);
     Check 1 - with no target chosen no permanent changes; with each listed permanent chosen, exactly
               that permanent changes.
   A unit with several targets, or "up to N" (classifyTargets), expects a multi-target picker of N
   or one picker per target, and each list gets both checks against its own target's words
   (auditFiredTargets).
   An Aura is a unit too ("attach", auditAttach): its attach picker against its "Enchant ..." line,
   with protection, shroud and hexproof judged on witnesses added for it alone. So are an Equipment's
   equip lines ("equip", auditEquip) and every quoted ability that names a target ("quoted",
   auditQuoted): granted, then fired from the permanent that gets it.
   The unit's text decides whether it is audited at all; nothing the parser built is trusted. */

/* ─── Engine shims (same as tests/sweep.js) ─── */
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

// --roundtrip (tests/roundtrip.py): each unit is fired, then saved and restored instead of audited.
const ROUNDTRIP = _args.includes('--roundtrip');   // (also: a commander gets its real card, as a restore needs)
if (ROUNDTRIP) _args = _args.filter(a => a !== '--roundtrip');

const X_VALUE = 2;
const BOARD_PATH = 'tests/audit-board.json';

function errInfo(stage, e) {
  const stack = String((e && e.stack) || '').split('\n').map(s => s.trim()).filter(Boolean);
  const frame = stack.find(s => /\.js/.test(s) && !/audit\.js/.test(s)) || stack[0] || '';
  const m = frame.match(/([\w$.<>]*)@?.*?([\w-]+\.js):(\d+)/);
  return { stage, msg: String(e && e.message || e).slice(0, 200), where: m ? m[2] + ':' + m[3] + (m[1] ? ' ' + m[1] : '') : frame.slice(0, 120) };
}

/* ═════════════════════════ The board ═════════════════════════ */

let BOARD = null;          // parsed tests/audit-board.json
let roleOf = new Map();    // permanent id -> role

function resetBattlefield() {
  Battlefield.clear();
  // Abilities are fired without tapping their source for a {T} / {Q} cost (_payTapCost):
  // the audit judges target lists, not costs, and a tapped source would change what its other abilities do.
  Battlefield._noTapCosts = Battlefield._ownIfsMet = true;
  // For the same reason a "for as long as …" duration is read as it is now, not recorded as begun or over (cards-durations.js): the
  // source is tapped, or a counter placed, after the unit is fired. A save must keep the record, so --roundtrip keeps it.
  Battlefield._noDurationEnds = !ROUNDTRIP;
  Battlefield.exile = [];
  Battlefield.nextExileId = 1;
  Battlefield.bestowTargets = new Map();
  Battlefield.triggerCounts = new Map();
  Battlefield.activateCounts = new Map();
}

// Builds the fixed board through the real add pipeline. Counters, tapped and attacking are set with
// the Battlefield methods the UI handlers call (modifyCounter -> addCounter, toggleTapped,
// toggleAttacking in ui-state-panels.js / ui-battlefield.js).
function buildBoard() {
  resetBattlefield();
  roleOf = new Map();
  Battlefield.players[0].name = BOARD.players[0];
  const opponent = Battlefield.addPlayer(BOARD.players[1]);
  const who = (c) => c === 'p2' ? opponent.id : 'player_0';
  for (const e of BOARD.permanents) {
    const card = JSON.parse(JSON.stringify(e.card));
    const c = who(e.controller);
    // addPermanent gives the permanent to the active player (the site adds from a player's tab).
    Battlefield.activePlayerId = c;
    const perm = Battlefield.addPermanent(card, { suppressPrompt: true, controller: c, owner: c, isToken: !!e.token });
    roleOf.set(perm.id, e.role);
    for (const k of Object.keys(e.counters || {})) Battlefield.addCounter(perm.id, k, e.counters[k]);
    if (e.tapped) Battlefield.toggleTapped(perm.id);
    if (e.attacking) Battlefield.toggleAttacking(perm.id);
  }
  Battlefield.activePlayerId = 'player_0';
  Battlefield._invalidate();
}

function withOracle(card, faceIndex, text) {
  const c = JSON.parse(JSON.stringify(card));
  if (c.card_faces && c.card_faces[faceIndex] && c.card_faces[faceIndex].oracle_text !== undefined) {
    c.card_faces[faceIndex].oracle_text = text;
    if (typeof c.oracle_text === 'string') c.oracle_text = text;
  } else c.oracle_text = text;
  return c;
}

// Adds the audited card last, controlled by player 1, the way tests/sweep.js's addCard does
// (X = 2 and the fixed choices red, Goblin, Forest, artifact, Grizzly Bears).
function addAuditedCard(card, faceIndex, isSpell) {
  const opts = { suppressPrompt: true, controller: 'player_0', owner: 'player_0', xValue: X_VALUE };
  if (card.card_faces && card.card_faces.length >= 2) opts.faceIndex = faceIndex;
  if (isSpell) {
    const spell = Battlefield.addSpell(card, opts);
    if (spell.needsChosenColor) Battlefield.setChosenColor(spell.id, 'red');
    if (spell.needsChosenCreatureType) Battlefield.setChosenCreatureType(spell.id, 'Goblin');
    if (spell.needsChosenLandType) Battlefield.setChosenLandType(spell.id, 'Forest');
    return spell;
  }
  opts.isToken = _isTokenCard(card);
  const perm = Battlefield.addPermanent(card, opts);
  if (perm.isRoom && perm.roomFaces) perm.roomFaces.forEach((_, i) => Battlefield.toggleRoomLock(perm.id, i));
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
  if (perm.needsChosenPlayer) Battlefield.setChosenPlayer(perm.id, (Battlefield.players.find(pl => pl.id !== 'player_0') || {}).id);
  // (A Case is solved: only then does it have its "Solved" ability.)
  ['', 2, 3, 4, 5, 6].forEach((n, i) => { if (/\bsolved$/i.test(perm['additionalCostLabel' + n] || '')) Battlefield.setAdditionalCostPaid(perm.id, true, i + 1); });
  return perm;
}

// The lines of a permanent's side that was not chosen ("• Abzan — Whenever …"), which it does not have (CR 614.12c).
function otherSideLines(perm) {
  const side = perm && perm._sideData;
  return side ? [...side.lines].filter(([, w]) => w !== perm.chosenSide).map(([i]) => perm.printedAbilities[i]) : [];
}

/* ─── State summaries ─── */
function summarizeState(st) {
  const sorted = (a) => (a || []).slice().map(String).sort();
  return {
    name: st.name,
    controller: st.controller,
    supertypes: sorted(st.supertypes),
    types: sorted(st.types),
    subtypes: sorted(st.subtypes),
    power: st.power === undefined ? null : st.power,
    toughness: st.toughness === undefined ? null : st.toughness,
    colors: sorted(st.colors),
    abilities: sorted(st.abilities),
    counters: JSON.stringify(Object.keys(st.counters || {}).sort().map(k => [k, st.counters[k]]).filter(x => x[1])),
    traits: sorted(st.traits),
    flags: ['isAllCreatureTypes', 'isAllLandTypes', 'allAbilitiesRemoved', 'oracleTextModified', 'phasedOut'].filter(k => st[k]).join(','),
  };
}

// Summary of every real permanent (not an ability or spell pseudo-permanent): Map id -> summary.
function summarizeBoard() {
  const states = Battlefield.getAllFinalStates();
  const out = new Map();
  for (const p of Battlefield.permanents) {
    if (p.isManualEffect || p.isSpell) continue;
    const st = states.get(p.id);
    out.set(p.id, st ? summarizeState(st) : null);
  }
  return out;
}

function roleName(id) {
  if (roleOf.has(id)) return roleOf.get(id);
  const p = Battlefield.getPermById(id);
  return p ? 'unknown: ' + p.name : 'unknown: ' + id;
}

function describeChange(a, b) {
  if (!a || !b) return 'state missing';
  const parts = [];
  const pname = (c) => Battlefield.getPlayerName(c) || c;
  for (const k of ['name', 'power', 'toughness', 'controller', 'counters', 'flags']) {
    if (a[k] !== b[k]) parts.push(k + ' ' + (k === 'controller' ? pname(a[k]) + ' → ' + pname(b[k]) : a[k] + ' → ' + b[k]));
  }
  for (const k of ['supertypes', 'types', 'subtypes', 'colors', 'abilities', 'traits']) {
    const add = b[k].filter(x => !a[k].includes(x)), rem = a[k].filter(x => !b[k].includes(x));
    if (add.length) parts.push(k + ' +' + add.join(', +'));
    if (rem.length) parts.push(k + ' -' + rem.join(', -'));
  }
  return parts.join('; ').slice(0, 160);
}

// Permanents whose summary differs between two summaries: [{ id, role, what }].
function diffSummaries(before, after) {
  const changed = [];
  for (const [id, a] of before) {
    const b = after.get(id);
    if (JSON.stringify(a) !== JSON.stringify(b)) changed.push({ id, role: roleName(id), what: describeChange(a, b) });
  }
  return changed;
}

// The traits permanent `id` has in summary `after` and not in `before`.
function newTraits(before, after, id) {
  const a = before.get(id), b = after.get(id);
  if (!b) return [];
  return b.traits.filter(x => !(a ? a.traits : []).includes(x));
}
// A trait naming a fired ability's pseudo-permanent ("Can't block Burning-Tree Bloodscale
// (activated)"): the ability's source is the card (CR 113.7), and its name is the card's.
function namesFiredPseudo(trait) { return /\((?:activated|trigger|triggered|spell)\)/i.test(trait); }
// The "Can't …" rules of the target's words (cantRulesOf) no gained trait states.
function missingRules(rules, gained) {
  if (!rules || !rules.length) return [];
  const g = gained.map(x => x.toLowerCase().replace(/’/g, "'"));
  // ("attacks…if able": a requirement whose middle words the site fills in — "Attacks Player 1 if
  // able", "Blocks Burning-Tree Bloodscale if able".)
  return rules.filter(r => {
    const cut = r.indexOf('…');
    if (cut >= 0) return !g.some(x => x.startsWith(r.slice(0, cut)) && x.endsWith(r.slice(cut + 1)));
    return !g.some(x => x === r || x.startsWith(r + ' '));
  });
}

/* ═════════════════════════ Classification from the text ═════════════════════════ */

const NUMBER_WORDS = '(?:one|two|three|four|five|six|seven|eight|nine|ten|x|\\d+)';
const WORD_COUNT = { one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10 };
const PERMANENT_NOUNS = new Set(['creature', 'artifact', 'enchantment', 'land', 'planeswalker', 'permanent', 'battle']);

function stripReminder(text) {
  // A line with no closing stop is a keyword line ("Changeling", "Kicker {3}"): it ends a sentence,
  // or it ran into the next one ("Changeling Creatures target player controls …").
  return _stripReminderText(String(text || '')).split('\n')
    .map(l => !l.trim() || /[.:;"\u201d)\u2014]\s*$/.test(l) ? l : l.replace(/\s*$/, '.'))
    .join(' ').replace(/\s+/g, ' ').trim();
}

// Where the phrase after "target" ends: at a verb that says what happens to it, a clause break, or
// the end. A comma inside a list of types ("artifact, creature, or enchantment") does not end it.
// "For as long as …" says how long, "if its power is …" what must hold on resolution, and "each"
// is "This creature and another target creature each get …": none of them is who can be targeted.
const PHRASE_STOP = /\s+(?:gets?|gains?|has|have|becomes?|become|loses?|lose|can|can't|cannot|deals?|is|are|isn't|doesn't|attacks?|blocks?|untaps?|taps?|fights?|phases?|perpetually|assumes|switches|and(?!\/or)|then|until|this|for as long as|if|each|both)\b|[;:.]/;
// Stop words that are part of the phrase: "with power less than this creature's power", "less than
// or equal to this creature's power", "Vampire that isn't a Demon".
const PHRASE_STOP_KEPT = /(?:\bthan|\bequal to|\bcounters on)$|\bthat$/;
function extractPhrase(after) {
  let from = 0;
  for (;;) {
    const rest = after.slice(from);
    let m = rest.match(PHRASE_STOP);
    if (m && /^\s+(?:this|isn't)$/.test(m[0]) && PHRASE_STOP_KEPT.test(after.slice(0, from + m.index))) {
      from += m.index + m[0].length;
      continue;
    }
    const c = rest.indexOf(',');
    // "you don't control" is part of the phrase; the stop list's "doesn't" is not "don't".
    if (c >= 0 && (!m || c < m.index)) {
      // A comma followed by another type of a list continues the phrase.
      if (/^,\s*(?:or\s+|and\s+)?(?:(?:non-?)?(?:artifact|creature|enchantment|land|planeswalker|battle|permanent)\b|non-?[a-z]+\b)/.test(rest.slice(c))) {
        from += c + 1;
        continue;
      }
      return after.slice(0, from + c).trim();
    }
    return (m ? after.slice(0, from + m.index) : after).trim();
  }
}

const ONE_SHOT_VERBS = /\b(?:create|creates|destroy|destroys|exile|exiles|put|puts|return|returns|untap|tap|taps|sacrifice|deals?|draw|choose|attach|fights?|regenerate|counter|search|reveal|goad|transform|flip|amass|bolster|manifest|populate|copy|copies|proliferate|remove|move)\b/;
const CONTINUOUS_VERBS = /^(?:gets?|gains?|has|have|becomes?|become|loses?|lose|can|can't|cannot|assumes|is|are|isn't)\b/;
// One-shot verbs after which the target is still the same permanent on the battlefield. (Damage
// too: the site keeps no damage, so "Mugging deals 2 damage to target creature. That creature can't
// block this turn" leaves the target in place and its later sentence is a targeted effect.)
const SAME_PERMANENT_VERBS = /^(?:put|puts|untap|tap|taps|attach|choose|goad|deal|deals)$/;
// A later sentence whose subject is the target, through a pronoun ("…. Untap it. Until end of turn,
// it gets +1/+1 and becomes a Doctor").
// ("… Then that creature gets +1/+1 until end of turn and fights …" — Ent's Fury.)
// ("Until your next turn, it can't attack or block" — Academic Probation; "If it isn't a creature, it
// becomes a 0/0 Robot creature" — Donatello; "If you do, that land becomes …" — Cyclone Sire; "You may
// have it gain reach until end of turn" — Academic Dispute.)
const LATER_PRONOUN_LEAD = "(?:until (?:end of turn|your next turn),\\s*|then\\s+|if (?:you do|it's a creature|it isn't a creature|it's not a creature|(?:it|that (?:creature|permanent|land|artifact)) is(?:n't| not)? an? (?:creature|artifact|land)),\\s*)?";
const LATER_PRONOUN_EFFECT = new RegExp("\\.\\s+" + LATER_PRONOUN_LEAD + "(?:(?:it|that (?:creature|permanent|land|artifact))\\s+(?:also\\s+)?(?:gets?|gains?|has|becomes?|loses?|is|can't (?:attack|block|be blocked|become untapped)|doesn't untap during|(?:attacks?|blocks?|must be blocked)\\b[^.;,]*?\\bif able)|(?:you may )?have (?:it|that (?:creature|permanent|land|artifact)) (?:get|gain|become(?! no longer)|lose))\\b");
// "Goad target creature", "you gain 3 life and suspect up to one target creature an opponent controls":
// the target gets the Goaded / Suspected designation, which the site keeps as a trait (CR 701.15,
// 701.60), so it is audited like a "can't …" rule: the chosen target alone must get that trait.
// ("Detain up to two target creatures your opponents control": Detained, CR 701.35.)
const TRAIT_VERB_BEFORE = /\b(goads?|suspects?|detains?) (?:each of )?(?:up to \w+ |one or two |\w+ )?(?:other |another )?$/;

/* Does every event of a trigger's condition happen with the card in the hand or off the
   battlefield ("When you cycle this card", "When this creature dies", "When you cycle this card and
   when this creature dies")? Then the card cannot be one of its targets. Read from the text alone,
   event by event; "enters or dies" and "this or another creature dies" keep the card. */
function offBattlefieldTrigger(fullText) {
  const line = String(fullText || '').split('\n')[0].replace(/’/g, "'").replace(/^[^{\n.;"—]+—\s*/, '');
  const m = line.match(/^when(?:ever)?\s+([^,]+),/i);
  if (!m) return false;
  const events = m[1].replace(/\bcycle or discard\b/gi, 'cycle').replace(/\bdies or is put into exile\b/gi, 'dies')
    .split(/,?\s+(?:and|or)\s+(?:when(?:ever)?\s+)?/i);
  return events.every(e => /^you (?:cycle|discard) this \w+$/i.test(e) ||
    /causes you to discard this \w+$/i.test(e) ||
    /^this \w+ (?:dies|leaves the battlefield|is put into (?:a|your) graveyard from the battlefield)(?: while .+)?$/i.test(e));
}

/* Is this unit's text a "singular permanent target" unit? Returns { singular: true, phrase,
   excludeSource, targetIndex } or { skip: '<reason code>' }. Works from the text alone. A text
   that names more than one target, or "up to N target …", is read by classifyTargets: it can be a
   singular unit too (one target the site models, the others one-shot), or { targets: [...] }. */
function classifyUnitText(text) {
  // ("Target creature … gains indestructible … and attach an Equipment that was attached to this card to that creature", Zack Fair: two pickers, tried
  // by the attaching unit.)
  if (/\battach an equipment that was attached to this card\b/i.test(text)) return { skip: 'attach-what-was-on-it' };
  const r = classifyUnitText0(text);
  if (r.skip) { const pg = classifyPlayerGroup(text); if (pg) return pg; }
  return r;
}
function classifyUnitText0(text) {
  text = saidWithTarget(String(text || ''));
  const t0 = String(text || '').replace(/’/g, "'");
  const quotedTarget = /["“][^"”]*\btargets?\b[^"”]*["”]/i.test(t0);
  const masked = t0.replace(/["“][^"”]*["”]/g, 'QUOTED');
  const lower = masked.toLowerCase();
  const hits = [...lower.matchAll(/\btargets?\b/g)];
  if (!hits.length) return { skip: quotedTarget ? 'target-in-quote' : 'no-target' };
  const pair = classifyAttachPair(text);
  if (pair) return pair;
  const exch = classifyExchange(text);
  if (exch) return exch;
  const selfCopy = classifySelfCopy(text);
  if (selfCopy) return selfCopy;
  const textChange = classifyTextChange(text);
  if (textChange) return textChange;
  if (hits.length > 1) return classifyTargets(text, 'multiple-targets');
  if (hits[0][0] === 'targets') return { skip: 'targets-verb' };
  const idx = hits[0].index;
  const before = lower.slice(0, idx);
  if (/\bup to (?:\w+ )?(?:other )?$/.test(before)) return classifyTargets(text, 'up-to');
  if (/\bany number of (?:other )?$/.test(before)) return classifyTargets(text, 'any-number');
  if (/\beach $/.test(before)) return { skip: 'each-target' };
  if (/\bany $/.test(before)) return { skip: 'any-target' };
  if (new RegExp('\\b' + NUMBER_WORDS + ' (?:other )?$').test(before)) return classifyTargets(text, 'n-target');
  const r = classifyAt(lower, idx, lower.length, {});
  return r.layer ? { singular: true, phrase: r.phrase, excludeSource: r.excludeSource, targetIndex: r.targetIndex, rules: r.rules, attach: r.attach } : { skip: r.skip };
}

/* One "target" of a unit's text, at `idx` of `lower` (the text, lower-cased, quotes masked), its
   own words running to `end` (the next "target", or the end). { layer: true, phrase, excludeSource,
   targetIndex } when the target is the subject of a continuous effect, otherwise { skip: reason }.
   opts (classifyTargets only; a singular unit passes none, so it reads exactly as before):
     plural    - the count before it is more than one ("up to two target creatures"): a plural
                 phrase is expected, and "those creatures" / "they" in a later sentence is the target;
     each      - "… target creatures each get +1/+1": "each" is not a verb of its own. */
/* What a text says without the word "target" in the usual place, said with it: whom the site offers is judged against the same words.
   "… deals 3 damage to any target. If a creature is dealt damage this way, it gets +5/+0" (a creature is what there is to pick), "Target opponent
   chooses a creature they control. You gain control of it", "… one of those lands". Read from the text alone. */
function saidWithTarget(text) {
  return text.replace(/\bany target(\b[^.]*\.\s+)(?:if a creature is dealt damage this way, it|a creature dealt damage this way) (?=(?:gets|gains|loses)\b|can't (?:attack|block)\b)/i, 'target creature$1that creature ')
    .replace(/\bdeals [^.]*?\bdamage [^.]*?\bany number of target creatures\.\s+creatures dealt damage this way (?=can't)/i, 'any number of target creatures ')
    .replace(/\bdeals [^.]*?\bdamage to each creature (target player controls)\.\s+each creature dealt damage this way /i, 'each creature $1 ')
    .replace(/\btarget opponent chooses a (creature|permanent) they control\. you gain control of it\b/i, 'gain control of target $1 an opponent controls');
}
function classifyAt(lower, idx, end, opts) {
  const before = lower.slice(0, idx);
  const after = lower.slice(idx + 'target'.length, end).trim();
  // "Switch target creature's power and toughness until end of turn" (Twisted Image): the target is
  // the possessor, and the switch (layer 7e) the continuous effect.
  // ("Switch the power and toughness of each of up to two target creatures" — Invert.)
  const switchM = /\bswitch(?:es)? $/.test(before) ? after.match(/^([^.;']+?)'s (?:base )?(?:power and toughness|toughness and power)\b/) : null;
  const switchOf = /\bswitch the (?:base )?(?:power and toughness|toughness and power) of (?:each of )?(?:up to \w+ |any number of )?(?:other |another )?$/.test(before);
  // "Double target creature's power [and toughness]" (Bulk Up, Epic Fight), "double the power [and
  // toughness] of target creature you control" (Unleash Fury, Dragonclaw Strike): layer 7c, the
  // target's current power added to it, so audited like a switch.
  const doubleM = !switchM && /\b(?:double|triple) $/.test(before) ? after.match(/^([^.;']+?)'s (?:power and toughness|power|toughness)\b/) : null;
  const doubleOf = /\b(?:double|triple) the (?:power and toughness|power|toughness) of (?:each of )?(?:up to \w+ |any number of )?(?:other |another )?$/.test(before);
  // "Turn target face-down creature face up", "turn any number of target tapped nontoken creatures
  // face down" (Ixidor, Illithid Harvester): the site turns the picked target (_applyFiredFace), so
  // the target changes as an attach's does.
  const faceM = /\bturn (?:any number of |up to \w+ )?(?:another )?$/.test(before) ? after.match(/^([^.;]+?) face (down|up)\b/) : null;
  const phrase = switchM ? switchM[1].trim() : doubleM ? doubleM[1].trim() : faceM ? faceM[1].trim() : extractPhrase(after);
  if (!phrase) return { skip: 'empty-phrase' };
  // The engine models continuous effects only. "Destroy / exile / put a counter on / create a token
  // that's a copy of target ..." is a one-shot action: the target is the object of a verb, not the
  // subject of "gets / gains / becomes", and no parse could be expected to give it a targeted effect.
  let clauseBefore = before.slice(Math.max(before.lastIndexOf('.'), before.lastIndexOf(';')) + 1);
  let verbAfter = (switchM ? after.slice(switchM[0].length) : doubleM ? after.slice(doubleM[0].length) : faceM ? after.slice(faceM[0].length) : after.slice(phrase.length)).trim();
  let rules = [];
  // (classifyTargets: "Target player creates X Zombies, then up to one target creature gets -1/-1".)
  if (opts.each) clauseBefore = clauseBefore.replace(/^.*(?:,\s*|\s)then\s/, ' ');
  if (opts.each) verbAfter = verbAfter.replace(/^(?:each|both)\s+/, '');
  // (Gaining control is a continuous effect, layer 2. "… gains control of up to three target …".)
  const takesControl = /\bgains? control of (?:another |that |the )?$/.test(opts.each
    ? clauseBefore.replace(new RegExp('\\b(?:up to \\w+|' + NUMBER_WORDS + ') (?:other )?$'), '') : clauseBefore);
  // "Put a +1/+1 counter on target creature you control. It gains hexproof until end of turn"
  // (Snakeskin Veil): the action leaves the target where it is and a later sentence makes it the
  // subject of a continuous verb, so that sentence is a targeted effect. Not "create a token that's
  // a copy of target …. It gains haste" (the token is "it") nor return / exile / destroy (the target
  // leaves or changes zones): every one-shot verb before the target must be one of these.
  // (The count and "another" stand between "on" and "target": "Put a +1/+1 counter on up to one
  // target creature. It gains indestructible" — Basri Ket; "on each of up to two target creatures".)
  const actionVerbs = [...clauseBefore.replace(/\bputs? [^.;]*?\bcounters? (?:and [^.;]*?\bcounters? )?on (?:each of )?(?:up to \w+ |\w+ )?(?:other |another )?$/, 'put on ')
    .matchAll(new RegExp(ONE_SHOT_VERBS.source, 'g'))].map(m => m[0]);
  const keepsTarget = actionVerbs.length > 0 && actionVerbs.every(v => SAME_PERMANENT_VERBS.test(v));
  // "Attach it / this Equipment / Sting to target creature you control" (Embercleave, Felidar Umbra):
  // the site attaches the Aura or Equipment to the target once it is picked, so the target changes
  // as an equip does (auditFace decides whether "it" is the card itself: attachIsSource).
  const attachM = clauseBefore.match(/\battach (it|this [a-z]+|~|[a-z][^.;,]*?) to (?:up to one )?(?:another )?$/);
  const attaches = attachM && !/\btarget\b/.test(attachM[1]) ? attachM[1] : null;
  // (Not an "it" right after "Create a … token.": the token — Splintering Wind.)
  const pronounM = keepsTarget ? (opts.plural ? LATER_PLURAL_PRONOUN_EFFECT : LATER_PRONOUN_EFFECT).exec(verbAfter) : null;
  const pronounEffect = !!pronounM && !/\bcreates?\b[^.]*\btokens?\b[^.]*$/.test(verbAfter.slice(0, pronounM.index));
  const traitVerb = clauseBefore.match(TRAIT_VERB_BEFORE);
  // "Target creature attacks / blocks this creature this turn if able", "… must be blocked this
  // turn if able", "you may have target creature block it this turn if able", and "All creatures
  // able to block target creature this turn do so": requirements (CR 508.1d, 509.1c) the site keeps
  // as traits in the card's words, so audited like a "can't …" rule.
  const lure = /\ball creatures able to block $/.test(clauseBefore) && /^(?:this turn |this combat )?do so\b/.test(verbAfter);
  let reqRules = lure ? ['all creatures able to block it do so'] : requirementRulesOf(verbAfter);
  // ("Up to one other target creature blocks it this turn if able" — Monstrous Step: "it" is the
  // first target, whose name the site writes in once it is picked.)
  if (/\btarget\b/.test(before)) reqRules = reqRules.map(r => r.replace(' @it if able', '…if able'));
  // ("Tap target creature. It doesn't untap during its controller's next untap step": a rule the
  // site keeps as a trait, the tap staying the player's.)
  // "Target creature phases out", "any number of target … phase out", and through a pronoun after
  // an action that leaves the target where it is ("Put a +1/+1 counter on target creature. It
  // phases out" — Slip Out the Back; "Untap another target nonland permanent, then it phases out"):
  // the site phases the picked target out (_applyFiredPhase), so the target changes (its phasedOut
  // flag) as an attach's does. Not one that phases out later ("at the beginning of the next end step").
  const PHASE_LATER = '(?!\\s+(?:at|during)\\b)';
  const phaseOut = new RegExp('^phases? out\\b' + PHASE_LATER).test(verbAfter) ||
    ((keepsTarget || !actionVerbs.length) && new RegExp('^[^.;]*?(?:\\.\\s+|,\\s*then\\s+)(?:it|they|that (?:creature|permanent)|those (?:creatures|permanents))\\s+phases? out\\b' + PHASE_LATER).test(verbAfter));
  const untapRules = untapRulesOf(verbAfter, opts.plural);
  if (untapRules.length && (keepsTarget || !actionVerbs.length)) for (const r of untapRules) if (!reqRules.includes(r)) reqRules.push(r);
  if (!takesControl && !pronounEffect && !traitVerb && !attaches && !switchM && !switchOf && !doubleM && !doubleOf && !faceM && !phaseOut && !reqRules.length && (ONE_SHOT_VERBS.test(clauseBefore) || !CONTINUOUS_VERBS.test(verbAfter))) return { skip: 'one-shot-action' };
  // "Target creature can't be regenerated": a rule about the target, not a change to what it is. The
  // site does not model these, so there is no targeted effect to expect. (It does keep "can attack as
  // though it didn't have defender", requirementRulesOf.)
  // Judged on the target's own sentence ("as though it didn't have defender" is not a "have"), plus any
  // later sentence that gives the target something through a pronoun ("It gains haste").
  {
    const ownSentence = verbAfter.split('.')[0].replace(/\bas though it (?:didn't|doesn't|did not) have \w+/, '');
    const later = verbAfter.slice(verbAfter.split('.')[0].length);
    const pronounGrant = (opts.plural
      ? /\b(?:they|those (?:creatures|permanents|lands|artifacts))\s+(?:each\s+)?(?:also\s+)?(?:gain|have|become|lose|get)\b/
      : /\b(?:it|that (?:creature|permanent|land|artifact))\s+(?:also\s+)?(?:gets?|gains?|has|becomes?|loses?)\b/).test(later);
    // ("Target creature can't block / can't be blocked / can't attack or block this turn": the
    // site keeps these as traits in the card's words, so they are audited, Check 1 asking that the
    // target alone gets the "Can't …" trait. "Can't be regenerated", "can't be countered" are not.)
    rules = cantRulesOf(verbAfter, opts.plural);
    for (const r of reqRules) if (!rules.includes(r)) rules.push(r);
    if (traitVerb) rules.unshift(/^goad/.test(traitVerb[1]) ? 'goaded' : /^detain/.test(traitVerb[1]) ? 'detained' : 'suspected');
    if (/^(?:can|can't|cannot)\b/.test(verbAfter) && !CANT_RULE_RE.test(verbAfter) && !/\b(?:gets?|gains?|has|have|becomes?|loses?)\b/.test(ownSentence) && !pronounGrant && !reqRules.length) return { skip: 'not-a-layer-effect' };
  }
  // Likewise: "target unblocked creature becomes blocked", damage "… by target creature is dealt to
  // its controller instead", "which player … target attacking creature is attacking", "When target
  // creature is put into your graveyard …", "If target Plains is tapped for mana, …".
  // ("Becomes prepared / unprepared" is a designation the site does not track.)
  if (/^(?:becomes? (?:blocked|prepared|unprepared)|is (?:dealt|attacking|put into|tapped for mana))\b/.test(verbAfter)) return { skip: 'not-a-layer-effect' };
  // A spell's own text followed by its cycling trigger ("When you cycle this card, you may have target
  // creature gain fear" — Dirge of Dread) is not something the spell does.
  if (/\bwhen you cycle\b/.test(clauseBefore)) return { skip: 'cycling-trigger' };
  // ("… with power less than this creature's power" compares with the source; not a possessive target.)
  // ("… that's red or white": Flourishing Grapple.)
  if (/'s\b/.test(phrase.replace(/\b(?:than|equal to) this \w+'s\b/g, '').replace(/\bthat's (?=(?:white|blue|black|red|green|colorless|multicolored)\b)/g, ''))) return { skip: 'possessive-target' };
  // "creature or player", "target opponent", "creature card in a graveyard", "spell". ("creature that
  // player controls" and "this card creature" are permanents; the interpreter reports what it cannot read.)
  if (!/^this /.test(phrase) && /\b(?:spell|spells|ability|abilities|card|cards|graveyard|library|hand|instant|sorcery)\b/.test(phrase.replace(/\b(?:than|equal to) this card's\b/g, '').replace(/\bwith (?:a morph ability|morph abilities)\b/g, ''))) return { skip: 'not-a-permanent' };
  if (/^(?:players?|opponents?)\b|(?:\bor|\band\/or|,)\s+(?:another\s+)?(?:players?|opponents?)\b/.test(phrase)) return { skip: 'not-a-permanent' };
  if (!opts.plural && /\b(?:creatures|artifacts|enchantments|lands|planeswalkers|permanents)\b/.test(phrase)) return { skip: 'plural-target' };
  // ("Up to one other target creature": classifyTargets only, so a singular unit reads as before.)
  return { layer: true, phrase, excludeSource: /\banother $/.test(before) || /^other /.test(phrase) || (!!opts.each && /\bother $/.test(before)), targetIndex: idx, rules, attach: attaches };
}
/* The rules about attacking, blocking and being targeted that the site keeps as traits (the
   "Can't …" rules of cards-parser.js), said of the target: in its own sentence ("Target creature
   gets +2/+0 and can't be blocked this turn"), or in the next one through a pronoun ("… It can't
   block this turn"). Each is returned as its words, lower-case: "can't block", "can't attack or block". */
const CANT_RULE_RE = /^can't (?:attack|block|be blocked|be the targets?|become untapped)\b/;
function cantRulesOf(verbAfter, plural) {
  const sentences = verbAfter.split(/\.\s*/);
  const words = [sentences[0]];
  const pronoun = plural ? /^(?:until end of turn,\s*)?(?:they|those (?:creatures|permanents))\s+/ : /^(?:until end of turn,\s*)?(?:it|that (?:creature|permanent))\s+/;
  if (sentences[1] && pronoun.test(sentences[1])) words.push(sentences[1].replace(pronoun, ''));
  const out = [];
  for (const w of words) {
    // ("… gets +2/+0 and can't be blocked", "can't block, and …": the rule's own verb after "and".)
    for (const m of w.matchAll(/(?:^|\band\s+|,\s+)(can't (?:attack or block|attack|block|be blocked|be the targets?|become untapped))\b/g)) {
      const r = m[1].replace(/targets$/, 'target');
      if (!out.includes(r)) out.push(r);
    }
  }
  return out;
}
/* The requirements said of the target ("attacks this turn if able", "blocks this creature this turn
   if able", "must be blocked this turn if able"), in its own sentence or the next one through a
   pronoun (Provoke: "Untap target creature you don't control. That creature blocks this turn if
   able"), as "verb…if able" (missingRules: the site's trait begins and ends so). "Blocks it" is
   "blocks @it if able": whether "it" is the card is judged with the ability's text (itIsTheCard). An
   object the site cannot name ("blocks that Wolf", "attacks that player") is not a rule it keeps.
   ("You may have target creature block it": the verb is not inflected.) */
const REQUIREMENT_RE = /(?:^|\band\s+|,\s+)(attacks or blocks|attack or block|attacks|attack|blocks|block|must be blocked)\b([^.;,]*?)\s*\bif able\b/;
function requirementRulesOf(verbAfter) {
  const sentences = verbAfter.split(/\.\s*/);
  const words = [sentences[0]];
  const pronoun = /^(?:until end of turn,\s*)?(?:it|that (?:creature|permanent))\s+/;
  if (sentences[1] && pronoun.test(sentences[1])) words.push(sentences[1].replace(pronoun, ''));
  const out = [];
  for (const w of words) {
    // ("Target creature with defender can attack this turn as though it didn't have defender": Assault Formation.)
    if (/\bcan attack\b[^.;]*? as though it didn't have defender\b/.test(w)) out.push("can attack as though it didn't have defender");
    const m = w.match(REQUIREMENT_RE);
    if (!m) continue;
    const mid = m[2].replace(/\b(?:this turn|until end of turn|(?:this|that) combat|until your next turn)\b/g, '').replace(/\s+/g, ' ').trim();
    if (/\b(?:that|those|chosen|target)\b/.test(mid)) continue;
    const verb = m[1] === 'must be blocked' ? 'must be blocked' : /or block/.test(m[1]) ? 'attacks or blocks' : /^attack/.test(m[1]) ? 'attacks' : 'blocks';
    const r = /^(?:it|them)$/.test(mid) ? verb + ' @it if able' : verb + '…if able';
    if (!out.includes(r)) out.push(r);
  }
  return out;
}
/* "Doesn't untap during its controller's (next) untap step", said of the target in its own sentence
   ("Target permanent doesn't untap …" — Ajani Vengeant) or the next one through a pronoun ("Tap
   target creature. It doesn't untap …", "Those creatures don't untap …"): the site keeps it as a
   trait naming whose step, so it is "doesn't untap during…[next ]untap step" (missingRules). Only
   a step the board knows: its controller's, theirs, yours; not "target player's". */
function untapRulesOf(verbAfter, plural) {
  const sentences = verbAfter.split(/\.\s*/);
  const words = [sentences[0]];
  const pronoun = plural ? /^(?:until end of turn,\s*)?(?:they|those (?:creatures|permanents|lands|artifacts))\s+/ : /^(?:until end of turn,\s*)?(?:it|that (?:creature|permanent|land|artifact))\s+/;
  if (sentences[1] && pronoun.test(sentences[1])) words.push(sentences[1].replace(pronoun, ''));
  const out = [];
  for (const w of words) {
    const m = w.match(/(?:^|\band\s+|,\s+)(?:doesn't|don't|does not|do not) untap during (its controller's|their controllers?'s?|your|their) (next )?untap steps?\b/);
    if (!m) continue;
    const r = "doesn't untap during…" + (m[2] ? 'next ' : '') + 'untap step';
    if (!out.includes(r)) out.push(r);
  }
  return out;
}
// The count of "any number of target …" (classifyTargets).
const ANY_NUMBER = 'any';
// The plural of LATER_PRONOUN_EFFECT: "Untap up to two target creatures. They gain haste" / "Those
// creatures each get +1/+1", in the very next sentence ("Tap up to two target creatures. … Create a
// 1/1 Eldrazi Scion token. It has …": the token is "it").
// ("Choose any number of target creatures. Each of those creatures gains persist" - Cauldron Haze.)
const LATER_PLURAL_PRONOUN_EFFECT = /^[^.]*\.\s+(?:until end of turn,\s*)?(?:(?:they|those (?:creatures|permanents|lands|artifacts))\s+(?:each\s+)?(?:also\s+)?(?:gain|have|become|lose|get|are(?! now attacking)|can't (?:attack|block|be blocked|become untapped)|don't untap during)|each of (?:those (?:creatures|permanents|lands|artifacts)|them)\s+(?:also\s+)?(?:gains|has|becomes|loses|gets|is))\b/;

/* A unit whose text names more than one target, or "up to N target …" (`origin`, which is also the
   first part of every skip reason it returns). Each target is read on its own (classifyAt) and how
   many it allows from the words before it ("up to two", "up to one", "two", none). Only the targets
   that are the subject of a continuous effect count; a one-shot target ("Destroy target land. Up to
   two target creatures can't block") is not one the site models:
     one target, of one             -> a singular unit (the single picker), read as before;
     one target, of N >= 2          -> { targets: [t], expectKind: 'multi', maxTargets: N }
                                       ("Up to two target creatures each get +1/+1");
     K >= 2 targets, each of one    -> { targets: [t1 … tK], expectKind: 'slotted' }, slot k being the
                                       k-th target of the text ("Target creature gets +2/+0 and
                                       target creature an opponent controls gets -2/-0");
     anything else                  -> skipped.
   Each t is { phrase, excludeSource, targetIndex, plural, sourceNotJudged }. "Another target
   creature" after an earlier target means one other than that target, which the audit does not
   check; whether the source may be chosen is then not judged (sourceNotJudged). */
function classifyTargets(text, origin) {
  const t0 = String(text || '').replace(/’/g, "'");
  // ("Target creature you control gains …. If this spell was kicked, instead any number of target creatures …", Divine Resilience: as cast, not kicked.)
  // (Masked to the same length, so offsets are offsets into the text.)
  const lower = t0.replace(/ If this spell was [^.,]*, instead (?:any number of|up to \w+|two|three) target [^.]*\./gi, (q) => ' '.repeat(q.length)).replace(/["“][^"”]*["”]/g, (q) => 'q'.repeat(q.length)).toLowerCase();
  const hits = [...lower.matchAll(/\btarget\b/g)].map(m => m.index);
  const skip = (why) => ({ skip: origin + ': ' + why });
  if (!hits.length) return skip('targets-verb');
  const layers = [], reasons = [];
  for (let k = 0; k < hits.length; k++) {
    const idx = hits[k], before = lower.slice(0, idx);
    let count = 1, m;
    if ((m = before.match(/\bup to (\w+) (?:other )?$/))) count = m[1] === 'x' ? X_VALUE : (WORD_COUNT[m[1]] || parseInt(m[1], 10) || 0);
    // ("Any number of target creatures": as many picks as the site offers, at least two.)
    else if (/\bany number of (?:other )?$/.test(before)) count = ANY_NUMBER;
    else if (/\beach $/.test(before)) return skip('each-target');
    else if (/\bany (?:other )?$/.test(before)) { reasons.push('any-target'); continue; }
    else if ((m = before.match(new RegExp('\\b(' + NUMBER_WORDS + ') (?:other )?$')))) count = m[1] === 'x' ? X_VALUE : (WORD_COUNT[m[1]] || parseInt(m[1], 10) || 0);
    if (!count) return skip('count-not-read');
    // "Creatures target player controls get -1/-1": the player picker decides a group.
    if (/^\s+(?:player|opponent)s? controls\b/.test(lower.slice(idx + 6))) return skip('player-group');
    const r = classifyAt(lower, idx, k + 1 < hits.length ? hits[k + 1] : lower.length, { plural: count === ANY_NUMBER || count > 1, each: true });
    if (r.skip === 'possessive-target') return skip('possessive-target');
    if (!r.layer) { reasons.push(r.skip); continue; }
    layers.push({ phrase: r.phrase, excludeSource: r.excludeSource, targetIndex: r.targetIndex, count, rules: r.rules, attach: r.attach,
      plural: count === ANY_NUMBER || count > 1, sourceNotJudged: r.excludeSource && /\b(?:an)?other $/.test(before) && layers.length + reasons.length > 0 });
  }
  if (!layers.length) {
    const why = [...new Set(reasons)];
    return skip(why.length === 1 ? why[0] : why.includes('one-shot-action') ? 'one-shot-action' : why.sort().join('+'));
  }
  if (layers.length === 1 && layers[0].count === 1 && !layers[0].sourceNotJudged) {
    const t = layers[0];
    return { singular: true, phrase: t.phrase, excludeSource: t.excludeSource, targetIndex: t.targetIndex, rules: t.rules, attach: t.attach, origin };
  }
  if (layers.length === 1) {
    const t = layers[0];
    if (t.count === 1) return skip('another-of-one-shot-target');
    return { targets: [t], expectKind: 'multi', maxTargets: t.count, origin };
  }
  if (layers.some(t => t.count !== 1)) return skip('several-targets-of-several');
  return { targets: layers, expectKind: 'slotted', origin };
}

/* Does the text outside the target's own clause also name the source or a group? Kept as one
   small function so it can be tuned: { source, group }. */
const SELF_WORDS = /\bthis (?:creature|permanent|card|artifact|enchantment|land|token|vehicle|equipment|aura|planeswalker|spell|saga|class)\b|~/;
const GROUP_WORDS = /(?<!for )\beach (?:other )?(?:creature|permanent|artifact|land|enchantment|planeswalker)\b|\b(?:all|every) (?:other )?(?:creatures|permanents|artifacts|lands|enchantments|planeswalkers)\b|\bother (?:\w+ )?(?:creatures|permanents|artifacts|lands|enchantments)\b|\b\w+s you control (?:get|have|gain|don't untap)\b/;
function mixedSubject(text, targetIndex, cardName, isSpell) {
  const lower = String(text).replace(/’/g, "'").replace(/["“][^"”]*["”]/g, 'QUOTED').toLowerCase()
    // "… for as long as this creature remains tapped" says how long, not who (same length kept:
    // targetIndex is an offset into the text).
    .replace(/\bfor as long as [^.;]*/g, (d) => ' '.repeat(d.length));
  // Clauses: sentences, then "and" / "then" / ";" within them.
  const clauses = [];
  const re = /[^.;]+/g;
  let m;
  while ((m = re.exec(lower))) {
    let off = m.index;
    for (const piece of m[0].split(/(\s+and\s+|,\s*then\s+|\s+then\s+)/)) {
      if (/^(?:\s+and\s+|,\s*then\s+|\s+then\s+)$/.test(piece)) { off += piece.length; continue; }
      clauses.push({ start: off, end: off + piece.length, text: piece });
      off += piece.length;
    }
  }
  const own = clauses.find(c => targetIndex >= c.start && targetIndex < c.end);
  const others = clauses.filter(c => c !== own);
  const names = [String(cardName || '').toLowerCase()];
  const comma = names[0].indexOf(',');
  if (comma > 0) names.push(names[0].slice(0, comma));
  const mentionsName = (s) => names.some(n => n.length > 2 && s.includes(n));
  const itBefore = own ? clauses.filter(c => c.end <= own.start).some(c => /\bit(?:s)?\b/.test(c.text)) : false;
  return {
    // A spell is not on the battlefield, so "this spell" and its own name name nothing a target could be.
    source: !isSpell && (others.some(c => SELF_WORDS.test(c.text) || mentionsName(c.text)) || itBefore),
    group: others.some(c => GROUP_WORDS.test(c.text)),
  };
}

/* A unit whose text also names its source (mixed.source), with the source picked as its own target:
   whatever the source gains then may come from the words about the source as well as from the
   target's, so a pick that changed the source is not judged either way (neither a change of the
   target nor a no-op: "Target creature gets -1/-1 … Put a +1/+1 counter on this creature",
   Stensian Sanguinist, Zack Fair). A pick that changed nothing at all is still a no-op. */
function selfPickUnjudged(mixed, tid, changed, ctx) {
  return !!(mixed && mixed.source && tid === ctx.sourceId && changed.some(c => c.id === tid));
}

/* The entries of the source's application log that change it, one key per effect: layer, effect
   source, timestamp, reason, changes. null when the source is no permanent (a spell). */
function sourceChangeKeys(ctx) {
  const p = Battlefield.getPermById(ctx.sourceId);
  if (!p || !_isPermanent(p)) return null;
  const ev = evaluatePermanent(p, Battlefield.permanents, Battlefield.effects, p.id);
  const keys = new Set();
  for (const L of (ev && ev.layers) || []) {
    for (const a of L.applicationLog || []) {
      if (a.changes && a.changes.length) keys.add([L.id, a.sourceId, a.timestamp, a.reason, JSON.stringify(a.changes)].join('|'));
    }
  }
  return { keys, ts: p.timestamp };
}

/* The pick changed the source only through the card's own text, read off the board the pick made:
   Tide Shaper's trigger makes an opponent's land an Island, and its own "This creature gets +1/+1
   as long as an opponent controls an Island" then applies (CR 613: the static is the card's, not the
   fired ability's). True when every effect that newly changes the source, or no longer does, is
   one the card is the source of at the card's own timestamp, so none is the fired unit's (a fired
   ability has a timestamp of its own). `base`: sourceChangeKeys before the pick. */
function sourceChangedByOwnText(ctx, base) {
  if (!base) return false;
  const now = sourceChangeKeys(ctx);
  if (!now) return false;
  // (An Equipment attached gets a new timestamp, and so do its effects: The Aetherspark.)
  const own = new Set(Battlefield.effects.filter(e => e.sourceId === ctx.sourceId).map(e => Number(e.timestamp)));
  const diff = [...now.keys].filter(k => !base.keys.has(k)).concat([...base.keys].filter(k => !now.keys.has(k)));
  return diff.length > 0 && diff.every(k => {
    const f = k.split('|');
    return f[1] === String(ctx.sourceId) && (Number(f[2]) === Number(base.ts) || own.has(Number(f[2])));
  });
}

/* The ability changed its own card with no target picked ("Target creature gets -X/-X and this
   creature gets +X/+0", Drana, Kalastria Bloodchief; Fleshformer), but with another permanent
   picked the card is back as it was: the source's half followed the pick. Picking the card itself
   is not judged. A finding whatever mixedSubject says, as mixed-subject only stops the source's
   changes from counting against the target. */
function sourceChangeLost(ctx, noTargetChanged, tid, changed) {
  return tid !== ctx.sourceId && noTargetChanged.some(c => c.id === ctx.sourceId) && !changed.some(c => c.id === ctx.sourceId);
}

/* Does an Aura's, Equipment's or Vehicle's text give a continuous effect to a group of permanents
   besides the one it is attached to (or that crews it)? `rest` is the text without its Enchant /
   Equip / Crew lines. Only static lines count (a trigger or an activated ability is not applied
   when the card is attached), and only a group that is the subject of a clause: "Other creatures
   you control get -1/-1", "All creatures able to block enchanted creature do so", "As long as
   equipped creature is tapped, tapped creatures you control get +2/+0", "Pirates you control get
   +1/+0". Not a group that is only counted ("gets +1/+1 for each creature you control"), a
   trigger's or an activated ability's ("Whenever equipped creature attacks, creatures you control
   get …", "Sacrifice this Aura: … and other creatures … gain flying"), damage ("All damage that
   would be dealt to enchanted creature …"), or words like "each combat", "all abilities". */
const GROUP_NOUN_RE = /\b(?:all|each|every|other)\b.*\b(?:creatures?|permanents?|artifacts?|lands?|enchantments?|planeswalkers?|equipment|auras?|vehicles?|mounts?|tokens?|battles?)\b/;
const GROUP_PLURAL_RE = /\b(?:creatures|permanents|artifacts|lands|enchantments|planeswalkers|auras|vehicles|mounts|tokens|battles)\b|\b(?:[\w'-]+s|equipment) (?:you control|you don't control|your opponents control|an opponent controls|opponents control|each player controls|defending player controls)\b/;
const CLAUSE_VERB_RE = /\b(?:gets?|have|has|gains?|loses?|can't|cannot|don't|doesn't|attacks?|blocks?|are|is|becomes?|enters?)\b/;
function staticGroupSubject(rest) {
  const t = String(rest).replace(/["“][^"”]*["”]/g, 'QUOTED').toLowerCase().replace(/’/g, "'");
  for (let line of t.split('\n')) {
    line = line.trim().replace(/^[^—.:]{1,40} — /, '');                   // an ability word
    if (/^(?:when|whenever|at)\b/.test(line) || line.includes(':')) continue;   // triggered / activated
    for (let s of line.split(/\.\s*/)) {
      s = s.trim().replace(/^(?:(?:for as long as|as long as|as|during|if|until)\b[^,]*,\s*)+/, '');
      if (/^this effect\b/.test(s)) continue;           // "This effect doesn't remove Auras and Equipment you control …
      for (const clause of s.split(/,\s*and\s+|\s+and\s+/)) {
        const v = CLAUSE_VERB_RE.exec(clause);
        if (!v) continue;
        const subj = clause.slice(0, v.index).trim();
        if (!subj || /\b(?:spells?|cards?|damage)\b/.test(subj)) continue;
        if (/^(?:enchanted|equipped|fortified|this|~|it|its|that|target|the|a|an)\b/.test(subj)) continue;
        if (GROUP_NOUN_RE.test(subj) || GROUP_PLURAL_RE.test(subj)) return clause;
      }
    }
  }
  return null;
}

/* ═════════════════════════ The independent phrase interpreter ═════════════════════════ */
/* Closed vocabulary; never calls the parser. A word outside it makes the whole phrase "not
   understood". TypeCatalog (data) is used only to recognise a subtype word. */

const COLOR_CODES = { white: 'W', blue: 'U', black: 'B', red: 'R', green: 'G' };
const SUPERTYPE_WORDS = new Set(['legendary', 'basic', 'snow']);
let SUBTYPE_WORDS = null;
function subtypeWords() {
  if (SUBTYPE_WORDS) return SUBTYPE_WORDS;
  SUBTYPE_WORDS = new Set();
  for (const k of ['creatureTypes', 'landTypes', 'artifactTypes', 'enchantmentTypes', 'planeswalkerTypes']) {
    for (const w of (TypeCatalog[k] || [])) SUBTYPE_WORDS.add(String(w).toLowerCase());
  }
  // Words that are also plain vocabulary here stay vocabulary.
  for (const w of [...PERMANENT_NOUNS, 'token', 'tapped', 'untapped', 'attacking', 'blocking']) SUBTYPE_WORDS.delete(w);
  return SUBTYPE_WORDS;
}

const cap1 = (w) => w.charAt(0).toUpperCase() + w.slice(1);
const hasCI = (arr, w) => (arr || []).some(x => String(x).toLowerCase() === w);
function traitsOf(st, perm) { return (st && st.traits) || perm.traits || []; }
function stateColors(st) {
  return (st.colors || []).map(c => { const l = String(c).toLowerCase(); return COLOR_CODES[l] || String(c).toUpperCase(); });
}
function keywordsOf(st) {
  const out = [];
  for (const line of (st.abilities || [])) for (const piece of String(line).split(/,\s*|\s+and\s+/)) out.push(piece.trim().toLowerCase());
  return out;
}
function hasKeyword(st, kw) { return keywordsOf(st).some(a => a === kw || a.startsWith(kw + ' ')); }

// One word of a head item -> { kind: 'adj' | 'noun', test(st, perm) } or null.
function wordConstraint(w, negated) {
  let c = null;
  if (COLOR_CODES[w]) c = { kind: 'adj', test: (st) => stateColors(st).includes(COLOR_CODES[w]) };
  else if (w === 'colorless') c = { kind: 'adj', test: (st) => stateColors(st).length === 0 };
  else if (w === 'multicolored') c = { kind: 'adj', test: (st) => stateColors(st).length >= 2 };
  else if (w === 'monocolored') c = { kind: 'adj', test: (st) => stateColors(st).length === 1 };
  else if (SUPERTYPE_WORDS.has(w)) c = { kind: 'adj', test: (st) => hasCI(st.supertypes, w) };
  else if (w === 'token') c = { kind: 'adj', test: (st, p) => !!p.isToken };
  else if (w === 'face-down') c = { kind: 'adj', test: (st, p) => !!p.isFaceDown };
  else if (w === 'face-up') c = { kind: 'adj', test: (st, p) => !p.isFaceDown };
  else if (w === 'attacking') c = { kind: 'adj', test: (st, p) => traitsOf(st, p).includes('Attacking') };
  else if (w === 'blocking') c = { kind: 'adj', test: (st, p) => traitsOf(st, p).includes('Blocking') };
  else if (w === 'tapped') c = { kind: 'adj', test: (st, p) => !!p.tapped || traitsOf(st, p).includes('Tapped') };
  else if (w === 'untapped') c = { kind: 'adj', test: (st, p) => !(p.tapped || traitsOf(st, p).includes('Tapped')) };
  else if (w === 'blocked') c = { kind: 'adj', test: (st, p) => traitsOf(st, p).includes('Blocked') };
  else if (w === 'equipped') c = { kind: 'adj', test: (st, p) => traitsOf(st, p).includes('Equipped') };
  else if (w === 'enchanted') c = { kind: 'adj', test: (st, p) => traitsOf(st, p).includes('Enchanted') };
  // CR 700.9: a counter on it, an Equipment attached, or an Aura its controller controls.
  else if (w === 'modified') c = { kind: 'adj', test: (st, p) => anyCounter(st, p) > 0 || traitsOf(st, p).includes('Equipped') || traitsOf(st, p).includes('Enchanted') };
  // CR 700.6: legendary, artifact or Saga.
  else if (w === 'historic') c = { kind: 'adj', test: (st) => hasCI(st.supertypes, 'legendary') || hasCI(st.types, 'artifact') || hasCI(st.subtypes, 'saga') };
  // "Target 1/1 creature" (Aegis of the Meek).
  else if (/^\d+\/\d+$/.test(w)) { const [pw, tg] = w.split('/').map(Number); c = { kind: 'adj', test: (st, p) => statValue(st, p, 'power') === pw && statValue(st, p, 'toughness') === tg }; }
  else if (w === 'commander') c = { kind: 'noun', test: (st, p) => !!(p.isCommander || st.isCommander) };
  else if (w === 'permanent') c = { kind: 'noun', test: () => true };
  else if (PERMANENT_NOUNS.has(w)) c = { kind: 'noun', test: (st) => hasCI(st.types, w) };
  else if (subtypeWords().has(w)) c = { kind: 'noun', test: (st) => hasCI(st.subtypes, w) || (!!st.isAllCreatureTypes && hasCI([...TypeCatalog.everyCreatureType()], w)) };
  if (c && negated) { const t = c.test; c = { kind: 'adj', test: (st, p) => !t(st, p) }; }
  return c;
}

// "Up to two target creatures / Elves / Zombies": the singular of a plural word, by the audit's own
// rules (not the parser's helper). Tried only for a target of more than one.
const IRREGULAR_SINGULAR = { elves: 'elf', dwarves: 'dwarf', wolves: 'wolf', mice: 'mouse', oxen: 'ox', werewolves: 'werewolf', men: 'man', octopuses: 'octopus', fungi: 'fungus' };
function singularForms(w) {
  if (IRREGULAR_SINGULAR[w]) return [IRREGULAR_SINGULAR[w]];
  const out = [];
  if (/ies$/.test(w)) out.push(w.slice(0, -3) + 'y');
  if (/(?:ch|sh|ss|x)es$/.test(w)) out.push(w.slice(0, -2));
  if (/s$/.test(w) && !/ss$/.test(w)) out.push(w.slice(0, -1));
  return out;
}

function parseHeadItem(words, unknown, plural) {
  const adj = [], noun = [];
  // CR 205.3m: one creature type is two words long.
  const joined = [];
  for (let i = 0; i < words.length; i++) {
    if (words[i] === 'time' && /^lords?$/.test(words[i + 1] || '')) { joined.push('time lord'); i++; } else joined.push(words[i]);
  }
  for (const w of joined) {
    let neg = false, base = w;
    const m = w.match(/^non-?(.+)$/);
    if (m) { neg = true; base = m[1]; }
    let c = wordConstraint(base, neg);
    if (!c && plural) for (const sg of singularForms(base)) { c = wordConstraint(sg, neg); if (c) break; }
    if (!c) { unknown.push(w); continue; }
    (c.kind === 'noun' ? noun : adj).push(c.test);
  }
  // "Target token you control" (Halsin): a token is a permanent.
  if (!noun.length && (words.includes('token') || (plural && words.includes('tokens')))) noun.push(() => true);
  return { adj, noun };
}

/* Which player "that player" / "they" is, read from the words before the target: a trigger on
   an opponent's event ("each opponent's upkeep", "an opponent becomes the monarch", "for each
   opponent"), or on the player your permanent attacks or deals combat damage to, means an opponent
   ('opponent'). Anything else ("each player's upkeep", "a player") can be any player (null). */
function thatPlayerReading(before) {
  const s = String(before || '').toLowerCase().replace(/’/g, "'");
  if (/\b(?:each|an|target|for each) opponent\b|\bopponent's\b/.test(s)) return 'opponent';
  if (/\b(?:this \w+|~|you control) (?:deals?|deal) (?:combat )?damage to a player\b/.test(s)) return 'opponent';
  if (/\b(?:this \w+|~|you control) attacks? a player\b/.test(s)) return 'opponent';
  // ("Whenever you attack a player, goad target creature that player controls" — Seifer.)
  if (/\byou attack a player\b/.test(s)) return 'opponent';
  return null;
}

// "… the number of Vampires you control", "… the number of treasure counters on this enchantment":
// counted on the board before the unit fired. Returns a function (ctx) => number, or null.
function boardCount(words) {
  let m;
  if ((m = words.match(/^the number of ([a-z+/-]+?) counters on this \w+$/))) {
    const kind = m[1];
    return (ctx) => { const st = ctx.preStates.get(ctx.sourceId); const p = Battlefield.getPermById(ctx.sourceId) || {}; return counterCount(st, p, kind); };
  }
  if ((m = words.match(/^the number of ([a-z-]+?)s? you control$/))) {
    const c = wordConstraint(m[1].replace(/ie$/, 'y'), false) || wordConstraint(m[1], false);
    if (!c) return null;
    return (ctx) => ctx.universe.filter(p => { const st = ctx.preStates.get(p.id); return st && ctrlOf(st, p) === ctx.sourceCtrl && c.test(st, p); }).length;
  }
  return null;
}

const allOf = (tests) => (st, p) => tests.every(t => t(st, p));

// Returns { test(st, perm, ctx), excludeSource } or { unknown: [words] }.
// `env`: { before } — the unit's words before the target, for "that player".
function interpretPhrase(phrase, env) {
  const unknown = [];
  let s = String(phrase).toLowerCase().replace(/\s+/g, ' ').trim()
    // "Target creature of their choice" (Death Match): who chooses, not what.
    .replace(/ of their choice$/, '')
    // "… with power less than or equal to the number of +1/+1 counters removed this way" (Simic
    // Manipulator): a number the cost chose, which the site asks for as X.
    .replace(/\b(power|toughness|mana value) less than or equal to the number of [\w+\/-]+ counters removed(?: this way)?$/, '$1 x or less')
    .replace(/\b(power|toughness|mana value) x\b/g, '$1 ' + X_VALUE);
  let excludeSource = false;
  s = s.replace(/^(?:another|other) /, () => { excludeSource = true; return ''; });
  const cut = s.search(/ (?:you control|you don't control|you neither own|you own|an opponent controls|your opponents control|that player controls|that opponent controls|they control|defending player controls|the active player|controlled by an? (?:player|opponent) who|that attacked|that blocked|that crewed it|that share a creature type|of the chosen type|other than|that isn't|whose controller|attacking the same|attached to |blocked by|with |without )/);
  const head = cut >= 0 ? s.slice(0, cut) : s;
  let tail = cut >= 0 ? s.slice(cut).trim() : '';

  // Head: items joined by "or" / commas; an item is the AND of its words. "Nonartifact, nonblack
  // creature", "noncreature, nonland permanent": a leading item of "non-" words only is part of
  // the next one.
  // ("Creatures and/or planeswalkers" - Mass Manipulation - is either.)
  const rawItems = head.split(/\s*,\s*(?:or\s+)?|\s+(?:and\/)?or\s+/).map(x => x.trim()).filter(Boolean);
  for (let i = rawItems.length - 2; i >= 0; i--) {
    if (rawItems[i].split(' ').every(w => /^non-?[a-z]/.test(w)) && new RegExp('\\b' + rawItems[i] + '\\s*,\\s*' + rawItems[i + 1].split(' ')[0]).test(head)) {
      rawItems.splice(i, 2, rawItems[i] + ' ' + rawItems[i + 1]);
    }
  }
  const items = rawItems.map(x => parseHeadItem(x.split(' '), unknown, !!(env && env.plural)));
  if (!items.length) unknown.push('(nothing)');
  let headTest = null;
  if (items.length) {
    const last = items[items.length - 1];
    const adjOnly = items.slice(0, -1).filter(i => !i.noun.length);
    if (adjOnly.length) {
      // "attacking or blocking creature": the leading items are adjectives of the last one.
      if (!last.noun.length || !last.adj.length || adjOnly.length !== items.length - 1) unknown.push('(adjective list)');
      else {
        const alts = [...adjOnly.map(i => allOf(i.adj)), allOf(last.adj)];
        const nounTest = allOf(last.noun);
        headTest = (st, p) => alts.some(a => a(st, p)) && nounTest(st, p);
      }
    } else {
      if (items.some(i => !i.noun.length)) unknown.push('(no noun)');
      const alts = items.map(i => allOf([...i.adj, ...i.noun]));
      headTest = (st, p) => alts.some(a => a(st, p));
    }
  }

  // Tail clauses, in any order.
  const clauseTests = [];
  let guard = 0;
  while (tail && guard++ < 10) {
    let m;
    if ((m = tail.match(/^you control\b\s*/))) { clauseTests.push((st, p, ctx) => ctrlOf(st, p) === ctx.sourceCtrl); tail = tail.slice(m[0].length); continue; }
    if ((m = tail.match(/^(?:you don't control|an opponent controls|your opponents control)\b\s*/))) { clauseTests.push((st, p, ctx) => ctrlOf(st, p) !== ctx.sourceCtrl); tail = tail.slice(m[0].length); continue; }
    // ("Target permanent you neither own nor control" — Conjured Currency.)
    if ((m = tail.match(/^you neither own nor control\b\s*/))) { clauseTests.push((st, p, ctx) => (p.owner || 'player_0') !== ctx.sourceCtrl && ctrlOf(st, p) !== ctx.sourceCtrl); tail = tail.slice(m[0].length); continue; }
    if ((m = tail.match(/^you own but don't control\b\s*/))) { clauseTests.push((st, p, ctx) => (p.owner || 'player_0') === ctx.sourceCtrl && ctrlOf(st, p) !== ctx.sourceCtrl); tail = tail.slice(m[0].length); continue; }
    // "Target creature that player controls": see thatPlayerReading.
    if ((m = tail.match(/^(?:that player controls|they control)\b\s*/))) {
      if (thatPlayerReading(env && env.before) === 'opponent') clauseTests.push((st, p, ctx) => ctrlOf(st, p) !== ctx.sourceCtrl);
      tail = tail.slice(m[0].length); continue;
    }
    // "For each opponent, goad up to one target creature that opponent controls" (Havoc Eater).
    if ((m = tail.match(/^that opponent controls\b\s*/))) { clauseTests.push((st, p, ctx) => ctrlOf(st, p) !== ctx.sourceCtrl); tail = tail.slice(m[0].length); continue; }
    // Words about a player the board cannot name: "… the active player has controlled continuously
    // since the beginning of the turn" (Norritt), "… controlled by a player who was dealt combat
    // damage by three or more Pirates this turn" (Admiral Beckett Brass). Any player's.
    if ((m = tail.match(/^(?:the active player|controlled by an? (?:player|opponent) who)\b.*$/))) { tail = ''; continue; }
    // "Target creature that attacked you this turn" (Jabari's Influence), "… that attacked / blocked
    // this turn": the combat the board marks.
    if ((m = tail.match(/^that attacked you(?: this turn)?\b\s*/))) {
      clauseTests.push((st, p, ctx) => traitsOf(st, p).includes('Attacking') && ctrlOf(st, p) !== ctx.sourceCtrl);
      tail = tail.slice(m[0].length); continue;
    }
    if ((m = tail.match(/^that (attacked|blocked)(?: this turn)?\b\s*/))) {
      const tr = m[1] === 'attacked' ? 'Attacking' : 'Blocking';
      clauseTests.push((st, p) => traitsOf(st, p).includes(tr));
      tail = tail.slice(m[0].length); continue;
    }
    // "Target nonlegendary creature that crewed it this turn" (Mindlink Mech): the board keeps no
    // record of who crewed, but only creatures you control can crew (CR 702.122a).
    if ((m = tail.match(/^that crewed it(?: this turn)?\b\s*/))) { clauseTests.push((st, p, ctx) => ctrlOf(st, p) === ctx.sourceCtrl); tail = tail.slice(m[0].length); continue; }
    // "Two target creatures you control that share a creature type" (Secret Tunnel): one that
    // shares a creature type with another the rest of the words allow (read on the board before).
    if ((m = tail.match(/^that share a creature type\b\s*/))) {
      const before = clauseTests.slice(), head = () => headTest;
      clauseTests.push((st, p, ctx) => [...(ctx.preStates || new Map()).entries()].some(([id, q]) => {
        if (id === p.id || !q) return false;
        const qp = Battlefield.getPermById(id);
        if (!qp || !(head() ? head()(q, qp) : true) || !before.every(t => t(q, qp, ctx))) return false;
        return (st.subtypes || []).some(t => hasCI(q.subtypes, String(t).toLowerCase()));
      }));
      tail = tail.slice(m[0].length); continue;
    }
    // "Target creature you control of the chosen type" (Mirror of the Forebears): with no type
    // chosen on the card, any.
    if ((m = tail.match(/^of the chosen type\b\s*/))) {
      clauseTests.push((st, p, ctx) => { const src = Battlefield.getPermById(ctx.sourceId) || {}; const owner = Battlefield.getPermById(src.abilitySourceId) || src; const t = owner.chosenCreatureType || src.chosenCreatureType; return !t || hasCI(st.subtypes, String(t).toLowerCase()); });
      tail = tail.slice(m[0].length); continue;
    }
    // CR 506.2: in a two-player game the defending player is the one being attacked. On the board
    // "your soldier" attacks the opponent, and every attack trigger is one of yours.
    if ((m = tail.match(/^that(?:'s| is| are) (white|blue|black|red|green)(?: or (white|blue|black|red|green))?(?=$|[ ,.])\s*/))) {
      const want = [m[1], m[2]].filter(Boolean).map(c => ({ white: 'W', blue: 'U', black: 'B', red: 'R', green: 'G' })[c]);
      clauseTests.push((st) => want.some(c => stateColors(st).includes(c))); tail = tail.slice(m[0].length); continue;
    }
    if ((m = tail.match(/^defending player controls\b\s*/))) { clauseTests.push((st, p, ctx) => ctrlOf(st, p) !== ctx.sourceCtrl); tail = tail.slice(m[0].length); continue; }
    // "Target creature you control other than this creature" (Hisoka's Guard): "another".
    if ((m = tail.match(/^other than this [a-z-]+\b\s*/))) { clauseTests.push((st, p, ctx) => p.id !== ctx.sourceId); tail = tail.slice(m[0].length); continue; }
    // "Target creature that isn't of the chosen type" (Callous Oppressor): with no type chosen on
    // the card, every creature.
    if ((m = tail.match(/^that isn't of the chosen type\b\s*/))) {
      clauseTests.push((st, p, ctx) => { const src = Battlefield.getPermById(ctx.sourceId) || {}; const t = src.chosenCreatureType; return !t || !hasCI(st.subtypes, String(t).toLowerCase()); });
      tail = tail.slice(m[0].length); continue;
    }
    // "Target creature you control other than enchanted creature" (Due Diligence).
    if ((m = tail.match(/^other than (?:enchanted|equipped) creature\b\s*/))) {
      clauseTests.push((st, p, ctx) => { const src = Battlefield.getPermById(ctx.sourceId) || {}; return !src.targetId || p.id !== src.targetId; });
      tail = tail.slice(m[0].length); continue;
    }
    // "Attacking Vampire that isn't a Demon" (Clavileño).
    if ((m = tail.match(/^that isn't (?:a |an )?([a-z-]+)\b\s*/))) {
      const c = wordConstraint(m[1], true);
      if (!c) { unknown.push('that', "isn't", m[1]); break; }
      clauseTests.push(c.test); tail = tail.slice(m[0].length); continue;
    }
    // "Creature whose controller controls an Island" (Seasinger).
    if ((m = tail.match(/^whose controller controls (?:a |an )([a-z-]+)\b\s*/))) {
      const c = wordConstraint(m[1], false);
      if (!c) { unknown.push('whose', 'controller', m[1]); break; }
      clauseTests.push((st, p, ctx) => ctx.universe.some(q => { const qs = ctx.preStates.get(q.id); return qs && ctrlOf(qs, q) === ctrlOf(st, p) && c.test(qs, q); }));
      tail = tail.slice(m[0].length); continue;
    }
    // "Another target creature attacking the same player or planeswalker" (Kitesail Skirmisher):
    // the trigger's source is attacking, and on a two-player board so is every attacker of yours.
    if ((m = tail.match(/^attacking the same player or planeswalker\b\s*/))) {
      clauseTests.push((st, p, ctx) => traitsOf(st, p).includes('Attacking') && ctrlOf(st, p) === ctx.sourceCtrl);
      tail = tail.slice(m[0].length); continue;
    }
    // "With power less than [or equal to] this creature's power", "… the number of Vampires you control".
    if ((m = tail.match(/^with (power|toughness|mana value) (less than or equal to|less than|greater than or equal to|greater than) (this \w+'s (?:power|toughness|mana value)|the number of [a-z+/ -]+?)(?= you control\b(?! )| an opponent controls| with | without |$)( you control)?\s*/))) {
      const [, stat, rel, what, yc] = m;
      let amount = null;
      const own = what.match(/^this \w+'s (power|toughness|mana value)$/);
      if (own) amount = (ctx) => { const st0 = ctx.preStates.get(ctx.sourceId); return st0 ? statValue(st0, Battlefield.getPermById(ctx.sourceId) || {}, own[1]) : null; };
      else amount = boardCount(what + (yc || ''));
      if (!amount) { unknown.push(...what.split(' ').slice(0, 4)); break; }
      const cmp = { 'less than or equal to': (a, b) => a <= b, 'less than': (a, b) => a < b, 'greater than or equal to': (a, b) => a >= b, 'greater than': (a, b) => a > b }[rel];
      clauseTests.push((st, p, ctx) => { const v = statValue(st, p, stat), n = amount(ctx); return v !== null && n !== null && cmp(v, n); });
      tail = tail.slice(m[0].length); continue;
    }
    // "Enchant creature with another Aura attached to it" (Daybreak Coronet): an Aura other than
    // the source attached to it now.
    if ((m = tail.match(/^with another aura attached to it\s*/))) {
      clauseTests.push((st, p, ctx) => Battlefield.effects.some(e => e.sourceId !== ctx.sourceId && e.targetId === p.id && e.scope === 'targeted' &&
        hasCI((Battlefield.getPermById(e.sourceId) || {}).printedSubtypes, 'aura')));
      tail = tail.slice(m[0].length); continue;
    }
    // "Another target creature with a name sticker on it" (Baaallerina), "… with an art sticker on
    // it" (Proficient Pyrodancer), "… with a sticker on it": a sticker of that kind on it now (CR 123).
    if ((m = tail.match(/^with (?:a|an|one or more) (?:(name|art|ability|power and toughness) )?stickers?(?: on (?:it|them))?\s*/))) {
      const kind = { name: 'name', art: 'art', ability: 'ability', 'power and toughness': 'pt' }[m[1] || ''] || null;
      clauseTests.push((st, p) => ((st && st.stickers) || p.stickers || []).some(x => !kind || x.kind === kind));
      tail = tail.slice(m[0].length); continue;
    }
    // "Up to one target creature with lesser power" (Rangers of Ithilien): than the source's, read
    // on the board before the unit fired.
    if ((m = tail.match(/^with (lesser|greater) (power|toughness|mana value)\s*/))) {
      const [, rel, stat] = m;
      clauseTests.push((st, p, ctx) => {
        const st0 = ctx.preStates.get(ctx.sourceId), src = Battlefield.getPermById(ctx.sourceId) || {};
        const owner = src.abilitySourceId ? ctx.preStates.get(src.abilitySourceId) : null;
        const base = owner || st0;
        const v = statValue(st, p, stat), n0 = base ? statValue(base, Battlefield.getPermById(src.abilitySourceId || ctx.sourceId) || {}, stat) : null;
        return v !== null && n0 !== null && (rel === 'lesser' ? v < n0 : v > n0);
      });
      tail = tail.slice(m[0].length); continue;
    }
    // "Target Aura or Equipment attached to a creature you control" (Halvar, God of Battle): the
    // permanent it is attached to now (the targeted effect it has on that permanent).
    if ((m = tail.match(/^attached to (?:a|an) ([a-z-]+)( you control| an opponent controls| you don't control)?\s*/))) {
      const c = wordConstraint(m[1], false);
      if (!c) { unknown.push('attached', 'to', m[1]); break; }
      const who = (m[2] || '').trim();
      clauseTests.push((st, p, ctx) => {
        const e = Battlefield.effects.find(x => x.sourceId === p.id && x.scope === 'targeted' && x.targetId && !x.selfTarget);
        if (!e) return false;
        const q = Battlefield.getPermById(e.targetId), qs = q && ctx.preStates.get(q.id);
        if (!q || !qs || !c.test(qs, q)) return false;
        if (who === 'you control') return ctrlOf(qs, q) === ctx.sourceCtrl;
        if (who) return ctrlOf(qs, q) !== ctx.sourceCtrl;
        return true;
      });
      tail = tail.slice(m[0].length); continue;
    }
    // "Target creature with flying blocked by this creature" (Whip Vine): the board keeps no record
    // of who blocks whom, but only an attacking creature can be blocked (CR 509.1a), and on the
    // two-player board an opponent's.
    // (And only while the card blocks, the attacker it blocks.)
    if ((m = tail.match(/^blocked by(?: this [a-z-]+)?\b\s*/))) {
      // (The attacker its block is on: blockingId, Battlefield.setBlockedAttacker.)
      clauseTests.push((st, p, ctx) => { const s0 = ctx.preStates.get(ctx.sourceId);
        return traitsOf(st, p).includes('Attacking') && traitsOf(s0, Battlefield.getPermById(ctx.sourceId) || {}).includes('Blocking') && !!s0 && s0.blockingId === p.id; });
      tail = tail.slice(m[0].length); continue;
    }
    if ((m = tail.match(/^with (?:a|an) \+1\/\+1 counter on it\s*/))) { clauseTests.push((st, p) => counterCount(st, p, '+1/+1') > 0); tail = tail.slice(m[0].length); continue; }
    if ((m = tail.match(/^with (?:a|an) counter on it\s*/))) { clauseTests.push((st, p) => anyCounter(st, p) > 0); tail = tail.slice(m[0].length); continue; }
    // "Target creature with a morph ability" (Backslide): morph or megamorph among its abilities now
    // (a face-down creature has none).
    if ((m = tail.match(/^with (?:a morph ability|morph abilities)\s*/))) { clauseTests.push((st) => (st.abilities || []).some(a => /^(?:morph|megamorph)\b/i.test(String(a)))); tail = tail.slice(m[0].length); continue; }
    if ((m = tail.match(/^with (power|toughness|mana value) (\d+) or (less|greater|more)\s*/))) {
      const [, stat, n, dir] = m; const num = Number(n);
      clauseTests.push((st, p) => { const v = statValue(st, p, stat); return v !== null && (dir === 'less' ? v <= num : v >= num); });
      tail = tail.slice(m[0].length); continue;
    }
    // "With base power and toughness 2/2" (Duskana), "with base power 1" (Rapid Augmenter): what is printed, counters and pumps aside.
    if ((m = tail.match(/^with base power (?:and toughness )?(\d+)(?:\/(\d+))?(?= |$)\s*/))) {
      const [, bp, bt] = m;
      clauseTests.push((st, p) => String(p.printedPower) === bp && (bt === undefined || String(p.printedToughness) === bt));
      tail = tail.slice(m[0].length); continue;
    }
    if ((m = tail.match(/^with (power|toughness|mana value) (\d+)\b\s*/))) {
      const [, stat, n] = m; const num = Number(n);
      clauseTests.push((st, p) => statValue(st, p, stat) === num);
      tail = tail.slice(m[0].length); continue;
    }
    if ((m = tail.match(/^(with|without) ((?:[a-z' ]+?)(?:(?:,\s*|\s+or\s+|\s+and\s+)[a-z' ]+?)*)(?= you control| you don't control| an opponent controls| that player controls| they control| defending player controls| with | without | blocked by\b|$)/))) {
      const without = m[1] === 'without';
      const kws = m[2].split(/,\s*(?:or\s+|and\s+)?|\s+or\s+|\s+and\s+/).map(x => x.trim()).filter(Boolean);
      const isAnd = / and /.test(m[2]) && !/ or /.test(m[2]);
      if (!kws.length || !kws.every(k => KEYWORD_SET.has(k))) { unknown.push(...kws.filter(k => !KEYWORD_SET.has(k)), m[1]); break; }
      clauseTests.push((st) => { const hits = kws.map(k => hasKeyword(st, k)); const any = isAnd ? hits.every(Boolean) : hits.some(Boolean); return without ? !any : any; });
      tail = tail.slice(m[0].length).trim(); continue;
    }
    unknown.push(...tail.split(' ').slice(0, 4));
    break;
  }
  if (unknown.length) return { unknown };
  return { test: (st, p, ctx) => headTest(st, p) && clauseTests.every(t => t(st, p, ctx)), excludeSource };
}
function ctrlOf(st, p) { return (st && st.controller) || p.controller || p.owner || 'player_0'; }
function counterCount(st, p, kind) { const c = (st && st.counters) || p.counters || {}; return c[kind] || 0; }
function anyCounter(st, p) { const c = (st && st.counters) || p.counters || {}; return Object.keys(c).reduce((n, k) => n + (c[k] || 0), 0); }
function statValue(st, p, stat) {
  if (stat === 'mana value') return Number(st.manaValue !== undefined ? st.manaValue : (p.manaValue || 0));
  const v = st[stat];
  return typeof v === 'number' ? v : (v !== null && v !== undefined && v !== '' && !isNaN(Number(v)) ? Number(v) : null);
}

/* ═════════════════════════ Firing, as the site does it ═════════════════════════ */

const COLOR_NAME = { W: 'white', U: 'blue', B: 'black', R: 'red', G: 'green' };

function finishPseudo(pseudo) {
  if (!pseudo) return;
  if (pseudo.hasXValue) Battlefield.setXValue(pseudo.id, X_VALUE);
  if (pseudo.needsChosenColor) Battlefield.setChosenColor(pseudo.id, 'red');
  if (pseudo.needsChosenCardType) Battlefield.setChosenCardType(pseudo.id, 'artifact');
  if (pseudo.needsChosenCreatureType) Battlefield.setChosenCreatureType(pseudo.id, 'Goblin');
  if (pseudo.needsChosenLandType) Battlefield.setChosenLandType(pseudo.id, 'Forest');
  if (pseudo.needsChosenParity) Battlefield.setChosenParity(pseudo.id, 'even');
}

// Mirrors ui-abilities.js _fireTriggeredWithText.
function fireTriggeredWithText(permId, abilityIdx, effectText, fullText, finalStates) {
  const pseudo = Battlefield.addTriggeredAbility(permId, abilityIdx, effectText, fullText, finalStates);
  if (pseudo) Battlefield.injectTriggeredExchange(pseudo, permId, effectText);
  if (pseudo) Battlefield.injectTriggeredBecomesLand(pseudo, permId, effectText);
  Battlefield.evaluate();
  return pseudo;
}

// A graveyard for a trigger's graveyard condition: 21 cards of seven card types and eight mana values,
// eight creature cards and eight instant and sorcery cards.
const AUDIT_GRAVEYARD = [].concat(
  [0, 1, 2, 3, 4, 5, 6, 7].map(n => ({ name: 'Graveyard Bear ' + n, type_line: 'Creature — Bear', mana_cost: '', cmc: n, layout: 'normal', oracle_text: '', colors: ['G'], power: '2', toughness: '2' })),
  [1, 2, 3, 4].map(n => ({ name: 'Graveyard Shock ' + n, type_line: 'Instant', mana_cost: '', cmc: n, layout: 'normal', oracle_text: '', colors: ['R'] })),
  [1, 2, 3, 4].map(n => ({ name: 'Graveyard Lesson ' + n, type_line: 'Sorcery — Lesson', mana_cost: '', cmc: n, layout: 'normal', oracle_text: '', colors: ['U'] })),
  [{ name: 'Graveyard Land 1', type_line: 'Land', cmc: 0 }, { name: 'Graveyard Land 2', type_line: 'Land', cmc: 0 },
   { name: 'Graveyard Relic', type_line: 'Artifact', cmc: 3 }, { name: 'Graveyard Aura', type_line: 'Enchantment — Aura', cmc: 2 },
   { name: 'Graveyard Walker', type_line: 'Legendary Planeswalker — Jace', cmc: 4 }].map(c => Object.assign({ mana_cost: '', layout: 'normal', oracle_text: '', colors: [] }, c)));

/* What a click on a triggered ability's "Trigger" button leads to, one entry per distinct way of
   firing it. Mirrors ui-abilities.js fireTriggeredAbility branch for branch. Returns
   [{ label, text, fire() -> pseudo }] or [{ skip }]. */
function triggerPlans(permId, t) {
  const finalStates = Battlefield.getAllFinalStates();
  const fState = finalStates.get(permId);
  if (!fState) return [{ skip: 'no-final-state' }];
  // (fireTriggeredAbility: the trigger limit check - the count is 0 on a fresh board.)
  // fireTriggeredAbility: an "if [condition]," that is false does nothing. It is fired here all the same: the target list is what is judged,
  // and the sweep judges the "if" (triggerIfFace).
  const cond = triggerIf(permId, t.fullText, finalStates);
  // A graveyard condition (threshold, delirium, descend, "eight or more instant and/or sorcery
  // cards": Octavia, Living Thesis; Tooth Collector) is false on the board's empty graveyards:
  // the controller's graveyard is filled as the words ask before the trigger is fired, as a
  // grant's threshold is (auditQuoted).
  if (cond && cond.holds === false && _graveyardCondition(cond.words)) {
    const who = fState.controller || 'player_0';
    for (const gc of AUDIT_GRAVEYARD) Battlefield.addToGraveyard(who, JSON.parse(JSON.stringify(gc)));
    Battlefield._invalidate();
  }
  // fireTriggeredAbility: "choose one —" modes -> openActivateOptionsPopup -> _chooseTriggerMode, which
  // fires t.options[i] with t.fullText and freshly read final states.
  // (Several modes may be chosen, t.severalText: one row for them all, the modes picked in the Modes pop-up.)
  if (t.severalText) {
    const fireWith = (picked) => () => {
      const row = fireTriggeredWithText(permId, t.index, t.severalText, t.fullText, Battlefield.getAllFinalStates());
      pickModes(row, picked);
      return row;
    };
    const plans = t.options.map((opt, i) => ({ label: 'option ' + (i + 1), text: opt, mode: i, fireWith, fire: fireWith([i]) }));
    return ROUNDTRIP ? [...plans, ...t.options.slice(1).map((opt, i) => ({ label: `options ${i + 1}+${i + 2}`, text: t.options[i] + ' + ' + opt, fire: fireWith([i, i + 1]) }))] : plans;
  }
  if (t.options && t.options.length >= 2) {
    return t.options.map((opt, i) => ({ label: 'option ' + (i + 1), text: opt,
      fire: () => fireTriggeredWithText(permId, t.index, opt, t.fullText, Battlefield.getAllFinalStates()) }));
  }
  // fireTriggeredAbility: a vote decided by most votes -> openVotePopup. The first option is taken as the winner.
  const vote = parseVoteOptions(t.effectText);
  if (vote && vote.decidedByMost) {
    const text = resolveVoteText(t.effectText, [vote.options[0]]);
    return [{ label: 'vote ' + vote.options[0], text, fire: () => fireTriggeredWithText(permId, t.index, text, t.fullText, Battlefield.getAllFinalStates()) }];
  }
  // fireTriggeredAbility: "gains protection from the color of your choice" -> openColorChoicePopup; red is chosen.
  if (_colorQuestion(t.effectText)) {
    const text = _colorQuestion(t.effectText)(COLOR_NAME.R);
    return [{ label: '', text, fire: () => fireTriggeredWithText(permId, t.index, text, t.fullText, Battlefield.getAllFinalStates()) }];
  }
  // fireTriggeredAbility: "protection from each of that spell's colors" -> openSpellColorsPopup; red is ticked.
  if (_SPELL_COLORS_RE.test(t.effectText)) {
    const text = _writeSpellColors(t.effectText, ['red']);
    return [{ label: '', text, fire: () => fireTriggeredWithText(permId, t.index, text, t.fullText, Battlefield.getAllFinalStates()) }];
  }
  return [{ label: '', text: t.effectText, fire: () => fireTriggeredWithText(permId, t.index, t.effectText, t.fullText, Battlefield.getAllFinalStates()) }];
}

/* The same for an activated ability: ui-abilities.js fireActivatedAbility. */
function activatedPlans(permId, a) {
  const finalStates = Battlefield.getAllFinalStates();
  const fState = finalStates.get(permId);
  if (!fState) return [{ skip: 'no-final-state' }];
  // (fireActivatedAbility: the activation limit check - the count is 0 on a fresh board.)
  // fireActivatedAbility: the Coven condition (N creatures with different powers).
  const covenMatch = a.effectText.match(/activate\s+only\s+if\s+you\s+control\s+(\w+)\s+or\s+more\s+creatures\s+with\s+different\s+powers/i);
  if (covenMatch) {
    const threshold = _parseWordNumber(covenMatch[1]) || parseInt(covenMatch[1], 10) || 3;
    const srcPerm = Battlefield.getPermById(permId);
    const controller = srcPerm ? (srcPerm.controller || srcPerm.owner || Battlefield.activePlayerId) : Battlefield.activePlayerId;
    const distinctPowers = new Set();
    for (const [pid, st] of finalStates) {
      const pp = Battlefield.getPermById(pid);
      if (!pp || pp.isManualEffect) continue;
      if ((pp.controller || pp.owner || Battlefield.activePlayerId) !== controller) continue;
      if (!st.types || !st.types.includes('Creature')) continue;
      if (st.power !== null && st.power !== undefined) distinctPowers.add(Number(st.power));
    }
    if (distinctPowers.size < threshold) return [{ skip: 'activation-condition-false' }];
  }
  if (a.isMonstrosity) return [{ skip: 'monstrosity' }];            // fireActivatedAbility adds a trait only
  if (a.isCrew || a.isSaddle) return [];      // applyCrew / applySaddle: a unit of auditCrew
  if (a.isEquip || a.isReconfigure || a.isFortify) return [];   // openEquipModal: a unit of auditEquip
  // fireActivatedAbility: "or" options -> openActivateOptionsPopup -> _chooseActivateOption, which calls
  // addActivatedAbility(permId, idx, option, a.fullText, finalStates) with freshly read final states.
  if (a.options && a.options.length >= 2) {
    // (_chooseActivateOption: an option that still says "the color of your choice" -> openColorChoicePopup; red.)
    return a.options.map((opt, i) => {
      const text = _colorQuestion(opt) ? _colorQuestion(opt)(COLOR_NAME.R) : opt;
      return { label: 'option ' + (i + 1), text,
        fire: () => Battlefield.addActivatedAbility(permId, a.index, text, a.fullText, Battlefield.getAllFinalStates()) };
    });
  }
  // fireActivatedAbility: "gains protection from the color of your choice" -> openColorChoicePopup. Red is chosen.
  if (_colorQuestion(a.effectText)) {
    const text = _colorQuestion(a.effectText)(COLOR_NAME.R);
    return [{ label: '', text, fire: () => Battlefield.addActivatedAbility(permId, a.index, text, a.fullText, Battlefield.getAllFinalStates()) }];
  }
  // fireActivatedAbility: a vote decided by most votes -> openVotePopup. The first option is taken as the winner.
  const vote = parseVoteOptions(a.effectText);
  if (vote && vote.decidedByMost) {
    const text = resolveVoteText(a.effectText, [vote.options[0]]);
    return [{ label: 'vote ' + vote.options[0], text, fire: () => Battlefield.addActivatedAbility(permId, a.index, text, a.fullText, Battlefield.getAllFinalStates()) }];
  }
  return [{ label: '', text: a.effectText, fire: () => Battlefield.addActivatedAbility(permId, a.index, a.effectText, a.fullText, Battlefield.getAllFinalStates()) }];
}

/* ═════════════════════════ Auditing one unit ═════════════════════════ */

// Runs fn, then puts the board back exactly as it was (as tests/sweep.js's fireAbility does).
// The players picked for a source (setTargetPlayer, setTargetOpponent, setEnchantedPlayer), on the
// permanent and on its effects: put back too, so one unit's pick never reaches the next.
const PLAYER_PICK_KEYS = ['_targetPlayerId', '_targetOpponentPlayerId', '_enchantedPlayerId'];
function withRestore(fn) {
  const savedPerms = Battlefield.permanents.slice(), savedEffects = Battlefield.effects.slice();
  const effState = savedEffects.map(e => [e, e.targetId, e.targetIds ? e.targetIds.slice() : undefined, e.timestamp, e.disabled,
    PLAYER_PICK_KEYS.map(k => e[k]), e.params ? e.params.newController : undefined]);
  // (Phasing too: a fired "he phases out" phases its source out, and removing the ability on the site phases it back in.)
  const PERM_KEYS = [...PLAYER_PICK_KEYS, 'phasedOut', 'phasedOutBy', 'phasedOutWith'];
  const permPicks = savedPerms.map(p => [p, PERM_KEYS.map(k => p[k])]);
  try { return fn(); }
  finally {
    Battlefield.permanents = savedPerms;
    Battlefield.effects = savedEffects;
    for (const [e, tid, tids, ts, dis, picks, nc] of effState) {
      e.targetId = tid;
      if (tids !== undefined) e.targetIds = tids;
      e.timestamp = ts;
      e.disabled = dis;
      PLAYER_PICK_KEYS.forEach((k, i) => { if (picks[i] === undefined) delete e[k]; else e[k] = picks[i]; });
      if (e.params) e.params.newController = nc;
    }
    for (const [p, picks] of permPicks) PERM_KEYS.forEach((k, i) => { if (picks[i] === undefined) delete p[k]; else p[k] = picks[i]; });
    Battlefield.triggerCounts = new Map();
    Battlefield.activateCounts = new Map();
    Battlefield.updateLabels();
    Battlefield._invalidate();
  }
}

// Chooses (or clears) the target the way the picker of this kind does.
function applyTarget(unitId, picker, targetId) {
  if (picker.kind === 'multi') {
    // Clearing slot 0 of a multi-target effect.
    Battlefield.setMultiTarget(unitId, 0, targetId);
  } else if (picker.kind === 'slotted') {
    Battlefield.setSlottedTarget(unitId, 0, targetId);
  } else if (picker.kind === 'modal') {
    for (const m of picker.modes) Battlefield.setModalModeTarget(unitId, m, targetId);
  } else {
    Battlefield.setTarget(unitId, targetId);   // setEffectTarget in ui-targeting.js
  }
  Battlefield._invalidate();
}

function candidatesFor(unitId, picker) {
  const opts = picker.kind === 'multi' ? { kind: 'multi', slotIndex: 0 }
    : picker.kind === 'slotted' ? { kind: 'slotted', slot: 0 }
    : picker.kind === 'modal' ? { kind: 'modal', modeIndex: picker.modes[0] }
    : { kind: 'single' };
  return getTargetCandidates(unitId, opts);
}

function rolesOf(ids) { return ids.map(roleName); }

/* The shortest sentence about a unit that a report line needs. */
function unitSummary(u) { return u.kind + (u.index !== undefined ? ' ' + u.index : '') + (u.label ? ' (' + u.label + ')' : ''); }

const COUNT_DEPENDENT = /\bfor each\b|\bwhere x is\b|\bequal to the number\b|\bequal to (?:the|that|its|your)\b/i;

/* ─── A second attempt on an adjusted board ───
   Each entry changes the board in one way the unit's own words ask for, and returns how to undo
   it: { what, apply() -> undo, only?: ids to try }. Read from the text, never from the parse. */
const LOSES_RE = /\bloses?\s+(all\s+)?(?:"([^"]+)"\s+abilities|([a-z][a-z' -]*?))(?=\s+(?:and|until|end of turn|this turn)\b|[.,]|$)/i;
function boardAdjustments(ctx, u, unitId, pseudo, tryIds) {
  const out = [];
  const src = Battlefield.getPermById(ctx.sourceId);
  const others = tryIds.filter(x => x !== ctx.sourceId);
  // "Target creature gets +7/+7 …. Up to one other target creature blocks it" (Monstrous Step): the first picked, or there is nobody to block.
  if (/\btarget\b[^\n]*\btarget [^.\n]*\bblocks it\b[^.\n]*\bif able\b/i.test(u.text) && others.length > 1 && getTargetPickerKind(unitId, Battlefield.getAllFinalStates().get(unitId)).kind === 'slotted') {
    out.push({ what: 'first target picked', only: others.slice(1), apply: () => { Battlefield.setSlottedTarget(unitId, 0, others[0]); return () => Battlefield.setSlottedTarget(unitId, 0, null); } });
  }
  // "… for as long as this creature remains tapped": the cost tapped it.
  if (/\bremains tapped\b/i.test(u.text) && src && !src.tapped) {
    out.push({ what: 'source tapped', apply: () => { Battlefield.toggleTapped(src.id); return () => Battlefield.toggleTapped(src.id); } });
  }
  // "becomes the basic land type of your choice": Forest on a Forest shows nothing.
  if (pseudo && pseudo.needsChosenLandType) {
    out.push({ what: 'land type Island chosen', apply: () => { Battlefield.setChosenLandType(unitId, 'Island'); return () => Battlefield.setChosenLandType(unitId, 'Forest'); } });
  }
  // "If this spell was kicked / bargained, …": the toggle the site shows on the spell.
  // (Every toggle the unit has: "Kicked", and the conditions asked of the player — "Sacrifice a Food",
  // "You win the flip".)
  if (pseudo && pseudo.additionalCostLabel && !pseudo.additionalCostPaid) {
    const slots = [1, 2, 3, 4, 5, 6].filter(n => pseudo['additionalCostLabel' + (n > 1 ? n : '')]);
    out.push({ what: 'additional cost paid', apply: () => {
      slots.forEach(n => Battlefield.setAdditionalCostPaid(unitId, true, n));
      return () => slots.forEach(n => Battlefield.setAdditionalCostPaid(unitId, false, n));
    } });
  }
  // "When you do, if it has four or more quest counters on it, …" (Earthbender Ascension): the
  // counters the source's own words ask for. "It" is the source only before any "target" in the text.
  const onSelf = u.text.match(/\b(this [a-z]+|it) has (one|two|three|four|five|six|seven|eight|nine|ten|\d+) or more ([\w+/]+) counters? on it\b/i);
  if (onSelf && src && !(onSelf[1].toLowerCase() === 'it' && /\btarget\b/i.test(u.text.slice(0, onSelf.index)))) {
    const n = WORD_COUNT[onSelf[2].toLowerCase()] || parseInt(onSelf[2], 10);
    const kind = onSelf[3].toLowerCase();
    const have = (src.counters || {})[kind] || 0;
    if (n > have) {
      out.push({ what: (n - have) + ' ' + kind + ' counters put on the source', apply: () => {
        Battlefield.addCounter(src.id, kind, n - have);
        return () => Battlefield.removeCounter(src.id, kind, n - have);
      } });
    }
  }
  // "Switch target creature's power and toughness" shows nothing on a creature whose power and
  // toughness are equal, as every creature of the audit board's are: each listed creature is given
  // one more printed power (the audit's own change to the board, not something a card does).
  if ((/\bswitch(?:es)? (?:up to \w+ )?(?:another )?target [^.;']+'s (?:base )?(?:power and toughness|toughness and power)\b/i.test(u.text) ||
       /\bswitch the (?:base )?(?:power and toughness|toughness and power) of [^.;]*\btarget\b/i.test(u.text)) && tryIds.length) {
    const square = tryIds.map(tid => Battlefield.getPermById(tid)).filter(p => p && p.printedPower != null && String(p.printedPower) === String(p.printedToughness) && /^\d+$/.test(String(p.printedPower)));
    if (square.length) {
      out.push({ what: 'every listed creature given 1 more printed power', apply: () => {
        const was = square.map(p => [p, p.printedPower]);
        was.forEach(([p, v]) => { p.printedPower = (typeof v === 'number' ? v : parseInt(v, 10)) + 1; });
        Battlefield._invalidate();
        return () => { was.forEach(([p, v]) => { p.printedPower = v; }); Battlefield._invalidate(); };
      } });
    }
  }
  // "Put a flood counter on target land. That land is an Island … for as long as it has a flood counter
  // on it" (Aquitect's Will): the site leaves placing the counter to the player, so every listed
  // permanent is given the counters the target's words ask for. Each target must still change only itself.
  const onTarget = u.text.match(/\b(it|that [a-z]+) has (a|an|one|two|three|four|five|six|seven|eight|nine|ten|\d+)(?: or more)? ([\w+/]+) counters? on it\b/i);
  if (onTarget && tryIds.length && /\btarget\b/i.test(u.text.slice(0, onTarget.index))) {
    const word = onTarget[2].toLowerCase();
    const n = word === 'a' || word === 'an' ? 1 : WORD_COUNT[word] || parseInt(word, 10);
    const kind = onTarget[3].toLowerCase();
    const given = tryIds.map(tid => [tid, Math.max(0, n - (((Battlefield.getPermById(tid) || {}).counters || {})[kind] || 0))]).filter(g => g[1] > 0);
    if (given.length) {
      out.push({ what: n + ' ' + kind + ' counter' + (n > 1 ? 's' : '') + ' put on every listed permanent', apply: () => {
        given.forEach(([tid, k]) => Battlefield.addCounter(tid, kind, k));
        return () => given.forEach(([tid, k]) => Battlefield.removeCounter(tid, kind, k));
      } });
    }
  }
  // "Gain control of target creature that player controls for as long as they're the monarch" (Garland,
  // Royal Kidnapper): the player marks the monarch by hand, here the opponent.
  if (/\bfor as long as they're the monarch\b/i.test(u.text) && Battlefield.players[1]) {
    const gs = Battlefield.players[1].gameState;
    out.push({ what: 'the opponent made the monarch', apply: () => {
      const was = gs.isMonarch;
      gs.isMonarch = true; Battlefield._invalidate();
      return () => { gs.isMonarch = was; Battlefield._invalidate(); };
    } });
  }
  // "Gain control of target creature for as long as that creature is enchanted" (Rootwater
  // Matriarch): the board has no Aura, so every listed permanent is made enchanted (or equipped) as
  // the target's words ask. Each target must still change only itself.
  const attached = u.text.match(/\b(?:it|that [a-z]+) is (enchanted|equipped)\b/i);
  if (attached && tryIds.length && /\btarget\b/i.test(u.text.slice(0, attached.index))) {
    const trait = cap1(attached[1].toLowerCase());
    const given = tryIds.map(tid => Battlefield.getPermById(tid)).filter(p => p && !(p.traits || []).includes(trait));
    if (given.length) {
      out.push({ what: 'every listed permanent made ' + trait.toLowerCase(), apply: () => {
        const saved = given.map(p => p.traits);
        given.forEach(p => { p.traits = (p.traits || []).concat([trait]); });
        return () => given.forEach((p, k) => { p.traits = saved[k]; });
      } });
    }
  }
  // "Gain control of target artifact" when every artifact is already yours: one becomes the opponent's.
  if (/\bgains? control of\b/i.test(u.text) && others.length) {
    const p = Battlefield.getPermById(others[0]);
    const opp = (Battlefield.players.find(pl => pl.id !== ctx.sourceCtrl) || {}).id;
    if (p && opp && (p.owner || 'player_0') === ctx.sourceCtrl) {
      out.push({ what: roleName(p.id) + ' given to the opponent', only: [p.id], apply: () => {
        const saved = [p.owner, p.controller];
        p.owner = p.controller = opp;
        return () => { [p.owner, p.controller] = saved; };
      } });
    }
  }
  // "Target creature loses first strike": a listed creature is given the keyword first.
  const loses = u.text.match(LOSES_RE);
  if (loses && others.length) {
    const named = (loses[2] || loses[3] || '').trim().toLowerCase();
    const kw = loses[2] ? cap1(named) + ' legendary creatures'
      : /^landwalk abilit/.test(named) ? 'Swampwalk'
      : cap1(named.replace(/^all\s+/, ''));
    const p = Battlefield.getPermById(others[0]);
    if (p && kw) {
      out.push({ what: roleName(p.id) + ' given ' + kw.toLowerCase(), only: [p.id], apply: () => {
        const saved = p.printedAbilities;
        p.printedAbilities = (saved || []).concat([kw]);
        return () => { p.printedAbilities = saved; };
      } });
    }
  }
  return out;
}

/* What the fixed board cannot show however it is adjusted, or null. Read from the text and the
   board as it was before the unit, never from the parse. */
function boardCannotShow(ctx, u, tryIds) {
  // Every listed permanent already has every keyword the text gives.
  const gains = u.text.match(/\b(?:gains?|ha(?:s|ve))\s+([a-z][a-z ,]*?)(?=\s+(?:until|this turn|for as long)\b|[.]|$)/i);
  if (gains && !/\b(?:gets?|becomes?|loses?)\b/i.test(u.text)) {
    const kws = gains[1].toLowerCase().split(/\s*,\s*(?:and\s+)?|\s+and\s+/).map(k => k.trim()).filter(Boolean);
    const all = kws.length && kws.every(k => KEYWORD_SET.has(k)) &&
      tryIds.every(tid => kws.every(k => hasKeyword(ctx.preStates.get(tid), k)));
    if (all) return 'every listed permanent already has ' + kws.join(' and ');
  }
  // "Gain control of target Sliver" when the only one listed is the source itself.
  if (/\bgains? control of\b/i.test(u.text) && tryIds.every(tid => ctrlOf(ctx.preStates.get(tid), Battlefield.getPermById(tid) || {}) === ctx.sourceCtrl)) {
    return 'every listed permanent is already yours';
  }
  // The only continuous effect is in a sentence with its own condition ("Target creature can't be
  // blocked this turn. If it's a Vampire, it also gains lifelink …").
  const unconditional = u.text.split(/(?<=\.)\s+/).filter(x => !/\bif\b/i.test(x)).join(' ');
  if (unconditional !== u.text && !/\b(?:gets?|gains?|ha(?:s|ve)|becomes?|loses?)\b/i.test(unconditional)) {
    return 'the only continuous effect is conditional';
  }
  return null;
}

/* A copy unit ("Target artifact or creature becomes a copy of another target artifact or creature",
   True Polymorph): the permanent that becomes the copy is the unit's target, checked as any other;
   what it copies is picked in the copy picker (getCopyCandidates, cards-targeting.js), checked here
   against the words after "a copy of" (copy-empty-list, copy-list-mismatch). Then the first
   permanent the copy picker lists is chosen, as setCopyTargetFromBattlefield (ui-targeting.js) does,
   so that Check 1 sees each target become a copy. Returns { skip } for a copy the site picks some
   other way: a token copy (the Copy editor), a card in a graveyard or exile, or nothing to copy. */
const COPY_OF_RE = /\bbecomes?\s+a\s+copy\s+of\s+(.+?)(?=,?\s+except\b|\s+until\b|[.;]|$)/i;
function prepareCopy(ctx, u, id, info, finding) {
  if (info.hasCopyToken) return { skip: 'copy-token-editor' };
  const eff = Battlefield.effects.find(e => e.sourceId === id && e.type === EFFECT_TYPE.COPY);
  if (!eff || eff.params.copyTargetZone) return { skip: 'copy-from-zone' };
  const m = u.text.match(COPY_OF_RE);
  const tm = m && m[1].match(/^(?:(another|a second|up to one other|one other|other)\s+)?target\s+(.+)$/i);
  // A copy of a target: witnesses only this list sees (an opponent's and your hexproof creature, your
  // shroud creature), judged as a target picker would be. (No protection witness: added after the
  // unit fired, its protection is newer than the spell or ability, which the site rightly ignores.)
  const witnessIds = [];
  if (tm) {
    const srcSt = ctx.preStates.get(ctx.sourceId) || {};
    const colors = stateColors(srcSt);
    for (const e of auraWitnesses(colors).filter(w => /^(?:Hexproof|Shroud)$/.test(w.card.oracle_text))) {
      const c = e.controller === 'p2' ? Battlefield.players[1].id : 'player_0';
      const keep = Battlefield.activePlayerId;
      Battlefield.activePlayerId = c;
      const wp = Battlefield.addPermanent(JSON.parse(JSON.stringify(e.card)), { suppressPrompt: true, controller: c, owner: c });
      Battlefield.activePlayerId = keep;
      roleOf.set(wp.id, e.role);
      witnessIds.push(wp.id);
    }
    if (witnessIds.length) {
      Battlefield._invalidate();
      const fsW = Battlefield.getAllFinalStates();
      const preStates = new Map(ctx.preStates);
      for (const w of witnessIds) preStates.set(w, fsW.get(w));
      ctx = Object.assign({}, ctx, { preStates, universe: ctx.universe.concat(witnessIds.map(w => Battlefield.getPermById(w))) });
    }
  }
  const siteAll = getCopyCandidates(id).candidates.map(c => c.id);
  u.copyActual = rolesOf(siteAll);
  // What a pronoun copies, read off the text by the audit itself: "Choose a nonlegendary creature on
  // the battlefield. Target creature becomes a copy of that creature" (the last "choose a …" before
  // it), and "Whenever you cast a permanent spell …, … becomes a copy of that spell": a spell cast
  // becomes a permanent its caster controls, never a token or a land (CR 305.1, 111.1), and is
  // added to the board, so "a nontoken nonland permanent you control".
  let phrase = tm ? tm[2] : null;
  if (!tm && m) {
    const what = m[1].trim().toLowerCase();
    if (what === 'that spell') {
      const sp = ((u.fullText || '') + ' ' + u.text).match(/\byou cast an?\s+(permanent|creature|artifact|enchantment) spell\b/i);
      if (sp) phrase = 'nontoken ' + (sp[1].toLowerCase() === 'permanent' ? 'nonland permanent' : sp[1].toLowerCase()) + ' you control';
    } else if (/^(?:it|that (?:creature|permanent|artifact))$/.test(what)) {
      const ch = [...u.text.slice(0, m.index).matchAll(/\bchoose an?\s+([^.,\n]+)/gi)].pop();
      if (ch) phrase = ch[1].trim().replace(/\s+on the battlefield$/i, "");
    }
    if (phrase) u.copyAntecedent = m[1];
  }
  if (!phrase) { u.copyPhraseUnknown = m ? m[1] : '(no "becomes a copy of")'; }
  else {
    u.copyPhrase = phrase;
    const interp = interpretPhrase(phrase, { before: u.text.slice(0, m.index) });
    if (interp.unknown) u.copyPhraseUnknown = interp.unknown;
    else {
      // "Another target …" is another than the first target, which is picked apart; the source
      // is left out only when it is the one that becomes the copy ("this creature becomes a copy
      // of another target creature").
      const selfBecomes = tm && /^(?:this|it\b)/i.test(u.text.slice(0, m.index).replace(/^.*[.,]\s*/, ''));
      const expected = [];
      for (const p of ctx.universe) {
        if (selfBecomes && tm[1] && p.id === ctx.sourceId) continue;
        const st = ctx.preStates.get(p.id);
        if (!st || !interp.test(st, p, ctx)) continue;
        // (Only a target is kept out by shroud, hexproof and protection: a chosen creature or a
        // spell is not targeted.)
        const kws = keywordsOf(st);
        if (tm && kws.includes('shroud')) continue;
        if (tm && kws.includes('hexproof') && ctrlOf(st, p) !== ctx.sourceCtrl) continue;
        if (tm && auditProtectedFrom(st, ctx.preStates.get(ctx.sourceId) || {})) continue;
        expected.push(p.id);
      }
      u.copyExpected = rolesOf(expected);
      const missing = expected.filter(x => !siteAll.includes(x)), extra = siteAll.filter(x => !expected.includes(x));
      if (!siteAll.length && expected.length) finding('check2', 'copy-empty-list', { missing: rolesOf(missing), extra: [] });
      else if (missing.length || extra.length) finding('check2', 'copy-list-mismatch', { missing: rolesOf(missing), extra: rolesOf(extra) });
    }
  }
  // The witnesses leave again before Check 1, which is judged on the board as it was.
  if (witnessIds.length) {
    Battlefield.permanents = Battlefield.permanents.filter(p => !witnessIds.includes(p.id));
    Battlefield.effects = Battlefield.effects.filter(e => !witnessIds.includes(e.sourceId));
    Battlefield.updateLabels();
    Battlefield._invalidate();
  }
  const site = siteAll.filter(x => !witnessIds.includes(x));
  if (!site.length) return { skip: 'copy-nothing-to-copy' };
  const copyCard = Battlefield.copiableCardOf(site[0]);
  if (!copyCard) return { skip: 'copy-nothing-to-copy' };
  eff.params._copyTargetPermId = site[0];
  Battlefield.setCopySource(id, copyCard);
  Battlefield.evaluate();
  u.copySource = roleName(site[0]);
  return null;
}

/* "Target player / target opponent gains control of target …", "Choose another player. That player
   gains control of …": the player picker (getPlayerCandidates 'player') is checked against the words
   (player-list-mismatch; "that player" is not judged), then the opponent is picked, so that Check 1
   sees each target change hands. */
function prepareGiveControl(ctx, u, id, finding) {
  const site = getPlayerCandidates(id, 'player').map(p => p.id);
  const full = (u.fullText || '') + ' ' + u.text;
  const opponentOnly = /\b(?:target opponent|an opponent)\s+gains?\s+control\b|\bchoose another player\b/i.test(full);
  const anyPlayer = /\btarget player\s+gains?\s+control\b/i.test(full);
  const opp = Battlefield.players.find(p => p.id !== ctx.sourceCtrl);
  if (opponentOnly || anyPlayer) {
    const expected = Battlefield.players.filter(p => anyPlayer || p.id !== ctx.sourceCtrl).map(p => p.id);
    u.playersExpected = expected; u.playersActual = site;
    if (expected.length !== site.length || expected.some(x => !site.includes(x))) {
      finding('check2', 'player-list-mismatch', { expectedPlayers: expected, actualPlayers: site });
    }
  }
  if (!opp) return { skip: 'player-picker' };
  Battlefield.setTargetPlayer(id, opp.id);
  Battlefield.evaluate();
  return null;
}

/* ═════════════════════════ A group that a picked player controls ═════════════════════════
   "Creatures target opponent controls get -1/-1 until end of turn" (Neutralize the Guards), "each
   creature target opponent controls loses all abilities …" (Curious Colossus), "Gain control of all
   creatures target opponent controls until end of turn" (Call for Aid), and an Aura that enchants a
   player ("Creatures enchanted player controls get -1/-1", Curse of Death's Hold): the permanents
   reached are a group that one player controls, and that player is picked from a list. Read from
   the text alone. */

// The verbs after "<group> <player> controls" that make a group the site models: a continuous effect,
// or a rule about attacking or blocking kept as a trait ("can't block this turn"). Others ("attack this
// turn if able", "don't untap", "phase out", "separate … into two piles") are rules the site does not
// keep or one-shot actions, so no player picker is expected for them.
const PLAYER_GROUP_REQUIRED = /^(?:gets?|gains?|has|have|loses?|lose|becomes?|become|is|are|can't|cannot)$/;
const GROUP_BOUNDARY_VERBS = new RegExp('\\b(?:gain control of|' + ONE_SHOT_VERBS.source.slice(5, -3) + '|gets?|gains?|has|have|loses?|lose|becomes?|become|is|are|until end of turn)\\b', 'g');

/* The group clauses of a text (lower-cased, quotes masked): every "<group> <who> controls <verb>",
   `whoRe` being the words that name the player. Returns [{ phrase, control, required, at }]; a group
   that is the object of a one-shot verb ("Tap all creatures target opponent controls", "Destroy all
   …") is not one: nothing about it lasts. */
function playerGroupClauses(lower, whoRe) {
  const out = [];
  const re = new RegExp('\\s(?:' + whoRe + ')\\s+controls?\\s+((?:also\\s+)?[a-z\']+)', 'g');
  let m;
  while ((m = re.exec(lower))) {
    const before = lower.slice(0, m.index);
    const clause = before.slice(Math.max(before.lastIndexOf('.'), before.lastIndexOf(';'), before.lastIndexOf(','), before.lastIndexOf('—')) + 1);
    let last = null, v;
    GROUP_BOUNDARY_VERBS.lastIndex = 0;
    while ((v = GROUP_BOUNDARY_VERBS.exec(clause))) last = v;
    let phrase = clause, control = false;
    if (last) {
      const word = last[0];
      if (word === 'gain control of') control = true;
      else if (word !== 'until end of turn' && ONE_SHOT_VERBS.test(word) && !CONTINUOUS_VERBS.test(word)) continue;
      phrase = clause.slice(last.index + word.length);
      // "Creatures you control get +1/+1 and creatures target opponent controls get -1/-1".
      if (!control && word !== 'until end of turn') { const a = phrase.indexOf(' and '); phrase = a >= 0 ? phrase.slice(a + 5) : ''; }
    }
    phrase = phrase.trim().replace(/^(?:then |and )/, '').replace(/^(?:each|all) /, '').trim();
    if (!phrase) continue;
    const verb = m[1].replace(/^also\s+/, '');
    // ("Creatures target player controls attack this turn if able" — Instigator: a requirement the
    // site keeps as a trait, as it does "can't attack".)
    const requirement = /^(?:attacks?|blocks?)$/.test(verb) && /^[^.;]*?\bif able\b/.test(lower.slice(m.index + m[0].length));
    if (!control && !requirement && !PLAYER_GROUP_REQUIRED.test(verb)) continue;
    // ("… attack you if able" — Taunt: picked for yourself, it asks nothing a creature can do.)
    const notOfYou = requirement && /^\s*you\b/.test(lower.slice(m.index + m[0].length));
    out.push(Object.assign({ phrase, control, required: true, at: m.index - clause.length }, notOfYou ? { notOfYou: true } : {}));
  }
  return out;
}

/* A unit whose only target is one player and whose text gives a group that player controls a
   continuous effect: { playerGroup: { who: 'opponent' | 'player', clauses } }, else null. */
function classifyPlayerGroup(text) {
  const lower = String(text || '').replace(/’/g, "'").replace(/["“][^"”]*["”]/g, 'QUOTED').toLowerCase();
  const hits = [...lower.matchAll(/\btargets?\b/g)];
  if (hits.length !== 1 || hits[0][0] !== 'target') return null;
  const pm = lower.slice(hits[0].index).match(/^target (opponent|player)\b/);
  if (!pm) return null;
  if (/\b(?:any number of|up to \w+|each) target $/.test(lower.slice(0, hits[0].index + 7))) return null;
  // "You and target opponent each gain control of all creatures the other controls" (Reins of Power).
  if (/\beach gain control of\b/.test(lower)) return null;
  // "Target opponent chooses a creature they control. Other creatures they control can't block this
  // turn" (Goblin War Cry): the creature chosen is picked after the player (chosen: its noun), and
  // the group is the rest. Any other "chooses … . Other" is not modelled.
  let chosen = null;
  if (/\bchooses? (?:a|an|one|two) [^.]*\. other\b/.test(lower)) {
    const cm = lower.match(/\btarget opponent chooses an? ([a-z -]+?) they control\. other /);
    if (!cm) return null;
    chosen = { noun: cm[1] };
  }
  const clauses = playerGroupClauses(lower, "target (?:opponent|player)|that (?:player|opponent)|they");
  return clauses.length ? { playerGroup: Object.assign({ who: pm[1], clauses }, chosen ? { chosen } : {}) } : null;
}

/* Words of the text outside its group clauses about other permanents: the source, a group of yours. */
function playerGroupMixed(text, cardName, isSpell) {
  const lower = String(text).replace(/’/g, "'").replace(/["“][^"”]*["”]/g, 'QUOTED').toLowerCase()
    .replace(/[^.;,]*\s(?:target (?:opponent|player)|that (?:player|opponent)|they|enchanted (?:player|opponent))\s+controls?\b[^.;]*/g, ' ');
  const names = [String(cardName || '').toLowerCase()];
  if (names[0].indexOf(',') > 0) names.push(names[0].slice(0, names[0].indexOf(',')));
  return (!isSpell && (SELF_WORDS.test(lower) || names.some(n => n.length > 2 && lower.includes(n)))) ||
    /\byou control\b|\beach (?:other )?(?:creature|permanent)\b|\ball (?:other )?(?:creatures|permanents)\b/.test(lower);
}

/* Check 2 and Check 1 of a player-group unit, the unit already fired or the Aura added.
   o: { sourceId, listIds (the site's list, or null: no player picker), expectedIds, set(pid),
        groups: [{ phrase, control, required, attackers }], mixed, before }. */
function judgePlayerGroup(ctx, u, o) {
  const finding = (check, code, extra) => u.findings.push(Object.assign({ check, code }, extra || {}));
  const pname = (id) => Battlefield.getPlayerName(id) || id;
  u.playersExpected = o.expectedIds.map(pname);
  u.playersActual = o.listIds ? o.listIds.map(pname) : [];
  u.pickerKind = o.listIds ? 'players' : 'none';
  if (!o.listIds) finding('check2', 'no-player-picker');
  else if (o.expectedIds.length !== o.listIds.length || o.expectedIds.some(x => !o.listIds.includes(x))) {
    finding('check2', 'player-list-mismatch', { expectedPlayers: u.playersExpected, actualPlayers: u.playersActual });
  }
  // Who is in each group, read before the unit (the controller then is the one that counts).
  const tests = [];
  for (const g of o.groups) {
    if (g.attackers) { tests.push(Object.assign({ test: (st, p, ctx2, pid) => traitsOf(st, p).includes('Attacking') && ctrlOf(st, p) !== pid }, g)); continue; }
    const interp = interpretPhrase(g.phrase.replace(/ and /g, ' or '), { plural: true, before: '' });
    if (interp.unknown) { u.phraseUnknown = (u.phraseUnknown || []).concat(interp.unknown); continue; }
    tests.push(Object.assign({ test: (st, p, ctx2, pid) => interp.test(st, p, ctx2) && ctrlOf(st, p) === pid && !(interp.excludeSource && p.id === ctx2.sourceId) }, g));
  }
  u.mixed = { source: false, group: !!o.mixed };
  const now = diffSummaries(o.before, summarizeBoard());
  u.check1 = { noTarget: now.map(c => ({ role: c.role, what: c.what })), perTarget: [], via: 'players' };
  if (!o.mixed && now.length) finding('check1', 'changes-with-no-target', { changed: u.check1.noTarget });
  if (u.phraseUnknown) return;
  const tryIds = o.listIds && o.listIds.length ? o.listIds : o.listIds ? [] : o.expectedIds;
  const othersSeen = [], nothing = [];
  for (const pid of tryIds) {
    let changed = [], chosenId = null;
    const label = 'player ' + pname(pid);
    try {
      o.set(pid);
      Battlefield.evaluate();
      changed = diffSummaries(o.before, summarizeBoard());
      // The one the player chose (o.chosen): nothing before it is picked; its list ("choose…",
      // getRefCandidates) is that player's permanents of the noun; picked, it is left out.
      if (o.chosen) {
        if (changed.length) finding('check1', 'changes-before-choice', { target: label, changed: changed.map(c => ({ role: c.role, what: c.what })) });
        const interpC = interpretPhrase(o.chosen.noun, { plural: false, before: '' });
        const site = getRefCandidates(o.sourceId).map(p => p.id);
        if (interpC.unknown) u.phraseUnknown = (u.phraseUnknown || []).concat(interpC.unknown);
        else {
          const exp = ctx.universe.filter(p => { const st = ctx.preStates.get(p.id); return st && ctrlOf(st, p) === pid && interpC.test(st, p, ctx); }).map(p => p.id);
          u.chosenExpected = rolesOf(exp); u.chosenActual = rolesOf(site);
          if (exp.length !== site.length || exp.some(x => !site.includes(x))) finding('check2', 'chosen-list-mismatch', { missing: rolesOf(exp.filter(x => !site.includes(x))), extra: rolesOf(site.filter(x => !exp.includes(x))) });
        }
        chosenId = site[0] || null;
        if (chosenId) {
          Battlefield.setRefPerm(o.sourceId, chosenId);
          Battlefield.evaluate();
          changed = diffSummaries(o.before, summarizeBoard());
          if (changed.some(c => c.id === chosenId)) finding('check1', 'chosen-changed', { target: label, chosen: roleName(chosenId) });
          changed = changed.filter(c => c.id !== chosenId);
        }
      }
    } finally { if (o.chosen) Battlefield.setRefPerm(o.sourceId, null); o.set(null); Battlefield.evaluate(); }
    u.check1.perTarget.push({ target: label, changed: changed.map(c => ({ role: c.role, what: c.what })) });
    const inGroup = (id) => {
      const p = Battlefield.getPermById(id), st = ctx.preStates.get(id);
      return !!(p && st && tests.some(t => t.test(st, p, ctx, pid)));
    };
    const others = changed.filter(c => !inGroup(c.id) && (!o.mixed || ctrlOf(ctx.preStates.get(c.id), Battlefield.getPermById(c.id) || {}) === pid));
    if (others.length) othersSeen.push({ target: label, others: others.map(c => ({ role: c.role, what: c.what })) });
    const required = ctx.universe.filter(p => { const st = ctx.preStates.get(p.id); return st && tests.some(t => t.required && !(t.notOfYou && pid === ctx.sourceCtrl) && t.test(st, p, ctx, pid)); });
    if (required.length && !required.some(p => changed.some(c => c.id === p.id))) nothing.push(label);
    const quiet = required.filter(p => p.id !== chosenId && !changed.some(c => c.id === p.id));
    if (quiet.length && quiet.length < required.length) u.infos.push({ code: 'no-op-on-some', what: label + ': ' + rolesOf(quiet.map(p => p.id)).join(', ') });
  }
  u.expected = o.groups.map(g => g.attackers ? 'creatures attacking the player' : g.phrase + (g.control ? ' (control)' : ''));
  if (othersSeen.length) finding('check1', 'target-changes-others', { examples: othersSeen.slice(0, 3), count: othersSeen.length });
  if (nothing.length) finding('check1', 'player-changes-nothing', { players: nothing });
}

// A fired spell or ability of a player-group unit: the opponent picker (_targetsOpponentPlayer) or the
// player picker (_targetsChosenPlayer), whichever the site shows.
function auditFiredPlayerGroup(ctx, u, id) {
  const pseudo = Battlefield.getPermById(id);
  const kind = pseudo && pseudo._targetsOpponentPlayer ? 'opponent' : pseudo && pseudo._targetsChosenPlayer ? 'player' : null;
  const pg = u.playerGroup;
  judgePlayerGroup(ctx, u, {
    sourceId: id,
    listIds: kind ? getPlayerCandidates(id, kind).map(p => p.id) : null,
    expectedIds: Battlefield.players.filter(p => pg.who === 'player' || p.id !== ctx.sourceCtrl).map(p => p.id),
    set: (pid) => kind === 'opponent' ? Battlefield.setTargetOpponent(id, pid) : Battlefield.setTargetPlayer(id, pid),
    groups: pg.clauses,
    chosen: pg.chosen || null,
    mixed: playerGroupMixed(u.text, ctx.cardName, u.kind === 'spell'),
    before: ctx.before,
  });
  return { audited: true };
}

/* An Aura with "Enchant player" / "Enchant opponent" (kind "attach", label "player"): the site's
   enchanted-player list (getPlayerCandidates 'enchanted') against the line, then each listed player
   picked (setEnchantedPlayer, as the dropdown does): only the groups its other lines give that player
   ("Creatures enchanted player controls …", "Creatures attacking enchanted player have trample") may
   change. A triggered line is not fired here. */
function auditEnchantPlayer(card, faceIndex, rec, face, text, phrase) {
  const u = { kind: 'attach', index: undefined, label: 'player', text: text.slice(0, 400), phrase, findings: [], infos: [] };
  let perm, ctx, beforeAura;
  try {
    buildBoard();
    beforeAura = summarizeBoard();
    perm = addAuditedCard(card, faceIndex, false);
    roleOf.set(perm.id, 'source');
    const preStates = Battlefield.getAllFinalStates();
    const universe = Battlefield.permanents.filter(p => !p.isManualEffect && !p.isSpell);
    ctx = { cardName: rec.name, sourceCtrl: 'player_0', sourceId: perm.id, preStates, before: summarizeBoard(), universe };
  } catch (e) { rec.errors.push(errInfo('enchant player add', e)); return; }
  try {
    const statics = text.split('\n').filter(l => !/^(?:enchant|when|whenever|at)\b/i.test(l.trim()) && !/^[^"“]*:/.test(l));
    const lower = statics.join('\n').replace(/’/g, "'").replace(/["“][^"”]*["”]/g, 'QUOTED').toLowerCase().replace(/\n/g, '. ');
    const groups = playerGroupClauses(lower, 'enchanted (?:player|opponent)');
    if (/\bcreatures attacking enchanted (?:player|opponent) (?:have|has|get|gets|gain)\b/.test(lower)) groups.push({ phrase: 'creatures attacking', attackers: true, required: true });
    // With no player picked, nothing changes: measured against the board before the Aura.
    const o = {
      sourceId: perm.id,
      listIds: perm._isEnchantPlayer ? getPlayerCandidates(perm.id, 'enchanted').map(p => p.id) : null,
      expectedIds: Battlefield.players.filter(p => !/\bopponent\b/i.test(phrase) || p.id !== ctx.sourceCtrl).map(p => p.id),
      set: (pid) => Battlefield.setEnchantedPlayer(perm.id, pid),
      groups,
      mixed: playerGroupMixed(statics.join('. '), rec.name, false),
      before: ctx.before,
    };
    // Check 1's first half against the board before the Aura was added.
    const noAura = diffSummaries(beforeAura, ctx.before);
    judgePlayerGroup(ctx, u, o);
    u.check1.noTarget = noAura.map(c => ({ role: c.role, what: c.what }));
    u.findings = u.findings.filter(f => f.code !== 'changes-with-no-target');
    if (!o.mixed && noAura.length) u.findings.push({ check: 'check1', code: 'changes-with-no-target', changed: u.check1.noTarget });
  } catch (e) { u.findings.push({ check: 'check2', code: 'crash', error: errInfo('enchant player audit', e) }); }
  finally { Battlefield._invalidate(); }
  rec.units.push(u);
}

/* The Army amassed beside a target of the text's own ("Target creature gets -3/-0 … Amass Orcs 1."): nobody is picked for it here, so the target alone
   must change. Not where the target is told by the Army (Grishnákh). */
const _amassApart = (pseudo) => pseudo._refPick.label === 'Amassed Army' && !/\bArmy\b/.test(_stripReminderText(pseudo.abilityFullText || pseudo.oracleText || ''));

/* Audits one unit that has already been fired/cast: `id` is the permanent whose effects are the
   unit's (the ability pseudo-permanent, or the spell). */
function auditFired(ctx, u, id) {
  const finding = (check, code, extra) => u.findings.push(Object.assign({ check, code }, extra || {}));
  const effs = Battlefield.effects.filter(e => e.sourceId === id);
  const targeted = effs.filter(e => e.scope === 'targeted' && !e.selfTarget);
  const finalStates = Battlefield.getAllFinalStates();

  // Parts of the site that take over from the ordinary list.
  const info = getEffectInfo(id, finalStates.get(id));
  const pseudo = Battlefield.getPermById(id);
  if (info.hasText) return { skip: 'text-change-modal' };
  if (info.hasExchangeControl) return { skip: 'exchange-control-modal' };
  if (info.hasEquipSource) return { skip: 'equip' };
  if (pseudo && pseudo._refPick && !_amassApart(pseudo)) return { skip: 'ref-picker' };
  if (pseudo && (pseudo._targetsOpponentPlayer || pseudo._isEnchantPlayer)) return { skip: 'player-picker' };
  if (info.hasCopy) { const r = prepareCopy(ctx, u, id, info, finding); if (r) return r; }
  if (pseudo && pseudo._targetsChosenPlayer) { const r = prepareGiveControl(ctx, u, id, finding); if (r) return r; }
  if (pseudo && pseudo.hasBestow) return { skip: 'bestow' };
  if (effs.some(e => e.auraRestriction)) return { skip: 'aura-attach' };

  if (!targeted.length) {
    finding('check2', 'no-targeted-effect');
    // No targeted effect does not mean no effect: the parse may have gone global instead ("you
    // may have target creature get -1/-1" once gave every creature -1/-1). Check 1's first half
    // still applies.
    const mixed0 = mixedSubject(u.text, u.targetIndex, ctx.cardName, u.kind === 'spell');
    const changed0 = diffSummaries(ctx.before, summarizeBoard());
    u.check1 = { noTarget: changed0.map(c => ({ role: c.role, what: c.what })), perTarget: [] };
    if (!(mixed0.source || mixed0.group) && changed0.length) {
      finding('check1', 'changes-with-no-target', { changed: changed0.map(c => ({ role: c.role, what: c.what })) });
    }
    return { audited: true };
  }

  /* ── Check 2: the picker ── */
  const picker = getTargetPickerKind(id, finalStates.get(id));
  u.pickerKind = picker.kind;
  if (picker.kind === 'none') finding('check2', 'no-picker');
  // (A multi picker of one is one target: Divine Resilience until it is kicked.)
  // (Awaken's land has a picker beside it: Rush of Ice.)
  else if (picker.kind !== 'single' && !(picker.kind === 'multi' && picker.maxTargets === 1)
    && !(picker.kind === 'slotted' && picker.slots === 2 && /\bAwaken \d/.test(u.text))) finding('check2', 'picker-kind-' + picker.kind);

  let siteIds = null, siteBlocked = null;
  if (picker.kind !== 'none') {
    try {
      const r = candidatesFor(id, picker);
      if (r.blocked) siteBlocked = r.blocked; else siteIds = r.candidates.map(c => c.id);
    } catch (e) { finding('check2', 'crash', { error: errInfo('candidates', e) }); }
  }
  u.actual = siteIds ? rolesOf(siteIds) : null;
  if (siteBlocked) u.blocked = siteBlocked;

  let expectedIds = null;
  // The words before the target: a trigger's condition, then the effect up to "target".
  const effStart = u.fullText ? u.fullText.toLowerCase().indexOf(u.text.toLowerCase().slice(0, 24)) : -1;
  const wordsBefore = (effStart > 0 ? u.fullText.slice(0, effStart) : '') + ' ' + u.text.slice(0, u.targetIndex);
  const interp = interpretPhrase(u.phrase, { before: wordsBefore });
  if (interp.unknown) {
    u.phraseUnknown = interp.unknown;
  } else {
    const sourceCtrl = ctx.sourceCtrl;
    const exclude = interp.excludeSource || u.excludeSource;
    expectedIds = [];
    const unjudged = [];
    for (const p of ctx.universe) {
      if (exclude && p.id === ctx.sourceId) continue;
      const st = ctx.preStates.get(p.id);
      if (!st) continue;
      if (!interp.test(st, p, ctx)) continue;
      // Shroud and hexproof (CR 702.18, 702.11): not targeting rules of the phrase, but of the game.
      const kws = keywordsOf(st);
      // ("Attach this Equipment to it" targets nothing.)
      if (kws.includes('shroud') && !u.attachTo) continue;
      if (kws.includes('hexproof') && !u.attachTo && ctrlOf(st, p) !== sourceCtrl) continue;
      // (Quoted units and "attach … to it" only: protection from the source, the permanent with the ability.)
      // ("It gains haste" neither targets nor attaches: protection says nothing.)
      if (ctx.judgeProtection && !u.pronounPick) {
        const prot = auditProtectedFrom(st, ctx.preStates.get(ctx.sourceId) || {});
        if (prot === null) { unjudged.push(p.id); continue; }
        if (prot) continue;
      }
      expectedIds.push(p.id);
    }
    u.expected = rolesOf(expectedIds);
    if (siteIds) {
      const missing = expectedIds.filter(x => !siteIds.includes(x)), extra = siteIds.filter(x => !unjudged.includes(x) && !expectedIds.includes(x));
      if (!siteIds.length && expectedIds.length) finding('check2', 'empty-list', { missing: rolesOf(missing), extra: [] });
      else if (missing.length || extra.length) finding('check2', 'list-mismatch', { missing: rolesOf(missing), extra: rolesOf(extra) });
    }
  }

  /* ── Check 1: what changes ── */
  const mixed = mixedSubject(u.text, u.targetIndex, ctx.cardName, u.kind === 'spell');
  u.mixed = mixed;
  const isMixed = mixed.source || mixed.group;
  const before = ctx.before;

  const noTargetChanged = diffSummaries(before, summarizeBoard());
  u.check1 = { noTarget: noTargetChanged.map(c => ({ role: c.role, what: c.what })), perTarget: [] };
  if (!isMixed && noTargetChanged.length) {
    finding('check1', 'changes-with-no-target', { changed: noTargetChanged.map(c => ({ role: c.role, what: c.what })) });
  }

  // Each permanent the picker lists in turn; if it lists none, the ones the text allows.
  let tryIds = siteIds && siteIds.length ? siteIds : (expectedIds || []);
  u.check1.via = siteIds && siteIds.length ? 'picker' : 'text';
  const othersSeen = [], noOp = [];
  let anyTargetChanged = false;
  // Chooses each of `ids` in turn against the summary `from`. `record` is false for a second
  // attempt on an adjusted board, which only answers "did a target change itself and nothing else?".
  const tryTargets = (ids, from, record) => {
    let ok = false, clean = true;
    const srcBase = sourceChangeKeys(ctx);
    for (const tid of ids.slice(0, 14)) {
      let changed = [], gained = [], ownText = false;
      try {
        applyTarget(id, picker, tid);
        const now = summarizeBoard();
        changed = diffSummaries(from, now);
        gained = newTraits(from, now, tid);
        ownText = tid !== ctx.sourceId && changed.some(c => c.id === ctx.sourceId) && sourceChangedByOwnText(ctx, srcBase);
      } catch (e) {
        if (record) finding('check1', 'crash', { error: errInfo('set target', e) });
        clean = false;
        break;
      } finally {
        try { applyTarget(id, picker, null); } catch (e) { /* the board is restored by the caller */ }
      }
      const role = roleName(tid);
      let counted = changed;
      if (mixed.source || ownText) counted = counted.filter(c => c.id !== ctx.sourceId);
      const targetChanged = changed.some(c => c.id === tid) && !(mixed.source && tid === ctx.sourceId);
      const others = mixed.group ? [] : counted.filter(c => c.id !== tid);
      if (targetChanged) ok = true;
      if (others.length) clean = false;
      if (!record) continue;
      u.check1.perTarget.push({ target: role, changed: changed.map(c => ({ role: c.role, what: c.what })) });
      if (targetChanged) anyTargetChanged = true; else if (!selfPickUnjudged(mixed, tid, changed, ctx)) noOp.push(role);
      if (others.length) othersSeen.push({ target: role, others: others.map(c => ({ role: c.role, what: c.what })) });
      const lacking = missingRules(u.rules, gained);
      if (targetChanged && lacking.length) ruleMissing.push({ target: role, missing: lacking, gained });
      if (targetChanged && u.rules && gained.some(namesFiredPseudo)) ruleNamesPseudo.push({ target: role, gained });
      if (sourceChangeLost(ctx, noTargetChanged, tid, changed)) sourceLost.push(role);
    }
    return ok && clean;
  };
  const ruleMissing = [], ruleNamesPseudo = [], sourceLost = [];
  tryTargets(tryIds, before, true);
  if (sourceLost.length) finding('check1', 'source-change-lost-on-pick', { source: noTargetChanged.filter(c => c.id === ctx.sourceId).map(c => c.what).join('; '), examples: sourceLost.slice(0, 3), count: sourceLost.length });
  if (othersSeen.length) finding('check1', 'target-changes-others', { examples: othersSeen.slice(0, 3), count: othersSeen.length });
  if (ruleMissing.length) finding('check1', 'rule-trait-missing', { examples: ruleMissing.slice(0, 3), count: ruleMissing.length });
  if (ruleNamesPseudo.length) finding('check1', 'rule-trait-names-ability', { examples: ruleNamesPseudo.slice(0, 3), count: ruleNamesPseudo.length });
  if (tryIds.length && !anyTargetChanged && !othersSeen.length) {
    // "-1/-1 for each Swamp you control", "where X is the number of cards in your graveyard": the board has
    // none, so the right answer may be a change of 0. Only for text that does nothing but give +N/-N,
    // so a keyword grant beside a count cannot hide behind it.
    // ("Target creature gets +X/+X", one of two choices, X being said at the end of the ability: Liliana of the Dark Realms.)
    if (COUNT_DEPENDENT.test(/\bX\b/.test(u.text) ? u.text + ' ' + (u.fullText || '') : u.text) && /\bgets?\b/i.test(u.text) && !/\b(?:gains?|has|have|becomes?|loses?)\b/i.test(u.text)) u.infos.push({ code: 'count-or-condition-dependent', roles: [] });
    else {
      // The fixed board may simply have nothing the text can change (no creature with the keyword
      // being removed, every artifact already yours). The board is adjusted in the one way the
      // text asks for and the targets are tried again; only a unit that still changes nothing
      // is a finding.
      const shown = [];
      for (const adj of boardAdjustments(ctx, u, id, pseudo, tryIds)) {
        let undo = null, worked = false;
        try {
          undo = adj.apply();
          Battlefield._invalidate();
          const from = summarizeBoard();
          const r = picker.kind === 'none' ? null : candidatesFor(id, picker);
          const ids = r && r.candidates && r.candidates.length ? r.candidates.map(c => c.id) : tryIds;
          worked = tryTargets(adj.only ? ids.filter(x => adj.only.includes(x)) : ids, from, false);
        } catch (e) { worked = false; }
        finally { try { if (undo) undo(); } catch (e) { /* restored by the caller */ } Battlefield._invalidate(); }
        if (worked) { shown.push(adj.what); break; }
      }
      const limit = shown.length ? null : boardCannotShow(ctx, u, tryIds);
      if (shown.length) u.infos.push({ code: 'shown-on-adjusted-board', roles: [], what: shown[0] });
      else if (limit) u.infos.push({ code: 'board-cannot-show', roles: [], what: limit });
      else finding('check1', 'target-changes-nothing', { tried: tryIds.length });
    }
  }
  if (anyTargetChanged && noOp.length) u.infos.push({ code: 'no-op-on-some', roles: noOp });
  return { audited: true };
}

/* ─── Units with several targets, or "up to N" (classifyTargets) ───
   A pick is one target list of the site: { kind: 'single' } | { kind: 'multi', slotIndex } |
   { kind: 'slotted', slot }, and textSlot, the target of the text it stands for (null when the
   site's picker does not line up with the text, so its list is not judged). */
function pickLabel(pick) {
  return pick.kind === 'multi' ? 'pick ' + (pick.slotIndex + 1) : pick.kind === 'slotted' ? 'slot ' + (pick.slot + 1) : 'single';
}
function applyPick(unitId, pick, targetId) {
  if (pick.kind === 'multi') Battlefield.setMultiTarget(unitId, pick.slotIndex, targetId);
  else if (pick.kind === 'slotted') Battlefield.setSlottedTarget(unitId, pick.slot, targetId);
  else Battlefield.setTarget(unitId, targetId);
  Battlefield._invalidate();
}
function candidatesForPick(unitId, pick) {
  return getTargetCandidates(unitId, pick.kind === 'multi' ? { kind: 'multi', slotIndex: pick.slotIndex }
    : pick.kind === 'slotted' ? { kind: 'slotted', slot: pick.slot } : { kind: 'single' });
}

/* The permanents the text allows for target t of unit u, or { unknown }. */
function expectedForTarget(ctx, u, t) {
  const effStart = u.fullText ? u.fullText.toLowerCase().indexOf(u.text.toLowerCase().slice(0, 24)) : -1;
  const wordsBefore = (effStart > 0 ? u.fullText.slice(0, effStart) : '') + ' ' + u.text.slice(0, t.targetIndex);
  const interp = interpretPhrase(t.phrase, { before: wordsBefore, plural: t.plural });
  if (interp.unknown) return { unknown: interp.unknown };
  const exclude = interp.excludeSource || t.excludeSource || u.excludeSource;
  const ids = [], unjudged = [];
  for (const p of ctx.universe) {
    if (exclude && !t.sourceNotJudged && p.id === ctx.sourceId) continue;
    const st = ctx.preStates.get(p.id);
    if (!st || !interp.test(st, p, ctx)) continue;
    const kws = keywordsOf(st);
    if (t.untargeted) { ids.push(p.id); continue; }
    if (kws.includes('shroud')) continue;
    if (kws.includes('hexproof') && ctrlOf(st, p) !== ctx.sourceCtrl) continue;
    if (ctx.judgeProtection) {
      const prot = auditProtectedFrom(st, ctx.preStates.get(ctx.sourceId) || {});
      if (prot === null) { unjudged.push(p.id); continue; }
      if (prot) continue;
    }
    ids.push(p.id);
  }
  return { ids, unjudged };
}

function auditFiredTargets(ctx, u, id) {
  const finding = (check, code, extra) => u.findings.push(Object.assign({ check, code }, extra || {}));
  const effs = Battlefield.effects.filter(e => e.sourceId === id);
  const targeted = effs.filter(e => e.scope === 'targeted' && !e.selfTarget);
  const finalStates = Battlefield.getAllFinalStates();
  const info = getEffectInfo(id, finalStates.get(id));
  const pseudo = Battlefield.getPermById(id);
  if (info.hasText) return { skip: 'text-change-modal' };
  if (info.hasExchangeControl) return { skip: 'exchange-control-modal' };
  if (info.hasEquipSource) return { skip: 'equip' };
  if (pseudo && pseudo._refPick && !_amassApart(pseudo)) return { skip: 'ref-picker' };
  if (pseudo && (pseudo._targetsOpponentPlayer || pseudo._isEnchantPlayer)) return { skip: 'player-picker' };
  if (info.hasCopy) { const r = prepareCopy(ctx, u, id, info, finding); if (r) return r; }
  if (pseudo && pseudo._targetsChosenPlayer) { const r = prepareGiveControl(ctx, u, id, finding); if (r) return r; }
  if (pseudo && pseudo.hasBestow) return { skip: 'bestow' };
  if (effs.some(e => e.auraRestriction)) return { skip: 'aura-attach' };

  const mixedOf = (t) => mixedSubject(u.text, t.targetIndex, ctx.cardName, u.kind === 'spell');
  const mixedAll = u.targets.map(mixedOf);
  const anyMixed = mixedAll.some(m => m.source || m.group);
  u.mixed = { source: mixedAll.some(m => m.source), group: mixedAll.some(m => m.group) };
  const before = ctx.before;
  const noTargetChanged = diffSummaries(before, summarizeBoard());
  u.check1 = { noTarget: noTargetChanged.map(c => ({ role: c.role, what: c.what })), perTarget: [] };
  if (!anyMixed && noTargetChanged.length) {
    finding('check1', 'changes-with-no-target', { changed: noTargetChanged.map(c => ({ role: c.role, what: c.what })) });
  }
  if (!targeted.length) { finding('check2', 'no-targeted-effect'); return { audited: true }; }

  /* ── Check 2: the picker kind ── */
  const picker = getTargetPickerKind(id, finalStates.get(id));
  u.pickerKind = picker.kind + (picker.kind === 'multi' ? ' of ' + picker.maxTargets : picker.kind === 'slotted' ? ' of ' + picker.slots : '');
  // "up to X target creatures …, where X is your devotion to black" (Mogis's Marauder): X counted here, off the printed costs of your side.
  const dev = u.text.match(/\bup to X target\b.*\bwhere X is your devotion to (white|blue|black|red|green)\b/i);
  if (dev) {
    const c = { white: 'W', blue: 'U', black: 'B', red: 'R', green: 'G' }[dev[1].toLowerCase()];
    u.maxTargets = Battlefield.permanents.filter(p => _isPermanent(p) && p.controller === 'player_0' && !p.isFaceDown)
      .reduce((n, p) => n + (String(p.manaCost || '').match(/\{[^}]*\}/g) || []).filter(s => s.includes(c)).length, 0);
  }
  // "Up to X target creatures you control …, where X is the number of Bobbleheads you control as you activate this ability": counted off the types.
  const owned = !dev && u.text.match(/\b[Uu]p to X target\b.*\bwhere X is the number of ([A-Z][a-z]+?)s you control\b/);
  if (owned) u.maxTargets = Battlefield.permanents.filter(p => _isPermanent(p) && p.controller === 'player_0' && !p.isFaceDown && (p.printedSubtypes || []).includes(owned[1])).length;
  // Any other number the site counts itself, not asking for X ("the number of times this creature has mutated"): how many is the sweep's to check.
  const counted = !dev && !owned && /\b[Uu]p to X target\b.*\bwhere X is\b/.test(u.text) && !Battlefield.getPermById(id).hasXValue;
  if (counted) u.maxTargets = picker.kind === 'multi' ? picker.maxTargets : 1;
  const want = u.expectKind;
  let picks = [];
  if (picker.kind === 'none') finding('check2', 'no-picker');
  else if (picker.kind === 'modal') finding('check2', 'picker-not-' + want, { actual: 'modal' });
  else if (want === 'multi') {
    if ((dev || owned || counted) && u.maxTargets === 1 && picker.kind === 'single') { /* X is 1: one target. */ }
    else if (picker.kind !== 'multi') finding('check2', 'picker-not-multi', { actual: picker.kind, expectedCount: u.maxTargets === ANY_NUMBER ? 'any number' : u.maxTargets });
    else if (u.maxTargets === ANY_NUMBER ? picker.maxTargets < 2 : picker.maxTargets !== u.maxTargets) finding('check2', 'max-targets-mismatch', { actual: picker.maxTargets, expectedCount: u.maxTargets === ANY_NUMBER ? 'any number' : u.maxTargets });
    // The one target of the text, whatever picker shows it.
    picks = [picker.kind === 'multi' ? { kind: 'multi', slotIndex: 0, textSlot: 0 } : picker.kind === 'slotted' ? { kind: 'slotted', slot: 0, textSlot: null } : { kind: 'single', textSlot: 0 }];
  } else {
    const n = u.targets.length;
    if (picker.kind !== 'slotted') finding('check2', 'picker-not-slotted', { actual: picker.kind, expectedCount: n });
    else if (picker.slots !== n) finding('check2', 'slot-count-mismatch', { actual: picker.slots, expectedCount: n });
    if (picker.kind === 'slotted') for (let s = 0; s < picker.slots; s++) picks.push({ kind: 'slotted', slot: s, textSlot: picker.slots === n ? s : null });
    else if (picker.kind === 'multi') picks = [{ kind: 'multi', slotIndex: 0, textSlot: null }];
    else picks = [{ kind: 'single', textSlot: null }];
  }

  /* ── Check 2: each list; Check 1: each target of each list ── */
  u.picks = [];
  for (const pick of picks) {
    const label = pickLabel(pick);
    const t = pick.textSlot !== null ? u.targets[pick.textSlot] : null;
    const rec = { pick: label, phrase: t ? t.phrase : null, expected: null, actual: null, perTarget: [] };
    u.picks.push(rec);
    let siteIds = null;
    try {
      const r = candidatesForPick(id, pick);
      if (r.blocked) rec.blocked = r.blocked; else siteIds = r.candidates.map(c => c.id);
    } catch (e) { finding('check2', 'crash', { slot: label, error: errInfo('candidates', e) }); }
    rec.actual = siteIds ? rolesOf(siteIds) : null;
    let expectedIds = null;
    if (t) {
      const ex = expectedForTarget(ctx, u, t);
      if (ex.unknown) { rec.phraseUnknown = ex.unknown; u.phraseUnknown = (u.phraseUnknown || []).concat(ex.unknown); }
      else {
        expectedIds = ex.ids;
        rec.expected = rolesOf(expectedIds);
        if (siteIds) {
          const judged = (x) => !(t.sourceNotJudged && x === ctx.sourceId) && !(ex.unjudged || []).includes(x);
          const missing = expectedIds.filter(x => judged(x) && !siteIds.includes(x)), extra = siteIds.filter(x => judged(x) && !expectedIds.includes(x));
          if (!siteIds.length && expectedIds.length) finding('check2', 'empty-list', { slot: label, missing: rolesOf(missing), extra: [] });
          else if (missing.length || extra.length) finding('check2', 'list-mismatch', { slot: label, missing: rolesOf(missing), extra: rolesOf(extra) });
        }
      }
    }
    // Check 1, this list: each listed permanent in turn (the others left empty).
    const mixed = t ? mixedOf(t) : u.mixed;
    const tryIds = siteIds && siteIds.length ? siteIds : (expectedIds || []);
    rec.via = siteIds && siteIds.length ? 'picker' : 'text';
    const othersSeen = [], noOp = [];
    let anyTargetChanged = false;
    const tryTargets = (ids, from, record) => {
      let ok = false, clean = true;
      const srcBase = sourceChangeKeys(ctx);
      for (const tid of ids.slice(0, 14)) {
        let changed = [], gained = [], ownText = false;
        try {
          applyPick(id, pick, tid); const now = summarizeBoard(); changed = diffSummaries(from, now); gained = newTraits(from, now, tid);
          ownText = tid !== ctx.sourceId && changed.some(c => c.id === ctx.sourceId) && sourceChangedByOwnText(ctx, srcBase);
        }
        catch (e) { if (record) finding('check1', 'crash', { slot: label, error: errInfo('set target', e) }); clean = false; break; }
        finally { try { applyPick(id, pick, null); } catch (e) { /* restored by the caller */ } }
        const role = roleName(tid);
        const counted = mixed.source || ownText ? changed.filter(c => c.id !== ctx.sourceId) : changed;
        const targetChanged = changed.some(c => c.id === tid) && !(mixed.source && tid === ctx.sourceId);
        const others = mixed.group ? [] : counted.filter(c => c.id !== tid);
        if (targetChanged) ok = true;
        if (others.length) clean = false;
        if (!record) continue;
        rec.perTarget.push({ target: role, changed: changed.map(c => ({ role: c.role, what: c.what })) });
        if (targetChanged) anyTargetChanged = true; else if (!selfPickUnjudged(mixed, tid, changed, ctx)) noOp.push(role);
        if (others.length) othersSeen.push({ target: role, others: others.map(c => ({ role: c.role, what: c.what })) });
        const lacking = missingRules(t ? t.rules : u.rules, gained);
        if (targetChanged && lacking.length) ruleMissing.push({ target: role, missing: lacking, gained });
        if (targetChanged && (t ? t.rules : u.rules) && gained.some(namesFiredPseudo)) ruleNamesPseudo.push({ target: role, gained });
        if (sourceChangeLost(ctx, noTargetChanged, tid, changed)) sourceLost.push(role);
      }
      return ok && clean;
    };
    const ruleMissing = [], ruleNamesPseudo = [], sourceLost = [];
    tryTargets(tryIds, before, true);
    if (sourceLost.length) finding('check1', 'source-change-lost-on-pick', { slot: label, source: noTargetChanged.filter(c => c.id === ctx.sourceId).map(c => c.what).join('; '), examples: sourceLost.slice(0, 3), count: sourceLost.length });
    if (othersSeen.length) finding('check1', 'target-changes-others', { slot: label, examples: othersSeen.slice(0, 3), count: othersSeen.length });
    if (ruleMissing.length) finding('check1', 'rule-trait-missing', { slot: label, examples: ruleMissing.slice(0, 3), count: ruleMissing.length });
    if (ruleNamesPseudo.length) finding('check1', 'rule-trait-names-ability', { slot: label, examples: ruleNamesPseudo.slice(0, 3), count: ruleNamesPseudo.length });
    if (tryIds.length && !anyTargetChanged && !othersSeen.length) {
      if (COUNT_DEPENDENT.test(u.text) && /\bgets?\b/i.test(u.text) && !/\b(?:gains?|has|have|becomes?|loses?)\b/i.test(u.text)) u.infos.push({ code: 'count-or-condition-dependent', roles: [], slot: label });
      else {
        const shown = [];
        for (const adj of boardAdjustments(ctx, u, id, pseudo, tryIds)) {
          let undo = null, worked = false;
          try {
            undo = adj.apply();
            Battlefield._invalidate();
            const from = summarizeBoard();
            const r = candidatesForPick(id, pick);
            const ids = r && r.candidates && r.candidates.length ? r.candidates.map(c => c.id) : tryIds;
            worked = tryTargets(adj.only ? ids.filter(x => adj.only.includes(x)) : ids, from, false);
          } catch (e) { worked = false; }
          finally { try { if (undo) undo(); } catch (e) { /* restored by the caller */ } Battlefield._invalidate(); }
          if (worked) { shown.push(adj.what); break; }
        }
        const limit = shown.length ? null : boardCannotShow(ctx, u, tryIds);
        if (shown.length) u.infos.push({ code: 'shown-on-adjusted-board', roles: [], what: shown[0], slot: label });
        else if (limit) u.infos.push({ code: 'board-cannot-show', roles: [], what: limit, slot: label });
        else finding('check1', 'target-changes-nothing', { slot: label, tried: tryIds.length });
      }
    }
    if (anyTargetChanged && noOp.length) u.infos.push({ code: 'no-op-on-some', roles: noOp, slot: label });

    // "Up to two target creatures": a second pick must reach its own target too, with the first.
    if (pick.kind === 'multi' && picker.maxTargets >= 2) {
      const good = rec.perTarget.filter(x => x.changed.some(c => c.role === x.target)).map(x => x.target);
      const ids = tryIds.filter(x => good.includes(roleName(x)) && !(mixed.source && x === ctx.sourceId)).slice(0, 2);
      if (ids.length === 2) {
        let changed = [];
        try {
          applyPick(id, { kind: 'multi', slotIndex: 0 }, ids[0]);
          applyPick(id, { kind: 'multi', slotIndex: 1 }, ids[1]);
          changed = diffSummaries(before, summarizeBoard());
        } catch (e) { finding('check1', 'crash', { slot: 'pick 2', error: errInfo('set second target', e) }); }
        finally {
          try { applyPick(id, { kind: 'multi', slotIndex: 1 }, null); applyPick(id, { kind: 'multi', slotIndex: 0 }, null); } catch (e) { /* restored by the caller */ }
        }
        rec.together = { targets: rolesOf(ids), changed: changed.map(c => ({ role: c.role, what: c.what })) };
        if (!changed.some(c => c.id === ids[1])) finding('check1', 'second-pick-changes-nothing', { slot: 'pick 2', target: roleName(ids[1]) });
        const others = mixed.group ? [] : changed.filter(c => !ids.includes(c.id) && !(mixed.source && c.id === ctx.sourceId));
        if (others.length) finding('check1', 'target-changes-others', { slot: 'picks 1 and 2', examples: [{ target: rolesOf(ids).join(' + '), others: others.map(c => ({ role: c.role, what: c.what })) }], count: 1 });
      }
    }
  }
  return { audited: true };
}

function auditUnit(ctx, u, fire) {
  // Everything about a unit happens on a board that is put back afterwards.
  return withRestore(() => {
    let id;
    // (An attach pair's witnesses are on the board before it is fired: a picker leaves out what
    // arrived after the ability.)
    if (u.attachPair) ctx = addAttachPairWitnesses(ctx);
    if (u.attachTo) ctx = addAttachToWitnesses(ctx, u);
    if (u.attachOther) ctx = addAttachOtherWitnesses(ctx, u);
    if (u.attachMany) ctx = addAttachManyWitnesses(ctx, u);
    if (u.attachAny) {
      ctx = addAttachAnyWitnesses(ctx, u);
      Object.defineProperty(u, 'attachedBefore', { value: JSON.stringify(Battlefield.permanents.filter(p => !p.isManualEffect && !p.isSpell).map(p => [p.id, Battlefield._attachedTargetOf(p.id) || null])), enumerable: false });
    }
    // (Not for a mode of a modal spell: it was cast, and its board taken, before them.)
    if ((u.exchange || u.selfCopy) && u.modeIndex === undefined) ctx = addTargetingWitnesses(ctx);
    if (u.textChange && u.modeIndex === undefined) ctx = addTextChangeWitnesses(ctx);
    if (FACE_TURN_RE.test(u.text) && u.modeIndex === undefined) ctx = addFaceWitnesses(ctx, u.text);
    if (STICKER_ON_RE.test(u.text) && u.modeIndex === undefined) ctx = addStickerWitnesses(ctx, u.text);
    if (BLOCKED_BY_RE.test(u.text) && u.modeIndex === undefined) ctx = addBlockedByWitnesses(ctx);
    try {
      const pseudo = fire();
      if (!pseudo) return { skip: 'fire-returned-nothing' };
      finishPseudo(pseudo);
      id = pseudo.id;
    } catch (e) {
      u.findings.push({ check: 'check2', code: 'crash', error: errInfo('fire ' + u.kind, e) });
      return { audited: true };
    }
    if (ROUNDTRIP) { roundTripUnit(u, id); return { audited: true }; }
    try { return u.attachAny ? auditFiredAttachAny(ctx, u, id) : u.textChange ? auditFiredTextChange(ctx, u, id) : u.selfCopy ? auditFiredSelfCopy(ctx, u, id) : u.exchange ? auditFiredExchange(ctx, u, id) : u.attachPair ? auditFiredAttachPair(ctx, u, id) : u.attachOther ? auditFiredAttachOther(ctx, u, id) : u.attachMany ? auditFiredAttachMany(ctx, u, id) : u.modePair ? auditFiredModePair(ctx, u, id) : u.playerGroup ? auditFiredPlayerGroup(ctx, u, id) : u.targets ? auditFiredTargets(ctx, u, id) : auditFired(ctx, u, id); }
    catch (e) { u.findings.push({ check: 'check2', code: 'crash', error: errInfo('audit', e) }); return { audited: true }; }
  });
}

/* ═════════════════════════ Save and restore (--roundtrip) ═════════════════════════
   A saved board replays a fired ability's text as it was left after the fire-time rewrites
   (cards-battlefield.js restore -> _addAbilityPseudo), so a flag read off the text before them is
   lost on restore unless it is read off the printed fullText (Kitesail Larcenist's
   _onePickPerPlayer, daf8fa7). Each unit is fired, its first picker given its first candidate, and
   then the pseudo-permanent's own fields, its effects and every list the site's pickers offer are
   recorded, the board is serialized and restored, and the same is recorded of the restored
   pseudo-permanent (found by its timestamp). Permanents are named, never by id. */
const RT_SKIP = new Set(['id', 'timestamp', 'scryfallData', 'imageUri', 'originalCard', '_firedAtStates', '_firedAtSnapshot',
  '_firedAtGraveyards', '_castStates', '_castAtStates', '_castAtSnapshot', '_chapterRec', '_chapters', 'appliesTo', 'appliesToFn', 'fn']);
function rtName(id) {
  const p = Battlefield.getPermById(id);
  if (!p) return null;
  return p.name + (p.label ? ' ' + p.label : '') + ' @' + (p.controller || p.owner || '?');
}
function rtValue(v, depth) {
  depth = depth || 0;
  if (v === null || v === undefined) return v === null ? null : undefined;
  if (typeof v === 'function') return undefined;
  if (typeof v === 'string') {
    const n = /^[a-z]+_/.test(v) ? rtName(v) : null;
    // (Ids inside a longer string, "trig_perm_44_1_13_setType_0", are renumbered by a restore.)
    return n ? '<' + n + '>' : v.replace(/\b(?:(?:trig|act)_emblem_player_\d+_\d+_\d+_\d+|(?:(?:trig|act|cmdzone)_)?perm_\d+(?:_\d+_\d+)?|(?:spell|eff|emblem)_\d+)/g, '<id>');
  }
  if (typeof v !== 'object') return v;
  if (depth > 4) return '…';
  if (v instanceof Map) v = Object.fromEntries([...v.entries()].map(([k, x]) => [String(rtValue(k, depth + 1)), x]));
  if (v instanceof Set) v = [...v];
  if (Array.isArray(v)) return v.map(x => rtValue(x, depth + 1));
  const out = {};
  for (const k0 of Object.keys(v).sort()) {
    if (RT_SKIP.has(k0)) continue;
    // (A key may be a permanent's id: Scrambleverse's _rolledControllers.)
    const kn = /^[a-z]+_/.test(k0) ? rtName(k0) : null;
    const k = kn ? '<' + kn + '>' : k0;
    const x = rtValue(v[k0], depth + 1);
    // (Unset and false, empty or zero are the same to the site.)
    if (x === undefined || x === null || x === false || x === '' || x === 0 || (Array.isArray(x) && !x.length) ||
        (typeof x === 'object' && !Array.isArray(x) && !Object.keys(x).length)) continue;
    out[k] = x;
  }
  return out;
}
function rtCands(r) {
  if (!r) return null;
  if (Array.isArray(r)) return r.map(c => rtName(c.id) || (c.name || c.id)).sort();
  if (r.blocked) return ['BLOCKED'];
  return (r.candidates || []).map(c => rtName(c.id) || c.displayName || c.id).sort();
}
function rtTry(fn) { try { return fn(); } catch (e) { return 'ERROR ' + String(e && e.message || e).slice(0, 80); } }
function rtPickerOpts(pk) {
  const out = [];
  if (pk.kind === 'single') out.push(['single', { kind: 'single' }]);
  else if (pk.kind === 'multi') for (let i = 0; i < Math.min(pk.maxTargets || 1, 6); i++) out.push(['multi ' + i, { kind: 'multi', slotIndex: i }]);
  else if (pk.kind === 'slotted') for (let s = 0; s < pk.slots; s++) out.push(['slot ' + s, { kind: 'slotted', slot: s }]);
  else if (pk.kind === 'modal') for (const m of pk.modes || []) {
    const n = (pk.modeMaxTargets && pk.modeMaxTargets[m]) || 1;
    for (let j = 0; j < Math.min(n, 6); j++) out.push(['mode ' + m + '.' + j, { kind: 'modal', modeIndex: m, slotIndex: j }]);
  }
  return out;
}
function rtRecord(id) {
  const p = Battlefield.getPermById(id);
  const fs = Battlefield.getAllFinalStates().get(id);
  const fields = {};
  for (const k of Object.keys(p)) {
    if (RT_SKIP.has(k)) continue;
    const x = rtValue(p[k]);
    if (x === undefined || x === null || x === false || x === '' || x === 0 || (Array.isArray(x) && !x.length) ||
        (typeof x === 'object' && !Array.isArray(x) && !Object.keys(x).length)) continue;
    fields[k] = x;
  }
  // (What a Saga's chapters resolved on: which, and how many permanents they saw. The rest shows in what they do.)
  if (p._chapters && p._chapters.length) fields.chapters = p._chapters.map(r => [r.chapter, r.controller, r.states.size]);
  // (A restore leaves a phase group's signature to the next _applyFiredPhase on purpose: it names effects by id.)
  if (fields._phaseGroup) { delete fields._phaseGroup.sig; if (!Object.keys(fields._phaseGroup).length) delete fields._phaseGroup; }
  const effects = Battlefield.effects.filter(e => e.sourceId === id)
    .map(e => { const o = rtValue(e); delete o.sourceId; return JSON.stringify(o); }).sort();
  const pk = rtTry(() => getTargetPickerKind(id, fs));
  const lists = {};
  if (typeof pk === 'object') {
    lists.kind = pk.kind; lists.info = rtValue(pk.info);
    for (const [label, opts] of rtPickerOpts(pk)) lists[label] = rtTry(() => rtCands(getTargetCandidates(id, opts)));
    if (pk.many) for (let i = 0; i < pk.many; i++) lists['any number ' + i] = rtTry(() => rtCands(getTargetCandidates(id, { kind: 'multi', slotIndex: i })));
  } else lists.kind = pk;
  for (const w of ['opponent', 'player', 'enchanted']) lists['players ' + w] = rtTry(() => getPlayerCandidates(id, w).map(pl => pl.id));
  lists.copy = rtTry(() => rtCands(getCopyCandidates(id)));
  lists.ref = rtTry(() => rtCands(getRefCandidates(id)));
  lists.text = rtTry(() => rtCands(getTextChangeCandidates(id)));
  lists['exchange a'] = rtTry(() => rtCands(getExchangeControlCandidates(id, 'a')));
  lists['exchange b'] = rtTry(() => rtCands(getExchangeControlCandidates(id, 'b')));
  return { fields, effects, lists };
}
// The first picker's first candidate, picked as its renderer does.
function rtPickFirst(id) {
  const fs = Battlefield.getAllFinalStates().get(id);
  const pk = getTargetPickerKind(id, fs);
  const first = rtPickerOpts(pk)[0];
  if (!first) return null;
  const r = getTargetCandidates(id, first[1]);
  const c = r && !r.blocked && (r.candidates || [])[0];
  if (!c) return null;
  const o = first[1];
  if (o.kind === 'multi') Battlefield.setMultiTarget(id, 0, c.id);
  else if (o.kind === 'slotted') Battlefield.setSlottedTarget(id, 0, c.id);
  else if (o.kind === 'modal') Battlefield.setModalModeTarget(id, o.modeIndex, c.id, o.slotIndex);
  else Battlefield.setTarget(id, c.id);
  Battlefield._invalidate();
  let said = first[0] + ' = ' + rtName(c.id);
  // ("Attach any number of Equipment": filled up to three, beside the target it goes on when it has one.)
  if (pk.many) for (let i = o.kind === 'multi' ? 1 : 0; i < 3; i++) {
    const w = ((getTargetCandidates(id, { kind: 'multi', slotIndex: i }) || {}).candidates || [])[0];
    if (!w) break;
    Battlefield.setMultiTarget(id, i, w.id);
    Battlefield._invalidate();
    said += ', ' + rtName(w.id);
  }
  return said;
}
function rtDiff(a, b, path, out) {
  if (out.length >= 12) return out;
  const ja = JSON.stringify(a), jb = JSON.stringify(b);
  if (ja === jb) return out;
  const isObj = (x) => x && typeof x === 'object' && !Array.isArray(x);
  if (isObj(a) && isObj(b)) {
    for (const k of [...new Set([...Object.keys(a), ...Object.keys(b)])].sort()) rtDiff(a[k], b[k], path ? path + '.' + k : k, out);
    return out;
  }
  if (Array.isArray(a) && Array.isArray(b) && path === 'effects') {
    const sa = new Set(a), sb = new Set(b);
    for (const x of a) if (!sb.has(x)) out.push({ path: 'effects', before: x.slice(0, 400), after: null });
    for (const x of b) if (!sa.has(x)) out.push({ path: 'effects', before: null, after: x.slice(0, 400) });
    return out;
  }
  out.push({ path, before: ja === undefined ? null : ja.slice(0, 400), after: jb === undefined ? null : jb.slice(0, 400) });
  return out;
}
// A permanent's whole record: its own fields, effects and picker lists, its final state and the
// lists of its Equip / Reconfigure / Fortify pop-ups (getEquipCandidates).
function rtPermRecord(id) {
  const r = rtRecord(id);
  const fs = Battlefield.getAllFinalStates().get(id);
  r.final = fs ? rtValue(fs) : null;
  const eq = {};
  try {
    for (const a of Battlefield.extractActivatedAbilities((fs && fs.abilities) || []))
      if (a.isEquip || a.isFortify || a.isReconfigure) eq[a.index] = rtTry(() => rtCands(getEquipCandidates(id, a.index)));
  } catch (e) { eq.error = String(e && e.message || e).slice(0, 80); }
  r.lists.equip = eq;
  return r;
}
// Every permanent's final state (summarizeState) and the zones, by name.
function rtBoard() {
  const board = {};
  for (const [pid, st] of summarizeBoard()) board[rtName(pid) || pid] = st;
  const zones = Battlefield.players.map(pl => ({
    id: pl.id, name: pl.name, gameState: pl.gameState,
    commanders: (pl.commanders || []).map(c => ({ name: c.name, castCount: c.castCount || 0, linked: c.linkedPermId ? rtName(c.linkedPermId) || 'GONE' : null })),
    graveyard: (pl.graveyard || []).map(c => c && c.name),
    emblems: (pl.emblems || []).map(em => (em.card && em.card.name) || em.name),
  }));
  const exile = (Battlefield.exile || []).map(e => ({ name: e.card && e.card.name, owner: e.owner, with: e.exiledWithId ? rtName(e.exiledWithId) || 'GONE' : null, counters: e.counters, faceDown: !!e.isFaceDown }));
  const stacks = (Battlefield.mutateStacks || []).map(st => st.map(rtName));
  const bestow = [...(Battlefield.bestowTargets || new Map())].map(([a, b]) => [rtName(a), rtName(b)]);
  return rtValue({ board, zones, exile, stacks, bestow });
}
// The record of a source: the permanent (its timestamp finds it again after a restore) or the
// command-zone commander an eminence ability was fired from.
function rtSourceRecord(id) {
  const p = Battlefield.getPermById(id);
  if (!p || !p.abilitySourceId) return null;
  const sid = p.abilitySourceId;
  if (/^cmdzone_/.test(sid)) {
    const c = Battlefield.commanders[Number(sid.slice('cmdzone_'.length))];
    return { commander: c ? { name: c.name, castCount: c.castCount || 0, linked: c.linkedPermId ? rtName(c.linkedPermId) : null } : null };
  }
  const src = Battlefield.getPermById(sid);
  return src ? { ts: src.timestamp, rec: rtPermRecord(sid) } : { gone: sid };
}
// The player pickers a source shows (ui-timestamp.js), each given its first player.
function rtPickPlayers(id) {
  const p = Battlefield.getPermById(id);
  const out = [];
  if (!p) return out;
  const first = (w) => { const c = getPlayerCandidates(id, w); return c && c[0] && c[0].id; };
  if (p._targetsOpponentPlayer) { const pl = first('opponent'); if (pl) { Battlefield.setTargetOpponent(id, pl); out.push('opponent = ' + pl); } }
  if (p._targetsChosenPlayer) { const pl = first('player'); if (pl) { Battlefield.setTargetPlayer(id, pl); out.push('player = ' + pl); } }
  if (p._isEnchantPlayer) { const pl = first('enchanted'); if (pl) { Battlefield.setEnchantedPlayer(id, pl); out.push('enchanted = ' + pl); } }
  if (p._refPick) {
    const r = rtTry(() => getRefCandidates(id));
    const c = r && !r.blocked && Array.isArray(r.candidates) ? r.candidates[0] : (Array.isArray(r) ? r[0] : null);
    if (c) { Battlefield.setRefPerm(id, c.id); out.push('ref = ' + rtName(c.id)); }
  }
  // The Ring-bearer, on the row of what tempts its player (ringTemptedBy, cards-ring.js).
  const tempted = ringTemptedBy(id), bearer = tempted && getRingCandidates(tempted)[0];
  if (bearer) { Battlefield.setRingBearer(tempted, bearer.id); out.push('Ring-bearer = ' + rtName(bearer.id)); }
  Battlefield._invalidate();
  return out;
}
// The permanent's copy picker ("copy…"), given its first permanent as setCopyTargetFromBattlefield does.
function rtPickCopy(id) {
  const info = getEffectInfo(id, Battlefield.getAllFinalStates().get(id));
  if (!info.hasCopyCard) return null;
  const eff = Battlefield.effects.find(e => e.sourceId === id && e.type === EFFECT_TYPE.COPY);
  if (!eff || eff.params.copyTargetZone) return null;
  const r = getCopyCandidates(id);
  const c = (Array.isArray(r) ? r : (r && r.candidates) || [])[0];
  if (!c) return null;
  const copyCard = Battlefield.copiableCardOf(c.id);
  if (!copyCard) return null;
  Battlefield.setCopySource(id, JSON.parse(JSON.stringify(copyCard)));
  eff.params._copyTargetPermId = c.id;
  Battlefield._invalidate();
  Battlefield.syncCopies();
  return 'copy = ' + rtName(c.id);
}
// The whole record of a unit: the object itself (a pseudo-permanent or the card's own permanent),
// the source it was fired from, and the board around it.
function rtFull(id) {
  const p = Battlefield.getPermById(id);
  const out = (p.isTriggeredAbility || p.isActivatedAbility || p.isSpell) ? rtRecord(id) : rtPermRecord(id);
  out.source = rtSourceRecord(id);
  out.board = rtBoard();
  return out;
}
// (opts.pick false: the object's picks were made already. The restored object is found by its
// timestamp and by being a pseudo-permanent or spell, or not; its source by the source's timestamp.)
/* What a player types or chooses again after picking: X as 0, as the letter and as it was, and each "choose a …" unmade and made again. The
   text is read anew each time, with other effects for some values ("gets +X/+X and gains hexproof", Tyvar's Stand), and every pick must
   stand. Returns the differences. */
function rtChooseAgain(id) {
  const me = Battlefield.getPermById(id), out = [];
  if (me._copied) return out;
  // (The targets the text has now, by slot and mode: a value with fewer of them leaves nothing to keep a pick on.)
  const slots = () => [...new Set(Battlefield.effects.filter(e => e.sourceId === id && e.scope === 'targeted' && !e.selfTarget && !e._autoTargetSource).map(e => e._targetSlot + '|' + e.modalModeIndex))].sort().join();
  const same = (what, was) => { Battlefield._invalidate(); const now = rtRecord(id); rtDiff({ effects: was.effects, lists: was.lists }, { effects: now.effects, lists: now.lists }, '', out); if (out.length) out[0].path = what + ': ' + out[0].path; };
  if (me.hasXValue && !me.isRoom) {
    const was = rtRecord(id), x = me.xValue;
    Battlefield.setXValue(id, 0); Battlefield.setXValue(id, x); same('X typed as 0', was);
    if (!out.length) {
      const had = slots();
      Battlefield.setXValue(id, null);
      const letter = slots() === had;
      Battlefield.setXValue(id, x);
      if (!letter) return out;
      same('X as a letter', was);
    }
  }
  const SET = { chosenCreatureType: 'setChosenCreatureType', chosenCardName: 'setChosenCardName', chosenColor: 'setChosenColor', chosenLandType: 'setChosenLandType',
    chosenAbilities: 'setChosenAbilities', chosenCardType: 'setChosenCardType', chosenSide: 'setChosenSide', chosenParity: 'setChosenParity', chosenPlayerId: 'setChosenPlayer', chosenForm: 'setChosenForm', chosenOption: 'setChosenOption' };
  if (!out.length) for (const [needs, value] of FACE_CHOICE_KEYS) {
    if (!me[needs] || me[value] == null) continue;
    const was = rtRecord(id), v = me[value], had = slots();
    Battlefield[SET[value]](id, null);
    const kept = slots() === had;
    Battlefield[SET[value]](id, v);
    if (!kept) return out;
    same('chosen again (' + value + ')', was);
    if (out.length) break;
  }
  return out;
}
/* What a spell or fired ability gave is worked out once, as it resolves (CR 608.2c, 608.2h, 611.2c): with everything gone but the permanents it changed and
   the card it came from, the graveyards, hands and counters of the players emptied, each of them must keep it. (Primal Bellow's +2/+2 went with the
   last Forest, Odric's first strike with the creature that had it.) A permanent the change of board itself changes is not judged, nor a duration
   ("for as long as …"), nor an "if" about what the same words have the player make by hand first. The board is the restored one, thrown away after. */
const LATER_SKIP = /\bfor as long as\b|\bas long as you control\b|\buntil this .* leaves\b|\bcreates?\b[^]*\bif you control\b|\bcounters? on\b[^]*\bif (?:it|that \w+|this \w+) has\b/i;
const laterSig = (st) => JSON.stringify(['name', 'controller', 'supertypes', 'types', 'subtypes', 'colors', 'power', 'toughness', 'abilities', 'traits'].map(k => st[k]));
function laterBoard(u, row) {
  if (LATER_SKIP.test(u.text || '')) return;
  const sigs = (ids) => { Battlefield._invalidate(); const st = Battlefield.getAllFinalStates(); return ids.map(id => st.get(id) ? laterSig(st.get(id)) : 'none'); };
  const without = (ids) => { const all = Battlefield.effects; Battlefield.effects = all.filter(e => e.sourceId !== row.id); try { return sigs(ids); } finally { Battlefield.effects = all; } };
  const ids = Battlefield.permanents.filter(p => _isPermanent(p) && p.id !== row.abilitySourceId).map(p => p.id);
  const had = sigs(ids), bare = without(ids);
  const keep = ids.filter((id, i) => had[i] !== bare[i]).slice(0, 3);
  if (!keep.length) return;
  const stays = new Set([...keep, row.id, row.abilitySourceId]);
  for (const e of Battlefield.effects) if (e.type === EFFECT_TYPE.CONTROL && stays.has(e.targetId)) stays.add(e.sourceId);   // (Whoever took the card keeps it.)
  Battlefield.permanents = Battlefield.permanents.filter(p => stays.has(p.id));
  Battlefield.effects = Battlefield.effects.filter(e => stays.has(e.sourceId));
  for (const pl of Battlefield.players) { pl.graveyard = []; pl.gameState = { ...DEFAULT_GAME_STATE, isYourTurn: pl.gameState.isYourTurn, handSize: 0, customCounters: {} }; }
  const has = sigs(keep), bare2 = without(keep), diffs = [];
  keep.forEach((id, i) => { const j = ids.indexOf(id); if (bare2[i] === bare[j] && has[i] !== had[j]) diffs.push({ path: 'later.' + rtName(id), before: had[j], after: has[i] }); });
  if (diffs.length) u.findings.push({ check: 'roundtrip', code: 'rt-later', diffs });
}
function roundTripUnit(u, id, opts) {
  opts = opts || {};
  const picks = [];
  if (opts.pick !== false) {
    try { const pk = rtPickFirst(id); if (pk) picks.push(pk); } catch (e) { u.infos.push({ code: 'rt-pick-failed', error: errInfo('pick', e) }); }
    try { picks.push(...rtPickPlayers(id)); } catch (e) { u.infos.push({ code: 'rt-pick-failed', error: errInfo('players', e) }); }
  }
  if (opts.picks) picks.push(...opts.picks);
  if (picks.length) u.infos.push({ code: 'rt-picked', pick: picks.join('; ') });
  const isPseudo = (p) => !!(p.isTriggeredAbility || p.isActivatedAbility || p.isSpell);
  const me = Battlefield.getPermById(id);
  try { const again = rtChooseAgain(id); if (again.length) u.findings.push({ check: 'roundtrip', code: 'rt-pick-dropped', diffs: again }); }
  catch (e) { u.findings.push({ check: 'roundtrip', code: 'rt-crash', error: errInfo('choose again', e) }); }
  const wantPseudo = isPseudo(me);
  const saved = {};
  // The site drops combat that no longer holds as it draws the board (_doRenderAll), before a player can save it; put back below.
  const combat = Battlefield.permanents.map(p => [p, p.traits, p.attackingPlayerId, p.blockingId, p.controller]);
  for (const k of Object.keys(Battlefield)) if (typeof Battlefield[k] !== 'function') saved[k] = Battlefield[k];
  try {
    Battlefield.syncDurations();
    Battlefield.syncRing();
    Battlefield.syncPairs();
    Battlefield.syncLabels();
    Battlefield.syncAttached();
    Battlefield.syncCombat();
    const before = rtFull(id);
    const ts = me.timestamp;
    const data = JSON.parse(JSON.stringify(Battlefield.serialize()));
    Battlefield.restore(data);
    Battlefield._noTapCosts = Battlefield._ownIfsMet = true;
    Battlefield._invalidate();
    const np = Battlefield.permanents.find(p => p.timestamp === ts && isPseudo(p) === wantPseudo && !!p.isDungeon === !!me.isDungeon && (!p.isEmblem || p.isDungeon || !!p.commandKind));
    if (!np) u.findings.push({ check: 'roundtrip', code: 'rt-lost', diffs: [] });
    else {
      const after = rtFull(np.id);
      // (The source is compared as a record: its id changes, its timestamp does not.)
      if (before.source && before.source.ts !== undefined && after.source && after.source.ts !== before.source.ts)
        after.source = { moved: after.source.ts };
      const diffs = rtDiff(before, after, '', []);
      if (diffs.length) {
        const area = diffs.some(d => /^lists\./.test(d.path) && !/^lists\.info/.test(d.path)) ? 'rt-picker'
          : diffs.some(d => /^fields\._/.test(d.path) || /^lists\.info/.test(d.path)) ? 'rt-flag'
          : diffs.some(d => d.path === 'effects') ? 'rt-effects'
          : diffs.some(d => /^final\b/.test(d.path)) ? 'rt-final'
          : diffs.some(d => /^source\b/.test(d.path)) ? 'rt-source'
          : diffs.some(d => /^board\b/.test(d.path)) ? 'rt-board' : 'rt-field';
        u.findings.push({ check: 'roundtrip', code: area, diffs });
      }
      if (wantPseudo) laterBoard(u, np);
    }
  } catch (e) { u.findings.push({ check: 'roundtrip', code: 'rt-crash', error: errInfo('roundtrip', e) }); }
  finally {
    for (const k of Object.keys(Battlefield)) if (typeof Battlefield[k] !== 'function' && !(k in saved)) delete Battlefield[k];
    Object.assign(Battlefield, saved);
    // (An evaluation writes a permanent's controller on it, which a control effect of this unit must not leave behind for the next.)
    for (const [p, traits, attacked, blocked, controller] of combat) {
      p.controller = controller;
      p.traits = traits;
      if (attacked === undefined) delete p.attackingPlayerId; else p.attackingPlayerId = attacked;
      if (blocked === undefined) delete p.blockingId; else p.blockingId = blocked;
    }
    Battlefield._invalidate();
  }
}

/* The card's own permanent (--roundtrip): on a board of its own, with everything its row in the
   timeline asks for set as a player would (addAuditedCard's choices, X = 2 then typed as 3, every additional-cost
   toggle on, a typed CDA value), a Class at its last level, a leveler or Spacecraft past its last
   threshold, a Saga at its last chapter, its first target or the permanent an Aura is attached to,
   its players, its reference pick and its copy picker's first permanent; then turned to its other
   face (flipCard) and turned face down, each a unit of its own. Then each Equip / Reconfigure /
   Fortify ability attaches it to the first permanent its pop-up lists, and each Crew / Saddle line
   is used, the pseudo-permanent saved and restored. A commander with eminence abilities ("in the
   command zone or on the battlefield") fires each from the command zone (fireCommandZoneAbility). */
function rtOwnSetup(perm) {
  const picks = [];
  if (perm._classLevelThresholds) Battlefield.setClassLevel(perm.id, 99);
  if (perm._levelerData) Battlefield.addCounter(perm.id, 'level', 20);
  if (perm._spacecraftData) Battlefield.addCounter(perm.id, 'charge', 20);
  const lore = (perm._sagaMaxChapter || 0) - ((perm.counters && perm.counters.lore) || 0);
  if (lore > 0) Battlefield.addCounter(perm.id, 'lore', lore);
  for (const n of [1, 2, 3, 4, 5, 6]) if (perm['additionalCostLabel' + (n > 1 ? n : '')]) Battlefield.setAdditionalCostPaid(perm.id, true, n);
  // (X typed again on the row: the value it was added with is written into its scryfallData, the new one is not.)
  if (perm.hasXValue) Battlefield.setXValue(perm.id, X_VALUE + 1);
  const info = getEffectInfo(perm.id, Battlefield.getAllFinalStates().get(perm.id));
  if (info.hasCDA) Battlefield.setCDAValue(perm.id, 3);
  Battlefield._invalidate();
  const cp = rtPickCopy(perm.id);
  if (cp) picks.push(cp);
  // Soulbond's "Paired with" (Battlefield.setPaired).
  const pairs = getPairCandidates(perm.id);
  if (pairs.length) { Battlefield.setPaired(perm.id, pairs[pairs.length - 1].id); picks.push('paired with = ' + rtName(pairs[pairs.length - 1].id)); }
  return picks;
}
/* A card alone on the board must be what it is beside a card with an effect that reaches nothing: its state, the abilities it offers to
   fire (a side not chosen, a line whose condition is not met), its lists. And once a player who took it has lost it again, it is its own
   controller's as it was. (A board where nothing had an effect was not evaluated at all until 2026-12-25: Grand Abolisher, Outpost Siege,
   Mechanized Production.) */
const RT_IDLE = { name: 'Audit Idler', layout: 'normal', type_line: 'Enchantment', oracle_text: 'Creatures named Audit Nobody At All get +1/+1.', mana_cost: '{1}', cmc: 1, colors: [], color_identity: [], keywords: [] };
const RT_THIEF = { name: 'Audit Thief', layout: 'normal', type_line: 'Sorcery', oracle_text: 'Gain control of target permanent.', mana_cost: '{1}', cmc: 1, colors: [], color_identity: [], keywords: [] };
/* A card that works from the graveyard (Anger), put there between two other things: saved and opened again it has the same place in timestamp order. */
function fromTheGraveyard(card, faceIndex, rec, oracle) {
  if (faceIndex || !/\bas long as this card is in your graveyard\b/i.test(oracle.split(rec.name).join('this card').split(rec.name.split(',')[0]).join('this card'))) return;
  const u = { kind: 'own', index: undefined, label: 'in the graveyard', text: oracle.slice(0, 400), findings: [], infos: [] };
  try {
    buildBoard();
    Battlefield.addToGraveyard('player_0', JSON.parse(JSON.stringify(card)));
    Battlefield.addPermanent(JSON.parse(JSON.stringify(RT_IDLE)), { suppressPrompt: true, controller: 'player_0', owner: 'player_0' });
    const look = () => { Battlefield._invalidate(); Battlefield.getAllFinalStates(); return { order: Battlefield.permanents.slice().sort((a, b) => a.timestamp - b.timestamp).map(p => p.name), board: rtBoard() }; };
    const a = look();
    Battlefield.restore(JSON.parse(JSON.stringify(Battlefield.serialize())));
    const diffs = rtDiff(a, look(), '', []);
    if (diffs.length) u.findings.push({ check: 'roundtrip', code: 'rt-graveyard', diffs });
  } catch (e) { u.findings.push({ check: 'roundtrip', code: 'crash', error: errInfo('own ' + u.label, e) }); }
  rec.units.push(u);
}
function aloneAndBeside(card, faceIndex, rec, oracle) {
  const u = { kind: 'own', index: undefined, label: 'alone', text: oracle.slice(0, 400), findings: [], infos: [] };
  try {
    const look = (perm) => {
      Battlefield._invalidate();
      const r = rtPermRecord(perm.id), abilities = (r.final && r.final.abilities) || [];
      r.triggers = Battlefield.triggersOf(perm.id, abilities).map(t => t.effectText);
      r.activated = Battlefield.extractActivatedAbilities(abilities).map(t => t.effectText);
      return r;
    };
    // (Another permanent of each player is there, of no effect, for the lists to hold.)
    const bare = { name: 'Audit Bear', layout: 'normal', type_line: 'Creature — Bear', oracle_text: '', mana_cost: '{1}{G}', cmc: 2, power: '2', toughness: '2', colors: ['G'], color_identity: ['G'], keywords: [] };
    const clone = (x) => JSON.parse(JSON.stringify(x));
    const board = () => {
      Battlefield.clear(); Battlefield.exile = [];
      const p2 = Battlefield.addPlayer('Opponent').id;
      for (const who of [p2, 'player_0']) { Battlefield.activePlayerId = who; Battlefield.addPermanent(clone(bare), { suppressPrompt: true, controller: who, owner: who }); }
      const perm = Battlefield.addPermanent(clone(card), { suppressPrompt: true, controller: 'player_0', owner: 'player_0', faceIndex });
      return [perm, p2];
    };
    const [perm, p2] = board();
    if (!perm || perm.isManualEffect || !_isPermanent(perm)) return;
    const alone = look(perm);
    Battlefield.activePlayerId = p2;
    const thief = Battlefield.addSpell(clone(RT_THIEF), { suppressPrompt: true, controller: p2, owner: p2 });
    Battlefield.setTarget(thief.id, perm.id);
    Battlefield._invalidate(); Battlefield.getAllFinalStates();
    Battlefield.removePermanent(thief.id);
    Battlefield.activePlayerId = 'player_0';
    const back = look(perm);
    let diffs = rtDiff(alone, back, '', []);
    if (diffs.length) u.findings.push({ check: 'roundtrip', code: 'rt-stolen-back', diffs });
    Battlefield.activePlayerId = p2;
    const idler = Battlefield.addPermanent(clone(RT_IDLE), { suppressPrompt: true, controller: p2, owner: p2 });
    Battlefield.activePlayerId = 'player_0';
    // (The opponent's and of no card type and tapped, so that nobody counts it.)
    idler.printedTypes = [];
    idler.tapped = true;
    const beside = look(perm);
    // (The idle enchantment itself may be listed, and counted.)
    for (const k of Object.keys(beside.lists)) if (Array.isArray(beside.lists[k])) beside.lists[k] = beside.lists[k].filter(n => !/^Audit Idler/.test(n));
    for (const k of Object.keys(beside.lists.equip || {})) if (Array.isArray(beside.lists.equip[k])) beside.lists.equip[k] = beside.lists.equip[k].filter(n => !/^Audit Idler/.test(n));
    diffs = rtDiff(back, beside, '', []);
    if (diffs.length) u.findings.push({ check: 'roundtrip', code: 'rt-alone', diffs });
  } catch (e) { u.findings.push({ check: 'roundtrip', code: 'crash', error: errInfo('own ' + u.label, e) }); }
  rec.units.push(u);
}
/* An ability of a permanent someone has taken is theirs (CR 113.8): fired by the thief it must be, do and offer what it does fired from a
   copy of the card they own, and be the same after a save. (Craterhoof Behemoth under Mind Control gave the owner's creatures +X/+X.) */
function stolenSource(card, faceIndex, rec, oracle) {
  const clone = (x) => JSON.parse(JSON.stringify(x));
  const setUp = (stolen) => {
    buildBoard();
    const perm = addAuditedCard(clone(card), faceIndex, false), p2 = Battlefield.players[1].id;
    if (!perm || perm.isManualEffect || !_isPermanent(perm)) return null;
    // (Their own: the same permanent, theirs from the start, and the Sorcery there all the same, aimed at nothing.)
    if (!stolen) perm.owner = perm.controller = p2;
    if (!stolen) for (const e of Battlefield.effects) if (e.sourceId === perm.id) e.ownerId = p2;
    if (perm.needsChosenPlayer) Battlefield.setChosenPlayer(perm.id, 'player_0');
    Battlefield.activePlayerId = p2;
    const thief = Battlefield.addSpell(clone(RT_THIEF), { suppressPrompt: true, controller: p2, owner: p2 });
    if (stolen) Battlefield.setTarget(thief.id, perm.id);
    Battlefield._invalidate();
    Battlefield.syncLabels();
    return perm;
  };
  const listOf = (perm) => {
    const ab = (Battlefield.getAllFinalStates().get(perm.id) || {}).abilities || [];
    return [...Battlefield.triggersOf(perm.id, ab).map(a => ['trigger', a]), ...Battlefield.extractActivatedAbilities(ab).filter(a => !(a.isCrew || a.isSaddle || a.isEquip || a.isReconfigure || a.isFortify || a.isMonstrosity)).map(a => ['activated', a])]
      .filter(([, a]) => !a.isRenown).flatMap(([kind, a]) => (a.options && a.options.length ? a.options : [a.effectText]).map((t, o) => ({ kind, index: a.index, o, text: t, full: a.fullText })));
  };
  let units;
  try { const p = setUp(true); units = p ? listOf(p) : []; } catch (e) { rec.errors.push(errInfo('stolen source', e)); return; }
  for (const unit of units) {
    const u = { kind: 'stolen', index: unit.index, label: unit.kind + (unit.o ? ' option ' + (unit.o + 1) : ''), text: unit.text.slice(0, 400), findings: [], infos: [] };
    try {
      const fire = (stolen) => {
        const perm = setUp(stolen), states = Battlefield.getAllFinalStates();
        const text = unit.text.replace(/the\s+color\s+of\s+your\s+choice/i, 'red');
        const row = unit.kind === 'trigger' ? fireTriggeredWithText(perm.id, unit.index, text, unit.full, states) : Battlefield.addActivatedAbility(perm.id, unit.index, text, unit.full, states);
        if (!row) return null;
        finishPseudo(row);
        Battlefield._invalidate();
        const listed = rtRecord(row.id).lists;
        rtPickFirst(row.id); rtPickPlayers(row.id);
        Battlefield._invalidate();
        const r = { ...rtRecord(row.id), listed, board: rtBoard() };
        // (A die it rolled, whose control a card that returned itself had been under, and the card itself, whose owner is another: its state is judged by its characteristics.)
        delete r.fields.rollResults;
        delete r.fields._returnedUnder;
        for (const k of Object.keys(r.board.board)) if (r.board.board[k] && r.board.board[k].owner) delete r.board.board[k].owner;
        return { r, id: row.id };
      };
      const own = fire(false), taken = fire(true);
      if (own && taken) {
        // (Words about who owns what do tell the two apart: "return it to the battlefield under its owner's control", "you control but don't own".)
        const diffs = /\b(?:owners?|own|owned)\b/i.test(_stripReminderText(oracle)) ? [] : rtDiff(own.r, taken.r, '', []);
        if (diffs.length) u.findings.push({ check: 'roundtrip', code: 'rt-stolen-source', diffs });
        roundTripUnit(u, taken.id, { pick: false });
      } else if (!!own !== !!taken) u.findings.push({ check: 'roundtrip', code: 'rt-stolen-source', diffs: [{ path: 'fired', before: !!own, after: !!taken }] });
    } catch (e) { u.findings.push({ check: 'roundtrip', code: 'crash', error: errInfo('stolen ' + u.label, e) }); }
    rec.units.push(u);
  }
}
/* A card whose text was changed is what the card printed with the other word would be (CR 612.1): its abilities, what it offers to fire,
   its lists and what it does to the board, an Aura or Equipment put on the first permanent it lists after the change. (Utopia Sprawl bent to
   Islands listed Forests; Lair of the Hydra lost "If you control two or more other lands, …".) One colour, one basic land type and one
   creature type named in the text, each changed alone. */
const TX_COLORS = ['white', 'blue', 'black', 'red', 'green'], TX_LANDS = ['Plains', 'Island', 'Swamp', 'Mountain', 'Forest'];
const TX_TYPES = ['Goblin', 'Elf', 'Zombie', 'Human', 'Dragon', 'Soldier', 'Merfolk', 'Vampire', 'Wizard', 'Warrior', 'Spirit', 'Angel', 'Beast',
  'Elemental', 'Knight', 'Cleric', 'Rogue', 'Sliver', 'Cat', 'Wolf', 'Dinosaur', 'Pirate', 'Bird', 'Giant'];
const txPlural = (t) => ({ Elf: 'Elves', Wolf: 'Wolves', Merfolk: 'Merfolk', Plains: 'Plains' })[t] || t + 's';
function txSwap(text, names, from, to) {
  names.forEach((h, i) => { text = text.split(h).join('\u0001' + i + '\u0001'); });
  const cap = (w) => w[0].toUpperCase() + w.slice(1);
  if (txPlural(from) === from) text = text.replace(new RegExp('\\b([Ee]nchant|[Aa]n?|[Tt]arget|[Aa]nother|[Ee]nchanted) ' + from + '\\b', 'g'), '$1 ' + to);
  text = text.replace(new RegExp('\\b' + txPlural(from) + '\\b', 'g'), txPlural(to)).replace(new RegExp('\\b' + from + '\\b', 'g'), to)
    .replace(new RegExp('\\b' + cap(from) + '\\b', 'g'), cap(to)).replace(new RegExp('\\b([Nn])on' + from + '\\b', 'g'), '$1on' + to)
    .replace(new RegExp('\\b' + from + '(?=walk\\b|cycling\\b)', 'g'), to).replace(new RegExp('\\b' + from.toLowerCase() + '(?=walk\\b|cycling\\b)', 'g'), to.toLowerCase())
    .replace(/\b([Aa]) (?=(?:Island|Elf|Elemental|Angel)\b)/g, '$1n ').replace(/\b([Aa])n (?=(?:Swamp|Goblin|Forest|Plains|Mountain)\b)/g, '$1 ');
  names.forEach((h, i) => { text = text.split('\u0001' + i + '\u0001').join(h); });
  return text;
}
function changedText(card, faceIndex, rec, oracle) {
  const face = card.card_faces && card.card_faces[faceIndex] || card, name = face.name || card.name, text = _stripReminderText(oracle), tl = face.type_line || card.type_line || '';
  const names = [name, name.split(',')[0]].filter((x, i, l) => x.length > 3 && l.indexOf(x) === i), bare = names.reduce((t, n) => t.split(n).join(''), text);
  const jobs = [];
  const c = TX_COLORS.find(w => new RegExp('\\b' + w + '\\b', 'i').test(bare)), l = TX_LANDS.find(w => new RegExp('\\b' + w + 's?\\b').test(bare)),
    t = TX_TYPES.find(w => new RegExp('\\b(?:' + w + '|' + txPlural(w) + ')\\b').test(bare));
  if (c) jobs.push([c, c === 'red' ? 'green' : 'red', false]);
  if (l) jobs.push([l, l === 'Forest' ? 'Island' : 'Forest', false]);
  if (t && !/^Summon\b/.test(tl)) jobs.push([t, t === 'Goblin' ? 'Elf' : 'Goblin', true]);
  for (const [from, to, creature] of jobs) {
    const u = { kind: 'own', index: undefined, label: from + ' changed to ' + to, text: oracle.slice(0, 400), findings: [], infos: [] };
    try {
      const printed = withOracle(card, faceIndex, txSwap(text, names, from, to));
      // (A Room is both its halves.)
      if (/\bRoom\b/.test(tl)) (printed.card_faces || []).forEach((f, i) => { if (i !== faceIndex) f.oracle_text = txSwap(f.oracle_text || '', names, from, to); });
      if (creature || TX_LANDS.includes(from)) {
        const f2 = printed.card_faces && printed.card_faces[faceIndex] && printed.card_faces[faceIndex].type_line ? printed.card_faces[faceIndex] : printed;
        const line = txSwap(f2.type_line || '', [], from, to).replace(new RegExp('\\b' + txPlural(to) + '\\b', 'g'), to);
        if (printed.type_line && f2 !== printed) printed.type_line = printed.type_line.split(f2.type_line).join(line);
        f2.type_line = line;
      }
      // (Colorless, or protection from blue would stop it.)
      const spell = { name: 'Audit Bend', layout: 'normal', type_line: 'Instant', mana_cost: '{1}', cmc: 1, colors: [], color_identity: [], keywords: [],
        oracle_text: creature ? "Change the text of target spell or permanent by replacing all instances of one creature type with another. The new creature type can't be Wall. (This effect lasts indefinitely.)"
          : 'Change the text of target permanent by replacing all instances of one color word with another or one basic land type with another. (This effect lasts indefinitely.)' };
      // ("Merfolk" and "Plains" are one word for one and for many, so the plural is not judged.)
      const say = (v) => JSON.parse(JSON.stringify(v === undefined ? null : v).replace(/this (?:card|creature)\b/gi, 'this').replace(new RegExp('\\b' + txPlural(to) + '\\b', 'g'), to));
      const run = (what, bend) => {
        buildBoard();
        const perm = addAuditedCard(what, faceIndex, false);
        if (!perm || perm.isManualEffect || !_isPermanent(perm)) return null;
        const spellRow = Battlefield.addSpell(spell, { suppressPrompt: true, controller: 'player_0', owner: 'player_0' });
        if (bend) Battlefield.setTextChangeConfig(spellRow.id, perm.id, [{ from, to }]);
        for (const n of [1, 2, 3, 4, 5, 6]) if (perm['additionalCostLabel' + (n > 1 ? n : '')]) Battlefield.setAdditionalCostPaid(perm.id, true, n);
        Battlefield._invalidate();
        const lists = () => { const r = rtPermRecord(perm.id).lists; delete r.info; return r; };
        const listed = lists();
        rtPickFirst(perm.id);
        const eq = Battlefield.extractActivatedAbilities((Battlefield.getAllFinalStates().get(perm.id) || {}).abilities || []).find(a => a.isEquip || a.isReconfigure || a.isFortify);
        const on = eq && getEquipCandidates(perm.id, eq.index).candidates;
        if (on && on.length) Battlefield.applyEquipAttachment(perm.id, eq.index, on[0].id);
        Battlefield._invalidate();
        const st = Battlefield.getAllFinalStates().get(perm.id), ab = st.abilities || [], o = {};
        for (const k of ['types', 'supertypes', 'subtypes', 'colors', 'power', 'toughness', 'abilities', 'traits', 'controller']) o[k] = st[k];
        const board = rtBoard();
        delete board.board[rtName(perm.id)];
        return say({ asks: Battlefield.questionsOf(perm.id).map(q => q.label), listed, lists: lists(), own: o, triggers: Battlefield.triggersOf(perm.id, ab).map(a => a.options || a.effectText),
          activated: Battlefield.extractActivatedAbilities(ab).map(a => a.options || a.effectText), board });
      };
      const a = run(printed, false), b = run(withOracle(card, faceIndex, text), true);
      if (!a || !b) return;
      const diffs = rtDiff(a, b, '', []);
      if (diffs.length) u.findings.push({ check: 'roundtrip', code: 'rt-changed-text', diffs });
    } catch (e) { u.findings.push({ check: 'roundtrip', code: 'crash', error: errInfo('own ' + u.label, e) }); }
    rec.units.push(u);
  }
}
/* Turned face down and up again without a save (which would hide it: a restore reads the card afresh), the permanent must be what it was,
   its choices still used (Vanquisher's Banner named a type and gave nothing afterwards). It keeps its timestamp here, so the order stays;
   what it was attached to or aimed at is left out, as an Aura turned face down is no Aura. */
function turnedAndBack(card, faceIndex, rec, oracle) {
  const u = { kind: 'own', index: undefined, label: 'face down and up', text: oracle.slice(0, 400), findings: [], infos: [] };
  try {
    buildBoard();
    const perm = addAuditedCard(card, faceIndex, false);
    if (perm.isManualEffect || !_isPermanent(perm)) return;
    // (A double-faced permanent is only ever face down as a manifested card, which is turned up with its front face, CR 712.)
    if (faceIndex && Battlefield.turnStop(perm.id, 'down')) return;
    rtOwnSetup(perm);
    for (const e of Battlefield.effects) if (e.sourceId === perm.id && !e._isCounterEffect) { if (e.targetId) e.targetId = null; if (e.targetIds) e.targetIds = []; }
    Battlefield.syncCombat();
    Battlefield._invalidate();
    const look = () => { const r = rtPermRecord(perm.id); r.board = rtBoard(); for (const k of Object.keys(r.fields)) if (/^_original/.test(k)) delete r.fields[k]; return r; };
    const before = look(), ts = perm.timestamp;
    Battlefield.setFaceDown(perm.id, 'plain');
    Battlefield.setFaceDown(perm.id, null, null, { timestamp: ts });
    // (A copy only "until this creature is turned face down", which chooses again as it is turned up: Vesuvan Shapeshifter.)
    if (/\bis turned face up, you may choose another creature\b/i.test(oracle)) rtPickCopy(perm.id);
    Battlefield._invalidate();
    const diffs = rtDiff(before, look(), '', []);
    if (diffs.length) u.findings.push({ check: 'roundtrip', code: 'rt-turned', diffs });
  } catch (e) { u.findings.push({ check: 'roundtrip', code: 'crash', error: errInfo('own ' + u.label, e) }); }
  rec.units.push(u);
}
function roundTripOwn(card, faceIndex, rec, face) {
  const name = rec.name;
  const variants = [['', null]];
  const oracle = String(face.oracle_text || '');
  if (card.card_faces && TRANSFORMABLE_LAYOUTS.has(card.layout)) variants.push(['flipped', (p) => Battlefield.flipCard(p.id)]);
  if (/\b(?:morph|megamorph|disguise)\b/i.test(oracle)) variants.push(['face down', (p) => Battlefield.setFaceDown(p.id, /\bdisguise\b/i.test(oracle) ? 'cloak' : 'morph')]);
  for (const [label, turn] of variants) {
    const u = { kind: 'own', index: undefined, label, text: oracle.slice(0, 400), findings: [], infos: [] };
    try {
      buildBoard();
      const perm = addAuditedCard(card, faceIndex, false);
      const picks = rtOwnSetup(perm);
      if (turn) { turn(perm); Battlefield._invalidate(); }
      roundTripUnit(u, perm.id, { picks });
    } catch (e) { u.findings.push({ check: 'roundtrip', code: 'crash', error: errInfo('own ' + label, e) }); }
    rec.units.push(u);
  }
  turnedAndBack(card, faceIndex, rec, oracle);
  aloneAndBeside(card, faceIndex, rec, oracle);
  fromTheGraveyard(card, faceIndex, rec, oracle);
  stolenSource(card, faceIndex, rec, oracle);
  changedText(card, faceIndex, rec, oracle);
  // Equip / Reconfigure / Fortify, Crew and Saddle.
  let abilities = [];
  try {
    buildBoard();
    const perm = addAuditedCard(card, faceIndex, false);
    const fs = Battlefield.getAllFinalStates().get(perm.id);
    abilities = Battlefield.extractActivatedAbilities((fs && fs.abilities) || []).filter(a => a.isEquip || a.isFortify || a.isReconfigure || a.isCrew || a.isSaddle);
  } catch (e) { rec.errors.push(errInfo('rt equip extract', e)); }
  for (const a of abilities) {
    const kind = a.isCrew ? 'crew' : a.isSaddle ? 'saddle' : 'equip';
    const u = { kind, index: a.index, label: String(a.fullText || '').slice(0, 60), text: oracle.slice(0, 400), findings: [], infos: [] };
    try {
      buildBoard();
      const perm = addAuditedCard(card, faceIndex, false);
      rtOwnSetup(perm);
      let pseudo = null, picks = [];
      if (kind === 'crew') pseudo = Battlefield.applyCrew(perm.id, a.index, a.fullText);
      else if (kind === 'saddle') pseudo = Battlefield.applySaddle(perm.id, a.index, a.fullText);
      else {
        const r = getEquipCandidates(perm.id, a.index);
        // (The last one listed: the first is often the board's first permanent, which a restore that lost the pick would also give.)
        const cs = Array.isArray(r) ? r : (r && r.candidates) || [];
        const c = cs[cs.length - 1];
        if (c) { pseudo = Battlefield.applyEquipAttachment(perm.id, a.index, c.id); picks.push('equip = ' + rtName(c.id)); }
        else { u.infos.push({ code: 'rt-no-equip-candidate' }); }
      }
      Battlefield.evaluate();
      Battlefield._invalidate();
      if (pseudo) roundTripUnit(u, pseudo.id, { pick: false, picks });
      else if (kind !== 'equip') u.findings.push({ check: 'roundtrip', code: 'rt-not-applied', diffs: [] });
    } catch (e) { u.findings.push({ check: 'roundtrip', code: 'crash', error: errInfo(kind, e) }); }
    rec.units.push(u);
  }
  // Eminence: fired from the command zone, as fireCommandZoneAbility (ui-zones.js) does.
  if (faceIndex === 0) {
    const cf = card.card_faces ? card.card_faces[0] : card;
    const lines = extractAbilities(cf.oracle_text || card.oracle_text || '');
    lines.forEach((abilityText, ai) => {
      if (!/in the command zone or on the battlefield/i.test(abilityText)) return;
      const stripped = abilityText.replace(/^[^{\n.;"—\u2014]+[\u2014—]\s*/g, '');
      const [t] = Battlefield.extractTriggeredAbilities([stripped]);
      const [ac] = Battlefield.extractActivatedAbilities([stripped]);
      if (!t && !ac) return;
      const kind = t ? 'trigger' : 'activated';
      const u = { kind: 'command zone', index: ai, label: kind, text: abilityText.slice(0, 400), findings: [], infos: [] };
      try {
        buildBoard();
        Battlefield.addCommander(JSON.parse(JSON.stringify(card)));
        const ci = Battlefield.commanders.length - 1;
        Battlefield.modifyCommanderCast(ci, 2);
        const pseudo = Battlefield.addCommandZoneAbility(ci, ai, (t || ac).effectText, abilityText, kind, Battlefield.getAllFinalStates());
        finishPseudo(pseudo);
        Battlefield.evaluate();
        Battlefield._invalidate();
        if (pseudo) roundTripUnit(u, pseudo.id);
        else u.findings.push({ check: 'roundtrip', code: 'rt-not-applied', diffs: [] });
      } catch (e) { u.findings.push({ check: 'roundtrip', code: 'crash', error: errInfo('command zone', e) }); }
      rec.units.push(u);
    });
  }
}

/* ═════════════════════════ One card face ═════════════════════════ */

function newUnit(kind, index, label, text, cls) {
  const u = { kind, index, label, text, findings: [], infos: [],
    phrase: cls.phrase, excludeSource: cls.excludeSource, targetIndex: cls.targetIndex };
  if (cls.rules && cls.rules.length) u.rules = cls.rules;
  if (cls.attach) u.attach = cls.attach;
  if (cls.attachTo) u.attachTo = true;
  if (cls.pronounPick) u.pronounPick = true;
  if (cls.attachOther) Object.assign(u, { attachOther: cls.attachOther, phrase: cls.attachOther.what.phrase, targetIndex: cls.attachOther.what.targetIndex });
  if (cls.attachMany) Object.assign(u, { attachMany: cls.attachMany, phrase: cls.attachMany.what.phrase, targetIndex: cls.attachMany.what.targetIndex });
  if (cls.attachPair) Object.assign(u, { attachPair: cls.attachPair, phrase: cls.attachPair.what + ' / ' + cls.attachPair.to, targetIndex: cls.attachPair.whatIdx,
    expectKind: 'slotted', targets: [{ phrase: cls.attachPair.what, targetIndex: cls.attachPair.whatIdx }, { phrase: cls.attachPair.to, targetIndex: cls.attachPair.toIdx }] });
  // Several targets, or "up to N" (classifyTargets): one phrase per target of the text.
  if (cls.targets) Object.assign(u, { targets: cls.targets, expectKind: cls.expectKind, maxTargets: cls.maxTargets,
    phrase: cls.targets.map(t => t.phrase).join(' / '), targetIndex: cls.targets[0].targetIndex });
  if (cls.origin) u.origin = cls.origin;
  if (cls.selfCopy) Object.assign(u, { selfCopy: cls.selfCopy, targetIndex: cls.selfCopy.idx, phrase: cls.selfCopy.phrase });
  if (cls.textChange) Object.assign(u, { textChange: cls.textChange, targetIndex: cls.textChange.idx, phrase: cls.textChange.phrase });
  if (cls.exchange) Object.assign(u, { exchange: cls.exchange, targetIndex: (cls.exchange.a || cls.exchange.b).idx,
    phrase: cls.exchange.a ? cls.exchange.a.phrase + ' / ' + cls.exchange.b.phrase : cls.exchange.self + ' / ' + cls.exchange.b.phrase });
  if (cls.playerGroup) Object.assign(u, { playerGroup: cls.playerGroup, phrase: cls.playerGroup.clauses.map(c => c.phrase).join(' / ') });
  return u;
}

/* ─── "Whenever a creature you control enters, attach this Equipment to it" ───
   (Sai of the Shinobi; "this Aura to that creature" — Prison Term.) Nothing is targeted: "it" is what the
   trigger's condition describes, or a card the ability puts onto the battlefield (Deathrender), which can
   only be a nontoken creature of yours. The site offers a pick, so its list is judged against those words,
   read here from the text: hexproof and shroud do not count, protection from the card does (CR 702.16c-d),
   on the board plus the exchange's witnesses, one with protection from artifacts and a creature of the
   named kind on each side (addAttachToWitnesses). null for any other text, a token or manifest the ability
   makes, and "attacks alone" (Ancestral Katana: no pick; its recipes assert it). */
function classifyAttachToPronoun(text, fullText, typeLine) {
  if (!/\b(?:equipment|aura)\b/i.test(typeLine)) return null;
  const lower = String(text).replace(/’/g, "'").toLowerCase();
  const m = lower.match(/\battach (?:this (?:equipment|aura|card)|it) to (?:it|that creature)\b/);
  if (!m) return null;
  const before = lower.slice(0, m.index);
  if (/\bcreate|\bmanifest|\bcloak|\bamass|"|\benchanted creature card\b/.test(before)) return null;
  if (/\battach it\b/.test(m[0]) && !/\breturn this card\b/.test(before)) return null;
  const unit = (phrase) => ({ singular: true, phrase, excludeSource: true, targetIndex: m.index, attachTo: true });
  const cond = String(fullText || '').replace(/’/g, "'").toLowerCase().split('\n')[0];
  const entered = cond.match(/^whenever an? (.+?) enters(?: from your graveyard)?,/);
  if (entered) return unit(entered[1]);
  if (!/\b(?:put|return)\b[^.]*\bcard\b[^.]*\bbattlefield\b/.test(before)) return null;
  const mv = before.match(/\bcreature card (with mana value \d+ or less)\b/);
  return unit('nontoken creature you control' + (mv ? ' ' + mv[1] : ''));
}
/* ─── "Whenever a creature you control with flying enters, it gains haste" ───
   (Dragon Tempest.) Nothing is targeted: "it" is the permanent the trigger's condition is about, and the site, which does not know which one that
   was, offers a pick. The list must be what the whole condition allows: its controller, its keyword, its power, "nontoken", "enchanted"
   (a list that knew only "creature" offered the opponent's as well). Read here from the condition, never from the parser. A creature that
   attacks you is an opponent's (CR 508.1). Judged as "attach … to it" is, with witnesses of the named kind on both sides. Null when the condition is
   about the card itself or what it is attached to, a creature that died, a card, a player or a spell, or when the text names a target. */
const PRONOUN_PICK_RE = /(?:^|[.,] |\band )(?:(?:it|that (?:creature|permanent|token|vehicle|artifact)) (?:gets?|gains?|has|becomes?|loses?|is|can't|doesn't)\b|it's an? |double its (?:power|toughness)\b|you may have it (?:become|gain|get)\b)/;
function classifyPronounPick(text, fullText) {
  const lower = String(text || '').replace(/’/g, "'").replace(/["“][^"”]*["”]/g, 'QUOTED').toLowerCase();
  if (/\btargets?\b|\bthis (?!turn|way|combat)[a-z]+ isn't\b|\bcreates?\b|\bcopy\b|\b(?:put|return|exile|sacrifice)\b[^.]*\b(?:card|battlefield|creature)\b|\breveal/.test(lower)) return null;
  const at = PRONOUN_PICK_RE.exec(lower);
  // ("You may have this card become … it gains equip {3}": the card itself. "Destroy it. It can't be regenerated": no state shows it.)
  if (!at || /\bthis (?:card|creature|permanent|artifact) becomes?\b|\bcan't be regenerated\b/.test(lower)) return null;
  const cond = String(fullText || '').replace(/’/g, "'").split('\n')[0].replace(/^[^"“{,.]*? — (?=when|as )/i, '').toLowerCase();
  const put = /^whenever you put (?:one or more|an?) (?:[a-z0-9+/-]+ )?counters? on (an?|another) ([^,]+),/.exec(cond);
  if (put) return { singular: true, phrase: put[2], excludeSource: put[1] === 'another', targetIndex: at.index, attachTo: true, pronounPick: true };
  // ("Whenever a creature you control attacks alone": only one creature can be meant, so nothing is picked; the sweep judges the group.)
  if (/ attacks (?:a player )?alone\b/.test(cond)) return null;
  const m = /^whenever (an?|another) (.+?) (attacks|enters|blocks|becomes blocked|becomes the target|deals combat damage|deals damage|becomes tapped|becomes untapped|is turned face up|mutates|explores|gains|loses)\b([^,]*),/.exec(cond);
  if (!m || /\b(?:card|spell|opponent|player|dies|or this|this creature|leaves|dealt|source)\b(?! controls?\b)/.test(m[2].replace(/an opponent controls/, ''))) return null;
  if (/^(?:blocks|deals|becomes blocked)/.test(m[3]) && /\b(?:a|an|by|this) [a-z ]*creature\b/.test(m[4])) return null;   // (Two creatures.)
  let phrase = m[2];
  const that = phrase.match(/^(.+?)( you control| an opponent controls| you don't control)? that's ([a-z ]+)$/);
  if (that) phrase = `${that[3]} ${that[1]}${that[2] || ''}`;
  if (m[3] === 'attacks' && /^ you\b/.test(m[4]) && !/\bcontrols?\b/.test(phrase)) phrase = phrase.replace(/^([a-z' -]+?)(?= with |$)/, '$1 an opponent controls');
  return { singular: true, phrase, excludeSource: m[1] === 'another', targetIndex: at.index, attachTo: true, pronounPick: true };
}
// One of each side that the words fit, where the board has none: a token, of that power, with that keyword.
function pronounPickWitnesses(phrase, kind, mk) {
  const size = /\bpower (\d+)\b/.exec(phrase), mv = /\bmana value (\d+)\b/.exec(phrase), kw = /\bwith ([a-z ]+?)(?= you | an opponent |$)/.exec(phrase);
  const words = kw && KEYWORD_SET.has(kw[1]) ? kw[1][0].toUpperCase() + kw[1].slice(1) + (kw[1] === 'toxic' ? ' 1' : '') : '';
  if (!size && !mv && !words && !/\btoken\b/.test(phrase)) return [];
  return [['p1', 'your permanent the words fit'], ['p2', "opponent's permanent the words fit"]].map(([who, role]) => {
    const w = mk('Audit Subject', kind, words, size ? size[1] : '2', who, role);
    if (mv) w.card.cmc = +mv[1];
    if (/\btoken\b/.test(phrase)) { w.card.layout = 'token'; w.card.type_line = 'Token ' + w.card.type_line; }
    return w;
  });
}
function addAttachToWitnesses(ctx, u) {
  const c1 = addTargetingWitnesses(ctx);
  const named = (u.fullText.match(/\b[A-Z][a-z]+\b/g) || []).filter(w => subtypeWords().has(w.toLowerCase()) && !/^(?:Equipment|Aura)$/.test(w));
  const small = /\b1\/1\b/.test(u.phrase);
  const mk = (name, sub, text, pt, controller, role) => ({ role, controller, card: { name, layout: 'normal', type_line: 'Creature — ' + sub,
    oracle_text: text, mana_cost: '{6}', cmc: 6, power: pt, toughness: pt, colors: ['G'], color_identity: ['G'], keywords: [] } });
  const kind = named[named.length - 1] || 'Elemental', pt = small ? '1' : '2';
  const added = [];
  for (const w of [mk('Audit Entrant', kind, '', pt, 'p1', 'your creature of the named kind'),
    mk('Audit Entrant', kind, '', pt, 'p2', "opponent's creature of the named kind"),
    mk('Audit Rustproof', kind, 'Protection from artifacts', pt, 'p1', 'your creature with protection from artifacts'),
    mk('Audit Rustproof', kind, 'Protection from artifacts', pt, 'p2', "opponent's creature with protection from artifacts"),
    ...(u.pronounPick ? pronounPickWitnesses(u.phrase, kind, mk) : [])]) {
    const c = w.controller === 'p2' ? Battlefield.players[1].id : 'player_0';
    Battlefield.activePlayerId = c;
    const p = Battlefield.addPermanent(w.card, { suppressPrompt: true, controller: c, owner: c });
    roleOf.set(p.id, w.role);
    added.push(p);
  }
  Battlefield.activePlayerId = 'player_0';
  Battlefield._invalidate();
  return Object.assign({}, c1, { preStates: Battlefield.getAllFinalStates(), before: summarizeBoard(), universe: c1.universe.concat(added) });
}

/* ─── Any other "attach … to …" ───
   ("Attach all Auras enchanting target permanent to another permanent" — Glamer Spinners; "you may attach that Equipment to target creature you
   control" — Hammer of Nazahn; "attach this Aura to a creature you control" — Breath of Fury.) A unit beside the text's own: with Auras and
   Equipment on and beside my creature, theirs and my land, everything the site asks answered Yes and its lists tried in every combination of
   their first few entries, something must become attached somewhere else (attach-nothing), and removing the ability must put it back
   (attach-not-undone). Left out: what the ability makes (a token, a manifest), an Aura on a graveyard card or a player, "for each". */
function attachesSomething(text) {
  const t = String(text || '').replace(/’/g, "'").replace(/["“][^"”]*["”]/g, '').replace(/\([^)]*\)/g, '');
  const m = /\battach(?:es)? (?!to\b)([^.;]*?) to ([^.;,]+)/i.exec(t);
  if (!m || /\b(?:player|opponent|opponents|you)\s*$/i.test(m[2]) || /\b(?:player|opponent)\b/i.test(m[2].split(' ').slice(0, 3).join(' ')) || /\bopponents\b|\bcards? in a graveyard\b/i.test(m[2])) return false;
  const before = t.slice(0, m.index);
  return !/\b(?:creates?|manifests?|cloaks?|amass(?:es)?|incubate|transform)\b|\bfor each\b[^.]*$|\benchanted creature card\b|\bcreature cards?\b[^"]*\bbattlefield\b/i.test(before) && !/\btokens?\b/i.test(m[0]);
}
function addAttachAnyWitnesses(ctx, u) {
  const c1 = addAttachPairWitnesses(ctx), added = [];
  const byRole = (role) => [...roleOf.keys()].find(k => roleOf.get(k) === role && Battlefield.getPermById(k));
  const put = (name, typeLine, text, who, role, on, extra) => {
    const pl = Battlefield.players[who].id;
    Battlefield.activePlayerId = pl;
    const p = Battlefield.addPermanent(Object.assign({ name, layout: 'normal', type_line: typeLine, oracle_text: text, mana_cost: '{1}', cmc: 1,
      colors: [], color_identity: [], keywords: [] }, extra || {}), { suppressPrompt: true, controller: pl, owner: pl });
    roleOf.set(p.id, role);
    added.push(p);
    if (on) Battlefield._attachPermTo(p.id, on);
    return p.id;
  };
  const kind = /\bto an? ([A-Z][a-z]+) you control\b/.exec(u.text);
  if (kind) put('Audit Bearer', 'Creature — ' + kind[1], '', 0, 'your ' + kind[1], null, { power: '2', toughness: '2' });
  const land = put('Audit Grove', 'Land', '', 0, 'your land with an Aura'), src = Battlefield.getPermById(ctx.sourceId);
  put('Audit Glade', 'Land', '', 0, 'your other land');
  put('Audit Moss', 'Enchantment — Aura', 'Enchant land', 0, 'your aura on a land', land);
  put('Audit Hilt', 'Artifact — Equipment', 'Equipped creature gets +1/+0.\nEquip {1}', 0, 'your equipment on a creature', byRole('your bear'));
  put('Audit Pommel', 'Artifact — Equipment', 'Equipped creature gets +1/+0.\nEquip {1}', 1, "opponent's equipment on a creature", byRole("opponent's zombie"));
  if (src && (src.printedTypes || []).includes('Creature')) put('Audit Strap', 'Artifact — Equipment', 'Equipped creature gets +1/+0.\nEquip {1}', 0, 'your equipment on the card', src.id);
  // (The card itself, an Aura, on what its trigger is about.)
  if (src && (src.printedSubtypes || []).includes('Aura') && !Battlefield._attachedTargetOf(src.id)) Battlefield._attachPermTo(src.id, /\benchant(?:ed)? land\b/i.test((src.oracleText || '')) ? land : byRole('your bear'));
  Battlefield.activePlayerId = 'player_0';
  Battlefield._invalidate();
  return Object.assign({}, c1, { preStates: Battlefield.getAllFinalStates(), before: summarizeBoard(), universe: c1.universe.concat(added) });
}
function auditFiredAttachAny(ctx, u, id) {
  const finding = (code, extra) => u.findings.push(Object.assign({ check: 'check1', code }, extra || {}));
  const pseudo = Battlefield.getPermById(id);
  for (let n = 1; n <= 6; n++) if (pseudo['additionalCostLabel' + (n > 1 ? n : '')]) Battlefield.setAdditionalCostPaid(id, true, n);
  if (pseudo.hasXValue) Battlefield.setXValue(id, 5);
  const where = () => JSON.stringify(Battlefield.permanents.filter(p => !p.isManualEffect && !p.isSpell).map(p => [p.id, Battlefield._attachedTargetOf(p.id) || null]));
  const was = u.attachedBefore, fs = Battlefield.getAllFinalStates().get(id), pk = getTargetPickerKind(id, fs);
  u.pickerKind = pk.kind;
  const lists = rtPickerOpts(pk).map(x => x[1]);
  if (pk.many) lists.push({ kind: 'multi', slotIndex: 0 });
  const pick = (o, t) => { applyPick(id, o, t); Battlefield._invalidate(); };
  let moved = where() !== was, tried = 0;
  const walk = (i) => {
    if (moved || i >= Math.min(lists.length, 3)) return;
    for (const c of ((getTargetCandidates(id, lists[i]) || {}).candidates || []).slice(0, 12)) {
      pick(lists[i], c.id); tried++;
      if (where() !== was) { moved = true; return; }
      walk(i + 1);
      if (moved) return;
    }
  };
  walk(0);
  u.check1 = { noTarget: [], perTarget: [], attached: moved, tried };
  if (!moved) finding('attach-nothing', { tried });
  Battlefield.removePermanent(id);
  if (moved && where() !== was) finding('attach-not-undone', { examples: [{ target: 'the ability removed', others: [] }], count: 1 });
  return { audited: true };
}

/* ─── "Attach target Equipment you control to target creature you control" ───
   (Brass Squire, Kor Outfitter, Magnetic Theft; "target Aura you control" — Aura Finesse.) The site
   gives the ability a picker per target ("slotted": slot 1 the Aura or Equipment, slot 2 what it is
   attached to) and attaches once both are picked (Battlefield._applyFiredAttach). Judged on the board
   plus witnesses only this unit sees: an unattached Equipment of each player's and an Aura of each
   player's on one of their creatures. Check 2: each list against its target's words. Check 1: nothing
   changes until both are picked; with the first Aura or Equipment the list offers, each listed
   permanent of slot 2 must change it alone (and what that Aura was on before); with the first of slot
   2, each listed Aura or Equipment likewise; clearing slot 2 must put the board back. */
const ATTACH_PAIR_RE = /\battach (?:up to one )?(target ((?:aura|equipment)(?: or (?:aura|equipment))?\b[^.;]*?)) to (?:up to one )?(?:another )?(target ([^.;]+))/;
function classifyAttachPair(text) {
  const lower = String(text || '').replace(/’/g, "'").replace(/["“][^"”]*["”]/g, (q) => 'q'.repeat(q.length)).toLowerCase();
  const m = lower.match(ATTACH_PAIR_RE);
  if (!m || /\bany number of target\b/.test(lower)) return null;
  const whatIdx = m.index + m[0].indexOf(m[1]), toIdx = m.index + m[0].lastIndexOf(m[3]);
  const to = extractPhrase(lower.slice(toIdx + 'target'.length).trim());
  if (!to) return null;
  return { attachPair: { what: m[2].trim(), to, whatIdx, toIdx } };
}
function attachPairWitnesses() {
  const mk = (name, typeLine, text, controller, role) => ({ role, controller, card: {
    name, layout: 'normal', type_line: typeLine, oracle_text: text, mana_cost: '{1}', cmc: 1,
    colors: [], color_identity: [], keywords: [] } });
  return [
    mk('Audit Blade', 'Artifact — Equipment', 'Equipped creature gets +1/+0.\nEquip {1}', 'p1', 'your equipment'),
    mk('Audit Blade', 'Artifact — Equipment', 'Equipped creature gets +1/+0.\nEquip {1}', 'p2', "opponent's equipment"),
    Object.assign(mk('Audit Charm', 'Enchantment — Aura', 'Enchant creature\nEnchanted creature gets +0/+1.', 'p1', 'your aura'), { on: 'your bear' }),
    Object.assign(mk('Audit Charm', 'Enchantment — Aura', 'Enchant creature\nEnchanted creature gets +0/+1.', 'p2', "opponent's aura"), { on: "opponent's zombie" }),
  ];
}
function addAttachPairWitnesses(ctx) {
  const byRole = (role) => [...roleOf.keys()].find(k => roleOf.get(k) === role && Battlefield.getPermById(k));
  const added = [];
  for (const w of attachPairWitnesses()) {
    const c = w.controller === 'p2' ? Battlefield.players[1].id : 'player_0';
    Battlefield.activePlayerId = c;
    const p = Battlefield.addPermanent(JSON.parse(JSON.stringify(w.card)), { suppressPrompt: true, controller: c, owner: c });
    roleOf.set(p.id, w.role);
    added.push(p.id);
    if (w.on && byRole(w.on)) Battlefield.setTarget(p.id, byRole(w.on));
  }
  Battlefield.activePlayerId = 'player_0';
  Battlefield._invalidate();
  return Object.assign({}, ctx, { preStates: Battlefield.getAllFinalStates(), before: summarizeBoard(), universe: ctx.universe.concat(added.map(x => Battlefield.getPermById(x))) });
}
function auditFiredAttachPair(c2, u, id) {
  const finding = (check, code, extra) => u.findings.push(Object.assign({ check, code }, extra || {}));
  const before = c2.before;
  const kind = getTargetPickerKind(id, Battlefield.getAllFinalStates().get(id));
  u.pickerKind = kind.kind;
  if (kind.kind !== 'slotted' || kind.slots !== 2) { finding('check2', 'wrong-picker-kind', { expected: 'slotted', actual: kind.kind + (kind.slots ? ' ' + kind.slots : '') }); return { audited: true }; }
  const pa = u.attachPair, picks = [{ kind: 'slotted', slot: 0 }, { kind: 'slotted', slot: 1 }];
  const lists = picks.map(pk => ((candidatesForPick(id, pk).candidates) || []).map(c => c.id));
  u.picks = [];
  [[pa.what, pa.whatIdx], [pa.to, pa.toIdx]].forEach(([phrase, idx], k) => {
    const rec = { pick: pickLabel(picks[k]), phrase, expected: null, actual: rolesOf(lists[k]), perTarget: [] };
    u.picks.push(rec);
    const exp = expectedForTarget(c2, u, { phrase, targetIndex: idx, plural: false });
    if (exp.unknown) { rec.phraseUnknown = exp.unknown; u.phraseUnknown = (u.phraseUnknown || []).concat(exp.unknown); return; }
    rec.expected = rolesOf(exp.ids);
    const missing = exp.ids.filter(x => !lists[k].includes(x)), extra = lists[k].filter(x => !exp.unjudged.includes(x) && !exp.ids.includes(x));
    if (!lists[k].length && exp.ids.length) finding('check2', 'empty-list', { slot: rec.pick, missing: rolesOf(missing), extra: [] });
    else if (missing.length || extra.length) finding('check2', 'list-mismatch', { slot: rec.pick, missing: rolesOf(missing), extra: rolesOf(extra) });
  });
  /* Check 1 */
  const attachedOf = (x) => Battlefield._attachedTargetOf(x);
  u.check1 = { noTarget: diffSummaries(before, summarizeBoard()).map(c => ({ role: c.role, what: c.what })), perTarget: [] };
  if (u.check1.noTarget.length) finding('check1', 'changes-with-no-target', { changed: u.check1.noTarget });
  if (!lists[0].length || !lists[1].length) return { audited: true };
  // The Aura or Equipment tried first: an unattached one when the list has one.
  const what0 = lists[0].find(x => !attachedOf(x)) || lists[0][0];
  applyPick(id, picks[0], what0);
  const half = diffSummaries(before, summarizeBoard());
  if (half.length) finding('check1', 'changes-with-one-target', { changed: half.map(c => ({ role: c.role, what: c.what })) });
  applyPick(id, picks[0], null);
  const others = [], noOp = [], notUndone = [];
  const tryPair = (what, to) => {
    const prev = attachedOf(what);
    applyPick(id, picks[0], what);
    applyPick(id, picks[1], to);
    const changed = diffSummaries(before, summarizeBoard());
    const allowed = new Set([to, prev].filter(Boolean));
    u.check1.perTarget.push({ target: roleName(what) + ' to ' + roleName(to), changed: changed.map(c => ({ role: c.role, what: c.what })) });
    if (to !== prev && !changed.some(c => c.id === to)) noOp.push(roleName(what) + ' to ' + roleName(to));
    const bad = changed.filter(c => !allowed.has(c.id));
    if (bad.length) others.push({ target: roleName(what) + ' to ' + roleName(to), others: bad.map(c => ({ role: c.role, what: c.what })) });
    applyPick(id, picks[1], null);
    applyPick(id, picks[0], null);
    const left = diffSummaries(before, summarizeBoard());
    if (left.length) notUndone.push({ target: roleName(what) + ' to ' + roleName(to), left: left.map(c => ({ role: c.role, what: c.what })) });
  };
  for (const to of lists[1].slice(0, 10)) tryPair(what0, to);
  const to0 = lists[1].find(x => x !== attachedOf(what0)) || lists[1][0];
  for (const what of lists[0].slice(0, 6)) if (what !== what0) tryPair(what, to0);
  if (others.length) finding('check1', 'target-changes-others', { examples: others.slice(0, 3), count: others.length });
  if (noOp.length === u.check1.perTarget.length) finding('check1', 'target-changes-nothing', { tried: noOp.length });
  else if (noOp.length) u.infos.push({ code: 'no-op-on-some', roles: noOp });
  if (notUndone.length) finding('check1', 'attach-not-undone', { examples: notUndone.slice(0, 3), count: notUndone.length });
  return { audited: true };
}

/* ─── "Attach up to one target Equipment you control to it" ───
   What is attached is picked and where it goes is not a target of its own:
     to the card ("to it", "to her", "to this card": Cloud, Ex-SOLDIER; Amy Rose; Kazuul's Toll Collector);
     to the creature that entered ("Whenever this card or another Cat you control enters, … to that creature": Kemba), a second pick;
     to the target named before ("You may attach an Equipment you control to it": Resolute Strike, only "if it's a Warrior").
   "An Equipment you control" is no target: hexproof and shroud do not count, nor for the creature that entered. Judged on the board plus an
   unattached Equipment and an Aura of each player's, Equipment with shroud (yours), hexproof (the opponent's) and mana value 3 (yours), and
   for the creature that entered or a named kind, creatures of that kind, one with protection from artifacts. Check 2: the picker kind and
   each list; with an Equipment picked, the entrant's list loses the creature with protection; "if it's a Warrior", the list is empty for a
   target that is none; Yuffie's list has the Equipment she just took. Check 1: nothing changes with only one half picked; each Equipment
   changes where it goes and what it was on, nothing else; clearing the pick undoes it.
   null for any other text ("any number of": classifyAttachMany; a token the ability makes, a card it returns: Winter Soldier). */
const ATTACH_OTHER_RE = /\battach (?:up to one )?(target|an) ((?:equipment|aura)\b[^.;]*?) to (it|her|him|that creature|this (?:card|creature|permanent))(?=[.;]|$)/;
function classifyAttachOther(text, fullText, kind) {
  const lower = String(text || '').replace(/’/g, "'").toLowerCase();
  const m = lower.match(ATTACH_OTHER_RE);
  if (!m || /["“]|\bcreate|\breturn this card\b/.test(lower.slice(0, m.index))) return null;
  if (m[1] === 'an' && !/^(?:equipment|aura) you control$/.test(m[2])) return null;
  const before = lower.slice(0, m.index), after = lower.slice(m.index + m[0].length);
  const spec = { what: { phrase: m[2], targetIndex: m.index, untargeted: m[1] === 'an' } };
  const t = before.lastIndexOf('target ');
  if (t >= 0) {
    const phrase = extractPhrase(before.slice(t + 'target'.length).trim().replace(/^(.*?) until\b.*$/, '$1').replace(/^(.*?) for as long as\b.*$/, '$1'));
    if (!phrase) return null;
    spec.first = { phrase, targetIndex: t };
  }
  const cond = String(fullText || '').toLowerCase().split('\n')[0].replace(/^[^"“{]*? — (?=when|at )/, '');
  if (/^this /.test(m[3])) { if (kind === 'spell') return null; spec.to = 'card'; }
  else if (spec.first) {
    spec.to = 'first';
    const only = before.match(/\bif (?:it's|that creature is) an? ([a-z]+), (?:you may )?$/);
    if (only) spec.onlyIf = only[1];
  } else if (m[3] === 'that creature') {
    const entered = cond.match(/^whenever this card or another (.+?) enters,/);
    if (!entered) return null;
    spec.to = 'entrant'; spec.entrant = entered[1];
  } else if (/^when(?:ever)? this card (?!or )/.test(cond)) spec.to = 'card';
  else return null;
  const boost = after.match(/\btarget ([^.]+?) gets \+(?:x|\d+)\/\+0\b/);
  if (boost) spec.boost = { phrase: boost[1], targetIndex: m.index + m[0].length + boost.index, excludeSource: /\bother $/.test(after.slice(0, boost.index)) };
  return { attachOther: spec };
}
function addAttachOtherWitnesses(ctx, u) {
  const text = u.fullText || u.text;
  let c = addAttachToWitnesses(ctx, { fullText: text, phrase: '' });
  c = addAttachPairWitnesses(c);
  const added = [];
  for (const [name, words, cmc, who, role] of [['Audit Veiled Blade', 'Shroud\n', 1, 0, 'your equipment with shroud'],
    ['Audit Warded Blade', 'Hexproof\n', 1, 1, "opponent's equipment with hexproof"], ['Audit Greatblade', '', 3, 0, 'your equipment of mana value 3']]) {
    const pl = Battlefield.players[who].id;
    Battlefield.activePlayerId = pl;
    const p = Battlefield.addPermanent({ name, layout: 'normal', type_line: 'Artifact — Equipment', oracle_text: words + 'Equipped creature gets +1/+0.\nEquip {1}',
      mana_cost: '{' + cmc + '}', cmc, colors: [], color_identity: [], keywords: [] }, { suppressPrompt: true, controller: pl, owner: pl });
    roleOf.set(p.id, role);
    added.push(p);
  }
  Battlefield.activePlayerId = 'player_0';
  // An attacker for "up to one other target attacking creature".
  if (u.attachOther && u.attachOther.boost && /\battacking\b/.test(u.attachOther.boost.phrase)) {
    for (const p of c.universe.filter(x => roleOf.get(x.id) === 'your bear' || x.id === ctx.sourceId)) if (!(p.traits || []).includes('Attacking')) Battlefield.toggleAttacking(p.id);
  }
  Battlefield._invalidate();
  return Object.assign({}, c, { preStates: Battlefield.getAllFinalStates(), before: summarizeBoard(), universe: c.universe.concat(added) });
}
function auditFiredAttachOther(c2, u, id) {
  const finding = (check, code, extra) => u.findings.push(Object.assign({ check, code }, extra || {}));
  const s = u.attachOther, slotted = !!(s.first || s.entrant || s.boost);
  const kind = getTargetPickerKind(id, Battlefield.getAllFinalStates().get(id));
  u.pickerKind = kind.kind;
  if (slotted ? kind.kind !== 'slotted' || kind.slots !== 2 : kind.kind !== 'single') {
    finding('check2', 'wrong-picker-kind', { expected: slotted ? 'slotted 2' : 'single', actual: kind.kind + (kind.slots ? ' ' + kind.slots : '') });
    return { audited: true };
  }
  const slot = (n) => ({ kind: 'slotted', slot: n });
  const whatPick = !slotted ? { kind: 'single' } : slot(s.first ? 1 : 0), otherPick = slotted ? slot(s.first ? 0 : 1) : null;
  const listOf = (pick) => ((candidatesForPick(id, pick).candidates) || []).map(c => c.id);
  u.picks = [];
  const judge = (label, pick, exp) => {
    const list = listOf(pick), rec = { pick: label, phrase: u.phrase, expected: null, actual: rolesOf(list), perTarget: [] };
    u.picks.push(rec);
    if (exp.unknown) { rec.phraseUnknown = exp.unknown; u.phraseUnknown = (u.phraseUnknown || []).concat(exp.unknown); return list; }
    rec.expected = rolesOf(exp.ids);
    const missing = exp.ids.filter(x => !list.includes(x)), extra = list.filter(x => !(exp.unjudged || []).includes(x) && !exp.ids.includes(x));
    if (!list.length && exp.ids.length) finding('check2', 'empty-list', { slot: label, missing: rolesOf(missing), extra: [] });
    else if (missing.length || extra.length) finding('check2', 'list-mismatch', { slot: label, missing: rolesOf(missing), extra: rolesOf(extra) });
    return list;
  };
  const stateOf = (x) => c2.preStates.get(x) || {};
  const rustproof = (x) => keywordsOf(stateOf(x)).some(k => /^protection from artifacts/i.test(k)) || (stateOf(x).abilities || []).some(a => /^protection from artifacts/i.test(a));
  const isCreature = (x) => (stateOf(x).types || []).includes('Creature');
  const whatExp = expectedForTarget(c2, u, s.what);
  const whats = judge('the Equipment', whatPick, whatExp);
  let others = [];
  if (s.entrant) {
    const e = expectedForTarget(c2, u, { phrase: s.entrant, targetIndex: 0, untargeted: true });
    if (e.ids) e.ids = e.ids.filter(isCreature);
    others = judge('the creature that entered', otherPick, e);
    if (whats.length && e.ids) {
      applyPick(id, whatPick, whats[0]);
      judge('the creature that entered, an Equipment picked', otherPick, { ids: e.ids.filter(x => !rustproof(x)) });
      applyPick(id, whatPick, null);
      others = others.filter(x => !rustproof(x));
    }
  } else if (otherPick) others = judge('the other target', otherPick, expectedForTarget(c2, u, s.first || s.boost));
  const kindOk = (x) => !s.onlyIf || (stateOf(x).subtypes || []).some(t => t.toLowerCase() === s.onlyIf) || stateOf(x).isAllCreatureTypes;
  if (s.to === 'first' && whatExp.ids) {
    for (const x of others.slice(0, 14)) {
      applyPick(id, otherPick, x);
      judge('the Equipment, for ' + roleName(x), whatPick, { ids: kindOk(x) && !rustproof(x) ? whatExp.ids : [] });
      applyPick(id, otherPick, null);
    }
  }
  if (s.to === 'card' && s.first && whatExp.ids) {
    const taken = others.find(x => roleOf.get(x) === "opponent's equipment");
    if (taken) { applyPick(id, otherPick, taken); judge('the Equipment, with one just taken', whatPick, { ids: whatExp.ids.concat(taken) }); applyPick(id, otherPick, null); }
  }
  /* Check 1 */
  const attachedOf = (x) => Battlefield._attachedTargetOf(x);
  const names = (l) => l.map(c => ({ role: c.role, what: c.what }));
  u.check1 = { noTarget: names(diffSummaries(c2.before, summarizeBoard())), perTarget: [] };
  if (u.check1.noTarget.length) finding('check1', 'changes-with-no-target', { changed: u.check1.noTarget });
  const wrong = [], noOp = [], notUndone = [];
  const tryOne = (what, to) => {
    if (otherPick && s.to !== 'card') {
      if (s.entrant) { applyPick(id, whatPick, what); const half = diffSummaries(c2.before, summarizeBoard()); if (half.length) finding('check1', 'changes-with-one-target', { changed: names(half) }); applyPick(id, whatPick, null); }
      applyPick(id, otherPick, to);
    }
    const base = summarizeBoard(), prev = attachedOf(what), label = roleName(what) + ' to ' + roleName(to);
    applyPick(id, whatPick, what);
    const changed = diffSummaries(base, summarizeBoard());
    u.check1.perTarget.push({ target: label, changed: names(changed) });
    if (attachedOf(what) !== to || (to !== prev && !changed.some(c => c.id === to))) noOp.push(label);
    const bad = changed.filter(c => c.id !== to && c.id !== prev);
    if (bad.length) wrong.push({ target: label, others: names(bad) });
    applyPick(id, whatPick, null);
    const left = diffSummaries(base, summarizeBoard());
    if (left.length) notUndone.push({ target: label, left: names(left) });
    if (otherPick && s.to !== 'card') applyPick(id, otherPick, null);
  };
  const tos = s.to === 'card' ? [c2.sourceId] : others.filter(x => kindOk(x) && !rustproof(x)).slice(0, 8);
  if (whats.length) for (const to of tos) tryOne(whats[0], to);
  if (tos.length) for (const what of whats.slice(1, 6)) tryOne(what, tos[0]);
  // (Amy Rose's other target gets its boost alone. How much is her recipes' to say: the audit reads every card with X = 2.)
  if (s.boost && others.length) {
    applyPick(id, otherPick, others[0]);
    const changed = diffSummaries(c2.before, summarizeBoard());
    if (changed.length !== 1 || changed[0].id !== others[0]) wrong.push({ target: roleName(others[0]), others: names(changed) });
    applyPick(id, otherPick, null);
  }
  if (wrong.length) finding('check1', 'target-changes-others', { examples: wrong.slice(0, 3), count: wrong.length });
  if (noOp.length) finding('check1', 'target-changes-nothing', { tried: noOp.length, roles: noOp });
  if (notUndone.length) finding('check1', 'attach-not-undone', { examples: notUndone.slice(0, 3), count: notUndone.length });
  return { audited: true };
}

/* ─── "Attach any number of [target] Equipment you control to …", "attach all Equipment you control to this card" ───
   (Armory Automaton, Super-Soldier Serum, Thorin, Beatrix, Ardenn, Heavenly Blademaster, Battlefield Improvisation, Armed and Armored; Bruna's
   "attach to it any number of Auras on the battlefield"; all: Balan, Vulshok Battlemaster.) A list per pick and one more for the Auras and
   Equipment, beside a picker for what they go on when that is a target or chosen; "all" has no picker. Same witnesses as above; an Aura's or
   Equipment's trigger about "enchanted creature" is fired with the card on your bear; "if that creature is attacking" with your bear attacking.
   Check 2: the picker kind, and the first list for each permanent they can go on: untargeted, only what can be attached there by the audit's
   own reading (protection, "Enchant creature"; another Enchant line is not judged); targeted, all of them, and one that can't be attached is
   left alone and the row says so. The second list has what the first has less its pick. Check 1: nothing changes until both halves are picked;
   what they go on, picked alone, changes only by its own "gets +2/+2"; two picks leave the board as attaching the two by hand does; the first taken back leaves the second alone; removing the ability restores it. */
const ATTACH_MANY_RE = /\battach (?:(any number of|all) (target )?((?:auras?|equipment)(?: and (?:auras?|equipment))?(?: you control| on the battlefield)?) to (it|him|her|that creature|this (?:card|creature|permanent)|target [^.;]+?)(?=[.;]|$)|to it (any number of) (auras|equipment) on the battlefield\b)/;
function classifyAttachMany(text, fullText, kind) {
  const lower = String(text || '').replace(/’/g, "'").toLowerCase();
  const m = lower.match(ATTACH_MANY_RE);
  if (!m || /["“]/.test(lower.slice(0, m.index))) return null;
  const words = (m[3] || m[6]).replace(/ on the battlefield$/, '').replace(/auras/g, 'aura').replace(' and ', ' or ');
  const spec = { all: m[1] === 'all', what: { phrase: words, targetIndex: m.index, untargeted: !m[2] } };
  const before = lower.slice(0, m.index), to = m[4] || 'it';
  const cond = String(fullText || '').toLowerCase().split('\n')[0];
  const chosen = before.match(/\bchoose an? ([^.]+ you control)\. $/), t = before.lastIndexOf('target ');
  if (/^target /.test(to)) spec.dest = { phrase: to.slice(7).replace(/ or player$/, ''), targetIndex: m.index + m[0].indexOf(to) };
  else if (/^this /.test(to)) spec.to = 'card';
  else if (chosen) spec.dest = { phrase: chosen[1], targetIndex: chosen.index, untargeted: true, creature: true };
  else if (t >= 0) {
    spec.dest = { phrase: extractPhrase(before.slice(t + 7)), targetIndex: t };
    spec.attacking = /\bif (?:it's|that creature is) attacking, (?:you may )?$/.test(before);
    spec.boost = /^ gets \+/.test(before.slice(t + 7 + (spec.dest.phrase || '').length));
    if (!spec.dest.phrase) return null;
  } else if (/^when(?:ever)? (?:enchanted|equipped) creature /.test(cond)) spec.to = 'host';
  else if (/^when(?:ever)? this (?:card|creature) (?!or )/.test(cond) || (kind === 'trigger' && /^when(?:ever)? [^,]+ (?:enters|attacks)\b/.test(cond) && !/^when(?:ever)? (?:an?|another|one or more|target)\b/.test(cond))) spec.to = 'card';
  else return null;
  return { attachMany: spec };
}
function addAttachManyWitnesses(ctx, u) {
  const c = addAttachOtherWitnesses(ctx, u);
  const bear = c.universe.find(p => roleOf.get(p.id) === 'your bear');
  if (u.attachMany.attacking && !(bear.traits || []).includes('Attacking')) Battlefield.toggleAttacking(bear.id);
  if (u.attachMany.to === 'host') { Battlefield.setTarget(ctx.sourceId, bear.id); c.hostId = bear.id; }
  Battlefield._invalidate();
  return Object.assign(c, { preStates: Battlefield.getAllFinalStates(), before: summarizeBoard() });
}
function auditFiredAttachMany(c2, u, id) {
  const finding = (check, code, extra) => u.findings.push(Object.assign({ check, code }, extra || {}));
  const s = u.attachMany, targeted = !s.what.untargeted;
  const kind = getTargetPickerKind(id, Battlefield.getAllFinalStates().get(id));
  u.pickerKind = kind.kind;
  const expectKind = s.all ? 'none' : s.dest ? 'slotted' : 'multi';
  if (kind.kind !== expectKind || (s.dest && (kind.slots !== 1 || !kind.many))) {
    finding('check2', 'wrong-picker-kind', { expected: expectKind, actual: kind.kind + (kind.slots ? ' ' + kind.slots : '') });
    return { audited: true };
  }
  const destPick = { kind: 'slotted', slot: 0 }, pick = (i) => ({ kind: 'multi', slotIndex: i });
  const listOf = (p) => ((candidatesForPick(id, p).candidates) || []).map(c => c.id);
  u.picks = [];
  const judge = (label, list, exp) => {
    const rec = { pick: label, phrase: u.phrase, expected: null, actual: rolesOf(list), perTarget: [] };
    u.picks.push(rec);
    if (exp.unknown) { rec.phraseUnknown = exp.unknown; u.phraseUnknown = (u.phraseUnknown || []).concat(exp.unknown); return list; }
    rec.expected = rolesOf(exp.ids);
    const missing = exp.ids.filter(x => !list.includes(x)), extra = list.filter(x => !(exp.unjudged || []).includes(x) && !exp.ids.includes(x));
    if (!list.length && exp.ids.length) finding('check2', 'empty-list', { slot: label, missing: rolesOf(missing), extra: [] });
    else if (missing.length || extra.length) finding('check2', 'list-mismatch', { slot: label, missing: rolesOf(missing), extra: rolesOf(extra) });
    return list;
  };
  const stateOf = (x) => c2.preStates.get(x) || {};
  // Can it go there? null: not judged.
  const fits = (what, to) => {
    const w = stateOf(what), t = stateOf(to);
    if (what === to || (w.types || []).includes('Creature')) return false;
    if (!(w.subtypes || []).includes('Equipment')) {
      const line = (w.abilities || []).map(a => String(a).match(/^enchant (.+?)\.?$/i)).find(Boolean);
      if (!line || !/^creature$/i.test(line[1])) return null;
    }
    if (!(t.types || []).includes('Creature')) return false;
    const prot = auditProtectedFrom(t, w);
    return prot === null ? null : !prot;
  };
  const attachedOf = (x) => Battlefield._attachedTargetOf(x);
  const names = (l) => l.map(c => ({ role: c.role, what: c.what }));
  const whatExp = expectedForTarget(c2, u, s.what);
  if (whatExp.unknown) { judge('the Equipment', [], whatExp); return { audited: true }; }
  const byHand = (whats, to) => {
    const prevs = whats.map(attachedOf);
    whats.forEach(w => Battlefield._attachPermTo(w, to));
    const board = summarizeBoard();
    whats.forEach((w, i) => Battlefield._attachPermTo(w, prevs[i]));
    return board;
  };
  u.check1 = { noTarget: [], perTarget: [] };
  const wrong = [], noOp = [], notUndone = [];
  const same = (label, a, b, into) => { const d = diffSummaries(a, b); if (d.length) into.push({ target: label, others: names(d), left: names(d) }); };
  const report = () => {
    if (wrong.length) finding('check1', 'target-changes-others', { examples: wrong.slice(0, 3), count: wrong.length });
    if (noOp.length) finding('check1', 'target-changes-nothing', { tried: noOp.length, roles: noOp });
    if (notUndone.length) finding('check1', 'attach-not-undone', { examples: notUndone.slice(0, 3), count: notUndone.length });
    return { audited: true };
  };
  if (s.all) {
    const to = c2.sourceId, now = whatExp.ids.filter(x => attachedOf(x) === to), fired = summarizeBoard();
    judge('what it attached', c2.universe.map(p => p.id).filter(x => attachedOf(x) === to), { ids: whatExp.ids.filter(x => fits(x, to)), unjudged: whatExp.ids.filter(x => fits(x, to) === null) });
    Battlefield.removePermanent(id);
    same('the ability removed', c2.before, summarizeBoard(), notUndone);
    same('all to ' + roleName(to), byHand(now, to), fired, wrong);
    u.check1.perTarget.push({ target: rolesOf(now).join(' + ') + ' to ' + roleName(to), changed: names(diffSummaries(c2.before, fired)) });
    return report();
  }
  u.check1.noTarget = names(diffSummaries(c2.before, summarizeBoard()));
  if (u.check1.noTarget.length) finding('check1', 'changes-with-no-target', { changed: u.check1.noTarget });
  let dests = [s.to === 'host' ? c2.hostId : c2.sourceId];
  if (s.dest) {
    judge('the Equipment, nothing to go on picked', listOf(pick(0)), whatExp);
    const e = expectedForTarget(c2, u, s.dest);
    if (e.ids && s.dest.creature) e.ids = e.ids.filter(x => (stateOf(x).types || []).includes('Creature'));
    dests = judge('what they go on', listOf(destPick), e);
  }
  for (const to of dests.slice(0, 14)) {
    if (s.dest) applyPick(id, destPick, to);
    const base = summarizeBoard(), label = 'for ' + roleName(to);
    // Picking what they go on changes it alone when it "gets +2/+2" (Battlefield Improvisation), else nothing.
    if (s.dest) {
      const moved = diffSummaries(c2.before, base), others = moved.filter(c => !s.boost || c.id !== to);
      if (others.length) wrong.push({ target: roleName(to) + ' alone', others: names(others) });
      if (s.boost && !moved.some(c => c.id === to)) noOp.push(roleName(to) + ' alone');
    }
    const allowed = !s.attacking || (stateOf(to).traits || []).includes('Attacking');
    const can = whatExp.ids.filter(x => allowed && fits(x, to));
    const list = judge('the Equipment, ' + label, listOf(pick(0)), targeted ? whatExp : { ids: can, unjudged: (whatExp.unjudged || []).concat(allowed ? whatExp.ids.filter(x => fits(x, to) === null) : []) });
    const cannot = targeted && list.find(x => allowed && fits(x, to) === false);
    if (cannot) {
      applyPick(id, pick(0), cannot);
      same(roleName(cannot) + ' to ' + roleName(to) + ', which it can\'t be attached to', base, summarizeBoard(), wrong);
      if (attachedOf(cannot) !== to && !Battlefield.attachNote(id)) finding('check1', 'not-attached-unsaid', { target: roleName(cannot) + ' to ' + roleName(to) });
      applyPick(id, pick(0), null);
    }
    const two = list.filter(x => can.includes(x) && attachedOf(x) !== to).slice(0, 2);
    if (!two.length) { if (s.dest) applyPick(id, destPick, null); continue; }
    const hand2 = byHand(two, to), hand1 = byHand(two.slice(1), to), pair = rolesOf(two).join(' + ') + ' to ' + roleName(to);
    applyPick(id, pick(0), two[0]);
    if (two[1]) {
      judge('the second Equipment, ' + label, listOf(pick(1)), { ids: list.filter(x => x !== two[0]) });
      applyPick(id, pick(1), two[1]);
    }
    const after = summarizeBoard();
    u.check1.perTarget.push({ target: pair, changed: names(diffSummaries(base, after)) });
    if (two.some(x => attachedOf(x) !== to)) noOp.push(pair);
    else same(pair, hand2, after, wrong);
    applyPick(id, pick(0), null);
    same(pair + ', the first taken back', hand1, summarizeBoard(), notUndone);
    if (s.dest) {
      applyPick(id, destPick, null);
      if (!s.attacking) same(pair + ', what they go on taken back', c2.before, summarizeBoard(), notUndone);
    }
    applyPick(id, pick(0), null);
    if (s.dest) applyPick(id, destPick, to);
    same(pair + ', all taken back', base, summarizeBoard(), notUndone);
    if (s.dest) applyPick(id, destPick, null);
  }
  // Removed with two picks made (the last thing done here).
  const to = dests.find(x => whatExp.ids.filter(y => fits(y, x)).length > 1 && (!s.attacking || (stateOf(x).traits || []).includes('Attacking')));
  if (to) {
    if (s.dest) applyPick(id, destPick, to);
    whatExp.ids.filter(y => fits(y, to)).slice(0, 2).forEach((x, i) => applyPick(id, pick(i), x));
    Battlefield.removePermanent(id);
    same('the ability removed', c2.before, summarizeBoard(), notUndone);
  }
  return report();
}


/* ─── Exchange control ───
   "Exchange control of two target creatures" (Switcheroo), "… of target artifact or creature you
   control and target creature an opponent controls with power 3 or less" (Oko, Thief of Crowns),
   "… of this creature and up to one target creature an opponent controls" (Gilded Drake): a
   layer-2 effect the site gives its own pop-up (ui-modal-text-change.js), Permanent A and
   Permanent B, listed by getExchangeControlCandidates (cards-targeting.js) and set with
   Battlefield.setExchangeControlTargets. With "this …", A is the card and only B is picked.
   Check 2: A's list and B's list (no A picked) against each target's words; then, for a few A, B's
   list narrowed by A against the pair rule the words state ("that share a card type", "controlled
   by different players", "another target permanent that shares one of those types with it", B not
   A). A bound against A ("with power less than or equal to that creature's power", "with equal or
   lesser mana value") is the site's to judge: that narrowed list is not checked (pairUnjudged).
   Check 1: nothing changes with no pick, nor with A alone; a pair of two players' permanents swaps
   exactly those two controllers (exchange-not-swapped, target-changes-others), a pair of one
   player's changes nothing, and clearing B puts the board back (exchange-not-undone). */
const EXCHANGE_RE = /\bexchange control of ([^.;]+)/;
function classifyExchange(text) {
  const lower = String(text || '').replace(/’/g, "'").replace(/["“][^"”]*["”]/g, (q) => 'q'.repeat(q.length)).toLowerCase();
  const m = lower.match(EXCHANGE_RE);
  if (!m) return null;
  const at = m.index + m[0].length - m[1].length;
  let words = m[1].trim();
  const pair = {};
  // Rules about the two together, said once after both.
  const strip = (s) => s
    .replace(/\s+that share (?:a )?card type\b/, () => { pair.shareCardType = true; return ''; })
    .replace(/\s+that share (?:a )?permanent type\b/, () => { pair.sharePermanentType = true; return ''; })
    .replace(/\s+controlled by different players\b/, () => { pair.differentPlayers = true; return ''; })
    .replace(/\s+that shares? a card type with it\b/, () => { pair.shareCardType = true; return ''; })
    .replace(/\s+that shares? one of those types with it\b/, () => { pair.shareTypesWithA = true; return ''; })
    .replace(/\s+with (?:power|toughness) (?:less|greater) than (?:or equal to )?that (?:creature|permanent)'s (?:power|toughness)\b/, () => { pair.unjudged = 'bound by A'; return ''; })
    .replace(/\s+with equal or lesser mana value\b/, () => { pair.unjudged = 'bound by A'; return ''; })
    .trim();
  // (Sudden Substitution: "target noncreature spell and target creature".)
  if (/\bspells?\b/.test(words)) return { skip: 'exchange: not-a-permanent' };
  let r;
  if ((r = words.match(/^two (other )?target (.+)$/))) {
    const phrase = strip(r[2]);
    const idx = at + m[1].indexOf('target');
    const t = { phrase, idx, plural: true, excludeSource: !!r[1] };
    return { exchange: { mode: 'two_targets', a: t, b: Object.assign({}, t), pair } };
  }
  if ((r = words.match(/^(this \w+|~) and (up to one )?(another )?target (.+)$/))) {
    const idx = at + m[1].lastIndexOf('target');
    return { exchange: { mode: 'self_and_target', self: r[1], b: { phrase: strip(r[4]), idx, plural: false, excludeSource: true }, pair } };
  }
  if ((r = words.match(/^target (.+?) and (another )?target (.+)$/))) {
    const idxA = at + m[1].indexOf('target'), idxB = at + m[1].lastIndexOf('target');
    if (r[2]) pair.notA = true;
    return { exchange: { mode: 'two_targets', a: { phrase: strip(r[1]), idx: idxA, plural: false }, b: { phrase: strip(r[3]), idx: idxB, plural: false }, pair } };
  }
  return null;
}

const PERMANENT_TYPES = ['Artifact', 'Creature', 'Enchantment', 'Land', 'Planeswalker', 'Battle'];
/* Does the pair (a, b) meet the rule the words state? true / false, or null when it is not judged. */
function exchangePairOk(ctx, ex, a, b) {
  const pr = ex.pair;
  if (pr.unjudged) return null;
  if (a === b) return false;
  const stA = ctx.preStates.get(a), stB = ctx.preStates.get(b);
  if (!stA || !stB) return null;
  const tA = stA.types || [], tB = stB.types || [];
  if (pr.shareCardType && !tB.some(t => tA.includes(t))) return false;
  if (pr.sharePermanentType && !tB.some(t => PERMANENT_TYPES.includes(t) && tA.includes(t))) return false;
  if (pr.differentPlayers && ctrlOf(stA, Battlefield.getPermById(a)) === ctrlOf(stB, Battlefield.getPermById(b))) return false;
  if (pr.shareTypesWithA) {
    // "Target artifact or creature and another target permanent that shares one of those types
    // with it": one of the types named for A that A has.
    const named = PERMANENT_TYPES.filter(t => new RegExp('\\b' + t.toLowerCase() + 's?\\b').test(ex.a.phrase));
    if (!tB.some(t => named.includes(t) && tA.includes(t))) return false;
  }
  return true;
}

/* Witnesses only an exchange or self-copy unit sees, added before it is fired (the lists offer only what was on
   the board then): hexproof of each player, your shroud creature, protection from enchantments and
   from the card's colour of the opponent's, protection from another colour of yours. Protection is
   judged by the audit (ctx.judgeProtection). */
function addTargetingWitnesses(ctx) {
  // (A spell's ctx.preStates is the board before it was cast: its colours are read from the board now.)
  const src = ctx.preStates.get(ctx.sourceId) || Battlefield.getAllFinalStates().get(ctx.sourceId) || {};
  const added = [];
  for (const w of auraWitnesses(stateColors(src))) {
    const c = w.controller === 'p2' ? Battlefield.players[1].id : 'player_0';
    Battlefield.activePlayerId = c;
    const p = Battlefield.addPermanent(JSON.parse(JSON.stringify(w.card)), { suppressPrompt: true, controller: c, owner: c });
    roleOf.set(p.id, w.role.replace("the Aura's colour", "the card's colour"));
    added.push(p.id);
  }
  Battlefield.activePlayerId = 'player_0';
  Battlefield._invalidate();
  return Object.assign({}, ctx, { judgeProtection: true, preStates: Battlefield.getAllFinalStates(), before: summarizeBoard(), universe: ctx.universe.concat(added.map(x => Battlefield.getPermById(x))) });
}

function auditFiredExchange(ctx, u, id) {
  const finding = (check, code, extra) => u.findings.push(Object.assign({ check, code }, extra || {}));
  const ex = u.exchange;
  const before = ctx.before;
  const info = getEffectInfo(id, Battlefield.getAllFinalStates().get(id));
  if (!info.hasExchangeControl) {
    u.pickerKind = getTargetPickerKind(id, Battlefield.getAllFinalStates().get(id)).kind;
    finding('check2', 'no-exchange-picker', { actual: u.pickerKind });
    return { audited: true };
  }
  u.pickerKind = 'exchange ' + info.exchangeControlMode;
  if (info.exchangeControlMode !== ex.mode) { finding('check2', 'exchange-mode-mismatch', { expected: ex.mode, actual: info.exchangeControlMode }); return { audited: true }; }
  const eff = _exchangeControlEffect(id);
  const self = ex.mode === 'self_and_target';
  const selfId = self ? eff.params.exchangeSelfId : null;
  if (self && selfId !== ctx.sourceId) finding('check2', 'exchange-self-not-the-card', { actual: selfId ? roleName(selfId) : null });
  // As the pop-up sets them (ui-modal-text-change.js): A is the card itself with "this …".
  const set = (a, b) => { Battlefield.setExchangeControlTargets(id, self ? selfId : a, b); Battlefield._invalidate(); };
  const listOf = (slot, aId) => getExchangeControlCandidates(id, slot, aId).map(c => c.id);

  /* Check 2 */
  const slots = self ? ['b'] : ['a', 'b'];
  const lists = {}, expected = {};
  u.picks = [];
  for (const s of slots) {
    const t = ex[s];
    lists[s] = listOf(s, null);
    // ("Another target permanent that shares one of those types with it": B has one of A's types.)
    const named = s === 'b' && ex.pair.shareTypesWithA ? PERMANENT_TYPES.filter(ty => new RegExp('\\b' + ty.toLowerCase() + 's?\\b').test(ex.a.phrase)) : null;
    const rec = { pick: 'permanent ' + s.toUpperCase(), phrase: t.phrase, expected: null, actual: rolesOf(lists[s]) };
    u.picks.push(rec);
    const exp = expectedForTarget(ctx, u, { phrase: t.phrase, targetIndex: t.idx, plural: t.plural, excludeSource: t.excludeSource });
    if (exp.unknown) { rec.phraseUnknown = exp.unknown; u.phraseUnknown = (u.phraseUnknown || []).concat(exp.unknown); continue; }
    if (named) exp.ids = exp.ids.filter(x => ((ctx.preStates.get(x) || {}).types || []).some(ty => named.includes(ty)));
    expected[s] = exp.ids;
    rec.expected = rolesOf(exp.ids);
    const missing = exp.ids.filter(x => !lists[s].includes(x)), extra = lists[s].filter(x => !exp.unjudged.includes(x) && !exp.ids.includes(x));
    if (!lists[s].length && exp.ids.length) finding('check2', 'empty-list', { slot: rec.pick, missing: rolesOf(missing), extra: [] });
    else if (missing.length || extra.length) finding('check2', 'list-mismatch', { slot: rec.pick, missing: rolesOf(missing), extra: rolesOf(extra) });
  }
  // B as narrowed by each of a few A.
  const narrowed = new Map();
  if (!self) {
    if (ex.pair.unjudged) u.pairUnjudged = ex.pair.unjudged;
    const pairBad = [];
    for (const a of lists.a.slice(0, 8)) {
      const listB = listOf('b', a);
      narrowed.set(a, listB);
      if (!expected.b || ex.pair.unjudged) continue;
      const exp = expected.b.filter(b => exchangePairOk(ctx, ex, a, b));
      const missing = exp.filter(x => !listB.includes(x)), extra = listB.filter(x => !exp.includes(x));
      if (missing.length || extra.length) pairBad.push({ a: roleName(a), missing: rolesOf(missing), extra: rolesOf(extra) });
    }
    if (pairBad.length) finding('check2', 'pair-list-mismatch', { examples: pairBad.slice(0, 3), count: pairBad.length });
  }

  /* Check 1 */
  u.check1 = { noTarget: diffSummaries(before, summarizeBoard()).map(c => ({ role: c.role, what: c.what })), perTarget: [], via: 'picker' };
  if (u.check1.noTarget.length) finding('check1', 'changes-with-no-target', { changed: u.check1.noTarget });
  const ctrl0 = (x) => ctrlOf(ctx.preStates.get(x), Battlefield.getPermById(x));
  if (!self && lists.a.length) {
    set(lists.a[0], null);
    const half = diffSummaries(before, summarizeBoard());
    if (half.length) finding('check1', 'changes-with-one-target', { changed: half.map(c => ({ role: c.role, what: c.what })) });
    set(null, null);
  }
  const others = [], notSwapped = [], notUndone = [], noOp = [];
  const tried = new Set();
  const tryPair = (a, b) => {
    const key = a + '|' + b;
    if (tried.has(key)) return;
    tried.add(key);
    const label = roleName(a) + ' and ' + roleName(b);
    set(a, b);
    const changed = diffSummaries(before, summarizeBoard());
    const fs = Battlefield.getAllFinalStates();
    u.check1.perTarget.push({ target: label, changed: changed.map(c => ({ role: c.role, what: c.what })) });
    const cA = ctrl0(a), cB = ctrl0(b);
    const bad = changed.filter(c => cA === cB || (c.id !== a && c.id !== b));
    if (bad.length) others.push({ target: label, others: bad.map(c => ({ role: c.role, what: c.what })) });
    if (cA !== cB && (ctrlOf(fs.get(a), Battlefield.getPermById(a)) !== cB || ctrlOf(fs.get(b), Battlefield.getPermById(b)) !== cA)) notSwapped.push(label);
    if (cA === cB) noOp.push(label);
    set(self ? null : a, null);
    if (!self) set(null, null);
    const left = diffSummaries(before, summarizeBoard());
    if (left.length) notUndone.push({ target: label, left: left.map(c => ({ role: c.role, what: c.what })) });
  };
  if (self) {
    for (const b of lists.b.slice(0, 14)) tryPair(selfId, b);
  } else {
    // Each of a few A with a B of the other player where it can have one; then each B not yet
    // tried with an A that may have it.
    for (const a of lists.a.slice(0, 8)) {
      const bs = narrowed.get(a) || [];
      const b = bs.find(x => ctrl0(x) !== ctrl0(a)) || bs[0];
      if (b) tryPair(a, b);
    }
    const triedB = new Set([...tried].map(k => k.split('|')[1]));
    for (const b of lists.b.slice(0, 10)) {
      if (triedB.has(b)) continue;
      const as = lists.a.filter(a => (narrowed.get(a) || listOf('b', a)).includes(b));
      const a = as.find(x => ctrl0(x) !== ctrl0(b)) || as[0];
      if (a) tryPair(a, b);
    }
  }
  if (others.length) finding('check1', 'target-changes-others', { examples: others.slice(0, 3), count: others.length });
  if (notSwapped.length) finding('check1', 'exchange-not-swapped', { examples: notSwapped.slice(0, 3), count: notSwapped.length });
  if (notUndone.length) finding('check1', 'exchange-not-undone', { examples: notUndone.slice(0, 3), count: notUndone.length });
  if (tried.size && noOp.length === tried.size) u.infos.push({ code: 'board-cannot-show', roles: [], what: 'every pair the lists allow is one player\'s' });
  return { audited: true };
}

/* ─── The card becomes a copy of a target ───
   "This creature becomes a copy of another target creature" (Cryptoplasm, Mirage Mirror,
   Thespian's Stage, Absorbing Man's "up to one target …"): the target is what is copied, picked
   in the copy picker ("copy…", getCopyCandidates, cards-targeting.js), and what changes is the
   card itself. Check 2: the site gives a copy picker (no-copy-picker) and it lists what the words
   after "a copy of" allow, judged with hexproof, shroud and protection witnesses (copy-empty-list,
   copy-list-mismatch). Check 1: nothing changes before a pick; each listed permanent picked as
   setCopyTargetFromBattlefield (ui-targeting.js) does must change the card (copy-changes-nothing
   when none does) and nothing else (target-changes-others), give it the copied permanent's name
   unless an "except its name is …" says otherwise (copy-name-wrong), and clearing the pick must
   put the board back (copy-not-undone). A copy of a card in a graveyard or exile, and a group
   ("Each other creature becomes a copy of target …") are not this unit. */
const SELF_COPY_RE = /\b(this [a-z]+|~|it|he|she)\s+(?:becomes?|become)\s+a\s+copy\s+of\s+(up to one\s+)?((?:an)?other\s+|one other\s+)?target\s+/;
function classifySelfCopy(text) {
  const lower = String(text || '').replace(/’/g, "'").replace(/["“][^"”]*["”]/g, (q) => 'q'.repeat(q.length)).toLowerCase();
  const m = lower.match(SELF_COPY_RE);
  if (!m) return null;
  // ("You may have it become a copy of another target Dinosaur" — Sunfrill Imitator: "it" is the
  // card only when nothing else stands before it in its sentence.)
  if (/^(?:it|he|she)$/.test(m[1])) {
    // ("Target creature you control gains hexproof …. Until end of turn, it becomes a copy of up
    // to one other target creature" — Fleeting Reflection: "it" is that target.)
    // Not this unit, then: the text is read as before.
    if (/\btarget\b/.test(lower.slice(0, m.index))) return null;
    const head = lower.slice(0, m.index).replace(/^.*[.;]\s*/, '');
    if (/\b(?:target|token|card|creature|permanent|that|each|another)\b/.test(head.replace(/^.*\bwhen(?:ever)?\b[^,]*,\s*/, ''))) return null;
  }
  const idx = m.index + m[0].length - 'target '.length;
  const phrase = extractPhrase(lower.slice(m.index + m[0].length).trim());
  if (!phrase) return { skip: 'self-copy: empty-phrase' };
  if (/\b(?:card|cards|graveyard|exile|spell)\b/.test(phrase)) return { skip: 'self-copy: not-a-permanent' };
  return { selfCopy: { subject: m[1], phrase, idx, excludeSource: !!m[3], upToOne: !!m[2] } };
}

function auditFiredSelfCopy(ctx, u, id) {
  const finding = (check, code, extra) => u.findings.push(Object.assign({ check, code }, extra || {}));
  const sc = u.selfCopy;
  const before = ctx.before;
  const info = getEffectInfo(id, Battlefield.getAllFinalStates().get(id));
  if (info.hasCopyToken) return { skip: 'copy-token-editor' };
  if (!info.hasCopy) {
    u.pickerKind = getTargetPickerKind(id, Battlefield.getAllFinalStates().get(id)).kind;
    finding('check2', 'no-copy-picker', { actual: u.pickerKind });
    return { audited: true };
  }
  u.pickerKind = 'copy';
  const eff = Battlefield.effects.find(e => e.sourceId === id && e.type === EFFECT_TYPE.COPY);
  if (!eff || eff.params.copyTargetZone) return { skip: 'copy-from-zone' };
  if (eff.params.massCopy) return { skip: 'mass-copy' };

  /* Check 2 */
  const list = getCopyCandidates(id).candidates.map(c => c.id);
  u.actual = rolesOf(list);
  const exp = expectedForTarget(ctx, u, { phrase: sc.phrase, targetIndex: sc.idx, plural: false, excludeSource: sc.excludeSource });
  if (exp.unknown) u.phraseUnknown = exp.unknown;
  else {
    u.expected = rolesOf(exp.ids);
    const missing = exp.ids.filter(x => !list.includes(x)), extra = list.filter(x => !exp.unjudged.includes(x) && !exp.ids.includes(x));
    if (!list.length && exp.ids.length) finding('check2', 'copy-empty-list', { missing: rolesOf(missing), extra: [] });
    else if (missing.length || extra.length) finding('check2', 'copy-list-mismatch', { missing: rolesOf(missing), extra: rolesOf(extra) });
  }

  /* Check 1 */
  u.check1 = { noTarget: diffSummaries(before, summarizeBoard()).map(c => ({ role: c.role, what: c.what })), perTarget: [], via: 'picker' };
  if (u.check1.noTarget.length) finding('check1', 'changes-with-no-target', { changed: u.check1.noTarget });
  const card = ctx.sourceId;
  const keepsName = /\bexcept (?:its|his|her|their) name is\b|\bexcept (?:it|he|she)'s named\b/i.test(u.text);
  const pairedWithCopied = /\band that (?:creature|permanent) each\b/i.test(u.text);
  let others = [], wrongName = [], notUndone = [], noOp = [];
  const tryAll = (from) => {
    others = []; wrongName = []; notUndone = []; noOp = [];
    u.check1.perTarget = [];
    for (const x of list.slice(0, 12)) {
      if (x === card) continue;
      const copyCard = Battlefield.copiableCardOf(x);
      if (!copyCard) continue;
      eff.params._copyTargetPermId = x;
      Battlefield.setCopySource(id, copyCard);
      Battlefield.evaluate();
      const changed = diffSummaries(from, summarizeBoard());
      const label = roleName(x);
      u.check1.perTarget.push({ target: label, changed: changed.map(c => ({ role: c.role, what: c.what })) });
      if (!changed.some(c => c.id === card)) noOp.push(label);
      // ("… Gogo and that creature each get +2/+0": the copied creature too.)
      const bad = changed.filter(c => c.id !== card && !(pairedWithCopied && c.id === x));
      if (bad.length) others.push({ target: label, others: bad.map(c => ({ role: c.role, what: c.what })) });
      const fs = Battlefield.getAllFinalStates().get(card);
      if (!keepsName && fs && copyCard.name && fs.name !== copyCard.name) wrongName.push(label + ' (named ' + fs.name + ')');
      eff.params.copySource = null;
      delete eff.params._copyTargetPermId;
      Battlefield._invalidate();
      Battlefield.evaluate();
      const left = diffSummaries(from, summarizeBoard());
      if (left.length) notUndone.push({ target: label, left: left.map(c => ({ role: c.role, what: c.what })) });
    }
  };
  tryAll(before);
  // "You may have this card become a copy of …. If you do, …" (Gogo, Mysterious Mime): the copy
  // waits for its toggle, which starts at No. Answered Yes, the picks are tried again.
  const pseudo = Battlefield.getPermById(id);
  if (u.check1.perTarget.length && noOp.length === u.check1.perTarget.length && pseudo && pseudo.additionalCostLabel && !pseudo.additionalCostPaid) {
    const slots = [1, 2, 3, 4, 5, 6].filter(n => pseudo['additionalCostLabel' + (n > 1 ? n : '')]);
    slots.forEach(n => Battlefield.setAdditionalCostPaid(id, true, n));
    Battlefield._invalidate();
    tryAll(summarizeBoard());
    if (noOp.length < u.check1.perTarget.length) u.infos.push({ code: 'shown-on-adjusted-board', roles: [], what: 'toggles answered Yes' });
  }
  const tried = u.check1.perTarget.length;
  if (others.length) finding('check1', 'target-changes-others', { examples: others.slice(0, 3), count: others.length });
  if (tried && noOp.length === tried) finding('check1', 'copy-changes-nothing', { tried });
  else if (noOp.length) u.infos.push({ code: 'no-op-on-some', roles: noOp });
  if (wrongName.length) finding('check1', 'copy-name-wrong', { examples: wrongName.slice(0, 3), count: wrongName.length });
  if (notUndone.length) finding('check1', 'copy-not-undone', { examples: notUndone.slice(0, 3), count: notUndone.length });
  return { audited: true };
}

/* ─── "Change the text of target … by replacing all instances of one color word / basic land type /
   creature type with another" ───
   (Sleight of Mind, Magical Hack, Mind Bend, Crystal Spray, Artificial Evolution, Balduvian Shaman.)
   The site picks the target and the words in the text-change pop-up (ui-modal-text-change.js),
   whose list is getTextChangeCandidates (cards-targeting.js), and sets them with
   Battlefield.setTextChangeConfig. Judged with the exchange's witnesses plus three enchantments
   (a white one of each player's, one of yours with cumulative upkeep). Check 2: the list against
   the target's words ("spell or" dropped: no spell is on the board). Check 1: nothing changes
   before a pick; each listed permanent picked with a word of its own of the kinds the text names
   (read here, from its text and type line: a colour word, a basic land type, a creature type)
   replaced by another must change it alone, and clearing the pick must put the board back. */
const TEXT_CHANGE_RE = /\bchange the text of target ([^.;]*?) by replacing all instances of one (color word|basic land type|creature type) with another(?: or one (color word|basic land type|creature type) with another)?/;
function classifyTextChange(text) {
  const lower = String(text || '').replace(/’/g, "'").replace(/["“][^"”]*["”]/g, (q) => 'q'.repeat(q.length)).toLowerCase();
  const m = lower.match(TEXT_CHANGE_RE);
  if (!m) return null;
  const idx = m.index + m[0].indexOf('target');
  const kinds = [m[2], m[3]].filter(Boolean).map(k => k === 'color word' ? 'color' : k === 'basic land type' ? 'land' : 'creature');
  const phrase = m[1].replace(/^spell or /, '').replace(/ or spell$/, '')
    .replace(/\s+that doesn't have ([a-z ]+)$/, ' without $1').trim();
  if (/\bspells?\b/.test(phrase)) return { skip: 'text-change: not-a-permanent' };
  return { textChange: { phrase, idx, kinds } };
}

function textChangeWitnesses() {
  const mk = (name, text, controller, role) => ({ role, controller, card: {
    name, layout: 'normal', type_line: 'Enchantment', oracle_text: text, mana_cost: '{1}{W}', cmc: 2,
    colors: ['W'], color_identity: ['W'], keywords: [] } });
  return [
    mk('Audit White Banner', 'Protection from red', 'p1', 'your white enchantment'),
    mk('Audit Rival Banner', 'Protection from red', 'p2', "opponent's white enchantment"),
    mk('Audit Ancient Banner', 'Cumulative upkeep {1}', 'p1', 'your white enchantment with cumulative upkeep'),
  ];
}

/* "Turn target face-down creature face up", "turn target creature with a morph ability face down":
   the board has no face-down creature and none with morph. A face-down 3/1 and a 3/1 with morph
   on each side (CR 702.37), added before the unit is fired. */
const FACE_TURN_RE = /\bturn\b[^.;]*\bface (?:down|up)\b/i;
// "Target creature with a name / an art sticker on it" (Baaallerina, Proficient Pyrodancer): the
// fixed board has no stickers, so each player gets a creature with a sticker of that kind and the
// opponent one with a sticker of another kind (CR 123).
const STICKER_ON_RE = /\btarget\b[^.;]*\bwith (?:a|an|one or more) (?:(name|art|ability|power and toughness) )?stickers?\b/i;
// "Target creature with flying blocked by this creature" (Whip Vine): on the opponent's turn the
// opponent's attacking creature with flying and one without attack you, and the card blocks
// (only the player whose turn it is attacks; a creature blocks only when its controller is
// attacked: Battlefield.toggleAttacking / toggleBlocking).
const BLOCKED_BY_RE = /\btarget\b[^.;]*\bblocked by this\b/i;
function addBlockedByWitnesses(ctx) {
  const mk = (name, kw) => ({ name, layout: 'normal', type_line: 'Creature — Bird', oracle_text: kw, mana_cost: '{2}{W}', cmc: 3,
    colors: ['W'], color_identity: ['W'], keywords: kw ? [kw] : [], power: '2', toughness: '2' });
  const added = [];
  const opp = Battlefield.players[1].id;
  Battlefield.setTurnPlayer(opp);
  Battlefield.activePlayerId = opp;
  for (const [name, kw, role] of [['Audit Raiding Bird', 'Flying', "opponent's attacking creature with flying"], ['Audit Raiding Beast', '', "opponent's attacking creature"]]) {
    const p = Battlefield.addPermanent(mk(name, kw), { suppressPrompt: true, controller: opp, owner: opp });
    Battlefield.toggleAttacking(p.id);
    roleOf.set(p.id, role);
    added.push(p.id);
  }
  Battlefield.activePlayerId = 'player_0';
  Battlefield.toggleBlocking(ctx.sourceId);
  Battlefield._invalidate();
  return Object.assign({}, ctx, { preStates: Battlefield.getAllFinalStates(), before: summarizeBoard(), universe: ctx.universe.concat(added.map(x => Battlefield.getPermById(x))) });
}
function addStickerWitnesses(ctx, text) {
  const m = text.match(STICKER_ON_RE);
  const kind = { name: 'name', art: 'art', ability: 'ability', 'power and toughness': 'pt' }[(m[1] || '').toLowerCase()] || 'art';
  const other = kind === 'art' ? 'name' : 'art';
  const mk = (name) => ({ name, layout: 'normal', type_line: 'Creature — Beast', oracle_text: '', mana_cost: '{2}{G}', cmc: 3,
    colors: ['G'], color_identity: ['G'], keywords: [], power: '3', toughness: '1' });
  const stk = (k) => k === 'name' ? { kind: 'name', text: 'Audit', afterWords: 0 } : k === 'pt' ? { kind: 'pt', power: 1, toughness: 1 } : k === 'ability' ? { kind: 'ability', text: 'Vigilance' } : { kind: 'art', text: 'Audit art' };
  const want = [['Audit Stickered Beast', 'p1', 'your creature with a ' + kind + ' sticker', kind], ['Audit Labelled Beast', 'p2', "opponent's creature with a " + kind + ' sticker', kind],
    ['Audit Decorated Beast', 'p2', "opponent's creature with a " + other + ' sticker', other]];
  const added = [];
  for (const [name, ctl, role, k] of want) {
    const c = ctl === 'p2' ? Battlefield.players[1].id : 'player_0';
    Battlefield.activePlayerId = c;
    const p = Battlefield.addPermanent(mk(name), { suppressPrompt: true, controller: c, owner: c });
    Battlefield.addSticker(p.id, stk(k));
    roleOf.set(p.id, role);
    added.push(p.id);
  }
  Battlefield.activePlayerId = 'player_0';
  Battlefield._invalidate();
  return Object.assign({}, ctx, { preStates: Battlefield.getAllFinalStates(), before: summarizeBoard(), universe: ctx.universe.concat(added.map(x => Battlefield.getPermById(x))) });
}
function addFaceWitnesses(ctx, text) {
  const mk = (name, oracle) => ({ name, layout: 'normal', type_line: 'Creature — Beast', oracle_text: oracle, mana_cost: '{2}{G}', cmc: 3,
    colors: ['G'], color_identity: ['G'], keywords: oracle ? ['Morph'] : [], power: '3', toughness: '1' });
  const want = [];
  if (/\bface-down\b/i.test(text)) want.push(['Audit Hidden Beast', '', 'p1', 'your face-down creature', true], ['Audit Masked Beast', '', 'p2', "opponent's face-down creature", true]);
  if (/\bmorph abilit/i.test(text)) want.push(['Audit Morphling Beast', 'Morph {2}{G}', 'p1', 'your creature with morph', false], ['Audit Shifting Beast', 'Morph {2}{G}', 'p2', "opponent's creature with morph", false]);
  if (!want.length) return ctx;
  const added = [];
  for (const [name, oracle, ctl, role, down] of want) {
    const c = ctl === 'p2' ? Battlefield.players[1].id : 'player_0';
    Battlefield.activePlayerId = c;
    const p = Battlefield.addPermanent(mk(name, oracle), { suppressPrompt: true, controller: c, owner: c });
    if (down) Battlefield.setFaceDown(p.id, 'morph');
    roleOf.set(p.id, role);
    added.push(p.id);
  }
  Battlefield.activePlayerId = 'player_0';
  Battlefield._invalidate();
  return Object.assign({}, ctx, { preStates: Battlefield.getAllFinalStates(), before: summarizeBoard(), universe: ctx.universe.concat(added.map(x => Battlefield.getPermById(x))) });
}

function addTextChangeWitnesses(ctx) {
  const added = [];
  for (const w of textChangeWitnesses()) {
    const c = w.controller === 'p2' ? Battlefield.players[1].id : 'player_0';
    Battlefield.activePlayerId = c;
    const p = Battlefield.addPermanent(JSON.parse(JSON.stringify(w.card)), { suppressPrompt: true, controller: c, owner: c });
    roleOf.set(p.id, w.role);
    added.push(p.id);
  }
  Battlefield.activePlayerId = 'player_0';
  Battlefield._invalidate();
  const c2 = Object.assign({}, ctx, { universe: ctx.universe.concat(added.map(x => Battlefield.getPermById(x))) });
  return addTargetingWitnesses(c2);
}

const TC_COLORS = ['white', 'blue', 'black', 'red', 'green'];
const TC_LANDS = ['Plains', 'Island', 'Swamp', 'Mountain', 'Forest'];
// A word of the target's own of one of the kinds the text names, and the word it becomes.
function textChangeWord(st, perm, kinds) {
  const text = String((st && st.oracleText) || perm.oracleText || '');
  const subs = (st && st.subtypes) || perm.printedSubtypes || [];
  const types = (st && st.types) || perm.printedTypes || [];
  for (const k of kinds) {
    if (k === 'color') {
      const m = text.match(/(?:^|[^a-z]|non)(white|blue|black|red|green)(?![a-z])/i);
      if (m) { const from = m[1].toLowerCase(); return { from, to: TC_COLORS.find(c => c !== from) }; }
    } else if (k === 'land') {
      const from = TC_LANDS.find(l => subs.includes(l) || new RegExp('\\b' + l, 'i').test(text));
      if (from) return { from, to: TC_LANDS.find(l => l !== from) };
    } else if (k === 'creature' && types.includes('Creature')) {
      const from = subs.find(s => TypeCatalog.creatureTypes && TypeCatalog.creatureTypes.has(s));
      if (from) return { from, to: from === 'Goblin' ? 'Elf' : 'Goblin' };
    }
  }
  return null;
}

function auditFiredTextChange(ctx, u, id) {
  const finding = (check, code, extra) => u.findings.push(Object.assign({ check, code }, extra || {}));
  const tc = u.textChange;
  const before = ctx.before;
  const info = getEffectInfo(id, Battlefield.getAllFinalStates().get(id));
  if (!info.hasText) {
    u.pickerKind = getTargetPickerKind(id, Battlefield.getAllFinalStates().get(id)).kind;
    finding('check2', 'no-text-change-picker', { actual: u.pickerKind });
    return { audited: true };
  }
  u.pickerKind = 'text ' + info.textChangeType;

  /* Check 2 */
  const list = getTextChangeCandidates(id).candidates.map(c => c.id);
  u.actual = rolesOf(list);
  const exp = expectedForTarget(ctx, u, { phrase: tc.phrase, targetIndex: tc.idx, plural: false });
  if (exp.unknown) u.phraseUnknown = exp.unknown;
  else {
    u.expected = rolesOf(exp.ids);
    const missing = exp.ids.filter(x => !list.includes(x)), extra = list.filter(x => !exp.unjudged.includes(x) && !exp.ids.includes(x));
    if (!list.length && exp.ids.length) finding('check2', 'empty-list', { missing: rolesOf(missing), extra: [] });
    else if (missing.length || extra.length) finding('check2', 'list-mismatch', { missing: rolesOf(missing), extra: rolesOf(extra) });
  }

  /* Check 1 */
  u.check1 = { noTarget: diffSummaries(before, summarizeBoard()).map(c => ({ role: c.role, what: c.what })), perTarget: [], via: 'text pop-up' };
  if (u.check1.noTarget.length) finding('check1', 'changes-with-no-target', { changed: u.check1.noTarget });
  const from = summarizeBoard();
  const others = [], noOp = [], notUndone = [], noWord = [];
  for (const x of list) {
    const label = roleName(x);
    const word = textChangeWord(ctx.preStates.get(x), Battlefield.getPermById(x), tc.kinds);
    if (!word) { noWord.push(label); continue; }
    Battlefield.setTextChangeConfig(id, x, [word]);
    Battlefield.evaluate();
    const changed = diffSummaries(from, summarizeBoard());
    u.check1.perTarget.push({ target: label, word: word.from + ' → ' + word.to, changed: changed.map(c => ({ role: c.role, what: c.what })) });
    if (!changed.some(c => c.id === x)) noOp.push(label + ' (' + word.from + ')');
    const bad = changed.filter(c => c.id !== x);
    if (bad.length) others.push({ target: label, others: bad.map(c => ({ role: c.role, what: c.what })) });
    Battlefield.setTextChangeConfig(id, '', []);
    Battlefield._invalidate();
    Battlefield.evaluate();
    const left = diffSummaries(from, summarizeBoard());
    if (left.length) notUndone.push({ target: label, left: left.map(c => ({ role: c.role, what: c.what })) });
  }
  if (noWord.length) u.infos.push({ code: 'no-word-to-change', roles: noWord });
  if (others.length) finding('check1', 'target-changes-others', { examples: others.slice(0, 3), count: others.length });
  if (noOp.length) finding('check1', 'text-change-changes-nothing', { examples: noOp.slice(0, 4), count: noOp.length });
  if (notUndone.length) finding('check1', 'text-change-not-undone', { examples: notUndone.slice(0, 3), count: notUndone.length });
  return { audited: true };
}

/* ─── Modal spells ───
   The Modes pop-up (ui-abilities.js applyModalModePopup) picks the modes: a repeatable spell
   ("you may choose the same mode more than once") by counts, any other by the set of active
   modes. Each mode is a unit of its own, picked alone, and read from its own line
   (perm.modalModeTexts, the line as printed less its bullet or cost): which picker the site
   then shows and what it lists is judged against that line's words, exactly as a spell of that
   one line would be. */
function pickModes(perm, modeIndices) {
  if (perm.modalRepeatable) {
    const counts = {};
    for (const mi of modeIndices) counts[mi] = (counts[mi] || 0) + 1;
    Battlefield.setModalModeCounts(perm.id, counts);
  } else {
    Battlefield.setModalModeSelections(perm.id, new Set(modeIndices));
  }
  Battlefield.evaluate();
}

function auditModes(rec, perm, ctx, run, skip, spellText) {
  const modes = perm.modalModeTexts || [];
  if (!modes.length) { skip('spell', undefined, '', spellText, 'modal-spell: no-modes'); return; }
  const saved = { counts: perm.modalModeCounts, unpC: perm._unparseableCounts, unpA: perm._unparseableActive };
  const restore = () => {
    perm.modalModeCounts = saved.counts;
    perm._unparseableCounts = saved.unpC;
    perm._unparseableActive = saved.unpA;
  };
  // The modes that name one permanent target, or one target of up to N:
  // { mi, text, phrase, targetIndex, excludeSource, plural, max } (max: how many picks the text allows).
  const oneTarget = [];
  modes.forEach((modeText, mi) => {
    const label = 'mode ' + (mi + 1);
    const text = stripReminder(modeText);
    const cls = ROUNDTRIP ? {} : classifyUnitText(text);
    // (--roundtrip: every mode is fired, whether or not the audit can judge it.)
    if (ROUNDTRIP) oneTarget.push({ mi, text, phrase: '', max: 1 });
    else if (!cls.singular && !cls.targets && !cls.playerGroup && !cls.exchange && !cls.selfCopy && !cls.textChange) { skip('spell', undefined, label, text, 'mode: ' + cls.skip); return; }
    else if (!resolveItRules(cls, 'spell', '', perm.name)) { skip('spell', undefined, label, text, 'mode: requirement-of-another'); return; }
    if (ROUNDTRIP) {}
    else if (cls.singular) oneTarget.push({ mi, text, phrase: cls.phrase, targetIndex: cls.targetIndex, excludeSource: cls.excludeSource, max: 1 });
    else if (cls.expectKind === 'multi' && cls.targets.length === 1) {
      const t = cls.targets[0];
      oneTarget.push({ mi, text, phrase: t.phrase, targetIndex: t.targetIndex, excludeSource: t.excludeSource, sourceNotJudged: t.sourceNotJudged, plural: t.plural, max: cls.maxTargets });
    }
    const u = newUnit('spell', undefined, label, text, cls);
    u.modeIndex = mi;
    try { run(u, () => { pickModes(perm, [mi]); return perm; }); }
    finally { restore(); }
  });
  // Two modes picked at once, each naming one target ("Choose two —", "Choose one or both —",
  // Entwine, Spree): the site shows one picker per mode (getTargetPickerKind 'modal'), and each
  // must list what its own mode's words allow and reach only its own target. A mode of up to N
  // targets ("Up to X target creatures gain fear") has N pickers of its own (modeMaxTargets).
  if ((perm.modalMaxActive ?? 1) < 2) return;
  for (let i = 0; i < oneTarget.length; i++) {
    for (let j = i + 1; j < (ROUNDTRIP ? Math.min(i + 2, oneTarget.length) : oneTarget.length); j++) {
      const pair = [oneTarget[i], oneTarget[j]];
      const label = 'modes ' + (pair[0].mi + 1) + '+' + (pair[1].mi + 1);
      const u = { kind: 'spell', index: undefined, label, text: pair.map(m => m.text).join(' + '), findings: [], infos: [],
        phrase: pair.map(m => m.phrase).join(' / '), modePair: pair, expectKind: 'modal' };
      try { run(u, () => { pickModes(perm, pair.map(m => m.mi)); return perm; }); }
      finally { restore(); }
    }
  }
}

/* Two modes of a modal spell picked together (auditModes): Check 2 is that the site shows the
   per-mode picker for exactly these two modes and that each mode's list is what that mode's words
   allow; Check 1 is that no permanent changes with no target, that a target chosen for one mode (the
   other left empty) changes only itself, and that a target for each mode at once changes both. */
function auditFiredModePair(ctx, u, id) {
  const finding = (check, code, extra) => u.findings.push(Object.assign({ check, code }, extra || {}));
  const finalStates = Battlefield.getAllFinalStates();
  const info = getEffectInfo(id, finalStates.get(id));
  if (info.hasText) return { skip: 'text-change-modal' };
  if (info.hasExchangeControl) return { skip: 'exchange-control-modal' };
  if (info.hasCopy) return { skip: 'copy-picker' };
  const pair = u.modePair;
  const mixedOf = (m) => mixedSubject(m.text, m.targetIndex, ctx.cardName, true);
  const mixed = pair.map(mixedOf);
  const anyMixed = mixed.some(x => x.source || x.group);
  u.mixed = { source: mixed.some(x => x.source), group: mixed.some(x => x.group) };
  const before = ctx.before;
  const noTargetChanged = diffSummaries(before, summarizeBoard());
  u.check1 = { noTarget: noTargetChanged.map(c => ({ role: c.role, what: c.what })), perTarget: [] };
  if (!anyMixed && noTargetChanged.length) finding('check1', 'changes-with-no-target', { changed: u.check1.noTarget });

  /* ── Check 2: the picker kind ── */
  const picker = getTargetPickerKind(id, finalStates.get(id));
  const want = pair.map(m => m.mi);
  u.pickerKind = picker.kind + (picker.kind === 'modal' ? ' of modes ' + picker.modes.map(x => x + 1 + ((picker.modeMaxTargets || {})[x] > 1 ? ' (' + picker.modeMaxTargets[x] + ' picks)' : '')).join('+') : '');
  if (picker.kind !== 'modal') { finding('check2', 'picker-not-modal', { actual: picker.kind }); return { audited: true }; }
  const got = picker.modes.slice().sort((a, b) => a - b);
  if (got.length !== 2 || got[0] !== want[0] || got[1] !== want[1]) finding('check2', 'modal-modes-mismatch', { actual: got.map(x => x + 1), expectedCount: want.map(x => x + 1) });

  // Each mode's number of picks.
  const modeMax = picker.modeMaxTargets || {};
  for (const m of pair) {
    const got = modeMax[m.mi] || 1;
    if (m.max === ANY_NUMBER ? got < 2 : got !== m.max) finding('check2', 'max-targets-mismatch', { slot: 'mode ' + (m.mi + 1), actual: got, expectedCount: m.max === ANY_NUMBER ? 'any number' : m.max });
  }
  // (A mode of several picks is judged on its first; the rest are the same list.)
  const slotOf = (m) => (modeMax[m.mi] || 1) > 1 ? 0 : undefined;

  /* ── Check 2: each mode's list; Check 1: each target of it ── */
  u.picks = [];
  const good = [];   // per mode: the listed targets that changed themselves and nothing else
  pair.forEach((m, k) => {
    const label = 'mode ' + (m.mi + 1);
    const rec = { pick: label, phrase: m.phrase, expected: null, actual: null, perTarget: [] };
    u.picks.push(rec);
    let siteIds = null;
    try {
      const r = getTargetCandidates(id, { kind: 'modal', modeIndex: m.mi, slotIndex: slotOf(m) });
      if (r.noEffect) finding('check2', 'no-targeted-effect', { slot: label });
      else siteIds = r.candidates.map(c => c.id);
    } catch (e) { finding('check2', 'crash', { slot: label, error: errInfo('candidates', e) }); }
    rec.actual = siteIds ? rolesOf(siteIds) : null;
    const ex = expectedForTarget(ctx, { text: m.text, excludeSource: m.excludeSource }, m);
    let expectedIds = null;
    if (ex.unknown) { rec.phraseUnknown = ex.unknown; u.phraseUnknown = (u.phraseUnknown || []).concat(ex.unknown); }
    else {
      expectedIds = ex.ids;
      rec.expected = rolesOf(expectedIds);
      if (siteIds) {
        const judged = (x) => !(m.sourceNotJudged && x === ctx.sourceId);
        const missing = expectedIds.filter(x => judged(x) && !siteIds.includes(x)), extra = siteIds.filter(x => judged(x) && !expectedIds.includes(x));
        if (!siteIds.length && expectedIds.length) finding('check2', 'empty-list', { slot: label, missing: rolesOf(missing), extra: [] });
        else if (missing.length || extra.length) finding('check2', 'list-mismatch', { slot: label, missing: rolesOf(missing), extra: rolesOf(extra) });
      }
    }
    const tryIds = siteIds && siteIds.length ? siteIds : (expectedIds || []);
    rec.via = siteIds && siteIds.length ? 'picker' : 'text';
    const othersSeen = [], noOp = [], ok = [];
    const srcBase = sourceChangeKeys(ctx);
    for (const tid of tryIds.slice(0, 14)) {
      let changed = [], ownText = false;
      try {
        Battlefield.setModalModeTarget(id, m.mi, tid, slotOf(m)); Battlefield._invalidate(); changed = diffSummaries(before, summarizeBoard());
        ownText = tid !== ctx.sourceId && changed.some(c => c.id === ctx.sourceId) && sourceChangedByOwnText(ctx, srcBase);
      }
      catch (e) { finding('check1', 'crash', { slot: label, error: errInfo('set target', e) }); break; }
      finally { try { Battlefield.setModalModeTarget(id, m.mi, null, slotOf(m)); Battlefield._invalidate(); } catch (e) { /* restored by the caller */ } }
      const role = roleName(tid);
      const counted = mixed[k].source || ownText ? changed.filter(c => c.id !== ctx.sourceId) : changed;
      const targetChanged = changed.some(c => c.id === tid) && !(mixed[k].source && tid === ctx.sourceId);
      const others = mixed[k].group ? [] : counted.filter(c => c.id !== tid);
      rec.perTarget.push({ target: role, changed: changed.map(c => ({ role: c.role, what: c.what })) });
      if (targetChanged) { if (!others.length) ok.push(tid); } else if (!selfPickUnjudged(mixed[k], tid, changed, ctx)) noOp.push(role);
      if (others.length) othersSeen.push({ target: role, others: others.map(c => ({ role: c.role, what: c.what })) });
    }
    good.push(ok);
    if (othersSeen.length) finding('check1', 'target-changes-others', { slot: label, examples: othersSeen.slice(0, 3), count: othersSeen.length });
    // (Each mode alone was already judged on its own line; a target that changes nothing here as
    // well is information unless it changed itself there.)
    // (Tried again on the board adjusted as the mode's own words ask: boardAdjustments.)
    let shownOn = null;
    if (tryIds.length && !ok.length && !othersSeen.length && !(COUNT_DEPENDENT.test(m.text) && /\bgets?\b/i.test(m.text))) {
      for (const adj of boardAdjustments(ctx, { text: m.text }, id, null, tryIds)) {
        let undo = null;
        try {
          undo = adj.apply();
          Battlefield._invalidate();
          const from = summarizeBoard();
          for (const tid of tryIds.slice(0, 14)) {
            let ch = [];
            try { Battlefield.setModalModeTarget(id, m.mi, tid, slotOf(m)); Battlefield._invalidate(); ch = diffSummaries(from, summarizeBoard()); }
            finally { Battlefield.setModalModeTarget(id, m.mi, null, slotOf(m)); Battlefield._invalidate(); }
            if (ch.some(c => c.id === tid) && !ch.some(c => c.id !== tid && !(mixed[k].source && c.id === ctx.sourceId))) { shownOn = adj.what; break; }
          }
        } catch (e) { /* not shown */ }
        finally { try { if (undo) undo(); } catch (e) { /* restored by the caller */ } Battlefield._invalidate(); }
        if (shownOn) break;
      }
    }
    if (shownOn) u.infos.push({ code: 'shown-on-adjusted-board', roles: [], slot: label, what: shownOn });
    else if (tryIds.length && !ok.length && !othersSeen.length) {
      if (COUNT_DEPENDENT.test(m.text) && /\bgets?\b/i.test(m.text)) u.infos.push({ code: 'count-or-condition-dependent', roles: [], slot: label });
      else finding('check1', 'target-changes-nothing', { slot: label, tried: tryIds.length });
    } else if (ok.length && noOp.length) u.infos.push({ code: 'no-op-on-some', roles: noOp, slot: label });
    // A mode of several picks: a second target, with one in the first pick, changes too.
    if ((modeMax[m.mi] || 1) > 1 && ok.length >= 2) {
      let changed2 = [];
      try {
        Battlefield.setModalModeTarget(id, m.mi, ok[0], 0);
        Battlefield.setModalModeTarget(id, m.mi, ok[1], 1);
        Battlefield._invalidate();
        changed2 = diffSummaries(before, summarizeBoard());
      } catch (e) { finding('check1', 'crash', { slot: label + ' pick 2', error: errInfo('set second target', e) }); }
      finally { try { Battlefield.setModalModeTarget(id, m.mi, null, 1); Battlefield.setModalModeTarget(id, m.mi, null, 0); Battlefield._invalidate(); } catch (e) { /* restored by the caller */ } }
      rec.together = { targets: rolesOf(ok.slice(0, 2)), changed: changed2.map(c => ({ role: c.role, what: c.what })) };
      if (!changed2.some(c => c.id === ok[1])) finding('check1', 'second-pick-changes-nothing', { slot: label + ' pick 2', target: roleName(ok[1]) });
    }
  });
  // A target for each mode at once: both change.
  if (good[0].length && good[1].length) {
    const a = good[0][0], b = good[1].find(x => x !== a) || good[1][0];
    let changed = [];
    try {
      Battlefield.setModalModeTarget(id, pair[0].mi, a, slotOf(pair[0]));
      Battlefield.setModalModeTarget(id, pair[1].mi, b, slotOf(pair[1]));
      Battlefield._invalidate();
      changed = diffSummaries(before, summarizeBoard());
    } catch (e) { finding('check1', 'crash', { slot: 'both modes', error: errInfo('set both targets', e) }); }
    finally {
      try { Battlefield.setModalModeTarget(id, pair[0].mi, null, slotOf(pair[0])); Battlefield.setModalModeTarget(id, pair[1].mi, null, slotOf(pair[1])); Battlefield._invalidate(); } catch (e) { /* restored by the caller */ }
    }
    u.together = { targets: rolesOf([a, b]), changed: changed.map(c => ({ role: c.role, what: c.what })) };
    if (a !== b && !changed.some(c => c.id === b)) finding('check1', 'second-mode-changes-nothing', { slot: 'mode ' + (pair[1].mi + 1), target: roleName(b) });
    if (a !== b && !changed.some(c => c.id === a)) finding('check1', 'second-mode-changes-nothing', { slot: 'mode ' + (pair[0].mi + 1), target: roleName(a) });
  }
  return { audited: true };
}

/* ═════════════════════════ Auras: the attach picker ═════════════════════════
   An Aura on the battlefield is attached with the ordinary single picker (setTarget). Its unit is
   read from its own "Enchant …" line, on a board of its own: the fixed board plus the witnesses
   below, which only an attach picker needs (none of the other units see them). Check 2: the
   picker is the single one and lists what the Enchant line allows, less the Aura itself (CR
   303.4d), what has shroud, what an opponent controls with hexproof (an Aura spell targets, CR
   303.4a) and what has protection from the Aura (CR 702.16c, judged below from the witness's own
   words and the Aura's colours and types). Check 1: the Aura with nothing attached changes no
   permanent, and attached to each listed permanent changes that permanent and no other; a plain
   "Enchanted creature gets +N/+N / has <keywords>" must change more than the Enchanted trait. */

const AURA_COLOR_ORDER = ['W', 'U', 'B', 'R', 'G'];
function auraWitnesses(auraColors) {
  const mk = (name, text, colors, controller, role) => ({ role, controller, card: {
    name, layout: 'normal', type_line: 'Creature — Elemental', oracle_text: text, mana_cost: '{2}', cmc: 2,
    power: '2', toughness: '2', colors, color_identity: colors, keywords: [] } });
  const out = [
    mk('Audit Veiled Elemental', 'Hexproof', ['G'], 'p2', "opponent's hexproof creature"),
    mk('Audit Warded Elemental', 'Hexproof', ['G'], 'p1', 'your hexproof creature'),
    mk('Audit Shrouded Elemental', 'Shroud', ['G'], 'p1', 'your shroud creature'),
    mk('Audit Aura-Proof Elemental', 'Protection from enchantments', ['G'], 'p2', "opponent's creature with protection from enchantments"),
  ];
  const own = AURA_COLOR_ORDER.find(c => auraColors.includes(c));
  const other = AURA_COLOR_ORDER.find(c => !auraColors.includes(c));
  if (own) out.push(mk('Audit Warded Spirit', 'Protection from ' + COLOR_NAME[own], ['G'], 'p2', "opponent's creature with protection from the Aura's colour"));
  if (other) out.push(mk('Audit Bright Spirit', 'Protection from ' + COLOR_NAME[other], ['G'], 'p1', 'your creature with protection from another colour'));
  return out;
}

/* Is the permanent with state st protected from the Aura (aura: its state)? By the protection
   words on st alone: colours, mono/multicolored, card types and subtypes (plural), everything.
   null when a quality is not one of these. */
function auditProtectedFrom(st, aura) {
  let unknown = false, hit = false;
  const auraColors = stateColors(aura);
  for (const kw of keywordsOf(st)) {
    const m = kw.match(/^protection from (.+)$/);
    if (!m) continue;
    for (let q of m[1].split(/\s*,\s*(?:and\s+)?(?:from\s+)?|\s+and\s+from\s+|\s+and\s+/)) {
      q = q.replace(/^from\s+/, '').trim();
      if (COLOR_CODES[q]) { if (auraColors.includes(COLOR_CODES[q])) hit = true; }
      else if (q === 'everything') hit = true;
      else if (q === 'multicolored') { if (auraColors.length >= 2) hit = true; }
      else if (q === 'monocolored') { if (auraColors.length === 1) hit = true; }
      else if (q === 'colorless') { if (!auraColors.length) hit = true; }
      else {
        const sg = singularForms(q);
        const w = sg.find(s => PERMANENT_NOUNS.has(s) || subtypeWords().has(s));
        if (!w) { unknown = true; continue; }
        if (hasCI(aura.types, w) || hasCI(aura.subtypes, w)) hit = true;
      }
    }
  }
  return hit ? true : unknown ? null : false;
}

// "Enchanted creature gets +2/+2" / "Enchanted creature has flying and vigilance", on its own and
// with nothing that makes it depend on the board: attaching must show more than the Enchanted trait.
/* A keyword a plain grant may name: one of the list, or a keyword with its number ("poisonous 3",
   "bushido 1", "rampage 2"), a landwalk of any kind ("nonbasic landwalk", "desertwalk"), or
   protection from one quality. Words the site shows as an ability line of their own. */
function isGrantKeyword(k) {
  return KEYWORD_SET.has(k) || /^[a-z]+ \d+$/.test(k) || /^(?:[a-z]+ )?[a-z]*walk$/.test(k) ||
    /^protection from (?:white|blue|black|red|green|artifacts|enchantments|creatures|everything|instants|sorceries)$/.test(k);
}
function plainEnchantedGrant(text, word) {
  const w = word || 'enchanted';
  for (const s of String(text).replace(/’/g, "'").split(/(?<=\.)\s+|\n/)) {
    const l = s.toLowerCase().trim();
    if (!new RegExp('^' + w + ' (?:creature|permanent|land|artifact|planeswalker) ').test(l)) continue;
    if (/\b(?:as long as|if|for each|where x|equal to|during|unless|for as long|x\/|\/x|chosen|as though)\b/.test(l)) continue;
    let m;
    if ((m = l.match(new RegExp('^' + w + ' \\w+ gets ([+-]\\d+)/([+-]\\d+)\\.?$'))) && (+m[1] || +m[2])) return { pt: [+m[1], +m[2]] };
    if ((m = l.match(new RegExp('^' + w + ' \\w+ (?:has|gains) ([a-z0-9 ,]+?)\\.?$')))) {
      const kws = m[1].split(/\s*,\s*(?:and\s+)?|\s+and\s+/).map(k => k.trim()).filter(Boolean);
      if (kws.length && kws.every(isGrantKeyword)) return { kws };
    }
    if ((m = l.match(new RegExp('^' + w + ' \\w+ gets ([+-]\\d+)/([+-]\\d+) and has ([a-z0-9 ,]+?)\\.?$')))) {
      const kws = m[3].split(/\s*,\s*(?:and\s+)?|\s+and\s+/).map(k => k.trim()).filter(Boolean);
      if (kws.every(isGrantKeyword)) return { pt: [+m[1], +m[2]], kws };
    }
  }
  return null;
}

/* Do the state-based actions take this Aura or Equipment off what it is attached to? */
/* An attached double-faced card whose other face is an Equipment or Aura too stays on when it is turned over (Neglected Heirloom, a double-faced Role).
   Only the live board shows it: a restore attaches it again. */
function letsGoTurned(card, id, tid) {
  if (!card.card_faces || !TRANSFORMABLE_LAYOUTS.has(card.layout) || !card.card_faces.every(f => /\b(?:Equipment|Aura)\b/.test(f.type_line || ''))) return false;
  // (Radiant Grace, whose other face enchants a player, can't.)
  const line = (f) => (/^Enchant [^\n(]+/m.exec(f.oracle_text || '') || [''])[0].trim();
  if (line(card.card_faces[0]) !== line(card.card_faces[1])) return false;
  Battlefield.flipCard(id);
  return Battlefield.attachedToOf(id) !== tid;
}
function fallsOffNow(id) {
  return Battlefield.judgeStateBased().fallsOff.some(f => f.id === id);
}
function auditAttach(card, faceIndex, rec, face) {
  const typeLine = face.type_line || card.type_line || '';
  if (!/\bAura\b/.test(typeLine)) return;
  const text = String(face.oracle_text || '').split('\n').map(stripReminder).filter(Boolean).join('\n');
  const em = text.match(/^Enchant (.+)$/im);
  const skip = (reason) => rec.skipped.push({ unit: 'attach', reason, text: text.slice(0, 140) });
  if (!em) { skip('attach: no-enchant-line'); return; }
  const phrase = em[1].trim().replace(/\.$/, '');
  const lower = phrase.toLowerCase();
  if (/^(?:player|opponent)$/.test(lower)) { auditEnchantPlayer(card, faceIndex, rec, face, text, phrase); return; }
  if (/\b(?:player|opponent)s?\b/.test(lower.replace(/\b(?:an opponent|that player) controls\b/g, ''))) { skip('attach: enchant-player'); return; }
  if (/\b(?:card|cards|graveyard|hand|library|spell)\b/.test(lower)) { skip('attach: enchant-card'); return; }
  // ("Enchant zone" — Zone of Flame: a zone is no object on the board, CR 400.1.)
  if (/^zones?$/.test(lower)) { skip('attach: enchant-zone'); return; }
  const u = { kind: 'attach', index: undefined, label: '', text: text.slice(0, 400), phrase, findings: [], infos: [] };
  const finding = (check, code, extra) => u.findings.push(Object.assign({ check, code }, extra || {}));
  let perm, ctx;
  try {
    buildBoard();
    const colors = (face.colors || card.colors || []).map(String);
    for (const e of auraWitnesses(colors)) {
      const c = e.controller === 'p2' ? Battlefield.players[1].id : 'player_0';
      Battlefield.activePlayerId = c;
      const p = Battlefield.addPermanent(JSON.parse(JSON.stringify(e.card)), { suppressPrompt: true, controller: c, owner: c });
      roleOf.set(p.id, e.role);
    }
    Battlefield.activePlayerId = 'player_0';
    Battlefield._invalidate();
    const beforeAura = summarizeBoard();
    perm = addAuditedCard(card, faceIndex, false);
    roleOf.set(perm.id, 'source');
    if (perm.hasBestow) { skip('attach: bestow'); return; }
    const preStates = Battlefield.getAllFinalStates();
    const before = summarizeBoard();
    const universe = Battlefield.permanents.filter(p => !p.isManualEffect && !p.isSpell);
    ctx = { cardName: rec.name, sourceCtrl: 'player_0', sourceId: perm.id, preStates, before, beforeAura, universe };
  } catch (e) { rec.errors.push(errInfo('attach add', e)); return; }

  try {
    // What else the text names besides the enchanted permanent: the Aura itself, or a group.
    const rest = text.replace(/^Enchant .+$/im, '').replace(/["“][^"”]*["”]/g, 'QUOTED');
    const restLower = rest.toLowerCase().replace(/’/g, "'");
    const names = [String(rec.name || '').toLowerCase()];
    if (names[0].indexOf(',') > 0) names.push(names[0].slice(0, names[0].indexOf(',')));
    const mixed = {
      source: SELF_WORDS.test(restLower) || names.some(n => n.length > 2 && restLower.includes(n)),
      group: !!staticGroupSubject(rest),
    };
    u.mixed = { source: false, group: mixed.group };
    if (mixed.group) u.mixed.by = staticGroupSubject(rest);

    // Check 1: with nothing attached, no permanent changes.
    const noTarget = diffSummaries(ctx.beforeAura, ctx.before);
    u.check1 = { noTarget: noTarget.map(c => ({ role: c.role, what: c.what })), perTarget: [] };
    if (!mixed.group && noTarget.length) finding('check1', 'changes-with-no-target', { changed: u.check1.noTarget });

    // Check 2: the picker.
    const finalStates = Battlefield.getAllFinalStates();
    const picker = getTargetPickerKind(perm.id, finalStates.get(perm.id));
    u.pickerKind = picker.kind;
    if (picker.kind === 'none') finding('check2', 'no-picker');
    else if (picker.kind !== 'single') finding('check2', 'picker-kind-' + picker.kind);
    let siteIds = null;
    if (picker.kind !== 'none') {
      try {
        const r = getTargetCandidates(perm.id, { kind: 'single' });
        if (r.blocked) u.blocked = r.blocked; else siteIds = r.candidates.map(c => c.id);
      } catch (e) { finding('check2', 'crash', { error: errInfo('candidates', e) }); }
    }
    u.actual = siteIds ? rolesOf(siteIds) : null;
    if (u.blocked) finding('check2', 'blocked', { what: u.blocked });

    let expectedIds = null;
    const interp = interpretPhrase(phrase, { before: '' });
    if (interp.unknown) u.phraseUnknown = interp.unknown;
    else {
      expectedIds = [];
      const auraSt = ctx.preStates.get(perm.id) || {};
      const unjudged = [];
      for (const p of ctx.universe) {
        if (p.id === perm.id) continue;               // CR 303.4d
        const st = ctx.preStates.get(p.id);
        if (!st || !interp.test(st, p, ctx)) continue;
        const kws = keywordsOf(st);
        if (kws.includes('shroud')) continue;
        if (kws.includes('hexproof') && ctrlOf(st, p) !== ctx.sourceCtrl) continue;
        const prot = auditProtectedFrom(st, auraSt);
        if (prot === null) { unjudged.push(p.id); continue; }
        if (prot) continue;
        expectedIds.push(p.id);
      }
      u.expected = rolesOf(expectedIds);
      if (siteIds) {
        const judged = (x) => !unjudged.includes(x);
        const missing = expectedIds.filter(x => !siteIds.includes(x)), extra = siteIds.filter(x => judged(x) && !expectedIds.includes(x));
        if (!siteIds.length && expectedIds.length) finding('check2', 'empty-list', { missing: rolesOf(missing), extra: [] });
        else if (missing.length || extra.length) finding('check2', 'list-mismatch', { missing: rolesOf(missing), extra: rolesOf(extra) });
      }
    }

    // Check 1: attached to each listed permanent (or, with an empty list, each one the text allows).
    const tryIds = siteIds && siteIds.length ? siteIds : (expectedIds || []);
    u.check1.via = siteIds && siteIds.length ? 'picker' : 'text';
    const grant = plainEnchantedGrant(text);
    const othersSeen = [], noOp = [], traitOnly = [], fell = [], turned = [], stays = [];
    for (const tid of tryIds.slice(0, 16)) {
      let changed = [];
      try {
        withRestore(() => {
          Battlefield.setTarget(perm.id, tid);   // setEffectTarget in ui-targeting.js
          Battlefield._invalidate();
          changed = diffSummaries(ctx.before, summarizeBoard());
          if (fallsOffNow(perm.id)) fell.push(roleName(tid));
          if (letsGoTurned(card, perm.id, tid)) turned.push(roleName(tid));
        });
      } catch (e) { finding('check1', 'crash', { error: errInfo('attach', e) }); break; }
      const role = roleName(tid);
      u.check1.perTarget.push({ target: role, changed: changed.map(c => ({ role: c.role, what: c.what })) });
      const mine = changed.find(c => c.id === tid);
      if (!mine) noOp.push(role);
      else if (grant && /^traits \+Enchanted$/.test(mine.what)) {
        // A creature that already has every keyword granted shows nothing more.
        const st = ctx.preStates.get(tid);
        if (grant.pt || !(grant.kws || []).every(k => hasKeyword(st, k))) traitOnly.push(role);
      }
      const others = mixed.group ? [] : changed.filter(c => c.id !== tid && !(mixed.source && c.id === perm.id));
      if (others.length) othersSeen.push({ target: role, others: others.map(c => ({ role: c.role, what: c.what })) });
    }
    // Check 3: the state-based actions (CR 704.5m) leave it on each of those and take it off every other (hexproof and shroud stop no attachment).
    if (expectedIds) for (const p of ctx.universe) {
      const st = ctx.preStates.get(p.id);
      if (!st || p.id === perm.id || expectedIds.includes(p.id) || interp.test(st, p, ctx)) continue;
      withRestore(() => {
        for (const e of Battlefield.effects) if (e.sourceId === perm.id && e.scope === 'targeted' && !e.selfTarget) e.targetId = p.id;
        Battlefield._invalidate();
        // (What the Aura itself makes of it may fit: a creature under Spreading Seas is a land.)
        const now = Battlefield.getAllFinalStates().get(p.id);
        if (Battlefield.attachedToOf(perm.id) === p.id && !interp.test(now, p, ctx) && !fallsOffNow(perm.id)) stays.push(roleName(p.id));
      });
    }
    if (fell.length) finding('check3', 'falls-off-at-once', { roles: fell });
    if (turned.length) finding('check3', 'falls-off-turned-over', { roles: turned });
    if (stays.length) finding('check3', 'stays-on', { roles: stays });
    if (othersSeen.length) finding('check1', 'target-changes-others', { examples: othersSeen.slice(0, 3), count: othersSeen.length });
    if (noOp.length) finding('check1', 'attach-changes-nothing', { roles: noOp });
    if (traitOnly.length) finding('check1', 'grant-not-applied', { roles: traitOnly, what: grant.pt ? 'gets ' + grant.pt.join('/') : 'has ' + grant.kws.join(', ') });
  } catch (e) { u.findings.push({ check: 'check2', code: 'crash', error: errInfo('attach audit', e) }); }
  finally { Battlefield._invalidate(); }
  rec.units.push(u);
}

/* ═════════════════════════ Equipment: the equip list ═════════════════════════
   "Equip {cost}", "Equip [quality] {cost}", "Reconfigure {cost}" and "Fortify {cost}" are each a
   unit ("equip"), read from the line itself by the audit: CR 702.6a "Equip" is "Attach to target
   creature you control", "Equip [quality]" is "target [quality] creature you control" (a quality
   that names a card type is that type: "Equip planeswalker"), CR 702.151a Reconfigure is "another
   target creature you control", CR 702.67a Fortify "target land you control". A quality the card
   defines in its reminder text ("Equip worthy {1} (A creature is worthy if it's a legendary
   non-Villain that's red and/or white.)") is read from that definition. The site's list is
   getEquipCandidates (cards-targeting.js), which the Equip pop-up renders, on a board of its own:
   the fixed board plus the witnesses below. Check 2: the site reads the line as an equip ability
   (equip-not-detected), shows no other picker for it (single-picker-shown), and lists what the
   line allows, less the Equipment itself, shroud and protection from the Equipment (CR 702.16c);
   hexproof does not keep a permanent you control out. An Equipment or Fortification that is a
   creature can't equip unless it has reconfigure (CR 301.5c, 704.5p): the list must then be
   blocked (creature-equip-not-blocked), and it is also tried with the Equipment made an artifact
   creature. Check 1: unattached, the Equipment changes no permanent; attached (applyEquipAttachment,
   as the pop-up's Apply does) to each listed permanent it changes that permanent and no other; a
   plain "Equipped creature gets +N/+N / has <keywords>" must show more than the Equipped trait. */

const EQUIP_LINE_RE = /^(Equip|Reconfigure|Fortify)(?:\s+(?!abilities\b|costs?\b)([a-z][a-z ,'’-]*?))?\s*(?:—|\{|\d)/i;
function equipLines(rawText) {
  const out = [];
  for (const raw of String(rawText || '').split('\n')) {
    const line = stripReminder(raw);
    const m = line.match(EQUIP_LINE_RE);
    if (!m) continue;
    const kind = m[1].toLowerCase();
    if (kind !== 'equip' && m[2]) continue;
    out.push({ kind, quality: kind === 'equip' && m[2] ? m[2].trim().toLowerCase() : null, line, raw: raw.trim() });
  }
  return out;
}

// The phrase after "target" the line stands for, by the audit's own reading, and a test for a
// quality the reminder text defines. { phrase, extra(st, p) | null, excludeSource }.
function equipPhrase(el) {
  if (el.kind === 'fortify') return { phrase: 'land you control' };
  if (el.kind === 'reconfigure') return { phrase: 'creature you control', excludeSource: true };
  if (!el.quality) return { phrase: 'creature you control' };
  const def = el.raw.replace(/’/g, "'").match(/\(a (?:creature|permanent) is ([a-z]+) if it's an? ([^)]+?)\.?\)/i);
  if (def && def[1].toLowerCase() === el.quality) {
    // "a legendary non-Villain that's red and/or white": the words before "that's", and its colours.
    const m = def[2].toLowerCase().match(/^(.+?) that's ((?:white|blue|black|red|green)(?:(?:,\s*|\s+and\/or\s+|\s+or\s+)(?:white|blue|black|red|green))*)$/);
    if (m) {
      const cols = m[2].split(/,\s*|\s+and\/or\s+|\s+or\s+/).map(c => COLOR_CODES[c]);
      return { phrase: m[1] + ' creature you control', extra: (st) => stateColors(st).some(c => cols.includes(c)), defined: def[2] };
    }
    return { phrase: def[2].toLowerCase() + (/\b(?:creature|planeswalker)\b/.test(def[2].toLowerCase()) ? '' : ' creature') + ' you control', defined: def[2] };
  }
  const hasNoun = el.quality.split(/[\s,]+/).some(w => PERMANENT_NOUNS.has(w));
  return { phrase: el.quality + (hasNoun ? '' : ' creature') + ' you control' };
}

function equipWitnesses(colors, lines) {
  const mk = (name, typeLine, text, wColors, controller, role, extra) => Object.assign({ role, controller, card: {
    name, layout: 'normal', type_line: typeLine, oracle_text: text, mana_cost: '{2}', cmc: 2,
    power: /Creature/.test(typeLine) ? '2' : undefined, toughness: /Creature/.test(typeLine) ? '2' : undefined,
    loyalty: /Planeswalker/.test(typeLine) ? '3' : undefined, colors: wColors, color_identity: wColors, keywords: [] } }, extra || {});
  const out = [
    mk('Audit Warded Elemental', 'Creature — Elemental', 'Hexproof', ['G'], 'p1', 'your hexproof creature'),
    mk('Audit Shrouded Elemental', 'Creature — Elemental', 'Shroud', ['G'], 'p1', 'your shroud creature'),
    mk('Audit Rustproof Elemental', 'Creature — Elemental', 'Protection from artifacts', ['G'], 'p1', 'your creature with protection from artifacts'),
    mk('Audit Elemental Token', 'Token Creature — Elemental', '', ['G'], 'p1', 'your creature token', { token: true }),
    mk('Audit Commander', 'Legendary Creature — Elemental', '', ['G'], 'p1', 'your commander', { commander: true }),
    mk('Audit Planeswalker', 'Legendary Planeswalker — Audit', '', ['G'], 'p1', 'your planeswalker'),
  ];
  const own = AURA_COLOR_ORDER.find(c => colors.includes(c));
  const other = AURA_COLOR_ORDER.find(c => !colors.includes(c));
  if (own) out.push(mk('Audit Warded Spirit', 'Creature — Spirit', 'Protection from ' + COLOR_NAME[own], ['G'], 'p1', "your creature with protection from the Equipment's colour"));
  if (other) out.push(mk('Audit Bright Spirit', 'Creature — Spirit', 'Protection from ' + COLOR_NAME[other], ['G'], 'p1', 'your creature with protection from another colour'));
  // A creature of each subtype the quality names, one yours and one the opponent's.
  const seen = new Set();
  for (const el of lines) {
    for (const w of String(el.quality || '').split(/[\s,]+/)) {
      if (!w || w === 'or' || seen.has(w) || !subtypeWords().has(w) || PERMANENT_NOUNS.has(w)) continue;
      seen.add(w);
      out.push(mk('Audit ' + cap1(w), 'Creature — ' + cap1(w), '', ['G'], 'p1', 'your ' + w));
      out.push(mk('Audit ' + cap1(w), 'Creature — ' + cap1(w), '', ['G'], 'p2', "opponent's " + w));
    }
    // A quality defined in the reminder text: a creature that is all of it and one that misses a part.
    if (el.quality && equipPhrase(el).defined && !seen.has('(defined)')) {
      seen.add('(defined)');
      out.push(mk('Audit Worthy Hero', 'Legendary Creature — Human', '', ['R'], 'p1', 'your creature of the defined quality'));
      out.push(mk('Audit Unworthy Villain', 'Legendary Creature — Human Villain', '', ['R'], 'p1', 'your Villain of the quality\'s colour'));
      out.push(mk('Audit Pale Hero', 'Legendary Creature — Human', '', ['B'], 'p1', 'your legendary creature of another colour'));
    }
  }
  return out;
}

function auditEquip(card, faceIndex, rec, face) {
  const typeLine = face.type_line || card.type_line || '';
  if (/\b(?:instant|sorcery)\b/i.test(typeLine)) return;
  const lines = equipLines(face.oracle_text || '');
  if (!lines.length) return;
  const text = String(face.oracle_text || '').split('\n').map(stripReminder).filter(Boolean).join('\n');
  const colors = (face.colors || card.colors || []).map(String);
  let perm, ctx;
  try {
    buildBoard();
    for (const e of equipWitnesses(colors, lines)) {
      const c = e.controller === 'p2' ? Battlefield.players[1].id : 'player_0';
      Battlefield.activePlayerId = c;
      const p = Battlefield.addPermanent(JSON.parse(JSON.stringify(e.card)), { suppressPrompt: true, controller: c, owner: c, isToken: !!e.token });
      roleOf.set(p.id, e.role);
      // A commander on the battlefield is one its owner's command zone links to (isCommander).
      if (e.commander) Battlefield.players[0].commanders.push({ card: ROUNDTRIP ? p.scryfallData : null, name: p.name, imageUri: null, castCount: 0, linkedPermId: p.id });
    }
    Battlefield.activePlayerId = 'player_0';
    Battlefield._invalidate();
    const beforeEquip = summarizeBoard();
    perm = addAuditedCard(card, faceIndex, false);
    roleOf.set(perm.id, 'source');
    const preStates = Battlefield.getAllFinalStates();
    const before = summarizeBoard();
    const universe = Battlefield.permanents.filter(p => !p.isManualEffect && !p.isSpell);
    ctx = { cardName: rec.name, sourceCtrl: 'player_0', sourceId: perm.id, preStates, before, beforeEquip, universe };
  } catch (e) { rec.errors.push(errInfo('equip add', e)); return; }

  // What else the text names besides the equipped permanent: a group ("Equipment you control",
  // "other creatures you control get …").
  const rest = text.split('\n').filter(l => !EQUIP_LINE_RE.test(l)).join('\n').replace(/["“][^"”]*["”]/g, 'QUOTED');
  const groupBy = staticGroupSubject(rest), group = !!groupBy;
  const grant = plainEnchantedGrant(text, lines.some(l => l.kind === 'fortify') ? 'fortified' : 'equipped');

  const fState = ctx.preStates.get(perm.id) || {};
  let siteAbilities = [];
  try { siteAbilities = Battlefield.extractActivatedAbilities(fState.abilities || []).filter(a => a.isEquip || a.isReconfigure || a.isFortify); }
  catch (e) { rec.errors.push(errInfo('equip extract', e)); return; }
  const used = new Set();

  lines.forEach((el, li) => {
    const u = { kind: 'equip', index: li, label: el.line.slice(0, 60), text: text.slice(0, 400), phrase: equipPhrase(el).phrase, findings: [], infos: [] };
    const finding = (check, code, extra) => u.findings.push(Object.assign({ check, code }, extra || {}));
    try {
      // The site's ability for this line: same keyword, same words.
      const norm = (s) => stripReminder(s).toLowerCase().replace(/[.\s]+$/, '');
      const ab = siteAbilities.find(a => !used.has(a.index) && norm(a.fullText) === norm(el.line))
        || siteAbilities.find(a => !used.has(a.index) && (el.kind === 'equip' ? a.isEquip : el.kind === 'fortify' ? a.isFortify : a.isReconfigure) && norm(a.fullText).startsWith(norm(el.line).split(/\s*[{—]/)[0]));
      u.mixed = { source: false, group };
      if (group) u.mixed.by = groupBy;
      if (!ab) { finding('check2', 'equip-not-detected', { line: el.line }); return; }
      used.add(ab.index);
      u.abilityIndex = ab.index;

      // Check 1: unattached, nothing changes.
      const noTarget = diffSummaries(ctx.beforeEquip, ctx.before);
      u.check1 = { noTarget: noTarget.map(c => ({ role: c.role, what: c.what })), perTarget: [] };
      if (!group && noTarget.length) finding('check1', 'changes-with-no-target', { changed: u.check1.noTarget });

      // Check 2: no other picker for it, and the list.
      const finalStates = Battlefield.getAllFinalStates();
      const isAura = /\bAura\b/.test(typeLine);
      const pk = getTargetPickerKind(perm.id, finalStates.get(perm.id));
      u.pickerKind = 'equip';
      if (!isAura && pk.kind !== 'none') finding('check2', 'single-picker-shown', { kind: pk.kind });
      const srcSt = finalStates.get(perm.id) || {};
      const isCreature = hasCI(srcSt.types, 'creature');
      const hasReconfigure = lines.some(l => l.kind === 'reconfigure');
      let r = null;
      try { r = getEquipCandidates(perm.id, ab.index); } catch (e) { finding('check2', 'crash', { error: errInfo('equip candidates', e) }); return; }
      if (isCreature && !hasReconfigure) {
        u.expectBlocked = true;
        if (!r.blocked) finding('check2', 'creature-equip-not-blocked', { listed: rolesOf(r.candidates.map(c => c.id)) });
        else u.blocked = r.blocked;
        return;
      }
      if (r.blocked) { u.blocked = r.blocked; finding('check2', 'blocked', { what: r.blocked }); return; }
      const siteIds = r.candidates.map(c => c.id);
      u.actual = rolesOf(siteIds);
      u.siteWords = r.targetWords;

      const ep = equipPhrase(el);
      const interp = interpretPhrase(ep.phrase, { before: '' });
      // "Konda's Banner can be attached only to a legendary creature" (O-Naginata: "a creature with
      // power 3 or greater"): a limit of the card's own on every equip ability (CR 301.5c).
      const onlyM = text.match(/\bcan be attached only to an? ([^.\n]+)/i);
      const onlyTo = onlyM ? interpretPhrase(onlyM[1].trim(), { before: '' }) : null;
      if (onlyTo) u.onlyTo = onlyM[1].trim();
      let expectedIds = null;
      if (interp.unknown || (onlyTo && onlyTo.unknown)) u.phraseUnknown = interp.unknown || onlyTo.unknown;
      else {
        expectedIds = [];
        const unjudged = [];
        for (const p of ctx.universe) {
          if (p.id === perm.id) continue;                 // CR 301.5c: not itself
          const st = ctx.preStates.get(p.id);
          if (!st || !interp.test(st, p, ctx) || (ep.extra && !ep.extra(st, p))) continue;
          if (onlyTo && !onlyTo.test(st, p, ctx)) continue;
          if (keywordsOf(st).includes('shroud')) continue;
          const prot = auditProtectedFrom(st, srcSt);
          if (prot === null) { unjudged.push(p.id); continue; }
          if (prot) continue;
          expectedIds.push(p.id);
        }
        u.expected = rolesOf(expectedIds);
        const judged = (x) => !unjudged.includes(x);
        const missing = expectedIds.filter(x => !siteIds.includes(x)), extra = siteIds.filter(x => judged(x) && !expectedIds.includes(x));
        if (!siteIds.length && expectedIds.length) finding('check2', 'empty-list', { missing: rolesOf(missing), extra: [] });
        else if (missing.length || extra.length) finding('check2', 'list-mismatch', { missing: rolesOf(missing), extra: rolesOf(extra) });
      }

      // Check 1: attached to each listed permanent (or, with an empty list, each one the line allows).
      const tryIds = siteIds.length ? siteIds : (expectedIds || []);
      u.check1.via = siteIds.length ? 'picker' : 'text';
      const othersSeen = [], noOp = [], traitOnly = [], fell = [], turned = [];
      for (const tid of tryIds.slice(0, 16)) {
        let changed = [];
        try {
          withRestore(() => {
            Battlefield.applyEquipAttachment(perm.id, ab.index, tid);   // applyEquipModal
            Battlefield._invalidate();
            changed = diffSummaries(ctx.before, summarizeBoard());
            if (fallsOffNow(perm.id)) fell.push(roleName(tid));
            if (letsGoTurned(card, perm.id, tid)) turned.push(roleName(tid));
          });
        } catch (e) { finding('check1', 'crash', { error: errInfo('equip', e) }); break; }
        const role = roleName(tid);
        u.check1.perTarget.push({ target: role, changed: changed.map(c => ({ role: c.role, what: c.what })) });
        const mine = changed.find(c => c.id === tid);
        if (!mine) noOp.push(role);
        else if (grant && /^traits \+(?:Equipped|Fortified)$/.test(mine.what)) {
          const st = ctx.preStates.get(tid);
          if (grant.pt || !(grant.kws || []).every(k => hasKeyword(st, k))) traitOnly.push(role);
        }
        // (The Equipment itself may change: a reconfigured one stops being a creature.)
        const others = group ? [] : changed.filter(c => c.id !== tid && c.id !== perm.id);
        if (others.length) othersSeen.push({ target: role, others: others.map(c => ({ role: c.role, what: c.what })) });
      }
      if (fell.length) finding('check3', 'falls-off-at-once', { roles: fell });
    if (turned.length) finding('check3', 'falls-off-turned-over', { roles: turned });
      if (othersSeen.length) finding('check1', 'target-changes-others', { examples: othersSeen.slice(0, 3), count: othersSeen.length });
      if (noOp.length) finding('check1', 'attach-changes-nothing', { roles: noOp });
      if (traitOnly.length) finding('check1', 'grant-not-applied', { roles: traitOnly, what: grant.pt ? 'gets ' + grant.pt.join('/') : 'has ' + grant.kws.join(', ') });

      // CR 301.5c / 704.5p: made an artifact creature (as Bludgeon Brawl or March of the Machines
      // would), an Equipment without reconfigure can't equip.
      if (!hasReconfigure) {
        withRestore(() => {
          Battlefield.effects.push({
            id: perm.id + '_audit_animate', sourceId: perm.id, sourceName: perm.name, type: EFFECT_TYPE.ADD_TYPE, layer: '4',
            params: { types: ['Artifact', 'Creature'] }, scope: 'targeted', selfTarget: false, targetId: perm.id,
            timestamp: Battlefield.nextTimestamp++, ownerId: 'player_0', desc: 'Audit: this Equipment is an artifact creature.',
            _autoTargetSource: true, isSpellEffect: true,
          });
          Battlefield._invalidate();
          const st = Battlefield.getAllFinalStates().get(perm.id) || {};
          if (!hasCI(st.types, 'creature')) { u.infos.push('animate-did-not-apply'); return; }
          const r2 = getEquipCandidates(perm.id, ab.index);
          u.asCreature = r2.blocked ? 'blocked' : rolesOf(r2.candidates.map(c => c.id));
          if (!r2.blocked) finding('check2', 'creature-equip-not-blocked', { as: 'made an artifact creature', listed: u.asCreature });
        });
      }
    } catch (e) { u.findings.push({ check: 'check2', code: 'crash', error: errInfo('equip audit', e) }); }
    finally { Battlefield._invalidate(); rec.units.push(u); }
  });
}

/* ═════════════════════════ Crew and Saddle ═════════════════════════
   "Crew N" (CR 702.122) and "Saddle N" (CR 702.171) name no target, so they are units of their own
   (kind "crew" / "saddle"), read from the card's own lines. Each is fired as fireActivatedAbility
   does it (Battlefield.applyCrew / applySaddle) on the fixed board, then its pseudo-permanent is
   removed as the timeline's Remove button does (Battlefield.removePermanent). Crewed, the Vehicle
   must be an artifact creature with the Crewed trait and its printed power and toughness (CR
   702.122a, 301.7a); saddled, the Mount must have the Saddled trait and nothing else of it may change
   (no condition of the pool's Mounts is static). Before, a Vehicle printed without the creature type
   must not be a creature. Nothing but the card may change unless the card's text names a group, and
   after the removal the board must be as before. */
const CREW_LINE_RE = /^(crew|saddle)\s+(\d+)\b(.*)$/i;
function crewLines(oracle) {
  const out = [];
  for (const raw of String(oracle || '').split('\n')) {
    const line = stripReminder(raw);
    const m = line.match(CREW_LINE_RE);
    if (m) out.push({ kind: m[1].toLowerCase(), n: parseInt(m[2], 10), line });
  }
  return out;
}

/* "The "legend rule" doesn't apply [to <these>]": two legendary permanents of one name for each player, a creature, a creature token, an artifact and
   one of the subtype named; exactly those the words name may stay (CR 704.5j; Battlefield.judgeStateBased). */
function auditLegendRule(card, faceIndex, rec, face) {
  const text = stripReminder(face.oracle_text || card.oracle_text || '');
  const m = text.match(/(^|\n)the ["“]legend rule["”] doesn['’]t apply(?: to (.+?))?\./i);
  if (!m) return;
  const who = (m[2] || '').toLowerCase(), u = { kind: 'legend', index: undefined, label: 'legend rule', text: m[0].trim(), findings: [], infos: [], check1: { perTarget: [], noTarget: [] } };
  const only = who.replace(/ you control$/, ''), sub = !who || /\b(?:permanent|creature|token|artifact)s?$/.test(only) ? null : cap1(only.replace(/s$/, ''));
  buildBoard();
  const perm = addAuditedCard(card, faceIndex, false);
  if (!perm) return;
  const want = new Map(), p2 = Battlefield.players[1].id;
  for (const pl of ['player_0', p2]) for (const [name, line, token] of [['Audit Queen', 'Legendary Creature — Noble'], ['Audit Copy', 'Legendary Creature — Noble', true],
    ['Audit Crown', 'Legendary Artifact'], ...(sub ? [['Audit ' + sub, 'Legendary Creature — ' + sub]] : [])]) for (let i = 0; i < 2; i++) {
    Battlefield.activePlayerId = pl;
    const p = Battlefield.addPermanent({ name, layout: token ? 'token' : 'normal', type_line: (token ? 'Token ' : '') + line, oracle_text: '', mana_cost: '', cmc: 0, power: '2', toughness: '2', colors: [], color_identity: [], keywords: [] },
      { suppressPrompt: true, controller: pl, owner: pl, isToken: !!token });
    const named = !who || /^permanents?$/.test(only) || (/^creatures?$/.test(only) && /Creature/.test(line)) || (/^tokens?$/.test(only) && token) || (/^creature tokens?$/.test(only) && token) || (sub && line.endsWith(sub));
    want.set(p.id, !(named && (pl === 'player_0' || !/ you control$/.test(who))));
  }
  Battlefield.activePlayerId = 'player_0';
  Battlefield._invalidate();
  const marks = Battlefield.judgeStateBased().marks, wrong = [...want].filter(([id, w]) => (marks.get(id) || []).includes('legend') !== w).map(([id, w]) => {
    const p = Battlefield.getPermById(id); return p.name + (p.controller === p2 ? " (opponent's)" : '') + (w ? ' not marked' : ' marked'); });
  if (wrong.length) u.findings.push({ check: 'check3', code: 'legend-rule', roles: [...new Set(wrong)] });
  rec.units.push(u);
}
/* What a card says about players (kind "players", CR 702.11, 702.16, 702.18, 602.2a), read from its own words, on a board of its own.
   "You have / gain hexproof, shroud, protection from …": an opponent's spell with "target player" may not list you, and yours may only when the
   words let it. "Any player / only your opponents may activate this ability": getActivators names them, and fired without an answer it is
   an ability of the first of them. "Gain control of target spell / opponent": no list, and no control effect. */
const PLAYER_PROBE = (name, colors, types) => ({ name, type_line: types || 'Instant', oracle_text: 'Creatures target player controls get -1/-1 until end of turn.', colors, mana_cost: '{1}', cmc: 1, layout: 'normal' });
function auditPlayers(card, faceIndex, rec, face, isSpell) {
  const text = stripReminder(face.oracle_text || '').replace(/["\u201c][^"\u201d]*["\u201d]/g, 'QUOTED');
  const PROTECTED = /(?:^|[.\n,]|\beach other)\s*(?:until [^,.\n]*, )?(?:you|players)(?: and [^.,:\n]+?)?(?: each)? (?:have|gain) (hexproof|shroud|protection from [^.,\n]+)/i;
  const makeUnit = (index, label, said) => {
    const u = { kind: 'players', index, label, text: text.slice(0, 400), phrase: said, findings: [], infos: [] };
    rec.units.push(u);
    return (code, extra) => u.findings.push(Object.assign({ check: 'check2', code }, extra || {}));
  };
  // Each unit: the words, and what puts them on the board.
  const units = [];
  buildBoard();
  let perm = addAuditedCard(card, faceIndex, isSpell);
  if (isSpell) units.push(['spell', undefined, text, () => perm]);
  else {
    const abilities = (Battlefield.getAllFinalStates().get(perm.id) || {}).abilities || [];
    const own = text.split('\n').filter(l => !/^(?:when|whenever|at)\b/i.test(l) && !/^[^.]*:/.test(l)).join('\n');
    units.push(['static', undefined, own, () => perm]);
    for (const t of Battlefield.extractTriggeredAbilities(abilities)) for (const p of triggerPlans(perm.id, t)) if (!p.skip) units.push(['trigger', t.index, stripReminder(p.text), p.fire]);
    for (const t of Battlefield.extractActivatedAbilities(abilities)) {
      const m = /\b(any player|only your opponents) may activate this ability\b/i.exec(stripReminder(t.fullText || '').replace(/["\u201c][^"\u201d]*["\u201d]/g, ''));
      if (m) {
        const finding = makeUnit(t.index, 'who activates', m[0]);
        const who = getActivators(perm.id, t.fullText), want = /^any/i.test(m[1]) ? 2 : 1;
        if (!who || who.players.length !== want || (want === 1 && who.players[0].id === 'player_0')) finding('activators-mismatch', { got: who && who.players.map(p => p.id) });
        else if (want === 1) {
          const pseudo = Battlefield.addActivatedAbility(perm.id, t.index, t.effectText, t.fullText, Battlefield.getAllFinalStates());
          if (!pseudo || pseudo.controller === 'player_0') finding('activated-by-the-wrong-player', {});
          if (pseudo) Battlefield.removePermanent(pseudo.id);
        }
      }
      for (const p of activatedPlans(perm.id, t)) if (!p.skip) units.push(['activated', t.index, stripReminder(p.text), p.fire]);
    }
  }
  for (const [kind, index, words, fire] of units) {
    const taken = /\bgains? control of (?:(?:that|the) (?:spell|player|opponent)|target (?:non\w+ |\w+ )?(?:spell|player|opponent))\b(?!')/i.exec(words);
    if (taken && !perm.isModalSpell) {
      const finding = makeUnit(index, kind + ', control', taken[0]);
      withRestore(() => {
        const src = fire();
        if (!src) return finding('control-not-fired', {});
        if (Battlefield.effects.some(e => e.sourceId === src.id && e.type === EFFECT_TYPE.CONTROL)) finding('control-of-no-permanent', {});
      });
    }
    const m = PROTECTED.exec(words);
    if (!m) continue;
    // (Under a condition, or of a chosen quality the probes below do not have.)
    const sentence = words.slice(words.lastIndexOf('\n', m.index) + 1).split(/(?<=\.)\s/).find(x => x.includes(m[1])) || '';
    const label = kind + ', protected player';
    const from = (/^(?:hexproof|protection) from (.+?)(?: until| for as long as|$)/i.exec(m[1]) || [])[1];
    if (/\b(?:as long as|if|during|whenever|when|instead)\b/i.test(sentence) || (from && !/^(?:everything|each of your opponents|(?:blue|black)\b.*|artifact.*|the chosen card type)$/i.test(from))) {
      rec.skipped.push({ unit: label, reason: 'players: condition-or-choice', text: sentence.slice(0, 140) });
      continue;
    }
    const finding = makeUnit(index, label, m[0].trim());
    withRestore(() => {
      if (!fire()) return finding('protection-not-fired', {});
      const lists = (who) => {
        Battlefield.activePlayerId = who;
        const probe = Battlefield.addSpell(PLAYER_PROBE('Playerprobe', /^black/i.test(from || '') ? ['B'] : ['U'], /artifact|card type/i.test(from || '') ? 'Artifact Instant' : 'Instant'), { suppressPrompt: true, controller: who, owner: who });
        const listed = getPlayerCandidates(probe.id, 'player').some(p => p.id === 'player_0');
        Battlefield.removePermanent(probe.id);
        Battlefield.activePlayerId = 'player_0';
        return listed;
      };
      const theirs = Battlefield.players.find(p => p.id !== 'player_0').id;
      if (lists(theirs)) finding('protected-player-listed', { by: 'an opponent' });
      const ownStopped = /^(?:shroud|protection)/i.test(m[1]) && !/each of your opponents/i.test(m[1]);
      if (lists('player_0') === ownStopped) finding(ownStopped ? 'protected-player-listed' : 'own-player-left-out', { by: 'yourself' });
    });
  }
}

function auditCrew(card, faceIndex, rec, face) {
  const lines = crewLines(face.oracle_text || '');
  if (!lines.length) return;
  const text = String(face.oracle_text || '').split('\n').map(stripReminder).filter(Boolean).join('\n');
  const typeLine = face.type_line || card.type_line || '';
  const printedCreature = /\bcreature\b/i.test(typeLine.split('—')[0]);
  const num = (v) => (v === null || v === undefined || v === '' || isNaN(Number(v))) ? null : Number(v);
  const printedP = num(face.power), printedT = num(face.toughness);
  let perm, before;
  try {
    buildBoard();
    perm = addAuditedCard(card, faceIndex, false);
    roleOf.set(perm.id, 'source');
    Battlefield._invalidate();
    before = summarizeBoard();
  } catch (e) { rec.errors.push(errInfo('crew add', e)); return; }
  const rest = text.split('\n').filter(l => !CREW_LINE_RE.test(l)).join('\n').replace(/["“][^"”]*["”]/g, 'QUOTED');
  const groupBy = staticGroupSubject(rest), group = !!groupBy;
  // P/T words of the card's own (a Vehicle that gets +N/+N or has a */* of its own) leave its P/T unjudged.
  const ownPT = /[+-]\d+\/[+-]\d+|\bpower and toughness\b|\bbase power\b|\bgets?\b/i.test(rest);

  let siteAbilities = [];
  try {
    const fState = Battlefield.getAllFinalStates().get(perm.id) || {};
    siteAbilities = Battlefield.extractActivatedAbilities(fState.abilities || []).filter(a => a.isCrew || a.isSaddle);
  } catch (e) { rec.errors.push(errInfo('crew extract', e)); return; }
  const used = new Set();

  lines.forEach((cl, li) => {
    const u = { kind: cl.kind, index: li, label: cl.line.slice(0, 60), text: text.slice(0, 400), phrase: cl.line, findings: [], infos: [] };
    const finding = (check, code, extra) => u.findings.push(Object.assign({ check, code }, extra || {}));
    try {
      u.mixed = { source: false, group };
      if (group) u.mixed.by = groupBy;
      const ab = siteAbilities.find(a => !used.has(a.index) && (cl.kind === 'crew' ? a.isCrew && a.crewN === cl.n : a.isSaddle && a.saddleN === cl.n));
      if (!ab) { finding('check2', cl.kind + '-not-detected', { line: cl.line }); return; }
      used.add(ab.index);
      u.abilityIndex = ab.index;
      const pre = before.get(perm.id) || {};
      if (cl.kind === 'crew' && !printedCreature && hasCI(pre.types, 'creature')) finding('check1', 'creature-before-crewed', { types: pre.types });

      const savedTraits = new Map(Battlefield.permanents.map(p => [p, (p.traits || []).slice()]));
      try {
        withRestore(() => {
          const pseudo = cl.kind === 'crew' ? Battlefield.applyCrew(perm.id, ab.index, ab.fullText)
                                            : Battlefield.applySaddle(perm.id, ab.index, ab.fullText);
          Battlefield.evaluate();
          Battlefield._invalidate();
          const after = summarizeBoard();
          const st = after.get(perm.id) || {};
          const changed = diffSummaries(before, after);
          u.changed = changed.map(c => ({ role: c.role, what: c.what }));
          if (!pseudo) { finding('check1', cl.kind + '-not-applied'); return; }
          const trait = cl.kind === 'crew' ? 'Crewed' : 'Saddled';
          if (!(st.traits || []).includes(trait)) finding('check1', cl.kind + '-no-trait', { traits: st.traits });
          if (cl.kind === 'crew') {
            if (!hasCI(st.types, 'creature') || !hasCI(st.types, 'artifact')) finding('check1', 'crewed-not-artifact-creature', { types: st.types });
            else if (!ownPT && printedP !== null && printedT !== null && (num(st.power) !== printedP || num(st.toughness) !== printedT))
              finding('check1', 'crewed-pt-differs', { printed: printedP + '/' + printedT, shown: st.power + '/' + st.toughness });
          } else {
            const mine = changed.find(c => c.id === perm.id);
            if (mine && mine.what !== 'traits +Saddled') finding('check1', 'saddle-changes-more', { what: mine.what });
          }
          const others = group ? [] : changed.filter(c => c.id !== perm.id);
          if (others.length) finding('check1', cl.kind + '-changes-others', { others: others.map(c => ({ role: c.role, what: c.what })) });
          // The timeline's Remove button on the crewed / saddled pseudo-permanent.
          if (pseudo) {
            Battlefield.removePermanent(pseudo.id);
            Battlefield.evaluate();
            Battlefield._invalidate();
            const back = diffSummaries(before, summarizeBoard());
            if (back.length) finding('check1', 'remove-leaves-change', { changed: back.map(c => ({ role: c.role, what: c.what })) });
          }
        });
      } finally {
        for (const [p, t] of savedTraits) p.traits = t;
        Battlefield._invalidate();
      }
    } catch (e) { u.findings.push({ check: 'check1', code: 'crash', error: errInfo(cl.kind + ' audit', e) }); }
    finally { rec.units.push(u); }
  });
}

/* ═════════════════════════ Quoted abilities that name a target ═════════════════════════
   'Equipped creature has "{T}: Target creature gets -1/-1 until end of turn"', 'Until end of turn,
   creatures you control gain "{T}: Gain control of target creature"', 'Create a 1/1 Mercenary
   token with "{T}: Target creature you control gets +1/+0 …"'. The quoted ability belongs to the
   permanent that ends up with it (CR 113.7: its source is that permanent), so each such quote is a
   unit of its own (kind "quoted"), on a board of its own: the fixed board, a bearer the grant's own
   words fit ("your bearer": a creature you control, or the land / artifact / planeswalker / subtype
   the words name) and witnesses only this unit sees (an opponent's hexproof creature, one with
   protection from the bearer's colour, one with protection from the granting card's colour). The
   quote is granted the way the site does it:
     equipped  - the Equipment is attached to the bearer (applyEquipAttachment, the Equip pop-up);
     enchanted - the Aura is attached to the bearer, or the first permanent its picker lists;
     fired     - the spell is cast, or the ability fired (triggerPlans / activatedPlans), and its own
                 target, if it has one, set to the bearer (else the first permanent listed);
     static    - nothing to do: the card's own words reach the bearer ("Slivers you control have");
     token     - the site never creates a token, the user adds the token's card: the token is made
                 from the creating words (name, colours, types, P/T, keywords, every quote) and added;
     emblem    - "You get an emblem with "…"": the emblem is made from the sentence's quotes (colourless,
                 "<Planeswalker> Emblem") and added as the Emblem panel does (Battlefield.addEmblem,
                 yours, or the opponent's for "target / each opponent gets"); its ability is fired
                 from the emblem, as the panel's Trigger / Activate buttons do (CR 113.7, 114.4).
   The bearer is the permanent that has the quote in its abilities afterwards. When the words say
   which one that must be (the attached or targeted permanent, the token, a group the bearer is in),
   one that lacks it is a finding (quote-not-granted). The bearer's ability is then fired exactly as
   the site does it and audited as any fired unit (auditFired / auditFiredTargets), read by the
   audit's own interpreter with "this creature" the bearer and "you" its controller; protection is
   judged too (from the bearer's words, CR 702.16). A target inside a quote inside the quote is not
   audited ("quoted: nested-quote"). */

// The double-quoted texts of `text` that name a target: [{ q, start, end }] (offsets into the
// text with ’ and curly quotes made plain; q without its quote marks).
function targetQuotes(text) {
  const t = String(text || '').replace(/’/g, "'").replace(/[“”]/g, '"');
  const out = [];
  const re = /"([^"]*)"/g;
  let m;
  while ((m = re.exec(t))) if (/\btargets?\b/i.test(m[1])) out.push({ q: m[1], start: m.index, end: m.index + m[0].length });
  return out;
}

// Does the first "target" of q sit inside a nested single-quoted ability ("Mountains you control
// have '{T}: This land deals 1 damage to any target.'")?
function targetInNestedQuote(q) {
  const open = q.search(/(?:^|\s)'(?=[{\[A-Z])/);
  return open >= 0 && q.search(/\btargets?\b/i) > open;
}

// The words before a quote, from the start of its sentence (quotes before it masked).
function wordsBeforeQuote(text, start) {
  const t = String(text || '').replace(/’/g, "'").replace(/[“”]/g, '"');
  const masked = t.replace(/"[^"]*"/g, (s) => 'Q'.repeat(s.length));
  const head = masked.slice(0, start);
  const cut = Math.max(head.lastIndexOf('\n'), head.search(/[.;](?=[^.;]*$)/));
  const from = cut + 1 + (head.slice(cut + 1).match(/^\s*/)[0].length);
  return { sentence: head.slice(cut + 1).trim(), previous: head.slice(0, cut + 1), from };
}

// The key a quote and an ability text are compared by: self-references and the bearer's name are one word.
function quoteKey(s, names) {
  let k = String(s || '').replace(/’/g, "'").toLowerCase().replace(/\b(it|that|there)'s\b/g, '$1 is');
  for (const n of names || []) if (n && n.length > 2) k = k.split(n.toLowerCase()).join('self');
  return k.replace(/\b(?:this (?:creature|permanent|token|artifact|land|enchantment|equipment|planeswalker|card|emblem)|~)\b/g, 'self')
    // (The site writes X = 2 into the text it was given.)
    .replace(/\bx\b/g, String(X_VALUE))
    .replace(/\([^)]*\)/g, ' ').replace(/[^a-z0-9{}+\/\-]+/g, ' ').trim();
}

// Which of `texts` is the quote q: the one equal to it, else one that is the other's start (at
// least 40 characters). "When this creature enters, you may have it deal 3 damage to target
// Spirit creature" and "… target non-Spirit creature" are two quotes. Index or -1.
function quoteMatch(texts, q, names) {
  const qk = quoteKey(q, names);
  let best = -1, bestLen = 0;
  (texts || []).forEach((t, i) => {
    const k = quoteKey(t, names);
    if (k === qk) { if (bestLen < Infinity) { best = i; bestLen = Infinity; } return; }
    // (One may run on: a quote cut short, "… Activate only as a sorcery" kept.)
    const n = k.startsWith(qk) ? qk.length : qk.startsWith(k) ? k.length : 0;
    if (n >= Math.min(40, qk.length) && n > bestLen) { best = i; bestLen = n; }
  });
  return best;
}

// The bearer the grant's words fit: { noun, subtype } read from the words before the quote.
function bearerSpec(words) {
  const lower = String(words || '').toLowerCase();
  let noun = 'creature', at = -1, m;
  const re = /\b(creature|land|planeswalker|artifact|permanent)s?\b/g;
  while ((m = re.exec(lower))) { noun = m[1]; at = m.index; }
  let subtype = null;
  // (A subtype is written with a capital: "each Vampire you control", not "you".)
  // ("Non-Spirit creatures have": not a Spirit.)
  for (const w0 of String(words || '').replace(/’/g, "'").replace(/\bnon-?[A-Za-z]+/gi, ' ').replace(/[^A-Za-z' ]+/g, ' ').split(/\s+/)) {
    const w = w0.toLowerCase();
    if (!w || !/^[A-Z]/.test(w0) || PERMANENT_NOUNS.has(w)) continue;
    const s = [w, ...singularForms(w)].find(x => subtypeWords().has(x) && !PERMANENT_NOUNS.has(x));
    if (s) subtype = s;
  }
  if (noun === 'permanent') noun = 'creature';
  // ("Outlaw creatures you control": an outlaw is an Assassin, Mercenary, Pirate, Rogue or Warlock.)
  if (!subtype && /\boutlaws?\b/.test(lower)) subtype = 'rogue';
  return { noun, subtype };
}

function quotedWitnesses(cardColors, spec, bearerColors) {
  const mk = (name, typeLine, text, colors, controller, role, extra) => Object.assign({ role, controller, card: {
    name, layout: 'normal', type_line: typeLine, oracle_text: text, mana_cost: '{2}', cmc: 2,
    power: /Creature/.test(typeLine) ? '2' : undefined, toughness: /Creature/.test(typeLine) ? '2' : undefined,
    loyalty: /Planeswalker/.test(typeLine) ? '3' : undefined, colors, color_identity: colors, keywords: [] } }, extra || {});
  const out = [];
  if (spec) {
    const sub = spec.subtype ? cap1(spec.subtype) : null;
    const typeLine = spec.noun === 'land' ? 'Land' + (sub ? ' — ' + sub : '')
      : spec.noun === 'artifact' ? 'Artifact' + (sub ? ' — ' + sub : '')
      : spec.noun === 'planeswalker' ? 'Legendary Planeswalker — ' + (sub || 'Audit')
      : 'Creature — ' + (sub || 'Elemental');
    out.push(mk('Audit Bearer', typeLine, '', spec.noun === 'land' || spec.noun === 'artifact' ? [] : bearerColors, 'p1', 'your bearer', { bearer: true }));
  }
  out.push(mk('Audit Veiled Elemental', 'Creature — Elemental', 'Hexproof', ['G'], 'p2', "opponent's hexproof creature"));
  const bc = AURA_COLOR_ORDER.find(c => (bearerColors || []).includes(c));
  if (bc) out.push(mk('Audit Warded Spirit', 'Creature — Spirit', 'Protection from ' + COLOR_NAME[bc], ['G'], 'p2', "opponent's creature with protection from " + COLOR_NAME[bc]));
  const cc = AURA_COLOR_ORDER.find(c => (cardColors || []).includes(c) && c !== bc);
  if (cc) out.push(mk('Audit Bright Spirit', 'Creature — Spirit', 'Protection from ' + COLOR_NAME[cc], ['G'], 'p2', "opponent's creature with protection from " + COLOR_NAME[cc]));
  return out;
}

// The token a "create … token with "…"" sentence describes, as a card, read from its own words.
function tokenFromWords(createWords, quotes, fullSentence) {
  const lower = createWords.toLowerCase();
  const desc = (lower.match(/\bcreates?\s+(.*?\btokens?\b(?:\s+named\s+[^,.]+)?)/) || [])[1] || lower;
  const named = fullSentence.replace(/’/g, "'").match(/\bnamed ([A-Z][^,."]*?)(?=,| with\b| that\b|\.|$)/);
  const lead = fullSentence.match(/\bcreates?\s+([A-Z][\w' -]*?),\s+an?\s/);
  const pt = desc.match(/\b(\d+|x)\/(\d+|x)\b/);
  let colors = [];
  if (/\ball colors\b/.test(desc)) colors = ['W', 'U', 'B', 'R', 'G'];
  else for (const w of Object.keys(COLOR_CODES)) if (new RegExp('\\b' + w + '\\b').test(desc)) colors.push(COLOR_CODES[w]);
  const types = ['artifact', 'enchantment', 'land', 'creature'].filter(w => new RegExp('\\b' + w + '\\b').test(desc)).map(cap1);
  const subs = [];
  const descCased = createWords.slice(createWords.toLowerCase().indexOf(desc.slice(0, 12)) >= 0 ? createWords.toLowerCase().indexOf(desc.slice(0, 12)) : 0);
  for (const w0 of descCased.replace(/\bnamed\b.*$/, '').replace(/[^A-Za-z' ]+/g, ' ').split(/\s+/)) {
    const w = w0.toLowerCase();
    if (!w || !/^[A-Z]/.test(w0) || PERMANENT_NOUNS.has(w) || w === 'token' || w === 'tokens') continue;
    const s = [w, ...singularForms(w)].find(x => subtypeWords().has(x));
    if (s && !subs.includes(cap1(s))) subs.push(cap1(s));
  }
  const kwPart = (fullSentence.toLowerCase().match(/\btokens?\b[^"]*?\bwith\s+([^"]*?)(?:,?\s*and\s*)?$/) || [])[1] || '';
  const kws = kwPart.split(/\s*,\s*(?:and\s+)?|\s+and\s+/).map(s => s.trim()).filter(k => KEYWORD_SET.has(k)).map(cap1);
  const isCreature = types.includes('Creature');
  const name = named ? named[1].trim() : lead ? lead[1].trim() : (subs.join(' ') || 'Audit') + ' Token';
  const v = (x) => x === 'x' ? String(X_VALUE) : x;
  return {
    name, layout: 'token', type_line: 'Token ' + (types.join(' ') || 'Artifact') + (subs.length ? ' — ' + subs.join(' ') : ''),
    oracle_text: kws.concat(quotes).join('\n'), mana_cost: '', cmc: 0,
    power: isCreature ? (pt ? v(pt[1]) : '1') : undefined, toughness: isCreature ? (pt ? v(pt[2]) : '1') : undefined,
    colors, color_identity: colors, keywords: kws,
  };
}

// Does a group grant's subject take in the bearer made for it? "Creatures you control", "all
// creatures", "each creature you control", and the subtype it was made of ("Slivers you control",
// "each Vampire you control"); not "outlaw creatures you control" or "creatures your opponents control".
function groupReachesBearer(before, spec) {
  // (After an ability word, chapter or cost: "II — ", "−8: ". The subject is followed by its verb at
  // once: "Creatures you control with flying have" is not every creature.)
  const l = String(before || '').toLowerCase().replace(/^[^"—:]*[—:]\s*/, '').replace(/^until end of turn,\s*/, '');
  if (/\bopponents? controls?\b/.test(l)) return false;
  const verb = '\\s+(?:(?:each\\s+)?(?:have|has|gain|gains)|gets?\\s+[+-][\\dx]+\\/[+-][\\dx]+\\s+and\\s+(?:have|has|gain|gains))\\s*$';
  const lead = '(?:^|,\\s*|\\b(?:and|other)\\s+)';
  if (new RegExp(lead + '(?:creatures|permanents) you control' + verb + '|^all (?:other )?creatures' + verb + '|^each (?:other )?creature you control' + verb + '|^commander creatures you own' + verb).test(l)) return true;
  if (spec && spec.subtype) {
    const sg = spec.subtype, pl = [sg + 's', sg + 'es', ...Object.keys(IRREGULAR_SINGULAR).filter(k => IRREGULAR_SINGULAR[k] === sg)].join('|');
    return new RegExp(lead + '(?:' + pl + ')(?: creatures)? you control' + verb + '|^all (?:other )?(?:' + pl + ')' + verb + '|^each (?:other )?' + sg + '(?: creature)? you control' + verb).test(l);
  }
  return false;
}

function auditQuoted(card, faceIndex, rec, face, isSpell) {
  const raw = String(face.oracle_text || '');
  // (Reminder text is not the card's: "Create a Map token. (It's an artifact with "…target…")".)
  const text = raw.split('\n').map(stripReminder).filter(Boolean).join('\n');
  const quotes = targetQuotes(text);
  if (!quotes.length) return;
  const plainText = text.replace(/’/g, "'").replace(/[“”]/g, '"');
  const cardColors = (face.colors || card.colors || []).map(String);
  const typeLine = face.type_line || card.type_line || '';
  const skipQ = (i, label, q, reason) => rec.skipped.push({ unit: 'quoted ' + i + (label ? ' (' + label + ')' : ''), reason: 'quoted: ' + reason, text: q.slice(0, 140) });

  quotes.forEach((qt, qi) => {
    const q = qt.q;
    if (targetInNestedQuote(q)) { skipQ(qi, '', q, 'nested-quote'); return; }
    // A static quote is never fired ("Spells your opponents cast that target this creature cost {2} more").
    if (!/^(?:when|whenever|at)\b/i.test(q) && !/^[^"']*?:\s/.test(q)) { skipQ(qi, '', q, 'not-an-ability'); return; }
    const wb = wordsBeforeQuote(text, qt.start);
    const before = wb.sentence;
    const lowerBefore = before.toLowerCase();
    // An emblem: "You get an emblem with "…"" is yours, "Target opponent / Each opponent gets …" the
    // opponent's, "Target player gets …" yours (you may pick yourself).
    let emblemOwner = null;
    if (/\bemblem\b/.test(lowerBefore)) {
      if (/\b(?:target|each) opponents? gets?\b[^"]*\bemblem\b/.test(lowerBefore)) emblemOwner = 'p2';
      else if (/\b(?:you|target player) gets?\b[^"]*\bemblem\b/.test(lowerBefore)) emblemOwner = 'p1';
      else { skipQ(qi, 'emblem', q, 'emblem-owner'); return; }
    }
    // A token: "create … token(s) … with "…"", or "Create … token. It has / They have "…"".
    let createWords = null;
    if (/\bcreates?\b[^.]*\btokens?\b/.test(lowerBefore)) createWords = before;
    else if (/^(?:until end of turn,\s*)?(?:it|they|each of them|those tokens?|the tokens?)\s+(?:has|have|gains?)\b/.test(lowerBefore)) {
      const prev = wb.previous.replace(/[.;]\s*$/, '');
      const ps = prev.slice(Math.max(prev.lastIndexOf('\n'), prev.search(/[.;](?=[^.;]*$)/)) + 1);
      if (/\bcreates?\b[^.]*\btokens?\b/i.test(ps)) createWords = ps;
    }
    // Every quote of the token's sentence is the token's.
    const sentenceEnd = (() => { const rest = plainText.slice(qt.end).replace(/"[^"]*"/g, (s) => 'Q'.repeat(s.length)); const k = rest.search(/[.;]\s|\n|[.;]$/); return qt.end + (k < 0 ? rest.length : k); })();
    const sentenceStart = wb.from;
    const fullSentence = plainText.slice(Math.max(0, sentenceStart), sentenceEnd);
    const route = emblemOwner ? 'emblem' : createWords ? 'token' : isSpell ? 'fired' : null;
    runQuotedUnit({ card, faceIndex, rec, face, isSpell, q, qi, before, createWords, fullSentence, route, emblemOwner, cardColors, typeLine, skipQ });
  });
}

function runQuotedUnit(o) {
  const { card, faceIndex, rec, isSpell, q, qi, before, cardColors, skipQ } = o;
  const qKey = quoteKey(q).slice(0, 40);
  const spec = o.route === 'token' || o.route === 'emblem' ? null : bearerSpec(before);
  const bearerColors = [AURA_COLOR_ORDER.find(c => !cardColors.includes(c)) || 'G'];
  let tokenCard = null;
  if (o.route === 'token') {
    const all = targetQuotes(o.fullSentence).map(x => x.q);
    const others = [...o.fullSentence.replace(/’/g, "'").matchAll(/"([^"]*)"/g)].map(m => m[1]).filter(x => !all.includes(x));
    tokenCard = tokenFromWords(o.createWords, all.concat(others), o.fullSentence);
  }
  // The emblem, as a card: every quote of its sentence, colourless (CR 114.2), named as Scryfall
  // names emblems ("Tezzeret the Schemer Emblem").
  let emblemCard = null;
  if (o.route === 'emblem') {
    const pwName = String(rec.name || '');
    const sub = (o.typeLine.match(/—\s*(.+)$/) || [])[1] || pwName.split(/[ ,]/)[0];
    emblemCard = { name: pwName + ' Emblem', layout: 'emblem', type_line: 'Emblem — ' + sub,
      oracle_text: [...o.fullSentence.replace(/’/g, "'").matchAll(/"([^"]*)"/g)].map(m => m[1]).join('\n'),
      mana_cost: '', cmc: 0, colors: [], color_identity: [], keywords: [] };
  }
  const u0 = { kind: 'quoted', index: qi, label: '', text: q.slice(0, 400), phrase: '', findings: [], infos: [] };
  let perm, grant = null, expectBearerId = null, bearerWitnessId = null;
  try {
    buildBoard();
    for (const e of quotedWitnesses(cardColors, spec, tokenCard ? tokenCard.colors : bearerColors)) {
      const c = e.controller === 'p2' ? Battlefield.players[1].id : 'player_0';
      Battlefield.activePlayerId = c;
      const p = Battlefield.addPermanent(JSON.parse(JSON.stringify(e.card)), { suppressPrompt: true, controller: c, owner: c });
      roleOf.set(p.id, e.role);
      if (e.bearer) bearerWitnessId = p.id;
      // "Commander creatures you own have …", "As long as you control your commander": the bearer is your commander.
      if (e.bearer && /\bcommanders?\b/i.test(o.fullSentence)) {
        Battlefield.players[0].commanders.push({ card: ROUNDTRIP ? p.scryfallData : null, name: p.name, imageUri: null, castCount: 0, linkedPermId: p.id });
        roleOf.set(p.id, 'your bearer, your commander');
      }
    }
    Battlefield.activePlayerId = 'player_0';
    // What the grant's own condition asks of the board: threshold, hellbent.
    if (/\bseven or more cards in your graveyard\b/i.test(o.fullSentence)) {
      for (let k = 0; k < 7; k++) Battlefield.addToGraveyard('player_0', { name: 'Graveyard Shock ' + (k + 1), type_line: 'Instant', mana_cost: '{R}', cmc: 1, layout: 'normal', oracle_text: '', colors: ['R'] });
      u0.infos.push({ code: 'grant-set-up', roles: [], what: 'seven cards in your graveyard' });
    }
    if (/\byou have no cards in hand\b/i.test(o.fullSentence)) {
      Battlefield.gameState.handSize = 0;
      u0.infos.push({ code: 'grant-set-up', roles: [], what: 'no cards in your hand' });
    }
    Battlefield._invalidate();
    if (o.route === 'emblem') {
      // As the site adds it (selectEmblem -> Battlefield.addEmblem, on its owner's tab); the
      // planeswalker that made it need not be on the battlefield.
      grant = 'emblem';
      Battlefield.activePlayerId = o.emblemOwner === 'p2' ? Battlefield.players[1].id : 'player_0';
      const em = Battlefield.addEmblem(emblemCard);
      Battlefield.activePlayerId = 'player_0';
      roleOf.set(em.id, o.emblemOwner === 'p2' ? "the opponent's emblem" : 'your emblem');
      expectBearerId = em.id;
      Battlefield._invalidate();
    } else if (o.route === 'token') {
      grant = 'token';
      const t = Battlefield.addPermanent(tokenCard, { suppressPrompt: true, controller: 'player_0', owner: 'player_0', isToken: true });
      roleOf.set(t.id, 'the token');
      expectBearerId = t.id;
    } else {
      perm = addAuditedCard(card, faceIndex, isSpell);
      if (!isSpell) roleOf.set(perm.id, 'source');
      // The outer target, when the grant has one: the bearer if listed, else the first of yours, else the first.
      const chooseOuter = (id) => {
        const fs = Battlefield.getAllFinalStates();
        const pk = getTargetPickerKind(id, fs.get(id));
        if (pk.kind === 'none' || pk.kind === 'modal') return null;
        const opts = pk.kind === 'multi' ? { kind: 'multi', slotIndex: 0 } : pk.kind === 'slotted' ? { kind: 'slotted', slot: 0 } : { kind: 'single' };
        const r = getTargetCandidates(id, opts);
        if (r.blocked || !r.candidates.length) return null;
        const ids = r.candidates.map(c => c.id);
        const pick = ids.includes(bearerWitnessId) ? bearerWitnessId
          : ids.find(x => ctrlOf(fs.get(x), Battlefield.getPermById(x) || {}) === 'player_0') || ids[0];
        if (pk.kind === 'multi') Battlefield.setMultiTarget(id, 0, pick);
        else if (pk.kind === 'slotted') Battlefield.setSlottedTarget(id, 0, pick);
        else Battlefield.setTarget(id, pick);
        Battlefield._invalidate();
        return pick;
      };
      if (isSpell) {
        if (perm.isModalSpell) { skipQ(qi, 'spell', q, 'modal-spell'); return; }
        grant = 'fired spell';
        finishPseudo(perm);
        expectBearerId = chooseOuter(perm.id);
      } else {
        // Is the quote part of a triggered or activated ability of the card? Then it is granted by firing it.
        const fs0 = Battlefield.getAllFinalStates().get(perm.id);
        const abilities = ((fs0 && fs0.abilities) || []).slice();
        const owning = [];
        // (Not the quote itself, which a Sliver granting it to Slivers has too.)
        const cn = [rec.name, String(rec.name).split(',')[0]];
        const cKey = quoteKey(q, cn).slice(0, 40);
        const grants = (ft) => { const k = quoteKey(ft, cn); return k.includes(cKey) && !k.startsWith(cKey); };
        for (const t of Battlefield.extractTriggeredAbilities(abilities)) if (grants(t.fullText)) owning.push(['trigger', t]);
        for (const a of Battlefield.extractActivatedAbilities(abilities)) if (grants(a.fullText)) owning.push(['activated', a]);
        if (owning.length) {
          const [kind, ab] = owning[0];
          const plans = kind === 'trigger' ? triggerPlans(perm.id, ab) : activatedPlans(perm.id, ab);
          const plan = plans.find(p => !p.skip && quoteKey(p.text, cn).includes(cKey));
          if (!plan) { skipQ(qi, kind + ' ' + ab.index, q, (plans.find(p => p.skip) || {}).skip || 'not-in-fired-text'); return; }
          grant = 'fired ' + kind + ' ' + ab.index + (plan.label ? ' ' + plan.label : '');
          const pseudo = plan.fire();
          if (!pseudo) { skipQ(qi, grant, q, 'fire-returned-nothing'); return; }
          finishPseudo(pseudo);
          Battlefield.evaluate();
          expectBearerId = chooseOuter(pseudo.id);
        } else if (/\bequipped (?:creature|permanent)\b/i.test(before)) {
          const eq = Battlefield.extractActivatedAbilities(abilities).find(a => a.isEquip || a.isReconfigure);
          if (!eq) { skipQ(qi, 'equipped', q, 'no-equip-ability'); return; }
          grant = 'equipped';
          Battlefield.applyEquipAttachment(perm.id, eq.index, bearerWitnessId);
          Battlefield._invalidate();
          expectBearerId = bearerWitnessId;
        } else if (/\benchanted (?:creature|permanent|land|planeswalker|artifact)\b/i.test(before) && /\bAura\b/.test(o.typeLine)) {
          grant = 'enchanted';
          expectBearerId = chooseOuter(perm.id);
          if (!expectBearerId) { skipQ(qi, grant, q, 'nothing-to-enchant'); return; }
        } else {
          grant = 'static';
          // A Saga's chapter: the lore counters that reach it ("II — Until end of turn, Angels you control gain "…"").
          const ch = before.match(/^([IVX]+)(?:,\s*[IVX]+)*\s*—/);
          if (ch && /\bSaga\b/.test(o.typeLine)) {
            const n = { I: 1, II: 2, III: 3, IV: 4, V: 5, VI: 6 }[ch[1]] || 0;
            const have = (perm.counters || {}).lore || 0;
            if (n > have) Battlefield.addCounter(perm.id, 'lore', n - have);
            grant = 'chapter ' + ch[1];
            Battlefield._invalidate();
          }
          if (groupReachesBearer(before, spec)) expectBearerId = bearerWitnessId;
        }
      }
      // A group grant fired: "creatures you control gain "…"" reaches the bearer.
      if (!expectBearerId && /^fired/.test(grant) && groupReachesBearer(before, spec)) expectBearerId = bearerWitnessId;
      // The card itself, by its own words, fired or with no condition: "Iron Fist gains "…" until end of turn".
      if (!expectBearerId && !isSpell && (/^fired/.test(grant) || (grant === 'static' && !/\b(?:as long as|if|during|unless)\b/i.test(o.fullSentence)))) {
        const names = [rec.name, String(rec.name).split(',')[0]].map(n => n.toLowerCase().replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
        const self = new RegExp('(?:^|[,:—]\\s*|\\bthen\\s+)(?:this (?:creature|permanent|card|artifact|land|enchantment|vehicle)|~|' + names.join('|') + ')\\s+(?:gets [^"]*?\\s+and\\s+)?(?:gains?|has)\\s*$', 'i');
        if (self.test(before.trim())) expectBearerId = perm.id;
      }
    }
  } catch (e) { rec.errors.push(errInfo('quoted grant', e)); return; }
  u0.label = grant;

  try {
    // "For as long as that creature has a mannequin counter on it, it has "…"" (Makeshift Mannequin): the
    // player places the counter.
    const asked = o.fullSentence.match(/\bfor as long as (?:it|that [a-z]+) has an? ([\w+/]+) counter on it\b/i);
    if (asked && expectBearerId) {
      Battlefield.addCounter(expectBearerId, asked[1].toLowerCase(), 1);
      u0.infos.push({ code: 'grant-set-up', roles: [], what: asked[1].toLowerCase() + ' counter on the bearer' });
    }
    // The bearer: the permanent that now has the quote among its abilities.
    const fs = Battlefield.getAllFinalStates();
    const real = Battlefield.permanents.filter(p => !p.isManualEffect && !p.isSpell && !p.isEmblem);
    const nameForms = (n) => [n, String(n || '').split(',')[0]];
    const cardNames = tokenCard ? nameForms(tokenCard.name) : emblemCard ? nameForms(emblemCard.name).concat(nameForms(rec.name)) : nameForms(rec.name);
    // The bearer's names and the granting card's are "self" alike for finding the quote; whether the
    // card's name was kept is checked once the bearer is known.
    const looseNames = (p, st) => nameForms(p.name).concat(nameForms(st.name), cardNames);
    const hasQuote = (p) => {
      const st = fs.get(p.id);
      // (The ability is the quote, not an ability that grants it: "each Vampire you control gains "…"".)
      return !!st && quoteMatch(st.abilities, q, looseNames(p, st)) >= 0;
    };
    // (An emblem has the quote too, but it is no permanent: never a target, so not in `real`.)
    const holders = (o.route === 'emblem' ? real.concat(Battlefield.permanents.filter(p => p.isEmblem)) : real).filter(hasQuote);
    if (expectBearerId && !holders.some(p => p.id === expectBearerId)) {
      u0.findings.push({ check: 'check2', code: 'quote-not-granted', bearer: roleName(expectBearerId), holders: rolesOf(holders.map(p => p.id)) });
      u0.bearer = roleName(expectBearerId);
      rec.units.push(u0);
      return;
    }
    const order = [expectBearerId, bearerWitnessId, perm && perm.id].filter(Boolean);
    const bearer = order.map(id => holders.find(p => p.id === id)).find(Boolean)
      || holders.find(p => ctrlOf(fs.get(p.id), p) === 'player_0') || holders[0];
    if (!bearer) { skipQ(qi, grant, q, 'no-bearer'); return; }
    const bst = fs.get(bearer.id);
    const names = looseNames(bearer, bst);
    // On a permanent other than the card, the card's name in the quote is the card, not "this card"
    // ('Equipped creature has "{T}, Sacrifice Blazing Torch: Blazing Torch deals 2 damage …"').
    {
      const own = nameForms(bearer.name).concat(nameForms(bst.name));
      const strictQ = quoteKey(q, own);
      const onBearer = (bst.abilities || [])[quoteMatch(bst.abilities, q, names)];
      if (onBearer && quoteKey(onBearer, own) !== strictQ && !quoteKey(onBearer, own).startsWith(strictQ)) {
        u0.findings.push({ check: 'check2', code: 'quote-text-changed', bearer: roleName(bearer.id), quote: q.slice(0, 160), onBearer: String(onBearer).slice(0, 160) });
        u0.bearer = roleName(bearer.id);
        rec.units.push(u0);
      }
    }
    const abilities = (bst.abilities || []).slice();
    const extracted = Battlefield.extractTriggeredAbilities(abilities).map(t => ['trigger', t])
      .concat(Battlefield.extractActivatedAbilities(abilities).map(a => ['activated', a]));
    const at = quoteMatch(extracted.map(x => x[1].fullText), q, names);
    const found = at >= 0 ? [extracted[at]] : [];
    if (!found.length) {
      // The bearer has the words but the site offers no button for them.
      u0.findings.push({ check: 'check2', code: 'quote-not-fireable', bearer: roleName(bearer.id) });
      u0.bearer = roleName(bearer.id);
      rec.units.push(u0);
      return;
    }
    const [kind, ab] = found[0];
    const ctx = { cardName: bst.name || bearer.name, sourceCtrl: ctrlOf(bst, bearer), sourceId: bearer.id, preStates: fs, before: summarizeBoard(),
      universe: real, judgeProtection: true };
    const plans = kind === 'trigger' ? triggerPlans(bearer.id, ab) : activatedPlans(bearer.id, ab);
    for (const plan of plans) {
      const label = grant + ', ' + kind + ' ' + ab.index + ' of ' + roleName(bearer.id) + (plan.label ? ', ' + plan.label : '');
      if (plan.skip) { skipQ(qi, label, q, plan.skip); continue; }
      const t = stripReminder(plan.text);
      const cls = classifyUnitText(t);
      if (!cls.singular && !cls.targets && !cls.playerGroup) { skipQ(qi, label, t, cls.skip); continue; }
      if (cls.exchange || cls.selfCopy || cls.textChange) { skipQ(qi, label, t, cls.exchange ? 'exchange' : cls.textChange ? 'text-change' : 'self-copy'); continue; }
      if (!resolveItRules(cls, kind, stripReminder(ab.fullText || ''), bst.name || bearer.name)) { skipQ(qi, label, t, 'requirement-of-another'); continue; }
      const u = newUnit('quoted', qi, label, t, cls);
      u.bearer = roleName(bearer.id);
      Object.defineProperty(u, 'fullText', { value: stripReminder(ab.fullText || ''), enumerable: false });
      if (kind === 'activated' && /\b(?:exile this (?:card|creature) from your graveyard|discard this|reveal this \w+ from your hand)\b/i.test(ab.costText || '')) u.excludeSource = true;
      if (kind === 'trigger' && offBattlefieldTrigger(ab.fullText)) u.excludeSource = true;
      const out = auditUnit(ctx, u, plan.fire);
      if (out.skip) skipQ(qi, label, t, out.skip);
      else rec.units.push(u);
    }
  } catch (e) { rec.errors.push(errInfo('quoted audit', e)); }
  finally { Battlefield._invalidate(); }
}

/* Is the thing an "attach … to target …" attaches the card itself? Read from the words: the card
   must be an Aura or Equipment (or its ability makes it an Aura: "becomes an Aura enchantment …
   Attach it to target creature" — the Licids), and the thing must be "this <word>", the card's name
   (or the part before its comma: "Attach Sting to …"), or "it" in an activated ability or in a
   trigger whose own subject is the card ("When this Equipment enters / is turned face up"). Not "it"
   of "Whenever an Equipment you control enters" (Sigarda's Aid) or of a token the ability makes. */
/* "Target creature blocks it this combat if able" (requirementRulesOf: "blocks @it if able"): "it"
   is the card in its activated ability and in a trigger about the card itself ("When this creature
   attacks" — Avalanche Tusker), and someone else in "Whenever a creature you control attacks"
   (Fighter Class), "Whenever equipped creature attacks" (Grappling Hook) or a spell. The rules of
   `cls` then name the card, or false is returned (the unit is skipped). */
function resolveItRules(cls, kind, fullText, cardName) {
  const lists = [cls.rules, ...(cls.targets || []).map(t => t.rules)].filter(Boolean);
  if (!lists.some(l => l.some(r => r.includes('@it')))) return true;
  let card = kind === 'activated';
  if (kind === 'trigger') {
    const names = [cardName, cardName.split(',')[0]].map(n => n.toLowerCase()).filter(n => n.length > 2);
    const cond = (String(fullText || '').replace(/’/g, "'").replace(/^[^{\n.;"—]+—\s*/, '').match(/^(?:when|whenever|at)\b([^,]*)/i) || [])[1] || '';
    card = new RegExp('^\\s*(?:this (?:creature|card|permanent|vehicle)|~' + names.map(n => '|' + n.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('') + ')\\b', 'i').test(cond);
  }
  if (!card) return false;
  for (const l of lists) l.forEach((r, i) => { l[i] = r.replace('@it', cardName.toLowerCase()); });
  return true;
}

function attachIsSource(what, kind, fullText, typeLine, cardName, text) {
  const becomesAura = /\bbecomes an aura\b/i.test(text);
  if (!/\b(?:equipment|aura)\b/i.test(typeLine) && !becomesAura) return false;
  const names = [cardName, cardName.split(',')[0]].map(n => n.toLowerCase()).filter(n => n.length > 2);
  if (/^this [a-z]+$|^~$/.test(what) || names.includes(what)) return true;
  if (what !== 'it') return false;
  if (becomesAura || kind === 'activated') return true;
  // (After an ability word: "A Test of Your Reflexes! — When this Equipment enters, …" — Magitek Scythe.)
  const cond = (String(fullText || '').replace(/’/g, "'").replace(/^[^{\n.;"—]+—\s*/, '').match(/^(?:when|whenever|at)\b([^,]*)/i) || [])[1] || '';
  return new RegExp('^\\s*(?:this (?:equipment|aura|artifact|card|permanent)|~' + names.map(n => '|' + n.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('') + ')\\s+(?:enters|is turned face up)\\b', 'i').test(cond);
}

function auditFace(card, faceIndex) {
  const face = _resolveCardFace(card, faceIndex);
  const typeLine = face.type_line || card.type_line || '';
  const isSpell = /\b(instant|sorcery)\b/i.test(typeLine);
  const rec = { name: face.name || card.name, face: faceIndex, layout: card.layout, typeLine, units: [], skipped: [], errors: [] };
  const skip = (kind, index, label, text, reason) => rec.skipped.push({ unit: kind + (index !== undefined ? ' ' + index : '') + (label ? ' (' + label + ')' : ''), reason, text: String(text || '').slice(0, 140) });

  let perm, ctx;
  try {
    buildBoard();
    const sourceCtrl = 'player_0';
    if (isSpell) {
      // The board before the spell exists: what the spell must (not) change is measured against it.
      const preStates = Battlefield.getAllFinalStates();
      const before = summarizeBoard();
      const universe = Battlefield.permanents.filter(p => !p.isManualEffect && !p.isSpell);
      perm = addAuditedCard(card, faceIndex, true);
      ctx = { cardName: rec.name, sourceCtrl, sourceId: perm.id, preStates, before, universe };
    } else {
      perm = addAuditedCard(card, faceIndex, false);
      roleOf.set(perm.id, 'source');
      const preStates = Battlefield.getAllFinalStates();
      const before = summarizeBoard();
      const universe = Battlefield.permanents.filter(p => !p.isManualEffect && !p.isSpell);
      ctx = { cardName: rec.name, sourceCtrl, sourceId: perm.id, preStates, before, universe };
    }
  } catch (e) { rec.errors.push(errInfo('add', e)); return rec; }

  const run = (u, fire) => {
    const out = auditUnit(ctx, u, fire);
    if (out.skip) skip(u.kind, u.index, u.label, u.text, out.skip);
    else rec.units.push(u);
  };

  /* Spells: the unit is the spell itself. */
  // (A quoted ability's target is a unit of auditQuoted, from the permanent that gets the quote.)
  const quotedLater = () => { try { auditQuoted(card, faceIndex, rec, face, isSpell); } catch (e) { rec.errors.push(errInfo('quoted', e)); } 
    if (!ROUNDTRIP) try { auditPlayers(card, faceIndex, rec, face, isSpell); } catch (e) { rec.errors.push(errInfo('players', e)); } };
  // (Beside the text's own unit, and only when that one is no attach unit.)
  const attachAny = (kind, index, label, text, cls, fire, whole) => {
    if (ROUNDTRIP || cls.attach || cls.attachTo || cls.attachPair || cls.attachOther || cls.attachMany || !attachesSomething(text) || /\battacks alone\b/i.test(whole || '')) return;
    const u = newUnit(kind, index, (label ? label + ', ' : '') + 'attaching', text, {});
    u.attachAny = true;
    run(u, fire);
  };
  if (isSpell) {
    const text = stripReminder(face.oracle_text || '');
    if (perm.isModalSpell) { auditModes(rec, perm, ctx, run, skip, text); quotedLater(); return rec; }
    // ("Attach any number of Equipment …" goes on: its Auras and Equipment to pick are the audit's witnesses.)
    if (ROUNDTRIP && !classifyAttachMany(text, '', 'spell')) { run(newUnit('spell', undefined, '', text, {}), () => perm); quotedLater(); return rec; }
    const cls = classifyAttachMany(text, '', 'spell') || classifyAttachOther(text, '', 'spell') || classifyUnitText(text);
    attachAny('spell', undefined, '', text, cls, () => { Battlefield.removePermanent(perm.id); return addAuditedCard(card, faceIndex, true); });
    if (!cls.singular && !cls.targets && !cls.playerGroup && !cls.attachPair && !cls.attachOther && !cls.attachMany && !cls.exchange && !cls.selfCopy && !cls.textChange) { if (cls.skip !== 'target-in-quote') skip('spell', undefined, '', text, cls.skip); quotedLater(); return rec; }
    if (!resolveItRules(cls, 'spell', '', rec.name)) { skip('spell', undefined, '', text, 'requirement-of-another'); quotedLater(); return rec; }
    const u = newUnit('spell', undefined, '', text, cls);
    // Casting happened in addAuditedCard; the spell's own effects are the unit's.
    // (An attach pair's witnesses come before the spell: it is cast again once they are there.)
    // (So do the face-down and morph witnesses of "turn target … face down / up": FACE_TURN_RE.)
    if (cls.attachPair || cls.attachOther || cls.attachMany || cls.exchange || cls.selfCopy || cls.textChange || FACE_TURN_RE.test(text) || STICKER_ON_RE.test(text) || BLOCKED_BY_RE.test(text)) run(u, () => { Battlefield.removePermanent(perm.id); return addAuditedCard(card, faceIndex, true); });
    else run(u, () => perm);
    quotedLater();
    return rec;
  }

  const states = Battlefield.getAllFinalStates();
  const fState = states.get(perm.id);
  const abilities = ((fState && fState.abilities) || []).concat(otherSideLines(perm));
  let triggers = [], activated = [];
  try {
    // (A dungeon's rooms with them, and a Saga's delayed triggers as if every chapter had come.)
    const real = Battlefield.getPermById(perm.id) || perm, lore = (real.counters || {}).lore;
    if (real.counters) real.counters.lore = 9;
    triggers = Battlefield.triggersOf(perm.id, abilities);
    if (real.counters) { if (lore === undefined) delete real.counters.lore; else real.counters.lore = lore; }
    activated = Battlefield.extractActivatedAbilities(abilities);
  } catch (e) { rec.errors.push(errInfo('extract abilities', e)); return rec; }

  const unitsFor = (kind, ab, plans) => {
    const oneTarget = [];   // (the modes of one row that each name one target: two at once below)
    for (const plan of plans) {
      if (plan.skip) { skip(kind, ab.index, '', stripReminder(ab.effectText), plan.skip); continue; }
      const text = stripReminder(plan.text);
      if (ROUNDTRIP && !classifyAttachMany(text, stripReminder(ab.fullText || ''), kind)) { run(newUnit(kind, ab.index, plan.label, text, {}), plan.fire); continue; }
      const cls = (kind === 'trigger' && classifyAttachToPronoun(text, stripReminder(ab.fullText || ''), typeLine))
        || classifyAttachMany(text, stripReminder(ab.fullText || ''), kind) || classifyAttachOther(text, stripReminder(ab.fullText || ''), kind)
        || (kind === 'trigger' && classifyPronounPick(text, stripReminder(ab.fullText || ''))) || classifyUnitText(text);
      attachAny(kind, ab.index, plan.label, text, cls, plan.fire, ab.fullText);
      if (!cls.singular && !cls.targets && !cls.playerGroup && !cls.attachPair && !cls.attachOther && !cls.attachMany && !cls.exchange && !cls.selfCopy && !cls.textChange) { if (cls.skip !== 'target-in-quote') skip(kind, ab.index, plan.label, text, cls.skip); continue; }
      if (cls.attach && !attachIsSource(cls.attach, kind, stripReminder(ab.fullText || ''), typeLine, rec.name, text)) { skip(kind, ab.index, plan.label, text, 'attach-not-the-source'); continue; }
      if (!resolveItRules(cls, kind, stripReminder(ab.fullText || ''), rec.name)) { skip(kind, ab.index, plan.label, text, 'requirement-of-another'); continue; }
      const u = newUnit(kind, ab.index, plan.label, text, cls);
      // (Not written to the raw output.)
      Object.defineProperty(u, 'fullText', { value: stripReminder(ab.fullText || ''), enumerable: false });
      // "{2}{B}, Exile this card from your graveyard: … target creature" (CR 602.2, 601.2h): the
      // ability is used from the graveyard and the card is exiled as its cost, so it is never on
      // the battlefield to be a target.
      if (kind === 'activated' && /\bexile this (?:card|creature) from your graveyard\b/i.test(ab.costText || '')) u.excludeSource = true;
      // Likewise "{1}{R}, Discard this card: …" and "Reveal this card from your hand: …" (used from
      // the hand), and a trigger whose every event finds the card in the hand or gone from the
      // battlefield: "When you cycle this card", "When this creature dies", "When you cycle this
      // card and when this creature dies".
      if (kind === 'activated' && /\b(?:discard this|reveal this \w+ from your hand)\b/i.test(ab.costText || '')) u.excludeSource = true;
      if (kind === 'trigger' && offBattlefieldTrigger(ab.fullText)) u.excludeSource = true;
      if (plan.fireWith && cls.singular) oneTarget.push({ mi: plan.mode, text, phrase: cls.phrase, targetIndex: cls.targetIndex, excludeSource: cls.excludeSource || u.excludeSource, max: 1, fireWith: plan.fireWith });
      run(u, plan.fire);
    }
    oneTarget.forEach((a, i) => oneTarget.slice(i + 1).forEach(b => run({ kind, index: ab.index, label: `options ${a.mi + 1}+${b.mi + 1}`, text: a.text + ' + ' + b.text, findings: [], infos: [],
      phrase: a.phrase + ' / ' + b.phrase, modePair: [a, b], expectKind: 'modal' }, a.fireWith([a.mi, b.mi]))));
  };
  for (const t of triggers) {
    try { unitsFor('trigger', t, triggerPlans(perm.id, t)); }
    catch (e) { rec.errors.push(errInfo('trigger ' + t.index, e)); }
  }
  for (const a of activated) {
    try { unitsFor('activated', a, activatedPlans(perm.id, a)); }
    catch (e) { rec.errors.push(errInfo('activated ' + a.index, e)); }
  }
  /* --roundtrip: the card's own permanent, its equip / crew / saddle pseudo-permanents and its eminence abilities. */
  if (ROUNDTRIP) {
    try { roundTripOwn(card, faceIndex, rec, face); } catch (e) { rec.errors.push(errInfo('roundtrip own', e)); }
    quotedLater();
    return rec;
  }
  /* An Aura's attach picker, on a board of its own (the last thing done with this face). */
  try { auditAttach(card, faceIndex, rec, face); }
  catch (e) { rec.errors.push(errInfo('attach', e)); }
  /* An Equipment's equip lists, on a board of their own. */
  try { auditEquip(card, faceIndex, rec, face); }
  catch (e) { rec.errors.push(errInfo('equip', e)); }
  try { auditLegendRule(card, faceIndex, rec, face); }
  catch (e) { rec.errors.push(errInfo('legend rule', e)); }
  /* Crew and Saddle, on a board of their own. */
  try { auditCrew(card, faceIndex, rec, face); }
  catch (e) { rec.errors.push(errInfo('crew', e)); }
  /* Each quoted ability that names a target, from the permanent that gets it, on a board of its own. */
  quotedLater();
  return rec;
}

/* ═════════════════════════ Main ═════════════════════════ */
(function main() {
  const scripts = JSON.parse(readFile(_args[0]));
  for (const f of scripts) load(f);
  const catalog = JSON.parse(readFile('tests/type-catalog.json'));
  for (const k of Object.keys(catalog)) {
    TypeCatalog[k] = new Set([...(TypeCatalog[k] || []), ...catalog[k]]);
  }
  TypeCatalog.loaded = true;
  globalThis.prompt = () => { throw new Error('prompt() called headlessly'); };
  Battlefield._randomPick = (options) => options[0];
  globalThis.console = globalThis.console || {};
  for (const k of ['log', 'warn', 'error', 'info', 'debug']) console[k] = () => {};
  BOARD = JSON.parse(readFile(BOARD_PATH));

  print('@@KEYWORDS ' + JSON.stringify([...KEYWORD_SET]));
  const cards = JSON.parse(readFile(_args[1]));
  for (const card of cards) {
    const isRoom = (card.card_faces || []).some(f => (f.type_line || '').includes('Room'));
    const multi = card.card_faces && card.card_faces.length >= 2 && !isRoom &&
      (TRANSFORMABLE_LAYOUTS.has(card.layout) || _hasChooseableFaces(card) || _isTransformingToken(card) || card.layout === 'battle' || card.layout === 'flip');
    const nFaces = multi ? card.card_faces.length : 1;
    for (let fi = 0; fi < nFaces; fi++) {
      let rec;
      try { rec = auditFace(card, fi); }
      catch (e) { rec = { name: card.name, face: fi, layout: card.layout, typeLine: card.type_line || '', units: [], skipped: [], errors: [errInfo('audit', e)] }; }
      print('@@AUDIT ' + JSON.stringify(rec));
    }
  }
})();
