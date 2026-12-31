/* engine-apply.js — applyEffect: per-effect-type state mutation. */

/* [KEY: LAND-MANA]  —  Rule 305.7: basic land subtypes grant intrinsic mana abilities */
const BASIC_LAND_MANA = {
  'Plains':   '{T}: Add {W}.',
  'Island':   '{T}: Add {U}.',
  'Swamp':    '{T}: Add {B}.',
  'Mountain': '{T}: Add {R}.',
  'Forest':   '{T}: Add {G}.',
};
/* [END: LAND-MANA] */

const _textLines = (text) => text.split('\n').map(l => l.trim()).filter(Boolean);
// The abilities a text gives: its lines without reminder text.
const _abilityLines = (text) => _textLines(_stripReminderText(text));
// "You may have this creature enter as a copy of …" (Clone): it does nothing once its permanent is on the battlefield.
const _isCopyEnablingAbility = (line) => /\benters?\b[^\n]*\bas a copy of\b|^as this creature enters or is turned face up, you may choose another creature\b/i.test(line);
const _hasChangeling = (abilities) => abilities.some(a => /\bchangeling\b/i.test(a));
// Push `item` into `arr` unless it is there; log `msg` when it is added.
function _pushNew(arr, item, changes, msg) {
  if (arr.includes(item)) return false;
  arr.push(item);
  if (msg) changes.push(msg);
  return true;
}
/* The abilities on one line. "Flying, vigilance, haste" is three abilities, as if each stood on a line of its own (CR 702.1b), so anything that
   asks for a keyword, or takes one away, must look at each of them. A part that opens with no keyword belongs to the one before it ("Partner
   with Merry, Warden of Isengard"), as does all that follows a dash ("Ward—Pay 3 life"). Any other line is one ability. */
const _keywordLines = new Map();
let _keywordLinesFor = 0;   // how many keywords the site knew when those were split
function _abilitiesOnLine(line) {
  const text = String(line);
  if (!/[,;]\s/.test(text)) return [text];
  if (_keywordLinesFor !== KEYWORD_LIST.length) { _keywordLines.clear(); _keywordLinesFor = KEYWORD_LIST.length; }
  let parts = _keywordLines.get(text);
  if (parts) return parts;
  parts = [];
  for (const part of text.replace(/\s*\([^)]*\)/g, '').split(/[,;]\s+/)) {
    const last = parts.length - 1;
    if (_opensWithKeyword(part) && !(last >= 0 && parts[last].includes('\u2014'))) parts.push(part.charAt(0).toUpperCase() + part.slice(1));
    else if (last < 0) break;
    else parts[last] += ', ' + part;
  }
  if (parts.length < 2) parts = [text];
  if (_keywordLines.size > 5000) _keywordLines.clear();
  _keywordLines.set(text, parts);
  return parts;
}
const _opensWithKeyword = (part) => {
  const m = part.toLowerCase().match(/^(.+?)(?=\s*$|\s+(?:\{|\d|x\b|from\b|for\b|with\b|until\b)|\u2014)/);
  return !!m && (KEYWORD_SET.has(m[1]) || /^(?:partner|protection|hexproof|(?:[a-z-]+ )?[a-z]+walk)$/.test(m[1]));
};
/* Has it this very ability, on a line of its own or in a line of keywords? */
const _hasAbility = (state, ability) => state.abilities.some(a => a === ability || _abilitiesOnLine(a).some(p => p === ability));

/* Does an ability line go by this keyword ("Ward {2}" by ward, "Hexproof from white" by hexproof)? Only a
   standalone keyword ability, never a keyword inside a sentence ("Equipped creature has lifelink."). */
function _isAbilityNamed(abilityText, keyword) {
  const all = _abilitiesOnLine(abilityText);
  if (all.length > 1) return all.some(a => _isAbilityNamed(a, keyword));
  const a = abilityText.toLowerCase().trim();
  const k = keyword.toLowerCase().trim();
  // Exact match (a full quoted ability may or may not carry its final period)
  if (a === k || a.replace(/\.$/, '') === k.replace(/\.$/, '')) return true;
  // A family of keywords: "loses all landwalk abilities" takes islandwalk, snow swampwalk,
  // nonbasic landwalk…; "all "bands with other" abilities" takes each "bands with other X".
  if (k === 'landwalk' && /^(?:[\w-]+ )?\w+walk$/.test(a.replace(/\s*\(.*$/, ''))) return true;
  if (k === 'bands with other' && a.startsWith(k)) return true;
  // Every "hexproof from [quality]" is a hexproof ability (CR 702.11), however long the quality.
  if (k === 'hexproof' && a.startsWith('hexproof from ')) return true;
  // Keyword and parameter ("Ward {2}", "Toxic 1"): a cost, number or reminder after it, or
  // a short tail with no verb, is no sentence.
  if (a.startsWith(k + ' ') && /^[\s{(\d]/.test(a.slice(k.length))) {
    const afterKw = a.slice(k.length).trim();
    if (/^(?:\{[^}]+\}|\d+|—|\()/.test(afterKw)) return true;
    if (afterKw.length < 30 && !/\b(?:has|gets|is|are|gains|loses|can|may|does|when|whenever|at|if|you)\b/.test(afterKw)) return true;
  }
  // Keyword with reminder text: "Flying (This creature can't...)"
  if (a.startsWith(k) && /^\s*\(/.test(a.slice(k.length))) return true;
  return k.startsWith('protection from') && a.startsWith(k);
}

/* "Can't have or gain flying" (CR 113.11; the Archetypes, Arcane Lighthouse): state.cantHave lists what the
   object can't have, { ability, by }; ability null is "can't gain abilities" (Margle). The entry that
   stops this ability, or null. */
function _cantHaveEntry(state, ability) {
  return ((state && state.cantHave) || []).find(e => e.ability === null || _isAbilityNamed(ability, e.ability)) || null;
}
/* The entry that stopped a resolved spell's or fired ability's grant as it resolved: that part of its effect was
   never created (CR 113.11), so it adds nothing even once the "can't have" is gone. A grant from a static
   ability or a keyword counter has no such moment. Not when the same spell takes control of the permanent
   first ("Gain control of target creature. It gains …"): whose creature it was as it was cast says nothing. */
function _cantHaveAtResolution(state, ability, effect) {
  if (!effect.isSpellEffect) return null;
  const snaps = _resolutionStates(effect);
  const entry = snaps && _cantHaveEntry(snaps.get(state.permId), ability);
  if (!entry) return null;
  return Battlefield.effects.some(e => e.type === EFFECT_TYPE.CONTROL && e.sourceId === effect.sourceId &&
    (e.targetId === state.permId || (e.targetIds || []).includes(state.permId))) ? null : entry;
}
/* What stops a counter of this kind being put on a permanent (its final state's cantHaveCounters) or a player
   (the rules of _playerCounterRules that hold for them): the entry { kind, by }, or null. An entry of
   kind 'all' is every kind of counter (Tatterkite), else that kind alone ("-1/-1": Melira). */
function _cantHaveCounterEntry(entries, kind) {
  return (entries || []).find(e => e.kind === 'all' || e.kind === String(kind).toLowerCase()) || null;
}
/* Every grant of layer 6 goes through here: the ability is added, or the log says why it can't be. */
/* The colors that "protection from each …" names, as a list of codes, or null when the line names none of these. */
function _protectionColors(ab, effect, state) {
  const states = effect._firedAtStates || effect._allStates || new Map();
  if (effect.params.colorsFromRef) return (states.get(effect.params.refPermId) || {}).colors || [];
  if (/^protection from each of its colors$/i.test(ab)) return state.colors || [];
  if (/^protection from each color among permanents you control$/i.test(ab)) {
    const you = getEffectControllerId(effect, effect._allStates);
    return [...(effect._allStates || new Map()).values()].filter(s => s.controller === you && !s.isSpell && !s.isManualEffect && !s.isZoneCard).flatMap(s => s.colors || []);
  }
  if (/^protection from each color (?:that is|that's) not in your commander's color identity$/i.test(ab)) {
    const pl = Battlefield.getPlayer(getEffectControllerId(effect, effect._allStates)), cards = ((pl && pl.commanders) || []).map(c => c.card).filter(Boolean);
    return cards.length ? ['W', 'U', 'B', 'R', 'G'].filter(c => !cards.some(card => (card.color_identity || []).includes(c))) : [];
  }
  return null;
}

function _grantAbility(state, ability, changes, msg, effect) {
  const now = _cantHaveEntry(state, ability);
  const stopped = now || _cantHaveAtResolution(state, ability, effect);
  if (stopped) {
    changes.push(`"${ability}" not added: ${now ? "can't have that ability" : "couldn't have that ability as this resolved"} because of ${stopped.by}`);
    return false;
  }
  state.abilities.push(ability);
  if (/^protection from\b/i.test(ability)) state.protectionGrants = [...(state.protectionGrants || []), { ability, by: effect.sourceId }];   // (_protectionKeeps)
  if (msg) changes.push(msg);
  return true;
}
// The "• …" modes of a "choose one —" ability, or the result rows of a d20 one, on the lines below its line i: they are part of that
// ability, so a permanent that gains it (Marvin, Necrotic Ooze, Agatha's Soul Cauldron) gains them with it. [] for any other line.
function _linesOfAbility(lines, i) {
  const own = _modalActivatedHeader(lines[i]) || _modalTriggerHeader(lines[i]) ? /^\s*\u2022/ : /\broll a d20\b/i.test(lines[i]) ? _D20_ROW_RE : null;
  const below = [];
  for (let j = i + 1; own && j < lines.length && own.test(lines[j]); j++) below.push(lines[j]);
  return below;
}
/* Every line with the lines of its own below it: [line, below]. A mode or row is no entry itself. */
function _abilityEntries(lines) {
  const out = [];
  for (let i = 0; i < lines.length; i++) {
    const below = _linesOfAbility(lines, i);
    out.push([lines[i], below]);
    i += below.length;
  }
  return out;
}
// Grant a gained ability and the lines below it.
function _grantGained(state, ability, below, changes, from, effect) {
  if (_grantAbility(state, ability, changes, `Gained ${from}: "${[ability, ...below].join(' ')}"`, effect)) state.abilities.push(...below);
}
// The card most recently exiled with the source (imprint), or null.
function _lastImprinted(sourceId) {
  const entries = _getImprintedExileEntries(sourceId);
  return entries.length ? entries[entries.length - 1] : null;
}
function _loseCreatureTypes(state, changes) {
  state.isAllCreatureTypes = false;
  const set = TypeCatalog.getSubtypeCategory('creature');
  state.subtypes = set.size > 0 ? state.subtypes.filter(s => !set.has(s)) : [];
  changes.push('Lost all creature types');
}
// The other cards of a mutate stack follow the card in it (CR 702.140).
function _setOnStack(allSt, id, key, value) {
  for (const m of Battlefield.getStack(id) || []) {
    const st = m !== id && allSt.get(m);
    if (st) st[key] = value;
  }
}
// A zone card's rules text as lines, its own name (or short name) read as "this card".
function _zoneAbilityLines(card) {
  const oracle = card.oracle_text || card.oracleText || '';
  if (!oracle) return [];
  return _textLines(_replaceProperNounSelfRef(card.name, oracle, false, _hasShortName(card)).replace(/\s*\([^)]*\)/g, '').replace(/  +/g, ' ').trim());
}
// (Any full-name reference the proper-noun pass missed.)
const _renameSelf = (ab, name) => ab.replace(new RegExp('(?<!\\bnamed )\\b' + _escapeRegex(name) + '\\b', 'gi'), 'this card');
// Graveyard / exile grants do nothing while their cards lose all abilities (Yixlid Jailer, CR 613.8).
const _zoneLosesAbilities = (zone) => Battlefield.effects.some(e => e.type === EFFECT_TYPE.REMOVE_ABILITIES &&
  e.appliesToNonBattlefieldZones && Array.isArray(e.nonBattlefieldZones) && e.nonBattlefieldZones.includes(zone) &&
  e.sourceId && Battlefield.getPermById(e.sourceId));

/* [KEY: APPLY-EFFECT]  —  Apply a single effect to a mutable state. Returns description of what changed. */
/* The number an exchange gives (params.exchange), as it was when the ability resolved: a player's life total, the power of the creature picked, or
   the source's own. Null while it is not known: no opponent or creature picked. */
function _exchangedNumber(effect) {
  const row = Battlefield.getPermById(effect.sourceId), { with: other, stat } = effect.params.exchange;
  if (!row) return null;
  if (other === 'you' || other === 'opponent') {
    const id = other === 'you' ? row.controller || row.owner : row._targetOpponentPlayerId;
    const pl = id && Battlefield.players.find(p => p.id === id);
    return pl ? _asItResolved(effect, () => pl.gameState.currentLife ?? 20) : null;
  }
  const target = (Battlefield.effects.find(e => e.sourceId === effect.sourceId && (e.params || {}).exchange && e.params.exchange.with === 'source') || {}).targetId;
  if (!target) return null;
  const was = effect._firedAtStates && effect._firedAtStates.get(other === 'source' ? row.abilitySourceId : target);
  return was ? was[stat] ?? 0 : null;
}

/* A permanent that is a copy, as the card a copy of it is made from (CR 707.2). */
function _cardOfCopy(st) {
  const _subs = (st.subtypes && st.subtypes.length) ? ' — ' + st.subtypes.join(' ') : '';
  return {
    name: st.name,
    type_line: [...(st.supertypes || []), ...(st.types || [])].join(' ') + _subs,
    // (With its "enter as a copy of" line, which oracleText leaves out, and without the mana abilities of its land types.)
    oracle_text: st.copiableText || '',
    colors: [...(st.colors || [])],
    power: st.power != null ? String(st.power) : undefined,
    toughness: st.toughness != null ? String(st.toughness) : undefined,
    cmc: st.manaValue || 0,
    mana_cost: st.manaCost || '',
    loyalty: st.copySource.loyalty,
    ...((st.addedLines || []).length ? { addedLines: [...st.addedLines] } : {}),
    form: _formAfter(_chosenFormOf(Battlefield.getPermById(st.permId)), st.form || st.formBefore),
    ...(st.room ? _roomCard(st.room) : {}),
    ...(st.flipFaces ? { flipFaces: st.flipFaces } : {}),
  };
}

function applyEffect(state, effect, context) {
  const changes = [];
  let P = effect.params;
  switch (effect.type) {
    case EFFECT_TYPE.ADD_TYPE:
      if (P.gainsAllLandTypes && P.nonbasicOnly) {
        // "Every nonbasic land type" (Planar Nexus): no basic land mana ability (CR 305.7).
        let added = 0;
        for (const lt of TypeCatalog.officialSubtypes.land) {
          if (!BASIC_LAND_MANA[lt] && _pushNew(state.subtypes, lt)) added++;
        }
        if (added) changes.push(`Gained every nonbasic land type (${added})`);
        break;
      }
      if (P.gainsAllLandTypes) {
        if (!state.isAllLandTypes) { state.isAllLandTypes = true; changes.push('Gained all land types'); }
        let added = 0;
        for (const lt of TypeCatalog.officialSubtypes.land) {
          if (_pushNew(state.subtypes, lt)) added++;
          if (BASIC_LAND_MANA[lt]) _pushNew(state.abilities, BASIC_LAND_MANA[lt], changes, `Gained intrinsic mana ability: ${BASIC_LAND_MANA[lt]}`);
        }
        if (added) changes.push(`Materialized ${added} land subtypes`);
        break;
      }
      if (P.gainsAllCreatureTypes) {
        if (!['Creature', 'Kindred', 'Tribal'].some(t => state.types.includes(t))) break;   // (CR 205.3d)
        if (!state.isAllCreatureTypes) { state.isAllCreatureTypes = true; changes.push('Gained all creature types'); }
        // Every creature type is written into subtypes, so REMOVE_TYPE can strip one
        // (Werewolf Pack Leader's "isn't a Human") and filters need only `subtypes.includes`.
        let added = 0;
        for (const ct of TypeCatalog.everyCreatureType()) if (_pushNew(state.subtypes, ct)) added++;
        if (added) changes.push(`Materialized ${added} creature subtypes`);
        break;
      }
      // Imprint: the creature types of the last creature card exiled with it — Duplicant. They
      // replace the ones it had; "It's still a Shapeshifter" keeps that one (CR 205.1a, 205.1b).
      // No imprinted card changes nothing, so the inspector shows no row.
      if (P.fromImprintedCardCreatureTypes) {
        const exiled = _lastCreatureCardExiledWith(effect.sourceId);
        if (!exiled) break;
        const { creatureTypes } = _exiledCreatureValues(exiled);
        // An exiled changeling has every creature type, so Duplicant does too.
        const everyType = _cardIsEveryCreatureType(exiled.card);
        const before = state.subtypes.slice();
        const kept = before.filter(s => s === 'Shapeshifter' || !TypeCatalog.isCreatureType(s));
        state.subtypes = [...new Set([...kept, ...creatureTypes])];
        state.isAllCreatureTypes = everyType;
        const lost = before.filter(s => !state.subtypes.includes(s));
        const added = state.subtypes.filter(s => !before.includes(s));
        if (everyType) {
          if (added.length) changes.push(`Gained all creature types from imprinted "${exiled.card.name}".`);
        } else if (lost.length) {
          changes.push(`Replaced its creature types other than Shapeshifter with those of imprinted "${exiled.card.name}"${creatureTypes.length ? ': ' + creatureTypes.join(', ') : ''}.`);
        } else if (added.length) {
          changes.push(`Added ${added.length} creature subtype(s) from imprinted "${exiled.card.name}": ${added.join(', ')}.`);
        }
        break;
      }
      for (const sup of (P.supertypes || [])) _pushNew(state.supertypes, sup, changes, `Added supertype "${sup}"`);
      for (const t of (P.types || [])) _pushNew(state.types, t, changes, `Added type "${t}"`);
      for (const st of (P.subtypes || [])) {
        // CR 205.3b: only a creature or kindred has creature subtypes. A target that lost its type
        // in an earlier layer gains none, though the rest of the ability still applies.
        if (TypeCatalog.isCreatureType(st) && !state.types.includes('Creature') && !state.types.includes('Kindred')) continue;
        // CR 305.6: a basic land subtype grants its intrinsic mana ability.
        if (_pushNew(state.subtypes, st, changes, `Added subtype "${st}"`) && BASIC_LAND_MANA[st]) {
          _pushNew(state.abilities, BASIC_LAND_MANA[st], changes, `Gained intrinsic mana ability: ${BASIC_LAND_MANA[st]}`);
        }
      }
      break;

    case EFFECT_TYPE.REMOVE_TYPE:
      // "loses all creature types" — strip every creature subtype (Layer 4, not Layer 6)
      if (P.losesAllCreatureTypesOnly) { _loseCreatureTypes(state, changes); break; }
      // "loses all land types" (Alpine Moon): every land subtype, and with a basic land type
      // goes the mana ability that type gave (CR 305.6).
      if (P.losesAllLandTypesOnly) {
        state.isAllLandTypes = false;
        const _ltSet = TypeCatalog.getSubtypeCategory('land');
        const lost = state.subtypes.filter(s => _ltSet.has(s));
        state.subtypes = state.subtypes.filter(s => !_ltSet.has(s));
        const lostMana = lost.map(s => BASIC_LAND_MANA[s]).filter(Boolean);
        if (lostMana.length) state.abilities = state.abilities.filter(a => !lostMana.includes(a));
        changes.push(lost.length ? `Lost all land types (${lost.join(', ')})` : 'Lost all land types');
        break;
      }
      // Devotion condition: no removal while devotion meets the threshold (effectAppliesToPerm
      // gates this first; this is a fallback).
      if (P.devotionCondition && effect._allStates) {
        const sourceState = effect._allStates.get(effect.sourceId);
        const { colors, threshold } = P.devotionCondition;
        const total = _devotionTo(colors, effect._allStates, sourceState ? sourceState.controller : null);
        if (total >= threshold) break;
        changes.push(`Devotion ${total} < ${threshold}: not a creature.`);
      }
      for (const t of (P.types || [])) {
        const i = state.types.indexOf(t);
        if (i < 0) continue;
        state.types.splice(i, 1);
        changes.push(`Removed type "${t}"`);
        // CR 205.1a: a card that loses a type loses that type's subtypes. (Creature and kindred
        // share their subtypes, as instant and sorcery do: they stay while it has the other.)
        const kindOf = (type) => TypeCatalog._typeToCategory[type];
        const associatedSubs = kindOf(t) && state.types.some(other => kindOf(other) === kindOf(t))
          ? new Set() : TypeCatalog.getSubtypesForCardType(t);
        if (associatedSubs.size) {
          state.subtypes = state.subtypes.filter(s => {
            if (!associatedSubs.has(s)) return true;
            changes.push(`Removed subtype "${s}" (associated with lost type "${t}")`);
            return false;
          });
        }
        if (t === 'Creature' && state.isAllCreatureTypes && !state.types.includes('Kindred') && !state.types.includes('Tribal')) {
          state.isAllCreatureTypes = false;
          changes.push('Lost all creature types (no longer a Creature or Kindred)');
        }
        if (t === 'Land') state.isAllLandTypes = false;
      }
      for (const sup of (P.supertypes || [])) {
        const i = state.supertypes.indexOf(sup);
        if (i >= 0) { state.supertypes.splice(i, 1); changes.push(`Removed supertype "${sup}"`); }
      }
      for (const s of (P.subtypes || [])) {
        const i = state.subtypes.indexOf(s);
        if (i >= 0) { state.subtypes.splice(i, 1); changes.push(`Removed subtype "${s}"`); }
      }
      if (P.becomesAura) {
        if (!state.types.includes('Enchantment')) { state.types.push('Enchantment'); changes.push('Added type "Enchantment"'); }
        if (!state.subtypes.includes('Aura')) { state.subtypes.push('Aura'); changes.push('Added subtype "Aura"'); }
        if (!state.abilities.some(a => /^enchant creature$/i.test(a))) { state.abilities.push('Enchant creature'); changes.push('Added ability "Enchant creature"'); }
      }
      break;

    case EFFECT_TYPE.SET_TYPE: {
      const oldTypes = [...state.types];
      const oldSub = [...state.subtypes];
      let landSubtypesWereReplaced = false;

      if (P.replaceSubtypeCategory) {
        const cat = P.replaceSubtypeCategory;
        const catSet = TypeCatalog.getSubtypeCategory(cat);
        if (!P.keepTypes) state.types = [...new Set(P.types || [])];
        for (const t of P.addTypes || []) if (!state.types.includes(t)) { state.types.push(t); changes.push(`Added type "${t}"`); }
        // CR 205.3d: a creature type only for a creature or kindred. Purphoros turned to a Frog while your devotion is too low is no Frog.
        const fits = cat !== 'creature' || ['Creature', 'Kindred', 'Tribal'].some(t => state.types.includes(t));
        state.subtypes = [...new Set([...state.subtypes.filter(s => !catSet.has(s)), ...(fits ? P.subtypes || [] : [])])];
        changes.push(`Replaced ${cat} subtypes: [${oldSub.join(', ')}] → [${state.subtypes.join(', ')}]`);
        if (cat === 'land') landSubtypesWereReplaced = true;
      } else {
        // Types are overwritten only when given; undefined keeps them.
        if (P.types !== undefined) {
          state.types = [...new Set(P.types)];
          changes.push(`Set types to [${state.types.join(', ')}] (was [${oldTypes.join(', ')}])`);
        }
        const suppliedSub = [...new Set(P.subtypes || [])];
        // CR 205.1a: setting card types leaves alone the subtypes that belong to a card type
        // the object still has (a Vehicle that "becomes an artifact creature" is still a
        // Vehicle). New subtypes replace the old ones of their own set only ("becomes an
        // Insect artifact creature" swaps the creature types and keeps Equipment).
        let keptSub = [];
        if (P.types !== undefined) {
          const sets = [...new Set(state.types.map(t => (t === 'Kindred' || t === 'Tribal') ? 'Creature' : t))]
            .map(t => TypeCatalog.getSubtypesForCardType(t))
            .filter(set => set && set.size && !suppliedSub.some(s => set.has(s)));
          keptSub = oldSub.filter(s => sets.some(set => set.has(s)));
        }
        state.subtypes = [...new Set([...keptSub, ...suppliedSub])];
        if (!P.types) {
          changes.push(`Set subtypes to [${state.subtypes.join(', ')}] (was [${oldSub.join(', ')}])`);
        } else {
          if (suppliedSub.length) changes.push(`Set subtypes to [${suppliedSub.join(', ')}]`);
          if (keptSub.length) changes.push(`Kept subtypes [${keptSub.join(', ')}] (their card type remains)`);
          // CR 205.1a: note the subtypes lost with their card type.
          const newSubSet = new Set(state.subtypes);
          for (const t of oldTypes.filter(t => !state.types.includes(t))) {
            const assoc = TypeCatalog.getSubtypesForCardType(t);
            if (!assoc || !assoc.size) continue;
            for (const s of oldSub) {
              if (assoc.has(s) && !newSubSet.has(s)) changes.push(`Removed subtype "${s}" (associated with lost type "${t}")`);
            }
          }
        }
        if (state.types.includes('Land') && suppliedSub.some(s => BASIC_LAND_MANA[s])) landSubtypesWereReplaced = true;
      }

      if (!P.keepSupertypes && P.supertypes !== undefined) state.supertypes = [...new Set(P.supertypes)];

      // Types set in the place of others end "is every creature type" / "every land type" (CR 205.1a: Darksteel Mutation on a changeling, Blood Moon
      // on a land with an everything counter).
      for (const [cat, all] of [['creature', 'isAllCreatureTypes'], ['land', 'isAllLandTypes']]) {
        if (!state[all]) continue;
        const set = TypeCatalog.getSubtypeCategory(cat), many = (subs) => subs.filter(x => set.has(x)).length;
        if (many(state.subtypes) < many(oldSub)) state[all] = false;
      }

      // CR 205.1b: only a creature (or kindred) has creature types.
      if (!state.types.includes('Creature') && !state.types.includes('Kindred') &&
          !state.types.includes('Tribal') && state.isAllCreatureTypes) {
        state.isAllCreatureTypes = false;
        changes.push('Lost all creature types (no longer a Creature or Kindred)');
      }

      // Rule 305.7: setting land subtypes removes all rules-text abilities and grants the
      // intrinsic mana ability of each new basic land subtype.
      if (landSubtypesWereReplaced && state.types.includes('Land')) {
        if (state.abilities.length > 0) changes.push(`Rule 305.7: Removed abilities: [${state.abilities.join('; ')}]`);
        state.abilities = [];
        state.hasChangeling = false;
        state.abilitiesRemovedBy305_7 = true;
        _noteAbilitiesGone(state, effect);
        const manaAbilities = state.subtypes.filter(s => BASIC_LAND_MANA[s]).map(s => BASIC_LAND_MANA[s]);
        if (manaAbilities.length > 0) {
          state.abilities = [...manaAbilities];
          changes.push(`Rule 305.7: Granted mana abilities: [${manaAbilities.join('; ')}]`);
        }
      }
      break;
    }

    case EFFECT_TYPE.ADD_ABILITY: {
      // "The same is true for … hexproof, … protection, …" (Death-Mask Duplicant, Rayami): each variant of
      // that keyword on the exiled or graveyard cards ("Protection from red", "Hexproof from white"), CR 702.1c.
      if (P.variantsFromExile) {
        const { keyword, which } = P.variantsFromExile;
        const seen = new Set(_printedKeywords({ oracle_text: state.abilities.join('\n') }).map(a => a.toLowerCase()));
        for (const variant of _variantsOf(which, keyword, effect, effect._allStates)) {
          if (!seen.has(variant.toLowerCase())) _grantAbility(state, variant, changes, `Added ability "${variant}"`, effect);
        }
        break;
      }
      // "… has all abilities of ability stickers on this Equipment" (Pin Collection), "… on other
      // permanents you own" (Clandestine Chameleon): the abilities those stickers give, read off
      // the stickers themselves (CR 123.7a: even if the object no longer has them).
      if (P.fromAbilityStickers) {
        const src = Battlefield.getPermById(effect.sourceId);
        if (!src) break;
        const holders = P.fromAbilityStickers === 'source' ? [src]
          : Battlefield.permanents.filter(p => p.id !== src.id && !p.isManualEffect && !p.phasedOut && !p.isEmblem &&
              (p.owner || 'player_0') === (src.owner || 'player_0'));
        // (A card in its owner's graveyard keeps its stickers, CR 123.5.)
        if (P.andGraveyard) {
          const pl = Battlefield.getPlayer(src.owner || 'player_0');
          for (const c of ((pl && pl.graveyard) || [])) if (c && c.stickers) holders.push({ name: c.name, stickers: c.stickers, inGraveyard: true });
        }
        for (const p of holders) {
          for (const s of (p.stickers || [])) {
            if (s.kind !== 'ability' || !s.text || state.abilities.includes(s.text)) continue;
            _grantAbility(state, s.text, changes, `Added ability "${s.text}" (ability sticker on ${p.name}${p.inGraveyard ? ' in the graveyard' : ''})`, effect);
          }
        }
        break;
      }
      let ab = P.zoneKeyword ? _zoneKeywordText(P, effect, state) : P.ability;
      // xSource: {X} in the granted text is a value read now.
      if (ab && P.xSource === 'target_mana_value') {
        ab = ab.replace('{X}', `{${state.manaValue || 0}}`);   // Bludgeon Brawl: its own mana value
      } else if (ab && P.xSource === 'source_power' && effect._allStates) {
        const srcSt = effect._allStates.get(effect.sourceId);
        ab = ab.replace('{X}', `{${srcSt ? (srcSt.power || 0) : 0}}`);
      }
      // "Annihilator X, where X is …" (Ulamog, the Defiler): the number, once the board gives it.
      if (ab && P.xCount && effect._allStates) {
        const n = _computeForEachCount(P.xCount, effect._allStates, state, effect);
        if (n != null) ab = ab.replace(/\bX\b/, String(n));
      }
      // "{mana value}" (Bludgeon Brawl's "Equipped creature gets +N/+0") is written as the number,
      // so the text reads plainly and the MODIFY_PT boost scanner parses it.
      if (ab && /\{mana value\}/i.test(ab)) ab = ab.replace(/\{mana value\}/gi, String(state.manaValue || 0));
      // "Protection from the color of your choice" (Gods Willing): nothing until it is chosen.
      if (P.protectionChoice) {
        if (!P.protectionChoice.chosen) break;
        ab = `${P.protectionChoice.keyword} from ${P.protectionChoice.chosen}`;
      }
      // "Protection from each of its colors" (Earnest Fellowship), "… each of that creature's colors" (Eowyn, Fearless Knight: the picked one's,
      // as it was when the ability was fired): the colors it has, none for a colorless one.
      // Likewise "… each color among permanents you control" (Pledge of Loyalty) and "… each color that's not in your commander's color
      // identity" (Commander's Plate; without a commander nothing, CR 903.4f).
      const qualityColors = ab && _protectionColors(ab, effect, state);
      if (qualityColors) {
        const words = Object.keys(_COLOR_NAME_TO_CODE).filter(name => qualityColors.includes(_COLOR_NAME_TO_CODE[name]));
        if (!words.length) break;
        ab = 'Protection from ' + words.join(' and from ');
      }
      // "Protection from each of your opponents" (Cliffside Rescuer): one line for each.
      if (ab && /^protection from each of your opponents$/i.test(ab)) {
        const you = getEffectControllerId(effect, effect._allStates);
        for (const pl of Battlefield.players) {
          if (pl.id === you) continue;
          const line = 'Protection from ' + pl.name;
          if (_grantAbility(state, line, changes, `Added ability "${line}"`, effect))
            state.protectedFromPlayers = [...(state.protectedFromPlayers || []), { ability: line, playerId: pl.id }];
        }
        break;
      }
      // "Protection from the chosen player" (True-Name Nemesis): the line names the player, and which one it is is noted beside it.
      const fromPlayer = _protectionPlayer(ab, effect.sourceId);
      if (fromPlayer !== undefined) {
        const chosen = fromPlayer && Battlefield.getPlayer(fromPlayer);
        if (!chosen && /^protection from that player\b/i.test(ab)) break;
        if (chosen) {
          ab = ab.replace(/(?:the chosen|that) player/i, chosen.name);
          state.protectedFromPlayers = [...(state.protectedFromPlayers || []), { ability: ab, playerId: chosen.id }];
        }
      }
      // A status or a rule about attacking, blocking or targeting ("Goaded by Player 1", "Can't
      // attack Player 1 unless Player 2 pays {2}") is a trait only, never a line of rules text.
      if (ab && P.traitOnly) {
        // "Can't have counters put on it": noted for the counter controls. Counters already on it stay (CR 614.17a).
        if (P.cantHaveCounters) {
          const by = _effectCardName(effect, effect._allStates);
          state.cantHaveCounters = [...(state.cantHaveCounters || []), ...P.cantHaveCounters.map(kind => ({ kind, by }))];
          // (The card's own rule is in its text: no trait, as for its own "can't block".)
          if (effect.selfTarget && !effect.isSpellEffect) { changes.push(ab); break; }
        }
        // "Can't become untapped": noted for the tap controls and a {Q} cost.
        if (P.cantUntap) {
          state.cantUntap = [...(state.cantUntap || []), { by: _effectCardName(effect, effect._allStates) }];
          if (effect.selfTarget && !effect.isSpellEffect) { changes.push(ab); break; }
        }
        // "Can't be turned face up", "can't transform": noted for the controls that do it.
        if (P.cantTurn) {
          state.cantTurn = [...(state.cantTurn || []), { how: P.cantTurn, by: _effectCardName(effect, effect._allStates) }];
          if (effect.selfTarget && !effect.isSpellEffect) { changes.push(ab); break; }
        }
        // "Can't be enchanted by other Auras", "can't be equipped": noted for whatever attaches (_attachStop).
        if (P.cantBeAttached) {
          state.cantBeAttached = [...(state.cantBeAttached || []), { how: P.cantBeAttached.how, except: P.cantBeAttached.other ? effect.sourceId : null, keeps: P.cantBeAttached.keeps, by: _effectCardName(effect, effect._allStates) }];
          if (effect.selfTarget && !effect.isSpellEffect) { changes.push(ab); break; }
        }
        // "Can be the target … as though it didn't have hexproof": noted for the target pickers (_targetableDespite).
        if (P.targetableDespite) {
          const srcPerm = Battlefield.getPermById(effect.sourceId), { keyword, by } = P.targetableDespite;
          const who = by === 'you' ? (srcPerm && srcPerm.controller) || getEffectControllerId(effect, effect._allStates) : by ? (srcPerm && srcPerm._targetPlayerId) : null;
          if (by && !who) break;   // (No player picked yet: Autumn Willow.)
          state.targetableDespite = [...(state.targetableDespite || []), { keyword, by: who }];
        }
        // "Can't become suspected" (Airtight Alibi): a later suspect effect does nothing; one already suspected stays so.
        if (ab === 'Suspected' && !state.traits.includes(ab) && state.traits.includes("Can't become suspected")) { changes.push('Not suspected: it can\'t become suspected'); break; }
        // "No longer suspected" (Absolving Lammasu): the trait goes, and the menace it gave with it, not a menace the creature has another way.
        if (P.endsTrait) {
          const gone = state.traits.filter(t => t === P.endsTrait || t.startsWith(P.endsTrait + ' by '));
          state.traits = state.traits.filter(t => !gone.includes(t));
          for (const t of gone) changes.push(`Lost trait "${t}"`);
          if (gone.length && P.endsTrait === 'Suspected' && state.suspectedMenace) {
            state.abilities = state.abilities.filter(a => a !== 'Menace');
            state.suspectedMenace = false;
            changes.push('Removed ability "Menace" (no longer suspected)');
          }
          break;
        }
        // "Can't be the target of blue or black spells": noted for the lists of targets (_targetStop), with whose opponents "your opponents" are.
        const noTarget = /^Can't be the targets? of (.+)$/i.exec(ab);
        if (noTarget) {
          const srcPerm = Battlefield.getPermById(effect.sourceId);
          state.cantBeTargeted = [...(state.cantBeTargeted || []), { words: noTarget[1], you: (srcPerm && srcPerm.controller) || getEffectControllerId(effect, effect._allStates) }];
        }
        const trait = _resolveTraitText(ab, effect, state);
        if (trait && _pushNew(state.traits, trait, changes, `Gained trait "${trait}"`)) state.traitBy = { ...state.traitBy, [trait]: _effectCardName(effect, effect._allStates) };
        // A suspected creature has menace for as long as it is suspected (CR 701.60c).
        if (ab === 'Suspected' && state.types.includes('Creature') && !_hasAbility(state, 'Menace')) {
          if (_grantAbility(state, 'Menace', changes, 'Added ability "Menace" (suspected)', effect)) state.suspectedMenace = true;
        }
        break;
      }
      if (ab) {
        // Granted twice, most abilities stack (activated, triggered as exalted, flanking and battle cry are, ward); a static keyword
        // that does nothing more the second time is not added again.
        const preventDuplicate = /^(?:flying|lifelink|double strike|first strike|trample|vigilance|deathtouch|hexproof|shroud|indestructible|defender|menace|reach|haste|flash|changeling|fear|intimidate|skulk|shadow|horsemanship|plainswalk|islandwalk|swampwalk|mountainwalk|forestwalk|phasing|undying|persist|infect|wither|affinity|convoke|cascade|rebuke|partner)(?:\s*$|\s*\()/i.test(ab.toLowerCase().trimStart());
        if (state.suspectedMenace && ab === 'Menace') state.suspectedMenace = false;   // (Now it has menace from this effect too.)
        if (!preventDuplicate || !_hasAbility(state, ab)) {
          if (_grantAbility(state, ab, changes, `Added ability "${ab}"`, effect) && /\bchangeling\b/i.test(ab)) state.hasChangeling = true;
        }
      }
      // A trait ability ("Has all card names") is also kept in traits.
      if (P.isTrait && ab) _pushNew(state.traits, ab);
      break;
    }

    case EFFECT_TYPE.REMOVE_ABILITIES: {
      // "… and can't have or gain flying" (CR 113.11): noted on the state, where every later grant reads it.
      const noteCantHave = () => {
        if (!P.cantHave) return;
        const by = _effectDisplayName(effect, effect._allStates);
        state.cantHave = [...(state.cantHave || []), ...P.cantHave.map(ability => ({ ability, by }))];
        changes.push(`Can't have or gain ${P.cantHave.map(a => a === null ? 'abilities' : `"${a}"`).join(' or ')}`);
      };
      // Type-only removal: "loses all creature types" without touching abilities.
      if (P.losesAllCreatureTypesOnly) { _loseCreatureTypes(state, changes); break; }
      // "Loses flying", "loses deathtouch": only a standalone keyword ability ("Flying", "Ward {2}",
      // "Protection from red"), never a keyword inside a sentence ("Equipped creature has lifelink.").
      if (P.specificAbilities && P.specificAbilities.length > 0) {
        const toRemove = P.specificAbilities.map(a => a.toLowerCase());
        const named = (a) => toRemove.some(r => _isAbilityNamed(a, r));
        const removed = state.abilities.flatMap(a => _abilitiesOnLine(a).filter(named));
        // (Of "Flying, vigilance, haste" only the flying goes.)
        state.abilities = state.abilities.flatMap(a => {
          if (!named(a)) return [a];
          const kept = _abilitiesOnLine(a).filter(p => !named(p));
          return kept.length ? [kept.map((p, i) => i ? p.charAt(0).toLowerCase() + p.slice(1) : p).join(', ')] : [];
        });
        if (removed.length > 0) changes.push(`Removed specific abilities: [${removed.join(', ')}]`);
        noteCantHave();
        break;
      }
      // exceptManaAbilities: keep abilities that add mana (contain "add " but don't target)
      if (P.exceptManaAbilities) {
        const kept = state.abilities.filter(a => /\badd\s/i.test(a) && !/\btarget\b/i.test(a));
        const removed = state.abilities.filter(a => !kept.includes(a));
        if (removed.length > 0) changes.push(`Removed non-mana abilities: [${removed.join(', ')}]`);
        if (kept.length > 0) changes.push(`Kept mana abilities: [${kept.join(', ')}]`);
        state.abilities = kept;
        state.hasChangeling = false;
        state.allAbilitiesRemoved = true;
        _noteAbilitiesGone(state, effect);
        break;
      }
      if (state.abilities.length > 0) changes.push(`Removed abilities: [${state.abilities.join(', ')}]`);
      state.abilities = [];
      state.hasChangeling = false;
      // Effects from this permanent's rules text are now dead.
      state.allAbilitiesRemoved = true;
      _noteAbilitiesGone(state, effect);
      // Changeling gave every creature type in layer 4, so losing it in layer 6 keeps them;
      // only "loses all creature types" takes them.
      if (P.losesAllCreatureTypes) _loseCreatureTypes(state, changes);
      if (P.replaceWith) {
        for (const ab of P.replaceWith) _grantAbility(state, ab, changes, '', effect);
        state.hasChangeling = _hasChangeling(state.abilities);
        if (state.abilities.length) changes.push(`Granted: [${state.abilities.join(', ')}]`);
      }
      noteCantHave();
      break;
    }

    case EFFECT_TYPE.SET_PT:
      if (state.types.includes('Creature')) {
        const oldP = state.power, oldT = state.toughness;
        // "Its base power becomes the first result and its base toughness becomes the second
        // result" (Vedalken Squirrel-Whacker): the results typed on the source's row. Nothing
        // typed changes nothing.
        if (P.fromRollResults) {
          const holder = Battlefield.getPermById(effect.sourceId);
          const rolled = (holder && holder.rollResults) || [];
          if (rolled[0] == null && rolled[1] == null) break;
          if (rolled[0] != null) state.power = rolled[0];
          if (rolled[1] != null) state.toughness = rolled[1];
          changes.push(`Set P/T to ${state.power}/${state.toughness} from the die results (was ${oldP}/${oldT})`);
          break;
        }
        // Imprint: P/T of the last creature card exiled with it — Duplicant. None: no change, no row.
        if (P.fromImprintedCardPT) {
          const exiled = _lastCreatureCardExiledWith(effect.sourceId);
          if (!exiled) break;
          ({ power: state.power, toughness: state.toughness } = _exiledCreatureValues(exiled));
          changes.push(`Set P/T to ${state.power}/${state.toughness} from imprinted "${exiled.card.name}" (was ${oldP}/${oldT})`);
          break;
        }
        // Numbers taken from another object as the ability resolved (Belligerent Yearling,
        // Riptide Mangler): read from the snapshot the ability was fired against.
        if (P.ptFromRef) {
          const refId = P.refPermId;
          let ref = refId && effect._firedAtStates && effect._firedAtStates.get(refId);
          if (!ref && refId) {
            const rp = Battlefield.getPermById(refId);
            if (rp) ref = { power: rp.printedPower, toughness: rp.printedToughness };
          }
          if (!ref) break;
          const val = (spec) => (parseInt(ref[spec.stat], 10) || 0) + spec.add;
          const { power: ps, toughness: tsp } = P.ptFromRef;
          if (ps) state.power = val(ps);
          if (tsp) state.toughness = val(tsp);
          changes.push(`Set ${ps && tsp ? 'P/T' : ps ? 'power' : 'toughness'} to ${ps && tsp ? state.power + '/' + state.toughness : ps ? state.power : state.toughness} (was ${oldP}/${oldT})`);
          break;
        }
        // "Exchange your life total with this creature's toughness" (Tree of Redemption), "exchange its power and the power of …" (Serene Master).
        if (P.exchange) {
          const { stat } = P.exchange, value = _exchangedNumber(effect);
          if (value === null) break;
          changes.push(`Set ${stat} to ${value} (was ${state[stat]})`);
          state[stat] = value;
          break;
        }
        // Numbers off the cards linked to the source (Amplifire's revealed card, the creatures
        // Dracoplasm had sacrificed). A total with nothing linked is 0/0; an effect that needs
        // its card (linkedRequired) changes nothing until one is linked.
        if (P.fromLinkedCards) {
          const linked = _linkedCardsPT(effect.sourceId);
          if (!linked && P.linkedRequired) break;
          const k = P.linkedMultiplier || 1;
          state.power = (linked ? linked.power : 0) * k;
          state.toughness = (linked ? linked.toughness : 0) * k;
          changes.push(`Set P/T to ${state.power}/${state.toughness} from the linked cards (was ${oldP}/${oldT})`);
          break;
        }
        // "Its toughness becomes its loyalty" (Planeswalkerificate): its loyalty counters now.
        if (P.toughnessFromCounter) {
          state.toughness = (state.counters && state.counters[P.toughnessFromCounter]) || 0;
          changes.push(`Set toughness to ${state.toughness}, its ${P.toughnessFromCounter} (was ${oldT})`);
          break;
        }
        if (P.useMV) {
          state.power = state.toughness = state.manaValue;
        } else if (P.useCountOf !== undefined) {
          const raw = effect._allStates ? _computeForEachCount(P.useCountOf, effect._allStates, state, effect) : null;
          state.power = state.toughness = raw ?? state.cdaUserValue ?? 0;
        } else if (P.powerOnly) {
          // "has base power N" (Singing Tree): toughness is untouched.
          state.power = P.power;
          changes.push(`Set power to ${state.power} (was ${oldP})`);
          break;
        } else if (P.toughnessOnly) {
          // "have base toughness N" (Maha, Its Feathers Night): power is untouched.
          state.toughness = P.toughness;
          changes.push(`Set toughness to ${state.toughness} (was ${oldT})`);
          break;
        } else {
          state.power = P.power;
          state.toughness = P.toughness;
        }
        changes.push(`Set P/T to ${state.power}/${state.toughness} (was ${oldP}/${oldT})`);
      }
      break;

    case EFFECT_TYPE.MODIFY_PT:
      if (state.types.includes('Creature')) {
        let modPow = P.power;
        let modTou = P.toughness;
        // "Double [its] power / toughness" (CR 107.16): a boost of the value it has now, both read
        // before either changes. (Tripled, or doubled X times: ptFactor; it grows by factor - 1 times itself.)
        if (P.doublePower || P.doubleToughness) {
          const k = (P.ptFactor || 2) - 1;
          if (P.doublePower) modPow = state.power * k;
          if (P.doubleToughness) modTou = state.toughness * k;
        }
        // "+X/+X where X is [its | this creature's] power/toughness": charFrom 'self' reads the
        // recipient (Berserk: +X/+0, X = its power), 'source' the source; charWhich picks which
        // characteristic is X, charPowerDim / charToughDim which dimensions receive it. (A negative one is 0, CR 107.1b; doubling, above, is not.)
        if (P.charBoost) {
          const from = P.charFrom === 'source' ? effect._allStates && effect._allStates.get(effect.sourceId) : state;
          const xVal = Math.max(0, (from && from[P.charWhich === 'toughness' ? 'toughness' : 'power']) || 0);
          if (P.charPowerDim) modPow = xVal;
          if (P.charToughDim) modTou = xVal;
        }
        // "+4/-X, where X is its toughness minus 1" (Blood Lust): the toughness the target had as
        // the spell or ability resolved; failing a snapshot, what it has now.
        if (P.toughnessLessOwn !== undefined) {
          const src = Battlefield.getPermById(effect.sourceId);
          const snaps = effect._firedAtStates || (src && src._castStates) || null;
          const snap = snaps && effect.targetId ? snaps.get(effect.targetId) : null;
          const tough = snap && typeof snap.toughness === 'number' ? snap.toughness : (state.toughness || 0);
          modTou = -Math.max(0, tough - P.toughnessLessOwn);
        }
        // The Equipment tracker (+0/+0) carries the boost only of Equipment gained at runtime
        // (Armed with Proof gives a Clue "Equipped creature gets +2/+0"), read off the source's
        // abilities. Parsed Equipment (Bonesplitter) has its own MODIFY_PT, which would count twice.
        if (effect._isEquipTargetEff && effect._allStates) {
          const srcState = effect._allStates.get(effect.sourceId), lines = _equipTrackerLines(effect, srcState);
          if (lines.length) [modPow, modTou] = _equipTrackerBoost(lines, srcState.manaValue);
        }
        // Imprint: the P/T (Phyrexian Ingester) or mana value (Idris, Soul of the TARDIS) of the
        // card most recently exiled with this source.
        if (P.fromExiledCardPT) {
          const last = _lastImprinted(effect.sourceId);
          [modPow, modTou] = ['power', 'toughness'].map(k => Math.max(0, (last && last.card && parseInt(last.card[k], 10)) || 0));
        }
        if (P.fromRollResults) [modPow, modTou] = [0, 1].map(i => ((Battlefield.getPermById(effect.sourceId) || {}).rollResults || [])[i] || 0);
        if (P.fromExiledCardMV) {
          const last = _lastImprinted(effect.sourceId);
          modPow = modTou = last && last.card ? (_cmcFromManaCost(last.card.mana_cost) || last.card.cmc || 0) : 0;
        }
        // "for each" variable boost: multiply base by count
        let forEachCount = null;
        if (P.forEachDesc !== undefined) {
          let val = null;
          if (P.byHandCount) {
            val = effect._byHandCount || 0;
          } else {
            if (effect._allStates) val = _computeForEachCount(P.forEachDesc, effect._allStates, state, effect);
            const typed = P.isGraveyardCount ? _typedGraveyardCount(effect) : P.besideGraveyardCount ? null : state.cdaUserValue;
            val = val ?? typed ?? 0;
            if (P.userAdjustable && typed != null) val = typed;
          }
          if (P.maxCount !== undefined && val > P.maxCount) val = P.maxCount;
          // ("where X is 3 plus the number of …": Muscle Burst.)
          if (P.forEachOffset) val += P.forEachOffset;
          forEachCount = val;
          modPow = (P.basePower || P.power) * val;
          modTou = (P.baseToughness || P.toughness) * val;
          // ("+X/+1, where X is the number of artifacts you control": Cranial Ram.)
          if (P.fixedPart) { modPow += P.fixedPart[0]; modTou += P.fixedPart[1]; }
        }
        // "Y is equal to X or to enchanted creature's toughness minus 1, whichever is smaller" (Snowblind).
        if (P.toughnessLeft !== undefined) modTou = -Math.min(-modTou, Math.max(0, state.toughness - P.toughnessLeft));
        // (Once for each permanent that has the granted ability: _grantCarrierCount.)
        if (effect._applyCount && effect._allStates) { const times = effect._applyCount(state, effect._allStates); modPow *= times; modTou *= times; }
        state.power += modPow;
        state.toughness += modTou;
        // An inert boost shows no row: a "for each" count of 0 (Strata Scythe with no lands), or
        // an Equipment tracker whose source has only a for-each boost.
        if ((forEachCount === 0 || effect._isEquipTargetEff) && modPow === 0 && modTou === 0) break;
        const sign = (n) => n >= 0 ? `+${n}` : `${n}`;
        changes.push(`Modified P/T by ${sign(modPow)}/${sign(modTou)} → now ${state.power}/${state.toughness}`);
      }
      break;

    case EFFECT_TYPE.ADD_COUNTERS: {
      const counterType = P.counterType || '+1/+1';
      const count = P.count || 0;
      // Any P/T counter: +N/+M, -N/-M, …
      const ptMatch = counterType.match(/^([+-]\d+)\/([+-]\d+)$/);
      if (!ptMatch) break;
      if (state.types.includes('Creature')) {
        state.power += (P.powerMod !== undefined ? P.powerMod : parseInt(ptMatch[1])) * count;
        state.toughness += (P.toughnessMod !== undefined ? P.toughnessMod : parseInt(ptMatch[2])) * count;
        changes.push(`${counterType} counters (x${count}): P/T now ${state.power}/${state.toughness}`);
      } else {
        changes.push(`${counterType} counters (x${count}) present but no P/T effect (not a creature)`);
      }
      break;
    }

    case EFFECT_TYPE.SET_COLOR: {
      // "Becomes the color of your choice": does nothing until a colour has been picked.
      if (P.colorChoice && !(P.colors || []).length) break;
      const oldColors = state.colors.join(', ') || 'none';
      state.colors = [...(P.colors || [])];
      changes.push(`Set color to ${state.colors.length ? state.colors.join(', ') : 'colorless'} (was ${oldColors})`);
      break;
    }

    case EFFECT_TYPE.ADD_COLOR:
      for (const c of (P.colors || [])) _pushNew(state.colors, c, changes, `Added color "${c}"`);
      break;

    case EFFECT_TYPE.COPY: {
      // Layer 1: the copy source's characteristics replace this permanent's (P.copySource; for an
      // Imprint copy, Dermotaxi, the card most recently exiled with it).
      let src = P.copySource;
      if (!src && P.copyFromExiledCard) {
        const last = _lastImprinted(effect.sourceId);
        if (last && last.card) src = last.card;
      }
      // "…become copies of that card" (Deceiver of Form): the card linked to the fired ability.
      if (!src && P.copyFromLinkedCard) src = _massCopyLinkedCard(effect);
      // CR 707.2: a copy of a copy copies the values the copied permanent has at the end of
      // layer 1, so its live state is read (copies apply in timestamp order and the copied one
      // entered first), not the snapshot taken when the copy was set up.
      const liveSrc = P._copyTargetPermId && effect._allStates && effect._allStates.get(P._copyTargetPermId);
      // (A mutated permanent as it was when picked: its card's own state is not merged yet. One copied while it was face down as it was then.)
      if (liveSrc && liveSrc.copySource && !(src && (src.mergedPermanent || src.faceDownPermanent))) {
        src = _cardOfCopy(liveSrc);
      }
      if (!src) break;   // No copy source selected — effect is inactive
      // A face-down permanent that becomes a copy stays what it is face down; turned face up it is the copy (CR 613.2b, 708.10: Mirrorweave,
      // Cytoshape).
      if (state.isFaceDown) break;
      // A flip card is copied with both halves; whether this permanent is flipped is its own status (CR 707.3, 710.2).
      const halves = _flipFacesOf(src), half = state.isFlipped ? 1 : 0;
      // (The half not shown is made the same way, as the exceptions are of both.)
      const other = halves && !effect._otherHalf ? Object.assign(snapshotState(state), { isFlipped: !state.isFlipped }) : null;
      if (other) applyEffect(other, Object.assign(Object.create(effect), { _otherHalf: true }), context);
      if (halves) src = halves[half];
      const srcTypes = parseTypeLine(src.type_line || '');
      const oldName = state.name, own = { colors: [...(state.colors || [])], power: state.power, toughness: state.toughness };
      // (The exceptions whose "if" is so for this card.)
      P = _copyExceptions(P, src, srcTypes.types, Battlefield.getPermById(state.permId));
      // A Room is copied with both halves, but the open doors are the copy's own (CR 709.5): none if it was no Room before.
      const srcRoom = _roomOfCard(src);
      state.room = srcRoom ? { ...srcRoom, extra: [...srcRoom.extra, ...(P.addAbilities || [])] } : null;
      if (state.room && P.keepName) state.room.name = oldName;
      if (state.room && P.setColors) state.room.colors = [...P.setColors];
      const opened = state.room && _roomValues(state.room, state.roomLocked);
      state.types      = srcTypes.types;
      state.supertypes = srcTypes.supertypes;
      state.subtypes   = srcTypes.subtypes;
      if (!P.keepName) state.name = opened ? opened.name : src.name;
      state.power      = src.power !== undefined ? (parseInt(src.power) || 0) : null;
      state.toughness  = src.toughness !== undefined ? (parseInt(src.toughness) || 0) : null;
      state.colors     = opened ? opened.colors : [...(src.colors || [])]; // (its own list: a colour effect must not write on the copied card)
      // (Copied from a back face or a melded permanent, which have no mana cost: 0, whatever the original's own is. CR 202.3b, 202.3c.)
      state.manaValue  = opened ? opened.manaValue : src.mana_cost || src.mana_cost === undefined ? src.cmc || 0 : 0;
      state.manaCost   = opened ? opened.manaCost : src.mana_cost || '';
      // The copied card's name (or the part before a comma, "Deadpool, Trading Card") reads
      // "this card" in its text, so its self-references work on the copy.
      let copyOracleText = opened ? opened.text : src.oracle_text || '';
      if (src.name && copyOracleText) copyOracleText = _nameAsSelf(copyOracleText, src.name);
      // CR 707.2: the copied object's "enter ... as a copy of ..." ability (Sakashima, Clone,
      // Spark Double) is part of its copiable values, so the copy has that text; it does nothing
      // on a permanent already on the battlefield. It is kept out of oracleText only so the
      // post-copy re-parse builds no second COPY effect from it.
      // (Its reminder text is no ability, but stays in the text: a Spacecraft's says when it is a creature.)
      const copyLines = opened ? _textLines(copyOracleText)
        : _withoutDefining(_textLines(copyOracleText), { pt: P.setPT || P.keepPT, colors: P.setColors || P.keepColors, subtypes: P.setSubtypes });
      state.copySource = src;
      state.copiedBy = effect.sourceId; // the last copy effect: it, or the ability that made it a copy (_settleCopies)
      state.oracleTextModified = true; // signals re-parse needed
      // Copy exceptions: extra types (Phyrexian Metamorph adds Artifact), subtypes (Sakashima's
      // Student adds Ninja), and the "except" clauses of the generic copy parser.
      for (const t of (P.addTypes || [])) _pushNew(state.types, t);
      // ("Except it's a Bird in addition to its other types" of an animated Mutavault, whose copy is no creature: CR 205.3d.)
      const isCreature = ['Creature', 'Kindred', 'Tribal'].some(t => state.types.includes(t));
      for (const st of (P.addSubtypes || [])) if (isCreature || !TypeCatalog.isCreatureType(st)) _pushNew(state.subtypes, st, changes, `Added subtype "${st}" (copy exception)`);
      // "It's an artifact" (Machine God's Effigy), "a Vehicle artifact … and it loses all other card types": the subtypes of a type it lost go
      // with it (CR 205.1a).
      if (P.setTypes || P.onlyNamedTypes) {
        const had = state.types;
        state.types = [...(P.setTypes || P.addTypes || [])];
        const ofTypes = (ts, s) => ts.some(t => (TypeCatalog.getSubtypeCategory(t.toLowerCase()) || new Set()).has(s));
        state.subtypes = state.subtypes.filter(s => ofTypes(state.types, s) || !ofTypes(had, s));
        // ("A legendary Human Mercenary Villain creature", with nothing "in addition": those subtypes and no others of the kind.)
        if (P.setSubtypes) state.subtypes = [...state.subtypes.filter(s => !ofTypes(state.types, s)), ...P.setSubtypes];
        if (had.some(t => !state.types.includes(t))) changes.push(`Is only ${state.types.join(' ')} (copy exception)`);
      }
      if (P.keepColors) state.colors = own.colors;
      if (P.setColors) state.colors = [...P.setColors];
      for (const c of (P.addColors || [])) _pushNew(state.colors, c, changes, `Added color "${c}" (copy exception)`);
      if (P.noManaCost) { state.manaCost = ''; state.manaValue = 0; }
      if (P.keepPT) { state.power = own.power; state.toughness = own.toughness; }
      if (P.addColorsOfChoice) for (const c of _colorCodesOf((Battlefield.getPermById(effect.sourceId) || {}).copyColors)) _pushNew(state.colors, c, changes, `Added color "${c}" (copy exception)`);
      if (P.setPT) { state.power = P.setPT.power; state.toughness = P.setPT.toughness; }
      state.addedLines = opened ? [] : [...(src.addedLines || []), ...(P.addAbilities || []).filter(l => !copyLines.includes(l))];
      if (P.addAbilities && !opened) {
        // (Ahead of a Class's, leveler's or station card's lines: after them it would be a line of the last level.)
        if (/^(?:LEVEL \d+[+-]|\d+\+ \||\{[^\n]*: Level \d+$)/m.test(copyLines.join('\n'))) copyLines.unshift(...P.addAbilities);
        else copyLines.push(...P.addAbilities);
      }
      state.copiableText = copyLines.join('\n');
      state.oracleText = copyLines.filter(l => !_isCopyEnablingAbility(l)).join('\n');
      state.abilities = _abilityLines(state.copiableText);
      state.hasChangeling = _hasChangeling(state.abilities);
      if (P.notLegendary) {
        const idx = state.supertypes.indexOf('Legendary');
        if (idx >= 0) { state.supertypes.splice(idx, 1); changes.push('Removed Legendary (copy exception)'); }
      }
      if (P.keepLegendary) _pushNew(state.supertypes, 'Legendary', changes, 'Kept Legendary (copy exception: "still legendary")');
      for (const st of (P.addSupertypes || [])) _pushNew(state.supertypes, st, changes, `Added supertype "${st}" (copy exception)`);
      for (const rt of (P.removeTypes || [])) {
        let ri = state.supertypes.indexOf(rt);
        if (ri >= 0) { state.supertypes.splice(ri, 1); changes.push(`Removed supertype "${rt}" (copy exception)`); }
        ri = state.types.indexOf(rt);
        if (ri >= 0) { state.types.splice(ri, 1); changes.push(`Removed type "${rt}" (copy exception)`); }
      }
      // The mana abilities of its basic land types (CR 305.6), as on the card itself: no part of the text.
      _addIntrinsicLandMana(state.abilities, state.subtypes);
      state.landLines = _typeLineMana(state.subtypes, state.copiableText);
      // The copied abilities become its printed ones for display, and the metadata indexed into
      // the original's printed abilities goes (else the inspector shows a stale line, such as
      // its own "enter as a copy of …", flagged conditional).
      state.allPrintedAbilities = [...state.abilities];
      // The copied card's characteristic-defining lines, read from their words alone.
      state.cdaAbilities = _cdaAbilityTexts(state.abilities, null);
      // (Its conditional lines and levels: _settleCopies, at the end of the layer.)
      state.conditionalAbilityIndices = null;
      state.conditionalAbilityConditions = null;
      state.conditionalAbilitiesMet = null;
      state.sagaChapterThresholds = null;
      state.classLevelThresholds = null;
      state.levelerData = null;
      state.spacecraftData = null;
      state.sideData = null;
      state.chosenSide = null;
      // What the copied permanent became as it entered ("your choice of a 3/3 creature, a 2/2 creature with flying, or …", Primal Plasma). One
      // that enters as the copy then makes that choice itself too (_settleCopies).
      state.form = null;
      state.formBefore = src.form && !src.form.cast && effect.sourceId === state.permId ? src.form : null;
      if (src.form && !state.formBefore) _applyForm(state, src.form);
      state.flipFaces = null;
      if (other) state.flipFaces = half ? [_cardOfCopy(other), _cardOfCopy(state)] : [_cardOfCopy(state), _cardOfCopy(other)];
      changes.push(`Copied "${src.name}" (was "${oldName}")`);
      break;
    }

    case EFFECT_TYPE.TEXT_CHANGE: {
      // Layer 3: Text-changing effects. Multiple sub-types handled here.
      const changeType = P.changeType || 'color_or_land';

      // Volrath's Shapeshifter: the top card of its controller's graveyard (its front face alone).
      if (changeType === 'volrath_text') {
        const gCard = _zoneCardFront(Battlefield.getGraveyardTop(state.controller || 'player_0'));
        if (!gCard) break;   // No top graveyard card — effect is inactive
        // "Creature card" is read from the card's state in the graveyard, so a card that is a
        // creature only off the battlefield (Grist, the Hunger Tide) counts.
        if (!_isCreatureCardInZone(gCard, 'graveyard')) {
          changes.push('Top card of graveyard is not a creature; Volrath keeps its printed characteristics.');
          break;
        }
        // Only the printed values are copied (CR 707.2): Volrath gets Grist's "Legendary
        // Planeswalker — Grist" and its abilities, whose "isn't on the battlefield, it's a 1/1
        // Insect creature" does nothing on the battlefield, so Volrath is no creature.
        const gTypes = parseTypeLine(gCard.type_line || '');
        const oldName = state.name;
        // Name, mana cost (CR 706.2), types, abilities, P/T and colors.
        state.name = gCard.name;
        state.manaCost = gCard.mana_cost || '';
        state.manaValue = gCard.cmc ?? state.manaValue;
        state.supertypes = gTypes.supertypes;
        state.types = gTypes.types;
        state.subtypes = gTypes.subtypes;
        state.power = gCard.power !== undefined ? (parseInt(gCard.power) || 0) : state.power;
        state.toughness = gCard.toughness !== undefined ? (parseInt(gCard.toughness) || 0) : state.toughness;
        state.colors = gCard.colors || [];
        // The card's abilities, its name read "this card", replace the text box. Volrath's own
        // "As long as…" is the replaced ability; its "{2}: Discard a card." stays.
        state.abilities = _textLines(_replaceProperNounSelfRef(gCard.name, gCard.oracle_text || '', false, _hasShortName(gCard)));
        _pushNew(state.abilities, '{2}: Discard a card.');
        state.oracleText = state.abilities.join('\n');
        state.landLines = _typeLineMana(state.subtypes, state.oracleText);
        state.addedLines = [];
        // So the inspector never shows the stale Volrath ability in a later layer.
        state.allPrintedAbilities = [...state.abilities];
        state.cdaAbilities = _cdaAbilityTexts(state.abilities, null);
        state.hasChangeling = _hasChangeling(state.abilities);
        state.oracleTextModified = true;
        state.fullTextFromZone = true;
        changes.push(`Volrath becomes "${gCard.name}" (was "${oldName}"): gained name, mana cost, types, abilities, P/T, color.`);
        break;
      }

      // Exchange of Words / Deadpool: swap the text of two permanents, once (context.exchangeApplied
      // records it without mutating the effect, which leaked across dependency detection); the
      // second permanent gets a log line only.
      if (changeType === 'exchange_text') {
        const exchangeKey = effect.id || effect.sourceId;
        if (context && context.exchangeApplied && context.exchangeApplied.has(exchangeKey)) {
          changes.push('Text box exchanged (swap applied).');
          break;
        }
        if (context && context.exchangeApplied) context.exchangeApplied.add(exchangeKey);
        const allSt = effect._allStates;
        if (!allSt) { changes.push('(Exchange requires global state.)'); break; }

        let idA, idB;
        if (P.exchangeTargetA && P.exchangeTargetB) {
          idA = P.exchangeTargetA;
          idB = P.exchangeTargetB;
        } else if (P.exchangeTargetId) {
          idA = effect.sourceId;
          idB = P.exchangeTargetId;
        } else {
          break; // No exchange targets selected — effect is inactive
        }

        const stA = allSt.get(idA);
        const stB = allSt.get(idB);
        if (!stA || !stB) { changes.push('(One or both exchange targets not found.)'); break; }

        // The texts snapshotted as it resolved (end of layer 3, before the exchange) are written,
        // whatever changes after; with no snapshot, the live texts swap.
        let textForA, textForB, abilitiesForA, abilitiesForB;
        if (P.snapshotTextA !== undefined && P.snapshotTextB !== undefined) {
          textForA = P.snapshotTextB;
          textForB = P.snapshotTextA;
          abilitiesForA = P.snapshotAbilitiesB || _textLines(textForA);
          abilitiesForB = P.snapshotAbilitiesA || _textLines(textForB);
        } else {
          textForA = stB.oracleText;
          textForB = stA.oracleText;
          abilitiesForA = [...stB.abilities];
          abilitiesForB = [...stA.abilities];
        }

        // textExchangedTo: effects from A's original text show B as their source in the inspector.
        // A mutate stack exchanges as one permanent, so every card in it is marked.
        const placed = [stA, stB].map(st => ({ landLines: st.landLines || [], addedLines: st.addedLines || [] }));
        for (const [st, text, abs, other, its] of [[stA, textForA, abilitiesForA, idB, placed[1]], [stB, textForB, abilitiesForB, idA, placed[0]]]) {
          Object.assign(st, its);
          st.oracleText = text;
          st.abilities = [...abs];
          st.hasChangeling = _hasChangeling(abs);
          st.oracleTextModified = true;
          st.textExchangedTo = other;
          st.stackPart = null;   // (the one text box of a mutate stack is this one)
        }
        _setOnStack(allSt, idA, 'textExchangedTo', idB);
        _setOnStack(allSt, idB, 'textExchangedTo', idA);
        changes.push('Exchanged text boxes between permanents (using snapshot).');
        break;
      }

      // Swirl the Mists (color_global) and the standard replacements (color_or_land, color_only,
      // land_only, creature_type).
      let reps = P.replacements || [];
      if (reps.length === 0) { changes.push('(No text replacements specified.)'); break; }
      // Plural forms are added ("Wyvern" → "Elf" also "Wyverns" → "Elves"; "Plains" → "Swamps"),
      // longest first so "Wyverns" is replaced before "Wyvern" matches inside it.
      const typeWords = changeType === 'creature_type' ? buildCreatureTypeReplacementPairs
        : (changeType === 'color_or_land' || changeType === 'land_only') ? buildLandTypeReplacementPairs : null;
      if (typeWords) {
        const expanded = [];
        const seen = new Set();
        for (const { from, to } of reps) {
          for (const p of typeWords(from, to)) {
            const key = p.from.toLowerCase();
            if (!seen.has(key)) { seen.add(key); expanded.push(p); }
          }
        }
        reps = expanded.sort((a, b) => b.from.length - a.from.length);
      }
      const caseOf = (match, word) => match[0] === match[0].toUpperCase() ? capitalizeFirst(word) : word.toLowerCase();
      // (In a mutate stack, the text of its own card is changed with it: that alone is read again, _reParseAfterTextChange.)
      const part = state.stackPart, between = '\n\u0000\n';
      const before = (state.plainText || state.oracleText) + (part ? between + part.text : ''), subtypesBefore = state.subtypes.join();
      let text = before;
      for (const { from, to, pluralTo } of reps) {
        if (!from || !to) continue;
        const escaped = _escapeRegex(from);
        // A land type spelled the same in the plural ("Plains") reads as plural before "are".
        if (pluralTo && pluralTo !== to) {
          text = text.replace(new RegExp(escaped + '(?=\\s+are\\b)', 'gi'), (match) => caseOf(match, pluralTo));
        }
        // Only the word itself (CR 612.2): a colour word whole or after "non" ("nonblack"), not
        // inside another ("multicolored", "entered": "red" made "multicoloblue"); a basic land type
        // at the start of a word ("Islandwalk", "Forests"; not "explains"); a creature type whole
        // (its plurals are pairs of their own; "Rat" is not in "separate").
        const _isColorWord = /^(?:white|blue|black|red|green)$/i.test(from);
        const _isLandWord = /^(?:plains|islands?|swamps?|mountains?|forests?)$/i.test(from);
        const word = _isColorWord ? '(?:(?<=\\bnon)|(?<![a-z]))' + escaped + '(?![a-z])'
          : _isLandWord ? '(?<![a-z])' + escaped
          : changeType === 'creature_type' ? '(?<![a-z])' + escaped + '(?:(?![a-z])|(?=cycling\\b))' : escaped;   // ("Slivercycling")
        // An article right before it agrees with the new word ("an Island" → "a Swamp"); no other is touched ("an X/X", "an 8/8").
        text = text.replace(new RegExp('(?:\\b(an?)(\\s+))?' + word, 'gi'), (match, article, gap) => {
          if (!article) return caseOf(match, to);
          const an = /^(?!uni)[aeiou]/i.test(to);
          return article[0] + (an ? 'n' : '') + gap + caseOf(match.slice(article.length + gap.length), to);
        });
        changes.push(`Text: "${from}" → "${to}"`);
        // A creature or land type is replaced in the type line too (CR 305.6).
        if (typeWords) {
          const fromCap = capitalizeFirst(from), toCap = capitalizeFirst(to);
          const idx = state.subtypes.indexOf(fromCap);
          if (idx >= 0) {
            state.subtypes[idx] = toCap;
            changes.push(`Subtype: "${fromCap}" → "${toCap}"`);
          }
        }
      }
      // None of its words is in the text or the type line: it stays as it is.
      if (text === before && state.subtypes.join() === subtypesBefore) break;
      if (part) {
        [text, part.text] = text.split(between);
        part.textChange = true;
      }
      state.oracleText = text;
      if (state.plainText) state.plainText = text;
      // Abilities from the new text, plus the intrinsic mana abilities of its basic land
      // subtypes (CR 305.6), which live in the type line.
      const tcAbilities = _abilityLines(text);
      // (A copy's "enter as a copy of" line is one of its abilities, though not in the text that is read again: Clone of a Clone.)
      if (state.copySource && !part) (state.allPrintedAbilities || []).forEach((line, i) => { if (_isCopyEnablingAbility(line)) tcAbilities.splice(i, 0, line); });
      for (const subtype of state.subtypes) if (BASIC_LAND_MANA[subtype]) _pushNew(tcAbilities, BASIC_LAND_MANA[subtype]);
      state.abilities = tcAbilities;
      state.landLines = _typeLineMana(state.subtypes, text);
      // (Only the type line of a copy changed: its text is not read again, so its lines under a condition are left out here.)
      if (state.copySource && !part && text === before) {
        state.allPrintedAbilities = [...tcAbilities];
        _dropUnheldLines(state);
      }
      state.oracleTextModified = true;
      break;
    }

    case EFFECT_TYPE.CDA_PT: {
      // Layer 7a: characteristic-defining ability sets P/T.
      if (!state.types.includes('Creature')) break;
      let val = null;
      if (P.compute && effect._allStates) val = P.compute(effect._allStates);
      // Auto-compute "for each" counts from battlefield state
      if (val === null && P.forEachDesc && effect._allStates && !P.isChosenAmount) {
        val = _computeForEachCount(P.forEachDesc, effect._allStates, state, effect);
      }
      // A typed number fills in, or overrides when the count is adjustable. (A fired ability's
      // CDA, Svogthos, is typed on the ability's row.)
      const typedCda = (P.isGraveyardCount ? _typedGraveyardCount(effect) : null) ?? state.cdaUserValue;
      val = val ?? typedCda ?? 0;
      if (P.userAdjustable && typedCda != null) val = typedCda;
      if (P.maxCount !== undefined && val > P.maxCount) val = P.maxCount;
      // "twice the number of …"
      if (P.cdaMultiplier) val *= P.cdaMultiplier;
      const oldP = state.power, oldT = state.toughness;
      // (A granted one, notCDA, is no characteristic-defining ability: CR 604.3a.)
      const cdaWord = effect.notCDA ? 'Set' : 'CDA set';
      // "for each" pattern: multiply base boost by count and ADD to current P/T
      if (P.basePower !== undefined) {
        state.power += P.basePower * val;
        state.toughness += P.baseToughness * val;
        changes.push(`${P.forEachDesc || 'CDA'}: ${P.basePower >= 0 ? '+' : ''}${P.basePower * val}/${P.baseToughness >= 0 ? '+' : ''}${P.baseToughness * val} (count: ${val}) → now ${state.power}/${state.toughness}`);
        break;
      }
      // "N plus the number of" pattern: add base value to count
      const base = P.cdaBaseValue || 0;
      const counted = `count: ${val}${base ? ', base: ' + base : ''}`;
      if (P.toughnessMinusFrom !== undefined) {
        // "Power is equal to the last chosen number and toughness is equal to 7 minus that number" (Shapeshifter).
        state.power = val;
        state.toughness = P.toughnessMinusFrom - val;
        changes.push(`${cdaWord} P/T to ${state.power}/${state.toughness} (chosen number: ${val}, was ${oldP}/${oldT})`);
      } else if (P.toughnessOnly) {
        state.toughness = val + base;
        changes.push(`${cdaWord} toughness to ${state.toughness} (${counted}, was ${oldT})`);
      } else if (P.powerOnly) {
        // (Namor the Sub-Mariner: toughness stays.)
        state.power = val + base;
        changes.push(`${cdaWord} power to ${state.power} (${counted}, was ${oldP})`);
      } else {
        state.power = val + base;
        state.toughness = val + base + (P.toughBonus || 0);
        changes.push(`${cdaWord} P/T to ${state.power}/${state.toughness} (${counted}, was ${oldP}/${oldT})`);
      }
      break;
    }

    case EFFECT_TYPE.KEYWORD_COUNTER:
      // Layer 6: keyword counters grant abilities
      // (Each instance of exalted or prowess triggers by itself, so each counter gives one: CR 702.83b, 702.108b.)
      if (/^(?:exalted|prowess)$/i.test(P.keyword)) {
        for (let i = 0; i < (P.count || 1); i++) if (!_grantAbility(state, P.keyword, changes, `Keyword counter grants "${P.keyword}"`, effect)) break;
      } else if (P.keyword && !_hasAbility(state, P.keyword) &&
          _grantAbility(state, P.keyword, changes, `Keyword counter grants "${P.keyword}"`, effect) &&
          /\bchangeling\b/i.test(P.keyword)) state.hasChangeling = true;
      break;

    case EFFECT_TYPE.SWITCH_PT: {
      // Layer 7d: swap power and toughness.
      if (!state.types.includes('Creature')) break;
      const oldP = state.power, oldT = state.toughness;
      state.power = oldT;
      state.toughness = oldP;
      changes.push(`Switched P/T: ${oldP}/${oldT} → ${state.power}/${state.toughness}`);
      break;
    }

    case EFFECT_TYPE.SET_NAME: {
      const oldName = state.name;
      // A name sticker adds its word(s) where it was placed (CR 123.6b-c, engine-stickers.js).
      if (P.stickerWord) {
        state.name = addNameStickerWord(state.name, P.stickerWord, P.afterWords);
        changes.push(`Name sticker: "${oldName}" → "${state.name}"`);
        break;
      }
      // "Has all names of nonlegendary creature cards in addition to its name" (Spy Kit): its own
      // name stays; "named X" reads both (_stateHasName).
      if (P.allNamesOf) {
        state.allNames = P.allNamesOf;
        changes.push(`Has all names of ${typeof P.allNamesOf === 'string' ? P.allNamesOf + ' ' : ''}cards in addition to its name`);
        break;
      }
      state.name = P.name;
      // A new name, or none, replaces the names it had, as a later effect does.
      state.allNames = null;
      changes.push(P.noName ? `Lost its name ("${oldName}")` : `Renamed "${oldName}" → "${state.name}"`);
      break;
    }

    case EFFECT_TYPE.GAIN_ACTIVATED_FROM_OTHERS: {
      // Activated (and optionally triggered) abilities of other permanents: Marvin, Murderous
      // Mimic (creatures you control with another name), Manascape Refractor (all lands).
      const selfController = state.controller;
      // CR 605.1a: a mana ability has no target and could add mana.
      const _isManaLine = (ab) => /:.*\badd\b[^.]*(?:\{[^}]+\}|\bmana\b)/i.test(ab) && !/\btarget\b/i.test(ab) && !_isLoyaltyLine(ab);
      // Abilities of one picked target (Quicksilver Elemental, Grell Philosopher): read from the
      // snapshot the ability was fired against, since they are locked in as it resolves.
      let _gatherFrom = effect._allStates;
      if (P.abilitiesFromRef) {
        const refId = P.refPermId;
        // refLive (Scheming Fence's chosen permanent): a static ability reads it as it is now.
        const _live = !!P.refLive;
        let ref = refId && (_live ? effect._allStates && effect._allStates.get(refId)
          : effect._firedAtStates && effect._firedAtStates.get(refId));
        if (!ref && refId && !_live) {
          const rp = Battlefield.getPermById(refId);
          if (rp) ref = { name: rp.name, types: rp.printedTypes || [], supertypes: rp.printedSupertypes || [],
            abilities: rp.printedAbilities || [], controller: rp.controller || rp.owner, counters: rp.counters || {} };
        }
        _gatherFrom = ref ? [[refId, ref]] : [];
      }
      if (P.fromSource) _gatherFrom = _gatherFrom && _gatherFrom.get(effect.sourceId) ? [[effect.sourceId, _gatherFrom.get(effect.sourceId)]] : [];
      if (!_gatherFrom) break;
      for (const [pid, otherState] of _gatherFrom) {
        if (pid === effect.sourceId && !P.fromSource) continue;
        if (P.differentName && _statesShareName(otherState, state)) continue;
        if (P.requireType && !otherState.types.includes(P.requireType)) continue;
        if (P.sameController && otherState.controller !== selfController) continue;
        if (P.opponentController && otherState.controller === selfController) continue;
        if (P.requireSupertype && !(otherState.supertypes || []).includes(P.requireSupertype)) continue;   // Robaran Mercenaries
        if (P.requireCounter && !(otherState.counters && otherState.counters[P.requireCounter] > 0)) continue;
        // A card under a mutated one: its abilities are already the top card's.
        const _stack = Battlefield.getStack(pid);
        if (_stack && _stack[0] !== pid) continue;
        for (const [ab, below] of _abilityEntries(otherState.abilities)) {
          if (/^enchant\s/i.test(ab.trim())) continue;
          const isTriggered = /^(?:when(?:ever)?|at)\b/i.test(ab.trim());
          const colonIdx = ab.indexOf(':');
          const isActivated = colonIdx >= 0 && !isTriggered;
          if (!isActivated && !(P.includeTriggered && isTriggered)) continue;
          if (isActivated && !ab.substring(colonIdx + 1).trim()) continue;
          // loyaltyOnly: Nicol Bolas, Dragon-God; excludeMana: Sharkey's "except mana abilities".
          if (P.loyaltyOnly && !(isActivated && _isLoyaltyLine(ab))) continue;
          if (P.excludeLoyalty && isActivated && _isLoyaltyLine(ab)) continue;
          if (P.excludeMana && isActivated && _isManaLine(ab)) continue;
          // (Duplicates are fine for activated abilities. But two Kasminas would give theirs back and forth.)
          if (P.fromSource && state.abilities.includes(ab)) continue;
          _grantGained(state, ab, below, changes, `${isActivated ? 'activated' : 'triggered'} ability from "${otherState.name}"`, effect);
        }
      }
      break;
    }

    case EFFECT_TYPE.GAIN_ACTIVATED_FROM_GRAVEYARDS: {
      // Necrotic Ooze: the activated abilities of creature cards in all graveyards; fromLibraryTop
      // (Conspicuous Snoop, Skill Borrower): of the top card of its controller's library instead.
      if (!Battlefield.players) break;
      const _fromLibraryTop = !!P.fromLibraryTop;
      const _zoneLabel = _fromLibraryTop ? 'top of library' : 'graveyard';
      if (!_fromLibraryTop && _zoneLosesAbilities('graveyard')) break;
      // Which cards count: creature cards by default; another card type (Mirran Safehouse,
      // Trazyn), alternatives ("an artifact or creature card", Skill Borrower), a subtype
      // (Thranduil's "Elf cards"), or only the controller's own graveyard.
      const _gyCardTypes = P.cardTypes || null;
      const _gyCardType = P.cardType || ((P.cardSubtype || _gyCardTypes) ? null : 'Creature');
      const _gyCardSubtype = P.cardSubtype || null;
      const _gyOwnOnly = !!P.ownGraveyardOnly || _fromLibraryTop;
      for (const player of Battlefield.players) {
        const _gyCards = _fromLibraryTop ? (player.libraryTop ? [player.libraryTop] : []) : (player.graveyard || []);
        if (!_gyCards.length) continue;
        if (_gyOwnOnly && player.id !== (state.controller || 'player_0')) continue;
        for (const zoneCard of _gyCards) {
          // The top card of a library is its front face (CR 712.8a, 715.4).
          const card = _fromLibraryTop ? _zoneCardFront(zoneCard) : zoneCard;
          const _gyIs = _zoneTypes(_cardAsThere(zoneCard, player.id, _fromLibraryTop ? 'library' : 'graveyard'));
          // "Creature card" is read from the card's state in the zone, so a card that is a creature
          // only off the battlefield (Grist, the Hunger Tide) counts.
          if (_gyCardType === 'Creature') {
            if (!_gyIs.types.includes('Creature') && !_isCreatureCardInZone(card, 'graveyard')) continue;
          } else if (_gyCardType && ![..._gyIs.supertypes, ..._gyIs.types].some(t => t.toLowerCase() === _gyCardType.toLowerCase())) {
            continue;
          }
          if (_gyCardTypes && !_zoneCardIs({ ...card, _types: _gyIs }, _gyCardTypes.join(' or '), _fromLibraryTop ? 'library' : 'graveyard')) continue;
          if (_gyCardSubtype && !_zoneCardSubtypes(card, _gyIs.subtypes).some(s => s.toLowerCase() === _gyCardSubtype.toLowerCase())) continue;   // a changeling
          // CR 305.6: a basic land type carries its mana ability even with no rules text.
          if (_gyCardType === 'Land') {
            for (const sub of _gyIs.subtypes) {
              if (!BASIC_LAND_MANA[sub]) continue;
              _grantAbility(state, BASIC_LAND_MANA[sub], changes, `Gained activated ability from "${card.name}" (${_zoneLabel}): "${BASIC_LAND_MANA[sub]}"`, effect);
            }
          }
          for (const [ab, below] of _abilityEntries(_zoneAbilityLines(card).map(l => _renameSelf(l, card.name)))) {
            // An activated ability: a colon, no trigger word, no enchant line, an effect after it.
            const colonIdx = ab.indexOf(':');
            if (colonIdx < 0 || /^(?:when(?:ever)?|at)\b/i.test(ab) || /^enchant\s/i.test(ab)) continue;
            if (!ab.substring(colonIdx + 1).trim()) continue;
            _grantGained(state, ab, below, changes, `activated ability from "${card.name}" (${_zoneLabel})`, effect);
          }
        }
      }
      break;
    }

    case EFFECT_TYPE.GAIN_ACTIVATED_FROM_EXILE: {
      // Mairsil / Agatha's Soul Cauldron / Idris (Soul of the TARDIS):
      // gain activated (and optionally triggered) abilities from cards in exile.
      if (!Battlefield.exile || _zoneLosesAbilities('exile')) break;
      const _exSourceId = effect.sourceId;
      const _exFilterCounter = P.filterCounter || null;
      const _exController = state.controller || 'player_0';
      // "The last chosen card" (Koh, the Face Stealer): only the entry picked on the source.
      const _exChosenPerm = P.chosenExileOnly ? Battlefield.getPermById(_exSourceId) : null;
      const _exChosenId = _exChosenPerm ? _exChosenPerm._chosenExileId || null : null;
      for (const entry of Battlefield.exile) {
        if (P.chosenExileOnly && entry.id !== _exChosenId) continue;
        if (P.filterTagToSource && entry.exiledWithId !== _exSourceId) continue;
        if (_exFilterCounter && !(entry.counters && entry.counters[_exFilterCounter] > 0)) continue;
        if (P.requireOwnerMatch && entry.owner !== _exController) continue;
        if (entry.isFaceDown) continue;
        const card = entry.card;
        // "Creature cards exiled with…" (Agatha's Soul Cauldron) reads the card's state in exile,
        // so Grist, the Hunger Tide counts; "land cards exiled with…" (Steward of the Harvest)
        // reads the printed type line.
        if (P.requireCreature && !_isCreatureCardInZone(card, 'exile')) continue;
        if (P.requireCardType && !_zoneTypes(_cardAsThere(card, entry.owner, 'exile')).types.some(t => t.toLowerCase() === P.requireCardType.toLowerCase())) continue;
        for (const [ab, below] of _abilityEntries(_zoneAbilityLines(card).map(l => _renameSelf(l, card.name)))) {
          if (/^enchant\s/i.test(ab)) continue;
          const isTriggered = /^(?:when(?:ever)?|at)\b/i.test(ab);
          const colonIdx = ab.indexOf(':');
          const isActivated = colonIdx >= 0 && !isTriggered;
          if (!isActivated && !(P.includeTriggered && isTriggered)) continue;
          if (isActivated && !ab.substring(colonIdx + 1).trim()) continue;
          const why = _exFilterCounter ? `with ${_exFilterCounter} counter` : 'tagged with this card';
          _grantGained(state, ab, below, changes, `${isActivated ? 'activated' : 'triggered'} ability from "${card.name}" (exile, ${why})`, effect);
        }
      }
      break;
    }

    case EFFECT_TYPE.IMPRINT_PROTECTION_FROM_TYPES: {
      // Mirror Golem: "Protection from <type>" for each card type of the imprinted card.
      const last = _lastImprinted(effect.sourceId);
      if (!last || !last.card) break;
      const tl = last.card.type_line || '';
      const mainSegment = tl.split('—')[0].trim() || tl.trim();
      const cardTypes = [...new Set(mainSegment.split(/\s+/).filter(w => w && TypeCatalog.isCardType(w)))];
      if (!cardTypes.length) {
        changes.push(`(Exiled card "${last.card.name}" has no recognized card types.)`);
        break;
      }
      for (const t of cardTypes) {
        _pushNew(state.abilities, `Protection from ${t}`, changes, `Gained "Protection from ${t}" (from imprinted "${last.card.name}").`);
      }
      break;
    }

    case EFFECT_TYPE.CONTROL: {
      // Layer 2: control-changing effects (CR 613.1b)
      const setController = (to) => {
        if (_isGonePlayer(to)) return;
        state.controller = to;
        changes.push(`Controller changed to ${Battlefield.getPlayerName(to)}`);
      };
      if (P.exchangeControl) {
        // Both controllers swap at once; the second permanent gets a log line only.
        const exchKey = effect.id || effect.sourceId;
        if (context && context.exchangeApplied && context.exchangeApplied.has(exchKey)) {
          changes.push('Control exchanged (swap applied).');
          break;
        }
        if (context && context.exchangeApplied) context.exchangeApplied.add(exchKey);
        const allSt = effect._allStates;
        if (!allSt) { changes.push('(Exchange requires global state.)'); break; }
        const idA = P.exchangeTargetA;
        const idB = P.exchangeTargetB;
        const stA = allSt.get(idA);
        const stB = allSt.get(idB);
        if (!stA || !stB) { changes.push('(Exchange targets not found.)'); break; }
        const ctrlA = P.snapshotControllerA != null ? P.snapshotControllerA : stA.controller;
        const ctrlB = P.snapshotControllerB != null ? P.snapshotControllerB : stB.controller;
        // (Only the half that gives it to a player who left the game ends, CR 800.4a.)
        for (const [st, id, to] of [[stA, idA, ctrlB], [stB, idB, ctrlA]]) {
          if (_isGonePlayer(to)) continue;
          st.controller = to;
          _setOnStack(allSt, id, 'controller', to);
        }
        const _getName = (id) => {
          const p = Battlefield.getPermById(id);
          return p ? p.name + (p.label ? ` ${p.label}` : '') : id;
        };
        changes.push(`Control exchanged: ${_getName(idA)} → ${Battlefield.getPlayerName(ctrlB)}, ${_getName(idB)} → ${Battlefield.getPlayerName(ctrlA)}`);
        break;
      }
      // (What each step of Juxtapose exchanges, _tradeTo.)
      if (P.trade) {
        const to = _tradeTo(effect, _permIdOfState(effect._allStates, state));
        if (to && state.controller !== to) setController(to);
        break;
      }
      // "Those players exchange control of those creatures" (Cultural Exchange): each pick goes
      // to the other of the two players who controlled the picks as the spell resolved. Nothing
      // moves unless the picks belonged to exactly two players, the same number each.
      if (P.swapAmongTargets) {
        const byPlayer = new Map();
        for (const id of (effect.targetIds || []).filter(Boolean)) {
          const c = _controllerAtResolution(effect, id);
          byPlayer.set(c, (byPlayer.get(c) || 0) + 1);
        }
        const pair = [...byPlayer.keys()];
        if (pair.length !== 2 || pair.includes(null) || byPlayer.get(pair[0]) !== byPlayer.get(pair[1])) break;
        const was = _controllerAtResolution(effect, _permIdOfState(effect._allStates, state));
        const swapTo = was === pair[0] ? pair[1] : was === pair[1] ? pair[0] : null;
        if (swapTo && state.controller !== swapTo) setController(swapTo);
        break;
      }
      // "Each player gains control of all nonland permanents … controlled by the next player to
      // the left" (Aminatou): one seat along the player list, from where each permanent was as
      // the ability resolved. The next player in the list sits to the left.
      // "Each permanent for which they were chosen" (Scrambleverse): the player rolled for it.
      if (P.rotate || P.randomController) {
        const permId = _permIdOfState(effect._allStates, state);
        const src = Battlefield.getPermById(effect.sourceId);
        let to = null;
        if (P.randomController) {
          to = (src && src._rolledControllers && src._rolledControllers[permId]) || null;
        } else {
          const seats = (Battlefield.players || []).map(pl => pl.id);
          const at = seats.indexOf(_controllerAtResolution(effect, permId));
          if (at !== -1 && seats.length > 1) to = seats[(at + (P.rotate === 'left' ? seats.length - 1 : 1)) % seats.length];
        }
        if (to && state.controller !== to) setController(to);
        break;
      }
      // "You and target opponent each gain control of all creatures the other controls"
      // (Reins of Power): the source's controller and the chosen player trade every match.
      if (P.mutualSwap) {
        const you = effect._allStates ? getEffectControllerId(effect, effect._allStates) : null;
        const other = P.newController;
        if (!you || !other || you === other) break;
        const swapTo = state.controller === you ? other : state.controller === other ? you : null;
        if (swapTo) setController(swapTo);
        break;
      }
      // "You control enchanted / equipped …": "you" is the source's controller now (perhaps
      // changed by an earlier layer-2 effect, Lay Claim); "Each player gains control of all
      // creatures they own" (Homeward Path): the owner.
      // ("The monarch controls enchanted creature", Fealty to the Realm: nobody while there is no monarch.)
      const newCtrl = P.toOwner ? state.owner
        : P.monarchControls ? ((Battlefield.players || []).find(pl => pl.gameState && pl.gameState.isMonarch) || {}).id
        : (P.useSourceController && effect._allStates) ? getEffectControllerId(effect, effect._allStates)
        : P.newController;
      if (newCtrl && state.controller !== newCtrl) setController(newCtrl);
      break;
    }

    default:
      changes.push(`(Unhandled effect type: ${effect.type})`);
  }
  return changes;
}
/* [END: APPLY-EFFECT] */
