/* [KEY: COUNTER-UI] */
const COUNTER_PRESETS = [
  { label: '+1/+1', type: '+1/+1' },
  { label: '-1/-1', type: '-1/-1' },
  { label: 'Flying', type: 'flying' },
  { label: 'First Strike', type: 'first strike' },
  { label: 'Double Strike', type: 'double strike' },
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

function renderCounterPanel() {
  const section = document.getElementById('counter-section');
  const panel = document.getElementById('counter-panel');
  if (!section) return;
  const perm = Battlefield.inspectedId && Battlefield.getPermById(Battlefield.inspectedId);
  if (!perm || perm.isManualEffect) { section.style.display = 'none'; return; }
  section.style.display = '';

  const counters = perm.counters || {};
  const counterEntries = Object.entries(counters).filter(([,v]) => v > 0);

  // A counter that can't be put on it (Tatterkite, Solemnity, Melira): its controls are off, and say what stops it.
  const stopOf = (type) => Battlefield.counterStop(perm.id, type);
  const stops = [];
  let html = `<div class="counter-perm-name">${escapeHtml(perm.name)}</div>`;
  if (counterEntries.length > 0) {
    html += `<div class="counter-list">`;
    for (const [type, count] of counterEntries) {
      const stop = stopOf(type);
      html += `<div class="counter-row">
        <span class="counter-type">${escapeHtml(type)}</span>
        <span class="counter-count">x${count}</span>
        <button class="counter-btn counter-minus" onclick="modifyCounter('${perm.id}', '${type}', -1)">−</button>
        <button class="counter-btn counter-plus" onclick="modifyCounter('${perm.id}', '${type}', 1)" ${stop ? `disabled title="${escapeAttr(_counterStopText(stop))}"` : ''}>+</button>
      </div>`;
    }
    html += `</div>`;
  } else {
    html += `<div class="dim" style="font-size:11px;padding:4px 0;">No counters</div>`;
  }
  // Oracle counter types from ALL permanents (card-specific types are available everywhere), this one's included
  const allOracleCounterTypes = new Set();
  for (const p2 of [...Battlefield.permanents, perm]) {
    for (const t of p2.oracleCounterTypes || []) allOracleCounterTypes.add(t);
  }
  const oracleCounterTypes = [...allOracleCounterTypes];

  const choices = [...oracleCounterTypes.map(t => ({ type: t, label: t.charAt(0).toUpperCase() + t.slice(1) })), ...COUNTER_PRESETS]
    .map(c => ({ ...c, stop: stopOf(c.type) }));
  for (const { stop } of choices) if (stop && !stops.includes(_counterStopText(stop))) stops.push(_counterStopText(stop));
  const none = choices.every(c => c.stop);
  html += `<div class="counter-add">
    <select id="counter-type-select" class="counter-select" ${none ? 'disabled' : ''}>
      ${choices.map(c => `<option value="${c.type}" ${c.stop && !none ? 'disabled' : ''}>${c.label}</option>`).join('')}
    </select>
    <button class="btn btn-sm" onclick="addCounterFromUI('${perm.id}')" ${none ? 'disabled' : ''}>Add Counter</button>
  </div>`;
  html += stops.map(text => `<div class="counter-stop">${escapeHtml(text)}</div>`).join('');

  // Class enchantment level controls
  if (perm._classLevelThresholds) {
    const maxLevel = Math.max(...perm._classLevelThresholds.values());
    const curLevel = perm.classLevel || 1;
    html += `<div class="class-level-control">
      <span class="class-level-label">Class Level</span>
      <div class="class-level-buttons">
        <button class="counter-btn counter-minus" onclick="modifyClassLevel('${perm.id}', -1)" ${curLevel <= 1 ? 'disabled' : ''}>−</button>
        <span class="class-level-value">${curLevel}</span>
        <button class="counter-btn counter-plus" onclick="modifyClassLevel('${perm.id}', 1)" ${curLevel >= maxLevel ? 'disabled' : ''}>+</button>
      </div>
    </div>`;
  }

  panel.innerHTML = html;
}

/* Why a counter can't be put on a permanent, from Battlefield.counterStop's entry. */
function _counterStopText(stop) {
  return `Can't have ${stop.kind === 'all' ? '' : stop.kind + ' '}counters put on it: ${stop.by}.`;
}

function modifyCounter(permId, counterType, delta) {
  if (delta > 0) Battlefield.addCounter(permId, counterType, delta);
  else Battlefield.removeCounter(permId, counterType, -delta);
  Battlefield.evaluate();
  renderAll();
}

function addCounterFromUI(permId) {
  const select = document.getElementById('counter-type-select');
  if (!select) return;
  Battlefield.addCounter(permId, select.value, 1);
  Battlefield.evaluate();
  renderAll();
}

function modifyClassLevel(permId, delta) {
  const perm = Battlefield.getPermById(permId);
  if (!perm) return;
  Battlefield.setClassLevel(permId, (perm.classLevel || 1) + delta);
}
/* [END: COUNTER-UI] */

/* [KEY: GAME-STATE-UI] */
// Niche game-state stats (Monarch, Initiative, City's Blessing, Starting Life, Poison,
// Experience, Draws) are tucked behind a "More" expander to keep the panel
// quiet by default. The common three (Your Turn, Current Life, Cards in Hand)
// are always shown.
let _gsShowAdvanced = false;
function toggleGsAdvanced() {
  _gsShowAdvanced = !_gsShowAdvanced;
  renderGameStatePanel();
}

function _gsCommit() {
  Battlefield._invalidate();
  Battlefield.evaluate();
  renderAll();
}

/* The game-state rows that count a player's own counters, by kind. */
const PLAYER_COUNTER_STATS = { poisonCounters: 'poison', experienceCounters: 'experience' };

function _adjustGameStat(key, delta) {
  if (delta > 0 && PLAYER_COUNTER_STATS[key] && Battlefield.playerCounterStop(Battlefield.activePlayerId, PLAYER_COUNTER_STATS[key])) return;
  const gs = Battlefield.gameState;
  gs[key] = Math.max(0, (gs[key] || 0) + delta);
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

function renderGameStatePanel() {
  const panel = document.getElementById('game-state-panel');
  if (!panel) return;
  const gs = Battlefield.gameState;
  const h = escapeHtml;
  let html = '';
  if (Battlefield.players.length > 1) html += `<div class="gs-player-name">${h(Battlefield.getActivePlayer().name)}'s Game State</div>`;
  // A counter this player can't get (Solemnity, Melira's poison): no "+", and the reason under the rows.
  const stopText = (key) => {
    const stop = PLAYER_COUNTER_STATS[key] && Battlefield.playerCounterStop(Battlefield.activePlayerId, PLAYER_COUNTER_STATS[key]);
    return stop ? `Can't get ${stop.kind === 'all' ? '' : stop.kind + ' '}counters: ${stop.by}.` : '';
  };
  const statRow = (label, key) => `<div class="gs-row">
    <span class="gs-label">${label}</span>
    <div class="gs-controls">
      <button class="gs-btn" onclick="_adjustGameStat('${key}', -1)">−</button>
      <span class="gs-value">${gs[key] || 0}</span>
      <button class="gs-btn" onclick="_adjustGameStat('${key}', 1)" ${stopText(key) ? `disabled title="${escapeAttr(stopText(key))}"` : ''}>+</button>
    </div>
  </div>`;
  const toggleRow = (label, active, onclick) => `<div class="gs-row gs-turn-row">
    <span class="gs-label">${label}</span>
    <div class="gs-controls">
      <button class="gs-turn-toggle ${active ? 'active' : ''}" onclick="${onclick}">
        ${active ? 'Yes' : 'No'}
      </button>
    </div>
  </div>`;
  const startingLifeRow = `<div class="gs-row">
    <span class="gs-label">Starting Life</span>
    <div class="gs-controls">
      <input type="number" class="gs-input" value="${gs.startingLife}" min="0"
        onchange="_setStartingLife(this.value)">
    </div>
  </div>`;

  // Common stats — always visible.
  html += '<div class="game-state-grid">';
  html += toggleRow('Your Turn', gs.isYourTurn, 'toggleYourTurn();');
  html += statRow('Current Life', 'currentLife');
  html += statRow('Cards in Hand', 'handSize');
  html += '</div>';

  // More / fewer toggle for the niche stats.
  html += `<button class="gs-more-toggle" onclick="toggleGsAdvanced()">${_gsShowAdvanced ? 'Fewer game-state options' : 'More game-state options'}</button>`;

  // Advanced stats — hidden until expanded.
  html += `<div class="game-state-grid gs-advanced"${_gsShowAdvanced ? '' : ' style="display:none"'}>`;
  html += toggleRow('Monarch', gs.isMonarch, 'toggleMonarch();');
  html += toggleRow('Have Initiative', gs.hasInitiative, 'toggleInitiative();');
  html += toggleRow("City's Blessing", gs.hasCityBlessing, 'toggleCityBlessing();');
  html += startingLifeRow;
  html += statRow('Poison Counters', 'poisonCounters');
  html += statRow('Experience Counters', 'experienceCounters');
  html += statRow('Draws This Turn', 'drawsThisTurn');
  html += '</div>';
  if (_gsShowAdvanced) {
    const texts = new Set(Object.keys(PLAYER_COUNTER_STATS).map(stopText).filter(Boolean));
    html += [...texts].map(t => `<div class="counter-stop">${h(t)}</div>`).join('');
  }

  // Reset trigger counts (for once-per-turn triggered abilities) — shown when present.
  if (Battlefield.triggerCounts.size > 0) {
    html += `<div class="gs-custom-row">
      <span class="gs-label" style="flex:1">Trigger Counts</span>
      <button class="gs-add-btn" onclick="resetTriggerCounts()" title="Reset all once-per-turn trigger counts">↻ New Turn</button>
    </div>`;
  }

  panel.innerHTML = html;
}

/* [END: GAME-STATE-UI] */

