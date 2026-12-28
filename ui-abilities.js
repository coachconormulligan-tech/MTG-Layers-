/* --- Triggered / Activated Ability Handlers --- */

const _COLOR_WORDS = { W: 'white', U: 'blue', B: 'black', R: 'red', G: 'green' };

function _colorWord(code) { return _COLOR_WORDS[code] || code.toLowerCase(); }

function _evaluateAndRender() { Battlefield.evaluate(); renderAll(); }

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

/* Why the rules would not have this ability used now ('' if they would): the permanent does not have it yet, or it was used as often as it can
   be this turn. It is fired all the same (saidAgainst). */
function _firedAgainst(sourceId, ab, limit, count) {
  return Battlefield.againstRules(sourceId, 'ability', ab.index)
    || (limit != null && count >= limit ? `this ability can be used only ${limit === 1 ? 'once' : limit === 2 ? 'twice' : limit + ' times'} each turn` : '');
}

/* Fire a triggered ability: put a pseudo-permanent for it in the timeline. */
function fireTriggeredAbility(permId, abilityIdx) {
  const finalStates = Battlefield.getAllFinalStates();
  const fState = finalStates.get(permId);
  if (!fState) return;
  const t = Battlefield.triggersOf(permId, fState.abilities).find(tr => tr.index === abilityIdx);
  if (!t) return;
  // Renown: the Renowned trait, no pseudo-permanent (as Monstrosity below).
  if (t.isRenown) { if (Battlefield.becomeRenowned(permId)) _evaluateAndRender(); return; }
  // CR 603.4: an "if …" right after the trigger's condition that the board shows is not true. (One it does not show is asked on the fired
  // ability's row.)
  const cond = triggerIf(permId, t.fullText, finalStates);
  if (cond && cond.holds === false) {
    _showSBAToast(`This ability triggers only if ${_replaceYouControl(cond.words, permId)}.`);
    return;
  }
  saidAgainst(_firedAgainst(permId, t, t.triggerLimit, Battlefield.getTriggerCount(permId, abilityIdx)));
  // "Choose two —", "choose one or more —" (Black Market Connections): fired once, and asked for all its modes at once.
  if (t.severalText) {
    _fireTriggeredWithText(permId, abilityIdx, t.severalText, t.fullText, finalStates);
    return;
  }
  // "…, choose one —" with "• …" modes (Bill Ferny): ask which mode, fire that one.
  if (t.options && t.options.length >= 2) {
    openActivateOptionsPopup(permId, abilityIdx, t, '_chooseTriggerMode');
    return;
  }
  // A vote decides the effect (Council Guardian): ask which option(s) won, fire it as it reads for that outcome.
  const vote = parseVoteOptions(t.effectText);
  if (vote && vote.decidedByMost) {
    openVotePopup(t.fullText, vote.options, (winners) => {
      _fireTriggeredWithText(permId, abilityIdx, resolveVoteText(t.effectText, winners), t.fullText, finalStates);
    });
    return;
  }
  const withColor = _colorQuestion(t.effectText);
  if (withColor) {
    openColorChoicePopup(t.fullText, (chosen) => _fireTriggeredWithText(permId, abilityIdx, withColor(_colorWord(chosen)), t.fullText, finalStates));
    return;
  }
  // "Protection from each of that spell's colors" (Opal Titan): the spell is not on the board, so its colors are asked.
  if (_SPELL_COLORS_RE.test(t.effectText)) {
    openSpellColorsPopup(t.fullText, (words) => _fireTriggeredWithText(permId, abilityIdx, _writeSpellColors(t.effectText, words), t.fullText, finalStates));
    return;
  }
  _fireTriggeredWithText(permId, abilityIdx, t.effectText, t.fullText, finalStates);
}

function _fireTriggeredWithText(permId, abilityIdx, effectText, fullText, finalStates) {
  const pseudo = Battlefield.addTriggeredAbility(permId, abilityIdx, effectText, fullText, finalStates);
  // Text-swap (Exchange of Words) / control-swap (Gilded Drake) triggers and Princess Yue's "becomes a
  // land named X" are not always emitted by parseCardEffects, so they are injected onto the pseudo-perm
  // (shared with board restore via Battlefield; no-ops for any other trigger text).
  if (pseudo) Battlefield.injectTriggeredExchange(pseudo, permId, effectText);
  if (pseudo) Battlefield.injectTriggeredBecomesLand(pseudo, permId, effectText);
  _finishFire(pseudo);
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

function openXValuePopup(pseudo) {
  // Last in the body, so it sits above any popup the ability was fired from.
  const overlay = _showPopupOverlay('x-value-overlay');
  document.body.appendChild(overlay);
  window._xValueConfirm = () => {
    const raw = overlay.querySelector('input').value.trim();
    if (!/^\d+$/.test(raw)) return;
    overlay.style.display = 'none';
    setXValue(pseudo.id, raw);
    askChoices(pseudo.id);   // (its targets next)
  };
  const promptText = pseudo.abilityFullText || pseudo.originalOracleText || '';
  overlay.innerHTML = `
    <div class="modal ability-popup">
      <div class="modal-header">
        <h3>Choose X</h3>
        <button class="modal-close" onclick="document.getElementById('x-value-overlay').style.display='none'">${uiIcon('close')}</button>
      </div>
      <div class="modal-body">
        <div style="color:var(--text-dim);margin-bottom:8px;font-size:13px;">${escapeHtml(_replaceYouControl(promptText, pseudo.abilitySourceId || pseudo.id))}</div>
        <label style="display:flex;align-items:center;gap:8px;font-size:13px;">X =
          <input type="number" min="0" step="1" inputmode="numeric" style="width:70px;text-align:center;"
            onkeydown="if (event.key === 'Enter') window._xValueConfirm(); else if (event.key === 'Escape') document.getElementById('x-value-overlay').style.display='none';"></label>
        <button class="ability-popup-fire-btn" style="display:block;width:100%;margin-top:10px;"
          onclick="window._xValueConfirm()">Confirm</button>
      </div>
    </div>`;
  overlay.querySelector('input').focus();
}

/* Fire an activated ability: put a pseudo-permanent for it in the timeline. */
let _activatedBy = null;   // the player who activates the ability being fired, when asked
function _addActivated(permId, abilityIdx, text, fullText, states) { return Battlefield.addActivatedAbility(permId, abilityIdx, text, fullText, states, undefined, _activatedBy); }
function _chooseActivator(permId, abilityIdx, i) { _hideActivateOptions(); fireActivatedAbility(permId, abilityIdx, Battlefield.players[i].id); }

function fireActivatedAbility(permId, abilityIdx, by) {
  const finalStates = Battlefield.getAllFinalStates();
  const fState = finalStates.get(permId);
  if (!fState) return;
  const a = Battlefield.extractActivatedAbilities(fState.abilities || []).find(ac => ac.index === abilityIdx);
  if (!a) return;
  let against = _firedAgainst(permId, a, a.activateLimit, Battlefield.getActivateCount(permId, abilityIdx));
  // "Any player may activate this ability": who does is asked where it matters.
  _activatedBy = by || null;
  const who = getActivators(permId, a.fullText, finalStates);
  if (who && who.ask && !by) {
    openActivateOptionsPopup(permId, abilityIdx, { fullText: a.fullText, title: 'Who activates it?', options: Battlefield.players.map(pl => who.players.includes(pl) ? pl.name : null) }, '_chooseActivator');
    return;
  }
  // Coven: "Activate only if you control N or more creatures with different powers".
  const covenMatch = a.effectText.match(/activate\s+only\s+if\s+you\s+control\s+(\w+)\s+or\s+more\s+creatures\s+with\s+different\s+powers/i);
  if (covenMatch) {
    const threshold = _parseWordNumber(covenMatch[1]) || parseInt(covenMatch[1], 10) || 3;
    const srcPerm = Battlefield.getPermById(permId);
    const controller = srcPerm ? (srcPerm.controller || srcPerm.owner || Battlefield.activePlayerId) : Battlefield.activePlayerId;
    const distinctPowers = new Set();
    for (const [pid, st] of finalStates) {
      const pp = Battlefield.getPermById(pid);
      if (!pp || pp.isManualEffect) continue;
      if ((pp.controller || pp.owner || Battlefield.activePlayerId) !== controller) continue;
      if (!st.types || !st.types.includes('Creature')) continue;
      if (st.power != null) distinctPowers.add(Number(st.power));
    }
    if (distinctPowers.size < threshold) against = against || `it can be activated only if you control ${covenMatch[1].toLowerCase()} or more creatures with different powers`;
  }
  saidAgainst(against);
  // Monstrosity: the Monstrous trait, no pseudo-permanent (the +1/+1 counters stay the player's).
  if (a.isMonstrosity) {
    const perm = Battlefield.getPermById(permId);
    if (!perm) return;
    if (!perm.traits) perm.traits = [];
    if (perm.traits.includes('Monstrous')) return;
    perm.traits.push('Monstrous');
    _evaluateAndRender();
    return;
  }
  // Crew: Crewed trait + an artifact-creature ADD_TYPE pseudo-perm. Saddle: Saddled trait + a tracking pseudo-perm.
  if (a.isCrew) {
    Battlefield.applyCrew(permId, abilityIdx, a.fullText);
    _evaluateAndRender();
    return;
  }
  if (a.isSaddle) {
    Battlefield.applySaddle(permId, abilityIdx, a.fullText);
    _evaluateAndRender();
    return;
  }
  if (a.isEquip || a.isReconfigure || a.isFortify) {
    openEquipModal(permId, abilityIdx, a);
    return;
  }
  if (a.options && a.options.length >= 2) {
    openActivateOptionsPopup(permId, abilityIdx, a);
    return;
  }
  const withColor = _colorQuestion(a.effectText);
  if (withColor) {
    openColorChoicePopup(a.fullText, (chosen) => _finishFire(_addActivated(permId, abilityIdx, withColor(_colorWord(chosen)), a.fullText, finalStates)));
    return;
  }
  const vote = parseVoteOptions(a.effectText);
  if (vote && vote.decidedByMost) {
    openVotePopup(a.fullText, vote.options, (winners) => {
      _finishFire(_addActivated(permId, abilityIdx, resolveVoteText(a.effectText, winners), a.fullText, finalStates));
    });
    return;
  }
  _finishFire(_addActivated(permId, abilityIdx, a.effectText, a.fullText, finalStates));
}

/* Vote result chooser: one checkbox per option of "each player votes for A, B, or C".
   onConfirm receives the option(s) with the most votes — several when they tied. */
function openVotePopup(promptText, options, onConfirm) {
  const overlay = _showPopupOverlay('vote-choice-overlay');
  window._voteChoiceConfirm = () => {
    const winners = Array.from(overlay.querySelectorAll('input[type="checkbox"]:checked')).map(cb => cb.value);
    if (!winners.length) return;
    overlay.style.display = 'none';
    onConfirm(winners);
  };
  window._voteChoiceChanged = () => {
    const n = overlay.querySelectorAll('input[type="checkbox"]:checked').length;
    const btn = overlay.querySelector('.vote-confirm-btn');
    btn.disabled = n === 0;
    btn.textContent = n > 1 ? 'Confirm tie' : 'Confirm';
  };
  overlay.innerHTML = `
    <div class="modal ability-popup">
      <div class="modal-header">
        <h3>Vote result</h3>
        <button class="modal-close" onclick="document.getElementById('vote-choice-overlay').style.display='none'">${uiIcon('close')}</button>
      </div>
      <div class="modal-body">
        <div style="color:var(--text-dim);margin-bottom:8px;font-size:13px;">${escapeHtml(promptText || '')}</div>
        <div style="margin-bottom:8px;font-size:13px;">Select the option that got the most votes. Select more than one if they tied.</div>
        ${options.map(o => `<label style="display:block;margin:6px 0;cursor:pointer;">
          <input type="checkbox" value="${escapeAttr(o)}" onchange="window._voteChoiceChanged()"> ${escapeHtml(o.charAt(0).toUpperCase() + o.slice(1))}</label>`).join('')}
        <button class="ability-popup-fire-btn vote-confirm-btn" style="display:block;width:100%;margin-top:10px;" disabled
          onclick="window._voteChoiceConfirm()">Confirm</button>
      </div>
    </div>`;
}

/* The colors of a spell that is not on the board: one checkbox per color, none for a colorless spell. */
function openSpellColorsPopup(promptText, onConfirm) {
  const overlay = _showPopupOverlay('spell-colors-overlay');
  window._spellColorsConfirm = () => {
    overlay.style.display = 'none';
    onConfirm(Array.from(overlay.querySelectorAll('input:checked')).map(cb => cb.value));
  };
  overlay.innerHTML = `
    <div class="modal ability-popup">
      <div class="modal-header">
        <h3>Colors of the spell</h3>
        <button class="modal-close" onclick="document.getElementById('spell-colors-overlay').style.display='none'">${uiIcon('close')}</button>
      </div>
      <div class="modal-body">
        <div style="color:var(--text-dim);margin-bottom:8px;font-size:13px;">${escapeHtml(promptText || '')}</div>
        ${['White', 'Blue', 'Black', 'Red', 'Green'].map(c => `<label style="display:block;margin:6px 0;cursor:pointer;"><input type="checkbox" value="${c}"> ${c}</label>`).join('')}
        <button class="ability-popup-fire-btn vote-confirm-btn" style="display:block;width:100%;margin-top:10px;" onclick="window._spellColorsConfirm()">Confirm</button>
      </div>
    </div>`;
}

function openColorChoicePopup(promptText, onChoice) {
  const overlay = _showPopupOverlay('color-choice-overlay');
  const colors = [
    { code: 'W', label: 'White' },
    { code: 'U', label: 'Blue' },
    { code: 'B', label: 'Black' },
    { code: 'R', label: 'Red' },
    { code: 'G', label: 'Green' },
  ];
  window._colorChoiceCallback = onChoice;
  overlay.innerHTML = `
    <div class="modal ability-popup">
      <div class="modal-header">
        <h3>Choose a color</h3>
        <button class="modal-close" onclick="document.getElementById('color-choice-overlay').style.display='none'">${uiIcon('close')}</button>
      </div>
      <div class="modal-body">
        <div style="color:var(--text-dim);margin-bottom:8px;font-size:13px;">${escapeHtml(promptText || '')}</div>
        ${colors.map(c => `<button class="ability-popup-fire-btn" style="display:block;width:100%;margin:6px 0;text-align:left;"
          onclick="(window._colorChoiceCallback &amp;&amp; window._colorChoiceCallback('${c.code}'));document.getElementById('color-choice-overlay').style.display='none';">${c.label}</button>`).join('')}
      </div>
    </div>`;
}

function openActivateOptionsPopup(permId, abilityIdx, a, chooseFn) {
  chooseFn = chooseFn || '_chooseActivateOption';
  const overlay = _showPopupOverlay('activate-options-overlay');
  document.body.appendChild(overlay);   // (above the pop-up it was opened from)
  const optsHtml = (a.optionLabels || a.options).map((opt, i) => opt === null ? '' : `
    <button class="ability-popup-fire-btn ability-popup-activated-fire" style="display:block;width:100%;margin:6px 0;text-align:left;"
      onclick="${chooseFn}('${escapeAttr(permId)}', ${abilityIdx}, ${i})">${escapeHtml(capitalizeFirst(_replaceYouControl(opt, permId)))}</button>
  `).join('');
  overlay.innerHTML = `
    <div class="modal ability-popup">
      <div class="modal-header">
        <h3>${a.title || 'Choose one'}</h3>
        <button class="modal-close" onclick="document.getElementById('activate-options-overlay').style.display='none'">${uiIcon('close')}</button>
      </div>
      <div class="modal-body">
        <div style="color:var(--text-dim);margin-bottom:8px;font-size:13px;">${escapeHtml(_abilityFullTextShown(a.fullText, permId))}</div>
        ${optsHtml}
      </div>
    </div>`;
}

function _hideActivateOptions() { const overlay = document.getElementById('activate-options-overlay'); if (overlay) overlay.style.display = 'none'; }

/* A lore counter has just gone on (from `had` to `now`): a chapter with modes that it reaches triggers, so its mode is asked at once.
   Closed without a pick, the chapter can still be fired from the card's abilities. */
function askChapterMode(permId, had, now) {
  const fState = Battlefield.getAllFinalStates().get(permId);
  const t = fState && Battlefield.triggersOf(permId, fState.abilities).find(tr => tr.chapters && tr.chapters.some(n => n > had && n <= now));
  if (t) fireTriggeredAbility(permId, t.index);
}

function _chooseTriggerMode(permId, abilityIdx, optionIdx) {
  const finalStates = Battlefield.getAllFinalStates();
  const fState = finalStates.get(permId);
  if (!fState) return;
  const t = Battlefield.triggersOf(permId, fState.abilities).find(tr => tr.index === abilityIdx);
  if (!t || !t.options) return;
  _hideActivateOptions();
  _fireTriggeredWithText(permId, abilityIdx, t.options[optionIdx], t.fullText, finalStates);
}

function _chooseActivateOption(permId, abilityIdx, optionIdx) {
  const finalStates = Battlefield.getAllFinalStates();
  const fState = finalStates.get(permId);
  if (!fState) return;
  const a = Battlefield.extractActivatedAbilities(fState.abilities || []).find(ac => ac.index === abilityIdx);
  if (!a || !a.options) return;
  const chosen = a.options[optionIdx];
  _hideActivateOptions();
  const fire = (text) => {
    const pseudo = _addActivated(permId, abilityIdx, text, a.fullText, finalStates);
    // Also refresh the parent ability popup if open.
    if (_abilityPopupPermId) _updateAbilityPopupContent();
    _finishFire(pseudo);
  };
  // "…gains protection from colorless or from the color of your choice" (Giver of Runes): the
  // second option still needs its color.
  const withColor = _colorQuestion(chosen);
  if (withColor) {
    openColorChoicePopup(a.fullText, (color) => fire(withColor(_colorWord(color))));
    return;
  }
  fire(chosen);
}

/* Remove a triggered or activated ability pseudo-permanent from the timeline. */
function removeAbilityEffect(permId) {
  const p = Battlefield.permanents.find(pp => pp.id === permId);
  if (p && p._isEquipEffect && p._equipSourceId) {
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
  return [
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
        <button class="modal-close" onclick="closeAbilityPopup()">${uiIcon('close')}</button>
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
        <button class="modal-close" onclick="closeModalModePopup()">${uiIcon('close')}</button>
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

function _updateModalModeContent() {
  const permId = _modalModePopupPermId;
  const perm = Battlefield.getPermById(permId);
  if (!perm) return;
  const limit = Battlefield.modalLimit(permId), repeatable = !!perm.modalRepeatable, isRadio = _picksOneMode(perm, limit);
  const modeTexts = perm.modalModeTexts || [];
  const parsedModeIndices = new Set(
    Battlefield.effects.filter(e => e.sourceId === permId && e.modalModeIndex !== undefined).map(e => e.modalModeIndex));
  const taken = Battlefield.modesTaken(_modesInPopup(repeatable), limit), most = limit.budget || limit.max;
  const costOf = (m) => limit.budget ? limit.costs[m] || 1 : 1;

  const rows = modeTexts.map((text, modeIdx) => {
    const isParsed = parsedModeIndices.has(modeIdx);
    const said = (limit.budget ? `<span class="modal-popup-mode-cost">${symbolsHtml('{P}'.repeat(costOf(modeIdx)))}</span> ` : '') + escapeHtml(text)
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

  if (perm.modalRepeatable) {
    Battlefield.setModalModeCounts(permId, _modesInPopup(true));
  } else {
    Battlefield.setModalModeSelections(permId, new Set([..._modalModeTempActive, ..._modalModeUnparseableActive]));
  }
  Battlefield.evaluate();
  closeModalModePopup();
  renderAll();
  if (_noModePicked(perm)) return;
  if (perm.abilitySourceId && perm.hasXValue && perm.xValue == null) openXValuePopup(perm); else askChoices(permId);
}
