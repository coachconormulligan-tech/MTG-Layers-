/* cards-analyze.js: what the Analyze pop-up (ui-modal-analyze.js) says of a card: which effects each line of its text makes, and in which layers. DOM-free.

   Nothing is read here. A permanent's own effects say which line they come from (effect._line), and an ability that has to resolve first is fired as
   the site fires it, on a scratch board with this card alone, and has the effects of the row that makes. So the pop-up can't say something else than
   the board does. (Until 2026-12-27 it matched the words of a line with those of an effect, and read an ability's text a second time by itself.) */

/* The parts of a saved permanent (Battlefield.serialize) that are the card as it is: its face and the choices made for it. Not its counters, picks,
   attachments and what it copies. */
const _ANALYZED_KEYS = ['id', 'scryfallData', 'isSpell', 'faceIndex', 'isToken', 'owner', 'timestamp', 'enteredWith', 'hasXValue', 'xValue', 'chosenCreatureType',
  'chosenColor', 'copyColors', 'chosenCardName', 'chosenLandType', 'chosenCardType', 'chosenAbilities', 'chosenSide', 'chosenForm', 'chosenOption', 'chosenParity', 'chosenPlayerId'];

Object.assign(Battlefield, {
  /* Runs fn on a board of its own, made from `data` as a saved board is opened, and puts the real one back as it was, every object the same one. */
  onScratchBoard(data, fn) {
    const kept = {}, own = new Set(Object.keys(this));
    for (const [key, d] of Object.entries(Object.getOwnPropertyDescriptors(this))) if ('value' in d && typeof d.value !== 'function') kept[key] = d.value;
    for (const [key, v] of Object.entries(kept)) if (v instanceof Map) this[key] = new Map(); else if (v instanceof Set) this[key] = new Set(); else if (Array.isArray(v)) this[key] = [];
    try {
      this._noTapCosts = true;
      this.restore(data);
      return fn();
    } finally {
      const version = this._cacheVersion;
      for (const key of Object.keys(this)) if (!own.has(key)) delete this[key];
      Object.assign(this, kept);
      this._cacheVersion = Math.max(version, kept._cacheVersion) + 1;   // (what is kept by version must not answer for the scratch board)
    }
  },
});

/* The number an X nobody has chosen stands as on the scratch board; _aaDescribeEffect writes it as X again. */
const _ANALYZED_X = 7919;
/* What answers a choice nobody has made. */
const _ANALYZED_CHOICES = [['needsChosenCreatureType', 'chosenCreatureType', 'setChosenCreatureType', 'Brushwagg'],
  ['needsChosenColor', 'chosenColor', 'setChosenColor', 'R'], ['needsChosenLandType', 'chosenLandType', 'setChosenLandType', 'Forest']];
/* The same for a choice made of words of its own (_optionChoiceOf), where nothing at all happens before it is made: by its kind. */
const _ANALYZED_OPTIONS = { direction: 'Left', landPair: 'Forest to Island' };

/* Keywords that are activated abilities (CR 702.6a to 702.184a), as a line begins with them. */
const _KEYWORD_ACTIVATED = /^(?:equip|cycling|\w+cycling|ninjutsu|transmute|forecast|aura swap|fortify|transfigure|reinforce|unearth|level up|scavenge|outlast|crew|embalm|eternalize|encore|boast|reconfigure|craft|saddle|exhaust|station|power-up)\b/i;
/* A replacement effect the site fires as if it were a trigger (_readAsTrigger: Harmonious Emergence, Khârn). */
const _INSTEAD_RE = /^\s*If [^.]*\bwould\b[^.]*\binstead\b/i;
/* What pressing an ability leads to: the text each way of firing it fires, with the mode it is (its place among the "• …" lines), null without modes.
   A color it asks for is red (said as "the chosen color"), a vote is won by the first option: which one changes no layer. */
function _waysToFire(ab) {
  const finish = (text) => {
    const vote = parseVoteOptions(text), withColor = _colorQuestion(text);
    if (vote && vote.decidedByMost) return vote.options.map(o => ({ text: resolveVoteText(text, [o]) }));
    const colorAsked = !!withColor || _SPELL_COLORS_RE.test(text);
    return [{ text: withColor ? withColor('red') : colorAsked ? _writeSpellColors(text, ['red']) : text, colorAsked }];
  };
  if (ab.severalText) return [{ text: ab.severalText, mode: null, several: true }];
  if (ab.options && ab.options.length >= 2) return ab.options.flatMap((o, mode) => o === null ? [] : finish(o).map(way => ({ ...way, mode })));
  return finish(ab.effectText).map(way => ({ ...way, mode: null }));
}

/* "Put a +1/+1 counter on …": the site places no counters (the player does), so the layer they apply in is said from the words. */
function _counterEffectsSaid(text) {
  const out = [];
  for (const m of String(text).matchAll(/\bputs? (?:up to )?(?:an?|one|two|three|four|five|six|seven|eight|nine|ten|x|that many|\d+) ([+-]\d+\/[+-]\d+|[a-z]+(?: strike)?) counters?\b/gi)) {
    if (/[+-]/.test(m[1])) out.push({ layer: '7c', type: EFFECT_TYPE.ADD_COUNTERS, params: { counterType: m[1] } });
    else if (KEYWORD_LIST.includes(m[1].toLowerCase())) out.push({ layer: '6', type: EFFECT_TYPE.KEYWORD_COUNTER, params: { keyword: m[1].toLowerCase() } });
  }
  return out;
}

/* The lines of the card's text, in order: [{ text, lineIndex, kind, effects, emblem }].
   kind: 'static', 'triggered', 'activated', 'replacement', 'chapter', 'spell', or null for a line with nothing to say of (a keyword, a line of flavor).
   effects: what the line makes, each once; empty for an ability that does a one-time thing. emblem: what the emblem it gives does.
   `perm` is one on the board; nothing on the board changes. */
function analyzeAbilities(perm) {
  const record = Battlefield.serialize().perms.find(r => r.id === perm.id);
  if (!record) return [];
  const only = Object.fromEntries(_ANALYZED_KEYS.map(k => [k, record[k]]));
  // (A Room says what both its halves do, whichever doors are open.)
  if (perm.roomLocked && perm.isRoom) only.roomLocked = perm.roomLocked.map(() => false);
  const seat = (id, isYourTurn) => ({ id, name: Battlefield.getPlayerName(id), gameState: { ...DEFAULT_GAME_STATE, isYourTurn } });
  const other = (Battlefield.players.find(p => p.id !== record.owner) || {}).id || 'player_other';
  const data = { version: 1, perms: [{ ...only, controller: record.owner }], effects: [], players: [seat(record.owner, true), seat(other, false)],
    activePlayerId: record.owner, silverBorder: Battlefield.silverBorder, explanationMode: Battlefield.explanationMode };
  return Battlefield.onScratchBoard(data, () => _analyzeAlone(Battlefield.permanents.find(p => !p.isManualEffect && (!p.isEmblem || p.commandKind) && !p.abilitySourceId)));
}

function _analyzeAlone(card) {
  if (!card) return [];
  const text = card.oracleText || '';
  const lines = text.split('\n').map((text, lineIndex) => ({ text, lineIndex, kind: null, effects: [], emblem: [] }));
  const isLayered = (e) => e.layer && !_isMarkerOnly(e) && !e._isAttachTracker && !e._isAttachHolder && !e._playerRule;
  const give = (line, effs, to = 'effects', asked = askedOfCard) => {
    for (const plain of effs) {
      const e = asked.length ? { ...plain, _asked: asked } : plain;
      const key = e.layer + _aaDescribeEffect(e);
      if (isLayered(e) && !line[to].some(o => o.layer + _aaDescribeEffect(o) === key)) line[to].push({ ...e, id: `_aa_${line.lineIndex}_${to}_${line[to].length}` });
    }
  };
  const chapterOf = (line) => _chapterNumbersOf(line.text).length > 0;
  // What a row (or the card) asks is answered, as nothing that refers to it applies before: an X, a color, a type. (_asked: which words are then
  // said as "the chosen …".)
  const answer = (row) => {
    if (row.hasXValue && row.xValue == null) Battlefield.setXValue(row.id, _ANALYZED_X);
    const asked = [];
    for (const [needs, key, set, stand] of _ANALYZED_CHOICES) if (row[needs] && !row[key]) { Battlefield[set](row.id, stand); asked.push(needs); }
    const option = row.needsChosenOption && !row.chosenOption && row.optionChoice && _ANALYZED_OPTIONS[row.optionChoice.kind];
    if (option) { Battlefield.setChosenOption(row.id, option); asked.push(row.optionChoice.kind); }
    // (Inniaz: a row for each player.)
    if (/\beach player gains control of\b.*\bto their right\b/i.test(row.abilityFullText || '')) asked.push('eachPlayer');
    return asked;
  };
  const askedOfCard = answer(card);

  // What it does by itself: each effect says which line it is.
  for (const e of Battlefield.effects.filter(x => x.sourceId === card.id && isLayered(x))) {
    const line = _analyzedLine(lines, card, e);
    if (!line) continue;
    // (A level or a solved Case gives the card the very ability this line is: that is read below, as the ability it is.)
    const given = e.type === EFFECT_TYPE.ADD_ABILITY && e.selfTarget && String(e.params.ability || '');
    const start = (t) => t.replace(/\bthis \w+/gi, 'this').toLowerCase().slice(0, 25);
    if (given && /^(?:when|whenever|at)\b|^[^"]*:/i.test(given) && start(_stripAbilityWord(line.text.trim())) === start(given)) continue;
    give(line, [e]);
    line.kind = card.isSpell ? 'spell' : chapterOf(line) ? 'chapter' : _KEYWORD_ACTIVATED.test(line.text) ? 'activated' : 'static';
  }
  if (card.isSpell) {
    // (Not what is only about casting it: its costs, a keyword such as flashback, the header of its modes.)
    const casting = (t) => /^(?:this spell |as an additional cost|you may cast this |choose (?:one|two|three|any number|up to)\b|spree$)/i.test(t) || KEYWORD_LIST.some(k => t.toLowerCase().startsWith(k) && /^(?:[ \u2014\d{]|$)/.test(t.slice(k.length)) && !/[.] *$/.test(t));
    for (const line of lines) if (line.kind || line.text.trim() && !casting(line.text.trim())) { line.kind = 'spell'; give(line, _counterEffectsSaid(line.text)); }
    _analyzedEmblems(card, lines, give);
    return lines.filter(l => l.text.trim());
  }

  // What it does once an ability has resolved. (Every chapter has come and every level is reached: it is the text that is asked about.)
  const abilities = card.printedAbilities || [];
  card.counters = { ...card.counters, lore: 99 };
  const states = Battlefield.getAllFinalStates();
  const listed = [...Battlefield.triggersOf(card.id, abilities).map(a => ({ ...a, kind: 'triggered' })), ...Battlefield.extractActivatedAbilities(abilities).map(a => ({ ...a, kind: 'activated' }))];
  const taken = new Map();   // the place in printedAbilities → its line
  const lineOf = (index) => {
    if (taken.has(index)) return taken.get(index);
    const said = String(abilities[index] || '').trim(), free = lines.filter(l => ![...taken.values()].includes(l));
    const words = (t) => new Set(t.toLowerCase().match(/[a-z0-9{}+-]+/g) || []), mine = words(said);
    // (A line may have a choice made for the card written into it, "of the chosen type": then the one with most of the same words.)
    const alike = (l) => { const its = words(l.text); return [...mine].filter(w => its.has(w)).length / Math.max(mine.size, its.size, 1); };
    const line = said && (free.find(l => l.text.trim() === said) || free.find(l => l.text.includes(said)) || lines.find(l => l.text.includes(said) || said.includes(l.text.trim()) && l.text.trim()) ||
      free.filter(l => alike(l) > 0.35).sort((a, b) => alike(b) - alike(a))[0]) || null;
    taken.set(index, line);
    return line;
  };
  for (const ab of listed) {
    const line = lineOf(ab.index % 1000);
    if (!line) continue;
    if (!line.kind) line.kind = _chapterNumbersOf(line.text).length ? 'chapter' : _INSTEAD_RE.test(line.text) ? 'replacement' : ab.kind;
    // (Its modes are the "• …" lines below it, or the rows of its d20 table.)
    const modes = [];
    for (let i = line.lineIndex + 1; i < lines.length && /^\s*(?:•|\d+(?:[\u2014-]\d+)? \|)/.test(lines[i].text); i++) modes.push(lines[i]);
    for (const way of _waysToFire(ab)) {
      const own = way.mode !== null && modes[way.mode] || line, permanents = Battlefield.permanents.slice(), effects = Battlefield.effects.slice();
      const row = _fireAlone(card, ab, way.text, states);
      if (own !== line && !own.kind) own.kind = line.kind;
      if (row) {
        const asked = [...askedOfCard, ...answer(row), ...(way.colorAsked ? ['needsChosenColor'] : [])];
        for (const e of Battlefield.effects.filter(x => x.sourceId === row.id)) {
          const to = way.several && e.modalModeIndex !== undefined && modes[e.modalModeIndex] || own;
          give(to, [e], 'effects', asked);
        }
        _analyzedEmblems(row, [own], give);
      }
      if (way.several) for (const m of modes) { m.kind = m.kind || line.kind; give(m, _counterEffectsSaid(m.text)); }
      else give(own, _counterEffectsSaid(way.text));
      Battlefield.permanents = permanents;
      Battlefield.effects = effects;
      Battlefield._invalidate();
    }
    if (ab.isMonstrosity) give(line, _counterEffectsSaid('put a +1/+1 counter'));
  }
  // (One the site has no button for, or that works from another zone.)
  for (const line of lines) if (!line.kind && /^(?:when|whenever|at)\b/i.test(_stripAbilityWord(line.text))) { line.kind = 'triggered'; give(line, _counterEffectsSaid(line.text)); }
  // (A Saga's chapter that does a one-time thing, with nothing to fire.)
  for (const line of lines) if (!line.kind && chapterOf(line)) { line.kind = 'chapter'; give(line, _counterEffectsSaid(line.text)); }
  return lines.filter(l => l.text.trim());
}

/* Fires one ability of the card as the page does (ui-abilities.js): the row it makes, or null. */
function _fireAlone(card, ab, text, states) {
  if (ab.isRenown || ab.isMonstrosity || ab.isEquip || ab.isReconfigure || ab.isFortify) return null;
  if (ab.isCrew || ab.isSaddle) return Battlefield[ab.isCrew ? 'applyCrew' : 'applySaddle'](card.id, ab.index, ab.fullText) || null;
  if (ab.kind === 'activated') return Battlefield.addActivatedAbility(card.id, ab.index, text, ab.fullText, states) || null;
  const row = Battlefield.addTriggeredAbility(card.id, ab.index, text, ab.fullText, states);
  if (!row) return null;
  Battlefield.injectTriggeredExchange(row, card.id, text);
  Battlefield.injectTriggeredBecomesLand(row, card.id, text);
  return row;
}

/* What the emblems a row gives do, under the line that gives them. */
function _analyzedEmblems(row, lines, give) {
  for (const e of Battlefield.effects.filter(x => x.sourceId === row.id && x._emblemMarker)) {
    const line = lines.length === 1 ? lines[0] : lines.find(l => /\bemblem\b/i.test(l.text));
    if (!line) continue;
    const emblem = Battlefield.addEmblem({ name: 'Emblem', layout: 'emblem', type_line: 'Emblem', oracle_text: e._emblemMarker.text, colors: [] });
    give(line, Battlefield.effects.filter(x => x.sourceId === emblem.id), 'emblem');
  }
}

/* The line one of the card's own effects comes from: the one it says, a mode's own line, the line of its level or station symbol, else the one that
   shares the most words with it. */
function _analyzedLine(lines, card, e) {
  const bullets = lines.filter(l => /^\s*(?:•|\+\s*\{)/.test(l.text));
  if (e.modalModeIndex !== undefined && bullets[e.modalModeIndex]) return bullets[e.modalModeIndex];
  // (Awaken and earthbend are written out as "Target land you control becomes a 0/0 …".)
  const writtenOut = card.isSpell && /^Target land /.test(e.desc || '') && lines.find(l => /^awaken \d|\bearthbend\b/i.test(l.text));
  if (writtenOut) return writtenOut;
  let among = lines.filter(l => l.text.trim());
  if (typeof e._line === 'number' && lines[e._line] && lines[e._line].text.trim()) return lines[e._line];
  const block = typeof e._line === 'string' && /^(?:Station (\d+\+)|Level (.+))$/.exec(e._line);
  if (block) {
    const from = lines.findIndex(l => block[1] ? l.text.startsWith(block[1]) : l.text.toLowerCase().startsWith('level ' + block[2].toLowerCase()));
    if (from >= 0) {
      let to = from + 1;
      while (to < lines.length && !/^(?:LEVEL |\d+\+ *\|)/.test(lines[to].text)) to++;
      among = lines.slice(from, to);
    }
  }
  if (among.length === 1) return among[0];
  const p = e.params || {}, said = [...(p.types || []), ...(p.subtypes || []), ...(p.supertypes || []), ...(p.colors || []).map(_aaColorName), p.ability || '',
    p.power != null ? `${p.power}/${p.toughness}` : '', String(e.desc || '').split(' Applies to: ')[0]].join(' ').toLowerCase();
  const words = new Set((said.match(/[a-z0-9'+\-/]+/g) || []).filter(w => w.length > 2));
  // (What a symbol gives besides its line, the power and toughness of its box, is at the symbol.)
  let best = block && among[0] !== lines.find(l => l.text.trim()) ? among[0] : null, most = 0;
  for (const l of among) {
    const has = new Set(l.text.toLowerCase().match(/[a-z0-9'+\-/]+/g) || []), n = [...words].filter(w => has.has(w)).length;
    if (n > most) { most = n; best = l; }
  }
  return best;
}

function _aaColorName(c) {
  const map = { W: 'white', U: 'blue', B: 'black', R: 'red', G: 'green' };
  return map[c] || (typeof c === 'string' ? c.toLowerCase() : '');
}

/* Concise player-facing description per effect (right-pane rows), built from params rather than eff.desc. */
function _aaArticle(s) { return /^[aeiou]/i.test(s) ? 'an ' : 'a '; }

function _aaAbilityLabel(ab) {
  ab = String(ab || '').trim();
  if (/^(?:when|whenever|at|\{)/i.test(ab)) return `"${ab}"`;
  return ab.toLowerCase();
}

/* (An X nobody has chosen is written as X.) */
function _aaDescribeEffect(eff) {
  const said = _aaDescribed(eff).replace(new RegExp(String(_ANALYZED_X), 'g'), 'X');
  const asked = eff._asked || [], type = (word) => new RegExp(`\\b(?:an? )?${word}s?\\b`, 'g');
  let out = said;
  if (asked.includes('needsChosenColor')) out = out.replace(/\bred (creatures|permanents|spells|sources)\b/gi, '$1 of the chosen color').replace(/\bred\b/gi, 'the chosen color');
  if (asked.includes('needsChosenCreatureType')) out = out.replace(type('Brushwagg'), 'the chosen type');
  if (asked.includes('needsChosenLandType')) out = out.replace(type('Forest'), 'the chosen type').replace(/\bforestwalk\b/gi, 'landwalk of the chosen type');
  if (asked.includes('landPair')) out = out.replace(type('Forest'), 'the first chosen type').replace(type('Island'), 'the second chosen type');
  return out;
}
function _aaDescribed(eff) {
  const p = eff.params || {};
  const sign = (n) => (n >= 0 ? '+' + n : String(n));
  switch (eff.type) {
    case EFFECT_TYPE.SET_PT:
      if (p.useMV) return 'Base power and toughness each become its mana value';
      if (p.powerOnly) return `Base power set to ${p.power}`;
      if (p.toughnessOnly) return `Base toughness set to ${p.toughness}`;
      if (p.exchange) return `Base ${p.exchange.stat} becomes the life total it is exchanged with`;
      if (p.useCountOf !== undefined) return `Base power and toughness each become ${/^(?:your|the|its|his|her|their|that) /i.test(p.useCountOf) ? '' : 'the number of '}${p.useCountOf}`;
      if (p.power == null || p.toughness == null) return 'Base power and toughness set to an amount the card works out';
      return `Base power/toughness set to ${p.power}/${p.toughness}`;
    case EFFECT_TYPE.MODIFY_PT:
      if (p.charBoost || p.power == null) return 'Power/toughness modified by a variable amount';
      return `Power/toughness modified by ${sign(p.power)}/${sign(p.toughness)}`;
    case EFFECT_TYPE.CDA_PT:
      return 'Power/toughness defined by a characteristic-defining ability';
    case EFFECT_TYPE.SWITCH_PT:
      return 'Power and toughness are switched';
    case EFFECT_TYPE.ADD_TYPE: {
      if (p.gainsAllCreatureTypes) return 'Becomes every creature type';
      if (p.gainsAllLandTypes) return p.nonbasicOnly ? 'Becomes every nonbasic land type' : 'Becomes every land type';
      const parts = [...(p.supertypes || []), ...(p.subtypes || []), ...(p.types || [])].join(' ');
      return parts ? `Becomes ${_aaArticle(parts)}${parts} in addition to its other types` : 'Gains a type';
    }
    case EFFECT_TYPE.REMOVE_TYPE: {
      if (p.losesAllCreatureTypesOnly) return 'Loses all creature types';
      const parts = [...(p.subtypes || []), ...(p.types || [])].join(' ');
      return parts ? `Loses the ${parts} type` : 'Loses a type';
    }
    case EFFECT_TYPE.SET_TYPE: {
      const parts = [...(p.supertypes || []), ...(p.subtypes || []), ...(p.types || p.addTypes || [])].join(' ');
      // (What only replaces the creature or land types leaves the card types alone.)
      return parts ? `Becomes ${_aaArticle(parts)}${parts} (loses its other ${p.keepTypes && p.replaceSubtypeCategory ? p.replaceSubtypeCategory + ' ' : ''}types)` : 'Type is set';
    }
    case EFFECT_TYPE.ADD_ABILITY:
      if (p.cantHaveCounters || p.cantUntap || p.cantTurn || p.cantBeAttached || p.targetableDespite || p.traitOnly) return p.ability;   // a rule about counters or untapping, no ability it gains
      return `Gains ${_aaAbilityLabel(p.ability)}`;
    case EFFECT_TYPE.ADD_COUNTERS:
      return `Gets a ${p.counterType || '+1/+1'} counter (counters apply in Layer 7c)`;
    case EFFECT_TYPE.KEYWORD_COUNTER:
      return `Gets a ${p.keyword || p.ability || 'keyword'} counter — grants ${_aaAbilityLabel(p.ability || p.keyword)}`;
    case EFFECT_TYPE.REMOVE_ABILITIES:
      return (p.specificAbilities ? `Loses ${p.specificAbilities.map(_aaAbilityLabel).join(' and ')}` : 'Loses all abilities') +
        (p.cantHave ? ` and can't have or gain ${p.cantHave.map(a => a === null ? 'abilities' : _aaAbilityLabel(a)).join(' or ')}` : '');
    case EFFECT_TYPE.SET_COLOR:
      return `Color set to ${(p.colors || []).map(_aaColorName).join(' and ') || 'a chosen color'}`;
    case EFFECT_TYPE.ADD_COLOR:
      return `Also becomes ${(p.colors || []).map(_aaColorName).join(' and ') || 'another color'}`;
    case EFFECT_TYPE.COPY: {
      // The copy's "except …" modifications are part of choosing the copiable values in Layer 1 (Spark Double)
      const ex = [];
      if (p.notLegendary) ex.push("it isn't legendary");
      if (p.keepLegendary) ex.push("it's still legendary");
      if (p.setPT) ex.push(`it's ${p.setPT.power}/${p.setPT.toughness}`);
      if (p.setColors && p.setColors.length) ex.push(`it's ${p.setColors.map(_aaColorName).join(' and ')}`);
      if (p.setTypes && p.setTypes.length) ex.push(`it's ${_aaArticle(p.setTypes.join(' '))}${p.setTypes.join(' ')}`);
      if (p.addTypes && p.addTypes.length) ex.push(`it's also ${p.addTypes.join(' and ')}`);
      if (p.addSubtypes && p.addSubtypes.length) ex.push(`it's also ${p.addSubtypes.join(' and ')}`);
      if (p.addSupertypes && p.addSupertypes.length) ex.push(`it's also ${p.addSupertypes.join(' and ')}`);
      if (p.removeTypes && p.removeTypes.length) ex.push(`it isn't ${p.removeTypes.join(' or ')}`);
      if (p.keepName) ex.push('it keeps its name');
      if (p.addAbilities && p.addAbilities.length) ex.push('it gains extra abilities');
      if (p.onlyNamedTypes) ex.push('it loses its other card types');
      if (p.keepColors) ex.push('it keeps its colors');
      if (p.addColors && p.addColors.length) ex.push(`it's also ${p.addColors.map(_aaColorName).join(' and ')}`);
      if (p.addColorsOfChoice) ex.push("it's also the chosen colors");
      if (p.noManaCost) ex.push('it has no mana cost');
      const base = 'Becomes a copy of another object';
      return ex.length ? `${base}, except ${ex.join(', and ')}` : base;
    }
    case EFFECT_TYPE.CONTROL:
      if (p.toOwner) return 'Control goes back to the owner';
      if (p.monarchControls) return 'The monarch has control';
      // (Order of Succession, Inniaz; Scrambleverse; Aminatou: each player gets something, not one player everything.)
      if (p.rotate || p.randomController || (eff._asked || []).includes('eachPlayer') || /^For /.test(eff._pickLabel || '')) return 'Each player gains control of what the card gives them';
      if (p.mutualSwap || p.trade || p.exchangeControl || p.swapAmongTargets) return 'Two players exchange control';
      return p.newController && !eff._targetPlayerControl && !p.mutualSwap && !p.opponentGetsControl ? 'You gain control' : 'Control changes to another player';
    case EFFECT_TYPE.SET_NAME:
      return `Name becomes ${p.name || 'a new name'}`;
    case EFFECT_TYPE.GAIN_ACTIVATED_FROM_OTHERS:
    case EFFECT_TYPE.GAIN_ACTIVATED_FROM_GRAVEYARDS:
    case EFFECT_TYPE.GAIN_ACTIVATED_FROM_EXILE:
      return 'Gains activated abilities from other objects';
    case EFFECT_TYPE.IMPRINT_PROTECTION_FROM_TYPES:
      return "Gains protection from the imprinted card's types";
    default:
      return capitalizeFirst((eff.desc || '').split(/\.? Applies to: /)[0] || eff.type || 'Applies an effect');
  }
}
