/* Keywords given to cards that are not on the battlefield (CR 604.3b, 702.34): "Each instant and sorcery card in your graveyard has flashback. The
   flashback cost is equal to its mana cost." (Lier, Past in Flames), "Land cards in your graveyard have dredge 2" (The Necrobloom), "Target instant or
   sorcery card in your graveyard gains flashback …" (Snapcaster Mage: which one is picked on its row). The card's details show the keyword with its
   cost worked out. It is never an ability of a permanent, so the other readers of "has / gains" leave these sentences alone (_isAboutZoneCards). */

const _ZONE_CARDS_WHERE = "in your (?:graveyard|hand|library)|you own that (?:isn't|aren't) on the battlefield";
const _ZONE_KEYWORD_RE = new RegExp(`(?:^|[.;\\n•—]|, )[^\\S\\n]*(?:(?:each|every|all|(target)|(that)) )?([a-z][a-z' ,/-]*?)?\\bcards?` +
  `(?: (${_ZONE_CARDS_WHERE})((?: that(?:'s| is| has) )[^.\\n"]*?)?)? (?:has|have|gains?) (?!the |an? |all |its? |"|protection |[a-z' -]+ in addition )([a-z][a-z' -]*?)` +
  `((?: ?(?:\\{[^}]+\\})+| \\d+))?(, where x is its mana value)?( until end of turn)?( instead)?\\s*(?=[.\\n]|$)`, 'gi');

/* Whether the subject of "has / gains" is cards in a zone, not permanents. */
function _isAboutZoneCards(subject) {
  // ("Target creature, where X is the number of … cards in your graveyard", a later "it" written out, is a creature: Flame On!.)
  subject = subject.split(/\.\s|\n/).pop().replace(/\b(?:where x is|(?:the|a) number of)\b.*$/is, '');
  return new RegExp(`\\bcards? (?:${_ZONE_CARDS_WHERE}|in (?:a|all|each|their|that player's) (?:graveyards?|hands?|librar(?:y|ies)))`, 'i').test(subject) || /^that card$/i.test(subject.trim());
}

/* What the sentences of a text give to cards in other zones. `skip(pos)`: a line that waits for its ability; `condition(pos)`: the condition of its own sentence. */
function parseZoneKeywords(oracle, permanent, push, skip, condition) {
  let m, last = null;
  _ZONE_KEYWORD_RE.lastIndex = 0;
  while ((m = _ZONE_KEYWORD_RE.exec(oracle)) !== null) {
    const [, target, that, , where, clause, keyword, cost, , , instead] = m;
    const words = (m[3] || '').replace(/^.*?, (?:each|every|all) /, '');   // ("During your main phase, each card in your graveyard has …": Scotty.)
    const pos = m.index + m[0].length - m[0].replace(/^[.;\n•—, ]+/, '').length;
    if (skip(pos)) continue;
    // "That card gains flashback {0} until end of turn instead if this creature is saddled" (Archmage's Newt).
    if (that) {
      const cond = last && instead && condition(pos);
      if (cond) last.params.zoneKeyword.instead = { cost: (cost || '').trim(), cond };
      continue;
    }
    if (!where || /library|hand/.test(where)) continue;
    // "The flashback cost is equal to its mana cost [plus exile three other cards from your graveyard]."
    const says = oracle.slice(m.index + m[0].length).match(/^\.\s+(?:the|its) [a-z' -]+? cost is equal to (?:its|the card's|that (?:card|spell)'s) mana cost(?: plus ([^.\n]+))?/i);
    const zones = /graveyard/.test(where) ? ['graveyard'] : ['graveyard', 'exile', 'commander'];
    const name = capitalizeFirst(keyword.toLowerCase());
    last = push('6', EFFECT_TYPE.ADD_ABILITY,
      { ability: name, zoneKeyword: { cost: m[8] ? 'mana value' : says ? 'mana cost' : (cost || '').trim(), plus: says && says[1] ? says[1].trim() : null } },
      { appliesTo: () => true, scope: 'global', selfTarget: false, affectsSelf: false },
      `${target ? 'Target' : 'Each'} ${(words || '').replace(/\s+/g, ' ')}card ${where}${clause || ''} ${m[9] ? 'gains' : 'has'} ${name.toLowerCase()}.`,
      { appliesToNonBattlefieldZones: true, nonBattlefieldZones: zones, zoneCardsOnly: true, _oraclePos: pos,
        zoneCards: { words: `${(words || '').trim().toLowerCase()} card`.trim(), clause: (clause || '').trim().toLowerCase(), pick: !!target } });
    const cond = condition(pos);
    if (cond) last.asLongAsCondition = cond;
    if (target) permanent._zoneCardTarget = true;
  }
}

/* What a static ability gives permanents and cards that are not on the battlefield alike: "Creatures you control are artifacts in addition to their
   other types. The same is true for … creature cards you own that aren't on the battlefield." (Biotransference, Conspiracy; Celestial Dawn's white),
   "Lands you control and land cards you own that aren't on the battlefield are Deserts …" (Dune Chanter). Each effect of that line keeps those
   cards as `_alsoZoneCards`, and has a twin for them while such a card is evaluated (_zoneTwins). "Each creature card in your graveyard has the Elf creature type …" (Ashes of the Fallen) and "creature cards you own in any
   zone other than the battlefield or the stack get +3/+3" (The Muckslinger Gang) reach such cards alone. */
const _ALSO_ZONE_CARDS_RE = /\b((?:non)?[a-z]+(?: [a-z]+)?) cards you own that aren't on the battlefield(?: are\b|\.|$)/i;
const _zoneTwins = (effects) => effects.filter(e => e._alsoZoneCards)
  .map(e => ({ ...e, id: `${e.id}_zone`, ...(e.abilityGroupId ? { abilityGroupId: `${e.abilityGroupId}_zone` } : {}), ...e._alsoZoneCards }));
function _reachZoneCards(effects, permanent, oracle) {
  const lines = oracle.split('\n');
  const reach = (words, zones) => ({ appliesToNonBattlefieldZones: true, nonBattlefieldZones: zones, zoneCardsOnly: true, scope: 'global', selfTarget: false, affectsSelf: false,
    appliesTo: () => true, zoneCards: { words: words.toLowerCase().replace(/^and /, '') + ' card', clause: '', pick: false } });
  const outside = ['graveyard', 'exile', 'commander', 'library', 'hand'];
  lines.forEach((line, li) => {
    const also = line.match(_ALSO_ZONE_CARDS_RE);
    if (also && !/\bcards? you own that aren't on the battlefield have\b/i.test(line)) {
      for (const e of effects) {
        if (!['4', '5'].includes(e.layer) || e.scope !== 'global' || e.zoneCardsOnly || (e._line !== undefined && lines.length > 1 && e._line !== li)) continue;
        e._alsoZoneCards = reach(also[1], outside);
      }
    }
    const own = line.match(/^Each ([a-z ]+?) card in your graveyard has (?:the )?(.+?)(?: creature type)? in addition to its other types\.?$/i);
    const pt = !own && line.match(/\b([a-z]+) cards you own in any zone other than the battlefield or the stack get ([+-]\d+)\/([+-]\d+)/i);
    if (!own && !pt) return;
    const type = own && TypeCatalog.creatureTypeNamed(own[2], TypeCatalog.everyCreatureType());
    if (own && !type) return;
    effects.push({ id: `${permanent.id}_zone_${li}`, layer: own ? '4' : '7c', type: own ? EFFECT_TYPE.ADD_TYPE : EFFECT_TYPE.MODIFY_PT,
      params: own ? { types: [], subtypes: [type], supertypes: [] } : { power: +pt[2], toughness: +pt[3] },
      sourceId: permanent.id, sourceName: permanent.name, timestamp: permanent.timestamp, ownerId: permanent.owner, desc: line.trim(), _line: li,
      ...reach((own || pt)[1], own ? ['graveyard'] : outside) });
  });
}

/* Whether a card outside the battlefield is one the sentence means. */
function _zoneCardFits(card, ownerId, spec, effect, state) {
  const entry = { card: _zoneCardFront(card), raw: card, owner: ownerId };
  const found = spec.words === 'card' ? [entry] : _zoneCardsMatching(spec.words, [entry], state, effect);
  if (!found || !found.length) return false;
  if (!spec.clause) return true;
  // "that's a Cleric, Rogue, Warrior, and/or Wizard", "that's exactly two colors", "that's an artifact or that has mana value 3 or less".
  return spec.clause.split(/ or (?=that )/).some(part => {
    const colors = part.match(/^that(?:'s| is) exactly (\w+) colors?$/), mv = part.match(/^that has mana value (\d+) or (less|greater)$/);
    if (colors) return (entry.card.colors || []).length === _parseWordNumber(colors[1]);
    if (mv) { const v = entry.card.cmc ?? card.cmc ?? 0; return mv[2] === 'less' ? v <= +mv[1] : v >= +mv[1]; }
    const quality = part.match(/^that(?:'s| is) (.+)$/), test = quality && _graveyardCardQuality(quality[1].replace(/\b(?:an?) /g, ''));
    return !!test && test(entry.card, ownerId, card);
  });
}

/* Whether such an effect reaches a card in a zone (effectAppliesToPerm): its controller's own card, the picked one of "target … card", and for a spell or
   fired ability one that was there as it resolved (CR 611.2c). */
function _reachesZoneCard(effect, permanent, state, allStates) {
  if (permanent.owner !== getEffectControllerId(effect, allStates)) return false;
  const src = Battlefield.getPermById(effect.sourceId);
  if (effect.zoneCards.pick) {
    const pick = src && src._zoneCardPick;
    return !!pick && pick.name === permanent.name && pick.owner === permanent.owner && permanent.zone === 'graveyard';
  }
  if (src && src._firedAtGraveyards && permanent.zone === 'graveyard') {
    const then = src._firedAtGraveyards.find(g => g.id === permanent.owner);
    if (!then || !then.graveyard.some(c => c.name === permanent.name)) return false;
  }
  return _zoneCardFits(permanent.scryfallData, permanent.owner, effect.zoneCards, effect, state);
}

/* The keyword as that card has it: "Flashback {2}{R}", "Escape—{B}{B}, Exile three other cards from your graveyard", "Encore {4}". */
function _zoneKeywordText(params, effect, state) {
  const k = params.zoneKeyword, instead = k.instead && k.instead.cond(state, effect._allStates) ? k.instead.cost : null;
  const cost = instead !== null ? instead : k.cost === 'mana value' ? `{${state.manaValue || 0}}` : k.cost === 'mana cost' ? state.manaCost || '' : k.cost;
  if (!cost) return params.ability;
  return k.plus ? `${params.ability}—${cost}, ${capitalizeFirst(k.plus)}` : `${params.ability} ${cost}`;
}

/* The cards the row of "target … card in your graveyard gains …" lists, by the keys the zones use (gy:<player>:<index>). */
function getZoneCardCandidates(sourceId) {
  const src = Battlefield.getPermById(sourceId), effect = Battlefield.effects.find(e => e.sourceId === sourceId && e.zoneCards && e.zoneCards.pick && !e.disabled);
  if (!src || !effect) return [];
  const states = Battlefield.getAllFinalStates(), you = getEffectControllerId(effect, states), pl = Battlefield.players.find(p => p.id === you);
  return ((pl && pl.graveyard) || []).map((card, i) => ({ value: `gy:${you}:${i}`, name: _zoneCardFront(card).name || card.name, card, owner: you }))
    .filter(c => _zoneCardFits(c.card, you, effect.zoneCards, effect, null) && !Battlefield.graveyardTargetStop(c.card, sourceId));
}

Object.assign(Battlefield, {
  setZoneCardPick(sourceId, value) {
    const src = this.getPermById(sourceId), c = value && getZoneCardCandidates(sourceId).find(x => x.value === value || x.name === value);
    if (!src) return;
    if (c) src._zoneCardPick = { name: c.name, owner: c.owner }; else delete src._zoneCardPick;
    this._invalidate();
  },
});
