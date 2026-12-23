/* ─── What a copy does (CR 707.2) ───
   A permanent that is a copy of something has the copied card's effects, not its own. The engine works out what it is a copy of in
   layer 1 (state.copied, _settleCopies in engine-bestow-mutate.js); syncCopies() then keeps those effects in Battlefield.effects like
   any card's own (each flagged _fromCopy), so every picker, pop-up and saved board finds them and a pick is kept on them. It covers
   every way of becoming a copy: Clone, Mirage Mirror's ability, Mirrorweave, Infinite Reflection, a copy of a copy.

   While it is a copy, what it had of its own is kept aside on perm._copied:
     { key, inputs, card, printed, flags, picks, durations, ts }
   key: what it copies, in words; another key is another card, and the picks made for the old one go. printed: its own effects (but
   its COPY effect, which has the "copy…" picker, and its counters). flags / picks: what the parser and the player wrote on the
   permanent for them. All of it comes back when it stops being a copy.
   Synced after every change to the board and as it is drawn (cards-durations.js, _doRenderAll), never inside an evaluation: some
   evaluate a board with an effect lifted out for a moment. The engine drops effects that no longer fit (_settleCopies), so an
   evaluation in between is right too. */

const COPY_PICK_FIELDS = ['_targetOpponentPlayerId', '_targetPlayerId', '_enchantedPlayerId', '_chosenRefPermId', '_chosenExileId', '_graveyardEnchant', 'cdaUserValue'];
// Notes about the lines a card prints: a copy's abilities are not its printed ones.
const COPY_LINE_NOTES = new Set(['_conditionalAbilityIndices', '_conditionalAbilityConditions', '_cdaAbilities']);
const _isCopyFlag = (k) => (PARSER_PERM_FLAGS.has(k) && !COPY_LINE_NOTES.has(k)) || /^additionalCostLabel\d*$/.test(k);

function _copiedKey(copied) {
  return JSON.stringify([copied.name, copied.supertypes, copied.types, copied.subtypes, copied.oracleText, copied.colors, copied.power, copied.toughness]);
}

/* An attachment noted by the Equip pop-up or a fired "attach it to …", not an effect of the card's text. */
function _isAttachmentNote(e) { return !!(e._isEquipTargetEff || e._isAttachHolder); }

/* The effects of the card a permanent is a copy of. It is read as that card added fresh would be; what the parser writes on the
   permanent lands on the view returned with them, and the rest of the permanent is read live through it. text: the copied text as
   layer 3 changed it, if it did. */
function _parseCopied(perm, copied, text) {
  const oracleText = text === undefined ? copied.oracleText : text;
  const view = Object.create(perm);
  for (const k in perm) if (PARSER_PERM_FLAGS.has(k) || /^additionalCostLabel\d*$/.test(k)) view[k] = undefined;
  Object.assign(view, {
    printedTypes: copied.types, printedSupertypes: copied.supertypes, printedSubtypes: copied.subtypes,
    printedPower: copied.power, printedToughness: copied.toughness, printedAbilities: _textLines(oracleText), oracleText,
    _sagaChapterThresholds: undefined, _classLevelThresholds: undefined, _levelerData: undefined, _spacecraftData: undefined,
  });
  const card = {
    name: copied.name, oracle_text: oracleText, colors: copied.colors, cmc: copied.manaValue, mana_cost: copied.manaCost,
    type_line: [...copied.supertypes, ...copied.types].join(' ') + (copied.subtypes.length ? ' \u2014 ' + copied.subtypes.join(' ') : ''),
  };
  // (Its chapters wait for this permanent's own lore counters. Its COPY effect is layer 1's, already applied.)
  const effects = parseCardEffects(view, card, { isSaga: copied.subtypes.includes('Saga') }).filter(e => e.type !== EFFECT_TYPE.COPY);
  for (const e of effects) {
    e.id = e.id + '_copied';
    e._fromCopy = true;
    e._reparsedEffect = true;   // _effectiveSourceId: the source is right as it is
  }
  return { effects, view };
}

/* Give a second reading of the same text the picks made on the first: its effects come in the same order. */
function _carryCopyPicks(from, to) {
  if (from.length !== to.length || !from.every((e, i) => e.type === to[i].type && e.scope === to[i].scope)) return;
  from.forEach((e, i) => {
    const n = to[i];
    n.timestamp = e.timestamp;
    for (const k of ['targetId', 'disabled', '_targetOpponentPlayerId', '_targetPlayerId', '_enchantedPlayerId']) if (e[k] !== undefined) n[k] = e[k];
    if (e.targetIds) n.targetIds = e.targetIds.slice();
    for (const k of ['newController', 'refPermId', 'exchangeTargetA', 'exchangeTargetB', 'exchangeTargetId', 'chosenColor', 'graveyardCard', 'replacements', 'attachedIds']) {
      if (e.params && n.params && e.params[k] != null) n.params[k] = e.params[k];
    }
  });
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
     has the "copy…" picker, so the pickers of the copied card are shown there too, though the picks are the permanent's (Conor,
     2026-12-22). Not a copy made by a spell or ability of another permanent: that one shows its own. */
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

  /* The effects a permanent has of its own beside a copy's: not its COPY effect, nor its counters. */
  _ownEffectsBesideCopy(perm) {
    return this.effects.filter(e => e.sourceId === perm.id && !e._fromCopy && !e._isCounterEffect && e.type !== EFFECT_TYPE.COPY);
  },

  _becomeCopy(perm, copied, { restoring } = {}) {
    const was = perm._copied, key = _copiedKey(copied);
    const inputs = JSON.stringify([perm.chosenColor || null, perm._chosenExileId || null, perm.controller || null]);
    // (The card's own text read again under the copy, for a new choice: those effects are set aside in place of the old.)
    const own = this._ownEffectsBesideCopy(perm).filter(e => !((was || restoring) && _isAttachmentNote(e)));
    if (was && was.key === key && was.inputs === inputs && !own.length && (was.count === 0 || this.effects.some(e => e.sourceId === perm.id && e._fromCopy))) return false;
    const sameCard = !!was && was.key === key;
    const old = this.effects.filter(e => e.sourceId === perm.id && e._fromCopy);
    const rec = was || { printed: [], flags: {}, picks: {}, durations: this._durationRegistry.get(perm.id), notes: perm._durations, ts: perm.timestamp };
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
    const gone = new Set([...own, ...old]);
    this.effects = this.effects.filter(e => !gone.has(e) && !(e.sourceId === perm.id && was && !sameCard && _isAttachmentNote(e)));
    const { effects, view } = _parseCopied(perm, copied);
    for (const k of Object.keys(view)) if (_isCopyFlag(k) && view[k] !== undefined) perm[k] = view[k];
    if (sameCard) _carryCopyPicks(old, effects);
    this.effects.push(...effects);
    perm._copied = Object.assign(rec, { key, inputs, card: copied, count: effects.length });
    this._invalidate();
    return true;
  },

  _endCopy(perm) {
    const rec = perm._copied;
    // (Turned over, or read again, while a copy: those effects are its own now, not the ones set aside.)
    const own = this._ownEffectsBesideCopy(perm).filter(e => !_isAttachmentNote(e));
    this.effects = this.effects.filter(e => e.sourceId !== perm.id || own.includes(e) || e._isCounterEffect || e.type === EFFECT_TYPE.COPY);
    this._dropCopyPicks(perm, null);
    if (!own.length) {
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
