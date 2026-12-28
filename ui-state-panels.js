/* [KEY: COUNTER-UI] */
const COUNTER_PRESETS = [
  { label: '+1/+1', type: '+1/+1' },
  { label: '-1/-1', type: '-1/-1' },
  { label: 'Flying', type: 'flying' },
  { label: 'First strike', type: 'first strike' },
  { label: 'Double strike', type: 'double strike' },
  { label: 'Deathtouch', type: 'deathtouch' },
  { label: 'Haste', type: 'haste' },
  { label: 'Hexproof', type: 'hexproof' },
  { label: 'Indestructible', type: 'indestructible' },
  { label: 'Lifelink', type: 'lifelink' },
  { label: 'Menace', type: 'menace' },
  { label: 'Reach', type: 'reach' },
  { label: 'Trample', type: 'trample' },
  { label: 'Vigilance', type: 'vigilance' },
  { label: 'Defender', type: 'defender' },
  { label: 'Shield', type: 'shield' },
];

/* The counters on a card, in a pop-up: a permanent (its id) or a card in exile ("ex:<id>", ui-zones.js). */
let _counterKey = null;
let _counterRows = new Set();   // the kinds with a row of their own: they keep it while the pop-up is open, so that no button moves under a finger

/* What the pop-up needs to know of the card: { name, counters, own: the kinds its text names, stop(kind), change(kind, by) }, or null. */
function _counterCard(key) {
  const ref = zoneRef(key);
  if (ref) {
    if (!ref.entry) return null;
    const type = parseTypeLine(ref.card.type_line || '');
    return { name: ref.entry.isFaceDown ? 'Face-down card' : ref.card.name, counters: ref.entry.counters || {}, stop: () => null,
      own: ref.entry.isFaceDown ? [] : _extractOracleCounterTypes(ref.card.oracle_text || '', type.subtypes, type.types),
      change: (kind, by) => { if (by > 0) Battlefield.addExileCounter(ref.entry.id, kind, by); else Battlefield.removeExileCounter(ref.entry.id, kind, -by); renderAll(); } };
  }
  const p = Battlefield.getPermById(key);
  if (!p || p.isManualEffect) return null;
  // (A Saga with read ahead that has not started: the chapters it may enter with.)
  const chapters = (p.counters || {}).lore ? 0 : Battlefield.readsAhead(p.id);
  return { name: p.name + (p.label ? ' ' + p.label : ''), counters: p.counters || {}, own: p.oracleCounterTypes || [], chapters,
    stop: (kind) => Battlefield.counterStop(p.id, kind), change: (kind, by) => modifyCounter(p.id, kind, by) };
}

/* How many counters, for a menu ('' for none). */
function _counterTotal(counters) {
  return String(Object.values(counters || {}).reduce((n, v) => n + (v > 0 ? v : 0), 0) || '');
}

function openCounters(key) {
  const h = _counterCard(key);
  if (!h) return;
  _counterKey = key;
  _counterRows = new Set([...h.own, '+1/+1', '-1/-1']);
  _openDialog('counter-overlay', 'modal counter-modal', `
    <div class="modal-header"><h3>Counters on ${escapeHtml(h.name)}</h3><button class="modal-close" aria-label="Close">${uiIcon('close')}</button></div>
    <div class="modal-body" id="counter-panel"></div>`);
  renderCounterPanel();
}

function _changeCounter(kind, by) {
  const h = _counterCard(_counterKey);
  if (h) h.change(kind, by);
  renderCounterPanel();
}

function _stepHtml(value, minus, plus, plusOff, minusOff) {
  return `<span class="step"><button class="step-btn" onclick="${escapeAttr(minus)}" aria-label="One less"${minusOff ? ' disabled' : ''}>${uiIcon('minus')}</button><span class="step-value">${value}</span><button class="step-btn" onclick="${escapeAttr(plus)}" aria-label="One more"${plusOff ? ` disabled title="${escapeAttr(plusOff)}"` : ''}>${uiIcon('plus')}</button></span>`;
}

function renderCounterPanel() {
  const panel = document.getElementById('counter-panel');
  if (!panel) return;
  const h = _counterCard(_counterKey);
  if (!h) { _removeEl('counter-overlay'); return; }
  const kindName = (kind) => { const preset = COUNTER_PRESETS.find(c => c.type === kind); return preset ? preset.label : kind.charAt(0).toUpperCase() + kind.slice(1); };

  // The kinds this card's text names come first, then those of every other card on the board, then the usual ones.
  const kinds = new Set(h.own);
  for (const p of Battlefield.permanents) (p.oracleCounterTypes || []).forEach(t => kinds.add(t));
  COUNTER_PRESETS.forEach(c => kinds.add(c.type));
  // A counter that can't be put on it (Tatterkite, Solemnity, Melira) is off, and what stops it is said.
  const stops = new Set();
  const stopOf = (kind) => { const s = h.stop(kind); if (s) stops.add(_counterStopText(s)); return s ? _counterStopText(s) : ''; };
  const change = (kind, by) => `_changeCounter('${String(kind).replace(/\\/g, '\\\\').replace(/'/g, "\\'")}', ${by})`;

  // A keyword counter is a switch, as a second one changes nothing. Any other kind has a number.
  const isSwitch = (k) => COUNTER_PRESETS.some(c => c.type === k) && !/\//.test(k) && k !== 'shield' && !h.own.includes(k) && !(h.counters[k] > 1);
  for (const [k, n] of Object.entries(h.counters)) if (n > 0 && !isSwitch(k)) _counterRows.add(k);
  const chips = [...kinds].filter(k => !_counterRows.has(k)).sort((a, b) => isSwitch(b) - isSwitch(a));

  // "Read ahead": the chapter it starts at, and those before it are skipped (CR 702.155b).
  const ahead = h.chapters > 1 ? `<div class="counter-row"><span class="counter-type">Enters with</span><span class="counter-ahead">${
    Array.from({ length: h.chapters }, (_, i) => `<button class="btn btn-sm" onclick="${escapeAttr(change('lore', i + 1))}" aria-label="Start at chapter ${i + 1}">${i + 1}</button>`).join('')}</span></div>` : '';
  drawInto(panel, ahead + [..._counterRows].map(k => {
      const n = h.counters[k] || 0;
      return `<div class="counter-row${n ? '' : ' counter-none'}"><span class="counter-type">${escapeHtml(kindName(k))}</span>${_stepHtml(n, change(k, -1), change(k, 1), stopOf(k), !n)}</div>`;
    }).join('')
    + `<div class="counter-kinds">${chips.map(k => {
        const on = h.counters[k] > 0, off = on ? '' : stopOf(k);
        return `<button class="btn btn-sm${on ? ' active' : ''}" aria-pressed="${on}" onclick="${escapeAttr(change(k, on ? -1 : 1))}"${off ? ` disabled title="${escapeAttr(off)}"` : ''}>${escapeHtml(kindName(k))}</button>`;
      }).join('')}</div>`
    + [...stops].map(text => `<div class="counter-stop">${escapeHtml(text)}</div>`).join(''));
}

/* Why a counter can't be put on a permanent, from Battlefield.counterStop's entry. */
function _counterStopText(stop) {
  return `Can't have ${stop.kind === 'all' ? '' : stop.kind + ' '}counters put on it: ${stop.by}.`;
}

function modifyCounter(permId, counterType, delta) {
  const loreOf = () => ((Battlefield.getPermById(permId) || {}).counters || {}).lore || 0;
  const lore = loreOf();
  if (delta > 0) Battlefield.addCounter(permId, counterType, delta);
  else Battlefield.removeCounter(permId, counterType, -delta);
  Battlefield.evaluate();
  renderAll();
  if (counterType === 'lore' && loreOf() > lore) askChapterMode(permId, lore, loreOf());
}

function modifyClassLevel(permId, delta) {
  const perm = Battlefield.getPermById(permId);
  if (!perm) return;
  Battlefield.setClassLevel(permId, (perm.classLevel || 1) + delta);
}
/* [END: COUNTER-UI] */

/* [KEY: GAME-STATE-UI] */
/* What is known of the open player, in a pop-up from their tab. */
function openPlayerPanel() {
  const player = Battlefield.getActivePlayer();
  _openDialog('player-overlay', 'modal player-modal', `
    <div class="modal-header"><h3>${escapeHtml(player.name)}</h3><button class="modal-close" aria-label="Close">${uiIcon('close')}</button></div>
    <div class="modal-body" id="game-state-panel"></div>
    ${player.id !== 'player_0' ? `<div class="modal-footer"><button class="btn btn-danger" onclick="removePlayer('${escapeAttr(player.id)}')">Remove this player</button></div>` : ''}`);
  renderGameStatePanel();
}

function closePlayerPanel() { _removeEl('player-overlay'); }

function _gsCommit() {
  Battlefield._notePlayers();
  Battlefield._invalidate();
  Battlefield.evaluate();
  renderAll();
}

/* The game-state rows that count a player's own counters, by kind. */
const PLAYER_COUNTER_STATS = { poisonCounters: 'poison', experienceCounters: 'experience' };

function _adjustGameStat(key, delta) {
  if (delta > 0 && PLAYER_COUNTER_STATS[key] && Battlefield.playerCounterStop(Battlefield.activePlayerId, PLAYER_COUNTER_STATS[key])) return;
  const gs = Battlefield.gameState;
  gs[key] = Math.min(_statMost(key), Math.max(0, (Number(gs[key]) || 0) + delta));
  _gsCommit();
}

/* A number stops where more of it changes nothing (Conor, 2026-12-27): the Ring has four abilities, ten poison counters lose the game (CR 104.3d),
   and what counts completed dungeons counts differently named ones, so no more than there are. */
const _statMost = (key) => key === 'poisonCounters' ? 10 : key === 'hasCompletedDungeon' ? TypeCatalog.dungeonNames.size : Infinity;
const RING_MOST = 4;

// How often the Ring has tempted the open player (cards-ring.js). (Spells on the board may have done it more than four times.)
const _ringShown = () => Math.min(RING_MOST, Battlefield.ringTempted(Battlefield.activePlayerId));
function _adjustRing(delta) {
  const to = Math.max(0, Math.min(RING_MOST, _ringShown() + delta));
  Battlefield.temptWithRing(Battlefield.activePlayerId, to - Battlefield.ringTempted(Battlefield.activePlayerId));
  _gsCommit();
}

function _setStartingLife(value) {
  Battlefield.gameState.startingLife = parseInt(value) || 0;
  _gsCommit();
}

// Flips a flag on the active player; turning it on clears it for every other player (only one can have it).
function _toggleExclusiveFlag(key) {
  const gs = Battlefield.gameState;
  gs[key] = !gs[key];
  if (gs[key]) {
    for (const player of Battlefield.players) {
      if (player.id !== Battlefield.activePlayerId) player.gameState[key] = false;
    }
  }
}

function toggleYourTurn() {
  _toggleExclusiveFlag('isYourTurn');
  // (Combat is the turn player's: attackers and blockers that no longer fit are dropped.)
  Battlefield._invalidate();
  Battlefield.syncCombat();
  Battlefield.evaluate();
  renderAll();
}

function toggleMonarch() {
  _toggleExclusiveFlag('isMonarch');
  _gsCommit();
}

function toggleInitiative() {
  _toggleExclusiveFlag('hasInitiative');
  _gsCommit();
}

// The city's blessing (Ascend) is kept for the rest of the game, and any number of players can have it.
function toggleCityBlessing() {
  const gs = Battlefield.gameState;
  gs.hasCityBlessing = !gs.hasCityBlessing;
  _gsCommit();
}

// So are an enduring story (Storied) and max speed (Start your engines!).
function toggleEnduringStory() {
  const gs = Battlefield.gameState;
  gs.hasEnduringStory = !gs.hasEnduringStory;
  _gsCommit();
}

function toggleMaxSpeed() {
  const gs = Battlefield.gameState;
  gs.hasMaxSpeed = !gs.hasMaxSpeed;
  _gsCommit();
}

function renderGameStatePanel() {
  const panel = document.getElementById('game-state-panel');
  if (!panel) return;
  const gs = Battlefield.gameState;
  // A counter this player can't get (Solemnity, Melira's poison): no "+", and the reason under the rows.
  const stopText = (key) => {
    const stop = PLAYER_COUNTER_STATS[key] && Battlefield.playerCounterStop(Battlefield.activePlayerId, PLAYER_COUNTER_STATS[key]);
    return stop ? `Can't get ${stop.kind === 'all' ? '' : stop.kind + ' '}counters: ${stop.by}.` : '';
  };
  const row = (label, control) => `<div class="gs-row"><span class="gs-label">${label}</span>${control}</div>`;
  const atMost = (n, most) => n >= most ? 'More would change nothing.' : '';
  const stat = (label, key) => {
    const n = Number(gs[key]) || 0;
    return row(label, _stepHtml(n, `_adjustGameStat('${key}', -1)`, `_adjustGameStat('${key}', 1)`, stopText(key) || atMost(n, _statMost(key)), n <= 0));
  };
  const yesNo = (label, active, fn) => row(label, `<button class="gs-turn-toggle ${active ? 'active' : ''}" onclick="${fn}()" aria-pressed="${!!active}">${active ? 'Yes' : 'No'}</button>`);

  drawInto(panel, yesNo('Your turn', gs.isYourTurn, 'toggleYourTurn')
    + stat('Current life', 'currentLife')
    + stat('Cards in hand', 'handSize')
    + stat('Draws this turn', 'drawsThisTurn')
    + yesNo('Monarch', gs.isMonarch, 'toggleMonarch')
    + yesNo('Initiative', gs.hasInitiative, 'toggleInitiative')
    + yesNo("City's blessing", gs.hasCityBlessing, 'toggleCityBlessing')
    + yesNo('Enduring story', gs.hasEnduringStory, 'toggleEnduringStory')
    + yesNo('Max speed', gs.hasMaxSpeed, 'toggleMaxSpeed')
    + stat('Dungeons completed', 'hasCompletedDungeon')
    + row('Tempted by the Ring', _stepHtml(_ringShown(), '_adjustRing(-1)', '_adjustRing(1)', atMost(_ringShown(), RING_MOST), !_ringShown()))
    + (Battlefield.ringTempted(Battlefield.activePlayerId) ? row('Ring-bearer', renderRingSelect(Battlefield.activePlayerId, true) || '<span class="gs-label">No creature</span>') : '')
    + Battlefield.playerKeywords(Battlefield.activePlayerId).map(r => row(escapeHtml(r.keyword), `<span class="gs-label">${escapeHtml(r.by)}</span>`)).join('')
    + stat('Poison counters', 'poisonCounters')
    + stat('Experience counters', 'experienceCounters')
    + row('Starting life', `<input type="number" class="gs-input" inputmode="numeric" value="${gs.startingLife}" min="0" onchange="_setStartingLife(this.value)">`)
    // (For once-per-turn abilities, while any was fired.)
    + (Battlefield.triggerCounts.size > 0 ? row('Once-per-turn abilities', '<button class="gs-turn-toggle" onclick="resetTriggerCounts()">New turn</button>') : '')
    + [...new Set(Object.keys(PLAYER_COUNTER_STATS).map(stopText).filter(Boolean))].map(t => `<div class="counter-stop">${escapeHtml(t)}</div>`).join(''));
}

/* [END: GAME-STATE-UI] */

