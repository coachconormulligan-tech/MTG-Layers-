/* ui-choices.js — what a card asks, on a phone.

   In the list of cards (ui-timestamp.js) every card has its target lists, modes and choices beside its name. On a phone that list is
   another view, so the card's own menu offers them, and a list comes up from the foot of the screen with the cards in it. A spell just
   cast or an ability just fired asks at once, one thing after another. No rule is decided here: everything is read off the card's row
   in that list, and choosing sets the row's own <select> and runs its onchange. */

/* [KEY: CHOICES] */
const _choiceRow = (permId) => document.querySelector(`.ts-item[data-id="${CSS.escape(permId)}"]`);
const _choiceLists = (permId) => [...(_choiceRow(permId)?.querySelectorAll('select.ts-target-select, select.chosen-color-select') || [])].filter(s => [...s.options].some(o => o.value) || s.value);

/* A list by its onchange text, which names the card and the slot and outlives a re-render. */
const _choiceList = (permId, list) => _choiceLists(permId).find(s => s.getAttribute('onchange') === list);

/* What a list is for ("Target 2", "Color"), and what is chosen in it. */
function _choiceOf(sel) {
  const row = sel.closest('.chosen-color-row'), own = row && row.querySelector('.cda-label');
  const blank = [...sel.options].find(o => !o.value);
  const words = (own ? own.textContent.replace(/:$/, '') : blank ? blank.textContent.replace(/…$/, '') : 'Target').trim();
  const chosen = sel.value ? sel.options[sel.selectedIndex].textContent.trim() : '';
  // (A mode's list has the mode's words after "Target".)
  const m = /^((?:Target|Choose)(?: \d+)?) \((.+)\)$/.exec(words);
  const name = words === 'Unattach' ? 'Attached to' : m ? m[1] : words;
  return { name, about: m ? (sel.title || m[2]) : row ? own.title : '', chosen: chosen.replace(new RegExp('^' + name.replace(/[^\w -]/g, '') + ':? ', 'i'), ''),
    clear: words === 'Unattach' ? 'Unattach' : 'None', optional: words === 'And' || /^Paired with/.test(words) };
}

function _choiceLabel(c) {
  if (c.chosen) return c.name === 'Choose' ? 'Chosen' : c.name === 'Copy' ? 'Copies' : c.name;
  if (/^Target \d+$/.test(c.name)) return 'Choose target ' + c.name.slice(7);
  if (/^Choose/.test(c.name)) return c.about ? c.name : 'Choose a card';
  if (c.name === 'Copy') return 'Choose what it copies';
  if (c.name === 'Paired with') return 'Pair with…';
  if (c.name === 'And') return 'Another color';
  return `Choose ${/^[aeiou]/i.test(c.name) ? 'an' : 'a'} ${c.name.toLowerCase()}`;
}

/* The items of a card's menu for what its row asks; `open`: something still waits for an answer. */
function phoneChoiceItems(permId) {
  const row = isPhoneLayout() && _choiceRow(permId), p = Battlefield.getPermById(permId);
  if (!row || !p) return { items: [], open: false };
  const items = [];
  let open = false;
  if (row.querySelector('.modal-mode-btn')) {
    const none = _noModePicked(p);
    open = open || none;
    items.push({ label: none ? 'Choose a mode' : 'Modes', hint: none ? '' : row.querySelector('.modal-mode-btn').textContent.replace(/^Modes: /, ''), run: () => openModalModePopup(permId) });
  }
  let blankTarget = false;
  for (const sel of _choiceLists(permId)) {
    const c = _choiceOf(sel), list = sel.getAttribute('onchange');
    if (!c.chosen && /^(?:Target|Choose) \d+$/.test(c.name)) {   // ("Up to six targets": one more at a time.)
      if (blankTarget && !c.about) continue;
      blankTarget = true;
    }
    if (!c.chosen && !c.optional) open = true;
    items.push({ label: _choiceLabel(c), hint: c.chosen || (c.about === _choiceLabel(c) ? '' : c.about), wide: true, run: () => openChoiceList(permId, list) });
  }
  if (p.hasXValue && !p.isFaceDown) items.push({ label: 'X', hint: p.xValue == null ? 'Not chosen' : String(p.xValue), run: () => openXValuePopup(p) });
  for (const q of Battlefield.questionsOf(permId, Battlefield.getAllFinalStates().get(permId))) {
    const label = q.label.replace(/^Opponent #(\d)/, (m, n) => (Battlefield.players.filter(pl => pl.id !== p.controller)[n - 1] || { name: m }).name);
    items.push({ label, toggle: !!p['additionalCostPaid' + (q.slot > 1 ? q.slot : '')], words: ['Yes', 'No'], run: () => toggleAdditionalCostPaid(permId, q.slot) });
  }
  // (A permanent's other buttons are in its menu already.)
  const names = { Edit: 'Edit text change', Exchange: 'Exchange control', Copy: 'Choose what it copies' };
  const isSpell = p.isManualEffect || p.isSpell;
  row.querySelectorAll('.ts-actions .configure').forEach(btn => {
    if (!isSpell && !btn.classList.contains('imprint-btn')) return;
    const label = btn.textContent.trim();
    items.push({ label: names[label] || label, run: () => btn.click() });
  });
  // What is typed is typed in the row itself.
  const box = [...row.querySelectorAll('input')].find(i => !/^setXValue/.test(i.getAttribute('onchange') || ''));
  if (box) {
    const what = p.needsChosenCardName ? 'Choose a card name' : p.needsChosenCreatureType ? 'Choose a creature type' : 'Type a number';
    items.push({ label: what, hint: box.value, run: () => {
      setTimestampMode('list', true);
      showPhoneView('timestamps');
      const now = _choiceRow(permId);
      if (!now) return;
      scrollInside(document.getElementById('timestamp-list'), now, 'center');
      [...now.querySelectorAll('input')].find(i => !/^setXValue/.test(i.getAttribute('onchange') || ''))?.focus({ preventScroll: true });
    } });
  }
  if (items.length) items.push({ sep: true });
  return { items, open };
}

/* A modal spell none of whose modes is picked yet. */
function _noModePicked(p) {
  if (!p.isModalSpell || !(p.modalModeTexts || []).length) return false;
  if (p.modalRepeatable && p.modalModeCounts) return ![...Object.values(p.modalModeCounts), ...Object.values(p._unparseableCounts || {})].some(n => n > 0);
  return !Battlefield.effects.some(e => e.sourceId === p.id && e.modalModeIndex !== undefined && !e.disabled) && !(p._unparseableActive && p._unparseableActive.size);
}

function _pickedModes(p) {
  const on = new Set(Battlefield.effects.filter(e => e.sourceId === p.id && e.modalModeIndex !== undefined && !e.disabled).map(e => e.modalModeIndex));
  return (p.modalModeTexts || []).filter((t, i) => on.has(i)).join('\n');
}

/* One list, as cards to press. `asking`: the lists already offered, when a spell or ability is asking for them in turn. */
function openChoiceList(permId, list, asking) {
  const p = Battlefield.getPermById(permId), first = _choiceList(permId, list);
  if (!p || !first) return;
  const { name, about } = _choiceOf(first);
  const whose = p.name + (p.label ? ' ' + p.label : '');
  const words = p.isModalSpell ? _pickedModes(p) : p.abilityFullText || p.originalOracleText || p.oracleText || '';
  const text = about || (p.isManualEffect || p.isSpell ? _abilityFullTextShown(words, p.abilitySourceId || permId) : '');
  _openMenu({
    title: /^Target/.test(name) ? `${name} for ${whose}` : name === 'Copy' ? `What ${whose} copies` : `${whose}: ${name.charAt(0).toLowerCase()}${name.slice(1)}`,
    head: text ? `<div class="card-menu-text">${symbolsHtml(escapeHtml(text))}</div>` : '', x: 0, y: 0, blur: true,
    build: () => {
      const sel = _choiceList(permId, list);
      if (!sel) return [];
      const states = Battlefield.getAllFinalStates(), now = _choiceOf(sel);
      const items = [...sel.options].filter(o => o.value && !o.disabled).map(o => Object.assign(
        { label: capitalizeFirst(o.textContent.trim()), on: o.value === sel.value, run: () => _choose(permId, list, o.value, asking) }, _choiceCard(o.value, states, o.textContent)));
      if (now.chosen && [...sel.options].some(o => !o.value)) items.push({ sep: true }, { label: now.clear, run: () => _choose(permId, list, '', null) });
      else if (asking?.length) items.push({ sep: true }, { label: /\d$/.test(name) ? 'No more' : 'Not now', run: () => {} });
      return items;
    },
  });
}

/* The picture and the state of the card an option names. */
function _choiceCard(value, states, said) {
  const key = _pickKeyOf(value), ref = zoneRef(key), perm = ref ? null : Battlefield.getPermById(key);
  if (ref) {
    const face = ref.card.image_uris ? ref.card : (ref.card.card_faces || [])[0] || {};
    return { img: (face.image_uris || {}).small || '', hint: said.includes(ref.zone) ? '' : _zoneName(ref.zone), wide: true };
  }
  if (!perm) return {};
  const fs = states.get(perm.id);
  const line = document.createElement('span');
  if (fs) line.innerHTML = _buildTypeLineHtml(fs);
  const pt = fs && fs.types.includes('Creature') && fs.power != null ? `${fs.power}/${fs.toughness} ` : '';
  return { img: pictureOf(perm, fs) || '', hint: pt + line.textContent.trim(), wide: true };
}

function _choose(permId, list, value, asking) {
  const sel = _choiceList(permId, list);
  if (!sel) return;
  sel.value = value;
  sel.dispatchEvent(new Event('change', { bubbles: true }));
  afterRender(() => {
    const note = Battlefield.attachNote(permId) || Battlefield.faceNote(permId);
    if (value && note) _showSBAToast(note);
    if (asking && _askNext(permId, [...asking, list])) return;
    // The board shows what came of it.
    if (value && _phoneView === 'board') bringToCard(document.querySelector(`#battlefield .bf-card[data-id="${CSS.escape(_pickKeyOf(value))}"]`));
  });
}

/* A spell just cast or an ability just fired: ask for its modes, its X, and then each target, on a phone (elsewhere they are in view). */
function askChoices(permId, cast) { if (isPhoneLayout()) afterRender(() => _askNext(permId, [], cast)); }

function _askNext(permId, asked, cast) {
  const p = Battlefield.getPermById(permId);
  if (!p || document.body.classList.contains('landing-active')) return false;
  if (_visibleOverlays().length) return false;   // (one thing at a time)
  closeCardMenu();
  // (The first mode is on until another is picked: a spell just cast asks which.)
  if (cast ? p.isModalSpell && (p.modalModeTexts || []).length : !asked.length && _noModePicked(p)) { openModalModePopup(permId); return true; }
  if (!asked.length && p.isSpell && p.hasXValue && p.xValue == null) { openXValuePopup(p); return true; }
  const next = _choiceLists(permId).find(s => {
    const c = _choiceOf(s);
    return !c.chosen && !c.optional && !asked.includes(s.getAttribute('onchange'));
  });
  if (!next) return false;
  openChoiceList(permId, next.getAttribute('onchange'), asked);
  return true;
}

/* A spell or ability that waits for its target says so on its card. */
function markMissingTargets() {
  document.querySelectorAll('#battlefield .bf-card-spell').forEach(card => {
    const badge = card.querySelector('.bf-card-mark[data-kind]');
    const lists = badge ? _choiceLists(card.dataset.id).filter(s => s.classList.contains('ts-target-select')) : [];
    if (lists.length && lists.every(s => !s.value && /^Target/.test(_choiceOf(s).name))) badge.textContent = 'No target';
  });
}
/* [END: CHOICES] */
