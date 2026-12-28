/* cards-chapters.js — What a Saga's chapters did (CR 714.2b: a chapter is a triggered ability, which has resolved once its lore counter is on).

   While the Saga is there a chapter's effects are the Saga's own, waiting for the lore counter (the condition marked `_chapter`, with the line's
   chapter numbers). As the counter goes on, what the chapter resolved on is noted on the Saga:
     saga._chapters = [{ chapter, timestamp, controller, states, graveyards, players }]
   and its effects read that, as a fired ability's do (`effect._chapterRec`): its group and its amounts are fixed (CR 611.2c, 608.2h), and a
   Glorious Anthem that comes between two chapters comes between them in timestamp order too. A lore counter taken off takes the chapter back.
   A chapter the Saga did not have as its lore counter was put on (Humility, Song of the Dryads, face down) never triggered, and is missed for
   good (CR 714.2b): saga._missedChapters = [chapter, …]. So are the chapters below the one a Saga with read ahead starts at: its first lore
   counters, put on in one go.
   As the Saga leaves or turns over, what its chapters did goes on (CR 113.7a, 611.2a): each stays as a row of its own, "Phyrexian Scriptures
   (chapter I)", a fired ability like any other. Chapters with modes are fired by hand and are rows from the start (_modalChapterNumbers). */

const _CHAPTER_LINE_RE = /^([IVXLC]+(?:\s*,\s*[IVXLC]+)*)\s*\u2014\s*/;
function _chapterNumbersOf(line) {
  const m = String(line || '').trim().match(_CHAPTER_LINE_RE);
  return m ? m[1].split(',').map(s => ROMAN_MAP[s.trim()]).filter(Boolean) : [];
}
const _chapterWords = (numbers) => numbers.map(n => Object.keys(ROMAN_MAP).find(r => ROMAN_MAP[r] === n)).join(', ');
const _chaptersOfEffect = (e) => (e.asLongAsCondition && Array.isArray(e.asLongAsCondition._chapter) ? e.asLongAsCondition._chapter : null);
/* The line of a Saga's text that has this chapter. */
function _chapterLine(sagaId, chapter) {
  const saga = Battlefield.getPermById(sagaId);
  const text = !saga ? '' : _stripReminderText(saga._copied ? saga._copied.card.oracleText || '' : saga.oracleText || '');
  return text.split('\n').find(l => _chapterNumbersOf(l).includes(chapter)) || '';
}
const _isMarkerOnly = (e) => !!(e._attachMarker || e._faceMarker || e._phaseMarker || e._tapMarker || e._ringMarker || e._emblemMarker);

Object.assign(Battlefield, {
  /* Has one of these chapters of a Saga resolved? srcState: the Saga in the states being read. */
  chapterReached(sagaId, chapters, srcState) {
    const saga = this.getPermById(sagaId);
    const lore = ((srcState && srcState.counters) || (saga && saga.counters) || {}).lore || 0;
    const below = saga && saga._chapterResolving || Infinity;
    return chapters.some(n => n <= lore && n < below && !this.chapterMissed(sagaId, n));
  },
  chapterMissed(sagaId, n) { return ((this.getPermById(sagaId) || {})._missedChapters || []).includes(n); },
  /* The final chapter of a Saga that has read ahead and has not started (it enters with one lore counter up to that many, CR 702.155b); 0 for any other. */
  readsAhead(sagaId) {
    const st = this.getAllFinalStates().get(sagaId), abilities = (st && st.abilities) || [];
    return st && (st.subtypes || []).includes('Saga') && abilities.some(a => _abilitiesOnLine(a).some(x => _isAbilityNamed(x, 'read ahead'))) ? Math.max(0, ...abilities.flatMap(_chapterNumbersOf)) : 0;
  },
  /* Can none of an effect's chapters have resolved, nor resolve as the Saga is now (its final state)? Nothing is chosen for it then. */
  chapterNever(e, sagaState) {
    const chapters = _chaptersOfEffect(e);
    if (!chapters || this.chapterReached(e.sourceId, chapters, sagaState)) return false;
    return chapters.every(n => this.chapterMissed(e.sourceId, n)) || !!(sagaState && (sagaState.allAbilitiesRemoved || sagaState.abilitiesRemovedBy305_7));
  },
  /* As lore counters are put on (or, with `had` the larger, taken off): which chapters it does not have now. */
  _missChapters(saga, had) {
    const lore = (saga.counters || {}).lore || 0, missed = (saga._missedChapters || []).filter(n => n <= lore);
    if (lore > had) {
      saga._chapterResolving = had + 1;   // (as the counter is put on, before what the chapter does)
      this._invalidate();
      let has;
      try { has = ((this.getAllFinalStates().get(saga.id) || {}).abilities || []).flatMap(_chapterNumbersOf); } finally { delete saga._chapterResolving; }
      // (Read ahead: it enters with the counters of the chapter it starts at, all at once, and those below are skipped. CR 702.155a.)
      const skipTo = !had && lore > 1 && this.readsAhead(saga.id) ? lore : 0;
      for (let n = had + 1; n <= lore; n++) if (!has.includes(n) || n < skipTo) missed.push(n);
    }
    if (missed.length) saga._missedChapters = missed; else delete saga._missedChapters;
    this._invalidate();
  },

  /* The effects of a Saga's chapters are given what those chapters resolved on. A line of more than one chapter ("I, II — …"): the last one. */
  _stampChapters(saga, effects) {
    const recs = saga && saga._chapters;
    if (!recs || !recs.length) return;
    for (const e of effects || this.effects) {
      if (e.sourceId !== saga.id) continue;
      const chapters = _chaptersOfEffect(e);
      const rec = chapters && recs.filter(r => chapters.includes(r.chapter)).pop();
      if (rec) Object.assign(e, { _chapterRec: rec, isSpellEffect: true, _firedAtStates: rec.states, timestamp: rec.timestamp });
      else if (e._chapterRec) { delete e._chapterRec; delete e._firedAtStates; delete e.isSpellEffect; e.timestamp = saga.timestamp; }
    }
  },

  /* The board one chapter resolves on: with those before it, and not yet what it does itself. */
  _chapterRecord(saga, chapter, timestamp) {
    saga._chapterResolving = chapter;
    this._invalidate();
    try {
      const states = this.getAllFinalStates();
      return { chapter, timestamp, controller: (states.get(saga.id) || saga).controller || saga.controller || saga.owner || 'player_0',
        states, graveyards: _snapshotGraveyards(), players: _snapshotPlayers() };
    } finally { delete saga._chapterResolving; this._invalidate(); }
  },

  /* The chapter that resolved last, when nothing on the board is newer (`row`: the newest there). */
  _newestChapter(row) {
    let found = null;
    for (const p of this.permanents) for (const rec of p._chapters || []) {
      if (rec.timestamp > (found ? found.rec.timestamp : row ? row.timestamp : 0)) found = { rec, line: _chapterLine(p.id, rec.chapter) };
    }
    return found;
  },

  /* A board saved before 2026-12-27 has no note of what its chapters resolved on: the board of now, as the last lore counter went on. */
  _oldChapters(saga) {
    const lore = (saga.counters || {}).lore || 0, at = (saga.counterTimestamps || {}).lore || saga.timestamp;
    if (!lore || saga._chapters) return;
    const reached = [...new Set(this.effects.filter(e => e.sourceId === saga.id).flatMap(e => _chaptersOfEffect(e) || []))].filter(n => n <= lore && !this.chapterMissed(saga.id, n)).sort((a, b) => a - b);
    const recs = reached.map(n => this._chapterRecord(saga, n, at - (lore - n) / 1000));
    if (recs.length) { saga._chapters = recs; this._stampChapters(saga); this._invalidate(); }
  },

  /* As lore counters are put on a Saga or taken off it (`had`: how many there were). */
  _applyChapters(saga, had) {
    const lore = (saga.counters || {}).lore || 0;
    if (lore < had) saga._chapters = (saga._chapters || []).filter(r => r.chapter <= lore);
    for (let n = had + 1; n <= lore; n++) {
      if (this.chapterMissed(saga.id, n) || !this.effects.some(e => e.sourceId === saga.id && (_chaptersOfEffect(e) || []).includes(n))) continue;
      const rec = this._chapterRecord(saga, n, this.nextTimestamp++);
      saga._chapters = [...(saga._chapters || []).filter(r => r.chapter !== n), rec];
      this._stampChapters(saga);
    }
    this._stampChapters(saga);
    this._invalidate();
  },

  /* The rows are put in another order: a chapter keeps its place among them, and comes after its Saga. `was`: the timestamps of the rows before. */
  _reorderChapters(rows, was) {
    for (const saga of rows) {
      if (!saga || !saga._chapters) continue;
      const at = rows.indexOf(saga) + 1;
      const recs = saga._chapters.map(r => ({ ...r, timestamp: Math.max(at, ...was.map((ts, i) => (ts != null && ts < r.timestamp ? i + 1 : 0))) }));
      saga._chapters = recs.map((r, i) => ({ ...r, timestamp: r.timestamp + 0.25 + i / 1000 }));
      this._stampChapters(saga);
    }
  },

  /* A Saga is about to leave, or to turn over (`turns`): a row for each chapter line that resolved and gave something, or for each chapter of the
     line where each has effects of its own (Time of Ice, one target a chapter). Returns the rows' ids. */
  _chaptersStay(saga, turns) {
    if (!saga || this._restoringBoard || saga.isSpell || saga.isManualEffect || saga.isEmblem || saga.phasedOut) return [];
    const lore = (saga.counters || {}).lore || 0, all = this.effects.filter(e => e.sourceId === saga.id && _chaptersOfEffect(e) && !e.disabled);
    // (What a chapter phased out stays so, and can't phase in while the Saga, whichever way up, is there: The Phasing of Zhalfir.)
    const phased = (n) => (turns ? this._chapterPhasePick(saga.id, n) : null);
    if (!lore || (!all.length && !this.permanents.some(p => p.phasedOutBy === saga.id))) return [];
    // (A Saga that never had its abilities had no chapter to resolve.)
    const st = this.getAllFinalStates().get(saga.id) || {};
    if ((st.abilitiesRemovedBy305_7 || st.allAbilitiesRemoved) && !all.some(e => _chapterResolved(e, st))) return [];
    const lines = saga._copied ? _textLines(_stripReminderText(saga._copied.card.oracleText || '')) : saga.printedAbilities || [];
    const resolved = (n) => n <= lore && !this.chapterMissed(saga.id, n);
    const rows = [], last = Math.max(0, ...lines.flatMap(_chapterNumbersOf).filter(resolved));
    lines.forEach((line, index) => {
      const done = _modalChapterNumbers(line) ? [] : _chapterNumbersOf(line).filter(resolved);
      for (const [i, n] of done.entries()) {
        const later = done.slice(i + 1), pick = phased(n);
        const own = all.filter(e => _chaptersOfEffect(e).includes(n) && !later.some(k => _chaptersOfEffect(e).includes(k)) && !_isMarkerOnly(e));
        if (!own.length && !pick) continue;
        const rec = (saga._chapters || []).find(r => r.chapter === n) || this._chapterRecord(saga, n, ((saga.counterTimestamps || {}).lore) || saga.timestamp);
        const text = line.trim().replace(_CHAPTER_LINE_RE, '');
        const row = this._addAbilityPseudo(saga.id, index, text, line, 'trigger', rec.states, undefined, { controller: rec.controller, chapter: n });
        if (!row) continue;
        Object.assign(row, { timestamp: rec.timestamp, _chapterOf: { id: saga.id, chapter: n, name: row.name.replace(/ \(chapter \w+\)$/, '') } });
        row._firedAtPlayers = rec.players;
        if (row._firedAtGraveyards) row._firedAtGraveyards = rec.graveyards;
        this._chapterPicks(saga, own, row);
        for (const e of this.effects) if (e.sourceId === row.id) e.timestamp = rec.timestamp;
        if (pick) {
          const mark = this.effects.find(e => e.sourceId === row.id && e._phaseMarker);
          if (mark) { mark.targetId = pick.id; pick.phasedOutBy = row.id; }
        }
        rows.push({ id: row.id, last: n === last });
      }
    });
    this._invalidate();
    return rows;
  },
  /* What a chapter of a Saga phased out and holds ("I, II — Another target nonland permanent phases out": a pick for each chapter it did), or null. */
  _chapterPhasePick(sagaId, n) {
    const mark = this.effects.find(e => e.sourceId === sagaId && e._phaseMarker && !e._phaseWho && (e._phaseChapters || []).includes(n));
    const at = mark ? mark._phaseChapters.filter(k => this.chapterReached(sagaId, [k])).indexOf(n) : -1;
    const perm = at < 0 ? null : this.getPermById(mark.targetIds ? mark.targetIds[at] : mark.targetId);
    return perm && perm.phasedOut && perm.phasedOutBy === sagaId ? perm : null;
  },
  /* What was picked and answered for the chapter goes with it. */
  _chapterPicks(saga, from, row) {
    for (const k of ['chosenCreatureType', 'chosenColor', 'chosenLandType', 'chosenCardName', 'chosenCardType']) {
      const needs = 'needsC' + k.slice(1);
      if (saga[k] && row[needs]) this['setC' + k.slice(1)](row.id, saga[k]);
    }
    if (saga._targetOpponentPlayerId) this.setTargetOpponent(row.id, saga._targetOpponentPlayerId);
    if (saga._targetPlayerId) this.setTargetPlayer(row.id, saga._targetPlayerId);
    if (saga._chosenRefPermId && row._refPick) this.setRefPerm(row.id, saga._chosenRefPermId);
    const asked = (p) => [1, 2, 3, 4, 5, 6].map(n => ({ n, label: p['additionalCostLabel' + (n > 1 ? n : '')], paid: !!p['additionalCostPaid' + (n > 1 ? n : '')] })).filter(q => q.label);
    for (const q of asked(row)) if (asked(saga).some(s => s.paid && s.label === q.label)) this.setAdditionalCostPaid(row.id, true, q.n > 1 ? q.n : undefined);
    const to = this.effects.filter(e => e.sourceId === row.id && !_isMarkerOnly(e)), ts = to.map(e => e.timestamp);
    // (The row has this chapter's targets alone, so a lone one has no slot of its own there.)
    const slots = [...new Set(from.filter(e => e._targetSlot !== undefined).map(e => e._targetSlot))].sort((a, b) => a - b);
    _carryCopyPicks(from.map(e => (e._targetSlot === undefined ? e : { ...e, _targetSlot: slots.length > 1 && e._slotGroup === undefined ? slots.indexOf(e._targetSlot) : undefined })), to);
    // (A picker for each of "up to two target creatures" on the Saga, one list on the chapter's own row: _slotEachChapter.)
    const several = from.filter(e => e._slotGroup !== undefined );
    if (several.length) {
      const ids = [...new Map(several.map(e => [e._targetSlot, e.targetId])).values()].filter(Boolean);
      for (const e of to) if (e.targetIds) e.targetIds = ids.slice(); else if (e.scope === 'targeted' && !e.selfTarget && ids[0]) e.targetId = ids[0];
    }
    to.forEach((e, i) => { e.timestamp = ts[i]; });
  },

  /* Turned back up, a Saga has its chapters' effects again, read anew from its text: what was picked for each is on the chapter's row. */
  _chapterPicksBack(saga, row) {
    const n = row._chapterOf.chapter;
    const to = this.effects.filter(e => e.sourceId === saga.id && !_isMarkerOnly(e) && (_chaptersOfEffect(e) || []).includes(n));
    const mark = this.effects.find(e => e.sourceId === saga.id && e._phaseMarker && !e._phaseWho && (e._phaseChapters || []).includes(n));
    const phased = mark && this.permanents.find(p => p.phasedOut && p.phasedOutBy === row.id);
    if (phased) {
      phased.phasedOutBy = saga.id;
      if (mark.targetIds) mark.targetIds[mark._phaseChapters.filter(k => this.chapterReached(saga.id, [k])).indexOf(n)] = phased.id; else mark.targetId = phased.id;
    }
    const from = this.effects.filter(e => e.sourceId === row.id && !_isMarkerOnly(e)), ts = to.map(e => e.timestamp);
    const slots = [...new Set(to.filter(e => e._targetSlot !== undefined).map(e => e._targetSlot))].sort((a, b) => a - b);
    const several = to.filter(e => e._slotGroup !== undefined);
    if (several.length) {
      // (One list on the row for each of "up to two target creatures", which have a list each on the Saga: the way back of _chapterPicks.)
      const ids = [...new Set(from.flatMap(e => [...(e.targetIds || []), e.targetId]))].filter(Boolean);
      for (const e of several) e.targetId = ids[slots.indexOf(e._targetSlot)] || null;
    }
    const rest = to.filter(e => e._slotGroup === undefined);
    _carryCopyPicks(from.map(e => ({ ...e, _targetSlot: slots.length ? slots[e._targetSlot || 0] : undefined })), rest);
    if (row._targetOpponentPlayerId && !saga._targetOpponentPlayerId) this.setTargetOpponent(saga.id, row._targetOpponentPlayerId);
    if (row._targetPlayerId && !saga._targetPlayerId) this.setTargetPlayer(saga.id, row._targetPlayerId);
    if (row._chosenRefPermId && saga._refPick) this.setRefPerm(saga.id, row._chosenRefPermId);
    // (An effect on the Saga itself has no pick: "This Saga gains …", Urza's Saga.)
    to.forEach((e, i) => { e.timestamp = ts[i]; if (e.selfTarget) delete e.targetId; });
  },

  /* The rows that change nothing now that the Saga is gone ("for as long as you control this Saga", "this Saga gains …") go with it, but for the
     last chapter's while nothing is picked for it. */
  _pruneChapterRows(rows) {
    if (!rows.length) return;
    this.syncCopies(); this.syncDurations();
    for (const { id, last } of rows) {
      const row = this.getPermById(id);
      if (!row || this._stillDoesSomething(row)) continue;
      const own = this.effects.filter(e => e.sourceId === id && !e.disabled);
      const open = last && own.some(e => e.scope === 'targeted' && !e.selfTarget && !e._autoTargetSource && !e.targetId && !(e.targetIds || []).length) && !(row._durations || []).some(d => !d.on);
      if (!open) this.removePermanent(id);
    }
  },
});

for (const name of ['removePermanent', 'flipCard', 'setFaceDown']) {
  const act = Battlefield[name];
  Battlefield[name] = function (id, ...rest) {
    const saga = this.getPermById(id), rows = this._chaptersStay(saga, name !== 'removePermanent');
    const done = act.call(this, id, ...rest);
    // (Turned back: what its chapters did is its own again.)
    if (!this._restoringBoard && this.getPermById(id) && this.effects.some(e => e.sourceId === id && (_chaptersOfEffect(e) || e._phaseChapters))) {
      for (const p of this.permanents.filter(p => p._chapterOf && p._chapterOf.id === id)) { this._chapterPicksBack(this.getPermById(id), p); this.removePermanent(p.id); }
      this._stampChapters(saga);
      this._invalidate();
    } else this._pruneChapterRows(rows);
    return done;
  };
}
