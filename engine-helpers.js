/* engine-helpers.js — small shared helpers across engine modules:
   display names, snapshots, source-type guards, state diff comparators.

   Larger subsystems live in sibling files:
     engine-protection.js     — CR 702.16 protection parsing/matching
     engine-compute.js        — _computeForEachCount, _devotionTo
     engine-bestow-mutate.js  — Layer-1 mutate, post-text-change re-parse
*/

/* Return all exile entries that were exiled "with" the given source permanent (Imprint, etc.),
   sorted ascending by timestamp — so .at(-1) gives the most recently imprinted card
   (Duplicant's "last creature card exiled with it"). Face-down entries are excluded. */
function _getImprintedExileEntries(sourceId) {
  if (!Battlefield.exile) return [];
  return Battlefield.exile
    .filter(e => e.exiledWithId === sourceId && !e.isFaceDown)
    .sort((a, b) => a.timestamp - b.timestamp);
}

/* Return the effective source ID for an effect, accounting for text exchanges.
   After Exchange of Words swaps permanent A and B's text boxes, effects originally from A
   now live on B — so their effective source ID is B's ID (and vice versa). */
function _effectiveSourceId(effect, allStates) {
  if (!allStates || !effect.sourceId) return effect.sourceId;
  // Re-parsed effects already carry the sourceId of the permanent that now has the text;
  // textExchangedTo remapping only applies to stale pre-exchange effects.
  if (effect._reparsedEffect) return effect.sourceId;
  const srcState = allStates.get(effect.sourceId);
  return srcState && srcState.textExchangedTo != null ? srcState.textExchangedTo : effect.sourceId;
}

/* Return the display name for an effect's source, appending the permanent's label if it
   has one (e.g. "Conversion A"). Uses the final computed name from allStates when available
   so that mutated permanents show the top card's name, and Exchange of Words shows the
   permanent that currently carries the ability. Used only in log strings — never in parsing. */
function _effectDisplayName(effect, allStates) {
  const effSourceId = _effectiveSourceId(effect, allStates);
  // Prefer the final computed name (e.g. after mutation or text exchange)
  const computedName = allStates && effSourceId
    ? (allStates.get(effSourceId)?.name || effect.sourceName)
    : effect.sourceName;
  if (Battlefield.permanents) {
    const perm = Battlefield.getPermById(effSourceId);
    if (perm && perm.label) return `${computedName} ${perm.label}`;
  }
  return computedName;
}

/* Is this a permanent (a permanent object or its state)? Not an emblem: an emblem has a
   pseudo-permanent and a state of its own (its abilities are shown and fired from the Emblem
   panel), but it is in the command zone and is no permanent (CR 114.1, 114.5), so nothing counts,
   targets, copies or affects it. Not a manual effect (an instant or sorcery card, a fired
   ability) either, nor a card in a graveyard, exile or the command zone that the inspector
   evaluates on a throwaway copy of the board (isZoneCard, computeZoneCardState): it is a card,
   not a permanent (CR 110.1), so the battlefield's counts on that run leave it out. Spells cast
   with addSpell (isSpell) are left to the caller: a "target spell or permanent" lists them;
   counts leave them out (_countsAsPermanent).
   Nor a phased-out permanent (CR 702.26b: treated as though it doesn't exist), unless the picker
   of `keepPhasedBy` is asking: the fired ability that phased it out, or an Aura or Equipment that
   phased out with it, keeps it as its pick. */
function _isPermanent(p, keepPhasedBy) {
  if (!p || p.isEmblem || p.isManualEffect || p.isZoneCard || p.isSpell) return false;
  if (!p.phasedOut) return true;
  if (keepPhasedBy == null) return false;
  if (p.phasedOutBy === keepPhasedBy) return true;
  const src = Battlefield.getPermById(keepPhasedBy);
  return !!(src && src.phasedOut && src.phasedOutWith === p.id);
}

/* Is this effect a characteristic-defining ability (CR 604.3): one that defines its own object's
   colour, subtypes or power and toughness? Those apply first in their layer (CR 613.3) and in
   every zone (CR 604.3), and the inspector labels them. The parser flags them isCDA
   (_markCharacteristicDefining in cards-parser-post.js); every CDA_PT is one but a granted one
   (notCDA: "becomes a creature with "This creature's power and toughness are …"", CR 604.3a). */
function _isCdaEffect(e) {
  return !!e && (e.isCDA === true || (e.type === EFFECT_TYPE.CDA_PT && !e.notCDA));
}

/* Which of these ability lines are characteristic-defining abilities, for the inspector's label.
   A line counts when its own words say so ("this card's power and toughness are each equal to …",
   "this card is colorless / all colors / every creature type", Changeling, Devoid; a quoted ability
   is another object's and is left out) and, when `effects` (the card's own) are given, the card has
   a CDA effect in that layer: Devoid has none, as a card with it is printed colorless. */
const _CDA_SELF_RE = "this (?:card|creature|permanent|artifact|enchantment|land|vehicle|token|spell)";
const _CDA_LINE_RE = {
  '7': new RegExp("\\b" + _CDA_SELF_RE + "'s (?:power|toughness)\\b(?: and toughness)? (?:is|are)\\b", 'i'),
  '5': new RegExp("\\b" + _CDA_SELF_RE + " is (?:all colors|colorless|white|blue|black|red|green)\\b", 'i'),
  '4': new RegExp("\\b" + _CDA_SELF_RE + " is (?:every|all) creature types?\\b|^(?:[\\w' -]+,\\s*)*changeling\\s*(?:[,.(]|$)", 'i'),
};
const _CDA_DEVOID_RE = /^(?:[\w' -]+,\s*)*devoid\s*(?:[,.(]|$)/i;
function _cdaAbilityTexts(abilities, effects) {
  const layers = effects ? new Set(effects.filter(_isCdaEffect).map(e => String(e.layer).charAt(0))) : null;
  const out = [];
  for (const ab of abilities || []) {
    const t = String(ab || '').replace(/"[^"]*"|“[^”]*”/g, '""').trim();
    if (_CDA_DEVOID_RE.test(t) ||
        Object.keys(_CDA_LINE_RE).some(L => (!layers || layers.has(L)) && _CDA_LINE_RE[L].test(t))) out.push(ab);
  }
  return out;
}

/* A card's text with its own name, or the part before a comma ("Deadpool, Trading Card"), as "this card". */
function _nameAsSelf(text, name) {
  const srcName = name.replace(/’/g, "'"), commaIdx = srcName.indexOf(',');
  const candidates = [_escapeRegex(srcName)];
  if (commaIdx > 0) candidates.push(_escapeRegex(srcName.slice(0, commaIdx).trim()));
  text = text.replace(/’/g, "'");
  for (const cand of candidates) {
    const nameRe = new RegExp('(?<!\\bnamed |\\bnon-)\\b' + cand + '\\b', 'g');   // "named X" is a name to match (CR 201.4), "non-Gideon" a type
    if (nameRe.test(text)) return text.replace(nameRe, 'this card');
  }
  return text;
}

/* The lines a copy takes when the copy effect says what a characteristic is, or keeps the copy's own: without the abilities that define it
   (CR 707.9d: Quicksilver Gargantuan as Tarmogoyf is 7/7 and counts nothing). "In addition to its other colors / types" takes them all.
   defines: { pt, colors, subtypes }. */
function _withoutDefining(lines, defines) {
  if (!defines.pt && !defines.colors && !defines.subtypes) return lines;
  const out = [];
  for (const line of lines) {
    let left = line;
    const bare = line.replace(/"[^"]*"|“[^”]*”/g, '""').trim();
    if (defines.pt && _CDA_LINE_RE['7'].test(bare)) continue;
    if (defines.colors && (_CDA_LINE_RE['5'].test(bare) || _CDA_DEVOID_RE.test(bare))) left = _withoutKeyword(line, 'devoid');
    if (defines.subtypes && _CDA_LINE_RE['4'].test(bare)) left = _withoutKeyword(left, 'changeling');
    if (left) out.push(left);
  }
  return out;
}
/* A keyword line without one of them ("Changeling, flying"); a line that is no such list is gone whole. */
function _withoutKeyword(line, word) {
  const words = _stripReminderText(line).split(/,\s*/);
  const rest = words.filter(w => w.trim().toLowerCase() !== word);
  return rest.length < words.length ? rest.join(', ') : '';
}

function snapshotState(state) {
  return {
    name:       state.name,
    types:      [...state.types],
    supertypes: [...state.supertypes],
    subtypes:   [...state.subtypes],
    power:      state.power,
    toughness:  state.toughness,
    basePower:  state.basePower,
    baseToughness: state.baseToughness,
    abilities:  [...state.abilities],
    colors:     [...state.colors],
    manaValue:  state.manaValue,
    manaCost:   state.manaCost || '',
    isCreature: state.types.includes('Creature'),
    isToken:    state.isToken || false,
    isFaceDown: state.isFaceDown || false,
    isTransformed: state.isTransformed || false,
    isEmblem:   state.isEmblem || false,
    isSpell:    state.isSpell || false,
    isZoneCard: state.isZoneCard || false,
    oracleText: state.oracleText || '',
    hasChangeling: state.hasChangeling || state.abilities.some(a => /\bchangeling\b/i.test(a)),
    // isAllCreatureTypes: set once at Layer 4 (changeling at that point); persists if changeling is later removed in Layer 6
    isAllCreatureTypes: state.isAllCreatureTypes || false,
    isAllLandTypes: state.isAllLandTypes || false,
    allNames:   state.allNames || null,
    opponentsControlEffects: [...(state.opponentsControlEffects || [])],
    abilitiesRemovedBy305_7: state.abilitiesRemovedBy305_7 || false,
    allAbilitiesRemoved: state.allAbilitiesRemoved || false,
    abilitiesGoneSince: state.abilitiesGoneSince || null,
    cantHave: state.cantHave ? state.cantHave.slice() : null,
    cantHaveCounters: state.cantHaveCounters ? state.cantHaveCounters.slice() : null,
    cantUntap: state.cantUntap ? state.cantUntap.slice() : null,
    cantTurn: state.cantTurn ? state.cantTurn.slice() : null,
    cantBeAttached: state.cantBeAttached ? state.cantBeAttached.slice() : null,
    targetableDespite: state.targetableDespite ? state.targetableDespite.slice() : null,
    cantBeTargeted: state.cantBeTargeted ? state.cantBeTargeted.slice() : null,
    oracleTextModified: state.oracleTextModified || false,
    copySource: state.copySource || null,
    copied: state.copied || null,
    copiableText: state.copiableText ?? null,
    room: state.room || null,
    roomLocked: state.roomLocked || null,
    flipFaces: state.flipFaces || null,
    isFlipped: !!state.isFlipped,
    cdaUserValue: state.cdaUserValue ?? null,
    counters: { ...(state.counters || {}) },
    stickers: state.stickers ? state.stickers.slice() : [],
    traits: [...(state.traits || [])],
    traitBy: state.traitBy || null,
    suspectedMenace: state.suspectedMenace || false,
    attackingPlayerId: state.attackingPlayerId || null,
    blockingId: state.blockingId || null,
    pairedWith: state.pairedWith || null,
    changedQuestions: state.changedQuestions || null,
    ringBearerOf: state.ringBearerOf || null,
    turnMarks: state.turnMarks || null,
    permId: state.permId,
    timesAttackedThisTurn: state.timesAttackedThisTurn || 0,
    allPrintedAbilities: state.allPrintedAbilities ? [...state.allPrintedAbilities] : null,
    landLines: state.landLines ? [...state.landLines] : [],
    addedLines: state.addedLines ? [...state.addedLines] : [],
    cdaAbilities: state.cdaAbilities ? [...state.cdaAbilities] : [],
    conditionalAbilityIndices: state.conditionalAbilityIndices || null,
    conditionalAbilityConditions: state.conditionalAbilityConditions || null,
    sagaChapterThresholds: state.sagaChapterThresholds || null,
    classLevelThresholds: state.classLevelThresholds || null,
    classLevel: state.classLevel || null,
    levelerData: state.levelerData || null,
    spacecraftData: state.spacecraftData || null,
    sideData: state.sideData || null,
    chosenSide: state.chosenSide || null,
    form: state.form || null,
    protectedFromPlayers: state.protectedFromPlayers || null,
    protectionGrants: state.protectionGrants || null,
    plainText: state.plainText || null,
    owner: state.owner || 'player_0',
    controller: state.controller || state.owner || 'player_0',
    tapped: state.tapped || false,
    isCommander: state.isCommander || false,
  };
}

/* Returns the controller of the effect's source permanent (for "you control" resolution).
   Looks up the source in allStates first (which reflects Layer 2 control changes),
   falls back to ownerId (the original owner of the effect's source). */
/* A player who left the game (Battlefield.removePlayer): nothing gives them control of anything any more (CR 800.4a). */
function _isGonePlayer(id) { return Battlefield.leftPlayers.some(pl => pl.id === id); }
function getEffectControllerId(effect, allStates) {
  // (Of a Saga's chapter that has resolved: who controlled the Saga then, cards-chapters.js.)
  if (effect._chapterRec) return effect._chapterRec.controller;
  if (allStates && effect.sourceId) {
    const srcState = allStates.get(effect.sourceId);
    if (srcState) return srcState.controller;
  }
  return effect.ownerId || 'player_0';
}
/* The permanent an Aura, Equipment or Fortification is attached to: the target of its own
   attachment link (an Aura's targeted effect, an Equipment's tracker), or null while it is
   attached to nothing. Only links to a permanent in `allStates` count when it is given. */
function _attachedPermIdOf(sourceId, allStates) {
  if (!Battlefield.effects) return null;
  const link = Battlefield.effects.find(e => e.sourceId === sourceId && e.scope === 'targeted' &&
    e.targetId && !e.selfTarget && !e.isSpellEffect && (!allStates || allStates.has(e.targetId)));
  return link ? link.targetId : null;
}
/* A rule about "enchanted / equipped creature" ("All creatures attack enchanted creature's
   controller each combat if able" — Public Enemy) says nothing while its Aura or Equipment is
   attached to nothing. */
const _ATTACHED_WORDS_RE = /\b(?:enchanted|equipped|fortified) (?:creature|permanent|land|artifact|planeswalker)\b/i;
/* The name of the card an effect comes from. A fired ability's "this creature" is the card with the
   ability (CR 113.7: "Target creature can't block this creature this turn" — Burning-Tree
   Bloodscale), not "… (activated)". */
function _effectCardName(effect, allStates) {
  const srcName = _effectDisplayName(effect, allStates);
  const srcPerm = Battlefield.getPermById(effect.sourceId);
  if (!srcPerm || !srcPerm.abilitySourceId) return srcName;
  const card = Battlefield.getPermById(srcPerm.abilitySourceId);
  return card ? _effectDisplayName({ sourceId: card.id, sourceName: card.name }, allStates)
    : String(srcPerm.name || srcName).replace(/\s+\((?:activated|trigger|triggered|chapter \w+)\)$/i, '');
}
/* The words of a trait-only effect as they read on one permanent: "Goaded" names the player
   who goaded it ("Detained" the player who detained it), and in a rule about attacking, blocking or targeting "you" is the controller
   of the effect's source, "their controller" the controller of the permanent, and "this
   creature" the source by name. Returns null when the rule says nothing about this permanent
   ("can't attack you" on a creature of the player it protects). */
function _resolveTraitText(ab, effect, state) {
  const name = (id) => Battlefield.getPlayerName(id);
  const livePerm = !effect._allStates ? Battlefield.getPermById(effect.sourceId) : null;
  const srcCtrl = (livePerm && livePerm.controller) || getEffectControllerId(effect, effect._allStates);
  if (ab === 'Goaded') return `Goaded by ${name(srcCtrl)}`;
  // Detained until the detaining player's next turn (CR 701.35a).
  if (ab === 'Detained') return `Detained by ${name(srcCtrl)}`;
  if (!effect.params.traitPlayers) return ab;
  if (/\bthe picked player\b/.test(ab)) {
    const who = (Battlefield.getPermById(effect.sourceId) || {})._targetPlayerId;
    return who ? ab.replace('the picked player', name(who)) : null;
  }
  // "Each creature they control attacks the other chosen player" (The Brothers' War): the two picked, or both where there are only two.
  if (/\bthe other chosen player\b/.test(ab)) {
    const src = Battlefield.getPermById(effect.sourceId) || {}, all = (Battlefield.players || []).map(pl => pl.id);
    const pair = src._targetsChosenPlayer ? [src._targetPlayerId, src._targetOpponentPlayerId] : all.slice(0, 2);
    const other = pair[0] && pair[1] && pair[0] !== pair[1] && pair.includes(state.controller) && pair.find(id => id !== state.controller);
    return other ? ab.replace('the other chosen player', name(other)) : null;
  }
  // "Target creature blocks target creature this turn if able" (Hunt Down), "… attacks target opponent this turn if able" (Dulcet Sirens): whom
  // is picked beside it, and until it is there is no rule.
  if (effect.params.aboutPicked) {
    const object = Battlefield.effects.find(e => e.sourceId === effect.sourceId && e._ruleObject), id = object && object.targetId;
    const met = id && ((effect._allStates && effect._allStates.get(id)) || Battlefield.getPermById(id));
    if (!met) return null;
    ab = ab.replace('the picked creature', _stateName(met, Battlefield.getPermById(id)));
  } else if (/^Attacks target opponent\b/.test(ab)) {
    const foe = (Battlefield.getPermById(effect.sourceId) || {})._targetOpponentPlayerId;
    if (!foe || foe === state.controller) return null;
    return ab.replace('target opponent', name(foe));
  } else if (/^Blocks equipped creature\b/.test(ab)) {
    const src = Battlefield.getPermById(effect.sourceId), on = _attachedPermIdOf((src && src.abilitySourceId) || effect.sourceId, null), onPerm = on && Battlefield.getPermById(on);
    if (!onPerm) return null;
    ab = ab.replace('equipped creature', _stateName((effect._allStates && effect._allStates.get(on)) || onPerm, onPerm));
  }
  // (Nor is a creature made to attack its own controller: "Attacks you if able".)
  if (/^(?:can't attack|attacks?) (?:you|planeswalkers you control)\b/i.test(ab) && state.controller === srcCtrl) return null;
  // "enchanted / equipped creature's controller" is the player whose permanent the source is on
  // (Public Enemy), who is not attacked by their own creatures.
  const attCtrlRe = /\b(?:enchanted|equipped) (?:creature|permanent)'s controller\b/gi;
  if (attCtrlRe.test(ab)) {
    const live = Battlefield.getPermById(effect.sourceId);
    const onId = _attachedPermIdOf((live && live.abilitySourceId) || effect.sourceId, null);
    const onState = onId && effect._allStates ? effect._allStates.get(onId) : null;
    const onPerm = onId ? Battlefield.getPermById(onId) : null;
    const onCtrl = (onState && onState.controller) || (onPerm && onPerm.controller);
    if (!onCtrl) return null;
    if (/^(?:can't attack|attacks?) /i.test(ab) && state.controller === onCtrl) return null;
    ab = ab.replace(attCtrlRe, name(onCtrl));
  }
  const you = name(srcCtrl), them = name(state.controller);
  const srcName = _effectCardName(effect, effect._allStates);
  // "They" is the permanent's controller only once that player has been named ("unless their
  // controller pays {2} for each creature they control …").
  const named = /\b(?:their|its|that (?:creature|permanent)'s) controller\b/i.test(ab);
  return _saidOfPlayer((named ? ab.replace(/\bthey control\b/gi, `${them} controls`) : ab)
    .replace(/\b(?:their|its|that (?:creature|permanent)'s) controller\b/gi, them), you)
    .replace(/\bthis (?:creature|permanent|card|artifact|enchantment|land|vehicle|equipment|aura)\b/gi, srcName || '$&');
}
/* [END: STATE] */

/* A rules text that speaks to "you", said of the player `name`: "you have" is "Player 1 has", "your" "Player 1's". The third person is made
   from the verb itself, whichever it is; a past form ("you discarded") and "may / can / would" stay as they are, as does "you" that something
   is done to ("deals damage to you"), and what someone else has "you" do ("may have you draw"). */
const _NO_VERB = new Set(('a an the this that these those it its and or but nor as at by for from in into of on onto off out over per than then to toward under until unless ' +
  'up upon with within without while where when whenever who whose which if so not no all any both each every either neither other another one two three four five x more less ' +
  'next last first only again also already even just instead during before after equal like way is ' +
  'may might can could would should must will shall did had').split(' '));
const _PAST_FORMS = new Set('won chose lost paid drew made took spent began got gave came became went ran kept held left found sent said told was'.split(' '));
const _YOU_ADVERBS = 'also|already|always|both|even|first|fully|instead|just|last|neither|never|next|only|simultaneously|then';
const _DEED = 'add|attack|become|block|cast|choose|control|copy|create|cycle|deal|destroy|discard|discover|draw|exile|explore|flip|gain|get|have|incubate|investigate|look|lose|manifest|mill|own|pay|play|proliferate|put|return|reveal|roll|sacrifice|scry|search|shuffle|skip|surveil|take|tap|untap|win';
function _thirdPerson(verb) {
  const irregular = { do: 'does', "don't": "doesn't", have: 'has', "haven't": "hasn't", are: 'is', "aren't": "isn't", were: 'was', "weren't": "wasn't" };
  const v = verb.toLowerCase();
  if (irregular[v]) return irregular[v];
  if (/n't$/.test(v) || _NO_VERB.has(v) || _PAST_FORMS.has(v) || (/ed$/.test(v) && !/eed$/.test(v)) || /..ing$/.test(v) && v !== 'bring') return verb;
  if (/[^aeiou]y$/.test(v)) return verb.slice(0, -1) + 'ies';
  return verb + (/(?:s|x|z|ch|sh|o)$/.test(v) ? 'es' : 's');
}
function _saidOfPlayer(text, name) {
  const adverb = new RegExp(`^((?:${_YOU_ADVERBS}) )([a-z]+)`), deed = new RegExp(`^(?:${_DEED})$`);
  // What the same player does next: "you draw a card and lose 1 life", "whenever you scry or surveil". Not past a word that brings in someone
  // else or a choice, nor over a comma in "whenever you …," / "if you …,", after which the card gives an order ("draw a card").
  const ends = /[.;:"\n]|\u0000 (?=[A-Z])| (?:may|can|can't|would|if|unless|who|where|when|whenever|they)\b| you(?!r| control\b| own\b)| to (?=(?:DEED) )| that (?!(?:cards?|creature|permanent|token|player)(?:'s)?\b|much\b|many\b)|(?:,| and| or) (?:each|target|the chosen|that|an opponent|any player|players)\b| (?:each|target) (?:opponent|player)\b(?!'s)/;
  const clauseEnds = /[,.;:"\n]| (?:may|can|can't|would|if|unless|that|who|where|to|they|each|target|the chosen|player|opponent)\b/;
  const stops = new RegExp(ends.source.replace('DEED', _DEED));
  const further = (rest, clause) => {
    const end = rest.search(clause ? clauseEnds : stops);
    const own = end < 0 ? rest : rest.slice(0, end);
    return own.replace(new RegExp(`(${clause ? '' : ', (?:and |or |then )?|'} (?:and |or )(?:then )?| then )(${_DEED})(?= |$)( [a-z]+)?`, 'g'),
      (m, link, verb, after) => verb === 'exile' && !/^ (?:a|an|all|another|any|it|one|that|the|them|this|those|two|up|your)$/.test(after || '') ? m : link + _thirdPerson(verb) + (after || '')) + rest.slice(own.length);
  };
  let out = '', at = 0;
  for (const m of text.matchAll(/\b(your(?:self|s)?|you)\b(['’](?:re|ve|ll|d)\b)?/gi)) {
    if (m.index < at) continue;
    const before = text.slice(0, m.index), word = m[1].toLowerCase(), rest = text.slice(m.index + m[0].length);
    out += text.slice(at, m.index); at = m.index + m[0].length;
    if (word === 'yourself') { out += 'themself'; continue; }
    if (word !== 'you') { out += `${name}'s`; continue; }
    if (m[2]) { out += name + ({ re: ' is', ve: ' has', ll: ' will', d: ' would' })[m[2].slice(1).toLowerCase()]; continue; }
    if (/^ each (?!combat|turn|time)/.test(rest) && /(?:^|[.\n] ?)$/.test(before)) { out += m[0]; continue; }   // ("You each lose life": two players.)
    out += name;
    if (/\b(?:to|by|of|with|for|against|from|on|have|has|having|let|lets|make|makes) $/i.test(before)) continue;
    const adv = adverb.exec(rest.slice(1)), next = /^ ([a-z]+(?:['’]t)?)(?![\w'’-])/.exec(rest);
    const [lead, verb] = adv && deed.test(adv[2]) ? [' ' + adv[1], adv[2]] : adv && adv[1] === 'fully ' ? [' ' + adv[1], adv[2]] : next ? [' ', next[1]] : [];
    if (!verb) continue;
    const said = _thirdPerson(verb);
    if (said === verb) continue;
    let tail = rest.slice(lead.length + verb.length), clause = /\b(?:when|whenever|if|until|unless|as|after|before|while) $/i.test(before);
    const pair = /^( (?:and|or|nor) )(control|own)\b/.exec(tail);
    out += lead + said; at += lead.length + verb.length;
    if (pair && /^(?:own|control)$/.test(verb)) { out += pair[1] + _thirdPerson(pair[2]); at += pair[0].length; continue; }
    const list = clause && /^(?:, [a-z]+)+,? or [a-z]+(?=, )/.exec(tail);   // ("Whenever you waterbend, earthbend, firebend, or airbend, …")
    if (list) { out += list[0].replace(/(, (?:or )?| or )([a-z]+)/g, (m, link, v) => link + _thirdPerson(v)); at += list[0].length; continue; }
    if (clause || /(?:^|[.,;:"\n—•|] ?|\b(?:and|then) )$/i.test(before)) {
      // (Only as far as the next "you", which is read by itself; "your" and "you control" on the way are the same player's.)
      const near = tail.search(clause ? /\byou(?!r)/i : /\byou(?!r| control\b| own\b)/i), part = near < 0 ? tail : tail.slice(0, near), then = further(part, clause);
      if (then !== part) { out += then.replace(/\byourself\b/gi, 'themself').replace(/\byours?\b/gi, `${name}'s`).replace(/\byou (control|own)\b/gi, `${name} $1s`); at += part.length; }
    }
  }
  return out + text.slice(at);
}

/* Compare two states for meaningful differences. */
function statesAreDifferent(a, b) {
  const key = arr => [...arr].sort().join();
  return ['types', 'subtypes', 'supertypes', 'abilities', 'colors'].some(k => key(a[k]) !== key(b[k])) ||
    a.power !== b.power || a.toughness !== b.toughness;
}

/* CR 613.8 dependency: compare what an additive effect (ADD_TYPE, ADD_COLOR,
   ADD_ABILITY, MODIFY_PT) actually DOES (its delta) rather than the full resulting
   state.  Full-state comparison produces false positives when B's changes persist
   in the result even though A's behaviour is identical.
   Example: Life-and-Limb (ADD_TYPE) + Conversion — Conversion changes Mountain→Plains
   on Taiga, but Life-and-Limb still adds exactly Creature + Saproling either way. */
function additiveDeltaDiffers(before1, after1, before2, after2) {
  const diff = (arrA, arrB) => arrA.filter(x => !arrB.includes(x)).sort().join();
  if (['types', 'subtypes', 'supertypes', 'colors', 'abilities'].some(k =>
      diff(after1[k], before1[k]) !== diff(after2[k], before2[k]))) return true;
  // P/T delta (for MODIFY_PT)
  const delta = (before, after, k) => (after[k] ?? 0) - (before[k] ?? 0);
  return delta(before1, after1, 'power') !== delta(before2, after2, 'power') ||
    delta(before1, after1, 'toughness') !== delta(before2, after2, 'toughness');
}

// Does this effect read something from an object picked after its ability was fired
// (params.refPermId)? Base P/T from another creature (Belligerent Yearling) and activated
// abilities of a target (Quicksilver Elemental). The effect itself stays on its own subject.
// Or a group that leaves the picked object out (params.exceptRef: "Target opponent chooses a
// creature they control. Other creatures they control can't block this turn" — Goblin War Cry),
// or an effect on the picked object itself (params.onRef: the Army that is amassed).
function _takesFromRef(effect) {
  return !!(effect && effect.params && (effect.params.ptFromRef || effect.params.abilitiesFromRef || effect.params.powerBoundFromRef || effect.params.exceptRef || effect.params.onRef || effect.params.amountFromRef || effect.params.colorsFromRef));
}

// Whether a target's state is within the bound a fired ability takes from the object picked for
// it ("… with power less than or equal to the amassed Army's power" — Grishnákh, Brash Instigator;
// "… the tapped creature's power" — Nihiloor). The picked object is read off the ability's
// fire-time snapshot; nothing is within the bound until it is picked.
function _withinChosenObjectBound(st, sourceId, bound) {
  const src = Battlefield.getPermById(sourceId);
  const refId = src && src._chosenRefPermId;
  const ref = refId && src._firedAtStates ? src._firedAtStates.get(refId) : null;
  const v = ref ? ref[bound.refStat] : null, x = st ? st[bound.stat] : null;
  if (v === null || v === undefined || x === null || x === undefined) return false;
  return bound.less ? (bound.orEqual ? x <= v : x < v) : (bound.orEqual ? x >= v : x > v);
}

// The card a mass copy reads off its fired ability's "Linked card" slot (Deceiver of Form:
// "…become copies of that card"), or null when nothing usable is linked.
function _massCopyLinkedCard(effect) {
  const src = Battlefield.getPermById(effect.sourceId);
  const card = src && src.linkedCards && src.linkedCards[0];
  if (!card) return null;
  if (effect.params.linkedRequireCreature) {
    const face = (card.card_faces && !card.type_line) ? card.card_faces[0] : card;
    if (!/\bCreature\b/.test(face.type_line || '')) return null;
  }
  return card;
}

/* Power and toughness read off the cards linked to an effect's source (see
   Battlefield.addLinkedCard): the sum over all of them. Null when nothing is linked. */
function _linkedCardsPT(sourceId) {
  const src = Battlefield.getPermById(sourceId);
  const cards = (src && src.linkedCards) || [];
  if (!cards.length) return null;
  const num = (v) => parseInt(v, 10) || 0;
  const face = (c) => (c.power === undefined && c.card_faces && c.card_faces[0]) ? c.card_faces[0] : c;
  return cards.reduce((t, c) => ({ power: t.power + num(face(c).power), toughness: t.toughness + num(face(c).toughness) }),
    { power: 0, toughness: 0 });
}

/* Who controlled a permanent as the spell or ability behind this effect resolved: the board
   kept when it was added to the timeline, failing that the permanent's own controller. */
function _controllerAtResolution(effect, permId) {
  const snaps = _resolutionStates(effect);
  const snap = snaps && snaps.get ? snaps.get(permId) : null;
  if (snap && snap.controller) return snap.controller;
  const perm = Battlefield.getPermById(permId);
  return perm ? (perm.controller || perm.owner || null) : null;
}

/* The board a spell or fired ability resolved against: the states kept when it was added to the
   timeline (a fired ability's fire-time states, a spell's cast-time states), or null. */
/* Was a permanent on the battlefield before this spell, ability or other row? Its timestamp says so, unless it was given a new one since (an Aura or
   Equipment moved, CR 613.7e; a card turned face up, 613.7f): then what it had as it came counts (`_arrived`, Battlefield._retime). */
const _cameAt = (perm) => perm._arrived != null ? Math.min(perm._arrived, perm.timestamp) : perm.timestamp;
const _cameBefore = (perm, row) => _cameAt(perm) < row.timestamp;
function _resolutionStates(effect) {
  const src = Battlefield.getPermById(effect.sourceId);
  return effect._firedAtStates || (src && (src._firedAtStates || src._castStates)) || null;
}
/* Is this effect's "if …" judged once, as its spell or ability resolves (CR 608.2c), and so on the board and the players it was cast or fired with? Not
   a duration ("for as long as …"), nor an "if" about what the same words have the player make first by hand: "Create two Rat tokens. Then if you
   control five or more Rats, …", "Put a quest counter on it. If it has four or more quest counters, …". */
const _MADE_BY_HAND_FIRST = [
  [/\b(?:creates?|incubates?|amass(?:es)?|onto the battlefield|to the battlefield|sacrifices?|destroys?|exiles?|gains? control)\b/i, /\bcontrols?\b/i],
  [/\bcounters? on\b/i, /\bcounters?\b/i],
];
/* The same for a player's own values ("Draw a card …. Then creatures you control get +X/+X, where X is the number of cards in your hand", "Each
   opponent gets a poison counter. Then …"): the player types them after casting, so the spell reads them until something else is put on the
   board (Battlefield._notePlayers). */
const _TYPED_BY_HAND_FIRST = [
  [/\b(?:draws?|discards?|into (?:your|their|its owner's) hand)\b/i, /\bhands?\b/i],
  [/\b(?:gains?|loses?|pays?) [^.]*?\blife\b|\bdeals? [^.]*?\bdamage\b/i, /\blife\b/i],
  [/\bpoison counters?\b/i, /\bpoison(?:ed)?\b/i], [/\bexperience counters?\b/i, /\bexperience\b/i],
  [/\bbecomes? the monarch\b/i, /\bmonarch\b/i], [/\btakes? the initiative\b/i, /\binitiative\b/i], [/\bascend\b/i, /\bcity's blessing\b/i],
];
/* And for the graveyards ("Mill four cards, then that creature gets -1/-1 … for each land card in your graveyard", "Discard a card: … if there are
   four or more creature cards in your graveyard"): the cards it puts there are put there by the player, after casting (Conor, 2026-12-25: they
   count; Battlefield._noteGraveyards). */
const _FILLED_BY_HAND_FIRST = [
  [/\b(?:mills?|surveils?|discards?|dredges?|manifests? dread|explores?|connives?|learns?|sacrifices?|destroys?|into (?:your|their|its owner's|that player's|his or her|an?) graveyards?)\b/i, /\bgraveyards?\b/i],
];
function _byHandFirst(kinds, text) {
  // (A trigger's own condition, "Whenever you draw a card, …", does nothing.)
  const t = _stripAbilityWord(String(text || '')).replace(/^\s*(?:when(?:ever)?|at)\b[^,]*,/i, '');
  return kinds.some(([done, about]) => { const m = t.match(done); return !!m && about.test(t.slice(m.index + m[0].length)); });
}
function _wordsResolved(src) {
  return !src ? '' : src.isManualEffect ? src.abilityFullText || '' : _stripReminderText(src.oracleText || '');
}
/* The same without the modes of a modal spell that were not picked. (A mode with no effect on the board, "Target player mills three cards", is not
   known to be picked: it may have been when the spell has more than one mode.) */
function _wordsCarriedOut(src) {
  const text = _wordsResolved(src), modes = (src && src.isModalSpell && src.modalModeTexts) || [];
  const of = (i) => Battlefield.effects.filter(e => e.sourceId === src.id && e.modalModeIndex === i);
  const picked = (i) => of(i).length ? of(i).some(e => !e.disabled) : src.modalMaxActive !== 1 || !!(src.modalRule && src.modalRule.instead);
  return modes.reduce((t, mode, i) => picked(i) ? t : t.replace(mode, ''), text);
}
function _readsOnce(effect) {
  const cond = effect.asLongAsCondition;
  if (!effect.isSpellEffect || !cond || cond._lasts) return false;
  if (cond._onResolution) return true;
  if (cond._words === undefined) return false;   // (Not the text's own "if": what holds while a permanent has the ability it was given, cards-parser-post.js.)
  if (cond._readsOnce === undefined) {
    const text = effect._chapterRec ? _chapterLine(effect.sourceId, effect._chapterRec.chapter) : _wordsResolved(Battlefield.getPermById(effect.sourceId)), at = text.toLowerCase().indexOf(cond._words);
    cond._readsOnce = !_byHandFirst(_MADE_BY_HAND_FIRST, at < 0 ? text : text.slice(0, at + cond._words.length));
  }
  return cond._readsOnce;
}
/* Read something of a spell or fired ability with the players as they were when it was cast or fired: life, cards in hand, the monarch, whose turn
   it is (`_firedAtPlayers`, beside the graveyards of _snapshotGraveyards). */
function _asItResolved(effect, read) {
  const src = effect && effect.isSpellEffect && effect.sourceId ? Battlefield.getPermById(effect.sourceId) : null;
  const saw = effect && effect._chapterRec ? effect._chapterRec.players : src && src._firedAtPlayers;
  if (!saw) return read();
  const players = Battlefield.players || [], now = players.map(pl => pl.gameState);
  try {
    for (const pl of players) {
      const kept = saw.find(k => k.id === pl.id);
      if (kept) pl.gameState = { ...DEFAULT_GAME_STATE, ...kept.gameState };
    }
    return read();
  } finally {
    players.forEach((pl, i) => { pl.gameState = now[i]; });
  }
}
/* The players who have the most (or the least) of something, as the board stands: "the player with the most life", "with the lowest life total", "who
   has the most cards in hand", "who controls the most Wizards" (Wild Mammoth, Thoughtbound Primoc). what: 'life', 'hand' or the words of what is
   controlled. states: whose permanents are counted. Player ids, several when they are tied. */
function _playersWithMost(what, states, least) {
  const kind = what === 'life' || what === 'hand' ? null : buildAppliesToFromText(what).fn;
  const of = (pl) => {
    const gs = { ...DEFAULT_GAME_STATE, ...pl.gameState };
    if (!kind) return Number(what === 'life' ? gs.currentLife : gs.handSize) || 0;
    return [...states].filter(([id, st]) => st.controller === pl.id && !st.isSpell && !st.isZoneCard && _isPermanent(Battlefield.getPermById(id) || {}) && kind(st, states, pl.id, null)).length;
  };
  const all = (Battlefield.players || []).map(pl => [pl.id, of(pl)]);
  const best = all.length ? Math[least ? 'min' : 'max'](...all.map(([, n]) => n)) : 0;
  return all.filter(([, n]) => n === best).map(([id]) => id);
}
/* The words for such a player: { what, least }, or null. "The player with the most life" and, in a condition, "a player has more life than each other player". */
function _playerNamedByMost(words) {
  const w = String(words || '').trim();
  if (/^the player with the lowest life total$/i.test(w)) return { what: 'life', least: true };
  if (/^(?:the player with the most life|a player has more life than each other player)$/i.test(w)) return { what: 'life' };
  if (/^(?:the player who has the most cards in hand|a player has more cards in hand than each other player)$/i.test(w)) return { what: 'hand' };
  const m = /^(?:the player who controls the most ([\w' -]+)|a player controls more ([\w' -]+) than each other player)$/i.exec(w);
  return m ? { what: m[1] || m[2] } : null;
}

/* What differs from a new player's values, for each player. */
function _snapshotPlayers() {
  return (Battlefield.players || []).map(pl => ({ id: pl.id, gameState: JSON.parse(JSON.stringify(Object.fromEntries(
    Object.entries(pl.gameState || {}).filter(([k, v]) => JSON.stringify(v) !== JSON.stringify(DEFAULT_GAME_STATE[k]))))) }));
}

/* A permanent as a spell or ability had left it just before `effect`: its snapshot state plus
   what the same spell or ability did to it earlier in its text — types added, P/T set, P/T
   modified ("gets +1/+1. Then if that creature has power 4 or greater, …" — Strider, Ranger of
   the North; "if its toughness is 2 or less" — Welcome to the Fold). A set P/T keeps what
   modified it in the snapshot (counters, anthems); for an object that was no creature there,
   that is its P/T counters alone (an anthem it would now get is not seen: a group fixed as a
   spell resolves uses _resolutionBoard instead). Counters a spell or ability places are put on
   by hand before it is added, so the snapshot holds them. */
function _stateAsResolved(snapState, permId, effect) {
  if (!snapState) return snapState;
  let types = null, subtypes = null, set = null, dp = 0, dt = 0;
  for (const e of Battlefield.effects) {
    if (e === effect || e.sourceId !== effect.sourceId || e.asLongAsCondition || e.disabled) continue;
    if (e.targetId !== permId && !(e.targetIds || []).includes(permId)) continue;
    if (e._oraclePos !== undefined && effect._oraclePos !== undefined && e._oraclePos >= effect._oraclePos) continue;
    const p = e.params || {};
    if (e.type === EFFECT_TYPE.ADD_TYPE) {
      types = [...new Set([...(types || snapState.types || []), ...(p.types || [])])];
      subtypes = [...new Set([...(subtypes || snapState.subtypes || []), ...(p.subtypes || [])])];
    } else if (e.type === EFFECT_TYPE.SET_PT && typeof p.power === 'number' && typeof p.toughness === 'number') {
      set = { power: p.power, toughness: p.toughness };
    } else if (e.type === EFFECT_TYPE.MODIFY_PT) {
      if (p.forEachDesc !== undefined || p.doublePower || p.doubleToughness) continue;
      dp += p.power || 0; dt += p.toughness || 0;
    }
  }
  if (!types && !set && !dp && !dt) return snapState;
  const st = { ...snapState };
  if (types) { st.types = types; st.subtypes = subtypes; }
  if (set) {
    let onP = 0, onT = 0;
    if ((snapState.types || []).includes('Creature') && snapState.power != null) {
      onP = snapState.power - (snapState.basePower != null ? snapState.basePower : snapState.power);
      onT = snapState.toughness - (snapState.baseToughness != null ? snapState.baseToughness : snapState.toughness);
    } else {
      for (const [kind, n] of Object.entries(snapState.counters || {})) {
        const m = kind.match(/^([+-]\d+)\/([+-]\d+)$/);
        if (m) { onP += parseInt(m[1], 10) * n; onT += parseInt(m[2], 10) * n; }
      }
    }
    st.power = set.power + onP; st.toughness = set.toughness + onT;
  }
  if (dp || dt) { st.power = (st.power || 0) + dp; st.toughness = (st.toughness || 0) + dt; }
  return st;
}

/* The object a spell or ability picked earlier in its text ("Earthbend 3. Then each creature you
   control with power less than or equal to that land's power …" — Earthshape: the land is its
   target): the target of the same source's nearest targeted effect before `pos`. Null while
   nothing is picked. */
function _pickedTargetId(sourceId, pos) {
  let pick = null;
  for (const e of Battlefield.effects) {
    if (e.sourceId !== sourceId || e.scope !== 'targeted' || e.selfTarget || !e.targetId || e.disabled) continue;
    if (e._oraclePos !== undefined && pos !== undefined && e._oraclePos >= pos) continue;
    if (!pick || (e._oraclePos ?? -1) > (pick._oraclePos ?? -1)) pick = e;
  }
  return pick ? pick.targetId : null;
}

/* The id of the permanent a state object belongs to (states carry no id of their own). */
function _permIdOfState(allStates, state) {
  if (!allStates) return null;
  for (const [id, st] of allStates) if (st === state) return id;
  return null;
}

// The defending players, for "target creature defending player controls" (Spring Splasher, Yare):
// those that `ctrl`'s attackers on `allStates` are attacking, else those anyone's attackers are
// attacking (Yare cast while you are attacked), else, with no combat on the board, every player
// but `ctrl` (CR 506.2: the nonactive player of a two-player game). A Set of player ids.
let _attacksAsResolved = null;   // (The board on which a rule read live was made: whom it names is settled then, "creatures that player controls", The Motherlode.)
function _whoWasAttacked(states, read) {
  _attacksAsResolved = states;
  try { return read(); } finally { _attacksAsResolved = null; }
}
function _defendingPlayerIds(allStates, ctrl, srcId) {
  if (_attacksAsResolved) allStates = _attacksAsResolved;
  const states = allStates && allStates.values ? [...allStates.values()] : [];
  const attackers = states.filter(s => s && (s.traits || []).includes('Attacking'));
  const own = attackers.filter(s => (s.controller || s.owner || 'player_0') === ctrl);
  const named = srcId ? _attackersNamedByTrigger(srcId, allStates, own) : null;
  const mine = named && named.length ? named : own;
  const ids = new Set((mine.length || named ? mine : attackers).map(_attackedPlayerId).filter(Boolean));
  if (!ids.size) {
    for (const pl of Battlefield.players || []) if (pl.id !== ctrl) ids.add(pl.id);
  }
  return ids;
}

/* Combat (Conor, 2026-12-05). Only the player whose turn it is attacks, and only with
   creatures. A creature blocks only on another player's turn, and only if a creature is
   attacking its controller (it must block an attacker, CR 509.1a). Battlefield.syncCombat drops
   what breaks this; the target lists below are read from it. */
function _turnPlayerId() {
  const pl = (Battlefield.players || []).find(x => x.gameState && x.gameState.isYourTurn);
  return pl ? pl.id : null;
}
/* "The active player" (CR 102.1) for a spell or ability of `ctrl` with this trigger condition, or null: the player whose turn it is. One
   that triggers on an opponent's turn, fired while it is its controller's, means the opponent when there is only one. */
function _activePlayerFor(condition, ctrl) {
  const turn = _turnPlayerId();
  if (turn && turn !== ctrl || !/\bopponent/i.test(String(condition || '').split(',')[0])) return turn;
  const others = (Battlefield.players || []).filter(p => p.id !== ctrl);
  return others.length === 1 ? others[0].id : null;
}
function _combatCtrl(st) { return (st && (st.controller || st.owner)) || 'player_0'; }
function _mayAttackState(st) {
  const turn = _turnPlayerId();
  return !!st && !!turn && (st.types || []).includes('Creature') && _combatCtrl(st) === turn;
}
// The attacking states whose attack is on this player.
function _attackersOn(playerId, allStates) {
  const states = allStates && allStates.values ? [...allStates.values()] : [];
  return states.filter(s => s && (s.traits || []).includes('Attacking') && _attackedPlayerId(s) === playerId);
}
function _mayBlockState(st, allStates) {
  const turn = _turnPlayerId();
  const ctrl = _combatCtrl(st);
  return !!st && (st.types || []).includes('Creature') && ctrl !== turn && _attackersOn(ctrl, allStates).length > 0;
}

/* Is the target state in combat with the source as the words say? `kind`:
   'blockedBy' (the target is the attacker the source blocks: "blocked by this creature", "it's
   blocking"), 'blocking' (the target blocks the source: "blocking this creature / it"), 'either',
   'blockingAttached' (blocks what the source is attached to: "blocking equipped creature"),
   'blockingYours' ("blocking a creature you control"). Read from the blocks picked on the
   blockers (blockingId, Battlefield.setBlockedAttacker). Without a source (a caller that does
   not pass it), any opposing attacker or blocker. */
function _targetInCombatWith(target, kind, sourceId, allStates, effectCtrl) {
  const traits = (target && target.traits) || [];
  const attacking = traits.includes('Attacking'), blocking = traits.includes('Blocking');
  const tCtrl = _combatCtrl(target);
  const srcPerm = sourceId ? Battlefield.getPermById(sourceId) : null;
  // (A fired ability is judged on the board it was fired on, as its targets are.)
  if (srcPerm && srcPerm._firedAtStates) allStates = srcPerm._firedAtStates;
  const get = (id) => (id && allStates && allStates.get && allStates.get(id)) || null;
  if (kind === 'blockingYours') {
    if (!blocking || !effectCtrl) return false;
    const blocked = get(target.blockingId);
    return !!blocked && _combatCtrl(blocked) === effectCtrl;
  }
  let srcId = null;
  if (srcPerm) srcId = srcPerm.abilitySourceId || srcPerm.id;
  if (srcId && kind === 'blockingAttached') {
    const e = Battlefield.effects.find(x => x.sourceId === srcId && x.scope === 'targeted' && x.targetId && !x.selfTarget && !x.isSpellEffect);
    srcId = e ? e.targetId : null;
    if (!srcId) return false;
  }
  const src = srcId ? (get(srcId) || Battlefield.getAllFinalStates().get(srcId)) : null;
  const wantBlocker = kind !== 'blockedBy', wantAttacker = kind === 'blockedBy' || kind === 'either';
  if (!src) return (attacking && wantAttacker || blocking && wantBlocker) && (!effectCtrl || tCtrl !== effectCtrl);
  if (wantAttacker && attacking && (src.traits || []).includes('Blocking') && src.blockingId === target.permId) return true;
  if (wantBlocker && blocking && target.blockingId === srcId) return true;
  return false;
}

// The player an attacking permanent (or its state) is attacking: the one picked on the card,
// else the first player who is not its controller. Null when it is not attacking or there is
// no other player.
/* Whose attack a fired trigger is about ("Whenever this creature attacks", "Whenever one or more Dragons you control attack an opponent", "Whenever
   this creature deals combat damage to a player"): those of `own`, its controller's attackers, that its condition names (CR 508.5). Null when it
   names no attack or damage of yours. */
function _attackersNamedByTrigger(srcId, allStates, own) {
  const row = Battlefield.getPermById(srcId);
  if (!row || !row.isManualEffect || !row.abilitySourceId) return null;
  const cond = _stripAbilityWord(String(row.abilityFullText || '').split('\n')[0].split(',')[0]);
  if (!/^when(?:ever)? .*(?:\battacks?\b|\bdeals? (?:combat )?damage to (?:a player|an opponent|defending player)\b)/i.test(cond)) return null;
  if (/^when(?:ever)? this [\w-]+ (?!or )/i.test(cond)) return own.filter(s => s === allStates.get(row.abilitySourceId));
  if (/^when(?:ever)? (?:enchanted|equipped|fortified) /i.test(cond)) { const on = allStates.get(Battlefield._attachedOfSource(row.abilitySourceId)); return own.filter(s => s === on); }
  const who = cond.match(/^when(?:ever)? (?:an?|another|one or more(?: other)?) (.+?)(?: you control)?(?: that entered this turn)? (?:attacks?|deals?)\b/i);
  const group = who && _countGroupReader(singularizeCreatureType(who[1]) || who[1]);
  return group ? own.filter(s => _groupFnSafe(group, s, allStates, s.controller)) : own;
}
function _attackedPlayerId(st) {
  if (!st || !(st.traits || []).includes('Attacking')) return null;
  const players = Battlefield.players || [];
  const ctrl = st.controller || st.owner || 'player_0';
  if (st.attackingPlayerId && st.attackingPlayerId !== ctrl && players.some(pl => pl.id === st.attackingPlayerId)) return st.attackingPlayerId;
  const other = players.find(pl => pl.id !== ctrl);
  return other ? other.id : null;
}

/* The player chosen for a permanent ("As this creature enters, choose a player"), or for the permanent whose fired ability this is; null
   while none is (CR 607.5a: what refers to the choice then does nothing). */
function _chosenPlayerOf(permId) {
  const perm = permId ? Battlefield.getPermById(permId) : null;
  if (!perm) return null;
  const src = perm.needsChosenPlayer ? perm : perm.abilitySourceId ? Battlefield.getPermById(perm.abilitySourceId) : null;
  const id = src && src.needsChosenPlayer ? src.chosenPlayerId : perm._chosenPlayerAtFire;
  return id && Battlefield.getPlayer(id) ? id : null;
}

/* "Equip planeswalker {1}" (Luxior, Giada's Gift; CR 702.6a with a quality that names a card
   type): may this Equipment's effects be on a permanent of these types that is not a creature?
   Only a planeswalker, and only for an Equipment with such an equip ability. */
function _equipMayBeOnNonCreature(sourcePerm, types) {
  if (!sourcePerm || !(types || []).includes('Planeswalker')) return false;
  return (sourcePerm.printedAbilities || []).some(a => /^Equip (?:creature or )?planeswalker\b/i.test(String(a).trim()));
}

/* Card names the site has seen (CR 201.2), for "has all names of nonlegendary creature cards in
   addition to its name" (Spy Kit). Like every creature type, the names are not listed in code:
   each Scryfall card the site searches, fetches, adds or restores is learned here
   (learnTypesFromCard), name -> the front face's type line. Tokens are no cards. */
const _knownCardNames = new Map();
function _learnCardName(card) {
  if (!card || !card.name || typeof card.name !== 'string') return;
  const layout = String(card.layout || '');
  if (/token|emblem|art_series/.test(layout)) return;
  const face = (card.card_faces && card.card_faces[0]) || card;
  const typeLine = String(face.type_line || card.type_line || '');
  if (!typeLine || /\bToken\b/.test(typeLine)) return;
  const key = s => String(s).toLowerCase().replace(/\u2019/g, "'");
  _knownCardNames.set(key(card.name), typeLine);
  // A card of several faces has the name of each face (CR 201.4, 712.4).
  for (const f of card.card_faces || []) if (f.name && f.type_line) _knownCardNames.set(key(f.name), String(f.type_line));
}

/* Is this the name of a card of that quality ("nonlegendary creature")? Read from the card's
   own type line: card type words must be there, a "non" word must not. */
function _isCardNameOfQuality(name, quality) {
  const line = _knownCardNames.get(String(name || '').toLowerCase().replace(/\u2019/g, "'"));
  if (!line) return false;
  const words = (typeof quality === 'string' ? quality : '').toLowerCase().split(/\s+/).filter(Boolean);
  const lower = line.toLowerCase();
  return words.every(w => {
    const neg = /^non-?(.+)$/.exec(w);
    const word = neg ? neg[1] : w;
    const has = new RegExp('\\b' + word.replace(/s$/, '') + '\\b').test(lower);
    return neg ? !has : has;
  });
}

/* Does the permanent have this name? Its own, or, with "all names of [quality] cards in
   addition to its name" (state.allNames = the quality, layer 3), the name of any such card. */
function _stateHasName(st, name) {
  if (!st || name == null) return false;
  const key = s => String(s || '').toLowerCase().replace(/\u2019/g, "'").trim();
  const want = key(name);
  if (!want) return false;
  // (A Room with both doors open has two names, "A // B": CR 709.4a.)
  const names = key(st.name).split(' // ');
  if (key(st.name) === want || want.split(' // ').some(w => names.includes(w))) return true;
  return !!st.allNames && _isCardNameOfQuality(want, st.allNames);
}

/* Do two permanents have the same name (CR 201.2a: one of the names of one is one of the names
   of the other)? The one test for the legend rule, Mirror Box, Marvin, "has the same name as
   another creature". A permanent with no name shares it with nothing (Fear of Forgetting Names,
   a face-down creature). Two with "all names of [quality] cards" share any card name both fit. */
function _statesShareName(a, b) {
  if (!a || !b || !a.name || !b.name) return false;
  if (_stateHasName(a, b.name) || _stateHasName(b, a.name)) return true;
  if (!a.allNames || !b.allNames) return false;
  for (const name of _knownCardNames.keys()) {
    if (_isCardNameOfQuality(name, a.allNames) && _isCardNameOfQuality(name, b.allNames)) return true;
  }
  return false;
}

/* The Equipment tracker (applyEquipAttachment's +0/+0) carries a boost only for Equipment that got it at runtime, read off its abilities (Armed with Proof
   gives a Clue "Equipped creature gets +2/+0"; Bludgeon Brawl's "{mana value}"). One with a +N/+N effect of its own (Bonesplitter) is boosted by that. */
function _equipTrackerReadsBoost(sourceId) {
  return !Battlefield.effects.some(e => e.sourceId === sourceId && e.type === EFFECT_TYPE.MODIFY_PT && !e._isEquipTargetEff);
}
/* An Aura that is an Equipment too (Holy Strength under Mycosynth Lattice and Bludgeon Brawl, Dan Lewis) and has gained "Equipped creature gets
   +1/+0": that is the creature it enchants, so it gets such a tracker as layer 7c begins. `_gainedOnly`: its own "Enchanted creature gets
   +1/+2" is an effect already. */
const _GAINED_EQUIP_RE = /^"?equipped creature gets /i;
function _gainedEquipTrackers(effects, permanents, states) {
  const out = [];
  for (const p of permanents) {
    const st = _isPermanent(p) && states.get(p.id), subs = (st && st.subtypes) || [];
    if (!subs.includes('Aura') || !subs.includes('Equipment') || !(st.abilities || []).some(a => _GAINED_EQUIP_RE.test(a))) continue;
    const own = effects.filter(e => e.sourceId === p.id), on = own.find(e => e.scope === 'targeted' && !e.selfTarget && e.targetId);
    if (!on || own.some(e => e._isEquipTargetEff)) continue;
    out.push({ id: `${p.id}_gained_equip`, layer: '7c', type: EFFECT_TYPE.MODIFY_PT, params: { power: 0, toughness: 0 }, scope: 'targeted', selfTarget: false,
      _isEquipTargetEff: true, _gainedOnly: true, targetId: on.targetId, sourceId: p.id, sourceName: p.name, timestamp: on.timestamp,
      desc: 'Equipped creature gets the bonus this Aura gained as an Equipment' });
  }
  return out;
}
/* The abilities a tracker reads its boost from. */
function _equipTrackerLines(effect, srcState) {
  const all = (srcState && srcState.abilities) || [];
  return effect._gainedOnly ? all.filter(a => _GAINED_EQUIP_RE.test(a)) : _equipTrackerReadsBoost(effect.sourceId) ? all : [];
}
function _equipTrackerBoost(abilities, manaValue) {
  const out = [0, 0], value = (v) => v.includes('{mana value}') ? (v.startsWith('-') ? -1 : 1) * (manaValue || 0) : parseInt(v, 10);
  for (const ab of abilities) {
    // A triggered or activated ability's boost is no continuous effect, nor is a mode's of one ("\u2022 Equipped creature gets +2/+2 until end of turn.",
    // Umezawa's Jitte).
    if (/^(?:Landfall\s*[\u2014-]|When(?:ever)?\s|At\s|\u2022|[^"]*:)/i.test(ab.trim())) continue;
    for (const m of ab.matchAll(/equipped creature gets ([+-](?:\{mana value\}|\d+))\/([+-](?:\{mana value\}|\d+))/gi)) { out[0] += value(m[1]); out[1] += value(m[2]); }
  }
  return out;
}
