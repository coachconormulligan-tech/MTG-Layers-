/* The keywords "has / gains <keyword>" gives: Scryfall's catalog of keyword abilities (TypeCatalog.keywordAbilities) and a few it lacks, the longest
   first, as "partner with" is no "partner". Not the four that are read by their own words: a player has max speed, and protection, hexproof from
   and enchant are nothing without what follows. */
const KEYWORD_LIST = ['totem armor', 'descend', 'discover', 'plot', 'living metal', 'for mirrodin!'], KEYWORD_SET = new Set(KEYWORD_LIST);
const _KEYWORDS_READ_APART = /^(?:max speed|protection|hexproof from|enchant)$/;
function addKeywordAbilities(names) {
  const had = KEYWORD_LIST.length;
  for (const n of names) { const k = n.toLowerCase(); if (!KEYWORD_SET.has(k) && !_KEYWORDS_READ_APART.test(k)) { KEYWORD_SET.add(k); KEYWORD_LIST.push(k); } }
  KEYWORD_LIST.sort((a, b) => b.length - a.length || (a < b ? -1 : 1));
  return KEYWORD_LIST.length - had;
}
addKeywordAbilities(TypeCatalog.keywordAbilities);
/* What belongs to a keyword after its name: "ward {2}", "toxic 1", "awaken 2\u2014{4}", "bushido X, where X is the number of attacking creatures", "affinity for
   artifacts", "craft with artifact {3}", "champion a creature", "trample over planeswalkers", "ward\u2014Pay 3 life". "" when nothing does. */
const _KEYWORD_AMOUNT_RE = /^(?:\s+(?:X, where X is [^,;.]+|X(?![\w'])|\d+(?:\u2014(?:\{[^}]+\})+)?|(?:\{[^}]+\})+)|\u2014[^,;.]+|\s+(?:for|with|over|onto|an?)\s+(?!each\b)[^,;."]+?(?=\s+and\s|\s+until\s|\s*$|[,;."]))/i;
function _keywordAmount(rest) { return ((rest || '').match(_KEYWORD_AMOUNT_RE) || [''])[0]; }
/* One item of a list of abilities as its keyword reads ("Outlast {2}"), or null when it is none. */
function _keywordItem(item) {
  const s = item.trim(), low = s.toLowerCase();
  if (KEYWORD_SET.has(low) || /^(?:(?:snow|nonbasic|legendary)\s+)?[a-z]+(?:walk|cycling)$/.test(low)) return capitalizeFirst(low);
  // ("Equip Pirate {1}", Gemcutter Buccaneer; "equip legendary creature {3}": equip with a quality, CR 702.6c.)
  if (/^equip [a-z][\w' -]* (?:\{[^}]+\})+$/i.test(s)) return capitalizeFirst(s);
  const k = KEYWORD_LIST.find(x => low.startsWith(x) && /^[\s\u2014]/.test(low.slice(x.length))) || (low.match(/^[a-z]+cycling(?= \{)/) || [])[0];
  const amount = k && _keywordAmount(s.slice(k.length));
  return amount && amount.length === s.length - k.length ? capitalizeFirst(k) + amount : null;
}

/* cards-text-utils.js — CARD_TYPE_WORDS / LAND_SUBTYPE_WORDS, plurals, filterReferencesPermanents,
   extractTargetInfo, buildAppliesToFromText (+inner), parseBecomesType, buildAuraRestriction,
   _evaluateTriggerCondition. */

const CARD_TYPE_WORDS = {
  'land': { check: 'type', value: 'Land' },
  'lands': { check: 'type', value: 'Land' },
  'creature': { check: 'type', value: 'Creature' },
  'creatures': { check: 'type', value: 'Creature' },
  'artifact': { check: 'type', value: 'Artifact' },
  'artifacts': { check: 'type', value: 'Artifact' },
  'enchantment': { check: 'type', value: 'Enchantment' },
  'enchantments': { check: 'type', value: 'Enchantment' },
  'planeswalker': { check: 'type', value: 'Planeswalker' },
  'planeswalkers': { check: 'type', value: 'Planeswalker' },
  'permanent': { check: 'any', value: null },
  'permanents': { check: 'any', value: null },
};
/* Look up a word in CARD_TYPE_WORDS, falling back to its singular form (strip trailing 's').
   Replaces the pattern `CARD_TYPE_WORDS[w] || CARD_TYPE_WORDS[w.replace(/s$/, '')]` repeated
   across the parser and text utils. */
function normalizeTypeWord(w) {
  return CARD_TYPE_WORDS[w] || CARD_TYPE_WORDS[w.replace(/s$/, '')];
}

// Every land type of CR 205.3i, singular and plural (data.js is loaded before this file).
const LAND_SUBTYPE_WORDS = {};
function _addLandSubtypeWord(type) {
  // Every way it can be written in the plural (Loci, Estuaries, Wharves), and its stand-in
  // is looked up by _landSubtypeWord.
  for (const form of _typeWordForms(type)) {
    const word = form.toLowerCase();
    if (!LAND_SUBTYPE_WORDS[word]) LAND_SUBTYPE_WORDS[word] = type;
  }
}
for (const type of TypeCatalog.officialSubtypes.land) _addLandSubtypeWord(type);

/* Check if a filter/subject text references permanents or permanent types.
   Used to skip non-permanent "is/are" clauses like "each opponent's hand size is increased by 5". */
function filterReferencesPermanents(filterText) {
  const f = filterText.toLowerCase().trim()
    .replace(/^(?:all|each|every|other)\s+/, '')
    .replace(/\s+you (?:control|own)(?=\s|$)/g, '')
    // Normalize commas to spaces so comma-separated subtype enumerations
    // ("Spiders, Boars, Bats, and Wolves") split into recognizable words below.
    // Without this, the trailing comma on each word ("spiders,") blocks the
    // TypeCatalog lookup and the whole filter is wrongly treated as non-permanent.
    .replace(/,/g, ' ');
  // A filter that explicitly names "spell/spells" targets stack objects, not permanents —
  // even if it also contains type words like "instant" or "sorcery".
  if (/\bspells?\b/.test(f)) return false;
  // "Attacking tokens you control", "outlaws you control" — groups of permanents that are
  // not named by a type word. Only as the bare subject: "those tokens" / "the tokens" are
  // objects an effect just made, and "outlaw" also appears inside trigger conditions.
  if (/^(?:(?:attacking|blocking|tapped|untapped|other)\s+)*(?:tokens|outlaws)(?:\s+your opponents control)?$/.test(f)) return true;
  // Direct card type words — check at start, end, or as a standalone word within
  for (const w of Object.keys(CARD_TYPE_WORDS)) {
    if (f === w || f.endsWith(' ' + w) || f.startsWith(w + ' ') || f.includes(' ' + w + ' ')) return true;
  }
  // Land subtype words
  for (const w of Object.keys(LAND_SUBTYPE_WORDS)) {
    if (f === w || f.endsWith(' ' + w) || f.startsWith(w + ' ') || f.includes(' ' + w + ' ')) return true;
  }
  if (_mentionsTypePhrase(f)) return true;   // a creature type of several words (Time Lord)
  const words = f.split(/\s+/);
  // Known creature subtypes (from TypeCatalog)
  if (TypeCatalog.creatureTypes.size > 0) {
    for (const w of words) {
      const cap = w.charAt(0).toUpperCase() + w.slice(1).replace(/s$/, '');
      if (TypeCatalog.creatureTypes.has(cap)) return true;
      if (TypeCatalog.creatureTypes.has(w.charAt(0).toUpperCase() + w.slice(1))) return true;
      // Irregular plurals: "Elves", "Dwarves", "Wolves", "Mice", "Allies", "Oxen", "Heroes"
      if (w.length > 2 && TypeCatalog.creatureTypes.has(singularizeCreatureType(w))) return true;
    }
  }
  // Known artifact ("Clues", "Treasures", "Food"), enchantment ("Aura", "Saga", "Class"), planeswalker
  // ("Gideon", "Jace") and battle subtypes — all refer to permanents
  const subtypeSets = ['artifactTypes', 'enchantmentTypes', 'planeswalkerTypes', 'battleTypes'].map(k => TypeCatalog[k]).filter(set => set && set.size > 0);
  for (const w of words) {
    const cap = w.charAt(0).toUpperCase() + w.slice(1);
    const singular = cap.endsWith('s') ? cap.slice(0, -1) : cap;
    if (subtypeSets.some(set => set.has(cap) || set.has(singular))) return true;
  }
  // Any other card type's subtype, however it is spelled or made plural
  const others = TypeCatalog.vocabularyKinds().filter(kind => kind !== 'creature' && kind !== 'spell');
  for (const w of words) {
    const type = _knownTypeWord(w);
    if (type && others.some(kind => TypeCatalog[kind + 'Types'].has(type))) return true;
  }
  // Self-references
  if (/^(this creature|this permanent|this card|this token|it|itself|enchanted|equipped)/.test(f)) return true;
  // "non-[type]" patterns
  if (/^non-?\w+/.test(f)) {
    const inner = f.replace(/^non-?/, '');
    for (const w of Object.keys(CARD_TYPE_WORDS)) {
      if (inner === w || inner.startsWith(w)) return true;
    }
  }
  // Supertype words that indicate permanents
  if (/\b(legendary|basic|snow|token)\b/.test(f)) return true;
  // "commander" / "commanders" reference permanents in commander games
  if (/\bcommanders?\b/.test(f)) return true;
  return false;
}

/* Check if a filter/subject text references spells (non-permanent objects on the stack).
   Used to detect effects like "instant and sorcery spells you cast have lifelink". */
function filterReferencesSpells(filterText) {
  const f = filterText.toLowerCase().trim()
    .replace(/^(?:all|each|every|other)\s+/, '')
    .replace(/\s+you (?:control|own|cast)(?=\s|$)/g, '');
  const spellWords = ['instant', 'instants', 'sorcery', 'sorceries', 'spell', 'spells', 'burn spell', 'burn spells'];
  return spellWords.some(w => f === w || f.endsWith(' ' + w) || f.startsWith(w + ' ') || f.includes(' ' + w + ' '));
}

/* Build an appliesTo-style result for a filter that targets stack spells.
   Returns { fn, desc, isSpellFilter: true } where fn(spellState, allStates, effectCtrl) => bool.
   Handles: color qualifiers ("red"), type qualifiers ("instant", "sorcery"), "you cast" ownership. */
function buildSpellAppliesToFromText(filterText) {
  const f = filterText.toLowerCase().trim();
  const youCast = /\byou (?:cast|control|own)\b/.test(f);
  const clean = f
    .replace(/\byou (?:cast|control|own)\b.*/g, '')
    .replace(/\bspells?\b/g, '')
    .replace(/\b(?:and|or)\b/g, ' ')
    .trim();

  const requiredTypes = [];
  if (/\binstants?\b/.test(clean)) requiredTypes.push('Instant');
  if (/\bsorcer(?:y|ies)\b/.test(clean)) requiredTypes.push('Sorcery');

  const SPELL_COLOR_MAP = { white: 'W', blue: 'U', black: 'B', red: 'R', green: 'G' };
  const requiredColors = [];
  for (const [name, code] of Object.entries(SPELL_COLOR_MAP)) {
    if (new RegExp('\\b' + name + '\\b').test(clean)) requiredColors.push(code);
  }

  // "burn spells" — instants/sorceries that deal damage; treat as instant-or-sorcery for now
  if (/\bburn\b/.test(clean) && requiredTypes.length === 0) requiredTypes.push('Instant', 'Sorcery');

  return {
    fn: (p, allStates, effectCtrl) => {
      if (!p.isSpell) return false;
      if (youCast && effectCtrl && p.controller !== effectCtrl) return false;
      if (requiredTypes.length > 0 && !requiredTypes.some(t => (p.types || []).includes(t))) return false;
      if (requiredColors.length > 0 && !requiredColors.every(c => (p.colors || []).includes(c))) return false;
      return true;
    },
    desc: `Applies to: ${filterText.trim()} (stack spells)`,
    isSpellFilter: true,
  };
}

/* "Outlaw" is a batch, not a creature type: Assassins, Mercenaries, Pirates, Rogues and
   Warlocks are outlaws (CR 700.12). */
const OUTLAW_CREATURE_TYPES = ['Assassin', 'Mercenary', 'Pirate', 'Rogue', 'Warlock'];

/* Singularize creature type words. Handles irregular MTG plurals.
   Input: lowercase word (e.g. "elves", "humans", "wolves")
   Output: Title-cased singular (e.g. "Elf", "Human", "Wolf") */
const IRREGULAR_PLURALS = {
  'elves': 'Elf', 'dwarves': 'Dwarf', 'wolves': 'Wolf', 'halves': 'Half',
  'selves': 'Self', 'leaves': 'Leaf', 'knives': 'Knife', 'lives': 'Life',
  'thieves': 'Thief', 'calves': 'Calf', 'loaves': 'Loaf', 'hooves': 'Hoof',
  'werewolves': 'Werewolf', 'mice': 'Mouse', 'lice': 'Louse', 'geese': 'Goose',
  'oxen': 'Ox', 'children': 'Child', 'fungi': 'Fungus', 'cacti': 'Cactus',
  'octopi': 'Octopus', 'hippopotami': 'Hippo', 'djinn': 'Djinn',
  'efreet': 'Efreet', 'efreets': 'Efreet', 'sheep': 'Sheep', 'fish': 'Fish',
  'merfolk': 'Merfolk', 'kithkin': 'Kithkin', 'samurai': 'Samurai',
  'allies': 'Ally', 'faeries': 'Faerie', 'zombies': 'Zombie',
  'harpies': 'Harpy', 'valkyries': 'Valkyrie', 'banshees': 'Banshee',
  'gargoyles': 'Gargoyle',
};
function singularizeCreatureType(word) {
  const low = word.toLowerCase();
  // The type just chosen for the card being read, as it was chosen ("Gus" is no plural).
  const chosen = TypeCatalog.chosenType;
  if (chosen && low === chosen.toLowerCase()) return chosen;
  // Check irregular map first
  if (IRREGULAR_PLURALS[low]) return IRREGULAR_PLURALS[low];
  // Any type known now, a new one too, in the plural or not and spelled as it is (cards-types.js).
  const known = _knownTypeWord(low);
  if (known) return known;
  // Each part of a hyphenated type takes a capital ("Assembly-Worker").
  const capOf = (w) => w.replace(/(^|-)([a-z])/g, (_, pre, ch) => pre + ch.toUpperCase());
  const cap = capOf(low);
  // Check TypeCatalog before stripping trailing s -- some types end in s (e.g. "Fungus")
  if (TypeCatalog.creatureTypes.has(cap) || TypeCatalog.officialCreatureTypes.has(cap)) return cap;
  // "-ies" / "-es" plurals of a known type ("Armies" -> "Army", "Heroes" -> "Hero")
  if (TypeCatalog.creatureTypes.size > 0) {
    for (const stem of [low.endsWith('ies') ? low.slice(0, -3) + 'y' : null, low.endsWith('es') ? low.slice(0, -2) : null]) {
      if (!stem) continue;
      const stemCap = stem.charAt(0).toUpperCase() + stem.slice(1);
      if (TypeCatalog.creatureTypes.has(stemCap)) return stemCap;
    }
  }
  // Remove trailing 's' for standard plurals (e.g. "Goblins" -> "Goblin")
  return low.endsWith('s') && low.length > 2 ? capOf(low.slice(0, -1)) : cap;
}

/* Reverse map: singular — irregular plural form. Built from IRREGULAR_PLURALS. */
const SINGULAR_TO_PLURAL = {};
for (const [plural, singular] of Object.entries(IRREGULAR_PLURALS)) {
  const singLow = singular.toLowerCase();
  if (!SINGULAR_TO_PLURAL[singLow] || plural.length > SINGULAR_TO_PLURAL[singLow].length) {
    SINGULAR_TO_PLURAL[singLow] = plural.charAt(0).toUpperCase() + plural.slice(1);
  }
}

/* Pluralize a creature type name.
   "Elf" — "Elves", "Dwarf" — "Dwarves", "Goblin" — "Goblins", "Merfolk" — "Merfolk" */
function pluralizeCreatureType(singular) {
  const low = singular.toLowerCase();
  const sameForm = ['merfolk', 'kithkin', 'samurai', 'djinn', 'efreet', 'sheep', 'fish'];
  if (sameForm.includes(low)) return singular;
  if (SINGULAR_TO_PLURAL[low]) return SINGULAR_TO_PLURAL[low];
  if (low.endsWith('s') || low.endsWith('x') || low.endsWith('z') || low.endsWith('sh') || low.endsWith('ch')) return singular + 'es';
  if (low.endsWith('y') && !'aeiou'.includes(low[low.length - 2])) return singular.slice(0, -1) + 'ies';
  return singular + 's';
}

/* The lines of a card that work while it is in a graveyard: "As long as this card is in your
   graveyard [and …], <a continuous effect>" (Anger, Riftstone Portal), as it is there (its front
   face). Not a replacement ("if you would learn, you may instead …" — Retriever Phoenix) nor how
   others enter ("… enters with an additional +1/+1 counter" — Dearly Departed). Empty when none. */
function _graveyardStaticText(card) {
  const face = _zoneCardFront(card);
  return String((face && face.oracle_text) || '').split('\n')
    .filter(line => /^As long as this card is in your graveyard(?: and [^,]+)?, (?![^.]*\b(?:would|enters? with)\b)[^.]*\b(?:have|has|get|gets)\b/i.test(line.trim()))
    .join('\n');
}

/* The creature types a card's "choose a creature type other than Wall" (Standardize, Imagecrafter,
   Mistform Mutant, Unnatural Selection) leaves out of its choice, as the types are spelled. */
function _creatureTypesExcludedBy(text) {
  const out = [];
  for (const m of String(text || '').matchAll(/\bcreature type other than ([A-Z][\w'’-]*(?: [A-Z][\w'’-]*)*)/g)) {
    const t = TypeCatalog.creatureTypeNamed(m[1], TypeCatalog.everyCreatureType());
    if (t) out.push(t);
  }
  return out;
}
/* What a permanent's "choose a creature type" box offers: every type it may choose. */
function creatureTypeChoicesFor(perm) {
  const except = _creatureTypesExcludedBy(perm && (perm.originalOracleText || perm.oracleText));
  return TypeCatalog.creatureTypeChoices().filter(t => !except.includes(t));
}

/* Build all from—to pairs for a creature type replacement, including plural forms.
   E.g. from="Wyvern", to="Elf" — [{ from: "Wyvern", to: "Elf" }, { from: "Wyverns", to: "Elves" }]
   Ensures text like "Other Wyverns get +1/+1" properly becomes "Other Elves get +1/+1". */
function buildCreatureTypeReplacementPairs(from, to) {
  // A type as it can be chosen is already singular (Elves and Gus, with Silver border on).
  const choices = new Set(TypeCatalog.creatureTypeChoices());
  const fromSingular = choices.has(from) ? from : singularizeCreatureType(from);
  const toSingular = choices.has(to) ? to : singularizeCreatureType(to);
  const fromPlural = pluralizeCreatureType(fromSingular);
  const toPlural = pluralizeCreatureType(toSingular);
  const pairs = [{ from: fromSingular, to: toSingular }];
  if (fromPlural.toLowerCase() !== fromSingular.toLowerCase() || toPlural.toLowerCase() !== toSingular.toLowerCase()) pairs.push({ from: fromPlural, to: toPlural });
  return pairs;
}

/* Build singular+plural replacement pairs for basic land type words.
   Handles the "Plains" edge case: singular and plural are the same word,
   so we use word-boundary context ("Plains" alone = singular "Swamp",
   but the engine's substring regex handles "Mountains" — "Islands" naturally
   since "Mountain" is a substring of "Mountains").
   For Plains—Swamp specifically: we must also generate "Plains"—"Swamps"
   as a separate plural-form pair, relying on context or longest-match. */
const LAND_SINGULAR_TO_PLURAL = {
  'plains': 'Plains',   // same form — special case
  'island': 'Islands',
  'swamp': 'Swamps',
  'mountain': 'Mountains',
  'forest': 'Forests',
};
const LAND_PLURAL_TO_SINGULAR = {};
for (const [s, p] of Object.entries(LAND_SINGULAR_TO_PLURAL)) {
  LAND_PLURAL_TO_SINGULAR[p.toLowerCase()] = s.charAt(0).toUpperCase() + s.slice(1);
}

function buildLandTypeReplacementPairs(from, to) {
  const fromLow = from.toLowerCase();
  const toLow = to.toLowerCase();
  // Only expand for land type words
  const landWords = ['plains', 'island', 'swamp', 'mountain', 'forest'];
  if (!landWords.includes(fromLow) || !landWords.includes(toLow)) {
    return [{ from, to }]; // not land types, return as-is
  }
  const fromSingular = LAND_PLURAL_TO_SINGULAR[fromLow] || from.charAt(0).toUpperCase() + from.slice(1);
  const toSingular = LAND_PLURAL_TO_SINGULAR[toLow] || to.charAt(0).toUpperCase() + to.slice(1);
  const fromPlural = LAND_SINGULAR_TO_PLURAL[fromSingular.toLowerCase()] || fromSingular + 's';
  const toPlural = LAND_SINGULAR_TO_PLURAL[toSingular.toLowerCase()] || toSingular + 's';
  // Different singular/plural forms (Mountain/Mountains): both pairs; the same form (Plains): one pair with pluralTo for context detection
  return fromPlural.toLowerCase() !== fromSingular.toLowerCase()
    ? [{ from: fromSingular, to: toSingular }, { from: fromPlural, to: toPlural }]
    : [{ from: fromSingular, to: toSingular, pluralTo: toPlural }];
}

/* [KEY: TARGET-EXTRACT] — Extract "target"/"choose" metadata from filter text.
   Returns { cleaned, needsTargetSelection, maxTargets }.
   The cleaned text has "target"/"a target" stripped so buildAppliesToFromText can parse the type filter.
   "choose a creature" is normalized to the same output as "target creature". */
const _TARGET_NUMBER_WORDS = { one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10 };
// How many target dropdowns "any number of target …" gets in the UI.
const _ANY_NUMBER_TARGET_SLOTS = 6;

/* "Alandra and Drakes you control each get +X/+X until end of turn", "During your turn, this Spacecraft and creatures you control have
   hexproof", "You, planeswalkers you control, and other creatures you control have hexproof" (Shalai): one predicate for a single permanent
   (or you) and a group. Each subject gets the whole sentence, its lead and its duration with it. Left whole, the group's own words were lost
   (every creature you control, or every permanent, was reached) or nobody was. "You and permanents you control", which has no other
   subject, stays: "you" is no permanent. anySentence: of a spell or fired ability; on a permanent only a line's first sentence is static. */
const _JOINED_SUBJECT_VERBS = { get: 'gets', gain: 'gains', have: 'has', lose: 'loses', become: 'becomes', are: 'is', attack: 'attacks', block: 'blocks', "can't": "can't", "don't": "doesn't" };
const _JOINED_SUBJECTS_RE = new RegExp('((?:(?:until|during|as long as|for as long as|if) [^,.\\n"]*,[ \\t]*){0,2})' +
  '(you, [^,.:;\\n"]+|this [\\w-]+|it|(?:enchanted|equipped|fortified) [\\w-]+|target creature(?= and (?:each other creature that shares a color with it|all other creatures with the same name as that creature) )|each (?:equipped|enchanted) [\\w-]+(?= and \\w+ you control )),? and ' +
  '((?:(?:each|all) )?(?:other )?(?!(?:it|its|your?|this|that|those|the|an?|target|up|enchanted|equipped|fortified|each|all|other)\\b)[^,.:;\\n"]*?)' +
  '( each)? (' + Object.keys(_JOINED_SUBJECT_VERBS).join('|') + '|gets|gains|has|loses) ((?:"[^"\\n]*"|[^."\\n])*(?:\\.|$))', 'gim');
function _splitJoinedSubjects(text, anySentence) {
  // ("Each equipped creature gains deathtouch": every one of them, not only what the card itself is attached to.)
  text = String(text || '').replace(/((?:^|[.\n])[ \t]*)each (equipped|enchanted) (creature|permanent)( you control)? (gets|gains|has|loses)\b/gi, (_, at, state, noun, mine, verb) =>
    `${at}${capitalizeFirst(state)} ${noun}s${mine || ''} ${Object.keys(_JOINED_SUBJECT_VERBS).find(v => _JOINED_SUBJECT_VERBS[v] === verb.toLowerCase())}`);
  if (!/ and /.test(text || '')) return text;
  return String(text).replace(_JOINED_SUBJECTS_RE, (whole, lead, first, second, each, verb, rest, at, all) => {
    const before = all.slice(0, at);
    if (/^each /i.test(first) !== /^(?:gets|gains|has|loses)$/i.test(verb)) return whole;
    if (!(anySentence ? /(?:^|[.\n]|—)[ \t]*$/ : /(?:^|\n)[ \t]*$/).test(before)) return whole;
    if (!/\b(?:you control|you don't control|your opponents control|that shares?|with the same name|blocking|attacking)\b/i.test(second)) return whole;
    if (/\b(?:target|gets?|gains?|has|have|loses?|becomes?|is|are|can't)\b/i.test(second)) return whole;
    const one = _JOINED_SUBJECT_VERBS[verb.toLowerCase()], cap = (s) => s.charAt(0).toUpperCase() + s.slice(1);
    // ("… each get +2/+0 and gain undying": "… gets +2/+0 and gains undying". Not in a quoted ability.)
    const single = (s) => s.split(/("[^"]*")/).map((x, i) => i % 2 ? x : x.replace(/\btheir\b/g, 'its')
      .replace(/\b(and|or) (get|gain|have|lose|become|are|attack|block)\b/gi, (_, and, v) => and + ' ' + _JOINED_SUBJECT_VERBS[v.toLowerCase()])).join('');
    const say = (subject, plural) => cap(`${lead}${subject} ${plural ? verb : one} ${plural ? rest : single(rest)}`);
    // ("Other creatures that share a creature type with it", "each other creature with the same name as it": the first subject.)
    // ("All other creatures with the same name as that creature": Echoing Courage.)
    const other = second.replace(/\b(with|as) (?:it|that creature)$/i, `$1 ${first.toLowerCase()}`);
    // ("Each equipped creature and Equipment you control gains deathtouch" (Hemlock Vial): both are "you control", and each gets it.)
    if (/^each /i.test(first)) return [`${first.slice(5)}s you control`, other].map(x => cap(`${lead}${x} ${Object.keys(_JOINED_SUBJECT_VERBS).find(v => _JOINED_SUBJECT_VERBS[v] === verb.toLowerCase())} ${rest}`).replace(/\.?$/, '.')).join(' ');
    const subjects = /^you, /i.test(first) ? [say(first.replace(/^you, /i, ''), true)] : [say(first, false)];
    subjects.push(say(other, !/^each\b/i.test(other)));
    return subjects.map(s => /\.$/.test(s) ? s : s + '.').join(' ');
  });
}

/* Resolve a sentence-initial "They gain/get/have/become …" to the group the preceding
   sentence acted on, so the generic parsers see an explicit subject:
     "Untap all attacking creatures. They gain trample …"      → "All attacking creatures gain trample …"
     "Put a +1/+1 counter on each legendary creature you control. They gain vigilance …"
                                                               → "Each legendary creature you control gains vigilance …"
     "Distribute three +1/+1 counters among up to three target creatures. They gain vigilance …"
                                                               → "Up to three target creatures gain vigilance …"
   Cards the sentence before put onto the battlefield, and objects it had the player choose
   without targeting, become a pick of that many permanents of the kind named:
     "Return up to two target creature cards from your graveyard to the battlefield. Each of
      those creatures is a black Zombie …" (Ever After)        → "Up to two target creatures each are a black Zombie …"
     "Search your library for any number of basic land cards, put them onto the battlefield,
      then shuffle. Those lands become 4/4 …" (Nissa, Worldwaker) → "Any number of target lands become 4/4 …"
     "Choose any number of creatures with different powers. Those creatures gain double
      strike …" (Sigarda's Vanguard)                            → "Any number of target creatures gain double strike …"
   Left alone when "they" are tokens the sentence before made: there is no telling which. */
const _THEY_SUBJECT_RE = /^((?:until [^,.]+|if [^,.]+),\s*)?they\s+(each\s+)?(gain|get|have|become|are)\b/i;
// "Choose any number of creatures with different powers." — chosen, not targeted.
const _THEY_CHOSEN_ANTECEDENT_RE = /^choose\s+(any number of|up to \w+|two|three|four|five|six)\s+(creatures|lands|artifacts|enchantments|permanents)\b[^.]*\.?$/i;
// Cards put onto the battlefield: [1] how many (when they were targeted), [2] their type.
const _THEY_MOVED_CARDS_RE = /\b(?:(up to \w+|any number of|two|three|four|five|six|x)\s+target\s+|each\s+|any number of\s+|an?\s+)(?:[\w-]+\s+)?(creature|land|artifact|enchantment|planeswalker|permanent)(?:\s+and\/or\s+[\w-]+\s+\w+)?\s+cards?\b[^.]*\b(?:on)?to the battlefield\b/i;
// The pick that stands for the cards a sentence put onto the battlefield, or null.
// noun is the demonstrative's own ("those lands"), when it had one; before is the text in front of the sentence.
function _theyMovedCardsSubject(prev, noun, before) {
  if (/\bcreates?\b|\btokens?\b/i.test(prev)) return null;
  // (Those that came under your control are among your permanents: CR 110.2.)
  const yours = _enteredUnderYourControl(prev) ? ' you control' : '';
  const m = prev.match(_THEY_MOVED_CARDS_RE);
  if (!m) {
    // "Put all creature cards from all graveyards onto the battlefield" (Grimoire of the Dead), "Put those cards onto the battlefield" /
    // "Return each of them to the battlefield" of cards a sentence before named (Ghouls' Night Out, The War in Heaven): any number. Cards
    // put there face down have no qualities to give (Cybership).
    if (!/\b(?:put|return)s?\b(?=[^.]*\b(?:all|those|them|each)\b)[^.]*\b(?:on)?to the battlefield\b/i.test(prev) || /\bface down\b/i.test(prev)) return null;
    const named = [...`${before || ''} ${prev}`.matchAll(/\b(creature|land|artifact|enchantment|planeswalker|permanent)\s+cards?\b/gi)].pop();
    return named ? `any number of target ${(noun || named[1]).toLowerCase().replace(/s$/, '')}s${yours}` : null;
  }
  // Cards of several kinds ("up to one target artifact card, up to one target enchantment card,
  // and …" — Relive the Past) are any number of permanents.
  const mixed = /and\/or/i.test(m[0]) || (prev.match(/\btarget\b/gi) || []).length > 1;
  const count = m[1] && !mixed && !/\bx$/i.test(m[1]) ? m[1].toLowerCase() : 'any number of';
  const kind = mixed ? 'permanent' : (noun || m[2]).toLowerCase().replace(/s$/, '');
  return `${count} target ${kind}s${yours}`;
}
// (A count already substituted for X — "2 target creatures" — is a count like any other, and
// the phrase ends where the sentence's own verb starts: "… can't be blocked this turn".)
const _THEY_TARGET_ANTECEDENT_RE = /\b(?:each of\s+)?((?:up to \w+|any number of|\w+ or \w+|two|three|four|five|six|seven|eight|nine|ten|\d+)\s+(?:other\s+)?target\s+[^.,]+?)(?=\s+until\b|\s+and\s+(?:gain|untap|put|you|they|it)\b|\s+(?:can(?:'t|not)?|each|gets?|gains?|becomes?|loses?|don't|deals?|fights?|phases?)\b|[.,]|$)/i;
const _THEY_GROUP_ANTECEDENT_RE = /\b(all|each)\s+(?!of\b|opponent\b|player\b|other player\b|(?:gain|get|untap|put|draw|lose|sacrifice|choose|discard)s?\b|secretly\b)([^.,]+?)(?=\s+until\b|\s+and\s+(?:gain|untap|put|you|they|it)\b|[.,]|$)/i;
const _THEY_NEW_OBJECT_RE = /\bcreates?\b|\bonto the battlefield\b|\bto the battlefield\b|\breturn\b|\bmills?\b|\bexiles?\b|\bsearch\b/i;
const _THEY_SINGULAR_VERB = { gain: 'gains', get: 'gets', have: 'has', become: 'becomes' };
// Targets a sentence names one by one, each with its own verb: "target creature gets +3/+3, up
// to one other target creature gets +2/+2, and up to one other target creature gets +1/+1"
// (Arm the Cathars). Returns [{ phrase, index }] when every "target" in the sentence is one
// of these and there are at least two, else null.
const _SEPARATE_TARGET_RE = /((?:up to \w+\s+)?(?:(?:an)?other\s+)?target\s+[^.,]+?)(?=\s+(?:gets?|gains?|becomes?|loses?|has|have)\b)/gi;
function _separateTargets(sentence) {
  const found = [...sentence.matchAll(_SEPARATE_TARGET_RE)].map(x => ({ phrase: x[1], index: x.index }));
  return found.length > 1 && found.length === (sentence.match(/\btarget\b/gi) || []).length ? found : null;
}
/* One thing done to a permanent and, joined to it, something that permanent becomes, gets or gains: "put a deathtouch counter on it and it becomes
   a Phyrexian Human Cleric …" (Evolved Sleeper), "untap it and it gets +1/+1" (Lattice-Blade Mantis), "deals 2 damage to target creature with
   flying and that creature loses flying" (Burning Palm Efreet). The first is the player's to do; left in front, its words were read as the
   subject of the second, which then reached every permanent. The object takes the pronoun's place, so a condition or a target before it still
   holds: "If this creature is a Cleric, it becomes …", "Target creature with flying loses flying …". */
const _JOINED_ACTION_RE = new RegExp('(^|[.:,\u2014\u2022]\\s+|: )(?:you may )?(?:' +
  '(?:put|remove) (?:an?|one|two|three|four|five|x|\\d+|another) [^.,"\\n]*?\\bcounters? (?:on|from)|(?:un)?tap|this (?:card|creature|permanent) deals \\d+ damage to' +
  ') (it|this \\w+|that \\w+|enchanted \\w+|equipped \\w+|(?:up to one |another |up to one other )?target [^.,"\\n]+?),? and (it|he|she|this \\w+|that \\w+|target [^.,"\\n]+?) ' +
  "(?=(?:gets?|gains?|loses?|becomes?|has|is|can't)\\b)", 'gim');
const _JOINED_GROUP_ACTION_RE = new RegExp('(^|[.:,\u2014\u2022]\\s+)(?:you may )?(?:' +
  '(?:put|remove) (?:an?|one|two|three|four|five|x|\\d+|another) [^.,"\\n]*?\\bcounters? (?:on|from)|(?:un)?tap' +
  ') ((?:each|all) [^.,"\\n]+?|those \\w+),? and (?:they|those \\w+) (gain|get|have|become|lose|can\'t|don\'t)\\b', 'gim');
function _dropJoinedAction(text) {
  // "Target creature gets +2/+2 …. If it's paired with a creature, that creature also gets +2/+2" (Joint Assault).
  if (text) text = String(text).replace(/(\btarget creature\b[^\n]*\. )If it(?:'s| is) paired with a creature, that creature (?:also )?gets /gi, '$1Creatures that share a pair with target creature get ');
  // ("Untap target creature and each other creature that shares a color with it. Those creatures get +2/+0": Rally the Righteous.)
  if (text) text = String(text).replace(/\b(target creature and each other creature that shares a color with it)\. Those creatures /gi, '$1. $1 ');
  // "Put a +1/+1 counter on each creature you control and those creatures gain trample" (Lisette), "… and they gain vigilance" (Overseer of
  // Vault 76, Unbreakable Formation), "untap those creatures and they get an additional +2/+2" (Motivated Pony): likewise of a group.
  if (/ and (?:they|those \w+) /i.test(text || '')) text = text.replace(_JOINED_GROUP_ACTION_RE, (whole, lead, group, verb, offset, str) => {
    if ((str.slice(str.lastIndexOf('\n', offset) + 1, offset).split('"').length - 1) % 2) return whole;
    group = group.replace(/^each of (?=those\b)/i, '');   // (Unbreakable Formation: the creatures the line before it named.)
    const v = /^each\b/i.test(group) ? _JOINED_SUBJECT_VERBS[verb.toLowerCase()] || verb : verb;
    return lead + (/^(?:,|)$/.test(lead.trim()) && lead ? group : group.charAt(0).toUpperCase() + group.slice(1)) + ' ' + v;
  });
  return String(text).replace(_JOINED_ACTION_RE, (whole, lead, object, pronoun, offset, str) => {
    // (Not inside a quoted ability, whose words are granted as written; and "this creature" is not the target.)
    if ((str.slice(str.lastIndexOf('\n', offset) + 1, offset).split('"').length - 1) % 2) return whole;
    if (/^this\b/i.test(pronoun) && !/^(?:this\b|it$)/i.test(object)) return whole;
    // (A fired ability's text has "target creature with flying" written where "that creature" stood: the same one.)
    if (/^target\b/i.test(pronoun) && pronoun.toLowerCase() !== object.toLowerCase().replace(/^.*?(?=target\b)/, '')) return whole;
    const subject = /^it$/i.test(object) ? pronoun : object;
    return lead + (/^,/.test(lead) ? subject : subject.charAt(0).toUpperCase() + subject.slice(1)) + ' ';
  });
}

/* Sentences that say something more about targets an earlier sentence on the same line named
   one by one, as _resolveTheyPronoun writes "Those creatures gain vigilance" out for Arm the
   Cathars: "Target creature gains vigilance. Up to one other target creature gains vigilance. …"
   Returns [{ from: [start, end], to: [start, end] }] character spans in text: the effects
   parsed from `from` have the target chosen for the clause at `to`. */
function _repeatedTargetSpans(text) {
  const spans = [];
  let lineStart = 0;
  for (const line of text.split('\n')) {
    const sentences = [...line.matchAll(/[^.]+(?:\.\s*|$)/g)].map(x => ({ text: x[0], start: lineStart + x.index }));
    for (let i = 0; i < sentences.length; i++) {
      const named = _separateTargets(sentences[i].text);
      if (!named || i + named.length >= sentences.length) continue;
      const repeats = named.every((n, k) => {
        const s = sentences[i + 1 + k].text.replace(/^(?:until [^,.]+|if [^,.]+),\s*/i, '');
        return s.toLowerCase().startsWith(n.phrase.toLowerCase() + ' ');
      });
      if (!repeats) continue;
      // A clause runs from the comma before its target phrase to the comma before the next.
      const starts = named.map((n, k) => k === 0 ? 0 : Math.max(sentences[i].text.lastIndexOf(',', n.index), 0) || n.index);
      named.forEach((n, k) => {
        const rep = sentences[i + 1 + k];
        spans.push({
          from: [rep.start, rep.start + rep.text.length],
          to: [sentences[i].start + starts[k], sentences[i].start + (k + 1 < starts.length ? starts[k + 1] : sentences[i].text.length)],
        });
      });
    }
    lineStart += line.length + 1;
  }
  return spans;
}
function _resolveTheyPronoun(text) {
  if (!/\b(?:they|those|each of them)\b/i.test(text)) return text;
  return text.split('\n').map(line => {
    if (!/\b(?:they|those|each of them)\b/i.test(line)) return line;
    // A quoted ability may follow the pronoun ("they become 3/3 Birds with flying and QUOTED",
    // Sparkshaper Visionary) but a pronoun inside or after a quote belongs to that ability.
    const quoteAt = line.indexOf('"');
    if (quoteAt >= 0 && (quoteAt < line.search(/\b(?:they|those)\b/i) || /\.\s/.test(line.slice(quoteAt)))) return line;
    const sentences = line.split(/(?<=\.)\s+/);
    for (let i = 1; i < sentences.length; i++) {
      // "… on each creature blocking or blocked by this creature … Each of those creatures doesn't untap …" (Dread Wight): picked, as below.
      if (/\beach creature blocking or blocked by\b/i.test(sentences[i - 1])) {
        sentences[i] = sentences[i].replace(/^each of those creatures doesn't untap during its controller's untap step for as long as (?:it|target creature) has\b/i,
          "Any number of target creatures don't untap during their controller's untap step for as long as it has");
      }
      // "Those creatures gain …" / "Each of those creatures gains …" (Cauldron Haze) read as "they".
      // "Each of them gets …" (Hope and Glory), "Those permanents are 4/4 creatures in addition …".
      const demo = sentences[i].match(/^(?:(?:until [^,.]+|if [^,.]+),\s*)?(?:each of )?those\s+(\w+)\s/i);
      let asThey = sentences[i]
        .replace(/^((?:until [^,.]+|if [^,.]+),\s*)?those\s+\w+\s+(?=(?:each\s+)?(?:gain|get|have|become)\b|are\s[^.]*\bin addition to their other\b)/i, '$1they ')
        .replace(/^((?:until [^,.]+|if [^,.]+),\s*)?each of (?:those\s+\w+|them)\s+(gain|get|ha|become)(?:s|ve)\b/i,
          (_, lead, v) => `${lead || ''}they each ${v.toLowerCase() === 'ha' ? 'have' : v}`)
        // "Each of those lands is an 8/8 green Elemental creature for as long as it has an
        // awakening counter on it. They're still lands." (Liege of the Tangle) as well.
        .replace(/^((?:until [^,.]+|if [^,.]+),\s*)?each of (?:those\s+\w+|them)\s+is\s+(?=an?\s[^.]*\bin addition to its other\b|an?\s+\d+\/\d+\s[^.]*\bcreature\b)/i,
          (_, lead) => `${lead || ''}they each are `);
      // "They're black Zombies in addition to their other colors and types and they gain decayed" (Ghouls' Night Out), "They are Food artifacts
      // with "…"" (Supper for Spiders: the card says they lose their other types), of cards the sentence before put onto the battlefield.
      if (/^(?:they(?:'re| are)|those \w+ are)\s/i.test(asThey) && _theyMovedCardsSubject(sentences[i - 1], null, sentences.slice(0, i - 1).join(' '))) {
        asThey = asThey.replace(/^(?:they're|those \w+ are)\b/i, 'they are').replace(/\btypes and they (?=gain\b)/i, 'types and ')
          .replace(/^they are (?=[^"]*\bwith ")/i, 'they become ')
          .replace(/^they are (goaded) for the rest of the game\b/i, 'they become $1');
      }
      const m = asThey.match(_THEY_SUBJECT_RE);
      if (!m || (/^are$/i.test(m[3]) && !/\bin addition to (?:its|their) other\b/i.test(asThey) &&
        !/\bthey each are an?\s+\d+\/\d+\s[^.]*\bcreature\b/i.test(asThey))) continue;
      const theySentence = asThey;
      let subject = null, verb = m[3], separate = null;
      for (let j = i - 1; j >= 0 && !subject; j--) {
        const prev = sentences[j];
        const moved = _theyMovedCardsSubject(prev, demo && demo[1], sentences.slice(0, j).join(' '));
        if (moved) { subject = moved + (m[2] ? ' each' : ''); break; }
        if (_THEY_NEW_OBJECT_RE.test(prev)) break;
        const chosen = prev.trim().match(_THEY_CHOSEN_ANTECEDENT_RE);
        if (chosen) {
          subject = `${chosen[1].toLowerCase()} target ${chosen[2].toLowerCase()}` + (m[2] ? ' each' : '');
          sentences[j] = '';
          break;
        }
        // "… on each creature blocking or blocked by this creature and tap those creatures.
        // … Each of those creatures gains "…"" (Dread Wight): who fought whom is over by the
        // time the effect matters, so the creatures are picked.
        if (/\beach creature blocking or blocked by\b/i.test(prev)) { subject = 'any number of target creatures'; break; }
        // A sentence naming several separate targets ("target creature gets +3/+3, up to one
        // other target creature gets +2/+2, and …" — Arm the Cathars) has no one phrase "those
        // creatures" stands for: the sentence is said once for each of them.
        separate = _separateTargets(prev);
        if (separate) break;
        const t = prev.match(_THEY_TARGET_ANTECEDENT_RE);
        // Other sentences with more than one target keep their old reading: the phrase runs
        // to the next comma.
        if (t && (prev.match(/\btarget\b/gi) || []).length > 1) {
          const whole = prev.slice(t.index).match(/^(?:each of\s+)?([^.,]+?)(?=\s+until\b|\s+and\s+(?:gain|untap|put|you|they|it)\b|[.,]|$)/i);
          if (whole) t[1] = whole[1];
        }
        if (t) {
          subject = t[1] + (m[2] ? ' each' : '');
          // "Choose any number of target creatures. Each of those creatures gains persist"
          // (Cauldron Haze): the choosing sentence only names the targets, and they are now
          // the subject of the next sentence, so it has nothing left to say.
          if (new RegExp('^choose\\s+' + t[1].replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '\\.?$', 'i').test(prev.trim())) sentences[j] = '';
          break;
        }
        const g = prev.match(_THEY_GROUP_ANTECEDENT_RE);
        if (g) {
          subject = g[1].toLowerCase() + ' ' + g[2];
          if (g[1].toLowerCase() === 'each') verb = _THEY_SINGULAR_VERB[verb.toLowerCase()];
        }
      }
      const lead = m[1] || '';
      if (separate) {
        const rest = theySentence.slice(m[0].length).replace(/\.?\s*$/, '.');
        sentences[i] = separate.map(({ phrase }) => {
          const single = /^(?:up to one\s+)?(?:(?:an)?other\s+)?target\b/i.test(phrase);
          const v = single ? (_THEY_SINGULAR_VERB[verb.toLowerCase()] || verb) : verb;
          return lead + (lead ? phrase : phrase.charAt(0).toUpperCase() + phrase.slice(1)) + ' ' + v + rest;
        }).join(' ');
        continue;
      }
      if (!subject) continue;
      if (!lead) subject = subject.charAt(0).toUpperCase() + subject.slice(1);
      sentences[i] = lead + subject + ' ' + verb + theySentence.slice(m[0].length);
    }
    return sentences.filter(Boolean).join(' ');
  }).join('\n');
}

/* Voting ("Will of the council — …, starting with you, each player votes for A, B, or C. …").
   parseVoteOptions(text) → { options, decidedByMost } or null when the text holds no vote.
   decidedByMost is true when the outcome depends on which option(s) got the most votes
   ("each color with the most votes or tied for most votes", "If A gets more votes, …");
   "for each A vote" cards (Council's dilemma) count votes instead and are left as written.
   resolveVoteText(text, winners) rewrites the effect for the option(s) that got the most
   votes — more than one when they tied:
     "… This creature gains protection from each color with the most votes or tied for most votes."
        + [blue, red] → "This creature gains protection from blue and from red."
     "… If sickness gets more votes, X. If psychosis gets more votes or the vote is tied, Y."
        + [sickness] → "X."      + [psychosis] or a tie → "Y." */
const _VOTE_SENTENCE_RE = /(?:starting with you,\s+)?each player (?:secretly )?votes for ([^.]+?)(?:,? then those votes are revealed)?\.\s*/i;
function parseVoteOptions(text) {
  const m = String(text || '').match(_VOTE_SENTENCE_RE);
  if (!m) return null;
  const options = m[1].split(/,\s*(?:or\s+)?|\s+or\s+/).map(s => s.trim()).filter(Boolean);
  if (options.length < 2) return null;
  return { options, decidedByMost: /\bmost votes\b|\bgets more votes\b/i.test(text) };
}
function resolveVoteText(text, winners) {
  winners = (winners || []).map(w => String(w).toLowerCase());
  if (!winners.length || !parseVoteOptions(text)) return text;
  const cap = (s) => s.charAt(0).toUpperCase() + s.slice(1);
  const list = (items, lead) => items.length <= 2 ? items.map(i => lead + i).join(' and ')
    : items.slice(0, -1).map(i => lead + i).join(', ') + ', and ' + lead + items[items.length - 1];
  let out = text.replace(_VOTE_SENTENCE_RE, '')
    .replace(/\b(from\s+)?each \w+ with the most votes or tied for most votes/gi,
      (_, from) => list(winners, from ? 'from ' : ''));
  // ("If another Elf entered …, starting with you, each player votes for …. If dominion gets more votes, …" (Galadriel, Elven-Queen): the
  // trigger's own "if" stays in front of the outcome.)
  const own = (out.match(/^if [^,.]+,\s+(?=If \w+ gets more votes\b)/i) || [''])[0];
  out = out.slice(own.length);
  out = _splitSentencesOutsideQuotes(out).map(sentence => {
    const b = sentence.match(/^If (\w+) gets more votes( or the vote is tied)?,\s+([\s\S]+)$/i);
    if (!b) return sentence;
    const applies = winners.length === 1 ? winners[0] === b[1].toLowerCase() : !!b[2];
    return applies ? cap(b[3]) : '';
  }).filter(Boolean).join(' ');
  return cap((own && out ? own + out.charAt(0).toLowerCase() + out.slice(1) : out).trim());
}

/* In a spell, give a pronoun-subject sentence an explicit target subject where the generic
   parsers have no pronoun form of their own:
     "Return target creature card … to the battlefield. It's a Spirit in addition to its other types."
        → "… Target creature is a Spirit in addition to its other types."
     "Put a flying counter on target creature you control. Until end of turn, it has base power
      and toughness 5/5."  → "… Until end of turn, target creature has base power and toughness 5/5."
     "… that land becomes a 0/0 Elemental creature …", "It gains "…"" likewise.
   The user picks the permanent, including one the spell itself put onto the battlefield.
   "It gets" / "it gains haste" are not touched: those parse as the spell's own target already.
   Left alone when "it" is a token the spell just made (the token's card carries that text).
   Also splits "… target creature and it gains haste" (Besmirch) into its own sentence. */
const _IT_TYPE_NOUN_RE = /^(?:creature|land|artifact|enchantment|permanent|planeswalker)$/i;
function _splitSentencesOutsideQuotes(line) {
  const out = []; let cur = '', inQ = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === '"') inQ = !inQ;
    cur += ch;
    if (!inQ && ch === '.' && /\s/.test(line[i + 1] || '')) {
      out.push(cur); cur = '';
      while (/\s/.test(line[i + 1] || '')) i++;
    }
  }
  if (cur) out.push(cur);
  return out;
}
function _resolveItPronoun(text) {
  if (!/\b(?:it|it's|that|the)\b/i.test(text)) return text;
  return text.split('\n').map(line => {
    line = line.replace(/^([^."]*\btarget\s+[^.,"]*?)\s+and it (gains?|gets?)\s/i,
      (all, head, verb) => /^(?:target|up to|any number)\b/i.test(head.trim()) ? all : `${head}. It ${verb} `);
    // "You may reveal a creature card from among them. If that card has mana value 2 or less, you
    // may put it onto the battlefield and it gains haste until end of turn." (Break Out): the card
    // put there is a pick of its own, as "That creature gains haste" is after "put a creature card
    // … onto the battlefield" (below): of the kind the line named the card, with the mana value
    // the line asks of it, under your control.
    line = line.replace(/((?:\bif that card has ([^,.]+), )?\b(?:you may )?put (?:it|that card) onto the battlefield\b[^.,]*?)\s+and it (gains?|gets?|has)\s/i,
      (all, head, quality, verb, off) => {
        const kinds = [...line.slice(0, off).matchAll(/\b(?:an?|that)\s+(creature|land|artifact|enchantment|planeswalker|permanent)\s+card\b/gi)];
        if (!kinds.length) return `${head}. It ${verb} `;
        const mv = quality && quality.match(/^mana value (\d+) or (less|greater)$/i);
        return `${head}. Target ${kinds[kinds.length - 1][1].toLowerCase()}` +
          (mv ? ` with mana value ${mv[1]} or ${mv[2].toLowerCase()}` : '') + ` you control ${verb} `;
      });
    const sentences = _splitSentencesOutsideQuotes(line);
    // "Return target creature card with mana value 3 or less from your graveyard to the
    // battlefield. It gains "…"" (Can't Stay Away): the subject is that card as the permanent it
    // became, by its own words (_returnedCardTargetPhrase), not any creature.
    const returnedIn = (j) => {
      const t = sentences[j].match(/\b(?:(?:up to \w+|another)\s+)?target\b[\s\S]*$/i);
      return t ? _returnedCardTargetPhrase(t[0]) : null;
    };
    for (let i = 1; i < sentences.length; i++) {
      // "You may put a creature card from your hand onto the battlefield. That creature gains
      // haste." (Cauldron Dance): the card just put there is a pick of its own.
      const moved = sentences[i].match(/^that\s+(creature|land|artifact|enchantment|permanent)\s+(?=(?:gains?|gets?|has|loses?)\b)/i);
      if (moved && !/\bcreates?\b|\btokens?\b/i.test(sentences[i - 1])
          && new RegExp('\\b' + (moved[1].toLowerCase() === 'permanent' ? '\\w+' : moved[1]) + '\\s+card\\b[^.]*\\b(?:on)?to the battlefield\\b', 'i').test(sentences[i - 1])) {
        const returned = returnedIn(i - 1);
        sentences[i] = (returned ? 'T' + returned.slice(1)
          : 'Target ' + moved[1].toLowerCase() + (_enteredUnderYourControl(sentences[i - 1]) ? ' you control' : ''))
          + ' ' + sentences[i].slice(moved[0].length);
        continue;
      }
      const m = sentences[i].match(/^((?:until end of turn|if you do|when you do|then),?\s+)?(it's|it|(?:that|the)\s+(\w+))\s+([\s\S]*)$/i);
      if (!m) continue;
      const pron = m[2].toLowerCase();
      let rest = m[4];
      if (pron === "it's") {
        if (!/^an?\s/i.test(rest)) continue;
        rest = 'is ' + rest;
      } else if (!/^(?:is\s+an?\s|becomes\s+an?\s|has\s+base power\b|gains?\s+")/i.test(rest)) {
        continue;
      }
      if (m[3] && !_IT_TYPE_NOUN_RE.test(m[3])) continue;
      let noun = m[3] ? m[3].toLowerCase() : null;
      let returned = null, ctrl = '';
      if (!noun) {
        for (let j = i - 1; j >= 0 && !noun; j--) {
          const prev = sentences[j];
          if (/\bcreates?\b[^.]*\btokens?\b|\bcopy target\b/i.test(prev)) break;
          const t = prev.match(/\b(?:target|an?|that)\s+(?:[\w'-]+\s+){0,4}?(creature|land|artifact|enchantment|planeswalker|permanent)\b/i);
          if (t) {
            noun = t[1].toLowerCase(); returned = returnedIn(j);
            // The target's own controller words go with it ("Put a flying counter on target
            // creature you control. Until end of turn, it has base power and toughness 5/5" —
            // Double Jump; Awakening of Vitu-Ghazi).
            const c = /\btarget\b/i.test(t[0]) && prev.slice(t.index + t[0].length).match(/^\s+(you (?:control|own))\b/i);
            if (c) ctrl = ' ' + c[1].toLowerCase();
          }
        }
      } else if (_IT_TYPE_NOUN_RE.test(noun)) {
        returned = returnedIn(i - 1);
      }
      if (!noun) continue;
      const lead = m[1] || '';
      sentences[i] = lead + (lead ? 't' : 'T') + (returned ? returned.slice(1) : 'arget ' + noun + ctrl) + ' ' + rest;
    }
    return sentences.join(' ');
  }).join('\n');
}

/* Give "Otherwise, …" and "If this spell was kicked, …" branches a line and a condition of
   their own. Conditions attach per line, so a branch sharing a line with the sentence it
   contrasts with is either ignored or wrongly inherits that sentence's condition:
     "Enchanted creature gets +3/+3 as long as it is a Zombie. Otherwise, it gets -3/-3."
        → line stays "Enchanted creature gets +3/+3 as long as it is a Zombie."
        + "As long as it is not true that it is a Zombie, it gets -3/-3."
     "Target creature gets -2/-2 until end of turn. If this spell was kicked, that creature
      gets -5/-5 until end of turn instead."
        + "If [additional cost not paid], Target creature gets -2/-2 until end of turn."
        + "If [additional cost paid], Target creature gets -5/-5 until end of turn."
   (a bracketed condition only this function writes: were "this spell was kicked" itself a
   readable condition, a kicker sentence left in place would gate its whole line).
   A rider on what the object just named is — "If it's a X, it …" / "As long as it's X, it …"
   after the first sentence — moves the same way:
     "Target creature can't be blocked this turn. If it's a Vampire, it also gains lifelink
      until end of turn." (Wedding Invitation)
        + "If on resolution it is a Vampire, Target creature gains lifelink until end of turn."
     "Equipped creature gets +1/+1. As long as it's red, it has trample." (Tenza, Godo's Maul)
        + "As long as it is red, it has trample."
   ("on resolution" marks a condition a spell or ability checks once, as it resolves.)
   Branch lines are appended after the existing lines, so the indices of the original lines
   (which saga / class / conditional-ability bookkeeping is keyed on) do not move.
   canParse(condText) says whether the condition parser understands a condition; a branch
   whose condition it cannot read is left untouched rather than made unconditional.
   Returns { text, baseLineCount, branchLines: Map(appended line → original line),
             alwaysOnLines: Set(original lines whose two branches cover every case),
             ownSlotLines: Set(appended lines whose target is not their base sentence's),
             costLabel: 'Kicked' | 'Bargained' | '<Word> cost paid' | null,
             costLabel2: the second toggle of a spell with two cast conditions, or null }. */
// A subject, then a continuous-effect verb, in the sentence's first clause — not an
// imperative ("gain control of …", "you gain 3 life").
// (A rule kept as a trait too: "Otherwise, it can't attack or block." — Bonds of Faith.)
// ("phases out" too: it is done once the spell resolves, but its toggle decides whether, as
// for a continuous effect — "If this spell was kicked, each creature target player controls
// phases out instead", Galadriel's Dismissal.)
const _BRANCH_CONTINUOUS_VERB_RE = /^[^,]+?\s(?:gets?|gains?|ha(?:s|ve)|becomes?|loses?|can't (?:attack|block|be blocked|be the targets?)|(?:doesn't|don't) untap|phases? out|(?:is|are) (?:goaded|suspected))\b/i;
const _BRANCH_PRONOUN_RE = /^(?:it|that (?:creature|permanent)|those (?:creatures|permanents)|they)\b/i;
// "If it's a Vehicle, it becomes …", "As long as it's red, it has …", "If it doesn't have
// rampage, that creature gains …": [1] If / As long as, [2] the condition, [3] the effect.
const _BRANCH_RIDER_RE = /^(If|As long as)\s+(it(?:'s|\s+is|\s+isn't|\s+doesn't have|\s+has)\s+[^,]+),\s+(.+)$/i;
// The rider's condition in the words the condition parser reads.
function _branchRiderCondition(cond) {
  cond = cond.replace(/^it's\b/i, 'it is');
  const negated = cond.match(/^it (?:is not|isn't)\s+(.+)$/i);
  if (negated) return `it is not true that it is ${negated[1]}`;
  const lacks = cond.match(/^it doesn't have\s+(.+)$/i);
  return lacks ? `it is not true that it has ${lacks[1]}` : cond;
}
// Things true of how a spell was cast that the board cannot show, each read from the spell's
// one toggle: [condition regex, label for the toggle]. $1 / $2 are filled from the match.
const _BRANCH_CAST_CONDITIONS = [
  [/^this spell was (kicked|bargained)$/i, '$1'],
  [/^this spell's (\w+) cost was paid$/i, '$1 cost paid'],
  [/^((?:\{[WUBRGCS]\})+) was spent to cast this spell$/i, '$1 spent'],
  [/^at least (\w+) (\w+) mana was spent to cast this spell$/i, '$1 $2 mana spent'],
  [/^mana from an? (\w+) was spent to cast this spell$/i, '$1 mana spent'],
  [/^(\w+) or more mana was spent to cast that spell$/i, '$1 or more mana spent'],
  [/^you cast this spell during your main phase$/i, 'Cast in your main phase'],
  [/^evidence was collected$/i, 'Evidence collected'],
  // A vote on a spell (Bite of the Black Rose). The other branch reads "… gets more votes or
  // the vote is tied", which this does not match, so the spell still has a single toggle.
  [/^(\w+) gets more votes$/i, '$1 gets more votes'],
];
// The toggle label for a cast condition ("{B} was spent to cast this spell" → "{B} spent"), or null.
function _branchCastLabel(condText) {
  for (const [re, label] of _BRANCH_CAST_CONDITIONS) {
    const c = condText.match(re);
    if (!c) continue;
    const text = label.replace('$1', c[1] || '').replace('$2', c[2] || '');
    return /^\{/.test(text) ? text : text.charAt(0).toUpperCase() + text.slice(1).toLowerCase();
  }
  return null;
}
// "If <cast condition>, <body>" → { label, body }, or null.
function _branchCastCondition(sentence) {
  // An ability word in front ("Adamant — If at least three green mana was spent …") is flavour.
  const m = sentence.match(/^(?:[A-Z][\w']*(?: [\w']+)* — )?If ([^,]+),\s+(.+?)\.?$/i);
  const label = m && _branchCastLabel(m[1]);
  return label ? { label, body: m[2] } : null;
}
// Every cast-condition clause of a sentence, as [{ label, body }]: the leading form above, or
// the condition after each clause — "Creatures your opponents control lose flying until end of
// turn if {G} was spent to cast this spell, and creatures you control gain flying until end of
// turn if {U} was spent to cast this spell." (Invert the Skies) is two. [] when there is none
// or any clause has no cast condition.
function _branchCastClauses(sentence) {
  const lead = _branchCastCondition(sentence);
  if (lead) return [lead];
  const clauses = [];
  for (const part of sentence.replace(/\.$/, '').split(/,\s+and\s+/)) {
    const m = part.match(/^(.+?)\s+if\s+([^,]+)$/i);
    const label = m && _branchCastLabel(m[2]);
    if (!label) return [];
    clauses.push({ label, body: m[1].charAt(0).toUpperCase() + m[1].slice(1), trailing: true });
  }
  return clauses;
}
const _BRANCH_LEAD_COND_RE = /^(?:As long as|If)\s+([^,]+),\s+(.+)$/i;
function _branchIsContinuous(body) {
  body = body.replace(/^until end of turn,\s+/i, '')
    // (The commas of a target list — "up to one target artifact, creature, or planeswalker an
    // opponent controls has …", Azure Beastbinder — do not end the first clause.)
    .replace(/\btarget (?:[\w-]+, )+(?:or |and )?[\w-]+/i, (list) => list.replace(/,/g, ''))
    // (Nor is a counter in the subject's own words one that is put on: "target attacking creature with a +1/+1 counter on it gains first
    // strike" — Urdnan, Dromoka Warrior.)
    .replace(/\bwith(?:out)? (?:an?|one or more|two or more|\w+ or more) (?:[\w+/-]+ )?counters? on (?:it|them)\b/gi, '');
  // ("If the gift was promised, all permanents you control phase out, and until your next turn,
  // your life total can't change …" — Perch Protection: the life clause comes after.)
  if (/^[^,]+?\sphases? out\b/i.test(body) && !/^you\b/i.test(body)) return true;
  if (/^the ring tempts you\b/i.test(body)) return true;
  return _BRANCH_CONTINUOUS_VERB_RE.test(body) && !/^you\b/i.test(body) && !/\blife\b|\bcounters?\b/i.test(body);
}
// The optional action a toggle is named after — "You may gain control of target permanent until
// end of turn." (Dominus of Fealty), "You may have target creature get +2/+0 …" — is itself a
// continuous effect, so it waits for the toggle too. Not counters or life, which are put on by
// hand. (_addAbilityPseudo has already written some offers as plain sentences: "This card
// becomes a legendary Equipment …" — The Irencrag.)
function _branchOfferIsContinuous(sentence) {
  const offer = sentence.replace(/^(?:(?:then|until end of turn,)\s+)?you may\s+/i, '');
  if (/\blife\b|\bcounters?\b/i.test(offer)) return false;
  if (offer === sentence) return _branchIsContinuous(offer);
  return /^(?:have\s+[^,.]*?\s)?(?:gain control of|exchange control of)\b/i.test(offer) ||
    /^have\s+[^,]+?\s(?:get|gain|become|lose|have)\b/i.test(offer) ||
    /^(?:goad|suspect|switch)\b/i.test(offer);
}
// "You may have target creature get +4/+0" / "have it become a 0/0 Elemental creature" with the
// permanent as the subject, as the effect parsers expect it: "Target creature gets +4/+0".
function _branchOfferBody(sentence) {
  return sentence.replace(/^(?:(?:then|until end of turn,)\s+)?you may\s+/i, '').replace(/\.$/, '')
    .replace(/^have\s+(.+?)\s+(get|gain|become|lose|have)\b/i, (all, subject, verb) => {
      // (A player, or a "…'s base power" phrase, is not the permanent that changes.)
      if (/'s base (?:power|toughness)\b|^the base (?:power|toughness)\b|^(?:that|target|an|each|the) (?:player|opponent)\b/i.test(subject)) return all;
      const singular = /^(?:it|this|that|another target|target|enchanted|equipped)\b/i.test(subject);
      return `${subject} ${!singular ? verb : verb.toLowerCase() === 'have' ? 'has' : verb + 's'}`;
    });
}
// The permanents a spell's "it" / "that creature" / "those creatures" / "they" stands for:
// the subject (or target) of the nearest earlier sentence on the line. null when there is
// none, or when the pronoun is something the spell just made.
function _branchAntecedent(sentences, i) {
  for (let j = i - 1; j >= 0; j--) {
    const s = sentences[j].replace(/^(?:(?:if|as long as) [^,]+|otherwise|until end of turn),\s+/i, '');
    if (_THEY_NEW_OBJECT_RE.test(s)) return null;
    let subj = s.match(/^(.+?)\s+(?:each\s+)?(?:gets?|gains?|ha(?:s|ve)|becomes?|loses?|can't|doesn't|don't)\b/i);
    // "Untap target creature and gain control of it" (Flash Conscription): an instruction, whose
    // target is read below.
    if (subj && /\band$/i.test(subj[1])) subj = null;
    if (subj && !_BRANCH_PRONOUN_RE.test(subj[1])) {
      return /\btarget\b|\b(?:creature|permanent|artifact|land|enchantment|planeswalker)s?\b/i.test(subj[1]) && !/^you\b/i.test(subj[1])
        ? subj[1] : null;
    }
    if (subj) continue;
    // (A list of kinds: "target artifact, creature, or land you control" — Tawnos's Tinkering.)
    const tgt = s.match(/\b((?:another )?target [a-z\s-]*?(?:creature|permanent|artifact|land|enchantment|planeswalker)s?(?:,? (?:or |and\/or )?(?:creature|permanent|artifact|land|enchantment|planeswalker)s?(?=[\s.,]|$))*(?: (?:you control|an opponent controls|you don't control))?)(?=[\s.,]|$)/i);
    if (tgt) return tgt[1];
  }
  return null;
}
// The antecedent of a rider's "it" when the sentence before put a card onto the battlefield
// ("Return target artifact card from your graveyard to the battlefield. If it's a Vehicle,
// it …" — Tune Up): that card, picked out on the board by its type.
function _branchMovedCardAntecedent(sentences, i) {
  const s = sentences[i - 1] || '';
  if (/\bcreates?\b|\btokens?\b/i.test(s) || !/\b(?:on)?to the battlefield\b/i.test(s)) return null;
  const card = s.match(/\b(?:target|an?|that) (?:[\w'-]+ ){0,2}?((?:(?:artifact|enchantment|land|basic) )?(?:creature|permanent|artifact|land|enchantment|planeswalker)) card\b/i);
  return card ? 'target ' + card[1].toLowerCase() + (_enteredUnderYourControl(s) ? ' you control' : '') : null;
}
// The antecedent of a spell's "it" / "that creature" / "those permanents" when it is something
// the spell itself put onto the battlefield, picked out on the board by what it is:
//   the card of the sentence before (above);
//   "Return up to X target artifact and/or non-Aura enchantment cards … to the battlefield."
//     (Dance of the Manse) → "up to X target artifacts and/or non-Aura enchantments";
//   "Create a 7/1 red Elemental creature token …" (Elemental Appeal) → "target Elemental token".
function _branchNewObjectAntecedent(sentences, i, pronoun) {
  const plural = /^(?:those|they|any number)\b/i.test(pronoun);
  if (!plural) {
    const card = _branchMovedCardAntecedent(sentences, i);
    if (card) return card;
    for (let j = i - 1; j >= 0; j--) {
      const token = sentences[j].match(/^Create an? (?:[\w\/-]+ )*?((?:[A-Z][\w'-]* )+)(?:artifact |enchantment )*creature token\b/);
      if (token) return 'target ' + token[1].trim() + ' token';
    }
    return null;
  }
  const s = sentences[i - 1] || '';
  if (/\bcreates?\b|\btokens?\b/i.test(s) || !/\b(?:on)?to the battlefield\b/i.test(s)) return null;
  const cards = s.match(/\b((?:up to \w+ |any number of )?target) ((?:[\w'-]+ (?:and\/or |or )?)*?(?:creature|permanent|artifact|land|enchantment|planeswalker)) cards\b/i);
  return cards
    ? cards[1].toLowerCase() + ' ' + cards[2].replace(/\b(creature|permanent|artifact|land|enchantment|planeswalker)\b/gi, '$1s')
    : null;
}
function _branchResolveSubject(body, sentences, i, isSpell) {
  // "Choose target creature you control and target creature you don't control. … the creature
  // you control gets +1/+1" (Tail Swipe): "the" picks out one of the targets just chosen.
  const the = isSpell && body.match(/^the ((?:creature|permanent) you (?:control|don't control))\b/i);
  if (the) {
    const chosen = sentences.slice(0, i).some(x => x.toLowerCase().includes('target ' + the[1].toLowerCase()));
    return chosen ? 'target ' + the[1] + body.slice(the[0].length) : null;
  }
  const m = body.match(_BRANCH_PRONOUN_RE);
  if (!m || !isSpell) return body;
  const ante = _branchAntecedent(sentences, i);
  return ante ? ante + body.slice(m[0].length) : null;
}
// A spell's sentence whose subject is "the creature you control" / "the creature you don't control" (after an ability word, a leading "If …,"
// or "Until end of turn,"), when an earlier sentence named "target creature you control": that target ("Target creature you control fights
// target creature you don't control. / Ferocious — The creature you control gets +2/+2 …" — Savage Punch). Read as a group, it was every
// creature. Each "the" keeps its capital.
function _resolveTheChosenTarget(text) {
  if (!/\bthe (?:creature|permanent) you (?:control|don't control)\b/i.test(text)) return text;
  return text.replace(/(^|[.!]\s+|\n)((?:[A-Z][\w']*(?: [\w']+)* \u2014 )?(?:if [^,.\n]+,\s*)?(?:until end of turn,\s*)?)(the) ((?:creature|permanent) you (?:control|don't control))\b(?=\s+(?:gets?|gains?|has|have|loses?|becomes?|is|can't)\b)/gi,
    (all, pre, lead, the, phrase, off) => {
      const named = new RegExp('\\btarget ' + phrase + '\\b', 'i').test(text.slice(0, off));
      return named ? pre + lead + (the[0] === 'T' ? 'Target ' : 'target ') + phrase : all;
    });
}
// How many toggles one spell or fired ability may carry (slot 1 is "additionalCostPaid", slot n
// is "additionalCostPaid<n>"). A card with more askable conditions than this keeps the rest as text.
const MAX_BRANCH_TOGGLES = 6;
/* A spell's line that replaces the line before it ("Target creature gets -1/-1 until end of turn. / Morbid — That creature gets -13/-13 until
   end of turn instead if a creature died this turn." — Tragic Slip; "Landfall — If you had a land enter …, that creature gets +4/+4 until end of
   turn instead." — Groundswell) goes after the sentence it replaces, as "If …, … instead.", where the two are read as one or the other. Its
   own line stays, with what is left of it. Returns whether any did. */
function _joinInsteadLines(lines) {
  let joined = false;
  for (let li = 1; li < lines.length; li++) {
    const own = lines[li].trim().replace(/^[A-Z][\w']*(?: [\w']+)* \u2014 /, ''), end = own.search(/\.(?:\s|$)/);
    const s = end < 0 ? own : own.slice(0, end), to = lines.slice(0, li).map(l => !!l.trim()).lastIndexOf(true);
    if (to < 0 || !/\binstead\b/i.test(s) || /"|^[\u2022+]/.test(own) || _isTriggeredSentence(lines[to].trim())) continue;
    const trail = s.match(/^(.+?\binstead) if (.+)$/i), lead = !trail && s.match(/^If ([^,]+), (.+)$/i);
    // ("… instead you and each permanent you control gain protection …" - Faith's Shield: what you have is no permanent's.)
    const cond = trail ? trail[2] : lead && lead[1], body = (trail ? trail[1] : lead && lead[2] || '').replace(/^(instead )?you and (each [^.,]+?) gain /i, '$1$2 gains ');
    const before = lines[to].trim().split(/(?<=\.)\s+/).pop();
    if (!cond || /\bwould\b/i.test(cond) || /"/.test(lines[to]) || !_branchIsContinuous(before) ||
      !_branchIsContinuous(body.replace(/^instead\s+|\s+instead$/i, ''))) continue;
    lines[to] = `${lines[to].trim()} If ${cond}, ${body.charAt(0).toLowerCase() + body.slice(1)}.`;
    lines[li] = end < 0 ? '' : own.slice(end + 1).trim();
    joined = true;
  }
  return joined;
}
function _splitConditionalBranches(text, isSpell, canParse) {
  const lines = text.split('\n');
  const joined = isSpell && _joinInsteadLines(lines);
  const origLines = lines.slice();
  const out = { text, baseLineCount: lines.length, branchLines: new Map(), alwaysOnLines: new Set(), ownSlotLines: new Set(),
                costLabel: null, costLabel2: null, costLabels: [] };
  if (joined) text = out.text = lines.join('\n');
  if (!joined && !/\botherwise,|\bif (?:x|\d+) is \d+ or\b|\bif this spell(?:'s \w+ cost)? was\b|\bto cast (?:this|that) spell[,.]|\bif you cast this spell during\b|\bif evidence was collected\b|\bgets more votes,|\b(?:if|as long as) it(?:'s| is| isn't| doesn't have| has)\b|\.[ ]+[^.\n]*\bif\b|\n(?:[A-Z][\w']*(?: [\w']+)* — )?if\b|\bwhen you do,|\.[ ]+(?:then |until end of turn, )?you may\b|,[ ]+then you may have\b|\binstead as long as\b/i.test(text)) return out;
  // A spell has at most two toggles (Cankerous Thirst's {B} and {G}): with more cast conditions
  // than that, its branches are left where they are.
  const castLabels = new Set();
  for (const sentence of text.split(/\n|(?<=\.)\s+/)) {
    for (const c of _branchCastClauses(sentence.trim())) castLabels.add(c.label);
  }
  // Toggles are numbered in the order their branches are moved, so a condition whose effect is
  // not a continuous one (Torrent of Souls' {B}: return a card) gets no toggle.
  const usedLabels = [];
  const costToken = (label, paid) => {
    if (!usedLabels.includes(label)) usedLabels.push(label);
    const slot = usedLabels.indexOf(label) + 1;
    return `[additional cost ${slot > 1 ? slot + ' ' : ''}${paid ? '' : 'not '}paid]`;
  };
  // A condition the board cannot show and the condition parser cannot read ("a creature died
  // this turn", "the gift was promised", "you win" a clash, "you do" what a "you may" offered)
  // is asked of the player: it becomes one of the spell's or fired ability's two toggles, with
  // the condition as its label. Like every toggle it starts at No. Null when both toggles are
  // taken by other conditions.
  const cap1 = (t) => t.charAt(0).toUpperCase() + t.slice(1);
  const askLabel = (cond, sentences, condIndex) => {
    let label = cond.trim().replace(/\x05\d+\x05/g, '').replace(/\s+/g, ' ');
    if (/^you do$/i.test(label)) {
      // "You may sacrifice a Food. If you do, …" → "Sacrifice a Food". Never assumed: every
      // "if you do" is asked (Conor, 2026-10-11).
      // ("Sacrifice a creature. When you do, …" — Tip the Scales — has no "may": the sentence itself.)
      const before = condIndex > 0 ? unmask(sentences[condIndex - 1]).trim() : '';
      const offer = before.match(/\b(?:you )?may ([^.]+?)\.?$/i);
      if (offer) label = offer[1];
      else if (before && !/^(?:if|when|otherwise)\b/i.test(before)) label = before.replace(/\.$/, '');
    }
    if (!label || /^able$/i.test(label)) return null;
    label = cap1(label.length > 60 ? label.slice(0, 57).trimEnd() + '…' : label);
    if (new Set([...castLabels, ...usedLabels, label]).size > MAX_BRANCH_TOGGLES) return null;
    return label;
  };
  const added = [];
  // Quoted abilities are held out of a line while it is read, so a comma or full stop inside
  // one is not taken for the line's own.
  let unmask = (t) => t;
  const add = (lineText, li) => { out.branchLines.set(lines.length + added.length, li); added.push(unmask(lineText)); };
  for (let li = 0; li < lines.length; li++) {
    const line = lines[li];
    if (_isTriggeredSentence(line.trim()) || /^[^.]*:\s/.test(line)) continue;
    // A line that grants a quoted ability is read only for cast-condition branches ('If {W} was
    // spent to cast this spell, the creature gains "…" until end of turn', Flash Conscription).
    const quoted = line.includes('"');
    const quotes = [];
    unmask = (t) => t.replace(/\x05(\d+)\x05/g, (_, n) => quotes[n]);
    const sentences = line.trim().replace(/"[^"]*"/g, (q) => `\x05${quotes.push(q) - 1}\x05`)
      // "Put a +1/+1 counter on this creature, then you may have this creature become a copy …"
      // (Spirit of Resilience): the offer is a sentence of its own.
      .replace(/,\s+then (you may have\s)/gi, (m, offer) => isSpell ? '. Then ' + offer : m)
      .split(/(?<=\.)\s+/)
      // "When you do, …" after a "you may" asks the same question as "If you do, …". (Not "When you
      // do, if …": that condition is the parser's — Earthbender Ascension.)
      .map(x => x.replace(/^When you do,(?!\s*if\b)/i, 'If you do,'))
      // "If X is three or more, …" (Obsessive Pursuit) reads as "If X is 3 or more, …".
      .map(x => x.replace(/^(If (?:X|\d+) is )(one|two|three|four|five|six|seven|eight|nine|ten)(?= or (?:more|greater|less|fewer)\b)/i,
        (_, head, word) => head + ({ one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10 })[word.toLowerCase()]));
    // (… or for the "If you do, …" that follows an offer: 'You may have this card gain "…" until
    // end of combat. If you do, …' — Johan.)
    const offerThenDo = (k) => /^If you do,/i.test(sentences[k] || '') && !sentences[k].includes('\x05');
    if (quoted && !sentences.some((x, k) => _branchCastClauses(x).length || offerThenDo(k))) continue;
    const moved = new Set();
    for (let i = 0; i < sentences.length; i++) {
      const prev = i > 0 ? sentences[i - 1] : '';
      const other = !quoted && i > 0 && sentences[i].match(/^Otherwise,\s+(.+)$/i);
      if (other && !moved.has(i - 1)) {
        const lead = prev.match(_BRANCH_LEAD_COND_RE);
        const trail = lead ? null : prev.match(/^(.+?)\s+as long as\s+([^.,;]+)\.$/i);
        const cond = lead ? lead[1] : trail ? trail[2] : null;
        // "You may sacrifice a Food. If you do, target creature gets +4/+4 until end of turn.
        // Otherwise, that creature gets +2/+2 until end of turn." (Pippin's Bravery), "If that
        // card is a land card, destroy that creature. Otherwise, it gets +3/+3" (Paroxysm): which
        // of the two happens is asked with a toggle.
        if (lead && isSpell && !canParse(cond) && _branchIsContinuous(other[1])) {
          const label = askLabel(cond, sentences, i - 1);
          const otherBody = label && _branchResolveSubject(other[1], sentences, i, true);
          const leadContinuous = _branchIsContinuous(lead[2]);
          const leadBody = label && leadContinuous ? _branchResolveSubject(lead[2], sentences, i - 1, true) : null;
          if (label && otherBody && (!leadContinuous || leadBody)) {
            if (leadBody) { add(`If ${costToken(label, true)}, ${cap1(leadBody)}`, li); moved.add(i - 1); }
            add(`If ${costToken(label, false)}, ${cap1(otherBody)}`, li);
            moved.add(i);
            continue;
          }
        }
        if (!cond || !canParse(cond) || !_branchIsContinuous(other[1])) continue;
        const body = _branchResolveSubject(other[1], sentences, i, isSpell);
        if (!body) continue;
        const negated = `it is not true that ${cond}`;
        if (lead && i - 1 > 0) {
          // A conditional sentence in the middle of a line would gate the whole line.
          const leadBody = _branchResolveSubject(lead[2], sentences, i - 1, isSpell);
          if (!leadBody) continue;
          add(`If ${cond}, ${leadBody}`, li);
          moved.add(i - 1);
        } else {
          out.alwaysOnLines.add(li);
        }
        add(!isSpell && /^it\s/i.test(body) ? `As long as ${negated}, ${body}` : `If ${negated}, ${body}`, li);
        moved.add(i);
        continue;
      }
      // "… instead" replaces the sentence before it, which then applies only when the condition
      // is false. That sentence with its subject spelled out, or null when it cannot be replaced.
      const replacedPrev = () => {
        let replaced = !moved.has(i - 1) && !/^(?:if|otherwise|as long as)\b/i.test(prev) && _branchIsContinuous(prev)
          ? _branchResolveSubject(prev, sentences, i - 1, isSpell) : null;
        const durationLead = replaced && replaced.match(/^until end of turn,\s+(.+?)\.?$/i);
        if (durationLead) replaced = durationLead[1].charAt(0).toUpperCase() + durationLead[1].slice(1) + ' until end of turn.';
        return replaced;
      };
      // "… gets +2/+2 until end of turn. If it's blocking, instead put two +1/+1 counters on it."
      // (Will of the All-Hunter), "Put a +1/+1 counter on it instead if it's a Mount." (Throw
      // from the Saddle): the replacement is nothing continuous, so all that is left to say is
      // that the sentence before applies only when the condition is false. True when done.
      const insteadOfNothing = (cond) => {
        // (Not "If a creature … would die this turn, exile it instead": that replaces an event.)
        if (!isSpell || /\bwould\b/i.test(cond) || !canParse(cond)) return false;
        const replaced = replacedPrev();
        if (!replaced) return false;
        add(`If on resolution it is not true that ${cond}, ${replaced}`, li);
        moved.add(i - 1);
        moved.add(i);
        return true;
      };
      // "Enchanted creature gets -2/-0. It gets -6/-0 instead as long as its controller has seven
      // or more cards in their graveyard." (So Tiny, Mind Carver, Precipitous Drop): the sentence
      // before holds only while the condition does not, as an "Otherwise, …" pair is written.
      const trailInstead = !isSpell && !quoted && i > 0 && sentences[i].match(/^(.+?)\s+instead\s+as long as\s+([^.,;]+)\.$/i);
      if (trailInstead && canParse(trailInstead[2]) && _branchIsContinuous(trailInstead[1])) {
        const replaced = replacedPrev();
        if (replaced) {
          const lc = (x) => x.charAt(0).toLowerCase() + x.slice(1);
          add(`As long as it is not true that ${trailInstead[2]}, ${lc(replaced).replace(/\.?$/, '.')}`, li);
          add(`As long as ${trailInstead[2]}, ${lc(trailInstead[1])}.`, li);
          moved.add(i - 1);
          moved.add(i);
          continue;
        }
      }
      // "If that creature is an Ally, it also gains flying" (Yip Yip!) and, in a fired ability
      // whose "it" has been spelled out, "If target creature is equipped, target creature gains …"
      // (Éowyn, Lady of Rohan) are riders about "it".
      // (Not "Landfall — … If that land is a Swamp, those creatures get +2/+0 …": the land that entered, which no sentence before names, is
      // no "it" of the effect — Guul Draz Overseer, Chani, Guardian of Tazeem.)
      const enteredLand = /^If that land\b/i.test(sentences[i]) && !sentences.slice(0, i).some(x => /\blands?\b/i.test(x));
      const riderText = enteredLand ? '' : sentences[i].replace(/^(If|As long as)\s+(?:that (?:creature|permanent|artifact|land)|target (?:creature|permanent)|this (?:creature|permanent))\s+(is|isn't|has|doesn't have)\b/i, '$1 it $2');
      const rider = !quoted && i > 0 && riderText.match(_BRANCH_RIDER_RE);
      // Not "If it's not your turn, …" (that "it" is no object), nor a rider about a card just
      // revealed or exiled ("If it's a land card, …").
      if (rider && !/\bturn\b|\bcards?$/i.test(rider[2])) {
        const cond = _branchRiderCondition(rider[2]);
        let body = rider[3].replace(/\.$/, '').replace(/\balso\s+/i, '').replace(/\ban additional\s+/i, '').replace(/^it's\s+(?=an?\s)/i, 'it is ')
          // "instead put a +1/+1 counter on it and it gets +1/+1 …" (Regent's Authority): the
          // counter is not a continuous effect, the rest is.
          .replace(/^(instead\s+)?put [^,.]*?\bcounters? on (?:it|that creature|target creature) and\s+(?=(?:it|that creature|target creature)\s)/i, '$1');
        const instead = /^instead\s+|\s+instead$/i.test(body);
        body = body.replace(/^instead\s+|\s+instead$/i, '');
        const isAddition = /^(?:it|that \w+|target [^,]+?) is an?\s[^.]*\bin addition to its other\b/i.test(body);
        if (instead && !_branchIsContinuous(body) && insteadOfNothing(cond)) continue;
        // "{R}: This creature gets +1/+0 until end of turn. If it's an Aura, enchanted creature gets
        // +1/+0 until end of turn instead." (Everflame Eidolon, Erebos's Emissary — bestow): the
        // sentence before holds while the card is no Aura; the replacement needs no condition, as
        // "enchanted creature" is nobody until the card is attached as an Aura (and its "it" is not
        // the enchanted creature, which the condition would be read against).
        if (instead && /^it is an aura$/i.test(cond) && /^(?:enchanted|equipped) creature\s/i.test(body) && _branchIsContinuous(body) &&
            /^this (?:creature|permanent)\b/i.test(prev)) {
          const replaced = replacedPrev();
          if (!replaced) continue;
          add(`${isSpell ? 'If on resolution' : 'As long as'} it is not true that ${cond}, ${replaced}`, li);
          add(`${cap1(body)}.`, li);
          moved.add(i - 1);
          moved.add(i);
          continue;
        }
        // The condition's "it" must be what the rider changes: a pronoun, the target, or this permanent.
        // ("up to one target artifact, creature, or planeswalker an opponent controls", the "it"
        // of Azure Beastbinder's fired rider written out, is a target too.)
        if (!/^(?:it|that (?:creature|permanent)|(?:another |up to \w+ (?:other )?)?target|this)\s/i.test(body)) continue;
        if (!canParse(cond) || !(isAddition || _branchIsContinuous(body))) continue;
        const lead = isSpell ? 'If on resolution' : 'As long as';
        if (isSpell) {
          const moved_ = _BRANCH_PRONOUN_RE.test(body) ? _branchMovedCardAntecedent(sentences, i) : null;
          body = _branchResolveSubject(body, sentences, i, true) || (moved_ ? moved_ + body.replace(_BRANCH_PRONOUN_RE, '') : null);
          if (!body) continue;
        } else if (!/^it\s/i.test(body) || !/^(?:equipped|enchanted|fortified|this)\b/i.test(sentences[0])) {
          // A static rider's "it" is the permanent the line is about; "As long as …, it …" at
          // the start of a line already reads that way.
          continue;
        }
        if (instead) {
          // "… gets +2/+2 until end of turn. If it's a Human, instead it gets +3/+3 …" (Flare of
          // Faith): the sentence before then applies only when the rider does not.
          const replaced = replacedPrev();
          if (!replaced) continue;
          add(`${lead} it is not true that ${cond}, ${replaced}`, li);
          moved.add(i - 1);
        }
        add(`${lead} ${cond}, ${body}.`, li);
        moved.add(i);
        continue;
      }
      // A condition on a later sentence that is not about "it" gates that sentence only:
      // "… gets +2/+2 until end of turn. If you control four or more creatures, that creature
      // gets +4/+4 until end of turn instead." (For the Family), "It also gets +1/+0 until end
      // of turn if you control a Mouse." (Might of the Meek).
      // (A condition sentence that opens a later line of a spell — Efflorescence's "Corrupted —
      // If an opponent has three or more poison counters, that creature also gains …" — is read
      // here only when its condition has to be asked; a readable one is the line's own condition.)
      // "Return target creature to its owner's hand. You may have Shapeshifters you control
      // become copies of that creature until end of turn." (Absorb Identity), "… Then you may
      // have it become a 0/0 Elemental creature until end of turn." (Crawling Barrens): an
      // optional continuous effect after something else the spell or ability does is asked
      // with a toggle of its own. (One followed by "If you do, …" shares that sentence's toggle,
      // below. A lone "you may …" is not asked: firing the ability is the choice.)
      const mayLater = isSpell && !quoted && i > 0 && !moved.has(i) && /^(?:(?:Then|Until end of turn,)\s+)?you may\s/i.test(sentences[i]) &&
        !/^(?:If|When) you do\b/i.test(sentences[i + 1] || '') && _branchOfferIsContinuous(sentences[i]);
      if (mayLater) {
        const offered = _branchOfferBody(sentences[i]);
        // An instruction about "it" ("gain control of it") would lose its object on a line of its own.
        const body = /^(?:have\s|gain control|exchange control|goad|suspect|switch)\b/i.test(offered)
          ? (/\b(?:it|them|that (?:creature|permanent|card)|those \w+)\b/i.test(offered) ? null
            : (/^have\s/i.test(offered) ? 'You may ' : '') + offered)
          : _branchResolveSubject(offered, sentences, i, true);
        // (The parser has by now written "have the base power and toughness of X become 2/2" as
        // "have X have base power and toughness 2/2" — Sita Varma: a shorter label for that.)
        const label = body && askLabel(sentences[i].replace(/^(?:(?:Then|Until end of turn,)\s+)?you may\s+/i, '').replace(/\.$/, '')
          .replace(/^have (.+?) have base power and toughness (\d+\/\d+).*$/i, 'Base P/T $2 for $1'), sentences, i);
        if (label) {
          // "It's still a land." (Nissa of Shadowed Boughs) belongs to the sentence it follows.
          const still = /^(?:it|they)(?:'s|'re| is| are) still\b/i.test(sentences[i + 1] || '') ? ' ' + sentences[i + 1] : '';
          add(`If ${costToken(label, true)}, ${cap1(body)}.${still}`, li);
          moved.add(i);
          if (still) moved.add(i + 1);
          continue;
        }
      }
      const opensLaterLine = i === 0 && li > 0;
      const plain = isSpell && (!quoted || offerThenDo(i)) && (i > 0 || opensLaterLine) && !rider && !_branchCastClauses(sentences[i]).length && !/^If (?:X|\d+) is \d+ or\b/i.test(sentences[i]);
      // (An ability word in front — "Corrupted — If …" — is flavour.)
      const leadIf = plain && sentences[i].match(/^(?:[A-Z][\w']*(?: [\w']+)* — )?If\s+([^,]+),\s+(.+?)\.?$/);
      // Not "… gains trample if it's red, and gains vigilance if it's white." (Aurelia, Exemplar
      // of Justice): each of those conditions is on one clause.
      const trailIf = plain && !opensLaterLine && !leadIf && (sentences[i].match(/\bif\b/gi) || []).length === 1 &&
        sentences[i].match(/^(?:Then\s+)?(.+?)\s+if\s+([^.,;]+)\.$/i);
      if (leadIf || trailIf) {
        let cond = leadIf ? leadIf[1] : trailIf[2];
        // (A trailing "… if it's a Mount" is a condition about "it", like a rider's.)
        if (/^it(?:'s|\s)/i.test(cond)) cond = _branchRiderCondition(cond);
        let body = (leadIf ? leadIf[2] : trailIf[1]).replace(/\balso\s+/i, '').replace(/\ban additional\s+/i, '');
        const instead = /^instead\s+|\s+instead$/i.test(body);
        body = body.replace(/^instead\s+|\s+instead$/i, '');
        // "If you do, put a +1/+1 counter on this Vehicle and it gains menace" (Mukotai
        // Soulripper): the counter is the player's to add; the rest is what the toggle gates.
        if (/^you do$/i.test(cond.trim())) {
          body = body.replace(/^put [^,.]*?\bcounters? on [^,.]*? and\s+(?=(?:it|that|this|those|they|target|another)\b)/i, '');
        }
        if (instead && !_branchIsContinuous(body) && insteadOfNothing(cond)) continue;
        const readable = !enteredLand && canParse(cond);
        if (opensLaterLine && readable) continue;
        // What follows "If you do, …" / "When you do, …" on the line is part of the same outcome
        // ("…, put a +1/+1 counter on this card. This card gains menace …" — Mukotai Soulripper;
        // "…, target creature … gets +2/+2 …. Goad that creature." — Kitt Kanto): those sentences
        // go behind the same toggle, whether or not the first one is itself a continuous effect.
        if (/^you do$/i.test(cond.trim()) && !/^Otherwise,/i.test(sentences[i + 1] || '')) {
          const label = askLabel(cond, sentences, i);
          const gated = [];
          // The optional action itself ("You may gain control of target permanent …") happens
          // only at Yes as well (Conor, 2026-10-11). Left alone when it speaks of an "it" named
          // earlier on the line, which a line of its own would lose.
          // ("Earthbend 2. When you do, …" — Earth Rumble — offers nothing: the land, written out
          // by now as "becomes a 0/0 creature with haste that's still a land", simply changes.)
          const offer = label && i > 0 && !moved.has(i - 1) && _branchOfferIsContinuous(prev) &&
            !/\bbecomes a 0\/0 creature with haste that(?:'s| is) still a land\b/i.test(prev) &&
            !(i > 1 && /^(?:then\s+)?(?:you may\s+)?(?:have\s+)?(?:it|that|those|they)\b/i.test(prev)) ? prev : null;
          if (label) {
            // (So is a gain of control with no subject of its own: "Amass Orcs 2. When you do,
            // until end of turn, gain control of target …" — Grishnákh, Brash Instigator.)
            const own = _branchIsContinuous(body) ? _branchResolveSubject(body, sentences, i, true)
              : /^(?:until end of turn,\s+)?(?:gain|exchange) control of\b/i.test(body) ? body : null;
            if (own) gated.push([i, own]);
            for (let j = i + 1; j < sentences.length; j++) {
              const next = sentences[j].replace(/\.$/, '');
              if (/^(?:if|when|otherwise|as long as)\b/i.test(next)) break;
              const nextBody = /^(?:goad|suspect)\b/i.test(next) ? next
                : _branchIsContinuous(next) ? _branchResolveSubject(next, sentences, j, true) : null;
              if (nextBody) gated.push([j, nextBody]);
            }
          }
          if (offer) {
            // An "If you do, …" that is no continuous effect of its own ("untap this card, goad
            // it, …" — Slicer, Hired Muscle) stays on the offer's line, behind the toggle with it.
            const ownGated = gated.some(([j]) => j === i);
            const offerText = /^(?:then\s+)?you may have target\b/i.test(offer) ? _branchOfferBody(offer) + '.' : offer;
            add(`If ${costToken(label, true)}, ${cap1(offerText)}${ownGated ? '' : ' ' + cap1(body) + '.'}`, li);
            moved.add(i - 1);
            if (!ownGated) moved.add(i);
          }
          if (gated.length || offer) {
            for (const [j, text] of gated) { add(`If ${costToken(label, true)}, ${cap1(text)}.`, li); moved.add(j); }
            continue;
          }
        }
        // ("If you do, A. Otherwise, B." is one toggle for both; the Otherwise sentence pairs them.)
        const pairedWithOtherwise = /^Otherwise,/i.test(sentences[i + 1] || '');
        // "If a creature died this turn, that creature gets -13/-13 until end of turn instead."
        // (Tragic Banshee), "If the gift was promised, target creature you control gains first
        // strike" (Valley Rally), "If you win, …" after a clash: asked with a toggle.
        const asked = !readable && !pairedWithOtherwise && !/\bwould\b/i.test(cond) && _branchIsContinuous(body) ? askLabel(cond, sentences, i) : null;
        // A spell's "that creature" may be the target named on an earlier line.
        const prior = opensLaterLine ? origLines.slice(0, li).flatMap(l => l.trim().split(/(?<=\.)\s+/)) : [];
        const unresolved = body;
        body = (readable || asked) && _branchIsContinuous(body) ? _branchResolveSubject(body, prior.concat(sentences), prior.length + i, true) : null;
        // The branch shares the target slot of the line its target was named on.
        let baseLi = li;
        if (opensLaterLine && body && body !== unresolved) {
          for (let j = li - 1; j >= 0; j--) if (/\btarget\b/i.test(origLines[j])) { baseLi = j; break; }
        }
        const replaced = body && instead ? replacedPrev() : null;
        if (body && (!instead || replaced)) {
          if (replaced) {
            add(asked ? `If ${costToken(asked, false)}, ${replaced}` : `If on resolution it is not true that ${cond}, ${replaced}`, li);
            moved.add(i - 1);
          }
          add(asked ? `If ${costToken(asked, true)}, ${cap1(body)}.` : `If on resolution ${cond}, ${body}.`, baseLi);
          moved.add(i);
          continue;
        }
      }
      // "If X is 6 or more, those permanents are 4/4 creatures in addition to their other types."
      // (Dance of the Manse): X is already a number here when the spell has been given one, so
      // the condition is carried as written and read as simply true or false.
      const xCond = isSpell && !quoted && i > 0 && sentences[i].match(/^If (X|\d+) is (\d+) or (more|greater|less|fewer),\s+(.+?)\.?$/i);
      if (xCond && !/\binstead\b/i.test(xCond[4])) {
        let body = xCond[4].replace(/\balso\s+/i, '');
        const isAddition = /\s(?:is|are) [^.]*\bin addition to (?:its|their) other types\b/i.test(body);
        if (!(isAddition || _branchIsContinuous(body))) continue;
        // "those permanents" has by now been read as "any number of target permanents"; the
        // cards the sentence before returned say which permanents more exactly.
        const guessed = body.match(/^any number of target (?:permanents|creatures)\b/i);
        const pronoun = guessed || body.match(_BRANCH_PRONOUN_RE);
        const newObject = pronoun ? _branchNewObjectAntecedent(sentences, i, pronoun[0]) : null;
        body = (guessed && newObject ? null : _branchResolveSubject(body, sentences, i, true)) ||
          (newObject ? newObject + body.slice(pronoun[0].length) : null);
        if (!body) continue;
        add(`If [${xCond[1].toUpperCase()} is ${xCond[2]} or ${xCond[3].toLowerCase()}], ${body.charAt(0).toUpperCase() + body.slice(1)}.`, li);
        moved.add(i);
        continue;
      }
      const costs = castLabels.size <= MAX_BRANCH_TOGGLES ? _branchCastClauses(sentences[i]) : [];
      // Both halves of "A if {U} was spent …, and B if {R} was spent …" move, or neither.
      const costLines = [];
      for (const cost of costs) {
        let body = cost.body;
        const instead = /^instead\s+|\s+instead$/i.test(body);
        body = body.replace(/^instead\s+|\s+instead$/i, '').replace(/\balso\s+/i, '').replace(/\ban additional\s+/i, '');
        // "you may have target creature get -3/-3" (Cankerous Thirst): the creature is the subject.
        body = body.replace(/^you may have (target [^,]*?) (get|gain|become|lose|have)\b/i,
          (_, subject, verb) => `Target${subject.slice(6)} ${verb.toLowerCase() === 'have' ? 'has' : verb + 's'}`);
        if (!_branchIsContinuous(body)) { costLines.length = 0; break; }
        // A spell's "that creature" may be the target named on an earlier line (Arrester's
        // Zeal: the Addendum sentence is a line of its own).
        const prior = isSpell ? origLines.slice(0, li).flatMap(l => l.trim().split(/(?<=\.)\s+/)) : [];
        // "the creature gains …" after "Untap target creature …" (Flash Conscription) is "that creature".
        if (isSpell) body = body.replace(/^the (creature|permanent)\s+(?=(?:gets?|gains?|has|becomes?|loses?)\b)/i, 'that $1 ');
        const unresolved = body;
        const pronoun = isSpell ? body.match(_BRANCH_PRONOUN_RE) : null;
        const newObject = pronoun ? _branchNewObjectAntecedent(sentences, i, pronoun[0]) : null;
        body = _branchResolveSubject(body, prior.concat(sentences), prior.length + i, isSpell) ||
          (newObject ? newObject + body.slice(pronoun[0].length) : null);
        if (!body) { costLines.length = 0; break; }
        // The branch shares the target slot of the line its target was named on.
        let baseLi = li;
        if (body !== unresolved && !sentences.slice(0, i).some(x => /\btarget\b/i.test(x))) {
          for (let j = li - 1; j >= 0; j--) if (/\btarget\b/i.test(origLines[j])) { baseLi = j; break; }
        }
        // "… instead" replaces the sentence before it, which then applies only unpaid.
        let replaced = instead && !cost.trailing && i > 0 && !moved.has(i - 1) && !/^(?:if|otherwise|as long as)\b/i.test(prev) &&
          _branchIsContinuous(prev) ? _branchResolveSubject(prev, sentences, i - 1, isSpell) : null;
        if (replaced) {
          // "Until end of turn, X becomes …" reads the same with the duration at the end, where
          // it does not sit between the condition and the subject.
          const lead = replaced.match(/^until end of turn,\s+(.+?)\.?$/i);
          if (lead) replaced = lead[1].charAt(0).toUpperCase() + lead[1].slice(1) + ' until end of turn.';
          // "… becomes an artifact creature with base power and toughness 4/3. If evidence was
          // collected, it has base power and toughness 1/1 instead." (Behind the Mask): only
          // the numbers are replaced, the rest of the sentence still happens.
          const newPT = body.match(/\bha(?:s|ve) base power and toughness (\d+\/\d+)/i);
          const oldPT = /\bbase power and toughness \d+\/\d+/i;
          if (newPT && oldPT.test(replaced) && !/\bha(?:s|ve) base power and toughness\b/i.test(replaced)) {
            body = replaced.replace(oldPT, 'base power and toughness ' + newPT[1]).replace(/\.$/, '');
          }
          costLines.push([`If ${costToken(cost.label, false)}, ${replaced}`, li]);
          moved.add(i - 1);
        }
        // A branch that names its own target ("If {G} was spent …, you may have target creature get +3/+3"; awaken's "target land you
        // control becomes …") is a target of its own, not the sentence's before it, unless it stands instead of that one.
        const ownSlot = !instead && !replaced && body === unresolved && /\btarget\b/i.test(body);
        costLines.push([`If ${costToken(cost.label, true)}, ${body.charAt(0).toUpperCase() + body.slice(1)}.`, baseLi, ownSlot]);
      }
      for (const [lineText, baseLi, ownSlot] of costLines) {
        if (ownSlot) out.ownSlotLines.add(lines.length + added.length);
        add(lineText, baseLi);
        moved.add(i);
      }
    }
    if (moved.size) lines[li] = unmask(sentences.filter((_, i) => !moved.has(i)).join(' '));
  }
  if (usedLabels.length) [out.costLabel, out.costLabel2] = [usedLabels[0], usedLabels[1] || null];
  out.costLabels = usedLabels.slice();
  if (added.length) out.text = lines.concat(added).join('\n');
  return out;
}

function extractTargetInfo(filterText) {
  // "Target creature that dealt damage this turn" (Executioner's Swing), "… you cast this turn" (Cycle of Life): the board keeps neither, so
  // which creature it was is the player's to know.
  filterText = filterText.replace(/^((?:up to one )?target .+?) (?:that dealt (?:combat )?damage|you cast) this turn$/i, '$1');
  const raw = filterText.toLowerCase().trim();
  let needsTargetSelection = false;
  let maxTargets = 1;
  let cleaned = filterText;

  // "up to N other target [type]" — e.g. "up to one other target creature" (Abigale)
  const upToOtherTargetMatch = raw.match(/^up to (\w+)\s+other\s+target\s+/i);
  if (upToOtherTargetMatch) {
    const numWord = upToOtherTargetMatch[1].toLowerCase();
    return { cleaned: filterText.replace(/^up to \w+\s+other\s+target\s+/i, '').trim(), needsTargetSelection: true,
      maxTargets: _TARGET_NUMBER_WORDS[numWord] || parseInt(numWord) || 1 };
  }

  // "any number of [other] target [type]" (Harness by Force) and "N or M target [type]"
  // (Fancy Footwork: "one or two target creatures") — multi-target with a slot cap.
  const anyNumberTargetMatch = raw.match(/^(?:each of\s+)?(?:any number of|up to that many|(\w+) or (\w+))\s+(?:other\s+)?target\s+/i);
  if (anyNumberTargetMatch && (!anyNumberTargetMatch[2] || _TARGET_NUMBER_WORDS[anyNumberTargetMatch[2]])) {
    return { cleaned: filterText.trim().slice(anyNumberTargetMatch[0].length).trim(), needsTargetSelection: true,
      maxTargets: anyNumberTargetMatch[2] ? _TARGET_NUMBER_WORDS[anyNumberTargetMatch[2]] : _ANY_NUMBER_TARGET_SLOTS };
  }

  // "up to N target [type]" — multi-target
  const upToTargetMatch = raw.match(/^up to (\w+)\s+target\s+/i);
  if (upToTargetMatch) {
    const numWord = upToTargetMatch[1].toLowerCase();
    return { cleaned: filterText.replace(/^up to \w+\s+target\s+/i, '').trim(), needsTargetSelection: true,
      maxTargets: _TARGET_NUMBER_WORDS[numWord] || parseInt(numWord) || 1 };
  }

  // "N target [type]" — exact count multi-target (e.g. "two target creatures")
  // (also a number an X has been replaced by: "2 target creatures" — Open into Wonder)
  const nTargetMatch = raw.match(/^(\w+)\s+target\s+/i);
  const nTargetCount = nTargetMatch && (_TARGET_NUMBER_WORDS[nTargetMatch[1].toLowerCase()]
    || (/^\d+$/.test(nTargetMatch[1]) ? Math.min(Math.max(parseInt(nTargetMatch[1], 10), 1), 10) : 0));
  if (nTargetCount) return { cleaned: filterText.replace(/^\w+\s+target\s+/i, '').trim(), needsTargetSelection: true, maxTargets: nTargetCount };

  // "target [type]" or "a target [type]" or "another target [type]" — single target
  const plainTargetMatch = raw.match(/^(?:a\s+|another\s+)?target\s+(.+)/i);
  if (plainTargetMatch) return { cleaned: plainTargetMatch[1].trim(), needsTargetSelection: true, maxTargets };

  // "choose a [type] you control" / "choose [N] [type]" — choose pattern
  const chooseMatch = raw.match(/^choose\s+(?:a|an|up to (\w+))\s+(.+?)(?:\s+you (?:control|own))?$/i);
  if (chooseMatch) {
    const numWord = chooseMatch[1] && chooseMatch[1].toLowerCase();
    return { cleaned: chooseMatch[2].trim(), needsTargetSelection: true, maxTargets: numWord ? _TARGET_NUMBER_WORDS[numWord] || parseInt(numWord) || 1 : maxTargets };
  }

  return { cleaned, needsTargetSelection, maxTargets };
}
/* [END: TARGET-EXTRACT] */

// "This creature gets -2/+2 and" (Leering Gargoyle, "… loses flying"), "this creature gets +1/+1," (Possessed Barbarian, "… is black"),
// "attacking creatures with flying get -2/-2 and" (Wind Shear): a clause of the same subject was taken in with it.
function _subjectBeforeClause(text) {
  // ("This creature loses defender" before "and gains "…"", Surge Engine; "this creature has base power 4", Turtle-Duck.)
  const own = /^\s*(this [\w-]+)\s+(?:gets|gains|has|becomes|loses|is|deals)\s/i.exec(text);
  if (own) return own[1];
  const m = /^\s*([^"]+?)\s+(?<!\b(?:that|which|who|it|they|you|player|opponent)\s+)(?:gets?|gains?|has|have|becomes?|loses?|is|are|deals)\s+[^"]*(?:\s+and|,)\s*$/i.exec(text);
  return m && filterReferencesPermanents(m[1]) ? m[1] : text;
}

function buildAppliesToFromText(filterText) {
  // (The "and" of "with a power and toughness sticker on it", Lineprancers, joins no two groups.)
  filterText = _subjectBeforeClause(filterText).replace(/\bpower and toughness (?=stickers?\b)/gi, 'P/T ');
  // "Creatures opponent #2 controls" (Orzhov Advokist, as the parser writes "that player" of each one asked about).
  const _nthOpp = /^\s*(.+?)\s+opponent #(\d) controls\b/i.exec(filterText);
  if (_nthOpp) {
    const built = buildAppliesToFromText(_nthOpp[1]), inner = built.fn;
    built.fn = (st, states, ctrl, ...more) => {
      const who = (Battlefield.players || []).filter(p => p.id !== ctrl)[_nthOpp[2] - 1];
      return !!who && st.controller === who.id && (!inner || inner(st, states, ctrl, ...more));
    };
    return built;
  }
  // "Other creatures the picked permanent's controller controls" (Mark for Death, as the parser writes "that player").
  const _pickedCtrl = /^\s*(other\s+)?(.+?)\s+the picked permanent's controller controls\b/i.exec(filterText);
  if (_pickedCtrl) {
    const built = buildAppliesToFromText(_pickedCtrl[2]), inner = built.fn;
    built.fn = (st, states, ctrl, srcId, ...more) => {
      const eff = Battlefield.effects.find(e => e.sourceId === srcId && e.scope === 'targeted' && !e.selfTarget && e.targetId), pick = eff && states && states.get(eff.targetId);
      return !!pick && pick.controller === st.controller && !(_pickedCtrl[1] && _permIdOfState(states, st) === eff.targetId) && (!inner || inner(st, states, ctrl, srcId, ...more));
    };
    return built;
  }
  // "Target Aura attached to a creature" (Autumn-Tail, Crown of the Ages), "… attached to a creature or land" (Enchantment Alteration), "…
  // that's attached to a permanent" (Aura Graft): what it is attached to, read off the board.
  const _on = /\b(aura|equipment)(?:\s+that(?:['\u2019]s|\s+is))?\s+attached\s+to\s+a\s+(creature or land|creature|land|permanent)\b/i.exec(filterText);
  if (_on) {
    const built = buildAppliesToFromText(filterText.replace(_on[0], _on[1])), kinds = _on[2].toLowerCase().split(' or ').map(capitalizeFirst), inner = built.fn;
    built.fn = (st, states, ...more) => {
      if (inner && !inner(st, states, ...more)) return false;
      const host = Battlefield._attachedTargetOf(st.permId || _permIdOfState(states, st)), hostFs = host && states && states.get(host);
      return !!hostFs && (kinds[0] === 'Permanent' || kinds.some(k => (hostFs.types || []).includes(k)));
    };
    return built;
  }
  // "Auras attached to permanents you control" (Umbra Mystic): what each is attached to fits the words after it.
  const _onThose = /^\s*(?:each\s+|all\s+)?(auras?|equipment)\s+attached\s+to\s+((?:\w+\s+)?(?:creatures|permanents|lands|artifacts|planeswalkers)(?:\s+(?:you|your opponents|an opponent)\s+controls?)?)\s*$/i.exec(filterText);
  if (_onThose) {
    const built = buildAppliesToFromText(_onThose[1]), hostFits = buildAppliesToFromText(_onThose[2]).fn, inner = built.fn;
    built.fn = (st, states, ...more) => {
      if (inner && !inner(st, states, ...more)) return false;
      const host = Battlefield._attachedTargetOf(st.permId || _permIdOfState(states, st)), hostFs = host && states && states.get(host);
      return !!hostFs && (!hostFits || hostFits(hostFs, states, ...more));
    };
    return built;
  }
  // "You and permanents you control gain hexproof" (Veil of Summer, Heroic Intervention-style):
  // the player half is not a layer effect, so only the permanent half is filtered on.
  filterText = filterText.replace(/^\s*you\s+and\s+(?=\S)/i, '');
  // A clause before the target is not part of it: "If you win, target creature" (Springjack
  // Knight), "Until your next upkeep, target noncreature artifact" (Xenic Poltergeist), "For as
  // long as this artifact remains tapped, another target permanent" (Immovable Rod),
  // "Investigate, then target creature" (Confront the Unknown). Read as a list, it matched nothing.
  filterText = filterText.replace(/^\s*(?:(?:if|until|for(?: as long as)?|as long as|when|otherwise)\b[^,]*,\s*(?:then\s+)?|\w+,\s*then\s+)(?=(?:another\s+|up to \w+\s+(?:other\s+)?)?target\s)/i, '');
  // Extract target/choose metadata first
  const _tinfo = extractTargetInfo(filterText);
  // A target phrase ends where its verb begins: "target creature gets +2/+2, gains flying, and"
  // (Jump Scare's later clauses) is still just "creature".
  if (_tinfo.needsTargetSelection) {
    // ("Target creature can't block this turn and becomes a Coward …" — Coward — likewise.)
    _tinfo.cleaned = _tinfo.cleaned.replace(/\s+(?:gets?|gains?|has|have|becomes?|loses?|can(?:'t|not)?)\s.*$/i, '').trim() || _tinfo.cleaned;
  }
  // "Target creature that player controls" (Kitt Kanto, Mayhem Diva: the player whose turn it
  // is): which player is not known here, so any player's creature is offered.
  if (_tinfo.needsTargetSelection) _tinfo.cleaned = _tinfo.cleaned.replace(/\s+that player controls(?=\s|$)/i, '').trim() || _tinfo.cleaned;
  // "Target non-Wall creature the active player has controlled continuously since the beginning
  // of the turn" (Norritt, Nettling Imp; "has" has cut the phrase by now): likewise, and how long
  // is not kept. (Unread, the words left no filter: every permanent was offered, the card itself
  // too.)
  if (_tinfo.needsTargetSelection) _tinfo.cleaned = _tinfo.cleaned.replace(/\s+the active player\b.*$/i, '').trim() || _tinfo.cleaned;
  // "Target nonland permanent controlled by a player who was dealt combat damage by three or more
  // Pirates this turn" (Admiral Beckett Brass): the board keeps no damage, so any player's (the
  // unread words left nothing to pick).
  if (_tinfo.needsTargetSelection) _tinfo.cleaned = _tinfo.cleaned.replace(/\s+controlled by an? (?:player|opponent) who\b.*$/i, '').trim() || _tinfo.cleaned;
  // "Target creature you control other than this creature" (Hisoka's Guard): the source is kept
  // out as for "another" (_addAbilityPseudo reads "other"); "other than enchanted creature" (Due
  // Diligence): the creature its source is attached to, likewise (_excludeAttachedTo).
  if (_tinfo.needsTargetSelection) _tinfo.cleaned = _tinfo.cleaned.replace(/\s+other than (?:this [\w-]+|(?:enchanted|equipped) (?:creature|permanent))$/i, '').trim() || _tinfo.cleaned;
  // "Target creature defending player controls" (Spring Splasher, Warkite Marauder, Yare): see
  // _defendingPlayerIds.
  // (Also once "target" is cut off: "gain control of target land defending player controls" —
  // Orcish Squatters — is read from the words after it.)
  const _defending = /\s+defending player controls(?=\s|$)/i.test(_tinfo.cleaned);
  if (_defending) _tinfo.cleaned = _tinfo.cleaned.replace(/\s+defending player controls(?=\s|$)/i, '').trim();
  // "Target creature you don't control" (Gnawing Vermin). Only for a target: "gain control of a
  // land you don't control" (Herald of Leshrac's upkeep cost) must not become a filter.
  const _notYours = _tinfo.needsTargetSelection && /\s+you (?:don't|do not) control(?=\s|$)/i.test(_tinfo.cleaned);
  if (_notYours) _tinfo.cleaned = _tinfo.cleaned.replace(/\s+you (?:don't|do not) control(?=\s|$)/gi, '').trim();
  // A target in combat with the source: "… blocked by this creature" (Whip Vine), "… blocking or
  // [being] blocked by this creature / it" (Sentinel, Sworn Defender, Steadfast Armasaur), "…
  // blocking this creature / it / equipped creature / a creature you control" (Master of Arms,
  // Plasma Caster), "… [that] it's blocking" (Goblin Snowman). Read by _targetInCombatWith from
  // the source's own place in combat (the picker passes the source). Words after the relation
  // are not the target's ("… minus 1 until end of turn" — Sworn Defender). (Unread, they offered
  // every creature or none.)
  let _combatKind = null, _combatWords = '';
  if (_tinfo.needsTargetSelection) {
    for (const [re, kind] of [
      [/\s+(blocking or (?:being )?blocked by (?:this [\w-]+|it))\b.*$/i, 'either'],
      [/\s+((?:that's |that is )?blocking equipped creature)\b.*$/i, 'blockingAttached'],
      [/\s+((?:that's |that is )?blocking a creature you control)\b.*$/i, 'blockingYours'],
      [/\s+((?:that's |that is )?blocking (?:this [\w-]+|it))\b.*$/i, 'blocking'],
      [/\s+((?:that )?it(?:'s| is) blocking)\b.*$/i, 'blockedBy'],
      [/\s+(blocked by this [\w-]+)\b.*$/i, 'blockedBy'],
    ]) {
      const m = _tinfo.cleaned.match(re);
      if (!m) continue;
      _combatKind = kind; _combatWords = m[1].toLowerCase();
      _tinfo.cleaned = _tinfo.cleaned.slice(0, m.index).trim();
      break;
    }
  } else {
    // A group in combat with the source: "each creature blocking it" (Plague Wight), "each creature without flanking blocking this
    // creature" (Knight of Valor), "each creature blocking or blocked by this creature" (Spitting Slug), "… blocking equipped creature".
    const m = _tinfo.cleaned.match(/\s+(blocking (or blocked by )?(?:this [\w-]+|it|((?:equipped|enchanted) creature)))$/i);
    if (m) {
      _combatKind = m[2] ? 'either' : m[3] ? 'blockingAttached' : 'blocking'; _combatWords = m[1].toLowerCase();
      _tinfo.cleaned = _tinfo.cleaned.slice(0, m.index).trim();
    }
  }
  // "… creature you control [that's] attacking alone" (exalted; Crowd of True Believers): the only creature attacking (CR 506.5), on the
  // board a fired ability was fired on.
  // "… attacking a player alone" (Yuriko, Blade of the Mighty): the only one attacking that player, whoever attacks another.
  const _alone = _tinfo.cleaned.match(/\s+(?:that's |that is )?attacking (a player )?alone$/i);
  if (_alone) _tinfo.cleaned = _tinfo.cleaned.slice(0, _alone.index).trim();
  // "Each creature you control but don't own" (Don Andres, the Renegade): yours by a control
  // effect, added by another player.
  const _notOwned = /\s+but (?:don't|do not) own(?=[\s,]|$)/i.test(_tinfo.cleaned);
  if (_notOwned) _tinfo.cleaned = _tinfo.cleaned.replace(/\s+but (?:don't|do not) own(?=[\s,]|$)/gi, '').trim();
  // "Each creature you control named Pack Mastiff", "target token you control not named Dutiful
  // Replicator": a test of the name (CR 201.4), the rest read as usual.
  const _namedM = _tinfo.cleaned.match(/\s+(not\s+)?named\s+(?!the chosen\b)(.+)$/i);
  if (_namedM) _tinfo.cleaned = _tinfo.cleaned.slice(0, _namedM.index).trim();
  const _result = _buildAppliesToFromTextInner(_tinfo.cleaned.replace(/\s+the active player controls\b/i, ''));
  // Narrows the result's fn by one more test, asked first.
  const gate = (test) => {
    const innerFn = _result.fn;
    _result.fn = (p, allStates, effectCtrl, sourceId) => test(p, allStates, effectCtrl, sourceId) && innerFn(p, allStates, effectCtrl, sourceId);
    if (innerFn._byPT) _result.fn._byPT = true;
    if (innerFn._liveGroup) _result.fn._liveGroup = innerFn._liveGroup;
    if (innerFn._shareWith) _result.fn._shareWith = innerFn._shareWith;   // (who it shares a type or color with: engine-deps.js)
  };
  if (_namedM && _result.fn && !_result.isSelf) {
    const want = _namedM[2].trim().toLowerCase().replace(/’/g, "'");
    gate(p => _stateHasName(p, want) !== !!_namedM[1]);
  }
  if (_notOwned && _result.fn && !_result.isSelf) gate((p, allStates, effectCtrl) => (p.owner || 'player_0') !== (effectCtrl || p.controller));
  if (_defending && _result.fn && !_result.isSelf) {
    gate((p, allStates, effectCtrl, sourceId) => !effectCtrl || _defendingPlayerIds(allStates, effectCtrl, sourceId).has(p.controller));
  }
  if (_notYours && _result.fn && !_result.isSelf) gate((p, allStates, effectCtrl) => p.controller !== (effectCtrl || p.controller));
  if (_alone && _result.fn && !_result.isSelf) {
    const attacking = (st) => ((st && st.traits) || []).includes('Attacking');
    gate((p, allStates, effectCtrl, sourceId) => {
      const src = sourceId ? Battlefield.getPermById(sourceId) : null;
      const board = (src && src._firedAtStates) || allStates;
      return attacking(p) && !!board
        && [...board.values()].filter(st => attacking(st) && (!_alone[1] || _attackedPlayerId(st) === _attackedPlayerId(p))).length === 1;
    });
    if (_result.desc) _result.desc += ` attacking ${_alone[1] ? 'a player ' : ''}alone`;
  }
  if (_combatKind && _result.fn && !_result.isSelf) {
    gate((p, allStates, effectCtrl, sourceId) => _targetInCombatWith(p, _combatKind, sourceId, allStates, effectCtrl));
    _result.combatKind = _combatKind;
    if (_result.desc) _result.desc += ' ' + _combatWords;
  }
  // Attach targeting metadata to the result
  if (_tinfo.needsTargetSelection) {
    _result.needsTargetSelection = true;
    _result.maxTargets = _tinfo.maxTargets;
    // "target creature" is a targeted effect, similar to "enchanted creature"
    _result.isTargeted = true;
    // Mark as spell-target (not aura/equipment) so parsers can set targetRestriction
    _result.isSpellTarget = true;
  }
  // Multiplayer: wrap "you control" filter with controller check.
  // The inner function already handles "opponents control" directly.
  // For "you control", wrap the type filter so it only matches permanents
  // controlled by the effect's source controller (passed as 3rd arg by engine.js).
  const rawLower = filterText.toLowerCase();
  // ("Target creature you control" is wrapped too: its fn is the target restriction, asked of
  // each candidate by the target pickers and of the fire-time snapshot by the engine.)
  // (Not "blocking a creature you control": the creature it blocks is yours, not the target.)
  // (Not "enchanted by an Aura you control": the Aura is yours, not the creature — Eriette.)
  const _yours = rawLower.replace(/\benchanted by (?:(?:an|one or more) )?auras? you control\b/g, 'enchanted').replace(/ you own but don't control\b/, '');
  if (!_result.isOpponentsControl && !_result.isSelf && !_result.combatKind && /\byou (?:control|own)\b/.test(_yours) && _result.fn) {
    // (What you own is yours whoever controls it, CR 108.3: "Gain control of all permanents you own", Brand; "Commander creatures you own".)
    const own = /\byou own\b/.test(_yours), control = !own || /\byou (?:own and )?control\b/.test(_yours);
    gate((p, allStates, effectCtrl) => !effectCtrl || ((!own || (p.owner || p.controller) === effectCtrl) && (!control || p.controller === effectCtrl)));
    if (!_result.isTargeted) _result.isYouControl = true;
  }
  // Multiplayer: "[type] target player controls" scopes to permanents controlled by a
  // user-chosen player. The engine passes the chosen player as the 3rd arg (effectCtrl)
  // via the _targetPlayerScoped override, so reuse the same controller-check wrapper.
  if (!_result.isOpponentsControl && !_result.isSelf && !_result.isTargeted &&
      /\btarget player controls?\b/.test(rawLower) && _result.fn) {
    gate((p, allStates, effectCtrl) => !(effectCtrl && p.controller !== effectCtrl));
    _result.isTargetPlayerControl = true;
  }
  // "Creatures the active player controls attack this turn if able" (Siren's Call): the player whose turn it was as the spell or ability was
  // cast or fired, kept on it (_chosenPlayerAtFire) and passed as the chosen player is.
  if (!_result.isSelf && !_result.isTargeted && /\bthe active player controls\b/.test(rawLower) && _result.fn) {
    gate((p, allStates, effectCtrl) => !!effectCtrl && p.controller === effectCtrl);
    _result.isChosenPlayer = true;
  }
  return _result;
}

/* A subject that compares with its source: "Creatures with power less than this creature's power"
   (Wandering Wolf, Aura Gnarlid), "Creatures your opponents control with power less than Baeloth
   Barrityl's power" (the name already read as "this card"), "Creatures with power greater than the
   number of cards in your hand" (Ensnaring Bridge), "… less than the number of Islands you control"
   (Kraken of the Straits), and a subject compared with itself: "Each creature with toughness
   greater than its power" (Immobilizer Eldrazi). The source is read as it is now, from the states the engine passes the
   filter, "you" being its controller; only the words before "with" say whose creatures. Returns
   buildAppliesToFromText's result with the comparison folded into fn, or null for any other
   subject. Who it reaches depends on P/T as layer 7 leaves it, so the result carries judgedAfterPT
   and the effect is judged after layer 7 (evaluatePermanent). */
function _sourceComparedSubject(part, sourcePerm) {
  const vsSource = part.match(/^(.+?)\s+with\s+(power|toughness|mana\s+value)\s+(less|greater)\s+than\s+(or\s+equal\s+to\s+)?this\s+[\w-]+'s\s+(power|toughness|mana\s+value)$/i);
  // ("Target creature with mana value less than or equal to the number of Vampires you control" —
  // Dominating Vampire.)
  const vsAmount = !vsSource && part.match(/^(.+?)\s+with\s+(power|toughness|mana\s+value)\s+(less|greater)\s+than\s+(or\s+equal\s+to\s+)?the\s+number\s+of\s+(.+)$/i);
  const vsItself = !vsSource && !vsAmount && part.match(/^(.+?)\s+with\s+(power|toughness)\s+(less|greater)\s+than\s+(or\s+equal\s+to\s+)?its\s+(power|toughness)$/i);
  const m = vsSource || vsAmount || vsItself;
  if (!m) return null;
  const base = buildAppliesToFromText(m[1]);
  if (!base.fn) return null;
  const statKey = (w) => /^mana/i.test(w) ? 'manaValue' : w.toLowerCase();
  const statWords = m[2].toLowerCase().replace(/\s+/g, ' ');
  const stat = statKey(m[2]), less = /less/i.test(m[3]), orEqual = !!m[4];
  // (A fired ability's source is the permanent with the ability.)
  const srcId = sourcePerm.abilitySourceId || sourcePerm.id, srcStat = vsAmount ? null : statKey(m[5]), amount = vsAmount ? m[5] : null;
  const realSrc = sourcePerm.abilitySourceId ? Battlefield.getPermById(sourcePerm.abilitySourceId) : sourcePerm;
  const printed = !realSrc ? null : srcStat === 'power' ? realSrc.printedPower : srcStat === 'toughness' ? realSrc.printedToughness : realSrc.manaValue;
  const valueOf = (s) => stat === 'manaValue' ? (s.manaValue || 0) : s[stat];
  return Object.assign({}, base, {
    fn: (st, all, ctrl) => {
      if (!base.fn(st, all, ctrl) || valueOf(st) == null) return false;
      const src = all && all.get ? all.get(srcId) : null;
      const ref = vsItself ? st[srcStat] : vsSource ? (src ? (srcStat === 'manaValue' ? (src.manaValue || 0) : src[srcStat]) : printed)
        : _computeForEachCount(amount, all || new Map(), src || { controller: ctrl || sourcePerm.controller, id: srcId }, { sourceId: srcId, params: { isGraveyardCount: /\bin (?:.+ )?graveyards?$/i.test(amount) } });
      if (ref == null) return false;
      const v = valueOf(st);
      return less ? (orEqual ? v <= ref : v < ref) : (orEqual ? v >= ref : v > ref);
    },
    desc: `${base.desc} with ${statWords} ${less ? 'less' : 'greater'} than ${orEqual ? 'or equal to ' : ''}` +
      (vsItself ? `its ${m[5].toLowerCase()}` : vsSource ? `this creature's ${m[5].toLowerCase()}` : `the number of ${amount}`),
    judgedAfterPT: true,
  });
}

/* A subject a spell or fired ability compares with an object it picked earlier in its text:
   "Then each creature you control with power less than or equal to that land's power" (Earthshape,
   the land being its target, _pickedTargetId). Both sides are read from the states the filter is
   passed; the effect is marked _judgedOnSnapshot, so the engine passes it the board the spell
   resolved against (_resolutionBoard) and the group is fixed as the spell resolves. Returns
   buildAppliesToFromText's result with the comparison folded into fn, or null for any other
   subject. `pos` is the effect's _oraclePos. */
function _pickComparedSubject(part, sourcePerm, pos) {
  const m = part.replace(/^then\s+/i, '')
    .match(/^(.+?)\s+with\s+(power|toughness)\s+(less|greater)\s+than\s+(or\s+equal\s+to\s+)?that\s+([\w-]+)'s\s+(power|toughness)$/i);
  if (!m) return null;
  const base = buildAppliesToFromText(m[1]);
  if (!base.fn) return null;
  const stat = m[2].toLowerCase(), less = /less/i.test(m[3]), orEqual = !!m[4];
  const noun = m[5].toLowerCase(), refStat = m[6].toLowerCase(), srcId = sourcePerm.id;
  return Object.assign({}, base, {
    fn: (st, all, ctrl) => {
      if (!base.fn(st, all, ctrl) || st[stat] == null) return false;
      const pickId = _pickedTargetId(srcId, pos);
      const picked = pickId && all && all.get ? all.get(pickId) : null;
      const ref = picked ? picked[refStat] : null;
      if (ref == null) return false;
      return less ? (orEqual ? st[stat] <= ref : st[stat] < ref) : (orEqual ? st[stat] >= ref : st[stat] > ref);
    },
    desc: `${base.desc} with ${stat} ${less ? 'less' : 'greater'} than ${orEqual ? 'or equal to ' : ''}that ${noun}'s ${refStat}`,
    judgedOnSnapshot: true,
  });
}

/* "base power and toughness 1/1", "base power or toughness 1", "base power 1" / "base toughness 1"
   → { test(state), words }, or null for any other wording. Base P/T is what layers 7a and 7b
   leave: the engine records it on each state (basePower / baseToughness) as layer 7c begins,
   and before then the P/T a state has is its base. Shared by subject filters (Bess, Soul
   Nourisher) and counts (Zinnia, Valley's Voice; Sword of the Squeak). */
function _parseBasePTQualifier(text) {
  const m = (text || '').toLowerCase().trim()
    .match(/^base\s+(?:power\s+and\s+toughness\s+(\d+)\/(\d+)|power\s+or\s+toughness\s+(\d+)|(power|toughness)\s+(\d+))$/);
  if (!m) return null;
  const bp = (p) => p.basePower !== undefined ? p.basePower : p.power;
  const bt = (p) => p.baseToughness !== undefined ? p.baseToughness : p.toughness;
  if (m[1] !== undefined) {
    const pw = +m[1], th = +m[2];
    return { test: (p) => bp(p) === pw && bt(p) === th, words: `base power and toughness ${pw}/${th}` };
  }
  if (m[3] !== undefined) {
    const n = +m[3];
    return { test: (p) => bp(p) === n || bt(p) === n, words: `base power or toughness ${n}` };
  }
  const n = +m[5], stat = m[4] === 'power' ? bp : bt;
  return { test: (p) => stat(p) === n, words: `base ${m[4]} ${n}` };
}

function _isUnknownTypeWord(s) {
  return !TypeCatalog.isCreatureType(s) && TypeCatalog.classifySubtype(s) === 'unknown' && !Object.values(LAND_SUBTYPE_WORDS).includes(s);
}

/* Qualities of a group read off the whole board, each a word before the group or a phrase after it: [words, (match) => test(state, allStates,
   controller, sourceId)]. The words are taken off and the rest is read as usual, so any of them goes with any group, count or target. `srcId` is
   the permanent whose text it is. A test of power or toughness is marked _byPT (judged after layer 7: _finalizeEffects). */
const _KEYWORD_WORDS = KEYWORD_LIST.join('|') + '|(?:snow )?[a-z]+walk';
const _hasKeyword = (st, kw) => (st.abilities || []).some(a => _abilitiesOnLine(a).some(p => p.toLowerCase().trim().replace(/\s+until\b.*$/, '') === kw));
const _isManaAbilityLine = (l) => /^(?:[^"]*?)\S:\s[^"]*\badds?\b[^."]*(?:\{[^}]+\}|\bmana\b)/i.test(l) && !/\btarget\b/i.test(l) && !_isLoyaltyLine(l);
// (A loyalty ability given by another card has its cost in brackets: "[0]: Proliferate", Ichormoon Gauntlet.)
const _isLoyaltyLine = (l) => /^(?:\[[+\-\u2212\u2013]?(?:\d+|X)\]|[+\-\u2212\u2013]?(?:\d+|X))\s*:/.test(String(l).trim());
const _isActivatedLine = (l) => /^(?:[^"]*?)\S:\s/.test(l) || /^(?:equip|crew|saddle|cycling|[a-z]+cycling|level up|reconfigure|fortify|outlast|boast|ninjutsu|unearth|adapt|monstrosity|embalm|eternalize|scavenge|transfigure|transmute|reinforce)\b[^.]*(?:\{|\d)/i.test(l);
const _hasStat = (st, stat) => stat === 'mana value' ? (st.manaValue || 0) : st[stat];
const _isBlocked = (st, all) => {
  const id = st.permId || _permIdOfState(all, st);
  return !!id && [...(all || Battlefield.getAllFinalStates()).values()].some(b => (b.traits || []).includes('Blocking') && b.blockingId === id);
};
const _realSourceId = (srcId) => { const src = srcId && Battlefield.getPermById(srcId); return src ? src.abilitySourceId || src.id : srcId; };
const GROUP_QUALITIES = [
  // "Creatures you control that entered this turn" (Deathleaper), "each creature you control that you've put one or more +1/+1 counters on this
  // turn" (Kid Loki): the board keeps no history, so the player marks them in the card's menu (Battlefield.turnMarksOf).
  [/^((?!.*\btarget\b).+?) that entered(?: the battlefield)? this turn$/, () => (st) => !!(st.turnMarks && st.turnMarks.entered), 1],
  [/^((?!.*\btarget\b).+?) that you've put (?:one or more|an?) \+1\/\+1 counters? on this turn$/, () => (st) => !!(st.turnMarks && st.turnMarks.counters), 1],
  // "Creatures with landwalk abilities" (Staff of the Ages): any keyword of that family.
  [/^((?!.*\btarget\b).+?) with (landwalk) abilities$/, (m) => (st) => (st.abilities || []).some(a => _isAbilityNamed(a, m[2])), 1],
  // (As parseCardEffects writes "each opponent who cast a spell this turn", Angelic Arbiter. The id is lower-case by now, as it is.)
  [/^(.+?) of (player_\d+)$/, (m) => (st) => st.controller === m[2], 1],
  // "Your Ring-bearer", as parseCardEffects writes it.
  [/^ring-bearing (.+)$/, () => (st) => _isRingBearer(st), 1],
  // "Each creature that's a Barbarian, a Warrior, or a Berserker" (Lovisa Coldeyes).
  [/^(.+?) (?:that's|that is|that are) an? ([a-z'-]+(?:, an? [a-z'-]+)+,? or an? [a-z'-]+)$/, (m) => {
    const alts = m[2].split(/,? or an? |, an? /).map(a => buildAppliesToFromText(a).fn);
    return (...args) => alts.some(fn => fn && fn(...args));
  }, 1],
  // "Creature you control that's enchanted" (Beastmaster's Magemark), "… that's enchanted or equipped" (Reyav, Master Smith).
  [/^(.+?) (?:that's|that is|that are) (enchanted|equipped)(?: or (enchanted|equipped))?$/, (m) => (st) =>
    [m[2], m[3]].some(w => w && (st.traits || []).includes(w === 'enchanted' ? 'Enchanted' : 'Equipped')), 1],
  // "A saddled creature you control attacks" (Jandor, Fortuned Traveler), "a creature you control with power equal to its toughness" (Master Symmetrist).
  [/^saddled ((?:creature|mount|permanent)s?\b.*)$/, () => (st) => (st.traits || []).includes('Saddled'), 1],
  [/^(.+?) with power equal to (?:its|their|that creature's) toughness$/, () => (st) => (st.types || []).includes('Creature') && st.power === st.toughness, 1],
  [/^goaded and\/or suspected (.+)$/, () => (st) => (st.traits || []).some(t => /^(?:goaded|suspected)\b/i.test(t)), 1],
  // "Creature or planeswalker an opponent controls that's red or white" (Flourishing Grapple).
  [/^(.+?) (?:that's|that is|that are) ((?:white|blue|black|red|green)(?:,? (?:and\/or|or) (?:white|blue|black|red|green))?|colorless|multicolored)$/, (m) => {
    const want = (m[2].match(/white|blue|black|red|green/g) || []).map(c => ({ white: 'W', blue: 'U', black: 'B', red: 'R', green: 'G' })[c]);
    return (st) => { const c = st.colors || []; return m[2] === 'colorless' ? !c.length : m[2] === 'multicolored' ? c.length > 1 : want.some(x => c.includes(x)); };
  }, 1],
  // "Target creature defending player controls" on a spell (Blaze of Glory, Yare).
  [/^(.+?) defending player controls$/, () => (st, all, ctrl, srcId) => _defendingPlayerIds(all, ctrl, srcId).has(st.controller), 1],
  // "… that are enchanted by Auras you control" (Archon of the Wild Rose).
  [/^(.+?) that are enchanted by auras you control$/, () => (st, all, ctrl) => {
    const id = st.permId || _permIdOfState(all, st);
    return !!id && [...Battlefield._attachedTo(id)].some(a => { const aura = (all || Battlefield.getAllFinalStates()).get(a); return !!aura && aura.controller === ctrl && (aura.subtypes || []).includes('Aura'); });
  }, 1],
  // "Creatures you control blocking an attacking creature without flying" (Tidal Flats).
  [/^(.+?) blocking (an? (?!creature you control$).+)$/, (m) => {
    const met = buildAppliesToFromText(m[2]).fn;
    return (st, all, ctrl, srcId) => { const at = st.blockingId && (all || Battlefield.getAllFinalStates()).get(st.blockingId); return !!at && (!met || met(at, all, ctrl, srcId)); };
  }, 1],
  // "Target permanent you own but don't control" (Coveted Falcon).
  [/^(.+?) you own but don't control$/, () => (st, all, ctrl) => (st.owner || st.controller) === ctrl && st.controller !== ctrl, 1],
  // "Other creatures you control attacking that player" (Namor), "target creature that's attacking that player" (Ordruun Mentor): the player
  // the source attacks, or any while it does not attack.
  [/^(.+?) (?:that's |that is |that are )?attacking that player$/, () => (st, all, ctrl, srcId) => {
    const at = _attackedPlayerId(st), src = (all || Battlefield.getAllFinalStates()).get(_realSourceId(srcId)), its = src && _attackedPlayerId(src);
    return (st.traits || []).includes('Attacking') && (!at || (its ? at === its : at !== ctrl));
  }, 1],
  [/^(goaded|suspected) (.+)$/, (m) => (st) => (st.traits || []).some(t => String(t).toLowerCase().startsWith(m[1])), 2],
  [/^(blocked|unblocked) (.+)$/, (m) => (st, all) => (st.traits || []).includes('Attacking') && _isBlocked(st, all) === (m[1] === 'blocked'), 2],
  // "Creatures with power or toughness 1 or less" (Tetsuko).
  [/^(.+?) with power or toughness (\d+) or (less|greater)$/, (m) => Object.assign((st) => [st.power, st.toughness].some(v => v != null && (m[3] === 'less' ? v <= +m[2] : v >= +m[2])), { _byPT: true }), 1],
  // "Each creature with one or more counters on it" (Nils), "Creatures you control with three or more +1/+1 counters on them" (Runadi).
  [/^(.+?) with (one|two|three|four|five|\d+) or (more|fewer) (?:([\w+/-]+) )?counters on (?:it|them)$/, (m) => {
    const n = _parseWordNumber(m[2]);
    return (st) => { const c = st.counters || {}, has = m[4] ? c[m[4]] || 0 : Object.values(c).reduce((a, v) => a + (v > 0 ? v : 0), 0); return m[3] === 'more' ? has >= n : has <= n; };
  }, 1],
  // "Each creature you control with a mana ability" (Raggadragga), "Each land with an activated ability that isn't a mana ability" (Tsabo's Web).
  [/^(.+?) with (?:a )?mana abilit(?:y|ies)$/, () => (st) => (st.abilities || []).some(_isManaAbilityLine), 1],
  [/^(.+?) with (?:an )?activated abilit(?:y|ies)( that (?:isn't a|aren't) mana abilit(?:y|ies))?$/, (m) => (st) => (st.abilities || []).some(l => _isActivatedLine(l) && !(m[1 + 1] && _isManaAbilityLine(l))), 1],
  // "… with flying, deathtouch, and/or lifelink" (Henrika), "… with flying or reach", "… without flying or reach" (Sidar Kondo).
  [new RegExp(`^(.+?) (with|without) ((?:${_KEYWORD_WORDS})(?:, (?:${_KEYWORD_WORDS}))*,? (?:and/or|or) (?:${_KEYWORD_WORDS}))$`), (m) => {
    const kws = m[3].split(/,? and\/or |,? or |, /).filter(Boolean);
    return (st) => kws.some(k => _hasKeyword(st, k)) === (m[2] === 'with');
  }, 1],
  [/^(.+?) (with|without) ((?:snow )?[a-z]+walk)$/, (m) => (st) => _hasKeyword(st, m[3]) === (m[2] === 'with'), 1],
  // "Each creature with the greatest mana value" (Favor of the Mighty): among those of the group.
  [/^(.+?) with the (greatest|highest|least|lowest) (power|toughness|mana value)(?: among (.+))?$/, (m, inner) => {
    const among = m[4] && m[4] !== m[1] ? buildAppliesToFromText(m[4]).fn : inner, most = /^(?:greatest|highest)$/.test(m[2]);
    return Object.assign((st, all, ctrl, srcId) => {
      const vals = [...(all || Battlefield.getAllFinalStates()).values()].filter(o => among(o, all, ctrl, srcId)).map(o => _hasStat(o, m[3])).filter(v => v != null), v = _hasStat(st, m[3]);
      return vals.length > 0 && v != null && v === (most ? Math.max(...vals) : Math.min(...vals));
    }, m[3] === 'mana value' ? {} : { _byPT: true });
  }, 1],
  // What the source's controller chose as it entered, read live; nobody until then (CR 607.5a). "Permanents with the chosen name" (Pithing
  // Needle), "all creatures with a name chosen for this enchantment" (Day of the Moon), "planeswalkers you control of the chosen type"
  // (Deification), "creatures controlled by players who chose war" (Archangel of Strife).
  [/^(.+?) with (?:the chosen name|a name chosen for this \w+)$/, () => (st, all, ctrl, srcId) => _chosenOf(srcId, 'chosenCardName').split(';').some(n => n.trim() && _stateHasName(st, n.trim())), 1],
  [/^(planeswalkers?(?: you control)?) of the chosen type$/, () => (st, all, ctrl, srcId) => (st.subtypes || []).includes(_chosenOf(srcId, 'chosenOption')), 1],
  [/^(lands?(?: you control)?) of the chosen type$/, () => () => false, 1],
  [/^(.+?) controlled by players who chose (\w+)$/, (m) => (st, all, ctrl, srcId) => _chosenOf(srcId, 'chosenOption').split(',').includes(`${st.controller}:${m[2]}`), 1],
  // "Creatures you control that come to enter gain haste" (_laterCombatants): what entered after the spell was cast.
  [/^(.+?) that come to enter$/, () => Object.assign((st, all, ctrl, srcId) => {
    const it = Battlefield.getPermById(st.permId), src = Battlefield.getPermById(srcId);
    return !!(it && src) && it.timestamp > src.timestamp;
  }, { _liveGroup: 'later' }), 1],
  // "Creatures that come to be attacking you" (_laterCombatants): judged on the board as it is, not as the ability resolved.
  [/^(.+?) that come to be ((?:attacking|blocking)(?: you| your opponents)?)$/, (m, inner) => {
    const who = m[2].split(' '), to = who.slice(1).join(' '), trait = who[0] === 'attacking' ? 'Attacking' : 'Blocking';
    return Object.assign((st, all, ctrl) => (st.traits || []).includes(trait) && (!to || (_attackedPlayerId(st) === ctrl) === (to === 'you')), { _liveGroup: true });
  }, 1],
  // "Creatures other than this creature and the chosen creature get -2/-2" (Zenos yae Galvus): nobody until it is chosen.
  [/^(.+?) other than (?:this [\w-]+|it) and the chosen (?:creature|permanent)$/, () => Object.assign((st, all, ctrl, srcId) =>
    !!_chosenRefOf(srcId) && !_isChosenRef(st, all, srcId) && (st.permId || _permIdOfState(all, st)) !== _realSourceId(srcId), { _chosenRef: true }), 1],
  // "Each creature you control of the chosen type other than this Vehicle" (Lifecraft Engine).
  [/^(.+?) other than this [\w-]+$/, () => (st, all, ctrl, srcId) => (st.permId || _permIdOfState(all, st)) !== _realSourceId(srcId), 1],
  // "Each other creature with the same name as this creature" (Cylian Sunsinger).
  [/^(.+?) with the same name as this [\w-]+$/, () => (st, all, ctrl, srcId) => { const src = (all || Battlefield.getAllFinalStates()).get(_realSourceId(srcId)); return !!src && !!src.name && _stateHasName(st, src.name); }, 1],
];

/* The permanent chosen for a card as it entered, or for the ability that was fired (an ability of the card keeps what the card had). */
function _chosenRefOf(srcId) {
  const own = Battlefield.getPermById(srcId);
  if (own && own._chosenRefPermId) return own._chosenRefPermId;
  return own && own._refPick ? null : (Battlefield.getPermById(_realSourceId(srcId)) || {})._chosenRefPermId || null;
}
function _isChosenRef(st, all, srcId) { const id = _chosenRefOf(srcId); return !!id && (st.permId || _permIdOfState(all, st)) === id; }
function _chosenOf(srcId, key) { const src = Battlefield.getPermById(_realSourceId(srcId)); return String((src && src[key]) || ''); }

function _groupQuality(raw) {
  raw = raw.replace(/^(?:each|all) /, '');
  for (const [re, make, at] of GROUP_QUALITIES) {
    const m = re.exec(raw);
    if (!m) continue;
    const inner = _buildAppliesToFromTextInner(m[at]);
    if (!inner || !inner.fn || inner.isSelf || inner.isTargeted || inner.isFallback) return null;
    const test = make(m, inner.fn);
    const words = raw.replace(m[at], '').trim();
    const fn = (...args) => inner.fn(...args) && test(...args);
    if (test._byPT || inner.fn._byPT) fn._byPT = true;
    if (test._chosenRef) fn._chosenRef = true;
    if (test._liveGroup) fn._liveGroup = test._liveGroup;
    if (inner.fn._shareWith) fn._shareWith = inner.fn._shareWith;
    return { ...inner, fn, desc: at === 1 ? `${inner.desc} ${words}` : inner.desc.replace('Applies to: ', `Applies to: ${words} `) };
  }
  return null;
}

function _buildAppliesToFromTextInner(filterText) {
  // "Creatures your team controls" (Sylvia Brightspear): the site has no teams. "Lands on the battlefield and land cards in graveyards" (Tomik):
  // the cards have no traits.
  filterText = filterText.replace(/\byour team controls\b/gi, 'you control').replace(/ on the battlefield(?: and [\w ]+ cards in graveyards)?$/i, '');
  // "The chosen creature" (Tyrannical Pitlord, Dauntless Bodyguard): the one picked with the reference picker, read live; nobody until then.
  if (/^the chosen (?:creature|permanent|artifact|land|enchantment|planeswalker)$/i.test(filterText.trim())) {
    return { isSelf: false, isTargeted: false, fn: Object.assign((st, all, ctrl, srcId) => _isChosenRef(st, all, srcId), { _chosenRef: true }), desc: 'Applies to: the chosen permanent' };
  }
  const _quality = _groupQuality(filterText.toLowerCase().trim());
  if (_quality) return _quality;
  // "Target creature that attacked you this turn" (Jabari's Influence), "… that attacked / blocked
  // this turn" (Besieged Viking Village, Sizzling Barrage): the board keeps combat as the player
  // marks it, so a creature still marked attacking (attacking you) or blocking. Unread, "attacked"
  // was taken for a subtype and nothing was offered.
  const raw = filterText.toLowerCase().trim()
    // "Basic lands each player controls" (Sheltering Prayers): everybody's.
    .replace(/^(.+?)\s+each player controls$/, '$1')
    .replace(/^(.+?)\s+that attacked you(?: this turn)?$/, '$1 attacking you')
    .replace(/^(.+?)\s+that (attacked|blocked)(?: this turn)?$/, (_, what, verb) =>
      `${verb === 'attacked' ? 'attacking' : 'blocking'} ${what.replace(/^(?:an?|the)\s+/, '')}`);
  // "Creatures you don't control get -1/-1" (Orzhov Pontiff): everybody's but yours. (A group;
  // "a land you don't control" - what Herald of Leshrac's upkeep cost takes - is one object.)
  const _notYours = /\byou don't control$/.test(raw) && !/^(?:an?|another|target|up to)\b/.test(raw);
  // Detect "your opponents control"  —  mark effect but return empty (nothing applies)
  const opponentsControl = raw.includes('your opponents control') || raw.includes("opponents' control")
    || raw.includes("opponent controls") || raw.includes("opponents control")
    || /\bopponent'?s?\b/.test(raw)
    || _notYours;
  const youControl = !opponentsControl && (/\byou (?:control|own)\b/.test(raw));
  const f = raw
    .replace(/^(?:all|each|every|up to \w+( other)?)\s+/, '')
    .replace(/\s+you don't control$/, (m) => _notYours ? '' : m)
    .replace(/\s+you (?:control|own)(?=\s|$)/g, '')
    .replace(/\s+your opponents control(?=\s|$)/g, '')
    .replace(/\s+opponents control(?=\s|$)/g, '')
    .replace(/\s+an opponent controls(?=\s|$)/g, '')
    .replace(/\s+target\s+opponent\s+controls?(?=\s|$)/g, '')
    .replace(/\s+target\s+player\s+controls?(?=\s|$)/g, '')
    .replace(/^(?:other|another)\s+/, '')
    // "Target creature that isn't of the chosen type" (Callous Oppressor) before a type is chosen:
    // any creature. (Once chosen, _reparseWithChoices writes the type in: "that isn't Goblin".)
    .replace(/\s+that\s+(?:isn't|is not)\s+of the chosen (?:creature )?type$/, '')
    // "attacking Vampire that isn't a Demon" (Clavileño) reads as "non-demon attacking vampire".
    .replace(/^(.+?)\s+that\s+(?:isn't|is not|aren't|are not)\s+(?:an?\s+)?([a-z-]+)$/, 'non-$2 $1')
    // "Creature that isn't an Insect, Rat, Spider, or Squirrel" (Swarmyard Massacre), "creatures other than Rats and Spiders": none of the list.
    .replace(/^(.+?)\s+(?:that\s+(?:isn't|is not|aren't|are not)|other than)\s+((?:(?:an?\s+)?[\w'-]+,\s+)*(?:an?\s+)?[\w'-]+,?\s+(?:and\/or|and|or|nor)\s+(?:an?\s+)?[\w'-]+)$/, (m, what, list) => {
      const kinds = list.split(/,?\s+(?:and\/or|and|or|nor)\s+|,\s+/).map(x => x.replace(/^an?\s+/, ''));
      const known = kinds.map(x => (normalizeTypeWord(x) || _knownTypeWord(x) || _knownTypeWord(singularizeCreatureType(x).toLowerCase()) || '').toLowerCase());
      return known.every(x => x && !/\s/.test(x)) ? known.map(x => 'non-' + x).join(' ') + ' ' + what : m;
    });

  // "green, white, or blue creature" (Bant), "red, green, or white creature you control" (Naya): the noun belongs to every colour.
  const _threeColors = f.match(/^(white|blue|black|red|green), (white|blue|black|red|green),? or ((?:white|blue|black|red|green)) (\S.*)$/);
  if (_threeColors) {
    const alts = [1, 2, 3].map(i => buildAppliesToFromText(`${_threeColors[i]} ${_threeColors[4]}`));
    if (alts.every(a => !a.isFallback && !a.isSelf && !a.isTargeted)) {
      return { ...alts[0], fn: (...args) => alts.some(a => a.fn(...args)), desc: `Applies to: ${f}` };
    }
  }

  // "Each creature that's attacking one of your opponents" (Oviya, Automech Artisan), "creatures
  // attacking your opponents" (Blast-Furnace Hellkite): any player's attacker, as long as the
  // player it attacks is not the effect's controller. Not "your opponents control".
  const attackingOpp = raw.match(/^(.+?)\s+(?:(?:that's|that is|that are)\s+)?attacking\s+(?:one of your opponents|your opponents|an opponent)$/);
  if (attackingOpp) {
    const inner = _buildAppliesToFromTextInner(attackingOpp[1]);
    if (inner && inner.fn && !inner.isSelf && !inner.isOpponentsControl) {
      return {
        fn: (p, allStates, effectCtrl) => {
          const attacked = _attackedPlayerId(p), ctrl = effectCtrl || p.controller;
          // (With no other player on the board, an attacker of yours is attacking an opponent.)
          return (p.traits || []).includes('Attacking') && (attacked ? attacked !== ctrl : p.controller === ctrl) &&
            inner.fn(p, allStates, effectCtrl);
        },
        desc: `${inner.desc} attacking your opponents`,
      };
    }
  }
  // "Creatures you control that share a color with the top card of your library" (Crown of
  // Convergence, whose "that card" the parser writes out): the effect controller's top card.
  // Unread, "share" and "color" were taken for subtypes and nothing got the boost.
  const shareTopColor = raw.match(/^(.+?)\s+that shares? a color with the top card of your library$/);
  if (shareTopColor) {
    const inner = _buildAppliesToFromTextInner(shareTopColor[1]);
    if (inner && inner.fn && !inner.isSelf) {
      return {
        fn: (p, allStates, effectCtrl) => {
          const top = Battlefield.getLibraryTop(effectCtrl || p.controller);
          return !!top && (_zoneCardFront(top).colors || []).some(c => (p.colors || []).includes(c)) &&
            inner.fn(p, allStates, effectCtrl);
        },
        desc: `${inner.desc} that share a color with the top card of your library`,
      };
    }
  }
  // "Creatures that share a color / a creature type with equipped creature get +1/+1" (Konda's
  // Banner; "enchanted creature": Call to the Kindred's words). The filter is the words before
  // "that"; the comparison needs the permanent the source is attached to, which the filter is not
  // told, so the mark on fn has effectAppliesToPerm (engine-deps.js) make it. Unread, "share" and
  // "color" were taken for subtypes and nobody got the boost.
  // ("… with target creature", radiance; "… with this creature": of the other permanents the words then mean, never that one itself.)
  // ("… that share a pair with target creature": what "If it's paired with a creature, that creature …" is written as, Joint Assault.)
  const shareWith = raw.match(/^(.+?)\s+that shares? a (color|creature type|pair) with (equipped|enchanted|target|this) creature$/) ||
    raw.match(/^(.+?)\s+with the same (name) as (target) creature$/);
  if (shareWith) {
    const inner = _buildAppliesToFromTextInner(shareWith[1]);
    if (inner && inner.fn && !inner.isSelf) {
      const fn = (p, allStates, effectCtrl) => inner.fn(p, allStates, effectCtrl);
      fn._shareWith = { what: shareWith[2] === 'creature type' ? 'type' : shareWith[2], whom: /^(?:target|this)$/.test(shareWith[3]) ? shareWith[3] : 'attached', other: /\bother\b/.test(shareWith[1]) };
      return Object.assign({}, inner, { fn, desc: `${inner.desc} that share a ${shareWith[2]} with ${shareWith[3]} creature` });
    }
  }
  // "Each creature that's enchanted by an Aura you control" (Eriette of the Charmed Apple), "…
  // your opponents control that's enchanted by an Aura you control" (Kaima): an Aura of that
  // controller is attached to it. Unread, the words were taken for subtypes and nobody was reached.
  const byYourAura = raw.match(/^(.+?)\s+that(?:'s| is| are)\s+enchanted by (?:an|one or more) auras? you control$/);
  if (byYourAura) {
    const inner = _buildAppliesToFromTextInner(byYourAura[1].replace(/^each\s+/, ''));
    if (inner && inner.fn && !inner.isSelf) {
      return Object.assign({}, inner, {
        fn: (p, allStates, effectCtrl) => {
          if (!p || !inner.fn(p, allStates, effectCtrl)) return false;
          const you = effectCtrl || 'player_0';
          const pid = p.permId || _permIdOfState(allStates, p);
          return Battlefield.permanents.some(a => {
            if (a.isManualEffect) return false;
            const st = allStates && allStates.get ? allStates.get(a.id) : null;
            const subs = (st && st.subtypes) || a.printedSubtypes || [];
            const ctrl = (st && st.controller) || a.controller;
            return subs.includes('Aura') && ctrl === you && pid && Battlefield._attachedTargetOf(a.id) === pid;
          });
        },
        desc: `${inner.desc} enchanted by an Aura you control`,
      });
    }
  }
  // "Two target creatures you control that share a creature type" (Secret Tunnel): a creature that
  // shares one with another the words allow (the pair itself is the player's to pick). Unread,
  // "share" was taken for a subtype and nothing was offered. (A changeling has every type among its subtypes.)
  const shareType = raw.match(/^(.+?)\s+that share a creature type$/);
  if (shareType) {
    const inner = _buildAppliesToFromTextInner(shareType[1]);
    if (inner && inner.fn && !inner.isSelf) {
      const kindsOf = (s) => (s.subtypes || []).filter(t => TypeCatalog.isCreatureType(t));
      return {
        fn: (p, allStates, effectCtrl) => {
          if (!inner.fn(p, allStates, effectCtrl)) return false;
          // (Counted, not compared by identity: p may be a cast-time copy of its own state in
          // allStates, so it counts itself once and needs one more.)
          const states = allStates && allStates.values ? [...allStates.values()] : [];
          const mine = kindsOf(p);
          return states.filter(q => q && inner.fn(q, allStates, effectCtrl) && kindsOf(q).some(t => mine.includes(t))).length >= 2;
        },
        desc: `${inner.desc} that share a creature type`,
      };
    }
  }
  // "Creatures attacking you" — also "Creatures attacking enchanted player have trample" (Curse of
  // Hospitality), whose "enchanted player" is read as "you" and "you" as the enchanted player.
  const attackingYou = raw.match(/^(.+?)\s+(?:(?:that's|that is|that are)\s+)?attacking\s+you$/);
  if (attackingYou) {
    const inner = _buildAppliesToFromTextInner(attackingYou[1]);
    if (inner && inner.fn && !inner.isSelf && !inner.isOpponentsControl) {
      return {
        fn: (p, allStates, effectCtrl) => (p.traits || []).includes('Attacking') && !!effectCtrl &&
          _attackedPlayerId(p) === effectCtrl && inner.fn(p, allStates, effectCtrl),
        desc: `${inner.desc} attacking you`,
      };
    }
  }
  // "Creatures attacking the last chosen player" (Beckoning Will-o'-Wisp, Triarch Stalker): "you" here is the player chosen on the
  // source (_chosenPlayerScoped, engine-deps.js), as it is the enchanted player for a Curse.
  const attackingChosen = raw.match(/^(.+?)\s+(?:(?:that's|that is|that are)\s+)?attacking\s+the\s+(?:last\s+)?chosen\s+player$/);
  if (attackingChosen) {
    const inner = _buildAppliesToFromTextInner(attackingChosen[1] + ' attacking you');
    if (inner && inner.fn) return { ...inner, isChosenPlayer: true, desc: inner.desc.replace(/you$/, 'the chosen player') };
  }
  // "Each creature you control attacking a player" (Jurin, Leading the Charge): an attacker. The
  // site records only players as what a creature attacks, so every attacker is attacking one.
  const attackingPlayer = raw.match(/^(.+?)\s+(?:(?:that's|that is|that are)\s+)?attacking\s+a\s+player$/);
  if (attackingPlayer) {
    const inner = _buildAppliesToFromTextInner(attackingPlayer[1]);
    if (inner && inner.fn && !inner.isSelf) {
      return {
        fn: (p, allStates, effectCtrl) => (p.traits || []).includes('Attacking') && inner.fn(p, allStates, effectCtrl),
        desc: `${inner.desc} attacking a player`,
        ...(inner.isOpponentsControl ? { isOpponentsControl: true } : {}),
      };
    }
  }

  // "Target creature whose controller controls an Island" (Seasinger; Dwarven Sea Clan's "attacking
  // or blocking creature whose …"): the permanent's controller has one on the battlefield. (Read
  // ahead of the "or" split, which would leave the words to "blocking creature" alone.)
  const whoseCtrl = f.match(/^(.+?)\s+whose controller controls\s+(?:an?\s+)?([a-z-]+)$/);
  if (whoseCtrl) {
    const inner = _buildAppliesToFromTextInner(whoseCtrl[1]);
    const thing = _buildAppliesToFromTextInner(whoseCtrl[2]);
    if (inner && inner.fn && !inner.isSelf && !inner.isFallback && thing && thing.fn && !thing.isSelf && !thing.isFallback) {
      return {
        fn: (p, allStates, effectCtrl) => !!allStates && inner.fn(p, allStates, effectCtrl) &&
          [...allStates.values()].some(s => s.controller === p.controller && thing.fn(s, allStates, effectCtrl)),
        desc: `${inner.desc} whose controller controls ${whoseCtrl[2]}`,
      };
    }
  }

  // "Each other creature you control with base power and toughness 1/1" (Bess, Soul Nourisher),
  // "with base power 1" (Rapid Augmenter), "with base power or toughness 1" (Sword of the
  // Squeak). Base P/T is what layers 7a and 7b leave: the engine records it on each state as
  // layer 7c begins, and before then the P/T a state has is its base. (Read ahead of the "and"
  // and "or" splits below, which cut "power and toughness" in two.) Not what something becomes:
  // "enchanted creature is an Insect artifact creature with base power and toughness 0/1"
  // (Darksteel Mutation, handed over whole by the have-ability parser) is the enchanted creature.
  const basePT = f.match(/^(.+?)\s+with\s+(base\s+.+)$/);
  const baseQual = basePT && !/\b(?:is|are|becomes?|has|have|gets?|gains?)\b/.test(basePT[1]) && _parseBasePTQualifier(basePT[2]);
  if (baseQual) {
    const inner = _buildAppliesToFromTextInner(basePT[1]);
    if (inner && inner.fn && !inner.isSelf && !inner.isTargeted && !inner.isFallback) {
      return {
        fn: (p, allStates, effectCtrl) => baseQual.test(p) && inner.fn(p, allStates, effectCtrl),
        desc: `${inner.desc} with ${baseQual.words}`,
        ...(inner.isOpponentsControl ? { isOpponentsControl: true } : {}),
      };
    }
  }

  // "Target 1/1 creature" (Aegis of the Meek, Pendelhaven, The Seedcore).
  const ptSize = f.match(/^(\d+)\/(\d+)\s+(.+)$/);
  if (ptSize) {
    const inner = _buildAppliesToFromTextInner(ptSize[3]);
    const pw = +ptSize[1], th = +ptSize[2];
    if (inner && inner.fn && !inner.isSelf && !inner.isTargeted && !inner.isFallback) {
      return { ...inner, fn: (p, allStates, effectCtrl) => p.power === pw && p.toughness === th && inner.fn(p, allStates, effectCtrl), desc: `Applies to: ${pw}/${th} ${inner.desc.replace('Applies to: ', '')}` };
    }
  }
  // "Target attacking historic creature" (Tegan Jovanka): legendary, an artifact or a Saga (CR 700.6).
  const historic = f.match(/^(.*?)\bhistoric\s+(.+)$/);
  if (historic) {
    const inner = _buildAppliesToFromTextInner((historic[1] + historic[2]).trim());
    if (inner && inner.fn && !inner.isSelf && !inner.isTargeted && !inner.isFallback) {
      const isHistoric = (p) => (p.supertypes || []).includes('Legendary') || (p.types || []).includes('Artifact') || (p.subtypes || []).includes('Saga');
      return { ...inner, fn: (p, allStates, effectCtrl) => isHistoric(p) && inner.fn(p, allStates, effectCtrl), desc: `Applies to: historic ${inner.desc.replace('Applies to: ', '')}` };
    }
  }
  // "Target nonattacking, nonblocking creature" (Unlikely Alliance): every one of the words holds.
  const nonCombat = f.match(/^((?:non-?(?:attacking|blocking),?\s+)+)(.+)$/);
  if (nonCombat) {
    const inner = _buildAppliesToFromTextInner(nonCombat[2]);
    const traits = [...nonCombat[1].matchAll(/attacking|blocking/g)].map(m => m[0] === 'attacking' ? 'Attacking' : 'Blocking');
    if (inner && inner.fn && !inner.isSelf && !inner.isTargeted && !inner.isFallback) {
      return { ...inner, fn: (p, allStates, effectCtrl) => traits.every(t => !(p.traits || []).includes(t)) && inner.fn(p, allStates, effectCtrl), desc: `Applies to: ${nonCombat[1].trim()} ${inner.desc.replace('Applies to: ', '')}` };
    }
  }
  // "Each creature with an odd mana value" (Ashling's Prerogative once odd is chosen); zero is even.
  const parityOf = f.match(/^(.+?)\s+(with|without)\s+(?:an?\s+)?(odd|even)\s+mana\s+values?$/);
  if (parityOf) {
    const inner = _buildAppliesToFromTextInner(parityOf[1]), odd = (parityOf[3] === 'odd') === (parityOf[2] === 'with');
    if (inner && inner.fn && !inner.isSelf && !inner.isTargeted && !inner.isFallback) {
      return { ...inner, fn: (p, allStates, effectCtrl) => ((p.manaValue || 0) % 2 === 1) === odd && inner.fn(p, allStates, effectCtrl), desc: `${inner.desc} with an ${odd ? 'odd' : 'even'} mana value` };
    }
  }
  // "Target creature with mana value X" (Entrancing Melody, X already a number), "with power 2", "with mana value 2 or 3" (Frodo, Determined Hero).
  const statExact = f.match(/^(.+?)\s+with\s+(power|toughness|mana\s+value)\s+(\d+)(?:\s+or\s+(\d+))?$/);
  if (statExact) {
    const inner = _buildAppliesToFromTextInner(statExact[1]);
    const key = /^mana/.test(statExact[2]) ? 'manaValue' : statExact[2], ns = [+statExact[3], +(statExact[4] ?? statExact[3])];
    if (inner && inner.fn && !inner.isSelf && !inner.isTargeted && !inner.isFallback) {
      return { ...inner, fn: (p, allStates, effectCtrl) => ns.includes(key === 'manaValue' ? (p.manaValue || 0) : p[key]) && inner.fn(p, allStates, effectCtrl), desc: `${inner.desc} with ${statExact[2]} ${[...new Set(ns)].join(' or ')}` };
    }
  }
  // "Another target creature attacking the same player or planeswalker" (Kitesail Skirmisher, an
  // attack trigger): an attacker of the source's controller. The site records only players as
  // what a creature attacks, so the planeswalker is not a second kind of target.
  const sameAttacked = f.match(/^(.+?)\s+attacking the same player(?: or planeswalker)?$/);
  if (sameAttacked) {
    const inner = _buildAppliesToFromTextInner(sameAttacked[1]);
    if (inner && inner.fn && !inner.isSelf && !inner.isTargeted && !inner.isFallback) {
      return { ...inner, fn: (p, allStates, effectCtrl) => (p.traits || []).includes('Attacking') && (!effectCtrl || p.controller === effectCtrl) && inner.fn(p, allStates, effectCtrl), desc: `${inner.desc} attacking the same player` };
    }
  }
  // "Target enchanted creature or enchantment creature you control" (Nyx Herald): a creature with
  // an Aura on it, or the other kind. (Alone, "enchanted creature" is the one an Aura is on.)
  const enchantedOr = f.match(/^(enchanted|equipped)\s+(creature|permanent|artifact|land)\s+or\s+(.+)$/);
  if (enchantedOr) {
    const kind = normalizeTypeWord(enchantedOr[2]);
    const other = _buildAppliesToFromTextInner(enchantedOr[3]);
    const trait = enchantedOr[1] === 'enchanted' ? 'Enchanted' : 'Equipped';
    if (other && other.fn && !other.isSelf && !other.isTargeted && !other.isFallback) {
      return {
        fn: (p, allStates, effectCtrl) => ((p.traits || []).includes(trait) && (!kind || kind.check !== 'type' || (p.types || []).includes(kind.value))) || other.fn(p, allStates, effectCtrl),
        desc: `Applies to: ${f}`,
      };
    }
  }

  // --- "this creature" / "this permanent" / "it" — selfTarget ---
  if (/^(this (?!way|turn|combat|game|phase|step|ability|spell|time)[\w-]+|it|itself|that creature|that permanent)$/.test(f)) {
    return { fn: () => true, desc: 'Applies to: this permanent (self)', isSelf: true };
  }
  // "enchanted creature" and "equipped creature" are targeted (apply to attached permanent, not self)
  // Matches any "enchanted/equipped [optional-non-prefix] [type-word]" pattern
  // ("Fortified land has indestructible" - Darksteel Garrison: the land the Fortification is on.)
  if (/^(?:equipped|enchanted|fortified)\s+(?:non\w+\s+)?(?:creature|permanent|land|artifact|enchantment|planeswalker|battle|vehicle)$/.test(f)) {
    return { fn: () => true, desc: `Applies to: ${f}`, isSelf: false, isTargeted: true };
  }

  // The same with what the sentence said first still on it: "Equipped creature can't be blocked | and has shroud" (Whispersilk Cloak),
  // "Enchanted creature gets +4/+4, | …, and is an Angel" (Angelic Destiny). Still the one it is attached to, not every equipped creature.
  if (/^(?:equipped|enchanted|fortified)\s+(?:non\w+\s+)?(?:creature|permanent|land|artifact|enchantment|planeswalker|battle|vehicle)\s+(?:gets?|has|gains?|loses?|is|isn't|becomes?|can't|doesn't)\b/.test(f)) {
    return { fn: () => true, desc: `Applies to: ${f.split(/\s+/).slice(0, /^\w+\s+non/.test(f) ? 3 : 2).join(' ')}`, isSelf: false, isTargeted: true, _pastFirstVerb: true };
  }

  // "enchanted creatures" / "equipped creatures" (plural) = filter for creatures with the Enchanted/Equipped trait
  const enchEquipPluralMatch = f.match(/^(enchanted|equipped)\s+(.+)$/);
  if (enchEquipPluralMatch) {
    const traitName = enchEquipPluralMatch[1] === 'enchanted' ? 'Enchanted' : 'Equipped';
    const typeWord = enchEquipPluralMatch[2].replace(/s$/, '');
    const typeInfo = CARD_TYPE_WORDS[typeWord] || CARD_TYPE_WORDS[enchEquipPluralMatch[2]];
    if (typeInfo && typeInfo.check === 'type') {
      return {
        fn: (p) => p.types.includes(typeInfo.value) && (p.traits || []).includes(traitName),
        desc: `Applies to: ${f} (${traitName.toLowerCase()} ${typeInfo.value}s)`,
      };
    }
    // Fallback: match any permanent with the trait
    return {
      fn: (p) => (p.traits || []).includes(traitName),
      desc: `Applies to: ${f} (${traitName.toLowerCase()} permanents)`,
    };
  }

  // The two creatures of a pair (soulbond): what "both creatures" is written as, under the condition that says whose pair (_writePair).
  if (/^(?:each |both )?paired creatures?$/.test(f)) {
    return { fn: (p) => !!p.pairedWith && p.types.includes('Creature'), desc: 'Applies to: both paired creatures' };
  }

  // "modified creatures" = filter for modified permanents (CR 701.52)
  // Modified: has a counter, an Aura attached (Enchanted trait), or Equipment attached (Equipped trait)
  // "attacking modified creatures" (War Machine, Avenging Arsenal): modified, and whatever the
  // words around it ask.
  const midModified = f.match(/^(.+?)\s+modified\s+(.+)$/);
  if (midModified) {
    const baseFilter = buildAppliesToFromText(`${midModified[1]} ${midModified[2]}`);
    return {
      fn: (p, allStates, effectCtrl) => baseFilter.fn(p, allStates, effectCtrl) &&
        (Object.values(p.counters || {}).some(v => v > 0) || (p.traits || []).includes('Enchanted') || (p.traits || []).includes('Equipped')),
      desc: `Applies to: modified ${baseFilter.desc.replace('Applies to: ', '')}`,
    };
  }
  const modifiedMatch = f.match(/^modified\s+(.+)$/);
  if (modifiedMatch) {
    const typeInfo = CARD_TYPE_WORDS[modifiedMatch[1]] || CARD_TYPE_WORDS[modifiedMatch[1].replace(/s$/, '')];
    const _isModified = (p) => {
      const hasCounter = Object.values(p.counters || {}).some(v => v > 0);
      return hasCounter || (p.traits || []).includes('Enchanted') || (p.traits || []).includes('Equipped');
    };
    if (typeInfo && typeInfo.check === 'type') {
      return {
        fn: (p) => p.types.includes(typeInfo.value) && _isModified(p),
        desc: `Applies to: modified ${typeInfo.value.toLowerCase()}s`,
      };
    }
    return {
      fn: (p) => _isModified(p),
      desc: 'Applies to: modified permanents',
    };
  }

  // --- "your opponents control"  —  nothing on your battlefield matches, but track it ---
  if (opponentsControl) {
    // Multiplayer: applies to permanents controlled by a different player than the effect's source
    // The 3rd argument (effectCtrl) is passed by effectAppliesToPerm in engine.js.
    // If f still has a type qualifier (e.g. "creature" from "each creature target opponent controls"),
    // fold a type check into the filter so non-matching permanents are excluded.
    const oppTypeInfo = normalizeTypeWord(f);
    if (oppTypeInfo && oppTypeInfo.check === 'type') {
      return {
        fn: (p, allStates, effectCtrl) =>
          p.controller !== (effectCtrl || p.controller) && p.types.includes(oppTypeInfo.value),
        desc: `Applies to: ${oppTypeInfo.value.toLowerCase()}s opponents control`,
        isOpponentsControl: true,
      };
    }
    // Anything longer ("creature with flying", "nonland permanent") is read by the ordinary
    // filter rules once the controller words are gone.
    if (f && !/\bopponent/.test(f) && !/^permanents?$/.test(f)) {
      const inner = _buildAppliesToFromTextInner(f);
      if (inner && inner.fn && !inner.isSelf && !inner.isTargeted) {
        return {
          fn: (p, allStates, effectCtrl) =>
            p.controller !== (effectCtrl || p.controller) && inner.fn(p, allStates, effectCtrl),
          desc: `Applies to: ${f} opponents control`,
          isOpponentsControl: true,
        };
      }
    }
    return {
      fn: (p, allStates, effectCtrl) => p.controller !== (effectCtrl || p.controller),
      desc: 'Applies to: permanents opponents control',
      isOpponentsControl: true,
    };
  }

  // --- "and/or" conditions: "Elves and/or Goblins" ---
  if (f.includes(' and/or ')) {
    const parts = f.split(/\s+and\/or\s+/);
    if (parts.length === 2) {
      const a = buildAppliesToFromText(parts[0]);
      const b = buildAppliesToFromText(parts[1]);
      if (!a.isFallback && !b.isFallback) {
        return {
          fn: (...args) => a.fn(...args) || b.fn(...args),
          desc: `Applies to: ${a.desc.replace('Applies to: ', '')} OR ${b.desc.replace('Applies to: ', '')}`,
        };
      }
    }
  }

  // --- Comma-separated permanent type list (OR): "artifacts, creatures, enchantments, and lands" ---
  // In MTG oracle text, listing permanent type words separated by commas (with optional trailing "and")
  // means OR semantics — a permanent qualifies if it has ANY one of those types.
  // e.g. "Artifacts, creatures, enchantments, and lands you control have indestructible."
  // Also handles lists of creature subtypes ("Pests, Bats, Insects, Snakes, and Spiders") and
  // lists of land subtypes — the comma is the OR signal.
  if (f.includes(',')) {
    const _commaParts = f.split(/,\s*(?:and\s+|or\s+)?|\s+and\s+/).map(s => s.trim()).filter(Boolean);
    // "Shaman, Warlock, or Wizard creature" (Robe of the Archmagi): ", or" ends the list as ", and"
    // does, and a trailing "creature" is the noun of every subtype in it.
    const _lastSub = _commaParts.length >= 2 && /,\s*or\s+/.test(f) ? _commaParts[_commaParts.length - 1].match(/^([a-z'-]+)\s+creatures?$/) : null;
    if (_lastSub && !normalizeTypeWord(_lastSub[1])) _commaParts[_commaParts.length - 1] = _lastSub[1];
    if (_commaParts.length >= 2) {
      const _commaTypeInfos = _commaParts.map(p => {
        const info = normalizeTypeWord(p);
        return (info && info.check === 'type') ? info : null;
      });
      if (_commaTypeInfos.every(Boolean)) {
        const _typeVals = [...new Set(_commaTypeInfos.map(t => t.value))];
        return {
          fn: (p) => _typeVals.some(t => p.types.includes(t)),
          desc: `Applies to: ${_typeVals.map(t => t + 's').join(' OR ')}`,
        };
      }
      // Fallback: each segment is a creature subtype or land subtype (e.g. "Pests, Bats, Insects, Snakes, and Spiders")
      const _commaSubInfos = _commaParts.map(p => {
        const typeInfo = normalizeTypeWord(p);
        if (typeInfo) return null;
        const landSub = LAND_SUBTYPE_WORDS[p] || LAND_SUBTYPE_WORDS[p.replace(/s$/, '')];
        if (landSub) return { kind: 'land', value: landSub };
        // Treat as creature subtype if it singularizes to something non-empty and isn't a generic stopword
        const stopwords = ['and', 'or', 'the', 'a', 'an', 'each', 'every', 'all', 'other', 'another', 'it', 'them'];
        if (stopwords.includes(p)) return null;
        // A negated qualifier ("noncreature, non-Equipment artifact") is an AND-list of
        // restrictions on one noun, not an OR-list of subtypes — leave it to the tokenizer.
        if (/^non-/.test(p) || (/^non/.test(p) && normalizeTypeWord(p.slice(3).split(/\s+/)[0]))) return null;
        const sub = singularizeCreatureType(p);
        if (!sub) return null;
        return { kind: 'creature', value: sub };
      });
      if (_commaSubInfos.every(Boolean)) {
        const _creatureSubs = [...new Set(_commaSubInfos.filter(s => s.kind === 'creature').map(s => s.value))];
        const _landSubs = [...new Set(_commaSubInfos.filter(s => s.kind === 'land').map(s => s.value))];
        if (_creatureSubs.length > 0 && _landSubs.length === 0) {
          return {
            fn: (p) => p.types.includes('Creature') && _creatureSubs.some(s => p.subtypes.includes(s)),
            desc: `Applies to: ${_creatureSubs.join(' OR ')}`,
          };
        }
        if (_landSubs.length > 0 && _creatureSubs.length === 0) {
          return {
            fn: (p) => _landSubs.some(s => p.subtypes.includes(s)),
            desc: `Applies to: ${_landSubs.join(' OR ')} (land subtypes)`,
          };
        }
      }
    }
  }

  // --- OR conditions: "Islands and Leviathans", "Elves and Goblins" ---
  // Also handles compound filters with trailing qualifiers:
  //   "non-Equipment artifact and non-Aura enchantment with mana value 4 or greater"
  //   → the "with ..." qualifier applies to the whole compound, not just the last part
  if (f.includes(' and ') && !f.includes(' and have') && !f.includes(' and get') && !f.includes(' and gain')) {
    // Extract trailing "with mana value/power/toughness N or greater/less" before splitting
    const trailingQualifier = f.match(/\s+with\s+(?:mana\s+value|converted\s+mana\s+cost|power|toughness)\s+\d+\s+or\s+(?:greater|more|less|fewer)$/);
    const baseF = trailingQualifier ? f.substring(0, trailingQualifier.index) : f;
    const parts = baseF.split(/\s+and\s+/);
    if (parts.length === 2) {
      const a = buildAppliesToFromText(parts[0]);
      const b = buildAppliesToFromText(parts[1]);
      if (!a.isFallback && !b.isFallback) {
        let combinedFn = (...args) => a.fn(...args) || b.fn(...args);
        let combinedDesc = `${a.desc.replace('Applies to: ', '')} OR ${b.desc.replace('Applies to: ', '')}`;
        // If there was a trailing qualifier, wrap the combined filter with it
        if (trailingQualifier) {
          const qualText = trailingQualifier[0].trim();
          const mvMatch = qualText.match(/with\s+(?:mana\s+value|converted\s+mana\s+cost)\s+(\d+)\s+or\s+(greater|more|less|fewer)/);
          const pwMatch = qualText.match(/with\s+power\s+(\d+)\s+or\s+(greater|more|less|fewer)/);
          const thMatch = qualText.match(/with\s+toughness\s+(\d+)\s+or\s+(greater|more|less|fewer)/);
          const innerFn = combinedFn;
          if (mvMatch) {
            const val = parseInt(mvMatch[1]);
            const isGreater = /greater|more/.test(mvMatch[2]);
            combinedFn = (p, ...more) => innerFn(p, ...more) && (isGreater ? (p.manaValue || 0) >= val : (p.manaValue || 0) <= val);
            combinedDesc += ` with mana value ${isGreater ? val + '+' : val + '-'}`;
          } else if (pwMatch) {
            const val = parseInt(pwMatch[1]);
            const isGreater = /greater|more/.test(pwMatch[2]);
            combinedFn = (p, ...more) => innerFn(p, ...more) && p.power != null && (isGreater ? p.power >= val : p.power <= val);
            combinedDesc += ` with power ${isGreater ? val + '+' : val + '-'}`;
          } else if (thMatch) {
            const val = parseInt(thMatch[1]);
            const isGreater = /greater|more/.test(thMatch[2]);
            combinedFn = (p, ...more) => innerFn(p, ...more) && p.toughness != null && (isGreater ? p.toughness >= val : p.toughness <= val);
            combinedDesc += ` with toughness ${isGreater ? val + '+' : val + '-'}`;
          }
        }
        return {
          fn: combinedFn,
          desc: `Applies to: ${combinedDesc}`,
        };
      }
    }
  }

  // --- "creature that's a Food or a Golem" (Brenard, Ginger Sculptor): the noun in front holds
  // for every alternative. Split at "or" first, "a golem" stood alone and a Golem that is no
  // creature was reached. ---
  const thatIsOneOf = f.match(/^(.+?)\s+(?:that's|that is|that are)\s+an?\s+([a-z'-]+(?:\s+or\s+an?\s+[a-z'-]+)+)$/);
  if (thatIsOneOf) {
    const noun = buildAppliesToFromText(thatIsOneOf[1]);
    const alts = thatIsOneOf[2].split(/\s+or\s+an?\s+/).map(a => buildAppliesToFromText(a));
    if (!noun.isFallback && !noun.isSelf && !noun.isTargeted && alts.every(a => !a.isFallback && !a.isSelf && !a.isTargeted)) {
      return {
        fn: (...args) => noun.fn(...args) && alts.some(a => a.fn(...args)),
        desc: `${noun.desc} that is ${alts.map(a => a.desc.replace('Applies to: ', '')).join(' OR ')}`,
      };
    }
  }

  // --- OR with "or": "Elves or Goblins" ---
  if (f.includes(' or ') && !f.includes('more or') && !/\d+\s+or\s+(?:greater|more|less|fewer)/i.test(f)) {
    const parts = f.split(/\s+or\s+/);
    // "black or red creature" (Sootstoke Kindler): the noun belongs to both colours.
    const _colorOr = f.match(/^(white|blue|black|red|green)\s+or\s+((?:white|blue|black|red|green)\s+(.+))$/);
    if (_colorOr) parts.splice(0, 2, _colorOr[1] + ' ' + _colorOr[3], _colorOr[2]);
    if (parts.length === 2) {
      const a = buildAppliesToFromText(parts[0]);
      const b = buildAppliesToFromText(parts[1]);
      if (!a.isFallback && !b.isFallback) {
        return {
          fn: (p) => a.fn(p) || b.fn(p),
          desc: `Applies to: ${a.desc.replace('Applies to: ', '')} OR ${b.desc.replace('Applies to: ', '')}`,
        };
      }
    }
  }

  // --- Power/toughness filters: "creatures with power 4 or greater" ---
  // ("with power 3 or less" — Whalebone Glider; "with toughness 2 or less" — Goblin Kites.)
  // The filter `text` reads, narrowed by test(p) and described as "<its description> <tail>".
  const narrowed = (text, test, tail) => {
    const baseFilter = buildAppliesToFromText(text);
    return { ...(baseFilter.isOpponentsControl ? { isOpponentsControl: true } : {}), fn: Object.assign((p, ...more) => baseFilter.fn(p, ...more) && test(p), /power|toughness/.test(tail) || baseFilter.fn._byPT ? { _byPT: true } : {}), desc: `Applies to: ${baseFilter.desc.replace('Applies to: ', '')} ${tail}` };
  };
  const ptLessFilter = f.match(/^(.+?)\s+with\s+(power|toughness)\s+(-?\d+)\s+or\s+(?:less|fewer)$/);
  if (ptLessFilter) {
    const stat = ptLessFilter[2], max = parseInt(ptLessFilter[3]);
    return narrowed(ptLessFilter[1], p => p[stat] != null && p[stat] <= max, `with ${stat} ${max}-`);
  }
  const powerFilter = f.match(/^(.+?)\s+with\s+power\s+(\d+)\s+or\s+(?:greater|more)$/);
  if (powerFilter) {
    const minPower = parseInt(powerFilter[2]);
    return narrowed(powerFilter[1], p => p.power != null && p.power >= minPower, `with power ${minPower}+`);
  }
  const toughnessFilter = f.match(/^(.+?)\s+with\s+toughness\s+(\d+)\s+or\s+(?:greater|more)$/);
  if (toughnessFilter) {
    const minToughness = parseInt(toughnessFilter[2]);
    return narrowed(toughnessFilter[1], p => p.toughness != null && p.toughness >= minToughness, `with toughness ${minToughness}+`);
  }
  // --- Mana value filters: "artifacts with mana value 3 or greater" ---
  const manaValueFilter = f.match(/^(.+?)\s+with\s+(?:mana\s+value|converted\s+mana\s+cost)\s+(\d+)\s+or\s+(?:greater|more)$/);
  if (manaValueFilter) {
    const minMV = parseInt(manaValueFilter[2]);
    return narrowed(manaValueFilter[1], p => (p.manaValue || 0) >= minMV, `with mana value ${minMV}+`);
  }
  const manaValueLessFilter = f.match(/^(.+?)\s+with\s+(?:mana\s+value|converted\s+mana\s+cost)\s+(\d+)\s+or\s+(?:less|fewer)$/);
  if (manaValueLessFilter) {
    const maxMV = parseInt(manaValueLessFilter[2]);
    return narrowed(manaValueLessFilter[1], p => (p.manaValue || 0) <= maxMV, `with mana value ${maxMV}-`);
  }

  // --- "with no abilities" filter: "creatures with no abilities" ---
  const noAbilitiesFilter = f.match(/^(.+?)\s+with\s+no\s+abilit(?:y|ies)$/);
  if (noAbilitiesFilter) return narrowed(noAbilitiesFilter[1], p => p.abilities.length === 0, 'with no abilities');

  // --- Sticker filters (CR 123): "another target creature with a name sticker on it"
  // (Sword-Swallowing Seraph), "permanents you control with an art sticker" (Roxi), "target
  // creature card with a sticker on it" (Scampire). A kind of sticker or any. ---
  const stickerFilter = f.match(/^(.+?)\s+with\s+(?:a|an|one or more)\s+(?:(name|art|ability|p\/t)\s+)?stickers?(?:\s+on\s+(?:it|them|(?:target|that|those)\s+\w+))?(\s+other than .+)?$/);   // ("… other than Lineprancers")
  if (stickerFilter) {
    const kind = { name: 'name', art: 'art', ability: 'ability', 'p/t': 'pt' }[(stickerFilter[2] || '').toLowerCase()] || null;
    return narrowed(stickerFilter[1] + (stickerFilter[3] || ''), p => (p.stickers || []).some(s => !kind || s.kind === kind),
      `with ${stickerFilter[2] ? 'a ' + stickerFilter[2] + ' sticker' : 'a sticker'}`);
  }

  // --- Counter filters: "creatures with a +1/+1 counter on it/them" ---
  // (A fired ability's "it" may already read "target creature": "with a +1/+1 counter on target
  // creature" — Plaxcaster Frogling. "With a counter on it" — Hidden Hideout — is any counter.)
  const counterFilter = f.match(/^(.+?)\s+with\s+(?:(?:a|an)\s+)?(?:([\w+/-]+)\s+)?counter(?:s)?\s+on\s+(?:it|them|(?:target|that|those)\s+\w+)$/);
  if (counterFilter) {
    const counterType = counterFilter[2];
    return counterType ? narrowed(counterFilter[1], p => !!p.counters && p.counters[counterType] > 0, `with ${counterType} counters`)
      : narrowed(counterFilter[1], p => Object.values(p.counters || {}).some(v => v > 0), 'with counters');
  }
  // "target creature that player controls without an odor counter on it" (Olinda the Oblivious), "without a counter on it".
  const noCounterFilter = f.match(/^(.+?)\s+without\s+(?:(?:a|an|any)\s+)?(?:([\w+/-]+)\s+)?counters?\s+on\s+(?:it|them|(?:target|that|those)\s+\w+)$/);
  if (noCounterFilter) {
    const counterType = noCounterFilter[2];
    return counterType ? narrowed(noCounterFilter[1], p => !(p.counters && p.counters[counterType] > 0), `without ${counterType} counters`)
      : narrowed(noCounterFilter[1], p => !Object.values(p.counters || {}).some(v => v > 0), 'without counters');
  }

  // --- Keyword ability filters: "creatures with flying", "creatures with haste" ---
  // Matches "with [keyword]" where keyword is a recognized MTG keyword ability.
  // A keyword with a number counts ("with toxic" and Toxic 2 — Necrogen Rotpriest).
  const hasFilterKeyword = (p, kw) => (p.abilities || []).some(a => _abilitiesOnLine(a).some(part => {
    const line = part.toLowerCase().trim().replace(/\s+until\b.*$/, '');
    return line === kw || (line.startsWith(kw + ' ') && /^(?:\d+|x)$/.test(line.slice(kw.length + 1)));
  }));
  // "creature without flying" (High-Flying Ace).
  const withoutKeywordFilter = f.match(/^(.+?)\s+without\s+(.+)$/);
  if (withoutKeywordFilter && KEYWORD_SET.has(withoutKeywordFilter[2].toLowerCase().trim())) {
    const kw = withoutKeywordFilter[2].toLowerCase().trim();
    return narrowed(withoutKeywordFilter[1], p => !hasFilterKeyword(p, kw), `without ${kw}`);
  }
  // "colorless creature" (Forerunner of Slaughter).
  const colorlessFilter = f.match(/^colorless\s+(.+)$/);
  if (colorlessFilter) {
    const baseFilter = buildAppliesToFromText(colorlessFilter[1]);
    return {
      fn: (p, ...more) => baseFilter.fn(p, ...more) && (p.colors || []).length === 0,
      desc: `Applies to: colorless ${baseFilter.desc.replace('Applies to: ', '')}`,
    };
  }
  // "multicolored creatures" (Glass of the Guildpact), "monocolored creature".
  const colorCountFilter = f.match(/^(multicolored|monocolored)\s+(.+)$/);
  if (colorCountFilter) {
    const baseFilter = buildAppliesToFromText(colorCountFilter[2]);
    const multi = colorCountFilter[1] === 'multicolored';
    return {
      fn: (p, ...more) => baseFilter.fn(p, ...more) && (multi ? (p.colors || []).length > 1 : (p.colors || []).length === 1),
      desc: `Applies to: ${colorCountFilter[1]} ${baseFilter.desc.replace('Applies to: ', '')}`,
    };
  }
  const withKeywordFilter = f.match(/^(.+?)\s+with\s+(.+)$/);
  if (withKeywordFilter) {
    const kwCandidate = withKeywordFilter[2].toLowerCase().trim();
    // "Target creature with a morph ability" (Backslide, Master of the Veil): morph or megamorph
    // among its abilities now (a face-down creature has none).
    if (/^(?:a morph ability|morph abilities)$/.test(kwCandidate)) {
      const baseFilter = buildAppliesToFromText(withKeywordFilter[1]);
      return {
        fn: (p, ...rest) => baseFilter.fn(p, ...rest) && (p.abilities || []).some(a => /^(?:morph|megamorph)\b/i.test(String(a))),
        desc: `Applies to: ${baseFilter.desc.replace('Applies to: ', '')} with a morph ability`,
      };
    }
    if (KEYWORD_SET.has(kwCandidate)) return narrowed(withKeywordFilter[1], p => hasFilterKeyword(p, kwCandidate), `with ${kwCandidate}`);
  }

  // --- Complex multi-qualifier: "non-human artifact enchantment creatures" ---
  // Tokenize the filter and build a set of required types, subtypes, and negations
  const words = f.split(/\s+/);
  const requiredTypes = [];
  const requiredSubtypes = [];
  const requiredSupertypes = [];
  const requiredColors = [];
  const requiredTraits = [];
  const negatedTraits = [];   // "nonattacking creature" (Spider-Man, To the Rescue)
  const negatedTypes = [];
  const negatedSubtypes = [];
  const negatedSupertypes = [];
  const negatedColors = [];
  let requireNontoken = false;
  let requireToken = false;
  let requireCommander = false;
  let requireOutlaw = false;
  let requireTapped = false;
  let requireFaceDown = null; // true: "face-down", false: "face-up"
  let requireStickered = false; // "a stickered permanent" (CR 123.4)
  let requireTransformed = false; // "transformed permanents": back face up
  let requireUntapped = false;
  let baseTypeWord = null;
  let hasNegation = false;
  const FILTER_COLOR_MAP = { white: 'W', blue: 'U', black: 'B', red: 'R', green: 'G' };

  for (let i = 0; i < words.length; i++) {
    let word = words[i].replace(/,$/, ''); // strip trailing commas ("noncreature," → "noncreature")
    if (!word) continue;
    // "Target Time Lord you control" (Time Lord Regeneration), "non-Time Lord creature": a
    // creature type of several words is one subtype, as parseTypeLine keeps it.
    {
      const bare = word.replace(/^non-/i, '');
      const phrase = _typePhraseAt([bare].concat(words.slice(i + 1, i + 6)), 0);
      if (phrase) {
        if (bare !== word) { negatedSubtypes.push(phrase.type); hasNegation = true; }
        else requiredSubtypes.push(phrase.type);
        i += phrase.length - 1;
        continue;
      }
    }
    let isNeg = false;

    // Detect "non-" or "non" prefix
    if (word.startsWith('non-') || word.startsWith('non')) {
      const afterNon = word.startsWith('non-') ? word.slice(4) : word.slice(3);
      if (afterNon === 'token' || afterNon === 'tokens') { requireNontoken = true; continue; }
      if (afterNon.length > 0) {
        word = afterNon;
        isNeg = true;
        hasNegation = true;
      }
    }

    const singular = word.replace(/s$/, '');
    const typeInfo = CARD_TYPE_WORDS[word] || CARD_TYPE_WORDS[singular];
    const landSub = LAND_SUBTYPE_WORDS[word] || LAND_SUBTYPE_WORDS[singular];
    const cap = word.charAt(0).toUpperCase() + word.slice(1);

    if (typeInfo) {
      if (typeInfo.check === 'any') {
        baseTypeWord = 'any';
      } else if (isNeg) {
        negatedTypes.push(typeInfo.value);
      } else {
        // Last type word is the "base type" (e.g. "artifact enchantment creatures" — Creature is base)
        baseTypeWord = typeInfo.value;
        requiredTypes.push(typeInfo.value);
      }
    } else if (landSub) {
      if (isNeg) negatedSubtypes.push(landSub);
      else requiredSubtypes.push(landSub);
    } else if (word === 'nontoken' || singular === 'nontoken') {
      requireNontoken = true;
    } else if (word === 'token' || singular === 'token') {
      requireToken = true;
    } else if (singular === 'outlaw') {
      requireOutlaw = true;
    } else if (word === 'commander' || word === 'commanders') {
      requireCommander = true;
    } else if (['basic', 'legendary', 'snow', 'world'].includes(singular)) {
      if (isNeg) negatedSupertypes.push(cap);
      else requiredSupertypes.push(cap);
    } else if (FILTER_COLOR_MAP[singular]) {
      // Color words: "white", "blue", "black", "red", "green"
      if (isNeg) negatedColors.push(FILTER_COLOR_MAP[singular]);
      else requiredColors.push(FILTER_COLOR_MAP[singular]);
    } else if (word === 'attacking' || word === 'attackers' || word === 'attacker') {
      // Trait-based filter: creature has 'Attacking' trait (set by toggleAttacking)
      (isNeg ? negatedTraits : requiredTraits).push('Attacking');
    } else if (word === 'blocking' || word === 'blockers' || word === 'blocker') {
      // Trait-based filter: creature has 'Blocking' trait (set by toggleBlocking)
      (isNeg ? negatedTraits : requiredTraits).push('Blocking');
    } else if (word === 'enchanted') {
      requiredTraits.push('Enchanted');
    } else if (word === 'equipped') {
      requiredTraits.push('Equipped');
    } else if (word === 'fortified') {
      requiredTraits.push('Fortified');
    } else if (word === 'face-down' || word === 'face-up') {
      // "Target face-down creature" (Ixidor, Reality Sculptor; Break Open).
      requireFaceDown = word === 'face-down' ? true : false;
    } else if (word === 'transformed' && !isNeg) {
      // "Other transformed permanents you control" (Gargantuan Slabhorn), "for each transformed
      // permanent you control" (Mutagen Connoisseur).
      requireTransformed = true;
    } else if (word === 'stickered' && !isNeg) {
      // "As long as you control a stickered permanent" (Scared Stiff, CR 123.4).
      requireStickered = true;
    } else if (word === 'tapped') {
      requireTapped = true;
    } else if (word === 'untapped') {
      requireUntapped = true;
    } else {
      // Assume creature subtype
      const subtype = singularizeCreatureType(word);
      const knownGenerics = ['creature', 'permanent', 'land', 'artifact', 'enchantment',
        'a', 'an', 'the', 'each', 'every', 'all', 'those', 'these', 'that', 'also',
        'are', 'is', 'has', 'have', 'with', 'or', 'and', 'its', 'their', 'other',
        'it', 'they', 'was', 'were', 'been', 'being'];
      if (!knownGenerics.includes(singular) && !knownGenerics.includes(word)) {
        if (isNeg) negatedSubtypes.push(subtype);
        else requiredSubtypes.push(subtype);
      }
    }
  }

  // --- "nonbasic lands" / "non-basic lands" ---
  const nonMatch = f.match(/^non-?(\w+)\s+(\w+)s?$/);
  if (nonMatch && requiredTypes.length <= 1 && requiredSubtypes.length === 0 && negatedTraits.length === 0) {
    const negated = nonMatch[1].charAt(0).toUpperCase() + nonMatch[1].slice(1);
    const baseWord = nonMatch[2].toLowerCase();
    const typeInfo = CARD_TYPE_WORDS[baseWord] || CARD_TYPE_WORDS[baseWord + 's'];
    if (typeInfo && typeInfo.check === 'type' && negated.toLowerCase() !== 'token') {
      // "token" is excluded here: tokens are identified by p.isToken, not by a card type
      // named "Token". "nontoken creatures" must fall through to the nontokenMatch path.
      // Materialized creature subtypes (Changeling) participate naturally in p.subtypes.
      // A color word ("nonblack creatures") is never a type/supertype/subtype, so it must
      // be excluded by p.colors instead — otherwise the filter excludes nothing and the
      // effect wrongly applies to every permanent of that card type.
      const COLOR_LETTERS = { white: 'W', blue: 'U', black: 'B', red: 'R', green: 'G' };
      const negColor = COLOR_LETTERS[negated.toLowerCase()];
      if (negColor) {
        return {
          fn: (p) => p.types.includes(typeInfo.value) && !(p.colors || []).includes(negColor),
          desc: `Applies to: non-${negated.toLowerCase()} ${typeInfo.value}s`,
        };
      }
      return {
        fn: (p) => p.types.includes(typeInfo.value) && !p.supertypes.includes(negated) && !p.types.includes(negated) && !p.subtypes.includes(negated),
        desc: `Applies to: non-${negated} ${typeInfo.value}s`,
      };
    }
  }

  // --- "nontoken creatures" ---
  const nontokenMatch = f.match(/^nontoken\s+(\w+)s?$/);
  if (nontokenMatch && requiredSubtypes.length === 0) {
    const baseWord = nontokenMatch[1].toLowerCase();
    const typeInfo = CARD_TYPE_WORDS[baseWord] || CARD_TYPE_WORDS[baseWord + 's'];
    if (typeInfo && typeInfo.check === 'type') {
      return {
        fn: (p) => p.types.includes(typeInfo.value) && !p.isToken,
        desc: `Applies to: nontoken ${typeInfo.value}s`,
      };
    }
  }

  // If we parsed multiple qualifiers, build a composite filter
  if (requiredTypes.length > 0 || requiredSubtypes.length > 0 || requiredSupertypes.length > 0 ||
      requiredColors.length > 0 || negatedColors.length > 0 || requiredTraits.length > 0 || negatedTraits.length > 0 ||
      negatedTypes.length > 0 || negatedSubtypes.length > 0 || negatedSupertypes.length > 0 || requireNontoken || requireToken || requireCommander || requireTapped || requireUntapped || requireFaceDown !== null || requireStickered || requireTransformed) {
    const checks = [];
    const descParts = [];

    for (const t of requiredTypes) {
      checks.push((p) => p.types.includes(t));
      descParts.push(t);
    }
    for (const sup of requiredSupertypes) {
      checks.push((p) => p.supertypes.includes(sup));
      descParts.push(sup);
    }
    for (const c of requiredColors) {
      checks.push((p) => (p.colors || []).includes(c));
      descParts.push(c);
    }
    for (const c of negatedColors) {
      checks.push((p) => !(p.colors || []).includes(c));
      descParts.push(`non-${c}`);
    }
    for (const s of requiredSubtypes) {
      // All subtypes are checked uniformly: Changeling-granted creature types are
      // materialized into p.subtypes by the engine, so no flag check is needed.
      // (A word that is no type is one this reader does not know, and nothing has it. The sweep listens: _unreadWordHook, never set on the site.)
      checks.push((p) => {
        if (globalThis._unreadWordHook && _isUnknownTypeWord(s)) globalThis._unreadWordHook(s, f);
        return p.subtypes.includes(s);
      });
      descParts.push(s);
    }
    for (const t of negatedTypes) {
      checks.push((p) => !p.types.includes(t));
      descParts.push(`non-${t}`);
    }
    for (const s of negatedSubtypes) {
      checks.push((p) => !p.subtypes.includes(s));
      descParts.push(`non-${s}`);
    }
    for (const s of negatedSupertypes) {
      checks.push((p) => !p.supertypes.includes(s));
      descParts.push(`non-${s}`);
    }
    for (const trait of requiredTraits) {
      checks.push((p) => (p.traits || []).includes(trait));
      descParts.push(trait.toLowerCase());
    }
    for (const trait of negatedTraits) {
      checks.push((p) => !(p.traits || []).includes(trait));
      descParts.push(`non${trait.toLowerCase()}`);
    }
    if (requireNontoken) {
      checks.push((p) => !p.isToken);
      descParts.push('nontoken');
    }
    if (requireToken) {
      checks.push((p) => p.isToken);
      descParts.push('token');
    }
    if (requireCommander) {
      checks.push((p) => p.isCommander);
      descParts.push('commander');
    }
    if (requireOutlaw) {
      checks.push((p) => OUTLAW_CREATURE_TYPES.some(t => p.subtypes.includes(t)));
      descParts.push('outlaw');
    }
    if (requireTapped) {
      checks.push((p) => p.tapped === true);
      descParts.push('tapped');
    }
    if (requireFaceDown !== null) {
      const down = requireFaceDown;
      checks.push((p) => !!p.isFaceDown === down);
      descParts.push(down ? 'face-down' : 'face-up');
    }
    if (requireUntapped) {
      checks.push((p) => p.tapped === false);
      descParts.push('untapped');
    }
    if (requireStickered) {
      checks.push((p) => !!(p.stickers && p.stickers.length));
      descParts.push('stickered');
    }
    if (requireTransformed) {
      checks.push((p) => !!p.isTransformed);
      descParts.push('transformed');
    }

    if (checks.length > 0) {
      return {
        fn: (p) => checks.every(check => check(p)),
        desc: `Applies to: ${descParts.join(' ')}`,
      };
    }
  }

  // --- Simple single type word ---
  const singleWord = f.replace(/s$/, '');
  const typeInfo = CARD_TYPE_WORDS[f] || CARD_TYPE_WORDS[singleWord];
  if (typeInfo) {
    if (typeInfo.check === 'any') {
      return { fn: () => true, desc: 'Applies to: all permanents' };
    }
    return {
      fn: (p) => p.types.includes(typeInfo.value),
      desc: `Applies to: ${typeInfo.value}s`,
    };
  }

  // --- Simple land subtype ---
  const landSub = LAND_SUBTYPE_WORDS[f] || LAND_SUBTYPE_WORDS[singleWord];
  if (landSub) {
    return {
      fn: (p) => p.subtypes.includes(landSub),
      desc: `Applies to: ${landSub}s (land subtype)`,
    };
  }

  // "[Subtype] creatures" / "[Subtype]s" / "[Subtype] [Subtype] creatures"
  const subtypeCreatureMatch = f.match(/^(\w+)\s+creatures?$/);
  const knownGenerics = ['creature', 'permanent', 'land', 'artifact', 'enchantment'];
  if (subtypeCreatureMatch && !knownGenerics.includes(subtypeCreatureMatch[1])) {
    const sub = subtypeCreatureMatch[1];
    const maybeLand = LAND_SUBTYPE_WORDS[sub] || LAND_SUBTYPE_WORDS[sub + 's'];
    if (maybeLand) {
      return {
        fn: (p) => p.subtypes.includes(maybeLand),
        desc: `Applies to: ${maybeLand}s (land subtype)`,
      };
    }
    const subtype = singularizeCreatureType(sub);
    return {
      fn: (p) => p.types.includes('Creature') && p.subtypes.includes(subtype),
      desc: `Applies to: ${subtype} creatures`,
    };
  }

  // Bare subtype word: "elves", "zombies", "merfolk"
  // Use the full word for singularization (irregular plurals like "elves" need the full form)
  if (f.match(/^\w+$/) && !knownGenerics.includes(f) && !knownGenerics.includes(f.replace(/s$/, ''))) {
    const maybeLand = LAND_SUBTYPE_WORDS[f] || LAND_SUBTYPE_WORDS[f.replace(/s$/, '')];
    if (maybeLand) {
      return {
        fn: (p) => p.subtypes.includes(maybeLand),
        desc: `Applies to: ${maybeLand}s (land subtype)`,
      };
    }
    // Batches and token-ness are not subtypes: "outlaws you control", "tokens you control"
    if (f === 'outlaws' || f === 'outlaw') {
      return {
        fn: (p) => OUTLAW_CREATURE_TYPES.some(t => p.subtypes.includes(t)),
        desc: 'Applies to: outlaws',
      };
    }
    if (f === 'tokens') {
      return { fn: (p) => !!p.isToken, desc: 'Applies to: tokens' };
    }
    const subtype = singularizeCreatureType(f);
    return {
      fn: (p) => p.types.includes('Creature') && p.subtypes.includes(subtype),
      desc: `Applies to: ${subtype} creatures`,
    };
  }

  return {
    fn: (p) => p.types.includes('Creature'),
    desc: 'Applies to: all creatures',
    isFallback: true,
  };
}

function parseBecomesType(text) {
  const t = text.trim().replace(/\.$/, '');

  // Special case: "all basic land types" or "every basic land type" -> all 5 subtypes
  if (/\ball\s+basic\s+land\s+types?\b/i.test(t) || /\bevery\s+basic\s+land\s+type\b/i.test(t)) {
    return { types: ['Land'], subtypes: ['Plains', 'Island', 'Swamp', 'Mountain', 'Forest'], isLandSubtype: true, grantedAbilities: [] };
  }
  // "This land is every nonbasic land type" (Planar Nexus): the land subtypes other than the
  // basic ones, read from TypeCatalog as the effect applies, so a new one needs no update.
  if (/\b(?:all|every)\s+nonbasic\s+land\s+types?\b/i.test(t)) {
    return { types: [], subtypes: [], isLandSubtype: true, gainsAllLandTypes: true, nonbasicOnly: true, grantedAbilities: [] };
  }
  if (/\b(?:all|every)\s+land\s+types?\b/i.test(t)) {
    return { types: [], subtypes: [], isLandSubtype: true, gainsAllLandTypes: true, grantedAbilities: [] };
  }
  if (/\b(?:all|every)\s+creature\s+types?\b/i.test(t)) {
    // "a 2/2 creature with all creature types" (Mutavault): what stands before "with" is still read.
    const withAll = t.match(/^(.*\S)\s+with\s+all\s+creature\s+types$/i);
    if (withAll) return Object.assign(parseBecomesType(withAll[1]), { gainsAllCreatureTypes: true });
    return { types: [], subtypes: [], isLandSubtype: false, gainsAllCreatureTypes: true, grantedAbilities: [] };
  }

  // Split on "with" to separate type info from granted abilities.
  // "1/1 green Insect creature with flying and trample" -> types+subtypes | abilities
  const withIdx = t.search(/\bwith\b/i);
  const typePart = withIdx >= 0 ? t.substring(0, withIdx).trim() : t;
  const withPart = withIdx >= 0 ? t.substring(withIdx + 4).trim() : '';

  const words = _joinTypePhrases(typePart.match(/\S+/g) || []);   // a type of several words is one
  const types = [];
  const subtypes = [];
  const supertypes = [];
  let isLandSubtype = false;
  const grantedAbilities = [];

  // CR 205.4: supertypes ("legendary Soldier", "basic Forest", "snow land").
  const SUPERTYPE_WORDS = { legendary: 'Legendary', basic: 'Basic', snow: 'Snow', world: 'World' };

  for (const word of words) {
    const w = word.toLowerCase();
    if (['a', 'an', 'the', 'and', 'that', 'are', 'is', 'it', 'they'].includes(w)) continue;
    if (/^\d+\/\d+$/.test(w)) continue;
    if (/^\d+$/.test(w)) continue;
    if (SUPERTYPE_WORDS[w]) { if (!supertypes.includes(SUPERTYPE_WORDS[w])) supertypes.push(SUPERTYPE_WORDS[w]); continue; }
    const ct = CARD_TYPE_WORDS[w];
    if (ct && ct.check === 'type') { types.push(ct.value); continue; }
    const ls = LAND_SUBTYPE_WORDS[w];
    if (ls) { subtypes.push(ls); isLandSubtype = true; continue; }
    const cap = word.charAt(0).toUpperCase() + word.slice(1).toLowerCase();
    // (A type as printed is one whatever English word it also is, and may be a single letter: Q.)
    if (TypeCatalog.officialCreatureTypes.has(word) || cap.length > 1 && !['In', 'To', 'Of', 'Their', 'Its', 'Other', 'Still', 'Also',
        'Addition', 'Types', 'Type', 'All', 'Each', 'Every', 'Basic', 'Nonbasic',
        'Non', 'Control', 'You', 'Your', 'Colors', 'Color', 'Mana', 'Any',
        'Has', 'Have', 'Gains', 'Gain', 'Gets', 'Get', 'Loses', 'Lose',
        'Abilities', 'Ability', 'Plus', 'Except', 'But', 'Not', 'No',
        'They', 'Them', 'These', 'Those', 'This', 'That', 'Same',
        'Colorless', 'White', 'Blue', 'Black', 'Red', 'Green',
        'Named', 'Called', 'Chosen', 'Target',
        // Keyword abilities should not be treated as subtypes
        'Flying', 'Lifelink', 'Deathtouch', 'Menace', 'Trample', 'Vigilance',
        'Haste', 'Hexproof', 'Indestructible', 'Reach', 'Defender', 'Flash',
        'Fear', 'Intimidate', 'Shroud', 'Wither', 'Infect', 'Prowess',
        'Ward', 'Shadow', 'Horsemanship', 'Undying', 'Persist', 'Decayed',
        'First', 'Double', 'Strike', 'Protection', 'From',
        'Commander', 'Commanders'].includes(cap)) {
      const singular = singularizeCreatureType(word);
      if (!subtypes.includes(singular)) subtypes.push(singular);
    }
  }
  if (isLandSubtype && !types.includes('Land')) {
    types.push('Land');
  }

  // Parse abilities from "with [abilities]" portion
  if (withPart) {
    if (/^no\s+abilit/i.test(withPart)) {
      grantedAbilities.push('__NO_ABILITIES__'); // sentinel for "with no abilities"
    } else {
      // Extract quoted abilities (allow apostrophes inside)
      const quotedMatch = withPart.match(/[""\u201c]((?:[^""\u201d]|'(?!(?:\s|$|,)))*)[""\u201d]/g);
      if (quotedMatch) {
        for (const q of quotedMatch) {
          grantedAbilities.push(q.replace(/^[""\u201c]|[""\u201d]$/g, '').trim());
        }
      }
      // Keyword abilities: "with flying, vigilance, and first strike"
      const kwText = withPart.replace(/[""\u201c](?:[^""\u201d]|'(?!(?:\s|$|,)))*[""\u201d]/g, '').trim();
      if (kwText) {
        // Handle "base power and toughness X/Y" — not an ability
        const cleaned = kwText.replace(/base\s+power\s+and\s+toughness\s+\d+\/\d+/i, '')
                              .replace(/power\s+and\s+toughness\s+\d+\/\d+/i, '').trim();
        if (cleaned) {
          const parts = cleaned.split(/\s*,\s*|\s+and\s+/i).filter(Boolean);
          for (const p of parts) {
            const trimmed = p.trim();
            if (trimmed) {
              // Capitalize each word: "first strike" — "First Strike"
              const capitalized = trimmed.split(' ').map(w => w.charAt(0).toUpperCase() + w.slice(1)).join(' ');
              grantedAbilities.push(capitalized);
            }
          }
        }
      }
    }
  }

  // Validate subtypes against Scryfall's TypeCatalog: filter out words that aren't
  // real MTG subtypes. This catches parser noise like "that's" or other misidentified words.
  const validatedSubtypes = TypeCatalog.loaded
    ? [...new Set(subtypes)].filter(s => TypeCatalog.classifySubtype(s) !== 'unknown')
    : [...new Set(subtypes)];

  return { types: [...new Set(types)], subtypes: validatedSubtypes, supertypes: [...new Set(supertypes)], isLandSubtype, grantedAbilities };
}
/* What an "Enchant …" line asks beyond card types and subtypes (buildAuraRestriction): colour,
   supertype, who controls it, tapped, modified, "without flying", "with power 3 or less" ("Enchant
   red or green creature", "Enchant creature you don't control", "Enchant tapped creature"). Read
   as "target <words>" by the filter reader every target restriction uses, and called the same
   way: fn(restrictionState, states, sourceController). The attach picker checks it beside
   buildAuraRestriction's test; null when the words name no permanent. */
// "Enchant creature with another Aura attached to it" (Daybreak Coronet): a rule about the board,
// checked by the attach picker (permanent._enchantNeedsOtherAura), not a subtype the creature has.
const ENCHANT_OTHER_AURA_RE = /\s+with another Aura attached to it\.?$/i;
function buildEnchantTargetRestriction(enchantTarget) {
  const words = String(enchantTarget || '').trim().replace(ENCHANT_OTHER_AURA_RE, '').replace(/\.$/, '');
  // "Enchant creature card in a graveyard" (Animate Dead): on the battlefield the Aura is on the
  // creature it returned, so only the type test applies.
  if (!words || /\b(?:cards?|graveyards?|hand|library)\b/i.test(words)) return null;
  const built = buildAppliesToFromText('target ' + words);
  return built && built.fn && !built.isSelf ? built.fn : null;
}
/* Build an aura restriction function from "Enchant [type(s)]" text.
   Supports any combination of permanent types joined by "or", "and/or", or commas.
   Handles negation: "nonland permanent" = any permanent that is NOT a Land.
   Returns null if the target cannot be a battlefield permanent (e.g. "player"). */
function buildAuraRestriction(enchantTarget) {
  const t = enchantTarget.replace(ENCHANT_OTHER_AURA_RE, '').toLowerCase();
  if (/\bplayer\b/.test(t) && !/\b(creature|artifact|planeswalker|enchantment|land|permanent)\b/.test(t)) {
    return null; // player-only auras have no permanent-targeting restriction; UI handles player picker
  }
  // Detect "non[type] permanent" patterns: "nonland permanent", "noncreature permanent", etc.
  const NON_TYPE_MAP = { nonland: 'Land', noncreature: 'Creature', nonartifact: 'Artifact',
    nonenchantment: 'Enchantment', nonplaneswalker: 'Planeswalker' };
  const excludedTypes = [];
  for (const [word, type] of Object.entries(NON_TYPE_MAP)) {
    if (t.includes(word)) excludedTypes.push(type);
  }
  // Detect "non[color] creature/permanent" patterns: "nonblack creature", "nonwhite permanent", etc.
  const NON_COLOR_MAP = { nonwhite: 'W', nonblue: 'U', nonblack: 'B', nonred: 'R', nongreen: 'G' };
  const excludedColors = [];
  for (const [word, color] of Object.entries(NON_COLOR_MAP)) {
    if (t.includes(word)) excludedColors.push(color);
  }
  if (/\bpermanent\b/.test(t)) {
    if (excludedTypes.length > 0 || excludedColors.length > 0) {
      return (p) => !excludedTypes.some(ex => p.types.includes(ex))
        && !excludedColors.some(ec => (p.colors || []).includes(ec));
    }
    return () => true;
  }
  // Handle "or" disjunction: "creature or Vehicle", "artifact or enchantment"
  if (/\bor\b/.test(t) && !excludedTypes.length && !excludedColors.length) {
    const orParts = t.split(/\s+or\s+/).map(s => s.trim()).filter(Boolean);
    if (orParts.length >= 2) {
      const subRestrictions = orParts.map(part => buildAuraRestriction(part)).filter(Boolean);
      if (subRestrictions.length >= 2) {
        return (p) => subRestrictions.some(r => r(p));
      }
      if (subRestrictions.length === 1) return subRestrictions[0];
    }
  }
  // Collect all type keywords present in the target string
  const TYPE_CHECKS = [
    ['Creature',     /\bcreature\b/],
    ['Artifact',     /\bartifact\b/],
    ['Enchantment',  /\bench[a-z]*ment\b/],
    ['Land',         /\bland\b/],
    ['Planeswalker', /\bplaneswalker\b/],
    ['Battle',       /\bbattle\b/],
  ];
  const required = TYPE_CHECKS.filter(([, rx]) => rx.test(t)).map(([type]) => type);
  // Remove types that appear in "non" form (e.g. "nonland" matched Land but we don't want to require it)
  const filtered = required.filter(r => !excludedTypes.includes(r));
  
  // Check for subtype-based restrictions: "Enchant Human", "Enchant Vehicle", "Enchant Goblin", etc.
  // Extract words from the enchant target that aren't card types, non-prefixes, or articles
  const SKIP_WORDS = new Set(['a', 'an', 'the', 'or', 'and', 'with', 'you', 'control',
    'creature', 'artifact', 'enchantment', 'land', 'planeswalker', 'permanent', 'battle',
    'nonland', 'noncreature', 'nonartifact', 'nonenchantment', 'nonplaneswalker',
    'nonwhite', 'nonblue', 'nonblack', 'nonred', 'nongreen', 'player', 'opponent']);
  const words = t.split(/\s+/);
  const requiredSubtypes = [];
  for (const word of words) {
    const clean = word.replace(/[^a-z]/g, '');
    if (!clean || SKIP_WORDS.has(clean)) continue;
    // Skip color words
    if (['white', 'blue', 'black', 'red', 'green'].includes(clean)) continue;
    // Check if it could be a subtype (creature type, land type, etc.)
    const capWord = clean.charAt(0).toUpperCase() + clean.slice(1);
    // Check known creature types
    if (TypeCatalog.creatureTypes.size > 0) {
      if (TypeCatalog.creatureTypes.has(capWord)) {
        requiredSubtypes.push(capWord);
        continue;
      }
      // Also try singularized form
      const singular = singularizeCreatureType(clean);
      if (TypeCatalog.creatureTypes.has(singular)) {
        requiredSubtypes.push(singular);
        continue;
      }
    }
    // Check known land types
    if (TypeCatalog.landTypes.has(capWord)) {
      requiredSubtypes.push(capWord);
      continue;
    }
    // Artifact and enchantment types
    if (TypeCatalog.artifactTypes.has(capWord) || TypeCatalog.enchantmentTypes.has(capWord)) {
      requiredSubtypes.push(capWord);
      continue;
    }
    // If the word isn't a known type and isn't in the skip list, treat it as a potential subtype
    // This handles future creature types and edge cases
    if (!filtered.length && capWord.length > 2 && /^[A-Z][a-z]+$/.test(capWord)) {
      requiredSubtypes.push(capWord);
    }
  }
  
  if (!filtered.length && !excludedTypes.length && !excludedColors.length && !requiredSubtypes.length) return null;
  // Build combined restriction
  const checks = [];
  if (filtered.length === 1) {
    checks.push((p) => p.types.includes(filtered[0]));
  } else if (filtered.length > 1) {
    checks.push((p) => filtered.some(type => p.types.includes(type)));
  } else if (excludedTypes.length > 0) {
    checks.push((p) => !excludedTypes.some(ex => p.types.includes(ex)));
  }
  if (excludedColors.length > 0) {
    checks.push((p) => !excludedColors.some(ec => (p.colors || []).includes(ec)));
  }
  if (requiredSubtypes.length > 0) {
    checks.push((p) => requiredSubtypes.every(st => (p.subtypes || []).includes(st)));
  }
  if (checks.length === 0) return null;
  if (checks.length === 1) return checks[0];
  return (p) => checks.every(check => check(p));
}

/* The "if" that follows a trigger's condition (CR 603.4): "At the beginning of combat on your turn, if you control your commander, …". The
   trigger as printed -> { words: "you control your commander", rest: what the ability then does }, or null. A comma inside the condition
   ("if you control an artifact, a creature, or a land, …") does not end it. */
function _triggerHeadLine(fullText) {
  const head = String(fullText || '').split('\n')[0];   // (A modal one ends "choose one —", which is no ability word's dash.)
  return _stripAbilityWord(_modalTriggerHeader(head) || head);
}
function _triggerIfClause(fullText) {
  const line = _triggerHeadLine(fullText);
  const comma = _triggerConditionCommaIndex(line);
  // ("When Tom, Bert, and William die, if they were a creature, …": one card.)
  const one = /^when(?:ever)? [^,]*\bdie$/i.test(line.slice(0, comma)) ? line.slice(comma + 1).trim().replace(/^if they (?:were|are) (?=an?\b)/i, 'if it was ') : line.slice(comma + 1).trim();
  return comma < 0 ? null : _leadingIfClause(one);
}
function _leadingIfClause(text) {
  if (!/^if\s/i.test(text)) return null;
  let end = text.indexOf(',');
  while (end >= 0 && (/\bnon-?\w+$/i.test(text.slice(0, end)) || /^\s+(?:(?:an?|another|two or more) [\w' -]+,|(?:and|or|and\/or)\s|[\w'-]+, (?:and|or) )/i.test(text.slice(end + 1)))) {
    const next = text.indexOf(',', end + 1);
    if (next < 0) break;
    end = next;
  }
  return end < 0 ? null : { words: text.slice(3, end).trim(), rest: text.slice(end + 1).trim() };
}
/* A condition's words read by the parser's own reader, for the permanent that has the ability: (state, allStates) => bool, or null. */
function _readBoardCondition(words, sourcePermId) {
  const src = Battlefield.getPermById(sourcePermId);
  if (!src) return null;
  return parseCardEffects({ id: sourcePermId, name: src.name, _conditionWords: words,
    owner: src.owner, controller: src.controller || src.owner, printedTypes: [], printedSupertypes: [], printedSubtypes: [], printedAbilities: [], printedColors: [],
    oracleText: '', counters: {} }, { name: src.name, type_line: '', oracle_text: '' });
}
/* The "if" of a combat trigger, read off the combat on the board: true, false, or null where no combat says it, or the creatures it may be about
   disagree. "That player" is the player attacked, "that creature" the one this creature blocks:
     "Whenever a creature you control attacks a player, if no other creatures are attacking that player" (Jin Sakai)
     "Whenever a creature attacks one of your opponents, if that player is the monarch" (M'Baku)
     "Whenever this creature attacks a player, if no opponent has more life than that player" (Agent of the Shadow Thieves)
     "Whenever this creature blocks a creature, if at least one other Wall creature is blocking that creature and no non-Wall creatures are …" */
function _combatIf(line, words, sourcePermId, states) {
  const own = states.get(sourcePermId), you = own && own.controller;
  const walls = /^at least one other ([\w'-]+) creature is blocking that creature and no non-\1 creatures are blocking that creature$/i.exec(words);
  if (walls) {
    if (!own || !(own.traits || []).includes('Blocking') || !own.blockingId) return null;
    const with_ = [...states].filter(([id, st]) => id !== sourcePermId && (st.traits || []).includes('Blocking') && st.blockingId === own.blockingId);
    return with_.length > 0 && with_.every(([, st]) => (st.subtypes || []).some(s => s.toLowerCase() === walls[1].toLowerCase()));
  }
  const who = /^when(?:ever)? (this creature|(?:a|another) creature( you control)?) attacks (a player|one of your opponents|an opponent),/i.exec(line);
  const test = /^no other creatures are attacking that player$/i.test(words) ? (at, id) => ![...states].some(([o, st]) => o !== id && (st.traits || []).includes('Attacking') && _attackedPlayerId(st) === at)
    : /^that player is the monarch$/i.test(words) ? (at) => (Battlefield.players || []).some(p => p.id === at && p.gameState && p.gameState.isMonarch)
    : /^no opponent has more life than that player$/i.test(words) ? (at) => {
      const life = (p) => { const n = parseInt((p && p.gameState || {}).currentLife, 10); return isNaN(n) ? 20 : n; };
      return !(Battlefield.players || []).some(p => p.id !== you && life(p) > life(Battlefield.players.find(q => q.id === at)));
    } : null;
  if (!who || !test) return null;
  const self = /^this/i.test(who[1]);
  const said = [...states].filter(([id, st]) => (st.traits || []).includes('Attacking') && (self ? id === sourcePermId : !who[2] || st.controller === you))
    .map(([id, st]) => [_attackedPlayerId(st), id]).filter(([at]) => at && (/^a player$/i.test(who[3]) || at !== you)).map(([at, id]) => test(at, id));
  return said.length && said.every(v => v === said[0]) ? said[0] : null;
}
/* What a trigger's "if" says now: { words, holds: true | false | null }, null when the board does not show it (the fired ability then asks);
   or null when the trigger has none. "It" is the permanent the trigger is about: the source, what the source is attached to, or another
   permanent, which only the player knows. */
function triggerIf(sourcePermId, fullText, states) {
  const clause = _triggerIfClause(fullText);
  if (!clause) return null;
  const line = _triggerHeadLine(fullText), own = states.get(sourcePermId);
  // ("a creature named Keeper of Kookus": the card's own name inside another, written "this card" in its text.)
  const words = clause.words.replace(/\b(named [^,]*?)this card\b/i, (m, a) => a + ((Battlefield.getPermById(sourcePermId) || {}).name || 'this card'));
  const about = /^when(?:ever)? (?:enchanted|equipped|fortified) /i.test(line) ? 'attached'
    : /^when(?:ever)? this \w+ or another /i.test(line) ? 'other'   // (Cass: whichever of them died.)
    : /^(?:at |when(?:ever)? (?:this |he |she |it ))/i.test(line) ? 'source' : 'other';
  // ("Whenever a permanent you control is turned face up, if it's a creature, it gets +2/+2": the pick offers creatures.)
  if (about === 'other' && /^it(?:'s| is) an? (?:creature|permanent)$/i.test(words)) return { words, holds: true };
  if (/^(?:it(?:'s| is)|this \w+ is) (?:in the command zone or )?on the battlefield$/i.test(words)) return { words, holds: true };
  // (Turf War: the pick offers only the lands with the counter.)
  if (/^that player controls one or more \w+ with [\w-]+ counters on them$/i.test(words) && /\bgains control of one of those\b/i.test(clause.rest)) return { words, holds: true };
  // ("If a player has more life than each other player", Wild Dogs: nobody when two are tied.)
  const most = /^a player (?:has|controls) more /i.test(words) && _playerNamedByMost(words);
  if (most) return { words, holds: _playersWithMost(most.what, states, most.least).length === 1 };
  // ("If two or more players have lost the game", Hot Pursuit: those taken off the board. Asked while nobody has been.)
  const lost = Battlefield.leftPlayers.length && /^(an?|one|two|three) (?:or more )?players? ha(?:s|ve) lost the game$/i.exec(words);
  if (lost) return { words, holds: Battlefield.leftPlayers.length >= (/^an?$/i.test(lost[1]) ? 1 : _parseWordNumber(lost[1])) };
  const inCombat = _combatIf(line, words, sourcePermId, states);
  if (inCombat !== null) return { words, holds: inCombat };
  // Another object, or a player named before: only who fires it knows which.
  if (/\b(?:they|their|them|that (?:player|creature|permanent|land|artifact|spell|card|ability))\b/i.test(words)
    || (about === 'other' && /\b(?:it|its|it's|he|she|his|her|he's|she's)\b/i.test(words))) return { words, holds: null };
  if (about !== 'attached') {
    const v = _evaluateTriggerCondition(words, own);
    if (v === true || v === false) return { words, holds: v };
  }
  // ("When this creature dies, if it wasn't a Demon", "if it had a -1/-1 counter on it": it is still on the board as the ability is fired.)
  // (Not "it was kicked", "it wasn't cast": what the board shows is only what it is and has.)
  const now = words.replace(/\b(?:he|she|it)(?:'s| is)\b/gi, 'it is').replace(/\b(?:he|she|it) (?:isn't|is not)\b/gi, "it isn't")
    .replace(/\b(?:he|she|it) was (?=an? |(?:enchanted|equipped|attacking|blocking|tapped|untapped|modified|suspected)\b)/gi, 'it is ')
    .replace(/\b(?:he|she|it) wasn't (?=an? |(?:enchanted|equipped|attacking|blocking|tapped|untapped|modified|suspected)\b)/gi, "it isn't ")
    .replace(/\b(?:he|she|it) had\b/gi, 'it has').replace(/^your team controls\b/i, 'you control').replace(/^you don't control an?\b/i, 'you control no');
  // "If you attacked with exactly one other creature this combat" (Creepy Puppeteer): the creatures its controller attacks with now.
  const others = /^you attacked with exactly (one|two|three) other creatures? this combat$/i.exec(now);
  if (others && own) return { words, holds: [...states].filter(([id, st]) => id !== sourcePermId && st.controller === own.controller && (st.traits || []).includes('Attacking')).length === WORD_TO_NUM[others[1].toLowerCase()] };
  // (Cast, kicked, crewed: how it came to be there is only known to the player.)
  if (/\b(?:kicked|cast|bargained|crewed)\b/i.test(now)) return { words, holds: null };
  const readWords = (w) => { try { return _readBoardCondition(w, sourcePermId); } catch (e) { return null; } };
  let read = readWords(now);
  const not = !read && /^it isn't (.+)$/i.exec(now), inner = not && readWords('it is ' + not[1]);
  if (inner) read = (s, all) => !inner(s, all);
  const subject = about === 'attached' ? states.get(Battlefield._attachedOfSource(sourcePermId)) : own;
  if (about === 'attached' && !subject) return { words, holds: false };
  if (!read || !subject) return { words, holds: null };
  return { words, holds: !!read(subject, _permanentStates(states)) };
}

/* Evaluate a simple condition from a triggered ability's "if [condition]," prefix at fire time.
   Returns true/false if the condition is known and evaluable, null if unknown (don't block). */
function _evaluateTriggerCondition(condText, sourceState) {
  const ct = condText.toLowerCase().trim();
  const traits = sourceState ? (sourceState.traits || []) : [];
  // "Your turn", "you're the monarch": the game state of the source's controller, not of the
  // player whose tab is open.
  const gs = (() => {
    const pl = sourceState && (Battlefield.players || []).find(p => p.id === sourceState.controller);
    return pl && pl.gameState ? pl.gameState : (Battlefield.gameState || null);
  })();
  // A graveyard condition ("if there are seven or more cards in your graveyard": Crypt Feaster),
  // as the ability resolves, now: "your" is the source's controller.
  if (/^this [\w-]+ attacked this combat$/.test(ct) && sourceState) return traits.includes('Attacking');   // (Tolsimir, Midnight's Light)
  const gy = _graveyardCondition(ct);
  if (gy) return gy((sourceState && sourceState.controller) || Battlefield.activePlayerId, sourceState, null);
  if (/\bis monstrous\b/.test(ct)) return traits.includes('Monstrous');
  if (/\bisn'?t monstrous\b|\bis not monstrous\b/.test(ct)) return !traits.includes('Monstrous');
  if (/\b(?:is|it's) renowned\b/.test(ct)) return traits.includes('Renowned');
  if (/\bisn'?t renowned\b|\bis not renowned\b/.test(ct)) return !traits.includes('Renowned');
  if (/^(?:this creature|it)(?: is|'s) suspected$/.test(ct)) return traits.includes('Suspected');
  if (/\bis saddled\b/.test(ct)) return traits.includes('Saddled');
  if (/\bisn'?t saddled\b|\bis not saddled\b/.test(ct)) return !traits.includes('Saddled');
  if (/\bis crewed\b/.test(ct)) return traits.includes('Crewed');
  if (/\bisn'?t crewed\b|\bis not crewed\b/.test(ct)) return !traits.includes('Crewed');
  if (/\b(?:it(?:'s| is)\s+your\s+turn|during\s+your\s+turn|on\s+your\s+turn)\b/.test(ct)) return gs ? gs.isYourTurn : null;
  if (/\b(?:it(?:'s| is)\s+not\s+your\s+turn|not\s+your\s+turn)\b/.test(ct)) return gs ? !gs.isYourTurn : null;
  if (/\byou\s+have\s+the\s+initiative\b/.test(ct)) return gs ? !!gs.hasInitiative : null;
  if (/\byou\s+have\s+the\s+city's\s+blessing\b/.test(ct)) return gs ? !!gs.hasCityBlessing : null;
  if (/\byou(?:'re| are)\s+the\s+monarch\b/.test(ct)) return gs ? !!gs.isMonarch : null;
  // "if defending player has two or fewer cards in hand" (Reaper of Night): the hand of the
  // player the source is attacking, as the trigger resolves (now); nobody's when it is not
  // attacking. (_addAbilityPseudo strips the clause from the fired text, so it is read only here.)
  const handMatch = ct.match(/\bdefending player has (no|(\w+) or (fewer|less|more|greater)) cards? in (?:their )?hand\b/);
  if (handMatch) {
    const k = handMatch[1] === 'no' ? 0 : (WORD_TO_NUM[handMatch[2]] !== undefined ? WORD_TO_NUM[handMatch[2]] : parseInt(handMatch[2], 10));
    if (isNaN(k)) return null;
    const pl = Battlefield.getPlayer(_attackedPlayerId(sourceState));
    if (!pl || !pl.gameState) return false;
    const n = pl.gameState.handSize || 0;
    return handMatch[1] === 'no' ? n === 0 : /^(?:fewer|less)$/.test(handMatch[3]) ? n <= k : n >= k;
  }
  // "if this creature is tapped" (the Survival cycle, Mana Vault, Kalamax), "if this artifact is
  // untapped" (Howling Mine, Genesis Chamber): the card's own Tap and Attacking toggles. Only a
  // subject that is the card itself ("this <word>", "it", its name or short name), never
  // "enchanted creature is untapped" (Narcolepsy), which is about another permanent.
  const selfStateMatch = ct.match(/^(.+?)\s+(?:is|'s)\s+(not\s+)?(tapped|untapped|attacking)$|^(.+?)\s+isn't\s+(tapped|untapped|attacking)$/);
  if (selfStateMatch && sourceState) {
    const subj = (selfStateMatch[1] || selfStateMatch[4]).trim();
    const negated = !!(selfStateMatch[2] || selfStateMatch[4]);
    const word = selfStateMatch[3] || selfStateMatch[5];
    const name = String(sourceState.name || '').toLowerCase().replace(/’/g, "'");
    const shortNames = [name, name.split(',')[0].trim(), name.split(/[\s,]/)[0]].filter(n => n.length > 2);
    const isSelf = /^(?:this\s+[a-z]+|it|~)$/.test(subj) || shortNames.includes(subj);
    if (isSelf) {
      const tapped = !!sourceState.tapped || traits.includes('Tapped');
      const holds = word === 'tapped' ? tapped : word === 'untapped' ? !tapped : traits.includes('Attacking');
      return negated ? !holds : holds;
    }
  }
  // "if you control another creature named Faerie Miscreant", "four or more creatures named
  // Biovisionary": the source's controller's permanents of that name, as the trigger resolves.
  const namedMatch = ct.match(/^you control (another |an? |(\w+) or more )(creature|artifact|enchantment|land|planeswalker|permanent)s? named (.+)$/);
  if (namedMatch && sourceState) {
    const k = namedMatch[2] ? (WORD_TO_NUM[namedMatch[2]] !== undefined ? WORD_TO_NUM[namedMatch[2]] : parseInt(namedMatch[2], 10)) : 1;
    if (isNaN(k)) return null;
    const kind = namedMatch[3], kindName = kind.charAt(0).toUpperCase() + kind.slice(1);
    const fits = s => !s.isEmblem && s.controller === sourceState.controller &&
      _stateHasName(s, namedMatch[4]) &&
      (kind === 'permanent' || (s.types || []).includes(kindName));
    let n = 0;
    for (const [, s] of Battlefield.getAllFinalStates()) if (fits(s)) n++;
    // "another": the source is not one of them.
    if (namedMatch[1] === 'another ' && fits(sourceState)) n--;
    return n >= k;
  }
  // "if she was a nonland creature" (Princess Yue): only qualifies while the source is
  // a creature that isn't a land. Once she's already a land, the trigger does nothing.
  if (/\bnonland\s+creature\b/.test(ct)) {
    const types = sourceState ? (sourceState.types || []) : [];
    return types.includes('Creature') && !types.includes('Land');
  }
  return null; // unknown condition — don't block firing
}
