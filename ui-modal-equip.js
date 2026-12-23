/* ui-modal-equip.js — Equip / Reconfigure / Fortify modal, plus the imprint and linked-card pickers. */

/* Debounced Scryfall search box of a pop-up: onCards gets each result list. */
function _bindScryfallSearch(inputId, resultsId, onCards) {
  const input = document.getElementById(inputId);
  let debounce = null;
  input.addEventListener('input', () => {
    clearTimeout(debounce);
    debounce = setTimeout(async () => {
      const q = input.value.trim();
      if (q.length < 2) { document.getElementById(resultsId).innerHTML = ''; return; }
      document.getElementById(resultsId).innerHTML = '<div class="search-loading">Searching…</div>';
      onCards(await searchScryfall(q) || []);
    }, 350);
  });
  input.focus();
}

/* Empty a pop-up's search box and its results. */
function _clearModalSearch(inputId, resultsId) {
  const input = document.getElementById(inputId);
  if (input) input.value = '';
  const results = document.getElementById(resultsId);
  if (results) results.innerHTML = '';
}

/* Equip / Reconfigure / Fortify button in the timestamp panel; shows the current target name when attached. */
function renderEquipButton(permId) {
  const equipEff = Battlefield.effects.find(e => e.sourceId === permId && e.requiresCreatureTarget && !e._isEquipTargetEff && !e.disabled);
  const synthEff = Battlefield.effects.find(e => e.sourceId === permId && e._isEquipTargetEff);
  const currentTargetId = equipEff?.targetId || synthEff?.targetId || null;
  const sourcePerm = Battlefield.getPermById(permId);
  const isReconfigure = sourcePerm && (sourcePerm.oracleText || '').toLowerCase().includes('reconfigure');
  const isFortify = sourcePerm && (sourcePerm.oracleText || '').toLowerCase().includes('fortify');
  const label = isFortify ? 'Fortify' : isReconfigure ? 'Reconfigure' : 'Equip';
  const btnClass = isFortify ? 'fortify-btn' : isReconfigure ? 'reconfigure-btn' : 'equip-btn';
  const activeClass = currentTargetId ? ` ${btnClass}-active` : '';
  const targetPerm = currentTargetId ? Battlefield.getPermById(currentTargetId) : null;
  const targetLabel = targetPerm ? (targetPerm.label ? targetPerm.name + ' ' + targetPerm.label : targetPerm.name) : null;
  const titleText = targetLabel ? label + ': ' + targetLabel : 'Attach to a ' + (isFortify ? 'land' : 'creature');
  return `<button class="ts-action-btn configure ${btnClass}${activeClass}" onclick="event.stopPropagation(); openEquipModal('${escapeAttr(permId)}', null, null)" title="${escapeAttr(titleText)}">${escapeHtml(label)}</button>`
    + (currentTargetId ? `<button class="ts-action-btn remove-mutate-btn" onclick="event.stopPropagation(); clearEquipTarget('${escapeAttr(permId)}')" title="Unattach">${uiIcon('close')}</button>` : '');
}

/* Imprint button on the timestamp panel: adds cards to exile tagged exiledWithId = this permanent. */
function renderImprintButton(permId) {
  const perm = Battlefield.getPermById(permId);
  if (!perm) return '';
  const imprinted = _getImprintedExileEntries(permId);
  const n = imprinted.length;
  let label, title;
  if (n === 0) { label = 'Imprint'; title = 'Imprint a card'; }
  else if (n === 1) { label = 'Imprint'; title = 'Imprinted: ' + (imprinted[0].card?.name || 'card'); }
  else { label = 'Imprint (' + n + ')'; title = imprinted.map(e => e.card?.name || 'card').join(', '); }
  const activeClass = n > 0 ? ' imprint-btn-active' : '';
  const removeBtn = n > 0
    ? `<button class="ts-action-btn remove-mutate-btn" onclick="event.stopPropagation(); clearImprintTargets('${escapeAttr(permId)}')" title="Remove imprinted card${n > 1 ? 's' : ''}">${uiIcon('close')}</button>`
    : '';
  return `<button class="ts-action-btn configure imprint-btn${activeClass}" onclick="event.stopPropagation(); openImprintModal('${escapeAttr(permId)}')" title="${escapeAttr(title)}">${escapeHtml(label)}</button>${removeBtn}`;
}

function clearImprintTargets(permId) {
  for (const entry of _getImprintedExileEntries(permId)) Battlefield.removeFromExile(entry.id);
  _evalAndRender();
}

let _imprintModalPermId = null;
let _imprintScryfallResults = [];

function openImprintModal(permId) {
  _imprintModalPermId = permId;
  const perm = Battlefield.getPermById(permId);
  if (!perm) return;
  const overlay = _createModalOverlay('imprint-modal-overlay', closeImprintModal);
  const permName = perm.label ? perm.name + ' ' + perm.label : perm.name;
  overlay.innerHTML = _modalShell({
    title: escapeHtml('Imprint — ' + permName),
    closeFn: 'closeImprintModal',
    body: `
      <div class="modal-section-title">Search for a card to imprint:</div>
      <div class="modal-search-bar">
        <input type="text" id="imprint-search-input" placeholder="Search for a card…" autocomplete="off">
      </div>
      <div class="modal-search-results" id="imprint-search-results"></div>
      <div class="graveyard-divider"></div>
      <div class="modal-section-title">Currently imprinted:</div>
      <div id="imprint-current-list">${_renderImprintCurrentList(permId)}</div>`,
    footer: `<button class="btn btn-sm" onclick="closeImprintModal()">Close</button>`,
  });
  document.body.appendChild(overlay);

  _bindScryfallSearch('imprint-search-input', 'imprint-search-results', cards => {
    _imprintScryfallResults = cards;
    _renderImprintSearchResults(cards);
  });
}

function _renderImprintSearchResults(cards) {
  const container = document.getElementById('imprint-search-results');
  if (!container) return;
  if (!cards || !cards.length) { container.innerHTML = '<div class="search-empty">No results</div>'; return; }
  container.innerHTML = cards.slice(0, 20).map((card, i) => {
    const imgUrl = card.image_uris?.small || card.card_faces?.[0]?.image_uris?.small || '';
    return `<div class="modal-perm-item" onclick="imprintAddCard(${i})">
      ${imgUrl ? `<img src="${imgUrl}" alt="" onerror="this.style.display='none'">` : ''}
      <div class="perm-info">
        <div class="perm-name">${escapeHtml(card.name)}</div>
        <div class="perm-type">${escapeHtml(card.type_line || '')}</div>
      </div>
    </div>`;
  }).join('');
}

function _renderImprintCurrentList(permId) {
  const imprinted = _getImprintedExileEntries(permId);
  if (!imprinted.length) return '<div class="exile-empty-msg">No cards currently imprinted.</div>';
  return imprinted.map(entry => {
    const card = entry.card;
    const imgUrl = card.image_uris?.small || card.card_faces?.[0]?.image_uris?.small || '';
    return `<div class="modal-perm-item">
      ${imgUrl ? `<img src="${imgUrl}" alt="" onerror="this.style.display='none'">` : ''}
      <div class="perm-info">
        <div class="perm-name">${escapeHtml(card.name || '')}</div>
        <div class="perm-type">${escapeHtml(card.type_line || '')}</div>
      </div>
      <button class="exile-remove-btn" onclick="imprintRemoveEntry('${escapeAttr(entry.id)}')" title="Remove">${uiIcon('close')}</button>
    </div>`;
  }).join('');
}

function imprintAddCard(idx) {
  const card = _imprintScryfallResults[idx];
  if (!card || !_imprintModalPermId) return;
  const perm = Battlefield.getPermById(_imprintModalPermId);
  Battlefield.addToExile(card, {
    owner: perm?.controller || perm?.owner || Battlefield.activePlayerId,
    exiledWithId: _imprintModalPermId,
  });
  renderAll();
  const listEl = document.getElementById('imprint-current-list');
  if (listEl) listEl.innerHTML = _renderImprintCurrentList(_imprintModalPermId);
  _clearModalSearch('imprint-search-input', 'imprint-search-results');
}

function imprintRemoveEntry(entryId) {
  Battlefield.removeFromExile(entryId);
  renderAll();
  if (_imprintModalPermId) {
    const listEl = document.getElementById('imprint-current-list');
    if (listEl) listEl.innerHTML = _renderImprintCurrentList(_imprintModalPermId);
  }
}

function closeImprintModal() {
  document.getElementById('imprint-modal-overlay')?.remove();
  _imprintModalPermId = null;
  _imprintScryfallResults = [];
}

/* "Linked card" button on the timestamp row of a permanent or fired ability that reads values off cards in no
   zone the site shows (perm._linkedCardSlot). Like Imprint, but the cards are kept on the permanent, not in exile. */
function renderLinkedCardButton(permId) {
  const perm = Battlefield.getPermById(permId);
  if (!perm || !perm._linkedCardSlot) return '';
  const cards = perm.linkedCards || [];
  const slot = perm._linkedCardSlot;
  const label = cards.length > 1 ? 'Linked cards (' + cards.length + ')' : 'Linked card';
  const title = cards.length ? slot.label + ': ' + cards.map(c => c.name || 'card').join(', ') : slot.label + ': none yet';
  const removeBtn = cards.length
    ? `<button class="ts-action-btn remove-mutate-btn" onclick="event.stopPropagation(); clearLinkedCards('${escapeAttr(permId)}')" title="Remove linked card${cards.length > 1 ? 's' : ''}">${uiIcon('close')}</button>`
    : '';
  return `<button class="ts-action-btn configure imprint-btn${cards.length ? ' imprint-btn-active' : ''}" onclick="event.stopPropagation(); openLinkedCardModal('${escapeAttr(permId)}')" title="${escapeAttr(title)}">${escapeHtml(label)}</button>${removeBtn}`;
}

function clearLinkedCards(permId) {
  Battlefield.clearLinkedCards(permId);
  _evalAndRender();
}

let _linkedModalPermId = null;
let _linkedScryfallResults = [];

function openLinkedCardModal(permId) {
  const perm = Battlefield.getPermById(permId);
  if (!perm || !perm._linkedCardSlot) return;
  _linkedModalPermId = permId;
  const slot = perm._linkedCardSlot;
  const overlay = _createModalOverlay('linked-card-modal-overlay', closeLinkedCardModal);
  const permName = perm.label ? perm.name + ' ' + perm.label : perm.name;
  overlay.innerHTML = _modalShell({
    title: escapeHtml(slot.label + ' — ' + permName),
    closeFn: 'closeLinkedCardModal',
    body: `
      <div class="modal-section-title">${slot.max === 1 ? 'Search for the card:' : 'Search for a card to add:'}</div>
      <div class="modal-search-bar">
        <input type="text" id="linked-search-input" placeholder="Search for a card…" autocomplete="off">
      </div>
      <div class="modal-search-results" id="linked-search-results"></div>
      <div class="graveyard-divider"></div>
      <div class="modal-section-title">${escapeHtml(slot.label)}:</div>
      <div id="linked-current-list">${_renderLinkedCurrentList(permId)}</div>`,
    footer: `<button class="btn btn-sm" onclick="closeLinkedCardModal()">Close</button>`,
  });
  document.body.appendChild(overlay);

  _bindScryfallSearch('linked-search-input', 'linked-search-results', cards => {
    _linkedScryfallResults = cards;
    const container = document.getElementById('linked-search-results');
    if (!container) return;
    container.innerHTML = cards.length
      ? cards.slice(0, 20).map((card, i) => _renderLinkedCardItem(card, `onclick="linkedAddCard(${i})"`, '')).join('')
      : '<div class="search-empty">No results</div>';
  });
}

function _renderLinkedCardItem(card, attrs, trailing) {
  const imgUrl = card.image_uris?.small || card.card_faces?.[0]?.image_uris?.small || '';
  const pt = card.power !== undefined && card.toughness !== undefined ? ' — ' + card.power + '/' + card.toughness : '';
  return `<div class="modal-perm-item" ${attrs}>
    ${imgUrl ? `<img src="${imgUrl}" alt="" onerror="this.style.display='none'">` : ''}
    <div class="perm-info">
      <div class="perm-name">${escapeHtml(card.name || '')}</div>
      <div class="perm-type">${escapeHtml((card.type_line || '') + pt)}</div>
    </div>${trailing}
  </div>`;
}

function _renderLinkedCurrentList(permId) {
  const perm = Battlefield.getPermById(permId);
  const cards = (perm && perm.linkedCards) || [];
  if (!cards.length) return '<div class="exile-empty-msg">No card linked yet.</div>';
  return cards.map((card, i) => _renderLinkedCardItem(card, '',
    `<button class="exile-remove-btn" onclick="linkedRemoveCard(${i})" title="Remove">${uiIcon('close')}</button>`)).join('');
}

function _refreshLinkedModal() {
  _evalAndRender();
  const listEl = document.getElementById('linked-current-list');
  if (listEl && _linkedModalPermId) listEl.innerHTML = _renderLinkedCurrentList(_linkedModalPermId);
}

function linkedAddCard(idx) {
  const card = _linkedScryfallResults[idx];
  if (!card || !_linkedModalPermId) return;
  Battlefield.addLinkedCard(_linkedModalPermId, card);
  _refreshLinkedModal();
  _clearModalSearch('linked-search-input', 'linked-search-results');
}

function linkedRemoveCard(idx) {
  if (!_linkedModalPermId) return;
  Battlefield.removeLinkedCard(_linkedModalPermId, idx);
  _refreshLinkedModal();
}

function closeLinkedCardModal() {
  document.getElementById('linked-card-modal-overlay')?.remove();
  _linkedModalPermId = null;
  _linkedScryfallResults = [];
}

function clearEquipTarget(permId) {
  Battlefield.setTarget(permId, null);
  const synth = Battlefield.effects.find(e => e.sourceId === permId && e._isEquipTargetEff);
  if (synth) synth.targetId = null;
  const pseudo = Battlefield.permanents.find(p => p._isEquipEffect && p._equipSourceId === permId);
  if (pseudo) Battlefield.removePermanent(pseudo.id);
  _evalAndRender();
}

let _equipModalPermId = null;
let _equipModalAbilityIdx = null;
let _equipSelectedTargetId = null;

function openEquipModal(permId, abilityIdx, ability) {
  _equipModalPermId = permId;

  const perm = Battlefield.getPermById(permId);
  if (!perm) return;

  // The list and the CR 704.5p block come from getEquipCandidates (cards-targeting.js); with abilityIdx
  // null it is the source's first Equip / Reconfigure / Fortify ability.
  const equip = getEquipCandidates(permId, abilityIdx);
  if (equip.blocked) return _showSBAToast(equip.blocked);
  if (abilityIdx === null && equip.ability) {
    abilityIdx = equip.ability.index;
    ability = equip.ability;
  }
  _equipModalAbilityIdx = abilityIdx;
  const finalStates = Battlefield.getAllFinalStates();
  const isFortify = equip.isFortify;
  const isReconfigure = equip.isReconfigure;
  const currentTargetId = equip.currentTarget || '';
  _equipSelectedTargetId = currentTargetId || null;
  const validTargets = equip.candidates.map(c => c.perm);

  const overlay = _createModalOverlay('equip-modal-overlay', closeEquipModal);

  const renderTarget = (t) => _renderPermItem(t, finalStates, {
    onClick: `selectEquipTarget('${escapeAttr(t.id)}', this)`,
    selectedId: currentTargetId,
    selectedClass: 'bestow-target-selected',
  });

  const targetsHtml = validTargets.length === 0
    ? '<div class="dim" style="padding:8px 0">No valid targets on the battlefield.</div>'
    : `<div class="modal-perm-list">${validTargets.map(renderTarget).join('')}</div>`;

  const actionLabel = isFortify ? 'Fortify' : isReconfigure ? 'Reconfigure' : 'Equip';
  const permDisplayName = perm.label ? perm.name + ' ' + perm.label : perm.name;
  const walker = /\bplaneswalker\b/i.test(equip.targetWords || ''), creature = /\bcreature\b/i.test(equip.targetWords || '');
  const targetTypeLabel = isFortify ? 'Land' : walker ? (creature ? 'Creature or Planeswalker' : 'Planeswalker') : 'Creature';

  const unattachBtn = currentTargetId
    ? '<button class="btn btn-sm" style="color:var(--red)" onclick="unattachEquipFromModal()">Unattach</button>'
    : '';

  overlay.innerHTML = _modalShell({
    title: escapeHtml(actionLabel + ' — ' + permDisplayName),
    closeFn: 'closeEquipModal',
    body: `
      <div class="modal-section-title">Select ${targetTypeLabel} to Attach To</div>
      ${targetsHtml}`,
    footer: `
      <button class="btn btn-sm" onclick="closeEquipModal()">Cancel</button>
      ${unattachBtn}
      <button class="btn-accent" onclick="applyEquipModal()">Apply ${escapeHtml(actionLabel)}</button>`,
  });

  document.body.appendChild(overlay);
}

function selectEquipTarget(targetId, el) {
  _equipSelectedTargetId = targetId;
  _selectOneOf('equip-modal-overlay', el, 'bestow-target-selected');
}

function closeEquipModal() {
  document.getElementById('equip-modal-overlay')?.remove();
  _equipModalPermId = null;
  _equipModalAbilityIdx = null;
  _equipSelectedTargetId = null;
}

function applyEquipModal() {
  if (!_equipSelectedTargetId) return alert('Please select a target.');
  const permId = _equipModalPermId;
  const abilityIdx = _equipModalAbilityIdx;
  const perm = Battlefield.getPermById(permId);
  if (!perm) { closeEquipModal(); return; }

  // Shared with board restore via Battlefield
  Battlefield.applyEquipAttachment(permId, abilityIdx, _equipSelectedTargetId);

  closeEquipModal();
  _evalAndRender();
}

function unattachEquipFromModal() {
  const permId = _equipModalPermId;
  if (!permId) { closeEquipModal(); return; }
  Battlefield.setTarget(permId, null);
  const synth = Battlefield.effects.find(e => e.sourceId === permId && e._isEquipTargetEff);
  if (synth) synth.targetId = null;
  const pseudo = Battlefield.permanents.find(p => p._isEquipEffect && p._equipSourceId === permId);
  if (pseudo) Battlefield.removePermanent(pseudo.id);
  closeEquipModal();
  _evalAndRender();
}
