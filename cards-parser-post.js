/* cards-parser-post.js — post-processing helpers for parseCardEffects:
   _parseGrantedGlobalAbilities, _parseSimpleKeywordList, _finalizeEffects.
   These run on the effect list AFTER the main regex loop. Pure functions of
   their arguments + module-level globals (Battlefield, EFFECT_TYPE, etc.). */

/* Condition: the source is currently equipped/attached to `state`. Used by
   _parseGrantedGlobalAbilities to gate granted global effects (boost or keyword)
   so they only fire while the carrier creature is the attachment target. */
function _equippedToCarrier(state) {
  return !!(Battlefield.effects.find(e =>
    e.scope === 'targeted' && !e.selfTarget && e.requiresCreatureTarget && e.targetId === state.id));
}

/* True if some permanent attached to `state` (Aura/Equipment target link, including the
   synthetic tracker applyEquipAttachment adds for runtime Equipment) currently has
   `abilityText` among its abilities. Ties a granted "Equipped creature gets ..." ability to
   the creature its own carrier is attached to, rather than to every creature. */
function _attachedSourceHasAbility(state, allStates, abilityText) {
  if (!allStates) return false;
  // A board state carries no id of its own: find it in allStates. Comparing against a missing
  // id made every untargeted effect (targetId undefined) count as an attachment, so with
  // Senator Peacock + Armed with Proof any Clue "equipped" every creature (+2/+0 to Mindlink
  // Mech after On Serra's Wings fell off it). Nothing is attached to itself.
  let stateId = state.id;
  if (!stateId) for (const [id, st] of allStates) if (st === state) { stateId = id; break; }
  if (!stateId) return false;
  // An Equipment attached through its Equip ability has a tracker (applyEquipAttachment) that
  // applies the granted "Equipped creature gets ..." itself: counting it here as well gave a
  // Clue equipped by Armed with Proof +4/+0.
  const tracked = new Set();
  for (const e of Battlefield.effects) if (e._isEquipTargetEff && e.targetId === stateId) tracked.add(e.sourceId);
  return Battlefield.effects.some(e => {
    if (!e.targetId || e.targetId !== stateId || e.selfTarget || e.sourceId === stateId) return false;
    if (tracked.has(e.sourceId)) return false;
    const src = allStates.get(e.sourceId);
    return !!(src && (src.abilities || []).includes(abilityText));
  });
}

/* True if `state` is the permanent that the recipient of `grantEff` is attached to.
   `grantEff` gives an Equipment/Aura an ability such as "Equipped creature has flying"
   (Rune of Flight on an Equipment); that ability reaches only what the Equipment is on, and
   only while the grant itself applies (the Rune's "as long as enchanted permanent is an
   Equipment"). Read from the attachment links rather than from the carrier's abilities, so
   it does not depend on the order effects are applied within the layer. */
function _wearsCarrierOfGrant(state, allStates, grantEff) {
  if (!allStates) return false;
  let stateId = null;
  for (const [id, st] of allStates) if (st === state) { stateId = id; break; }
  const carrierId = grantEff.targetId;
  if (!stateId || !carrierId || carrierId === stateId) return false;
  const carrier = allStates.get(carrierId);
  if (!carrier) return false;
  if (grantEff.asLongAsCondition && !grantEff.asLongAsCondition(carrier, _permanentStates(allStates))) return false;
  return Battlefield.effects.some(e => e.sourceId === carrierId && !e.selfTarget && e.targetId === stateId);
}

/* Helper: detect ADD_ABILITY effects whose ability text itself contains global effect
   patterns (boost or keyword grant), and generate real global effects from them.
   These are conditioned on the source having a targetId (i.e. being equipped/attached).
   Example: Dancer's Chakrams grants "Other commanders you control get +2/+2 and have lifelink"
   as an ability to the equipped creature. This generates a global MODIFY_PT + ADD_ABILITY. */
function _parseGrantedGlobalAbilities(permanent, effects, parseCondition) {
  const sid = permanent.id;
  const ts = permanent.timestamp;
  const cardName = permanent.name;
  const toAdd = [];
  for (const eff of effects) {
    if (eff.type !== EFFECT_TYPE.ADD_ABILITY) continue;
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
    const boostInAbility = /^(.+?)\s+(?:you (?:control|own)\s+)?get[s]?\s+([+-]\d+)\/([+-]\d+)/i.exec(boostText);
    if (boostInAbility) {
      const filterText = boostInAbility[1].trim();
      // 'Sliver creatures you control have "This creature gets +1/+1 as long as you control a
      // Swamp."' (Sedge Sliver): the permanent with the ability gets it - the grant's target, or
      // for a grant to a group each permanent that now has the quoted text - and only while the
      // quote's own condition holds, read on that permanent ("you" is its controller). A rest
      // other than a condition ("for each …") or a condition that cannot be read gives nothing.
      if (/^this (?:creature|permanent|token)$/i.test(filterText) && !eff.selfTarget) {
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
      // "Equipped creature" / "Enchanted creature" filters skip _equippedToCarrier: that
      // condition would incorrectly reject cases where the Equipment subtype was gained
      // dynamically (not printed). But the singular filter's fn is `() => true` (it is built
      // for a targeted effect on the attachment itself), so gate it here instead: the state
      // must be attached-to by a permanent that currently has this granted ability.
      const _filterGatesAttachment = /\bequipped\b|\benchanted\b/i.test(filterText);
      if (_filterGatesAttachment) {
        const innerFn = fn;
        fn = (p, allStates, effectCtrl) => innerFn(p, allStates, effectCtrl) &&
          _attachedSourceHasAbility(p, allStates, abilityText);
      }
      toAdd.push({
        id: `${sid}_eff_granted_${toAdd.length}a`,
        layer: '7c', type: EFFECT_TYPE.MODIFY_PT,
        params: { power: parseInt(boostInAbility[2]), toughness: parseInt(boostInAbility[3]) },
        appliesTo: fn, scope: 'global', affectsSelf: false,
        sourceId: sid, sourceName: cardName, timestamp: ts,
        desc: `${filterText} get ${boostInAbility[2]}/${boostInAbility[3]} (from granted ability). ${desc}`,
        asLongAsCondition: _filterGatesAttachment ? undefined : _equippedToCarrier,
      });
      const afterBoost = abilityText.substring(boostInAbility[0].length);
      const andHaveMatch = /\s+and\s+(?:have|has|gain|gains)\s+(.+)/i.exec(afterBoost);
      if (andHaveMatch) {
        const kwText = andHaveMatch[1].replace(/[,.]$/, '').trim();
        for (const kw of _parseSimpleKeywordList(kwText)) {
          toAdd.push({
            id: `${sid}_eff_granted_${toAdd.length}b`,
            layer: '6', type: EFFECT_TYPE.ADD_ABILITY,
            params: { ability: kw }, appliesTo: fn, scope: 'global', affectsSelf: false,
            sourceId: sid, sourceName: cardName, timestamp: ts,
            desc: `${filterText} have ${kw} (from granted ability). ${desc}`,
            asLongAsCondition: _filterGatesAttachment ? undefined : _equippedToCarrier,
          });
        }
      }
      continue;
    }
    const haveInAbility = /^(.+?)\s+(?:you (?:control|own)\s+)?(?:have|has|gain|gains)\s+(.+)/i.exec(abilityText);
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
      }
      for (const kw of grantedKws) {
        toAdd.push({
          id: `${sid}_eff_granted_${toAdd.length}c`,
          layer: '6', type: EFFECT_TYPE.ADD_ABILITY,
          params: { ability: kw }, appliesTo: fn, scope: 'global', affectsSelf: false,
          sourceId: sid, sourceName: cardName, timestamp: ts,
          desc: `${filterText} have ${kw} (from granted ability). ${desc}`,
          asLongAsCondition: _firedGrant ? _firedCond : _filterGatesAttachment ? undefined : _equippedToCarrier,
        });
      }
    }
  }
  effects.push(...toAdd);
}

/* Simple keyword list parser for _parseGrantedGlobalAbilities. */
function _parseSimpleKeywordList(text) {
  const SIMPLE_KWS = new Set([
    'flying','deathtouch','lifelink','trample','vigilance','hexproof','indestructible',
    'menace','reach','first strike','double strike','haste','flash','ward',
    'toxic','wither','infect','undying','persist','changeling','devoid','shadow',
    'fear','intimidate','skulk','prowess',
  ]);
  const results = [];
  let rem = text.trim();
  rem = rem.replace(/"([^"]+)"/g, (_, inner) => { results.push(inner.trim()); return ''; });
  rem = rem.toLowerCase();
  // Extract "hexproof from X" before splitting so "and" inside the qualifier isn't treated as a list separator.
  rem = rem.replace(
    /hexproof\s+from\s+((?:all|each)\s+\w+|\w+(?:\s+and\s+from\s+\w+)*)/gi,
    (m, qual) => { results.push(`Hexproof from ${qual.charAt(0).toUpperCase() + qual.slice(1)}`); return ''; }
  );
  const parts = rem.split(/,\s*|\s+and\s+/).map(s => s.trim()).filter(Boolean);
  for (const part of parts) {
    if (SIMPLE_KWS.has(part)) {
      results.push(part.charAt(0).toUpperCase() + part.slice(1));
      continue;
    }
    const pm = part.match(/^(\w+(?:\s+\w+)?)\s+(.+)$/);
    if (pm && SIMPLE_KWS.has(pm[1])) {
      const base = pm[1].split(' ').map(w => w.charAt(0).toUpperCase() + w.slice(1)).join(' ');
      results.push(`${base} ${pm[2]}`);
    }
  }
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

function _finalizeEffects(effects, isEquipmentSource, permanent, oracleText, contentPos) {
  const _oracle = _nameSpellsPlayer(oracleText || '').toLowerCase();
  // 'has "Whenever you cast a noncreature spell, … damage to each opponent," and is a Wizard' (Black Mage's Rod): the comma is the
  // sentence's, not the granted ability's.
  for (const e of effects) {
    const p = e.params;
    if (/ring-bearing/i.test(e.desc || '')) e.desc = e.desc.replace(/ring-bearing permanents you control/gi, 'Your Ring-bearer');
    if (e.type === EFFECT_TYPE.ADD_ABILITY && /[a-z\d)],$/i.test(p.ability || '')) p.ability = p.ability.replace(/,$/, '.');
    // ("Protection From White", where every word of a keyword was given a capital.)
    if (e.type === EFFECT_TYPE.ADD_ABILITY && /^(?:Protection|Hexproof) From /.test(p.ability || '')) p.ability = p.ability.charAt(0) + p.ability.slice(1).toLowerCase();
    // "Has annihilator X, where X is the number of +1/+1 counters on it" (Ulamog, the Defiler; bushido X, soulshift X, ward {X}): the number it
    // has now is part of the keyword (xCount, _keywordNumber).
    const kwX = e.type === EFFECT_TYPE.ADD_ABILITY && /^([a-z]+) (\{X\}|X)(?:,? where X is .+)?$/i.exec(p.ability || '');
    const kwWhere = kwX && new RegExp(`\\b(?:has|have|gains?) ${kwX[1]} \\{?X\\}?, where X is (?:the number of )?([^."\\n]+)`, 'i').exec(oracleText || '');
    if (kwWhere) { p.ability = `${kwX[1]} ${kwX[2]}`; p.xCount = kwWhere[1].trim(); }
    if (p && p.replaceWith) p.replaceWith = p.replaceWith.map(a => typeof a === 'string' ? a.replace(/([a-z\d)]),$/i, '$1.') : a);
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
      // (Not a mass copy: Sakashima's Will's "target opponent" is its other mode.)
      if (eff.scope === 'global' && !eff._targetPlayerControl && !(eff.params && (eff.params.mutualSwap || eff.params.opponentGetsControl || eff.params.massCopy))) {
        eff._targetsOpponentPlayer = true;
        if (chosen) eff._targetOpponentPlayerId = chosen;
        tagged = true;
      }
    }
    if (tagged || effects.some(e => e.params && (e.params.mutualSwap || e.params.opponentGetsControl))) permanent._targetsOpponentPlayer = true;
  }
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
