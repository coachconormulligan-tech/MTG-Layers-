/* cards-against.js: what the rules say against something the player does by hand. No DOM. Extends Battlefield.

   The site lets it be done all the same and says why the rules would not (Conor, 2026-12-28): the board is a sandbox, and someone may have a
   reason the site does not know of. So a control asks againstRules(id, act, what) before it does what was pressed, and says what comes back; a new
   control of this kind asks here too and refuses nothing. What a spell or a fired ability does is not the player's own doing: where a rule stops
   it, it does nothing (_applyFiredFace, unpaid {Q} costs).

   act: 'untap', 'attack', 'block', 'phaseIn', 'up' (turn face up), 'down' (turn face down), 'transform', 'counter' (what: its kind), 'ability'
   (what: its index among the abilities the permanent has; by: the player who uses it, if not its controller). The answer goes on after "by the
   rules ": "it can't become untapped: Blossombind", or ''. Where the site can't see whether a rule holds ("activate only as a sorcery"), it says
   nothing. */

const _MOST_COUNTERS_RE = /\bcan['’]t have more than (\w+) ([\w+/-]+) counters on it\b/i;

Object.assign(Battlefield, {
  againstRules(permId, act, what, player) {
    const perm = this.getPermById(permId);
    if (!perm) return '';
    const by = (stop, words) => stop ? `it can't ${words}: ${stop.by}` : '';
    // (A stun counter goes in place of the untapping, CR 122.1d.)
    if (act === 'untap') return !perm.tapped ? '' : by(this.untapStop(permId), 'become untapped') || ((perm.counters || {}).stun ? 'a stun counter would be taken off it instead' : '');
    if (act === 'attack' || act === 'block') return (perm.traits || []).includes(act === 'attack' ? 'Attacking' : 'Blocking') ? '' : this._combatStop(perm, act);
    if (act === 'phaseIn') return perm.phasedOut ? by(this.phaseInStop(permId), 'phase in') : '';
    if (act === 'transform') return by(this.turnStop(permId, 'transform'), 'transform');
    if (act === 'down') return by(this.turnStop(permId, 'down'), 'be turned face down');
    if (act === 'up') return perm.isFaceDown ? by(this.turnStop(permId, 'up') || this._noWayUp(perm), 'be turned face up') : '';
    if (act === 'counter') {
      const stop = this.counterStop(permId, what), most = stop ? null : this._mostCounters(permId, what);
      return stop ? by(stop, `have ${stop.kind === 'all' ? '' : stop.kind + ' '}counters put on it`)
        : most && ((perm.counters || {})[what] || 0) >= most.n ? `it can't have more than ${most.words} ${what} counters on it` : '';
    }
    return act === 'ability' ? this._lacksAbility(permId, what) || this._abilityStop(permId, what, player) : '';
  },

  /* A creature that can't attack or block, whatever else is on the board (CR 508.1c, 509.1b, 702.3b). One that can't "unless …", or can't block
     certain creatures, may be allowed to, and nothing is said. */
  _combatStop(perm, act) {
    const st = this.getAllFinalStates().get((this.getStack(perm.id) || [perm.id])[0]);
    if (!st) return '';
    const traits = st.traits || [], who = (t) => (st.traitBy || {})[t], cant = `it can't ${act}`;
    const re = act === 'attack' ? /^can't attack(?: or block|, block,? or [\w ]+)?$/i : /^can't (?:attack or )?block$|^can't attack, block,? or [\w ]+$/i;
    const said = traits.find(t => re.test(t)), held = traits.find(t => /^detained by /i.test(t));
    if (said) return who(said) ? `${cant}: ${who(said)}` : cant;
    if (held) return `${cant}: it is ${held.charAt(0).toLowerCase()}${held.slice(1)}`;
    if ((st.abilities || []).some(a => /^this (?:creature|card|token|vehicle) can't /i.test(a) && re.test(a.trim().replace(/^this \w+ /i, '').replace(/\.$/, '')))) return cant;
    if (act !== 'attack') return '';
    if (_hasAbility(st, 'Defender') && !traits.some(t => /^can attack\b.*\bas though (?:it|they) didn't have defender$/i.test(t))) return `${cant}: it has defender`;
    // ("Can't attack Player 1", with nobody else to attack.)
    const others = this.players.filter(p => p.id !== st.controller), whole = (p) => traits.find(t => new RegExp(`^can't attack ${_escapeRegex(p.name)}(?: or [^,]*)?$`, 'i').test(t) && !/ unless /i.test(t));
    const each = others.map(whole);
    return others.length && each.every(Boolean) ? `it ${each[0].charAt(0).toLowerCase()}${each[0].slice(1)}${who(each[0]) ? ': ' + who(each[0]) : ''}` : '';
  },

  /* Why the ability at this index would not be activated, or would not trigger, on this board. */
  _abilityStop(permId, index, player) {
    const states = this.getAllFinalStates(), st = states.get(permId), perm = this.getPermById(permId);
    if (!st || !perm) return '';
    const a = this.extractActivatedAbilities(st.abilities || []).find(x => x.index === index);
    if (!a) {
      const t = this.triggersOf(permId, st.abilities || []).find(x => x.index === index);
      return t ? this._triggerStop(st, t.fullText, states) : '';
    }
    const cost = String(a.costText || ''), taps = /\{T\}/.test(cost), user = player || st.controller;
    const loyal = (x) => /^\[?(?:[+\u2212\u2013-](?:\d+|X)|0)\]?$/.test(String(x.costText || '').trim());
    // "Its activated abilities can't be activated" (Arrest, Cursed Totem), "… unless they're mana abilities", "… with {T} in their costs". (CR 605.1a.)
    const mana = !loyal(a) && !/\btarget\b/i.test(a.effectText) && /(?:^|[.:,] ?|\b(?:you|and|then|player) )adds? (?:\{|an? |one |two |three |four |five |six |seven |X |that much |an amount |mana |twice )/i.test(a.effectText);
    const stop = (st.traits || []).find(t => /^activated abilities (?:with \{T\} in their costs )?can't be activated(?: unless they're mana abilities)?$/i.test(t)
      && !(mana && /unless they're mana/i.test(t)) && (taps || !/with \{T\}/i.test(t)));
    if (stop) return `its activated abilities can't be activated${(st.traitBy || {})[stop] ? ': ' + st.traitBy[stop] : ''}`;
    const held = (st.traits || []).find(t => /^detained by /i.test(t));
    if (held) return `its activated abilities can't be activated: it is ${held.charAt(0).toLowerCase()}${held.slice(1)}`;
    const unmet = this._activateOnly(permId, a, user, states);
    if (unmet) return unmet;
    if (taps && perm.tapped) return "its cost can't be paid: it is tapped already";
    return loyal(a) ? this._loyaltyStop(permId, st, a, loyal) : '';
  },

  /* "Activate only if you control five or more lands", "… only during your turn" (CR 602.5b): what the board shows not to be so now. */
  _activateOnly(permId, a, user, states) {
    const only = /\bactivate (?:this ability )?only ([^\n"]+?)(?:\.(?:\s|$)|$)/i.exec(a.fullText.replace(/"[^"]*"/g, m => ' '.repeat(m.length)));
    if (!only) return '';
    const mine = (words) => user === this.activePlayerId || !this.getPlayerName(user) ? words : _saidOfPlayer(words, this.getPlayerName(user));
    const cond = /\bif (.+?)(?:,? and only (?:as|once|twice|during)\b.*)?$/i.exec(only[1]), turn = _turnPlayerId();
    if (/^during your (?:turn|upkeep|draw step|main phase|end step)\b/i.test(only[1]) && turn && turn !== user) return mine(`it can be activated only ${/^during your [\w ]+/i.exec(only[1])[0].replace(/ (?:and|or) .*$/, '').toLowerCase()}`);
    if (/\bonce(?! each)\b/i.test(only[1]) && (this.getActivateCount(permId, a.index) || this.permanents.some(p => p.isActivatedAbility && p.abilitySourceId === permId && p.abilityFullText === a.fullText))) return 'it can be activated only once';
    if (!cond || /\bthis (?:turn|combat|game)\b/i.test(cond[1])) return '';   // (What happened this turn the board does not keep.)
    const powers = /^you control (\w+) or more creatures with different powers$/i.exec(cond[1]);   // (coven)
    let holds = null;
    if (powers) {
      const seen = new Set([...states].filter(([id, s]) => _isPermanent(this.getPermById(id)) && s.controller === user && (s.types || []).includes('Creature') && s.power != null).map(([, s]) => Number(s.power)));
      holds = seen.size >= (_parseWordNumber(powers[1]) || 3);
    } else {
      const now = triggerIf(permId, `At the beginning of your upkeep, if ${cond[1]}, draw a card.`, states);
      holds = now && now.holds;
    }
    return holds === false ? mine(`it can be activated only if ${cond[1].replace(/\bthis card\b/g, _stateName(states.get(permId), this.getPermById(permId)))}`) : '';
  },

  /* One loyalty ability of a planeswalker each turn, and none whose cost takes more loyalty than it has (CR 606.3, 606.6). A card that says
     otherwise (Oath of Teferi, The Chain Veil, Carth the Lion) is given the benefit of the doubt. */
  _loyaltyStop(permId, st, a, loyal) {
    const says = (re) => this.permanents.some(p => !p.phasedOut && re.test(p.oracleText || ''));
    const used = this.extractActivatedAbilities(st.abilities || []).filter(loyal).reduce((n, x) => n + this.getActivateCount(permId, x.index), 0);
    const most = says(/loyalty abilit[^.]*\bas though none\b/i) ? Infinity : says(/loyalty abilit[^.]*\btwice (?:each|this) turn\b/i) ? 2 : 1;
    if (used >= most) return `only ${most === 1 ? 'one' : 'two'} of its loyalty abilities can be activated each turn`;
    const less = /^\[?[\u2212\u2013-](\d+)/.exec(a.costText.trim()), has = (st.counters || {}).loyalty || 0;
    return less && +less[1] > has && !says(/loyalty abilities[^.]*\bcosts?\b/i) ? `its cost can't be paid: it has only ${has} loyalty` : '';
  },

  /* "Creatures entering don't cause abilities to trigger" (Torpor Orb, Hushbringer, Elesh Norn): what triggers when a permanent of the kind enters
     or dies, and at nothing else. */
  _triggerStop(st, fullText, states) {
    const line = _triggerHeadLine(fullText), when = /^when(?:ever)? ([^,]+?) (enters|dies|enters or dies)(?: the battlefield)?(?: under your control| under an opponent's control)?,/i.exec(line);
    if (!when) return '';
    // ("This creature or another creature you control": each of them.)
    const whom = when[1].replace(/\bone or more\b/i, 'any').split(/,? or /i), own = (w) => /^(?:this \w+|he|she|it)$/i.test(w);
    for (const [id, s] of states) {
      const by = this.getPermById(id);
      if (!_isPermanent(by)) continue;
      for (const text of s.abilities || []) {
        const m = /^(permanents|[a-z]+(?: and [a-z]+)*) entering( or dying)?(?: the battlefield)? don't cause abilities (of permanents your opponents control )?to trigger/i.exec(text);
        if (!m || (/dies/i.test(when[2]) && !m[2]) || (m[3] && s.controller === st.controller)) continue;
        const kinds = m[1].toLowerCase().split(/ and |, /).map(k => k.replace(/s$/, ''));
        const isKind = (w) => kinds.some(k => k === 'permanent' || (own(w) ? (st.types || []).some(x => x.toLowerCase() === k) : new RegExp(`\\b(?<!non)${k}s?\\b`, 'i').test(w)));
        if (whom.every(isKind)) {
          return `it doesn't trigger: ${_stateName(s, by)}`;
        }
      }
    }
    return '';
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
    // (Lost to a rule that removes abilities, or to a new basic land type: Zoetic Cavern under Blood Moon, CR 305.7.)
    if (!this.effects.some(e => [EFFECT_TYPE.REMOVE_ABILITIES, EFFECT_TYPE.SET_TYPE].includes(e.type) && e.sourceId !== perm.id)) return null;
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
