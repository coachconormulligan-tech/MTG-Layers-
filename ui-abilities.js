/* --- Triggered / Activated Ability Handlers --- */

const _COLOR_WORDS = { W: 'white', U: 'blue', B: 'black', R: 'red', G: 'green' };

function _colorWord(code) { return _COLOR_WORDS[code] || code.toLowerCase(); }

function _evaluateAndRender() { Battlefield.evaluate(); renderAll(); }

/* The controls that only tell the board something: each is the method of Battlefield with the same name, then the board is drawn. A list's first
   line ('') is no choice, null. */
const BOARD_CONTROLS = [
  'clearLinkedCards', 'removeBestow', 'removeMutate', 'removePermanent', 'setAttackingPlayer', 'setBlockedAttacker', 'setCDAValue',
  'setChosenAbilities', 'setChosenCardType', 'setChosenColor', 'setChosenForm', 'setChosenLandType', 'setChosenOption', 'setChosenParity',
  'setChosenPlayer', 'setChosenSide', 'setEnchantedPlayer', 'setModalModeTarget', 'setMultiTarget', 'setPaired', 'setRefPerm', 'setRingBearer',
  'setRollResult', 'setSlottedTarget', 'setTargetOpponent', 'setTargetPlayer', 'setTimesAttacked', 'setZoneCardPick'];
for (const name of BOARD_CONTROLS) globalThis[name] = (...args) => { Battlefield[name](...args.map(a => a === '' ? null : a)); _evaluateAndRender(); };

/* The pop-up overlay with this id (made on first use), shown; a click on its backdrop calls close
   (default: hide it). */
function _showPopupOverlay(id, close) {
  let overlay = document.getElementById(id);
  if (!overlay) {
    overlay = document.createElement('div');
    overlay.id = id;
    overlay.className = 'modal-overlay';
    document.body.appendChild(overlay);
  }
  overlay.onclick = (e) => { if (e.target === overlay) (close || (() => { overlay.style.display = 'none'; }))(); };
  overlay.style.display = 'flex';
  return overlay;
}

/* Why the rules would not have this ability used now ('' if they would): the permanent does not have it yet, something stops it, or it was used as
   often as it can be this turn. It is fired all the same (saidAgainst). `by`: the player who activates it, when asked. */
function _firedAgainst(sourceId, ab, limit, count, by) {
  return Battlefield.againstRules(sourceId, 'ability', ab.index, by)
    || (limit != null && count >= limit ? `this ability can be used only ${limit === 1 ? 'once' : limit === 2 ? 'twice' : limit + ' times'} each turn` : '');
}

/* What a permanent has now of its triggered or activated abilities, by the index it was listed at; null if it has no such one. */
function _abilityNow(permId, abilityIdx, isTrigger) {
  const fState = Battlefield.getAllFinalStates().get(permId);
  if (!fState) return null;
  return (isTrigger ? Battlefield.triggersOf(permId, fState.abilities) : Battlefield.extractActivatedAbilities(fState.abilities || [])).find(a => a.index === abilityIdx) || null;
}

/* Fire a triggered ability: put a pseudo-permanent for it in the timeline. */
function fireTriggeredAbility(permId, abilityIdx) {
  const states = Battlefield.getAllFinalStates(), t = _abilityNow(permId, abilityIdx, true);
  if (!t) return;
  // Renown: the Renowned trait, no pseudo-permanent (as Monstrosity below).
  if (t.isRenown) { Battlefield.fire(permId, t, true); _evaluateAndRender(); return; }
  // CR 603.4: an "if …" right after the trigger's condition that the board shows is not true. (One it does not show is asked on the fired
  // ability's row.)
  const cond = triggerIf(permId, t.fullText, states);
  if (cond?.holds === false) {
    _showSBAToast(`This ability triggers only if ${_replaceYouControl(cond.words, permId)}.`);
    return;
  }
  saidAgainst(_firedAgainst(permId, t, t.triggerLimit, Battlefield.getTriggerCount(permId, abilityIdx)));
  // "Choose two —", "choose one or more —" (Black Market Connections): fired once, and asked for all its modes at once.
  if (t.severalText) _finishFire(Battlefield.fire(permId, t, true, t.severalText, states));
  else _askAndFire(permId, t, true, states);
}

/* Fire an activated ability: the same. `by`: the player who activates it, once asked. */
function fireActivatedAbility(permId, abilityIdx, by) {
  const states = Battlefield.getAllFinalStates(), a = _abilityNow(permId, abilityIdx, false);
  if (!a) return;
  // "Any player may activate this ability": who does is asked where it matters.
  const who = getActivators(permId, a.fullText, states);
  if (who?.ask && !by) {
    _askOption('Who activates it?', a.fullText, permId, Battlefield.players.map(pl => who.players.includes(pl) ? pl.name : null),
      (i) => fireActivatedAbility(permId, abilityIdx, Battlefield.players[i].id));
    return;
  }
  saidAgainst(_firedAgainst(permId, a, a.activateLimit, Battlefield.getActivateCount(permId, abilityIdx), by));
  // Monstrosity: the Monstrous trait (the +1/+1 counters stay the player's). Crew and Saddle: the trait and a row of their own.
  if (a.isMonstrosity || a.isCrew || a.isSaddle) { Battlefield.fire(permId, a, false); _evaluateAndRender(); }
  else if (a.isEquip || a.isReconfigure || a.isFortify) openEquipModal(permId, abilityIdx, a);
  else _askAndFire(permId, a, false, states, by);
}

/* Asks what an ability leaves to choose as it is fired (its mode, a color, how a vote went), and fires it as it then reads. */
function _askAndFire(permId, ab, isTrigger, states, by) {
  const fire = (text, now = states) => _finishFire(Battlefield.fire(permId, ab, isTrigger, text, now, by));
  const askColor = (withColor, then) => openColorChoicePopup(ab.fullText, (chosen) => then(withColor(_colorWord(chosen))));
  // "…, choose one —" with "• …" modes (Bill Ferny): that one is fired.
  if (ab.options?.length >= 2) {
    _askOption('Choose one', ab.fullText, permId, ab.optionLabels || ab.options, (i) => {
      const text = ab.options[i], now = Battlefield.getAllFinalStates();
      // "…gains protection from colorless or from the color of your choice" (Giver of Runes): the second still needs its color.
      const withColor = !isTrigger && _colorQuestion(text);
      if (withColor) askColor(withColor, (said) => fire(said, now)); else fire(text, now);
      if (_abilityPopupPermId) _updateAbilityPopupContent();   // (the pop-up it was opened from)
    });
    return;
  }
  const withColor = _colorQuestion(ab.effectText), vote = parseVoteOptions(ab.effectText);
  // A vote decides the effect (Council Guardian): it is fired as it reads for the option(s) that won.
  if (vote?.decidedByMost) openVotePopup(ab.fullText, vote.options, (winners) => fire(resolveVoteText(ab.effectText, winners)));
  else if (withColor) askColor(withColor, fire);
  // "Protection from each of that spell's colors" (Opal Titan): the spell is not on the board, so its colors are asked.
  else if (isTrigger && _SPELL_COLORS_RE.test(ab.effectText)) openSpellColorsPopup(ab.fullText, (words) => fire(_writeSpellColors(ab.effectText, words)));
  else fire(ab.effectText);
}

/* After an ability is put in the timeline: re-render, and when its effect reads an X the player
   chooses (Mirror Entity's "{X}: … X/X", Primal Adversary's "pay {1}{G} any number of times") ask for
   X now: each activation has its own X. Closing the prompt leaves X as the letter, editable in the
   timestamp panel. */
function _finishFire(pseudo) {
  _evaluateAndRender();
  if (!pseudo) return;
  if (_noModePicked(pseudo)) { openModalModePopup(pseudo.id); return; }   // (then its X and its targets: applyModalModePopup)
  if (pseudo.hasXValue && pseudo.xValue == null) openXValuePopup(pseudo); else askChoices(pseudo.id);
}

/* A question on a pop-up of its own (id), over the one it was asked from: `said` is the ability it is about, `body` what is pressed. pick(e) is
   called with the pressed element that has a data-pick, and closes it unless it gives false. */
function _askPopup(id, title, said, body, pick) {
  const overlay = _showPopupOverlay(id);
  document.body.appendChild(overlay);
  overlay.innerHTML = `
    <div class="modal ability-popup">
      <div class="modal-header">
        <h3>${title}</h3>
        <button class="modal-close" aria-label="Close" onclick="this.closest('.modal-overlay').style.display='none'">${uiIcon('close')}</button>
      </div>
      <div class="modal-body">
        <div class="ability-ask">${escapeHtml(said || '')}</div>
        ${body}
      </div>
    </div>`;
  overlay.querySelector('.modal-body').onclick = (e) => {
    const on = e.target.closest('[data-pick]');
    if (!on || on.disabled) return;
    overlay.style.display = 'none';
    pick(on.dataset.pick);
  };
  return overlay;
}
const _askButton = (pick, words, more = '') => `<button class="ability-popup-fire-btn ability-ask-btn ${more}" data-pick="${pick}">${words}</button>`;

/* One of several (a mode, or who activates it); an option that is null can't be taken. */
function _askOption(title, fullText, permId, options, onPick) {
  _askPopup('activate-options-overlay', title, _abilityFullTextShown(fullText, permId),
    options.map((o, i) => o === null ? '' : _askButton(i, escapeHtml(capitalizeFirst(_replaceYouControl(o, permId))), 'ability-popup-activated-fire')).join(''), (i) => onPick(+i));
}

function openXValuePopup(pseudo) {
  const overlay = _askPopup('x-value-overlay', 'Choose X', _replaceYouControl(pseudo.abilityFullText || pseudo.originalOracleText || '', pseudo.abilitySourceId || pseudo.id),
    `<label class="ability-ask-x">X = <input type="number" min="0" step="1" inputmode="numeric"></label>${_askButton('', 'Confirm', 'ability-ask-confirm')}`, () => {
      setXValue(pseudo.id, input.value.trim());
      askChoices(pseudo.id);   // (its targets next)
    });
  const input = overlay.querySelector('input'), confirm = overlay.querySelector('[data-pick]');
  input.oninput = () => { confirm.disabled = !/^\d+$/.test(input.value.trim()); };
  input.oninput();
  input.onkeydown = (e) => { if (e.key === 'Enter') confirm.click(); else if (e.key === 'Escape') overlay.style.display = 'none'; };
  input.focus();
}

/* Several of a list, ticked: onConfirm receives them. changed(n) is told how many are, and the button. */
function _askTicks(id, title, said, note, values, onConfirm, changed) {
  const overlay = _askPopup(id, title, said, `${note}
    ${values.map(v => `<label class="ability-ask-tick"><input type="checkbox" value="${escapeAttr(v)}"> ${escapeHtml(capitalizeFirst(v))}</label>`).join('')}
    ${_askButton('', 'Confirm', 'vote-confirm-btn ability-ask-confirm')}`, () => onConfirm(ticked()));
  const ticked = () => [...overlay.querySelectorAll('input:checked')].map(cb => cb.value);
  if (changed) (overlay.querySelector('.modal-body').onchange = () => changed(ticked().length, overlay.querySelector('.vote-confirm-btn')))();
}

/* Vote result chooser: the option(s) of "each player votes for A, B, or C" with the most votes, several when they tied. */
function openVotePopup(promptText, options, onConfirm) {
  _askTicks('vote-choice-overlay', 'Vote result', promptText, '<div class="ability-ask-note">Select the option that got the most votes. Select more than one if they tied.</div>',
    options, onConfirm, (n, btn) => { btn.disabled = n === 0; btn.textContent = n > 1 ? 'Confirm tie' : 'Confirm'; });
}

/* The colors of a spell that is not on the board; none for a colorless spell. */
function openSpellColorsPopup(promptText, onConfirm) {
  _askTicks('spell-colors-overlay', 'Colors of the spell', promptText, '', ['White', 'Blue', 'Black', 'Red', 'Green'], onConfirm);
}

function openColorChoicePopup(promptText, onChoice) {
  _askPopup('color-choice-overlay', 'Choose a color', promptText, Object.entries(_COLOR_WORDS).map(([code, word]) => _askButton(code, capitalizeFirst(word))).join(''), onChoice);
}

/* A lore counter has just gone on (from `had` to `now`): a chapter with modes that it reaches triggers, so its mode is asked at once.
   Closed without a pick, the chapter can still be fired from the card's abilities. */
function askChapterMode(permId, had, now) {
  const fState = Battlefield.getAllFinalStates().get(permId);
  const t = fState && Battlefield.triggersOf(permId, fState.abilities).find(tr => tr.chapters && tr.chapters.some(n => n > had && n <= now));
  if (t) fireTriggeredAbility(permId, t.index);
}

/* Remove a triggered or activated ability pseudo-permanent from the timeline. */
function removeAbilityEffect(permId) {
  const p = Battlefield.permanents.find(pp => pp.id === permId);
  if (p?._isEquipEffect && p._equipSourceId) {
    // When the equip pseudo-perm is dismissed, also un-assign the attachment target
    const synth = Battlefield.effects.find(e => e.sourceId === p._equipSourceId && e._isEquipTargetEff);
    if (synth) synth.targetId = null;
  }
  Battlefield.removePermanent(permId);
  _evaluateAndRender();
}

/* Reset trigger counts for a new turn. */
function resetTriggerCounts() { Battlefield.resetTriggerCounts(); renderAll(); }

/* ---- Triggered / Activated Ability Popup ---- */
let _abilityPopupPermId = null;

function openAbilityPopup(permId) {
  _abilityPopupPermId = permId;
  _showPopupOverlay('ability-popup-overlay', closeAbilityPopup);
  _updateAbilityPopupContent();
}

/* An ability's whole text for a pop-up, each mode starting with a capital ("• This card gains indestructible …"). */
function _abilityFullTextShown(fullText, permId) {
  return _replaceYouControl(fullText, permId).replace(/(\u2022\s*)([a-z])/g, (_, dot, c) => dot + c.toUpperCase());
}

/* What a permanent can fire now: [{ ab, isTrigger, verb, count, limit, atLimit, off, run }], triggered abilities first. One used as often as it can be this
   turn, or that the permanent does not have yet, is fired all the same, with a word on why (_firedAgainst); off is one that would do nothing. */
function abilitiesToFire(permId) {
  const perm = Battlefield.getPermById(permId), fState = Battlefield.getAllFinalStates().get(permId);
  if (!perm || !fState) return [];
  const has = (trait) => (perm.traits || []).includes(trait);
  // (In the order they stand on the card, what it has gained among its own: cards-textbox.js.)
  const place = textBoxOrder(fState.abilities || [], fState.allPrintedAbilities, fState), at = (x) => { const i = place.indexOf(x.ab.index); return i < 0 ? 1e6 : i; };
  const all = [
    ...Battlefield.triggersOf(permId, fState.abilities).map(ab => {
      const count = Battlefield.getTriggerCount(permId, ab.index), limit = ab.triggerLimit;
      return { ab, isTrigger: true, verb: 'Trigger', count, limit, atLimit: limit !== null && count >= limit, off: ab.isRenown && has('Renowned') ? 'It is renowned already.' : '', run: () => fireTriggeredAbility(permId, ab.index) };
    }),
    ...Battlefield.extractActivatedAbilities(fState.abilities || []).map(ab => {
      const count = Battlefield.getActivateCount(permId, ab.index), limit = ab.activateLimit;
      const verb = ab.isCrew ? 'Crew' : ab.isSaddle ? 'Saddle' : ab.isReconfigure ? 'Reconfigure' : ab.isFortify ? 'Fortify' : ab.isEquip ? 'Equip' : 'Activate';
      return { ab, isTrigger: false, verb, count, limit, atLimit: limit !== null && count >= limit, off: ab.isMonstrosity && has('Monstrous') ? 'It is monstrous already.' : '', run: () => fireActivatedAbility(permId, ab.index) };
    }),
  ];
  return all.sort((a, b) => b.isTrigger - a.isTrigger || at(a) - at(b));
}

/* One row of the ability popup: its text, a count badge when limited, and the fire button. */
function _abilityPopupRow(permId, { ab, isTrigger, verb, count, limit, atLimit, off }) {
  const kind = isTrigger ? 'trigger' : 'activated';
  const limitBadge = limit !== null
    ? `<span class="ability-popup-limit${atLimit ? ' at-limit' : ''}">${count}/${limit}</span>`
    : '';
  return `<div class="ability-popup-row">
        <div class="ability-popup-text">
          ${limitBadge}
          <span class="ability-popup-ability-text">${symbolsHtml(escapeHtml(_abilityFullTextShown(ab.fullText, permId)))}</span>
        </div>
        <button class="ability-popup-fire-btn ability-popup-${kind}-fire${off ? ' disabled' : ''}"
          onclick="${isTrigger ? '_fireTriggeredFromPopup' : '_fireActivatedFromPopup'}('${escapeAttr(permId)}', ${ab.index})"
          ${off ? `disabled title="${escapeAttr(off)}"` : ''}>${verb}</button>
      </div>`;
}

function _updateAbilityPopupContent() {
  const permId = _abilityPopupPermId;
  if (!permId) return;
  const overlay = document.getElementById('ability-popup-overlay');
  if (!overlay) return;
  const perm = Battlefield.getPermById(permId);
  if (!perm) { closeAbilityPopup(); return; }

  const all = abilitiesToFire(permId);
  const section = (title, list) => list.length ? `<div class="ability-popup-section-label">${title}</div>` + list.map(a => _abilityPopupRow(permId, a)).join('') : '';
  const rowsHtml = section('Triggered abilities', all.filter(a => a.isTrigger)) + section('Activated abilities', all.filter(a => !a.isTrigger));

  overlay.innerHTML = `
    <div class="modal ability-popup">
      <div class="modal-header">
        <h3>${escapeHtml(perm.name)} — Abilities</h3>
        <button class="modal-close" aria-label="Close" onclick="closeAbilityPopup()">${uiIcon('close')}</button>
      </div>
      <div class="modal-body">
        <div class="ability-popup-rows">${rowsHtml}</div>
      </div>
      <div class="modal-footer">
        <button class="modal-popup-cancel-btn" onclick="closeAbilityPopup()">Close</button>
      </div>
    </div>`;
}

function _fireTriggeredFromPopup(permId, abilityIdx) { fireTriggeredAbility(permId, abilityIdx); closeAbilityPopup(); }

function _fireActivatedFromPopup(permId, abilityIdx) { fireActivatedAbility(permId, abilityIdx); closeAbilityPopup(); }

function closeAbilityPopup() {
  _abilityPopupPermId = null;
  const overlay = document.getElementById('ability-popup-overlay');
  if (overlay) overlay.style.display = 'none';
}

/* Render a summary line + button to open the modal mode selection popup. */
function renderModalModeToggles(sourceId) {
  const perm = Battlefield.getPermById(sourceId);
  if (!perm) return '';
  const limit = Battlefield.modalLimit(sourceId);
  const label = `Modes: ${Battlefield.modesTaken(Battlefield.modesPicked(sourceId), limit)}/${_modesMostWords(limit)}`;
  return `<div class="modal-mode-summary" onclick="event.stopPropagation()">
    <button class="ts-action-btn configure modal-mode-btn" onclick="event.stopPropagation(); openModalModePopup('${escapeAttr(sourceId)}')" title="Configure modes">${escapeHtml(label)}</button>
  </div>`;
}

/* ---- Modal Mode Selection Popup ---- */
let _modalModePopupPermId = null;
let _modalModeTempCounts = {};              // repeatable: temp counts while editing
let _modalModeTempActive = new Set();       // non-repeatable: temp active set while editing
let _modalModeUnparseableActive = new Set(); // selections that count toward N but have no game effect
let _modalModeUnparseableCounts = {};       // the same, repeatable

function openModalModePopup(permId) {
  _modalModePopupPermId = permId;
  const perm = Battlefield.getPermById(permId);
  if (!perm) return;
  const repeatable = !!perm.modalRepeatable;
  const effs = Battlefield.effects.filter(e => e.sourceId === permId && e.modalModeIndex !== undefined);

  // Initialize temp state from current state
  if (repeatable) {
    _modalModeTempCounts = {};
    _modalModeUnparseableCounts = {};
    if (perm.modalModeCounts) {
      for (const [k, v] of Object.entries(perm.modalModeCounts)) _modalModeTempCounts[parseInt(k)] = v;
    } else {
      for (const e of effs) {
        if (!e.disabled && _modalModeTempCounts[e.modalModeIndex] === undefined) _modalModeTempCounts[e.modalModeIndex] = 1;
      }
    }
    if (perm._unparseableCounts) {
      for (const [k, v] of Object.entries(perm._unparseableCounts)) _modalModeUnparseableCounts[parseInt(k)] = v;
    }
  } else {
    _modalModeTempActive = new Set();
    _modalModeUnparseableActive = new Set();
    for (const e of effs) {
      if (!e.disabled) _modalModeTempActive.add(e.modalModeIndex);
    }
    if (perm._unparseableActive) {
      for (const idx of perm._unparseableActive) _modalModeUnparseableActive.add(idx);
    }
  }

  // Build the shell once, then populate the inner content
  const overlay = _showPopupOverlay('modal-mode-overlay', closeModalModePopup);
  overlay.innerHTML = `
    <div class="modal modal-mode-popup">
      <div class="modal-header">
        <h3 id="modal-mode-title"></h3>
        <span class="modal-popup-count-badge" id="modal-mode-badge"></span>
        <button class="modal-close" aria-label="Close" onclick="closeModalModePopup()">${uiIcon('close')}</button>
      </div>
      <div class="modal-body">
        <div id="modal-mode-note"></div>
        <div class="modal-popup-modes" id="modal-mode-rows"></div>
      </div>
      <div class="modal-footer" id="modal-mode-footer"></div>
    </div>`;
  _updateModalModeContent();
}

/* The most a header lets one choose, as the count shows it. */
function _modesMostWords(limit) { return limit.budget || (limit.max === Infinity ? '\u221e' : limit.max); }
/* One mode and no more: a press on it is the whole choice. */
function _picksOneMode(perm, limit) { return limit.max === 1 && !limit.repeat && !limit.budget; }
/* What the pop-up has picked so far, { mode: times }. */
function _modesInPopup(repeatable) {
  const on = {};
  if (repeatable) for (const c of [_modalModeTempCounts, _modalModeUnparseableCounts]) for (const [m, n] of Object.entries(c)) if (n) on[m] = n;
  if (!repeatable) for (const m of [..._modalModeTempActive, ..._modalModeUnparseableActive]) on[m] = 1;
  return on;
}

/* A mode as the card prints it: with its own name, and a capital. */
function _modeSaid(text, perm) {
  const source = perm.abilitySourceId && Battlefield.getPermById(perm.abilitySourceId);
  return capitalizeFirst(_replaceThisCard(String(text || ''), source ? source.name : perm.abilitySourceId ? '' : perm.name));
}

function _updateModalModeContent() {
  const permId = _modalModePopupPermId;
  const perm = Battlefield.getPermById(permId);
  if (!perm) return;
  const limit = Battlefield.modalLimit(permId), repeatable = !!perm.modalRepeatable, isRadio = _picksOneMode(perm, limit);
  const modeTexts = (perm.modalModeTexts || []).map(t => _modeSaid(t, perm));
  const parsedModeIndices = new Set(
    Battlefield.effects.filter(e => e.sourceId === permId && e.modalModeIndex !== undefined).map(e => e.modalModeIndex));
  const taken = Battlefield.modesTaken(_modesInPopup(repeatable), limit), most = limit.budget || limit.max;
  const costOf = (m) => limit.budget ? limit.costs[m] || 1 : 1;

  const rows = modeTexts.map((text, modeIdx) => {
    const isParsed = parsedModeIndices.has(modeIdx);
    const said = (limit.budget ? `<span class="modal-popup-mode-cost">${symbolsHtml('{P}'.repeat(costOf(modeIdx)))}</span> ` : '') + symbolsHtml(escapeHtml(text))
      + (!isParsed ? ' <span class="modal-popup-unparsed-tag">(no game effect)</span>' : '');
    const canAdd = taken + costOf(modeIdx) <= most;

    if (repeatable) {
      const count = (isParsed ? _modalModeTempCounts : _modalModeUnparseableCounts)[modeIdx] ?? 0;
      return `<div class="modal-popup-mode ${!isParsed ? 'modal-popup-mode-unparsed' : ''}" title="${escapeAttr(text)}">
        <div class="modal-popup-mode-text">${said}</div>
        <div class="modal-popup-counter">
          <button class="modal-popup-counter-btn" aria-label="One less" ${count > 0 ? '' : 'disabled'} onclick="event.stopPropagation(); _modalModeAdjust(${modeIdx}, -1, ${!isParsed})">−</button>
          <span class="modal-popup-counter-val">${count}</span>
          <button class="modal-popup-counter-btn" aria-label="One more" ${canAdd ? '' : 'disabled'} onclick="event.stopPropagation(); _modalModeAdjust(${modeIdx}, 1, ${!isParsed})">+</button>
        </div>
      </div>`;
    }
    // Checkbox/radio for non-repeatable
    const isActive = isParsed ? _modalModeTempActive.has(modeIdx) : _modalModeUnparseableActive.has(modeIdx);
    return `<div class="modal-popup-mode ${!isParsed ? 'modal-popup-mode-unparsed' : ''} ${isActive ? 'modal-popup-mode-active' : ''}" title="${escapeAttr(text)}">
        <label class="modal-popup-mode-label">
          <input type="${isRadio ? 'radio' : 'checkbox'}" ${isRadio ? 'name="modal_popup_radio"' : ''} ${isActive ? 'checked' : ''} ${isRadio || isActive || canAdd ? '' : 'disabled'}
            ${isRadio ? 'onclick' : 'onchange'}="event.stopPropagation(); _modalModeToggle(${modeIdx}, this.checked, ${!isParsed}, ${isRadio})">
          <span class="modal-popup-mode-text">${said}</span>
        </label>
      </div>`;
  }).join('');

  // Update only the inner content (no overlay recreation = no flicker)
  const el = (id) => document.getElementById(id);
  // (The title is the count alone; what else the header says stands under it in the card's own words.)
  if (el('modal-mode-title')) el('modal-mode-title').innerHTML = symbolsHtml(escapeHtml(`${perm.name} — ${perm.isD20Spell ? 'Pick the d20 roll' : 'Choose ' + limit.words}`)) + (repeatable && !limit.note ? ' (may repeat)' : '');
  if (el('modal-mode-badge')) el('modal-mode-badge').textContent = `${taken}/${_modesMostWords(limit)}`;
  // ("If this spell was kicked, choose any number instead": answered here, as the choice hangs on it.)
  const slot = limit.instead && limit.instead.slot, paid = slot && !!perm['additionalCostPaid' + (slot > 1 ? slot : '')];
  if (el('modal-mode-note')) drawInto(el('modal-mode-note'), (limit.note ? `<p class="modal-popup-note">${symbolsHtml(escapeHtml(limit.note))}</p>` : '')
    + (slot ? `<button class="modal-popup-switch" role="switch" aria-checked="${paid}" onclick="_modalModeInstead(${slot}, ${!paid})"><span>${escapeHtml(perm['additionalCostLabel' + (slot > 1 ? slot : '')] || '')}</span>${SWITCH_HTML}</button>` : ''));
  if (el('modal-mode-rows')) drawInto(el('modal-mode-rows'), rows);
  // Apply is enabled whenever the minimum is met: the user can always confirm a valid selection.
  if (el('modal-mode-footer')) drawInto(el('modal-mode-footer'), (isRadio ? '' : `<button class="modal-popup-apply-btn" onclick="applyModalModePopup()" ${taken >= limit.min ? '' : 'disabled'}>Apply</button>`)
    + '<button class="modal-popup-cancel-btn" onclick="closeModalModePopup()">Cancel</button>');
}

/* The header's "if" answered in the pop-up: what no longer fits is no longer picked. */
function _modalModeInstead(slot, paid) {
  const permId = _modalModePopupPermId;
  Battlefield.setAdditionalCostPaid(permId, paid, slot);
  const { max } = Battlefield.modalLimit(permId);
  while (_modalModeTempActive.size + _modalModeUnparseableActive.size > max) {
    const pool = _modalModeUnparseableActive.size ? _modalModeUnparseableActive : _modalModeTempActive;
    pool.delete([...pool].pop());
  }
  _updateModalModeContent();
  renderAll();
}

function _modalModeAdjust(modeIdx, delta, isUnparseable) {
  const perm = Battlefield.getPermById(_modalModePopupPermId);
  if (!perm) return;
  const limit = Battlefield.modalLimit(perm.id);
  // The total must not exceed the most.
  if (delta > 0 && Battlefield.modesTaken({ ..._modesInPopup(true) }, limit) + (limit.budget ? limit.costs[modeIdx] || 1 : 1) > (limit.budget || limit.max)) return;
  const counts = isUnparseable ? _modalModeUnparseableCounts : _modalModeTempCounts;
  counts[modeIdx] = Math.max(0, (counts[modeIdx] ?? 0) + delta);
  _updateModalModeContent();
}

function _modalModeToggle(modeIdx, checked, isUnparseable, isRadio) {
  if (!Battlefield.getPermById(_modalModePopupPermId)) return;
  const activeSet = isUnparseable ? _modalModeUnparseableActive : _modalModeTempActive;
  if (isRadio) {
    // Radio: clear all, select this one
    _modalModeTempActive.clear();
    _modalModeUnparseableActive.clear();
    activeSet.add(modeIdx);
    applyModalModePopup();   // (one mode is all there is to choose)
    return;
  }
  if (checked) activeSet.add(modeIdx); else activeSet.delete(modeIdx);
  _updateModalModeContent();
}

function closeModalModePopup() {
  _modalModePopupPermId = null;
  const overlay = document.getElementById('modal-mode-overlay');
  if (overlay) overlay.style.display = 'none';
}

function applyModalModePopup() {
  const permId = _modalModePopupPermId;
  const perm = Battlefield.getPermById(permId);
  if (!perm) { closeModalModePopup(); return; }

  if (perm.modalRepeatable) Battlefield.setModalModeCounts(permId, _modesInPopup(true));
  else Battlefield.setModalModeSelections(permId, new Set([..._modalModeTempActive, ..._modalModeUnparseableActive]));
  Battlefield.evaluate();
  closeModalModePopup();
  renderAll();
  if (_noModePicked(perm)) return;
  if (perm.abilitySourceId && perm.hasXValue && perm.xValue == null) openXValuePopup(perm); else askChoices(permId);
}
