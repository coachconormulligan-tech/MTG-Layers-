/* The <option>s of a getTargetCandidates result, its current target selected. */
function _candidateOptions(r) {
  return r.candidates.map(c => `<option value="${c.id}" ${c.id === r.currentTarget ? 'selected' : ''}>${escapeHtml(c.displayName)}</option>`).join('');
}

function _copyEffectOf(sourceId) { return Battlefield.effects.find(e => e.sourceId === sourceId && e.type === EFFECT_TYPE.COPY); }

/* Render a copy-target dropdown for non-token copy cards.
   Uses final evaluated states so cards that gain types through Layer 1+ are valid targets. */
function renderCopyTargetSelect(sourceId) {
  const effect = _copyEffectOf(sourceId);
  if (!effect) return '';
  const currentCopyName = effect.params.copySource ? effect.params.copySource.name : '';
  // Shifting Woodland copies "target permanent card in your graveyard": the candidates come from that zone.
  if (effect.params.copyTargetZone) {
    const zoneCards = _gatherCopyZoneCards(effect, sourceId);
    // After a board restore (_copyTargetZoneRef is not persisted) re-select by the stored copySource name.
    const currentVal = effect.params._copyTargetZoneRef
      || (currentCopyName && !effect.params._copyTargetPermId ? (zoneCards.find(zc => zc.name === currentCopyName)?.value || '') : '');
    const onBoard = effect.params.copyTargetBoardToo ? getCopyCandidates(sourceId) : { candidates: [] };
    return `<select class="ts-target-select" ${_listName('What it copies', sourceId)} onchange="setCopyTargetFromZone('${sourceId}', this.value)" onclick="event.stopPropagation()">
      <option value="">Copy…</option>
      ${onBoard.candidates.map(c => `<option value="${c.id}" ${c.id === onBoard.currentTarget ? 'selected' : ''}>${escapeHtml(c.displayName)}</option>`).join('')}
      ${zoneCards.map(zc => `<option value="${escapeAttr(zc.value)}" ${zc.value === currentVal ? 'selected' : ''}>${escapeHtml(zc.name)}</option>`).join('')}
    </select>`;
  }

  // The battlefield list: getCopyCandidates (cards-targeting.js), which tests/audit.js reads too.
  const { candidates, currentTarget } = getCopyCandidates(sourceId);
  return `<select class="ts-target-select" ${_listName('What it copies', sourceId)} onchange="setCopyTargetFromBattlefield('${sourceId}', this.value)" onclick="event.stopPropagation()">
    <option value="">Copy\u2026</option>
    ${candidates.map(c => `<option value="${c.id}" ${c.id === currentTarget ? 'selected' : ''}>${escapeHtml(c.displayName)}</option>`).join('')}
  </select>`;
}

/* A non-token copy card picks a target from the battlefield dropdown: build the copySource from
   that permanent's copiable values (Layer 1 copies the printed/base characteristics, not the
   final state). */
function setCopyTargetFromBattlefield(sourceId, targetPermId) {
  if (!targetPermId) {
    // (What the copied card gave it goes with the copy: syncCopies, cards-copies.js.)
    const eff = _copyEffectOf(sourceId);
    if (eff) {
      delete eff.params._copyTargetPermId;
      Battlefield.setCopySource(sourceId, null);
    }
    _evaluateAndRender();
    return;
  }
  if (!Battlefield.getPermById(targetPermId)) return;

  // The target's copiable values: its Layer-1 state (the copy plus its "except" changes) if it is
  // itself a copy, otherwise its printed card; a mutated permanent's with all abilities of its stack.
  const copyCard = Battlefield.copiableCardOf(targetPermId);
  if (!copyCard) return;

  // Remember which perm is copied (the dropdown's selection)
  const eff = _copyEffectOf(sourceId);
  if (eff) eff.params._copyTargetPermId = targetPermId;
  Battlefield.setCopySource(sourceId, copyCard);
  _evaluateAndRender();
}

/* A copy card whose target is in a graveyard/exile picks from the zone dropdown: the copySource is
   the chosen card's data (raw Scryfall objects, so no Layer-1 re-derivation). */
function setCopyTargetFromZone(sourceId, value) {
  const eff = _copyEffectOf(sourceId);
  if (!eff) return;
  // (A permanent of the same list, or a card after one was picked.)
  if (Battlefield.getPermById(value)) { delete eff.params._copyTargetZoneRef; setCopyTargetFromBattlefield(sourceId, value); return; }
  delete eff.params._copyTargetPermId;
  if (!value) {
    delete eff.params._copyTargetZoneRef;
    Battlefield.setCopySource(sourceId, null);
    _evaluateAndRender();
    return;
  }
  const picked = _gatherCopyZoneCards(eff, sourceId).find(zc => zc.value === value);
  if (!picked) return;
  eff.params._copyTargetZoneRef = value;
  Battlefield.setCopySource(sourceId, picked.card);
  _evaluateAndRender();
}

/* The target picker(s) the timestamp panel shows for a source, given getTargetPickerKind's answer. */
function renderTargetPickers(sourceId, picker) {
  switch (picker.kind) {
    case 'slotted': return Array.from({length: picker.slots}, (_, i) => renderSlottedTargetSelect(sourceId, i, picker.slots)).join('')
      + (picker.many ? renderMultiTargetSelect(sourceId, picker.many) : '');
    case 'modal': return renderModalModeTargets(sourceId, picker.modes);
    case 'multi': return renderMultiTargetSelect(sourceId, picker.maxTargets);
    case 'single': return renderTargetSelect(sourceId);
    default: return '';
  }
}

function renderTargetSelect(sourceId) {
  const r = getTargetCandidates(sourceId, { kind: 'single' });
  if (r.blocked) return `<div class="ts-equip-blocked" style="color:#c44;font-size:0.85em;padding:2px 6px;">${r.blocked}</div>`;
  return `<select class="ts-target-select" ${_listName(r.isAttached ? 'Attached to' : 'Target', sourceId)} onchange="setEffectTarget('${sourceId}', this.value)" onclick="event.stopPropagation()">
    <option value="">${r.isAttached ? 'Unattach' : r.isNonTargeting ? 'Choose\u2026' : 'Target\u2026'}</option>
    ${_candidateOptions(r)}
  </select>`;
}

/* The object a fired ability takes its numbers or abilities from (Belligerent Yearling "…equal to that
   creature's power", Riptide Mangler, Quicksilver Elemental "all activated abilities of target creature").
   The effect stays on its own subject; this only picks where the values come from. */
function renderRefPermSelect(sourceId) {
  const sourcePerm = Battlefield.getPermById(sourceId);
  const pick = sourcePerm && sourcePerm._refPick;
  const eff = Battlefield.effects.find(e => e.sourceId === sourceId && _takesFromRef(e));
  if (!pick || !(eff || pick.live)) return '';
  const current = (pick.live ? sourcePerm._chosenRefPermId : eff.params.refPermId) || '';
  const finalStates = Battlefield.getAllFinalStates();
  const options = getRefCandidates(sourceId);   // cards-targeting.js, read by tests/harness.js too
  return `<select class="ts-target-select" ${_listName('Card it goes by', sourceId)} onchange="setRefPerm('${sourceId}', this.value)" onclick="event.stopPropagation()">
    <option value="">${pick.isTarget ? 'Target\u2026' : 'Choose\u2026'}</option>
    ${options.map(t => `<option value="${t.id}" ${t.id === current ? 'selected' : ''}>${escapeHtml(_refPermDisplayName(t, finalStates))}</option>`).join('')}
  </select>`;
}
/* The card in your graveyard a spell or fired ability gives a keyword (cards-zone-keywords.js). */
function renderZoneCardSelect(sourceId) {
  const options = getZoneCardCandidates(sourceId), pick = (Battlefield.getPermById(sourceId) || {})._zoneCardPick;
  const chosen = pick && options.find(c => c.name === pick.name);
  return `<select class="ts-target-select" ${_listName('Target', sourceId)} onchange="setZoneCardPick('${sourceId}', this.value)" onclick="event.stopPropagation()">
    <option value="">Target\u2026</option>
    ${options.map(c => `<option value="${escapeAttr(c.value)}" ${c === chosen ? 'selected' : ''}>${escapeHtml(c.name)}</option>`).join('')}
  </select>`;
}
function setZoneCardPick(sourceId, value) { Battlefield.setZoneCardPick(sourceId, value); _evaluateAndRender(); }
/* Soulbond: the creature this one is paired with. */
function renderPairSelect(permId) {
  const options = getPairCandidates(permId), perm = Battlefield.getPermById(permId);
  if (!options.length) return '';
  const states = Battlefield.getAllFinalStates();
  return `<select class="ts-target-select" ${_listName('Paired with', permId)} onchange="setPaired('${permId}', this.value)" onclick="event.stopPropagation()">
    <option value="">Paired with\u2026</option>
    ${options.map(t => `<option value="${t.id}" ${t.id === perm.pairedWith ? 'selected' : ''}>${perm.pairedWith === t.id ? 'Paired with ' : ''}${escapeHtml(_refPermDisplayName(t, states))}</option>`).join('')}
  </select>`;
}
function setPaired(permId, otherId) { Battlefield.setPaired(permId, otherId || null); _evaluateAndRender(); }

/* The Ring: whom the player a spell or ability tempted chooses as their Ring-bearer (cards-ring.js). */
function renderRingSelect(playerId, labelled) {
  const options = playerId ? getRingCandidates(playerId) : [];
  if (!options.length) return '';
  const states = Battlefield.getAllFinalStates();
  return `<select class="ts-target-select" ${labelled ? 'data-no-pick' : ''} aria-label="Ring-bearer" onchange="setRingBearer('${playerId}', this.value)" onclick="event.stopPropagation()">
    <option value="">${labelled ? 'None' : 'Ring-bearer\u2026'}</option>
    ${options.map(t => `<option value="${t.id}" ${t.ringBearerOf === playerId ? 'selected' : ''}>${t.ringBearerOf === playerId && !labelled ? 'Ring-bearer: ' : ''}${escapeHtml(_refPermDisplayName(t, states))}</option>`).join('')}
  </select>`;
}
function setRingBearer(playerId, permId) { Battlefield.setRingBearer(playerId, permId || null); _evaluateAndRender(); }

/* The card "last chosen" among those exiled with a permanent (Koh, the Face Stealer). */
function renderChosenExileSelect(permId) {
  const perm = Battlefield.getPermById(permId);
  const need = perm && perm._needsChosenExileCard;
  if (!need) return '';
  const current = perm._chosenExileId || '';
  const options = Battlefield.exile.filter(e =>
    e.exiledWithId === permId && !e.isFaceDown && e.card && (!need.requireCreature || _isCreatureCardInZone(e.card, 'exile')));
  return `<select class="ts-target-select" ${_listName('Chosen card', permId)} onchange="setChosenExileCard('${permId}', this.value)" onclick="event.stopPropagation()">
    <option value="">Choose card\u2026</option>
    ${options.map(e => `<option value="${e.id}" ${e.id === current ? 'selected' : ''}>${escapeHtml(e.card.name)}</option>`).join('')}
  </select>`;
}
function setChosenExileCard(permId, entryId) { Battlefield.setChosenExileCard(permId, entryId || null); renderAll(); }
function _refPermDisplayName(t, finalStates) {
  const fs = finalStates.get(t.id);
  let name = (fs && fs.copySource ? _stateName(fs, t) + ' (copy)' : t.name) + (t.label ? ' ' + t.label : '');
  if (Battlefield.players.length > 1 && t.owner) name += ` [${Battlefield.getPlayerName(t.controller || t.owner)}]`;
  return name;
}
function setRefPerm(sourceId, permId) { Battlefield.setRefPerm(sourceId, permId || null); _evaluateAndRender(); }

/* A player picker: a select of getPlayerCandidates(sourceId, kind), the source's current pick in
   perm[prop]; none when there are no candidates. */
function _playerPickSelect(sourceId, kind, prop, cls, setFn, label) {
  const sourcePerm = Battlefield.getPermById(sourceId);
  if (!sourcePerm) return '';
  const players = getPlayerCandidates(sourceId, kind);
  if (players.length === 0) return '';
  return `<select class="ts-target-select ${cls}" ${_listName('Player', sourceId)} onchange="${setFn}('${sourceId}', this.value)" onclick="event.stopPropagation()">
    <option value="">${label(sourcePerm)}</option>
    ${buildPlayerSelectOptions(players, sourcePerm[prop] || '')}
  </select>`;
}

/* "Target opponent": any player who is not the controller of the source (Curious Colossus,
   "each creature target opponent controls..."). */
function renderTargetOpponentSelect(sourceId) {
  return _playerPickSelect(sourceId, 'opponent', '_targetOpponentPlayerId', 'ts-target-opponent', 'setTargetOpponent',
    () => 'Target opponent\u2026');
}

function setTargetOpponent(sourceId, playerId) { Battlefield.setTargetOpponent(sourceId, playerId || null); _evaluateAndRender(); }

/* "Target player": any player, you included (Bazaar Trader: "target player gains control of target ... you control"). */
function renderTargetPlayerSelect(sourceId) {
  return _playerPickSelect(sourceId, 'player', '_targetPlayerId', 'ts-target-player', 'setTargetPlayer',
    p => `${capitalizeFirst(p._chosenPlayerNotYou || p._playerPickLabel || 'target player')}\u2026`);
}

function setTargetPlayer(sourceId, playerId) { Battlefield.setTargetPlayer(sourceId, playerId || null); _evaluateAndRender(); }

/* "Enchant player": which player this curse/aura enchants (Curse of Conformity). */
function renderEnchantedPlayerSelect(sourceId) {
  return _playerPickSelect(sourceId, 'enchanted', '_enchantedPlayerId', 'ts-target-player', 'setEnchantedPlayer',
    () => 'Enchanted player\u2026');
}

function setEnchantedPlayer(sourceId, playerId) { Battlefield.setEnchantedPlayer(sourceId, playerId || null); _evaluateAndRender(); }

/* One dropdown per target of an "up to N target" effect */
function renderMultiTargetSelect(sourceId, maxTargets) {
  let html = '<div class="multi-target-group" onclick="event.stopPropagation()">';
  for (let i = 0; i < maxTargets; i++) {
    const r = getTargetCandidates(sourceId, { kind: 'multi', slotIndex: i });
    html += `<select class="ts-target-select ts-target-multi" ${_listName(`Target ${i + 1}`, sourceId)} onchange="setMultiTarget('${sourceId}', ${i}, this.value)">
      <option value="">${r.pickLabel || `${r.isNonTargeting ? 'Choose' : 'Target'} ${i + 1}`}\u2026</option>
      ${_candidateOptions(r)}
    </select>`;
  }
  html += '</div>';
  return html;
}

function setEffectTarget(sourceId, targetId) {
  // A card in a graveyard ("gy:<playerId>:<index>"): an Aura that enchants one (Animate Dead).
  const gy = /^gy:(.+):(\d+)$/.exec(targetId || '');
  if (gy) Battlefield.setGraveyardEnchant(sourceId, gy[1], Number(gy[2]));
  else Battlefield.setTarget(sourceId, targetId || null);
  _evaluateAndRender();
}

function setMultiTarget(sourceId, slotIndex, targetId) { Battlefield.setMultiTarget(sourceId, slotIndex, targetId || null); _evaluateAndRender(); }

/* One independently-addressed target slot of a multi-sentence spell (Seeds of Strength) */
function setSlottedTarget(sourceId, slot, targetId) {
  Battlefield.setSlottedTarget(sourceId, parseInt(slot), targetId || null);
  _evaluateAndRender();
}

/* A target dropdown for one slot of a multi-sentence spell (each slot has its own targetId and restriction). */
function renderSlottedTargetSelect(sourceId, slot, slots) {
  const r = getTargetCandidates(sourceId, { kind: 'slotted', slot });
  return `<select class="ts-target-select" ${_listName(`Target ${slot + 1}`, sourceId)} onchange="setSlottedTarget('${sourceId}', ${slot}, this.value)" onclick="event.stopPropagation()">
    <option value="">${r.pickLabel || (slots === 1 ? 'Target' : `Target ${slot + 1}`)}…</option>
    ${_candidateOptions(r)}
  </select>`;
}

/* One labeled dropdown per active targeted mode of a modal spell (Twisted Reflection with Entwine). */
function renderModalModeTargets(sourceId, activeModeIndices) {
  const sourcePerm = Battlefield.getPermById(sourceId);
  const modeTexts = ((sourcePerm && sourcePerm.modalModeTexts) || []).map(t => _modeSaid(t, sourcePerm));
  let html = '<div class="multi-target-group" onclick="event.stopPropagation()">';
  const sourceFs = Battlefield.getAllFinalStates().get(sourceId);
  const modeMax = getTargetPickerKind(sourceId, sourceFs).modeMaxTargets || {};
  for (const modeIdx of activeModeIndices) {
    // A mode of up to N targets gets a picker per target ("Up to X target creatures gain fear").
    const n = modeMax[modeIdx] > 1 ? modeMax[modeIdx] : 1;
    for (let slot = 0; slot < n; slot++) {
      const slotArg = n > 1 ? slot : undefined;
      const r = getTargetCandidates(sourceId, { kind: 'modal', modeIndex: modeIdx, slotIndex: slotArg });
      if (r.noEffect) break;
      const mt = modeTexts[modeIdx];
      const modeLabel = mt ? (mt.length > 40 ? mt.substring(0, 37) + '...' : mt) : `Mode ${modeIdx + 1}`;
      html += `<select class="ts-target-select ts-target-multi" ${_listName(`Target${n > 1 ? ' ' + (slot + 1) : ''} of mode ${modeIdx + 1}`, sourceId)} title="${escapeAttr(modeTexts[modeIdx] || '')}"
          onchange="setModalModeTarget('${escapeAttr(sourceId)}', ${modeIdx}, this.value${n > 1 ? ', ' + slot : ''})">
        <option value="">${r.isNonTargeting ? 'Choose' : 'Target'}${n > 1 ? ' ' + (slot + 1) : ''} (${escapeHtml(modeLabel)})\u2026</option>
        ${_candidateOptions(r)}
      </select>`;
    }
  }
  html += '</div>';
  return html;
}

function setModalModeTarget(sourceId, modeIndex, targetId, slotIndex) {
  Battlefield.setModalModeTarget(sourceId, modeIndex, targetId || null, slotIndex);
  _evaluateAndRender();
}
/* [END: TIMESTAMP-UI] */

/* [KEY: PICK-ON-BOARD]
   Press a card to target it. Every target list that offers cards gets a "Pick" button; pressing it lights up the
   cards the list offers, in whatever zone they are, and a press on one chooses it as the list would (its own onchange
   runs). The zone and player tabs work meanwhile. No rule is decided here: the cards are the list's own options. */
let _pick = null;   // { list: the list's onchange (it names the source and the slot, and outlives a re-render), view, back: what was showing }

/* The key of the card a list's value names (ui-zones.js): a permanent's id, "gy:…", "ex:…" (a linked-card list gives the bare exile id). */
function _pickKeyOf(value) { return zoneRef('ex:' + value) ? 'ex:' + value : value; }

function _pickKeys(sel) {
  return [...sel.options].filter(o => o.value && !o.disabled).map(o => _pickKeyOf(o.value)).filter(placeOfCard);
}

function _pickList() {
  return _pick && [...document.querySelectorAll('select.ts-target-select')].find(s => s.getAttribute('onchange') === _pick.list) || null;
}

/* The "Pick" button beside each target list in `root` (for the timestamp list, in its HTML before it is drawn). */
function addPickButtons(root) {
  root.querySelectorAll('select.ts-target-select:not([data-no-pick])').forEach(sel => {
    if (sel.nextElementSibling && sel.nextElementSibling.classList.contains('ts-pick-btn')) return;
    if (!_pickKeys(sel).length) return;
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'ts-pick-btn';
    btn.textContent = 'Pick';
    btn.title = 'Choose by pressing the card';
    btn.setAttribute('onclick', 'event.stopPropagation(); _startTargetPick(this.previousElementSibling)');
    sel.insertAdjacentElement('afterend', btn);
  });
}

function decorateTargetPicks() {
  addPickButtons(document);
  refreshTargetPick();
}

function _startTargetPick(sel) {
  const list = sel.getAttribute('onchange'), same = _pick && _pick.list === list;
  _endTargetPick();
  if (same) return;                               // pressing Pick again cancels
  const keys = _pickKeys(sel);
  if (!keys.length) return;
  _pick = { list, view: _phoneView, back: boardPlace() };
  showPhoneView('board');
  // Where none of them is showing, the first one's zone and player are opened.
  const shown = (k) => document.querySelector(`#battlefield .bf-card[data-id="${CSS.escape(k)}"]`);
  if (!keys.some(shown)) {
    const place = placeOfCard(keys[0]);
    if (place.playerId !== Battlefield.activePlayerId) Battlefield.activePlayerId = place.playerId;
    _zoneView = place.zone;
    renderPlayerTabs();
    renderZonePicker();
    renderBattlefield();
    syncSearchPlace();
  }
  refreshTargetPick();
  const first = keys.map(shown).find(Boolean);
  if (first && isPhoneLayout()) bringToCard(first);
  _showSBAToast(isPhoneLayout() ? 'Tap a highlighted card to choose it, or anywhere else to cancel.' : 'Click a highlighted card to choose it. Press Escape to cancel.', 'success');
}

/* Light up what can be picked among the cards showing (again after the grid is drawn). */
function refreshTargetPick() {
  if (!_pick) return;
  const sel = _pickList();
  if (!sel) { _endTargetPick(); return; }
  const keys = new Set(_pickKeys(sel));
  document.body.classList.add('bf-picking');
  document.querySelectorAll('#battlefield .bf-card[data-id]').forEach(c => c.classList.toggle('bf-pick-ok', keys.has(c.dataset.id)));
  // (In the list of zones, those that hold one.)
  const zones = new Set([...keys].map(placeOfCard).filter(at => at && at.playerId === Battlefield.activePlayerId).map(at => at.zone));
  document.querySelectorAll('.zone-row').forEach(z => z.classList.toggle('pick-ok', zones.has(z.dataset.zone)));
  document.querySelectorAll('.ts-pick-btn').forEach(b => b.classList.toggle('active', b.previousElementSibling === sel));
}

/* Leaves pick mode, back to what was showing. Returns true if it was on. */
function _endTargetPick() {
  if (!_pick) return false;
  const { view, back } = _pick;
  _pick = null;
  document.body.classList.remove('bf-picking');
  document.querySelectorAll('.bf-pick-ok').forEach(c => c.classList.remove('bf-pick-ok'));
  document.querySelectorAll('.ts-pick-btn.active').forEach(b => b.classList.remove('active'));
  const toast = document.getElementById('sba-toast');
  if (toast) toast.classList.remove('sba-toast-visible');
  returnToPlace(back);
  showPhoneView(view);
  return true;
}

// While picking, a click belongs to the pick: on a lit card it chooses, on a zone or a player it opens it, anywhere else it cancels.
document.addEventListener('click', (e) => {
  if (!_pick || !e.target.closest || e.target.closest('.ts-pick-btn, #zone-picker, .player-tab[data-player]:not(.active)')) return;
  const { list } = _pick, card = e.target.closest('.bf-card.bf-pick-ok');
  const key = card && card.dataset.id;
  e.preventDefault();
  e.stopPropagation();
  _endTargetPick();
  const sel = key && [...document.querySelectorAll('select.ts-target-select')].find(s => s.getAttribute('onchange') === list);
  if (!sel) return;
  sel.value = [...sel.options].find(o => _pickKeyOf(o.value) === key).value;
  sel.dispatchEvent(new Event('change', { bubbles: true }));
}, true);
document.addEventListener('contextmenu', (e) => { if (_pick) { e.preventDefault(); e.stopPropagation(); _endTargetPick(); } }, true);
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && _endTargetPick()) { e.preventDefault(); e.stopImmediatePropagation(); }
}, true);
/* [END: PICK-ON-BOARD] */
