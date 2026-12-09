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
  poisonCounters: 0,
  experienceCounters: 0,
  customCounters: {},
};

/* [KEY: BATTLEFIELD]  —  Global state */
/* "Target creature you control gains your choice of flying, vigilance, or lifelink until end of
   turn" (Steel Seraph): one ability, one outcome per item, picked when it is fired. Returns the
   effect text once per item, or null. */
function _yourChoiceOfOptions(effectText) {
  const m = effectText.match(/\byour choice of ([^.]+?)(?=\s+until\b|\s+this turn\b|\.|$)/i);
  if (!m) return null;
  // ("This creature and up to one other target creature you control both gain your choice of
  // first strike or lifelink" - Ballroom Brawlers - was once left out: its two-part subject was
  // read as every permanent you control. It is read as the source and the target now.)
  const items = m[1].split(/\s*,\s*(?:or\s+)?|\s+or\s+/i).map(x => x.trim()).filter(Boolean);
  if (items.length < 2 || items.some(x => x.split(/\s+/).length > 3)) return null;
  return items.map(item => effectText.slice(0, m.index) + item + effectText.slice(m.index + m[0].length));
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

  // Multiplayer: array of player objects. Default single player is 'player_0'.
  players: [
    {
      id: 'player_0',
      name: 'Player 1',
      gameState: {
        handSize: 7,
        drawsThisTurn: 0,
        graveyardCount: 0,
        startingLife: 20,
        currentLife: 20,
        isYourTurn: true,
        isMonarch: false,
        hasInitiative: false,
        hasCityBlessing: false,
        poisonCounters: 0,
        experienceCounters: 0,
        customCounters: {},
      },
      commanders: [],
      graveyard: [],
      emblems: [],
    },
  ],
  activePlayerId: 'player_0',
  nextPlayerId: 1,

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

  // Game state: getter/setter routes to active player's gameState
  get gameState() { return this.getActivePlayer().gameState; },
  set gameState(val) { this.getActivePlayer().gameState = val; },

  // Player management
  getPlayer(id) { return this.players.find(p => p.id === id); },
  getActivePlayer() { return this.getPlayer(this.activePlayerId) || this.players[0]; },

  addPlayer(name) {
    const id = 'player_' + (this.nextPlayerId++);
    const player = {
      id,
      name: name || 'Player ' + this.nextPlayerId,
      gameState: {
        handSize: 7,
        drawsThisTurn: 0,
        graveyardCount: 0,
        startingLife: 20,
        currentLife: 20,
        isYourTurn: false,
        isMonarch: false,
        hasInitiative: false,
        hasCityBlessing: false,
        poisonCounters: 0,
        experienceCounters: 0,
        customCounters: {},
      },
      commanders: [],
      graveyard: [],
      emblems: [],
    };
    this.players.push(player);
    return player;
  },

  removePlayer(id) {
    if (id === 'player_0') return; // cannot remove default player
    this.players = this.players.filter(p => p.id !== id);
    // Remove all permanents and effects owned by this player
    this.effects = this.effects.filter(e => e.ownerId !== id);
    this.permanents = this.permanents.filter(p => p.owner !== id);
    // Switch to player_0 if active player was removed
    if (this.activePlayerId === id) {
      this.activePlayerId = 'player_0';
      this.inspectedId = null;
    }
    this.updateLabels();
  },

  setActivePlayer(id) {
    if (!this.getPlayer(id)) return;
    this.activePlayerId = id;
    // Clear inspectedId if it's not on the new player's board
    if (this.inspectedId) {
      const perm = this.getPermById(this.inspectedId);
      if (perm && perm.controller !== id) this.inspectedId = null;
    }
  },

  getPlayerName(id) {
    const p = this.getPlayer(id);
    return p ? p.name : id;
  },

  // Triggered/activated ability tracking
  // triggerCounts: Map<permId, Map<abilityIndex, countThisTurn>>
  triggerCounts: new Map(),
  activateCounts: new Map(),

  /* Reset trigger and activate counts (call when starting a new turn). */
  resetTriggerCounts() { this.triggerCounts.clear(); this.activateCounts.clear(); },

  /* Get how many times a triggered ability has fired this turn. */
  getTriggerCount(permId, abilityIdx) {
    const m = this.triggerCounts.get(permId);
    return m ? (m.get(abilityIdx) || 0) : 0;
  },

  /* Get how many times an activated ability has been activated this turn. */
  getActivateCount(permId, abilityIdx) {
    const m = this.activateCounts.get(permId);
    return m ? (m.get(abilityIdx) || 0) : 0;
  },

  /* Extract triggered abilities from a computed ability list.
     Returns array of { index, fullText, effectText, triggerLimit }
     where effectText is the parseable part (after the first comma).
     triggerLimit is null (unlimited) or a number. */
  extractTriggeredAbilities(abilities) {
    const result = [];
    for (let i = 0; i < abilities.length; i++) {
      const ab = abilities[i];
      // Strip ability word prefix (e.g. "Eminence — ") ALWAYS before any parsing.
      // All words before an em dash are flavor/ability words with no rules meaning.
      const modalHead = _modalTriggerHeader(ab);
      const stripped = (modalHead || ab.trim()).replace(/^[^{\n.;"—\u2014]+[\u2014—]\s*/g, '')
        // A Spacecraft's station line ("2+ | At the beginning of combat on your turn, …" —
        // Synthesizer Labship) is the ability after its "N+ | " label.
        .replace(/^\d+\+\s*\|\s*/, '');
      // "Whenever this card becomes blocked, choose one —" followed by "• …" lines (Bill Ferny,
      // Bree Swindler): one trigger whose modes are offered as options, each fired on its own.
      if (modalHead) {
        const options = [];
        for (let j = i + 1; j < abilities.length && /^\s*\u2022/.test(abilities[j]); j++) {
          options.push(abilities[j].trim().replace(/^\u2022\s*/, ''));
        }
        if (options.length && /^(?:when(?:ever)?|at)\b/i.test(stripped)) {
          const limitM = options.join(' ').match(/this ability triggers only (\w+)(?: times)? each turn/i);
          result.push({ index: i, fullText: [ab.trim(), ...options.map(o => '\u2022 ' + o)].join('\n'),
                        effectText: options[0], triggerLimit: limitM ? _parseWordNumber(limitM[1]) : null, options });
        }
        continue;
      }
      // Exert (Hooded Brawler): "You may exert this creature as it attacks. When you do, it gets
      // +2/+2 until end of turn." The second sentence is a reflexive trigger (CR 603.12) whose
      // condition is the exert; it fires like any other trigger. A character card says "as he
      // attacks" (Themberchaud).
      const exertMatch = stripped.match(/^You may exert this (?:creature|card|permanent) as (?:it|he|she|they) attacks\.\s+When you do,\s*(.+)$/i);
      if (exertMatch) {
        result.push({ index: i, fullText: ab, effectText: exertMatch[1].trim(), triggerLimit: null });
        continue;
      }
      // "As this creature enters or is turned face up, it becomes your choice of 5/1 or 1/5"
      // (Aquamorph Entity): not a trigger, but a choice made at a moment like one, so it is
      // offered the same way — fired with one of the two values.
      const asEntersPT = stripped.match(/^As this (creature|card|permanent) enters(?: or is turned face up)?, it becomes your choice of (\d+\/\d+) or (\d+\/\d+)\.?$/i);
      if (asEntersPT) {
        const options = [2, 3].map(g => `This ${asEntersPT[1].toLowerCase()} has base power and toughness ${asEntersPT[g]}.`);
        result.push({ index: i, fullText: ab, effectText: options[0], triggerLimit: null, options });
        continue;
      }
      // "If damage would be dealt to this card, prevent that damage and an opponent of your
      // choice gains control of it." (Khârn the Betrayer): a replacement effect, offered like a
      // trigger and fired each time damage would be dealt.
      const dmgPrevent = stripped.match(/^If damage would be dealt to [^,]+, prevent that damage and (.+\bgains? control of .+)$/i);
      if (dmgPrevent) {
        result.push({ index: i, fullText: ab, effectText: dmgPrevent[1].trim(), triggerLimit: null });
        continue;
      }
      // "During your upkeep, this card becomes a random color permanently." (Prismatic Dragon):
      // a trigger in wording older than "At the beginning of your upkeep".
      const oldUpkeep = stripped.match(/^During your upkeep,\s*(.*\bbecomes a random color\b.*)$/i);
      if (oldUpkeep) {
        result.push({ index: i, fullText: ab, effectText: oldUpkeep[1].trim(), triggerLimit: null });
        continue;
      }
      // Triggered abilities start with "when", "whenever", or "at" (CR 603.1)
      if (!/^(?:when(?:ever)?|at)\b/i.test(stripped)) continue;
      // Extract effect text from the STRIPPED version (after first comma)
      const commaIdx = _triggerConditionCommaIndex(stripped);
      if (commaIdx < 0) continue; // no effect portion found
      const effectText = stripped.substring(commaIdx + 1).trim();
      if (!effectText) continue;
      // Detect trigger limit: "This ability triggers only once/twice each turn."
      let triggerLimit = null;
      const trigLimitMatch = stripped.match(/this ability triggers only (\w+)(?: times)? each turn/i);
      if (trigLimitMatch) {
        triggerLimit = _parseWordNumber(trigLimitMatch[1]);
      }
      // "…, you may have this creature's base power and toughness become 4/1 or 1/4 until end
      // of turn" (Master of Winds): one trigger, two outcomes to pick from when it is fired.
      const choiceOptions = _yourChoiceOfOptions(effectText);
      if (choiceOptions) {
        result.push({ index: i, fullText: ab, effectText, triggerLimit, options: choiceOptions });
        continue;
      }
      const eitherPT = effectText.match(/^(.*\bbecomes?\s+)(\d+\/\d+)\s+or\s+(\d+\/\d+)(\b.*)$/i);
      if (eitherPT) {
        result.push({ index: i, fullText: ab, effectText, triggerLimit,
                      options: [2, 3].map(g => (eitherPT[1] + eitherPT[g] + eitherPT[4])
                        .replace(/^you may have\s+/i, '').replace(/^./, c => c.toUpperCase())) });
        continue;
      }
      // "…, roll a d20." with its result rows on the lines below (Lightfoot Rogue): the rows
      // are the outcomes, picked from when the trigger is fired.
      const d20Rows = /\broll a d20\b/i.test(effectText) ? _d20Rows(abilities, i) : [];
      if (d20Rows.length >= 2) {
        result.push({ index: i, fullText: [ab.trim(), ...d20Rows].join('\n'), effectText, triggerLimit, options: d20Rows });
        continue;
      }
      result.push({ index: i, fullText: ab, effectText, triggerLimit });
    }
    return result;
  },

  /* Extract activated abilities from a computed ability list.
     Returns array of { index, fullText, effectText, costText }
     Activated abilities contain ":" separating cost from effect (CR 602.1).
     Mana abilities and loyalty abilities are included. */
  extractActivatedAbilities(abilities) {
    const result = [];
    for (let i = 0; i < abilities.length; i++) {
      const ab = abilities[i];
      // Strip ability word prefix (e.g. "Eminence — ") ALWAYS before any parsing.
      const stripped = ab.trim().replace(/^[^{\n.;"—\u2014]+[\u2014—]\s*/g, '');
      // Detect Crew N keyword (reminder text stripped: "Crew 3" with no colon)
      // "Crew 1. Activate only once each turn." (Luxurious Locomotive) is Crew with a limit.
      const keywordLimit = (m) => m && m[2] ? _parseWordNumber(m[2]) : null;
      const crewMatch = stripped.match(/^Crew\s+(\d+)(?:\.\s*Activate\s+only\s+(\w+)(?:\s+times)?\s+each\s+turn\.?)?\s*$/i);
      if (crewMatch) {
        result.push({ index: i, fullText: ab, effectText: stripped, costText: '',
                      activateLimit: keywordLimit(crewMatch), isMonstrosity: false, monstrosityN: 0,
                      isCrew: true, crewN: parseInt(crewMatch[1], 10), options: null });
        continue;
      }
      // Detect Saddle N keyword
      const saddleMatch = stripped.match(/^Saddle\s+(\d+)(?:\.\s*Activate\s+only\s+(\w+)(?:\s+times)?\s+each\s+turn\.?)?\s*$/i);
      if (saddleMatch) {
        result.push({ index: i, fullText: ab, effectText: stripped, costText: '',
                      activateLimit: keywordLimit(saddleMatch), isMonstrosity: false, monstrosityN: 0,
                      isSaddle: true, saddleN: parseInt(saddleMatch[1], 10), options: null });
        continue;
      }
      // Detect the Equip keyword (no colon in keyword shorthand): "Equip {1}{W}", "Equip {2} or {B}",
      // "Equip—Pay 3 life.", "Equip {3}. This ability costs {1} less …", and "Equip [quality] {cost}"
      // (CR 702.6a: "Equip legendary creature {3}", "Equip Knight {1}", "Equip planeswalker {1}"),
      // whose quality is kept as equipQuality for the equip list (getEquipCandidates). Not "Equip
      // abilities you activate cost {1} less" or "Equip costs you pay cost {1} less".
      // ("Equip—Pay 3 life." is matched before the ability-word strip above, which takes "Equip—" for one.)
      const eqLine = /^(?:Equip|Reconfigure|Fortify)\s*—/i.test(ab.trim()) ? ab.trim().replace(/\s*\([^)]*\)\s*$/, '') : stripped;
      const equipMatch = eqLine.match(/^Equip(?:\s+(?!abilities\b|costs?\b)([A-Za-z][A-Za-z ,'’-]*?))?\s*(—\s*[^.]+|(?:\{[^}]+\})+(?:\s+or\s+(?:\{[^}]+\})+)?|\d+)\.?(?:\s+(.+))?$/i);
      if (equipMatch) {
        const cost = equipMatch[2].replace(/^—\s*/, '');
        result.push({ index: i, fullText: ab, effectText: stripped, costText: cost,
                      activateLimit: null, isMonstrosity: false, monstrosityN: 0,
                      isEquip: true, equipCost: cost, equipQuality: equipMatch[1] ? equipMatch[1].trim() : null, options: null });
        continue;
      }
      // Detect Reconfigure {cost} keyword ("Reconfigure—Pay {2} or {E}{E}{E}." too)
      const reconfigureMatch = eqLine.match(/^Reconfigure\s*(—\s*[^.]+|(?:\{[^}]+\})+|\d+)\.?(?:\s+(.+))?$/i);
      if (reconfigureMatch) {
        const cost = reconfigureMatch[1].replace(/^—\s*/, '');
        result.push({ index: i, fullText: ab, effectText: stripped, costText: cost,
                      activateLimit: null, isMonstrosity: false, monstrosityN: 0,
                      isReconfigure: true, reconfigureCost: cost, options: null });
        continue;
      }
      // Detect Fortify {cost} keyword (like Equip but for Fortifications attaching to lands)
      const fortifyMatch = eqLine.match(/^Fortify\s*(—\s*[^.]+|(?:\{[^}]+\})+|\d+)\.?(?:\s+(.+))?$/i);
      if (fortifyMatch) {
        const cost = fortifyMatch[1].replace(/^—\s*/, '');
        result.push({ index: i, fullText: ab, effectText: stripped, costText: cost,
                      activateLimit: null, isMonstrosity: false, monstrosityN: 0,
                      isFortify: true, fortifyCost: cost, options: null });
        continue;
      }
      const colonIdx = stripped.indexOf(':');
      if (colonIdx < 0) continue;
      // Skip triggered abilities (they may contain colons in their effect text)
      if (/^(?:when(?:ever)?|at)\b/i.test(stripped)) continue;
      // Skip "enchant [type]" lines
      if (/^enchant\s/i.test(stripped)) continue;
      // Skip "gains quoted ability" lines (e.g. saga chapters: 'This Saga gains "{T}: Add {C}."')
      // The colon is inside the quoted string, not a cost separator.
      if (stripped.substring(0, colonIdx).includes('"')) continue;
      const costText = stripped.substring(0, colonIdx).trim();
      const effectText = stripped.substring(colonIdx + 1).trim();
      if (!effectText) continue;
      // Detect activation limit: "Activate only once/twice each turn." / "Activate this ability only once/twice each turn."
      let activateLimit = null;
      const actLimitMatch = stripped.match(/activate(?:\s+this\s+ability)?\s+only\s+(\w+)(?: times)?\s+each\s+turn/i);
      if (actLimitMatch) {
        activateLimit = _parseWordNumber(actLimitMatch[1]);
      }
      // Detect Monstrosity N — an activated ability that can only fire if the
      // creature isn't already monstrous (CR 701.28). When it fires, N +1/+1
      // counters are placed on the creature and it gains the Monstrous trait.
      let isMonstrosity = false;
      let monstrosityN = 0;
      const monMatch = effectText.match(/^monstrosity\s+(\d+)\s*\.?\s*$/i);
      if (monMatch) {
        isMonstrosity = true;
        monstrosityN = parseInt(monMatch[1], 10);
      }
      // Detect "or"-style option splits (e.g. "gets +1/-1 or -1/+1", "gains flying or first strike").
      // Find a leading subject phrase + verb, then split the predicate on top-level " or ".
      // Skip "your choice of ..." (N-way comma list — too risky to auto-split).
      // Strip "Activate only …" condition tail first so "three or more" inside the condition
      // doesn't look like a predicate-level " or " choice.
      const effectForSplit = effectText.replace(/\s*\.\s*Activate(?:\s+this\s+ability)?\s+only\s+[^.]+\.?\s*$/i, '');
      let options = null;
      if (!isMonstrosity && !/your choice of/i.test(effectForSplit)) {
        const verbRe = /^(.+?\s+)(gets?|gains?|has|have|deals?|becomes?|loses?)\s+(.+)$/i;
        const vm = effectForSplit.match(verbRe);
        if (vm) {
          const subj = vm[1], verb = vm[2], pred = vm[3];
          // Only split on a single top-level " or ". Require a trailing clause or period so we don't
          // catch an " or " that's part of an adverbial tail ("... until end of turn. or ..." won't occur,
          // but we also skip if there are multiple " or " at top level).
          // Strip a trailing shared-modifier (e.g. "until end of turn", "this turn") and re-apply
          // to both options so "+1/-1 or -1/+1 until end of turn" → both options get "until end of turn".
          let core = pred, tail = '';
          const tailMatch = pred.match(/\s+(until\s+(?:end\s+of\s+turn|your\s+next\s+turn|end\s+of\s+combat)|this\s+turn)\s*\.?\s*$/i);
          if (tailMatch) {
            core = pred.substring(0, tailMatch.index);
            tail = ' ' + tailMatch[1].trim();
          }
          const parts = core.split(/\s+or\s+/i);
          // Not a choice between two outcomes: an "or" inside a quoted ability ('gains "{T}: Add
          // {U}, {B}, or {R}."' — Glamorous Outlaw), "can't attack or block" (Immovable Rod),
          // "the color or colors of your choice" (Scuttlemutt).
          // Nor an "or" inside a target's own words: "deals 1 damage to target player or
          // planeswalker", "to target attacking or blocking creature" (Bladeback Sliver, Archery
          // Training) offered "This creature deals planeswalker." as an option. A list of
          // types counts too: "target artifact, creature, or land you control" (Bazaar Trader).
          const orInTarget = parts.length === 2 && /\btarget\s+(?:[a-z-]+,\s+)*[^,.;"]*,?$/i.test(parts[0]) &&
            !/\btarget\b|\bdamage\b/i.test(parts[1].split(/[.;]/)[0]) && !/^[\dx+\-]/i.test(parts[1].trim());
          // Nor the "or" of a delayed trigger's event: "When The Pandorica becomes untapped or
          // leaves the battlefield, that permanent phases in" offered "becomes leaves the
          // battlefield" (also Coffin Queen).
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
      // "Choose left or right. Each player gains control of … the next player in the chosen
      // direction." (Aminatou, the Fateshifter): the direction is the option.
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

  /* Capture a lightweight snapshot of every permanent currently on the battlefield, so the
     "board snapshot" popup can render even after some of those cards have been removed.
     Returns plain objects holding only the display fields renderSnapshotBoard reads. */
  _snapshotPermsForCamera() {
    const fields = ['id','name','imageUri','owner','controller','isToken','isFaceDown',
      'faceDownMode','isManualEffect','isSpell','isTriggeredAbility','isActivatedAbility',
      'isEmblem','label','tapped','attacking','blocking','targetId','traits','counters',
      'abilitySourceId','printedTypes','printedSupertypes','printedSubtypes','printedPower',
      'printedToughness','isTransformable','isChooseableFace','isToken','isRoom','roomFaces',
      'roomLocked','isSideways','_isCrewEffect','_isSaddleEffect','_isEnchantPlayer',
      '_enchantedPlayerId','timestamp','hasBestow','classLevel'];
    const perms = this.permanents.map(p => {
      const copy = {};
      for (const f of fields) copy[f] = p[f];
      // Deep-copy mutable bits so later edits don't mutate the snapshot
      copy.traits = Array.isArray(p.traits) ? p.traits.slice() : [];
      copy.counters = p.counters ? { ...p.counters } : {};
      return copy;
    });
    const mutateStacks = (this.mutateStacks || []).map(s => s.slice());
    const bestowTargets = {};
    if (this.bestowTargets) {
      if (this.bestowTargets instanceof Map) {
        for (const [k, v] of this.bestowTargets) bestowTargets[k] = v;
      } else {
        Object.assign(bestowTargets, this.bestowTargets);
      }
    }
    return { perms, mutateStacks, bestowTargets };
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

  /* Shared: create a pseudo-permanent for a triggered/activated ability and parse its effects. */
  _addAbilityPseudo(sourcePermId, abilityIdx, effectText, fullText, kind, firedAtStates, savedGuesses, opts = {}) {
    const sourcePerm = this.getPermById(sourcePermId);
    if (!sourcePerm) return null;
    const countMap = kind === 'trigger' ? this.triggerCounts : this.activateCounts;
    if (!countMap.has(sourcePermId)) countMap.set(sourcePermId, new Map());
    const counts = countMap.get(sourcePermId);
    counts.set(abilityIdx, (counts.get(abilityIdx) || 0) + 1);
    const ts = this.nextTimestamp++;
    const prefix = kind === 'trigger' ? 'trig' : 'act';
    const label = kind === 'trigger' ? 'trigger' : 'activated';
    const sourceBaseName = sourcePerm.label ? `${sourcePerm.name} ${sourcePerm.label}` : sourcePerm.name;
    const pseudoPerm = {
      id: prefix + '_' + sourcePermId + '_' + abilityIdx + '_' + ts,
      // (One of a "for each opponent" ability's reflexive abilities names its opponent when there
      // are several: Nihiloor.)
      name: sourceBaseName + ' (' + label + ')'
        + (opts.forPlayerId && this.players.length > 2 ? ' for ' + this.getPlayerName(opts.forPlayerId) : ''),
      timestamp: ts,
      owner: sourcePerm.owner || 'player_0',
      controller: sourcePerm.controller || sourcePerm.owner || 'player_0',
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
    // The graveyards as the ability resolves, for its graveyard counts and conditions to read
    // (Conor, 2026-11-22: a spell's or fired ability's count is locked when it resolves).
    if (/\bgraveyards?\b/i.test(effectText)) pseudoPerm._firedAtGraveyards = _snapshotGraveyards();
    if (opts.forPlayerId) pseudoPerm._forPlayerId = opts.forPlayerId;
    this.permanents.push(pseudoPerm);
    // "{2}{B}, Exile this card from your graveyard: Put two +1/+1 counters on target creature"
    // (Venom, Evil Unleashed; Renew): the ability is used from the graveyard, so the card is
    // not on the battlefield to be targeted.
    if (kind === 'activated' && _exilesThisCardFromGraveyardAsCost(fullText)) pseudoPerm._excludeAbilitySource = true;
    // Likewise from the hand ("{1}{R}, Discard this card: …", channel, forecast, "When you cycle
    // this card, …") and once the card has left ("When this creature dies, target creature …").
    if (_abilityUsedOffTheBattlefield(fullText, kind)) pseudoPerm._excludeAbilitySource = true;
    // A {T} or {Q} in the cost taps or untaps the source as it is activated (Conor, 2026-11-26;
    // the only tapping the site does: effects that tap or untap stay the player's).
    else if (kind === 'activated') this._payTapCost(pseudoPerm, sourcePerm, fullText);
    // And when its one target is a card returned from your graveyard to the battlefield (Carnage,
    // Crimson Chaos; Geth, Thane of Contracts): never the source, which is on the battlefield.
    // (Read in the ability as printed: a saved board's effect text has its pronoun written out.)
    {
      const printed = String(fullText || effectText || '').replace(/"[^"]*"/g, '""');
      if ((printed.match(/\btarget\b/gi) || []).length === 1 &&
          /\btarget\b[^.]*\bcards?\b[^.]*\bfrom your graveyard to the battlefield\b/i.test(printed)) pseudoPerm._excludeAbilitySource = true;
    }
    // For triggered/activated abilities, convert "it" / "that creature" subject pronouns
    // to "target [type]" so effects like "Whenever a Cat attacks, it gains trample" become
    // targeted and require user selection.
    // IMPORTANT: This conversion is a UI convenience only — the original ability does NOT
    // actually target, so it bypasses shroud/hexproof. We flag this with _nonTargetingSelection.
    // (A save replays the text as _THEN_IF_RE below left it; read it back as it was written.)
    // (A d20 result row is fired with its "10—19 | " label, which is not part of the effect.)
    let parsedEffectText = effectText.replace(_D20_ROW_RE, '').replace(/\nIf (?:on resolution )?(?=[^,.\n]+,\s*[^.\n]*\b(?:gets?|gains?|has|have|becomes?|loses?)\b)/g, ' Then if ');
    // The subject of such a "target <trigger subject>" is a guess ("target Pirate" for the "it"
    // of Coercive Recruiter, which is whatever creature the ability took). Those subjects are
    // kept on the pseudo-permanent so the parser gives a restriction to every other "target X"
    // subject and to none of these. A board restored from a save replays this with the text
    // already rewritten, so the save carries the list (savedGuesses; null from a save made
    // before it did).
    const guessedSubjects = new Set(savedGuesses || []);
    const guessTarget = (subject) => { guessedSubjects.add(String(subject).toLowerCase()); return `target ${subject}`; };

    // "where X is this creature's power/toughness/mana value" — substitute X at fire time
    // using the source permanent's live final state (e.g. Ouroboroid).
    // "You may have target creature get -1/-1 until end of turn" (Fourth Bridge Prowler), "you may
    // have target creature get +2/+2 and gain haste" (Painsmith): the target is the subject.
    parsedEffectText = parsedEffectText.replace(
      // ("That creature's controller may have target creature of their choice get -3/-3" — Death
      // Match — likewise; whose choice it is does not change what is chosen.)
      /\b(?:you|that (?:creature|permanent|player)(?:'s controller)?|its controller|they) may have ((?:another |up to \w+ )?target [^.,]*?)(?: of (?:their|your|his or her) choice)? (get|gain|become|lose|have)\b([^.]*)/gi,
      (_, subject, verb, rest) => {
        const s3 = (v) => v.toLowerCase() === 'have' ? 'has' : v.toLowerCase() + 's';
        return subject + ' ' + s3(verb) + rest.replace(/\b(and|,) (get|gain|become|lose|have)\b/gi, (m, j, v) => j + ' ' + s3(v));
      }).replace(/^./, c => c.toUpperCase());
    if (/\bX\b/.test(parsedEffectText) && firedAtStates && sourcePermId) {
      const sourceFinalState = firedAtStates.get(sourcePermId);
      if (sourceFinalState) {
        const powerMatch = parsedEffectText.match(/,?\s*where\s+X\s+is\s+this\s+(?:creature|card|permanent)'?s?\s+power\b/i);
        const toughMatch = parsedEffectText.match(/,?\s*where\s+X\s+is\s+this\s+(?:creature|card|permanent)'?s?\s+toughness\b/i);
        const mvMatch    = parsedEffectText.match(/,?\s*where\s+X\s+is\s+(?:this\s+(?:card|permanent|creature)'?s?\s+)?mana\s+value\b/i);
        if (powerMatch) {
          const xVal = sourceFinalState.power || 0;
          parsedEffectText = parsedEffectText
            .replace(powerMatch[0], '')
            .replace(/\bX\b/g, String(xVal));
        } else if (toughMatch) {
          const xVal = sourceFinalState.toughness || 0;
          parsedEffectText = parsedEffectText
            .replace(toughMatch[0], '')
            .replace(/\bX\b/g, String(xVal));
        } else if (mvMatch) {
          const xVal = sourceFinalState.manaValue || 0;
          parsedEffectText = parsedEffectText
            .replace(mvMatch[0], '')
            .replace(/\bX\b/g, String(xVal));
        }
      }
    }

    if (firedAtStates && sourcePermId) parsedEffectText = _lockFireTimeBasePT(parsedEffectText, firedAtStates, sourcePermId);
    if (firedAtStates && sourcePermId) parsedEffectText = _fireTimeTargetPowerBound(parsedEffectText, firedAtStates, sourcePermId);
    // "…base power becomes equal to that creature's power" (Belligerent Yearling): the number
    // is another object's, picked after firing.
    const refPT = _basePTFromOtherObject(parsedEffectText, kind === 'trigger' ? fullText : '');
    if (refPT) parsedEffectText = refPT.text;
    // "…gains all activated abilities of target creature" (Quicksilver Elemental): likewise.
    const refAb = refPT ? null : _abilitiesFromOtherObject(parsedEffectText);
    if (refAb) parsedEffectText = refAb.text;
    // "… with power less than or equal to the amassed Army's power" (Grishnákh, Brash
    // Instigator; Nihiloor): the target is bounded by an object the ability chose.
    const refBound = (refPT || refAb) ? null : _powerBoundFromChosenObject(parsedEffectText);
    if (refBound) parsedEffectText = refBound.text;
    // "It gains this card's other abilities" (Symbiote Spider-Man): its printed abilities, quoted.
    const otherAb = _otherAbilitiesOfThisCard(parsedEffectText, sourcePerm.printedAbilities, fullText);
    if (otherAb) parsedEffectText = otherAb.text;

    // "where X is the number of [gameState desc]" — snapshot count at fire time so the
    // displayed effect text and the P/T boost are both frozen to the board state at resolution,
    // not recalculated every time the inspector re-renders.
    if (/\bX\b/.test(parsedEffectText) && firedAtStates) {
      const _whereXMatch = /,?\s*where\s+X\s+is\s+the\s+number\s+of\s+([^.;\n]+)/i.exec(parsedEffectText);
      if (_whereXMatch) {
        // ("… in your graveyard, then you may have this creature fight that creature" — Kraul
        // Harpooner: the count ends at ", then".)
        let _descRaw = _whereXMatch[1].trim().replace(/\.$/, '').replace(/,\s*then\b.*$/i, '');
        // "… where X is the number of colors among those creatures" (General Tazri): those are
        // the creatures the sentence's subject names ("Ally creatures you control").
        if (/\bthose (?:creatures|permanents)$/i.test(_descRaw)) {
          const _subj = /^(?:until end of turn,\s*)?(.+?)\s+gets?\s+[+-]X\//i.exec(parsedEffectText);
          if (_subj) _descRaw = _descRaw.replace(/\bthose (?:creatures|permanents)$/i, _subj[1]);
        }
        const _srcState = sourcePermId ? firedAtStates.get(sourcePermId) : null;
        const _snapVal = _computeForEachCount(_descRaw, firedAtStates, _srcState, null);
        if (_snapVal !== null && _snapVal !== undefined) {
          parsedEffectText = parsedEffectText
            .replace(_whereXMatch[0], _whereXMatch[0].replace(/where\s+X\s+is/i, `where ${_snapVal} is`))
            .replace(/\bX\b/g, String(_snapVal))
            // ("becomes an X/X Elemental" reads "a 3/3 Elemental".)
            .replace(/\b(an?) (?=(\d+)\/\d)/gi, (m, art, n) => (/^(?:8\d*|11|18)$/.test(n) ? 'an ' : 'a '));
        }
      }
    }

    // "…, choose one and this card gets +1/+1 until end of turn." with two modes that change
    // no characteristic (Glorfindel, Dauntless Rescuer): the boost happens whichever is chosen.
    parsedEffectText = parsedEffectText.replace(/^choose one and\s+(?=this\b)/i, '');
    // "…becomes a random color permanently." (Prismatic Dragon): rolled now. A saved board
    // replays the text with the colour already written in.
    parsedEffectText = parsedEffectText.replace(/\bbecomes a random color(?:\s+permanently)?/gi,
      () => `becomes ${this._randomPick(['white', 'blue', 'black', 'red', 'green'])}`);
    // Strip leading "if [condition], " — this is a resolution condition, not a filter or target.
    // e.g. Eminence: "if this card is in the command zone or on the battlefield, another target Cat..."
    // "If this land isn't a creature, it becomes a 2/4 Wizard creature …" (Great Hall of the
    // Biblioplex, Veiled Serpent): "it" is the permanent the condition just named.
    parsedEffectText = _ownTypeAsSelf(parsedEffectText, sourcePerm);
    parsedEffectText = parsedEffectText.replace(/^if\s+this\s+(land|permanent|creature|artifact|enchantment|card|token|vehicle|equipment)\s+[^,]+,\s*it\s+(?=becomes?\b)/i, 'This $1 ');
    // A target named only in that condition is still what "it" means afterwards: "If target
    // attacking creature token is the chosen type, put three +1/+1 counters on it and it gains
    // deathtouch" (A Killer Among Us).
    {
      const _ifClause = parsedEffectText.match(/^if\s+[^,]+,\s*/i);
      const _ifTarget = _ifClause && /\btarget\b/i.test(_ifClause[0]) ? _abilityTargetBefore(_ifClause[0], _ifClause[0].length) : null;
      if (_ifTarget && !/\btarget\b/i.test(parsedEffectText.slice(_ifClause[0].length))) {
        parsedEffectText = _ifClause[0] + parsedEffectText.slice(_ifClause[0].length)
          .replace(/\bit\s+(gets?|gains?|has|becomes?|loses?)\b/i, _ifTarget + ' $1');
      }
    }
    // "When this Aura enters, if it's on the battlefield, it loses "enchant creature card in a
    // graveyard" and gains …" (Animate Dead, Dance of the Dead): both "it"s are the permanent
    // that entered, never a pick.
    {
      const _entered = kind === 'trigger' && String(fullText || '').match(/^when(?:ever)?\s+(this\s+[\w-]+)\s+enters\b/i);
      // (Written "This enchantment": the parser reads that, not "this Aura", as the card itself.
      // "loses "…" and gains "…"" is two sentences, so each is read as the card's own.)
      const _self = /^this\s+aura$/i.test(_entered ? _entered[1] : '') ? 'This enchantment'
        : _entered ? _entered[1].charAt(0).toUpperCase() + _entered[1].slice(1).toLowerCase() : '';
      if (_entered && /^if\s+it's\s+(?:still\s+)?on\s+the\s+battlefield,\s*it\s+(?:gets?|gains?|has|becomes?|loses?)\b/i.test(parsedEffectText)) {
        parsedEffectText = parsedEffectText
          .replace(/^if\s+it's\s+(?:still\s+)?on\s+the\s+battlefield,\s*it\s+/i, _self + ' ')
          .replace(/^([^.]*?\bloses\s+"[^"]*")\s+and\s+gains\s+"(\w)/i, (_, lost, c) => `${lost}. ${_self} gains "${c.toUpperCase()}`);
      }
    }
    parsedEffectText = parsedEffectText.replace(/^if\s+[^,]+,\s*/i, '');
    parsedEffectText = _fireTimeBecomesRewrites(parsedEffectText, this.players.length);
    parsedEffectText = _writeOutEarthbend(parsedEffectText);
    parsedEffectText = _writeOutConditionalItems(parsedEffectText);
    parsedEffectText = _writeOutPronounClauseList(parsedEffectText);
    parsedEffectText = _fireTimeNewObjectRewrites(parsedEffectText);
    const cardValueText = _fireTimeCardValueAsX(parsedEffectText);
    if (cardValueText) parsedEffectText = cardValueText;
    // Strip "Activate only if/when/as …" restriction — already enforced at fire time, should not
    // become a continuous layer condition on the pseudo-perm's effects.
    parsedEffectText = parsedEffectText.replace(/\s*\.\s*Activate(?:\s+this\s+ability)?\s+only\s+[^.]+\.?\s*$/i, '');
    // Handle "you may pay {cost}. If you do, [effect]" pattern.
    // This arises in triggered abilities where an optional mana cost gates the effect.
    // For this tool, assume the cost is always paid and parse only the actual effect.
    // Pattern: "you may pay <anything>. If you do, <effect>" (case-insensitive, across sentences)
    parsedEffectText = parsedEffectText.replace(
      /you may pay [^.]+\.\s*If you do,?\s*/gi,
      ''
    );

    // Infer the subject type from the trigger condition (the part before the first comma).
    // This lets us convert "it" → "target Cat" instead of "target creature" for e.g.
    // "Whenever another Cat you control attacks, …it gains trample…"
    let triggerSubject = 'creature'; // safe default
    let triggerHasAnother = false;
    let triggerIsSelf = false; // true when condition starts with "this creature/this permanent/this card"
    // "Whenever equipped creature attacks, it gains deathtouch …" (Reaper's Talisman): a pronoun
    // with no target before it is the permanent the source is attached to, not a new target.
    let triggerAttached = null;
    if (fullText && kind === 'trigger') {
      // A modal trigger's full text carries its "• …" mode lines; the condition is in the first.
      const headLine = fullText.trim().split('\n')[0];
      const stripped = (_modalTriggerHeader(headLine) || headLine).replace(/^[^{\n.;"—\u2014]+[\u2014—]\s*/g, '');
      const commaIdx = _triggerConditionCommaIndex(stripped);
      const condText = commaIdx >= 0 ? stripped.substring(0, commaIdx) : stripped;
      // Detect self-referential trigger: "this creature/permanent/card/token [action]"
      // In this case "it" in the effect refers back to the source itself.
      // Strip leading trigger keyword ("Whenever/When/At") before testing.
      const condCore = condText.replace(/^(?:when(?:ever)?|at)\s+/i, '');
      // "You may exert this creature as it attacks. When you do, it gets …": "it" is the exerter.
      if (/^this\s+(?:creature|permanent|card|token)\b/i.test(condCore) || /^you may exert this\b/i.test(condCore)) {
        triggerIsSelf = true;
      }
      // "Whenever this creature or equipped creature attacks, it gets +2/+0" (Chainflail Centipede):
      // attached, the source is no creature and only the equipped one can be meant.
      const _attM = condCore.match(/^(this\s+creature\s+or\s+)?((?:equipped|enchanted|fortified)\s+(?:creature|permanent|land|artifact))\b(?!'s)/i);
      // ("When enchanted creature dies, … It loses "enchant creature" …" — Takklemaggot: once it
      // has left, "it" is not that creature.)
      const _attGone = /^(?:this\s+creature\s+or\s+)?(?:equipped|enchanted|fortified)\s+\w+\s+(?:dies|leaves\b|is put into)/i.test(condCore);
      if (_attM && !_attGone && (!_attM[1] || this._attachedTargetOf(sourcePermId))) {
        triggerAttached = _attM[2].toLowerCase();
        triggerIsSelf = false;
      }
      // "another [subtype/type]" — also marks that the source itself is excluded
      const anotherMatch = condText.match(/\banother\s+((?:nontoken\s+)?[A-Za-z]\w*)/i);
      if (anotherMatch) {
        triggerHasAnother = true;
        triggerSubject = anotherMatch[1];
      } else {
        // "a/an [subtype/type] [action]" — e.g. "a creature attacks you"
        const aMatch = condText.match(/\ban?\s+((?:nontoken\s+)?[A-Za-z]\w*)\s+(?:you\s+(?:control|own)\s+)?(?:attacks?|dies|enters|leaves|is\s+dealt|gains?|loses?)/i);
        if (aMatch) triggerSubject = aMatch[1];
      }
      // "Whenever a player attacks, … that player chooses an attacking creature. It gets +2/+0"
      // (Mirkwood Trapper): a player is never what "it gets/gains" means.
      if (/^(?:player|opponent)s?$/i.test(triggerSubject)) triggerSubject = 'creature';
    }
    // "Whenever one or more Warriors you control attack a player, target creature that player
    // controls becomes a Coward" (Gornog, the Red Reaper): the player attacked is an opponent. So
    // is the player your permanent deals combat damage to ("Whenever this creature deals combat
    // damage to a player, … gain control of target creature that player controls" — Riptide
    // Entrancer, Stilt-Man) and an opponent the trigger names ("At the beginning of each
    // opponent's upkeep" — Tooth Collector; "Whenever an opponent becomes the monarch" — Garland).
    // Not "each player's turn" (Kitt Kanto): that player can be you.
    const _trigCond = fullText ? fullText.trim().split('\n')[0].split(',')[0] : '';
    if (fullText && kind === 'trigger' && (/\battacks? (?:a player|an opponent)\b/i.test(fullText.trim().split('\n')[0])
        || /\b(?:this [\w-]+|you control)\s+deals? combat damage to (?:a player|an opponent)\b/i.test(_trigCond)
        || /\b(?:each|an) opponent\b|\bopponent's\b/i.test(_trigCond))) {
      parsedEffectText = parsedEffectText.replace(/\b(target [\w-]+(?:,? [\w-]+)*?) that player controls\b/gi, '$1 an opponent controls');
    }
    // "another" or "other [thing]" in the effectText also excludes the source
    // (e.g. "another target creature", "each other creature you control").
    // ("In addition to its other types" — Liquimetal Coating — is not that "other", nor is
    // "a creature type other than Wall" — Imagecrafter, nor an "other" in a count: "it gets
    // +1/+0 … for each other attacking Goblin" — Goblin Rabblemaster — says who is counted.)
    const _effectTextForOther = parsedEffectText.replace(/\b(?:its|their|his|her|the|any)\s+other\b|\btypes?\s+other\s+than\b|\b(?:for each|the (?:total )?number of)\s+other\b(?!\s+target\b)/gi, '');
    const effectHasAnother = /\banother\s+(?:target\s+)?[A-Za-z]/i.test(_effectTextForOther) || /\bother\s+[A-Za-z]/i.test(_effectTextForOther);
    // "Another" in the trigger condition says who caused the trigger, not who may be targeted:
    // "Whenever this creature or another Human you control enters, target creature gains double
    // strike" (Théoden, King of Rohan) can target Théoden. It only keeps the source out when the
    // effect has no target of its own and so is about the permanent that caused the trigger.
    if (effectHasAnother || (triggerHasAnother && !/\btarget\b/i.test(parsedEffectText))) pseudoPerm._excludeAbilitySource = true;
    // "When this Aura enters, target creature you control other than enchanted creature gets
    // +2/+2" (Due Diligence): nor the permanent the source is attached to (cards-targeting.js,
    // _isAttachedOfAbilitySource).
    if (/\bother than (?:enchanted|equipped) (?:creature|permanent)\b/i.test(parsedEffectText)) pseudoPerm._excludeAttachedOfSource = true;
    if (effectHasAnother) triggerHasAnother = true;

    // Whether the effect already names an explicit "target" (independent of any "it"
    // conversion below). When it does, a pronoun like "It loses all abilities" refers to
    // that chosen target — not the source — so a self-referential trigger must NOT auto-pin
    // the targeted effect to the source (e.g. The Wondrous Wasp: "When [self] enters, tap up
    // to one target creature. It loses all abilities …").
    // "choose any number of creatures with different powers. Those creatures gain …"
    // (Sigarda's Vanguard) names the objects it affects just as a target does.
    const _effectTextHadExplicitTarget = /\btarget\b|\bchoose (?:any number of|up to \w+|two|three|four|five|six) (?:creatures|lands|artifacts|enchantments|permanents)\b/i.test(parsedEffectText);

    // "Whenever one or more Elves you control attack, they gain deathtouch …" — "they" are the
    // attackers named by the trigger condition, which the effect text no longer carries.
    if (fullText && kind === 'trigger' && /^they\s+(?:each\s+)?(?:gain|get|have|become)\b/i.test(parsedEffectText)) {
      const _attackers = fullText.match(/\bone or more\s+(?:other\s+)?([^,]+?)\s+attacks?\b/i);
      if (_attackers) {
        parsedEffectText = parsedEffectText.replace(/^they\b/i,
          /^attacking\b/i.test(_attackers[1]) ? _attackers[1] : 'Attacking ' + _attackers[1]);
      }
    }

    // "…put three +1/+1 counters on target land you control. If you do, that land becomes …"
    // (Cyclone Sire): the optional part is assumed done, as with "you may pay" above.
    // (A condition on the reflexive trigger — "When you do, if it has four or more quest counters
    // on it, …" — is left for the parser, which gates everything after it: Earthbender Ascension.)
    // ("If you do, …" / "When you do, …" stay in the text: whether the optional part was done is
    // asked with a toggle — _splitConditionalBranches. The parser strips what that leaves.)
    // A pronoun after a target the effect names is that target, and is written out as it:
    // "put a trample counter on up to one target creature you control. It becomes a Bear …"
    // (Beorn the Fierce) reads "target creature you control becomes a Bear …", so every parser
    // sees the real target and the picker offers what the ability can take. Only a pronoun
    // with no such target before it falls back on a guess or a bare noun, and only that is a
    // pick the ability does not target (didItConversion).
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
    let didItConversion = false;
    // "…the base power and toughness of each creature that dealt damage to it this turn become
    // 0/2" (Brine Hag): who dealt damage is not tracked, so the creatures are picked.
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
          // Nor the "it's" of a rider's condition ("If it's a land, it becomes an Island in addition …").
          // One noun of a list ("up to one target artifact, creature, or non-Aura enchantment card"
          // — Excava, the Risen Past) is as much a guess as the trigger subject.
          const namedOneOfSeveral = named && /^\s*(?:,|or\b|and\b)/i.test(soFar.slice(named[0].length));
          const sentenceStart = soFar.length - sentence.length - 1;
          return sentence.replace(/(?<!except\s)(?<!\bif\s)(?<!\bas long as\s)\bit's\s+(an?\s+[^.]*?\bin addition to its other\b)/gi,
            (_, rest, offset) => {
              const real = targetFor(soFar, sentenceStart + offset);
              if (real) return `${real} is ${rest}`;
              didItConversion = true;
              return `${!named ? guessTarget(triggerSubject) : namedOneOfSeveral ? guessTarget(named[1].toLowerCase()) : 'target ' + named[1].toLowerCase()} is ${rest}`;
            });
        }).join(' ');
      }
      // "that land becomes …", "the creature gains …"
      parsedEffectText = parsedEffectText.replace(
        /\b(?:that\s+(land|artifact|enchantment|planeswalker)|the\s+(creature))\s+(get[s]?|gain[s]?|ha[s]|have|is|becomes?|loses?)\b/gi,
        (_, n1, n2, verb, offset, whole) => {
          const noun = (n1 || n2).toLowerCase();
          const real = targetFor(whole, offset, noun);
          if (!real && triggerAttached && triggerAttached.endsWith(' ' + noun)) return `${triggerAttached} ${verb}`;
          if (!real) didItConversion = true;
          return `${real || 'target ' + noun} ${verb}`;
        });
    }
    // "Whenever a Mutant you control attacks, double its power" — "its" is the creature the
    // trigger condition names (or the equipped/enchanted creature), never the ability itself.
    if (/\bdouble\s+its\s+(?:power|toughness)\b/i.test(parsedEffectText)) {
      const attached = kind === 'trigger' && fullText
        ? fullText.match(/\b(?:when(?:ever)?)\s+((?:equipped|enchanted|fortified)\s+\w+)\b/i) : null;
      const owner = attached ? attached[1].toLowerCase() : guessTarget(triggerSubject);
      parsedEffectText = parsedEffectText.replace(/\bdouble\s+its\s+(power|toughness)\b/gi, `double ${owner}'s $1`);
      if (!attached) didItConversion = true;
    }
    // "…untap this creature. It gains protection …" (Pristine Skywise): the effect itself names
    // the source before the pronoun, so "it" is the source, whatever the trigger condition says.
    // "…put a +1/+1 counter on this Vehicle and it gains menace" (Mukotai Soulripper): likewise.
    parsedEffectText = parsedEffectText.replace(
      /\b(on|untap|tap) (this (?:creature|vehicle|permanent|artifact|land|enchantment|card)) and it (?=(?:gains?|gets?|has|becomes?|loses?)\b)/gi,
      '$1 $2 and $2 ');
    parsedEffectText = _resolveItToAbilitySource(parsedEffectText);
    // "Target creature …. If it's a Vampire, it also gains lifelink": the rider is about that target.
    parsedEffectText = _resolveRiderSubjectToTarget(parsedEffectText);
    // A pronoun subject becomes the target it stands for, or failing that a guess.
    const pronounSubject = (noun) => (match, verb, offset, whole) => {
      // "Create a 1/1 green Splinter creature token. It has flying …" (Splintering Wind): the
      // token just made, which the site does not create; left as written (the parser skips it).
      if (/\bcreates?\b[^.]*\btokens?\b[^.]*\.\s*$/i.test(whole.slice(0, offset))) return match;
      const real = targetFor(whole, offset, noun);
      // (The attached permanent: "Whenever enchanted creature becomes blocked, it gets +4/+0" —
      // Bestial Fury; "… the creature gets +2/+2" — Slab Hammer.)
      if (!real && triggerAttached && (!noun || triggerAttached.endsWith(' ' + noun))) return `${triggerAttached} ${verb}`;
      if (!real) didItConversion = true;
      return `${real || guessTarget(triggerSubject)} ${verb}`;
    };
    // "Whenever this creature attacks, switch its power and toughness until end of turn"
    // (Valakut Fireboar): "its" is the source the trigger condition names, or else the object
    // the trigger is about.
    if (kind === 'trigger' && !_effectTextHadExplicitTarget && /\bswitch\s+its\s+(?:power|toughness)\b/i.test(parsedEffectText)) {
      const owner = triggerIsSelf ? 'this creature' : guessTarget(triggerSubject);
      parsedEffectText = parsedEffectText.replace(/\bswitch\s+its\s+(?=power|toughness)/gi, (m) => `${m[0]}witch ${owner}'s `);
      if (!triggerIsSelf) didItConversion = true;
    }
    // "Whenever this creature attacks, you may have it become a copy of another target Dinosaur you
    // control" (Sunfrill Imitator): with no target before it, "it" is the source, as the copy's
    // own subject ("this creature becomes a copy of another target …" leaves the card out).
    if (triggerIsSelf) {
      const _itCopy = parsedEffectText.search(/\bit\s+becomes?\s+a\s+copy\s+of\b/i);
      if (_itCopy >= 0 && !/\btarget\b/i.test(parsedEffectText.slice(0, _itCopy))) {
        parsedEffectText = parsedEffectText.slice(0, _itCopy) + 'this creature ' + parsedEffectText.slice(_itCopy).replace(/^it\s+/i, '');
      }
    }
    if (/\bit\b/i.test(parsedEffectText)) {
      // Replace "it gets/gains/has/is/becomes/loses" → "target [subject] gets/gains/..."
      // (Not "Target opponent whose turn it is puts …" — The Beamtown Bullies.)
      parsedEffectText = parsedEffectText.replace(/(?<!\bturn\s)\bit\s+(get[s]?|gain[s]?|ha[s]|have|is|becomes?|loses?)\b/gi, pronounSubject(null));
      // "Whenever enchanted creature attacks, if its power is 2 or less, it can't be blocked this
      // turn" (Writ of Passage), "… it doesn't untap …" (Stitcher's Graft): rules about the attached one.
      if (triggerAttached) parsedEffectText = parsedEffectText.replace(/(?<!\bturn\s)\bit\s+(can't|doesn't|must)\b/gi,
        (m, verb, offset, whole) => targetFor(whole, offset, null) ? m : `${triggerAttached} ${verb}`);
      const afterSubjects = parsedEffectText;
      // Replace "its power" / "its toughness" → "that creature's power"
      parsedEffectText = parsedEffectText.replace(/\bits\s+(power|toughness)\b/gi, "that creature's $1");
      if (parsedEffectText !== afterSubjects) didItConversion = true;
    }
    // Also convert "that creature/permanent" pronouns (e.g. Gahiji: "that creature gets +2/+0")
    {
      // "…become a copy of another target creature you control …. If you do, this card and that
      // creature each get +2/+0" (Gogo, Mysterious Mime): the second of the pair is the target.
      parsedEffectText = parsedEffectText.replace(
        /\b(this\s+\w+\s+and\s+)that\s+(creature|permanent)(?=\s+(?:each|both)\s+(?:get|gain|have|lose)\b)/gi,
        (whole, lead, noun, offset, text) => {
          const real = targetFor(text, offset, noun.toLowerCase());
          return real ? lead + real : whole;
        });
      parsedEffectText = parsedEffectText.replace(/\bthat\s+creature\s+(get[s]?|gain[s]?|ha[s]|have|is|becomes?|loses?)\b/gi, pronounSubject('creature'));
      parsedEffectText = parsedEffectText.replace(/\bthat\s+permanent\s+(get[s]?|gain[s]?|ha[s]|have|is|becomes?|loses?)\b/gi, pronounSubject('permanent'));
    }
    // "… Then if you control five or more Rats, each Rat you control gets +2/+0 until end of
    // turn" (Ogre Chitterlord): a condition on that sentence alone, checked after the rest of
    // the ability has happened, so it reads the board as it is and not the fire-time snapshot.
    // It gets a line of its own so the sentence before it (a token with a quoted ability) does
    // not hide it.
    // A pronoun in it ("Then if that creature has power 4 or greater, it gains first strike" —
    // Strider, Ranger of the North) is the target already chosen, not a second one to pick.
    const thenIfAt = parsedEffectText.search(_THEN_IF_RE);
    // (By now the pronoun reads "target creature", the same words as the target before it.)
    const thenIfSameTarget = thenIfAt >= 0 && (parsedEffectText.slice(thenIfAt).match(/\btarget\s+\w+/gi) || [])
      .every(phrase => parsedEffectText.slice(0, thenIfAt).toLowerCase().includes(phrase.toLowerCase()));
    // A test of power or toughness is read as the ability resolves (see _finalPT).
    parsedEffectText = parsedEffectText.replace(_THEN_IF_RE,
      (_, cond) => `\nIf ${/\b(?:power|toughness)\b/i.test(cond) ? 'on resolution ' : ''}${cond}, `);
    // "for each land on the battlefield, choose a basic land type at random. Those lands become
    // the land types chosen this way." (Lydari Druid): rolled now, one line and one slot a land.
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
    // Lands given a type at random are not targeted either.
    // (Thelonite Monk's own "Target land becomes a Forest." is a target, not a roll.)
    const isRolledLandTypes = _ROLLED_LAND_TYPES_RE.test(parsedEffectText) && (!!rolledLandIds || /\bat random\b/i.test(fullText || ''));
    if (isRolledLandTypes) didItConversion = true;
    // Creatures "chosen this way" (Elrond of the White Council) are chosen, not targeted. A save
    // replays the text with the choice already written out as targets, after its vote sentence.
    if (/\bchosen this way,?\s+and they\b/i.test(effectText) ||
        /\bthe voter chooses an? \w+ they control\.\s+Gain control of any number of target\b/i.test(effectText)) didItConversion = true;
    if (didItConversion) pseudoPerm._nonTargetingSelection = true;
    pseudoPerm._guessedTargetSubjects = savedGuesses === null ? null : [...guessedSubjects];
    // Sync oracleText with the fully-processed parsedEffectText (X substituted, "if" stripped, etc.)
    // (A "…becomes equal to that creature's power" sentence keeps its own words on display and
    // in a save, which replays this text; only the parser sees the placeholder.)
    // So does "It gains this card's other abilities".
    // (A pronoun written out as its target starts its sentence with a capital: "Untap that
    // creature. Target nonlegendary creature an opponent controls gains haste" — Grishnákh.)
    // (Also after a mode's name: "Bull Rush — Equipped creature gains …" — The Spear of Leonidas.)
    parsedEffectText = parsedEffectText.replace(/(^|\.\s+|\n|\u2014\s+)(target|equipped|enchanted|fortified)\b/g, (_, lead, w) => lead + w[0].toUpperCase() + w.slice(1));
    // A creature type the source chose as it entered is written into the fired text, as
    // _reparseWithChoices writes it into the card's: "{1}: … becomes a copy of target creature you
    // control of the chosen type" (Mirror of the Forebears) offered every creature of yours.
    if (sourcePerm.chosenCreatureType && /\bof the chosen (?:creature )?type\b/i.test(parsedEffectText)) {
      const ct = sourcePerm.chosenCreatureType;
      parsedEffectText = parsedEffectText
        .replace(/\b(creatures?\b[^.]*?\byou control)\s+of the chosen (?:creature )?type\b/gi, `${ct} $1`)
        .replace(/\bof the chosen (?:creature )?type\b/gi, ct);
    }
    let shownText = parsedEffectText;
    for (const r of [refPT || refAb || refBound, otherAb]) if (r) shownText = shownText.replace(r.plain, r.original);
    pseudoPerm.oracleText = shownText;
    const fakeCard = { name: sourcePerm.name, oracle_text: parsedEffectText, type_line: 'Instant', colors: sourcePerm.printedColors, cmc: 0 };
    // Detect "basic land type of your choice" in the ability text so the land-type
    // dropdown appears on the activated-ability pseudo-permanent (not on the source card).
    // Also "Choose a land type. Target creature you control gains snow landwalk of the chosen
    // type" (Barbarian Guides).
    if (/\bbasic land type of your choice\b|\bchoose a basic land type\b[^.]*\.[^\n]*\bbecomes? that type\b|\bchoose a (?:basic )?land type\b[^.]*\.[^\n]*\blandwalk of the chosen type\b/i.test(parsedEffectText)) {
      pseudoPerm.needsChosenLandType = true;
      pseudoPerm.chosenLandType = null;
      pseudoPerm.originalOracleText = parsedEffectText;
      pseudoPerm.originalCard = fakeCard;
    }
    // Same for a creature type chosen as the ability resolves: "becomes the creature type of
    // your choice" (Mistform cycle), "Choose a creature type. … becomes that type" (Imagecrafter).
    if (/\bcreature type of your choice\b|\bchoose a creature type\b[^.]*\.[^\n]*\bbecomes? that type\b/i.test(parsedEffectText)) {
      pseudoPerm.needsChosenCreatureType = true;
      pseudoPerm.chosenCreatureType = null;
      pseudoPerm.originalOracleText = parsedEffectText;
      pseudoPerm.originalCard = fakeCard;
    }
    // "put that many +1/+1 counters …, then up to that many target lands …" (Primal Adversary):
    // how many times the cost was paid is asked for like any other X.
    // So is a number read off a card that is not on the battlefield (see _fireTimeCardValueAsX).
    // So is the X of an activation cost: "{X}: Until end of turn, creatures you control have base
    // power and toughness X/X …" (Mirror Entity), "{X}{R}{G}, {T}: Target creature gets +X/+0 …"
    // (Kessig Wolf Run). Not an X the text defines itself ("where X is …").
    // And the X of "Monstrosity X" read by its trigger: "When this creature becomes monstrous,
    // goad up to X target creatures your opponents control" (Death Kiss; CR 702.94c).
    const costPaidX = (kind === 'activated' && /^[^:]*\{X\}[^:]*:/.test(fullText || '') ||
        kind === 'trigger' && /\bbecomes monstrous\b/i.test(fullText || '')) &&
      /\bX\b/.test(parsedEffectText) && !/\bwhere X is\b/i.test(parsedEffectText);
    if (_PAID_TIMES_X_RE.test(parsedEffectText) || cardValueText || costPaidX) {
      pseudoPerm.hasXValue = true;
      pseudoPerm.xValue = null;
      pseudoPerm.originalOracleText = parsedEffectText;
      pseudoPerm.originalCard = fakeCard;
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
    // Determine the ability's overall target restriction from the earliest targeted effect
    // that specifies one. This is stamped on ALL effects so that the snapshot gate in
    // effectAppliesToPerm can uniformly block the ability when the target didn't qualify
    // at fire time — even for effects like REMOVE_ABILITIES that lack their own targetRestriction.
    // An ability with a target per sentence ("target creature an opponent controls gets -2/-2 and
    // target creature you control gets +2/+2" - Gurmag Rakshasa) has one restriction per target
    // slot: each slotted effect takes the earliest of its own slot.
    let abilityTargetRestriction = null;
    const slotTargetRestriction = new Map();
    if (firedAtStates) {
      for (const eff of newEffects) {
        if (eff.scope === 'targeted' && !eff.selfTarget && eff.targetRestriction) {
          if (!abilityTargetRestriction) abilityTargetRestriction = eff.targetRestriction;
          if (eff._targetSlot !== undefined && !slotTargetRestriction.has(eff._targetSlot)) slotTargetRestriction.set(eff._targetSlot, eff.targetRestriction);
        }
      }
    }
    for (const eff of newEffects) {
      eff.isSpellEffect = true;
      eff.sourceId = pseudoPerm.id;
      eff.sourceName = pseudoPerm.name;
      eff.timestamp = ts;
      if (didItConversion) eff._nonTargetingSelection = true;
      if (firedAtStates) eff._firedAtStates = firedAtStates;
      // "each other creature you control" (etc.): exclude the original ability source from
      // global effects. The pseudo-perm's sourceId is the pseudo-perm itself, so the engine's
      // affectsSelf gate (which compares against effect.sourceId) can't see the real source.
      // Stamp the origin id so effectAppliesToPerm can exclude it directly.
      if (pseudoPerm._excludeAbilitySource && eff.scope === 'global' && eff.affectsSelf === false) {
        eff._excludeSourceId = sourcePermId;
        // "Whenever enchanted creature attacks, each other creature …" (Martial Impetus): the
        // creature left out is the one the Aura or Equipment is attached to.
        // (Looked up when the effect is applied: a restored board fires the ability before the
        // Aura's own target is set again.)
        if (/^when(?:ever)?\s+(?:enchanted|equipped)\s+(?:creature|permanent)\b/i.test(fullText || '')) eff._excludeAttachedOfId = sourcePermId;
      }
      const ownRestriction = eff._targetSlot !== undefined ? (slotTargetRestriction.get(eff._targetSlot) || null) : abilityTargetRestriction;
      if (ownRestriction) eff._abilityTargetRestriction = ownRestriction;
      // "creatures you control other than this creature become copies of …" (Deceiver of Form).
      // An ability used from the graveyard (Naga Fleshcrafter's renew) has no source on the
      // battlefield to become a copy.
      if (eff.type === EFFECT_TYPE.COPY && eff.params && eff.params.massCopy &&
          (eff.affectsSelf === false || /\bexile this card from your graveyard\b/i.test(fullText || ''))) {
        eff._excludeSourceId = sourcePermId;
      }
      // Imprint copy from an activated ability (Dermotaxi): the imprinted exile entries are
      // tagged with the original source perm, not the pseudo-perm. Remap so the engine's
      // imprint lookup + selfTarget both resolve to the actual source.
      if (eff.type === EFFECT_TYPE.COPY && eff.params && eff.params.copyFromExiledCard) {
        eff.sourceId = sourcePermId;
        eff.sourceName = sourcePerm.name;
      }
      // "<target> becomes a copy of this creature" (The Flood of Mars, Permeating Mass): the
      // copy source is the permanent whose ability this is, with the same live link the copy
      // picker sets, so a source that is itself a copy passes on what it is copying.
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
    if (refPT) {
      const ptEff = newEffects.find(e => e.type === EFFECT_TYPE.SET_PT);
      if (ptEff) {
        ptEff.params.ptFromRef = refPT.ptFromRef;
        ptEff.params.refPermId = null;
        pseudoPerm._refPick = refPT.pick;
      }
    }
    if (refBound || pseudoPerm._forPlayerId) {
      // Each target is bounded by the picked object's power as the ability was fired, and one of
      // a "for each opponent" ability's reflexive abilities targets only that opponent's
      // permanents. Both are read off the fire-time snapshot the restriction is passed.
      const pseudoId = pseudoPerm.id, forPlayerId = pseudoPerm._forPlayerId || null;
      const within = (st) => {
        if (forPlayerId && st.controller !== forPlayerId) return false;
        return !refBound || _withinChosenObjectBound(st, pseudoId, refBound.bound);
      };
      const bounded = (fn) => (st, states, ctrl) => (!fn || fn(st, states, ctrl)) && within(st);
      for (const e of newEffects) {
        if (e.scope !== 'targeted' || e.selfTarget) continue;
        e.targetRestriction = bounded(e.targetRestriction);
        if (e._abilityTargetRestriction) e._abilityTargetRestriction = bounded(e._abilityTargetRestriction);
        if (refBound) { e.params.powerBoundFromRef = refBound.bound; e.params.refPermId = null; }
      }
      if (refBound) pseudoPerm._refPick = refBound.pick;
    }
    if (refAb) {
      const abEff = newEffects.find(e => e.type === EFFECT_TYPE.GAIN_ACTIVATED_FROM_OTHERS);
      if (abEff) {
        abEff.params.abilitiesFromRef = true;
        abEff.params.refPermId = null;
        pseudoPerm._refPick = refAb.pick;
        // The static wording parses as the card's own ability; here "this creature" is the
        // ability's source, not the fired-ability row.
        if (abEff.selfTarget) {
          abEff.selfTarget = false;
          abEff.affectsSelf = false;
          abEff.targetId = sourcePermId;
          abEff._autoTargetSource = true;
        }
      }
    }
    _pinAbilityEffectsToSource(newEffects, sourcePermId);
    // "Exchange control of this creature and target creature" (Phyrexian Infiltrator, Avarice
    // Totem): "this creature" is the ability's source (CR 113.7), not the fired-ability row the
    // text was parsed for. (injectTriggeredExchange does the same for a trigger and on restore.)
    for (const e of newEffects) {
      if (e.type === EFFECT_TYPE.CONTROL && e.params && e.params.exchangeControl && e.params.exchangeMode === 'self_and_target') {
        e.params.exchangeSelfId = sourcePermId;
        e.params.exchangeTargetA = sourcePermId;
      }
    }
    // "…becomes a copy of another target creature you control …. If you do, this card and
    // target creature you control each get +2/+0 and gain haste" (Gogo, Mysterious Mime, its
    // "that creature" written out above): the second of the pair is the creature copied. Its
    // effects have no picker of their own and follow the copy picker (_syncCopyFollowers).
    if (_COPY_THEN_PAIR_RE.test(parsedEffectText) &&
        newEffects.some(e => e.type === EFFECT_TYPE.COPY && !e.params.massCopy && !e.params.copiesAbilitySource)) {
      for (const eff of newEffects) {
        if (eff.type === EFFECT_TYPE.COPY || eff.scope !== 'targeted' || eff.selfTarget || eff._sourceHalf || !eff.targetRestriction) continue;
        eff._followsCopyTarget = true;
        eff._autoTargetSource = true;
      }
    }
    // For self-referential triggers ("this creature attacks → it gains X"), force-pin
    // any remaining unset targeted effects to the source — no dropdown needed.
    // Exception: when the effect explicitly excludes the source ("another/other target
    // creature you control" — Ashroot Animist), pinning to the source would target the very
    // thing it excludes. Leave those unpinned so the UI shows a target dropdown (the source
    // is already filtered out via pseudoPerm._excludeAbilitySource).
    if (triggerIsSelf && !triggerHasAnother && !_effectTextHadExplicitTarget) {
      for (const eff of newEffects) {
        // Never the effect that makes something else a copy of the source (Permeating Mass).
        if (eff.params && eff.params.copiesAbilitySource) continue;
        if (eff.scope === 'targeted' && !eff.selfTarget && !eff.targetId) {
          eff.targetId = sourcePermId;
          eff._autoTargetSource = true;
        }
      }
    }
    // If the source is an aura/equipment/fortification that's attached to something, redirect
    // effects that refer to "Enchanted/Equipped/Fortified <perm>" (which _pinAbilityEffectsToSource
    // just auto-pinned to the source itself) to the actual attached permanent.
    // Note: setTarget() stamps targetId on effects, not on the permanent object, so we look
    // it up from existing effects (including the _isEquipTargetEff synthetic tracker for
    // equipment that has no static targeted effects of its own, like Adventuring Gear).
    const _sourceAttachments = sourcePerm.printedSubtypes || [];
    const _isAttachmentSource = _sourceAttachments.includes('Aura') || _sourceAttachments.includes('Equipment') || _sourceAttachments.includes('Fortification');
    if (_isAttachmentSource) {
      const _attachedTargetId = this._attachedOfSource(sourcePermId);
      // "When this Aura enters attached to a creature, each other nontoken creature you control
      // becomes a copy of that creature" (Infinite Reflection): what is copied is what it is on.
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
    }
    this.effects.push(...newEffects);
    // A source the ability attaches ("… becomes an Aura enchantment … Attach it to target
    // creature" — a Licid) that has no targeted effect of its own (Nurturing Licid's ability is
    // an activated one) gets a holder, as an Equipment gets its tracker, so the attachment is
    // kept, shown and saved. Made now, so a restore has it before the Licid's target is set back.
    if (newEffects.some(e => e._attachMarker === 'attach') && !newEffects.some(e => e._attachMarker === 'attachment')) {
      const src = this.getPermById(sourcePermId);
      const holds = this.effects.some(e => e.sourceId === sourcePermId && e.scope === 'targeted' && !e.selfTarget && !e._isCounterEffect);
      if (src && !holds && !(src.printedSubtypes || []).includes('Equipment')) {
        this.effects.push({
          id: sourcePermId + '_attach_holder', layer: '7c', type: EFFECT_TYPE.MODIFY_PT,
          params: { power: 0, toughness: 0 }, scope: 'targeted', selfTarget: false,
          _isAttachHolder: true, targetId: null, sourceId: sourcePermId, sourceName: src.name,
          timestamp: src.timestamp, desc: 'Aura attachment holder',
        });
      }
    }
    this.updateLabels();
    // "This creature phases out", "All permanents you control phase out": done as it resolves.
    if (newEffects.some(e => e._phaseWho)) this._applyFiredPhase(pseudoPerm.id);
    return pseudoPerm;
  },

  /* What an Aura, Equipment or Fortification is attached to, as its fired abilities read it:
     the target of its own targeted effects (the _isEquipTargetEff tracker included, for
     Equipment with no static targeted effect: Adventuring Gear), or null. */
  _attachedOfSource(sourcePermId) {
    return this.effects.find(e =>
      e.sourceId === sourcePermId && e.scope === 'targeted' && e.targetId && e.targetId !== sourcePermId && !e.selfTarget && !e._isCounterEffect
    )?.targetId || null;
  },

  /* A fired ability of an attached source: its effects about "Enchanted / Equipped / Fortified
     <perm>", which _pinAbilityEffectsToSource pinned to the source, go to what it is attached to.
     Also after a re-parse (an X typed in: Pact Weapon), which pins them to the source again. */
  _pinToAttached(effects, sourcePermId, text) {
    // (Only a source attached to something has such a target; _addAbilityPseudo also checks its subtype.)
    const attachedId = this._attachedOfSource(sourcePermId);
    if (!attachedId || !/\b(?:enchanted|equipped|fortified)\s+\w+/i.test(text || '')) return;
    for (const eff of effects) if (eff._autoTargetSource && eff.targetId === sourcePermId) eff.targetId = attachedId;
  },

  addTriggeredAbility(sourcePermId, abilityIdx, effectText, fullText, firedAtStates, savedGuesses) {
    // "For each opponent, tap up to one untapped creature you control. When you do, gain control
    // of target creature that player controls …" (Nihiloor): one ability for each opponent
    // (with no opponent on the board, one that can target nothing). Returns the first.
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
    const pseudo = this._addAbilityPseudo(sourcePermId, abilityIdx, effectText, fullText, 'trigger', firedAtStates, savedGuesses);
    // (Not on a restore, which replays the pseudo-permanent alone: the card is already back.)
    if (pseudo) this._returnGraveyardEnchanted(sourcePermId, effectText);
    return pseudo;
  },

  /* 'tap' for an activated ability whose cost has {T}, 'untap' for {Q}, else null. Only the
     cost before the first colon is read, so a quoted "{T}: …" in the effect is not one. */
  _tapCostOf(fullText) {
    const line = String(fullText || '').split('\n')[0].trim().replace(/^[^{\n.;"——]+[——]\s*/, '');
    const i = line.indexOf(':');
    if (i < 0) return null;
    const cost = line.slice(0, i);
    if (cost.includes('"')) return null;
    if (/\{T\}/i.test(cost)) return 'tap';
    if (/\{Q\}/i.test(cost)) return 'untap';
    return null;
  },
  /* Pay a {T} / {Q} cost on the source and keep what was done on the ability (pseudo._costTap),
     so removing the ability puts the source back. Not while a board is rebuilt: the saved
     board already has the source as it was. */
  _payTapCost(pseudo, src, fullText) {
    if (this._restoringBoard || this._noTapCosts || !src || !_isPermanent(src)) return;
    const dir = this._tapCostOf(fullText);
    if (!dir || (dir === 'tap') === !!src.tapped) return;
    this.toggleTapped(src.id);
    pseudo._costTap = { id: src.id, dir };
  },
  _undoTapCost(pseudo) {
    const made = pseudo && pseudo._costTap;
    if (!made) return;
    pseudo._costTap = null;
    const src = this.getPermById(made.id);
    if (src && (made.dir === 'tap') === !!src.tapped) this.toggleTapped(made.id);
  },

  addActivatedAbility(sourcePermId, abilityIdx, effectText, fullText, firedAtStates, savedGuesses) {
    return this._addAbilityPseudo(sourcePermId, abilityIdx, effectText, fullText, 'activated', firedAtStates, savedGuesses);
  },

  /* ── Shared pseudo-perm decorations ──
     These build the crew / saddle / equip pseudo-perms (and their hand-built
     effects) the same way the live UI does, so board restore can recreate them
     by calling the identical code path. */

  /* Crew (CR 702.122): mark the vehicle Crewed and add an artifact-creature ADD_TYPE. */
  applyCrew(permId, abilityIdx, fullText) {
    const perm = this.getPermById(permId);
    if (!perm) return null;
    if (!perm.traits) perm.traits = [];
    if (!perm.traits.includes('Crewed')) perm.traits.push('Crewed');
    const pseudo = this.addActivatedAbility(permId, abilityIdx, '', fullText);
    if (!pseudo) return null;
    pseudo.name = (perm.label ? `${perm.name} ${perm.label}` : perm.name) + ' (crewed)';
    pseudo._isCrewEffect = true;
    // The ADD_TYPE effect is sourced from the pseudo-perm (not the vehicle) so it survives
    // anything that strips the vehicle's abilities. Manual pseudo-perms are not in allStates,
    // so isSourceViable returns true unconditionally for this effect.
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
    return pseudo;
  },

  /* Saddle (CR 702.166): mark the mount Saddled (no layer effect of its own). */
  applySaddle(permId, abilityIdx, fullText) {
    const perm = this.getPermById(permId);
    if (!perm) return null;
    if (!perm.traits) perm.traits = [];
    if (!perm.traits.includes('Saddled')) perm.traits.push('Saddled');
    const pseudo = this.addActivatedAbility(permId, abilityIdx, '', fullText);
    if (!pseudo) return null;
    pseudo.name = (perm.label ? `${perm.name} ${perm.label}` : perm.name) + ' (saddled)';
    pseudo._isSaddleEffect = true;
    return pseudo;
  },

  /* Equip / Reconfigure / Fortify attachment: point the equipment's own effects at
     the target, maintain the synthetic Equipped-trait tracker, and (build/update) the
     equip pseudo-perm shown in the timeline. Mirrors applyEquipModal(). */
  applyEquipAttachment(permId, abilityIdx, targetId) {
    const perm = this.getPermById(permId);
    if (!perm || !targetId) return null;
    this.setTarget(permId, targetId);
    if (abilityIdx === null || abilityIdx === undefined) return null;
    const synthEff = this._ensureEquipTracker(permId);
    synthEff.targetId = targetId;
    const permDisplayName = perm.label ? perm.name + ' ' + perm.label : perm.name;
    const targetPerm = this.getPermById(targetId);
    const targetDisplayName = targetPerm
      ? (targetPerm.label ? targetPerm.name + ' ' + targetPerm.label : targetPerm.name)
      : targetId;
    let pseudo = this.permanents.find(p => p._isEquipEffect && p._equipSourceId === permId);
    if (pseudo) {
      pseudo.name = permDisplayName + ' (equipping ' + targetDisplayName + ')';
      pseudo._equipTargetId = targetId;
    } else {
      const fState = this.getAllFinalStates().get(permId);
      const activated = this.extractActivatedAbilities(fState ? (fState.abilities || []) : []);
      const abilityEntry = activated.find(ac => ac.index === abilityIdx);
      const fullText = abilityEntry ? abilityEntry.fullText : '';
      pseudo = this.addActivatedAbility(permId, abilityIdx, '', fullText);
      if (pseudo) {
        pseudo.name = permDisplayName + ' (equipping ' + targetDisplayName + ')';
        pseudo._isEquipEffect = true;
        pseudo._equipSourceId = permId;
        pseudo._equipTargetId = targetId;
      }
    }
    return pseudo;
  },

  /* The synthetic tracking effect of an Equipment: drives the 'Equipped' trait on runtime
     Equipment (and on an Equipment with no targeted effect of its own). */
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

  /* Exchange triggered abilities (Exchange of Words text-swap, Gilded Drake-style
     control-swap). parseCardEffects does not always emit these for the pronoun
     phrasings, so the live trigger handler injects them onto the pseudo-perm; this
     shared method lets restore re-inject identically. No-op unless the effect text
     matches an exchange phrasing. */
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
  },

  /* "Becomes a land named X" transform triggers (Princess Yue: when she dies she
     returns as a land named Moon that gains "{T}: Add {C}."). parseCardEffects can
     model none of this — the imperative parts (lose all targeting, take a new
     timestamp) aren't continuous effects, and the rename/type-change/ability-grant
     belong to the trigger's resolution, not a static layered effect. So the trigger
     handler injects them onto the trigger pseudo-perm here, mirroring
     injectTriggeredExchange. No-op unless the effect text matches the phrasing.

     opts.imperative (default true): when false (board restore), only the layered
     effects are re-injected — the source's saved timestamp and cleared targets are
     already encoded in the restored board, so we don't re-run the board mutations. */
  injectTriggeredBecomesLand(pseudo, sourcePermId, effectText, opts) {
    if (!pseudo || !effectText) return;
    // "She's / it's / this card is a land named NAME"
    const landNameMatch = effectText.match(
      /\b(?:she|he|they|it|this card)\s*(?:'s|'re| is| are)?\s+a\s+land\s+named\s+([A-Z][\w'’-]*)/i);
    if (!landNameMatch) return;
    const imperative = !opts || opts.imperative !== false;
    const newName = landNameMatch[1];
    // Optional granted ability inside quotes, e.g. gains "{T}: Add {C}."
    const grantMatch = effectText.match(/\bgains?\s+"([^"]+)"/i);
    const grantedAbility = grantMatch ? grantMatch[1].replace(/\s*\.\s*$/, '') : null;

    pseudo._isBecomesLandTransform = true;

    if (imperative) {
      // Deselect from all targets: the permanent returns as a new object, so any
      // effect that targeted it (auras/equipment/targeted spells) and any target it
      // had chosen itself are cleared.
      for (const e of this.effects) {
        if (e.sourceId === pseudo.id) continue; // leave the freshly-injected effects below
        if (e.targetId === sourcePermId) e.targetId = null;
        if (e.sourceId === sourcePermId && e.targetId) e.targetId = null;
      }
      // Move its timestamp to last (newest).
      const sourcePerm = this.getPermById(sourcePermId);
      if (sourcePerm) {
        const newTs = this.nextTimestamp++;
        this.effects.forEach(e => { if (e.sourceId === sourcePermId) e.timestamp = newTs; });
        sourcePerm.timestamp = newTs;
      }
    }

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

    // Layer 3 — rename.
    if (!this.effects.some(e => e.sourceId === pseudo.id && e.type === EFFECT_TYPE.SET_NAME)) {
      this.effects.push(baseEff({
        id: pseudo.id + '_setname',
        type: EFFECT_TYPE.SET_NAME, layer: '3',
        params: { name: newName },
        desc: `This permanent's name becomes ${newName}.`,
      }));
    }
    // Layer 4 — becomes a land (no longer a creature; supertypes like Legendary kept).
    if (!this.effects.some(e => e.sourceId === pseudo.id && e.type === EFFECT_TYPE.SET_TYPE)) {
      this.effects.push(baseEff({
        id: pseudo.id + '_setland',
        type: EFFECT_TYPE.SET_TYPE, layer: '4',
        params: { types: ['Land'] },
        desc: 'This permanent becomes a land (it\'s no longer a creature).',
      }));
    }
    // Layer 6 — gains the quoted ability.
    if (grantedAbility &&
        !this.effects.some(e => e.sourceId === pseudo.id && e.type === EFFECT_TYPE.ADD_ABILITY)) {
      this.effects.push(baseEff({
        id: pseudo.id + '_addability',
        type: EFFECT_TYPE.ADD_ABILITY, layer: '6',
        params: { ability: grantedAbility },
        desc: `This permanent gains "${grantedAbility}."`,
      }));
    }
    this.updateLabels();
  },

  /* Fire an eminence triggered/activated ability from a commander in the command zone.
     Unlike _addAbilityPseudo, this works from the commander card data directly
     since the commander has no permanent on the battlefield. */
  addCommandZoneAbility(commanderIdx, abilityIdx, effectText, fullText, kind, firedAtStates, savedGuesses) {
    const commander = this.commanders[commanderIdx];
    if (!commander) return null;
    const face = _resolveCardFace(commander.card, 0);
    const sourceId = 'cmdzone_' + commanderIdx;
    const countMap = kind === 'trigger' ? this.triggerCounts : this.activateCounts;
    if (!countMap.has(sourceId)) countMap.set(sourceId, new Map());
    const counts = countMap.get(sourceId);
    counts.set(abilityIdx, (counts.get(abilityIdx) || 0) + 1);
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
    this.permanents.push(pseudoPerm);
    // Convert "it" subject pronouns to "target creature" for individual creature targeting.
    // This is a UI convenience — the ability does NOT actually target, so it bypasses shroud/hexproof.
    let parsedCmdEffectText = effectText;
    let didCmdItConversion = false;
    if (/\bit\b/i.test(parsedCmdEffectText)) {
      const before = parsedCmdEffectText;
      parsedCmdEffectText = parsedCmdEffectText.replace(/\bit\s+(get[s]?|gain[s]?|ha[s]|have|is|becomes?|loses?)\b/gi, 'target creature $1');
      parsedCmdEffectText = parsedCmdEffectText.replace(/\bits\s+(power|toughness)\b/gi, "that creature's $1");
      if (parsedCmdEffectText !== before) didCmdItConversion = true;
    }
    if (didCmdItConversion) pseudoPerm._nonTargetingSelection = true;
    // "target creature" written for a pronoun is a guess (see _addAbilityPseudo).
    pseudoPerm._guessedTargetSubjects = savedGuesses === null ? null
      : [...new Set([...(savedGuesses || []), ...(didCmdItConversion ? ['creature'] : [])])];
    const fakeCard = { name: commander.name, oracle_text: parsedCmdEffectText, type_line: 'Instant', colors, cmc: 0 };
    const newEffects = parseCardEffects({ ...pseudoPerm, printedTypes: ['Instant'] }, fakeCard);
    let cmdAbilityTargetRestriction = null;
    const cmdSlotTargetRestriction = new Map();
    if (firedAtStates) {
      for (const eff of newEffects) {
        if (eff.scope === 'targeted' && !eff.selfTarget && eff.targetRestriction) {
          if (!cmdAbilityTargetRestriction) cmdAbilityTargetRestriction = eff.targetRestriction;
          // (One restriction per target slot, as in _addAbilityPseudo.)
          if (eff._targetSlot !== undefined && !cmdSlotTargetRestriction.has(eff._targetSlot)) cmdSlotTargetRestriction.set(eff._targetSlot, eff.targetRestriction);
        }
      }
    }
    for (const eff of newEffects) {
      eff.isSpellEffect = true;
      eff.sourceId = pseudoPerm.id;
      eff.sourceName = pseudoPerm.name;
      eff.timestamp = ts;
      if (didCmdItConversion) eff._nonTargetingSelection = true;
      if (firedAtStates) eff._firedAtStates = firedAtStates;
      const ownRestriction = eff._targetSlot !== undefined ? (cmdSlotTargetRestriction.get(eff._targetSlot) || null) : cmdAbilityTargetRestriction;
      if (ownRestriction) eff._abilityTargetRestriction = ownRestriction;
    }
    this.effects.push(...newEffects);
    this.updateLabels();
    // "This creature phases out", "All permanents you control phase out": done as it resolves.
    if (newEffects.some(e => e._phaseWho)) this._applyFiredPhase(pseudoPerm.id);
    return pseudoPerm;
  },

  // Commander tracking — routes to active player's commanders
  get commanders() { return this.getActivePlayer().commanders; },
  set commanders(val) { this.getActivePlayer().commanders = val; },

  // Emblem tracking — routes to active player's emblems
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

  /* Mutate mutaterId onto targetId.
     position: 'top' means mutaterId goes above targetId in the stack.
               'under' means mutaterId goes below targetId (but still in the same stack).
     targetId may itself be part of an existing stack — we merge into it.
     mutaterId is removed from any existing stack first. */
  applyMutate(mutaterId, targetId, position) {
    this._invalidate();
    // Remove mutaterId from any existing stack
    this._removeFromStack(mutaterId);

    // Find or create the target's stack
    const targetLoc = this._findInStack(targetId);
    if (targetLoc) {
      const stack = this.mutateStacks[targetLoc.stackIdx];
      if (position === 'top') {
        // Insert mutaterId at the very top of the stack
        stack.unshift(mutaterId);
      } else {
        // Insert mutaterId at the very bottom of the stack
        stack.push(mutaterId);
      }
    } else {
      // targetId not in any stack — create a new stack
      if (position === 'top') {
        this.mutateStacks.push([mutaterId, targetId]);
      } else {
        this.mutateStacks.push([targetId, mutaterId]);
      }
    }

    // Bug fix: redirect external targeted effects (aura/equipment/etc.) pointing to any
    // non-top stack member to instead point to the top card. This keeps Battlefield.effects
    // consistent so the target dropdown always shows a valid selection and the Enchanted/
    // Equipped status is correctly preserved on the top card.
    // TEXT_CHANGE effects are excluded — per CR rules they remain targeting the original
    // permanent (and the evaluation engine applies them to the whole stack via oracleText).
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
        this.effects.forEach(e => {
          if (e.scope === 'targeted' && !e.selfTarget &&
              e.targetId === nonTopId &&
              e.type !== EFFECT_TYPE.TEXT_CHANGE) {
            e.targetId = topId;
          }
        });
      }
    }
  },

  /* Remove permId from whatever stack it's in. Cleans up empty/single-element stacks. */
  _removeFromStack(permId) {
    for (let i = this.mutateStacks.length - 1; i >= 0; i--) {
      const stack = this.mutateStacks[i];
      const pos = stack.indexOf(permId);
      if (pos !== -1) {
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
  applyBestow(bestowPermId, targetPermId) {
    this._invalidate();
    this.bestowTargets.set(bestowPermId, targetPermId);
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

  updateGameState(key, value) {
    this._invalidate();
    if (key in this.gameState) {
      this.gameState[key] = value;
    }
    this.evaluate();
    if (typeof renderAll === 'function') renderAll();
  },

  setCustomCounter(name, value) {
    if (value <= 0 && name in this.gameState.customCounters) {
      delete this.gameState.customCounters[name];
    } else if (value > 0) {
      this.gameState.customCounters[name] = value;
    }
    this.evaluate();
    if (typeof renderAll === 'function') renderAll();
  },

  addPermanent(card, opts = {}) {
    learnTypesFromCard(card);
    // Fix 7/10: If card has X in mana cost or oracle text references X, prompt user —
    // unless ALL X occurrences are covered by auto-computable "where X is …" clauses.
    let processedCard = card;
    // For multi-face cards, get the oracle text from the active face
    const resolvedForCheck = _resolveCardFace(card, opts.faceIndex || 0);
    const manaCost = resolvedForCheck.mana_cost || '';
    const oracleText = resolvedForCheck.oracle_text || '';
    let xValue = null;
    const hasManaX = manaCost.includes('{X}');
    // Check if X in oracle is fully covered by auto-computable "where X is" clauses
    // The X of an activation cost is chosen each time the ability is activated, and is asked
    // when it is fired ("{X}: Until end of turn, creatures you control have base power and
    // toughness X/X …" on Mirror Entity), so a line with {X} in its cost does not count here.
    const cardXText = oracleText.replace(/^[^:\n]*\{X\}[^:\n]*:.*$/gm, '');
    const hasAutoX = typeof _allXAreAutoComputable === 'function' && _allXAreAutoComputable(cardXText);
    const hasX = hasManaX || (/\bX\b/.test(cardXText) && !hasAutoX);
    if (hasX) {
      // During restore (suppressPrompt) use the saved value instead of prompting.
      const xVal = opts.suppressPrompt
        ? (opts.xValue != null ? String(opts.xValue) : 'X')
        : prompt('This card has a variable X value. Enter the value of X (number, or "X" to leave as variable):', '0');
      const xNum = parseInt(xVal);
      if (!isNaN(xNum) && xNum >= 0) {
        xValue = xNum;
        // Replace X in the resolved oracle text for multi-face cards
        const resolvedOracle = resolvedForCheck.oracle_text || '';
        processedCard = { ...card, oracle_text: resolvedOracle.replace(/\bX\b/g, String(xNum)) };
        if (card.card_faces) {
          // Also update card_faces so createPermanent gets the right text
          processedCard.card_faces = card.card_faces.map((f, i) => {
            if (i === (opts.faceIndex || 0)) {
              return { ...f, oracle_text: (f.oracle_text || '').replace(/\bX\b/g, String(xNum)) };
            }
            return f;
          });
        }
      }
    }
    // Token clone detection: if a token has "clone" in its name or subtypes,
    // or if it has "copy" in its oracle text, mark it as needing a clone prompt
    const isToken = opts.isToken || _isTokenCard(card) || false;
    const isCloneToken = isToken && (
      /\bclone\b/i.test(card.name) ||
      /\bcopy\b/i.test(card.oracle_text || '') ||
      (card.type_line || '').toLowerCase().includes('shapeshifter')
    );
    const perm = createPermanent(processedCard, this.nextTimestamp++, opts);
    // CR 306.5b: a planeswalker enters with loyalty counters equal to its printed loyalty
    // ("Equipped creature gets +1/+1 for each counter on it" counts them on Luxior's planeswalker).
    // A restored board keeps its saved counters (restore() writes them over these).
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
      perm.originalOracleText = card.oracle_text || '';
      perm.originalCard = card;
    }
    // Detect "choose a creature type" / "choose a color" patterns
    const resolvedOracleForChoice = (processedCard.oracle_text || resolvedForCheck.oracle_text || '').toLowerCase();
    if (/\bchoose a creature type\b/i.test(resolvedOracleForChoice) ||
        /\bchoose a creature card name and a creature type\b/i.test(resolvedOracleForChoice)) {
      perm.needsChosenCreatureType = true;
      perm.chosenCreatureType = null;
      perm.originalOracleText = perm.originalOracleText || card.oracle_text || '';
      perm.originalCard = perm.originalCard || card;
    }
    // (Alpine Moon: "choose a nonbasic land card name".)
    if (/\bchoose a (?:creature|nonbasic land) card name\b/i.test(resolvedOracleForChoice)) {
      perm.needsChosenCardName = true;
      perm.chosenCardName = null;
      perm.originalOracleText = perm.originalOracleText || card.oracle_text || '';
      perm.originalCard = perm.originalCard || card;
    }
    {
      // Only set needsChosenColor when "choose a color" appears outside an activated ability.
      // Activated abilities handle the color choice at fire time via openColorChoicePopup.
      const _oracleLines = (resolvedOracleForChoice || '').split('\n');
      const _hasStaticChooseColor = _oracleLines.some(line => {
        if (!/\bchoose a color(?!\s+word)\b/i.test(line)) return false;
        const _stripped = line.trim().replace(/^[^{;\n"—]+—\s*/, '');
        return !/^(?:\{[^}]+\})+\s*:/.test(_stripped);
      });
      if (_hasStaticChooseColor) {
        perm.needsChosenColor = true;
        perm.chosenColor = null;
        perm.originalOracleText = perm.originalOracleText || card.oracle_text || '';
        perm.originalCard = perm.originalCard || card;
      }
    }
    if (/\bchoose a basic land type\b(?! at random)/i.test(resolvedOracleForChoice)) {
      perm.needsChosenLandType = true;
      perm.chosenLandType = null;
      perm.originalOracleText = perm.originalOracleText || card.oracle_text || '';
      perm.originalCard = perm.originalCard || card;
    }
    // "As this card enters, choose two abilities from among first strike, vigilance, and
    // lifelink. Humans you control have each of the chosen abilities." (Greymond, Avacyn's Stalwart)
    {
      const fromAmong = resolvedOracleForChoice.match(/\bchoose (two|three) abilities from among ([^.]+)\./i);
      if (fromAmong) {
        perm.needsChosenAbilities = true;
        perm.chosenAbilities = null;
        perm.abilityChoiceCount = fromAmong[1] === 'three' ? 3 : 2;
        perm.abilityChoices = fromAmong[2].split(/,\s*(?:and\s+)?|\s+and\s+/).map(a => a.trim()).filter(Boolean);
        perm.originalOracleText = perm.originalOracleText || card.oracle_text || '';
        perm.originalCard = perm.originalCard || card;
      }
    }
    if (/\bchoose a card type\b/i.test(resolvedOracleForChoice)) {
      perm.needsChosenCardType = true;
      perm.chosenCardType = null;
      perm.originalOracleText = perm.originalOracleText || card.oracle_text || '';
      perm.originalCard = perm.originalCard || card;
    }
    // Mark clone tokens for custom editing
    if (isCloneToken) {
      perm.isCloneToken = true;
    }
    this.permanents.push(perm);
    // For parseCardEffects, use the resolved face data so it gets the right oracle text
    const resolvedForParse = _resolveCardFace(processedCard, opts.faceIndex || 0);
    const newEffects = parseCardEffects(perm, resolvedForParse);
    // For clone tokens, add a COPY effect so the copy modal appears
    if (isCloneToken && !newEffects.some(e => e.type === EFFECT_TYPE.COPY)) {
      newEffects.push({
        id: `${perm.id}_eff_${newEffects.length}`,
        layer: '1', type: EFFECT_TYPE.COPY,
        params: { copySource: null, restriction: null },
        appliesTo: null, scope: 'targeted', selfTarget: true,
        sourceId: perm.id, sourceName: card.name,
        timestamp: perm.timestamp,
        ownerId: perm.owner || 'player_0',
        desc: 'Token clone: select a card to copy.',
      });
    }
    this.effects.push(...newEffects);
    // A Room enters with both doors locked: nothing applies until one is unlocked.
    if (perm.isRoom && perm.roomFaces) this._applyRoomLocks(perm);
    this.updateLabels();
    return perm;
  },

  /* Whether a spell's optional additional cost (kicker, bargain, …) was paid. The parsed
     effects read it live through their conditions, so nothing is re-parsed. slot 2 is the
     second toggle of a spell with two cast conditions (Cankerous Thirst: {B} spent, {G} spent). */
  setAdditionalCostPaid(permId, paid, slot = 1) {
    const perm = this.getPermById(permId);
    const suffix = slot > 1 ? String(slot) : '';
    if (!perm || !perm['additionalCostLabel' + suffix]) return;
    perm['additionalCostPaid' + suffix] = !!paid;
    this._invalidate();
    // (What a phasing marker phases out may hang on it: Galadriel's Dismissal kicked.)
    if (this.effects.some(e => e.sourceId === permId && e._phaseMarker)) this._applyFiredPhase(permId);
  },

  /* Update X value and re-parse effects */
  setXValue(permId, newX) {
    this._invalidate();
    const perm = this.getPermById(permId);
    if (!perm || !perm.hasXValue) return;
    perm.xValue = newX;
    // A fired ability keeps its fire-time snapshot and its pin to the source.
    if (perm.abilitySourceId) {
      if (newX === null) perm.oracleText = perm.originalOracleText;
      this._reparseWithChoices(perm);
      return;
    }
    // null means "X letter" — keep X as-is in oracle text; otherwise substitute the number
    const oracleBase = perm.originalOracleText || '';
    const newOracleText = newX !== null
      ? _stripReminderText(oracleBase.replace(/\bX\b/g, String(newX)))
      : _stripReminderText(oracleBase);
    const processedCard = { ...perm.originalCard, oracle_text: newOracleText };
    perm.oracleText = newOracleText;
    // Re-parse effects from the modified text
    const oldEffects = this.effects.filter(e => e.sourceId === permId);
    this.effects = this.effects.filter(e => e.sourceId !== permId);
    const fakeCard = { ...processedCard, name: perm.name };
    const newPerm = { ...perm, oracleText: newOracleText };
    const newEffects = parseCardEffects(newPerm, fakeCard);
    if (perm.isSpell) for (const eff of newEffects) eff.isSpellEffect = true;
    // Changing X must not drop targets already chosen. Carry them over when the re-parse
    // produced the same effects in the same order (only the numbers differ).
    if (oldEffects.length === newEffects.length && oldEffects.every((o, i) => o.type === newEffects[i].type && o.scope === newEffects[i].scope)) {
      oldEffects.forEach((o, i) => {
        if (o.targetId) newEffects[i].targetId = o.targetId;
        if (o.targetIds && o.targetIds.length) newEffects[i].targetIds = o.targetIds.slice();
      });
    }
    this._carryModalModes(oldEffects, newEffects);
    this.effects.push(...newEffects);
  },

  /* A modal spell re-parsed for a new X or a choice keeps the modes the player picked: the parse
     switches on the first modes again, so picking "Target creature gets -X/-X" on Profane Command
     and then typing X put it back to "Target player loses X life". (A repeatable spell's counts are
     kept on the spell; its effects are switched on by them the same way.) */
  _carryModalModes(priorEffects, newEffects) {
    if (!priorEffects.some(e => e.modalModeIndex !== undefined)) return;
    const active = new Set(priorEffects.filter(e => e.modalModeIndex !== undefined && !e.disabled).map(e => e.modalModeIndex));
    for (const eff of newEffects) {
      if (eff.modalModeIndex !== undefined) eff.disabled = !active.has(eff.modalModeIndex);
    }
  },

  /* Set chosen creature type for a permanent and re-parse effects */
  _setChoice(permId, needsKey, valueKey, value) {
    const perm = this.getPermById(permId);
    if (!perm || !perm[needsKey]) return;
    perm[valueKey] = value || null;
    this._reparseWithChoices(perm);
  },
  setChosenCreatureType(permId, type) { this._setChoice(permId, 'needsChosenCreatureType', 'chosenCreatureType', type); },
  setChosenLandType(permId, type) { this._setChoice(permId, 'needsChosenLandType', 'chosenLandType', type); },
  setChosenColor(permId, color) {
    // "Becomes the color of your choice" (Rainbow Crow, Quickchange): the colour is a
    // parameter of the already-parsed effect. Fill it in place — a re-parse would drop the
    // targets and source pinning of a spell / fired ability.
    const perm = this.getPermById(permId);
    const choiceEffects = perm ? this.effects.filter(e => e.sourceId === permId && e.params && e.params.colorChoice) : [];
    if (choiceEffects.length) {
      this._invalidate();
      perm.chosenColor = color || null;
      const code = { white: 'W', blue: 'U', black: 'B', red: 'R', green: 'G' }[String(color || '').toLowerCase()];
      for (const e of choiceEffects) {
        e.params.colors = code ? [code] : [];
        if (e._colorChoiceDesc) e.desc = code ? e._colorChoiceDesc.replace('. ', ` (${color}). `) : e._colorChoiceDesc;
      }
      return;
    }
    this._setChoice(permId, 'needsChosenColor', 'chosenColor', color);
  },
  /* Show the colour dropdown on a spell / fired ability whose effect has a colour to choose. */
  _flagColorChoice(perm, effects) {
    if (!effects.some(e => e.params && e.params.colorChoice)) return;
    perm.needsChosenColor = true;
    if (perm.chosenColor === undefined) perm.chosenColor = null;
  },
  setChosenCardName(permId, name) { this._setChoice(permId, 'needsChosenCardName', 'chosenCardName', name); },
  setChosenCardType(permId, type) { this._setChoice(permId, 'needsChosenCardType', 'chosenCardType', type); },
  // `abilities`: the chosen keywords joined as they will read, "first strike and vigilance".
  setChosenAbilities(permId, abilities) { this._setChoice(permId, 'needsChosenAbilities', 'chosenAbilities', abilities); },

  /* Re-parse effects after chosen type/color/X change */
  _reparseWithChoices(perm) {
    TypeCatalog.chosenType = perm.chosenCreatureType || null;
    try { return this._reparseChosen(perm); } finally { TypeCatalog.chosenType = null; }
  },

  _reparseChosen(perm) {
    this._invalidate();
    let oracleText = perm.originalOracleText || perm.oracleText || '';
    // Apply X substitution if present
    if (perm.hasXValue && perm.xValue !== null) {
      oracleText = _fixNumberArticle(oracleText.replace(/\bX\b/g, String(perm.xValue)));
    }
    // Apply chosen creature type substitution
    if (perm.chosenCreatureType) {
      const ct = perm.chosenCreatureType;
      const ctPlural = ct.endsWith('s') ? ct : ct + 's';
      // "Creatures you control of the chosen type" → "[Type] creatures you control"
      // Pattern: [things] [you control] of the chosen [creature] type
      oracleText = oracleText.replace(
        /\b(creatures?\b[^.]*?\byou control)\s+of the chosen (?:creature )?type\b/gi,
        `${ct} $1`
      );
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
      // "Lands your opponents control with the chosen name" (Alpine Moon) → "… named N".
      oracleText = oracleText.replace(/\bwith the chosen name\b/gi, `named ${cn}`);
      oracleText = oracleText.replace(/(?:as [^.]*)?choose a nonbasic land card name\.\s*/gi, '');
      oracleText = oracleText.replace(/\bthe (?:last )?chosen name\b/gi, cn);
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
      // "Creatures you control of the chosen color get +1/+1" (Caged Sun) → "Red creatures you
      // control get +1/+1". Left behind its noun ("creatures you control of red") the colour
      // was not read and the effect reached nobody. Only as the subject of its sentence: "Create
      // a 1/1 creature token of the chosen color and type" (Riptide Replicator) is left alone.
      oracleText = oracleText.replace(
        /(^|[.\n]\s*)((?:creatures?|permanents?)\b[^.,\n]*?)\s+of the chosen color\b/gim,
        (_, lead, noun) => `${lead}${cc.charAt(0).toUpperCase()}${cc.slice(1).toLowerCase()} ${noun.charAt(0).toLowerCase()}${noun.slice(1)}`
      );
      // ("the number of permanents of the chosen color your opponents control" — Chameleon
      // Spirit — likewise anywhere in a sentence.)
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
    // Apply chosen abilities substitution
    if (perm.chosenAbilities) {
      oracleText = oracleText.replace(/\beach of the chosen abilities\b/gi, perm.chosenAbilities);
      oracleText = oracleText.replace(/(?:as [^.]*)?choose (?:two|three) abilities from among [^.]*\.\s*/gi, '');
    }
    oracleText = _stripReminderText(oracleText);
    const processedCard = { ...(perm.originalCard || {}), oracle_text: oracleText };
    perm.oracleText = oracleText;
    // Re-parse effects
    const priorEffects = this.effects.filter(e => e.sourceId === perm.id);
    this.effects = this.effects.filter(e => e.sourceId !== perm.id);
    const fakeCard = { ...processedCard, name: perm.name };
    const newPerm = { ...perm, oracleText };
    const newEffects = parseCardEffects(newPerm, fakeCard);
    // A fired ability keeps what _addAbilityPseudo gave its effects: the fire-time snapshot,
    // the pin to its source, and any target already picked.
    if (perm.abilitySourceId) {
      const pickedTarget = priorEffects.find(e => e.scope === 'targeted' && e.targetId && !e._autoTargetSource);
      for (const eff of newEffects) {
        eff.isSpellEffect = true;
        if (perm._firedAtStates) eff._firedAtStates = perm._firedAtStates;
        if (pickedTarget && eff.scope === 'targeted' && !eff.selfTarget && !eff.targetId) eff.targetId = pickedTarget.targetId;
      }
      _pinAbilityEffectsToSource(newEffects, perm.abilitySourceId);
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
    // Inject SET_NAME / SET_TYPE effects for equipment that sets name and creature type
    // (e.g. Psychic Paper: "its name and creature type are [chosen name] and [chosen type]")
    if (perm.chosenCardName && /\bname\b.*\bare\b/i.test(perm.originalOracleText || '')) {
      newEffects.push({
        id: `${perm.id}_eff_setname`,
        layer: '3', type: EFFECT_TYPE.SET_NAME,
        params: { name: perm.chosenCardName },
        appliesTo: null, scope: 'targeted',
        sourceId: perm.id, sourceName: perm.name, timestamp: perm.timestamp,
        ownerId: perm.owner || 'player_0',
        desc: `Name becomes "${perm.chosenCardName}".`,
      });
    }
    if (perm.chosenCreatureType && perm.chosenCardName && /\bcreature type\b.*\bare\b/i.test(perm.originalOracleText || '')) {
      newEffects.push({
        id: `${perm.id}_eff_settype`,
        layer: '4', type: EFFECT_TYPE.SET_TYPE,
        params: { subtypes: [perm.chosenCreatureType], replaceSubtypeCategory: 'creature', keepTypes: true },
        appliesTo: null, scope: 'targeted',
        sourceId: perm.id, sourceName: perm.name, timestamp: perm.timestamp,
        ownerId: perm.owner || 'player_0',
        desc: `Creature type becomes ${perm.chosenCreatureType}.`,
      });
    }
    this._carryModalModes(priorEffects, newEffects);
    this.effects.push(...newEffects);
  },

  removePermanent(id) {
    // If removing a crew/saddle effect pseudo-perm, strip the trait from the source.
    const removingPerm = this.getPermById(id);
    // A fired "attach … to target …" puts back what it moved (_applyFiredAttach).
    if (removingPerm && removingPerm._attach) this._undoFiredAttach(removingPerm);
    // And an activated ability's {T} / {Q} cost untaps (taps) its source again (_payTapCost).
    if (removingPerm && removingPerm._costTap) this._undoTapCost(removingPerm);
    // So does a fired "turn target … face down / up" (_applyFiredFace).
    if (removingPerm && removingPerm._face) { const recs = removingPerm._face; removingPerm._face = null; recs.forEach(r => this._undoFaceRecord(r)); }
    // And a fired "target … phases out" phases its targets back in (_applyFiredPhase); Auras and
    // Equipment that phased out with a removed permanent phase in (CR 702.26h).
    for (const p of [...this.permanents]) {
      if (p.phasedOut && p.id !== id && (p.phasedOutBy === id || p.phasedOutWith === id)) this.setPhasedOut(p.id, false);
    }
    if (removingPerm?._isCrewEffect && removingPerm.abilitySourceId) {
      const src = this.getPermById(removingPerm.abilitySourceId);
      if (src?.traits) src.traits = src.traits.filter(t => t !== 'Crewed');
    }
    if (removingPerm?._isSaddleEffect && removingPerm.abilitySourceId) {
      const src = this.getPermById(removingPerm.abilitySourceId);
      if (src?.traits) src.traits = src.traits.filter(t => t !== 'Saddled');
    }
    // Cascade: if removing Exchange of Words (or any source that spawned exchange
    // pseudo-permanents), remove those pseudo-perms and their effects too.
    const linkedPseudoIds = this.permanents
      .filter(p => p._exchangeSourcePermId === id)
      .map(p => p.id);
    for (const pid of linkedPseudoIds) {
      this.permanents = this.permanents.filter(p => p.id !== pid);
      this.effects = this.effects.filter(e => e.sourceId !== pid);
    }
    this.permanents = this.permanents.filter(p => p.id !== id);
    this.effects = this.effects.filter(e => e.sourceId !== id);
    // Clear targetId on effects from other permanents that were targeting the removed one
    // (e.g. a reconfigure card attached to a creature that leaves the battlefield)
    for (const e of this.effects) {
      if (e.targetId === id) e.targetId = null;
    }
    this._removeFromStack(id);
    // Clean up bestow: remove if this was a bestow creature or a bestow target
    this.bestowTargets.delete(id);
    for (const [bestowId, targetId] of this.bestowTargets) {
      if (targetId === id) this.bestowTargets.delete(bestowId);
    }
    if (this.inspectedId === id) this.inspectedId = null;
    // Unlink commander if this permanent was the linked instance (any player's)
    for (const pl of this.players || []) {
      for (const cmd of pl.commanders || []) if (cmd.linkedPermId === id) cmd.linkedPermId = null;
    }
    // Clear exile tags pointing at the removed permanent
    if (this.exile) {
      for (const entry of this.exile) {
        if (entry.exiledWithId === id) entry.exiledWithId = null;
      }
    }
    this.updateLabels();
    // (Its blockers block nothing once the last attacker on their controller is gone.)
    if (removingPerm && (removingPerm.traits || []).includes('Attacking')) this.syncCombat();
  },

  toggleTapped(id) {
    this._invalidate();
    const perm = this.getPermById(id);
    if (perm) {
      perm.tapped = !perm.tapped;
      // Add/remove 'Tapped' trait
      if (!perm.traits) perm.traits = [];
      if (perm.tapped) {
        if (!perm.traits.includes('Tapped')) perm.traits.push('Tapped');
      } else {
        perm.traits = perm.traits.filter(t => t !== 'Tapped');
      }
    }
  },

  /* Toggle the 'Attacking' trait on a creature. Mutually exclusive with 'Blocking'. Only a
     creature of the player whose turn it is may attack (_mayAttackState); returns false when
     the mark is refused. */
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

  /* Whose turn it is (one player at most; null for nobody's): the gameState flag "Your Turn".
     Combat that no longer holds is dropped (syncCombat). */
  setTurnPlayer(playerId) {
    for (const pl of this.players) if (pl.gameState) pl.gameState.isYourTurn = !!playerId && pl.id === playerId;
    this._invalidate();
    this.syncCombat();
  },

  /* Drop combat marks the rules no longer allow (Conor, 2026-12-05): an attacker that is not a
     creature of the player whose turn it is, then a blocker that is not a creature, is its
     controller's own turn's, or whose controller nothing attacks. Run after anything that
     changes who attacks or whose turn it is. Returns true when something was dropped. */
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
    // A blocker blocks one attacker on its controller (setBlockedAttacker); when that one is
    // gone, the first other one.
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

  /* Toggle the 'Blocking' trait on a creature. Mutually exclusive with 'Attacking'. Only a
     creature whose controller is being attacked, on another player's turn, may block
     (_mayBlockState); returns false when the mark is refused. */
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

  /* Turn a card face down as a 2/2 creature.
     mode: 'morph' | 'cloak' | 'manifest'
     - morph: face down 2/2 creature with no abilities
     - cloak: face down 2/2 creature with Ward 2
     - manifest: face down 2/2 creature with no abilities */
  /* (mode 'plain': turned face down by a spell or ability, CR 701.34; `as` the characteristics
     it says the permanent has face down, { power, toughness, types, subtypes }, CR 708.2a.
     opts.timestamp: turned back up by undoing what turned it down, it keeps the one it had.) */
  setFaceDown(id, mode, as, opts) {
    const perm = this.getPermById(id);
    if (!perm) return;
    if (perm.isFaceDown) {
      // Turn face up: restore original card data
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
      // Turning face up gives a new timestamp (CR 613.7d)
      perm.timestamp = opts && opts.timestamp != null ? opts.timestamp : this.nextTimestamp++;
      // Re-parse effects with the new timestamp
      this.effects = this.effects.filter(e => e.sourceId !== id);
      const card = perm.scryfallData || { name: perm.name, oracle_text: perm.oracleText, type_line: '', colors: perm.printedColors };
      const newEffects = parseCardEffects(perm, card);
      this.effects.push(...newEffects);
      // Its counters stay on it (they were removed with its other effects).
      this._syncCounterEffects(id);
    } else {
      // Save original state
      perm._originalTypes = [...perm.printedTypes];
      perm._originalSupertypes = [...(perm.printedSupertypes || [])];
      perm._originalSubtypes = [...(perm.printedSubtypes || [])];
      perm._originalPower = perm.printedPower;
      perm._originalToughness = perm.printedToughness;
      perm._originalAbilities = [...(perm.printedAbilities || [])];
      perm._originalColors = [...(perm.printedColors || [])];
      perm._originalOracleText = perm.oracleText;
      // Set face down state: 2/2 colorless creature with no name visible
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
      if (mode === 'cloak') {
        perm.printedAbilities = ['Ward {2}'];
        perm.oracleText = 'Ward {2}';
      } else {
        perm.printedAbilities = [];
        perm.oracleText = '';
      }
      // Remove existing effects and re-parse (minimal for face-down)
      this.effects = this.effects.filter(e => e.sourceId !== id);
      const fakeCard = { name: perm.name, oracle_text: perm.oracleText, type_line: 'Creature', colors: [], cmc: 0 };
      const newEffects = parseCardEffects(perm, fakeCard);
      this.effects.push(...newEffects);
      // (A face-down permanent keeps its counters: Grizzly Bears with a +1/+1 counter, turned
      // face down, is a 3/3. They were removed with its other effects and lost.)
      this._syncCounterEffects(id);
    }
    this._invalidate();
    this.evaluate();
  },

  reorderTimestamps(orderedIds) {
    for (let i = 0; i < orderedIds.length; i++) {
      const perm = this.getPermById(orderedIds[i]);
      if (perm) {
        const newTs = i + 1;
        this.effects.forEach(e => {
          if (e.sourceId === perm.id) e.timestamp = newTs;
        });
        perm.timestamp = newTs;
      }
    }
    this.updateLabels();
  },

  /* Assign unique letter labels (A, B, …, Z, AA, AB, …) to permanents that share a name.
     Permanents with a unique name get label = null.
     Called after any add/remove/reorder operation — AFTER parsing, so labels never
     influence the parser. Labels are display-only identifiers. */
  updateLabels() {
    this._invalidate();
    // Group by controller + name so different players' same-named permanents
    // don't get labeled unnecessarily
    const nameGroups = new Map();
    for (const p of this.permanents) {
      const key = (p.controller || p.owner || 'player_0') + '::' + _permEffectiveBaseName(p);
      if (!nameGroups.has(key)) nameGroups.set(key, []);
      nameGroups.get(key).push(p);
    }
    for (const [, group] of nameGroups) {
      if (group.length <= 1) {
        group[0].label = null;
      } else {
        const sorted = [...group].sort((a, b) => a.timestamp - b.timestamp);
        for (let i = 0; i < sorted.length; i++) {
          sorted[i].label = _permLabelString(i);
        }
      }
    }
  },

  setTarget(effectSourceId, targetPermId) {
    this._invalidate();
    // Validate attachment restriction before setting target
    if (targetPermId) {
      const auraR = this.effects.find(e => e.sourceId === effectSourceId && e.auraRestriction)?.auraRestriction
        || this.getPermById(effectSourceId)?._auraRestriction;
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
            if (typeof _showSBAToast === 'function') {
              _showSBAToast('This Equipment is currently a creature and cannot equip another creature. (Rule 704.5p: If a creature is attached to an object or player, it becomes unattached and remains on the battlefield.)');
            }
            return; // block equip
          }
        }
      }

      // For dual Aura+Equipment: accept the target if it satisfies either restriction.
      // For pure Aura or pure Equipment: normal single check.
      const finalStates = this.getAllFinalStates();
      const target = this.getPermById(targetPermId);
      if (target) {
        const fs = finalStates.get(targetPermId);
        const tState = fs
          ? { types: fs.types || [], supertypes: fs.supertypes || [], subtypes: fs.subtypes || [], colors: fs.colors || [], isAllCreatureTypes: fs.isAllCreatureTypes }
          : { types: target.printedTypes || [], supertypes: target.printedSupertypes || [], subtypes: target.printedSubtypes || [] };
        const validAsAura = !auraR || auraR(tState);
        const validAsEquip = !isEquipment || tState.types.includes('Creature') || _equipMayBeOnNonCreature(this.getPermById(effectSourceId), tState.types);
        if (auraR && isEquipment) {
          // Dual: accept if valid for either attachment type
          if (!validAsAura && !validAsEquip) return;
        } else {
          if (!validAsAura || !validAsEquip) return;
        }
      }
    }
    // (An Aura on a graveyard card is moved off it: Animate Dead — setGraveyardEnchant.)
    { const sp = this.getPermById(effectSourceId); if (sp && sp._graveyardEnchant) sp._graveyardEnchant = null; }
    const newTs = this.nextTimestamp++;
    const hasModalTargets = this.effects.some(e => e.sourceId === effectSourceId && e.modalModeIndex !== undefined);
    // "This creature and another target creature each get +1/+0" (Deadly Dancer): the half pinned
    // to the ability's source (_sourceHalf) stays there; only the other half follows the choice.
    this.effects.forEach(e => {
      if (e.sourceId === effectSourceId && e.scope === 'targeted') {
        if (hasModalTargets && e.modalModeIndex !== undefined && e.disabled) return;
        if (e._targetSlot !== undefined) return; // slotted effects use setSlottedTarget
        if (e._sourceHalf && e._autoTargetSource) return;
        if (e._followsCopyTarget) return;
        e.targetId = targetPermId;
        e.timestamp = newTs;
      }
    });
    // "All Equipment that were attached to it" (Murderous Spoils): note what is attached to the
    // target now; the target itself is about to leave.
    if (targetPermId) {
      for (const e of this.effects) {
        if (e.sourceId === effectSourceId && e.params && e.params.attachedToTarget) e.params.attachedIds = this._attachedTo(targetPermId);
      }
    }
    // The validation above called getAllFinalStates() which re-cached state with the old
    // targetId. Re-invalidate now so callers get a fresh evaluation after the mutation.
    this._invalidate();
    if (this.effects.some(e => e.sourceId === effectSourceId && e._attachMarker)) this._applyFiredAttach(effectSourceId);
    if (this.effects.some(e => e.sourceId === effectSourceId && e._faceMarker)) this._applyFiredFace(effectSourceId);
    if (this.effects.some(e => e.sourceId === effectSourceId && e._phaseMarker)) this._applyFiredPhase(effectSourceId);
  },

  /* What an Aura or Equipment is attached to: the target of its own targeted effects. */
  _attachedTargetOf(permId) {
    const own = this.effects.filter(e => e.sourceId === permId && e.scope === 'targeted' && !e.selfTarget && !e._isCounterEffect);
    const e = own.find(x => x.targetId && !x._isEquipTargetEff) || own.find(x => x.targetId);
    return e ? e.targetId : null;
  },

  /* Attach an Aura or Equipment to a permanent (or, with null, unattach it), as its own attach
     picker or the Equip pop-up does; setTarget turns away a target it cannot be attached to. */
  _attachPermTo(permId, targetId) {
    // (An Equipment with no targeted effect of its own is attached through its tracker.)
    const perm = this.getPermById(permId);
    if (targetId && perm && (perm.printedSubtypes || []).includes('Equipment') &&
        !this.effects.some(e => e.sourceId === permId && e.scope === 'targeted' && !e.selfTarget && !e._isCounterEffect)) {
      this._ensureEquipTracker(permId);
    }
    this.setTarget(permId, targetId || null);
  },

  /* A fired "attach … to target …" (the _attachMarker effects of cards-parser.js): once its
     targets are picked the Aura or Equipment (the ability's source, or the first target) is
     attached, and what it was attached to before is kept on the ability. A new pick first undoes
     the attachment it made, if it still stands; so does removing the ability (removePermanent). */
  _applyFiredAttach(pseudoId) {
    const pseudo = this.getPermById(pseudoId);
    if (!pseudo || this._restoringTargets) return;
    const marks = this.effects.filter(e => e.sourceId === pseudoId && e._attachMarker);
    if (!marks.length) return;
    const whatEff = marks.find(e => e._attachMarker === 'attachment');
    const toEff = marks.find(e => e._attachMarker === 'attach');
    const what = whatEff ? whatEff.targetId : pseudo.abilitySourceId;
    // ("Attach it to this creature" — Ogre Geargrabber: the source is what it is attached to.)
    const to = toEff ? toEff.targetId : whatEff && whatEff._attachToSource ? pseudo.abilitySourceId : null;
    const made = pseudo._attach;
    if (made && (made.what !== what || made.to !== to)) {
      this._undoFiredAttach(pseudo);
    }
    if (what && to && what !== to && !pseudo._attach && this.getPermById(what)) {
      const prev = this._attachedTargetOf(what);
      if (prev === to) return;
      this._attachPermTo(what, to);
      if (this._attachedTargetOf(what) === to) pseudo._attach = { what, to, prev: prev || null };
    }
  },
  _undoFiredAttach(pseudo) {
    const made = pseudo && pseudo._attach;
    if (!made) return;
    pseudo._attach = null;
    if (this.getPermById(made.what) && this._attachedTargetOf(made.what) === made.to) {
      this._attachPermTo(made.what, made.prev && this.getPermById(made.prev) ? made.prev : null);
    }
  },

  /* A fired "turn target … face down / up" (the _faceMarker effects of cards-parser.js): each
     picked target is turned, and what was done is kept on the ability (pseudo._face: one record
     per target, with its timestamp before and, for face up, how it was face down). A target no
     longer picked, or a mode switched off, is turned back if it is still as the ability left it;
     so is every target when the ability is removed (removePermanent). Face down, a creature with
     morph or megamorph is a morph; any other a plain face-down 2/2, or what the text says it is
     (faceDownAs). */
  _applyFiredFace(pseudoId) {
    const pseudo = this.getPermById(pseudoId);
    if (!pseudo || this._restoringTargets) return;
    const marks = this.effects.filter(e => e.sourceId === pseudoId && e._faceMarker && !e.disabled);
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
      if (m._faceMarker === 'down' && !perm.isFaceDown) {
        const ts = perm.timestamp;
        const morph = (perm.printedAbilities || []).some(a => /^(?:morph|megamorph)\b/i.test(String(a)));
        this.setFaceDown(tid, morph ? 'morph' : 'plain', m.faceDownAs || null);
        if (perm.isFaceDown) keep.push({ id: tid, dir: 'down', ts });
      } else if (m._faceMarker === 'up' && perm.isFaceDown) {
        const rec = { id: tid, dir: 'up', ts: perm.timestamp, mode: perm.faceDownMode || 'morph', as: perm.faceDownAs || null };
        this.setFaceDown(tid);
        if (!perm.isFaceDown) keep.push(rec);
      }
    }
    pseudo._face = keep.length ? keep : null;
  },
  _undoFaceRecord(rec) {
    const perm = rec && this.getPermById(rec.id);
    if (!perm) return;
    if (rec.dir === 'down' && perm.isFaceDown) this.setFaceDown(rec.id, null, null, { timestamp: rec.ts });
    else if (rec.dir === 'up' && !perm.isFaceDown) { perm.timestamp = rec.ts; this.setFaceDown(rec.id, rec.mode, rec.as); }
  },

  /* Phasing (CR 702.26). A phased-out permanent is treated as though it doesn't exist
     (_evaluateBoard, _isPermanent); it keeps its counters, tapped state and timestamp, and
     phasing in is not entering the battlefield (CR 702.26d). Auras and Equipment attached to it
     phase out with it, "indirectly" (CR 702.26g: phasedOutWith), and phase in only with it
     (CR 702.26h). `by` is the fired ability that phased it out (_applyFiredPhase): that
     ability's picker keeps listing it. */
  setPhasedOut(id, out, by) {
    const perm = this.getPermById(id);
    if (!perm || perm.isManualEffect || perm.isSpell || perm.isEmblem || perm.isZoneCard) return;
    if (!!perm.phasedOut === !!out) return;
    this._invalidate();
    if (out) {
      const attached = this._attachedTo(id);
      perm.phasedOut = true;
      perm.phasedOutBy = by || null;
      perm.phasedOutWith = null;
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
      for (const a of [...this.permanents]) if (a.phasedOut && a.phasedOutWith === id) this.setPhasedOut(a.id, false);
    }
    this._invalidate();
  },

  /* A fired "target … phases out" (the _phaseMarker effects of cards-parser.js): each picked
     target phases out, marked as this ability's (phasedOutBy). A target no longer picked, or a
     mode switched off, phases back in, as does every target when the ability is removed
     (removePermanent). Restoring a board phases nothing: the flags are saved on the permanents. */
  _applyFiredPhase(pseudoId) {
    const pseudo = this.getPermById(pseudoId);
    if (!pseudo || this._restoringTargets || this._restoringBoard) return;
    const wanted = new Set();
    const markers = this.effects.filter(m => m.sourceId === pseudoId && m._phaseMarker && !m.disabled);
    // A marker behind a condition ("If this spell was kicked, …", "If that permanent is black,
    // exile it instead", "unless you pay {U}{U}") is judged as the engine judges the effect it
    // stands for: its toggle, or the target as the spell resolved.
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
      for (const t of [m.targetId, ...(m.targetIds || [])]) if (t && this.getPermById(t) && holds(m, t)) wanted.add(t);
    }
    // The card itself, what it is attached to, or a group: who that is was worked out as the
    // ability resolved (pseudo._phaseGroup), and again only when what decides it changes (a
    // toggle, the player picked for "target player controls").
    const others = markers.filter(m => m._phaseWho && holds(m, null));
    const sig = JSON.stringify(others.map(m => [m.id, m._targetPlayerId || m._targetOpponentPlayerId || null]));
    if (pseudo._phaseGroup && pseudo._phaseGroup.sig === null) pseudo._phaseGroup.sig = sig;
    if (!pseudo._phaseGroup || pseudo._phaseGroup.sig !== sig) {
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
    for (const id of pseudo._phaseGroup.ids) if (this.getPermById(id)) wanted.add(id);
    for (const p of [...this.permanents]) {
      if (p.phasedOut && p.phasedOutBy === pseudoId && !wanted.has(p.id)) this.setPhasedOut(p.id, false);
    }
    for (const t of wanted) this.setPhasedOut(t, true, pseudoId);
  },

  /* Ids of the permanents attached to this one: Auras, Equipment and bestowed cards whose own
     target it is. */
  _attachedTo(permId) {
    const ids = new Set();
    for (const e of this.effects) {
      if (e.scope !== 'targeted' || e.selfTarget || e.targetId !== permId || e.sourceId === permId) continue;
      const src = this.getPermById(e.sourceId);
      if (src && !src.isSpell && !src.isManualEffect && !src.isTriggeredAbility && !src.isActivatedAbility) ids.add(e.sourceId);
    }
    if (this.bestowTargets) for (const [bestowId, tid] of this.bestowTargets) if (tid === permId) ids.add(bestowId);
    return [...ids];
  },

  /* "For each nonland permanent, choose a player at random" (Scrambleverse): one player rolled
     for each nonland permanent on the board the spell was cast into, kept on the spell and
     written into its effect's description. */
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

  /* Set the object a fired ability takes its numbers or abilities from ("…base power becomes
     equal to that creature's power" — Belligerent Yearling; "gains all activated abilities of
     target creature" — Quicksilver Elemental). The effect itself stays on its own subject. */
  setRefPerm(effectSourceId, refPermId) {
    // Kept on the permanent too, so a re-parse of a static ability (Scheming Fence) keeps it.
    const src = this.getPermById(effectSourceId);
    if (src) src._chosenRefPermId = refPermId || null;
    this.effects.forEach(e => {
      if (e.sourceId === effectSourceId && _takesFromRef(e)) e.params.refPermId = refPermId || null;
    });
    this._invalidate();
  },

  /* Set the chosen opponent for a "target opponent" source (e.g. Curious Colossus).
     The selected player is recorded on the permanent and stamped onto every effect
     tagged with _targetsOpponentPlayer so the engine can restrict application to
     that player's permanents only. */
  setTargetOpponent(effectSourceId, playerId) {
    this._invalidate();
    const perm = this.getPermById(effectSourceId);
    // "Target opponent chooses a creature they control" (Goblin War Cry): what was chosen was the
    // old opponent's. (Only on a change: a restore sets the same opponent again after the pick.)
    if (perm && perm._refPick && perm._refPick.targetOpponentControls &&
        (perm._targetOpponentPlayerId || null) !== (playerId || null)) this.setRefPerm(effectSourceId, null);
    if (perm) perm._targetOpponentPlayerId = playerId || null;
    this.effects.forEach(e => {
      if (e.sourceId === effectSourceId && e._targetsOpponentPlayer) {
        e._targetOpponentPlayerId = playerId || null;
      }
      // "You and target opponent each gain control of all creatures the other controls".
      if (e.sourceId === effectSourceId && e.params && (e.params.mutualSwap || e.params.opponentGetsControl)) {
        e.params.newController = playerId || null;
      }
    });
    if (this.effects.some(e => e.sourceId === effectSourceId && e._phaseMarker)) this._applyFiredPhase(effectSourceId);
  },

  /* Set the chosen player for a "target player" source (any player, including self).
     Used by cards like Bazaar Trader ("target player gains control of target ... you control"). */
  setTargetPlayer(effectSourceId, playerId) {
    this._invalidate();
    const perm = this.getPermById(effectSourceId);
    if (perm) perm._targetPlayerId = playerId || null;
    this.effects.forEach(e => {
      if (e.sourceId === effectSourceId && e._targetPlayerControl) {
        e.params.newController = playerId || null;
      }
      // "[type] target player controls" boosts/grants scope to the chosen player.
      if (e.sourceId === effectSourceId && e._targetPlayerScoped) {
        e._targetPlayerId = playerId || null;
      }
    });
    if (this.effects.some(e => e.sourceId === effectSourceId && e._phaseMarker)) this._applyFiredPhase(effectSourceId);
  },

  /* Set the chosen enchanted player for an "enchant player" aura (e.g. Curse of Conformity).
     Scopes that aura's global effects to only the chosen player's permanents. */
  setEnchantedPlayer(permId, playerId) {
    this._invalidate();
    const perm = this.getPermById(permId);
    if (perm) perm._enchantedPlayerId = playerId || null;
    this.effects.forEach(e => {
      if (e.sourceId === permId && e._enchantedPlayerScoped) {
        e._enchantedPlayerId = playerId || null;
      }
    });
  },

  /* Set targetId for one independently-addressed slot on a multi-sentence spell
     (e.g. Seeds of Strength where each "Target creature" line is its own slot). */
  setSlottedTarget(sourceId, slot, targetPermId) {
    this._invalidate();
    const newTs = this.nextTimestamp++;
    this.effects.forEach(e => {
      if (e.sourceId === sourceId && e.scope === 'targeted' && e._targetSlot === slot) {
        e.targetId = targetPermId || null;
        e.timestamp = newTs;
      }
    });
    this._invalidate();
    if (this.effects.some(e => e.sourceId === sourceId && e._attachMarker)) this._applyFiredAttach(sourceId);
    if (this.effects.some(e => e.sourceId === sourceId && e._faceMarker)) this._applyFiredFace(sourceId);
    if (this.effects.some(e => e.sourceId === sourceId && e._phaseMarker)) this._applyFiredPhase(sourceId);
  },

  /* Set a specific target slot for multi-target effects (e.g. "up to two target creatures") */
  setMultiTarget(effectSourceId, slotIndex, targetPermId) {
    this._invalidate();
    this.effects.forEach(e => {
      if (e.sourceId === effectSourceId && e.scope === 'targeted' && !e.selfTarget && e.targetIds) {
        // Update the specific slot
        while (e.targetIds.length <= slotIndex) e.targetIds.push(null);
        e.targetIds[slotIndex] = targetPermId;
        // Clean trailing nulls
        while (e.targetIds.length > 0 && !e.targetIds[e.targetIds.length - 1]) e.targetIds.pop();
      }
    });
    if (this.effects.some(e => e.sourceId === effectSourceId && e._faceMarker)) this._applyFiredFace(effectSourceId);
    if (this.effects.some(e => e.sourceId === effectSourceId && e._phaseMarker)) this._applyFiredPhase(effectSourceId);
    this.evaluate();
  },

  /* Set targetId for effects from a specific modal mode (modeIndex).
     Used when a modal spell has multiple targeted modes (e.g. Twisted Reflection with Entwine)
     so each mode can target a different permanent independently. */
  /* A mode of up to N targets has a picker per target (slotIndex, 0-based): "Up to X target
     creatures gain fear" beside another mode of Profane Command. Its picks go to targetIds, as an
     "up to N" spell's do. */
  setModalModeTarget(effectSourceId, modeIndex, targetPermId, slotIndex) {
    this._invalidate();
    this.effects.forEach(e => {
      if (e.sourceId === effectSourceId && e.scope === 'targeted' &&
          !e.selfTarget && e.modalModeIndex === modeIndex) {
        if (slotIndex !== undefined && slotIndex !== null) {
          if (!e.targetIds) e.targetIds = [];
          while (e.targetIds.length <= slotIndex) e.targetIds.push(null);
          e.targetIds[slotIndex] = targetPermId || null;
          while (e.targetIds.length > 0 && !e.targetIds[e.targetIds.length - 1]) e.targetIds.pop();
        } else {
          e.targetId = targetPermId || null;
        }
      }
    });
    if (this.effects.some(e => e.sourceId === effectSourceId && e._faceMarker)) this._applyFiredFace(effectSourceId);
    if (this.effects.some(e => e.sourceId === effectSourceId && e._phaseMarker)) this._applyFiredPhase(effectSourceId);
  },

  /* Select a specific modal mode by effect ID. For choose-one cards, this always
     selects the clicked mode and deselects all others. For choose-N/spree, this
     toggles the mode on/off while enforcing the max active count.
     Does NOT call evaluate — caller is responsible. */
  toggleEffect(effectId) {
    this._invalidate();
    const eff = this.effects.find(e => e.id === effectId);
    if (!eff) return;
    const perm = this.getPermById(eff.sourceId);
    const maxActive = perm ? (perm.modalMaxActive ?? Infinity) : Infinity;
    const siblingEffs = this.effects.filter(e => e.sourceId === eff.sourceId && e.modalModeIndex !== undefined);

    if (maxActive === 1) {
      // Radio behavior: always select this mode, deselect all others
      for (const e of siblingEffs) {
        e.disabled = (e.modalModeIndex !== eff.modalModeIndex);
      }
    } else {
      // Toggle behavior
      const wasDisabled = eff.disabled;
      if (wasDisabled) {
        // Enabling — check capacity
        if (maxActive < Infinity) {
          const activeIndices = new Set();
          for (const e of siblingEffs) {
            if (!e.disabled) activeIndices.add(e.modalModeIndex);
          }
          if (activeIndices.size >= maxActive) {
            // At max: disable the oldest active mode to make room
            const oldestActive = [...activeIndices][0];
            for (const e of siblingEffs) {
              if (e.modalModeIndex === oldestActive) e.disabled = true;
            }
          }
        }
        // Enable all effects in this mode
        for (const e of siblingEffs) {
          if (e.modalModeIndex === eff.modalModeIndex) e.disabled = false;
        }
      } else {
        // Disabling this mode
        for (const e of siblingEffs) {
          if (e.modalModeIndex === eff.modalModeIndex) e.disabled = true;
        }
      }
    }
    // (A mode switched off no longer turns its target: _applyFiredFace reads only switched-on modes.)
    if (siblingEffs.some(e => e._faceMarker)) this._applyFiredFace(eff.sourceId);
    if (siblingEffs.some(e => e._phaseMarker)) this._applyFiredPhase(eff.sourceId);
  },

  /* Set modal mode counts for repeatable modal spells.
     counts: object mapping modeIndex → count (e.g. {0: 2, 1: 0, 2: 1}).
     For repeatable modes, effects are disabled/enabled based on count > 0.
     The engine duplicates effects per count. */
  setModalModeCounts(permId, counts) {
    this._invalidate();
    const perm = this.getPermById(permId);
    if (!perm) return;
    perm.modalModeCounts = counts;
    // Enable/disable effects based on count
    const effs = this.effects.filter(e => e.sourceId === permId && e.modalModeIndex !== undefined);
    for (const e of effs) {
      e.disabled = (counts[e.modalModeIndex] ?? 0) === 0;
    }
  },

  /* Set modal mode selections for non-repeatable modal spells.
     activeIndices: Set of active mode indices.
     Disables modes not in the set, enables those in the set. */
  setModalModeSelections(permId, activeIndices) {
    this._invalidate();
    const effs = this.effects.filter(e => e.sourceId === permId && e.modalModeIndex !== undefined);
    // (A Set from the site's pop-up; a list from a recipe.)
    const active = new Set(activeIndices);
    for (const e of effs) {
      e.disabled = !active.has(e.modalModeIndex);
    }
  },

  /* The card a copy of this permanent would be built from: its copiable values (CR 707.2).
     A permanent that is itself a copy is copied as it looks after Layer 1 (the copy plus its
     "except" changes); anything else is its printed card. */
  copiableCardOf(permId) {
    const perm = this.getPermById(permId);
    if (!perm) return null;
    const isCopy = this.effects.some(e => e.type === EFFECT_TYPE.COPY &&
      ((e.params.copySource && (e.sourceId === permId || (e.params.copiesAbilitySource && e.targetId === permId))) ||
       (e.params.massCopy && (e.params.copySource || e.params.copyFromLinkedCard))));
    const layer1State = isCopy ? this.getPostLayer1State(permId) : null;
    if (!layer1State || !(layer1State.copySource || this.effects.some(e => e.sourceId === permId && e.type === EFFECT_TYPE.COPY && e.params.copySource))) {
      // A multi-face card (a double-faced token such as Thopter // Thopter) is copied as the
      // face it shows; the whole card has no type line or power of its own.
      const sd = perm.scryfallData || null;
      return (sd && sd.card_faces && sd.card_faces.length > 1 && !sd._isFaceResolved)
        ? _resolveCardFace(sd, perm.activeFaceIndex || 0) : sd;
    }
    return {
      name: layer1State.name,
      type_line: [...(layer1State.supertypes || []), ...(layer1State.types || [])].join(' ')
        + (layer1State.subtypes && layer1State.subtypes.length
           ? ' \u2014 ' + layer1State.subtypes.join(' ') : ''),
      oracle_text: layer1State.oracleText || '',
      colors: layer1State.colors || [],
      power: layer1State.power != null ? String(layer1State.power) : undefined,
      toughness: layer1State.toughness != null ? String(layer1State.toughness) : undefined,
      cmc: perm.scryfallData?.cmc || 0,
      mana_cost: perm.scryfallData?.mana_cost || '',
    };
  },

  /* Set copy source for a COPY effect */
  setCopySource(effectSourceId, copySourceCard) {
    this._invalidate();
    this.effects.forEach(e => {
      if (e.sourceId === effectSourceId && e.type === EFFECT_TYPE.COPY) {
        e.params.copySource = copySourceCard;
      }
    });
    // Copy source affects the displayed name, so duplicate-name labels may change.
    this.updateLabels();
  },

  /* Set/update text-change replacements and target.
     Also propagates targetId to other targeted effects from same source
     (e.g. Balduvian Shaman's Layer 6 ADD_ABILITY). */
  setTextChangeConfig(effectSourceId, targetId, replacements) {
    this._invalidate();
    // (Of a modal spell, the picked mode's: Spectral Shift's other mode is of another kind of word.)
    const anyOn = this.effects.some(e => e.sourceId === effectSourceId && e.type === EFFECT_TYPE.TEXT_CHANGE && !e.disabled);
    this.effects.forEach(e => {
      if (e.sourceId === effectSourceId && e.type === EFFECT_TYPE.TEXT_CHANGE && !(anyOn && e.disabled)) {
        if (targetId !== undefined) e.targetId = targetId;
        if (replacements !== undefined) e.params.replacements = replacements;
      }
    });
    // Propagate target to all other targeted effects from same source
    if (targetId !== undefined) {
      this.effects.forEach(e => {
        if (e.sourceId === effectSourceId && e.scope === 'targeted' && !e.selfTarget) {
          e.targetId = targetId;
        }
      });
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
    this.effects.forEach(e => {
      if (e.sourceId === effectSourceId && e.type === EFFECT_TYPE.TEXT_CHANGE &&
          e.params.changeType === changeType) {
        Object.assign(e.params, params);
      }
    });
  },
  setExchangeTargets(effectSourceId, targetA, targetB) {
    // Temporarily clear targets/snapshots so getAllFinalStates() evaluates WITHOUT the
    // exchange effect (handles both first-time and re-targeting correctly).
    this._setTextChangeParams(effectSourceId, 'exchange_text', {
      exchangeTargetA: null, exchangeTargetB: null,
      snapshotTextA: undefined, snapshotTextB: undefined,
      snapshotAbilitiesA: undefined, snapshotAbilitiesB: undefined,
    });
    // Take text snapshots: the exchange effect is now inactive, so getAllFinalStates()
    // returns state without the exchange applied — the Layer 3 text "immediately
    // before the exchange would begin applying".
    const finalStates = this.getAllFinalStates();
    const stA = finalStates.get(targetA);
    const stB = finalStates.get(targetB);
    const snapshotTextA = stA ? stA.oracleText : '';
    const snapshotTextB = stB ? stB.oracleText : '';
    this._setTextChangeParams(effectSourceId, 'exchange_text', {
      exchangeTargetA: targetA, exchangeTargetB: targetB,
      snapshotTextA, snapshotTextB,
      snapshotAbilitiesA: snapshotTextA.split('\n').map(l => l.trim()).filter(Boolean),
      snapshotAbilitiesB: snapshotTextB.split('\n').map(l => l.trim()).filter(Boolean),
    });
  },
  setDeadpoolTarget(effectSourceId, targetId) {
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
    const snapshotTextA = stSource ? stSource.oracleText : '';
    const snapshotTextB = stTarget ? stTarget.oracleText : '';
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
    this.effects.forEach(e => {
      if (e.sourceId === effectSourceId && e.type === EFFECT_TYPE.CONTROL && e.params.exchangeControl) {
        e.params.exchangeTargetA = targetA;
        e.params.exchangeTargetB = targetB;
        e.params.snapshotControllerA = ctrlA;
        e.params.snapshotControllerB = ctrlB;
      }
    });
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
    this.evaluate();
  },

  removeFromGraveyard(playerId, index) {
    this._invalidate();
    const player = this.getPlayer(playerId);
    if (!player || !player.graveyard) return;
    player.graveyard.splice(index, 1);
    player.gameState.graveyardCount = player.graveyard.length;
    this.evaluate();
  },

  /* An Aura on a card in a graveyard ("Enchant creature card in a graveyard" — Animate Dead):
     the card it is on, kept as { playerId, card } (that card object in that player's graveyard).
     It is then on no permanent. A null playerId clears it. */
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

  /* "Return enchanted creature card to the battlefield under your control and attach this Aura
     to it" (Animate Dead; "Put … onto the battlefield tapped …" — Dance of the Dead), fired: the
     graveyard card the Aura is on leaves the graveyard as a permanent (owned by that graveyard's
     player, controlled by the Aura's controller when the text says "under your control") and
     the Aura is attached to it. Nothing happens when the Aura is on no graveyard card. */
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

  /* The top card of a player's library, for cards that read it (Conspicuous Snoop, Skill
     Borrower). One card per player; null clears it. */
  /* Linked cards: cards a permanent or a fired ability reads values from although they are in
     no zone the site shows (the card Amplifire revealed, the creatures Dracoplasm had
     sacrificed). The parser says what the slot is for (perm._linkedCardSlot = { label, max });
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

  setLibraryTop(playerId, card) {
    learnTypesFromCard(card);
    this._invalidate();
    const player = this.getPlayer(playerId);
    if (!player) return;
    player.libraryTop = card || null;
    this.evaluate();
  },

  getLibraryTop(playerId) {
    const player = this.getPlayer(playerId);
    return (player && player.libraryTop) || null;
  },

  getGraveyardTop(playerId) {
    const player = this.getPlayer(playerId);
    if (!player || !player.graveyard || player.graveyard.length === 0) return null;
    return player.graveyard[player.graveyard.length - 1];
  },

  getGraveyardCount(playerId) {
    const player = this.getPlayer(playerId);
    if (!player || !player.graveyard) return 0;
    return player.graveyard.length;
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
    // CR 122.3: +1/+1 and -1/-1 annihilate
    if (counterType === '+1/+1' || counterType === '-1/-1') {
      const opposite = counterType === '+1/+1' ? '-1/-1' : '+1/+1';
      const a = entry.counters[counterType] || 0;
      const b = entry.counters[opposite] || 0;
      if (a > 0 && b > 0) {
        const cancel = Math.min(a, b);
        entry.counters[counterType] -= cancel;
        entry.counters[opposite] -= cancel;
        if (entry.counters[counterType] === 0) delete entry.counters[counterType];
        if (entry.counters[opposite] === 0) delete entry.counters[opposite];
      }
    }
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

  /* Stickers (CR 123). A sticker is a marker on the card, not an effect kept here: its effects
     are built as the board is evaluated (stickerEffectsFor, engine-stickers.js).
     `sticker` is { kind: 'name' | 'ability' | 'pt' | 'art', text, afterWords (name: how many of
     the name's words come before it, 123.6b), power, toughness (pt), sheet }.
     Each gets a new timestamp as it is put on (613.7k). Ticket costs are not modelled (Conor,
     2026-11-26: only the stickers being placed matter). */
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

  /* What a sticker is put on: a permanent (its id), or a card in a graveyard or in exile (CR
     123.5: stickers stay on a card in a public zone), named { zone: 'graveyard', playerId, index }
     or { zone: 'exile', id }. A zone card's stickers are kept on its card object, so the saved
     graveyards and exile carry them; a card object two entries share (one search result added
     twice) is copied first when `own` is set, so the sticker is on that card alone. Returns
     { obj, owner, zone } or null. */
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

  /* Counter management */
  addCounter(permId, counterType, count = 1) {
    this._invalidate();
    const perm = this.getPermById(permId);
    if (!perm) return;
    if (!perm.counters) perm.counters = {};
    if (!perm.counterTimestamps) perm.counterTimestamps = {};
    perm.counters[counterType] = (perm.counters[counterType] || 0) + count;
    perm.counterTimestamps[counterType] = this.nextTimestamp++;
    // CR 122.3: +1/+1 and -1/-1 counters annihilate each other
    if (counterType === '+1/+1' || counterType === '-1/-1') {
      const opposite = counterType === '+1/+1' ? '-1/-1' : '+1/+1';
      const a = perm.counters[counterType] || 0;
      const b = perm.counters[opposite] || 0;
      if (a > 0 && b > 0) {
        const cancel = Math.min(a, b);
        perm.counters[counterType] -= cancel;
        perm.counters[opposite] -= cancel;
        if (perm.counters[counterType] === 0) {
          delete perm.counters[counterType];
          if (perm.counterTimestamps) delete perm.counterTimestamps[counterType];
        }
        if (perm.counters[opposite] === 0) {
          delete perm.counters[opposite];
          if (perm.counterTimestamps) delete perm.counterTimestamps[opposite];
        }
      }
    }
    this._syncCounterEffects(permId);
  },

  removeCounter(permId, counterType, count = 1) {
    this._invalidate();
    const perm = this.getPermById(permId);
    if (!perm || !perm.counters) return;
    perm.counters[counterType] = Math.max(0, (perm.counters[counterType] || 0) - count);
    if (perm.counters[counterType] === 0) {
      delete perm.counters[counterType];
      if (perm.counterTimestamps) delete perm.counterTimestamps[counterType];
    }
    this._syncCounterEffects(permId);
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
    const KW_COUNTERS = [
      'flying','first strike','double strike','deathtouch','haste',
      'hexproof','indestructible','lifelink','menace','reach',
      'trample','vigilance','defender','fear','intimidate',
      'shroud','wither','infect','prowess','ward','shield',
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
          sourceId: permId, sourceName: perm.name, timestamp: (perm.counterTimestamps && perm.counterTimestamps[type]) || perm.timestamp,
          ownerId: perm.owner || 'player_0',
          desc: `${count}x ${type} counter${count !== 1 ? 's' : ''}`, _isCounterEffect: true,
        });
      } else if (KW_COUNTERS.includes(type.toLowerCase())) {
        const keyword = type.charAt(0).toUpperCase() + type.slice(1);
        out.push({
          id: `${permId}_counter_${type}`, layer: '6', type: EFFECT_TYPE.KEYWORD_COUNTER,
          params: { keyword },
          appliesTo: null, scope: 'targeted', selfTarget: true,
          sourceId: permId, sourceName: perm.name, timestamp: (perm.counterTimestamps && perm.counterTimestamps[type]) || perm.timestamp,
          ownerId: perm.owner || 'player_0',
          desc: `${keyword} counter`, _isCounterEffect: true,
        });
      }
    }
    return out;
  },

  /* Flip a transformable card to its other face. Re-creates permanent properties from the new face. */
  flipCard(permId) {
    const perm = this.getPermById(permId);
    if (!perm || !perm.isTransformable || !perm.scryfallData?.card_faces) return;
    const newFaceIndex = perm.activeFaceIndex === 0 ? 1 : 0;
    const card = perm.scryfallData;
    const resolvedCard = _resolveCardFace(card, newFaceIndex);
    
    // Update permanent with new face data
    const types = parseTypeLine(resolvedCard.type_line || '');
    let oracleText = resolvedCard.oracle_text || '';
    oracleText = _stripReminderText(oracleText);
    oracleText = _replaceProperNounSelfRef(resolvedCard.name, oracleText, perm.isToken);
    if (card.name !== resolvedCard.name) {
      oracleText = _replaceProperNounSelfRef(card.name, oracleText, perm.isToken);
    }
    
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
    perm.oracleText = oracleText;
    perm.imageUri = resolvedCard.image_uris?.small || resolvedCard.image_uris?.normal || null;
    perm.activeFaceIndex = newFaceIndex;
    perm.oracleCounterTypes = _extractOracleCounterTypes(resolvedCard.oracle_text || '', types.subtypes, types.types);
    perm.isManualEffect = types.types.includes('Instant') || types.types.includes('Sorcery');
    
    // Re-parse effects for the new face
    this.effects = this.effects.filter(e => !(e.sourceId === permId && !e._isCounterEffect));
    const newEffects = parseCardEffects(perm, resolvedCard);
    this.effects.push(...newEffects);
    
    // Re-sync counter effects since types may have changed
    this._syncCounterEffects(permId);
    // The name changed: A/B labels are per name and controller (one Delver turned leaves the
    // other two Delvers A and B, and the Aberration unlabelled). updateLabels invalidates.
    this.updateLabels();
  },

  /* Switch a chooseable-face (split/aftermath) card to a specific face. */
  switchSplitFace(permId, faceIndex) {
    const perm = this.getPermById(permId);
    if (!perm || !perm.isChooseableFace || !perm.scryfallData?.card_faces) return;
    this._invalidate();
    const card = perm.scryfallData;
    const newFaceIndex = faceIndex !== undefined ? faceIndex : ((perm.activeFaceIndex + 1) % card.card_faces.length);
    const resolvedCard = _resolveCardFace(card, newFaceIndex);

    const types = parseTypeLine(resolvedCard.type_line || '');
    let oracleText = resolvedCard.oracle_text || '';
    oracleText = _stripReminderText(oracleText);
    oracleText = _replaceProperNounSelfRef(resolvedCard.name, oracleText, perm.isToken);
    if (card.name !== resolvedCard.name) {
      oracleText = _replaceProperNounSelfRef(card.name, oracleText, perm.isToken);
    }

    perm.name = resolvedCard.name;
    perm.activeFaceIndex = newFaceIndex;
    // Each side of a double-faced token has its own art (split halves share one image).
    if (card.layout === 'double_faced_token') {
      perm.imageUri = resolvedCard.image_uris?.small || resolvedCard.image_uris?.normal || perm.imageUri;
    }
    perm.printedTypes = types.types;
    perm.printedSupertypes = types.supertypes;
    perm.printedSubtypes = types.subtypes;
    perm.printedPower = resolvedCard.power !== undefined ? parseInt(resolvedCard.power) || 0 : null;
    perm.printedToughness = resolvedCard.toughness !== undefined ? parseInt(resolvedCard.toughness) || 0 : null;
    perm.printedAbilities = extractAbilities(oracleText);
    _addIntrinsicLandMana(perm.printedAbilities, types.subtypes);
    perm.printedColors = resolvedCard.colors || [];
    perm.manaCost = resolvedCard.mana_cost || '';
    perm.manaValue = _cmcFromManaCost(resolvedCard.mana_cost) || resolvedCard.cmc || card.cmc || 0;
    perm.isManualEffect = types.types.includes('Instant') || types.types.includes('Sorcery');
    // When switching to a non-spell face, clear the isSpell flag that addSpell() may have set.
    // Without this, an adventure perm switched to its creature face still shows the Spell inspector.
    if (!perm.isManualEffect) perm.isSpell = false;
    perm.oracleText = oracleText;
    perm.oracleCounterTypes = _extractOracleCounterTypes(resolvedCard.oracle_text || '', types.subtypes, types.types);

    this.effects = this.effects.filter(e => !(e.sourceId === permId && !e._isCounterEffect));
    const newEffects = parseCardEffects(perm, resolvedCard);
    this.effects.push(...newEffects);
    this._syncCounterEffects(permId);
    this.updateLabels();
  },

  /* Toggle the locked/unlocked state of one room on a Room permanent. */
  toggleRoomLock(permId, faceIndex) {
    this._invalidate();
    const perm = this.getPermById(permId);
    if (!perm?.isRoom || !perm.roomFaces) return;
    perm.roomLocked[faceIndex] = !perm.roomLocked[faceIndex];
    this._applyRoomLocks(perm);
  },

  /* Rebuild a Room's rules text and effects from its unlocked doors only. A locked door has
     no abilities, so this also runs when a Room is added (both doors locked) or restored. */
  _applyRoomLocks(perm) {
    const permId = perm.id;
    const activeOracle = perm.roomFaces
      .filter((_, i) => !perm.roomLocked[i])
      .map(f => f.oracle_text || '')
      .filter(Boolean)
      .join('\n');

    let oracleText = _stripReminderText(activeOracle);
    const cardName = perm.scryfallData?.name || perm.name;
    oracleText = _replaceProperNounSelfRef(perm.name, oracleText, perm.isToken);
    if (cardName !== perm.name) oracleText = _replaceProperNounSelfRef(cardName, oracleText, perm.isToken);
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
    // isManualEffect perms (Instant/Sorcery faces not added via addSpell) are excluded
    // from allStates in evaluatePermanent — calling it would crash at snapshotState(undefined).
    // renderInspector handles these via its spell-details branch; skip evaluation here.
    if (perm.isManualEffect) return null;
    this._syncGraveyardSources();
    // Return cached trace if available (precomputed during getAllFinalStates).
    if (this._inspectorCacheVersion === this._cacheVersion) {
      const cached = this._inspectorCache.get(this.inspectedId);
      if (cached) return cached;
    }
    // Cache miss — compute and store.
    this._syncCopyFollowers();
    const result = evaluatePermanent(perm, this.permanents, this.effects, this.inspectedId);
    if (this._inspectorCacheVersion !== this._cacheVersion) {
      this._inspectorCache.clear();
      this._inspectorCacheVersion = this._cacheVersion;
    }
    this._inspectorCache.set(this.inspectedId, result);
    // Also populate the finalStates cache from this run (avoids a second pipeline run).
    if (result && result.finalStates && this._cachedFinalStatesVersion !== this._cacheVersion) {
      const realPerms = this.permanents.filter(p => !p.isManualEffect);
      const _fallback = (p) => ({ name: p.name, types: p.printedTypes, supertypes: p.printedSupertypes,
        subtypes: p.printedSubtypes || [], power: p.printedPower, toughness: p.printedToughness,
        colors: p.printedColors || [], abilities: p.printedAbilities || [], oracleText: p.oracleText || '',
        owner: p.owner || 'player_0', controller: p.owner || 'player_0', phasedOut: !!p.phasedOut || undefined });
      const map = new Map();
      for (const p of realPerms) map.set(p.id, result.finalStates.get(p.id) || _fallback(p));
      this._cachedFinalStates = map;
      this._cachedFinalStatesVersion = this._cacheVersion;
    }
    return result;
  },

  /* Effects on "that creature" of a fired "…becomes a copy of another target creature …. If you
     do, this card and that creature each get +2/+0" (Gogo, Mysterious Mime) sit on whatever
     the same ability's copy picker holds, and on nothing until it holds something. */
  /* A static ability of a card in a graveyard ("As long as this card is in your graveyard and you
     control a Mountain, creatures you control have haste" — Anger, Brawn, Wonder, Filth, Valor;
     Riftstone Portal) works from there (CR 113.6b): each such card has a source of its own, like
     an emblem's (no permanent, never a target or counted; isGraveyardSource), controlled by the
     graveyard's owner, made from those lines alone and kept in step with the graveyards. Its
     timestamp is when it was put there (CR 613.7d). Not saved: a restored board rebuilds them. */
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
    if (this._cachedFinalStatesVersion === this._cacheVersion && this._cachedFinalStates !== null) {
      return this._cachedFinalStates;
    }
    this._syncCopyFollowers();
    const realPerms = this.permanents.filter(p => !p.isManualEffect);
    const _fallback = (p) => ({ name: p.name, types: p.printedTypes, supertypes: p.printedSupertypes,
      subtypes: p.printedSubtypes || [], power: p.printedPower, toughness: p.printedToughness,
      colors: p.printedColors || [], abilities: p.printedAbilities || [], oracleText: p.oracleText || '',
      manaValue: p.manaValue || 0, manaCost: p.manaCost || '', timesAttackedThisTurn: p.timesAttackedThisTurn || 0,
      owner: p.owner || 'player_0', controller: p.owner || 'player_0', isToken: !!p.isToken, isFaceDown: !!p.isFaceDown,
      // ("Tap up to one untapped creature you control" — Nihiloor — reads tapped off these.)
      tapped: !!p.tapped, traits: [...(p.traits || [])], counters: { ...(p.counters || {}) },
      phasedOut: !!p.phasedOut || undefined });
    // (Stickers make effects of their own as the board is evaluated: a lone stickered card.)
    const hasTraits = realPerms.some(rp => (rp.traits && rp.traits.length > 0) || (rp.stickers && rp.stickers.length > 0));
    if (realPerms.length === 0) { this._cachedFinalStates = new Map(); this._cachedFinalStatesVersion = this._cacheVersion; return this._cachedFinalStates; }
    if (this.effects.length === 0 && !hasTraits) {
      const map = new Map();
      for (const p of realPerms) map.set(p.id, _fallback(p));
      this._cachedFinalStates = map;
      this._cachedFinalStatesVersion = this._cacheVersion;
      return this._cachedFinalStates;
    }
    // One pipeline run gives every permanent's final state and its inspector trace.
    const traces = evaluateAllPermanents(realPerms, this.effects);
    const r = traces.get(realPerms[0].id);
    if (!r || !r.finalStates) {
      const map = new Map();
      for (const p of realPerms) map.set(p.id, _fallback(p));
      this._cachedFinalStates = map;
      this._cachedFinalStatesVersion = this._cacheVersion;
      return this._cachedFinalStates;
    }
    const map = new Map();
    for (const p of realPerms) map.set(p.id, r.finalStates.get(p.id) || _fallback(p));
    this._cachedFinalStates = map;
    this._cachedFinalStatesVersion = this._cacheVersion;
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

  /* Add a spell as a pseudo-permanent so continuous effects (Firesong, Swirl, etc.)
     can be evaluated against it via the normal layer engine.
     Spells do not produce their own static effects — they are targets only. */
  addSpell(card, opts = {}) {
    learnTypesFromCard(card);
    // Snapshot the board BEFORE adding the spell so the camera popup shows what the
    // spell is being cast into (matches semantics of trigger/activated fire-time snapshots).
    const firedAtSnapshot = this._buildFiredAtSnapshot(opts.firedAtStates);
    const perm = createPermanent(card, this.nextTimestamp++, opts);
    perm.isSpell = true;
    perm.isManualEffect = false; // createPermanent auto-sets this for Instants/Sorceries; clear it so spell perms join evaluation
    if (!perm.controller) perm.controller = opts.controller || this.activePlayerId;
    if (!perm.owner) perm.owner = opts.owner || this.activePlayerId;
    perm._firedAtSnapshot = firedAtSnapshot;
    // The same states under live ids, for conditions read as the spell resolves (a restore
    // keeps the snapshot's cast-time ids, so it translates this copy).
    perm._castStates = firedAtSnapshot.states;
    // The graveyards as the spell resolves (cast), for its graveyard counts and conditions.
    if (/\bgraveyards?\b/i.test(perm.oracleText || '')) perm._firedAtGraveyards = _snapshotGraveyards();
    this.permanents.push(perm);
    // Parse spell effects so the inspector can show a target picker (e.g. Viridescent Wisps, Oracle's Restoration)
    const resolvedForParse = _resolveCardFace(card, opts.faceIndex || 0);
    const newEffects = parseCardEffects(perm, resolvedForParse);
    for (const eff of newEffects) eff.isSpellEffect = true;
    this._flagColorChoice(perm, newEffects);
    this.effects.push(...newEffects);
    if (newEffects.some(e => e.params && e.params.randomController)) this._rollControllers(perm);
    // "Choose a creature type other than Wall. Each creature becomes that type" (Standardize):
    // the type is chosen from the spell's own input and written into the text before re-parsing.
    {
      const choiceText = resolvedForParse.oracle_text || '';
      for (const [re, needsKey, valueKey] of [
        // ("… for each permanent of the chosen type you control" — Pack's Disdain.)
        [/\bchoose a creature type\b[^.]*\.[^\n]*\b(?:that|the chosen) type\b|\bcreature type of your choice\b/i, 'needsChosenCreatureType', 'chosenCreatureType'],
        [/\bchoose a basic land type\b[^.]*\.[^\n]*\bthat type\b|\bbasic land type of your choice\b/i, 'needsChosenLandType', 'chosenLandType'],
        // "Choose a nonbasic land type. Each land you control of that type …" (March from Velis Vel).
        [/\bchoose a nonbasic land type\b[^.]*\.[^\n]*\bthat type\b/i, 'needsChosenLandType', 'chosenLandType'],
        // "Choose a color. X target creatures gain protection from the chosen color" (Prismatic
        // Boon, Brave the Elements): the colour is asked for and written into the text, as on a
        // permanent.
        [/\bchoose a color\b(?!\s+word)[^.]*\.[^\n]*\b(?:the chosen color|that color)\b/i, 'needsChosenColor', 'chosenColor'],
      ]) {
        if (!re.test(choiceText) || perm[needsKey]) continue;
        perm[needsKey] = true;
        perm[valueKey] = null;
        perm.originalOracleText = perm.originalOracleText || choiceText;
        perm.originalCard = perm.originalCard || resolvedForParse;
      }
    }
    // A spell with a variable X ("Target creature gets -X/-X until end of turn") gets the same
    // X value as a permanent does in addPermanent: asked for when cast, adjustable afterwards
    // from the X input, and substituted into the text before parsing.
    const spellOracle = resolvedForParse.oracle_text || '';
    const spellHasX = (resolvedForParse.mana_cost || '').includes('{X}') ||
      (/\bX\b/.test(spellOracle) && !(typeof _allXAreAutoComputable === 'function' && _allXAreAutoComputable(spellOracle)));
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
    // "All permanents you control phase out." (Teferi's Protection): done as it resolves.
    if (this.effects.some(e => e.sourceId === perm.id && e._phaseWho)) this._applyFiredPhase(perm.id);
    return perm;
  },

  /* Compute counts of each type, subtype, and supertype across all permanents.
     Also tracks combo trait counts and devotion.
     Uses final evaluated states when available, otherwise printed values.
     Returns { types: Map, subtypes: Map, supertypes: Map, combos: Map,
               devotion: {W,U,B,R,G}, nonbasicLands: number, basicLands: number } */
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

      for (const t of types) {
        counts.types.set(t, (counts.types.get(t) || 0) + 1);
      }
      for (const st of subtypes) {
        counts.subtypes.set(st, (counts.subtypes.get(st) || 0) + 1);
      }
      for (const sup of supertypes) {
        counts.supertypes.set(sup, (counts.supertypes.get(sup) || 0) + 1);
      }

      // Track basic vs non-basic lands
      if (types.includes('Land')) {
        if (supertypes.includes('Basic')) {
          counts.basicLands++;
        } else {
          counts.nonbasicLands++;
        }
      }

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

      // Track creature type count per permanent
      {
        const ctCount = subtypes.filter(s =>
          typeof TypeCatalog !== 'undefined' && TypeCatalog.creatureTypes.size > 0
            ? TypeCatalog.isCreatureType(s) : true
        ).length;
        counts.creatureTypeCount.set(p.id, ctCount);
      }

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

  // Full characteristics (name, types, subtypes, …) as the card appears at the end of
  // Layer 3 — i.e. after copy + text-changing effects but BEFORE Layer 4 type changes.
  // Used by the text-change modal so the displayed card matches the layer it edits.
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
    const face = card.card_faces ? card.card_faces[0] : card;
    const imageUri = face.image_uris?.normal || card.image_uris?.normal || '';
    const name = card.name || face.name || '';
    const ts = this.nextTimestamp++;
    const emblemId = 'emblem_' + this.activePlayerId + '_' + ts;
    const oracleText = face.oracle_text || card.oracle_text || '';
    const colors = face.colors || card.colors || [];
    const pseudoPerm = {
      id: emblemId,
      name,
      timestamp: ts,
      owner: this.activePlayerId,
      controller: this.activePlayerId,
      printedTypes: ['Emblem'],
      printedSupertypes: [],
      printedSubtypes: [],
      printedPower: null,
      printedToughness: null,
      // (Its abilities, so a triggered or activated one can be fired from the Emblem panel: CR 114.4.)
      printedAbilities: extractAbilities(oracleText),
      printedColors: colors,
      manaValue: 0,
      manaCost: '',
      oracleText,
      imageUri,
      isManualEffect: false,
      isEmblem: true,
      isToken: false,
      counters: {},
      scryfallData: card,
    };
    this.permanents.push(pseudoPerm);
    const fakeCard = {
      name,
      oracle_text: oracleText,
      type_line: card.type_line || 'Emblem',
      colors,
      cmc: 0,
    };
    const newEffects = parseCardEffects(pseudoPerm, fakeCard);
    this.effects.push(...newEffects);
    this.emblems.push({ card, name, imageUri, permId: emblemId });
    this.updateLabels();
    return pseudoPerm;
  },

  removeEmblem(index) {
    this._invalidate();
    const emblem = this.emblems[index];
    if (emblem) {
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

  getCommanderNames() {
    return this.commanders.map(c => c.name);
  },

  /* ─── Board persistence (serialize / restore) ───
     Battlefield.effects carry live appliesTo functions and are NOT JSON-serializable.
     Instead we capture a "recipe" (the Scryfall card + the user's choices/state for each
     permanent) and replay the existing add pipeline on restore. */
  serialize() {
    const isRealPerm = (p) =>
      p.scryfallData && !p.abilitySourceId && !p.isEmblem &&
      !p._exchangeSourcePermId && !p._isCrewEffect && !p._isSaddleEffect;

    // Capture target intents from a given source's effects (shared by real
    // permanents and fired ability pseudo-perms).
    const captureTargets = (srcId) => {
      let primaryTarget = null, multiTarget = null, copySource = null, targetTs = null, copyTargetPermId = null, refPermId = null;
      const slotTargets = {}, modalTargets = {}, modalTargetIds = {}, slotTs = {};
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
        if (e._targetSlot !== undefined) { if (e.targetId) { slotTargets[e._targetSlot] = e.targetId; slotTs[e._targetSlot] = e.timestamp; } }
        else if (e.modalModeIndex !== undefined) { if (e.targetId) modalTargets[e.modalModeIndex] = e.targetId; }
        // (Not the half pinned to the ability's own source — Deadly Dancer: the picked half is the target.)
        // (Nor one that follows the copy picker — Gogo, Mysterious Mime.)
        else if (e.targetId && primaryTarget === null && !(e._sourceHalf && e._autoTargetSource) && !e._followsCopyTarget) { primaryTarget = e.targetId; targetTs = e.timestamp; }
      }
      // targetTs / slotTs preserve the ACTUAL layer-ordering timestamp of targeted
      // effects (auras/equipment), which setTarget/setSlottedTarget bump independently of
      // the perm's own timestamp. Without these, restore would reconstruct the order from
      // array iteration and silently flip last-timestamp-wins effects (CR 613.7).
      return { primaryTarget, multiTarget, slotTargets, modalTargets, modalTargetIds, copySource, targetTs, slotTs, copyTargetPermId, refPermId };
    };

    // Capture per-effect user choices that re-parse alone won't reproduce: exchange
    // text/control targets, swirl color, standard text-change replacements, deadpool
    // target, Volrath graveyard card, and modal-mode enable/disable. Returns null when
    // there's nothing to restore. Target ids are translated through idMap on restore.
    const captureChoices = (srcId) => {
      const c = {};
      for (const e of this.effects) {
        if (e.sourceId !== srcId) continue;
        const p = e.params || {};
        if (e.type === EFFECT_TYPE.TEXT_CHANGE) {
          if (p.changeType === 'exchange_text') {
            if (p.exchangeTargetA && p.exchangeTargetB) c.exchangeText = { a: p.exchangeTargetA, b: p.exchangeTargetB };
            if (p.exchangeTargetId) c.deadpool = p.exchangeTargetId;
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
      if (rolledFor && rolledFor._rolledControllers) c.rolledControllers = { ...rolledFor._rolledControllers };
      const modalEffs = this.effects.filter(e => e.sourceId === srcId && e.modalModeIndex !== undefined);
      // (Also when none is disabled: a mode that is off by default and is the only one with
      // effects — Masterful Replication's copy mode — would come back switched off.)
      if (modalEffs.length) {
        c.modalDisabled = {};
        for (const e of modalEffs) c.modalDisabled[e.modalModeIndex] = !!e.disabled;
      }
      return Object.keys(c).length ? c : null;
    };

    const perms = this.permanents.filter(isRealPerm).map(p => {
      const { primaryTarget, multiTarget, slotTargets, modalTargets, modalTargetIds, copySource, targetTs, slotTs, copyTargetPermId, refPermId } = captureTargets(p.id);
      return {
        id: p.id,
        scryfallData: p.scryfallData,
        isSpell: !!p.isSpell,
        faceIndex: p.activeFaceIndex ?? 0,
        isToken: !!p.isToken,
        owner: p.owner || 'player_0',
        controller: p.controller || p.owner || 'player_0',
        timestamp: p.timestamp,
        tapped: !!p.tapped,
        traits: Array.isArray(p.traits) ? p.traits.slice() : [],
        attackingPlayerId: p.attackingPlayerId || undefined,
        blockingId: p.blockingId || undefined,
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
        // What a spell's "turn target … face down / up" turned (_applyFiredFace).
        face: p._face ? p._face.map(r => Object.assign({}, r)) : null,
        // Who a "this creature / all … phase out" phased out as it resolved (_applyFiredPhase).
        phaseGroup: p._phaseGroup ? { sig: p._phaseGroup.sig, ids: p._phaseGroup.ids.slice() } : undefined,
        roomLocked: p.roomLocked ? p.roomLocked.slice() : null,
        cdaUserValue: p.cdaUserValue ?? null,
        rollResults: p.rollResults ? p.rollResults.slice() : undefined,
        classLevel: p.classLevel ?? null,
        hasXValue: !!p.hasXValue,
        xValue: p.xValue ?? null,
        additionalCostPaid: !!p.additionalCostPaid,
        additionalCostPaid2: !!p.additionalCostPaid2,
        additionalCostPaidMore: [3, 4, 5, 6].filter(n => p['additionalCostPaid' + n]),
        chosenCreatureType: p.chosenCreatureType || null,
        chosenColor: p.chosenColor || null,
        chosenCardName: p.chosenCardName || null,
        // Exile ids are reassigned in order on restore, so the chosen entry is saved by position.
        chosenExileIndex: p._chosenExileId && this.exile.some(e => e.id === p._chosenExileId)
          ? this.exile.findIndex(e => e.id === p._chosenExileId) : null,
        chosenLandType: p.chosenLandType || null,
        chosenCardType: p.chosenCardType || null,
        chosenAbilities: p.chosenAbilities || null,
        linkedCards: (p.linkedCards && p.linkedCards.length) ? p.linkedCards : null,
        // The graveyard card an Aura is on (Animate Dead), by its place in that graveyard.
        graveyardEnchant: (g => g ? { playerId: g.playerId, index: g.index } : null)(this.getGraveyardEnchant(p.id)),
        enteredUnderControlOf: p._enteredUnderControlOf || null,
        returnedPermId: p._returnedPermId || null,
        targetOpponentPlayerId: p._targetOpponentPlayerId || null,
        targetPlayerId: p._targetPlayerId || null,
        enchantedPlayerId: p._enchantedPlayerId || null,
        modalModeCounts: p.modalModeCounts || null,
        primaryTarget, multiTarget, slotTargets, modalTargets, modalTargetIds, copySource, targetTs, slotTs, copyTargetPermId, refPermId,
        choices: captureChoices(p.id),
        // A spell's graveyards as it was cast (_firedAtGraveyards): what its counts read.
        firedAtGraveyards: p.isSpell && p._firedAtGraveyards ? p._firedAtGraveyards : undefined,
        // Camera/board-snapshot popup for a SPELL (instant/sorcery on the stack): the
        // cast-time board picture. Like fired abilities, addSpell rebuilds it from the
        // CURRENT board on restore, so persist it. Spells have no separate _firedAtStates,
        // so .states is captured here too. Restored verbatim (self-contained, cast-time ids).
        firedAtSnapshot: p._firedAtSnapshot ? {
          states: p._firedAtSnapshot.states instanceof Map
            ? [...p._firedAtSnapshot.states.entries()]
            : Object.entries(p._firedAtSnapshot.states || {}),
          perms: p._firedAtSnapshot.perms,
          mutateStacks: p._firedAtSnapshot.mutateStacks,
          bestowTargets: p._firedAtSnapshot.bestowTargets,
          activePlayerId: p._firedAtSnapshot.activePlayerId,
          players: p._firedAtSnapshot.players,
        } : null,
      };
    });

    // Fired abilities are pseudo-perms in the timeline (generic triggered/activated,
    // command-zone, crew, saddle, equip, exchange). They carry their own targets and
    // their timestamp fixes their order relative to everything else, so they must be
    // replayed on restore for a faithful board.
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
        isCommandZone,
        commanderIdx: isCommandZone ? Number(String(p.abilitySourceId).slice('cmdzone_'.length)) : null,
        abilityIndex: p.abilityIndex,
        timestamp: p.timestamp,
        // (With an X of its own, the text is saved with the letter and the value beside it.)
        effectText: (p.hasXValue && p.originalOracleText) || p.oracleText || '',
        xValue: p.hasXValue ? (p.xValue ?? null) : null,
        hasXValue: !!p.hasXValue,
        cdaUserValue: p.cdaUserValue ?? null,
        linkedCards: (p.linkedCards && p.linkedCards.length) ? p.linkedCards : null,
        fullText: p.abilityFullText || '',
        chosenColor: p.chosenColor || null,
        additionalCostPaid: !!p.additionalCostPaid,
        additionalCostPaid2: !!p.additionalCostPaid2,
        additionalCostPaidMore: [3, 4, 5, 6].filter(n => p['additionalCostPaid' + n]),
        // effectText above is already rewritten ("it" → "target Pirate"); which of its "target X"
        // subjects were such guesses cannot be read back from it (see _addAbilityPseudo).
        guessedTargetSubjects: p._guessedTargetSubjects || null,
        owner: p.owner || 'player_0',
        controller: p.controller || p.owner || 'player_0',
        equipTargetId: p._equipTargetId || null,
        // What a fired "attach … to target …" attached, to what, and what it was attached to
        // before (_applyFiredAttach), so removing the ability later puts it back.
        attach: p._attach ? { what: p._attach.what, to: p._attach.to, prev: p._attach.prev || null } : null,
        // What a fired "turn target … face down / up" turned (_applyFiredFace).
        face: p._face ? p._face.map(r => Object.assign({}, r)) : null,
        // Who a "this creature / all … phase out" phased out as it resolved (_applyFiredPhase).
        phaseGroup: p._phaseGroup ? { sig: p._phaseGroup.sig, ids: p._phaseGroup.ids.slice() } : undefined,
        // The source a {T} / {Q} cost tapped or untapped (_payTapCost).
        costTap: p._costTap ? { id: p._costTap.id, dir: p._costTap.dir } : undefined,
        // Player-level targets (chosen opponent / chosen player / enchanted player) live
        // on the pseudo-perm just like on real perms, so capture them too — a triggered
        // ability that targets an opponent would otherwise lose its choice on restore.
        targetOpponentPlayerId: p._targetOpponentPlayerId || null,
        targetPlayerId: p._targetPlayerId || null,
        enchantedPlayerId: p._enchantedPlayerId || null,
        // The opponent one of a "for each opponent" ability's reflexive abilities is for (Nihiloor).
        forPlayerId: p._forPlayerId || null,
        // Fire-time board snapshot (CR 611.2c): a triggered/activated ability's continuous
        // effect locks in WHICH permanents it affects when it resolves. The engine evaluates
        // membership against this frozen snapshot, not live state. It MUST be persisted —
        // replaying the ability on restore recomputes it from the current board, which can
        // differ from fire time if cards were added/removed afterward (e.g. the source's
        // own combat-trick lord left play), silently changing the locked set. Keys are perm
        // ids, translated through idMap on restore; entries for since-removed perms drop out.
        firedAtStates: p._firedAtStates ? [...p._firedAtStates.entries()] : null,
        // The graveyards as it resolved, for its graveyard counts and conditions.
        firedAtGraveyards: p._firedAtGraveyards || undefined,
        // Camera/board-snapshot popup: the rest of the fire-time board picture (perms,
        // mutate stacks, bestow links, players). Recomputed-from-current-board on replay
        // like firedAtStates, so persist it. .states is omitted here — it is the same data
        // as firedAtStates above and is rebuilt from it (verbatim, fire-time ids) on restore.
        firedAtSnapshot: p._firedAtSnapshot ? {
          perms: p._firedAtSnapshot.perms,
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
      // (linkedPermId: the commander's permanent when it was put onto the battlefield from the
      // command zone; translated through idMap on restore.)
      commanders: (pl.commanders || []).map(c => ({ card: c.card, castCount: c.castCount || 0, linkedPermId: c.linkedPermId || null })),
      graveyard: (pl.graveyard || []).slice(),
      libraryTop: pl.libraryTop || null,
      // (id and timestamp: an ability fired from the emblem names it as its source, and its effects
      // keep their place in timestamp order.)
      emblems: (pl.emblems || []).map(em => {
        const ep = em.permId ? this.getPermById(em.permId) : null;
        return { card: em.card, id: em.permId || null, timestamp: ep ? ep.timestamp : null };
      }),
    }));

    const mutateStacks = this.mutateStacks.map(s => s.slice());
    const bestowTargets = [];
    for (const [k, v] of this.bestowTargets) bestowTargets.push([k, v]);

    const exile = (this.exile || []).map(e => ({
      card: e.card, owner: e.owner, exiledWithId: e.exiledWithId || null,
      counters: { ...(e.counters || {}) }, isFaceDown: !!e.isFaceDown,
    }));

    return {
      version: 1,
      perms, firedAbilities, players, exile, mutateStacks, bestowTargets,
      activePlayerId: this.activePlayerId,
      nextPlayerId: this.nextPlayerId,
      explanationMode: this.explanationMode,
      ...(this.silverBorder ? { silverBorder: true } : {}),
      inspectedId: this.inspectedId,
    };
  },

  /* (While a board is restored nothing is phased by its spells and abilities as they are added
     again: what they phased out is saved on the permanents, _applyFiredPhase.) */
  restore(data) {
    this._restoringBoard = true;
    let out;
    try { out = this._restoreBoard(data); } finally { this._restoringBoard = false; }
    // (A board saved before the combat rules, Conor 2026-12-05, may have an attacker on another
    // player's turn or a blocker nothing attacks: dropped as it is opened.)
    this.syncCombat();
    return out;
  },

  _restoreBoard(data) {
    if (!data || data.version !== 1) return false;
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
    this.explanationMode = data.explanationMode || 'teaching';
    this.silverBorder = !!data.silverBorder;

    const savedActive = data.activePlayerId || this.players[0].id;
    const idMap = {};

    // Re-add permanents in timestamp order so labels/ordering match the original board.
    const sortedPerms = (data.perms || []).slice().sort((a, b) => (a.timestamp || 0) - (b.timestamp || 0));
    for (const r of sortedPerms) {
      this.activePlayerId = r.owner;   // createPermanent reads activePlayerId for owner/controller
      let np;
      if (r.isSpell) {
        np = this.addSpell(r.scryfallData, { faceIndex: r.faceIndex, controller: r.owner, owner: r.owner,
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
      // Apply chosen values (each re-parses effects from the original oracle text).
      if (r.chosenCreatureType) this.setChosenCreatureType(np.id, r.chosenCreatureType);
      if (r.chosenColor) this.setChosenColor(np.id, r.chosenColor);
      if (r.chosenCardName) this.setChosenCardName(np.id, r.chosenCardName);
      if (r.chosenLandType) this.setChosenLandType(np.id, r.chosenLandType);
      if (r.chosenCardType) this.setChosenCardType(np.id, r.chosenCardType);
      if (r.chosenAbilities) this.setChosenAbilities(np.id, r.chosenAbilities);
      for (const lc of r.linkedCards || []) this.addLinkedCard(np.id, lc);
      if (r.graveyardEnchant) {
        const gyCard = ((this.getPlayer(r.graveyardEnchant.playerId) || {}).graveyard || [])[r.graveyardEnchant.index];
        if (gyCard) np._graveyardEnchant = { playerId: r.graveyardEnchant.playerId, card: gyCard };
      }
      if (r.additionalCostPaid) this.setAdditionalCostPaid(np.id, true);
      if (r.additionalCostPaid2) this.setAdditionalCostPaid(np.id, true, 2);
      for (const n of (r.additionalCostPaidMore || [])) this.setAdditionalCostPaid(np.id, true, n);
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
      // Counters drive P/T and keyword grants through synthetic effects — rebuild them.
      this._syncCounterEffects(np.id);
      if (r.cdaUserValue != null) np.cdaUserValue = r.cdaUserValue;
      if (Array.isArray(r.rollResults)) np.rollResults = r.rollResults.slice();
      if (r.classLevel != null) np.classLevel = r.classLevel;
      if (r.roomLocked && np.isRoom && np.roomFaces) { np.roomLocked = r.roomLocked.slice(); this._applyRoomLocks(np); }
      if (r.modalModeCounts) this.setModalModeCounts(np.id, r.modalModeCounts);
      if (r.targetOpponentPlayerId) this.setTargetOpponent(np.id, r.targetOpponentPlayerId);
      if (r.targetPlayerId) this.setTargetPlayer(np.id, r.targetPlayerId);
      if (r.enchantedPlayerId) this.setEnchantedPlayer(np.id, r.enchantedPlayerId);
      // Face-down last (re-parses to a 2/2 with no oracle text).
      if (r.isFaceDown && !np.isFaceDown) this.setFaceDown(np.id, r.faceDownMode || 'morph', r.faceDownAs || null);
      // Re-stamp effects to the restored timestamp. Counter effects are excluded: they
      // carry their own per-counter timestamps (from counterTimestamps) so a counter added
      // after a same-sublayer effect (e.g. a power-doubling trigger) keeps its later order.
      for (const e of this.effects) { if (e.sourceId === np.id && !e._isCounterEffect) e.timestamp = r.timestamp; }
    }

    // Which attacker each blocker blocks, once every permanent has its new id.
    for (const r of data.perms || []) {
      const np = r.blockingId && this.getPermById(idMap[r.id]);
      if (np && idMap[r.blockingId]) np.blockingId = idMap[r.blockingId];
    }
    this._invalidate();
    // (A board saved before blocks were picked: each blocker blocks the first attacker on its
    // controller, before the fired abilities below take their snapshot of the board. Nothing is
    // dropped yet: a land an ability below animates is not a creature until then.)
    this.syncCombat({ fillOnly: true });
    // Re-add emblems (addEmblem pushes a pseudo-perm + a player.emblems entry), before the fired
    // abilities: one fired from an emblem has the emblem as its source.
    for (const pl of data.players || []) {
      this.activePlayerId = pl.id;
      for (const em of pl.emblems || []) {
        const ne = this.addEmblem(em.card);
        if (!ne) continue;
        if (em.id) idMap[em.id] = ne.id;
        if (em.timestamp != null) {
          ne.timestamp = em.timestamp;
          for (const e of this.effects) { if (e.sourceId === ne.id) e.timestamp = em.timestamp; }
        }
      }
    }

    // Replay fired abilities in timestamp order. Sources now exist (real perms above, emblems,
    // commanders in the player rebuild), so each pseudo-perm is recreated through the
    // same code path the live UI uses, then slotted back to its saved timestamp.
    // Targets and per-effect choices are re-applied in the final pass below.
    const sortedFired = (data.firedAbilities || []).slice().sort((a, b) => (a.timestamp || 0) - (b.timestamp || 0));
    for (const f of sortedFired) {
      this.activePlayerId = f.owner;   // command-zone fire reads activePlayerId for its commander list + owner
      const states = this.getAllFinalStates();
      const srcId = f.isCommandZone ? f.sourceId : idMap[f.sourceId];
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
          { forPlayerId: f.forPlayerId || null });
        // Re-inject exchange-text / exchange-control effects (no-op for other text).
        if (pseudo) this.injectTriggeredExchange(pseudo, srcId, f.effectText);
        // Re-inject Princess Yue-style becomes-a-land transform effects. The board's
        // saved timestamps/targets already reflect the imperative parts, so skip those.
        if (pseudo) this.injectTriggeredBecomesLand(pseudo, srcId, f.effectText, { imperative: false });
      }
      if (!pseudo) continue;
      idMap[f.id] = pseudo.id;
      pseudo.timestamp = f.timestamp;
      if (f.chosenColor) this.setChosenColor(pseudo.id, f.chosenColor);
      // (The saved text already has its "where X is …" clause cut, so the flag is saved too.)
      if (f.hasXValue && !pseudo.hasXValue) {
        pseudo.hasXValue = true;
        pseudo.xValue = null;
        pseudo.originalOracleText = pseudo.oracleText;
        pseudo.originalCard = { name: pseudo.name, oracle_text: pseudo.oracleText, type_line: 'Instant', colors: [], cmc: 0 };
      }
      if (f.xValue != null && pseudo.hasXValue) this.setXValue(pseudo.id, f.xValue);
      if (f.cdaUserValue != null) pseudo.cdaUserValue = f.cdaUserValue;
      for (const lc of f.linkedCards || []) this.addLinkedCard(pseudo.id, lc);
      if (f.additionalCostPaid) this.setAdditionalCostPaid(pseudo.id, true);
      if (f.additionalCostPaid2) this.setAdditionalCostPaid(pseudo.id, true, 2);
      for (const n of (f.additionalCostPaidMore || [])) this.setAdditionalCostPaid(pseudo.id, true, n);
      // Re-stamp the ability's effects to its saved timestamp so layer ordering matches.
      for (const e of this.effects) { if (e.sourceId === pseudo.id) e.timestamp = f.timestamp; }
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

    // Re-apply effect targets now that all sources/targets (incl. fired abilities) exist.
    const reapplyTargets = (r) => {
      const nsId = idMap[r.id];
      if (!nsId) return;
      // Set the copy source FIRST: a copy of an Aura injects its targeted attachment
      // effect (via _injectKnownCardEffectsForCopy) that the following setTarget() needs
      // to exist before it can stamp the enchant target.
      if (r.copySource) {
        this.setCopySource(nsId, r.copySource);
        // Restore the live copy-of-copy link (CR 707.2) so the engine re-derives copiable
        // values from the source's Layer-1 state instead of the frozen snapshot. Translate
        // the stored source perm id through idMap.
        if (r.copyTargetPermId && idMap[r.copyTargetPermId]) {
          const copyEff = this.effects.find(e => e.sourceId === nsId && e.type === EFFECT_TYPE.COPY);
          if (copyEff) copyEff.params._copyTargetPermId = idMap[r.copyTargetPermId];
        }
        // Not for a fired "<target> becomes a copy of this creature": its source is the
        // ability, which has none of the copied card's effects.
        const isAbilityCopy = this.effects.some(e => e.sourceId === nsId && e.type === EFFECT_TYPE.COPY && (e.params.copiesAbilitySource || e.params.massCopy));
        if (!isAbilityCopy && typeof _injectKnownCardEffectsForCopy === 'function') {
          _injectKnownCardEffectsForCopy(nsId, r.copySource);
        }
      }
      if (r.primaryTarget && idMap[r.primaryTarget]) this.setTarget(nsId, idMap[r.primaryTarget]);
      if (r.returnedPermId && idMap[r.returnedPermId]) { const rp = this.getPermById(nsId); if (rp) rp._returnedPermId = idMap[r.returnedPermId]; }
      if (r.refPermId && idMap[r.refPermId]) this.setRefPerm(nsId, idMap[r.refPermId]);
      if (r.multiTarget) r.multiTarget.forEach((tid, i) => { if (idMap[tid]) this.setMultiTarget(nsId, i, idMap[tid]); });
      for (const [slot, tid] of Object.entries(r.slotTargets || {})) { if (idMap[tid]) this.setSlottedTarget(nsId, Number(slot), idMap[tid]); }
      for (const [mi, tid] of Object.entries(r.modalTargets || {})) { if (idMap[tid]) this.setModalModeTarget(nsId, Number(mi), idMap[tid]); }
      for (const [mi, tids] of Object.entries(r.modalTargetIds || {})) (tids || []).forEach((tid, i) => { if (idMap[tid]) this.setModalModeTarget(nsId, Number(mi), idMap[tid], i); });
      // Player-level targets (these reference player ids, not perm ids — no idMap needed).
      // Idempotent for real perms (already applied during the creation loop above); this
      // is the only place fired-ability pseudo-perms get their opponent/player choice back.
      if (r.targetOpponentPlayerId) this.setTargetOpponent(nsId, r.targetOpponentPlayerId);
      if (r.targetPlayerId) this.setTargetPlayer(nsId, r.targetPlayerId);
      if (r.enchantedPlayerId) this.setEnchantedPlayer(nsId, r.enchantedPlayerId);
    };
    // Re-apply per-effect user choices (exchange / swirl / text-change / deadpool /
    // Volrath / modal selections), translating any perm-id params through idMap.
    const reapplyChoices = (r) => {
      const nsId = idMap[r.id];
      const c = r.choices;
      if (!nsId || !c) return;
      const tr = (id) => id ? (idMap[id] || null) : null;
      if (c.exchangeText) { const a = tr(c.exchangeText.a), b = tr(c.exchangeText.b); if (a && b) this.setExchangeTargets(nsId, a, b); }
      if (c.deadpool) { const t = tr(c.deadpool); if (t) this.setDeadpoolTarget(nsId, t); }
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
        this.setModalModeSelections(nsId, active);
      }
    };
    // (A fired "attach … to target …" gets its targets back without attaching anything: each
    // Aura and Equipment already has the target it was saved with, which may be a later one.)
    this._restoringTargets = true;
    try {
      for (const r of data.perms || []) { reapplyTargets(r); reapplyChoices(r); }
      for (const f of data.firedAbilities || []) { reapplyTargets(f); reapplyChoices(f); }
    } finally { this._restoringTargets = false; }
    for (const f of data.firedAbilities || []) {
      const pseudo = f.attach && idMap[f.id] && this.getPermById(idMap[f.id]);
      const tr = (id) => id ? (idMap[id] || null) : null;
      if (pseudo && tr(f.attach.what) && tr(f.attach.to)) pseudo._attach = { what: tr(f.attach.what), to: tr(f.attach.to), prev: tr(f.attach.prev) };
    }
    for (const f of data.firedAbilities || []) {
      const pseudo = f.costTap && idMap[f.id] && this.getPermById(idMap[f.id]);
      if (pseudo && idMap[f.costTap.id]) pseudo._costTap = { id: idMap[f.costTap.id], dir: f.costTap.dir };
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
      // (Its signature names the markers by effect id, which a restore renumbers: the next
      // _applyFiredPhase adopts the one it reads then, and works nothing out again.)
      pseudo._phaseGroup = { sig: null, ids: f.phaseGroup.ids.map(id => idMap[id]).filter(Boolean) };
    }
    // Phasing last, once every target is wired up (setPhasedOut's flags, ids translated).
    for (const r of data.perms || []) {
      const np = r.phasedOut && idMap[r.id] && this.getPermById(idMap[r.id]);
      if (!np) continue;
      np.phasedOut = true;
      np.phasedOutBy = (r.phasedOutBy && idMap[r.phasedOutBy]) || null;
      np.phasedOutWith = (r.phasedOutWith && idMap[r.phasedOutWith]) || null;
      this._invalidate();
    }

    // setTarget / setSlottedTarget above assigned FRESH timestamps to targeted effects
    // (in array-iteration order), which scrambles last-timestamp-wins layer ordering for
    // auras/equipment. Now that every target is wired up, stamp those effects back to the
    // exact timestamps captured at save time so the rebuilt board's CR 613.7 order is
    // identical. Runs for both real perms and fired-ability pseudo-perms.
    const restoreEffTimestamps = (r) => {
      const nsId = idMap[r.id];
      if (!nsId) return;
      if (r.targetTs != null) {
        this.effects.forEach(e => {
          if (e.sourceId === nsId && e.scope === 'targeted' && !e.selfTarget &&
              e._targetSlot === undefined && e.modalModeIndex === undefined) {
            e.timestamp = r.targetTs;
          }
        });
      }
      for (const [slot, ts] of Object.entries(r.slotTs || {})) {
        this.effects.forEach(e => {
          if (e.sourceId === nsId && e._targetSlot === Number(slot)) e.timestamp = ts;
        });
      }
    };
    for (const r of data.perms || []) restoreEffTimestamps(r);
    for (const f of data.firedAbilities || []) restoreEffTimestamps(f);

    // Restore each fired ability's fire-time snapshot (CR 611.2c locked set). Replaying the
    // ability above recomputed _firedAtStates from the CURRENT board, which is wrong whenever
    // the board changed after the ability fired (cards added/removed). Overwrite it with the
    // saved snapshot, translating perm-id keys through idMap and dropping entries for perms
    // that no longer exist. idMap is fully populated now (all perms + fired abilities exist).
    for (const f of data.firedAbilities || []) {
      const nsId = idMap[f.id];
      if (!nsId || !f.firedAtStates) continue;
      const snap = new Map();
      for (const [oldId, st] of f.firedAtStates) {
        const newId = idMap[oldId];
        // (The ids a state names are translated too: its own, and the attacker it blocks.)
        if (newId) snap.set(newId, Object.assign({}, st, { permId: newId, blockingId: (st && st.blockingId && idMap[st.blockingId]) || null }));
      }
      const pseudo = this.getPermById(nsId);
      if (pseudo) pseudo._firedAtStates = snap;
      this.effects.forEach(e => { if (e.sourceId === nsId && e._firedAtStates) e._firedAtStates = snap; });

      // Camera/board-snapshot popup: restore the verbatim fire-time picture of the whole
      // board. Replaying the ability rebuilt _firedAtSnapshot from the CURRENT board (wrong
      // when cards changed after the fire). Unlike the engine's _firedAtStates above, this is
      // a SELF-CONTAINED historical view whose .perms and .states correlate by fire-time ids,
      // so it is restored UNtranslated (its .states reuses the same saved firedAtStates data).
      if (pseudo && f.firedAtSnapshot) {
        pseudo._firedAtSnapshot = {
          states: new Map(f.firedAtStates),
          perms: f.firedAtSnapshot.perms || [],
          mutateStacks: f.firedAtSnapshot.mutateStacks || [],
          bestowTargets: f.firedAtSnapshot.bestowTargets || {},
          activePlayerId: f.firedAtSnapshot.activePlayerId,
          players: f.firedAtSnapshot.players || [],
        };
      }
    }

    // The graveyards a spell or fired ability saw: replaying it read the graveyards of now.
    for (const r of [...(data.perms || []), ...(data.firedAbilities || [])]) {
      const nsId = r.firedAtGraveyards && idMap[r.id];
      const pseudo = nsId && this.getPermById(nsId);
      if (pseudo) pseudo._firedAtGraveyards = r.firedAtGraveyards;
    }

    // Same for SPELLS (instants/sorceries on the stack): addSpell rebuilt _firedAtSnapshot
    // from the CURRENT board during the perm loop. Restore the verbatim cast-time picture.
    // Spells carry no separate _firedAtStates, so .states comes from the snapshot's own saved
    // entries. Self-contained + cast-time ids; the target picker still falls back to live
    // finalStates for current candidates exactly as it does today after a restore.
    for (const r of data.perms || []) {
      if (!r.firedAtSnapshot) continue;
      const nsId = idMap[r.id];
      const pseudo = nsId && this.getPermById(nsId);
      if (!pseudo) continue;
      pseudo._castStates = new Map((r.firedAtSnapshot.states || []).filter(([oldId]) => idMap[oldId]).map(([oldId, st]) => [idMap[oldId], st]));
      pseudo._firedAtSnapshot = {
        states: new Map(r.firedAtSnapshot.states || []),
        perms: r.firedAtSnapshot.perms || [],
        mutateStacks: r.firedAtSnapshot.mutateStacks || [],
        bestowTargets: r.firedAtSnapshot.bestowTargets || {},
        activePlayerId: r.firedAtSnapshot.activePlayerId,
        players: r.firedAtSnapshot.players || [],
      };
    }

    this.activePlayerId = this.getPlayer(savedActive) ? savedActive : this.players[0].id;
    this.inspectedId = (data.inspectedId && idMap[data.inspectedId]) ? idMap[data.inspectedId] : null;
    // Recompute nextTimestamp above all restored timestamps. Include effect timestamps:
    // a re-targeted aura's effect can carry a higher timestamp than any permanent.
    let maxTs = 0;
    for (const p of this.permanents) if ((p.timestamp || 0) > maxTs) maxTs = p.timestamp;
    for (const e of this.effects) if ((e.timestamp || 0) > maxTs) maxTs = e.timestamp;
    for (const e of this.exile) if ((e.timestamp || 0) > maxTs) maxTs = e.timestamp;
    for (const p of this.permanents) for (const s of (p.stickers || [])) if ((s.timestamp || 0) > maxTs) maxTs = s.timestamp;
    const zoneCards = [...this.players.flatMap(pl => pl.graveyard || []), ...this.exile.map(e => e.card)];
    for (const c of zoneCards) for (const s of ((c && c.stickers) || [])) if ((s.timestamp || 0) > maxTs) maxTs = s.timestamp;
    this.nextTimestamp = maxTs + 1;
    this.updateLabels();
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
    this.nextTimestamp = 1;
    this.inspectedId = null;
    this.mutateStacks = [];
    this._cacheVersion = 0;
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
      gameState: {
        handSize: 7, drawsThisTurn: 0, graveyardCount: 0,
        startingLife: 20, currentLife: 20, isYourTurn: true,
        isMonarch: false, hasInitiative: false, hasCityBlessing: false,
        poisonCounters: 0, experienceCounters: 0,
        customCounters: {},
      },
      commanders: [],
      graveyard: [],
      emblems: [],
    }];
    this.activePlayerId = 'player_0';
    this.nextPlayerId = 1;
  },
};
/* [END: BATTLEFIELD] */
