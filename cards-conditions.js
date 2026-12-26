/* Conditions read off the board, before the older entries of CONDITION_PARSERS (cards-parser.js), whose catch-alls take a word of a condition
   for all of it ("another Aura is attached to enchanted creature" was read as "is enchanted", "you control a creature with a counter on it" as
   "you control a creature", "no opponent controls a creature" as its opposite). Each entry is (ct, srcId, selfId, bearer) => predicate | null,
   as there, and the last argument, `once`, is true of a spell or a fired ability; ct is lower case, "this creature …" and "enchanted creature …" have been read as "it …" of that permanent by _parseCondition. */

/* What the board cannot show, however much of the condition another entry would read: asked with a toggle (_askUnread, cards-parser.js). */
function _isUnseenCondition(ct) {
  const rest = ct.replace(/\byou(?:'ve| have| haven't| have not) drawn (?:\w+ or more cards|an? card) this turn\b/g, '');
  return /\bentered the battlefield\b|\ba name you noted\b|\bhas an? rad counter\b/.test(rest)
    || /^(?:you|an opponent|another|a|it is your turn and)\b.*\bthis turn$/.test(rest)
    || /\b(?:haven't|didn't|hasn't)\b.*\bthis turn\b|\bthat (?:spell|ability)\b|^it targets\b|\bgreater than its base power\b/.test(rest);
}

/* A group of permanents in a condition's words: what _countGroupReader reads, and "… named X", "… not named X", "… with N <kind> counters on
   it", "… of the chosen color", "commander [that is a creature or planeswalker]", "A or B". (s, allStates, ownerId) => bool, or null. */
function _conditionGroup(text, srcId) {
  const t = text.trim();
  const and = (inner, test) => inner && ((s, all, who) => inner(s, all, who) && test(s));
  let m = t.match(/^(.+?) (not )?named (.+)$/);
  if (m) return and(_conditionGroup(m[1], srcId), s => _stateHasName(s, m[3]) !== !!m[2]);
  m = t.match(/^(.+?) with (an?|no|\w+ or (?:more|fewer)) (?:([\w+/-]+) )?counters? on (?:it|them)$/);
  const amount = m && _amountTest(m[2]);
  if (amount) return and(_conditionGroup(m[1], srcId), s => amount(_countersOn(s, m[3])));
  m = t.match(/^(.+?) of the chosen color$/);
  if (m) return and(_conditionGroup(m[1], srcId), s => { const c = _chosenColorCode(srcId); return !!c && (s.colors || []).includes(c); });
  m = t.match(/^(.+?) with protection from any color$/);
  if (m) {
    return and(_conditionGroup(m[1], srcId), s => (s.abilities || []).flatMap(_abilitiesOnLine).some(a =>
      /^protection from\b/i.test(a) && /\b(?:white|blue|black|red|green|each color|all colors|everything)\b/i.test(a)));
  }
  m = t.match(/^commander(?: that is (?:an? )?(.+))?$/);
  if (m) return m[1] ? and(_conditionGroup(m[1], srcId), s => !!s.isCommander) : (s) => !!s.isCommander;
  // ("an Employee, a Performer, or a Robot".)
  const parts = t.split(/,? or (?:an? |another )?|, (?:an? )?/);
  if (parts.length > 1) {
    const groups = parts.map(p => _conditionGroup(p, srcId));
    // ("black or green permanent": a list of qualities, not of groups.)
    if (groups.every(Boolean)) return (s, all, who) => groups.some(g => g(s, all, who));
  }
  // "outlaw" (CR 700.12).
  if (/^outlaws?$/.test(t)) return (s) => OUTLAW_CREATURE_TYPES.some(x => (s.subtypes || []).includes(x));
  const g = _countGroupReader(t);
  // "creatures with decayed" (Jadar): a keyword the counts have no word for.
  m = !g && t.match(/^(.+?) with ([a-z]+)$/);
  if (m) return and(_conditionGroup(m[1], srcId), s => (s.abilities || []).flatMap(_abilitiesOnLine).some(a => new RegExp('^' + m[2] + '\\b', 'i').test(a)));
  return g ? (s, all, who) => { try { return !!g.fn(s, all, who); } catch (e) { return false; } } : null;
}
function _countersOn(s, kind) {
  const counters = (s && s.counters) || {};
  return kind ? counters[kind] || 0 : Object.values(counters).reduce((n, v) => n + (v > 0 ? v : 0), 0);
}
function _chosenColorCode(srcId) {
  const src = Battlefield.getPermById(srcId);
  return COLOR_NAMES[String((src && src.chosenColor) || '').toLowerCase()] || null;
}
/* The Auras or Equipment (`kind`) attached to a permanent. */
function _attachedCount(permId, allStates, kind) {
  let n = 0;
  for (const [id, s] of allStates || []) if ((s.subtypes || []).includes(kind) && Battlefield._attachedOfSource(id) === permId) n++;
  return n;
}
const _isOnBoard = (s) => !s.isEmblem && !s.isZoneCard && !s.isSpell;

/* "<Who> controls <what>": you, an / no / each opponent, your opponents, any player, that player, its controller, the chosen player, defending
   player; "a snow land", "no other creatures", "three or more artifacts", "exactly one creature", "the most creatures [or is tied for the
   most]", "more lands than you". Null when either half is not read. */
function _readControls(ct, srcId, selfId, bearer) {
  const m = ct.match(/^(you|an opponent|no opponent|each opponent|your opponents|any player|a player|that player|its controller|the chosen player|defending player) controls? (.+)$/);
  if (!m) return null;
  const who = m[1];
  let group, passes, other = false;
  const most = m[2].match(/^the most ([\w -]+?)( or is tied for the most)?$/);
  const more = m[2].match(/^more ([\w -]+) than you$/);
  const distinct = m[2].match(/^(\w+ or more) (.+) with different (powers|names)$/);
  // "three or more creatures that share a creature type" (Littjara Kinseekers).
  const share = m[2].match(/^(\w+ or more) (.+) that share a creature type$/);
  if (most || more) {
    group = _conditionGroup((most || more)[1], srcId);
    passes = (n, countOf, you) => more ? n > countOf(you)
      : (Battlefield.players || []).every(pl => most[2] ? n >= countOf(pl.id) : n > countOf(pl.id) || countOf(pl.id) === undefined);
    if (most && !most[2]) return null;
  } else {
    // "no Thopters other than this creature" (Thopter Assembly), "no permanents other than this enchantment" (Barren Glory).
    const words = distinct ? `${distinct[1]} ${distinct[2]}` : share ? `${share[1]} ${share[2]}` : m[2].replace(/^(\S+) (.+?) other than this [\w-]+$/, '$1 other $2');
    const w = words.match(/^(no|an?|another|exactly \w+|at least \w+|\w+ or (?:more|fewer)) (other )?(.+)$/);
    if (!w) return null;
    const test = _amountTest(w[1] === 'another' ? 'a' : w[1]);
    if (!test) return null;
    other = w[1] === 'another' || !!w[2];
    group = _conditionGroup(w[3], srcId);
    passes = (n) => test(n);
  }
  if (!group) return null;
  const ofPT = /\bwith (?:different powers?|(?:base )?(?:power|toughness))\b/.test(ct);
  const pred = (state, allStates) => {
    if (!allStates) return true;
    // A test of power in a spell or a fired ability reads the board as it was cast or fired, as power is not final in the layer it applies in.
    const src = Battlefield.getPermById(srcId);
    const snap = ofPT && src && (src._firedAtStates || src._castStates);
    const board = snap && snap.size ? _permanentStates(snap) : allStates;
    const you = _srcState(srcId, state, allStates, bearer).controller;
    const countOf = (id) => {
      const mine = [...board].filter(([pid, s]) => s.controller === id && _isOnBoard(s)
        && !(other && (who === 'you' ? (bearer ? s === state : pid === srcId || pid === selfId) : s === state)) && group(s, board, id));
      if (share) {
        const all = mine.filter(([, s]) => s.isAllCreatureTypes).length, kinds = new Map();
        for (const [, s] of mine) if (!s.isAllCreatureTypes) for (const x of new Set(s.subtypes || [])) if (TypeCatalog.isCreatureType(x)) kinds.set(x, (kinds.get(x) || 0) + 1);
        return all + Math.max(0, ...kinds.values());
      }
      return distinct ? new Set(mine.map(([, s]) => distinct[3] === 'names' ? s.name : Number(s.power) || 0)).size : mine.length;
    };
    const holds = (id) => !!id && passes(countOf(id), countOf, you);
    const players = (Battlefield.players || []).map(pl => pl.id), opponents = players.filter(id => id !== you);
    switch (who) {
      case 'you': return holds(you);
      case 'an opponent': return opponents.some(holds);
      case 'no opponent': return !opponents.some(holds);
      case 'each opponent': return opponents.every(holds);
      case 'your opponents': return passes(opponents.reduce((n, id) => n + countOf(id), 0), countOf, you);
      case 'any player': case 'a player': return players.some(holds);
      case 'the chosen player': return holds(_chosenPlayerOf(srcId));
      case 'defending player': {
        const attacked = _attackedPlayerId(state);
        return attacked ? holds(attacked) : [..._defendingPlayerIds(allStates, you)].some(holds);
      }
      default: return holds(state && state.controller);   // that player, its controller
    }
  };
  if (ofPT) pred._afterPT = true;
  return pred;
}

const BOARD_CONDITION_PARSERS = [
  _readControls,

  // "Enter as a copy of …. If you do, it gains haste" (The Fourteenth Doctor): its own effect, kept beside the copied card's (_withCopy).
  (ct, srcId) => ct !== 'this card is a copy' ? null
    : Object.assign((state, allStates) => { const s = allStates && allStates.get(srcId); return !!(s && s.copied && s.copied.entered); }, { _whileCopy: true }),

  // "the number of permanents is odd" (Chaos Moon).
  (ct) => {
    const m = ct.match(/^the number of (\w+) is (odd|even)$/), group = m && _conditionGroup(m[1].replace(/s$/, ''), null);
    return !m ? null : (state, allStates) => {
      const n = [...(allStates || [])].filter(([, s]) => m[1] === 'permanents' || (group && group(s, allStates, state && state.controller))).length;
      return n % 2 === (m[2] === 'odd' ? 1 : 0);
    };
  },

  // --- The Ring (cards-ring.js) ---
  // "It is your Ring-bearer" (Frodo Baggins), "you control no Ring-bearer" (Dúnedain Rangers), "you chose a creature other than this card as your
  // Ring-bearer" (Gandalf, Friend of the Shire), "the Ring has tempted you two or more times this game" (Frodo, Adventurous Hobbit).
  (ct, srcId, selfId) => {
    const you = (state) => (Battlefield.getPermById(srcId) || state || {}).controller || (state && state.controller);
    const bearers = (state, all) => [...(all || [])].filter(([, s]) => _isRingBearer(s) && s.controller === you(state));
    if (/^(?:it|this card|this creature) is your ring-bearer$/.test(ct)) return (state) => _isRingBearer(state);
    if (/^(?:it|this card|this creature) (?:isn't|is not) your ring-bearer$/.test(ct)) return (state) => !_isRingBearer(state);
    const some = ct.match(/^you (?:control (an?|no)|(don't) control an?) ring-bearer$/);
    if (some) return (state, all) => !!bearers(state, all).length === /^an?$/.test(some[1] || '');
    if (/^you chose a creature other than (?:it|this \w+) as your ring-bearer$/.test(ct)) return (state, all) => bearers(state, all).some(([id]) => id !== srcId && id !== selfId);
    const times = ct.match(/^the ring has tempted you (\w+ or more) times this game$/), test = times && _amountTest(times[1]);
    return test ? (state) => test(Battlefield._ringCounts[you(state)] || 0) : null;
  },

  // --- The permanent itself ("it") ---
  // "it is attacking alone" (Dream Prowler, Security Bypass; CR 506.5), "it is not attacking or blocking" (The Muckslinger Gang).
  (ct) => /^it is attacking alone$/.test(ct) ? (state, allStates) => {
    const attacking = (s) => ((s && s.traits) || []).includes('Attacking');
    return attacking(state) && [...(allStates || [])].filter(([, s]) => attacking(s)).length === 1;
  } : null,
  (ct) => /^it (?:isn't|is not) attacking or blocking$/.test(ct) ? (s) => !(s.traits || []).some(t => t === 'Attacking' || t === 'Blocking') : null,
  // "two or more creatures are blocking it" (Rampaging Cyclops).
  (ct) => {
    const m = ct.match(/^(\w+ or more) creatures are blocking it$/), test = m && _amountTest(m[1]);
    return test ? (state, allStates) => test([...(allStates || [])].filter(([, s]) => (s.traits || []).includes('Blocking') && s.blockingId === state.permId).length) : null;
  },
  // "it is face down" (Unable to Scream), "it isn't legendary" (Stunning Strike).
  (ct) => {
    const m = ct.match(/^it (is|isn't|is not) (face down|legendary)$/);
    return m ? (s) => (m[2] === 'legendary' ? (s.supertypes || []).includes('Legendary') : !!s.isFaceDown) === (m[1] === 'is') : null;
  },
  // "it is a basic Mountain" (Goblin Caves), "it is a Detective you control" (Burden of Proof): more than one word, which the older entries
  // read by the last one or not at all.
  (ct, srcId, selfId, bearer) => {
    const m = ct.match(/^it is an? (\S+ .+?)( you control)?$/) || ct.match(/^it is an? (\S+)( you control)$/);
    const group = m && !/\bor\b/.test(m[1]) && _conditionGroup(m[1], srcId);
    return group ? (state, allStates) => (!m[2] || state.controller === _srcState(srcId, state, allStates, bearer).controller) && group(state, allStates, state.controller) : null;
  },
  // "its power is 3 or less" (Thieves' Tools), "this creature's power is 5 or greater" (Karsus Depthguard), "equipped creature's toughness is
  // greater than its power" (Bark of Doran): power and toughness as layer 7 leaves them. (Not of a spell or a fired ability, which asks
  // once, as it resolves: _onResolution.)
  (ct, srcId, selfId, bearer, once) => {
    if (once) return null;
    const m = ct.match(/^(its|this [\w-]+'s) (power|toughness) is (\w+ or (?:more|greater|less|fewer))$/);
    const test = m && _amountTest(m[3]);
    const wide = /^(?:its|(?:equipped|enchanted) creature's) toughness is greater than its power$/.test(ct);
    if (!test && !wide) return null;
    const pred = (state, allStates) => {
      if (wide) {
        const on = /^its/.test(ct) ? state : allStates && allStates.get(Battlefield._attachedOfSource(srcId));
        return !!on && (Number(on.toughness) || 0) > (Number(on.power) || 0);
      }
      const s = m[1] === 'its' ? state : (allStates && allStates.get(selfId)) || state;
      return !!s && test(Number(s[m[2]]) || 0);
    };
    pred._afterPT = true;
    return pred;
  },

  // --- Attached ---
  // "two or more Equipment are attached to it" (Balan, Brass Knuckles), "it is enchanted by exactly one Aura" (Timber Paladin).
  (ct) => {
    const m = ct.match(/^(\w+ or more) equipment are attached to it$/) || ct.match(/^it is enchanted by (exactly \w+|\w+ or more) auras?$/);
    const test = m && _amountTest(m[1]);
    const kind = /^it\b/.test(ct) ? 'Aura' : 'Equipment';
    return test ? (state, allStates) => test(_attachedCount(state.permId, allStates, kind)) : null;
  },
  // "this Equipment is attached to a creature" (Conqueror's Flail, The Reality Chip).
  (ct) => /^it is attached to a creature$/.test(ct) ? (state, allStates) => {
    const on = allStates && allStates.get(Battlefield._attachedOfSource(state.permId));
    return !!on && (on.types || []).includes('Creature');
  } : null,
  // "another Aura is attached to enchanted creature" (Face of Divinity).
  (ct, srcId) => /^another aura is attached to enchanted creature$/.test(ct) ? (state, allStates) => {
    const on = Battlefield._attachedOfSource(srcId), src = allStates && allStates.get(srcId);
    return !!on && _attachedCount(on, allStates, 'Aura') - ((src && (src.subtypes || []).includes('Aura')) ? 1 : 0) > 0;
  } : null,
  // "another player controls enchanted creature" (Dog Umbra).
  (ct, srcId, selfId, bearer) => /^another player controls enchanted creature$/.test(ct) ? (state, allStates) => {
    const on = allStates && allStates.get(Battlefield._attachedOfSource(srcId));
    return !!on && on.controller !== _srcState(srcId, state, allStates, bearer).controller;
  } : null,
  // "this card is on the battlefield, …" (Mirran Safehouse, Haakon, Stromgald Scourge): so it is, while its ability is there to be read.
  (ct) => /^(?:it|this [\w-]+) is on the battlefield$/.test(ct) ? () => true : null,
  // "it is of the pair of this creature": what the parser writes for soulbond's "this creature is paired with another creature, both creatures
  // …" (CR 702.95). The permanent asked about is this creature or the one it is paired with (Battlefield.setPaired).
  (ct, srcId, selfId) => /^it is of the pair of this creature$/.test(ct) ? (state, allStates) => {
    const other = _pairedState(state, allStates);
    return !!other && (state.permId === selfId || other.permId === selfId);
  } : null,
  (ct) => /^it is paired with another creature$/.test(ct) ? (state, allStates) => !!_pairedState(state, allStates) : null,

  // --- Counters ---
  // "there is exactly one tide counter on this creature" (Homarid), "it has no shell counters on it" (Roc Hatchling).
  (ct, srcId, selfId) => {
    const m = ct.match(/^there (?:is|are) (exactly \w+|an?|no|\w+ or (?:more|fewer)) (?:([\w+/-]+) )?counters? on (it|this [\w-]+)$/)
      || ct.match(/^it has (no|exactly \w+) (?:([\w+/-]+) )?counters? on (it)$/);
    const test = m && _amountTest(m[1]);
    return test ? (state, allStates) => test(_countersOn(m[3] === 'it' ? state : (allStates && allStates.get(selfId)) || Battlefield.getPermById(selfId), m[2])) : null;
  },
  // "there are three or more different kinds of counters among creatures you control" (Hundred-Battle Veteran), "four or more lore counters
  // among Sagas you control" (Tom Bombadil).
  (ct, srcId, selfId, bearer) => {
    const m = ct.match(/^there are (\w+ or more) (different kinds of |(?:[\w+/-]+ )?)counters among (.+?) you control$/);
    const test = m && _amountTest(m[1]), group = m && _conditionGroup(m[3], srcId);
    if (!test || !group) return null;
    return (state, allStates) => {
      const you = _srcState(srcId, state, allStates, bearer).controller;
      const mine = [...(allStates || [])].filter(([, s]) => s.controller === you && _isOnBoard(s) && group(s, allStates, you)).map(([, s]) => s);
      if (/^different/.test(m[2])) return test(new Set(mine.flatMap(s => Object.keys(s.counters || {}).filter(k => s.counters[k] > 0))).size);
      return test(mine.reduce((n, s) => n + _countersOn(s, m[2].trim()), 0));
    };
  },

  // --- The whole board ---
  // "creatures you control have total power 8 or greater" (Surrak, the Hunt Caller: formidable), "… total toughness 10 or greater" (Betor).
  (ct, srcId, selfId, bearer) => {
    const m = ct.match(/^creatures you control have total (power|toughness) (\w+ or (?:greater|less))$/), test = m && _amountTest(m[2]);
    if (!test) return null;
    const pred = (state, allStates) => {
      const you = _srcState(srcId, state, allStates, bearer).controller;
      return test([...(allStates || [])].filter(([, s]) => _isOnBoard(s) && s.controller === you && (s.types || []).includes('Creature'))
        .reduce((n, [, s]) => n + (Number(s[m[1]]) || 0), 0));
    };
    pred._afterPT = true;
    return pred;
  },
  // "you control the artifact with the greatest mana value or tied for the greatest mana value" (Padeem), "you control each creature on the
  // battlefield with the greatest power" (Might Makes Right).
  (ct, srcId, selfId, bearer) => {
    const m = ct.match(/^you control the (\w+) with the greatest (mana value|power|toughness) or tied for the greatest (?:mana value|power|toughness)$/)
      || ct.match(/^you control (?:(each) )(\w+) on the battlefield with the greatest (mana value|power|toughness)$/);
    const each = m && m[1] === 'each', group = m && _conditionGroup(each ? m[2] : m[1], srcId), key = m && ({ 'mana value': 'manaValue' }[m[each ? 3 : 2]] || m[each ? 3 : 2]);
    if (!group) return null;
    const pred = (state, allStates) => {
      const you = _srcState(srcId, state, allStates, bearer).controller;
      const those = [...(allStates || [])].map(([, s]) => s).filter(s => _isOnBoard(s) && group(s, allStates, s.controller));
      const top = Math.max(...those.map(s => Number(s[key]) || 0)), best = those.filter(s => (Number(s[key]) || 0) === top);
      return best.length > 0 && best[each ? 'every' : 'some'](s => s.controller === you);
    };
    if (key !== 'manaValue') pred._afterPT = true;
    return pred;
  },
  // "all nonland permanents you control are white" (Zealots en-Dal).
  (ct, srcId, selfId, bearer) => {
    const m = ct.match(/^all (.+) you control are (white|blue|black|red|green)$/), group = m && _conditionGroup(m[1], srcId);
    return group ? (state, allStates) => {
      const you = _srcState(srcId, state, allStates, bearer).controller;
      return [...(allStates || [])].every(([, s]) => !_isOnBoard(s) || s.controller !== you || !group(s, allStates, you) || (s.colors || []).includes(COLOR_NAMES[m[2]]));
    } : null;
  },
  // "ten or more lands are on the battlefield" (Limited Resources), "all nonartifact creatures share a color" (Common Cause's "they
  // all", written out by the parser).
  (ct, srcId) => {
    const m = ct.match(/^(\w+ or more) (.+) are on the battlefield$/), test = m && _amountTest(m[1]);
    const share = ct.match(/^all (.+) share a color$/);
    const group = (test || share) && _conditionGroup((share || [])[1] || m[2], srcId);
    if (!group) return null;
    return (state, allStates) => {
      const those = [...(allStates || [])].filter(([, s]) => _isOnBoard(s) && group(s, allStates, s.controller)).map(([, s]) => s);
      return share ? Object.values(COLOR_NAMES).some(c => those.every(s => (s.colors || []).includes(c))) : test(those.length);
    };
  },
  // "black is the most common color among all permanents or is tied for most common" (Goham Djinn), "the chosen color is the most common color
  // among nontoken permanents the chosen player controls but isn't tied for most common" (Call to Arms).
  (ct, srcId) => {
    const m = ct.match(/^(the chosen color|white|blue|black|red|green) is the most common color among (.+?)( the chosen player controls)? (or is|but isn't) tied for most common$/);
    const group = m && _conditionGroup(m[2].replace(/^all /, ''), srcId);
    if (!group) return null;
    return (state, allStates) => {
      const color = COLOR_NAMES[m[1]] || _chosenColorCode(srcId), player = m[3] ? _chosenPlayerOf(srcId) : null;
      if (!color || (m[3] && !player)) return false;
      const those = [...(allStates || [])].filter(([, s]) => _isOnBoard(s) && (!player || s.controller === player) && group(s, allStates, s.controller));
      const count = (c) => those.filter(([, s]) => (s.colors || []).includes(c)).length;
      return Object.values(COLOR_NAMES).every(c => c === color || (m[4] === 'or is' ? count(color) >= count(c) : count(color) > count(c)));
    };
  },
  // "your devotion to white and black is seven or greater" (March of the Canonized).
  (ct, srcId, selfId, bearer) => {
    const m = ct.match(/^your devotion to .+ is (\w+ or (?:greater|more|less))$/), test = m && _amountTest(m[1]), letters = m && _devotionColors(ct);
    return test && letters ? (state, allStates) => test(_devotionTo(letters, allStates || new Map(), _srcState(srcId, state, allStates, bearer).controller)) : null;
  },
  // "you have a full party" (Multiclass Baldric; CR 700.8).
  (ct, srcId, selfId, bearer) => /^you have a full party$/.test(ct) ? (state, allStates) => {
    const you = _srcState(srcId, state, allStates, bearer).controller;
    return _partySize(PARTY_TYPES, allStates || new Map(), you) === PARTY_TYPES.length;
  } : null,

  // --- Exile ---
  // "there are three or more cards exiled with this creature" (Veteran Survivor), "four or more card types among cards exiled with this
  // creature" (Keen-Eyed Curator), "an opponent owns a card in exile" (Warden of the Beyond).
  (ct, srcId, selfId, bearer) => {
    if (/^an opponent owns a card in exile$/.test(ct)) {
      return (state, allStates) => { const you = _srcState(srcId, state, allStates, bearer).controller; return (Battlefield.exile || []).some(e => e.owner && e.owner !== you); };
    }
    if (/^a card is exiled with (?:it|this [\w-]+)$/.test(ct)) return () => (Battlefield.exile || []).some(e => e.exiledWithId === selfId);   // (Redemptor Dreadnought)
    const m = ct.match(/^there are (\w+ or more) (card types among )?cards exiled with this [\w-]+$/), test = m && _amountTest(m[1]);
    if (!test) return null;
    return () => {
      const cards = (Battlefield.exile || []).filter(e => e.exiledWithId === selfId);
      return test(m[2] ? new Set(cards.filter(e => !e.isFaceDown).flatMap(e => parseTypeLine(_zoneCardFront(e.card).type_line || '').types)).size : cards.length);
    };
  },

  // --- Players (Game State) ---
  // "your life total is less than or equal to half your starting life total" (Bane), "an opponent's life total is less than half their …"
  // (Anya), "your life total is greater than or equal to your starting life total" (Path of Bravery).
  (ct, srcId, selfId, bearer) => {
    const m = ct.match(/^(your|an opponent's) life total is (less|greater) than( or equal to)? (half )?(?:your|their) starting life total$/);
    if (!m) return null;
    const holds = (gs) => {
      const than = gs.startingLife / (m[4] ? 2 : 1);
      return m[2] === 'less' ? gs.currentLife < than || (!!m[3] && gs.currentLife === than) : gs.currentLife > than || (!!m[3] && gs.currentLife === than);
    };
    return (state, allStates) => {
      const you = _srcState(srcId, state, allStates, bearer).controller;
      return (Battlefield.players || []).some(pl => (m[1] === 'your') === (pl.id === you) && !!pl.gameState && holds(pl.gameState));
    };
  },
  // "a player has more life than each other player" (Wild Dogs), "a player has more cards in hand than each other player" (Sokenzan Renegade),
  // "a player controls more creatures than each other player" (Wild Mammoth).
  (ct, srcId) => {
    const m = ct.match(/^a player (?:has more (life|cards in hand)|controls more (.+?)) than each other player$/);
    const group = m && m[2] && _conditionGroup(m[2], srcId);
    if (!m || (m[2] && !group)) return null;
    return (state, allStates) => {
      const counts = (Battlefield.players || []).map(pl => m[1] ? Number((pl.gameState || {})[m[1] === 'life' ? 'currentLife' : 'handSize']) || 0
        : [...(allStates || [])].filter(([, s]) => s.controller === pl.id && _isOnBoard(s) && group(s, allStates, pl.id)).length).sort((a, b) => b - a);
      return counts.length > 1 && counts[0] > counts[1];
    };
  },
  // "you control more Elf creatures than each other player" (Peer Pressure).
  (ct, srcId, selfId, bearer) => {
    const m = ct.match(/^you control more (.+?) than each other player$/), group = m && _conditionGroup(m[1], srcId);
    return group ? (state, allStates) => {
      const you = _srcState(srcId, state, allStates, bearer).controller;
      const of = (who) => [...(allStates || [])].filter(([, s]) => s.controller === who && _isOnBoard(s) && group(s, allStates, who)).length;
      return (Battlefield.players || []).every(pl => pl.id === you || of(you) > of(pl.id));
    } : null;
  },
  // "defending player is poisoned" (Septic Rats).
  (ct, srcId, selfId, bearer) => /^defending player is poisoned$/.test(ct) ? (state, allStates) => {
    const attacked = _attackedPlayerId(state), you = _srcState(srcId, state, allStates, bearer).controller;
    return (attacked ? [attacked] : [..._defendingPlayerIds(allStates, you)]).some(id => ((Battlefield.getPlayer(id) || {}).gameState || {}).poisonCounters > 0);
  } : null,
  // "you have more cards in hand than each opponent" (Okina Nightwatch), "you've drawn two or more cards this turn" (Evangel of Synthesis),
  // "you've completed a dungeon" (Nadaar; CR 309.7).
  (ct, srcId, selfId, bearer) => {
    const of = (test) => (state, allStates) => {
      const you = _srcState(srcId, state, allStates, bearer).controller;
      const mine = (Battlefield.players || []).find(pl => pl.id === you);
      return !!mine && test(mine.gameState || {}, Battlefield.players.filter(pl => pl.id !== you).map(pl => pl.gameState || {}));
    };
    // "you have more life than an opponent" (Glorious Enforcer), "you have less life than each opponent".
    const life = ct.match(/^you have (more|less) life than (an|each) opponent$/);
    if (life) {
      return of((gs, others) => others.length > 0 && others[life[2] === 'an' ? 'some' : 'every'](o => life[1] === 'more' ? gs.currentLife > o.currentLife : gs.currentLife < o.currentLife));
    }
    if (/^you have more cards in hand than each opponent$/.test(ct)) return of((gs, others) => others.every(o => (gs.handSize || 0) > (o.handSize || 0)));
    const drawn = ct.match(/^you(?:'ve| have) drawn (\w+ or more) cards this turn$/), test = drawn && _amountTest(drawn[1]);
    if (test) return of(gs => test(gs.drawsThisTurn || 0));
    const dungeon = ct.match(/^you(?:'ve| have)( not)? completed a dungeon$|^you haven't completed a dungeon$/);
    return dungeon ? of(gs => !!gs.hasCompletedDungeon === !(dungeon[1] || /haven't/.test(ct))) : null;
  },
];

/* Who a permanent is paired with: that permanent's state, or null while either is gone, no creature, or under another player's control
   (CR 702.95e). */
function _pairedState(state, allStates) {
  const other = state && state.pairedWith && allStates && allStates.get(state.pairedWith);
  return other && other.pairedWith === state.permId && other.controller === state.controller
    && (state.types || []).includes('Creature') && (other.types || []).includes('Creature') ? other : null;
}
