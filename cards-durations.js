/* ─── "For as long as …" durations (CR 611.2b) ───
   A continuous effect a spell, a fired ability or a Saga's chapter makes "for as long as …" ends the first time that stops being
   true, and does nothing if it is false as the spell or ability resolves. It never resumes: the source phasing out and in
   (CR 702.26d, f), a stolen source coming back, or an untapped one being tapped again brings nothing back. A static "as long as"
   is no duration and stays live.

   The parser hands each duration to noteDuration() (_lastingCondition, cards-parser.js) and gives the effect a condition that asks
   durationState(). What happened to it is kept on the spell, ability or Saga, perm._durations:
     [{ key, target, on, never?, why?, you?, by? }]
   key: the duration's words (with a Saga's chapter before them); target: the permanent it is about when that is not the source
   ("for as long as it has a flood counter on it"), else null; on: false once it has ended; why: what ended it, for the row;
   you: who controlled a Saga as its chapter resolved; by: { id, name } of the Aura a duration is about (Eriette, the Beguiler).
   syncDurations() records it, after every change to the board and as the board is drawn, never inside an evaluation: some evaluate
   a board with an effect lifted out for a moment. Conor, 2026-12-22: the ended row stays, dimmed, with the reason; only Undo takes
   it back; a duration about a counter on the target, or the target being tapped, which the player does by hand, waits for it. */

Object.assign(Battlefield, {
  // permId → Map(key → { cond, words, perTarget, waits, chapter }), refilled whenever the text is parsed. Not saved.
  _durationRegistry: new Map(),
  _durationDepth: 0,

  noteDuration(permId, key, entry) {
    if (this._quietDurations) return;   // (a copy read inside an evaluation, before it is synced)
    if (!this._durationRegistry.has(permId)) this._durationRegistry.set(permId, new Map());
    this._durationRegistry.get(permId).set(key, entry);
  },

  /* What is recorded of a duration: { on, … }, or null before it has begun. */
  durationState(permId, key, targetId) {
    const perm = this.getPermById(permId);
    return (perm && perm._durations && perm._durations.find(d => d.key === key && d.target === (targetId || null))) || null;
  },

  /* The permanent a spell's or ability's copy effect copies, or null. */
  _copiedBy(permId) {
    const copy = this.effects.find(e => e.sourceId === permId && e.type === EFFECT_TYPE.COPY && e.params._copyTargetPermId);
    return copy && this.getPermById(copy.params._copyTargetPermId) ? copy.params._copyTargetPermId : null;
  },

  /* Who controlled a permanent as a spell or ability was cast or fired. */
  _firedController(perm, permId) {
    const st = perm && perm._firedAtStates && perm._firedAtStates.get(permId);
    const p = this.getPermById(permId);
    return (st && st.controller) || (p && (p.controller || p.owner)) || null;
  },

  /* The newest Aura `you` controls attached to a permanent (its state) whose mana value is no less than the permanent's:
     { id, name }, or null (Eriette, the Beguiler). */
  _yourAuraOn(state, you, states) {
    const auras = this.permanents.filter(p => {
      const st = states && states.get(p.id);
      return st && !p.phasedOut && _isPermanent(p) && (st.subtypes || []).includes('Aura') && st.controller === you
        && this._attachedOfSource(p.id) === state.permId && (Number(st.manaValue) || 0) >= (Number(state.manaValue) || 0);
    }).sort((a, b) => b.timestamp - a.timestamp);
    return auras.length ? { id: auras[0].id, name: auras[0].name } : null;
  },

  /* The permanents the effects of a spell or ability are on now. */
  _durationTargets(permId) {
    const ids = new Set();
    for (const e of this.effects) {
      if (e.sourceId !== permId || e.disabled) continue;
      for (const id of [e.targetId, ...(e.targetIds || [])]) if (id && this.getPermById(id)) ids.add(id);
    }
    return [...ids];
  },

  /* Record the durations that have begun or ended. Returns true when one ended. */
  syncDurations() {
    if (this._restoringBoard || this._noDurationEnds || this._syncingDurations || !this._durationRegistry.size) return false;
    let ended = false;
    this._syncingDurations = true;
    try {
      // Ending one may end another (a creature given back takes what it held with it), so until nothing changes.
      for (let pass = 0; pass < 20; pass++) {
        const sources = this.permanents.filter(p => this._durationRegistry.has(p.id));
        if (!sources.length) break;
        const there = new Map([...this.getAllFinalStates()].filter(([id]) => !(this.getPermById(id) || {}).phasedOut));
        const states = _permanentStates(there);
        let changed = false;
        for (const perm of sources) {
          const next = this._durationsNow(perm, states);
          if (JSON.stringify(next) === JSON.stringify(perm._durations || [])) continue;
          if (next.some(d => !d.on && !(perm._durations || []).some(o => o.key === d.key && o.target === d.target && !o.on))) ended = true;
          perm._durations = next;
          changed = true;
        }
        if (!changed) break;
        this._invalidate();
      }
    } finally { this._syncingDurations = false; }
    return ended;
  },

  _durationsNow(perm, states) {
    const out = [];
    const srcId = perm.abilitySourceId || perm.id;
    for (const [key, dur] of this._durationRegistry.get(perm.id)) {
      // A chapter that has not happened (or whose lore counter was taken off again) has made no effect yet.
      if (dur.chapter && (((perm.counters || {}).lore || 0) < dur.chapter || this.chapterMissed(perm.id, dur.chapter))) continue;
      const about = dur.ofCopied ? [this._copiedBy(perm.id)].filter(Boolean) : dur.perTarget ? this._durationTargets(perm.id) : [null];
      for (const target of about) {
        const was = this.durationState(perm.id, key, target);
        if (was && !was.on) { out.push(was); continue; }
        const subject = states.get(target || srcId);
        const you = dur.chapter ? (was ? was.you : (subject || {}).controller) : undefined;
        const by = was ? was.by : subject && dur.cond._names ? dur.cond._names(subject, states) : null;
        const holds = !!subject && !!dur.cond(subject, states, by)
          && !(dur.chapter && /^you control this\b/.test(dur.words) && subject.controller !== you);
        const rec = { key, target, on: holds };
        if (you) rec.you = you;
        if (by) rec.by = by;
        if (!holds) {
          if (!was && dur.waits) continue;
          if (!was) rec.never = true;
          rec.why = this._durationWhy(perm, dur, target, states, !was, you, by);
        }
        out.push(rec);
      }
    }
    return out;
  },

  /* What ended it, or (never) why it did not begin: "Vedalken Shackles became untapped". The source first, then the permanent it is on. */
  _durationWhy(perm, dur, target, states, never, you, by) {
    const nameOf = (p) => p.name + (p.label ? ' ' + p.label : '');
    const gone = (p) => p && p.phasedOut ? `${nameOf(p)} ${never ? 'is phased out' : 'phased out'}` : null;
    const untapped = (p) => p && !p.tapped ? `${nameOf(p)} ${never ? 'is not tapped' : 'became untapped'}` : null;
    const src = this.getPermById(perm.abilitySourceId || perm.id), on = target && this.getPermById(target);
    if (/\bthis [\w-]+/.test(dur.words)) {
      // (The source is gone: the ability is named after it, "Sower of Temptation (trigger)".)
      if (!src) return `${perm.name.replace(/\s*\([^()]*\)$/, '')} left the battlefield`;
      if (src.phasedOut) return gone(src);
      const controller = you || perm.controller || perm.owner || 'player_0', st = states.get(src.id);
      if (st && /^you control this\b/.test(dur.words) && st.controller !== controller) {
        return never ? `${this.getPlayerName(controller)} does not control ${nameOf(src)}`
          : `${this.getPlayerName(st.controller)} gained control of ${nameOf(src)}`;
      }
      if (/\bthis [\w-]+ remains tapped\b/.test(dur.words) && !src.tapped) return untapped(src);
      if (on && !on.phasedOut && /\bremains attached to\b/.test(dur.words)) return `${nameOf(src)} is ${never ? 'not' : 'no longer'} attached to ${nameOf(on)}`;
      if (on && !on.phasedOut && /\bpower remains less than or equal to\b/.test(dur.words)) return `${nameOf(on)} has more power than ${nameOf(src)}`;
    }
    if (on) {
      if (on.phasedOut) return gone(on);
      const counter = dur.words.match(/\bhas an? ([\w+/-]+) counter on it$/);
      if (counter) return `${nameOf(on)} has no ${counter[1]} counter`;
      if (/\b(?:remains|is) tapped$/.test(dur.words) && !on.tapped) return untapped(on);
      if (by) {
        const aura = this.getPermById(by.id);
        return !aura ? `${by.name} left the battlefield` : aura.phasedOut ? gone(aura)
          : `${nameOf(aura)} is no longer attached to ${nameOf(on)}`;
      }
      if (/\bthe monarch$/.test(dur.words)) return `${this.getPlayerName(this._firedController(perm, target))} is no longer the monarch`;
      const picked = perm._targetOpponentPlayerId || perm._targetPlayerId;
      if (/\bcontrols? it$/.test(dur.words) && picked) return `${this.getPlayerName(picked)} no longer controls ${nameOf(on)}`;
      if (/\bis enchanted$/.test(dur.words)) return `${nameOf(on)} is ${never ? 'not' : 'no longer'} enchanted`;
    }
    return `"${dur.words.charAt(0).toUpperCase() + dur.words.slice(1)}" is ${never ? 'not' : 'no longer'} true`;
  },

  /* For the ability's row: { lines, over }. over: nothing the spell or ability made is left. */
  durationNotes(permId) {
    const perm = this.getPermById(permId);
    const recs = (perm && perm._durations) || [];
    const done = recs.filter(d => !d.on);
    if (!done.length) return null;
    const lines = [...new Set(done.map(d => `${d.never ? 'Never began' : 'Ended'}: ${d.why}.`))];
    const real = this.effects.filter(e => e.sourceId === permId && !e.disabled && !e._attachMarker && !e._faceMarker && !e._phaseMarker && !e._tapMarker && !e._ringMarker && !e._emblemMarker);
    const over = !!(perm.isManualEffect || perm.isSpell) && done.length === recs.length
      && real.every(e => e.asLongAsCondition && e.asLongAsCondition._lasts);
    return { lines, over };
  },
});

/* Every action that can end a duration, or change what a permanent is a copy of (syncCopies, cards-copies.js), records it once it is done; an action made of others, once at the end of all. */
for (const name of ['addPermanent', 'removePermanent', 'addSpell', 'addTriggeredAbility', 'addActivatedAbility', 'addCommandZoneAbility',
  'toggleTapped', 'setPhasedOut', 'flipCard', 'setFaceDown', 'addCounter', 'removeCounter', 'setTarget', 'setSlottedTarget', 'setMultiTarget',
  'setModalModeTarget', 'setModalModeSelections', 'setTargetOpponent', 'setTargetPlayer', 'setEnchantedPlayer', 'setExchangeControlTargets',
  'removePlayer', 'setAdditionalCostPaid', 'applyEquipAttachment', 'applyMutate', 'removeMutate', 'setCopySource', 'setChosenSide', 'setChosenPlayer', 'setChosenParity', 'setChosenOption', 'toggleRoomLock']) {
  const act = Battlefield[name];
  if (typeof act !== 'function') throw new Error('No Battlefield method: ' + name);
  Battlefield[name] = function (...args) {
    this._durationDepth++;
    try { return act.apply(this, args); }
    finally { if (--this._durationDepth === 0) { this.syncCopies(); this.syncDurations(); this.syncRing(); this.syncEmblems(); this.syncLeftPlayers(); } }
  };
}
