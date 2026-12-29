/* cards-parser.js — parseCardEffects (oracle text → effect objects).
   Post-processing helpers (_parseGrantedGlobalAbilities, _parseSimpleKeywordList,
   _finalizeEffects) live in cards-parser-post.js. */

/* Shared: does this sentence start with When/Whenever/At (i.e. is it a triggered
   ability)? Used in many places to skip triggered-ability sentences when scanning
   for static effects. */
const TRIGGERED_SENTENCE_RE = /^(?:when(?:ever)?|at)\b/i;
function _isTriggeredSentence(s) { return TRIGGERED_SENTENCE_RE.test(s); }

/* Shared: is position `offset` of `text` inside a double-quoted ability on its line? (An odd
   number of quote marks between the line's start and the offset.) A condition found there
   belongs to the quoted ability, not to the line that grants it. */
function _insideQuote(text, offset) {
  return (text.substring(text.lastIndexOf('\n', offset) + 1, offset).match(/"/g) || []).length % 2 === 1;
}

/* Shared: strip a leading "Until end of turn, " / "Until your next turn, " duration
   prefix from a filter or oracle fragment. Used where compound activated-ability text
   bleeds a leading duration clause into what should be a subject filter. */
const DURATION_PREFIX_RE = /^until\s+(?:end\s+of\s+turn|your\s+next\s+turn)\s*,\s*/i;
function stripDurationPrefix(s) { return s.replace(DURATION_PREFIX_RE, ''); }

/* Shared: the text from `from` through the full stop that follows `matchEnd`, or to the end of that
   line where there is none: a fired ability has lost its last one with "Activate only once each
   turn." (Graverobber Spider), a quoted one has none of its own. */
function _throughSentenceEnd(text, from, matchEnd) {
  const dot = text.indexOf('.', matchEnd);
  if (dot >= 0) return text.substring(from, dot + 1);
  const eol = text.indexOf('\n', matchEnd);
  return text.substring(from, eol < 0 ? text.length : eol);
}

/* Shared: whether a sentence-anchored match's optional "you control" group took those words from
   right after its subject (group 1), as in "Creatures you control are …". Never a test of the
   whole match: a lazy subject can start sentences earlier, and their "you control" is not this
   subject's ("… untap another target creature you control. Until end of turn, that creature has
   base power and toughness 4/4" — Taranika). */
function _youStrippedAfterSubject(m, words = 'control|own') {
  const after = m[0].slice(m[0].indexOf(m[1]) + m[1].length);
  return new RegExp(`^\\s+you (?:${words})\\b`, 'i').test(after);
}
/* What to write back after such a subject: the words that stood there. What you own someone else may control ("Commander creatures you own have …",
   "Gain control of all permanents you own"). */
const _yoursAsSaid = (text) => /\byou own\b/i.test(text) && !/\byou control\b/i.test(text) ? ' you own' : ' you control';

/* A card type that goes on to "card" is a card's, never the permanent's: "there is a land card in
   your graveyard" (Murasa Behemoth), "the top card of your library is an artifact or creature
   card" (Skill Borrower). The parsers of those zones read that card (CONDITION_PARSERS). */
const _THEN_CARD = '(?: (?!this\\b|that\\b)[\\w-]+){0,3} cards?\\b';
const _typeCondition = (words) => new RegExp(`\\b(?:${words})\\b(?!${_THEN_CARD})`);
const _UNSEEN_CARD_CONDITION_RE = new RegExp(
  `\\b(?:is an? (?:creature|artifact|enchantment|land|planeswalker)|isn'?t a creature|is not a creature)\\b${_THEN_CARD}`);
/* Table of simple "is X" / "isn't X" trait conditions. Iterated by _parseCondition so the
   13 sequential if-statements collapse to one loop. Order within the table preserves the
   source order (no patterns here overlap, but keeping the order makes intent clearer). */
/* A count the board cannot give, entered by hand on the row of the spell, ability or card: which
   cards a spell just milled ("for each creature card put into your graveyard this way" — Song of
   Blood), what happened earlier in the turn ("creatures that entered the battlefield under your
   control this turn" — Kinbinding; "cards you've drawn this turn" — Knowledge Is Power, Duelist
   of the Mind), the mana a spell was cast with or a player has ("colors of mana spent to cast
   this spell" — Roilmage's Trick; "unspent green mana you have" — Omnath, Locus of Mana), what
   was done as it entered ("Forests sacrificed as it entered" — Wood Elemental), the counters removed as a cost ("Remove any number of ki counters:
   For each counter removed, …" — Blademane Baku) and a die's results (Celebr-8000). ("Each time it has attacked this turn" — Moraug — differs per
   creature and is typed on each creature instead. Starlight Spectacular's "for each creature
   chosen before it" differs per creature too, and no one number can stand for it.) */
const _BY_HAND_COUNT_RE = /\bthis way$|\bthis turn$|\bspent to cast\b|\bunspent\b|\bas (?:it|this \w+) entered$|^counters? removed$|^results? of \d+$/i;
function _isByHandCount(t) {
  return _BY_HAND_COUNT_RE.test(String(t || '').trim()) && !/\bit has attacked this turn$/i.test(String(t || '').trim());
}

const SIMPLE_TRAIT_CONDITIONS = [{ re: /\bis legendary\b/, fn: s => s.supertypes.includes('Legendary') },
  { re: _typeCondition('is a creature'), fn: s => s.types.includes('Creature') },
  { re: _typeCondition('is an? artifact'), fn: s => s.types.includes('Artifact') },
  { re: _typeCondition('is an? enchantment'), fn: s => s.types.includes('Enchantment') },
  { re: _typeCondition('is a land'), fn: s => s.types.includes('Land') },
  { re: _typeCondition('is a planeswalker'), fn: s => s.types.includes('Planeswalker') },
  { re: _typeCondition("isn'?t a creature|is not a creature"), fn: s => !s.types.includes('Creature') },
  { re: /\bis monstrous\b/, fn: s => (s.traits || []).includes('Monstrous') },
  { re: /\bisn'?t monstrous\b|\bis not monstrous\b/, fn: s => !(s.traits || []).includes('Monstrous') },
  { re: /\bis renowned\b/, fn: s => (s.traits || []).includes('Renowned') },
  { re: /\bisn'?t renowned\b|\bis not renowned\b/, fn: s => !(s.traits || []).includes('Renowned') },
  { re: /\bis saddled\b/, fn: s => (s.traits || []).includes('Saddled') },
  { re: /\bisn'?t saddled\b|\bis not saddled\b/, fn: s => !(s.traits || []).includes('Saddled') },
  { re: /\bis crewed\b/, fn: s => (s.traits || []).includes('Crewed') },
  { re: /\bisn'?t crewed\b|\bis not crewed\b/, fn: s => !(s.traits || []).includes('Crewed') },
  // "If it's blocking, …" (Will of the All-Hunter): the Attacking / Blocking toggles.
  { re: /^it is attacking$/, fn: s => (s.traits || []).includes('Attacking') },
  { re: /^it (?:isn'?t|is not) attacking$/, fn: s => !(s.traits || []).includes('Attacking') },
  { re: /^it is blocking$/, fn: s => (s.traits || []).includes('Blocking') },
  { re: /^it (?:isn'?t|is not) blocking$/, fn: s => !(s.traits || []).includes('Blocking') },
  // "As long as this creature is untapped, …" (K-9, Mark I; Pristine Angel): the Tap toggle.
  { re: /^it is tapped$|^it (?:isn'?t|is not) untapped$/, fn: s => !!s.tapped || (s.traits || []).includes('Tapped') },
  { re: /^it is untapped$|^it (?:isn'?t|is not) tapped$/, fn: s => !s.tapped && !(s.traits || []).includes('Tapped') },
  // "As long as it's modified" (Obstinate Gargoyle, Skyward Spider; CR 700.9): a counter on it, or an Equipment or Aura attached, as the
  // "modified creatures" filter reads it. Was read as the subtype "Modified" by the "is a [subtype]" branch.
  { re: /^it is modified$/, fn: s => _stateIsModified(s) },
  { re: /^it (?:isn'?t|is not) modified$/, fn: s => !_stateIsModified(s) },
];
function _stateIsModified(s) {
  return Object.values(s.counters || {}).some(v => v > 0) || (s.traits || []).includes('Enchanted') || (s.traits || []).includes('Equipped');
}

/* Shared lookup tables hoisted to module scope (were duplicated inline in 5+ sections). */
const COLOR_NAMES = { white: 'W', blue: 'U', black: 'B', red: 'R', green: 'G' };
/* The colors chosen, as letters in the order white, blue, black, red, green: "Red", or "White, Red" where a card says "the color or colors of
   your choice" (Scuttlemutt, Quickchange). */
function _colorCodesOf(chosen) {
  const words = String(chosen || '').toLowerCase().split(/,\s*/);
  return Object.keys(COLOR_NAMES).filter(c => words.includes(c)).map(c => COLOR_NAMES[c]);
}
const WORD_TO_NUM = {
  zero: 0, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10,
  eleven: 11, twelve: 12, thirteen: 13, fourteen: 14, fifteen: 15,
  twenty: 20, thirty: 30, forty: 40,
};
const ROMAN_MAP = { I: 1, II: 2, III: 3, IV: 4, V: 5, VI: 6, VII: 7, VIII: 8, IX: 9, X: 10 };
/* Shared helpers used by _parseCondition's branch table below. */
function _wordThresh(w) { return WORD_TO_NUM[w.toLowerCase()] || parseInt(w) || 1; }
/* Game state of the source's controller: "you", "your turn" and "your life" belong to that player,
   never to the player whose tab is open. The source's state in allStates carries its controller
   after Layer 2; the permanent being modified stands in when the source has no state. */
function _gsOfController(srcId, state, allStates) {
  const src = (allStates && allStates.get(srcId)) || Battlefield.getPermById(srcId) || state;
  const pl = src && (Battlefield.players || []).find(p => p.id === src.controller);
  return pl && pl.gameState ? pl.gameState : (Battlefield.gameState || null);
}
/* Game states of the players a hand or life condition names: "an opponent has no cards in hand"
   (Guul Draz Specter) is any opponent of the source's controller, "a player" / "each player" any or every
   player; otherwise the source's controller. Returns { states, every } or null with no board. */
function _gsOfNamedPlayers(ct, srcId, state, allStates) {
  const m = ct.match(/\b(an?|each) (opponent|player) (?:has|have)\b/);
  if (!m) { const gs = _gsOfController(srcId, state, allStates); return gs ? { states: [gs], every: true } : null; }
  const src = (allStates && allStates.get(srcId)) || Battlefield.getPermById(srcId) || state;
  const you = src ? src.controller : Battlefield.activePlayerId;
  const players = (Battlefield.players || []).filter(pl => m[2] === 'player' || pl.id !== you);
  return { states: players.map(pl => pl.gameState || {}), every: m[1] === 'each' };
}
/* Whose counters a counter condition reads. "This enchantment has seven or more quest counters on
   it, creatures you control get +5/+5" (Beastmaster Ascension; Earthbender Ascension's fired
   "if this enchantment has four or more …") is the card's own, whatever permanent the effect
   reaches; for a fired ability that is the card it was fired from (selfId). Any other subject
   ("it", "enchanted creature") is the permanent being modified. `at` is where "has" stands in ct. */
function _counterHolder(ct, at, selfId) {
  if (!selfId || !/\bthis [\w-]+\s+$/.test(ct.slice(0, at))) return (s) => s;
  return (s, allStates) => (allStates && allStates.get(selfId)) || Battlefield.getPermById(selfId) || {};
}
/* A condition on the source controller's game state: `test(gs)`, or `dflt` while there is none. */
function _gsTest(srcId, test, dflt) {
  return (state, allStates) => { const gs = _gsOfController(srcId, state, allStates); return gs ? test(gs) : dflt; };
}
/* The source's state: "you" in a condition is the source's controller (CR 109.5), not the controller of the permanent the effect reaches
   ("Enchanted creature can't be blocked as long as you control a Gate" on an opponent's creature, Way of the Thief). In a quoted
   ability's own condition (`bearer`: 'Slivers have "This creature gets +1/+1 as long as you control a Swamp."', Sedge Sliver) the source
   is the permanent with the ability (CR 113.7), the one the effect reaches. */
function _srcState(srcId, state, allStates, bearer) {
  if (bearer) return state || {};
  return (allStates && allStates.get(srcId)) || Battlefield.getPermById(srcId) || state || {};
}
/* The states in `allStates` under the control of `state`'s controller (all of them while it has none). */
function _controlledBy(state, allStates) {
  return [...allStates.values()].filter(s => !state.controller || s.controller === state.controller);
}
function _anyOrEvery(named, test) {
  if (!named) return null;
  return named.every ? named.states.every(test) : named.states.some(test);
}

/* Branch table for _parseCondition. Each entry is (ct, srcId) => predicate | null.
   The dispatcher loops in order; the first non-null wins, mirroring the historical
   if-chain. Order matters — see inline "must precede / must come after" notes.
   `srcId` is the source permanent's id (used by exile + command-zone branches that
   need to look up the source's own state). Compound preprocessing ("X and Y",
   comma lists) and the opponent-controls precedence branch stay inline at the top
   of _parseCondition so the table is purely a sequence of independent rules. */
const CONDITION_PARSERS = [
  // "there are two or more unlocked doors among Rooms you control" (Rampaging Soulrager)
  (ct, srcId, selfId, bearer) => {
    const m = ct.match(/^there are (\w+) or more unlocked doors among rooms you control$/i);
    const n = m && _parseWordNumber(m[1]);
    if (!n) return null;
    return (state, allStates) => {
      const you = _srcState(srcId, state, allStates, bearer).controller;
      let open = 0;
      for (const [, s] of allStates || []) {
        if (s.room && s.controller === you && s.subtypes.includes('Room')) open += (s.roomLocked || []).filter(locked => !locked).length;
      }
      return open >= n;
    };
  },

  // --- Cards in exile (Death-Mask Duplicant, Urborg Scavengers, Rayami) ---
  // "a card exiled with this creature has flying", "an exiled creature card with a blood counter on it has flying" (_exiledCardWords).
  (ct, srcId, selfId) => {
    const m = ct.match(/^(.+) has ([a-z ]+)$/);
    const which = m && _exiledCardWords(m[1]);
    if (!which) return null;
    return () => _exiledCardsOf(which, selfId).some(card => _printedVariants(card, m[2]).length > 0);
  },

  // --- Odric, Lunarch Marshal: "an X you control has [ability]" ---
  // A keyword counts only when it appears as a standalone token in a keyword-list ability line, never inside the rules text of a
  // triggered/activated/static ability (Odric's own trigger lists every keyword in its tail; a naive substring scan would treat Odric
  // himself as having all 13 keywords).
  (ct, srcId, selfId, bearer) => {
    const m = ct.match(/^an?\s+(\w+(?:\s+\w+)?)\s+you\s+control\s+has\s+(.+)$/i);
    if (!m) return null;
    const typeInfo = normalizeTypeWord(m[1].toLowerCase());
    const abText = m[2].toLowerCase().trim();
    return (state, allStates) => {
      if (!allStates) return false;
      const myCtrl = _srcState(srcId, state, allStates, bearer).controller;
      for (const [, s] of allStates) {
        if (myCtrl && s.controller !== myCtrl) continue;
        if (typeInfo && typeInfo.check === 'type' && !s.types.includes(typeInfo.value)) continue;
        if (typeInfo && typeInfo.check === 'subtype' && !s.subtypes.includes(typeInfo.value)) continue;
        for (const a of (s.abilities || [])) {
          const lower = a.toLowerCase().trim();
          if (_isTriggeredSentence(lower)) continue;
          if (lower.includes(':')) continue;
          if (abText === 'landwalk') { if (/\b\w+walk\b/.test(lower)) return true; continue; }
          for (const t of lower.split(/[,;.]\s*/).map(x => x.trim()).filter(Boolean)) {
            if (t === abText || t.startsWith(abText + ' ')) return true;
          }
        }
      }
      return false;
    };
  },

  // --- A card in another zone ---
  // "the top card of your library is a creature card" (Mul Daya Channelers, Crown of Convergence), "… is black" (Vampire Nocturnus), "the
  // top card of your graveyard is a creature card" (Volrath's Shapeshifter): that card of the source's controller, false while there is
  // none. Must precede the colour check, which tests the permanent itself. Card types and colours only: a line whose condition is read
  // leaves the printed abilities, so a subtype (Conspicuous Snoop, whose effect has its own filter) is left unread.
  (ct, srcId) => {
    const m = ct.match(/^the top card of your (library|graveyard) is (?:(white|blue|black|red|green)|an? ([a-z]+(?: (?:or )?[a-z]+)*) card)$/);
    if (!m) return null;
    if (m[3] && !m[3].split(/ (?:or )?/).every(w => COLOR_NAMES[w] || _ZONE_CLAUSE_TYPE_WORDS[w])) return null;
    const zone = m[1], quality = m[2] || m[3];
    return (state, allStates) => {
      const you = ((allStates && allStates.get(srcId)) || Battlefield.getPermById(srcId) || state || {}).controller;
      return _zoneCardIs(zone === 'library' ? Battlefield.getLibraryTop(you) : Battlefield.getGraveyardTop(you), quality, zone);
    };
  },
  // "a card exiled with this creature is a creature card" (Duplicant): any of them.
  (ct, srcId, selfId) => {
    const m = ct.match(/^a card exiled with (?:this [a-z]+|it) is an? ([a-z]+(?: (?:or )?[a-z]+)*) card$/);
    if (!m) return null;
    return () => _getImprintedExileEntries(selfId).some(e => _zoneCardIs(e.card, m[1], 'exile'));
  },

  // --- Simple trait/type checks (legendary, creature, etc.) ---
  // Iterates the module-top SIMPLE_TRAIT_CONDITIONS table.
  (ct) => {
    for (const { re, fn } of SIMPLE_TRAIT_CONDITIONS) if (re.test(ct)) return fn;
    return null;
  },

  // --- Equipped / enchanted traits ---
  // "As long as you control enchanted creature, it gets +2/+2. Otherwise, it can't block." (Mishra's Domination): who controls the
  // permanent it is attached to, the source's controller being "you". Must precede the bare "is enchanted" check, which held for an
  // opponent's creature.
  (ct, srcId) => {
    const m = ct.match(/^you (don't |do not )?control (?:the )?(?:enchanted|equipped) (?:creature|permanent|artifact|land|planeswalker)$/);
    if (!m) return null;
    return (state, allStates) => {
      const src = (allStates && allStates.get(srcId)) || Battlefield.getPermById(srcId);
      if (!src || !state) return false;
      return (state.controller === src.controller) !== !!m[1];
    };
  },
  // "equipped or enchanted" — either satisfies. Must precede the individual checks.
  (ct) => /\b(?:equipped\b.*\bor\b.*enchanted|enchanted\b.*\bor\b.*equipped)\b/.test(ct)
    ? (s) => (s.traits || []).includes('Equipped') || (s.traits || []).includes('Enchanted')
    : null,
  // "equipped and enchanted" — both required.
  (ct) => /\bequipped\b.*\benchanted\b|\benchanted\b.*\bequipped\b/.test(ct)
    ? (s) => (s.traits || []).includes('Equipped') && (s.traits || []).includes('Enchanted')
    : null,
  // "is equipped" / "equipped creature". Must precede the "is a [subtype]" branch so "equipped" isn't mistaken for a subtype word.
  (ct) => (/\b(?:is\s+)?equipped\b/.test(ct) && !/enchanted/.test(ct)) ? (s) => (s.traits || []).includes('Equipped') : null,
  // "enchanted permanent is a creature/artifact/enchantment/land" — subject is the enchanted permanent's type. Must precede the bare "is
  // enchanted" check.
  (ct) => /\benchanted\b.*\bis a creature\b/.test(ct) ? (s) => s.types.includes('Creature') : null,
  (ct) => /\benchanted\b.*\bis an? artifact\b/.test(ct) ? (s) => s.types.includes('Artifact') : null,
  (ct) => /\benchanted\b.*\bis an? enchantment\b/.test(ct) ? (s) => s.types.includes('Enchantment') : null,
  (ct) => /\benchanted\b.*\bis a land\b/.test(ct) ? (s) => s.types.includes('Land') : null,
  // "it is white/blue/black/red/green" — must precede "is enchanted" so "enchanted creature is white" checks the color, not the Enchanted
  // trait.
  (ct) => {
    for (const [cName, cCode] of Object.entries(COLOR_NAMES)) {
      if (ct.includes(`is ${cName}`)) return (s) => s.colors.includes(cCode);
    }
    return null;
  },
  // "enchanted permanent is an Equipment" (Rune cycle) — the enchanted permanent's subtype. Must precede the bare "is enchanted" check,
  // which is true of anything wearing an Aura.
  (ct) => {
    const m = ct.match(/\benchanted\s+\w+\s+is\s+an?\s+(\w+)\s*$/);
    if (!m || COLOR_NAMES[m[1]] || CARD_TYPE_WORDS[m[1]]) return null;
    const subtype = singularizeCreatureType(m[1]);
    return (s) => s.subtypes.includes(subtype);
  },
  // "this creature's power is even" (Kianne, Corrupted Memory): the source's own power.
  (ct, srcId, selfId) => {
    const m = ct.match(/^this [\w-]+'s power is (even|odd)$/);
    return m ? (state, allStates) => {
      const self = (allStates && allStates.get(selfId)) || state;
      return !!self && (Math.abs(Number(self.power) || 0) % 2 === 1) === (m[1] === 'odd');
    } : null;
  },
  // "an artifact creature you control is attacking" (Sanwell, Avenger Ace), "you control a permanent of each color" (Spirit of Resistance).
  (ct, srcId, selfId, bearer) => {
    const attacker = ct.match(/^an? (.+) you control is attacking$/);
    const group = attacker && _countGroupReader(attacker[1]);
    if (!group && !/^you control a permanent of each color$/.test(ct)) return null;
    return (state, allStates) => {
      const you = _srcState(srcId, state, allStates, bearer).controller;
      const mine = [...(allStates || new Map()).values()].filter(s => s.controller === you && !s.isEmblem && !s.isZoneCard && !s.isSpell);
      if (!group) return ['W', 'U', 'B', 'R', 'G'].every(c => mine.some(s => (s.colors || []).includes(c)));
      return mine.some(s => (s.traits || []).includes('Attacking') && group.fn(s, allStates, you));
    };
  },
  // "is enchanted" / "enchanted creature". (Like the two above, must precede the "is a [subtype]" branch.)
  (ct) => (/\b(?:is\s+)?enchanted\b/.test(ct) && !/equipped/.test(ct)) ? (s) => (s.traits || []).includes('Enchanted') : null,
  // "it is a [subtype]" — falls through if word is a color or known type (handled above).
  (ct) => {
    const m = ct.match(/\bis (?:a |an )?(\w+)\s*$/);
    if (!m) return null;
    const word = m[1].toLowerCase();
    // ("an opponent is poisoned", Viridian Betrayers: the poison counters below.)
    if (COLOR_NAMES[word] || CARD_TYPE_WORDS[word] || word === 'poisoned') return null;
    const subtype = singularizeCreatureType(word);
    return (s) => s.subtypes.includes(subtype);
  },

  // --- Attachment conditions ---
  // "an Equipment named Groom's Finery is attached to a creature you control" (Bride's Gown).
  (ct, srcId) => {
    const m = ct.match(/^an equipment named (.+?) is attached to a creature you control$/i);
    if (!m) return null;
    const wanted = m[1].trim().toLowerCase();
    return (state, allStates) => {
      if (!allStates) return false;
      const you = (allStates.get(srcId) || state).controller;
      return Battlefield.permanents.some(p => {
        if (!p._isEquipEffect) return false;
        const eq = allStates.get(p._equipSourceId), on = allStates.get(p._equipTargetId);
        return !!eq && !!on && (eq.name || '').toLowerCase() === wanted && on.types.includes('Creature') && on.controller === you;
      });
    };
  },

  // --- Counter conditions ---
  // "a creature has a -1/-1 counter on it" (Tenacious Hunter): any permanent of that group, whoever controls it. Must precede the readers
  // below, which take the counters of one permanent.
  (ct, srcId, selfId, bearer) => {
    const m = ct.match(/^(an?|another) (.+?) has (an?|\w+ or (?:more|fewer)) (?:([\w+/ -]+?) )?counters? on it$/);
    if (!m || /\b(?:card|opponent|player)\b/.test(m[2])) return null;
    const group = _countGroupReader(m[2]), test = _amountTest(m[3]), kind = m[4];
    if (!group || !test) return null;
    return (state, allStates) => {
      if (!allStates) return false;
      const you = _srcState(srcId, state, allStates, bearer).controller;
      const ownId = bearer && state ? state.permId : selfId;
      for (const [id, s] of allStates) {
        if (s.isEmblem || s.isZoneCard || s.isSpell || (m[1] === 'another' && id === ownId)) continue;
        const counters = s.counters || {};
        if (!test(kind ? counters[kind] || 0 : Object.values(counters).reduce((n, v) => n + (v > 0 ? v : 0), 0))) continue;
        try { if (group.fn(s, allStates, you)) return true; } catch (e) { /* not of the group */ }
      }
      return false;
    };
  },
  // Each reads the counters of _counterHolder: the source for "this enchantment has …", else the permanent being modified. "has N or more
  // counters on it" — counters of any kind (Ezio, Brash Novice; Hero of Bretagard).
  (ct, srcId, selfId) => {
    const m = ct.match(/has\s+(\w+)\s+or\s+more\s+counters\b/);
    if (!m) return null;
    const threshold = _wordThresh(m[1]);
    const holder = _counterHolder(ct, m.index, selfId);
    return (s, allStates) => Object.values(holder(s, allStates).counters || {}).reduce((n, v) => n + (v > 0 ? v : 0), 0) >= threshold;
  },
  // "an opponent has three or more poison counters" (Corrupted — Zealot's Conviction, Bonepicker Skirge): the Poison counters of every
  // other player in Game State. Must precede the counters-on-this-permanent check below.
  (ct, srcId) => {
    // ("an opponent is poisoned", Viridian Betrayers: one or more, CR 122.1g.)
    const m = ct.match(/\b(an|each) opponent (?:has (\w+) or more poison counters?|is poisoned)\b/);
    if (!m) return null;
    const threshold = m[2] ? _wordThresh(m[2]) : 1;
    return (state, allStates) => {
      const you = ((allStates && allStates.get(srcId)) || state || {}).controller || Battlefield.activePlayerId;
      const opps = (Battlefield.players || []).filter(pl => pl.id !== you);
      const has = pl => ((pl.gameState && pl.gameState.poisonCounters) || 0) >= threshold;
      return opps.length > 0 && (m[1] === 'each' ? opps.every(has) : opps.some(has));
    };
  },
  // "has N or more [type] counters on it".
  (ct, srcId, selfId) => {
    const m = ct.match(/has\s+(\w+)\s+or\s+more\s+([\w+/-]+)\s+counter/);
    if (!m) return null;
    const threshold = _wordThresh(m[1]);
    const counterType = m[2];
    const holder = _counterHolder(ct, m.index, selfId);
    return (s, allStates) => { const h = holder(s, allStates); return ((h.counters && h.counters[counterType]) || 0) >= threshold; };
  },
  // "has N or fewer [type] counters on it" (Evolved Spinoderm).
  (ct, srcId, selfId) => {
    const m = ct.match(/has\s+(\w+)\s+or\s+fewer\s+([\w+/-]+)\s+counter/);
    if (!m) return null;
    const threshold = WORD_TO_NUM[m[1]] !== undefined ? WORD_TO_NUM[m[1]] : parseInt(m[1]);
    if (isNaN(threshold)) return null;
    const counterType = m[2];
    const holder = _counterHolder(ct, m.index, selfId);
    return (s, allStates) => { const h = holder(s, allStates); return ((h.counters && h.counters[counterType]) || 0) <= threshold; };
  },
  // "has a counter on it" — any counter type present.
  (ct, srcId, selfId) => {
    const at = ct.search(/\bhas\s+a\s+counter\b/);
    if (at < 0 || /has\s+a\s+[\w+/-]+\s+counter/.test(ct)) return null;
    const holder = _counterHolder(ct, at, selfId);
    return (s, allStates) => Object.values(holder(s, allStates).counters || {}).some(v => v > 0);
  },
  // "has a [type] counter on it" ("an ice counter" — Woolly Razorback).
  (ct, srcId, selfId) => {
    const m = ct.match(/has\s+an?\s+([\w+/-]+)\s+counter\b/);
    if (!m) return null;
    const counterType = m[1];
    const holder = _counterHolder(ct, m.index, selfId);
    return (s, allStates) => { const h = holder(s, allStates); return ((h.counters && h.counters[counterType]) || 0) > 0; };
  },

  // --- Optional additional cost of a spell (kicker, bargain, madness / mayhem cost) ---
  // "[additional cost paid]" / "[additional cost not paid]" — what _splitConditionalBranches writes for "If this spell was kicked, …" and
  // the sentence it replaces. Read from the spell's Kicked toggle (perm.additionalCostPaid). "[additional cost 2 paid]" is the second
  // toggle of a spell with two cast conditions (Cankerous Thirst: {B} spent, {G} spent).
  (ct, srcId) => {
    const m = ct.match(/^\[additional cost (\d+ )?(not )?paid\]$/);
    if (!m) return null;
    const field = 'additionalCostPaid' + (m[1] ? m[1].trim() : '');
    const wantPaid = !m[2];
    const asked = () => {
      const src = Battlefield.getPermById(srcId);
      return !!(src && src[field]) === wantPaid;
    };
    asked._toggle = true;
    return asked;
  },

  // "[6 is 6 or more]" / "[X is 4 or greater]" — what _splitConditionalBranches writes for a spell's "If X is 6 or more, …" (Dance of the
  // Manse). X is substituted before parsing, so this is simply true or false; with no value given for X it is false.
  (ct) => {
    const m = ct.match(/^\[(x|\d+) is (\d+) or (more|greater|less|fewer)\]$/i);
    if (!m) return null;
    const x = parseInt(m[1]), n = parseInt(m[2]);
    const holds = !isNaN(x) && (/^(?:more|greater)$/i.test(m[3]) ? x >= n : x <= n);
    return () => holds;
  },

  // --- Game-state conditions (the source controller's game state, _gsOfController) ---
  (ct, srcId) => /\b(?:it(?:'s| is)\s+your\s+turn|during\s+your\s+turn|on\s+your\s+turn)\b/.test(ct) ? _gsTest(srcId, gs => gs.isYourTurn, true)
    : null,
  (ct, srcId) => /\b(?:it(?:'s| is)\s+not\s+your\s+turn|not\s+your\s+turn|during\s+(?:an?\s+)?opponent'?s?\s+turn)\b/.test(ct)
    ? _gsTest(srcId, gs => !gs.isYourTurn, true)
    : null,
  // "you have the city's blessing" (Ascend): the City's Blessing toggle in Game State.
  (ct, srcId) => /\byou have the city's blessing\b/.test(ct) ? _gsTest(srcId, gs => !!gs.hasCityBlessing, false) : null,
  // "you have an enduring story" (Storied: Bifur, Melodic Rider), "you have max speed" (what "Max speed — …" is written as, below; CR
  // 702.179): the Enduring Story and Max Speed toggles in Game State.
  (ct, srcId) => /\byou have an enduring story\b/.test(ct) ? _gsTest(srcId, gs => !!gs.hasEnduringStory, false) : null,
  (ct, srcId) => /\byou have max speed\b/.test(ct) ? _gsTest(srcId, gs => !!gs.hasMaxSpeed, false) : null,
  // "there is no monarch" (Crown of Gondor, M'Baku): nobody's Monarch toggle is on.
  (ct) => /^there is no monarch$/.test(ct) ? () => !(Battlefield.players || []).some(pl => pl.gameState && pl.gameState.isMonarch) : null,
  // "you're the monarch" (Dawnglade Regent), "you're not the monarch": the Monarch toggle in Game State; "an opponent is the monarch": any
  // opponent's.
  (ct, srcId) => {
    const m = ct.match(/\b(?:you(?:'re| are)( not)?|(an opponent) is) the monarch\b/);
    if (!m) return null;
    return (state, allStates) => {
      if (m[2]) {
        const src = (allStates && allStates.get(srcId)) || Battlefield.getPermById(srcId) || state;
        const you = src ? src.controller : Battlefield.activePlayerId;
        return (Battlefield.players || []).some(pl => pl.id !== you && pl.gameState && pl.gameState.isMonarch);
      }
      const gs = _gsOfController(srcId, state, allStates);
      return !!(gs && gs.isMonarch) !== !!m[1];
    };
  },
  // "you have the initiative": the Have Initiative toggle in Game State.
  (ct, srcId) => /\byou have the initiative\b/.test(ct) ? _gsTest(srcId, gs => !!gs.hasInitiative, false) : null,
  (ct, srcId) => /\bno cards in hand\b/.test(ct)
    ? (state, allStates) => { const r = _anyOrEvery(_gsOfNamedPlayers(ct, srcId, state, allStates), gs => gs.handSize === 0); return r === null ? true : r; }
    : null,
  (ct, srcId) => {
    // ("you have one or fewer cards in hand": Neheb, the Worthy, Quantum Riddler.)
    const m = ct.match(/(\w+)\s+or\s+(more|fewer)\s+cards?\s+in\s+hand/);
    if (!m) return null;
    const threshold = _wordThresh(m[1]);
    const holds = m[2] === 'more' ? gs => gs.handSize >= threshold : gs => gs.handSize <= threshold;
    return (state, allStates) => { const r = _anyOrEvery(_gsOfNamedPlayers(ct, srcId, state, allStates), holds); return r === null ? true : r; };
  },

  // --- Life-total conditions ---
  // "you have N or more life" (Serra Ascendant).
  (ct, srcId) => {
    const m = ct.match(/you have (\w+)\s+or\s+more\s+life/);
    if (!m) return null;
    const threshold = _wordThresh(m[1]);
    return _gsTest(srcId, gs => gs.currentLife >= threshold, true);
  },
  // "you have N or less life" (fateful hour — Break of Day).
  (ct, srcId) => {
    const m = ct.match(/you have (\w+)\s+or\s+(?:less|fewer)\s+life/);
    if (!m) return null;
    const threshold = _wordThresh(m[1]);
    return _gsTest(srcId, gs => gs.currentLife <= threshold, false);
  },
  // "an opponent has 10 or less life" (Bloodghast, Ruthless Cullblade), "a player has 13 or less life", "each player has …": the life total
  // of any or every such player (_gsOfNamedPlayers). Must precede the generic "has [ability]" branch, which would read "10 or less life" as
  // an ability.
  (ct, srcId) => {
    const m = ct.match(/\b(?:an|a|each) (?:opponent|player) has (\w+)\s+or\s+(more|less|fewer)\s+life\b/);
    if (!m) return null;
    const threshold = _wordThresh(m[1]), atLeast = m[2] === 'more';
    return (state, allStates) => {
      const r = _anyOrEvery(_gsOfNamedPlayers(ct, srcId, state, allStates),
        gs => atLeast ? gs.currentLife >= threshold : gs.currentLife <= threshold);
      return r === null ? false : r;
    };
  },
  // "you have [at least] N life more than your starting life total" (Leyline of Hope).
  (ct, srcId) => {
    const m = ct.match(/you have (?:at least )?(\w+)\s+life\s+more\s+than\s+your\s+starting\s+life\s+total/);
    if (!m) return null;
    const threshold = _wordThresh(m[1]);
    return _gsTest(srcId, gs => (gs.currentLife - gs.startingLife) >= threshold, true);
  },
  // "your life total is [at least] N greater than your starting life total" (alternate phrasing).
  (ct, srcId) => {
    const m = ct.match(/your life total is (?:at least )?(\w+)\s+greater than your starting life total/);
    if (!m) return null;
    const threshold = _wordThresh(m[1]);
    return _gsTest(srcId, gs => (gs.currentLife - gs.startingLife) >= threshold, true);
  },
  // "your life total is greater than your starting life total" (Elenda, Saint of Dusk).
  (ct, srcId) => /your life total is greater than your starting life total/.test(ct) ? _gsTest(srcId, gs => gs.currentLife > gs.startingLife, true)
    : null,
  // "your life total is less than your starting life total".
  (ct, srcId) => /your life total is less than your starting life total/.test(ct) ? _gsTest(srcId, gs => gs.currentLife < gs.startingLife, true)
    : null,

  // "As long as this card is in your graveyard [and …]" (Anger): true only of the source a graveyard card's static ability has there
  // (Battlefield._syncGraveyardSources), never of the card on the battlefield. ("This card" has been read as "it" of the card by then.)
  (ct, srcId) => /^(?:it|this card) is in (?:your|a) graveyard$/.test(ct)
    ? () => { const src = Battlefield.getPermById(srcId); return !!(src && src.isGraveyardSource); }
    : null,

  // --- Graveyard / exile card-count conditions ---
  // Graveyards: _graveyardCondition (engine-compute.js) reads whose graveyard, which cards and how
  // many ("there are four or more card types among cards in your graveyard", "an opponent has eight or more cards in their graveyard", "a
  // graveyard has twenty or more cards in it"). "Your" is the controller of the source (the permanent, spell or fired ability with the
  // condition), not of the enchanted creature (Patriarch's Desire) or a fired ability's target; a spell or fired ability reads the
  // graveyards as they were when it was cast or fired.
  (ct, srcId) => {
    const gy = _graveyardCondition(ct);
    if (!gy) return null;
    return (state, allStates) => {
      const src = (allStates && allStates.get(srcId)) || Battlefield.getPermById(srcId) || state || {};
      return gy(src.controller, state, { sourceId: srcId });
    };
  },
  // "it has the same name as another creature you control or a creature card in your graveyard" (Liara of the Flaming Fist, Unexpected
  // Allies; Guardian Project's "doesn't have"): "it" is the permanent being changed, "you" the source's controller.
  (ct, srcId) => {
    // (A fired ability's "it" has been written "target creature" by then.)
    const m = ct.match(/^(?:it|target creature) (has|doesn't have) the same name as another creature you control or a creature card in your graveyard$/);
    if (!m) return null;
    return (state, allStates) => {
      if (!state) return false;
      const you = ((allStates && allStates.get(srcId)) || Battlefield.getPermById(srcId) || state).controller;
      const name = String(state.name || '').toLowerCase();
      // (Names are shared as CR 201.2a has it: _statesShareName, so Spy Kit's names count.)
      let n = 0;
      for (const [, s] of (allStates || [])) {
        if (s.controller === you && (s.types || []).includes('Creature') && _statesShareName(s, state)) n++;
      }
      // (Another: the permanent itself, a creature you control, is one of them.)
      const itself = state.controller === you && (state.types || []).includes('Creature') && state.name ? 1 : 0;
      let same = n > itself;
      if (!same && name) {
        const g = _countInGraveyards('creature cards named ' + name + ' in your graveyard', you, state, { sourceId: srcId });
        same = !!g;
      }
      if (!same && state.allNames) {
        // A card in the graveyard has its own name only: the permanent must have that name.
        const mine = (_graveyardsFor({ sourceId: srcId }).find(p => p.id === you) || {}).graveyard || [];
        same = mine.some(c => {
          const f = c && _zoneCardFront(c);
          return !!f && /\bCreature\b/.test(String(f.type_line || '')) && _stateHasName(state, f.name);
        });
      }
      return m[1] === 'has' ? same : !same;
    };
  },
  // "there are N or more [qualifier] cards in exile". "your" scopes to the source controller's cards; any other determiner counts every
  // player's.
  (ct, srcId) => {
    const m = ct.match(/there (?:are|is)\s+(\w+\s+or\s+more|an?)\s+(?:(.+?)\s+)?cards?\s+in\s+(your|a|an|all|each|their|every)?\s*exile\b/);
    if (!m) return null;
    const threshold = /^an?$/.test(m[1]) ? 1 : _wordThresh(m[1].split(/\s+/)[0]);
    const qualifier = (m[2] || '').trim();
    const yoursOnly = (m[3] || '').toLowerCase() === 'your';
    const either = qualifier.split(/\s+or\s+/i);
    const matches = (card, owner) => either.some(q => _zoneCardMatchesQualifier(_cardAsThere(card, owner, 'exile'), q));
    return (state, allStates) => {
      const ctrl = ((allStates && allStates.get(srcId)) || Battlefield.getPermById(srcId) || state || {}).controller;
      let count = 0;
      for (const e of (Battlefield.exile || [])) {
        if (yoursOnly && e.owner && e.owner !== ctrl) continue;
        if (matches(e.card || e, e.owner)) count++;
      }
      return count >= threshold;
    };
  },

  // "you own a card in exile that has an Adventure" (Howling Galefang), "you own three or more cards in exile": the count reader's words
  // (_countOwnedInExile); words it does not read are false.
  (ct, srcId, selfId, bearer) => {
    const m = ct.match(/^you own (an?|no|\w+ or (?:more|fewer)) ((?:[\w-]+ )*?)cards? in exile(?: that (?:has|have) (an adventure))?$/);
    const test = m && _amountTest(m[1]);
    if (!test) return null;
    const words = `${m[2]}cards you own in exile${m[3] ? ' that have ' + m[3] : ''}`;
    return (state, allStates) => {
      const n = _countOwnedInExile(words, _srcState(srcId, state, allStates, bearer).controller, state, { sourceId: srcId });
      return n !== null && test(n);
    };
  },

  // "a card discarded this way has flying" (Indominus Rex, Alpha): a card the board does not show, and never the permanent being changed.
  (ct) => /^an? (?:[\w-]+ )?card \w+ this way has\b/.test(ct) ? () => false : null,

  // A card of no zone read above: "it is a land card" of a card revealed or exiled as the ability resolves, "the top card of target
  // player's graveyard is a creature card" (Guiding Spirit). The board does not show it, and it is never the permanent being changed, so it
  // does not hold; what it gates is asked with a toggle where it changes the board (the Deceivers, Paroxysm). (Not null: an unread
  // condition is cut from the text and what it gated would always apply.) Must follow the graveyard count, which reads "there is a land
  // card in your graveyard".
  (ct) => _UNSEEN_CARD_CONDITION_RE.test(ct) ? () => false : null,

  // --- Commander / command zone ---
  // Eminence: "this card is in the command zone or on the battlefield" — true of a source that is on the battlefield, commander or not (The
  // Ur-Dragon), or is a commander; pseudo-perms (source not on battlefield) also satisfy.
  (ct, srcId) => /\b(?:this card|it) is in the command zone or on the battlefield\b/.test(ct) ? (_state, allStates) => {
        if (allStates) { const s = allStates.get(srcId); if (s) return !s.isZoneCard || s.isCommander || false; }
        return true;
      }
    : null,
  // Lieutenant: "you control your commander" — must precede the generic "your commander" check.
  // A commander the source's controller both owns and controls, on any tab (isCommander).
  (ct, srcId) => /\byou control your commander\b/.test(ct) ? (state, allStates) => {
        const src = (allStates && allStates.get(srcId)) || Battlefield.getPermById(srcId) || state;
        const you = src && src.controller;
        const all = allStates ? [...allStates.values()] : Battlefield.permanents.map(p => ({ ...p, isCommander: Battlefield.isCommander(p.id) }));
        return all.some(s => s.isCommander && s.owner === you && s.controller === you);
      }
    : null,
  // "If The Prismatic Piper is your commander, … is the chosen color" (Clara Oswald, Faceless One): its owner's commander, whoever controls
  // it now (isCommander reads the owner's command zone).
  (ct) => /\b(?:is\s+)?your\s+commander\b/.test(ct) ? (s) => s.isCommander || false : null,

  // --- "it has defender" (Manor Gargoyle), "that creature has toxic" (Porcelain Zealot; "target creature …" once fired): the keyword
  // abilities the permanent itself has, not text that names one. Any other subject or words are not read here.
  (ct) => {
    const m = ct.match(/^(?:it|(?:this|that|target) [\w-]+|the creature you control) has ([a-z ]+)$/);
    const kw = m && m[1];
    if (!kw || !(KEYWORD_SET.has(kw) || kw === 'protection')) return null;
    return (s) => _hasKeywordAbility(s.abilities, kw);
  },

  // --- Stickers (CR 123.4): "you control a stickered permanent" (Scared Stiff, Grabby Tabby),
  // "you control a creature with a name sticker on it". Must precede the "you control" catch-all, which would read "stickered" as a type.
  // ---
  (ct, srcId, selfId, bearer) => {
    const m = ct.match(/^you control (?:a|an|another) (?:(stickered) )?([a-z]+)(?: with (?:a|an) (?:(name|art|ability|power and toughness) )?sticker on it)?$/);
    if (!m || (!m[1] && !/ sticker on it$/.test(ct))) return null;
    const kind = { name: 'name', art: 'art', ability: 'ability', 'power and toughness': 'pt' }[m[3] || ''] || null;
    const t = m[2] === 'permanent' ? null : normalizeTypeWord(m[2]);
    if (m[2] !== 'permanent' && !(t && t.check === 'type')) return null;
    return (state, allStates) => {
      if (!allStates) return false;
      const you = _srcState(srcId, state, allStates, bearer).controller;
      for (const [, s] of allStates) {
        if (s.isEmblem || s.isZoneCard || s.isSpell) continue;
        if (you && s.controller !== you) continue;
        if (t && !s.types.includes(t.value)) continue;
        if ((s.stickers || []).some(k => !kind || k.kind === kind)) return true;
      }
      return false;
    };
  },
  // --- "you control X" variants (order: counter, count, color+type, planeswalker, catch-all) ---
  // "you control a permanent/creature with a [type] counter on it".
  (ct, srcId, selfId, bearer) => {
    const m = ct.match(/you control (?:a |an )?(\w+)\s+with\s+a\s+([\w+/]+)\s+counter/);
    if (!m) return null;
    const typeInfo = CARD_TYPE_WORDS[m[1].toLowerCase()];
    const counterType = m[2];
    return (state, allStates) => !allStates || _controlledBy(_srcState(srcId, state, allStates, bearer), allStates).some(s =>
      (!typeInfo || typeInfo.check === 'any' || (typeInfo.check === 'type' && s.types.includes(typeInfo.value))) &&
      s.counters && s.counters[counterType] && s.counters[counterType] > 0);
  },
  // "you control two or more Gates" (Gatebreaker Ram), "three or more legendary creatures" (Kolvori), "five or more modified creatures"
  // (Remnant of the Rising Star), "at least three other snow permanents" (Ice-Fang Coatl), "no untapped lands" (Fen Stalker, Scoria Cat),
  // "no other creatures" (Jeskai Infiltrator): how many of the group _countGroupReader reads (any card type's subtypes, states,
  // supertypes, colours) the source's controller controls; "other" leaves the card out. The count's word was read as a subtype by the
  // catch-all below ("two", "no", "at"), so these were never true. A group the reader does not read is left to the entries below.
  (ct, srcId, selfId, bearer) => {
    const m = ct.match(/^you control (no|(\w+) or (more|fewer|less)|at least (\w+)) (other )?(.+)$/);
    if (!m) return null;
    const g = _countGroupReader(m[6] + ' you control');
    if (!g) return null;
    const k = m[1] === 'no' ? 0 : _wordThresh(m[2] || m[4]);
    const atMost = m[1] === 'no' || /^(?:fewer|less)$/.test(m[3] || '');
    return (state, allStates) => {
      if (!allStates) return true;
      const src = _srcState(srcId, state, allStates, bearer);
      let n = 0;
      for (const [id, s] of allStates) {
        if (s.isEmblem || s.isZoneCard || s.isSpell || (m[5] && (bearer ? s === state : id === selfId))) continue;
        try { if (g.fn(s, allStates, src.controller)) n++; } catch (e) { /* not of the group */ }
      }
      return atMost ? n <= k : n >= k;
    };
  },
  // "you control N or more [type]" (Starfield of Nyx).
  (ct, srcId, selfId, bearer) => {
    const m = ct.match(/you control (\w+)\s+or\s+more\s+(\w+)/);
    if (!m) return null;
    const threshold = _wordThresh(m[1]);
    let typeInfo = normalizeTypeWord(m[2].toLowerCase());
    // "you control five or more Rats" (Ogre Chitterlord): a creature type counts creatures of it.
    if (!typeInfo) {
      const subtype = singularizeCreatureType(m[2]);
      if (!TypeCatalog.creatureTypes.has(subtype)) return null;
      typeInfo = { check: 'subtype', value: subtype };
    }
    return (state, allStates) => !allStates || _controlledBy(_srcState(srcId, state, allStates, bearer), allStates).filter(s => typeInfo.check === 'any' ||
      (typeInfo.check === 'type' && s.types.includes(typeInfo.value)) ||
      (typeInfo.check === 'subtype' && (s.subtypes || []).includes(typeInfo.value))).length >= threshold;
  },
  // "you control a [color] (or [color]) [type]" — color (+ optional type) on a permanent.
  (ct, srcId, selfId, bearer) => {
    const m = ct.match(/you control (?:a |an )?(\w+)(?:\s+or\s+(\w+))?(?:\s+(?:permanent|creature|artifact|enchantment|land|planeswalker))/);
    if (!m) return null;
    const colorNames = [m[1].toLowerCase()];
    if (m[2]) colorNames.push(m[2].toLowerCase());
    const colorCodes = colorNames.map(c => COLOR_NAMES[c]).filter(Boolean);
    if (colorCodes.length === 0) return null;
    const typeMatch = ct.match(/(?:white|blue|black|red|green)(?:\s+or\s+(?:white|blue|black|red|green))?\s+(\w+)$/);
    const typeRestriction = typeMatch ? CARD_TYPE_WORDS[typeMatch[1]] : null;
    return (state, allStates) => !allStates || _controlledBy(_srcState(srcId, state, allStates, bearer), allStates).some(s =>
      colorCodes.some(c => (s.colors || []).includes(c)) &&
      (!typeRestriction || typeRestriction.check === 'any' || (typeRestriction.check === 'type' && s.types.includes(typeRestriction.value))));
  },
  // "you control a [Name] planeswalker" — check for planeswalker with specific subtype.
  (ct, srcId, selfId, bearer) => {
    const m = ct.match(/you control (?:a |an )?(\w+)\s+planeswalker/);
    if (!m) return null;
    const pwSubtype = _knownTypeWord(m[1]) || m[1].charAt(0).toUpperCase() + m[1].slice(1).toLowerCase();
    return (state, allStates) => !allStates || _controlledBy(_srcState(srcId, state, allStates, bearer), allStates).some(s => s.types.includes('Planeswalker') && s.subtypes.includes(pwSubtype));
  },
  // "you control a [legendary] [color] [type/subtype]" — final catch-all for the "you control" pattern; handles single color, type, land
  // subtype, creature subtype, and a leading color adjective ("another black creature"). "another"/ "other" excludes the source itself by
  // requiring a qualifying permanent besides the source (the card a fired ability came from: selfId).
  (ct, srcId, selfId, bearer) => {
    const m = ct.match(/you control (?:a |an |another |other )?(?:legendary\s+)?(\w+)(?:\s+(\w+))?/);
    if (!m) return null;
    const word = m[1].toLowerCase();
    const word2 = m[2] ? m[2].toLowerCase() : null;
    const isLegendary = ct.includes('legendary');
    const isAnother = /\byou control (?:another|other)\b/.test(ct);

    // Build a per-state predicate from the captured word(s).
    let pred = null;
    // A first word that is no colour, card type or subtype ("you control a transformed permanent", Oculus Whelp) is read as a count's group
    // is (_countGroupReader: a closed vocabulary of states and qualities), not taken for a subtype nothing has.
    const groupText = (ct.match(/^you control (?:a|an|another) (.+)$/) || [])[1];
    if (groupText && !isLegendary && !COLOR_NAMES[word] && !normalizeTypeWord(word) && !LAND_SUBTYPE_WORDS[word] && !_knownTypeWord(word)) {
      const g = _countGroupReader(groupText + ' you control');
      if (g) {
        return (state, allStates) => {
          if (!allStates) return true;
          const you = _srcState(srcId, state, allStates, bearer).controller;
          const inGroup = (s) => { try { return !!g.fn(s, allStates, you); } catch (e) { return false; } };
          for (const [id, s] of allStates) {
            if (s.isEmblem || s.isZoneCard || s.isSpell || (isAnother && (bearer ? s === state : (id === srcId || id === selfId)))) continue;
            if (inGroup(s)) return true;
          }
          return false;
        };
      }
    }
    if (COLOR_NAMES[word]) {
      const cCode = COLOR_NAMES[word];
      const t2 = word2 ? normalizeTypeWord(word2) : null;
      const reqType = (t2 && t2.check === 'type') ? t2.value : null;
      pred = (s) => (s.colors || []).includes(cCode) && (!reqType || s.types.includes(reqType));
    } else {
      const typeInfo = normalizeTypeWord(word);
      if (typeInfo && typeInfo.check === 'type') {
        pred = (s) => s.types.includes(typeInfo.value) && (!isLegendary || s.supertypes.includes('Legendary'));
      } else {
        const landSubtype = LAND_SUBTYPE_WORDS[word];
        if (landSubtype) {
          pred = (s) => s.subtypes.includes(landSubtype);
        } else {
          const subtype = singularizeCreatureType(word);
          pred = (s) => s.subtypes.includes(subtype);
        }
      }
    }

    // "another" requires a qualifying permanent besides the source (Winter's Rest counted itself).
    return (state, allStates) => {
      if (!allStates) return true;
      const you = _srcState(srcId, state, allStates, bearer).controller;
      for (const [id, s] of allStates) {
        if ((you && s.controller !== you) || (isAnother && (bearer ? s === state : (id === srcId || id === selfId)))) continue;
        if (pred(s)) return true;
      }
      return false;
    };
  },
];

/* Rewrite "get +X/+X, where X is the number of [DESC]" → "get +1/+1 for each [DESC]".
   Called on oracle text before the main parsing loop to feed the existing for-each pipeline.
   Returns the transformed text and also a boolean indicating whether any trackable
   "where X is…" clause covered ALL remaining \bX\b occurrences (used to suppress the
   add-time X prompt in cards-battlefield.js). */
/* "where X is your devotion to green", "power is equal to your devotion to green": the number of mana symbols of it, a count like any other
   (_computeForEachCount). */
function _writeDevotionCounts(text) {
  return text.replace(/\b(X is|(?:power|toughness) is equal to) (your devotion to (?:white|blue|black|red|green)\b)/gi, '$1 the number of mana symbols in $2');
}
function _normalizeWhereXIs(text) {
  text = _writeDevotionCounts(text);
  // "where X is 3 plus the number of cards named Muscle Burst in all graveyards": the count with that many more, ", plus 3" after it (the
  // boost parser keeps it as forEachOffset).
  text = text.replace(/([+-])(X|0)\/([+-])(X|0)((?:\s+until\s+[^,;]+)?),?\s+where\s+X\s+is\s+(\w+)\s+plus\s+the\s+number\s+of\s+([^.;\n]+)/gi,
    (m, s1, a, s2, b, dur, n, desc, offset, whole) => {
      const k = /^\d+$/.test(n) ? parseInt(n, 10) : WORD_TO_NUM[n.toLowerCase()];
      if (k === undefined || (!/x/i.test(a) && !/x/i.test(b))) return m;
      if (_insideQuote(whole, offset)) return m;
      return `${s1}${/x/i.test(a) ? 1 : 0}/${s2}${/x/i.test(b) ? 1 : 0}${dur} for each ${desc.trim().replace(/\.$/, '')}, plus ${k}`;
    }
  );
  // "creatures you control have base power and toughness X/X, where X is the number of …" (Candlekeep Inspiration): the count, as "… each
  // equal to the number of …" reads.
  text = text.replace(/\bhave base power and toughness X\/X,?\s+where\s+X\s+is\s+the\s+number\s+of\s+([^.;\n]+)/gi,
    (m, desc) => `have base power and toughness each equal to the number of ${desc.trim()}`
  );
  // "where X is the greatest power among creature cards in your graveyard" (Carrion Grub, Coram, Wick's Patrol's mana value): a number read
  // off a graveyard, as a count is.
  text = text.replace(
    /([+-])(X|0)\/([+-])(X|0)((?:\s+until\s+[^,;]+)?),?\s+where\s+X\s+is\s+(the\s+greatest\s+(?:power|toughness|mana\s+value)\s+among\s+[^.;\n]*?\bgraveyards?)(?=[.;\n]|$)/gi,
    (m, s1, a, s2, b, dur, desc, offset, whole) => {
      if (!/x/i.test(a) && !/x/i.test(b)) return m;
      if (_insideQuote(whole, offset)) return m;
      return `${s1}${/x/i.test(a) ? 1 : 0}/${s2}${/x/i.test(b) ? 1 : 0}${dur} for each ${desc.trim().replace(/^the\s+/i, '')}`;
    }
  );
  // "gets +X/+X and gains trample until end of turn, where X is …" (The Weatherseed Treaty, Overwhelming Victory's order turned round): the
  // amount goes to the boost it is said of.
  text = text.replace(/([+-](?:X|0)\/[+-](?:X|0))((?:\s+until\s+end\s+of\s+turn)?)((?:,?\s+and|,)\s+(?:gains?|ha(?:s|ve))\s+(?:[a-z]+(?:,|\s)\s*(?:and\s+)?)*?[a-z]+)((?:\s+until\s+end\s+of\s+turn)?),\s+(where\s+X\s+is\s+(?:[^.,;"\n]|,\s+rounded\b)+)/gi,
    (m, pt, dur, grant, dur2, where, offset, whole) => !/X/i.test(pt) || _insideQuote(whole, offset) ? m : `${pt}${dur || dur2}, ${where}${grant.replace(/^,?\s+and/, ', and')}${dur2 || dur}`);
  // "+X/+Y, where X is half the number of Forests you control, rounded down, and Y is half …, rounded up" (Aspect of Wolf): one boost for each.
  text = text.replace(/^([^\n."]+? gets?) \+X\/\+Y, where X is ([^\n."]+?), and Y is ([^\n."]+?)\.?$/gim,
    (m, who, x, y) => (_isAmount(x) && _isAmount(y) ? `${who} +X/+0, where X is ${x}. ${who} +0/+X, where X is ${y}.` : m));
  // "-X/-Y. If that creature is attacking, X is the number of snow lands defending player controls. Otherwise, X is the number of snow lands
  // its controller controls. Y is equal to X or to enchanted creature's toughness minus 1, whichever is smaller." (Snowblind): one count of
  // one player's lands; what is left of the toughness is said on the effect (_finalizeEffects).
  text = text.replace(/^(enchanted creature gets) -X\/-Y\. If that creature is attacking, X is the number of ([a-z ]+?)s defending player controls\. Otherwise, X is the number of \2s its controller controls\. Y is equal to X or to enchanted creature's toughness minus 1, whichever is smaller\.?$/gim,
    '$1 -1/-1 for each $2 the player it attacks or its controller controls.');
  // "Except for creatures named Akron Legionnaire and artifact creatures, creatures you control can't attack."
  text = text.replace(/^Except for creatures named ([^\n",]+?) and (\w+) creatures, creatures you control (can't [^\n.]+)\.?$/gim, 'Non$2 creatures you control not named $1 $3.');
  // Any other amount the board gives (_computeAmount): "the greatest power among creatures you control" (Overwhelming Stampede), "your life
  // total" (Death's Shadow), "twice the number of Gates you control", "its mana value" (Kry Shield); not "its power" and "this creature's
  // power" (charBoostRegex). In a quote only for "This creature gets …", which its bearer's state is read for.
  text = text.replace(
    /([+-])(X|0)\/([+-])(X|0)((?:\s+until\s+[^,;.]+?)?),?\s+where\s+X\s+is\s+((?:[^.,;"\n]|,\s+rounded\b)+)/gi,
    (m, s1, a, s2, b, dur, desc, offset, whole) => {
      if ((!/x/i.test(a) && !/x/i.test(b)) || /^(?:the\s+number\s+of\s|(?:its|that\s+creature['\u2019]s|this\s+\w+['\u2019]s)\s+(?:power|toughness)\b|the\s+(?:exiled|imprinted)\s+card['\u2019]s\s+mana\s+value)/i.test(desc)) return m;
      if (_insideQuote(whole, offset) || !_isAmount(desc)) return m;
      return `${s1}${/x/i.test(a) ? 1 : 0}/${s2}${/x/i.test(b) ? 1 : 0}${dur} for each ${desc.trim().replace(/,/g, '').replace(/^the\s+/i, '')}`;
    }
  );
  // "+X/+1, where X is the number of artifacts you control" (Cranial Ram): the other half is fixed.
  text = text.replace(
    /([+-])(X|\d+)\/([+-])(X|\d+)((?:\s+until\s+[^,;.]+?)?),?\s+where\s+X\s+is\s+((?:[^.,;"\n]|,\s+rounded\b)+)/gi,
    (m, s1, a, s2, b, dur, desc, offset, whole) => {
      const xa = /x/i.test(a), xb = /x/i.test(b);
      if (xa === xb || +(xa ? b : a) === 0 || _insideQuote(whole, offset)) return m;
      const count = desc.trim().replace(/,/g, '').replace(/^the\s+/i, '');
      if (!/^number of /i.test(count) && !_isAmount(count)) return m;
      return `${s1}${xa ? 1 : 0}/${s2}${xb ? 1 : 0}${dur} for each ${count.replace(/^number of /i, '')}, plus ${xa ? `+0/${s2}${b}` : `${s1}${a}/+0`}`;
    }
  );
  // "base power and toughness X/X, where X is your life total" (Aettir and Priwen).
  text = text.replace(/\b(ha(?:s|ve) base power and toughness) X\/X,?\s+where\s+X\s+is\s+((?:[^.,;"\n]|,\s+rounded\b)+)/gi,
    (m, verb, desc, offset, whole) => (_insideQuote(whole, offset) || !_isAmount(desc)) ? m : `${verb} each equal to ${desc.trim()}`);
  // "+X/+X[, until end of turn], where X is the number of [DESC]" → "+1/+1 for each [DESC]"
  text = text.replace(/\+X\/\+X(?:\s+until\s+[^,;]+)?,?\s+where\s+X\s+is\s+the\s+number\s+of\s+([^.;\n]+)/gi,
    (m, desc) => `+1/+1 for each ${desc.trim().replace(/\.$/, '')}`
  );
  // Every other sign / dimension mix: "-X/-X", "+X/+0", "-0/-X", "+X/-X" (Olivia's Wrath, Downhill Charge, Fear of Death, Charix). The
  // non-X dimension must be 0 — a fixed nonzero half ("+X/+2") cannot be expressed as a per-unit boost.
  text = text.replace(/([+-])(X|0)\/([+-])(X|0)(?:\s+until\s+[^,;]+)?,?\s+where\s+X\s+is\s+the\s+number\s+of\s+([^.;\n]+)/gi,
    (m, s1, a, s2, b, desc, offset, whole) => {
      if (!/x/i.test(a) && !/x/i.test(b)) return m;
      // Leave quoted abilities as printed: that text is what the recipient is shown as having.
      if (_insideQuote(whole, offset)) return m;
      return `${s1}${/x/i.test(a) ? 1 : 0}/${s2}${/x/i.test(b) ? 1 : 0} for each ${desc.trim().replace(/\.$/, '')}`;
    }
  );
  return text;
}

/* Returns true if every \bX\b occurrence in oracleText is covered by a "where X is …"
   clause that _computeForEachCount can auto-resolve, OR by "where X is this creature's
   power/toughness/mana value".  Used to decide whether to skip the add-time X prompt. */
function _allXAreAutoComputable(oracleText) {
  if (!/\bX\b/.test(oracleText)) return false; // no X at all
  let text = _normalizeWhereXIs(oracleText);
  // A quoted granted 'This creature gets +X/+0, where X is the number of [DESC]' (Criminal Past) is left as printed by _normalizeWhereXIs;
  // _parseGrantedGlobalAbilities counts it per carrier.
  text = text.replace(/"this (?:creature|permanent|token) gets [+-](?:X|0)\/[+-](?:X|0),? where X is (?:\w+ plus )?the number of [^.";\n]+/gi, '"'
  );
  // Strip "+X/+X[/+0] [until …,] where X is [its|this creature's] power/toughness" boosts whose magnitude is a P/T characteristic (Berserk:
  // +X/+0, X = its power; Ashroot Animist: +X/+X). Removes both the "+X" and the "where X is …" clause so no \bX\b survives the prompt
  // check.
  text = text.replace(
    /[+-]X\/[+-](?:X|0)(?:\s+until\s+[^,.;\n]+)?,?\s+where\s+X\s+is\s+(?:its|that\s+creature['’]s|this\s+(?:creature|permanent|card)['’]?s?)\s+(?:power|toughness)/gi, ''
  );
  // Strip "…base power and toughness … become X/X until end of turn, where X is this creature's power" (Unruly Krasis): the number is read
  // off the creature when the ability is fired.
  text = text.replace(/\bX\/X(?=[^.\n]*\bwhere\s+X\s+is\s+this\s+(?:creature|permanent|card)'?s?\s+(?:power|toughness)\b)/gi, '');
  // Strip "put X +N/+N counters on TARGET, where X is this creature's power/toughness/mana value"
  text = text.replace(
    /put\s+X\s+[^\n.;]+?where\s+X\s+is\s+(?:this\s+(?:creature|permanent|card)'?s?\s+)?(?:power|toughness|mana\s+value)[^\n.;]*/gi, ''
  );
  // Strip remaining "where X is this creature's power/toughness/mana value" phrases
  text = text.replace(/,?\s*where\s+X\s+is\s+(?:this\s+(?:creature|permanent|card)'?s?\s+)?(?:power|toughness|mana\s+value)/gi, ''
  );
  // "Up to X target creatures you control …, where X is the number of Bobbleheads you control as you activate this ability" (Agility Bobblehead).
  text = text.replace(/[^\n]*\bwhere X is [^.;\n]*\bas you activate this ability\b[^\n]*/gi, '');
  // "… up to X target creatures each gain intimidate and haste until end of turn, where X is your devotion to black" (Mogis's Marauder):
  // counted as the ability is fired; and an X nothing on the board uses is not asked for either (Sanguimancy, Thassa's Oracle).
  text = text.replace(/[^\n]*\bwhere\s+X\s+is\s+the number of mana symbols in your devotion to [^\n]*/gi, '');
  // Strip "+4/-X until end of turn, where X is its toughness minus 1" (Blood Lust): read off the target as the spell resolves.
  text = text.replace(/[+-]\d+\/-X(?:\s+until\s+[^,.;\n]+)?,?\s+where\s+X\s+is\s+its\s+toughness\s+minus\s+\d+/gi, '');
  // ("Has annihilator X, where X is …": counted as it is given, xCount.)
  text = text.replace(/\b(?:has|have|gains?) (?:[a-z ,]+ and )?[a-z]+ \{?X\}?, where X is [^.\n]+/gi, '');
  // (And the boost by its mana value, exiledMVRegex: Idris, Soul of the TARDIS.)
  text = text.replace(/[+-]X\/[+-](?:X|0),?\s*where\s+X\s+is\s+the\s+(?:exiled|imprinted)\s+card['’]s\s+mana\s+value/gi, '');
  // Strip "where X is the exiled (creature) card's power/toughness/mana value, and Y is …" — Phyrexian Ingester pattern
  text = text.replace(
    /,?\s*where\s+X\s+is\s+the\s+(?:exiled|imprinted)\s+(?:creature\s+)?card['’]?s?\s+(?:power|toughness|mana\s+value)(?:[^.\n]*?\bY\s+is[^.\n]*)?/gi, ''
  );
  return !/\bX\b/.test(text) && !/\bY\b/.test(text);
}

function parseCardEffects(permanent, card, opts = {}) {
  // An emblem's abilities are the emblem's (CR 114): out of the text of the spell or fired ability that gives it, which keeps a marker (below).
  const _emblems = (permanent.isSpell || permanent.isTriggeredAbility || permanent.isActivatedAbility) && /\bemblem with\b/i.test(card.oracle_text || '') ? _takeOutEmblems(card.oracle_text) : null;
  if (_emblems) card = { ...card, oracle_text: _emblems.text };
  const name = card.name.toLowerCase();
  const effects = [];
  // "Gain control of …": you, who cast the spell or controls the ability (CR 109.5), whoever owns the card.
  const _newController = permanent.controller || permanent.owner || 'player_0';
  // Detect if source is an Equipment - its targeted effects only apply to creatures
  const isEquipmentSource = permanent.printedSubtypes && permanent.printedSubtypes.includes('Equipment');

  // Track which oracle text lines were handled by KNOWN_ABILITY_EFFECTS so the generic parser can skip them when assigning
  // _conditionalAbilityIndices.
  const _knownHandledLines = new Set();

  // An Aura's "Enchant …" line limits what its targeted effects may be attached to.
  const _markTargeted = (key, val) => { for (const eff of effects) if (eff.scope === 'targeted' && !eff.selfTarget) eff[key] = val; };
  const _markEnchantControl = (enchantTarget) => {
    // "Enchant [type] an opponent controls" / "… you control": only that player's permanents.
    if (/\bopponent(?:'?s?)?\s+controls?\b/i.test(enchantTarget)) { permanent._opponentControlRequired = true; _markTargeted('opponentControlRequired', true); }
    if (/\byou\s+controls?\b/i.test(enchantTarget)) { permanent._youControlRequired = true; _markTargeted('youControlRequired', true); }
  };

  // Check known ability database first (skip during re-parse after text change). Instead of matching by card name, we normalize each
  // ability line and check if it matches a known ability pattern. This way any card that gains a known ability (via copy, text exchange,
  // etc.) automatically gets the correct effects.
  if (!opts.skipKnown) {
    const isTokenCard = permanent.isToken || false;
    const _knownNormalized = _replaceProperNounSelfRef(card.name, _stripReminderText(card.oracle_text || ''), isTokenCard, _hasShortName(card, permanent, permanent.scryfallData));
    const _knownLines = _knownNormalized.split('\n').map(l => l.trim()).filter(Boolean);
    let _anyKnownMatch = false;
    const _handledLines = new Set();
    for (let li = 0; li < _knownLines.length; li++) {
      // (A mode's line, "• Change the text of target spell or permanent by …" — Spectral Shift, is looked up without its bullet; the modal
      // pass below gives its effects their mode.)
      let lineKey = _knownLines[li].toLowerCase();
      if (!KNOWN_ABILITY_EFFECTS[lineKey] && /^\u2022\s*/.test(lineKey)) lineKey = lineKey.replace(/^\u2022\s*/, '');
      if (!KNOWN_ABILITY_EFFECTS[lineKey]) continue;
      _anyKnownMatch = true;
      _handledLines.add(li);
      _knownHandledLines.add(li);
      for (const template of KNOWN_ABILITY_EFFECTS[lineKey]) {
        // Deep-clone params so each card instance has independent state (Fix 9)
        const clonedParams = JSON.parse(JSON.stringify(template.params || {}));
        // Restore non-serializable fields (functions) from the original
        if (template.params.restriction) clonedParams.restriction = template.params.restriction;
        if (template.params.compute) clonedParams.compute = template.params.compute;
        if (template.params.targetRestriction) clonedParams.targetRestriction = template.params.targetRestriction;
        const eff = {
          ...template,
          params: clonedParams,
          id: `${permanent.id}_eff_${effects.length}`,
          sourceId: permanent.id,
          sourceName: card.name,
          timestamp: permanent.timestamp,
          appliesTo: template.appliesTo || null,
        };
        // For CONTROL effects, set newController to the permanent's controller
        if (eff.type === EFFECT_TYPE.CONTROL && eff.params.newController === null) eff.params.newController = _newController;
        effects.push(eff);
      }
    }
    if (_anyKnownMatch && _handledLines.size === _knownLines.length) {
      // All ability lines matched known patterns — return early (no generic parsing needed) Also parse aura restriction from oracle text
      // for known ability auras
      const oracleForAura = card.oracle_text || '';
      const enchantKnownMatch = oracleForAura.match(/^Enchant\s+(.+?)(?:\n|$)/im);
      if (enchantKnownMatch) {
        const enchantTarget = enchantKnownMatch[1].trim();
        const _isPlayerOnly = /\b(?:player|opponent)\b/i.test(enchantTarget) &&
          !/\b(creature|artifact|planeswalker|enchantment|land|permanent)\b/i.test(enchantTarget);
        if (_isPlayerOnly) permanent._isEnchantPlayer = true;
        if (_isPlayerOnly && /^opponent$/i.test(enchantTarget)) permanent._enchantOpponentOnly = true;
        const auraRestriction = buildAuraRestriction(enchantTarget);
        if (auraRestriction) {
          _markTargeted('auraRestriction', auraRestriction);
          permanent._auraRestriction = auraRestriction;
          permanent._auraTargetRestriction = buildEnchantTargetRestriction(enchantTarget);
          if (ENCHANT_OTHER_AURA_RE.test(enchantTarget)) permanent._enchantNeedsOtherAura = true;
        }
        _markEnchantControl(enchantTarget);
      }
      const known = _finalizeEffects(effects, isEquipmentSource, permanent, card.oracle_text);
      _tellLines(known, permanent, card.oracle_text);
      return known;
    }
    // If some lines matched but not all, the matched effects are kept and generic parsing will handle the remaining lines below.
  }

  // Generic oracle text parsing Apply name replacement so self-references like "CardName has X" become "this card has X"
  const isTokenCard = permanent.isToken || false;
  let oracleRaw = _replaceProperNounSelfRef(card.name, _stripReminderText(card.oracle_text || ''), isTokenCard, _hasShortName(card, permanent, permanent.scryfallData));
  // (There are no teams on this board: your team is you — Sylvia Brightspear, Dwarven Lightsmith.)
  oracleRaw = oracleRaw.replace(/\byour team controls\b/gi, 'you control');
  // "Your Ring-bearer is legendary and can't be blocked by …" (The Ring): a group of one, or of none.
  oracleRaw = oracleRaw.replace(/^your ring-bearer is legendary and can't\b/gim, "Ring-bearing permanents you control are legendary and can't");

  // "Defending player faces a villainous choice — That player sacrifices a creature …, or you gain control of a creature of your choice that
  // player controls until end of turn. If you gain control of a creature this way, tap it, and it's attacking" (Midnight Crusader Shuttle):
  // the creature gained is picked, or none is.
  oracleRaw = oracleRaw.replace(/\bdefending player faces a villainous choice \u2014 [^.\n]*?, or you gain control of an? (\w+) of your choice that player controls( until [^.\n]+)?\.(?: If you gain control of an? \1 this way, [^.\n]*\.)?/i, (_, noun, until) => {
    if (permanent.abilitySourceId) permanent._nonTargetingSelection = true;
    return `gain control of up to one target ${noun} defending player controls${until || ''}.`;
  });

  // The result rows of a permanent's d20 table ("10—19 | It gets +1/+0 and gains deathtouch until end of turn" — Lightfoot Rogue) belong to
  // the ability that rolls; they are parsed when it is fired with a result (see _d20Rows). Read as static text they gave every creature
  // deathtouch, and Delina, Wild Mage made everything nonlegendary. (The lines stay, emptied.)
  // (A Saga's chapter: "I — Assimilate target nonartifact creature an opponent controls", The Best of Both Worlds.)
  if (/^[IVX, ]+ \u2014 Assimilate target (?![^.\n]*\bcard\b)/m.test(oracleRaw)) oracleRaw = _nameTheCardPut(oracleRaw, permanent, '', card._withReminders || card.oracle_text);
  if (!/\b(?:instant|sorcery)\b/i.test(card.type_line || '')) oracleRaw = oracleRaw.split('\n').map(l => _D20_ROW_RE.test(l) ? '' : l).join('\n');
  if (permanent.isSpell) oracleRaw = _dropGrantsElsewhere(oracleRaw, '');
  // "Enter as a copy of a … card …. If you do, it gains haste until end of turn" (The Fourteenth Doctor): only while it is the copy, and nothing a copy of it has.
  // (On a line of its own, after the printed ones.)
  // "As this creature enters or is turned face up, you may choose another creature on the battlefield. If you do, until this creature is turned
  // face down, it becomes a copy of that creature, except it has "…"" (Vesuvan Shapeshifter): the card's own copy, not one of the creature chosen.
  oracleRaw = oracleRaw.replace(/^As this creature enters or is turned face up, you may choose (another creature on the battlefield)\. If you do, until this creature is turned face down, it becomes a copy of that creature(?=, except)/im,
    'You may have this creature enter as a copy of $1');
  oracleRaw = oracleRaw.replace(/^(.*\benter as a copy of [^.\n"]*\.) If you do, it gains ([a-z ,]+?) until end of turn\.([^]*)$/im, '$1$3\nThis card has $2 as long as this card is a copy.');
  // An Attraction's "Visit — …" is a triggered ability (Kiddie Coaster gave its +1/+0 to every creature you control unfired), and its
  // "Prize — …" part of that one (CR 702.159).
  if (!permanent.isSpell && !permanent.isManualEffect) {
    oracleRaw = oracleRaw.split('\n').map(l => _readAsTrigger(l.replace(/^\s*Prize\s*\u2014\s*/i, 'When you claim the prize, '))).join('\n');
  }

  // "Enchant player" / "Enchant opponent" cards: "enchanted player controls" is read as "you control" and "enchanted player" as "you"; the
  // engine then reads "you" as the player the Aura is attached to (_enchantedPlayerScoped), and nobody until one is picked. "Enchant
  // opponent" (Tenuous Truce, Psychic Possession) can be attached to an opponent only (_enchantOpponentOnly).
  const _enchantPlayerM = oracleRaw.match(/^enchant (player|opponent)\s*$/im);
  if (_enchantPlayerM) {
    if (permanent) {
      permanent._isEnchantPlayer = true;
      if (/^opponent$/i.test(_enchantPlayerM[1])) permanent._enchantOpponentOnly = true;
    }
    oracleRaw = oracleRaw.replace(/\benchanted (?:player|opponent)(?:'s)?\s+controls?\b/gi, 'you control');
    oracleRaw = oracleRaw.replace(/\benchanted (?:player|opponent)\b/gi, 'you');
  }

  // "Sacrifice a creature. When you do, all creatures get -X/-X …" (Tip the Scales): in a spell the reflexive trigger is simply the next
  // thing that happens as it resolves.
  const _reflexiveConditions = new Set();
  // ("this enchantment" reads "this card" by the time the condition is parsed.)
  const _reflexiveKey = (c) => c.toLowerCase().replace(/\bthis \w+/g, 'this');
  if (/\b(?:instant|sorcery)\b/i.test(card.type_line || '')) {
    // "… put a quest counter on this enchantment. When you do, if it has four or more quest counters on it, put a +1/+1 counter on target
    // creature you control. It gains trample …" (Earthbender Ascension): the condition is on everything the reflexive trigger does, not
    // only on its first sentence.
    for (const m of oracleRaw.matchAll(/\.\s+when you do,\s*if\s+([^.,;\n]+)/gi)) _reflexiveConditions.add(_reflexiveKey(m[1]));
    // (Only that form is folded in here. A plain "When you do, …" is left for the branch splitter, which asks whether it was done with a
    // toggle.)
    oracleRaw = oracleRaw.replace(/(\.\s+)when you do,\s*(?=if\b)(\w)/gi, (_, pre, ch) => pre + ch.toUpperCase());
    // "Target creature gains trample until end of turn. When that creature becomes blocked this turn, it gets +1/+1 until end of turn for
    // each creature blocking it." (Barreling Attack): a delayed trigger about the spell's own target, read as the next thing that happens
    // to it.
    oracleRaw = oracleRaw.replace(/(\.\s+)When(?:ever)? that (creature|permanent) (?:becomes blocked|attacks|blocks)\b[^,.]*\bthis turn, (?:it|that \2) (gets|gains)\b/gi,
      (_, pre, noun, verb) => `${pre}It ${verb}`);
    // "Whenever a creature attacks this turn, it gets +1/+0 until end of turn for each creature card put into your graveyard this way."
    // (Song of Blood; Ondu Rising; Battle Cry for blockers): the creatures that attacked are picked, from those marked attacking on the
    // board as it is now (_pickFromLiveBoard), since they attack after the spell has resolved. (Not beside another target, Ondu Rising's land
    // when its awaken cost was paid: _laterCombatants.)
    oracleRaw = oracleRaw.replace(/(^|\n|\.\s+)Whenever a creature (attacks|blocks) this turn, it (gets|gains)\b/gi, (_, pre, how, verb) => {
      if (/\btarget\b|^awaken\b/im.test(oracleRaw)) return _;
      permanent._pickFromLiveBoard = permanent._nonTargetingSelection = true;
      return `${pre}Any number of target ${how.toLowerCase() === 'attacks' ? 'attacking' : 'blocking'} creatures each ${verb.replace(/s$/, '')}`;
    });
    // "Each player puts a vow counter on a creature they control and sacrifices the rest. Each of those creatures can't attack you …"
    // (Promise of Loyalty): each player chooses one of their own creatures, written as a pick of up to one a player. The choice does not
    // target (_nonTargetingSelection) and each player's creatures are offered for one pick only (_onePickPerPlayer). The counters and the
    // sacrifice stay the player's.
    oracleRaw = oracleRaw.replace(
      /(^|\n|\.\s+)Each player puts an? [\w-]+ counter on an? ([\w -]+?) they control(?: and sacrifices the rest)?\.\s+Each of those ([\w-]+) (?=can't\b)/i,
      (_, pre, noun, nouns) => {
        permanent._nonTargetingSelection = permanent._onePickPerPlayer = true;
        const n = Math.max(1, (Battlefield.players || []).length);
        const quality = noun.trim().split(/\s+/).slice(0, -1).join(' ');
        return `${pre}Up to ${n} target ${quality ? quality + ' ' : ''}${nouns} each `;
      });
    oracleRaw = _nameSpellsPlayer(oracleRaw);
    if (permanent.isSpell) oracleRaw = _nameTheGroupMeant(_nameTheCardPut(oracleRaw, permanent, '', (card || {}).oracle_text || oracleRaw), permanent);
    oracleRaw = _laterCombatants(oracleRaw);
    if (permanent.isSpell) oracleRaw = _writeAlternativeCosts(oracleRaw);
    // "Each player may put two +1/+1 counters on a creature they control. If a player does, creatures that player controls can't attack you"
    // (Orzhov Advokist): each opponent may, so each is asked about.
    oracleRaw = oracleRaw.replace(/\bIf a player does, (creatures) that player controls ([^.\n]+)\./i, (_, group, rule) =>
      (Battlefield.players || []).filter(p => p.id !== permanent.controller).map((p, k) => `If opponent #${k + 1} does, ${group} opponent #${k + 1} controls ${rule}.`).join(' '));
    // "For each player who chose fame, gain control of a creature that player controls" (Seize the Spotlight): one an opponent, as Mass Mutiny's,
    // but chosen and not targeted; "those creatures" are the ones picked.
    oracleRaw = oracleRaw.replace(/\bFor each player who chose [\w ]+, gain control of an? (\w+) that player controls\b/i, (_, noun) => {
      permanent._nonTargetingSelection = true;
      return `For each opponent, gain control of up to one target ${noun} that player controls`;
    });
    // "Choose one. Until end of turn, target creature you control has that base power and toughness, becomes that creature type, and gains
    // that ability. • 1/3 Turtle with hexproof.
    // • …" (Wild Shape): each mode written out as the whole effect.
    oracleRaw = oracleRaw.replace(
      /^Choose one\. Until end of turn, (target [^,.]+?) has that base power and toughness, becomes that creature type, and gains that ability\.\n((?:\u2022 [^\n]+\n?)+)/i,
      (whole, target, modes) => {
        const lines = modes.trim().split('\n').map(l => l.match(/^\u2022 (\d+\/\d+) ([\w-]+) with ([\w ]+)\.$/));
        if (lines.some(m => !m)) return whole;
        return 'Choose one \u2014\n' + lines.map(m =>
          `\u2022 Until end of turn, ${target} becomes ${/^[aeiou]/i.test(m[2]) ? 'an' : 'a'} ${m[2]} with base power and toughness ${m[1]} and gains ${m[3]}.`).join('\n');
      });
    // "Tiered. Until end of turn, target creature you control gains "…" and has the chosen base power and toughness. • Galian Beast — {0} —
    // 3/2. • …" (Vincent's Limit Break): each tier written out as the whole effect.
    oracleRaw = oracleRaw.replace(/^(Tiered)\n([^\n\u2022]*\bthe chosen base power and toughness\b[^\n]*)\n((?:\u2022 [^\n]+\n?)+)/i,
      (whole, head, sentence, modes) => {
        const lines = modes.trim().split('\n').map(l => l.match(/^(\u2022 .+? \u2014 (?:\{[^}]*\})+ \u2014 )(\d+\/\d+)\.$/));
        if (lines.some(m => !m)) return whole;
        return head + '\n' + lines.map(m => m[1] + sentence.replace(/\bthe chosen base power and toughness\b/i, 'base power and toughness ' + m[2])).join('\n');
      });
    // "If target creature has toughness 5 or greater, it gets +4/-4 until end of turn. Otherwise, it gets +4/-X until end of turn, where X
    // is its toughness minus 1." (Blood Lust): two branches, each tested once against the target as the spell resolves.
    oracleRaw = oracleRaw.replace(
      /\bIf (target [^,.]+?) has toughness (\d+) or greater, it gets (\+\d+\/-\d+) until end of turn\. Otherwise, it gets (\+\d+)\/-(?:X|\d+) until end of turn, where (?:X|\d+) is its toughness minus (\d+)\./i,
      (_, target, n, boost, power, less) =>
        `If on resolution ${target} has toughness ${n} or greater, ${target} gets ${boost} until end of turn.\n` +
        `If on resolution ${target} has toughness ${parseInt(n) - 1} or less, ${target} gets ${power}/-X until end of turn, where X is its toughness minus ${less}.`);
  }

  // "Target land becomes a Forest until this creature leaves the battlefield" (Gaea's Liege, Graceful Antelope): a duration as "for as long as this
  // creature remains on the battlefield" is. (Control, exile and phasing read the words themselves.)
  oracleRaw = oracleRaw.replace(/\b(becomes? an? [\w ]+?) until (this [\w-]+) leaves the battlefield\b/gi, '$1 for as long as $2 remains on the battlefield');
  // "… noncreature artifacts you control can't be enchanted, they have indestructible, and other players can't gain control of them." (Guardian
  // Beast): the site shows the ability they have.
  oracleRaw = oracleRaw.replace(/\b(artifacts you control) can't be enchanted, they have (indestructible), and other players can't gain control of them\b/i, '$1 have $2 and can\'t be enchanted');
  // "This creature has base power and toughness 4/2 until end of turn and gains first strike until end of turn" (the Mimics): one duration.
  oracleRaw = oracleRaw.replace(/(\bhas base power and toughness \d+\/\d+) until end of turn(?= and gains [^.]* until end of turn\b)/gi, '$1');
  // "Enchanted creature is a Citizen with base power and toughness 1/1. It has defender and loses all other abilities." (Spider-Man No More,
  // Retro-Mutation): one sentence, or "it" was the Aura.
  oracleRaw = oracleRaw.replace(/^(Enchanted \w+ is an? [^.\n"]+ with base power and toughness \d+\/\d+)\. It ((?:has|can't) [^.\n"]+? and loses all [^.\n"]*abilities)\./gim, '$1, $2.');
  // "For each opponent, up to one target noncreature artifact they control becomes …" (Welcome to . . .): one pick an opponent, written as
  // that many targets among their permanents. Each opponent's permanents are offered for one pick only (_onePickPerPlayer).
  // "Gain control of up to two target creatures with total mana value 6 or less" (The Super Hero Civil War): a bound on the picks together, kept
  // by the multi picker (_multiTargetCandidates).
  oracleRaw = oracleRaw.replace(/\b(target (?:[\w-]+ )?(?:creatures|permanents|artifacts|lands|enchantments)) with total (mana value|power|toughness) (\d+) or less\b/gi, (_, what, of, n) => {
    permanent._picksTotal = { of: of.toLowerCase(), max: Number(n) };
    return what;
  });
  // A Saga's chapter happens once, as a spell does: "I — Until your next turn, whenever a creature attacks you …, it gets -2/-0" (Tamiyo Meets the
  // Story Circle), "II — Whenever a creature you control enters this turn, … it gains haste" (The Naked Time).
  oracleRaw = oracleRaw.replace(/^([IVX]+(?:, [IVX]+)* \u2014 )(.+)$/gm, (_, lead, chapter) => lead + _laterCombatants(chapter));
  // "Choose two target players. Until your next turn, each creature they control attacks the other chosen player each combat if able" (The
  // Brothers' War): between two players there is nothing to choose; else one of them is an opponent, so the two lists reach every pair.
  oracleRaw = oracleRaw.replace(/\bChoose two target players\. (Until your next turn, )each creature they control attacks (the other chosen player)\b/i, (_, how, whom) => {
    if ((Battlefield.players || []).length > 2) permanent._targetsChosenPlayer = permanent._targetsOpponentPlayer = true;
    return `${how}each creature attacks ${whom}`;
  });
  oracleRaw = oracleRaw.replace(/\bfor each opponent, up to one target ([^.,]+?) they control\b/gi, (_, kind) => {
    permanent._onePickPerPlayer = true;
    const opponents = Math.max(1, (Battlefield.players || []).length - 1);
    return opponents === 1 ? `up to one target ${kind} an opponent controls` : `up to ${opponents} target ${kind}s your opponents control`;
  });
  // "For each opponent, goad up to one target creature that opponent controls" (Havoc Eater): the same, with a one-word verb before the
  // target. ("That opponent controls" was no word the filter knew, so the picker offered every permanent: lands, planeswalkers, the card
  // itself.)
  oracleRaw = oracleRaw.replace(/\bfor each opponent, (\w+) up to one target ([^.,]+?) (?:they|that (?:player|opponent)) controls?\b/gi, (_, verb, kind) => {
    permanent._onePickPerPlayer = true;
    const opponents = Math.max(1, (Battlefield.players || []).length - 1);
    return opponents === 1 ? `${verb} up to one target ${kind} an opponent controls` : `${verb} up to ${opponents} target ${kind}s your opponents control`;
  });
  // "… gets +1/+1 if it has flying, +1/+1 if it has first strike, and so on for double strike, deathtouch, …, and partner" (Akroma, Vision
  // of Ixidor): one boost per keyword, each on a line of its own so each keeps its own condition. The keywords are counted once, as the
  // ability resolves ("on resolution", read from the fire-time snapshot). On the card of a permanent the line maps count printed lines, so a
  // triggered or activated line is left as printed: it does nothing until fired, and the fired ability is written out (Akroma's Partner
  // line was read as line 15).
  oracleRaw = oracleRaw.replace(
    /([^.\n]*?\bgets?\s+)([+-]\d+\/[+-]\d+)\s+if\s+((?:\w+\s+)?\w+)\s+has\s+([a-z ]+?),\s+\2\s+if\s+\3\s+has\s+([a-z ]+?),\s+and so on for\s+([a-z, ]+?)\.?(?=\n|$)/gi,
    (whole, lead, boost, subj, kw1, kw2, rest, at, text) => {
      if (!permanent.isSpell && !permanent.isManualEffect && !permanent.abilitySourceId) {
        const lineStart = text.lastIndexOf('\n', at) + 1;
        const beforeBoost = text.slice(lineStart, at + lead.length);
        if (_isTriggeredSentence(beforeBoost.trim()) || /:/.test(beforeBoost.replace(/"[^"]*"/g, ''))) return whole;
      }
      const first = lead.replace(/^\s+/, '');
      const again = first.charAt(0).toUpperCase() + first.slice(1);
      return [kw1, kw2, ...rest.split(/,\s*(?:and\s+)?|\s+and\s+/)].map(k => k.trim()).filter(Boolean)
        .map((k, i) => `${i ? again : lead}${boost} if on resolution ${subj} has ${k}.`).join('\n');
    });
  // A legendary character's "in addition to his other types" / "her other colors" (Sarkhan, Dragon Ascendant) says what "its other types"
  // says.
  oracleRaw = oracleRaw.replace(/\bin addition to (?:his|her) other\b/gi, 'in addition to its other');
  // "Earthbend N" is written out as what it does to the land (see _writeOutEarthbend).
  oracleRaw = _writeOutEarthbend(oracleRaw);
  // A list whose items each carry their own "if it's …" becomes one rider sentence an item.
  oracleRaw = _writeOutConditionalItems(oracleRaw);
  oracleRaw = _writeOutPronounClauseList(oracleRaw);
  // "Choose up to four target creatures you don't control. For each of them, that creature's controller faces a villainous choice — That
  // creature becomes a 1/1 white Human creature and loses all abilities, or you create a token that's a copy of it." (Hunted by The
  // Family): the targets picked are the creatures whose controllers took the first choice.
  oracleRaw = oracleRaw.replace(/\bChoose ((?:up to \w+|any number of) target [^.]+)\.\s+For each of them, that (\w+)'s controller faces a villainous choice \u2014 That \2 becomes ([^.]+?) and loses all abilities, or [^.]+\./gi,
    (_, targets, noun, what) => `${targets.charAt(0).toUpperCase() + targets.slice(1)} each become ${what} and lose all abilities.`);

  // "Nonland permanents you control and permanent spells you control are enchantments …" (Secret Arcade): spells on the stack are not on
  // the board, so the permanents half is the whole subject here.
  oracleRaw = oracleRaw.replace(/\b(permanents you control) and permanent spells you control\b/gi, '$1');

  // "[You may have] X's base power and toughness become N/N" (Mirkwood Meditator, Creepy Puppeteer) and "the base power and toughness of X
  // become N/N" (Brine Hag) say the same thing as "X has base power and toughness N/N", which is the form the set-P/T parsers read. "become
  // 4/1 or 1/4" (Master of Winds) is a choice and is left alone, and so is "become X/X …, where X is this creature's power" (Unruly
  // Krasis): a typed-in X is not that.
  if (/\bbase power and toughness\b[^.\n]*\bbecomes?\s+\d/i.test(oracleRaw)) {
    // An offer that follows something else the spell or ability does ("Put X +1/+1 counters on this card. Then you may have the base power
    // and toughness of each other creature you control become …" — Sita Varma, Masked Racer) keeps its "you may have": that sentence is
    // asked with a toggle by _splitConditionalBranches.
    const _basePTForm = (m, may, subject, pt, offset, whole) =>
      may && (permanent.isSpell || permanent.isManualEffect) && /\.\s+(?:then\s+)?$/i.test(whole.slice(0, offset))
        ? `${may}${subject} have base power and toughness ${pt}`
        : `${subject} has base power and toughness ${pt}`;
    oracleRaw = oracleRaw
      // Not "each creature that dealt damage to it this turn" (Brine Hag): the site keeps no damage history, so that group cannot be worked
      // out.
      .replace(/\b(you may have )?the base power and toughness of ((?:(?!\bthat\s+dealt\b)[^.,\n])+?) becomes? (\d+\/\d+)(?!\s+or\s+\d)(?![^.\n]*\bwhere\b)/gi,
        _basePTForm)
      .replace(/\b(you may have )?([^.,\n]+?)'s base power and toughness becomes? (\d+\/\d+)(?!\s+or\s+\d)(?![^.\n]*\bwhere\b)/gi, _basePTForm)
      // "…become 6/6 and they gain trample" (Moon Girl and Devil Dinosaur): "they" is the two-in-one card itself.
      .replace(/(\bthis (?:card|creature) has base power and toughness \d+\/\d+) and they (?:gain|have)\b/gi, '$1 and gains');
  }

  // "it has base power and toughness 10/10, vigilance, and trample" (Timber Paladin), "Goddric is a Dragon with base power and toughness 4/4,
  // flying, and "…"": the keywords after the numbers are things it has.
  oracleRaw = oracleRaw
    .replace(/(\bit has base power and toughness \d+\/\d+)(?:, (\w+(?: strike)?), and | and )(\w+(?: strike)?)(?=\.)/g,
      (whole, head, first, last) => [first, last].every(k => !k || KEYWORD_SET.has(k)) ? `${head} and has ${first ? first + ' and ' : ''}${last}` : whole)
    .replace(/(?<=, |^)([^,.\n"]+?) (is an? [\w ]+ with base power and toughness \d+\/\d+), (\w+(?: strike)?), and (?="[^"\n]*")/gm,
      (whole, who, what, keyword) => KEYWORD_SET.has(keyword) ? `${who} has ${keyword}. ${who} ${what} and ` : whole)
    // "this card can't be attacked and has "…"" (The Aetherspark): the quote is its own.
    .replace(/\b(this \w+) can't be attacked and has (?=")/gi, "$1 has ");
  // "you control no nonartifact, nonwhite creatures" (Angelic Voices): one group; a condition ends at a comma.
  oracleRaw = oracleRaw.replace(/\b(control no non\w+), (?=non\w+ \w+)/gi, '$1 ');

  // Factory: build + push a parsed effect object with the common boilerplate.
  // ctx accepts either { isSelf, isTargeted, fn, selfAffect } (derives appliesTo/scope/selfTarget) or pre-computed { appliesTo, scope,
  // selfTarget, affectsSelf } (used by setType-section sites). extra is merged last for sites that need _oraclePos, abilityGroupId,
  // asLongAsCondition, etc.
  function pushEff(layer, type, params, ctx, desc, extra) {
    let appliesTo, scope, selfTarget, affectsSelf;
    if ('appliesTo' in ctx || 'scope' in ctx) {
      appliesTo = ctx.appliesTo; scope = ctx.scope;
      selfTarget = ctx.selfTarget; affectsSelf = ctx.affectsSelf;
    } else {
      const { isSelf, isTargeted, fn, selfAffect } = ctx;
      appliesTo = (isSelf || isTargeted) ? null : fn;
      scope = (isSelf || isTargeted) ? 'targeted' : 'global';
      selfTarget = !!isSelf; affectsSelf = selfAffect;
    }
    const eff = {
      id: `${permanent.id}_eff_${effects.length}`,
      layer, type, params,
      appliesTo, scope, selfTarget, affectsSelf,
      sourceId: permanent.id, sourceName: card.name,
      timestamp: permanent.timestamp,
      desc,
    };
    if (extra) Object.assign(eff, extra);
    effects.push(eff);
    return eff;
  }

  // Helper: token in a comma-list looks like a keyword? Used by leveler/spacecraft scanners.
  // Matches canonical keyword names, parameterized forms ("ward {2}", "toxic 1"), and "protection from X" / "hexproof from X" sub-forms.
  function _isKeywordLikeToken(k) {
    return KEYWORD_SET.has(k) || /^\w+\s+\d+$/.test(k) || /^\w+\s+\{/.test(k) || /^protection from\s+/.test(k) || /^hexproof from\s+/.test(k);
  }

  // The subject regexes capture lazily from the start of the line, so a subject can arrive with the sentences before it attached ("Return …
  // to the battlefield. Target creature"). When the last sentence names its own target, that alone is the subject. Deliberately narrow:
  // other cross-sentence captures are left as they are (trimming them all changed dozens of cards).
  function _lastSentenceTargetSubject(ft) {
    const last = ft.split(/\.\s+/).pop().replace(/^["\u201d\s]+/, '').trim();
    return (last !== ft && /^(?:(?:until|for as long as) [^,]+,\s*)?(?:(?:up to \w+|any number of|\w+ or \w+|another|\w+)\s+(?:other\s+)?)?target\s/i.test(last)) ? last : ft;
  }

  // Helper: apply target/choose metadata to an effect object.
  // bResult is the return value of buildAppliesToFromText; fn is the filter function.
  function _applyTargetInfo(eff, bResult, restrictionFn) {
    if (bResult.isSpellTarget) {
      eff.scope = 'targeted';
      eff.targetRestriction = restrictionFn || null;
      if (bResult.maxTargets > 1) {
        eff.maxTargets = bResult.maxTargets;
        eff.targetIds = [];
      }
    }
    // "[type] target player controls" — scope this global effect to the chosen player and flag the source permanent so the UI renders a
    // player-picker dropdown.
    if (bResult.isChosenPlayer) eff._chosenPlayerScoped = true;
    if (bResult.isTargetPlayerControl) {
      eff._targetPlayerScoped = true;
      if (permanent) permanent._targetsChosenPlayer = true;
    }
    return eff;
  }

  // A rider's effect ("If it isn't a creature, it becomes a 0/0 Robot creature …") takes the restriction of the target it was resolved to:
  // in a fired ability an effect without one is taken for the source's own and pinned to it.
  function _isRiderEffect(eff) {
    return !!(eff.asLongAsCondition && eff.asLongAsCondition._onResolution);
  }

  // In a fired ability a "target X" subject may be a pronoun _addAbilityPseudo rewrote to "target <trigger subject>": a guess ("target
  // Pirate" for Coercive Recruiter's "it", which is whatever creature the ability took) whose restriction would turn the real target away.
  // The pseudo-permanent lists the subjects it guessed; a subject that starts with one is left without a restriction, as is every subject
  // on a board saved before the list was kept. (A guess that opens the effect has no real target before it to turn away — "you may have it
  // become a red Dragon …", Shadow Puppeteers, whose "it" is the creature that attacked — so it keeps its restriction and is picked, as "it
  // gains haste" is for Dragon Tempest. `matchIndex` is where the subject's sentence was matched.)
  function _isGuessedTargetSubject(subjectText, matchIndex) {
    if (!permanent.isTriggeredAbility && !permanent.isActivatedAbility) return false;
    if (matchIndex != null && permanent._guessedTargetSubjects && !/\btarget\b/i.test(oracle.slice(0, _getMatchContentPos(matchIndex)))) return false;
    const guessed = permanent._guessedTargetSubjects;
    if (!guessed) return true;
    const m = stripDurationPrefix(subjectText.trim()).toLowerCase().match(/^target\s+(.+)$/);
    return !!m && guessed.some(g => m[1] === g || m[1].startsWith(g + ' '));
  }

  // --- "As long as" condition parsing ---
  // Instead of stripping conditions, parse them and attach to effects. Store conditions found per line to attach to effects generated from
  // that text.
  const _asLongAsConditions = []; // array of condition functions
  const _stashCond = (cond) => _asLongAsConditions.push(cond) - 1; // its index (the \x04idx\x04 marker)
  const _midAbilityConditions = new Set(); // indices of conditions that gate only part of an ability's effect

  let _condBearer = false;
  // "If a source you control would deal damage …, it deals … instead" (Torbran), "if a triggered ability of … triggers, that ability triggers
  // an additional time" (Harmonic Prodigy), "if a spell or ability an opponent controls causes you to discard this card" (Loxodon Smiter), "if a
  // creature you control attacks" (Ekundu Cyclops): something that happens, not a state of the board. Read as a condition by the
  // "you control" in it, it left a line that is always there out of the card's abilities.
  const _EVENT_CLAUSE_RE = /\b(?:would|causes|triggers)\b|\bis tapped for mana\b|\battacks$/;
  // (Its words stay on it: _readsOnce, engine-helpers.js, asks what the condition is about.)
  function _parseCondition(condText) {
    const cond = _readCondition(condText);
    if (cond && cond._words === undefined) cond._words = condText.toLowerCase().trim();
    return cond;
  }
  function _readCondition(condText) {
    const ct = condText.toLowerCase().trim();
    if (_EVENT_CLAUSE_RE.test(ct)) return null;
    // "it is not true that [condition]" — the negation _splitConditionalBranches writes for an "Otherwise, …" branch. Unreadable inner
    // condition → null, like any other.
    const notMatch = ct.match(/^it is not true that\s+(.+)$/);
    if (notMatch) {
      const inner = _parseCondition(notMatch[1]);
      return inner ? (state, allStates) => !inner(state, allStates) : null;
    }
    // "you control no permanents other than this enchantment and have no cards in hand" (Barren Glory).
    const andHave = ct.match(/^you (control .+?) and (have .+)$/);
    if (andHave) {
      const a = _parseCondition('you ' + andHave[1]), b = _parseCondition('you ' + andHave[2]);
      if (!a || !b) return null;
      return Object.assign((state, allStates) => a(state, allStates) && b(state, allStates), a._afterPT || b._afterPT ? { _afterPT: true } : {});
    }
    // What the board shows, whole (cards-conditions.js), before any reading of a part of it; and what it cannot show, which is asked.
    if (_isUnseenCondition(ct)) return null;
    {
      const words = ct.replace(/\b(it|that)'s\b/g, '$1 is');
      for (const parse of BOARD_CONDITION_PARSERS) {
        const pred = parse(words, permanent.id, permanent.abilitySourceId || permanent.id, _condBearer, permanent.isSpell || permanent.isManualEffect);
        if (pred) return pred;
      }
    }
    // "… for as long as target creature an opponent controls has an odor counter on it" (Olinda the Oblivious, fired: its "it" written out
    // as the target): the controller words belong to the target, not a condition that an opponent controls something. Read as "target
    // creature has …", as Liege of the Tangle's is.
    const targetCtrl = ct.match(/^(target [\w-]+) (?:an opponent|you|that player) controls? ((?:has|is|isn't)\b.*)$/);
    if (targetCtrl) return _parseCondition(targetCtrl[1] + ' ' + targetCtrl[2]);
    // "As long as this creature is equipped, each creature you control that's a Soldier or a Knight gets +1/+1" (Auriok Steelshaper), "this
    // creature is untapped" (K-9, Mark I), "this creature is enchanted" (Gate Hound): the card itself, whatever permanent the effect
    // reaches; for a fired ability, the card it was fired from. Read as "it …" against that card's state, never the permanent being
    // changed. "… gain control of target creature for as long as this creature remains on the battlefield" (Sower of Temptation, Scarwood
    // Bandits, Giant's Grasp): true while the card the ability comes from is on the battlefield, whoever controls it.
    // "… for as long as this Equipment remains attached to it" (Blade of Shared Souls, Assimilation Aegis): the creature it was attached to.
    if (/^this [\w-]+ remains attached to (?:it|that creature)$/.test(ct)) {
      const selfId = permanent.abilitySourceId || permanent.id;
      return (state, allStates) => (!allStates || allStates.has(selfId)) && !!state && Battlefield._attachedOfSource(selfId) === state.permId;
    }
    // "Gain control of target creature that player controls for as long as they're the monarch" (Garland, Royal Kidnapper): the player who
    // controlled it as the ability was fired.
    if (/^(?:they(?:'re| are)|that player is) the monarch$/.test(ct)) {
      return (state) => {
        const pl = state && Battlefield.getPlayer(Battlefield._firedController(permanent, state.permId));
        return !!(pl && pl.gameState && pl.gameState.isMonarch);
      };
    }
    // "Target creature an opponent controls gets -2/-2 until end of turn if that opponent controls no other creatures" (Skulking Killer).
    const _alone = /^that (?:opponent|player) controls no other (creature|artifact|enchantment|land|permanent)s$/.exec(ct);
    if (_alone) {
      const type = capitalizeFirst(_alone[1]);
      return (state, allStates) => !!state && ![...(allStates || new Map())].some(([id, st]) => id !== (state.permId || _permIdOfState(allStates, state)) && st.controller === state.controller &&
        _isPermanent(Battlefield.getPermById(id)) && (type === 'Permanent' || (st.types || []).includes(type)));
    }
    // "… an opponent gain control of it. If you do, it's goaded for as long as they control it" (Vislor Turlough): the player picked.
    if (/^(?:they|that player) controls? it$/.test(ct)) {
      return (state) => {
        const src = Battlefield.getPermById(permanent.id);
        const picked = src && (src._targetOpponentPlayerId || src._targetPlayerId);
        return !!(state && picked && state.controller === picked);
      };
    }
    // "… gain control of that permanent for as long as that Aura is attached to it" (Eriette, the Beguiler): the Aura that became attached,
    // the newest one of yours that qualifies; `by` is the one noted as the duration began (_durationsNow).
    if (/^that aura is attached to it$/.test(ct)) {
      const you = permanent.controller || permanent.owner || 'player_0';
      const auraOn = (state, allStates) => state ? Battlefield._yourAuraOn(state, you, allStates) : null;
      const attached = (state, allStates, by) => by ? (!allStates || allStates.has(by.id)) && Battlefield._attachedOfSource(by.id) === state.permId
        : !!auraOn(state, allStates);
      attached._names = auraOn;
      return attached;
    }
    // "… for as long as that creature remains tapped" (Zygon Infiltrator), "for as long as it remains tapped" (Braided Net): the one named.
    if (/^(?:it|that (?:creature|permanent|artifact|land)) remains tapped$/.test(ct)) return (state) => !!(state && state.tapped);
    // ("remains face up": a plane until a player planeswalks away - The Doctor's Childhood Barn.)
    if (/^this [\w-]+ remains (?:on the battlefield|face up)$/.test(ct)) {
      const selfId = permanent.abilitySourceId || permanent.id;
      return (state, allStates) => !allStates || allStates.has(selfId);
    }
    // "… for as long as this creature remains tapped and that creature's power remains less than or equal to this creature's power" (Old Man
    // of the Sea): the creature taken against the source.
    const heldBy = ct.match(/^(this [\w-]+ remains tapped) and that creature's power remains less than or equal to this [\w-]+'s power$/);
    if (heldBy) {
      const tapped = _parseCondition(heldBy[1]);
      const selfId = permanent.abilitySourceId || permanent.id;
      return (state, allStates) => {
        const self = allStates && allStates.get(selfId);
        return !!self && tapped(state, allStates) && (Number(state.power) || 0) <= (Number(self.power) || 0);
      };
    }
    // "… for as long as you control this creature and this creature remains tapped" (Seasinger, Willow Satyr): read as the card being
    // tapped now. As a duration it ends for good once the card untaps (_lastingCondition).
    const selfSubject = ct.replace(/^(this [\w-]+) remains ((?:un)?tapped)$/, '$1 is $2').match(/^this [\w-]+ ((?:is|isn't|has|was)\b.*)$/);
    if (selfSubject) {
      const inner = _parseCondition('it ' + selfSubject[1]);
      if (!inner) return null;
      const selfId = permanent.abilitySourceId || permanent.id;
      const onSelf = (state, allStates) => inner((allStates && allStates.get(selfId)) || state, allStates);
      for (const k of ['_toggle', '_onResolution', '_finalPT', '_afterPT']) if (inner[k]) onSelf[k] = inner[k];
      return onSelf;
    }
    // "As long as equipped creature is attacking, it has first strike" (Ace's Baseball Bat), "equipped creature is untapped / tapped"
    // (Sword of the Paruns), "enchanted land is untapped" (Tourach's Gate), "equipped creature is a Human" (True-Faith Censer): read as "it
    // …" against the permanent the card is attached to; while it is attached to nothing the condition is false ("untapped creatures you
    // control get +0/+2" gave every untapped creature +0/+2 with the Sword on nobody). Left to the "equipped" / "enchanted" trait entries
    // below, every such condition was true of anything wearing the card. A condition "it …" does not read keeps that old reading.
    const attachedSubject = ct.match(/^(?:equipped|enchanted|fortified) [\w-]+ ((?:is|isn't|has|was)\b.*)$/);
    if (attachedSubject) {
      const inner = _parseCondition('it ' + attachedSubject[1]);
      if (inner) {
        const srcId = permanent.abilitySourceId || permanent.id;
        const onAttached = (state, allStates) => {
          let on = null;
          if (allStates) {
            const link = Battlefield.effects.find(e => e.sourceId === srcId && e.scope === 'targeted' &&
              e.targetId && !e.selfTarget && !e.isSpellEffect && allStates.has(e.targetId));
            if (link) on = allStates.get(link.targetId);
            else return false;
          }
          return inner(on || state, allStates);
        };
        for (const k of ['_toggle', '_onResolution', '_finalPT', '_afterPT']) if (inner[k]) onAttached[k] = inner[k];
        return onAttached;
      }
      // (Unread, a permanent's is asked: _askUnread. "Is enchanted" below would be true of anything wearing the card.)
      if (!permanent.isSpell && !permanent.isManualEffect) return null;
    }
    // "… can't attack or block for as long as you control this creature" (Extraction Specialist), "gains indestructible …" (Aegis Angel),
    // "gain control of target creature …" (Mind Flayer; the card's name is already "this card"): true while the card the ability comes from
    // is on the battlefield under the control of whoever controls the spell or ability. Left to the "you control a [type]" catch-all it
    // counted permanents of the subtype "This", and the effect never applied.
    if (/^you control this [\w-]+$/.test(ct)) {
      const selfId = permanent.abilitySourceId || permanent.id;
      const srcId = permanent.id;
      return (state, allStates) => {
        if (!allStates) return true;
        const self = allStates.get(selfId);
        if (!self) return false;
        const you = (allStates.get(srcId) || {}).controller || permanent.controller;
        return !you || self.controller === you;
      };
    }
    // "you control creatures named Mine Worker and Tower Worker" (Power Plant Worker), "a creature named Bogbrew Witch" (Festering Newt),
    // "four or more creatures named Biovisionary", "exactly two permanents named Mothers Yamazaki": permanents by name. "an enchantment
    // named A and a land named B" (High Marshal Arguel) is both.
    const namedParts = ct.split(/\s+and\s+(?=an?\s+[\w-]+\s+named\s)/);
    if (namedParts.length > 1 && /^you control\b/.test(ct)) {
      const subs = namedParts.map((part, k) => _parseCondition(k ? `you control ${part}` : part));
      return subs.every(Boolean) ? (state, allStates) => subs.every(c => c(state, allStates)) : null;
    }
    const named = ct.match(/^you control (an? |another |exactly (\w+) |(\w+) or more |(\w+) )?(?:legendary )?(creature|artifact|enchantment|land|planeswalker|permanent|equipment)s? named (.+)$/);
    if (named) {
      const countWord = named[2] || named[3] || named[4];
      const count = countWord ? ({ one: 1, two: 2 }[countWord] || _parseWordNumber(countWord)) : 0;
      const exactly = !!named[2], another = named[1] === 'another ';
      const kind = named[5], kindName = kind.charAt(0).toUpperCase() + kind.slice(1);
      // Without a number, "creatures named A and B" asks for one of each.
      const names = !named[1] ? named[6].split(/\s+and\s+/) : [named[6]];
      const srcId = permanent.id, bearer = _condBearer;
      return (state, allStates) => {
        if (!allStates) return false;
        // "You" is whoever controls this spell or ability, not the creature it targets (Festering Newt's target is an opponent's).
        const you = bearer ? state.controller : (allStates.get(srcId) || {}).controller || permanent.controller || state.controller;
        return names.every(name => {
          let n = 0;
          for (const [id, s] of allStates) {
            if (s.controller !== you || (another && id === srcId)) continue;
            if (String(s.name || '').toLowerCase() !== name) continue;
            if (kind === 'equipment' ? !(s.subtypes || []).includes('Equipment') : kind !== 'permanent' && !(s.types || []).includes(kindName)) continue;
            n++;
          }
          return count ? (exactly ? n === count : n >= count) : n >= 1;
        });
      };
    }
    // "an opponent controls a [type]" — multiplayer: any permanent controlled by a different player matches the (optional) type filter.
    // Kept inline above compound preprocessing to preserve historical precedence: mixed text like "opponent controls X and you Y" resolves
    // to opponent-controls, not an AND-split.
    if (/\bopponent\s+controls?\b/.test(ct)) {
      const m = ct.match(/opponent\s+controls?\s+(?:a |an )?(.+)/);
      const typeInfo = m ? normalizeTypeWord(m[1].trim()) : null;
      // An opponent of the source's controller (CR 109.5), not of the permanent the effect reaches (_srcState).
      const oppSrc = permanent.id, bearer = _condBearer;
      if (typeInfo) {
        return (state, allStates) => {
          if (!allStates) return false;
          const myCtrl = _srcState(oppSrc, state, allStates, bearer).controller;
          for (const [, s] of allStates) {
            if (s.controller === myCtrl) continue;
            if (typeInfo.check === 'type' && s.types.includes(typeInfo.value)) return true;
            if (typeInfo.check === 'subtype' && s.subtypes.includes(typeInfo.value)) return true;
          }
          return false;
        };
      }
      // "an opponent controls a black permanent" (Black Scarab), "a nontoken red permanent" (Ivory Guardians): the group's words, read by
      // the count reader; they were dropped, so any permanent of an opponent's met them.
      const g = m && _countGroupReader(m[1].trim());
      return (state, allStates) => {
        if (!allStates) return false;
        const you = _srcState(oppSrc, state, allStates, bearer).controller;
        for (const [, s] of allStates) {
          if (s.controller === you) continue;
          if (!g) return true;
          if (s.isEmblem || s.isZoneCard || s.isSpell) continue;
          try { if (g.fn(s, allStates, s.controller)) return true; } catch (e) { /* not of the group */ }
        }
        return false;
      };
    }
    // "on resolution [condition]" — what _splitConditionalBranches writes for a rider a spell or ability checks once, as it resolves ("If
    // it's a Vampire, it also gains lifelink"). The engine tests it against the fire-time snapshot when the effect carries one.
    const onceMatch = ct.match(/^on resolution\s+(.+)$/);
    // "… its toughness is 2 or less" (Welcome to the Fold), "… has power 4 or greater" (Strider, Ranger of the North): the object's
    // power/toughness as the spell or ability resolved. It is only read from that snapshot (_finalPT) — in a layer before 7 the live value
    // is not final.
    const oncePT = onceMatch && onceMatch[1].match(/\b(power|toughness)\s+(?:is\s+)?(\d+)\s+or\s+(greater|more|less|fewer)\b/);
    if (oncePT) {
      const n = parseInt(oncePT[2], 10), atLeast = /^(?:greater|more)$/.test(oncePT[3]);
      const once = (state) => state[oncePT[1]] != null && (atLeast ? state[oncePT[1]] >= n : state[oncePT[1]] <= n);
      once._onResolution = once._finalPT = true;
      return once;
    }
    if (onceMatch) {
      const inner = _parseCondition(onceMatch[1]);
      if (!inner) return null;
      const once = (state, allStates) => inner(state, allStates);
      once._onResolution = true;
      return once;
    }
    // Compound "X and Y" — split when "and" is followed by another condition-like phrase, recurse on each half, AND the resulting
    // predicates.
    const andParts = ct.split(/\s+and\s+(?=(?:it(?:\s+is|'s)?\s|this\s|you\s|there|\[|during|on\s|(?:an?|each)\s+(?:opponent|player)\s+has\s|\w+\s+(?:is|has)\s))/i);
    if (andParts.length >= 2) {
      const subs = andParts.map(p => _parseCondition(p.trim()));
      if (subs.every(Boolean)) return (state, allStates) => subs.every(c => c(state, allStates));
    }
    // Comma-list compound: "this card is enchanted, equipped, and has a counter on it".
    if (ct.includes(',')) {
      const listParts = ct.split(/,\s*(?:and\s+)?/).map(s => s.trim()).filter(Boolean);
      if (listParts.length >= 2) {
        const subs = listParts.map(p => _parseCondition(p)).filter(Boolean);
        if (subs.length >= 2) return (state, allStates) => subs.every(c => c(state, allStates));
      }
    }
    // "As long as you control a Desert or there is a Desert card in your graveyard" (Sidewinder Naga): either one, when each is read.
    const orParts = ct.split(/\s+or\s+(?=there (?:is|are)\s|you (?:control|have)\s|\[)/);
    if (orParts.length >= 2) {
      const subs = orParts.map(p => _parseCondition(p.trim()));
      if (subs.every(Boolean)) return (state, allStates) => subs.some(c => c(state, allStates));
    }
    // "it is a creature or Vehicle", "it is red or green" — either one.
    const plainCt = _plainTypeWords(ct);   // "you control a Quarl-Vex": a type is one word to what follows
    const orMatch = plainCt.match(/^it is (an? )?([\w-]+) or (?:an? )?([\w-]+)$/);
    if (orMatch) {
      const subs = [orMatch[2], orMatch[3]].map(w => _parseCondition(`it is ${orMatch[1] || ''}${w}`));
      if (subs.every(Boolean)) return (state, allStates) => subs.some(c => c(state, allStates));
    }
    // "Equipped creature has first strike as long as it's blocking or blocked by a Goblin or Orc" (Sting, the Glinting Dagger): read off
    // the combat on the board, the attacker a blocker blocks (blockingId, Battlefield.setBlockedAttacker) and the blockers that picked it.
    // Dropped as unread, the first strike was always on.
    const combatMatch = ct.match(/^it(?: is|'s) (blocking or (?:being )?blocked by|blocking|blocked by) (an? .+)$/);
    if (combatMatch) {
      const quality = _parseCondition('it is ' + combatMatch[2]);
      if (!quality) return null;
      const wantBlocking = combatMatch[1].startsWith('blocking');
      const wantBlocked = combatMatch[1].includes('blocked by');
      return (state, allStates) => {
        if (!allStates) return false;
        let myId = null;
        for (const [id, st] of allStates) if (st === state) { myId = id; break; }
        const traits = (st) => (st && st.traits) || [];
        if (wantBlocking && traits(state).includes('Blocking') && state.blockingId) {
          const att = allStates.get(state.blockingId);
          if (att && quality(att, allStates)) return true;
        }
        if (wantBlocked && myId && traits(state).includes('Attacking')) {
          for (const st of allStates.values()) {
            if (st !== state && traits(st).includes('Blocking') && st.blockingId === myId && quality(st, allStates)) return true;
          }
        }
        return false;
      };
    }
    // Sequential branch table (CONDITION_PARSERS at module top). First non-null wins. Returns null when no entry matches — "always true"
    // semantics applied by callers.
    const srcId = permanent.id;
    // "This enchantment" in a fired ability is the card it was fired from.
    const selfId = permanent.abilitySourceId || permanent.id;
    for (const parse of CONDITION_PARSERS) {
      const pred = parse(plainCt, srcId, selfId, _condBearer);
      if (pred) return pred;
    }
    return null;
  }

  // "For as long as …" of a spell, a fired ability or a Saga's chapter is how long its effect lasts: once it has stopped being true the
  // effect is over for good, and one false as it resolves never begins (CR 611.2b). The condition then reads what is recorded
  // (Battlefield.syncDurations, cards-durations.js), and `cond` itself only until that is. On the card of a permanent that has yet to fire
  // the ability it stays as it is.
  function _lastingCondition(cond, words, lineIdx, before = '') {
    const chapter = permanent.isSpell || permanent.isManualEffect ? 0 : _sagaLineThresholds.get(lineIdx);
    if (chapter === undefined || cond._onResolution || cond._toggle) return cond;
    const said = words.toLowerCase().replace(/\s+/g, ' ').trim();
    const key = chapter ? `${chapter}: ${said}` : said;
    // About the source ("this creature remains tapped"), or about the permanent the effect is on ("it has a flood counter on it").
    const perTarget = !/^(?:you control )?this [\w-]+/.test(said) || /\b(?:that|target|it)\b/.test(said);
    // The player places counters and taps targets by hand, so such a duration waits for it.
    // (So does who is the monarch, and the player who takes control being picked.)
    const waits = perTarget && /\bcounters? on it$|\b(?:remains|is) tapped$|\bthe monarch$|\bcontrols? it$/.test(said);
    // "This creature becomes a copy of that creature for as long as that creature remains tapped" (Zygon Infiltrator): about the creature
    // copied, not the one that becomes the copy.
    const ofCopied = perTarget && /^that\b/.test(said) && /\bbecomes? a copy of (?:that|(?:another )?target) [\w-]+ for$/i.test(before.trim());
    Battlefield.noteDuration(permanent.id, key, { cond, words: said, perTarget, waits, chapter, ofCopied });
    const lasting = (state, allStates) => {
      const about = ofCopied ? Battlefield._copiedBy(permanent.id) : perTarget ? state && state.permId : null;
      const rec = Battlefield.durationState(permanent.id, key, about);
      return rec ? rec.on : !!cond(ofCopied && allStates ? allStates.get(about) : state, allStates);
    };
    lasting._lasts = true;
    if (chapter) lasting._chapter = _sagaLineChapters.get(lineIdx) || [chapter];   // (_chapterResolved, engine-deps.js)
    return lasting;
  }

  // Normalize "as long as [condition]" patterns.
  // Pattern A: "As long as [condition], it [effect]" at start of line → transform "it" to self-ref
  // Pattern B: "[effect] as long as [condition]" trailing → strip condition text
  // In both cases, parse condition and store it.
  let oracle = oracleRaw;

  // Normalize "Player N controls" → "you control" so the parser handles player-name-substituted text
  oracle = oracle.replace(/\bPlayer \d+\s+controls\b/gi, 'you control').replace(/\bPlayer \d+'s\s+control\b/gi, 'your control');

  // Detect whether this card is an aura/equipment to know what "it" refers to
  const isAuraCard = (card.type_line || '').toLowerCase().includes('aura');
  const isEquipmentCard = (card.type_line || '').toLowerCase().includes('equipment');
  const enchantedRef = isEquipmentCard ? 'Equipped creature' : isAuraCard ? 'Enchanted creature' : 'this card';

  // Normalize curly apostrophes (U+2019) to straight — Scryfall uses curly in oracle text
  oracle = oracle.replace(/\u2019/g, "'");
  // "Equipped creature gets +2/+0. It gets an additional +0/+2 and has first strike as long as an Equipment named Groom's Finery is
  // attached to a creature you control." (Bride's Gown): a second boost for the same creature, with a condition of its own. Conditions
  // attach per line, so the sentence moves to a line of its own with its subject written out - at the end of the text, so that every later
  // line keeps its index (Bride's Gown's "Equip {2}" was taken for the conditional line and left out of its abilities).
  if (isAuraCard || isEquipmentCard) {
    const _movedBoosts = [];
    oracle = oracle.replace(/(\.)[ \t]+It gets an additional ([+-][\dX]+\/[+-][\dX]+[^\n]*)/g, (m, dot, rest) => {
      _movedBoosts.push(`${enchantedRef} gets ${rest}`);
      return dot;
    });
    if (_movedBoosts.length) oracle = oracle.replace(/\s*$/, '') + '\n' + _movedBoosts.join('\n');
    oracle = oracle.replace(/(\.)\s+It gets an additional (?=[+-][\dX]+\/[+-][\dX]+)/g, `$1\n${enchantedRef} gets `);
  }
  // "… enchanted creature gets an additional +1/+0 and has first strike" (Zealot's Conviction): every boost adds to the ones before it, so
  // "an additional" says nothing the number does not. (Not "For each Spirit sacrificed this way, that creature gets an additional +3/+0" —
  // Devouring
  // Rage: a count placed before the subject is not read, and would be taken for the subject.)
  oracle = oracle.replace(/\b(gets?) an additional (?=[+-][\dX]+\/[+-][\dX]+)/gi,
    (whole, verb, pos, str) => /^For each\b/i.test(str.slice(0, pos).split(/\.\s+|\n/).pop()) ? whole : verb + ' ');
  // "… creatures you control gain protection from white if you control a Plains, from blue if you control an Island, …, and from green if
  // you control a Forest." (Dominaria's Judgment): each "from X if Y" is a grant with a condition of its own.
  oracle = oracle.replace(/^(.*?\b(?:gains?|ha(?:s|ve)) protection )(from [^,.\n]+? if [^,.\n]+(?:, (?:and )?from [^,.\n]+? if [^,.\n]+)+)\.$/gim,
    (_, lead, items) => items.split(/, (?:and )?(?=from )/).map(item => `${lead}${item}.`).join(' '));
  // Normalize smart/curly double quotes (U+201C, U+201D) to straight ASCII double quotes
  oracle = oracle.replace(/[\u201c\u201d]/g, '"');
  if (permanent.isSpell || permanent.isManualEffect) oracle = _writeOutDurations(oracle);

  // Strip leading duration clauses (e.g. "Until end of turn, ") from the start of lines. Without this, the setTypeRegex captures "Until end
  // of turn, target X" as the filter, and extractTargetInfo() fails to detect "target" (it only checks at the string start).
  oracle = oracle.replace(/^Until end of turn,\s*/gim, '');
  // The same at the start of a later sentence on the line ("Add {R} for each attacking creature you control. Until end of turn, attacking
  // creatures you control gain "…"" — Dragonrage). Spells only, and not before a pronoun: on a permanent the sentence belongs to an ability
  // that is parsed when it is fired, and a pronoun's sentence is resolved with the duration on.
  if (permanent.isSpell) {
    oracle = oracle.replace(/(\.\s+)Until end of turn,\s*(?!(?:it|they|that|those|this|target)\b)(\w)/g, (_, pre, ch) => pre + ch.toUpperCase());
  }
  // "Then" opening a sentence only orders it after the one before ("Create a Heartwood token. Then this card gets +X/+0 …", "Then each
  // creature you control becomes a Phyrexian …" — Breach the Multiverse). "Then if" is a condition and is left for its own handling. (Not
  // inside a quoted ability, whose words are granted as written.)
  oracle = oracle.replace(/(^|\.\s+)Then\s+(?!if\b)(\w)/gm, (whole, pre, ch, offset, full) =>
    (full.slice(full.lastIndexOf('\n', offset) + 1, offset + 1).split('"').length - 1) % 2 ? whole : pre + ch.toUpperCase());

  // "Lands you control gain all basic land types until end of turn" (Energybending) is the "are every basic land type in addition to their
  // other types" of Prismatic Omen.
  oracle = oracle.replace(/\b(gains?|ha(?:s|ve)) all basic land types\b/gi,
    (_, verb) => `${/s$/i.test(verb) ? 'is' : 'are'} every basic land type in addition to ${/s$/i.test(verb) ? 'its' : 'their'} other types`);
  // "As long as this creature has an ice counter on it, prevent all combat damage it would deal and it has defender" (Woolly Razorback):
  // the prevention is not a characteristic.
  oracle = oracle.replace(/^(As long as [^,\n]+,)\s*prevent all (?:combat )?damage (?:it|this (?:creature|card|permanent)) would deal and (?=it (?:has|gets)\b)/gim, '$1 ');

  oracle = _ownTypeAsSelf(oracle, permanent);   // "this Gizmo": the card's own subtype, whatever it is
  // Normalize "this [card-type]" to "this card" so self-reference detection works for all card types. e.g. "this enchantment becomes..."
  // (Daxos' Torment), "this artifact gains...", etc. Skip "this creature" and "this permanent" — those are already handled as self-refs.
  // ("{1}{R}: This Spacecraft gets +2/+0 …" — Debris Field Crusher: a fired ability's pseudo-permanent has no subtype for _ownTypeAsSelf.)
  oracle = oracle.replace(/\bthis\s+(enchantment|artifact|land|planeswalker|battle|vehicle|spacecraft|instant|sorcery|case)\b/gi, 'this card');
  // "This Equipment becomes a 2/1 Construct artifact creature …" (Dancing Sword): the same, for a subtype word, where the permanent itself
  // is what changes.
  oracle = oracle.replace(/\bthis\s+(?:equipment|aura)\s+(?=becomes?\b)/gi, 'this card ');

  // Normalize common contractions so regex patterns work uniformly
  for (const [short, full] of [["it's", 'it is'], ["that's", 'that is'], ["they're", 'they are'], ["what's", 'what is'],
    ["here's", 'here is'], ["there's", 'there is']]) oracle = oracle.replace(new RegExp(`\\b${short}\\b`, 'gi'), full);

  // "Creatures you control of the chosen type get +1/+1. As long as you have the city's blessing, they also have vigilance." (Radiant
  // Destiny): "they" are the subject of the sentence before.
  oracle = oracle.replace(/(^|\n)([^.\n]+?)(\s+gets?\s+[+-]\d+\/[+-]\d+\.\s+)As long as ([^,.\n]+), they also (have|gain) ([^.\n]+)\./gi,
    // (On a line of its own: a condition belongs to every effect of its line.)
    (_, pre, subject, boost, cond, verb, what) => `${pre}${subject}${boost.trimEnd()}\n${subject} ${verb} ${what} as long as ${cond}.`);

  // "Ferocious — That creature also gains trample …" (Temur Battle Rage): "that creature also" is the pronoun "that creature"; with "also"
  // left in it read as every creature.
  oracle = oracle.replace(/\b(that (?:creature|permanent|land|artifact|enchantment|planeswalker)) also (?=(?:gains?|gets?|has)\b)/gi, '$1 ');

  // "Choose target Human or artifact an opponent controls. For as long as this creature remains on the battlefield, gain control of that
  // permanent, …" (Opportunistic Dragon): the permanent taken is the target just chosen, so its restriction goes where the pronoun stood.
  oracle = oracle.replace(/(^|\n)Choose (target [^.\n"]+)\.\s+([^.\n"]*?\bgain control of )that (?:permanent|creature|artifact|land)\b/gi,
    (_, pre, chosen, lead) => pre + lead.charAt(0).toUpperCase() + lead.slice(1) + chosen);

  oracle = _dropJoinedAction(oracle);
  // "Untap all attacking creatures. They gain trample …" → "All attacking creatures gain trample …"
  oracle = _resolveTheyPronoun(oracle);
  // Text read as a Saga's: the card's own, or a Saga's it now has as a copy (Thespian's Stage copying Urza's Saga, opts.isSaga from
  // _reParseAfterTextChange), whose chapters wait for this permanent's own lore counters.
  const _readsAsSaga = !!opts.isSaga || !!(permanent._sagaChapterThresholds && permanent._sagaChapterThresholds.size > 0);
  if (permanent.isSpell) oracle = _resolveItPronoun(oracle);
  // A Saga chapter happens once, as a spell does: "III — Return target creature card from your graveyard to the battlefield …. That
  // creature is an Angel Warrior in addition to its other types." (Ascent of the Worthy) is about the creature just returned.
  else if (_readsAsSaga) {
    oracle = oracle.split('\n').map(line => /^[IVXLC]+(?:\s*,\s*[IVXLC]+)*\s*\u2014/.test(line) ? _resolveItPronoun(line) : line).join('\n');
  }

  // A card that calls itself he / she: "he's", "she is", "he has", "she loses" … read "this card …". Not on an Aura or
  // Equipment, where the pronoun is the permanent it is attached to.
  if (!isAuraCard && !isEquipmentCard) {
    oracle = oracle.replace(/\b(?:[Hh]e|[Ss]he)'s\b/g, 'this card is')
      .replace(/\b[Hh]e\s+(is|has|gains?|loses?|gets?|becomes?|can't|doesn't|isn't)\b/g, 'this card $1')
      .replace(/\b[Ss]he\s+(is|has|gains?|loses?|gets?|becomes?|can't|doesn't|isn't)\b/g, 'this card $1');
    // "put a +1/+1 counter on this card and he gains flying" (Machine Man): two things happen to the same card, so the second is a sentence
    // of its own.
    oracle = oracle.replace(/\b(on this card) and this card (gains?|gets?|has|becomes?)\b/gi, '$1. This card $2');
    // "on him" / "on her" → "on it" for counter references
    oracle = oracle.replace(/\bon him\b/gi, 'on it');
    oracle = oracle.replace(/\bon her\b/gi, 'on it');
  }

  // Rewrite "+X/+X, where X is the number of [DESC]" → "+1/+1 for each [DESC]" so the existing for-each pipeline handles it (Jodah, the
  // Unifier and similar cards).
  oracle = _normalizeWhereXIs(oracle);
  // "Each creature gets twice -X/-X" (Nuclear Fallout), X already filled in: the doubled boost.
  oracle = oracle.replace(/\b(gets?)\s+twice\s+([+-])(\d+)\/([+-])(\d+)/gi, (m, verb, s1, a, s2, b) => `${verb} ${s1}${2 * a}/${s2}${2 * b}`);

  // ---- Layer 4 + 7b: "As long as [self] isn't on the battlefield, it's a [P/T] [type] creature
  // in addition to its other types." (Grist, the Hunger Tide). A static ability that functions OUTSIDE the battlefield (CR 604.3), making
  // the card a creature in the command zone / graveyard / exile — which is what lets it serve as a commander. This must run BEFORE the "As
  // long as …" condition rewrite (Pattern A) and addTypeRegex: those would otherwise drop the unrecognized "isn't on the battlefield"
  // condition and emit an unconditional self-effect that wrongly turns the ON-battlefield permanent into a 1/1. We emit our own zone-scoped
  // effects (appliesToNonBattlefieldZones + zoneCardsOnly so evaluateZoneCard picks them up but the battlefield permanent never does) and
  // strip the sentence so nothing downstream re-parses it.
  const offBfTypeRegex = /as long as (?:this card|this permanent|it)\s+(?:isn'?t|is not)\s+on the battlefield,?\s+it(?:'s| is)\s+(?:an?\s+)?(.+?)\s+in addition to its other types\.?/i;
  const offBfMatch = oracle.match(offBfTypeRegex);
  if (offBfMatch) {
    const offBfText = offBfMatch[1].trim();          // e.g. "1/1 Insect creature"
    const offParsed = parseBecomesType(offBfText);
    const offZoneFlags = { appliesToNonBattlefieldZones: true, zoneCardsOnly: true };
    const offCtx = { isSelf: true, isTargeted: false, fn: null, selfAffect: true };
    const offDesc = `It's a ${offBfText} while it isn't on the battlefield.`;
    const offPt = offBfText.match(/(\d+)\/(\d+)/);
    if (offParsed.types.length || offParsed.subtypes.length) {
      pushEff('4', EFFECT_TYPE.ADD_TYPE, { types: offParsed.types, subtypes: offParsed.subtypes }, offCtx, offDesc, offZoneFlags);
    }
    if (offPt) {
      pushEff('7b', EFFECT_TYPE.SET_PT, { power: parseInt(offPt[1]), toughness: parseInt(offPt[2]) }, offCtx, offDesc, offZoneFlags);
    }
    // Strip the consumed sentence so Pattern A / addTypeRegex don't re-emit it unflagged. Its line stays, emptied: every later line keeps its
    // index (Grist, the Hunger Tide's loyalty abilities moved up a line when the empty line was taken out).
    oracle = oracle.replace(offBfTypeRegex, '');
  }

  // Saga chapter lore counter conditions: before stripping em-dash prefixes, detect saga chapter lines and store their thresholds by line
  // index. After all condition parsing, these will be injected into _lineConditionMap.
  const _sagaLineThresholds = new Map(); // lineIndex → minLoreThreshold
  const _sagaLineChapters = new Map(); // lineIndex → its chapter numbers
  if (_readsAsSaga) {
    const chapterRegex = /^([IVXLC]+(?:\s*,\s*[IVXLC]+)*)\s*\u2014/;
    const oLines = oracle.split('\n');
    for (let li = 0; li < oLines.length; li++) {
      const cm = oLines[li].match(chapterRegex);
      if (cm) {
        const numerals = cm[1].split(',').map(s => s.trim());
        const values = numerals.map(n => ROMAN_MAP[n]).filter(v => v !== undefined);
        if (values.length > 0) { _sagaLineThresholds.set(li, Math.min(...values)); _sagaLineChapters.set(li, values); }
      } else if (/^\s*\u2022/.test(oLines[li]) && _sagaLineThresholds.has(li - 1)) {
        // "I, II — Choose one — / • … / • …" (Life of Toshiro Umezawa): the modes are the chapter's and wait for its lore counter too.
        _sagaLineThresholds.set(li, _sagaLineThresholds.get(li - 1));
        _sagaLineChapters.set(li, _sagaLineChapters.get(li - 1));
      }
    }
  }

  // Class enchantment level conditions: detect "{cost}: Level N" lines by line index. These will be injected into _lineConditionMap so
  // effects are gated by class level.
  const _classLineThresholds = new Map(); // lineIndex → requiredLevel
  if (permanent._classLevelThresholds && permanent._classLevelThresholds.size > 0) {
    const levelLineRegex = /^[{][^}]*[}].*:\s*Level\s+(\d+)\s*$/i;
    const oLines = oracle.split('\n');
    let currentLevel = 1;
    for (let li = 0; li < oLines.length; li++) {
      const lm = oLines[li].match(levelLineRegex);
      if (lm) currentLevel = parseInt(lm[1], 10);   // (the level-up line itself is marked with its level)
      _classLineThresholds.set(li, currentLevel);   // an ability line belongs to currentLevel
    }
  }

  // Leveler (Level up) creature conditions: detect "LEVEL N-M" / "LEVEL N+" lines by line index. Track which oracle lines are structural
  // (LEVEL headers, P/T lines) vs ability lines. Ability lines get conditions based on level counter being in the right bracket. P/T lines
  // get special handling to generate SET_PT effects.
  const _levelerLineData = new Map(); // lineIndex → { bracket, isStructural, isPT, power, toughness }
  const _levelerBrackets = []; // { min, max, ptLineIdx, power, toughness }
  let _isLeveler = false;
  if (permanent._levelerData) {
    _isLeveler = true;
    const oLines = oracle.split('\n');
    const levelLineRegex = /^LEVEL\s+(\d+)([+-])(\d*)$/i;
    const ptRegex = /^(\*|\d+)\/(\*|\d+)$/;
    let currentBracketIdx = -1; // -1 = base level (before first LEVEL line)
    let foundLevelUp = false;

    for (let li = 0; li < oLines.length; li++) {
      const line = oLines[li].trim();

      // Check for "Level up {cost}" line
      if (!foundLevelUp && /^Level up\s+\{/i.test(line)) {
        foundLevelUp = true;
        // This is the level up activation line — always active, bracket -1 (base)
        _levelerLineData.set(li, { bracket: -1, isStructural: false, isPT: false, isLevelUp: true });
        continue;
      }

      // Check for "LEVEL N-M" or "LEVEL N+" header
      const levelMatch = line.match(levelLineRegex);
      if (levelMatch) {
        const minLevel = parseInt(levelMatch[1], 10);
        const op = levelMatch[2];
        const maxLevel = op === '+' ? Infinity : parseInt(levelMatch[3], 10);
        currentBracketIdx = _levelerBrackets.length;
        _levelerBrackets.push({ min: minLevel, max: maxLevel, ptLineIdx: -1, power: null, toughness: null });
        _levelerLineData.set(li, { bracket: currentBracketIdx, isStructural: true, isPT: false });
        continue;
      }

      // Check for P/T line within a bracket
      if (currentBracketIdx >= 0) {
        const ptMatch = line.match(ptRegex);
        if (ptMatch && _levelerBrackets[currentBracketIdx].power === null) {
          const p = ptMatch[1] === '*' ? 0 : parseInt(ptMatch[1], 10);
          const t = ptMatch[2] === '*' ? 0 : parseInt(ptMatch[2], 10);
          _levelerBrackets[currentBracketIdx].power = p;
          _levelerBrackets[currentBracketIdx].toughness = t;
          _levelerBrackets[currentBracketIdx].ptLineIdx = li;
          _levelerLineData.set(li, { bracket: currentBracketIdx, isStructural: true, isPT: true, power: p, toughness: t });
          continue;
        }
      }

      // Regular ability line — if we're in a bracket, mark it
      if (currentBracketIdx >= 0 && line) _levelerLineData.set(li, { bracket: currentBracketIdx, isStructural: false, isPT: false });
    }
  }

  // Spacecraft station conditions: detect "N+ | ability" lines and "Station" keyword line. Uses the parsed _spacecraftData to map oracle
  // line indices to charge counter thresholds.
  // Cumulative: charge counters >= N means the ability is active.
  const _spacecraftLineData = new Map(); // lineIndex → { min, isKeyword }
  let _isSpacecraft = false;
  if (permanent._spacecraftData) {
    _isSpacecraft = true;
    const oLines = oracle.split('\n');
    const stationAbilityRegex = /^(\d+)\+\s*\|\s*(.+)$/;
    let foundStationKeyword = false;
    let currentStationMin = -1; // track current threshold for subsequent lines

    for (let li = 0; li < oLines.length; li++) {
      const line = oLines[li].trim();

      // Check for "Station" keyword line
      if (!foundStationKeyword && /^Station$/i.test(line)) {
        foundStationKeyword = true;
        _spacecraftLineData.set(li, { min: 0, isKeyword: true });
        continue;
      }

      // Only process lines after the Station keyword
      if (!foundStationKeyword) continue;

      // Check for "N+ | ability" line
      const m = line.match(stationAbilityRegex);
      if (m) {
        currentStationMin = parseInt(m[1], 10);
        _spacecraftLineData.set(li, { min: currentStationMin, isKeyword: false });
      } else if (currentStationMin >= 0 && line) {
        // Subsequent line after a N+ | line inherits the same threshold
        _spacecraftLineData.set(li, { min: currentStationMin, isKeyword: false });
      }
    }
  }

  // --- Inline comma-separated choice normalization ---
  // "choose first strike, vigilance, or lifelink. Creatures you control gain that ability until end of turn." (Angelic Skirmisher's
  // ability, fired) becomes "Choose one —" with one bullet per choice, so the bullet-based modal system below picks it up. Only a choice of
  // abilities or qualities: every item a keyword ("rampage 3") or a bare card type ("Choose artifact or enchantment.", Season of Gathering).
  // A choice of objects or of anything else is no mode: "You choose a creature or planeswalker card from it" (The Cruelty of Gix), "choose
  // one or both" (Mikey & Mona), "Choose left or right" (Aminatou), "choose odd or even" (Twins of Discord), "choose a creature with power 2
  // or less" (Unstable Glyphbridge), "a player or planeswalker" (Tahngarth), "up to one target Mount or Vehicle" (Alacrian Armory).
  // On a permanent the line maps (conditions, chapters, levels, modes) count printed lines, so the card's own text keeps its line count: a
  // triggered or activated ability's choice is left for the ability, whose modes are chosen once it is fired (the card then carries none of
  // them), and a static line's modes go on lines added after the printed ones, its own line left empty.
  let _inlineChoiceAppendedFrom = null;
  {
    const inlineChoiceRegex = /^(.*?\bchoose\s+)([\w\s]+(?:,\s*[\w\s]+)*,?\s+or\s+[\w\s]+?)(\.\s*)(.+)$/i;
    const isChoiceItem = (item) => {
      const w = item.toLowerCase();
      if (/^(?:non)?(?:artifact|creature|enchantment|land|planeswalker|instant|sorcery|battle)$/.test(w)) return true;
      const pk = w.match(/^(.+?)\s+(\d+|x)$/);
      return KEYWORD_SET.has(w) || !!(pk && KEYWORD_SET.has(pk[1]));
    };
    const onTheCard = !permanent.isSpell && !permanent.isManualEffect && !permanent.abilitySourceId;
    const oLines = oracle.split('\n');
    const rebuilt = [], appended = [];
    let didRewrite = false;
    for (const line of oLines) {
      // A spell's "Target creature gains your choice of lifelink or indestructible until end of turn." (Orcish Medicine): one mode per
      // item, as a fired ability gets one option per item.
      const choiceOf = permanent.isSpell && /\byour choice of\b/i.test(line) && !line.includes('"') ? _yourChoiceOfOptions(line.trim()) : null;
      if (choiceOf) {
        rebuilt.push('Choose one —', ...choiceOf.map(o => '• ' + o));
        didRewrite = true;
        continue;
      }
      const m = line.trim().match(inlineChoiceRegex);
      // "choose flying or indestructible at random" (Blitzwing, Adaptive Assailant): the choice is still between the two.
      const choiceStr = m ? m[2].trim().replace(/\s+at random$/i, '') : '';
      const choices = choiceStr.split(/,\s*(?:or\s+)?|\s+or\s+/).map(s => s.trim()).filter(Boolean);
      if (m && choices.length >= 2 && choices.every(isChoiceItem)) {
        if (onTheCard && (_isTriggeredSentence(line.trim()) || /:/.test(m[1].replace(/"[^"]*"/g, '')))) { rebuilt.push(line); continue; }
        // m[1] = prefix ending with "choose ", m[4] = rest of the sentence (the actual effect)
        // (A mode of Season of Gathering's own: each choice is that mode, for its {P}.)
        const paws = (m[1].match(/^(?:\{P\})+\s*—\s*/) || [])[0];
        const modes = paws ? [] : ['Choose one —'];
        const rest = m[4].trim();
        for (const choice of choices) {
          // Substitute the choice into the rest of the sentence: "that ability" / "gain it" / "gains it"
          let modeLine = rest.replace(/\bthat ability\b/gi, choice).replace(/\bgains?\s+it\b/gi, `gains ${choice}`)
            .replace(/\bget\s+it\b/gi, `get ${choice}`);
          // If none of the above matched, just append the choice
          if (modeLine === rest) modeLine = rest + ' (' + choice + ')';
          modes.push((paws || '• ') + modeLine);
        }
        if (onTheCard) { rebuilt.push(''); appended.push(...modes); } else rebuilt.push(...modes);
        didRewrite = true;
        continue;
      }
      rebuilt.push(line);
    }
    if (appended.length) { _inlineChoiceAppendedFrom = rebuilt.length; rebuilt.push(...appended); }
    if (didRewrite) oracle = rebuilt.join('\n');
  }

  // --- A spell's d20 table ---
  // "Roll a d20. / 1—9 | Tap all creatures your opponents control. / 10—19 | … / 20 | …" (Cone of Cold, Overwhelming Encounter, Power of
  // Persuasion): one row happens, the one the roll gives. The rows are read as the spell's modes, "choose one", so the Modes pop-up picks
  // the roll; read as plain lines, every row applied at once. (A permanent's rows wait for its ability to be fired, see _d20Rows.) The mode
  // keeps its range for the pop-up ("1—9 | …"); the range is dropped from what is parsed.
  const _D20_SPELL_ROW_RE = /^\s*\d+(?:\s*[—–-]\s*\d+|\+)?\s*\|\s*/;
  let _isD20Spell = false;
  if (/\b(?:instant|sorcery)\b/i.test(card.type_line || '') && /\broll a d20\b/i.test(oracle)) {
    const ls = oracle.split('\n');
    const first = ls.findIndex(l => _D20_SPELL_ROW_RE.test(l));
    if (first > 0 && ls.filter(l => _D20_SPELL_ROW_RE.test(l)).length >= 2 && /\broll a d20\b/i.test(ls.slice(0, first).join('\n'))) {
      const rebuilt = ls.slice(0, first);
      rebuilt.push('Choose one —');
      for (const l of ls.slice(first)) rebuilt.push(_D20_SPELL_ROW_RE.test(l) ? '• ' + l.trim() : l);
      oracle = rebuilt.join('\n');
      _isD20Spell = true;
      if (permanent) permanent.isD20Spell = true;
    }
  }

  // --- Modal spell preprocessing ---
  // Detects modal spells (Choose one/two/three, Spree, Tiered, pawprint modes) and strips header lines + mode prefixes so downstream
  // parsers see clean effect text. Must run BEFORE em-dash stripping since Spree/Tiered/pawprint prefixes contain {. Tracks mode indices so
  // effects can be tagged with modalModeIndex for ordering + toggling.
  // Not the anchor words of "As this enchantment enters, choose Jeskai or Temur." (CR 614.12c): each line is an ability the permanent has
  // only if its word was chosen (perm.chosenSide, read live), so the word goes and the line waits for it, as a Class level's does.
  const _sideLines = new Map(); // lineIndex → anchor word
  if (permanent._sideData && !permanent.isSpell && !permanent.isManualEffect) {
    oracle = oracle.split('\n').map((line, li) => {
      const word = permanent._sideData.words.find(w => _sideLineRe(w).test(line));
      if (!word) return line;
      _sideLines.set(li, word);
      return line.replace(_sideLineRe(word), '');
    }).join('\n');
  }
  // ("… it becomes your choice of a 3/3 creature with flying, …": what it becomes is read live, _formsOf.)
  if (!permanent.isSpell && !permanent.isManualEffect) oracle = oracle.replace(_FORM_LINE_RE, 'As this card enters, choose.');
  // "Domain — For each basic land type among lands you control, this creature has landwalk of that type" (Magnigoth Treefolk): one keyword for
  // each type, each with a condition of its own.
  oracle = oracle.replace(/\bfor each basic land type among lands you control, (this [\w-]+) has landwalk of that type\b/gi, (_, self) => {
    const each = Object.keys(BASIC_LAND_MANA).map(t => `has ${t.toLowerCase()}walk as long as you control ${/^[aeiou]/i.test(t) ? 'an' : 'a'} ${t}`);
    return `${self} ${each.slice(0, -1).join(', ')}, and ${each[each.length - 1]}`;
  });
  // (No landwalk before the land type is chosen: Traveler's Cloak, Giant Slug.)
  oracle = oracle.replace(/\b(ha(?:s|ve)|gains?) landwalk of the chosen type\b/gi, '$1 no landwalk yet');
  // "As this Aura enters, choose a creature. Enchanted creature is a copy of the chosen creature" (Metamorphic Alteration): the copy picker.
  oracle = oracle.replace(/^(As this [^.\n]* enters, )choose an? (creature|permanent)\.([^]*?)\b(Enchanted (?:creature|permanent)) is a copy of the chosen \2\b/im, '$1choose.$3$4 becomes a copy of a $2');
  // "As this Equipment becomes attached to a creature, choose an exiled creature card used to craft this Equipment. Equipped creature is a copy
  // of the last chosen card" (Dinosaur Headdress): the copy picker over the cards exiled with it, as its craft materials are.
  oracle = oracle.replace(/^(As this \w+ becomes attached to an? \w+, )choose an exiled (\w+) card used to craft (this \w+)\.([^]*?)\b(Equipped \w+) is a copy of the last chosen card\b/im, '$1choose.$4$5 becomes a copy of a $2 card exiled with $3');
  // "As this creature enters, choose another creature you control" / "When Zenos yae Galvus enters, choose a creature an opponent controls",
  // then "the chosen creature": the reference picker, on the card, or on the ability when that is what chooses.
  {
    const chooses = /\bas this [^.\n]* enters, (?:you may )?choose (?:an?|(another)) ((?:[a-z]+ )?(?:creature|permanent)\b(?! types?\b)[^.\n]*)\./i.exec(oracle)
      || (permanent.isManualEffect && /^choose (?:an?|(another)) ((?:[a-z]+ )?(?:creature|permanent)\b[^.\n]*)\./i.exec(oracle));
    if (chooses && /\bthe chosen (?:creature|permanent)\b/i.test(oracle.slice(chooses.index + chooses[0].length))) {
      permanent._refPick = { filter: chooses[2].trim().toLowerCase(), isTarget: false, excludeSource: !!chooses[1], live: true, label: 'Chosen ' + (/^\w+/.exec(chooses[2].match(/creature|permanent/i)[0])[0].toLowerCase()) };
    }
  }
  let _isModalSpell = false;
  const _modalModeLineMap = new Map(); // cleaned line index → modal mode index (0-based)
  const _modalHeaderLines = [];        // the header lines dropped below, in order (read only by the sweep's line check)
  {
    const oLines = oracle.split('\n');
    // Detect modal header: "Choose one/two/three/N", "Choose one or both", "Spree", "Tiered", or pawprint "Choose up to N {P}".
    // "Choose up to one other target creature. …" (Glamer Gifter) picks objects, not modes.
    // ("Delirium — Choose one. If there are …": Let's Play a Game.)
    const headOf = (l) => /^choose\b/i.test(l.trim()) ? l.trim() : _stripAbilityWord(l.trim());
    const isModalHeader = (l) => /^(?:choose\s+(?:one|two|three|four|five|six|x|\d+|any number|up to\b|one or (?:both|more)\b)|spree\b|tiered\b)/i.test(headOf(l))
      && !/^choose\s+(?:up to\s+)?(?:\w+|any number of)\s+(?:(?:other|another)\s+)?target\b/i.test(headOf(l))
      // "Choose any number of creatures target player controls. …" (Cultural Exchange) likewise.
      && !/^choose\s+(?:up to\s+)?(?:\w+|any number of)\s+(?:(?:other|another)\s+)?(?:[\w-]+\s+)?(?:creatures?|permanents?|lands?|artifacts?|enchantments?|planeswalkers?|players?|opponents?)\b/i.test(headOf(l));
    const hasModalHeader = oLines.some(l => isModalHeader(l));
    // Also detect by bullet/mode prefix patterns even without explicit header
    const hasModePrefixes = oLines.some(l => /^\s*(?:\u2022|(?:\+\s*)?{[^}]*}\s*[\u2014—])/m.test(l));
    if (hasModalHeader || hasModePrefixes) {
      _isModalSpell = true;
      permanent.isModalSpell = true;
      // How many may be chosen: _modalRule. "If …, you may choose both instead" is seen to below, once the condition readers are there.
      const headerLine = oLines.find(l => isModalHeader(l)) || '';
      const rule = permanent.modalRule = _modalRule(headerLine);
      // Entwine lets one choose every mode (CR 702.42a).
      if (/\bentwine\b/i.test(card.oracle_text || '')) Object.assign(rule, { min: 1, max: Infinity, words: 'one or more' });
      permanent.modalMaxActive = typeof rule.max === 'number' ? rule.max : Infinity;
      permanent.modalRepeatable = rule.repeat;
      rule.costs = [];
      const _modalModeTexts = []; // raw mode text for popup display
      const cleaned = [];
      let modeIdx = 0;
      for (const line of oLines) {
        const trimmed = line.trim();
        // Skip modal header lines entirely (no layer effects)
        if (isModalHeader(trimmed)) { _modalHeaderLines.push(trimmed); continue; }
        let modeText = null;
        // Strip bullet "• " prefix (standard modal: "• Creatures you control get +2/+0...")
        if (trimmed.startsWith('\u2022')) {
          const afterBullet = trimmed.slice(1).trim();
          // Some bullets have named modes: "• Cure — {0} — effect" For Tiered, strip the "ModeName — {cost} — " prefix (The name may be
          // several words: "Galian Beast", "Meteor Strikes", "Cross-Slash".)
          const tieredPrefix = afterBullet.match(/^[A-Z][\w'-]*(?:\s+[A-Z][\w'-]*)*(?:\+*)\s*[\u2014—]\s*(?:\{[^}]*\})+\s*[\u2014—]\s*/);
          modeText = tieredPrefix ? afterBullet.slice(tieredPrefix[0].length) : afterBullet;
        }
        // Strip Spree mode prefix: "+ {cost} — effect" or "+{cost} — effect"
        if (!modeText) {
          const spreeMatch = trimmed.match(/^\+\s*(\{[^}]*\}(?:\{[^}]*\})*)\s*[\u2014—]\s*(.*)/);
          if (spreeMatch) modeText = spreeMatch[2];
        }
        // Strip pawprint mode prefix: "{P}+ — effect" (one or more {P} then em-dash)
        if (!modeText) {
          const pawprintMatch = trimmed.match(/^((?:\{P\})+)\s*[\u2014—]\s*(.*)/);
          if (pawprintMatch) { modeText = pawprintMatch[2]; rule.costs[modeIdx] = pawprintMatch[1].length / 3; }
        }
        // Strip Tiered non-bullet format: "ModeName — {cost} — effect"
        if (!modeText && hasModalHeader) {
          const tieredMatch = trimmed.match(/^[A-Z]\w*(?:\+*)\s*[\u2014—]\s*(?:\{[^}]*\})+\s*[\u2014—]\s*(.*)/);
          if (tieredMatch) modeText = tieredMatch[1];
        }
        if (modeText !== null) {
          // This is a mode line — record its cleaned line index → mode index
          _modalModeLineMap.set(cleaned.length, modeIdx);
          _modalModeTexts.push(modeText);
          cleaned.push(_isD20Spell ? modeText.replace(_D20_SPELL_ROW_RE, '') : modeText);
          modeIdx++;
        } else {
          // Keep other lines as-is (non-mode content)
          cleaned.push(trimmed);
        }
      }
      permanent.modalModeTexts = _modalModeTexts;
      oracle = cleaned.join('\n');
    }
  }

  // Note: "target player" is NOT normalized to "you control" — individual parsers
  // set _targetsChosenPlayer on the permanent when they produce a target-player effect, and the UI shows a dropdown to select the
  // beneficiary at that point.

  // Only a condition's words are to be read (_readBoardCondition, cards-text-utils.js): the "if" of a triggered ability.
  if (permanent._conditionWords) return _parseCondition(permanent._conditionWords);
  // A static ability of a permanent whose condition the board cannot show is asked with a toggle on the permanent, as a spell's is. Like
  // every toggle it starts at No. The token for the label's toggle (a label asked before keeps its slot), or null when all are taken.
  const _askStatic = (label) => {
    for (let n = 1; n <= MAX_BRANCH_TOGGLES; n++) {
      const key = 'additionalCostLabel' + (n > 1 ? n : '');
      if (!permanent[key] || permanent[key] === label) {
        permanent[key] = label;
        return `[additional cost ${n > 1 ? n + ' ' : ''}paid]`;
      }
    }
    return null;
  };
  if (permanent.modalRule && permanent.modalRule.instead) _setModalRule(permanent, _modalHeaderLines[0], _parseCondition);
  const _askUnread = (line, li) => {
    if (!/\bas long as\b/i.test(line) || _sagaLineThresholds.has(li)) return line;
    if (_isTriggeredSentence(line.trim()) || /:/.test(line.replace(/"[^"]*"/g, '').replace(/\{[^}]+\}/g, ''))) return line;
    // (A draft and the casting of the card itself are over once it is on the battlefield: Archdemon of Paliano, Asmoranomardicadaistinaculdacar.)
    if (/\bduring the draft\b|\bto cast this (?:spell|card)\b/i.test(line)) return line;
    const asked = (cond) => {
      // Not a devotion count (the Theros gods') or the top card of your library (Conspicuous Snoop), which the engine reads itself, nor what
      // goes on for a moment only ("While voting", "While an opponent is searching their library").
      if (/^your devotion\b|^the top card of your library\b|\badditional cost (?:\d+ )?(?:not )?paid\b|^voting$|\bis (?:choosing|searching)\b/i.test(cond)) return null;
      if (_parseCondition(cond)) return null;
      const ask = (words) => _askStatic(words.charAt(0).toUpperCase() + words.slice(1));
      // "it is your turn and you've sacrificed a nontoken permanent this turn" (Evendo Brushrazer), "you control a land creature or a land
      // entered the battlefield under your control this turn" (Earth Rumble Wrestlers): only the part the board does not show is asked.
      const part = cond.match(/^(.+?) (and|or) ((?:you(?:'ve| have(?:n't)?)|an? [\w ]+ entered)\b.*)$/i);
      if (!part || !_parseCondition(part[1])) return ask(cond);
      const token = ask(part[3]);
      return token && `${part[1]} ${part[2]} ${token}`;
    };
    return line.replace(/(^|\. )(As long as )([^,\n"]+)(?=, )/g, (whole, start, lead, cond) => {
      const token = asked(cond);
      return token ? start + lead + token : whole;
    }).replace(/(?<!\bfor)( as long as )([^.,;\n"]+)/g, (whole, lead, cond, at, full) => {
      const token = !_insideQuote(full, at) && asked(cond);
      return token ? lead + token : whole;
    });
  };
  // A Saga chapter happens once, as a spell does, so on a chapter line that names a target, "it" and "that creature" are that target, not
  // the Saga (the Saga pass before the spell block, and "gain control of that creature"). Whether a text position is on a chapter's line:
  const _onSagaChapterLine = (pos) => _sagaLineThresholds.size > 0 && !permanent.isSpell && !permanent.isManualEffect
    && _sagaLineThresholds.has(oracle.slice(0, pos).split('\n').length - 1);
  // "I — This Saga deals 4 damage to target creature an opponent controls. At the beginning of the next combat this turn, gain control of
  // that creature until end of turn. Untap it. It gains haste until end of turn." (The Wrath of Khan): a delayed trigger the chapter sets
  // up, and the rest of its line is part of it. Whether that combat has begun cannot be read off the board, so it is asked, No to begin
  // (Conor, 2026-10-11: never assumed). The toggle for an effect at pos, or null when no such sentence comes before it on its line.
  const _NEXT_COMBAT_RE = /(?:^|[.;]\s+)At the beginning of (?:the )?next combat(?: this turn)?,\s/i;
  const _nextCombatToggleAt = (pos) => {
    const ls = oracle.lastIndexOf('\n', pos - 1) + 1;
    if (!_NEXT_COMBAT_RE.test(oracle.slice(ls, pos))) return null;
    const token = _askStatic('The next combat has begun');
    return token ? _parseCondition(token) : null;
  };
  // Adds cond to what an effect already waits for (asked: cond is a toggle).
  const _andCond = (eff, cond, asked) => {
    const prev = eff.asLongAsCondition;
    if (prev === cond) return;
    if (!prev) { eff.asLongAsCondition = cond; return; }
    const both = (state, allStates) => cond(state, allStates) && prev(state, allStates);
    if (asked || prev._toggle) both._toggle = true;
    if (cond._lasts || prev._lasts) both._lasts = true;
    if (cond._chapter || prev._chapter) both._chapter = cond._chapter || prev._chapter;
    both._words = `${prev._words || ''} and ${cond._words || ''}`;
    eff.asLongAsCondition = both;
  };
  // "Max speed — This creature gets +1/+1 and has menace." (Gastal Raider), "Max speed — If a source you control would deal damage …" (Far
  // Fortune, End Boss): unlike the ability words stripped below, "Max speed" is a condition (CR 702.179). Not of a triggered or activated
  // ability (Muraganda Raceway), which stays there to be fired: whoever fires it has max speed.
  if (!permanent.isSpell && !permanent.isManualEffect) {
    oracle = oracle.replace(/^Max speed [\u2014—] ([^\n]+)$/gim, (whole, body) =>
      _isTriggeredSentence(body) || /^[^."]*:\s/.test(body) ? whole : `As long as you have max speed, ${body}`);
  }
  // Keywords that say when a permanent is a creature, written out; the keyword stays among its abilities either way (_keywordLines).
  // "Living metal": during its controller's turn it is an artifact creature too (CR 702.161a). "Impending 4—{1}{G}{G}": no creature while its
  // impending cost was paid and it has a time counter on it (CR 702.176a); the cost is asked, the counters are the player's.
  // "Solved — Creatures you control get +1/+0." (CR 702.169, 720.3): what a Case has once it is solved, which is asked. Its triggered and
  // activated abilities, and what is no continuous effect, are abilities it has then, so none of them can be used before.
  const _keywordLines = new Set();
  if (!permanent.isSpell && !permanent.isManualEffect) {
    oracle = oracle.split('\n').map((line, li) => {
      if (/^Living metal\b/i.test(line.trim())) { _keywordLines.add(li); return 'During your turn, this card is an artifact creature in addition to its other types.'; }
      if (/^Impending \d+\s*[\u2014\u2013-]/i.test(line.trim())) {
        const token = _askStatic('Impending cost paid');
        if (!token) return line;
        _keywordLines.add(li);
        return `As long as ${token} and it has a time counter on it, this card isn't a creature.`;
      }
      if (/^Unleash\.?$/i.test(line.trim())) {
        const eff = pushEff('6', EFFECT_TYPE.ADD_ABILITY, { ability: "Can't block", isTrait: true, traitOnly: true }, { isSelf: true, isTargeted: false, fn: null, selfAffect: true },
          "Unleash: this creature can't block as long as it has a +1/+1 counter on it.");
        eff.asLongAsCondition = _parseCondition('this card has a +1/+1 counter on it');
        return line;
      }
      // What it was cast for, or how it entered, is asked: "Dash {1}{R}" (CR 702.109a), "Blitz {2}{G}" (702.152a), "Riot" (702.136a),
      // "Unearth {B}" (702.84a), and "Suspend 4\u2014{U}" of a creature card (702.62a).
      const keyword = (line.trim().match(/^(dash|blitz|unearth|suspend)\b(?=\s*(?:\{|\u2014|\d|X\b))|^(riot)\.?$/i) || [])[0];
      const paid = keyword && keyword.toLowerCase().replace('.', '');
      if (paid && (paid !== 'suspend' || (permanent.printedTypes || []).includes('Creature'))) {
        const token = _askStatic({ riot: 'Haste chosen for riot', unearth: 'Returned with unearth', suspend: 'Cast with suspend' }[paid] || `${capitalizeFirst(paid)} cost paid`);
        if (!token) return line;
        _keywordLines.add(li);
        return `As long as ${token}, this card has haste${paid === 'blitz' ? ' and "When this creature dies, draw a card."' : ''}.`;
      }
      // "Other Dogs you control have unleash" (Tesak, Judith's Hellhound): none with a +1/+1 counter on it can block (CR 702.98a).
      const unleashed = line.match(/^(Other|All)? ?([\w' -]+?)( you control)? have unleash\.?$/i);
      if (unleashed) return `${line.trim().replace(/\.$/, '')}. ${unleashed[1] || ''} ${unleashed[2]}${unleashed[3] || ''} with a +1/+1 counter on them can't block.`.replace(/\.\s+/, '. ');
      const solved = line.match(/^Solved [\u2014\u2013-] (.+)$/i), token = solved && _askStatic('This Case is solved');
      if (!token) return line;
      if (solved[1].includes('"')) _keywordLines.quotes = true;
      const isStatic = !_isTriggeredSentence(solved[1]) && !/^(?:you|if)\b/i.test(solved[1]) && !/^[^."]*:\s/.test(solved[1]) &&
        /^[^.,:"]+?\s(?:gets?|gains?|has|have|loses?|is|are|becomes?|can't)\b/i.test(solved[1]);
      return `As long as ${token}, ${isStatic ? solved[1] : `this card has "${solved[1].replace(/"/g, '\x06')}"`}`;
    }).join('\n');
  }

  // Strip ability words (flavor words before em dashes at the start of lines). E.g. "Jump — During your turn, this card has flying." →
  // "During your turn, this card has flying." Ability words have no rules meaning; the em dash separates them from the actual rules text.
  // Exclude lines with { before the em dash (those are activated ability costs, not ability words). Exclude lines where the em dash appears
  // inside a quoted string (e.g. "Ward—Pay 3 life,"). Loop to handle multiple prefixes: saga chapters + ability words, e.g. "I, II, III, IV
  // — Stampede! — Other creatures get +1/+0" → "Other creatures get +1/+0"
  // The spaces around the dash never include a newline: "At the beginning of your end step, choose one —" (Abiding Grace) ends its line, and
  // eating the newline after it moved every later line up one, out of step with the line maps.
  { let prev; do { prev = oracle; oracle = oracle.replace(_ABILITY_WORD_LINES_RE, ''); } while (oracle !== prev); }

  // Strip spacecraft station "N+ | " prefixes from oracle text so generic parsers see the ability text. E.g. "2+ | Other creatures you
  // control get +1/+1." → "Other creatures you control get +1/+1." The conditions were already captured in _spacecraftLineData above.
  if (_isSpacecraft) oracle = oracle.replace(/^\d+\+\s*\|\s*/gm, '');

  // "During your turn, " (Ahn-Crop Invader, Bilbo's Ring, Cloud) reads "As long as it is your turn, ", so the "As long as" patterns
  // handle it; "During your turn, as long as [X], …" reads "As long as it is your turn and [X], …". "During your turn, <A>. During
  // turns other than yours, <B>." (Angry Mob) is two conditions, so two lines: a condition belongs to every effect of its line.
  oracle = oracle.replace(/^(During your turn,[^.\n]*\.)[ \t]+(?=During turns other than yours,)/gim, '$1\n');
  // "During your main phase, each card in your graveyard has …" (Scotty, Miracle Worker), "During your end step, Warrior tokens you control have …"
  // (Zurgo, Thunder's Decree): the board shows whose turn it is, and the phase or step is asked (Conor, 2026-12-25).
  if (!permanent.isSpell && !permanent.isManualEffect) {
    oracle = oracle.replace(/^During your ((?:(?:pre|post)combat )?main phase|upkeep|draw step|combat(?: phase)?|end step), (?!you\b|players?\b)(?=[^.\n"]*?\b(?:has|have|gets?|is|are|can't|loses?)\b)/gim, (whole, when) => {
      const w = when.toLowerCase(), token = _askStatic(`It is ${/main/.test(w) ? 'a ' : /^combat$/.test(w) ? '' : 'the '}${w}`);
      return token ? `As long as it is your turn and ${token}, ` : whole;
    });
  }
  oracle = oracle.replace(/^During your turn,\s*as long as\s+/gim, 'As long as it is your turn and ');
  oracle = oracle.replace(/^During your turn,\s*/gim, 'As long as it is your turn, ');
  oracle = oracle.replace(/^During turns other than yours,\s*/gim, 'As long as it is not your turn, ');
  // Normalize "While " at start of line → "As long as " so existing condition parsers handle it
  oracle = oracle.replace(/^While\b/gim, 'As long as');

  // "If a creature card with flying was exiled with this creature's delve ability, this creature has flying." (Soulflayer): true while the
  // card is in exile, "Exiled with" it.
  oracle = oracle.replace(/^If (an? (?:creature )?card) with ([a-z ]+?) was exiled with (this [a-z]+)'s delve ability,/gim,
    'As long as $1 exiled with $3 has $2,');

  // Expansion: "<base sentence>. The same is true for <list>." — Odric / Death-Mask Duplicant.
  // Find a keyword ability mentioned in the base sentence, then emit N copies of the base sentence with each list item substituted for that
  // keyword (each on its own line so per-sentence conditions can be registered in _lineConditionMap independently).
  //
  // SKIP expansion when the base sentence starts with a trigger word ("When/Whenever/At"): for Odric's static parse the base sentence has
  // the "At the beginning of each combat," prefix and we want one triggered ability that produces multiple effects on fire, not 13 separate
  // static triggered abilities. After the user fires Odric's trigger, the pseudo-permanent's effectText (post-comma) no longer starts with
  // a trigger word, so expansion fires there and emits one ADD_ABILITY effect per keyword.
  // The printed line of each, and where its copies are: the line does something while any of them does.
  const _sameIsTrueLines = [];
  {
    const _EXPANDABLE_KEYWORDS = ['first strike', 'double strike', 'flying', 'deathtouch', 'haste', 'hexproof',
      'indestructible', 'lifelink', 'menace', 'reach', 'trample', 'vigilance',
      'skulk', 'fear', 'shadow', 'protection', 'landwalk', 'shroud', 'flash',
      'defender', 'horsemanship', 'flanking', 'phasing', 'banding', 'wither',
      'infect', 'prowess', 'intimidate'
    ];
    const _expSorted = [..._EXPANDABLE_KEYWORDS].sort((a, b) => b.length - a.length);
    // The copies go on lines of their own at the END of the text: the base sentence keeps its line, and every later line keeps its index
    // ("Equip {1}" after Eater of Virtue's "As long as a card exiled with this card has flying, … The same is true for …" was taken for a
    // conditional line and left out of the card's abilities).
    const _expandedLines = [];
    oracle = oracle.replace(/([^.\n]+?)\.\s*The same is true for\s+([^.\n]+?)\./gi, (match, baseSentence, listText, offset, whole) => {
        const trimmedBase = baseSentence.trim();
        // Skip expansion for static triggered abilities — they should expand at fire time instead.
        if (_isTriggeredSentence(trimmedBase)) return match;
        let items = listText.split(/\s*,\s*(?:and\s+)?|\s+and\s+/i).map(s => s.trim().replace(/\.+$/, '')).filter(Boolean);
        if (items.length === 0) return match;
        // Protection, hexproof and landwalk are each variant those permanents, or cards in exile or a graveyard, have ("Protection from red", "Hexproof from
        // white", "Swampwalk"; CR 702.1c), known only as the effect applies: one effect a keyword (variantsFromExile, engine-apply.js).
        const inExile = trimmedBase.match(/\b(an? (?:exiled )?(?:creature )?card (?:exiled with|used to craft|with an?) [^.,]+?) has\b/i);
        // "As long as a creature card with flying is in a graveyard, this creature has flying" (Cairn Wanderer), "creatures you control gain
        // flying until end of turn if a creature card in your graveyard has flying" (Bleeding Effect). Not Kathril's "put a flying counter".
        const inGrave = trimmedBase.match(/\ba creature card with [a-z ]+ is in (a|your) graveyard, this [a-z]+ has\b/i)
          || trimmedBase.match(/^[a-z ]+? gain [a-z ]+? if a creature card in (a|your) graveyard has\b/i);
        // Of permanents: "creatures you control gain first strike until end of turn if a creature you control has first strike" (Odric, Concerted
        // Effort), "this creature gains flying until end of turn if you control a creature with flying" (Majestic Myriarch), "As long as an
        // opponent controls a creature with flying not named Escaped Shapeshifter, this creature has flying".
        const onBoard = trimmedBase.match(/^([a-z ]+?) gains? [a-z ]+? if (?:a creature you control has|you control a creature with)\b/i)
          || trimmedBase.match(/^As long as an (opponent) controls a creature with [a-z ]+?(?: not named ([^,]+))?, this [a-z]+ has\b/i);
        const which = onBoard ? { board: /^opponent$/i.test(onBoard[1]) ? 'theirs' : 'yours', notNamed: onBoard[2] && (/^this card$/i.test(onBoard[2]) ? card.name : onBoard[2]) }
          : inExile ? _exiledCardWords(inExile[1])
          : inGrave ? { creature: true, graveyard: inGrave[1].toLowerCase() === 'your' ? 'your' : 'all' } : null;
        const special = [];
        if (which) {
          const srcId = permanent.id;
          // Who gains them: the base sentence's subject ("…, equipped creature has flying" - Eater of Virtue), else the card itself.
          const subj = trimmedBase.match(/,\s*((?:equipped|enchanted) (?:creature|permanent)) has\b/i) || ((which.graveyard || which.board) && trimmedBase.match(/^(?!this )([a-z ]+?) gain\b/i));
          const subjCtx = subj ? buildAppliesToFromText(subj[1].toLowerCase()) : null;
          const ctx = subjCtx && !subjCtx.isFallback ? subjCtx : { isSelf: true, isTargeted: false, fn: null, selfAffect: true };
          const whose = subj ? subj[1].charAt(0).toUpperCase() + subj[1].slice(1) : card.name;
          const verb = subj && !inExile ? 'gain' : 'has';
          const cards = which.board ? `the creatures ${which.board === 'yours' ? 'you control' : 'your opponents control'}` : which.graveyard ? `the creature cards in ${which.graveyard === 'your' ? 'your graveyard' : 'all graveyards'}`
            : inExile[1].toLowerCase().replace(/\b(?:this [a-z]+|it)$/, subj ? card.name : 'it');
          for (const item of items) {
            const keyword = item.toLowerCase().replace(/^protection from any color$/, 'protection'), from = keyword !== item.toLowerCase() ? { ...which, colorsOnly: true } : which;
            if (!/^(?:protection|hexproof|landwalk)$/.test(keyword)) continue;
            const held = (state, allStates) => _variantsOf(from, keyword, { sourceId: srcId, ownerId: permanent.controller }, allStates).length > 0;
            special.push(held);
            pushEff('6', EFFECT_TYPE.ADD_ABILITY, { variantsFromExile: { keyword, which: from } }, ctx,
              `${whose} ${verb} each ${keyword === 'protection' ? '"Protection from X"' : keyword + ' ability'} of ${cards}.`, { asLongAsCondition: held });
          }
          items = items.filter(i => !/^(?:protection(?: from any color)?|hexproof|landwalk)$/i.test(i));
        }
        if (items.length === 0) return match;
        const templateKw = _expSorted.find(kw => new RegExp('\\b' + kw.replace(/ /g, '\\s+') + '\\b', 'i').test(trimmedBase));
        if (!templateKw) return match;
        const reTemplate = new RegExp('\\b' + templateKw.replace(/ /g, '\\s+') + '\\b', 'gi');
        _sameIsTrueLines.push({ line: whole.slice(0, offset).split('\n').length - 1, first: _expandedLines.length, count: items.length, special });
        for (const item of items) _expandedLines.push(trimmedBase.replace(reTemplate, item) + '.');
        return match.slice(0, match.indexOf(baseSentence)) + trimmedBase + '.';
      }
    );
    if (_expandedLines.length) {
      oracle = oracle.replace(/\s*$/, '');
      const base = oracle.split('\n').length;
      for (const x of _sameIsTrueLines) x.first += base;
      oracle += '\n' + _expandedLines.join('\n');
    }
  }

  // "Equipped creature has deathtouch during your turn." → "… as long as it is your turn." (Hunter's Blowgun, Razorkin Needlehead) so the
  // trailing-condition pattern below reads it.
  oracle = oracle.replace(/^((?:this|equipped|enchanted)\s[^.\n:]*?\b(?:has|gets)\b[^.\n:]*?)\s+during your turn\./gim,
    '$1 as long as it is your turn.');

  // "Otherwise, …" / "If this spell was kicked, …" branches move to lines of their own, each with its own condition. Not for cards whose
  // lines are already keyed by index to a mode, chapter, level or station.
  let _branchInfo = null;
  if (!_isModalSpell && !_sagaLineThresholds.size && !_classLineThresholds.size && !_isLeveler && !_isSpacecraft && !_sideLines.size) {
    _branchInfo = _splitConditionalBranches(oracle, /\b(?:instant|sorcery)\b/i.test(card.type_line || ''),
      // A condition on a card just revealed or exiled is not about anything on the board.
      (condText) => !condText.includes(',') && !/\b(?:that|the \w+) card\b/i.test(condText) && !!_parseCondition(condText));
    oracle = _branchInfo.text;
    // Shows the "Kicked" / "Bargained" toggle on the spell.
    if (_branchInfo.costLabel) permanent.additionalCostLabel = _branchInfo.costLabel;
    if (_branchInfo.costLabel2) permanent.additionalCostLabel2 = _branchInfo.costLabel2;
    // Third and later toggles (slot n is additionalCostLabel<n>).
    _branchInfo.costLabels.forEach((label, k) => { if (k >= 2) permanent['additionalCostLabel' + (k + 1)] = label; });
    // What the splitter did not take keeps the old reading: the optional part of "you may …. If you do, …" is taken as done, so the words
    // do not sit in front of the sentence's subject.
    if (permanent.isSpell || permanent.isManualEffect) {
      oracle = oracle.replace(/(^|\.\s+|\n)(?:if|when) you do,\s*(?!if\b)(\w)/gi, (_, pre, ch) => pre + ch.toUpperCase());
    }
  }
  // "Target creature you control fights target creature you don't control. / Ferocious — The creature you control gets +2/+2 until end of turn
  // …" (Savage Punch): "the creature you control" is that target, as it is in a branch (_branchResolveSubject); here in a sentence no branch took.
  if (permanent.isSpell) oracle = _resolveTheChosenTarget(oracle);
  // "This creature gets +0/+2 as long as you control a Plains, has flying as long as you control an Island, …, and has trample as long as
  // you control a Forest." (Tek): each item has its own condition, and a line carries one, so the later items move to lines of their own.
  if (_branchInfo && !permanent.isSpell && !permanent.isManualEffect) {
    const lines = oracle.split('\n'), extra = [];
    lines.forEach((line, li) => {
      if (li >= _branchInfo.baseLineCount) return;
      let list = line.match(/^(this [\w-]+) ((?:gets|has) [^,.]+? as long as [^,.]+)((?:, (?:and )?(?:gets|has) [^,.]+? as long as [^,.]+)+)\.$/i);
      // "Equipped creature has lifelink if you control a Cleric, deathtouch if you control a Rogue, …, and flying if you control a Wizard."
      // (Multiclass Baldric): the same, with one verb for every item. Kept on one line, every item took the first item's condition.
      if (!list && !_isTriggeredSentence(line)) {
        list = line.match(/^([^.:"]+? (?:has|have|gets?|gains?)) ([^,.;:"]+? if [^,.;:"]+)((?:, (?:and )?[^,.;:"]+? if [^,.;:"]+)+)\.$/i);
      }
      if (!list) return;
      lines[li] = `${list[1]} ${list[2]}.`;
      for (const item of list[3].split(/, (?:and )?/).filter(Boolean)) {
        _branchInfo.branchLines.set(lines.length + extra.length, li);
        extra.push(`${list[1]} ${item}.`);
      }
      // The printed line stays in the ability list whichever of its conditions hold.
      _branchInfo.alwaysOnLines.add(li);
    });
    oracle = [...lines, ...extra].join('\n');
  }
  // "This creature has flying and trample if it devoured a creature." (Hellkite Hatchling): a trailing condition of a permanent's static
  // ability that the board cannot show is asked with a toggle too.
  if (!permanent.isSpell && !permanent.isManualEffect) {
    oracle = oracle.split('\n').map((line) => {
      if (_isTriggeredSentence(line.trim()) || /^[^."]*:\s/.test(line) || line.includes('"')) return line;
      const trail = (line.match(/\bif\b/gi) || []).length === 1 &&
        line.match(/^((?:this|equipped|enchanted) [^.]*?\b(?:has|gets)\b[^.]*?) if ([^.,;]+)\.$/i);
      if (!trail || /^able$|\bwould\b/i.test(trail[2]) || _parseCondition(trail[2])) return line;
      const token = _askStatic(trail[2].charAt(0).toUpperCase() + trail[2].slice(1));
      return token ? `As long as ${token}, ${trail[1]}.` : line;
    }).join('\n');
  }
  // "Nonartifact creatures get +2/+2 as long as they all share a color." (Common Cause): "they" are the ones it reaches.
  oracle = oracle.replace(/^([\w -]+?) (gets?|gains?|have) ([^.\n"]+?) as long as they all share a color\.$/gim,
    (_, group, verb, what) => `${group} ${verb} ${what} as long as all ${group.toLowerCase()} share a color.`);
  // "As long as you control exactly one creature, that creature gets +2/+0 and has …" (Deadly Wanderings): every creature you control then.
  oracle = oracle.replace(/^(As long as you control exactly one creature, )that creature (?=gets|has)/gim, '$1each creature you control ');
  // "As long as this creature is paired with another creature, both creatures have double strike" (Silverblade Paladin), "each of those creatures
  // gets +4/+4" (Wolfir Silverheart), "each of those creatures has "…"" (Deadeye Navigator): the two are written as a group, and the
  // condition says that it is this creature's pair, so the ability reaches both of them and no other.
  oracle = oracle.replace(/^As long as this [\w-]+ is paired with another creature, (?:both|each of those) creatures (?=(?:have|has|gets?) )/gim,
    'As long as it is of the pair of this creature, each paired creature ')
    .replace(/^(As long as it is of the pair of this creature, each paired creature) have /gim, '$1 has ');
  // "As long as another creature entered the battlefield under your control this turn, this creature has …" (Bellowing Elk), "Revolt — As long
  // as a permanent left the battlefield under your control this turn, if a source you control would deal noncombat damage …" (Aether Revolt),
  // "This creature gets +1/+1 as long as you've cast two or more spells this turn" (Brightspear Zealot): so is every other condition of a
  // permanent's static ability that nothing here reads. Dropped, it left the bonus always on.
  if (!permanent.isSpell && !permanent.isManualEffect) oracle = oracle.split('\n').map((line, li) => _askUnread(line, li)).join('\n');
  // "Each opponent who cast a spell this turn can't attack with creatures" (Angelic Arbiter): asked of each opponent there is now (and again
  // when a player joins or leaves: Battlefield._askOpponentsAgain).
  if (!permanent.isSpell && !permanent.isManualEffect) oracle = oracle.replace(/^Each opponent who cast a spell this turn can't attack with creatures\.$/gim, (whole) => {
    permanent._asksEachOpponent = true;
    const asked = Battlefield.players.filter(pl => pl.id !== (permanent.controller || permanent.owner || 'player_0'))
      .map(pl => [pl.id, _askStatic(`${pl.name} cast a spell this turn`)]).filter(([, token]) => token);
    return asked.map(([id, token]) => `As long as ${token}, creatures of ${id} can't attack.`).join(' ') || whole;
  });
  // "This card has deathtouch and other creatures you control have first strike" (Tsagan, Raider Warlord): two subjects, each with its own
  // keywords, are two sentences. (A condition in front is the line's, so it holds for both.)
  oracle = oracle.replace(/^(As long as [^,\n]+, )?(this [\w-]+ (?:has|gains?) [a-z ,]+?) and ((?:each other |other |all )?[\w' -]*?\byou control (?:have|gain) [^.\n"]+\.)$/gim,
    (_, lead, own, others) => `${lead || ''}${own}. ${others.charAt(0).toUpperCase() + others.slice(1)}`);
  // "Enchanted creature can't attack or block. It loses all abilities and has "…"" (Heliod's Punishment): "it" is the creature, not the Aura.
  if (!permanent.isSpell && !permanent.isManualEffect) {
    oracle = oracle.replace(/^((?:enchanted|equipped|fortified) \w+)\b([^"\n]*\. )It (?=loses all abilities and (?:has|gains) ")/gim, '$1$2$1 ');
  }
  // "This card and Drakes you control each get +X/+X": one predicate for two subjects, so each subject gets the sentence.
  oracle = _splitJoinedSubjects(oracle, permanent.isSpell || permanent.isManualEffect);
  // "As long as you control one or more creatures with a name you noted for cards named Noble Banneret, this creature and those creatures get
  // +1/+1 and have lifelink": the names were noted while drafting, so which creatures those are is not on the board. The card itself gets it.
  if (/\bwith a name you noted for cards named\b/i.test(permanent.oracleText || '')) {
    oracle = oracle.replace(/\b(this \w+) and those creatures get ([^.\n]*?) and have /gi, '$1 gets $2 and has ');
  }
  // "All creatures become black and all lands become Swamps" (Nightcreep): two subjects, each becoming something of its own, are two
  // sentences. Left whole, the first subject took the second one's types and the creatures became Swamps.
  oracle = oracle.replace(/^(Until end of turn, )?((?:all|each) [\w' -]+? becomes? [^.\n"]+?) and ((?:all|each) [\w' -]+? becomes? [^.\n"]+\.)$/gim,
    (_, lead, first, second) => `${lead || ''}${first}. ${lead || ''}${lead ? second : second.charAt(0).toUpperCase() + second.slice(1)}`);
  // "You may have Allies you control gain lifelink until end of turn" (Talus Paladin, Highland Berserker): the permanents are the subject.
  // Left in front, "you may have" was read as part of the filter ("You May Ally") and the effect reached nothing. After the splitter, which
  // asks about some of these offers. (Not a player: "you may have that player gain control of …".)
  if (permanent.isSpell || permanent.isManualEffect) {
    // A single permanent takes the singular verb the effect parsers look for ("you may have it become a red Dragon …" — Shadow Puppeteers —
    // reads "Target creature becomes …").
    oracle = oracle.replace(/(^|\.\s+|\n|\],\s+|\x04\d+\x04)you may have\s+(?![^.\n"]*\bno longer (?:suspected|goaded)\b)(?!(?:that|target|an|each|the) (?:player|opponent)\b)([^.\n"]*?)\s(get|gain|become|lose|have|gets|gains|becomes|loses|has)\b/gi,
      (_, pre, subject, verb) => {
        const singular = /^(?:it|this|that|another target|target|enchanted|equipped)\b/i.test(subject) && !/'s base (?:power|toughness)\b/i.test(subject) && !/s$/i.test(verb);
        const v = !singular ? verb : verb.toLowerCase() === 'have' ? 'has' : verb + 's';
        return `${pre}${subject.charAt(0).toUpperCase()}${subject.slice(1)} ${v}`;
      });
  }

  // "As long as the top card of your library is a creature card, creatures you control that share a color with that card get +1/+1." (Crown
  // of Convergence): "that card" is written out for the subject's filter, which sees none of the condition.
  oracle = oracle.replace(/^(As long as the top card of your library is [^,\n]+, [^.\n]*?\bshares? a color with )that card\b/gim,
    '$1the top card of your library');

  // "Reveal the top card of your library. If it's a land card, this creature gets +1/+0 and gains flying until end of turn" (the Deceivers,
  // fired): the card revealed as the ability resolved is asked with a toggle, as Paroxysm's "that card is a land card" is, and the sentence
  // gets a line of its own. (Read as a test of the Deceiver, it was never true; and "this creature", behind a comma, was no subject.)
  if (permanent.abilitySourceId) {
    oracle = oracle.replace(/\.[ \t]+If it(?:'s| is) (an? (?:[\w-]+ ){0,3}card), (?:untap (this [\w-]+) and (?:it|this [\w-]+)|(this [\w-]+)) (?=gets [+-]\d+\/[+-]\d|gains\b)/gi,
      (whole, card, untapped, self) => {
        const token = _askStatic(`That card is ${card}`);
        return token ? `.\nIf ${token}, ${untapped || self} ` : whole;
      });
  }

  // Pattern A: "As long as [condition], it [effect]" at start of line
  oracle = oracle.replace(/^As long as\s+(?!your devotion\b)([^,]+),\s*it\s+/gim, (match, condText) => {
    const cond = _parseCondition(condText);
    return (cond ? `\x04${_stashCond(cond)}\x04` : '') + enchantedRef + ' ';
  });

  // Pattern A2: "As long as [condition], enchanted/equipped [type] [effect]" — just strip the condition prefix
  oracle = oracle.replace(/^As long as\s+(?!your devotion\b)[^,]+,\s*(?=(enchanted|equipped)\s)/gim, (match, condRef) => {
    const condText = match.replace(/^As long as\s+/i, '').replace(/,\s*$/, '');
    const cond = _parseCondition(condText);
    return cond ? `\x04${_stashCond(cond)}\x04` : '';
  });

  // Pattern A3: "As long as [condition], this card/creature/permanent/token [effect]" — strip condition prefix
  oracle = oracle.replace(/^As long as\s+(?!your devotion\b)(.+),\s*(?=(?:this card|this creature|this permanent|this token)\s)/gim, (match, condText) => {
    const cond = _parseCondition(condText);
    return cond ? `\x04${_stashCond(cond)}\x04` : '';
  });

  // Pattern A4: "As long as [condition], each/all [filter] [effect]" — strip condition prefix
  // Handles cards like Bello: "As long as it's your turn, each non-Aura enchantment..."
  oracle = oracle.replace(/^As long as\s+(?!your devotion\b)([^,]+),\s*(?=(?:all|each)\s)/gim, (match, condText) => {
    const cond = _parseCondition(condText);
    return cond ? `\x04${_stashCond(cond)}\x04` : '';
  });

  // Pattern A5: "As long as [condition], [filter] [get/gain/have/are] [effect]"
  // Handles: "As long as X, creatures you control get +2/+2" (Leyline of Hope)
  // Uses a broad lookahead: any words followed by a verb keyword
  oracle = oracle.replace(/^As long as\s+(?!your devotion\b)([^,]+),\s*(?=.+?\b(?:get|gets|gain|gains|have|has|are|is|lose|loses)\s)/gim, (match, condText) => {
    const cond = _parseCondition(condText);
    return cond ? `\x04${_stashCond(cond)}\x04` : '';
  });

  // Pattern B: trailing "as long as [condition]" at end of sentence
  // Also a later line's leading "As long as …, <a rule not read above>" ("As long as this creature is untapped, creatures can't attack you
  // …" — Archangel of Tithes), but without the newline before it: eating it joined the line to the one before ("As long as you have a full
  // party, prevent all damage …" — Multiclass Baldric), so every later line's index moved and the Equip line was taken for a conditional
  // line. Pattern D's "if" likewise stays on its line.
  // (Or the first line's: "As long as this artifact is untapped, players can't untap …" — Winter Orb.)
  // Exception: preserve "as long as your devotion" (Theros gods)
  oracle = oracle.replace(/(?:[ \t]+|(?<=\n)|^)as long as\s+(?!your devotion\b)([^.,;\n]+)(?=[.,;]|$)/gi, (match, condText, offset, full) => {
    // An "as long as" inside a quoted ability belongs to that ability, not to the grant ('Equipped creature gets +0/+1 and has "This
    // creature has hexproof as long as it's untapped."' — Giant's Amulet: the +0/+1 always applies).
    if (_insideQuote(full, offset)) return match;
    // "… doesn't untap during its controller's untap step for as long as it has a paralyzation counter on it." (Dread Wight): how long that
    // sentence's own rule lasts, not a condition on the other sentences of the line.
    if (/\b(?:doesn't|don't) untap during [^.\n]*\bfor$/i.test(full.slice(0, offset))) return match;
    let cond = _parseCondition(condText);
    if (cond && /\bfor$/i.test(full.slice(0, offset))) cond = _lastingCondition(cond, condText, full.slice(0, offset).split('\n').length - 1, full.slice(full.lastIndexOf('\n', offset - 1) + 1, offset));
    if (cond) {
      const idx = _stashCond(cond);
      // On a triggered or activated line ("When this creature enters, … can't attack or block for as long as you control this creature" —
      // Extraction Specialist, Aegis Angel, Mind Flayer) it is how long the ability's effect lasts, read when it is fired; the ability
      // itself is always there. Filed as the line's condition, the trigger was left out of the card's abilities whenever the board had any
      // effect, and could not be fired. An ability word ("Dominate Monster — When …", "Landfall — Whenever …") comes first.
      const linePrefix = full.substring(full.lastIndexOf('\n', offset) + 1, offset).trimStart().replace(/^[^\n."—]+—\s*/, '');
      if (_isTriggeredSentence(linePrefix) || /:/.test(linePrefix.replace(/"[^"]*"/g, '').replace(/\{[^}]+\}/g, ''))) _midAbilityConditions.add(idx);
      // Insert the marker at this position (it's mid-sentence, attach to current line)
      return `\x04${idx}\x04`;
    }
    // A condition that cannot be read stays in the words of a rule about attacking or blocking ("can't be blocked as long as defending
    // player controls an artifact land" — Tanglewalker), which is kept as a trait in those words.
    if (/\bcan't (?:attack|block|be blocked|be the targets?)\b[^.,;\n]*$/i.test(full.slice(0, offset))) return match;
    return '';
  });

  // Pattern C: "if [condition], [effect]" at start of line — intervening-if clauses
  // Handles eminence ("if this card is in the command zone or on the battlefield, ...") and lieutenant ("if you control your commander,
  // ...") triggered ability effects.
  oracle = oracle.replace(/^if\s+([^,]+),\s*/gim, (match, condText) => {
    const cond = _parseCondition(condText);
    return cond ? `\x04${_stashCond(cond)}\x04` : '';
  });

  // Pattern D: trailing "if [condition]" at end of sentence — intervening-if for triggered effects.
  // e.g. Odric (post-expansion): "creatures you control gain first strike until end of turn if a creature you control has first strike." If
  // _parseCondition can't parse the captured text, the match is left in place so unrelated "if" clauses are not stripped. Skip matches
  // inside triggered-ability sentences (When/Whenever/At): the trigger always exists on the card, and the if-clause gates only the *fired*
  // effects — those get parsed separately when the pseudo-permanent is created from effectText (no trigger prefix). Registering the
  // condition here would put the trigger line in _conditionalAbilityIndices and the engine's base state would filter the triggered ability
  // out entirely.
  oracle = oracle.replace(/[ \t]+if\s+([^.,;\n]+)(?=[.,;\n]|$)/gi, (match, condText, offset, full) => {
    // (An "if" of what a copy has besides, "except … if it's a creature, it … has changeling", Moritte of the Frost: parseCopyExceptions reads it.)
    if (/\b(?:as|becomes?) (?:a copy|copies) of [^.\n"]*\bexcept\b[^.\n]*$/i.test(full.slice(0, offset))) return match;
    let sentStart = 0;
    for (let k = offset - 1; k >= 0; k--) {
      const ch = full[k];
      if (ch === '.' || ch === ';' || ch === '\n') { sentStart = k + 1; break; }
    }
    const sentencePrefix = full.substring(sentStart).replace(/^\s+/, '');
    if (_isTriggeredSentence(sentencePrefix)) return match;
    // An "if" inside a quoted ability belongs to that ability, not to the grant ("Sliver creatures you control have "When this creature
    // enters, Slivers you control get +1/+1 until end of turn if you're the monarch. …"" — Regal Sliver).
    if (_insideQuote(full, offset)) return match;
    // "For each 1 damage that would be dealt to this creature, if it has a +1/+1 counter on it, …" (Rock Hydra): part of the replacement.
    if (/^for each [^.,]*\bwould\b[^.,]*,$/i.test(full.slice(sentStart, offset).trim())) return match;
    // The "if" of a later sentence that changes nothing on the board ("… gets -4/-0 until end of turn. If you control a Wizard, draw a
    // card." — Chilling Trap) is no condition on the sentences before it.
    let gatesNothing = false;
    if (sentStart > full.lastIndexOf('\n', offset) + 1) {
      const sentEnd = full.slice(offset + match.length).search(/[.\n]/);
      const sentence = full.slice(sentStart, sentEnd < 0 ? full.length : offset + match.length + sentEnd);
      const body = sentence.replace(match, '').replace(/\x04\d+\x04/g, '').replace(/^[\s,]+/, '')
        .replace(/^(?:then|instead)\s+/i, '').replace(/\balso\s+/i, '');
      // (A rule kept as a trait is something on the board: "If you're the monarch, creatures can't block this turn." — Aragorn, King of
      // Gondor.)
      gatesNothing = !/\b(?:gets?|gains?|ha(?:s|ve)|becomes?|loses?)\b|\bcan't (?:attack|block|be blocked|be the targets?|become untapped)\b/i.test(
        body.replace(/\b(?:gains?|loses?) (?:\w+ )?life\b|\bgains? control\b/gi, ''));
    }
    const cond = _parseCondition(condText);
    // The condition's words still leave the text, so they are not read as an effect.
    if (cond && gatesNothing && !_reflexiveConditions.has(_reflexiveKey(condText))) return ' ';
    if (cond) {
      const idx = _stashCond(cond);
      // An "if" in a later sentence of a triggered or activated line ("Target creature can't be blocked this turn. If it's a Vampire, it
      // also gains lifelink" — Wedding Invitation) gates part of the effect; the ability itself is always there.
      const linePrefix = full.substring(full.lastIndexOf('\n', offset) + 1, offset).trimStart();
      if (_isTriggeredSentence(linePrefix) || /:/.test(linePrefix.replace(/"[^"]*"/g, '').replace(/\{[^}]+\}/g, ''))) _midAbilityConditions.add(idx);
      return ` \x04${idx}\x04`;
    }
    return match;
  });

  // Clean condition markers from oracle text used by downstream parsers, but track which lines have conditions for attaching to effects
  // later.
  const _lineConditionMap = new Map(); // line text snippet → condition index
  // Where each marker stood in its line once the markers are gone: "line:column" → condition index. A line keeps only its first condition,
  // so a parser that knows the spot its own condition was cut from asks for that one (_conditionAtPos).
  const _markerAt = new Map();
  const oracleLines = oracle.split('\n');
  for (let i = 0; i < oracleLines.length; i++) {
    const markerMatch = oracleLines[i].match(/\x04(\d+)\x04/);
    if (markerMatch) {
      _lineConditionMap.set(i, parseInt(markerMatch[1]));
      const lead = oracleLines[i].replace(/\x04\d+\x04/g, '').match(/^\s*/)[0].length;
      let removed = 0;
      for (const mm of oracleLines[i].matchAll(/\x04(\d+)\x04/g)) {
        _markerAt.set(`${i}:${Math.max(0, mm.index - removed - lead)}`, parseInt(mm[1]));
        removed += mm[0].length;
      }
      oracleLines[i] = oracleLines[i].replace(/\x04\d+\x04/g, '').trim();
    }
  }
  oracle = oracleLines.join('\n');
  // Debug hook for the sweep's line check (tests/sweep.js): from here on line i of the working text is printed line i (_lineConditionMap,
  // the saga / class / leveler maps, _conditionalAbilityIndices), so the sweep compares the two. Never set on the site.
  if (typeof globalThis._parserLineHook === 'function') {
    globalThis._parserLineHook({ printed: card.oracle_text || '', name: card.name, isToken: isTokenCard, legendary: _hasShortName(card, permanent, permanent.scryfallData), working: oracle,
      appendedFrom: _branchInfo ? _branchInfo.baseLineCount : _inlineChoiceAppendedFrom, modalHeaderLines: _modalHeaderLines });
  }
  function _conditionAtPos(pos) {
    const lineStart = oracle.lastIndexOf('\n', pos - 1) + 1;
    const lineNum = oracle.substring(0, lineStart).split('\n').length - 1;
    const idx = _markerAt.get(`${lineNum}:${pos - lineStart}`);
    return idx === undefined ? null : _asLongAsConditions[idx];
  }
  // The line's condition, unless its marker stood in another sentence of the line ("…, suspect target creature an opponent controls. As
  // long as this enchantment remains on the battlefield, that creature is also goaded." — Hot Pursuit: the suspect lasts). A toggle ("If
  // you do, …" — Slicer, Hired Muscle) still reaches the sentences after it.
  function _getConditionForSentence(pos) {
    const cond = _getConditionForPos(pos);
    if (!cond || cond._toggle) return cond;
    const p = _getMatchContentPos(pos);
    const lineStart = oracle.lastIndexOf('\n', p - 1) + 1;
    const lineNum = oracle.substring(0, lineStart).split('\n').length - 1;
    const idx = _lineConditionMap.get(lineNum);
    for (const [key, i] of _markerAt) {
      if (i !== idx || !key.startsWith(lineNum + ':')) continue;
      const at = lineStart + Number(key.slice(key.indexOf(':') + 1));
      // (Pattern B leaves "controls., that creature …" where it cut a sentence that opened "As long as".)
      if (/[.;](?=[\s,]|$)/.test(oracle.slice(Math.min(p, at), Math.max(p, at)))) return null;
      break;
    }
    return cond;
  }

  // The condition whose marker stood in the same sentence as `pos` ("Gain control of target creature … for as long as you control this
  // Vehicle. That creature can't attack or block for as long as you control this Vehicle." — Possession Engine: each sentence has its own),
  // else the line's (_getConditionForSentence).
  function _getConditionOfOwnSentence(pos) {
    const p = _getMatchContentPos(pos);
    const lineStart = oracle.lastIndexOf('\n', p - 1) + 1;
    const lineNum = oracle.substring(0, lineStart).split('\n').length - 1;
    for (const [key, i] of _markerAt) {
      if (!key.startsWith(lineNum + ':')) continue;
      const at = lineStart + Number(key.slice(key.indexOf(':') + 1));
      if (/[.;](?=[\s,]|$)/.test(oracle.slice(Math.min(p, at), Math.max(p, at)))) continue;
      return _asLongAsConditions[i];
    }
    return _getConditionForSentence(pos);
  }

  // Inject saga chapter lore counter conditions into _lineConditionMap. These lines were detected before em-dash stripping; now attach
  // conditions so effects parsed from these lines will be gated by lore counter thresholds. A line with a condition of its own keeps it,
  // and waits for its chapter as well (both, as a Class level does): "I — Gain control of target creature for as long as this Saga remains
  // on the battlefield." (The Akroan War) took the creature before a lore counter was on it.
  if (_sagaLineThresholds.size > 0) {
    const srcId = permanent.id;
    for (const [lineIdx, minThreshold] of _sagaLineThresholds) {
      const chapters = _sagaLineChapters.get(lineIdx) || [minThreshold];
      const loreCond = (_permState, allStates) => !!allStates && Battlefield.chapterReached(srcId, chapters, allStates.get(srcId));
      let cond = loreCond;
      if (_lineConditionMap.has(lineIdx)) {
        const existingCond = _asLongAsConditions[_lineConditionMap.get(lineIdx)];
        cond = (permState, allStates) => loreCond(permState, allStates) && existingCond(permState, allStates);
        // (What the line's own condition is marked as — a toggle, read on resolution — it stays.)
        Object.assign(cond, existingCond);
      }
      cond._chapter = chapters;   // (cards-chapters.js; _chapterResolved, engine-deps.js)
      _lineConditionMap.set(lineIdx, _stashCond(cond));
    }
  }

  // The line's condition ANDed with `cond` (a line with a condition of its own waits for both).
  function _andLineCond(lineIdx, cond) {
    if (_lineConditionMap.has(lineIdx)) {
      const existingCond = _asLongAsConditions[_lineConditionMap.get(lineIdx)], first = cond;
      cond = (permState, allStates) => first(permState, allStates) && existingCond(permState, allStates);
    }
    _lineConditionMap.set(lineIdx, _stashCond(cond));
  }

  // Inject class level conditions into _lineConditionMap. Effects from class abilities are gated by the permanent's classLevel. If a line
  // already has a condition (e.g. "as long as"), compose both (AND).
  if (_classLineThresholds.size > 0) {
    const srcId = permanent.id;
    for (const [lineIdx, requiredLevel] of _classLineThresholds) {
      const classCond = (_permState, allStates) => {
        const srcPerm = Battlefield.getPermById(srcId);
        if (srcPerm) return (srcPerm.classLevel || 1) >= requiredLevel;
        return false;
      };
      _andLineCond(lineIdx, classCond);
    }
  }

  // An anchor word's line waits for that word to be the one chosen on the permanent.
  for (const [lineIdx, word] of _sideLines) {
    const srcId = permanent.id;
    _andLineCond(lineIdx, () => (Battlefield.getPermById(srcId) || {}).chosenSide === word);
  }

  // Inject leveler bracket conditions into _lineConditionMap. Leveler abilities are active only when level counters are in the matching
  // bracket range. Unlike Class enchantments, leveler abilities are EXCLUSIVE — only the current bracket is active. The "Level up {cost}"
  // line is always active (no condition needed). Structural lines (LEVEL headers, P/T lines) get conditions too so they display correctly.
  if (_isLeveler && _levelerLineData.size > 0) {
    const srcId = permanent.id;
    for (const [lineIdx, data] of _levelerLineData) {
      // Level up activation line is always active — no condition
      if (data.isLevelUp) continue;

      const bracketIdx = data.bracket;
      if (bracketIdx < 0) continue; // base level, no condition
      const bracket = _levelerBrackets[bracketIdx];
      if (!bracket) continue;

      const minLvl = bracket.min;
      const maxLvl = bracket.max;

      const levelerCond = (_permState, allStates) => {
        if (allStates) {
          const srcState = allStates.get(srcId);
          if (srcState) {
            const lvlCount = (srcState.counters && srcState.counters['level']) || 0;
            return lvlCount >= minLvl && lvlCount <= maxLvl;
          }
        }
        return false;
      };

      _lineConditionMap.set(lineIdx, _stashCond(levelerCond));
    }
  }

  // Inject spacecraft station conditions into _lineConditionMap. Station abilities are CUMULATIVE: charge counters >= N means active. The
  // "Station" keyword line is always active (no condition needed).
  if (_isSpacecraft && _spacecraftLineData.size > 0) {
    const srcId = permanent.id;
    for (const [lineIdx, data] of _spacecraftLineData) {
      if (data.isKeyword) continue;

      const minCharge = data.min;

      const spacecraftCond = (_permState, allStates) => {
        if (allStates) {
          const srcState = allStates.get(srcId);
          if (srcState) {
            const chargeCount = (srcState.counters && srcState.counters['charge']) || 0;
            return chargeCount >= minCharge;
          }
        }
        return false;
      };

      _andLineCond(lineIdx, spacecraftCond);
    }
  }

  // Helper: get "as long as" condition for a regex match position in oracle
  // Many generic regexes include the delimiter that ends the previous sentence in their match (for example, `(?:^|[.;])\s*`). When that
  // delimiter is followed by a newline, the raw match index still points at the previous ability's line. Normalize it to the first
  // character of the matched content before doing any line-based trigger/activation/condition checks.
  // Where the sentence (or line) that ends at `end` starts.
  function _sentStartBefore(end) { return Math.max(oracle.lastIndexOf('\n', end - 1), oracle.lastIndexOf('.', end - 1)) + 1; }

  function _getMatchContentPos(matchIndex) {
    let contentPos = matchIndex;
    while (contentPos < oracle.length && /[.\s;]/.test(oracle[contentPos])) contentPos++;
    return contentPos;
  }

  function _getConditionForPos(pos) {
    // Advance past any sentence-ending punctuation and whitespace to find the actual content line. Regex anchors like (?:^|\.|;)\s* can
    // match the "." from the end of the PREVIOUS line, then consume a newline — the content is on the next line, but pos points to the "."
    // on the previous line.
    const adjustedPos = _getMatchContentPos(pos);
    const textBefore = oracle.substring(0, adjustedPos);
    const lineNum = textBefore.split('\n').length - 1;
    const condIdx = _lineConditionMap.has(lineNum) ? _lineConditionMap.get(lineNum) : -1;
    const cond = condIdx >= 0 ? _asLongAsConditions[condIdx] : null;
    if (!cond || !cond._toggle || cond._lasts) return cond;
    // "If an ability is countered this way, target … loses all abilities for as long as this creature remains on the battlefield" (Tishana's
    // Tidebinder): the question asked comes first on the line; how long that sentence's own effect lasts holds beside it.
    const lineStart = oracle.lastIndexOf('\n', adjustedPos - 1) + 1;
    for (const [key, i] of _markerAt) {
      if (i === condIdx || !key.startsWith(lineNum + ':') || !_asLongAsConditions[i]._lasts) continue;
      const at = lineStart + Number(key.slice(key.indexOf(':') + 1));
      if (/[.;](?=[\s,]|$)/.test(oracle.slice(Math.min(adjustedPos, at), Math.max(adjustedPos, at)))) continue;
      const lasts = _asLongAsConditions[i];
      return Object.assign((state, allStates) => cond(state, allStates) && lasts(state, allStates), cond, lasts);
    }
    return cond;
  }

  const oracleLower = oracle.toLowerCase();

  // Returns true if `matchIndex` lies in the effect portion of an activated ability ("{cost}: effect"). Used by the generic static parsers
  // so they don't treat the effect text of an activated ability as a static continuous effect. Boundary is the start of the enclosing line
  // (activated abilities are single-line).
  function _isInActivatedEffect(matchIndex) {
    matchIndex = _getMatchContentPos(matchIndex);
    const lineStart = oracle.lastIndexOf('\n', matchIndex - 1) + 1;
    const prefix = oracle.substring(lineStart, matchIndex);
    // Any ":" in the prefix (inside the same line) means we're past a cost:effect separator.
    if (/:/.test(prefix)) return true;
    // Edge case: when haveAbilityRegex matches via the ^ anchor at the very start of a line, prefix is empty even if the line IS an
    // activated ability (e.g. "{W}{U}{B}{R}{G}: Creatures you control … Scions and Spawns … gain annihilator 1 until end of turn."). Check
    // the full line for a colon outside mana/tap symbols.
    if (prefix.length === 0) {
      const lineEnd = oracle.indexOf('\n', matchIndex);
      const fullLine = oracle.substring(matchIndex, lineEnd < 0 ? oracle.length : lineEnd);
      // Strip quoted granted abilities first: a colon inside a quoted ability (e.g. 'This Saga gains "{T}: Add {C}."') is the granted
      // ability's own cost separator, not this line's. Only a colon OUTSIDE quotes (after the mana cost) makes this line itself an
      // activated ability.
      const lineOutsideQuotes = fullLine.replace(/"[^"]*"/g, '').replace(/\{[^}]+\}/g, '');
      if (/:/.test(lineOutsideQuotes)) return true;
    }
    return false;
  }

  function _isInTriggeredSentence(matchIndex) {
    matchIndex = _getMatchContentPos(matchIndex);
    // A triggered ability occupies its whole line ("When/Whenever/At …, <effects>"). Every clause on that line — including later sentences
    // such as Princess Yue's "She's a land named Moon. She gains …" — is part of the one-shot triggered effect, never a static continuous
    // effect. So if the enclosing LINE opens with a trigger keyword, treat any match on it as inside the triggered ability.
    const lineStart = oracle.lastIndexOf('\n', matchIndex - 1) + 1;
    const lineEndIdx = oracle.indexOf('\n', matchIndex);
    const line = oracle.substring(lineStart, lineEndIdx < 0 ? oracle.length : lineEndIdx).trimStart();
    if (_isTriggeredSentence(line)) return true;
    // Otherwise fall back to the immediate sentence (handles mid-line phrasings).
    const prevDot = oracle.lastIndexOf('.', matchIndex);
    const prevLine = oracle.lastIndexOf('\n', matchIndex);
    const sentenceStart = Math.max(prevDot, prevLine) + 1;
    const nextDot = oracle.indexOf('.', matchIndex);
    const nextLine = oracle.indexOf('\n', matchIndex);
    const ends = [nextDot, nextLine].filter(i => i >= 0);
    const sentenceEnd = ends.length ? Math.min(...ends) : oracle.length;
    const sentence = oracle.substring(sentenceStart, sentenceEnd).trimStart();
    return _isTriggeredSentence(sentence);
  }

  // --- Generic Copy Effect Parsing (Layer 1) ---
  // Detects "enters the battlefield as a copy of" / "enter the battlefield as a copy of" and "becomes a copy of" (used by triggered
  // abilities like Mindlink Mech). Also detects "except" clauses for copy modifications. copyClauseSpans tracks the matched span(s) so
  // other regex parsers (setTypeRegex, haveAbilityRegex, etc.) don't refire on the same text.
  const copyClauseSpans = [];
  const copyRegex = /(enters?\s+(?:the battlefield\s+)?(?:tapped\s+)?as|becomes?)\s+(?:a\s+copy|copies)\s+of\s+(?:any\s+|a\s+|target\s+)?([^.]+?)(?:\s*,?\s*except\s+(.+?))?(?:\.|$)/i;
  let copyMatch = oracleLower.match(copyRegex);
  // A copy inside a quoted ability is that ability's, on the permanent that gets it: 'Commander creatures you own have "{2}{U}: This
  // creature becomes a copy of another target creature."' (Shameless Charlatan) made a copy effect and lost the grant. The first one
  // outside quotes counts.
  if (copyMatch && _insideQuote(oracleLower, copyMatch.index)) {
    const _cpRe = new RegExp(copyRegex.source, 'gi');
    let _cpM;
    copyMatch = null;
    while ((_cpM = _cpRe.exec(oracleLower))) {
      if (!_insideQuote(oracleLower, _cpM.index)) { copyMatch = _cpM; break; }
    }
  }
  // ("…they enter as copies of the chosen creature", Mystic Reflection, is about permanents still to come: the plural is read only after
  // "become".)
  if (copyMatch && !/^becomes?$/i.test(copyMatch[1]) && /\bcopies\s+of\b/.test(copyMatch[0])) copyMatch = null;
  // Mass copies: "Each other creature becomes a copy of target nonlegendary creature" (Mirrorweave), "Shapeshifters you control become
  // copies of that creature" (Absorb Identity), "creatures you control other than this creature become copies of that card" (Deceiver of
  // Form). The subject is a group, so the effect is global over that group; what they copy is one object picked with the copy picker (or a
  // linked card), and that object is never part of the group ("other", or it has left the battlefield).
  let _massCopy = null;
  if (copyMatch && /^becomes?$/i.test(copyMatch[1]) && !_isInTriggeredSentence(copyMatch.index) && !_isInActivatedEffect(copyMatch.index)) {
    const _mcStart = Math.max(oracle.lastIndexOf('\n', copyMatch.index - 1), oracle.lastIndexOf('.', copyMatch.index - 1),
      oracle.lastIndexOf('\u2022', copyMatch.index - 1)) + 1;
    // The group stands after any leading clause ("If you do, …", "If a creature card is revealed this way, you may have …").
    let _mcSubject = stripDurationPrefix(oracle.substring(_mcStart, copyMatch.index).trim()).replace(/^.*,\s+/, '').replace(/^then\s+/i, '')
      .replace(/^you may have\s+/i, '').trim();
    const _mcExcludesSelf = /\bother than this (?:creature|card|permanent|token)\b/i.test(_mcSubject);
    _mcSubject = _mcSubject.replace(/\s+other than (?:this|the chosen|that) (?:creature|card|permanent|token|artifact)\b/i, '')
      .replace(/\bother\s+/i, '').trim();
    if (_mcSubject && !/^(?:this|that|it|target|another)\b/i.test(_mcSubject) && !/\btarget\b/i.test(_mcSubject) &&
        filterReferencesPermanents(_mcSubject)) {
      const _mcApplies = buildAppliesToFromText(_mcSubject);
      if (_mcApplies && _mcApplies.fn && !_mcApplies.isSelf && !_mcApplies.isTargeted && !_mcApplies.isSpellTarget) {
        // "Each land you control of that type" (March from Velis Vel): no group until the land type is chosen; the choice is then written
        // into the text ("Each Gate you control").
        const _mcUnchosen = /\bof (?:that|the chosen) type\b/i.test(_mcSubject);
        _massCopy = { subject: _mcSubject, fn: _mcUnchosen ? () => false : _mcApplies.fn, excludesSelf: _mcExcludesSelf, start: _mcStart };
      }
    }
  }
  // "<another object> becomes a copy of this creature" (The Flood of Mars: "another target creature or land. If it's a creature, it becomes
  // a copy of this creature"; Permeating Mass: "that creature becomes a copy of this creature") is the other direction: the permanent that
  // changes is the sentence's subject and what it copies is the source of the ability. Emitted as a targeted effect on that subject, with
  // its restriction (without one a fired ability would pin the effect to its own source) and the line's condition; _addAbilityPseudo fills
  // in the copy source when the ability is fired (params.copiesAbilitySource).
  let _copyOfSourceHandled = false;
  if (copyMatch && !_massCopy && !_isInTriggeredSentence(copyMatch.index) && !_isInActivatedEffect(copyMatch.index) &&
      /^becomes?$/i.test(copyMatch[1]) && !copyMatch[3] &&
      /^this (?:creature|card|permanent|token)(?:\s+until end of turn)?$/.test(copyMatch[2].trim())) {
    const _cosStart = _sentStartBefore(copyMatch.index);
    const _cosSubject = stripDurationPrefix(oracle.substring(_cosStart, copyMatch.index).trim());
    const _cosApplies = _cosSubject && !/^this\b/i.test(_cosSubject) ? buildAppliesToFromText(_cosSubject) : null;
    if (_cosApplies && _cosApplies.isSpellTarget) {
      _copyOfSourceHandled = true;
      copyClauseSpans.push({ start: _cosStart, end: copyMatch.index + copyMatch[0].length });
      const _cosCond = _getConditionForPos(copyMatch.index);
      const _cosEff = pushEff('1', EFFECT_TYPE.COPY, { copySource: null, copiesAbilitySource: true },
        { appliesTo: null, scope: 'targeted', selfTarget: false },
        `${_cosSubject.charAt(0).toUpperCase() + _cosSubject.slice(1)} becomes a copy of ${copyMatch[2].trim()}.`,
        _cosCond ? { asLongAsCondition: _cosCond } : undefined);
      _applyTargetInfo(_cosEff, _cosApplies, _cosApplies.fn);
    }
  }
  if (copyMatch && !_copyOfSourceHandled && !_isInTriggeredSentence(copyMatch.index)) {
    const isBecomesCopy = /^becomes?$/i.test(copyMatch[1]);
    copyClauseSpans.push({ start: copyMatch.index, end: copyMatch.index + copyMatch[0].length });
    // Determine restriction from what can be copied (e.g. "any creature", "a creature or artifact")
    let targetDescRaw = copyMatch[2].trim();
    // "except it isn't legendary, is an artifact in addition to its other types, and has myriad" (Auton Soldier): the later items of the
    // list leave out the subject.
    const exceptClause = copyMatch[3] ? copyMatch[3].trim().replace(/,\s+(?:and\s+)?(?=(?:is|isn't|has|gains?|loses?)\s)/gi, ', it ') : null;
    // A mass copy naming what is copied by a pronoun ("that creature", "it", "that token"): the picker's restriction is read off the
    // sentence that chose it ("Choose target creature you control.", "Exile target nonlegendary creature you control.").
    let _mcSourceYouControl = false, _mcLinkedCard = false, _mcPrintedDesc = '', _mcGainedKeywords = [];
    // Is what is copied a target ("a copy of another target creature", "Choose target creature you control. Each other creature … becomes a
    // copy of it")? Then shroud, hexproof and protection keep a permanent out of the copy picker (getCopyCandidates), as they do of a
    // target picker. (copyRegex takes a leading "target " off: "a copy of target creature" leaves "creature".)
    let _copySourceTargeted = /\b(?:copy|copies)\s+of\s+(?:up to one\s+|another\s+)?(?:other\s+)?target\b/i.test(copyMatch[0]);
    if (_massCopy) {
      copyClauseSpans[copyClauseSpans.length - 1].start = _massCopy.start;
      const _mcUntilRe = /\s+until\s+(?:end of turn|the next end step|your next turn)$/i;
      targetDescRaw = targetDescRaw.replace(_mcUntilRe, '').trim();
      // "… becomes a copy of target creature you control until end of turn and gains haste until end of turn" (March from Velis Vel): the
      // same group gains the keywords.
      const _mcGains = targetDescRaw.match(/\s+and\s+gains?\s+([a-z ,]+)$/);
      if (_mcGains) {
        targetDescRaw = targetDescRaw.slice(0, _mcGains.index).replace(_mcUntilRe, '').trim();
        _mcGainedKeywords = _mcGains[1].split(/\s*,\s*(?:and\s+)?|\s+and\s+/).map(k => k.trim()).filter(Boolean);
      }
      _mcPrintedDesc = targetDescRaw;
      if (/^that card$/.test(targetDescRaw)) {
        _mcLinkedCard = true;
      } else if (/^(?:it|that \w+|them)$/.test(targetDescRaw)) {
        const _mcBefore = oracleLower.substring(0, _massCopy.start);
        const _mcAnte = [..._mcBefore.matchAll(/\b(?:target|choose an?|chooses an?|on an?|attached to an?)\s+([^.,\n]+)/g)].pop();
        if (_mcAnte) targetDescRaw = (_mcAnte[1] + ' ' + targetDescRaw.replace(/^(?:it|them|that)\s*/, '')).trim();
        if (_mcAnte && /^target\b/.test(_mcAnte[0])) _copySourceTargeted = true;
      }
      _mcSourceYouControl = /\byou control\b/.test(targetDescRaw);
    }
    // "Choose a nonlegendary creature on the battlefield. Target creature becomes a copy of that creature" (Cytoshape): what is copied is
    // the creature chosen earlier on the line. "You may choose a creature card from among them. … target token you control becomes a copy
    // of it" (Kaya, Spirits' Justice): "it" is read back the same way, and "from among them" is the cards the trigger put into exile, so
    // the copy picker lists the exile zone. "Whenever you cast a permanent spell …, … becomes a copy of that spell" (The Myriad Pools): the
    // site holds no permanent spell on the stack; the card is added to the battlefield, so what is copied is a nontoken permanent of the
    // spell's kind you control (CR 707.2: the spell's copiable values are its card's).
    // How long the copy lasts, cut out of the text: "a copy of that creature for as long as that creature remains tapped" (Zygon
    // Infiltrator), "… for as long as this Equipment remains attached to it" (Blade of Shared Souls).
    let _cpLasts = null;
    if (!_massCopy && /\s+for$/.test(targetDescRaw)) {
      targetDescRaw = targetDescRaw.replace(/\s+for$/, '');
      const c = _getConditionOfOwnSentence(copyMatch.index);
      if (c && c._lasts) _cpLasts = c;
    }
    // "Exile another nontoken artifact creature you control: … becomes a copy of the exiled creature" (Curie): what the cost says. It is picked
    // on the board, the player exiling it by hand.
    const _cpCost = !_massCopy && isBecomesCopy && /^the exiled (?:creature|artifact|permanent)\b/.test(targetDescRaw) &&
      String(permanent.abilityFullText || '').match(/^[^:"]*\bexile ((?:an?|another) [^:,"]+ you control)[:,]/i);
    if (_cpCost) targetDescRaw = targetDescRaw.replace(/^the exiled \w+/, _cpCost[1].toLowerCase());
    const _cpThat = !_massCopy && isBecomesCopy && targetDescRaw.match(/^(?:that (?:creature|permanent|artifact|spell)|it)(\s+until\s+.+)?$/);
    if (_cpThat) {
      const _cpLine = oracle.lastIndexOf('\n', copyMatch.index - 1) + 1;
      const _cpFull = (permanent.abilityFullText || oracle).toLowerCase();
      const _cpAnte = [...oracleLower.substring(_cpLine, copyMatch.index).matchAll(/\bchoose an?\s+([^.,\n]+)/g)].pop();
      if (/^that spell\b/.test(targetDescRaw)) {
        const _cpSpell = _cpFull.match(/\byou cast an?\s+((?:[a-z]+\s+)*?)spell\b/);
        const _cpKind = _cpSpell ? _cpSpell[1].trim() : '';
        if (_cpSpell && /^(?:permanent|creature|artifact|enchantment|planeswalker|artifact creature)$/.test(_cpKind))
          targetDescRaw = 'a nontoken ' + (_cpKind === 'permanent' ? 'nonland permanent' : _cpKind) + ' you control' + (_cpThat[1] || '');
      } else if (_cpAnte) {
        let _cpDesc = _cpAnte[1].trim();
        if (/\bfrom among them$/.test(_cpDesc) && /\b(?:are|is) put into exile\b/.test(_cpFull))
          _cpDesc = _cpDesc.replace(/\s*from among them$/, ' in exile');
        targetDescRaw = (/^[aeiou]/.test(_cpDesc) ? 'an ' : 'a ') + _cpDesc + (_cpThat[1] || '');
      } else {
        // "Tap another target creature and put a stun counter on it. This creature becomes a copy of that creature …" (Zygon Infiltrator),
        // "tap target creature an opponent controls. Then you may have this card become a copy of that creature" (Kimahri): the target.
        // (A question asked first, "you may have …", puts the copy on a later line of the fired text.)
        const _cpTarget = [...oracleLower.substring(permanent.isSpell || permanent.isManualEffect ? 0 : _cpLine, copyMatch.index).matchAll(/\b(another |other )?target ((?:[\w-]+ )*?(?:creature|permanent|artifact)(?: (?:you control|an opponent controls|you don't control))?)\b(?=\s+and\b|[.,])/g)];
        if (_cpTarget.length === 1) {
          targetDescRaw = (_cpTarget[0][1] ? 'another ' : '') + _cpTarget[0][2] + (_cpThat[1] || '');
          _copySourceTargeted = true;
        }
      }
    }
    // Detect "mana value less than or equal to the amount of mana spent to cast" restriction. Strip it from targetDesc so the
    // type-restriction logic below isn't confused by it.
    let maxManaValueParam = null;
    const mvSpentMatch = targetDescRaw.match(/\s+with\s+mana\s+value\s+less\s+than\s+or\s+equal\s+to\s+the\s+amount\s+of\s+mana\s+spent\s+to\s+cast\b[^,]*/i);
    const targetDesc = mvSpentMatch
      ? (targetDescRaw.slice(0, mvSpentMatch.index) + targetDescRaw.slice(mvSpentMatch.index + mvSpentMatch[0].length)).trim()
      : targetDescRaw;
    if (mvSpentMatch) maxManaValueParam = 'spentToCast';
    // Detect the zone the copy target is drawn from. By default the target is a battlefield permanent, but cards like Shifting Woodland
    // copy "target permanent card in your graveyard" — the copy-target picker must look in that zone instead.
    let copyTargetZone = null, copyTargetZoneOwner = 'any';
    const _copyZoneMatch = targetDesc.match(/\b(?:in|from)\s+(your|a|an|all|each|target\s+player'?s?|(?:an?\s+)?opponent'?s?)?\s*(graveyards?|exile)\b/i);
    if (_copyZoneMatch) {
      copyTargetZone = /exile/i.test(_copyZoneMatch[2]) ? 'exile' : 'graveyard';
      copyTargetZoneOwner = /^your$/i.test((_copyZoneMatch[1] || '').trim()) ? 'you' : 'any';
    }
    // "a creature card exiled with this Equipment" (Assimilation Aegis), "… exiled with it" (Lazav, Wearer of Faces; Mimeoplasm, Revered One):
    // only the exiled cards marked as exiled with the ability's source.
    const _copyExiledWith = !_massCopy && isBecomesCopy && /\bcard exiled with (?:it|this [\w-]+)\b/.test(targetDesc);
    if (_copyExiledWith) copyTargetZone = 'exile';
    const isNonlegendaryRestriction = /\bnonlegendary\b/.test(targetDesc);
    const isNonAuraRestriction = /non-?aura/i.test(targetDesc);
    let restriction = null;
    // Collect every major card type named in the copy-target description. A card like Absorbing Man can copy "artifact, non-Aura
    // enchantment, or land" — accept any of the listed types rather than only the first one matched by an if/else chain.
    const _copyTypeList = [];
    for (const [re, t] of [[/creature/, 'Creature'], [/artifact/, 'Artifact'], [/enchantment/, 'Enchantment'],
      [/planeswalker/, 'Planeswalker'], [/\bland\b/, 'Land']]) if (re.test(targetDesc)) _copyTypeList.push(t);
    const _copyBothTypes = _copyTypeList.length === 2 && /\b(?:artifact|enchantment|land) creature\b/.test(targetDesc);
    if (_copyTypeList.length) {
      restriction = (p) => {
        // ("An artifact creature" is both.)
        if (!_copyTypeList[_copyBothTypes ? 'every' : 'some'](t => p.types.includes(t))) return false;
        // "non-Aura enchantment" — reject an Aura.
        if (isNonAuraRestriction && (p.subtypes || []).includes('Aura')) return false;
        if (isNonlegendaryRestriction && p.supertypes.includes('Legendary')) return false;
        return true;
      };
    } else if (/nonland/.test(targetDesc)) {
      restriction = (p) => !p.types.includes('Land');
    } else if (/permanent/.test(targetDesc)) {
      // A "permanent card" in a graveyard/exile zone can sit beside instants/sorceries, so restrict to actual permanent card types rather
      // than matching everything.
      const PERMANENT_CARD_TYPES = ['Creature', 'Land', 'Artifact', 'Enchantment', 'Planeswalker', 'Battle'];
      restriction = (p) => (p.types || []).some(t => PERMANENT_CARD_TYPES.includes(t)) &&
        !(isNonAuraRestriction && (p.subtypes || []).includes('Aura'));
    }
    // "each other token you control becomes a copy of that token" (Brudiclad).
    if (_massCopy && /\btoken\b/.test(targetDesc)) {
      const _tokBase = restriction;
      restriction = (p) => !!p.isToken && (!_tokBase || _tokBase(p));
    }
    // "a nontoken nonland permanent you control" (The Myriad Pools' "that spell", read above).
    if (/\bnontoken\b/.test(targetDesc)) {
      const _ntBase = restriction;
      restriction = (p) => !p.isToken && (!_ntBase || _ntBase(p));
    }
    // "target creature with a counter on it" (Volrath, the Shapestealer) / "with a +1/+1 counter on it" — restrict to permanents currently
    // carrying a (or a specific) counter. Empty group1 means any counter type qualifies.
    const counterOnItMatch = targetDesc.match(/\bwith\s+(?:(?:a|an)\s+)?([\w+/]*)\s*counters?\s+on\s+(?:it|them)\b/i);
    if (counterOnItMatch) {
      const requiredCounterType = counterOnItMatch[1] ? counterOnItMatch[1].trim() : null;
      const baseRestriction = restriction;
      restriction = (p) => {
        if (baseRestriction && !baseRestriction(p)) return false;
        const counters = p.counters || {};
        if (requiredCounterType) return (counters[requiredCounterType] || 0) > 0;
        return Object.values(counters).some(v => v > 0);
      };
    }
    // Parse "except" clause for copy modifications
    const copyParams = { copySource: null, restriction, maxManaValue: maxManaValueParam };
    if (_copySourceTargeted) copyParams.sourceTargeted = true;
    // What is copied, as a target picker reads it: the type words above leave out a subtype ("another target Dinosaur you control" —
    // Sunfrill Imitator), "attacking" (Tilonalli's Skinshifter) and "with mana value X" (The Mycosynth Gardens). getCopyCandidates asks
    // this too, on a _restrictionState.
    if (!_massCopy && !copyTargetZone && _copySourceTargeted) {
      const _cfDesc = targetDesc.replace(/^(?:up\s+to\s+one\s+)?(?:another\s+|other\s+|one\s+other\s+)?(?:target\s+)?/i, '')
        .replace(/\s+until\s+(?:end of turn|the next end step|your next turn)\b.*$/i, '')
        .replace(/\s+on\s+the\s+battlefield\b.*$/i, '')
        .trim();
      // Only for words the type test does not read ("artifact, non-Aura enchantment, or land" — Absorbing Man — is read there, and the
      // generic reader takes that list for "land").
      const _cfRest = _cfDesc.toLowerCase().replace(/\bwith\s+(?:(?:a|an)\s+)?[\w+/]*\s*counters?\s+on\s+(?:it|them)\b/g, ' ')
        .replace(/\b(?:you control|an opponent controls|you don't control|and\/or|or|and|non-?aura|nonland|nonlegendary|nontoken|creatures?|artifacts?|enchantments?|planeswalkers?|lands?|permanents?)\b/g, ' ')
        .replace(/[\s,]+/g, '');
      // (Nor words about another object or a choice, which that reader cannot know: "that crewed it this turn" — Mindlink Mech, "card
      // exiled with it" — Mimeoplasm, "of the chosen type" — Mirror of the Forebears.)
      const _cfUnread = /\b(?:cards?|exiled|crewed|chosen|that|named)\b/i.test(_cfDesc);
      const _cf = _cfRest && !_cfUnread ? buildAppliesToFromText(_cfDesc) : null;
      if (_cf && _cf.fn && !_cf.isSelf && !_cf.isSpellTarget) copyParams.targetFilter = _cf.fn;
    }
    // "This creature becomes a copy of another target creature" (Cryptoplasm): the card itself is not one of the targets. (Not True
    // Polymorph's "target X becomes a copy of another target Y": "another" is other than the first target.)
    if (!_massCopy && isBecomesCopy && /^(?:up\s+to\s+one\s+)?(?:another|other|one\s+other)\b/i.test(targetDescRaw)) {
      const _ocHead = oracleLower.slice(Math.max(oracleLower.lastIndexOf('.', copyMatch.index - 1), oracleLower.lastIndexOf('\n', copyMatch.index - 1)) + 1, copyMatch.index);
      if (/(?:^|[\s,])(?:this\s+[a-z]+|it|he|she)\s*$/.test(_ocHead) && !/\btarget\b/.test(_ocHead)) copyParams.copyOtherThanSource = true;
      // (Blade of Shared Souls: nor the equipped creature.)
      if (/(?:^|[\s,])(?:equipped|enchanted) [a-z]+\s*$/.test(_ocHead)) copyParams.copyOtherThanTarget = true;
    }
    if (_massCopy) {
      copyParams.massCopy = true;
      if (_mcSourceYouControl) copyParams.sourceYouControl = true;
      // "…become copies of that card" (Deceiver of Form): the revealed card is in no zone the site shows, so it is linked to the fired
      // ability (the "Linked card" button).
      if (_mcLinkedCard) {
        copyParams.copyFromLinkedCard = true;
        if (/\bif a creature card is revealed this way\b/.test(oracleLower)) copyParams.linkedRequireCreature = true;
        permanent._linkedCardSlot = { label: 'Revealed card', max: 1 };
      }
    }
    // ("Target creature on the battlefield or creature card in a graveyard", Taskmaster, Mercenary Mimic: both lists.)
    if (copyTargetZone && /\bon the battlefield or\b/.test(targetDesc)) copyParams.copyTargetBoardToo = true;
    if (copyTargetZone) { copyParams.copyTargetZone = copyTargetZone; copyParams.copyTargetZoneOwner = copyTargetZoneOwner; }
    if (_copyExiledWith) copyParams.copyExiledWithSource = true;
    // "…a copy of another target artifact or creature you control" (Saheeli, Sublime Artificer), "a creature an opponent controls" (Mocking
    // Doppelganger): who controls what is copied. "a creature that crewed it this turn" (Mindlink Mech): the site keeps no record of who
    // crewed, but only creatures you control can crew (CR 702.122a), so that much is read.
    else if (!_massCopy) {
      if (/\b(?:you control|that crewed it)\b/.test(targetDesc)) copyParams.sourceYouControl = true;
      else if (/\b(?:an opponent controls|you don't control)\b/.test(targetDesc)) copyParams.sourceOpponentControls = true;
    }
    // Imprint: "becomes a copy of the exiled card" — Dermotaxi.
    // The copy source is resolved at apply time from the most-recent imprinted exile entry. Self-target the source perm so the result of
    // the activated ability is visible in the inspector once the user has imprinted a card (the user's intent in imprinting + selecting the
    // card is to see what the copy looks like).
    const _isExiledCardCopy = /^the\s+(?:exiled|imprinted)\s+cards?$/.test(targetDesc.trim());
    if (_isExiledCardCopy) copyParams.copyFromExiledCard = true;
    if (exceptClause) {
      const _exAt = oracle.toLowerCase().indexOf('except', copyMatch.index);
      Object.assign(copyParams, parseCopyExceptions(oracle.slice(_exAt + 6), permanent, card));
    }
    // Also check full oracle for "that copy/it isn't legendary" (Spark Double pattern)
    if (!copyParams.notLegendary && (/(?:that copy|the copy|it(?:'s)?) (?:is not|isn'?t) legendary/i.test(oracle) ||
        (_massCopy && /\bthose \w+ aren'?t legendary\b/i.test(oracle)))) copyParams.notLegendary = true;
    // For "enters as a copy" the source perm itself is what becomes the copy (selfTarget). For "becomes a copy" used inside a triggered
    // ability, the effect's target is the underlying source perm (Vehicle), not the trigger pseudo-permanent — leave targetId unset and let
    // _pinAbilityEffectsToSource pin it to the actual source.
    //
    // Inside an activated ability's effect text (Dermotaxi), don't emit the COPY effect statically — it will be re-parsed when the
    // activated ability fires, and remapped to target the original source via _addAbilityPseudo. copyClauseSpans is still populated above
    // so other regex parsers (addTypeRegex etc.) don't refire on the "except" clause. A copy on a line behind a toggle ("You may have this
    // card become a copy of …. If you do, …" — Gogo, Mysterious Mime) waits for the toggle like the rest of the line.
    const _cpToggle = _getConditionForPos(copyMatch.index);
    const _cpAsked = _cpToggle && _cpToggle._toggle ? _cpToggle : null;
    if (_massCopy) {
      const _mcSubj = _massCopy.subject.charAt(0).toUpperCase() + _massCopy.subject.slice(1);
      const _mcEff = pushEff('1', EFFECT_TYPE.COPY, copyParams,
        { appliesTo: _massCopy.fn, scope: 'global', selfTarget: false, affectsSelf: !_massCopy.excludesSelf },
        `${_mcSubj}: each becomes a copy of ${_mcLinkedCard ? 'the revealed card' : _mcPrintedDesc}${exceptClause ? ', except ' + exceptClause : ''}.`,
        { _oraclePos: copyMatch.index });
      if (_cpAsked) _mcEff.asLongAsCondition = _cpAsked;
      for (const kw of _mcGainedKeywords) {
        const _kwCap = kw.charAt(0).toUpperCase() + kw.slice(1);
        pushEff('6', EFFECT_TYPE.ADD_ABILITY, { ability: _kwCap },
          { appliesTo: _massCopy.fn, scope: 'global', selfTarget: false, affectsSelf: !_massCopy.excludesSelf },
          `${_mcSubj} gain ${kw}.`, { _oraclePos: copyMatch.index });
      }
    } else if (!_isInActivatedEffect(copyMatch.index)) {
      const _cpEff = pushEff('1', EFFECT_TYPE.COPY, copyParams,
        // ("As this artifact enters, you may have it become a copy of …", Cursed Mirror; "As this creature transforms …", Olag: is the card itself: with no target it copied nothing.)
        { appliesTo: null, scope: 'targeted', selfTarget: !isBecomesCopy || _isExiledCardCopy ||
          /^as this \w+ (?:enters|transforms)\b[^.]*$/i.test(oracle.slice(_sentStartBefore(copyMatch.index), copyMatch.index).trim()) },
        `${isBecomesCopy ? 'Becomes' : 'Enter as'} a copy of ${targetDesc}${exceptClause ? ', except ' + exceptClause : ''}.`);
      // "Equipped creature becomes a copy of …": its row, and _pinAboutAttached, name it.
      const _cpAttached = isBecomesCopy && oracle.slice(0, copyMatch.index).match(/(?:^|[\n.,]\s*)((?:equipped|enchanted) [a-z]+)\s*$/i);
      if (_cpAttached) copyClauseSpans.push({ start: _sentStartBefore(copyMatch.index), end: copyMatch.index });
      if (_cpAttached) _cpEff.desc = `${_cpAttached[1].charAt(0).toUpperCase()}${_cpAttached[1].slice(1)} becomes a copy of ${targetDesc}${exceptClause ? ', except ' + exceptClause : ''}.`;
      const _cpCond = _cpAsked || _cpLasts;
      if (_cpCond) _cpEff.asLongAsCondition = _cpCond;
      // "Any number of target creatures you control each become a copy of that creature" (Polymorphous Rush): the copies are the targets,
      // as many as were picked.
      if (isBecomesCopy) {
        const _cpStart = _sentStartBefore(copyMatch.index);
        const _cpSubject = oracle.substring(_cpStart, copyMatch.index).trim();
        if (/^(?:any number of|up to \w+) target\b/i.test(_cpSubject)) {
          const _cpApplies = buildAppliesToFromText(_cpSubject);
          if (_cpApplies && _cpApplies.isSpellTarget && _cpApplies.maxTargets > 1) _applyTargetInfo(_cpEff, _cpApplies, _cpApplies.fn);
        } else {
          // "Target artifact or creature becomes a copy of …" (True Polymorph), "Until your next turn, target legendary creature you
          // control becomes a copy of …" (The Animus): the copy is that target. Without its restriction the picker offered every permanent,
          // and a fired ability pinned the copy to its own source (Shapesharer became the copy, not the Shapeshifter it targets).
          const _cpOne = stripDurationPrefix(_cpSubject.replace(/^.*,\s+(?=target\b)/i, '')).trim();
          if (/^(?:up to one\s+)?(?:an?other\s+|other\s+)?target\b/i.test(_cpOne)) {
            const _cpApplies = buildAppliesToFromText(_cpOne);
            if (_cpApplies && _cpApplies.isSpellTarget && !(_cpApplies.maxTargets > 1)) _applyTargetInfo(_cpEff, _cpApplies, _cpApplies.fn);
          }
        }
      }
    }
  }

  // --- Generic Supertype Changes (Layer 4) ---
  // Handles "are basic", "are legendary", "becomes snow", and "isn't snow".
  const SUPERTYPE_BY_WORD = { basic: 'Basic', legendary: 'Legendary', snow: 'Snow', world: 'World' };
  // One supertype change for `filterText` (the match's group 2 is the supertype); its clause is then consumed.
  function _pushSupertypeEff(type, verb, match, filterText, subjPos) {
    const supertype = SUPERTYPE_BY_WORD[match[2].toLowerCase()];
    const { fn, desc, isSelf, isTargeted, needsTargetSelection, maxTargets } = buildAppliesToFromText(filterText);
    const eff = pushEff('4', type, { supertypes: [supertype] },
      { isSelf, isTargeted, fn, selfAffect: isSelf ? true : detectSelfAffect(filterText) }, `${filterText} ${verb} ${supertype}. ${desc}`,
      { _oraclePos: subjPos });
    _applyTargetInfo(eff, { isSpellTarget: !!needsTargetSelection, maxTargets: maxTargets || 1 }, fn);
    copyClauseSpans.push({ start: match.index, end: match.index + match[0].length });
  }
  const addSupertypeRegex = /(?:^|[.;])\s*(.+?)\s+(?:you (?:control|own)\s+)?(?:are|is|becomes?)\s+(basic|legendary|snow|world)\b(?:\s+until\s+(?:end\s+of\s+turn|your\s+next\s+turn))?/gmi;
  let addSupertypeMatch;
  while ((addSupertypeMatch = addSupertypeRegex.exec(oracle)) !== null) {
    if (_isInActivatedEffect(addSupertypeMatch.index) || _isInTriggeredSentence(addSupertypeMatch.index)) continue;
    // Skip clauses already consumed by a copy "except …" (e.g. Sakashima "except it's legendary in addition to its other types") — that's a
    // Layer-1 copy modification, not a separate Layer-4 supertype change.
    const _asStart = addSupertypeMatch.index, _asEnd = addSupertypeMatch.index + addSupertypeMatch[0].length;
    if (copyClauseSpans.some(r => _asStart < r.end && _asEnd > r.start)) continue;
    // The subject is in the supertype's own sentence: the lazy match can start sentences earlier.
    let filterText = addSupertypeMatch[1].trim().split(/\.\s+/).pop().trim();
    const _asSubjPos = addSupertypeMatch.index + addSupertypeMatch[0].indexOf(addSupertypeMatch[1]) + addSupertypeMatch[1].lastIndexOf(filterText);
    // "If that card is snow, …" (Scrying Sheets) is a condition, not a supertype change.
    if (/^(?:then\s+)?if\b/i.test(filterText)) continue;
    filterText = filterText.replace(/\s+and\s+land\s+cards?\s+in\s+your\s+library\b.*$/i, '').trim();
    if (!filterText || !filterReferencesPermanents(filterText)) continue;
    // "Destroy target land that is snow or could produce {C}" (Break the Ice) only says which land.
    if (/\bthat$/i.test(filterText)) continue;
    if (_youStrippedAfterSubject(addSupertypeMatch) && !/\byou (?:control|own)\b/i.test(filterText)) filterText += _yoursAsSaid(addSupertypeMatch[0]);
    _pushSupertypeEff(EFFECT_TYPE.ADD_TYPE, 'are', addSupertypeMatch, filterText, _asSubjPos);
  }

  const removeSupertypeRegex = /(?:^|[.;])\s*(.+?)\s+(?:isn't|is not|aren't|are not|is no longer|are no longer)\s+(basic|legendary|snow|world)\b(?:\s+until\s+(?:end\s+of\s+turn|your\s+next\s+turn))?/gmi;
  let removeSupertypeMatch;
  while ((removeSupertypeMatch = removeSupertypeRegex.exec(oracle)) !== null) {
    if (_isInActivatedEffect(removeSupertypeMatch.index) || _isInTriggeredSentence(removeSupertypeMatch.index)) continue;
    // Skip clauses already consumed by a copy "except …" (e.g. Spark Double "and it isn't legendary") — losing Legendary is part of the
    // Layer-1 copy, not a separate Layer-4 supertype change.
    const _rsStart = removeSupertypeMatch.index, _rsEnd = removeSupertypeMatch.index + removeSupertypeMatch[0].length;
    if (copyClauseSpans.some(r => _rsStart < r.end && _rsEnd > r.start)) continue;
    const _rsSpan = removeSupertypeMatch[1].trim();
    // The subject is in the supertype's own sentence: the lazy match can start sentences earlier ("Return target creature card … to the
    // battlefield. Then if the gift was promised and that creature isn't legendary, create a token …" — Coiling Rebirth, whose "if" is a
    // condition).
    const filterText = _rsSpan.split(/\.\s+/).pop().trim();
    const _rsSubjPos = removeSupertypeMatch.index + removeSupertypeMatch[0].indexOf(removeSupertypeMatch[1]) + removeSupertypeMatch[1].lastIndexOf(filterText);
    if (/^(?:then\s+)?if\b/i.test(filterText)) continue;
    if (!filterText || !filterReferencesPermanents(filterText)) continue;
    // "Create a … token that's a copy of that creature, except it's not legendary" (Delina, Wild Mage) describes the token, not anything on
    // the battlefield. The rest of that sentence ("…, is a Reflection in addition to its other types, and has haste" — The Apprentice's
    // Folly) is about the token too.
    if (/\bcreates?\b[^.]*\btokens?\b/i.test(_rsSpan)) {
      const _sentenceEnd = oracle.indexOf('.', _rsEnd);
      copyClauseSpans.push({ start: _rsStart, end: _sentenceEnd < 0 ? oracle.length : _sentenceEnd });
      continue;
    }
    _pushSupertypeEff(EFFECT_TYPE.REMOVE_TYPE, "isn't", removeSupertypeMatch, filterText, _rsSubjPos);
  }

  // --- Aura Target Restriction: parse "Enchant [permanent type(s)]" from oracle text ---
  // Auras have "Enchant [type]" as the first line; use it to restrict which permanents are valid targets.
  const enchantLineMatch = oracle.match(/^Enchant\s+(.+?)(?:\n|$)/im);
  if (enchantLineMatch) {
    const enchantTarget = enchantLineMatch[1].trim();
    const auraRestriction = buildAuraRestriction(enchantTarget);
    if (auraRestriction) _markTargeted('auraRestriction', auraRestriction);
    if (!permanent._auraRestriction) permanent._auraRestriction = auraRestriction;
    if (auraRestriction && !permanent._auraTargetRestriction) permanent._auraTargetRestriction = buildEnchantTargetRestriction(enchantTarget);
    if (auraRestriction && ENCHANT_OTHER_AURA_RE.test(enchantTarget)) permanent._enchantNeedsOtherAura = true;
    _markEnchantControl(enchantTarget);
  }

  function detectSelfAffect(text) {
    const t = text.toLowerCase().trim();
    return !(t.startsWith('other ') || t.includes('each other') || /\bother\b/.test(t));
  }

  // Detect standalone "loses all creature types" (outside complex aura parser)
  // Helper: clause-start before `idx` (last . / ; / newline + 1).
  const _clauseStart = (idx) => {
    const before = oracle.substring(0, idx);
    return Math.max(before.lastIndexOf('.'), before.lastIndexOf(';'), before.lastIndexOf('\n')) + 1;
  };
  // Skip if matched text sits inside an activated-ability effect ("{cost}: …": colon in same clause). The effect is handled via the
  // pseudo-perm when the ability fires.
  const _losesAllCTMatch = /loses? all creature types/i.exec(oracle);
  const _isLosesInActivatedAbility = _losesAllCTMatch
    && oracle.substring(_clauseStart(_losesAllCTMatch.index), _losesAllCTMatch.index).includes(':');
  // Skip when "lose all creature types" is in the same clause as "have base P/T" (handled by generalBasePTRegex with the correct filter).
  const _losesCTInBasePTClause = _losesAllCTMatch
    && /have\s+base\s+power\s+and\s+toughness/i.test(oracle.substring(_clauseStart(_losesAllCTMatch.index), _losesAllCTMatch.index + 30));
  // Self / targeted "[subject] gains/is/are/becomes all creature types".
  // - "Target creature gains all creature types until end of turn" (Amoeboid Changeling activated).
  // - "target creature has base power and toughness 4/4 and gains all creature types" (Glamer Gifter).
  // - "target creature has base power and toughness 4/4, gains all creature types, and gains flying"
  //   (Wings of Velis Vel): the middle item of a comma list.
  // - "this creature gets +2/+2 and is all creature types" (Undercover Skrull) — the self subject
  //   may be separated from the verb by an earlier conjunct (handled by the [^.;:]*? span). Matching
  //   it here avoids the generic setTypeRegex capturing "this creature gets +2/+2 and" as the filter.
  const gainsAllCTMatch = /\b(?:target\s+([\w][\w\s]*?(?=\s+(?:(?:has|have|gets?)\b[^.;:]*?(?:\band|,)\s+)?(?:gains?|is|are|becomes?)\s+all\s+creature\s+types))(?:\s+(?:has|have|gets?)\b[^.;:]*?(?:\band|,))?|(?:this\s+(?:creature|permanent|card|token)|it)\b[^.;:]*?)\s+(?:gains?|is|are|becomes?)\s+all\s+creature\s+types/i.exec(oracle);
  // ("Creatures target player controls get +0/+1 and gain all creature types", Shields of Velis Vel: a group, below.)
  const _isGainsInActivatedAbility = gainsAllCTMatch && /^(?:player|opponent) controls?\b/i.test(gainsAllCTMatch[1] || '') || gainsAllCTMatch && oracle.substring(_clauseStart(gainsAllCTMatch.index), gainsAllCTMatch.index).includes(':');
  if (gainsAllCTMatch && !_isGainsInActivatedAbility && !effects.some(e => e.params && e.params.gainsAllCreatureTypes && e.selfTarget && e.sourceId === permanent.id)) {
    const rawFilter = gainsAllCTMatch[1];
    const isSelf = !rawFilter;
    const { fn } = rawFilter ? buildAppliesToFromText(rawFilter.trim()) : { fn: null };
    const gainsAllCTCond = _getConditionForPos(gainsAllCTMatch.index);
    pushEff('4', EFFECT_TYPE.ADD_TYPE, { gainsAllCreatureTypes: true }, { appliesTo: fn, scope: 'targeted', selfTarget: isSelf },
      'Gains all creature types.',
      { targetRestriction: fn, asLongAsCondition: gainsAllCTCond || undefined });
  }

  // "[subject] [gets +1/+1 and] has all names of nonlegendary creature cards in addition to its name" (Spy Kit): layer 3, its own name
  // kept; "named X" then reads the names too (_stateHasName). The quality is the card's own words; the boost before "and" is read apart.
  {
    const allNamesRe = /(?:^|[.;\n]\s*)([^.;:\n]*?)\s+(?:(?:gets?|has|have)\b[^.;:\n]*?\band\s+)?(?:has|have|gains?)\s+all\s+names\s+of\s+([a-z\s-]*?)\s*cards\s+in\s+addition\s+to\s+(?:its|their)\s+names?/gi;
    let nm;
    while ((nm = allNamesRe.exec(oracle)) !== null) {
      const subject = stripDurationPrefix(nm[1].trim());
      const pos = nm.index + nm[0].length - 1;
      if (!subject || _isInActivatedEffect(pos) || _isInTriggeredSentence(pos)) continue;
      const applies = buildAppliesToFromText(subject);
      const { fn, desc, isSelf, isTargeted } = applies;
      if (!isSelf && !fn) continue;
      const quality = nm[2].trim().toLowerCase();
      const eff = pushEff('3', EFFECT_TYPE.SET_NAME, { allNamesOf: quality || true },
        { isSelf, isTargeted, fn, selfAffect: isSelf ? true : detectSelfAffect(subject) },
        `${subject.charAt(0).toUpperCase() + subject.slice(1)} has all names of ${quality ? quality + ' ' : ''}cards in addition to its name. ${desc || ''}`.trim());
      const cond = _getConditionForPos(nm.index);
      if (cond) eff.asLongAsCondition = cond;
      _applyTargetInfo(eff, applies, fn);
    }
  }

  // A group as the subject: "creatures you control have base power and toughness X/X and gain all creature types" (Mirror Entity, fired),
  // "creatures you control get +2/+0 and gain all creature types" (Volatile Claws). The base P/T or boost before the "and" is read by its
  // own parser.
  {
    const groupAllCTRegex = /(?:^|[.;]\s*)([^.;:\n]*?)\s+(?:(?:have|has|gets?)\b[^.;:\n]*?\band\s+)?(?:gains?|are|is|becomes?)\s+all\s+creature\s+types/gim;
    let gm;
    while ((gm = groupAllCTRegex.exec(oracle)) !== null) {
      const subject = stripDurationPrefix(gm[1].trim());
      if (!subject || /^(?:(?:up to \w+ |another )?target\b|this\s|it$|that\s|those\s|enchanted\s|equipped\s)/i.test(subject)) continue;
      if (/\b(?:whenever|when|if|create|creates|target(?! (?:player|opponent) controls?$))\b/i.test(subject)) continue;
      const pos = gm.index + gm[0].length - 1;
      if (_isInActivatedEffect(pos) || _isInTriggeredSentence(pos)) continue;
      if (!filterReferencesPermanents(subject)) continue;
      const applies = buildAppliesToFromText(subject);
      if (applies.isSelf || applies.isTargeted || !applies.fn) continue;
      pushEff('4', EFFECT_TYPE.ADD_TYPE, { gainsAllCreatureTypes: true },
        { appliesTo: applies.fn, scope: 'global', selfTarget: false, affectsSelf: detectSelfAffect(subject) },
        `${subject} are every creature type. ${applies.desc}`,
        { asLongAsCondition: _getConditionForPos(gm.index) || undefined, _targetPlayerScoped: applies.isTargetPlayerControl || undefined });
    }
  }

  // Changeling keyword ability → Layer 4 self-effect granting all creature types. (The keyword on a line of its own or in a keyword list —
  // not "create a … token with changeling", which left Maskwood Nexus itself every creature type and its creatures not.)
  if (/^(?:[a-z0-9{} ]+[,;]\s*)*changeling\s*(?:[,;]|$)/im.test(oracle) &&
      !effects.some(e => e.type === EFFECT_TYPE.ADD_TYPE && e.params.gainsAllCreatureTypes && e.selfTarget && e.sourceId === permanent.id)) {
    pushEff('4', EFFECT_TYPE.ADD_TYPE, { gainsAllCreatureTypes: true }, { appliesTo: null, scope: 'targeted', selfTarget: true },
      'Changeling — this permanent is every creature type.',
      // Printed Changeling is a characteristic-defining ability (CR 702.73a): it applies before the other effects in its layer regardless
      // of timestamp (CR 613.3).
      { id: `${permanent.id}_eff_changeling`, isCDA: true });
  }

  if (/loses? all creature types/i.test(oracle) && !_isLosesInActivatedAbility && !_losesCTInBasePTClause && !effects.some(e => e.params.losesAllCreatureTypes || e.params.losesAllCreatureTypesOnly)) {
    // Determine scope: self, enchanted/equipped, or targeted ("target X")
    const isSelfLose = /\b(this creature|this permanent|this card|this token|it)\s+loses? all creature types/i.test(oracle);
    const isEnchanted = /(?:enchanted|equipped)\s+(?:(?:non\w+\s+)?(?:creature|permanent|land|artifact|enchantment|planeswalker|battle|vehicle))\s+loses? all creature types/i.test(oracle);
    const isTargetedLose = /\btarget\s+\w+(?:\s+\w+)?\s+loses? all creature types/i.test(oracle);
    let losesAllCTAppliesTo = null;
    if (isTargetedLose) {
      const m = /\btarget\s+([\w][\w\s]*?(?=\s+loses?))/i.exec(oracle);
      if (m) losesAllCTAppliesTo = buildAppliesToFromText(m[1].trim()).fn;
    }
    // The subject may sit before an earlier conjunct: "Target creature gets +3/-3 and loses all creature types" (Nameless Inversion),
    // "Creatures target player controls get -2/-0 and lose all creature types" (Ego Erasure). Without it the effect would be global with no
    // filter.
    let losesAllCTSubject = null;
    if (!isSelfLose && !isEnchanted && !isTargetedLose) {
      const loseIdx = oracle.search(/\bloses? all creature types/i);
      const subjM = oracle.substring(_clauseStart(loseIdx), loseIdx)
        .match(/^\s*(?:until end of turn,\s*)?(.+?)\s+(?:gets?|gains?|has|have|becomes?|is|are)\b/i);
      if (subjM && filterReferencesPermanents(subjM[1])) {
        const subjResult = buildAppliesToFromText(subjM[1].trim());
        if (subjResult.fn || subjResult.needsTargetSelection) losesAllCTSubject = subjResult;
      }
    }
    if (losesAllCTSubject) {
      const { fn, isSelf, isTargeted, needsTargetSelection, maxTargets, isTargetPlayerControl } = losesAllCTSubject;
      const eff = pushEff('4', EFFECT_TYPE.REMOVE_TYPE, { losesAllCreatureTypesOnly: true },
        { isSelf, isTargeted, fn }, `Loses all creature types.`);
      _applyTargetInfo(eff, { isSpellTarget: !!needsTargetSelection, maxTargets: maxTargets || 1, isTargetPlayerControl: !!isTargetPlayerControl }, fn);
    } else {
    pushEff('4', EFFECT_TYPE.REMOVE_TYPE, { losesAllCreatureTypesOnly: true }, {
        appliesTo: losesAllCTAppliesTo,
        scope: (isSelfLose || isEnchanted || isTargetedLose) ? 'targeted' : 'global',
        selfTarget: isSelfLose || false,
      },
      `Loses all creature types.`,
      { targetRestriction: losesAllCTAppliesTo });
    }
  }

  // ---- Layer 4: Type changes ----
  const addTypeRegex = /(?:^|[.;])\s*(?:all\s+|each\s+)?(.+?)\s+(?:you (?:control|own)\s+)?(?:are|is|have|has|becomes?)\s+(.+?)\s+in addition to (?:its|their) other\b.*?types/gmi;
  // skip-ranges merged with copyClauseSpans so other regex parsers don't refire on already-consumed copy/except text.
  const addTypeMatchRanges = copyClauseSpans.slice();

  // ---- "[subject] lose[s] all land types [and abilities][, and they gain "…" / and has "…"]" ----
  // Alpine Moon ("Lands your opponents control named N lose …", once the name is chosen) and Ultima, Origin of Oblivion ("For as long as
  // that land has a blight counter on it, it loses …").
  {
    const loseLandTypesRegex = /(?:^|[.;])\s*([^;\n"]+?)\s+loses?\s+all\s+land\s+types(\s+and\s+abilities)?(?:,?\s+and\s+(?:(?:they|it)\s+)?(?:gains?|ha(?:s|ve))\s+"([^"]+)")?/gmi;
    let llMatch;
    while ((llMatch = loseLandTypesRegex.exec(oracle)) !== null) {
      const llPos = _getMatchContentPos(llMatch.index);
      if (_isInActivatedEffect(llPos)) continue;
      if (!permanent.isSpell && !permanent.isManualEffect && _isInTriggeredSentence(llPos)) continue;
      let llSubject = llMatch[1].trim().split(/\.\s+/).pop().trim();
      // "For as long as target land has a blight counter on it, target land …": true of the land itself, and read from it as it is now.
      let llCond = null;
      const llLasts = llSubject.match(/^for as long as .+? has an? ([\w+/]+) counter on it,\s*(.+)$/i);
      if (llLasts) {
        const counterType = llLasts[1];
        llSubject = llLasts[2].trim();
        llCond = (s) => ((s.counters && s.counters[counterType]) || 0) > 0;
      }
      // (The line-condition pass may already have taken "as long as … on it" out, leaving "For,".)
      llSubject = stripDurationPrefix(llSubject).replace(/^for,\s*/i, '');
      // Nothing happens until the name is chosen.
      let llName = null;
      const llNamed = llSubject.match(/^(.+?)\s+named\s+(.+)$/i);
      if (llNamed) { llSubject = llNamed[1].trim(); llName = llNamed[2].trim().toLowerCase(); }
      // An Aura's "Enchanted land loses all land types and abilities and has "…" and "…"" (Lithoform Blight): the Aura parser reads the
      // abilities; only the land types are lost here.
      if (/^(?:enchanted|equipped|fortified)\s/i.test(llSubject)) {
        const e = pushEff('4', EFFECT_TYPE.REMOVE_TYPE, { losesAllLandTypesOnly: true }, { appliesTo: null, scope: 'targeted' },
          `${llSubject} loses all land types.`);
        const c = _getConditionForPos(llMatch.index);
        if (c) e.asLongAsCondition = c;
        continue;
      }
      if (!filterReferencesPermanents(llSubject)) continue;
      const llBuilt = buildAppliesToFromText(llSubject);
      let llFn = llBuilt.fn;
      if (llName) {
        const inner = llFn;
        llFn = (p, allStates, effectCtrl) => inner(p, allStates, effectCtrl) && String(p.name || '').toLowerCase() === llName;
      }
      const llCtx = { isSelf: llBuilt.isSelf, isTargeted: llBuilt.isTargeted, fn: llFn,
                      selfAffect: llBuilt.isSelf ? true : detectSelfAffect(llSubject) };
      const llWho = llName ? `${llSubject} named ${llNamed[2].trim()}` : llSubject;
      const llStart = effects.length;
      pushEff('4', EFFECT_TYPE.REMOVE_TYPE, { losesAllLandTypesOnly: true }, llCtx, `${llWho} lose all land types. ${llBuilt.desc}`);
      if (llMatch[2]) pushEff('6', EFFECT_TYPE.REMOVE_ABILITIES, {}, llCtx, `${llWho} lose all abilities. ${llBuilt.desc}`);
      if (llMatch[3]) {
        const llAbility = llMatch[3].trim();
        pushEff('6', EFFECT_TYPE.ADD_ABILITY, { ability: llAbility }, llCtx, `${llWho} gain "${llAbility}". ${llBuilt.desc}`);
      }
      llCond = llCond || _getConditionForPos(llMatch.index);
      // A counter the same spell or ability puts there ("put a blight counter on target land. For as long as that land has a blight counter
      // on it, …") says how long the effect lasts; it begins once the player has placed that counter (_lastingCondition).
      if (!(llCond && llCond._lasts) && (permanent.isSpell || permanent.abilitySourceId) && /\bput an? [\w+/]+ counter on\b/i.test(oracle)) llCond = null;
      for (let ei = llStart; ei < effects.length; ei++) {
        effects[ei].abilityGroupId = `${permanent.id}_loseLandTypes_${llStart}`;
        effects[ei]._oraclePos = llMatch.index;
        if (llCond) effects[ei].asLongAsCondition = llCond;
        _applyTargetInfo(effects[ei], llBuilt, llFn);
      }
      addTypeMatchRanges.push({ start: llMatch.index, end: llMatch.index + llMatch[0].length });
    }
  }
  let addTypeMatch;
  while ((addTypeMatch = addTypeRegex.exec(oracle)) !== null) {
    // Skip matches that overlap a copy clause already consumed by copyRegex (e.g. Mindlink Mech: "becomes a copy of …, except it is a
    // vehicle artifact in addition to its other types" — the type is added via copyParams, not a separate effect). (measured from the
    // match's content: its leading "." may be the copy sentence's own).
    const _atStart = _getMatchContentPos(addTypeMatch.index);
    const _atEnd = addTypeMatch.index + addTypeMatch[0].length;
    if (copyClauseSpans.some(r => _atStart < r.end && _atEnd > r.start)) continue;
    // 'All Slivers have "{1}: This permanent becomes the creature type of your choice in addition to its other types …"' (Mistform Sliver):
    // an "in addition to" inside a quote is the granted ability's own text, parsed when that ability is fired; the grant is the full-text
    // reader's.
    {
      const _atAddnPos = addTypeMatch.index + addTypeMatch[0].search(/\sin addition to (?:its|their) other\b/i);
      const _atLinePrefix = oracle.substring(oracle.lastIndexOf('\n', _atAddnPos - 1) + 1, _atAddnPos);
      if ((_atLinePrefix.match(/"/g) || []).length % 2 === 1) continue;
    }
    let filterText = addTypeMatch[1].trim();
    let becomesText = addTypeMatch[2].trim();
    // (Cards in a graveyard, no permanents: Ashes of the Fallen, _reachZoneCards.)
    if (/^(?:each |all )?[a-z ]*cards? in your graveyard$/i.test(filterText)) continue;
    // "Target land you control becomes a 0/0 creature with haste that's still a land. That land becomes an Island in addition to its other
    // types" (earthbend on The Legend of Kyoshi): the lazy capture took the first sentence's verb. The sentence that says "in addition" is
    // the last one, and the sentences before it are left for the other parsers.
    let _atRangeStart = addTypeMatch.index;
    if (!becomesText.includes('"') && /\.\s/.test(becomesText)) {
      const tail = becomesText.split(/\.\s+/).pop();
      const own = tail.match(/^(.+?)\s+(?:you (?:control|own)\s+)?(?:are|is|have|has|becomes?)\s+(.+)$/i);
      if (own) {
        // On an ability line read as part of the whole card, that sentence waits for the ability to fire.
        const tailPos = addTypeMatch.index + addTypeMatch[0].lastIndexOf(tail);
        if (!permanent.isSpell && !permanent.isManualEffect && (_isInTriggeredSentence(tailPos) || _isInActivatedEffect(tailPos))) continue;
        filterText = own[1].trim();
        becomesText = own[2].trim();
        _atRangeStart = addTypeMatch.index + addTypeMatch[0].lastIndexOf(tail);
      }
    }
    // "Target creature has flying and is an Angel in addition …" (Valkyrie's Call): the lazy capture took "has" as the verb, leaving the
    // keywords at the front of the type text.
    let _addTypeFrontKeywords = [];
    {
      const frontKw = becomesText.match(/^([^"]+?)\s+and\s+(?:is|are|becomes?)\s+(.+)$/i);
      // Likewise "it has flying and is a Knight in addition …" (Skyknight Squire) and "Each creature you control but don't own gets +2/+2,
      // has menace and deathtouch, and is a Pirate …" (Don Andres). Not Auras and Equipment ("Enchanted creature gets +4/+4, has flying and
      // first strike, and is an Angel …"), which have their own parser.
      if (frontKw && !/\b(?:enchanted|equipped)\b/i.test(addTypeMatch[1]) && /^(?:you (?:control|own)\s+)?ha(?:s|ve)\b/i.test(addTypeMatch[0].slice(addTypeMatch[0].indexOf(addTypeMatch[1]) + addTypeMatch[1].length).trim())) {
        const parts = frontKw[1].toLowerCase().split(/,\s*(?:and\s+)?|\s+and\s+/).map(k => k.trim()).filter(Boolean);
        if (parts.length && parts.every(k => KEYWORD_SET.has(k))) {
          _addTypeFrontKeywords = parts.map(k => k.charAt(0).toUpperCase() + k.slice(1));
          becomesText = frontKw[2].trim();
        }
      }
      // "… have base power and toughness 4/4, have flying, and are Angels in addition …" (Sigarda's Summons): the keywords are the middle
      // item of the list.
      const midKw = becomesText.match(/^base\s+power\s+and\s+toughness\s+(\d+\/\d+),\s+(?:ha(?:s|ve)|gains?)\s+([^".]+?),\s+and\s+(?:is|are|becomes?)\s+(.+)$/i);
      if (midKw && !_addTypeFrontKeywords.length && !/\b(?:enchanted|equipped)\b/i.test(addTypeMatch[1])) {
        const parts = midKw[2].toLowerCase().split(/,\s*(?:and\s+)?|\s+and\s+/).map(k => k.trim()).filter(Boolean);
        if (parts.length && parts.every(k => KEYWORD_SET.has(k))) {
          _addTypeFrontKeywords = parts.map(k => k.charAt(0).toUpperCase() + k.slice(1));
          // (Only the P/T and the type words are kept: "4/4 Angels".)
          becomesText = `${midKw[1]} ${midKw[3]}`;
        }
      }
    }
    // "Create a token that's a copy of that creature, except it's a Spirit in addition to its other types" (Hofri Ghostforge) describes the
    // token, not anything on the battlefield.
    if (/\bcreates?\b/i.test(filterText)) continue;
    // The lazy capture starts at the line start, so an explicit target subject can arrive with the sentences before it attached ("Put it
    // onto the battlefield. Target creature").
    {
      const lastSentence = filterText.split(/\.\s+/).pop().trim();
      // ("Put each creature card exiled … onto the battlefield …. Any number of target creatures each are a 1/1 Spirit …" — Ghost Vacuum,
      // once fired.)
      if (lastSentence !== filterText && _lastSentenceTargetSubject(filterText) === lastSentence) {
        // On an ability line read as part of the whole card, that sentence waits for the ability to fire.
        // (A target of a permanent's own ability as well: Worf, Intelligence Contractor.)
        if ((!permanent.isSpell && !permanent.isManualEffect || !/^(?:(?:until|for as long as) [^,]+,\s*)?(?:up to \w+ |another )?target\s/i.test(lastSentence)) &&
            (_isInTriggeredSentence(_atStart) || _isInActivatedEffect(_atStart))) continue;
        filterText = lastSentence;
      }
      // "Put seven +1/+1 counters on this artifact. This artifact becomes a 0/0 Spirit creature in addition …" (Haunted Screen, fired): the
      // source is the subject. Not on an ability line read as part of the whole card; that sentence is parsed when the ability fires. ("Put
      // a +1/+1 counter on this card. Until end of turn, this card becomes a Dragon in addition …" — Sarkhan, Dragon Ascendant: the
      // duration comes before the subject.)
      else if (lastSentence !== filterText && /^this (?:card|creature|permanent|token|artifact|land|enchantment|vehicle|equipment)$/i.test(stripDurationPrefix(lastSentence)) &&
               !_isInTriggeredSentence(_atStart + addTypeMatch[0].search(/\S/)) && !_isInActivatedEffect(_atStart)) filterText = stripDurationPrefix(lastSentence);
      // "…Put those cards onto the battlefield under your control. Then each creature you control becomes a Phyrexian in addition …"
      // (Breach the Multiverse): a spell's last sentence about everything of one kind you control.
      else if (lastSentence !== filterText && permanent.isSpell && /^(?:each|all)\s+[\w-]+$/i.test(lastSentence) &&
               /\byou control\s+(?:are|is|becomes?)\b/i.test(addTypeMatch[0])) filterText = lastSentence.replace(/^(?:each|all)\s+/i, '');
    }
    // Skip triggered/activated ability text that matched the regex
    const _atFLower = filterText.toLowerCase();
    if (_atFLower.includes('whenever ') || _atFLower.includes('when ') || _atFLower.includes('if ') || _atFLower.length > 100) continue;
    // Skip if filterText doesn't reference permanents (e.g. "hand size", "life total")
    if (!filterReferencesPermanents(filterText)) continue;
    // Skip compound enchantment clauses (handled by enchant transform parser Fix 17)
    if (/(?:enchanted|equipped)\s+\w+\s+has\s+base\s+power|loses\s+all/i.test(filterText)) continue;
    // Skip "have base power and toughness X/Y and are [type]" — handled by generalBasePTRegex
    if (/\bhave\s+base\s+power\s+and\s+toughness\b/i.test(filterText)) continue;
    // Multiplayer: restore "you control" stripped by optional regex group
    let addTypeFilterText = filterText;
    if (_youStrippedAfterSubject(addTypeMatch) && !/\byou (?:control|own)\b/i.test(addTypeFilterText)) addTypeFilterText += _yoursAsSaid(addTypeMatch[0]);
    addTypeFilterText = stripDurationPrefix(addTypeFilterText)
      // "For as long as that creature has a shadow counter on it, target creature is a Wraith …"
      .replace(/^for as long as [^,]+,\s*/i, '')
      // "Each creature you control but don't own gets +2/+2, has menace and deathtouch, and is a Pirate …" (Don Andres): the boost before
      // the list's later items is the boost parser's. (Auras and Equipment have their own parser, as below.)
      .replace(/^((?!.*\b(?:enchanted|equipped)\b).*?)\s+gets?\s+[+-][\dx]+\/[+-][\dx]+\s*,?$/i, '$1');
    // "Target creature gains haste and becomes a Pirate in addition …" (Coercive Recruiter), "… has flying and is an Angel in addition …"
    // (Valkyrie's Call): the keywords before the "and" belong to the same subject. haveAbilityRegex skips this span as already handled.
    let _addTypeLeadKeywords = [];
    {
      const leadKw = addTypeFilterText.match(/^(.+?)\s+(?:gains?|ha(?:s|ve))\s+([^".]+?)\s+and$/i);
      if (leadKw) {
        // (parseKeywordList is declared further down and reads a const not yet initialised here.)
        const parts = leadKw[2].toLowerCase().split(/,\s*(?:and\s+)?|\s+and\s+/).map(k => k.trim()).filter(Boolean);
        // ("gains bushido 1 and becomes a Samurai …" — Sensei Golden-Tail — has a numbered keyword.)
        const _firedAbility = permanent.isTriggeredAbility || permanent.isActivatedAbility;
        if (parts.length && parts.every(k => KEYWORD_SET.has(k) || (_firedAbility && KEYWORD_SET.has(k.replace(/\s+\d+$/, ''))))) {
          addTypeFilterText = leadKw[1].trim();
          _addTypeLeadKeywords = parts.map(k => k.charAt(0).toUpperCase() + k.slice(1));
        }
      }
    }
    const _addTypeApplies = buildAppliesToFromText(addTypeFilterText);
    const { fn, desc, isSelf, isTargeted } = _addTypeApplies;
    const selfAffect = detectSelfAffect(addTypeFilterText);
    // Strip quoted ability text from becomesText before parsing types e.g. 'lifelink and "Other commanders you control get +2/+2 and have
    // lifelink," and is a Performer'
    // -> 'lifelink and  and is a Performer' -> parseBecomesType only sees type words
    const cleanedBecomesText = becomesText.replace(/"(?:[^"\\]|\\.)*"/g, '').replace(/\s{2,}/g, ' ').trim();
    const parsed = parseBecomesType(cleanedBecomesText);
    addTypeMatchRanges.push({ start: _atRangeStart, end: addTypeMatch.index + addTypeMatch[0].length });
    const addTypeCond = _getConditionForPos(addTypeMatch.index);
    const addTypeEffCountBefore = effects.length;

    // Determine whether "in addition to" covers colors, types, or both. "in addition to its other colors and types" → both added "in
    // addition to their other creature types" → only types added, colors are SET
    const fullAdditionText = addTypeMatch[0];
    const inAdditionClause = fullAdditionText.match(/in addition to (?:its|their) other\b(.*?)types/i);
    const additionCoversColors = inAdditionClause && /colors?\b/i.test(inAdditionClause[1]);

    // Assign a shared abilityGroupId (CR 613: all parts of the same effect apply together)
    const _addAbilityGroupId = `${permanent.id}_addType_${effects.length}`;

    // Also extract P/T from becomesText (e.g. "6/6 blue Leviathan creatures")
    const ptMatch = becomesText.match(/(\d+)\/(\d+)/);
    const _ctx = { isSelf, isTargeted, fn, selfAffect };
    if (ptMatch) {
      pushEff('7b', EFFECT_TYPE.SET_PT, { power: parseInt(ptMatch[1]), toughness: parseInt(ptMatch[2]) }, _ctx,
        `${filterText} have base P/T ${ptMatch[1]}/${ptMatch[2]}. ${desc}`);
      // generalBasePTRegex below does not repeat it.
      addTypeMatchRanges[addTypeMatchRanges.length - 1].setPT = true;
    }
    // "with power and toughness each equal to its mana value" (Opalescence, Starfield of Nyx)
    const _addTypeEnd = addTypeMatch.index + addTypeMatch[0].length;
    const afterMatchText = _throughSentenceEnd(oracle, _addTypeEnd, _addTypeEnd);
    const combinedMVText = becomesText + ' ' + afterMatchText;
    if (!ptMatch && /(?:base\s+)?power\s+and\s+(?:base\s+)?toughness\s+(?:each\s+)?equal\s+to\s+(?:its|their)\s+(?:mana\s+value|converted\s+mana\s+cost)/i.test(combinedMVText)) {
      pushEff('7b', EFFECT_TYPE.SET_PT, { useMV: true }, _ctx, `${filterText} have P/T equal to mana value. ${desc}`);
    }

    // Also extract colors from becomesText
    const addedColors = [];
    for (const [colorName, colorCode] of Object.entries(COLOR_NAMES)) {
      if (becomesText.toLowerCase().includes(colorName)) addedColors.push(colorCode);
    }
    if (addedColors.length > 0) {
      // "in addition to" covers colors → ADD; covers only types → SET.
      const colorEffectType = additionCoversColors ? EFFECT_TYPE.ADD_COLOR : EFFECT_TYPE.SET_COLOR;
      pushEff('5', colorEffectType, { colors: addedColors }, _ctx, `${filterText} become ${addedColors.join(', ')}. ${desc}`);
    } else if (/\bcolorless\b/i.test(becomesText) && !additionCoversColors) {
      // ("It … becomes a colorless artifact in addition to its other types": its other types, not its other colors. Xathrid Gorgon)
      pushEff('5', EFFECT_TYPE.SET_COLOR, { colors: [] }, _ctx, `${filterText} become colorless. ${desc}`);
    }

    if (parsed.gainsAllLandTypes) {
      pushEff('4', EFFECT_TYPE.ADD_TYPE, parsed.nonbasicOnly ? { gainsAllLandTypes: true, nonbasicOnly: true } : { gainsAllLandTypes: true }, _ctx,
        `${filterText} are every ${parsed.nonbasicOnly ? 'nonbasic ' : ''}land type. ${desc}`);
    } else if (parsed.gainsAllCreatureTypes) {
      pushEff('4', EFFECT_TYPE.ADD_TYPE, { gainsAllCreatureTypes: true }, _ctx, `${filterText} are every creature type. ${desc}`);
    } else if (parsed.types.length > 0 || parsed.subtypes.length > 0 || (parsed.supertypes && parsed.supertypes.length > 0)) {
      pushEff('4', EFFECT_TYPE.ADD_TYPE, { types: parsed.types, subtypes: parsed.subtypes, supertypes: parsed.supertypes || [] }, _ctx,
        `${filterText} are also ${becomesText}. ${desc}`);
    }

    // Handle "with [abilities]" from parseBecomesType
    if (parsed.grantedAbilities && parsed.grantedAbilities.length > 0) {
      if (parsed.grantedAbilities.includes('__NO_ABILITIES__')) {
        pushEff('6', EFFECT_TYPE.REMOVE_ABILITIES, {}, _ctx, `${filterText} lose all abilities. ${desc}`);
      } else {
        for (const ability of parsed.grantedAbilities) {
          pushEff('6', EFFECT_TYPE.ADD_ABILITY, { ability }, _ctx, `${filterText} gain ${ability}. ${desc}`);
        }
      }
    }

    // Parse "and has [abilities]" text that follows "in addition to its other types" E.g., Bello: "...in addition to its other types and
    // has indestructible, haste, and "...""
    const matchEndPos = addTypeMatch.index + addTypeMatch[0].length;
    const afterMatch = oracle.substring(matchEndPos);
    // ("… in addition to its other types and it has annihilator 2" — Idol of False Gods: the pronoun repeats the subject.)
    const andHasMatch = afterMatch.match(/^\s+and\s+(?:(?:it|they|he|she)\s+)?(?:has|have|gains?)\s+(.+)/i);
    if (andHasMatch) {
      // Extend the match range to include the "and has..." text for overlap detection
      addTypeMatchRanges[addTypeMatchRanges.length - 1].end = matchEndPos + andHasMatch[0].length;
      const abilityText = andHasMatch[1].trim().replace(/\.\s*$/, '');
      // Extract quoted abilities
      const quotedAbilities = [];
      let cleanText = abilityText.replace(/[""\u201c]((?:[^""\u201d]|'(?!(?:\s|$|,)))*)[""\u201d]/g, (m, inner) => {
        quotedAbilities.push(inner.trim());
        return '';
      });
      // Parse keyword abilities. Use the canonical KEYWORD_SET (module scope).
      const kwParts = cleanText.trim().replace(/^(?:,\s*)?(?:and\s+)?/i, '')
        // ("gains flying, first strike, lifelink, and hexproof" — Enter the Avatar State.)
        .split(/,\s*(?:and\s+)?|\s+and\s+/).map(s => s.trim()).filter(Boolean);
      const parsedKws = [];
      for (const said of kwParts) {
        const part = said.toLowerCase();
        if (KEYWORD_SET.has(part)) {
          parsedKws.push(part.split(' ').map(w => w.charAt(0).toUpperCase() + w.slice(1)).join(' '));
        } else {
          // Parameterized: "ward {2}", "toxic 1"
          const pm = part.match(/^(\w+(?:\s+\w+)?)\s+(.+)$/);
          if (pm && KEYWORD_SET.has(pm[1])) parsedKws.push(pm[1].split(' ').map(w => w.charAt(0).toUpperCase() + w.slice(1)).join(' ') + ' ' + pm[2]);
          // ("… and have "Equipped creature gets +2/+0," equip Pirate {1}, and equip {3}": Gemcutter Buccaneer.)
          else if (_keywordItem(said)) parsedKws.push(_keywordItem(said));
        }
      }
      const allAbilities = [...parsedKws, ...quotedAbilities];
      for (const ability of allAbilities) {
        pushEff('6', EFFECT_TYPE.ADD_ABILITY, { ability }, _ctx, `${filterText} gain ${ability}. ${desc}`);
      }
    }

    for (const ability of [..._addTypeLeadKeywords, ..._addTypeFrontKeywords]) {
      pushEff('6', EFFECT_TYPE.ADD_ABILITY, { ability }, _ctx, `${addTypeFilterText} gain ${ability}. ${desc}`);
    }

    // Attach "as long as" condition to all effects generated from this addType match
    if (addTypeCond) {
      for (let ei = addTypeEffCountBefore; ei < effects.length; ei++) effects[ei].asLongAsCondition = addTypeCond;
    }
    // CR 613: Tag all effects from this ability with a shared group ID
    for (let ei = addTypeEffCountBefore; ei < effects.length; ei++) effects[ei].abilityGroupId = _addAbilityGroupId;
    // A "target X" subject keeps its restriction, without which a fired ability takes the effect for its source's own and pins it there
    // (Neurok Transmuter, Doc Ock). Not a subject that is a guess for a pronoun, unless it is a rider resolved to its target or names
    // several targets ("Up to two target creatures each are …"), which a guess never does.
    if (_addTypeApplies.isSpellTarget) {
      const _atGuessed = _isGuessedTargetSubject(addTypeFilterText, addTypeMatch.index);
      for (let ei = addTypeEffCountBefore; ei < effects.length; ei++) {
        if (effects[ei].scope === 'targeted' && !effects[ei].selfTarget && !effects[ei].targetRestriction &&
            (!_atGuessed || _isRiderEffect(effects[ei]) || _addTypeApplies.maxTargets > 1)) _applyTargetInfo(effects[ei], _addTypeApplies, fn);
      }
    }
  }

  // Spans where setTypeRegex emitted a colour, so becomesColorRegex below does not repeat it.
  const _stColorRanges = [];
  const setTypeRegex = /(?:^|[.;])\s*(?:all\s+|each\s+)?(.+?)\s+(?:you (?:control|own)\s+)?(?:are|is|becomes?)\s+(.+?)(?:\.|$)/gmi;
  const _stNextSentenceRegex = /^\.[ \t]*(?:all\s+|each\s+)?[^.\n]+?\s+(?:you (?:control|own)\s+)?(?:are|is|becomes?)\s+[^.\n]/i;
  let setTypeMatch;
  while ((setTypeMatch = setTypeRegex.exec(oracle)) !== null) {
    const mStart = setTypeMatch.index;
    const mEnd = mStart + setTypeMatch[0].length;
    // The match takes its closing period, which the next sentence on the same line needs as its opening one ("All creatures become black.
    // All lands become Swamps."). Hand it back when that sentence has an "is / are / becomes" of its own; otherwise the search moves on as
    // before. (Not on a triggered line read as part of the whole card: "When this creature dies, if it's not a Spirit, return it …. It's a
    // Spirit Detective" — Otherworldly Escort — belongs to the trigger and is parsed when it fires.)
    if (setTypeMatch[0].endsWith('.') && _stNextSentenceRegex.test(oracle.slice(mEnd - 1)) &&
        !_isInTriggeredSentence(mEnd)) setTypeRegex.lastIndex = mEnd - 1;
    const overlaps = addTypeMatchRanges.some(r => mStart < r.end && mEnd > r.start);
    if (overlaps) continue;

    // "{T}: Target creature becomes …" is an activated ability: it does nothing until fired, and firing parses the effect text on its own,
    // without the cost.
    if (_isInActivatedEffect(mStart)) continue;
    let filterText = setTypeMatch[1].trim();
    // The lazy filter group can run across a sentence boundary ("Untap up to six target lands. Up to six target lands become …"). When the
    // last sentence names its own targets, that alone is the subject. (Pronoun subjects — "…. It becomes" — are left as captured; they are
    // resolved or skipped further down.)
    if (/\.\s/.test(filterText)) {
      const _lastSentence = filterText.split(/\.\s+/).pop().trim();
      // (Not on a triggered line read as part of the whole card: "Whenever this creature deals combat damage to a player, you may choose
      // any number of target lands … Each of those lands is an 8/8 …" — Liege of the Tangle — is the trigger's, parsed when it fires.)
      if (/^(?:(?:up to \w+|any number of|\w+ or \w+|\w+)\s+(?:other\s+)?)?target\s/i.test(_lastSentence)) {
        if (!permanent.isSpell && !permanent.isManualEffect && _isInTriggeredSentence(mStart + setTypeMatch[0].search(/\S/))) continue;
        filterText = _lastSentence;
      }
      // "…, then shuffle. Until end of turn, target land becomes …" (Rampaging Growth). Not on a triggered line read as part of the whole
      // card (Sparkshaper Visionary). ("Untap target land you control. Until your next turn, it becomes a 5/5 Elemental creature" — Nissa,
      // Vital Force, fired, its pronoun written out as the target.)
      else if (/^until (?:end of turn|your next turn),\s*(?:(?:up to \w+|any number of|\w+ or \w+|\w+)\s+(?:other\s+)?)?target\s/i.test(_lastSentence) &&
               !_isInTriggeredSentence(mStart + setTypeMatch[0].search(/\S/))) filterText = _lastSentence;
      // "Put two +1/+1 counters on this card. This card becomes a God Warrior Hero" (Donald Blake). Not on a triggered line read as a whole
      // card ("When … dies, return it. She's a land named Moon", Princess Yue): that sentence belongs to the trigger and is parsed when it
      // fires. ("Untap this card. Until your next turn, this card becomes a land" — Hydro-Man, Fluid Felon, fired: the duration comes
      // before the subject.)
      else if (/^this (?:card|creature|permanent|token)$/i.test(stripDurationPrefix(_lastSentence)) &&
               !_isInTriggeredSentence(mStart + setTypeMatch[0].search(/\S/))) filterText = stripDurationPrefix(_lastSentence);
      // "Put a +1/+1 counter on target creature you control. Untap it. Until end of turn, it gets +1/+1 and becomes a Doctor" (I'm a
      // Doctor, Not a . . .): "it" is the target named earlier, which is the subject. Left whole, the run of sentences failed the length
      // check below.
      else if (/^(?:it|they)(?:\s+gets?\s+[+-][\dX]+\/[+-][\dX]+\s+and)?$/i.test(stripDurationPrefix(_lastSentence)) &&
               !_isInTriggeredSentence(mStart + setTypeMatch[0].search(/\S/))) {
        const _earlier = filterText.split(/\.\s+/).slice(0, -1).join('. ');
        const _targets = [..._earlier.matchAll(/\b(?:(?:up to \w+|any number of|another|other)\s+)*target\s+[^.;]+/gi)];
        // ("turn any number of target tapped nontoken creatures face down. They're 2/2 Horror creatures" — Illithid Harvester: "face down"
        // says what the verb does, not which creatures.)
        if (_targets.length) filterText = _targets[_targets.length - 1][0].replace(/\s+face (?:down|up)$/i, '').trim();
      }
    }
    // "You may have target land become a Plains" (Graceful Antelope): the land is the subject.
    filterText = filterText.replace(/^you may have\s+(?=(?:up to \w+\s+)?(?:another\s+|other\s+)?target\b)/i, '');
    // "…target creature or planeswalker that's green or white" (Noxious Grasp): a relative clause describing the object, not a sentence
    // that sets anything.
    if (/\bthat$/i.test(filterText)) continue;
    let becomesText = setTypeMatch[2].trim();
    if (becomesText.toLowerCase().includes('in addition to')) continue;
    // "becomes the creature type of your choice": nothing happens until a type is chosen, and the choice is then written into the text
    // ("becomes a Goblin") before re-parsing.
    if (/\btype of your choice\b/i.test(becomesText)) continue;

    // 'becomes a 3/3 red and green Elemental creature with "Whenever this creature attacks, …"' (Raging Ravine): the match stops at the
    // first period inside the quoted ability. Lift the whole quote out; it is granted further down with the other "with" abilities.
    let _stQuotedAbility = null;
    // 'becomes a Ferengi Officer and gains "You may play lands from your graveyard" and "You may play an additional land on each of your
    // turns."' (Nog, Ambitious Cadet): a list of quoted grants is the quoted-ability parser's; cut it whole, or the first quote's words are
    // read as what the permanent becomes.
    const _qGainsList = /\s+and\s+(?:gains?|ha(?:s|ve))\s+"[^"]*"(?:,?\s+(?:and\s+)?"[^"]*")*,?\s+(?:and\s+)?"[^"]*"?$/i;
    if ((becomesText.split('"').length - 1) % 2 === 0) {
      const _ql = becomesText.match(_qGainsList);
      if (_ql && /"$/.test(_ql[0])) becomesText = becomesText.slice(0, _ql.index).trim();
    }
    if ((becomesText.split('"').length - 1) % 2 === 1) {
      // ('becomes a Human Faerie Detective and gains "Whenever …. You may play that card this turn."' — Kellan, Planar Trailblazer: that
      // grant is the quoted-ability parser's.)
      const _ql = becomesText.match(_qGainsList);
      const _qOpen = _ql ? Object.assign([_ql[0], ' gains', ''], { index: _ql.index })
        : becomesText.match(/\s+(?:with|and(\s+(?:gains?|ha(?:s|ve)))?)\s+"([^"]*)$/i);
      const _qClose = oracle.indexOf('"', mEnd);
      if (_qOpen && _qClose >= 0 && !oracle.slice(mEnd, _qClose).includes('\n')) {
        if (!_qOpen[1]) _stQuotedAbility = (_qOpen[2] + '.' + oracle.slice(mEnd, _qClose)).trim().replace(/\.$/, '');
        becomesText = becomesText.slice(0, _qOpen.index).trim();
        setTypeRegex.lastIndex = _qClose;
      }
    }

    // A quote with no period in it arrives whole: 'becomes a Treasure artifact with "{T}, Sacrifice this artifact: Add one mana of any
    // color" and loses all other card types and abilities' (Vraska, Betrayal's Sting).
    if (!_stQuotedAbility) {
      const _qWhole = becomesText.match(/\s+with\s+"([^"]+)"/)
        // ('… artifact creature with flying and "This creature gets +1/+1 for each artifact you control"': Iron Man Armor.)
        || becomesText.match(/(?<=\s+with\s+(?!equip\b)(?:(?!\b(?:has|have|gains?|loses?)\b)[^"])*),?\s+and\s+"([^"]+)"/);
      if (_qWhole) {
        _stQuotedAbility = _qWhole[1].trim().replace(/\.$/, '');
        becomesText = (becomesText.slice(0, _qWhole.index) + becomesText.slice(_qWhole.index + _qWhole[0].length)).trim();
      }
    }
    // "… for as long as you control this Saga" (Welcome to . . .): how long, not what it becomes.
    becomesText = becomesText.replace(/\s+for(?:\s+as\s+long\s+as\b.*)?$/i, '').trim();
    // "… and loses all other [card types and] abilities": the same subject loses its abilities. (loseAllAbilitiesRegex, further down, sees
    // that effect and does not make a second one.)
    let _stLosesAllAbilities = false;
    {
      const _la = becomesText.match(/,?\s+and\s+loses?\s+all\s+(?:other\s+)?(?:card\s+types\s+and\s+)?abilities$/i);
      if (_la) {
        _stLosesAllAbilities = true;
        becomesText = becomesText.slice(0, _la.index).trim();
      }
    }
    // "becomes a 3/3 Elemental creature until end of turn, where 3 is the number of Allies you control" (Vastwood Animist, fired): the
    // count is already written in.
    becomesText = becomesText.replace(/,?\s+where\s+\d+\s+is\s+the\s+number\s+of\b.*$/i, '').trim();

    // "becomes blue and isn't an artifact" (Neurok Transmuter): the loss is read further down, and is no type it gets.
    becomesText = becomesText.replace(/,?\s+and\s+isn't\s+an?\s+\w+$/i, '').trim();

    // "becomes a legendary creature named Mileva, the Stalwart" (Tenth District Hero).
    let _stNewName = null, _stLegendary = false;
    {
      // (Also "a legendary 0/0 Elemental creature with haste named Vitu-Ghazi", "a 6/6 legendary Horror creature named Fenric".)
      const _nm = becomesText.match(/^(an?\s+[\w\s/-]+?)\s+named\s+([A-Z][^"]*)$/);
      if (_nm) { _stNewName = _nm[2].trim(); becomesText = _nm[1].trim(); }
      if (/^an?\s+(?:\d+\/\d+\s+)?legendary\s/i.test(becomesText)) {
        _stLegendary = true;
        becomesText = becomesText.replace(/\blegendary\s+/i, '');
      }
    }

    // Fix: Extract trailing "and have base power and toughness X/Y" before skipWords check.
    // Cards like Kudo: "Other creatures you control are Bears and have base power and toughness 2/2."
    let trailingBasePT = null, _afterPT = '';
    // "a 3/3 creature with vigilance and all creature types" (Soulstone Sanctuary): the types are read as Mutavault's, the keywords as any others.
    becomesText = becomesText.replace(/\s+with\s+([^"]+?),?\s+and\s+all\s+creature\s+types(?=\s+until\b|$)/i, (m, kws) => {
      if (!parseKeywordList(kws).length) return m;
      _afterPT = kws;
      return ' with all creature types';
    });
    const basePTSplit = becomesText.match(/^(.+?)\s+and\s+have\s+(?:base\s+)?power\s+and\s+toughness\s+(\d+)\/(\d+)/i);
    if (basePTSplit) {
      becomesText = basePTSplit[1].trim();
      trailingBasePT = { power: parseInt(basePTSplit[2]), toughness: parseInt(basePTSplit[3]) };
    }
    // Fix: Extract "with [base] power and toughness X/Y" (e.g., "a Bear with base power and toughness 4/2")
    if (!trailingBasePT) {
      const withPTSplit = becomesText.match(/^(.+?)\s+with\s+(?:base\s+)?power\s+and\s+toughness\s+(\d+)\/(\d+)/i);
      if (withPTSplit) {
        // ("… 8/8, flying, and first strike", "… 2/3 and lifelink", "… 7/8 and protection from each of your opponents": the Figures, Frodo.)
        const rest = becomesText.slice(withPTSplit[0].length).replace(/^,?\s+(?:and\s+)?/i, '').replace(/\s+until\b.*$/i, '');
        if (!/^(?:gains?|has|have|loses?|is|are|it|they|until|in)\b/i.test(rest)) _afterPT = rest;
        becomesText = withPTSplit[1].trim();
        trailingBasePT = { power: parseInt(withPTSplit[2]), toughness: parseInt(withPTSplit[3]) };
      }
    }
    // "with base power and toughness each equal to 2 plus 1" (Fractalize, X already a number).
    if (!trailingBasePT) {
      const eqPTSplit = becomesText.match(/^(.+?)\s+with\s+base\s+power\s+and\s+toughness\s+each\s+equal\s+to\s+(\d+)(?:\s+plus\s+(\d+))?$/i);
      if (eqPTSplit) {
        becomesText = eqPTSplit[1].trim();
        const n = parseInt(eqPTSplit[2]) + (eqPTSplit[3] ? parseInt(eqPTSplit[3]) : 0);
        trailingBasePT = { power: n, toughness: n };
      }
    }
    // Fix: Extract "with power and toughness each equal to its mana value/converted mana cost"
    // (March of the Machines, Opalescence, Starfield of Nyx, etc.)
    let useManaValue = false;
    if (!trailingBasePT) {
      const mvPTSplit = becomesText.match(/^(.+?)\s+with\s+(?:base\s+)?power\s+and\s+(?:base\s+)?toughness\s+(?:each\s+)?equal\s+to\s+(?:its|their)\s+(?:mana\s+value|converted\s+mana\s+cost)/i);
      if (mvPTSplit) {
        becomesText = mvPTSplit[1].trim();
        useManaValue = true;
      }
    }
    // "… is a creature with power and toughness each equal to the number of loyalty counters on it" (Spark Rupture): counted on each one, live.
    const ownCount = !trailingBasePT && !useManaValue && becomesText.match(/^(.+?)\s+with\s+(?:base\s+)?power\s+and\s+toughness\s+each\s+equal\s+to\s+the\s+number\s+of\s+([a-z+/\d-]+ counters? on (?:it|them))$/i);
    if (ownCount) becomesText = ownCount[1].trim();
    // Also handle trailing "and have/has power and toughness each equal to its mana value"
    if (!trailingBasePT && !useManaValue) {
      const trailingMVSplit = becomesText.match(/^(.+?)\s+and\s+(?:have|has)\s+(?:base\s+)?power\s+and\s+(?:base\s+)?toughness\s+(?:each\s+)?equal\s+to\s+(?:its|their)\s+(?:mana\s+value|converted\s+mana\s+cost)/i);
      if (trailingMVSplit) {
        becomesText = trailingMVSplit[1].trim();
        useManaValue = true;
      }
    }

    // Strip "until end of turn" / "until your next turn" duration clauses from becomesText. Without this, "creature until end of turn" adds
    // "Until", "End", "Turn" as fake subtypes.
    becomesText = becomesText.replace(/\s+until\s+(?:end\s+of\s+(?:turn|combat|your\s+next\s+turn)|your\s+next\s+turn|the\s+end\s+of\s+(?:turn|combat)|beginning\s+of\s+(?:your|their)\s+next\s+\w+|this\s+(?:creature|card|permanent)\s+leaves\s+the\s+battlefield|its\s+controller's\s+next\s+untap\s+step|the\s+next\s+end\s+step)/i, '').trim();

    // "…becomes a 2/2 blue and black Horror artifact creature until end of turn and can't be blocked this turn" (Dimir Keyrune): the
    // evasion is not a characteristic.
    becomesText = becomesText.replace(/\s+and\s+can't\s+be\s+blocked(?:\s+this\s+turn)?$/i, '').trim();

    // Strip trailing "and gets +X/+Y" (e.g. "becomes green and gets +1/+0") so the "get" skip-word doesn't abort the whole match. The boost
    // itself is handled separately by boostRegex.
    becomesText = becomesText.replace(/\s+and\s+gets?\s+[+-]\d+\/[+-]\d+/i, '').trim();
    // "becomes a Dragon, gets +5/+3, and gains flying and trample" (Dragonsoul Knight): the list's later items are the boost parser's and
    // the keyword parser's.
    becomesText = becomesText.replace(/,\s+gets?\s+[+-][\dX]+\/[+-][\dX]+(?:,?\s+and\s+(?:gains?|ha(?:s|ve))\s+[^"]*)?$/i, '').trim();
    // "becomes a 9/9 Phyrexian Construct artifact creature, loses all abilities, and gains indestructible and toxic 9" (Monument to
    // Perfection): the same list with a loss in the middle.
    becomesText = becomesText.replace(/,\s+loses?\s+all\s+abilities(?:,?\s+and\s+(?:gains?|ha(?:s|ve))\s+[^"]*)?$/i, '').trim();

    // "becomes a 3/2 Construct artifact creature and loses flying" (Chimeric Sphere), "becomes a Bird Giant, and it loses defender"
    // (Ageless Sentinels), "becomes an enchantment and loses all abilities until a player casts a creature spell" (Soul Sculptor): the loss
    // is the ability-removal parsers'.
    becomesText = becomesText.replace(/,?\s+and\s+(?:(?:it|this \w+|target [^,"]+?)\s+)?loses?\s+[^"]*$/i, '').trim();

    // Extract "that's still a [type]" / "that is still a [type]" clauses (Gideon Blackblade pattern) These indicate types to preserve
    // (ADD_TYPE rather than losing them)
    const _stKeepTypes = [];
    const stillMatch = becomesText.match(/\s+that(?:'s| is| are)\s+still\s+(?:a\s+|an\s+)?(.+)$/i);
    if (stillMatch) {
      becomesText = becomesText.slice(0, becomesText.length - stillMatch[0].length).trim();
      const stillTypes = parseBecomesType(stillMatch[1]);
      _stKeepTypes.push(...stillTypes.types);
    }
    // Broad oracle-level scan for "still a/an [type]" — catches follow-up sentences with any
    // phrasing: "It's still a land.", "It is still a land.", "that's still a creature.", etc.
    // Handles contractions and sentence-boundary variations that inline regexes miss.
    if (_stKeepTypes.length === 0) {
      for (const m of oracle.matchAll(/\bstill\s+(?:a\s+|an\s+)?(\w+)/gi)) {
        const _sp = parseBecomesType(m[1]);
        _stKeepTypes.push(..._sp.types.filter(t => !_stKeepTypes.includes(t)));
      }
    }

    // (Such a type is kept where it is there, and not given: a Gideon that Spark Rupture has made a creature and no planeswalker does not become
    // one again, CR 205.1b.)
    const _stStill = [..._stKeepTypes];

    // Extract "with [keyword ability]" clauses from becomesText (e.g. "with indestructible", "with hexproof") These are abilities to grant,
    // not type-change text. Strip before skipWords check.
    const _stGrantAbilities = [];
    if (_afterPT) _stGrantAbilities.push(...parseKeywordList(_afterPT));
    // ("… artifact creature that's no longer an Equipment", Haunted Plate Mail: the one subtype it does lose, and no type it gets.)
    let _stNoLonger = null;
    becomesText = becomesText.replace(/\s+that(?:['\u2019]s| is) no longer an? ([A-Z][\w'-]+)$/i, (_, t) => { _stNoLonger = t; return ''; });
    const withKWMatch = becomesText.match(/\s+with\s+(.+)$/i);
    if (withKWMatch) {
      const withText = withKWMatch[1].trim();
      const foundKWs = /^(?:(?:base )?power|equip)\b/i.test(withText) ? [] : parseKeywordList(withText.replace(/"[^"]*"/g, ''));
      if (foundKWs.length > 0) {
        becomesText = becomesText.slice(0, becomesText.length - withKWMatch[0].length).trim();
        _stGrantAbilities.push(...foundKWs);
      }
    }

    // Extract "and has/gains [ability]" or "and this card/creature has [ability]" trailing clauses
    const andHasMatch = becomesText.match(/\s+and\s+(?:(?:this\s+(?:card|creature|permanent|token)\s+)?(?:has|gains?|have))\s+(.+)$/i);
    if (andHasMatch && !andHasMatch[0].toLowerCase().includes('power and toughness')) {
      const abilText = andHasMatch[1].trim();
      const foundAbils = parseKeywordList(abilText.replace(/"[^"]*"/g, ''));
      if (foundAbils.length > 0) {
        becomesText = becomesText.slice(0, becomesText.length - andHasMatch[0].length).trim();
        _stGrantAbilities.push(...foundAbils);
      }
    }

    // Extract "with equip {N}[ and "[ability]",][ where N is [source] mana value]" This is the Bludgeon Brawl pattern: grants equip with
    // cost = mana value, plus an optional quoted ability (e.g. "Equipped creature gets +1/+0,"). Must be stripped before the skipWords
    // check (blocks on "equipped"/"mana"/"cost"/etc.).
    let _stEquipManaValue = false;
    let _stEquipGrantedAbility = null; // the quoted ability text, with variable substituted
    const equipMVMatch = becomesText.match(
      /\s+with\s+equip\s+\{[^}]*\}(?:\s+and\s+([\u201c"][^\u201d"]*[\u201d"]))?[\s,]*(?:where\s+(\S+)\s+is\s+(?:its|that\s+[a-z]+(?:'s|s)?)\s+(?:mana\s+value|converted\s+mana\s+cost))?/i
    );
    if (equipMVMatch) {
      becomesText = becomesText.slice(0, becomesText.length - equipMVMatch[0].length).trim();
      _stEquipManaValue = true;
      // Capture the quoted ability (e.g. "Equipped creature gets +1/+0,") and replace the numeric variable with "{mana value}" so it reads
      // correctly regardless of cost.
      if (equipMVMatch[1]) {
        const varName = equipMVMatch[2] || '1'; // the variable token (e.g. "1" or "X")
        const varEscaped = varName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        const raw = equipMVMatch[1].replace(/^[\u201c"]|[\u201d",]+$/g, '').trim();
        _stEquipGrantedAbility = raw.replace(new RegExp(`\\+${varEscaped}/`, 'g'), '+{mana value}/')
                                    .replace(new RegExp(`\\+${varEscaped}$`, 'g'), '+{mana value}');
      }
    }

    // "… becomes an Aura enchantment with enchant Forest you control" (Old-Growth Troll, once it has died: _nameTheGroupMeant).
    const enchantLine = permanent.abilitySourceId && becomesText.match(/\s+with (enchant [\w ]+)$/i);
    if (enchantLine) {
      becomesText = becomesText.slice(0, enchantLine.index).trim();
      _stGrantAbilities.push('Enchant ' + enchantLine[1].slice(8).replace(/^(?:Creature|Permanent|Land|Artifact|Enchantment|Planeswalker)\b/, w => w.toLowerCase()));
      const has = oracle.slice(setTypeMatch.index + setTypeMatch[0].length).match(/^\.?\s*This Aura gains "([^"]+)"/i);
      if (has) _stGrantAbilities.push(has[1]);
      // "Enchanted Forest has '{T}: Add {G}{G}' and '…'": what it is then attached to, the ability's pick, has them.
      if (has && /^Enchanted \w+ has '/i.test(has[1])) for (const [, ability] of has[1].matchAll(/(?:^|\s)'(.+?)'(?=$|[\s.,])/g)) {
        pushEff('6', EFFECT_TYPE.ADD_ABILITY, { ability }, { appliesTo: null, scope: 'targeted', selfTarget: false }, `Target ${enchantLine[1].replace(/^enchant /i, '')} gains "${ability}".`);
      }
    }

    const skipWords = ['power', 'toughness', 'p/t', 'base', 'equal', 'unblockable',
      'indestructible', 'hexproof', 'lose', 'gain', 'get', 'put', 'draw',
      'counter', 'target', 'return', 'destroy', 'exile', 'sacrifice',
      'tap', 'untap', 'enters', 'leaves', 'dealt', 'damage', 'life',
      'mana', 'pay', 'cost', 'less', 'more', 'chosen', 'whenever',
      'enchanted', 'equipped', 'attached', 'control', 'own', 'cast',
      'each other', 'affected', 'able', 'unable', 'can\'t', 'don\'t',
      'may', 'must', 'would', 'could', 'should', 'if ', 'when ',
      'attacking', 'blocking', 'tapped', 'untapped', 'face',
      'increased', 'reduced', 'decreased', 'maximum', 'minimum',
      'number', 'total', 'amount', 'size', 'hand', 'library',
      'graveyard', 'revealed', 'discarded', 'prevent', 'instead'];
    const bLower = becomesText.toLowerCase();
    if (skipWords.some(w => bLower.includes(w))) continue;

    const fLower = filterText.toLowerCase();
    // A closing "… an opponent controls" only says whose permanents (Kukemssa Serpent: "Target land an opponent controls becomes an
    // Island"); players anywhere else are not a subject. ("Each creature target player controls loses all abilities and becomes a blue Frog
    // …" — Polymorphist's Jest: the controller clause closes the subject, before "loses all abilities and".)
    const _fNoCtrl = fLower.replace(/\s+loses?\s+all\s+(?:its\s+|their\s+)?abilities\s+and\s*$/, '')
      .replace(/\s+(?:an opponent|your opponents|target opponent|target player|defending player) controls?$/, '');
    // ("At the beginning of your end step, target land you control becomes …" is a trigger too.)
    if (fLower.includes('if ') || fLower.includes('when ') || fLower.includes('whenever ') || fLower.startsWith('at the beginning of ') ||
        fLower.includes('that ') || (fLower.includes('with ') && !/\bwith\s+(?:an?\s|one or more\s)?\s*[\w+/]+\s+counters?\s+on\b/i.test(fLower)) || fLower.includes('enchanted') ||
        fLower.includes('equipped') || _fNoCtrl.includes('opponent') || _fNoCtrl.includes('player') ||
        fLower.includes('hand') || fLower.includes('library') || fLower.includes('graveyard') ||
        fLower.includes('life') || fLower.includes('spell') || fLower.length > 80) continue;
    // "the chosen permanents become …" (Kitesail Larcenist) says nothing until they are chosen; the fired ability names them as targets.
    if (/\bthe chosen (?:permanents?|creatures?|artifacts?|lands?)\b/i.test(fLower)) continue;

    // Skip if filterText doesn't reference permanents (e.g. "hand size", "life total")
    if (!filterReferencesPermanents(filterText)) continue;

    // "It is still a [type]." is a continuation sentence for enchantTransformRegex aura/equip effects. Parsing it here would generate a
    // selfTarget SET_TYPE on the source aura itself (wrong). enchantTransformRegex already merges "It is/has..." continuations and handles
    // them correctly. ("He's still a planeswalker" — Gideon, Champion of Justice: the sentence before it kept the type.)
    if (/^(?:it|he|she|they|this (?:card|creature|permanent))$/i.test(filterText) && /\bstill\b/i.test(becomesText)) continue;

    // Fix: Handle "X loses all abilities and is Y" pattern (e.g. Titania's Song).
    // The setTypeRegex lazily matches the first standalone "is", so filterText becomes "noncreature artifact loses all abilities and"
    // instead of "noncreature artifact". Strip the "loses ... and" suffix to recover the actual subject filter.
    let _stSubjectText = filterText;
    // ("This creature loses this ability and becomes an Aura enchantment" — the Licids, fired; "This creature loses defender and becomes a
    // Human" — Wishful Merfolk.)
    const losesAbilitiesAndMatch = filterText.match(/^(.+?)\s+loses\s+(?:all\s+(?:its\s+)?abilities|this\s+ability|[^",.]+?),?\s+and\s*$/i);
    if (losesAbilitiesAndMatch) _stSubjectText = losesAbilitiesAndMatch[1].trim();

    // Strip leading "Until [duration], " so "until your next turn, up to one target X becomes" correctly identifies the "target" keyword
    // (e.g. Karn, the Great Creator +1 ability).
    _stSubjectText = _stSubjectText.replace(
      /^until\s+(?:end\s+of\s+(?:turn|combat)|your\s+next\s+turn|the\s+end\s+of\s+(?:turn|combat)|beginning\s+of\s+(?:your|their)\s+next\s+\w+)[,\s]+/i,
      ''
    ).trim();

    // Multiplayer: restore "you control" stripped by optional regex group
    if (_youStrippedAfterSubject(setTypeMatch) && !/\byou (?:control|own)\b/i.test(_stSubjectText)) _stSubjectText += _yoursAsSaid(setTypeMatch[0]);
    const _stApplies = buildAppliesToFromText(_stSubjectText);
    const { fn, desc, isSelf, isTargeted } = _stApplies;
    const _stTargetRestriction = isTargeted ? fn : null;
    const selfAffect = isSelf ? true : detectSelfAffect(_stSubjectText);
    const _stScope = (isSelf || isTargeted) ? 'targeted' : 'global';
    const _stAppliesTo = (isSelf || isTargeted) ? null : fn;
    const _stSelfTarget = isSelf || false;

    // Assign a shared abilityGroupId so the engine knows all these effects are part of the same ability. CR 613: once any part of a
    // continuous effect applies to a permanent, all other parts of that same effect also apply to that permanent.
    const _stAbilityGroupId = `${permanent.id}_setType_${effects.length}`;

    // "is not a creature" / "isn't a creature" → REMOVE_TYPE instead of SET_TYPE
    const notATypeMatch = becomesText.match(/^not\s+(?:a\s+)?(.+)$/i);
    if (notATypeMatch) {
      const notParsed = parseBecomesType(notATypeMatch[1]);
      if (notParsed.types.length > 0) {
        const setTypeCond = _getConditionForPos(setTypeMatch.index);
        const eff = pushEff('4', EFFECT_TYPE.REMOVE_TYPE, { types: notParsed.types },
          { appliesTo: _stAppliesTo, scope: _stScope, selfTarget: _stSelfTarget, affectsSelf: selfAffect },
          `${filterText} is not a ${notParsed.types.join(', ')}. ${desc}`);
        if (setTypeCond) eff.asLongAsCondition = setTypeCond;
        if (_stTargetRestriction) eff.targetRestriction = _stTargetRestriction;
        continue;
      }
    }

    const parsed = parseBecomesType(becomesText);
    const _hasColorOnly = /\b(white|blue|black|red|green|colorless)\b/i.test(becomesText);
    if (parsed.types.length === 0 && parsed.subtypes.length === 0 &&
        !parsed.gainsAllLandTypes && !parsed.gainsAllCreatureTypes && !_hasColorOnly) continue;
    const setTypeCond = _getConditionForPos(setTypeMatch.index);
    const setTypeEffCountBefore = effects.length;

    const filterClean = _stSubjectText.toLowerCase().replace(/^(?:all|each|other)\s+/, '').replace(/\s+you control$/, '');
    const filterTypeInfo = normalizeTypeWord(filterClean);

    // Pre-compute the card types required by the filter — used in multiple branches below.
    const filterWords = filterClean.replace(/^non-?\w+,?\s*/, '').split(/\s+/);
    const filterTypes = [];
    for (const fw of filterWords) {
      const fti = normalizeTypeWord(fw);
      if (fti && fti.check === 'type') filterTypes.push(fti.value);
    }

    const _stCtx = { appliesTo: _stAppliesTo, scope: _stScope, selfTarget: _stSelfTarget, affectsSelf: selfAffect };
    if (parsed.gainsAllLandTypes) {
      pushEff('4', EFFECT_TYPE.ADD_TYPE, parsed.nonbasicOnly ? { gainsAllLandTypes: true, nonbasicOnly: true } : { gainsAllLandTypes: true }, _stCtx,
        `${filterText} are every ${parsed.nonbasicOnly ? 'nonbasic ' : ''}land type. ${desc}`);
    } else if (parsed.gainsAllCreatureTypes && (parsed.types.length > 0 || parsed.subtypes.length > 0)) {
      // "becomes a 2/2 creature with all creature types. It's still a land." (Mutavault): every creature type, and the card type it names
      // along with the one it keeps.
      // (The card type first: only a creature has creature types.)
      const allTypes = parsed.types.filter(t => !_stStill.includes(t));
      const keeps = _stKeepTypes.length > 0;
      _stKeepTypes.length = 0;
      pushEff('4', keeps ? EFFECT_TYPE.ADD_TYPE : EFFECT_TYPE.SET_TYPE,
        keeps ? { types: allTypes, subtypes: parsed.subtypes } : { types: allTypes, subtypes: parsed.subtypes, keepSupertypes: true },
        _stCtx, `${filterText} are ${becomesText}. ${desc}`);
      pushEff('4', EFFECT_TYPE.ADD_TYPE, { gainsAllCreatureTypes: true }, _stCtx, `${filterText} are every creature type. ${desc}`);
    } else if (parsed.gainsAllCreatureTypes) {
      // The standalone self/targeted "all creature types" parser above already emits the correctly-scoped effect for self subjects (e.g.
      // Undercover Skrull's compound "this creature gets +2/+2 and is all creature types"). Skip here to avoid a second effect built from
      // the lazily-captured (malformed) subject filter.
      if (effects.some(e => e.params && e.params.gainsAllCreatureTypes && e.sourceId === permanent.id)) continue;
      pushEff('4', EFFECT_TYPE.ADD_TYPE, { gainsAllCreatureTypes: true }, _stCtx, `${filterText} are every creature type. ${desc}`);
    } else if (filterTypeInfo && filterTypeInfo.check === 'type' && parsed.isLandSubtype) {
      const category = filterTypeInfo.value.toLowerCase();
      pushEff('4', EFFECT_TYPE.SET_TYPE, { subtypes: parsed.subtypes, replaceSubtypeCategory: category, keepSupertypes: true, keepTypes: true },
        _stCtx, `${filterText} are ${becomesText}. ${desc}`);
    } else if (parsed.isLandSubtype && !filterTypeInfo) {
      pushEff('4', EFFECT_TYPE.SET_TYPE, { subtypes: parsed.subtypes, replaceSubtypeCategory: 'land', keepSupertypes: true, keepTypes: true },
        _stCtx, `${filterText} are ${becomesText}. ${desc}`);
    } else if (parsed.types.length === 0 && parsed.subtypes.length > 0) {
      // Subtype-only: replace creature subtypes — unless filter restricts to a non-creature card type, in which case ADD_TYPE (Bludgeon
      // Brawl: add Equipment without wiping).
      const filterHasNonCreatureType = filterTypes.some(
        ft => ft !== 'Creature' && ['Artifact', 'Enchantment', 'Land', 'Planeswalker', 'Battle'].includes(ft)
      );
      if (filterHasNonCreatureType || _stEquipManaValue) {
        pushEff('4', EFFECT_TYPE.ADD_TYPE, { subtypes: parsed.subtypes }, _stCtx,
          `${filterText} gain subtype ${parsed.subtypes.join(', ')}. ${desc}`,
          { abilityGroupId: _stAbilityGroupId });
      } else {
        pushEff('4', EFFECT_TYPE.SET_TYPE, { subtypes: parsed.subtypes, replaceSubtypeCategory: 'creature', keepSupertypes: true, keepTypes: true },
          _stCtx, `${filterText} are ${becomesText}. ${desc}`);
      }
    } else if (_stKeepTypes.length > 0) {
      // "still a [type]" — ADD_TYPE preserving existing types/subtypes.
      const allTypes = parsed.types.filter(t => !_stStill.includes(t));
      _stKeepTypes.length = 0; // mark as merged so the legacy safety push below doesn't duplicate
      if (allTypes.length || parsed.subtypes.length) pushEff('4', EFFECT_TYPE.ADD_TYPE, { types: allTypes, subtypes: parsed.subtypes }, _stCtx, `${filterText} are ${becomesText}. ${desc}`);
    } else if (parsed.types.includes('Artifact') && parsed.types.includes('Creature')) {
      // CR 205.1b: what becomes "a [creature type] artifact creature" keeps every card type it had and the subtypes of those; only its
      // creature types are replaced, if a new one is named (a Vehicle under Enchanted Evening; a Golem that becomes a Construct, Vronos).
      if (parsed.subtypes.length === 0) {
        pushEff('4', EFFECT_TYPE.ADD_TYPE, { types: filterTypes.includes('Artifact') ? parsed.types.filter(t => t !== 'Artifact') : parsed.types, subtypes: [] },
          _stCtx, `${filterText} are ${becomesText}. ${desc}`);
      } else {
        pushEff('4', EFFECT_TYPE.SET_TYPE,
          { subtypes: parsed.subtypes, replaceSubtypeCategory: 'creature', keepSupertypes: true, keepTypes: true, addTypes: parsed.types },
          _stCtx, `${filterText} are ${becomesText}. ${desc}`);
      }
      if (_stNoLonger) pushEff('4', EFFECT_TYPE.REMOVE_TYPE, { types: [], subtypes: [_stNoLonger] }, _stCtx, `${filterText} is no longer ${_stNoLonger}. ${desc}`);
    } else {
      // Filter "noncreature artifact" + becomes "artifact creature" → ADD_TYPE for new types only.
      const newTypes = parsed.types.filter(t => !filterTypes.includes(t));
      if (filterTypes.length > 0 && newTypes.length > 0 && filterTypes.every(ft => parsed.types.includes(ft))) {
        pushEff('4', EFFECT_TYPE.ADD_TYPE, { types: newTypes, subtypes: parsed.subtypes }, _stCtx, `${filterText} are ${becomesText}. ${desc}`);
      } else if (parsed.types.length > 0 || parsed.subtypes.length > 0) {
        // Skip emission when both arrays empty — color-only "becomes green" is handled by SET_COLOR below.
        pushEff('4', EFFECT_TYPE.SET_TYPE, { types: parsed.types, subtypes: parsed.subtypes, keepSupertypes: true }, _stCtx,
          `${filterText} are ${becomesText}. ${desc}`);
      }
    }

    if (_stNewName) {
      pushEff('3', EFFECT_TYPE.SET_NAME, { name: _stNewName }, _stCtx, `${filterText} is named "${_stNewName}". ${desc}`);
    }
    if (_stLegendary) {
      pushEff('4', EFFECT_TYPE.ADD_TYPE, { supertypes: ['Legendary'] }, _stCtx, `${filterText} are Legendary. ${desc}`);
    }

    // "loses all [its] abilities and is ..." → Layer 6 REMOVE_ABILITIES on the same subject.
    if ((losesAbilitiesAndMatch && /\bloses\s+all\b/i.test(losesAbilitiesAndMatch[0])) || _stLosesAllAbilities) {
      pushEff('6', EFFECT_TYPE.REMOVE_ABILITIES, {}, _stCtx, `${_stSubjectText} loses all abilities. ${desc}`);
    }

    // P/T from "are X/Y ..." (set variant, no "in addition to")
    const setPtMatch = becomesText.match(/(\d+)\/(\d+)/);
    if (setPtMatch) {
      pushEff('7b', EFFECT_TYPE.SET_PT, { power: parseInt(setPtMatch[1]), toughness: parseInt(setPtMatch[2]) }, _stCtx,
        `${filterText} have base P/T ${setPtMatch[1]}/${setPtMatch[2]}. ${desc}`);
    }

    // Trailing "and have base power and toughness X/Y" (Kudo pattern)
    if (trailingBasePT) {
      pushEff('7b', EFFECT_TYPE.SET_PT, { power: trailingBasePT.power, toughness: trailingBasePT.toughness }, _stCtx,
        `${filterText} have base P/T ${trailingBasePT.power}/${trailingBasePT.toughness}. ${desc}`);
    }

    // "with/and power and toughness each equal to its mana value" (March of the Machines)
    if (useManaValue) {
      pushEff('7b', EFFECT_TYPE.SET_PT, { useMV: true }, _stCtx, `${filterText} have P/T equal to mana value. ${desc}`);
    }

    if (ownCount) {
      pushEff('7b', EFFECT_TYPE.SET_PT, { useCountOf: ownCount[2].replace(/\bthem$/i, 'it') }, _stCtx, `${filterText} have P/T equal to the number of ${ownCount[2]}. ${desc}`);
    }

    // Bludgeon Brawl: "is an Equipment with equip {X}[ and "ability"], where X is its mana value"
    if (_stEquipManaValue) {
      pushEff('6', EFFECT_TYPE.ADD_ABILITY, { ability: 'Equip {X}', xSource: 'target_mana_value' }, _stCtx,
        `${filterText} gain equip {mana value}. ${desc}`,
        { abilityGroupId: _stAbilityGroupId });
      if (_stEquipGrantedAbility) {
        pushEff('6', EFFECT_TYPE.ADD_ABILITY, { ability: _stEquipGrantedAbility }, _stCtx,
          `${filterText} gain "${_stEquipGrantedAbility}". ${desc}`,
          { abilityGroupId: _stAbilityGroupId });
      }
    }

    // Colors from "are ... [color] ..." — ADD if "still" preserves prior types, else SET.
    // (Not those it gets protection from: "a 4/4 Giant creature with protection from white", Opal Titan.)
    const setColors = [], colorText = becomesText.toLowerCase().replace(/\bprotection from\b.*$/, '');
    for (const [colorName, colorCode] of Object.entries(COLOR_NAMES)) {
      if (colorText.includes(colorName)) setColors.push(colorCode);
    }
    if (setColors.length > 0 || becomesText.toLowerCase().includes('colorless')) _stColorRanges.push({ start: mStart, end: mEnd });
    if (setColors.length > 0) {
      const colorEffectType = _stKeepTypes.length > 0 ? EFFECT_TYPE.ADD_COLOR : EFFECT_TYPE.SET_COLOR;
      pushEff('5', colorEffectType, { colors: setColors }, _stCtx, `${filterText} become ${setColors.join(', ')}. ${desc}`);
    } else if (becomesText.toLowerCase().includes('colorless')) {
      pushEff('5', EFFECT_TYPE.SET_COLOR, { colors: [] }, _stCtx, `${filterText} become colorless. ${desc}`);
    }

    // "with [abilities]" from parseBecomesType
    if (parsed.grantedAbilities && parsed.grantedAbilities.length > 0) {
      if (parsed.grantedAbilities.includes('__NO_ABILITIES__')) {
        pushEff('6', EFFECT_TYPE.REMOVE_ABILITIES, {}, _stCtx, `${filterText} lose all abilities. ${desc}`);
      } else {
        for (const ability of parsed.grantedAbilities) {
          pushEff('6', EFFECT_TYPE.ADD_ABILITY, { ability }, _stCtx, `${filterText} gain ${ability}. ${desc}`);
        }
      }
    }

    if (_stQuotedAbility) {
      pushEff('6', EFFECT_TYPE.ADD_ABILITY, { ability: _stQuotedAbility }, _stCtx, `${filterText} gains "${_stQuotedAbility}". ${desc}`);
    }

    // "with [keyword]" / "and has [keyword]" → ADD_ABILITY
    if (_stGrantAbilities.length > 0) {
      for (const rawAbility of _stGrantAbilities) {
        const ability = rawAbility.charAt(0).toUpperCase() + rawAbility.slice(1);
        pushEff('6', EFFECT_TYPE.ADD_ABILITY, { ability }, _stCtx, `${filterText} gains ${ability}. ${desc}`);
      }
    }

    // A target of its own (awaken's land beside the spell's own target, Rush of Ice).
    if (_branchInfo && [..._branchInfo.ownSlotLines].includes(oracle.slice(0, _getMatchContentPos(mStart)).split('\n').length - 1)) {
      for (let ei = setTypeEffCountBefore; ei < effects.length; ei++) if (effects[ei]._oraclePos === undefined) Object.assign(effects[ei], { _oraclePos: mStart, _ownSlot: true });
    }

    // Attach "as long as" condition to all effects generated from this setType match
    if (setTypeCond) {
      for (let ei = setTypeEffCountBefore; ei < effects.length; ei++) effects[ei].asLongAsCondition = setTypeCond;
    }
    // CR 613: Tag all effects from this ability with a shared group ID so the engine knows they are part of the same continuous effect.
    // Once any part applies to a permanent in its first layer, all subsequent parts also apply to that permanent.
    for (let ei = setTypeEffCountBefore; ei < effects.length; ei++) {
      effects[ei].abilityGroupId = _stAbilityGroupId;
      // In a fired ability, "This creature … becomes an Aura enchantment" (the Licids) is the ability's source: its position lets the
      // pronoun step below pin it there (_sourceHalf).
      // (And in a modal spell it tells which mode this is: Mercurial Transformation's two forms are both blue.)
      if ((_stSelfTarget && permanent.abilitySourceId || _isModalSpell && permanent.isSpell) && effects[ei]._oraclePos === undefined) effects[ei]._oraclePos = setTypeMatch.index;
      // "Each creature target player controls … becomes a blue Frog" (Polymorphist's Jest): scoped to the chosen player, as the boost and
      // lose-all parsers do.
      if (_stApplies.isTargetPlayerControl && effects[ei].scope === 'global') {
        effects[ei]._targetPlayerScoped = true;
        permanent._targetsChosenPlayer = true;
      }
      if (_stTargetRestriction && effects[ei].scope === 'targeted' && !effects[ei].targetRestriction) {
        effects[ei].targetRestriction = _stTargetRestriction;
      }
      // "Any number of target lands become 4/4 Elemental creatures …": one pick per target.
      if (_stApplies.isSpellTarget && _stApplies.maxTargets > 1 && effects[ei].scope === 'targeted' && !effects[ei].selfTarget && !effects[ei].targetIds) {
        effects[ei].maxTargets = _stApplies.maxTargets;
        effects[ei].targetIds = [];
      }
    }
  }

  // ---- "[subject] isn't a [type/subtype]" → REMOVE_TYPE (layer 4) ----
  // Handles standalone "this creature isn't a Human" and compound activated-ability forms like "this creature has base P/T 5/3, gains
  // trample, and isn't a Human."
  {
    const isntTypeRegex = /(?:^|[.;])\s*(.+?)\s+isn't\s+(?:a\s+|an\s+)?(\w+)/gmi;
    let isntMatch;
    while ((isntMatch = isntTypeRegex.exec(oracle)) !== null) {
      if (_isInActivatedEffect(isntMatch.index)) continue;
      let isntFilter = isntMatch[1].trim();
      // "This card becomes a 2/1 Construct artifact creature …. It isn't an Equipment." (Dancing Sword): the subject is its own sentence's,
      // and that "it" is the permanent the sentences before were about.
      if (/\.\s/.test(isntFilter)) {
        const before = isntFilter.split(/\.\s+/);
        const last = before.pop().trim();
        const self = before.join('. ').match(/\bthis (?:card|creature|permanent)\b/i);
        isntFilter = /^it$/i.test(last) && self && !/\btarget\b/i.test(before.join('. ')) ? self[0] : last;
      }
      const isntWord = isntMatch[2];
      // Skip state-based words that are not card types/subtypes
      if (/^(?:monstrous|renowned|saddled|crewed|tapped|attacking|blocking|still|legendary|basic|snow|world)\b/i.test(isntWord)) continue;
      // Strip leading duration prefix
      isntFilter = stripDurationPrefix(isntFilter);
      // Strip "has base power and toughness X/Y[,]" clause (compound activated-ability pattern)
      isntFilter = isntFilter.replace(/\s+has\s+base\s+power\s+and\s+toughness\s+\d+\/\d+\s*,?\s*/i, ' ');
      // Strip ", gains [keywords], and" trailing clause
      isntFilter = isntFilter.replace(/\s+gains?\s+[^,]+,\s+and\s*$/i, '');
      isntFilter = isntFilter.replace(/\s+and\s*$/i, '').trim();
      // "target attacking Vampire that isn't a Demon" (Clavileño) describes the subject.
      if (/\b(?:that|which|who)$/i.test(isntFilter)) continue;
      if (!isntFilter || !filterReferencesPermanents(isntFilter)) continue;
      const isntParsed = parseBecomesType(isntWord);
      if (isntParsed.types.length === 0 && isntParsed.subtypes.length === 0) continue;
      const isntApplies = buildAppliesToFromText(isntFilter);
      const isntSelf = isntApplies.isSelf ? true : detectSelfAffect(isntFilter);
      const isntScope = (isntApplies.isSelf || isntApplies.isTargeted) ? 'targeted' : 'global';
      const isntAppliesTo = (isntApplies.isSelf || isntApplies.isTargeted) ? null : isntApplies.fn;
      const isntSelfTarget = isntApplies.isSelf || false;
      const isntCond = _getConditionForPos(isntMatch.index);
      const eff = pushEff('4', EFFECT_TYPE.REMOVE_TYPE, { types: isntParsed.types, subtypes: isntParsed.subtypes },
        { appliesTo: isntAppliesTo, scope: isntScope, selfTarget: isntSelfTarget, affectsSelf: isntSelf },
        `${isntFilter} isn't a ${isntWord}. ${isntApplies.desc}`);
      if (isntCond) eff.asLongAsCondition = isntCond;
      // "Equipped permanent isn't a planeswalker and is a creature in addition to its other types" (Luxior): one effect, both at once.
      const other = /^\s*and is an? /i.test(oracle.slice(isntMatch.index + isntMatch[0].length)) && effects.find(e => e.type === EFFECT_TYPE.ADD_TYPE && e.sourceId === eff.sourceId && e.abilityGroupId);
      if (other) eff.abilityGroupId = other.abilityGroupId;
    }
  }

  // ---- Theros Gods: "As long as your devotion to [color] is less than [N], ~ isn't a creature" ----
  // Single color: "devotion to [color] is less than [N]" Dual color: "devotion to [color] and [color] is less than [N]" Scryfall uses
  // word-form numbers (five, seven, etc.) — uses module-scope WORD_TO_NUM.
  const devotionRegex = /as long as your devotion to (\w+)(?:\s+and\s+(\w+))?\s+is less than (\w+)/i;
  const devotionMatch = oracle.match(devotionRegex);
  if (devotionMatch) {
    const color1 = COLOR_NAMES[devotionMatch[1].toLowerCase()] || null;
    const color2 = devotionMatch[2] ? (COLOR_NAMES[devotionMatch[2].toLowerCase()] || null) : null;
    const thresholdRaw = devotionMatch[3].toLowerCase();
    const threshold = WORD_TO_NUM[thresholdRaw] !== undefined ? WORD_TO_NUM[thresholdRaw] : parseInt(thresholdRaw) || 5;
    if (color1) {
      pushEff('4', EFFECT_TYPE.REMOVE_TYPE, { types: ['Creature'], devotionCondition: { colors: color2 ? [color1, color2] : [color1], threshold } },
        { appliesTo: null, scope: 'targeted', selfTarget: true },
        `Not a creature unless devotion to ${devotionMatch[1]}${color2 ? ' and ' + devotionMatch[2] : ''} is ${threshold}+.`);
    }
  }

  // ---- Layer 7c: P/T modification ----
  // Standard: "[filter] get +X/+Y"
  // Anchor also matches after ", and " / " and " to catch compound sentences like "red creatures get +2/+0 and white creatures get +0/+2"
  // (e.g. Agrus Kos). … and after a comma that opens another target's clause: "target creature gets +3/+3, up to one other target creature
  // gets +2/+2, and …" (Arm the Cathars, Blue Dragon).
  const boostRegex = /(?:^|\.|,?\s+and\s+|,\s+(?=(?:up to \w+\s+)?(?:(?:an)?other\s+)?target\b))\s*(.+?)\s+(?:you (?:control|own)\s+)?get[s]?\s+([+-]\d+)\/([+-]\d+)/gmi;
  let boostMatch;
  while ((boostMatch = boostRegex.exec(oracle)) !== null) {
    let filterText = boostMatch[1].trim();
    // Set below: the match began in an earlier sentence and the subject names its own target.
    let _boostCrossed = false;
    // Fix: If the regex matched across sentence boundaries (filter contains "."),
    // use only the last sentence segment as the actual filter text.
    if (filterText.includes('.')) {
      const segments = filterText.split(/\.\s*/);
      // "Choose target creature. Until end of turn, target creature gets +2/+0" — the duration is not part of the subject.
      filterText = stripDurationPrefix(segments[segments.length - 1].trim());
      // ("Choose target creature. Until end of turn, that creature gets …" keeps to the sentence that names the target. A spell only: in a
      // fired ability a pronoun has been written out as the target it stands for - "Untap target creature. Target creature gets +2/+2" - so
      // a second "target" there is no second target.) (Or a pronoun for the target of the sentence before, as for the grant below.)
      _boostCrossed = !!permanent.isSpell && (/\btarget\b/i.test(filterText) || /^(?:it|they|that (?:creature|permanent|land|artifact|enchantment)|those (?:creatures|permanents))$/i.test(filterText));
      // "Untap target creature. It gets +3/+3" — resolve "It" pronoun to "target [type]" from the prior sentence, mirroring the same
      // resolution in haveAbilityRegex. The controller words go with it: "Untap target creature you control. It gets +2/+2" (Vow to Erebor)
      // offered the opponent's creatures too.
      if (/^it$/i.test(filterText) && segments.length >= 2) {
        const prevSeg = segments[segments.length - 2].trim();
        const tRef = prevSeg.match(/(?:^(?:choose\s+(?:a|an|one)|target)|\btarget)\s+([\w][\w\s]*?)(\s+you\s+(?:control|own))?$/i);
        if (tRef) filterText = 'target ' + tRef[1].trim() + (tRef[2] || '');
      }
      if (!filterText) continue;
    }
    // "Other creatures you control lose all abilities, can't gain abilities, and get +2/+2" (Margle, Cousin of Yargle).
    filterText = filterText.replace(/^(.+?)\s+loses?\s+all\s+abilities,\s+can't\s+(?:have\s+or\s+gain|have|gain)\s+abilities,?(?:\s+and)?$/i, '$1');
    // "Target player creates X 2/2 black Zombie creature tokens, then up to one target creature gets -1/-1 …" (Dark Salvation): the subject
    // is the target after ", then". Likewise the card itself ("mill two cards, then this creature gets …", Stubborn Burrowfiend) and, in a
    // spell, the target chosen before ("Mill four cards, then that creature gets …", Drown in Filth).
    {
      const _thenParts = filterText.split(/,\s*then\s+/i);
      const _thenLast = _thenParts[_thenParts.length - 1].trim();
      if (_thenParts.length > 1) {
        const _thenNamed = permanent.isSpell && /^that creature$/i.test(_thenLast) && boostMatch[1].match(/\btarget [^.,]*\bcreature\b[^.,]*(?=\.)/i);
        if (_thenNamed) {
          _boostCrossed = true;
          filterText = _thenNamed[0];   // the chosen target's own words, for the picker
        } else if (/^(?:up to \w+ (?:other )?|another )?target\b|^this (?:creature|permanent|card)$/i.test(_thenLast)) filterText = _thenLast;
      }
    }
    // "If you do, draw a card and this creature gets +2/+0 until end of turn" (Reckless Detective): the same after " and ". A singular
    // "gets" says the card alone is the subject; "This creature and another target creature each get …" keeps both.
    {
      const _andLast = filterText.split(/,?\s+and\s+/i).pop().trim();
      if (_andLast !== filterText && /\bgets\s+[+-]\d+\/[+-]\d+$/i.test(boostMatch[0]) && /^this (?:creature|permanent|card)$/i.test(_andLast)) {
        filterText = _andLast;
      }
    }
    // Fix: Strip a leading ability-word prefix ("Animal May-Ham — Other Spiders … get +1/+1").
    // Ability words are title-case flavor phrases followed by an em/en-dash and have no rules meaning (CR 207.2c); without stripping,
    // "Animal May-Ham —" bleeds into the first subtype. Guarded to title-case words only so it never strips saga chapters ("I — ") or
    // "Choose one —".
    filterText = filterText.replace(/^[A-Z][\w'-]*(?:\s+[A-Z][\w'-]*)*\s+[—–]\s+/, '').trim();
    // "Until your next turn, creatures you control get +1/+0 and gain lifelink" (Sorin, Solemn Visitor).
    filterText = stripDurationPrefix(filterText);
    // Fix: Strip trailing "gains [ability] and" artifact from "[filter] gains [ability] and gets [PT]" patterns.
    // The boostRegex captures everything before "gets", so "gains trample and" bleeds into the filter.
    filterText = filterText.replace(/\s+gains?\s+[\w\s]+?\s+and\s*$/i, '').trim();
    // Fix: Strip trailing "becomes [word(s)] and" from "[filter] becomes [color/type] and gets [PT]".
    // e.g. "Target creature becomes green and gets +1/+0" → filterText "Target creature becomes green and" → strip → "Target creature".
    // Without this, the filter requires a "Becomes" creature subtype.
    filterText = filterText.replace(/\s+becomes?\s+[\w\s]+?\s+and\s*$/i, '').trim();
    // The same in a three-part list: "this creature becomes a Dragon, gets +5/+3, and gains flying and trample" (Dragonsoul Knight).
    filterText = filterText.replace(/\s+becomes?\s+[\w\s]+?,$/i, '').trim();
    if (!filterText) continue;
    // "… the "legend rule" doesn't apply to them, and Samurai you control get +2/+2" (Mothers Yamazaki): the match began at the sentence,
    // before a closed quote; the subject is the clause after the last ", and". (A quote left open means the "gets" is inside a quoted
    // ability, skipped below.)
    if (filterText.includes('"') && (filterText.match(/"/g) || []).length % 2 === 0) {
      const _afterQuote = filterText.slice(filterText.lastIndexOf('"') + 1).match(/,\s+and\s+(.+)$/i);
      if (_afterQuote) filterText = _afterQuote[1].trim();
    }
    // Multiplayer: The optional "you control" group in boostRegex strips "you control" from group 1.
    // Re-append it so buildAppliesToFromText can apply the controller filter wrapper. Only the subject's own sentence counts: in "Choose
    // target creature you control. Until end of turn, target creature gets +2/+0" the "you control" belongs to the choosing sentence.
    if (/\byou (?:control|own)\b/i.test(boostMatch[0].split(/\.\s+/).pop()) && !/\byou (?:control|own)\b/i.test(filterText)) {
      filterText += _yoursAsSaid(boostMatch[0].split(/\.\s+/).pop());
    }
    // Skip if filterText doesn't reference permanents
    if (!filterReferencesPermanents(filterText)) continue;
    // Skip if the filter contains a quote — it matched inside a quoted ability string (e.g. a saga chapter: 'II — This Saga gains "{2},
    // {T}: Create…" token gets +1/+1').
    if (filterText.includes('"')) continue;
    // The regex prefix `(?:^|\.|,?\s+and\s+)` makes boostMatch.index point at the delimiter that ENDS the previous sentence (e.g. the
    // period closing a triggered line above). Using that raw index for the line-based guards below would test the wrong (often triggered)
    // line — e.g. Mantle of the Ancients' static boost sitting on its own line right after a "When this Aura enters, …" trigger. Recompute
    // the start of the sentence that actually contains the "+N/+N", from the match end.
    const _boostEnd = boostMatch.index + boostMatch[0].length;
    const _boostSentPos = _sentStartBefore(_boostEnd);
    // A sentence inside a quoted ability belongs to that ability, granted to something else: 'have "At the beginning of your upkeep, exile
    // the top card of your library. This creature gets +X/+0 until end of turn, …"' (Tavern Brawler) is no boost of the card's own.
    if (_insideQuote(oracle, _boostEnd)) continue;
    // Skip if this match falls inside a triggered-ability sentence ("Whenever/When/At..."). e.g. "Whenever Agrus Kos attacks, attacking red
    // creatures get +2/+0 and attacking white creatures get +0/+2" — both "get" clauses are part of the trigger, not static continuous
    // effects. The trigger's pseudo-permanent parses them correctly on activation.
    if (_isInTriggeredSentence(_boostSentPos)) continue;
    // Skip matches inside the effect portion of an activated ability ("{cost}: ...")
    if (_isInActivatedEffect(_boostSentPos)) continue;
    const boostMatchCond = _getConditionForPos(_boostSentPos);
    const boostEffCountBefore = effects.length;
    // The boost's own sentence: a lazy match can start sentences earlier, and an earlier "for each" is not this count ("For each land card
    // revealed this way, you create … token. Then creatures you control get +1/+1 … for each nonland card revealed this way." — Phabine).
    const fullSentence = _throughSentenceEnd(oracle, _boostSentPos, boostMatch.index + boostMatch[0].length) || boostMatch[0];
    const { fn, desc, isSelf, isTargeted, needsTargetSelection, maxTargets: _maxTgts, isTargetPlayerControl: _boostTPC, isChosenPlayer: _boostCP } = buildAppliesToFromText(filterText);
    const _buildResult = { isSpellTarget: !!needsTargetSelection, maxTargets: _maxTgts || 1, isTargetPlayerControl: !!_boostTPC, isChosenPlayer: !!_boostCP };
    const _needsTarget = isTargeted;
    const selfAffect = isSelf ? true : detectSelfAffect(filterText);

    // Recipients of this boost. Normally a single filter, but a bestow conjunction — "This creature and enchanted creature each get +X/+X"
    // (Nighthowler) — must be treated as a pure SELF boost, not a combined OR filter. buildAppliesToFromText would OR "this creature"
    // (fn:()=>true) with "enchanted creature", producing a filter that matches EVERY permanent and leaks the boost onto the whole board. A
    // self boost is correct for both states: while a creature on the battlefield it boosts only itself; once bestowed, engine-layer's
    // bestow redirect (CR 702.103) moves the self-target effect onto the enchanted creature automatically.
    let recipients = [{ isSelf, isTargeted: _needsTarget, fn, selfAffect, build: _buildResult, desc }];
    const _conjMatch = filterText.match(/^(.+?)\s+and\s+(.+?)$/i);
    if (_conjMatch) {
      const _pa = buildAppliesToFromText(_conjMatch[1].trim().replace(/\s+each$/i, ''));
      const _pb = buildAppliesToFromText(_conjMatch[2].trim().replace(/\s+each$/i, ''));
      const _selfPart = _pa.isSelf ? _pa : (_pb.isSelf ? _pb : null);
      const _enchPart = _pa.isTargeted ? _pa : (_pb.isTargeted ? _pb : null);
      if (_selfPart && _enchPart && _selfPart !== _enchPart) {
        recipients = [{ isSelf: true, isTargeted: false, fn: _selfPart.fn, selfAffect: true,
            build: { isSpellTarget: false, maxTargets: 1 }, desc: _selfPart.desc },
        ];
        // "This creature and another target creature each get +1/+0" (Deadly Dancer): a chosen target is a second recipient, with a picker
        // of its own.
        if (_enchPart.needsTargetSelection && _enchPart.fn) {
          recipients.push({ isSelf: false, isTargeted: true, fn: _enchPart.fn, selfAffect: false,
            build: { isSpellTarget: true, maxTargets: _enchPart.maxTargets || 1 }, desc: _enchPart.desc });
        }
      }
    }

    // Check for "for each [thing]" pattern — make it a CDA with auto-compute
    // A quoted ability is no part of the count: 'Equipped creature gets +2/+2 and has "Whenever this creature deals combat damage to a
    // player, draw a card for each modified creature you control."' (Biorganic Carapace) is a plain +2/+2.
    const forEachMatch = fullSentence.replace(/["“][^"”]*(?:["”]|$)/g, ' ').match(/for each\s+(.+?)(?:\.|$)/i);
    const _emitBoostFor = (rcpt) => {
      const _ctx = { isSelf: rcpt.isSelf, isTargeted: rcpt.isTargeted, fn: rcpt.fn, selfAffect: rcpt.selfAffect };
      if (forEachMatch) {
        let countTarget = forEachMatch[1].trim().replace(/\.$/, '');
        // (", plus +0/+1": Cranial Ram's other half, as _normalizeWhereXIs writes it.)
        let fixedPart = null;
        const _fixedMatch = countTarget.match(/,\s*plus\s+([+-]\d+)\/([+-]\d+)(?=,\s*then\b|$)/i);
        if (_fixedMatch) { fixedPart = [parseInt(_fixedMatch[1], 10), parseInt(_fixedMatch[2], 10)]; countTarget = countTarget.slice(0, _fixedMatch.index).trim(); }
        // The count ends where the sentence moves on to a second predicate — Nephilim Epochal: "for each other Nephilim you control and
        // can't be blocked by monocolored creatures".
        countTarget = countTarget.replace(/,?\s+and\s+(?:is|are|has|have|gains?|gets?|loses?|can't|cannot|can|must|doesn't|don't|attacks?|blocks?)\b.*$/i, '').trim();
        // "… in your graveyard, then you may have this creature fight …" (Kraul Harpooner).
        countTarget = countTarget.replace(/(\bgraveyards?),\s+then\b.*$/i, '$1');
        // "For each counter removed this way, this creature gets +1/+0" (Hex Parasite), "For each card discarded this way, creatures you
        // control get +1/+0" (Pyretic Charge): the count comes first and ends at the comma before the boost's clause.
        const _ptInCount = countTarget.search(/[+-]\d+\/[+-]\d+/);
        if (_ptInCount > 0 && countTarget.lastIndexOf(',', _ptInCount) > 0 && !/\sand\s+[+-]\d+\/[+-]\d+\s+for each\s/i.test(countTarget)) {
          countTarget = countTarget.slice(0, countTarget.lastIndexOf(',', _ptInCount)).trim();
        }
        // ", plus 3": what _normalizeWhereXIs writes for "where X is 3 plus the number of …" (Muscle Burst, Kjeldoran War Cry, Ancestral
        // Anger).
        let forEachOffset = 0;
        const _offsetMatch = countTarget.match(/,\s*plus\s+(\d+)$/i);
        if (_offsetMatch) { forEachOffset = parseInt(_offsetMatch[1], 10); countTarget = countTarget.slice(0, _offsetMatch.index).trim(); }
        // Parse max cap: "to a maximum of N"
        let maxCount = undefined;
        const maxMatch = countTarget.match(/,?\s*to a maximum of (\d+)/i);
        if (maxMatch) {
          maxCount = parseInt(maxMatch[1]);
          countTarget = countTarget.replace(/,?\s*to a maximum of \d+/i, '').trim();
        }
        // Handle "for each X and each Y" or "for each X you control and each Y in your graveyard", and "+1/+1 for each creature you control
        // and +1/+1 for each Aura you control" (Eidolon of Countless Battles), each count with its own boost.
        const _ptParts = countTarget.split(/\s+and\s+(?=[+-]\d+\/[+-]\d+\s+for each\s)/i);
        const andEachParts = (_ptParts.length > 1 ? _ptParts : countTarget.split(/\s+and\s+(?:each|every)\s+/i)).map((x, i) => {
          const own = i ? x.match(/^([+-]\d+)\/([+-]\d+)\s+for each\s+(.+)$/i) : null;
          return own ? { text: own[3], p: parseInt(own[1]), t: parseInt(own[2]) } : { text: x, p: parseInt(boostMatch[2]), t: parseInt(boostMatch[3]) };
        });
        if (andEachParts.length > 1) {
          const hasGraveyardPart = andEachParts.some(p => /graveyard/i.test(p.text));
          for (const { text: part, p: _pp, t: _pt } of andEachParts) {
            // Keep "you control" in forEachDesc so _computeForEachCount filters by controller.
            const cleanPart = part.trim();
            const isGraveyard = part.toLowerCase().includes('graveyard');
            const _eff = pushEff('7c', EFFECT_TYPE.MODIFY_PT, {
                power: _pp,
                toughness: _pt,
                userAdjustable: isGraveyard,
                isGraveyardCount: isGraveyard,
                // (The number typed on such a card is its graveyard part's alone: Desmond Miles.)
                ...(!isGraveyard && hasGraveyardPart ? { besideGraveyardCount: true } : {}),
                basePower: _pp,
                baseToughness: _pt,
                forEachDesc: cleanPart,
                maxCount,
              }, _ctx,
              `Gets ${_pp >= 0 ? '+' : ''}${_pp}/${_pt >= 0 ? '+' : ''}${_pt} for each ${cleanPart}. ${rcpt.desc}`);
            _applyTargetInfo(_eff, rcpt.build, rcpt.fn);
          }
          return;
        }
        // Keep "you control" in forEachDesc so _computeForEachCount filters by controller. "Each creature you control attacking a player
        // gets … for each creature that player controls" (Jurin): that player is the one each creature is attacking. Keep "in your
        // graveyard" too: whose graveyard it is is read from it (_countInGraveyards).
        let cleanTarget = countTarget;
        if (/\battacking a player\b/i.test(fullSentence)) cleanTarget = cleanTarget.replace(/\bthat player controls$/i, 'defending player controls');
        // A count the board cannot give is entered by hand on the row of the spell or ability (_isByHandCount). ("For each creature
        // blocking it" is counted from the blocks picked on the blockers, _computeForEachCount.)
        const byHand = _isByHandCount(countTarget);
        const isGraveyard = !byHand && countTarget.toLowerCase().includes('graveyard');
        const _effFe = pushEff('7c', EFFECT_TYPE.MODIFY_PT, {
            power: parseInt(boostMatch[2]),
            toughness: parseInt(boostMatch[3]),
            userAdjustable: isGraveyard || byHand,
            ...(byHand ? { byHandCount: true } : {}),
            isGraveyardCount: isGraveyard,
            basePower: parseInt(boostMatch[2]),
            baseToughness: parseInt(boostMatch[3]),
            forEachDesc: cleanTarget,
            maxCount,
            ...(forEachOffset ? { forEachOffset } : {}),
            ...(fixedPart ? { fixedPart } : {}),
          }, _ctx,
          fixedPart
            ? `Gets ${boostMatch[2].replace(/1/, 'X').replace(/0/, String(fixedPart[0]))}/${boostMatch[3].replace(/1/, 'X').replace(/0/, String(fixedPart[1]))}, where X is the number of ${countTarget}. ${rcpt.desc}`
            : /^greatest\s/i.test(countTarget) || _isAmount(countTarget)
            ? `Gets ${boostMatch[2].replace(/1/, 'X')}/${boostMatch[3].replace(/1/, 'X')}, where X is ${/^(?:its|your|that|this|half|twice|double|three|four|five)\b/i.test(countTarget) ? '' : 'the '}${countTarget}. ${rcpt.desc}`
            : forEachOffset
              ? `Gets ${boostMatch[2].replace(/1/, 'X')}/${boostMatch[3].replace(/1/, 'X')}, where X is ${forEachOffset} plus the number of ${countTarget}. ${rcpt.desc}`
              : `Gets ${boostMatch[2]}/${boostMatch[3]} for each ${countTarget}. ${rcpt.desc}`);
        _applyTargetInfo(_effFe, rcpt.build, rcpt.fn);
        return;
      }

      const _effBoost = pushEff('7c', EFFECT_TYPE.MODIFY_PT, { power: parseInt(boostMatch[2]), toughness: parseInt(boostMatch[3]) }, _ctx,
        `${filterText} get ${boostMatch[2]}/${boostMatch[3]}. ${rcpt.desc}`,
        // A match that began in an earlier sentence ("… and gains first strike until end of turn. Up to one other target creature gets
        // +0/+2" - Rally Maneuver) is placed at the sentence its subject is in, so it gets that target's slot.
        { _oraclePos: _boostCrossed ? _boostSentPos : boostMatch.index });
      _applyTargetInfo(_effBoost, rcpt.build, rcpt.fn);
    };
    for (const rcpt of recipients) {
      const _rcptStart = effects.length;
      _emitBoostFor(rcpt);
      // The source's half of "this creature and another target creature each get …" keeps to the source when the other half's target is
      // chosen (Battlefield.setTarget).
      if (recipients.length > 1 && rcpt.isSelf) for (let ei = _rcptStart; ei < effects.length; ei++) effects[ei]._sourceHalf = true;
    }
    // Apply "as long as" condition to newly generated effects
    if (boostMatchCond) {
      for (let ei = boostEffCountBefore; ei < effects.length; ei++) effects[ei].asLongAsCondition = boostMatchCond;
    }
  }

  // ---- Layer 7c: "double [the] power/toughness of [filter]" / "double [X]'s power/toughness" ----
  // Doubling a creature's power/toughness adds its current value as a +N/+N MODIFY_PT that is computed at apply time (engine-apply reads
  // state.power/state.toughness via doublePower/ doubleToughness flags). Two grammatical forms:
  //   of-form:    "double the power and toughness of each creature you control"  (Unnatural Growth)
  //   possessive: "double target creature's power" / "double this card's power" (Unleash Fury, Tifa)
  // Triggered/activated sentences are skipped here and re-parsed from the pseudo-perm at fire time.
  const _doubleForms = [
    // (The possessive stays in its sentence, and "double strike" is a keyword: "… gains double strike until end of turn. If that
    // creature's power is 4 or greater, …" — Aradesh — doubles nothing.)
    { re: /\b(?:double|triple)\s+(?:the\s+)?(power and toughness|power|toughness)\s+of\s+(.+?)(?=\s+until\b|[.,]|$)/gi, ptGroup: 1, filterGroup: 2 },
    { re: /\b(?:double(?!\s+strike\b)|triple)\s+([^.]+?)['’]s\s+(power and toughness|power|toughness)\b/gi, ptGroup: 2, filterGroup: 1 },
    { re: /\b(?:double|triple)\s+(its)\s+(power and toughness|power|toughness)\b/gi, ptGroup: 2, filterGroup: 1, pronoun: true },
  ];
  for (const _df of _doubleForms) {
    let _dm;
    while ((_dm = _df.re.exec(oracle)) !== null) {
      if (_isInTriggeredSentence(_dm.index)) continue;
      if (_isInActivatedEffect(_dm.index)) continue;
      const _ptWhich = _dm[_df.ptGroup].toLowerCase();
      let _dFilter = _dm[_df.filterGroup].trim();
      // Possessive pronouns ("its", "their") refer to the source permanent itself.
      if (/^(its|their|his|her)$/i.test(_dFilter)) _dFilter = 'it';
      // "Choose target creature you control. Until end of turn, double its power …" (World War Hulk): "its" is the target named earlier on
      // the same line.
      if (_df.pronoun) {
        const _dLine = oracle.slice(oracle.lastIndexOf('\n', _dm.index) + 1, _dm.index);
        const _dNamed = _dLine.match(/.*\b((?:up to one\s+)?(?:another\s+)?target\s+[^.]+?)\.\s/i);
        if (!_dNamed) continue;
        _dFilter = _dNamed[1].trim();
      }
      if (!filterReferencesPermanents(_dFilter)) continue;
      if (_dFilter.includes('"')) continue;
      // ("Double the number of +1/+1 counters on this creature if its power is 16 or less": the counters are doubled, by hand.)
      if (/^the\s+number\s+of\b/i.test(_dFilter)) continue;
      const _dDoublePower = /power/.test(_ptWhich);
      const _dDoubleToughness = /toughness/.test(_ptWhich);
      // "Triple target creature's power and toughness" (Tifa's Limit Break) gives it twice its value; "double target creature's power X
      // times" (Exponential Growth, X = 2) 2^X - 1 times.
      let _dFactor = /^triple/i.test(_dm[0]) ? 3 : 2;
      {
        const _dTimes = oracle.slice(_dm.index + _dm[0].length).match(/^\s+(\d+|one|two|three|four|five|six|seven|eight|nine|ten)\s+times\b/i);
        const _dN = { one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10 };
        if (_dTimes) _dFactor = Math.pow(_dFactor, _dN[_dTimes[1].toLowerCase()] || parseInt(_dTimes[1], 10) || 1);
      }
      const { fn: _dFn, desc: _dDesc, isSelf: _dIsSelf, isTargeted: _dIsTargeted,
              needsTargetSelection: _dNeedsTarget, maxTargets: _dMaxTgts } = buildAppliesToFromText(_dFilter);
      const _dBuildResult = { isSpellTarget: !!_dNeedsTarget, maxTargets: _dMaxTgts || 1 };
      const _dSelfAffect = _dIsSelf ? true : detectSelfAffect(_dFilter);
      const _dEff = pushEff('7c', EFFECT_TYPE.MODIFY_PT,
        Object.assign({ power: 0, toughness: 0, doublePower: _dDoublePower, doubleToughness: _dDoubleToughness }, _dFactor !== 2 ? { ptFactor: _dFactor } : {}),
        { isSelf: _dIsSelf, isTargeted: _dIsTargeted, fn: _dFn, selfAffect: _dSelfAffect },
        `${_dFactor === 3 ? 'Triples' : _dFactor === 2 ? 'Doubles' : `Multiplies by ${_dFactor}`} ${_ptWhich}. ${_dDesc}`,
        { _oraclePos: _dm.index });
      _applyTargetInfo(_dEff, _dBuildResult, _dFn);
      // (A Saga chapter's doubling waits for its lore counter like the rest of the chapter.)
      const _dCond = _getConditionForPos(_dm.index);
      if (_dCond) _dEff.asLongAsCondition = _dCond;
      // "… double its power and toughness and it gains trample" (World War Hulk): the keywords go to the same creature. haveAbilityRegex
      // skips the span ("it" there is the source).
      if (_df.pronoun) {
        const _dGrant = oracle.slice(_dm.index + _dm[0].length).match(/^\s+and\s+(?:it\s+)?(?:gains?|has)\s+([a-z, ]+?)(?=\s+until\b|[.\n]|$)/i);
        const _dKws = _dGrant ? _dGrant[1].toLowerCase().split(/,\s*(?:and\s+)?|\s+and\s+/).map(k => k.trim()).filter(Boolean) : [];
        if (_dKws.length && _dKws.every(k => KEYWORD_SET.has(k))) {
          for (const k of _dKws) {
            const ability = k.charAt(0).toUpperCase() + k.slice(1);
            const _dKwEff = pushEff('6', EFFECT_TYPE.ADD_ABILITY, { ability },
              { isSelf: _dIsSelf, isTargeted: _dIsTargeted, fn: _dFn, selfAffect: _dSelfAffect },
              `Gains ${ability}. ${_dDesc}`,
              { _oraclePos: _dm.index });
            _applyTargetInfo(_dKwEff, _dBuildResult, _dFn);
            if (_dCond) _dKwEff.asLongAsCondition = _dCond;
          }
          addTypeMatchRanges.push({ start: _dm.index, end: _dm.index + _dm[0].length + _dGrant[0].length });
        }
      }
    }
  }

  // ---- Layer 7c: "[filter] gets +X/+Y[, where X is its / this creature's power/toughness] ----
  // Boosts whose magnitude is a P/T characteristic rather than a fixed number.
  //   "its power"         → the recipient's OWN characteristic (Berserk: +X/+0, X = its power)
  //   "this creature's …" → the SOURCE permanent's characteristic
  // The power dimension always gets +X; the toughness dimension gets +X only for "+X/+X". Triggered/activated sentences are skipped — the
  // trigger's fire-time path substitutes X numerically (cards-battlefield.js) so the boost is re-parsed as a plain +N/+N later. "<target>
  // gets +4/-X until end of turn, where X is its toughness minus 1" (Blood Lust): the toughness is the target's as the spell resolved.
  {
    const toughLessRegex = /(?:^|\.|,)\s*([^.,\n]+?)\s+gets?\s+([+-]\d+)\/-X(?:\s+until\s+[^,.;\n]+)?,?\s+where\s+X\s+is\s+its\s+toughness\s+minus\s+(\d+)/gmi;
    let tlMatch;
    while ((tlMatch = toughLessRegex.exec(oracle)) !== null) {
      const tlFilter = tlMatch[1].trim();
      if (!filterReferencesPermanents(tlFilter)) continue;
      const built = buildAppliesToFromText(tlFilter);
      // It shares the target of the branch before it, not a second pick.
      const earlier = effects.find(e => e.scope === 'targeted' && !e.selfTarget && e._oraclePos !== undefined);
      const tlEff = pushEff('7c', EFFECT_TYPE.MODIFY_PT, { power: parseInt(tlMatch[2]), toughness: 0, toughnessLessOwn: parseInt(tlMatch[3]) },
        { isSelf: built.isSelf, isTargeted: built.isTargeted, fn: built.fn, selfAffect: built.isSelf ? true : detectSelfAffect(tlFilter) },
        `Gets ${tlMatch[2]}/-X, where X is its toughness minus ${tlMatch[3]}. ${built.desc}`,
        { _oraclePos: tlMatch.index });
      if (earlier) tlEff._slotPos = earlier._slotPos ?? earlier._oraclePos;
      const tlCond = _getConditionForPos(tlMatch.index);
      if (tlCond) tlEff.asLongAsCondition = tlCond;
      _applyTargetInfo(tlEff, { isSpellTarget: !!built.needsTargetSelection, maxTargets: built.maxTargets || 1 }, built.fn);
    }
  }
  const charBoostRegex = /(?:^|\.|,?\s+and\s+)\s*(.+?)\s+get[s]?\s+[+-]X\/[+-](X|0)(?:\s+until\s+[^,.;\n]+)?,?\s+where\s+X\s+is\s+(its|that\s+creature['’]s|this\s+(?:creature|permanent|card)['’]?s?)\s+(power|toughness)\b/gmi;
  let charBoostMatch;
  while ((charBoostMatch = charBoostRegex.exec(oracle)) !== null) {
    // Recompute the start of the sentence containing the boost (the regex prefix points at the delimiter that ENDS the previous sentence),
    // then skip triggered/activated lines.
    const _cbEnd = charBoostMatch.index + charBoostMatch[0].length;
    const _cbSentPos = _sentStartBefore(_cbEnd);
    if (_isInTriggeredSentence(_cbSentPos)) continue;
    if (_isInActivatedEffect(_cbSentPos)) continue;
    let cbFilter = charBoostMatch[1].trim();
    if (cbFilter.includes('.')) {
      const segs = cbFilter.split(/\.\s*/);
      cbFilter = segs[segs.length - 1].trim();
    }
    // Strip trailing "gains [ability] and" / "becomes [word] and" artifacts (mirrors boostRegex).
    cbFilter = cbFilter.replace(/\s+gains?\s+[\w\s]+?\s+and\s*$/i, '').trim();
    cbFilter = cbFilter.replace(/\s+becomes?\s+[\w\s]+?\s+and\s*$/i, '').trim();
    if (!cbFilter || !filterReferencesPermanents(cbFilter) || cbFilter.includes('"')) continue;
    const cbToughDim = /^x$/i.test(charBoostMatch[2]);          // toughness dimension gets +X?
    // ("that creature's power" is what a fired ability's "its power" was rewritten to: Arahbo, Roar of the World.)
    const cbFrom = /^(?:its|that\s)/i.test(charBoostMatch[3]) ? 'self' : 'source';
    const cbWhich = charBoostMatch[4].toLowerCase();            // 'power' | 'toughness'
    const { fn, desc, isSelf, isTargeted, needsTargetSelection, maxTargets } = buildAppliesToFromText(cbFilter);
    const cbBuild = { isSpellTarget: !!needsTargetSelection, maxTargets: maxTargets || 1 };
    const cbSelfAffect = isSelf ? true : detectSelfAffect(cbFilter);
    const cbSubj = cbFrom === 'self' ? 'its' : "this creature's";
    const _cbEff = pushEff('7c', EFFECT_TYPE.MODIFY_PT, { power: 0, toughness: 0, charBoost: true, charFrom: cbFrom, charWhich: cbWhich,
        charPowerDim: true, charToughDim: cbToughDim },
      { isSelf, isTargeted, fn, selfAffect: cbSelfAffect },
      `Gets +X/+${cbToughDim ? 'X' : '0'}, where X is ${cbSubj} ${cbWhich}. ${desc}`,
      { _oraclePos: charBoostMatch.index });
    _applyTargetInfo(_cbEff, cbBuild, fn);
  }

  // ---- Layer 5: "[filter] are [color]" → SET_COLOR (Shifting Sky) ----
  const colorSetRegex = /(?:^|\.)\s*(?:all\s+)?(.+?)\s+(?:you (?:control|own)\s+)?(?:are|is)\s+(white|blue|black|red|green|colorless)(?!\s+sources?\b)(?:\s|\.|\,|$)/gmi;
  let colorSetMatch;
  while ((colorSetMatch = colorSetRegex.exec(oracle)) !== null) {
    const csFilterText = colorSetMatch[1].trim();
    if (/\bthat$/i.test(csFilterText)) continue; // relative clause ("…token that's red"), see setTypeRegex
    // A condition, not a colour change: "When this Aura enters, if enchanted creature is red, tap it" (Ray of Frost).
    if (/\b(?:if|when|whenever|as long as|unless|while)\b/i.test(csFilterText)) continue;
    // Skip overlaps with "in addition to" (handled by addTypeRegex)
    const afterMatch = oracle.substring(colorSetMatch.index + colorSetMatch[0].length, colorSetMatch.index + colorSetMatch[0].length + 30);
    if (/in addition to/i.test(afterMatch)) continue;
    // Compound subject (Mycosynth Lattice: "All cards that aren't on the battlefield, spells, and permanents are
    // colorless"): one SET_COLOR for permanents, spells and (flagged for the zone panels) cards outside the battlefield.
    const csNamesPermanents = /\bpermanents?\b/i.test(csFilterText);
    const csNamesSpells = /\bspells?\b/i.test(csFilterText);
    const csNamesNonBfCards = /\bcards?\b[^.]*\b(?:aren'?t|are not|isn'?t|is not)\b[^.]*\bon the battlefield\b/i.test(csFilterText);
    if (csNamesPermanents && (csNamesSpells || csNamesNonBfCards)) {
      const csAllColor = colorSetMatch[2].toLowerCase();
      const csAllColors = csAllColor === 'colorless' ? [] : [COLOR_NAMES[csAllColor]];
      const csZoneNote = csNamesNonBfCards ? ', and cards outside the battlefield (exile, graveyard, command zone)' : '';
      pushEff('5', EFFECT_TYPE.SET_COLOR, { colors: csAllColors },
        { appliesTo: () => true, scope: 'global', selfTarget: false, affectsSelf: true },
        `${csFilterText} are ${csAllColor}. Applies to: all permanents${csNamesSpells ? ', spells' : ''}${csZoneNote}`,
        { appliesToSpells: csNamesSpells, appliesToPermanents: true,
          appliesToNonBattlefieldZones: csNamesNonBfCards, nonBattlefieldColors: csAllColors });
      continue;
    }
    // Spell path: "burn spells you cast are white"
    if (!filterReferencesPermanents(csFilterText) && filterReferencesSpells(csFilterText)) {
      const csSpellFilter = _youStrippedAfterSubject(colorSetMatch, 'cast|control|own') && !/\byou (?:cast|control)\b/i.test(csFilterText)
        ? csFilterText + ' you cast' : csFilterText;
      const csSpellApplies = buildSpellAppliesToFromText(csSpellFilter);
      const csSpellColor = colorSetMatch[2].toLowerCase();
      const csSpellColors = csSpellColor === 'colorless' ? [] : [COLOR_NAMES[csSpellColor]];
      pushEff('5', EFFECT_TYPE.SET_COLOR, { colors: csSpellColors },
        { appliesTo: csSpellApplies.fn, scope: 'global', selfTarget: false, affectsSelf: false },
        `${csSpellFilter} are ${csSpellColor}. ${csSpellApplies.desc}`,
        { appliesToSpells: true, appliesToPermanents: false });
      continue;
    }
    if (!filterReferencesPermanents(csFilterText)) continue;
    // setTypeRegex already emitted this sentence's colour (Darkest Hour: "All creatures are black").
    if (_stColorRanges.some(r => colorSetMatch.index < r.end && colorSetMatch.index + colorSetMatch[0].length > r.start)) continue;
    const csColor = colorSetMatch[2].toLowerCase();
    const csSubjectText = _withYouControl(colorSetMatch, csFilterText);
    const { fn: csFn, desc: csDesc, isSelf: csIsSelf, isTargeted: csIsTargeted } = buildAppliesToFromText(csSubjectText);
    const csColors = csColor === 'colorless' ? [] : [COLOR_NAMES[csColor]];
    pushEff('5', EFFECT_TYPE.SET_COLOR, { colors: csColors },
      { isSelf: csIsSelf, isTargeted: csIsTargeted, fn: csFn, selfAffect: detectSelfAffect(csSubjectText) },
      `${csFilterText} are ${csColor}. ${csDesc}`);
  }

  // ---- Layer 5: "[filter] is/are all colors" → all 5 colors (Leyline of the Guildpact) ----
  const allColorsRegex = /(?:^|\.)\s*(?:all\s+|each\s+)?(.+?)\s+(?:you (?:control|own)\s+)?(?:are|is)\s+all\s+colors?(?:\s|\.|\,|$)/gmi;
  let allColorsMatch;
  while ((allColorsMatch = allColorsRegex.exec(oracle)) !== null) {
    const acFilterText = allColorsMatch[1].trim();
    // "This [type] is all colors" (Transguild Courier) is a CDA (CR 604.3): Layer 5, before any other colour effect.
    if (/^\s*this\s+\w+\s*$/i.test(acFilterText)) {
      if (_isInActivatedEffect(allColorsMatch.index) || _isInTriggeredSentence(allColorsMatch.index)) continue;
      pushEff('5', EFFECT_TYPE.SET_COLOR, { colors: ['W', 'U', 'B', 'R', 'G'] },
        { appliesTo: null, scope: 'targeted', selfTarget: true, affectsSelf: true },
        'Is all colors (characteristic-defining ability).',
        { isCDA: true });
      continue;
    }
    if (!filterReferencesPermanents(acFilterText)) continue;
    const acSubjectText = _withYouControl(allColorsMatch, acFilterText);
    const { fn: acFn, desc: acDesc, isSelf: acIsSelf, isTargeted: acIsTargeted } = buildAppliesToFromText(acSubjectText);
    pushEff('5', EFFECT_TYPE.SET_COLOR, { colors: ['W', 'U', 'B', 'R', 'G'] },
      { isSelf: acIsSelf, isTargeted: acIsTargeted, fn: acFn, selfAffect: detectSelfAffect(acSubjectText) },
      `${acSubjectText} are all colors. ${acDesc}`);
  }

  // ---- Layer 5: "[filter] are [color] in addition to their other colors" → ADD_COLOR ----
  // Firesong and Sunspeaker; covers permanents and stack spells.
  const addColorRegex = /(?:^|\.)\s*(?:all\s+|each\s+)?(.+?)\s+(?:you (?:cast|control|own)\s+)?(?:are|is)\s+(white|blue|black|red|green)\s+in addition to (?:their|its) other colors?/gmi;
  let addColorMatch;
  while ((addColorMatch = addColorRegex.exec(oracle)) !== null) {
    if (_isInActivatedEffect(addColorMatch.index)) continue;
    if (_isInTriggeredSentence(addColorMatch.index)) continue;
    const acAddFilterText = addColorMatch[1].trim();
    const acAddColor = addColorMatch[2].toLowerCase();
    const acAddColors = [COLOR_NAMES[acAddColor]];
    // Compound subject (Painter's Servant): same shape as the Mycosynth Lattice branch of colorSetRegex, but additive.
    const acAddNamesPermanents = /\bpermanents?\b/i.test(acAddFilterText);
    const acAddNamesSpells = /\bspells?\b/i.test(acAddFilterText);
    const acAddNamesNonBfCards = /\bcards?\b[^.]*\b(?:aren'?t|are not|isn'?t|is not)\b[^.]*\bon the battlefield\b/i.test(acAddFilterText);
    if (acAddNamesPermanents && (acAddNamesSpells || acAddNamesNonBfCards)) {
      const acAddZoneNote = acAddNamesNonBfCards ? ', and cards outside the battlefield (exile, graveyard, command zone)' : '';
      pushEff('5', EFFECT_TYPE.ADD_COLOR, { colors: acAddColors },
        { appliesTo: () => true, scope: 'global', selfTarget: false, affectsSelf: true },
        `${acAddFilterText} are ${acAddColor} in addition to their other colors. Applies to: all permanents${acAddNamesSpells ? ', spells' : ''}${acAddZoneNote}`,
        { appliesToSpells: acAddNamesSpells, appliesToPermanents: true,
          appliesToNonBattlefieldZones: acAddNamesNonBfCards });
      continue;
    }
    // Spell path
    if (!filterReferencesPermanents(acAddFilterText) && filterReferencesSpells(acAddFilterText)) {
      const acAddSpellFilter = _youStrippedAfterSubject(addColorMatch, 'cast|control|own') && !/\byou (?:cast|control)\b/i.test(acAddFilterText)
        ? acAddFilterText + ' you cast' : acAddFilterText;
      const acAddSpellApplies = buildSpellAppliesToFromText(acAddSpellFilter);
      pushEff('5', EFFECT_TYPE.ADD_COLOR, { colors: acAddColors },
        { appliesTo: acAddSpellApplies.fn, scope: 'global', selfTarget: false, affectsSelf: false },
        `${acAddSpellFilter} are ${acAddColor} in addition to their other colors. ${acAddSpellApplies.desc}`,
        { appliesToSpells: true, appliesToPermanents: false });
      continue;
    }
    if (!filterReferencesPermanents(acAddFilterText)) continue;
    // Permanent path
    const acAddSubjectText = _withYouControl(addColorMatch, acAddFilterText);
    const { fn: acAddFn, desc: acAddDesc, isSelf: acAddIsSelf, isTargeted: acAddIsTargeted } = buildAppliesToFromText(acAddSubjectText);
    pushEff('5', EFFECT_TYPE.ADD_COLOR, { colors: acAddColors },
      { isSelf: acAddIsSelf, isTargeted: acAddIsTargeted, fn: acAddFn, selfAffect: detectSelfAffect(acAddSubjectText) },
      `${acAddSubjectText} are ${acAddColor} in addition to their other colors. ${acAddDesc}`);
  }

  // ---- Layer 5: "[subject] becomes [color]" → SET_COLOR / ADD_COLOR ----
  // Chaoslace ("Target spell or permanent becomes red"), Ancient Kavu, Scrapbasket ("becomes all colors"), Indigo Faerie
  // ("... in addition to its other colors") and the chosen-colour family (Rainbow Crow, Quickchange: "the color or colors
  // of your choice"). setTypeRegex reaches only the few whose text survives its skip-word list. A colour chosen on
  // resolution is emitted with params.colorChoice and no colours; Battlefield.setChosenColor fills it in.
  const _bcColor = '(?:white|blue|black|red|green)';
  const becomesColorRegex = new RegExp(
    '(?:^|[.;,]\\s+|\\n)\\s*(?:until end of turn,\\s+)?(?:you may have\\s+)?' +
    '((?:(?:up to \\w+|any number of)\\s+)?(?:other\\s+)?target\\s+[^.,;:\\n]+?|this\\s+\\w+|(?:enchanted|equipped|that)\\s+\\w+)' +
    // ("This card gains hexproof and becomes colorless", "This creature gets +1/+1 and becomes the color of your choice": the same subject's other
    // verb.)
    '(?:\\s+(?:gets?\\s+[+-][\\dx]+\\/[+-][\\dx]+|(?:gains?|ha(?:s|ve))\\s+[^.,;:\\n"]+?)\\s+and)?' +
    '\\s+becomes?\\s+' +
    '(' + _bcColor + '(?:(?:,\\s*and\\s+|,\\s*|\\s+and\\s+)' + _bcColor + ')*|colorless|all colors' +
    '|the colors?(?: or colors)? of your choice|that color|the chosen color)' +
    '(\\s+in addition to (?:its|their) other colors)?' +
    '(?=\\s+until\\b|\\s+permanently\\b|\\s+and\\s|\\s*[.,;]|\\s*$)', 'gim');
  let becomesColorMatch;
  while ((becomesColorMatch = becomesColorRegex.exec(oracle)) !== null) {
    const bcStart = becomesColorMatch.index;
    const bcEnd = bcStart + becomesColorMatch[0].length;
    if (_stColorRanges.some(r => bcStart < r.end && bcEnd > r.start)) continue;
    if (_isInActivatedEffect(bcStart) || _isInTriggeredSentence(bcStart)) continue;
    const bcSubjectRaw = becomesColorMatch[1].trim();
    // A spell on the stack cannot be picked as a target here: "spell or permanent" is offered as "permanent", a spell-only target is left alone.
    let bcSubject = bcSubjectRaw.replace(/\bspell or permanent\b/i, 'permanent');
    if (/\bspells?\b/i.test(bcSubject)) continue;
    // "That creature" names the object the previous sentence targeted (Singe).
    bcSubject = bcSubject.replace(/^that\s+/i, 'target ');
    if (!/^this\s/i.test(bcSubject) && !filterReferencesPermanents(bcSubject.replace(/^(?:(?:up to \w+|any number of)\s+)?(?:other\s+)?target\s+/i, ''))) continue;
    const bcSpec = becomesColorMatch[2].toLowerCase();
    const bcIsChoice = /of your choice|that color|chosen color/.test(bcSpec);
    let bcColors;
    if (bcIsChoice) {
      bcColors = _colorCodesOf(permanent.chosenColor);
    } else if (bcSpec === 'colorless') bcColors = [];
    else if (bcSpec === 'all colors') bcColors = ['W', 'U', 'B', 'R', 'G'];
    else bcColors = Object.keys(COLOR_NAMES).filter(c => new RegExp(`\\b${c}\\b`).test(bcSpec)).map(c => COLOR_NAMES[c]);
    const bcBuild = buildAppliesToFromText(bcSubject);
    const bcSubjectDesc = bcSubjectRaw.charAt(0).toUpperCase() + bcSubjectRaw.slice(1);
    const bcAdditive = !!becomesColorMatch[3];
    const bcBaseDesc = `${bcSubjectDesc} becomes ${becomesColorMatch[2]}${bcAdditive ? ' in addition to its other colors' : ''}. ${bcBuild.desc}`;
    const bcParams = { colors: bcColors };
    const bcExtra = { _oraclePos: bcStart };
    if (bcIsChoice) {
      bcParams.colorChoice = true;
      if (/\bcolors\b/.test(bcSpec)) bcParams.colorChoiceMany = true;
      bcExtra._colorChoiceDesc = bcBaseDesc;
    }
    const bcEff = pushEff('5', bcAdditive ? EFFECT_TYPE.ADD_COLOR : EFFECT_TYPE.SET_COLOR, bcParams,
      { isSelf: bcBuild.isSelf, isTargeted: bcBuild.isTargeted, fn: bcBuild.fn, selfAffect: bcBuild.isSelf ? true : detectSelfAffect(bcSubject) },
      bcIsChoice && bcColors.length ? bcBaseDesc.replace('. ', ` (${permanent.chosenColor}). `) : bcBaseDesc,
      bcExtra);
    _applyTargetInfo(bcEff, bcBuild, bcBuild.fn);
    // ("{0}: Enchanted creature becomes …" picks nothing: the creature the Aura is on, Dream Coat.)
    if (bcBuild.isTargeted && /\btarget\b/i.test(bcSubject)) bcEff.targetRestriction = bcBuild.fn;
    const bcCond = _getConditionForPos(bcStart);
    if (bcCond) bcEff.asLongAsCondition = bcCond;
  }

  // ---- Layer 7b: Set P/T ----
  // "enchanted/equipped creature gets +X/+Y" is boostRegex's (the old auraBoost parser was removed: double application).
  const auraSetPT = oracleLower.match(/(?:enchanted|equipped)\s+(?:(?:non\w+\s+)?(?:creature|permanent|land|artifact|enchantment|planeswalker|battle|vehicle))\s+(?:has\s+)?base\s+power\s+and\s+toughness\s+(\d+)\/(\d+)/);
  if (auraSetPT) {
    // ("Otherwise, it has base power and toughness 1/1": Burden of Proof.)
    const cond = _getConditionForPos(auraSetPT.index);
    pushEff('7b', EFFECT_TYPE.SET_PT,
      { power: parseInt(auraSetPT[1]), toughness: parseInt(auraSetPT[2]) },
      { appliesTo: null, scope: 'targeted' },
      `Enchanted creature has base P/T ${auraSetPT[1]}/${auraSetPT[2]}.`,
      cond ? { asLongAsCondition: cond } : undefined);
  }

  // General "[filter] have/has base power and toughness X/Y [and are [type] [in addition to...]]" pattern
  const generalBasePTRegex = /(?:^|\.)\s*(.+?)\s+(?:you (?:control|own)\s+)?(?:have|has)\s+base\s+power\s+and\s+toughness\s+(\d+)\/(\d+)(?:\s+and\s+(?:are|is)\s+(\w+)((?:\s+in addition to\b)?))?/gmi;
  let generalBasePTMatch;
  while ((generalBasePTMatch = generalBasePTRegex.exec(oracle)) !== null) {
    // The subject never spans sentences: "…on target creature. Until end of turn, each modified creature you control has
    // base power and toughness 7/5" (Sephiroth, Fallen Hero). ("If it's a creature, it also has …" - Azure Beastbinder: the
    // rider's condition is taken out and its "it" written as the target, leaving ", up to one target … also".) A quoted grant
    // before the "and" (Vincent's Limit Break) or a colour before it (Surge Engine) is the other parser's.
    const gbpFilterText = stripDurationPrefix(generalBasePTMatch[1].trim().split(/\.\s+/).pop().replace(/^["\u201d\s]+/, '').trim())
      .replace(/^,\s*/, '').replace(/\s+also$/i, '')
      .replace(/^((?:up to \w+ (?:other )?|another )?target [^,."]+?)\s+(?:gains?|has)\s+"[^"]*"\s+and$/i, '$1')
      .replace(/^([^,."]+?)\s+becomes?\s+(?:colorless|(?:white|blue|black|red|green)(?:(?:,\s*|\s+and\s+)(?:white|blue|black|red|green))*)\s+and$/i, '$1')
      // ("That creature can't be blocked this turn and has base power and toughness 1/1" - Atomic Microsizer: the can't-rule block's.)
      .replace(/^([^,."]+?)\s+can't\s+[^,."]+?\s+and$/i, '$1');
    // ("Other creatures you control that are enchanted by Auras you control have base power …" - Archon of the Wild Rose: read by the subject.)
    const gbpFLower = gbpFilterText.toLowerCase().replace(/ that are enchanted by auras$/, '');
    const gbpIsTargetPhrase = /^(?:up to \w+ (?:other )?|another )?target\b/.test(gbpFLower);
    // Skip enchanted/equipped (handled above) and non-permanent references
    if (/enchanted|equipped/i.test(gbpFLower)) continue;
    // Skip triggered/activated ability text, and a conditional rider ("If it's not a Vehicle, it has …"); a quoted "When …" is not this sentence's.
    const gbpRawLower = generalBasePTMatch[1].toLowerCase().replace(/"[^"]*"/g, '""');
    // The length guard leaves out a trailing "with base power and toughness X/Y" qualifier, which the subject filter reads
    // (_parseBasePTQualifier; Andrios, Roaming Explorer).
    const gbpLenText = gbpFLower.replace(/\s+with\s+base\s+(?:power\s+and\s+toughness\s+\d+\/\d+|power\s+or\s+toughness\s+\d+|(?:power|toughness)\s+\d+)$/, '');
    if (gbpRawLower.includes('whenever ') || gbpRawLower.includes('when ') || /^(?:then\s+)?if\b/.test(gbpFLower) || (gbpLenText.length > 50 && !gbpIsTargetPhrase)) continue;
    if (_isInTriggeredSentence(generalBasePTMatch.index + generalBasePTMatch[0].length - 1)) continue;
    // "{1}: This creature has base power and toughness 4/4 …" is handled when the ability fires.
    if (_isInActivatedEffect(generalBasePTMatch.index + generalBasePTMatch[0].length - 1)) continue;
    if (!filterReferencesPermanents(gbpFilterText)) continue;
    // Skip if filterText ends with "and" or contains "are" — already handled by setTypeRegex
    if (/\band\s*$/i.test(gbpFLower)) continue;
    if (/\bare\s+\w/i.test(gbpFLower)) continue;
    // "… have base power and toughness 4/4, have flying, and are Angels in addition to their
    // other types" (Sigarda's Summons): addTypeRegex read the whole sentence, base P/T included.
    const _gbpPTPos = generalBasePTMatch.index + generalBasePTMatch[0].search(/base\s+power/i);
    if (addTypeMatchRanges.some(r => r.setPT && _gbpPTPos >= r.start && _gbpPTPos < r.end)) continue;
    // Multiplayer: restore "you control" stripped by optional regex group
    const gbpSubjectText = _withYouControl(generalBasePTMatch, gbpFilterText).replace(/ enchanted by auras$/i, '$& you control');
    const gbpApplies = buildAppliesToFromText(gbpSubjectText);
    const gbpSelf = gbpApplies.isSelf ? true : detectSelfAffect(gbpFilterText);
    const gbpCond = _getConditionForPos(generalBasePTMatch.index);
    const _gbpCtx = {
      appliesTo: (gbpApplies.isSelf || gbpApplies.isTargeted) ? null : gbpApplies.fn,
      scope: (gbpApplies.isSelf || gbpApplies.isTargeted) ? 'targeted' : 'global',
      selfTarget: gbpApplies.isSelf || false,
      affectsSelf: gbpSelf,
    };
    const _gbpEffCountBefore = effects.length;
    pushEff('7b', EFFECT_TYPE.SET_PT,
      { power: parseInt(generalBasePTMatch[2]), toughness: parseInt(generalBasePTMatch[3]) },
      _gbpCtx,
      `${gbpFilterText} have base P/T ${generalBasePTMatch[2]}/${generalBasePTMatch[3]}. ${gbpApplies.desc}`,
      Object.assign({}, gbpCond ? { asLongAsCondition: gbpCond } : null,
        _isModalSpell ? { _oraclePos: generalBasePTMatch.index + generalBasePTMatch[0].search(/base\s+power/i) }
          // A target's sentence is placed, so a spell with a target per sentence gets a slot for each (Hostile Takeover);
          // a spell only, as for the boost above (Admiral Brass's fired "It has base power and toughness 4/4" has its target named).
          : gbpIsTargetPhrase && permanent.isSpell ? { _oraclePos: Math.max(oracle.lastIndexOf('.', _gbpPTPos - 1), oracle.lastIndexOf('\n', _gbpPTPos - 1)) + 1 } : null));
    // "Until your next turn, creatures target player controls have base power and toughness 1/1" (Mass Diminish): scoped to the chosen player.
    if (gbpApplies.isTargetPlayerControl) {
      for (let ei = _gbpEffCountBefore; ei < effects.length; ei++) effects[ei]._targetPlayerScoped = true;
      if (permanent) permanent._targetsChosenPlayer = true;
    }

    // Trailing "and are [type]" (Kudo/Graaz: "have base P/T X/Y and are Bears/Juggernauts")
    if (generalBasePTMatch[4]) {
      const trailingType = generalBasePTMatch[4];
      const isAddition = !!(generalBasePTMatch[5] && generalBasePTMatch[5].trim());
      const parsed = parseBecomesType(trailingType);
      if (parsed.subtypes.length > 0 || parsed.types.length > 0) {
        const effType = isAddition ? EFFECT_TYPE.ADD_TYPE : EFFECT_TYPE.SET_TYPE;
        const typeParams = isAddition
          ? { types: parsed.types, subtypes: parsed.subtypes }
          : (parsed.subtypes.length > 0 && parsed.types.length === 0
            ? { subtypes: parsed.subtypes, replaceSubtypeCategory: 'creature', keepSupertypes: true, keepTypes: true }
            : { types: parsed.types, subtypes: parsed.subtypes, keepSupertypes: true });
        pushEff('4', effType, typeParams, _gbpCtx,
          `${gbpFilterText} are ${trailingType}s${isAddition ? ' in addition to their other types' : ''}. ${gbpApplies.desc}`,
          gbpCond ? { asLongAsCondition: gbpCond } : undefined);
      }
    }
    // Trailing "and lose[s] all creature types" (Curse of Conformity): clears only creature subtypes, the Creature type stays.
    const _gbpMatchEnd = generalBasePTMatch.index + generalBasePTMatch[0].length;
    if (/^\s*and\s+loses?\s+all\s+creature\s+types/i.test(oracle.substring(_gbpMatchEnd, _gbpMatchEnd + 50))) {
      pushEff('4', EFFECT_TYPE.SET_TYPE,
        { subtypes: [], replaceSubtypeCategory: 'creature', keepTypes: true, keepSupertypes: true },
        _gbpCtx,
        `${gbpFilterText} lose all creature types. ${gbpApplies.desc}`,
        gbpCond ? { asLongAsCondition: gbpCond } : undefined);
    }
    // A "target X" subject keeps its restriction (Gigantomancer), as in addTypeRegex above.
    if (gbpApplies.isSpellTarget) {
      const _gbpGuessed = _isGuessedTargetSubject(gbpSubjectText, generalBasePTMatch.index);
      for (let ei = _gbpEffCountBefore; ei < effects.length; ei++) {
        if (effects[ei].scope === 'targeted' && !effects[ei].selfTarget && !effects[ei].targetRestriction &&
            (!_gbpGuessed || _isRiderEffect(effects[ei]))) _applyTargetInfo(effects[ei], gbpApplies, gbpApplies.fn);
      }
    }
  }

  // "[filter] has/have base power N" / "base toughness N" — sets one characteristic only
  // (Maha, Its Feathers Night; Singing Tree; Symmetry Sage; Crater Elemental).
  const singleBaseRegex = /(?:^|[.;]|\n)\s*([^.;\n]+?)\s+(?:has|have)\s+base\s+(power|toughness)\s+(\d+)(?!\s*\/)(?!\s+or\s+base\b)/gmi;
  let singleBaseMatch;
  while ((singleBaseMatch = singleBaseRegex.exec(oracle)) !== null) {
    const sbFilterText = stripDurationPrefix(singleBaseMatch[1].trim());
    const sbLower = sbFilterText.toLowerCase();
    if (_isTriggeredSentence(sbLower) || /^if\b/.test(sbLower) || sbLower.length > 60) continue;
    if (_isInActivatedEffect(singleBaseMatch.index) || _isInTriggeredSentence(singleBaseMatch.index)) continue;
    const sbApplies = buildAppliesToFromText(sbFilterText);
    if (!sbApplies.isSelf && !filterReferencesPermanents(sbFilterText)) continue;
    const sbWhich = singleBaseMatch[2].toLowerCase();
    const sbValue = parseInt(singleBaseMatch[3]);
    const sbCond = _getConditionForPos(singleBaseMatch.index);
    const sbEff = pushEff('7b', EFFECT_TYPE.SET_PT,
      sbWhich === 'power' ? { power: sbValue, powerOnly: true } : { toughness: sbValue, toughnessOnly: true },
      { isSelf: sbApplies.isSelf, isTargeted: sbApplies.isTargeted, fn: sbApplies.fn,
        selfAffect: sbApplies.isSelf ? true : detectSelfAffect(sbFilterText) },
      `${sbFilterText} have base ${sbWhich} ${sbValue}. ${sbApplies.desc}`,
      sbCond ? { asLongAsCondition: sbCond } : undefined);
    _applyTargetInfo(sbEff, sbApplies, sbApplies.fn);
  }

  // "[filter] have base power and toughness each equal to the number of [countOf]" (Porcelain Gallery)
  const equalToCountRegex = /(?:^|\.)\s*(.+?)\s+(?:you (?:control|own)\s+)?ha(?:s|ve)\s+base\s+power\s+and\s+toughness\s+each\s+equal\s+to\s+(?:the\s+number\s+of\s+)?(.+?)\s*\./gmi;
  let equalToCountMatch;
  while ((equalToCountMatch = equalToCountRegex.exec(oracle)) !== null) {
    const etcFilterRaw = equalToCountMatch[1].trim();
    // An activated or triggered ability's (Jolrael's "{4}{G}{G}: Until end of turn, creatures you control have …") is the fired ability's.
    if (_isInActivatedEffect(equalToCountMatch.index) || _isInTriggeredSentence(equalToCountMatch.index)) continue;
    if (!filterReferencesPermanents(etcFilterRaw)) continue;
    if (/^when(?:ever)?|^at\b/i.test(etcFilterRaw)) continue;
    const etcSubjectText = _withYouControl(equalToCountMatch, etcFilterRaw);
    const etcCountOf = equalToCountMatch[2].trim();
    if (!/\bequal\s+to\s+the\s+number\s+of\s/i.test(equalToCountMatch[0]) && !_isAmount(etcCountOf)) continue;
    const etcApplies = buildAppliesToFromText(etcSubjectText);
    const etcCond = _getConditionForPos(equalToCountMatch.index);
    pushEff('7b', EFFECT_TYPE.SET_PT, { useCountOf: etcCountOf },
      { isSelf: etcApplies.isSelf, isTargeted: etcApplies.isTargeted, fn: etcApplies.fn, selfAffect: etcApplies.isSelf || false },
      `${etcSubjectText} have base P/T equal to count of "${etcCountOf}". ${etcApplies.desc}`,
      etcCond ? { asLongAsCondition: etcCond } : undefined);
  }

  // ---- Layer 7d: P/T switch ----
  // "Switch [filter]'s power and toughness" (Twisted Reflection, Inside Out, Mannichi), "Switch the power and toughness of
  // [filter]" and "[filter]'s power and toughness are switched".
  const switchPTRegex = /(?:switch(?:es)?\s+(.+?)'s\s+(?:base\s+)?(?:power\s+and\s+toughness|toughness\s+and\s+power)|switch\s+the\s+(?:base\s+)?(?:power\s+and\s+toughness|toughness\s+and\s+power)\s+of\s+(.+?)|(.+?)'s\s+(?:base\s+)?(?:power\s+and\s+toughness|toughness\s+and\s+power)\s+(?:are|is)\s+switched)(?:\s+until\s+end\s+of\s+turn)?(?:\s*\.|$)/gmi;
  let switchPTMatch;
  while ((switchPTMatch = switchPTRegex.exec(oracle)) !== null) {
    // ("Switch the power and toughness of each of up to two target creatures" - Invert: "each of" hid the target.)
    const rawFilter = (switchPTMatch[1] || switchPTMatch[2] || switchPTMatch[3] || '').trim()
      .replace(/^each of\s+(?=(?:up to \w+\s+|any number of\s+|\w+\s+)?(?:other\s+|another\s+)?target\b)/i, '');
    if (!rawFilter || !filterReferencesPermanents(rawFilter)) continue;
    // An ability's switch waits until it is fired: Windreaver's "{U}: Switch this creature's …" made the 1/3 a 3/1 as it was added.
    if (_isInActivatedEffect(switchPTMatch.index) || _isInTriggeredSentence(switchPTMatch.index)) continue;
    const switchCond = _getConditionForPos(switchPTMatch.index);
    const { fn: switchFn, desc: switchDesc, isSelf: switchIsSelf, isTargeted: switchIsTargeted,
            needsTargetSelection: switchNeedsTarget, maxTargets: switchMaxTgts } = buildAppliesToFromText(rawFilter);
    const switchSelfAffect = switchIsSelf ? true : detectSelfAffect(rawFilter);
    const _switchBuildResult = { isSpellTarget: !!switchNeedsTarget, maxTargets: switchMaxTgts || 1 };
    const switchEff = pushEff('7d', EFFECT_TYPE.SWITCH_PT, {},
      { isSelf: switchIsSelf, isTargeted: switchIsTargeted, fn: switchFn, selfAffect: switchSelfAffect },
      `Switch power/toughness of ${rawFilter}. ${switchDesc}`,
      { _oraclePos: switchPTMatch.index, ...(switchCond ? { asLongAsCondition: switchCond } : {}) });
    _applyTargetInfo(switchEff, _switchBuildResult, switchFn);
  }

  // ---- Layer 6: Ability granting (CDA P/T first) ----
  // "power and toughness equal to N plus the number of [thing]" (Tarmogoyf-likes).
  const _cdaSelfCtx = { appliesTo: null, scope: 'targeted', selfTarget: true };
  // A CDA quoted inside another ability ('create a token with "This token's power and toughness are each equal to …"')
  // belongs to the token. (A land that "becomes a creature with" a quoted P/T ability does get it, in layer 7b: _cdaPush.)
  const _cdaIsQuoted = (idx) => {
    const before = oracle.slice(oracle.lastIndexOf('\n', idx) + 1, idx);
    return (before.split('"').length - 1) % 2 === 1 && /(?:\bcreates?\b|\benters?\b[^"]*\bas a copy of\b)[^"]*"[^"]*$/i.test(before);
  };
  // An ability an object grants itself, or one an effect grants another object, is no CDA (CR 604.3a(2), (4)): "this artifact
  // becomes a … creature with "This creature's power and toughness are each equal to …"" (Chimeric Mass, Svogthos, Myth
  // Realized, Beorn's Hospitality, Druid Class) sets P/T in layer 7b, in timestamp order. A token created with one, or a
  // copy given one as an exception (Colossal Clone Master), has it as a CDA (604.3a(2)): the copy, whose text then has the ability (_parseCopied),
  // and not the card while it copies nothing (_cdaIsQuoted).
  const _cdaGranted = (idx) => {
    const before = oracle.slice(oracle.lastIndexOf('\n', idx) + 1, idx);
    if ((before.split('"').length - 1) % 2 !== 1) return false;
    const opened = before.slice(0, before.lastIndexOf('"'));
    return !/\bcreates?\b[^"]*$|\bcop(?:y|ies) of\b[^"]*$/i.test(opened);
  };
  // Nor is one that sets P/T only under a condition (604.3a(5)): "As long as Gaea's Liege isn't attacking, its power and toughness
  // are each equal to …", "During your turn, Angry Mob's power and toughness …": layer 7b, and the * is 0 in every other zone.
  // (The condition is the effect's own: Gaea's Liege's two halves had none, and the attacking one always won. A line keeps only
  // its first condition, so the one read is the last whose marker stood before `pos` in the same sentence: _markerAt.)
  const _conditionOfSentence = (pos) => {
    pos = _getMatchContentPos(pos);
    const lineStart = oracle.lastIndexOf('\n', pos - 1) + 1;
    const lineNum = oracle.substring(0, lineStart).split('\n').length - 1;
    let best = -1, idx = null;
    for (const [key, i] of _markerAt) {
      const [ln, col] = key.split(':').map(Number);
      if (ln === lineNum && col <= pos - lineStart && col > best) { best = col; idx = i; }
    }
    if (idx === null || /[.;](?=\s|$)/.test(oracle.slice(lineStart + best, pos))) return null;
    return _asLongAsConditions[idx];
  };
  const _cdaPush = (idx, ...args) => {
    const eff = pushEff(...args);
    const cond = eff.asLongAsCondition || (_cdaGranted(idx) ? null : _conditionOfSentence(idx));
    if (cond && !eff.asLongAsCondition) eff.asLongAsCondition = cond;
    if (_cdaGranted(idx) || cond) { eff.layer = '7b'; eff.notCDA = true; }
    return eff;
  };
  const cdaPlusRegex = /(?:power and toughness|power\/toughness)\s+(?:are|is)\s+(?:each\s+)?equal\s+to\s+(\w+)\s+plus\s+(twice\s+)?(?:the\s+)?(?:number|total number|amount)\s+of\s+(.+?)(?:\.|$)/gmi;
  let cdaPlusMatch;
  while ((cdaPlusMatch = cdaPlusRegex.exec(oracle)) !== null) {
    const baseRaw = cdaPlusMatch[1].toLowerCase();
    const baseVal = WORD_TO_NUM[baseRaw] !== undefined ? WORD_TO_NUM[baseRaw] : (parseInt(baseRaw) || 0);
    let countTarget = cdaPlusMatch[3].trim().replace(/\.$/, '');
    const isGraveyard = countTarget.toLowerCase().includes('graveyard') || countTarget.toLowerCase().includes('exile');
    const cleanTarget = countTarget.replace(/\s+you control$/i, '');   // (whose graveyard stays)
    const cdaPlusCond = _getConditionForPos(cdaPlusMatch.index);
    _cdaPush(cdaPlusMatch.index, '7a', EFFECT_TYPE.CDA_PT,
      { userAdjustable: isGraveyard || _isByHandCount(cleanTarget), isGraveyardCount: isGraveyard, forEachDesc: cleanTarget, compute: null, cdaBaseValue: baseVal,
        ...(cdaPlusMatch[2] ? { cdaMultiplier: 2 } : {}) },
      _cdaSelfCtx,
      `P/T equal to ${baseVal} plus ${cdaPlusMatch[2] ? 'twice ' : ''}the number of ${countTarget}.`,
      // "During your turn, …" (Angry Mob).
      cdaPlusCond ? { asLongAsCondition: cdaPlusCond } : {});
  }

  // "During turns other than yours, this card's power and toughness are each 2." (Angry Mob): the other half of that ability.
  const cdaFixedRegex = /(?:^|\.|\n)\s*(?:\x04\d+\x04)?this (?:card|creature|permanent)'s power and toughness are each (\d+)\s*(?:\.|$)/gmi;
  let cdaFixedMatch;
  while ((cdaFixedMatch = cdaFixedRegex.exec(oracle)) !== null) {
    if (_cdaIsQuoted(cdaFixedMatch.index)) continue;
    const n = parseInt(cdaFixedMatch[1]);
    const cdaFixedCond = _getConditionForPos(cdaFixedMatch.index);
    // (Set only under a condition, it is no CDA: 7b, CR 604.3a(5).)
    pushEff(cdaFixedCond ? '7b' : '7a', EFFECT_TYPE.SET_PT, { power: n, toughness: n }, _cdaSelfCtx,
      `Power and toughness are each ${n}.`,
      cdaFixedCond ? { asLongAsCondition: cdaFixedCond } : { isCDA: true });
  }

  // Asymmetric CDA: "power is equal to N of X and its toughness is that plus M" (Tarmogoyf-like).
  const cdaAsymRegex = /(?:power)\s+(?:is|are)\s+(?:each\s+)?equal\s+to\s+(?:the\s+)?(?:number|total number|amount)\s+of\s+(.+?)\s+and\s+its\s+toughness\s+is\s+(?:equal\s+to\s+)?that\s+(?:number|amount)\s+plus\s+(\w+)/gmi;
  let cdaAsymMatch;
  while ((cdaAsymMatch = cdaAsymRegex.exec(oracle)) !== null) {
    if (_cdaIsQuoted(cdaAsymMatch.index)) continue;   // (the token's own: Consuming Blob)
    let countTarget = cdaAsymMatch[1].trim().replace(/\.$/, '');
    const bonusRaw = cdaAsymMatch[2].toLowerCase();
    const bonusVal = WORD_TO_NUM[bonusRaw] !== undefined ? WORD_TO_NUM[bonusRaw] : (parseInt(bonusRaw) || 0);
    const _ctLower = countTarget.toLowerCase();
    const isExileCount = _ctLower.includes('exile');
    const isGraveyardCount = !isExileCount && _ctLower.includes('graveyard');
    const isGraveyard = isExileCount || isGraveyardCount;
    const cleanTarget = countTarget.replace(/\s+you control$/i, '');   // (whose graveyard stays)
    _cdaPush(cdaAsymMatch.index, '7a', EFFECT_TYPE.CDA_PT,
      { userAdjustable: isGraveyard || _isByHandCount(cleanTarget), isGraveyardCount, isExileCount, forEachDesc: cleanTarget, compute: null, toughBonus: bonusVal },
      _cdaSelfCtx,
      `Power equal to the number of ${countTarget}. Toughness is that plus ${bonusVal}.`);
  }

  // CDA "greatest mana value among [type] you control" (Karn, Legacy Reforged).
  const cdaGreatestMVRegex = /(?:power and toughness|power\/toughness)\s+(?:are|is)\s+(?:each\s+)?equal\s+to\s+the\s+greatest\s+mana\s+value\s+among\s+(.+?)(?:\s+you\s+control)?(?:\.|$)/gmi;
  let cdaGreatestMVMatch;
  while ((cdaGreatestMVMatch = cdaGreatestMVRegex.exec(oracle)) !== null) {
    const rawFilter = cdaGreatestMVMatch[1].trim().replace(/\.$/, '');
    const youControl = /\byou\s+control\b/i.test(cdaGreatestMVMatch[0]);
    _cdaPush(cdaGreatestMVMatch.index, '7a', EFFECT_TYPE.CDA_PT,
      { isGreatestMV: true, greatestMVFilter: rawFilter, greatestMVController: youControl, forEachDesc: rawFilter },
      _cdaSelfCtx,
      `P/T equal to the greatest mana value among ${rawFilter}${youControl ? ' you control' : ''}.`);
  }

  // CDA "power and toughness equal to the total mana value of [thing]" (Ancient Ooze): sums mana values rather than counting cards.
  const cdaManaValueRegex = /(?:power and toughness|power\/toughness)\s+(?:are|is)\s+(?:each\s+)?equal\s+to\s+the\s+total\s+mana\s+value\s+of\s+(?:the\s+)?(.+?)(?:\.|$)/gmi;
  let cdaMVMatch;
  while ((cdaMVMatch = cdaManaValueRegex.exec(oracle)) !== null) {
    const mvTarget = cdaMVMatch[1].trim().replace(/\.$/, '');
    _cdaPush(cdaMVMatch.index, '7a', EFFECT_TYPE.CDA_PT,
      { isManaValueSum: true, forEachDesc: mvTarget, compute: null },
      _cdaSelfCtx,
      `P/T equal to the total mana value of ${mvTarget}.`);
  }

  // Values read off linked cards (Battlefield.addLinkedCard; the "Linked card" button). Dracoplasm: "As this creature enters,
  // sacrifice any number of creatures. Its power becomes the total power of those creatures …": the sacrificed ones are linked.
  if (!permanent.isManualEffect && /\bsacrifice any number of creatures\.\s+this (?:creature|card)'s power becomes the total power of those creatures and its toughness becomes their total toughness/i.test(oracle)) {
    permanent._linkedCardSlot = { label: 'Sacrificed creatures', max: null };
    pushEff('7b', EFFECT_TYPE.SET_PT, { fromLinkedCards: true }, _cdaSelfCtx,
      `Power and toughness are the total power and total toughness of the creatures sacrificed as it entered.`);
  }
  // Amplifire (fired): "… Until your next turn, this creature's base power becomes twice that card's power and its base
  // toughness becomes twice that card's toughness": the revealed card is linked to the fired trigger.
  if (permanent.abilitySourceId && /\bthis (?:creature|card)'s base power becomes twice that card's power and its base toughness becomes twice that card's toughness/i.test(oracle)) {
    permanent._linkedCardSlot = { label: 'Revealed card', max: 1 };
    pushEff('7b', EFFECT_TYPE.SET_PT, { fromLinkedCards: true, linkedMultiplier: 2, linkedRequired: true },
      // (Not selfTarget: that would be the fired-ability row; it is pinned to the source.)
      { appliesTo: null, scope: 'targeted', selfTarget: false },
      `Base power and toughness become twice the revealed card's power and toughness.`);
  }

  // "power and toughness are each equal to the total power of the exiled cards used to craft it" (Wretched Bonemass): tagged in exile.
  if (/(?:power and toughness|power\/toughness)\s+are\s+each\s+equal\s+to\s+the\s+total\s+power\s+of\s+the\s+exiled\s+cards\s+used\s+to\s+craft\s+it/i.test(oracle)) {
    const craftedPower = () => _getImprintedExileEntries(permanent.id)
      .reduce((sum, e) => sum + (parseInt(e.card && e.card.power, 10) || 0), 0);
    pushEff('7a', EFFECT_TYPE.CDA_PT, { craftedTotalPower: true, compute: craftedPower }, _cdaSelfCtx,
      `P/T equal to the total power of the exiled cards used to craft it.`, { isCDA: true });
  }
  // "Enchanted creature is a planeswalker …. Its toughness becomes its loyalty." (Planeswalkerificate)
  if (/\bits toughness becomes its loyalty\b/i.test(oracle) && (permanent.printedSubtypes || []).includes('Aura')) {
    pushEff('7b', EFFECT_TYPE.SET_PT, { toughnessFromCounter: 'loyalty' }, { appliesTo: null, scope: 'targeted' },
      `Enchanted creature's toughness becomes its loyalty.`);
  }

  // "power and toughness are each equal to the exiled card's mana value" (Living Lore): the card exiled with it.
  if (/(?:power and toughness|power\/toughness)\s+are\s+each\s+equal\s+to\s+the\s+exiled\s+card['’]s\s+mana\s+value/i.test(oracle)) {
    const exiledMV = () => {
      const entries = _getImprintedExileEntries(permanent.id);
      const last = entries.length ? entries[entries.length - 1] : null;
      return last && last.card ? (last.card.cmc ?? _cmcFromManaCost(last.card.mana_cost) ?? 0) : 0;
    };
    pushEff('7a', EFFECT_TYPE.CDA_PT, { exiledCardMV: true, compute: exiledMV }, _cdaSelfCtx,
      `P/T equal to the exiled card's mana value.`, { isCDA: true });
  }

  // CDA "power and toughness equal to the number of [thing]" (Nighthowler, etc).
  // "twice the number of [thing]" (Masumaro, Majestic Myriarch) doubles the count.
  const cdaEqualRegex = /(?:power and toughness|power\/toughness)\s+(?:are|is)\s+(?:each\s+)?equal\s+to\s+(twice\s+)?(?:the\s+)?(?:number|total number|amount)\s+of\s+(.+?)(?:\.|$)/gmi;
  let cdaEqualMatch;
  while ((cdaEqualMatch = cdaEqualRegex.exec(oracle)) !== null) {
    // A CDA is a static ability of the card itself. A phrase inside a triggered/activated ability (Kalonian Twingrove's token
    // with "This token's power and toughness are each equal to …") is a quoted ability granted to ANOTHER object: skip it.
    if (_isInTriggeredSentence(cdaEqualMatch.index) || _isInActivatedEffect(cdaEqualMatch.index)) continue;
    if (_cdaIsQuoted(cdaEqualMatch.index)) continue;
    // Skip overlaps with the "N plus …" handler above.
    const beforeMatch = oracle.substring(0, cdaEqualMatch.index + cdaEqualMatch[0].indexOf('of'));
    if (/\bplus\s+(?:twice\s+)?(?:the\s+)?(?:number|total number|amount)\s*$/i.test(beforeMatch)) continue;
    let countTarget = cdaEqualMatch[2].trim().replace(/\.$/, '');
    const _ceCtLower = countTarget.toLowerCase();
    // Compound count: "[A] plus the number of [B]" (Soulless One: "Zombies on the battlefield plus the number of Zombie cards in
    // all graveyards"). Keep the full text for _computeForEachCount to sum both halves; a pure graveyard count would discard
    // the battlefield half and the subtype filter on the graveyard half.
    const _ceIsCompound = /\bplus\s+(?:the\s+)?(?:number|total number|amount)\s+of\b/i.test(countTarget);
    const _ceIsExile = !_ceIsCompound && _ceCtLower.includes('exile');
    const _ceIsGrave = !_ceIsCompound && !_ceIsExile && _ceCtLower.includes('graveyard');
    const isGraveyard = _ceIsExile || _ceIsGrave;
    // "you control" and "in your / all graveyards" stay in forEachDesc so _computeForEachCount counts by controller and graveyard owner.
    _cdaPush(cdaEqualMatch.index, '7a', EFFECT_TYPE.CDA_PT,
      { userAdjustable: isGraveyard || _isByHandCount(countTarget), isGraveyardCount: _ceIsGrave, isExileCount: _ceIsExile, forEachDesc: countTarget, compute: null,
        ...(cdaEqualMatch[1] ? { cdaMultiplier: 2 } : {}) },
      _cdaSelfCtx,
      `P/T equal to ${cdaEqualMatch[1] ? 'twice ' : ''}the number of ${countTarget}.`);
  }

  // CDA from life totals: "equal to your life total" (Serra Avatar), "half the highest life total among your opponents, rounded
  // up" (Malignus), "20 minus the highest life total among players" (Scourge of the Skyclaves), evaluated by
  // _computeLifeExpression. The forms that read an opponent's life also take a manual value, for single-player boards.
  const cdaLifeRegex = /(?:power and toughness|power\/toughness)\s+(?:are|is)\s+(?:each\s+)?equal\s+to\s+([^.\n]*\blife\s+total\b[^.\n]*?)(?:\.|$)/gmi;
  let cdaLifeMatch;
  while ((cdaLifeMatch = cdaLifeRegex.exec(oracle)) !== null) {
    if (_isInTriggeredSentence(cdaLifeMatch.index) || _isInActivatedEffect(cdaLifeMatch.index) || _cdaIsQuoted(cdaLifeMatch.index)) continue;
    const lifeExpr = cdaLifeMatch[1].trim();
    if (_computeLifeExpression(lifeExpr, 'player_0', true) === null) continue;
    _cdaPush(cdaLifeMatch.index, '7a', EFFECT_TYPE.CDA_PT,
      { userAdjustable: /\bopponents?\b/i.test(lifeExpr), forEachDesc: lifeExpr, compute: null },
      _cdaSelfCtx,
      `P/T equal to ${lifeExpr}.`);
  }

  // "equal to the life paid as it entered" (Minion of the Wastes, Nameless Race): a choice made on entering, typed into the value box.
  const cdaLifePaidRegex = /(?:power and toughness|power\/toughness)\s+(?:are|is)\s+(?:each\s+)?equal\s+to\s+the\s+(life\s+paid\s+as\s+it\s+entered)/gi;
  let cdaLifePaidMatch;
  while ((cdaLifePaidMatch = cdaLifePaidRegex.exec(oracle)) !== null) {
    if (_isInTriggeredSentence(cdaLifePaidMatch.index)) continue;
    _cdaPush(cdaLifePaidMatch.index, '7a', EFFECT_TYPE.CDA_PT,
      { userAdjustable: true, isChosenAmount: true, forEachDesc: 'life paid as it entered', compute: null },
      _cdaSelfCtx,
      'P/T equal to the life paid as it entered.');
  }

  // Single-characteristic CDA: "[self]'s power|toughness is equal to the number of [thing]" sets only that characteristic
  // (Namor the Sub-Mariner, Dragonfly Swarm; "equal to 1 plus the number of …": Nighthawk Scavenger, Haunting Apparition).
  // The possessive subject ("this card's" / "its") tells it from the symmetric power-and-toughness forms.
  const cdaSingleCharRegex = /(?:^|\.|\n|\bthis (?:card|creature) gains ")\s*(?:this (?:card|creature)'s|its)\s+(?:base\s+)?(power|toughness)\s+(?:is|are)\s+equal\s+to\s+(?:(\w+)\s+plus\s+)?(?:the\s+)?(?:number|total number|amount)\s+of\s+([^.]+?)(?:\.|$)/gmi;
  let cdaSingleCharMatch;
  while ((cdaSingleCharMatch = cdaSingleCharRegex.exec(oracle)) !== null) {
    if (_cdaIsQuoted(cdaSingleCharMatch.index)) continue;
    // ('Until end of turn, Ms. Marvel gains "Ms. Marvel's base power is equal to the number of cards in your hand."': once that is fired; 7b, _cdaPush.)
    if (cdaSingleCharMatch[0].includes('"') && (_isInTriggeredSentence(cdaSingleCharMatch.index) || _isInActivatedEffect(cdaSingleCharMatch.index))) continue;
    const whichChar = cdaSingleCharMatch[1].toLowerCase();
    const _scBaseRaw = (cdaSingleCharMatch[2] || '').toLowerCase();
    const _scBase = !_scBaseRaw ? 0 : WORD_TO_NUM[_scBaseRaw] !== undefined ? WORD_TO_NUM[_scBaseRaw] : (parseInt(_scBaseRaw, 10) || 0);
    let countTarget = cdaSingleCharMatch[3].trim().replace(/[."]+$/, '');
    // Skip the asymmetric Tarmogoyf forms ("...and its toughness/power is that plus N") handled above.
    if (/\band\s+its\s+(?:power|toughness)\b/i.test(countTarget)) continue;
    const _coLower = countTarget.toLowerCase();
    const _coIsExile = _coLower.includes('exile');
    const _coIsGrave = !_coIsExile && _coLower.includes('graveyard');
    const isGraveyard = _coIsExile || _coIsGrave;
    const _charParams = whichChar === 'toughness' ? { toughnessOnly: true } : { powerOnly: true };
    // "you control" stays in forEachDesc so _computeForEachCount filters by controller.
    _cdaPush(cdaSingleCharMatch.index + cdaSingleCharMatch[0].indexOf('"') + 1, '7a', EFFECT_TYPE.CDA_PT,
      { ..._charParams, userAdjustable: isGraveyard || _isByHandCount(countTarget), isGraveyardCount: _coIsGrave, isExileCount: _coIsExile, forEachDesc: countTarget, compute: null,
        ...(_scBase ? { cdaBaseValue: _scBase } : {}) },
      _cdaSelfCtx,
      `${whichChar === 'toughness' ? 'Toughness' : 'Power'} equal to ${_scBase ? _scBase + ' plus ' : ''}the number of ${countTarget.replace(/"$/, '')}.`);
  }

  // Single-characteristic CDA by a greatest value: "[self]'s power is equal to the greatest mana value among creatures you
  // control" (Towering Gibbon, Daretti, Dodgy Jalopy; Kraven's has an ability word before it), "… among noncreature
  // permanents you control and noncreature cards in your graveyard" (Dragon Man: the greater of the two, as Skanos's X).
  const cdaSingleGreatestRegex = /(?:^|\.|\n)\s*(?:[^.\n—]*—\s*)?(?:this (?:card|creature)'s|its)\s+(power|toughness)\s+(?:is|are)\s+equal\s+to\s+(the\s+greatest\s+(power|toughness|mana\s+value)\s+among\s+([^.]+?))(?:\.|$)/gmi;
  let cdaSingleGreatestMatch;
  while ((cdaSingleGreatestMatch = cdaSingleGreatestRegex.exec(oracle)) !== null) {
    if (_cdaIsQuoted(cdaSingleGreatestMatch.index)) continue;
    const whichChar = cdaSingleGreatestMatch[1].toLowerCase();
    const _charParams = whichChar === 'toughness' ? { toughnessOnly: true } : { powerOnly: true };
    const desc = cdaSingleGreatestMatch[2].trim();
    const stat = cdaSingleGreatestMatch[3].toLowerCase().replace(/\s+/g, ' ');
    const among = cdaSingleGreatestMatch[4].trim();
    const label = `${whichChar === 'toughness' ? 'Toughness' : 'Power'} equal to ${desc}.`;
    if (/\bgraveyards?$/i.test(among)) {
      _cdaPush(cdaSingleGreatestMatch.index, '7a', EFFECT_TYPE.CDA_PT,
        { ..._charParams, userAdjustable: true, isGraveyardCount: true, forEachDesc: desc, compute: null },
        _cdaSelfCtx, label);
    } else if (stat === 'mana value') {
      const youControl = /\s+you\s+control$/i.test(among);
      const filter = among.replace(/\s+you\s+control$/i, '');
      _cdaPush(cdaSingleGreatestMatch.index, '7a', EFFECT_TYPE.CDA_PT,
        { ..._charParams, isGreatestMV: true, greatestMVFilter: filter, greatestMVController: youControl, forEachDesc: filter },
        _cdaSelfCtx, label);
    }
  }

  // "[self]'s power is equal to the greatest number noted for it this turn" (Bell Borca, Spectral Sergeant): the site keeps no
  // record of the numbers noted, so it is typed into the card's value box, as the life paid is for Minion of the Wastes.
  const cdaNotedRegex = /(?:^|\.|\n)\s*(?:this (?:card|creature)'s|its)\s+(power|toughness)\s+(?:is|are)\s+equal\s+to\s+(the\s+(?:greatest|highest)\s+number\s+noted\s+for\s+it(?:\s+this\s+turn)?)(?:\.|$)/gmi;
  let cdaNotedMatch;
  while ((cdaNotedMatch = cdaNotedRegex.exec(oracle)) !== null) {
    if (_cdaIsQuoted(cdaNotedMatch.index)) continue;
    const whichChar = cdaNotedMatch[1].toLowerCase();
    const desc = cdaNotedMatch[2].trim();
    _cdaPush(cdaNotedMatch.index, '7a', EFFECT_TYPE.CDA_PT,
      { ...(whichChar === 'toughness' ? { toughnessOnly: true } : { powerOnly: true }),
        userAdjustable: true, isChosenAmount: true, forEachDesc: desc.replace(/^the\s+/i, ''), compute: null },
      _cdaSelfCtx,
      `${whichChar === 'toughness' ? 'Toughness' : 'Power'} equal to ${desc}.`);
  }

  // "Shapeshifter's power is equal to the last chosen number and its toughness is equal to 7 minus that number" (a CDA, */7-*):
  // the last number is typed into the value box as Bell Borca's is; untyped is 0 (a legal choice).
  const cdaChosenMinusRegex = /(?:^|\.|\n)\s*(?:this (?:card|creature)'s|its)\s+power\s+is\s+equal\s+to\s+the\s+(?:last\s+)?chosen\s+number\s+and\s+its\s+toughness\s+is\s+equal\s+to\s+(\w+)\s+minus\s+that\s+number(?:\.|$)/gmi;
  let cdaChosenMinusMatch;
  while ((cdaChosenMinusMatch = cdaChosenMinusRegex.exec(oracle)) !== null) {
    if (_cdaIsQuoted(cdaChosenMinusMatch.index)) continue;
    const fromRaw = cdaChosenMinusMatch[1].toLowerCase();
    const from = WORD_TO_NUM[fromRaw] !== undefined ? WORD_TO_NUM[fromRaw] : parseInt(fromRaw, 10);
    if (isNaN(from)) continue;
    _cdaPush(cdaChosenMinusMatch.index, '7a', EFFECT_TYPE.CDA_PT,
      { userAdjustable: true, isChosenAmount: true, forEachDesc: 'last chosen number', compute: null, toughnessMinusFrom: from },
      _cdaSelfCtx,
      `Power equal to the last chosen number and toughness equal to ${from} minus that number.`);
  }

  // "As this creature enters, roll a six-sided die twice. Its base power becomes the first result and its base toughness the
  // second" (Vedalken Squirrel-Whacker, Elvish Impersonators): the site rolls nothing, so the two results are typed on the
  // card's row (perm.rollResults, Battlefield.setRollResult). Setting base P/T is layer 7b (CR 613.4b).
  const rollPTRegex = /(?:^|\.|\n)\s*As this (?:card|creature) enters,\s+roll an? (\w+)-sided die twice\.\s*(?:its|this (?:card|creature)'s)\s+base power becomes the first result and (?:its|this (?:card|creature)'s)\s+base toughness becomes the second result(?:\.|$)/gmi;
  let rollPTMatch;
  while ((rollPTMatch = rollPTRegex.exec(oracle)) !== null) {
    if (_cdaIsQuoted(rollPTMatch.index)) continue;
    const sidesRaw = rollPTMatch[1].toLowerCase();
    const sides = WORD_TO_NUM[sidesRaw] !== undefined ? WORD_TO_NUM[sidesRaw] : (parseInt(sidesRaw, 10) || null);
    pushEff('7b', EFFECT_TYPE.SET_PT, { fromRollResults: true, dieSides: sides }, _cdaSelfCtx,
      'Base power and toughness become the two die results.');
  }

  // Known keywords (KEYWORD_LIST, at the top of the file), landwalk ("[land-type]walk") and protection variants.
  const kwSet = KEYWORD_SET;
  const kwPattern = KEYWORD_LIST.join('|');

  // Extracts every keyword from a string like "flying, vigilance, and first strike".
  function parseKeywordList(text) {
    const raw = text.trim().replace(/^(?:,\s*)?(?:and\s+)?/i, '');
    if (!raw) return [];
    const keywords = [];
    // Quoted abilities come out first and are appended at the end.
    const quotedAbilities = [];
    let remaining = raw.replace(/"((?:[^"\\]|\\.)*)"/g, (m, inner) => {
      quotedAbilities.push(inner.trim().replace(/[,.]$/, '').trim());
      return '\x03'; // placeholder
    });

    // Protection phrases come out before splitting (they contain "from", which isn't a keyword).
    // ("Protection from white and protection from blue", "protection from red and flying" are two.)
    remaining = remaining.replace(/protection from (?:(?! and protection from )[^,])+/gi, (m) => {
      const last = m.match(/^(.*) and ([^,]+)$/i), also = last && _keywordItem(last[2]);
      keywords.push(..._splitProtectionAbilities((also ? last[1] : m).toLowerCase()), ...(also ? [also] : []));
      return '\x02';
    });
    // "hexproof from X" likewise: its "from" would confuse the comma/and split.
    remaining = remaining.replace(
      /hexproof\s+from\s+(each\s+of\s+its\s+colors|(?:all|each)\s+\w+|\w+(?:\s+and\s+from\s+\w+)*)/gi,
      (m, qual) => { keywords.push(`Hexproof from ${qual.toLowerCase()}`); return '\x02'; }
    );
    // Split on commas and "and"; a trailing "and" after a comma goes too ("flying, haste, and indestructible"). "Mobilize X, where X is its power" is one.
    for (const part of remaining.replace(/ X, where X is /gi, ' X\x04').split(/,\s*(?:and\s+)?|\s+and\s+/)) {
      const kw = _keywordItem(part.replace(' X\x04', ' X, where X is '));
      if (kw) keywords.push(kw);
    }
    keywords.push(...quotedAbilities); // original case preserved
    return keywords;
  }

  parseZoneKeywords(oracle, permanent, pushEff, pos => _isInActivatedEffect(pos) || _isInTriggeredSentence(pos), _getConditionOfOwnSentence);

  // Keyword abilities: "Creatures you control have trample"; "[filter] get +X/+Y and have [keyword]" (the "and" prefix is
  // stripped); comma-separated keywords: "have flying, vigilance, and first strike".
  const haveAbilityRegex = new RegExp(
    `(?:^|\\.|;)\\s*(.+?)\\s+(?:you (?:control|own)\\s+)?(?:have|has|gain|gains)\\s+(${kwPattern})(?![a-z])`,
    'gmi'
  );
  let haveMatch;
  const haveAbilityParsed = new Set(); // track to avoid duplicates
  while ((haveMatch = haveAbilityRegex.exec(oracle)) !== null) {
    // The `(?:^|\.|;)\s*` anchor can match the "." ending the previous line, `\s*` consuming the newline, so the ability sits on
    // line N+1: the _isInActivatedEffect / _isInTriggeredSentence checks are re-anchored to the content line.
    const _lastNl = haveMatch[0].lastIndexOf('\n');
    const _checkPos = _lastNl >= 0 ? haveMatch.index + _lastNl + 1 : haveMatch.index;
    if (_isInActivatedEffect(_checkPos)) continue;
    if (_isInTriggeredSentence(_checkPos)) continue;
    let filterText = haveMatch[1].trim();
    if (_isAboutZoneCards(filterText)) continue;   // (cards-zone-keywords.js)
    const firstAbility = haveMatch[2].charAt(0).toUpperCase() + haveMatch[2].slice(1);
    // "... as though it didn't have defender" / "... doesn't have flying": a negated "have" is a rules permission, not a grant
    // (the filter ends with the negation word). (Pride of Hull Clade.)
    // Nor is "can't have or gain flying" (the Archetypes), which the loss parser reads.
    if (/(?:n['’]t(?:\s+have\s+or)?|\bnot)$/i.test(filterText)) continue;
    // (Rune cycle) 'it has "Equipped creature has flying."': the subject runs from outside the quote into the granted ability.
    if (/\b(?:has|have|gains?)\s+"[^"]*$/i.test(filterText)) continue;
    // The regex matched across sentence boundaries (filter contains "."): only the last sentence is the filter ("Put a +1/+1
    // counter on target creature you control. It" → "It"). _haveCrossed: a spell's match began in an earlier sentence and the
    // subject names its own target ("Target player investigates. Target creature gets +1/+0 and gains flying" - Panther
    // Pounce), so the effect is placed at the subject's sentence (haveStart).
    let _haveCrossed = false;
    if (filterText.includes('.')) {
      const segments = filterText.split(/\.\s*/);
      // A sentence ending inside a quoted ability leaves the closing quote on the next segment.
      filterText = segments[segments.length - 1].replace(/^["\u201d\s]+/, '').trim();
      // (Or the subject is a pronoun for a target of the sentence before: "Put a +1/+1 counter on target creature you control.
      // It gains indestructible …" - Origin of Metalbending's second mode. Placed where the match began, a line earlier, the
      // pronoun took the words of the target before that line, and in a modal spell that is another mode's.)
      // (Of a fired ability, only a second target: "Another target creature gains flying", Phyrexian Splicer.)
      _haveCrossed = !!permanent.abilitySourceId && /^another target\b/i.test(filterText) || !!permanent.isSpell && (/\btarget\b/i.test(filterText) || /^(?:it|they|that (?:creature|permanent|land|artifact|enchantment)|those (?:creatures|permanents))$/i.test(filterText));
      // "Choose a creature you control. It gains indestructible": the split leaves "It" as the last segment; resolve it to a
      // targeted effect on the chosen type. "Create a token that's a copy of target creature you control. It gains haste"
      // (Cabaretti Confluence's first mode): "it" is the token, which its own card carries.
      if (/^it$/i.test(filterText) && segments.length >= 2 && /\bcreates?\b[^.]*\btokens?\b/i.test(segments[segments.length - 2])) continue;
      if (/^it$/i.test(filterText) && segments.length >= 2) {
        const prevSentence = segments[segments.length - 2].trim();
        const chooseItMatch = prevSentence.match(/^(?:choose\s+(?:a|an|one)|target)\s+([\w][\w\s]*?)(?:\s+you\s+(?:control|own))?$/i);
        if (chooseItMatch) filterText = 'target ' + chooseItMatch[1].trim();
      }
      if (!filterText) continue;
    }
    // "This creature becomes a Human Detective with base power and toughness 4/4 and gains vigilance" (Tenth District Hero):
    // the subject is what stands before "becomes".
    const _becomesAnd = stripDurationPrefix(filterText).match(/^(this (?:card|creature|permanent|land|artifact|enchantment)|(?:up to \w+ |another )?target [^,.]+?|each [^,.]+?)\s+becomes?\s+[^"]*\band$/i);
    if (_becomesAnd) filterText = _becomesAnd[1];
    // "This card becomes a Construct with base power and toughness 6/6 and creatures you control gain trample" (Optimus Prime,
    // Inspiring Leader): a new subject after the last "and" is the one that gains, not the card that becomes.
    const _becomesAndNew = stripDurationPrefix(filterText).match(/^(?:this (?:card|creature|permanent|land|artifact|enchantment)|(?:up to \w+ |another )?target [^,.]+?)\s+becomes?\s+[^"]*\band\s+([^"]+)$/i);
    if (_becomesAndNew && !/^(?:it|they|this|that|those|its|their|gains?|has|have)\b/i.test(_becomesAndNew[1])
        && filterReferencesPermanents(_becomesAndNew[1])) filterText = _becomesAndNew[1].trim();
    // "She loses all abilities and gains haste" (Hellcat, Undying Vigilante): the subject is what stands before "loses"; the
    // loss is loseAllAbilitiesRegex's, and _finalizeEffects puts it before the grant. So with a named loss: "This creature loses
    // hexproof and gains first strike and deathtouch" (Xathrid Slyblade) grants to this creature.
    const _losesAnd = stripDurationPrefix(filterText).match(/^(this (?:card|creature|permanent|land|artifact|enchantment)|(?:up to \w+ |another )?target [^,.]+?)\s+loses? (?:all abilities|[^",.]+?),? and$/i);
    if (_losesAnd) filterText = _losesAnd[1];
    // "Untap it and target permanent gains haste" (Dominus of Fealty, its "it" already resolved): an instruction joined by "and" is not the subject.
    const _instructionAnd = filterText.match(/^(?:untap|tap|goad|suspect|put\s+[^,.]*?\bcounters?\s+on)\s+[^,.]*?\s+and\s+((?:another\s+)?target\s+[^,.]+|this\s+[\w-]+)$/i);
    if (_instructionAnd) filterText = _instructionAnd[1];
    // "Create a token that's a copy of …, except … it has flying and haste" and "That token gains haste": the token's own card carries them.
    if (/\bcreates?\b/i.test(filterText) || /^(?:that|the|those)\s+tokens?$/i.test(filterText)) continue;
    // Skip if this match overlaps an addType match (already handled with "and has" parsing), measured from the sentence the
    // subject was cut down to above (the lazy capture starts at the line start: "That land becomes a 0/0 Elemental creature in
    // addition to its other types. It gains haste …" - Rootwise Survivor). A copy clause still hides the rest of its line
    // ("Create a token that's a copy of …. It gains haste" - Tempestra, Dame of Games - is about the token).
    const _haveLastStop = haveMatch[1].search(/\.\s+(?!.*\.\s)/s);
    const haveStart = _haveLastStop >= 0 ? haveMatch.index + haveMatch[0].indexOf(haveMatch[1]) + _haveLastStop : haveMatch.index;
    const haveEnd = haveMatch.index + haveMatch[0].length;
    // (Not a later sentence that names its own subjects: "…become a copy of another target creature you control …. If you do,
    // this card and target creature you control each get +2/+0 and gain haste" - Gogo, Mysterious Mime.)
    const _haveOwnSubject = /^this\s+[\w-]+\s+and\s+(?:another\s+|up to \w+\s+(?:other\s+)?)?target\b/i.test(filterText);
    const _haveOwnStart = haveMatch.index + haveMatch[0].indexOf(haveMatch[1]) + Math.max(_haveLastStop, 0);
    if (addTypeMatchRanges.some(r => (_haveOwnSubject ? _haveOwnStart : copyClauseSpans.includes(r) ? (/^[.;]\s*\n/.test(haveMatch[0]) ? _checkPos : haveMatch.index) : haveStart) < r.end && haveEnd > r.start)) continue;
    // Skip only singular targeted enchanted/equipped patterns ("enchanted creature"), not plural/global ones ("Equipped creatures you control")
    if (/^(?:enchanted|equipped)\s+(?:non\w+\s+)?(?:creature|permanent|land|artifact|enchantment|planeswalker|battle|vehicle)$/i.test(filterText.trim())) continue;
    // Skip compound enchantment clauses (handled by enchant transform parser Fix 17)
    if (/(?:enchanted|equipped)\s+\w+\s+has\s+base\s+power|loses\s+all/i.test(filterText)) continue;
    // Skip an "It has [keyword]" continuation of an enchanted/equipped sentence (handled by enchant-transform)
    if (/^it$/i.test(filterText.trim())) {
      const textBefore = oracle.substring(0, haveMatch.index);
      if (/(?:enchanted|equipped)\s+(?:non\w+\s+)?(?:creature|permanent|land|artifact|enchantment|planeswalker|battle|vehicle)\b/i.test(textBefore)) continue;
      // "Choose a [type] [restriction]. It gains [keyword]" (Spree / modal modes): resolve "It" to the chosen type.
      const lastSentence = textBefore.split(/[.\n]/).map(s => s.trim()).filter(Boolean).pop() || '';
      // "II — Create a 3/3 green Dinosaur creature token with trample. It gains haste" (Welcome to . . .): on a permanent's own
      // line "it" is the token just made, not the permanent. (The lazy capture may hold that sentence itself, or the text
      // before the match may.) So in a spell or fired ability: "This enchantment deals 1 damage to target creature. Create a
      // 1/1 green Splinter creature token. It has flying …" (Splintering Wind) gave the target the token's abilities.
      if (/\bcreates?\b[^.]*\btokens?\b[^.]*\.\s+it$/i.test(haveMatch[1].trim()) ||
          /\bcreates?\b[^.\n]*\btokens?\b[^.\n]*\.\s*$/i.test(textBefore)) continue;
      const chooseItMatch = lastSentence.match(/^(?:choose\s+(?:a|an|one)|target)\s+([\w][\w\s]*?)(?:\s+you\s+(?:control|own))?$/i);
      if (chooseItMatch) filterText = 'target ' + chooseItMatch[1].trim();
    }
    // Strip a "... and" suffix ("Other Merfolk get +1/+1 and"); a compound "A gets +X/+Y and B have/has [keyword]" keeps B
    // (Angelic Field Marshal: "this card gets +2/+2 and creatures" → "creatures"); a leading "Until end of turn, " bleeds in
    // from compound activated-ability text ("Until end of turn, this creature has base P/T 5/3, gains trample").
    filterText = stripDurationPrefix(filterText);
    // Strip trailing "has/have base power and toughness X/Y[,] [and]" clause
    filterText = filterText.replace(/\s+(?:has|have)\s+base\s+power\s+and\s+toughness\s+\d+\/\d+\s*,?(?:\s+and)?\s*$/i, '');
    // Strip trailing "gains [keyword(s)], and" remainder after the P/T clause
    filterText = filterText.replace(/\s+gains?\s+[^,]+,\s+and\s*$/i, '');
    const _ptAndFilter = filterText.match(/^.+?\s+get[s]?\s+[+-]?\d+\/[+-]?\d+\s+and\s+(.+)$/i);
    if (_ptAndFilter) filterText = _ptAndFilter[1].trim();
    filterText = filterText.replace(/\s+and\s*$/i, '').replace(/\s+get[s]?\s+[+-]?\d+\/[+-]?\d+.*$/i, '').trim();
    if (!filterText) continue;
    // Spell path: "instant/sorcery/spell[s] you cast have [keyword]" → spell-targeting effect
    if (!filterReferencesPermanents(filterText) && filterReferencesSpells(filterText)) {
      // "you cast" is often consumed by the regex group; restore it for the appliesTo builder
      const spellFilterText = _youStrippedAfterSubject(haveMatch, 'cast|control|own') && !/\byou (?:cast|control)\b/i.test(filterText)
        ? filterText + ' you cast' : filterText;
      const spellApplies = buildSpellAppliesToFromText(spellFilterText);
      const matchEnd2 = haveMatch.index + haveMatch[0].length;
      const restOfSentence2 = oracle.substring(matchEnd2);
      let sentenceEnd2 = restOfSentence2.search(/[.\n;]/);
      const remainingText2 = restOfSentence2.substring(0, sentenceEnd2 === -1 ? undefined : sentenceEnd2);
      const allKeywords2 = [firstAbility, ...parseKeywordList(remainingText2.replace(/^\s*,?\s*/, ''))]
        .filter((v, i, a) => a.findIndex(x => x.toLowerCase() === v.toLowerCase()) === i);
      for (const ability of allKeywords2) {
        if (haveAbilityParsed.has(`spell|${spellFilterText}|${ability}`.toLowerCase())) continue;
        haveAbilityParsed.add(`spell|${spellFilterText}|${ability}`.toLowerCase());
        pushEff('6', EFFECT_TYPE.ADD_ABILITY, { ability },
          { appliesTo: spellApplies.fn, scope: 'global', selfTarget: false, affectsSelf: false },
          `${spellFilterText} have ${ability}. ${spellApplies.desc}`,
          { appliesToSpells: true, appliesToPermanents: false, _oraclePos: haveMatch.index });
      }
      continue;
    }
    // Skip if filterText doesn't reference permanents (and not spells — handled above)
    if (!filterReferencesPermanents(filterText)) continue;
    // Multiplayer: restore "you control" stripped by the optional regex group. Not the "you control" of a count ("target creature
    // gets +1/+1 for each creature you control and gains reach" - Get a Leg Up), nor one in an earlier sentence ("you may tap
    // two untapped creatures you control. When you do, target creature that player controls gets +2/+2 …" - Kitt Kanto).
    const _haveMatchNoCount = haveMatch[0].split(/\.\s+/).pop().replace(/\bfor each\b.*?(?=\s+and\s+(?:have|has|gains?)\b)/i, '');
    if (/\byou (?:control|own)\b/i.test(_haveMatchNoCount) && !/\byou (?:control|own)\b/i.test(filterText)) filterText += _yoursAsSaid(_haveMatchNoCount);
    // "Then each creature you control with power less than or equal to that land's power gains …"
    // (Earthshape): measured against what the spell picked, on the spell's snapshot.
    const _havePick = (permanent.isSpell || permanent.isManualEffect) ? _pickComparedSubject(filterText, permanent, haveMatch.index) : null;
    const { fn, desc, isSelf, isTargeted, needsTargetSelection: _haveNTS, maxTargets: _haveMaxT, isTargetPlayerControl: _haveTPC, isChosenPlayer: _haveCP } = _havePick || buildAppliesToFromText(filterText);
    const _haveBuildResult = { isSpellTarget: !!_haveNTS, maxTargets: _haveMaxT || 1, isTargetPlayerControl: !!_haveTPC, isChosenPlayer: !!_haveCP };
    const _haveNeedsTarget = isTargeted;
    const selfAffect = isSelf ? true : detectSelfAffect(filterText);
    // "This card and target creature you control each get +2/+0 and gain haste" (Gogo, Mysterious Mime), "this creature and up to
    // one other target creature you control both gain first strike" (Ballroom Brawlers): two recipients, as in the boost
    // parser, the source and a chosen target with its own picker. One combined filter would match every permanent.
    let _haveRecipients = [{ isSelf, needsTarget: _haveNeedsTarget, fn, selfAffect, build: _haveBuildResult, desc }];
    const _haveConj = filterText.match(/^(this\s+[\w-]+)\s+and\s+((?:another\s+|up to \w+\s+(?:other\s+)?)?target\s+.+?)(?:\s+(?:each|both))?$/i);
    if (_haveConj) {
      const _hcSelf = buildAppliesToFromText(_haveConj[1]);
      const _hcTarget = buildAppliesToFromText(_haveConj[2]);
      if (_hcSelf.isSelf && _hcTarget.needsTargetSelection && _hcTarget.fn) {
        _haveRecipients = [
          { isSelf: true, needsTarget: false, fn: _hcSelf.fn, selfAffect: true,
            build: { isSpellTarget: false, maxTargets: 1 }, desc: _hcSelf.desc, sourceHalf: true },
          { isSelf: false, needsTarget: true, fn: _hcTarget.fn, selfAffect: false,
            build: { isSpellTarget: true, maxTargets: _hcTarget.maxTargets || 1, isTargetPlayerControl: !!_hcTarget.isTargetPlayerControl },
            desc: _hcTarget.desc },
        ];
      }
    }

    // Collect ALL keywords from this sentence (including comma-separated ones), from after "have/has/gain/gains" to its end
    const matchEnd = haveMatch.index + haveMatch[0].length;
    const restOfSentence = oracle.substring(matchEnd);
    // Find sentence end outside quoted strings (skip .;\ inside "..." to preserve quoted abilities)
    let sentenceEnd = -1;
    { let inQ = false;
      for (let _i = 0; _i < restOfSentence.length; _i++) {
        const ch = restOfSentence[_i];
        if (ch === '"') { inQ = !inQ; continue; }
        if (!inQ && (ch === '.' || ch === ';' || ch === '\n')) { sentenceEnd = _i; break; }
      }
    }
    const remainingText = restOfSentence.substring(0, sentenceEnd === -1 ? undefined : sentenceEnd);
    // Strip duration clauses before parsing keywords ("until end of turn" would stick to the last keyword). The list ends at the
    // duration even when the sentence goes on: "gain first strike and trample until end of turn and can't be blocked by creature
    // tokens this turn" (Legion Loyalist), "gain intimidate and haste until end of turn, where 2 is your devotion to black"
    // (Mogis's Marauder, fired). (Not a duration inside a quoted ability being granted.)
    const _haveDurRe = /\s+until\s+(?:end of turn|your next turn|the end of your next turn)(?=$|,?\s)/i;
    const _haveDur = remainingText.match(_haveDurRe);
    const _haveDurOutsideQuote = _haveDur && (remainingText.slice(0, _haveDur.index).split('"').length - 1) % 2 === 0;
    const _haveEOTSuffix = _haveDurOutsideQuote ? ' until end of turn' : '';
    const remainingForKw = _haveDurOutsideQuote ? remainingText.slice(0, _haveDur.index) : remainingText;
    // A parameterized first ability ("ward {2}", "toxic 1") takes its cost
    let firstAbilityFull = firstAbility;
    // ("bushido X, where X is the number of attacking creatures", Fumiko the Lowblood: the number goes with it.)
    if (!/^hexproof$/i.test(haveMatch[2])) firstAbilityFull = firstAbility + _keywordAmount(remainingForKw);
    // "hexproof from [qualifier]" extends the keyword with the colour/quality ("gains hexproof from blue" → "Hexproof from blue").
    if (/^hexproof$/i.test(haveMatch[2])) {
      const hexFromQual = remainingText.match(/^\s+from\s+(each\s+of\s+its\s+colors|(?:all|each)\s+\w+|\w+(?:\s+and\s+from\s+\w+)*)/i);
      if (hexFromQual) firstAbilityFull = `Hexproof from ${hexFromQual[1].trim()}`;
    }

    // Parse all keywords: first ability + any comma-separated ones after it
    const allKeywords = [firstAbilityFull];
    if (remainingForKw.trim()) {
      const extraKws = parseKeywordList(remainingForKw);
      for (const kw of extraKws) {
        if (!allKeywords.some(k => k.toLowerCase() === kw.toLowerCase())) allKeywords.push(kw);
      }
    }

    for (const ability of allKeywords) {
      // A modal spell's dedup key includes the match line position, so identical modes (Cure and Cura both granting hexproof) each
      // produce effects. A spell that says the same thing on two lines says it about two objects ("That creature gains haste." for
      // each of Cauldron Dance's two creatures), and so does one that says it twice on a line about a target ("Up to one other
      // target creature gains vigilance." for the second and third creatures of Arm the Cathars).
      const linePos = _isModalSpell ? `@${haveMatch.index}`
        : permanent.isSpell ? `@line${oracle.slice(0, haveMatch.index + haveMatch[0].length).split('\n').length}`
          + (/\btarget\b/i.test(filterText) ? `@${haveMatch.index}` : '') : '';
      // The two branches of an "… instead" rider may grant the same keyword ("gains first strike … If that creature is equipped,
      // it gains first strike and vigilance … instead" - Éowyn, Lady of Rohan): each branch line carries its own condition.
      const _haveLine = oracle.slice(0, _getMatchContentPos(haveMatch.index)).split('\n').length - 1;
      // (So may two lines of a permanent, each under its own condition: vigilance for two Auras, and for three, of Timber Paladin.)
      const branchPos = _branchInfo && _haveLine >= _branchInfo.baseLineCount || _lineConditionMap.has(_haveLine) ? `@branch${_haveLine}` : '';
      const key = `${filterText}|${ability}${linePos}${branchPos}`.toLowerCase();
      if (haveAbilityParsed.has(key)) continue;
      haveAbilityParsed.add(key);
      const haveCond = _getConditionForPos(haveMatch.index);
      for (const rcpt of _haveRecipients) {
        const _haveTargeted = rcpt.isSelf || rcpt.needsTarget;
        const eff = pushEff('6', EFFECT_TYPE.ADD_ABILITY, { ability },
          { appliesTo: _haveTargeted ? null : rcpt.fn,
            scope: _haveTargeted ? 'targeted' : 'global',
            selfTarget: !!rcpt.isSelf, affectsSelf: rcpt.selfAffect },
          `${filterText.charAt(0).toUpperCase() + filterText.slice(1)} ${/^each\b/i.test(filterText) ? 'has' : 'have'} ${ability}. ${rcpt.desc}`,
          { _oraclePos: _haveCrossed ? haveStart : haveMatch.index });
        if (haveCond) eff.asLongAsCondition = haveCond;
        _applyTargetInfo(eff, rcpt.build, rcpt.fn);
        // The source's half keeps to the source when the other half's target is chosen.
        if (rcpt.sourceHalf) eff._sourceHalf = true;
        if (_havePick && !_haveTargeted) eff._judgedOnSnapshot = true;
      }
    }
  }

  // "This Saga/card/enchantment gains '[quoted ability]'" (Urza's Saga and similar): a chapter that grants the card itself a
  // static activated ability is a layer-6 ADD_ABILITY gated by that chapter's lore counter condition.
  const sagaGainsQuotedRegex = /\bthis\s+(?:saga|card|enchantment|permanent)\s+gains?\s+"([^"]+)"/gmi;
  let sagaGainsMatch;
  while ((sagaGainsMatch = sagaGainsQuotedRegex.exec(oracle)) !== null) {
    if (_isInActivatedEffect(sagaGainsMatch.index)) continue;
    // Not a quoted ability granted inside a triggered ability's resolution (Princess Yue's "When she dies, … She gains
    // "{T}: Add {C}."") as a static Layer-6 grant: it only happens when the trigger resolves.
    if (_isInTriggeredSentence(sagaGainsMatch.index)) continue;
    const quotedAbility = sagaGainsMatch[1].trim();
    const sagaGainsCond = _getConditionForPos(sagaGainsMatch.index);
    const isSagaSubtype = permanent.printedSubtypes && permanent.printedSubtypes.includes('Saga');
    const sagaGainsEff = pushEff('6', EFFECT_TYPE.ADD_ABILITY, { ability: quotedAbility },
      { appliesTo: null, scope: 'targeted', selfTarget: true, affectsSelf: true },
      `This ${isSagaSubtype ? 'Saga' : 'card'} gains "${quotedAbility}".`);
    if (sagaGainsCond) sagaGainsEff.asLongAsCondition = sagaGainsCond;
  }

  // Catch-all for "[X]walk" abilities not in the keyword list (handles text-changed landwalk).
  const walkAbilityRegex = /(?:^|\.|;)\s*(.+?)\s+(you (?:control|own)\s+)?(?:have|has|gain|gains)\s+((?:snow\s+|nonbasic\s+)?\w+walk)\b(?!\s+of the chosen type)/gmi;
  let walkMatch;
  while ((walkMatch = walkAbilityRegex.exec(oracle)) !== null) {
    // The effect of an activated ability ("{5}: … gains landwalk of the chosen type …" - Giant Slug) waits for it to be fired.
    if (_isInActivatedEffect(_getMatchContentPos(walkMatch.index))) continue;
    let filterText = walkMatch[1].trim();
    // "Target creature you control gains …": whose creature it is limits the target.
    if (walkMatch[2] && /\btarget\b/i.test(filterText)) filterText += ' ' + walkMatch[2].trim();
    const ability = walkMatch[3].charAt(0).toUpperCase() + walkMatch[3].slice(1);
    // Fix: cross-sentence filter cleanup
    if (filterText.includes('.')) {
      const segments = filterText.split(/\.\s*/);
      filterText = segments[segments.length - 1].trim();
      if (!filterText) continue;
    }
    if (/^(?:enchanted|equipped)\s+(?:non\w+\s+)?(?:creature|permanent|land|artifact|enchantment|planeswalker|battle|vehicle)$/i.test(filterText.trim())) continue;
    filterText = filterText.replace(/\s+and\s*$/i, '').replace(/\s+get[s]?\s+[+-]?\d+\/[+-]?\d+.*$/i, '').trim();
    if (!filterText) continue;
    if (effects.some(e => e.layer === '6' && e.params.ability === ability && e.sourceId === permanent.id)) continue;
    // Skip if filterText doesn't reference permanents
    if (!filterReferencesPermanents(filterText)) continue;
    const walkApplies = buildAppliesToFromText(filterText);
    const { fn, desc, isSelf, isTargeted } = walkApplies;
    const selfAffect = isSelf ? true : detectSelfAffect(filterText);
    const walkCond = _getConditionForPos(walkMatch.index);
    const walkEff = pushEff('6', EFFECT_TYPE.ADD_ABILITY, { ability },
      { isSelf, isTargeted, fn, selfAffect },
      `${filterText} have ${ability}. ${desc}`);
    _applyTargetInfo(walkEff, walkApplies, fn);
    if (walkCond) walkEff.asLongAsCondition = walkCond;
  }

  // Full-text abilities: 'Creatures you control have "Whenever this creature..."' (the regex allows apostrophes inside the quote)
  const fullTextAbilityRegex = /(?:^|[.;])\s*(.+?)\s+(?:you (?:control|own)\s+)?(?:have|has|gain|gains)\s+"((?:[^"\\]|\\.)*)"/gmi;

  // Protection granting: "[filter] get/gain/has/have protection from [X]", also after comma phrases ("get +1/+1, have protection from [X]").
  // Compound protection is split: "protection from black and from red" -> two separate abilities.
  function _splitProtectionAbilities(protText) {
    protText = protText.replace(/\s+until (?:end of turn|your next turn)$/i, '');
    // "protection from black and from red" -> ["Protection from black", "Protection from red"]; "…red, from blue, and from green" -> 3;
    // "protection from all colors" / "each color" -> one (no split)
    const lower = protText.toLowerCase();
    // Split on ", from " and " and from "
    const parts = lower.replace(/^protection from\s+/i, '').split(/,?\s+and\s+from\s+|,\s+from\s+/);
    if (parts.length > 1) return parts.map(p => 'Protection from ' + p.trim());
    // Also handle "protection from black, blue, and red" (comma-separated colors)
    const colorNames = ['white', 'blue', 'black', 'red', 'green'];
    const colorList = lower.replace(/^protection from\s+/i, '');
    const colorParts = colorList.split(/,\s*(?:and\s+)?|\s+and\s+/).map(s => s.trim()).filter(Boolean);
    if (colorParts.length > 1 && colorParts.every(p => colorNames.includes(p))) return colorParts.map(c => 'Protection from ' + c);
    return [protText.charAt(0).toUpperCase() + protText.slice(1)];
  }

  const protectionRegex = /(?:^|[.;,])\s*(.+?)\s+(?:you (?:control|own)\s+)?(?:get[s]?|gain[s]?|ha(?:s|ve))\s+(protection from [^.,;]+(?:\s+and from [^.,;]+)*)/gmi;
  let protMatch;
  const protParsed = new Set();
  while ((protMatch = protectionRegex.exec(oracle)) !== null) {
    let filterText = protMatch[1].trim();
    const rawAbility = protMatch[2].trim();
    // The effect of an activated or triggered ability ("{R}: Target Goblin gains protection from white until end of turn.") is
    // parsed when the ability is fired. Checked at the protection phrase itself, so the cost and its ":" are always in the
    // line prefix whichever anchor the match started from.
    const _protPos = protMatch.index + protMatch[0].length - protMatch[2].length;
    if (_isInActivatedEffect(_protPos) || _isInTriggeredSentence(_protPos)) continue;
    // Same for a granted ability's own text ('this creature has "When this creature enters, creatures you control gain protection from black …"').
    const _protLinePrefix = oracle.substring(oracle.lastIndexOf('\n', _protPos - 1) + 1, _protPos);
    if ((_protLinePrefix.match(/"/g) || []).length % 2 === 1) continue;
    // Imprint: "protection from each of the exiled card's card types" is the IMPRINT_PROTECTION_FROM_TYPES branch below (not a
    // literal-string ADD_ABILITY).
    if (/each\s+of\s+the\s+(?:exiled|imprinted)\s+card['’]?s?\s+card\s+types?/i.test(rawAbility)) continue;
    // (The branch below. But "other creatures that share a creature type with enchanted creature" are a group: Crown of Awe.)
    if (/\benchanted\b/i.test(filterText) && !/\bother creatures? that shares? [^.]*$/i.test(filterText)) continue;
    // Compound "A gets +X/+Y and B have/has protection": B is the real filter.
    const _protPtAndFilter = filterText.match(/^.+?\s+get[s]?\s+[+-]?\d+\/[+-]?\d+\s+and\s+(.+)$/i);
    if (_protPtAndFilter) filterText = _protPtAndFilter[1].trim();
    // Clean filter of preceding clauses
    filterText = filterText.replace(/\s+and\s*$/i, '').replace(/\s+get[s]?\s+[+-]?\d+\/[+-]?\d+.*$/i, '').trim();
    // The subject is the last sentence of the capture: "… each player votes for blue, black, red, or green. This creature"
    // (Council Guardian). A pronoun there stands for the target an earlier sentence named: "Put a +1/+1 counter on target
    // creature you control. It" (Feat of Resistance).
    const _protSentences = filterText.split(/\.\s+/);
    if (_protSentences.length > 1) {
      const _protSubject = _protSentences.pop().replace(/^(?:then|if you do),?\s+/i, '').trim();
      const _protAnte = /^(?:it|that (?:creature|permanent))$/i.test(_protSubject)
        ? _protSentences.join('. ').match(/\b((?:another |up to \w+ )?target\s+[^.,]+?)(?=\s+(?:and|until)\b|[.,]|$)/i) : null;
      filterText = _protAnte ? _protAnte[1] : _protSubject;
    }
    // ("Until your next turn, you and planeswalkers you control gain …": the duration is no part of the subject.)
    filterText = stripDurationPrefix(filterText);
    if (!filterText) continue;
    // "You and creatures you control" → "creatures you control" (player protection isn't modeled)
    if (/^you\s+and\s+/i.test(filterText) && /\byou (?:control|own)\b/i.test(protMatch[0])) filterText = filterText.replace(/^you\s+and\s+/i, '') + _yoursAsSaid(protMatch[0]);
    // The regex takes "you control" out of the subject ("Target creature you control gains protection from …" - Mother of
    // Runes); put it back so the filter keeps the controller.
    const _protAfterSubject = protMatch[0].slice(protMatch[0].indexOf(protMatch[1]) + protMatch[1].length);
    if (/^\s+you (?:control|own)\s/i.test(_protAfterSubject) && protMatch[1].trim().endsWith(filterText)
        && !/\byou (?:control|own)\b/i.test(filterText)) filterText += _yoursAsSaid(_protAfterSubject);
    if (!filterReferencesPermanents(filterText)) continue;
    const splitAbilities = _splitProtectionAbilities(rawAbility);
    const { fn, desc, isSelf, isTargeted: _protBuiltTargeted, maxTargets: _protMaxTargets } = buildAppliesToFromText(filterText);
    // "X target creatures" (Prismatic Boon) names targets the filter builder has no count for.
    const isTargeted = _protBuiltTargeted || (!isSelf && /^(?:\w+\s+)?target\s/i.test(filterText));
    const selfAffect = isSelf ? true : detectSelfAffect(filterText);
    const protCond = _getConditionForPos(protMatch.index);
    for (const abilityCapitalized of splitAbilities) {
      const key = `${filterText}|${abilityCapitalized}`.toLowerCase();
      if (protParsed.has(key)) continue;
      protParsed.add(key);
      const protEff = pushEff('6', EFFECT_TYPE.ADD_ABILITY, { ability: abilityCapitalized },
        { isSelf, isTargeted, fn, selfAffect },
        `${filterText} have ${abilityCapitalized}. ${desc}`);
      // A "target X" wording gets a target restriction (the picker filters by type; _pinAbilityEffectsToSource won't auto-target the source).
      if (isTargeted && !isSelf) protEff.targetRestriction = fn;
      // "X target creatures gain protection from the chosen color" (Prismatic Boon): a picker of that many targets, as _applyTargetInfo gives other
      // grants.
      if (isTargeted && !isSelf && _protMaxTargets > 1) { protEff.maxTargets = _protMaxTargets; protEff.targetIds = []; }
      // "you control" → restrict picker to permanents controlled by the source's controller.
      if (isTargeted && /\byou\s+control\b/i.test(filterText)) protEff.youControlRequired = true;
      if (protCond) protEff.asLongAsCondition = protCond;
    }
  }

  // Enchanted/equipped creature protection: "enchanted creature has/gains [flying, lifelink, and] protection from [X]"
  const enchantProtRegex = /(?:enchanted|equipped)\s+(?:(?:non\w+\s+)?(?:creature|permanent|land|artifact|enchantment|planeswalker|battle|vehicle))\s+(?:has|gains?)\s+((?:[a-z][a-z ]*,? (?:and )?)*?)(protection from [^.,;]+(?:\s+and from [^.,;]+)*)/gmi;
  let enchantProtMatch;
  while ((enchantProtMatch = enchantProtRegex.exec(oracle)) !== null) {
    // (Keywords may stand before it: "has flying, lifelink, and protection from Vampires", Katilda's Rising Dawn.)
    if (!enchantProtMatch[1].split(/,\s*(?:and\s+)?|\s+and\s+/).map(x => x.trim().toLowerCase()).filter(Boolean).every(x => KEYWORD_LIST.includes(x))) continue;
    const rawAbility = enchantProtMatch[2].trim().replace(/\s+until (?:end of turn|your next turn)$/i, '');
    const splitAbilities = _splitProtectionAbilities(rawAbility);
    const enchantProtCond = _getConditionForPos(enchantProtMatch.index);
    for (const abilityCapitalized of splitAbilities) {
      if (effects.some(e => e.layer === '6' && e.params.ability === abilityCapitalized && e.sourceId === permanent.id)) continue;
      const epEff = pushEff('6', EFFECT_TYPE.ADD_ABILITY, { ability: abilityCapitalized },
        { appliesTo: null, scope: 'targeted' },
        `Enchanted/equipped creature has ${abilityCapitalized}.`);
      if (enchantProtCond) epEff.asLongAsCondition = enchantProtCond;
    }
  }
  let ftMatch;
  while ((ftMatch = fullTextAbilityRegex.exec(oracle)) !== null) {
    // Skip if this match overlaps an addType "and has/have" range already consumed (measured, as in haveAbilityRegex, from the
    // sentence the subject is cut down to: 'Target attacking Vampire … becomes a Demon in addition to its other types. It
    // gains "…"' - Clavileño, First of the Blessed - is not inside the first sentence's match).
    const _ftLastStop = ftMatch[1].search(/\.\s+(?!.*\.\s)/s);
    const _ftStart = _ftLastStop >= 0 ? ftMatch.index + ftMatch[0].indexOf(ftMatch[1]) + _ftLastStop : ftMatch.index;
    const _ftEnd = ftMatch.index + ftMatch[0].length;
    if (addTypeMatchRanges.some(r => (copyClauseSpans.includes(r) ? ftMatch.index : _ftStart) < r.end && _ftEnd > r.start)) continue;
    let filterText = _lastSentenceTargetSubject(ftMatch[1].trim());
    // 'It's goaded for the rest of the game and it gains "…"' (Jon Irenicus, Shattered One): a goaded / suspected clause joined by "and" is not the
    // subject.
    const _ftTraitAnd = filterText.split(/\.\s+/).pop().match(/^[^,.]+?\s+(?:is|are|becomes?)\s+(?:goaded|suspected)\b[^,.]*?\s+and\s+(it|they|that \w+|(?:another\s+)?target\s+[^,.]+)$/i);
    if (_ftTraitAnd) filterText = _ftTraitAnd[1];
    // "…. This creature gains "…"" in a fired ability (Tenth District Hero): the source alone.
    if ((permanent.isTriggeredAbility || permanent.isActivatedAbility) && /\.\s/.test(filterText)) {
      const _ftSelf = filterText.split(/\.\s+/).pop().trim();
      if (/^this (?:card|creature|permanent|land|artifact|enchantment)$/i.test(_ftSelf)) filterText = _ftSelf;
    }
    // "Add {R} for each attacking creature you control. Attacking creatures you control gain "…"" (Dragonrage): a spell's sentence
    // about a kind of permanent you control, after sentences naming nothing it could be about, is its own subject.
    if (permanent.isSpell && /\.\s/.test(filterText) && /\byou control\s+(?:have|gain)\s+"/i.test(ftMatch[0])) {
      const _ftLast = filterText.split(/\.\s+/).pop().trim();
      const _ftEarlier = filterText.slice(0, filterText.length - _ftLast.length);
      if (/^(?:(?:attacking|blocking|other|tapped|untapped)\s+)*[\w-]+$/i.test(_ftLast) && filterReferencesPermanents(_ftLast) &&
          !/\b(?:target|creates?|tokens?|cards?|choose)\b/i.test(_ftEarlier)) filterText = _ftLast;
    }
    // 'This card becomes a Human Faerie Detective and gains "…"' (Kellan, Planar Trailblazer,
    // fired): the subject is what stands before "becomes", as in haveAbilityRegex.
    {
      // (Also a group: 'each creature you control becomes a black Shade and gains "…"' — Shade's Breath.)
      const _ftBecomesAnd = stripDurationPrefix(filterText).match(/^(this (?:card|creature|permanent|land|artifact|enchantment)|(?:up to \w+ |another )?target [^,.]+?|(?:each|all) [^,.]+?)\s+becomes?\s+[^"]*\band$/i);
      if (_ftBecomesAnd) filterText = _ftBecomesAnd[1];
      // 'Untap this card. Until your next turn, this card becomes a land and gains "…"' (Hydro-Man, Fluid Felon, fired): the source, after a
      // sentence and a duration.
      else if ((permanent.isTriggeredAbility || permanent.isActivatedAbility) && /\.\s/.test(filterText)) {
        const _ftLastBecomes = stripDurationPrefix(filterText.split(/\.\s+/).pop().trim())
          .match(/^(this (?:card|creature|permanent|land|artifact|enchantment))\s+becomes?\s+[^"]*\band$/i);
        if (_ftLastBecomes) filterText = _ftLastBecomes[1];
      }
    }
    const abilityText = ftMatch[2].trim().replace(/,$/, '').trim();
    // A grant by a permanent's triggered ability ('At end of combat, … Each of those creatures gains "…"' - Dread Wight) happens when it fires.
    // Nor one by its activated ability ('{2}{R}{W}: Until end of turn, Soldiers you control gain "…"': Commander Mustard).
    const _ftQuoteAt = ftMatch.index + ftMatch[0].indexOf('"');
    if (!permanent.isSpell && !permanent.isManualEffect && (_isInTriggeredSentence(_ftQuoteAt) || _isInActivatedEffect(_ftQuoteAt))) continue;
    if (filterText.toLowerCase().includes('enchanted')) continue;
    // 'Create a token … with "…"' / 'That token gains "…"': the token's own card carries it.
    if (/\bcreates?\b/i.test(filterText) || /^(?:that|the|those)\s+tokens?$/i.test(filterText)) continue;
    // 'Create a 0/1 Eldrazi Spawn creature token. It has "Sacrifice this token: Add {C}."': "has" right after the token is made defines it ("It
    // gains haste" does not).
    const head = ftMatch[0].match(/^([\s\S]*?)\s+(?:you (?:control|own)\s+)?(have|has|gains?)\s+"/i);
    const subjAt = ftMatch.index + (head ? head[1].length - filterText.length : 0);
    const prevSentence = oracle.slice(0, Math.max(0, subjAt)).split(/\n/).pop().split(/\.\s+/).filter(x => x.trim()).pop() || '';
    if (head && /^ha/i.test(head[2]) && /\bcreates?\b[^.]*\btokens?\b/i.test(prevSentence)) continue;
    // Skip triggered/activated ability text that matched the regex
    const _ftFLower = filterText.toLowerCase();
    // (A long subject is no subject, unless it is one target phrase: 'Up to one target creature an opponent controls without an odor
    // counter on it each have "…"' - Olinda the Oblivious, fired, its "Each of those creatures" written out as the target.)
    if (_ftFLower.includes('whenever ') || _ftFLower.includes('when ') ||
      (_ftFLower.length > 80 && !/^(?:up to \w+ |any number of )?(?:an?other )?target [^,.;:"]+$/.test(_ftFLower))) continue;
    // Compound "A gets +X/+Y and B has '[ability]'": B is the real filter ("this card gets +2/+2 and" → "this card", Demon of Wailing Agonies)
    const _ftPtAndFilter = filterText.match(/^.+?\s+get[s]?\s+[+-]?\d+\/[+-]?\d+\s+and\s+(.+)$/i);
    if (_ftPtAndFilter) filterText = _ftPtAndFilter[1].trim();
    filterText = filterText.replace(/\s+and\s*$/i, '').replace(/\s+get[s]?\s+[+-]?\d+\/[+-]?\d+.*$/i, '').trim();
    // Strip a leading "Until end of turn, " that bleeds in from activated-ability grant text (Pride of Hull Clade).
    filterText = stripDurationPrefix(filterText);
    // ('… target creature an opponent controls without an odor counter on it each have "…"' - Olinda, "Each of those creatures" written
    // out: "each" is no word of the target's.)
    filterText = filterText.replace(/^((?:up to \w+ |any number of )?(?:an?other )?target [^,.;:"]+?)\s+each$/i, '$1');
    if (!filterText) continue;
    // Multiplayer: restore the "you control" the regex's optional group took from the subject ('target creature you control
    // gains "…"' - Not Dead After All), as haveAbilityRegex does.
    if (/\byou (?:control|own)\s+(?:have|has|gains?)\s+"/i.test(ftMatch[0]) && !/\byou (?:control|own)\b/i.test(filterText) &&
        filterReferencesPermanents(filterText)) filterText += _yoursAsSaid(ftMatch[0]);
    // Dedup against the saga/self quoted-ability grant (sagaGainsQuotedRegex) of "This Saga/card/enchantment gains "…"" earlier in this
    // pass. (Not across the modes of a modal spell: each tier of Vincent's Limit Break grants the same quoted ability.)
    const _ftQuotePos = ftMatch.index + ftMatch[0].indexOf('"');
    const { fn, desc, isSelf, isTargeted, needsTargetSelection: _ftNTS, maxTargets: _ftMaxT } = buildAppliesToFromText(filterText);
    // (Nor a group's after its target's: "target creature and each other creature that shares a color with it gain "…"", Incite Hysteria.)
    const _ftToOne = !!(isSelf || isTargeted || _ftNTS);
    if (!_isModalSpell && effects.some(e => e.layer === '6' && e.params && e.params.ability === abilityText && e.sourceId === permanent.id &&
        (_ftToOne || e.scope !== 'targeted' || e.selfTarget))) continue;
    const selfAffect = isSelf ? true : detectSelfAffect(filterText);
    const ftMatchCond = _getConditionForPos(ftMatch.index);
    const ftMatchEffectStart = effects.length; // track effects added in this match
    const ftEff = pushEff('6', EFFECT_TYPE.ADD_ABILITY, { ability: abilityText },
      { isSelf, isTargeted, fn, selfAffect },
      `${filterText} have "${abilityText}". ${desc}`,
      _isModalSpell ? { _oraclePos: _ftQuotePos } : undefined);
    _applyTargetInfo(ftEff, { isSpellTarget: !!_ftNTS, maxTargets: _ftMaxT || 1 }, fn);
    if (ftMatchCond) ftEff.asLongAsCondition = ftMatchCond;
    // Fix #7: "and" continuation quoted abilities after this match: ... has "ability1" and "ability2" and "ability3" ...
    let restOfText = oracle.substring(ftMatch.index + ftMatch[0].length);
    const andQuoteRegex = /^\s+and\s+"((?:[^"\\]|\\.)*)"/gi;
    let andMatch;
    while ((andMatch = andQuoteRegex.exec(restOfText)) !== null) {
      const contAbility = andMatch[1].trim();
      const andEff = pushEff('6', EFFECT_TYPE.ADD_ABILITY, { ability: contAbility },
        { isSelf, isTargeted, fn, selfAffect },
        `${filterText} have "${contAbility}". ${desc}`);
      // The same target as the first quoted ability: without its restriction a fired ability is pinned to the source (Elemental Expressionist).
      _applyTargetInfo(andEff, { isSpellTarget: !!_ftNTS, maxTargets: _ftMaxT || 1 }, fn);
      if (ftMatchCond) andEff.asLongAsCondition = ftMatchCond;
      // Advance the main regex past this and-continuation
      fullTextAbilityRegex.lastIndex = ftMatch.index + ftMatch[0].length + andMatch.index + andMatch[0].length;
      restOfText = restOfText.substring(andMatch.index + andMatch[0].length);
    }
    // "and lose all other abilities" / "and lose all abilities" continuation
    const andLoseMatch = restOfText.match(/^\s+and\s+loses?\s+all(?:\s+other)?\s+abilities/i);
    if (andLoseMatch) {
      // The quoted abilities added by this match iteration (from ftMatchEffectStart on) become REMOVE_ABILITIES' replaceWith
      const abilitiesToKeep = [];
      for (let ei = effects.length - 1; ei >= ftMatchEffectStart; ei--) {
        const e = effects[ei];
        if (e.layer === '6' && e.type === EFFECT_TYPE.ADD_ABILITY) { abilitiesToKeep.unshift(e.params.ability); effects.splice(ei, 1); }
      }
      const laEff = pushEff('6', EFFECT_TYPE.REMOVE_ABILITIES,
        { replaceWith: abilitiesToKeep.length > 0 ? abilitiesToKeep : undefined },
        { isSelf, isTargeted, fn, selfAffect },
        `${filterText} lose all abilities${abilitiesToKeep.length ? ' and gain: ' + abilitiesToKeep.join(', ') : ''}. ${desc}`);
      if (ftMatchCond) laEff.asLongAsCondition = ftMatchCond;
      // restOfText starts at ftMatch.index + ftMatch[0].length (plus any and-quoted offsets); andLoseMatch[0] is what was consumed from it
      fullTextAbilityRegex.lastIndex = oracle.length - restOfText.length + andLoseMatch[0].length;
    }
  }

  // Enchanted creature keyword abilities (includes landwalk + catch-all walk): comma-separated ("has flying, vigilance, first
  // strike") and parameterized ("has ward {2}")
  const _oneKeyword = `(?:${kwPattern}|(?:(?:snow|nonbasic|legendary)\\s+)?\\w+walk)(?![a-z])(?:${_KEYWORD_AMOUNT_RE.source.slice(1)})?`;
  const enchantAbilityRegex = new RegExp(
    `(?:enchanted|equipped)\\s+(?:(?:non\\w+\\s+)?(?:creature|permanent|land|artifact|enchantment|planeswalker|battle|vehicle))\\s+(?:has|gains?)\\s+(${_oneKeyword}(?:\\s*,\\s*(?:and\\s+)?${_oneKeyword})*)(?:\\s*,?\\s*and\\s+${_oneKeyword})?`,
    'gmi'
  );
  let enchantAbMatch;
  while ((enchantAbMatch = enchantAbilityRegex.exec(oracle)) !== null) {
    if (_isInActivatedEffect(enchantAbMatch.index)) continue;
    // "When this Aura enters, enchanted creature gains first strike until end of turn" (Aspect of Manticore) happens when the trigger is fired.
    if (!permanent.isSpell && !permanent.isManualEffect && _isInTriggeredSentence(enchantAbMatch.index)) continue;
    const matchCond = _getConditionForPos(enchantAbMatch.index);
    const fullAbilityText = enchantAbMatch[0].replace(/^(?:enchanted|equipped)\s+(?:(?:non\w+\s+)?(?:creature|permanent|land|artifact|enchantment|planeswalker|battle|vehicle))\s+(?:has|gains?)\s+/i, '');
    const allKws = parseKeywordList(fullAbilityText);
    // Fallback: if parseKeywordList didn't find anything, try the original single match
    if (allKws.length === 0) {
      const singleKw = enchantAbMatch[1].trim();
      if (singleKw) allKws.push(singleKw.charAt(0).toUpperCase() + singleKw.slice(1));
    }
    for (const ability of allKws) {
      if (effects.some(e => e.layer === '6' && e.params.ability === ability && e.sourceId === permanent.id && e.scope === 'targeted')) continue;
      const eff = pushEff('6', EFFECT_TYPE.ADD_ABILITY, { ability },
        { appliesTo: null, scope: 'targeted' },
        `Enchanted creature gains ${ability}.`);
      if (matchCond) eff.asLongAsCondition = matchCond;
    }
  }

  // ---- "loses the type [X]" / "loses the subtype [Y]" patterns ----
  // E.g. Kaito: "this card loses the type planeswalker and the subtype Kaito"
  const losesTypeRegex = /(?:^|[.;])\s*(.+?)\s+loses?\s+(the\s+(?:type|subtype)\s+.+?)(?:\.|$)/gmi;
  let losesTypeMatch;
  while ((losesTypeMatch = losesTypeRegex.exec(oracle)) !== null) {
    const filterText = losesTypeMatch[1].trim();
    const lostDesc = losesTypeMatch[2].trim();
    if (!filterReferencesPermanents(filterText)) continue;
    const { fn, desc, isSelf, isTargeted } = buildAppliesToFromText(filterText);
    const selfAffect = isSelf ? true : detectSelfAffect(filterText);
    const ltCond = _getConditionForPos(losesTypeMatch.index);
    // Parse "the type X and the subtype Y" / "the type X" / "the subtype Y"
    const typeMatches = lostDesc.match(/the\s+type\s+(\w+)/gi);
    const subtypeMatches = lostDesc.match(/the\s+subtype\s+(\w+)/gi);
    const _lostWords = (ms, re) => (ms || []).map(m => { const w = m.replace(re, '').trim(); return w.charAt(0).toUpperCase() + w.slice(1); });
    const lostTypes = _lostWords(typeMatches, /^the\s+type\s+/i);
    const lostSubtypes = _lostWords(subtypeMatches, /^the\s+subtype\s+/i);
    if (lostTypes.length > 0 || lostSubtypes.length > 0) {
      const eff = pushEff('4', EFFECT_TYPE.REMOVE_TYPE,
        { types: lostTypes, subtypes: lostSubtypes },
        { isSelf, isTargeted, fn, selfAffect },
        `${filterText} loses ${lostDesc}. ${desc}`);
      if (ltCond) eff.asLongAsCondition = ltCond;
    }
  }

  // ---- Fix: Specific ability removal: "loses flying", "loses deathtouch, vigilance, and first strike" ----
  // Also "[filter] lose/loses [abilities]" and "enchanted creature loses [abilities]". The subject keeps to its own sentence
  // ([^.;\n], as loseAllAbilitiesRegex below): "Vertigo deals 2 damage to target creature with flying. That creature loses
  // flying" read the whole line as the subject, a filter that took flying from no creature, and the spell had no target.
  const losesSpecificRegex = /(?:^|[.;])\s*([^.;\n]+?)\s+(?:you (?:control|own)\s+)?(?:loses?)\s+(?!all\b)(.+?)(?:\.|$)/gmi;
  let losesSpecificMatch;
  while ((losesSpecificMatch = losesSpecificRegex.exec(oracle)) !== null) {
    // The effect of a triggered or activated ability waits for it to be fired ("When this creature blocks, it becomes a Bird Giant, and it loses
    // defender" - Ageless Sentinels).
    if (_isInActivatedEffect(losesSpecificMatch.index) || _isInTriggeredSentence(losesSpecificMatch.index)) continue;
    let filterText = stripDurationPrefix(losesSpecificMatch[1].trim());
    // "This artifact becomes a 3/2 Construct artifact creature and loses flying" (Chimeric Sphere): the subject is what stands
    // before "becomes"; "… becomes a Bird Giant, and target creature loses defender" (Ageless Sentinels, fired) names it again.
    const _becomesAndLoses = filterText.match(/^(this [\w-]+|(?:up to \w+ |another )?target [^,."]+?)\s+becomes?\s+[^"]*?(?:\s+and|,\s+and\s+(it|this [\w-]+|target [^,."]+))$/i);
    if (_becomesAndLoses) filterText = _becomesAndLoses[2] && !/^it$/i.test(_becomesAndLoses[2]) ? _becomesAndLoses[2] : _becomesAndLoses[1];
    const lostText = losesSpecificMatch[2].trim().toLowerCase()
      // "…lose indestructible until end of turn, then destroy all creatures and Vehicles" (Spectacular Pileup): what comes next is not lost.
      .replace(/,\s+then\s+.*$/, '')
      .replace(/\s+(?:until end of turn|until your next turn|for as long as[^.]*)\s*$/, '');
    // "This creature loses this ability and becomes an Aura enchantment …" (the Licids, fired): the ability fired, and nothing after "and".
    if (/^this ability\b/.test(lostText)) {
      if (!permanent.abilitySourceId || !permanent.abilityFullText) continue;
      const _ltaResult = buildAppliesToFromText(filterText);
      const { fn, desc, isSelf, isTargeted } = _ltaResult;
      if (!isSelf) continue;
      const eff = pushEff('6', EFFECT_TYPE.REMOVE_ABILITIES, { specificAbilities: [String(permanent.abilityFullText).trim()] },
        { isSelf, isTargeted, fn, selfAffect: true },
        `${filterText} loses this ability. ${desc}`, { _oraclePos: losesSpecificMatch.index });
      const matchCond = _getConditionForPos(losesSpecificMatch.index);
      if (matchCond) eff.asLongAsCondition = matchCond;
      continue;
    }
    // Skip if this looks like "loses all abilities" or "loses all creature types"
    if (lostText.includes('all ')) continue;
    // 'has "… you don't lose this mana as steps and phases end."' (Mark of Sakiko): words of a quoted ability, a player not losing something.
    if ((filterText.split('"').length - 1) % 2 || /\b(?:don't|doesn't|can't)$/i.test(filterText)) continue;
    // A quoted ability is handled by losesQuotedRegex below.
    if (lostText.startsWith('"')) continue;
    // "target opponent loses 1 life", "loses the game", "When you lose control of this card" (Khârn the Betrayer): not an ability.
    if (/\blife\b|\bthe game\b|^control of\b/.test(lostText)) continue;
    // "If you lose the flip, …" (Squee's Revenge, Goblin Kites): a player losing a coin flip.
    if (/^(?:the|a) flip\b/.test(lostText)) continue;
    // Skip "loses the type [X]" / "loses the subtype [X]" — handled by losesTypeRegex above
    if (/^the\s+(?:type|subtype)\b/.test(lostText)) continue;
    // Skip non-permanent filters
    if (!filterReferencesPermanents(filterText)) continue;
    // "Target creature loses its name" (Fear of Forgetting Names): a name, not an ability; no name from then on (layer 3, as a rename is).
    if (/^(?:its|their)\s+names?$/.test(lostText)) {
      const _lnResult = buildAppliesToFromText(filterText);
      const { fn, desc, isSelf, isTargeted } = _lnResult;
      const eff = pushEff('3', EFFECT_TYPE.SET_NAME, { name: '', noName: true },
        { isSelf, isTargeted, fn, selfAffect: isSelf ? true : detectSelfAffect(filterText) },
        `${filterText.charAt(0).toUpperCase() + filterText.slice(1)} loses its name. ${desc}`);
      const matchCond = _getConditionForPos(losesSpecificMatch.index);
      if (matchCond) eff.asLongAsCondition = matchCond;
      _applyTargetInfo(eff, _lnResult, fn);
      continue;
    }
    // Parse the abilities list: "flying, deathtouch, and vigilance" -> ["Flying", "Deathtouch", "Vigilance"]. The list ends where a
    // clause with a verb of its own starts: "loses defender and becomes a Human" (Wishful Merfolk) loses defender only.
    const parts = lostText.replace(/(?:,\s*and\s+|\s+and\s+|,\s+)(?:it\s+|they\s+)?(?:becomes?|gets?|gains?|ha(?:s|ve)|is|are|can't|cannot|must|deals?|attacks?|blocks?)\b.*$/i, '').split(/\s*,\s*|\s+and\s+/).map(s => s.trim()).filter(Boolean);
    const _abilityNames = (names) => names.filter(part => part.length > 1).map(part => kwSet.has(part) || KEYWORD_LIST.some(k => part === k)
      ? part.split(' ').map(w => w.charAt(0).toUpperCase() + w.slice(1)).join(' ')
      : part.charAt(0).toUpperCase() + part.slice(1));
    const abilities = _abilityNames(parts);
    // "… and can't have or gain flying" (the Archetypes), "… and can't have hexproof or shroud" (Arcane Lighthouse), CR 113.11:
    // it loses that ability, and nothing can add it.
    const _cantHaveMatch = lostText.match(/\bcan't\s+(?:have\s+or\s+gain|gain\s+or\s+have|have|gain)\s+(.+)$/);
    const cantHave = _cantHaveMatch ? _abilityNames(_cantHaveMatch[1].split(/\s*,\s*(?:(?:and|or)\s+)?|\s+(?:and|or)\s+/).map(s => s.trim())) : [];
    for (const a of cantHave) if (!abilities.includes(a)) abilities.push(a);
    if (abilities.length > 0) {
      const _lsBResult = buildAppliesToFromText(filterText);
      const { fn, desc, isSelf, isTargeted } = _lsBResult;
      const selfAffect = isSelf ? true : detectSelfAffect(filterText);
      const matchCond = _getConditionForPos(losesSpecificMatch.index);
      const eff = pushEff('6', EFFECT_TYPE.REMOVE_ABILITIES, cantHave.length ? { specificAbilities: abilities, cantHave } : { specificAbilities: abilities },
        { isSelf, isTargeted, fn, selfAffect },
        `${filterText} loses ${abilities.join(', ')}${cantHave.length ? ` and can't have or gain ${cantHave.join(' or ')}` : ''}. ${desc}`);
      // ("Target creature loses flying. Another target creature gains flying": a target of its own, or that of its sentence's other effects.)
      if (isTargeted) {
        const from = losesSpecificMatch.index, to = losesSpecificRegex.lastIndex;
        const beside = effects.find(e => e !== eff && e.scope === 'targeted' && !e.selfTarget && e._oraclePos !== undefined && e._oraclePos >= from && e._oraclePos < to - 1);
        eff._oraclePos = beside ? beside._oraclePos : from;
        if (beside && beside._slotPos !== undefined) eff._slotPos = beside._slotPos;
        if (beside && beside._pronounTarget) eff._pronounTarget = beside._pronounTarget;
      }
      // "Attacking creatures with flying get -2/-2 and lose flying" (Wind Shear): one effect, so a creature that has lost flying still gets -2/-2 (CR 613.6).
      else if (!isSelf) {
        const from = losesSpecificMatch.index, to = losesSpecificRegex.lastIndex;
        const beside = effects.filter(e => e !== eff && e.scope === 'global' && !e.abilityGroupId && e._oraclePos !== undefined && e._oraclePos >= from && e._oraclePos < to - 1);
        if (beside.length) for (const e of [eff, ...beside]) e.abilityGroupId = `${permanent.id}_losesAnd_${from}`;
      }
      if (matchCond) eff.asLongAsCondition = matchCond;
      _applyTargetInfo(eff, _lsBResult, fn);
    }
  }

  // ---- A family of keywords lost at once: "loses all landwalk abilities" (Hammerheim),
  // "loses all "bands with other" abilities" (Shelkin Brownie), "loses banding and all "bands
  // with other" abilities" (Tolaria). ----
  const losesFamilyRegex = /(?:^|[.;])\s*([^.;\n"]+?)\s+loses?\s+(banding\s+and\s+)?all\s+(landwalk|"bands with other")\s+abilities/gmi;
  let losesFamilyMatch;
  while ((losesFamilyMatch = losesFamilyRegex.exec(oracle)) !== null) {
    if (_isInActivatedEffect(losesFamilyMatch.index) || _isInTriggeredSentence(losesFamilyMatch.index)) continue;
    const filterText = stripDurationPrefix(losesFamilyMatch[1].trim());
    if (!filterReferencesPermanents(filterText)) continue;
    const abilities = [];
    if (losesFamilyMatch[2]) abilities.push('Banding');
    abilities.push(/landwalk/i.test(losesFamilyMatch[3]) ? 'Landwalk' : 'Bands with other');
    const _lfResult = buildAppliesToFromText(filterText);
    const { fn, desc, isSelf, isTargeted } = _lfResult;
    const eff = pushEff('6', EFFECT_TYPE.REMOVE_ABILITIES, { specificAbilities: abilities },
      { isSelf, isTargeted, fn, selfAffect: isSelf ? true : detectSelfAffect(filterText) },
      `${filterText} loses ${abilities.join(', ')}. ${desc}`);
    const matchCond = _getConditionForPos(losesFamilyMatch.index);
    if (matchCond) eff.asLongAsCondition = matchCond;
    _applyTargetInfo(eff, _lfResult, fn);
  }

  // ---- 'loses "[quoted ability]"' (Glittering Lion: this creature loses "Prevent all damage
  // that would be dealt to this creature.") → REMOVE_ABILITIES naming that one ability. ----
  const losesQuotedRegex = /(?:^|[.;])\s*([^."\n]+?)\s+loses?\s+"([^"]+)"/gmi;
  let losesQuotedMatch;
  while ((losesQuotedMatch = losesQuotedRegex.exec(oracle)) !== null) {
    if (_isInActivatedEffect(losesQuotedMatch.index) || _isInTriggeredSentence(losesQuotedMatch.index)) continue;
    const filterText = stripDurationPrefix(losesQuotedMatch[1].trim());
    if (!filterReferencesPermanents(filterText)) continue;
    const lostAbility = losesQuotedMatch[2].trim().replace(/\.$/, '');
    const _lqResult = buildAppliesToFromText(filterText);
    const { fn, desc, isSelf, isTargeted } = _lqResult;
    const eff = pushEff('6', EFFECT_TYPE.REMOVE_ABILITIES, { specificAbilities: [lostAbility] },
      { isSelf, isTargeted, fn, selfAffect: isSelf ? true : detectSelfAffect(filterText) },
      `${filterText} loses "${lostAbility}". ${desc}`);
    const matchCond = _getConditionForPos(losesQuotedMatch.index);
    if (matchCond) eff.asLongAsCondition = matchCond;
    _applyTargetInfo(eff, _lqResult, fn);
  }

  // ---- General "lose all abilities" / "lose all other abilities" parser ----
  // "[filter] lose all abilities", "… all other abilities", "… all abilities except mana abilities". Not enchanted/equipped (the
  // enchant transform parser below), nor "have [ability] and lose all" (fullTextAbilityRegex's continuation above). The subject
  // is captured with [^.;] so it cannot cross a sentence boundary: The Wondrous Wasp's fired "tap up to one target creature.
  // target creature loses all abilities …" must capture "target creature", not the whole preceding sentence.
  const loseAllAbilitiesRegex = /(?:^|[.;])\s*([^.;\n]+?)\s+(?:you (?:control|own)\s+)?loses?\s+all(?:\s+other)?\s+abilities(?:\s+except\s+mana\s+abilities)?/gmi;
  let loseAllMatch;
  while ((loseAllMatch = loseAllAbilitiesRegex.exec(oracle)) !== null) {
    let filterSubject = loseAllMatch[1].trim();
    // The regex's optional "you control" group takes it out of the subject; put it back so "Creatures you control lose all
    // abilities" (Overwhelming Splendor, once "enchanted player controls" has been read as "you control") does not reach every creature.
    if (/\byou (?:control|own)\s+loses?\s+all\b/i.test(loseAllMatch[0]) && !/\byou (?:control|own)\b/i.test(filterSubject)) filterSubject += _yoursAsSaid(loseAllMatch[0]);
    // The effect of an activated ability ("Discard a card: Until end of turn, this card becomes a Human …, loses all abilities,
    // and gains hexproof" - Chromium, the Mutable) waits for the ability to be fired.
    if (_isInActivatedEffect(_getMatchContentPos(loseAllMatch.index))) continue;
    // "… this card becomes a Human with base power and toughness 1/1, loses all abilities, …": the subject is what stands before
    // "becomes" (also Dance of the Skywise, Dragonshift).
    const _becomesList = stripDurationPrefix(filterSubject).match(/^(this (?:card|creature|permanent)|(?:up to \w+ |another )?target [^,.]+?|each [^,.]+?)\s+becomes?\s+[^"]*,$/i);
    if (_becomesList) filterSubject = _becomesList[1];
    // "…, gain control of target Human or artifact an opponent controls, target Human or artifact loses all abilities, …"
    // (Opportunistic Dragon): the subject is the last item of the list, not the clauses before it.
    const _afterControl = filterSubject.match(/\bgain control of [^,]+,\s+(?:and\s+)?((?:up to \w+ |another )?target [^,]+)$/i);
    if (_afterControl) filterSubject = _afterControl[1];
    // 'This card gains equip {3} and "Equipped creature gets +3/+3" and loses all other abilities' (The Irencrag, fired): the
    // subject is what stands before "gains"; what it gains is the keyword parser's, and _finalizeEffects puts the loss before it.
    const _gainsAnd = /\bother\s+abilities\b/i.test(loseAllMatch[0]) &&
      filterSubject.match(/^(this (?:card|creature|permanent|artifact|land|enchantment)|(?:up to \w+ |another )?target [^,."]+?)\s+(?:gains?|has)\s+.*\band$/i);
    if (_gainsAnd) filterSubject = _gainsAnd[1];
    // Skip enchanted/equipped — handled below
    if (/enchanted|equipped/i.test(filterSubject)) continue;
    // "Cards in [zone] lose all abilities" (Yixlid Jailer): non-battlefield zone cards only, filtered via zoneCardsOnly in effectAppliesToPerm.
    const _zoneOnlyMatch = filterSubject.match(/^cards?\s+in\s+(graveyards?|exile|(?:the\s+)?command\s+zones?)/i);
    if (_zoneOnlyMatch) {
      if (_isInTriggeredSentence(loseAllMatch.index)) continue;
      const _zoneTag = /graveyard/i.test(_zoneOnlyMatch[1]) ? 'graveyard'
        : /exile/i.test(_zoneOnlyMatch[1]) ? 'exile' : 'commander';
      pushEff('6', EFFECT_TYPE.REMOVE_ABILITIES, {},
        { appliesTo: () => true, scope: 'global', selfTarget: false, affectsSelf: false },
        `Cards in ${_zoneTag}s lose all abilities.`,
        { appliesToNonBattlefieldZones: true, nonBattlefieldZones: [_zoneTag], zoneCardsOnly: true,
          _oraclePos: loseAllMatch.index });
      continue;
    }
    if (!filterReferencesPermanents(filterSubject)) continue;
    // "…faces a villainous choice — That creature becomes a 1/1 … and loses all abilities, or …" (Hunted by The Family) is one branch of a choice.
    if (filterSubject.includes('—')) continue;
    // Skip a match inside a triggered-ability sentence ("When/Whenever/At ..."): it applies when the trigger resolves (the pseudo-permanent
    // of fireTriggeredAbility), not as a static continuous effect on the source.
    if (_isInTriggeredSentence(loseAllMatch.index)) continue;
    // Skip if filterSubject contains a quoted ability (continuation case handled by fullTextAbilityRegex)
    if (/[""\u201c\u201d]/.test(filterSubject)) continue;
    // Skip if a REMOVE_ABILITIES effect for the same scope already exists from the fullTextAbility continuation
    const exceptMana = /except\s+mana\s+abilities/i.test(loseAllMatch[0]);
    const _laBResult = buildAppliesToFromText(filterSubject);
    const { fn, desc, isSelf, isTargeted } = _laBResult;
    const selfAffect = isSelf ? true : detectSelfAffect(filterSubject);
    // Check for duplicate (a modal spell's modes are independent: only one from the same line)
    {
      const dupCheck = effects.some(e => e.type === EFFECT_TYPE.REMOVE_ABILITIES && e.sourceId === permanent.id
        && e.layer === '6' && !e.params.specificAbilities && (!(_isModalSpell || /\boverload cost was paid\b|^Overload\b/im.test(oracle)) || permanent.isSpell && e._oraclePos !== undefined &&
          !oracle.slice(...[e._oraclePos, loseAllMatch.index].map(_getMatchContentPos).sort((x, y) => x - y)).includes('\n')));
      if (dupCheck) continue;
    }
    const laCond = _getConditionForPos(loseAllMatch.index);
    const laParams = exceptMana ? { exceptManaAbilities: true } : {};
    // "… lose all abilities, can't gain abilities, and get +2/+2" (Margle, Cousin of Yargle): nothing can add one (CR 113.11).
    if (/^,?\s*(?:and\s+)?can't\s+(?:have\s+or\s+gain|have|gain)\s+(?:any\s+)?abilities\b/i.test(oracle.slice(loseAllMatch.index + loseAllMatch[0].length))) laParams.cantHave = [null];
    const _laCtx = { isSelf, isTargeted, fn, selfAffect };
    const _loseAllEffsStart = effects.length;
    const laEff = pushEff('6', EFFECT_TYPE.REMOVE_ABILITIES, laParams, _laCtx,
      `${filterSubject} lose all${exceptMana ? ' non-mana' : ''} abilities${laParams.cantHave ? " and can't gain abilities" : ''}. ${desc}`,
      { _oraclePos: loseAllMatch.index });
    if (laCond) laEff.asLongAsCondition = laCond;
    // A target restriction keeps _pinAbilityEffectsToSource from auto-pinning "target creature loses all abilities" to the source.
    _applyTargetInfo(laEff, _laBResult, fn);

    // Compound continuation: clauses chained after "loses all abilities": "and have/has base power and toughness X/Y" (Humility),
    // ", becomes a X in addition to its other types[, and has base power and toughness X/Y]" (Curious Colossus).
    const _pushCompoundBasePT = (p, t) => {
      const e = pushEff('7b', EFFECT_TYPE.SET_PT, { power: parseInt(p), toughness: parseInt(t) },
        _laCtx, `${filterSubject} have base P/T ${p}/${t}. ${desc}`);
      if (laCond) e.asLongAsCondition = laCond;
      _applyTargetInfo(e, _laBResult, fn);
    };
    const restAfterLose = oracle.substring(loseAllMatch.index + loseAllMatch[0].length);
    let _compoundAdvance = 0;

    // Case A: direct "and have/has base power and toughness X/Y" (Humility-style)
    const compoundBasePT = restAfterLose.match(/^\s+and\s+(?:have|has)\s+base\s+power\s+and\s+toughness\s+(\d+)\/(\d+)/i);
    if (compoundBasePT) {
      _pushCompoundBasePT(compoundBasePT[1], compoundBasePT[2]);
      _compoundAdvance = compoundBasePT[0].length;
    }

    // Case B: ", becomes a X in addition to its other types" optionally followed by
    //         ", and has/have base power and toughness X/Y" (Curious Colossus-style)
    if (!_compoundAdvance) {
      const compoundBecomes = restAfterLose.match(/^,\s+becomes?\s+an?\s+(.+?)\s+in addition to (?:its|their) other\b.*?types/i);
      if (compoundBecomes) {
        const parsedBT = parseBecomesType(compoundBecomes[1].trim());
        if (parsedBT.types.length > 0 || parsedBT.subtypes.length > 0) {
          const btEff = pushEff('4', EFFECT_TYPE.ADD_TYPE,
            { types: parsedBT.types, subtypes: parsedBT.subtypes }, _laCtx,
            `${filterSubject} also become ${compoundBecomes[1].trim()}. ${desc}`);
          if (laCond) btEff.asLongAsCondition = laCond;
          _applyTargetInfo(btEff, _laBResult, fn);
        }
        _compoundAdvance = compoundBecomes[0].length;
        // Also look for ", and has/have base power and toughness X/Y" following the becomes clause
        const restAfterBecomes = restAfterLose.substring(compoundBecomes[0].length);
        const compoundBTPT = restAfterBecomes.match(/^,\s+and\s+(?:have|has)\s+base\s+power\s+and\s+toughness\s+(\d+)\/(\d+)/i);
        if (compoundBTPT) {
          _pushCompoundBasePT(compoundBTPT[1], compoundBTPT[2]);
          _compoundAdvance += compoundBTPT[0].length;
        }
      }
    }

    // CR 613: all effects from this match share a group ID: one continuous ability, applied to the same permanents.
    if (effects.length > _loseAllEffsStart + 1) {
      const _loseAllGroupId = `${permanent.id}_loseAll_${loseAllMatch.index}`;
      for (let _ei = _loseAllEffsStart; _ei < effects.length; _ei++) effects[_ei].abilityGroupId = _loseAllGroupId;
    }
    if (_compoundAdvance > 0) loseAllAbilitiesRegex.lastIndex = loseAllMatch.index + loseAllMatch[0].length + _compoundAdvance;
  }

  // ---- Unified enchantment transformation parser ----
  // "Enchanted [permanent type] is a [color] [subtype] [type] with [P/T]": "is" = REPLACE characteristics, "in addition to" = ADD;
  // a missing part (no color, no P/T) = no change there. Also compound clauses: loses all abilities, has [keyword], etc.
  const enchantTransformRegex = /(?:enchanted|equipped)\s+(?:(?:non\w+\s+)?(?:creature|permanent|land|artifact|enchantment|planeswalker|battle|vehicle|plains|island|swamp|mountain|forest))\s+(.+)/gi;
  let enchantTransformMatch;
  while ((enchantTransformMatch = enchantTransformRegex.exec(oracle)) !== null) {
    // The enchant target type (creature, permanent, land, ...) decides whether the effect scopes to creature-only characteristics.
    const _enchantTargetTypeMatch = enchantTransformMatch[0].match(/(?:enchanted|equipped)\s+((?:non\w+\s+)?(?:creature|permanent|land|artifact|enchantment|planeswalker|battle|vehicle|plains|island|swamp|mountain|forest))/i);
    const enchantTargetIsCreatureOnly = _enchantTargetTypeMatch && _enchantTargetTypeMatch[1].toLowerCase().trim() === 'creature';

    // Determine if this match's line has an "as long as" condition
    const matchPos = enchantTransformMatch.index;
    const textBefore = oracle.substring(0, matchPos);
    // Skip matches that fall inside a quoted ability string (e.g. "Equipped creature gets +2/+0")
    if ((textBefore.match(/["“”]/g) || []).length % 2 !== 0) continue;
    // "Equipped creature becomes a copy of …" (Blade of Shared Souls, fired) is the copy parser's.
    if (/^(?:enchanted|equipped) [a-z]+ becomes a copy of\b/i.test(oracle.slice(matchPos))) continue;
    // "{2}: Enchanted Forest becomes a 4/4 …" (Genju cycle) applies only once activated.
    if (_isInActivatedEffect(matchPos)) continue;
    // "Whenever equipped creature attacks, choose up to one target creature. That creature … has base power and toughness 1/1" (Atomic Microsizer)
    // happens when fired.
    if (!permanent.isSpell && !permanent.isManualEffect && _isInTriggeredSentence(matchPos)) continue;
    const lineNum = textBefore.split('\n').length - 1;
    const _matchConditionIdx = _lineConditionMap.has(lineNum) ? _lineConditionMap.get(lineNum) : -1;
    const _matchCondition = _matchConditionIdx >= 0 ? _asLongAsConditions[_matchConditionIdx] : null;
    const effectCountBefore = effects.length; // track to apply condition to new effects

    // Merge multi-sentence continuations ("is a Citizen. It has defender and ...": a sentence starting "It has/loses/is/gains" continues the effect)
    let fullClauseText = enchantTransformMatch[1].replace(/\.\s*$/, '').trim();
    fullClauseText = fullClauseText.replace(/[.""\u201d]*\.\s+It\s+(has|loses|is|gains|gets|doesn't|can't|has\s+base)/gi,
      (m, verb) => ', ' + verb);
    // Also handle: '." It loses' where the period is inside or right after a quote
    fullClauseText = fullClauseText.replace(/[""\u201d]\s+It\s+(has|loses|is|gains|gets|doesn't|can't|has\s+base)/gi,
      (m, verb) => '", ' + verb);
    // The sentence after it about other permanents is not this one's ("Enchanted creature gains first strike until end of turn. Other
    // creatures that share a creature type with enchanted creature …", Crown of Fury as it is fired).
    {
      const sentences = _splitSentencesOutsideQuotes(fullClauseText);
      const other = sentences.findIndex((s, i) => i > 0 && /^(?:(?:each|all) )?other\b|^this effect doesn't remove\b/i.test(s.trim()));
      if (other > 0) fullClauseText = sentences.slice(0, other).join(' ').replace(/\.\s*$/, '');
    }

    // Split into clauses on commas and "and" (compound phrases preserved); quoted abilities are extracted and protected first
    const _quotedPlaceholders = [];
    let _fullClauseForSplit = fullClauseText.replace(/[""\u201c]([^""\u201d]*(?:'[^""\u201d]*)*)[""\u201d]/g, (m, inner) => {
      const idx = _quotedPlaceholders.length;
      _quotedPlaceholders.push(inner.trim());
      return `\x03QUOTE${idx}\x03`;
    });
    // Protect compound phrases from splitting
    let protectedText = _fullClauseForSplit
      .replace(/power and toughness/gi, 'power\x00and\x00toughness')
      .replace(/in addition to/gi, 'in\x00addition\x00to')
      .replace(/card types/gi, 'card\x00types')
      .replace(/creature types/gi, 'creature\x00types')
      .replace(/colors and types/gi, 'colors\x00and\x00types')
      .replace(/protection from/gi, 'protection\x00from')
      // Protect "and from" in compound protection: "protection from black and from red"
      .replace(/\band\s+from\b/gi, '\x00and\x00from')
      // Protect color pairs: "green and white", "red and black", etc.
      .replace(/\b(white|blue|black|red|green)\s+and\s+(white|blue|black|red|green)\b/gi,
        (m, a, b) => `${a}\x00and\x00${b}`);
    // Protect "with [abilities]" inside "is" clauses ("is a 1/1 Bird with flying, haste, and vigilance"); \x01 stands for its commas (restored
    // after the split).
    protectedText = protectedText.replace(
      /(\bwith\s+)((?:(?!\band\s+(?:it\s+)?(?:loses|is\b|has\b|gains?\b)).)*)/gi,
      (m, withWord, rest) => withWord + rest.replace(/,/g, '\x01').replace(/\band\b/gi, '\x00and\x00')
    );
    // "Mobilize X, where X is its power" (Infantry Shield) is one ability.
    protectedText = protectedText.replace(/ X, where X is /g, ' X\x01 where X is ');
    const rawClauses = protectedText.split(/,\s+(?:and\s+)?|,\s+|\s+and\s+/)
      .map(c => {
        let restored = c.replace(/\x00/g, ' ').replace(/\x01/g, ',').trim();
        // Restore quoted placeholders
        restored = restored.replace(/\x03QUOTE(\d+)\x03/g, (m, idx) => '"' + _quotedPlaceholders[parseInt(idx)] + '"');
        return restored;
      }).filter(Boolean);

    // Parsed components
    const COLOR_NAMES = { 'white': 'W', 'blue': 'U', 'black': 'B', 'red': 'R', 'green': 'G' };
    let extractedColors = [];
    let extractedTypes = [];
    let extractedSubtypes = [];
    let extractedPT = null;
    let hasLoseAbilities = false;
    let hasLoseAllCreatureTypes = false;
    let hasLoseCardTypes = false;
    let hasLoseSubtypes = false;
    let abilitiesToGrant = [];
    let quotedAbilities = [];
    let isTypeAddition = false;  // "in addition to ... types" = ADD types
    let isColorAddition = false; // "in addition to ... colors" = ADD colors
    let isColorless = false;
    let hasIsClause = false; // whether an "is a..." clause was found
    let extractedAllCreatureTypes = false; // "is every creature type"
    let isLandSubtype = false;
    let typeWasExplicit = false; // true if a permanent type word (Creature, Artifact, etc.) was explicitly stated
    let subtypeOnlyReplace = false; // true when "is a [subtype]" with no explicit type word
    let extractedUseMV = false; // true when "power and toughness each equal to its mana value"
    let extractedName = null; // "named X" from "is a [type] named X"
    let specificAbilityRemovals = []; // keywords removed by "loses [specific ability]" clauses

    for (const clause of rawClauses) {
      const cl = clause.toLowerCase();

      // Skip clauses already handled by earlier parsers
      if (cl.match(/^gets?\s+[+-]\d+\/[+-]\d+/)) continue; // auraBoost

      if (cl.includes('loses all') && cl.includes('creature types')) { hasLoseAllCreatureTypes = true; continue; }
      if (cl.includes('loses all') && (cl.includes('abilities') || cl.includes('ability'))) { hasLoseAbilities = true; continue; }
      // Standalone "all abilities" / "all creature types" / bare "abilities" left by splitting on "and" ("loses all other card types
      // and all abilities"; the "loses all other" context is already captured by hasLoseCardTypes)
      if (/^all\s+(?:other\s+)?(?:abilities|ability)[.\s]*$/.test(cl)) { hasLoseAbilities = true; continue; }
      if (/^all\s+(?:other\s+)?creature\s+types[.\s]*$/.test(cl)) { hasLoseAllCreatureTypes = true; continue; }
      if (/^(?:other\s+)?(?:abilities|ability)[.\s]*$/.test(cl)) { hasLoseAbilities = true; continue; }
      // "loses ... card types, and subtypes" (Imprisoned in the Moon)
      if (cl.includes('card types')) { hasLoseCardTypes = true; continue; }
      if (cl === 'subtypes') { hasLoseSubtypes = true; continue; }

      // "loses [specific ability/abilities]" e.g. "loses flying", "loses flying and reach"
      const losesSpecificClause = cl.match(/^loses\s+(?!all\b)(.+?)(?:\s+until\s+\w.*)?$/);
      if (losesSpecificClause) {
        const lostAbilText = losesSpecificClause[1].trim();
        const parts = lostAbilText.split(/\s*,\s*|\s+and\s+/).map(s => s.trim()).filter(Boolean);
        for (const part of parts) {
          if (kwSet.has(part.toLowerCase()) || KEYWORD_LIST.some(k => part.toLowerCase() === k)) {
            const cap = part.split(' ').map(w => w.charAt(0).toUpperCase() + w.slice(1)).join(' ');
            if (!specificAbilityRemovals.includes(cap)) specificAbilityRemovals.push(cap);
          }
        }
        continue;
      }

      // "has base power and toughness X/Y" (standalone only; skip if inside an "is" clause)
      const basePTMatch = !cl.startsWith('is ') && cl.match(/(?:has\s+)?base\s+power\s+and\s+toughness\s+(\d+)\/(\d+)/);
      if (basePTMatch) { extractedPT = { power: parseInt(basePTMatch[1]), toughness: parseInt(basePTMatch[2]) }; continue; }
      // "has power and toughness each equal to its mana value" (standalone clause)
      if (!cl.startsWith('is ') && /(?:has\s+)?(?:base\s+)?power\s+and\s+(?:base\s+)?toughness\s+(?:each\s+)?equal\s+to\s+(?:its|their)\s+(?:mana\s+value|converted\s+mana\s+cost)/.test(cl)) {
        extractedUseMV = true;
        continue;
      }

      // "is every creature type" (Runed Stalactite) adds them all; as an "is a [type]" clause it would leave none.
      if (/^(?:is|are|becomes?)\s+(?:every|all)\s+creature\s+types?\b/.test(cl)) {
        extractedAllCreatureTypes = true;
        continue;
      }

      // "is a [color] [subtype] [type] [with P/T]", the main "is" clause ("becomes" is equivalent for continuous type-setting effects, Layer 4)
      const isMatch = cl.match(/^(?:is|becomes?)\s+(?:a\s+|an\s+)?(.+)/);
      if (isMatch) {
        hasIsClause = true;
        // Use original-case clause for text extraction (preserves {T}, {C} etc. in quoted abilities)
        const isMatchOriginal = clause.match(/^(?:is|becomes?)\s+(?:a\s+|an\s+)?(.+)/i);
        let isText = isMatchOriginal ? isMatchOriginal[1] : isMatch[1];

        // Check "in addition to" — determine whether it covers colors, types, or both
        const addMatch = isText.match(/^(.+?)\s+in addition to\s+(?:its|their)\s+other\s+(.*)/i);
        if (addMatch) {
          const additionScope = (addMatch[2] || '').toLowerCase();
          isTypeAddition = /types?\b/.test(additionScope);
          isColorAddition = /colors?\b/.test(additionScope);
          if (!isTypeAddition && !isColorAddition) isTypeAddition = isColorAddition = true; // neither matched (fallback): both are additions
          isText = addMatch[1];
        }

        // "that's still a [type]" means preserve existing types/subtypes, like "in addition to its other types" (Living Terrain: "is a 5/6
        // green Treefolk creature that's still a land."). The "still" type is kept, not given: no type to add.
        if (/\bstill\s+(?:a\s+|an\s+)?(?:creature|land|artifact|enchantment|planeswalker)\b/i.test(isText)) {
          isTypeAddition = true;
          isColorAddition = true;
          isText = isText.replace(/\s+that(?:'s| is| are)\s+still\s+(?:an?\s+)?(?:creature|land|artifact|enchantment|planeswalker)s?\b/i, '');
        }

        // Inline P/T: "X/Y [subtype] [type]" or "[subtype] [type] with base power and toughness X/Y". "with base power and toughness X/Y"
        // is checked FIRST so the greedy inline P/T regex doesn't strip the digits and leave it mangled.
        const withPT = isText.match(/with\s+(?:base\s+)?power\s+and\s+toughness\s+(\d+)\/(\d+)/i);
        if (withPT) {
          extractedPT = { power: parseInt(withPT[1]), toughness: parseInt(withPT[2]) };
          // 'with base power and toughness 1/1 and "{T}: Add {C}" named Humble Merchant' (Honest Work): what follows the "and" is still part of the
          // "with" list.
          isText = isText.replace(/with\s+(?:base\s+)?power\s+and\s+toughness\s+\d+\/\d+(\s+and\s+(?=\S))?/i,
            (m, more) => more ? 'with ' : '').trim();
        }
        // A closing "named [Name]" after the "with" list is the new name, not one of the abilities.
        const namedAfterWith = isText.match(/\bwith\s.*[""\u201d]\s+named\s+([^""\u201c\u201d]+)$/i);
        if (namedAfterWith) {
          extractedName = namedAfterWith[1].replace(/[.,;]+$/, '').trim();
          isText = isText.slice(0, isText.length - namedAfterWith[0].length) + namedAfterWith[0].replace(/\s+named\s+[^""\u201c\u201d]+$/i, '');
        }
        if (!extractedPT) {
          const inlinePT = isText.match(/(\d+)\/(\d+)/);
          if (inlinePT) {
            extractedPT = { power: parseInt(inlinePT[1]), toughness: parseInt(inlinePT[2]) };
            isText = isText.replace(/\d+\/\d+/, '').trim();
          }
        }
        // "with power and toughness each equal to its mana value" (Animate Artifact, etc.)
        const withMVPT = isText.match(/with\s+(?:base\s+)?power\s+and\s+(?:base\s+)?toughness\s+(?:each\s+)?equal\s+to\s+(?:its|their)\s+(?:mana\s+value|converted\s+mana\s+cost)/i);
        if (withMVPT) {
          extractedUseMV = true;
          isText = isText.replace(/\s*with\s+(?:base\s+)?power\s+and\s+(?:base\s+)?toughness\s+(?:each\s+)?equal\s+to\s+(?:its|their)\s+(?:mana\s+value|converted\s+mana\s+cost)/i, '').trim();
        }

        // Extract "with [abilities]" — quoted or keyword
        const withAbMatch = isText.match(/with\s+(.+)/i);
        if (withAbMatch) {
          const withText = withAbMatch[1];
          // "with no abilities" = remove abilities
          if (/^no\s+abilit/i.test(withText)) {
            hasLoseAbilities = true;
          } else {
            // Quoted abilities: "with '{T}: Add {C}'" or with a double-quoted ability (apostrophes allowed inside)
            const quotedMatch = withText.match(/[""\u201c]((?:[^""\u201d]|'(?!(?:\s|$|,)))*)[""\u201d]/g);
            if (quotedMatch) {
              for (const q of quotedMatch) quotedAbilities.push(q.replace(/^[""\u201c]|[""\u201d]$/g, '').trim().replace(/\.$/, ''));
            }
            // Keyword abilities: "with indestructible"
            const kwText = withText.replace(/[""\u201c](?:[^""\u201d]|'(?!(?:\s|$|,)))*[""\u201d]/g, '')
              .replace(/\s+until\s+end\s+of\s+turn\b/i, '').trim();
            if (kwText) {
              const kws = parseKeywordList(kwText);
              for (const kw of kws) abilitiesToGrant.push(kw);
            }
          }
          isText = isText.replace(/\s+with\s+.*/i, '').trim();
        }

        // Now parse the remaining isText for colors, types, subtypes; first "named [Name]": everything after "named" is the new name
        const namedMatch = isText.match(/\bnamed\s+(.+)/i);
        if (namedMatch) {
          extractedName = namedMatch[1].replace(/[.,;]+$/, '').trim();
          isText = isText.replace(/\s+named\s+.*/i, '').trim();
        }
        const words = isText.split(/\s+/);
        for (const word of words) {
          const wl = word.toLowerCase().replace(/[.,;]/g, '');
          if (['a', 'an', 'the', 'that', 'are', 'is', 'it', 'they', 'and', 'or', 'named'].includes(wl)) continue;
          if (/^\d+$/.test(wl)) continue;
          // "colorless" = set empty colors
          if (wl === 'colorless') { isColorless = true; continue; }
          // Color
          if (COLOR_NAMES[wl]) { extractedColors.push(COLOR_NAMES[wl]); continue; }
          // Card type
          const ct = CARD_TYPE_WORDS[wl];
          if (ct && ct.check === 'type') { extractedTypes.push(ct.value); typeWasExplicit = true; continue; }
          // Land subtype
          const ls = LAND_SUBTYPE_WORDS[wl];
          if (ls) { extractedSubtypes.push(ls); isLandSubtype = true; continue; }
          // Keyword that appeared before "with" (like "Indestructible 0/1")
          if (KEYWORD_LIST.some(k => wl === k)) { abilitiesToGrant.push(wl.charAt(0).toUpperCase() + wl.slice(1)); continue; }
          // Subtype (capitalized word not in skip list)
          const cap = word.charAt(0).toUpperCase() + word.slice(1).toLowerCase().replace(/[.,;]/g, '');
          if (TypeCatalog.officialCreatureTypes.has(word) || cap.length > 1 && !['In', 'To', 'Of', 'Their', 'Its', 'Other', 'Still', 'Also',
              'Addition', 'Types', 'Type', 'All', 'Each', 'Every', 'Basic', 'Nonbasic',
              'Non', 'Control', 'You', 'Your', 'Colors', 'Color', 'Mana', 'Any',
              'Has', 'Have', 'Gains', 'Gain', 'Gets', 'Get', 'Loses', 'Lose',
              'Abilities', 'Ability', 'Plus', 'Except', 'But', 'Not', 'No',
              'They', 'Them', 'These', 'Those', 'This', 'That', 'Same',
              'Named', 'Called', 'Chosen', 'Target', 'Base', 'Power', 'Toughness'].includes(cap)) {
            const singular = singularizeCreatureType(cap);
            if (!extractedSubtypes.includes(singular)) extractedSubtypes.push(singular);
          }
        }
        continue;
      }

      // "has [keyword]" / "gains [keyword]" (standalone clause)
      const hasKw = cl.match(/^(?:has|gains?)\s+(.+)$/);
      if (hasKw) {
        // ("gains double strike until end of turn": the duration is no keyword's parameter.)
        const _kwAsPrinted = clause.trim().replace(/^(?:has|gains?)\s+/i, '').replace(/\s+(?:until end of turn|until your next turn|this turn)\.?$/i, ''), kwText = _kwAsPrinted.toLowerCase();
        // Check for quoted ability (use original-case clause for proper display)
        const origHasKw = clause.match(/^(?:has|gains?)\s+(.+)$/i);
        const origKwText = origHasKw ? origHasKw[1].trim() : kwText;
        const quotedMatch = origKwText.match(/[""\u201c]((?:[^""\u201d]|'(?!(?:\s|$|,)))*)[""\u201d]/);
        if (quotedMatch) { quotedAbilities.push(quotedMatch[1].trim().replace(/\.$/, '')); continue; }
        // Protection (may be compound: "protection from black and from red")
        if (kwText.startsWith('protection from')) { abilitiesToGrant.push(..._splitProtectionAbilities(kwText)); continue; }
        const kws = parseKeywordList(_kwAsPrinted);
        if (kws.length > 0) { abilitiesToGrant.push(...kws); continue; }
        // Single keyword fallback
        if (KEYWORD_LIST.some(k => kwText.toLowerCase() === k) || /^\w+$/.test(kwText)) {
          abilitiesToGrant.push(kwText.charAt(0).toUpperCase() + kwText.slice(1));
          continue;
        }
      }

      // Standalone keyword without "has" prefix ("lifelink" as an orphaned clause from "has trample and lifelink")
      if (kwSet.has(cl) || KEYWORD_LIST.some(k => cl === k)) { abilitiesToGrant.push(cl.charAt(0).toUpperCase() + cl.slice(1)); continue; }
      // Parameterized keyword without "has" prefix (e.g. "ward {2}", "toxic 1")
      const paramKw = _keywordItem(clause.trim().replace(/\.$/, ''));
      if (paramKw) { abilitiesToGrant.push(paramKw); continue; }
      // Two-word keyword without "has" (e.g. "first strike")
      if (kwSet.has(cl.toLowerCase())) {
        abilitiesToGrant.push(cl.split(' ').map(w => w.charAt(0).toUpperCase() + w.slice(1)).join(' '));
        continue;
      }
      // Fix #7: Bare quoted ability without "has" prefix (the second clause of 'has "ability1" and "ability2"' after splitting on "and")
      const bareQuotedMatch = clause.match(/^[""“]((?:[^""”]|'(?!(?:\s|$|,)))*)[""”]$/);
      if (bareQuotedMatch) { quotedAbilities.push(bareQuotedMatch[1].trim().replace(/\.$/, '')); continue; }
    }

    // Validate extracted subtypes against Scryfall's TypeCatalog: filter out words that aren't real MTG subtypes (parser noise).
    if (TypeCatalog.loaded) extractedSubtypes = extractedSubtypes.filter(s => TypeCatalog.classifySubtype(s) !== 'unknown');

    // Infer: if land subtypes found but no Land type, add Land
    if (isLandSubtype && !extractedTypes.includes('Land')) extractedTypes.push('Land');
    // Infer: creature subtypes but no Creature type (and no Land/Artifact-only type) add Creature: "is a Citizen", "is a Frog"
    if (extractedSubtypes.length > 0 && !isLandSubtype && extractedTypes.length === 0) extractedTypes.push('Creature');
    // Creature subtypes alongside other types (like Artifact) also add Creature (unless they are artifact subtypes like Treasure, Equipment, etc.)
    if (extractedSubtypes.length > 0 && extractedTypes.length > 0 && !extractedTypes.includes('Creature')) {
      const ofAnotherType = (s) => ['artifact', 'enchantment', 'land', 'planeswalker', 'battle'].some(kind => TypeCatalog[kind + 'Types'].has(s));
      const hasCreatureSubtype = extractedSubtypes.some(s => !ofAnotherType(s));
      if (hasCreatureSubtype) extractedTypes.push('Creature');
    }

    // Unless the card explicitly states a new permanent type ("is a Creature"), the enchanted permanent keeps its existing types and only
    // the subtypes are replaced (typeWasExplicit is false when Creature was inferred from creature subtypes alone).
    if (hasIsClause && !typeWasExplicit && !isLandSubtype && !isTypeAddition) subtypeOnlyReplace = true;
    // --- Generate effects, deduplicating against earlier parsers ---
    const sid = permanent.id;
    const hasTargetedEffect = (type, layer) =>
      effects.some(e => e.type === type && (!layer || e.layer === layer) && e.sourceId === sid && e.scope === 'targeted');

    const _enchCtx = { appliesTo: null, scope: 'targeted' };

    // Layer 3: Name change ("named Legitimate Businessperson")
    if (extractedName) pushEff('3', EFFECT_TYPE.SET_NAME, { name: extractedName }, _enchCtx, `Enchanted permanent is named "${extractedName}".`);

    // Layer 4: Type change (only if "is" clause found with types/subtypes)
    if (hasIsClause && (extractedTypes.length > 0 || extractedSubtypes.length > 0)) {
      if (isTypeAddition) {
        // "in addition to" = ADD_TYPE
        if (!hasTargetedEffect(EFFECT_TYPE.ADD_TYPE, '4')) {
          pushEff('4', EFFECT_TYPE.ADD_TYPE,
            { types: extractedTypes, subtypes: extractedSubtypes }, _enchCtx,
            `Enchanted permanent is also ${[...extractedTypes, ...extractedSubtypes].join(' ')}.`);
        }
      } else if (subtypeOnlyReplace) {
        // "is a [subtype]" with no explicit type word: REPLACE creature subtypes, KEEP existing types and supertypes.
        if (!hasTargetedEffect(EFFECT_TYPE.SET_TYPE, '4')) {
          pushEff('4', EFFECT_TYPE.SET_TYPE,
            { subtypes: extractedSubtypes, replaceSubtypeCategory: 'creature', keepSupertypes: true, keepTypes: true },
            _enchCtx,
            `Enchanted permanent's subtypes become ${extractedSubtypes.join(' ')}.`);
        }
      } else {
        // "is a [Type]" with explicit type = SET_TYPE (full replacement, supertypes preserved).
        if (!hasTargetedEffect(EFFECT_TYPE.SET_TYPE, '4')) {
          // CR 205.1a: "is a green Elk creature" replaces every card type it had, and the subtypes of those go too; what sets a type
          // after it adds its own again (rulings on Kenrith's Transformation, Eaten by Piranhas; Conor, 2026-12-26).
          const params = { types: extractedTypes, subtypes: extractedSubtypes, keepSupertypes: true };
          pushEff('4', EFFECT_TYPE.SET_TYPE, params, _enchCtx,
            `Enchanted permanent becomes ${[...extractedTypes, ...extractedSubtypes].join(' ')}.`);
        }
      }
    }

    if (extractedAllCreatureTypes &&
        !effects.some(e => e.type === EFFECT_TYPE.ADD_TYPE && e.params.gainsAllCreatureTypes && e.sourceId === sid && !e.selfTarget)) {
      pushEff('4', EFFECT_TYPE.ADD_TYPE, { gainsAllCreatureTypes: true }, _enchCtx, 'Enchanted permanent is every creature type.');
    }

    // Layer 5: Color change (only if colors explicitly mentioned or "colorless")
    if (extractedColors.length > 0 || isColorless) {
      if (isColorAddition) {
        if (!hasTargetedEffect(EFFECT_TYPE.ADD_COLOR, '5') && extractedColors.length > 0) {
          pushEff('5', EFFECT_TYPE.ADD_COLOR, { colors: extractedColors }, _enchCtx,
            `Enchanted permanent gains color${extractedColors.length > 1 ? 's' : ''}: ${extractedColors.join(', ')}.`);
        }
      } else if (!hasTargetedEffect(EFFECT_TYPE.SET_COLOR, '5')) {
        pushEff('5', EFFECT_TYPE.SET_COLOR, { colors: extractedColors }, _enchCtx,
          `Enchanted permanent is ${extractedColors.length ? extractedColors.join(', ') : 'colorless'}.`);
      }
    }

    // Layer 6: Ability removal / granting
    const allReplaceWith = [...abilitiesToGrant, ...quotedAbilities];
    if (hasLoseAbilities || hasLoseAllCreatureTypes) {
      if (!hasTargetedEffect(EFFECT_TYPE.REMOVE_ABILITIES, '6')) {
        pushEff('6', EFFECT_TYPE.REMOVE_ABILITIES,
          { replaceWith: allReplaceWith.length > 0 ? allReplaceWith : undefined,
            losesAllCreatureTypes: hasLoseAllCreatureTypes || undefined },
          _enchCtx,
          `Enchanted permanent${hasLoseAbilities ? ' loses all abilities' : ''}${hasLoseAllCreatureTypes ? ' loses all creature types' : ''}${allReplaceWith.length ? ` and gains: ${allReplaceWith.join(', ')}` : ''}.`);
      }
    } else {
      // A quoted ability read here without its closing period is the one the quoted-grant
      // parser already gave ('… and has "This creature has hexproof as long as it's untapped."').
      // (Nor one the other parser spelled with other capitals: "Double strike", "Double Strike".)
      const _noStop = s => String(s || '').replace(/\.\s*$/, '').toLowerCase();
      for (const ab of allReplaceWith) {
        if (!effects.some(e => e.layer === '6' && _noStop(e.params.ability) === _noStop(ab) && e.sourceId === sid && e.scope === 'targeted')) {
          pushEff('6', EFFECT_TYPE.ADD_ABILITY, { ability: ab }, _enchCtx,
            `Enchanted permanent gains ${ab}.`);
        }
      }
    }

    // Layer 6: Specific ability removal from "loses [keyword]" clauses (not one the "loses …" parser gave: "gets +10/+10 and loses flying",
    // Colossus Hammer)
    specificAbilityRemovals = specificAbilityRemovals.filter(ab => !effects.some(e => e.type === EFFECT_TYPE.REMOVE_ABILITIES && e.scope === 'targeted' &&
      !e.selfTarget && (e.params.specificAbilities || []).some(x => x.toLowerCase() === ab.toLowerCase())));
    if (specificAbilityRemovals.length > 0) {
      pushEff('6', EFFECT_TYPE.REMOVE_ABILITIES,
        { specificAbilities: specificAbilityRemovals }, _enchCtx,
        `Enchanted/Equipped permanent loses ${specificAbilityRemovals.join(', ')}.`);
    }

    // Layer 7b: Set P/T (only if P/T was found)
    if (extractedPT && !hasTargetedEffect(EFFECT_TYPE.SET_PT, '7b')) {
      pushEff('7b', EFFECT_TYPE.SET_PT,
        { power: extractedPT.power, toughness: extractedPT.toughness }, _enchCtx,
        `Enchanted permanent has base P/T ${extractedPT.power}/${extractedPT.toughness}.`);
    }
    // Layer 7b: Set P/T equal to mana value (Animate Artifact, etc.)
    if (extractedUseMV && !extractedPT && !hasTargetedEffect(EFFECT_TYPE.SET_PT, '7b')) {
      pushEff('7b', EFFECT_TYPE.SET_PT, { useMV: true }, _enchCtx,
        `Enchanted permanent has P/T equal to its mana value.`);
    }

    // Attach "as long as" condition to all effects generated from this match
    if (_matchCondition) {
      for (let ei = effectCountBefore; ei < effects.length; ei++) effects[ei].asLongAsCondition = _matchCondition;
    }
    // CR 613: all effects from this enchant-transform ability share a group ID: one continuous effect.
    if (effects.length > effectCountBefore + 1) {
      const _enchGroupId = `${sid}_enchTransform_${effectCountBefore}`;
      for (let ei = effectCountBefore; ei < effects.length; ei++) effects[ei].abilityGroupId = _enchGroupId;
    }
  }

  // (A solved Case's ability that quotes another keeps its own quote marks: Case of the Uneaten Feast.)
  if (_keywordLines.quotes) for (const e of effects) if (e.params && /\x06/.test(e.params.ability || '')) {
    e.params.ability = e.params.ability.replace(/\x06/g, '"');
    if (e.desc) e.desc = e.desc.replace(/\x06/g, '"');
  }

  // Store conditional ability indices on the permanent so the engine can exclude them from the base state, while keeping them
  // visible in the UI for display, as Map<abilityIndex, conditionFunction> so the UI can evaluate the condition. Saga chapter,
  // Class level and Leveler lines are NOT conditional abilities: each has its own display.
  if (_lineConditionMap.size > 0 && permanent.printedAbilities) {
    const condMap = new Map();
    for (const [li, condIdx] of _lineConditionMap) {
      // Exclude saga, class, and leveler lines
      if (_sagaLineThresholds.has(li)) continue;
      if (_classLineThresholds.has(li)) continue;
      if (_levelerLineData.has(li)) continue;
      if (_spacecraftLineData.has(li)) continue;
      if (_sideLines.has(li) || _keywordLines.has(li)) continue;
      // Lines already handled by KNOWN_ABILITY_EFFECTS have their own condition logic (asLongAsCondition), not the generic display path's.
      if (_knownHandledLines.has(li)) continue;
      // Branch lines are not printed ability lines, and a line with an "Otherwise" branch
      // applies one way or the other whatever its condition says.
      if (_branchInfo && (li >= _branchInfo.baseLineCount || _branchInfo.alwaysOnLines.has(li))) continue;
      if (_midAbilityConditions.has(condIdx)) continue;
      // "You may have this creature enter as a copy of …, except …, if it's a creature, …" (Spark Double): the "if" is of the exception.
      if (_isCopyEnablingAbility(permanent.printedAbilities[li] || '')) continue;
      // A mode of a permanent's ability is part of that ability: its condition is the mode's own ("It's a green Dinosaur … for as long as
      // it has a saurian counter on it", Sauron, Dino Devotee), not a condition for the card to have the line. (Once the lines were kept
      // in step, this put the mode itself out of the card's abilities; before, the shift put the other mode out.)
      if (_modalModeLineMap.has(li) && !permanent.isSpell && !permanent.isManualEffect) continue;
      // (What Angelic Arbiter asks of each opponent is no condition for having the ability.)
      if (/^each opponent who cast a spell this turn can't\b/i.test(permanent.printedAbilities[li] || '')) continue;
      if (!permanent.printedAbilities[li]) continue;   // (a copy of a "The same is true for …" line)
      const own = _asLongAsConditions[condIdx];
      // "As long as … has flying, this card has flying. The same is true for …": any one of them.
      const same = _sameIsTrueLines.find(x => x.line === li);
      const conds = !same ? [own] : [own, ...same.special, ...Array.from({ length: same.count }, (_, k) => _asLongAsConditions[_lineConditionMap.get(same.first + k)])].filter(Boolean);
      condMap.set(li, conds.length > 1 ? (state, allStates) => conds.some(c => c(state, allStates)) : own);
    }
    if (condMap.size > 0) {
      permanent._conditionalAbilityIndices = new Set(condMap.keys());
      permanent._conditionalAbilityConditions = condMap;
    }
  }

  // SET_PT effects for leveler P/T brackets: each bracket's P/T override is conditional on level counters being in range.
  if (_isLeveler && _levelerBrackets.length > 0) {
    for (const bracket of _levelerBrackets) {
      if (bracket.power === null || bracket.toughness === null) continue;
      pushEff('7b', EFFECT_TYPE.SET_PT,
        { power: bracket.power, toughness: bracket.toughness },
        { appliesTo: null, scope: 'targeted', selfTarget: true, affectsSelf: true },
        `LEVEL ${_levelRangeTag(bracket.min, bracket.max)}: Set base P/T to ${bracket.power}/${bracket.toughness}.`,
        { asLongAsCondition: _counterRangeCond(permanent.id, 'level', bracket.min, bracket.max) });
    }
  }

  // ADD_ABILITY effects for leveler bracket abilities: each ability line within a bracket is conditional on level counters being
  // in range. These replace the base state abilities that were filtered out.
  if (_isLeveler && _levelerBrackets.length > 0) {
    for (let bIdx = 0; bIdx < _levelerBrackets.length; bIdx++) {
      const bracket = _levelerBrackets[bIdx];
      const _lvlTag = _levelRangeTag(bracket.min, bracket.max);
      for (const [lineIdx, data] of _levelerLineData) {
        if (data.bracket !== bIdx || data.isStructural || data.isPT || data.isLevelUp) continue;
        const abilityText = permanent.printedAbilities[lineIdx];
        if (!abilityText) continue;
        const levelerAbilCond = _counterRangeCond(permanent.id, 'level', bracket.min, bracket.max);
        // Pure-keyword line ("Flying, first strike"; also "protection from X", "ward {N}", "hexproof from X") vs full ability text.
        const kwText = abilityText.trim();
        const kwCandidates = kwText.toLowerCase().split(/\s*,\s*|\s+and\s+/).map(s => s.trim()).filter(Boolean);
        const allKeywords = kwCandidates.every(_isKeywordLikeToken);
        const _selfCondCtx = { appliesTo: null, scope: 'targeted', selfTarget: true, affectsSelf: true };
        if (allKeywords && kwCandidates.length > 0) {
          for (const kw of kwCandidates) {
            pushEff('6', EFFECT_TYPE.ADD_ABILITY,
              { ability: kw.split(' ').map(w => w.charAt(0).toUpperCase() + w.slice(1)).join(' ') },
              _selfCondCtx, `LEVEL ${_lvlTag}: Gain ${kw}.`, { asLongAsCondition: levelerAbilCond });
          }
        } else {
          pushEff('6', EFFECT_TYPE.ADD_ABILITY, { ability: kwText }, _selfCondCtx,
            `LEVEL ${_lvlTag}: Gain ability.`, { asLongAsCondition: levelerAbilCond });
        }
      }
    }
  }

  // Spacecraft station abilities: the creature transformation (ADD_TYPE Creature + SET_PT at creatureThreshold), and for each
  // N+ | ability line the keywords of its ability text (the part after the pipe).
  if (_isSpacecraft && permanent._spacecraftData) {
    const srcId = permanent.id;
    const sData = permanent._spacecraftData;

    // Creature transformation at creatureThreshold
    if (sData.creatureThreshold !== null) {
      const minCharge = sData.creatureThreshold;
      const ctCond = _counterRangeCond(srcId, 'charge', minCharge);
      const _selfCondCtxSC = { appliesTo: null, scope: 'targeted', selfTarget: true, affectsSelf: true };
      pushEff('4', EFFECT_TYPE.ADD_TYPE, { types: ['Creature'] }, _selfCondCtxSC,
        `Station ${minCharge}+: Becomes an artifact creature.`,
        { asLongAsCondition: ctCond });
      // SET_PT uses the card's printed P/T
      if (permanent.printedPower !== null && permanent.printedToughness !== null) {
        pushEff('7b', EFFECT_TYPE.SET_PT,
          { power: permanent.printedPower, toughness: permanent.printedToughness },
          _selfCondCtxSC,
          `Station ${minCharge}+: Base P/T ${permanent.printedPower}/${permanent.printedToughness}.`,
          { asLongAsCondition: ctCond });
      }
    }

    // For each N+ | ability line: ADD_ABILITY effects for its keywords
    for (const [lineIdx, info] of sData.thresholds) {
      const minCharge = info.min;
      const abilityText = info.abilityText;
      if (!abilityText) continue;

      const spacecraftAbilCond = _counterRangeCond(srcId, 'charge', minCharge);

      const kwCandidates = abilityText.toLowerCase().split(/\s*,\s*|\s+and\s+/).map(s => s.trim()).filter(Boolean);
      const allKeywords = kwCandidates.every(_isKeywordLikeToken);

      if (allKeywords && kwCandidates.length > 0) {
        const _selfCondCtxSC2 = { appliesTo: null, scope: 'targeted', selfTarget: true, affectsSelf: true };
        for (const kw of kwCandidates) {
          pushEff('6', EFFECT_TYPE.ADD_ABILITY,
            { ability: kw.split(' ').map(w => w.charAt(0).toUpperCase() + w.slice(1)).join(' ') },
            _selfCondCtxSC2,
            `Station ${minCharge}+: Gain ${kw}.`,
            { asLongAsCondition: spacecraftAbilCond });
        }
      }
      // Non-keyword abilities ("Other creatures you control get +1/+1") make their own effects in the generic parser (the "N+ | " prefix is
      // stripped by em-dash stripping).
    }
  }

  // (Defined ahead of the trait sections below, whose pronouns use it too.) The restriction of the last "target …" before a
  // pronoun effect's position (outside quotes), or null when there is none or it is not a permanent on the battlefield ("return
  // target creature card …. It gains haste": the card is the antecedent, not a permanent yet). (The position can be 0 for an
  // effect read from its sentence alone; then the text must name exactly one target.) Only for a text whose sentence has a pronoun
  // for its subject: "This creature and up to one other target creature each get +3/+3" (Razorgrass Invoker) is the source's own
  // effect. ("Those creatures can't block this turn" after "up to three target creatures" - Wrap in Flames; "Choose target nonland
  // permanent. Until your next turn, it can't attack or block" - Academic Probation: the antecedent's words restrict the target.
  // "Untap target creature you don't control. That creature blocks this turn if able" - Provoke.)
  const _pronounSubjectSentence = /(?:^|[.;]\s*|\n)(?:(?:until end of turn|until your next turn|then|if you do|when you do),?\s+)?(?:it|they|that (?:creature|permanent|land|artifact|enchantment)|those (?:creatures|permanents))\s+(?:also\s+)?(?:gets?|gains?|has|have|becomes?|loses?|is|are|can't|(?:doesn't|don't) untap|(?:attacks?|blocks?|attack or block|attacks or blocks|must be blocked)\b[^.;\n]*?\bif able)\b/i;
  function _pronounAntecedentRestriction(pos) {
    const info = _pronounAntecedentInfo(pos);
    return info ? info.fn : null;
  }
  // The same antecedent, read whole: its restriction (fn) and how many it allows (maxTargets): "deals 1 damage to each of up to
  // two target creatures. Those creatures can't block this turn" (Sparkmage's Gambit) is two targets, not one.
  function _pronounAntecedentInfo(pos, anyVerb) {
    // (Of a Saga's chapter: its own line, no other chapter's target.)
    const lineAt = _onSagaChapterLine(pos) ? oracle.lastIndexOf('\n', pos - 1) + 1 : 0;
    // (anyVerb: the caller has read the pronoun's sentence itself — "It phases out.")
    if (!anyVerb && !_pronounSubjectSentence.test(oracle.replace(/["“][^"”]*["”]/g, '""'))) return null;
    // (A count too: "Tap X target creatures. They don't untap …" — Plant Tadpoles, X read as 2.)
    const _targetRe = /\b((?:(?:up to \w+|another|other|one|two|three|four|five|six|seven|eight|nine|ten|\d+)\s+)*target\s+[^.;"\n]+)/gi;
    const masked = oracle.replace(/["“][^"”]*["”]/g, (q) => ' '.repeat(q.length));
    let hits = pos ? [...masked.slice(lineAt, pos).matchAll(_targetRe)] : [];
    if (!hits.length) {
      if (lineAt) return null;
      hits = [...masked.matchAll(_targetRe)];
      if (hits.length !== 1) return null;
    }
    let phrase = hits[hits.length - 1][1]
      // "… and gain control of it", "… and untap it", ", where X is …": what is done to it.
      .replace(/,?\s+(?:and|then)\s+(?:gain|gains|untap|untaps|tap|taps|put|puts|attach|it|that|you|return|exile|destroy|sacrifice|draw|create)\b.*$/i, '')
      .replace(/,\s+(?:where|then)\b.*$/i, '')
      // "… on target creature you control if its power is 4 or greater. Then that creature gets +1/+1 …" (Ent's Fury): when, not which.
      .replace(/,?\s+if\b.*$/i, '')
      // "Tap up to one target creature … and goad it" (Reverend Mother Jessica): read up to the pronoun's own verb, the "and" before it.
      .replace(/,?\s+(?:and|then)\s*$/i, '')
      // "Gain control of target creature until end of turn": how long, not which creature.
      .replace(/\s+(?:until|for as long as|this turn|during)\b.*$/i, '')
      .replace(/\s+face (?:down|up)$/i, '')
      // "Double target creature's power and it gains first strike" (Legion Leadership), "… That creature must be blocked" (Neyith): the
      // creature, not its power ("power" read as a required subtype left the picker empty).
      .replace(/['’]s\s+(?:base\s+)?(?:power|toughness)\b.*$/i, '')
      // "Choose target non-Wall creature the active player has controlled continuously since the beginning of the turn. That creature
      // attacks …" (Norritt): any player's, as in buildAppliesToFromText.
      .replace(/\s+the active player\b.*$/i, '').trim();
    // The predicate is not the target's words: "Until end of turn, target creature gets +1/+1 for each creature you control and
    // gains trample. It must be blocked this turn if able" (King Harald's Revenge: any creature). Nor is a player before it: "Target
    // player gains control of up to three target nonattacking creatures …. They block this turn if able" (Domineering Will).
    const lastTarget = [...phrase.matchAll(/\b(?:(?:up to \w+|another|other|one|two|three|four|five|six|seven|eight|nine|ten|\d+)\s+)*target\s/gi)].pop();
    if (lastTarget) phrase = phrase.slice(lastTarget.index);
    phrase = phrase
      .replace(/\s+(?:gets?|gains?|has|have|becomes?|loses?|can(?:'t)?|attacks?|blocks?|must|deals?|fights?)\b.*$/i, (m, off, str) => /\b(?:that|which|who)$/i.test(str.slice(0, off)) ? m : '').trim();
    // "Return target creature card with mana value 3 or less from your graveyard to the battlefield. It gains …" (Can't Stay Away): the card as the
    // permanent it became.
    const _returned = _returnedCardTargetPhrase(phrase);
    if (_returned) {
      const info = buildAppliesToFromText(_returned);
      return info && info.isTargeted && typeof info.fn === 'function' ? info : null;
    }
    // ("Tap target creature that player controls" — Somnophore: a creature, of the player dealt damage.)
    // ("… an opponent controls with power 1 or less": the controller words, then the target's own.)
    if (/\b(?:player|opponent|spell|card|cards|ability)\b/i.test(phrase.replace(/(?:\b(?:an? )?opponents? controls?|\byou (?:don't )?control|\b(?:that|defending) player controls?)(?=\s+with\b[^]*$|$)/i, ''))) return null;
    const info = buildAppliesToFromText(phrase);
    return info && info.isTargeted && typeof info.fn === 'function' ? info : null;
  }

  // --- Trait parsing: goaded, suspected, detained, and similar status traits ---
  // "goads target creature", "suspect it", "becomes goaded", "is goaded", "[filter] are goaded", "[filter] becomes suspected",
  // "detain target creature" (CR 701.35: until that player's next turn it can't attack or block and its activated abilities can't
  // be activated; kept as "Detained by Player 1", like goad).
  const TRAIT_KEYWORDS = {
    'goaded': 'Goaded', 'goad': 'Goaded', 'goads': 'Goaded',
    'suspected': 'Suspected', 'suspect': 'Suspected', 'suspects': 'Suspected',
    'detain': 'Detained', 'detains': 'Detained',
  };
  // "[filter] is/are/becomes goaded/suspected" ("that creature is also goaded" - Hot Pursuit)
  const traitStateRegex = /\b(.+?)\s+(?:is|are|becomes?)\s+(?:also\s+)?(goaded|suspected)\b/gi;
  let traitStateMatch;
  while ((traitStateMatch = traitStateRegex.exec(oracle)) !== null) {
    // The subject is the last clause before the verb, not the sentences in front of it ("You may have an opponent gain control of
    // it. It is goaded …" - Vislor Turlough - goaded every permanent the opponents control). "Equipped creature gets +2/+0 and is
    // goaded" (Bloodthirsty Blade): the subject ends at its first verb (read as a filter, "equipped creature gets +2/+0 and" goaded
    // every Equipped creature on the board).
    let filterText = traitStateMatch[1].trim().split(/\."?\s+|,\s+/).pop().trim();
    if (/\s+and$/i.test(filterText)) filterText = filterText.replace(/\s+(?:gets?|gains?|has|have|loses?|can't|can|becomes?|is|are)\b.*$/i, '');
    // "Enchanted creature is a black Dragon with …, has flying and deathtouch, and is goaded" (Eye of Nidhogg): the clause has no subject of
    // its own but "and"; it is the attached permanent the sentence opened with (it goaded every permanent).
    if (/^and$/i.test(filterText)) {
      const opener = traitStateMatch[1].trim().split(/\.\s+/).pop().match(/^(?:enchanted|equipped|fortified)\s+[a-z]+\b(?=\s)/i);
      if (opener) filterText = opener[0];
    }
    // "Enchanted creature gets +2/+2 and can't become suspected" (Airtight Alibi) is no suspecting: a rule kept as the permanent's trait,
    // which stops a later suspect effect (applyEffect).
    const traitDenied = traitStateMatch[1].match(/^(.*?)\s+(?:gets? [^.]*? and )?(?:can't|cannot)$/i);
    if (traitDenied) {
      const built = buildAppliesToFromText(traitDenied[1].trim().split(/\.\s+/).pop());
      pushEff('6', EFFECT_TYPE.ADD_ABILITY, { ability: `Can't become ${traitStateMatch[2].toLowerCase()}`, isTrait: true, traitOnly: true },
        built.isTargeted ? { appliesTo: null, scope: 'targeted', selfTarget: false } : { appliesTo: built.fn, scope: 'global', selfTarget: !!built.isSelf },
        `${traitDenied[1].trim()} can't become ${traitStateMatch[2].toLowerCase()}.`, { _oraclePos: traitStateMatch.index });
      continue;
    }
    const traitName = TRAIT_KEYWORDS[traitStateMatch[2].toLowerCase()];
    if (!traitName) continue;
    // "if this creature is suspected, …" is a condition, not a grant.
    if (/^(?:if|as long as|unless|while|when|whenever)\b/i.test(filterText)) continue;
    const traitStatePos = traitStateMatch.index + traitStateMatch[0].lastIndexOf(filterText);
    // 'That token has enchant creature and "Enchanted creature gets +2/+2 and is goaded."' (The Rani): the token's ability, not the card's.
    const _traitLineStart = oracle.lastIndexOf('\n', traitStatePos) + 1;
    if ((oracle.slice(_traitLineStart, traitStateMatch.index + traitStateMatch[0].length).split('"').length - 1) % 2) continue;
    // "… each opponent creates a token that's a copy of it. The tokens are goaded for the rest of the game" (Life of the Party, Rendmaw, The
    // War Games): the tokens just created, which the site does not make, never every token.
    if (/^(?:the|those) tokens?$/i.test(filterText) && /\bcreates?\b/i.test(oracle.slice(_traitLineStart, traitStatePos))) continue;
    // Said in a triggered or activated ability, it waits for the ability to be fired, as "goad …" does.
    if (!permanent.isSpell && !permanent.isManualEffect && (_isInTriggeredSentence(traitStatePos) || _isInActivatedEffect(traitStatePos))) continue;
    // "Kang and that creature are goaded" (Kang, Suspicious Captain, fired): the card itself, and the target chosen before.
    const selfAndTarget = filterText.match(/^this (?:card|creature|permanent) and ((?:that|(?:another )?target) .+)$/i);
    if (selfAndTarget) {
      const cond = _getConditionForPos(traitStatePos), info = (_pronounAntecedentInfo(traitStatePos, true) || {}).fn;
      const both = [[{ appliesTo: null, scope: 'targeted', selfTarget: false }, { _sourceHalf: true }],
        [{ appliesTo: null, scope: 'targeted', selfTarget: false }, { targetRestriction: info || null }]];
      for (const [ctx, extra] of both) {
        const eff = pushEff('6', EFFECT_TYPE.ADD_ABILITY, { ability: traitName, isTrait: true, traitOnly: true }, ctx, `${filterText} are ${traitName.toLowerCase()}.`,
          { _oraclePos: traitStatePos, ...extra });
        if (cond) eff.asLongAsCondition = cond;
      }
      continue;
    }
    const traitStateCond = _getConditionForPos(traitStatePos);
    const traitStateDesc = `${filterText} ${traitStateMatch[0].includes('are') ? 'are' : 'is'} ${traitName.toLowerCase()}.`;
    // "Suspect target creature an opponent controls. As long as this enchantment remains on the battlefield, that creature is also
    // goaded." (Hot Pursuit, fired): "that creature" is written out as the target's words, naming the same target, not every such creature.
    const _sameTarget = (permanent.isSpell || permanent.isManualEffect) && /^target\s/i.test(filterText) &&
      oracle.slice(0, traitStatePos).toLowerCase().includes(filterText.toLowerCase());
    if (_sameTarget || /^(?:it|that (?:creature|permanent))$/i.test(filterText)) {
      // A pronoun: in a permanent's own ability it waits for the ability to be fired. Fired (or in a spell) it is the target already
      // named, or with no target the ability's source, which _pinAbilityEffectsToSource fills in.
      const _chapter = _onSagaChapterLine(traitStatePos);
      if (!permanent.isSpell && !permanent.isManualEffect && !_chapter) continue;
      const named = /\btarget\b/i.test(oracle.slice(_chapter ? _traitLineStart : 0, traitStatePos));
      if (_chapter && !named) continue;
      const eff = pushEff('6', EFFECT_TYPE.ADD_ABILITY, { ability: traitName, isTrait: true, traitOnly: true },
        { appliesTo: null, scope: 'targeted', selfTarget: false }, traitStateDesc, { _oraclePos: traitStatePos });
      if (named) { eff.targetRestriction = _pronounAntecedentRestriction(traitStatePos) || (() => true); eff._pronounTarget = true; }
      if (traitStateCond) eff.asLongAsCondition = traitStateCond;
      continue;
    }
    // "Target creature an opponent controls is goaded" (Immortal Obligation, as _nameTheCardPut says it): that one, not every such creature.
    const pickedOne = (permanent.isSpell || permanent.isManualEffect) && /^target\s/i.test(filterText) && buildAppliesToFromText(filterText);
    if (pickedOne && pickedOne.isSpellTarget) {
      const eff = pushEff('6', EFFECT_TYPE.ADD_ABILITY, { ability: traitName, isTrait: true, traitOnly: true },
        { appliesTo: null, scope: 'targeted', selfTarget: false }, traitStateDesc, { _oraclePos: traitStatePos, targetRestriction: pickedOne.fn || null, _pronounTarget: true });
      if (traitStateCond) eff.asLongAsCondition = traitStateCond;
      continue;
    }
    // "Creatures your opponents control with power less than Baeloth Barrityl's power are goaded": measured against the source.
    const vsSource = _sourceComparedSubject(filterText, permanent);
    const { fn, desc: filterDesc } = vsSource || buildAppliesToFromText(filterText);
    // "Enchanted creature is goaded" (The Sound of Drums): the permanent it is attached to, like every other "enchanted creature"
    // effect, not a filter (which held for every permanent, so the Aura goaded the whole board with nothing attached).
    const attachedSubject = /^(?:enchanted|equipped|fortified)\s+[a-z]+$/i.test(filterText);
    const eff = pushEff('6', EFFECT_TYPE.ADD_ABILITY,
      { ability: traitName, isTrait: true, traitOnly: true },
      attachedSubject ? { appliesTo: null, scope: 'targeted', selfTarget: false }
        // ("Other creatures with the same name as this creature are goaded", Mocking Doppelganger: not the card itself.)
        : { appliesTo: fn, scope: fn ? 'global' : 'targeted', selfTarget: !fn, ...(fn && !detectSelfAffect(traitStateMatch[1]) ? { affectsSelf: false } : {}) },
      `${traitStateDesc} ${filterDesc}`,
      { _oraclePos: traitStateMatch.index });
    if (vsSource) eff._judgedAfterPT = true;
    // (Or how long it is goaded: "… are goaded for as long as you control this creature" — Kang, Suspicious Captain.)
    if (traitStateCond && (traitStateCond._toggle || traitStateCond._lasts)) eff.asLongAsCondition = traitStateCond;
  }
  // "All suspected creatures are no longer suspected" (Absolving Lammasu), "this creature is no longer suspected" (Frantic Scapegoat), "it becomes
  // no longer suspected" (Deadly Complication), "each creature you control is no longer goaded" (Serene Sleuth): what ended the trait, done as the
  // spell or ability resolves (params.endsTrait; applyEffect).
  const traitEndRegex = /(?:^|[.,\n:]\s*)(?:then\s+)?(you may have\s+)?([^.,\n:"]+?)(?:\s+(?:is|are|becomes?)|'s|'re)\s+no\s+longer\s+(suspected|goaded)\b/gi;
  let traitEndMatch;
  while ((permanent.isSpell || permanent.isManualEffect) && (traitEndMatch = traitEndRegex.exec(oracle)) !== null) {
    const who = traitEndMatch[2].trim(), traitName = capitalizeFirst(traitEndMatch[3].toLowerCase());
    const pos = traitEndMatch.index + traitEndMatch[0].indexOf(who);
    if ((oracle.slice(0, pos).split('"').length - 1) % 2) continue;
    const isPronoun = /^(?:it|that (?:creature|permanent))$/i.test(who), isSelf = /^(?:~|this [a-z]+)$/i.test(who);
    const attached = /^(?:enchanted|equipped|fortified)\s+[a-z]+$/i.test(who);
    const built = isPronoun || isSelf || attached ? {} : buildAppliesToFromText(who);
    const eff = pushEff('6', EFFECT_TYPE.ADD_ABILITY, { ability: `No longer ${traitName.toLowerCase()}`, isTrait: true, traitOnly: true, endsTrait: traitName },
      built.fn && !built.isTargeted ? { appliesTo: built.fn, scope: 'global', selfTarget: false } : { appliesTo: null, scope: 'targeted', selfTarget: false },
      `${capitalizeFirst(who)} is no longer ${traitName.toLowerCase()}.`, { _oraclePos: pos });
    if (built.isTargeted) _applyTargetInfo(eff, built, built.fn);
    // ("You may suspect another creature. If you do, this creature is no longer suspected": its own half beside the one picked.)
    if (isSelf) eff._sourceHalf = true;
    if (isPronoun && /\btarget\b/i.test(oracle.slice(0, pos))) { eff.targetRestriction = _pronounAntecedentRestriction(pos) || (() => true); eff._pronounTarget = true; }
    // ("You may have it become no longer suspected", after a counter is put on it: asked.)
    const asked = traitEndMatch[1] && _askStatic(`It becomes no longer ${traitName.toLowerCase()}`);
    const cond = (asked && _parseCondition(asked)) || _getConditionForPos(pos);
    if (cond) eff.asLongAsCondition = cond;
  }
  // "Target Mount you control becomes saddled until end of turn" (Guidelight Matrix): the same Saddled trait the Saddle ability sets.
  // Only for a target of a spell or fired ability ("as long as this creature is saddled" is a condition, not a grant).
  if (permanent.isManualEffect || permanent.isSpell) {
    const saddledRegex = /\b((?:another\s+)?target\s+[^.,"]+?)\s+becomes\s+saddled\b/gi;
    let saddledMatch;
    while ((saddledMatch = saddledRegex.exec(oracle)) !== null) {
      const { fn, desc: filterDesc, isSpellTarget } = buildAppliesToFromText(saddledMatch[1].trim());
      if (!isSpellTarget) continue;
      const eff = pushEff('6', EFFECT_TYPE.ADD_ABILITY, { ability: 'Saddled', isTrait: true },
        { appliesTo: null, scope: 'targeted', selfTarget: false },
        `${saddledMatch[1].trim()} becomes saddled. ${filterDesc}`,
        { _oraclePos: saddledMatch.index, targetRestriction: fn || null });
      const cond = _getConditionForPos(saddledMatch.index);
      if (cond) eff.asLongAsCondition = cond;
    }
  }
  // Pattern: "goad/goads/suspect/suspects/detain/detains [target/filter]"
  const traitVerbRegex = /\b(goads?|suspects?|detains?)\s+(?!counters?\b)(.+?)(?:\.|,|$)/gi;
  let traitVerbMatch;
  while ((traitVerbMatch = traitVerbRegex.exec(oracle)) !== null) {
    const verb = traitVerbMatch[1].toLowerCase();
    const traitName = TRAIT_KEYWORDS[verb];
    if (!traitName) continue;
    // 'gains "When this creature dies, return it … and suspect it."' (Presumed Dead): the verb belongs to the ability being granted.
    if ((oracle.slice(0, traitVerbMatch.index).match(/"/g) || []).length % 2) continue;
    const targetText = traitVerbMatch[2].trim();
    const _traitBuilt = buildAppliesToFromText(targetText);
    const { fn, desc: filterDesc, isSpellTarget } = _traitBuilt;
    // "Suspect enchanted creature" (Incriminating Impetus, fired): the one the Aura is on; the filter holds for every permanent.
    const attachedObject = _traitBuilt.isTargeted && !isSpellTarget && /^(?:enchanted|equipped|fortified)\s/i.test(targetText);
    // A pronoun or target in a permanent's own triggered or activated ability is goaded when the ability is fired, not statically
    // ("At the beginning of combat …, … Goad that creature." - Kitt Kanto, Mayhem Diva, goaded every creature while on the battlefield;
    // "When this creature enters, suspect it." - Barbed Servitor - fired, suspects its source; any object but a target: "you may suspect
    // one of the other creatures" - Frantic Scapegoat; a target too: "detain target creature an opponent controls" - Azorius Arrester,
    // "goad target creature that player controls" - Alela, Cunning Conqueror - gave the unfired card a target picker of its own).
    if (!permanent.isSpell && !permanent.isManualEffect &&
        (_isInTriggeredSentence(traitVerbMatch.index) || _isInActivatedEffect(traitVerbMatch.index))) continue;
    const eff = pushEff('6', EFFECT_TYPE.ADD_ABILITY,
      { ability: traitName, isTrait: true, traitOnly: true },
      { appliesTo: attachedObject ? null : fn, scope: fn && !attachedObject ? 'global' : 'targeted', selfTarget: false },
      attachedObject ? `${targetText.charAt(0).toUpperCase() + targetText.slice(1)} is ${traitName.toLowerCase()}.` : `${verb} ${targetText}. ${filterDesc}`,
      { _oraclePos: traitVerbMatch.index });
    // ("Goad up to X target creatures your opponents control" — Death Kiss: a picker of X.)
    if (isSpellTarget) _applyTargetInfo(eff, _traitBuilt, fn);
    else if ((permanent.isManualEffect || permanent.isSpell || _onSagaChapterLine(traitVerbMatch.index)) && /^(?:it|them|(?:that|those)\s+\w+)$/i.test(targetText)) {
      // "Untap and goad that creature" (Besmirch): the creature already named, not every creature.
      eff.scope = 'targeted';
      eff.appliesTo = null;
      // ("Up to three target creatures can't block this turn. Goad them." - Coronation of Chaos: "them" names no kind of permanent,
      // its filter held for none and emptied the picker. The target's own words restrict it.)
      // "Tap up to one target creature that player controls with lesser power and goad it" (Reverend Mother Jessica): the pronoun's
      // antecedent restricts it (the picker offered that opponent's every creature, whatever its power).
      // ("Tap up to two target creatures. Goad those creatures": as many as those.)
      const _ante = _pronounAntecedentInfo(traitVerbMatch.index, true);
      eff.targetRestriction = /^(?:it|them)$/i.test(targetText) ? (_ante ? _ante.fn : null) : (_ante && _ante.fn) || fn || null;
      if (/^(?:them|those\s)/i.test(targetText) && _ante && _ante.maxTargets > 1) { eff.maxTargets = _ante.maxTargets; eff.targetIds = []; }
      eff._pronounTarget = true; // never a target slot of its own (Kitt Kanto, Mayhem Diva)
    }
    // A condition on its line gates it like any other effect ("When you do, … Goad that creature." behind the toggle - Kitt Kanto).
    const traitVerbCond = _getConditionForSentence(traitVerbMatch.index);
    if (traitVerbCond) eff.asLongAsCondition = traitVerbCond;
  }

  // --- Attaching, in a fired ability ---
  // "When this Equipment enters, attach it to target creature you control" (Embercleave), "{1}{W}: Attach this Aura to target
  // creature you control" (Felidar Umbra), "Attach target Equipment you control to target creature you control" (Brass Squire),
  // a spell's "Attach target Aura you control to target creature" (Aura Finesse). Attaching is done, not kept: each target is a
  // marker (_attachMarker) that applies to nothing and only gives the ability its pickers; Battlefield.setTarget / setSlottedTarget
  // attach the permanent once they are picked (_applyFiredAttach). "It" is the ability's source only when the trigger names it
  // ("When this Equipment enters", not "Whenever an Equipment you control enters" - Sigarda's Aid) or the ability makes it an Aura
  // first (the Licids). A token the ability makes ("create a Role token and attach it") is not read.
  // A condition on the line ("if the gift was promised", "When you do") gets no toggle: attaching is done only once a target is picked.
  if (permanent.isTriggeredAbility || permanent.isActivatedAbility || permanent.isSpell) {
    const _attSrc = Battlefield.getPermById(permanent.abilitySourceId);
    const _attSubs = (_attSrc && (_attSrc._copied ? _attSrc._copied.card.subtypes : _attSrc.isFaceDown ? _attSrc._originalSubtypes : _attSrc.printedSubtypes)) || [];   // (Turned face down since it was fired: Embercleave.)
    const _attFull = String(permanent.abilityFullText || '');
    const _becomesAura = /\bbecomes an aura\b/i.test(oracle);
    const _attIsAttachment = _attSubs.includes('Equipment') || _attSubs.includes('Aura') || _becomesAura;
    const _attNames = _attSrc ? [_attSrc.name, _attSrc.name.split(',')[0]].filter(n => n && n.length > 2) : [];
    const _attEsc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const _attSelfRe = new RegExp('^(?:this (?:equipment|aura|artifact|card|creature|permanent)|~' +
      _attNames.map(n => '|' + _attEsc(n)).join('') + ')$', 'i');
    // A trigger whose own subject is the source ("When Mithril Coat enters", "When this Equipment is turned face up", "Whenever
    // equipped creature dies"; after an ability word: "A Test of Your Reflexes! — When this Equipment enters" - Magitek Scythe).
    const _attCond = permanent.isTriggeredAbility ? (_stripAbilityWord(_attFull).match(/^(?:when|whenever|at)\b([^,]*)/i) || [])[1] || '' : '';
    const _attCondIsSelf = new RegExp('^\\s*(?:this (?:equipment|aura|artifact|card|creature|permanent)|~' +
      _attNames.map(n => '|' + _attEsc(n)).join('') + ')\\s+(?:enters|is turned face up)\\b', 'i').test(_attCond);
    const attachRegex = /\battach\s+(it|this\s+[a-z]+|~|(?:up to one\s+)?target\s+(?:aura|equipment|aura or equipment)\b[^.;]*?|[A-Z][^.;]*?)\s+to\s+((?:up to one\s+)?(?:another\s+)?target\s+[^.;]+?)\s*(?=[.;]|$)/gi;
    let attM;
    const _mkAttach = (role, words, pos, desc, extra) => {
      const built = buildAppliesToFromText('target ' + words);
      const eff = pushEff('7c', EFFECT_TYPE.MODIFY_PT, { power: 0, toughness: 0 }, { appliesTo: null, scope: 'targeted', selfTarget: false }, desc,
        { _oraclePos: pos, _attachMarker: role, ...extra });
      eff.targetRestriction = built.fn || null;
      return eff;
    };
    // The Equipment "it" / "that Equipment" / "one of them" is: the one whose entering triggered the ability (Sigarda's Aid, Hammer of Nazahn),
    // or a card the ability puts onto the battlefield (Stonehewer Giant, Armored Skyhunter), which the player adds. Chosen, not targeted.
    const _attEntrant = (at) => /\b(?:an|another) Equipment you control enters$/i.test(_attCond.trim()) ||
      /\b(?:Equipment|artifact) cards?\b[^"]*\b(?:onto|to) the battlefield\b/i.test(oracle.slice(0, at));
    const _mkEntrant = (pos, extra) => _mkAttach('attachment', 'Equipment you control', pos, 'The Equipment to attach.', { _notTargeted: true, ...extra });
    while ((attM = attachRegex.exec(oracle)) !== null) {
      if ((oracle.slice(0, attM.index).match(/"/g) || []).length % 2) continue;
      const what = attM[1].trim(), toText = attM[2].trim();
      if (/^(?:up to one\s+)?(?:another\s+)?target\s+(?:player|opponent|permanent or player)\b/i.test(toText)) continue;
      const toBuilt = buildAppliesToFromText(toText);
      if (!toBuilt.isSpellTarget) continue;
      const mkMarker = (built, text, role, pos) => {
        const eff = pushEff('7c', EFFECT_TYPE.MODIFY_PT, { power: 0, toughness: 0 },
          { appliesTo: null, scope: 'targeted', selfTarget: false },
          role === 'attach' ? `Attach ${what.replace(/^up to one\s+/i, '')} to ${text}.` : `The ${text.replace(/^(?:up to one\s+)?target\s+/i, '')} to attach.`,
          { _oraclePos: pos, _attachMarker: role });
        eff.targetRestriction = built.fn || null;
        return eff;
      };
      if (/^(?:up to one\s+)?target\b/i.test(what)) {
        // "Attach target Equipment you control to target creature you control": the first picker is
        // the Aura or Equipment, the second what it is attached to.
        const whatBuilt = buildAppliesToFromText(what);
        if (!whatBuilt.isSpellTarget) continue;
        mkMarker(whatBuilt, what, 'attachment', attM.index);
        const toEff = mkMarker(toBuilt, toText, 'attach', attM.index + attM[0].indexOf(toText));
        // ("… to that creature", the one that entered: Kemba, Kha Enduring. A pick, but no target: _attachEntrantWords.)
        if ((permanent._guessedTargetSubjects || []).some(g => toText.toLowerCase() === 'target ' + g)) toEff._notTargeted = true;
        continue;
      }
      const isSelf = /^it$/i.test(what) ? (_attIsAttachment && (permanent.isActivatedAbility || _attCondIsSelf || _becomesAura)) : (_attIsAttachment && _attSelfRe.test(what));
      const entrant = !isSelf && /^(?:it|that equipment)$/i.test(what) && _attEntrant(attM.index);
      if (!isSelf && !entrant) continue;
      if (entrant) _mkEntrant(attM.index);
      mkMarker(toBuilt, toText, 'attach', attM.index + (entrant ? attM[0].indexOf(toText) : 0));
    }
    // "Attach this Equipment to the Samurai or Warrior you control attacking alone" (Ancestral Katana, as _addAbilityPseudo writes it): no
    // picker, as there is one such creature or none (_attachGroup; _attachGroupMember finds it).
    const attachAloneRe = /\battach\s+(this\s+[a-z]+|~)\s+to\s+the\s+([^.;]+?\s+attacking\s+alone)\s*(?=[.;]|$)/gi;
    while ((attM = attachAloneRe.exec(oracle)) !== null) {
      if (!_attIsAttachment || !_attSelfRe.test(attM[1])) continue;
      const built = buildAppliesToFromText('each ' + attM[2]);
      if (!built.fn) continue;
      pushEff('7c', EFFECT_TYPE.MODIFY_PT, { power: 0, toughness: 0 },
        { appliesTo: built.fn, scope: 'global', selfTarget: false },
        `Attach ${attM[1]} to the ${attM[2]}.`,
        { _oraclePos: attM.index, _attachMarker: 'attach', _attachGroup: true });
    }
    // "Gain control of target Equipment an opponent controls until end of turn. Attach it to this creature." (Ogre Geargrabber): the
    // target named before is attached to the ability's source. One marker, the same pick as that target (_pronounTarget: no picker).
    const attachToSelfRe = /\battach\s+(?:it|that (?:equipment|aura))\s+to\s+([^.;]+?)\s*(?=[.;]|$)/gi;
    while ((attM = attachToSelfRe.exec(oracle)) !== null) {
      if ((oracle.slice(0, attM.index).match(/"/g) || []).length % 2) continue;
      if (!_attSrc || !_attSelfRe.test(attM[1].trim())) continue;
      const onlyEquipment = /\bif (?:that|target) artifact is an equipment, attach it to\b/i.test(String(card.oracle_text || ''));
      const tm = oracle.slice(0, attM.index).match(onlyEquipment ? /.*\bcontrol of (target\s+artifact\b[^.;]*?)(?=\s+until\b|[.;]|$)/i : /.*\b(target\s+(?:equipment|aura)\b[^.;]*?)(?=\s+until\b|[.;]|$)/i);
      // (A card put or returned onto the battlefield — Auriok Survivors, The Invincible Iron Man — is added by the player and then chosen.)
      if (!tm || /\bcards?\b/i.test(tm[1])) {
        if (_attEntrant(attM.index)) { _mkEntrant(attM.index, { _attachToSource: true }); permanent._nonTargetingSelection = true; }
        continue;
      }
      const whatBuilt = buildAppliesToFromText(tm[1]);
      if (!whatBuilt.isSpellTarget) continue;
      const eff = pushEff('7c', EFFECT_TYPE.MODIFY_PT, { power: 0, toughness: 0 },
        { appliesTo: null, scope: 'targeted', selfTarget: false },
        `Attach ${tm[1].replace(/^target\s+/i, 'the ')} to ${attM[1].trim()}.`,
        { _oraclePos: attM.index, _attachMarker: 'attachment', _attachToSource: true, _pronounTarget: true });
      eff.targetRestriction = whatBuilt.fn || null;
      // ("If that artifact is an Equipment, attach it to this creature": Thieving Skydiver.)
      if (onlyEquipment) eff._attachOnlyEquipment = true;
    }
    // Where it goes is chosen as the ability resolves: "attach this Aura to a creature you control" (Breath of Fury), "to a land of their choice"
    // (Kudzu), "attach it to a creature you control, then shuffle" (Stonehewer Giant), "attach target Aura attached to a creature to another
    // creature" (Crown of the Ages), "… to another permanent with the same controller / of that type / it can enchant" (_attachRel). "Attach all
    // Auras enchanting target permanent to …" (Glamer Spinners) and "all Auras and Equipment that were attached to it, then attach them to
    // another creature" (Fumble) take what is on one permanent ('from').
    const attachToOneRe = /\battach(?:es)?\s+(it|them|that\s+[Ee]quipment|one\s+of\s+them|this\s+\w+|~|target\s+[Aa]ura(?:\s+that(?:['\u2019]s|\s+is))?\s+attached\s+to\s+a\s+[a-z ]+?|all\s+[Aa]uras\s+enchanting\s+target\s+permanent)\s+to\s+(an?|another)\s+((?:creature|land|permanent|[A-Z][\w'-]+)\b[^.;,"]*)/g;
    while ((attM = attachToOneRe.exec(oracle.replace(/\bAttach\b/g, 'attach'))) !== null) {
      const before = oracle.slice(0, attM.index), what = attM[1];
      if ((before.match(/"/g) || []).length % 2 || /\b(?:creates?|manifests?|cloaks?|amass(?:es)?)\b|\bfor each\b[^.]*$/i.test(before) || /\bcards?\b/i.test(attM[3])) continue;
      const rel = { other: /^another$/i.test(attM[2]), sameController: /\bwith the same controller\b/i.test(attM[3]) };
      const ofType = /\bof that type\b/i.test(attM[3]) && /\bto a ([a-z]+) or ([a-z]+)$/i.exec(what);
      if (ofType) rel.types = [capitalizeFirst(ofType[1]), capitalizeFirst(ofType[2])];
      const words = attM[3].replace(/\s+(?:with the same controller|of that type|it can enchant|of their choice)\b.*$/i, '').trim();
      const toPos = attM.index + attM[0].indexOf(attM[2] + ' ' + attM[3]);
      const toDesc = `The ${words} to attach to.`, toExtra = { _notTargeted: true, _attachRel: rel, _pickLabel: capitalizeFirst(words.replace(/\s+you\s+control$/i, '')) };
      if (/^all\b/i.test(what)) {
        _mkAttach('from', 'permanent', attM.index, 'The permanent the Auras are on.', { _attachKinds: ['Aura'] });
      } else if (/^them$/i.test(what)) {
        const on = /\btarget\s+([^.;"]+?)\s+to its owner's hand\b[^"]*\ball auras and equipment that were attached to it\b/i.exec(before);
        if (!on) continue;
        _mkAttach('from', on[1], on.index, `The ${on[1]} they were attached to.`, { _attachKinds: ['Aura', 'Equipment'] });
      } else if (/^target\b/i.test(what)) {
        _mkAttach('attachment', what.replace(/^target\s+/i, ''), attM.index, 'The Aura to attach.');
      } else if (/^(?:this\b|~)/i.test(what) ? _attIsAttachment && _attSelfRe.test(what) : /^it$/i.test(what) && _attIsAttachment && (_attCondIsSelf || _becomesAura)) {
        // (Its only pick, and no target.)
        permanent._nonTargetingSelection = true;
      } else {
        const aura = /^it$/i.test(what) && /\btarget\s+(aura\s+that(?:['\u2019]s|\s+is)\s+attached\s+to\s+a\s+permanent)\b/i.exec(before);
        if (aura) _mkAttach('attachment', aura[1], attM.index, 'The Aura to attach.', { _pronounTarget: true });
        else if (_attEntrant(attM.index)) _mkEntrant(attM.index);
        else continue;
      }
      _mkAttach('attach', words, toPos, toDesc, toExtra);
    }
    // "You may attach all Equipment attached to that creature to this card" (Rhuk): the creature is the trigger's, chosen.
    const attachAllOnRe = /\battach\s+all\s+(equipment|auras)\s+attached\s+to\s+that\s+creature\s+to\s+([^.;"]+?)\s*(?=[.;]|$)/gi;
    while ((attM = attachAllOnRe.exec(oracle)) !== null) {
      if (!_attSrc || !_attSelfRe.test(attM[2])) continue;
      _mkAttach('from', /\byou control\b/i.test(_attCond) ? 'creature you control' : 'creature', attM.index, 'The creature they are attached to.',
        { _attachKinds: [/^aura/i.test(attM[1]) ? 'Aura' : 'Equipment'], _attachToSource: true, _notTargeted: true, _pickLabel: 'Creature' });
      permanent._nonTargetingSelection = permanent._excludeAbilitySource = true;
    }
    // "Choose target creature you control and target Equipment. … Attach it to the chosen creature." (Stolen Uniform)
    const attachChosen = /\bchoose\s+target\s+([^.;"]+?)\s+and\s+target\s+(equipment|aura)\b[^"]*?\battach it to the chosen creature\b/i.exec(oracle);
    if (attachChosen) {
      _mkAttach('attach', attachChosen[1], attachChosen.index, `The ${attachChosen[1]} to attach to.`);
      _mkAttach('attachment', attachChosen[2], attachChosen.index + attachChosen[0].indexOf(attachChosen[2]), `Attach ${attachChosen[2]} to it.`, { _pronounTarget: true });
    }
    // "Attach up to one target Equipment you control to it" (Cloud, Ex-SOLDIER; "to her", Amy Rose; "to this card", Sokka, Swordmaster): a
    // picker for the Equipment, attached to the ability's source (_attachToSource). "You may attach an Equipment you control to it" (Resolute
    // Strike), "… to this card" (Yuffie, Materia Hunter): likewise, but not a target (_notTargeted), and "it" may be the target named before
    // (_attachToPick), sometimes only "if it's a Warrior" (_attachIf). Not a token the ability creates.
    const attachToItRe = /\battach\s+((?:up to one\s+)?target\s+(?:aura|equipment)\b[^.;"]*?|an\s+(?:aura|equipment)\s+(?:you\s+control|that\s+was\s+attached\s+to\s+this\s+\w+))\s+to\s+([^.;"]+?)\s*(?=[.;]|$)/gi;
    const _attSubject = new RegExp('^\\s*(?:this [a-z]+|~' + _attNames.map(n => '|' + _attEsc(n)).join('') + ')\\s+(?!or\\b)', 'i');
    while ((attM = attachToItRe.exec(oracle)) !== null) {
      const before = oracle.slice(0, attM.index), toText = attM[2].trim();
      if ((before.match(/"/g) || []).length % 2) continue;
      const pronoun = /^(?:it|him|her|them|that creature)$/i.test(toText);
      const named = pronoun ? _abilityTargetBefore(oracle, attM.index) : null;
      // ("Return this card from your graveyard to the battlefield …. Then you may attach an Equipment you control to him": Winter Soldier.)
      const returned = permanent.isActivatedAbility && /^return this card from your graveyard to the battlefield\b/i.test(oracle);
      const toSource = !!_attSrc && (pronoun ? !named && !/^that/i.test(toText) && (_attSubject.test(_attCond) || returned) : _attSelfRe.test(toText));
      if (!toSource && !named) continue;
      const untargeted = /^an\s/i.test(attM[1]);
      // ("An Equipment that was attached to this card": Zack Fair.)
      const wasOn = /\s+that was attached to this \w+$/i.test(attM[1]);
      const what = untargeted ? attM[1].replace(/^an\s+/i, 'target ').replace(/\s+that was attached to this \w+$/i, '') : attM[1];
      const whatBuilt = buildAppliesToFromText(what);
      if (!whatBuilt.isSpellTarget) continue;
      const words = what.replace(/^(?:up to one\s+)?target\s+/i, '');
      const eff = pushEff('7c', EFFECT_TYPE.MODIFY_PT, { power: 0, toughness: 0 },
        { appliesTo: null, scope: 'targeted', selfTarget: false },
        `Attach ${words} to ${toText}.`,
        { _oraclePos: attM.index, _attachMarker: 'attachment', _attachToSource: toSource, _attachToPick: !toSource, _notTargeted: untargeted, ...(wasOn ? { _attachedToSource: true } : {}) });
      eff.targetRestriction = whatBuilt.fn || null;
      // (Read off the text as given: by now the condition is out of the sentence. It gets no toggle, as the board shows it.)
      const onlyIf = !toSource && String(card.oracle_text || '').match(/\bif (?:it's|that creature is) an? ([^.,"\n]+), (?:you may )?attach an (?:equipment|aura) you control to (?:it|that creature)\b/i);
      if (onlyIf) {
        const kind = buildAppliesToFromText('target ' + onlyIf[1]);
        if (kind.fn) eff._attachIf = { words: onlyIf[1], fn: kind.fn };
      }
    }
    // "Attach any number of [target] Equipment you control to it / to target creature you control" (Armory Automaton, Beatrix), "attach to it
    // any number of Auras on the battlefield" (Bruna): one marker whose picks are a list (_attachMany, targetIds), a record each
    // (Battlefield._applyFiredAttach). "Attach all Equipment you control to this card" (Balan): no picks (_attachAll). "It" is the target or
    // the permanent chosen before ("Choose a Dwarf you control": Armed and Armored), the source, or, for an Aura or Equipment whose trigger
    // is about "enchanted creature" (Super-Soldier Serum), what it was attached to as it was fired (_attachToHost, pseudo._attachHost).
    const _attKinds = '(target\\s+)?((?:auras?|equipment)(?:\\s+and(?:\\/or)?\\s+(?:auras?|equipment))?(?:\\s+you\\s+control|\\s+on\\s+the\\s+battlefield)?)';
    const attachManyRe = new RegExp(`\\battach\\s+(?:(any number of|all)\\s+${_attKinds}(?:\\s+that\\s+were\\s+attached\\s+to\\s+it)?\\s+to\\s+([^.;"]+?)|to\\s+(it|this card)\\s+(any number of)\\s+${_attKinds}(?=\\s+and\\b|\\s*[.;]|$))\\s*(?=[.;]|\\s+and\\b|$)`, 'gi');
    while ((attM = attachManyRe.exec(oracle)) !== null) {
      const before = oracle.slice(0, attM.index), toText = (attM[4] || attM[5]).trim();
      if ((before.match(/"/g) || []).length % 2) continue;
      const all = /^all$/i.test(attM[1] || ''), targeted = !!(attM[2] || attM[7]);
      const words = (attM[3] || attM[8]).replace(/\s+on\s+the\s+battlefield$/i, '');
      const whatBuilt = buildAppliesToFromText('target ' + words.replace(/\bauras\b/gi, 'Aura').replace(/\s+and(?:\/or)?\s+/i, ' or '));
      if (!whatBuilt.isSpellTarget) continue;
      const pronoun = /^(?:it|him|her|them|that creature)$/i.test(toText);
      const named = pronoun ? _abilityTargetBefore(oracle, attM.index) : null;
      // (The permanent chosen, not targeted, before "to it".)
      const chosen = pronoun && !named && before.match(/\bchoose\s+an?\s+([^.;"]+?\s+you\s+control)\s*\.\s*(?:you may\s+)?$/i);
      const aimed = /^(?:up to one\s+)?target\s+/i.test(toText) ? toText.replace(/\s+or\s+player$/i, '') : chosen ? 'target ' + chosen[1]
        // ("… return any number of Aura cards … attached to target creature, then attach any number of Equipment that were attached to it to that
        // creature": Cass. Which were on the creature that died is for the player to know.)
        : /\bthat\s+were\s+attached\s+to\s+it\b/i.test(attM[0]) && named ? named : null;
      const toHost = pronoun && !named && !chosen && _attIsAttachment && /^\s*(?:enchanted|equipped)\s+\w+\b/i.test(_attCond);
      const toSource = !aimed && !toHost && !!_attSrc && (pronoun ? !named && !/^that/i.test(toText) && _attSubject.test(_attCond) : _attSelfRe.test(toText));
      if (!aimed && !named && !toHost && !toSource) continue;
      const toBuilt = aimed ? buildAppliesToFromText(aimed) : null;
      if (toBuilt && !toBuilt.isSpellTarget) continue;
      const eff = pushEff('7c', EFFECT_TYPE.MODIFY_PT, { power: 0, toughness: 0 },
        all ? { appliesTo: whatBuilt.fn, scope: 'global', selfTarget: false } : { appliesTo: null, scope: 'targeted', selfTarget: false },
        `Attach ${all ? 'all' : 'any number of'} ${words} to ${chosen ? 'the ' + chosen[1] : toText}.`,
        { _oraclePos: attM.index, _attachMarker: 'attachment', _attachToSource: toSource, _attachToPick: !!named, _attachToHost: toHost, _notTargeted: !targeted });
      eff.targetRestriction = whatBuilt.fn || null;
      if (all) { eff._attachAll = true; continue; }
      eff._attachMany = true;
      eff.targetIds = [];
      eff._pickLabel = /\baura/i.test(words) ? (/\bequipment/i.test(words) ? 'Aura or Equipment' : 'Aura') : 'Equipment';
      if (toBuilt) {
        const toEff = pushEff('7c', EFFECT_TYPE.MODIFY_PT, { power: 0, toughness: 0 },
          { appliesTo: null, scope: 'targeted', selfTarget: false },
          `The ${aimed.replace(/^(?:up to one\s+)?target\s+/i, '')} to attach to.`,
          { _oraclePos: chosen ? chosen.index : attM.index + attM[0].indexOf(toText), _attachMarker: 'attach', _notTargeted: !!chosen });
        toEff.targetRestriction = toBuilt.fn || null;
        if (chosen) { toEff._pickLabel = capitalizeFirst(chosen[1].replace(/\s+you\s+control$/i, '')); toEff._pickNow = true; }
      }
      // ("If that creature is attacking, you may attach …": Battlefield Improvisation. As for "if it's a Warrior" above.)
      const onlyIf = named && String(card.oracle_text || '').match(/\bif (?:it's|that creature is) (attacking|blocking|tapped|untapped), (?:you may )?attach any number of\b/i);
      if (onlyIf) {
        const kind = buildAppliesToFromText(`target ${onlyIf[1]} creature`);
        if (kind.fn) eff._attachIf = { words: onlyIf[1], fn: kind.fn, state: true };
      }
    }
  }

  // --- Rules about attacking, blocking and being targeted, kept as traits ---
  // "Creatures your opponents control can't block this turn", "Enchanted creature can't attack or block" (Pacifism), "Creatures
  // can't attack you unless their controller pays {2} for each creature they control that's attacking you" (Propaganda). The trait
  // is the rule as written, without its duration; the engine fills in the players (_resolveTraitText). A card's own printed "This
  // creature can't block" stays rules text and gets no trait.
  {
    const _cantFired = !!(permanent.isSpell || permanent.isManualEffect);
    // "Target opponent chooses any number of creatures they control. During that player's next turn, the chosen creatures attack if able, and other
    // creatures can't attack" (Oracle en-Vec): the opponent is picked, then the creatures (chosen, no targets) from theirs.
    const ordered = _cantFired && /\btarget opponent chooses any number of creatures they control\. during that player's next turn, the chosen creatures attack if able, and other creatures can't attack\b/i.exec(oracle);
    if (ordered) {
      const trait = (ability) => ({ ability, isTrait: true, traitOnly: true, traitPlayers: true }), creatures = buildAppliesToFromText('creatures');
      permanent._targetsOpponentPlayer = permanent._nonTargetingSelection = true;
      const chosen = pushEff('6', EFFECT_TYPE.ADD_ABILITY, trait("Attacks during its controller's next turn if able"),
        { appliesTo: null, scope: 'targeted', selfTarget: false }, 'The chosen creatures attack if able.', { _oraclePos: ordered.index, _ofPickedOpponent: true, targetRestriction: creatures.fn });
      Object.assign(chosen, { maxTargets: _ANY_NUMBER_TARGET_SLOTS, targetIds: [] });
      pushEff('6', EFFECT_TYPE.ADD_ABILITY, trait("Can't attack during its controller's next turn"),
        { appliesTo: creatures.fn, scope: 'global', selfTarget: false }, "Other creatures can't attack.", { _oraclePos: ordered.index, _targetsOpponentPlayer: true, _exceptPicks: true, _liveRule: true });
    }
    const _cantSeen = new Set();
    // The requirements too (CR 508.1d, 509.1c): "Target creature attacks this turn if able" (Basandra), "Target creature blocks this
    // creature this turn if able" (Burning-Tree Bloodscale), "Enchanted creature attacks each combat if able", "… must be blocked
    // this turn if able" (Irresistible Prey), and "All creatures able to block target creature this turn do so" (Alluring Scent),
    // whose subject is the creature to be blocked.
    const _ruleHits = [];
    for (const m of oracle.matchAll(/\bcan't\s+(attack|block|be blocked|be the targets?)\b/gi)) _ruleHits.push({ m, kind: 'cant' });
    for (const m of oracle.matchAll(/\b(must be blocked|attacks or blocks|attack or block|attacks?|blocks?)\b([^.;,\n"]*?)\s*\bif able\b/gi)) _ruleHits.push({ m, kind: 'must' });
    for (const m of oracle.matchAll(/\ball creatures able to block\s+([^.;,\n"]+?)(?:\s+(?:this turn|this combat|each combat))?\s+do so\b/gi)) _ruleHits.push({ m, kind: 'lure' });
    // "All creatures your opponents control able to block that creature this turn do so" (You Look Upon the Tarrasque): its blockers are named.
    for (const m of oracle.matchAll(/\ball creatures (your opponents control|an opponent controls|defending player controls) able to block\s+([^.;,\n"]+?)(?:\s+(?:this turn|this combat|each combat))?\s+do so\b/gi)) {
      const m2 = [m[0], m[2]]; m2.index = m.index;
      _ruleHits.push({ m: m2, kind: 'lure', ctrl: m[1].toLowerCase() });
    }
    // And "doesn't untap during its controller's (next) untap step" (Claustrophobia, Frost Breath's "Those creatures don't untap …",
    // Choke's "Islands don't untap during their controllers' untap steps"): a rule about the permanent, not a tap (that stays the player's).
    for (const m of oracle.matchAll(/\b(?:doesn't|don't|does not|do not) untap during\s+([^.;\n"]+)/gi)) _ruleHits.push({ m, kind: 'untap' });
    // "This creature can't have counters put on it" (Tatterkite), "Creatures you control can't have -1/-1 counters put on them" (Melira,
    // Sylvok Outcast), and the other way round, "Counters can't be put on artifacts, creatures, enchantments, or lands" (Solemnity).
    for (const m of oracle.matchAll(/\bcan't have (?:any )?(?:([+-]\d+\/[+-]\d+|[a-z]+) )?counters (?:put|placed) on (?:it|them|him|her)\b/gi)) _ruleHits.push({ m, kind: 'counters', counterKind: m[1] });
    for (const m of oracle.matchAll(/(?:\b([a-z]+) |([+-]\d+\/[+-]\d+) )?\bcounters can't be (?:put|placed) on ([^.;\n"]+)/gi)) _ruleHits.push({ m, kind: 'counters', counterKind: m[1] || m[2], on: m[3] });
    // "Enchanted creature can't become untapped" (Blossombind, Frozen in Ice; Spider-Woman, Secret Agent's target): whatever would untap it,
    // not only its controller's untap step.
    for (const m of oracle.matchAll(/\b(?:can't|cannot) (?:become|be) untapped\b/gi)) _ruleHits.push({ m, kind: 'cantUntap' });
    // "Permanents your opponents control can't be turned face up during your turn" (Karlov Watchdog), "Non-Human Werewolves you control can't
    // transform" (Immerwolf): asked by the controls that do it (Battlefield.turnStop).
    for (const m of oracle.matchAll(/\bcan't (be turned face up|transform)\b/gi)) _ruleHits.push({ m, kind: 'cantTurn' });
    // "… can be the targets of spells and abilities [you control] as though they didn't have hexproof" (Nowhere to Run, Detection Tower).
    for (const m of oracle.matchAll(/\bcan be the targets? of spells and abilities( you control| controlled by target player)? as though (?:it|they) didn't have (hexproof|shroud)\b/gi)) _ruleHits.push({ m, kind: 'targetable' });
    // "Creatures with flying can block only creatures with flying" (Dense Canopy, Chaosphere), "Enchanted creature can block only …" (Stratus Walk).
    for (const m of oracle.matchAll(/\bcan block only ([^.;,\n"]+)/gi)) _ruleHits.push({ m, kind: 'only' });
    // "Creatures you control can attack as though they didn't have defender" (High Alert; the attack is not refused without it: Conor, 2026-12-25),
    // "… can block as though they were untapped" (Masako), "… can be blocked as though they didn't have plainswalk" (Great Wall).
    for (const m of oracle.matchAll(/\bcan (attack|block|be blocked)\b([^.;,\n"]*?) as though ([^.;,\n"]+)/gi)) _ruleHits.push({ m, kind: 'though' });
    // "Ward abilities of those creatures don't trigger" (Nowhere to Run).
    for (const m of oracle.matchAll(/\bward abilities of ([^.;,\n"]+?) don't trigger\b/gi)) _ruleHits.push({ m, kind: 'ward', on: m[1] });
    // "Enchanted land … can't be enchanted by other Auras" (Consecrate Land, Anti-Magic Aura), "This creature can't be equipped" (Goblin Brawler),
    // "noncreature artifacts you control can't be enchanted" (Guardian Beast): asked by whatever attaches (_attachStop).
    for (const m of oracle.matchAll(/\bcan't be (enchanted|equipped)( by other (?:Auras|Equipment))?(?=[.;,\n"]|\s+and\b|\s*$)/gi)) _ruleHits.push({ m, kind: 'attach' });
    // "Activated abilities of artifacts can't be activated" (Stony Silence, Cursed Totem), "… of sources with the chosen name …" (Pithing
    // Needle), "… of the chosen permanent …" (Scheming Fence).
    for (const m of oracle.matchAll(/\b(activated|loyalty) abilities of ([^.;:\n"']+?) can't be activated( unless they(?:'re| are) mana abilities)?/gi)) {
      if (/^(?:that|those)\b/i.test(m[2])) continue;
      const hit = [m[0], undefined, m[2].replace(/^sources\b/i, 'permanents'), m[1], '', m[3]];
      _ruleHits.push({ m: Object.assign(hit, { index: m.index }), kind: 'activate', on: hit[2], group: true });
    }
    // "… and its activated abilities can't be activated" (Arrest), "Enchanted creature's activated abilities can't be activated" (Stupefying
    // Touch), "Its activated abilities can't be activated for as long as it remains tapped" (Braided Net). Not what a countered or targeted
    // ability belongs to (Interdict, Trickbind): the board does not say.
    for (const m of oracle.matchAll(/\b(?:(its|their)|((?:that|target|enchanted|equipped)\s+[^.;:,\n"']+?)'s)\s+(activated|loyalty) abilities( with \{T\} in their costs)? can't be activated( unless they(?:'re| are) mana abilities)?/gi)) {
      if (/\btarget (?:activated|triggered)\b/i.test(oracle.slice(0, m.index))) continue;
      _ruleHits.push({ m, kind: 'activate', on: m[2] || '' });
    }
    _ruleHits.sort((a, b) => a.m.index - b.m.index);
    // A fired trigger about the card itself ("When this creature attacks, target creature defending player controls blocks it this
    // combat if able" - Avalanche Tusker), or a fired activated ability: "it" is the card. Not "Whenever a creature you control
    // attacks, … blocks it" (Fighter Class), "Whenever equipped creature attacks" (Grappling Hook), nor a spell's "Another target
    // creature blocks it" (Feral Contest).
    const _itIsTheCard = () => {
      if (permanent.isActivatedAbility) return true;
      if (!permanent.isTriggeredAbility) return false;
      // (Its subject: the words after "When / Whenever / At", an ability word dropped.)
      const full = _stripAbilityWord(String(permanent.abilityFullText || ''));
      const cond = ((full.match(/^(?:when|whenever|at)\b([^,]*)/i) || [])[1] || '').trim().toLowerCase();
      const shortName = (card.name || '').split(/,| \/\/ /)[0].trim().toLowerCase();
      return /^(?:this (?:creature|card|permanent|vehicle)|~)\b/.test(cond)
        || (shortName.length > 2 && cond.startsWith(shortName));
    };
    for (const hit of _ruleHits) {
      const cantMatch = hit.m;
      const before = oracle.slice(0, cantMatch.index);
      if ((before.match(/"/g) || []).length % 2) continue;
      if (!_cantFired && (_isInTriggeredSentence(cantMatch.index) || _isInActivatedEffect(cantMatch.index))) continue;
      if (hit.kind === 'must' && /\bcan't\s+$/i.test(before)) continue;
      // (A condition taken out of the text leaves "., ": Celestial Regulator.)
      const _cantStop = Math.max(before.lastIndexOf('. '), before.lastIndexOf('., '));
      const sentStart = Math.max(before.lastIndexOf('\n') + 1, _cantStop < 0 ? 0 : _cantStop + 2, before.lastIndexOf(';') + 1);
      const contentStart = sentStart + (oracle.slice(sentStart).match(/^\s*/)[0].length);
      // ("Remove all attacking creatures from combat …. Each of those creatures attacks that combat if able", Illusionist's Gambit: _nameTheGroupMeant.)
      let rule, about = null, _asItResolved = permanent.isSpell && /\bRemove them from combat\./.test(oracle), _thoseNamed = !!permanent._ruleOfThose;
      if (hit.kind === 'cant') {
        const after = oracle.slice(cantMatch.index + cantMatch[0].length);
        const sentEnd = after.search(/[.;\n"]/);
        let tail = sentEnd < 0 ? after : after.slice(0, sentEnd);
        // What follows an "and" with its own verb is another clause ("can't block this turn and becomes a Coward", "can't block, and they can't
        // attack you …").
        tail = tail.replace(/,?\s+and\s+(?:they|it|their|its|you|gets?|gains?|has|have|becomes?|loses?|is|are|can't|must|attacks?|deals?)\b.*$/i, '')
          .replace(/,\s+and\s+.*\bcan't\b.*$/i, '')
          .replace(/\s+(?:this turn|until end of turn|(?:this|that) combat|until your next turn)\b/gi, '')
          .replace(/\s+for$/i, '')
          .replace(/[,\s]+$/, '');
        rule = `Can't ${cantMatch[1].toLowerCase().replace(/^be the targets$/, 'be the target')}${tail}`.replace(/\s+/g, ' ').trim();
        // "Creatures with power less than this creature's power can't block it" (Aura Gnarlid): in a permanent's own text "it" is the permanent.
        if (!_cantFired) rule = rule.replace(/^(Can't (?:block|attack)) it\b/, '$1 this creature');
        // "Choose a player with the most life or tied for most life. Target creature can't be blocked by creatures that player controls" (The Black
        // Gate): picked from those players, and no target.
        if (_cantFired && /\bthat player controls$/.test(rule) && /\bchoose a player with the most life or tied for most life\.\s*$/i.test(oracle.slice(0, contentStart))) {
          Object.assign(permanent, { _targetsChosenPlayer: true, _playerPickLabel: 'player with the most life', _playerWithMostLife: true });
          rule = rule.replace('that player controls', 'the picked player controls');
        }
      } else if (hit.kind === 'must') {
        const verb = cantMatch[1].toLowerCase();
        let mid = cantMatch[2].replace(/\b(?:this turn|until end of turn|(?:this|that) combat|until your next turn)\b/gi, '')
          .replace(/\s+/g, ' ').trim();
        // Whom it attacks or blocks must be known: not another target ("Target creature blocks target creature this turn if able" -
        // Hunt Down; "attacks target opponent" - Dulcet Sirens) nor "that Wolf" / "that player".
        // unless it is picked beside the first ("the chosen …": picked, but no target of the ability), or is the player picked.
        const second = _cantFired && mid.match(/^(?:(?:up to one )?(?:an?other |other )?target|the chosen) (?!opponent\b|player\b)(.+)$/i);
        if (second) {
          const at = cantMatch.index + cantMatch[0].toLowerCase().indexOf(mid.toLowerCase());
          about = { at, words: mid.replace(/^the chosen /i, 'target '), chosen: /^the chosen /i.test(mid) };
          mid = 'the picked creature';
        } else if (/^it$/i.test(mid) && permanent.isSpell) {
          // "Another target creature blocks it" (Feral Contest): the target named before.
          const named = before.slice(0, sentStart).match(/^(?:[^]*[^a-z])?((?:up to one )?target [^.;,]*?)(?=\s+(?:gets?|gains?|has)\b|[.,;])/i);
          if (!named) continue;
          about = { at: before.indexOf(named[1]), words: named[1] };
          mid = 'the picked creature';
        } else if (_cantFired && /^target opponent(?: each combat)?$/i.test(mid)) permanent._targetsOpponentPlayer = true;
        else if (/\b(?:target|that|those|chosen)\b/i.test(mid) && !/^the other chosen player\b/i.test(mid)) continue;
        if (/^(?:it|them)$/i.test(mid)) {
          if (!_itIsTheCard()) continue;
          mid = 'this creature';
        }
        const V = verb === 'must be blocked' ? 'Must be blocked'
          : /^attacks? or blocks?$/.test(verb) ? 'Attacks or blocks'
          : /^attack/.test(verb) ? 'Attacks' : 'Blocks';
        rule = `${V}${mid ? ' ' + mid : ''} if able`;
      } else if (hit.kind === 'untap') {
        // The rule is whose untap step, said of one permanent; another clause after "and" is not the rule's ("and its activated abilities
        // can't be activated" - Hold for Questioning), nor how long it lasts ("for as long as this artifact remains tapped" - Amber Prison).
        let tail = cantMatch[1]
          .replace(/,?\s+and\s+(?:its|their|it|they|can't|at|put|gets?|gains?|has|have|loses?|is|are)\b.*$/i, '')
          .replace(/,?\s+(?:for\s+)?as long as\b.*$/i, '')
          .replace(/[,\s]+$/, '');
        // ("Creatures that player controls don't untap during the player's next untap step" - Pollen Lullaby: that player controls them;
        // "Lands target player controls don't untap during their next untap step" - Mana Vapors.)
        tail = tail.replace(/^(?:their controllers?'s?|that player's|the player's|his or her|their(?=\s+(?:next\s+)?untap\b))\s+/i, "its controller's ")
          .replace(/\b(?<!two )untap steps\b/i, 'untap step');
        // Only whose step the board knows: not "target player's" (Blinding Beam), "the Hydra's".
        if (!/^(?:its controller's|your)\s+(?:next\s+(?:two\s+)?)?untap steps?\b/i.test(tail)) continue;
        rule = `Doesn't untap during ${tail}`;
      } else if (hit.kind === 'counters') {
        rule = `Can't have ${hit.counterKind ? hit.counterKind.toLowerCase() + ' ' : ''}counters put on it`;
      } else if (hit.kind === 'targetable') {
        rule = `Can be targeted${!cantMatch[1] ? '' : /you/i.test(cantMatch[1]) ? ' by you' : ' by the picked player'} as though it didn't have ${cantMatch[2].toLowerCase()}`;
      } else if (hit.kind === 'only' || hit.kind === 'though') {
        // (Said of one permanent, without how long: "can attack this turn as though they didn't have defender".)
        rule = capitalizeFirst(cantMatch[0].replace(/\s+and\s+(?:it|they|gets?|gains?|has|have|can't|must|assigns?)\b.*$/i, '')
          .replace(/\s+(?:this turn|this combat|until end of turn|unless .*)(?=\s|$)/gi, '')
          .replace(/\s+/g, ' ').trim());
        // ("They" is the permanent itself, but in "can block creatures with shadow as though they didn't have shadow", Aether Web, the others.)
        if (!/\bblock creatures\b/i.test(rule)) rule = rule.replace(/\bas though (?:they|he|she|those creatures) were\b/i, 'as though it was').replace(/\bas though (?:they|he|she|those creatures)\b/i, 'as though it');
        // ("Creatures with landwalk abilities can be blocked as though they didn't have those abilities": Staff of the Ages.)
        const family = /^can be\b.*\bthose abilities$/i.test(rule) && /\bwith (\w+ abilities)\b/i.exec(before.slice(contentStart));
        if (family) rule = rule.replace(/\bthose abilities$/i, family[1]);
      } else if (hit.kind === 'cantUntap') {
        rule = `Can't become untapped`;
      } else if (hit.kind === 'cantTurn') {
        rule = `Can't ${cantMatch[1].toLowerCase()}`;
      } else if (hit.kind === 'ward') {
        rule = "Ward abilities don't trigger";
      } else if (hit.kind === 'attach') {
        rule = `Can't be ${cantMatch[1].toLowerCase()}${cantMatch[2] || ''}`;
      } else if (hit.kind === 'activate') {
        rule = `${cantMatch[3].charAt(0).toUpperCase() + cantMatch[3].slice(1).toLowerCase()} abilities${cantMatch[4] || ''} can't be activated${cantMatch[5] ? " unless they're mana abilities" : ''}`;
      } else {
        rule = hit.ctrl ? `All creatures ${hit.ctrl} able to block it do so` : 'All creatures able to block it do so';
      }
      let subj = (hit.kind === 'lure' ? cantMatch[1] : hit.on ? hit.on.replace(/\s+(?:this turn|until end of turn)$/i, '') : oracle.slice(contentStart, cantMatch.index)).trim().replace(/^(?:•\s*|[^—\n]*—\s*)/, '');
      // ("Its activated abilities can't be activated": the sentence opens with the possessive.)
      if (hit.kind === 'activate' && !stripDurationPrefix(subj).replace(/^[,\s]+/, '')) subj = /^their$/i.test(cantMatch[1]) ? 'they' : 'it';
      // (A condition already taken out of the text leaves its comma: "Target creature … can't block this turn. , that creature attacks
      // during its controller's next combat phase if able" - Sizzling Soloist's "If this is the second time …".)
      subj = subj.replace(/^[,\s]+/, '')
        // (Nor "For, it is goaded, can't attack you …" the "For" of "For as long as that creature has a duty counter on it": Immortal Obligation.)
        .replace(/^for,\s*/i, '');
      // "Tap all creatures target player controls. Those creatures don't untap during that player's next untap step" (Sleep): "those" is the group
      // just tapped, not a target.
      // "Goad all creatures your opponents control. Until your next turn, those creatures can't block" (Taunt from the Rampart): likewise.
      // So are the creatures a spell takes out of combat ("Each of those creatures attacks that combat if able. They can't attack you": Illusionist's
      // Gambit) and those of the sentence before ("Creatures your opponents control get -1/-1 …. Those creatures attack": Suicidal Charge).
      if (/^(?:they|(?:each of )?those (?:creatures|permanents|lands|artifacts))$/i.test(stripDurationPrefix(subj).replace(/^until your next turn,\s*/i, ''))) {
        const said = oracle.slice(0, contentStart);
        const tapped = said.match(hit.kind === 'untap' ? /\btap all ([^.;\n]+?)\.\s*$/i : /\bgoad all ([^.;\n]+?)\.\s*$/i)
          || (_cantFired && (said.match(/\bremove all (attacking creatures) from combat\b/i)
            || said.match(/(?:^|[.:\n]\s*)((?:all |each |other )?(?:[a-z-]+ )?creatures (?:you control|your opponents control|an opponent controls|you don't control)) (?:gets?|gains?|have|loses?) [^.\n]*\.\s*$/i)))
          || (hit.kind === 'ward' && said.match(/(?:^|[.\n]\s*)([^.\n]*?\bcreatures [^.\n]*?) can be the targets? of [^.\n]*\.\s*$/i));
        // (Joven's Ferrets taps "all creatures that blocked this creature this turn": those still marked as blocking it.)
        if (tapped && /^attacking creatures$/i.test(tapped[1])) _asItResolved = true;
        if (tapped) _thoseNamed = true;
        if (tapped) subj = tapped[1].trim().replace(/ that blocked (this creature|it) this turn$/i, ' blocking $1');
      }
      // "You may have target creature block it this turn if able" (Giant Ambush Beetle).
      if (hit.kind === 'must') subj = subj.replace(/^(?:you may\s+)?have\s+/i, '');
      // "The chosen creatures attack if able" (Oracle en-Vec): not on the board.
      if (hit.kind !== 'cant' && !hit.group && /\bchosen\b/i.test(subj)) continue;
      // A fired ability may still carry its cost ("{U}: This creature can't be blocked this turn").
      subj = subj.replace(/^[^:]*:\s*/, '');
      subj = stripDurationPrefix(subj).replace(/^this turn(?: and next turn)?,\s*/i, '');
      // "Except for creatures named Akron Legionnaire and artifact creatures, creatures you
      // control can't attack": the exception is not read, so neither is the rule.
      if (/^except\b/i.test(subj)) continue;
      if (/^(?:if|as long as|unless|while|when|whenever|at|during|for as long as|until|otherwise)\b/i.test(subj)) {
        let comma = subj.lastIndexOf(', ');
        if (comma < 0) continue;
        // ("…, it is goaded, can't attack you or a permanent you control, and can't block creatures you control": Immortal Obligation. What
        // follows the last comma is one more verb of the same subject.)
        while (/^(?:and\s*)?(?:$|(?:can't|cannot|gets?|gains?|has|have|loses?|is|are|becomes?)\b)/i.test(subj.slice(comma + 2)) && subj.lastIndexOf(', ', comma - 1) > 0) comma = subj.lastIndexOf(', ', comma - 1);
        subj = subj.slice(comma + 2);
      }
      // An instruction or another subject's clause in front, joined by "and": "put a +1/+1 counter on this creature and it can't be
      // blocked" (Sahagin), "you draw a card and this card can't be blocked" (Gollum, Scheming Guide), "Spells you control can't be
      // countered …, and creatures you control can't be the targets of …" (Autumn's Veil).
      const lastAnd = subj.match(/^(?:you|put|draw|destroy|remove|untap|tap|create|return|exile|sacrifice|discard|gain|scry|surveil)\b.*\band\s+(.+)$/i)
        || subj.match(/\bcan't\b.*,\s+and\s+(.+)$/i);
      // ("Survivors your opponents control can't block, and they can't attack you …", Varchild: "they" are the ones just named.)
      if (lastAnd && !(/^(?:they|it)$/i.test(lastAnd[1]) && !/^(?:you|put|draw|destroy|remove|untap|tap|create|return|exile|sacrifice|discard|gain|scry|surveil)\b/i.test(subj))) subj = lastAnd[1];
      // "A creature dealt damage this way can't block this turn" (Ballista Wielder): which creature that was is not known here.
      if (/\bthis way\b/i.test(subj)) continue;
      if (hit.kind !== 'cant') {
        // "If this creature attacks, all creatures you control attack if able" (Viashino Bey), "If a creature an opponent controls
        // attacks, all creatures that opponent controls attack if able" (War's Toll, Magnetic Web): it binds only as that attack is
        // declared. (Read in the printed text: the parser may have taken the "if" out already.)
        {
          const printed = String(permanent.oracleText || '').replace(/["“][^"”]*["”]/g, (q) => ' '.repeat(q.length));
          const at = printed.toLowerCase().indexOf(cantMatch[0].toLowerCase());
          const lead = at < 0 ? '' : printed.slice(Math.max(printed.lastIndexOf('.', at), printed.lastIndexOf('\n', at)) + 1, at);
          if (/^\s*if\b[^,]*\battacks?,/i.test(lead)) continue;
        }
        // "If they don't pay, the creature attacks this turn if able" (Arcum's Whistle): the creature chosen.
        subj = subj.replace(/^the (creature|permanent)$/i, 'that $1')
          // "Each of those creatures attacks that combat if able" (Illusionist's Gambit).
          .replace(/^each of (those|them)\b/i, '$1')
          // "All creatures able to block this creature or enchanted creature do so" (Noble Quarry): the card's own rule is its text; the enchanted
          // creature's is a trait.
          .replace(/^this (?:creature|permanent) or\s+(?=(?:enchanted|equipped)\s)/i, '');
        // "That token attacks this combat if able" (Legion Warboss): the token the ability creates, which the site does not make; nor "those
        // creatures" with no target before them (the creatures Illusionist's Gambit removed from combat).
        if (/\btokens?\b/i.test(subj) && /^th(?:at|ose)\b/i.test(subj)) continue;
        if (/^(?:them|th(?:at|ose)\b)/i.test(subj) && !/\btarget\b/i.test(before)) continue;
      }
      // A second target in the same sentence, after a rule of the first one: "up to one target creature attacks or blocks this combat
      // if able and up to one target creature can't attack or block this combat" (Boros Battleshaper). It is its own target (_secondTargetAt).
      let _secondTargetAt = -1;
      const sec = subj.match(/^.*?\b(?:if able|can't [^.]*?)\s*,?\s+and\s+((?:(?:up to \w+|another|other)\s+)*target\b.*)$/i);
      if (sec) {
        subj = sec[1];
        _secondTargetAt = oracle.indexOf(subj, contentStart);
      }
      // A legend named by the first part of its name ("Fear Gas — Wraith can't be blocked").
      {
        const shortName = (card.name || '').split(/,| \/\/ /)[0].trim();
        if (shortName && subj.toLowerCase().startsWith(shortName.toLowerCase()) && /^(?:$|\s+and\s)/i.test(subj.slice(shortName.length))) {
          subj = 'this creature' + subj.slice(shortName.length);
        }
      }
      subj = subj.replace(/^(?:then|and)\s+/i, '')
        // ("Target creature you don't control gets -2/-0 … and attacks this turn if able" - Chemister's Trick: "don't control" is the
        // subject's. Not the verb of the subject's own "that" clause: "Creatures you control that are enchanted get +1/+1 and can't be
        // blocked except by …" - Infiltrator's Magemark.)
        .replace(/,?(?<!\b(?:that|which|who))\s+(?:(?:and|also|each|both)\s+)*(?:gets?|gains?|has|have|is|are|becomes?|loses?|deals?|assigns?|enters?|attacks?|blocks?|can|can't|must|doesn't(?!\s+control)|don't(?!\s+control)|untaps?|fights?|phases?)\b.*$/i, '')
        .replace(/,?\s+(?:and|also)$/i, '').trim();
      if (!subj || /\b(?:that|which|who)$/i.test(subj)) continue;
      // A player is not a permanent ("You can't attack that player this turn" - Call for Aid), and what a creature did earlier is not
      // on the board ("Creatures that attacked during their controller's last turn can't attack" - Halls of Mist).
      if (/^(?:you|players?|each (?:player|opponent)|your opponents|target (?:player|opponent)|that player)$/i.test(subj)) continue;
      if (/\bthat (?:attacked|blocked|entered|didn't|weren't|wasn't)\b/i.test(subj)) continue;
      // "The chosen creatures attack if able, and other creatures can't attack" (Oracle en-Vec): which creatures were chosen is not on the board.
      if (/^other\b/i.test(subj) && /\bthe chosen creatures\b/i.test(oracle.slice(contentStart, cantMatch.index))) continue;
      // "Target opponent chooses a creature they control. Other creatures they control can't block this turn" (Goblin War Cry,
      // Eunuchs' Intrigues): the group is that opponent's creatures (the "target opponent" pass in cards-parser-post.js scopes a
      // global effect to the picked opponent), less the one they chose, picked with the reference picker (permanent._refPick,
      // params.exceptRef). Nobody is reached until both are picked.
      let _ocGroup = null, _ocNoun = null;
      const ocSubj = subj.match(/^other\s+(.+?)\s+they control$/i);
      const ocChoose = ocSubj && /\btarget opponent chooses an?\s+([a-z -]+?)\s+they control\.\s*$/i.exec(oracle.slice(0, contentStart));
      if (ocChoose) { _ocGroup = ocSubj[1]; _ocNoun = ocChoose[1].trim().toLowerCase(); }
      const key = `${contentStart}|${subj}|${rule}`.toLowerCase();
      if (_cantSeen.has(key)) continue;
      _cantSeen.add(key);
      const params = { ability: rule, isTrait: true, traitOnly: true, traitPlayers: true };
      if (hit.kind === 'counters') params.cantHaveCounters = [hit.counterKind ? hit.counterKind.toLowerCase() : 'all'];
      if (hit.kind === 'cantUntap') params.cantUntap = true;
      if (hit.kind === 'cantTurn') params.cantTurn = /up$/i.test(cantMatch[1]) ? 'up' : 'transform';
      // ("This effect doesn't remove Auras already attached to those artifacts": Guardian Beast.)
      if (hit.kind === 'attach') params.cantBeAttached = { how: cantMatch[1].toLowerCase(), other: !!cantMatch[2], keeps: /\bdoesn't remove Auras already attached\b/i.test(oracle) };
      if (hit.kind === 'targetable') {
        params.targetableDespite = { keyword: cantMatch[2].toLowerCase(), by: !cantMatch[1] ? null : /you/i.test(cantMatch[1]) ? 'you' : 'picked' };
        if (params.targetableDespite.by === 'picked') permanent._targetsChosenPlayer = true;
        // (A player's own hexproof is not on the board: "Your opponents and permanents your opponents control …", Kaya.)
        subj = subj.replace(/^your opponents and /i, '');
      }
      if (about) {
        params.aboutPicked = true;
        if (!effects.some(e => e._ruleObject)) {
          const whom = buildAppliesToFromText(about.words);
          pushEff('7c', EFFECT_TYPE.MODIFY_PT, { power: 0, toughness: 0 }, { appliesTo: null, scope: 'targeted', selfTarget: false },
            `${capitalizeFirst(about.words.replace(/^(?:up to one )?(?:another |other )?target /i, ''))} to be blocked.`,
            { _oraclePos: about.at, _tapMarker: true, _ruleObject: true, targetRestriction: whom.fn || null, _notTargeted: about.chosen || undefined });
        }
      }
      const ruleDesc = hit.group ? cantMatch[0].replace(/\bpermanents (?=with the chosen)/i, 'sources ') + '.' : hit.kind === 'activate' ? `${/^(?:it|they)$/i.test(subj) ? (/^it$/i.test(subj) ? 'Its' : 'Their') : subj.charAt(0).toUpperCase() + subj.slice(1) + (/s$/i.test(subj) ? "'" : "'s")} ${rule.charAt(0).toLowerCase() + rule.slice(1)}.`
        : hit.kind === 'lure' ? `All creatures able to block ${subj} do so.`
        : hit.kind === 'counters' ? `${subj.charAt(0).toUpperCase() + subj.slice(1)} ${rule.charAt(0).toLowerCase() + rule.slice(1).replace(/\bit$/, hit.on || /\bthem$/i.test(cantMatch[0]) ? 'them' : 'it')}.`
        : `${subj.charAt(0).toUpperCase() + subj.slice(1)} ${rule.charAt(0).toLowerCase() + rule.slice(1)}.`;
      // (The condition of its own sentence: "Up to one target creature can't block this turn. If you're the monarch, creatures can't block this
      // turn." - the first rule has none.)
      let cantCond = _getConditionOfOwnSentence(contentStart);
      // "… doesn't untap during its controller's untap step for as long as you control this creature" (Icefall Regent): this rule's own
      // duration, left in its words above.
      const _untapLasts = hit.kind === 'untap' && cantMatch[1].match(/\bfor as long as\s+([^,]+)$/i);
      if (_untapLasts) {
        const read = _parseCondition(_untapLasts[1]);
        const lasts = read && _lastingCondition(read, _untapLasts[1], oracle.slice(0, cantMatch.index).split('\n').length - 1);
        if (lasts) {
          const line = cantCond;
          cantCond = line ? (state, allStates) => line(state, allStates) && lasts(state, allStates) : lasts;
          if (line) { Object.assign(cantCond, line); if (lasts._lasts) cantCond._lasts = true; }
        }
      }
      // The target slot of the sentence's other effects ("Target creature gets +2/+0 and can't be blocked this turn") is theirs by position.
      const _sameSentence = effects.find(e => e._oraclePos !== undefined && _getMatchContentPos(e._oraclePos) === contentStart);
      const cantPos = _secondTargetAt >= 0 ? _secondTargetAt : _sameSentence ? _sameSentence._oraclePos : contentStart;
      let eff;
      // ("Tap target land an opponent controls. That land doesn't untap …" — Stensia Innkeeper.)
      if (/^(?:it|they|that (?:creature|permanent|land|artifact|enchantment)|those (?:creatures|permanents|lands|artifacts|enchantments))$/i.test(subj)) {
        // A pronoun: in a permanent's own text it is what an Aura or Equipment is attached to; fired (or in a spell) the target already named, or
        // with no target the source.
        const _chapter = !_cantFired && _onSagaChapterLine(contentStart);
        const attached = !_cantFired && !_chapter && before.match(/\b((?:enchanted|equipped)\s+(?:creature|permanent|land|artifact))\b(?![\s\S]*\b(?:enchanted|equipped)\s)/i);
        if (!_cantFired && !attached && !(_chapter && /\btarget\b/i.test(oracle.slice(oracle.lastIndexOf('\n', contentStart - 1) + 1, contentStart)))) continue;
        if (attached) {
          const b = buildAppliesToFromText(attached[1]);
          eff = pushEff('6', EFFECT_TYPE.ADD_ABILITY, params,
            { isSelf: b.isSelf, isTargeted: b.isTargeted, fn: b.fn, selfAffect: false }, `${ruleDesc} ${b.desc || ''}`.trim(), { _oraclePos: cantPos });
        } else {
          eff = pushEff('6', EFFECT_TYPE.ADD_ABILITY, params,
            { appliesTo: null, scope: 'targeted', selfTarget: false }, ruleDesc, { _oraclePos: cantPos });
          // It takes its target's words: "Return target creature card with mana value 2 or less from your graveyard to the battlefield.
          // That creature can't attack or block …" (Extraction Specialist), "… deals 2 damage to target creature. That creature can't
          // block this turn" (Mugging). With nothing else to restrict the target, the picker offered every permanent.
          if (/\btarget\b/i.test(before)) {
            // (Named in the pronoun's own sentence too: "Tap up to one target creature you don't control, and that creature doesn't untap …".)
            const ante = _pronounAntecedentInfo(cantMatch.index, true);
            eff.targetRestriction = (ante && ante.fn) || (() => true);
            eff._pronounTarget = true;
            // "… to each of up to two target creatures. Those creatures can't block this turn" (Sparkmage's Gambit, Wrap in Flames): as many
            // targets as the antecedent allows.
            if (/^(?:they|those\s)/i.test(subj) && ante && ante.maxTargets > 1) { eff.maxTargets = ante.maxTargets; eff.targetIds = []; }
          }
        }
      } else {
        // "This creature and up to one other target creature can't be blocked this turn" (Martha Jones): the source, and a chosen target with its
        // own picker.
        const conj = subj.match(/^(this\s+[\w-]+)\s+and\s+((?:another\s+|up to \w+\s+(?:other\s+)?)?target\s+.+?)(?:\s+(?:each|both))?$/i);
        for (let part of conj ? [conj[1], conj[2]] : [_ocGroup || subj]) {
          if (!filterReferencesPermanents(part) && !/^this\s+[\w-]+$/i.test(part)) continue;
          // "Target player can't cast spells this turn, and creatures that player controls can't attack this turn" (Oriss, Samite
          // Guardian): the player picked for "target player". ("During target opponent's next turn, creatures that player controls
          // attack Gideon Jura if able.")
          const tp = /\btarget (player|opponent)\b/i.exec(oracle.slice(contentStart, cantMatch.index));
          if (tp && /\bthat player controls?$/i.test(part)) part = part.replace(/\bthat player controls?$/i, `target ${tp[1].toLowerCase()} controls`);
          let b = buildAppliesToFromText(part);
          // "Creatures with power less than this creature's power" (Aura Gnarlid), "… less than the number of Islands you control" (Kraken of the
          // Straits): measured against the source.
          const vsSource = _sourceComparedSubject(part, permanent);
          if (vsSource) b = vsSource;
          // (The counter and untap controls read theirs off the permanent's state, so the card's own is kept.)
          if (b.isSelf && !_cantFired && !['counters', 'cantUntap', 'cantTurn', 'attach'].includes(hit.kind)) continue;
          if (!b.isSelf && !b.isTargeted && !b.needsTargetSelection && !b.fn) continue;
          eff = pushEff('6', EFFECT_TYPE.ADD_ABILITY, params,
            { isSelf: b.isSelf, isTargeted: b.isTargeted, fn: b.fn, selfAffect: b.isSelf ? true : detectSelfAffect(part) },
            `${ruleDesc} ${b.desc || ''}`.trim(), { _oraclePos: cantPos });
          _applyTargetInfo(eff, { isSpellTarget: !!b.needsTargetSelection, maxTargets: b.maxTargets || 1, isTargetPlayerControl: !!b.isTargetPlayerControl, isChosenPlayer: !!b.isChosenPlayer }, b.fn);
          if (conj && b.isSelf) eff._sourceHalf = true;
          if (_ocGroup) {
            eff.params.exceptRef = true;
            eff.params.refPermId = permanent._chosenRefPermId || null;
            permanent._refPick = { filter: _ocNoun, isTarget: false, excludeSource: false,
              youControl: false, opponentControls: false, targetOpponentControls: true,
              label: `Chosen ${_ocNoun}` };
          }
          if (b.judgedAfterPT) eff._judgedAfterPT = true;
          if (cantCond) eff.asLongAsCondition = cantCond;
          if (_asItResolved) eff._groupAtCast = true;
          // A rule reaches what comes later too (CR 611.2c, _groupIsLive), but not where it is said of those the same words tapped, goaded or dealt
          // damage, nor of the creatures attacking or blocking as it resolves ("Each attacking creature doesn't untap …": Tangle).
          if ((_cantFired || _onSagaChapterLine(cantPos)) && eff.scope === 'global' && !_thoseNamed && !_asItResolved && !(hit.kind === 'untap' && /\b(?:attacking|blocking)\b/i.test(part))) eff._liveRule = true;
        }
        continue;
      }
      if (cantCond) eff.asLongAsCondition = cantCond;
    }
    // Players' counters: "Players can't get counters" (Solemnity), "You can't get poison counters" (Melira, Sylvok Outcast), and fired
    // "Target opponent loses all counters. That player can't get counters for as long as …" (Suncleanser). A rule about a player, so a
    // marker (_playerRule) that reaches no permanent: _evaluateBoard says which players it holds for (_playerCounterRules). Not "you can't
    // get additional poison counters this turn" (Melira, the Living Cure), which begins once a poison counter has been put.
    for (const m of oracle.matchAll(/\b(players|you|your opponents|each opponent|target opponent|target player|that player) can't get (?:(?!additional\b)([a-z]+) )?counters\b/gi)) {
      if ((oracle.slice(0, m.index).match(/"/g) || []).length % 2) continue;
      if (!_cantFired && (_isInTriggeredSentence(m.index) || _isInActivatedEffect(m.index))) continue;
      let who = m[1].toLowerCase();
      if (who === 'that player') {
        const named = oracle.slice(0, m.index).match(/.*\b(target (?:opponent|player))\b/is);
        if (!named) continue;
        who = named[1].toLowerCase();
      }
      const kind = m[2] ? m[2].toLowerCase() : null;
      const eff = pushEff('6', EFFECT_TYPE.ADD_ABILITY,
        { ability: `Can't get ${kind ? kind + ' ' : ''}counters`, isTrait: true, traitOnly: true, cantHaveCounters: [kind || 'all'] },
        { appliesTo: () => false, scope: 'global', selfTarget: false, affectsSelf: false },
        `${m[0].charAt(0).toUpperCase() + m[0].slice(1)}.`, { _oraclePos: m.index, _playerRule: who });
      const cond = _getConditionOfOwnSentence(m.index);
      if (cond) eff.asLongAsCondition = cond;
      if (who === 'target opponent') permanent._targetsOpponentPlayer = true;
      if (who === 'target player') permanent._targetsChosenPlayer = true;
    }
    // "You have hexproof" (Leyline of Sanctity), "you gain protection from everything" (Teferi's Protection), "Players gain hexproof": a rule about a
    // player as well. The player lists of what targets a player leave that player out (Battlefield.playerTargetStop; Conor, 2026-12-25).
    for (const m of oracle.matchAll(/\b(you|players|they)((?:,| and) [^.:"\n]+?)? (?:each )?(?:have|gain) (hexproof|shroud|protection)( from [^."\n]+?)?(?=\s*(?:\.|\n|$|,|\(|\s(?:until|this turn|and (?:indestructible|their|your)|for as long as)\b))/gi)) {
      if ((oracle.slice(0, m.index).match(/"/g) || []).length % 2) continue;
      if (!_cantFired && (_isInTriggeredSentence(m.index) || _isInActivatedEffect(m.index))) continue;
      let who = m[1].toLowerCase();
      // ("Choose target opponent. … they gain protection from everything": Teferi's Reproach. Any other "they" is no player.)
      if (who === 'they') {
        if (!/\btarget opponent\b[^\n]*\bthat player\b[^\n]*$/i.test(oracle.slice(0, m.index))) continue;
        who = 'target opponent';
        permanent._targetsOpponentPlayer = true;
      }
      if (/\b(?:creatures?|cards?|tokens?|spells?) (?:that )?you$/i.test(oracle.slice(0, m.index + 3))) continue;   // ("creatures you have")
      const ability = capitalizeFirst(m[3].toLowerCase()) + (m[4] || '');
      const eff = pushEff('6', EFFECT_TYPE.ADD_ABILITY, { ability, isTrait: true, traitOnly: true, playerKeyword: true },
        { appliesTo: () => false, scope: 'global', selfTarget: false, affectsSelf: false },
        `${capitalizeFirst(who)} ${who === 'target opponent' ? 'has' : 'have'} ${ability.toLowerCase()}.`, { _oraclePos: m.index, _playerRule: who });
      const cond = _getConditionOfOwnSentence(m.index);
      if (cond) eff.asLongAsCondition = cond;
    }
  }

  // Quoted ability text that itself grants global effects (Dancer's Chakram: equipped creature has "Other commanders you control get
  // +2/+2 and have lifelink"). When such an ADD_ABILITY effect is targeted (scope:'targeted'), the quoted text may contain boost or
  // keyword-grant patterns that should generate real global effects, conditioned on the source being equipped/attached (targetId set).
  // A quoted ability's own condition is read for the permanent with the ability (_srcState's `bearer`).
  _parseGrantedGlobalAbilities(permanent, effects, (t) => { _condBearer = true; try { return _parseCondition(t); } finally { _condBearer = false; } });

  // --- "target player gains control of target [types] you control" → Layer 2 CONTROL effect with a user-chosen new controller
  // (dropdown; Bazaar Trader). Only for a fired/manual-effect pseudo-permanent, not an activated ability on the static permanent
  // (the `{T}:` prefix is stripped by extractActivatedAbilities).
  {
    const tpgcRegex = /\btarget player gains control of target (.+?) you control\b/i;
    const tpgcMatch = oracle.match(tpgcRegex);
    const isActivatedCost = /^[^\n]*\{[^}]+\}[^:\n]*:/m.test(oracle);
    if (tpgcMatch && !isActivatedCost && !effects.some(e => e.type === EFFECT_TYPE.CONTROL)) {
      permanent._targetsChosenPlayer = true;
      if (!_isModalSpell) permanent._youControlRequired = true;
      const chosenPlayer = permanent._targetPlayerId || null;
      const typeText = tpgcMatch[1].trim();
      // A target-filter function from the captured type text, so the UI can render a permanent picker filtered to e.g. "artifact,
      // creature, or land". Disjunctive type lists ("X, Y, or Z") are split and OR-ed (buildAppliesToFromText alone ANDs them).
      let targetRestriction = null;
      const parts = typeText.split(/\s*,\s*|\s+or\s+/i).map(s => s.trim()).filter(Boolean);
      const subFns = parts.map(part => buildAppliesToFromText(part)).filter(br => br && br.fn).map(br => br.fn);
      if (subFns.length) targetRestriction = (st) => subFns.some(fn => fn(st));
      pushEff('2', EFFECT_TYPE.CONTROL,
        { newController: chosenPlayer },
        { appliesTo: null, scope: 'targeted', selfTarget: false },
        `Target player gains control of target ${typeText} you control.`,
        { _targetPlayerControl: true, youControlRequired: true, targetRestriction });
    }
  }

  // --- "gain control of [target/enchanted] [type]" → Layer 2 CONTROL effect ---
  // Skip if KNOWN_ABILITY_EFFECTS already handled this card
  if (!effects.some(e => e.type === EFFECT_TYPE.CONTROL)) {
    const gainControlRegex = /\bgains? control of (target |enchanted )?(.+?)(?:\s+until end of turn)?\.?(?:\s|$)/gi;
    const _isSpellLike = permanent.isManualEffect || permanent.isSpell;
    // A player other than "you" as the subject: "target opponent gains control of …", "you may have that player gain control of …", "they gain
    // control of …".
    const otherPlayerSubjectRe = /(?:^|[\s,])((?:(?:target|that|an|each|another|the chosen)\s+(?:opponent|player)(?:\s+of your choice)?|the\s+player(?:\s+(?:to your (?:left|right)|with the most life))?|they|its\s+(?:owner|controller))(?:\s+each)?)\s+(?:may\s+)?$/i;
    let gcMatch;
    let emittedControl = false;
    // A control effect on a line behind a toggle ("If [additional cost paid], You may gain control of target permanent …" - Dominus of
    // Fealty) waits for the toggle like the rest of the line. Run for the effects of the match before, and once after the last.
    let _gcPrev = null;
    const _gcTakeToggle = () => {
      const toggle = _gcPrev ? _getConditionForPos(_gcPrev.pos) : null;
      if (!toggle || !toggle._toggle) return;
      for (let k = _gcPrev.from; k < effects.length; k++) {
        if (effects[k].type !== EFFECT_TYPE.CONTROL) continue;
        const dur = effects[k].asLongAsCondition;
        if (!dur) effects[k].asLongAsCondition = toggle;
        else if (dur._controlDuration && dur !== toggle) {
          const both = (state, allStates) => toggle(state, allStates) && dur(state, allStates);
          both._toggle = true;
          if (dur._lasts) both._lasts = true;
          effects[k].asLongAsCondition = both;
        }
      }
    };
    while ((gcMatch = gainControlRegex.exec(oracle)) !== null) {
      _gcTakeToggle();
      _gcPrev = { pos: gcMatch.index, from: effects.length };
      // Skip if inside a triggered ability sentence (When/Whenever/At)
      const lineStart = oracle.lastIndexOf('\n', gcMatch.index);
      const lineText = oracle.substring(lineStart + 1, gcMatch.index + gcMatch[0].length);
      if (_isTriggeredSentence(lineText.trim())) continue;
      // Skip if inside an activated ability (cost:effect format, e.g. "{T}: ...")
      const fullLine = oracle.substring(lineStart + 1, oracle.indexOf('\n', gcMatch.index) === -1 ? oracle.length : oracle.indexOf('\n', gcMatch.index));
      if (/^[^:]*\{[^}]+\}[^:]*:/.test(fullLine) || (!_isSpellLike && _isInActivatedEffect(gcMatch.index))) continue;
      // Loyalty abilities ("−8: Gain control of …") are activated abilities as well.
      if (/^\s*[+\u2212-]?(?:\d+|X):/.test(fullLine)) continue;
      // "Gain control of target spell / opponent": no permanent, so no list and no control effect.
      if (/^(?:that|the) (?:spell|player|opponent)\b/i.test(oracle.slice(gcMatch.index).replace(/^gains? control of /i, ''))) continue;   // (Invert Polarity)
      if (/^target (?:(?:non[\w-]+|instant|sorcery|creature|artifact|enchantment|planeswalker|permanent|legendary|white|blue|black|red|green|colorless|multicolored|activated|triggered|or|and),? )*(?:spell|opponent|player|ability)(?!['\u2019\w])/i.test(oracle.slice(gcMatch.index).replace(/^gains? control of /i, ''))) continue;
      // Skip "target player gains control of ..." — handled above with dropdown
      if (/\btarget player gains control of target (?:.+?) you control\b/i.test(lineText)) continue;

      const qualifier = (gcMatch[1] || '').trim(); // 'target' or 'enchanted' or ''
      const targetType = gcMatch[2].trim();
      let isTargeted = qualifier === 'target' || qualifier === 'enchanted';

      // The non-greedy (.+?) stops at the first space, so gcMatch[0] is only "gain control of target creature ": "an opponent controls"
      // and "until end of turn" are left unmatched. The full oracle sentence (to the next period) serves these checks.
      const sentenceStart = oracle.lastIndexOf('\n', gcMatch.index) + 1;
      const dotIdx = oracle.indexOf('.', gcMatch.index);
      const sentenceEnd = dotIdx === -1 ? oracle.length : dotIdx + 1;
      const fullSentence = oracle.slice(sentenceStart, sentenceEnd);

      // Everything after "gain(s) control of " in this sentence, minus duration and trailing clauses: the thing being taken.
      const objectStart = gcMatch.index + gcMatch[0].match(/^gains? control of /i)[0].length;
      let objectText = oracle.slice(objectStart, sentenceEnd)
        .replace(/[.,;]?\s*$/, '')
        .replace(/\s+(?:until end of turn|until the end of [^,]+|for as long as\b.*|this turn)(?=,|\s|$).*$/i, '')
        .replace(/,\s+(?:then|untap|and)\b.*$/i, '')
        // ", target Human or artifact loses all abilities, …": the next clause of the list.
        .replace(/,\s+(?:it|they|target [^,]+?)\s+(?:loses?|gains?|gets?|has|have|becomes?)\b.*$/i, '')
        .replace(/\s+and\s+(?:it|they|untap|that)\b.*$/i, '')
        .trim();
      // "… for as long as you control this creature" (Mind Flayer, Master Thief, Merieke Ri Berit): Pattern B has already cut "as long as …"
      // out and left "for", which the target's words took as a subtype "For", so the picker listed nothing and the pick was refused.
      // The condition cut from that spot is how long the control lasts.
      let controlDuration = null;
      if (/\s+for$/i.test(objectText)) {
        controlDuration = _conditionAtPos(objectStart + objectText.length);
        objectText = objectText.replace(/\s+for$/i, '');
      }
      // "… until Squidnapper leaves the battlefield or that player pays the ransom" (the card's name is already "this card"): left in the
      // target's words, "until", "leaves" and the rest became required subtypes and the picker listed nothing. The control lasts while
      // the card is on the battlefield, as "for as long as this creature remains on the battlefield" does; an "or …" the board cannot
      // show is asked (a toggle, No to begin) and ends it once Yes.
      const untilLeavesM = !controlDuration
        && objectText.match(/\s+until (this [\w-]+) leaves the battlefield(?:\s+or\s+(.+))?$/i);
      if (untilLeavesM) {
        objectText = objectText.slice(0, untilLeavesM.index).trim();
        const onBattlefield = _parseCondition(`${untilLeavesM[1]} remains on the battlefield`);
        let ended = null;
        if (untilLeavesM[2]) {
          let n = 1;
          while (n < 6 && permanent['additionalCostLabel' + (n > 1 ? n : '')]) n++;
          const suffix = n > 1 ? String(n) : '';
          // "that player pays the ransom" is labelled "Ransom paid".
          const paysM = untilLeavesM[2].match(/^(?:.+?\s+)?pays\s+(?:the\s+)?(.+)$/i);
          const words = paysM ? `${paysM[1]} paid` : untilLeavesM[2];
          permanent['additionalCostLabel' + suffix] = words.charAt(0).toUpperCase() + words.slice(1);
          ended = () => {
            const src = Battlefield.getPermById(permanent.id);
            return !!(src && src['additionalCostPaid' + suffix]);
          };
        }
        controlDuration = (state, allStates) => onBattlefield(state, allStates) && !(ended && ended());
      }
      // "For as long as this creature remains tapped, gain control of target creature …" (Preacher): said first.
      if (!controlDuration) {
        const said = _getConditionOfOwnSentence(gcMatch.index);
        if (said && said._lasts && !_onSagaChapterLine(gcMatch.index)) controlDuration = said;
      }
      const subjectText = oracle.slice(_clauseStart(gcMatch.index), gcMatch.index);
      // "other players can't gain control of them" (Guardian Beast) grants no control.
      if (/\bcan't\s+$/i.test(subjectText)) continue;
      // "that creature instead if …", "that permanent, it loses all abilities, …": the pronoun phrase leads, the rest is another clause.
      const pronounM = objectText.match(/^(it|them|(?:that|those)\s+\w+|the\s+(?:chosen\s+)?(?:creature|permanent|artifact))(?=$|[,\s])/i);
      const objectIsPronoun = !!pronounM;

      // "You and target opponent each gain control of all creatures the other controls" (Reins of Power, Twist Allegiance): every matching
      // permanent changes hands, in both directions. The chosen player comes from the dropdown; the engine swaps per permanent.
      const mutualM = _isSpellLike && /\byou and (?:target|that) (?:opponent|player)\s+each\s+$/i.test(subjectText)
        && objectText.match(/^all\s+(.+?)\s+the other controls$/i);
      if (mutualM) {
        const mutualResult = buildAppliesToFromText(mutualM[1]);
        if (mutualResult.fn) {
          // Uses the "target opponent" dropdown; _finalizeEffects must not restrict it to the opponent's permanents (both sides' creatures change
          // hands).
          permanent._targetsOpponentPlayer = true;
          pushEff('2', EFFECT_TYPE.CONTROL,
            { newController: permanent._targetOpponentPlayerId || null, mutualSwap: true, untilEndOfTurn: /until end of turn/i.test(fullSentence) },
            { appliesTo: mutualResult.fn, scope: 'global', selfTarget: false, affectsSelf: true },
            `You and the chosen opponent each gain control of all ${mutualM[1]} the other controls.`);
          emittedControl = true;
        }
        continue;
      }

      // "that player untaps this card and gains control of it" (Karona): the third-person verb alone says the subject is someone else.
      const otherSubject = subjectText.trim().match(/\b(the player (?:with the (?:most life|lowest life total)|who (?:has|controls) the most [\w' -]+))$/i)
        || subjectText.match(otherPlayerSubjectRe)
        || (/^gains/i.test(gcMatch[0]) ? [null, 'that player'] : null);
      if (otherSubject) {
        const who = otherSubject[1].toLowerCase().replace(/\s+each$/, '');
        // (Order of Succession, before a direction is chosen: _seatM above.)
        if (/^each player$/.test(who) && /^the \w+ they chose$/i.test(objectText)) continue;
        // "Each player gains control of all creatures they own" (Homeward Path). "Each player gains control of all nonland permanents
        // other than this card controlled by the next player to the left" (Aminatou, the Fateshifter, once left or right is chosen):
        // everything moves one seat, read off the board as the ability resolved.
        const rotateM = _isSpellLike && /^each player$/.test(who)
          && objectText.match(/^all\s+(.+?)(\s+other than this \w+)?\s+controlled by the next player to the (left|right)$/i);
        if (rotateM) {
          const rotResult = buildAppliesToFromText(rotateM[1]);
          if (rotResult.fn) {
            pushEff('2', EFFECT_TYPE.CONTROL, { rotate: rotateM[3].toLowerCase(), rotateExcludesSource: !!rotateM[2] },
              { appliesTo: rotResult.fn, scope: 'global', selfTarget: false, affectsSelf: !rotateM[2] },
              `Each player gains control of ${objectText}.`);
            emittedControl = true;
          }
          continue;
        }
        // "For each nonland permanent, choose a player at random. Then each player gains control of each permanent for which they were
        // chosen." (Scrambleverse): the players are rolled as the spell is cast and kept on it (Battlefield.addSpell).
        if (permanent.isSpell && /^each player$/.test(who) && /^each permanent for which they were chosen$/i.test(objectText)
            && /\bfor each nonland permanent, choose a player at random\b/i.test(oracle)) {
          pushEff('2', EFFECT_TYPE.CONTROL, { randomController: true },
            { appliesTo: (st) => !(st.types || []).includes('Land'), scope: 'global', selfTarget: false },
            'Each player gains control of each permanent for which they were chosen.');
          emittedControl = true;
          continue;
        }
        // "… of each land they own that you control" (Herald of Leshrac): only what the ability's controller holds.
        const ownM = /^each player$/.test(who) && objectText.match(/^(?:all|each)\s+(.+?)\s+they own(\s+that you control)?$/i);
        if (ownM) {
          const ownResult = buildAppliesToFromText(ownM[1]);
          if (ownResult.fn) {
            const you = permanent.controller || permanent.owner || 'player_0';
            pushEff('2', EFFECT_TYPE.CONTROL, { toOwner: true },
              { appliesTo: ownM[2] ? (st, ...rest) => st.controller === you && ownResult.fn(st, ...rest) : ownResult.fn,
                scope: 'global', selfTarget: false },
              `Each player gains control of ${objectText}.`);
            emittedControl = true;
          }
          continue;
        }
        // Otherwise the new controller is a player picked from the dropdown. Only fired abilities and spells; "all X the other controls"
        // (Twist Allegiance) is not expressible. "Target opponent gains control of all other permanents you control" (Sky Swallower):
        // a global effect scoped to the source's controller, handed to the chosen player.
        const allYouControlM = _isSpellLike && !/^each player$/.test(who)
          && (objectText.match(/^all\s+(?:other\s+)?(.+?\s+you control)$/i) || objectText.match(/^all\s+(creatures named .+)$/i));   // (Rohgahh of Kher Keep)
        if (allYouControlM) {
          const allResult = buildAppliesToFromText(allYouControlM[1]);
          if (allResult.fn) {
            // "Target opponent" uses the opponent dropdown, "target player" the player one.
            const viaOpponent = /\bopponent$/.test(who);
            if (viaOpponent) permanent._targetsOpponentPlayer = true; else permanent._targetsChosenPlayer = true;
            pushEff('2', EFFECT_TYPE.CONTROL,
              { newController: (viaOpponent ? permanent._targetOpponentPlayerId : permanent._targetPlayerId) || null,
                untilEndOfTurn: /until end of turn/i.test(fullSentence), opponentGetsControl: viaOpponent || undefined },
              { appliesTo: allResult.fn, scope: 'global', selfTarget: false, affectsSelf: !/^all\s+other\b/i.test(objectText) },
              `${otherSubject[1].charAt(0).toUpperCase() + otherSubject[1].slice(1)} gains control of ${objectText}.`,
              viaOpponent ? undefined : { _targetPlayerControl: true });
            emittedControl = true;
          }
          continue;
        }
        if (!_isSpellLike || /^(?:all|each)\b/i.test(objectText)) continue;
        const objInfo = extractTargetInfo(objectText);
        let objRestriction = null, objMax = 1, objYouControl = false;
        // "this creature", "it", "equipped creature" are the ability's own source or what it is attached to: left unrestricted so _addAbilityPseudo
        // pins the effect there.
        const objIsSource = /^(?:this\b|it$|(?:equipped|enchanted|fortified)\s)/i.test(objectText);
        if (!objIsSource) {
          // Anything else is picked by the user. An unreadable description still needs a picker rather than auto-pinning to the source.
          let objNoun = objInfo.needsTargetSelection ? objInfo.cleaned
            : objectText.replace(/^(?:an?|that|those|the(?:\s+chosen)?)\s+/i, '');
          // "Draw cards equal to the mana value of target artifact or creature you control. An opponent gains control of that permanent" (Fateful
          // Handoff), "choose a creature you control and an opponent. … that opponent gains control of that creature" (Risky Move): what was named.
          const named = /^that\b/i.test(objectText) && [...oracle.slice(0, gcMatch.index).matchAll(/\b(?:target|choose an?) ([^.,;"]+?) you control\b/gi)].pop();
          if (named) objNoun = `${named[1]} you control`;
          objYouControl = /\byou control\b/i.test(objNoun);
          objNoun = objNoun.replace(/\s+(?:you control|they chose|of their choice)\b.*$/i, '');
          objRestriction = buildAppliesToFromText(objNoun).fn || (() => true);
          objMax = objInfo.maxTargets || 1;
        }
        permanent._targetsChosenPlayer = true;
        // "Target opponent gains control of …" (Harmless Offering), "Choose another player. That player gains control of …" (Discerning Financier):
        // the picker leaves you out.
        if (/\bopponent$/.test(who)) permanent._chosenPlayerNotYou = 'target opponent';
        // (Khârn the Betrayer; Stardew Valley.)
        else if (/^(?:an opponent|another player) of your choice$/i.test(who)) permanent._chosenPlayerNotYou = who.toLowerCase().replace(/ of your choice$/, '');
        // "The player to your right" (Bucknard's Everfull Purse, Hithlain Rope): one player, as the board's players sit in turn order.
        else if (/^the player to your (?:left|right)$/i.test(who)) permanent._playerSeat = /left$/i.test(who) ? 1 : -1;
        // "The player with the most life" (Ghazbán Ogre): whom the board names. Tied, "you choose one of them" (Loxodon Peacekeeper).
        else if (_playerNamedByMost(who)) {
          permanent._playerByBoard = { ..._playerNamedByMost(who), tied: /\btied for [^.]*, you choose one of them\b/i.test(oracle) };
          if (!permanent._playerByBoard.tied) permanent._targetsChosenPlayer = false;
        }
        // ("It deals damage … to target opponent. That player gains control of this artifact", Pumpkin Bombs.)
        else if (/^that player$/.test(who) && /\btarget opponent\b/i.test(oracle.slice(lineStart + 1, gcMatch.index))) permanent._chosenPlayerNotYou = 'target opponent';
        else if (/^that player$/.test(who) && /\bchoose another player\.\s*$/i.test(oracle.slice(lineStart + 1, gcMatch.index).replace(/that player\s*$/i, ''))) {
          permanent._chosenPlayerNotYou = 'another player';
        }
        // "At the beginning of each opponent's upkeep, you may have that player gain control of Slicer": one of your opponents.
        else if (/\bthat player$/.test(who) && /^[^,]*\b(?:each opponent's|an opponent)\b[^,]*,/i.test(permanent.abilityFullText || '')) permanent._chosenPlayerNotYou = 'an opponent';
        // On a modal spell the rule stays with its own mode's effect (Rules of Acquisition).
        if (objYouControl && !_isModalSpell) permanent._youControlRequired = true;
        const eff = pushEff('2', EFFECT_TYPE.CONTROL,
          { newController: permanent._targetPlayerId || null, untilEndOfTurn: /until end of (?:turn|combat)/i.test(fullSentence) },
          { appliesTo: null, scope: 'targeted', selfTarget: false },
          `${otherSubject[1].charAt(0).toUpperCase() + otherSubject[1].slice(1)} gains control of ${objectText}.`,
          { _targetPlayerControl: true, targetRestriction: objRestriction, youControlRequired: objYouControl || undefined });
        if (objMax > 1) { eff.maxTargets = objMax; eff.targetIds = []; }
        // "… an opponent may gain control of a creature you control … for as long as this creature remains on the battlefield" (Infernal Denizen).
        const objLasts = _getConditionOfOwnSentence(gcMatch.index);
        if (objLasts && objLasts._lasts) eff.asLongAsCondition = objLasts;
        emittedControl = true;
        continue;
      }

      // Skip a conditional duration restatement: "..., gain control of that creature until the end of your next turn instead." replaces
      // the duration of a control already emitted (Evil's Thrall: "Gain control of target creature until end of turn. If you control a
      // Villain ..., gain control of that creature ... instead."). It refers back to the same target via a "that <noun>" / "it" /
      // "them" pronoun, so it is not a separate control of additional permanents.
      const refersBackToPriorTarget = /^(?:that\b|it$|them$)/i.test(targetType);
      if (emittedControl && refersBackToPriorTarget && /\binstead\b/i.test(fullSentence)) continue;

      const isUntilEOT = /until end of turn/i.test(fullSentence);
      // ("Target creature you don't control" - Firbolg Flutist, Spreading Insurrection - likewise. "For each opponent, gain control of
      // target permanent that player controls" - Blatant Thievery: an opponent's.)
      let opponentCtrlRequired = /\bopponent(?:'?s?)?\s+controls?\b/i.test(fullSentence)
        || /\btarget\b[^.,]*?\byou\s+don'?t\s+control\b/i.test(objectText)
        || (/\bfor each opponent\b/i.test(fullSentence) && /\bthat player controls\b/i.test(objectText));

      // For spells (isManualEffect): if "target" appears anywhere in the sentence ("Untap target permanent and gain control of it"), "it"
      // is the spell's target. Treat as 'targeted' so the engine requires a targetId before applying (else every permanent's state is
      // contaminated). That only holds when the thing taken is itself a target or a pronoun for one, not "all creatures target
      // opponent controls" (Call for Aid).
      const objectTargetInfo = extractTargetInfo(objectText);
      let controlRestriction = null, controlMaxTargets = 1;
      if (objectTargetInfo.needsTargetSelection) {
        isTargeted = true;
        const restrictText = objectTargetInfo.cleaned
          .replace(/\s+(?:an?\s+)?(?:opponent(?:'?s?)?\s+controls?|that player controls|you\s+(?:control|don'?t\s+control))\b/i, '')
          // ("… controlled by a player who was dealt combat damage by three or more Pirates this turn" - Admiral Beckett Brass: the board keeps no
          // damage, so any player's.)
          .replace(/\s+controlled by an? (?:player|opponent) who\b.*$/i, '')
          .trim();
        // ("… with mana value less than or equal to the number of Vampires you control" - Dominating Vampire; "… with power less than this
        // creature's power" - Vodalian Mindsinger.)
        controlRestriction = restrictText ? (_sourceComparedSubject(restrictText, permanent) || buildAppliesToFromText(restrictText)).fn : null;
        controlMaxTargets = objectTargetInfo.maxTargets || 1;
        // "For each opponent, gain control of up to one target creature that player controls" (Mass Mutiny): one slot per opponent, each
        // opponent's creatures offered for one of them only (_onePickPerPlayer).
        if (/\bfor each opponent\b/i.test(fullSentence) && controlMaxTargets === 1) {
          permanent._onePickPerPlayer = true;
          const nPlayers = Battlefield.players ? Battlefield.players.length : 2;
          controlMaxTargets = Math.max(1, nPlayers - 1);
        }
      } else if ((_isSpellLike || _onSagaChapterLine(gcMatch.index)) && objectIsPronoun
          && !/\b(?:all|each|every)\s+\w+/i.test(oracle.slice(sentenceStart, gcMatch.index))) {
        // "gain control of that creature" / "of it": the antecedent is a target named earlier (Disharmony) or something the ability refers
        // to (Loki). The user picks it; the restriction keeps a fired ability from auto-pinning the control to its own source.
        isTargeted = true;
        const nounM = pronounM[1].match(/^(?:that|those|the(?:\s+chosen)?)\s+(\w+)$/i);
        controlRestriction = (nounM && buildAppliesToFromText(nounM[1]).fn) || (() => true);
        // The one target named before it: "Choose target creature an opponent controls, then roll a d20. … 20 | Gain control of it …" (Power of
        // Persuasion): its words are the pick's.
        const _priorTargets = [...oracle.slice(0, gcMatch.index).replace(/["\u201c][^"\u201d]*["\u201d]/g, '').matchAll(/\btarget\s+([^.;,\n]+)/gi)];
        if (_priorTargets.length === 1) {
          // ("Untap target permanent and gain control of it" — Word of Seizing: not what is done to it.)
          const words = _priorTargets[0][1].replace(/\s+(?:and|then|or)\b.*$/i, '').trim();
          const own = words.replace(/\s+(?:an?\s+)?(?:opponent(?:'?s?)?\s+controls?|you\s+don'?t\s+control)$/i, '').trim();
          if (own && !/\b(?:player|opponent|spell|card|cards|ability)\b/i.test(own.replace(/ cards in your graveyard$/i, ''))) {
            // ("… with power less than the number of cards in your graveyard": Temporary Insanity.)
            const info = _sourceComparedSubject(own, permanent) || buildAppliesToFromText('target ' + own);
            if (info && typeof info.fn === 'function') controlRestriction = info.fn;
            if (own !== words) opponentCtrlRequired = true;
          }
        }
      }
      const effectScope = isTargeted ? 'targeted' : 'global';

      // For global scope, extract the full target type from fullSentence (the non-greedy regex only captures the first word, e.g. "all"
      // from "gain control of all creatures"). Also resolves pronouns: "gain control of them" where "them" refers to "all [type]"
      // earlier in the same sentence (Insurrection: "Untap all creatures and gain control of them until end of turn."). Builds an
      // appliesTo filter so e.g. Insurrection only affects creatures, not all permanents.
      let appliesToFn = null;
      let globalTargetPlayerScoped = false;
      if (effectScope === 'global') {
        const gcPhraseIdx = fullSentence.toLowerCase().indexOf('gain control of ');
        if (gcPhraseIdx !== -1) {
          let fullTypeText = fullSentence.slice(gcPhraseIdx + 'gain control of '.length);
          // Remove leading qualifier (target/enchanted)
          fullTypeText = fullTypeText.replace(/^(target|enchanted)\s+/i, '');
          // Remove "all/each/every" prefix
          fullTypeText = fullTypeText.replace(/^(?:all|each|every)\s+/i, '');
          // Remove " until end of turn" and everything after
          fullTypeText = fullTypeText.replace(/\s+until end of turn[\s\S]*$/i, '');
          // ("… for as long as you control this creature" — The Wretched: the condition is out already, its "for" is left.)
          fullTypeText = fullTypeText.replace(/\s+for\s*[.,;]?\s*$/i, '');
          // Remove controller qualifiers
          fullTypeText = fullTypeText.replace(/\s+(?:(?:an?|target|your)\s+)?(?:opponent(?:'?s?)?\s+controls?|you\s+control)$/i, '');
          // Remove trailing punctuation/whitespace
          fullTypeText = fullTypeText.replace(/[.,;]\s*$/, '').trim();
          // Resolve pronoun "them"/"it" by finding "all/each/every [type]" earlier in the sentence
          if (fullTypeText === 'it' || fullTypeText === 'them') {
            const pronounRef = fullSentence.slice(0, gcPhraseIdx)
              .match(/\b(?:all|each|every)\s+(\w+)/i);
            if (pronounRef) fullTypeText = pronounRef[1];
          }
          if (fullTypeText && fullTypeText !== 'it' && fullTypeText !== 'them') {
            const btResult = buildAppliesToFromText(fullTypeText);
            if (btResult && btResult.fn && !btResult.isSelf && !btResult.isTargeted) {
              // ("all artifacts your opponents control" - Broadcast Takeover: not yours, which would share what the rest of the sentence gives.)
              appliesToFn = /\byour opponents control\b/i.test(objectText)
                ? (st, all, ctrl, src) => st.controller !== (ctrl || st.controller) && btResult.fn(st, all, ctrl, src) : btResult.fn;
              globalTargetPlayerScoped = !!btResult.isTargetPlayerControl;
            }
          }
        }
      }

      // A global control effect with no readable filter would take every permanent on the battlefield ("all Equipment that were attached
      // to it"); emit nothing instead. "Gain control of all Auras and Equipment that were attached to it" (Fumble, Murderous Spoils): "it" is
      // the spell's target, which leaves the battlefield. The spell takes that target, and the control goes to what was attached to it when picked.
      const attachedM = _isSpellLike && effectScope === 'global'
        && objectText.match(/^all\s+(.+?)\s+that were attached to (?:it|that \w+)$/i);
      const attachedTargetM = attachedM && oracle.slice(0, gcMatch.index).match(/\btarget\s+([^.,]+?)(?=\s+to\b|[.,])/i);
      if (attachedTargetM) {
        const kindFns = attachedM[1].split(/\s*,\s*|\s+and\s+/i)
          .map(k => buildAppliesToFromText(k.trim()).fn).filter(Boolean);
        if (kindFns.length) {
          pushEff('2', EFFECT_TYPE.CONTROL,
            { newController: _newController, attachedToTarget: true, attachedIds: [] },
            { appliesTo: null, scope: 'targeted', selfTarget: false },
            `Gain control of ${objectText}.`,
            { targetRestriction: buildAppliesToFromText(attachedTargetM[1].trim()).fn || null,
              attachedFilter: (st) => kindFns.some(fn => fn(st)) });
          emittedControl = true;
        }
        continue;
      }
      if (effectScope === 'global' && (!appliesToFn || /\bthat (?:was|were)\b/i.test(objectText))) continue;

      const controlEff = pushEff('2', EFFECT_TYPE.CONTROL,
        { newController: _newController, untilEndOfTurn: isUntilEOT },
        { appliesTo: appliesToFn, scope: effectScope, selfTarget: false },
        `Gain control of ${objectText}${isUntilEOT ? ' until end of turn' : ''}.`,
        { opponentControlRequired: opponentCtrlRequired });
      // "all lands target player controls" (Gilt-Leaf Archdruid): scoped to the chosen player.
      if (globalTargetPlayerScoped) _applyTargetInfo(controlEff, { isTargetPlayerControl: true }, null);
      if (controlRestriction) controlEff.targetRestriction = controlRestriction;
      if (controlDuration) {
        const dur = (state, allStates) => controlDuration(state, allStates);
        dur._controlDuration = true;
        if (controlDuration._lasts) dur._lasts = true;
        controlEff.asLongAsCondition = dur;
      }
      if (controlMaxTargets > 1) { controlEff.maxTargets = controlMaxTargets; controlEff.targetIds = []; }
      // A Saga chapter's control waits for its chapter, as the chapter's other effects do (The Akroan War took the creature before a lore
      // counter was on it), and for a delayed "At the beginning of the next combat this turn, gain control …" (_nextCombatToggleAt).
      if (_onSagaChapterLine(gcMatch.index)) {
        const chapter = _getConditionForPos(gcMatch.index);
        if (chapter) _andCond(controlEff, chapter, false);
        const t = _nextCombatToggleAt(gcMatch.index);
        if (t) _andCond(controlEff, t, true);
      } else if (permanent.isSpell && !controlDuration) {
        // "If you control more creatures of that type than each other player, you gain control of all …" (Peer Pressure): read off the board, or
        // asked (_gcTakeToggle).
        const met = _getConditionOfOwnSentence(gcMatch.index);
        if (met && !met._toggle && !met._lasts) _andCond(controlEff, met, false);
      }
      emittedControl = true;
      // "Gain control of target creature if its toughness is 2 or less. If this spell's madness cost was paid, instead gain control of that
      // creature if its toughness is X or less." (Welcome to the Fold): the target's toughness as the spell resolved, against 2 or, with the cost
      // toggle on, X.
      const ptIf = effectScope === 'targeted'
        && oracle.slice(gcMatch.index).match(/^gains? control of (target [^.]+?) if its (power|toughness) is (\d+) or (less|greater)\./i);
      if (ptIf) {
        const alt = oracle.slice(gcMatch.index + ptIf[0].length)
          .match(/^\s*If this (?:spell|card)'s (\w+) cost was paid, instead gain control of (?:that \w+|it) if its (?:power|toughness) is (\d+|x) or (?:less|greater)\b/i);
        const threshold = (n) => _parseCondition(`on resolution its ${ptIf[2]} is ${/^\d+$/.test(n) ? n : 0} or ${ptIf[4]}`);
        const unpaid = threshold(ptIf[3]), paid = alt ? threshold(alt[2]) : null;
        const cond = (state, allStates) => {
          const src = paid ? Battlefield.getPermById(permanent.id) : null;
          return (src && src.additionalCostPaid ? paid : unpaid)(state, allStates);
        };
        cond._onResolution = cond._finalPT = true;
        controlEff.asLongAsCondition = cond;
        controlEff.targetRestriction = buildAppliesToFromText(ptIf[1].replace(/^target\s+/i, '')).fn || controlRestriction;
        if (alt) permanent.additionalCostLabel = alt[1].charAt(0).toUpperCase() + alt[1].slice(1).toLowerCase() + ' cost paid';
      }
      // "Gain control of target creature if its power is less than or equal to the number of colors of mana spent to cast this spell" (Exert
      // Influence): any creature can be targeted, and whether the comparison held as the spell resolved is asked (a toggle, No to begin).
      const askIf = !ptIf && effectScope === 'targeted'
        && oracle.slice(gcMatch.index).match(/^gains? control of (target [^.]+?) if its (power|toughness) is ([^.]+?)\./i);
      if (askIf) {
        let n = 1;
        while (n < 6 && permanent['additionalCostLabel' + (n > 1 ? n : '')]) n++;
        const suffix = n > 1 ? String(n) : '';
        permanent['additionalCostLabel' + suffix] = `Its ${askIf[2].toLowerCase()} is ${askIf[3]}`;
        const asked = () => {
          const src = Battlefield.getPermById(permanent.id);
          return !!(src && src['additionalCostPaid' + suffix]);
        };
        asked._toggle = true;
        controlEff.asLongAsCondition = asked;
        controlEff.targetRestriction = buildAppliesToFromText(askIf[1].replace(/^target\s+/i, '')).fn || controlRestriction;
      }
    }

    _gcTakeToggle();

    // "you control enchanted [type]" on auras → Layer 2 CONTROL for the enchanted permanent
    // ("The monarch controls enchanted creature", Fealty to the Realm: whoever that is at the time.)
    const youControlEnchanted = oracle.match(/\b(you control|the monarch controls) enchanted (creature|permanent|artifact|enchantment|land|planeswalker|equipment|vehicle|battle)\b/i);
    if (youControlEnchanted && !effects.some(e => e.type === EFFECT_TYPE.CONTROL)) {
      pushEff('2', EFFECT_TYPE.CONTROL,
        /^the/i.test(youControlEnchanted[1]) ? { newController: null, monarchControls: true } : { newController: _newController, useSourceController: true },
        { appliesTo: null, scope: 'targeted', selfTarget: false },
        `${capitalizeFirst(youControlEnchanted[1])} enchanted ${youControlEnchanted[2]}.`);
    }
  }

  // "Choose left or right. Starting with you and proceeding in the chosen direction, each player chooses a creature controlled by the next player in
  // that direction. Each player gains control of the creature they chose." (Order of Succession; the direction is written in by _writeChoices):
  // a list for each player, of what that neighbor controlled as the spell was cast.
  const _seatM = permanent.isSpell && oracle.match(/\beach player chooses an? (\w+) controlled by the next player to the (left|right)\. Each player gains control of the \w+ they chose\b/i);
  const _seatKind = _seatM && buildAppliesToFromText(_seatM[1]).fn, _seats = (_seatM && Battlefield.players) || [];
  if (_seatKind && _seats.length > 1) {
    const from = Math.max(0, _seats.findIndex(pl => pl.id === (permanent.controller || permanent.owner)));
    _seats.forEach((_, k) => {
      const at = (from + (/left/i.test(_seatM[2]) ? k : _seats.length - k)) % _seats.length, n = _seats.length;
      const next = _seats[(at + (/left/i.test(_seatM[2]) ? 1 : n - 1)) % n].id;
      pushEff('2', EFFECT_TYPE.CONTROL, { newController: _seats[at].id }, { appliesTo: null, scope: 'targeted', selfTarget: false },
        `${_seats[at].name} gains control of the ${_seatM[1].toLowerCase()} they chose.`,
        { targetRestriction: (st) => st.controller === next && _seatKind(st), _targetSlot: k, _notTargeted: true, _pickLabel: `For ${_seats[at].name}` });
    });
  }
  // "You and target player exchange control of the creature you each control with the greatest mana value. Then exchange control of artifacts the
  // same way. If two or more permanents a player controls are tied …" (Juxtapose): what is exchanged is read off the board as the spell was cast
  // (_tradePick), and its lists offer only what is tied.
  const _tradeM = permanent.isSpell && oracle.match(/\byou and target player exchange control of the (\w+) you each control with the greatest mana value\.(?:\s+(?:Then )?exchange control of (\w+?)s the same way\.)?/i);
  if (_tradeM) {
    permanent._targetsChosenPlayer = true;
    [_tradeM[1], _tradeM[2]].filter(Boolean).forEach((kind, k) => ['you', 'them'].forEach((side, j) =>
      pushEff('2', EFFECT_TYPE.CONTROL, { trade: { kind: capitalizeFirst(kind.toLowerCase()), side, step: k } }, { appliesTo: null, scope: 'targeted', selfTarget: false },
        `Exchange control of the ${kind}s with the greatest mana value.`,
        { _targetSlot: 2 * k + j, _notTargeted: true, _pickLabel: `${side === 'you' ? 'Your' : 'Their'} ${kind.toLowerCase()}` })));
  }

  // --- "exchange control of ..." → Layer 2 CONTROL exchange effect ---
  if (!effects.some(e => e.type === EFFECT_TYPE.CONTROL && (e.params.exchangeControl || e.params.swapAmongTargets || e.params.trade))) {
    const exchangeControlRegex = /\bexchange control of\s+(.+?)(?:\.\s*|$)/gi;
    let exchMatch;
    while ((exchMatch = exchangeControlRegex.exec(oracle)) !== null) {
      // Skip if inside a triggered ability sentence (When/Whenever/At)
      const lineStart = oracle.lastIndexOf('\n', exchMatch.index);
      const lineText = oracle.substring(lineStart + 1, exchMatch.index + exchMatch[0].length);
      if (_isTriggeredSentence(lineText.trim())) continue;
      // (An activated ability's exchange waits until it is activated: Avarice Totem, Oko.)
      if (!permanent.isManualEffect && !permanent.isSpell && _isInActivatedEffect(exchMatch.index)) continue;

      const captured = exchMatch[1].trim();
      const capLower = captured.toLowerCase();

      // "Choose any number of creatures target player controls. Choose the same number of creatures another target player controls. Those
      // players exchange control of those creatures." (Cultural Exchange): any number of picks; each goes to the other of the two players
      // who controlled them as the spell resolved.
      const groupSwapM = /^those\s+/i.test(captured) && oracle.slice(0, exchMatch.index)
        .match(/\bchoose any number of (\w+) target player controls\.\s+choose the same number of \w+ another target player controls\./i);
      if (groupSwapM) {
        const swapEff = pushEff('2', EFFECT_TYPE.CONTROL, { swapAmongTargets: true },
          { appliesTo: null, scope: 'targeted', selfTarget: false },
          `Two players exchange control of the chosen ${groupSwapM[1].toLowerCase()}.`,
          { targetRestriction: buildAppliesToFromText(groupSwapM[1]).fn || null });
        swapEff.maxTargets = _ANY_NUMBER_TARGET_SLOTS;
        swapEff.targetIds = [];
        permanent._nonTargetingSelection = true;
        continue;
      }

      // Classify the pattern
      let exchangeMode = 'two_targets';
      let exchangeSelfId = null;
      let shareTypeRequired = false;
      let differentPlayersRequired = false;
      let opponentCtrlRequired = false;
      let neitherOwnNorControlRequired = false;
      let targetTypeText = '';
      let maxTargets = 2;

      if (/^this\s+(?:creature|artifact|enchantment|permanent|card)\s+and\s+/i.test(captured)) {
        // Pattern A: "this [type] and [target type]"
        exchangeMode = 'self_and_target';
        exchangeSelfId = permanent.id;
        maxTargets = 1;
        targetTypeText = captured.replace(/^this\s+\S+\s+and\s+/i, '').trim();
      } else if (/^two\s+(?:other\s+)?target\s+/i.test(captured)) {
        // Pattern B: "two target [type]", "two other target creatures controlled by different players" (Kitsune, Dragon's Daughter: neither may be
        // the source).
        targetTypeText = captured.replace(/^two\s+(?:other\s+)?target\s+/i, '').trim();
      } else if (/^those\s+/i.test(captured)) {
        // Pattern D: "those permanents/creatures" (Confusion in the Ranks pronoun)
        targetTypeText = captured.replace(/^those\s+/i, '').trim();
      } else {
        targetTypeText = captured; // generic fallback, incl. "target X and target Y" (Trade the Helm)
      }

      // Parse constraints from full sentence
      const sentenceStart = oracle.lastIndexOf('\n', exchMatch.index) + 1;
      const dotIdx = oracle.indexOf('.', exchMatch.index);
      const sentenceEnd = dotIdx === -1 ? oracle.length : dotIdx + 1;
      const fullSentence = oracle.slice(sentenceStart, sentenceEnd);
      if (/\bshares?\s+a\s+(?:permanent|card)\s+type\b/i.test(fullSentence)) shareTypeRequired = true;
      if (/\bcontrolled\s+by\s+different\s+players\b/i.test(fullSentence)) differentPlayersRequired = true;
      if (/\bopponent(?:'?s?)?\s+controls?\b/i.test(fullSentence)) opponentCtrlRequired = true;
      if (/\byou\s+don'?t\s+control\b/i.test(fullSentence)) opponentCtrlRequired = true;
      if (/\byou\s+neither\s+own\s+nor\s+control\b/i.test(fullSentence)) { opponentCtrlRequired = true; neitherOwnNorControlRequired = true; }

      // Build target restriction function from the type text
      let targetRestriction = null;
      let cleanTypeText = targetTypeText
        .replace(/\s+(?:an?\s+)?(?:opponent(?:'?s?)?\s+controls?|you\s+(?:control|don'?t\s+control)).*$/i, '')
        .replace(/\s+you\s+neither\s+(?:own|control)\b.*$/i, '') // e.g. "target permanent you neither own nor control"
        .replace(/\s+controlled\s+by\s+different\s+players.*$/i, '')
        .replace(/\s+that\s+shares?\s+a\s+(?:permanent|card)\s+type.*$/i, '')
        .replace(/\s+(?:its|their)\s+controller\s+controls\b.*$/i, '') // e.g. "target permanent its controller controls"
        .replace(/^(?:up\s+to\s+\w+\s+)?(?:target\s+)?/i, '')
        .replace(/[.,;]\s*$/, '')
        .trim();
      // For "target X and target Y" this is X. Each target's own type text (Oko, Thief of Crowns' B "creature with power 3 or less") is
      // exchangeSlotRules.typeA / typeB, which the exchange-control picker and the engine use in its place (cards-targeting.js).
      const splitTargets = cleanTypeText.match(/^(.+?)\s+and\s+(?:another\s+)?target\s+(.+)$/i);
      if (splitTargets) cleanTypeText = splitTargets[1].trim();
      if (cleanTypeText) {
        const btResult = buildAppliesToFromText(cleanTypeText);
        if (btResult && btResult.fn) targetRestriction = (st) => btResult.fn(st);
      }

      // Who controls each of two targets, and a bound B sets against A (Spawnbroker).
      const exchangeSlotRules = exchangeMode === 'two_targets' ? _exchangeControlSlotRules(captured) : null;
      pushEff('2', EFFECT_TYPE.CONTROL, {
          exchangeControl: true,
          exchangeMode,
          exchangeTargetA: exchangeSelfId,
          exchangeTargetB: null,
          snapshotControllerA: null,
          snapshotControllerB: null,
          exchangeSelfId,
          shareTypeRequired,
          differentPlayersRequired,
          ...(/^two\s+other\s+target\b/i.test(captured) ? { exchangeOtherThanSource: true } : {}),
          ...(exchangeSlotRules ? { exchangeSlotRules } : {}),
          exchangeTargeted: _exchangeControlTargeted(captured),
        },
        { scope: 'targeted', selfTarget: false },
        `Exchange control of ${captured}.`,
        {
          opponentControlRequired: opponentCtrlRequired,
          neitherOwnNorControl: neitherOwnNorControlRequired,
          targetRestriction,
          maxTargets,
        });
    }
  }

  // Every targeted effect of `group` takes the target count of the one that has it ("Up to two target creatures each get +1/+0 and
  // gain haste": the grant is of the same two).
  function _propagateMaxTargets(group) {
    const maxT = group.find(e => e.maxTargets)?.maxTargets;
    if (!maxT) return;
    for (const eff of group) {
      if (eff.scope === 'targeted' && !eff.selfTarget) { eff.maxTargets = maxT; if (!eff.targetIds) eff.targetIds = []; }
    }
  }

  // A Saga chapter's "it" / "that creature" (_onSagaChapterLine): the target its line names, as a spell's pronoun is (the block below).
  // "I — Put a +1/+1 counter on target creature you control. It gains first strike and vigilance until end of turn." (Origin of
  // Captain America) gave the Saga itself first strike, and the chapter had no target picker. Not on a line where the Saga speaks
  // of itself ("This Saga gains …"), whose self effects stay its own.
  if (_sagaLineThresholds.size && !permanent.isSpell && !permanent.isManualEffect) {
    const masked = oracle.replace(/["\u201c][^"\u201d]*["\u201d]/g, (q) => ' '.repeat(q.length));
    for (const eff of effects) {
      if (eff.selfTarget !== true || eff.scope !== 'targeted' || eff._oraclePos === undefined) continue;
      // (A match may start on the full stop that ends the line before: Kardur's Vicious Return.)
      const pos = _getMatchContentPos(eff._oraclePos);
      if (!_onSagaChapterLine(pos)) continue;
      const ls = masked.lastIndexOf('\n', pos - 1) + 1;
      let le = masked.indexOf('\n', ls);
      if (le === -1) le = masked.length;
      const line = masked.slice(ls, le);
      if (/(?:^|[.;]\s+)this (?:saga|card|enchantment|permanent)\s+(?:gets?|gains?|has|loses?|becomes?)\b/i.test(line)) continue;
      const pm = /(?:^|[.;]\s+)((?:(?:until end of turn|until your next turn|then),?\s+)?(?:it|that (?:creature|permanent|land|artifact|enchantment))\s+(?:gets?|gains?|has|loses?)\b)/i.exec(line);
      if (!pm) continue;
      const at = pm.index + pm[0].length - pm[1].length;
      if (!/\btarget\b/i.test(line.slice(0, at))) continue;
      eff.selfTarget = false;
      eff._pronounTarget = true; // same target as the line's, never a slot of its own
      eff.appliesTo = null;
      // Its target's words, the controller as the control effect reads it (a rule of its own, judged by who controlled the permanent
      // before): read off the board, "an opponent controls" dropped the creature from the list once the chapter had taken it.
      const tm = [...line.slice(0, at).matchAll(/\btarget\s+([^.;\n]+)/gi)].pop();
      // (Not "or": "target creature or Vehicle you control" — Tales of Master Seshiro.)
      const words = tm ? tm[1].replace(/,?\s+(?:and|then)\b.*$/i, '').trim() : '';
      const ctrl = words.match(/\s+(?:(?:an?\s+)?opponents?\s+controls?|you\s+don'?t\s+control|you\s+control)$/i);
      const own = ctrl ? words.slice(0, ctrl.index).trim() : '';
      if (own && !/\b(?:player|opponent|spell|card|cards|ability)\b/i.test(own)) {
        const info = buildAppliesToFromText('target ' + own);
        if (info && typeof info.fn === 'function') eff.targetRestriction = info.fn;
        if (/^\s+you\s+control$/i.test(ctrl[0])) eff.youControlRequired = true;
        else eff.opponentControlRequired = true;
      } else if (!eff.targetRestriction) {
        const r = _pronounAntecedentRestriction(ls + at);
        if (r) eff.targetRestriction = r;
      }
      const t = _nextCombatToggleAt(ls + at);
      if (t) _andCond(eff, t, true);
    }
  }

  // Post-process: for instant/sorcery spell effects with scope:'targeted' from "target [type]" parsing, attach targetRestriction and
  // maxTargets so the UI can show target dropdowns with type filtering. Real spells come from Battlefield.addSpell, which clears
  // isManualEffect so the spell joins evaluation; they are recognised by isSpell instead.
  if (permanent.isManualEffect || permanent.isSpell) {
    // Spell effects only affect permanents that existed before the spell was cast (the engine enforces timestamp-order targeting).
    for (const eff of effects) eff.isSpellEffect = true;
    // For spells, "It"/"that creature" pronouns refer to the spell's target, not the spell card itself: selfTarget effects become
    // targeted effects with a dropdown so the user can select which creature the spell targets.
    for (const eff of effects) {
      // The card's own characteristics stay on the card: printed Changeling, "This card is colorless" (Ghostfire), and characteristic-defining P/T.
      if (permanent.isSpell && (eff.isCDA || (eff.type === EFFECT_TYPE.CDA_PT && !eff.notCDA) || eff.type === EFFECT_TYPE.SET_COLOR)) continue;
      // "That creature gets -13/-13 until end of turn instead if …" (Tragic Slip) replaces the sentence before it. Until that replacement
      // is modelled, leave it off the target rather than stacking it on top of the effect it replaces.
      if (permanent.isSpell && eff.selfTarget === true && eff._oraclePos !== undefined) {
        let sStart = eff._oraclePos;
        while (sStart < oracle.length && /[.\s;]/.test(oracle[sStart])) sStart++;
        const sEnd = oracle.indexOf('.', sStart);
        if (/\binstead\b/i.test(oracle.slice(sStart, sEnd === -1 ? oracle.length : sEnd))) continue;
      }
      if (eff.selfTarget === true && eff.scope === 'targeted') {
        eff.selfTarget = false;
        eff._pronounTarget = true; // same target as the sentence before, never a slot of its own
        eff.appliesTo = null;
        // In a fired ability, "this card / this creature gets …" is the ability's source (its name is written "this card", an "it" naming
        // the source "this creature": _resolveItToAbilitySource). It is pinned there and must stay when the target is picked (setTarget):
        // "Target creature gets -0/-X … and this card gets +X/+0" (Drana, Kalastria Bloodchief), "This creature gets +2/+2 …. Target
        // creature gets -2/-2" (Fleshformer) gave the target both halves.
        if (permanent.abilitySourceId && eff._oraclePos !== undefined &&
            /^[\s.,;]*(?:and\s+|then\s+)?this\s+[a-z]+\s+(?:gets?|gains?|has|loses?|becomes?|can't|can\b)/i.test(oracle.slice(eff._oraclePos, eff._oraclePos + 60))) {
          eff._sourceHalf = true;
        }
        // The pronoun takes its target's words: "Put a +1/+1 counter on target creature you control. It gains hexproof until end of turn"
        // (Snakeskin Veil). With no restriction the picker offered every permanent, the opponent's and lands included.
        if (!eff.targetRestriction) {
          const _r = _pronounAntecedentRestriction(eff._oraclePos);
          if (_r) eff.targetRestriction = _r;
        }
      }
    }
    // The same in a fired ability, where the pronoun was already written out as the target: "If a creature died this turn, target creature
    // gets -13/-13 until end of turn instead" (Tragic Banshee) is left out rather than given a second target slot beside the -1/-1 it replaces.
    if (permanent.isManualEffect && !permanent.isSpell) {
      for (let i = effects.length - 1; i >= 0; i--) {
        const eff = effects[i];
        if (eff.scope !== 'targeted' || eff.selfTarget || eff._oraclePos === undefined) continue;
        let sStart = eff._oraclePos;
        while (sStart < oracle.length && /[.\s;]/.test(oracle[sStart])) sStart++;
        const sEnd = oracle.indexOf('.', sStart);
        const sentence = oracle.slice(sStart, sEnd === -1 ? oracle.length : sEnd);
        if (/^if\b[^,]*,\s*target\b/i.test(sentence) && /\binstead$/i.test(sentence.trim()) &&
            effects.some(o => o !== eff && o.scope === 'targeted' && !o.selfTarget && o._oraclePos !== undefined && o._oraclePos < eff._oraclePos)) {
          effects.splice(i, 1);
        }
      }
    }
    // Also scan for maxTargets from any effect that has it and propagate to all from the same source. (A modal spell's modes are each a
    // spell of their own, so there it is done mode by mode once the modes are tagged, below: "Two target creatures each get +2/+0" gave
    // Invigorated Rampage's other mode, "Target creature gets +4/+0", a picker of two.)
    // ("Target creature you control gains …. If this spell was kicked, instead any number of target creatures you control gain …": one target until
    // the toggle is on. Divine Resilience.)
    if (permanent.isSpell && permanent.additionalCostLabel && effects.some(e => e.maxTargets > 1 && e.asLongAsCondition) &&
        effects.some(e => e.scope === 'targeted' && !e.selfTarget && !e.maxTargets && e.asLongAsCondition) &&
        /\bif [^.,\n]*, instead (?:any number of|up to \w+|two|three) target\b/i.test(card.oracle_text || '')) permanent._oneTargetUnpaid = true;
    if (!(_isModalSpell && _modalModeLineMap.size > 0)) _propagateMaxTargets(effects);
  }

  // --- Phasing out a target, in a fired ability or a spell (CR 702.26) ---
  // (Before the modes are tagged: "• Target creature an opponent controls phases out" is a mode - Sapphire Charm.)
  // "Target creature phases out." (Vodalian Illusionist), "Any number of target nonland permanents you control phase out." (Clever
  // Concealment), "Put a +1/+1 counter on target creature. It phases out." (Slip Out the Back), "Untap another target nonland
  // permanent, then it phases out" (The Pandorica). Phasing is done, not kept, as turning face down is: each is a marker (_phaseMarker)
  // that applies to nothing and gives the ability its picker; once a target is picked Battlefield._applyFiredPhase phases it out, and
  // the engine treats it as though it doesn't exist. Not one that phases out later ("at the beginning of the next end step" - Vronos,
  // Masked Inquisitor; "at end of combat"). How long it stays out ("until this enchantment leaves the battlefield" - Oubliette) is
  // the player's: removing the fired ability phases it back in.
  const _phaseFired = permanent.isTriggeredAbility || permanent.isActivatedAbility || permanent.isSpell;
  // --- "The Ring tempts you" (CR 701.54) ---
  // Done, not kept: a marker that applies to nothing and says that this spell, fired ability or Saga's chapter tempts its controller (cards-ring.js).
  if (/\bthe ring tempts you\b/i.test(oracle)) {
    const unquoted = oracle.replace(/["“][^"”]*["”]/g, (q) => ' '.repeat(q.length));
    for (const tm of unquoted.matchAll(/\bthe ring tempts you\b/gi)) {
      const before = unquoted.slice(0, tm.index), onSaga = _onSagaChapterLine(tm.index);
      if ((!_phaseFired && !onSaga) || /\b(?:when|whenever)\s+$/i.test(before)) continue;
      // (A spell's ability in another zone, "{3}{B}, Exile this card from your graveyard: The Ring tempts you.", is no part of casting it: Gollum's Bite.)
      if (permanent.isSpell && _isInActivatedEffect(tm.index)) continue;
      // ("That player loses the game if the Ring has tempted you four or more times this game. Otherwise, the Ring tempts you.")
      const unless = /\bif the ring has tempted you (\w+) or more times this game\.\s+otherwise,\s+$/i.exec(before);
      const cond = !unless && _getConditionForSentence(tm.index);
      pushEff('7c', EFFECT_TYPE.MODIFY_PT, { power: 0, toughness: 0 }, { appliesTo: null, scope: 'targeted', selfTarget: true }, 'The Ring tempts you.',
        { _oraclePos: tm.index, _ringMarker: true, ...(unless ? { _ringUnless: WORD_TO_NUM[unless[1].toLowerCase()] || 4 } : {}), ...(cond ? { asLongAsCondition: cond } : {}),
          ...(onSaga ? { _ringChapters: _sagaLineChapters.get(oracle.slice(0, tm.index).split('\n').length - 1) || [1] } : {}) });
    }
  }
  // --- "Amass Orcs 2" (CR 701.47a) ---
  // The Army you choose becomes an Orc in addition to its other types, for good; the token and the counters are the player's. It is picked with the
  // reference picker ("Amassed Army"), as the ability may have targets of its own; a lone Army is chosen by itself (Battlefield._chooseOnlyArmy).
  if (/\bamass(?:es)?\b/i.test(oracle)) {
    const unquoted = oracle.replace(/["“][^"”]*["”]/g, (q) => ' '.repeat(q.length)), kinds = new Set();
    for (const am of unquoted.matchAll(/(\bits controller )?\bamass(?:es)? ([A-Z][\w'-]*) (?:\w+)\b/gi)) {
      const type = singularizeCreatureType(capitalizeFirst(am[2])), onSaga = _onSagaChapterLine(am.index);
      const kind = type + (onSaga ? oracle.slice(0, am.index).split('\n').length : '');   // (Each chapter for itself: the first may have been skipped.)
      if ((!_phaseFired && !onSaga) || kinds.has(kind) || /\beach player\s+$/i.test(unquoted.slice(0, am.index))) continue;
      if (permanent.isSpell && _isInActivatedEffect(am.index)) continue;
      kinds.add(kind);
      const cond = _getConditionForSentence(am.index);
      pushEff('4', EFFECT_TYPE.ADD_TYPE, { subtypes: [type], onRef: true, refPermId: permanent._chosenRefPermId || null }, { appliesTo: () => true, scope: 'global' },
        `The Army you amassed becomes ${/^[AEIOU]/.test(type) ? 'an' : 'a'} ${type} in addition to its other types.`, { _oraclePos: am.index, ...(cond ? { asLongAsCondition: cond } : {}) });
      permanent._refPick = { filter: 'Army creature', isTarget: false, excludeSource: false, youControl: !am[1], label: 'Amassed Army' };
    }
  }
  // --- "You get an emblem with …" (CR 114): who gets it, for cards-emblems.js to give it. ---
  if (_emblems) for (const em of oracle.matchAll(new RegExp(`\\b(${_EMBLEM_WHO}) gets? emblem number (\\d+)`, 'gi'))) {
    const who = em[1].toLowerCase(), cond = _getConditionForSentence(em.index);
    if (who === 'target player') permanent._targetsChosenPlayer = true;
    if (who === 'target opponent') permanent._targetsOpponentPlayer = true;
    pushEff('7c', EFFECT_TYPE.MODIFY_PT, { power: 0, toughness: 0 }, { appliesTo: null, scope: 'targeted', selfTarget: true }, `${capitalizeFirst(who)} ${who === 'you' ? 'get' : 'gets'} an emblem.`,
      { _oraclePos: em.index, _emblemMarker: { who, n: +em[2], text: _emblems.abilities[em[2] - 1] }, ...(cond ? { asLongAsCondition: cond } : {}) });
  }
  if (_phaseFired || (_sagaLineThresholds.size && !permanent.isManualEffect)) {
    const masked = oracle.replace(/["“][^"”]*["”]/g, (q) => ' '.repeat(q.length));
    // (Commas inside the subject - "Target artifact, creature, or land phases out" (Reality Ripple) - but not ", then it phases out", which is the
    // pronoun's.)
    const phaseRegex = /\b((?:up to \w+\s+|any number of\s+)?(?:another\s+|other\s+)?target\s+(?:(?!,\s*then\b)[^.;:"])+?|it|they|that (?:creature|permanent)|those (?:creatures|permanents))\s+phases?\s+out\b/gi;
    let pm;
    const _phasedAt = new Set();
    while ((pm = phaseRegex.exec(masked)) !== null) {
      // A Saga's chapter phases its target out as it happens ("I, II — Another target nonland permanent phases out." - The Phasing of
      // Zhalfir): a pick for each of its lore counters (_phaseChapters).
      if (!_phaseFired && !(_onSagaChapterLine(pm.index) && /\btarget\b/i.test(pm[1]))) continue;
      const before = masked.slice(0, pm.index);
      // "When this card enters, it and up to one target creature you control phase out" (U.S.S. Defiant, Mirror Migrant): the card phases out
      // beside the target.
      const withSelf = /\btarget\b/i.test(pm[1]) ? before.match(/\b(?:it|this (?:creature|permanent|artifact|card))\s+and\s+$/i) : null;
      // The subject opens its sentence or clause ("When …, target creature phases out", "…, then it phases out").
      if (!/(?:^|[.;:,—•\n]\s*|\bthen\s+|\bif you do,?\s+)$/i.test(withSelf ? before.slice(0, withSelf.index) : before)) continue;
      if (/^\s+(?:at|during)\b/i.test(masked.slice(pm.index + pm[0].length))) continue;
      if (withSelf) {
        pushEff('7c', EFFECT_TYPE.MODIFY_PT, { power: 0, toughness: 0 },
          { appliesTo: null, scope: 'targeted', selfTarget: true },
          'This permanent phases out.', { _oraclePos: withSelf.index, _phaseMarker: true, _phaseWho: 'source' });
        _phasedAt.add(withSelf.index);
      }
      const subj = pm[1].trim();
      // ("Target permanent can't phase out" — Spatial Binding: a rule, not phasing.)
      if (/\b(?:can't|cannot|can not|doesn't|don't|won't)$/i.test(subj)) continue;
      let built, text;
      if (/\btarget\b/i.test(subj)) {
        text = subj;
        built = buildAppliesToFromText(text);
        if (!built || !built.isSpellTarget) continue;
      } else {
        // A pronoun: the target before it (_pronounAntecedentInfo, read whatever verb follows).
        built = _pronounAntecedentInfo(pm.index, true);
        if (!built) continue;
        const ant = [...before.matchAll(/\b(?:(?:up to \w+|any number of|another|other)\s+)*target\s+[^.;,:"]+/gi)].pop();
        text = ant ? ant[0].replace(/\s+(?:until|this turn)\b.*$/i, '').trim() : 'target permanent';
      }
      const desc = `${text.charAt(0).toUpperCase() + text.slice(1)} ${/^(?:any number of|up to (?!one\b)\w+|two|three)\b/i.test(text) ? 'phase' : 'phases'} out.`;
      const eff = pushEff('7c', EFFECT_TYPE.MODIFY_PT, { power: 0, toughness: 0 },
        { appliesTo: null, scope: 'targeted', selfTarget: false },
        desc, { _oraclePos: pm.index, _phaseMarker: true });
      _applyTargetInfo(eff, built, built.fn);
      if (!eff.targetRestriction) eff.targetRestriction = built.fn || null;
      // ("Target creature phases out. If this spell was kicked, … instead" - Galadriel's Dismissal; "If that permanent is black, exile it instead"
      // - Divine Smite.)
      const cond = _getConditionForSentence(pm.index);
      if (cond) eff.asLongAsCondition = cond;
      if (!_phaseFired) {
        eff._phaseChapters = _sagaLineChapters.get(oracle.slice(0, pm.index).split('\n').length - 1) || [1];
        if (eff._phaseChapters.length > 1) { eff.maxTargets = eff._phaseChapters.length; eff.targetIds = eff.targetIds || []; }
      }
      // "It can't phase in for as long as this card remains tapped" (The Pandorica): Battlefield.phaseInStop.
      const held = /^[^\n]*?\b(?:it|they|that permanent|those permanents) can't phase in\b/i.exec(masked.slice(pm.index));
      const heldFor = held && _getConditionOfOwnSentence(pm.index + held[0].length - 14);
      if (heldFor && heldFor._lasts) eff._cantPhaseIn = heldFor;
      _phasedAt.add(pm.index);
    }
    // No target: the card itself ("{3}{U}{U}: This creature phases out." - Mist Dragon; "• Vision phases out." - a mode; "if Kaito entered
    // this turn, he phases out"), what it is attached to ("{U}{U}: Enchanted creature phases out." - Vanishing; Robe of Stars), or a
    // group ("All permanents you control phase out." - Teferi's Protection; "each creature target player controls phases out instead" -
    // Galadriel's Dismissal kicked; "untap all creatures, then those creatures phase out" - Out of Time). Each is a marker too
    // (_phaseWho 'source' / 'attached' / 'group'); _applyFiredPhase works out who it is once, as the ability resolves, and keeps that
    // list. Not a group the player chooses ("that weren't chosen this way", "permanents of that type", "Those permanents", after
    // "choose") and not "this creature and that creature" (Dream Fighter: the other is whatever it fought).
    // A Saga's chapter phases a group out as its lore counter is put on ("I — All artifacts and creatures phase out." - The City on the Edge of
    // Forever): _phaseChapters, once for each chapter of the line (Battlefield._applyChapterPhase).
    const otherRegex = /\b(this (?:creature|permanent|artifact|enchantment|land|card)|equipped creature|enchanted (?:creature|permanent)|he|she|(?:all|each) (?:(?!\bthen\b|\band\b(?!\s+(?:artifacts?|creatures?|enchantments?|lands?|planeswalkers?|battles?)\b))[^.;:,"])+?|those creatures|they)\s+phases?\s+out\b/gi;
    while ((pm = otherRegex.exec(masked)) !== null) {
      if (_phasedAt.has(pm.index)) continue;
      if (!_phaseFired && !_onSagaChapterLine(pm.index)) continue;
      const before = masked.slice(0, pm.index);
      if (!/(?:^|[.;:,—•\n]\s*|\bthen\s+|\bif you do,?\s+)$/i.test(before)) continue;
      const after = masked.slice(pm.index + pm[0].length);
      if (/^\s+(?:at|during)\b/i.test(after)) continue;
      const subj = pm[1].trim();
      let who, built = null, text = subj;
      if (/^(?:this|he|she)\b/i.test(subj)) {
        // ("he" is the card only when nothing else has been named: "if Kaito entered this turn, he phases out".)
        if (/^(?:he|she)$/i.test(subj) && /\btarget\b/i.test(before)) continue;
        who = 'source';
        text = /^(?:he|she)$/i.test(subj) ? 'this permanent' : subj;
      } else if (/^(?:equipped|enchanted)\b/i.test(subj)) {
        who = 'attached';
      } else {
        who = 'group';
        if (/^(?:those creatures|they)$/i.test(subj)) {
          // "Untap all creatures, then those creatures phase out" (Out of Time): the group just named.
          const ante = before.match(/\buntap all ([^.,;]+?),?\s+then\s+$/i);
          if (!ante) continue;
          text = 'all ' + ante[1];
        }
        if (/\b(?:chosen|choose|this way|of that type|phased|phase in|with phasing)\b/i.test(text)) continue;
        // "Choose target opponent. … All nonland permanents they control phase out." (Teferi's Reproach)
        let groupText = text.replace(/^(?:all|each)\s+/i, '');
        if (/\bthey control$/i.test(groupText)) {
          if (!/\btarget opponent\b/i.test(before)) continue;
          groupText = groupText.replace(/\bthey control$/i, 'target opponent controls');
          text = text.replace(/\bthey control$/i, 'target opponent controls');
        }
        built = buildAppliesToFromText(groupText);
        if (!built || !built.fn || built.isSelf || built.isSpellTarget || built.isTargeted) continue;
      }
      // (A chapter's: a group only, and none that waits for a player to be picked.)
      if (!_phaseFired && (who !== 'group' || /\btarget\b/i.test(text))) continue;
      // "This creature phases out unless you pay {U}{U}." (Vaporous Djinn): whether it was paid is asked.
      let cond = _getConditionForSentence(pm.index) || null;
      const unless = after.match(/^\s+unless you pay ((?:\{[^}]+\})+)/i);
      if (unless) {
        const token = _askStatic(`You paid ${unless[1]}`);
        if (!token) continue;
        cond = _parseCondition(token.replace(/ paid\]$/, ' not paid]'));
      }
      const plural = /^(?:all|those|they)\b/i.test(text);
      const desc = `${text.charAt(0).toUpperCase() + text.slice(1)} ${plural ? 'phase' : 'phases'} out.`;
      const eff = pushEff('7c', EFFECT_TYPE.MODIFY_PT, { power: 0, toughness: 0 },
        who === 'group' ? { appliesTo: built.fn, scope: 'global', selfTarget: false }
          : { appliesTo: null, scope: 'targeted', selfTarget: who === 'source' },
        desc, { _oraclePos: pm.index, _phaseMarker: true, _phaseWho: who, ...(cond ? { asLongAsCondition: cond } : {}) });
      if (who === 'group') _applyTargetInfo(eff, built, null);
      // "Until the end of your next turn, they can't phase in" (Teferi, Timeless Voyager): until the player removes the fired ability, as the
      // site has no turns (Battlefield.phaseInStop).
      if (who === 'group' && /^\.\s+(?:until [^.,]+,\s*)?(?:they|those (?:creatures|permanents)) can't phase in(?: until [^.,]+)?\./i.test(after)) eff._cantPhaseIn = () => true;
      if (!_phaseFired) eff._phaseChapters = _sagaLineChapters.get(oracle.slice(0, pm.index).split('\n').length - 1) || [1];
    }
  }

  // --- Turning face down / face up, in a fired ability or a spell ---
  // (Before the modes are tagged, like phasing: "• Turn target face-down creature face up" is a mode - Expose the Culprit.)
  // "Turn target creature face down. It's a 2/2 Cyberman artifact creature." (Cyber Conversion), "turn any number of target tapped
  // nontoken creatures face down. They're 2/2 Horror creatures." (Illithid Harvester), "Turn target face-down creature face up."
  // (Ixidor, Reality Sculptor). Turning is done, not kept: as with attaching, each target is a marker (_faceMarker) that applies to
  // nothing and only gives the ability its picker; once a target is picked Battlefield._applyFiredFace turns it. The sentence after
  // "face down" that says what it is gives its face-down characteristics (CR 708.2a) and no effect of its own: the target-picked
  // 2/2 Cyberman artifact creature is what is face down, not a face-down 2/2 that later becomes one.
  if (permanent.isTriggeredAbility || permanent.isActivatedAbility || permanent.isSpell) {
    const faceRegex = /\bturn\s+((?:up to \w+\s+|any number of\s+)?(?:(?:an)?other\s+)?target\s+[^.;]+?)\s+face\s+(down|up)\b/gi;
    let fm;
    while ((fm = faceRegex.exec(oracle)) !== null) {
      if ((oracle.slice(0, fm.index).match(/"/g) || []).length % 2) continue;
      const text = fm[1].trim(), dir = fm[2].toLowerCase();
      const built = buildAppliesToFromText(text);
      if (!built.isSpellTarget) continue;
      let as = null;
      if (dir === 'down') {
        const from = fm.index + fm[0].length;
        // (By here a pronoun subject reads as the target: "It's a 2/2 …" is "Target creature is a 2/2 …".)
        const am = oracle.slice(from).match(/^\.\s+(?:it's|it is|they're|they are|(?:that|those|target) (?:[a-z]+ )?(?:creatures?|permanents?) (?:is|are))\s+(?:an?\s+)?(?:(\d+)\/(\d+)\s+)?([a-z' -]+?)\s*(?=[.;\n]|$)/i);
        if (am) {
          const types = [], subtypes = [];
          for (const w of am[3].trim().split(/\s+/)) {
            const t = normalizeTypeWord(w.toLowerCase());
            if (t && t.check === 'type') { if (!types.includes(t.value)) types.push(t.value); }
            else subtypes.push(singularizeCreatureType(w));
          }
          // ("It's a Forest land", Yedora: no creature, so no power and toughness.)
          if (types.includes('Creature') ? am[1] : types.length) {
            as = { power: am[1] ? parseInt(am[1], 10) : null, toughness: am[2] ? parseInt(am[2], 10) : null, types, subtypes };
            // The type and base P/T effects that sentence made (they carry no position): what it says is what is face down.
            const same = (a, b) => (a || []).slice().sort().join() === (b || []).slice().sort().join();
            for (let i = effects.length - 1; i >= 0; i--) {
              const e = effects[i];
              if (e.scope !== 'targeted' || e.selfTarget || e._faceMarker) continue;
              const pr = e.params || {};
              const typeEff = (e.type === EFFECT_TYPE.ADD_TYPE || e.type === EFFECT_TYPE.SET_TYPE || e.type === 'set_types') &&
                same(pr.subtypes, subtypes) && same((pr.types || pr.addTypes || []).filter(t => t !== 'Creature'), types.filter(t => t !== 'Creature'));
              const ptEff = am[1] && e.type === EFFECT_TYPE.SET_PT && pr.power === as.power && pr.toughness === as.toughness;
              if (typeEff || ptEff) effects.splice(i, 1);
            }
          }
        }
      }
      const desc = `Turn ${text} face ${dir}.` + (as ? ` It's a ${as.power != null ? `${as.power}/${as.toughness} ` : ''}${[...as.subtypes, ...as.types].join(' ')}.` : '');
      const eff = pushEff('7c', EFFECT_TYPE.MODIFY_PT, { power: 0, toughness: 0 },
        { appliesTo: null, scope: 'targeted', selfTarget: false },
        desc.charAt(0).toUpperCase() + desc.slice(1), { _oraclePos: fm.index, _faceMarker: dir, faceDownAs: as });
      _applyTargetInfo(eff, built, built.fn);
      if (!eff.targetRestriction) eff.targetRestriction = built.fn || null;
    }
  }

  // --- A target compared with a number the player noted, in a fired ability ---
  // "Tap target creature with power less than or equal to the highest number you noted for cards named Custodi Peacekeeper." The
  // number is noted while drafting, so the board cannot show it: it is typed into the fired ability's value box (cdaUserValue;
  // untyped is 0), as Bell Borca's noted number is. Tapping stays the player's, so the target is a marker (_tapMarker) that applies
  // to nothing and only gives the ability its picker, narrowed by the typed number.
  if (permanent.isTriggeredAbility || permanent.isActivatedAbility || permanent.isSpell) {
    const notedRegex = /\btap\s+((?:up to \w+\s+)?target\s+[^.;]+?)\s+with\s+(power|toughness|mana\s+value)\s+(less|greater)\s+than\s+(or\s+equal\s+to\s+)?the\s+(?:highest|greatest)\s+number\s+you\s+noted\b[^.;]*/gi;
    let nm;
    while ((nm = notedRegex.exec(oracle)) !== null) {
      if ((oracle.slice(0, nm.index).match(/"/g) || []).length % 2) continue;
      const text = nm[1].trim();
      const built = buildAppliesToFromText(text);
      if (!built.isSpellTarget || !built.fn) continue;
      const stat = /^mana/i.test(nm[2]) ? 'manaValue' : nm[2].toLowerCase();
      const less = /less/i.test(nm[3]), orEqual = !!nm[4], pseudoId = permanent.id;
      const baseFn = built.fn;
      const restriction = (st, all, ctrl) => {
        if (!baseFn(st, all, ctrl)) return false;
        const v = stat === 'manaValue' ? (st.manaValue || 0) : st[stat];
        if (v === null || v === undefined) return false;
        const holder = Battlefield.getPermById(pseudoId);
        const ref = (holder && holder.cdaUserValue) || 0;
        return less ? (orEqual ? v <= ref : v < ref) : (orEqual ? v >= ref : v > ref);
      };
      const words = nm[0].trim();
      const eff = pushEff('7c', EFFECT_TYPE.MODIFY_PT,
        { power: 0, toughness: 0, userAdjustable: true, forEachDesc: 'highest number you noted' },
        { appliesTo: null, scope: 'targeted', selfTarget: false },
        words.charAt(0).toUpperCase() + words.slice(1) + '.', { _oraclePos: nm.index, _tapMarker: true });
      _applyTargetInfo(eff, built, restriction);
      if (!eff.targetRestriction) eff.targetRestriction = restriction;
    }
  }

  // --- Exchanges of a number of the card (CR 701.10e, 701.10g) ---
  // "Exchange your life total with this creature's toughness" (Tree of Redemption, Evra), "Exchange target opponent's life total with …" (Tree of
  // Perdition): its toughness becomes that life total as the ability resolves, for good, in layer 7b (rulings); the life total is set by hand
  // (Battlefield.exchangeNote). "Exchange its power and the power of target creature it's blocking until end of combat" (Serene Master): each
  // gets the other's, as it resolves.
  if (permanent.isActivatedAbility || permanent.isTriggeredAbility) {
    const own = { appliesTo: null, scope: 'targeted', selfTarget: false };   // (pinned to the source: _pinAbilityEffectsToSource)
    const life = oracle.match(/\bexchange (your|target opponent's) life total with (?:its|this (?:card|creature)'s) (power|toughness)\b/i);
    if (life) {
      const eff = pushEff('7b', EFFECT_TYPE.SET_PT, { exchange: { with: /^your$/i.test(life[1]) ? 'you' : 'opponent', stat: life[2].toLowerCase() } },
        own, `${life[0].charAt(0).toUpperCase()}${life[0].slice(1)}.`, { _oraclePos: life.index });
      if (eff.params.exchange.with === 'opponent') permanent._targetsOpponentPlayer = true;
    }
    const power = oracle.match(/\bexchange (?:its|that creature's|this (?:card|creature)'s) power and the power of (target [^.]+?)( until end of (?:combat|turn))?(?=\.|$)/i);
    if (power) {
      const words = power[1].replace(/\bit(?:'s| is) blocking\b/i, 'blocked by this creature'), b = buildAppliesToFromText(words);
      const desc = `${power[0].charAt(0).toUpperCase()}${power[0].slice(1)}.`;
      if (b.isSpellTarget && b.fn) {
        const theirs = pushEff('7b', EFFECT_TYPE.SET_PT, { exchange: { with: 'source', stat: 'power' } }, { appliesTo: null, scope: 'targeted', selfTarget: false }, desc, { _oraclePos: power.index });
        _applyTargetInfo(theirs, b, b.fn);
        pushEff('7b', EFFECT_TYPE.SET_PT, { exchange: { with: 'target', stat: 'power' } }, own, desc,
          { _oraclePos: power.index, _sourceHalf: true });
      }
    }
  }

  // --- Tag and sort modal spell effects by mode order ---
  // For modal spells, tag each effect with its modalModeIndex based on which oracle line it was parsed from. Uses _oraclePos (regex
  // match position) when available, falling back to desc-based specificity matching.
  if (_isModalSpell && _modalModeLineMap.size > 0) {
    // Helper: map oracle char position → modal mode index
    function _getModalModeForPos(pos) {
      let adj = pos;
      while (adj < oracle.length && /[.\s;]/.test(oracle[adj])) adj++;
      const lineNum = oracle.substring(0, adj).split('\n').length - 1;
      return _modalModeLineMap.has(lineNum) ? _modalModeLineMap.get(lineNum) : -1;
    }
    const oLines = oracle.split('\n');
    const sortedModes = [..._modalModeLineMap.entries()].sort((a, b) => a[0] - b[0]);
    for (const eff of effects) {
      // On a permanent, a characteristic-defining ability is a static ability of the card (CR 604.3), never a mode. Guessed into one by
      // its words, "Domain — this card's power and toughness are each equal to …" went with the modes of "Whenever this creature attacks,
      // choose one —" (Territorial Kavu).
      if (((eff.type === EFFECT_TYPE.CDA_PT && !eff.notCDA) || eff.isCDA) &&
          !permanent.isSpell && !permanent.abilitySourceId && !permanent.isManualEffect) continue;
      // Primary: use _oraclePos if available (set by boost/haveAbility/loseAll parsers)
      if (eff._oraclePos !== undefined) {
        const mode = _getModalModeForPos(eff._oraclePos);
        if (mode >= 0) { eff.modalModeIndex = mode; continue; }
        // A d20 spell's lines outside its table happen whatever the roll: "Creatures you control gain vigilance and trample until end of turn. Roll
        // a d20." (Overwhelming Encounter).
        // (So is an amassing beside the modes: Orcish Medicine.)
        if (_isD20Spell || eff.params.onRef) continue;
        // On a permanent, a line outside the bullets is no mode at all: "Attacking creatures you control have deathtouch. / {1}{G}, {T}:
        // Choose one — • …" (Bow of Nylea). Guessed into a mode by its words, the static effect was switched off with that mode. (The
        // position can miss a line that is a mode, so the line's own words decide: one that is the text of a mode belongs to it.)
        if (!permanent.isSpell && !permanent.abilitySourceId && !permanent.isManualEffect) {
          const norm = (t) => String(t || '').toLowerCase().replace(/[^a-z0-9]+/g, '');
          let at = eff._oraclePos;
          while (at < oracle.length && /[.\s;]/.test(oracle[at])) at++;
          const lineEnd = oracle.indexOf('\n', at);
          const lineText = norm(oracle.slice(oracle.lastIndexOf('\n', at - 1) + 1, lineEnd < 0 ? oracle.length : lineEnd));
          const k = (permanent.modalModeTexts || []).findIndex(t => {
            const m = norm(t);
            return m && lineText && (m.includes(lineText.slice(0, 24)) || lineText.includes(m.slice(0, 24)));
          });
          if (k >= 0) eff.modalModeIndex = k;
          continue;
        }
      }
      // Fallback: desc-based specificity matching (penalize unmatched line words)
      const effDesc = (eff.desc || '').toLowerCase();
      let bestMode = 0, bestSpec = -Infinity;
      // (A d20 spell's other lines are candidates too, as no mode: see above.)
      const candidates = _isD20Spell
        ? oLines.map((_, li) => [li, _modalModeLineMap.has(li) ? _modalModeLineMap.get(li) : -1])
        : sortedModes;
      for (const [lineIdx, modeIdx] of candidates) {
        const lineText = (oLines[lineIdx] || '').toLowerCase();
        if (!lineText) continue;
        const words = lineText.replace(/[^a-z0-9+\-/ ]/g, '').trim().split(/\s+/).filter(w => w.length > 2);
        const hits = words.filter(w => effDesc.includes(w)).length;
        const misses = words.filter(w => !effDesc.includes(w)).length;
        const spec = hits * 10 - misses;
        if (spec > bestSpec) { bestSpec = spec; bestMode = modeIdx; }
      }
      if (bestMode >= 0) eff.modalModeIndex = bestMode;
    }
    // On a permanent, the modes of a triggered or activated ability ("When this creature enters or the creature it haunts dies, choose one — •
    // Creatures you control get +1/+1 until end of turn. • …", Orzhov Pontiff) are the ability's: they do nothing until it is fired, and
    // firing parses the picked mode on its own. Read with the card, the first mode stood as a static effect.
    if (!permanent.isSpell && !permanent.abilitySourceId && !permanent.isManualEffect) {
      // (By the lines' words, not their numbers: lines have come and gone since the modes were counted.)
      const norm = (t) => String(t || '').toLowerCase().replace(/[^a-z0-9]+/g, '');
      const modeNorms = (permanent.modalModeTexts || []).map(norm);
      // The card's text as printed: by now the trigger's own line has been taken out of what is parsed.
      const nowLines = String(permanent.oracleText || card.oracle_text || '').split('\n');
      const isBullet = (l) => /^\s*\u2022/.test(l || '');
      // A mode's own words first: two modes can open alike ("Target creature you control gets +2/+0 …" / "Target creature you control gains
      // menace and haste …", Ferocification), and the first 24 letters then found only the first.
      const modeOfLine = (l) => {
        const n = norm(l);
        if (!n) return -1;
        const exact = modeNorms.indexOf(n);
        return exact >= 0 ? exact : modeNorms.findIndex(m => m && (m.includes(n.slice(0, 24)) || n.includes(m.slice(0, 24))));
      };
      // A mode the parser rewrote ("• Earthbend 3." read as "Target land you control becomes a 0/0 creature …", Bumi, King of Three Trials)
      // has no words of the printed line: when every bullet is a mode, the mode's bullet is the one in its place.
      const bulletLines = nowLines.map((l, i) => isBullet(l) ? i : -1).filter(i => i >= 0);
      const ofAbility = (mode) => {
        let line = nowLines.findIndex(l => isBullet(l) && modeOfLine(l) === mode);
        if (line < 0 && bulletLines.length === modeNorms.length) line = bulletLines[mode];
        if (line === undefined || line < 0) return false;
        while (line > 0 && isBullet(nowLines[line])) line--;
        // (Without its ability word: "Landfall \u2014 Whenever a land you control enters, choose one \u2014", Felidar Retreat.)
        const head = (nowLines[line] || '').trim().replace(/^[^\n.:;"\u2014]+\u2014\s*(?=(?:when(?:ever)?|at)\b)/i, '');
        // ("Whenever you scry, choose one and Glorfindel gets +1/+1 until end of turn." is such a head too.)
        // (Nor an activated ability's: "{G}: Choose one. Activate only once each turn.", Skinshifter, stood as a 4/4 Rhino unfired.)
        // ("…, choose one. If you have no cards in hand, choose one or more instead.", Captain James T. Kirk, is one too.)
        return !isBullet(head) && (_isTriggeredSentence(head) ? /\bchoose\b[^.]*$/i.test(head) || !!_modalTriggerHeader(head) : !!(_modalTriggerHeader(head) || _modalActivatedHeader(head)));
      };
      for (let i = effects.length - 1; i >= 0; i--) {
        if (effects[i].modalModeIndex !== undefined && ofAbility(effects[i].modalModeIndex)) effects.splice(i, 1);
      }
    }
    // A permanent none of whose effects is a mode's has no mode to pick: its bullets are an ability's, chosen when that is fired, so the Modes
    // button stays off the card.
    if (!permanent.isSpell && !permanent.abilitySourceId && !permanent.isManualEffect &&
        !effects.some(e => e.modalModeIndex !== undefined)) permanent.isModalSpell = false;
    // Sort effects by modalModeIndex to ensure card text order
    effects.sort((a, b) => (a.modalModeIndex ?? 999) - (b.modalModeIndex ?? 999));
    // A spell's target counts, mode by mode (see _propagateMaxTargets above).
    if (permanent.isManualEffect || permanent.isSpell) {
      for (const mi of new Set(effects.map(e => e.modalModeIndex))) _propagateMaxTargets(effects.filter(e => e.modalModeIndex === mi));
    }
    if (!permanent.modalRepeatable) {
      const allModeIndices = [...new Set([..._modalModeLineMap.values()])].sort((a, b) => a - b);
      const maxActive = permanent.modalMaxActive ?? 1;
      const initiallyActive = new Set(maxActive === Infinity ? allModeIndices : allModeIndices.slice(0, maxActive));
      for (const eff of effects) {
        if (eff.modalModeIndex !== undefined) eff.disabled = !initiallyActive.has(eff.modalModeIndex);
      }
    }
  }

  // --- "exiled with" / "in exile with" ability-granting effects (Layer 6) ---
  // "[subject] (has|have) all activated abilities of [all] cards [you own] (in exile with | exiled with) <ref>." Covers Mairsil the
  // Pretender ("...all cards you own in exile with cage counters on them") and Agatha's Soul Cauldron ("creatures you control with
  // +1/+1 counters ... exiled with this card"). oracleRaw is already self-ref-normalized (card name → "this card").
  if (!effects.some(e => e.type === EFFECT_TYPE.GAIN_ACTIVATED_FROM_EXILE)) {
    // The optional word before "cards" is captured so a "creature cards exiled with…" scope (Agatha's Soul Cauldron) can be honored:
    // the engine then only gains from cards that are creatures in exile, using their COMPUTED zone state (so Grist, the Hunger Tide qualifies).
    const exiledWithRegex = /^(.+?)\s+(?:has|have)\s+all\s+activated(\s+and\s+triggered)?\s+abilities\s+of\s+(?:all\s+|each\s+)?(\w+\s+)?cards?\s+(you\s+own\s+)?(?:in\s+exile\s+with|exiled\s+with)\s+([^.\n]+)/im;
    const exiledWithMatch = exiledWithRegex.exec(oracleRaw);
    if (exiledWithMatch) {
      const subjectRaw = exiledWithMatch[1].trim().toLowerCase();
      const includeTriggered = !!exiledWithMatch[2];
      const _typeWord3 = (exiledWithMatch[3] || '').trim().toLowerCase();
      const requireCreature = _typeWord3 === 'creature';
      // Any other type qualifier ("land cards exiled with…" - Steward of the Harvest) gates the engine on the exiled card's printed type line.
      // Creature keeps its computed-zone path below.
      const _typeInfo3 = (_typeWord3 && !requireCreature) ? normalizeTypeWord(_typeWord3) : null;
      const requireCardType = _typeInfo3 ? _typeInfo3.value : null;
      const requireOwnerMatch = !!(exiledWithMatch[4] && /you\s+own/i.test(exiledWithMatch[4]));
      const refRaw = exiledWithMatch[5].trim().toLowerCase();

      // Parse params from the reference clause
      let filterCounter = null;
      let filterTagToSource = false;
      // "cage counters on them" / "cage counter on them" → filterCounter='cage'
      const counterOnThemMatch = refRaw.match(/^([\w+\-/]+(?:\s+[\w+\-/]+)?)\s+counters?\s+on\s+them$/);
      if (counterOnThemMatch) filterCounter = counterOnThemMatch[1].replace(/\s+counters?$/, '').trim();
      else if (/^(?:it|this card|this creature|this permanent|this artifact)$/.test(refRaw)) filterTagToSource = true;
      // (An unrecognized reference is skipped.)

      if (filterCounter !== null || filterTagToSource) {
        // "creatures you control with +1/+1 counters" → "creatures you control with a +1/+1 counter on them" so the existing filter matches
        const normalizedSubject = subjectRaw
          .replace(/\bwith\s+\+1\/\+1\s+counters(?:\s+on\s+(?:it|them))?\b/, 'with a +1/+1 counter on them')
          .replace(/\bwith\s+([\w+\-/]+)\s+counters(?:\s+on\s+(?:it|them))?\b/, 'with a $1 counter on them');
        const { selfTarget, scope, appliesToFn } = _abilitySubjectScope(
          normalizedSubject, subjectRaw === 'this card' || subjectRaw === 'this creature' || subjectRaw === 'this permanent');

        // Build desc
        const descSubject = selfTarget ? 'This card' : subjectRaw.charAt(0).toUpperCase() + subjectRaw.slice(1);
        const descCardWord = requireCreature ? 'creature cards' : (requireCardType ? `${requireCardType.toLowerCase()} cards` : 'cards');
        const descRef = filterCounter ? `${descCardWord} exiled with ${filterCounter} counters on them` : `${descCardWord} exiled with this card`;
        const descAbilities = includeTriggered ? 'activated and triggered abilities' : 'activated abilities';
        const desc = `${descSubject} has all ${descAbilities} of ${descRef}.`;

        // A global subject like "Creatures you control" includes the source itself unless it says "other", so the granting permanent also gains the
        // abilities when it matches.
        const affectsSelf = selfTarget ? true : detectSelfAffect(subjectRaw);
        pushEff('6', EFFECT_TYPE.GAIN_ACTIVATED_FROM_EXILE,
          { filterCounter, filterTagToSource, requireOwnerMatch, includeTriggered, requireCreature, requireCardType },
          { appliesTo: appliesToFn || null, scope, selfTarget: selfTarget || undefined, affectsSelf },
          desc);
      }
    }
  }

  // --- "<subject> has all activated [and triggered] abilities of all <type> on the battlefield" (Layer 6) ---
  // Covers Manascape Refractor ("This artifact has all activated abilities of all lands on the battlefield."). Emits
  // GAIN_ACTIVATED_FROM_OTHERS with a type filter; the engine scans every permanent's current abilities. Unlike Marvin (same
  // controller, different name), this gains from ALL matching permanents.
  if (!effects.some(e => e.type === EFFECT_TYPE.GAIN_ACTIVATED_FROM_OTHERS)) {
    const fromBattlefieldRegex = /^(.+?)\s+(?:has|have)\s+all\s+activated(\s+and\s+triggered)?\s+abilities\s+of\s+(?:all\s+|each\s+|every\s+)?([a-z]+)\s+on\s+the\s+battlefield\b/im;
    const bfMatch = fromBattlefieldRegex.exec(oracleRaw);
    if (bfMatch) {
      const subjectRaw = bfMatch[1].trim().toLowerCase();
      const includeTriggered = !!bfMatch[2];
      const typeWord = bfMatch[3].trim().toLowerCase();
      const typeInfo = normalizeTypeWord(typeWord);
      const requireType = typeInfo ? typeInfo.value : null; // null = "permanents" (any type)
      // Only proceed when the qualifier is a recognized card-type word (land/creature/artifact/…).
      if (typeInfo) {
        const { selfTarget, scope, appliesToFn } = _abilitySubjectScope(
          subjectRaw, /^this\s+(?:card|creature|permanent|artifact|enchantment|land|planeswalker)$/.test(subjectRaw));
        const descSubject = selfTarget ? 'This permanent' : subjectRaw.charAt(0).toUpperCase() + subjectRaw.slice(1);
        const descAbilities = includeTriggered ? 'activated and triggered abilities' : 'activated abilities';
        pushEff('6', EFFECT_TYPE.GAIN_ACTIVATED_FROM_OTHERS,
          { requireType, includeTriggered, sameController: false, differentName: false },
          { appliesTo: appliesToFn || null, scope, selfTarget: selfTarget || undefined, affectsSelf: selfTarget || false },
          `${descSubject} has all ${descAbilities} of all ${typeWord} on the battlefield.`);
      }
    }
  }

  // --- Stickers (CR 123.7a): "<subject> has all abilities of ability stickers on this Equipment" (Pin Collection) / "… on other
  // permanents you own [and cards in your graveyard]" (Clandestine Chameleon). The abilities are read off the stickers as the effect
  // applies (engine-apply.js), those on cards in its owner's graveyard too when it says so. ---
  {
    const stkM = /(?:^|[.\n]\s*)([^.\n]*?)\s+(?:gets [^.\n]*? and )?(?:has|have)\s+all\s+abilities\s+of\s+ability\s+stickers\s+on\s+(this\s+[a-z]+|other\s+permanents\s+you\s+own)(\s+and\s+cards\s+in\s+your\s+graveyard)?\b/i.exec(oracleRaw);
    if (stkM) {
      const subjectRaw = stkM[1].trim().toLowerCase();
      const from = /^this\s/i.test(stkM[2]) ? 'source' : 'ownOthers';
      const self = /^(?:this\s+[a-z]+|it)$/.test(subjectRaw) || subjectRaw === String(card.name || '').toLowerCase();
      const bResult = self ? { isSelf: true, fn: null } : buildAppliesToFromText(subjectRaw);
      if (bResult) {
        const params = stkM[3] ? { fromAbilityStickers: from, andGraveyard: true } : { fromAbilityStickers: from };
        const eff = pushEff('6', EFFECT_TYPE.ADD_ABILITY, params, bResult,
          `${self ? 'This permanent' : subjectRaw.charAt(0).toUpperCase() + subjectRaw.slice(1)} has all abilities of ability stickers on ${stkM[2].toLowerCase()}${stkM[3] ? ' and cards in your graveyard' : ''}.`);
        if (!self) _applyTargetInfo(eff, bResult, bResult.fn);
      }
    }
  }

  // --- "<subject> has all activated [and triggered] abilities of [each other] <type> with a +1/+1 counter on it" (Layer 6) ---
  // Covers Experiment Kraj. Like the "on the battlefield" form above, but restricted to permanents that currently have a +1/+1
  // counter. "Other" is handled by the engine's self-skip; the counter restriction rides on requireCounter.
  if (!effects.some(e => e.type === EFFECT_TYPE.GAIN_ACTIVATED_FROM_OTHERS)) {
    const counterQualRegex = /^(.+?)\s+(?:has|have)\s+all\s+activated(\s+and\s+triggered)?\s+abilities\s+of\s+(?:all\s+|each\s+|every\s+)?(?:other\s+)?([a-z]+)\s+with\s+a\s+\+1\/\+1\s+counter\s+on\s+(?:it|them)\b/im;
    const cqMatch = counterQualRegex.exec(oracleRaw);
    if (cqMatch) {
      const subjectRaw = cqMatch[1].trim().toLowerCase();
      const includeTriggered = !!cqMatch[2];
      const typeWord = cqMatch[3].trim().toLowerCase();
      const typeInfo = normalizeTypeWord(typeWord);
      const requireType = typeInfo ? typeInfo.value : null; // null = any type
      if (typeInfo) {
        const { selfTarget, scope, appliesToFn } = _abilitySubjectScope(
          subjectRaw, /^this\s+(?:card|creature|permanent|artifact|enchantment|land|planeswalker)$/.test(subjectRaw));
        const descSubject = selfTarget ? 'This permanent' : subjectRaw.charAt(0).toUpperCase() + subjectRaw.slice(1);
        const descAbilities = includeTriggered ? 'activated and triggered abilities' : 'activated abilities';
        pushEff('6', EFFECT_TYPE.GAIN_ACTIVATED_FROM_OTHERS,
          { requireType, requireCounter: '+1/+1', includeTriggered, sameController: false, differentName: false },
          { appliesTo: appliesToFn || null, scope, selfTarget: selfTarget || undefined, affectsSelf: selfTarget || false },
          `${descSubject} has all ${descAbilities} of each other ${typeWord} with a +1/+1 counter on it.`);
      }
    }
  }

  // --- "<subject> has all activated abilities of [all] [other] [legendary] <type> (you control | your opponents control | on the
  //     battlefield) [except mana abilities]" (Layer 6) ---
  // Covers Robaran Mercenaries (legendary creatures you control), Drana and Linvala (creatures your opponents control), Sharkey
  // (lands your opponents control, except mana abilities) and Nicol Bolas, Dragon-God ("all loyalty abilities of all other
  // planeswalkers on the battlefield"). "As long as this artifact is on the battlefield, it has …" is the same static ability.
  const _gainAbilitiesSelfSubject = /^(?:it|this\s+(?:card|creature|permanent|artifact|enchantment|land|planeswalker))$/;
  if (!effects.some(e => e.type === EFFECT_TYPE.GAIN_ACTIVATED_FROM_OTHERS)) {
    const scopedRegex = /^(?:[A-Z][\w' ]* — )?(?:as long as this \w+ is on the battlefield,\s*)?(.+?)\s+(?:has|have)\s+all\s+(activated|loyalty)(\s+and\s+triggered)?\s+abilities\s+of\s+(?:all\s+|each\s+|every\s+)?(?:other\s+)?(?:(legendary|snow|basic)\s+)?([a-z]+)\s+(you control|your opponents control|an opponent controls|on the battlefield)(?:\s+except\s+(?:for\s+)?(mana|loyalty)\s+abilities)?(?=\s*(?:\.|$))/im;
    const scMatch = scopedRegex.exec(oracleRaw);
    const typeInfo = scMatch ? normalizeTypeWord(scMatch[5].toLowerCase()) : null;
    if (scMatch && typeInfo) {
      const subjectRaw = scMatch[1].trim().toLowerCase();
      const loyaltyOnly = scMatch[2].toLowerCase() === 'loyalty';
      const includeTriggered = !!scMatch[3];
      const supertypeWord = (scMatch[4] || '').toLowerCase();
      const whose = scMatch[6].toLowerCase();
      const except = (scMatch[7] || '').toLowerCase();
      const { selfTarget, scope, appliesToFn } = _abilitySubjectScope(subjectRaw, _gainAbilitiesSelfSubject.test(subjectRaw));
      if (selfTarget || appliesToFn) {
        const params = { requireType: typeInfo.value, includeTriggered,
          sameController: whose === 'you control', differentName: false };
        if (whose !== 'you control' && whose !== 'on the battlefield') params.opponentController = true;
        if (supertypeWord) params.requireSupertype = supertypeWord.charAt(0).toUpperCase() + supertypeWord.slice(1);
        if (loyaltyOnly) params.loyaltyOnly = true;
        if (except === 'mana') params.excludeMana = true;
        if (except === 'loyalty') params.excludeLoyalty = true;
        const descSubject = selfTarget ? 'This permanent' : subjectRaw.charAt(0).toUpperCase() + subjectRaw.slice(1);
        const descAbilities = loyaltyOnly ? 'loyalty abilities' : (includeTriggered ? 'activated and triggered abilities' : 'activated abilities');
        pushEff('6', EFFECT_TYPE.GAIN_ACTIVATED_FROM_OTHERS, params,
          { appliesTo: appliesToFn || null, scope, selfTarget: selfTarget || undefined, affectsSelf: selfTarget || false },
          `${descSubject} has all ${descAbilities} of all other ${supertypeWord ? supertypeWord + ' ' : ''}${scMatch[5].toLowerCase()} ${whose}${except ? ` except ${except} abilities` : ''}.`);
      }
    }
  }

  // "Each other planeswalker you control has the loyalty abilities of Kasmina" (Kasmina, Enigma Sage): the source's own, given to others.
  const _ofItself = /^(.+?)\s+(?:has|have)\s+the\s+(activated|loyalty)\s+abilities\s+of\s+this\s+\w+(?=\s*(?:\.|$))/im.exec(oracleRaw);
  if (_ofItself) {
    const { scope, appliesToFn } = _abilitySubjectScope(_ofItself[1].trim().toLowerCase(), false);
    if (appliesToFn) pushEff('6', EFFECT_TYPE.GAIN_ACTIVATED_FROM_OTHERS, { fromSource: true, loyaltyOnly: _ofItself[2].toLowerCase() === 'loyalty' },
      { appliesTo: appliesToFn, scope, affectsSelf: false }, `${_ofItself[0]}.`);
  }

  // --- "<this> has all activated abilities of the chosen permanent [except for loyalty abilities]" (Layer 6) ---
  // Covers Scheming Fence ("As this creature enters, you may choose a nonland permanent."). The chosen permanent is picked with the
  // reference picker (permanent._refPick); unlike the fired-ability form (Quicksilver Elemental) it is read live (params.refLive).
  if (!effects.some(e => e.type === EFFECT_TYPE.GAIN_ACTIVATED_FROM_OTHERS)) {
    const chosenMatch = /^(.+?)\s+has\s+all\s+activated\s+abilities\s+of\s+the\s+chosen\s+(?:permanent|creature|artifact|land|enchantment)(?:\s+except\s+(?:for\s+)?(mana|loyalty)\s+abilities)?(?=\s*(?:\.|$))/im.exec(oracleRaw);
    const chooseLine = chosenMatch && /^as this \w+ enters, (?:you may )?choose an? ([^.\n]+?)\./im.exec(oracleRaw);
    if (chosenMatch && chooseLine && _gainAbilitiesSelfSubject.test(chosenMatch[1].trim().toLowerCase())) {
      const except = (chosenMatch[2] || '').toLowerCase();
      const params = { requireType: null, includeTriggered: false, sameController: false, differentName: false,
        abilitiesFromRef: true, refLive: true, refPermId: permanent._chosenRefPermId || null };
      if (except === 'mana') params.excludeMana = true;
      if (except === 'loyalty') params.excludeLoyalty = true;
      permanent._refPick = { filter: chooseLine[1].trim().toLowerCase(), isTarget: false, excludeSource: true,
        youControl: false, opponentControls: false, label: 'Abilities from' };
      pushEff('6', EFFECT_TYPE.GAIN_ACTIVATED_FROM_OTHERS, params,
        { appliesTo: null, scope: 'targeted', selfTarget: true, affectsSelf: true },
        `This permanent has all activated abilities of the chosen permanent${except ? ` except ${except} abilities` : ''}.`);
    }
  }

  // --- "As long as the top card of your library is a <type or subtype> card, <this> has all activated abilities of that card" (Layer 6) ---
  // Covers Conspicuous Snoop (a Goblin card) and Skill Borrower (an artifact or creature card). The card comes from the controller's
  // "Top of library" slot (player.libraryTop); the condition and the card filter are the same test, so it rides on the effect's params.
  if (!effects.some(e => e.type === EFFECT_TYPE.GAIN_ACTIVATED_FROM_GRAVEYARDS)) {
    const libTopMatch = /^as long as the top card of your library is an? ([a-z]+(?: or [a-z]+)*) card,\s*(.+?)\s+has\s+all\s+activated\s+abilities\s+of\s+that\s+card(?=\s*(?:\.|$))/im.exec(oracleRaw);
    if (libTopMatch && _gainAbilitiesSelfSubject.test(libTopMatch[2].trim().toLowerCase())) {
      const words = libTopMatch[1].split(/\s+or\s+/i);
      const types = words.map(w => normalizeTypeWord(w.toLowerCase()));
      const params = { fromLibraryTop: true };
      if (types.every(Boolean)) params.cardTypes = types.map(t => t.value);
      else if (words.length === 1) params.cardSubtype = words[0].charAt(0).toUpperCase() + words[0].slice(1).toLowerCase();
      if (params.cardTypes || params.cardSubtype) {
        pushEff('6', EFFECT_TYPE.GAIN_ACTIVATED_FROM_GRAVEYARDS, params,
          { appliesTo: null, scope: 'targeted', selfTarget: true, affectsSelf: true },
          `This permanent has all activated abilities of the top card of your library while it is ${/^[aeiou]/i.test(libTopMatch[1]) ? 'an' : 'a'} ${libTopMatch[1]} card.`);
        // The condition is the card filter above. The general "as long as" pass may have read "is an artifact or creature card" as a test of
        // this permanent and filed the line as a conditional ability, which would hide it from the base state; it is always there.
        if (permanent._conditionalAbilityIndices) {
          (permanent.printedAbilities || []).forEach((ab, i) => {
            if (!/has all activated abilities of that card/i.test(ab)) return;
            permanent._conditionalAbilityIndices.delete(i);
            if (permanent._conditionalAbilityConditions) permanent._conditionalAbilityConditions.delete(i);
          });
        }
      }
    }
  }

  // --- "<this> has all activated abilities of all <type or subtype> cards in (all graveyards | your graveyard)" (Layer 6) ---
  // Covers Mirran Safehouse (land cards in all graveyards), Thranduil, the Elvenking (Elf cards in your graveyard) and Trazyn the
  // Infinite (artifact cards in your graveyard). Necrotic Ooze's creature-cards form has the same shape.
  if (!effects.some(e => e.type === EFFECT_TYPE.GAIN_ACTIVATED_FROM_GRAVEYARDS)) {
    const gyRegex = /^(?:[A-Z][\w' ]* — )?(?:as long as this \w+ is on the battlefield,\s*)?(.+?)\s+(?:has|have)\s+all\s+activated\s+abilities\s+of\s+(?:all\s+|each\s+)?([a-z]+)\s+cards\s+in\s+(all graveyards|your graveyard)(?=\s*(?:\.|$))/im;
    const gyMatch = gyRegex.exec(oracleRaw);
    if (gyMatch && _gainAbilitiesSelfSubject.test(gyMatch[1].trim().toLowerCase())) {
      const word = gyMatch[2].toLowerCase();
      const gyTypeInfo = normalizeTypeWord(word);
      const ownGraveyardOnly = gyMatch[3].toLowerCase() === 'your graveyard';
      const params = gyTypeInfo
        ? { cardType: gyTypeInfo.value, ownGraveyardOnly }
        : { cardSubtype: word.charAt(0).toUpperCase() + word.slice(1), ownGraveyardOnly };
      pushEff('6', EFFECT_TYPE.GAIN_ACTIVATED_FROM_GRAVEYARDS, params,
        { appliesTo: null, scope: 'targeted', selfTarget: true, affectsSelf: true },
        `This permanent has all activated abilities of all ${word} cards in ${ownGraveyardOnly ? 'your graveyard' : 'all graveyards'}.`);
    }
  }

  // --- "<this> has all activated [and triggered] abilities of the last chosen card" (Layer 6) ---
  // Covers Koh, the Face Stealer ("Pay 1 life: Choose a creature card exiled with Koh."). The card is picked among those exiled with
  // the permanent (permanent._chosenExileId, set by Battlefield.setChosenExileCard); nothing is gained until one is chosen.
  if (!effects.some(e => e.type === EFFECT_TYPE.GAIN_ACTIVATED_FROM_EXILE)) {
    const lastChosenMatch = /^(.+?)\s+has\s+all\s+activated(\s+and\s+triggered)?\s+abilities\s+of\s+the\s+last\s+chosen\s+card(?=\s*(?:\.|$))/im.exec(oracleRaw);
    const chooseExiled = lastChosenMatch && /\bchoose an? (creature )?card exiled with\b/i.exec(oracleRaw);
    if (lastChosenMatch && chooseExiled && /^this\s+(?:card|creature|permanent)$/.test(lastChosenMatch[1].trim().toLowerCase())) {
      const includeTriggered = !!lastChosenMatch[2];
      permanent._needsChosenExileCard = { requireCreature: !!chooseExiled[1] };
      pushEff('6', EFFECT_TYPE.GAIN_ACTIVATED_FROM_EXILE,
        { filterCounter: null, filterTagToSource: true, requireOwnerMatch: false, includeTriggered,
          requireCreature: !!chooseExiled[1], chosenExileOnly: true },
        { appliesTo: null, scope: 'targeted', selfTarget: true, affectsSelf: true },
        `This card has all ${includeTriggered ? 'activated and triggered abilities' : 'activated abilities'} of the last chosen card.`);
    }
  }

  // --- Imprint-style "<subject> has all activated [and triggered] abilities of the exiled card" ---
  // Covers Idris, Soul of the TARDIS. Distinct from exiledWithRegex above: the reference is the singular "the exiled card", not
  // "cards exiled with <ref>". Always filters to exile entries tagged with this source.
  if (!effects.some(e => e.type === EFFECT_TYPE.GAIN_ACTIVATED_FROM_EXILE)) {
    // "has each activated ability of the exiled cards used to craft it" (Locus of Enlightenment) names the same set: craft materials are exiled
    // with the permanent.
    const imprintAbilitiesRegex = /^(.+?)\s+(?:has|have)\s+(?:all|each)\s+activated(\s+and\s+triggered)?\s+abilit(?:ies|y)\s+of\s+the\s+exiled\s+cards?\b/im;
    const imprintMatch = imprintAbilitiesRegex.exec(oracleRaw);
    if (imprintMatch) {
      const subjectRaw = imprintMatch[1].trim().toLowerCase();
      const includeTriggered = !!imprintMatch[2];
      const { selfTarget, scope, appliesToFn } = _abilitySubjectScope(
        subjectRaw, subjectRaw === 'this card' || subjectRaw === 'this creature' || subjectRaw === 'this permanent');
      const descSubject = selfTarget ? 'This card' : subjectRaw.charAt(0).toUpperCase() + subjectRaw.slice(1);
      const descAbilities = includeTriggered ? 'activated and triggered abilities' : 'activated abilities';
      pushEff('6', EFFECT_TYPE.GAIN_ACTIVATED_FROM_EXILE,
        { filterCounter: null, filterTagToSource: true, requireOwnerMatch: false, includeTriggered },
        { appliesTo: appliesToFn || null, scope, selfTarget: selfTarget || undefined, affectsSelf: selfTarget || false },
        `${descSubject} has all ${descAbilities} of the exiled card.`);
    }
  }

  // --- Imprint "<subject> has the power, toughness, and creature types of the last creature card exiled with it" ---
  // Covers Duplicant. P/T (Layer 7b) and creature subtypes (Layer 4) are resolved at apply time from the most-recent imprinted exile
  // entry that is itself a creature card.
  {
    const duplicantRegex = /^(.+?)\s+has\s+the\s+power,?\s+toughness,?\s+and\s+creature\s+types\s+of\s+(?:the\s+(?:last|imprinted|exiled)\s+)?creature\s+card(?:\s+exiled\s+with\s+it)?/im;
    const duplicantMatch = duplicantRegex.exec(oracleRaw);
    if (duplicantMatch) {
      const subjectRaw = duplicantMatch[1].trim().toLowerCase();
      const isSelf = /\b(?:this\s+(?:card|creature|permanent))\b/.test(subjectRaw);
      const _impCtx = { appliesTo: null, scope: 'targeted', selfTarget: isSelf || undefined, affectsSelf: isSelf || false };
      pushEff('4', EFFECT_TYPE.ADD_TYPE,
        { subtypes: [], fromImprintedCardCreatureTypes: true, requireCreature: true },
        _impCtx,
        `Gains creature types of the last creature card exiled with it.`);
      pushEff('7b', EFFECT_TYPE.SET_PT,
        { power: 0, toughness: 0, fromImprintedCardPT: true, requireCreature: true },
        _impCtx,
        `Sets P/T to the last creature card exiled with it.`);
    }
  }

  // --- Imprint "<subject> has protection from each of the exiled card's card types" ---
  // Covers Mirror Golem. The granted abilities are determined at apply time from the imprinted card.
  {
    const protTypesRegex = /^(.+?)\s+(?:has|have)\s+protection\s+from\s+each\s+of\s+(?:that|the)\s+(?:exiled|imprinted)?\s*card['’]?s?\s+card\s+types?/im;
    const protTypesMatch = protTypesRegex.exec(oracleRaw);
    if (protTypesMatch) {
      const subjectRaw = protTypesMatch[1].trim().toLowerCase();
      const isSelf = subjectRaw === 'this card' || subjectRaw === 'this creature' || subjectRaw === 'this permanent';
      pushEff('6', EFFECT_TYPE.IMPRINT_PROTECTION_FROM_TYPES, {},
        { appliesTo: null, scope: 'targeted', selfTarget: isSelf || undefined, affectsSelf: isSelf || false },
        `${isSelf ? 'This card' : protTypesMatch[1].trim()} has protection from each of the exiled card's card types.`);
    }
  }

  // --- Imprint "<subject> gets +X/+Y, where X is the exiled card's power and Y is its toughness" ---
  // Covers Phyrexian Ingester. X and Y vary independently (not "for each", which multiplies one count by both base values): MODIFY_PT
  // with a fromExiledCardPT flag that the engine resolves at apply time.
  // fromExiledCardPT flag that the engine resolves at apply time.
  {
    const exiledPTRegex = /^(.+?)\s+gets\s+\+X\/\+Y,?\s+where\s+X\s+is\s+the\s+(?:exiled|imprinted)\s+(?:creature\s+)?card['’]?s?\s+power\s+and\s+Y\s+is\s+its\s+toughness/im;
    const exiledPTMatch = exiledPTRegex.exec(oracleRaw);
    if (exiledPTMatch) {
      const subjectRaw = exiledPTMatch[1].trim().toLowerCase();
      const isSelf = subjectRaw === 'this card' || subjectRaw === 'this creature' || subjectRaw === 'this permanent';
      pushEff('7c', EFFECT_TYPE.MODIFY_PT,
        { power: 0, toughness: 0, fromExiledCardPT: true },
        { appliesTo: null, scope: 'targeted', selfTarget: isSelf || undefined, affectsSelf: isSelf || false },
        `Gets +X/+Y, where X is the exiled card's power and Y is its toughness.`);
    }
  }

  // "This creature gets +X/+Y until end of turn, where X and Y are the exiled card's power and toughness" (Bioplasm, _nameTheGroupMeant): typed on
  // the ability's row, or the known top card's.
  if (/^[^\n]*\bthis \w+ gets \+X\/\+Y until end of turn, where X and Y are the exiled card's power and toughness/im.test(oracleRaw)) {
    pushEff('7c', EFFECT_TYPE.MODIFY_PT, { power: 0, toughness: 0, fromRollResults: true, rollLabels: ["Exiled card's power", "Exiled card's toughness"] },
      { appliesTo: null, scope: 'targeted' }, "Gets +X/+Y, where X is the exiled card's power and Y is its toughness.");
    const top = ((Battlefield.getPlayer(permanent.controller) || {}).libraryTop) || null;
    if (top && !permanent.rollResults && /\bCreature\b/.test(String(top.type_line || '').split('//')[0])) {
      const face = _resolveCardFace(top, 0);
      permanent.rollResults = [parseInt(face.power, 10) || 0, parseInt(face.toughness, 10) || 0];
    }
  }

  // --- Imprint "<subject> ... gets +X/+X, where X is the exiled card's mana value" ---
  // Covers Idris, Soul of the TARDIS: MODIFY_PT with a fromExiledCardMV flag the engine resolves at apply time from the most-recent exile entry
  // tagged with this source.
  {
    const exiledMVRegex = /^(.+?)\s+(?:has|have|gets?)\b[^.\n]*?\bgets?\s+\+X\/\+X,?\s+where\s+X\s+is\s+the\s+(?:exiled|imprinted)\s+card['’]?s?\s+mana\s+value|^(.+?)\s+gets?\s+\+X\/\+X,?\s+where\s+X\s+is\s+the\s+(?:exiled|imprinted)\s+card['’]?s?\s+mana\s+value/im;
    const exiledMVMatch = exiledMVRegex.exec(oracleRaw);
    if (exiledMVMatch) {
      const subjectRaw = (exiledMVMatch[1] || exiledMVMatch[2]).trim().toLowerCase();
      const isSelf = subjectRaw === 'this card' || subjectRaw === 'this creature' || subjectRaw === 'this permanent';
      pushEff('7c', EFFECT_TYPE.MODIFY_PT,
        { power: 0, toughness: 0, fromExiledCardMV: true },
        { appliesTo: null, scope: 'targeted', selfTarget: isSelf || undefined, affectsSelf: isSelf || false },
        `Gets +X/+X, where X is the exiled card's mana value.`);
    }
  }

  // A branch line's "target creature" is the same target as the sentence it branched from
  // (the kicked and unkicked halves of Vicious Offering), not a second target to choose:
  // give its effects that sentence's slot position.
  if (_branchInfo && _branchInfo.branchLines.size > 0) {
    const lineOfPos = (pos) => oracle.substring(0, _getMatchContentPos(pos)).split('\n').length - 1;
    const located = effects
      .filter(e => e.scope === 'targeted' && !e.selfTarget && e._oraclePos !== undefined)
      .map(e => ({ e, line: lineOfPos(e._oraclePos) }));
    for (const { e, line } of located) {
      if (!_branchInfo.branchLines.has(line) || _branchInfo.ownSlotLines.has(line)) continue;
      const baseLine = _branchInfo.branchLines.get(line);
      const onBase = located.filter(x => x.line === baseLine).map(x => x.e._oraclePos);
      e._slotPos = onBase.length ? Math.min(...onBase) : -1 - baseLine;
    }
  }
  // "Those creatures gain vigilance" after a sentence that named its targets one by one (Arm the Cathars) was written out once for each target:
  // each copy has that target's slot.
  {
    const located = effects.filter(e => e.scope === 'targeted' && !e.selfTarget && e._oraclePos !== undefined);
    const within = (e, span) => { const p = _getMatchContentPos(e._oraclePos); return p >= span[0] && p < span[1]; };
    for (const { from, to } of located.length > 1 ? _repeatedTargetSpans(oracle) : []) {
      const named = located.filter(e => within(e, to)).map(e => e._oraclePos);
      if (!named.length) continue;
      for (const e of located) if (within(e, from)) e._slotPos = Math.min(...named);
    }
  }
  // "This creature has trample as long as you control a Beast, haste as long as you control a Goblin, …" (Tribal Golem), "This creature
  // gets +0/+2 as long as you control a Plains, has flying as long as you control an Island, …" (Tek): a list whose every item has a
  // condition of its own. A line keeps only its first condition, so every item waited for the first (a Beast). Each effect the list made
  // gets the condition written after its own words.
  for (const sent of oracleRaw.split(/\n|(?<=\.)\s+/)) {
    const items = sent.replace(/\.$/, '').split(/,\s*(?:and\s+)?/);
    if (items.length < 2 || !items.every(it => /\sas long as\s/i.test(it))) continue;
    for (const it of items) {
      const [, grant, condText] = it.match(/^(.*?)\s+as long as\s+(.+)$/i);
      const cond = _parseCondition(condText);
      if (!cond) continue;
      const g = grant.replace(/^.*?\b(?:has|have|gets?)\s+/i, '').replace(/^["\u201c]|["\u201d]$/g, '').trim().toLowerCase();
      const pt = g.match(/^([+-]\d+)\/([+-]\d+)$/);
      for (const e of effects) {
        const hit = pt ? e.type === EFFECT_TYPE.MODIFY_PT && e.params && e.params.power === parseInt(pt[1]) && e.params.toughness === parseInt(pt[2])
          : e.type === EFFECT_TYPE.ADD_ABILITY && e.params && String(e.params.ability || '').toLowerCase() === g;
        if (hit) e.asLongAsCondition = cond;
      }
    }
  }
  // "Whenever this creature attacks, if it was kicked, …": the "if" of a fired trigger that the board does not show (_addAbilityPseudo) is asked,
  // over everything the ability does.
  if (permanent._askedIf && effects.length) {
    const words = permanent._askedIf, token = _askStatic(words.charAt(0).toUpperCase() + words.slice(1));
    const asked = token && _parseCondition(token);
    if (asked) for (const eff of effects) _andCond(eff, asked, true);
  }
  const done = _finalizeEffects(effects, isEquipmentSource, permanent, card.oracle_text, _getMatchContentPos);
  _tellLines(done, permanent, oracle, _getMatchContentPos, _branchInfo && _branchInfo.branchLines);
  if (!permanent.isSpell && !permanent.abilitySourceId) _reachZoneCards(done, permanent, oracle);
  return done;
}
/* [END: PARSE] */

// Condition for a Leveler / Spacecraft effect: the source has between min and max of the named counter.
function _counterRangeCond(srcId, counter, min, max = Infinity) {
  return (_permState, allStates) => {
    const srcState = allStates && allStates.get(srcId);
    if (!srcState) return false;
    const n = (srcState.counters && srcState.counters[counter]) || 0;
    return n >= min && n <= max;
  };
}

// "2-3" / "4+" tail of a LEVEL effect's description
function _levelRangeTag(min, max) {
  return `${min}${max === Infinity ? '+' : '-' + max}`;
}

// Scope of a "<subject> has all abilities of …" effect: the card itself (targeted) or a global filter built from the subject.
function _abilitySubjectScope(subjectRaw, isSelfSubject) {
  if (isSelfSubject) return { selfTarget: true, scope: 'targeted', appliesToFn: null };
  const bResult = buildAppliesToFromText(subjectRaw);
  return { selfTarget: false, scope: 'global', appliesToFn: bResult ? bResult.fn : null };
}

// A subject whose optional "you control" the regex group stripped gets it back (multiplayer scoping).
function _withYouControl(m, text) {
  return _youStrippedAfterSubject(m) && !/\byou (?:control|own)\b/i.test(text) ? text + _yoursAsSaid(m[0]) : text;
}
