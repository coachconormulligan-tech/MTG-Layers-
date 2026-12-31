/* cards-battlefield.js — Battlefield: global state singleton. */

/* Canonical default per-player gameState. Used by the share-link recipe to strip keys
   left at their default (isYourTurn defaults to false here — only the active player
   carries an explicit `true`) and by restore() to backfill any stripped key. The player
   constructor below hardcodes the same values for the initial seats. */
const DEFAULT_GAME_STATE = {
  handSize: 7,
  drawsThisTurn: 0,
  graveyardCount: 0,
  startingLife: 20,
  currentLife: 20,
  isYourTurn: false,
  isMonarch: false,
  hasInitiative: false,
  hasCityBlessing: false,
  hasEnduringStory: false,
  hasMaxSpeed: false,
  // How many differently named dungeons (Ellywick Tumblestrum). (A yes or no until 2026-12-26: true counts as 1.)
  hasCompletedDungeon: 0,
  ringTempts: 0,
  poisonCounters: 0,
  experienceCounters: 0,
  customCounters: {},
};

/* [KEY: BATTLEFIELD]  —  Global state */
/* "Target creature you control gains your choice of flying, vigilance, or lifelink until end of
   turn" (Steel Seraph): one ability, one outcome per item, picked when it is fired. Returns the
   effect text once per item, or null. */
function _yourChoiceOfOptions(effectText) {
  // ("… and becomes your choice of a blue Frog creature with base power and toughness 1/1 or a blue Octopus creature with …": Mercurial Transformation.)
  const forms = effectText.match(/\bbecomes? your choice of (an? [^.]+?)(?=\s+until\b|\.|$)/i);
  if (forms) {
    const kinds = forms[1].split(/,?\s+or\s+(?=an?\s)|,\s+(?=an?\s)/i);
    if (kinds.length > 1) return kinds.map(k => effectText.replace('your choice of ' + forms[1], k));
  }
  // ("equipped creature or a creature you control named Vecna gets +X/+X …": one of the two, chosen as the ability resolves.)
  const either = effectText.match(/^((?:equipped|enchanted) \w+) or (an? \w+ you control named [^,.]+?) (gets|gains) (.+)$/i);
  if (either) return [either[1], either[2]].map(who => `${capitalizeFirst(who)} ${either[3]} ${either[4]}`);
  const m = effectText.match(/\byour choice of ([^.]+?)(?=\s+until\b|\s+this turn\b|\.|$)/i);
  if (!m) return null;
  const items = m[1].split(/\s*,\s*(?:or\s+)?|\s+or\s+/i).map(x => x.trim()).filter(Boolean);
  if (items.length < 2 || items.some(x => x.split(/\s+/).length > 3)) return null;
  return items.map(item => effectText.slice(0, m.index) + item + effectText.slice(m.index + m[0].length));
}

/* What parseCardEffects writes on the permanent it reads (cards-parser.js, cards-parser-post.js, cards-text-utils.js): dropped before the other
   face of a turned card is parsed (_setFaceData), so nothing of the face it was is left. */
const PARSER_PERM_FLAGS = new Set(['_targetsChosenPlayer', '_ruleOfThose', '_playerWithMostLife', '_onePickPerPlayer', '_picksTotal', '_chosenPlayerNotYou', '_playerSeat', '_playerByBoard', '_asksEachOpponent', '_youControlRequired',
  '_targetsOpponentPlayer', '_playerPickLabel', '_nonTargetingSelection', '_linkedCardSlot', 'isModalSpell', '_refPick',
  '_isEnchantPlayer', '_enchantOpponentOnly', '_enchantNeedsOtherAura', '_auraTargetRestriction', '_auraRestriction',
  'modalRepeatable', 'modalModeTexts', 'modalRule', '_modalInstead', 'modalMaxActive', '_pickFromLiveBoard', '_opponentControlRequired',
  '_needsChosenExileCard', '_oneTargetUnpaid', '_zoneCardTarget', '_conditionalAbilityIndices', '_conditionalAbilityConditions', '_cdaAbilities']);
/* The choices a face asks for as it enters (_setFaceChoices): each flag with the value chosen. */
const FACE_CHOICE_KEYS = [['needsChosenCreatureType', 'chosenCreatureType'], ['needsChosenCardName', 'chosenCardName'],
  ['needsChosenColor', 'chosenColor'], ['needsChosenLandType', 'chosenLandType'], ['needsChosenAbilities', 'chosenAbilities'],
  ['needsChosenCardType', 'chosenCardType'], ['needsChosenSide', 'chosenSide'], ['needsChosenParity', 'chosenParity'],
  ['needsChosenPlayer', 'chosenPlayerId'], ['needsChosenForm', 'chosenForm'], ['needsChosenOption', 'chosenOption']];
/* Whether a choice made for it is written into its text (_writeChoices). The others are read as the board is evaluated (_setLiveChoice). */
const LIVE_CHOICES = new Set(['chosenSide', 'chosenPlayerId', 'chosenForm']);
function _hasWrittenChoice(perm) {
  return FACE_CHOICE_KEYS.some(([needs, value]) => perm[needs] && perm[value] && !LIVE_CHOICES.has(value));
}

/* Its text as printed, without what _writeChoices puts in. */
function _plainTextOf(perm) {
  const text = perm.originalOracleText;
  if (!text) return null;
  return _replaceProperNounSelfRef(perm.name, _stripReminderText(perm.hasXValue && perm.xValue != null ? _fixNumberArticle(text.replace(/\bX\b/g, String(perm.xValue))) : text), perm.isToken, _hasShortName(perm, perm.scryfallData));
}

const Battlefield = {
  permanents: [],
  effects: [],
  nextTimestamp: 1,
  inspectedId: null,
  explanationMode: 'teaching', // 'teaching' | 'rules'
  // "Silver border" switch: a changeling (or "all creature types") also has the creature
  // types CR 205.3m does not list (TypeCatalog.silverTypes).
  // Saved with the board; Clear All keeps it.
  silverBorder: false,

  players: [
    {
      id: 'player_0',
      name: 'Player 1',
      gameState: { ...DEFAULT_GAME_STATE, isYourTurn: true, customCounters: {} },
      commanders: [],
      graveyard: [],
      emblems: [],
    },
  ],
  activePlayerId: 'player_0',
  nextPlayerId: 1,
  leftPlayers: [],   // { id, name } of each player who left the game (removePlayer): what they did to others may last

  // Evaluation cache — bump _cacheVersion whenever board state changes;
  // getAllFinalStates / evaluate return cached results when version matches.
  _cacheVersion: 0,
  _cachedFinalStates: null,
  _cachedFinalStatesVersion: -1,
  // Per-perm inspector cache: Map<permId → evaluatePermanent result>.
  // Precomputed for all perms during getAllFinalStates() so card clicks are free.
  _inspectorCache: new Map(),
  _inspectorCacheVersion: -1,

  _invalidate() { this._cacheVersion++; },

  // O(1) permanent lookup by id. Rebuilt lazily when _cacheVersion changes.
  _permById: null,
  _permByIdVersion: -1,
  getPermById(id) {
    if (this._permByIdVersion !== this._cacheVersion || this._permById === null) {
      const map = new Map();
      for (const p of this.permanents) map.set(p.id, p);
      this._permById = map;
      this._permByIdVersion = this._cacheVersion;
    }
    return this._permById.get(id);
  },

  get gameState() { return this.getActivePlayer().gameState; },
  set gameState(val) { this.getActivePlayer().gameState = val; },

  getPlayer(id) { return this.players.find(p => p.id === id); },

  /* The player to someone's left (by 1) or right (by -1): the players sit in turn order, which goes to the left (CR 103.1). */
  playerBeside(id, by) {
    const n = this.players.length, at = this.players.findIndex(p => p.id === id);
    return at < 0 || n < 2 ? null : this.players[(at + by + n) % n].id;
  },
  getActivePlayer() { return this.getPlayer(this.activePlayerId) || this.players[0]; },

  addPlayer(name) {
    const id = 'player_' + (this.nextPlayerId++);
    const player = {
      id,
      name: name || 'Player ' + this.nextPlayerId,
      gameState: { ...DEFAULT_GAME_STATE, customCounters: {} },
      commanders: [],
      graveyard: [],
      emblems: [],
    };
    this.players.push(player);
    this._askOpponentsAgain();
    return player;
  },

  /* What asks something of each opponent (Angelic Arbiter) is read again when a player joins; when one leaves, the answers go too. */
  _askOpponentsAgain(clear) {
    if (this._restoringBoard) return;
    for (const perm of this.permanents) {
      if (!perm._asksEachOpponent || perm._copied || perm.isFaceDown) continue;
      if (clear) for (let n = 1; n <= MAX_BRANCH_TOGGLES; n++) delete perm['additionalCostPaid' + (n > 1 ? n : '')];
      // (The whole card is read again, questions included, as for a new X.)
      const { hasXValue, originalCard } = perm;
      Object.assign(perm, { hasXValue: true, originalCard: originalCard || perm.scryfallData });
      this.setXValue(perm.id, perm.xValue ?? null);
      Object.assign(perm, { hasXValue, originalCard });
    }
  },

  removePlayer(id) {
    const gone = this.getPlayer(id);
    if (id === 'player_0' || !gone) return; // cannot remove default player
    this._invalidate();
    const seat = this.players.indexOf(gone);
    this.players = this.players.filter(p => p.id !== id);
    // Who was the monarch or had the initiative passes it to the player whose turn it is, or, when that is nobody still here, to the next in
    // turn order (CR 726.4, 727.4).
    for (const key of ['isMonarch', 'hasInitiative']) if (gone.gameState && gone.gameState[key]) {
      const next = this.players.find(p => p.gameState && p.gameState.isYourTurn) || this.players[seat % this.players.length];
      next.gameState[key] = true;
    }
    this.leftPlayers.push({ id, name: gone.name });
    // CR 800.4a: what they own leaves with them, and what gives them control of something ends (_isGonePlayer, engine-apply.js). What they still
    // control is exiled (syncLeftPlayers). What their resolved spells and abilities did to others lasts as long as it says.
    const isRow = (p) => p.isSpell || (p.isManualEffect && p.abilitySourceId);
    const lasts = (p) => isRow(p) && !p._isCrewEffect && !p._isSaddleEffect && !p._isEquipEffect && !p._exchangeSourcePermId;
    const theirs = (p) => (isRow(p) ? p.controller || p.owner : p.owner) === id;
    for (const p of this.permanents.filter(p => theirs(p) && !lasts(p))) if (this.getPermById(p.id)) this.removePermanent(p.id);
    this.exile = (this.exile || []).filter(e => e.owner !== id);
    for (const p of this.permanents) if (p.chosenPlayerId === id) p.chosenPlayerId = null;
    for (const p of this.permanents.filter(p => theirs(p) && lasts(p))) if (!this._stillDoesSomething(p)) this.removePermanent(p.id);
    if (this.activePlayerId === id) {
      this.activePlayerId = 'player_0';
      this.inspectedId = null;
    }
    this._askOpponentsAgain(true);
    this.updateLabels();
  },

  /* Whether a spell or fired ability changes anything there is now, turned or moved something, or waits for what comes later (_groupIsLive). */
  _stillDoesSomething(row) {
    if (row._face || row._attach || row._returnedUnder || this.permanents.some(p => p.phasedOutBy === row.id)) return true;
    const all = this.effects, own = all.filter(e => e.sourceId === row.id && !e.disabled);
    if (own.some(_groupIsLive)) return true;
    const read = () => {
      this._invalidate();
      const states = this.getAllFinalStates();
      return JSON.stringify(this.permanents.filter(_isPermanent).map(p => { const s = states.get(p.id) || {};
        return [s.name, s.types, s.subtypes, s.supertypes, s.colors, s.abilities, s.traits, s.power, s.toughness, s.controller]; }));
    };
    const as = read();
    this.effects = all.filter(e => e.sourceId !== row.id);
    try { return read() !== as; } finally { this.effects = all; this._invalidate(); }
  },

  /* What a player who left the game still controls is exiled (CR 800.4a), also when it comes back to them later, as what gave another player
     control of it ends (800.4c). A token ceases to exist. */
  syncLeftPlayers() {
    if (!this.leftPlayers.length || this._restoringBoard) return;
    const states = this.getAllFinalStates();
    for (const p of this.permanents.filter(_isPermanent)) {
      const st = states.get(p.id);
      if (!st || !_isGonePlayer(st.controller) || !this.getPermById(p.id)) continue;
      const card = !p.isToken && p.scryfallData ? { ...p.scryfallData } : null;
      this.removePermanent(p.id);
      if (!card) continue;
      if (p.stickers && p.stickers.length) card.stickers = p.stickers.map(s => ({ ...s }));
      this.addToExile(card, { owner: p.owner || 'player_0' });
    }
  },

  setActivePlayer(id) {
    if (!this.getPlayer(id)) return;
    this.activePlayerId = id;
    if (this.inspectedId) {
      const perm = this.getPermById(this.inspectedId);
      if (perm && perm.controller !== id) this.inspectedId = null;
    }
  },

  getPlayerName(id) {
    const p = this.getPlayer(id) || this.leftPlayers.find(pl => pl.id === id);
    return p ? p.name : id;
  },

  // Triggered/activated ability tracking
  // triggerCounts: Map<permId, Map<abilityIndex, countThisTurn>>
  triggerCounts: new Map(),
  activateCounts: new Map(),

  /* Reset trigger and activate counts (call when starting a new turn). */
  resetTriggerCounts() {
    this.triggerCounts.clear();
    this.activateCounts.clear();
    for (const p of this.permanents) if (p.abilitySourceId) p._earlierTurn = true;   // (not counted again when the board is opened)
  },

  /* Get how many times a triggered ability has fired this turn. */
  getTriggerCount(permId, abilityIdx) {
    return this.triggerCounts.get(permId)?.get(abilityIdx) || 0;
  },

  /* Get how many times an activated ability has been activated this turn. */
  getActivateCount(permId, abilityIdx) {
    return this.activateCounts.get(permId)?.get(abilityIdx) || 0;
  },

  /* Extract triggered abilities from a computed ability list.
     Returns array of { index, fullText, effectText, triggerLimit }
     where effectText is the parseable part (after the first comma).
     triggerLimit is null (unlimited) or a number. */
  extractTriggeredAbilities(abilities) {
    const result = [];
    for (let i = 0; i < abilities.length; i++) {
      // Prowess, exalted, bushido, …: a line can have several, each with an index of its own.
      const keywords = _keywordTriggers(abilities[i], abilities.slice(i + 1));
      if (keywords.length) { result.push(...keywords.map((k, n) => ({ index: i + 1000 * n, ...k, triggerLimit: null }))); continue; }
      const ab = _readAsTrigger(abilities[i]);
      // Strip any ability-word prefix ("Eminence — ") before parsing.
      // ("…, choose one and <effect>." and "…, choose one. If …" are modal headers only with "• …" lines below them.)
      const modalHead = _modalHeadNeedsLines(ab) && !/^\s*•/.test(abilities[i + 1] || '') ? null : _modalTriggerHeader(ab);
      const stripped = _stripAbilityWord(modalHead || ab.trim())
        // A Spacecraft station line ("2+ | At the beginning of combat …", Synthesizer Labship) is the ability after its label.
        .replace(/^\d+\+\s*\|\s*/, '');
      // "Whenever this card becomes blocked, choose one —" plus "• …" lines (Bill Ferny, Bree Swindler): one trigger, each mode fired on its own.
      if (modalHead) {
        const options = [];
        for (let j = i + 1; j < abilities.length && /^\s*\u2022/.test(abilities[j]); j++) {
          options.push(abilities[j].trim().replace(/^\u2022\s*/, ''));
        }
        const chapters = _modalChapterNumbers(ab);
        if (options.length && (chapters || /^(?:when(?:ever)?|at)\b/i.test(stripped))) {
          const limitM = options.join(' ').match(/this ability triggers only (\w+)(?: times)? each turn/i);
          // "\u2026, choose one and Glorfindel gets +1/+1 until end of turn.": that effect is fired with the picked mode. The pop-up
          // shows the modes as printed (optionLabels).
          const pre = _modalTriggerPreamble(ab);
          const fired = pre ? options.map(o => pre.charAt(0).toUpperCase() + pre.slice(1) + '. ' + o) : options;
          // ("Choose two —", "choose one or more —": one ability with all the modes chosen for it, _addSeveralModes. `options` is each mode alone.)
          const several = options.length > 1 && !pre ? _severalModesOf(modalHead) : null;
          result.push({ index: i, fullText: [abilities[i].trim(), ...options.map(o => '\u2022 ' + o)].join('\n'),
                        ...(several ? { severalText: [several, ...options.map(o => '\u2022 ' + o)].join('\n') } : {}), effectText: fired[0], triggerLimit: limitM ? _parseWordNumber(limitM[1]) : null, options: fired,
                        ...(pre ? { optionLabels: options } : {}), ...(chapters ? { chapters } : {}) });
        }
        continue;
      }
      const attachChapter = _attachChapterNumbers(ab);
      if (attachChapter) {
        result.push({ index: i, fullText: abilities[i].trim(), effectText: ab.trim().replace(/^[^\u2014]*\u2014\s*/, ''), triggerLimit: null, chapters: attachChapter });
        continue;
      }
      // Exert (Hooded Brawler, Themberchaud): "When you do, …" is a reflexive trigger (CR 603.12).
      const exertMatch = stripped.match(/^You may exert this (?:creature|card|permanent) as (?:it|he|she|they) attacks\.\s+When you do,\s*(.+)$/i);
      if (exertMatch) {
        result.push({ index: i, fullText: abilities[i], effectText: exertMatch[1].trim(), triggerLimit: null });
        continue;
      }
      // "As this creature enters or is turned face up, it becomes your choice of 5/1 or 1/5" (Aquamorph Entity): offered like a trigger.
      const asEntersPT = stripped.match(/^As this (creature|card|permanent) enters(?: or is turned face up)?, it becomes your choice of (\d+\/\d+) or (\d+\/\d+)\.?$/i);
      if (asEntersPT) {
        const options = [2, 3].map(g => `This ${asEntersPT[1].toLowerCase()} has base power and toughness ${asEntersPT[g]}.`);
        result.push({ index: i, fullText: abilities[i], effectText: options[0], triggerLimit: null, options });
        continue;
      }
      // Khârn the Betrayer: a replacement effect, offered like a trigger and fired each time damage would be dealt.
      const dmgPrevent = stripped.match(/^If damage would be dealt to [^,]+, prevent that damage and (.+\bgains? control of .+)$/i);
      if (dmgPrevent) {
        result.push({ index: i, fullText: abilities[i], effectText: dmgPrevent[1].trim(), triggerLimit: null });
        continue;
      }
      // Prismatic Dragon: a trigger in wording older than "At the beginning of your upkeep".
      const oldUpkeep = stripped.match(/^During your upkeep,\s*(.*\bbecomes a random color\b.*)$/i);
      if (oldUpkeep) {
        result.push({ index: i, fullText: abilities[i], effectText: oldUpkeep[1].trim(), triggerLimit: null });
        continue;
      }
      // Triggered abilities start with "when", "whenever", or "at" (CR 603.1)
      if (!/^(?:when(?:ever)?|at)\b/i.test(stripped)) continue;
      const commaIdx = _triggerConditionCommaIndex(stripped);
      if (commaIdx < 0) continue; // no effect portion found
      const effectText = stripped.substring(commaIdx + 1).trim();
      if (!effectText) continue;
      // Detect trigger limit: "This ability triggers only once/twice each turn."
      let triggerLimit = null;
      const trigLimitMatch = stripped.match(/this ability triggers only (\w+)(?: times)? each turn/i);
      if (trigLimitMatch) triggerLimit = _parseWordNumber(trigLimitMatch[1]);
      // "…, you may have this creature's base power and toughness become 4/1 or 1/4" (Master of Winds): two outcomes, picked when fired.
      const choiceOptions = _yourChoiceOfOptions(effectText);
      if (choiceOptions) {
        result.push({ index: i, fullText: abilities[i], effectText, triggerLimit, options: choiceOptions });
        continue;
      }
      const eitherPT = effectText.match(/^(.*\bbecomes?\s+)(\d+\/\d+)\s+or\s+(\d+\/\d+)(\b.*)$/i);
      if (eitherPT) {
        result.push({ index: i, fullText: abilities[i], effectText, triggerLimit,
                      options: [2, 3].map(g => (eitherPT[1] + eitherPT[g] + eitherPT[4])
                        .replace(/^you may have\s+/i, '').replace(/^./, c => c.toUpperCase())) });
        continue;
      }
      const dice = _twoDiceOutcomes(effectText, abilities, i);
      if (dice) {
        result.push({ index: i, fullText: abilities[i], effectText, triggerLimit, options: dice.options, optionLabels: dice.labels });
        continue;
      }
      // "…, roll a d20." with its result rows below (Lightfoot Rogue): the rows are the outcomes.
      const d20Rows = /\broll a d20\b/i.test(effectText) ? _d20Rows(abilities, i) : [];
      if (d20Rows.length >= 2) {
        result.push({ index: i, fullText: [abilities[i].trim(), ...d20Rows].join('\n'), effectText, triggerLimit, options: d20Rows });
        continue;
      }
      // (An Attraction as printed, with what its prize is: CR 702.159b.)
      const prize = ab !== abilities[i] && /^\s*Prize\s*\u2014/i.test(abilities[i + 1] || '') ? '\n' + abilities[i + 1].trim() : '';
      result.push({ index: i, fullText: abilities[i] + prize, effectText, triggerLimit });
    }
    return result;
  },

  /* The triggered abilities a permanent can fire now, off its evaluated abilities: a Saga's chapter with modes once its first lore
     counter is on it. */
  triggersOf(permId, abilities) {
    // The rooms of a dungeon (cards-emblems.js), each with the line it is printed as.
    if ((this.getPermById(permId) || {}).isDungeon) return this.extractTriggeredAbilities(_roomTriggers(abilities)).map(t => ({ ...t, printed: abilities[t.index] }));
    const lore = ((this.getPermById(permId) || {}).counters || {}).lore || 0;
    // "Renown 1" is a trigger too (CR 702.112a), known by its keyword alone; firing it gives the Renowned trait (becomeRenowned).
    const renown = (abilities || []).map((a, index) => ({ index, fullText: a, m: _stripReminderText(a).trim().match(/^renown (\d+)\.?$/i) }))
      .filter(a => a.m).map(({ index, fullText, m }) => ({ index, fullText, triggerLimit: null, isRenown: true,
        effectText: `If this creature isn't renowned, put ${m[1]} +1/+1 counter${m[1] === '1' ? '' : 's'} on it and it becomes renowned.` }));
    // ("III — Whenever an Elf you control attacks this turn, target creature …", Harald Unites the Elves: a delayed trigger, there once its chapter
    // is. Not one that is a group's effect, on the board by itself: "II — Whenever a creature you control enters this turn, …" _laterCombatants.)
    const there = (t) => {
      const chapters = t.chapters || _chapterNumbersOf(t.fullText), said = String(t.fullText).replace(_CHAPTER_LINE_RE, '');
      return !chapters.length || (chapters.some(n => n <= lore && !this.chapterMissed(permId, n)) && (t.chapters || _laterCombatants(said) === said));
    };
    // (Takklemaggot's return is fired from the graveyard: returnsWhenEnchantedDies.)
    return this.extractTriggeredAbilities((abilities || []).map(a => this.returnsWhenEnchantedDies({ oracle_text: a }) ? '' : a)).filter(there)
      .concat(renown).sort((a, b) => a.index - b.index);
  },

  /* CR 702.112b: renowned until it leaves the battlefield. The +1/+1 counters stay the player's, as Monstrosity's do. */
  becomeRenowned(permId) {
    const perm = this.getPermById(permId);
    if (!perm || (perm.traits || []).includes('Renowned')) return false;
    this._invalidate();
    perm.traits = [...(perm.traits || []), 'Renowned'];
    return true;
  },

  /* Extract activated abilities from a computed ability list.
     Returns array of { index, fullText, effectText, costText }
     Activated abilities contain ":" separating cost from effect (CR 602.1).
     Mana abilities and loyalty abilities are included. */
  extractActivatedAbilities(abilities) {
    const result = [];
    for (let i = 0; i < abilities.length; i++) {
      const ab = abilities[i];
      const modalHead = _modalActivatedHeader(ab);
      const stripped = _stripAbilityWord(modalHead || ab.trim());
      // A keyword line (no colon) as an entry; Crew / Saddle / Equip / Reconfigure / Fortify share its key order.
      const keyword = (costText, activateLimit, extra) => ({ index: i, fullText: ab, effectText: stripped, costText, activateLimit,
        isMonstrosity: false, monstrosityN: 0, ...extra, options: null });
      // "Crew 1. Activate only once each turn." (Luxurious Locomotive) is Crew with a limit.
      const crewM = stripped.match(/^(Crew|Saddle)\s+(\d+)(?:\.\s*Activate\s+only\s+(\w+)(?:\s+times)?\s+each\s+turn\.?)?\s*$/i);
      if (crewM) {
        const n = parseInt(crewM[2], 10);
        result.push(keyword('', crewM[3] ? _parseWordNumber(crewM[3]) : null,
                            /^crew$/i.test(crewM[1]) ? { isCrew: true, crewN: n } : { isSaddle: true, saddleN: n }));
        continue;
      }
      // The Equip keyword has no colon: "Equip {1}{W}", "Equip {2} or {B}", "Equip—Pay 3 life.", "Equip {3}. This ability costs {1} less …" and
      // "Equip [quality] {cost}" (CR 702.6a: "Equip legendary creature {3}", "Equip Knight {1}"), whose quality is kept as equipQuality for
      // getEquipCandidates. Not "Equip abilities you activate cost {1} less". "Equip—Pay 3 life." is matched before the ability-word strip.
      const eqLine = /^(?:Equip|Reconfigure|Fortify)\s*—/i.test(ab.trim()) ? ab.trim().replace(/\s*\([^)]*\)\s*$/, '') : stripped;
      const equipMatch = eqLine.match(/^Equip(?:\s+(?!abilities\b|costs?\b)([A-Za-z][A-Za-z ,'’-]*?))?\s*(—\s*[^.]+|(?:\{[^}]+\})+(?:\s+or\s+(?:\{[^}]+\})+)?|\d+)\.?(?:\s+(.+))?$/i);
      if (equipMatch) {
        const cost = equipMatch[2].replace(/^—\s*/, '');
        result.push(keyword(cost, null, { isEquip: true, equipCost: cost, equipQuality: equipMatch[1] ? equipMatch[1].trim() : null }));
        continue;
      }
      // Reconfigure {cost} ("Reconfigure—Pay {2} or {E}{E}{E}." too)
      const reconfigureMatch = eqLine.match(/^Reconfigure\s*(—\s*[^.]+|(?:\{[^}]+\})+|\d+)\.?(?:\s+(.+))?$/i);
      if (reconfigureMatch) {
        const cost = reconfigureMatch[1].replace(/^—\s*/, '');
        result.push(keyword(cost, null, { isReconfigure: true, reconfigureCost: cost }));
        continue;
      }
      // Fortify {cost} (like Equip, for Fortifications attaching to lands)
      const fortifyMatch = eqLine.match(/^Fortify\s*(—\s*[^.]+|(?:\{[^}]+\})+|\d+)\.?(?:\s+(.+))?$/i);
      if (fortifyMatch) {
        const cost = fortifyMatch[1].replace(/^—\s*/, '');
        result.push(keyword(cost, null, { isFortify: true, fortifyCost: cost }));
        continue;
      }
      const colonIdx = stripped.indexOf(':');
      if (colonIdx < 0) continue;
      if (/^(?:when(?:ever)?|at)\b/i.test(stripped)) continue;
      if (/^enchant\s/i.test(stripped)) continue;
      // Not 'This Saga gains "{T}: Add {C}."': the colon is inside the quoted string.
      if (stripped.substring(0, colonIdx).includes('"')) continue;
      const costText = stripped.substring(0, colonIdx).trim();
      const effectText = stripped.substring(colonIdx + 1).trim();
      if (!effectText) continue;
      let activateLimit = null;
      const actLimitMatch = stripped.match(/activate(?:\s+this\s+ability)?\s+(?:only|no\s+more\s+than)\s+(\w+)(?: times)?\s+each\s+turn/i) || stripped.match(/activate only [^."]*\band only (once|twice) each turn/i);
      if (actLimitMatch) activateLimit = _parseWordNumber(actLimitMatch[1]);
      // "Choose one —" with "• …" lines below it: each mode is fired on its own, as a modal trigger's is.
      if (modalHead) {
        const modes = [];
        for (let j = i + 1; j < abilities.length && /^\s*\u2022/.test(abilities[j]); j++) modes.push(abilities[j].trim().replace(/^\u2022\s*/, ''));
        if (modes.length) {
          result.push({ index: i, fullText: [ab.trim(), ...modes.map(o => '\u2022 ' + o)].join('\n'),
                        effectText: modes[0], costText, activateLimit, isMonstrosity: false, monstrosityN: 0, options: modes });
          continue;
        }
      }
      // Monstrosity N (CR 701.28): N +1/+1 counters and the Monstrous trait when fired, only if not already monstrous.
      let isMonstrosity = false;
      let monstrosityN = 0;
      const monMatch = effectText.match(/^monstrosity\s+(\d+)\s*\.?\s*$/i);
      if (monMatch) {
        isMonstrosity = true;
        monstrosityN = parseInt(monMatch[1], 10);
      }
      // "or"-style option splits ("gets +1/-1 or -1/+1", "gains flying or first strike"): a leading subject + verb, the predicate split on a single
      // top-level " or ". Not "your choice of …" (an N-way list). The "Activate only …" tail goes first: its "three or more" is no choice.
      const effectForSplit = effectText.replace(/\s*\.\s*Activate(?:\s+this\s+ability)?\s+only\s+[^.]+\.?\s*$/i, '');
      let options = null;
      if (!isMonstrosity && !/your choice of/i.test(effectForSplit)) {
        const verbRe = /^(.+?\s+)(gets?|gains?|has|have|deals?|becomes?|loses?)\s+(.+)$/i;
        const vm = effectForSplit.match(verbRe);
        if (vm) {
          const subj = vm[1], verb = vm[2], pred = vm[3];
          // Only a single top-level " or ". A trailing shared modifier ("until end of turn", "this turn") is re-applied to both options.
          let core = pred, tail = '';
          const tailMatch = pred.match(/\s+(until\s+(?:end\s+of\s+turn|your\s+next\s+turn|end\s+of\s+combat)|this\s+turn)\s*\.?\s*$/i);
          if (tailMatch) {
            core = pred.substring(0, tailMatch.index);
            tail = ' ' + tailMatch[1].trim();
          }
          const parts = core.split(/\s+or\s+/i);
          // Not a choice: an "or" inside a quoted ability (Glamorous Outlaw), "can't attack or block" (Immovable Rod), "the color or colors of your
          // choice" (Scuttlemutt), or a target's own words ("target player or planeswalker", "target attacking or blocking creature" — Bladeback
          // Sliver, Archery Training; "target artifact, creature, or land you control" — Bazaar Trader).
          const orInTarget = parts.length === 2 && /\btarget\s+(?:[a-z-]+,\s+)*[^,.;"]*,?$/i.test(parts[0]) &&
            !/\btarget\b|\bdamage\b/i.test(parts[1].split(/[.;]/)[0]) && !/^[\dx+\-]/i.test(parts[1].trim());
          // Nor the "or" of a delayed trigger's event ("becomes untapped or leaves the battlefield" — The Pandorica, Coffin Queen).
          const orInTrigger = /\b(?:when|whenever)\s+[^.;]*$/i.test(subj);
          const orIsNoChoice = parts.length === 2 && (orInTrigger || (parts[0].match(/"/g) || []).length % 2 === 1 ||
            /\b(?:attack|block|color)$/i.test(parts[0].trim()) || orInTarget);
          if (parts.length === 2 && !orIsNoChoice) {
            const opt1 = `${subj}${verb} ${parts[0].trim()}${tail}`.replace(/\s+/g, ' ').trim();
            // "protection from colorless or from the color of your choice" (Giver of Runes).
            const opt2Raw = (/^from\b/i.test(parts[1].trim()) && /\bprotection from\b/i.test(parts[0]) ? 'protection ' : '') + parts[1].trim();
            const opt2 = /^(gets?|gains?|has|have|deals?|becomes?|loses?|target|enchanted|equipped|this|each|all)\b/i.test(opt2Raw)
              ? `${opt2Raw}${tail}`
              : `${subj}${verb} ${opt2Raw}${tail}`.replace(/\s+/g, ' ').trim();
            options = [opt1, opt2];
          }
        }
      }
      // "Put a +1/+1 counter on target creature or that creature gains banding, first strike, or trample." (Nature's Blessing, Flowstone
      // Sculpture): one option per outcome, the abilities with the object written out.
      const counterOr = effectForSplit.match(/^(Put [^.,]*? counters? on ((?:another )?target [^.,]+?|this \w+)) or (?:that|this) \w+ gains ([^."]+?)\.?$/i);
      if (counterOr) {
        const subject = counterOr[2].charAt(0).toUpperCase() + counterOr[2].slice(1);
        options = [counterOr[1] + '.', ...counterOr[3].split(/\s*,\s*(?:or\s+)?|\s+or\s+/i).filter(Boolean).map(k => `${subject} gains ${k}.`)];
      }
      // "Choose flying, first strike, trample, or shadow: … target creature with the chosen ability loses it and another target creature gains it"
      // (Phyrexian Splicer): chosen as the cost is paid, one option each.
      const chosenAbility = /\bwith the chosen ability loses it and another target creature gains it\b/i.test(effectForSplit) && costText.match(/\bchoose ([a-z ,]+?,? or [a-z ]+)$/i);
      if (chosenAbility) options = chosenAbility[1].split(/,\s*(?:or\s+)?|\s+or\s+/).filter(Boolean).map(k => `Target creature with ${k} loses ${k} until end of turn. Another target creature gains ${k} until end of turn.`);
      // "Choose left or right. Each player gains control of … the next player in the chosen direction." (Aminatou, the Fateshifter)
      if (!isMonstrosity && /your choice of/i.test(effectForSplit)) options = _yourChoiceOfOptions(effectForSplit);
      const directionM = effectForSplit.match(/^Choose left or right\.\s+(.*\bin the chosen direction\b.*)$/i);
      if (directionM) options = ['left', 'right'].map(d => directionM[1].replace(/\bin the chosen direction\b/i, `to the ${d}`));
      // "{4}, Sacrifice this artifact: Roll a d20." with result rows below (Treasure Chest).
      const d20Rows = /\broll a d20\b/i.test(effectText) ? _d20Rows(abilities, i) : [];
      if (d20Rows.length >= 2) {
        result.push({ index: i, fullText: [ab.trim(), ...d20Rows].join('\n'), effectText, costText, activateLimit, isMonstrosity, monstrosityN, options: d20Rows });
        continue;
      }
      result.push({ index: i, fullText: ab, effectText, costText, activateLimit, isMonstrosity, monstrosityN, options });
    }
    return result;
  },

  /* Lightweight snapshot of every permanent on the battlefield, so the board-snapshot popup renders after cards are removed. */
  _snapshotPermsForCamera() {
    const fields = ['id','name','imageUri','owner','controller','isToken','isFaceDown',
      'faceDownMode','isManualEffect','isSpell','isTriggeredAbility','isActivatedAbility',
      'isEmblem','label','tapped','attacking','blocking','targetId','traits','counters',
      'abilitySourceId','printedTypes','printedSupertypes','printedSubtypes','printedPower',
      'printedToughness','isTransformable','isChooseableFace','isToken','isRoom','roomFaces',
      'roomLocked','isSideways','_isCrewEffect','_isSaddleEffect','_isEnchantPlayer',
      '_enchantedPlayerId','timestamp','hasBestow','classLevel'];
    // (Not while a board is restored: the saved picture takes this one's place. Nor in the sweeps over every card, which show none.)
    const shown = this._restoringBoard || this._noTapCosts ? null : this.getAllFinalStates();
    const perms = this.permanents.map(p => {
      const copy = {};
      for (const f of fields) copy[f] = p[f];
      copy.traits = Array.isArray(p.traits) ? p.traits.slice() : [];
      copy.counters = p.counters ? { ...p.counters } : {};
      const fs = shown && shown.get(p.id);
      if (fs && !p.isManualEffect && !p.isSpell && !p.isEmblem) copy.shown = this._textThen(p, fs);
      return this._withCard(copy, p.scryfallData);
    });
    const mutateStacks = (this.mutateStacks || []).map(s => s.slice());
    const bestowTargets = this.bestowTargets instanceof Map ? Object.fromEntries(this.bestowTargets) : { ...this.bestowTargets };
    return { perms, mutateStacks, bestowTargets };
  },

  /* The picture of a card keeps the card itself, for its text once the permanent has left: only in memory while it is still on the board, as a
     saved board has it already (`card` in a save). */
  _withCard(copy, card) { return Object.defineProperty(copy, '_card', { value: card, enumerable: false }); },
  _picturePermsToSave(perms) {
    return (perms || []).map(p => p.shown && p._card && !this.getPermById(p.id) ? { ...p, card: p._card } : p);
  },

  /* What a card's live text is written from that the picture's states leave out (_restrictionState has only what a rule asks for): the lines it
     shows, and what of the rest is not as printed. */
  _textThen(p, fs) {
    const out = {}, lines = _abilityLinesOnCard(p, fs), same = (a, b) => JSON.stringify(a || []) === JSON.stringify(b || []);
    if (fs.allPrintedAbilities && !same(fs.allPrintedAbilities, p.printedAbilities)) out.own = [...fs.allPrintedAbilities];
    if (!same(lines, out.own || p.printedAbilities)) out.lines = [...lines];
    for (const k of ['landLines', 'addedLines']) if ((fs[k] || []).length) out[k] = [...fs[k]];
    if (p.activeFaceIndex) out.face = p.activeFaceIndex;
    for (const k of ['copySource', 'isAllCreatureTypes', 'isAllLandTypes', 'allAbilitiesRemoved', 'abilitiesRemovedBy305_7']) if (fs[k]) out[k] = true;
    const room = this.roomOf(p.id);
    if (room && fs.copySource) out.room = room.faces;
    return out;
  },

  /* Build the full snapshot object stamped onto every spell/ability pseudo-perm. */
  _buildFiredAtSnapshot(firedAtStates) {
    const states = firedAtStates || this.getAllFinalStates();
    const captured = this._snapshotPermsForCamera();
    return {
      states,
      perms: captured.perms,
      mutateStacks: captured.mutateStacks,
      bestowTargets: captured.bestowTargets,
      activePlayerId: this.activePlayerId,
      players: (this.players || []).map(pl => ({ id: pl.id, name: pl.name })),
    };
  },

  /* One of options at random ("choose a basic land type at random" — Lydari Druid).
     queueRandomPicks fixes the next outcomes, first queued first used, so a test or a worked
     example can say how the dice fell. */
  _randomPick(options) {
    const queued = this._queuedRandomPicks && this._queuedRandomPicks.length ? this._queuedRandomPicks.shift() : null;
    return options.includes(queued) ? queued : options[Math.floor(Math.random() * options.length)];
  },
  queueRandomPicks(...picks) { this._queuedRandomPicks = picks; },

  /* Count one more use of a fired ability this turn (triggerCounts / activateCounts). */
  _countAbilityUse(kind, sourceId, abilityIdx) {
    const countMap = kind === 'trigger' ? this.triggerCounts : this.activateCounts;
    if (!countMap.has(sourceId)) countMap.set(sourceId, new Map());
    const counts = countMap.get(sourceId);
    counts.set(abilityIdx, (counts.get(abilityIdx) || 0) + 1);
  },

  _pinToTriggerSource(effects, sourcePermId) {
    let any = false;
    for (const eff of effects) {
      // Never the effect that makes something else a copy of the source (Permeating Mass).
      if (eff.params && eff.params.copiesAbilitySource) continue;
      // Nor what "attach any number of Equipment you control to it" picks (Heavenly Blademaster).
      // (Nor the Equipment or the permanent chosen for it: Gilgamesh, Master-at-Arms.)
      // (Nor what the card itself is to be attached to: Harold and Bob, back as an Aura.)
      if (eff._attachMany || eff._attachRel || ['attach', 'attachment', 'from'].includes(eff._attachMarker)) continue;
      if (eff.scope === 'targeted' && !eff.selfTarget && !eff.targetId) {
        eff.targetId = sourcePermId;
        eff._autoTargetSource = true;
        any = true;
      }
    }
    // One pick after all, not one for each time the text says "it" ("The same is true for first strike, …": Thunderous Orator).
    const slotted = effects.filter(e => e._targetSlot !== undefined);
    if (any && slotted.every(e => e._autoTargetSource)) for (const e of slotted) delete e._targetSlot;
    return any;
  },

  /* What every effect of a fired ability carries, also after its text is read again (an X typed in, a choice made): the states it was fired on, its
     target's restriction, and for "each other creature" (Winter, Cursed Rider) its source, which the effect's own sourceId (the pseudo-permanent)
     does not name. */
  _stampFired(effects, pseudo, states) {
    const restrictionOf = this._restrictionOf(effects, states), srcId = pseudo.abilitySourceId;
    for (const eff of effects) {
      eff.isSpellEffect = true;
      if (states) eff._firedAtStates = states;
      if (pseudo._excludeAbilitySource && eff.scope === 'global' && eff.affectsSelf === false) {
        eff._excludeSourceId = srcId;
        // "Whenever enchanted creature attacks, each other creature …" (Martial Impetus): leave out what the Aura or Equipment is attached to,
        // looked up when applied (a restored board fires before the Aura's own target is set again).
        if (/^when(?:ever)?\s+(?:enchanted|equipped)\s+(?:creature|permanent)\b/i.test(pseudo.abilityFullText || '')) eff._excludeAttachedOfId = srcId;
      }
      const own = restrictionOf(eff);
      if (own) eff._abilityTargetRestriction = own;
    }
  },

  /* The target restriction each effect of a fired ability carries: the earliest targeted effect's, or (a target per sentence, Gurmag
     Rakshasa) the earliest of its own target slot. Returns a function of the effect. */
  _restrictionOf(newEffects, firedAtStates) {
    let general = null;
    const bySlot = new Map();
    if (firedAtStates) {
      for (const eff of newEffects) {
        if (eff.scope === 'targeted' && !eff.selfTarget && eff.targetRestriction) {
          if (!general) general = eff.targetRestriction;
          if (eff._targetSlot !== undefined && !bySlot.has(eff._targetSlot)) bySlot.set(eff._targetSlot, eff.targetRestriction);
        }
      }
    }
    return eff => eff._targetSlot !== undefined ? (bySlot.get(eff._targetSlot) || null) : general;
  },

  /* Shared: create a pseudo-permanent for a triggered/activated ability and parse its effects. */
  _addAbilityPseudo(sourcePermId, abilityIdx, effectText, fullText, kind, firedAtStates, savedGuesses, opts = {}) {
    const sourcePerm = this.getPermById(sourcePermId);
    if (!sourcePerm) return null;
    const several = _severalModesText(effectText);
    if (several) return this._addSeveralModes(several, sourcePermId, abilityIdx, fullText, kind, firedAtStates, savedGuesses, opts);
    if (!opts.mode && !opts.chapter) this._countAbilityUse(kind, sourcePermId, abilityIdx);
    const ts = this.nextTimestamp++;
    const prefix = kind === 'trigger' ? 'trig' : 'act';
    // (What a chapter did, kept as its Saga left: cards-chapters.js.)
    const label = opts.chapter ? 'chapter ' + Object.keys(ROMAN_MAP).find(n => ROMAN_MAP[n] === opts.chapter) : kind === 'trigger' ? 'trigger' : 'activated';
    const sourceBaseName = opts.sagaName || (sourcePerm.label ? `${sourcePerm.name} ${sourcePerm.label}` : sourcePerm.name);
    const pseudoPerm = {
      id: prefix + '_' + sourcePermId + '_' + abilityIdx + '_' + ts,
      // (A "for each opponent" ability's reflexive abilities name their opponent when there are several: Nihiloor.)
      name: sourceBaseName + ' (' + label + ')'
        + (opts.forPlayerId && this.players.length > 2 ? ' for ' + this.getPlayerName(opts.forPlayerId) : ''),
      timestamp: ts,
      // An ability has a controller and no owner (CR 113.8): "you" is who controls its source as it is fired, whoever owns the card
      // (Mind Control on Craterhoof Behemoth). A restore says who that was (opts.controller).
      owner: opts.controller || sourcePerm.controller || sourcePerm.owner || 'player_0',
      controller: opts.controller || sourcePerm.controller || sourcePerm.owner || 'player_0',
      printedTypes: [], printedSupertypes: [], printedSubtypes: [],
      printedPower: null, printedToughness: null,
      printedAbilities: [], printedColors: [],
      manaValue: 0, manaCost: '', oracleText: effectText,
      imageUri: sourcePerm.imageUri, isManualEffect: true,
      [kind === 'trigger' ? 'isTriggeredAbility' : 'isActivatedAbility']: true,
      abilitySourceId: sourcePermId, abilityIndex: abilityIdx,
      abilityFullText: fullText, isToken: false,
      scryfallData: sourcePerm.scryfallData, counters: {},
    };
    if (firedAtStates) pseudoPerm._firedAtStates = firedAtStates;
    pseudoPerm._firedAtSnapshot = this._buildFiredAtSnapshot(firedAtStates);
    // The graveyards as the ability resolves, for its counts and conditions to read (Conor, 2026-11-22).
    if (/\bgraveyards?\b/i.test(effectText)) pseudoPerm._firedAtGraveyards = _snapshotGraveyards();
    pseudoPerm._firedAtPlayers = _snapshotPlayers();
    if (opts.forPlayerId) pseudoPerm._forPlayerId = opts.forPlayerId;
    this.permanents.push(pseudoPerm);
    // Used from the graveyard (Venom, Evil Unleashed; Renew): the card is not on the battlefield to be targeted.
    if (kind === 'activated' && _exilesThisCardFromGraveyardAsCost(fullText)) pseudoPerm._excludeAbilitySource = true;
    // Likewise from the hand (discard, channel, forecast, cycling) and once the card has left ("When this creature dies, …").
    if (_abilityUsedOffTheBattlefield(fullText, kind)) pseudoPerm._excludeAbilitySource = true;
    // {T} / {Q} in the cost taps / untaps the source (Conor, 2026-11-26; the only tapping the site does).
    else if (kind === 'activated') this._payTapCost(pseudoPerm, sourcePerm, fullText);
    // Or its one target is a card returned from your graveyard to the battlefield (Carnage, Crimson Chaos; Geth): never the source. Read as printed.
    {
      const printed = String(fullText || effectText || '').replace(/"[^"]*"/g, '""');
      if ((printed.match(/\btarget\b/gi) || []).length === 1 &&
          /\btarget\b[^.]*\bcards?\b[^.]*\bfrom your graveyard to the battlefield\b/i.test(printed)) pseudoPerm._excludeAbilitySource = true;
    }
    // Subject pronouns ("it", "that creature") become "target [type]" so "Whenever a Cat attacks, it gains trample" asks for a pick. A UI
    // convenience only: the ability does not target, flagged _nonTargetingSelection. A save replays the text as _THEN_IF_RE left it; a d20
    // result row is fired with its "10—19 | " label, which is not part of the effect.
    // (What an emblem has is no effect of the ability that gives it, and none of its words are to be rewritten: cards-emblems.js.)
    // (A Saga's chapter has no condition whose words could be read as naming the source or another permanent.)
    if (opts.chapter) fullText = '';
    let parsedEffectText = _dropGrantsElsewhere(_takeOutEmblems(effectText).text, fullText).replace(_D20_ROW_RE, '').replace(/\nIf (?:on resolution )?(?=[^,.\n]+,\s*[^.\n]*\b(?:gets?|gains?|has|have|becomes?|loses?)\b)/g, ' Then if ');
    // "Whenever this creature becomes blocked, each creature blocking it gets -1/-1" (Plague Wight; Bob the Claymore, "equipped creature"):
    // "it" is the creature the condition names, not the subject of "gets".
    const blockedM = kind === 'trigger' && String(fullText || '').match(/^when(?:ever)?\s+(this creature|(?:equipped|enchanted) creature)\b[^,]*\bbecomes blocked\b/i);
    if (blockedM) parsedEffectText = parsedEffectText.replace(/\b(each creature blocking) it(?=\s+(?:gets?|gains?|has|loses?|can't)\b)/i, `$1 ${blockedM[1].toLowerCase()}`);
    // "It and Zombies you control gain deathtouch" (Wand of Orcus): each subject has its sentence, so that "it" is read as it is alone.
    // ("… it and other creatures you control that share a creature type with it", Haunted One's quoted trigger: the condition says who.)
    const namedM = kind === 'trigger' && String(fullText || '').match(/^when(?:ever)?\s+(this (?:creature|card)|(?:equipped|enchanted) creature)\b/i);
    if (namedM) parsedEffectText = parsedEffectText.replace(/(^|\.\s+)it (and [^.]*?\byou control\b[^.]*)/i, (_, pre, rest) => {
      const who = namedM[1].toLowerCase();
      return `${pre}${pre ? who.charAt(0).toUpperCase() + who.slice(1) : who} ${rest.replace(/\bwith it\b/i, 'with ' + who.replace('card', 'creature'))}`;
    });
    parsedEffectText = _splitJoinedSubjects(parsedEffectText, true);
    // The subject of such a "target <trigger subject>" is a guess ("target Pirate" for the "it" of Coercive Recruiter). Guesses are kept on
    // the pseudo-permanent so the parser restricts every other "target X" and none of these; a save carries them (savedGuesses).
    const guessedSubjects = new Set(savedGuesses || []);
    const guessTarget = (subject) => { guessedSubjects.add(String(subject).toLowerCase()); return `target ${subject}`; };

    // "You may have target creature get -1/-1" (Fourth Bridge Prowler), "…get +2/+2 and gain haste" (Painsmith): the target is the subject.
    // ("That creature's controller may have target creature of their choice get -3/-3" — Death Match — likewise.)
    // (Not on a restore: the saved text was rewritten as it was fired, and a "you may have target creature get" left in it was "you may have
    // it get" made a pick afterwards, which keeps its "you may" toggle: Attack-in-the-Box, Nissa of Shadowed Boughs.)
    if (!this._restoringBoard) parsedEffectText = parsedEffectText.replace(
      /\b(?:you|that (?:creature|permanent|player)(?:'s controller)?|its controller|they) may have ((?:another |up to \w+ )?target [^.,]*?)(?: of (?:their|your|his or her) choice)? (get|gain|become|lose|have)\b([^.]*)/gi,
      (_, subject, verb, rest) => {
        const s3 = (v) => v.toLowerCase() === 'have' ? 'has' : v.toLowerCase() + 's';
        return subject + ' ' + s3(verb) + rest.replace(/\b(and|,) (get|gain|become|lose|have)\b/gi, (m, j, v) => j + ' ' + s3(v));
      }).replace(/^./, c => c.toUpperCase());
    // "where X is this creature's power/toughness/mana value" (Ouroboroid): X is substituted at fire time from the source's live final state.
    if (/\bX\b/.test(parsedEffectText) && firedAtStates && sourcePermId) {
      const sourceFinalState = firedAtStates.get(sourcePermId);
      if (sourceFinalState) {
        for (const [re, key] of [[/,?\s*where\s+X\s+is\s+this\s+(?:creature|card|permanent)'?s?\s+power\b/i, 'power'],
                                 [/,?\s*where\s+X\s+is\s+this\s+(?:creature|card|permanent)'?s?\s+toughness\b/i, 'toughness'],
                                 [/,?\s*where\s+X\s+is\s+(?:this\s+(?:card|permanent|creature)'?s?\s+)?mana\s+value\b/i, 'manaValue']]) {
          const m = parsedEffectText.match(re);
          if (!m) continue;
          // "Attach up to one target Equipment to her. Then … gets +X/+0 …, where X is Amy Rose's power": her power with that Equipment on
          // (_readAttachX), until one is picked the power she had as it was fired.
          const boost = /\battach (?:up to one )?target equipment\b[^.]*\.[^\n]*?([+]X|[+]0)\/([+]X|[+]0)/i.exec(parsedEffectText.slice(0, m.index));
          if (boost && key !== 'manaValue') pseudoPerm._attachX = { key, p: boost[1] === '+X', t: boost[2] === '+X', fired: sourceFinalState[key] || 0, now: sourceFinalState[key] || 0 };
          parsedEffectText = parsedEffectText.replace(m[0], '').replace(/\bX\b/g, String(sourceFinalState[key] || 0));
          break;
        }
      }
    }

    if (firedAtStates && sourcePermId) {
      parsedEffectText = _lockFireTimeBasePT(parsedEffectText, firedAtStates, sourcePermId);
      parsedEffectText = _fireTimeTargetPowerBound(parsedEffectText, firedAtStates, sourcePermId);
    }
    // "…base power becomes equal to that creature's power" (Belligerent Yearling): the number
    // is another object's, picked after firing.
    const refPT = _basePTFromOtherObject(parsedEffectText, kind === 'trigger' ? fullText : '');
    if (refPT) parsedEffectText = refPT.text;
    // "…gains all activated abilities of target creature" (Quicksilver Elemental): likewise.
    const refAb = refPT ? null : _abilitiesFromOtherObject(parsedEffectText);
    if (refAb) parsedEffectText = refAb.text;
    const refColors = _colorsFromOtherObject(parsedEffectText);
    if (refColors) parsedEffectText = refColors.text;
    // "… with power less than or equal to the amassed Army's power" (Grishnákh, Brash
    // Instigator; Nihiloor): the target is bounded by an object the ability chose.
    const refBound = (refPT || refAb) ? null : _powerBoundFromChosenObject(parsedEffectText);
    if (refBound) parsedEffectText = refBound.text;
    // "It gains this card's other abilities" (Symbiote Spider-Man): its printed abilities, quoted.
    const otherAb = _otherAbilitiesOfThisCard(parsedEffectText, sourcePerm.printedAbilities, fullText);
    if (otherAb) parsedEffectText = otherAb.text;

    parsedEffectText = _laterCombatants(_nameTheGroupMeant(_nameTheCardPut(parsedEffectText, pseudoPerm, fullText, (sourcePerm.scryfallData || {}).oracle_text), pseudoPerm));
    // "where X is the number of [desc]": the count is frozen at fire time, in the text and in the boost.
    if (/\bX\b/.test(parsedEffectText) && firedAtStates) {
      // ("… as you activate this ability": when it is counted, Agility Bobblehead, and no part of what is. A rule's own words end before it.)
      parsedEffectText = parsedEffectText.replace(/(\bwhere X is [^.;\n]+?) as you activate this ability\b/i, '$1');
      // "Whenever another creature you control enters, this card gets +X/+0 …, where X is that creature's power" (Arni, Renowned Champion): not its
      // own power, as "that creature's" is when the creature itself gets the boost.
      parsedEffectText = parsedEffectText.replace(/(^|\.\s+)(this \w+ gets? [^.]*?\bwhere X is) that creature's\b/gi, "$1$2 the other creature's");
      const _counted = this._amountOfX(parsedEffectText, firedAtStates, sourcePermId, { fullText, id: pseudoPerm.id });
      if (_counted) {
        parsedEffectText = parsedEffectText
          .replace(_counted.clause, _counted.clause.replace(/where\s+X\s+is/i, `where ${_counted.value} is`))
          .replace(/\bX\b/g, String(_counted.value))
          .replace(/(\bcan't\b[^.;\n]*?),\s*where \d+ is [^.;\n]+/i, '$1');
        parsedEffectText = _fixNumberArticle(parsedEffectText);
      }
    }

    // "…, choose one and this card gets +1/+1" with two modes that change no characteristic (Glorfindel, Dauntless Rescuer).
    parsedEffectText = parsedEffectText.replace(/^choose one and\s+(?=this\b)/i, '');
    // "…becomes a random color permanently." (Prismatic Dragon): rolled now; a save has the colour written in.
    parsedEffectText = parsedEffectText.replace(/\bbecomes a random color(?:\s+permanently)?/gi,
      () => `becomes ${this._randomPick(['white', 'blue', 'black', 'red', 'green'])}`);
    parsedEffectText = _writeOutDurations(parsedEffectText);
    // "If this land isn't a creature, it becomes a 2/4 Wizard creature …" (Great Hall of the Biblioplex, Veiled Serpent): "it" is the permanent named.
    parsedEffectText = _ownTypeAsSelf(parsedEffectText, sourcePerm);
    // "If this creature is a Warrior, put a flying counter on it and it becomes a Spirit Warrior Angel …" (Ascendant Spirit): the counter is
    // the player's to place, and its words are no part of the subject of "becomes".
    parsedEffectText = _dropJoinedAction(parsedEffectText);
    // Read once, as the ability resolves (CR 608.2c): "If this creature is a Warrior, it becomes a … 8/8" (Figure of Destiny) does nothing to one that
    // is none. (A save has the text without it; a trigger's "if" has been read before it was fired: triggerIf.)
    // (_ownIfsMet: the sweep and the audit fire each ability alone and ask what it does when it is so.)
    if (kind === 'activated' && !opts.saved && !this._ownIfsMet && /^if\s+this\s+\w+(?:'s)?\s+[^,]+,\s*(?:it|he|she)\s+(?:becomes?|gets?|gains?|loses?|has)\b/i.test(parsedEffectText)) {
      const now = triggerIf(sourcePermId, 'When this creature enters, ' + parsedEffectText, firedAtStates || this.getAllFinalStates());
      if (now && now.holds === null) pseudoPerm._askedIf = now.words;
      if (now && now.holds === false) { pseudoPerm._unmetIf = now.words; parsedEffectText = ''; }
    }
    parsedEffectText = parsedEffectText.replace(/^if\s+this\s+(land|permanent|creature|artifact|enchantment|card|token|vehicle|equipment)(?:'s)?\s+[^,]+,\s*it\s+(?=(?:becomes?|gets?|gains?|loses?|has)\b)/i, 'This $1 ');
    // A target named only in that condition is still what "it" means afterwards (A Killer Among Us).
    {
      const _ifClause = parsedEffectText.match(/^if\s+[^,]+,\s*/i);
      const _ifTarget = _ifClause && /\btarget\b/i.test(_ifClause[0]) ? _abilityTargetBefore(_ifClause[0], _ifClause[0].length) : null;
      if (_ifTarget && !/\btarget\b/i.test(parsedEffectText.slice(_ifClause[0].length))) {
        parsedEffectText = _ifClause[0] + parsedEffectText.slice(_ifClause[0].length)
          .replace(/\bit\s+(gets?|gains?|has|becomes?|loses?)\b/i, _ifTarget + ' $1');
      }
    }
    // "When this Aura enters, if it's on the battlefield, it loses "enchant …" and gains …" (Animate Dead, Dance of the Dead): both "it"s entered.
    {
      const _entered = kind === 'trigger' && String(fullText || '').match(/^when(?:ever)?\s+(this\s+[\w-]+)\s+enters\b/i);
      // (Written "This enchantment": the parser reads that, not "this Aura", as the card itself.)
      const _self = /^this\s+aura$/i.test(_entered ? _entered[1] : '') ? 'This enchantment'
        : _entered ? _entered[1].charAt(0).toUpperCase() + _entered[1].slice(1).toLowerCase() : '';
      if (_entered && /^if\s+it's\s+(?:still\s+)?on\s+the\s+battlefield,\s*it\s+(?:gets?|gains?|has|becomes?|loses?)\b/i.test(parsedEffectText)) {
        parsedEffectText = parsedEffectText
          .replace(/^if\s+it's\s+(?:still\s+)?on\s+the\s+battlefield,\s*it\s+/i, _self + ' ')
          .replace(/^([^.]*?\bloses\s+"[^"]*")\s+and\s+gains\s+"(\w)/i, (_, lost, c) => `${lost}. ${_self} gains "${c.toUpperCase()}`);
      }
    }
    // Strip a leading "if [condition], ": a resolution condition, not a filter or target (Eminence).
    parsedEffectText = (_leadingIfClause(parsedEffectText) || { rest: parsedEffectText }).rest;
    // "For each player, choose up to one other target artifact or creature that player controls" (Kitesail Larcenist) becomes "Up to N
    // other target …": each player's permanents, yours included, are offered for one of those picks only (_onePickPerPlayer). Read off the
    // printed text: a saved board replays the text already rewritten.
    parsedEffectText = _fireTimeBecomesRewrites(parsedEffectText, this.players.length);
    if (/\bfor each player, choose up to one (?:other )?target [^.]+? that player controls\./i.test(fullText || '') &&
        /^up to \d+ (?:other )?target\b/i.test(parsedEffectText)) pseudoPerm._onePickPerPlayer = true;
    if (/\bfor each opponent, choose up to one target [^.]+? that opponent controls\./i.test(fullText || '') &&
        /^up to \d+ target [^.]+ phase out\b/i.test(parsedEffectText)) pseudoPerm._onePickPerPlayer = true;
    parsedEffectText = _writeOutEarthbend(parsedEffectText);
    parsedEffectText = _writeOutConditionalItems(parsedEffectText);
    parsedEffectText = _writeOutPronounClauseList(parsedEffectText);
    parsedEffectText = _fireTimeNewObjectRewrites(parsedEffectText);
    const cardValueText = _fireTimeCardValueAsX(parsedEffectText);
    if (cardValueText) parsedEffectText = cardValueText;
    // Strip "Activate only if/when/as …": enforced at fire time, not a continuous condition on the pseudo-perm's effects.
    parsedEffectText = parsedEffectText.replace(/\s*\.\s*Activate(?:\s+this\s+ability)?\s+only\s+[^.]+\.?\s*$/i, '');
    // "you may pay <anything>. If you do, <effect>": the cost is assumed paid, only the effect is parsed.
    parsedEffectText = parsedEffectText.replace(/you may pay [^.]+\.\s*If you do(?:n't)?,?\s*(?![^\n]*\bOtherwise,)/gi, '');

    // The trigger condition (before the first comma) gives the subject type: "it" becomes "target Cat", not "target creature" ("another Cat attacks").
    let triggerSubject = 'creature'; // safe default
    let triggerWho = null;   // The same in all the condition's words ("creature you control with flying"), when it says more.
    let triggerHasAnother = false;
    let triggerSelfOrAnother = false;
    let triggerIsSelf = false; // true when condition starts with "this creature/this permanent/this card"
    // "Whenever equipped creature attacks, it gains deathtouch …" (Reaper's Talisman): a pronoun with no target before it is the attached permanent.
    let triggerAttached = null;
    // "Whenever a creature you control attacks alone, it gains double strike" (Rafiq of the Many), "a Samurai or Warrior you control" (Selfless
    // Samurai), "attacks a player alone" (Yuriko, Blade of the Mighty): only one creature can be meant, so nothing is picked, as with exalted.
    let triggerAlone = null;
    if (fullText && kind === 'trigger') {
      // A modal trigger's full text carries its "• …" mode lines; the condition is in the first.
      const headLine = fullText.trim().split('\n')[0];
      const stripped = _stripAbilityWord(_modalTriggerHeader(headLine) || headLine);
      const commaIdx = _triggerConditionCommaIndex(stripped);
      const condText = commaIdx >= 0 ? stripped.substring(0, commaIdx) : stripped;
      // Self-referential trigger ("this creature/permanent/card/token …"): "it" is the source. The leading When/Whenever/At is stripped first.
      const condCore = condText.replace(/^(?:when(?:ever)?|at)\s+/i, '');
      // "You may exert this creature as it attacks. When you do, it gets …": "it" is the exerter.
      // ("Whenever this Vehicle attacks", "Whenever one or more +1/+1 counters are put on this creature": the card named anywhere, by its type or
      // subtype too, and no other permanent, as in "becomes attached to a creature".)
      const _named = /\bthis\s+(?!turn\b|spell\b|ability\b|way\b|combat\b|phase\b|step\b|game\b)[\w'\u2019-]+\b/gi;
      if (/^this\s+(?:creature|permanent|card|token)\b/i.test(condCore) || /^you may exert this\b/i.test(condCore)
          || (_named.test(condCore) && !_OTHER_OBJECT_RE.test(condCore.replace(_named, '')))) {
        triggerIsSelf = true;
        if (!/\bthis\s+(?:creature|card|token)\b/i.test(condCore)) triggerSubject = 'permanent';   // (No creature yet, perhaps: Fleetwheel Cruiser.)
      }
      // "Whenever this creature or equipped creature attacks, it gets +2/+0" (Chainflail Centipede): attached, only the equipped one can be meant.
      const _attM = condCore.match(/^(this\s+creature\s+or\s+)?((?:equipped|enchanted|fortified)\s+(?:creature|permanent|land|artifact))\b(?!'s)/i);
      // ("When enchanted creature dies, … It loses "enchant creature" …" — Takklemaggot: once it has left, "it" is not that creature.)
      const _attGone = /^(?:this\s+creature\s+or\s+)?(?:equipped|enchanted|fortified)\s+\w+\s+(?:dies|leaves\b|is put into)/i.test(condCore);
      if (_attM && !_attGone && (!_attM[1] || this._attachedTargetOf(sourcePermId))) {
        triggerAttached = _attM[2].toLowerCase();
        triggerIsSelf = false;
      }
      const _aloneM = condCore.match(/^an?\s+([^,]+?\s+you\s+control)\s+attacks\s+(a\s+player\s+)?alone(?:\s+this\s+turn)?$/i);
      if (_aloneM) triggerAlone = `each ${_aloneM[1]} attacking ${_aloneM[2] ? 'a player ' : ''}alone`;
      // "another [subtype/type]" — also marks that the source itself is excluded
      const anotherMatch = condText.match(/\banother\s+((?:nontoken\s+)?[A-Za-z]\w*)/i);
      // "Whenever this creature or another creature you control enters, that creature gets +2/+2" (Ambuscade Shaman, Ardoz, Alex Wilder):
      // the creature that entered may be the source, so it is not kept out of the pick.
      const _selfNames = [sourcePerm.name, String(sourcePerm.name || '').split(',')[0]].filter(n => n && n.length > 2)
        .map(n => n.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
      triggerSelfOrAnother = !!anotherMatch &&
        new RegExp('^(?:this\\s+[\\w-]+' + _selfNames.map(n => '|' + n).join('') + ')\\s+or\\s+another\\b', 'i').test(condCore);
      if (anotherMatch) {
        triggerHasAnother = true;
        triggerSubject = anotherMatch[1];
      } else {
        // "a/an [subtype/type] [action]" — e.g. "a creature attacks you"
        const aMatch = condText.match(/\ban?\s+((?:(?:nontoken|historic)\s+)?[A-Za-z]\w*)\s+(?:you\s+(?:control|own)\s+)?(?:attacks?|dies|enters|leaves|is\s+dealt|gains?|loses?)/i);
        if (aMatch) triggerSubject = aMatch[1];
      }
      if (!triggerIsSelf && !triggerAttached) triggerWho = ((/\bplayer chooses an? ([^.,]+)\. It\b/i.exec(headLine) || [])[1]) || _triggerSubjectOf(condText);
      // "Whenever a player attacks, … that player chooses an attacking creature. It gets +2/+0" (Mirkwood Trapper): never a player.
      if (/^(?:player|opponent)s?$/i.test(triggerSubject)) triggerSubject = 'creature';
    }
    // The player attacked (Gornog, the Red Reaper), dealt combat damage (Riptide Entrancer, Stilt-Man) or named by the trigger ("each opponent's
    // upkeep" — Tooth Collector; "an opponent becomes the monarch" — Garland) is an opponent. Not "each player's turn" (Kitt Kanto).
    const _trigCond = fullText ? fullText.trim().split('\n')[0].split(',')[0] : '';
    // One attacked or dealt damage is who the creatures the trigger names attack, when the board shows it (_attackersNamedByTrigger).
    const _attacked = /\battacks? (?:a player|an opponent)\b/i.test(fullText ? fullText.trim().split('\n')[0] : '')
      || /\b(?:this [\w-]+|you control|(?:enchanted|equipped) \w+)\s+deals? (?:combat )?damage to (?:a player|an opponent|defending player)\b/i.test(_trigCond);
    if (fullText && kind === 'trigger' && (_attacked || /\b(?:each|an) opponent\b|\bopponent's\b/i.test(_trigCond))) {
      parsedEffectText = parsedEffectText.replace(/\b(target [\w-]+(?:,? [\w-]+)*?) that player controls\b/gi, _attacked ? '$1 defending player controls' : '$1 an opponent controls');
    }
    const _namedPlayer = kind === 'trigger' ? _nameThatPlayersGroup(parsedEffectText, _trigCond) : parsedEffectText;
    const _fought = kind === 'trigger' ? _nameWhomItMeets(_namedPlayer, fullText) : _namedPlayer;
    const _pickDamaged = (_namedPlayer !== parsedEffectText && /\btarget opponent controls\b/i.test(_namedPlayer)) || (_fought !== _namedPlayer && /\bdeals combat damage\b/i.test(_trigCond));
    if (_fought !== _namedPlayer && /^defending player chooses\b/i.test(_namedPlayer)) pseudoPerm._nonTargetingSelection = true;
    parsedEffectText = _fought;
    // "another" or "other [thing]" in the effect text also excludes the source ("another target creature", "each other creature you control").
    // Not "in addition to its other types" (Liquimetal Coating), "a creature type other than Wall" (Imagecrafter) nor an "other" in a count
    // ("for each other attacking Goblin" — Goblin Rabblemaster; "where X is the greatest power among other Dragons" — Skanos Dragonheart;
    // X may be written out by now: Tuya Bearclaw).
    const _effectTextForOther = parsedEffectText.replace(/\bwhere (?:X|-?\d+) is [^.\n]+/gi, '').replace(/\b(?:its|their|his|her|the|any)\s+other\b|\btypes?\s+other\s+than\b|\b(?:for each|the (?:total )?number of)\s+other\b(?!\s+target\b)/gi, '');
    const effectHasAnother = /\banother\s+(?:target\s+)?[A-Za-z]/i.test(_effectTextForOther) || /\bother\s+[A-Za-z]/i.test(_effectTextForOther);
    // "Another" in the trigger condition says who caused the trigger, not who may be targeted ("Whenever this creature or another Human you
    // control enters, target creature gains double strike" — Théoden, King of Rohan). It keeps the source out only when the effect has no target.
    if (effectHasAnother || (triggerHasAnother && !triggerSelfOrAnother && !/\btarget\b/i.test(parsedEffectText))) pseudoPerm._excludeAbilitySource = true;
    // A restore replays the text as rewritten ("it" made "target creature"), which these readings cannot see again: the save carries them.
    const savedFlags = opts.saved || {};
    if (savedFlags.excludeAbilitySource) pseudoPerm._excludeAbilitySource = true;
    // "target creature you control other than enchanted creature" (Due Diligence): nor the attached permanent (cards-targeting.js).
    if (/\bother than (?:enchanted|equipped) (?:creature|permanent)\b/i.test(parsedEffectText)) pseudoPerm._excludeAttachedOfSource = true;
    if (effectHasAnother) triggerHasAnother = true;

    // Whether the effect names an explicit "target" (apart from the "it" conversion below): then "It loses all abilities" is that target, so
    // a self-referential trigger must not pin it to the source (The Wondrous Wasp). "Choose any number of creatures …" (Sigarda's Vanguard) counts.
    const _effectTextHadExplicitTarget = /\btarget\b|\bchoose (?:any number of|up to \w+|two|three|four|five|six) (?:creatures|lands|artifacts|enchantments|permanents)\b|\b(?:creature|land|artifact|enchantment|permanent) of your choice\b/i.test(parsedEffectText);

    // "At the beginning of combat on each opponent's turn, … If they don't, they can't attack you this combat" (Champions of Minas Tirith),
    // "… creatures they control can't attack Jaces you control" (Jace, Multiverse Architect): "they" are the player whose turn it is.
    if (kind === 'trigger' && /^(?:at the beginning of [^,]*\b(?:each|that) (?:other )?(?:player|opponent)'s (?!hand)|whenever an opponent casts a spell during their turn)/i.test(fullText || '')) {
      parsedEffectText = parsedEffectText
        .replace(/\bcreatures (?:they|that player) controls? (?=(?:can't|attack|don't)\b)/gi, 'creatures the active player controls ')
        .replace(/(^|[.,]\s+)(they|that player|that opponent) (?=can't attack\b)/gi, (_, lead, who) => `${lead}${/^[A-Z]/.test(who) ? 'C' : 'c'}reatures the active player controls `)
        // ("… they can't attack this turn and you put a peace counter on this enchantment", Peace in Our Time: the counter is put on by hand.)
        .replace(/(\bthe active player controls can't attack\b[^.]*?) and you put an? [\w+/-]+ counter on this \w+(?=\.)/gi, '$1');
    }
    // "It deals damage … to target opponent. They gain control of this artifact" (Pumpkin Bombs), "If the player does, they gain control of
    // this creature" (Emberwilde Djinn).
    parsedEffectText = parsedEffectText.replace(/(^|[.,]\s+)(they) gain (?=control of this \w+)/gi,
      (_, lead, who) => `${lead}${/^T/.test(who) ? 'T' : 't'}hat player gains `);
    let spellTargetsPicked = false;
    // "Whenever one or more Elves you control attack, they gain deathtouch", "Whenever one or more creatures attack one of your opponents, those
    // creatures gain menace" (Frontier Warmonger), "Whenever you attack with exactly two creatures, those creatures …" (Love on the
    // Battlefield): the attackers the condition names, on the board it was fired on. (Garruk, Curse Breaker's own is in its -4.)
    {
      const nested = parsedEffectText.match(/^(until your next turn, )(whenever one or more [^,]*?\battacks?\b[^,]*),\s*/i);
      const group = nested ? _attackersNamedBy(nested[2]) : kind === 'trigger' ? _attackersNamedBy(fullText) : null;
      if (group) {
        const cap = (s) => s.charAt(0).toUpperCase() + s.slice(1);
        if (nested) parsedEffectText = nested[1] + parsedEffectText.slice(nested[0].length);
        parsedEffectText = parsedEffectText.replace(/(^|[.,]\s+)(they|those creatures) (?=(?:each )?(?:gain|get|have|become|lose|can't|attack|don't)\b)/i,
          (whole, lead, _, at, all) => /\btarget\b|\b(?:each|all)\b/i.test(all.slice(0, at)) ? whole : lead + (/,/.test(lead) ? group : cap(group)) + ' ');
      }
      // "Whenever you cast a spell that targets one or more creatures, those creatures gain flying" (Storm, Windrider): picked.
      if (kind === 'trigger' && /^whenever you cast a spell that targets one or more creatures,/i.test(fullText || '')) {
        parsedEffectText = parsedEffectText.replace(/^those creatures (?=(?:gain|get)\b)/i, 'Any number of target creatures ');
        spellTargetsPicked = true;
      }
    }

    // "…put three +1/+1 counters on target land you control. If you do, that land becomes …" (Cyclone Sire): "If you do, …" / "When you do, …"
    // stay in the text, asked with a toggle (_splitConditionalBranches; the parser strips what that leaves; Earthbender Ascension).
    // A pronoun after a named target is that target, written out ("put a trample counter on up to one target creature you control. It becomes a
    // Bear …" — Beorn the Fierce), so the picker offers what the ability can take. Only a pronoun with no target before it falls back on a guess
    // or a bare noun, and only that is a pick the ability does not target (didItConversion).
    const targetFor = (text, offset, noun) => {
      if ((text.slice(0, offset).match(/"/g) || []).length % 2) return null; // inside a quoted ability
      const phrase = _abilityTargetBefore(text, offset);
      if (!phrase) return null;
      // "That land" is not a target that can only be a creature.
      if (noun && noun !== 'permanent') {
        const kinds = phrase.toLowerCase().match(/\b(?:creature|land|artifact|enchantment|planeswalker|battle)\b/g);
        if (kinds && !kinds.includes(noun)) return null;
      }
      const built = buildAppliesToFromText(phrase);
      return built && built.isSpellTarget && built.fn ? phrase : null;
    };
    let didItConversion = spellTargetsPicked;
    // A pronoun made the pick that stands for a card put onto the battlefield under your control ("put a commander you own … onto the
    // battlefield. It gains haste" — Hellkite Courser): that card, not the source, even when the trigger is the source's own.
    let pickForPutCard = false;
    // "Whenever a creature you control enters, you may attach this Equipment to it" (Sai of the Shinobi), "… attach this Aura to that creature"
    // (Prison Term): picked from what the condition describes, or, attacking alone, the one creature it can be (Ancestral Katana: no pick, and
    // firing it is paying). The attaching is an _attachMarker's, as for a target (cards-parser.js, _applyFiredAttach).
    // ("This enchantment becomes an Aura with … Put target creature card … and attach this enchantment to it": Necromancy.)
    if (kind === 'trigger' && (['Aura', 'Equipment'].some(t => (sourcePerm._copied ? sourcePerm._copied.card.subtypes : sourcePerm.printedSubtypes || []).includes(t)) || /\bbecomes an aura\b/i.test(fullText || ''))) {
      const subject = _attachPronounSubject(parsedEffectText, fullText);
      if (subject) {
        parsedEffectText = parsedEffectText.replace(_ATTACH_TO_PRONOUN_RE, (whole, pronoun) =>
          whole.slice(0, -pronoun.length).replace(/^(attach) it\b/i, '$1 this card') + (subject.group ? `the ${subject.words}` : guessTarget(subject.words)));
        if (subject.group) parsedEffectText = parsedEffectText.replace(/you may pay [^.]+\.\s*When you do,?\s*(?=attach\b)/i, '');
        else { didItConversion = true; pickForPutCard = true; }
      }
    }
    // "Whenever this card or another Cat you control enters, attach up to one target Equipment you control to that creature" (Kemba, Kha
    // Enduring): the creature is picked beside the Equipment. Only the Equipment is a target, so the ability is not flagged as targeting nothing.
    const entrant = kind === 'trigger' ? _attachEntrantWords(parsedEffectText, fullText) : null;
    if (entrant) parsedEffectText = parsedEffectText.replace(_ATTACH_TARGET_TO_ENTRANT_RE, (_, lead) => lead + guessTarget(entrant));
    // "… gain control of the other creature" (Charisma), "Whenever this creature blocks a creature, that creature doesn't untap …" (Wall of
    // Frost), "… becomes blocked by a creature, that creature gets …": neither the source nor the creature it is attached to but the one it
    // met. Picked, and already picked when the blocks on the board leave one it can be.
    const otherCreature = kind === 'trigger' ? _otherCreatureOfTrigger(fullText) : null;
    let metIds = [];
    if (otherCreature) {
      if (otherCreature.attached) pseudoPerm._excludeAttachedOfSource = true;
      const picked = parsedEffectText
        // ("At the beginning of each combat, unless you pay {R}, whenever this creature blocks …, that creature gains first strike": Goblin Flotilla.)
        .replace(/^unless you pay [^,]+, whenever [^,]+, (?=that creature\b)/i, '')
        .replace(new RegExp(`\\b${_OTHER_CREATURE}(?=\\s+(?:gets?|gains?|has|loses?|becomes?|is|can't|doesn't)\\b)|(?<=\\bgain control of )${_OTHER_CREATURE}\\b`, 'gi'),
          () => otherCreature.words === 'creature' ? guessTarget('creature') : `target ${otherCreature.words}`)
        .replace(/(\bgain control of target [^.]*?) at end of combat\b/i, '$1');   // (Tolarian Entrancer: when the player fires it.)
      if (picked !== parsedEffectText) {
        parsedEffectText = picked; didItConversion = true; pickForPutCard = true;
        if (!otherCreature.attached) pseudoPerm._excludeAbilitySource = true;
      }
      const met = otherCreature.fights && !this._restoringBoard && (otherCreature.attached ? this._attachedTargetOf(sourcePermId) : sourcePermId);
      if (met) metIds = _foughtBy(met, otherCreature.fights, firedAtStates || this.getAllFinalStates());
    }
    // "Whenever a creature blocks a black or red creature, the blocking creature gets +1/+1" (Righteous Indignation), "Whenever a creature
    // attacking one of your opponents becomes blocked …, that attacking creature gains …" (Seifer): one of them, picked.
    else if (kind === 'trigger' && /^when(?:ever)? an? [^,]*\b(?:blocks|becomes blocked)\b/i.test(fullText || '')) {
      const picked = parsedEffectText.replace(/^(?:the|that) (blocking|attacking) creature (?=gets?\b|gains?\b|has\b)/i, (_, w) => `target ${w.toLowerCase()} creature `);
      if (picked !== parsedEffectText) { parsedEffectText = picked; didItConversion = true; }
    }
    // "Whenever an opponent taps a land for mana, that land doesn't untap during its controller's next untap step" (Vorinclex): one of them, picked.
    else if (kind === 'trigger' && /^whenever (?:an opponent|a player|you) taps? an? (?:[\w-]+ )*?(?:land|permanent) for mana,/i.test(fullText || '')) {
      const [, who, what] = fullText.match(/^whenever (an opponent|a player|you) taps? an? ((?:[\w-]+ )*?(?:land|permanent)) for mana,/i);
      const owner = { 'an opponent': ' an opponent controls', you: ' you control' }[who.toLowerCase()] || '';
      const picked = parsedEffectText.replace(/\bthat (?:land|permanent) (?=(?:doesn't|can't|gets?|gains?|has|loses?|becomes?|is)\b)/i, `target ${what}${owner} `);
      if (picked !== parsedEffectText) { parsedEffectText = picked; didItConversion = true; }
    }
    // "Whenever you put one or more counters on a creature, until end of turn, that creature can't be blocked by …" (Rikku): picked too.
    else if (kind === 'trigger' && !triggerIsSelf && !triggerAttached) {
      parsedEffectText = parsedEffectText.replace(/\bthat creature (?=(?:can't|doesn't|must)\b)/gi, (m, at, whole) =>
        targetFor(whole, at, 'creature') || /\b(?:creates?|target)\b/i.test(whole.slice(0, at)) ? m : (didItConversion = true, guessTarget(triggerWho || triggerSubject) + ' '));
    }
    // "Whenever an Aura you control becomes attached to a nonland permanent an opponent controls with mana value less than or equal to that
    // Aura's mana value, gain control of that permanent …" (Eriette, the Beguiler): picked from the permanents such an Aura is on.
    const becameEnchanted = kind === 'trigger' && String(fullText || '').match(/^whenever an aura you control becomes attached to an? ((?:[\w-]+ )?permanent) an opponent controls with mana value less than or equal to that aura's mana value,/i);
    if (becameEnchanted) {
      const picked = parsedEffectText.replace(/\bgain control of that permanent\b/i, (m) => `${m.slice(0, 15)} target ${becameEnchanted[1].toLowerCase()} an opponent controls`);
      if (picked !== parsedEffectText) { parsedEffectText = picked; didItConversion = true; }
    }
    // "If an ability of an artifact, creature, or planeswalker is countered this way, that permanent loses all abilities …" (Tishana's
    // Tidebinder): asked with a toggle, and the permanent whose ability it was is picked from those kinds.
    {
      const picked = parsedEffectText.replace(/\bif an ability of an? ([\w-]+(?:,? (?:or )?[\w-]+)*?) is countered this way, that permanent\b/gi,
        (_, kinds) => `If an ability is countered this way, target ${kinds}`);
      if (picked !== parsedEffectText) { parsedEffectText = picked; didItConversion = true; }
    }
    // "…the base power and toughness of each creature that dealt damage to it this turn become 0/2" (Brine Hag): not tracked, so the creatures are picked.
    {
      const picked = parsedEffectText.replace(/\beach (creature|permanent) that dealt (?:combat )?damage to (?:it|this (?:creature|card|permanent)) this turn\b/gi,
        (_, noun) => `any number of target ${noun.toLowerCase()}s`);
      if (picked !== parsedEffectText) { parsedEffectText = picked; didItConversion = true; }
    }
    // "It's a Spirit in addition to its other types" → "target creature is a Spirit in addition …"
    {
      // Not inside "create a token that's a copy …, except it's a …": that describes the token.
      // The noun is the target the ability already named, if it named one.
      {
        let soFar = '';
        parsedEffectText = _splitSentencesOutsideQuotes(parsedEffectText).map(sentence => {
          const named = soFar.match(/.*\btarget\s+(?:[\w'-]+\s+){0,3}?(creature|land|artifact|enchantment|planeswalker|permanent)\b/i);
          soFar += sentence + ' ';
          if (/\bcreates?\b|\bcopy\b/i.test(sentence)) return sentence;
          // Nor the "it's" of a rider's condition ("If it's a land, it becomes an Island in addition …"). One noun of a list ("up to one target
          // artifact, creature, or non-Aura enchantment card" — Excava, the Risen Past) is as much a guess as the trigger subject.
          const namedOneOfSeveral = named && /^\s*(?:,|or\b|and\b)/i.test(soFar.slice(named[0].length));
          const sentenceStart = soFar.length - sentence.length - 1;
          return sentence.replace(/(?<!except\s)(?<!\bif\s)(?<!\bas long as\s)\bit's\s+(an?\s+[^.]*?\bin addition to its other\b)/gi,
            (_, rest, offset) => {
              const real = targetFor(soFar, sentenceStart + offset);
              if (real) return `${real} is ${rest}`;
              didItConversion = true;
              return `${!named ? guessTarget(triggerWho || triggerSubject) : namedOneOfSeveral ? guessTarget(named[1].toLowerCase()) : 'target ' + named[1].toLowerCase()} is ${rest}`;
            });
        }).join(' ');
      }
      // "that land becomes …", "the creature gains …"
      parsedEffectText = parsedEffectText.replace(
        /\b(?:that\s+(land|artifact|enchantment|planeswalker)|the\s+(creature))\s+(get[s]?|gain[s]?|ha[s]|have|is|becomes?|loses?)\b/gi,
        (match, n1, n2, verb, offset, whole) => {
          const noun = (n1 || n2).toLowerCase();
          const real = targetFor(whole, offset, noun);
          // ("Landfall — … If that land is a Desert, that creature gains …": the land that entered is no pick — Chani, Blade of Sietch Tabr.)
          if (!real && /\bif $/i.test(whole.slice(0, offset))) return match;
          if (!real && triggerAttached && triggerAttached.endsWith(' ' + noun)) return `${triggerAttached} ${verb}`;
          if (!real) didItConversion = true;
          const yours = !real && _enteredUnderYourControl(whole.slice(0, offset)) ? ' you control' : '';
          if (yours) pickForPutCard = true;
          return `${real || 'target ' + noun + yours} ${verb}`;
        });
    }
    // "Whenever a creature an opponent controls becomes the target of a spell or ability you control, gain control of that creature …" (Willbreaker),
    // "Whenever an opponent taps an artifact for mana, gain control of that artifact …" (Treasure Nabber): the one the trigger names.
    if (kind === 'trigger' && fullText && !triggerIsSelf && !triggerAttached && !_effectTextHadExplicitTarget) {
      const tapped = _trigCond.match(/^whenever an opponent taps an? ([\w-]+) for mana$/i), who = tapped ? `${tapped[1]} an opponent controls` : triggerWho;
      if (who) parsedEffectText = parsedEffectText.replace(/\bgain control of (?:it|that (creature|permanent|artifact|land|enchantment))\b/i, (m, noun) => {
        if (noun && noun.toLowerCase() !== 'permanent' && !new RegExp(`\\b${noun}\\b`, 'i').test(who)) return m;
        if (noun && /\battached to\b/i.test(_trigCond)) return m;   // (Eriette, the Beguiler: not the Aura.)
        didItConversion = true;
        return `gain control of ${guessTarget(who)}`;
      });
    }
    // "Whenever a Mutant you control attacks, double its power": "its" is the creature the trigger names (or the equipped/enchanted one).
    if (/\bdouble\s+its\s+(?:power|toughness)\b/i.test(parsedEffectText)) {
      const attached = kind === 'trigger' && fullText
        ? fullText.match(/\b(?:when(?:ever)?)\s+((?:equipped|enchanted|fortified)\s+\w+)\b/i) : null;
      const owner = attached ? attached[1].toLowerCase() : guessTarget(triggerWho || triggerSubject);
      parsedEffectText = parsedEffectText.replace(/\bdouble\s+its\s+(power|toughness)\b/gi, `double ${owner}'s $1`);
      if (!attached) didItConversion = true;
    }
    // "…untap this creature. It gains protection …" (Pristine Skywise), "…put a +1/+1 counter on this Vehicle and it gains menace" (Mukotai
    // Soulripper): the effect names the source before the pronoun, so "it" is the source whatever the trigger condition says.
    parsedEffectText = parsedEffectText.replace(
      /\b(on|untap|tap) (this (?:creature|vehicle|permanent|artifact|land|enchantment|card)) and it (?=(?:gains?|gets?|has|becomes?|loses?)\b)/gi,
      '$1 $2 and $2 ');
    parsedEffectText = _resolveItToAbilitySource(parsedEffectText, kind === 'activated' ? (/^([^"\n]*?): /.exec(fullText || '') || [])[1] : null);
    // "Target creature …. If it's a Vampire, it also gains lifelink": the rider is about that target.
    parsedEffectText = _resolveRiderSubjectToTarget(parsedEffectText);
    // "… onto the battlefield. It enters tapped and attacking and gains indestructible" (Nick Fury, Spymaster): the card put there, not every
    // attacking creature.
    parsedEffectText = parsedEffectText.replace(/\b(it) (enters (?:tapped and )?attacking) and (?=(?:gains?|gets?|has)\b)/gi, '$1 $2. It ');
    // A pronoun subject becomes the target it stands for, or failing that a guess.
    const pronounSubject = (noun) => (match, verb, offset, whole) => {
      // "Create a 1/1 green Splinter creature token. It has flying …" (Splintering Wind): the token, which the site does not create; left as written.
      if (/\bcreates?\b[^.]*\btokens?\b[^.]*\.\s*$/i.test(whole.slice(0, offset))) return match;
      // ("… this creature become a copy of another target creature, except it has this ability", Protean Thaumaturge: the copy, parseCopyExceptions.)
      if (/\ba copy of [^.]*,? except (?:[^."]*\b(?:and|,) )?$/i.test(whole.slice(0, offset))) return match;
      const real = targetFor(whole, offset, noun);
      // (The attached permanent: "Whenever enchanted creature becomes blocked, it gets +4/+0" — Bestial Fury; "… the creature gets +2/+2" — Slab Hammer.)
      if (!real && triggerAttached && (!noun || triggerAttached.endsWith(' ' + noun))) return `${triggerAttached} ${verb}`;
      // ("You may put a creature card from your hand onto the battlefield. That creature gains haste" — Sneak Attack: one you control.)
      // (Its kind is the pronoun's own, not the trigger's: "Whenever a land you control enters, you may put a creature card … onto the
      // battlefield. That creature gains haste" — U.S.S. Farragut, Bold Explorer.)
      const yours = !real && _enteredUnderYourControl(whole.slice(0, offset)) ? ' you control' : '';
      if (!real && !yours && triggerAlone) return `${triggerAlone} ${verb}`;
      if (!real) didItConversion = true;
      if (yours) pickForPutCard = true;
      return `${real || guessTarget(yours ? noun || triggerSubject : triggerWho || triggerSubject) + yours} ${verb}`;
    };
    // "Whenever this creature attacks, switch its power and toughness" (Valakut Fireboar): "its" is the source or the object the trigger is about.
    if (kind === 'trigger' && !_effectTextHadExplicitTarget && /\bswitch\s+its\s+(?:power|toughness)\b/i.test(parsedEffectText)) {
      const owner = triggerIsSelf ? 'this creature' : guessTarget(triggerWho || triggerSubject);
      parsedEffectText = parsedEffectText.replace(/\bswitch\s+its\s+(?=power|toughness)/gi, (m) => `${m[0]}witch ${owner}'s `);
      if (!triggerIsSelf) didItConversion = true;
    }
    // "Whenever this creature attacks, you may have it become a copy of another target Dinosaur you control" (Sunfrill Imitator): with no target
    // before it, "it" is the source, as the copy's own subject ("this creature becomes a copy of another target …" leaves the card out).
    if (triggerIsSelf) {
      const _itCopy = parsedEffectText.search(/\bit\s+becomes?\s+a\s+copy\s+of\b/i);
      if (_itCopy >= 0 && !/\btarget\b/i.test(parsedEffectText.slice(0, _itCopy))) {
        parsedEffectText = parsedEffectText.slice(0, _itCopy) + 'this creature ' + parsedEffectText.slice(_itCopy).replace(/^it\s+/i, '');
      }
    }
    if (/\bit\b/i.test(parsedEffectText)) {
      // "it gets/gains/has/is/becomes/loses" → "target [subject] gets/…" (not "Target opponent whose turn it is puts …" — The Beamtown Bullies,
      // nor "target attacking creature with a +1/+1 counter on it gains …": Urdnan, Dromoka Warrior)
      parsedEffectText = parsedEffectText.replace(/(?<!\bturn\s|\bcounters? on\s)\bit\s+(get[s]?|gain[s]?|ha[s]|have|is|becomes?|loses?)\b/gi, pronounSubject(null));
      // "Whenever enchanted creature attacks, … it can't be blocked this turn" (Writ of Passage), "… it doesn't untap …" (Stitcher's Graft): the attached one.
      if (triggerAttached) parsedEffectText = parsedEffectText.replace(/(?<!\bturn\s)\bit\s+(can't|doesn't|must)\b/gi,
        (m, verb, offset, whole) => targetFor(whole, offset, null) ? m : `${triggerAttached} ${verb}`);
      // "Whenever a creature you control with reach attacks, untap it and it can't be blocked by creatures with greater power this combat" (Tadeas).
      else if (kind === 'trigger' && triggerWho && !triggerIsSelf) parsedEffectText = parsedEffectText.replace(/(?<!\bturn\s)\bit\s+(can't|doesn't|must)\b/gi, pronounSubject(null));
      const afterSubjects = parsedEffectText;
      // (Not in a quoted ability, whose "its" is its own: The Pride of Hull Clade.)
      parsedEffectText = parsedEffectText.replace(/"[^"]*"|\bits\s+(power|toughness)\b/gi, (m, stat) => stat ? `that creature's ${stat}` : m);
      if (parsedEffectText !== afterSubjects) didItConversion = true;
    }
    // Also convert "that creature/permanent" pronouns (e.g. Gahiji: "that creature gets +2/+0")
    {
      // "…become a copy of another target creature you control …. If you do, this card and that creature each get +2/+0" (Gogo, Mysterious Mime).
      parsedEffectText = parsedEffectText.replace(
        /\b(this\s+\w+\s+and\s+)that\s+(creature|permanent)(?=\s+(?:each|both)\s+(?:get|gain|have|lose)\b)/gi,
        (whole, lead, noun, offset, text) => {
          const real = targetFor(text, offset, noun.toLowerCase());
          return real ? lead + real : whole;
        });
      parsedEffectText = parsedEffectText.replace(/\bthat\s+creature\s+(get[s]?|gain[s]?|ha[s]|have|is|becomes?|loses?)\b/gi, pronounSubject('creature'));
      parsedEffectText = parsedEffectText.replace(/\bthat\s+permanent\s+(get[s]?|gain[s]?|ha[s]|have|is|becomes?|loses?)\b/gi, pronounSubject('permanent'));
      // "Whenever a Vehicle you control attacks, … That Vehicle gains first strike" (Kitsune Ace): by the kind the trigger names.
      if (kind === 'trigger' && !triggerIsSelf && !triggerAttached && /^[A-Za-z][\w'-]*$/.test(triggerSubject) && !/^(?:creature|permanent|player|opponent|land)$/i.test(triggerSubject)) {
        parsedEffectText = parsedEffectText.replace(new RegExp(`\\bthat\\s+${triggerSubject}\\s+(gets?|gains?|has|is|becomes?|loses?)\\b`, 'gi'), pronounSubject(null));
      }
    }
    // "… for as long as it has a divinity counter on it" (Bant): a target of several colours or types written out for "it" has commas, at
    // which the duration's words would stop.
    parsedEffectText = parsedEffectText.replace(/\b(for as long as )target [^."\n]*?,[^."\n]*? (has an? [\w+/-]+ counter on it)\b/gi, '$1it $2');
    // "… Then if you control five or more Rats, each Rat you control gets +2/+0" (Ogre Chitterlord): a condition on that sentence alone, checked
    // after the rest has happened, so it reads the board as it is and not the fire-time snapshot. It gets a line of its own so the sentence
    // before it (a token with a quoted ability) does not hide it. A pronoun in it ("Then if that creature has power 4 or greater, it gains first
    // strike" — Strider, Ranger of the North) is the target already chosen, not a second pick.
    const thenIfAt = parsedEffectText.search(_THEN_IF_RE);
    // (By now the pronoun reads "target creature", the same words as the target before it.)
    const thenIfSameTarget = thenIfAt >= 0 && (parsedEffectText.slice(thenIfAt).match(/\btarget\s+\w+/gi) || [])
      .every(phrase => parsedEffectText.slice(0, thenIfAt).toLowerCase().includes(phrase.toLowerCase()));
    // A test of power or toughness is read as the ability resolves (see _finalPT).
    parsedEffectText = parsedEffectText.replace(_THEN_IF_RE,
      (_, cond) => `\nIf ${/\b(?:power|toughness)\b/i.test(cond) ? 'on resolution ' : ''}${cond}, `);
    // "for each land on the battlefield, choose a basic land type at random" (Lydari Druid): rolled now, one line and one slot a land.
    let rolledLandIds = null;
    if (_RANDOM_LAND_TYPES_RE.test(parsedEffectText.trim())) {
      const lands = this.permanents.filter(p => {
        if (p === pseudoPerm || p.isManualEffect || p.isSpell) return false;
        const st = firedAtStates && firedAtStates.get(p.id);
        return ((st && st.types) || p.printedTypes || []).includes('Land');
      });
      if (lands.length) {
        rolledLandIds = lands.map(p => p.id);
        parsedEffectText = _rolledLandTypesText(lands.map(() => this._randomPick(_BASIC_LAND_TYPES)));
      }
    }
    // (A saved board replays the rolled text; the rewrites above join its lines.)
    if (!rolledLandIds && _ROLLED_LAND_TYPES_RE.test(parsedEffectText.trim())) parsedEffectText = parsedEffectText.trim().replace(/\.\s+/g, '.\n');
    // Lands given a type at random are not targeted either (Thelonite Monk's own "Target land becomes a Forest." is a target, not a roll).
    const isRolledLandTypes = _ROLLED_LAND_TYPES_RE.test(parsedEffectText) && (!!rolledLandIds || /\bat random\b/i.test(fullText || ''));
    if (isRolledLandTypes) didItConversion = true;
    // Creatures "chosen this way" (Elrond of the White Council) are chosen, not targeted; a save has the choice written out as targets.
    if (/\bchosen this way,?\s+and they\b/i.test(effectText) ||
        /\bthe voter chooses an? \w+ they control\.\s+Gain control of any number of target\b/i.test(effectText)) didItConversion = true;
    if (savedFlags.nonTargetingSelection) didItConversion = true;
    if (savedFlags.onePickPerPlayer) pseudoPerm._onePickPerPlayer = true;
    if (didItConversion) pseudoPerm._nonTargetingSelection = true;
    pseudoPerm._guessedTargetSubjects = savedGuesses === null ? null : [...guessedSubjects];
    // Sync oracleText with the fully processed text (X substituted, "if" stripped, …). A "…becomes equal to that creature's power" sentence and
    // "It gains this card's other abilities" keep their own words on display and in a save; only the parser sees the placeholder. A pronoun
    // written out as its target starts its sentence capitalised (Grishnákh), also after a mode's name (The Spear of Leonidas).
    parsedEffectText = parsedEffectText.replace(/(^|\.\s+|\n|\u2014\s+)(target|equipped|enchanted|fortified|each)\b/g, (_, lead, w) => lead + w[0].toUpperCase() + w.slice(1));
    // Its first sentence starts with a capital, as a restore would write it ("you may pay 2 life. If you do, draw a card." fires "Draw a card.").
    parsedEffectText = parsedEffectText.replace(/^[a-z]/, c => c.toUpperCase());
    // A creature type the source chose as it entered is written into the fired text, as _reparseWithChoices writes it into the card's
    // ("… becomes a copy of target creature you control of the chosen type" — Mirror of the Forebears).
    if (sourcePerm.chosenCreatureType && /\bof the chosen (?:creature )?type\b/i.test(parsedEffectText)) {
      const ct = sourcePerm.chosenCreatureType;
      parsedEffectText = parsedEffectText
        .replace(/\b(creatures?\b[^.]*?\byou control)\s+of the chosen (?:creature )?type\b/gi, `${ct} $1`)
        .replace(/\bof the chosen (?:creature )?type\b/gi, ct);
    }
    parsedEffectText = _putBackEmblems(parsedEffectText, effectText);
    let shownText = parsedEffectText;
    for (const r of [refPT || refAb || refBound, refColors, otherAb]) if (r) shownText = shownText.replace(r.plain, r.original);
    pseudoPerm.oracleText = shownText;
    const fakeCard = { name: sourcePerm.name, oracle_text: parsedEffectText, type_line: 'Instant', colors: sourcePerm.printedColors, cmc: 0 };
    // "basic land type of your choice" (and "Choose a land type. Target creature you control gains snow landwalk of the chosen type" — Barbarian
    // Guides): the land-type dropdown appears on the ability pseudo-permanent, not on the source card.
    if (/\bbasic land type of your choice\b|\bchoose a basic land type\b[^.]*\.[^\n]*\bbecomes? that type\b|\bchoose a (?:basic )?land type\b[^.]*\.[^\n]*\blandwalk of the chosen type\b/i.test(parsedEffectText)) {
      pseudoPerm.needsChosenLandType = true;
      pseudoPerm.chosenLandType = null;
      pseudoPerm.originalOracleText = parsedEffectText;
      pseudoPerm.originalCard = fakeCard;
    }
    // Likewise a creature type chosen as the ability resolves: "becomes the creature type of your choice" (Mistform), "Choose a creature type" (Imagecrafter).
    if (/\bcreature type of your choice\b|\bchoose a creature type\b[^.]*\.[^\n]*\b(?:becomes?|of) that type\b/i.test(parsedEffectText)) {
      pseudoPerm.needsChosenCreatureType = true;
      pseudoPerm.chosenCreatureType = null;
      pseudoPerm.originalOracleText = parsedEffectText;
      pseudoPerm.originalCard = fakeCard;
    }
    // "Whenever you attack, choose odd or even. Creatures with mana value of that quality can't block this turn." (Twins of Discord). Not
    // where the creatures only leave the battlefield, which the player does by hand (Thanos, the Mad Titan).
    if (/\bchoose odd or even\b[^\n]*\bof (?:that|the chosen) quality (?:can't|gets?|gains?|ha(?:s|ve)|loses?)\b/i.test(parsedEffectText)) {
      pseudoPerm.needsChosenParity = true;
      pseudoPerm.chosenParity = null;
      pseudoPerm.originalOracleText = parsedEffectText;
      pseudoPerm.originalCard = fakeCard;
    }
    // X is asked for when the board does not give it and it changes something there (_xMatters): how many times the cost was paid ("put that
    // many +1/+1 counters …" — Primal Adversary); a number read off a card that is not on the battlefield (_fireTimeCardValueAsX); the X of a
    // cost ("{X}: … base power and toughness X/X" — Mirror Entity; "Sacrifice X Treasures" — Grim Hireling; "−X: …"); "X is the result" of a
    // die, the sacrificed creature's power (Dina), the X of "Monstrosity X" read by its trigger (Death Kiss; CR 702.94c).
    if (this._xMatters(_takeOutEmblems(parsedEffectText).text, pseudoPerm)) {
      parsedEffectText = _withoutWhereX(parsedEffectText);
      pseudoPerm.oracleText = parsedEffectText;
      fakeCard.oracle_text = parsedEffectText;
      pseudoPerm.hasXValue = true;
      pseudoPerm.xValue = null;
      pseudoPerm.originalOracleText = parsedEffectText;
      pseudoPerm.originalCard = fakeCard;
    }
    // The player its source chose (Guardian Archon), should the source leave.
    pseudoPerm._chosenPlayerAtFire = savedFlags.chosenPlayerAtFire || _chosenPlayerOf(sourcePermId) ||
      (/\bthe active player controls\b/i.test(parsedEffectText) && _activePlayerFor(kind === 'trigger' ? fullText : '', pseudoPerm.controller || pseudoPerm.owner)) || undefined;
    // "When this creature enters, if it was kicked, …" (CR 603.4): what the board does not show is asked, starting at No (parseCardEffects).
    if (opts.saved) { pseudoPerm._askedIf = savedFlags.askedIf || undefined; pseudoPerm._unmetIf = savedFlags.unmetIf || undefined; }
    else if (kind === 'trigger') {
      const cond = triggerIf(sourcePermId, fullText, firedAtStates || this.getAllFinalStates());
      if (cond && cond.holds === null) pseudoPerm._askedIf = cond.words;
    }
    // Pass pseudoPerm directly (not a spread) so choice flags persist on the stored object.
    pseudoPerm.printedTypes = ['Instant'];
    const newEffects = parseCardEffects(pseudoPerm, fakeCard);
    this._flagColorChoice(pseudoPerm, newEffects);
    if (thenIfSameTarget) {
      const slotted = newEffects.filter(e => e._targetSlot !== undefined);
      // (A match can start on the "." that ends the sentence before it, hence the - 1.)
      const before = slotted.filter(e => e._oraclePos < thenIfAt - 1).map(e => e._targetSlot);
      if (before.length) {
        const last = Math.max(...before);
        for (const e of slotted) if (e._targetSlot > last) e._targetSlot = last;
        if (last === 0) for (const e of slotted) delete e._targetSlot;
      }
    }
    if (isRolledLandTypes) {
      newEffects.filter(e => e.type === EFFECT_TYPE.SET_TYPE && e.scope === 'targeted').forEach((e, i) => {
        e._targetSlot = i;
        if (rolledLandIds) e.targetId = rolledLandIds[i] || null;
      });
    }
    // The ability's overall target restriction is the earliest targeted effect's, stamped on ALL effects so the snapshot gate in
    // effectAppliesToPerm blocks the ability when the target did not qualify at fire time (even REMOVE_ABILITIES, which has none of its own).
    // A target per sentence (Gurmag Rakshasa) has one restriction per slot: each slotted effect takes the earliest of its own.
    this._stampFired(newEffects, pseudoPerm, firedAtStates);
    for (const eff of newEffects) {
      eff.sourceId = pseudoPerm.id;
      eff.sourceName = pseudoPerm.name;
      eff.timestamp = ts;
      if (didItConversion || pseudoPerm._nonTargetingSelection) eff._nonTargetingSelection = true;
      // "creatures you control other than this creature become copies of …" (Deceiver of Form). An ability used from the graveyard (Naga Fleshcrafter) has no source to copy.
      if (eff.type === EFFECT_TYPE.COPY && eff.params && eff.params.massCopy &&
          (eff.affectsSelf === false || /\bexile this card from your graveyard\b/i.test(fullText || ''))) {
        eff._excludeSourceId = sourcePermId;
      }
      // Imprint copy from an activated ability (Dermotaxi): the exile entries are tagged with the original source, so remap sourceId to it.
      if (eff.type === EFFECT_TYPE.COPY && eff.params && eff.params.copyFromExiledCard) {
        eff.sourceId = sourcePermId;
        eff.sourceName = sourcePerm.name;
      }
      // "<target> becomes a copy of this creature" (The Flood of Mars, Permeating Mass): the copy source is the ability's permanent, with the
      // same live link the copy picker sets, so a source that is itself a copy passes on what it is copying.
      if (eff.type === EFFECT_TYPE.COPY && eff.params && eff.params.copiesAbilitySource) {
        const copiable = this.copiableCardOf(sourcePermId);
        if (copiable) {
          eff.params.copySource = copiable;
          eff.params._copyTargetPermId = sourcePermId;
        }
        // The source is never what becomes the copy; keep it out of the picker.
        pseudoPerm._excludeAbilitySource = true;
      }
    }
    // "Where X is the enlisted creature's power" (enlist, CR 702.154a): the creature tapped for it, picked once it is fired.
    const enlistEff = newEffects.find(e => e.params && /\benlisted creature's power\b/i.test(e.params.forEachDesc || ''));
    if (enlistEff) {
      Object.assign(enlistEff.params, { amountFromRef: true, refPermId: null });
      pseudoPerm._refPick = { filter: 'nonattacking creature', isTarget: false, excludeSource: true, youControl: true, label: 'Enlisted creature' };
    }
    if (refPT) {
      const ptEff = newEffects.find(e => e.type === EFFECT_TYPE.SET_PT);
      if (ptEff) {
        ptEff.params.ptFromRef = refPT.ptFromRef;
        ptEff.params.refPermId = null;
        pseudoPerm._refPick = refPT.pick;
      }
    }
    // (Dack Fayden, Helping Hand: that opponent is who gets it, not whose it is.)
    const toThatPlayer = pseudoPerm._forPlayerId && /^target opponent gains control of\b/i.test(effectText);
    if (toThatPlayer) this.setTargetPlayer(pseudoPerm.id, pseudoPerm._forPlayerId);
    if (refBound || (pseudoPerm._forPlayerId && !toThatPlayer) || becameEnchanted) {
      // Each target is bounded by the picked object's power at fire time, and a "for each opponent" ability's reflexive abilities target only
      // that opponent's permanents; both are read off the fire-time snapshot.
      const pseudoId = pseudoPerm.id, forPlayerId = toThatPlayer ? null : pseudoPerm._forPlayerId || null;
      const within = (st, states) => {
        if (forPlayerId && st.controller !== forPlayerId) return false;
        // (One already picked stays the ability's, whatever became of the Aura.)
        if (becameEnchanted && !(pseudoPerm._durations || []).some(d => d.target === st.permId)
            && !this._yourAuraOn(st, pseudoPerm.controller, firedAtStates || states)) return false;
        return !refBound || _withinChosenObjectBound(st, pseudoId, refBound.bound);
      };
      const bounded = (fn) => (st, states, ctrl) => (!fn || fn(st, states, ctrl)) && within(st, states);
      for (const e of newEffects) {
        if (e.scope !== 'targeted' || e.selfTarget) continue;
        e.targetRestriction = bounded(e.targetRestriction);
        if (e._abilityTargetRestriction) e._abilityTargetRestriction = bounded(e._abilityTargetRestriction);
        if (refBound) { e.params.powerBoundFromRef = refBound.bound; e.params.refPermId = null; }
      }
      if (refBound) pseudoPerm._refPick = refBound.pick;
    }
    if (refColors) {
      for (const e of newEffects) {
        if (e.type !== EFFECT_TYPE.ADD_ABILITY || !/^protection from each of that \w+'s colors$/i.test(e.params.ability || '')) continue;
        Object.assign(e.params, { colorsFromRef: true, refPermId: null });
        pseudoPerm._refPick = refColors.pick;
      }
    }
    if (refAb) {
      const abEff = newEffects.find(e => e.type === EFFECT_TYPE.GAIN_ACTIVATED_FROM_OTHERS);
      if (abEff) {
        abEff.params.abilitiesFromRef = true;
        abEff.params.refPermId = null;
        pseudoPerm._refPick = refAb.pick;
        // The static wording parses as the card's own ability; here "this creature" is the ability's source.
        if (abEff.selfTarget) {
          abEff.selfTarget = false;
          abEff.affectsSelf = false;
          abEff.targetId = sourcePermId;
          abEff._autoTargetSource = true;
        }
      }
    }
    _pinAbilityEffectsToSource(newEffects, sourcePermId);
    // "Exchange control of this creature and target creature" (Phyrexian Infiltrator, Avarice Totem): "this creature" is the ability's source
    // (CR 113.7). (injectTriggeredExchange does the same for a trigger and on restore.)
    for (const e of newEffects) {
      if (e.type === EFFECT_TYPE.CONTROL && e.params && e.params.exchangeControl && e.params.exchangeMode === 'self_and_target') {
        e.params.exchangeSelfId = sourcePermId;
        e.params.exchangeTargetA = sourcePermId;
      }
    }
    // "…becomes a copy of another target creature you control …. If you do, this card and target creature you control each get +2/+0 and gain
    // haste" (Gogo, Mysterious Mime): the second of the pair is the creature copied; its effects follow the copy picker (_syncCopyFollowers).
    if (_COPY_THEN_PAIR_RE.test(parsedEffectText) &&
        newEffects.some(e => e.type === EFFECT_TYPE.COPY && !e.params.massCopy && !e.params.copiesAbilitySource)) {
      for (const eff of newEffects) {
        if (eff.type === EFFECT_TYPE.COPY || eff.scope !== 'targeted' || eff.selfTarget || eff._sourceHalf || !eff.targetRestriction) continue;
        eff._followsCopyTarget = true;
        eff._autoTargetSource = true;
      }
    }
    // Self-referential triggers ("this creature attacks → it gains X"): pin any unset targeted effects to the source, no dropdown. Not when the
    // effect excludes the source ("another/other target creature you control" — Ashroot Animist): leave those for the dropdown. Nor when the
    // pronoun is a card the ability put onto the battlefield (Hellkite Courser's commander, Arbiter of the Ideal's revealed card).
    // (On a restore the text names "target creature" where "it" was: the save says it was pinned, _selfTriggerPinned.)
    if ((triggerIsSelf && !triggerHasAnother && !_effectTextHadExplicitTarget && !pickForPutCard) || savedFlags.selfTriggerPinned) {
      // (With an X still to be typed or a type to be chosen there is nothing to pin yet: Razorfield Ripper, Proteus Machine.)
      const later = pseudoPerm.hasXValue || Object.keys(pseudoPerm).some(k => /^needsChosen/.test(k) && pseudoPerm[k]);
      if (this._pinToTriggerSource(newEffects, sourcePermId) || later) pseudoPerm._selfTriggerPinned = true;
    }
    // A source Aura/Equipment/Fortification attached to something: redirect effects on "Enchanted/Equipped/Fortified <perm>" (auto-pinned to
    // the source by _pinAbilityEffectsToSource) to the attached permanent. setTarget() stamps effects, not the permanent, so it is looked up
    // from them (incl. the _isEquipTargetEff tracker of equipment with no static targeted effects, like Adventuring Gear).
    const _sourceAttachments = sourcePerm._copied ? sourcePerm._copied.card.subtypes : sourcePerm.printedSubtypes || [];
    const _isAttachmentSource = _sourceAttachments.includes('Aura') || _sourceAttachments.includes('Equipment') || _sourceAttachments.includes('Fortification');
    if (_isAttachmentSource) {
      const _attachedTargetId = this._attachedOfSource(sourcePermId);
      // "When this Aura enters attached to a creature, each other nontoken creature you control becomes a copy of that creature" (Infinite Reflection).
      const _mcAttached = _attachedTargetId && /\benters attached to\b/i.test(fullText || '')
        ? newEffects.find(e => e.type === EFFECT_TYPE.COPY && e.params && e.params.massCopy && !e.params.copySource) : null;
      if (_mcAttached) {
        const copiable = this.copiableCardOf(_attachedTargetId);
        if (copiable) {
          _mcAttached.params.copySource = copiable;
          _mcAttached.params._copyTargetPermId = _attachedTargetId;
        }
      }
      if (_attachedTargetId) this._pinToAttached(newEffects, sourcePermId, parsedEffectText);
      else this._pinAboutAttached(newEffects, sourcePermId, null);
    } else {
      // A bestow creature's "enchanted creature …" (Everflame Eidolon): the creature it is bestowed on, or nobody.
      this._pinAboutAttached(newEffects, sourcePermId, null);
    }
    this._followAttached(newEffects, sourcePermId, parsedEffectText);
    this.effects.push(...newEffects);
    if (newEffects.some(e => e._attachToHost)) pseudoPerm._attachHost = this.getBestowTarget(sourcePermId) || this._attachedOfSource(sourcePermId);
    // A source the ability attaches ("… becomes an Aura enchantment … Attach it to target creature" — a Licid) with no targeted effect of its
    // own (Nurturing Licid's ability is an activated one) gets a holder, as an Equipment gets its tracker. Made now, so a restore has it first.
    if (newEffects.some(e => e._attachMarker === 'attach') && !newEffects.some(e => e._attachMarker === 'attachment')) {
      const src = this.getPermById(sourcePermId);
      const holds = this.effects.some(e => e.sourceId === sourcePermId && e.scope === 'targeted' && !e.selfTarget && !e._isCounterEffect);
      if (src && !holds && !((src.isFaceDown && src._originalSubtypes) || src.printedSubtypes || []).includes('Equipment')) {
        this.effects.push({
          id: sourcePermId + '_attach_holder', layer: '7c', type: EFFECT_TYPE.MODIFY_PT,
          params: { power: 0, toughness: 0 }, scope: 'targeted', selfTarget: false,
          _isAttachHolder: true, targetId: null, sourceId: sourcePermId, sourceName: src.name,
          timestamp: src.timestamp, desc: 'Aura attachment holder',
        });
      }
    }
    this.updateLabels();
    // "Whenever this creature deals combat damage to a player, gain control of all artifacts that player controls" (Hellkite Tyrant): the player
    // it attacks, when it is marked attacking.
    if (_pickDamaged && !this._restoringBoard && !opts.saved && pseudoPerm._targetsOpponentPlayer) {
      const hit = _damagedPlayerOf(sourcePermId, _trigCond);
      if (hit && hit !== pseudoPerm.controller) this.setTargetOpponent(pseudoPerm.id, hit);
    }
    // "The player to your right gains control of this artifact" (Hithlain Rope): there is nothing to choose.
    if (pseudoPerm._playerSeat && !this._restoringBoard && !opts.saved) this.setTargetPlayer(pseudoPerm.id, this.playerBeside(pseudoPerm.controller, pseudoPerm._playerSeat));
    // "The player with the most life gains control of this creature" (Wild Dogs): whom the board names.
    if (pseudoPerm._playerByBoard && !this._restoringBoard && !opts.saved) {
      const named = getPlayerCandidates(pseudoPerm.id, 'player');
      if (named.length === 1) this.setTargetPlayer(pseudoPerm.id, named[0].id);
    }
    // "Sacrifice this creature: The chosen creature gains indestructible" (Dauntless Bodyguard): what was chosen as the card entered.
    if (sourcePerm._chosenRefPermId && !pseudoPerm._refPick && /\bthe chosen (?:creature|permanent)\b/i.test(parsedEffectText)) pseudoPerm._chosenRefPermId = sourcePerm._chosenRefPermId;
    if (metIds.length === 1 && pseudoPerm._refPick) this.setRefPerm(pseudoPerm.id, metIds[0]);   // ("… that creature's power and toughness": Shape Stealer.)
    else if (metIds.length === 1 && newEffects.some(e => e.scope === 'targeted' && !e.targetId && !e.selfTarget)) this.setTarget(pseudoPerm.id, metIds[0]);
    // "This creature phases out", "All permanents you control phase out": done as it resolves.
    if (newEffects.some(e => e._phaseWho) && opts.mode === undefined) this._applyFiredPhase(pseudoPerm.id);
    // "… attacks alone, … attach this Equipment to it" (Ancestral Katana): likewise. (A restore has the attachment and its record saved.)
    if (newEffects.some(e => e._attachGroup || e._attachAll) && !this._restoringBoard && opts.mode === undefined) this._applyFiredAttach(pseudoPerm.id);
    if (opts.mode === undefined) this._chooseOnlyArmy(pseudoPerm.id);
    return pseudoPerm;
  },

  /* A modal trigger that may have several modes ("choose two —", "choose one or more —": _severalModesOf), as one row, as a modal spell has: each mode is
     read as it would be fired alone, and none is on until it is picked (setModalModeSelections). */
  _addSeveralModes({ head, modes }, sourcePermId, abilityIdx, fullText, kind, firedAtStates, savedGuesses, opts) {
    const parts = modes.map((text, mode) => this._addAbilityPseudo(sourcePermId, abilityIdx, text, fullText, kind, firedAtStates, savedGuesses, { ...opts, mode }));
    const row = parts[0], states = firedAtStates || this.getAllFinalStates();
    parts.forEach((part, mode) => {
      for (const e of this.effects) if (e.sourceId === part.id) Object.assign(e, { sourceId: row.id, timestamp: row.timestamp, modalModeIndex: mode, disabled: true });
      // (What a mode's reading noted on its row, a player to pick or an X, is the one row's.)
      if (mode) for (const [k, v] of Object.entries(part)) if (row[k] === undefined || row[k] === null || row[k] === false) row[k] = v;
    });
    this.permanents = this.permanents.filter(p => p === row || !parts.includes(p));
    const joined = (textOf) => [head, ...parts.map(p => '\u2022 ' + textOf(p).replace(/\n/g, ' '))].join('\n');
    if (row.originalOracleText) {
      const text = joined(p => p === row ? p._plain || p.originalOracleText : p.originalOracleText || p.oracleText);
      row.originalCard = { ...row.originalCard, oracle_text: text };
      row.oracleText = joined(p => p.oracleText);
      row.originalOracleText = text;
    } else row.oracleText = joined(p => p.oracleText);
    row.isModalSpell = true;
    if (/\bgraveyards?\b/i.test(head) && !row._firedAtGraveyards) row._firedAtGraveyards = _snapshotGraveyards();
    if (parts.some(p => p._guessedTargetSubjects)) row._guessedTargetSubjects = [...new Set(parts.flatMap(p => p._guessedTargetSubjects || []))];
    const printed = (fullText || '').split('\n').filter(l => /^\s*\u2022/.test(l)).map(l => l.replace(/^\s*\u2022\s*/, ''));
    row.modalModeTexts = printed.length === modes.length ? printed : modes;
    // "If you have no cards in hand, choose one or more instead": what the board shows of it, as a trigger's own "if" is read.
    const rule = _setModalRule(row, head, (words) => {
      const now = triggerIf(sourcePermId, `When this creature enters, if ${words}, draw a card.`, states);
      return now && now.holds !== null ? () => (triggerIf(sourcePermId, `When this creature enters, if ${words}, draw a card.`, this._statesAtResolution(row)) || {}).holds : null;
    });
    row.modalMaxActive = typeof rule.max === 'number' ? rule.max : Infinity;
    row.modalRepeatable = rule.repeat;
    this._invalidate();
    this.updateLabels();
    return row;
  },

  /* How many modes may be picked now: { min, max, words, repeat, budget, costs, note }. The amount and the condition of a header ("choose up to X, where X is the
     number of Lesson cards in your graveyard", "If you control a commander as you cast this spell, …") are read as the spell was cast or the ability fired, a
     question of its row as it is answered. */
  modalLimit(permId) {
    const perm = this.getPermById(permId), rule = perm && perm.modalRule;
    if (!rule) return { min: 0, max: 1, words: 'one', costs: [] };
    const limit = { ...rule, costs: rule.costs || [] }, other = rule.instead, count = (perm.modalModeTexts || []).length;
    if (other && (other.slot ? !!perm['additionalCostPaid' + (other.slot > 1 ? other.slot : '')] : this._modalInsteadHolds(perm))) {
      Object.assign(limit, { max: other.max, min: other.may ? 1 : other.min });
      limit.words = !other.may ? other.words : other.max === 2 ? (count === 2 ? 'one or both' : 'one or two') : other.words;
    }
    if (typeof limit.max === 'string') {
      const typed = perm.hasXValue && perm.xValue != null ? Number(perm.xValue) : null;
      const states = this._statesAtResolution(perm), srcId = perm.abilitySourceId || permId;
      const n = limit.max === 'x' ? typed : limit.max === 'that many' ? null
        : _computeForEachCount(limit.max.replace(/^the number of\s+/i, ''), states, states.get(srcId), { sourceId: permId, isSpellEffect: true, _firedAtStates: states, params: { isGraveyardCount: /\bgraveyards?\b/i.test(limit.max) } });
      limit.max = Number.isFinite(n) ? n : Infinity;
      if (limit.max !== Infinity) limit.words = limit.words.replace(/\bX\b/, limit.max);
    }
    if (!limit.repeat) limit.max = Math.min(limit.max, count);
    return limit;
  },
  /* The board as a spell was cast or an ability fired. */
  _statesAtResolution(perm) { return perm._firedAtStates || perm._castStates || this.getAllFinalStates(); },
  _modalInsteadHolds(perm) {
    const cond = perm._modalInstead;
    if (!cond) return false;
    const who = perm.controller || perm.owner, states = this._statesAtResolution(perm);
    const own = { types: [], subtypes: [], abilities: [], ...(states.get(perm.id) || {}), controller: who };
    return !!_asItResolved({ sourceId: perm.id, isSpellEffect: true }, () => cond(own, _permanentStates(states), { sourceId: perm.id }));
  },
  /* The modes picked of a spell or ability, those with no effect here included (_unparseableActive, _unparseableCounts): { mode: times }. */
  modesPicked(permId) {
    const perm = this.getPermById(permId), on = {};
    if (!perm) return on;
    if (perm.modalRepeatable && perm.modalModeCounts) Object.assign(on, perm.modalModeCounts);
    else for (const e of this.effects) if (e.sourceId === permId && e.modalModeIndex !== undefined && !e.disabled) on[e.modalModeIndex] = 1;
    for (const [m, n] of Object.entries(perm._unparseableCounts || {})) if (n) on[m] = n;
    for (const m of perm._unparseableActive || []) on[m] = 1;
    for (const m of Object.keys(on)) if (!on[m]) delete on[m];
    return on;
  },
  /* The modes that fit in the limit, of those picked, in order (a new X, "not kicked"). With `start`, the ones a spell just cast has on until others are
     picked: the first it may have, and all it must when its "instead" leaves no choice ("If this spell was cast using teamwork, choose both instead"). */
  fitModes(permId, start) {
    const perm = this.getPermById(permId);
    if (!perm || !perm.modalRule || perm.isD20Spell) return;
    const limit = this.modalLimit(permId), most = limit.budget || limit.max, was = start ? null : this.modesPicked(permId), now = {};
    let left = most;
    const cost = (m) => limit.budget ? limit.costs[m] || 1 : 1;
    (perm.modalModeTexts || []).forEach((_, m) => {
      for (let n = was ? was[m] || 0 : 1; n > 0 && cost(m) <= left; n--) { now[m] = (now[m] || 0) + 1; left -= cost(m); }
    });
    if (was && JSON.stringify(was) === JSON.stringify(now)) return;
    if (perm.modalRepeatable) this.setModalModeCounts(permId, now);
    else this.setModalModeSelections(permId, new Set(Object.keys(now).map(Number)));
  },
  /* What the picked modes take of the limit: one each, or their {P}. */
  modesTaken(picked, limit) { return Object.entries(picked).reduce((s, [m, n]) => s + n * (limit.budget ? limit.costs[m] || 1 : 1), 0); },

  /* What an Aura, Equipment or Fortification is attached to, as its fired abilities read it: the target of its own targeted effects
     (the _isEquipTargetEff tracker included: Adventuring Gear), or null. */
  _attachedOfSource(sourcePermId) {
    return this.effects.find(e =>
      e.sourceId === sourcePermId && e.scope === 'targeted' && e.targetId && e.targetId !== sourcePermId && !e.selfTarget && !e._isCounterEffect && !_chaptersOfEffect(e)
    )?.targetId || null;
  },

  /* A fired ability of an attached source: its effects about "Enchanted / Equipped / Fortified <perm>", which _pinAbilityEffectsToSource
     pinned to the source, go to what it is attached to. Also after a re-parse (an X typed in: Pact Weapon). */
  _pinToAttached(effects, sourcePermId, text) {
    const attachedId = this._attachedOfSource(sourcePermId);
    this._pinAboutAttached(effects, sourcePermId, attachedId);
    if (!attachedId || !/\b(?:enchanted|equipped|fortified)\s+\w+/i.test(text || '')) return;
    for (const eff of effects) if (eff._autoTargetSource && !eff._sourceHalf && eff.targetId === sourcePermId) eff.targetId = attachedId;
  },

  /* An effect whose own subject is "Enchanted / Equipped / Fortified <perm>" (its desc, as the parser wrote it), pinned to the source by
     _pinAbilityEffectsToSource, goes to what the source is attached to (or bestowed on), and reaches nobody while it is attached to
     nothing: "{R}: This creature gets +1/+0 … If it's an Aura, enchanted creature gets +1/+0 … instead." (Everflame Eidolon) once gave
     the unbestowed card both, and the bestowed one the "this creature" half on the enchanted creature too. attachedId: what an
     Aura, Equipment or Fortification source is attached to, as the caller found it (a bestow creature's target is looked up here). */
  _pinAboutAttached(effects, sourcePermId, attachedId) {
    // (What the Aura or Equipment itself gains stays on it: Earthbind, Vorpal Sword.)
    for (const e of effects) if (e._autoTargetSource && e.targetId === sourcePermId && /\bthis (?:aura|equipment) (?:have|has|gains?)\b/i.test(e.desc || '')) e._sourceHalf = true;
    const about = (e) => e._autoTargetSource && e.targetId === sourcePermId && /^(?:enchanted|equipped|fortified)\s+\w+/i.test(e.desc || '');
    if (!effects.some(about)) return;
    const on = this.getBestowTarget(sourcePermId) || attachedId || null;
    for (const e of effects) if (about(e)) e.targetId = on;
  },

  /* 'This Aura gains "Enchanted creature loses flying."' (Earthbind): from then on a static ability of the Aura's own (CR 113.3d), so it reaches
     whatever the Aura is on at the time, with the later of the two timestamps (613.7a, _placeGranted). */
  _followAttached(effects, sourcePermId, text) {
    // (One that becomes an Aura by the ability has a holder of its own: Old-Growth Troll.)
    if (!/\bthis (?:aura|equipment|card) gains? "(?:enchanted|equipped|fortified) /i.test(text || '') || /\bbecomes? an? (?:\w+ )*aura\b/i.test(text)) return;
    const gives = effects.find(e => e.type === EFFECT_TYPE.ADD_ABILITY && e.targetId === sourcePermId && /^(?:enchanted|equipped|fortified) /i.test((e.params || {}).ability || ''));
    for (const e of gives ? effects : []) {
      if (e.scope !== 'targeted' || e.selfTarget || e._sourceHalf || e === gives || e.targetId === sourcePermId) continue;
      Object.defineProperty(e, 'targetId', { enumerable: true, configurable: true, get: () => this._attachedOfSource(sourcePermId), set() { /* Always what it is on. */ } });
      Object.assign(e, { _grantedBy: gives, isSpellEffect: false, _firedAtStates: null, _abilityTargetRestriction: null });
    }
  },

  addTriggeredAbility(sourcePermId, abilityIdx, effectText, fullText, firedAtStates, savedGuesses) {
    // "For each opponent, tap up to one untapped creature you control. When you do, gain control of target creature that player controls …"
    // (Nihiloor): one ability for each opponent (with none on the board, one that can target nothing). Returns the first.
    const eachText = _forEachOpponentReflexiveText(effectText);
    if (eachText) {
      const src = this.getPermById(sourcePermId);
      const ctrl = src ? (src.controller || src.owner || 'player_0') : this.activePlayerId;
      const opponents = this.players.filter(pl => pl.id !== ctrl);
      if (!opponents.length) return this._addAbilityPseudo(sourcePermId, abilityIdx, eachText, fullText, 'trigger', firedAtStates, savedGuesses);
      let first = null;
      for (const pl of opponents) {
        const pseudo = this._addAbilityPseudo(sourcePermId, abilityIdx, eachText, fullText, 'trigger', firedAtStates, savedGuesses, { forPlayerId: pl.id });
        first = first || pseudo;
      }
      return first;
    }
    // "Each player gains control of a nonland permanent of your choice controlled by the player to their right" (Inniaz, the Gale Force): one
    // ability for each player, the permanent among those of the player before them in turn order.
    const n = this.players.length;
    const passed = n > 1 && String(effectText || '').match(/^each player gains control of (an? [\w ]+?) of your choice controlled by the player to their right\b/i);
    if (passed) {
      return this.players.map((pl, i) => {
        const pseudo = this._addAbilityPseudo(sourcePermId, abilityIdx, `Target player gains control of ${passed[1]}.`, fullText, 'trigger', firedAtStates, savedGuesses, { forPlayerId: this.players[(i + n - 1) % n].id });
        if (pseudo) this.setTargetPlayer(pseudo.id, pl.id);
        return pseudo;
      })[0];
    }
    const pseudo = this._addAbilityPseudo(sourcePermId, abilityIdx, effectText, fullText, 'trigger', firedAtStates, savedGuesses);
    // (Not on a restore, which replays the pseudo-permanent alone: the card is already back.)
    if (pseudo) this._returnGraveyardEnchanted(sourcePermId, effectText);
    return pseudo;
  },

  /* 'tap' for an activated ability whose cost has {T}, 'untap' for {Q}, else null. Only the
     cost before the first colon is read, so a quoted "{T}: …" in the effect is not one. */
  _tapCostOf(fullText) {
    const line = _stripAbilityWord(String(fullText || '').split('\n')[0].trim());
    const i = line.indexOf(':');
    if (i < 0) return null;
    const cost = line.slice(0, i);
    if (cost.includes('"')) return null;
    if (/\{T\}/i.test(cost)) return 'tap';
    if (/\{Q\}/i.test(cost)) return 'untap';
    return null;
  },
  /* Pay a {T} / {Q} cost on the source, kept as pseudo._costTap so removing the ability puts the source back. Not while a board is
     rebuilt: the saved board already has the source as it was. */
  _payTapCost(pseudo, src, fullText) {
    if (this._restoringBoard || this._noTapCosts || !src || !_isPermanent(src)) return;
    const dir = this._tapCostOf(fullText);
    if (!dir || (dir === 'tap') === !!src.tapped) return;
    // A {Q} cost can't be paid by a permanent that can't become untapped (CR 614.17b): the ability is still fired, to show what it does,
    // but the source stays tapped and the ability's row says so (Conor, 2026-12-22).
    const stop = dir === 'untap' ? this.untapStop(src.id) : null;
    this._invalidate();   // (the board was read with the ability half built)
    if (stop) { pseudo._costUnpaid = { name: src.name, by: stop.by }; return; }
    this._flipTapped(src);
    pseudo._costTap = { id: src.id, dir };
  },
  _undoTapCost(pseudo) {
    const made = pseudo && pseudo._costTap;
    if (!made) return;
    pseudo._costTap = null;
    const src = this.getPermById(made.id);
    // (Taking a payment back is no untapping: "can't become untapped" does not stop it.)
    if (src && (made.dir === 'tap') === !!src.tapped) this._flipTapped(src);
  },

  /* `by`: the player who activates it, when that need not be the permanent's controller (getActivators). */
  addActivatedAbility(sourcePermId, abilityIdx, effectText, fullText, firedAtStates, savedGuesses, by) {
    const who = getActivators(sourcePermId, fullText, firedAtStates);
    const controller = who ? (who.players.find(pl => pl.id === by) || who.players[0]).id : undefined;
    return this._addAbilityPseudo(sourcePermId, abilityIdx, effectText, fullText, 'activated', firedAtStates, savedGuesses, controller ? { controller } : {});
  },

  /* ── Shared pseudo-perm decorations: crew / saddle / equip pseudo-perms built as the live UI does, so board restore reuses the code path. ── */

  /* Crew (CR 702.122) / Saddle (CR 702.166): mark the permanent with the trait and add the ability's pseudo-perm. */
  _applyCrewLike(permId, abilityIdx, fullText, trait, suffix) {
    const perm = this.getPermById(permId);
    if (!perm) return null;
    if (!perm.traits) perm.traits = [];
    if (!perm.traits.includes(trait)) perm.traits.push(trait);
    const pseudo = this.addActivatedAbility(permId, abilityIdx, '', fullText);
    if (!pseudo) return null;
    pseudo.name = (perm.label ? `${perm.name} ${perm.label}` : perm.name) + ` (${suffix})`;
    return pseudo;
  },

  /* Crew: the vehicle is Crewed and gets an artifact-creature ADD_TYPE. */
  applyCrew(permId, abilityIdx, fullText) {
    const pseudo = this._applyCrewLike(permId, abilityIdx, fullText, 'Crewed', 'crewed');
    if (!pseudo) return null;
    pseudo._isCrewEffect = true;
    // Sourced from the pseudo-perm (not the vehicle) so it survives anything that strips the vehicle's abilities. Manual pseudo-perms are
    // not in allStates, so isSourceViable returns true unconditionally for this effect.
    this.effects.push({
      id: `${pseudo.id}_add_creature`,
      sourceId: pseudo.id,
      sourceName: pseudo.name,
      type: EFFECT_TYPE.ADD_TYPE,
      layer: '4',
      params: { types: ['Artifact', 'Creature'] },
      scope: 'targeted',
      selfTarget: false,
      targetId: permId,
      timestamp: pseudo.timestamp,
      ownerId: pseudo.owner || pseudo.controller || 'player_0',
      desc: 'Crew: This Vehicle becomes an artifact creature until end of turn.',
      _isCrewEffect: true,
      _autoTargetSource: true,
      isSpellEffect: true,
    });
    this._invalidate();   // (the board was read as the row was added, before this effect was there)
    return pseudo;
  },

  /* Saddle: the mount is Saddled (no layer effect of its own). */
  applySaddle(permId, abilityIdx, fullText) {
    const pseudo = this._applyCrewLike(permId, abilityIdx, fullText, 'Saddled', 'saddled');
    if (pseudo) pseudo._isSaddleEffect = true;
    return pseudo;
  },
  /* Takes an Aura, Equipment or Fortification off what it is attached to, with the row of its Equip ability (which would attach it again as a
     saved board is opened). */
  unattach(permId) {
    for (const e of this.effects) {
      if (e.sourceId !== permId || e.scope !== 'targeted' || e.selfTarget) continue;
      e.targetId = null;
      if (Array.isArray(e.targetIds)) e.targetIds = [];
    }
    // (The tracker of what was an attachment only as a copy has nothing more to say.)
    const perm = this.getPermById(permId), subtypes = perm ? [...(perm.printedSubtypes || []), ...((perm._copied && perm._copied.card.subtypes) || [])] : [];
    if (!subtypes.some(s => ATTACHING_SUBTYPES.includes(s))) this.effects = this.effects.filter(e => e.sourceId !== permId || !e._isEquipTargetEff);
    this.bestowTargets.delete(permId);
    const pseudo = this.permanents.find(p => p._isEquipEffect && p._equipSourceId === permId);
    if (pseudo) this.removePermanent(pseudo.id);
    this._invalidate();
  },


  /* Equip / Reconfigure / Fortify attachment: point the equipment's own effects at the target, maintain the synthetic Equipped-trait
     tracker, and build/update the equip pseudo-perm shown in the timeline. Mirrors applyEquipModal(). */
  applyEquipAttachment(permId, abilityIdx, targetId) {
    const perm = this.getPermById(permId);
    if (!perm || !targetId) return null;
    this.setTarget(permId, targetId);
    if (abilityIdx == null) return null;
    this._ensureEquipTracker(permId).targetId = targetId;
    const displayName = (p) => p.label ? p.name + ' ' + p.label : p.name;
    const targetPerm = this.getPermById(targetId);
    const equipName = displayName(perm) + ' (equipping ' + (targetPerm ? displayName(targetPerm) : targetId) + ')';
    let pseudo = this.permanents.find(p => p._isEquipEffect && p._equipSourceId === permId);
    if (pseudo) {
      pseudo.name = equipName;
      if (pseudo._equipTargetId !== targetId) pseudo.timestamp = this.nextTimestamp++;   // (Activated again.)
      pseudo._equipTargetId = targetId;
    } else {
      const fState = this.getAllFinalStates().get(permId);
      const activated = this.extractActivatedAbilities(fState ? (fState.abilities || []) : []);
      const abilityEntry = activated.find(ac => ac.index === abilityIdx);
      const fullText = abilityEntry ? abilityEntry.fullText : '';
      pseudo = this.addActivatedAbility(permId, abilityIdx, '', fullText);
      if (pseudo) {
        pseudo.name = equipName;
        pseudo._isEquipEffect = true;
        pseudo._equipSourceId = permId;
        pseudo._equipTargetId = targetId;
      }
    }
    return pseudo;
  },

  /* The synthetic tracking effect of an Equipment: drives its 'Equipped' trait (also with no targeted effect of its own). */
  _ensureEquipTracker(permId) {
    let synthEff = this.effects.find(e => e.sourceId === permId && e._isEquipTargetEff);
    if (!synthEff) {
      const perm = this.getPermById(permId);
      synthEff = {
        id: permId + '_equip_synth',
        layer: '7c', type: EFFECT_TYPE.MODIFY_PT,
        params: { power: 0, toughness: 0 },
        scope: 'targeted', selfTarget: false,
        requiresCreatureTarget: true,
        _isEquipTargetEff: true,
        targetId: null,
        sourceId: permId, sourceName: perm ? perm.name : '',
        timestamp: perm ? perm.timestamp : 0,
        desc: 'Equipment attachment tracker',
      };
      this.effects.push(synthEff);
    }
    return synthEff;
  },

  /* Exchange triggered abilities (Exchange of Words text-swap, Gilded Drake-style control-swap). parseCardEffects does not always emit these
     for the pronoun phrasings, so the trigger handler injects them onto the pseudo-perm and restore re-injects identically. */
  injectTriggeredExchange(pseudo, sourcePermId, effectText) {
    if (!pseudo || !effectText) return;
    if (/exchange the text boxes/i.test(effectText)) {
      pseudo._exchangeSourcePermId = sourcePermId;
      const hasExch = this.effects.some(e => e.sourceId === pseudo.id &&
        e.type === EFFECT_TYPE.TEXT_CHANGE && e.params && e.params.changeType === 'exchange_text');
      if (!hasExch) {
        this.effects.push({
          id: pseudo.id + '_exchange',
          sourceId: pseudo.id,
          sourceName: pseudo.name,
          type: EFFECT_TYPE.TEXT_CHANGE,
          layer: '3',
          params: { changeType: 'exchange_text', exchangeTargetA: null, exchangeTargetB: null },
          scope: 'targeted',
          timestamp: pseudo.timestamp,
          _exchangeSourcePermId: sourcePermId,
          // "For as long as this enchantment remains on the battlefield" (cards-durations.js).
          asLongAsCondition: Object.assign(() => !(pseudo._durations || []).some(d => !d.on), { _lasts: true }),
        });
      }
    }
    if (/\bexchange control of\b/i.test(effectText)) {
      const hasExchCtrl = this.effects.some(e =>
        e.sourceId === pseudo.id && e.type === EFFECT_TYPE.CONTROL && e.params.exchangeControl);
      const isSelfExch = /\bthis\s+(?:creature|artifact|enchantment|permanent|card)\s+and\b/i.test(effectText);
      if (!hasExchCtrl) {
        this.effects.push({
          id: pseudo.id + '_exchctrl',
          sourceId: pseudo.id,
          sourceName: pseudo.name,
          type: EFFECT_TYPE.CONTROL,
          layer: '2',
          params: {
            exchangeControl: true,
            exchangeMode: isSelfExch ? 'self_and_target' : 'two_targets',
            exchangeTargetA: isSelfExch ? sourcePermId : null,
            exchangeTargetB: null,
            snapshotControllerA: null,
            snapshotControllerB: null,
            exchangeSelfId: isSelfExch ? sourcePermId : null,
            shareTypeRequired: /\bshare[s]?\s+a\s+(?:permanent|card)\s+type\b/i.test(effectText),
            differentPlayersRequired: false,
            ...(!isSelfExch && _exchangeControlSlotRules(effectText) ? { exchangeSlotRules: _exchangeControlSlotRules(effectText) } : {}),
            exchangeTargeted: _exchangeControlTargeted(effectText),
          },
          scope: 'targeted',
          timestamp: pseudo.timestamp,
          opponentControlRequired: /\bopponent(?:'?s?)?\s+controls?\b/i.test(effectText) || /\byou\s+neither\s+own\s+nor\s+control\b/i.test(effectText),
          neitherOwnNorControl: /\byou\s+neither\s+own\s+nor\s+control\b/i.test(effectText),
        });
      } else if (isSelfExch) {
        this.effects.forEach(e => {
          if (e.sourceId === pseudo.id && e.type === EFFECT_TYPE.CONTROL && e.params.exchangeControl
              && e.params.exchangeMode === 'self_and_target') {
            e.params.exchangeSelfId = sourcePermId;
            e.params.exchangeTargetA = sourcePermId;
          }
        });
      }
    }
    this._invalidate();
  },

  /* "Becomes a land named X" transform triggers (Princess Yue: returns as a land named Moon that gains "{T}: Add {C}."). The imperative parts
     (lose all targeting, take a new timestamp) are no continuous effects and the rest belongs to the trigger's resolution, so the trigger
     handler injects them onto the pseudo-perm, as injectTriggeredExchange does. No-op unless the text matches.
     opts.imperative (default true): false on board restore, which re-injects only the layered effects (the saved board has the rest). */
  _comesUnder(perm, playerId) {
    perm.controller = playerId;
    perm._enteredUnderControlOf = playerId !== perm.owner ? playerId : null;
    this._invalidate();
  },
  injectTriggeredBecomesLand(pseudo, sourcePermId, effectText, opts) {
    if (!pseudo || !effectText) return;
    // "She's / it's / this card is a land named NAME"
    const landNameMatch = effectText.match(
      /\b(?:she|he|they|it|this card)\s*(?:'s|'re| is| are)?\s+a\s+land\s+named\s+([A-Z][\w'’-]*)/i);
    // ("Return it to the battlefield …. It's an enchantment", Enduring Innocence: the parser reads what it is; here it only becomes a new object.)
    const returnsAs = /\breturn (?:it|them|this card) to the battlefield\b(?![^.]*\bface down\b)[^.]*\. (?:It's|They're) /.test(effectText);
    if (!landNameMatch && !returnsAs) return;
    const imperative = !opts || opts.imperative !== false;
    // Optional granted ability inside quotes, e.g. gains "{T}: Add {C}."
    const grantMatch = effectText.match(/\bgains?\s+"([^"]+)"/i);
    const grantedAbility = grantMatch ? grantMatch[1].replace(/\s*\.\s*$/, '') : null;

    if (imperative) {
      // Deselect from all targets: the permanent returns as a new object, so effects that targeted it, and targets it had chosen, are cleared.
      for (const e of this.effects) {
        if (e.sourceId === pseudo.id) continue; // leave the freshly-injected effects below
        if (e.targetId === sourcePermId) e.targetId = null;
        if (e.sourceId === sourcePermId && e.targetId) e.targetId = null;
      }
      const sourcePerm = this.getPermById(sourcePermId);
      if (sourcePerm) {
        const newTs = this.nextTimestamp++;
        this.effects.forEach(e => { if (e.sourceId === sourcePermId) e.timestamp = newTs; });
        sourcePerm.timestamp = newTs;
        sourcePerm._arrived = null;
        // Under the control of whoever controls the ability, a thief too, unless it says "its owner's" (CR 110.2a).
        const to = /\bunder (?:its|their|his|her) owner's control\b/i.test(effectText) ? sourcePerm.owner : pseudo.controller || pseudo.owner;
        // (`controller` is a thief's while its Aura is on the card: whose it is without one is what counts.)
        const was = sourcePerm._enteredUnderControlOf || sourcePerm.owner;
        if (to && to !== was) pseudo._returnedUnder = { id: sourcePermId, from: was };
        if (to) this._comesUnder(sourcePerm, to);
      }
    }
    if (!landNameMatch) return;
    pseudo._isBecomesLandTransform = true;
    const newName = landNameMatch[1];

    const baseEff = (extra) => Object.assign({
      sourceId: pseudo.id,
      sourceName: pseudo.name,
      scope: 'targeted',
      selfTarget: false,
      targetId: sourcePermId,
      timestamp: pseudo.timestamp,
      ownerId: pseudo.owner || pseudo.controller || 'player_0',
      _autoTargetSource: true,
      isSpellEffect: true,
      _isBecomesLandTransform: true,
    }, extra);
    const addOnce = (eff) => {
      if (!this.effects.some(e => e.sourceId === pseudo.id && e.type === eff.type)) this.effects.push(baseEff(eff));
    };

    addOnce({
      id: pseudo.id + '_setname',
      type: EFFECT_TYPE.SET_NAME, layer: '3',
      params: { name: newName },
      desc: `This permanent's name becomes ${newName}.`,
    });
    // Layer 4 — becomes a land (no longer a creature; supertypes like Legendary kept).
    addOnce({
      id: pseudo.id + '_setland',
      type: EFFECT_TYPE.SET_TYPE, layer: '4',
      params: { types: ['Land'] },
      desc: 'This permanent becomes a land (it\'s no longer a creature).',
    });
    if (grantedAbility) {
      addOnce({
        id: pseudo.id + '_addability',
        type: EFFECT_TYPE.ADD_ABILITY, layer: '6',
        params: { ability: grantedAbility },
        desc: `This permanent gains "${grantedAbility}."`,
      });
    }
    this.updateLabels();
  },

  /* Fire an eminence triggered/activated ability from a commander in the command zone. Unlike _addAbilityPseudo, this works from the
     commander card data directly since the commander has no permanent on the battlefield. */
  addCommandZoneAbility(commanderIdx, abilityIdx, effectText, fullText, kind, firedAtStates, savedGuesses) {
    const commander = this.commanders[commanderIdx];
    if (!commander) return null;
    const face = _resolveCardFace(commander.card, 0);
    const sourceId = 'cmdzone_' + commanderIdx;
    this._countAbilityUse(kind, sourceId, abilityIdx);
    const ts = this.nextTimestamp++;
    const prefix = kind === 'trigger' ? 'trig' : 'act';
    const label = kind === 'trigger' ? 'trigger' : 'activated';
    const colors = face.colors || commander.card.colors || [];
    const pseudoPerm = {
      id: prefix + '_' + sourceId + '_' + abilityIdx + '_' + ts,
      name: commander.name + ' (' + label + ', command zone)',
      timestamp: ts,
      owner: this.activePlayerId,
      controller: this.activePlayerId,
      printedTypes: [], printedSupertypes: [], printedSubtypes: [],
      printedPower: null, printedToughness: null,
      printedAbilities: [], printedColors: colors,
      manaValue: 0, manaCost: '', oracleText: effectText,
      imageUri: commander.imageUri, isManualEffect: true,
      [kind === 'trigger' ? 'isTriggeredAbility' : 'isActivatedAbility']: true,
      abilitySourceId: sourceId, abilityIndex: abilityIdx,
      abilityFullText: fullText, isToken: false,
      scryfallData: commander.card, counters: {},
    };
    if (firedAtStates) pseudoPerm._firedAtStates = firedAtStates;
    pseudoPerm._firedAtSnapshot = this._buildFiredAtSnapshot(firedAtStates);
    if (/\bgraveyards?\b/i.test(effectText)) pseudoPerm._firedAtGraveyards = _snapshotGraveyards();
    pseudoPerm._firedAtPlayers = _snapshotPlayers();
    this.permanents.push(pseudoPerm);
    // "it" subject pronouns become "target creature": a UI convenience, the ability does not target (so it bypasses shroud/hexproof).
    let parsedCmdEffectText = effectText;
    let didCmdItConversion = false;
    if (/\bit\b/i.test(parsedCmdEffectText)) {
      const before = parsedCmdEffectText;
      parsedCmdEffectText = parsedCmdEffectText.replace(/\bit\s+(get[s]?|gain[s]?|ha[s]|have|is|becomes?|loses?)\b/gi, 'target creature $1');
      // (Not in a quoted ability, whose "its" is its own: The Pride of Hull Clade.)
      parsedCmdEffectText = parsedCmdEffectText.replace(/"[^"]*"|\bits\s+(power|toughness)\b/gi, (m, stat) => stat ? `that creature's ${stat}` : m);
      if (parsedCmdEffectText !== before) didCmdItConversion = true;
    }
    if (didCmdItConversion) pseudoPerm._nonTargetingSelection = true;
    // "target creature" written for a pronoun is a guess (see _addAbilityPseudo).
    pseudoPerm._guessedTargetSubjects = savedGuesses === null ? null
      : [...new Set([...(savedGuesses || []), ...(didCmdItConversion ? ['creature'] : [])])];
    const fakeCard = { name: commander.name, oracle_text: parsedCmdEffectText, type_line: 'Instant', colors, cmc: 0 };
    const newEffects = parseCardEffects({ ...pseudoPerm, printedTypes: ['Instant'] }, fakeCard);
    const restrictionOf = this._restrictionOf(newEffects, firedAtStates);
    for (const eff of newEffects) {
      eff.isSpellEffect = true;
      eff.sourceId = pseudoPerm.id;
      eff.sourceName = pseudoPerm.name;
      eff.timestamp = ts;
      if (didCmdItConversion) eff._nonTargetingSelection = true;
      if (firedAtStates) eff._firedAtStates = firedAtStates;
      const ownRestriction = restrictionOf(eff);
      if (ownRestriction) eff._abilityTargetRestriction = ownRestriction;
    }
    this.effects.push(...newEffects);
    this.updateLabels();
    // "This creature phases out", "All permanents you control phase out": done as it resolves.
    if (newEffects.some(e => e._phaseWho)) this._applyFiredPhase(pseudoPerm.id);
    return pseudoPerm;
  },

  get commanders() { return this.getActivePlayer().commanders; },
  set commanders(val) { this.getActivePlayer().commanders = val; },

  get emblems() { return this.getActivePlayer().emblems || (this.getActivePlayer().emblems = []); },
  set emblems(val) { this.getActivePlayer().emblems = val; },

  // Mutate tracking: array of stacks. Each stack is an ordered array of permIds [top, ..., bottom].
  // The top card's name/types/P&T are authoritative; all cards in the stack share abilities.
  mutateStacks: [],

  /* Find which stack a permId is in. Returns { stackIdx, posIdx } or null. */
  _findInStack(permId) {
    for (let i = 0; i < this.mutateStacks.length; i++) {
      const pos = this.mutateStacks[i].indexOf(permId);
      if (pos !== -1) return { stackIdx: i, posIdx: pos };
    }
    return null;
  },

  /* Get the stack array for a permId, or null. */
  getStack(permId) {
    const loc = this._findInStack(permId);
    return loc ? this.mutateStacks[loc.stackIdx] : null;
  },

  /* Mutate mutaterId onto targetId. position 'top': mutaterId goes above targetId; 'under': below it (still in the same stack).
     targetId may itself be part of an existing stack, which is merged into. mutaterId is removed from any existing stack first. */
  applyMutate(mutaterId, targetId, position) {
    this._invalidate();
    this._removeFromStack(mutaterId);
    const targetLoc = this._findInStack(targetId), wasTop = targetLoc ? this.mutateStacks[targetLoc.stackIdx][0] : targetId;
    if (targetLoc) {
      const stack = this.mutateStacks[targetLoc.stackIdx];
      if (position === 'top') stack.unshift(mutaterId);
      else stack.push(mutaterId);
    } else {
      this.mutateStacks.push(position === 'top' ? [mutaterId, targetId] : [targetId, mutaterId]);
    }
    if (position === 'top') this._passOn(wasTop, mutaterId);
    // Redirect external targeted effects (aura/equipment/etc.) pointing at a non-top member to the top card, so the target dropdown stays
    // valid and Enchanted/Equipped is kept on the top card. TEXT_CHANGE effects are excluded: per CR they keep targeting the original
    // permanent (the engine applies them to the whole stack via oracleText).
    this._redirectEffectsToStackTop();
  },

  /* After any mutate stack change, update targeted effects so non-top members' targets
     are redirected to the top card. TEXT_CHANGE effects are left unchanged. */
  _redirectEffectsToStackTop() {
    for (const stack of this.mutateStacks) {
      if (stack.length < 2) continue;
      const topId = stack[0];
      for (let i = 1; i < stack.length; i++) {
        const nonTopId = stack[i];
        for (const e of this.effects) {
          if (e.scope === 'targeted' && !e.selfTarget && e.targetId === nonTopId && e.type !== EFFECT_TYPE.TEXT_CHANGE) e.targetId = topId;
        }
      }
    }
  },

  /* The site knows a merged permanent by its top card, and it is the same permanent with another card on top (CR 731.2c), or with the top one
     taken off: what is attached to it, was chosen of it or happened to it goes from the one card to the other. */
  _passOn(fromId, toId) {
    const from = this.getPermById(fromId), to = this.getPermById(toId);
    if (!from || !to || this._restoringBoard) return;
    const leaves = this.getStack(fromId) && this.getStack(fromId)[0] === fromId;
    const other = (id) => id === fromId ? toId : id;
    for (const e of this.effects) {
      if (e.scope === 'targeted' && !e.selfTarget && (leaves || e.type !== EFFECT_TYPE.TEXT_CHANGE)) e.targetId = other(e.targetId);
      if (e.targetIds) e.targetIds = e.targetIds.map(other);
      for (const k of ['exchangeTargetA', 'exchangeTargetB', 'exchangeTargetId', 'refPermId']) if (e.params && e.params[k]) e.params[k] = other(e.params[k]);
    }
    for (const [id, on] of this.bestowTargets) this.bestowTargets.set(id, other(on));
    for (const p of this.permanents) for (const k of ['pairedWith', 'blockingId', 'phasedOutWith', '_equipTargetId', '_attachHost', '_chosenRefPermId']) if (p[k]) p[k] = other(p[k]);
    // Its status and what it became: tapped, attacking, renowned, a Ring-bearer, paired.
    for (const k of ['tapped', 'attackingPlayerId', 'blockingId', 'ringBearerOf', 'pairedWith', 'turnMarks']) {
      if (from[k] === undefined) delete to[k]; else to[k] = from[k];
      delete from[k];
    }
    to.traits = from.traits || [];
    from.traits = [];
    // It was there when a spell or ability that affects a group resolved (CR 611.2c), if it was then under the other card.
    if (!leaves) to._arrived = _cameAt(from);
    else if (from._arrived != null) from._arrived = null;
    const boards = this.permanents.flatMap(p => [p._firedAtStates, p._castStates, ...(p._chapters || []).map(r => r.states)]);
    for (const e of this.effects) boards.push(e._firedAtStates);
    for (const states of new Set(boards)) {
      if (!(states instanceof Map) || !states.has(fromId)) continue;
      const was = states.get(fromId), own = states.get(toId);
      if (!leaves || !own) states.set(toId, was);
      if (leaves && own && own.name === was.name && _permEffectiveBaseName(from) !== was.name) states.delete(fromId);
    }
  },

  /* Remove permId from whatever stack it's in. Cleans up empty/single-element stacks. */
  _removeFromStack(permId) {
    for (let i = this.mutateStacks.length - 1; i >= 0; i--) {
      const stack = this.mutateStacks[i];
      const pos = stack.indexOf(permId);
      if (pos !== -1) {
        if (pos === 0 && stack.length > 1) this._passOn(permId, stack[1]);
        stack.splice(pos, 1);
        if (stack.length <= 1) this.mutateStacks.splice(i, 1);
        return;
      }
    }
  },

  removeMutate(permId) {
    this._invalidate();
    this._removeFromStack(permId);
  },

  // Bestow tracking: Map from bestow permId -> target permId.
  // When set, the bestow creature becomes an Aura enchanting the target (loses Creature type).
  bestowTargets: new Map(),

  /* Set a bestow creature to enchant a target creature. */
  applyBestow(bestowPermId, targetPermId, moved) {
    this._invalidate();
    const perm = this.getPermById(bestowPermId), was = this.getBestowTarget(bestowPermId);
    this.bestowTargets.set(bestowPermId, targetPermId);
    // (Bestowed by hand with something on it already, it is as if cast now: an Aura later than what is on it.)
    if (perm && !was && !moved && !this._restoringBoard && this.effects.some(e => e.targetId === bestowPermId && e.sourceId !== bestowPermId && e.timestamp > perm.timestamp)) this._retime(perm);
    else if (perm) this._retimeAttachment(perm, was, this.getPermById(targetPermId), moved);
  },

  /* Remove bestow enchantment (card reverts to creature). */
  removeBestow(bestowPermId) {
    this._invalidate();
    this.bestowTargets.delete(bestowPermId);
  },

  /* Get the target permId for a bestow creature, or null. */
  getBestowTarget(bestowPermId) {
    return this.bestowTargets.get(bestowPermId) || null;
  },

  /* The newest thing on the board, when it is a spell or fired ability that has the player change a value first ("Draw a card for each … . Then …"),
     reads the players as they are now (_TYPED_BY_HAND_FIRST, engine-helpers.js). */
  _notePlayers() {
    const last = this._newestRow(), chapter = this._newestChapter(last);
    if (chapter) { if (_byHandFirst(_TYPED_BY_HAND_FIRST, chapter.line)) chapter.rec.players = _snapshotPlayers(); return; }
    if (last && last._firedAtPlayers && _byHandFirst(_TYPED_BY_HAND_FIRST, _wordsCarriedOut(last))) last._firedAtPlayers = _snapshotPlayers();
  },
  /* The same for one that puts cards into a graveyard first ("Mill four cards, then …"; _FILLED_BY_HAND_FIRST). */
  _noteGraveyards() {
    const last = this._newestRow(), chapter = this._newestChapter(last);
    if (chapter) { if (_byHandFirst(_FILLED_BY_HAND_FIRST, chapter.line)) chapter.rec.graveyards = _snapshotGraveyards(); return; }
    if (last && last._firedAtGraveyards && _byHandFirst(_FILLED_BY_HAND_FIRST, _wordsCarriedOut(last))) last._firedAtGraveyards = _snapshotGraveyards();
  },
  // (Not what a card works from the graveyard it was just put into, Anger, nor an emblem: those come with what the spell does.)
  _newestRow() {
    return this.permanents.reduce((a, p) => !p.isEmblem && (!a || p.timestamp > a.timestamp) ? p : a, null);
  },

  updateGameState(key, value) {
    this._invalidate();
    if (key in this.gameState) this.gameState[key] = value;
    this._notePlayers();
    this.evaluate();
    if (typeof renderAll === 'function') renderAll();
  },

  setCustomCounter(name, value) {
    if (value <= 0 && name in this.gameState.customCounters) delete this.gameState.customCounters[name];
    else if (value > 0) this.gameState.customCounters[name] = value;
    this.evaluate();
    if (typeof renderAll === 'function') renderAll();
  },

  /* Whether a face asks for X as it is added (addPermanent and addSpell prompt for it): {X} in its mana cost, or an X in its text that the board
     does not give and that changes something there. The X of an ability is asked for when it is fired ("Sacrifice X Treasures", Grim Hireling),
     and an X that only costs less, draws cards or gains life not at all (The Great Henge, Camaraderie). */
  _faceHasX(resolved) {
    if ((resolved.mana_cost || '').includes('{X}')) return true;
    if (!/\bX\b/.test(resolved.oracle_text || '')) return false;
    const perm = createPermanent({ ...resolved, card_faces: undefined }, 0, {});
    _permIdCounter--;
    return this._xMatters(perm.oracleText || '', perm, resolved);
  },

  /* Whether what X stands for changes an effect of this text: read with X as 3 and as 4, it reads differently. (Not an X the parser counts.) */
  _xMatters(text, perm, card) {
    if (!/\bX\b/.test(text) || _allXAreAutoComputable(text)) return false;
    // (An X in a cost, in "{X}", or in a quoted ability is no X of this text; nor is one in a card's own triggered or activated ability.)
    const fired = perm.isManualEffect || (perm.printedTypes || []).some(t => t === 'Instant' || t === 'Sorcery');
    const bare = _withoutWhereX(_normalizeWhereXIs(text)).split('\n').map(line => !fired && (_isTriggeredSentence(line.trim()) || /^[^"]*:\s/.test(line)) ? line.replace(/\bX\b/g, '\u2609') : line).join('\n');
    if (!/\bX\b/.test(bare)) return false;
    const read = (n) => {
      const t = _fixNumberArticle(bare.replace(/"[^"]*"|\{X\}|\bX\b/g, (m) => m === 'X' ? n : m).replace(/\u2609/g, 'X'));
      const p = { ...perm, oracleText: t };
      for (const k of Object.keys(p)) if (PARSER_PERM_FLAGS.has(k)) delete p[k];
      const effs = parseCardEffects(p, { ...(card || { name: perm.name, type_line: 'Instant', colors: [], cmc: 0 }), oracle_text: t });
      // (A restriction is a function: its words tell, "target creature with power 3 or less".)
      const bounds = fired && effs.length ? (t.match(/\b(?:power|toughness|mana value|strength)[^.\n]*?\b\d+/gi) || []).join('|') : '';
      return JSON.stringify(effs) + bounds;
    };
    return read('3') !== read('4');
  },

  /* The number X stands for in "…, where X is the number of Forests you control / twice … / the greatest power among …", for a fired
     ability, on the states it was fired on, with the clause that says so; null when there is none, the board does not give it, or it differs with
     the permanent it is read for ("its power": the parser's). `sourceId` is the card the ability is on. */
  _amountOfX(text, states, sourceId, fired) {
    const whereRe = /,?\s*where\s+X\s+is\s+((?:the\s+number\s+of\s+|(?=your devotion to ))?)([^.;\n]+)/i;
    // (One of two options is fired without the clause that ends the sentence: "gets +X/+X or -X/-X …, where X is …", Liliana of the Dark Realms.)
    const m = whereRe.exec(text) || (/\bX\b/.test(text) && whereRe.exec(String(fired.fullText || '').replace(/"[^"]*"/g, '""')));
    if (!m) return null;
    let words = m[2].trim().replace(/\.$/, '').replace(/,\s*then\b.*$/i, '');
    const state = sourceId ? states.get(sourceId) : null;
    // "… where X is the number of colors among those creatures" (General Tazri): the creatures the sentence's subject names.
    if (/\bthose (?:creatures|permanents)$/i.test(words)) {
      const subj = /^(?:until end of turn,\s*)?(.+?)\s+gets?\s+[+-]X\//i.exec(text);
      if (subj) words = words.replace(/\bthose (?:creatures|permanents)$/i, subj[1]);
    }
    // "The number of times this ability has resolved this turn" (Bronze Cudgels): each time it was fired is in the timeline.
    if (/^times this ability has resolved this turn$/i.test(words)) {
      return { clause: m[0], value: 1 + this.permanents.filter(p => p.id !== fired.id && p.abilitySourceId === sourceId && p.abilityFullText === fired.fullText).length };
    }
    let value = null;
    if (/\S/.test(m[1]) || /^your devotion to /i.test(words)) value = _computeForEachCount(words, states, state, null);
    if (value == null) {
      const amount = (m[1] + m[2]).replace(/,(?!\s+rounded\b).*$/, '').trim();
      // ("Its power" is the affected permanent's: that is the parser's to read.)
      if (/\b(?:its|creature['\u2019]s|permanent['\u2019]s)\s+(?:power|toughness|mana value)\b/i.test(amount) || !_isAmount(amount)) return null;
      value = _computeAmount(amount, states, state, { sourceId });
      if (value == null) return null;
      return { clause: m[0].slice(0, m[0].indexOf(amount) + amount.length), value };
    }
    return { clause: m[0], value };
  },

  /* The choices a face asks for as it enters: "choose a creature type" / "choose a color" / … (the needsChosen… flags and their values). */
  // (originalText: the face's text as printed, with X unwritten, which a choice re-parses from.)
  _setFaceChoices(perm, card, text, originalText) {
    const choiceText = (text || '').toLowerCase();
    const needsChoice = (needs, chosen) => {
      perm[needs] = true;
      perm[chosen] = null;
      perm.originalOracleText = perm.originalOracleText || originalText || '';
      perm.originalCard = perm.originalCard || card;
    };
    // (Not one a triggered or activated ability chooses for itself, asked as it is fired: Selfless Safewright, Imagecrafter.)
    const typeLines = choiceText.split('\n').filter(l => /\bchoose a creature type\b|^\s*as [^.]*, an opponent chooses a creature type\b/.test(l));
    if (typeLines.some(l => !(/^\s*(?:[^.\u2014]*\u2014\s*)?(?:when|whenever|at) /.test(l) || /^[^."]*:/.test(l)) || /\b(?:chosen|creatures? you control\b[^.]*\bchosen) (?:creature )?type\b/.test(choiceText.replace(l, '')))
        || /\bchoose a creature card name and a creature type\b/i.test(choiceText)) {
      needsChoice('needsChosenCreatureType', 'chosenCreatureType');
    }
    // (Alpine Moon: "choose a nonbasic land card name".)
    // ("As this artifact enters, [look at an opponent's hand, then] choose a / any [nonland] card name": Pithing Needle, Sorcerous Spyglass.)
    if (/\bchoose a (?:creature|nonbasic land) card name\b/i.test(choiceText) || /^\s*(?:as|when) [^.\n]*\benters?\b[^.\n]*[, ]choose (?:a|any) (?:[a-z-]+,? )*card name\b/im.test(choiceText)) {
      needsChoice('needsChosenCardName', 'chosenCardName');
      // ("I, II, III \u2014 Choose a creature card name, then goad all creatures with a name chosen for this enchantment": one a chapter, Day of the Moon.)
      const chapters = choiceText.match(/^\s*([iv]+(?:, [iv]+)+) \u2014 choose a creature card name\b/m);
      perm.cardNameCount = chapters ? chapters[1].split(',').length : undefined;
    }
    // "choose a color" only outside an activated ability: those choose the color at fire time (openColorChoicePopup).
    const hasStaticChooseColor = choiceText.split('\n').some(line => {
      if (!/\bchoose a color(?!\s+word)\b/i.test(line)) return false;
      return !/^(?:\{[^}]+\})+\s*:/.test(line.trim().replace(/^[^{;\n"—]+—\s*/, ''));
    });
    if (hasStaticChooseColor) needsChoice('needsChosenColor', 'chosenColor');
    if (/\bchoose a basic land type\b(?! at random)|^\s*as [^.\n]*, choose a (?:basic )?land type\b/im.test(choiceText)) needsChoice('needsChosenLandType', 'chosenLandType');
    // "As this card enters, choose two abilities from among first strike, vigilance, and lifelink. Humans you control have each of the
    // chosen abilities." (Greymond, Avacyn's Stalwart)
    const fromAmong = choiceText.match(/\bchoose (two|three) abilities from among ([^.]+)\./i);
    if (fromAmong) {
      needsChoice('needsChosenAbilities', 'chosenAbilities');
      perm.abilityChoiceCount = fromAmong[1] === 'three' ? 3 : 2;
      perm.abilityChoices = fromAmong[2].split(/,\s*(?:and\s+)?|\s+and\s+/).map(a => a.trim()).filter(Boolean);
    }
    if (/\bchoose a card type\b/i.test(choiceText)) needsChoice('needsChosenCardType', 'chosenCardType');
    // One of two abilities by its anchor word (Frostcliff Siege), odd or even (Lavabrink Venturer; not one chosen as an ability resolves,
    // Twins of Discord), and a player (True-Name Nemesis). The side and the player are read live: nothing is written into the text.
    if (_sideWords(_stripReminderText(text || ''), originalText)) needsChoice('needsChosenSide', 'chosenSide');
    if (/^\s*as [^.\n]*, choose odd or even\b/im.test(choiceText)) needsChoice('needsChosenParity', 'chosenParity');
    const who = _playerChoiceOf(text, originalText);
    if (who) {
      needsChoice('needsChosenPlayer', 'chosenPlayerId');
      perm.chosenPlayerNotYou = who === 'opponent';
    }
    // (3/3, or 2/2 with flying, or …: Primal Clay, _formsOf.)
    const forms = _formsOf(text);
    if (forms) {
      needsChoice('needsChosenForm', 'chosenForm');
      perm.formChoices = forms;
    }
    // (A number, a planeswalker type, two basic land types, or a word for each player: Haktos, Deification, _optionChoiceOf.)
    const option = _optionChoiceOf(text);
    if (option) {
      needsChoice('needsChosenOption', 'chosenOption');
      perm.optionChoice = option;
    }
  },

  addPermanent(card, opts = {}) {
    learnTypesFromCard(card);
    if (_dungeonFace(card)) return this.addEmblem(card);   // (Never a permanent, CR 309.2: into the command zone.)
    // Prompt for X (in the mana cost, or in the text unless every X is covered by an auto-computable "where X is …").
    let processedCard = card;
    const resolvedForCheck = _resolveCardFace(card, opts.faceIndex || 0);
    let xValue = null;
    const hasX = this._faceHasX(resolvedForCheck);
    if (hasX) {
      // During restore (suppressPrompt) use the saved value instead of prompting.
      const xVal = opts.suppressPrompt
        ? (opts.xValue != null ? String(opts.xValue) : 'X')
        : prompt('This card has a variable X value. Enter the value of X (number, or "X" to leave as variable):', '0');
      const xNum = parseInt(xVal);
      if (!isNaN(xNum) && xNum >= 0) {
        xValue = xNum;
        const subX = (text) => (text || '').replace(/\bX\b/g, String(xNum));
        processedCard = { ...card, oracle_text: subX(resolvedForCheck.oracle_text) };
        // Also update card_faces so createPermanent gets the right text
        if (card.card_faces) {
          processedCard.card_faces = card.card_faces.map((f, i) => i === (opts.faceIndex || 0) ? { ...f, oracle_text: subX(f.oracle_text) } : f);
        }
      }
    }
    // The blank "Copy" token stands for a token that's a copy of a permanent, so it gets the copy pop-up. (Not a token of a card that makes
    // copies, "create a token that's a copy of Council of Reeds", nor a changeling Shapeshifter token.)
    const isToken = opts.isToken || _isTokenCard(card) || false;
    const isCloneToken = isToken && (
      /^(?:copy|clone)$/i.test((_resolveCardFace(card, opts.faceIndex || 0) || card).name || '') ||
      /\brepresent a token that's a copy\b/i.test(card.oracle_text || '')
    );
    const perm = createPermanent(processedCard, this.nextTimestamp++, opts);
    // CR 306.5b: a planeswalker enters with loyalty counters equal to its printed loyalty ("Equipped creature gets +1/+1 for each counter on
    // it" counts them on Luxior's planeswalker). A restored board keeps its saved counters (restore() writes them over these).
    {
      const loyalty = parseInt(resolvedForCheck.loyalty, 10);
      if ((perm.printedTypes || []).includes('Planeswalker') && loyalty > 0 && !perm.isFaceDown) {
        perm.counters.loyalty = loyalty;
        perm.counterTimestamps.loyalty = perm.timestamp;
      }
    }
    // Store X value info for later adjustment
    if (hasX) {
      perm.hasXValue = true;
      perm.xValue = xValue;  // null means "X letter" (display as X, treat as 0 in math)
      // (The face's text: a double-faced card has none at the top.)
      perm.originalOracleText = resolvedForCheck.oracle_text || '';
      perm.originalCard = card;
    }
    this._setFaceChoices(perm, card, processedCard.oracle_text || resolvedForCheck.oracle_text || '', resolvedForCheck.oracle_text || '');
    if (isCloneToken) perm.isCloneToken = true;
    this.permanents.push(perm);
    const resolvedForParse = _resolveCardFace(processedCard, opts.faceIndex || 0);
    const newEffects = parseCardEffects(perm, resolvedForParse);
    if (isCloneToken) this._addTokenCopyEffect(perm, card.name, newEffects);
    this.effects.push(...newEffects);
    // A Room enters with both doors locked: nothing applies until one is unlocked.
    if (perm.isRoom && perm.roomFaces) this._applyRoomLocks(perm);
    this.updateLabels();
    // Loyalty counters are put on it as it enters (CR 122.6, 614.17d): none for The Aetherspark, an artifact, under Solemnity.
    // (A restored board writes its saved counters over these.)
    if (perm.counters.loyalty && this.counterStop(perm.id, 'loyalty')) {
      delete perm.counters.loyalty;
      delete perm.counterTimestamps.loyalty;
      this._invalidate();
    }
    if (!this._restoringBoard) this._enterAsCopy(perm);
    return perm;
  },

  /* "Nontoken creatures you control enter as a copy of enchanted creature" (Infinite Reflection), "Creatures you control enter as a copy of
     this creature" (Essence of the Wild): a creature added while such a permanent is there is that copy for good, whatever becomes of the
     other (CR 614.12, 707.5). One that copies by its own text keeps its own choice. The newest such permanent is taken where there are two. */
  _enterAsCopy(perm) {
    if (perm.isFaceDown || !(perm.printedTypes || []).includes('Creature') || this.effects.some(e => e.sourceId === perm.id && e.type === EFFECT_TYPE.COPY)) return;
    const RE = /^(nontoken )?creatures you control enter as a copy of (this (?:creature|card)|enchanted creature)\b/i;
    const lines = [...this.permanents].filter(p => p !== perm && _isPermanent(p) && RE.test((p.oracleText || '').split('\n').find(l => RE.test(l)) || '')).reverse();
    if (!lines.length) return;
    const states = this.getAllFinalStates(), mine = (states.get(perm.id) || {}).controller;
    for (const p of lines) {
      const st = states.get(p.id), m = st && (st.abilities || []).map(a => RE.exec(a)).find(Boolean);
      if (!m || st.controller !== mine || (m[1] && perm.isToken)) continue;
      const of = /^this/i.test(m[2]) ? p.id : this._attachedTargetOf(p.id), card = of && of !== perm.id && this.copiableCardOf(of);
      if (!card) continue;
      this._addEnteredCopy(perm);
      this.setCopySource(perm.id, card);
      return;
    }
  },
  _addEnteredCopy(perm) {
    perm.enteredAsCopy = true;
    const made = [];
    this._addTokenCopyEffect(perm, perm.name, made);
    Object.assign(made[0], { desc: `${perm.name} entered as a copy.` });
    made[0].params.noPick = true;
    this.effects.push(...made);
    this._invalidate();
  },

  /* A "Copy" token has a COPY effect, so the copy pop-up appears. */
  _addTokenCopyEffect(perm, sourceName, effects) {
    if (effects.some(e => e.type === EFFECT_TYPE.COPY)) return;
    effects.push({
      id: `${perm.id}_eff_${effects.length}`,
      layer: '1', type: EFFECT_TYPE.COPY,
      params: { copySource: null, restriction: null },
      appliesTo: null, scope: 'targeted', selfTarget: true,
      sourceId: perm.id, sourceName,
      timestamp: perm.timestamp,
      ownerId: perm.owner || 'player_0',
      desc: 'Token clone: select a card to copy.',
    });
  },

  /* What a row asks with Yes / No: [{ slot, label }], in the words the text has now ("Another Goblin entered …" once Knight reads Goblin; Conor,
     2026-12-25). */
  questionsOf(permId, state = this.getAllFinalStates().get(permId)) {
    const perm = this.getPermById(permId);
    return perm ? (state && state.changedQuestions) || _questionsOn(perm) : [];
  },

  /* Whether a spell's optional additional cost (kicker, bargain, …) was paid. The parsed effects read it live through their conditions, so
     nothing is re-parsed. slot 2 is the second toggle of a spell with two cast conditions (Cankerous Thirst: {B} spent, {G} spent). */
  setAdditionalCostPaid(permId, paid, slot = 1) {
    const perm = this.getPermById(permId);
    const suffix = slot > 1 ? String(slot) : '';
    // (As a board is opened, the text box it was asked by may not be exchanged yet: Deadpool.)
    if (!perm || (!perm['additionalCostLabel' + suffix] && !this._restoringBoard && !this.questionsOf(permId).some(q => q.slot === slot))) return;
    perm['additionalCostPaid' + suffix] = !!paid;
    this._invalidate();
    // (Not kicked, Inscription of Ruin has one mode: the first picked. Cast using teamwork, HULK SMASH! has both.)
    const instead = perm.modalRule && perm.modalRule.instead;
    if (instead && instead.slot === slot && !this._restoringBoard) this.fitModes(permId, !!paid && !instead.may && instead.max === (perm.modalModeTexts || []).length);
    // (Not kicked, Divine Resilience has one target: the first picked.)
    if (perm._oneTargetUnpaid && !paid) for (const e of this.effects) if (e.sourceId === permId && e.targetIds) e.targetIds = e.targetIds.slice(0, 1);
    // (What a phasing marker phases out may hang on it: Galadriel's Dismissal kicked.)
    if (this.effects.some(e => e.sourceId === permId && e._phaseMarker)) this._applyFiredPhase(permId);
    if (this.effects.some(e => e.sourceId === permId && e._attachMarker)) this._applyFiredAttach(permId);
    if (this.effects.some(e => e.sourceId === permId && e._faceMarker)) this._applyFiredFace(permId);
  },

  /* Update X value and re-parse effects */
  setXValue(permId, newX) {
    this._invalidate();
    const perm = this.getPermById(permId);
    // (Face down it has no text to write X into: Bane of the Living, Crowd-Control Warden. Its X is typed once it is turned up.)
    if (!perm || !perm.hasXValue || perm.isFaceDown) return;
    perm.xValue = newX;
    // A fired ability keeps its fire-time snapshot and its pin to the source.
    if (perm.abilitySourceId) {
      if (newX === null) perm.oracleText = perm.originalOracleText;
      this._reparseWithChoices(perm);
      return;
    }
    // A Room's doors are read from roomFaces as they are unlocked, which X is not written into (not even as the card is added): the value is
    // kept, the doors read as printed. (Re-reading the text here left the Room with no text and no effects.)
    if (perm.isRoom) return;
    // null means "X letter": keep X as-is in the oracle text; otherwise substitute the number. The card's face is rebuilt as addPermanent
    // builds it (the value written into the active face's text, the printed abilities and the text read with "this card" for its name), so the
    // ability text shown changes with X as it does when the board is reloaded. (Not perm.originalOracleText: a double-faced card's top-level
    // text is empty.)
    let newOracleText, processedCard;
    if (perm.originalCard && !perm.isSpell) {
      const face = perm.activeFaceIndex || 0;
      const subX = (t) => newX !== null ? (t || '').replace(/\bX\b/g, String(newX)) : (t || '');
      const orig = perm.originalCard;
      const resolved = _resolveCardFace(orig, face);
      processedCard = { ...orig, oracle_text: subX(resolved.oracle_text) };
      if (orig.card_faces) processedCard.card_faces = orig.card_faces.map((f, i) => i === face ? { ...f, oracle_text: subX(f.oracle_text) } : f);
      const resolvedNew = _resolveCardFace(processedCard, face);
      newOracleText = _faceOracleText(processedCard, resolvedNew, perm.isToken);
      perm.scryfallData = processedCard;
      perm.printedAbilities = extractAbilities(newOracleText);
      _addIntrinsicLandMana(perm.printedAbilities, perm.printedSubtypes);
      // (A Spacecraft's station lines and a leveler's levels are read off the printed abilities; a Class keeps its level.)
      const level = perm.classLevel;
      _setFaceMechanics(perm, resolvedNew, { subtypes: perm.printedSubtypes || [] });
      if (level != null && perm._classLevelThresholds) perm.classLevel = level;
    } else {
      const oracleBase = perm.originalOracleText || '';
      newOracleText = _stripReminderText(newX !== null ? oracleBase.replace(/\bX\b/g, String(newX)) : oracleBase);
      processedCard = { ...perm.originalCard, oracle_text: newOracleText };
    }
    perm.oracleText = newOracleText;
    // Re-parse effects from the modified text
    const oldEffects = this.effects.filter(e => e.sourceId === permId);
    this.effects = this.effects.filter(e => e.sourceId !== permId);
    const fakeCard = { ...processedCard, name: perm.name };
    const newPerm = { ...perm, oracleText: newOracleText };
    // (What the parse writes on the permanent is the new X's: the mode texts of "choose one —", Ghalta and Mavren.)
    const rebuilt = perm.originalCard && !perm.isSpell;
    if (rebuilt) for (const k of Object.keys(newPerm)) if (PARSER_PERM_FLAGS.has(k) || /^additionalCostLabel\d*$/.test(k)) delete newPerm[k];
    const newEffects = parseCardEffects(newPerm, fakeCard);
    if (rebuilt) {
      for (const k of Object.keys(perm)) if (PARSER_PERM_FLAGS.has(k) || /^additionalCostLabel\d*$/.test(k)) delete perm[k];
      for (const k of Object.keys(newPerm)) if (PARSER_PERM_FLAGS.has(k) || /^additionalCostLabel\d*$/.test(k)) perm[k] = newPerm[k];
    }
    if (perm.isSpell) for (const eff of newEffects) eff.isSpellEffect = true;
    // Changing X must not drop chosen targets.
    _carryCopyPicks(oldEffects, newEffects);
    this._carryModalModes(oldEffects, newEffects);
    this.effects.push(...newEffects);
    this._keepUnprinted(perm, oldEffects);
    // A choice already made is written into the new text again ("of the chosen color": Psychic Allergy, Riptide Replicator), as a restore does.
    if ((rebuilt || perm.isSpell) && _hasWrittenChoice(perm)) this._reparseWithChoices(perm);
    // ("Choose X": no more than the new X.)
    if (perm.isSpell && perm.modalRule && !this._restoringBoard) this.fitModes(permId);
  },

  /* A modal spell re-parsed for a new X or a choice keeps the modes the player picked (the parse switches on the first modes again: picking
     "Target creature gets -X/-X" on Profane Command, then typing X, put it back to "Target player loses X life"). */
  _carryModalModes(priorEffects, newEffects) {
    if (!priorEffects.some(e => e.modalModeIndex !== undefined)) return;
    const active = new Set(priorEffects.filter(e => e.modalModeIndex !== undefined && !e.disabled).map(e => e.modalModeIndex));
    for (const eff of newEffects) if (eff.modalModeIndex !== undefined) eff.disabled = !active.has(eff.modalModeIndex);
  },

  /* Set chosen creature type for a permanent and re-parse effects */
  _setChoice(permId, needsKey, valueKey, value) {
    const perm = this.getPermById(permId);
    if (!perm || !perm[needsKey] || perm.isFaceDown) return;
    perm[valueKey] = value || null;
    this._reparseWithChoices(perm);
  },
  setChosenCreatureType(permId, type) { this._setChoice(permId, 'needsChosenCreatureType', 'chosenCreatureType', type); },
  setChosenLandType(permId, type) { this._setChoice(permId, 'needsChosenLandType', 'chosenLandType', type); },
  setChosenColor(permId, color) {
    // "Becomes the color of your choice" (Rainbow Crow, Quickchange): the colour is a parameter of the already-parsed effect, filled in place
    // (a re-parse would drop the targets and source pinning of a spell / fired ability).
    const perm = this.getPermById(permId);
    const choiceEffects = perm ? this.effects.filter(e => e.sourceId === permId && e.params && e.params.colorChoice) : [];
    if (choiceEffects.length) {
      this._invalidate();
      perm.chosenColor = color || null;
      const codes = _colorCodesOf(color), code = codes[0];
      for (const e of choiceEffects) {
        e.params.colors = [...codes];
        if (e.params.protectionChoice) e.params.protectionChoice.chosen = code || String(color || '').toLowerCase() === e.params.protectionChoice.or ? String(color).toLowerCase() : null;
        if (e._colorChoiceDesc) e.desc = code ? e._colorChoiceDesc.replace('. ', ` (${color}). `) : e._colorChoiceDesc;
      }
      return;
    }
    this._setChoice(permId, 'needsChosenColor', 'chosenColor', color);
  },
  /* The colors a copy has besides the copied card's (Higher Level Zone Monster): the permanent's own, not a choice of the card it copies. */
  setCopyColors(permId, colors) {
    const perm = this.getPermById(permId);
    if (!perm) return;
    this._invalidate();
    perm.copyColors = colors || null;
  },
  /* Show the colour dropdown on a spell / fired ability whose effect has a colour to choose. */
  _flagColorChoice(perm, effects) {
    if (effects.some(e => e.params && e.params.cardTypeChoice)) {
      perm.needsChosenCardType = true;
      if (perm.chosenCardType === undefined) perm.chosenCardType = null;
    }
    if (!effects.some(e => e.params && e.params.colorChoice)) return;
    // ("Protection from artifacts or from the color of your choice": the other thing it can be.)
    const or = effects.map(e => (e.params && e.params.protectionChoice || {}).or).find(Boolean);
    if (or) perm.chosenColorOr = capitalizeFirst(or);
    perm.needsChosenColor = true;
    // ("The color or colors of your choice", Scuttlemutt: chosenColor is then a list, "White, Red".)
    perm.chosenColorMany = effects.some(e => e.params && e.params.colorChoiceMany);
    if (perm.chosenColor === undefined) perm.chosenColor = null;
  },
  setChosenCardName(permId, name) { this._setChoice(permId, 'needsChosenCardName', 'chosenCardName', name); },
  setChosenCardType(permId, type) {
    // (Of a spell or fired ability: a value of its effect, as in setChosenColor. "Protection from the card type of your choice": Pippin.)
    const choiceEffects = this.effects.filter(e => e.sourceId === permId && e.params && e.params.cardTypeChoice);
    if (choiceEffects.length) {
      this._invalidate();
      this.getPermById(permId).chosenCardType = type || null;
      for (const e of choiceEffects) e.params.protectionChoice.chosen = type ? (/y$/i.test(type) ? type.slice(0, -1) + 'ies' : type + 's').toLowerCase() : null;
      return;
    }
    this._setChoice(permId, 'needsChosenCardType', 'chosenCardType', type);
  },
  // `abilities`: the chosen keywords joined as they will read, "first strike and vigilance".
  setChosenAbilities(permId, abilities) { this._setChoice(permId, 'needsChosenAbilities', 'chosenAbilities', abilities); },

  // 'odd' or 'even'.
  setChosenOption(permId, option) { this._setChoice(permId, 'needsChosenOption', 'chosenOption', option); },
  setChosenParity(permId, parity) { this._setChoice(permId, 'needsChosenParity', 'chosenParity', parity); },
  setChosenSide(permId, word) { this._setLiveChoice(permId, 'needsChosenSide', 'chosenSide', word); },
  setChosenPlayer(permId, playerId) { this._setLiveChoice(permId, 'needsChosenPlayer', 'chosenPlayerId', playerId); },
  setChosenForm(permId, words) { this._setLiveChoice(permId, 'needsChosenForm', 'chosenForm', words); },
  /* A choice the effects read as the board is evaluated, so the text is not read again. */
  _setLiveChoice(permId, needsKey, valueKey, value) {
    const perm = this.getPermById(permId);
    if (!perm || !perm[needsKey] || perm.isFaceDown) return;
    perm[valueKey] = value || null;
    this._invalidate();
  },

  /* Re-parse effects after chosen type/color/X change */
  _reparseWithChoices(perm) {
    // (A copy's choice is the copied card's: its effects are read again by syncCopies, cards-copies.js.)
    if (perm._copied) { this._invalidate(); this.syncCopies(); return; }
    TypeCatalog.chosenType = perm.chosenCreatureType || null;
    try { return this._reparseChosen(perm); } finally { TypeCatalog.chosenType = null; }
  },

  /* A text with the choices made for the permanent written into it ("of the chosen type" -> "Goblin"). */
  _writeChoices(perm, oracleText) {
    if (perm.chosenCreatureType) {
      const ct = perm.chosenCreatureType;
      const ctPlural = ct.endsWith('s') ? ct : ct + 's';
      // "Creatures of the creature type of your choice" (Tribal Unity).
      oracleText = oracleText.replace(/\bof the creature type of your choice\b/gi, 'of the chosen type');
      // "Choose a creature type. Other permanents you control of that type gain …" (Selfless Safewright, Outbreak).
      if (/\bchoose a creature type\b/i.test(oracleText)) oracleText = oracleText.replace(/\bof that type\b/gi, 'of the chosen type');
      // "Creatures that aren't of the chosen type" (Crippling Fear).
      oracleText = oracleText.replace(/\b(that (?:aren't|isn't)) of the chosen (?:creature )?type\b/gi, `$1 ${ct}`);
      // "Creatures you control of the chosen type" → "[Type] creatures you control"
      oracleText = oracleText.replace(/\b(creatures?\b[^.]*?\byou control)\s+of the chosen (?:creature )?type\b/gi, `${ct} $1`);
      // "the number of creatures of the chosen type on the battlefield" (Caller of the Hunt) →
      // "Goblin creatures on the battlefield": the type before its noun, where it is read.
      oracleText = oracleText.replace(/\b(creatures?|permanents?)\s+of the chosen (?:creature )?type\b/gi,
        (m, noun) => `${ct} ${noun.toLowerCase()}`);
      // "of the chosen type" in other contexts → just the type name
      oracleText = oracleText.replace(/\bof the chosen (?:creature )?type\b/gi, ct);
      // "the chosen type" or "the last chosen ... creature type" standalone → type name
      oracleText = oracleText.replace(/\bthe (?:last )?chosen (?:creature )?type\b/gi, ct);
      // "are [chosen type] in addition to" → "are [type]s in addition to"
      oracleText = oracleText.replace(new RegExp('\\bare\\s+' + _escapeRegex(ct) + '\\b', 'gi'), `are ${ctPlural}`);
      // "becomes the creature type of your choice" / "Choose a creature type. … becomes that type"
      const ctArticle = /^[aeiou]/i.test(ct) ? 'an' : 'a';
      oracleText = oracleText.replace(/\bthe creature type of your choice\b/gi, `${ctArticle} ${ct}`);
      if (/\bchoose a creature type\b/i.test(oracleText)) {
        oracleText = oracleText.replace(/\b(becomes?)\s+that\s+type\b/gi, `$1 ${ctArticle} ${ct}`);
      }
      // Strip the "choose a creature type" sentence
      oracleText = oracleText.replace(/(?:as [^.]*)?choose a creature type(?:\s+other\s+than\s+[\w-]+)?\.\s*/gi, '');
    }
    // Apply combined card name + creature type substitution (Psychic Paper pattern)
    // Must be done before individual substitutions to avoid partial matches
    if (perm.chosenCardName && perm.chosenCreatureType) {
      const cn = perm.chosenCardName;
      const ct = perm.chosenCreatureType;
      // "the last chosen name and creature type" → "[Name] and [Type]"
      oracleText = oracleText.replace(/\bthe (?:last )?chosen name and (?:creature )?type\b/gi, `${cn} and ${ct}`);
    }
    // Apply chosen card name substitution
    if (perm.chosenCardName) {
      const cn = perm.chosenCardName;
      // ("Lands your opponents control with the chosen name", Alpine Moon, is read live: GROUP_QUALITIES.)
      oracleText = oracleText.replace(/(?:as [^.]*)?choose a nonbasic land card name\.\s*/gi, '');
      oracleText = oracleText.replace(/(\bwith )?\bthe (?:last )?chosen name\b/gi, (m, w) => w ? m : cn);
      // Strip the "choose a creature card name" sentence
      oracleText = oracleText.replace(/(?:as [^.]*)?choose a creature card name(?:\s+and a creature type)?\.\s*/gi, '');
    }
    // Apply chosen basic land type substitution
    if (perm.chosenLandType) {
      const lt = perm.chosenLandType;
      // "Choose a land type. … gains snow landwalk of the chosen type" → "gains snow forestwalk".
      // (Giant Slug's "At the beginning of your next upkeep, choose a basic land type." goes too.)
      if (/\blandwalk of the chosen type\b/i.test(oracleText)) {
        oracleText = oracleText.replace(/\blandwalk of the chosen type\b/gi, `${lt.toLowerCase()}walk`)
          .replace(/(?:at the beginning of [^,.]+,\s*)?choose a (?:basic )?land type\.\s*(\w)?/gi, (m, c) => c ? c.toUpperCase() : '');
      }
      // "Each land of the chosen type has phasing" (Shimmer) → "Each Forest has phasing".
      oracleText = oracleText.replace(/\b(each )?lands? of the chosen type\b/gi, (m, each) => (each || '') + lt);
      oracleText = oracleText.replace(/\bthe chosen (?:basic land )?type\b/gi, `a ${lt}`);
      oracleText = oracleText.replace(/\bthe basic land type of your choice\b/gi, `a ${lt}`);
      if (/\bchoose a basic land type\b/i.test(oracleText)) {
        oracleText = oracleText.replace(/\b(becomes?)\s+that\s+type\b/gi, `$1 a ${lt}`);
      }
      oracleText = oracleText.replace(/(?:as [^.]*)?choose a basic land type\.\s*/gi, '');
      // "Choose a nonbasic land type. Each land you control of that type" → "Each Gate you control".
      if (/\bchoose a nonbasic land type\b/i.test(oracleText)) {
        oracleText = oracleText.replace(/\blands?( you control)? of that type\b/gi, `${lt}$1`);
        oracleText = oracleText.replace(/choose a nonbasic land type\.\s*([a-z])?/gi, (m, c) => c ? c.toUpperCase() : '');
      }
    }
    // Apply chosen color substitution
    if (perm.chosenColor) {
      const cc = perm.chosenColor;
      oracleText = oracleText.replace(/\bthe last chosen color\b/gi, 'the chosen color');   // (Sanctuary Blade.)
      // "Creatures you control of the chosen color get +1/+1" (Caged Sun) → "Red creatures you control get +1/+1", read as a colour only as the
      // subject of its sentence ("Create a 1/1 creature token of the chosen color and type" — Riptide Replicator — is left alone).
      oracleText = oracleText.replace(
        /(^|[.\n]\s*)((?:creatures?|permanents?)\b[^.,\n]*?)\s+of the chosen color\b/gim,
        (_, lead, noun) => `${lead}${cc.charAt(0).toUpperCase()}${cc.slice(1).toLowerCase()} ${noun.charAt(0).toLowerCase()}${noun.slice(1)}`
      );
      // ("the number of permanents of the chosen color your opponents control" — Chameleon Spirit — likewise anywhere in a sentence.)
      oracleText = oracleText.replace(/\b(creatures?|permanents?)\s+of the chosen color\b/gi, (m, noun) => `${cc.toLowerCase()} ${noun.toLowerCase()}`);
      oracleText = oracleText.replace(/\bthe chosen color\b/gi, cc);
      oracleText = oracleText.replace(/\bof the chosen color\b/gi, cc);
      oracleText = oracleText.replace(/(?:as [^.]*)?choose a color\.\s*/gi, '');
    }
    // Apply chosen card type substitution
    if (perm.chosenCardType) {
      const cct = perm.chosenCardType;
      oracleText = oracleText.replace(/\bthe chosen card type\b/gi, cct);
      oracleText = oracleText.replace(/(?:as [^.]*)?choose a card type\.\s*/gi, '');
    }
    // "protection from each mana value of the chosen quality" (Lavabrink Venturer), "with mana value of the chosen / that quality"
    // (Ashling's Prerogative, Twins of Discord), in the words other cards print.
    if (perm.chosenParity) {
      oracleText = oracleText.replace(/\bprotection from each mana value of the chosen quality\b/gi, `protection from ${perm.chosenParity} mana values`)
        .replace(/\b(with(?:out)?) mana value of (?:the chosen|that) quality\b/gi, `$1 an ${perm.chosenParity} mana value`);
    }
    // "Protection from each mana value other than the chosen number" (Haktos); "Basic lands of the first chosen type are the second chosen
    // type" (Illusionary Terrain). A planeswalker type and what each player chose are read live (GROUP_QUALITIES).
    if (perm.chosenOption && perm.optionChoice) {
      if (perm.optionChoice.kind === 'number') oracleText = oracleText.replace(/\bthe chosen number\b/gi, perm.chosenOption);
      const pair = perm.optionChoice.kind === 'landPair' && perm.chosenOption.split(' to ');
      if (perm.optionChoice.kind === 'direction') {
        oracleText = oracleText.replace(/\bchoose left or right\. starting with you and proceeding in the chosen direction, (each player chooses an? \w+ controlled by the next player) in that direction\b/gi,
          (_, each) => `${capitalizeFirst(each)} to the ${perm.chosenOption.toLowerCase()}`);
      }
      if (pair) oracleText = oracleText.replace(/\bbasic lands of the first chosen type are the second chosen type\b/gi, `Each basic ${pair[0]} is a ${pair[1]}`.replace('a Island', 'an Island'));
      if (pair) oracleText = oracleText.replace(/\bchoose a land type and a basic land type\.\s+Each land of the first chosen type becomes the second chosen type\b/gi, `Each ${pair[0]} becomes a ${pair[1]}`.replace('a Island', 'an Island'));
    }
    // Apply chosen abilities substitution
    if (perm.chosenAbilities) {
      oracleText = oracleText.replace(/\beach of the chosen abilities\b/gi, perm.chosenAbilities);
      oracleText = oracleText.replace(/(?:as [^.]*)?choose (?:two|three) abilities from among [^.]*\.\s*/gi, '');
    }
    return oracleText;
  },

  _chosenNameEffects(perm) {
    const out = [];
    // SET_NAME / SET_TYPE effects for equipment that sets name and creature type (Psychic Paper: "its name and creature type are [name] and [type]")
    if (perm.chosenCardName && /\bname\b.*\bare\b/i.test(perm.originalOracleText || '')) {
      out.push({
        id: `${perm.id}_eff_setname`,
        layer: '3', type: EFFECT_TYPE.SET_NAME,
        params: { name: perm.chosenCardName },
        appliesTo: null, scope: 'targeted',
        sourceId: perm.id, sourceName: perm.name, timestamp: perm.timestamp,
        ownerId: perm.owner || 'player_0',
        desc: `Name becomes "${perm.chosenCardName}".`,
      });
    }
    if (perm.chosenCreatureType && /\bname and creature type are the (?:last )?chosen\b/i.test(perm.originalOracleText || '')) {
      out.push({
        id: `${perm.id}_eff_settype`,
        layer: '4', type: EFFECT_TYPE.SET_TYPE,
        params: { subtypes: [perm.chosenCreatureType], replaceSubtypeCategory: 'creature', keepTypes: true },
        appliesTo: null, scope: 'targeted',
        sourceId: perm.id, sourceName: perm.name, timestamp: perm.timestamp,
        ownerId: perm.owner || 'player_0',
        desc: `Creature type becomes ${perm.chosenCreatureType}.`,
      });
    }
    return out;
  },

  _reparseChosen(perm) {
    this._invalidate();
    let oracleText = perm.originalOracleText || perm.oracleText || '';
    if (perm.hasXValue && perm.xValue !== null) oracleText = _fixNumberArticle(oracleText.replace(/\bX\b/g, String(perm.xValue)));
    oracleText = this._writeChoices(perm, oracleText);
    oracleText = _stripReminderText(oracleText);
    const processedCard = { ...(perm.originalCard || {}), oracle_text: oracleText };
    perm.oracleText = oracleText;
    // Re-parse effects
    const priorEffects = this.effects.filter(e => e.sourceId === perm.id);
    this.effects = this.effects.filter(e => e.sourceId !== perm.id);
    const fakeCard = { ...processedCard, name: perm.name };
    const newPerm = { ...perm, oracleText };
    const newEffects = parseCardEffects(newPerm, fakeCard);
    // A fired ability keeps what _addAbilityPseudo gave its effects: the fire-time snapshot and the pin to its source (the targets already picked: below).
    if (perm.abilitySourceId) {
      this._stampFired(newEffects, perm, perm._firedAtStates);
      if (perm._nonTargetingSelection) for (const eff of newEffects) eff._nonTargetingSelection = true;
      _pinAbilityEffectsToSource(newEffects, perm.abilitySourceId);
      if (perm._selfTriggerPinned) this._pinToTriggerSource(newEffects, perm.abilitySourceId);
      this._pinToAttached(newEffects, perm.abilitySourceId, oracleText);
    } else if (perm.isSpell) {
      for (const eff of newEffects) eff.isSpellEffect = true;
    }
    // A mass copy keeps what it copies when another choice (a land type) is made afterwards.
    const priorMassCopy = priorEffects.find(e => e.type === EFFECT_TYPE.COPY && e.params && e.params.massCopy && e.params.copySource);
    const newMassCopy = priorMassCopy && newEffects.find(e => e.type === EFFECT_TYPE.COPY && e.params && e.params.massCopy);
    if (newMassCopy) {
      newMassCopy.params.copySource = priorMassCopy.params.copySource;
      if (priorMassCopy.params._copyTargetPermId) newMassCopy.params._copyTargetPermId = priorMassCopy.params._copyTargetPermId;
    }
    newEffects.push(...this._chosenNameEffects(perm));
    // (What it is attached to and every other pick stays: Phantasmal Terrain's land type chosen once it is on a land. What
    // _pinAbilityEffectsToSource set is the ability's own.)
    const pinned = newEffects.map(e => e.targetId);
    _carryCopyPicks(priorEffects, newEffects);
    newEffects.forEach((e, i) => { if (e._autoTargetSource && pinned[i]) e.targetId = pinned[i]; });
    this.effects.push(...newEffects);
    this._keepUnprinted(perm, priorEffects);
  },

  /* What a permanent has that is not of its text stays as the text is read again for a new X or choice: its counters (CR 122.1a: Metallic Mimic
     with a +1/+1 counter, its type chosen afterwards), what it is attached to, and the copy it entered as. */
  _keepUnprinted(perm, prior) {
    this._syncCounterEffects(perm.id);
    this._stampChapters(perm);
    const now = this.effects.filter(e => e.sourceId === perm.id);
    for (const is of [e => e._isEquipTargetEff, e => e._isAttachHolder, e => e.params && e.params.noPick]) {
      if (!now.some(is)) this.effects.push(...prior.filter(is));
    }
  },

  removePermanent(id) {
    // If removing a crew/saddle effect pseudo-perm, strip the trait from the source.
    const removingPerm = this.getPermById(id);
    // A fired "attach … to target …" puts back what it moved (_applyFiredAttach).
    if (removingPerm && removingPerm._attach) this._undoFiredAttach(removingPerm);
    // And an activated ability's {T} / {Q} cost untaps (taps) its source again (_payTapCost).
    if (removingPerm && removingPerm._costTap) this._undoTapCost(removingPerm);
    // And whose control a card that returned itself came back under (injectTriggeredBecomesLand).
    const returned = removingPerm && removingPerm._returnedUnder, back = returned && this.getPermById(returned.id);
    if (back) this._comesUnder(back, returned.from);
    // So does a fired "turn target … face down / up" (_applyFiredFace).
    if (removingPerm && removingPerm._face) { const recs = removingPerm._face; removingPerm._face = null; recs.forEach(r => this._undoFaceRecord(r)); }
    // And a fired "target … phases out" phases its targets back in (_applyFiredPhase); Auras and
    // Equipment that phased out with a removed permanent phase in (CR 702.26h).
    for (const p of [...this.permanents]) {
      // (A Saga's chapter is not taken back as the Saga leaves: what it phased out waits for the player - The Phasing of Zhalfir.)
      if (p.phasedOut && p.id !== id && ((p.phasedOutBy === id && removingPerm && (removingPerm.isManualEffect || removingPerm.isSpell)) || p.phasedOutWith === id)) this.setPhasedOut(p.id, false);
    }
    if (removingPerm?._isCrewEffect && removingPerm.abilitySourceId) {
      const src = this.getPermById(removingPerm.abilitySourceId);
      if (src?.traits) src.traits = src.traits.filter(t => t !== 'Crewed');
    }
    if (removingPerm?._isSaddleEffect && removingPerm.abilitySourceId) {
      const src = this.getPermById(removingPerm.abilitySourceId);
      if (src?.traits) src.traits = src.traits.filter(t => t !== 'Saddled');
    }
    // Cascade: removing Exchange of Words (or any source that spawned exchange pseudo-permanents) removes those and their effects too.
    // (So does a crewed Vehicle's or saddled Mount's row, and an equip ability's: it is about nothing else, and no saved board has it.)
    const linkedPseudoIds = this.permanents.filter(p => p._exchangeSourcePermId === id || p.abilitySourceId === id && (p._isCrewEffect || p._isSaddleEffect || p._isEquipEffect)).map(p => p.id);
    for (const pid of linkedPseudoIds) {
      this.permanents = this.permanents.filter(p => p.id !== pid);
      this.effects = this.effects.filter(e => e.sourceId !== pid);
    }
    // An ability outlives its source (CR 113.7a): what a saved board or an Undo needs to make the fired ability again goes with it.
    if (removingPerm && !removingPerm.abilitySourceId && (!removingPerm.isEmblem || removingPerm.commandKind) && removingPerm.scryfallData) {
      for (const p of this.permanents) {
        if (p.abilitySourceId !== id) continue;
        p._leftSource = { card: removingPerm.scryfallData, faceIndex: removingPerm.activeFaceIndex || 0, isToken: !!removingPerm.isToken,
          owner: removingPerm.owner || 'player_0', controller: removingPerm.controller || removingPerm.owner || 'player_0', name: p.name };
      }
    }
    this._removeFromStack(id);
    this.permanents = this.permanents.filter(p => p.id !== id);
    this.effects = this.effects.filter(e => e.sourceId !== id);
    // What let a fired ability attach its source (Harold and Bob returned as an Aura, a Licid) goes with the last such ability.
    const attached = removingPerm && removingPerm.abilitySourceId;
    if (attached && !this.permanents.some(p => p.abilitySourceId === attached && this.effects.some(e => e.sourceId === p.id && e._attachMarker))) {
      this.effects = this.effects.filter(e => !(e._isAttachHolder && e.sourceId === attached));
    }
    this._durationRegistry.delete(id);
    // Clear targetId on effects that targeted the removed one (e.g. a reconfigure card attached to a creature that leaves the battlefield)
    for (const e of this.effects) if (e.targetId === id) e.targetId = null;
    for (const e of this.effects) if (e._attachMany) e.targetIds = e.targetIds.filter(t => t !== id);
    for (const p of this.permanents) if (p.pairedWith === id) delete p.pairedWith;
    // Clean up bestow: remove if this was a bestow creature or a bestow target
    this.bestowTargets.delete(id);
    for (const [bestowId, targetId] of this.bestowTargets) if (targetId === id) this.bestowTargets.delete(bestowId);
    if (this.inspectedId === id) this.inspectedId = null;
    // Unlink commander if this permanent was the linked instance (any player's)
    for (const pl of this.players || []) {
      for (const cmd of pl.commanders || []) if (cmd.linkedPermId === id) cmd.linkedPermId = null;
    }
    // Clear exile tags pointing at the removed permanent
    for (const entry of this.exile || []) if (entry.exiledWithId === id) entry.exiledWithId = null;
    this.updateLabels();
    // (Its blockers block nothing once the last attacker on their controller is gone.)
    if (removingPerm && (removingPerm.traits || []).includes('Attacking')) this.syncCombat();
  },

  /* What an exchange of a life total leaves to the player: "Set your life total to 13 by hand.", 13 being the toughness (or power) the creature had
     as the ability resolved. Null on another row, or until the opponent is picked. */
  exchangeNote(permId) {
    const row = this.getPermById(permId), eff = this.effects.find(e => e.sourceId === permId && ['you', 'opponent'].includes(((e.params || {}).exchange || {}).with));
    if (!row || !eff || _exchangedNumber(eff) === null) return null;
    const was = eff._firedAtStates && eff._firedAtStates.get(row.abilitySourceId), id = eff.params.exchange.with === 'you' ? row.controller || row.owner : row._targetOpponentPlayerId;
    if (!was) return null;
    return `Set ${id === this.activePlayerId ? 'your' : `${this.getPlayerName(id)}'s`} life total to ${was[eff.params.exchange.stat] ?? 0} by hand.`;
  },

  /* What stops a permanent becoming untapped now ("can't become untapped": Blossombind, Frozen in Ice, Spider-Woman's target), { by },
     or null. "Doesn't untap during its controller's untap step" stops no other untapping, so it is not one. A mutate stack is one
     permanent: its top card's state. Read only where some text may say so, as counterStop. */
  untapStop(permId) {
    if (!this._mayStop('cantUntap')) return null;
    const st = this.getAllFinalStates().get((this.getStack(permId) || [permId])[0]);
    return (st && st.cantUntap && st.cantUntap[0]) || null;
  },
  /* The player's own Tap / Untap. (What the rules say against it, untapStop, the control says: againstRules.) */
  toggleTapped(id) {
    const perm = this.getPermById(id);
    if (!perm) return false;
    this._flipTapped(perm);
    return true;
  },
  /* What stops a permanent being turned face up ('up': Unable to Scream, Karlov Watchdog) or transforming ('transform': Immerwolf) now, { by }, or null. */
  turnStop(permId, how) {
    const perm = this.getPermById(permId);
    // A double-faced permanent can't be turned face down (CR 712.13), and one that is face down (manifested, cloaked) can't transform (CR 712.12a).
    // (Nor a merged permanent with a double-faced card anywhere in it, 731.2j.)
    if (how === 'down') {
      if (_isDoubleFaced(perm)) return { how, by: 'it is a double-faced card' };
      const under = (this.getStack(permId) || []).map(id => this.getPermById(id)).find(_isDoubleFaced);
      return under ? { how, by: `${under.name}, a double-faced card, is part of it` } : null;
    }
    if (how === 'transform' && perm && perm.isFaceDown) return { how, by: 'it is face down' };
    if (!this._mayStop('cantTurn')) return null;
    const st = this.getAllFinalStates().get((this.getStack(permId) || [permId])[0]);
    return ((st && st.cantTurn) || []).find(e => e.how === how) || null;
  },
  /* The player's own controls: done whatever turnStop says, which the control says as it is done (againstRules; Conor, 2026-12-28). */
  turnUp(id) {
    const perm = this.getPermById(id);
    if (!perm || !perm.isFaceDown) return false;
    this.setFaceDown(id);
    return true;
  },
  turnDown(id, mode) {
    this.setFaceDown(id, mode);
    return true;
  },
  transform(id) {
    const perm = this.getPermById(id);
    // (A face-down card has no other face to show.)
    if (!this.turnsOver(id) || perm.isFaceDown) return false;
    if (this.turnsOver(id) === 'copy') { this._invalidate(); if (perm.flipped) delete perm.flipped; else perm.flipped = true; this.syncCopies(); this.updateLabels(); }
    else this.flipCard(id);
    return true;
  },
  /* What transforming or flipping turns: the permanent's own 'card', a flip card it is a 'copy' of (Clone; its own status, CR 110.5), or ''. */
  turnsOver(id) {
    const perm = this.getPermById(id);
    if (!perm) return '';
    const flips = (perm.scryfallData || {}).layout === 'flip' && perm.isTransformable;
    return !flips && !perm.isFaceDown && (this.getAllFinalStates().get(id) || {}).flipFaces ? 'copy' : perm.isTransformable ? 'card' : '';
  },
  /* Turn it, whatever the rules say: for toggleTapped, and paying or taking back a cost. */
  _flipTapped(perm) {
    this._invalidate();
    perm.tapped = !perm.tapped;
    if (!perm.traits) perm.traits = [];
    if (!perm.tapped) perm.traits = perm.traits.filter(t => t !== 'Tapped');
    else if (!perm.traits.includes('Tapped')) perm.traits.push('Tapped');
  },

  /* Toggle the 'Attacking' trait on a creature (mutually exclusive with 'Blocking'). Only a creature of the player whose turn it is may
     attack (_mayAttackState); returns false when the mark is refused. */
  toggleAttacking(id) {
    const perm = this.getPermById(id);
    if (!perm) return false;
    if (!perm.traits) perm.traits = [];
    const isAttacking = perm.traits.includes('Attacking');
    if (!isAttacking && !_mayAttackState(this.getAllFinalStates().get(id))) return false;
    this._invalidate();
    if (isAttacking) {
      perm.traits = perm.traits.filter(t => t !== 'Attacking');
      delete perm.attackingPlayerId;
    } else {
      // Mutually exclusive with Blocking
      perm.traits = perm.traits.filter(t => t !== 'Blocking');
      perm.traits.push('Attacking');
    }
    this.syncCombat();
    return true;
  },

  /* Pair a creature with another (soulbond, CR 702.95), or with none (null). A creature is paired with one other at most, so both leave
     the pairs they were in. Who may be picked: getPairCandidates (cards-targeting.js). */
  setPaired(id, otherId) {
    const perm = this.getPermById(id), other = otherId ? this.getPermById(otherId) : null;
    if (!perm || perm === other) return;
    this._invalidate();
    for (const p of this.permanents) if ([id, otherId].includes(p.id) || [id, otherId || id].includes(p.pairedWith)) delete p.pairedWith;
    if (other) { perm.pairedWith = other.id; other.pairedWith = id; }
  },

  /* What a creature entered with under riot (CR 702.136a) or was cast for under blitz (702.152a) or unearth (702.84a) that another permanent gives ("Nontoken
     creatures you control have riot", Rhythm of the Wild; "Each creature spell you cast with mana value 4 or greater has blitz", Henzie): it
     keeps that when the other permanent is gone. A printed one is asked on the card's own row. Returns the choices there are to make,
     [{ key, label, on }]. */
  entryChoicesOf(permId) {
    const perm = this.getPermById(permId), states = this.getAllFinalStates(), st = states.get(permId);
    if (!perm || !st || !(st.types || []).includes('Creature')) return [];
    const on = perm.enteredWith || {}, own = perm.printedAbilities || [], out = [];
    const offer = (key, label, there) => { if (on[key] || (there && !own.some(a => _isAbilityNamed(a, key)))) out.push({ key, label, on: !!on[key] }); };
    offer('riot', 'Haste from riot', (st.abilities || []).some(a => _isAbilityNamed(a, 'riot')));
    offer('blitz', 'Cast for its blitz cost', !perm.isToken && [...states.values()].some(s => s.controller === st.controller && (s.abilities || []).some(a => {
      const m = a.match(/^Each creature spell you cast(?: with mana value (\d+) or greater)? has blitz\b/i);
      return m && (st.manaValue || 0) >= Number(m[1] || 0);
    })));
    // ("Each Sliver creature card in your graveyard has unearth {2}", Dregscape Sliver; "… in your graveyard that's a Cleric, …", Solemn Doomguide.)
    offer('unearth', 'Returned with unearth', !perm.isToken && [...states.values()].some(s => s.controller === st.controller && (s.abilities || []).some(a => {
      const m = a.match(/^Each (.+?) card in your graveyard( that's an? .+?)? has unearth\b/i), group = m && buildAppliesToFromText(m[1] + (m[2] || ''));
      return group && (!group.fn || group.fn(st, states, st.controller));
    })));
    return out;
  },
  setEntryChoice(permId, key, on) {
    const perm = this.getPermById(permId);
    if (!perm) return;
    this._invalidate();
    perm.enteredWith = { ...perm.enteredWith, [key]: !!on };
    if (!Object.values(perm.enteredWith).some(Boolean)) delete perm.enteredWith;
  },

  /* What happened to a permanent this turn, which the board does not record, as far as a card on it asks: "Creatures you control that entered
     this turn have double strike" (Deathleaper), "Each creature you control that you've put one or more +1/+1 counters on this turn has hexproof"
     (Kid Loki). A switch in its menu each (Conor, 2026-12-24), offered while such a line is there or the mark is on, and gone with the turn. */
  turnMarksOf(permId) {
    const perm = this.getPermById(permId), states = this.getAllFinalStates(), st = states.get(permId);
    if (!perm || !st) return [];
    const on = perm.turnMarks || {}, lines = [...states.values()].flatMap(s => s.abilities || []);
    return [['entered', 'Entered this turn', /\bthat entered(?: the battlefield)? this turn\b/i],
      ['counters', 'Got +1/+1 counters this turn', /\bthat you've put (?:one or more|an?) \+1\/\+1 counters? on this turn\b/i]]
      // (Not for a line that waits to be fired: its counters are put on by hand.)
      .filter(([key, , re]) => on[key] || lines.some(l => re.test(l) && !/^(?:when|whenever|at|if)\b|:/i.test(_stripAbilityWord(l))))
      .map(([key, label]) => ({ key, label, on: !!on[key] }));
  },
  setTurnMark(permId, key, on) {
    const perm = this.getPermById(permId);
    if (!perm) return;
    this._invalidate();
    perm.turnMarks = { ...perm.turnMarks, [key]: !!on };
    if (!Object.values(perm.turnMarks).some(Boolean)) delete perm.turnMarks;
  },

  /* Two creatures stay paired only while both are creatures on the battlefield under one player's control; once they are not, the pair is
     over (CR 702.95e). Run as the board is drawn, as syncCombat is. */
  syncPairs() {
    if (!this.permanents.some(p => p.pairedWith)) return false;
    const states = this.getAllFinalStates();
    const over = this.permanents.filter(p => p.pairedWith && (p.phasedOut || !_pairedState(states.get(p.id), states)
      || (this.getPermById(p.pairedWith) || {}).phasedOut));
    for (const p of over) delete p.pairedWith;
    if (over.length) this._invalidate();
    return over.length > 0;
  },

  /* Whose turn it is (one player at most; null for nobody's): the gameState flag "Your Turn".
     Combat that no longer holds is dropped (syncCombat). */
  turnPlayerId() { return (this.players.find(pl => pl.gameState && pl.gameState.isYourTurn) || {}).id || null; },
  setTurnPlayer(playerId) {
    // (With another turn, nothing has entered or been given counters this turn, and no ability has been used: setTurnMark, getActivateCount.)
    const was = this.turnPlayerId();
    if (was && was !== playerId) { for (const p of this.permanents) delete p.turnMarks; this.resetTriggerCounts(); }
    for (const pl of this.players) if (pl.gameState) pl.gameState.isYourTurn = !!playerId && pl.id === playerId;
    this._invalidate();
    this.syncCombat();
  },

  /* Drop combat marks the rules no longer allow (Conor, 2026-12-05): an attacker that is not a creature of the player whose turn it is, then
     a blocker that is not a creature, is its controller's own turn's, or whose controller nothing attacks. Run after anything that changes
     who attacks or whose turn it is, and as the board is drawn (_doRenderAll, ui-core.js): a creature whose controller changed leaves combat
     (Conor, 2026-12-21; CR 506.4). Never inside an evaluation, which may be of a board with an effect lifted out for a moment.
     Returns true when something was dropped. */
  syncCombat(opts) {
    let changed = false;
    let states = this.getAllFinalStates();
    if (opts && opts.fillOnly) {
      for (const p of this.permanents) {
        if (!(p.traits || []).includes('Blocking') || p.blockingId) continue;
        const first = this._attackersOnBlocker(p.id, states)[0];
        if (first) { p.blockingId = first; changed = true; }
      }
      if (changed) this._invalidate();
      return changed;
    }
    for (const p of this.permanents) {
      if (!(p.traits || []).includes('Attacking') || _mayAttackState(states.get(p.id))) continue;
      p.traits = p.traits.filter(t => t !== 'Attacking');
      delete p.attackingPlayerId;
      changed = true;
    }
    if (changed) { this._invalidate(); states = this.getAllFinalStates(); }
    let dropped = false;
    for (const p of this.permanents) {
      if (!(p.traits || []).includes('Blocking') || _mayBlockState(states.get(p.id), states)) continue;
      p.traits = p.traits.filter(t => t !== 'Blocking');
      delete p.blockingId;
      dropped = true;
    }
    if (dropped) { this._invalidate(); states = this.getAllFinalStates(); }
    // A blocker blocks one attacker on its controller (setBlockedAttacker); when that one is gone, the first other one.
    let moved = false;
    for (const p of this.permanents) {
      if (!(p.traits || []).includes('Blocking')) continue;
      const ok = this._attackersOnBlocker(p.id, states);
      if (ok.includes(p.blockingId)) continue;
      p.blockingId = ok[0];
      moved = true;
    }
    if (moved) this._invalidate();
    return changed || dropped || moved;
  },

  /* The attackers a blocker may block: those attacking its controller, in board order. */
  _attackersOnBlocker(id, states) {
    states = states || this.getAllFinalStates();
    const ctrl = _combatCtrl(states.get(id));
    return this.permanents.filter(q => {
      const st = states.get(q.id);
      return st && (st.traits || []).includes('Attacking') && _attackedPlayerId(st) === ctrl;
    }).map(q => q.id);
  },

  /* Which attacker a blocking creature blocks (the "Blocking …" pick on its card, Conor
     2026-12-05): one attacking its controller. Several may block the same attacker. */
  setBlockedAttacker(id, attackerId) {
    const perm = this.getPermById(id);
    if (!perm || !(perm.traits || []).includes('Blocking')) return false;
    if (!this._attackersOnBlocker(id).includes(attackerId)) return false;
    this._invalidate();
    perm.blockingId = attackerId;
    return true;
  },

  /* Which player an attacking creature is attacking (the pick on the card). Any player but
     its controller; anything else clears the pick, and the first other player is assumed. */
  setAttackingPlayer(id, playerId) {
    this._invalidate();
    const perm = this.getPermById(id);
    if (!perm) return;
    if (playerId && playerId !== (perm.controller || perm.owner) && this.getPlayer(playerId)) perm.attackingPlayerId = playerId;
    else delete perm.attackingPlayerId;
    // (A player no longer attacked has no blockers.)
    this.syncCombat();
  },

  /* How many times a creature has attacked this turn, typed by hand: the site keeps no history
     of combats (Moraug, Fury of Akoum: "+1/+0 for each time it has attacked this turn"). */
  setTimesAttacked(id, n) {
    this._invalidate();
    const perm = this.getPermById(id);
    if (!perm) return;
    if (n > 0) perm.timesAttackedThisTurn = n;
    else delete perm.timesAttackedThisTurn;
  },

  /* Toggle the 'Blocking' trait on a creature (mutually exclusive with 'Attacking'). Only a creature whose controller is being attacked,
     on another player's turn, may block (_mayBlockState); returns false when the mark is refused. */
  toggleBlocking(id) {
    const perm = this.getPermById(id);
    if (!perm) return false;
    if (!perm.traits) perm.traits = [];
    const isBlocking = perm.traits.includes('Blocking');
    let blocks = null;
    if (!isBlocking) {
      const states = this.getAllFinalStates();
      if (!_mayBlockState(states.get(id), states)) return false;
      blocks = this._attackersOnBlocker(id, states)[0];
    }
    this._invalidate();
    if (isBlocking) {
      perm.traits = perm.traits.filter(t => t !== 'Blocking');
      delete perm.blockingId;
    } else {
      // Mutually exclusive with Attacking (never both: a blocker is not the turn player's)
      perm.traits = perm.traits.filter(t => t !== 'Attacking');
      delete perm.attackingPlayerId;
      perm.traits.push('Blocking');
      // It blocks the first attacker on its controller until another is picked.
      perm.blockingId = blocks;
    }
    return true;
  },

  /* Turn a card face down as a 2/2 creature. mode: 'morph' (no abilities) | 'cloak' or 'disguise' (Ward 2) | 'manifest' (no abilities) | 'plain' (turned
     face down by a spell or ability, CR 701.34; `as` the characteristics it says the permanent has face down, { power, toughness, types,
     subtypes }, CR 708.2a). opts.timestamp: turned back up by undoing what turned it down, it keeps the one it had. */
  setFaceDown(id, mode, as, opts) {
    const perm = this.getPermById(id);
    if (!perm) return;
    // Every card of a merged permanent is turned over with it (CR 731.2). (A saved board says of each card how it is.)
    const merged = this._restoringBoard || (opts && opts.alone) ? [] : (this.getStack(id) || []).filter(x => x !== id && this.getPermById(x));
    for (const other of merged) {
      const p = this.getPermById(other);
      if (!!p.isFaceDown === !!perm.isFaceDown) this.setFaceDown(other, mode, as, { alone: true, timestamp: opts && opts.timestamp != null ? p.timestamp : undefined });
    }
    if (perm.isFaceDown) {
      perm.isFaceDown = false;
      perm.faceDownMode = null;
      perm.faceDownAs = null;
      perm.printedTypes = [...(perm._originalTypes || perm.printedTypes)];
      perm.printedSupertypes = [...(perm._originalSupertypes || perm.printedSupertypes)];
      perm.printedSubtypes = [...(perm._originalSubtypes || perm.printedSubtypes)];
      perm.printedPower = perm._originalPower !== undefined ? perm._originalPower : perm.printedPower;
      perm.printedToughness = perm._originalToughness !== undefined ? perm._originalToughness : perm.printedToughness;
      perm.printedAbilities = [...(perm._originalAbilities || perm.printedAbilities)];
      perm.printedColors = [...(perm._originalColors || perm.printedColors)];
      perm.oracleText = perm._originalOracleText || perm.oracleText;
      // Turning face up gives a new timestamp (CR 613.7f). A spell cast while it was face down still affects it (708.8).
      this._retime(perm, opts && opts.timestamp);
      this.effects = this.effects.filter(e => e.sourceId !== id);
      // (Of a card with two faces, the one it has up: Sage of Ancient Lore.)
      const card = perm.scryfallData ? _resolveCardFace(perm.scryfallData, perm.activeFaceIndex || 0) : { name: perm.name, oracle_text: perm.oracleText, type_line: '', colors: perm.printedColors };
      // (A Room has the text of its open doors.)
      if (perm.isRoom && perm.roomFaces) this._applyRoomLocks(perm);
      else {
        const read = parseCardEffects(perm, card);
        if (perm.isCloneToken) this._addTokenCopyEffect(perm, card.name, read);
        this.effects.push(...read);
        if (perm.enteredAsCopy) this._addEnteredCopy(perm);
      }
      // What was chosen as it entered is still chosen: written into the text again, as setXValue and a restore do (Vanquisher's Banner).
      if (_hasWrittenChoice(perm)) this._reparseWithChoices(perm);
      // A Clone turned face up is the copy it was (CR 708.10).
      const was = perm._copyWhileDown, copyEff = was && this.effects.find(e => e.sourceId === id && e.type === EFFECT_TYPE.COPY);
      if (copyEff) { copyEff.params.copySource = was.card; if (was.of) copyEff.params._copyTargetPermId = was.of; }
      delete perm._copyWhileDown;
      // Its counters stay on it (they were removed with its other effects).
      this._syncCounterEffects(id);
    } else {
      // Turned face up again it has its front face up (CR 712.12a).
      if (_isDoubleFaced(perm) && perm.activeFaceIndex) this.flipCard(id);
      const ownCopy = this.effects.find(e => e.sourceId === id && e.type === EFFECT_TYPE.COPY && e.params && e.params.copySource && !e._fromCopy);
      // (Vesuvan Shapeshifter is a copy only "until this creature is turned face down"; turned up it chooses again.)
      if (ownCopy && !/^as this creature enters or is turned face up, you may choose\b/im.test(perm.oracleText || '')) perm._copyWhileDown = { card: ownCopy.params.copySource, of: ownCopy.params._copyTargetPermId || null };
      perm._originalTypes = [...perm.printedTypes];
      perm._originalSupertypes = [...(perm.printedSupertypes || [])];
      perm._originalSubtypes = [...(perm.printedSubtypes || [])];
      perm._originalPower = perm.printedPower;
      perm._originalToughness = perm.printedToughness;
      perm._originalAbilities = [...(perm.printedAbilities || [])];
      perm._originalColors = [...(perm.printedColors || [])];
      perm._originalOracleText = perm.oracleText;
      perm.isFaceDown = true;
      perm.faceDownMode = mode;
      perm.printedTypes = ['Creature'];
      perm.printedSupertypes = [];
      perm.printedSubtypes = [];
      perm.printedPower = 2;
      perm.printedToughness = 2;
      perm.printedColors = [];
      perm.faceDownAs = as || null;
      if (as) {
        perm.printedTypes = (as.types || ['Creature']).slice();
        perm.printedSubtypes = (as.subtypes || []).slice();
        perm.printedPower = as.power;
        perm.printedToughness = as.toughness;
      }
      if (mode === 'cloak' || mode === 'disguise') {   // (CR 701.58a, 702.168a)
        perm.printedAbilities = ['Ward {2}'];
        perm.oracleText = 'Ward {2}';
      } else {
        // (A face-down Forest has its type's mana ability: CR 305.6.)
        perm.printedAbilities = [];
        _addIntrinsicLandMana(perm.printedAbilities, perm.printedSubtypes);
        perm.oracleText = '';
      }
      this.effects = this.effects.filter(e => e.sourceId !== id);
      const fakeCard = { name: perm.name, oracle_text: perm.oracleText, type_line: 'Creature', colors: [], cmc: 0 };
      // (Nor has it levels, chapters or station symbols: The Seriema kept its "7+ | Flying", CR 708.2a.)
      const cards = {};
      for (const k of ['_classLevelThresholds', '_levelerData', '_spacecraftData', '_sideData', '_sagaChapterThresholds']) { cards[k] = perm[k]; perm[k] = undefined; }
      const newEffects = parseCardEffects(perm, fakeCard);
      for (const k of Object.keys(cards)) if (cards[k] !== undefined) perm[k] = cards[k]; else delete perm[k];
      this.effects.push(...newEffects);
      // No Equipment, Fortification or Aura any more, it is on nothing, and the row of the ability that attached it goes (a save put it back on).
      if (!this._restoringBoard) this.unattach(id);
      // A face-down permanent keeps its counters (Grizzly Bears with a +1/+1 counter, turned face down, is a 3/3): removed with its effects, re-synced.
      this._syncCounterEffects(id);
    }
    this._invalidate();
    this.evaluate();
  },

  reorderTimestamps(orderedIds) {
    // (A row moved since it came, _retime, still came after the same rows.)
    const rows = orderedIds.map(id => this.getPermById(id)), was = rows.map(p => p && p.timestamp);
    for (const p of rows) if (p && p._arrived != null) p._arrived = Math.max(0, ...was.map((ts, i) => ts != null && rows[i] !== p && ts < p._arrived ? i + 1 : 0)) + 0.5;
    for (let i = 0; i < orderedIds.length; i++) {
      const perm = this.getPermById(orderedIds[i]);
      if (!perm) continue;
      if (perm._attach) perm._attach = perm._attach.map(({ ts, ...r }) => r);
      for (const e of this.effects) if (e.sourceId === perm.id) e.timestamp = perm._arrived != null && e.type === EFFECT_TYPE.COPY && e.selfTarget ? perm._arrived : i + 1;
      perm.timestamp = i + 1;
    }
    this._reorderChapters(rows, was);
    this.updateLabels();
  },

  /* Give a permanent a new timestamp, its row in the timestamp list with it (an Aura, Equipment or Fortification each time it becomes attached, CR
     613.7e). What it had as it came stays noted: a spell cast before it moved had it before its eyes all the same (_cameBefore). What made it a
     copy keeps its moment, whatever the Aura it is now is moved to (CR 707.2b). With an older `ts` it goes back to where it was. */
  _retime(perm, ts) {
    if (perm._arrived == null) perm._arrived = perm.timestamp;
    const copied = this.effects.find(e => e.sourceId === perm.id && e.type === EFFECT_TYPE.COPY && e.selfTarget);
    perm.timestamp = ts != null ? ts : this.nextTimestamp++;
    if (perm.timestamp <= perm._arrived) perm._arrived = null;
    for (const e of this.effects) if (e.sourceId === perm.id && !e._isCounterEffect && e !== copied) e.timestamp = perm.timestamp;
    this._invalidate();
  },
  /* Is this permanent of the kind that is attached to others: an Aura, Equipment or Fortification, or bestowed, or a Licid? */
  _attaches(perm) {
    if (!perm || perm.isSpell || perm.isManualEffect || perm.isEmblem) return false;
    const now = (this.getAllFinalStates().get(perm.id) || {}).subtypes || [], own = perm._copied ? perm._copied.card.subtypes : perm.printedSubtypes || [];
    return [...now, ...own].some(s => ATTACHING_SUBTYPES.includes(s)) || this.bestowTargets.has(perm.id) || this.effects.some(e => e.sourceId === perm.id && e._isAttachHolder);
  },
  /* An attachment goes from `host` (null: none) to `target`. An Aura is put onto the battlefield attached, so its first pick, among what was there
     before it, is where it entered and moves no row; `moved` is for one a spell or ability attaches. */
  _retimeAttachment(perm, host, target, moved) {
    if (this._restoringBoard || !target || host === target.id || !this._attaches(perm)) return;
    const entered = !moved && !host && _cameBefore(target, perm) && !((this.getAllFinalStates().get(perm.id) || {}).subtypes || perm.printedSubtypes || []).some(s => s !== 'Aura' && ATTACHING_SUBTYPES.includes(s));
    if (!entered) this._retime(perm);
  },

  /* Assign unique letter labels (A, B, …, Z, AA, AB, …) to permanents that share a name (others get null). Called after any
     add/remove/reorder — AFTER parsing, so labels never influence the parser. Labels are display-only identifiers. */
  /* As the board is drawn: a permanent another player took may share its name with one of theirs. */
  syncLabels() {
    const was = this.permanents.map(p => p.label);
    this.getAllFinalStates();   // (Writes each permanent's controller on it.)
    this._setLabels();
    if (this.permanents.some((p, i) => p.label !== was[i])) this._invalidate();
  },

  updateLabels() {
    this._invalidate();
    this._setLabels();
  },

  _setLabels() {
    // Group by controller + name so different players' same-named permanents are not labeled unnecessarily
    const nameGroups = new Map();
    for (const p of this.permanents) {
      const key = (p.controller || p.owner || 'player_0') + '::' + _permEffectiveBaseName(p);
      if (!nameGroups.has(key)) nameGroups.set(key, []);
      nameGroups.get(key).push(p);
    }
    for (const [, group] of nameGroups) {
      if (group.length <= 1) group[0].label = null;
      else [...group].sort((a, b) => _cameAt(a) - _cameAt(b)).forEach((p, i) => { p.label = _permLabelString(i); });
    }
  },

  /* A spell's or ability's effect has the timestamp of its row whenever its target is picked (CR 613.7b); an Aura or Equipment put on another
     permanent gets a new one, and its row goes with it (_retimeAttachment; `moved`: attached by a spell or ability). */
  setTarget(effectSourceId, targetPermId, moved) {
    this._invalidate();
    // Validate attachment restriction before setting target
    // (Not on a saved board: what the Aura is on may be a creature only through the Aura itself, Darksteel Mutation on a land once animated.)
    if (targetPermId && !this._restoringTargets) {
      const auraR = (_enchantOf(this.getPermById(effectSourceId), this.getAllFinalStates().get(effectSourceId)) || {}).types;
      const isEquipment = this.effects.some(e => e.sourceId === effectSourceId && e.requiresCreatureTarget);

      // CR 704.5p: Equipment that is currently a creature cannot equip unless it has reconfigure.
      if (isEquipment) {
        const finalStates = this.getAllFinalStates();
        const sourcePerm = this.getPermById(effectSourceId);
        const sourceFs = finalStates.get(effectSourceId);
        const sourceTypes = sourceFs ? (sourceFs.types || []) : (sourcePerm?.printedTypes || []);
        if (sourceTypes.includes('Creature')) {
          const sourceAbilities = sourceFs ? (sourceFs.abilities || []) : [];
          const hasReconfigure = sourceAbilities.some(a => /\breconfigure\b/i.test(a));
          if (!hasReconfigure) {
            if (typeof _showSBAToast === 'function') _showSBAToast('This Equipment is currently a creature and cannot equip another creature. (Rule 704.5p: If a creature is attached to an object or player, it becomes unattached and remains on the battlefield.)');
            return; // block equip
          }
        }
      }

      // A dual Aura+Equipment accepts the target if it satisfies either restriction; a pure one, its single check.
      const finalStates = this.getAllFinalStates();
      const target = this.getPermById(targetPermId);
      if (target) {
        const fs = finalStates.get(targetPermId);
        const tState = fs
          ? { types: fs.types || [], supertypes: fs.supertypes || [], subtypes: fs.subtypes || [], colors: fs.colors || [], isAllCreatureTypes: fs.isAllCreatureTypes }
          : { types: target.printedTypes || [], supertypes: target.printedSupertypes || [], subtypes: target.printedSubtypes || [] };
        const validAsAura = !auraR || auraR(tState);
        const validAsEquip = !isEquipment || tState.types.includes('Creature') || _equipMayBeOnNonCreature(this.getPermById(effectSourceId), tState.types);
        if (auraR && isEquipment ? !validAsAura && !validAsEquip : !validAsAura || !validAsEquip) return;
      }
    }
    // (An Aura on a graveyard card is moved off it: Animate Dead — setGraveyardEnchant.)
    { const sp = this.getPermById(effectSourceId); if (sp && sp._graveyardEnchant) sp._graveyardEnchant = null; }
    const row = this.getPermById(effectSourceId);
    if (row && targetPermId) this._retimeAttachment(row, this._attachedTargetOf(effectSourceId), this.getPermById(targetPermId), moved);
    const hasModalTargets = this.effects.some(e => e.sourceId === effectSourceId && e.modalModeIndex !== undefined);
    // "This creature and another target creature each get +1/+0" (Deadly Dancer): the half pinned to the source (_sourceHalf) stays; only the other follows the choice.
    this.effects.forEach(e => {
      if (e.sourceId === effectSourceId && e.scope === 'targeted') {
        if (hasModalTargets && e.modalModeIndex !== undefined && e.disabled) return;
        if (e._targetSlot !== undefined) return; // slotted effects use setSlottedTarget
        if (e._sourceHalf && e._autoTargetSource) return;
        if (e._followsCopyTarget) return;
        // (A copy keeps the moment it became one, whatever the Aura it is now is moved to: CR 613.7, 707.2b.)
        if (e.type === EFFECT_TYPE.COPY && e.selfTarget) return;
        e.targetId = targetPermId;
        if (row) e.timestamp = row.timestamp;
      }
    });
    // "All Equipment that were attached to it" (Murderous Spoils): note what is attached to the target now; it is about to leave.
    if (targetPermId) {
      for (const e of this.effects) {
        if (e.sourceId === effectSourceId && e.params && e.params.attachedToTarget) e.params.attachedIds = this._attachedTo(targetPermId);
      }
    }
    // The validation above re-cached state with the old targetId: re-invalidate so callers get a fresh evaluation after the mutation.
    this._invalidate();
    this._applyFiredMarkers(effectSourceId, true);
  },

  /* What an Aura or Equipment is attached to: the target of its own targeted effects. */
  _attachedTargetOf(permId) {
    if (this.getBestowTarget(permId)) return this.getBestowTarget(permId);
    const own = this.effects.filter(e => e.sourceId === permId && e.scope === 'targeted' && !e.selfTarget && !e._isCounterEffect);
    const e = own.find(x => x.targetId && !x._isEquipTargetEff) || own.find(x => x.targetId);
    return e ? e.targetId : null;
  },

  /* Apply a source's fired attach (withAttach) / face / phase markers once its targets change. */
  _applyFiredMarkers(sourceId, withAttach) {
    const has = (marker) => this.effects.some(e => e.sourceId === sourceId && e[marker]);
    if (withAttach && has('_attachMarker')) this._applyFiredAttach(sourceId);
    if (has('_faceMarker')) this._applyFiredFace(sourceId);
    if (has('_phaseMarker')) this._applyFiredPhase(sourceId);
  },

  /* Attach an Aura or Equipment to a permanent (or, with null, unattach it), as its own attach picker or the Equip pop-up does;
     setTarget turns away a target it cannot be attached to. */
  _attachPermTo(permId, targetId) {
    // (A creature cast bestowed is an Aura on what it is bestowed on: applyBestow.)
    if (targetId && this.getBestowTarget(permId)) { this.applyBestow(permId, targetId, true); return; }
    // (An Equipment with no targeted effect of its own is attached through its tracker.)
    const perm = this.getPermById(permId);
    if (targetId && perm && (perm._copied ? perm._copied.card.subtypes : perm.printedSubtypes || []).includes('Equipment') &&
        !this.effects.some(e => e.sourceId === permId && e.scope === 'targeted' && !e.selfTarget && !e._isCounterEffect)) {
      this._ensureEquipTracker(permId);
    }
    this.setTarget(permId, targetId || null, true);
  },

  /* What a fired ability's or spell's _attachMarker effects attach, and to what, as picked now: { whats, what, to, mark } (what: the first of
     whats, the only one unless "any number of" or "all"; mark: the marker that picks the Auras and Equipment, if one does), or null. */
  _firedAttachPicks(pseudo) {
    const marks = this.effects.filter(e => e.sourceId === pseudo.id && e._attachMarker);
    if (!marks.length) return null;
    const mark = marks.find(e => e._attachMarker === 'attachment') || null;
    const toEff = marks.find(e => e._attachMarker === 'attach');
    let to = null;
    if (toEff) to = toEff._attachGroup ? _attachGroupMember(pseudo, toEff) : toEff.targetId;
    // ("Attach it to this creature" — Ogre Geargrabber: the source is what it is attached to.)
    else if (mark && mark._attachToSource) to = pseudo.abilitySourceId;
    // ("Whenever enchanted creature attacks or blocks, attach … to it" — Super-Soldier Serum: noted as it was fired.)
    else if (mark && mark._attachToHost) to = pseudo._attachHost;
    // ("Target creature gets +2/+2 …. You may attach an Equipment you control to it" — Resolute Strike: the target named before.)
    else if (mark && mark._attachToPick) {
      const named = this.effects.filter(e => e.sourceId === pseudo.id && e.scope === 'targeted' && !e.selfTarget && !e._attachMarker && e.targetId && !(e._oraclePos > mark._oraclePos));
      to = named.length ? named[named.length - 1].targetId : null;
    }
    // ("Attach all Auras enchanting target permanent to …" — Glamer Spinners: the permanent they are on, or were on before this moved them.)
    const fromEff = marks.find(e => e._attachMarker === 'from');
    if (fromEff) {
      const moved = pseudo._attach || [], kinds = fromEff._attachKinds;
      const whats = !fromEff.targetId ? [] : this.permanents.filter(p => _isPermanent(p) && _cameBefore(p, pseudo) && (p.printedSubtypes || []).some(t => kinds.includes(t)) &&
        ((moved.find(r => r.what === p.id) || {}).prev || this._attachedTargetOf(p.id)) === fromEff.targetId).map(p => p.id);
      return { whats, what: whats[0] || null, to: (fromEff._attachToSource ? pseudo.abilitySourceId : to) || null, mark: fromEff };
    }
    const whats = !mark ? [pseudo.abilitySourceId] : mark._attachAll ? _attachAllMembers(pseudo, mark)
      : mark._attachMany ? (mark.targetIds || []).filter(id => id && this.getPermById(id)) : [mark.targetId].filter(Boolean);
    return { whats, what: whats[0] || null, to: to || null, mark };
  },

  /* For the ability's row: why an Aura or Equipment picked was not attached, or null. Of several, each reason with those it is about. */
  attachNote(permId) {
    const pseudo = this.getPermById(permId);
    const picks = pseudo && (pseudo.isManualEffect || pseudo.isSpell) ? this._firedAttachPicks(pseudo) : null;
    if (!picks || !picks.mark || !picks.to) return null;
    if (picks.mark._attachOnlyEquipment && !_isEquipmentNow(picks.what)) return null;
    // ("If that creature is attacking" — Battlefield Improvisation: said before anything is picked, as nothing is offered.)
    if (picks.mark._attachMany && picks.mark._attachIf && !_attachIfMet(pseudo, picks)) return `Not attached: ${_attachIfUnmet(picks)}.`;
    const made = pseudo._attach || [];
    const left = picks.whats.filter(id => id !== picks.to && !made.some(r => r.what === id) && this._attachedTargetOf(id) !== picks.to);
    const reasons = new Map();
    const states = this.getAllFinalStates();
    for (const id of left) {
      const why = _whyNotAttached(pseudo, picks, id);
      if (why) reasons.set(why, [...(reasons.get(why) || []), _stateName(states.get(id), this.getPermById(id))]);
    }
    if (!reasons.size) return null;
    if (picks.whats.length === 1) return `Not attached: ${[...reasons.keys()][0]}.`;
    return `Not attached: ${[...reasons].map(([why, names]) => why.startsWith(names[0] + ' ') ? why : `${names.join(', ')} (${why})`).join('; ')}.`;
  },

  /* "Attach up to one target Equipment to her. Then … gets +X/+0 …, where X is Amy Rose's power" (_attachX, noted as it is fired): X is read
     once, after the Equipment goes on. What attaching it changed is added to the power as it was fired, so what happens to her later does
     not count. Written into the effect and the text, as X was when fired, so a save has it. */
  _readAttachX(pseudo, change) {
    const x = pseudo._attachX, now = Math.max(0, x.fired + change);
    if (now === x.now) return;
    const words = (n) => `+${x.p ? n : 0}/+${x.t ? n : 0}`;
    const swap = (s) => typeof s === 'string' ? s.replace(words(x.now), words(now)) : s;
    for (const e of this.effects) {
      if (e.sourceId !== pseudo.id || e.type !== EFFECT_TYPE.MODIFY_PT || e._attachMarker) continue;
      if (x.p) e.params.power = now;
      if (x.t) e.params.toughness = now;
      e.desc = swap(e.desc);
    }
    pseudo.oracleText = swap(pseudo.oracleText);
    x.now = now;
    this._invalidate();
  },

  /* Whether what a fired ability's marker waits for has been answered Yes, when it is a toggle. */
  _askedYes(marker) {
    const cond = marker.asLongAsCondition;
    return !cond || !cond._toggle || !!cond(this.getAllFinalStates().get(marker.sourceId) || {}, this.getAllFinalStates());
  },
  /* A fired "attach … to target …" (the _attachMarker effects of cards-parser.js): once its targets are picked each Aura or Equipment (the
     ability's source, or those picked, in that order) is attached, and what it was attached to before is kept on the ability: pseudo._attach,
     a record { what, to, prev } each. A new pick first undoes the attachments it no longer makes, if they still stand; so does removing the
     ability (removePermanent). */
  _applyFiredAttach(pseudoId) {
    const pseudo = this.getPermById(pseudoId);
    if (!pseudo || this._restoringTargets) return;
    const picks = this._firedAttachPicks(pseudo);
    if (!picks) return;
    const { whats, mark } = picks;
    // ("…, if the gift was promised, attach this Equipment to target creature you control": Starforged Sword.)
    const to = this.effects.some(e => e.sourceId === pseudoId && e._attachMarker && !e.disabled && !this._askedYes(e)) ? null : picks.to;
    const stat = () => { const fs = pseudo._attachX && this.getAllFinalStates().get(pseudo.abilitySourceId); return (fs && fs[pseudo._attachX.key]) || 0; };
    if (this._undoFiredAttach(pseudo, r => r.to !== to || !whats.includes(r.what)) && pseudo._attachX) this._readAttachX(pseudo, 0);
    if (!to) return;
    for (const what of whats) {
      if (what === to || (pseudo._attach || []).some(r => r.what === what) || !this.getPermById(what)) continue;
      const prev = this._attachedTargetOf(what);
      if (prev === to) continue;
      // A picked Aura or Equipment that can't go there stays where it is (CR 701.3b): attachNote says why.
      if (mark && _whyNotAttached(pseudo, picks, what)) continue;
      const was = stat(), ts = this.getPermById(what).timestamp;
      this._attachPermTo(what, to);
      if (this._attachedTargetOf(what) !== to) continue;
      pseudo._attach = [...(pseudo._attach || []), { what, to, prev: prev || null, ts }];
      if (pseudo._attachX) this._readAttachX(pseudo, stat() - was);
    }
  },
  /* Take back the attachments a fired ability made (those `which` picks, or all), the last first. Returns whether there were any. */
  _undoFiredAttach(pseudo, which) {
    const undo = ((pseudo && pseudo._attach) || []).filter(r => !which || which(r));
    if (!undo.length) return false;
    const kept = pseudo._attach.filter(r => !undo.includes(r));
    pseudo._attach = kept.length ? kept : null;
    for (const r of undo.reverse()) {
      if (!this.getPermById(r.what) || this._attachedTargetOf(r.what) !== r.to) continue;
      this._attachPermTo(r.what, r.prev && this.getPermById(r.prev) ? r.prev : null);
      if (r.ts != null) this._retime(this.getPermById(r.what), r.ts);
    }
    return true;
  },

  /* A fired "turn target … face down / up" (the _faceMarker effects of cards-parser.js): each picked target is turned, and what was done is
     kept on the ability (pseudo._face: one record per target, with its timestamp before and, for face up, how it was face down). A target no
     longer picked, or a mode switched off, is turned back if it is still as the ability left it; so is every target when the ability is
     removed (removePermanent). Face down, a creature with morph or megamorph is a morph; any other a plain face-down 2/2, or what the text
     says it is (faceDownAs). */
  _applyFiredFace(pseudoId) {
    const pseudo = this.getPermById(pseudoId);
    if (!pseudo || this._restoringTargets) return;
    const marks = this.effects.filter(e => e.sourceId === pseudoId && e._faceMarker && !e.disabled && this._askedYes(e));
    const wanted = new Map();
    for (const m of marks) for (const t of [m.targetId, ...(m.targetIds || [])]) if (t && this.getPermById(t) && !wanted.has(t)) wanted.set(t, m);
    const keep = [];
    for (const rec of pseudo._face || []) {
      const m = wanted.get(rec.id);
      if (m && m._faceMarker === rec.dir) keep.push(rec); else this._undoFaceRecord(rec);
    }
    for (const [tid, m] of wanted) {
      if (keep.some(r => r.id === tid)) continue;
      const perm = this.getPermById(tid);
      if (m._faceMarker === 'down' && !perm.isFaceDown && !this.turnStop(tid, 'down')) {
        const ts = perm.timestamp;
        const morph = (perm.printedAbilities || []).some(a => /^(?:morph|megamorph)\b/i.test(String(a)));
        this.setFaceDown(tid, morph ? 'morph' : 'plain', m.faceDownAs || null);
        if (perm.isFaceDown) keep.push({ id: tid, dir: 'down', ts });
      } else if (m._faceMarker === 'up' && perm.isFaceDown && !this.turnStop(tid, 'up')) {
        const rec = { id: tid, dir: 'up', ts: perm.timestamp, mode: perm.faceDownMode || 'morph', as: perm.faceDownAs || null };
        this.setFaceDown(tid);
        if (!perm.isFaceDown) keep.push(rec);
      }
    }
    pseudo._face = keep.length ? keep : null;
  },
  /* Why a picked target stayed face up, for the row (Cyber Conversion on Delver of Secrets). Null when none did. */
  faceNote(permId) {
    const names = new Set();
    for (const m of this.effects) {
      if (m.sourceId !== permId || m._faceMarker !== 'down' || m.disabled) continue;
      for (const t of [m.targetId, ...(m.targetIds || [])]) {
        const perm = t && this.getPermById(t);
        if (perm && !perm.isFaceDown && this.turnStop(t, 'down')) names.add(_stateName(this.getAllFinalStates().get(t), perm));
      }
    }
    return names.size ? `Not turned face down: ${[...names].join(', ')} (a double-faced card can't be).` : null;
  },
  _undoFaceRecord(rec) {
    const perm = rec && this.getPermById(rec.id);
    if (!perm) return;
    if (rec.dir === 'down' && perm.isFaceDown) this.setFaceDown(rec.id, null, null, { timestamp: rec.ts });
    else if (rec.dir === 'up' && !perm.isFaceDown) { this._retime(perm, rec.ts); this.setFaceDown(rec.id, rec.mode, rec.as); }
  },

  /* Phasing (CR 702.26). A phased-out permanent is treated as though it doesn't exist (_evaluateBoard, _isPermanent); it keeps its counters,
     tapped state and timestamp, and phasing in is not entering the battlefield (CR 702.26d). Auras and Equipment attached to it phase out
     with it, "indirectly" (CR 702.26g: phasedOutWith), and phase in only with it (CR 702.26h). `by` is the fired ability that phased it out
     (_applyFiredPhase): that ability's picker keeps listing it. */
  setPhasedOut(id, out, by) {
    const perm = this.getPermById(id);
    if (!perm || perm.isManualEffect || perm.isSpell || perm.isEmblem || perm.isZoneCard) return;
    if (!!perm.phasedOut === !!out) return;
    this._invalidate();
    // A merged permanent phases as one object, with every card in it (CR 731.2).
    const merged = this._restoringBoard ? [] : (this.getStack(id) || []).filter(x => x !== id);
    if (out) {
      const attached = this._attachedTo(id);
      perm.phasedOut = true;
      perm.phasedOutBy = by || null;
      perm.phasedOutWith = null;
      for (const other of merged) this.setPhasedOut(other, true, by);
      for (const aid of attached) {
        const a = this.getPermById(aid);
        if (!a || a.phasedOut) continue;
        this.setPhasedOut(aid, true);
        a.phasedOutWith = id;
      }
    } else {
      perm.phasedOut = false;
      perm.phasedOutBy = null;
      perm.phasedOutWith = null;
      for (const other of merged) this.setPhasedOut(other, false);
      for (const a of [...this.permanents]) if (a.phasedOut && a.phasedOutWith === id) this.setPhasedOut(a.id, false);
    }
    this._invalidate();
  },

  /* Phase out several permanents at once. One attached to another of them phases out with it, indirectly (CR 702.26g), so what is attached
     to nothing in the list goes first and takes its Auras and Equipment along. */
  _phaseOutTogether(ids, by) {
    const attached = new Set();
    for (const id of ids) for (const aid of this._attachedTo(id)) attached.add(aid);
    for (const id of ids) if (!attached.has(id)) this.setPhasedOut(id, true, by);
    for (const id of ids) if (attached.has(id)) this.setPhasedOut(id, true, by);
  },

  /* What stops a phased-out permanent phasing in now, { by }, or null: a permanent with "Permanents can't phase in" (Disciple of Caelus Nin,
     The City on the Edge of Forever's Human token), read from the abilities it has now, or "It can't phase in for as long as …" (The
     Pandorica, The Phasing of Zhalfir). A phased-out permanent has no state, so that rule is kept on the marker that phased it out. */
  phaseInStop(permId) {
    const perm = this.getPermById(permId);
    if (!perm || !perm.phasedOut) return null;
    const now = this.getAllFinalStates();
    const holder = this.permanents.find(p => !p.phasedOut && _isPermanent(p) &&
      ((now.get(p.id) || {}).abilities || []).some(a => /^permanents can['’]t phase in\.?$/i.test(String(a).trim())));
    if (holder) return { by: holder.name + (holder.label ? ' ' + holder.label : '') };
    if (!perm.phasedOutBy) return null;
    const m = this.effects.find(e => e._cantPhaseIn && !e.disabled && e.sourceId === perm.phasedOutBy && (e._phaseWho === 'group' || e.targetId === permId || (e.targetIds || []).includes(permId)));
    if (!m) return null;
    const src = this.getPermById(m.sourceId), states = this.getAllFinalStates();
    if (!m._cantPhaseIn(states.get(src.abilitySourceId || src.id) || {}, states)) return null;
    const card = this.getPermById(src.abilitySourceId) || src;
    return { by: card.name + (card.label ? ' ' + card.label : '') };
  },
  /* The player's own Phase out / Phase in, whatever phaseInStop says (againstRules). */
  togglePhased(id) {
    const perm = this.getPermById(id);
    if (!perm) return false;
    this.setPhasedOut(id, !perm.phasedOut);
    return true;
  },

  /* A fired "target … phases out" (the _phaseMarker effects of cards-parser.js): each picked target phases out, marked as this ability's
     (phasedOutBy). A target no longer picked, or a mode switched off, phases back in, as does every target when the ability is removed
     (removePermanent). Restoring a board phases nothing: the flags are saved on the permanents. */
  _applyFiredPhase(pseudoId) {
    const pseudo = this.getPermById(pseudoId);
    if (!pseudo || this._restoringTargets || this._restoringBoard) return;
    const wanted = new Set();
    const markers = this.effects.filter(m => m.sourceId === pseudoId && m._phaseMarker && !m.disabled);
    // A marker behind a condition ("If this spell was kicked, …", "If that permanent is black, exile it instead", "unless you pay {U}{U}")
    // is judged as the engine judges the effect it stands for: its toggle, or the target as the spell resolved.
    let states = null;
    const holds = (m, id) => {
      if (!m.asLongAsCondition) return true;
      states = states || this.getAllFinalStates();
      const perm = id && this.getPermById(id);
      if (m.asLongAsCondition._toggle || !perm) return !!m.asLongAsCondition(states.get(pseudoId) || {}, states);
      return effectAppliesToPerm(Object.assign({}, m, { _phaseMarker: false }), states.get(id), perm, id, states);
    };
    for (const m of markers) {
      if (m._phaseWho) continue;
      let picks = [...new Set([m.targetId, ...(m.targetIds || [])])].filter(t => t && this.getPermById(t));
      // (A Saga's: one for each of the line's chapters its lore counters have reached.)
      if (m._phaseChapters) picks = picks.slice(0, m._phaseChapters.filter(n => this.chapterReached(pseudoId, [n])).length);
      for (const t of picks) if (holds(m, t)) wanted.add(t);
    }
    // The card itself, what it is attached to, or a group: who that is was worked out as the ability resolved (pseudo._phaseGroup), and
    // again only when what decides it changes (a toggle, the player picked for "target player controls").
    const others = markers.filter(m => m._phaseWho && !m._phaseChapters && holds(m, null));
    const sig = JSON.stringify(others.map(m => [m.id, m._targetPlayerId || m._targetOpponentPlayerId || null]));
    if (pseudo._phaseGroup && pseudo._phaseGroup.sig === null) pseudo._phaseGroup.sig = sig;
    if (others.length || pseudo.isManualEffect || pseudo.isSpell ? !pseudo._phaseGroup || pseudo._phaseGroup.sig !== sig : false) {
      for (const id of (pseudo._phaseGroup && pseudo._phaseGroup.ids) || []) {
        const p = this.getPermById(id);
        if (p && p.phasedOut && p.phasedOutBy === pseudoId) this.setPhasedOut(id, false);
      }
      const ids = [];
      if (others.length) {
        states = this.getAllFinalStates();
        const present = (p) => p && !p.phasedOut && _isPermanent(p) && p.id !== pseudoId;
        const srcId = pseudo.abilitySourceId || null;
        for (const m of others) {
          if (m._phaseWho === 'source') {
            const src = srcId && this.getPermById(srcId);
            if (present(src)) ids.push(srcId);
          } else if (m._phaseWho === 'attached') {
            // (Equipped / enchanted creature: the source's own target, CR 301.5 / 303.4.)
            const att = srcId && this.effects.find(e => e.sourceId === srcId && e.scope === 'targeted' && !e.selfTarget && e.targetId && e.targetId !== srcId);
            const host = att && this.getPermById(att.targetId);
            if (present(host)) ids.push(host.id);
          } else {
            const probe = Object.assign({}, m, { _phaseMarker: false, asLongAsCondition: null });
            for (const p of this.permanents) {
              if (!present(p) || !states.get(p.id)) continue;
              if (effectAppliesToPerm(probe, states.get(p.id), p, p.id, states)) ids.push(p.id);
            }
          }
        }
      }
      pseudo._phaseGroup = { sig, ids: [...new Set(ids)] };
    }
    for (const id of (pseudo._phaseGroup || { ids: [] }).ids) if (this.getPermById(id)) wanted.add(id);
    // (What a chapter phased out as a group is _applyChapterPhase's.)
    const byChapter = new Set((pseudo._phasedChapters || []).flatMap(r => r.ids));
    for (const p of [...this.permanents]) if (p.phasedOut && p.phasedOutBy === pseudoId && !wanted.has(p.id) && !byChapter.has(p.id)) this.setPhasedOut(p.id, false);
    this._phaseOutTogether([...wanted], pseudoId);
  },

  /* A Saga's chapter that phases a group out ("I — All artifacts and creatures phase out." - The City on the Edge of Forever): done once, as
     its lore counter is put on (`had`: how many there were before), and noted on the Saga (saga._phasedChapters, [{ chapter, ids }], saved
     with the board), so a later counter phases out nothing again that has phased in since. Taking the lore counter off again phases them in.
     The chapters are those it has as the board is evaluated (_chapterPhases), so a copy of the Saga does them (Copy Enchantment). */
  _applyChapterPhase(saga, had) {
    const lore = (saga.counters || {}).lore || 0;
    const past = saga._phasedChapters || [];
    const kept = past.filter(r => r.chapter <= lore);
    if (kept.length < past.length) {
      saga._phasedChapters = kept;
      const still = new Set(kept.flatMap(r => r.ids));
      for (const id of past.filter(r => r.chapter > lore).flatMap(r => r.ids)) {
        const p = this.getPermById(id);
        if (p && p.phasedOut && p.phasedOutBy === saga.id && !still.has(id)) this.setPhasedOut(id, false);
      }
    }
    for (let chapter = had + 1; chapter <= lore; chapter++) {
      if (this.chapterMissed(saga.id, chapter)) continue;
      const states = this.getAllFinalStates();
      const ids = new Set();
      for (const m of this._chapterPhases || []) {
        if (m.sourceId !== saga.id || !m._phaseChapters.includes(chapter)) continue;
        const probe = Object.assign({}, m, { _phaseMarker: false, asLongAsCondition: null });
        for (const p of this.permanents) {
          if (!p.phasedOut && _isPermanent(p) && states.get(p.id) && effectAppliesToPerm(probe, states.get(p.id), p, p.id, states)) ids.add(p.id);
        }
      }
      if (!ids.size) continue;
      saga._phasedChapters = [...(saga._phasedChapters || []), { chapter, ids: [...ids] }];
      this._phaseOutTogether([...ids], saga.id);
    }
  },

  /* Ids of the permanents attached to this one: Auras, Equipment and bestowed cards whose own target it is. */
  _attachedTo(permId) {
    const ids = new Set();
    for (const e of this.effects) {
      // (A Saga is attached to nothing: that is what its chapter targets.)
      if (e.scope !== 'targeted' || e.selfTarget || e.targetId !== permId || e.sourceId === permId || _chaptersOfEffect(e)) continue;
      const src = this.getPermById(e.sourceId);
      if (src && !src.isSpell && !src.isManualEffect && !src.isTriggeredAbility && !src.isActivatedAbility) ids.add(e.sourceId);
    }
    if (this.bestowTargets) for (const [bestowId, tid] of this.bestowTargets) if (tid === permId) ids.add(bestowId);
    return [...ids];
  },

  /* "For each nonland permanent, choose a player at random" (Scrambleverse): one player rolled for each nonland permanent on the board the
     spell was cast into, kept on the spell and written into its effect's description. */
  _rollControllers(spell) {
    const rolled = {};
    const seats = (this.players || []).map(pl => pl.id);
    for (const p of this.permanents) {
      if (p === spell || p.isSpell || !_isPermanent(p) || p.isTriggeredAbility || p.isActivatedAbility) continue;
      const st = spell._castStates && spell._castStates.get(p.id);
      if (((st && st.types) || p.printedTypes || []).includes('Land')) continue;
      rolled[p.id] = this._randomPick(seats);
    }
    spell._rolledControllers = rolled;
    this._describeRolledControllers(spell);
  },
  _describeRolledControllers(spell) {
    const rolled = spell._rolledControllers || {};
    const lines = (this.players || []).map(pl => {
      const names = Object.keys(rolled).filter(id => rolled[id] === pl.id)
        .map(id => { const p = this.getPermById(id); return p ? p.name + (p.label ? ' ' + p.label : '') : null; }).filter(Boolean);
      return names.length ? `${pl.name}: ${names.join(', ')}` : null;
    }).filter(Boolean);
    for (const e of this.effects) {
      if (e.sourceId === spell.id && e.params && e.params.randomController) {
        e.desc = 'Each player gains control of each permanent for which they were chosen.'
          + (lines.length ? ' Chosen at random. ' + lines.join('. ') + '.' : '');
      }
    }
  },

  /* Set the object a fired ability takes its numbers or abilities from ("…base power becomes equal to that creature's power" — Belligerent
     Yearling; "gains all activated abilities of target creature" — Quicksilver Elemental). The effect itself stays on its own subject. */
  setRefPerm(effectSourceId, refPermId) {
    // Kept on the permanent too, so a re-parse of a static ability (Scheming Fence) keeps it.
    const src = this.getPermById(effectSourceId);
    if (src) src._chosenRefPermId = refPermId || null;
    for (const e of this.effects) if (e.sourceId === effectSourceId && _takesFromRef(e)) e.params.refPermId = refPermId || null;
    this._invalidate();
  },

  /* Amassing with one Army on the board (CR 701.47a): there is nothing to choose. */
  _chooseOnlyArmy(id) {
    if (this._restoringBoard || !this.effects.some(e => e.sourceId === id && e.params && e.params.onRef && !e.params.refPermId)) return;
    const armies = getRefCandidates(id);
    if (armies.length === 1) this.setRefPerm(id, armies[0].id);
  },

  /* Set the chosen opponent for a "target opponent" source (Curious Colossus): recorded on the permanent and stamped onto every effect
     tagged _targetsOpponentPlayer, so the engine restricts application to that player's permanents. */
  setTargetOpponent(effectSourceId, playerId) {
    this._invalidate();
    const perm = this.getPermById(effectSourceId);
    // "Target opponent chooses a creature they control" (Goblin War Cry): what was chosen was the old opponent's (only on a change:
    // a restore sets the same opponent again after the pick).
    if (perm && perm._refPick && perm._refPick.targetOpponentControls &&
        (perm._targetOpponentPlayerId || null) !== (playerId || null)) this.setRefPerm(effectSourceId, null);
    if (perm && !this._restoringBoard && (perm._targetOpponentPlayerId || null) !== (playerId || null)) for (const e of this.effects) if (e.sourceId === effectSourceId && e._ofPickedOpponent) e.targetIds = [];
    if (perm) perm._targetOpponentPlayerId = playerId || null;
    for (const e of this.effects) {
      if (e.sourceId !== effectSourceId) continue;
      if (e._targetsOpponentPlayer) e._targetOpponentPlayerId = playerId || null;
      // "You and target opponent each gain control of all creatures the other controls".
      if (e.params && (e.params.mutualSwap || e.params.opponentGetsControl)) e.params.newController = playerId || null;
    }
    if (this.effects.some(e => e.sourceId === effectSourceId && e._phaseMarker)) this._applyFiredPhase(effectSourceId);
  },

  /* Set the chosen player for a "target player" source (any player, including self), as in Bazaar Trader ("target player gains control of
     target ... you control"). */
  setTargetPlayer(effectSourceId, playerId) {
    this._invalidate();
    const perm = this.getPermById(effectSourceId);
    if (perm) perm._targetPlayerId = playerId || null;
    for (const e of this.effects) {
      if (e.sourceId !== effectSourceId) continue;
      if (e._targetPlayerControl) e.params.newController = playerId || null;
      // "[type] target player controls" boosts/grants scope to the chosen player.
      if (e._targetPlayerScoped) e._targetPlayerId = playerId || null;
    }
    if (this.effects.some(e => e.sourceId === effectSourceId && e._phaseMarker)) this._applyFiredPhase(effectSourceId);
  },

  /* Set the chosen enchanted player for an "enchant player" aura (Curse of Conformity): scopes its global effects to that player's permanents. */
  setEnchantedPlayer(permId, playerId) {
    this._invalidate();
    const perm = this.getPermById(permId);
    if (perm) perm._enchantedPlayerId = playerId || null;
    for (const e of this.effects) if (e.sourceId === permId && e._enchantedPlayerScoped) e._enchantedPlayerId = playerId || null;
  },

  /* Set targetId for one independently-addressed slot on a multi-sentence spell
     (e.g. Seeds of Strength where each "Target creature" line is its own slot). */
  setSlottedTarget(sourceId, slot, targetPermId) {
    this._invalidate();
    for (const e of this.effects) {
      if (e.sourceId === sourceId && e.scope === 'targeted' && e._targetSlot === slot) {
        e.targetId = targetPermId || null;
        // ("Gain control of all Auras and Equipment that were attached to it": Fumble, which may have moved them already.)
        if (e.params && e.params.attachedToTarget) {
          const moved = ((this.getPermById(sourceId) || {})._attach || []).filter(r => targetPermId && r.prev === targetPermId).map(r => r.what);
          e.params.attachedIds = targetPermId ? [...new Set([...this._attachedTo(targetPermId), ...moved])] : [];
        }
      }
    }
    this._invalidate();
    this._applyFiredMarkers(sourceId, true);
  },

  /* Set a specific target slot for multi-target effects (e.g. "up to two target creatures") */
  setMultiTarget(effectSourceId, slotIndex, targetPermId) {
    this._invalidate();
    for (const e of this.effects) {
      if (e.sourceId === effectSourceId && e.scope === 'targeted' && !e.selfTarget && e.targetIds) {
        while (e.targetIds.length <= slotIndex) e.targetIds.push(null);
        e.targetIds[slotIndex] = targetPermId;
        // Clean trailing nulls
        while (e.targetIds.length > 0 && !e.targetIds[e.targetIds.length - 1]) e.targetIds.pop();
        // ("Any number of Equipment": the list has no gaps, as its pickers are as many as its picks and one more.)
        if (e._attachMany) e.targetIds = e.targetIds.filter(Boolean);
      }
    }
    this._applyFiredMarkers(effectSourceId, true);
    this.evaluate();
  },

  /* Set targetId for effects from a specific modal mode (modeIndex), so each mode of a modal spell with several targeted modes (Twisted
     Reflection with Entwine) can target a different permanent. A mode of up to N targets has a picker per target (slotIndex, 0-based):
     "Up to X target creatures gain fear" beside another mode of Profane Command. Its picks go to targetIds, as an "up to N" spell's do. */
  setModalModeTarget(effectSourceId, modeIndex, targetPermId, slotIndex) {
    this._invalidate();
    for (const e of this.effects) {
      if (e.sourceId === effectSourceId && e.scope === 'targeted' && !e.selfTarget && e.modalModeIndex === modeIndex) {
        if (slotIndex !== undefined && slotIndex !== null) {
          if (!e.targetIds) e.targetIds = [];
          while (e.targetIds.length <= slotIndex) e.targetIds.push(null);
          e.targetIds[slotIndex] = targetPermId || null;
          while (e.targetIds.length > 0 && !e.targetIds[e.targetIds.length - 1]) e.targetIds.pop();
        } else {
          e.targetId = targetPermId || null;
        }
      }
    }
    this._applyFiredMarkers(effectSourceId);
  },

  /* Select a specific modal mode by effect ID. For choose-one cards, this always selects the clicked mode and deselects all others. For
     choose-N/spree, this toggles the mode on/off while enforcing the max active count. Does NOT call evaluate — caller is responsible. */
  toggleEffect(effectId) {
    this._invalidate();
    const eff = this.effects.find(e => e.id === effectId);
    if (!eff) return;
    const perm = this.getPermById(eff.sourceId);
    const maxActive = perm ? (perm.modalMaxActive ?? Infinity) : Infinity;
    const siblingEffs = this.effects.filter(e => e.sourceId === eff.sourceId && e.modalModeIndex !== undefined);

    if (maxActive === 1) {
      // Radio behavior: always select this mode, deselect all others
      for (const e of siblingEffs) e.disabled = (e.modalModeIndex !== eff.modalModeIndex);
    } else {
      const setMode = (index, disabled) => { for (const e of siblingEffs) if (e.modalModeIndex === index) e.disabled = disabled; };
      if (eff.disabled) {
        // Enabling: at max, disable the oldest active mode to make room
        if (maxActive < Infinity) {
          const activeIndices = new Set(siblingEffs.filter(e => !e.disabled).map(e => e.modalModeIndex));
          if (activeIndices.size >= maxActive) setMode([...activeIndices][0], true);
        }
        setMode(eff.modalModeIndex, false);
      } else {
        setMode(eff.modalModeIndex, true);
      }
    }
    // (A mode switched off no longer turns its target: _applyFiredFace reads only switched-on modes.)
    if (siblingEffs.some(e => e._faceMarker)) this._applyFiredFace(eff.sourceId);
    if (siblingEffs.some(e => e._phaseMarker)) this._applyFiredPhase(eff.sourceId);
  },

  /* Set modal mode counts for repeatable modal spells. counts: modeIndex → count (e.g. {0: 2, 1: 0, 2: 1}). Effects are disabled/enabled
     by count > 0; the engine duplicates effects per count. */
  _modesWithoutEffect(permId, modes) {
    const does = new Set(this.effects.filter(e => e.sourceId === permId && e.modalModeIndex !== undefined).map(e => e.modalModeIndex));
    return [...modes].map(Number).filter(m => !does.has(m));
  },
  setModalModeCounts(permId, counts) {
    this._invalidate();
    const perm = this.getPermById(permId);
    if (!perm) return;
    perm.modalModeCounts = counts;
    // (Those with no effect here count toward how many there are, all the same.)
    perm._unparseableCounts = this._modesWithoutEffect(permId, Object.keys(counts)).reduce((o, m) => ({ ...o, [m]: counts[m] }), {});
    // Enable/disable effects based on count
    const effs = this.effects.filter(e => e.sourceId === permId && e.modalModeIndex !== undefined);
    for (const e of effs) e.disabled = (counts[e.modalModeIndex] ?? 0) === 0;
    this._applyFiredMarkers(permId, true);
  },

  /* Set modal mode selections for non-repeatable modal spells. activeIndices: Set of active mode indices (a list from a recipe). */
  setModalModeSelections(permId, activeIndices) {
    this._invalidate();
    const effs = this.effects.filter(e => e.sourceId === permId && e.modalModeIndex !== undefined);
    const active = new Set(activeIndices), perm = this.getPermById(permId), without = this._modesWithoutEffect(permId, active);
    if (perm && (without.length || perm._unparseableActive)) perm._unparseableActive = new Set(without);
    for (const e of effs) e.disabled = !active.has(e.modalModeIndex);
    // (A mode switched on or off attaches, turns or phases out what it says, or no longer does.)
    this._applyFiredMarkers(permId, true);
  },

  /* The card a copy of this permanent would be built from: its copiable values (CR 707.2).
     A permanent that is itself a copy is copied as it looks after Layer 1 (the copy plus its
     "except" changes); anything else is its printed card. */
  copiableCardOf(permId) {
    const card = this._copiableCardAlone(permId), stack = this.getStack(permId);
    if (!card || !stack || stack.length < 2) return card;
    // A mutated permanent: its top card, with the abilities of every card in it (CR 702.140e, 731.2a), a Clone's being those it copied.
    const top = stack[0] === permId ? card : this._copiableCardAlone(stack[0]), merged = this.getPostLayer1State(stack[0]);
    return { ...top, mergedPermanent: true,
      oracle_text: merged ? merged.oracleText : stack.map(id => (this.getPermById(id) || {}).oracleText).filter(Boolean).join('\n') };
  },
  _copiableCardAlone(permId) {
    const perm = this.getPermById(permId);
    if (!perm) return null;
    // A face-down permanent's copiable values are what it is face down: a 2/2 with no name, color or mana cost, with ward {2} if it was cloaked
    // (CR 707.2, 708.2a). The copy itself is face up.
    if (perm.isFaceDown) {
      const line = [...perm.printedSupertypes, ...perm.printedTypes].join(' ') + (perm.printedSubtypes.length ? ' \u2014 ' + perm.printedSubtypes.join(' ') : '');
      return { name: '', type_line: line, oracle_text: perm.oracleText || '', colors: [...(perm.printedColors || [])], cmc: 0, mana_cost: '', faceDownPermanent: true,
        power: String(perm.printedPower), toughness: String(perm.printedToughness) };
    }
    const isCopy = this.effects.some(e => e.type === EFFECT_TYPE.COPY &&
      ((e.params.copySource && (e.sourceId === permId || e.targetId === permId || (e.targetIds || []).includes(permId))) ||
       (e.params.massCopy && (e.params.copySource || e.params.copyFromLinkedCard))));
    const layer1State = isCopy ? this.getPostLayer1State(permId) : null;
    if (!layer1State || !(layer1State.copySource || this.effects.some(e => e.sourceId === permId && e.type === EFFECT_TYPE.COPY && e.params.copySource))) {
      // A multi-face card (a double-faced token such as Thopter // Thopter) is copied as the
      // face it shows; the whole card has no type line or power of its own.
      const sd = perm.scryfallData || null;
      const face = (sd && sd.card_faces && sd.card_faces.length > 1 && !sd._isFaceResolved)
        ? _resolveCardFace(sd, perm.activeFaceIndex || 0) : sd;
      const form = _chosenFormOf(perm);
      return form ? { ...face, form } : face;
    }
    const copied = {
      name: layer1State.name,
      type_line: [...(layer1State.supertypes || []), ...(layer1State.types || [])].join(' ')
        + (layer1State.subtypes && layer1State.subtypes.length
           ? ' \u2014 ' + layer1State.subtypes.join(' ') : ''),
      oracle_text: layer1State.oracleText || '',
      colors: layer1State.colors || [],
      power: layer1State.power != null ? String(layer1State.power) : undefined,
      toughness: layer1State.toughness != null ? String(layer1State.toughness) : undefined,
      cmc: layer1State.manaValue || 0,
      mana_cost: layer1State.manaCost || '',
      loyalty: (layer1State.copySource || {}).loyalty,
      ...((layer1State.addedLines || []).length ? { addedLines: [...layer1State.addedLines] } : {}),
      form: layer1State.form || undefined,
      ...(layer1State.room ? _roomCard(layer1State.room) : {}),
    };
    return layer1State.flipFaces ? { ...copied, flipFaces: layer1State.flipFaces } : copied;
  },

  /* Set copy source for a COPY effect */
  setCopySource(effectSourceId, copySourceCard) {
    this._invalidate();
    for (const e of this.effects) if (e.sourceId === effectSourceId && e.type === EFFECT_TYPE.COPY) e.params.copySource = copySourceCard;
    // Copy source affects the displayed name, so duplicate-name labels may change.
    this.updateLabels();
  },

  /* Set/update text-change replacements and target. Also propagates targetId to other targeted effects from the same source (Balduvian
     Shaman's Layer 6 ADD_ABILITY). */
  setTextChangeConfig(effectSourceId, targetId, replacements) {
    this._invalidate();
    // (Of a modal spell, the picked mode's: Spectral Shift's other mode is of another kind of word.)
    const anyOn = this.effects.some(e => e.sourceId === effectSourceId && e.type === EFFECT_TYPE.TEXT_CHANGE && !e.disabled);
    for (const e of this.effects) {
      if (e.sourceId === effectSourceId && e.type === EFFECT_TYPE.TEXT_CHANGE && !(anyOn && e.disabled)) {
        if (targetId !== undefined) e.targetId = targetId;
        if (replacements !== undefined) e.params.replacements = replacements;
      }
    }
    // Propagate target to all other targeted effects from same source
    if (targetId !== undefined) {
      for (const e of this.effects) if (e.sourceId === effectSourceId && e.scope === 'targeted' && !e.selfTarget) e.targetId = targetId;
    }
  },

  /* Set Swirl the Mists chosen color + auto-build replacements for all permanents */
  setSwirlColor(effectSourceId, chosenColor) {
    this._invalidate();
    this.effects.forEach(e => {
      if (e.sourceId === effectSourceId && e.type === EFFECT_TYPE.TEXT_CHANGE &&
          e.params.changeType === 'color_global') {
        e.params.chosenColor = chosenColor;
        // Build replacements: every OTHER color word -> chosen color
        const allColors = ['white', 'blue', 'black', 'red', 'green'];
        e.params.replacements = allColors
          .filter(c => c !== chosenColor.toLowerCase())
          .map(c => ({ from: c, to: chosenColor.toLowerCase() }));
      }
    });
  },

  /* Update params on text-change effects matching a specific changeType */
  _setTextChangeParams(effectSourceId, changeType, params) {
    this._invalidate();
    for (const e of this.effects) {
      if (e.sourceId === effectSourceId && e.type === EFFECT_TYPE.TEXT_CHANGE && e.params.changeType === changeType) Object.assign(e.params, params);
    }
  },
  /* texts: those of the two as they were exchanged, from a saved board. */
  setExchangeTargets(effectSourceId, targetA, targetB, texts) {
    // Temporarily clear targets/snapshots so getAllFinalStates() evaluates WITHOUT the exchange effect (first-time and re-targeting alike).
    this._setTextChangeParams(effectSourceId, 'exchange_text', {
      exchangeTargetA: null, exchangeTargetB: null,
      snapshotTextA: undefined, snapshotTextB: undefined,
      snapshotAbilitiesA: undefined, snapshotAbilitiesB: undefined,
    });
    // Take text snapshots: the exchange effect is now inactive, so this is the Layer 3 text "immediately before the exchange would begin applying".
    const finalStates = this.getAllFinalStates();
    const stA = finalStates.get(targetA);
    const stB = finalStates.get(targetB);
    const [snapshotTextA, snapshotTextB] = texts && texts.every(t => typeof t === 'string') ? texts : [stA ? stA.oracleText : '', stB ? stB.oracleText : ''];
    this._setTextChangeParams(effectSourceId, 'exchange_text', {
      exchangeTargetA: targetA, exchangeTargetB: targetB,
      snapshotTextA, snapshotTextB,
      snapshotAbilitiesA: snapshotTextA.split('\n').map(l => l.trim()).filter(Boolean),
      snapshotAbilitiesB: snapshotTextB.split('\n').map(l => l.trim()).filter(Boolean),
    });
  },
  setDeadpoolTarget(effectSourceId, targetId, texts) {
    // Temporarily clear target/snapshots so getAllFinalStates() evaluates without exchange.
    this._setTextChangeParams(effectSourceId, 'exchange_text', {
      exchangeTargetId: null,
      snapshotTextA: undefined, snapshotTextB: undefined,
      snapshotAbilitiesA: undefined, snapshotAbilitiesB: undefined,
    });
    // Take text snapshots before setting the target (same logic as Exchange of Words).
    const finalStates = this.getAllFinalStates();
    const stSource = finalStates.get(effectSourceId);
    const stTarget = finalStates.get(targetId);
    const [snapshotTextA, snapshotTextB] = texts && texts.every(t => typeof t === 'string') ? texts : [stSource ? stSource.oracleText : '', stTarget ? stTarget.oracleText : ''];
    this._setTextChangeParams(effectSourceId, 'exchange_text', {
      exchangeTargetId: targetId,
      snapshotTextA, snapshotTextB,
      snapshotAbilitiesA: snapshotTextA.split('\n').map(l => l.trim()).filter(Boolean),
      snapshotAbilitiesB: snapshotTextB.split('\n').map(l => l.trim()).filter(Boolean),
    });
  },
  /* Exchange control: set targets and snapshot their current controllers */
  setExchangeControlTargets(effectSourceId, targetA, targetB) {
    const finalStates = this.getAllFinalStates();
    const stA = finalStates.get(targetA);
    const stB = finalStates.get(targetB);
    const ctrlA = stA ? stA.controller : null;
    const ctrlB = stB ? stB.controller : null;
    this._invalidate();
    for (const e of this.effects) {
      if (e.sourceId === effectSourceId && e.type === EFFECT_TYPE.CONTROL && e.params.exchangeControl) {
        Object.assign(e.params, { exchangeTargetA: targetA, exchangeTargetB: targetB, snapshotControllerA: ctrlA, snapshotControllerB: ctrlB });
      }
    }
    this.evaluate();
  },

  setVolrathGraveyardCard(effectSourceId, card) {
    this._invalidate();
    this._setTextChangeParams(effectSourceId, 'volrath_text', { graveyardCard: card });
  },

  /* Graveyard management */
  addToGraveyard(playerId, card) {
    learnTypesFromCard(card);
    this._invalidate();
    const player = this.getPlayer(playerId);
    if (!player) return;
    if (!player.graveyard) player.graveyard = [];
    player.graveyard.push(card);
    player.gameState.graveyardCount = player.graveyard.length;
    this._noteGraveyards();
    this._syncGraveyardSources();
    this.evaluate();
  },

  removeFromGraveyard(playerId, index) {
    this._invalidate();
    const player = this.getPlayer(playerId);
    if (!player || !player.graveyard) return;
    player.graveyard.splice(index, 1);
    player.gameState.graveyardCount = player.graveyard.length;
    this._noteGraveyards();
    this._syncGraveyardSources();
    this.evaluate();
  },

  /* An Aura on a card in a graveyard ("Enchant creature card in a graveyard" — Animate Dead): the card it is on, kept as { playerId, card }
     (that card object in that player's graveyard). It is then on no permanent. A null playerId clears it. */
  setGraveyardEnchant(auraId, playerId, index) {
    const perm = this.getPermById(auraId);
    if (!perm) return;
    const card = playerId != null ? ((this.getPlayer(playerId) || {}).graveyard || [])[index] : null;
    this.setTarget(auraId, null);   // (also clears an earlier graveyard card)
    perm._graveyardEnchant = card ? { playerId, card } : null;
    this._invalidate();
    this.evaluate();
  },

  // The graveyard card an Aura is on, with its place now: { playerId, index, card }, or null
  // when there is none or the card has left that graveyard.
  getGraveyardEnchant(auraId) {
    const perm = this.getPermById(auraId);
    const pick = perm && perm._graveyardEnchant;
    if (!pick) return null;
    const index = ((this.getPlayer(pick.playerId) || {}).graveyard || []).indexOf(pick.card);
    return index >= 0 ? { playerId: pick.playerId, index, card: pick.card } : null;
  },

  /* "Return enchanted creature card to the battlefield under your control and attach this Aura to it" (Animate Dead; "Put … onto the
     battlefield tapped …" — Dance of the Dead), fired: the graveyard card the Aura is on leaves the graveyard as a permanent (owned by that
     graveyard's player, controlled by the Aura's controller when the text says "under your control") and the Aura is attached to it.
     Nothing happens when the Aura is on no graveyard card. */
  _returnGraveyardEnchanted(auraId, effectText) {
    const m = String(effectText || '').match(/\b(?:return|put)\s+enchanted\s+(?:[\w-]+\s+)*?card\s+(?:to|onto)\s+the\s+battlefield(\s+tapped)?(\s+under\s+your\s+control)?/i);
    if (!m) return null;
    const pick = this.getGraveyardEnchant(auraId);
    const aura = this.getPermById(auraId);
    if (!pick || !aura) return null;
    const player = this.getPlayer(pick.playerId);
    player.graveyard.splice(pick.index, 1);
    player.gameState.graveyardCount = player.graveyard.length;
    aura._graveyardEnchant = null;
    const ctrl = m[2] ? (aura.controller || aura.owner || pick.playerId) : pick.playerId;
    const prevActive = this.activePlayerId;
    this.activePlayerId = pick.playerId;   // createPermanent reads activePlayerId for owner/controller
    const np = this.addPermanent(pick.card, { suppressPrompt: true });
    this.activePlayerId = prevActive;
    if (!np) return null;
    np.owner = pick.playerId;
    np.controller = ctrl;
    if (ctrl !== pick.playerId) np._enteredUnderControlOf = ctrl;
    if (m[1]) np.tapped = true;
    aura._returnedPermId = np.id;   // what "enchant creature put onto the battlefield with this Aura" allows
    this.setTarget(auraId, np.id);
    return np;
  },

  /* "When enchanted creature dies, … return this card to the battlefield … attached to that creature. If they don't, return this card … as a non-Aura
     enchantment. It loses "enchant creature" and gains "At the beginning of that player's upkeep, …"" (Takklemaggot), fired from the graveyard
     (Conor, 2026-12-26): `attached`, it returns as the Aura it is, its creature picked on its row; else `playerId`, the creature's controller,
     chose none, and what it lost and gained is on a row of the ability. */
  returnsWhenEnchantedDies(card) {
    return /^When enchanted creature dies, .*\breturn this card to the battlefield under your control as a non-Aura enchantment\b/mi.test((card || {}).oracle_text || '');
  },
  returnEnchantmentFromGraveyard(ownerId, index, how) {
    const card = ((this.getPlayer(ownerId) || {}).graveyard || [])[index];
    if (!this.returnsWhenEnchantedDies(card)) return null;
    const by = this.activePlayerId, before = this.getAllFinalStates();
    this.removeFromGraveyard(ownerId, index);
    const perm = this.addPermanent(card, { suppressPrompt: true });
    if (card.stickers) perm.stickers = card.stickers.map(s => Object.assign({}, s));
    if (ownerId !== by) {
      perm.owner = ownerId;
      for (const e of this.effects) if (e.sourceId === perm.id) e.ownerId = ownerId;
      this._comesUnder(perm, by);
    }
    if (how.attached) { perm._nonTargetingSelection = true; return perm; }
    const at = perm.printedAbilities.findIndex(a => /^When enchanted creature dies\b/i.test(a)), full = perm.printedAbilities[at];
    const said = full.match(/\bIt loses "([^"]+)" and gains "([^"]+)"/i), who = this.getPlayerName(how.playerId);
    const gains = said[2].replace(/\bthat player's\b/gi, `${who}'s`).replace(/\bthat player\b/gi, who);
    this.addTriggeredAbility(perm.id, at, `This card loses ${said[1]} and gains "${gains}" This card isn't an Aura.`, full, before);
    return perm;
  },

  /* Linked cards: cards a permanent or a fired ability reads values from although they are in no zone the site shows (the card Amplifire
     revealed, the creatures Dracoplasm had sacrificed). The parser says what the slot is for (perm._linkedCardSlot = { label, max });
     the cards themselves are kept on the permanent. */
  addLinkedCard(permId, card) {
    learnTypesFromCard(card);
    const perm = this.getPermById(permId);
    if (!perm || !card) return;
    const max = perm._linkedCardSlot && perm._linkedCardSlot.max;
    perm.linkedCards = (perm.linkedCards || []).concat([card]);
    if (max && perm.linkedCards.length > max) perm.linkedCards = perm.linkedCards.slice(-max);
    this._invalidate();
  },
  removeLinkedCard(permId, index) {
    const perm = this.getPermById(permId);
    if (!perm || !perm.linkedCards) return;
    perm.linkedCards = perm.linkedCards.filter((_, i) => i !== index);
    this._invalidate();
  },
  clearLinkedCards(permId) {
    const perm = this.getPermById(permId);
    if (!perm) return;
    perm.linkedCards = [];
    this._invalidate();
  },

  /* The top card of a player's library, for cards that read it (Conspicuous Snoop, Skill Borrower). One card per player; null clears it. */
  setLibraryTop(playerId, card) {
    learnTypesFromCard(card);
    this._invalidate();
    const player = this.getPlayer(playerId);
    if (!player) return;
    player.libraryTop = card || null;
    this.evaluate();
  },

  getLibraryTop(playerId) {
    return this.getPlayer(playerId)?.libraryTop || null;
  },

  getGraveyardTop(playerId) {
    const graveyard = this.getPlayer(playerId)?.graveyard;
    return graveyard?.length ? graveyard[graveyard.length - 1] : null;
  },

  getGraveyardCount(playerId) {
    return this.getPlayer(playerId)?.graveyard?.length || 0;
  },

  /* ─── Exile zone — */
  /* [KEY: EXILE] */
  exile: [],
  nextExileId: 1,

  addToExile(card, { owner = null, exiledWithId = null, isFaceDown = false } = {}) {
    learnTypesFromCard(card);
    this._invalidate();
    const id = 'exile_' + (this.nextExileId++);
    const entry = {
      id,
      card,
      owner: owner || this.activePlayerId,
      exiledWithId,
      counters: {},
      isFaceDown,
      timestamp: this.nextTimestamp++,
    };
    this.exile.push(entry);
    this.evaluate();
    return id;
  },

  removeFromExile(entryId) {
    this._invalidate();
    this.exile = this.exile.filter(e => e.id !== entryId);
    this.evaluate();
  },

  /* The card "last chosen" among those exiled with a permanent (Koh, the Face Stealer). */
  setChosenExileCard(permId, entryId) {
    const perm = this.getPermById(permId);
    if (!perm) return;
    this._invalidate();
    perm._chosenExileId = entryId || null;
    this.evaluate();
  },

  setExileTag(entryId, permanentId) {
    this._invalidate();
    const entry = this.exile.find(e => e.id === entryId);
    if (!entry) return;
    entry.exiledWithId = permanentId || null;
    this.evaluate();
  },

  setExileOwner(entryId, playerId) {
    this._invalidate();
    const entry = this.exile.find(e => e.id === entryId);
    if (!entry) return;
    entry.owner = playerId;
    this.evaluate();
  },

  setExileFaceDown(entryId, isFaceDown) {
    this._invalidate();
    const entry = this.exile.find(e => e.id === entryId);
    if (!entry) return;
    entry.isFaceDown = !!isFaceDown;
    this.evaluate();
  },

  addExileCounter(entryId, counterType, count = 1) {
    this._invalidate();
    const entry = this.exile.find(e => e.id === entryId);
    if (!entry) return;
    if (!entry.counters) entry.counters = {};
    entry.counters[counterType] = (entry.counters[counterType] || 0) + count;
    this._annihilateCounters(entry.counters, counterType);
    this.evaluate();
  },

  removeExileCounter(entryId, counterType, count = 1) {
    this._invalidate();
    const entry = this.exile.find(e => e.id === entryId);
    if (!entry || !entry.counters) return;
    entry.counters[counterType] = Math.max(0, (entry.counters[counterType] || 0) - count);
    if (entry.counters[counterType] === 0) delete entry.counters[counterType];
    this.evaluate();
  },

  getExileEntriesTaggedWith(permanentId) {
    return this.exile.filter(e => e.exiledWithId === permanentId);
  },

  getExileCount(playerId = null) {
    if (playerId) return this.exile.filter(e => e.owner === playerId).length;
    return this.exile.length;
  },
  /* [END: EXILE] */

  /* Set CDA user value for a permanent */
  setCDAValue(permId, value) {
    this._invalidate();
    const perm = this.getPermById(permId);
    if (perm) perm.cdaUserValue = value;
  },

  /* A die result typed on the card's row (index 0 = first result, 1 = second; null clears it):
     "its base power becomes the first result …" (Vedalken Squirrel-Whacker). */
  setRollResult(permId, index, value) {
    this._invalidate();
    const perm = this.getPermById(permId);
    if (!perm) return;
    const results = (perm.rollResults || [null, null]).slice();
    results[index] = (value == null || isNaN(value)) ? null : value;
    perm.rollResults = results;
  },

  /* Class enchantment level management */
  setClassLevel(permId, level) {
    this._invalidate();
    const perm = this.getPermById(permId);
    if (!perm || !perm._classLevelThresholds) return;
    const maxLevel = Math.max(...perm._classLevelThresholds.values());
    perm.classLevel = Math.max(1, Math.min(level, maxLevel));
    this.evaluate();
    if (typeof renderAll === 'function') renderAll();
  },

  /* Stickers (CR 123). A sticker is a marker on the card, not an effect kept here: its effects are built as the board is evaluated
     (stickerEffectsFor, engine-stickers.js). `sticker` is { kind: 'name' | 'ability' | 'pt' | 'art', text, afterWords (name: how many of the
     name's words come before it, 123.6b), power, toughness (pt), sheet }. Each gets a new timestamp as it is put on (613.7k). Ticket costs
     are not modelled (Conor, 2026-11-26: only the stickers being placed matter). */
  addSticker(target, sticker) {
    const h = this._stickerHolder(target, true);
    if (!h || !sticker || !STICKER_KINDS.includes(sticker.kind)) return null;
    this._invalidate();
    const s = {
      // (Numbered per card, so a saved board reads the same each time.)
      id: 'stk' + (1 + Math.max(0, ...(h.obj.stickers || []).map(x => parseInt(String(x.id).slice(3), 10) || 0))),
      kind: sticker.kind,
      text: String(sticker.text || '').trim(),
      timestamp: this.nextTimestamp++,
    };
    if (s.kind === 'name') s.afterWords = Math.max(0, sticker.afterWords | 0);
    if (s.kind === 'pt') { s.power = parseInt(sticker.power, 10) || 0; s.toughness = parseInt(sticker.toughness, 10) || 0; }
    if (sticker.sheet) s.sheet = sticker.sheet;
    if (s.kind === 'art' && sticker.art) s.art = sticker.art | 0;   // which of the sheet's three it is (for its picture only)
    if (!Array.isArray(h.obj.stickers)) h.obj.stickers = [];
    h.obj.stickers.push(s);
    return s;
  },

  removeSticker(target, stickerId) {
    const h = this._stickerHolder(target);
    if (!h || !Array.isArray(h.obj.stickers)) return;
    const i = h.obj.stickers.findIndex(s => s.id === stickerId);
    if (i < 0) return;
    this._invalidate();
    h.obj.stickers.splice(i, 1);
    if (!h.obj.stickers.length) delete h.obj.stickers;
  },

  /* What a sticker is put on: a permanent (its id), or a card in a graveyard or in exile (CR 123.5: stickers stay on a card in a public
     zone), named { zone: 'graveyard', playerId, index } or { zone: 'exile', id }. A zone card's stickers are kept on its card object, so the
     saved zones carry them; a card object two entries share (one search result added twice) is copied first when `own` is set, so the
     sticker is on that card alone. Returns { obj, owner, zone } or null. */
  _stickerHolder(target, own = false) {
    if (typeof target === 'string') {
      const perm = this.getPermById(target);
      return perm ? { obj: perm, owner: perm.owner || 'player_0', zone: null } : null;
    }
    if (!target || typeof target !== 'object') return null;
    if (target.zone === 'graveyard') {
      const pl = this.getPlayer(target.playerId);
      const gy = pl && pl.graveyard;
      if (!gy || !gy[target.index]) return null;
      if (own && this._zoneCardShared(gy[target.index], gy, target.index)) gy[target.index] = Object.assign({}, gy[target.index]);
      return { obj: gy[target.index], owner: pl.id, zone: 'graveyard' };
    }
    if (target.zone === 'exile') {
      const e = (this.exile || []).find(x => x.id === target.id);
      if (!e || !e.card) return null;
      if (own && this._zoneCardShared(e.card, null, -1)) e.card = Object.assign({}, e.card);
      return { obj: e.card, owner: e.owner || this.activePlayerId, zone: 'exile' };
    }
    return null;
  },

  _zoneCardShared(card, inList, atIndex) {
    let n = 0;
    for (const pl of this.players) (pl.graveyard || []).forEach((c, i) => { if (c === card && !(pl.graveyard === inList && i === atIndex)) n++; });
    for (const e of (this.exile || [])) if (e.card === card) n++;
    return n > (inList ? 0 : 1);
  },

  /* CR 122.3: +1/+1 and -1/-1 counters annihilate each other (counters, and the timestamps of those that run out, if kept). */
  _annihilateCounters(counters, counterType, timestamps) {
    if (counterType !== '+1/+1' && counterType !== '-1/-1') return;
    const opposite = counterType === '+1/+1' ? '-1/-1' : '+1/+1';
    const cancel = Math.min(counters[counterType] || 0, counters[opposite] || 0);
    if (cancel <= 0) return;
    for (const type of [counterType, opposite]) {
      counters[type] -= cancel;
      if (counters[type] === 0) {
        delete counters[type];
        if (timestamps) delete timestamps[type];
      }
    }
  },

  /* Counter management */
  /* Whether some text on the board may give a rule the controls ask about ('cantHaveCounters', 'cantUntap'): parsed as an effect, or
     copied or exchanged onto another permanent. Without it no board has to be evaluated to place a counter or untap a card. */
  _mayStop(rule) {
    return this.effects.some(e => (e.params && e.params[rule]) || e.type === EFFECT_TYPE.COPY || e.type === EFFECT_TYPE.TEXT_CHANGE);
  },
  /* What stops a counter of this kind being put on a permanent now ("can't have counters put on it": Tatterkite,
     Solemnity, Melira's -1/-1), { kind, by }, or null. Counters already on it stay and can be removed
     (CR 614.17a). A mutate stack is one permanent: its top card's state. */
  counterStop(permId, counterType) {
    if (!this._mayStop('cantHaveCounters')) return null;
    const st = this.getAllFinalStates().get((this.getStack(permId) || [permId])[0]);
    return _cantHaveCounterEntry(st && st.cantHaveCounters, counterType);
  },
  /* The same for a player's own counters ("Players can't get counters", "You can't get poison counters"). */
  playerCounterStop(playerId, counterType) {
    if (!this._mayStop('cantHaveCounters')) return null;
    this.getAllFinalStates();
    return _cantHaveCounterEntry((this._playerCounterRules || []).filter(r => r.playerId === playerId && r.kind), counterType);
  },

  /* A rule that keeps players, or cards in graveyards, from being targets of the spell or ability `sourceId`: "Cards in graveyards can't be the targets of
     spells or abilities" (Ground Seal), "… and land cards in graveyards …" (Tomik). As for a permanent, only one that was there as it was cast or
     fired. { words, by, timestamp, sourceId } or null. */
  _targetRulesFor(whom, sourceId) {
    const src = this.getPermById(sourceId);
    if (!src || !this.permanents.some(p => /can't be the targets of/i.test(p.oracleText || ''))) return null;
    const states = this.getAllFinalStates(), kind = _targeterKind(src), by = src.controller || src.owner;
    for (const p of this.permanents) {
      if (p.id === sourceId || !_cameBefore(p, src)) continue;
      const st = states.get(p.id), lines = _isPermanent(p) ? (st && st.abilities) || [] : p.isSpell || p.isManualEffect ? String(p.oracleText || '').split('\n') : [];
      for (const l of lines) {
        const m = /^(.+?) can't be the targets of ([^.]+)/i.exec(l);
        if (m && whom.test(m[1]) && _targetRuleStops(m[2], p.controller || p.owner, kind, by, () => _protectionRealSource(states.get(sourceId), src, states))) {
          return { words: m[2], by: p.name, timestamp: p.timestamp, sourceId: p.id };
        }
      }
    }
    return null;
  },
  /* What stops that card in a graveyard from being a target of the spell or ability `sourceId`, or null. */
  graveyardTargetStop(card, sourceId) {
    return this._targetRulesFor(/^cards in graveyards$/i, sourceId)
      || (/\bLand\b/.test(String(card.type_line || '').split(' // ')[0]) ? this._targetRulesFor(/\bland cards in graveyards$/i, sourceId) : null);
  },

  /* A player's hexproof, shroud and protection ("You have hexproof": Leyline of Sanctity): [{ keyword, by, timestamp, sourceId }]. */
  playerKeywords(playerId) {
    if (!this._mayStop('playerKeyword')) return [];
    this.getAllFinalStates();
    return (this._playerCounterRules || []).filter(r => r.playerId === playerId && r.keyword);
  },
  /* What stops that player from being the target of the spell or ability `sourceId`, or enchanted by that Aura; null when nothing does. As with a
     permanent, only what the player had already as it was cast or fired. */
  playerTargetStop(playerId, sourceId) {
    const src = this.getPermById(sourceId);
    // "Players and permanents can't be the targets of spells or activated abilities" (Peace Talks).
    const stop = src && this._targetRulesFor(/^(?:.*, and )?players(?: and permanents)?$/i, sourceId);
    if (stop) return { keyword: `can't be the target of ${stop.words}`, by: stop.by, timestamp: stop.timestamp, sourceId: stop.sourceId };
    const rules = src ? this.playerKeywords(playerId).filter(r => r.timestamp <= src.timestamp) : [];
    if (!rules.length) return null;
    const states = this.getAllFinalStates(), srcState = states.get(sourceId), by = src.controller || src.owner;
    return rules.find(r => {
      if (/^shroud/i.test(r.keyword)) return true;
      if (/^protection from each of your opponents$/i.test(r.keyword)) return by !== playerId;
      // (Runed Halo: the one name, whichever printing or kind of source it is.)
      if (/^protection from the chosen (?:card )?name$/i.test(r.keyword)) {
        const name = (this.getPermById(r.sourceId) || {}).chosenCardName;
        const real = _protectionRealSource(srcState, src, states);
        return !!name && [_stateName(real.state, real.perm)].some(n => String(n || '').toLowerCase() === String(name).toLowerCase());
      }
      const from = _protectionPlayer(r.keyword, r.sourceId);
      if (from !== undefined) return !!from && by === from;
      const player = { abilities: [r.keyword], controller: playerId };
      return /^hexproof/i.test(r.keyword) ? by !== playerId && !!_hexproofFromSource(player.abilities, player, srcState, src, states)
        : !!_isProtectedFromSource(player, srcState, src, null, states);
    }) || null;
  },

  /* Put there by the player's own hand, whatever counterStop says (againstRules). */
  addCounter(permId, counterType, count = 1) {
    const perm = this.getPermById(permId);
    if (!perm) return false;
    this._invalidate();
    if (!perm.counters) perm.counters = {};
    if (!perm.counterTimestamps) perm.counterTimestamps = {};
    const had = perm.counters[counterType] || 0;
    perm.counters[counterType] = had + count;
    perm.counterTimestamps[counterType] = this.nextTimestamp++;
    this._annihilateCounters(perm.counters, counterType, perm.counterTimestamps);
    this._syncCounterEffects(permId);
    if (counterType === 'lore') { this._missChapters(perm, had); this._applyChapters(perm, had); this._chooseOnlyArmy(permId); this._applyFiredMarkers(permId); this._applyChapterPhase(perm, had); this._applyChapterRing(perm, had); }
    return true;
  },

  removeCounter(permId, counterType, count = 1) {
    this._invalidate();
    const perm = this.getPermById(permId);
    if (!perm || !perm.counters) return;
    const had = perm.counters[counterType] || 0;
    perm.counters[counterType] = Math.max(0, had - count);
    if (perm.counters[counterType] === 0) {
      delete perm.counters[counterType];
      if (perm.counterTimestamps) delete perm.counterTimestamps[counterType];
    }
    this._syncCounterEffects(permId);
    if (counterType === 'lore') { this._applyChapters(perm, had); this._applyFiredMarkers(permId); this._applyChapterPhase(perm, perm.counters.lore || 0); this._applyChapterRing(perm, had); this._missChapters(perm, had); }
  },

  _syncCounterEffects(permId) {
    const perm = this.getPermById(permId);
    if (!perm) return;
    this.effects = this.effects.filter(e => !(e.sourceId === permId && e._isCounterEffect));
    this.effects.push(...this._counterEffectsFor(perm));
  },

  /* The effects a permanent's counters make (P/T counters in layer 7c, keyword counters in layer
     6), from `perm.counters`; the engine's resolution board passes a permanent with the counters
     it had when a spell was added. */
  _counterEffectsFor(perm) {
    const permId = perm.id, out = [];
    // CR 122.1b names the keyword counters ("echo", "shield" and "training" are kinds of counter, not of keyword); the second line is of no card so far.
    const KW_COUNTERS = [
      'flying','first strike','double strike','deathtouch','decayed','exalted','haste','hexproof','indestructible','lifelink','menace','reach','shadow','trample','vigilance',
      'defender','fear','intimidate','shroud','wither','infect','prowess','ward',
    ];

    for (const [type, count] of Object.entries(perm.counters || {})) {
      if (count <= 0) continue;
      // Match any P/T counter pattern: +N/+N, -N/-N, +N/-N, +N/+0, etc.
      const ptMatch = type.match(/^([+-]\d+)\/([+-]\d+)$/);
      if (ptMatch) {
        out.push({
          id: `${permId}_counter_${type}`, layer: '7c', type: EFFECT_TYPE.ADD_COUNTERS,
          params: { counterType: type, count, powerMod: parseInt(ptMatch[1]), toughnessMod: parseInt(ptMatch[2]) },
          appliesTo: null, scope: 'targeted', selfTarget: true,
          sourceId: permId, sourceName: perm.name, timestamp: perm.counterTimestamps?.[type] || perm.timestamp,
          ownerId: perm.owner || 'player_0',
          desc: `${count}x ${type} counter${count !== 1 ? 's' : ''}`, _isCounterEffect: true,
        });
      } else if (KW_COUNTERS.includes(type.toLowerCase())) {
        const keyword = type.charAt(0).toUpperCase() + type.slice(1);
        out.push({
          id: `${permId}_counter_${type}`, layer: '6', type: EFFECT_TYPE.KEYWORD_COUNTER,
          params: count > 1 ? { keyword, count } : { keyword },
          appliesTo: null, scope: 'targeted', selfTarget: true,
          sourceId: permId, sourceName: perm.name, timestamp: perm.counterTimestamps?.[type] || perm.timestamp,
          ownerId: perm.owner || 'player_0',
          desc: `${keyword} counter`, _isCounterEffect: true,
        });
      } else if (type.toLowerCase() === 'hone') {
        // "Each hone counter on an Equipment grants +1/+0 to equipped creature" (CR 122.1j): of the counter, not of the Equipment's text, so it
        // is there though the Equipment has no abilities, and on nothing that is no Equipment.
        out.push({
          id: `${permId}_counter_${type}`, layer: '7c', type: EFFECT_TYPE.MODIFY_PT,
          params: { power: count, toughness: 0 },
          asLongAsCondition: (_st, allStates) => { const own = allStates && allStates.get(permId); return !own || own.subtypes.includes('Equipment'); },
          appliesTo: null, scope: 'targeted', selfTarget: false,
          get targetId() { return Battlefield._attachedTargetOf(permId); }, set targetId(_id) { /* Always what it is attached to. */ },
          sourceId: permId, sourceName: perm.name, timestamp: perm.counterTimestamps?.[type] || perm.timestamp,
          ownerId: perm.owner || 'player_0',
          desc: `${count === 1 ? 'A hone counter gives' : `${count} hone counters give`} equipped creature +${count}/+0.`, _isCounterEffect: true,
        });
      }
    }
    return out;
  },

  /* Write a card face's printed characteristics onto a permanent (flipCard, switchSplitFace). */
  _setFaceData(perm, card, resolvedCard) {
    const types = parseTypeLine(resolvedCard.type_line || '');
    const oracleText = _faceOracleText(card, resolvedCard, perm.isToken);
    perm.name = resolvedCard.name;
    perm.printedTypes = types.types;
    perm.printedSupertypes = types.supertypes;
    perm.printedSubtypes = types.subtypes;
    perm.printedPower = resolvedCard.power !== undefined ? parseInt(resolvedCard.power) || 0 : null;
    perm.printedToughness = resolvedCard.toughness !== undefined ? parseInt(resolvedCard.toughness) || 0 : null;
    perm.printedAbilities = extractAbilities(oracleText);
    _addIntrinsicLandMana(perm.printedAbilities, types.subtypes);
    perm.printedColors = resolvedCard.colors || [];
    perm.manaCost = resolvedCard.mana_cost || '';
    // (As createPermanent reads it: a modal double-faced card's face has a mana cost of its own, a transforming card's back face none, so the
    // front face's mana value, CR 712.8e.)
    perm.manaValue = _faceManaValue(card, resolvedCard);
    perm.oracleText = oracleText;
    perm.oracleCounterTypes = _extractOracleCounterTypes(resolvedCard.oracle_text || '', types.subtypes, types.types);
    perm.isManualEffect = types.types.includes('Instant') || types.types.includes('Sorcery');
    // What the other face's own text makes of the permanent, as when that face is added (a saved board restores it at that face): its
    // Saga / Class / leveler / Spacecraft data, the flags the parser sets (dropped first, re-set by the parse that follows), the choices it
    // asks for (a value kept only where this face asks for it too) and its X (unset, as a restore without a value leaves it).
    _setFaceMechanics(perm, resolvedCard, types);
    for (const k of Object.keys(perm)) if (PARSER_PERM_FLAGS.has(k) || /^additionalCostLabel\d*$/.test(k)) delete perm[k];
    const hadChoice = {};
    for (const [needs, value] of FACE_CHOICE_KEYS) { if (perm[needs]) hadChoice[needs] = perm[value]; delete perm[needs]; delete perm[value]; }
    delete perm.abilityChoiceCount; delete perm.abilityChoices; delete perm.chosenPlayerNotYou; delete perm.formChoices; delete perm.optionChoice; delete perm.cardNameCount;
    delete perm.originalOracleText;
    this._setFaceChoices(perm, card, resolvedCard.oracle_text || '', resolvedCard.oracle_text || '');
    for (const [needs, value] of FACE_CHOICE_KEYS) if (perm[needs] && hadChoice[needs] != null) perm[value] = hadChoice[needs];
    if (this._faceHasX(resolvedCard)) {
      perm.hasXValue = true;
      perm.xValue = null;
      perm.originalOracleText = perm.originalOracleText || resolvedCard.oracle_text || '';
    } else { delete perm.hasXValue; delete perm.xValue; }
    if (perm.originalOracleText !== undefined || perm.hasXValue) perm.originalCard = perm.originalCard || card;
  },

  /* Flip a transformable card to its other face. Re-creates permanent properties from the new face. */
  flipCard(permId) {
    const perm = this.getPermById(permId);
    if (!perm || !perm.isTransformable || !perm.scryfallData?.card_faces) return;
    const newFaceIndex = perm.activeFaceIndex === 0 ? 1 : 0;
    const attachedTo = this._attachedTargetOf(permId);
    const card = perm.scryfallData;
    const resolvedCard = _resolveCardFace(card, newFaceIndex);
    this._setFaceData(perm, card, resolvedCard);
    perm.imageUri = resolvedCard.image_uris?.small || resolvedCard.image_uris?.normal || null;
    perm.activeFaceIndex = newFaceIndex;

    // Re-parse effects for the new face
    this.effects = this.effects.filter(e => !(e.sourceId === permId && !e._isCounterEffect));
    const newEffects = parseCardEffects(perm, resolvedCard);
    this.effects.push(...newEffects);

    // Re-sync counter effects since types may have changed
    this._syncCounterEffects(permId);
    this._stayAttached(perm, attachedTo);
    // The name changed: A/B labels are per name and controller (one Delver turned leaves the other two Delvers A and B, and the Aberration
    // unlabelled). updateLabels invalidates.
    this.updateLabels();
  },

  /* Switch a chooseable-face (split/aftermath) card to a specific face. */
  switchSplitFace(permId, faceIndex) {
    const perm = this.getPermById(permId);
    if (!perm || !perm.isChooseableFace || !perm.scryfallData?.card_faces) return;
    this._invalidate();
    const attachedTo = this._attachedTargetOf(permId);
    const card = perm.scryfallData;
    const newFaceIndex = faceIndex !== undefined ? faceIndex : ((perm.activeFaceIndex + 1) % card.card_faces.length);
    const resolvedCard = _resolveCardFace(card, newFaceIndex);
    this._setFaceData(perm, card, resolvedCard);
    perm.activeFaceIndex = newFaceIndex;
    // Each side of a double-faced token has its own art (split halves share one image).
    if (card.layout === 'double_faced_token') perm.imageUri = resolvedCard.image_uris?.small || resolvedCard.image_uris?.normal || perm.imageUri;
    perm.manaValue = _faceManaValue(card, resolvedCard);
    // A non-spell face clears the isSpell flag addSpell() may have set (else an adventure perm switched to its creature face shows the Spell inspector).
    if (!perm.isManualEffect) perm.isSpell = false;

    this.effects = this.effects.filter(e => !(e.sourceId === permId && !e._isCounterEffect));
    const newEffects = parseCardEffects(perm, resolvedCard);
    this.effects.push(...newEffects);
    this._syncCounterEffects(permId);
    this._stayAttached(perm, attachedTo);
    this.updateLabels();
  },
  /* An Equipment or Aura that is turned over stays on what it is attached to when its other face is one too (Neglected Heirloom, a double-faced Role),
     with a new timestamp (CR 613.7g). What it can't be on, setTarget turns away. */
  _stayAttached(perm, attachedTo) {
    if (attachedTo && this.getPermById(attachedTo) && (perm.printedSubtypes || []).some(t => /^(?:Equipment|Aura)$/.test(t))) this._attachPermTo(perm.id, attachedTo);
  },

  /* The doors a permanent has now: { faces, locked }, those of the Room it is a copy of if it is one; null when it is no Room. The unlocked
     designations are the permanent's own (perm.roomLocked, CR 709.5c), whatever Room it is; one that never had any has both doors locked. */
  roomOf(permId) {
    const perm = this.getPermById(permId);
    if (!perm || perm.isFaceDown) return null;
    const faces = perm._copied ? (perm._copied.card.room || {}).faces : perm.isRoom && perm.roomFaces;
    return faces ? { faces, locked: perm.roomLocked || faces.map(() => true) } : null;
  },

  /* Toggle the locked/unlocked state of one door of a Room, or of a copy of one. */
  toggleRoomLock(permId, faceIndex) {
    this._invalidate();
    const perm = this.getPermById(permId), room = this.roomOf(permId);
    if (!room) return;
    perm.roomLocked = room.locked.map((locked, i) => i === faceIndex ? !locked : locked);
    // (A copy's effects are read again by syncCopies; a Room that is a copy has its own set aside there.)
    if (!perm.isRoom) return;
    if (perm._copied) this._setAsideRoom(perm);
    else this._applyRoomLocks(perm);
  },

  /* Rebuild a Room's rules text and effects from its unlocked doors only (a locked door has no abilities); also run when a Room is added or restored. */
  _applyRoomLocks(perm) {
    const permId = perm.id;
    const activeOracle = perm.roomFaces.filter((_, i) => !perm.roomLocked[i]).map(f => f.oracle_text || '').filter(Boolean).join('\n');

    let oracleText = _stripReminderText(activeOracle);
    const cardName = perm.scryfallData?.name || perm.name;
    oracleText = _replaceProperNounSelfRef(perm.name, oracleText, perm.isToken, _hasShortName(perm, perm.scryfallData));
    if (cardName !== perm.name) oracleText = _replaceProperNounSelfRef(cardName, oracleText, perm.isToken, _hasShortName(perm, perm.scryfallData));
    perm.oracleText = oracleText;
    perm.printedAbilities = extractAbilities(oracleText);
    _addIntrinsicLandMana(perm.printedAbilities, perm.printedSubtypes);

    this.effects = this.effects.filter(e => !(e.sourceId === permId && !e._isCounterEffect));
    // Use the active (filtered) oracle text so only unlocked room effects are parsed.
    const newEffects = parseCardEffects(perm, { name: cardName, oracle_text: oracleText });
    this.effects.push(...newEffects);
    this._syncCounterEffects(permId);
  },

  evaluate() {
    if (!this.inspectedId) return null;
    const perm = this.getPermById(this.inspectedId);
    if (!perm) return null;
    // isManualEffect perms (Instant/Sorcery faces not added via addSpell) are excluded from allStates in evaluatePermanent, which would crash
    // at snapshotState(undefined); renderInspector handles them via its spell-details branch.
    if (perm.isManualEffect) return null;
    this._syncGraveyardSources();
    // Return cached trace if available (precomputed during getAllFinalStates).
    if (this._inspectorCacheVersion === this._cacheVersion) {
      const cached = this._inspectorCache.get(this.inspectedId);
      if (cached) return cached;
    }
    // (One run gives every permanent's state and trace.)
    this.getAllFinalStates();
    return this._inspectorCache.get(this.inspectedId) || null;
  },

  /* A static ability of a card in a graveyard ("As long as this card is in your graveyard and you control a Mountain, creatures you control
     have haste" — Anger, Brawn, Wonder, Filth, Valor; Riftstone Portal) works from there (CR 113.6b): each such card has a source of its own,
     like an emblem's (no permanent, never a target or counted; isGraveyardSource), controlled by the graveyard's owner, made from those
     lines alone and kept in step with the graveyards. Its timestamp is when it was put there (CR 613.7d). Not saved: a restore rebuilds them. */
  _graveyardTimestamps(pl) {
    const at = {};
    (pl.graveyard || []).forEach((card, i) => {
      const source = this._gySources && this.getPermById(this._gySources.get(card));
      if (source && at[i] === undefined && (pl.graveyard || []).indexOf(card) === i) at[i] = source.timestamp;
    });
    return Object.keys(at).length ? at : undefined;
  },

  /* The board opened again: each of them where it was in timestamp order, on the lists too. One with no time saved (an older board) is the newest. */
  _restoreGraveyardSources(data) {
    this._syncGraveyardSources();
    let last = Math.max(0, ...this.permanents.filter(p => !p.isGraveyardSource).map(p => p.timestamp || 0), ...this.effects.map(e => e.timestamp || 0));
    for (const [card, id] of this._gySources) {
      const source = this.getPermById(id), pl = source && this.getPlayer(source.owner);
      if (!pl) continue;
      const saved = ((data.players || []).find(x => x.id === pl.id) || {}).graveyardTimestamps || {};
      const ts = source.timestamp = saved[pl.graveyard.indexOf(card)] || ++last;
      const own = this.effects.filter(e => e.sourceId === id);
      for (const e of own) e.timestamp = ts;
      const later = (p) => !!p && p !== source && p.timestamp > ts;
      const putBefore = (list, mine, isLater) => {
        const rest = list.filter(x => !mine.includes(x)), at = rest.findIndex(isLater);
        return at < 0 ? [...rest, ...mine] : [...rest.slice(0, at), ...mine, ...rest.slice(at)];
      };
      this.effects = putBefore(this.effects, own, e => later(this.getPermById(e.sourceId)));
      this.permanents = putBefore(this.permanents, [source], later);
    }
    this._invalidate();
  },

  _syncGraveyardSources() {
    if (!this._gySources) this._gySources = new Map();   // card object → source id
    const live = new Set();
    let changed = false;
    for (const pl of this.players || []) {
      for (const card of pl.graveyard || []) {
        if (!card || live.has(card)) continue;
        const text = _graveyardStaticText(card);
        if (!text) continue;
        live.add(card);
        const had = this._gySources.get(card);
        const old = had && this.getPermById(had);
        if (old && old.owner === pl.id) continue;
        if (old) this._dropGraveyardSource(had);
        const face = _zoneCardFront(card);
        const ts = this.nextTimestamp++;
        const pseudo = {
          id: 'gysrc_' + pl.id + '_' + ts, name: face.name || card.name || '', timestamp: ts,
          owner: pl.id, controller: pl.id,
          printedTypes: [], printedSupertypes: [], printedSubtypes: [], printedPower: null, printedToughness: null,
          printedAbilities: [], printedColors: face.colors || card.colors || [], manaValue: 0, manaCost: '',
          oracleText: text, imageUri: (face.image_uris || card.image_uris || {}).normal || '',
          isManualEffect: false, isEmblem: true, isGraveyardSource: true, isToken: false, counters: {}, scryfallData: card,
        };
        this.permanents.push(pseudo);
        this._invalidate();
        this.effects.push(...parseCardEffects(pseudo, { name: pseudo.name, oracle_text: text, type_line: face.type_line || card.type_line || '', colors: pseudo.printedColors, cmc: 0 }));
        this._gySources.set(card, pseudo.id);
        changed = true;
      }
    }
    for (const [card, id] of [...this._gySources]) {
      if (live.has(card)) continue;
      this._dropGraveyardSource(id);
      this._gySources.delete(card);
      changed = true;
    }
    if (changed) this._invalidate();
  },
  _dropGraveyardSource(id) {
    this.permanents = this.permanents.filter(p => p.id !== id);
    this.effects = this.effects.filter(e => e.sourceId !== id);
    this._invalidate();
  },

  /* Effects on "that creature" of a fired "…becomes a copy of another target creature …. If you do, this card and that creature each get
     +2/+0" (Gogo, Mysterious Mime) sit on whatever the same ability's copy picker holds, and on nothing until it holds something. */
  _syncCopyFollowers() {
    for (const e of this.effects) {
      if (!e._followsCopyTarget) continue;
      const copy = this.effects.find(c => c.sourceId === e.sourceId && c.type === EFFECT_TYPE.COPY);
      e.targetId = (copy && copy.params && copy.params._copyTargetPermId) || null;
    }
  },

  /* Return Map<permId, finalState> for ALL real permanents. Runs the pipeline once
     (evaluateAllPermanents), which also records every permanent's inspector trace. */
  getAllFinalStates() {
    this._syncGraveyardSources();
    if (this._cachedFinalStatesVersion === this._cacheVersion && this._cachedFinalStates !== null) return this._cachedFinalStates;
    this._syncCopyFollowers();
    const realPerms = this.permanents.filter(p => !p.isManualEffect);
    this._playerCounterRules = [];
    this._chapterPhases = [];
    // One pipeline run gives every permanent's final state and its inspector trace. (No shortcut for a board without effects: its lines under
    // a condition, the side it chose and who controls what are the engine's to say there too: Grand Abolisher, Outpost Siege.)
    const traces = realPerms.length ? evaluateAllPermanents(realPerms, this.effects) : new Map();
    const r = realPerms.length ? traces.get(realPerms[0].id) : null;
    this._cachedFinalStates = new Map(realPerms.map(p => [p.id, r.finalStates.get(p.id)]));
    this._cachedFinalStatesVersion = this._cacheVersion;
    if (r) { this._playerCounterRules = r.playerCounterRules; this._chapterPhases = r.chapterPhases; }
    // Keep every permanent's inspector trace so card clicks require no dependency work.
    this._inspectorCache = traces;
    this._inspectorCacheVersion = this._cacheVersion;
    return this._cachedFinalStates;
  },

  /* Get post-Layer-1 state for a permanent (copiable values).
     Returns the state after Layer 1 effects are applied, which is what a copy sees. */
  getPostLayer1State(permId) {
    const realPerms = this.permanents.filter(p => !p.isManualEffect);
    const perm = realPerms.find(p => p.id === permId);
    if (!perm) return null;
    if (this.effects.length === 0) return null;
    const r = evaluatePermanent(perm, realPerms, this.effects, permId);
    if (!r || !r.layers || r.layers.length === 0) return null;
    // Layer 1 is the first layer (id '1')
    const layer1 = r.layers.find(l => l.id === '1');
    return layer1 ? layer1.stateAfter : null;
  },

  /* ---- Spell tracking (instants/sorceries being cast) ---- */

  /* Add a spell as a pseudo-permanent so continuous effects (Firesong, Swirl, etc.) can be evaluated against it via the normal layer engine.
     Spells do not produce their own static effects — they are targets only. */
  addSpell(card, opts = {}) {
    learnTypesFromCard(card);
    // Snapshot the board BEFORE adding the spell so the camera popup shows what it is cast into (as trigger/activated fire-time snapshots do).
    const firedAtSnapshot = this._buildFiredAtSnapshot(opts.firedAtStates);
    const perm = createPermanent(card, this.nextTimestamp++, opts);
    perm.isSpell = true;
    perm.isManualEffect = false; // createPermanent auto-sets this for Instants/Sorceries; clear it so spell perms join evaluation
    // (Cast by one player, owned by another - Act of Treason out of the exile of its owner: "you" is who cast it, CR 109.5.)
    if (opts.controller) perm.controller = opts.controller;
    if (opts.owner) perm.owner = opts.owner;
    if (perm.controller !== perm.owner) perm._enteredUnderControlOf = perm.controller;
    perm._firedAtSnapshot = firedAtSnapshot;
    // For conditions read as the spell resolves.
    perm._castStates = firedAtSnapshot.states;
    // The graveyards as the spell resolves (cast), for its graveyard counts and conditions.
    if (/\bgraveyards?\b/i.test(perm.oracleText || '')) perm._firedAtGraveyards = _snapshotGraveyards();
    perm._firedAtPlayers = _snapshotPlayers();
    // "Creatures the active player controls attack this turn if able" (Siren's Call): whose turn it is as the spell is cast.
    if (/\bthe active player controls\b/i.test(perm.oracleText || '')) perm._chosenPlayerAtFire = opts.activePlayerAtCast || _activePlayerFor('', perm.controller) || undefined;
    this.permanents.push(perm);
    // Parse spell effects so the inspector can show a target picker (e.g. Viridescent Wisps, Oracle's Restoration)
    const resolvedForParse = _resolveCardFace(card, opts.faceIndex || 0);
    const newEffects = parseCardEffects(perm, resolvedForParse);
    for (const eff of newEffects) eff.isSpellEffect = true;
    this._flagColorChoice(perm, newEffects);
    this.effects.push(...newEffects);
    if (newEffects.some(e => e.params && e.params.randomController)) this._rollControllers(perm);
    // "Choose a creature type other than Wall. Each creature becomes that type" (Standardize): chosen from the spell's own input, written into the text before re-parsing.
    {
      const choiceText = resolvedForParse.oracle_text || '';
      for (const [re, needsKey, valueKey] of [
        // ("… for each permanent of the chosen type you control" — Pack's Disdain.)
        [/\bchoose a creature type\b[^.]*\.[^\n]*\b(?:that|the chosen) type\b|\bcreature type of your choice\b/i, 'needsChosenCreatureType', 'chosenCreatureType'],
        [/\bchoose a basic land type\b[^.]*\.[^\n]*\bthat type\b|\bbasic land type of your choice\b/i, 'needsChosenLandType', 'chosenLandType'],
        // "Choose a nonbasic land type. Each land you control of that type …" (March from Velis Vel).
        [/\bchoose a nonbasic land type\b[^.]*\.[^\n]*\bthat type\b/i, 'needsChosenLandType', 'chosenLandType'],
        [/\bchoose a land type and a basic land type\b|^choose left or right\. starting with you\b/im, 'needsChosenOption', 'chosenOption'],
        // "Choose a color. X target creatures gain protection from the chosen color" (Prismatic Boon, Brave the Elements): asked for and written into the text.
        [/\bchoose a color\b(?!\s+word)[^.]*\.[^\n]*\b(?:the chosen color|that color)\b/i, 'needsChosenColor', 'chosenColor'],
      ]) {
        if (!re.test(choiceText) || perm[needsKey]) continue;
        if (needsKey === 'needsChosenOption') perm.optionChoice = _optionChoiceOf(choiceText);
        perm[needsKey] = true;
        perm[valueKey] = null;
        perm.originalOracleText = perm.originalOracleText || choiceText;
        perm.originalCard = perm.originalCard || resolvedForParse;
      }
    }
    // A spell with a variable X ("Target creature gets -X/-X until end of turn") gets the same X value as a permanent does in addPermanent:
    // asked for when cast, adjustable afterwards from the X input, and substituted into the text before parsing.
    const spellOracle = resolvedForParse.oracle_text || '';
    const spellHasX = this._faceHasX(resolvedForParse);
    if (spellHasX) {
      perm.hasXValue = true;
      perm.xValue = null;
      perm.originalOracleText = spellOracle;
      perm.originalCard = resolvedForParse;
      const xVal = opts.suppressPrompt
        ? (opts.xValue != null ? String(opts.xValue) : 'X')
        : prompt('This spell has a variable X value. Enter the value of X (number, or "X" to leave as variable):', '0');
      const xNum = parseInt(xVal);
      if (!isNaN(xNum) && xNum >= 0) this.setXValue(perm.id, xNum);
    }
    this.updateLabels();
    this._invalidate();
    // (The parse has the first modes on. Of modes with costs or that may repeat, those that fit; and all of them where nothing is left to choose.)
    const instead = perm.modalRule && perm.modalRule.instead;
    if (!this._restoringBoard && (perm.modalRepeatable || (instead && !instead.may && instead.max !== Infinity && this._modalInsteadHolds(perm)))) this.fitModes(perm.id, true);
    // "All permanents you control phase out." (Teferi's Protection): done as it resolves.
    if (this.effects.some(e => e.sourceId === perm.id && e._phaseWho)) this._applyFiredPhase(perm.id);
    this._chooseOnlyArmy(perm.id);
    return perm;
  },

  /* Counts of each type, subtype and supertype across all permanents, plus combo trait counts and devotion, from final evaluated states
     when available, else printed values. Returns { types: Map, subtypes: Map, supertypes: Map, combos: Map,
     devotion: {W,U,B,R,G}, nonbasicLands: number, basicLands: number, … } */
  getBattlefieldTypeCounts() {
    const counts = { types: new Map(), subtypes: new Map(), supertypes: new Map(),
                     combos: new Map(), devotion: { W: 0, U: 0, B: 0, R: 0, G: 0 },
                     basicLands: 0, nonbasicLands: 0, creatureTypeCount: new Map(),
                     counters: new Map(), totalCounters: 0, countersByPerm: new Map() };
    const realPerms = this.permanents.filter(p => !p.isManualEffect && !p.isSpell);
    if (realPerms.length === 0) return counts;
    const finalStates = this.getAllFinalStates();

    for (const p of realPerms) {
      const state = finalStates.get(p.id);
      const types = state ? state.types : p.printedTypes;
      const subtypes = state ? state.subtypes : (p.printedSubtypes || []);
      const supertypes = state ? state.supertypes : (p.printedSupertypes || []);
      const manaCost = state ? (state.manaCost || '') : (p.manaCost || '');

      for (const t of types) counts.types.set(t, (counts.types.get(t) || 0) + 1);
      for (const st of subtypes) counts.subtypes.set(st, (counts.subtypes.get(st) || 0) + 1);
      for (const sup of supertypes) counts.supertypes.set(sup, (counts.supertypes.get(sup) || 0) + 1);

      if (types.includes('Land')) counts[supertypes.includes('Basic') ? 'basicLands' : 'nonbasicLands']++;

      // Compute devotion from mana costs
      for (const ch of manaCost) {
        if (counts.devotion[ch] !== undefined) counts.devotion[ch]++;
      }

      const allTraits = [...supertypes, ...types, ...subtypes];
      const n = allTraits.length;
      for (let i = 0; i < n; i++) {
        const a = allTraits[i];
        for (let j = i + 1; j < n; j++) {
          const key2 = a + ' ' + allTraits[j];
          counts.combos.set(key2, (counts.combos.get(key2) || 0) + 1);
          for (let k = j + 1; k < n; k++) {
            const key3 = key2 + ' ' + allTraits[k];
            counts.combos.set(key3, (counts.combos.get(key3) || 0) + 1);
            for (let l = k + 1; l < n; l++) {
              const key4 = key3 + ' ' + allTraits[l];
              counts.combos.set(key4, (counts.combos.get(key4) || 0) + 1);
            }
          }
        }
      }

      counts.creatureTypeCount.set(p.id, subtypes.filter(s => TypeCatalog.creatureTypes.size > 0 ? TypeCatalog.isCreatureType(s) : true).length);

      // Track counters per permanent and across the board
      const permCounters = state ? (state.counters || {}) : (p.counters || {});
      let permCounterTotal = 0;
      for (const [cType, cCount] of Object.entries(permCounters)) {
        if (cCount > 0) {
          counts.counters.set(cType, (counts.counters.get(cType) || 0) + cCount);
          permCounterTotal += cCount;
        }
      }
      counts.totalCounters += permCounterTotal;
      counts.countersByPerm.set(p.id, { total: permCounterTotal, types: { ...permCounters } });
    }
    return counts;
  },

  /* Shared: compute state after Layer 1 + Layer 3 effects applied before a given source. */
  _computeLayer3State(permId, beforeSourceId) {
    const allPerms = this.permanents.filter(p => !p.isManualEffect);
    const allStates = new Map();
    for (const p of allPerms) allStates.set(p.id, createBaseState(p));
    // Apply Layer 1 (COPY) effects first
    for (const eff of this.effects.filter(e => e.layer === '1').sort((a, b) => a.timestamp - b.timestamp)) {
      for (const p of allPerms) {
        const st = allStates.get(p.id);
        if (st && effectAppliesToPerm(eff, st, p, p.id, allStates)) applyEffect(st, eff);
      }
    }
    // Apply Layer 3 effects (exchange/volrath first for dependency priority)
    const layer3Effects = this.effects
      .filter(e => e.layer === '3' && e.sourceId !== beforeSourceId)
      .sort((a, b) => a.timestamp - b.timestamp);
    const isExchangeOrVolrath = (e) => e.params.changeType === 'exchange_text' || e.params.changeType === 'volrath_text';
    const sorted = [...layer3Effects.filter(isExchangeOrVolrath), ...layer3Effects.filter(e => !isExchangeOrVolrath(e))];
    const ctx = { exchangeApplied: new Set() };
    for (const eff of sorted) {
      for (const p of allPerms) {
        const st = allStates.get(p.id);
        if (!st || !effectAppliesToPerm(eff, st, p, p.id, allStates)) continue;
        if (eff.type === EFFECT_TYPE.TEXT_CHANGE && isExchangeOrVolrath(eff)) eff._allStates = allStates;
        applyEffect(st, eff, ctx);
      }
    }
    return allStates.get(permId);
  },

  getLayer3Text(permId, beforeSourceId) {
    const perm = this.getPermById(permId);
    if (!perm) return '';
    const state = this._computeLayer3State(permId, beforeSourceId);
    return state ? state.oracleText : perm.oracleText;
  },

  getLayer3Subtypes(permId, beforeSourceId) {
    const perm = this.getPermById(permId);
    if (!perm) return [];
    const state = this._computeLayer3State(permId, beforeSourceId);
    return state ? [...state.subtypes] : [...perm.printedSubtypes];
  },

  // Full characteristics (name, types, subtypes, …) as the card appears at the end of Layer 3 — after copy + text-changing effects but BEFORE
  // Layer 4 type changes. Used by the text-change modal so the displayed card matches the layer it edits.
  getLayer3State(permId, beforeSourceId) {
    return this._computeLayer3State(permId, beforeSourceId) || null;
  },

  addCommander(card) {
    learnTypesFromCard(card);
    const face = _resolveCardFace(card, 0);
    const imageUri = face.image_uris?.normal || card.image_uris?.normal || '';
    this.commanders.push({ card, name: face.name || card.name, imageUri, castCount: 0, linkedPermId: null });
  },

  // Times the commander at this index was cast from the command zone ("for each time you've
  // cast your commander / a commander").
  modifyCommanderCast(index, delta) {
    const c = this.commanders[index];
    if (c) c.castCount = Math.max(0, (c.castCount || 0) + delta);
  },

  // The commander at this index of the open tab's command zone onto the battlefield, as that
  // player's permanent; it is that commander from then on (isCommander).
  putCommanderOnBattlefield(index) {
    const commander = this.commanders[index];
    if (!commander) return null;
    const perm = this.addPermanent(commander.card, { isToken: _isTokenCard(commander.card) });
    if (perm) commander.linkedPermId = perm.id;
    return perm;
  },

  removeCommander(index) {
    this.commanders.splice(index, 1);
  },

  addEmblem(card) {
    this._invalidate();
    // (The Ring found by a search: its player is tempted once more, as nobody has a second such emblem.)
    if (_isRingEmblem(card) && !this._restoringBoard && card.oracle_text !== RING_ABILITIES[0]) {
      this.temptWithRing(this.activePlayerId);
      return this.getPermById((this.emblems.find(em => _isRingEmblem(em.card)) || {}).permId);
    }
    const dungeon = _dungeonFace(card);
    const face = dungeon || (card.card_faces ? card.card_faces[0] : card);
    const imageUri = face.image_uris?.normal || card.image_uris?.normal || '';
    const name = (dungeon && face.name) || card.name || face.name || '';
    const ts = this.nextTimestamp++;
    const emblemId = 'emblem_' + this.activePlayerId + '_' + ts;
    const oracleText = face.oracle_text || card.oracle_text || '';
    const colors = face.colors || card.colors || [];
    const pseudoPerm = {
      id: emblemId, name, timestamp: ts, owner: this.activePlayerId, controller: this.activePlayerId,
      printedTypes: ['Emblem'], printedSupertypes: [], printedSubtypes: [], printedPower: null, printedToughness: null,
      // (Its abilities, so a triggered or activated one can be fired from the Emblem panel: CR 114.4.)
      printedAbilities: extractAbilities(oracleText),
      printedColors: colors, manaValue: 0, manaCost: '', oracleText, imageUri,
      isManualEffect: false, isEmblem: true, isToken: false, counters: {}, scryfallData: card,
    };
    if (dungeon) Object.assign(pseudoPerm, { isDungeon: true, printedTypes: ['Dungeon'], printedSubtypes: parseTypeLine(face.type_line).subtypes });
    this.permanents.push(pseudoPerm);
    const fakeCard = { name, oracle_text: oracleText, type_line: card.type_line || 'Emblem', colors, cmc: 0 };
    // ("Choose a creature type. You get an emblem with "Creatures you control of the chosen type …"": the emblem asks, Oko, Shadowmoor Scion.)
    if (/\bof the chosen type\b/i.test(oracleText)) Object.assign(pseudoPerm, { needsChosenCreatureType: true, chosenCreatureType: null, originalOracleText: oracleText, originalCard: fakeCard });
    if (!dungeon) this.effects.push(...parseCardEffects(pseudoPerm, fakeCard));
    this.emblems.push({ card, name, imageUri, permId: emblemId });
    this.updateLabels();
    return pseudoPerm;
  },

  removeEmblem(index, { withRow = false } = {}) {
    this._invalidate();
    const emblem = this.emblems[index];
    if (emblem) {
      // (Taken away by the player: the row that gave it gives it no more.)
      const row = emblem.by && !withRow && this.getPermById(emblem.by);
      if (row) row._emblemRemoved = true;
      // (Without The Ring, its player was never tempted.)
      if (_isRingEmblem(emblem.card)) this.gameState.ringTempts = (this.gameState.ringTempts || 0) - this.ringTempted(this.activePlayerId);
      // (What was fired from it, a room of a dungeon since completed, outlives it as a permanent's ability does: removePermanent.)
      for (const p of this.permanents) {
        if (p.abilitySourceId === emblem.permId) p._leftSource = { card: emblem.card, isEmblem: true, owner: this.activePlayerId, controller: this.activePlayerId, name: p.name };
      }
      this.permanents = this.permanents.filter(p => p.id !== emblem.permId);
      this.effects = this.effects.filter(e => e.sourceId !== emblem.permId);
    }
    this.emblems.splice(index, 1);
    this.updateLabels();
  },

  // Every player's commanders, not just the open tab's: a commander is the permanent put onto the
  // battlefield from its owner's command zone, else (added from search) a permanent with the name
  // of one of its OWNER's commanders not yet on the battlefield. A stolen commander stays one.
  isCommander(permId) {
    if ((this.players || []).some(pl => (pl.commanders || []).some(c => c.linkedPermId === permId))) return true;
    const perm = this.getPermById(permId);
    if (!perm) return false;
    const owner = this.getPlayer(perm.owner || 'player_0');
    return !!owner && (owner.commanders || []).some(c => !c.linkedPermId && c.name === perm.name);
  },

  /* Is this commander (an entry of player.commanders) on the battlefield: the permanent it was put there as, or one its owner added by a search
     (as isCommander)? Then it is not in the command zone too. */
  commanderOnBattlefield(c) {
    const owner = (this.players.find(pl => (pl.commanders || []).includes(c)) || {}).id || 'player_0';
    return this.permanents.some(p => c.linkedPermId ? p.id === c.linkedPermId : !p.isManualEffect && !p.isEmblem && p.name === c.name && (p.owner || 'player_0') === owner);
  },

  getCommanderNames() {
    return this.commanders.map(c => c.name);
  },

  /* ─── Board persistence (serialize / restore) ───
     Battlefield.effects carry live appliesTo functions and are NOT JSON-serializable. Instead we capture a "recipe" (the Scryfall card + the
     user's choices/state for each permanent) and replay the existing add pipeline on restore. */
  serialize() {
    const isRealPerm = (p) =>
      p.scryfallData && !p.abilitySourceId && (!p.isEmblem || p.commandKind) &&
      !p._exchangeSourcePermId && !p._isCrewEffect && !p._isSaddleEffect;

    // Capture target intents from a given source's effects (real permanents and fired ability pseudo-perms alike).
    const captureTargets = (srcId) => {
      let primaryTarget = null, multiTarget = null, copySource = null, copyTargetPermId = null, refPermId = null;
      const slotTargets = {}, modalTargets = {}, modalTargetIds = {};
      const down = (this.getPermById(srcId) || {})._copyWhileDown;
      if (down) { copySource = down.card; copyTargetPermId = down.of; }
      // ("It's an Aura …. Attach it to target Forest", nothing picked yet: what it says of the card itself is no pick - Old-Growth Troll.)
      const unpicked = this.effects.some(e => e.sourceId === srcId && e._attachMarker === 'attach' && !e.targetId);
      for (const e of this.effects) {
        if (e.sourceId !== srcId) continue;
        if (e.type === EFFECT_TYPE.COPY && e.params && e.params.copySource) copySource = e.params.copySource;
        if (e.type === EFFECT_TYPE.COPY && e.params && e.params._copyTargetPermId) copyTargetPermId = e.params._copyTargetPermId;
        if (_takesFromRef(e) && e.params.refPermId) refPermId = e.params.refPermId;
        if (e.scope !== 'targeted' || e.selfTarget) continue;
        // (A mode's picks are the mode's: modalTargetIds.)
        if (e.targetIds && e.targetIds.length) {
          if (e.modalModeIndex !== undefined) modalTargetIds[e.modalModeIndex] = e.targetIds.slice();
          else multiTarget = e.targetIds.slice();
        }
        if (e._targetSlot !== undefined) { if (e.targetId) slotTargets[e._targetSlot] = e.targetId; }
        else if (e.modalModeIndex !== undefined) { if (e.targetId) modalTargets[e.modalModeIndex] = e.targetId; }
        // (Not the half pinned to the ability's own source — Deadly Dancer: the picked half is the target — nor one that follows the copy picker — Gogo.)
        else if (e.targetId && primaryTarget === null && !((e._sourceHalf || unpicked) && e._autoTargetSource) && !e._followsCopyTarget) primaryTarget = e.targetId;
      }
      if (!refPermId) refPermId = (this.getPermById(srcId) || {})._chosenRefPermId || null;   // (Tyrannical Pitlord's chosen creature.)
      return { primaryTarget, multiTarget, slotTargets, modalTargets, modalTargetIds, copySource, copyTargetPermId, refPermId };
    };

    // Capture per-effect user choices that re-parse alone won't reproduce: exchange text/control targets, swirl color, standard text-change
    // replacements, deadpool target, Volrath graveyard card, and modal-mode enable/disable. Null when there's nothing to restore.
    // Target ids are translated through idMap on restore.
    const captureChoices = (srcId) => {
      const c = {};
      for (const e of this.effects) {
        if (e.sourceId !== srcId) continue;
        const p = e.params || {};
        if (e.type === EFFECT_TYPE.TEXT_CHANGE) {
          if (p.changeType === 'exchange_text') {
            if (p.exchangeTargetA && p.exchangeTargetB) c.exchangeText = { a: p.exchangeTargetA, b: p.exchangeTargetB, texts: [p.snapshotTextA, p.snapshotTextB] };
            if (p.exchangeTargetId) Object.assign(c, { deadpool: p.exchangeTargetId, texts: [p.snapshotTextA, p.snapshotTextB] });
          } else if (p.changeType === 'color_global') {
            if (p.chosenColor) c.swirlColor = p.chosenColor;
          } else if (p.changeType === 'volrath_text') {
            if (p.graveyardCard) c.volrathCard = p.graveyardCard;
          } else if (p.replacements && p.replacements.length) {
            c.textChange = { targetId: e.targetId || null, replacements: p.replacements };
          }
        } else if (e.type === EFFECT_TYPE.CONTROL && p.exchangeControl) {
          if (p.exchangeTargetA && p.exchangeTargetB) c.exchangeControl = { a: p.exchangeTargetA, b: p.exchangeTargetB };
        } else if (e.type === EFFECT_TYPE.CONTROL && p.attachedToTarget) {
          if (p.attachedIds && p.attachedIds.length) c.attachedIds = p.attachedIds.slice();
        }
      }
      const rolledFor = this.getPermById(srcId);
      if (rolledFor && rolledFor._zoneCardPick) c.zoneCard = { ...rolledFor._zoneCardPick };
      if (rolledFor && rolledFor._rolledControllers) c.rolledControllers = { ...rolledFor._rolledControllers };
      const modalEffs = this.effects.filter(e => e.sourceId === srcId && e.modalModeIndex !== undefined);
      // (Also when none is disabled: a mode off by default and the only one with effects — Masterful Replication's copy mode — would come back off.)
      if (modalEffs.length) {
        c.modalDisabled = {};
        for (const e of modalEffs) c.modalDisabled[e.modalModeIndex] = !!e.disabled;
      }
      // Modes picked that do nothing here ("Draw two cards"): they count toward how many may be.
      const without = rolledFor && [...(rolledFor._unparseableActive || [])], times = rolledFor && Object.fromEntries(Object.entries(rolledFor._unparseableCounts || {}).filter(([, n]) => n));
      if (without && without.length) c.modesWithoutEffect = without;
      if (times && Object.keys(times).length) c.modeCountsWithoutEffect = times;
      return Object.keys(c).length ? c : null;
    };

    const perms = this.permanents.filter(isRealPerm).map(p => {
      const { primaryTarget, multiTarget, slotTargets, modalTargets, modalTargetIds, copySource, copyTargetPermId, refPermId } = captureTargets(p.id);
      return {
        id: p.id,
        // The card as printed: with an X, scryfallData has the value written in (addPermanent), which a restore would read as no X at all.
        scryfallData: (!p.isSpell && _ownFace(p).originalCard) || p.scryfallData,
        isSpell: !!p.isSpell,
        faceIndex: p.activeFaceIndex ?? 0,
        isToken: !!p.isToken,
        owner: p.owner || 'player_0',
        controller: p.controller || p.owner || 'player_0',
        timestamp: p.timestamp,
        arrived: p._arrived != null ? p._arrived : undefined,
        tapped: !!p.tapped,
        traits: Array.isArray(p.traits) ? p.traits.slice() : [],
        attackingPlayerId: p.attackingPlayerId || undefined,
        blockingId: p.blockingId || undefined,
        pairedWith: p.pairedWith || undefined,
        ringBearerOf: p.ringBearerOf || undefined,
        enteredWith: p.enteredWith ? { ...p.enteredWith } : undefined,
        enteredAsCopy: p.enteredAsCopy || undefined,
        turnMarks: p.turnMarks ? { ...p.turnMarks } : undefined,
        timesAttackedThisTurn: p.timesAttackedThisTurn || undefined,
        counters: { ...(p.counters || {}) },
        counterTimestamps: { ...(p.counterTimestamps || {}) },
        // Stickers (addSticker), only when there are some, so older boards read the same.
        stickers: (p.stickers && p.stickers.length) ? p.stickers.map(s => Object.assign({}, s)) : undefined,
        isFaceDown: !!p.isFaceDown,
        faceDownMode: p.faceDownMode || null,
        faceDownAs: p.faceDownAs || null,
        // Phasing (setPhasedOut): only when phased out, so older boards read the same.
        phasedOut: p.phasedOut || undefined,
        phasedOutBy: (p.phasedOut && p.phasedOutBy) || undefined,
        phasedOutWith: (p.phasedOut && p.phasedOutWith) || undefined,
        // What a spell's "attach … to …" attached (_applyFiredAttach).
        attach: p._attach ? p._attach.map(r => ({ ...r })) : undefined,
        // What a spell's "turn target … face down / up" turned (_applyFiredFace).
        face: p._face ? p._face.map(r => Object.assign({}, r)) : null,
        // Who a "this creature / all … phase out" phased out as it resolved (_applyFiredPhase).
        phaseGroup: p._phaseGroup ? { sig: p._phaseGroup.sig, ids: p._phaseGroup.ids.slice() } : undefined,
        emblemRemoved: p._emblemRemoved || undefined,
        // Who each chapter of a Saga phased out (_applyChapterPhase).
        // What each chapter of a Saga resolved on (cards-chapters.js).
        chapters: p._chapters && p._chapters.length ? p._chapters.map(r => ({ ...r, states: [...r.states.entries()] })) : undefined,
        missedChapters: p._missedChapters && p._missedChapters.length ? p._missedChapters.slice() : undefined,
        phasedChapters: p._phasedChapters && p._phasedChapters.length ? p._phasedChapters.map(r => ({ chapter: r.chapter, ids: r.ids.slice() })) : undefined,
        roomLocked: p.roomLocked ? p.roomLocked.slice() : null,
        flipped: p.flipped || undefined,
        cdaUserValue: p.cdaUserValue ?? null,
        rollResults: p.rollResults ? p.rollResults.slice() : undefined,
        classLevel: p.classLevel ?? null,
        hasXValue: !!p.hasXValue,
        xValue: p.xValue ?? null,
        additionalCostPaid: !!p.additionalCostPaid,
        additionalCostPaid2: !!p.additionalCostPaid2,
        additionalCostPaidMore: [3, 4, 5, 6].filter(n => p['additionalCostPaid' + n]),
        // (Its own choices, set aside while it is a copy; those it made as a copy are copyChoices.)
        chosenCreatureType: _ownFace(p).chosenCreatureType || null,
        chosenColor: _ownFace(p).chosenColor || null, copyColors: p.copyColors || undefined,
        chosenCardName: _ownFace(p).chosenCardName || null,
        copyChoices: this._copyChoicesOf(p),
        // Exile ids are reassigned in order on restore, so the chosen entry is saved by position.
        chosenExileIndex: p._chosenExileId && this.exile.some(e => e.id === p._chosenExileId)
          ? this.exile.findIndex(e => e.id === p._chosenExileId) : null,
        chosenLandType: _ownFace(p).chosenLandType || null,
        chosenCardType: _ownFace(p).chosenCardType || null,
        chosenAbilities: _ownFace(p).chosenAbilities || null,
        chosenSide: _ownFace(p).chosenSide || null,
        chosenForm: _ownFace(p).chosenForm || undefined,
        chosenOption: _ownFace(p).chosenOption || undefined,
        chosenParity: _ownFace(p).chosenParity || null,
        chosenPlayerId: _ownFace(p).chosenPlayerId || null,
        linkedCards: (p.linkedCards && p.linkedCards.length) ? p.linkedCards : null,
        // The graveyard card an Aura is on (Animate Dead), by its place in that graveyard.
        graveyardEnchant: (g => g ? { playerId: g.playerId, index: g.index } : null)(this.getGraveyardEnchant(p.id)),
        enteredUnderControlOf: p._enteredUnderControlOf || null,
        returnedPermId: p._returnedPermId || null,
        targetOpponentPlayerId: p._targetOpponentPlayerId || null,
        targetPlayerId: p._targetPlayerId || null,
        enchantedPlayerId: p._enchantedPlayerId || null,
        modalModeCounts: p.modalModeCounts || null,
        primaryTarget, multiTarget, slotTargets, modalTargets, modalTargetIds, copySource, copyTargetPermId, refPermId,
        choices: captureChoices(p.id),
        // A spell's graveyards as it was cast (_firedAtGraveyards): what its counts read.
        activePlayerAtCast: p.isSpell && p._chosenPlayerAtFire ? p._chosenPlayerAtFire : undefined,
        firedAtGraveyards: p.isSpell && p._firedAtGraveyards ? p._firedAtGraveyards : undefined,
        firedAtPlayers: p.isSpell ? p._firedAtPlayers : undefined,
        // Which of its "for as long as …" durations have begun or ended (cards-durations.js).
        durations: p._durations && p._durations.length ? p._durations.map(d => ({ ...d })) : undefined,
        // Camera/board-snapshot popup for a SPELL on the stack: the cast-time board picture. addSpell rebuilds it from the CURRENT board on
        // restore, so persist it. Spells have no separate _firedAtStates, so .states is captured here too. Restored verbatim (cast-time ids).
        firedAtSnapshot: p._firedAtSnapshot ? {
          states: p._firedAtSnapshot.states instanceof Map
            ? [...p._firedAtSnapshot.states.entries()]
            : Object.entries(p._firedAtSnapshot.states || {}),
          perms: this._picturePermsToSave(p._firedAtSnapshot.perms),
          mutateStacks: p._firedAtSnapshot.mutateStacks,
          bestowTargets: p._firedAtSnapshot.bestowTargets,
          activePlayerId: p._firedAtSnapshot.activePlayerId,
          players: p._firedAtSnapshot.players,
        } : null,
      };
    });

    // Fired abilities are pseudo-perms in the timeline (generic triggered/activated, command-zone, crew, saddle, equip, exchange). They carry
    // their own targets and their timestamp fixes their order, so they must be replayed on restore for a faithful board.
    const isFiredAbility = (p) =>
      p.abilitySourceId && (p.isTriggeredAbility || p.isActivatedAbility);

    const firedAbilities = this.permanents.filter(isFiredAbility).map(p => {
      const isCommandZone = String(p.abilitySourceId).startsWith('cmdzone_');
      let pseudoKind = 'ability';
      if (p._isCrewEffect) pseudoKind = 'crew';
      else if (p._isSaddleEffect) pseudoKind = 'saddle';
      else if (p._isEquipEffect) pseudoKind = 'equip';
      return {
        id: p.id,
        kind: p.isTriggeredAbility ? 'trigger' : 'activated',
        pseudoKind,
        sourceId: p.abilitySourceId,
        leftSource: p._leftSource || undefined,
        isCommandZone,
        commanderIdx: isCommandZone ? Number(String(p.abilitySourceId).slice('cmdzone_'.length)) : null,
        abilityIndex: p.abilityIndex,
        timestamp: p.timestamp,
        // (With an X of its own, the text is saved with the letter and the value beside it.)
        // (Likewise a creature or land type chosen as it resolves, so the choice can still be changed.)
        effectText: ((p.hasXValue || p.needsChosenCreatureType || p.needsChosenLandType || p.needsChosenParity) && p.originalOracleText) || p.oracleText || '',
        chosenCreatureType: (p.needsChosenCreatureType && p.chosenCreatureType) || undefined,
        chosenLandType: (p.needsChosenLandType && p.chosenLandType) || undefined,
        chosenParity: (p.needsChosenParity && p.chosenParity) || undefined,
        chosenPlayerAtFire: p._chosenPlayerAtFire || undefined,
        // Readings of the text as fired that the rewritten text no longer shows (_addAbilityPseudo, opts.saved).
        nonTargetingSelection: p._nonTargetingSelection || undefined,
        onePickPerPlayer: p._onePickPerPlayer || undefined,
        excludeAbilitySource: p._excludeAbilitySource || undefined,
        selfTriggerPinned: p._selfTriggerPinned || undefined,
        askedIf: p._askedIf || undefined, unmetIf: p._unmetIf || undefined,
        xValue: p.hasXValue ? (p.xValue ?? null) : null,
        hasXValue: !!p.hasXValue,
        cdaUserValue: p.cdaUserValue ?? null,
        name: p.name,   // (With the label its source had as it was fired.)
        rollResults: p.rollResults ? p.rollResults.slice() : undefined,
        linkedCards: (p.linkedCards && p.linkedCards.length) ? p.linkedCards : null,
        fullText: p.abilityFullText || '',
        chosenColor: p.chosenColor || null,
        chosenCardType: p.chosenCardType || null,
        additionalCostPaid: !!p.additionalCostPaid,
        additionalCostPaid2: !!p.additionalCostPaid2,
        additionalCostPaidMore: [3, 4, 5, 6].filter(n => p['additionalCostPaid' + n]),
        // effectText above is already rewritten ("it" → "target Pirate"); which "target X" subjects were guesses cannot be read back (see _addAbilityPseudo).
        guessedTargetSubjects: p._guessedTargetSubjects || null,
        owner: p.owner || 'player_0',
        controller: p.controller || p.owner || 'player_0',
        equipTargetId: p._equipTargetId || null,
        // What a fired "attach … to target …" attached, to what, and what it was attached to before (_applyFiredAttach), so removing it puts it back.
        attach: p._attach ? p._attach.map(r => ({ ...r })) : null,
        // What its Aura or Equipment was attached to as it was fired ("attach … to it": Super-Soldier Serum).
        attachHost: p._attachHost || undefined,
        // Its X, read once the Equipment is on (_readAttachX).
        attachX: p._attachX ? { ...p._attachX } : undefined,
        // What a fired "turn target … face down / up" turned (_applyFiredFace).
        face: p._face ? p._face.map(r => Object.assign({}, r)) : null,
        // Who a "this creature / all … phase out" phased out as it resolved (_applyFiredPhase).
        phaseGroup: p._phaseGroup ? { sig: p._phaseGroup.sig, ids: p._phaseGroup.ids.slice() } : undefined,
        emblemRemoved: p._emblemRemoved || undefined,
        // The source a {T} / {Q} cost tapped or untapped (_payTapCost).
        earlierTurn: p._earlierTurn || undefined,
        costTap: p._costTap ? { id: p._costTap.id, dir: p._costTap.dir } : undefined,
        returnedUnder: p._returnedUnder ? { ...p._returnedUnder } : undefined,
        // Or could not be untapped for it (_payTapCost).
        costUnpaid: p._costUnpaid ? { ...p._costUnpaid } : undefined,
        // Which of its "for as long as …" durations have begun or ended (cards-durations.js).
        durations: p._durations && p._durations.length ? p._durations.map(d => ({ ...d })) : undefined,
        // Player-level targets (chosen opponent / player / enchanted player) live on the pseudo-perm as on real perms: a triggered ability that
        // targets an opponent would otherwise lose its choice on restore.
        targetOpponentPlayerId: p._targetOpponentPlayerId || null,
        targetPlayerId: p._targetPlayerId || null,
        enchantedPlayerId: p._enchantedPlayerId || null,
        chapterOf: p._chapterOf || undefined,
        // The opponent one of a "for each opponent" ability's reflexive abilities is for (Nihiloor).
        forPlayerId: p._forPlayerId || null,
        // Fire-time board snapshot (CR 611.2c): a triggered/activated ability's continuous effect locks in WHICH permanents it affects when it
        // resolves; the engine evaluates membership against this frozen snapshot. It MUST be persisted: replaying the ability on restore
        // recomputes it from the current board, which can differ from fire time (e.g. the source's own combat-trick lord left play). Keys are
        // perm ids, translated through idMap on restore; entries for since-removed perms drop out.
        firedAtStates: p._firedAtStates ? [...p._firedAtStates.entries()] : null,
        // The graveyards as it resolved, for its graveyard counts and conditions.
        firedAtGraveyards: p._firedAtGraveyards || undefined,
        firedAtPlayers: p._firedAtPlayers || undefined,
        // Camera/board-snapshot popup: the rest of the fire-time board picture (perms, mutate stacks, bestow links, players). Persisted like
        // firedAtStates; .states is omitted (same data as firedAtStates, rebuilt from it verbatim on restore).
        firedAtSnapshot: p._firedAtSnapshot ? {
          perms: this._picturePermsToSave(p._firedAtSnapshot.perms),
          mutateStacks: p._firedAtSnapshot.mutateStacks,
          bestowTargets: p._firedAtSnapshot.bestowTargets,
          activePlayerId: p._firedAtSnapshot.activePlayerId,
          players: p._firedAtSnapshot.players,
        } : null,
        ...captureTargets(p.id),
        choices: captureChoices(p.id),
      };
    });

    const players = this.players.map(pl => ({
      id: pl.id,
      name: pl.name,
      gameState: JSON.parse(JSON.stringify(pl.gameState || {})),
      // (linkedPermId: the commander's permanent when put onto the battlefield from the command zone; translated through idMap on restore.)
      commanders: (pl.commanders || []).map(c => ({ card: c.card, castCount: c.castCount || 0, linkedPermId: c.linkedPermId || null })),
      graveyard: (pl.graveyard || []).slice(),
      // When each card that works from there (Anger) was put there, by its place: its effects keep that place in timestamp order.
      graveyardTimestamps: this._graveyardTimestamps(pl),
      libraryTop: pl.libraryTop || null,
      // (id and timestamp: an ability fired from the emblem names it as its source, and its effects keep their place in timestamp order.)
      emblems: (pl.emblems || []).map(em => {
        const ep = em.permId ? this.getPermById(em.permId) : null;
        return { card: em.card, id: em.permId || null, timestamp: ep ? ep.timestamp : null, chosenCreatureType: (ep && ep.chosenCreatureType) || undefined, ...(em.by ? { by: em.by, n: em.n } : {}) };
      }),
    }));

    const mutateStacks = this.mutateStacks.map(s => s.slice());
    const bestowTargets = [];
    for (const [k, v] of this.bestowTargets) bestowTargets.push([k, v]);

    const exile = (this.exile || []).map(e => ({
      card: e.card, owner: e.owner, exiledWithId: e.exiledWithId || null,
      counters: { ...(e.counters || {}) }, isFaceDown: !!e.isFaceDown,
    }));

    return packPictures({
      version: 1,
      perms, firedAbilities, players, exile, mutateStacks, bestowTargets,
      activePlayerId: this.activePlayerId,
      nextPlayerId: this.nextPlayerId,
      ...(this.leftPlayers.length ? { leftPlayers: this.leftPlayers.map(pl => ({ ...pl })) } : {}),
      explanationMode: this.explanationMode,
      ...(this.silverBorder ? { silverBorder: true } : {}),
      inspectedId: this.inspectedId,
    });
  },

  /* (While a board is restored nothing is phased by its spells and abilities as they are added
     again: what they phased out is saved on the permanents, _applyFiredPhase.) */
  restore(data) {
    this._restoringBoard = true;
    let out;
    try { out = this._restoreBoard(data); } finally { this._restoringBoard = false; }
    // (A board saved before the combat rules, Conor 2026-12-05, may have an attacker on another player's turn or a blocker nothing attacks: dropped as it is opened.)
    // (A duration saved as begun may be over on the board as it reads now; an ended one stays ended.)
    for (const p of this.permanents) if (!p.phasedOut && this.effects.some(e => e.sourceId === p.id && _chaptersOfEffect(e))) this._oldChapters(p);
    this.syncDurations();
    this.syncRing();
    this.syncEmblems();
    this.syncCombat();
    return out;
  },

  _restoreBoard(data) {
    if (!data || data.version !== 1) return false;
    data = unpackPictures(data);   // (cards-share.js)
    this.clear();
    // Every card's types before any card's text is read: a lord saved ahead of the only card
    // of a new type still knows it.
    for (const r of data.perms || []) learnTypesFromCard(r.scryfallData);
    for (const e of data.exile || []) learnTypesFromCard(e.card);
    for (const pl of data.players || []) {
      for (const c of pl.graveyard || []) learnTypesFromCard(c);
      for (const c of pl.commanders || []) learnTypesFromCard(c.card);
      if (pl.libraryTop) learnTypesFromCard(pl.libraryTop);
    }
    this.exile = [];
    this.nextExileId = 1;
    this.bestowTargets = new Map();
    this.mutateStacks = [];
    this.resetTriggerCounts();   // stale per-permId fire counts from the prior board

    // Rebuild players from saved data (clear() left a single default player).
    this.players = (data.players || []).map(pl => {
      const cmds = (pl.commanders || []).map(c => {
        const face = _resolveCardFace(c.card, 0);
        return {
          card: c.card,
          name: face.name || c.card.name,
          imageUri: face.image_uris?.normal || c.card.image_uris?.normal || '',
          castCount: c.castCount || 0,
          linkedPermId: null,
        };
      });
      return {
        id: pl.id,
        name: pl.name,
        // Merge saved state over a fresh default clone so share-link-stripped keys (left
        // at their default) come back correctly; full (file/autosave) state passes through.
        gameState: Object.assign(JSON.parse(JSON.stringify(DEFAULT_GAME_STATE)), JSON.parse(JSON.stringify(pl.gameState || {}))),
        commanders: cmds,
        graveyard: (pl.graveyard || []).slice(),
        libraryTop: pl.libraryTop || null,
        emblems: [],   // re-added via addEmblem below
      };
    });
    if (!this.players.length) { this.clear(); return false; }
    this.nextPlayerId = data.nextPlayerId || this.players.length;
    // (A player who left is at the table until what they cast and fired is made again.)
    for (const pl of data.leftPlayers || []) {
      this.players.push({ id: pl.id, name: pl.name, gameState: JSON.parse(JSON.stringify(DEFAULT_GAME_STATE)), commanders: [], graveyard: [], emblems: [] });
    }
    this.explanationMode = data.explanationMode || 'teaching';
    this.silverBorder = !!data.silverBorder;

    const savedActive = data.activePlayerId || this.players[0].id;
    const idMap = {};

    // The toggles of a permanent ("A permanent left the battlefield under your control this turn": Aether Revolt).
    const answerToggles = (np, r, text) => {
      if (r.additionalCostPaid) this.setAdditionalCostPaid(np.id, true);
      if (r.additionalCostPaid2) this.setAdditionalCostPaid(np.id, true, 2);
      for (const n of (r.additionalCostPaidMore || [])) this.setAdditionalCostPaid(np.id, true, n);
      // (An older board has "You have max speed" as a toggle of the card: now it is its controller's.)
      if (r.additionalCostPaid && !np.additionalCostLabel && /^Max speed [\u2014—]/im.test(text || '')) {
        const pl = this.getPlayer(r.controller || r.owner);
        if (pl) pl.gameState.hasMaxSpeed = true;
        np.additionalCostPaid = false;
      }
    };

    // Re-add permanents in timestamp order so labels/ordering match the original board.
    const cameAt = (r) => r.arrived != null ? r.arrived : r.timestamp || 0;
    const sortedPerms = (data.perms || []).slice().sort((a, b) => cameAt(a) - cameAt(b));
    for (const r of sortedPerms) {
      this.activePlayerId = r.owner;   // createPermanent reads activePlayerId for owner/controller
      let np;
      if (r.isSpell) {
        np = this.addSpell(r.scryfallData, { faceIndex: r.faceIndex, controller: r.controller || r.owner, owner: r.owner, activePlayerAtCast: r.activePlayerAtCast,
                                             suppressPrompt: true, xValue: r.xValue });
      } else {
        np = this.addPermanent(r.scryfallData, {
          faceIndex: r.faceIndex, isToken: r.isToken,
          suppressPrompt: true, xValue: r.xValue,
        });
      }
      if (!np) continue;
      idMap[r.id] = np.id;

      np.timestamp = r.timestamp;
      if (r.arrived != null) np._arrived = r.arrived;
      // Apply chosen values (each re-parses effects from the original oracle text).
      if (r.chosenCreatureType) this.setChosenCreatureType(np.id, r.chosenCreatureType);
      if (r.chosenColor) this.setChosenColor(np.id, r.chosenColor);
      if (r.copyColors) this.setCopyColors(np.id, r.copyColors);
      if (r.chosenCardName) this.setChosenCardName(np.id, r.chosenCardName);
      if (r.chosenLandType) this.setChosenLandType(np.id, r.chosenLandType);
      if (r.chosenCardType) this.setChosenCardType(np.id, r.chosenCardType);
      if (r.chosenAbilities) this.setChosenAbilities(np.id, r.chosenAbilities);
      if (r.chosenSide) this.setChosenSide(np.id, r.chosenSide);
      if (r.chosenForm) this.setChosenForm(np.id, r.chosenForm);
      if (r.chosenOption) this.setChosenOption(np.id, r.chosenOption);
      if (r.chosenParity) this.setChosenParity(np.id, r.chosenParity);
      // (A board saved before 2026-12-23 has the chosen player among the target players: Sewer Nemesis.)
      if (r.chosenPlayerId || (r.chosenPlayerId === undefined && r.targetPlayerId)) this.setChosenPlayer(np.id, r.chosenPlayerId || r.targetPlayerId);
      for (const lc of r.linkedCards || []) this.addLinkedCard(np.id, lc);
      if (r.graveyardEnchant) {
        const gyCard = ((this.getPlayer(r.graveyardEnchant.playerId) || {}).graveyard || [])[r.graveyardEnchant.index];
        if (gyCard) np._graveyardEnchant = { playerId: r.graveyardEnchant.playerId, card: gyCard };
      }
      answerToggles(np, r, np.oracleText);
      // Mutable runtime/display state.
      np.controller = r.controller || r.owner;
      if (r.enteredUnderControlOf) np._enteredUnderControlOf = r.enteredUnderControlOf;
      np.tapped = !!r.tapped;
      np.traits = Array.isArray(r.traits) ? r.traits.slice() : [];
      if (r.attackingPlayerId) np.attackingPlayerId = r.attackingPlayerId;
      if (r.timesAttackedThisTurn) np.timesAttackedThisTurn = r.timesAttackedThisTurn;
      np.counters = { ...(r.counters || {}) };
      np.counterTimestamps = { ...(r.counterTimestamps || {}) };
      // Stickers come back as they were.
      if (Array.isArray(r.stickers) && r.stickers.length) np.stickers = r.stickers.map(s => Object.assign({}, s));
      if (r.enteredWith) np.enteredWith = { ...r.enteredWith };
      if (r.enteredAsCopy) this._addEnteredCopy(np);
      if (r.turnMarks) np.turnMarks = { ...r.turnMarks };
      // Counters drive P/T and keyword grants through synthetic effects — rebuild them.
      this._syncCounterEffects(np.id);
      if (r.cdaUserValue != null) np.cdaUserValue = r.cdaUserValue;
      if (Array.isArray(r.rollResults)) np.rollResults = r.rollResults.slice();
      if (r.classLevel != null) np.classLevel = r.classLevel;
      if (r.flipped) np.flipped = true;
      if (r.roomLocked) np.roomLocked = r.roomLocked.slice();   // (a copy of a Room has them too)
      if (r.roomLocked && np.isRoom && np.roomFaces) this._applyRoomLocks(np);
      if (r.modalModeCounts) this.setModalModeCounts(np.id, r.modalModeCounts);
      if (r.targetOpponentPlayerId) this.setTargetOpponent(np.id, r.targetOpponentPlayerId);
      if (r.targetPlayerId) this.setTargetPlayer(np.id, r.targetPlayerId);
      if (r.enchantedPlayerId) this.setEnchantedPlayer(np.id, r.enchantedPlayerId);
      // Face-down last (re-parses to a 2/2 with no oracle text).
      if (r.isFaceDown && !np.isFaceDown) this.setFaceDown(np.id, r.faceDownMode || 'morph', r.faceDownAs || null);
      // Re-stamp effects to the restored timestamp, except counter effects: they carry their own per-counter timestamps (counterTimestamps) so a
      // counter added after a same-sublayer effect (e.g. a power-doubling trigger) keeps its later order.
      for (const e of this.effects) if (e.sourceId === np.id && !e._isCounterEffect) e.timestamp = r.timestamp;
    }

    // Which attacker each blocker blocks, which creatures are paired and whose Ring-bearer one is, once every permanent has its new id.
    for (const r of data.perms || []) {
      if (r.ringBearerOf && this.getPermById(idMap[r.id])) this.getPermById(idMap[r.id]).ringBearerOf = r.ringBearerOf;
      const paired = r.pairedWith && this.getPermById(idMap[r.id]);
      if (paired && idMap[r.pairedWith]) paired.pairedWith = idMap[r.pairedWith];
      const np = r.blockingId && this.getPermById(idMap[r.id]);
      if (np && idMap[r.blockingId]) np.blockingId = idMap[r.blockingId];
    }
    this._invalidate();
    // (A board saved before blocks were picked: each blocker blocks the first attacker on its controller, before the fired abilities below take
    // their snapshot. Nothing is dropped yet: a land an ability below animates is not a creature until then.)
    this.syncCombat({ fillOnly: true });
    // Re-add emblems (addEmblem pushes a pseudo-perm + a player.emblems entry), before the fired abilities: one fired from an emblem has it as source.
    for (const pl of data.players || []) {
      this.activePlayerId = pl.id;
      for (const em of pl.emblems || []) {
        const ne = this.addEmblem(em.card);
        if (!ne) continue;
        if (em.id) idMap[em.id] = ne.id;
        if (em.by) Object.assign(this.emblems[this.emblems.length - 1], { by: em.by, n: em.n });
        if (em.chosenCreatureType) this.setChosenCreatureType(ne.id, em.chosenCreatureType);
        if (em.timestamp != null) {
          ne.timestamp = em.timestamp;
          for (const e of this.effects) { if (e.sourceId === ne.id) e.timestamp = em.timestamp; }
        }
      }
    }

    // What the board was as an ability was fired: its states and the picture of the whole board (camera popup), under the new ids, as the next save writes it under those: until 2026-12-24 it
    // kept the old ones, and a board opened, saved and opened again (every Undo) had lost what its spells saw. A permanent gone since keeps its place
    // in both under an id nothing else has ("the number of creatures you control" as the spell was cast).
    // (A board saved before states carried their counters has them on the picture's permanents.)
    const pictureUnderNewIds = (entries, snap) => {
      const ids = { ...idMap };
      for (const id of [...(entries || []).map(e => e[0]), ...((snap && snap.perms) || []).map(p => p.id)]) if (!ids[id]) ids[id] = /^gone_/.test(id) ? id : 'gone_' + id;
      const walk = (v) => {
        if (typeof v === 'string') return ids[v] || v;
        if (Array.isArray(v)) return v.map(walk);
        if (!v || typeof v !== 'object') return v;
        const o = {};
        for (const k of Object.keys(v)) o[ids[k] || k] = walk(v[k]);
        return o;
      };
      const kept = (snap && snap.perms) || [];
      const states = new Map((entries || []).map(([id, st]) => [ids[id],
        Object.assign({ counters: { ...((kept.find(p => p.id === id) || {}).counters || {}) } }, walk(st), { permId: ids[id] })]));
      const { states: _s, perms: _p, ...rest } = snap || {};
      const perms = kept.map(({ card, ...p }) => {
        const now = idMap[p.id] && this.getPermById(idMap[p.id]);
        return this._withCard(walk(p), card || (now && now.scryfallData));
      });
      return { mutateStacks: [], bestowTargets: {}, players: [], ...walk(rest), perms, states };
    };
    // Replay fired abilities in timestamp order. Their sources now exist (real perms, emblems, commanders), so each pseudo-perm is recreated
    // through the code path the live UI uses, then slotted back to its saved timestamp. Targets and choices are re-applied in the final pass.
    const sortedFired = (data.firedAbilities || []).slice().sort((a, b) => (a.timestamp || 0) - (b.timestamp || 0));
    if (sortedFired.length) this.getAllFinalStates();   // (Who controls what, for the abilities below.)
    for (const f of sortedFired) {
      this.activePlayerId = f.owner;   // command-zone fire reads activePlayerId for its commander list + owner
      let srcId = f.isCommandZone ? f.sourceId : idMap[f.sourceId];
      // Its source has left the battlefield: put back while the ability is made, then taken off again.
      const left = !srcId && (f.pseudoKind || 'ability') === 'ability' && f.leftSource && f.leftSource.card ? f.leftSource : null;
      const stand = !left ? null : left.isEmblem ? this.addEmblem(left.card) : this.addPermanent(left.card, { faceIndex: left.faceIndex, isToken: left.isToken, owner: left.owner, controller: left.controller, suppressPrompt: true });
      if (stand) srcId = stand.id;
      // Fired on the board it was fired on, not on the board of now: X, its "if" and whom it means are read off that (the amount a stolen
      // creature's ability counted was its owner's while the theft was not yet put back).
      // (The board of now is worked out only where it is asked for: a board may have hundreds of these, and each would be a whole evaluation.)
      let states;
      if (!f.firedAtStates) states = this.getAllFinalStates();
      else {
        if (stand) idMap[f.sourceId] = stand.id;
        states = pictureUnderNewIds(f.firedAtStates, f.firedAtSnapshot).states;
        if (stand) delete idMap[f.sourceId];
        if (srcId && !states.has(srcId) && this.getAllFinalStates().has(srcId)) states.set(srcId, this.getAllFinalStates().get(srcId));
      }
      let pseudo;
      if (f.pseudoKind === 'crew') {
        if (!srcId) continue;
        pseudo = this.applyCrew(srcId, f.abilityIndex, f.fullText);
      } else if (f.pseudoKind === 'saddle') {
        if (!srcId) continue;
        pseudo = this.applySaddle(srcId, f.abilityIndex, f.fullText);
      } else if (f.pseudoKind === 'equip') {
        if (!srcId || !f.equipTargetId || !idMap[f.equipTargetId]) continue;
        pseudo = this.applyEquipAttachment(srcId, f.abilityIndex, idMap[f.equipTargetId]);
      } else if (f.isCommandZone) {
        if (f.commanderIdx == null || !this.commanders[f.commanderIdx]) continue;
        pseudo = this.addCommandZoneAbility(f.commanderIdx, f.abilityIndex, f.effectText, f.fullText, f.kind, states, f.guessedTargetSubjects || null);
      } else {
        if (!srcId) continue;
        pseudo = this._addAbilityPseudo(srcId, f.abilityIndex, f.effectText, f.fullText, f.kind, states, f.guessedTargetSubjects || null,
          { forPlayerId: f.forPlayerId || null, controller: f.controller || null, chapter: f.chapterOf ? f.chapterOf.chapter : 0, sagaName: f.chapterOf ? f.chapterOf.name : null, saved: { nonTargetingSelection: !!f.nonTargetingSelection, onePickPerPlayer: !!f.onePickPerPlayer, excludeAbilitySource: !!f.excludeAbilitySource, selfTriggerPinned: !!f.selfTriggerPinned, askedIf: f.askedIf, unmetIf: f.unmetIf, chosenPlayerAtFire: f.chosenPlayerAtFire } });
        // Re-inject exchange-text / exchange-control effects (no-op for other text).
        if (pseudo) this.injectTriggeredExchange(pseudo, srcId, f.effectText);
        // Re-inject Princess Yue-style becomes-a-land effects (saved timestamps/targets already reflect the imperative parts, so skip those).
        if (pseudo) this.injectTriggeredBecomesLand(pseudo, srcId, f.effectText, { imperative: false });
      }
      if (stand) {
        if (left.isEmblem) this.removeEmblem(this.emblems.findIndex(em => em.permId === stand.id), { withRow: true });
        else this.removePermanent(stand.id);
        if (pseudo) pseudo.name = left.name;
      }
      if (!pseudo) continue;
      idMap[f.id] = pseudo.id;
      if (f.name) pseudo.name = f.name;
      pseudo.timestamp = f.timestamp;
      // Controlled by whoever controlled its source as it was fired, not by who controls the source now ("Target opponent gains control of
      // this artifact": Wishclaw Talisman's ability stays yours, and its "target opponent" is still the opponent).
      if (f.controller) pseudo.controller = f.controller;
      if (f.chosenColor) this.setChosenColor(pseudo.id, f.chosenColor);
      if (f.chosenCardType) this.setChosenCardType(pseudo.id, f.chosenCardType);
      if (f.chosenCreatureType && pseudo.needsChosenCreatureType) this.setChosenCreatureType(pseudo.id, f.chosenCreatureType);
      if (f.chosenLandType && pseudo.needsChosenLandType) this.setChosenLandType(pseudo.id, f.chosenLandType);
      if (f.chosenParity && pseudo.needsChosenParity) this.setChosenParity(pseudo.id, f.chosenParity);
      // (The saved text already has its "where X is …" clause cut, so the flag is saved too.)
      if (f.hasXValue && !pseudo.hasXValue) {
        pseudo.hasXValue = true;
        pseudo.xValue = null;
        pseudo.originalOracleText = pseudo.oracleText;
        pseudo.originalCard = { name: pseudo.name, oracle_text: pseudo.oracleText, type_line: 'Instant', colors: [], cmc: 0 };
      }
      if (f.xValue != null && pseudo.hasXValue) this.setXValue(pseudo.id, f.xValue);
      if (f.cdaUserValue != null) pseudo.cdaUserValue = f.cdaUserValue;
      if (Array.isArray(f.rollResults)) pseudo.rollResults = f.rollResults.slice();
      for (const lc of f.linkedCards || []) this.addLinkedCard(pseudo.id, lc);
      if (f.additionalCostPaid) this.setAdditionalCostPaid(pseudo.id, true);
      if (f.additionalCostPaid2) this.setAdditionalCostPaid(pseudo.id, true, 2);
      for (const n of (f.additionalCostPaidMore || [])) this.setAdditionalCostPaid(pseudo.id, true, n);
      // Re-stamp the ability's effects to its saved timestamp so layer ordering matches.
      for (const e of this.effects) if (e.sourceId === pseudo.id) e.timestamp = f.timestamp;
    }

    // Each commander that was put onto the battlefield is that permanent again.
    (data.players || []).forEach((pl, i) => {
      (pl.commanders || []).forEach((c, j) => {
        const cmd = this.players[i] && this.players[i].commanders[j];
        if (cmd && c.linkedPermId && idMap[c.linkedPermId]) cmd.linkedPermId = idMap[c.linkedPermId];
      });
    });
    this._invalidate();


    // Restore exile (global zone). exiledWithId references a permanent — translate it.
    this.exile = (data.exile || []).map(e => ({
      id: 'exile_' + (this.nextExileId++),
      card: e.card, owner: e.owner,
      exiledWithId: e.exiledWithId ? (idMap[e.exiledWithId] || null) : null,
      counters: { ...(e.counters || {}) }, isFaceDown: !!e.isFaceDown,
      timestamp: this.nextTimestamp++,
    }));
    for (const r of data.perms || []) {
      const chooser = r.chosenExileIndex != null ? this.getPermById(idMap[r.id]) : null;
      if (chooser && this.exile[r.chosenExileIndex]) chooser._chosenExileId = this.exile[r.chosenExileIndex].id;
    }

    // Rebuild mutate stacks (translate ids; drop any that no longer resolve).
    this.mutateStacks = (data.mutateStacks || [])
      .map(stack => stack.map(id => idMap[id]).filter(Boolean))
      .filter(stack => stack.length >= 2);
    if (this.mutateStacks.length) this._redirectEffectsToStackTop();

    // Re-apply bestow relationships.
    for (const [bId, tId] of data.bestowTargets || []) {
      const nb = idMap[bId], nt = idMap[tId];
      if (nb && nt) this.applyBestow(nb, nt);
    }

    // Put back after each pick, as copies apply in this order: what made a permanent a copy keeps the moment it came (_retime). A board saved before
    // 2026-12-26 has in targetTs the timestamp the pick was given: an Aura's or Equipment's row takes it, a spell's or ability's row is its place.
    const restoreEffTimestamps = (r) => {
      const np = this.getPermById(idMap[r.id]);
      if (!np) return;
      if (r.targetTs != null && r.targetTs > np.timestamp && this._attaches(np)) this._retime(np, r.targetTs);
      if (np._arrived != null) for (const e of this.effects) if (e.sourceId === np.id && e.type === EFFECT_TYPE.COPY && e.selfTarget) e.timestamp = np._arrived;
    };
    // What each copy copies comes first: the picks below may be for the card it is a copy of, whose effects syncCopies then gives it.
    const reapplyCopySource = (r) => {
      const nsId = idMap[r.id];
      if (!nsId || !r.copySource) return;
      const np = this.getPermById(nsId);
      if (np && np.isFaceDown) { np._copyWhileDown = { card: r.copySource, of: idMap[r.copyTargetPermId] || null }; return; }
      this.setCopySource(nsId, r.copySource);
      // Restore the live copy-of-copy link (CR 707.2) so the engine re-derives copiable values from the source's Layer-1 state, not the frozen
      // snapshot (the stored source perm id is translated through idMap).
      const copyEff = r.copyTargetPermId && idMap[r.copyTargetPermId] && this.effects.find(e => e.sourceId === nsId && e.type === EFFECT_TYPE.COPY);
      if (copyEff) copyEff.params._copyTargetPermId = idMap[r.copyTargetPermId];
    };
    // Re-apply effect targets now that all sources/targets (incl. fired abilities) exist.
    const reapplyTargets = (r) => {
      const nsId = idMap[r.id];
      if (!nsId) return;
      // (An Equipment with no targeted effect of its own is attached through its tracker, which only an Equip ability replayed above makes: a
      // fired "Attach The Aetherspark to target creature" left it attached by the tracker alone, which a restore lost.)
      if (r.primaryTarget && idMap[r.primaryTarget]) this._attachPermTo(nsId, idMap[r.primaryTarget]);
      // (Saved before 2026-12-23, when the Equipment to attach had no picker beside the target: Vow to Erebor, Amy Rose.)
      if (r.primaryTarget && idMap[r.primaryTarget] && !Object.keys(r.slotTargets || {}).length && this.effects.some(e => e.sourceId === nsId && e._attachMarker === 'attachment')) {
        const old = this.effects.find(e => e.sourceId === nsId && e.scope === 'targeted' && !e.selfTarget && !e._attachMarker && e._targetSlot !== undefined);
        if (old) this.setSlottedTarget(nsId, old._targetSlot, idMap[r.primaryTarget]);
      }
      if (r.returnedPermId && idMap[r.returnedPermId]) { const rp = this.getPermById(nsId); if (rp) rp._returnedPermId = idMap[r.returnedPermId]; }
      if (r.refPermId && idMap[r.refPermId]) this.setRefPerm(nsId, idMap[r.refPermId]);
      if (r.multiTarget) r.multiTarget.forEach((tid, i) => { if (idMap[tid]) this.setMultiTarget(nsId, i, idMap[tid]); });
      for (const [slot, tid] of Object.entries(r.slotTargets || {})) { if (idMap[tid]) this.setSlottedTarget(nsId, Number(slot), idMap[tid]); }
      // (A Saga saved when its chapters shared one pick: _slotEachChapter.)
      if (r.primaryTarget && idMap[r.primaryTarget] && !Object.keys(r.slotTargets || {}).length) for (const e of this.effects) {
        if (e.sourceId === nsId && e.scope === 'targeted' && !e.selfTarget && !e.targetId && e._targetSlot !== undefined && _chaptersOfEffect(e)) e.targetId = idMap[r.primaryTarget];
      }
      for (const [mi, tid] of Object.entries(r.modalTargets || {})) { if (idMap[tid]) this.setModalModeTarget(nsId, Number(mi), idMap[tid]); }
      for (const [mi, tids] of Object.entries(r.modalTargetIds || {})) (tids || []).forEach((tid, i) => { if (idMap[tid]) this.setModalModeTarget(nsId, Number(mi), idMap[tid], i); });
      // Player-level targets (player ids, not perm ids: no idMap). Idempotent for real perms (applied during the creation loop above); the only
      // place fired-ability pseudo-perms get their opponent/player choice back.
      if (r.targetOpponentPlayerId) this.setTargetOpponent(nsId, r.targetOpponentPlayerId);
      if (r.targetPlayerId) this.setTargetPlayer(nsId, r.targetPlayerId);
      if (r.enchantedPlayerId) this.setEnchantedPlayer(nsId, r.enchantedPlayerId);
    };
    // Re-apply per-effect user choices (exchange / swirl / text-change / deadpool / Volrath / modal selections), translating perm-id params through idMap.
    const reapplyChoices = (r) => {
      const nsId = idMap[r.id];
      const c = r.choices;
      if (!nsId || !c) return;
      if (c.zoneCard) this.getPermById(nsId)._zoneCardPick = { ...c.zoneCard };
      const tr = (id) => id ? (idMap[id] || null) : null;
      if (c.exchangeText) { const a = tr(c.exchangeText.a), b = tr(c.exchangeText.b); if (a && b) this.setExchangeTargets(nsId, a, b, c.exchangeText.texts); }
      if (c.deadpool) { const t = tr(c.deadpool); if (t) this.setDeadpoolTarget(nsId, t, c.texts); }
      if (c.exchangeControl) { const a = tr(c.exchangeControl.a), b = tr(c.exchangeControl.b); if (a && b) this.setExchangeControlTargets(nsId, a, b); }
      if (c.attachedIds) {
        const ids = c.attachedIds.map(tr).filter(Boolean);
        this.effects.forEach(e => { if (e.sourceId === nsId && e.params && e.params.attachedToTarget) e.params.attachedIds = ids; });
      }
      if (c.rolledControllers) {
        const spell = this.getPermById(nsId);
        if (spell) {
          spell._rolledControllers = {};
          for (const [oldId, playerId] of Object.entries(c.rolledControllers)) { if (tr(oldId)) spell._rolledControllers[tr(oldId)] = playerId; }
          this._describeRolledControllers(spell);
        }
      }
      if (c.swirlColor) this.setSwirlColor(nsId, c.swirlColor);
      if (c.textChange) this.setTextChangeConfig(nsId, c.textChange.targetId ? tr(c.textChange.targetId) : undefined, c.textChange.replacements);
      if (c.volrathCard) this.setVolrathGraveyardCard(nsId, c.volrathCard);
      if (c.modalDisabled) {
        const active = new Set();
        for (const [mi, dis] of Object.entries(c.modalDisabled)) if (!dis) active.add(Number(mi));
        // (A side was a mode on a board saved before 2026-12-23: Frostcliff Siege.)
        const sided = this.getPermById(nsId);
        if (sided && sided.needsChosenSide && !sided.chosenSide) this.setChosenSide(nsId, sided._sideData.words[[...active][0] || 0]);
        this.setModalModeSelections(nsId, active);
      }
      if (c.modesWithoutEffect) this.getPermById(nsId)._unparseableActive = new Set(c.modesWithoutEffect);
      if (c.modeCountsWithoutEffect) this.getPermById(nsId)._unparseableCounts = { ...c.modeCountsWithoutEffect };
    };
    // (A fired "attach … to target …" gets its targets back without attaching anything: each Aura and Equipment already has the target it was
    // saved with, which may be a later one.)
    this._restoringTargets = true;
    try {
      const saved = [...(data.perms || []), ...(data.firedAbilities || [])];
      saved.forEach(reapplyCopySource);
      // (What it chose as a copy, by the permanent or ability that made it one: _becomeCopy puts it on.)
      for (const r of data.perms || []) {
        const np = r.copyChoices && idMap[r.id] && this.getPermById(idMap[r.id]);
        if (np) np._savedCopyChoices = r.copyChoices.filter(c => idMap[c.by]).map(c => ({ by: idMap[c.by], values: { ...c.values } }));
      }
      this.syncCopies({ restoring: true });
      for (const r of saved) { reapplyTargets(r); reapplyChoices(r); restoreEffTimestamps(r); }
      // (A spell's or ability's target that becomes a copy is one only now: Cytoshape, Infinite Reflection. Its own picks go on again.)
      for (let pass = 0; pass < 5; pass++) {
        const made = this.syncCopies({ restoring: true });
        if (!made.size) break;
        for (const r of saved) if (made.has(idMap[r.id])) {
          const np = this.getPermById(idMap[r.id]);
          if (np && r.cdaUserValue != null) np.cdaUserValue = r.cdaUserValue;
          reapplyTargets(r); reapplyChoices(r); restoreEffTimestamps(r);
        }
      }
      // (Likewise the player a copy chose, saved among the target players then.)
      for (const r of data.perms || []) {
        const np = this.getPermById(idMap[r.id]);
        if (np && np._copied) answerToggles(np, r, np._copied.card.oracleText);   // (a copy asks what the copied card does)
        if (r.chosenPlayerId === undefined && r.targetPlayerId && np && np._copied && np.needsChosenPlayer && !np.chosenPlayerId) this.setChosenPlayer(np.id, r.targetPlayerId);
      }
    } finally { this._restoringTargets = false; }
    for (const f of data.firedAbilities || []) {
      const pseudo = f.attachX && idMap[f.id] && this.getPermById(idMap[f.id]);
      if (pseudo) pseudo._attachX = { ...f.attachX };
    }
    for (const f of [...(data.perms || []), ...(data.firedAbilities || [])]) {
      const pseudo = idMap[f.id] && this.getPermById(idMap[f.id]);
      const tr = (id) => id ? (idMap[id] || null) : null;
      if (pseudo && f.attachHost !== undefined) pseudo._attachHost = tr(f.attachHost);
      // (One record, not a list, on a board saved before 2026-12-24.)
      const made = f.attach ? [].concat(f.attach).filter(r => tr(r.what) && tr(r.to)).map(r => ({ what: tr(r.what), to: tr(r.to), prev: tr(r.prev), ...(r.ts != null ? { ts: r.ts } : {}) })) : [];
      if (pseudo && made.length) pseudo._attach = made;
    }
    // (An ability fired on an earlier turn is no use of it this turn.)
    for (const f of data.firedAbilities || []) {
      const p = f.earlierTurn && idMap[f.id] && this.getPermById(idMap[f.id]);
      if (!p) continue;
      p._earlierTurn = true;
      const counts = (p.isTriggeredAbility ? this.triggerCounts : this.activateCounts).get(p.abilitySourceId);
      if (counts && counts.get(p.abilityIndex)) counts.set(p.abilityIndex, counts.get(p.abilityIndex) - 1);
    }
    for (const f of data.firedAbilities || []) {
      const pseudo = f.costTap && idMap[f.id] && this.getPermById(idMap[f.id]);
      if (pseudo && idMap[f.costTap.id]) pseudo._costTap = { id: idMap[f.costTap.id], dir: f.costTap.dir };
      const back = f.returnedUnder && idMap[f.returnedUnder.id] && idMap[f.id] && this.getPermById(idMap[f.id]);
      if (back) back._returnedUnder = { id: idMap[f.returnedUnder.id], from: f.returnedUnder.from };
      const unpaid = f.costUnpaid && idMap[f.id] && this.getPermById(idMap[f.id]);
      if (unpaid) unpaid._costUnpaid = { ...f.costUnpaid };
    }
    for (const f of [...(data.perms || []), ...(data.firedAbilities || [])]) {
      const pseudo = f.face && idMap[f.id] && this.getPermById(idMap[f.id]);
      if (!pseudo) continue;
      const recs = f.face.filter(r => idMap[r.id]).map(r => Object.assign({}, r, { id: idMap[r.id] }));
      pseudo._face = recs.length ? recs : null;
    }
    for (const f of [...(data.perms || []), ...(data.firedAbilities || [])]) {
      const pseudo = f.phaseGroup && idMap[f.id] && this.getPermById(idMap[f.id]);
      if (!pseudo) continue;
      // (Its signature names the markers by effect id, which a restore renumbers: the next _applyFiredPhase adopts the one it reads then.)
      pseudo._phaseGroup = { sig: null, ids: f.phaseGroup.ids.map(id => idMap[id]).filter(Boolean) };
    }
    for (const f of data.perms || []) {
      const saga = f.phasedChapters && idMap[f.id] && this.getPermById(idMap[f.id]);
      if (saga) saga._phasedChapters = f.phasedChapters.map(r => ({ chapter: r.chapter, ids: r.ids.map(id => idMap[id]).filter(Boolean) }));
    }
    for (const f of [...(data.perms || []), ...(data.firedAbilities || [])]) {
      const src = f.durations && idMap[f.id] && this.getPermById(idMap[f.id]);
      if (src) src._durations = f.durations.filter(d => !d.target || idMap[d.target]).map(d => ({ ...d, target: d.target ? idMap[d.target] : null,
        ...(d.by ? { by: { id: idMap[d.by.id] || d.by.id, name: d.by.name } } : {}) }));
    }
    // What gave each emblem (cards-emblems.js), now that it is on the board again; and what gives none any more.
    for (const pl of this.players) for (const em of pl.emblems || []) if (em.by) em.by = idMap[em.by] || em.by;
    for (const f of [...(data.perms || []), ...(data.firedAbilities || [])]) if (f.emblemRemoved && idMap[f.id]) this.getPermById(idMap[f.id])._emblemRemoved = true;
    // Phasing last, once every target is wired up (setPhasedOut's flags, ids translated).
    for (const r of data.perms || []) {
      const np = r.phasedOut && idMap[r.id] && this.getPermById(idMap[r.id]);
      if (!np) continue;
      np.phasedOut = true;
      np.controller = r.controller || np.controller;   // (A thief's stays the thief's.)
      np.phasedOutBy = (r.phasedOutBy && idMap[r.phasedOutBy]) || null;
      np.phasedOutWith = (r.phasedOutWith && idMap[r.phasedOutWith]) || null;
      this._invalidate();
    }

    // setTarget / setSlottedTarget above gave targeted effects FRESH timestamps (in array order), scrambling last-timestamp-wins layer ordering
    // for auras/equipment. Now that every target is wired up, stamp them back to the timestamps captured at save time so the rebuilt board's
    // CR 613.7 order is identical (real perms and fired-ability pseudo-perms alike).
    for (const r of data.perms || []) restoreEffTimestamps(r);
    for (const f of data.firedAbilities || []) restoreEffTimestamps(f);

    // Restore each fired ability's fire-time snapshot (CR 611.2c locked set): replaying the ability recomputed _firedAtStates from the CURRENT
    // board, which is wrong whenever the board changed after it fired. Overwrite it with the saved snapshot, translating perm-id keys through
    // idMap and dropping entries for perms that no longer exist.
    for (const f of data.firedAbilities || []) {
      const nsId = idMap[f.id];
      if (!nsId || !f.firedAtStates) continue;
      const picture = pictureUnderNewIds(f.firedAtStates, f.firedAtSnapshot);
      const pseudo = this.getPermById(nsId);
      if (pseudo) pseudo._firedAtStates = picture.states;
      for (const e of this.effects) if (e.sourceId === nsId && e._firedAtStates) e._firedAtStates = picture.states;
      if (pseudo && f.firedAtSnapshot) pseudo._firedAtSnapshot = picture;
    }

    for (const r of data.perms || []) {
      const saga = (r.chapters || r.missedChapters) && idMap[r.id] && this.getPermById(idMap[r.id]);
      if (!saga) continue;
      if (r.missedChapters) saga._missedChapters = r.missedChapters.slice();
      if (!r.chapters) continue;
      saga._chapters = r.chapters.map(c => ({ ...c, states: pictureUnderNewIds(c.states, null).states }));
      this._stampChapters(saga);
    }
    for (const f of data.firedAbilities || []) {
      const row = f.chapterOf && idMap[f.id] && this.getPermById(idMap[f.id]);
      if (row) row._chapterOf = { ...f.chapterOf, id: idMap[f.chapterOf.id] || f.chapterOf.id };
    }

    // The graveyards and players a spell or fired ability saw: replaying it read those of now.
    for (const r of [...(data.perms || []), ...(data.firedAbilities || [])]) {
      const pseudo = idMap[r.id] && this.getPermById(idMap[r.id]);
      if (pseudo && r.firedAtGraveyards) pseudo._firedAtGraveyards = r.firedAtGraveyards;
      if (pseudo && (pseudo.isSpell || pseudo.isManualEffect)) pseudo._firedAtPlayers = r.firedAtPlayers;   // (None on an older board: the players as they are.)
    }

    // Same for spells: addSpell pictured the board of now.
    for (const r of data.perms || []) {
      const pseudo = r.firedAtSnapshot && idMap[r.id] && this.getPermById(idMap[r.id]);
      if (!pseudo) continue;
      pseudo._firedAtSnapshot = pictureUnderNewIds(r.firedAtSnapshot.states, r.firedAtSnapshot);
      pseudo._castStates = pseudo._firedAtSnapshot.states;
    }

    this.leftPlayers = (data.leftPlayers || []).map(pl => ({ ...pl }));
    this.players = this.players.filter(pl => !_isGonePlayer(pl.id));
    this.activePlayerId = this.getPlayer(savedActive) ? savedActive : this.players[0].id;
    this.inspectedId = (data.inspectedId && idMap[data.inspectedId]) ? idMap[data.inspectedId] : null;
    // Recompute nextTimestamp above all restored timestamps, effects' included: a re-targeted aura's effect can carry a higher one than any permanent.
    this._restoreGraveyardSources(data);
    let maxTs = 0;
    for (const p of this.permanents) if ((p.timestamp || 0) > maxTs) maxTs = p.timestamp;
    for (const e of this.effects) if ((e.timestamp || 0) > maxTs) maxTs = e.timestamp;
    for (const e of this.exile) if ((e.timestamp || 0) > maxTs) maxTs = e.timestamp;
    for (const p of this.permanents) for (const s of (p.stickers || [])) if ((s.timestamp || 0) > maxTs) maxTs = s.timestamp;
    const zoneCards = [...this.players.flatMap(pl => pl.graveyard || []), ...this.exile.map(e => e.card)];
    for (const c of zoneCards) for (const s of ((c && c.stickers) || [])) if ((s.timestamp || 0) > maxTs) maxTs = s.timestamp;
    this.nextTimestamp = maxTs + 1;
    this.updateLabels();
    this.syncLabels();   // (Now with every theft in place.)
    this._invalidate();
    this.evaluate();
    return true;
  },

  setSilverBorder(on) {
    this.silverBorder = !!on;
    this._invalidate();
  },

  clear() {
    this.permanents = [];
    this.effects = [];
    this._durationRegistry = new Map();
    this.nextTimestamp = 1;
    this.inspectedId = null;
    this.mutateStacks = [];
    this._cacheVersion++;   // (Never back to 0: what is kept by version must not answer for the board before.)
    this._cachedFinalStates = null;
    this._cachedFinalStatesVersion = -1;
    this._inspectorCache = new Map();
    this._inspectorCacheVersion = -1;
    this._permById = null;
    this._permByIdVersion = -1;
    // Reset to single player
    this.players = [{
      id: 'player_0',
      name: 'Player 1',
      gameState: { ...DEFAULT_GAME_STATE, isYourTurn: true, customCounters: {} },
      commanders: [],
      graveyard: [],
      emblems: [],
    }];
    this.activePlayerId = 'player_0';
    this.nextPlayerId = 1;
    this.leftPlayers = [];
  },
};
/* [END: BATTLEFIELD] */
