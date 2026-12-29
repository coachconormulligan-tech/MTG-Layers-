/* Target pickers without the HTML: which picker the site shows for a spell or ability, and which
   permanents it offers in it.

   No DOM. The renderers in ui-targeting.js build their <option> lists from getTargetCandidates, and
   tests/audit.js calls the same functions headlessly, so what the audit measures is what the site
   shows. The four picker kinds were written separately and differ in small ways (which timestamp
   rule applies, whether protection is checked, whether a current target stays valid, ...). Those
   differences are kept exactly as they were; each is marked below. */

/* An Aura card that is no Aura now, on nothing (Takklemaggot returned as an enchantment): it can be put on nothing. */
function _isNoAuraNow(perm, fs) {
  return !!(perm && fs && (perm.printedSubtypes || []).includes('Aura') && !(fs.subtypes || []).some(t => ATTACHING_SUBTYPES.includes(t)) &&
    !Battlefield.effects.some(e => e.sourceId === perm.id && e.targetId));
}
/* What the timestamp panel needs to know about a source's targeting. finalState is the source's
   final state when it has one (real permanents and spells), undefined for ability pseudo-perms. */
function getEffectInfo(permId, finalState) {
  const effs = Battlefield.effects.filter(e => e.sourceId === permId && !Battlefield.chapterNever(e, finalState));
  const perm = Battlefield.getPermById(permId);
  const textEff = _textChangeEffect(permId);
  // A copy-source picker only where the source picks what it copies; "<target> becomes a copy
  // of this creature" (The Flood of Mars) takes an ordinary target instead.
  // A mass copy whose source is a linked card (Deceiver of Form) has the "Linked card" button.
  // ("When this Aura enters attached to a creature, … a copy of that creature": nothing to choose, Infinite Reflection.)
  const copiesAttached = !!perm && !!perm.abilityFullText && !!(_copiedByPronoun(perm.abilityFullText) || {}).attached;
  const copyEff = effs.find(e => e.type === EFFECT_TYPE.COPY && !(copiesAttached && e.params && e.params._copyTargetPermId) && !(e.params && (e.params.copiesAbilitySource || e.params.copyFromLinkedCard || e.params.copyFromExiledCard || e.params.noPick)));
  // If this permanent has a text-change effect, the text-change modal handles
  // targeting for ALL targeted effects from the same source (via setTextChangeConfig
  // propagation). So suppress the generic target dropdown entirely for such sources.
  const hasTextChange = !!textEff;
  const isToken = perm ? perm.isToken : false;
  // Bestow cards: targeting is handled by the bestow modal (bestow button), not the target dropdown.
  // (A copy's: what the copied card says. It was not cast bestowed.)
  const isBestowCard = perm && perm._copied ? /^bestow\b/im.test(perm._copied.card.oracleText) : perm ? !!perm.hasBestow : false;
  // Non-top mutate stack members: they are part of a single merged permanent.
  // Their effects don't get individual target selects — the top card manages targeting.
  const stack = perm ? Battlefield.getStack(perm.id) : null;
  const isNonTopMutate = stack && stack.length >= 2 && stack[0] !== permId;
  // ("Target opponent chooses any number of creatures they control": first the opponent, then the creatures. Oracle en-Vec.)
  const opponentFirst = !!perm && !perm._targetOpponentPlayerId && effs.some(e => e._ofPickedOpponent);
  const suppressTargeted = isBestowCard || isNonTopMutate || opponentFirst || _isNoAuraNow(perm, finalState);
  const isManual = perm ? perm.isManualEffect : false;
  // Multi-target: find first effect with maxTargets > 1
  // (Neither counts a switched-off effect: the mode of a modal spell that is not picked. "Two
  // target creatures each get +2/+0" gave Invigorated Rampage's other mode a picker of two.)
  const multiTargetEff = effs.find(e => e.maxTargets > 1 && e.scope === 'targeted' && !e.selfTarget && !e.disabled);
  // ("I, II — Another target nonland permanent phases out": a pick for each chapter, less those skipped. The Phasing of Zhalfir.)
  const skipped = multiTargetEff && multiTargetEff._phaseChapters ? Math.min(multiTargetEff.maxTargets - 1, multiTargetEff._phaseChapters.filter(n => Battlefield.chapterMissed(permId, n)).length) : 0;
  const oneTarget = !!(perm && perm._oneTargetUnpaid && !perm.additionalCostPaid);
  // Multi-slot: count distinct _targetSlot values (each is an independently selectable target)
  const _slottedEffs = effs.filter(e => e.scope === 'targeted' && !e.selfTarget && e._targetSlot !== undefined && !e.disabled);
  const targetSlotCount = _slottedEffs.length > 0 ? Math.max(..._slottedEffs.map(e => e._targetSlot)) + 1 : 0;
  // Per-mode targeting: true when multiple distinct modal modes each need a separate target.
  // This occurs on Entwined/multi-mode spells (e.g. Twisted Reflection with Entwine) where
  // two different modes each target a creature independently.
  const activeModalTargetedModes = [...new Set(
    effs.filter(e => e.scope === 'targeted' && !e.selfTarget && !e.disabled && e.modalModeIndex !== undefined).map(e => e.modalModeIndex))];
  const hasModalTargets = !hasTextChange && !suppressTargeted && activeModalTargetedModes.length > 1;
  // How many targets each of those modes takes ("Up to X target creatures gain fear": X).
  const modalModeMaxTargets = {};
  for (const mi of activeModalTargetedModes) {
    // (Not an exchange of control: its two permanents are picked in the Exchange modal.)
    const m = effs.find(e => e.modalModeIndex === mi && e.scope === 'targeted' && !e.selfTarget && !e.disabled && e.maxTargets > 1 &&
      !(e.type === EFFECT_TYPE.CONTROL && e.params && e.params.exchangeControl));
    modalModeMaxTargets[mi] = m ? m.maxTargets : 1;
  }
  const exchangeControlEff = effs.find(e => e.type === EFFECT_TYPE.CONTROL && e.params.exchangeControl && !e.disabled) ||
    effs.find(e => e.type === EFFECT_TYPE.CONTROL && e.params.exchangeControl);
  const hasExchangeControl = !!exchangeControlEff;
  // Equipment/Reconfigure/Fortify: use the final computed state when available so that abilities
  // gained or removed by continuous effects are reflected (e.g. Humility removing equip ability).
  let hasEquipSource;
  if (finalState === undefined) hasEquipSource = !suppressTargeted && effs.some(e => e.requiresCreatureTarget && !e._isEquipTargetEff && !e.disabled);
  else if (finalState.allAbilitiesRemoved) hasEquipSource = false;
  else hasEquipSource = !suppressTargeted && Battlefield.extractActivatedAbilities(finalState.abilities || []).some(a => a.isEquip || a.isFortify || a.isReconfigure);
  // Aura takes priority: if any effect has auraRestriction, suppress equip UI so the
  // standard target dropdown renders (renderTargetSelect already handles auraRestriction filtering).
  if (effs.some(e => e.auraRestriction)) hasEquipSource = false;
  return {
    hasTargeted: !hasTextChange && !hasExchangeControl && !suppressTargeted && !hasModalTargets && !hasEquipSource && targetSlotCount === 0 && effs.some(e => e.scope === 'targeted' && !e.selfTarget && !e._isCounterEffect && !e._autoTargetSource && !e.disabled && !e._isEquipTargetEff),
    hasEquipSource,
    hasCopy: !!copyEff,
    hasCopyToken: !!copyEff && isToken,    // token copy -> full editor modal
    hasCopyCard: !!copyEff && !isToken,     // non-token copy -> dropdown select
    hasText: hasTextChange,
    textChangeType: textEff?.params?.changeType || null,
    hasExchangeControl,
    exchangeControlMode: exchangeControlEff?.params?.exchangeMode || null,
    hasCDA: effs.some(e => (e.type === EFFECT_TYPE.CDA_PT && (e.params.userAdjustable || (!e.params.forEachDesc && !e.params.compute))) || (e.type === EFFECT_TYPE.MODIFY_PT && e.params.forEachDesc !== undefined && e.params.userAdjustable)),
    // "Its base power becomes the first result …" (Vedalken Squirrel-Whacker): two die results typed on the row.
    rollResultsEffect: effs.find(e => e.params && e.params.fromRollResults) || null,
    // "For each time it has attacked this turn" (Moraug): a count typed on each creature.
    attackCountEffect: effs.find(e => e.type === EFFECT_TYPE.MODIFY_PT && /\bit has attacked this turn$/i.test((e.params && e.params.forEachDesc) || '')) || null,
    isManualEffect: isManual,
    maxTargets: multiTargetEff ? (oneTarget ? 1 : multiTargetEff.maxTargets - skipped) : 1,
    oneOfMany: !!(multiTargetEff && (oneTarget || skipped)),
    hasModalTargets,
    activeModalTargetedModes,
    modalModeMaxTargets,
    targetSlotCount,
  };
}

/* Which target picker the timestamp panel shows for this source (the ternary in
   renderTimestampPanel). kind is 'slotted' (one picker per slot of a multi-sentence spell),
   'modal' (one per active targeted mode), 'multi' ("up to N target"), 'single', or 'none'.
   finalState is passed exactly as the panel passes it: the source's final state, or undefined
   for an ability pseudo-perm. A caller that already ran getEffectInfo can pass the result as
   `info` to avoid running it twice. */
function getTargetPickerKind(sourceId, finalState, info) {
  info = info || getEffectInfo(sourceId, finalState);
  // "Any number of Equipment" (_attachMany): 'multi', or 'slotted' for the permanent beside it with `many` lists more; those are 'multi' lists.
  const mark = Battlefield.effects.find(e => e.sourceId === sourceId && e._attachMany);
  const many = mark ? _attachManyLists(sourceId, mark) : 0;
  if (many) return { kind: info.targetSlotCount > 0 ? 'slotted' : 'multi', slots: info.targetSlotCount, modes: [], modeMaxTargets: {}, maxTargets: many, many, info };
  const kind = info.targetSlotCount > 0 ? 'slotted'
    : info.hasModalTargets ? 'modal'
    : info.hasTargeted ? (info.maxTargets > 1 || info.oneOfMany ? 'multi' : 'single')
    : 'none';
  return { kind, slots: info.targetSlotCount, modes: info.activeModalTargetedModes, modeMaxTargets: info.modalModeMaxTargets, maxTargets: info.maxTargets, info };
}

/* Who may activate an ability any player, or only its controller's opponents, may activate: { players, ask }, or null for the usual ability (CR 602.2).
   Asked only where the answer changes what the board shows (Conor, 2026-12-25): "you" in something that lasts (Oft-Nabbed Goat's "Gain control of
   this creature"), or a target while a permanent has hexproof, which stops only its controller's opponents (Sailmonger). */
function getActivators(permId, fullText, states) {
  const said = /\b(any player|only your opponents) may activate (?:this|the) ability\b[^.]*\.?/i.exec(String(fullText || '').replace(/"[^"]*"/g, ''));
  const perm = said && Battlefield.getPermById(permId);
  if (!perm) return null;
  states = states || Battlefield.getAllFinalStates();
  const mine = (states.get(permId) || {}).controller || perm.controller || perm.owner;
  const players = Battlefield.players.filter(pl => /^any/i.test(said[1]) || pl.id !== mine).sort((a, b) => (b.id === mine) - (a.id === mine));
  if (!players.length) return null;
  const effect = fullText.replace(said[0], '').replace(/^[^:]*:\s*/, '');
  const lasts = /\b(?:gets?|gains?|loses?|becomes?|has|can't|doesn't)\b/i.test(effect.replace(/\byou (?:gain|lose) \S+ life\b|\bcan't be regenerated\b/gi, ''));
  const you = /\bgain control of\b/i.test(effect) || (lasts && /\byour?\b/i.test(effect));
  const target = lasts && /\btarget (?!player\b|opponent\b|spell\b)/i.test(effect) && [...states.values()].some(st => _parseHexproofEntries(st.abilities || []).length);
  return { players, ask: players.length > 1 && (you || target) };
}

/* The players a player picker offers: 'opponent' (renderTargetOpponentSelect, "target opponent"),
   'player' (renderTargetPlayerSelect, "target player gains control of …"; not you when the text
   says "target opponent" or "another player", _chosenPlayerNotYou) and 'enchanted'
   (renderEnchantedPlayerSelect, "Enchant player"; not you for "Enchant opponent", _enchantOpponentOnly).
   'chosen' (renderChosenPlayerInput) is "As this creature enters, choose a player / an opponent".
   Returns player objects. */
function getPlayerCandidates(sourceId, which) {
  const sourcePerm = Battlefield.getPermById(sourceId);
  const players = Battlefield.players || [];
  if (!sourcePerm) return [];
  const sourceCtrl = sourcePerm.controller || sourcePerm.owner || Battlefield.activePlayerId;
  // (One already chosen stays chosen, and listed, when that player takes control of the permanent.)
  if (which === 'chosen') return players.filter(pl => !sourcePerm.chosenPlayerNotYou || pl.id !== sourceCtrl || pl.id === sourcePerm.chosenPlayerId);
  // (A player with hexproof, shroud or protection from the source is no target and can't be enchanted by it.)
  const picked = { opponent: sourcePerm._targetOpponentPlayerId, player: sourcePerm._targetPlayerId, enchanted: sourcePerm._enchantedPlayerId }[which];
  const targets = which === 'enchanted' || /\btarget (?:player|opponent)s?\b/i.test(`${sourcePerm.originalOracleText || ''} ${sourcePerm.oracleText || ''}`);
  let free = players.filter(pl => !targets || pl.id === picked || !Battlefield.playerTargetStop(pl.id, sourceId));
  // "Choose a player with the most life or tied for most life" (The Black Gate): as the ability resolved.
  if (which === 'player' && sourcePerm._playerWithMostLife) {
    const life = _asItResolved({ sourceId, isSpellEffect: true }, () => new Map(players.map(pl => [pl.id, Number((pl.gameState || {}).currentLife) || 0])));
    free = free.filter(pl => life.get(pl.id) === Math.max(...life.values()));
  }
  if (which === 'player' && sourcePerm._playerByBoard) {
    const ids = _asItResolved({ sourceId, isSpellEffect: true }, () => _playersWithMost(sourcePerm._playerByBoard.what, _castTimeStates(sourcePerm) || Battlefield.getAllFinalStates(), sourcePerm._playerByBoard.least));
    return free.filter(pl => ids.includes(pl.id));
  }
  if (which === 'player' && sourcePerm._playerSeat) return free.filter(pl => pl.id === Battlefield.playerBeside(sourceCtrl, sourcePerm._playerSeat));
  if (which === 'opponent' || (which === 'player' && sourcePerm._chosenPlayerNotYou) ||
      (which === 'enchanted' && sourcePerm._enchantOpponentOnly)) return free.filter(pl => pl.id !== sourceCtrl);
  return free;
}

// Is a player asked for? (Not where the board names the one there is, _playerByBoard.)
const asksForPlayer = (perm) => !!perm._targetsChosenPlayer && !(perm._playerByBoard && getPlayerCandidates(perm.id, 'player').length < 2);

/* The battlefield permanents a copy card's copy picker offers ("copy…", renderCopyTargetSelect in
   ui-targeting.js): what the source becomes, or makes a permanent become, a copy of. A copy from a
   graveyard or exile (params.copyTargetZone) is listed by _gatherCopyZoneCards instead.
   Returns { candidates: [{ id, perm, state, displayName }], currentTarget }. */
function getCopyCandidates(sourceId) {
  const effect = Battlefield.effects.find(e => e.sourceId === sourceId && e.type === EFFECT_TYPE.COPY);
  if (!effect || (effect.params.copyTargetZone && !effect.params.copyTargetBoardToo)) return { candidates: [], currentTarget: '' };
  const restriction = effect.params.restriction;
  // Mana value cap (e.g. Mockingbird: MV <= mana spent to cast)
  let spentToCast = null;
  if (effect.params.maxManaValue === 'spentToCast') {
    const srcPerm = Battlefield.getPermById(sourceId);
    if (srcPerm) spentToCast = getSpentToCast(srcPerm);
  }
  // Final evaluated states, so cards that gain types through Layer 1+ are valid. For spells and
  // fired abilities, the snapshot captured at fire/cast time: targets are judged by what they WERE.
  const finalStates = Battlefield.getAllFinalStates();
  const srcPermForSnap = Battlefield.getPermById(sourceId);
  const snapStates = _castTimeStates(srcPermForSnap);
  const lookupState = (id) => (snapStates && snapStates.has(id)) ? snapStates.get(id) : finalStates.get(id);
  // Only the top card of a mutate stack can be copied.
  // (Not a spell, emblem or other pseudo-permanent: only a permanent can be copied here.)
  const targets = Battlefield.permanents.filter(p => {
    if (!_isPermanent(p, sourceId) || p.id === sourceId) return false;
    const stack = Battlefield.getStack(p.id);
    if (stack && stack[0] !== p.id) return false;
    return true;
  });
  // ("Another target creature": not the card the ability is on — Cryptoplasm.)
  // ("A copy of it", "of that creature": what the trigger or the cost names, _copiedByPronoun.)
  const named = srcPermForSnap && srcPermForSnap.abilitySourceId && !effect.params.sourceTargeted ? _copiedByPronoun(srcPermForSnap.abilityFullText) : null;
  const namedFn = named && named.words ? buildAppliesToFromText(named.words).fn : null;
  const otherThanCard = (effect.params.copyOtherThanSource || (named && named.another)) && srcPermForSnap ? (srcPermForSnap.abilitySourceId || sourceId) : null;
  const copyCtrl = srcPermForSnap ? (srcPermForSnap.controller || srcPermForSnap.owner) : Battlefield.activePlayerId;
  const candidates = [];
  for (const t of targets) {
    const fs = lookupState(t.id);
    const tState = fs
      ? { types: fs.types || [], supertypes: fs.supertypes || [], subtypes: fs.subtypes || [], colors: fs.colors || [], isAllCreatureTypes: fs.isAllCreatureTypes, isToken: t.isToken, counters: fs.counters || {} }
      : { types: t.printedTypes || [], supertypes: t.printedSupertypes || [], subtypes: t.printedSubtypes || [], colors: t.printedColors || [], isAllCreatureTypes: false, isToken: t.isToken, counters: t.counters || {} };
    const mvValid = spentToCast === null || (t.manaValue || 0) <= spentToCast;
    // "Choose target creature you control. Each other creature … becomes a copy of that creature".
    // ("…another target artifact or creature you control", "a creature an opponent controls".)
    const tCtrl = fs ? fs.controller : (t.controller || t.owner);
    const ctrlValid = !srcPermForSnap
      || (!effect.params.sourceYouControl || tCtrl === srcPermForSnap.controller)
      && (!effect.params.sourceOpponentControls || tCtrl !== srcPermForSnap.controller);
    if (!(mvValid && ctrlValid && (!restriction || restriction(tState))) || t.id === otherThanCard) continue;
    if (effect.params.copyOtherThanTarget && t.id === effect.targetId) continue;
    if (named && named.attached && effect.params._copyTargetPermId && t.id !== effect.params._copyTargetPermId) continue;
    if (namedFn && !namedFn(_restrictionState(tState, fs, t), snapStates || finalStates, copyCtrl)) continue;
    if (effect.params.targetFilter && !effect.params.targetFilter(_restrictionState(tState, fs, t), snapStates || finalStates, copyCtrl)) continue;
    // "A copy of target creature" (params.sourceTargeted): what is copied is a target, so shroud,
    // hexproof of a permanent the source's controller doesn't control, and protection from the
    // source keep it out (CR 702.18, 702.11, 702.16), as in the target pickers.
    if (effect.params.sourceTargeted && srcPermForSnap) {
      if (_targetStop(t, fs, finalStates.get(sourceId), srcPermForSnap, srcPermForSnap.controller || srcPermForSnap.owner || 'player_0')) continue;
      if (_isProtectedFromSource(fs || tState, finalStates.get(sourceId), srcPermForSnap, t)) continue;
    }
    candidates.push({ id: t.id, perm: t, state: fs, displayName: _stateName(fs, t) + (t.label ? ' ' + t.label : '') + (fs?.copySource ? ' (copy)' : '') });
  }
  return { candidates, currentTarget: effect.params._copyTargetPermId || '' };
}

/* Gather the candidate copy-target cards for a COPY effect whose target lives in a
   non-battlefield zone (graveyard / exile): the zone list of the copy picker (renderCopyTargetSelect,
   setCopyTargetFromZone in ui-targeting.js; tests/harness.js reads it too). Returns [{ value, name, card }] filtered by
   the effect's restriction. "your graveyard" is scoped to the source's controller; "a/any
   graveyard" spans every player. Exile is a flat list of entries keyed by owner. */
function _gatherCopyZoneCards(effect, sourceId) {
  const zone = effect.params.copyTargetZone;
  if (!zone) return [];
  const restriction = effect.params.restriction;
  const srcPerm = Battlefield.getPermById(sourceId);
  const controllerId = srcPerm ? (srcPerm.controller || srcPerm.owner) : Battlefield.activePlayerId;
  const ownerScope = effect.params.copyTargetZoneOwner || 'any';
  const passes = (card) => {
    if (!restriction) return true;
    const tl = parseTypeLine(card.type_line || '');
    return restriction({ types: tl.types, supertypes: tl.supertypes, subtypes: tl.subtypes,
      colors: card.colors || [], isAllCreatureTypes: false, isToken: false });
  };
  const out = [];
  if (zone === 'graveyard') {
    for (const pl of Battlefield.players) {
      if (ownerScope === 'you' && pl.id !== controllerId) continue;
      (pl.graveyard || []).forEach((card, idx) => {
        if (passes(card) && !Battlefield.graveyardTargetStop(card, sourceId)) out.push({ value: `gy:${pl.id}:${idx}`, name: card.name, card });
      });
    }
  } else if (zone === 'exile') {
    (Battlefield.exile || []).forEach((entry) => {
      if (ownerScope === 'you' && entry.owner !== controllerId) return;
      // ("A creature card exiled with this Equipment": a face-down card has no characteristics.)
      if (effect.params.copyExiledWithSource && (entry.isFaceDown || entry.exiledWithId !== ((srcPerm && srcPerm.abilitySourceId) || sourceId))) return;
      const card = entry.card;
      if (card && passes(card)) out.push({ value: `ex:${entry.id}`, name: card.name, card });
    });
  }
  return out;
}

/* The permanents the reference picker offers (renderRefPermSelect in ui-targeting.js): the object a
   fired ability takes its numbers or abilities from (Belligerent Yearling, Quicksilver Elemental),
   the permanent chosen as Scheming Fence enters, or the one a group leaves out ("Target opponent
   chooses a creature they control. Other creatures they control …" — Goblin War Cry, whose list is
   the picked opponent's, empty until one is picked: targetOpponentControls). Returns permanents. */
function getRefCandidates(sourceId) {
  const sourcePerm = Battlefield.getPermById(sourceId);
  const pick = sourcePerm && sourcePerm._refPick;
  const eff = Battlefield.effects.find(e => e.sourceId === sourceId && _takesFromRef(e));
  if (!pick || !(eff || pick.live)) return [];
  const current = (pick.live ? sourcePerm._chosenRefPermId : eff.params.refPermId) || '';
  const sourceCtrl = sourcePerm.controller || sourcePerm.owner || Battlefield.activePlayerId;
  const oppId = pick.targetOpponentControls ? (sourcePerm._targetOpponentPlayerId || null) : null;
  if (pick.targetOpponentControls && !oppId) return [];
  const applies = buildAppliesToFromText(pick.filter);
  const finalStates = Battlefield.getAllFinalStates();
  // A fired ability's choice is judged on the board it was fired on.
  const snapStates = sourcePerm._firedAtStates || null;
  return Battlefield.permanents.filter(p => {
    if (!_isPermanent(p)) return false;
    if (pick.excludeSource && p.id === (sourcePerm.abilitySourceId || sourcePerm.id)) return false;
    if (!_cameBefore(p, sourcePerm) && p.id !== current) return false;
    const stack = Battlefield.getStack(p.id);
    if (stack && stack.length >= 2 && stack[0] !== p.id) return false;
    const fs = (snapStates && snapStates.get(p.id)) || finalStates.get(p.id);
    if (!fs) return false;
    const ctrl = fs.controller || p.controller || p.owner || 'player_0';
    if (pick.youControl && ctrl !== sourceCtrl) return false;
    if (pick.opponentControls && ctrl === sourceCtrl) return false;
    if (oppId && ctrl !== oppId) return false;
    if (pick.greaterPower && !((fs.power || 0) > (((snapStates || finalStates).get(sourcePerm.abilitySourceId) || {}).power || 0))) return false;
    if (applies.fn && !applies.isSelf && !applies.fn(fs, snapStates || finalStates, sourceCtrl, sourceId)) return false;
    if (pick.isTarget) {
      if (p.id !== current && _targetStop(p, fs, finalStates.get(sourcePerm.id), sourcePerm, sourceCtrl)) return false;
    }
    return true;
  });
}

/* Which creatures a creature with soulbond may be paired with (CR 702.95a): another creature its controller controls that is not paired
   with a third. None for a creature without soulbond, unless it is paired and neither has soulbond any more (the pair stands). */
function getPairCandidates(permId) {
  const states = Battlefield.getAllFinalStates(), st = states.get(permId), perm = Battlefield.getPermById(permId);
  const bonds = (s) => !!s && (s.abilities || []).some(a => _isAbilityNamed(a, 'soulbond'));
  if (!st || !perm || perm.phasedOut || !(st.types || []).includes('Creature')) return [];
  if (!bonds(st) && (!perm.pairedWith || bonds(states.get(perm.pairedWith)))) return [];
  return Battlefield.permanents.filter(p => {
    const s = states.get(p.id);
    if (p.id === permId || !_isPermanent(p) || p.phasedOut || !s || !(s.types || []).includes('Creature') || s.controller !== st.controller) return false;
    const stack = Battlefield.getStack(p.id);
    return (!stack || stack[0] === p.id) && (!p.pairedWith || p.pairedWith === permId);
  });
}

/* "Audit Bear A [Player 2]" - how a permanent is named in a picker. The modal-mode picker leaves
   the player off. */
/* What a target restriction is asked about a candidate. The pickers' own tState carries only
   types and colours; a restriction may also ask who controls the permanent ("you control",
   "an opponent controls"), or about its power, abilities, counters or traits ("with power 5 or
   greater", "with defender", "with a counter on it", "attacking"). */
// "Target creature you control other than enchanted creature" (Due Diligence): is `permId` what the
// fired ability's source is attached to now? (_excludeAttachedOfSource, set in _addAbilityPseudo.)
function _isAttachedOfAbilitySource(sourcePerm, permId) {
  if (!sourcePerm || !sourcePerm._excludeAttachedOfSource || !sourcePerm.abilitySourceId) return false;
  const src = sourcePerm.abilitySourceId;
  const att = Battlefield._attachedOfSource(src); // (Neko-Te has only its equip tracker.)
  return !!att && att === permId;
}

// "Enchant creature with another Aura attached to it" (Daybreak Coronet): is an Aura other than
// sourceId attached to permId now?
function _hasOtherAuraAttached(permId, sourceId, finalStates) {
  return Battlefield.effects.some(e => {
    if (e.sourceId === sourceId || e.targetId !== permId || e.scope !== 'targeted' || e.selfTarget || e.isSpellEffect) return false;
    const src = Battlefield.getPermById(e.sourceId);
    if (!src || src.isManualEffect || src.isSpell) return false;
    const subs = (finalStates.get(e.sourceId) || {}).subtypes || src.printedSubtypes || [];
    return subs.includes('Aura');
  });
}

// The types and colours of a candidate: its final state, else its print. `extra` is spread after them.
function _pickerState(fs, t, extra) {
  return fs
    ? { types: fs.types || [], supertypes: fs.supertypes || [], subtypes: fs.subtypes || [], colors: fs.colors || [], isAllCreatureTypes: fs.isAllCreatureTypes, ...extra }
    : { types: t.printedTypes || [], supertypes: t.printedSupertypes || [], subtypes: t.printedSubtypes || [], colors: t.printedColors || [], isAllCreatureTypes: false, ...extra };
}

function _restrictionState(tState, fs, t) {
  const src = fs || {};
  return {
    ...tState,
    // ("… you control named Vecna", "not named Dutiful Replicator".)
    name: src.name ?? t.name,
    allNames: src.allNames,
    controller: src.controller || t.controller || t.owner || 'player_0',
    // ("Target permanent you own but don't control" - Coveted Falcon.)
    owner: src.owner || t.owner || 'player_0',
    power: src.power ?? t.printedPower ?? null,
    toughness: src.toughness ?? t.printedToughness ?? null,
    // ("A creature you control with base power and toughness 2/2 attacks": Duskana, also when counters made it larger.)
    basePower: src.basePower, baseToughness: src.baseToughness,
    abilities: src.abilities || t.printedAbilities || [],
    counters: src.counters || t.counters || {},
    manaValue: src.manaValue ?? t.manaValue ?? 0,
    isToken: !!t.isToken,
    // ("Turn target face-down creature face up" — Ixidor, Reality Sculptor: as it was when the
    // ability was fired, so the creature it turned face up stays its pick.)
    isFaceDown: src.isFaceDown !== undefined ? !!src.isFaceDown : !!t.isFaceDown,
    // ("Enchant tapped creature" — Entangling Vines, Glimmerdust Nap.)
    tapped: src.tapped ?? !!t.tapped,
    // ("Target transformed Phyrexian token you control" — Incubation Triformer.)
    isTransformed: src.isTransformed !== undefined ? !!src.isTransformed : _isTransformedPerm(t),
    // ("Another target creature with a name sticker on it" — Baaallerina, CR 123.)
    stickers: src.stickers || t.stickers || [],
    traits: tState.traits || src.traits || t.traits || [],
    // ("Target creature blocked by this creature" — Whip Vine: whom it attacks, _attackedPlayerId.)
    attackingPlayerId: tState.attackingPlayerId || src.attackingPlayerId || t.attackingPlayerId || null,
    blockingId: tState.blockingId || src.blockingId || t.blockingId || null,
    permId: t.id,
    // ("Equip commander {3}" - Unstable Molecule Suit.)
    isCommander: !!src.isCommander,
  };
}

/* Does the permanent have this keyword? A keyword is an ability line of its own or one entry
   of a keyword list ("Flying, shroud"), possibly with a duration or reminder text after it —
   not any ability whose text mentions the word ("{1}{U}{U}: This creature gains shroud until
   end of turn" on Armored Guardian does not give it shroud). */
function _hasKeywordAbility(abilities, keyword) {
  const re = new RegExp('^' + keyword + '\\b(?!\\s*[:\u2014])', 'i');
  return abilities.some(a => {
    const line = String(a).trim();
    if (/[:"\u201c]/.test(line.replace(/\(.*$/, '')) || /^(?:when|whenever|at|as long as|if)\b/i.test(line)) return false;
    return line.replace(/\s*\(.*$/, '').split(/,\s*/).some(part => re.test(part.trim()));
  });
}

function _targetPickerName(t, fs, withPlayer) {
  let name = (fs?.copySource ? _stateName(fs, t) + ' (copy)' : t.name) + (t.label ? ' ' + t.label : '');
  if (withPlayer && Battlefield.players.length > 1 && t.owner) name += ` [${Battlefield.getPlayerName(t.controller || t.owner)}]`;
  return name;
}

/* The permanents a source's target picker offers, in the order the picker lists them.

   opts.kind is 'single' | 'multi' | 'slotted' | 'modal' (see getTargetPickerKind), with
     opts.slotIndex  for 'multi'   - which of the "up to N" pickers (0-based),
     opts.slot       for 'slotted' - which target slot,
     opts.modeIndex  for 'modal'   - which modal mode, and opts.slotIndex which of its targets
                     when the mode takes more than one (picker.modeMaxTargets).
   Returns { blocked } when the picker is replaced by a message (CR 704.5p), otherwise
   { candidates: [{ id, perm, state, displayName }], currentTarget, currentTargets, isNonTargeting,
     isAttached }. displayName is not HTML-escaped. */
function getTargetCandidates(sourceId, opts) {
  opts = opts || {};
  switch (opts.kind || 'single') {
    case 'multi': return Battlefield.effects.some(e => e.sourceId === sourceId && e._attachMany)
      ? _attachManyCandidates(sourceId, opts.slotIndex || 0) : _multiTargetCandidates(sourceId, opts.slotIndex || 0);
    case 'slotted': return _slottedTargetCandidates(sourceId, opts.slot || 0);
    case 'modal': return _modalTargetCandidates(sourceId, opts.modeIndex, opts.slotIndex);
    default: return _singleTargetCandidates(sourceId);
  }
}

/* An Aura that has "Enchant <type> card in a graveyard" (Animate Dead, Dance of the Dead,
   Spellweaver Volute) is on a card in a graveyard, never on a permanent, for as long as it has
   that ability: its list is the graveyard cards of that type ("your graveyard": its controller's
   only; "an opponent's": the others'). Once its "When this Aura enters …" trigger is fired and
   takes the ability away, the list is the battlefield's again. A candidate's id is
   "gy:<playerId>:<index>", set with Battlefield.setGraveyardEnchant; its perm is
   { name, label: null, card }. Returns null for any other source. */
const _ENCHANT_GRAVEYARD_CARD_RE = /^enchant\s+(.+?)\s+card\s+in\s+(a|your|an opponent's)\s+graveyard\.?$/i;
function _graveyardEnchantCandidates(sourceId) {
  const perm = Battlefield.getPermById(sourceId);
  if (!perm || perm.isManualEffect || perm.isSpell || !(perm._copied ? perm._copied.card.subtypes : perm.printedSubtypes || []).includes('Aura')) return null;
  const fs = Battlefield.getAllFinalStates().get(sourceId);
  const line = ((fs && fs.abilities) || []).map(a => String(a).trim().match(_ENCHANT_GRAVEYARD_CARD_RE)).find(Boolean);
  if (!line) return null;
  const auraRestriction = (_enchantOf(perm, fs) || {}).types;
  const ctrl = perm.controller || perm.owner || Battlefield.activePlayerId;
  const whose = line[2].toLowerCase();
  const current = Battlefield.getGraveyardEnchant(sourceId);
  const currentTarget = current ? `gy:${current.playerId}:${current.index}` : '';
  const candidates = [];
  for (const pl of Battlefield.players) {
    if (whose === 'your' && pl.id !== ctrl) continue;
    if (whose !== 'your' && whose !== 'a' && pl.id === ctrl) continue;
    (pl.graveyard || []).forEach((card, idx) => {
      const face = _resolveCardFace(card, 0);
      const tl = parseTypeLine(face.type_line || card.type_line || '');
      const state = { types: tl.types, supertypes: tl.supertypes, subtypes: tl.subtypes,
        colors: face.colors || card.colors || [], isAllCreatureTypes: false };
      if (auraRestriction && !auraRestriction(state)) return;
      const name = face.name || card.name;
      candidates.push({ id: `gy:${pl.id}:${idx}`, perm: { name, label: null, card }, state,
        displayName: `${name} (${Battlefield.getPlayerName(pl.id)}'s graveyard)` });
    });
  }
  return { candidates, currentTarget, currentTargets: currentTarget ? [currentTarget] : [], isNonTargeting: false, isAttached: false, inGraveyard: true };
}

// The id of the one permanent an Aura with "Enchant … put onto the battlefield with this Aura"
// may be on, or null when that line is absent or it returned nothing still on the battlefield.
function _putOntoBattlefieldWithAuraOnly(perm) {
  if (!perm || !perm._returnedPermId || !Battlefield.getPermById(perm._returnedPermId)) return null;
  const fs = Battlefield.getAllFinalStates().get(perm.id);
  return ((fs && fs.abilities) || []).some(a => /^enchant\s+.+?\s+put\s+onto\s+the\s+battlefield\s+with\s+this\s+\w+\.?$/i.test(String(a).trim()))
    ? perm._returnedPermId : null;
}

/* The picker for one target: the only one that knows about opponent/you-control restrictions,
   Auras and Equipment, and "choose" selections that do not target. */
function _singleTargetCandidates(sourceId) {
  const inGraveyard = _graveyardEnchantCandidates(sourceId);
  if (inGraveyard) return inGraveyard;
  const sourcePerm = Battlefield.getPermById(sourceId);
  if (_isNoAuraNow(sourcePerm, Battlefield.getAllFinalStates().get(sourceId))) return { candidates: [], currentTarget: '', currentTargets: [] };
  // "Enchant creature put onto the battlefield with this Aura" (Animate Dead, Dance of the Dead,
  // once fired): only the creature it returned (_returnedPermId, set by _returnGraveyardEnchanted),
  // while that is on the battlefield. Fired with no graveyard card picked, nothing was returned
  // and the usual list stands.
  const putOntoOnly = _putOntoBattlefieldWithAuraOnly(sourcePerm);
  // (An effect pinned to the ability's own source is not the one the picker sets: "This creature
  // and another target creature each get +1/+0" — Deadly Dancer.)
  const current = Battlefield.effects.find(e => e.sourceId === sourceId && e.scope === 'targeted' && !e.selfTarget && !e._isCounterEffect && !e.disabled && !e._sourceHalf)
    || Battlefield.effects.find(e => e.sourceId === sourceId && e.scope === 'targeted' && !e.selfTarget && !e._isCounterEffect && !e.disabled)
    || Battlefield.effects.find(e => e.sourceId === sourceId && e.scope === 'targeted' && !e.selfTarget && !e._isCounterEffect);
  const currentTarget = current?.targetId || '';
  // If ANY targeted effect from this source requires an opponent's permanent, apply that filter.
  // We scan all effects (not just `current`) because haste/untap effects parsed before the
  // CONTROL effect may be found first by the `current` finder, hiding the flag.
  // (Not a switched-off effect: another mode of a modal spell than the one picked.)
  const opponentControlRequired = Battlefield.effects.some(e =>
    e.sourceId === sourceId && e.scope === 'targeted' && !e.selfTarget && !e.disabled && e.opponentControlRequired)
    || !!(sourcePerm?._opponentControlRequired);
  const youControlRequired = Battlefield.effects.some(e =>
    e.sourceId === sourceId && e.scope === 'targeted' && !e.selfTarget && !e.disabled && e.youControlRequired)
    || !!(sourcePerm?._youControlRequired);
  const sourceCtrl = sourcePerm?.controller || sourcePerm?.owner || Battlefield.activePlayerId;
  // Who controls a candidate is judged as the spell was cast or the ability fired, like its other
  // words: "Untap target creature an opponent controls and gain control of it" (Ray of Command,
  // Power of Persuasion) left the creature it took out of its own list.
  const _castStatesForCtrl = _castTimeStates(sourcePerm);
  const ctrlOf = (p) => {
    const st = _castStatesForCtrl && _castStatesForCtrl.get(p.id);
    return (st && st.controller) || p.controller || p.owner || 'player_0';
  };
  // Exclude non-top mutate stack members — a stack is one target (only the top is selectable)
  const targets = Battlefield.permanents.filter(p => {
    // (An emblem is no permanent, CR 114.4: never a target, though its pseudo-permanent is in the list.)
    if (!_isPermanent(p, sourceId) || p.id === sourceId) return false;
    // "another" restriction: exclude the ability's source permanent itself (e.g. Arahbo can't target itself)
    if (sourcePerm?._excludeAbilitySource && sourcePerm.abilitySourceId && p.id === sourcePerm.abilitySourceId) return false;
    if (_isAttachedOfAbilitySource(sourcePerm, p.id)) return false;
    const stack = Battlefield.getStack(p.id);
    if (stack && stack.length >= 2 && stack[0] !== p.id) return false;
    // Spell effects only affect permanents that existed before the spell (earlier timestamp),
    // but always include a permanent that is already the current target — targeting persists
    // even if the card is later moved to a timestamp after the spell.
    if (sourcePerm && (sourcePerm.isManualEffect || sourcePerm.isSpell) && !_cameBefore(p, sourcePerm) && p.id !== currentTarget) return false;
    // "target creature an opponent controls" — exclude permanents the source's controller controls
    // (Unless it is the current target, as with the timestamp rule above: "I — … target creature an
    // opponent controls. … gain control of that creature" (The Wrath of Khan) is on the board with
    // no snapshot of when it was picked, so once taken the creature is its controller's, and it
    // left its own list.)
    if (opponentControlRequired && ctrlOf(p) === sourceCtrl && p.id !== currentTarget) return false;
    // "enchant creature you control" — exclude permanents controlled by opponents
    if (youControlRequired && ctrlOf(p) !== sourceCtrl && p.id !== currentTarget) return false;
    return true;
  });


  // Get spell target restriction (from "target creature" parsing)
  const firstRestriction = current?.targetRestriction
    || Battlefield.effects.find(e => e.sourceId === sourceId && e.targetRestriction && !e.disabled)?.targetRestriction
    || Battlefield.effects.find(e => e.sourceId === sourceId && e.targetRestriction)?.targetRestriction;
  // Every targeted effect of a one-target source is about that same target, so each one's
  // restriction applies. "Gain control of target creature with power 3 or less … It gains haste"
  // (Smelt-Ward Ignus): the haste effect, found first, only knows "creature".
  const sharedRestrictions = [...new Set(Battlefield.effects
    .filter(e => e.sourceId === sourceId && e.scope === 'targeted' && !e.selfTarget && !e._isCounterEffect &&
      !e.disabled && e.targetRestriction)
    .map(e => e.targetRestriction))];
  const spellRestriction = sharedRestrictions.length >= 2
    ? (st, states, ctrl, src) => sharedRestrictions.every(r => r(st, states, ctrl, src))
    : firstRestriction;

  // Check if this is an equipment source (requires creature target)
  const isEquipment = Battlefield.effects.some(e => e.sourceId === sourceId && e.requiresCreatureTarget);

  // Use final computed states for validation so copies/tokens show correctly
  const finalStates = Battlefield.getAllFinalStates();
  // What its "Enchant …" line lets it be on, as it reads now
  const enchant = _enchantOf(sourcePerm, finalStates.get(sourceId));
  const auraRestriction = enchant ? enchant.types : null;
  const auraTargetRestriction = enchant ? enchant.words : null;
  // For spells / triggered / activated abilities, prefer the snapshot captured at fire/cast time
  // so target restrictions are checked against what each candidate WAS, not what it is now.
  const snapStates = _castTimeStates(sourcePerm);
  const lookupState = (id) => (snapStates && snapStates.has(id)) ? snapStates.get(id) : finalStates.get(id);

  // CR 704.5p: If this equipment is currently a creature, it can't equip
  // (unless it has reconfigure, which makes it lose creature type upon equipping).
  if (isEquipment) {
    const sourceFs = finalStates.get(sourceId);
    const sourceTypes = sourceFs ? (sourceFs.types || []) : (sourcePerm?.printedTypes || []);
    if (sourceTypes.includes('Creature') && !(sourceFs ? (sourceFs.abilities || []) : []).some(a => /\breconfigure\b/i.test(a))) {
      return { blocked: 'This Equipment is currently a creature and cannot equip. (Rule 704.5p)' };
    }
  }

  // An Equipment is shown with this picker when it has no Equip or Reconfigure line (with one it
  // gets the Equip pop-up, getEquipCandidates). Its list is then what its own attach abilities
  // allow ("{1}: Attach this Equipment to target creature an opponent controls" — Bloodthirsty
  // Blade: the opponents' creatures; "+1: Attach this Equipment to up to one target creature you
  // control" — Luxior), with the Equip ability's "creature you control" (CR 702.6a) when it has
  // one, and any creature (CR 301.5c) when it has neither. What it is attached to now stays listed,
  // whatever put it there (Magnetic Theft, Brass Squire).
  let equipIsYours = false, attachRestrictions = null;
  if (isEquipment) {
    const fsSrc = finalStates.get(sourceId);
    const activated = Battlefield.extractActivatedAbilities(fsSrc ? (fsSrc.abilities || []) : (sourcePerm?.printedAbilities || []));
    equipIsYours = activated.some(a => a.isEquip || a.isReconfigure);
    if (!equipIsYours) {
      const names = sourcePerm ? [sourcePerm.name, sourcePerm.name.split(',')[0]].filter(n => n && n.length > 2) : [];
      const selfRe = new RegExp('\\battach\\s+(?:it|this\\s+[a-z]+|~' + names.map(n => '|' + n.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('') + ')\\s+to\\s+(?:up to one\\s+)?(target\\s+[^.;]+)', 'i');
      const fns = [];
      for (const a of activated) {
        const m = String(a.effectText || a.fullText || '').match(selfRe);
        if (!m) continue;
        const built = buildAppliesToFromText(m[1].trim());
        if (built && built.isSpellTarget && built.fn) fns.push(built.fn);
      }
      if (fns.length) attachRestrictions = fns;
    }
  }

  // Check if this is a non-targeting selection (from "it" pronoun conversion).
  // These abilities don't actually target, so they bypass shroud/hexproof.
  const isNonTargeting = sourcePerm && sourcePerm._nonTargetingSelection;

  // Check if this is a reconfigure card that currently has a target (is attached)
  const isReconfigure = isEquipment && sourcePerm && (sourcePerm.oracleText || '').toLowerCase().includes('reconfigure');
  const isAttached = isReconfigure && currentTarget;

  // "Attach this Equipment to it" (Sai of the Shinobi): the creature is not targeted, but the Equipment or Aura has to be able to go on it.
  const attaches = isNonTargeting && Battlefield.effects.some(e => e.sourceId === sourceId && e._attachMarker === 'attach')
    ? Battlefield.getPermById(sourcePerm.abilitySourceId) : null;

  const candidates = [];
  for (const t of targets) {
    const fs = lookupState(t.id);
    const tState = _pickerState(fs, t);
    if (attaches && t.id !== currentTarget && !_canBeAttachedTo(attaches, t, lookupState, snapStates || finalStates)) continue;
    const validAura = !auraRestriction || auraRestriction(tState);
    const tCtrlForEquip = t.controller || t.owner || 'player_0';
    const validEquip = !isEquipment || t.id === currentTarget || (tState.types.includes('Creature') &&
      (!equipIsYours || tCtrlForEquip === sourceCtrl) &&
      (!attachRestrictions || attachRestrictions.some(r => r(_restrictionState(tState, fs, t), finalStates, sourceCtrl))));
    const validSpell = !spellRestriction || spellRestriction(_restrictionState(tState, fs, t), snapStates || finalStates, sourceCtrl, sourceId);
    // Shroud/hexproof prevent being targeted — but non-targeting selections bypass them
    // (What is picked already stays in the list, though it has become no target since, by the very Aura on it for one: Canopy Cover, CR 608.2b.)
    const cantTarget = !isNonTargeting && t.id !== currentTarget && !!_targetStop(t, fs, finalStates.get(sourceId), sourcePerm, sourceCtrl);
    // CR 702.16 — protection: skip if target is protected from this source.
    // Auras/equipment ALWAYS check (attachment counts); other non-targeting selections bypass.
    const isAttachment = !!auraRestriction || isEquipment;
    const checkProtection = !isNonTargeting || isAttachment;
    const sourceFs = finalStates.get(sourceId);
    const isProtected = (checkProtection && (isAttachment || t.id !== currentTarget) && !!_isProtectedFromSource(fs || tState, sourceFs, sourcePerm, t)) ||
      (isAttachment && t.id !== currentTarget && !!_attachStop(fs, sourceFs, sourceId));
    // The rest of the Enchant line: colour, supertype, controller, tapped, "without flying" …
    // ("Enchant red or green creature", "Enchant creature you don't control" — buildEnchantTargetRestriction).
    const validAuraWords = !auraRestriction || ((!auraTargetRestriction ||
      auraTargetRestriction(_restrictionState(tState, fs, t), snapStates || finalStates, sourceCtrl)) &&
      (!(enchant && enchant.otherAura) || _hasOtherAuraAttached(t.id, sourceId, finalStates)));
    // Dual Aura+Equipment: accept if valid for either attachment type; otherwise AND both.
    const validAttach = (auraRestriction && isEquipment) ? ((validAura && validAuraWords) || validEquip) : (validAura && validAuraWords && validEquip);
    if (putOntoOnly && t.id !== putOntoOnly) continue;
    if ((validAttach && validSpell && !cantTarget && !isProtected) || (isEquipment && !equipIsYours && t.id === currentTarget)) {
      candidates.push({ id: t.id, perm: t, state: fs || tState, displayName: _targetPickerName(t, fs, true) });
    }
  }
  return { candidates, currentTarget, currentTargets: currentTarget ? [currentTarget] : [], isNonTargeting, isAttached };
}

/* What an Aura's "Enchant …" line lets it be on, as the line reads now: { types, words, otherAura }, or null for a permanent without one.
   The parser noted it on the permanent from its printed line; one that layer 3 changed is read again ("Enchant Forest" bent to "Enchant
   Island": Utopia Sprawl, the Genju, Mind Harness). */
function _enchantOf(perm, state) {
  if (!perm) return null;
  const printed = perm._auraRestriction || Battlefield.effects.find(e => e.sourceId === perm.id && e.auraRestriction)?.auraRestriction || null;
  const own = printed && { types: printed, words: perm._auraTargetRestriction || null, otherAura: !!perm._enchantNeedsOtherAura };
  // (So is the line of a permanent that is an Aura now and has none printed: a creature that came back as one, a Licid.)
  const becameAura = !own && state && (state.subtypes || []).includes('Aura');
  if (!state || !(state.oracleTextModified || becameAura)) return own;
  const line = (state.abilities || []).map(a => String(a).trim().match(/^enchant (.+?)\.?$/i)).find(Boolean);
  // (A changed text without the line - its text box exchanged for another's - says nothing here: the rules for that are the engine's.)
  if (!line || /^(?:player|opponent)$/i.test(line[1])) return own;
  const types = buildAuraRestriction(line[1]);
  return types ? { types, words: buildEnchantTargetRestriction(line[1]), otherAura: ENCHANT_OTHER_AURA_RE.test(line[1]) } : own;
}

/* Can an Aura or Equipment be attached to this permanent now (CR 301.5c, 303.4, 702.16c-d, 704.5p)? For an attaching that targets nothing
   ("attach this Equipment to it"), whose picker lists only what it can be attached to. `lookupState` gives a permanent's state by id. */
function _canBeAttachedTo(what, t, lookupState, states) {
  if (!what || !t || what.id === t.id) return false;
  const whatFs = lookupState(what.id), fs = lookupState(t.id);
  const tState = _pickerState(fs, t);
  const ctrl = what.controller || what.owner || 'player_0';
  const own = _restrictionState(tState, fs, t);
  const subtypes = whatFs ? (whatFs.subtypes || []) : (what.printedSubtypes || []);
  if ((whatFs ? (whatFs.types || []) : (what.printedTypes || [])).includes('Creature')
      && !((whatFs && whatFs.abilities) || []).some(a => /^reconfigure\b/i.test(String(a).trim()))) return false;
  const enchant = _enchantOf(what, whatFs);
  // (An Aura that enchants a player or a card in a graveyard goes on no permanent; one cast bestowed enchants a creature.)
  const offBoard = what._isEnchantPlayer || ((whatFs && whatFs.abilities) || []).some(a => _ENCHANT_GRAVEYARD_CARD_RE.test(String(a).trim()));
  const asAura = subtypes.includes('Aura') && !offBoard && (!enchant || enchant.types(tState))
    && (!Battlefield.getBestowTarget(what.id) || tState.types.includes('Creature'))
    && (!(enchant && enchant.words) || enchant.words(own, states, ctrl))
    && (!(enchant && enchant.otherAura) || _hasOtherAuraAttached(t.id, what.id, states));
  const onlyTo = _attachOnlyToRestriction(what);
  const asEquipment = subtypes.includes('Equipment') && (tState.types.includes('Creature') || _equipMayBeOnNonCreature(what, tState.types))
    && (!onlyTo || onlyTo(own, states, ctrl));
  return (asAura || asEquipment) && !_attachStop(fs, whatFs, what.id) && !_isProtectedFromSource(fs || tState, whatFs, what, t);
}

function _isEquipmentNow(permId) {
  const fs = Battlefield.getAllFinalStates().get(permId);
  return !!fs && (fs.subtypes || []).includes('Equipment');
}

/* Why a fired ability or spell does not attach the Aura or Equipment picked for it to where it would go (picks: Battlefield.
   _firedAttachPicks), in words for its row, or null when it does. Read off the board as it is, but "if it's a Warrior" (Resolute Strike) as
   the target was when the spell was cast. */
function _whyNotAttached(pseudo, picks, whatId = picks.what) {
  const what = Battlefield.getPermById(whatId), to = Battlefield.getPermById(picks.to);
  if (!what || !to) return null;
  const states = Battlefield.getAllFinalStates();
  const whatFs = states.get(what.id), fs = states.get(to.id);
  const whatName = _stateName(whatFs, what), toName = _stateName(fs, to);
  const only = picks.mark && picks.mark._attachIf;
  if (only && !_attachIfMet(pseudo, picks)) return _attachIfUnmet(picks);
  if (_canBeAttachedTo(what, to, id => states.get(id), states)) return null;
  const isAura = ((whatFs && whatFs.subtypes) || what.printedSubtypes || []).includes('Aura');
  if (!isAura && whatFs && (whatFs.types || []).includes('Creature') && !(whatFs.abilities || []).some(a => /^reconfigure\b/i.test(String(a).trim()))) return `${whatName} is a creature`;
  const protection = _isProtectedFromSource(fs || _pickerState(fs, to), whatFs, what, to);
  if (protection) return `${toName} has protection from ${String(protection.raw || protection.value).replace(/ until .*$/i, '')}`;
  const stop = _attachStop(fs, whatFs, what.id);
  if (stop) return `${toName} can't be ${stop.how} because of ${stop.by}`;
  if (!isAura && fs && !(fs.types || []).includes('Creature')) return `${toName} is not a creature`;
  return `${whatName} can't be attached to ${toName}`;
}
function _attachIfUnmet(picks) {
  const only = picks.mark._attachIf, to = Battlefield.getPermById(picks.to);
  return `${_stateName(Battlefield.getAllFinalStates().get(to.id), to)} is not ${only.state ? '' : /^[aeiou]/i.test(only.words) ? 'an ' : 'a '}${only.words}`;
}
function _attachIfMet(pseudo, picks) {
  const to = Battlefield.getPermById(picks.to), states = _castTimeStates(pseudo) || Battlefield.getAllFinalStates();
  const fs = states.get(picks.to) || Battlefield.getAllFinalStates().get(picks.to);
  return !!picks.mark._attachIf.fn(_restrictionState(_pickerState(fs, to), fs, to), states, pseudo.controller || pseudo.owner || 'player_0', pseudo.id);
}

/* A slot that is picked but not targeted (_notTargeted), so hexproof and shroud do not count: the creature that entered (Kemba, Kha
   Enduring), or "an Equipment you control" (Resolute Strike), which is chosen as the ability resolves, so off the board as it is now
   (Yuffie, Materia Hunter: the Equipment she just took). Once the other half is picked, only what can be attached. */
function _attachSlotAllows(pseudo, slotEff, t) {
  const picks = Battlefield._firedAttachPicks(pseudo);
  const states = Battlefield.getAllFinalStates(), lookup = id => states.get(id);
  if (slotEff._attachMarker === 'attach') {
    const fs = lookup(t.id);
    if (slotEff._attachRel) return picks.whats.length ? picks.whats.every(id => _attachRelAllows(pseudo, slotEff, id, t)) && picks.whats.some(id => _canBeAttachedTo(Battlefield.getPermById(id), t, lookup, states)) : !!fs;
    return fs && (fs.types || []).includes('Creature') && picks.whats.every(id => (picks.mark && picks.mark._attachMany) || _canBeAttachedTo(Battlefield.getPermById(id), t, lookup, states));
  }
  if (slotEff._attachedToSource) {
    // ("An Equipment that was attached to Zack Fair": known while he is there; once he is sacrificed, whoever plays it knows which.)
    const was = (pseudo._attach || []).find(r => r.what === t.id);
    if (Battlefield.getPermById(pseudo.abilitySourceId) && ((was && was.prev) || Battlefield._attachedTargetOf(t.id)) !== pseudo.abilitySourceId) return false;
  }
  if (!picks.to) return true;
  if (slotEff._attachIf && !_attachIfMet(pseudo, picks)) return false;
  return _canBeAttachedTo(t, Battlefield.getPermById(picks.to), lookup, states);
}

/* "… to another creature", "to another permanent with the same controller" (Simic Guildmage), "of that type" (Enchantment Alteration): how
   the permanent chosen compares with the one the Aura or Equipment is on, or was on before this ability moved it. */
function _attachRelAllows(pseudo, slotEff, whatId, t) {
  const rel = slotEff._attachRel, moved = (pseudo._attach || []).find(r => r.what === whatId);
  const host = moved ? moved.prev : Battlefield._attachedTargetOf(whatId);
  if (!rel.other || !host) return true;
  if (host === t.id) return false;
  const states = Battlefield.getAllFinalStates(), a = states.get(host), b = states.get(t.id);
  if (!a || !b) return true;
  if (rel.sameController && a.controller !== b.controller) return false;
  return !rel.types || rel.types.some(k => (a.types || []).includes(k) && (b.types || []).includes(k));
}

/* What a fired "attach all Equipment you control to this card" (Balan; Vulshok Battlemaster: anyone's) attaches: those on the battlefield
   as it resolves, each by its own rules. */
function _attachAllMembers(pseudo, marker) {
  const states = Battlefield.getAllFinalStates(), ctrl = pseudo.controller || pseudo.owner || 'player_0';
  return Battlefield.permanents.filter(p => {
    const fs = states.get(p.id);
    return fs && _isPermanent(p) && _cameBefore(p, pseudo) && marker.appliesTo(_restrictionState(_pickerState(fs, p), fs, p), states, ctrl, pseudo.id);
  }).map(p => p.id);
}

/* "Any number of [target] Equipment" (_attachMany): the list for the slotIndex-th pick. One picked in another list is not in this one.
   Targets are judged as the ability was fired, hexproof and all, and stay listed where they can't be attached (attachNote says why); a
   choice that targets nothing is made as it resolves, off the board as it is, among what can go on the permanent once that is known. */
function _attachManyCandidates(sourceId, slotIndex) {
  const pseudo = Battlefield.getPermById(sourceId);
  const picks = Battlefield._firedAttachPicks(pseudo), mark = picks.mark;
  const chosen = (mark.targetIds || []).filter(Boolean), currentTarget = chosen[slotIndex] || '';
  const ctrl = pseudo.controller || pseudo.owner || 'player_0';
  const finalStates = Battlefield.getAllFinalStates();
  const snapStates = mark._notTargeted ? null : _castTimeStates(pseudo);
  const lookup = (id) => (snapStates && snapStates.has(id)) ? snapStates.get(id) : finalStates.get(id);
  const to = picks.to && Battlefield.getPermById(picks.to);
  const allowed = !to || !mark._attachIf || _attachIfMet(pseudo, picks);
  const candidates = [];
  for (const t of Battlefield.permanents) {
    const current = t.id === currentTarget;
    if (!_isPermanent(t, sourceId) || (chosen.includes(t.id) && !current)) continue;
    const stack = Battlefield.getStack(t.id);
    if (stack && stack.length >= 2 && stack[0] !== t.id) continue;
    if (!_cameBefore(t, pseudo) && !current) continue;
    const fs = lookup(t.id), tState = _pickerState(fs, t);
    if (!current) {
      if (mark.targetRestriction && !mark.targetRestriction(_restrictionState(tState, fs, t), snapStates || finalStates, ctrl, sourceId)) continue;
      if (mark._notTargeted) {
        if (!allowed || (to && !_canBeAttachedTo(t, to, id => finalStates.get(id), finalStates))) continue;
      } else {
        if (_targetStop(t, fs, finalStates.get(sourceId), pseudo, ctrl)) continue;
        if (_isProtectedFromSource(fs || tState, finalStates.get(sourceId), pseudo, t)) continue;
      }
    }
    candidates.push({ id: t.id, perm: t, state: fs || tState, displayName: _targetPickerName(t, fs, true) });
  }
  return { candidates, currentTarget, currentTargets: chosen.slice(), isNonTargeting: !!mark._notTargeted, isAttached: false, pickLabel: mark._pickLabel };
}
/* How many lists to show for it: one for each pick and one more, while there is something left to pick. */
function _attachManyLists(sourceId, mark) {
  const n = (mark.targetIds || []).filter(Boolean).length;
  return n && !_attachManyCandidates(sourceId, n).candidates.length ? n : n + 1;
}

/* The one creature a fired "attach this Equipment to the … attacking alone" (Ancestral Katana) means, as the board was when it was
   fired, or null. */
function _attachGroupMember(pseudo, marker) {
  const states = _castTimeStates(pseudo) || Battlefield.getAllFinalStates();
  const what = Battlefield.getPermById(pseudo.abilitySourceId);
  const ctrl = pseudo.controller || pseudo.owner || 'player_0';
  const found = Battlefield.permanents.filter(p => {
    const fs = states.get(p.id);
    return fs && _isPermanent(p) && marker.appliesTo(_restrictionState(_pickerState(fs, p), fs, p), states, ctrl, pseudo.id);
  });
  return found.length === 1 && _canBeAttachedTo(what, found[0], id => states.get(id), states) ? found[0].id : null;
}

/* One of the "up to N target" pickers. A permanent already in this slot stays valid whatever its
   state now is; hexproof and shroud are checked, protection is not. */
function _multiTargetCandidates(sourceId, slotIndex) {
  const sourcePerm = Battlefield.getPermById(sourceId);
  // (The effects that are switched on, when any are: a modal spell's other modes have targets
  // and restrictions of their own.)
  const _allEffs = Battlefield.effects.filter(e => e.sourceId === sourceId && e.scope === 'targeted' && !e.selfTarget);
  const effs = _allEffs.some(e => !e.disabled) ? _allEffs.filter(e => !e.disabled) : _allEffs;
  const currentTargetIds = effs[0]?.targetIds || [];
  const targets = Battlefield.permanents.filter(p => {
    if (!_isPermanent(p, sourceId) || p.id === sourceId) return false;
    if (sourcePerm?._excludeAbilitySource && sourcePerm.abilitySourceId && p.id === sourcePerm.abilitySourceId) return false;
    if (_isAttachedOfAbilitySource(sourcePerm, p.id)) return false;
    const stack = Battlefield.getStack(p.id);
    if (stack && stack.length >= 2 && stack[0] !== p.id) return false;
    // Spell effects only affect permanents that existed before the spell (earlier timestamp),
    // but always include permanents that are already current targets — targeting persists
    // even if the card is later moved to a timestamp after the spell.
    // (Not for a pick made from the board as it is now — _pickFromLiveBoard, below.)
    // A spell too, as in the single and slotted pickers: the engine never applies a spell's
    // effect to a later permanent (effectAppliesToPerm), so listing one ("X target creatures
    // gain protection …" — Prismatic Boon) offered a pick that did nothing.
    if (sourcePerm && (sourcePerm.isManualEffect || sourcePerm.isSpell) && !sourcePerm._pickFromLiveBoard && !_cameBefore(p, sourcePerm) && !currentTargetIds.includes(p.id)) return false;
    return true;
  });
  const spellRestriction = effs.find(e => e.targetRestriction)?.targetRestriction;

  const finalStates = Battlefield.getAllFinalStates();
  const snapStates = _castTimeStates(sourcePerm);
  // "Whenever a creature attacks this turn, it gets …" (Song of Blood): the creatures attack
  // after the spell has resolved, so they are picked from those marked attacking now.
  const liveBoard = !!(sourcePerm && sourcePerm._pickFromLiveBoard);
  const lookupState = (id) => (!liveBoard && snapStates && snapStates.has(id)) ? snapStates.get(id) : finalStates.get(id);
  const isNonTargeting = sourcePerm && sourcePerm._nonTargetingSelection;
  const sourceCtrl = sourcePerm?.controller || sourcePerm?.owner || Battlefield.activePlayerId;

  const currentVal = currentTargetIds[slotIndex] || '';
  // Who controls a permanent is judged as the spell was cast or the ability fired, as in the single picker: "For each opponent, gain
  // control of up to one target creature that player controls" (Mass Mutiny) makes the creature picked in one picker yours.
  const ctrlOf = (p) => {
    const st = !liveBoard && snapStates && snapStates.get(p.id);
    return (st && st.controller) || p.controller || p.owner || 'player_0';
  };
  // "… target creature an opponent controls" / "that player controls" after "for each opponent" (Havoc Eater, Mass Mutiny): none of
  // the source's controller's permanents, as in the single picker (unless it is this picker's own pick).
  const opponentControlRequired = effs.some(e => e.opponentControlRequired) || !!(sourcePerm && sourcePerm._opponentControlRequired);
  // ("Target opponent chooses any number of creatures they control": the picked opponent's, none before one is picked. Oracle en-Vec.)
  const ofPicked = effs.some(e => e._ofPickedOpponent);
  // ("Target opponent gains control of any number of target permanents you control": Coveted Falcon.)
  const youControlRequired = effs.some(e => e.youControlRequired && e.type === EFFECT_TYPE.CONTROL);
  // "Each player puts a vow counter on a creature they control" (Promise of Loyalty), "For each opponent, goad up to one target
  // creature that opponent controls" (Havoc Eater; _onePickPerPlayer): a player whose permanent is picked in another of the pickers has
  // none left to offer in this one.
  const takenBy = new Set();
  if (sourcePerm && sourcePerm._onePickPerPlayer) {
    currentTargetIds.forEach((id, i) => {
      const p = i !== slotIndex && id ? Battlefield.getPermById(id) : null;
      if (p) takenBy.add(ctrlOf(p));
    });
  }
  // "Those players exchange control of those creatures" (Cultural Exchange): once two players' are picked, nobody else's.
  if (effs.some(e => e.params.swapAmongTargets)) {
    const two = new Set(currentTargetIds.filter((id, i) => id && i !== slotIndex).map(id => ctrlOf(Battlefield.getPermById(id) || {})));
    if (two.size > 1) for (const pl of Battlefield.players) if (!two.has(pl.id)) takenBy.add(pl.id);
  }
  // "… with total mana value 6 or less" (The Super Hero Civil War, _picksTotal): what the other pickers leave of it.
  const total = sourcePerm && sourcePerm._picksTotal;
  const amountOf = (id) => { const st = lookupState(id) || {}; return Number(total.of === 'mana value' ? st.manaValue : st[total.of]) || 0; };
  const left = total ? total.max - currentTargetIds.reduce((sum, id, i) => sum + (id && i !== slotIndex ? amountOf(id) : 0), 0) : 0;
  const candidates = [];
  for (const t of targets) {
    if (total && t.id !== currentVal && amountOf(t.id) > left) continue;
    if (t.id !== currentVal && takenBy.has(ctrlOf(t))) continue;
    if (opponentControlRequired && t.id !== currentVal && ctrlOf(t) === sourceCtrl) continue;
    if (ofPicked && ctrlOf(t) !== sourcePerm._targetOpponentPlayerId) continue;
    if (youControlRequired && t.id !== currentVal && ctrlOf(t) !== sourceCtrl) continue;
    const fs = lookupState(t.id);
    const tState = _pickerState(fs, t, liveBoard ? { traits: (fs && fs.traits) || t.traits || [] } : null);
    const valid = t.id === currentVal || !spellRestriction || spellRestriction(_restrictionState(tState, fs, t), snapStates || finalStates, sourceCtrl, sourceId);
    const cantTarget = !isNonTargeting && t.id !== currentVal && !!_targetStop(t, fs, finalStates.get(sourceId), sourcePerm, sourceCtrl);
    if (valid && !cantTarget) candidates.push({ id: t.id, perm: t, state: fs || tState, displayName: _targetPickerName(t, fs, true) });
  }
  return { candidates, currentTarget: currentVal, currentTargets: currentTargetIds.slice(), isNonTargeting, isAttached: false };
}

/* One target slot of a multi-sentence spell. Unlike the single picker it has no opponent/you-control
   rules and no non-targeting selections, but it does check protection. */
function _slottedTargetCandidates(sourceId, slot) {
  const sourcePerm = Battlefield.getPermById(sourceId);
  const slotEff = Battlefield.effects.find(e => e.sourceId === sourceId && e.scope === 'targeted' && !e.selfTarget && e._targetSlot === slot && !e.disabled);
  // (Juxtapose: the one of the greatest mana value, or those tied for it.)
  const trade = slotEff && slotEff.params.trade ? _tradeSide(slotEff) : null;
  const currentTarget = (trade ? trade.pick : slotEff?.targetId) || '';
  const sourceCtrl = sourcePerm?.controller || sourcePerm?.owner || Battlefield.activePlayerId;

  const targets = Battlefield.permanents.filter(p => {
    if (!_isPermanent(p, sourceId) || p.id === sourceId) return false;
    const stack = Battlefield.getStack(p.id);
    if (stack && stack.length >= 2 && stack[0] !== p.id) return false;
    return !(sourcePerm && (sourcePerm.isManualEffect || sourcePerm.isSpell) && !_cameBefore(p, sourcePerm) && p.id !== currentTarget);
  });

  const spellRestriction = slotEff?.targetRestriction || null;
  const finalStates = Battlefield.getAllFinalStates();
  const notTargeted = !!(slotEff && slotEff._notTargeted);
  const snapStates = notTargeted && (slotEff._attachMarker === 'attachment' || slotEff._pickNow) ? null : _castTimeStates(sourcePerm);
  const lookupState = (id) => (snapStates && snapStates.has(id)) ? snapStates.get(id) : finalStates.get(id);

  // (One of "up to two target creatures" of a Saga's chapter: _slotEachChapter.)
  const beside = !slotEff || slotEff._slotGroup === undefined ? [] : Battlefield.effects.filter(e => e.sourceId === sourceId && e._slotGroup === slotEff._slotGroup &&
    e._targetSlot !== slot && e.targetId).map(e => e.targetId);
  const seatOf = (id) => (finalStates.get(id) || {}).controller, seats = sourcePerm && sourcePerm._onePickPerPlayer ? beside.map(seatOf) : [];

  const candidates = [];
  for (const t of targets) {
    if (t.id !== currentTarget && (beside.includes(t.id) || seats.includes(seatOf(t.id)))) continue;
    if (slotEff && slotEff._excludeSourceTarget && t.id === sourcePerm.abilitySourceId) continue;
    if (trade && !trade.ids.includes(t.id)) continue;
    const fs = lookupState(t.id);
    const tState = _pickerState(fs, t);
    const validSpell = !spellRestriction || spellRestriction(_restrictionState(tState, fs, t), snapStates || finalStates, sourceCtrl, sourceId);
    if (notTargeted) {
      if (t.id === currentTarget || (validSpell && (slotEff._ruleObject || !slotEff._attachMarker || _attachSlotAllows(sourcePerm, slotEff, t)))) candidates.push({ id: t.id, perm: t, state: fs || tState, displayName: _targetPickerName(t, fs, true) });
      continue;
    }
    const cantTarget = t.id !== currentTarget && !!_targetStop(t, fs, finalStates.get(sourceId), sourcePerm, sourceCtrl);
    const sourceFs = finalStates.get(sourceId);
    const isProtected = t.id !== currentTarget && !!_isProtectedFromSource(fs || tState, sourceFs, sourcePerm, t);
    if (validSpell && !cantTarget && !isProtected) candidates.push({ id: t.id, perm: t, state: fs || tState, displayName: _targetPickerName(t, fs, true) });
  }
  // (A Saga's: which chapter's target it is.)
  const chapters = slotEff && !(sourcePerm && (sourcePerm.isManualEffect || sourcePerm.isSpell)) ? _chaptersOfEffect(slotEff) : null;
  return { candidates, currentTarget, currentTargets: currentTarget ? [currentTarget] : [], isNonTargeting: notTargeted, isAttached: false,
    pickLabel: chapters ? `Target (chapter ${_chapterWords(chapters)})` : notTargeted ? (slotEff._pickLabel || (slotEff._attachMarker === 'attach' ? 'Creature' : 'Equipment')) : null };
}

/* One active targeted mode of a modal spell (Twisted Reflection with Entwine). No
   protection check, and the player's name is not added to the permanent's. A mode with no
   targeted effect has no picker: { noEffect: true }. */
function _modalTargetCandidates(sourceId, modeIdx, slotIndex) {
  const sourcePerm = Battlefield.getPermById(sourceId);
  const allEffs = Battlefield.effects.filter(e => e.sourceId === sourceId && e.scope === 'targeted' && !e.selfTarget);
  const finalStates = Battlefield.getAllFinalStates();
  const snapStates = _castTimeStates(sourcePerm);
  const lookupState = (id) => (snapStates && snapStates.has(id)) ? snapStates.get(id) : finalStates.get(id);
  const isNonTargeting = sourcePerm && sourcePerm._nonTargetingSelection;
  const sourceCtrl = sourcePerm?.controller || sourcePerm?.owner || Battlefield.activePlayerId;
  const pickedNow = allEffs.filter(e => e.modalModeIndex === modeIdx).flatMap(e => [e.targetId, ...(e.targetIds || [])]);
  const targets = Battlefield.permanents.filter(p => {
    if (!_isPermanent(p, sourceId) || p.id === sourceId) return false;
    if (sourcePerm?._excludeAbilitySource && sourcePerm.abilitySourceId && p.id === sourcePerm.abilitySourceId) return false;
    if (_isAttachedOfAbilitySource(sourcePerm, p.id)) return false;
    const stack = Battlefield.getStack(p.id);
    if (stack && stack.length >= 2 && stack[0] !== p.id) return false;
    return !sourcePerm || !(sourcePerm.isManualEffect || sourcePerm.isSpell) || _cameBefore(p, sourcePerm) || pickedNow.includes(p.id);
  });

  const modeEff = allEffs.find(e => e.modalModeIndex === modeIdx);
  if (!modeEff) return { noEffect: true, candidates: [], currentTarget: '', currentTargets: [], isNonTargeting, isAttached: false };
  // One of the targets of a mode of up to N targets (Battlefield.setModalModeTarget's slotIndex).
  const multi = slotIndex !== undefined && slotIndex !== null;
  const currentTargetIds = multi ? (modeEff.targetIds || []).filter(Boolean) : [];
  const currentTarget = multi ? ((modeEff.targetIds || [])[slotIndex] || '') : (modeEff.targetId || '');
  const spellRestriction = modeEff.targetRestriction || null;
  const candidates = [];
  for (const t of targets) {
    const fs = lookupState(t.id);
    const tState = _pickerState(fs, t);
    const valid = t.id === currentTarget || !spellRestriction || spellRestriction(_restrictionState(tState, fs, t), snapStates || finalStates, sourceCtrl, sourceId);
    const cantTarget = !isNonTargeting && t.id !== currentTarget && !!_targetStop(t, fs, finalStates.get(sourceId), sourcePerm, sourceCtrl);
    if (valid && !cantTarget) candidates.push({ id: t.id, perm: t, state: fs || tState, displayName: _targetPickerName(t, fs, false) });
  }
  return { candidates, currentTarget, currentTargets: multi ? currentTargetIds : currentTarget ? [currentTarget] : [], isNonTargeting, isAttached: false };
}

/* ===== Equip / Reconfigure / Fortify ===== */

/* What an equip ability may be attached to, as words after "target": CR 702.6a "Equip" is "target
   creature you control" and "Equip [quality]" is "target [quality] creature you control" ("Equip
   legendary creature", "Equip Knight", "Equip creature token", "Equip commander"); a quality that
   names a card type is that type ("Equip planeswalker" - Luxior). CR 702.67a Fortify: "target land
   you control". CR 702.151a Reconfigure: "another target creature you control". A quality the card
   defines in its reminder text ("Equip worthy {1} (A creature is worthy if it's a legendary
   non-Villain that's red and/or white.)" - Mjolnir) is read from that definition. */
function _equipTargetWords(ability, isFortify, perm) {
  if (isFortify) return 'land';
  let q = ability && ability.equipQuality ? ability.equipQuality.trim() : '';
  if (!q) return 'creature';
  const def = String(((ability && ability.fullText) || '') + '\n' + ((perm && perm.scryfallData && (perm.scryfallData.oracle_text || (perm.scryfallData.card_faces || []).map(f => f.oracle_text || '').join('\n'))) || '')).replace(/’/g, "'").match(new RegExp('\\(an? (?:creature|permanent) is ' + q.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + " if it's an? ([^)]+?)\\.?\\)", 'i'));
  if (def) {
    // "legendary non-Villain that's red and/or white" -> "red or white legendary non-Villain".
    const m = def[1].match(/^(.+?) that's (.+)$/i);
    q = m ? m[2].replace(/\s+and\/or\s+/gi, ' or ') + ' ' + m[1] : def[1];
  }
  return /\b(?:creature|planeswalker|permanent|artifact|land|enchantment|battle)s?\b/i.test(q) ? q : q + ' creature';
}

/* "Konda's Banner can be attached only to a legendary creature", O-Naginata's "… to a creature
   with 3 or more power", Gate Smasher's "… with toughness 4 or greater" (CR 301.5c lets an
   Equipment's own text limit what it may be attached to): the words after "only to", read as
   "target <words>", or null. */
function _attachOnlyToRestriction(perm) {
  const text = String((perm && perm.oracleText) || '');
  const m = text.match(/\bcan be attached only to an? ([^.\n]+?)\.?(?:\n|$|\.)/i);
  return m ? _equipTargetRestriction(m[1].trim()) : null;
}

const _equipRestrictionCache = new Map();
function _equipTargetRestriction(words) {
  if (_equipRestrictionCache.has(words)) return _equipRestrictionCache.get(words);
  let fn = null;
  try {
    const built = buildAppliesToFromText('target ' + words + ' you control');
    fn = built && built.fn && !built.isSelf ? built.fn : null;
  } catch (e) { fn = null; }
  _equipRestrictionCache.set(words, fn);
  return fn;
}

/* The permanents the Equip / Reconfigure / Fortify pop-up (openEquipModal) offers for the
   source's equip ability at abilityIdx (its index among the source's abilities; null: its first
   such ability). Returns { blocked } when the Equipment can't equip (an Equipment or
   Fortification that is a creature, unless it has reconfigure: CR 301.5c, 301.6, 704.5p),
   otherwise { candidates: [{ id, perm, state, displayName }], currentTarget, ability, abilityIdx,
   isFortify, isReconfigure, targetWords }. The ability targets (CR 702.6a), so the source itself,
   shroud and protection from the source (CR 702.16c) keep a permanent out; hexproof does not, as
   only permanents you control are listed. */
function getEquipCandidates(permId, abilityIdx) {
  const perm = Battlefield.getPermById(permId);
  const none = { candidates: [], currentTarget: null, ability: null, abilityIdx: null, isFortify: false, isReconfigure: false, targetWords: null };
  if (!perm) return none;
  const finalStates = Battlefield.getAllFinalStates();
  const sourceCtrl = perm.controller || perm.owner || Battlefield.activePlayerId;
  const sourceFs = finalStates.get(permId);
  const sourceTypes = sourceFs ? (sourceFs.types || []) : (perm.printedTypes || []);
  const sourceAbilities = sourceFs ? (sourceFs.abilities || []) : [];
  const activated = Battlefield.extractActivatedAbilities(sourceAbilities);
  const isEquipAb = (a) => a.isEquip || a.isFortify || a.isReconfigure;
  const ability = (abilityIdx == null ? activated.find(isEquipAb) : activated.find(a => a.index === abilityIdx && isEquipAb(a))) || null;
  const oracleText = (perm.oracleText || '').toLowerCase();
  const isFortify = ability ? !!ability.isFortify : oracleText.includes('fortify');
  const isReconfigure = ability ? !!ability.isReconfigure : oracleText.includes('reconfigure');
  const out = { ...none, ability, abilityIdx: ability ? ability.index : abilityIdx, isFortify, isReconfigure };

  const hasReconfigure = sourceAbilities.some(a => /^reconfigure\b/i.test(String(a).trim()));
  if (sourceTypes.includes('Creature') && !hasReconfigure) {
    return { ...out, blocked: isFortify
      ? 'This Fortification is currently a creature and cannot fortify a land. (Rules 301.6 and 704.5p)'
      : 'This Equipment is currently a creature and cannot equip another creature. (Rules 301.5c and 704.5p)' };
  }

  // The current target: the Equipment's own effects, or the synthetic tracker.
  const existingDirectEff = Battlefield.effects.find(e => e.sourceId === permId && e.requiresCreatureTarget && !e._isEquipTargetEff && !e.disabled);
  const existingSynth = Battlefield.effects.find(e => e.sourceId === permId && e._isEquipTargetEff);
  out.currentTarget = (existingDirectEff?.targetId || existingSynth?.targetId) || null;

  // For Aura-Equipment hybrids, the equip target must also satisfy the Enchant restriction.
  const auraRestriction = (_enchantOf(perm, sourceFs) || {}).types;
  const words = _equipTargetWords(ability, isFortify, perm);
  out.targetWords = words;
  const restriction = _equipTargetRestriction(words);
  const onlyTo = _attachOnlyToRestriction(perm);
  const typeWanted = isFortify ? 'Land' : 'Creature';

  for (const p of Battlefield.permanents) {
    if (!_isPermanent(p) || p.isSpell || p.id === permId) continue;
    const fs = finalStates.get(p.id);
    const tCtrl = p.controller || p.owner || 'player_0';
    if (tCtrl !== sourceCtrl) continue;
    const tState = {
      types: fs ? (fs.types || []) : (p.printedTypes || []),
      supertypes: fs ? (fs.supertypes || []) : (p.printedSupertypes || []),
      subtypes: fs ? (fs.subtypes || []) : (p.printedSubtypes || []),
      colors: fs ? (fs.colors || []) : (p.printedColors || []),
      isAllCreatureTypes: fs ? !!fs.isAllCreatureTypes : false,
    };
    if (restriction) {
      if (!restriction(_restrictionState(tState, fs, p), finalStates, sourceCtrl)) continue;
    } else if (!tState.types.includes(typeWanted)) continue;
    if (auraRestriction && !auraRestriction(tState)) continue;
    if (onlyTo && !onlyTo(_restrictionState(tState, fs, p), finalStates, sourceCtrl)) continue;
    // A mutated permanent is equipped as its top card.
    const stack = Battlefield.getStack(p.id);
    if (stack && stack.length >= 2 && stack[0] !== p.id) continue;
    if (_targetStop(p, fs, sourceFs, perm, sourceCtrl, null, 'activated')) continue;
    if (_isProtectedFromSource(fs || tState, sourceFs, perm, p) || _attachStop(fs, sourceFs, permId)) continue;
    out.candidates.push({ id: p.id, perm: p, state: fs || tState, displayName: _targetPickerName(p, fs, true) });
  }
  return out;
}

/* Why a card held over a permanent does nothing to it (ui-card-drag.js), as a sentence: what the board can't be is refused, and the reason
   said (Conor, 2026-12-28: a creature that is an Equipment is attached to nothing). null for a card that attaches to nothing and has no target. */
function whyNotOnto(srcId, tgtId) {
  const src = Battlefield.getPermById(srcId), tgt = Battlefield.getPermById(tgtId);
  if (!src || !tgt || !_isPermanent(tgt) || tgt.isSpell) return null;
  const states = Battlefield.getAllFinalStates(), srcFs = states.get(srcId), fs = states.get(tgtId);
  const name = _stateName(srcFs, src), on = _stateName(fs, tgt);
  const you = src.controller || src.owner || 'player_0', subs = (srcFs && srcFs.subtypes) || [];
  const equip = getEquipCandidates(srcId, null), isAura = subs.includes('Aura');
  const copies = Battlefield.effects.some(e => e.sourceId === srcId && e.type === EFFECT_TYPE.COPY && !(e.params && (e.params.copyFromExiledCard || e.params.copiesAbilitySource || e.params.massCopy)));
  const text = _textChangeEffect(srcId), kind = getTargetPickerKind(srcId, srcFs);
  const picks = !!(kind && kind.kind !== 'none') || !!(text && !['color_global', 'exchange_text', 'volrath_text'].includes(text.params.changeType));
  const asEquip = !!equip.ability || (!!equip.blocked && (subs.includes('Equipment') || subs.includes('Fortification')));
  if (!asEquip && !isAura && !src.hasBestow && !src.hasMutate && !copies && !picks) return null;
  if (asEquip && equip.blocked) return equip.blocked;
  if (isAura && (srcFs.types || []).includes('Creature')) return `${name} is a creature now, and an Aura that is a creature can't be attached to anything. (Rules 303.4d and 704.5p)`;
  if (Battlefield._attachedTargetOf(srcId) === tgtId) return `${name} is attached to ${on} already.`;
  const targeted = Battlefield.effects.some(e => e.sourceId === srcId && (e.targetId === tgtId || (e.targetIds || []).includes(tgtId)));
  if (targeted && !asEquip && !isAura) return `${on} is chosen for ${name} already.`;
  // What it may never be put on whatever is on the board, then what stops it here.
  const has = (tState, words) => { const fn = _equipTargetRestriction(words); return fn ? fn(_restrictionState(tState, fs, tgt), states, tgt.controller || tgt.owner || 'player_0') : true; };
  const tState = _pickerState(fs, tgt), whose = you === Battlefield.activePlayerId ? 'you control' : `${Battlefield.getPlayerName(you)} controls`;
  const a = (words) => (/^[aeiou]/i.test(words) ? 'an ' : 'a ') + words;
  if (asEquip) {
    if ((tgt.controller || tgt.owner || 'player_0') !== you || !has(tState, equip.targetWords)) return `${name} can be attached only to ${a(equip.targetWords)} ${whose}.`;
  } else if (isAura) {
    const enchant = _enchantOf(src, srcFs), line = ((srcFs && srcFs.abilities) || []).map(x => /^enchant (.+?)\.?$/i.exec(String(x).trim())).find(Boolean);
    const fits = enchant && enchant.types(tState) && (!enchant.words || enchant.words(_restrictionState(tState, fs, tgt), states, you)) && (!enchant.otherAura || _hasOtherAuraAttached(tgtId, srcId, states));
    if (line && !fits) return `${name} can enchant only ${_saidOfOther(/^(?:an?|another|one|two|your) /i.test(line[1]) ? line[1] : a(line[1]), you)}.`;
  } else if (src.hasMutate && !isAura && !copies) {
    if (!getMutateCandidates(srcId).some(p => p.id === tgtId)) return `${name} can mutate only onto a non-Human creature with the same owner.`;
  } else if (src.hasBestow && !copies && !(fs && (fs.types || []).includes('Creature'))) return `${name} can be bestowed only on a creature.`;
  const stop = _targetStop(tgt, fs, srcFs, src, you, null, asEquip ? 'activated' : undefined);
  if (stop) return `${on} ${/^can't /.test(stop) ? stop : 'has ' + stop}.`;
  const protection = _isProtectedFromSource(fs || tState, srcFs, src, tgt);
  if (protection) return `${on} has protection from ${String(protection.raw || protection.value).replace(/ until .*$/i, '')}.`;
  const kept = _attachStop(fs, srcFs, srcId, src.hasBestow && !isAura ? 'enchanted' : undefined);
  if (kept) return `${on} can't be ${kept.how} because of ${kept.by}.`;
  if (asEquip || isAura || src.hasBestow || src.hasMutate) return `${name} can't be attached to ${on}.`;
  return copies ? `${name} can't copy ${on}.` : `${on} is no target for ${name}.`;
}
/* Words with "you" in them, said of a player who is not the one looking. */
function _saidOfOther(words, playerId) { return playerId === Battlefield.activePlayerId ? words : _saidOfPlayer(words, Battlefield.getPlayerName(playerId)); }

/* What a card may mutate with (the Mutate pop-up and dragging, ui-card-drag.js): a non-Human creature its controller controls
   (CR 702.140b), not one of its own stack. */
function getMutateCandidates(permId) {
  const perm = Battlefield.getPermById(permId);
  if (!perm) return [];
  const own = Battlefield.getStack(permId) || [];
  const finalStates = Battlefield.getAllFinalStates();
  const you = perm.controller || perm.owner || 'player_0', owner = perm.owner || 'player_0';
  return Battlefield.permanents.filter(p => {
    if (p.isManualEffect || p.id === permId || own.includes(p.id)) return false;
    const fs = finalStates.get(p.id);
    const types = fs ? fs.types : p.printedTypes;
    const subtypes = fs ? fs.subtypes : (p.printedSubtypes || []);
    // ("With the same owner as this spell", whoever controls it: CR 702.140a.)
    return types.includes('Creature') && !subtypes.includes('Human') && (p.owner || 'player_0') === owner && !_targetStop(p, fs, finalStates.get(permId), perm, you, null, 'spell');
  }).map(p => ({ id: p.id, perm: p }));
}

/* What a card may be bestowed on (the Bestow pop-up and dragging): any other creature, a mutated one as its top card (CR 702.140),
   that it can target (shroud; an opponent's hexproof; protection, CR 702.16). */
function getBestowCandidates(permId) {
  const perm = Battlefield.getPermById(permId);
  if (!perm) return [];
  const finalStates = Battlefield.getAllFinalStates();
  const you = perm.controller || perm.owner || 'player_0';
  return Battlefield.permanents.filter(p => {
    if (p.isManualEffect || p.id === permId) return false;
    const fs = finalStates.get(p.id);
    const types = fs ? fs.types : (p.printedTypes || []);
    if (!types.includes('Creature')) return false;
    const stack = Battlefield.getStack(p.id);
    if (stack && stack.length >= 2 && stack[0] !== p.id) return false;
    if (_targetStop(p, fs, finalStates.get(permId), perm, you, null, 'spell')) return false;
    return !_isProtectedFromSource(fs, finalStates.get(permId), perm, p) && !_attachStop(fs, null, permId, 'enchanted');
  }).map(p => ({ id: p.id, perm: p }));
}

/* ===== Exchange control of two targets =====
   "Exchange control of target creature you control and target creature with power less than or
   equal to that creature's power an opponent controls" (Spawnbroker). The exchange-control modal
   (ui-modal-text-change.js) lists from getExchangeControlCandidates and warns with
   exchangeControlPairProblem, and the engine (effectAppliesToPerm) refuses a pair the latter says
   no to, so a pair set some other way (a saved board, a recipe) exchanges nothing either
   (CR 701.12b). Every rule is read off the board as the spell was cast or the ability fired, the
   live board only where the source has no snapshot. */

function _exchangeControlEffect(sourceId) {
  // (A modal spell has one per mode: "Exchange control of two target creatures / artifacts /
  // enchantments" — Shifting Grift. The picked mode's is the one not disabled.)
  const all = Battlefield.effects.filter(e => e.sourceId === sourceId && e.type === EFFECT_TYPE.CONTROL && e.params && e.params.exchangeControl);
  return all.find(e => !e.disabled) || all[0] || null;
}

/* The states of the board as a spell was cast or an ability fired, by live id, or null. */
function _castTimeStates(src) {
  return (src && (src._firedAtStates || src._castStates || (src._firedAtSnapshot && src._firedAtSnapshot.states))) || null;
}

/* The states of the board as the source was cast or fired (a Map by id), or null. */
function _exchangeControlSnapshot(sourceId) {
  const src = Battlefield.getPermById(sourceId);
  return _castTimeStates(src);
}

/* The permanent a fired ability comes from (CR 113.7), or the source itself. */
function _exchangeControlSourceCard(sourceId) {
  const src = Battlefield.getPermById(sourceId);
  return (src && (src.abilitySourceId || src.id)) || sourceId;
}

/* The player "you" means: the controller of the spell or ability. */
function _exchangeControlYou(sourceId) {
  const src = Battlefield.getPermById(sourceId);
  return (src && (src.controller || src.owner)) || Battlefield.activePlayerId;
}

const _EXCHANGE_CONTROLLER_WORDS = { you: 'one you control', opponent: 'one an opponent controls', notYou: "one you don't control", neither: 'one you neither own nor control' };

/* Whether slot 'a' or 'b' is a target of the spell or ability (params.exchangeTargeted, from
   _exchangeControlTargeted; an effect without it: both of two targets, B of "this … and target
   …"). Only a target is refused for shroud, hexproof or protection. */
function _exchangeControlSlotTargeted(effect, slot) {
  const t = effect.params.exchangeTargeted;
  if (t) return !!t[slot];
  return slot === 'b' || effect.params.exchangeMode === 'two_targets';
}

/* Who must control the permanent in slot 'a' or 'b': for two targets, the slot's own words
   (exchangeSlotRules); for "this creature and target creature an opponent controls" (Gilded
   Drake, Volatile Stormdrake) or "… target permanent you neither own nor control" (Conjured
   Currency), B's from the effect's flags. 'you' | 'opponent' | 'notYou' | 'neither' | null. */
function getExchangeControlSlotController(effect, slot) {
  const rules = effect.params.exchangeSlotRules;
  const rule = rules && (slot === 'a' ? rules.controllerA : rules.controllerB);
  if (rule) return rule;
  if (slot === 'b' && effect.params.exchangeMode === 'self_and_target') {
    if (effect.neitherOwnNorControl) return 'neither';
    if (effect.opponentControlRequired) return 'opponent';
  }
  return null;
}

/* What keeps the permanent in a targeted slot from being a target of the source, as a sentence,
   or null: shroud, hexproof when someone other than the source's controller controls it, or
   protection from the source (CR 702.18, 702.11, 702.16), as _singleTargetCandidates checks
   them; "hexproof from [quality]" only against a source of that quality (_hexproofFromSource).
   The source's state is read through stateOf as well, so the engine can ask during an
   evaluation (the snapshot) without evaluating the board again. */
function _exchangeControlTargetingProblem(effect, slot, st, you, perm, stateOf) {
  if (!st || !_exchangeControlSlotTargeted(effect, slot)) return null;
  const which = `Permanent ${slot.toUpperCase()}`;
  const srcPerm = Battlefield.getPermById(effect.sourceId) || null;
  // "Hexproof from activated and triggered abilities" (Volatile Stormdrake) stops Gilded Drake's trigger but not Switcheroo.
  const stop = _targetStop(perm || {}, st, stateOf(effect.sourceId), srcPerm, you, { get: (id) => stateOf(id) });
  if (stop) return /^can't/.test(stop) ? `${which} ${stop}.` : `${which} has ${stop} and cannot be targeted.`;
  if (srcPerm) {
    // A copy: _getStateProtection keeps what it finds on the state it is given.
    const prot = _isProtectedFromSource({ ...st }, stateOf(effect.sourceId), srcPerm, perm || null, { get: (id) => stateOf(id) });
    if (prot) return `${which} has ${_formatProtectionEntry(prot)} and cannot be targeted.`;
  }
  return null;
}
const _EXCHANGE_STAT_WORDS = { power: 'power', toughness: 'toughness', manaValue: 'mana value' };

/* What a target in slot 'a' or 'b' must be, as a filter on a _restrictionState, and the words
   for it: the slot's own type text when the parser split "target X and target Y" (Oko, Thief of
   Crowns' B is "creature with power 3 or less", Shrewd Negotiation's B "artifact or creature"),
   otherwise the effect's one targetRestriction for both. { fn, words } or null. */
const _exchangeSlotRestrictionCache = new Map();
function _exchangeControlSlotRestriction(effect, slot) {
  // "Exchange control of this artifact and target creature": A is the source, not a target.
  if (slot === 'a' && effect.params.exchangeMode !== 'two_targets') return null;
  const rules = effect.params.exchangeSlotRules;
  const text = rules && (slot === 'a' ? rules.typeA : rules.typeB);
  if (!text) return effect.targetRestriction ? { fn: effect.targetRestriction, words: null } : null;
  if (!_exchangeSlotRestrictionCache.has(text)) {
    const built = buildAppliesToFromText(text);
    _exchangeSlotRestrictionCache.set(text, built && built.fn && !built.isSelf
      ? { fn: (st) => built.fn(st), words: text } : null);
  }
  return _exchangeSlotRestrictionCache.get(text);
}

/* What is wrong with a target in slot 'a' or 'b' on its own (what it is, who controls it), or
   null. perm, when given, fills in what a state lacks (token, printed P/T). */
function _exchangeControlSlotProblem(effect, slot, st, you, perm) {
  if (!st) return null;
  const restriction = _exchangeControlSlotRestriction(effect, slot);
  if (restriction && !restriction.fn(_restrictionState(st, st, perm || {}))) {
    const w = restriction.words;
    return w ? `Permanent ${slot.toUpperCase()} must be ${/^[aeiou]/i.test(w) ? 'an' : 'a'} ${w}.`
      : `Permanent ${slot.toUpperCase()} is not a legal target.`;
  }
  const rules = effect.params.exchangeSlotRules;
  // Gauntlets of Chaos: B can share one of the named types with some A only if it has one.
  const among = slot === 'b' && rules && rules.shareTypesWithA;
  if (among && !(st.types || []).some(t => among.includes(t))) {
    return `Permanent B must be ${among.map(t => t.toLowerCase()).join(', ').replace(/, ([^,]+)$/, ', or $1')}.`;
  }
  const rule = getExchangeControlSlotController(effect, slot);
  if (!rule || !st.controller) return null;
  const owner = st.owner || (perm && perm.owner) || null;
  const ok = rule === 'you' ? st.controller === you
    : rule === 'neither' ? st.controller !== you && owner !== you
    : st.controller !== you;
  return ok ? null : `Permanent ${slot.toUpperCase()} must be ${_EXCHANGE_CONTROLLER_WORDS[rule]}.`;
}

/* What is wrong with exchanging aId and bId, as a sentence, or null. stateOf(id) gives a
   permanent's state, or null when it is not known (a rule needing it is then not checked); you
   is the source's controller. */
function exchangeControlPairProblem(effect, aId, bId, stateOf, you) {
  if (!effect || !aId || !bId) return null;
  if (aId === bId) return 'Cannot exchange with itself.';
  const p = effect.params;
  // "Two other target creatures" (Kitsune, Dragon's Daughter).
  if (p.exchangeOtherThanSource) {
    const card = _exchangeControlSourceCard(effect.sourceId);
    const cardPerm = Battlefield.getPermById(card);
    if (aId === card || bId === card) return `Neither permanent may be ${cardPerm ? cardPerm.name : 'the source'}.`;
  }
  const stA = stateOf(aId), stB = stateOf(bId);
  if (p.shareTypeRequired && stA && stB) {
    const typesA = new Set(stA.types || []);
    if (!(stB.types || []).some(t => typesA.has(t))) return 'These permanents do not share a card type.';
  }
  // "… that shares one of those types with it" (Gauntlets of Chaos): one of the types named
  // for A that A has.
  const among = p.exchangeSlotRules && p.exchangeSlotRules.shareTypesWithA;
  if (among && stA && stB) {
    const typesA = new Set((stA.types || []).filter(t => among.includes(t)));
    if (!(stB.types || []).some(t => typesA.has(t))) {
      return `Permanent B must share one of these types with permanent A: ${among.map(t => t.toLowerCase()).join(', ')}.`;
    }
  }
  if (p.differentPlayersRequired && stA && stB && stA.controller && stA.controller === stB.controller) {
    return 'These permanents must be controlled by different players.';
  }
  const permOf = (id) => Battlefield.getPermById(id) || null;
  const slotProblem = _exchangeControlSlotProblem(effect, 'a', stA, you, permOf(aId)) ||
    _exchangeControlSlotProblem(effect, 'b', stB, you, permOf(bId)) ||
    _exchangeControlTargetingProblem(effect, 'a', stA, you, permOf(aId), stateOf) ||
    _exchangeControlTargetingProblem(effect, 'b', stB, you, permOf(bId), stateOf);
  if (slotProblem) return slotProblem;
  const bound = p.exchangeSlotRules && p.exchangeSlotRules.boundByA;
  if (bound && stA && stB) {
    const v = stA[bound.refStat], x = stB[bound.stat];
    const ok = v != null && x != null &&
      (bound.less ? (bound.orEqual ? x <= v : x < v) : (bound.orEqual ? x >= v : x > v));
    if (!ok) {
      const num = (n) => (n != null ? ` (${n})` : '');
      return `Permanent B's ${_EXCHANGE_STAT_WORDS[bound.stat]}${num(x)} must be ${bound.less ? 'less' : 'greater'} than ` +
        `${bound.orEqual ? 'or equal to ' : ''}permanent A's ${_EXCHANGE_STAT_WORDS[bound.refStat]}${num(v)}.`;
    }
  }
  return null;
}

/* "You and target player exchange control of the creature you each control with the greatest mana value. Then exchange control of artifacts the same
   way." (Juxtapose; params.trade = { kind, side, step }): read off the board as the spell was cast, the second step on what the first left. A tie is
   its controller's choice (the effect's targetId), and with one of the two missing nothing is exchanged (CR 701.12a). */
function _tradeBoard(effect) {
  const src = Battlefield.getPermById(effect.sourceId), them = src && src._targetPlayerId, you = src && (src.controller || src.owner);
  const states = _castTimeStates(src), holder = new Map();
  if (!states || !them || them === you) return null;
  for (const p of Battlefield.permanents) {
    const st = states.get(p.id), stack = Battlefield.getStack(p.id);
    if (st && _isPermanent(p, src.id) && !(stack && stack[0] !== p.id)) holder.set(p.id, st.controller);
  }
  const tied = (kind, who) => {
    const own = [...holder].filter(([id, c]) => c === who && (states.get(id).types || []).includes(kind)).map(([id]) => id);
    const most = Math.max(...own.map(id => states.get(id).manaValue || 0));
    return own.filter(id => (states.get(id).manaValue || 0) === most);
  };
  const steps = [];
  for (const e of Battlefield.effects.filter(x => x.sourceId === src.id && x.params && x.params.trade && x.params.trade.side === 'you')) {
    const t = e.params.trade, other = Battlefield.effects.find(x => x.sourceId === src.id && x.params && x.params.trade && x.params.trade.step === t.step && x !== e);
    const sides = [[e, you], [other, them]].map(([x, who]) => { const ids = tied(t.kind, who); return { ids, pick: ids.includes(x.targetId) ? x.targetId : ids.length === 1 ? ids[0] : null }; });
    steps[t.step] = sides;
    const [mine, theirs] = sides.map(s => s.pick);
    if (mine && theirs) { holder.set(mine, them); holder.set(theirs, you); sides.done = { [mine]: them, [theirs]: you }; }
  }
  return steps;
}
/* The permanents one of its lists offers, and the one it has. */
function _tradeSide(effect) {
  const steps = _tradeBoard(effect), t = effect.params.trade;
  return (steps && steps[t.step][t.side === 'you' ? 0 : 1]) || { ids: [], pick: null };
}
/* Who controls a permanent once this effect has exchanged it, or null where it does not. */
function _tradeTo(effect, permId) {
  const steps = _tradeBoard(effect), t = effect.params.trade;
  if (!steps || !steps[t.step].done || steps[t.step][t.side === 'you' ? 0 : 1].pick !== permId) return null;
  return steps[t.step].done[permId];
}

/* The same check as the modal makes it: the source's snapshot where it holds the permanent,
   otherwise the live board (finalStates). */
function exchangeControlPairProblemFor(sourceId, aId, bId, finalStates) {
  const effect = _exchangeControlEffect(sourceId);
  if (!effect) return null;
  const snap = _exchangeControlSnapshot(sourceId);
  const live = finalStates || Battlefield.getAllFinalStates();
  return exchangeControlPairProblem(effect, aId, bId,
    (id) => (snap && snap.has(id)) ? snap.get(id) : (live.get(id) || null), _exchangeControlYou(sourceId));
}

/* The permanents the exchange-control modal offers for Permanent A (slot 'a') or Permanent B
   (slot 'b'; with aId, only those that make a legal pair with it). Each is
   { id, perm, state, displayName }. Only permanents on the board as the spell was cast or the
   ability fired are offered (a current pick stays), judged by their state then; a target with
   shroud, hexproof or protection from the source is not. "Exchange control of this creature and
   target creature …" (Gilded Drake) has only B, its A being the source. */
function getExchangeControlCandidates(sourceId, slot, aId) {
  const effect = _exchangeControlEffect(sourceId);
  if (!effect) return [];
  const selfMode = effect.params.exchangeMode === 'self_and_target';
  if (selfMode && slot === 'b' && !aId) aId = effect.params.exchangeSelfId || null;
  // "This creature and that spell" (Perplexing Chimera): the spell becomes a permanent after
  // the trigger, so B is not limited to the board it fired on.
  const laterOk = selfMode && slot === 'b' && !_exchangeControlSlotTargeted(effect, 'b');
  const finalStates = Battlefield.getAllFinalStates();
  const snap = _exchangeControlSnapshot(sourceId);
  const stateOf = (id) => (snap && snap.has(id)) ? snap.get(id) : (finalStates.get(id) || null);
  const you = _exchangeControlYou(sourceId);
  const current = slot === 'a' ? effect.params.exchangeTargetA : effect.params.exchangeTargetB;
  const otherThan = effect.params.exchangeOtherThanSource ? _exchangeControlSourceCard(sourceId) : null;
  const out = [];
  for (const t of Battlefield.permanents) {
    if (!_isPermanent(t) || t.isSpell) continue;
    if (t.id === otherThan) continue;
    const stack = Battlefield.getStack(t.id);
    if (stack && stack.length >= 2 && stack[0] !== t.id) continue;
    if (snap && !snap.has(t.id) && t.id !== current && !laterOk) continue;
    const fs = stateOf(t.id);
    const tState = _pickerState(fs, t);
    const rState = _restrictionState(tState, fs, t);
    const restriction = _exchangeControlSlotRestriction(effect, slot);
    if (restriction && !restriction.fn(rState, snap || finalStates, you)) continue;
    if (_exchangeControlSlotProblem(effect, slot, rState, you, t)) continue;
    if (_exchangeControlTargetingProblem(effect, slot, rState, you, t, stateOf)) continue;
    if (slot === 'b' && aId && exchangeControlPairProblem(effect, aId, t.id, stateOf, you)) continue;
    out.push({ id: t.id, perm: t, state: fs || tState, displayName: _targetPickerName(t, finalStates.get(t.id), true) });
  }
  return out;
}

/* A source's text-change effect: the one switched on (the picked mode of a modal spell, Spectral
   Shift: its other mode's would set the pop-up's kind of word), else the first. */
function _textChangeEffect(sourceId) {
  const effs = Battlefield.effects.filter(e => e.sourceId === sourceId && e.type === EFFECT_TYPE.TEXT_CHANGE);
  return effs.find(e => !e.disabled) || effs[0] || null;
}

/* The text-change pop-up's "Target Permanent" list (openStandardTextModal / openCreatureTypeModal
   in ui-modal-text-change.js): "Change the text of target spell or permanent by replacing …"
   (Sleight of Mind, Magical Hack, Artificial Evolution, Balduvian Shaman). The pop-up picks the
   target of every targeted effect of the source (setTextChangeConfig), so its list is the single
   picker's: the effect's targetRestriction, "you control", the source's Enchant restriction, and
   shroud, an opponent's hexproof and protection from the source (CR 702.18, 702.11, 702.16), which
   the pop-up's own list left out. */
function getTextChangeCandidates(sourceId) {
  const effect = _textChangeEffect(sourceId);
  if (!effect) return { candidates: [], currentTarget: '' };
  const r = _singleTargetCandidates(sourceId);
  if (r.blocked) return { candidates: [], currentTarget: effect.targetId || '' };
  // (A restriction kept in params, New Blood's "target creature", is read here as the pop-up read it.)
  const pr = effect.params && effect.params.targetRestriction;
  const candidates = pr ? r.candidates.filter(c => pr(c.state || createBaseState(c.perm))) : r.candidates;
  return { candidates, currentTarget: effect.targetId || '' };
}
