/* cards-parser-post.js — post-processing helpers for parseCardEffects:
   _parseGrantedGlobalAbilities, _parseSimpleKeywordList, _finalizeEffects.
   These run on the effect list AFTER the main regex loop. Pure functions of
   their arguments + module-level globals (Battlefield, EFFECT_TYPE, etc.). */

/* True if the permanent `carrierId` now gets `grantEff`, an ADD_ABILITY effect giving it a quoted ability. Asked of the grant itself (its target or
   filter, and its condition) and not of the carrier's abilities, so the order within layer 6 does not matter; `abilityText`, given from layer 7 on,
   says that the carrier must still have the ability. */
function _receivesGrant(carrierId, allStates, grantEff, abilityText) {
  const carrier = allStates && allStates.get(carrierId);
  if (!carrier || grantEff.disabled || !effectAppliesToPerm(grantEff, carrier, Battlefield.getPermById(carrierId), carrierId, allStates)) return false;
  const bare = (t) => t.toLowerCase().replace(/[.,]$/, '');
  return !abilityText || (carrier.abilities || []).some(a => bare(a) === bare(abilityText));
}

/* How many permanents with the quoted ability reach `state` by it ("Other commanders you control get +2/+2", Dancer's Chakrams; "Creature tokens you
   control get +2/+2", Inspiring Leader): each has the ability itself, so a boost applies once for each of them, and with none (the Equipment is on
   nobody) not at all. "You" and "other" are read from the permanent that has it (CR 109.5, 113.7). */
function _grantCarrierCount(state, allStates, grantEff, reach, other, abilityText) {
  if (!allStates) return 0;
  const reaches = (id) => {
    const carrier = allStates.get(id);
    return !!carrier && !(other && carrier === state) && reach(state, allStates, carrier.controller, id) && _receivesGrant(id, allStates, grantEff, abilityText);
  };
  if (grantEff.scope === 'targeted') return grantEff.targetId ? Number(reaches(grantEff.targetId)) : 0;
  let n = 0;
  for (const id of allStates.keys()) if (reaches(id)) n++;
  return n;
}

/* True if `state` is what a permanent with the ability of `grantEff` is attached to: "Equipped creature has flying" given to an Equipment (Rune of
   Flight) or "Equipped creature gets +2/+0" to a Clue (Armed with Proof). Read off the attachment links. With `boost`, the text of a +N/+N, only
   where the Equipment's own tracker does not read that boost already (_equipTrackerReadsBoost). */
function _wearsCarrierOfGrant(state, allStates, grantEff, boost) {
  const stateId = allStates && state.permId;
  if (!stateId) return false;
  const on = new Map();   // what is attached to it -> does its tracker read a boost
  for (const e of Battlefield.effects) if (e.targetId === stateId && !e.selfTarget && e.sourceId !== stateId && !e.disabled)
    on.set(e.sourceId, on.get(e.sourceId) || !!e._isEquipTargetEff);
  for (const [id, tracked] of on) {
    if (!_receivesGrant(id, allStates, grantEff, boost)) continue;
    if (!(boost && tracked && _equipTrackerReadsBoost(id) && _equipTrackerBoost([boost], 1).some(Boolean))) return true;
  }
  return false;
}

/* Helper: detect ADD_ABILITY effects whose ability text itself contains global effect
   patterns (boost or keyword grant), and generate real global effects from them.
   They work once for each permanent that has the ability (none while the Equipment is on nobody).
   Example: Dancer's Chakrams grants "Other commanders you control get +2/+2 and have lifelink"
   as an ability to the equipped creature. This generates a global MODIFY_PT + ADD_ABILITY. */
function _parseGrantedGlobalAbilities(permanent, effects, parseCondition) {
  const sid = permanent.id;
  const ts = permanent.timestamp;
  const cardName = permanent.name;
  const toAdd = [];
  let grantedFrom = 0, grantedBy = null;
  const tag = () => { for (; grantedFrom < toAdd.length; grantedFrom++) toAdd[grantedFrom]._grantedBy = grantedBy; };
  for (const eff of effects) {
    tag(); grantedBy = eff;
    // (A rule kept as a trait, "Can block creatures with shadow as though they didn't have shadow", is no ability: Aether Web.)
    if (eff.type !== EFFECT_TYPE.ADD_ABILITY || (eff.params && eff.params.traitOnly)) continue;
    const abilityText = (eff.params && eff.params.ability) || '';
    if (!abilityText || abilityText.length < 10 || !/\b(?:get[s]?|have|has|gain[s]?)\b/i.test(abilityText)) continue;
    // Only a static ability works by being there. A granted triggered or activated ability
    // ('"Whenever a creature you control enters, this creature gets +1/+1 until end of turn."',
    // Nurturing Presence; '"Sacrifice a creature: This creature gets +2/+1 …"', Fallen Ideal;
    // '"[+1]: Up to one target creature gets +2/+0 …"', Rowan's Talent) does nothing until it is
    // fired: the lazy filter match below took "Whenever …, this creature" for a group.
    if (/^\{/.test(abilityText) || /^(?:when|whenever|at)\b/i.test(abilityText) || /^[^."]*?:\s/.test(abilityText)) continue;
    // '"This creature gets +X/+0, where X is the number of creature cards in your graveyard."'
    // (Criminal Past) is read as "+1/+0 for each creature card in your graveyard".
    const boostText = _normalizeWhereXIs(abilityText);
    const boostInAbility = /^(.+?)\s+get[s]?\s+([+-]\d+)\/([+-]\d+)/i.exec(boostText);
    if (boostInAbility) {
      const filterText = boostInAbility[1].trim();
      // 'Sliver creatures you control have "This creature gets +1/+1 as long as you control a
      // Swamp."' (Sedge Sliver): the permanent with the ability gets it - the grant's target, or
      // for a grant to a group each permanent that now has the quoted text - and only while the
      // quote's own condition holds, read on that permanent ("you" is its controller). A rest
      // other than a condition ("for each …") or a condition that cannot be read gives nothing.
      if (/^this (?:creature|permanent|token)$/i.test(filterText) && (!eff.selfTarget || permanent.abilitySourceId)) {
        const rest = boostText.slice(boostInAbility[0].length).replace(/[.\s]+$/, '');
        const condM = /^\s+as long as\s+(.+)$/i.exec(rest);
        // "… for each creature card in your graveyard": counted for each permanent with the
        // ability, "your" being that permanent's controller (carrierCount). Its words are kept:
        // whose graveyard and which cards are read from them (_countInGraveyards).
        const forEachM = !condM && /^\s+for each\s+([^.;"]+)$/i.exec(rest);
        if (rest && !condM && !forEachM) continue;
        const quoteCond = condM ? (typeof parseCondition === 'function' ? parseCondition(condM[1]) : null) : null;
        if (condM && !quoteCond) continue;
        const carries = eff.scope === 'targeted'
          ? (p, allStates) => !!(allStates && eff.targetId && allStates.get(eff.targetId) === p)
          : (p) => (p.abilities || []).includes(abilityText);
        const grantCond = eff.scope === 'targeted' ? eff.asLongAsCondition : null;
        const params = { power: parseInt(boostInAbility[2]), toughness: parseInt(boostInAbility[3]) };
        if (forEachM) {
          const each = forEachM[1].trim();
          const isGraveyard = /\bgraveyards?\b/i.test(each);
          Object.assign(params, { basePower: params.power, baseToughness: params.toughness, forEachDesc: each,
            userAdjustable: isGraveyard, isGraveyardCount: isGraveyard, carrierCount: true });
        }
        toAdd.push({
          id: `${sid}_eff_granted_${toAdd.length}a`,
          layer: '7c', type: EFFECT_TYPE.MODIFY_PT,
          params,
          appliesTo: carries, scope: 'global', affectsSelf: true,
          sourceId: sid, sourceName: cardName, timestamp: ts,
          desc: `${filterText} gets ${boostInAbility[2]}/${boostInAbility[3]}${forEachM ? ' for each ' + forEachM[1].trim() : ''} (from granted ability). Applies to: the permanent with the ability`,
          asLongAsCondition: (quoteCond || grantCond)
            ? Object.assign((st, allStates) => (!grantCond || grantCond(st, allStates)) && (!quoteCond || quoteCond(st, allStates)),
              grantCond && grantCond._lasts ? { _lasts: true } : null)
            : undefined,
        });
        continue;
      }
      if (!filterReferencesPermanents(filterText)) continue;
      const built = buildAppliesToFromText(filterText);
      const desc = built.desc;
      let fn = built.fn;
      // "Equipped creature" / "enchanted creature": what a permanent with the ability is attached to (the filter itself takes anything, being made for
      // an effect of the attachment). Any other group: reached once by each permanent that has the ability.
      const _filterGatesAttachment = /\bequipped\b|\benchanted\b/i.test(filterText);
      const reach = built.fn || (() => true), other = /^(?:each\s+)?other\b/i.test(filterText);
      fn = _filterGatesAttachment ? (p, all, ctrl) => reach(p, all, ctrl) && _wearsCarrierOfGrant(p, all, eff, abilityText)
        : (p, all) => _grantCarrierCount(p, all, eff, reach, other, abilityText) > 0;
      const kwFn = _filterGatesAttachment ? (p, all, ctrl) => reach(p, all, ctrl) && _wearsCarrierOfGrant(p, all, eff)
        : (p, all) => _grantCarrierCount(p, all, eff, reach, other) > 0;
      toAdd.push({
        id: `${sid}_eff_granted_${toAdd.length}a`,
        layer: '7c', type: EFFECT_TYPE.MODIFY_PT,
        params: { power: parseInt(boostInAbility[2]), toughness: parseInt(boostInAbility[3]) },
        appliesTo: fn, scope: 'global', affectsSelf: false,
        sourceId: sid, sourceName: cardName, timestamp: ts,
        desc: `${filterText} get ${boostInAbility[2]}/${boostInAbility[3]} (from granted ability). ${desc}`,
        // (Two commanders under Inspiring Leader: +2/+2 twice.)
        _applyCount: _filterGatesAttachment ? undefined : (p, all) => _grantCarrierCount(p, all, eff, reach, other, abilityText),
      });
      const afterBoost = abilityText.substring(boostInAbility[0].length);
      const andHaveMatch = /\s+and\s+(?:have|has|gain|gains)\s+(.+)/i.exec(afterBoost);
      if (andHaveMatch) {
        const kwText = andHaveMatch[1].replace(/[,.]$/, '').trim();
        for (const kw of _parseSimpleKeywordList(kwText)) {
          toAdd.push({
            id: `${sid}_eff_granted_${toAdd.length}b`,
            layer: '6', type: EFFECT_TYPE.ADD_ABILITY,
            params: { ability: kw }, appliesTo: kwFn, scope: 'global', affectsSelf: false,
            sourceId: sid, sourceName: cardName, timestamp: ts,
            desc: `${filterText} have ${kw} (from granted ability). ${desc}`,
          });
        }
      }
      continue;
    }
    const haveInAbility = /^(.+?)\s+(?:have|has|gain|gains)\s+(.+)/i.exec(abilityText);
    if (haveInAbility) {
      const filterText = haveInAbility[1].trim();
      if (!filterReferencesPermanents(filterText)) continue;
      const built = buildAppliesToFromText(filterText);
      const desc = built.desc;
      let fn = built.fn;
      // As for the boost above: "Equipped creature has flying" granted to an Equipment (Rune
      // of Flight) reaches only the creature that Equipment is attached to.
      const _filterGatesAttachment = /^(?:equipped|enchanted)\s+\w+$/i.test(filterText);
      if (_filterGatesAttachment) {
        const innerFn = fn;
        fn = (p, allStates, effectCtrl) => innerFn(p, allStates, effectCtrl) &&
          _wearsCarrierOfGrant(p, allStates, eff);
      }
      let kwText = haveInAbility[2].replace(/[,.]$/, '').trim();
      const _bearerGrant = /^this (?:creature|permanent|token)$/i.test(filterText) && eff.scope === 'targeted' && !eff.selfTarget;
      // The quoted ability's own condition ('"This creature has hexproof as long as it's
      // untapped."' — Giant's Amulet) is read on the permanent with the ability: "it" is that
      // permanent. One that cannot be read gives nothing rather than an unconditional keyword.
      let quoteCond = null;
      if (_bearerGrant) {
        const condAt = kwText.search(/\s+as long as\s+/i);
        if (condAt >= 0) {
          const condText = kwText.slice(condAt).replace(/^\s+as long as\s+/i, '');
          kwText = kwText.slice(0, condAt).trim();
          quoteCond = typeof parseCondition === 'function' ? parseCondition(condText) : null;
          if (!quoteCond) continue;
        }
      }
      const grantedKws = _parseSimpleKeywordList(kwText);
      if (grantedKws.length === 0) continue;
      // 'Equipped creature … has "This creature has hexproof …"' (Giant's Amulet): "this creature"
      // is the one the grant is on - eff's target - and no other. Its self-reference filter let the
      // keyword reach every permanent on the board, attached or not.
      if (_bearerGrant) {
        const bearerFn = (p, allStates) => !!(allStates && eff.targetId && allStates.get(eff.targetId) === p);
        const grantCond = eff.asLongAsCondition;
        const cond = !quoteCond ? grantCond
          : grantCond ? Object.assign((st, allStates) => grantCond(st, allStates) && quoteCond(st, allStates),
            grantCond._lasts ? { _lasts: true } : null) : quoteCond;
        for (const kw of grantedKws) {
          toAdd.push({
            id: `${sid}_eff_granted_${toAdd.length}c`,
            layer: '6', type: EFFECT_TYPE.ADD_ABILITY,
            params: { ability: kw }, appliesTo: bearerFn, scope: 'global', affectsSelf: false,
            sourceId: sid, sourceName: cardName, timestamp: ts,
            desc: `${filterText} has ${kw} (from granted ability). Applies to: the permanent with the ability`,
            asLongAsCondition: cond,
          });
        }
        continue;
      }
      // A fired ability that gives one permanent the quoted ability ('This creature gains "Other
      // creatures you control have indestructible."' — Tenth District Hero): it works for as
      // long as that permanent has it, and "other" leaves that permanent out.
      const _firedGrant = !!permanent.abilitySourceId && eff.scope === 'targeted' && !_filterGatesAttachment;
      let _firedCond;
      if (_firedGrant) {
        const recipient = (allStates) => (allStates && eff.targetId) ? allStates.get(eff.targetId) : null;
        const innerFn = fn, isOther = /^(?:each\s+)?other\b/i.test(filterText);
        fn = (p, allStates, effectCtrl) => innerFn(p, allStates, effectCtrl) && !(isOther && recipient(allStates) === p);
        _firedCond = (state, allStates) => {
          const r = recipient(allStates);
          return !!(r && (r.abilities || []).includes(abilityText));
        };
      } else if (!_filterGatesAttachment) {
        const reach = fn || (() => true), other = /^(?:each\s+)?other\b/i.test(filterText);
        fn = (p, all) => _grantCarrierCount(p, all, eff, reach, other) > 0;
      }
      for (const kw of grantedKws) {
        toAdd.push({
          id: `${sid}_eff_granted_${toAdd.length}c`,
          layer: '6', type: EFFECT_TYPE.ADD_ABILITY,
          params: { ability: kw }, appliesTo: fn, scope: 'global', affectsSelf: false,
          sourceId: sid, sourceName: cardName, timestamp: ts,
          desc: `${filterText} have ${kw} (from granted ability). ${desc}`,
          asLongAsCondition: _firedCond,
        });
      }
    }
  }
  tag();
  effects.push(...toAdd);
}
/* A static ability one permanent was given counts from when the ability was given or from that permanent's own timestamp, whichever is later (CR
   613.7a): Colossus Hammer with Rune of Flight on it, then equipped, gets a new timestamp (613.7e), and what the Rune gave it comes after its own
   "loses flying". `effects` are the working copies of one evaluation. */
function _placeGranted(effects, permById) {
  for (const e of effects) {
    const bearer = e._grantedBy && e._grantedBy.scope === 'targeted' && e._grantedBy.targetId !== e.sourceId && permById.get(e._grantedBy.targetId);
    if (bearer && bearer.timestamp > e.timestamp) { e.timestamp = bearer.timestamp; e._afterOwn = true; }
  }
}

/* Simple keyword list parser for _parseGrantedGlobalAbilities. */
function _parseSimpleKeywordList(text) {
  const results = [];
  let rem = text.trim();
  rem = rem.replace(/"([^"]+)"/g, (_, inner) => { results.push(inner.trim()); return ''; });
  // Extract "hexproof from X" before splitting so "and" inside the qualifier isn't treated as a list separator.
  rem = rem.replace(
    /hexproof\s+from\s+(each\s+of\s+its\s+colors|(?:all|each)\s+\w+|\w+(?:\s+and\s+from\s+\w+)*)/gi,
    (m, qual) => { results.push(`Hexproof from ${qual.charAt(0).toUpperCase() + qual.slice(1).toLowerCase()}`); return ''; }
  );
  for (const part of rem.split(/,\s*|\s+and\s+/)) { const kw = _keywordItem(part); if (kw) results.push(kw); }
  return results;
}

/* Characteristic-defining abilities (CR 604.3): a static ability of the card that defines its own
   colour, subtypes or power and toughness, with no condition. Every CDA_PT is one (but a granted one,
   notCDA, CR 604.3a(4)), and the parser
   flags Changeling, "is all colors" and Angry Mob's fixed half itself; this flags the rest: "This
   card is colorless" (Ghostfire) and "This card is every creature type" (Mistform Ultimus). A CDA
   applies first in its layer (CR 613.3) and in every zone (computeZoneCardState). Then the printed
   lines they come from are kept on the permanent (_cdaAbilities) for the inspector's label. */
function _markCharacteristicDefining(effects, permanent) {
  if (!permanent || permanent.abilitySourceId || permanent.isTriggeredAbility || permanent.isActivatedAbility || permanent.isEmblem) return;
  const own = effects.filter(e => e.sourceId === permanent.id);
  for (const e of own) {
    if (e.isCDA || !e.selfTarget || e.targetId || e.asLongAsCondition || e.appliesToNonBattlefieldZones ||
        e.modalModeIndex !== undefined) continue;
    const p = e.params || {};
    const colour = e.layer === '5' && e.type === EFFECT_TYPE.SET_COLOR;
    const everyCreatureType = e.layer === '4' && e.type === EFFECT_TYPE.ADD_TYPE && p.gainsAllCreatureTypes &&
      !(p.types || []).length && !(p.subtypes || []).length && !(p.supertypes || []).length && !p.gainsAllLandTypes;
    if (colour || everyCreatureType) e.isCDA = true;
  }
  permanent._cdaAbilities = _cdaAbilityTexts(permanent.printedAbilities || [], own);
}

/* Which of a permanent's abilities each effect belongs to (`_line`): its line in the text that was read. An ability that has begun to apply goes on in
   the later layers though its source loses it, but only that ability (CR 613.6): Morophon's changeling applies in layer 4, and its "other creatures
   you control of the chosen type get +1/+1" is still gone once Dress Down has taken it. By where the effect was read, else by the words it shares
   with a line; the parts of a station symbol or a level are one ability (CR 711.2a, 722.2). Unknown is left out, and then counts as any of them. */
function _tellLines(effects, permanent, text, contentPos, branchLines) {
  if (!permanent || permanent.isSpell || permanent.abilitySourceId) return;
  const lines = text.split('\n'), words = lines.map(l => l.toLowerCase());
  if (lines.length < 2) return;
  const byGroup = new Map();
  for (const e of effects) {
    const block = /^(Station \d+\+|Level \d+[^:]*): /.exec(e.desc || '');
    if (block) e._line = block[1];
    else if (e._oraclePos !== undefined && contentPos) {
      const at = text.slice(0, contentPos(e._oraclePos)).split('\n').length - 1;
      e._line = branchLines && branchLines.has(at) ? branchLines.get(at) : at;
    }
    if (e._line !== undefined && e.abilityGroupId) byGroup.set(e.abilityGroupId, e._line);
  }
  for (const e of effects) {
    if (e._line === undefined && e.abilityGroupId) e._line = byGroup.get(e.abilityGroupId);
    if (e._line !== undefined) continue;
    const p = e.params || {}, said = (e.desc || '').split(' Applies to: ')[0].toLowerCase();
    if (p.addAllCreatureTypes || /every creature type|all creature types/.test(said)) {
      // (Not a token's changeling: Stalactite Dagger.)
      const at = [/^changeling\b|\b(?:is|are|have|has|gains?) (?:every creature type|all creature types)/, /\bchangeling\b|every creature type|all creature types/].map(re => words.findIndex(l => re.test(l))).find(n => n >= 0) ?? -1;
      if (at >= 0) { e._line = at; continue; }
    }
    const tokens = new Set([...(p.types || []), ...(p.subtypes || []), p.ability || '', ...(p.replaceWith || [])].join(' ').toLowerCase().split(/[^a-z0-9+/'-]+/)
      .concat(said.split(/[^a-z0-9+/'-]+/)).filter(w => w.length > 2 || /\d/.test(w)));
    if (p.power != null) tokens.add(`${p.power}/${p.toughness}`);
    const score = words.map(l => [...tokens].filter(t => new RegExp(`(?<![a-z0-9])${t.replace(/[+*/.]/g, '\\$&')}(?![a-z0-9])`).test(l)).length);
    // (A keyword says itself what it does: "Unleash: this creature can't block …".)
    const keyword = /^([A-Z][\w ]*): /.exec(e.desc || ''), named = keyword ? words.findIndex(l => l.startsWith(keyword[1].toLowerCase())) : -1;
    if (named >= 0) { e._line = named; continue; }
    // Lines that share as many words with it: the one about what it applies to (Joraga Warcaller, Blade of the Oni), then the one that has the most of
    // its words in a row ("White creatures you control have protection from black" and the other way round, Righteous War).
    let tied = words.map((_, i) => i).filter(i => score[i] === Math.max(...score) && score[i] > 0);
    const about = ((e.desc || '').split(' Applies to: ')[1] || '').toLowerCase().split(/[^a-z]+/).filter(w => w.length > 2 && w !== 'creature');
    const inRow = (l) => { const w = said.replace(/[^a-z0-9+/' -]+/g, '').split(' '); let most = 0; for (let i = 0; i < w.length; i++) while (l.includes(w.slice(i, i + most + 1).join(' ')) && i + most < w.length) most++; return most; };
    for (const more of [l => /^(?:enchanted|equipped|fortified) /.test(said) && /\b(?:enchanted|equipped|fortified) /.test(l) ? 1 : 0, l => about.filter(w => l.includes(w)).length, inRow]) {
      if (tied.length < 2) break;
      const n = tied.map(i => more(words[i])), top = Math.max(...n);
      tied = tied.filter((_, k) => n[k] === top);
    }
    if (tied.length === 1) e._line = tied[0];
    if (e._line !== undefined && e.abilityGroupId) byGroup.set(e.abilityGroupId, e._line);
  }
  for (const e of effects) if (e._line === undefined && byGroup.has(e.abilityGroupId)) e._line = byGroup.get(e.abilityGroupId);
}

/* Has the ability this effect belongs to applied in an earlier layer? `applied`: source → the abilities (`_line`) that have. */
function _abilityHasApplied(applied, effect) {
  const lines = applied && effect.sourceId && !effect._isCounterEffect && applied.get(effect.sourceId);
  return !!lines && (effect._line === undefined || lines.has(undefined) || lines.has(effect._line));
}

/* Each chapter of a Saga has its own targets (CR 714.2c): "II — … target creature you control. It becomes a legendary Spider Hero", "III —
   Target creature you control gains double strike" (Origin of Spider-Man) are two picks, and "It" is its own chapter's. A chapter of "up to
   two target creatures" beside another chapter's target has a picker for each of the two (_slotGroup: not the same permanent twice). */
function _slotEachChapter(effects) {
  // "I, II — Tap target creature …. It doesn't untap … for as long as you control this Saga" (Time of Ice): each of the two chapters has a
  // target, and the first one's effect is still there when the second resolves. (What lasts a turn is over by then: one list, the last chapter's.)
  for (const e of effects.slice()) {
    const cond = e.scope === 'targeted' && !e.selfTarget && e.modalModeIndex === undefined && !_isMarkerOnly(e) && e.asLongAsCondition;
    if (!cond || !cond._lasts || !cond._chapter || cond._chapter.length < 2) continue;
    const ofChapter = (n) => Object.assign((state, allStates) => !!allStates && Battlefield.chapterReached(e.sourceId, [n], allStates.get(e.sourceId)) && cond(state, allStates),
      cond, { _chapter: [n] });
    const [first, ...later] = cond._chapter;
    e.asLongAsCondition = ofChapter(first);
    for (const n of later) effects.push({ ...e, params: { ...e.params }, asLongAsCondition: ofChapter(n) });
  }
  const mine = effects.filter(e => e.scope === 'targeted' && !e.selfTarget && e.modalModeIndex === undefined && !e._attachMarker &&
    e.asLongAsCondition && e.asLongAsCondition._chapter);
  const lines = new Map();
  for (const e of mine) {
    const key = JSON.stringify(e.asLongAsCondition._chapter);
    lines.set(key, [...(lines.get(key) || []), e]);
  }
  // ("For each opponent, gain control of up to one target creature that player controls …. They gain haste": they are all that were picked, as on a
  // spell, _propagateMaxTargets. In the Darkness Bind Them.)
  for (const line of lines.values()) {
    const many = line.find(e => e.maxTargets > 1 && e.targetIds);
    for (const e of many ? line : []) if (!e.maxTargets && !_isMarkerOnly(e)) Object.assign(e, { maxTargets: many.maxTargets, targetIds: [] });
  }
  if (lines.size < 2) return;
  const inOrder = [...lines].sort((a, b) => JSON.parse(a[0])[0] - JSON.parse(b[0])[0]).map(l => l[1]);
  let next = 0;
  for (const line of inOrder) {
    const named = line.filter(e => !e._pronounTarget), own = named.length ? named : line;
    const slots = [...new Set(own.map(e => e._targetSlot))].sort((a, b) => a - b), first = next;
    for (const e of line) {
      const k = Math.max(0, slots.indexOf(e._targetSlot));
      const before = own.filter(x => (x._oraclePos || 0) <= (e._oraclePos || 0)).pop();
      e._newSlot = first + (own.includes(e) ? k : Math.max(0, slots.indexOf((before || own[0])._targetSlot)));
    }
    for (const e of line) { e._targetSlot = e._newSlot; delete e._newSlot; }
    next = first + slots.length;
    const many = Math.max(1, ...line.map(e => e.maxTargets || 1));
    if (many > 1 && slots.length === 1) {
      for (const e of line) {
        delete e.maxTargets; delete e.targetIds;
        e._slotGroup = first;
        for (let i = 1; i < many; i++) effects.push({ ...e, params: { ...e.params }, _targetSlot: first + i });
      }
      next = first + many;
    }
  }
}
function _finalizeEffects(effects, isEquipmentSource, permanent, oracleText, contentPos) {
  const _oracle = _nameSpellsPlayer(oracleText || '').toLowerCase();
  // 'has "Whenever you cast a noncreature spell, … damage to each opponent," and is a Wizard' (Black Mage's Rod): the comma is the
  // sentence's, not the granted ability's.
  for (const e of effects) {
    const p = e.params;
    if (e.type === EFFECT_TYPE.MODIFY_PT && /minus 1, whichever is smaller/.test(_oracle)) p.toughnessLeft = 1;
    if (/ring-bearing/i.test(e.desc || '')) e.desc = e.desc.replace(/ring-bearing permanents you control/gi, 'Your Ring-bearer');
    if (e.type === EFFECT_TYPE.ADD_ABILITY && /[a-z\d)],$/i.test(p.ability || '')) p.ability = p.ability.replace(/,$/, '.');
    // ("Protection From White", where every word of a keyword was given a capital.)
    if (e.type === EFFECT_TYPE.ADD_ABILITY && /^(?:Protection|Hexproof) From /.test(p.ability || '')) p.ability = p.ability.charAt(0) + p.ability.slice(1).toLowerCase();
    // "Has annihilator X, where X is the number of +1/+1 counters on it" (Ulamog, the Defiler; bushido X, soulshift X, ward {X}): the number it
    // has now is part of the keyword (xCount, _keywordNumber). "Where X is its power" (Infantry Shield) stays in words: power is known after layer 7.
    const kwX = e.type === EFFECT_TYPE.ADD_ABILITY && /^([a-z]+) (\{X\}|X)(?:,? where X is .+)?$/i.exec(p.ability || '');
    const kwWhere = kwX && new RegExp(`\\b(?:has|have|gains?) (?:[a-z ,]+ and )?${kwX[1]} \\{?X\\}?, where X is the number of ([^."\\n]+)`, 'i').exec(oracleText || '');
    if (kwWhere) { p.ability = `${kwX[1]} ${kwX[2]}`; p.xCount = kwWhere[1].trim(); }
    if (p && p.replaceWith) p.replaceWith = p.replaceWith.map(a => typeof a === 'string' ? a.replace(/([a-z\d)]),$/i, '$1.') : a);
  }
  // What an activated or triggered ability of a permanent does waits until it is fired: an effect whose subject still has the cost or the
  // condition in it ("{T}: Target nonland permanent becomes an artifact in addition …", Liquimetal Torque) reached nobody and only stood in
  // the timestamp list.
  if (permanent && !permanent.isSpell && !permanent.isManualEffect && (!permanent.isEmblem || permanent.commandKind)) {
    for (let i = effects.length - 1; i >= 0; i--) {
      // (Not the colon of an ability it gives: "All lands have "{T}: Add one mana of any color" and lose all other abilities", Toxicrene.)
      const given = [effects[i].params.ability, ...(effects[i].params.replaceWith || [])].filter(Boolean);
      const subject = effects[i].scope === 'global' && given.reduce((t, g) => t.split(g)[0], (effects[i].desc || '').split(' Applies to: ')[0]).replace(/"[^"]*"?/g, '').replace(/\band gains?: $/, '');
      if (subject && (/^(?:when|whenever|at) /i.test(subject) || /^[^.]*[^\s.]:\s/.test(subject))) effects.splice(i, 1);
    }
  }
  // "Target artifact you control becomes a 9/9 Construct artifact creature and gains vigilance, …" (Vronos, Crimson Wisps, Kellan): read with
  // what the subject becomes and again as a grant to the same subject. One is enough.
  const _appliesTo = (e) => (/ (?:gains?|has|have) .*(Applies to: [^]*)$/.exec(e.desc || '') || [])[1];
  for (let i = effects.length - 1; i > 0; i--) {
    const e = effects[i];
    if (e.type !== EFFECT_TYPE.ADD_ABILITY || !/^\S.* (?:has|have) /.test(e.desc || '') || e._targetSlot !== undefined) continue;
    const first = effects.slice(0, i).find(x => x.type === e.type && x.params.ability === e.params.ability && x.scope === e.scope && !!x._sourceHalf === !!e._sourceHalf && x._targetSlot === undefined &&
      (!!x.selfTarget === !!e.selfTarget || /\(self\)$/.test(_appliesTo(e) || "")) && !!x.asLongAsCondition === !!e.asLongAsCondition && / gains? /.test((x.desc || '').split(' Applies to: ')[0]) &&
      _appliesTo(x) && _appliesTo(x) === _appliesTo(e) && (x.abilityGroupId || x.scope !== 'global'));
    if (!first || !effects.some(x => x !== first && x !== e && x.sourceId === e.sourceId && /^[1-57]/.test(x.layer))) continue;
    if (e.youControlRequired) first.youControlRequired = true;
    effects.splice(i, 1);
  }
  // "Gains protection from the color of your choice" (Gods Willing), "… from artifacts or from the color of your choice" (Apostle's Blessing),
  // "becomes the color of your choice and gains hexproof from that color" (Mondo Gecko), "… from the card type of your choice" (Pippin): the
  // choice is a value of the effect, made on the row of the spell or fired ability (setChosenColor, setChosenCardType) and nothing before it is.
  if (permanent && (permanent.isSpell || permanent.isManualEffect)) {
    const asked = effects.some(e => e.params && e.params.colorChoice);
    for (const e of effects) {
      if (e.type !== EFFECT_TYPE.ADD_ABILITY) continue;
      const m = (e.params.ability || '').match(/^(Protection|Hexproof) from (?:(\w+) or from )?(?:the (color|card type) of (?:your|its controller's) choice|(that(?: color)?))$/i);
      if (!m || (m[4] && !asked)) continue;
      e.params.protectionChoice = { keyword: m[1], or: m[2] || null };
      e.params[/type/i.test(m[3] || '') ? 'cardTypeChoice' : 'colorChoice'] = true;
    }
  }
  // "Equipped creature can't be blocked as long as its power is 3 or less" (Thieves' Tools): power is what layer 7 leaves. (A spell or a fired
  // ability reads the board it was cast or fired on.)
  if (permanent && !permanent.isSpell && !permanent.isManualEffect) {
    for (const e of effects) if (e.layer === '6' && e.asLongAsCondition && e.asLongAsCondition._afterPT) e._judgedAfterPT = true;
    // "Creatures with power 3 or greater don't untap" (Meekstone): by the power layer 7 leaves them.
    for (const e of effects) if (e.layer === '6' && e.scope === 'global' && e.appliesTo && e.appliesTo._byPT) e._judgedAfterPT = true;
  }
  // (A rule is read off the board as it is now, a spell's or a fired ability's too, once every layer is done, CR 613.11: "Creatures with power 3 or
  // less can't block this turn", Temur Charm; "creatures without flying", Magmatic Chasm, but not one that gains it afterwards.)
  for (const e of effects) if (e._liveRule) e._judgedAfterPT = true;
  // "…, loses all abilities, and gains flying" (Dance of the Skywise, Dragonshift): effects of
  // one source apply in list order, so the loss must stand before the grant it leaves alone.
  // ('gains equip {3} and "Equipped creature gets +3/+3" and loses all other abilities' — The
  // Irencrag — names the grant first.)
  if (permanent && (permanent.isSpell || permanent.abilitySourceId) &&
      (/\bloses? all (?:other )?abilities,? and (?:gains?|ha(?:s|ve))\b/.test(_oracle) ||
       /\b(?:gains?|ha(?:s|ve))\b[^.\n]*\band loses? all other abilities\b/.test(_oracle))) {
    const isLoss = (e) => e.type === EFFECT_TYPE.REMOVE_ABILITIES && e.layer === '6' && !(e.params && e.params.specificAbilities);
    // (Overloaded, for each creature as well: Dragonshift.)
    for (const scope of ['targeted', 'global']) {
      const firstGrant = effects.findIndex(e => e.type === EFFECT_TYPE.ADD_ABILITY && e.layer === '6' && e.scope === scope);
      const loss = effects.findIndex(e => isLoss(e) && (scope === 'targeted' || e.scope === scope));
      if (firstGrant >= 0 && loss > firstGrant && effects[loss].scope === scope) effects.splice(firstGrant, 0, effects.splice(loss, 1)[0]);
    }
  }
  // "Gain control of all creatures target opponent controls until end of turn. Untap those creatures. They gain haste" (Call for Aid, Broadcast
  // Takeover, Reins of Power): the ones taken, which that opponent controls no more when haste is given.
  if (permanent && (permanent.isSpell || permanent.abilitySourceId)) {
    if (/\bgains? control of (?:all|each)\b[^.\n]*\bcontrols?\b[^.\n]*\.(?: untap (?:them|those \w+)\.)? (?:they|those \w+) (?:each )?(?:gain|get|have|become)\b/.test(_oracle)) {
      const took = effects.find(e => e.type === EFFECT_TYPE.CONTROL && e.scope === 'global');
      if (took) for (const e of effects) if (e.scope === 'global' && e.modalModeIndex === took.modalModeIndex && !e.abilityGroupId) e.abilityGroupId = `${permanent.id}_taken`;
    }
  }
  // On a permanent, "target opponent" inside a triggered or activated ability is that ability's
  // and says nothing about the card's static effects: "Other Zombie creatures you control get
  // +1/+1. / Whenever another Zombie you control dies, target opponent loses 1 life" (Diregraf
  // Captain) reached nobody until an opponent was picked, and then only that opponent's Zombies.
  let _oppText = _oracle;
  if (permanent && !permanent.isSpell && !permanent.abilitySourceId && !permanent.isManualEffect) {
    _oppText = _oracle.split('\n').filter(l => !_isTriggeredSentence(l.trim()) && !/^[^"]*:[^"]*\btarget\s+opponent\b/.test(l)).join('\n');
  }
  // Nor inside a quoted ability, which is the ability of the permanent that gets it: 'All Slivers
  // have "{T}: Choose a card name. Target opponent reveals …"' (Dementia Sliver) reached no Sliver.
  _oppText = _oppText.replace(/["“][^"”]*["”]/g, '""');
  if (/\btarget\s+opponent\b/.test(_oppText) && permanent) {
    const chosen = permanent._targetOpponentPlayerId || null;
    let tagged = false;
    // When the words stand only inside modes, they are those modes' own: "• Target opponent
    // discards two cards. • Creatures your opponents control get -1/-1 until end of turn."
    // (Seeker's Folly), "+ {2} — Creatures you control get +1/+0 … + {R} — Choose target
    // opponent. …" (Great Train Heist). The other mode's effect reached nobody.
    const _count = (t) => (String(t || '').toLowerCase().match(/\btarget\s+opponent\b/g) || []).length;
    const _modeTexts = permanent.modalModeTexts || [];
    const _onlyInModes = _modeTexts.length > 0 && _modeTexts.reduce((n, t) => n + _count(t), 0) >= _count(_oppText);
    for (const eff of effects) {
      if (_onlyInModes && eff.modalModeIndex !== undefined && !_count(_modeTexts[eff.modalModeIndex])) continue;
      // (Nor "you and planeswalkers you control gain protection from that player": those are yours.)
      if (/^(?:(?!\bopponent\b)[^.,])*\byou control (?:have|get|lose|become|also|are|can't)\b/i.test(eff.desc || '')) continue;
      // (Not a mass copy: Sakashima's Will's "target opponent" is its other mode.)
      if (eff.scope === 'global' && !eff._targetPlayerControl && !(eff.params && (eff.params.mutualSwap || eff.params.opponentGetsControl || eff.params.massCopy))) {
        eff._targetsOpponentPlayer = true;
        if (chosen) eff._targetOpponentPlayerId = chosen;
        tagged = true;
      }
    }
    if (tagged || effects.some(e => e.params && (e.params.mutualSwap || e.params.opponentGetsControl))) permanent._targetsOpponentPlayer = true;
  }
  // "Target player creates X … tokens, then up to one target creature gets -1/-1 until end of turn for each Zombie that player controls" (Dark
  // Salvation): the player counted is asked for.
  if (permanent && (permanent.isSpell || permanent.isManualEffect) && effects.some(e => e.params && /\bthat player controls$/i.test(e.params.forEachDesc || ''))
      && /\btarget player\b/i.test(_wordsResolved(permanent) || '')) permanent._targetsChosenPlayer = true;
  if (permanent?._isEnchantPlayer) {
    const chosenPlayer = permanent._enchantedPlayerId || null;
    for (const eff of effects) {
      if (eff.scope !== 'global') continue;
      eff._enchantedPlayerScoped = true;
      if (chosenPlayer) eff._enchantedPlayerId = chosenPlayer;
    }
  }
  if (isEquipmentSource) {
    for (const eff of effects) if (eff.scope === 'targeted' && !eff.selfTarget) eff.requiresCreatureTarget = true;
  }
  // An Aura with no continuous effect on its target (Pacifism: "Enchanted creature can't
  // attack or block") parses to nothing targeted, so it would get no target dropdown and
  // could never be attached — which also hides it from "enchanted"/"modified" checks on
  // other cards. Give it an inert tracker so it attaches like any other Aura.
  if (permanent && permanent._auraRestriction && !permanent._isEnchantPlayer &&
      (permanent.printedSubtypes || []).includes('Aura') &&
      !effects.some(e => e.scope === 'targeted' && !e.selfTarget)) {
    effects.push({
      id: `${permanent.id}_attach_tracker`,
      layer: '7c', type: EFFECT_TYPE.MODIFY_PT,
      params: { power: 0, toughness: 0 },
      scope: 'targeted', selfTarget: false,
      _isAttachTracker: true,
      targetId: null,
      sourceId: permanent.id, sourceName: permanent.name,
      timestamp: permanent.timestamp,
      desc: 'Aura attachment tracker',
    });
  }
  // Propagate auraRestriction: prefer an effect that already has it, then fall back to the
  // permanent-level flag (set during enchant-line parsing, before the main effects loop, so
  // effects added afterward — e.g. enchantTransformRegex — don't inherit it inline).
  const auraR = effects.find(e => e.auraRestriction)?.auraRestriction
    || permanent?._auraRestriction;
  if (auraR) {
    for (const eff of effects) if (eff.scope === 'targeted' && !eff.selfTarget && !eff.auraRestriction) eff.auraRestriction = auraR;
  }
  // A controller rule found on one targeted effect holds for the card's other targeted effects,
  // but not across two modes of a modal spell (Rules of Acquisition: "an opponent controls" in
  // one mode, "you control" in the other).
  for (const flag of ['opponentControlRequired', 'youControlRequired']) {
    const whole = !!permanent?.[`_${flag}`];
    const flagged = effects.filter(e => e[flag]);
    if (!whole && !flagged.length) continue;
    for (const eff of effects) {
      if (eff.scope !== 'targeted' || eff.selfTarget) continue;
      if (whole || flagged.some(e => e.modalModeIndex === undefined || eff.modalModeIndex === undefined
          || e.modalModeIndex === eff.modalModeIndex)) eff[flag] = true;
    }
  }
  if (permanent) {
    const ownerId = permanent.owner || 'player_0';
    for (const eff of effects) if (!eff.ownerId) eff.ownerId = ownerId;
  }
  // Multi-target-slot detection: if this spell has multiple targeted effects originating
  // from distinct oracle positions, each position is its own independently selectable target.
  // Example: Seeds of Strength — "Target creature gets +1/+1." repeated 3 times.
  const _mayHaveSlot = effects.filter(e => e.scope === 'targeted' && !e.selfTarget && e.modalModeIndex === undefined && e._oraclePos !== undefined);
  const _named = _mayHaveSlot.filter(e => !e._pronounTarget), _firstNamed = Math.min(..._named.map(e => e._oraclePos));
  // (A pronoun before every target that has an effect stands for one of its own: "Tap target creature. It doesn't untap …", then awaken's land.)
  const _slottable = _mayHaveSlot.filter(e => !e._pronounTarget || (_named.some(n => n._ownSlot) && e._oraclePos < _firstNamed));
  // An Aura or Equipment has exactly one attached object, however many of its lines refer
  // to it (Edge of the Divinity: two "it gets" lines), so it never gets separate slots.
  const _isAttachment = isEquipmentSource || !!permanent?._auraRestriction
    || (permanent?.printedSubtypes || []).some(t => t === 'Aura' || t === 'Equipment');
  if (_slottable.length > 1 && !_isAttachment) {
    // _slotPos: a branch line ("If this spell was kicked, …") shares its base sentence's slot.
    // Either is moved past the "." and spaces a match can start on
    // (contentPos, the parser's _getMatchContentPos): "… until end of turn. Up to one other
    // target creature gets +0/+2 and gains lifelink" (Rally Maneuver) put the boost at the
    // space and the lifelink at the period, two slots for one target.
    const _slotPosOf = (e) => { const p = e._slotPos !== undefined ? e._slotPos : e._oraclePos; return contentPos ? contentPos(p) : p; };
    const _distinctPos = [...new Set(_slottable.map(_slotPosOf))].sort((a, b) => a - b);
    if (_distinctPos.length > 1) {
      for (const eff of _slottable) eff._targetSlot = _distinctPos.indexOf(_slotPosOf(eff));
    }
  }
  _slotEachChapter(effects);
  // An Equipment to attach and one other target (Amy Rose, Yuffie, Resolute Strike): a picker each, in the order of the text, whatever else is
  // about that target ("It gains haste", Unexpected Request). (A change of control has no _oraclePos, and "Then up to one other target …"
  // shares the one of the sentence before it.)
  const _toAttach = effects.find(e => e._attachMarker === 'attachment' && (e._attachToPick || e._attachToSource) && !e._pronounTarget && !e._attachMany && !e._attachAll);
  const _besideIt = _toAttach ? effects.filter(e => e !== _toAttach && e.scope === 'targeted' && !e.selfTarget && e.modalModeIndex === undefined) : [];
  if (_besideIt.length && !_isAttachment && new Set(_besideIt.map(e => e._targetSlot).filter(n => n !== undefined)).size <= 1) {
    const first = _besideIt.every(e => e._oraclePos >= _toAttach._oraclePos);
    _toAttach._targetSlot = first ? 0 : 1;
    for (const e of _besideIt) {
      e._targetSlot = first ? 1 : 0;
      // ("Up to one other target attacking creature": not Amy Rose herself.)
      if (permanent && permanent._excludeAbilitySource) e._excludeSourceTarget = true;
    }
  }
  // Backup: only another creature gains the abilities (CR 702.165a).
  if (permanent && permanent.isTriggeredAbility && /^Backup \d/.test(permanent.abilityFullText || '')) for (const e of effects) e._notOnItself = permanent.abilitySourceId;
  // "Any number of Equipment" (Beatrix, Battlefield Improvisation): the list of picks is no slot; the one permanent beside it, if any, is.
  const _many = effects.find(e => e._attachMany);
  if (_many) {
    delete _many._targetSlot;
    for (const e of effects) if (e !== _many && e.scope === 'targeted' && !e.selfTarget && e.modalModeIndex === undefined) e._targetSlot = 0;
  }
  // An Aura or Equipment (or the permanent they are on) and what it goes to: a picker each, whatever else is about the first ("Gain control of
  // target Aura …. Attach it to another permanent": Aura Graft).
  const _goesTo = effects.find(e => e._attachMarker === 'attach' && !e._attachGroup), _taken = effects.find(e => (e._attachMarker === 'attachment' || e._attachMarker === 'from') && !e._attachMany && !e._attachAll);
  if (_goesTo && _taken && (_goesTo._attachRel || _taken._pronounTarget || _taken._notTargeted)) {
    const toFirst = _goesTo._oraclePos < _taken._oraclePos;
    for (const e of effects) if (e.scope === 'targeted' && !e.selfTarget && e.modalModeIndex === undefined) e._targetSlot = (e === _goesTo) === toFirst ? 0 : 1;
  }
  _markCharacteristicDefining(effects, permanent);
  return effects;
}
