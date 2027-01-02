/* ─── What a copy does (CR 707.2) ───
   A permanent that is a copy of something has the copied card's effects, not its own. The engine works out what it is a copy of in
   layer 1 (state.copied, _settleCopies in engine-bestow-mutate.js); syncCopies() then keeps those effects in Battlefield.effects like
   any card's own (each flagged _fromCopy), so every picker, pop-up and saved board finds them and a pick is kept on them. It covers
   every way of becoming a copy: Clone, Mirage Mirror's ability, Mirrorweave, Infinite Reflection, a copy of a copy.

   While it is a copy, what it had of its own is kept aside on perm._copied:
     { key, inputs, card, printed, flags, picks, durations, ts, face, made, unchosen, conditions, loyal }
   key: what it copies, in words; another key is another card, and the picks made for the old one go. printed: its own effects (but
   its COPY effect, which has the "copy…" picker, and its counters). flags / picks: what the parser and the player wrote on the
   permanent for them. conditions: which copied lines are under a condition (_noteCopiedConditions, engine-bestow-mutate.js). loyal: it
   entered as a planeswalker, with that loyalty. All of it comes back when it stops being a copy.
   Synced after every change to the board and as it is drawn (cards-durations.js, _doRenderAll), never inside an evaluation: some
   evaluate a board with an effect lifted out for a moment. The engine drops effects that no longer fit (_settleCopies), so an
   evaluation in between is right too. */

const COPY_PICK_FIELDS = ['_targetOpponentPlayerId', '_targetPlayerId', '_enchantedPlayerId', '_chosenRefPermId', '_chosenExileId', '_graveyardEnchant', 'cdaUserValue'];
// Notes about the lines a card prints: a copy's abilities are not its printed ones.
const COPY_LINE_NOTES = new Set(['_conditionalAbilityIndices', '_conditionalAbilityConditions', '_cdaAbilities']);
/* What the parser writes on the permanent whose text it reads. */
const _isParserNote = (k) => PARSER_PERM_FLAGS.has(k) || /^additionalCostLabel\d*$/.test(k);
/* What the parser found to ask with Yes / No on a permanent (or a view of it): [{ slot, label }]. */
function _questionsOn(perm) {
  return Array.from({ length: MAX_BRANCH_TOGGLES }, (_, i) => ({ slot: i + 1, label: perm['additionalCostLabel' + (i ? i + 1 : '')] })).filter(q => q.label);
}
const _isCopyFlag = (k) => (PARSER_PERM_FLAGS.has(k) && !COPY_LINE_NOTES.has(k)) || /^additionalCostLabel\d*$/.test(k);

/* Choices and levels. The copied card's "as this enters, choose …" is asked of the copy, never copied (CR 707.6), and its Class, leveler
   and station lines go by the copy's own level (717.2) or counters. The permanent's own are set aside meanwhile (rec.face), so the boxes,
   the level buttons and the setters all work on the copy's.
   rec.made: what was chosen, by what made it a copy ({ by: { key, values } }). A Clone that a Mirrorweave turns into another card has its
   own choice again afterwards, and a choice made for one is never used for the other (607.5a, 707.7).
   A permanent that only becomes a copy never entered as that card: no choice was made, so what refers to it does nothing (607.5a);
   rec.unchosen names those choices for its row. A Class level is the permanent's own and stays on it whatever it is (717.2b), and so do
   the doors it has unlocked (perm.roomLocked, 709.5c), but a permanent that enters as a copy of a Room has none open (709.5d). */
const COPY_FACE_FIELDS = [...FACE_CHOICE_KEYS.flat(), 'abilityChoiceCount', 'abilityChoices', 'originalOracleText', 'originalCard',
  'chosenPlayerNotYou', 'oracleCounterTypes', '_classLevelThresholds', '_levelerData', '_spacecraftData', '_sideData', 'formChoices', 'optionChoice', 'cardNameCount'];
const CHOICE_WORDS = { chosenCreatureType: 'creature type', chosenCardName: 'card name', chosenColor: 'color', chosenLandType: 'land type',
  chosenAbilities: 'abilities', chosenCardType: 'card type', chosenSide: 'side', chosenParity: 'quality', chosenPlayerId: 'player', chosenForm: 'power and toughness' };

/* A permanent's own choices and level data, whatever it is a copy of. */
function _ownFace(perm) { return (perm._copied && perm._copied.face) || perm; }

function _takeFace(perm) {
  const face = {};
  for (const k of COPY_FACE_FIELDS) if (perm[k] !== undefined) { face[k] = perm[k]; delete perm[k]; }
  return face;
}

/* Whether a permanent entered as the copy it is: through its own "enter as a copy of …", or "As this artifact enters, you may have it
   become a copy of …" (Cursed Mirror), or as a copy token. Any other copy effect finds it on the battlefield. */
function _enteredAsCopy(perm, by) {
  return by === perm.id && !Battlefield.effects.some(e => e.sourceId === by && e.type === EFFECT_TYPE.COPY && e.params && e.params.copyFromExiledCard);
}

/* The Class, leveler or station data of the copied text, whose lines are `lines` (reminder text is no line of a level). */
function _copiedLevels(copied, lines) {
  const face = { printedAbilities: lines.map(l => _stripReminderText(l)), printedPower: copied.power, printedToughness: copied.toughness, oracleCounterTypes: [] };
  _setFaceMechanics(face, { oracle_text: copied.oracleText }, copied);
  return face;
}

/* The copied text's "choose …" sentences a copy gets to make. `asked`: those it makes (as it enters, if it entered as the copy; whenever
   an ability of it says so); `missed`: those no choice was or will be made for. */
function _copiedChoices(copied) {
  const asked = [], missed = [];
  for (const line of _stripReminderText(copied.oracleText).split('\n')) {
    // ("As this creature enters, flip a coin. If the coin comes up heads, …", Molten Sentry: one choice.)
    for (const s of line.replace(/\bflip a coin\. If /, 'flip a coin\x01 If ').replace(/\. (?=If it comes up tails)/, '\x01 ').match(/[^.]+\.?/g) || []) {
      // (Made while casting it, before the game, or as it transforms: Caller of the Hunt, Clara Oswald, Shinryu. No copy does any of them.)
      const never = /\bas an additional cost to cast\b|\bbefore the game begins\b|^\s*as this \w+ transforms\b/i.test(s);
      // ("When this artifact enters, draw a card, then choose a color" - Puca's Eye - triggers only for one that enters.)
      const entering = /^\s*(?:as|when this \w+)\b[^,]*\benters?\b/i.test(s);
      (never || (entering && !copied.entered) ? missed : asked).push(s);
    }
    asked.push('\n');
  }
  // (The "• word — …" lines and "the chosen player" tell what a choice is for, so the whole text goes with the sentence.)
  const flags = (text) => { const o = {}; Battlefield._setFaceChoices(o, null, text.replace(/\x01/g, '.'), copied.oracleText); if (o.formChoices?.[0].cast) { delete o.needsChosenForm; delete o.formChoices; } return o; };   // (Prototype is part of what is copied.)
  const choices = flags(asked.join('')), not = flags(missed.join('\n'));
  return { choices, unchosen: FACE_CHOICE_KEYS.filter(([needs]) => not[needs] && !choices[needs]).map(([, value]) => CHOICE_WORDS[value] || not.optionChoice.label.toLowerCase()) };
}

function _copiedKey(copied) {
  return JSON.stringify([copied.name, copied.supertypes, copied.types, copied.subtypes, copied.oracleText, copied.colors, copied.power, copied.toughness]);
}

/* Which Room it is a copy of ('' for any other card): its key also goes by the doors open. */
function _copiedRoom(copied) { return copied.room ? copied.name : ''; }

/* An attachment noted by the Equip pop-up or a fired "attach it to …", not an effect of the card's text. */
function _isAttachmentNote(e) { return !!(e._isEquipTargetEff || e._isAttachHolder); }

/* Its own copy effect, and what it has only while it is that copy ("If you do, it gains haste"). */
function _isAboutCopying(e) { return e.type === EFFECT_TYPE.COPY || !!(e.asLongAsCondition && e.asLongAsCondition._whileCopy); }

/* The effects of the card a permanent is a copy of. It is read as that card added fresh would be; what the parser writes on the
   permanent lands on the view returned with them, and the rest of the permanent is read live through it. conditions: its lines under a
   condition. text: the copied text as layer 3 changed it, if it did. */
function _parseCopied(perm, copied, text) {
  // (Without reminder text, as a card's own lines are read; and with the choices made for it written in, once it holds them.)
  const chooser = perm._copied && perm._copied.key === _copiedKey(copied) && perm._copied.by === copied.by ? perm : {};
  const printed = _stripReminderText(text === undefined ? copied.oracleText : text);
  const levels = _copiedLevels(copied, _textLines(printed));
  const oracleText = _stripReminderText(Battlefield._writeChoices(chooser, printed));
  const view = Object.create(perm);
  for (const k in perm) if (_isParserNote(k)) view[k] = undefined;
  Object.assign(view, {
    printedTypes: copied.types, printedSupertypes: copied.supertypes, printedSubtypes: copied.subtypes,
    printedPower: copied.power, printedToughness: copied.toughness, printedAbilities: _textLines(printed), oracleText,
    _sagaChapterThresholds: undefined, _classLevelThresholds: levels._classLevelThresholds, _levelerData: levels._levelerData,
    _spacecraftData: levels._spacecraftData, _sideData: levels._sideData,
  });
  const card = {
    name: copied.name, oracle_text: oracleText, _withReminders: copied.oracleText, colors: copied.colors, cmc: copied.manaValue, mana_cost: copied.manaCost,
    type_line: [...copied.supertypes, ...copied.types].join(' ') + (copied.subtypes.length ? ' \u2014 ' + copied.subtypes.join(' ') : ''),
  };
  // (Its chapters wait for this permanent's own lore counters. Its COPY effect is layer 1's, already applied.)
  const wasChosen = TypeCatalog.chosenType;
  TypeCatalog.chosenType = chooser.chosenCreatureType || null;
  let effects;
  try { effects = parseCardEffects(view, card, { isSaga: copied.subtypes.includes('Saga') }).filter(e => e.type !== EFFECT_TYPE.COPY); }
  finally { TypeCatalog.chosenType = wasChosen; }
  // (Protection from a choice it will never make is no protection: Serra's Emissary, CR 607.5a.)
  if (chooser === perm && perm._copied.unchosen.length) effects = effects.filter(e => !(e.type === EFFECT_TYPE.ADD_ABILITY && /^(?:protection|hexproof) from (?:each mana value of )?the chosen\b/i.test((e.params && e.params.ability) || '')));
  if (chooser === perm) effects.push(...Battlefield._chosenNameEffects(perm));
  for (const e of effects) {
    e.id = e.id + '_copied';
    e._fromCopy = true;
    e._reparsedEffect = true;   // _effectiveSourceId: the source is right as it is
  }
  // Its lines under a condition, by their place in the printed text. (A line that only asks for a choice is gone once it is made: Roaming Throne.)
  const conditions = new Map(), noted = view._conditionalAbilityConditions;
  let read = 0;
  if (noted) view.printedAbilities.forEach((line, i) => {
    if (!_stripReminderText(Battlefield._writeChoices(chooser, line))) return;
    if (noted.has(read)) conditions.set(i, noted.get(read));
    read++;
  });
  return { effects, view, conditions };
}

/* Give a second reading of the same text the picks made on the first: its effects come in the same order. Returns whether they did, so that
   every pick was carried over. */
function _carryCopyPicks(from, to) {
  const PLAYERS = ['_targetOpponentPlayerId', '_targetPlayerId', '_enchantedPlayerId'];
  const give = (e, n) => {
    for (const k of ['targetId', 'disabled', ...PLAYERS]) if (e[k] !== undefined) n[k] = e[k];
    // ("Up to X target creatures" with a smaller X: no more picks than that.)
    if (e.targetIds) n.targetIds = e.targetIds.slice(0, n.maxTargets > 1 ? n.maxTargets : undefined);
    for (const k of ['newController', 'refPermId', 'exchangeTargetA', 'exchangeTargetB', 'exchangeTargetId', 'chosenColor', 'graveyardCard', 'replacements', 'attachedIds']) {
      if (e.params && n.params && e.params[k] != null) n.params[k] = e.params[k];
    }
    n.timestamp = e.timestamp;
  };
  if (from.length === to.length && from.every((e, i) => e.type === to[i].type && e.scope === to[i].scope)) {
    from.forEach((e, i) => give(e, to[i]));
    return true;
  }
  // Not the same effects: "gets +X/+X and gains hexproof" has one more once X is a number (Tyvar's Stand), and a choice made after an Aura was
  // attached can give it others (Phantasmal Terrain). Those of a kind are paired in order; any other effect on a target gets the pick of the
  // same target.
  const choice = (e) => (e._targetSlot === undefined ? '' : e._targetSlot) + '|' + (e.modalModeIndex === undefined ? '' : e.modalModeIndex);
  const kind = (e) => e.type + '|' + e.scope + '|' + !!e.selfTarget + '|' + choice(e), left = from.slice();
  const picked = from.filter(e => e.scope === 'targeted' && !e.selfTarget && !_isAttachmentNote(e) && (e.targetId || (e.targetIds || []).length));
  for (const n of to) {
    const at = left.findIndex(e => kind(e) === kind(n));
    if (at >= 0) give(left.splice(at, 1)[0], n);
    else if (n.scope === 'targeted' && !n.selfTarget) {
      const e = picked.find(o => choice(o) === choice(n));
      if (e) { n.targetId = e.targetId; if (e.targetIds) n.targetIds = e.targetIds.slice(0, n.maxTargets > 1 ? n.maxTargets : undefined); n.timestamp = e.timestamp; }
    }
  }
  Battlefield._carryModalModes(from, to);
  return false;
}

Object.assign(Battlefield, {
  /* Bring every copy's effects in line with what it is a copy of now. Returns the ids of the permanents that changed.
     opts.restoring: a board is being rebuilt, whose saved picks are put back afterwards. */
  syncCopies(opts = {}) {
    const changed = new Set();
    if ((this._restoringBoard && !opts.restoring) || this._syncingCopies) return changed;
    const copying = (e) => e.type === EFFECT_TYPE.COPY && e.params &&
      (e.params.copySource || e.params.copyFromLinkedCard || e.params.copyFromExiledCard);
    if (!this.permanents.some(p => p._copied) && !this.effects.some(copying)) return changed;
    this._syncingCopies = true;
    try {
      // What one copy does may change what another is a copy of, so until nothing changes.
      for (let pass = 0; pass < 10; pass++) {
        const states = this.getAllFinalStates();
        let any = false;
        for (const perm of [...this.permanents]) {
          // (A phased-out permanent has no state to read: it stays what it was.)
          if (perm.isManualEffect || perm.isSpell || perm.isEmblem || perm.phasedOut || !states.get(perm.id)) continue;
          const copied = states.get(perm.id).copied || null;
          if (copied ? this._becomeCopy(perm, copied, opts) : perm._copied && this._endCopy(perm)) { any = true; changed.add(perm.id); }
        }
        if (!any) break;
        this._invalidate();
      }
    } finally { this._syncingCopies = false; }
    return changed;
  },

  /* The fired ability a permanent is a copy through ("{2}: This artifact becomes a copy of target …" - Mirage Mirror), or null: its row
     has the "copy…" picker, so the pickers of the copied card are shown there too, though the picks are the permanent's. Not a copy made by a spell or ability of another permanent: that one shows its own. */
  copyRowOf(permId) {
    const perm = this.getPermById(permId);
    if (!perm || !perm._copied) return null;
    const rows = this.effects.filter(e => e.type === EFFECT_TYPE.COPY && e.sourceId !== permId && e.targetId === permId && e.params &&
      e.params.copySource && !e.params.massCopy && !e.params.copiesAbilitySource && (this.getPermById(e.sourceId) || {}).abilitySourceId === permId);
    return rows.length ? rows.sort((a, b) => b.timestamp - a.timestamp)[0].sourceId : null;
  },
  /* Whose card pickers a row shows: a permanent id (its own, or that of the permanent that is a copy through it), or null. */
  pickHolderOf(rowId) {
    if (this.copyRowOf(rowId)) return null;
    const row = this.getPermById(rowId);
    return row && row.abilitySourceId && this.copyRowOf(row.abilitySourceId) === rowId ? row.abilitySourceId : rowId;
  },

  /* The loyalty counters a permanent enters with (none where they can't be put on it, CR 614.17d: Solemnity). */
  _setLoyalty(perm, n) {
    if (n && this.counterStop(perm.id, 'loyalty')) n = 0;
    if (n) {
      perm.counters.loyalty = n;
      perm.counterTimestamps.loyalty = perm.timestamp;
    } else {
      delete perm.counters.loyalty;
      delete perm.counterTimestamps.loyalty;
    }
    this._invalidate();
  },

  /* The effects a permanent has of its own beside a copy's: not its COPY effect, nor its counters. */
  _ownEffectsBesideCopy(perm) {
    return this.effects.filter(e => e.sourceId === perm.id && !e._fromCopy && !e._isCounterEffect && !_isAboutCopying(e));
  },

  /* The choices it holds as the copy it is now. */
  _choiceValues(perm) {
    const values = {};
    for (const [needs, value] of FACE_CHOICE_KEYS) if (perm[needs] && perm[value]) values[value] = perm[value];
    return values;
  },

  /* What a copy chose, for the saved board: [{ by, values }] (by: rec.made), or undefined when there is nothing to keep. */
  _copyChoicesOf(perm) {
    const rec = perm._copied;
    // (Phased out as the board was restored: not a copy again yet.)
    if (!rec) return perm._savedCopyChoices && perm._savedCopyChoices.length ? perm._savedCopyChoices.map(c => ({ by: c.by, values: { ...c.values } })) : undefined;
    const out = Object.keys(rec.made).filter(by => this.getPermById(by))
      .map(by => ({ by, values: by === rec.by ? this._choiceValues(perm) : { ...rec.made[by].values } }))
      // (Kept for a phased-out one even with nothing chosen: it is a copy again only once it phases in, and does not enter then.)
      .filter(c => c.by !== rec.by || Object.keys(c.values).length || perm.phasedOut);
    return out.length ? out : undefined;
  },

  /* For the row of a copy: the choices it never made (CR 607.5a), or ''. */
  copyChoiceNote(permId) {
    const perm = this.getPermById(permId), not = (perm && perm._copied && perm._copied.unchosen) || [];
    if (!not.length) return '';
    return `No ${not.join(' or ')} ${not.length === 1 && not[0] === 'abilities' ? 'were' : 'was'} chosen: ${
      perm._copied.entered ? 'a copy does not make that choice' : 'it became a copy after it entered'}.`;
  },

  /* Run a change to a permanent's own card (turned over, X typed again) on its own choices and levels, not the copy's. */
  _onOwnFace(perm, change) {
    const rec = perm._copied, copys = _takeFace(perm), level = perm.classLevel;
    Object.assign(perm, rec.face);
    perm._copied = null;
    try { return change(); } finally {
      rec.face = _takeFace(perm);
      Object.assign(perm, copys);
      if (level != null) perm.classLevel = level;
      perm._copied = rec;
    }
  },

  /* A Room's own text and effects, by its open doors, while it is a copy of another Room: what comes back when the copying ends. */
  _setAsideRoom(perm) {
    const rec = perm._copied, all = this.effects, flags = {};
    for (const k of Object.keys(perm)) if (_isCopyFlag(k)) { flags[k] = perm[k]; delete perm[k]; }
    this._onOwnFace(perm, () => this._applyRoomLocks(perm));
    rec.printed = this._ownEffectsBesideCopy(perm);
    rec.flags = {};
    for (const k of Object.keys(perm)) if (_isCopyFlag(k)) { rec.flags[k] = perm[k]; delete perm[k]; }
    Object.assign(perm, flags);
    this.effects = all;
  },

  /* What a permanent is attached to as it becomes a copy or stops being one: it stays there, as a copy takes only copiable values
     (CR 707.2). */
  _hostOf(perm) {
    if (this.getBestowTarget(perm.id)) return null;
    const subtypes = perm._copied ? perm._copied.card.subtypes : perm.printedSubtypes || [];
    const own = this.effects.filter(e => e.sourceId === perm.id && e.targetId);
    return subtypes.some(s => ATTACHING_SUBTYPES.includes(s)) || own.some(_isAttachmentNote) ? this._attachedTargetOf(perm.id) : null;
  },
  /* Its effects as the card it is now, on what it was attached to. One that is no Aura, Equipment or Fortification now keeps only a tracker, by
     which the state-based actions take it off (CR 704.5p); so it does not come back on when the copying ends. */
  _keepHost(perm, host, subtypes) {
    const attaches = subtypes.some(s => ATTACHING_SUBTYPES.includes(s));
    for (const e of this.effects) {
      if (e.sourceId === perm.id && e.scope === 'targeted' && !e.selfTarget && !e._isCounterEffect && !_isAboutCopying(e) && !_chaptersOfEffect(e)) e.targetId = attaches ? host : null;
    }
    if (host && !(attaches && subtypes.includes('Aura'))) this._ensureEquipTracker(perm.id).targetId = host;
  },

  _becomeCopy(perm, copied, { restoring } = {}) {
    const was = perm._copied, key = _copiedKey(copied);
    const inputsOf = () => JSON.stringify([this._choiceValues(perm), perm.chosenColor || null, perm._chosenExileId || null, perm.controller || null, copied.by]);
    const inputs = inputsOf();
    // (The card's own text read again under the copy, for a new choice: those effects are set aside in place of the old.)
    const own = this._ownEffectsBesideCopy(perm).filter(e => !((was || restoring) && _isAttachmentNote(e)));
    if (was && was.key === key && was.inputs === inputs && !own.length && (was.count === 0 || this.effects.some(e => e.sourceId === perm.id && e._fromCopy))) return false;
    const sameCard = !!was && was.key === key;
    // (Another card chosen for one that enters as a copy: another permanent, attached to nothing yet.)
    const host = restoring || sameCard || copied.entered && !(was && was.by !== copied.by) ? null : this._hostOf(perm);
    const player = restoring || sameCard || copied.entered ? null : perm._enchantedPlayerId;
    const old = this.effects.filter(e => e.sourceId === perm.id && e._fromCopy);
    const rec = was || { printed: [], flags: {}, picks: {}, durations: this._durationRegistry.get(perm.id), notes: perm._durations, ts: perm.timestamp, made: {} };
    if (own.length || !was) {
      // (A pick a restore put on them before the permanent was a copy again was the copy's.)
      if (restoring) for (const e of own) { if (e.targetId) e.targetId = null; if (e.targetIds) e.targetIds = []; }
      rec.printed = own;
      rec.ts = perm.timestamp;
    }
    if (!was) for (const k of Object.keys(perm)) if (_isCopyFlag(k)) rec.flags[k] = perm[k];
    for (const k of Object.keys(perm)) if (_isCopyFlag(k)) delete perm[k];
    if (!sameCard) {
      if (!restoring) this._dropCopyPicks(perm, was ? null : rec.picks);
      this._durationRegistry.delete(perm.id);
      if (!restoring) delete perm._durations;
    }
    // The copied card's choices and levels, in place of its own or of those of the copy it was.
    if (was) {
      rec.made[was.by] = { key: was.key, values: this._choiceValues(perm), room: _copiedRoom(was.card) };
      _takeFace(perm);
    } else {
      rec.face = _takeFace(perm);
      for (const c of perm._savedCopyChoices || []) rec.made[c.by] = { key: null, values: c.values };   // (key null: of the board as it was saved)
      delete perm._savedCopyChoices;
    }
    // (Another Room entered, not the one whose doors are open.)
    const before = rec.made[copied.by];
    if (copied.entered && !restoring && !(before && (before.key === null || before.room === _copiedRoom(copied)))) delete perm.roomLocked;
    const mine = rec.made[copied.by] && [key, null].includes(rec.made[copied.by].key) ? rec.made[copied.by].values : null;
    // (Another card entered: its level is its own, CR 717.2d.)
    if (copied.entered && !mine && !restoring) delete perm.classLevel;
    const { choices, unchosen } = _copiedChoices(copied);
    const levels = _copiedLevels(copied, _textLines(_stripReminderText(copied.oracleText)));
    Object.assign(perm, choices);
    if (choices.originalOracleText !== undefined) perm.originalOracleText = copied.oracleText;
    for (const k of ['_classLevelThresholds', '_levelerData', '_spacecraftData', '_sideData']) if (levels[k]) perm[k] = levels[k];
    perm.oracleCounterTypes = [...new Set([...rec.face.oracleCounterTypes || [], ..._extractOracleCounterTypes(copied.oracleText, copied.subtypes, copied.types), ...levels.oracleCounterTypes])];
    for (const [needs, value] of FACE_CHOICE_KEYS) if (perm[needs] && mine?.[value]) perm[value] = mine[value];
    rec.made[copied.by] = { key, values: this._choiceValues(perm), room: _copiedRoom(copied) };
    perm._copied = Object.assign(rec, { key, card: copied, by: copied.by, entered: copied.entered, unchosen });
    const gone = new Set([...own, ...old]);
    this.effects = this.effects.filter(e => !gone.has(e) && !(e.sourceId === perm.id && was && !sameCard && _isAttachmentNote(e)));
    const { effects, view, conditions } = _parseCopied(perm, copied);
    for (const k of Object.keys(view)) if (_isCopyFlag(k) && view[k] !== undefined) perm[k] = view[k];
    if (sameCard) _carryCopyPicks(old, effects);
    this.effects.push(...effects);
    if (host) this._keepHost(perm, host, copied.subtypes || []);
    if (player && perm._isEnchantPlayer) this.setEnchantedPlayer(perm.id, player);
    this._stampChapters(perm);
    Object.assign(rec, { inputs: inputsOf(), count: effects.length, conditions });
    this._invalidate();
    // It entered as a planeswalker, with the loyalty printed on that card (CR 306.5b, 707.5): once, as addPermanent does for the card itself.
    if (copied.entered) {
      if (!mine && !restoring && (rec.loyal || copied.loyalty)) this._setLoyalty(perm, copied.loyalty);
      rec.loyal = copied.loyalty > 0;
    }
    return true;
  },

  _endCopy(perm) {
    // (One that entered as the copy, its pick taken back, never was that card, so it was attached to nothing.)
    const rec = perm._copied, host = rec.entered ? null : this._hostOf(perm), player = perm._enchantedPlayerId;
    // (Turned over, or read again, while a copy: those effects are its own now, not the ones set aside.)
    const own = this._ownEffectsBesideCopy(perm).filter(e => !_isAttachmentNote(e));
    this.effects = this.effects.filter(e => e.sourceId !== perm.id || own.includes(e) || e._isCounterEffect || _isAboutCopying(e));
    this._dropCopyPicks(perm, null);
    _takeFace(perm);
    Object.assign(perm, rec.face);
    // (It never was that card: CR 717.2b is of one that was.)
    if (rec.entered) { delete perm.classLevel; delete perm.roomLocked; }
    if (rec.loyal) this._setLoyalty(perm, 0);
    // (Nor has it the ones set aside once it is face down, CR 708.2: Ixidor under a Mirrorweave got its own +1/+1 back.)
    if (!own.length && perm.isFaceDown) {
      for (const k of Object.keys(perm)) if (_isCopyFlag(k)) delete perm[k];
    } else if (!own.length) {
      for (const k of Object.keys(perm)) if (_isCopyFlag(k)) delete perm[k];
      Object.assign(perm, rec.flags, rec.picks);
      for (const e of rec.printed) {
        if (perm.timestamp !== rec.ts) e.timestamp = perm.timestamp;
        if (e.targetId && !this.getPermById(e.targetId)) e.targetId = null;
      }
      this.effects.push(...rec.printed);
      this._durationRegistry.delete(perm.id);
      delete perm._durations;
      if (rec.durations) this._durationRegistry.set(perm.id, rec.durations);
      if (rec.notes) perm._durations = rec.notes;
      if ((perm.printedSubtypes || []).some(s => ATTACHING_SUBTYPES.includes(s))) this._keepHost(perm, host, perm.printedSubtypes);
      else if (host) this._keepHost(perm, host, []);
      if (perm._isEnchantPlayer && rec.flags._isEnchantPlayer) this.setEnchantedPlayer(perm.id, player || null);
    }
    delete perm._copied;
    this._invalidate();
    return true;
  },

  /* The picks a permanent holds for the card it no longer is; kept in `keep` when they are for its own text. What a chapter of the old
     card phased out stays out, but is no longer its pick (CR 702.26). */
  _dropCopyPicks(perm, keep) {
    for (const k of COPY_PICK_FIELDS) {
      if (perm[k] == null) continue;
      if (keep) keep[k] = perm[k];
      perm[k] = null;
    }
    const byGroup = new Set((perm._phasedChapters || []).flatMap(r => r.ids));
    for (const p of this.permanents) if (p.phasedOut && p.phasedOutBy === perm.id && !byGroup.has(p.id)) p.phasedOutBy = null;
  },
});

/* What changes a permanent's own card while it is a copy works on what was set aside. */
for (const name of ['flipCard', 'switchSplitFace', 'setFaceDown', 'setXValue']) {
  const act = Battlefield[name];
  if (typeof act !== 'function') throw new Error('No Battlefield method: ' + name);
  Battlefield[name] = function (id, ...args) {
    const perm = this.getPermById(id);
    return perm && perm._copied ? this._onOwnFace(perm, () => act.call(this, id, ...args)) : act.call(this, id, ...args);
  };
}

/* What follows "as a copy of …, except" (CR 707.9), part by part, as the params of the COPY effect. `text` starts after "except" and runs on
   to whatever comes after it; a quoted ability may hold periods. Parts: a name, "is …" (types, colours, a size, "in addition to its other …"
   or instead of them, "with <abilities>"), "isn't …", "has …" (keywords with their number or cost, quotes, "this ability", its other
   abilities, no mana cost), "loses all other card types", "doesn't copy that creature's color". Counters it enters with are put on by hand.
   An "if …," before a part holds for all the parts after it, one behind a part for that part alone: those go in copyIf, judged as the copy is
   made (_copyExceptions). Every word of a type list that is no other word is a subtype, so no type is named here. */
const _CX_SUBJECT = "(?:it|he|she|they|(?:this|that) [a-z]+|the (?:token|copy)|those [a-z]+|(?:up to one )?(?:other )?target [\\w-]+)";
const _CX_VERB = '(?:is|has|have|gains?|loses?|enters?|does)';
function parseCopyExceptions(text, permanent, card) {
  const quotes = [], out = {};
  const held = text.replace(/"([^"]*)"/g, (_, q) => '\u0001' + (quotes.push(q.trim()) - 1) + '\u0001')
    .replace(/\n[^]*$/, '').replace(/\.(?:\s[^]*)?$/, '').replace(/\u2019/g, "'")
    .replace(new RegExp('\\b(' + _CX_SUBJECT + ")'s\\b(?! (?:colou?r|power|name|other|toughness))", 'gi'), '$1 is')
    .replace(/\b(is|are|does|do)n't\b/gi, '$1 not').replace(/\bare\b/g, 'is').trim();
  const parts = held.replace(/(^|,\s+(?:and,?\s+)?|\s+and,?\s+)if ([^,]+),\s+/gi, '$1if $2\u0002').split(new RegExp(',?\\s+and,?\\s+(?=(?:if [^\u0002]+\u0002)?(?:' + _CX_SUBJECT + '\\s+)?' + _CX_VERB + '\\b|(?:its|his|her|their) (?:name|power)\\b)' +
    '|,\\s+(?=(?:if [^\u0002]+\u0002)?(?:' + _CX_SUBJECT + '\\s+)?' + _CX_VERB + '\\b|(?:its|his|her|their) (?:name|power)\\b)', 'i'));
  const into = (P, key, v) => { if (!(P[key] ||= []).includes(v)) P[key].push(v); };
  let ahead = null;
  for (let part of parts) {
    const lead = part.match(/^if ([^\u0002]+)\u0002/i);
    if (lead) { ahead = lead[1]; part = part.slice(lead[0].length); }
    const own = part.match(/\s+if (.+)$/i);
    if (own) part = part.slice(0, own.index);
    const when = [ahead, own && own[1]].filter(Boolean).map(_copyConditionOf), P = {};
    part = part.replace(new RegExp('^' + _CX_SUBJECT + '\\s+(?=' + _CX_VERB + '\\b)', 'i'), '').trim();
    _readCopyException(part, P, into, quotes, permanent, card);
    if (!Object.keys(P).length) continue;
    if (when.length) (out.copyIf ||= []).push({ when, params: P });
    else for (const [k, v] of Object.entries(P)) Array.isArray(v) ? v.forEach(x => into(out, k, x)) : (out[k] = v);
  }
  return out;
}

const _CX_TYPES = { artifact: 'Artifact', creature: 'Creature', enchantment: 'Enchantment', land: 'Land', planeswalker: 'Planeswalker', battle: 'Battle' };
const _CX_SUPERTYPES = { legendary: 'Legendary', basic: 'Basic', snow: 'Snow', world: 'World' };
function _readCopyException(part, P, into, quotes, permanent, card) {
  const cap = (w) => w.charAt(0).toUpperCase() + w.slice(1);
  let m;
  const has = (list) => {
    for (const item of list.split(/,\s*(?:and\s+)?|\s+and\s+/).map(x => x.trim()).filter(Boolean)) {
      const q = item.match(/^\u0001(\d+)\u0001$/);
      if (q) into(P, 'addAbilities', quotes[q[1]]);
      else if (/^no mana cost$/i.test(item)) P.noManaCost = true;
      // (On a fired ability, its whole text with its cost or condition.)
      else if (/^this ability$/i.test(item)) { if (permanent.abilityFullText) into(P, 'addAbilities', permanent.abilityFullText); }
      else if (/\bother abilities$/i.test(item)) {
        for (const l of _textLines(_stripReminderText(card.oracle_text || ''))) if (!/enters?\s+(?:the battlefield\s+)?(?:tapped\s+)?as\s+a\s+copy\s+of/i.test(l)) into(P, 'addAbilities', l);
      } else if (/^[a-z][a-z' -]*?(?: \d+| (?:\{[^}]+\})+| from .+)?$/i.test(item) && !/\bcounters?\b/i.test(item)) into(P, 'addAbilities', cap(item));
    }
  };
  if (/^(?:its|his|her|their) name is\b/i.test(part)) P.keepName = true;
  else if ((m = part.match(/^(?:its|his|her|their) power and toughness is (?:(\d+)\/(\d+)|equal to this [a-z]+'s power and toughness)$/i))) {
    if (m[1]) P.setPT = { power: Number(m[1]), toughness: Number(m[2]) };
    else P.keepPT = true;
  } else if (/^does not copy that [a-z]+'s colou?r$/i.test(part)) P.keepColors = true;
  else if (/^loses all other card types$/i.test(part)) P.onlyNamedTypes = true;
  else if ((m = part.match(/^(?:has|have|gains?)\s+(.+)$/i))) has(m[1]);
  else if ((m = part.match(/^is (not|still) (?:an? )?(\w+)$/i))) {
    const sup = _CX_SUPERTYPES[m[2].toLowerCase()], type = _CX_TYPES[m[2].toLowerCase()];
    if (sup === 'Legendary') P[/not/i.test(m[1]) ? 'notLegendary' : 'keepLegendary'] = true;
    else if (/not/i.test(m[1])) { if (sup || type) into(P, 'removeTypes', sup || type); } else if (sup || type) into(P, sup ? 'addSupertypes' : 'addTypes', sup || type);
  } else if (/^is the colou?rs? of your choice in addition to\b/i.test(part)) P.addColorsOfChoice = true;
  else if ((m = part.match(/^is (also )?(?:an? )?(.+?)( in addition to (?:its|his|her|their) other (.+))?$/i))) {
    let body = m[2];
    const added = !!(m[1] || m[3]), addsColors = /\bcolou?rs?\b/i.test(m[4] || ''), types = [], subs = [], sups = [], colors = [];
    const w = body.match(/\s+with\s+(.+)$/i);
    if (w) { has(w[1]); body = body.slice(0, w.index); }
    body = body.replace(/\b(\d+)\/(\d+)\b/, (_, p, t) => { P.setPT = { power: Number(p), toughness: Number(t) }; return ' '; });
    const rest = [];
    for (const word of body.split(/[\s,]+/).filter(x => x && !/^(?:and|an?)$/i.test(x))) {
      const lw = word.toLowerCase();
      if (_CX_SUPERTYPES[lw]) sups.push(_CX_SUPERTYPES[lw]);
      else if (_CX_TYPES[lw]) types.push(_CX_TYPES[lw]);
      else if (COLOR_NAMES[lw]) colors.push(COLOR_NAMES[lw]);
      else rest.push(cap(word));
    }
    subs.push(..._splitSubtypes(rest.join(' ')));
    sups.forEach(x => into(P, 'addSupertypes', x));
    colors.forEach(x => into(P, addsColors ? 'addColors' : 'setColors', x));
    if (!types.length && !subs.length) return;
    if (added) { types.forEach(x => into(P, 'addTypes', x)); subs.forEach(x => into(P, 'addSubtypes', x)); }
    else { if (types.length) P.setTypes = types; if (subs.length) P.setSubtypes = subs; }
  }
}
// The "if …" of an exception, as data: "it's a creature", "that creature doesn't have vanishing", "this creature was embalmed".
function _copyConditionOf(words) {
  let m;
  if ((m = words.match(/^(?:it|this \w+|that \w+|target \w+)(?:'s| is) an? (\w+)$/i)) && _CX_TYPES[m[1].toLowerCase()]) return { is: _CX_TYPES[m[1].toLowerCase()] };
  if ((m = words.match(/^that \w+ does(?: not|n't) have ([\w ]+)$/i))) return { without: m[1].toLowerCase() };
  if ((m = words.match(/^this \w+ was (\w+)$/i))) return { was: m[1].toLowerCase() };
  return { unread: words };
}
/* The exceptions that hold for this copy: those behind no "if", and those whose "if" is so. `src` the copied card, `types` what the copy is. */
function _copyExceptions(P, src, types, perm) {
  if (!P.copyIf) return P;
  const out = { ...P };
  const holds = (c) => c.is ? types.includes(c.is) || (P.addTypes || []).includes(c.is)
    : c.without ? !_abilityLines(_stripReminderText(src.oracle_text || '')).some(a => _isAbilityNamed(a, c.without))
      // (An embalmed card is a token copy of itself, CR 702.128a.)
      : c.was ? !!perm && !!perm.isToken && !!(perm.printedAbilities || []).some(a => _isAbilityNamed(a, c.was.replace(/ed$/, ''))) : false;
  for (const { when, params } of P.copyIf) if (when.every(holds)) for (const [k, v] of Object.entries(params)) out[k] = Array.isArray(v) ? [...new Set([...(out[k] || []), ...v])] : v;
  return out;
}

/* ─── What a copy looks like ───
   A copy is shown as the card it copies (Conor, 2027-01-01), with "Copy" on it. The copied card comes with the copy effect; a copy of a copy
   has only its values, so `picture` names the card those were printed on. It is no part of a saved board (not enumerable): after that the card
   is found by its name, on the board or on Scryfall. */
const _pictured = (card) => !!card && typeof card === 'object' && !!(card.image_uris || (card.card_faces || []).some(f => f.image_uris));
function _withPicture(copied, from) {
  return Object.defineProperty(copied, 'picture', { value: from.picture || from, enumerable: false, configurable: true });
}
const _namedCards = new Map(), _copyFaces = new WeakMap();
function _cardNamed(name) {
  const named = (c) => _pictured(c) && (c.name === name || (c.card_faces || []).some(f => f.name === name));
  const there = Battlefield.permanents.find(p => named(p.scryfallData));
  if (there) return there.scryfallData;
  // (Asked for once a visit, and only where there is a page to show it on.)
  if (name && !_namedCards.has(name) && typeof renderAll === 'function') {
    _namedCards.set(name, null);
    fetchCardByName(name).then(card => { if (named(card)) { _namedCards.set(name, card); renderAll(); } });
  }
  return _namedCards.get(name) || null;
}

/* A copy as it is drawn: { perm, state }, the permanent with the face of the copied card, and its state judged against that card, so that only
   what is not as that card prints it counts as changed. Null for what is no copy, or a copy of something that has no picture (a face-down card). */
function copyFaceOf(perm, state) {
  const from = state && state.copySource;
  if (!from || typeof from !== 'object' || perm.isFaceDown || from.faceDownPermanent) return null;
  const card = [from.picture, from].find(_pictured) || _cardNamed(from.name);
  if (!card) return null;
  const faces = card.card_faces || [], flip = card.layout === 'flip' && !_isFlipTokenPair(card);
  const face = flip ? +!!state.isFlipped : card._activeFace !== undefined ? card._activeFace : Math.max(0, faces.findIndex(f => f.name === from.name));
  if (!_copyFaces.has(card)) _copyFaces.set(card, []);
  const kept = _copyFaces.get(card);
  if (!kept[face]) {
    const ids = _permIdCounter;
    kept[face] = createPermanent(flip && card._isFaceResolved ? { ...card, _isFaceResolved: false, _activeFace: undefined } : card, 0, { faceIndex: face, suppressPrompt: true });
    _permIdCounter = ids;
  }
  const own = { ...perm };
  for (const k of Object.keys(own)) if (!COPY_OWN_FIELDS.has(k)) delete own[k];
  // (A line in which the card calls itself by name, "When Hythonia becomes monstrous", is the line the card prints.)
  const view = Object.assign(Object.create(kept[face]), own), legendary = _hasShortName(card, view);
  const key = (line) => [view.name, card.name].reduce((t, n) => _nameAsSelf(_replaceProperNounSelfRef(n, t, false, legendary), n), line).toLowerCase();
  const printed = new Map((view.printedAbilities || []).map(line => [key(line), line]));
  const asPrinted = (lines) => lines && lines.map(line => printed.get(key(line)) || line);
  return { perm: view, state: { ...state, copySource: null, abilities: asPrinted(state.abilities), allPrintedAbilities: asPrinted(state.allPrintedAbilities) } };
}
// What stays the permanent's own, whatever card it looks like
const COPY_OWN_FIELDS = new Set(['id', 'timestamp', 'owner', 'controller', 'counters', 'traits', 'tapped', 'attacking', 'blocking', 'targetId', 'label', 'classLevel', 'roomLocked',
  'isFaceDown', 'faceDownMode', 'phasedOut', 'stickers', 'chosenSide', 'abilitySourceId', '_isEnchantPlayer', '_enchantedPlayerId', 'isSpell', 'isEmblem']);

/* The picture a permanent is shown with; of a fired ability, its source's. */
function pictureOf(perm, state) {
  const source = perm.abilitySourceId && Battlefield.getPermById(perm.abilitySourceId), of = source && source.scryfallData === perm.scryfallData ? source : perm;
  const as = copyFaceOf(of, state && of === perm ? state : Battlefield.getAllFinalStates().get(of.id));
  return (as && as.perm.imageUri) || perm.imageUri;
}
