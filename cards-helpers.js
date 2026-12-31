/* cards-helpers.js — small misc helpers used across the cards modules. */

/* Strip MTG reminder text (text in parentheses) from oracle text.
   Lines that become empty after stripping are removed. */
function _stripReminderText(text) {
  return (text || '').split('\n').map(line => line.replace(/\([^)]+\)/g, '').replace(/\s+/g, ' ').trim()).filter(Boolean).join('\n');
}

/* Upper-cases the first letter of a sentence that is shown, and nothing else ("+1/+1", "{T}: ..." stay as they are). */
function capitalizeFirst(str) { return str == null ? str : String(str).charAt(0).toUpperCase() + String(str).slice(1); }

function _parseWordNumber(word) {
  const map = { one: 1, once: 1, two: 2, twice: 2, three: 3, thrice: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10 };
  const n = map[word.toLowerCase()];
  if (n) return n;
  const parsed = parseInt(word, 10);
  return isNaN(parsed) ? 1 : parsed;
}

/* An ability word or flavor word and its dash at the start of a line ("Landfall — "). A period ends a sentence, so "… you may
   sacrifice it. When you do, choose one —" has none, but these are part of one: an ellipsis ("... Catch —", Captain America, First
   Avenger) and a period after a word in capitals ("I. AM. TALKING! —", The Eleventh Doctor). */
const _ABILITY_WORD = '^(?:[^{\\n.;"\\u2014]|\\.{3}|\\b[A-Z]+\\.(?=[^\\S\\n]+[A-Z]))+\\u2014';
const _ABILITY_WORD_RE = new RegExp(_ABILITY_WORD + '\\s*');
const _ABILITY_WORD_LINES_RE = new RegExp(_ABILITY_WORD + '[^\\S\\n]*', 'gm');
function _stripAbilityWord(text) { return String(text || '').replace(_ABILITY_WORD_RE, ''); }

/* For triggered/activated abilities, "this creature"/"it" parsed as selfTarget
   gets converted to an untargeted targeted effect by the spell post-processor.
   Pin those effects back to the source permanent so they auto-apply without a dropdown. */
function _pinAbilityEffectsToSource(effects, sourcePermId) {
  for (const eff of effects) {
    // An effect with a target restriction ("target Cat you control") needs the user to pick via the dropdown.
    if (eff.scope === 'targeted' && !eff.selfTarget && !eff.targetId && (!eff.targetIds || eff.targetIds.length === 0) && !eff.targetRestriction) {
      eff.targetId = sourcePermId;
      eff._autoTargetSource = true; // suppress target dropdown in UI
    }
  }
}

/* The attackers a trigger's condition names, as the subject of a sentence ("they", "those creatures"), or null: "Whenever one or more
   creatures attack one of your opponents or a planeswalker they control" → "creatures attacking your opponents", "Whenever one or more
   creatures attack you" → "creatures attacking you", "Whenever one or more Elves you control attack" → "attacking Elves you control",
   "Whenever you attack with exactly two creatures" → "attacking creatures you control". */
function _attackersNamedBy(fullText) {
  const cond = _stripAbilityWord(String(fullText || '').split('\n')[0]);
  let m = cond.match(/^when(?:ever)?\s+one or more\s+(?:other\s+)?([^,]+?)\s+attacks?\b([^,]*)/i);
  if (m) {
    const whom = m[2].trim();
    if (/^(?:one of )?your opponents\b|^an opponent\b/i.test(whom)) return `${m[1]} attacking your opponents`;
    if (/^you\b/i.test(whom)) return `${m[1]} attacking you`;
    return /^attacking\b/i.test(m[1]) ? m[1] : 'attacking ' + m[1];
  }
  m = cond.match(/^when(?:ever)?\s+you attack with (?:one or more|(?:exactly |at least )?\w+(?: or more)?) ([^,]*?\b\w+s)(?: you control)?,/i);
  return m ? `attacking ${m[1]} you control` : null;
}

/* In a fired ability's effect text, "it gains/gets/…" means the source when the effect has
   already named the source and nothing else it could stand for:
     "untap this creature. It gains protection from the color of your choice …" (Pristine Skywise)
     "put a +1/+1 counter on this creature and it gains trample until end of turn"
   The pronoun is rewritten to that "this creature" phrase so the effect parses as the source's
   own and _pinAbilityEffectsToSource pins it. Left alone when the text before the pronoun
   names anything else "it" could be: a target (The Wondrous Wasp: "tap up to one target
   creature. It loses all abilities"), a token or card the effect made or moved, or any other
   object. A pronoun whose antecedent is only in the trigger condition ("Whenever another Cat
   you control attacks, it gains trample") has no "this creature" before it and is untouched. */
const _ABILITY_SELF_PHRASE_RE = /\bthis\s+(?:creature|permanent|card|token|land|artifact|enchantment|planeswalker|vehicle|equipment|aura|spacecraft|battle|saga)\b/gi;
const _ABILITY_IT_RIVAL_RE = /\b(?:target|creates?|tokens?|cards?|cop(?:y|ies)|creatures?|permanents?|artifacts?|lands?|enchantments?|planeswalkers?|spells?|auras?|equipment|vehicles?|them)\b/i;
// Case-sensitive on purpose: a capitalised word after an article is a subtype ("a Goblin").
const _ABILITY_IT_SUBTYPE_RIVAL_RE = /\b(?:[Aa]n?|[Aa]nother|[Ee]ach|[Tt]hat|[Tt]hose|[Tt]he|[Oo]ther)\s+[A-Z][a-z]+/;
// cost: what is paid for an activated ability. "Remove two oil counters from this creature: It gets +2/+2" (Migloz): "it" is what the cost names, when
// nothing else is (CR 608.2k).
function _resolveItToAbilitySource(text, cost) {
  if (cost && /\bthis\b/i.test(cost)) {
    const lead = cost + ': ', whole = _resolveItToAbilitySource(lead + text);
    return whole.startsWith(lead) ? whole.slice(lead.length) : text;
  }
  // ("Put a +1/+1 counter on this card. He gains hexproof …" — Ultimate Spider-Man: a legendary
  // character's "he" / "she" is the same pronoun.)
  if (!/\b(?:it|he|she)\b/i.test(text) || !/\bthis\b/i.test(text)) return text;
  return text.replace(/\b(?:it|he|she)\s+(?=(?:gets?|gains?|has|have|is|becomes?|loses?)\b)/gi, (whole, offset) => {
    const before = text.slice(0, offset);
    if ((before.match(/"/g) || []).length % 2) return whole; // inside a quoted ability
    const selves = before.match(_ABILITY_SELF_PHRASE_RE);
    if (!selves) return whole;
    // What the source itself becomes is no other object ("This card becomes a legendary Equipment
    // artifact named Everflame, Heroes' Legacy. If you do, it gains equip {3} …" — The Irencrag).
    // ("If this enchantment isn't a creature, it becomes …" — Answered Prayers: what it is not is no other object either.)
    const others = before
      .replace(/\bthis\s+\w+\s+(?:is|isn't)\s+an?\s+[\w-]+/gi, ' ')
      .replace(/\bthis\s+\w+\s+becomes?\s+(?![^.]*\b(?:target|cop(?:y|ies))\b)[^.]*/gi, ' ')
      .replace(_ABILITY_SELF_PHRASE_RE, ' ');
    if (_ABILITY_IT_RIVAL_RE.test(others) || _ABILITY_IT_SUBTYPE_RIVAL_RE.test(others)) return whole;
    const phrase = selves[selves.length - 1];
    return (/[A-Z]/.test(whole[0]) ? 'T' : 't') + phrase.slice(1) + ' ';
  });
}

/* A fired "This card becomes a copy of another target creature you control …. If you do, this
   card and target creature you control each get …" (Gogo, Mysterious Mime): the pair's second
   member is the creature the first sentence copies. */
const _COPY_THEN_PAIR_RE = /\bbecomes? a copy of (?:another |up to one (?:other )?)?target\b[^.]*\.[^\n]*\bthis [\w-]+ and target [^.]*?\s(?:each|both) (?:get|gain|have|lose)\b/i;

/* The target a pronoun in a fired ability's effect text stands for: the nearest "target …"
   phrase before it that names a permanent — "up to one target creature you control", "target
   artifact, creature, or non-Aura enchantment card with mana value 3 or less" (Excava, the Risen
   Past), "target Elf" (Tyvar Kell), "target attacking Vampire that isn't a Demon". Returned as
   "target <what>", loose on purpose: the count ("up to one", "another"), "card", whose it is
   unless yours ("an opponent controls", "you don't control") and trailing conditions are
   dropped, so the phrase can admit too much but never turns the real target away. A targeted player ("target opponent draws a card. Put a +1/+1 counter on target
   creature. It gains flying" — Ms. Bumbleflower) is skipped. Null when the nearest target is
   something else (a spell, an ability, a card named …), when a word in it is not a known type,
   when a token was made in between ("Create a token that's a copy of that card …. It gains
   haste" is about the token), or when the pronoun is in a copy's exception ("this creature
   becomes a copy of another target creature you control, except it has this ability" — Aurora
   Shifter — is about the copier). */
const _TARGET_PHRASE_WORD = String.raw`non-?[\w-]+|attacking|blocking|tapped|untapped|legendary|nonlegendary|basic|snow|white|blue|black|red|green|colorless|multicolored`;
const _TARGET_PHRASE_NOUN = String.raw`creature|land|artifact|enchantment|planeswalker|permanent|battle|token`;
// Case-sensitive on purpose: a capitalised word is a subtype ("target Mount or Vehicle").
// ("Tap target creature an opponent controls. It loses all abilities …" — Merfolk Trickster: the
// controller words are part of the target, or the pronoun's rewrite lost them.)
// ("It deals 2 damage to target creature with flying. That creature loses flying until end of
// turn" — Goblin Skycutter: "with flying" is part of the target too.)
const _TARGET_PHRASE_KEYWORD = String.raw`\s+with(?:out)?\s+(?:flying|reach|defender|trample|haste|vigilance|menace|deathtouch|lifelink|first strike|double strike|indestructible|hexproof|shroud|shadow|horsemanship)\b`;
const _TARGET_PHRASE_RE = new RegExp(
  String.raw`^target\s+((?:(?:${_TARGET_PHRASE_WORD}|${_TARGET_PHRASE_NOUN}|or|[A-Z][\w'-]*),?\s+)*(?:${_TARGET_PHRASE_NOUN}|[A-Z][\w'-]*)\b)(?:${_TARGET_PHRASE_KEYWORD})?(\s+(?:you (?:control|own|don't control)|an opponent controls|your opponents control)\b)?(?:${_TARGET_PHRASE_KEYWORD})?`);
function _isKnownSubtypeWord(word) {
  return ['creatureTypes', 'landTypes', 'artifactTypes', 'enchantmentTypes', 'planeswalkerTypes', 'battleTypes']
    .some(k => TypeCatalog[k] && TypeCatalog[k].has(word));
}
/* "Return target creature card with mana value 3 or less from your graveyard to the battlefield.
   It gains …" (Carnage, Crimson Chaos): what the pronoun stands for is that card once it is on
   the battlefield, which the picker offers as the permanent it became. Returned as the filter
   that permanent meets, "target creature with mana value 3 or less you control" (it returns under
   your control): the card's kinds (types, subtypes, colours, legendary, "nonland permanent"),
   "with mana value N or less / greater" and "named …". Words a permanent filter cannot read
   ("with mana value X", "less than X", "with a sticker on it") are dropped, so the list can admit
   too much but never turns the returned card away. A bare "card" is any permanent. Null when the
   phrase is not a card returned from your graveyard to the battlefield. */
const _RETURNED_CARD_RE = /^(?:(?:up to \w+|another)\s+)?target\s+(.*?)\bcards?\b([^.]*?)\s+from your graveyard to the battlefield\b/i;
function _returnedCardTargetPhrase(phrase) {
  const m = String(phrase || '').match(_RETURNED_CARD_RE);
  if (!m) return null;
  let kinds = m[1].trim();
  const km = kinds && ('target ' + kinds).match(_TARGET_PHRASE_RE);
  if (!km || km[0] !== 'target ' + kinds || (km[1].match(/\b[A-Z][\w'-]*/g) || []).some(w => !_isKnownSubtypeWord(w))) kinds = 'permanent';
  const mv = m[2].match(/\bwith mana value (\d+) or (less|greater)\b/i);
  const named = m[2].match(/\bnamed\s+(.+)$/);
  return 'target ' + kinds + (mv ? ` with mana value ${mv[1]} or ${mv[2].toLowerCase()}` : '') +
    (named ? ' named ' + named[1].trim() : '') + ' you control';
}
/* Whether the card the nearest earlier sentence put or returned onto the battlefield enters under
   your control (CR 110.2), so the pick that stands for it is a permanent you control:
     "You may put a creature card from your hand onto the battlefield. That creature gains haste."
       (Sneak Attack), "put it onto the battlefield tapped and attacking" (Doors of Durin),
     "Put a creature card from a graveyard onto the battlefield under your control."
   A returned card goes back under its owner's control, so only one from your own graveyard, hand or
   library ("Return the top creature card of your graveyard to the battlefield" — Corpse Dance). Not
   when another player puts it ("Each player may put …", "Target opponent puts …"), when it enters
   under someone else's control, or when that sentence makes a token. */
function _enteredUnderYourControl(before) {
  const sentences = String(before || '').split(/(?<=\.)\s+/);
  for (let j = sentences.length - 1; j >= 0; j--) {
    const s = sentences[j];
    const m = s.match(/\b(puts?|returns?)\b([^.]*?)\b(?:on)?to the battlefield\b([^.]*)/i);
    if (!m) continue;
    if (/\bcreates?\b|\btokens?\b/i.test(s)) return false;
    const under = (m[2] + ' ' + m[3]).match(/\bunder ([^.]*?)\bcontrol\b/i);
    const yourZone = /\b(?:from|of) your (?:graveyard|hand|library)\b/i.test(m[2]);
    if (under) return /^your\s*$/i.test(under[1]) || (/^its owner's\s*$/i.test(under[1]) && yourZone);
    const head = s.slice(0, m.index);
    if (/\b(?:player|opponent|controller|owner)s?\s+(?:may\s+)?$/i.test(head)
        || /\b(?:each|that|target|an?)\s+(?:player|opponent)\b[^,]*$/i.test(head)) return false;
    return /^put/i.test(m[1]) || yourZone;
  }
  return false;
}
function _abilityTargetBefore(text, offset) {
  const before = text.slice(0, offset);
  const starts = [];
  const re = /\btarget\b/gi;
  for (let m; (m = re.exec(before)) !== null;) starts.push(m.index);
  for (let i = starts.length - 1; i >= 0; i--) {
    const rest = 't' + before.slice(starts[i] + 1);
    if (/^target\s+(?:players?|opponents?)\b/i.test(rest) || /\bany\s+$/i.test(before.slice(0, starts[i]))) continue;
    const returned = _returnedCardTargetPhrase(rest);
    if (returned) return /\bcreates?\b/i.test(before.slice(starts[i])) || /\bexcept\b[^.]*$/i.test(before.slice(starts[i])) ? null : returned;
    const m = rest.match(_TARGET_PHRASE_RE);
    if (!m) return null;
    if ((m[1].match(/\b[A-Z][\w'-]*/g) || []).some(w => !_isKnownSubtypeWord(w))) return null;
    const since = before.slice(starts[i]);
    if (/\bcreates?\b/i.test(since) || /\bexcept\b[^.]*$/i.test(since)) return null;
    return m[0];
  }
  return null;
}

/* A rider on the object a fired ability just named — "Target creature can't be blocked this
   turn. If it's a Vampire, it also gains lifelink …" (Wedding Invitation), "put a flood counter
   on another target creature or land. If it's a land, it becomes an Island …" (The Flood of
   Mars). Runs after _resolveItToAbilitySource, so a rider about the source already reads "this
   creature"; here a rider whose "it" is the ability's target gets that target as its subject,
   which keeps the generic "it → target <trigger subject>" rewrite (a non-targeting pick of the
   wrong kind of object) off it. A rider with neither antecedent is left for that rewrite. */
function _resolveRiderSubjectToTarget(text) {
  if (!/\b(?:if|as long as) it\b/i.test(text)) return text;
  const sentences = _splitSentencesOutsideQuotes(text);
  for (let i = 1; i < sentences.length; i++) {
    const m = sentences[i].match(_BRANCH_RIDER_RE);
    const pron = m && m[3].match(/^(?:it's(?=\s+an?\s)|it\b|that (?:creature|permanent)\b)/i);
    if (!pron || /\bturn\b/i.test(m[2])) continue;
    const ante = _branchAntecedent(sentences, i);
    if (!ante || !/\btarget\b/i.test(ante)) continue;
    const isContraction = /'s$/i.test(pron[0]);
    sentences[i] = `${m[1]} ${m[2]}, ${ante.charAt(0).toLowerCase() + ante.slice(1)}${isContraction ? ' is' : ''}${m[3].slice(pron[0].length)}`;
  }
  return sentences.join(' ');
}

/* "For each land on the battlefield, choose a basic land type at random. Those lands become the
   land types chosen this way." (Lydari Druid). When the ability is fired each land is given a
   type, and the effect text becomes one line a land in the order they were taken:
     "Target land becomes a Swamp.\nTarget land becomes an Island."
   Each line is a target slot of its own holding that land, so a saved board replays the rolled
   text and its slot targets instead of rolling again. */
const _RANDOM_LAND_TYPES_RE = /^for each land on the battlefield, choose a basic land type at random\.\s+those lands become the land types chosen this way\.?$/i;
const _ROLLED_LAND_TYPES_RE = /^(?:Target land becomes an? (?:Plains|Island|Swamp|Mountain|Forest)\.(?:\s+|$))+$/;
const _BASIC_LAND_TYPES = ['Plains', 'Island', 'Swamp', 'Mountain', 'Forest'];
function _rolledLandTypesText(types) {
  return types.map(t => `Target land becomes ${t === 'Island' ? 'an' : 'a'} ${t}.`).join('\n');
}

/* Returns the total mana spent to cast a permanent, accounting for X.
   For cards with {X} in their mana cost, xValue (the chosen X) is added to manaValue
   (which treats X as 0). For all other cards, equals manaValue. */
function getSpentToCast(perm) {
  return (perm.manaValue || 0) + (String(perm.manaCost || '').match(/\{[XYZ]\}/g) || []).length * (perm.xValue ?? 0);
}

/* What to call a permanent with that final state: its name, or, when it has none (a Room with both doors locked), that of the card. */
function _stateName(fs, perm) {
  return (fs && (fs.name || (fs.copySource && fs.copySource.name))) || perm.name;
}

/* Effective display base-name for a permanent, as shown in dropdowns / pickers.
   A permanent that is copying another card (Clone-style) shows the copied card's
   name followed by "(copy)" instead of its own printed name. */
function _permEffectiveBaseName(p) {
  if (!p) return '';
  if (Array.isArray(Battlefield.effects)) {
    const copyEff = Battlefield.effects.find(e =>
      e.sourceId === p.id && e.type === EFFECT_TYPE.COPY && e.params && !e.params.massCopy && e.params.copySource && e.params.copySource.name);
    if (copyEff) return copyEff.params.copySource.name + ' (copy)';
  }
  return p.name;
}

/* Full display name for a permanent: effective base-name plus the
   duplicate-disambiguation letter label (A/B/C…) when one is assigned. */
function permDisplayName(p) {
  if (!p) return '';
  const base = _permEffectiveBaseName(p);
  return p.label ? base + ' ' + p.label : base;
}

/* Generate an Excel-style label string from a 0-based index within a duplicate-name group.
   0→A, 1→B, …, 25→Z, 26→AA, 27→AB, …, 701→ZZ, 702→AAA, … */
function _permLabelString(n) {
  let s = '';
  let v = n + 1; // 1-based
  while (v > 0) {
    v--;
    s = String.fromCharCode(65 + (v % 26)) + s;
    v = Math.floor(v / 26);
  }
  return s;
}

// A modal trigger's first line: "Whenever this card becomes blocked, choose one —" (Bill Ferny,
// Bree Swindler). The modes follow as separate "• …" lines. Returns the line without its
// closing dash, or null. The dash is not an ability word's, so the ability-word strip must
// not see it.
// A first line can also end in an effect of its own, done whichever mode is picked: "Whenever you
// scry, choose one and Glorfindel gets +1/+1 until end of turn." (Glorfindel, Dauntless Rescuer);
// that line is returned without its period. It is a modal header only when "• …" lines follow
// (extractTriggeredAbilities checks), and _modalTriggerPreamble gives its effect.
const _MODAL_AND_RE = /^((?:[^\n]*?\u2014\s*)?(?:when(?:ever)?|at)\b[^\n]*?,\s*(?:you may\s+)?choose\s+(?:one|two|three|four|one or (?:both|more)|any number|up to \w+)\b)\s+and\s+([^\n]+?)\s*\.?$/i;
function _modalTriggerPreamble(text) {
  const m = String(text || '').trim().match(_MODAL_AND_RE);
  return m ? m[2] : null;
}
// "Whenever Captain Kirk enters or attacks, choose one. If you have no cards in hand, choose one or more instead.": a header with a sentence
// of its own after the choice (one only with "• …" lines below it, as above). Not "choose one at random. Create a … creature token with
// those characteristics." (Outlaws' Merriment), whose lines are no effects.
const _MODAL_SENTENCE_RE = /^(?:[^\n.:;"]*?\u2014\s*)?(?:when(?:ever)?|at)\b[^\n]*?,\s*(?:you may\s+)?choose\s+(?:one|two|three|four|any number|up to \w+)\b(?!\s+(?:other\s+)?target\b)[^.\n]*\.(?:\s|$)(?![^\n]*\bthose characteristics\b)/i;
function _modalHeadNeedsLines(text) { return !!_modalTriggerPreamble(text) || _MODAL_SENTENCE_RE.test(String(text || '').trim()); }
// "Visit — [effect]" on an Attraction is "Whenever you roll to visit your Attractions, if the result is a number lit up on this
// Attraction, [effect]" (CR 702.159a): the line said as a trigger, which it is. So is, for the site, "If enchanted land would be
// destroyed, instead sacrifice this Aura and that land gains indestructible until end of turn." (Harmonious Emergence): a replacement
// effect, fired each time it happens (as Khârn's is), the sacrifice being the player's. Any other line as it is.
function _readAsTrigger(line) {
  const s = String(line || '');
  const visit = s.match(/^\s*Visit\s*\u2014\s*(\S.*)$/i);
  if (visit) return 'Whenever you roll to visit this Attraction, ' + visit[1].charAt(0).toLowerCase() + visit[1].slice(1);
  // "As a historic permanent you control enters, it becomes a 7/7 Dinosaur creature …" (Displaced Dinosaurs): fired for the one that enters.
  const entering = s.match(/^\s*As (an? [^,."]*?(?:permanent|creature|artifact|land|enchantment)[^,."]*? enters, it becomes [^"]+)$/i);
  if (entering) return 'Whenever ' + entering[1];
  // "As Tibalt enters, you get an emblem with …", "Super Nova — As this creature transforms into Sephiroth, One-Winged Angel, you get an emblem with …".
  const given = s.match(/^\s*((?:[^\n."\u2014]*?\u2014\s*)?)As ([^"\n]+?, you get an emblem with .+)$/i);
  if (given) return `${given[1]}When ${given[2]}`;
  const instead = s.match(/^\s*If (enchanted ([\w-]+)) would ([^,.]+), instead sacrifice this (?:aura|card|enchantment) and that \2 (\S.*)$/i);
  return instead ? `When ${instead[1]} would ${instead[3]}, ${instead[1]} ${instead[4]}` : line;
}
// Keywords that are triggered abilities, each said as the rule it stands for: [the keyword, its trigger condition, its effect as the
// parser reads it, and the rule's own words for that effect where they differ]. N is the keyword's number, or "X" with what X is (Fumiko the Lowblood). Exalted and flanking reach whoever is
// attacking alone or blocking, so nothing is picked; flanking fired once covers every blocker it triggers for (CR 509.3d). Keywords
// that only put counters somewhere stay the player's.
const _KEYWORD_TRIGGERS = [
  [/^prowess$/i, 'Whenever you cast a noncreature spell', () => 'this creature gets +1/+1 until end of turn'],                                  // CR 702.108a
  [/^exalted$/i, 'Whenever a creature you control attacks alone', () => 'each creature you control attacking alone gets +1/+1 until end of turn',
    'that creature gets +1/+1 until end of turn'],  // CR 702.83a
  [/^bushido (\d+|X)$/i, 'Whenever this creature blocks or becomes blocked', n => `this creature gets +${n}/+${n} until end of turn`],           // CR 702.45a
  [/^flanking$/i, 'Whenever this creature becomes blocked by a creature without flanking',
    () => 'each creature without flanking blocking this creature gets -1/-1 until end of turn',
    'the blocking creature gets -1/-1 until end of turn'],  // CR 702.25a
  [/^battle cry$/i, 'Whenever this creature attacks', () => 'each other attacking creature gets +1/+0 until end of turn'],                       // CR 702.91a
  [/^melee$/i, 'Whenever this creature attacks',
    () => 'this creature gets +1/+1 until end of turn for each opponent you attacked with a creature this combat'],                             // CR 702.121a
  // The creature tapped for it is picked ("choose…", _refPick); tapping it is the player's.
  [/^enlist$/i, 'As this creature attacks, you may tap a nonattacking creature you control. When you do',
    () => "this creature gets +1/+0 until end of turn for each point of the enlisted creature's power",
    "this creature gets +X/+0 until end of turn, where X is the tapped creature's power"],                                                  // CR 702.154a
  [/^provoke$/i, 'Whenever this creature attacks', () => 'target creature defending player controls blocks this creature this combat if able',
    'you may have target creature defending player controls untap and block it if able'],                                                          // CR 702.39a
  [/^rampage (\d+|X)$/i, 'Whenever this creature becomes blocked',
    n => `this creature gets +${n}/+${n} until end of turn for each creature blocking it beyond the first`],                                    // CR 702.23a
  [/^frenzy (\d+|X)$/i, "Whenever this creature attacks and isn't blocked", n => `this creature gets +${n}/+0 until end of turn`],                 // CR 702.68a
  // (The tokens are the player's to make.)
  [/^mobilize (\d+|X)$/i, 'Whenever this creature attacks', n => `create ${n === '1' ? 'a' : n} tapped and attacking 1/1 red Warrior creature token${n === '1' ? '' : 's'}`], // CR 702.181a
];
/* The triggered abilities the keywords of one line stand for, in order: "Flying; trample; rampage 4" has one, "Prowess, prowess" two, as
   each instance triggers separately. None for a sentence that only names a keyword ("Creatures you control have prowess"). */
// "Backup 1": "When this creature enters, put a +1/+1 counter on target creature. If that's another creature, it gains the following abilities
// until end of turn" (CR 702.165a): the abilities printed below it. The counter is the player's to put on. The creature itself
// may be the target, and gains nothing then (_notOnItself, set in _finalizeEffects).
function _backupTrigger(word, following) {
  const n = (word.match(/^backup (\d+)$/i) || [])[1];
  if (!n) return null;
  const gains = (following || []).map(l => _stripReminderText(String(l)).trim()).filter(l => l && !/^backup\b/i.test(l))
    .flatMap(l => /[.:]/.test(l) || /^[^,]*\{/.test(l) ? [`"${l.replace(/"/g, "'")}"`] : l.split(/\s*,\s*/).map(k => k.toLowerCase()));
  if (!gains.length) return null;
  const list = gains.length < 3 ? gains.join(' and ') : gains.slice(0, -1).join(', ') + ', and ' + gains[gains.length - 1];
  return { fullText: `Backup ${n} \u2014 When this creature enters, put ${n === '1' ? 'a +1/+1 counter' : n + ' +1/+1 counters'} on target creature. If that's another creature, it gains the abilities below until end of turn.`,
    effectText: `Target creature gains ${list} until end of turn.` };
}
function _keywordTriggers(line, following) {
  const s = _stripReminderText(String(line || '')).trim().replace(/^\d+\+\s*\|\s*/, '').replace(/\.$/, '');
  if (!s || /[":.\u2022\u2014\n]|\b(?:has|have|gains?|gets?|loses?|choose|counters?)\b/i.test(s)) return [];
  const amount = s.match(/^(\w+ X)(, where X is [^,;]+)$/i);
  return (amount ? [amount[1]] : s.split(/\s*[,;]\s*/)).flatMap(word => {
    const backup = _backupTrigger(word, following);
    if (backup) return [backup];
    const entry = _KEYWORD_TRIGGERS.find(([re]) => re.test(word));
    if (!entry) return [];
    const [re, when, does, said] = entry;
    const effect = does((word.match(re)[1] || '').toUpperCase()) + (amount ? amount[2] : '') + '.';
    return [{ fullText: `${word.charAt(0).toUpperCase() + word.slice(1)} \u2014 ${when}, ${said ? said + '.' : effect}`, effectText: effect.charAt(0).toUpperCase() + effect.slice(1) }];
  });
}
// "I, II — Choose one —" (Life of Toshiro Umezawa), "I, II, III — Choose one at random —" (Summon: Magus Sisters): a Saga chapter with
// modes is fired, its mode and target picked then; every other chapter applies by its lore counter. Returns the
// chapter's numbers, or null.
function _modalChapterNumbers(text) {
  const m = String(text || '').trim().match(/^([IVXLC]+(?:\s*,\s*[IVXLC]+)*)\s*\u2014\s*choose\s+(?:one or (?:both|more)|one|two|three|four|any number|up to \w+)(?: at random)?\s*[.\u2014]?$/i);
  const numbers = m ? m[1].split(',').map(s => ROMAN_MAP[s.trim().toUpperCase()]).filter(Boolean) : [];
  return numbers.length ? numbers : null;
}
/* A chapter that attaches something, which is done and not kept: "II, III — … If an Equipment is put onto the battlefield this way, you may attach
   it to a creature you control" (Vault 101: Birthday Party). Fired as well. Not "create a Role token attached to …". */
function _attachChapterNumbers(text) {
  const m = /\battach (?:it|them|target|up to|any number|an?|all) /i.test(text || '') && /^([IVXLC]+(?:\s*,\s*[IVXLC]+)*)\s*\u2014/.exec(String(text).trim());
  const numbers = m ? m[1].split(',').map(s => ROMAN_MAP[s.trim()]).filter(Boolean) : [];
  return numbers.length ? numbers : null;
}
function _modalTriggerHeader(text) {
  const t = String(_readAsTrigger(text) || '').trim();
  if (_modalChapterNumbers(t)) return t.replace(/\s*\u2014$/, '');
  if (_MODAL_SENTENCE_RE.test(t)) return t;
  if (_MODAL_AND_RE.test(t)) return t.replace(/\s*\.$/, '');
  if (!/[\u2014—]$/.test(t)) return null;
  const head = t.replace(/\s*[\u2014—]$/, '');
  return /(?:^|[\u2014—]\s*)(?:when(?:ever)?|at)\b[^\n]*,\s*(?:you may\s+)?choose\s[^\n]*$/i.test(head) ? head : null;
}

// A modal activated ability's first line: "Sacrifice another Serpent: Choose one —" (Koma, Cosmos Serpent),
// "{G}: Choose one. Activate only once each turn." (Skinshifter). Returned without a closing dash, which is not
// an ability word's: stripped as one, a cost with no "{" went with it and the ability was not listed. Else null.
function _modalActivatedHeader(text) {
  const t = String(text || '').trim();
  return /^(?!(?:when(?:ever)?|at)\b)[^"\n:]+:\s*choose\s+(?:one|two|three|four|any number|up to \w+)\b(?!\s+(?:other\s+)?target\b)[^\n]*$/i.test(t)
    ? t.replace(/\s*\u2014$/, '') : null;
}

/* How many modes a modal spell or ability lets one choose (CR 700.2), read off its header: { min, max, words, repeat, budget, note, instead }. max: a number,
   Infinity, or the words of an amount ("x", "that many", "the number of Lesson cards in your graveyard"), read by Battlefield.modalLimit. budget: how many {P}
   its modes may cost together (pawprint, CR 700.2i). note: what the header says besides ("Each mode must target a different player."). instead: "If you control a
   commander as you cast this spell, you may choose both instead" is { if, may, min, max, words }. */
function _modalRule(header) {
  const said = String(header || '').trim(), t = said.toLowerCase();
  const amount = (w) => WORD_TO_NUM[w] || (/^\d+$/.test(w) ? Number(w) : w === 'x' ? ((said.match(/\bwhere X is ([^.\u2014]+)/i) || [])[1] || 'x').trim() : null);
  const read = (s) => {
    let m;
    if (/^one or both\b/.test(s)) return { min: 1, max: 2, words: 'one or both' };
    if (/^one or more\b/.test(s)) return { min: 1, max: Infinity, words: 'one or more' };
    if (/^both\b/.test(s)) return { min: 0, max: 2, words: 'both' };
    if (/^any number\b/.test(s)) return { min: 0, max: Infinity, words: 'any number' };
    if (/^up to that many\b/.test(s)) return { min: 0, max: 'that many', words: 'up to that many' };
    if ((m = s.match(/^up to (\w+)(?: (\{p\}) worth)?/)) && amount(m[1]) !== null) return m[2] ? { min: 0, max: Infinity, budget: amount(m[1]), words: `up to ${m[1]} {P} worth of modes` } : { min: 0, max: amount(m[1]), words: `up to ${m[1].replace(/^x$/, 'X')}` };
    if ((m = s.match(/^(\w+)/)) && amount(m[1]) !== null) return { min: 0, max: amount(m[1]), words: m[1].replace(/^x$/, 'X') };
    return null;
  };
  // (Spree is one or more of its modes, each for its cost, CR 702.172a; Tiered exactly one, 702.183a.)
  const first = /^spree\b/.test(t) ? read('one or more') : read((t.match(/\bchoose ([^.\u2014]*)/) || [])[1] || '');
  if (!first) return { min: 0, max: 1, words: 'one' };
  const rule = { ...first, repeat: /\bchoose the same mode more than once\b/.test(t) };
  const m = t.match(/\bif ([^.]+?), (you may |you )?choose ([^.]*?) instead\b/), other = m && read(m[3]);
  if (other && other.max !== 1) rule.instead = { ...other, if: m[1].replace(/\s+as you cast this spell\b/, ''), may: m[2] === 'you may ' };
  const note = said.match(/\bchoose [^.\u2014]*[.\u2014]\s*(\S[^]*)$/i);
  if (note) rule.note = note[1].replace(/\s*\u2014$/, '').replace(/^./, c => c.toUpperCase());
  return rule;
}
/* The header of a modal trigger from "choose" on ("Whenever you attack, you may choose two. Each mode must target a different player." -> "Choose two. Each …"),
   when it may be more than one mode: such a trigger is fired once, with all the modes chosen for it (CR 700.2, 603.3c). Else null. */
function _severalModesOf(head) {
  const m = String(head || '').match(/\bchoose\s+(?!one at random\b)[^\n]*$/i), rule = m && _modalRule(m[0]);
  return rule && (rule.max !== 1 || rule.instead) ? 'C' + m[0].slice(1).replace(/\s*[.\u2014]?$/, '.') : null;
}
/* Its text as fired, header and "• …" lines: { head, modes }, else null. */
function _severalModesText(text) {
  const lines = String(text || '').split('\n');
  return lines.length > 1 && /^choose\b/i.test(lines[0]) && lines.slice(1).every(l => /^\u2022 /.test(l)) ? { head: lines[0], modes: lines.slice(1).map(l => l.slice(2)) } : null;
}
/* Put a modal header's rule on a spell or fired ability. "If …, you may choose both instead": read off the board as it is cast or fired (perm._modalInstead),
   or, when the board does not show it ("if this spell was kicked"), a question on its row (rule.instead.slot). `reads`: the words as a condition, or null. */
function _setModalRule(perm, header, reads) {
  const rule = perm.modalRule = _modalRule(header);
  if (!rule.instead) return rule;
  const words = rule.instead.if;
  const cond = /\b(?:kicked|teamwork|additional cost)\b/.test(words) ? null : reads(words);
  if (cond) { perm._modalInstead = cond; return rule; }
  const label = /\bkicked\b/.test(words) ? 'Kicked' : /\bteamwork\b/.test(words) ? 'Cast using teamwork' : /\badditional cost was paid\b/.test(words) ? 'Additional cost paid' : capitalizeFirst(words);
  for (let n = 1; n <= 6; n++) {
    const key = 'additionalCostLabel' + (n > 1 ? n : '');
    if (perm[key] && perm[key] !== label) continue;
    perm[key] = label; rule.instead.slot = n;
    break;
  }
  return rule;
}

/* A d20 table: an ability that says "roll a d20" followed by its result rows, each a line of its
   own — "1—9 | This creature gains deathtouch until end of turn.", "10—19 | It gets +1/+0 …",
   "20 | …" (Lightfoot Rogue). The rows are the ability's outcomes: they are offered as its
   options when it is fired (the result picked is the roll), and are never static text. */
const _D20_ROW_RE = /^\s*\d+(?:\s*[\u2014\u2013-]\s*\d+)?\s*\|\s*/;
function _d20Rows(abilities, i) {
  const rows = [];
  for (let j = i + 1; j < abilities.length && _D20_ROW_RE.test(abilities[j]); j++) rows.push(String(abilities[j]).trim());
  return rows;
}

/* "Roll two six-sided dice. For each result of 1, this creature gets +1/+1 until end of turn. For each other result, it gains the indicated
   ability until end of turn. If you rolled doubles, it also gains double strike until end of turn." with "• 2 — menace" lines below
   (Celebr-8000): what each of the 21 rolls gives, picked as the ability is fired. */
function _twoDiceOutcomes(text, abilities, i) {
  const m = /^roll two six-sided dice\. For each result of 1, (this \w+) gets \+(\d+)\/\+(\d+) until end of turn\. For each other result, it gains the indicated ability until end of turn\. If you rolled doubles, it also gains ([^.]+?) until end of turn\.?$/i.exec(text.trim());
  if (!m) return null;
  const gives = {};
  for (let j = i + 1; j < abilities.length; j++) {
    const row = /^\u2022 ([2-6]) \u2014 (.+?)\.?$/.exec(String(abilities[j]).trim());
    if (!row) break;
    gives[row[1]] = row[2];
  }
  const options = [], labels = [];
  for (let a = 1; a <= 6; a++) for (let b = a; b <= 6; b++) {
    const ones = (a === 1) + (b === 1), kws = [...new Set([a, b].filter(n => n > 1).map(n => gives[n]).filter(Boolean)), ...(a === b ? [m[4]] : [])];
    const does = [ones ? `gets +${m[2] * ones}/+${m[3] * ones}` : '', kws.length ? `gains ${kws.length > 1 ? kws.slice(0, -1).join(', ') + ' and ' : ''}${kws[kws.length - 1]}` : ''].filter(Boolean);
    options.push(`${capitalizeFirst(m[1])} ${does.join(' and ')} until end of turn.`);
    labels.push(`${a} and ${b}: ${does.join(' and ')}`);
  }
  return { options, labels };
}

/* Index of the comma that ends a trigger condition ("Whenever X, <effect>"), or -1.
   Usually the first comma, but a condition can hold a comma list of its own:
     "Whenever you cast an instant, sorcery, or Wizard spell, this creature gets +2/+0 …"
     "Whenever a Mutant, Ninja, or Turtle you control enters, investigate."
   A comma is part of such a list when a single item ("an instant") sits right before it and
   only more one- or two-word items lead up to the closing "or" / "and". */
function _triggerConditionCommaIndex(text) {
  let idx = text.indexOf(',');
  if (idx < 0) return -1;
  // ("… becomes blocked by a nonartifact, non-Dragon creature, that creature gets …": Catacomb Dragon.)
  while (/\bnon-?\w+$/i.test(text.slice(0, idx)) && /^\s+non-?\w+/i.test(text.slice(idx + 1))) {
    const next = text.indexOf(',', idx + 1);
    if (next < 0) return idx;
    idx = next;
  }
  const before = text.slice(0, idx);
  const after = text.slice(idx + 1);
  if (!/\b(?:an?|another|each|one or more|two or more)\s+(?:non-?\w+\s+)?[\w'-]+$/i.test(before)) return idx;
  const list = after.match(/^\s+(?:[\w'-]+(?:\s[\w'-]+)?,\s+)*(?:or|and|and\/or)\s+\S/i);
  if (!list) return idx;
  // The list's own commas are behind us; the next one closes the condition.
  const end = text.indexOf(',', idx + 1 + list[0].length - 1);
  return end < 0 ? idx : end;
}

/* What "it" / "that creature" is in a trigger that attaches its own Equipment or Aura: { words, group }, or null when the text does not
   say so or the site has no such permanent.
     "Whenever a legendary creature you control enters, you may attach this Equipment to it" (Hero's Blade, Prison Term): one the whole
     condition describes, picked; so is a card the ability puts onto the battlefield (Deathrender, Nim Deathmantle, Pre-War Formalwear).
     "Whenever a Samurai or Warrior you control attacks alone, …" (Ancestral Katana): group, as only one creature can be meant.
   Null after "create", "manifest", "cloak" or "amass", which the site leaves to the player, and for "enchanted creature card" (Animate
   Dead, _returnGraveyardEnchanted). "It" is the card only after "return this card … to the battlefield" (Sword of the Meek). */
const _ATTACH_TO_PRONOUN_RE = /\battach (?:this (?:equipment|aura|card|permanent|enchantment)|it(?= to that creature\b)) to (it|that creature)\b/i;
function _attachPronounSubject(text, fullText) {
  const m = text.match(_ATTACH_TO_PRONOUN_RE);
  if (!m) return null;
  const before = text.slice(0, m.index);
  if ((before.match(/"/g) || []).length % 2) return null; // inside a quoted ability
  if (/^attach it\b/i.test(m[0]) && !/\breturn this (?:card|equipment|aura)\b[^.]*\bto the battlefield\b/i.test(before)) return null;
  if (/\b(?:creates?|manifests?|cloaks?|amass(?:es)?)\b|\benchanted creature card\b/i.test(before)) return null;
  const head = _stripAbilityWord(String(fullText || '').trim().split('\n')[0]);
  const comma = _triggerConditionCommaIndex(head);
  const cond = (comma >= 0 ? head.slice(0, comma) : head).replace(/^when(?:ever)?\s+/i, '');
  const entered = cond.match(/^an?(?:other)?\s+(.+?)\s+enters\b/i);
  if (entered) return { words: entered[1] };
  const alone = cond.match(/^an?\s+(.+?\s+you\s+control)\s+attacks\s+alone$/i);
  if (alone) return { words: `${alone[1]} attacking alone`, group: true };
  // (A card from your graveyard is your own, so it comes back under your control: Nim Deathmantle.)
  const yours = _enteredUnderYourControl(before) ||
    (/\bput into your graveyard\b/i.test(cond) && /\breturn that card to the battlefield\b(?![^.]*\bunder\b)/i.test(before));
  if (!yours) return null;
  const named = _abilityTargetBefore(text, m.index);
  return { words: named ? named.replace(/^target\s+/i, '') : 'nontoken creature you control' };
}

/* "Whenever Kemba or another Cat you control enters, attach up to one target Equipment you control to that creature" (Kemba, Kha Enduring;
   Sokka and Suki): what the creature that entered is ("Cat you control"; it may be the card itself), or null. It is picked but not targeted,
   beside the Equipment, which is (the marker's _notTargeted, cards-parser.js). */
const _ATTACH_TARGET_TO_ENTRANT_RE = /(\battach (?:up to one )?target (?:aura|equipment)\b[^.;"]*? to )that creature\b/i;
function _attachEntrantWords(text, fullText) {
  const m = text.match(_ATTACH_TARGET_TO_ENTRANT_RE);
  if (!m || (text.slice(0, m.index).match(/"/g) || []).length % 2 || /\btarget\b/i.test(text.slice(0, m.index))) return null;
  const cond = _stripAbilityWord(String(fullText || '').trim().split('\n')[0]);
  const entered = cond.match(/^whenever (?:this [\w-]+ or another|an?(?:other)?) ([^,]+?) enters\b/i);
  return entered ? entered[1] : null;
}

// "…base power becomes equal to that creature's power" / "… of target creature": the number
// comes from another object, which the user picks after the ability is fired. The sentence is
// rewritten to a plain "has base power 0" for the parser, and the returned spec says which of
// the picked object's stats fills each number (_addAbilityPseudo puts it on the SET_PT effect
// as params.ptFromRef; the engine reads the stats from the fire-time snapshot).
//   Belligerent Yearling, Eldrazi Mimic, Shape Stealer — "that creature" of the trigger condition
//   Riptide Mangler, Halfdane, Sworn Defender          — a target
// Returns { text, ptFromRef: { power, toughness }, pick: { filter, isTarget, excludeSource, youControl } } or null.
function _basePTFromOtherObject(text, fullText) {
  const SELF = "this (?:card|creature|permanent)";
  const DUR = "(\\s+until end of turn)?(?:\\s+until [^.,;\\n]+)?";
  const OBJ = "(that creature|target creature)";
  let m, ptFromRef = null, obj = null, dur = '', other = false, restr = '';
  const whole = (re) => (m = text.match(new RegExp("(?:you may have )?" + re, 'i')));
  if (whole(`(${SELF})'s base power and toughness becomes? equal to (?:${OBJ}'s power and toughness|the power and toughness of ${OBJ}( other than ${SELF})?)${DUR}`)) {
    ptFromRef = { power: { stat: 'power', add: 0 }, toughness: { stat: 'toughness', add: 0 } };
    obj = m[2] || m[3]; other = !!m[4]; dur = m[5] || '';
  } else if (whole(`(${SELF})'s base (power|toughness) becomes? equal to ${OBJ}'s (power|toughness)${DUR}`)) {
    ptFromRef = { power: null, toughness: null };
    ptFromRef[m[2].toLowerCase()] = { stat: m[4].toLowerCase(), add: 0 };
    obj = m[3]; dur = m[5] || '';
  } else if (whole(`(${SELF})'s base (power|toughness) becomes? equal to (\\d+) plus the (power|toughness) of (target creature)((?: (?!until\\b)[^.,;\\n]+?)?)${DUR}(?=[.,;\\n]|$)`)) {
    // "This creature's base toughness becomes equal to 1 plus the power of target creature
    // blocking or blocked by this creature." (Sentinel). The words after "target creature" are
    // the target's (restr): who blocks whom is not recorded, so buildAppliesToFromText offers an
    // opponent's attacking or blocking creature (as for Sworn Defender).
    ptFromRef = { power: null, toughness: null };
    ptFromRef[m[2].toLowerCase()] = { stat: m[4].toLowerCase(), add: parseInt(m[3], 10) };
    obj = m[5]; other = /\bthis (?:card|creature|permanent)\b/i.test(m[6] || ''); dur = m[7] || ''; restr = (m[6] || '').trim();
  } else if (whole(`(${SELF})'s power becomes the toughness of target creature([^,.]*?) minus (\\d+) until end of turn, and its toughness becomes (\\d+) plus the power of that creature until end of turn`)) {
    ptFromRef = { power: { stat: 'toughness', add: -parseInt(m[3], 10) }, toughness: { stat: 'power', add: parseInt(m[4], 10) } };
    obj = 'target creature'; other = true; dur = ' until end of turn'; restr = m[2].trim();
  }
  if (!ptFromRef) return null;
  const both = ptFromRef.power && ptFromRef.toughness;
  const subj = m[1].charAt(0).toUpperCase() + m[1].slice(1);
  const plain = both ? `${subj} has base power and toughness 0/0${dur}`
    : `${subj} has base ${ptFromRef.power ? 'power' : 'toughness'} 0${dur}`;
  const isTarget = /^target/i.test(obj);
  // ("Target creature blocking or being blocked by this creature": read as a target's words.)
  const pick = { filter: restr ? 'target creature ' + restr : 'creature', isTarget, excludeSource: other, youControl: false };
  if (!isTarget) {
    // "that creature" is the one the trigger condition names.
    const cond = String(fullText || '').split('\n')[0];
    const named = cond.match(/\b(another|an?)\s+([^,]+?)\s+(you control\s+)?(?:enters|attacks|dies|blocks)\b/i);
    if (named) {
      pick.filter = named[2].trim();
      pick.excludeSource = /^another$/i.test(named[1]);
      pick.youControl = !!named[3];
    } else {
      pick.excludeSource = true; // "blocks or becomes blocked by a creature" (Shape Stealer)
    }
  }
  return { text: text.replace(m[0], plain), plain, original: m[0], ptFromRef, pick };
}

// "This creature gains all activated abilities of target creature until end of turn"
// (Quicksilver Elemental) / "each Horror you control gains all activated abilities of target
// artifact an opponent controls" (Grell Philosopher): what is affected is the subject; the
// target only says where the abilities come from, so it is picked the same way as the
// "value from" creature above. The sentence is rewritten to the static wording the parser
// already reads, and _addAbilityPseudo marks the effect params.abilitiesFromRef.
// Returns { text, plain, original, pick: { filter, isTarget, excludeSource, youControl, opponentControls, label } } or null.
function _abilitiesFromOtherObject(text) {
  const m = text.match(/(this (?:card|creature|permanent)|each [a-z][a-z' -]*? you control) gains? all activated abilities of target ([a-z]+)( an opponent controls| you don't control)?(\s+until end of turn)?/i);
  if (!m || !normalizeTypeWord(m[2].toLowerCase())) return null;
  const subj = m[1].charAt(0).toUpperCase() + m[1].slice(1);
  const verb = /^this/i.test(m[1]) ? 'has' : 'have';
  const plain = `${subj} ${verb} all activated abilities of all ${m[2].toLowerCase()}s on the battlefield${m[4] || ''}`;
  const pick = { filter: m[2].toLowerCase(), isTarget: true, excludeSource: false, youControl: false,
    opponentControls: !!m[3], label: 'Abilities from' };
  return { text: text.replace(m[0], plain), plain, original: m[0], pick };
}

// "… target creature that player controls with power less than or equal to the tapped
// creature's power" (Nihiloor), "… target nonlegendary creature an opponent controls with power
// less than or equal to the amassed Army's power" (Grishnákh, Brash Instigator): the target is
// bounded by an object the ability chose, which the user picks after firing, as the "value
// from" creature above. It is read from the fire-time snapshot, so it must be on the board (with
// its counters) and, for "untapped", untapped when the ability is fired; the player taps it or
// puts the counters on by hand. The comparison is cut from the target for the parser, and
// _addAbilityPseudo bounds each target by the picked object (params.powerBoundFromRef).
// Returns { text, plain, original, bound: { stat, refStat, less, orEqual }, pick } or null.
function _powerBoundFromChosenObject(text) {
  const m = text.match(/\b(target [^.;\n]+?)\s+with (power|toughness) (less|greater) than (or equal to )?(the tapped creature|the amassed Army)'s (power|toughness)/i);
  if (!m) return null;
  const tapped = /tapped/i.test(m[5]);
  const pick = tapped
    ? { filter: 'untapped creature', isTarget: false, excludeSource: false, youControl: true, label: 'Tapped creature' }
    : { filter: 'Army', isTarget: false, excludeSource: false, youControl: true, label: 'Amassed Army' };
  const bound = { stat: m[2].toLowerCase(), refStat: m[6].toLowerCase(), less: /less/i.test(m[3]), orEqual: !!m[4] };
  return { text: text.replace(m[0], m[1]), plain: m[1], original: m[0], bound, pick };
}

// "For each opponent, tap up to one untapped creature you control. When you do, gain control of
// target creature that player controls …" (Nihiloor): one reflexive ability for each opponent,
// each picking its own tapped creature and its own target among that opponent's creatures.
// Returns the text one of them resolves ("Gain control of target creature an opponent controls
// …"), or null. Battlefield.addTriggeredAbility fires it once an opponent.
// Likewise with no reflexive part: "For each opponent, goad target creature that player
// controls" (Frenzied Gorespawn), "… goad up to one target creature that player controls. Those
// creatures can't block this turn" (Sontaran General): each target is among that opponent's
// permanents, which one ability read as any creature (the picker listed your own).
function _forEachOpponentReflexiveText(text) {
  const t = String(text || '');
  // "Put those creature cards onto the battlefield, then shuffle. They're goaded for the rest of the game. For each of those permanents, choose
  // a different opponent. Each opponent gains control of the permanent for which they were chosen" (Dack Fayden, Helping Hand): one each.
  const given = t.match(/\bput those (\w+) cards onto the battlefield\b[^.]*\.\s+They're goaded for the rest of the game\.\s+For each of those permanents, choose a different opponent\.\s+Each opponent gains control of the permanent for which they were chosen\b/i);
  if (given) return `Target opponent gains control of target ${given[1]} you control. It's goaded for the rest of the game.`;
  const m = t.match(/^for each opponent, tap up to one untapped creature you control\.\s+When you do,\s*([^]+)$/i) ||
    t.match(/^for each opponent,\s*([^]+)$/i);
  const thatPlayer = /\b(target (?:[\w-]+ ){1,3}?)that player controls\b/i;
  if (!m || !thatPlayer.test(m[1])) return null;
  const rest = m[1].replace(thatPlayer, '$1an opponent controls');
  return rest.charAt(0).toUpperCase() + rest.slice(1);
}

// "Exchange control of target creature you control and target creature with power less than or
// equal to that creature's power an opponent controls" (Spawnbroker), "… target nonland permanent
// an opponent controls with equal or lesser mana value" (Puca's Mischief), "… target land you
// control and target land an opponent controls" (Vedalken Plotter): who must control each of the
// two targets ('you', 'opponent', 'notYou' or null), the bound the second sets against the
// first, in _withinChosenObjectBound's shape, and what each target must be, with the controller
// and the bound cut out (typeA, typeB: "artifact or creature" and "creature with power 3 or
// less" for Oko, Thief of Crowns; "artifact" and "artifact or creature" for Shrewd Negotiation).
// "… and target permanent an opponent controls that shares one of those types with it"
// (Gauntlets of Chaos): B must have one of the card types named for A that A has
// (shareTypesWithA, e.g. ['Artifact', 'Creature', 'Land']). Read by exchangeControlPairProblem
// (cards-targeting.js). "Two target creatures you don't control" (Visions of Duplicity): the
// controller words are both targets', typeA and typeB null. Returns { controllerA, controllerB,
// boundByA, typeA, typeB, shareTypesWithA? } or null.
function _exchangeControlSlotRules(text) {
  const ctrl = (s) => /\byou\s+(?:don'?t\s+control|neither\s+own\s+nor\s+control)\b/i.test(s) ? 'notYou'
    : /\byou\s+control\b/i.test(s) ? 'you'
    : /\ban?\s+opponents?\s+controls?\b/i.test(s) ? 'opponent' : null;
  const two = String(text || '').match(/^(?:.*?\bexchange\s+control\s+of\s+)?two\s+(?:other\s+)?target\s+([^.;\n]+)/i);
  if (two) {
    const c = /\byou\s+neither\s+own\s+nor\s+control\b/i.test(two[1]) ? 'neither' : ctrl(two[1]);
    return c ? { controllerA: c, controllerB: c, boundByA: null, typeA: null, typeB: null } : null;
  }
  // ("… and another target permanent that shares one of those types with it" — Legerdemain.)
  const m = String(text || '').match(/\btarget\s+(.+?)\s+and\s+(?:another\s+)?target\s+([^.;\n]+)/i);
  if (!m) return null;
  let boundByA = null;
  const pm = m[2].match(/\bwith\s+(power|toughness)\s+(less|greater)\s+than\s+(or\s+equal\s+to\s+)?that\s+(?:creature|permanent)'s\s+(power|toughness)\b/i);
  if (pm) boundByA = { stat: pm[1].toLowerCase(), refStat: pm[4].toLowerCase(), less: /less/i.test(pm[2]), orEqual: !!pm[3] };
  else if (/\bwith\s+equal\s+or\s+lesser\s+mana\s+value\b/i.test(m[2])) boundByA = { stat: 'manaValue', refStat: 'manaValue', less: true, orEqual: true };
  const controllerA = ctrl(m[1]), controllerB = ctrl(m[2]);
  const typeOf = (s) => s
    .replace(/\s+with\s+(?:power|toughness)\s+(?:less|greater)\s+than\s+(?:or\s+equal\s+to\s+)?that\s+(?:creature|permanent)'s\s+(?:power|toughness)\b/i, '')
    .replace(/\s+with\s+equal\s+or\s+lesser\s+mana\s+value\b/i, '')
    .replace(/\s+that\s+shares?\s+(?:a|one of those)\s+(?:(?:permanent|card)\s+)?types?\s+with\s+it\b/i, '')
    .replace(/\s+(?:you\s+(?:don'?t\s+control|neither\s+own\s+nor\s+control|control)|an?\s+opponents?\s+controls?)\b/i, '')
    .replace(/[.,;\s]+$/, '').trim() || null;
  const rules = { controllerA, controllerB, boundByA, typeA: typeOf(m[1]), typeB: typeOf(m[2]) };
  if (/\bthat\s+shares?\s+one\s+of\s+those\s+types\s+with\s+it\b/i.test(m[2])) {
    const named = (rules.typeA || '').toLowerCase().split(/[\s,]+/).map(w => normalizeTypeWord(w))
      .filter(t => t && t.check === 'type').map(t => t.value);
    if (named.length) rules.shareTypesWithA = [...new Set(named)];
  }
  return rules;
}

// Which of an exchange's two objects are targets, from the words after "exchange control of":
// "this creature and up to one target creature an opponent controls" (Gilded Drake) targets only
// B, and with "up to one" B may be left unchosen; "this creature and that spell" (Perplexing
// Chimera) and "those permanents" (Confusion in the Ranks) target neither; "two target
// creatures", "target X and another target Y" both. Only a target can be refused for shroud,
// hexproof or protection (cards-targeting.js). Returns { a, b, upToOneB }.
function _exchangeControlTargeted(text) {
  const m = String(text || '').match(/\bexchange control of\s+([^.;\n]+)/i);
  const s = (m ? m[1] : String(text || '')).trim();
  if (/^this\s+\w+\s+and\s+/i.test(s)) {
    const rest = s.replace(/^this\s+\w+\s+and\s+/i, '');
    return { a: false, b: /^(?:up\s+to\s+one\s+)?(?:another\s+)?target\b/i.test(rest), upToOneB: /^up\s+to\s+one\s+target\b/i.test(rest) };
  }
  if (/^two\s+(?:other\s+)?target\b/i.test(s)) return { a: true, b: true, upToOneB: false };
  if (/^target\b/i.test(s)) return { a: true, b: /\band\s+(?:another\s+)?target\b/i.test(s), upToOneB: false };
  return { a: false, b: false, upToOneB: false };
}

// Whether an activated ability's cost (the words before its colon, after any ability word)
// exiles the card itself from the graveyard: "Renew — {1}{G}, Exile this card from your
// graveyard: …". Such an ability is used while the card is in the graveyard.
function _exilesThisCardFromGraveyardAsCost(fullText) {
  const line = _stripAbilityWord(String(fullText || '').split('\n')[0]);
  const colon = line.indexOf(':');
  if (colon < 0) return false;
  return /\bexile this (?:card|creature) from your graveyard\b/i.test(line.slice(0, colon));
}

// Whether an ability is used, or resolves, while the card is not on the battlefield, so the
// card cannot be one of its targets:
//   activated, cost "Discard this card" or "Reveal this card from your hand" (channel, forecast,
//     Stegron's Dinosaur Formula), used from the hand;
//   triggered, every event of the condition one that takes the card off the battlefield or happens
//     in the hand: "When you cycle this card" (Windcaller Aven), "When you discard this card",
//     "When this creature dies", "… leaves the battlefield", "… is put into a graveyard from the
//     battlefield", "When you cycle this card and when this creature dies" (Naya Sojourners).
// A condition with another event ("enters or dies", "this creature or another creature you control
// dies", "cycle another card while this enchantment is on the battlefield") can find the card on the
// battlefield and is left alone. fullText is the ability's line with self-references as "this …".
function _abilityUsedOffTheBattlefield(fullText, kind) {
  const line = String(fullText || '').split('\n')[0].trim();
  if (kind === 'activated') {
    const ab = _stripAbilityWord(_modalActivatedHeader(line) || line);
    const colon = ab.indexOf(':');
    return colon >= 0 && /\b(?:discard this (?:card|creature|permanent)|reveal this (?:card|creature|permanent) from your hand)\b/i.test(ab.slice(0, colon));
  }
  if (kind !== 'trigger') return false;
  const head = _stripAbilityWord(_modalTriggerHeader(line) || line);
  const comma = _triggerConditionCommaIndex(head);
  if (comma < 0) return false;
  const cond = head.slice(0, comma).replace(/^when(?:ever)?\s+/i, '');
  const SELF = "this (?:card|creature|permanent|artifact|enchantment|land|token|planeswalker|vehicle|equipment|aura|battle)";
  const EVENT = `(?:you (?:cycle|discard|cycle or discard) ${SELF}` +
    `|a spell or ability (?:an opponent controls )?causes you to discard ${SELF}` +
    `|${SELF} (?:dies|leaves the battlefield|is put into (?:a|your) graveyard from the battlefield)(?: or is put into exile(?: from the battlefield)?)?)` +
    `(?: while [^,]+?)?`;
  return new RegExp(`^${EVENT}(?:,? (?:and|or) (?:when(?:ever)? )?${EVENT})*$`, 'i').test(cond);
}

// "Put a +1/+1 counter on target creature you control. It gains this card's other abilities"
// (Symbiote Spider-Man, used from the graveyard): the abilities are the card's printed lines
// other than the one being activated. They are written out as quoted abilities, which the parser
// already grants to the target ('It gains "…" and "…"'), lasting as long as the card says.
// abilityLines are the card's printed ability lines (reminder text removed, self-references as
// "this creature"); a line with quotes of its own cannot be nested and leaves the text as it is.
// Returns { text, plain, original } or null.
function _otherAbilitiesOfThisCard(text, abilityLines, fullText) {
  const m = text.match(/\b(gains?|ha(?:s|ve)) this card's other abilities\b/i);
  if (!m) return null;
  const others = (abilityLines || []).map(l => String(l).trim()).filter(l => l &&
    l !== String(fullText || '').trim() && !/\bthis card's other abilities\b/i.test(l));
  if (!others.length || others.some(l => /["“”]/.test(l))) return null;
  const plain = `${m[1]} ${others.map(l => `"${l}"`).join(' and ')}`;
  return { text: text.replace(m[0], plain), plain, original: m[0] };
}

// Fire-time values for "base power/toughness becomes equal to …" abilities. The effect locks in
// a number as the ability resolves (CR 608.2h), so the text is rewritten with that number from
// the snapshot the ability was fired against and then parsed as a plain "has base power N".
//   "…base power and toughness of other creatures you control become equal to this card's
//    power and toughness" (Tanazir Quandrix)           → "… become 4/4"
//   "this creature's base power becomes equal to the number of Towns you control" (PuPu UFO)
//   "this creature's base toughness becomes equal to 1 plus the number of creature cards in
//    your graveyard" (Wall of Tombstones)
//   "this card's base power become 1 plus the greatest power among other creatures you
//    control" (Arni Brokenbrow)
function _lockFireTimeBasePT(text, states, sourceId) {
  const src = states && states.get(sourceId);
  if (!src) return text;
  // "this card becomes a Human Soldier creature with power and toughness each equal to the number
  // of loyalty counters on him" (Gideon, Champion of Justice): the counters on the source now.
  text = text.replace(/\b(becomes?) an? ([^.,\n]*?) with power and toughness each equal to the number of ([\w+\/-]+) counters on (?:him|her|it|them|this \w+)\b/gi,
    (_, verb, what, kind) => {
      const srcPerm = Battlefield.getPermById(sourceId);
      const counters = (srcPerm && srcPerm.counters) || {};
      const key = Object.keys(counters).find(k => k.toLowerCase() === kind.toLowerCase());
      const n = key ? counters[key] || 0 : 0;
      return `${verb} a ${n}/${n} ${what}`;
    });
  if (!/\bbase (?:power|toughness)\b/i.test(text)) return text;
  const p = src.power || 0, t = src.toughness || 0;
  const SELF = "this (?:card|creature|permanent)'s";
  // "you may have this card's base power become equal to the total power of all stickers on
  // permanents you control and its base toughness become equal to those stickers' total
  // toughness" (Ambassador Blorpityblorpboop): only power/toughness stickers have a power and
  // toughness (CR 123), summed over the permanents its controller controls as it resolves.
  text = text.replace(new RegExp("\\b(?:you may have )?(this (?:card|creature|permanent))'s base power becomes? equal to the total power of all stickers on permanents you control and its base toughness becomes? equal to those stickers' total toughness\\b", 'gi'),
    (_, subj) => {
      let sp = 0, st = 0;
      for (const [, s] of states) {
        if (s.controller !== src.controller || s.phasedOut) continue;
        for (const k of s.stickers || []) {
          if (k.kind !== 'pt') continue;
          sp += parseInt(k.power, 10) || 0;
          st += parseInt(k.toughness, 10) || 0;
        }
      }
      return `${subj} has base power and toughness ${sp}/${st}`;
    });
  // "…exile them, then shuffle. If you do, this creature has base power and base toughness each
  // equal to the number of cards exiled this way" (Trench Gorger): the cards exiled with it.
  text = text.replace(/\b(this (?:card|creature|permanent)) has base power and (?:base )?toughness each equal to the number of cards exiled this way\b/gi,
    (_, subj) => {
      const n = (Battlefield.exile || []).filter(e => e.exiledWithId === sourceId).length;
      return `${subj} has base power and toughness ${n}/${n}`;
    });
  text = text
    .replace(new RegExp("\\b(base power and toughness\\b[^.\\n]*?\\bbecomes?) equal to " + SELF + " power and toughness\\b", 'gi'), `$1 ${p}/${t}`)
    .replace(new RegExp("\\b(base power and toughness\\b[^.\\n]*?\\bbecomes?) equal to " + SELF + " power\\b", 'gi'), `$1 ${p}/${p}`)
    // "It becomes a Treefolk creature with haste and base power and toughness equal to this
    // creature's power and toughness" (Woodcaller Automaton): as the ability resolves, written
    // as the usual "becomes an 8/8 Treefolk creature with haste".
    .replace(new RegExp("\\b(becomes?) an? ([^.,\\n]*?) with (?:([^.\\n]*?),? and )?base power and toughness equal to " + SELF + " power and toughness\\b", 'gi'),
      (_, verb, what, rest) => `${verb} ${/^(?:8|11|18)\b/.test(String(p)) ? 'an' : 'a'} ${p}/${t} ${what}${rest ? ' with ' + rest : ''}`)
    .replace(/\bIts (base power and toughness) becomes? (\d+\/\d+)/g, 'It has $1 $2')
    .replace(/\bits (base power and toughness) becomes? (\d+\/\d+)/g, 'it has $1 $2');
  const single = new RegExp("\\b(?:you may have )?(this (?:card|creature|permanent))'s base (power|toughness) becomes? (?:equal to )?(?:(\\d+) plus )?the (number of|greatest power among) ([^.;\\n]+?)(?=\\s+until\\b|[.;\\n]|$)", 'gi');
  return text.replace(single, (whole, subj, stat, plus, kind, desc) => {
    let n = null;
    if (/^number/i.test(kind)) {
      n = _computeForEachCount(desc.trim(), states, src, null);
      const own = desc.trim().match(/^(\w+) cards in your graveyard$/i);
      if (n == null && own) {
        const me = (Battlefield.players || []).find(pl => pl.id === (src.controller || 'player_0'));
        n = ((me && me.graveyard) || []).filter(c => _zoneCardMatchesQualifier(_cardAsThere(c, me.id, 'graveyard'), own[1])).length;
      } else if (n == null && /^\w+ (?:you control|on the battlefield)$/i.test(desc.trim())) n = _computeCountClause(desc, states, src);
    } else if (/^other creatures you control$/i.test(desc.trim())) {
      n = 0;
      for (const [id, st] of states) {
        if (id === sourceId || !st.types || !st.types.includes('Creature') || st.controller !== src.controller) continue;
        n = Math.max(n, st.power || 0);
      }
    }
    if (n == null) return whole;
    return `${subj} has base ${stat.toLowerCase()} ${n + (plus ? parseInt(plus, 10) : 0)}`;
  });
}

// A target's power or toughness bound that a fired ability takes from its source or the board, written out as
// a number from the snapshot the ability was fired against, so the target words read "with power
// N or less" (CR 608.2h: the comparison is made as the ability resolves; the site's model of that
// moment is the fire-time snapshot). Each result no longer matches, so a saved board replays it.
//   "gain control of up to one target creature with lesser power" (Rangers of Ithilien)
//   "target creature with power less than [or equal to] this creature's power" (Vodalian
//    Mindsinger, Old Man of the Sea; Yasova Dragonclaw's own name)
//   "target creature with power less than or equal to the number of Islands you control"
//    (Vedalken Shackles; Beguiler of Wills)
//   "Creatures you control with power less than Lena's power gain indestructible" (Lena, Selfless
//    Champion): not a target, but the group is judged as the ability resolves all the same
//   "target creature you control with toughness less than this creature's power" (Stone Giant):
//    the target's toughness against the source's power, "with toughness N or less"
// Not "that creature's power" (another target: Spawnbroker), a cost paid ("removed this way"), a
// count the snapshot cannot give, or a quoted ability, granted to something else whose own power
// its "this creature" means (Firja's Retribution's Angels).
function _fireTimeTargetPowerBound(text, states, sourceId) {
  const src = states && states.get(sourceId);
  if (!src || !/\b(?:lesser power|(?:power|toughness) less than)\b/i.test(text)) return text;
  if (text.includes('"')) return text.split('"').map((seg, i) => i % 2 ? seg : _fireTimeTargetPowerBound(seg, states, sourceId)).join('"');
  const p = src.power || 0;
  const bound = (n, stat) => `with ${(stat || 'power').toLowerCase()} ${n} or less`;
  text = text.replace(/\b(target\b[^.;\n]*?)\bwith (equal or )?lesser power\b/gi, (_, pre, eq) => pre + bound(eq ? p : p - 1));
  const name = String(src.name || '').toLowerCase().replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const short = name.split(',')[0];
  const self = `this (?:creature|card|permanent|artifact|enchantment)|${name}${short !== name ? '|' + short : ''}`;
  text = text.replace(new RegExp(`\\bwith (power|toughness) less than (or equal to )?(?:${self})'s (power|toughness)\\b`, 'gi'),
    (_, stat, eq, srcStat) => {
      const v = /^t/i.test(srcStat) ? (src.toughness || 0) : p;
      return bound(eq ? v : v - 1, stat);
    });
  return text.replace(/\b(target\b[^.;\n]*?)\bwith (power|toughness) less than (or equal to )?the number of ([^.;,\n]+?)(?=\s+(?:for as long as|until|and)\b|[.;,\n]|$)/gi,
    (whole, pre, stat, eq, desc) => {
      // ("… the number of +1/+1 counters removed this way" — Simic Manipulator — is a cost paid,
      // asked for as X: _fireTimeCardValueAsX.)
      if (/\bthis way\b/i.test(desc)) return whole;
      const n = _computeForEachCount(desc.trim(), states, src, null);
      return n == null ? whole : pre + bound(eq ? n : n - 1, stat);
    });
}

/* "… Then if <condition>, <continuous effect>" inside a fired ability (Ogre Chitterlord, Strider,
   Ranger of the North). Not "Then if you do, …". */
const _THEN_IF_RE = /\s+Then if (?!you do\b)([^,.]+),\s*(?=[^.]*\b(?:gets?|gains?|has|have|becomes?|loses?)\b)/g;

/* Fire-time rewrites of "becomes" abilities whose wording hides the subject or the number.
   Each result no longer matches its own pattern, so a saved board replays it unchanged. */
/* A number a fired ability takes from a card that is not on the battlefield (the card just
   exiled, discarded or revealed, the spell just cast), or from how many counters its cost
   removed, is asked for as X. Returns the text with
   X left in it and the "where X is …" clause gone, or null when the text has no such number. */
function _fireTimeCardValueAsX(text) {
  const before = text;
  // "… with power and toughness each equal to that spell's mana value" (Veiled Sentry).
  text = text.replace(/\b(becomes?) an? ([^.]*?) with power and toughness each equal to that (?:spell|card)'s mana value/gi, '$1 an X/X $2');
  const where = /,?\s+where X is (?:that (?:card|spell)|the (?:discarded|exiled|revealed) card)'s mana value/i;
  if (where.test(text) && /[+-]X\/|\bX\/X\b/.test(text)) text = text.replace(where, '');
  // A number of counters the player chose to remove as the cost: "{T}, Remove one or more +1/+1
  // counters from this creature: Gain control of target creature with power less than or equal
  // to the number of +1/+1 counters removed this way" (Simic Manipulator). Not a card in a
  // graveyard ("target creature card with mana value …": Vhal).
  text = text.replace(/\b(target (?:(?!\bcards?\b)[^.;])*?)\bwith (power|toughness|mana value) less than or equal to the number of [\w+\/-]+ counters removed this way\b/gi,
    (_, pre, stat) => `${pre}with ${stat.toLowerCase()} X or less`);
  // "… target creature with that spell's mana value" (Skyfire Kirin).
  text = text.replace(/\b(target (?:(?!\bcards?\b)[^.;])*?)\bwith that (?:spell|card)'s mana value\b/gi, '$1with mana value X');
  if (text === before) return null;
  // "When you exile a card this way, target creature …" / "When you cast that spell, this
  // creature …" (Cait Sith, Ogre Battlecaster): the next thing that happens.
  return text.replace(/(^|\.\s+)when you (?:exile a card this way|cast that spell),\s*(\w)/gi, (_, pre, ch) => pre + ch.toUpperCase());
}
/* Fire-time rewrites for an object the ability itself has just moved or made, which the
   effect then speaks of as "that creature", "it" or "the token". The object is added to the
   battlefield by hand and picked. Each result no longer matches its own pattern. */
function _fireTimeNewObjectRewrites(text) {
  // "exile up to one target instant or sorcery card …. If a card is exiled this way, that
  // creature gains "…"" (Massimo, the Magician): assumed done, as "if you do" is.
  text = text.replace(/(^|\.\s+)if a card is exiled this way,\s*(\w)/gi, (_, pre, ch) => pre + ch.toUpperCase());
  // "choose target permanent card in your graveyard. … If you do, return the chosen card from
  // your graveyard to the battlefield and it gains "…"" (Spirit-Sister's Call).
  text = text.replace(/^choose target (creature|land|artifact|enchantment|planeswalker|permanent) card in your graveyard\.[^"]*?\breturn the chosen card from your graveyard to the battlefield and it (gains?|gets|has)\b/i,
    (_, kind, verb) => `Target ${kind.toLowerCase()} ${verb}`);
  // "create a token that's a copy of it. If the token isn't a creature, it becomes a 2/2 Robot
  // Villain creature in addition to its other types." (Ultron, Artificial Malevolence).
  text = text.replace(/\bcreate a token that's a copy of [^.]+\.\s+If (?:the|that) token (isn't an? \w+), it (becomes?)\b/i,
    (_, cond, verb) => `Choose target token. If it ${cond}, it ${verb}`);
  return text;
}
/* "Earthbend N" written out as what it does to the land: "Target land you control becomes a 0/0
   creature with haste that's still a land." (the keyword's reminder text, which is stripped
   before parsing). The +1/+1 counters are put on by hand, as for any other spell or ability,
   so the number and its "where X is …" clause are dropped. Run on a card's text and on a fired
   ability's; the result holds no "earthbend N", so running it twice changes nothing. */
function _writeOutEarthbend(text) {
  if (!/\bearthbend\s+(?:\d+|X)\b/i.test(text)) return text;
  text = text
    // Counters and untapping are not characteristics (Toph, Hardheaded Teacher; Avatar Kyoshi, Earthbender).
    .replace(/\s*If [^,.]+, put an additional \+1\/\+1 counter on that land\./gi, '')
    .replace(/(\bearthbend\s+(?:\d+|X)),\s*then untap that land\b/gi, '$1')
    // "earthbend 1, then earthbend 1" (Dai Li Agents): one land a firing.
    .replace(/(\bearthbend\s+(?:\d+|X)),\s*then earthbend\s+(?:\d+|X)\b/gi, '$1');
  // Not "When that creature dies this turn, you earthbend 4" (Fatal Fissure): that happens later, if at all.
  return text.replace(/(,\s*then\s+|\bthen\s+)?(?<!\byou\s)\bearthbend\s+(?:\d+|X)\b(?:,\s*where X is [^.\n]*)?/gi, (m, then, offset, whole) => {
    const midSentence = then && then.startsWith(',');
    const opens = midSentence || /(?:^|[.\n\u2022\u2014:])\s*$/.test(whole.slice(0, offset));
    return (midSentence ? '. ' : '') + (opens ? 'T' : 't') + "arget land you control becomes a 0/0 creature with haste that's still a land";
  });
}
/* "Until end of turn, that creature gets +2/+0, gains trample if it's red, and gains vigilance
   if it's white." (Aurelia, Exemplar of Justice): a list whose later items each carry their own
   "if it's …" is written out as the sentence without them and one rider sentence an item,
   "… gets +2/+0. If it's red, it gains trample until end of turn. If it's white, it gains …",
   the form the rider parser reads (Wedding Invitation). Run on a card's text and on a fired
   ability's; the result holds no such list, so running it twice changes nothing. */
function _writeOutConditionalItems(text) {
  text = _writeOutPronounConditionalItems(text);
  if (!/\sif it's\s[^.,\n]+,\s+and\s/i.test(text)) return text;
  return text.replace(
    /((?:(until end of turn),\s+)?[^.,\n"]+?\s(?:gets?|gains?|has)\s[^.,\n"]+?)((?:,\s+(?:and\s+)?(?:gets?|gains?|has)\s[^.,\n"]+?\sif it's\s[^.,\n"]+){2,})\./gi,
    (whole, head, duration, items) => {
      const riders = items.split(/,\s+(?:and\s+)?/).filter(Boolean)
        .map(item => item.match(/^(gets?|gains?|has)\s+(.+?)\s+if it's\s+(.+)$/i));
      if (riders.some(r => !r)) return whole;
      return head + '.' + riders.map(r => ` If it's ${r[3]}, it ${r[1]} ${r[2]}${duration ? ' until end of turn' : ''}.`).join('');
    });
}
/* "Until your next turn, it gains trample if you control a Dwarf and hexproof if you control an
   Elf." (Doors of Durin, fired): a pronoun subject ("it", "they", "that creature") whose items each
   carry their own "if …" lost every item after the first. Written out as one rider sentence an
   item, "If you control a Dwarf, it gains trample until your next turn. If you control an Elf, it
   gains hexproof until your next turn.", the form the rider parser reads; an item without a verb
   takes the one before it. Only when every item has its own condition, and no condition holds a
   comma. Running it twice changes nothing. ("That permanent becomes saddled if it's a Mount and becomes
   an artifact creature if it's a Vehicle": Alacrian Armory.) */
function _writeOutPronounConditionalItems(text) {
  if (!/\sif\s[^.\n]*\sif\s/i.test(text)) return text;
  return text.replace(/(^|[.\n]\s*)((?:until (?:end of turn|your next turn),\s+)?)(it|they|that creature|that permanent)\s+(gains?|gets?|has|have|becomes?)\s+([^.\n"]+)\./gi,
    (whole, before, lead, subject, verb, body) => {
      const keys = [...body.matchAll(/\sif\s/gi)];
      if (keys.length < 2) return whole;
      const items = [];
      let from = 0;
      for (let i = 0; i < keys.length; i++) {
        const content = body.slice(from, keys[i].index).trim();
        let end = body.length, next = body.length;
        if (i + 1 < keys.length) {
          const seps = [...body.slice(keys[i].index, keys[i + 1].index).matchAll(/,\s*(?:and\s+)?|\s+and\s+/g)];
          if (!seps.length) return whole;
          const last = seps[seps.length - 1];
          end = keys[i].index + last.index;
          next = end + last[0].length;
        }
        const cond = body.slice(keys[i].index + keys[i][0].length, end).trim();
        // (Not an item of no condition before them: "gets +2/+0, gains trample if it's red, …" is Aurelia's.)
        if (!content || !cond || /,/.test(cond) || /,|\b(?:if|until|unless)\b/i.test(content)) return whole;
        items.push([content, cond]);
        from = next;
      }
      let v = verb;
      const until = lead ? ' ' + lead.replace(/,\s+$/, '').toLowerCase() : '';
      const pron = subject.toLowerCase();
      return before + items.map(([content, cond], i) => {
        const own = content.match(/^(gains?|gets?|has|have|becomes?)\s+(.+)$/i);
        if (own) { v = own[1]; content = own[2]; }
        return (i ? ' ' : '') + `If ${cond}, ${pron} ${v} ${content}${until}.`;
      }).join('');
    });
}
/* "… put a +1/+1 counter on that creature, it gains haste until end of turn, and it becomes a
   Vampire in addition to its other types." (Olivia, Mobilized for War): a counter placed and then
   two things said about the same object, as one comma list. Written out as one sentence each,
   "… on that creature. It gains haste until end of turn. It becomes a Vampire …", which the
   parsers read. Run on a card's text and on a fired ability's; running it twice changes nothing. */
function _writeOutPronounClauseList(text) {
  const verb = '(?:gains?|gets?|has|have|becomes?|loses?)';
  return text.replace(
    new RegExp(`(\\bput [^.,\\n"]+ counters? on [^.,\\n"]+),\\s+(it|they|that creature)\\s+(${verb}\\s[^.,\\n"]+),\\s+and\\s+(?:it|they|that creature)\\s+(${verb}\\s[^.\\n"]+)\\.`, 'gi'),
    (whole, counters, pronoun, first, second) => {
      const subject = pronoun.charAt(0).toUpperCase() + pronoun.slice(1).toLowerCase();
      return `${counters}. ${subject} ${first}. ${subject} ${second}.`;
    });
}
// ("becomes an X/X Cat" reads "a 2/2 Cat" once X is a number.)
/* A text without its "where X is …" (the number is asked for, and typed in for X). Not one that goes on to say what Y is. */
function _withoutWhereX(text) {
  return String(text || '').replace(/,?\s*where\s+X\s+is\s+(?![^.;\n]*\bY\s+is\b)((?:[^.,;"\n]|,\s+(?=rounded\b))+)/gi, '');
}
function _fixNumberArticle(text) {
  return text.replace(/\b(an?) (?=(\d+)\/\d)/gi, (m, art, n) => (/^(?:8\d*|11|18)$/.test(n) ? 'an ' : 'a '));
}
function _fireTimeBecomesRewrites(text, playerCount) {
  // "for each player, choose up to one other target artifact or creature that player controls.
  // For as long as this creature remains on the battlefield, the chosen permanents become …"
  // (Kitesail Larcenist): as many targets as there are players.
  text = text.replace(/^for each player, choose up to one (other )?target ([^.]+?) that player controls\.\s+For as long as ([^,]+), the chosen permanents (become\b[^]*?)\.?\s*$/i,
    (_, other, kinds, lasts, rest) => `Up to ${playerCount} ${other || ''}target ` +
      kinds.replace(/\b(artifact|creature|land|enchantment|planeswalker|permanent)\b/gi, '$1s') + ` ${rest} for as long as ${lasts}.`);
  // "for each opponent, choose up to one target nonland permanent that opponent controls. Untap those permanents. They phase out."
  // (The Doctor's Childhood Barn): as many targets as there are opponents.
  text = text.replace(/^for each opponent, choose up to one target ([^.]+?) that opponent controls\.\s+(?:Untap those \w+\.\s+)?They phase out\b/i,
    (_, kind) => playerCount > 2 ? `Up to ${playerCount - 1} target ${kind}s your opponents control phase out` : `Up to one target ${kind} an opponent controls phases out`);
  // "you may pay {1}{G} any number of times. When you pay this cost one or more times, put that
  // many +1/+1 counters on this creature, then up to that many target lands you control become …"
  // (Primal Adversary).
  text = text.replace(/^you may pay [^.]+ any number of times\.\s+When you pay this cost one or more times,\s*(put that many [^.]*?),\s+then (up to that many target\b[^]*)$/i,
    (_, counters, rest) => (counters.charAt(0).toUpperCase() + counters.slice(1) + '. ' + rest.charAt(0).toUpperCase() + rest.slice(1)).replace(/\bthat many\b/gi, 'X'));
  // "For each fellowship vote, the voter chooses a creature they control. You gain control of each
  // creature chosen this way, and they gain "…"" (Elrond of the White Council): the creatures
  // chosen are picked from the list, as many as there were votes.
  text = text.replace(/\b(y)ou gain control of each (creature|permanent|artifact|land|enchantment) chosen this way,?\s+and they (?=(?:gain|get|have|lose|become)\b)/gi,
    (_, y, noun) => `${y === 'Y' ? 'G' : 'g'}ain control of any number of target ${noun.toLowerCase()}s. They `);
  // "This creature becomes a legendary creature named Mileva, the Stalwart, it has base power
  // and toughness 5/5, and it gains "…"" (Tenth District Hero): one sentence a clause, each
  // about the source.
  // "you may have this card become a legendary Equipment artifact named …" (The Irencrag): done.
  text = text.replace(/^you may have (this \w+) become\b/i, (_, subject) => 'T' + subject.slice(1) + ' becomes');
  const self = text.match(/^this (creature|land|permanent|artifact|enchantment) becomes?\b/i);
  if (self) {
    text = text.replace(/,\s+(?:and\s+)?it\s+(has|gains?|gets|loses|is)\b/gi, (m, verb, offset, whole) =>
      (whole.slice(0, offset).match(/"/g) || []).length % 2 ? m : `. This ${self[1].toLowerCase()} ${verb}`);
  }
  return text;
}

/* "For as long as …" said first, or about an object the sentence names by a pronoun, written the way the parser reads a duration:
   behind what it holds for. For a fired ability's text and a spell's. A text already written so comes back unchanged. */
function _writeOutDurations(text) {
  if (!/\bas long as\b/i.test(text)) return text;
  const cap = (s) => s.charAt(0).toUpperCase() + s.slice(1);
  return text
    // "For as long as that creature has a bounty counter on it, it has "…"" (Mathas, Fiend Seeker; Obsidian Fireheart; Makeshift
    // Mannequin), "…, it's a Wraith in addition to its other types" (Minas Morgul).
    .replace(/(^|\.\s+|\n)For as long as that (creature|land|permanent) has (an? [\w+/-]+ counter) on it, it( has|'s(?= an?\b)) ((?:"[^"]*"|[^."\n])+?)(?:\.|(?<=")(?=\s|$))/gi,
      (_, pre, noun, counter, verb, rest) => `${pre}That ${noun.toLowerCase()} ${verb === "'s" ? 'is' : 'has'} ${rest} for as long as it has ${counter} on it.`)
    // "you may have an opponent gain control of it. If you do, it's goaded for as long as they control it" (Vislor Turlough): picking the
    // opponent takes up the offer.
    .replace(/^you may have an opponent gain control of (?:it|this (\w+))\. If you do, (?:it's|it is|this \w+(?: is|'s)) goaded for as long as they control (?:it|this \w+)\./i,
      (_, noun) => `An opponent gains control of this ${noun || 'creature'}. It's goaded for as long as that player controls it.`)
    // "Whenever this Equipment becomes attached to a creature, for as long as this Equipment remains attached to it, you may have that
    // creature become a copy of …" (Blade of Shared Souls, Assimilation Aegis): the creature it is attached to now.
    .replace(/^for as long as (this \w+) remains attached to it, (?:you may have )?that creature becomes? (a copy of [^.\n]+)\./i,
      (_, self, copy) => `Equipped creature becomes ${copy} for as long as ${self} remains attached to it.`)
    // "… suspect target creature an opponent controls. As long as this enchantment remains on the battlefield, that creature is also
    // goaded." (Hot Pursuit): what a resolving ability makes lasts so long, and does not come back (CR 611.2b).
    .replace(/(\.\s+)As long as (this [\w-]+ remains on the battlefield), (that creature [^."\n]+)\./g,
      (_, pre, dur, what) => `${pre}${cap(what)} for as long as ${dur}.`);
}

/* Whom a trigger's condition is about, in all its words, so that "it" is picked from those and no others (CR 603.2, 608.2h): "a creature you control
   with flying enters" (Dragon Tempest) gives "creature you control with flying", "a creature you control that's enchanted or equipped attacks"
   (Reyav) "creature you control that's enchanted or equipped". A creature that attacks you is an opponent's. Null when the condition names no permanent,
   or one that has left ("dies"): what comes back is a new object, judged by none of it. */
const _COUNTERS_PUT_ON_RE = /^whenever you put (?:one or more|an?) (?:[\w+\/-]+ )?counters? on an?(?:other)? ([^,]+)$/i;   // (Kros, Defense Contractor.)
const _TRIGGER_SUBJECT_RE = /^(?:when(?:ever)?|as) (?:this [\w-]+ or )?an?(?:other)? (.+?) (?=(?:attacks?|blocks?|enters?|becomes?|is dealt|deals?|gains?|loses?|is turned|mutates|explores|connives|transforms)\b)([^,]*)/i;
function _triggerSubjectOf(cond) {
  const put = _COUNTERS_PUT_ON_RE.exec(String(cond || '').trim());
  if (put) return put[1];
  const m = _TRIGGER_SUBJECT_RE.exec(String(cond || '').trim());
  if (!m || !/\b(?:creature|permanent|artifact|enchantment|land|planeswalker|battle|token|you control|an opponent controls|you don't control)\b|^[A-Z][\w'-]+$/.test(m[1])) return null;
  if (/\b(?:player|opponent|spell|card|ability|source|dies|leaves|put into|dealt damage)\b(?! controls?\b)/i.test(m[1])) return null;
  let words = m[1].replace(/ this turn$/i, '');
  if (/^enchanted (?:creature|permanent)$/i.test(words)) words = words.replace(/^enchanted (\w+)$/i, "$1 that's enchanted");   // (Mazzy: not what an Aura is on.)
  if (/^attacks? (?:you\b(?! or a player)|you or a planeswalker you control)/i.test(m[2]) && !/\bcontrols?\b/i.test(words)) words = words.replace(/^((?:[\w'-]+,? )*?[\w'-]+)(?= with | that |$)/i, '$1 an opponent controls');
  return words;
}

/* What a fired ability copies when its text calls it "it", "that creature" or "the sacrificed creature": "Whenever a Dragon you control enters, you
   may have Sarkhan become a copy of it", "{1}, Sacrifice another creature: 'Dane becomes a copy of the sacrificed creature". Returns { words
   ("Dragon you control"), another (not the ability's own source), attached (what the Aura is on, Infinite Reflection) }, or null where the text
   names a target or a choice of its own. text: the ability as printed. */
function _copiedByPronoun(text) {
  const line = _stripAbilityWord(String(text || '').split('\n')[0]);
  const at = /\bbecomes? (?:a copy|copies) of (it|that (?:creature|permanent|artifact|enchantment|land|token)|the (?:sacrificed|exiled) \w+)\b/i.exec(line);
  if (!at) return null;
  const paid = /^the /i.test(at[1]) && /^[^"]*?\b(?:sacrifice|exile) (an?(?:other)?) ([^:,]+?)(?:,[^:]*)?:/i.exec(line);
  if (paid) return { words: /\bcontrol\b/i.test(paid[2]) ? paid[2] : paid[2] + ' you control', another: /^another/i.test(paid[1]) };
  const when = /^(when(?:ever)? [^,]+),/i.exec(line);
  if (!when || /\b(?:target|choose|reveal|exile|card|create)\b/i.test(line.slice(when[0].length, at.index).replace(/\bthis card\b/gi, ''))) return null;
  if (/^when(?:ever)? (?:this aura|this card) enters attached to\b/i.test(when[1])) return { attached: true };
  // (What died is off the battlefield; the one still there that stands for it is not the ability's own source.)
  const died = /^when(?:ever)? an?(?:other)? (.+?) dies$/i.exec(when[1]);
  const words = died ? died[1] : _triggerSubjectOf(when[1]);
  return words ? { words, another: !!died || /^when(?:ever)? another\b/i.test(when[1]) } : null;
}

/* The creature a trigger is about beside its own source, or beside what the source is attached to: "Whenever this creature blocks or becomes
   blocked by a creature, that creature gets +1/+1" (Flailing Drake), "Whenever enchanted creature deals damage to a creature, gain control
   of the other creature" (Charisma). fullText: the trigger as printed. Null, or { words: "nonartifact non-Dragon creature", attached (the
   subject is what the source is attached to), fights: 'blockedBy' | 'blocking' | 'either' (how it met the subject, _foughtBy), or null }. */
const _OTHER_CREATURE = '(?:the other|that|the blocking|the) creature';
function _otherCreatureOfTrigger(fullText) {
  const line = _stripAbilityWord(String(fullText || '').split('\n')[0]);
  let m = /\bwhen(?:ever)? (this (?:creature|card)|equipped creature|enchanted creature) (deals (?:combat )?damage to|blocks or becomes blocked by|becomes blocked by|blocks) (?:an? |one or more )?((?:(?:non-?)?[\w-]+,? )*?)creature\b[^,\n]*,([^\n]*)/i.exec(line);
  let [subject, verb, kind, rest] = m ? m.slice(1) : [];
  if (!m) {
    m = /^when(?:ever)? an? ((?:[\w-]+ )*?)creature blocks this creature,([^\n]*)/i.exec(line);
    if (!m) return null;
    [subject, verb, kind, rest] = ['this creature', 'becomes blocked by', m[1], m[2]];
  }
  if (!new RegExp('\\b' + _OTHER_CREATURE + '\\b', 'i').test(rest) || /\btarget\b/i.test(rest)) return null;
  verb = verb.toLowerCase();
  return { words: kind.replace(/,/g, '').toLowerCase().replace(/\bnon-(\w)/g, (_, c) => 'non-' + c.toUpperCase()) + 'creature', attached: !/^this/i.test(subject),
    fights: verb === 'blocks' ? 'blockedBy' : verb === 'becomes blocked by' ? 'blocking' : /^blocks/.test(verb) ? 'either' : null };
}
// The creatures that block it (kind 'blocking'), that it blocks ('blockedBy'), or 'either', on these states. Ids.
function _foughtBy(permId, kind, states) {
  const out = [], own = states && states.get(permId), blocks = (s) => (s && (s.traits || []).includes('Blocking') && s.blockingId) || null;
  if (kind !== 'blocking' && blocks(own)) out.push(own.blockingId);
  if (kind !== 'blockedBy' && states) for (const [id, st] of states) if (id !== permId && blocks(st) === permId) out.push(id);
  return out;
}

/* The color a fired ability asks for in a pop-up before it goes on the timeline: "protection from the color of your choice" (Mother of Runes),
   "Choose a color. … hexproof from that color … creatures of that color" (Skrelv). Returns what writes the picked color word into the text, or
   null when none is asked. (Asked on the row instead: "becomes the color of your choice", Mondo Gecko.) The site and the checks all go by this. */
function _colorQuestion(text) {
  if (/\bgains?\s+protection\s+from\s+the\s+color\s+of\s+your\s+choice/i.test(text)) return (word) => text.replace(/the\s+color\s+of\s+your\s+choice/i, word);
  if (/^choose a color\./i.test(text) && /\bthat color\b/i.test(text)) return (word) => text.replace(/^choose a color\.\s*/i, '')
    .replace(/\b(\w+) of that color\b/gi, `${word} $1`).replace(/\bthat color\b/gi, word);
  return null;
}

/* "Protection from each of that spell's colors" (Opal Titan): the spell is not on the board, so its colors are asked as the ability is fired
   and written in; none for a colorless spell. */
const _SPELL_COLORS_RE = /\s+with protection from each of that spell's colors\b/i;
function _writeSpellColors(text, colorWords) {
  return text.replace(_SPELL_COLORS_RE, colorWords.length ? ' with ' + colorWords.map(c => 'protection from ' + c.toLowerCase()).join(' and ') : '');
}

/* "Choose target permanent you control. Creatures you control gain protection from each of that permanent's colors" (Samite Elder), "exile
   target creature …. Legendary creatures you control gain protection from each of that creature's colors" (Eowyn, Fearless Knight): the colors
   are another object's, picked once the ability is fired. Returns { text, pick } or null. */
function _colorsFromOtherObject(text) {
  if (!/\bprotection from each of that (?:permanent|creature|artifact|enchantment|land|planeswalker)'s colors\b/i.test(text)) return null;
  const m = text.match(/^([^.]*?)\btarget ([^.]+)\.\s+/i);
  if (!m) return null;
  let filter = m[2].trim();
  const you = / you control\b/i.test(filter), opp = / (?:an opponent controls|you don't control)\b/i.test(filter);
  filter = filter.replace(/ (?:you control|an opponent controls|you don't control)\b/i, '');
  const greater = / with greater power$/i.test(filter);   // (than the ability's source)
  filter = filter.replace(/ with greater power$/i, '');
  const plain = text.slice(m[0].length);
  return { text: plain, plain, original: text, pick: { filter, isTarget: true, excludeSource: false, youControl: you, opponentControls: opp, greaterPower: greater, label: 'Colors from' } };
}

/* "Gain control of all artifacts that player controls", "goad each creature that player controls" (Hellkite Tyrant, Marisi): a group of one
   player's, named by what happened. An attack names the defending player; combat damage and a clash an opponent, who is picked (and is the one
   attacked when the board shows it: attackedByDamageDealer). Not a target ("target creature that player controls"), nor Jurin's "each creature
   you control attacking a player", where it is each creature's own. */
function _nameThatPlayersGroup(text, trigCond) {
  if (!/\bthat player controls\b/i.test(text) || /\btarget (?:player|opponent)\b|\battacking a player\b/i.test(text)) return text;
  const who = /\bcombat damage to (?:a player|an opponent|one or more players)\b|\bclash with an opponent\b/i.test(trigCond) ? 'target opponent controls'
    : /\battacks?$/i.test(trigCond.trim()) ? 'defending player controls' : null;
  if (!who) return text;
  return text.replace(/(^|[^\w'])((?:all|each|every|other|creatures|permanents|lands|artifacts|enchantments)\b[^.,;"]*?) that player controls\b/gi,
    (m, pre, group) => /\btarget\b/i.test(group) ? m : `${pre}${group} ${who}`);
}
/* The same in a spell. "Clash with an opponent. If you win, creatures that player controls don't untap" (Pollen Lullaby). "Destroy target
   creature an opponent controls. Each other creature that player controls gets -2/-0" (Public Execution): the opponent is picked, as the
   creature destroyed is not. "Target creature an opponent controls blocks this turn if able. … Other creatures that player controls can't
   block" (Mark for Death): the controller of the creature picked. */
function _nameSpellsPlayer(text) {
  // (There are no teams on this board: your team is you — Sylvia Brightspear, Dwarven Lightsmith.)
  text = text.replace(/\byour team controls\b/gi, 'you control');
  if (!/\bthat player controls\b/i.test(text)) return text;
  if (/\bclash with an opponent\b/i.test(text)) text = _nameThatPlayersGroup(text, 'clash with an opponent');
  text = text.replace(/\bDestroy (target [\w-]+) an opponent controls\.\s+Each other (\w+) that player controls\b/i, 'Destroy $1. Each $2 target opponent controls');
  return text.replace(/(\btarget (creature|permanent) an opponent controls (?!or\b)[^"\n]*?\.\s+)(Other (?:creature|permanent)s) that player controls\b/i,
    "$1$3 the picked permanent's controller controls");
}
/* Another permanent named in a trigger's condition, beside the card itself: "it" may then be that one. */
const _OTHER_OBJECT_RE = /\b(?:another|other|target|enchanted|equipped|fortified|each(?! (?:turn|combat)\b)|all)\b|\b(?:an?|one or more|two or more|that|those|any)\s+(?:[\w'-]+\s+){0,3}?(?:creatures?|permanents?|artifacts?|lands?|enchantments?|tokens?|planeswalkers?|Vehicles?|Equipment|Auras?)\b|\b(?:an?|another) [A-Z][a-z]+\b/;

/* A keyword given to a card in exile ("exile it with three time counters on it and it gains suspend", Epochrasite; "If the exiled card doesn't have
   suspend, …") or to the instant or sorcery spell just cast ("it gains rebound", Ojer Pakpatiq) reaches no permanent: that sentence is taken out. */
function _dropGrantsElsewhere(text, fullText) {
  const GRANT = '(?:it|that (?:card|spell)|those spells|the exiled card|(?:each )?cards? exiled this way(?: that (?:don\'t|doesn\'t) have [a-z ]+?)?) gains? [a-z ]+?';
  if (/\bexil(?:e|ed|es)\b/i.test(text + ' ' + (fullText || '')) && /\btime counters? on\b/i.test(text)) {
    text = text.replace(new RegExp(`(\\btime counters? on [^.\\n]*?) and ${GRANT}(?=\\.|$)`, 'gi'), '$1')
      .replace(new RegExp(`([.,] )(?:then )?(?:if [^,.]*, )?${GRANT}(?:\\.|$)`, 'gi'), '$1');
  }
  // "Exile a card from your hand and put three refine counters on it. It gains "At the beginning of your upkeep, if this card is exiled, …" and "…""
  // (Uvilda, Alaundo the Seer): the card in exile. Not one put back onto the battlefield, nor a target named beside it.
  text = text.replace(/(\bexiles? (?:an?|one|that|the top|up to \w+|\w+) (?:(?!\b(?:target|return|battlefield|token)\b)[^."])*?\bcards?\b(?:(?!\b(?:target|return|battlefield|token)\b)[^."])*\.) (?:it|they|that card|those cards|each of them|each of those cards) (?:gains?|has|have) ("[^"]*"|[a-z][a-z ,]*)(?:,? and "[^"]*")*\.?/gi, '$1');
  if (/^[^:"]*?\bwhen(?:ever)? you cast [^,]*\b(?:instant|sorcery)\b[^,]*,/i.test(fullText || '')) text = text.replace(new RegExp(`(^|[.,] )(?:if [^,.]*, )?${GRANT}(?:\\.|$)`, 'gi'), '$1');
  return text;
}
/* A group or target the text tells by something it did itself, named by what the board shows. `perm` is the spell or fired ability. */
/* "Until your next turn, whenever a creature attacks you or a planeswalker you control, it gets -1/-0 until end of turn" (Tamiyo, Jace),
   "Whenever a creature blocks this turn, it gets +0/+1 until end of turn" (Battle Cry): a creature that attacks later is meant as well, so the
   group is not fixed as the ability resolves. Written as a group of its own ("that come to be attacking you", GROUP_QUALITIES), which is read
   on the board as it is. Only for what the creature itself gets: a target, a counter or a player is another trigger's business. */
function _laterCombatants(text) {
  const write = (lead, who, does, whom, rest) => {
    const [, noun, ctrl] = /^(.+?)((?: you control| an opponent controls| your opponents control)?)$/i.exec(who.trim());
    const plural = noun.trim().split(' ').map((w, i, all) => i < all.length - 1 || /^creatures$/i.test(w) ? w : pluralizeCreatureType(singularizeCreatureType(w) || w)).join(' ');
    const verbs = rest.replace(/\b(gets|gains|has)\b/g, v => ({ gets: 'get', gains: 'gain', has: 'have' })[v]);
    const at = !whom ? '' : /\bopponents?\b/i.test(whom) ? ' your opponents' : ' you';
    return `${lead}${capitalizeFirst(plural)}${ctrl.replace(/an opponent controls/i, 'your opponents control')} that come to be ${/^block/i.test(does) ? 'blocking' : 'attacking'}${at} ${verbs}`;
  };
  const WHO = '(?:an?|one or more) ((?:[a-z\u2019\'-]+ )?[a-z\u2019\'-]+?(?: you control| an opponent controls| your opponents control)?)', DOES = '(attacks?|blocks?)';
  const WHOM = '( you(?: or (?:a planeswalker you control|[^,.]+?))?| one of your opponents)?', GETS = '(?:it|that creature|those creatures) ((?:gets?|gains?|has|have) [^.\\n]*)';
  return text
    .replace(new RegExp(`\\b(?:until your next turn|this turn), whenever ${WHO} ${DOES}${WHOM}, ${GETS}`, 'gi'), (_, who, does, whom, rest) => write('', who, does, whom, rest))
    .replace(new RegExp(`(^|[.\\n]\\s*)whenever ${WHO} ${DOES}${WHOM} this turn, ${GETS}`, 'gi'), (_, lead, who, does, whom, rest) => write(lead, who, does, whom, rest))
    // "Whenever a creature you control enters this turn, put a +1/+1 counter on it and it gains haste until end of turn" (First Day of Class; the
    // counter is put on by hand).
    .replace(/(^|[.\n]\s*)whenever (?:a|another) creature you control enters this turn, (put an? \+1\/\+1 counter on it) and it gains ([^.\n]+)/i, '$1$2. Creatures you control that come to enter gain $3');
}

/* What a card becomes that this text puts onto the battlefield as something else, when no other words name it: the player adds the card and picks it.
     "Return it to the battlefield face down …. It's a Forest land" (Yedora), "Put the top two cards of that player's library onto the battlefield face
     down under your control. They're 2/2 Cyberman artifact creatures" (Cybership): "Turn target … face down. It's …", what it is while face down.
     "… you may pay {1}. If you do, return that card to the battlefield tapped under your control. It's a Treasure artifact with "…," and it loses all
     other card types" (Vraska, the Silencer), "Put target creature card in a graveyard that was milled this turn onto the battlefield …. It's a green
     Mutant with base power and toughness 3/3" (The Master, Transcendent): "Target creature you control becomes …".
     "Assimilate target creature card from a graveyard" (Death Is Irrelevant): what its reminder text says it is; the counter is the player's.
   A manifested or cloaked card is turned over from its own menu, as before. */
/* The same in a spell, for a card it puts onto the battlefield as itself under your control and then speaks of: "Put target creature card from a
   graveyard onto the battlefield under your control. It gains haste" (Grave Upheaval), "Search your library for a basic land card, put it onto the
   battlefield tapped, then shuffle. That land becomes a 0/0 …" (Emergent Sequence): "Target creature you control gains haste", one of your
   permanents of the card's kind (CR 110.2a), picked and no target. The first sentence about it names it; those after point back to that one. */
function _nameTheCardASpellPut(text, perm) {
  return text.split('\n').map(line => {
    const sentences = _splitSentencesOutsideQuotes(line);
    for (let i = 1; i < sentences.length; i++) {
      const m = sentences[i].match(/^((?:until [^,.]+|if x is [^,.]+|then|if you do|when you do),?\s+)?(it's(?= an? )|it(?= (?:gets|gains|has|is|becomes)\b)|that (?:creature|land|permanent|artifact|enchantment)(?= (?:gets|gains|has|is|becomes)\b))\s+([\s\S]*)$/i);
      if (!m) continue;
      const before = sentences.slice(0, i), put = before[i - 1], all = before.join(' ');
      if (!/\b(?:puts?|returns?)\b[^.]*\b(?:on)?to the battlefield\b/i.test(put) || /\bface down\b/i.test(put) || !_enteredUnderYourControl(all)) break;
      const target = put.match(/\b(?:(?:up to \w+|another)\s+)?target\b[\s\S]*$/i);
      if (target && (_returnedCardTargetPhrase(target[0]) || !/^[^.]*?\bcard\b/i.test(target[0]))) break;
      const kinds = [...all.matchAll(/\b((?:(?:[A-Z][\w'-]+|basic|legendary|artifact|creature|land|enchantment|planeswalker|permanent)(?:,? (?:and\/or|or) | ))*(?:artifact|creature|land|enchantment|planeswalker|permanent)) cards?\b/g)].pop();
      if (!kinds) break;
      if (!/\btarget (?![^.]*?\bcards?\b)/i.test(line.replace(/"[^"]*"/g, ''))) perm._nonTargetingSelection = true;
      const lead = m[1] || '';
      sentences[i] = `${lead}${lead ? 't' : 'T'}arget ${kinds[1]} you control ${/^it's$/i.test(m[2]) ? 'is ' : ''}${m[3]}`;
      break;
    }
    return sentences.join(' ');
  }).join('\n');
}
function _nameTheCardPut(text, perm, fullText, printed) {
  if (perm.isSpell) text = _nameTheCardASpellPut(text, perm);
  const pick = (phrase) => { perm._nonTargetingSelection = true; return phrase; };
  const cond = String(fullText || '').split(',')[0];
  const kindOf = (what) => (/\b(?:creature|artifact|enchantment|land|planeswalker)\b(?= cards?\b)/i.exec(what) || /\b((?:non\w+ )*creature)\b[^,]*\b(?:dies|is put into)\b/i.exec(/^(?:it|that card|them|those cards)$/i.test(what.trim()) ? cond : '') || ['', 'permanent']).pop().toLowerCase() || 'permanent';
  text = text.replace(/((?:^|[.,]\s+)(?:you may\s+)?)(return|put) ([^."]+?) ((?:on)?to the battlefield\b[^."]*?\bface down\b[^."]*)\. (It's|They're|That \w+ is|Those \w+ are) (?=[^".]*[^.])/gi, (whole, lead, verb, what, where, is) => {
    const kind = kindOf(what), many = /^(?:They|Those)/i.test(is), n = (what.match(/^(?:the top )?(two|three|four|five) /i) || [])[1];
    const yours = _enteredUnderYourControl(`${verb} ${what} ${where}`) ? ' you control' : '';
    return `${lead.replace(/you may\s+$/i, '')}${/^$|\. *$/.test(lead.replace(/you may\s+$/i, '')) ? 'T' : 't'}urn ${pick(many ? `${n ? 'up to ' + n.toLowerCase() : 'any number of'} other target ${kind}s` : `another target ${kind}`)}${yours} face down. ${many ? "They're" : "It's"} `;
  });
  const its = /\bassimilates?\b/i.test(text) && /\bassimilate\b[^(]*\([^)]*?\bIt's an? (\S+) (\w+) creature and loses all other creature types\.\)/i.exec(printed || '');
  if (its) text = text.replace(/((?:for each opponent, )?)\bassimilate ([^.]+)(?:\.|$)/i, (_, each, what) => {
    const who = !/\bcards?\b/i.test(what) ? what : pick(each ? 'any number of other target creatures you control' : 'another target creature you control');
    return `${/\bcards?\b/i.test(what) ? '' : `Gain control of ${what}. `}${who.charAt(0).toUpperCase() + who.slice(1)} become${each ? '' : 's'} ${/^[aeiou]/i.test(its[1]) ? 'an' : 'a'} ${its[1]}. ${who.charAt(0).toUpperCase() + who.slice(1)} ${each ? `are ${its[2]}s in addition to their` : `is an ${its[2]} in addition to its`} other types.`;
  });
  // "Return target creature card from an opponent's graveyard to the battlefield under their control …. For as long as that creature has a duty
  // counter on it, it is goaded, …" (Immortal Obligation): a creature of theirs, and no target any more.
  text = text.replace(/(\breturn target (\w+) card from an opponent's graveyard to the battlefield under their control\b[^."]*\. For as long as that \2 has an? \w+ counter on it, )it (?=is\b|has\b|gains\b|can't\b)/i,
    (_, head, noun) => `${head}${pick(`target ${noun} an opponent controls`)} `);
  text = text.replace(/(\bIt's an? [^."]* in addition to its other types and )has no abilities\b/i, '$1loses all abilities');   // (Xu-Ifit.)
  return text.replace(/\b((?:return|put) (?:that card|target creature card in a graveyard that was milled this turn) (?:on)?to the battlefield\b[^."]*)\. It's (an? (?![^."]*\bin addition to\b))/gi,
    (_, moved, a) => `${moved}. ${pick(`Another target ${kindOf(/that card/i.test(moved) ? 'that card' : 'creature card').replace(/^non\w+ /, '')}`)}${_enteredUnderYourControl(moved) ? ' you control' : ''} becomes ${a}`);
}
function _nameTheGroupMeant(text, perm) {
  const picks = (who) => { perm._nonTargetingSelection = perm._onePickPerPlayer = true; return Math.max(1, (Battlefield.players || []).length - (who === 'opponent' ? 1 : 0)); };
  // "Each player may put two +1/+1 counters on a creature they control. Goad each creature that had counters put on it this way" (Agitator Ant).
  return text.replace(/\bEach player (?:may put|puts) [\w ]+? (?:[+\w\/-]+ )?counters? on a creature they control\. Goad each creature that had counters put on it this way\b/i,
    () => `Goad up to ${picks()} target creatures`)
    // "Each opponent chooses a creature they control. Tap and goad the chosen creatures" (Fell Beast's Shriek).
    .replace(/\bEach opponent chooses a creature they control\. (?:Tap and )?goad the chosen creatures\b/i,
      () => { const n = picks('opponent'); return n === 1 ? 'Goad up to one target creature an opponent controls' : `Goad up to ${n} target creatures your opponents control`; })
    // "For each attacking creature without flying, its controller may pay {1}. If that player doesn't, creatures you control blocking that
    // creature gain first strike" (Tidal Flats): asked once for all of them.
    .replace(/\bFor each (attacking creature[^,.]*), its controller may (pay [^.]+)\. If that player doesn't, (creatures you control blocking )that creature\b/i,
      'A player may $2. If that player doesn\'t, $3an $1')
    // "Creatures don't untap during target player's next untap step" (Blinding Beam): only that player's untap then.
    .replace(/\b(Creatures|Lands|Permanents) don't untap during target player's next untap step\b/i, "$1 target player controls don't untap during their controller's next untap step")
    // "Choose target creature you don't control and tap it. If …, the chosen creature doesn't untap" (Celestial Regulator).
    .replace(/\bchoose (target [^.]*?creature[^.]*?) and tap it\. (If [^.,]+, )the chosen creature (?=doesn't untap\b)/i, (_, t, cond) => `tap ${t}. ${cond}${t} `)
    // "Put a double strike counter on target creature, then goad each creature that had a double strike counter put on it this way" (Spectacular Showdown).
    .replace(/\b(on target creature), then goad each creature that had an? [\w ]+ counter put on it this way\b/i, '$1. Goad it')
    // "Destroy target blocking creature. Creatures that were blocked by that creature this combat gain trample" (Ride Down): the attacker is picked.
    .replace(/\bDestroy target blocking creature\. Creatures that were blocked by that creature this combat gain\b/i,
      () => { perm._nonTargetingSelection = true; return 'Destroy a blocking creature. Up to one target blocked creature gains'; })
    // "Put three +1/+1 counters on a Cave you control. It becomes …" (Cosmium Confluence): the Cave is picked and is no target.
    .replace(/\bPut (\w+ [+\w\/-]+ counters?) on an? (\w+) you control\. It becomes\b/i,
      (_, what, noun) => { perm._nonTargetingSelection = true; return `Target ${noun} you control becomes`; })
    // "Each of X target creatures you control connive. You may have any number of them phase out" (Change of Plans): those picked phase out.
    .replace(/\bEach of (\w+) (target [^."]+?) connives?\. You may have any number of them phase out\b/i, 'Up to $1 $2 phase out')
    // "Creatures controlled by that player or by that planeswalker's controller can't block" (Concussive Bolt).
    .replace(/\b(creatures) controlled by that player or by that planeswalker's controller\b/i, '$1 target player controls')
    // "Target creature other than the creature tapped this way" (Veteran's Voice), the enchanted creature its cost tapped.
    .replace(/\bother than the creature tapped this way\b/i, 'other than enchanted creature')
    // "Count the number of +1/+1 counters on creatures you control. Creatures … with power less than or equal to that number can't block this
    // turn" (Rumbling Ruin).
    .replace(/\bcount (the number of [^.]+)\.\s+([^."]+? with (?:power|toughness|mana value)) less than or equal to that number ([^."]+)/i, '$2 X or less $3, where X is $1')
    // "One or more target creatures become black" (Touch of Darkness), "up to one hundred target creatures each" (Baldin): the site's any number.
    .replace(/\b(o)ne or more (?=target \w+ (?:becomes?|gets?|gains?|have)\b)|\b(u)p to one hundred (?=target )/gi, (_, a, b) => (a || b) === (a || b).toLowerCase() ? 'any number of ' : 'Any number of ')
    // "… deals 3 damage to any target. If a creature is dealt damage this way, it gets +5/+0 …" (Provoke the Trolls, Burn from Within, Ballista
    // Wielder): of what it can be dealt to, a creature is the one to pick. "… among any number of target creatures. Creatures dealt damage this
    // way can't block this turn" (Huatli), "… to each creature target player controls. Each creature dealt damage this way attacks …" (Aggravate).
    .replace(/\b(deals? [^.]*?\bdamage (?:[^.]*? )?to )any target(\b[^.]*\.\s+)(?:If a creature is dealt damage this way, it|A creature dealt damage this way) (?=(?:gets|gains|loses|becomes)\b|can't (?:attack|block)\b)/i, '$1target creature$2That creature ')
    .replace(/\b(deals? [^.]*?\bdamage [^.]*?\bany number of )(target creatures)\.\s+Creatures dealt damage this way (?=can't (?:attack|block)\b|gain\b|get\b|lose\b)/i, '$1creatures. Any number of $2 ')
    .replace(/\b(deals? [^.]*?\bdamage to )each (creature target (?:player|opponent) controls)\.\s+Each creature dealt damage this way (?=attacks\b|can't\b|gains\b|gets\b|loses\b)/i, 
      (_, lead, who) => { perm._ruleOfThose = true; return `${lead}creatures. Each ${who} `; })
    // "Target opponent chooses a creature they control. You gain control of it" (Sakashima's Will), "Each opponent chooses a creature they
    // control. You gain control of those creatures" (Riches): whatever they choose, and no target.
    .replace(/\bTarget opponent chooses a (creature|permanent|artifact|land) they control\. You gain control of it\b/i, (_, noun) => { perm._nonTargetingSelection = true; return `Gain control of target ${noun} an opponent controls`; })
    .replace(/\bEach opponent chooses a creature they control\. You gain control of those creatures\b/i,
      () => { const n = picks('opponent'); return n === 1 ? 'Gain control of target creature an opponent controls' : `Gain control of up to ${n} target creatures your opponents control`; })
    // "… if that player controls one or more lands with contested counters on them, that creature's controller gains control of one of those lands
    // of their choice and untaps it" (Turf War): the player and the land are picked, neither of them a target.
    .replace(/\bif that player controls one or more (land|creature|permanent)s with ([\w-]+) counters on them, that creature's controller gains control of one of those \1s of their choice and untaps it\b/i,
      (_, noun, kind) => { perm._nonTargetingSelection = true; return `Target player gains control of target ${noun} with ${/^[aeiou]/i.test(kind) ? 'an' : 'a'} ${kind} counter on it`; })
    // "… this Aura gains "Enchanted creature loses flying."" (Earthbind): what the Aura then does, beside the ability it shows.
    .replace(/\b(this Aura gains "(Enchanted \w+ (?!has ')[^"]+?)\.?")\.?(?!\.? Enchanted )/i, (_, all, does) => `${all}. ${does}.`)
    // "Untap enchanted land. You gain control of that land" (Wellspring).
    .replace(/\b((?:un)?tap enchanted (\w+)\. You gain control of )that \2\b/i, '$1enchanted $2')
    // "You may have that creature's base power and toughness become 4/3" (Creepy Puppeteer), of the one other creature that attacks.
    .replace(/^((?:if [^,.]+, )?)you may have that creature's base power and toughness become (\d+\/\d+) until end of turn\b/i,
      (_, lead, pt) => { perm._nonTargetingSelection = true; return `${lead}Another target attacking creature you control has base power and toughness ${pt} until end of turn`; })
    // "… that player may draw a card. If they do, that player can't attack you or permanents you control during their next turn" (Willie Lumpkin),
    // "each player may draw a card. Each opponent who does can't attack you …" (The Second Doctor), "Whenever an opponent casts a spell during
    // their turn, they can't attack you …" (Sandswirl Wanderglyph): none of that player's creatures can. The player is no target.
    .replace(/(^|If they do, )(?:that player|they) (can't attack you\b[^.\n]*?)(?: during their next turn)?(?=[.\n]|$)/i, (_, lead, rule) => { perm._nonTargetingSelection = true; return `${lead}creatures target opponent controls ${rule}`; })
    // (What the land they make has is no part of the question: Zagorka.)
    .replace(/(\beach player may create [^".\n]+?) with "[^"\n]*" (?=Each opponent who does can't attack you\b)/i, '$1. ')
    .replace(/\bEach opponent who does (can't attack you\b[^.\n]*?)(?: during their next turn)?(?=[.\n]|$)/i, (_, rule, at, whole) => {
      // (Each of them is asked about: one may and another not.)
      const you = perm.controller || perm.owner || 'player_0', others = (Battlefield.players || []).filter(pl => pl.id !== you);
      const may = /\beach player may (\w+) ([^.\n"]+)\.\s*$/i.exec(whole.slice(0, at)), did = may ? `${may[1]}s ${may[2]}` : 'does';
      if (others.length > 1) return others.map(pl => `If ${pl.name} ${did}, creatures of ${pl.id} ${rule}`).join('. ');
      perm._nonTargetingSelection = true;
      return `If an opponent does, creatures target opponent controls ${rule}`;
    })
    // "Target creature gains landwalk of each of the land types of the sacrificed land" (Excavator, which sacrifices a basic land): its type is asked.
    .replace(/^(Target creature gains landwalk of )each of the land types of the sacrificed land\b/i, 'Choose a basic land type. $1the chosen type')
    // "A creature you control named Vecna gets +X/+X" (Hand of Vecna, one of its two outcomes): picked, and no target.
    .replace(/^An? (\w+ you control named [^,.]+?) (?=gets\b|gains\b)/, (_, who) => { perm._nonTargetingSelection = true; return `Target ${who} `; })
    // "Search your library for up to two Forest cards, put them onto the battlefield …. If this spell was kicked, untap all Forests put onto
    // the battlefield this way. They become 3/3 green creatures" (Hunting Wilds): the player puts the Forests there and says which they are.
    .replace(/(\bfor (up to \w+) (\w+) cards, put them onto the battlefield\b[^.]*\.\s+If [^.,]+, )untap all \3s put onto the battlefield this way\. They (?=become\b)/i,
      (_, lead, n, noun) => { perm._nonTargetingSelection = true; return `${lead}${n} target ${noun}s you control `; })
    // "Creatures you control get +0/+1 until end of turn. They get an additional +0/+2 until end of turn unless any player pays {2}" (Rhystic Shield).
    .replace(/\b((creatures you control) get [^.]*\. )They (get an additional [^.]*?) unless any player pays (\{[^.]+\})(?=\.|$)/i, (_, lead, who, what, cost) => `${lead}If no player pays ${cost}, ${who.toLowerCase()} ${what}`)
    // "If you have 5 or less life, tap all attacking creatures. Those creatures don't untap …" (Clinging Mists): both under the condition.
    .replace(/(\bif [^.,]+, )(?:un)?tap all ([^.]+?creatures)\. Those creatures (?=don't untap\b)/i, '$1$2 ')
    // "Choose two target creatures controlled by the same opponent. That player chooses one of those creatures. … deals 5 damage to that creature,
    // and the other can't block this turn" (Trial of Agony): the site keeps no damage, so the other is the one to pick.
    .replace(/\bChoose two target creatures controlled by the same opponent\. That player chooses one of those creatures\. ([^.]*? damage to )that creature, and the other (?=can't\b)/i, "$1one of two creatures. Target creature an opponent controls ")
    // "Choose target creature that hasn't been phased out with this Attraction. That creature phases out until you roll …" (Ferris Wheel).
    .replace(/\bChoose (target creature) that hasn't been phased out with this \w+\. That creature (phases out)\b/i, (_, t, does) => `T${t.slice(1)} ${does}`)
    // "Whenever that creature attacks the monarch this turn, it gains …" (Okoye, Mighty and Adored): asked, as the ability is on the board.
    .replace(/\b(on target creature\. )Whenever that creature (attacks) (the monarch) this turn, it (?=gains\b)/i, '$1If that creature $2 $3 this turn, it ')
    // "Tap Rohgahh and all creatures named Kobolds of Kher Keep, then an opponent gains control of them" (Rohgahh of Kher Keep).
    .replace(/\btap (this \w+) and (all creatures named [^.,]+), then an opponent gains control of them\b/i, 'target opponent gains control of $1. That player gains control of $2')
    // "… where X is the number of permanents you've sacrificed this turn. If X is three or more, that creature gains lifelink" (Obsessive Pursuit).
    .replace(/\bwhere X is the number of ([\w ]+?) you've (\w+) this turn\. If X is (\w+) or more, /i, (all, what, did, n) => `where X is the number of ${what} you've ${did} this turn. If you've ${did} ${n} or more ${what} this turn, `)
    // "All creatures banded with it gain first strike" (Icatian Skirmishers), "Attacking creatures banded with this creature gain trample" (Urza's
    // Engine): who is in the band is the players' to say, so they are picked. (The card has the ability itself.)
    .replace(/\b(?:all|attacking) creatures banded with (?:it|this \w+) (?=gain\b)/i, () => { perm._nonTargetingSelection = true; return 'Any number of other target attacking creatures you control '; })
    // "Remove all attacking creatures from combat and untap them. … Each of those creatures attacks that combat if able. They can't attack you or
    // planeswalkers you control that combat" (Illusionist's Gambit): those attacking as it resolved.
    .replace(/\bRemove all (attacking creatures) from combat and untap them\. (After [^.]*\. )Each of those creatures attacks that combat if able\. They (can't attack you or planeswalkers you control) that combat\b/i,
      'Remove them from combat. $2All $1 attack this combat if able. All $1 $3 this combat')
    // "When this creature dies, return it to the battlefield. It's an Aura enchantment with enchant creature you control and "…," and it loses all
    // other abilities" (Bronzehide Lion), "… and "…" Harold and Bob loses all other abilities": the card itself, as the Licids do it.
    .replace(/\breturn it to the battlefield\. It's (an Aura enchantment with enchant (\w+(?: you control)?)) and "([^"]+?)[,.]?"\.? ?(?:(?:and it|this \w+) loses all other abilities\b)?/i,
      (_, aura, what, has) => `this creature loses all other abilities and becomes ${aura}. This Aura gains "${has}." Attach it to target ${what}`)
    // "When Enduring Innocence dies, if it was a creature, return it to the battlefield under its owner's control. It's an enchantment", "… return
    // them to the battlefield. They're an artifact" (Tom, Bert, and William), "… It's a Spirit Detective" (Otherworldly Escort): the card itself,
    // that and nothing else.
    .replace(/\bif they were (an? \w+, return )them\b/i, 'if it was $1it')
    .replace(/(\breturn (?:it|them|this card) to the battlefield(?![^.]*\bface down\b)[^.]*\. )(?:It's|They're|He's|She's) an? (?:(enchantment|artifact|land)|((?:[A-Z][\w'-]+ ?)+))(?=\.|$)/,
      (_, lead, type, kinds) => `${lead}This card becomes ${/^[ae]/.test(type || '') ? 'an' : 'a'} ${type || kinds}`)
    // "Count the number of permanents. If the number is odd, … If the number is even, …" (Chaos Moon): counted once, now.
    .replace(/\bcount (the number of permanents)\. If the number is (odd|even)\b([^\n]*?)\bIf the number is (odd|even)\b/i, (_, what, a, mid, b) => `count them. If ${what} is ${a}${mid}If ${what} is ${b}`)
    // "Exile the top card of your library. If it's a creature card, this creature gets +X/+Y …, where X is the exiled creature card's power and
    // Y is its toughness" (Bioplasm): the two numbers are asked for on the ability's row.
    .replace(/\bIf it's a creature card, (this \w+ gets) (\+X\/\+Y until end of turn), where X is the exiled creature card's power and Y is its toughness/i, '$1 $2, where X and Y are the exiled card\'s power and toughness')
    // "Bolster 2. The chosen creature gains trample until end of turn" (Optimus Prime; CR 701.39a): one with the least toughness, no target.
    .replace(/(\bbolster \w+\. )The chosen creature\b/i, (_, b) => { perm._nonTargetingSelection = true; return b + 'Target creature you control with the least toughness'; })
    // "Choose creatures you control one at a time until each creature you control has been chosen. Each of those creatures gets +1/+1 until end
    // of turn for each creature chosen before it" (Starlight Spectacular): picked in that order.
    .replace(/\bchoose creatures you control one at a time until each creature you control has been chosen\. Each of those creatures gets (\+\d+\/\+\d+) until end of turn for each creature chosen before it\b/i, (_, pt) => {
      perm._nonTargetingSelection = true;
      const n = [...Battlefield.getAllFinalStates().values()].filter(st => (st.types || []).includes('Creature') && st.controller === perm.controller).length;
      return `until end of turn, up to ${Math.max(2, n)} target creatures you control each get ${pt} for each creature chosen before it`;
    })
    // "Choose exactly two creatures you control. You draw X cards and the chosen creatures get +X/+X and gain trample" (Spry and Mighty).
    .replace(/\bChoose exactly two creatures you control\. You draw (X|\d+) cards and the chosen creatures get\b/i,
      (_, x) => { perm._nonTargetingSelection = true; return `You draw ${x} cards. Two target creatures you control each get`; })
    // "You may suspect one of the other creatures" (Frantic Scapegoat): one of those that entered, which is no target.
    .replace(/\bsuspect one of the other creatures\b/i, () => { perm._nonTargetingSelection = true; return 'suspect another target creature you control'; })
    // "Gain control of that creature until end of turn. If it's your turn, untap that creature and it gains haste" (Loki, God of Lies).
    .replace(/\bIf it's your turn, untap that creature and it gains (\w+) until end of turn\b/i, "That creature gains $1 until end of turn if it's your turn")
    // "If it's suspected, it's no longer suspected" (Airtight Alibi); "Creatures your opponents control get -2/-0 …. If any of them are suspected,
    // they're no longer suspected" (Eliminate the Impossible): the "if" changes nothing.
    .replace(/\bIf it's (suspected|goaded), it's no longer \1\b/i, 'It is no longer $1')
    .replace(/((?:^|\. |\n)((?:[\w-]+ )*(?:creatures|permanents) (?:you|your opponents|target \w+) controls?) gets? [^.]*\. )If any of them are (suspected|goaded), they're no longer \3\b/i, '$1$2 are no longer $3')
    // "Untap enchanted creature. It gains hexproof until end of turn. It is no longer suspected" (Airtight Alibi): the enchanted creature, never a pick.
    .replace(/\b((?:un)?tap (enchanted|equipped) (\w+)\. )(It (?:gains|gets|is no longer)\b[^\n]*)/i, (_, lead, how, noun, rest) =>
      lead + rest.replace(/(^|\. )It (?=(?:gains|gets|is no longer)\b)/g, `$1${capitalizeFirst(how.toLowerCase())} ${noun} `))
    // "If you have the city's blessing, instead only creatures your opponents control get …" (Golden Demise).
    .replace(/(\bIf [^.,"]+, instead) only\b/i, '$1');
}
/* Whom a fired trigger's "blocks it / attacks that player … if able" is about, named from the trigger's own words.
     "Whenever a creature you control attacks, up to one target creature blocks it" (Fighter Class, Tolsimir): one of the attackers, picked beside
     the target but no target itself ("the chosen …", cards-parser.js). "Whenever equipped creature attacks" (Grappling Hook): that one.
     "Defending player chooses an untapped creature they control. That creature blocks this creature" (Crashing Boars): picked too.
     "Choose an opponent at random. This creature attacks that player" (Ruhan, Raving Dead), "Whenever … deals combat damage to a player, …
     target creature attacks that player" (Silver Surfer): the player is asked for. */
function _nameWhomItMeets(text, fullText) {
  const cond = _stripAbilityWord(String(fullText || '')).split(',')[0];
  const attacker = (cond.match(/^whenever an? ([^,]+?) attacks\b/i) || [])[1];
  let out = text;
  if (attacker) out = out.replace(/\b(blocks? )(?:it|that [\w-]+)(?= (?:this|that) (?:turn|combat) if able\b)/i, `$1the chosen attacking ${attacker}`);
  else if (/^whenever equipped creature attacks\b/i.test(cond)) out = out.replace(/\b(blocks? )it(?= (?:this|that) (?:turn|combat) if able\b)/i, '$1equipped creature');
  out = out.replace(/^defending player chooses an? ([^.]*?creature) they control\. That creature (?=blocks\b)/i, 'Target $1 defending player controls ');
  if (/\bchoose an opponent at random\b/i.test(out) || /\bdeals combat damage to (?:a player|an opponent)$/i.test(cond)) {
    out = out.replace(/\b(attacks) that player\b(?=[^.]*\bif able\b)/i, '$1 target opponent');
  }
  return out;
}

/* What a spell does when cast for its awaken or overload cost, written out; whether that was paid is asked.
     "Awaken 4\u2014{5}{U}" (CR 702.113a): the land is one more target, and the counters are the player's to put on.
     "Overload {4}{C}" (CR 702.96a): "target" is "each" throughout. Only where the board shows what the sentence does. */
function _writeAlternativeCosts(text) {
  let out = text.replace(/^Awaken (?:\d+|X)\s*[\u2014\u2013-]\s*\{[^\n]*$/im,
    "If this spell's awaken cost was paid, target land you control becomes a 0/0 Elemental creature with haste. It's still a land.");
  if (/^Overload(?:\s|\u2014)/im.test(out)) {
    out = out.replace(/((?:^|\.\s+))((?:Until end of turn, )?target [^.\n"]+?\b(?:gets?|gains?|becomes?|can't|attacks?)\b[^.\n"]*(?:"[^"\n]*")?(?:\.|$)|Goad target [^.\n]+\.|Put [^.\n]+ on target creature\. Goad it\.?)/im, (whole, pre, printed) => {
      const sentence = printed.replace(/^(Until end of turn), (.+?)\.?$/i, (_, when, what) => `${capitalizeFirst(what)} ${when.toLowerCase()}.`);
      const all = /\bGoad it\b/i.test(sentence) ? 'each creature is goaded.' : sentence.replace(/\btarget\b/i, 'each').replace(/^./, c => c.toLowerCase());
      return `${pre}${sentence} If this spell's overload cost was paid, instead ${all}`;
    });
  }
  return out;
}
/* The player whom the creatures that "deal combat damage to a player" attack, when the board shows one. */
function _damagedPlayerOf(sourcePermId, trigCond) {
  const states = Battlefield.getAllFinalStates(), src = states.get(sourcePermId);
  if (!src) return null;
  const isHit = (st) => (st.traits || []).includes('Attacking');
  let hitters = [];
  if (/\b(?:a|another|one or more) (?:[\w-]+ )*?you control deals?\b/i.test(trigCond)) hitters = [...states.values()].filter(st => isHit(st) && st.controller === src.controller);
  else if (/^when(?:ever)? this (?!\w+ or )/i.test(trigCond) && isHit(src)) hitters = [src];
  const players = new Set(hitters.map(st => _attackedPlayerId(st)));
  return players.size === 1 ? [...players][0] || null : null;
}
