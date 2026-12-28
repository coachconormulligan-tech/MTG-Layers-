/* engine-bestow-mutate.js — special-mechanic layer hooks called from engine-layer.js.

   Public functions:
     _applyBestowLayer4(Battlefield, allStates, layerResults)
     _applyMutateLayer1(Battlefield, allStates, layerResults)
   layerResults maps each traced permanent id to its trace of the layer.
     _reParseAfterTextChange(allStates, allPermanents, currentEffects, allEffects) → effects[]

   Extracted from engine-helpers.js. */

/* Apply bestow at end of Layer 4 (CR 702.103).
   A bestow creature with an active bestow target loses Creature type and creature subtypes,
   retains Enchantment, gains Aura subtype and "Enchant creature". */
function _applyBestowLayer4(Battlefield, allStates, layerResults) {
  if (!Battlefield.bestowTargets?.size) return;
  for (const [bestowPermId, targetPermId] of Battlefield.bestowTargets) {
    const st = allStates.get(bestowPermId);
    if (!st) continue;
    const targetPerm = Battlefield.permanents && Battlefield.getPermById(targetPermId);
    if (!targetPerm) continue; // target gone — bestow reverts (skip)

    const beforeTypes = [...st.types];
    const beforeSubtypes = [...st.subtypes];
    const beforeAbilities = [...st.abilities];

    const creatureIdx = st.types.indexOf('Creature');
    if (creatureIdx >= 0) st.types.splice(creatureIdx, 1);
    if (!st.types.includes('Enchantment')) st.types.push('Enchantment');

    // CR 702.103: loses all creature types
    const creatureSubtypes = TypeCatalog.getSubtypeCategory('creature');
    st.subtypes = st.subtypes.filter(s => !creatureSubtypes.has(s));
    if (!st.subtypes.includes('Aura')) st.subtypes.push('Aura');
    if (!st.abilities.some(a => /^enchant creature$/i.test(a))) st.abilities.push('Enchant creature');

    const layerResult = layerResults.get(bestowPermId);
    if (layerResult) {
      const changes = [];
      if (JSON.stringify(beforeTypes) !== JSON.stringify(st.types)) {
        changes.push('Types: [' + beforeTypes.join(', ') + '] → [' + st.types.join(', ') + ']');
      }
      if (JSON.stringify(beforeSubtypes) !== JSON.stringify(st.subtypes)) {
        changes.push('Subtypes: [' + beforeSubtypes.join(', ') + '] → [' + st.subtypes.join(', ') + ']');
      }
      const addedAbs = st.abilities.filter(a => !beforeAbilities.includes(a));
      if (addedAbs.length) changes.push('Gained abilities: ' + addedAbs.join('; '));
      changes.push('P/T cleared (no longer a creature).');
      layerResult.applicationLog.push({
        source: 'Bestow (enchanting ' + (targetPerm.name || targetPermId) + ')',
        timestamp: Battlefield.getPermById(bestowPermId)?.timestamp || 0,
        reason: 'CR 702.103b: While enchanting a creature via bestow, this card is an Aura enchantment, not a creature. It loses all creature subtypes and gains "Enchant creature".',
        changes,
      });
    }
  }
}


/* Apply mutate stacks within Layer 1 (after COPY effects), from both the "has effects" and
   "no effects" paths. CR 702.140: the top card's name/types/P/T/colors/mana cost are
   authoritative; ability pools and counters are merged. */
function _applyMutateLayer1(Battlefield, allStates, layerResults) {
  if (!Battlefield.mutateStacks?.length) return;
  for (const stack of Battlefield.mutateStacks) {
    if (stack.length < 2) continue;
    const topState = allStates.get(stack[0]);
    if (!topState) continue;

    const { name: topName, power: topPower, toughness: topToughness, manaCost: topManaCost, manaValue: topManaValue } = topState;
    const topTypes = [...topState.types];
    const topSupertypes = [...topState.supertypes];
    const topSubtypes = [...topState.subtypes];
    const topColors = [...(topState.colors || [])];
    // Counters on any card of the stack are on the one merged permanent.
    const mergedCounters = {};
    for (const permId of stack) {
      const st = allStates.get(permId);
      if (!st) continue;
      for (const [k, n] of Object.entries(st.counters || {})) mergedCounters[k] = (mergedCounters[k] || 0) + n;
    }

    // What each card is by itself, before the merge: layer 3 changes the text of each, and only its own is read again.
    for (const permId of stack) {
      const st = allStates.get(permId);
      if (st) st.stackPart = _stackPartOf(st);
    }
    const merged = _mergedStackLines(stack, allStates);
    const mergedAbilities = merged.abilities;

    for (const permId of stack) {
      const st = allStates.get(permId);
      if (!st) continue;
      const beforeName = st.name;
      const beforeAbilities = [...st.abilities];
      st.name = topName;
      st.types = [...topTypes];
      st.supertypes = [...topSupertypes];
      st.subtypes = [...topSubtypes];
      st.power = topPower;
      st.toughness = topToughness;
      st.colors = [...topColors];
      st.manaCost = topManaCost;
      st.manaValue = topManaValue;
      st.counters = { ...mergedCounters };
      _setStackLines(st, merged);

      const layerResult = layerResults.get(permId);
      if (layerResult) {
        const topPerm = Battlefield.getPermById(stack[0]);
        const stackNames = stack.map(id => {
          const p = Battlefield.getPermById(id);
          return p ? p.name : id;
        });
        const changes = [];
        if (beforeName !== st.name) changes.push('Name: "' + beforeName + '" → "' + st.name + '"');
        const addedAbs = mergedAbilities.filter(a => !beforeAbilities.includes(a));
        if (addedAbs.length) changes.push('Gained abilities from stack: ' + addedAbs.join('; '));
        layerResult.applicationLog.push({
          source: 'Mutate Stack (' + stackNames.join(' / ') + ')',
          timestamp: topPerm ? topPerm.timestamp : 0,
          reason: 'CR 702.140: Top card’s name, types, P/T, colors and mana cost are used; all abilities and counters in the stack are merged. Stack order (top→bottom): ' + stackNames.join(', ') + '.',
          changes,
        });
      }
    }
  }
}

/* One card of a mutate stack: its whole text, its lines, those that are none of its abilities now (under a condition, of a level or side
   it does not have) and the conditions of the lines that have one. */
function _stackPartOf(state) {
  const lines = [...(state.allPrintedAbilities || state.abilities)];
  const left = [...state.abilities], out = new Set();
  lines.forEach((line, i) => {
    const at = state.conditionalAbilityIndices && state.conditionalAbilityIndices.has(i) ? -1 : left.indexOf(line);
    if (at < 0) out.add(i); else left.splice(at, 1);
  });
  const text = state.plainText || state.oracleText;
  return { text, was: text, lines, out, conditions: state.conditionalAbilityConditions || null, cda: state.cdaAbilities || [],
    chosenSide: state.chosenSide || null };
}

/* The lines of the merged permanent (CR 702.140e: all abilities of every card in it). The top card's come first, whole, as its level and side
   data go by their place; of the cards under it, the lines under a condition are noted (each one: two Kird Apes give +1/+2 twice). */
function _mergedStackLines(stack, allStates) {
  const abilities = [], all = [], conditions = new Map(), cda = [], text = [], under = new Set();
  const members = stack.map(id => allStates.get(id)).filter(st => st && st.stackPart);
  // A line two cards have is listed once, but for triggers and ward.
  const addTo = (list, line) => {
    const lower = line.toLowerCase().trimStart();
    if (/^(?:at|when|whenever)\b/.test(lower) || /\bat the beginning\b|\bwhenever\b|\bwhen you do\b/.test(lower) || /^ward\b/.test(lower) ||
        !list.includes(line)) list.push(line);
  };
  // (The mana ability of a basic land type goes by the types the permanent has, the top card's: CR 305.6.)
  const mana = Object.values(BASIC_LAND_MANA);
  members.forEach((st, n) => {
    const part = st.stackPart, printed = _textLines(part.text);
    part.lines.forEach((line, i) => {
      const condition = part.conditions && part.conditions.get(i);
      if (condition) { conditions.set(all.length, condition); under.add(line); }
      if (n === 0 || condition) all.push(line);
      if (!part.out.has(i) && !(mana.includes(line) && !printed.includes(line))) addTo(abilities, line);
    });
    cda.push(...part.cda.filter(c => !cda.includes(c)));
  });
  for (const type of members[0].subtypes) if (BASIC_LAND_MANA[type]) _pushNew(abilities, BASIC_LAND_MANA[type]);
  // (The whole text, for text changes and copies. A Class's, leveler's or station card's goes last: a line after it would be of its last level.)
  const levels = (st) => /^(?:LEVEL \d+[+-]|\d+\+ \||\{[^\n]*: Level \d+$)/m.test(st.stackPart.text) ? 1 : 0;
  for (const st of [...members].sort((a, b) => levels(a) - levels(b))) {
    for (const line of _textLines(st.stackPart.text)) if (levels(st) || under.has(_stripReminderText(line))) text.push(line); else addTo(text, line);
  }
  return { abilities, all, conditions, cda, text: text.join('\n'), top: members[0] };
}

function _setStackLines(st, merged) {
  st.abilities = [...merged.abilities];
  st.oracleText = merged.text;
  st.allPrintedAbilities = [...merged.all];
  st.conditionalAbilityIndices = merged.conditions.size ? new Set(merged.conditions.keys()) : null;
  st.conditionalAbilityConditions = merged.conditions.size ? merged.conditions : null;
  st.cdaAbilities = [...merged.cda];
  for (const k of ['sagaChapterThresholds', 'classLevelThresholds', 'levelerData', 'spacecraftData', 'sideData', 'chosenSide']) st[k] = merged.top[k] || null;
}

/* In a mutate stack (CR 702.140, one permanent): counters on a card under the top one, what such a card says of itself, and external effects
   (equipment / aura / other) targeting one go to the top card. Again after effects are read anew inside an evaluation. */
function _redirectToStackTops(effects) {
  for (const stack of Battlefield.mutateStacks || []) {
    if (stack.length < 2) continue;
    const topId = stack[0];
    const buried = new Set(stack.slice(1));
    for (const eff of effects) {
      if (buried.has(eff.sourceId)) {
        // From a non-top card: its counters and what it says of itself ("Karametra isn't a creature")
        // are about the merged permanent, whose characteristics are the top card's (CR 702.140e).
        const selfEffect = eff._isCounterEffect ||
          (eff.selfTarget && eff.type !== EFFECT_TYPE.COPY && eff.type !== EFFECT_TYPE.TEXT_CHANGE);
        if (!selfEffect) {
          // "Other creatures you control": the card's "self" is the whole permanent.
          if (eff.scope === 'global' && eff.affectsSelf === false && !eff._excludeSourceId) eff._excludeSourceId = topId;
          continue;
        }
        eff.selfTarget = false;
        eff.targetId = topId;
      } else if (buried.has(eff.targetId)) {
        // Exception: TEXT_CHANGE keeps its original target; effectAppliesToPerm applies it to all stack members.
        if (eff.type !== EFFECT_TYPE.TEXT_CHANGE) eff.targetId = topId;
      }
    }
  }
  return effects;
}

/* A copy's lines under a condition ("As long as …", "During your turn, …"), told apart as a card's own are (createBaseState): the parser's
   notes on the copied text (conditions: its line → test, from _parseCopied) by the place of the line among `lines`, the abilities the
   copy lists. The parser reads the text without reminder text and without an "enter as a copy of" line (one the card prints it does read). */
function _noteCopiedConditions(state, conditions, lines, printed) {
  const at = new Map();
  if (conditions.size) {
    let read = 0;
    lines.forEach((line, i) => {
      if ((!printed && _isCopyEnablingAbility(line)) || !_stripReminderText(line)) return;
      if (conditions.has(read)) at.set(i, conditions.get(read));
      read++;
    });
  }
  state.conditionalAbilityIndices = at.size ? new Set(at.keys()) : null;
  state.conditionalAbilityConditions = at.size ? at : null;
}

/* The abilities a permanent has of its lines: not those under a condition (layers 6 and 7 add what they give while it holds), of a side
   not chosen, or of a level not reached. As createBaseState does for a card's printed lines. */
function _dropUnheldLines(state) {
  const { conditionalAbilityIndices: under, sideData: side, levelerData: leveler } = state;
  state.abilities = state.abilities.filter((_, i) => !(under && under.has(i)) &&
    !(side && side.lines.has(i) && side.lines.get(i) !== state.chosenSide) &&
    !(leveler && leveler.abilityIndexToBracket.get(i) > 0));
}

/* What a permanent is a copy of, read again inside an evaluation: nothing is written on the permanent (syncCopies does that). */
function _readCopied(perm, copied, text) {
  const quiet = Battlefield._quietDurations;
  Battlefield._quietDurations = true;
  try { return _parseCopied(perm, copied, text); } finally { Battlefield._quietDurations = quiet; }
}

/* What each permanent is a copy of once the copy effects are done (state.copied; before a mutate stack is merged, so a Clone in one stays the
   copy it is). The copied card's
   effects are among Battlefield.effects (syncCopies, cards-copies.js): those of a card it no longer copies are left out here, and the
   effects of its own that were set aside come back when it is a copy no more. */
function _settleCopies(allStates, currentEffects) {
  const stale = new Set(), back = [];
  for (const [id, state] of allStates) {
    const perm = Battlefield.getPermById(id);
    if (!perm || perm.isSpell) continue;
    if (state.copySource) {
      state.copied = {
        name: state.room ? _roomCard(state.room).name : state.name, room: state.room || null,
        supertypes: [...state.supertypes], types: [...state.types], subtypes: [...state.subtypes],
        oracleText: state.oracleText, colors: [...state.colors], power: state.power, toughness: state.toughness,
        manaValue: state.manaValue, manaCost: state.manaCost || '', by: state.copiedBy, entered: _enteredAsCopy(perm, state.copiedBy),
        loyalty: state.types.includes('Planeswalker') ? parseInt(state.copySource.loyalty, 10) || 0 : 0,
      };
      // Its levels are the copied card's (CR 711.2, 717.2, 722.2), by its own level: the inspector dims the lines it has not reached, and
      // a leveler's are not among its abilities until then.
      const { _classLevelThresholds, _levelerData, _spacecraftData, _sideData } = _copiedLevels(state.copied, state.abilities);
      state.classLevelThresholds = _classLevelThresholds || null;
      state.levelerData = _levelerData || null;
      state.spacecraftData = _spacecraftData || null;
      // (The side it chose as this copy: none yet when it has only just become one.)
      state.sideData = _sideData || null;
      const synced = perm._copied && perm._copied.key === _copiedKey(state.copied) && perm._copied.by === state.copied.by;
      state.chosenSide = (_sideData && synced && perm.chosenSide) || null;
      if (synced && state.copied.entered) _applyForm(state, _chosenFormOf(perm));
      _noteCopiedConditions(state, synced ? perm._copied.conditions : _readCopied(perm, state.copied).conditions, state.abilities);
      _dropUnheldLines(state);
    }
    if (!perm._copied) continue;
    if (!state.copied || _copiedKey(state.copied) !== perm._copied.key) stale.add(id);
    if (!state.copied) back.push(...perm._copied.printed.map(e => ({ ...e })));
  }
  if (!stale.size) return currentEffects;
  return _redirectToStackTops(currentEffects.filter(e => !(e._fromCopy && stale.has(e.sourceId))).concat(back));
}

/* allEffects: the board's, with the modes switched off, which currentEffects leaves out: the modes and targets picked on them go to the new ones. */
function _reParseAfterTextChange(allStates, allPermanents, currentEffects, allEffects) {
  const modifiedSources = new Set();
  for (const [id, state] of allStates) if (state.oracleTextModified) modifiedSources.add(id);
  // A copy whose effects are already among them, and whose text layer 3 left alone, has nothing to read again.
  // In a mutate stack each card is read by its own text, changed or not: its effects are among them already when it is not.
  const partOf = (st) => st.fullTextFromZone ? null : st.stackPart;
  const textOf = (st) => partOf(st) ? partOf(st).text : st.oracleText;
  // What a permanent has of no text: its counters, its stickers, what it is attached to.
  // (An attached Equipment with reconfigure is no creature: no words of its own that a changed word touches, but gone with a text box exchanged away.)
  const ofNoText = (e) => e._isCounterEffect || e._isStickerEffect || _isAttachmentNote(e) ||
    (e._isReconfigureEffect && allStates.has(e.sourceId) && allStates.get(e.sourceId).textExchangedTo == null);
  const readBefore = (id, copy) => allEffects.filter(e => e.sourceId === id && !!e._fromCopy === copy && !ofNoText(e));
  for (const id of [...modifiedSources]) {
    const st = allStates.get(id), perm = Battlefield.getPermById(id);
    if (st.copied && perm && perm._copied && perm._copied.key === _copiedKey(st.copied) && textOf(st) === st.copied.oracleText) modifiedSources.delete(id);
    else if (partOf(st) && (st.textExchangedTo != null || (!st.copied && partOf(st).text === partOf(st).was))) modifiedSources.delete(id);
  }
  const touched = (Battlefield.mutateStacks || []).filter(stack => stack.length > 1 && stack.some(id => {
    const st = allStates.get(id);
    return st && partOf(st) && partOf(st).textChange && st.textExchangedTo == null;
  }));
  if (modifiedSources.size === 0) {
    _mergeChangedStacks(touched, allStates);
    return currentEffects;
  }
  const early = layer => ['1', '2', '3'].includes(layer);

  // Re-parsed effects inherit the removed effects' targetId: an Aura like Living Terrain has it
  // set by the UI, and a fresh parse has none, so the effects would silently stop applying.
  const removedTargetIds = new Map(); // sourceId → targetId
  for (const eff of currentEffects) {
    if (modifiedSources.has(eff.sourceId) && !early(eff.layer) &&
        eff.scope === 'targeted' && eff.targetId && !eff.selfTarget) {
      removedTargetIds.set(eff.sourceId, eff.targetId);
    }
  }

  // When an exchange-text permanent is part of a mutate stack, the other members' text box was
  // also exchanged away: remove their Layer 4+ effects too (without re-parsing stale text).
  const stackSiblingRemoveSources = new Set();
  for (const id of modifiedSources) {
    const state = allStates.get(id);
    if (state && state.textExchangedTo != null) {
      for (const memberId of Battlefield.getStack(id) || []) {
        if (memberId !== id && !modifiedSources.has(memberId)) stackSiblingRemoveSources.add(memberId);
      }
    }
  }

  const updated = currentEffects.filter(eff =>
    (!modifiedSources.has(eff.sourceId) && !stackSiblingRemoveSources.has(eff.sourceId)) || early(eff.layer) || ofNoText(eff));

  for (const id of modifiedSources) {
    const state = allStates.get(id);
    const perm = allPermanents.find(p => p.id === id);
    if (!perm || !state) continue;

    // A copy: read as the copied card, with the picks made on its effects.
    if (state.copied) {
      const { effects: read, conditions, view } = _readCopied(perm, state.copied, textOf(state));
      state.changedQuestions = _questionsOn(view);
      if (textOf(state) !== state.copied.oracleText) _setChangedLines(state, partOf(state), textOf(state), conditions,
        _copiedLevels({ ...state.copied, oracleText: textOf(state) }, _abilityLines(textOf(state))), null, false);
      const pick = _carryCopyPicks(readBefore(id, true), read) ? null : removedTargetIds.get(id);
      for (const ne of _switchedOnEffects(read, allPermanents)) {
        if (early(ne.layer)) continue;
        if (pick && ne.scope === 'targeted' && !ne.selfTarget && !ne.targetId) ne.targetId = pick;
        updated.push(ne);
      }
      continue;
    }

    const part = partOf(state), text = textOf(state), foreign = state.textExchangedTo != null || state.fullTextFromZone;
    const fakeCard = {
      name: part ? perm.name : state.name,
      oracle_text: text,
      type_line: perm.scryfallData?.type_line || [...state.supertypes, ...state.types].join(' ') + (state.subtypes.length ? ' — ' + state.subtypes.join(' ') : ''),
      colors: part ? perm.printedColors : state.colors,
      cmc: part ? perm.manaValue : state.manaValue,
    };
    // Known abilities are matched by ability text (not card name), so they match the modified/copied text.
    // The parser reads the lines and levels of the text off the permanent, and notes on it which lines are conditional or
    // characteristic-defining. Its printed ones are put back: the next evaluation starts from those (Volrath's Shapeshifter lost its
    // printed "{2}: Discard a card." for good once Murasa Behemoth had been on top of the graveyard).
    // Its own text is read on a view of it, so that nothing the parser notes stays on it, what it asks is numbered as on the card (an answer
    // given stays: Swordsworn Cavalier) and the choices made for it are written in after the change, no word of the text themselves.
    const levels = foreign ? _copiedLevels({ ...state, oracleText: text }, _abilityLines(text)) : perm;
    const own = {}, isSaga = (state.subtypes || []).includes('Saga');
    const during = { printedAbilities: _textLines(text).filter(l => _stripReminderText(l)), _conditionalAbilityIndices: undefined,
      _conditionalAbilityConditions: undefined, _cdaAbilities: undefined, _classLevelThresholds: levels._classLevelThresholds,
      _levelerData: levels._levelerData, _spacecraftData: levels._spacecraftData, _sideData: levels._sideData };
    for (const k of Object.keys(during)) own[k] = perm[k];
    const viewOf = (t) => {
      const view = Object.create(perm);
      for (const k in perm) if (_isParserNote(k)) view[k] = undefined;
      return Object.assign(view, during, { oracleText: t });
    };
    let newEffects;
    const asked = {}, wasChosen = TypeCatalog.chosenType;
    TypeCatalog.chosenType = perm.chosenCreatureType || null;
    try {
      // (What another's text asks is that text's own question, none of the card's.)
      if (foreign) { for (const k of Object.keys(perm)) if (/^additionalCostLabel\d*$/.test(k)) { asked[k] = perm[k]; delete perm[k]; } Object.assign(perm, during); }
      const view = foreign ? perm : viewOf(text), written = foreign ? text : _stripReminderText(Battlefield._writeChoices(perm, text));
      // A copy of a Saga reads its chapters as a Saga's, gated by its own lore counters.
      newEffects = parseCardEffects(view, fakeCard, { isSaga });
      _setChangedLines(state, part, text, view._conditionalAbilityConditions || new Map(), levels, view._cdaAbilities, true);
      const last = written !== text ? viewOf(written) : view;
      if (last !== view) newEffects = parseCardEffects(last, { ...fakeCard, oracle_text: written }, { isSaga });
      state.changedQuestions = _questionsOn(last);
    } finally {
      if (foreign) { for (const k of Object.keys(perm)) if (/^additionalCostLabel\d*$/.test(k)) delete perm[k]; Object.assign(perm, own, asked); }
      TypeCatalog.chosenType = wasChosen; }
    // Its own text, with other words: the modes and targets picked are still picked. (Another's text box has only what the permanent is attached to.)
    let carried = false;
    if (!foreign) {
      newEffects.push(...Battlefield._chosenNameEffects(perm));
      if (perm.isSpell) for (const ne of newEffects) ne.isSpellEffect = true;
      carried = _carryCopyPicks(readBefore(id, false), newEffects);
      Battlefield._stampChapters(perm, newEffects);
    }
    const savedTargetId = carried ? null : removedTargetIds.get(id);
    for (const ne of _switchedOnEffects(newEffects, allPermanents)) {
      if (early(ne.layer)) continue;
      if (savedTargetId && ne.scope === 'targeted' && !ne.selfTarget && !ne.targetId) ne.targetId = savedTargetId;
      // Re-parsed effects already have the right sourceId: stops _effectiveSourceId remapping via textExchangedTo.
      ne._reparsedEffect = true;
      updated.push(ne);
    }
  }

  _mergeChangedStacks(touched, allStates);
  return _redirectToStackTops(updated);
}

/* The lines of a text layer 3 changed (or gave: an exchanged text box, Volrath's Shapeshifter), each under the condition it has there, in
   place of those before: of the permanent, or of its own card in a mutate stack (part), which _mergeChangedStacks then puts together. */
function _setChangedLines(state, part, text, conditions, levels, cda, printed) {
  const foreign = !part && (state.textExchangedTo != null || state.fullTextFromZone);
  const st = part ? { chosenSide: state.stackPart.chosenSide } : state;
  // (Not in the text: the mana abilities of its land types, which layer 3 puts after it.)
  st.abilities = part ? _abilityLines(text) : state.abilities;
  const all = [...st.abilities];
  st.cdaAbilities = cda || _cdaAbilityTexts(all, null);
  st.classLevelThresholds = levels._classLevelThresholds || null;
  st.levelerData = levels._levelerData || null;
  st.spacecraftData = levels._spacecraftData || null;
  st.sideData = levels._sideData || null;
  if (foreign) st.chosenSide = st.sagaChapterThresholds = null;
  st.allPrintedAbilities = all;
  _noteCopiedConditions(st, conditions, all, printed);
  _dropUnheldLines(st);
  if (part) Object.assign(part, _stackPartOf({ ...st, oracleText: text }), { was: part.was, textChange: true });
}

/* A mutate stack whose text layer 3 changed, put together again from its cards. */
function _mergeChangedStacks(stacks, allStates) {
  for (const stack of stacks) {
    const merged = _mergedStackLines(stack, allStates);
    for (const id of stack) if (allStates.get(id)) _setStackLines(allStates.get(id), merged);
  }
}
