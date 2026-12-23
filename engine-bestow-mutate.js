/* engine-bestow-mutate.js — special-mechanic layer hooks called from engine-layer.js.

   Public functions:
     _applyBestowLayer4(Battlefield, allStates, layerResults)
     _applyMutateLayer1(Battlefield, allStates, layerResults)
   layerResults maps each traced permanent id to its trace of the layer.
     _reParseAfterTextChange(allStates, allPermanents, currentEffects) → effects[]

   Extracted from engine-helpers.js. */

/* Apply bestow at end of Layer 4 (CR 702.102).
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

    // CR 702.102: loses all creature types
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
        reason: 'CR 702.102: While enchanting a creature via bestow, this card is an Aura enchantment, not a creature. It loses all creature subtypes and gains "Enchant creature".',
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

    const mergedAbilities = [];
    const seen = new Set();
    for (const permId of stack) {
      const st = allStates.get(permId);
      if (!st) continue;
      for (const ab of st.abilities) {
        const abL = ab.toLowerCase().trimStart();
        const allowDup = /^(?:at|when|whenever)\b/.test(abL) ||
          /\bat the beginning\b|\bwhenever\b|\bwhen you do\b/i.test(abL) ||
          /^ward\b/i.test(ab);
        if (allowDup || !seen.has(ab)) { seen.add(ab); mergedAbilities.push(ab); }
      }
    }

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
      st.abilities = [...mergedAbilities];
      // Sync oracleText so Layer 3 text changes on any member operate on the merged ability pool.
      st.oracleText = mergedAbilities.join('\n');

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

/* A copy's lines under a condition ("As long as …", "During your turn, …"), told apart as a card's own are (createBaseState): the parser's
   notes on the copied text (conditions: its line → test, from _parseCopied) by the place of the line among `lines`, the abilities the
   copy lists. The parser reads the text without reminder text and without an "enter as a copy of" line. */
function _noteCopiedConditions(state, conditions, lines) {
  const at = new Map();
  if (conditions.size) {
    let read = 0;
    lines.forEach((line, i) => {
      if (_isCopyEnablingAbility(line) || !_stripReminderText(line)) return;
      if (conditions.has(read)) at.set(i, conditions.get(read));
      read++;
    });
  }
  state.conditionalAbilityIndices = at.size ? new Set(at.keys()) : null;
  state.conditionalAbilityConditions = at.size ? at : null;
}

/* What a permanent is a copy of, read again inside an evaluation: nothing is written on the permanent (syncCopies does that). */
function _readCopied(perm, copied, text) {
  const quiet = Battlefield._quietDurations;
  Battlefield._quietDurations = true;
  try { return _parseCopied(perm, copied, text); } finally { Battlefield._quietDurations = quiet; }
}

/* What each permanent is a copy of once layer 1 is done (state.copied; not in a mutate stack, whose text is merged). The copied card's
   effects are among Battlefield.effects (syncCopies, cards-copies.js): those of a card it no longer copies are left out here, and the
   effects of its own that were set aside come back when it is a copy no more. */
function _settleCopies(allStates, currentEffects) {
  const stale = new Set(), back = [];
  for (const [id, state] of allStates) {
    const perm = Battlefield.getPermById(id);
    if (!perm || perm.isSpell) continue;
    const stack = Battlefield.getStack(id);
    if (state.copySource && !(stack && stack.length > 1)) {
      state.copied = {
        name: state.name, supertypes: [...state.supertypes], types: [...state.types], subtypes: [...state.subtypes],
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
      _noteCopiedConditions(state, synced ? perm._copied.conditions : _readCopied(perm, state.copied).conditions, state.abilities);
      state.abilities = state.abilities.filter((_, i) => !(state.conditionalAbilityIndices && state.conditionalAbilityIndices.has(i)) &&
        !(_sideData && _sideData.lines.has(i) && _sideData.lines.get(i) !== state.chosenSide) &&
        !(_levelerData && _levelerData.abilityIndexToBracket.get(i) > 0));
    }
    if (!perm._copied) continue;
    if (!state.copied || _copiedKey(state.copied) !== perm._copied.key) stale.add(id);
    if (!state.copied) back.push(...perm._copied.printed.map(e => ({ ...e })));
  }
  if (!stale.size) return currentEffects;
  return currentEffects.filter(e => !(e._fromCopy && stale.has(e.sourceId))).concat(back);
}

function _reParseAfterTextChange(allStates, allPermanents, currentEffects) {
  const modifiedSources = new Set();
  for (const [id, state] of allStates) if (state.oracleTextModified) modifiedSources.add(id);
  // A copy whose effects are already among them, and whose text layer 3 left alone, has nothing to read again.
  const copiesOf = (id) => currentEffects.filter(e => e.sourceId === id && e._fromCopy);
  for (const id of [...modifiedSources]) {
    const st = allStates.get(id), perm = Battlefield.getPermById(id);
    if (st.copied && perm && perm._copied && perm._copied.key === _copiedKey(st.copied) && st.oracleText === st.copied.oracleText) modifiedSources.delete(id);
  }
  if (modifiedSources.size === 0) return currentEffects;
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

  // CDA_PT, SWITCH_PT and counter effects are not text-dependent: kept.
  const updated = currentEffects.filter(eff =>
    (!modifiedSources.has(eff.sourceId) && !stackSiblingRemoveSources.has(eff.sourceId)) || early(eff.layer) ||
    (!eff._fromCopy && (eff.type === EFFECT_TYPE.CDA_PT || eff.type === EFFECT_TYPE.SWITCH_PT)) || eff._isCounterEffect);

  for (const id of modifiedSources) {
    const state = allStates.get(id);
    const perm = allPermanents.find(p => p.id === id);
    if (!perm || !state) continue;

    // A copy: read as the copied card, with the picks made on its effects.
    if (state.copied) {
      const { effects: read, conditions } = _readCopied(perm, state.copied, state.oracleText);
      // (Its lines are those of the changed text, each under the condition it has there. A text box exchanged with another permanent's
      // came without its conditional lines.)
      if (state.oracleText !== state.copied.oracleText && state.textExchangedTo == null) {
        state.allPrintedAbilities = [...state.abilities];
        state.cdaAbilities = _cdaAbilityTexts(state.abilities, null);
        _noteCopiedConditions(state, conditions, state.abilities);
        if (state.conditionalAbilityIndices) state.abilities = state.abilities.filter((_, i) => !state.conditionalAbilityIndices.has(i));
      }
      _carryCopyPicks(copiesOf(id), read);
      const pick = removedTargetIds.get(id);
      for (const ne of read) {
        if (early(ne.layer)) continue;
        if (pick && ne.scope === 'targeted' && !ne.selfTarget && !ne.targetId) ne.targetId = pick;
        updated.push(ne);
      }
      continue;
    }

    const fakeCard = {
      name: state.name,
      oracle_text: state.oracleText,
      type_line: perm.scryfallData?.type_line || [...state.supertypes, ...state.types].join(' ') + (state.subtypes.length ? ' — ' + state.subtypes.join(' ') : ''),
      colors: state.colors,
      cmc: state.manaValue,
    };
    // Known abilities are matched by ability text (not card name), so they match the modified/copied text.
    const savedTargetId = removedTargetIds.get(id);
    // The parser notes on the permanent which lines are conditional or characteristic-defining,
    // and the next evaluation takes its printed lines by those notes. Another card's text must
    // not leave them behind: Volrath's Shapeshifter lost its printed "{2}: Discard a card." for
    // good once Murasa Behemoth had been on top of the graveyard.
    const printedNotes = state.fullTextFromZone
      ? { _conditionalAbilityIndices: perm._conditionalAbilityIndices,
          _conditionalAbilityConditions: perm._conditionalAbilityConditions,
          _cdaAbilities: perm._cdaAbilities }
      : null;
    // A copy of a Saga reads its chapters as a Saga's, gated by its own lore counters.
    const newEffects = parseCardEffects(perm, fakeCard, { isSaga: (state.subtypes || []).includes('Saga') });
    if (printedNotes) Object.assign(perm, printedNotes);
    for (const ne of newEffects) {
      if (early(ne.layer)) continue;
      if (savedTargetId && ne.scope === 'targeted' && !ne.selfTarget && !ne.targetId) ne.targetId = savedTargetId;
      // Re-parsed effects already have the right sourceId: stops _effectiveSourceId remapping via textExchangedTo.
      ne._reparsedEffect = true;
      updated.push(ne);
    }
  }

  return updated;
}
