/* cards-against.js: what the rules say against something the player does by hand. No DOM. Extends Battlefield.

   The site lets it be done all the same and says why the rules would not (Conor, 2026-12-28): the board is a sandbox, and someone may have a
   reason the site does not know of. So a control asks againstRules(id, act, what) before it does what was pressed, and says what comes back; a new
   control of this kind asks here too and refuses nothing. What a spell or a fired ability does is not the player's own doing: where a rule stops
   it, it does nothing (_applyFiredFace, unpaid {Q} costs).

   act: 'untap', 'phaseIn', 'up' (turn face up), 'down' (turn face down), 'transform', 'counter' (what: its kind), 'ability' (what: its index
   among the abilities the permanent has). The answer goes on after "by the rules ": "it can't become untapped: Blossombind", or ''. */

const _MOST_COUNTERS_RE = /\bcan['’]t have more than (\w+) ([\w+/-]+) counters on it\b/i;

Object.assign(Battlefield, {
  againstRules(permId, act, what) {
    const perm = this.getPermById(permId);
    if (!perm) return '';
    const by = (stop, words) => stop ? `it can't ${words}: ${stop.by}` : '';
    if (act === 'untap') return perm.tapped ? by(this.untapStop(permId), 'become untapped') : '';
    if (act === 'phaseIn') return perm.phasedOut ? by(this.phaseInStop(permId), 'phase in') : '';
    if (act === 'transform') return by(this.turnStop(permId, 'transform'), 'transform');
    if (act === 'down') return by(this.turnStop(permId, 'down'), 'be turned face down');
    if (act === 'up') return perm.isFaceDown ? by(this.turnStop(permId, 'up') || this._noWayUp(perm), 'be turned face up') : '';
    if (act === 'counter') {
      const stop = this.counterStop(permId, what), most = stop ? null : this._mostCounters(permId, what);
      return stop ? by(stop, `have ${stop.kind === 'all' ? '' : stop.kind + ' '}counters put on it`)
        : most && ((perm.counters || {})[what] || 0) >= most.n ? `it can't have more than ${most.words} ${what} counters on it` : '';
    }
    return act === 'ability' ? this._lacksAbility(permId, what) : '';
  },

  /* A face-down permanent is turned face up for its morph or disguise cost (CR 702.37e, 702.168d), which it must have as it would be face up: none
     under Humility. A manifested or cloaked creature card may be turned up for its mana cost whatever it would lose (701.40b, 701.58b). An
     instant or sorcery card stays face down (701.40g). { by }, or null. (A spell or ability that turns it up asks for none of this.) */
  _noWayUp(perm) {
    const types = perm._originalTypes || [], put = ['manifest', 'cloak'].includes(perm.faceDownMode);
    if (types.includes('Instant') || types.includes('Sorcery')) return { by: 'an instant or sorcery card stays face down' };
    if (put && types.includes('Creature') && perm.manaCost) return null;
    const costly = (lines) => (lines || []).some(a => /^(?:morph|megamorph|disguise)\b/i.test(String(a).trim()));
    if (!costly(perm._originalAbilities)) return { by: put ? 'it is no creature card with a mana cost' : 'it has no morph or disguise cost' };
    if (!this.effects.some(e => e.type === EFFECT_TYPE.REMOVE_ABILITIES && e.sourceId !== perm.id)) return null;
    return costly((this._stateFaceUp(perm) || {}).abilities) ? null : { by: 'face up it would have lost its morph or disguise cost' };
  },
  /* The state a face-down permanent would have face up on this board. */
  _stateFaceUp(perm) {
    const up = { ...perm, isFaceDown: false, faceDownMode: null, faceDownAs: null, printedTypes: perm._originalTypes, printedSupertypes: perm._originalSupertypes,
      printedSubtypes: perm._originalSubtypes, printedPower: perm._originalPower, printedToughness: perm._originalToughness, printedAbilities: perm._originalAbilities,
      printedColors: perm._originalColors, oracleText: perm._originalOracleText };
    const kept = this.permanents;
    try {
      this.permanents = kept.map(p => p === perm ? up : p);
      this._invalidate();
      return this.getAllFinalStates().get(perm.id);
    } finally {
      this.permanents = kept;
      this._invalidate();
    }
  },

  /* "… can't have more than seven dream counters on it" (Rasputin Dreamweaver; CR 122.4), as the permanent has it now: { n, words }, or null. */
  _mostCounters(permId, kind) {
    if (!this.permanents.some(p => _MOST_COUNTERS_RE.test(p.oracleText || ''))) return null;
    const m = ((this.getAllFinalStates().get(permId) || {}).abilities || []).map(a => _MOST_COUNTERS_RE.exec(a)).find(x => x && x[2].toLowerCase() === String(kind).toLowerCase());
    return m ? { n: _parseWordNumber(m[1]), words: m[1] } : null;
  },

  /* An ability that is listed though the permanent does not have it yet: "Max speed — …" (CR 702.178a), "12+ | …" (722.2a), a Class's higher level
     (717.2a). */
  _lacksAbility(permId, index) {
    const st = this.getAllFinalStates().get(permId), text = String(((st && st.abilities) || [])[index] || '');
    if (!st) return '';
    if (/^max speed\b/i.test(text)) {
      const player = this.getPlayer(st.controller);
      return player && !player.gameState.hasMaxSpeed ? `it doesn't have this ability until ${st.controller === this.activePlayerId ? 'you have' : player.name + ' has'} max speed` : '';
    }
    const line = (st.allPrintedAbilities || []).indexOf(text), at = (m) => m && line >= 0 && m.has(line) ? m.get(line) : 0;
    const charge = at((st.spacecraftData || {}).abilityIndexToBracket), level = at(st.classLevelThresholds);
    const has = (st.counters || {}).charge || 0;
    if (charge > has) return `it doesn't have this ability until it has ${charge} charge counters`;
    // (A "Level 3" line is there from the level before it.)
    const bar = /^[^."]*:\s*Level (\d+)/i.exec(text);
    if (bar) return +bar[1] > (st.classLevel || 1) + 1 ? `it must be level ${+bar[1] - 1} first` : '';
    return level > (st.classLevel || 1) ? `it doesn't have this ability until it is level ${level}` : '';
  },
});
