/* engine-deps.js — CR 613.8 dependency detection, loop resolution, scope checks. */

/* id→perm Map set by detectDependenciesGlobal for the duration of one pass, so the N² pair loop
   avoids a linear realPerms.find() per lookup (_findRealPerm). Reset to null when the pass ends. */
let _realPermsByIdCache = null;
function _findRealPerm(realPerms, id) {
  if (_realPermsByIdCache) return _realPermsByIdCache.get(id);
  return realPerms.find(p => p.id === id);
}

/* [KEY: DEPENDENCY]
   CR 613.8  —  Global dependency detection and resolution.

   An effect A DEPENDS ON effect B if:
   (a) They apply in the same layer/sublayer, AND
   (b) Applying B would change whether A applies, what A applies to,
       or what A does to what it applies to  —  across ANY permanent, AND
   (c) Neither is a CDA, or both are CDAs.

   The engine evaluates GLOBALLY: it applies each chosen effect to
   ALL matching permanents, then re-detects dependencies with
   the updated global state.
*/

function _massCopyCastStates(effect) {
  const src = Battlefield.getPermById(effect.sourceId);
  return (src && src._castStates && src._castStates.size) ? src._castStates : null;
}

/* Is the group of a spell's or fired ability's effect read off the board as it is now, and not off the one it resolved on? What changes no
   characteristic and no controller is a rule of the game, and reaches what comes later too (CR 611.2c): "Creatures without flying can't block this
   turn" (Falter; _liveRule, cards-parser.js). So do the creatures of a delayed trigger (_liveGroup). */
const _groupIsLive = (effect) => !!(effect._liveRule || (effect.appliesTo && effect.appliesTo._liveGroup));

/* Does an effect apply to a specific permanent given its current state?
   `permId` is the permanent being tested (not necessarily the inspected one). */
function effectAppliesToPerm(effect, permState, permanent, permId, allStates, abilityGroupAffectedPerms) {
  // Markers apply to nothing: a fired "attach … to target …" (Battlefield._applyFiredAttach), "turn target …
  // face down / up" (_applyFiredFace), "target … phases out" (_applyFiredPhase) or a "tap target …" (tapping
  // is the player's) only mark what is acted on.
  // A rule about players ("Players can't get counters", _playerRule) reaches no permanent either.
  if (effect._attachMarker || effect._faceMarker || effect._phaseMarker || effect._tapMarker || effect._ringMarker || effect._emblemMarker || effect._playerRule) return false;
  // Zone-card / spell / permanent scope gate. A zone card (exile / graveyard / command zone) is neither
  // a permanent nor a spell: it only receives effects flagged to reach cards outside the battlefield
  // (Mycosynth Lattice's colorless clause), never "All permanents are artifacts".
  // An emblem is not a permanent (CR 114.4): "permanents you control have …" never reaches one.
  if (permanent && permanent.isEmblem) return false;
  if (permanent && permanent.isZoneCard) {
    if (!effect.appliesToNonBattlefieldZones) return false;
    if (effect.nonBattlefieldZones && !effect.nonBattlefieldZones.includes(permanent.zone)) return false;
  } else if (permanent && permanent.isSpell) {
    if (!effect.appliesToSpells) return false;
  } else if (effect.appliesToSpells && !effect.appliesToPermanents) {
    return false;
  }
  // Zone-card-only effects (Yixlid Jailer "Cards in graveyards lose all abilities") never reach battlefield permanents.
  if (effect.zoneCardsOnly && permanent && !permanent.isZoneCard) return false;

  // (A fired ability's snapshot of the board has no zone cards: which were there is in its graveyards.)
  if (effect.zoneCards) return !!permanent && _reachesZoneCard(effect, permanent, permState, allStates) &&
    (!effect.asLongAsCondition || !!_asItResolved(effect, () => effect.asLongAsCondition(permState, _permanentStates((_readsOnce(effect) && _resolutionStates(effect)) || allStates))));

  // Imprint preconditions: an effect whose value comes from an imprinted exile entry is inactive (and not
  // shown) without a valid entry (no imprint, missing card data, or with requireCreature no creature card
  // among those exiled with it): Duplicant (fromImprintedCard*), Phyrexian Ingester (fromExiledCardPT).
  if (effect.params &&
      (effect.params.fromImprintedCardPT || effect.params.fromImprintedCardCreatureTypes || effect.params.fromExiledCardPT || effect.params.fromExiledCardMV)) {
    const entries = _getImprintedExileEntries(effect.sourceId);
    const last = entries[entries.length - 1];
    if (!last || !last.card) return false;
    if (effect.params.requireCreature && !_lastCreatureCardExiledWith(effect.sourceId)) return false;
  }

  // Mass copy ("Each other creature becomes a copy of target creature"): nothing until what is
  // copied is known, and that object is never one of the copies.
  if (effect.type === EFFECT_TYPE.COPY && effect.params && effect.params.massCopy) {
    if (permId === effect.params._copyTargetPermId) return false;
    if (!(effect.params.copyFromLinkedCard ? _massCopyLinkedCard(effect) : effect.params.copySource)) return false;
    if (permanent && (permanent.isManualEffect || permanent.isSpell || permanent.isZoneCard)) return false;
  }

  // "…base power becomes equal to that creature's power" / "gains all activated abilities of
  // target creature": nothing until that object is picked.
  if (_takesFromRef(effect) && !effect.params.refPermId) return false;
  // "Other creatures they control can't block" (Goblin War Cry): every one but the chosen one.
  if (effect.params && effect.params.exceptRef && permId === effect.params.refPermId) return false;
  // "Amass Orcs 1": the Army chosen, and no other.
  if (effect.params && effect.params.onRef && permId !== effect.params.refPermId) return false;

  // (And every one but the chosen ones: Oracle en-Vec.)
  if (effect._exceptPicks && Battlefield.effects.some(e => e.sourceId === effect.sourceId && (e.targetIds || []).includes(permId))) return false;

  // "For each" boosts whose count is currently 0 (Strata Scythe with no matching lands) are hidden rather
  // than shown as an inert +0/+0; a non-numeric / null count falls through.
  if (effect.type === EFFECT_TYPE.MODIFY_PT && effect.params && effect.params.forEachDesc !== undefined && allStates) {
    const val = _computeForEachCount(effect.params.forEachDesc, allStates, permState, effect);
    // (An empty graveyard's count is still replaced by a number typed in.)
    if (val === 0 && !effect.params.forEachOffset && !(effect.params.isGraveyardCount && _typedGraveyardCount(effect) !== null)) return false;
  }

  // Aura attachment tracker (Pacifism etc.): only records what the Aura is attached to, so it stays out of the layer log.
  if (effect._isAttachTracker) return false;
  // Equipment attachment tracker: only boosts runtime-gained equipment (no parsed MODIFY_PT from this
  // source); for statically-parsed equipment (Bonesplitter, Strata Scythe) it would be an inert row. Hide it.
  if (effect._isEquipTargetEff && !_equipTrackerReadsBoost(effect.sourceId)) return false;

  // "You" is the controller of the source permanent; "Enchant player" and "[type] target player
  // controls" effects scope to the chosen player instead.
  const effectCtrl = getEffectControllerId(effect, allStates);
  const ctrlForFilter = (effect._enchantedPlayerScoped && effect._enchantedPlayerId)
    ? effect._enchantedPlayerId
    : (effect._targetPlayerScoped && effect._targetPlayerId)
    ? effect._targetPlayerId
    : effect._chosenPlayerScoped
    ? _chosenPlayerOf(effect.sourceId)
    : effectCtrl;

  if (effect.scope === 'targeted') {
    // Self-targeted effects (CDA_PT, counters, Volrath) apply only to their own source
    if (effect.selfTarget) {
      // TEXT_CHANGE effects with source ability text follow the ability: after a text exchange they apply
      // to whichever permanent currently has that ability in its text box.
      if (effect.type === EFFECT_TYPE.TEXT_CHANGE && effect._sourceAbilityText) {
        if (!permState.abilities.some(a => a.toLowerCase().includes(effect._sourceAbilityText))) return false;
        // volrath_text: "As long as the top card of your graveyard is a creature card…" gates the ENTIRE
        // effect. "Your" is the controller of the permanent now holding the ability (permState.controller),
        // not the original source's (after Exchange of Words moves it).
        if (effect.params.changeType === 'volrath_text') {
          const gCard = Battlefield.getGraveyardTop(permState.controller || 'player_0');
          // Uses the COMPUTED zone state, so a card that's a creature only off the battlefield (Grist,
          // the Hunger Tide) counts.
          if (!gCard || !_isCreatureCardInZone(_zoneCardFront(gCard), 'graveyard')) return false;
        }
        return !(effect.asLongAsCondition && !effect.asLongAsCondition(permState, _permanentStates(allStates)));
      }
      if (effect.sourceId !== permId) return false;
      // The "as long as" condition applies even to self-targeted effects
      if (effect.asLongAsCondition && !effect.asLongAsCondition(permState, _permanentStates(allStates))) return false;
      // Devotion condition (Theros Gods): only applies while devotion < threshold; at or above it the God IS a creature.
      if (effect.params && effect.params.devotionCondition && allStates) {
        const sourceState = allStates.get(effect.sourceId);
        const sourceController = sourceState ? sourceState.controller : null;
        const { colors, threshold } = effect.params.devotionCondition;
        if (_devotionTo(colors, allStates, sourceController) >= threshold) return false;
      }
      return true;
    }

    // "All Equipment that were attached to it" (Murderous Spoils): what was attached to the
    // spell's target when it was picked, whether or not the target is still there.
    if (effect.type === EFFECT_TYPE.CONTROL && effect.params.attachedToTarget) {
      return (effect.params.attachedIds || []).includes(permId)
        && (!effect.attachedFilter || effect.attachedFilter(permState));
    }
    // "Each permanent for which they were chosen" (Scrambleverse): those a player was rolled for.
    if (effect.type === EFFECT_TYPE.CONTROL && effect.params.randomController) {
      const src = Battlefield.getPermById(effect.sourceId);
      return !!(src && src._rolledControllers && src._rolledControllers[permId]);
    }
    // "Controlled by the next player to the left" (Aminatou): never the ability's own source
    // when the text sets it aside, and never a spell or ability row.
    if (effect.type === EFFECT_TYPE.CONTROL && effect.params.rotate) {
      const src = Battlefield.getPermById(effect.sourceId);
      if (effect.params.rotateExcludesSource && src && src.abilitySourceId === permId) return false;
      if (permanent && (permanent.isSpell || permanent.isManualEffect || permanent.isTriggeredAbility || permanent.isActivatedAbility)) return false;
    }
    // "The creature you each control with the greatest mana value" (Juxtapose).
    if (effect.type === EFFECT_TYPE.CONTROL && effect.params.trade) return _tradeTo(effect, permId) !== null;
    // Exchange control effects apply to both exchange targets (not through normal targeting)
    if (effect.type === EFFECT_TYPE.CONTROL && effect.params.exchangeControl) {
      const { exchangeTargetA, exchangeTargetB } = effect.params;
      if (exchangeTargetA && exchangeTargetB) {
        if (permId !== exchangeTargetA && permId !== exchangeTargetB) return false;
        // A pair the text does not allow (Spawnbroker: B's power above A's) exchanges nothing (CR 701.12b),
        // judged on the board as the spell was cast or the ability fired; without that snapshot nothing is refused.
        const snap = _exchangeControlSnapshot(effect.sourceId);
        return !(snap && exchangeControlPairProblem(effect, exchangeTargetA, exchangeTargetB,
          (id) => snap.get(id) || null, _exchangeControlYou(effect.sourceId)));
      }
      return false;
    }

    // Exchange text effects apply to both exchange targets (not through normal targeting)
    if (effect.type === EFFECT_TYPE.TEXT_CHANGE && effect.params.changeType === 'exchange_text') {
      if (effect.asLongAsCondition && !effect.asLongAsCondition(permState, allStates)) return false;
      const { exchangeTargetA, exchangeTargetB, exchangeTargetId } = effect.params;
      if (exchangeTargetA && exchangeTargetB) {
        return permId === exchangeTargetA || permId === exchangeTargetB;
      }
      if (exchangeTargetId) {
        return permId === effect.sourceId || permId === exchangeTargetId;
      }
      return false;
    }

    if (effect._notOnItself === permId) return false;   // (Backup)
    // Targeted effects require an explicit targetId (or targetIds for multi-target) to apply
    // Multi-target: effect has targetIds array (e.g. "up to two target creatures get +1/+1")
    if (effect.targetIds && effect.targetIds.length > 0) {
      if (!effect.targetIds.includes(permId)) return false;
      // Fall through to check conditions below
    } else if (!effect.targetId) {
      return false;
    } else if (effect.targetId !== permId) {
      // TEXT_CHANGE: if the target and this perm are in the same mutate stack,
      // apply the text change to this perm too — the stack is one merged permanent
      // and the text change should affect all merged abilities (Bug 1 fix).
      if (effect.type === EFFECT_TYPE.TEXT_CHANGE &&
          Battlefield.mutateStacks) {
        const sameStack = Battlefield.mutateStacks.some(stack =>
          stack.length >= 2 && stack.includes(effect.targetId) && stack.includes(permId));
        if (!sameStack) return false;
      } else {
        return false;
      }
    }

    // Snapshot gate for triggered/activated abilities: did the target match the ability's overall target
    // restriction (_abilityTargetRestriction, from its earliest targeted effect, stamped on ALL effects in the
    // group, even REMOVE_ABILITIES) when it fired? If not, return false (abilityGroupRejectedPerms then blocks
    // all later layers of this ability for this permanent); if so, each effect applies per its own rules.
    // Not for the half pinned to the ability's own source: "Tatsunari and target Frog you control can't be
    // blocked …" — Tatsunari is no Frog, and was never the target.
    if (effect.isSpellEffect && effect._firedAtStates && effect._abilityTargetRestriction &&
        !(effect._sourceHalf && effect._autoTargetSource)) {
      const snapState = effect._firedAtStates.get(permId);
      if (snapState && !effect._abilityTargetRestriction(snapState, effect._firedAtStates, ctrlForFilter, effect.sourceId)) {
        return false;
      }
    }

    // Equipment effects only apply to creatures, unless the source is also an Aura (Aura+Equipment
    // dual: the attachment may be valid as an Aura enchanting a non-creature).
    if (effect.requiresCreatureTarget && !permState.types.includes('Creature')) {
      const srcState = allStates.get(effect.sourceId);
      const srcSubs = srcState ? (srcState.subtypes || []) : [];
      const validAsAura = srcSubs.includes('Aura') && (!effect.auraRestriction || effect.auraRestriction(permState));
      const srcPermForEquip = Battlefield.getPermById(effect.sourceId);
      if (!validAsAura && !_equipMayBeOnNonCreature(srcPermForEquip, permState.types)) return false;
    }

    // CR 702.16 — Protection from X: target rejects effects from a matching source.
    // Skip self-target effects (source = target). Aura/equipment attachment counts
    // as "targeting" in this engine and is also blocked.
    if (!effect.selfTarget && effect.sourceId !== permId) {
      const sourceState = allStates.get(effect.sourceId);
      const sourcePerm = Battlefield.getPermById(effect.sourceId);
      // The "_nonTargetingSelection" flag (UI pronoun-to-target conversion) bypasses
      // protection ONLY for non-attachment effects. Auras/equipment attaching always count.
      const isAttachment = !!effect.auraRestriction || !!effect.requiresCreatureTarget;
      // An effect pinned to the ability's own source ("{W/B}: This creature gains flying" on Stillmoon
      // Cavalier, protection from white and from black) targets nothing: protection stops damage,
      // attaching, blocking and targeting only (CR 702.16b-e). Not the half of a pair that follows a picker.
      const isNonTargeting = (sourcePerm && sourcePerm._nonTargetingSelection && !isAttachment)
        || (effect._autoTargetSource && !effect._followsCopyTarget && !isAttachment);
      if (!isNonTargeting && _isProtectedFromSource(permState, sourceState, sourcePerm, permanent, allStates)) {
        return false;
      }
    }

    // "As long as" conditions are checked against the target state. CR 613: if another part of the same
    // ability already applied to this permanent in an earlier layer, bypass the condition (Animate Artifact:
    // Layer 4 adds Creature, Layer 7b should still set P/T although the target is now a creature).
    if (effect.asLongAsCondition) {
      const groupAlreadyAppliedTargeted = abilityGroupAffectedPerms && effect.abilityGroupId
        && abilityGroupAffectedPerms.has(effect.abilityGroupId)
        && abilityGroupAffectedPerms.get(effect.abilityGroupId).has(permId);
      // A rider checked once as the ability resolves ("If it's a Vampire, it also gains
      // lifelink") reads the fire-time snapshot, not the board as it is now.
      // (A spell's: the board it was cast into.)
      const resolvedAt = _readsOnce(effect) ? _resolutionStates(effect) : null;
      let snapState = resolvedAt ? resolvedAt.get(permId) : null;
      // A power/toughness test ("if its toughness is 2 or less") reads the object as the spell
      // or ability resolved: a spell's cast-time states, plus what this same spell or ability
      // gave the object earlier in its text ("gets +1/+1. Then if it has power 4 or greater, …").
      if (effect.asLongAsCondition._finalPT) {
        const src = Battlefield.getPermById(effect.sourceId);
        if (!snapState && src && src._castStates) snapState = src._castStates.get(permId) || null;
        if (!snapState) return false;
        snapState = _stateAsResolved(snapState, permId, effect);
      }
      if (snapState) {
        if (!_asItResolved(effect, () => effect.asLongAsCondition(snapState, _permanentStates(resolvedAt || effect._firedAtStates)))) return false;
      } else if (!groupAlreadyAppliedTargeted) {
        if (!effect.asLongAsCondition(permState, _permanentStates(allStates))) return false;
      }
    }

    return true;
  }

  if (effect.scope === 'global' && _effectiveSourceId(effect, allStates) === permId &&
      effect.affectsSelf !== undefined && !effect.affectsSelf) return false;
  // Triggered/activated "each other [thing] you control" pseudo-perm effects carry the
  // original ability source id so it can be excluded even though the effect's sourceId is
  // the pseudo-perm (e.g. God-Eternal Rhonas doubling each OTHER creature's power).
  if (effect.scope === 'global' && effect._excludeAttachedOfId &&
      Battlefield.effects.some(e => e.sourceId === effect._excludeAttachedOfId && e.scope === 'targeted' && e.targetId === permId)) {
    return false;
  }
  if (effect.scope === 'global' && effect._excludeSourceId && effect._excludeSourceId === permId) return false;
  // "Target creature you control gets +2/+1 … Each other creature you control gets +1/+1"
  // (Phalanx Tactics), "target creature you control gets +3/+3 and other creatures you control
  // get +1/+1" (Sigil Blessing): in a spell or a fired ability, "other" after a target leaves
  // that target out (the card an ability comes from is left out by _excludeSourceId above).
  if (effect.scope === 'global' && effect.affectsSelf === false) {
    const src = Battlefield.getPermById(effect.sourceId);
    if (src && (src.isSpell || src.abilitySourceId) && Battlefield.effects.some(e =>
      e !== effect && e.sourceId === effect.sourceId && e.scope === 'targeted' && !e.selfTarget &&
      (e.targetId === permId || (e.targetIds && e.targetIds.includes(permId))))) return false;
  }
  // A rule about the enchanted or equipped creature ("All creatures attack enchanted creature's
  // controller each combat if able" — Public Enemy) reaches nobody while its Aura or Equipment
  // is attached to nothing.
  if (effect.scope === 'global' && effect.params && effect.params.traitOnly &&
      _ATTACHED_WORDS_RE.test(effect.params.ability || '')) {
    const live = Battlefield.getPermById(effect.sourceId);
    if (!_attachedPermIdOf((live && live.abilitySourceId) || effect.sourceId, allStates)) return false;
  }
  // "Creatures that share a color / a creature type with equipped creature" (Konda's Banner), "… with target creature" (radiance; the
  // target picked on the same spell), "… with this creature": _shareWith from buildAppliesToFromText. Nobody while there is no such
  // creature. It shares its own colors and types, but is none of the "other creatures" (Crown of Fury).
  if (effect.appliesTo && effect.appliesTo._shareWith) {
    const { what, whom, other } = effect.appliesTo._shareWith;
    const live = Battlefield.getPermById(effect.sourceId), src = (live && live.abilitySourceId) || effect.sourceId;
    // (A fired ability's Aura may be gone, sacrificed for the cost: what it was on is what the ability's own first sentence is pinned to.)
    const picked = () => { const e = Battlefield.effects.find(x => x.sourceId === effect.sourceId && x.scope === 'targeted' && x.targetId); return e ? e.targetId : null; };
    const onId = whom === 'this' ? src : whom === 'target' ? picked() : (_attachedPermIdOf(src, allStates) || (live && live.abilitySourceId ? picked() : null));
    const on = onId && allStates && allStates.get ? allStates.get(onId) : null;
    if (!on || (other && permId === onId)) return false;
    if (what === 'pair') {
      if (on.pairedWith !== permId || permState.pairedWith !== onId || on.controller !== permState.controller) return false;
    } else if (what === 'name') {
      if (!on.name || permState.name !== on.name) return false;   // (One without a name shares none: CR 201.2a.)
    } else if (what === 'color') {
      if (!(permState.colors || []).some(c => (on.colors || []).includes(c))) return false;
    } else {
      const creatureTypes = (s) => (s.subtypes || []).filter(t => TypeCatalog.isCreatureType(t));
      const mine = creatureTypes(permState), theirs = creatureTypes(on);
      if (!mine.some(t => theirs.includes(t))) return false;
    }
  }

  // "target opponent": effect applies only to the chosen opponent's permanents.
  // If no opponent chosen yet, the effect applies to nobody.
  if (effect._targetsOpponentPlayer) {
    const chosenOpp = effect._targetOpponentPlayerId;
    if (!chosenOpp) return false;
    // (Or the ones this same spell took from them: "Gain control of all creatures target opponent controls until end of turn. … They gain haste",
    // Call for Aid; "You and target opponent each gain control of all creatures the other controls …. Those creatures gain haste", Reins of Power.)
    const changedHands = permState.controller === getEffectControllerId(effect, allStates) && abilityGroupAffectedPerms && effect.abilityGroupId && (abilityGroupAffectedPerms.get(effect.abilityGroupId) || new Set()).has(permId) &&
      Battlefield.effects.some(e => e.sourceId === effect.sourceId && e.type === EFFECT_TYPE.CONTROL && e.scope === 'global');
    if (permState.controller !== chosenOpp && !changedHands) return false;
  }
  // Likewise "creatures target player controls" and "creatures enchanted player controls": nobody
  // until the player is picked. (They once fell back to "you", so a Curse of Death's Hold just
  // added shrank its own controller's creatures.)
  if (effect._targetPlayerScoped && !effect._targetPlayerId) return false;
  if (effect._enchantedPlayerScoped && !effect._enchantedPlayerId) return false;
  if (effect._chosenPlayerScoped && !_chosenPlayerOf(effect.sourceId)) return false;

  if (effect.appliesTo) {
    // CR 613: If another part of the same ability already applied to this permanent
    // in an earlier layer, bypass the appliesTo filter — all parts of a continuous
    // effect apply to the same set of permanents.
    // (Not a rule beside them: "Creatures you control gain hexproof … and can't be blocked", Glaring Spotlight, is read on its own.)
    const groupAlreadyApplied = !effect._liveRule && abilityGroupAffectedPerms && effect.abilityGroupId
      && abilityGroupAffectedPerms.has(effect.abilityGroupId)
      && abilityGroupAffectedPerms.get(effect.abilityGroupId).has(permId);
    if (!groupAlreadyApplied) {
      // Spell effects check the filter against the permanent as it was at resolution: later-timestamped
      // type/subtype/color changes don't count. Check the base (printed) state; if only the accumulated
      // state matches, an earlier-timestamped effect on THIS permanent must have caused it.
      if (effect.isSpellEffect && permanent && !_groupIsLive(effect)) {
        if (effect._judgedOnSnapshot) {
          // "Each creature you control with power less than or equal to that land's power gains …"
          // (Earthshape): the group is fixed as the spell resolves (CR 611.2c), on the board it
          // resolved against (_resolutionBoard: the land a 0/0 creature with its counters and
          // the anthems already there).
          const board = effect._resolutionBoard;
          const resolvedState = board && board.get(permId);
          if (!resolvedState || !effect.appliesTo(resolvedState, board, ctrlForFilter, effect.sourceId)) return false;
        } else if (effect._firedAtStates) {
          // Triggered/activated ability: check appliesTo against the frozen board state
          // captured at the moment the ability fired. That snapshot is authoritative for
          // determining which permanents qualify — live state only governs what happens to
          // them after the target set is locked in.
          const snapState = effect._firedAtStates.get(permId);
          if (!snapState || !effect.appliesTo(snapState, effect._firedAtStates, ctrlForFilter, effect.sourceId)) return false;
        } else if ((effect._groupAtCast || (effect.params && effect.params.massCopy)) && _massCopyCastStates(effect)) {
          // (Illusionist's Gambit: the attackers it took out of combat, _groupAtCast.)
          // A spell's mass copy: the group is read off the board the spell was cast into (an
          // animated land is one of Mirrorweave's creatures; Layer 1 alone would miss it).
          const snapState = _massCopyCastStates(effect).get(permId);
          if (!snapState || !effect.appliesTo(snapState, allStates, ctrlForFilter, effect.sourceId)) return false;
        } else {
          const hasPrintedChangeling = (permanent.printedAbilities || []).some(a => /\bchangeling\b/i.test(a));
          // Whose it was as the spell was cast: a creature of yours stolen since keeps Overrun's bonus, one you stole since has none (CR 611.2c).
          // (Not for a spell that itself gives control first.)
          const spell = Battlefield.getPermById(effect.sourceId), atCast = spell && spell._castStates && spell._castStates.get(permId);
          const moved = atCast && atCast.controller && atCast.controller !== permState.controller
            && !Battlefield.effects.some(e => e.sourceId === effect.sourceId && e.type === EFFECT_TYPE.CONTROL);
          const nowState = moved ? { ...permState, controller: atCast.controller } : permState;
          const baseState = {
            ...nowState,
            types: [...(permanent.printedTypes || permState.types)],
            subtypes: [...(permanent.printedSubtypes || permState.subtypes)],
            supertypes: [...(permanent.printedSupertypes || permState.supertypes)],
            colors: [...(permanent.printedColors || permState.colors)],
            isAllCreatureTypes: hasPrintedChangeling,
          };
          // Materialize creature types for printed Changeling so subtype filters match at spell resolution.
          if (hasPrintedChangeling) {
            for (const ct of TypeCatalog.everyCreatureType()) {
              if (!baseState.subtypes.includes(ct)) baseState.subtypes.push(ct);
            }
          }
          const baseMatches = effect.appliesTo(baseState, allStates, ctrlForFilter, effect.sourceId);
          const currentMatches = effect.appliesTo(nowState, allStates, ctrlForFilter, effect.sourceId);
          if (!baseMatches && !currentMatches) return false;
          // (One printed a creature that was none as the spell was cast, a God asleep or a creature under Song of the Dryads: not of the group, CR 611.2c.)
          if (baseMatches && !currentMatches) {
            const src = Battlefield.getPermById(effect.sourceId), cast = src && src._castStates && src._castStates.get(permId);
            if (cast && !effect.appliesTo(cast, src._castStates, ctrlForFilter, effect.sourceId)) return false;
          }
          // Only the current state matches, so some effect changed the permanent: allow only if an effect with
          // an earlier timestamp that could change types/subtypes/colors applies to it (earlier spells count
          // too: Artificial Evolution changing creature types).
          if (!baseMatches) {
            const typeChanging = [EFFECT_TYPE.ADD_TYPE, EFFECT_TYPE.SET_TYPE, EFFECT_TYPE.ADD_COLOR,
              EFFECT_TYPE.SET_COLOR, EFFECT_TYPE.COPY, EFFECT_TYPE.TEXT_CHANGE];
            const hasEarlierRelevantEffect = Battlefield.effects.some(e => {
              // ("Amass Orcs X, then Goblins and Orcs you control gain …": the Army is one by then.)
              if (e.sourceId === effect.sourceId && e.params && e.params.onRef && e.params.refPermId === permId && !e.disabled) return true;
              // (The spell's own effects don't validate themselves.)
              if (e.disabled || e.timestamp >= effect.timestamp || e.sourceId === effect.sourceId) return false;
              if (!typeChanging.includes(e.type)) return false;
              if (e.scope === 'targeted') {
                return (e.selfTarget && e.sourceId === permId) || e.targetId === permId ||
                  !!(e.targetIds && e.targetIds.includes(permId));
              }
              // Global effect: would it apply to this permanent's base state?
              return !e.appliesTo || e.appliesTo(baseState);
            });
            if (!hasEarlierRelevantEffect) return false;
          }
        }
      } else {
        const reaches = () => effect.appliesTo(permState, allStates, ctrlForFilter, effect.sourceId);
        if (!(effect._liveRule ? _whoWasAttacked(_resolutionStates(effect), reaches) : reaches())) return false;
      }
    }
  }

  // "As long as" conditional effects for global effects
  if (effect.asLongAsCondition) {
    // A condition checked once as the ability resolves ("each other creature you control gets
    // +1/+1 if it has flying" — Akroma, Vision of Ixidor) reads the fire-time snapshot.
    const resolvedAt = _readsOnce(effect) && !effect.asLongAsCondition._finalPT ? _resolutionStates(effect) : null;
    // (A creature that came after a rule was made: the "if" was judged without it, "If you're the monarch, creatures can't block".)
    const snapState = resolvedAt ? resolvedAt.get(permId) || (effect._liveRule ? permState : null) : null;
    if (snapState) {
      if (!_asItResolved(effect, () => effect.asLongAsCondition(snapState, _permanentStates(resolvedAt)))) return false;
    } else if (!effect.asLongAsCondition(permState, _permanentStates(allStates))) return false;
  }

  // Spell effects (instants/sorceries) only affect permanents that existed before the
  // spell was cast — i.e., permanents with a strictly earlier timestamp. (A delayed trigger's "a creature that attacks" may be a later one.)
  if (effect.isSpellEffect && permanent && !_cameBefore(permanent, effect) && !_groupIsLive(effect)) {
    return false;
  }
  // ("Creatures you control that come to enter" of a Saga's chapter: after the chapter, not after the Saga.)
  if (effect._chapterRec && permanent && effect.appliesTo && effect.appliesTo._liveGroup === 'later' && _cameBefore(permanent, effect)) return false;

  return true;
}

/* Since when a permanent has been without the abilities of its rules text: the oldest effect that took them. */
function _noteAbilitiesGone(state, effect) {
  const at = (effect && effect.timestamp) || 0;
  if (state.abilitiesGoneSince == null || at < state.abilitiesGoneSince) state.abilitiesGoneSince = at;
}
/* What a Saga's chapter did stays when the Saga loses its abilities afterwards: the chapter resolved, and what it gave no longer hangs on the
   Saga's text (CR 113.7a, 611.2a, 714.2; Urza's Saga keeps "{T}: Add {C}." under a Blood Moon that comes later). One that had lost them before it
   entered never had a chapter to resolve. */
function _chapterResolved(effect, srcState) {
  return !!(effect.asLongAsCondition && effect.asLongAsCondition._chapter) && srcState.abilitiesGoneSince > (effect.timestamp || 0);
}

/* Is the source permanent of an effect still able to generate it?
   If the source lost abilities via rule 305.7 (land subtype replacement)
   or via a REMOVE_ABILITIES effect (e.g. Humility, Darksteel Mutation),
   effects generated by its oracle text cease to exist.
   Also checks allAbilitiesRemoved flag for Layer 6 ability removal.
   Targeted (aura) effects from OTHER sources are exempt — they come from
   the aura's rules text, not the enchanted creature's. */
function isSourceViable(effect, allStates) {
  if (!effect.sourceId || effect.sourceId === 'manual') return true;
  // Counters are external game objects, not rules text — they survive ability removal.
  if (effect._isCounterEffect) return true;
  // The attachment tracker of runtime-gained Equipment reads its boost from the abilities its
  // source has now (engine-apply), so it outlives the loss of the others ('gains equip {3} and
  // "Equipped creature gets +3/+3" and loses all other abilities' — The Irencrag).
  if (effect._isEquipTargetEff) return true;
  const srcState = allStates.get(effect.sourceId);
  if (!srcState) return true; // source not tracked (manual pseudo-perm)
  if (_chapterResolved(effect, srcState)) return true;
  if (srcState.abilitiesRemovedBy305_7) return false;
  // A source with all abilities removed has dead rules-text effects, CDAs and self-targeted ones included;
  // effects from OTHER sources (auras etc.) have a different sourceId and aren't checked against this state.
  if (srcState.allAbilitiesRemoved) return false;
  return true;
}

/* Would this effect apply to the permanent, as applyEffectGlobally will judge it when its turn comes: the rest of an ability that applied in an
   earlier layer keeps to the permanents it had there (CR 613.6). Titania's Song makes Gravity Sphere, an artifact by then, a creature in layer 4;
   in layer 6 the Sphere is no "noncreature artifact" any more and still loses its ability, which its own effect depends on. `_groupMemory` is what
   the layer being evaluated knows of that (applyLayerGlobal). */
let _groupMemory = null;
function _wouldApply(effect, state, perm, permId, allStates) {
  if (_groupMemory && effect.abilityGroupId && _groupMemory.rejected?.get(effect.abilityGroupId)?.has(permId)) return false;
  return effectAppliesToPerm(effect, state, perm, permId, allStates, _groupMemory ? _groupMemory.affected : undefined);
}

// Yixlid Jailer etc.: does B remove all abilities from cards in the given hidden zone
// ('graveyard' / 'exile')? Such an effect strips the abilities that a GAIN_ACTIVATED_FROM_*
// effect (Necrotic Ooze for graveyards, Mairsil / Agatha's Soul Cauldron for exile) would
// otherwise copy, so the gain depends on it (CR 613.8).
function _removesZoneCardAbilities(B, zone) {
  return B.type === EFFECT_TYPE.REMOVE_ABILITIES &&
    B.appliesToNonBattlefieldZones &&
    Array.isArray(B.nonBattlefieldZones) && B.nonBattlefieldZones.includes(zone);
}

// Maps a GAIN_ACTIVATED_FROM_* effect type to the hidden zone it reads, or null.
function _gainReadsZone(A) {
  if (A.type === EFFECT_TYPE.GAIN_ACTIVATED_FROM_GRAVEYARDS) return A.params && A.params.fromLibraryTop ? null : 'graveyard';
  if (A.type === EFFECT_TYPE.GAIN_ACTIVATED_FROM_EXILE) return 'exile';
  return null;
}

// GAIN_ACTIVATED_FROM_OTHERS (Marvin, Manascape Refractor) gathers abilities from OTHER permanents. If B
// grants or removes an ability on one of them (Squirrel Nest granting the enchanted land "{T}: Create a
// Squirrel"), applying B first changes what A gains. Returns the gathered permanent whose abilities B
// changes, or null. The general per-permanent loop tests B and A on the SAME permanent and misses this.
function _gatheredPermChangedByB(A, B, allStates, realPerms) {
  if (A.type !== EFFECT_TYPE.GAIN_ACTIVATED_FROM_OTHERS) return null;
  // Abilities of a picked target were locked in as the ability resolved (Quicksilver Elemental).
  // A chosen permanent read live (Scheming Fence) is the only one gathered from.
  if (A.params.abilitiesFromRef && !A.params.refLive) return null;
  // B must be able to change a gathered permanent's abilities: a direct grant/removal, or another gathering
  // effect (Sakashima the Impostor copies Marvin, so each one's gather adds an ability (Llanowar Elves'
  // "{T}: Add {G}") to the OTHER: a mutual CR 613.8 dependency, a loop).
  const _bChangesAbilities = B.type === EFFECT_TYPE.ADD_ABILITY ||
    B.type === EFFECT_TYPE.REMOVE_ABILITIES ||
    B.type === EFFECT_TYPE.GAIN_ACTIVATED_FROM_OTHERS ||
    B.type === EFFECT_TYPE.GAIN_ACTIVATED_FROM_GRAVEYARDS ||
    B.type === EFFECT_TYPE.GAIN_ACTIVATED_FROM_EXILE;
  if (!_bChangesAbilities) return null;
  // GAIN_ACTIVATED_FROM_OTHERS reads other permanents' states from effect._allStates; supply it
  // so applying B below actually grants abilities (otherwise the apply no-ops). Harmless for the
  // other B types, which read the battlefield/zone directly.
  const simB = B.type === EFFECT_TYPE.GAIN_ACTIVATED_FROM_OTHERS ? { ...B, _allStates: allStates } : B;
  const reqType = A.params.requireType || null;
  const sameController = !!A.params.sameController;
  const differentName = !!A.params.differentName;
  const srcState = A.sourceId ? allStates.get(A.sourceId) : null;
  const selfController = srcState ? srcState.controller : null;
  for (const perm of realPerms) {
    if (perm.id === A.sourceId) continue;
    if (A.params.refLive && perm.id !== A.params.refPermId) continue;
    const pState = allStates.get(perm.id);
    if (!pState) continue;
    if (reqType && !pState.types.includes(reqType)) continue;
    if (sameController && selfController != null && pState.controller !== selfController) continue;
    if (differentName && srcState && _statesShareName(pState, srcState)) continue;
    const withB = snapshotState(pState);
    if (!_wouldApply(B, withB, perm, perm.id, allStates)) continue;
    const beforeAbilities = JSON.stringify(withB.abilities);
    applyEffect(withB, simB);
    if (JSON.stringify(withB.abilities) !== beforeAbilities ||
        withB.allAbilitiesRemoved) {
      return perm;
    }
  }
  return null;
}

/* The board with a global B already applied. Effects that operate on several permanents at once
   (exchange_text swaps two text boxes, volrath_text reads the graveyard) need the whole simulated
   map, which lets the general loop detect their dependencies without hardcoded special cases.
   bReach, when given, is the set of permanents B applies to: the others are the same with B. */
function _statesWithGlobalB(B, allStates, realPerms, bReach) {
  const statesWithB = new Map(allStates);
  if (bReach && _isGlobalTextEffect(B)) bReach = null;
  for (const p of realPerms) {
    const s = allStates.get(p.id);
    if (s && !(bReach && !bReach.has(p.id))) statesWithB.set(p.id, snapshotState(s));
  }
  const simB = { ...B, _allStates: statesWithB };
  const simContext = { exchangeApplied: new Set() };
  for (const p of realPerms) {
    const sB = statesWithB.get(p.id);
    if (bReach && !bReach.has(p.id)) continue;
    if (sB && _wouldApply(simB, sB, p, p.id, statesWithB)) applyEffect(sB, simB, simContext);
  }
  return statesWithB;
}

/* "As long as you control five or more enchantments, …" (A) reads permanents A does not apply to: B may change whether A applies at all without
   touching any permanent A is about (Starfield of Nyx and Enchanted Evening, CR 613.8a). The first permanent for which that is so, with
   whether A applies to it with B there: { perm, applies }, or null. `withB`: the board with B applied (_statesWithGlobalB). aNow: the permanents
   A applies to on allStates, each tested as the state it is there ("another creature" finds the others by being other states than its own). */
const _readsTheBoard = (A) => !!A.asLongAsCondition;
function _conditionChangedByB(A, B, allStates, realPerms, withB, aNow) {
  for (const perm of realPerms) {
    const before = allStates.get(perm.id), after = withB.get(perm.id);
    if (!before || !after) continue;
    const without = aNow ? aNow.has(perm.id) : _wouldApply(A, before, perm, perm.id, allStates);
    const applies = _wouldApply(A, after, perm, perm.id, withB);
    if (without !== applies) return { perm, applies };
  }
  return null;
}

const _isGlobalTextEffect = (B) => B.type === EFFECT_TYPE.TEXT_CHANGE &&
  (B.params.changeType === 'exchange_text' || B.params.changeType === 'volrath_text');

/* "Can't have or gain flying" (B, CR 113.11) changes what an effect that adds flying (A: a grant or a
   keyword counter) does to a permanent both reach, so A depends on B (CR 613.8a). The first such
   permanent, or null. Not one that already can't have it: B changes nothing there. */
function _permWhereBStopsGrant(A, B, allStates, realPerms) {
  if (!B.params || !B.params.cantHave || !isSourceViable(B, allStates)) return null;
  const granted = A.type === EFFECT_TYPE.ADD_ABILITY && !A.params.traitOnly ? A.params.ability
    : A.type === EFFECT_TYPE.KEYWORD_COUNTER ? A.params.keyword : null;
  if (!granted || !B.params.cantHave.some(k => k === null || _isAbilityNamed(granted, k))) return null;
  return realPerms.find(p => {
    const st = allStates.get(p.id);
    return st && !_cantHaveEntry(st, granted) && _wouldApply(B, st, p, p.id, allStates) &&
      _wouldApply(A, st, p, p.id, allStates);
  }) || null;
}

// "Cards in graveyards lose all abilities" (Yixlid Jailer) takes none from a source that is a permanent.
function _missesPermanents(B, sourceId, realPerms) { return !!B.zoneCardsOnly && !(_findRealPerm(realPerms, sourceId) || {}).isZoneCard; }

/* bReach and aReach, when given, are the sets of permanent ids B and A apply to on allStates
   (see detectDependenciesGlobal): a permanent B does not reach is the same with B and without it.
   withB gives the whole board with B applied and aNow what A applies to, for an A whose condition reads the board. */
function doesBInfluenceA_global(A, B, allStates, realPerms, appliedSourceIds, bReach, aReach, withB, aNow) {
  // A GAIN_ACTIVATED_FROM_* effect reads the abilities of cards in a hidden zone (Necrotic Ooze:
  // graveyards; Mairsil, Agatha's Soul Cauldron: exile). If B removes all abilities from cards in that
  // zone (Yixlid Jailer), applying B first leaves nothing to gain, so A depends on B. The general
  // per-permanent loop below never sees cards in a hidden zone.
  const _aGainZone = _gainReadsZone(A);
  if (_aGainZone && _removesZoneCardAbilities(B, _aGainZone) && isSourceViable(B, allStates)) return true;

  // Manascape Refractor / Marvin (GAIN_ACTIVATED_FROM_OTHERS) gather abilities from other permanents:
  // if B grants/removes an ability on one of them (Squirrel Nest), A depends on B. The general loop
  // tests B and A on the same permanent and misses this.
  if (A.type === EFFECT_TYPE.GAIN_ACTIVATED_FROM_OTHERS && isSourceViable(B, allStates) &&
      _gatheredPermChangedByB(A, B, allStates, realPerms)) {
    return true;
  }

  if (_permWhereBStopsGrant(A, B, allStates, realPerms)) return true;

  if (_readsTheBoard(A) && !(bReach && !bReach.size) && (isSourceViable(B, allStates) || _abilityHasApplied(appliedSourceIds, B)) &&
      _conditionChangedByB(A, B, allStates, realPerms, withB ? withB() : _statesWithGlobalB(B, allStates, realPerms), aNow && aNow())) return true;

  // "You control enchanted/equipped" CONTROL effects resolve their newController dynamically from the
  // source's current controller: a CONTROL effect B that changes A's source's controller influences A.
  if (A.type === EFFECT_TYPE.CONTROL && A.params.useSourceController &&
      A.sourceId && A.sourceId !== 'manual' &&
      B.type === EFFECT_TYPE.CONTROL && !B.params.exchangeControl) {
    const aSourceState = allStates.get(A.sourceId);
    if (aSourceState) {
      const bTargetsASource = (B.scope === 'targeted' && !B.selfTarget &&
        (B.targetId === A.sourceId || (B.targetIds && B.targetIds.includes(A.sourceId))));
      const bGloballyAffectsASource = !bTargetsASource && B.appliesTo &&
        B.appliesTo(aSourceState, allStates, getEffectControllerId(B, allStates), B.sourceId);
      // (Only if someone else controls it then, CR 613.8a: "each player gains control of all nontoken permanents they own", Brooding Saurian, leaves
      // a Control Magic with the player who has it, so timestamp order decides.)
      if (bTargetsASource || bGloballyAffectsASource) {
        const after = snapshotState(aSourceState);
        applyEffect(after, B);
        if (after.controller !== aSourceState.controller) return true;
      }
    }
  }

  const isGlobalB = _isGlobalTextEffect(B);
  const statesWithB = isGlobalB ? _statesWithGlobalB(B, allStates, realPerms) : null;

  for (const perm of realPerms) {
    // Where B does not apply, A applies and does the same with B as without it.
    if (!isGlobalB && bReach && !bReach.has(perm.id)) continue;
    const baseState = allStates.get(perm.id);
    if (!baseState) continue;

    const stateWithoutB = snapshotState(baseState);
    let stateWithB;
    if (isGlobalB) {
      stateWithB = statesWithB.get(perm.id) || snapshotState(baseState);
    } else {
      stateWithB = snapshotState(baseState);
      if (bReach || _wouldApply(B, stateWithB, perm, perm.id, allStates)) {
        applyEffect(stateWithB, B);
      }
    }

    // (aReach, like bReach, is A tested on a fresh copy of each permanent's state.)
    const aWithout = aReach ? aReach.has(perm.id) : _wouldApply(A, stateWithoutB, perm, perm.id, allStates);
    const aWith    = _wouldApply(A, stateWithB, perm, perm.id, allStates);

    // Applicability changed on this permanent
    if (aWithout !== aWith) return true;

    // Result changed on this permanent
    if (aWithout && aWith) {
      // Purely additive/subtractive effects with static params always attempt the same addition or
      // removal whatever the existing state ("loses flying" regardless of another effect granting it), so
      // their behaviour is identical with or without B (CR 613.8b): only applicability (above) matters.
      const STATIC_ADDITIVE = [EFFECT_TYPE.ADD_TYPE, EFFECT_TYPE.ADD_COLOR,
                                EFFECT_TYPE.ADD_ABILITY, EFFECT_TYPE.REMOVE_ABILITIES,
                                EFFECT_TYPE.KEYWORD_COUNTER];
      if (STATIC_ADDITIVE.includes(A.type)) continue;

      // SET_TYPE with fixed output (replaceSubtypeCategory, or a full SET_TYPE of explicit types: Darksteel
      // Mutation, Song of the Dryads) is deterministic: B matters only if it changes whether A applies
      // (above). A full-state comparison gives false positives when B's side effects (CR 305.6 mana
      // abilities from an ADD_TYPE subtype grant) linger in the snapshot.
      if (A.type === EFFECT_TYPE.SET_TYPE && A.params &&
          (A.params.replaceSubtypeCategory ||
           (A.params.types !== undefined && !A.params.keepTypes))) continue;

      // exchange_text and volrath_text read from fixed sources (frozen snapshots or the top graveyard
      // card), so B changing a target's live text cannot affect what they write: only applicability counts.
      if (A.type === EFFECT_TYPE.TEXT_CHANGE &&
          (A.params.changeType === 'exchange_text' ||
           A.params.changeType === 'volrath_text')) continue;

      // Word-replacement TEXT_CHANGE (color, land type, creature type): B *removing* a matchable word from
      // A's target is no dependency (A still applies, it just finds nothing to replace). Only if the target's
      // text with B applied still contains A's search word(s) can B affect what A does.
      if (A.type === EFFECT_TYPE.TEXT_CHANGE) {
        const searchWords = (A.params.replacements || []).map(r => r.from).filter(Boolean);
        if (searchWords.length > 0) {
          const textWithB = stateWithB.oracleText || '';
          const anyMatchWithB = searchWords.some(w => {
            const esc = w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
            return new RegExp(esc, 'i').test(textWithB);
          });
          if (!anyMatchWithB) continue;
        }
      }

      const beforeWithout = snapshotState(stateWithoutB);
      const resultWithout = snapshotState(stateWithoutB);
      applyEffect(resultWithout, A);
      const beforeWith = snapshotState(stateWithB);
      const resultWith = snapshotState(stateWithB);
      applyEffect(resultWith, A);

      // For MODIFY_PT, partial SET_TYPE, word-replacement TEXT_CHANGE and ADD_COUNTERS (7c with MODIFY_PT,
      // CR 613.4c: a +1/+1 counter must not "depend" on an unrelated boost) compare what A CHANGED (delta),
      // not the full result, in which B's changes persist even though A behaves identically. A dynamic
      // "for each" boost counting counters still differs in delta.
      const DELTA_CHECK = [EFFECT_TYPE.MODIFY_PT, EFFECT_TYPE.TEXT_CHANGE, EFFECT_TYPE.ADD_COUNTERS];
      const isPartialSet = A.type === EFFECT_TYPE.SET_TYPE && A.params &&
                           (A.params.replaceSubtypeCategory || A.params.keepTypes);
      if (DELTA_CHECK.includes(A.type) || isPartialSet) {
        if (additiveDeltaDiffers(beforeWithout, resultWithout, beforeWith, resultWith)) return true;
      } else {
        if (statesAreDifferent(resultWithout, resultWith)) return true;
      }
    }
  }

  // Source viability: does applying B make A's source lose abilities? (Blood Moon (B): Urborg becomes
  // Mountain, so Urborg's effect (A) dies.)
  if (A.sourceId && A.sourceId !== 'manual') {
    const srcState = allStates.get(A.sourceId);
    if (srcState) {
      const srcWithout = srcState;   // (only read, never changed)
      const srcWith = isGlobalB && statesWithB && statesWithB.has(A.sourceId)
        ? snapshotState(statesWithB.get(A.sourceId))
        : snapshotState(srcState);
      if (!isGlobalB && !_missesPermanents(B, A.sourceId, realPerms) && _wouldApply(B, srcWith, null, A.sourceId, allStates)) {
        applyEffect(srcWith, B);
      }
      // A "lose all abilities" B that strips A's source (Frogify; Humility on Lord of Atlantis) kills the
      // ability that generates A, so A depends on B (CR 613.8b). EXCEPTION: if A's ability already applied in
      // an EARLIER layer (Bello, Bard of the Brambles: artifact a creature in Layer 4, abilities in Layer 6)
      // it is locked in (CR 613.7a); `aLockedIn` mirrors applyEffectGlobally's `appliedSourceIds` exemption.
      // CDAs are never locked in (they vanish with their defining ability).
      const aLockedIn = _abilityHasApplied(appliedSourceIds, A) && A.type !== EFFECT_TYPE.CDA_PT;
      if (!_chapterResolved(A, srcWith) && ((srcWith.abilitiesRemovedBy305_7 && !srcWithout.abilitiesRemovedBy305_7) ||
          (!aLockedIn && srcWith.allAbilitiesRemoved && !srcWithout.allAbilitiesRemoved))) {
        return true;
      }
    }
  }

  // Aura attachment restriction: if B changes whether A's target still satisfies the Aura's "Enchant
  // creature" restriction, the attachment becomes illegal (SBA) and A stops applying, so B influences A.
  if (A.auraRestriction && A.scope === 'targeted' && !A.selfTarget && A.targetId) {
    const targetBase = allStates.get(A.targetId);
    if (targetBase) {
      const targetWithout = snapshotState(targetBase);
      let targetWith;
      if (isGlobalB && statesWithB) {
        targetWith = statesWithB.get(A.targetId) || snapshotState(targetBase);
      } else {
        targetWith = snapshotState(targetBase);
        const targetPerm = _findRealPerm(realPerms, A.targetId);
        if (_wouldApply(B, targetWith, targetPerm, A.targetId, allStates)) {
          applyEffect(targetWith, B);
        }
      }
      if (A.auraRestriction(targetWithout) !== A.auraRestriction(targetWith)) return true;
    }
  }

  // Aura-becomes-creature: if A is from an Aura that is not yet a creature and B would make that source
  // a creature, the Aura unattaches via SBA 704.5p and A's effects stop applying.
  if (A.scope === 'targeted' && !A.selfTarget && A.targetId && A.sourceId) {
    const srcState = allStates.get(A.sourceId);
    if (_isAuraNotCreature(srcState)) {
      let srcWith;
      if (isGlobalB && statesWithB) {
        srcWith = statesWithB.get(A.sourceId) || snapshotState(srcState);
      } else {
        srcWith = snapshotState(srcState);
        const srcPerm = _findRealPerm(realPerms, A.sourceId);
        if (_wouldApply(B, srcWith, srcPerm, A.sourceId, allStates)) {
          applyEffect(srcWith, B);
        }
      }
      if (srcWith.types.includes('Creature')) return true;
    }
  }

  return false;
}

/* Converts an effect display name like "Exchange of Words (trigger)" into a
   natural-language possessive phrase like "Exchange of Words' triggered ability". */
function _depAbilityPhrase(name) {
  let baseName = name;
  let abilityType = 'ability';
  const triggerMatch = name.match(/^(.*?)\s*\(trigger(?:ed)?\)\s*$/i);
  const activatedMatch = name.match(/^(.*?)\s*\(activated\)\s*$/i);
  const chapterMatch = name.match(/^(.*?)\s*\(chapter \w+\)\s*$/i);
  if (chapterMatch) {
    baseName = chapterMatch[1].trim();
    abilityType = 'chapter ability';
  } else if (triggerMatch) {
    baseName = triggerMatch[1].trim();
    abilityType = 'triggered ability';
  } else if (activatedMatch) {
    baseName = activatedMatch[1].trim();
    abilityType = 'activated ability';
  }
  const possessive = baseName.endsWith('s') ? `${baseName}'` : `${baseName}'s`;
  return `${possessive} ${abilityType}`;
}

/* Returns a human-readable string explaining WHY B is a dependency of A.
   Only called after doesBInfluenceA_global has already confirmed the dependency,
   so the same checks are re-run here purely to identify which condition fired. */
function getDependencyReason(A, B, allStates, realPerms) {
  const aName = _effectDisplayName(A, allStates);
  const bName = _effectDisplayName(B, allStates);
  const aPhrase = _depAbilityPhrase(aName);
  const bPhrase = _depAbilityPhrase(bName);
  const since = (what) => `\n\nSince ${bPhrase} changes ${what}, ${aPhrase} is dependent on ${bPhrase} and needs to wait for ${bPhrase} to happen first.`;

  // The gain copies nothing once the cards in its source zone lose their abilities (mirrors the
  // explicit dependency rule in doesBInfluenceA_global).
  const _reasonGainZone = _gainReadsZone(A);
  if (_reasonGainZone && _removesZoneCardAbilities(B, _reasonGainZone) && isSourceViable(B, allStates)) {
    return `${bPhrase} changes what ${aPhrase} affects or produces.${since(`what ${aPhrase} produces`)}`;
  }

  // Manascape Refractor / Marvin gathers abilities from other permanents; B changes one of them.
  {
    const gathered = A.type === EFFECT_TYPE.GAIN_ACTIVATED_FROM_OTHERS && isSourceViable(B, allStates)
      ? _gatheredPermChangedByB(A, B, allStates, realPerms) : null;
    if (gathered) {
      return `${bPhrase} changes what ${aPhrase} affects or produces.${since(`what ${aPhrase} produces`)}`;
    }
  }

  const isGlobalB = _isGlobalTextEffect(B);
  const statesWithB = isGlobalB ? _statesWithGlobalB(B, allStates, realPerms) : null;

  // Check applicability change on any permanent
  for (const perm of realPerms) {
    const base = allStates.get(perm.id);
    if (!base) continue;
    const stWithout = snapshotState(base);
    let stWith;
    if (isGlobalB) {
      stWith = statesWithB.get(perm.id) || snapshotState(base);
    } else {
      stWith = snapshotState(base);
      if (_wouldApply(B, stWith, perm, perm.id, allStates)) applyEffect(stWith, B);
    }
    const appWithout = _wouldApply(A, stWithout, perm, perm.id, allStates);
    const appWith    = _wouldApply(A, stWith,    perm, perm.id, allStates);
    if (appWithout !== appWith) {
      const permLabel = perm.name || 'a permanent';
      return appWith
        ? `${bPhrase} causes ${aPhrase} to start applying to ${permLabel}.${since(`what ${aPhrase} applies to`)}`
        : `${bPhrase} causes ${aPhrase} to stop applying to ${permLabel}.${since(`what ${aPhrase} applies to`)}`;
    }
  }

  // A condition that reads the board ("as long as you control three or more artifacts") is met, or no longer met, with B there
  const changed = _readsTheBoard(A) && _conditionChangedByB(A, B, allStates, realPerms, _statesWithGlobalB(B, allStates, realPerms));
  if (changed) {
    return `${bPhrase} changes whether the condition of ${aPhrase} is true, so it ${changed.applies ? 'starts' : 'stops'} applying to ${changed.perm.name || 'a permanent'}.${since(`whether ${aPhrase} applies`)}`;
  }

  // Check source-viability
  if (A.sourceId && A.sourceId !== 'manual') {
    const srcState = allStates.get(A.sourceId);
    if (srcState) {
      const srcWithout = snapshotState(srcState);
      const srcWith    = isGlobalB && statesWithB && statesWithB.has(A.sourceId)
        ? snapshotState(statesWithB.get(A.sourceId))
        : snapshotState(srcState);
      if (!isGlobalB && !_missesPermanents(B, A.sourceId, realPerms) && _wouldApply(B, srcWith, null, A.sourceId, allStates)) {
        applyEffect(srcWith, B);
      }
      const srcName = A.sourceName || 'the source permanent';
      if (!_chapterResolved(A, srcWith) && srcWith.abilitiesRemovedBy305_7 && !srcWithout.abilitiesRemovedBy305_7) {
        return `${bPhrase} makes ${srcName} a basic land type (CR 305.7), causing it to lose all non-basic abilities including the one that generates ${aPhrase}.${since(`whether ${aPhrase} exists`)}`;
      }
      if (!_chapterResolved(A, srcWith) && srcWith.allAbilitiesRemoved && !srcWithout.allAbilitiesRemoved) {
        return `${bPhrase} removes all abilities from ${srcName}, including the one that generates ${aPhrase}.${since(`whether ${aPhrase} exists`)}`;
      }
    }
  }

  // Aura attachment restriction changed
  if (A.auraRestriction && A.scope === 'targeted' && !A.selfTarget && A.targetId) {
    const targetBase = allStates.get(A.targetId);
    if (targetBase) {
      const targetWithout = snapshotState(targetBase);
      const targetWith = snapshotState(targetBase);
      const targetPerm = _findRealPerm(realPerms, A.targetId);
      if (_wouldApply(B, targetWith, targetPerm, A.targetId, allStates)) applyEffect(targetWith, B);
      const validWithout = A.auraRestriction(targetWithout);
      const validWith = A.auraRestriction(targetWith);
      if (validWithout !== validWith) {
        const targetName = (targetPerm ? targetPerm.name : null) || 'its enchanted permanent';
        return validWith
          ? `${bPhrase} makes ${targetName} a legal target for the enchant restriction of ${aPhrase}.${since(`whether ${aPhrase} can remain legally attached`)}`
          : `${bPhrase} causes ${targetName} to no longer satisfy the enchant restriction of ${aPhrase}, making the attachment illegal.${since(`whether ${aPhrase} can remain legally attached`)}`;
      }
    }
  }

  // Aura-becomes-creature
  if (A.scope === 'targeted' && !A.selfTarget && A.targetId && A.sourceId) {
    const srcState = allStates.get(A.sourceId);
    if (_isAuraNotCreature(srcState)) {
      const srcWith = snapshotState(srcState);
      const srcPerm = _findRealPerm(realPerms, A.sourceId);
      if (_wouldApply(B, srcWith, srcPerm, A.sourceId, allStates)) applyEffect(srcWith, B);
      if (srcWith.types.includes('Creature')) {
        return `${bPhrase} causes the ${aName} Aura to become a creature, which will cause it to unattach as a state-based action.${since(`what ${aPhrase} applies to`)}`;
      }
    }
  }

  const stopped = _permWhereBStopsGrant(A, B, allStates, realPerms);
  if (stopped) {
    const what = A.params.ability || A.params.keyword, who = stopped.name || 'a permanent';
    const grant = A.type === EFFECT_TYPE.KEYWORD_COUNTER ? `the ${what.toLowerCase()} counter on ${who}` : aPhrase;
    return `${bPhrase} says that ${who} can't have or gain "${what}", so ${grant} can't add it (CR 113.11).\n\nSince ${bPhrase} changes what ${grant} does, ${grant} is dependent on ${bPhrase} and needs to wait for ${bPhrase} to happen first.`;
  }

  // Result changed (fallback)
  return `${bPhrase} changes what ${aPhrase} affects or produces.${since(`what ${aPhrase} produces`)}`;
}

/* Detect all pairwise dependencies among effects using current global state.
   A spell effect (isSpellEffect: a resolved spell or fired ability) is never the dependent one —
   it keeps its timestamp place — but another effect can depend on it (CR 613.8 covers every
   continuous effect): Turn to Frog making a creature with a +1/+1 counter lose all abilities
   changes what Experiment Kraj gains from it, so Kraj's effect waits, as it does for
   Darksteel Mutation. */
function detectDependenciesGlobal(effects, allStates, realPerms, appliedSourceIds) {
  // Build an id→perm Map once so the O(N²) pair loop below does O(1) perm lookups
  // instead of O(N) realPerms.find() per call. Stashed on doesBInfluenceA_global as a
  // module-private hint that downstream lookups consult when present.
  const realPermsById = new Map();
  for (const p of realPerms) realPermsById.set(p.id, p);
  _realPermsByIdCache = realPermsById;
  // The permanents each effect applies to, worked out once per pass rather than once per pair:
  // a board of 32 creatures with a +1/+1 counter each and "Each creature you control gets
  // +1/+1 for each +1/+1 counter on it" (Clamavus) is 35 effects in layer 7c, and testing
  // every pair on every permanent after each effect applied took half a second a board.
  const reach = new Array(effects.length);
  const reachOf = (j) => {
    if (!reach[j]) {
      reach[j] = new Set();
      for (const p of realPerms) {
        const st = allStates.get(p.id);
        if (st && _wouldApply(effects[j], snapshotState(st), p, p.id, allStates)) reach[j].add(p.id);
      }
    }
    return reach[j];
  };
  const boards = new Array(effects.length);
  const boardWith = (j) => boards[j] || (boards[j] = _statesWithGlobalB(effects[j], allStates, realPerms, reachOf(j)));
  const now = new Array(effects.length);
  const appliesNow = (i) => now[i] || (now[i] = new Set(realPerms.filter(p => allStates.has(p.id) && _wouldApply(effects[i], allStates.get(p.id), p, p.id, allStates)).map(p => p.id)));
  const deps = [];
  for (let i = 0; i < effects.length; i++) {
    if (effects[i].isSpellEffect) continue;
    for (let j = 0; j < effects.length; j++) {
      if (i === j) continue;
      if (doesBInfluenceA_global(effects[i], effects[j], allStates, realPerms, appliedSourceIds, reachOf(j), reachOf(i), () => boardWith(j), () => appliesNow(i))) {
        deps.push({ dependent: i, dependsOn: j });
      }
    }
  }
  _realPermsByIdCache = null;
  return deps;
}

/* CR 613.8 loop detection: find cycles and remove ALL dependencies involving cycle nodes */
function removeLoopDependencies(deps) {
  const on = new Map();
  for (const d of deps) for (const n of [d.dependent, d.dependsOn]) if (!on.has(n)) on.set(n, new Set());
  for (const d of deps) on.get(d.dependent).add(d.dependsOn);
  // Everything an effect waits for, at whatever remove. Two effects that each wait for the other are in one loop.
  const reach = new Map();
  for (const n of on.keys()) {
    const seen = new Set(), todo = [...on.get(n)];
    while (todo.length) { const m = todo.pop(); if (!seen.has(m)) { seen.add(m); todo.push(...on.get(m)); } }
    reach.set(n, seen);
  }
  const together = (a, b) => reach.get(a).has(b) && reach.get(b).has(a);
  const loops = [];
  for (const n of on.keys()) {
    if (!reach.get(n).has(n)) continue;
    const loop = loops.find(l => together(l[0], n));
    if (loop) loop.push(n); else loops.push([n]);
  }
  return { cleaned: deps.filter(d => !together(d.dependent, d.dependsOn)), loops };
}
