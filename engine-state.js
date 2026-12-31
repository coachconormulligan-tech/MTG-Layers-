/* engine-state.js — base state factory for permanents. */

function _isTransformedPerm(permanent) {
  if (!permanent || permanent.isFaceDown || (permanent.activeFaceIndex || 0) !== 1) return false;
  const card = permanent.scryfallData;
  if (!card || !card.card_faces) return false;
  return card.layout === 'transform' || _isTransformingToken(card);
}

/* [KEY: STATE]  —  Construct mutable state; snapshot for deep clone */
function createBaseState(permanent) {
  const own = _ownFace(permanent);   // its level data as printed: a copy has the copied card's (cards-copies.js)
  const allPrinted = [...(permanent.printedAbilities || [])];
  // Conditional lines are added by Layer 6/7 effects when their conditions are met; abilities
  // in non-base leveler brackets (incl. LEVEL headers and P/T lines) depend on level counters.
  const condIndices = permanent._conditionalAbilityIndices;
  const levelerData = own._levelerData, sideData = own._sideData;
  const abilities = allPrinted.filter((_, i) => {
    if (condIndices && condIndices.has(i)) return false;
    if (levelerData && levelerData.abilityIndexToBracket) {
      const bracketIdx = levelerData.abilityIndexToBracket.get(i);
      if (bracketIdx !== undefined && bracketIdx > 0) return false;
    }
    // (An anchor word's ability is the permanent's only if that word was chosen, CR 614.12c.)
    if (sideData && sideData.lines.has(i) && sideData.lines.get(i) !== own.chosenSide) return false;
    return true;
  });
  const room = _roomPermValues(permanent);   // (a Room has the name, mana cost and color of its open doors)
  const state = {
    name:       permanent.isFaceDown ? '' : room ? room.name : permanent.name, // (no name face down either: ask _stateName for what to call it)
    types:      [...permanent.printedTypes],
    supertypes: [...(permanent.printedSupertypes || [])],
    subtypes:   [...(permanent.printedSubtypes || [])],
    power:      permanent.printedPower,
    toughness:  permanent.printedToughness,
    abilities:  abilities,
    colors:     room ? room.colors : [...(permanent.printedColors || [])],
    // (A face-down permanent has no mana cost: CR 708.2a.)
    manaValue:  permanent.isFaceDown ? 0 : room ? room.manaValue : permanent.isSpell ? getSpentToCast(permanent) : permanent.manaValue || 0,   // (X counts on the stack, CR 202.3e)
    manaCost:   permanent.isFaceDown ? '' : room ? room.manaCost : permanent.manaCost || '',
    isCreature: permanent.printedTypes.includes('Creature'),
    isToken:    permanent.isToken || false,
    isFaceDown: !!permanent.isFaceDown, // "target face-down creature" (Ixidor, Reality Sculptor)
    // "Transformed permanent" (Mutagen Connoisseur, Gargantuan Slabhorn): a transforming card or
    // token with its back face up. Not a modal double-faced card, which never transforms.
    isTransformed: _isTransformedPerm(permanent),
    isEmblem:   permanent.isEmblem || false, // an emblem's state: no permanent, so no count sees it (CR 114.5)
    isZoneCard: permanent.isZoneCard || false, // a graveyard / exile / command-zone card on computeZoneCardState's board: no permanent either
    oracleText: permanent.oracleText || '',
    plainText: _hasWrittenChoice(permanent) && !permanent.isFaceDown ? _plainTextOf(permanent) : null, // its text without the choices written into it: what a text change changes
    hasChangeling: abilities.some(a => /\bchangeling\b/i.test(a)),
    isAllCreatureTypes: false, // computed at Layer 4 based on whether changeling is present at that point
    isAllLandTypes: false,
    opponentsControlEffects: [], // track effects that say "your opponents control"
    abilitiesRemovedBy305_7: false,
    abilitiesGoneSince: null, // timestamp of the oldest effect that took its rules text's abilities (_chapterResolved)
    allAbilitiesRemoved: false, // set when REMOVE_ABILITIES strips all abilities from this permanent
    cantHave: null, // what it can't have or gain, [{ ability, by }] (CR 113.11, _cantHaveEntry in engine-apply.js)
    cantHaveCounters: null, // the counters that can't be put on it, [{ kind, by }]; kind 'all' is every kind (_cantHaveCounterEntry in engine-apply.js)
    targetableDespite: null, // the keywords it can be targeted in spite of, [{ keyword, by }] (_targetableDespite)
    cantBeTargeted: null, // the rules that keep it from being a target, [{ words, you }] (_targetStop)
    cantBeAttached: null, // what stops an Aura or Equipment being attached, [{ how, except, keeps, by }] (_attachStop)
    cantUntap: null, // what stops it becoming untapped, [{ by }] (Battlefield.untapStop)
    cantTurn: null, // what stops it being turned face up or transforming, [{ how, by }] (Battlefield.turnStop)
    oracleTextModified: false,
    copySource: null,
    copiableText: null, // a copy's whole rules text, with the lines oracleText leaves out: what a copy of it copies
    room: room ? room.room : null, // a Room's halves (_roomOfCard), and which doors are locked: the permanent's own, whatever it is a copy of
    roomLocked: permanent.roomLocked ? permanent.roomLocked.slice() : null,
    flipFaces: null, // a copied flip card's halves (_flipFacesOf); isFlipped: the permanent's own status, whatever it is a copy of
    isFlipped: _isFlipped(permanent),
    cdaUserValue: null,
    counters: { ...(permanent.counters || {}) },
    // Stickers on it (CR 123): what "stickered", "with a name sticker on it" and the sticker
    // counts read. Their effects on its characteristics are engine-stickers.js's.
    stickers: (permanent.stickers || []).map(s => ({ kind: s.kind, text: s.text || '', power: s.power, toughness: s.toughness })),
    traitBy: null, // what gives a rule kept as a trait, { "Can't attack": "Pacifism" } (Battlefield.againstRules)
    traits: [...(permanent.traits || []), ...(permanent.ringBearerOf ? ['Ring-bearer'] : [])], // special traits like "Has all card names"
    attackingPlayerId: permanent.attackingPlayerId || null, // the player an attacker was declared against
    blockingId: permanent.blockingId || null, // the attacker a blocker blocks (Battlefield.setBlockedAttacker)
    pairedWith: permanent.pairedWith || null, // the creature it is paired with (soulbond, Battlefield.setPaired)
    ringBearerOf: permanent.ringBearerOf || null, // the player whose Ring-bearer it is (cards-ring.js)
    turnMarks: permanent.turnMarks ? { ...permanent.turnMarks } : null, // what the player marked as done this turn (Battlefield.setTurnMark)
    permId: permanent.id,
    timesAttackedThisTurn: permanent.timesAttackedThisTurn || 0, // typed by hand (Moraug)
    allPrintedAbilities: allPrinted, // full list including conditional for display
    landLines: _typeLineMana(permanent.printedSubtypes || [], permanent.oracleText), // of those, the mana abilities of its land types (cards-textbox.js)
    addedLines: [], // and those a copy's "except" or a choice as it entered added at the end
    cdaAbilities: [...(permanent._cdaAbilities || [])], // printed lines that are characteristic-defining abilities (label only)
    conditionalAbilityIndices: condIndices || null,
    conditionalAbilityConditions: permanent._conditionalAbilityConditions || null,
    sagaChapterThresholds: permanent._sagaChapterThresholds || null,
    classLevelThresholds: own._classLevelThresholds || null,
    classLevel: permanent.classLevel || null,
    levelerData: own._levelerData || null,
    spacecraftData: own._spacecraftData || null,
    sideData: sideData || null,
    chosenSide: (sideData && own.chosenSide) || null,
    owner: permanent.owner || 'player_0',
    // Start from owner, not permanent.controller: the engine writes the computed controller back
    // after Layer 2, so reading it here would make CONTROL effects produce no delta.
    // (A card put onto the battlefield under another player's control starts there, CR 110.2a:
    // "Return enchanted creature card to the battlefield under your control" — Animate Dead.)
    // (A plane or phenomenon is the planar controller's, whose turn it is: CR 311.5, 312.4.)
    controller: (permanent.commandKind && Battlefield.commandPlayerOf(permanent)) || permanent._enteredUnderControlOf || permanent.owner || 'player_0',
    tapped: permanent.tapped || false,
    // A card in its mutate stack being a commander counts too.
    isCommander: !!Battlefield.isCommander(permanent.id) ||
      (Battlefield.getStack(permanent.id) || []).some(id => Battlefield.isCommander(id)),
  };
  _applyForm(state, permanent._copied ? _chosenFormOf({ ...own, isFaceDown: permanent.isFaceDown }) : _chosenFormOf(permanent));
  return state;
}
