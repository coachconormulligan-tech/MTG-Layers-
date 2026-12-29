/* engine-layer.js — applyLayerGlobal, applyEffectGlobally, evaluatePermanent. */

// After Layer 4, re-stamp Equipped/Enchanted traits using computed subtypes.
// The pre-layer pass uses printedSubtypes; this catches runtime Aura↔Equipment gains.
function _reStampAttachmentTraits(workingEffects, allStates) {
  const seenPairs = new Set();
  for (const eff of workingEffects) {
    if (!eff.targetId || eff.selfTarget) continue;
    const key = `${eff.sourceId}:${eff.targetId}`;
    if (seenPairs.has(key)) continue;
    seenPairs.add(key);
    const sourceState = allStates.get(eff.sourceId);
    const targetState = allStates.get(eff.targetId);
    if (!sourceState || !targetState) continue;
    const computedSubs = sourceState.subtypes || [];
    if (computedSubs.includes('Equipment') && !targetState.traits.includes('Equipped')) targetState.traits.push('Equipped');
    if (computedSubs.includes('Aura') && !targetState.traits.includes('Enchanted')) targetState.traits.push('Enchanted');
  }
}

/* One layer's inspector logs for every traced permanent. A line about the board (a dependency,
   a loop, a skipped source) goes into every permanent's orderLog at the same place; an effect's
   own line and applicationLog entry say what it did to that permanent. */
function _makeLayerTrace(ids) {
  const tr = { ids, idSet: new Set(ids), logs: new Map(), apps: new Map(), boardLines: new Set(), lines: 0 };
  for (const id of ids) { tr.logs.set(id, []); tr.apps.set(id, []); }
  return tr;
}
function _traceBoardLine(tr, text) {
  for (const log of tr.logs.values()) log.push(text);
  tr.boardLines.add(text);
  tr.lines++;
}

function applyLayerGlobal(effects, allStates, allPermanents, tracedIds, appliedSourceIds, abilityGroupAffectedPerms, abilityGroupRejectedPerms) {
  const outer = _groupMemory;
  _groupMemory = { affected: abilityGroupAffectedPerms, rejected: abilityGroupRejectedPerms };
  try { return _applyLayer(effects, allStates, allPermanents, tracedIds, appliedSourceIds, abilityGroupAffectedPerms, abilityGroupRejectedPerms); }
  finally { _groupMemory = outer; }
}

function _applyLayer(effects, allStates, allPermanents, tracedIds, appliedSourceIds, abilityGroupAffectedPerms, abilityGroupRejectedPerms) {
  const realPerms = allPermanents.filter(p => !p.isManualEffect);
  const tr = _makeLayerTrace(tracedIds);
  const logReasons = {}; // maps log-entry text → human-readable reason string
  // What the "?" of a dependency or loop adds when it was not there before an effect of this layer was applied.
  const onlyNow = () => iteration > 1
    ? '\n\nDependencies are re-calculated after each ability is applied, so this one came up only now (CR 613.8c).' : '';
  let remaining = [...effects];
  let iteration = 0;
  // Each pass applies one effect (or all the rest, below), so the loop ends after at most
  // effects.length passes. A fixed cap silently dropped every effect past it: Mistform Sliver's
  // "{1}: becomes the creature type of your choice" fired 366 times stopped at the 36th type.
  const MAX_ITER = effects.length + 1;

  while (remaining.length > 0 && iteration < MAX_ITER) {
    iteration++;

    // Step 1: detect dependencies using CURRENT global state. appliedSourceIds (sources that
    // already applied in an earlier layer) lets the source-viability check distinguish a grant
    // that is locked in (CR 613.7a, no dependency) from one that genuinely dies when its source
    // loses abilities (creates a dependency).
    const deps = detectDependenciesGlobal(remaining, allStates, realPerms, appliedSourceIds);

    // Step 2: remove loops
    const { cleaned, loops } = removeLoopDependencies(deps);
    for (const loop of loops) {
      const loopNames = loop.map(i => `"${remaining[i] ? _effectDisplayName(remaining[i], allStates) : '?'}"`).join(', ');

      // Build one interaction sentence per loop edge to explain why the loop exists
      const loopEdges = deps.filter(d => loop.includes(d.dependent) && loop.includes(d.dependsOn));
      const interactionParts = [];
      for (const edge of loopEdges) {
        const effA = remaining[edge.dependent]; // A depends on B
        const effB = remaining[edge.dependsOn]; // B influences A
        if (effA && effB) {
          const reason = getDependencyReason(effA, effB, allStates, realPerms);
          interactionParts.push(reason.split('\n\n')[0]);
        }
      }
      const interactionDesc = interactionParts.length > 0 ? interactionParts.join(' ') + '\n\n' : '';

      const key = `Dependency loop: ${loopNames}: applied in timestamp order (CR 613.8).`;
      if (!tr.boardLines.has(key)) {
        _traceBoardLine(tr, key);
        logReasons[key] =
          `A dependency loop (circular dependency) was detected among these effects: ${loopNames}.\n\n` +
          interactionDesc +
          `Each effect's outcome depends on the other(s), so no order satisfies them all. CR 613.8b resolves this potential issue by having the effects apply in timestamp order.` +
          onlyNow();
      }
    }

    // Log dependencies discovered in this iteration (chains may span multiple iterations)
    for (const d of cleaned) {
      const depEff = remaining[d.dependent];
      const onEff  = remaining[d.dependsOn];
      const key = `Dependency: "${depEff ? _effectDisplayName(depEff, allStates) : '?'}" depends on "${onEff ? _effectDisplayName(onEff, allStates) : '?'}"`;
      if (!tr.boardLines.has(key)) {
        _traceBoardLine(tr, key);
        // The explanation for the '?' popup in the layer inspector
        if (depEff && onEff) logReasons[key] = getDependencyReason(depEff, onEff, allStates, realPerms) + onlyNow();
      }
    }

    // Step 3: characteristic-defining abilities first (CR 613.3), then timestamp order
    const indexed = remaining.map((e, i) => ({ effect: e, idx: i }));
    indexed.sort((a, b) => ((b.effect.isCDA ? 1 : 0) - (a.effect.isCDA ? 1 : 0)) || (a.effect.timestamp - b.effect.timestamp) ||
      ((a.effect._afterOwn ? 1 : 0) - (b.effect._afterOwn ? 1 : 0)));

    // Step 4: first effect with no unresolved dependencies
    const first = indexed.find(({ idx }) => !cleaned.some(d => d.dependent === idx));

    if (!first) {
      // Fallback: all have deps  —  apply in timestamp order
      _traceBoardLine(tr, 'Fallback: remaining effects applied in timestamp order.');
      const sorted = [...remaining].sort((a, b) => a.timestamp - b.timestamp || (a._afterOwn ? 1 : 0) - (b._afterOwn ? 1 : 0));
      for (const eff of sorted) {
        applyEffectGlobally(eff, allStates, realPerms, tr, appliedSourceIds, abilityGroupAffectedPerms, abilityGroupRejectedPerms);
      }
      break;
    }

    // Steps 5-6: remove the chosen effect from remaining and apply it to ALL matching permanents;
    // then loop, re-detecting deps with fresh global state.
    remaining.splice(remaining.indexOf(first.effect), 1);
    applyEffectGlobally(first.effect, allStates, realPerms, tr, appliedSourceIds, abilityGroupAffectedPerms, abilityGroupRejectedPerms);
  }

  if (remaining.length === 0 && tr.lines === 0) {
    _traceBoardLine(tr, 'No dependencies detected. Applied in timestamp order.');
  }

  return { logs: tr.logs, logReasons, applicationLogs: tr.apps };
}

/* Apply one effect to every matching permanent. Log what it did to each traced permanent. */
function applyEffectGlobally(effect, allStates, realPerms, tr, appliedSourceIds, abilityGroupAffectedPerms, abilityGroupRejectedPerms) {
  // Source-viability: if the source lost abilities (305.7 or REMOVE_ABILITIES), the effect is dead.
  // EXCEPTION (CR 613.7a): if this source already applied effects in an earlier layer, the whole ability
  // keeps applying (Bello makes an artifact a creature in layer 4, then loses abilities in layer 6: the
  // artifact still gets the abilities and P/T from Bello).
  if (!isSourceViable(effect, allStates)) {
    const alreadyAppliedEarlier = _abilityHasApplied(appliedSourceIds, effect);
    // CDA_PT is intrinsic: if the source lost ALL its abilities (305.7, or Humility / Darksteel Mutation)
    // the CDA no longer exists and cannot define P/T, whatever it applied in earlier layers.
    const srcState = allStates.get(effect.sourceId);
    const is305_7 = srcState && srcState.abilitiesRemovedBy305_7;
    const abilitiesGone = is305_7 || !!(srcState && srcState.allAbilitiesRemoved);
    const cdaBlocked = effect.type === EFFECT_TYPE.CDA_PT && abilitiesGone;
    if (!alreadyAppliedEarlier || cdaBlocked) {
      const displayName = _effectDisplayName(effect, allStates);
      const reasonText = is305_7 ? `Rule 305.7: "${displayName}" lost its abilities` : `"${displayName}" lost all abilities`;
      const effSrcIdSkip = _effectiveSourceId(effect, allStates);
      for (const appLog of tr.apps.values()) {
        appLog.push({
          source: allStates.get(effSrcIdSkip)?.name || effect.sourceName,
          sourceId: effSrcIdSkip, timestamp: effect.timestamp,
          reason: `${reasonText} \u2014 effect no longer exists.`,
          changes: [],
        });
      }
      _traceBoardLine(tr, `Skipped "${displayName}" \u2014 source lost abilities.`);
      return;
    }
  }

  let appliedAnywhere = false;
  const tracedChanges = new Map(); // traced permanent id → changes this effect made to it

  // Tracks which exchange_text effects have already swapped
  const applyContext = { exchangeApplied: new Set() };

  for (const perm of realPerms) {
    const state = allStates.get(perm.id);
    if (!state) continue;

    // CR 613: if an earlier layer of this ability rejected this permanent, the rest of it does not apply either.
    if (abilityGroupRejectedPerms && effect.abilityGroupId &&
        abilityGroupRejectedPerms.get(effect.abilityGroupId)?.has(perm.id)) continue;

    if (!effectAppliesToPerm(effect, state, perm, perm.id, allStates, abilityGroupAffectedPerms)) {
      // Record the rejection so subsequent layers of this ability also skip this permanent.
      if (abilityGroupRejectedPerms && effect.abilityGroupId) {
        const alreadyAffected = abilityGroupAffectedPerms?.get(effect.abilityGroupId)?.has(perm.id);
        if (!alreadyAffected) {
          if (!abilityGroupRejectedPerms.has(effect.abilityGroupId)) {
            abilityGroupRejectedPerms.set(effect.abilityGroupId, new Set());
          }
          abilityGroupRejectedPerms.get(effect.abilityGroupId).add(perm.id);
        }
      }
      continue;
    }

    // Effects whose handler reads other permanents (text exchange, control swaps, "you control enchanted",
    // GAIN_ACTIVATED_FROM_OTHERS, CDA / for-each / dynamic counts, copy of a copy (CR 707.2), traits naming
    // players, "can't have" naming its source, equipment tracking of runtime-gained Equipment) get allStates attached.
    const p = effect.params;
    if ((effect.type === EFFECT_TYPE.TEXT_CHANGE && (p.changeType === 'exchange_text' || p.changeType === 'volrath_text')) ||
        (effect.type === EFFECT_TYPE.CONTROL && (p.exchangeControl || p.useSourceController || p.mutualSwap ||
          p.swapAmongTargets || p.trade || p.rotate || p.randomController)) ||
        effect.type === EFFECT_TYPE.GAIN_ACTIVATED_FROM_OTHERS ||
        effect.type === EFFECT_TYPE.CDA_PT ||
        (effect.type === EFFECT_TYPE.REMOVE_TYPE && p.devotionCondition) ||
        (effect.type === EFFECT_TYPE.SET_PT && p.useCountOf !== undefined) ||
        (effect.type === EFFECT_TYPE.COPY && p._copyTargetPermId) ||
        (effect.type === EFFECT_TYPE.MODIFY_PT && (p.forEachDesc !== undefined || effect._applyCount)) ||
        (effect.type === EFFECT_TYPE.ADD_ABILITY && (p.xSource || p.xCount || p.zoneKeyword || p.traitOnly || p.variantsFromExile || /^protection from each\b/i.test(p.ability || ''))) ||
        (effect.type === EFFECT_TYPE.REMOVE_ABILITIES && p.cantHave) ||
        effect._isEquipTargetEff) {
      effect._allStates = allStates;
    }
    // A user-supplied CDA / for-each value lives on the permanent's stored data.
    if (effect.type === EFFECT_TYPE.CDA_PT || (effect.type === EFFECT_TYPE.MODIFY_PT && p.forEachDesc !== undefined)) {
      // A count entered by hand is kept on the row it was typed on: the effect's source.
      if (effect.type === EFFECT_TYPE.MODIFY_PT && p.byHandCount) {
        const holder = Battlefield.getPermById(effect.sourceId);
        effect._byHandCount = (holder && holder.cdaUserValue) || 0;
      }
      const permObj = realPerms.find(rp => rp.id === perm.id);
      if (permObj && permObj.cdaUserValue !== undefined) state.cdaUserValue = permObj.cdaUserValue;
    }

    const changes = applyEffect(state, effect, applyContext);
    appliedAnywhere = true;

    // If a non-exchange CONTROL effect changed this permanent's controller, propagate
    // the new controller to all other cards in its mutate stack — the whole stack
    // represents one permanent and must be controlled by the same player.
    if (effect.type === EFFECT_TYPE.CONTROL && !effect.params.exchangeControl) {
      const permStack = Battlefield.getStack(perm.id);
      if (permStack && permStack.length > 1) {
        const newController = state.controller;
        for (const stackMemberId of permStack) {
          if (stackMemberId === perm.id) continue;
          const memberState = allStates.get(stackMemberId);
          if (memberState && memberState.controller !== newController) {
            memberState.controller = newController;
          }
        }
      }
    }

    // Track that this source has applied effects (cross-layer ability persistence). A COPY effect (Layer 1)
    // is excluded: it sets the copiable values, it is NOT a continuous effect that "locks in" under CR
    // 613.7a (a Clone of Lord of Atlantis, Frogified, must stop granting "+1/+1 and islandwalk"). A copy of a
    // multi-layer ability still gets the exemption via that ability's own earlier-layer (non-COPY) effects.
    // (Per ability, not per permanent: _tellLines. A counter or a sticker's name is none of its abilities.)
    if (appliedSourceIds && effect.sourceId && effect.type !== EFFECT_TYPE.COPY && !effect._isCounterEffect && !(effect._isStickerEffect && !effect._stickerStatic)) {
      if (!appliedSourceIds.has(effect.sourceId)) appliedSourceIds.set(effect.sourceId, new Set());
      appliedSourceIds.get(effect.sourceId).add(effect._line);
    }

    // CR 613: track which permanents this ability group has affected; later effects in the group bypass appliesTo for them.
    if (abilityGroupAffectedPerms && effect.abilityGroupId) {
      if (!abilityGroupAffectedPerms.has(effect.abilityGroupId)) {
        abilityGroupAffectedPerms.set(effect.abilityGroupId, new Set());
      }
      abilityGroupAffectedPerms.get(effect.abilityGroupId).add(perm.id);
    }

    if (tr.idSet.has(perm.id)) tracedChanges.set(perm.id, changes);
  }

  // Resolve the effective source: accounts for text exchange (Exchange of Words) and
  // mutation (top card's name). After an exchange, the ability now lives on the other permanent.
  const effSrcId = _effectiveSourceId(effect, allStates);
  const computedSourceName = allStates.get(effSrcId)?.name || effect.sourceName;

  const displayName = _effectDisplayName(effect, allStates);
  tr.lines++;
  for (const id of tr.ids) {
    const changes = tracedChanges.get(id);
    const log = tr.logs.get(id), applicationLog = tr.apps.get(id);
    const entry = (reason, extra) => applicationLog.push({
      source: computedSourceName, sourceId: effSrcId, timestamp: effect.timestamp, isCDA: _isCdaEffect(effect),
      effect, reason, ...extra,
    });
    const applied = `Applied "${displayName}" (ts:${effect.timestamp})`;
    if (changes && changes.length > 0) {
      entry(effect.desc || `Effect from "${displayName}"`, { changes });
      log.push(applied);
    } else if (changes) {
      // Applies but produces no state change (a CONTROL effect on a permanent already controlled by the
      // right player): still shown so the Layer 2 effect is visible without a delta.
      entry(effect.desc || `Effect from "${displayName}"`, { changes: [], appliedToInspected: true });
      log.push(applied);
    } else if (appliedAnywhere) {
      entry(effect.desc || displayName, { changes: [] });
      log.push(`${applied} — affected other permanents.`);
    } else {
      // In this layer but matched no permanents: still recorded so "show all" mode can display it.
      entry(effect.desc || displayName, { changes: [], nobody: true });
      log.push(`${applied} — no matching permanents.`);
    }
  }
}
/* [END: DEPENDENCY] */

/* The board a spell or fired ability resolved against, for a group it fixes as it resolves ("each
   creature you control with power less than or equal to that land's power" — Earthshape; CR
   611.2c): the permanents and effects that come before it in the timeline, each permanent with
   the counters it had when the spell was added (its snapshot: counters a spell places are put on
   by hand beforehand), and the spell's own effects before this one (earthbend's 0/0 creature).
   Run through every layer, so an anthem already on the board reaches the land the spell has just
   made a creature, and a pump cast later does not. Map of final states, kept for one board
   version; null when the source is not on the board. */
const _resolutionBoardCache = new Map();
function _resolutionBoard(effect, allPermanents, allEffects) {
  const src = Battlefield.getPermById(effect.sourceId);
  if (!src) return null;
  const key = `${effect.sourceId}|${effect._oraclePos}`;
  const hit = _resolutionBoardCache.get(key);
  if (hit && hit.version === Battlefield._cacheVersion) return hit.states;
  const snaps = _resolutionStates(effect);
  const perms = [];
  for (const p of allPermanents) {
    if (p.id !== src.id && !_cameBefore(p, src)) continue;
    const snap = !p.isManualEffect && snaps && snaps.get(p.id);
    perms.push(snap ? { ...p, counters: { ...(snap.counters || {}) } } : p);
  }
  const keptIds = new Set(perms.map(p => p.id));
  const effects = [];
  for (const e of allEffects) {
    if (e._isCounterEffect) continue;
    if (e.sourceId === src.id) {
      if (e._judgedOnSnapshot) continue;
      if (e._oraclePos !== undefined && effect._oraclePos !== undefined && e._oraclePos >= effect._oraclePos) continue;
    } else if (Battlefield.getPermById(e.sourceId) && !keptIds.has(e.sourceId)) continue;
    effects.push(e);
  }
  for (const p of perms) if (!p.isManualEffect) effects.push(...Battlefield._counterEffectsFor(p));
  const anchor = perms.find(p => !p.isManualEffect);
  const r = anchor ? evaluatePermanent(anchor, perms, effects, anchor.id) : null;
  const states = (r && r.finalStates) || null;
  _resolutionBoardCache.set(key, { version: Battlefield._cacheVersion, states });
  return states;
}

/* [KEY: EVALUATE]  —  Full GLOBAL evaluation pipeline.
   Builds states for ALL permanents, then applies effects layer-by-layer
   across the entire battlefield. Returns result for the inspected permanent. */
function evaluatePermanent(permanent, allPermanents, allEffects, inspectedId) {
  return _evaluateBoard(allPermanents, allEffects, [inspectedId], permanent).get(inspectedId);
}

/* One pipeline run that records the inspector trace of every real permanent:
   Map<permId, result>, each result shaped as evaluatePermanent's. The traces only read the
   board, so each is the one a run inspecting that permanent alone would give. */
function evaluateAllPermanents(allPermanents, allEffects) {
  const ids = allPermanents.filter(p => !p.isManualEffect).map(p => p.id);
  return _evaluateBoard(allPermanents, allEffects, ids, null);
}

/* Which players can't get which counters ("Players can't get counters": Solemnity), from the _playerRule
   markers of the parser, on the finished board (CR 613.11): [{ playerId, kind, by }], kind 'all' for
   every kind. "Target opponent" is nobody until one is picked. "You have hexproof" is kept the same way: [{ playerId, keyword, by, timestamp, sourceId }]. */
function _playerCounterRules(effects, allStates) {
  const out = [];
  for (const e of effects) {
    if (!e._playerRule || !isSourceViable(e, allStates)) continue;
    if (e.asLongAsCondition && !e.asLongAsCondition(allStates.get(e.sourceId) || {}, _permanentStates(allStates))) continue;
    const you = getEffectControllerId(e, allStates);
    const src = Battlefield.getPermById(e.sourceId) || {};
    const holds = {
      'players': () => true,
      'you': (id) => id === you,
      'your opponents': (id) => id !== you,
      'each opponent': (id) => id !== you,
      'target opponent': (id) => id === src._targetOpponentPlayerId,
      'target player': (id) => id === src._targetPlayerId,
    }[e._playerRule];
    const by = _effectCardName(e, allStates);
    for (const pl of Battlefield.players.filter(p => holds(p.id))) {
      for (const kind of e.params.cantHaveCounters || []) out.push({ playerId: pl.id, kind, by });
      if (e.params.playerKeyword) out.push({ playerId: pl.id, keyword: e.params.ability, by, timestamp: e.timestamp, sourceId: e.sourceId });
    }
  }
  return out;
}

/* After layer 2, who controls each permanent is written on the permanent itself, for the lists and the UI. */
function _writeControllersBack(allStates) {
  for (const [pid, st] of allStates) {
    const perm = Battlefield.getPermById(pid);
    if (perm && perm.controller !== st.controller) perm.controller = st.controller;
  }
}

/* The effects that apply, each a copy of its own: not those of a mode switched off, and those of a repeatable mode as often as it was picked. */
function _switchedOnEffects(effects, allPermanents) {
  const on = [];
  for (const e of effects) {
    if (e.disabled) continue;
    if (e.modalModeIndex !== undefined) {
      const srcPerm = allPermanents.find(p => p.id === e.sourceId);
      if (srcPerm && srcPerm.modalRepeatable && srcPerm.modalModeCounts) {
        const count = srcPerm.modalModeCounts[e.modalModeIndex] ?? 0;
        for (let i = 0; i < count; i++) on.push({ ...e });
        continue;
      }
    }
    on.push({ ...e });
  }
  return on;
}

function _evaluateBoard(allPermanents, allEffects, tracedIds, permanent) {
  // PHASING (CR 702.26b): a phased-out permanent is treated as though it doesn't exist. It gets no
  // state (so no effect reaches it, nothing counts it and no condition sees it) and its own
  // effects are left out (its abilities, its Aura's or Equipment's grants, its counters). An
  // ability it fired is an object of its own (CR 113.7a) and stays. Its trace is its printed
  // state, flagged phasedOut; Auras and Equipment on it phased out with it (setPhasedOut).
  let phasedTraced = [];
  if (allPermanents.some(p => p.phasedOut)) {
    const gone = new Set(allPermanents.filter(p => p.phasedOut).map(p => p.id));
    phasedTraced = allPermanents.filter(p => gone.has(p.id) && tracedIds.includes(p.id));
    allPermanents = allPermanents.filter(p => !gone.has(p.id));
    // (What a Saga's chapter did goes on while the Saga is phased out: the ability had resolved.)
    allEffects = allEffects.filter(e => !gone.has(e.sourceId) || e._chapterRec);
    tracedIds = tracedIds.filter(id => !gone.has(id));
  }

  // Build mutable states for ALL real permanents
  const allStates = new Map();
  for (const p of allPermanents) {
    if (p.isManualEffect) continue;
    const st = createBaseState(p);
    if (p.isSpell) st.isSpell = true;
    allStates.set(p.id, st);
  }

  const results = new Map();
  for (const id of tracedIds) {
    results.set(id, {
      base: allStates.has(id) ? snapshotState(allStates.get(id)) : createBaseState(permanent),
      layers: [],
    });
  }

  // Working copy of effects (replaced after Layer 3 text changes): shallow-copied so mutations (bestow
  // redirect, text-change) don't affect the originals; disabled modal effects (toggled off) are dropped and
  // a repeatable modal mode is duplicated per its mode count.
  let workingEffects = _switchedOnEffects(allEffects, allPermanents);
  // Stickers (CR 123): effects of the permanent they are on, built here (engine-stickers.js).
  for (const p of allPermanents) {
    if (p.stickers && p.stickers.length && !p.isManualEffect) workingEffects.push(...stickerEffectsFor(p));
    if (p.enteredWith && !p.isManualEffect) workingEffects.push(..._entryChoiceEffects(p));
  }
  // A group a spell fixes as it resolves is judged on the board it resolved against (computed
  // here, before this pass starts, as it runs a pass of its own).
  for (const e of workingEffects) {
    if (e._judgedOnSnapshot) e._resolutionBoard = _resolutionBoard(e, allPermanents, allEffects);
  }

  // Set "Equipped" / "Enchanted" traits on targeted permanents based on source type
  const permById = new Map();
  for (const p of allPermanents) { if (!p.isManualEffect) permById.set(p.id, p); }
  _placeGranted(workingEffects, permById);

  // BESTOW (CR 702.103): a bestow card's effects were parsed as creature effects (selfTarget: true, no
  // targetId); when bestowed they apply to the enchanted creature, like an Aura's.
  if (Battlefield.bestowTargets && Battlefield.bestowTargets.size) {
    for (const [bestowPermId, targetPermId] of Battlefield.bestowTargets) {
      if (!permById.get(targetPermId)) continue;
      const targetState = allStates.get(targetPermId);
      if (!targetState) continue;
      // Add "Enchanted" trait to the bestow target
      if (!targetState.traits.includes('Enchanted')) targetState.traits.push('Enchanted');
      // Counter effects are NOT redirected: a bestowed card's +1/+1 counters stay on the card itself (no P/T as an Aura).
      for (const eff of workingEffects) {
        if (eff.sourceId !== bestowPermId) continue;
        if (eff._isCounterEffect) continue; // counters stay on the bestow card
        if (eff._isStickerEffect) continue; // and so do its stickers (CR 123.1)
        if (eff.selfTarget || (!eff.targetId && eff.scope === 'targeted')) {
          eff.selfTarget = false;
          eff.targetId = targetPermId;
        }
      }
    }
  }

  // MUTATE (CR 702.140): a mutate stack is one permanent, its top card.
  _redirectToStackTops(workingEffects);

  // RECONFIGURE (CR 702.151): a permanent with reconfigure attached to a creature (a targeted effect with a
  // targetId set) stops being a creature: inject a self-targeting REMOVE_TYPE effect for Creature.
  const reconfigureSourceIds = new Set();
  for (const eff of workingEffects) {
    if (!eff.targetId || eff.selfTarget) continue;
    if (reconfigureSourceIds.has(eff.sourceId)) continue;
    const sourcePerm = permById.get(eff.sourceId);
    if (!sourcePerm) continue;
    if (!(sourcePerm.printedSubtypes || []).includes('Equipment')) continue;
    if (!(sourcePerm.oracleText || '').toLowerCase().includes('reconfigure')) continue;
    reconfigureSourceIds.add(eff.sourceId);
    workingEffects.push({
      id: `${eff.sourceId}_reconfigure_remove_creature`,
      sourceId: eff.sourceId,
      sourceName: sourcePerm.name,
      type: EFFECT_TYPE.REMOVE_TYPE,
      layer: '4',
      params: { types: ['Creature'] },
      scope: 'targeted',
      selfTarget: true,
      timestamp: sourcePerm.timestamp,
      desc: 'Attached by its reconfigure ability: it is no creature (rule 702.151b)',
      _isReconfigureEffect: true,
      _outlivesText: true,
    });
  }
  // A bestowed card is an Aura and no creature (CR 702.103b): an effect of its own in layer 4, on which those that look for creatures depend.
  for (const [bestowPermId, targetPermId] of Battlefield.bestowTargets || []) {
    const perm = permById.get(bestowPermId), target = permById.get(targetPermId);
    if (!perm || !target || !allStates.get(bestowPermId)) continue;
    workingEffects.push({
      id: `${bestowPermId}_bestowed`,
      sourceId: bestowPermId,
      sourceName: perm.name,
      type: EFFECT_TYPE.REMOVE_TYPE,
      layer: '4',
      params: { types: ['Creature'], becomesAura: true },
      scope: 'targeted',
      selfTarget: true,
      timestamp: perm.timestamp,
      desc: `Bestowed on ${target.name}: it is an Aura enchantment with enchant creature, and no creature (rule 702.103b)`,
      _isBestowEffect: true,
      _outlivesText: true,
    });
  }

  for (const eff of workingEffects) {
    if (!eff.targetId || eff.selfTarget) continue;
    const sourcePerm = permById.get(eff.sourceId);
    if (!sourcePerm) continue;
    const targetState = allStates.get(eff.targetId);
    if (!targetState) continue;
    const srcSubs = sourcePerm.printedSubtypes || [];
    if (srcSubs.includes('Equipment') && !targetState.traits.includes('Equipped')) {
      targetState.traits.push('Equipped');
    }
    if (srcSubs.includes('Aura') && !targetState.traits.includes('Enchanted')) {
      targetState.traits.push('Enchanted');
    }
    // A Fortification's land is fortified, not equipped ("Fortified land has indestructible" -
    // Darksteel Garrison).
    if (srcSubs.includes('Fortification') && !targetState.traits.includes('Fortified')) {
      targetState.traits.push('Fortified');
    }
    // Equip-tracking effects (_isEquipTargetEff) come from an activated equip / reconfigure / fortify; the
    // source may have gained Equipment via a Layer 4 effect (Armed with Proof making Clues Equipment), so
    // printedSubtypes alone is not enough.
    if (eff._isEquipTargetEff && !srcSubs.includes('Fortification') && !targetState.traits.includes('Equipped')) {
      targetState.traits.push('Equipped');
    }
  }
  // Also update result.base if the inspected perm is targeted
  for (const [id, result] of results) {
    const inspectedBase = allStates.get(id);
    if (inspectedBase) {
      result.base.traits = [...inspectedBase.traits];
    }
  }

  // Source IDs that applied effects in earlier layers: all effects from that ability keep applying even if
  // the source loses its abilities in a later layer.
  const appliedSourceIds = new Map();

  // CR 613: Track which permanents each ability group has affected or rejected.
  // Once any part of a continuous effect applies to a permanent, all other parts also apply.
  // Once any part fails to apply to a permanent, later parts also do not apply.
  const abilityGroupAffectedPerms = new Map(); // abilityGroupId → Set<permId>
  const abilityGroupRejectedPerms = new Map(); // abilityGroupId → Set<permId> rejected in earlier layers

  // Rules kept as traits whose subject compares with the source's power or toughness ("Creatures
  // with power less than this creature's power can't block it" — Wandering Wolf; Baeloth
  // Barrityl's goad) are not characteristics: they are judged on P/T as layer 7 leaves it, and
  // shown with layer 6 (_judgedAfterPT, set by _sourceComparedSubject's callers in the parser).
  let afterPTEffects = [], layer6Results = null;
  // "Can't have counters put on it" and "can't become untapped" change the rules, not a characteristic, so they apply after every other
  // continuous effect (CR 613.11): shown with layer 6, but a source that lost its abilities there gives
  // nothing, whatever the timestamps and whatever else that source did (Melira's infect ability).
  let gameRuleEffects = [];
  const closeLayer = (layerResults) => {
    for (const [id, layerResult] of layerResults) {
      layerResult.stateAfter = snapshotState(allStates.get(id));
      results.get(id).layers.push(layerResult);
    }
  };

  for (const layerDef of LAYERS) {
    const layerResults = new Map(); // traced permanent id → its trace of this layer
    for (const id of tracedIds) {
      layerResults.set(id, {
        id: layerDef.id,
        name: layerDef.name,
        cr: layerDef.cr,
        active: layerDef.active,
        effects: [],
        orderLog: [],
        orderLogReasons: {},
        applicationLog: [],
        stateBefore: snapshotState(allStates.get(id)),
        stateAfter: null,
      });
    }

    if (!layerDef.active) {
      for (const layerResult of layerResults.values()) layerResult.orderLog.push('(Layer not yet active in MVP)');
      closeLayer(layerResults);
      continue;
    }

    // ALL effects in this layer, not pre-filtered by applicability. Aura attachment trackers only record
    // what an Aura is attached to (read above), so they never appear in a layer.
    let layerEffects = workingEffects.filter(e => e.layer === layerDef.id && !e._isAttachTracker && !e._playerRule);
    if (layerDef.id === '6') {
      layer6Results = layerResults;
      const isGameRule = (e) => !!(e.params && (e.params.cantHaveCounters || e.params.cantUntap || e.params.cantTurn || e.params.cantBeAttached || e.params.targetableDespite));
      gameRuleEffects = layerEffects.filter(isGameRule);
      afterPTEffects = layerEffects.filter(e => e._judgedAfterPT && !isGameRule(e));
      layerEffects = layerEffects.filter(e => !e._judgedAfterPT && !isGameRule(e));
    }

    // At the start of Layer 4, sync hasChangeling from the current abilities (isAllCreatureTypes comes
    // from the Changeling ADD_TYPE effect parseCardEffects generates).
    if (layerDef.id === '4') {
      for (const [pid, st] of allStates) {
        st.hasChangeling = st.abilities.some(a => /\bchangeling\b/i.test(a));
      }
    }
    // A creature with no power or toughness (a planeswalker Luxior, Giada's Gift makes a creature,
    // CR 208.3: a noncreature card's P/T is not a characteristic it has) is 0/0 until a layer 7
    // effect says otherwise (Luxior's rulings). Effects that make one a creature and set its P/T
    // ("becomes a 4/4 Dragon creature") do so in layer 7b, over this.
    if (layerDef.id === '7a') {
      for (const st of allStates.values()) {
        if (!(st.types || []).includes('Creature')) continue;
        if (st.power == null) st.power = 0;
        if (st.toughness == null) st.toughness = 0;
      }
    }
    // Base power and toughness are what layers 7a and 7b leave ("with base power and toughness
    // 1/1" — Bess, Soul Nourisher); later sublayers modify P/T without changing them.
    if (layerDef.id === '7c') {
      layerEffects.push(..._gainedEquipTrackers(workingEffects, allPermanents, allStates));
      for (const st of allStates.values()) {
        st.basePower = st.power;
        st.baseToughness = st.toughness;
      }
    }

    if (layerEffects.length === 0) {
      // For Layer 1, still apply mutate even if no COPY effects exist
      if (layerDef.id === '1') {
        workingEffects = _settleCopies(allStates, workingEffects);
        _applyMutateLayer1(Battlefield, allStates, layerResults);
      }
      if (layerDef.id === '4') _reStampAttachmentTraits(workingEffects, allStates);
      for (const layerResult of layerResults.values()) {
        if (!layerResult.applicationLog.length) {
          layerResult.orderLog.push('No effects exist in this layer.');
        }
      }
      // (No control effect any more: a permanent someone had taken is its own controller's again.)
      if (layerDef.id === '2') _writeControllersBack(allStates);
      if (layerDef.id === '3') workingEffects = _reParseAfterTextChange(allStates, allPermanents, workingEffects, allEffects);
      closeLayer(layerResults);
      continue;
    }

    // Apply with full CR 613.8 global dependency resolution
    const { logs, logReasons, applicationLogs } = applyLayerGlobal(
      layerEffects, allStates, allPermanents, tracedIds, appliedSourceIds, abilityGroupAffectedPerms, abilityGroupRejectedPerms
    );
    for (const [id, layerResult] of layerResults) {
      layerResult.orderLog = logs.get(id);
      layerResult.orderLogReasons = logReasons;
      layerResult.applicationLog = applicationLogs.get(id);
    }

    // MUTATE (CR 702.140): Applied at end of Layer 1, after COPY effects.
    if (layerDef.id === '1') {
      workingEffects = _settleCopies(allStates, workingEffects);
      _applyMutateLayer1(Battlefield, allStates, layerResults);
    }

    if (layerDef.id === '4') _reStampAttachmentTraits(workingEffects, allStates);

    if (layerDef.id === '2') _writeControllersBack(allStates);

    // After Layer 3 (Text), re-parse effects from permanents whose text was modified (changed text, changed effects). Before the layer's
    // "after" state is taken: the lines of that text under a condition are none of its abilities there either.
    if (layerDef.id === '3') {
      workingEffects = _reParseAfterTextChange(allStates, allPermanents, workingEffects, allEffects);
    }

    closeLayer(layerResults);
  }

  for (const [lateEffects, applied] of [[afterPTEffects, appliedSourceIds], [gameRuleEffects, new Map()]]) {
    if (!lateEffects.length || !layer6Results) continue;
    const { logs, logReasons, applicationLogs } = applyLayerGlobal(
      lateEffects, allStates, allPermanents, tracedIds, applied, abilityGroupAffectedPerms, abilityGroupRejectedPerms
    );
    for (const [id, layer6Result] of layer6Results) {
      if (!layer6Result.applicationLog.length) layer6Result.orderLog = [];
      layer6Result.orderLog.push(...logs.get(id));
      Object.assign(layer6Result.orderLogReasons, logReasons);
      layer6Result.applicationLog.push(...applicationLogs.get(id));
      // The traits now stand from layer 6 on in the inspector's before/after states.
      const { traits = [], cantHaveCounters = null, cantUntap = null, cantTurn = null, cantBeAttached = null, targetableDespite = null, cantBeTargeted = null, traitBy = null } = allStates.get(id) || {};
      let from6 = false;
      for (const L of results.get(id).layers) {
        if (from6 && L.stateBefore) Object.assign(L.stateBefore, { traits: traits.slice(), cantHaveCounters, cantUntap, cantTurn, cantBeAttached, targetableDespite, cantBeTargeted, traitBy });
        if (L === layer6Result) from6 = true;
        if (from6 && L.stateAfter) Object.assign(L.stateAfter, { traits: traits.slice(), cantHaveCounters, cantUntap, cantTurn, cantBeAttached, targetableDespite, cantBeTargeted, traitBy });
      }
    }
  }

  for (const [id, result] of results) {
    result.final = snapshotState(allStates.get(id));

    // Evaluate which conditional abilities have their conditions met
    // so the UI can show them as active/inactive
    // (each state by its own lines: a copy's base state has the permanent's own, the later ones the copied card's).
    const metBy = new Map();
    for (const st of [result.base, result.final, ...result.layers.map(l => l.stateAfter)]) {
      const conditions = st && st.conditionalAbilityConditions;
      if (!conditions || !conditions.size) continue;
      if (!metBy.has(conditions)) {
        const metSet = new Set();
        for (const [idx, condFn] of conditions) {
          try {
            if (condFn(allStates.get(id), _permanentStates(allStates))) metSet.add(idx);
          } catch(e) { /* condition eval failed, leave as unmet */ }
        }
        metBy.set(conditions, metSet);
      }
      st.conditionalAbilitiesMet = metBy.get(conditions);
    }
  }

  // Snapshot every permanent's final state so callers can avoid re-running the pipeline.
  const finalStates = new Map();
  for (const [pid, st] of allStates) {
    finalStates.set(pid, snapshotState(st));
  }
  for (const p of phasedTraced) {
    const snap = snapshotState(createBaseState(p));
    snap.phasedOut = true;
    snap.controller = p.controller || snap.controller;   // (Phasing changes no control, CR 702.26d: a stolen one stays with its thief.)
    finalStates.set(p.id, snap);
    results.set(p.id, { base: snap, layers: [], final: snap, phasedOut: true });
  }
  const playerCounterRules = _playerCounterRules(workingEffects, allStates);
  // The Saga chapters that phase a group out, copied ones too, of Sagas that still have them (Battlefield._applyChapterPhase).
  const chapterPhases = workingEffects.filter(e => e._phaseWho && e._phaseChapters && !e.disabled && isSourceViable(e, allStates));
  for (const result of results.values()) Object.assign(result, { finalStates, playerCounterRules, chapterPhases });

  return results;
}

/* Run the layer engine on a single card sitting in a non-battlefield zone (graveyard / exile /
   command zone). The throwaway permanent is flagged isZoneCard so effectAppliesToPerm only feeds
   it effects that function outside the battlefield, and its OWN appliesToNonBattlefieldZones
   statics (e.g. Grist, the Hunger Tide's "1/1 Insect creature while not on the battlefield") are
   parsed and injected — they aren't in Battlefield.effects because the card isn't on the board.
   So are its characteristic-defining abilities, which function in every zone (CR 604.3): Regal
   Bunnicorn in a graveyard counts the nonland permanents its owner controls, not itself (a zone
   card is no permanent, _isPermanent). "You" is the card's owner (ownerId; the active player when
   not given), as a card outside the battlefield has no controller (CR 108.4a).
   This is the single source of truth shared by ui-zones' Details popup and by other-card checks
   that must read a zone card's COMPUTED characteristics (Volrath's Shapeshifter). */
let _zoneEvalDepth = 0;          // re-entrancy guard (see _isCreatureCardInZone)
const _zoneStateMemo = new Map(); // keyed by cacheVersion|name|zone within a single eval pass
function computeZoneCardState(card, zone, ownerId) {
  const z = zone || 'graveyard';
  const cv = Battlefield._cacheVersion || 0;
  // (The switch is in the key: clear() restarts _cacheVersion, so an undo of it repeats a key.)
  const key = cv + '|' + _zoneEvalDepth + '|' + (card && card.name) + '|' + z + '|' + (ownerId || '') + '|' + (TypeCatalog._silverOn() ? 's' : '') +
    ((card && card.stickers && card.stickers.length) ? '|' + JSON.stringify(card.stickers) : '');
  if (_zoneStateMemo.has(key)) return _zoneStateMemo.get(key);
  _zoneEvalDepth++;
  // (Asked in the middle of the board's own evaluation, whose notes these are.)
  const notes = [_realPermsByIdCache, _groupMemory, _attacksAsResolved];
  let result = null;
  try {
    const perm = createPermanent(card, 0);
    perm.isZoneCard = true;
    perm.zone = z;
    perm.isManualEffect = false;
    if (ownerId) perm.owner = perm.controller = ownerId;
    // (A Room has both halves there, whatever doors: CR 709.4.)
    if (perm.isRoom && perm.roomFaces) perm.printedAbilities = extractAbilities(_stripReminderText(perm.roomFaces.map(f => f.oracle_text).join('\n')));
    // Its stickers (CR 123.5): _evaluateBoard makes their effects, as for a permanent.
    if (card && card.stickers && card.stickers.length) perm.stickers = card.stickers;
    let selfEffects = [];
    try {
      selfEffects = (parseCardEffects(perm, card) || [])
        .filter(e => !e.zoneCards && e.appliesToNonBattlefieldZones || (_isCdaEffect(e) && e.selfTarget && e.sourceId === perm.id))
        .map(e => e.appliesToNonBattlefieldZones ? e : Object.assign({}, e, { appliesToNonBattlefieldZones: true, zoneCardsOnly: true, inZone: z }));
    } catch (e) { selfEffects = []; }
    const realPerms = Battlefield.permanents ? Battlefield.permanents.filter(p => !p.isManualEffect) : [];
    const allEffects = Battlefield.effects ? Battlefield.effects : [];
    result = evaluatePermanent(perm, [...realPerms, perm], [...allEffects, ..._zoneTwins(allEffects), ...selfEffects], perm.id);
  } finally {
    _zoneEvalDepth--;
    [_realPermsByIdCache, _groupMemory, _attacksAsResolved] = notes;
  }
  if (_zoneStateMemo.size > 400) _zoneStateMemo.clear();
  _zoneStateMemo.set(key, result);
  return result;
}

/* Does a card count as a creature card while in the given zone? Uses its computed zone state so
   cards that become creatures only outside the battlefield (Grist) are recognized. Short-circuits
   on the printed type line for the overwhelmingly common case, and bails to the printed answer
   when already inside a zone evaluation (prevents infinite recursion via Volrath's graveyard
   lookup re-evaluating the same graveyard card). */
function _isCreatureCardInZone(card, zone) {
  const printed = parseTypeLine((card && card.type_line) || '');
  if (printed.types.includes('Creature')) return true;
  if (_zoneEvalDepth > 0) return false;
  const zr = computeZoneCardState(card, zone || 'graveyard');
  return !!(zr && zr.final && zr.final.types.includes('Creature'));
}

/* The haste of a creature that entered with it under a riot, or was cast for a blitz cost, that another permanent gave
   (Battlefield.entryChoicesOf). */
function _entryChoiceEffects(perm) {
  const grant = (key, i, ability) => ({ id: `${perm.id}_entered_${key}_${i}`, layer: '6', type: EFFECT_TYPE.ADD_ABILITY, params: { ability }, timestamp: perm.timestamp,
    scope: 'targeted', selfTarget: true, appliesTo: null, sourceId: perm.id, sourceName: perm.name, ownerId: perm.owner || 'player_0',
    desc: `${capitalizeFirst(key)} gives it "${ability}"`, _isStickerEffect: true });
  const { riot, blitz, unearth } = perm.enteredWith;
  return [...(riot ? [grant('riot', 0, 'Haste')] : []), ...(unearth ? [grant('unearth', 0, 'Haste')] : []), ...(blitz ? [grant('blitz', 0, 'Haste'), grant('blitz', 1, 'When this creature dies, draw a card.')] : [])];
}
