/* engine-protection.js — CR 702.16 "protection from X" parsing and matching.
   Extracted from engine-helpers.js for clarity. Loaded immediately after
   engine-helpers.js in index.html (cross-file globals are resolved at call-time,
   so load order only matters for the few top-level constants below).

   Public functions:
     _parseOneProtectionClause(clauseRaw) → entry|null
     _parseProtectionAbility(abilityLine) → entry[]
     _getStateProtection(state) → entry[]   (cached on state._protectionFrom)
     _protectionGrantTimestamp(targetPerm, protEntry) → timestamp
     _isProtectedFromSource(targetState, sourceState, sourcePerm, targetPerm) → entry|null
     _formatProtectionEntry(p) → string
     _parseHexproofEntries(abilities) → entry[]   (CR 702.11 "hexproof" / "hexproof from X")
     _hexproofFromSource(targetAbilities, targetState, sourceState, sourcePerm, allStates) → entry|null
*/

const _COLOR_NAME_TO_CODE = { white: 'W', blue: 'U', black: 'B', red: 'R', green: 'G' };
const _CARD_TYPES_FOR_PROTECTION = new Set([
  'Creature', 'Artifact', 'Enchantment', 'Planeswalker', 'Land', 'Battle',
  'Instant', 'Sorcery', 'Tribal'
]);
function _parseOneProtectionClause(clauseRaw) {
  let x = clauseRaw.trim().toLowerCase().replace(/\.$/, '').trim();
  if (!x) return null;
  // Strip trailing duration suffixes ("until end of turn", "this turn", etc.)
  x = x.replace(/\s+(?:until\s+(?:end\s+of\s+turn|your\s+next\s+turn|the\s+end\s+of\s+(?:turn|your\s+next\s+turn))|this\s+turn)\s*$/i, '').trim();
  if (!x) return null;
  // "creatures with no names" (Fear of Forgetting Names): the quality, and only an object
  // with no name has it (a face-down permanent has none, CR 708.2).
  const noNameM = x.match(/^(.+?)\s+with no names?$/);
  if (noNameM) {
    const inner = _parseOneProtectionClause(noNameM[1]);
    return inner ? Object.assign(inner, { noName: true, raw: clauseRaw }) : null;
  }
  // A choice not made is no quality ("the chosen color", "each mana value of the chosen quality"; CR 607.5a).
  if (/\bchosen\b/.test(x)) return null;
  // "odd mana values" (Weird Angel Flame; Lavabrink Venturer once chosen).
  const parity = x.match(/^(?:each )?(odd|even) mana values?$/);
  if (parity) return { kind: 'parity', value: parity[1], raw: clauseRaw };
  // "each mana value other than 3" (Haktos the Unscarred once chosen).
  const notValue = x.match(/^each mana value other than (\d+)$/);
  if (notValue) return { kind: 'notManaValue', value: parseInt(notValue[1], 10), raw: clauseRaw };
  // "Wraiths you control have protection from Ring-bearers" (Lord of the Nazgûl).
  if (/^ring-bearers?$/.test(x)) return { kind: 'ringBearer', value: null, raw: clauseRaw };
  // Multi-word phrases first
  if (x === 'everything') return { kind: 'everything', value: null, raw: clauseRaw };
  if (x === 'all colors' || x === 'each color')
    return { kind: 'all_colors', value: null, raw: clauseRaw };
  if (x === 'monocolored') return { kind: 'monocolored', value: null, raw: clauseRaw };
  if (x === 'multicolored') return { kind: 'multicolored', value: null, raw: clauseRaw };
  if (x === 'colorless') return { kind: 'colorless', value: null, raw: clauseRaw };
  // "non-Human creatures" (Spare from Evil).
  const notOne = x.match(/^non-?([\w' -]+?) creatures?$/);
  if (notOne) return { kind: 'notSubtype', value: singularizeCreatureType(notOne[1]), raw: clauseRaw };
  // First-word match wins for single-word kinds (color, equipment, aura, type, subtype).
  // This makes the parser tolerant of trailing modifiers we didn't strip.
  const firstWord = x.split(/\s+/)[0];
  if (_COLOR_NAME_TO_CODE[firstWord]) return { kind: 'color', value: _COLOR_NAME_TO_CODE[firstWord], raw: clauseRaw };
  if (firstWord === 'equipment') return { kind: 'subtype', value: 'Equipment', raw: clauseRaw };
  if (firstWord === 'aura' || firstWord === 'auras') return { kind: 'subtype', value: 'Aura', raw: clauseRaw };
  // Card type / subtype: try the full phrase first, then first word
  const sing = x === 'sorceries' ? 'Sorcery' : singularizeCreatureType(x);
  if (_CARD_TYPES_FOR_PROTECTION.has(sing)) return { kind: 'cardType', value: sing, raw: clauseRaw };
  const singFirst = singularizeCreatureType(firstWord);
  if (_CARD_TYPES_FOR_PROTECTION.has(singFirst)) return { kind: 'cardType', value: singFirst, raw: clauseRaw };
  // Otherwise treat as subtype (Goblin, Cleric, Zombie, etc.) — use first word
  return { kind: 'subtype', value: singFirst, raw: clauseRaw };
}
/* Words that mean the text before "protection from" is a sentence, not a keyword list:
   an activated cost, a quoted ability, a trigger, or a grant to some object. */
const _PROTECTION_NON_KEYWORD_PREFIX = /[:"]|\b(?:gains?|ha(?:s|ve)|gets?|whenever|when|as long as)\b|^\s*(?:at|if)\b/;
/* Only a protection KEYWORD yields entries: "Protection from black", or an item of a
   keyword list ("Flying, trample, protection from white and from blue"). Abilities that
   merely grant protection ("{W}: Target creature gains protection from red until end of
   turn", "When ... gains protection from ...", "Equipped creature has protection from
   ...") yield nothing — the grant itself reaches state.abilities as a bare
   "Protection from X" line via ADD_ABILITY. */
function _parseProtectionAbility(abilityLine) {
  const out = [];
  if (!abilityLine) return out;
  const text = abilityLine.toLowerCase();
  const re = /(^|[,;\n]\s*)protection from\s+([^.,;\n]+?(?:\s+and from\s+[^.,;\n]+?)*)(?=[.,;\n]|$)/gi;
  let m;
  while ((m = re.exec(text)) !== null) {
    const lineStart = text.lastIndexOf('\n', m.index + m[1].length - 1) + 1;
    if (_PROTECTION_NON_KEYWORD_PREFIX.test(text.slice(lineStart, m.index))) continue;
    const body = m[2].trim();
    // Split compound: "black and from white" → ["black", "white"]
    const parts = body.split(/\s+and from\s+/i).map(s => s.trim()).filter(Boolean);
    for (const part of parts) {
      const parsed = _parseOneProtectionClause(part);
      if (parsed) out.push(parsed);
    }
  }
  return out;
}

/* Re-derive structured protection from a state's abilities[] (after Layer 6).
   Cached on state._protectionFrom for the duration of evaluation. */
function _getStateProtection(state) {
  if (!state || !state.abilities) return [];
  if (state._protectionFrom) return state._protectionFrom;
  // (From a player, CR 702.16k: the line gives only the name; ADD_ABILITY notes the player.)
  const players = state.protectedFromPlayers || [];
  return (state._protectionFrom = state.abilities.flatMap(ab => {
    const from = players.filter(p => p.ability === ab);
    return from.length ? from.map(p => ({ kind: 'player', value: p.playerId, raw: ab })) : _parseProtectionAbility(ab);
  }));
}

/* Which player "protection from the chosen player" (True-Name Nemesis) or "from that player" (Eon Frolicker: the opponent its ability targets) names;
   null when none is chosen, undefined for any other words. */
function _protectionPlayer(ability, sourceId) {
  const m = /^protection from (the chosen|that) player\b/i.exec(ability || '');
  if (!m) return undefined;
  if (/chosen/i.test(m[1])) return _chosenPlayerOf(sourceId) || null;
  const src = Battlefield.getPermById(sourceId) || {};
  return src._targetOpponentPlayerId || src._targetPlayerId || null;
}

/* Find the timestamp at which a permanent acquired a particular protection entry.
   For PRINTED protection, returns targetPerm.timestamp (the perm's own timestamp).
   For GRANTED protection, returns the earliest timestamp of any ADD_ABILITY effect
   whose params.ability parses to a matching protection clause and which targets
   this perm. Used to gate one-time effects: a spell with timestamp earlier than the
   protection grant resolves "before" protection existed and ignores it. */
function _protectionGrantTimestamp(targetPerm, protEntry) {
  // Default to printed: the protection was on the perm from the start.
  const printedTs = (targetPerm && targetPerm.timestamp) || 0;
  const matchesEntry = (parsedList) => parsedList.some(q => q.kind === protEntry.kind && q.value === protEntry.value);
  for (const ab of (targetPerm && targetPerm.printedAbilities) || []) {
    if (matchesEntry(_parseProtectionAbility(ab))) return printedTs;
  }
  // Otherwise look for the granting effect on the battlefield.
  if (!Battlefield.effects) return printedTs;
  let earliest = Infinity;
  for (const eff of Battlefield.effects) {
    if (eff.type !== EFFECT_TYPE.ADD_ABILITY || !eff.params || !eff.params.ability) continue;
    if (protEntry.kind === 'player'
      ? _protectionPlayer(eff.params.ability, eff.sourceId) !== protEntry.value
      : !matchesEntry(_parseProtectionAbility(eff.params.ability))) continue;
    // A global effect's filter can't be run here without state: permissively assume it grants at its timestamp.
    const reaches = eff.scope === 'targeted'
      ? eff.targetId === targetPerm.id || (Array.isArray(eff.targetIds) && eff.targetIds.includes(targetPerm.id))
      : eff.scope === 'global' && typeof eff.appliesTo === 'function';
    if (reaches && eff.timestamp != null && eff.timestamp < earliest) earliest = eff.timestamp;
  }
  return earliest === Infinity ? printedTs : earliest;
}

/* CR 113.7: the source of a fired triggered or activated ability (a pseudo-permanent) is the
   permanent that has the ability, read from allStates when given (inside evaluation), else
   from the final states. { perm, state }. */
function _protectionRealSource(sourceState, sourcePerm, allStates) {
  let realSourcePerm = sourcePerm;
  let realSourceState = sourceState;
  if (sourcePerm && sourcePerm.abilitySourceId && (sourcePerm.isTriggeredAbility || sourcePerm.isActivatedAbility)) {
    const orig = Battlefield.getPermById(sourcePerm.abilitySourceId);
    if (orig) {
      realSourcePerm = orig;
      // The real source's state: the in-progress one during evaluation, otherwise its final state.
      const fs = allStates || Battlefield.getAllFinalStates();
      const rs = fs && fs.get && fs.get(orig.id);
      if (rs) realSourceState = rs;
    }
  }
  return { perm: realSourcePerm, state: realSourceState };
}

/* What stops an Aura (how 'enchanted') or Equipment ('equipped') going on a permanent: "can't be enchanted by other Auras" (Anti-Magic Aura,
   except: that Aura itself), "can't be equipped" (Goblin Brawler). { how, except, keeps, by } or null. sourceState says which it is. */
function _attachStop(targetState, sourceState, sourceId, how) {
  const rules = targetState && targetState.cantBeAttached;
  if (!rules || !rules.length) return null;
  const subs = (sourceState && sourceState.subtypes) || [];
  const as = how || (subs.includes('Aura') ? 'enchanted' : subs.includes('Equipment') ? 'equipped' : null);
  return rules.find(r => r.how === as && r.except !== sourceId) || null;
}
/* "Enchanted creature has protection from white. This effect doesn't remove this Aura" (White Ward; "Auras", Spectra Ward; "Auras and Equipment you
   control that are already attached to it", Benevolent Blessing): may an Aura or Equipment already on the permanent stay there in spite of this
   protection entry? Only if everything that gives the protection says so. */
function _protectionKeeps(entry, targetState, targetPerm, sourceState, sourceId, states) {
  if (((targetPerm && targetPerm.printedAbilities) || []).some(ab => _parseProtectionAbility(ab).some(q => q.kind === entry.kind && q.value === entry.value))) return false;
  const grants = (targetState.protectionGrants || []).filter(g => _parseProtectionAbility(g.ability).some(q => q.kind === entry.kind && q.value === entry.value));
  return grants.length > 0 && grants.every(g => {
    const by = states.get(g.by), m = by && (by.abilities || []).join('\n').match(/\bprotection from [^\n]*\bThis effect doesn['\u2019]t remove ([^.\n]+)/i);
    if (!m) return false;
    if (/^this\b/i.test(m[1])) return g.by === sourceId;
    return sourceState.subtypes.some(t => new RegExp('\\b' + t + 's?\\b', 'i').test(m[1])) && (!/\byou control\b/i.test(m[1]) || sourceState.controller === by.controller);
  });
}
/* CR 702.16: returns a protection entry that matches `sourceState`/`sourcePerm`,
   or null if the target isn't protected from the source.
   Manual-effect spells (instants/sorceries fired as pseudo-perms) aren't tracked
   in allStates, so fall back to `sourcePerm.printed*` for colors/types/subtypes.
   `targetPerm` is optional but enables timestamp-aware bypass for one-time effects:
   a spell or activated ability whose timestamp predates the protection grant
   ignores that protection entry (the spell would have resolved before protection
   was acquired).

   CR 113.7: For triggered/activated ability pseudo-perms, the SOURCE for protection
   purposes is the original permanent that has the ability — not the pseudo-perm
   (whose printedTypes is ['Instant']). Re-resolve via `abilitySourceId` so e.g.
   Mother of Runes' activated ability counts as a Creature source.

   `allStates` is the in-progress state map when called from inside evaluation
   (effectAppliesToPerm). It MUST be passed there: falling back to
   Battlefield.getAllFinalStates() mid-evaluation re-enters the pipeline before the
   cache is populated and recurses until the stack overflows. UI callers, which run
   outside evaluation, may omit it. */
function _isProtectedFromSource(targetState, sourceState, sourcePerm, targetPerm, allStates, except) {
  const prots = _getStateProtection(targetState);
  if (!prots.length) return null;
  const { perm: realSourcePerm, state: realSourceState } = _protectionRealSource(sourceState, sourcePerm, allStates);
  // One-time-effect bypass: drop protection entries acquired AFTER this source's timestamp (the
  // pseudo-perm's, i.e. when the ability was activated/triggered, not the real source's).
  const sourceTs = sourcePerm && sourcePerm.timestamp;
  let activeProts = prots;
  if (sourcePerm && sourcePerm.isManualEffect && targetPerm && sourceTs != null) {
    activeProts = prots.filter(p => _protectionGrantTimestamp(targetPerm, p) <= sourceTs);
  }
  if (except) activeProts = activeProts.filter(p => !except(p));
  if (!activeProts.length) return null;
  // (From a player: a spell or ability is that player's by its own controller, CR 702.16k.)
  return activeProts.find(p => p.kind === 'player' && sourcePerm && sourcePerm.isManualEffect && sourcePerm.controller
    ? sourcePerm.controller === p.value : _sourceHasQuality(p, realSourcePerm, realSourceState)) || null;
}

/* Is the source (the permanent whose spell or ability it is, as _protectionRealSource gives
   it) of the quality a protection or hexproof entry names? */
function _sourceHasQuality(p, realSourcePerm, realSourceState) {
  const sColors = (realSourceState && realSourceState.colors) || (realSourcePerm && realSourcePerm.printedColors) || [];
  const sTypes = (realSourceState && realSourceState.types) || (realSourcePerm && realSourcePerm.printedTypes) || [];
  const sSubs = (realSourceState && realSourceState.subtypes) || (realSourcePerm && realSourcePerm.printedSubtypes) || [];
  const sName = (realSourceState && realSourceState.name) || (realSourcePerm && realSourcePerm.name) || '';
  const sIsAllCreatureTypes = !!(realSourceState && realSourceState.isAllCreatureTypes);
  // "from creatures with no names": a source with a name lacks the quality (a face-down one has none).
  if (p.noName) {
    const named = realSourceState
      ? !!realSourceState.name && !realSourceState.isFaceDown
      : !!(realSourcePerm && realSourcePerm.name && !realSourcePerm.isFaceDown);
    if (named) return false;
  }
  switch (p.kind) {
    case 'everything': return true;
    case 'colorless': return sColors.length === 0;
    case 'all_colors': return sColors.length > 0;
    case 'monocolored': return sColors.length === 1;
    case 'multicolored': return sColors.length >= 2;
    case 'ringBearer': return _isRingBearer(realSourceState);
    case 'color': return sColors.includes(p.value);
    case 'cardType': return sTypes.includes(p.value);
    case 'subtype':
      if (sSubs.includes(p.value)) return true;
      // Changeling / "is every creature type"
      return sIsAllCreatureTypes && TypeCatalog.everyCreatureType().has(p.value);
    case 'notSubtype':
      return sTypes.includes('Creature') && !sSubs.includes(p.value) && !(sIsAllCreatureTypes && TypeCatalog.everyCreatureType().has(p.value));
    case 'name': return sName === p.value;
    case 'parity': return (((realSourceState || realSourcePerm || {}).manaValue || 0) % 2 === 1) === (p.value === 'odd');
    case 'notManaValue': return ((realSourceState || realSourcePerm || {}).manaValue || 0) !== p.value;
    // What that player controls; everything here has a controller, so "owns and no one else controls" adds nothing.
    case 'player': return ((realSourceState || {}).controller || (realSourcePerm || {}).controller) === p.value;
  }
  return false;
}

/* CR 702.11: "hexproof" and "hexproof from [quality]". Returns the entries of the hexproof
   keywords among a state's abilities: { kind: 'all' } for plain hexproof, a quality as
   _parseOneProtectionClause reads it ("hexproof from black", "from monocolored", "from
   artifacts, creatures, and enchantments", "from each color"), { kind: 'abilityKind', value:
   ['activated', 'triggered'] } (Volatile Stormdrake), { kind: 'its_colors' } ("from each of its
   colors", Tam), and { kind: 'all' } as well for a quality not read ("from that color" left
   unresolved), so it is refused as before. Each entry carries words, the keyword as written.
   A keyword is a line of its own or an item of a keyword list, as _hasKeywordAbility has it;
   "hexproof from" always ends its list. */
const _HEXPROOF_QUALITY_KINDS = new Set(['everything', 'all_colors', 'monocolored', 'multicolored', 'colorless', 'color', 'cardType']);
function _parseHexproofEntries(abilities) {
  const out = [];
  for (const a of (abilities || []).flatMap(_abilitiesOnLine)) {
    const line = String(a).trim().replace(/\s*\(.*$/, '');
    if (/[:"\u201c]/.test(line) || /^(?:when|whenever|at|as long as|if)\b/i.test(line)) continue;
    const m = line.match(/(?:^|,\s*)(hexproof)\b(?!\s*[:\u2014])(?:\s+from\s+(.+?))?\s*\.?$/i)
      || line.match(/(?:^|,\s*)(hexproof)\b(?!\s*[:\u2014])(?=\s*(?:,|$))/i);
    if (!m) continue;
    const body = (m[2] || '').replace(/\s+(?:until\s+(?:end\s+of\s+turn|your\s+next\s+turn)|this\s+turn)\s*$/i, '').trim();
    if (!body) { out.push({ kind: 'all', words: 'hexproof' }); continue; }
    const words = 'hexproof from ' + body.toLowerCase();
    const kinds = body.toLowerCase().match(/^(activated|triggered)(?:\s+and\s+(activated|triggered))?\s+abilities$/);
    if (kinds) { out.push({ kind: 'abilityKind', value: [kinds[1], kinds[2]].filter(Boolean), words }); continue; }
    if (/^each of its colors$/i.test(body)) { out.push({ kind: 'its_colors', words }); continue; }
    const parts = body.split(/\s*,\s*(?:and\s+|or\s+)?(?:from\s+)?|\s+(?:and|or)\s+(?:from\s+)?/i).filter(Boolean);
    const parsed = parts.map(_parseOneProtectionClause);
    if (!parsed.length || parsed.some(q => !q || !_HEXPROOF_QUALITY_KINDS.has(q.kind))) {
      out.push({ kind: 'all', words });
      continue;
    }
    for (const q of parsed) out.push({ ...q, words });
  }
  return out;
}

/* "Creatures your opponents control can be the targets of spells and abilities as though they didn't have hexproof" (Nowhere to Run; "… you
   control", Glaring Spotlight; "shroud", Autumn Willow): noted on the permanent as [{ keyword, by }], by null for everyone's (CR 609.4). */
function _targetableDespite(state, keyword, playerId) {
  return !!state && (state.targetableDespite || []).some(r => r.keyword === keyword && (!r.by || r.by === playerId));
}

/* Whether shroud keeps the permanent from being targeted by that player's spells and abilities. */
function _shroudStops(abilities, state, playerId) {
  return _hasKeywordAbility(abilities, 'shroud') && !_targetableDespite(state, 'shroud', playerId);
}

/* The hexproof entry that keeps the target from being targeted by this source, or null.
   Hexproof only stops an opponent's spells and abilities (the caller checks controllers);
   "hexproof from [quality]" only those of that quality, an ability's quality being its
   source's (CR 702.11d, as for protection, CR 113.7). Only abilities are of the
   'abilityKind' kinds: a fired triggered or activated ability (a pseudo-permanent flagged
   isTriggeredAbility / isActivatedAbility). allStates as for _isProtectedFromSource. */
function _hexproofFromSource(targetAbilities, targetState, sourceState, sourcePerm, allStates) {
  if (_targetableDespite(targetState, 'hexproof', (sourcePerm && (sourcePerm.controller || sourcePerm.owner)) || (sourceState && sourceState.controller))) return null;
  const entries = _parseHexproofEntries(targetAbilities);
  if (!entries.length) return null;
  let src = null;
  const source = () => src || (src = _protectionRealSource(sourceState, sourcePerm, allStates));
  for (const h of entries) {
    if (h.kind === 'all') return h;
    if (h.kind === 'abilityKind') {
      if ((sourcePerm && sourcePerm.isTriggeredAbility && h.value.includes('triggered')) ||
          (sourcePerm && sourcePerm.isActivatedAbility && h.value.includes('activated'))) return h;
      continue;
    }
    const s = source();
    if (h.kind === 'its_colors') {
      const own = (targetState && targetState.colors) || [];
      const sColors = (s.state && s.state.colors) || (s.perm && s.perm.printedColors) || [];
      if (own.some(c => sColors.includes(c))) return h;
      continue;
    }
    if (_sourceHasQuality(h, s.perm, s.state)) return h;
  }
  return null;
}

/* What a spell or ability is to a rule about targeting: 'spell' (an Aura, a bestowed or a mutating card too, as those are cast at their target), or
   'activated' or 'triggered' (CR 113.3), a Saga's chapter being the second. */
function _targeterKind(sourcePerm) {
  if (!sourcePerm) return 'spell';
  if (sourcePerm.isActivatedAbility) return 'activated';
  if (sourcePerm.isTriggeredAbility) return 'triggered';
  return sourcePerm.isSpell || sourcePerm.isManualEffect || (sourcePerm.printedSubtypes || []).includes('Aura') ? 'spell' : 'triggered';
}

/* "Can't be the target of <words>" (CR 115, 601.2c): does it keep this source out? "Spells or abilities your opponents control" (Canopy Cover), "blue or
   black spells" (Autumn's Veil), "nongreen spells your opponents control or abilities from nongreen sources your opponents control" (Thrun), "Aura
   spells" (Bartel Runeaxe). `you`: the player "your" is about. Words not read here ("spells that can target only Walls") keep nothing out. */
function _targetRuleStops(words, you, kind, byPlayer, source) {
  let text = String(words).toLowerCase().replace(/\s*\([^)]*\)/g, '').replace(/[.\s]+$/, '').replace(/\s+this turn$/, '');
  if (/ unless it attacked or blocked$/.test(text)) return false;   // (Lurker, once it is in combat: asked by the caller.)
  const clauses = text.split(/ or (?:of )?(?=(?:activated |triggered )?abilities\b)/).map(c => /^(?:(.+?) )?(spells|abilities)(?: from (.+?) sources)?( your opponents control)?$/.exec(c));
  if (clauses.some(c => !c)) return false;
  const lastTheirs = clauses[clauses.length - 1][4], real = source();
  const hasQuality = (q) => {
    const word = q.replace(/^non-?/, ''), no = word !== q, entry = _parseOneProtectionClause(/^(?:white|blue|black|red|green|colorless|multicolored|monocolored)$/.test(word) ? word : word + 's') || _parseOneProtectionClause(word);
    const subtypes = (real.state && real.state.subtypes) || (real.perm && real.perm.printedSubtypes) || [];
    return no !== (entry && entry.kind !== 'subtype' ? _sourceHasQuality(entry, real.perm, real.state) : subtypes.some(s => s.toLowerCase() === word));
  };
  return clauses.some(([, before, what, from, theirs]) => {
    if ((what === 'spells') !== (kind === 'spell')) return false;
    if ((theirs || lastTheirs) && byPlayer === you) return false;
    if (/^(?:activated|triggered)$/.test(before || '')) return before === kind && (!from || from.split(' or ').some(hasQuality));
    const quality = before || from;
    return !quality || quality.split(' or ').some(hasQuality);
  });
}

/* What keeps a permanent from being the target of this spell or ability, in words ("shroud", "hexproof from black", "can't be the target of blue or
   black spells"), or null: shroud, hexproof when another player controls it, and rules about targeting, its own and those put on it
   (state.cantBeTargeted). Protection is asked for on its own (_isProtectedFromSource), as it stops more than targeting. Every list of targets asks this. */
function _targetStop(perm, state, sourceState, sourcePerm, playerId, allStates, kind = _targeterKind(sourcePerm)) {
  if (!state) return null;
  const abilities = state.abilities || [], ctrl = state.controller || perm.controller || perm.owner || 'player_0';
  if (_shroudStops(abilities, state, playerId)) return 'shroud';
  const hexproof = ctrl !== playerId && _hexproofFromSource(abilities, state, sourceState, sourcePerm, allStates);
  if (hexproof) return hexproof.words;
  const source = () => _protectionRealSource(sourceState, sourcePerm, allStates);
  for (const a of abilities) {
    const own = /^(?:this [a-z]+|it) can't be the targets? of ([^.]+)/i.exec(a);
    if (!own) continue;
    // (Lurker: "unless it attacked or blocked this turn" is read off the combat marks.)
    const rule = own[1].replace(/ unless it attacked or blocked this turn$/i, '');
    if (rule !== own[1] && (state.attacking || state.blocking || perm.attacking || perm.blocking)) continue;
    if (_targetRuleStops(rule, ctrl, kind, playerId, source)) return `can't be the target of ${rule}`;
  }
  for (const r of state.cantBeTargeted || []) if (_targetRuleStops(r.words, r.you, kind, playerId, source)) return `can't be the target of ${r.words}`;
  return null;
}

function _formatProtectionEntry(p) {
  if (p.noName) return `${_formatProtectionEntry(Object.assign({}, p, { noName: false }))} with no names`;
  switch (p.kind) {
    case 'color': {
      const m = { W: 'white', U: 'blue', B: 'black', R: 'red', G: 'green' };
      return `protection from ${m[p.value] || p.value}`;
    }
    case 'all_colors': return 'protection from all colors';
    case 'monocolored': return 'protection from monocolored';
    case 'multicolored': return 'protection from multicolored';
    case 'colorless': return 'protection from colorless';
    case 'notSubtype': return `protection from non-${p.value} creatures`;
    case 'ringBearer': return 'protection from Ring-bearers';
    case 'everything': return 'protection from everything';
    case 'parity': return `protection from ${p.value} mana values`;
    case 'notManaValue': return `protection from each mana value other than ${p.value}`;
    case 'player': return `protection from ${Battlefield.getPlayerName(p.value)}`;
    default: return `protection from ${p.value}`;
  }
}
