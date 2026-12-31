/* cards-permanent.js — permanent factory, card-face resolution, special card types
   (saga, class, leveler, spacecraft), oracle text preprocessing helpers. */

/* [KEY: PERMANENT] */
let _permIdCounter = 0;
function _escapeRegex(str) { return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'); }

/* Layouts where only one face is active at a time (transformable) */
const TRANSFORMABLE_LAYOUTS = new Set(['transform', 'modal_dfc', 'reversible_card']);

/* A card (or token) with a face on each side, CR 712. Not a flip card or a battle's halves printed on one side, and not a copy of such a card. */
function _isDoubleFaced(perm) {
  const c = perm && perm.scryfallData;
  return !!c && /^(?:transform|modal_dfc|double_faced_token)$/.test(c.layout || '') && (c.card_faces || []).length > 1;
}

/* Layouts where the user picks one half to play (split cards, aftermath, adventure, and
   prepare cards: a creature whose second face is a spell it lets you cast) */
const CHOOSEABLE_FACE_LAYOUTS = new Set(['split', 'aftermath', 'adventure', 'prepare']);

/* Scryfall files two unrelated Role tokens printed on one card (Wicked // Cursed) under the
   'flip' layout it uses for Kamigawa flip cards. Those are a choice of token, not a card
   that flips. */
function _isFlipTokenPair(card) {
  return !!card && card.layout === 'flip' && !!card.card_faces &&
    card.card_faces.every(f => /^Token\b/.test(f.type_line || ''));
}

/* Is this Scryfall object a token? */
function _isTokenCard(card) {
  return !!card && (card.layout === 'token' || card.layout === 'double_faced_token' || _isFlipTokenPair(card));
}

/* Double-faced tokens (Scryfall layout 'double_faced_token') print an unrelated token on each
   side, and keep type line, P/T, colours and text on the faces only. A face counts as playable
   when it has a real card type — 'Card' helper faces (City's Blessing) and bare 'Token' backs don't. */
function _playableTokenFaces(card) {
  if (!card || card.layout !== 'double_faced_token' || !card.card_faces) return [];
  return card.card_faces.map((f, i) => i).filter(i =>
    /\b(Creature|Artifact|Enchantment|Land|Planeswalker|Battle)\b/.test(card.card_faces[i].type_line || ''));
}

/* A double-faced token whose front says "Transform this …" (Incubator // Phyrexian) is one
   token that flips, not a choice between two. */
function _isTransformingToken(card) {
  return _playableTokenFaces(card).length >= 2 && /\btransform this\b/i.test(card.card_faces[0].oracle_text || '');
}

/* True when the player picks which face to put onto the battlefield: split/aftermath/adventure
   cards (not Rooms), and double-faced tokens with two playable sides (Angel // Demon). */
function _hasChooseableFaces(card) {
  const faces = card && card.card_faces;
  if (!faces || faces.length < 2) return false;
  if (faces.some(f => (f.type_line || '').includes('Room'))) return false;
  if (CHOOSEABLE_FACE_LAYOUTS.has(card.layout || '')) return true;
  if (_isFlipTokenPair(card)) return true;
  return _playableTokenFaces(card).length >= 2 && !_isTransformingToken(card);
}

/* Compute CMC from a mana cost string like "{2}{G}" → 3.
   Handles generic numbers, variable (X=0), twobrid ({2/W}=2), and all pip symbols (=1 each). */
function _cmcFromManaCost(manaCost) {
  if (!manaCost) return 0;
  let total = 0;
  for (const m of manaCost.matchAll(/\{([^}]+)\}/g)) {
    const sym = m[1];
    if (/^\d+$/.test(sym)) {
      total += parseInt(sym);
    } else if (/^[XYZ]$/.test(sym)) {
      // variable mana contributes 0
    } else if (/^\d+\//.test(sym)) {
      total += parseInt(sym.split('/')[0]); // twobrid: {2/W} → 2
    } else {
      total += 1; // colored pip, hybrid, phyrexian, snow, colorless
    }
  }
  return total;
}

/* A face's mana value on the battlefield. The back of a transforming card has its front's (CR 202.3b); a modal card is only the face that is
   up, so its land side has 0. */
function _faceManaValue(card, face) {
  return _cmcFromManaCost(face.mana_cost) || (card.layout === 'modal_dfc' ? 0 : face.cmc || card.cmc || 0);
}

/* A flip card's two halves as cards (CR 710), the upright one first, or null for any other card. A copy has both: which one is used is the
   copy's own status, as a permanent is flipped or not (707.3, 110.5). */
function _flipFacesOf(card) {
  if (!card) return null;
  if (card.flipFaces) return card.flipFaces;
  if (card.layout !== 'flip' || (card.card_faces || []).length < 2 || _isFlipTokenPair(card)) return null;
  const upright = _resolveCardFace(card, 0);
  // (Flipped, its color and mana cost don't change: 710.1c.)
  return [upright, { ..._resolveCardFace(card, 1), colors: upright.colors, mana_cost: upright.mana_cost, cmc: card.cmc || 0 }];
}
function _isFlipped(perm) {
  return (perm.scryfallData || {}).layout === 'flip' && perm.isTransformable ? perm.activeFaceIndex === 1 : !!perm.flipped;
}

/* A Room's halves (CR 709.5): the two doors of the card, or null for any other card. */
function _roomFacesOf(card) {
  const faces = (card && card.card_faces) || [];
  if (faces.length < 2 || !faces.some(f => (f.type_line || '').includes('Room'))) return null;
  return faces.map(f => ({ name: f.name || '', mana_cost: f.mana_cost || '', type_line: f.type_line || '', oracle_text: f.oracle_text || '' }));
}

/* A Room as an object has it: { faces, extra, name, colors }. extra: the lines a copy effect's "except" gave the whole permanent; name /
   colors: set by one, whatever is locked. The halves and these are copied (CR 709.5), which doors are open is not (709.5c). */
function _roomOfCard(card) {
  if (card && card.room) return card.room;
  const faces = _roomFacesOf(card);
  return faces && { faces, extra: [] };
}

/* What a Room has with those doors locked (CR 709.5): the name, mana cost and text of the open halves, and the color and mana value of that
   cost; with both locked, none. `locked` missing: both are (709.5d). */
function _roomValues(room, locked) {
  const open = room.faces.filter((_, i) => locked && !locked[i]);
  const cost = open.map(f => f.mana_cost).filter(Boolean).join(' // ');
  return {
    name: room.name !== undefined ? room.name : open.map(f => f.name).join(' // '),
    manaCost: cost, manaValue: _cmcFromManaCost(cost),
    colors: room.colors ? [...room.colors] : ['B', 'G', 'R', 'U', 'W'].filter(c => new RegExp('\\{[^}]*' + c).test(cost)),
    text: [...open.map(f => f.oracle_text), ...room.extra].filter(Boolean).join('\n'),
  };
}

/* The whole card a Room is, as a copy is made of it. */
function _roomCard(room) {
  const all = _roomValues(room, room.faces.map(() => false));
  return { room, name: all.name, mana_cost: all.manaCost, cmc: all.manaValue, colors: all.colors, oracle_text: all.text };
}

/* The values of a Room on the battlefield, by its open doors, or null for any other permanent. (Off the battlefield both halves count, CR
   709.4; a face-down one is no Room.) */
function _roomPermValues(perm) {
  if (!perm.isRoom || !perm.roomFaces || perm.isFaceDown || perm.isZoneCard) return null;
  const room = { faces: perm.roomFaces, extra: [] }, v = _roomValues(room, perm.roomLocked);
  return { name: v.name, colors: v.colors, manaValue: v.manaValue, manaCost: v.manaCost, room, roomLocked: perm.roomLocked.slice() };
}

/* Resolve card data for the active face of a multi-face card.
   For transform/modal_dfc: returns the active face's data merged with top-level card data.
   For split/adventure: uses the chosen face's data.
   For room: combines both faces' oracle text. */
function _resolveCardFace(card, faceIndex) {
  const faces = card.card_faces;
  if (!faces || faces.length < 2) return card;
  const layout = card.layout || '';

  // Room cards share layout:'split' with split cards but both halves coexist on the battlefield
  if (_roomFacesOf(card)) {
    const combinedOracle = faces.map(f => f.oracle_text || '').filter(Boolean).join('\n');
    return {
      ...card,
      oracle_text: card.oracle_text || combinedOracle,
      type_line: card.type_line || faces.map(f => f.type_line).filter(Boolean).join(' // '),
      mana_cost: card.mana_cost || faces.map(f => f.mana_cost || '').filter(Boolean).join(' // '),
      image_uris: card.image_uris || (faces[0] && faces[0].image_uris) || null,
      _isFaceResolved: true,
    };
  }

  if (TRANSFORMABLE_LAYOUTS.has(layout) || layout === 'flip') {
    // Transform/MDFC: use the specified face's data. Flip cards (Student of Elements //
    // Tobita) likewise have one face active at a time; both faces share the card's image.
    const face = faces[faceIndex] || faces[0];
    return {
      ...card,
      name: face.name || card.name,
      oracle_text: face.oracle_text || '',
      type_line: face.type_line || card.type_line || '',
      power: face.power,
      toughness: face.toughness,
      colors: face.colors || card.colors || [],
      mana_cost: face.mana_cost || '',
      image_uris: face.image_uris || card.image_uris || null,
      _activeFace: faceIndex,
      _isFaceResolved: true,
    };
  }

  if (layout === 'battle') {
    // Battles: front face is the battle, back face is what it transforms into
    const face = faces[faceIndex] || faces[0];
    return {
      ...card,
      name: faceIndex === 0 ? card.name : face.name || card.name,
      oracle_text: face.oracle_text || '',
      type_line: face.type_line || card.type_line || '',
      power: face.power,
      toughness: face.toughness,
      colors: face.colors || card.colors || [],
      mana_cost: face.mana_cost || card.mana_cost || '',
      image_uris: face.image_uris || card.image_uris || null,
      _activeFace: faceIndex,
      _isFaceResolved: true,
    };
  }

  // Chooseable-face (split/aftermath): use the specific face's data like transform
  if (CHOOSEABLE_FACE_LAYOUTS.has(layout)) {
    const face = faces[faceIndex] || faces[0];
    return {
      ...card,
      name: face.name || card.name,
      oracle_text: face.oracle_text || '',
      type_line: face.type_line || card.type_line || '',
      power: face.power,
      toughness: face.toughness,
      colors: face.colors || card.colors || [],
      mana_cost: face.mana_cost || '',
      image_uris: card.image_uris || face.image_uris || null,
      _activeFace: faceIndex,
      _isFaceResolved: true,
    };
  }

  // Double-faced tokens: use the requested side, or the playable one when the requested side
  // isn't a permanent ("Angel // Angel" has a bare 'Token' back; "City's Blessing // Elemental"
  // has a 'Card' front). With no playable side (minigame cards) fall through unchanged.
  if (layout === 'double_faced_token') {
    const playable = _playableTokenFaces(card);
    if (playable.length) {
      const idx = playable.includes(faceIndex) ? faceIndex : playable[0];
      const face = faces[idx];
      return {
        ...card,
        name: face.name || card.name,
        oracle_text: face.oracle_text || '',
        type_line: face.type_line || '',
        power: face.power,
        toughness: face.toughness,
        colors: face.colors || card.colors || [],
        mana_cost: face.mana_cost || '',
        image_uris: face.image_uris || card.image_uris || null,
        _activeFace: idx,
        _isFaceResolved: true,
      };
    }
  }

  // Room (and other fallback layouts): combine oracle text from all faces
  // Use the top-level card data but fill in missing fields from faces
  const combinedOracle = faces.map(f => f.oracle_text || '').filter(Boolean).join('\n');
  const combinedManaCost = faces.map(f => f.mana_cost || '').filter(Boolean).join(' // ');
  return {
    ...card,
    oracle_text: card.oracle_text || combinedOracle,
    type_line: card.type_line || faces.map(f => f.type_line).filter(Boolean).join(' // '),
    mana_cost: card.mana_cost || combinedManaCost,
    image_uris: card.image_uris || (faces[0] && faces[0].image_uris) || null,
    _isFaceResolved: true,
  };
}

/* A face's rules text as the permanent reads it: reminder text stripped, its own name (and a multi-face card's full name) read as "this card" /
   "this token". createPermanent, a card turned to its other face (_setFaceData) and a new X (setXValue) build it the same way. */
function _faceOracleText(card, resolvedCard, isToken) {
  let oracleText = _stripReminderText(resolvedCard.oracle_text || '');
  oracleText = _replaceProperNounSelfRef(resolvedCard.name, oracleText, isToken, _hasShortName(card, resolvedCard));
  if (card.card_faces && card.name !== resolvedCard.name) oracleText = _replaceProperNounSelfRef(card.name, oracleText, isToken, _hasShortName(card, resolvedCard));
  return oracleText;
}

function createPermanent(card, timestamp, opts = {}) {
  // Resolve multi-face card data
  const faceIndex = opts.faceIndex || 0;
  const resolvedCard = card._isFaceResolved ? card : _resolveCardFace(card, faceIndex);
  const types = parseTypeLine(resolvedCard.type_line || '');
  const isToken = opts.isToken || _isTokenCard(card) || false;
  const oracleText = _faceOracleText(card, resolvedCard, isToken);

  const imageUri = resolvedCard.image_uris?.small || resolvedCard.image_uris?.normal || null;

  const perm = {
    id: 'perm_' + (++_permIdCounter),
    name: resolvedCard.name,
    timestamp,
    owner: Battlefield.activePlayerId,
    controller: Battlefield.activePlayerId,
    printedTypes:      types.types,
    printedSupertypes: types.supertypes,
    printedSubtypes:   types.subtypes,
    printedPower:      resolvedCard.power !== undefined ? parseInt(resolvedCard.power) || 0 : null,
    printedToughness:  resolvedCard.toughness !== undefined ? parseInt(resolvedCard.toughness) || 0 : null,
    printedAbilities:  extractAbilities(oracleText),
    printedColors:     resolvedCard.colors || [],
    manaValue:         _faceManaValue(card, resolvedCard),
    manaCost:          resolvedCard.mana_cost || '',
    oracleText:        oracleText,
    imageUri:          imageUri,
    illustrator:       resolvedCard.artist || card.artist || '',
    isManualEffect:    types.types.includes('Instant') || types.types.includes('Sorcery'),
    isToken:           isToken,
    ...(_commandCardKind(card) ? { isEmblem: true, commandKind: _commandCardKind(card) } : {}),
    scryfallData:      card,
    cdaUserValue:      null,
    counters:          {},
    counterTimestamps: {},
    oracleCounterTypes: _extractOracleCounterTypes(resolvedCard.oracle_text || '', types.subtypes, types.types),
  };
  // CR 305.6: basic land subtypes grant intrinsic mana abilities (stripped by Scryfall parentheses)
  _addIntrinsicLandMana(perm.printedAbilities, perm.printedSubtypes);

  // Store multi-face info for transform/flip support
  if (card.card_faces && card.card_faces.length >= 2) {
    const layout = card.layout || '';
    perm.isMultiFace = true;
    perm.cardLayout = layout;
    perm.activeFaceIndex = resolvedCard._activeFace !== undefined ? resolvedCard._activeFace : faceIndex;
    perm.isTransformable = TRANSFORMABLE_LAYOUTS.has(layout) || layout === 'battle' || _isTransformingToken(card)
      || (layout === 'flip' && !_isFlipTokenPair(card));
    perm.isChooseableFace = _hasChooseableFaces(card);
    perm.isRoom = !!_roomFacesOf(card);
    // Store face names for display
    perm.faceNames = card.card_faces.map(f => f.name || '');
    // Store face images
    perm.faceImages = card.card_faces.map(f => f.image_uris?.small || f.image_uris?.normal || null);
    // For non-transformable, non-chooseable, non-room layouts, store that all faces are active
    if (!perm.isTransformable && !perm.isChooseableFace && !perm.isRoom) perm.allFacesActive = true;
    // The full card name (e.g. "Commit // Memory") for chooseable-face cards
    if (perm.isChooseableFace) perm.fullCardName = card.name;
    // Room cards: store per-face data and start with both doors locked
    if (perm.isRoom) {
      perm.roomLocked = [true, true];
      perm.roomFaces = _roomFacesOf(card);
      perm.oracleText = '';
      perm.printedAbilities = [];
    }
  }

  // Sideways layouts (Battles, split/Room cards): images are shown rotated
  const _layout = card.layout || '';
  if (_layout === 'battle' || _layout === 'split' || _layout === 'planar') perm.isSideways = true;

  _setFaceMechanics(perm, resolvedCard, types);

  return perm;
}

/* What a face's own text makes of the permanent beyond its printed characteristics: the mutate /
   bestow / imprint flags and the Saga, Class, leveler and Spacecraft data. createPermanent sets
   them, and flipCard (cards-battlefield.js) sets them again for the other face, so a card turned
   over reads as the same face added that way (a saved board restores it at that face). */
const FACE_MECHANIC_FIELDS = ['hasMutate', 'hasBestow', 'hasImprint', '_sagaChapterThresholds', '_sagaMaxChapter',
  '_classLevelThresholds', 'classLevel', '_levelerData', '_spacecraftData', '_sideData'];
function _setFaceMechanics(perm, resolvedCard, types) {
  for (const k of FACE_MECHANIC_FIELDS) delete perm[k];
  const rawOracle = resolvedCard.oracle_text || '';
  if (/\bmutate\b/i.test(rawOracle)) perm.hasMutate = true;
  if (/\bbestow\b/i.test(rawOracle)) perm.hasBestow = true;   // CR 702.103
  // Imprint (CR 702.49): the keyword does nothing itself, only the payoff sentences create effects. The flag drives the Imprint button.
  if (/^imprint\s*[—\-]/im.test(rawOracle)) perm.hasImprint = true;

  // Detect saga chapter thresholds from ability lines
  // Roman numerals at start of ability lines indicate lore counter requirements
  if (types.subtypes.includes('Saga') && perm.printedAbilities.length > 0) {
    const sagaData = _parseSagaChapters(perm.printedAbilities);
    if (sagaData) {
      perm._sagaChapterThresholds = sagaData.thresholds;
      perm._sagaMaxChapter = sagaData.maxChapter;
    }
  }

  // Detect class level thresholds from ability lines
  // Lines like "{cost}: Level N" indicate level-up boundaries
  if (types.subtypes.includes('Class') && perm.printedAbilities.length > 0) {
    perm._classLevelThresholds = _parseClassLevels(perm.printedAbilities);
    perm.classLevel = 1; // Classes start at level 1
  }

  // Leveler (Level up): "Level up {cost}" then "LEVEL N-M" / "LEVEL N+" brackets, each with a P/T and abilities for that range.
  // Its 'level' counter type is added so the counter UI shows it.
  if (perm.printedAbilities.length > 0 && !perm._classLevelThresholds) {
    perm._levelerData = _parseLevelerLevels(perm.printedAbilities, perm.printedPower, perm.printedToughness);
    if (perm._levelerData && !perm.oracleCounterTypes.includes('level')) perm.oracleCounterTypes.push('level');
  }

  // Spacecraft station: "N+ | [ability]" lines gated by charge counters >= N (cumulative); adds the 'charge' counter type.
  if (perm.printedAbilities.length > 0 && !perm._classLevelThresholds && !perm._levelerData) {
    perm._spacecraftData = _parseSpacecraftStations(perm.printedAbilities, perm.printedPower !== null && perm.printedToughness !== null, rawOracle);
    if (perm._spacecraftData && !perm.oracleCounterTypes.includes('charge')) perm.oracleCounterTypes.push('charge');
  }

  // "As this enchantment enters, choose Jeskai or Temur." with a "• Jeskai — …" line for each (CR 614.12c).
  perm._sideData = _parseSides(perm.printedAbilities) || undefined;
}

/* The anchor words a card asks for as it enters ("As this enchantment enters, choose Jeskai or Temur."), or null: every word of the
   choice opens a "• word — …" line of `whole`, which tells it from any other choice between words ("choose Island or Swamp"). */
function _sideWords(text, whole) {
  for (const m of String(text || '').matchAll(/^\s*As [^.\n]*?, choose ([^.\n]+?)\.?\s*$/gim)) {
    const words = m[1].split(/\s*,\s*(?:or\s+)?|\s+or\s+/).filter(Boolean);
    if (words.length > 1 && words.every(w => _sideLineRe(w).test(whole || text))) return words;
  }
  return null;
}
function _sideLineRe(word) { return new RegExp('^\\s*\u2022\\s*' + _escapeRegex(word) + '\\s*[\u2014-]\\s*', 'm'); }
/* { words, lines: Map(line index -> its word) }, or null. The permanent has only the lines of the word chosen (perm.chosenSide). */
function _parseSides(abilities) {
  const all = abilities.map(a => _stripReminderText(a)).join('\n'), words = _sideWords(all, all);
  if (!words) return null;
  const lines = new Map();
  abilities.forEach((a, i) => { const w = words.find(x => _sideLineRe(x).test(a)); if (w) lines.set(i, w); });
  return { words, lines };
}

/* "As this creature enters, it becomes your choice of a 3/3 creature, a 2/2 creature with flying, or a 1/6 creature with defender" (Primal
   Plasma), "… or is turned face up, it becomes your choice of 5/1 or 1/5" (Aquamorph Entity), "flip a coin. If the coin comes up heads, this
   creature enters as a 5/2 creature with haste. If it comes up tails, …" (Molten Sentry): what it can be, as
   [{ words, power, toughness, types, subtypes, ability }], or null. What it became is part of its copiable values (CR 208.2b, 707.2):
   perm.chosenForm (the words), put on its state by _applyForm and read off a copied permanent by _chosenFormOf. */
const _FORM_LINE_RE = /^\s*As [^,.\n]*?\benters\b[^,.\n]*, (?:it becomes your choice of|flip a coin\. If (?:the coin|it) comes up heads, [^.\n]* enters as) [^\n]*$/im;
function _formsOf(text) {
  // "Prototype {1}{W}{W} \u2014 3/3" (CR 702.160a, 718.3): the mana cost, colors and size of the smaller card it was cast as. As printed until
  // it is chosen, and part of what a copy of it copies, so a copy has no choice of its own (`cast`).
  const proto = _stripReminderText(text || '').match(/^\s*Prototype ((?:\{[^}]+\})+) [\u2014\u2013-] (\d+)\/(\d+)/im);
  if (proto) {
    return [{ words: `Prototype ${proto[2]}/${proto[3]}`, power: parseInt(proto[2], 10), toughness: parseInt(proto[3], 10), types: [], subtypes: [], ability: null, cast: true,
      manaCost: proto[1], manaValue: _cmcFromManaCost(proto[1]), colors: ['W', 'U', 'B', 'R', 'G'].filter(c => proto[1].includes(c)) }];
  }
  const line = (_stripReminderText(text || '').match(_FORM_LINE_RE) || [])[0];
  if (!line) return null;
  const forms = [];
  for (const m of line.matchAll(/(?:\ban? )?(\d+)\/(\d+)([^,.]*?)(?=, | or \d|\.|$)/g)) {
    const [noun, ability] = m[3].replace(/\s+in addition to its other types$/i, '').trim().split(/\s+with\s+/i);
    const types = [], subtypes = [];
    for (const w of (noun || '').split(/\s+/).filter(Boolean)) { const type = CARD_TYPE_WORDS[w.toLowerCase()]; if (type) types.push(type.value); else subtypes.push(w); }
    forms.push({ words: `${m[1]}/${m[2]}${subtypes.length ? ' ' + subtypes.join(' ') : ''}${ability ? ' with ' + ability : ''}`,
      power: parseInt(m[1], 10), toughness: parseInt(m[2], 10), types, subtypes, ability: ability ? capitalizeFirst(ability) : null });
  }
  return forms.length > 1 ? forms : null;
}
/* A choice made from a short list as the card enters, with no box of its own kind: a number (Haktos, Talion), a planeswalker type
   (Deification), two basic land types (Illusionary Terrain), or a word for each player ("each player chooses war or peace", Archangel of
   Strife: kept as "player_0:war,player_1:peace"). Shapeshifter's "last chosen number" is typed on its row instead (a CDA's amount). */
function _optionChoiceOf(text) {
  const t = _stripReminderText(text || '');
  const line = (t.match(/^[^\n]*\b(?:as|when) [^.\n]*\benters?\b[^.\n]*\bchooses? [^\n]*/im) || [])[0] || '';
  let m = line.match(/\bchoose a number(?: between (\d+) and (\d+))?\b/i);
  if (m) return /\blast chosen number\b/i.test(t) ? null : { kind: 'number', label: 'Number', from: m[1] ? +m[1] : 0, to: m[2] ? +m[2] : 20 };
  m = line.match(/\bchoose ((?:\d+, )+or \d+)\b/i);
  if (m) return { kind: 'number', label: 'Number', words: m[1].match(/\d+/g) };
  if (/\bchoose a planeswalker type\b/i.test(line)) return { kind: 'walker', label: 'Planeswalker type' };
  // ("Choose a land type and a basic land type. Each land of the first chosen type becomes the second chosen type …": Vision Charm.)
  if (/\bchoose a land type and a basic land type\b/i.test(t)) return { kind: 'landPair', label: 'Land types', any: true };
  // ("Choose left or right. Starting with you and proceeding in the chosen direction, each player …": Order of Succession.)
  if (/^choose left or right\. starting with you\b/im.test(t)) return { kind: 'direction', label: 'Direction', words: ['Left', 'Right'] };
  if (/\bchoose two basic land types\b/i.test(line)) return { kind: 'landPair', label: 'Land types' };
  m = line.match(/\beach player chooses (\w+) or (\w+)\./i);
  if (m) return { kind: 'players', label: 'Choice', words: [m[1], m[2]] };
  return null;
}
/* What its box offers. */
function _optionWords(choice) {
  if (choice.words) return choice.words;
  if (choice.kind === 'number') return Array.from({ length: choice.to - choice.from + 1 }, (_, i) => String(choice.from + i));
  if (choice.kind === 'walker') return [...TypeCatalog.officialList('planeswalker')].sort();
  const basics = Object.keys(BASIC_LAND_MANA);
  return (choice.any ? [...basics, ...[...TypeCatalog.officialList('land')].filter(t => !basics.includes(t)).sort()] : basics).flatMap(a => basics.filter(b => b !== a).map(b => `${a} to ${b}`));
}

/* What a permanent became as it entered, as the card it is now (its own, or the one it entered as a copy of), or null. */
function _chosenFormOf(perm) {
  return (perm && !perm.isFaceDown && perm.chosenForm && (perm.formChoices || []).find(f => f.words === perm.chosenForm)) || null;
}
/* A permanent that entered as a copy of one that had made this choice has that form too, and the one it chose itself after it (`also`: the
   abilities of both, the size of the last; ruling on Corrupted Shapeshifter). */
function _formAfter(own, before) {
  return !own || !before || before.words === own.words ? before || own || null : { ...own, also: before };
}
function _applyForm(state, form) {
  if (!form) return;
  if (form.also && form.also !== state.form) _applyForm(state, form.also);
  state.form = form;
  state.power = form.power;
  state.toughness = form.toughness;
  if (form.manaCost) { state.manaCost = form.manaCost; state.manaValue = form.manaValue; state.colors = form.colors.slice(); }
  for (const t of form.types) _pushNew(state.types, t);
  for (const t of form.subtypes) _pushNew(state.subtypes, t);
  if (form.ability) {
    _pushNew(state.abilities, form.ability);
    if (state.allPrintedAbilities) state.allPrintedAbilities = [...state.allPrintedAbilities, form.ability];
    state.addedLines = [...(state.addedLines || []), form.ability];
  }
}

/* "As this creature enters, (secretly) choose a player / an opponent" ("a color and an opponent": Jihad), or a choice made by a trigger that another ability reads as "the
   (last) chosen player" (Triarch Stalker): 'player', 'opponent' or null. A target or a random player is no such choice. */
function _playerChoiceOf(text, whole) {
  const t = String(text || '');
  const m = t.match(/^\s*As [^.\n]*?,\s*(?:secretly\s+)?choose (?:a color and )?(a player|an opponent)\b/im)
    || (/\bthe (?:last )?chosen player\b|\bthe player you chose\b/i.test(whole || t) && t.match(/\bchoose (a player|an opponent)\b(?! at random)/i));
  return !m ? null : /opponent/i.test(m[1]) ? 'opponent' : 'player';
}

/* Parse saga chapter roman numerals from ability lines.
   Returns { thresholds: Map<abilityIndex, requiredLoreCounters>, maxChapter: number } or null.
   E.g. "I, II — Draw a card." means indices for that line need lore >= 1 (for I) and lore >= 2 (for II).
   The threshold stored is the MINIMUM lore counters needed (the first roman numeral in the line).
   maxChapter is the HIGHEST roman numeral found across ALL chapter lines (the final chapter). */
function _parseSagaChapters(abilities) {
  const ROMAN_MAP = { 'I': 1, 'II': 2, 'III': 3, 'IV': 4, 'V': 5, 'VI': 6, 'VII': 7, 'VIII': 8, 'IX': 9, 'X': 10 };
  const thresholds = new Map();
  let maxChapter = 0;
  // Match lines starting with roman numerals like "I —", "I, II —", "III, IV, V —"
  const chapterRegex = /^([IVXLC]+(?:\s*,\s*[IVXLC]+)*)\s*\u2014/;
  for (let i = 0; i < abilities.length; i++) {
    const match = abilities[i].match(chapterRegex);
    if (!match) continue;
    const values = match[1].split(',').map(s => ROMAN_MAP[s.trim()]).filter(v => v !== undefined);
    if (values.length > 0) {
      thresholds.set(i, Math.min(...values));   // the lowest numeral: the lore counters that trigger the chapter
      maxChapter = Math.max(maxChapter, ...values);
    }
  }
  return thresholds.size > 0 ? { thresholds, maxChapter } : null;
}

/* Parse class enchantment level lines from ability lines.
   Returns Map<abilityIndex, requiredLevel> or null.
   Class oracle text has lines like "{2}{U}: Level 2" which mark boundaries.
   Level 1 abilities appear before the first "Level 2" line.
   Level 2 abilities appear between "Level 2" and "Level 3" lines.
   Level 3 abilities appear after "Level 3" line.
   The level-up lines themselves are stored with threshold = the level they grant.
   E.g. "{2}{U}: Level 2" gets threshold = 2 (it's the activation line for level 2). */
function _parseClassLevels(abilities) {
  const thresholds = new Map();
  const levelLineRegex = /^[{][^}]*[}].*:\s*Level\s+(\d+)\s*$/i;
  let currentLevel = 1;
  for (let i = 0; i < abilities.length; i++) {
    const match = abilities[i].match(levelLineRegex);
    // The level-up line belongs to the level it grants, any other line to the current level
    if (match) currentLevel = parseInt(match[1], 10);
    thresholds.set(i, currentLevel);
  }
  return thresholds.size > 0 ? thresholds : null;
}

/* Parse leveler (Level up) creature ability lines.
   Leveler oracle text format:
     Level up {cost}
     LEVEL 1-3
     4/4
     LEVEL 4+
     6/6
     Trample
   Returns object with:
     brackets: array of { min, max, power, toughness, abilityIndices: [] }
     abilityIndexToBracket: Map<abilityIndex, bracketIndex>  (for display active/inactive)
     levelUpLineIndex: index of the "Level up {cost}" line
   Or null if not a leveler card. */
function _parseLevelerLevels(abilities, printedPower, printedToughness) {
  // First line must be "Level up {cost}"
  const levelUpIdx = abilities.findIndex(a => /^Level up\s+\{/i.test(a));
  if (levelUpIdx < 0) return null;

  const levelLineRegex = /^LEVEL\s+(\d+)([+-])(\d*)$/i;
  const ptRegex = /^(\*|\d+)\/(\*|\d+)$/;

  const brackets = [];
  // Bracket 0: level 0, before any LEVEL line: the printed P/T and the always-active "Level up {cost}" line
  brackets.push({
    min: 0, max: 0,
    power: printedPower, toughness: printedToughness,
    abilityIndices: [levelUpIdx],
  });

  let currentBracket = null;
  const abilityIndexToBracket = new Map([[levelUpIdx, 0]]);

  for (let i = 0; i < abilities.length; i++) {
    if (i === levelUpIdx) continue;
    const levelMatch = abilities[i].match(levelLineRegex);
    if (levelMatch) {
      const minLevel = parseInt(levelMatch[1], 10);
      const op = levelMatch[2]; // '-' for range, '+' for open-ended
      const maxLevel = op === '+' ? Infinity : parseInt(levelMatch[3], 10);
      currentBracket = {
        min: minLevel, max: maxLevel,
        power: null, toughness: null,
        abilityIndices: [],
      };
      brackets.push(currentBracket);
      // The LEVEL line itself maps to this bracket
      abilityIndexToBracket.set(i, brackets.length - 1);
      continue;
    }

    // Inside a bracket: a P/T line, else an ability line of the bracket
    if (currentBracket) {
      const ptMatch = abilities[i].match(ptRegex);
      if (ptMatch && currentBracket.power === null) {
        currentBracket.power = ptMatch[1] === '*' ? 0 : parseInt(ptMatch[1], 10);
        currentBracket.toughness = ptMatch[2] === '*' ? 0 : parseInt(ptMatch[2], 10);
        abilityIndexToBracket.set(i, brackets.length - 1);
        continue;
      }
      currentBracket.abilityIndices.push(i);
      abilityIndexToBracket.set(i, brackets.length - 1);
    }
  }

  // Must have at least one LEVEL bracket besides the base
  if (brackets.length < 2) return null;
  return { brackets, abilityIndexToBracket, levelUpLineIndex: levelUpIdx };
}

/* Parse spacecraft station abilities from ability lines.
   Scryfall oracle text format (after reminder text stripping):
     Station
     2+ | Other creatures you control get +1/+1.
     12+ | Flying, lifelink
   "N+ | ability" on the same line, gated by charge counters >= N (cumulative).
   A printed power/toughness box makes it a creature with that base P/T as long as it has N or more charge counters, N being
   the station symbol whose striation holds the box (CR 722.2b). Scryfall does not say which striation that is; the box is
   printed in the last one, except on U.S.S. Prometheus, Prototype (box at 4+ of 4+ / 8+). So N is the reminder text's "It's an
   artifact creature at N+." when the card has it (it names the box's symbol), else the last station symbol's: several cards print
   no reminder (Squadron Carrier, Candela, Borg Cube), and the sweep strips it.
   Returns object with:
     stationLineIndex: index of the "Station" keyword line
     thresholds: Map<abilityIndex, {min, abilityText}>
     abilityIndexToBracket: Map<abilityIndex, minCharge>  (-1 for keyword line)
     creatureThreshold: with a printed P/T box, the reminder's N, else the last station symbol's; null without a box
   Or null if not a station card. */
function _parseSpacecraftStations(abilities, hasPTBox, rawOracleText) {
  // Find the "Station" keyword line
  const stationKeyIdx = abilities.findIndex(a => /^Station$/i.test(a.trim()));
  if (stationKeyIdx < 0) return null;

  const stationAbilityRegex = /^(\d+)\+\s*\|\s*(.+)$/;
  const thresholds = new Map(); // abilityIndex → { min, abilityText }
  const abilityIndexToBracket = new Map();
  abilityIndexToBracket.set(stationKeyIdx, -1); // keyword line always active

  // First pass: find all N+ | lines and their thresholds
  let currentMin = -1; // track current threshold for subsequent lines
  let foundFirstThreshold = false;
  // (Lines before the Station keyword are not station-gated.)
  for (let i = stationKeyIdx + 1; i < abilities.length; i++) {
    const match = abilities[i].match(stationAbilityRegex);
    if (match) {
      const min = parseInt(match[1], 10);
      const abilityText = match[2].trim();
      thresholds.set(i, { min, abilityText });
      abilityIndexToBracket.set(i, min);
      currentMin = min;
      foundFirstThreshold = true;
    } else if (foundFirstThreshold && currentMin >= 0 && abilities[i].trim()) {
      // Subsequent line after a N+ | line inherits the same threshold
      thresholds.set(i, { min: currentMin, abilityText: abilities[i].trim() });
      abilityIndexToBracket.set(i, currentMin);
    }
  }

  if (thresholds.size === 0) return null;

  // The P/T box's station symbol (CR 722.2b; see above): the reminder's, else the last one.
  let lastSymbol = null;
  for (const [i, info] of thresholds) if (stationAbilityRegex.test(abilities[i])) lastSymbol = info.min;
  const reminder = rawOracleText && rawOracleText.match(/it'?s an artifact creature at (\d+)\+/i);
  const creatureThreshold = !hasPTBox ? null : reminder ? parseInt(reminder[1], 10) : lastSymbol;
  return { stationLineIndex: stationKeyIdx, thresholds, abilityIndexToBracket, creatureThreshold };
}

/* Scan oracle text for special counter type names (e.g., "slumber counter", "lore counter") */
function _extractOracleCounterTypes(oracleText, subtypes, types) {
  const found = new Set();
  // Auto-add lore counters for Sagas
  if (subtypes && subtypes.includes('Saga')) found.add('lore');
  // Auto-add loyalty counters for Planeswalkers
  if (types && types.includes('Planeswalker')) found.add('loyalty');
  if (!oracleText) return [...found];
  // Match P/T counter patterns: +N/+N, -N/-N, +N/+0, etc.
  const ptRegex = /([+-]\d+\/[+-]\d+)\s+counters?\b/gi;
  let ptm;
  while ((ptm = ptRegex.exec(oracleText)) !== null) found.add(ptm[1]);
  // Match "[word] counter(s)" patterns
  const regex = /\b(\w+)\s+counters?\b/gi;
  let m;
  while ((m = regex.exec(oracleText)) !== null) {
    const word = m[1].toLowerCase();
    // Skip generic/structural words
    const SKIP = new Set(['a', 'an', 'the', 'that', 'each', 'all', 'every', 'another',
      'its', 'more', 'no', 'those', 'these', 'this', 'any', 'such',
      'many', 'fewer', 'other', 'one', 'two', 'three', 'four', 'five',
      'six', 'seven', 'eight', 'nine', 'ten', 'with', 'or', 'and', 'of',
      'get']);   // "Players can't get counters" (Solemnity)
    if (SKIP.has(word)) continue;
    // Skip +1/+1 and -1/-1 style (already in presets)
    if (/^[+-]?\d+$/.test(word)) continue;
    // Skip keyword abilities already in COUNTER_PRESETS
    const PRESET_TYPES = new Set(['+1/+1', '-1/-1', 'flying', 'first strike', 'double strike',
      'deathtouch', 'haste', 'hexproof', 'indestructible', 'lifelink', 'menace', 'reach',
      'trample', 'vigilance', 'defender', 'shield']);
    if (PRESET_TYPES.has(word)) continue;
    found.add(word);
  }
  return [...found];
}

/* Replace proper nouns in oracle text that match any word in the card name.
   E.g. "Blizidrox gets +2/+0" -> "this card gets +2/+0" if card is "Blizidrox, the Wyvern King"
   Uses "this token" for token cards, "this card" for all others.
   The replacement signals that the card is talking about itself.
   legendary (_hasShortName): only a legendary card goes by a part of its name ("Gideon becomes …"); on any other the first word is just a word:
   "Double the power …" on Double Trouble, "target Ninja or Turtle" on Turtle Lair, "Partner with Blaring Captain" on Blaring Recruiter. */
function _hasShortName(...cards) {
  return cards.some(c => c && (/\bLegendary\b/.test(c.type_line || '') || (c.printedSupertypes || []).includes('Legendary') ||
    (c.card_faces || []).some(f => /\bLegendary\b/.test(f.type_line || ''))));
}
function _replaceProperNounSelfRef(cardName, oracleText, isToken, legendary) {
  if (!cardName || !oracleText) return oracleText;
  const selfWord = isToken ? 'this token' : 'this card';
  // Normalize curly apostrophes (U+2019) to straight for consistent matching
  // Scryfall uses curly in oracle text but card.name may use straight quotes
  const normalizedName = cardName.replace(/\u2019/g, "'");
  let result = oracleText.replace(/\u2019/g, "'");
  // Get first word of the name (the unique proper noun) and the full name
  // Try full name first, then first word (for "Blizidrox, the Wyvern King" -> "Blizidrox")
  const candidates = [normalizedName];
  const commaIdx = normalizedName.indexOf(',');
  if (commaIdx > 0) candidates.push(normalizedName.slice(0, commaIdx).trim());
  // "When Captain Archer enters" on Captain Jonathan Archer: a name of three or more words can
  // be shortened to its first and last word. (Tried before the first word alone, which left
  // "this card Archer".) Not after an article: "The Minstrel's Ballad" on The Wandering Minstrel
  // is an ability's name.
  {
    const words = normalizedName.slice(0, commaIdx > 0 ? commaIdx : undefined).trim().split(/\s+/);
    if (legendary && words.length >= 3 && !/^(?:the|a|an)$/i.test(words[0])) {
      const firstLast = words[0] + ' ' + words[words.length - 1];
      if (!candidates.includes(firstLast)) candidates.push(firstLast);
    }
    // "When Rosie Cotton enters" on Rosie Cotton of South Lane, "Sacrifice King Darien" on King Darien XLVIII, "Tor Wauki deals" on Tor Wauki
    // the Younger: what stands before "of", "the" or a Roman number.
    const until = legendary ? words.findIndex((w, i) => i > 1 && /^(?:of|the|[IVXLC]+)$/.test(w)) : -1;
    const named = until > 1 ? words.slice(0, until).join(' ') : '';
    if (named && !candidates.includes(named)) candidates.push(named);
  }
  const nameWords = new Set(normalizedName.split(/[\s,]+/));
  // Also try first word if it's a proper noun (capitalized, >2 chars)
  const firstWord = normalizedName.split(/[\s,]/)[0];
  // (Never an article: "The Minstrel's Ballad" on The Wandering Minstrel read "This card Minstrel's Ballad".)
  if (legendary && firstWord.length > 2 && firstWord[0] === firstWord[0].toUpperCase() && !/^the$/i.test(firstWord) && !candidates.includes(firstWord)) candidates.push(firstWord);
  // Sort candidates longest first to prefer full matches
  candidates.sort((a, b) => b.length - a.length);
  // A card often gives its full name once and its short name after that ("Maarika, Brutal
  // Gladiator must be blocked … Maarika has indestructible"), so once one form has matched,
  // the shorter forms are replaced as well. An article is never a short name.
  let matchedLonger = false;
  for (const candidate of candidates) {
    // … and neither is a type word ("Rat Colony … for each other Rat you control").
    const _isFirstWordOnly = candidate === firstWord && candidate !== normalizedName &&
      candidate !== normalizedName.slice(0, Math.max(commaIdx, 0)).trim();
    const _isTypeWord = !!(normalizeTypeWord(candidate.toLowerCase()) ||
      (TypeCatalog.classifySubtype && TypeCatalog.classifySubtype(candidate) !== 'unknown'));
    if (matchedLonger && _isFirstWordOnly && (/^(?:the|a|an|of|to|in)$/i.test(candidate) || _isTypeWord)) continue;
    // When the full name never appears, a first word that is also a type can still be the
    // card's short name ("Gideon becomes a 4/4 …"), but only where it stands alone as a
    // subject — not "All Sliver creatures", "Target Goblin", "this Case", "0/0 Elemental creature".
    const _typeWordShortName = _isFirstWordOnly && _isTypeWord;
    // A first word that is a keyword ability (Changeling Outcast, Flying Men, Firebending Student).
    const _keywordFirstWord = _isFirstWordOnly && typeof KEYWORD_SET !== 'undefined' && KEYWORD_SET.has(candidate.toLowerCase());
    const escaped = candidate.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    // Letter-aware boundaries: \b does not see "Ó" as a word character (Óin the Brave).
    const regex = new RegExp('(?<![\\p{L}\\p{N}_])' + escaped + '(?![\\p{L}\\p{N}_])', 'gu');
    if (!regex.test(result)) continue;
    regex.lastIndex = 0;
    matchedLonger = true;
    // Only replace in subject position: start of line/sentence, after comma/semicolon,
    // or after clause words. NOT after "a/an", "is a", "becomes a", "type", "subtype".
    // This prevents replacing creature-type names (e.g. "is a colorless Noggle").
    result = result.replace(regex, (match, offset) => {
      // Check what comes before this match
      const before = result.substring(Math.max(0, offset - 30), offset);
      // Non-subject contexts: after articles, "is a/an", "becomes a", "colorless/color words"
      // (On the same line: "protection from black" ending the line before is no adjective of the name — Spirit of the Night.)
      if (/\b(?:a|an|the|is\s+a|is\s+an|becomes?\s+a|becomes?\s+an|colorless|white|blue|black|red|green)[ \t]*$/i.test(before)) return match;
      // Opening an ability word of the card's own: "Midnight Entity — Whenever …" on Midnight Crusader Shuttle read "This card Entity —".
      if (_isFirstWordOnly && /(?:^|\n)$/.test(before) && /^(?: [\p{L}'-]+){1,4} \u2014 /u.test(result.substring(offset + match.length, offset + match.length + 60))) return match;
      // The first word of another name: "create Stangg Twin" on Stangg, "create Marit Lage" on Marit Lage's Slumber; or of a keyword, alone on
      // its line without a full stop: "Space sculptor" on Space Beleren.
      if (candidate === firstWord) {
        const after = result.substring(offset + match.length, offset + match.length + 60), next = /^ (\p{Lu}[\p{L}\p{N}'-]*)/u.exec(after);
        if (next && !nameWords.has(next[1])) return match;
        if (/(?:^|\n)$/.test(before) && /^ [a-z]+[ \t]*(?:\(|\n|$)/.test(after)) return match;
      }
      // "creatures you control named Timberpack Wolf", "exactly two permanents named Mothers
      // Yamazaki": a name to match, not the card itself (CR 201.4).
      if (/\bnamed\s+$/i.test(before)) return match;
      // "other Sliver", "another attacking Goblin": a name can't be "other" than itself, so
      // this is the creature type (Sliver Legion, Squirrel Mob, Goblin Piledriver).
      if (/\b(?:an)?other\s+(?:(?:attacking|blocking|tapped|untapped|nontoken|legendary)\s+)?$/i.test(before)) return match;
      if (_typeWordShortName &&
          (/(?:\b(?:all|each|every|target|this|that|those|these|of|more|two|three|four|five|X|amass|attacking|blocking|tapped|untapped|legendary|non-?\w*)|\d+\/\d+|\b[A-Z][\w-]*)\s+$/.test(before) ||
           /^\s+(?:creatures?|permanents?|cards?|spells?|planeswalkers?|tokens?|artifacts?|enchantments?|lands?|you control|your opponents control|on the battlefield|or\b|and\b)/i.test(result.substring(offset + match.length, offset + match.length + 30)))) {
        return match;
      }
      // Standing as a keyword (alone on its line or in a keyword list, before its reminder text, a
      // number or a cost), that first word is the keyword and not the card's short name:
      // "Changeling (This card is every creature type.)" on Changeling Outcast read "This card",
      // so the card was no creature type at all, and Flying Men lost flying.
      if (_keywordFirstWord && /(?:^|\n|,)[ \t]*$/.test(before) &&
          /^(?:[ \t]*(?:\n|$|[,.(;\u2014])|[ \t]+(?:\d|\{|X\b|from\b))/.test(result.substring(offset + match.length, offset + match.length + 30))) {
        return match;
      }
      // A name followed by a type noun is the creature type: "Target Assembly-Worker creature"
      // (Assembly-Worker), "becomes a 1/1 Blinkmoth artifact creature … Target Blinkmoth creature"
      // (Blinkmoth Nexus; Scryfall's type list lacks Blinkmoth).
      if (/^\s+(?:(?:artifact|enchantment|land)\s+)?(?:creatures?|permanents?|tokens?)\b/i.test(result.substring(offset + match.length, offset + match.length + 30))) {
        return match;
      }
      // "Target Time Lord you control" on Time Lord Regeneration: Time is the first word of a
      // creature type of several words, not the card's short name.
      {
        const here = [match].concat(result.substring(offset + match.length, offset + match.length + 60).trim().split(/\s+/));
        const phrase = _typePhraseAt(here, 0);
        if (phrase && phrase.type.split(' ')[0] === match) return match;
      }
      // After "type" or "subtype" words
      if (/\b(?:the\s+type|the\s+subtype|type|subtype)\s*$/i.test(before)) return match;
      // Inside a quoted ability granted to another permanent the name is this card, not the one
      // with the ability: 'Equipped creature has "{T}, Sacrifice Blazing Torch: Blazing Torch deals
      // 2 damage to any target."' read "Sacrifice this card" on the creature. Granted to the card
      // itself ("Iron Fist gains "{T}: Iron Fist deals …"", "this creature has "…"") it is replaced.
      {
        const lineStart = result.lastIndexOf('\n', offset - 1) + 1;
        const head = result.substring(lineStart, offset);
        const quoteMarks = (head.match(/["“”]/g) || []).length;
        if (quoteMarks % 2 === 1) {
          const open = Math.max(head.lastIndexOf('"'), head.lastIndexOf('“'));
          // (The name stands in as one word first: "Ms. Marvel gains "…"" is not two sentences.)
          let grant = head.substring(0, open).replace(/["“][^"”]*["”]/g, '""');
          for (const c of candidates) grant = grant.split(c).join('~');
          const sentence = grant.substring(Math.max(grant.lastIndexOf('. '), grant.lastIndexOf('; ')) + 1);
          const namesSelf = /\bthis (?:creature|permanent|card|artifact|land|enchantment|vehicle|equipment|token|planeswalker)\b|~/i.test(sentence);
          if (!namesSelf) return match;
        }
      }
      // Capitalize at sentence boundaries (start of text or after . ! ? or newline)
      const trimmedBefore = before.trimEnd();
      return trimmedBefore.length === 0 || /[.!?\n]$/.test(trimmedBefore) ? selfWord.charAt(0).toUpperCase() + selfWord.slice(1) : selfWord;
    });
  }
  return result;
}

/* Each word after the dash is a subtype, but for the creature types of several words (CR 205.3b:
   Time Lord, and any Scryfall adds), which are found in the lists. */
function _splitSubtypes(text, phrases) {
  const words = String(text).match(/\S+/g) || [];
  const known = phrases || _subtypeForms().phrases;
  if (!known.length) return words;
  const out = [];
  for (let i = 0; i < words.length; i++) {
    const type = known.find(t => t.split(' ').every((w, j) => words[i + j] === w));
    out.push(type || words[i]);
    if (type) i += type.split(' ').length - 1;
  }
  return out;
}

function parseTypeLine(typeLine) {
  const supertypeWords = ['Basic', 'Legendary', 'Snow', 'World', 'Ongoing'];
  // For multi-face type lines (e.g. "Enchantment — Room // Enchantment — Room"),
  // parse only the first face's type line (or the combined if no //)
  const effectiveTypeLine = typeLine.includes(' // ') ? typeLine.split(' // ')[0].trim() : typeLine;
  // Split on em-dash (U+2014), en-dash (U+2013), or similar separators
  const parts = effectiveTypeLine.split(/\s*[\u2014\u2013]\s*/).map(s => s.trim());
  if (parts.length === 1) {
    // Fallback: try splitting on " - " or other dash-like chars
    const fallback = effectiveTypeLine.split(/\s+[\u2014\u2013]\s+|\s+[-][-]\s+|\s+[-]\s+/).map(s => s.trim());
    if (fallback.length > 1) { parts.length = 0; parts.push(...fallback); }
  }
  const leftWords = (parts[0] || '').split(/\s+/).filter(Boolean);
  const supertypes = leftWords.filter(w => supertypeWords.includes(w));
  const types = leftWords.filter(w => !supertypeWords.includes(w) && w !== '//' && w !== 'Token');
  const subtypes = parts[1] ? _splitSubtypes(parts[1]) : [];

  // For multi-face cards, also grab types/subtypes from the second face
  if (typeLine.includes(' // ')) {
    const secondHalf = typeLine.split(' // ').slice(1).join(' // ').trim();
    const secondParts = secondHalf.split(/\s*[\u2014\u2013]\s*/).map(s => s.trim());
    const secondLeftWords = (secondParts[0] || '').split(/\s+/).filter(Boolean);
    for (const w of secondLeftWords) {
      if (supertypeWords.includes(w)) { if (!supertypes.includes(w)) supertypes.push(w); }
      else if (w !== '//' && w !== 'Token') { if (!types.includes(w)) types.push(w); }
    }
    if (secondParts[1]) {
      for (const w of _splitSubtypes(secondParts[1])) if (!subtypes.includes(w)) subtypes.push(w);
    }
  }
  return { supertypes, types, subtypes };
}

function extractAbilities(oracleText) {
  if (!oracleText) return [];
  return _stripReminderText(oracleText).split('\n').map(line => line.trim()).filter(Boolean);
}

/* CR 305.6: Basic land subtypes grant intrinsic mana abilities.
   Scryfall puts these in parentheses (reminder text) which gets stripped,
   so we re-add them based on the card's subtypes. */
function _addIntrinsicLandMana(abilities, subtypes) {
  for (const st of subtypes) {
    if (BASIC_LAND_MANA[st] && !abilities.includes(BASIC_LAND_MANA[st])) abilities.push(BASIC_LAND_MANA[st]);
  }
}
/* [END: PERMANENT] */
