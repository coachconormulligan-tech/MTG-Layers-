/* [KEY: TIMESTAMP-UI] */
/* What the card of a row asks the player: its target, player and reference lists, its Edit / Exchange buttons, and its typed numbers. */
function _cardPickersHtml(p, info, finalState, labelled) {
  const ref = () => labelled ? `<span class="state-asks-ref"><span class="state-label">${escapeHtml(p._refPick.label || 'Value from')}:</span> ${renderRefPermSelect(p.id)}</span>` : renderRefPermSelect(p.id);
  return {
    lists: `${renderTargetPickers(p.id, getTargetPickerKind(p.id, finalState, info))}
      ${p._refPick && !p._refPick.targetOpponentControls ? ref() : ''}
      ${p._zoneCardTarget ? renderZoneCardSelect(p.id) : ''}
      ${p._needsChosenExileCard ? renderChosenExileSelect(p.id) : ''}
      ${p._targetsOpponentPlayer ? renderTargetOpponentSelect(p.id) : ''}
      ${p._refPick && p._refPick.targetOpponentControls ? ref() : ''}
      ${asksForPlayer(p) ? renderTargetPlayerSelect(p.id) : ''}
      ${p._isEnchantPlayer ? renderEnchantedPlayerSelect(p.id) : ''}`,
    buttons: `${info.hasText && info.textChangeType !== 'volrath_text' ? `<button class="ts-action-btn configure" onclick="event.stopPropagation(); openTextChangeModal('${p.id}')" title="Configure text change">Edit</button>` : ''}
        ${info.hasExchangeControl ? `<button class="ts-action-btn configure" onclick="event.stopPropagation(); openExchangeControlModal('${p.id}')" title="Configure exchange control">Exchange</button>` : ''}`,
    inputs: `${info.hasCDA ? renderCDAInput(p) : ''}
      ${info.rollResultsEffect ? renderRollResultInputs(p, info.rollResultsEffect) : ''}
      ${info.attackCountEffect ? renderTimesAttackedInputs(info.attackCountEffect) : ''}`,
  };
}

/* Whose pickers the row of `p` shows: its own, but those of a permanent that is a copy through its fired ability (Mirage Mirror) are on
   that ability's row, beside "copy…" (pickHolderOf, cards-copies.js). `labelled`: with the words beside the reference list. */
function _rowPickers(p, finalStates, labelled) {
  const info = getEffectInfo(p.id, finalStates.get(p.id));
  const holder = Battlefield.getPermById(Battlefield.pickHolderOf(p.id));
  const picks = holder === p ? info : holder ? getEffectInfo(holder.id, finalStates.get(holder.id)) : null;
  return { info, holder, picks, pickers: holder ? _cardPickersHtml(holder, picks, finalStates.get(holder.id), labelled) : null };
}
const _copyButtonHtml = (p) => `<button class="ts-action-btn configure" onclick="event.stopPropagation(); openCopyModal('${p.id}')" title="Select copy source">Copy</button>`;
const _isModalRow = (p) => !!(p.isModalSpell && p.modalModeTexts && p.modalModeTexts.length);

/* The modes, lists and buttons of the row of a spell or fired ability, for its details (ui-inspector.js): the same ones, or '' for none. */
function spellAsksHtml(p) {
  const { info, pickers } = _rowPickers(p, Battlefield.getAllFinalStates(), true);
  const html = `${_isModalRow(p) ? renderModalModeToggles(p.id) : ''}${info.hasCopyCard ? renderCopyTargetSelect(p.id) : ''}${pickers ? pickers.lists : ''}${renderRingSelect(ringTemptedBy(p.id))}${info.hasCopyToken ? _copyButtonHtml(p) : ''}${pickers ? pickers.buttons : ''}`;
  return /<(?:select|button|div)\b/.test(html) ? `<div class="state-row state-asks">${html}</div>` : '';
}

/* The boxes for what a card chooses, and what a copy never chose (copyChoiceNote, cards-copies.js). */
function _choiceInputsHtml(p) {
  if (p.isFaceDown) return '';
  const note = Battlefield.copyChoiceNote(p.id);
  return `${p.needsChosenCardName ? renderChosenCardNameInput(p) : ''}
      ${p.needsChosenCreatureType ? renderChosenCreatureTypeInput(p) : ''}
      ${p.needsChosenLandType ? renderChosenLandTypeInput(p) : ''}
      ${p.needsChosenColor ? renderChosenColorInput(p) : ''}
      ${Battlefield.effects.some(e => e.sourceId === p.id && e.params && e.params.addColorsOfChoice) ? _colorListRows(p.id, p.copyColors, 'setCopyColorAt') : ''}
      ${p.needsChosenCardType ? renderChosenCardTypeInput(p) : ''}
      ${p.needsChosenAbilities ? renderChosenAbilitiesInput(p) : ''}
      ${p.needsChosenSide ? renderChosenSideInput(p) : ''}
      ${p.needsChosenForm ? renderChosenFormInput(p) : ''}
      ${p.needsChosenOption ? renderChosenOptionInput(p) : ''}
      ${p.needsChosenParity ? renderChosenParityInput(p) : ''}
      ${p.needsChosenPlayer ? renderChosenPlayerInput(p) : ''}
      ${note ? `<div class="ts-manual-note">${escapeHtml(note)}</div>` : ''}`;
}

function renderTimestampPanel() {
  const container = document.getElementById('timestamp-list');
  const allItems = Battlefield.permanents.filter(p => !p.isDungeon).sort((a, b) => a.timestamp - b.timestamp);   // (A dungeon has no effect of its own.)

  if (allItems.length === 0) {
    drawInto(container, '<div class="ts-empty">No cards added yet</div>');
    return;
  }

  // Compute final states for all real permanents to extract triggered/activated abilities
  const finalStates = Battlefield.getAllFinalStates();

  drawInto(container, allItems.map((p, i) => {
    const { info: effInfo, holder, picks, pickers } = _rowPickers(p, finalStates);
    const textBadgeLabel = { creature_type: 'Type-text', color_global: 'Color-all', exchange_text: 'Exchange', volrath_text: 'Volrath' }[picks && picks.textChangeType] || 'Text';
    const stack = Battlefield.getStack(p.id);
    const stackPresent = stack ? stack.filter(id => Battlefield.permanents.some(pp => pp.id === id)) : null;
    const inStack = stackPresent && stackPresent.length >= 2;
    const stackPos = inStack ? (stackPresent[0] === p.id ? 'top' : (stackPresent[stackPresent.length-1] === p.id ? 'bottom' : 'middle')) : null;
    const mutateBadge = inStack
      ? `<span class="ts-badge ts-badge-mutate" title="Mutate stack position: ${stackPos}">Mutate: ${stackPos}</span>`
      : '';
    const bestowTarget = Battlefield.getBestowTarget(p.id);
    const isBestowActive = !!bestowTarget;
    const bestowTargetPerm = bestowTarget ? Battlefield.permanents.find(pp => pp.id === bestowTarget) : null;
    const bestowBadge = isBestowActive
      ? `<span class="ts-badge ts-badge-bestow" title="Enchanting: ${bestowTargetPerm ? bestowTargetPerm.name : bestowTarget}">Aura</span>`
      : '';
    const realCard = !p.isManualEffect && !_isNonTokenCopyCard(p);
    const showBestowBtn = p.hasBestow && realCard;
    const showMutateBtn = p.hasMutate && realCard;
    const showImprintBtn = p.hasImprint && realCard;

    // Badge for spell-like entries
    let abilityBadge = '';
    if (p.isTriggeredAbility) abilityBadge = '<span class="ts-badge ts-badge-trigger">Triggered ability</span>';
    else if (p._isCrewEffect) abilityBadge = '<span class="ts-badge ts-badge-crew">Crewed</span>';
    else if (p._isSaddleEffect) abilityBadge = '<span class="ts-badge ts-badge-saddle">Saddled</span>';
    else if (p.isActivatedAbility) abilityBadge = '<span class="ts-badge ts-badge-activated">Activated ability</span>';

    // Triggered/activated ability buttons for real permanents
    let abilityButtonsHtml = '';
    let hasAnyParsableAbility = true; // manual effects are always "parsed"
    if (!p.isManualEffect) {
      hasAnyParsableAbility = false;
      const fState = finalStates.get(p.id);
      if (fState) {
        const total = Battlefield.triggersOf(p.id, fState.abilities).length
                    + Battlefield.extractActivatedAbilities(fState.abilities || []).length;
        if (total) {
          hasAnyParsableAbility = true;
          abilityButtonsHtml = `<div class="ts-ability-buttons">
            <button class="ts-ability-btn ts-ability-popup-btn"
              onclick="event.stopPropagation(); openAbilityPopup('${escapeAttr(p.id)}')"
              title="View triggered & activated abilities">Abilities (${total})</button>
          </div>`;
        }
      }
      if (Battlefield.effects.some(e => e.sourceId === p.id)) hasAnyParsableAbility = true;
      // (A Saga's chapter with modes is there before its lore counter is.)
      if (fState && Battlefield.triggersOf(p.id, fState.abilities).length) hasAnyParsableAbility = true;
      // CR 702.16: printed protection is a recognized ability though it generates no continuous effect
      if (!hasAnyParsableAbility) {
        const printed = (fState && fState.abilities) || p.printedAbilities || [];
        if (printed.some(a => _parseProtectionAbility(a).length > 0)) hasAnyParsableAbility = true;
      }
    }

    const showAbilityRemove = p.isTriggeredAbility || p.isActivatedAbility;
    // A "for as long as …" effect that has ended (cards-durations.js): what ended it, and the row dimmed when nothing of it is left.
    const lasted = Battlefield.durationNotes(p.id);

    return `
    <div class="ts-item ${p.isManualEffect ? 'ts-item-manual' : ''}${p.isTriggeredAbility ? ' ts-item-trigger' : ''}${p.isActivatedAbility ? ' ts-item-activated' : ''}${p.isEmblem ? ' ts-item-emblem' : ''}${lasted && lasted.over ? ' ts-item-ended' : ''}" draggable="true" data-id="${p.id}">
      <span class="ts-handle" title="Drag to reorder">${uiIcon('grip')}</span>
      <span class="ts-number">${i + 1}.</span>
      <span class="ts-name"${p.isEmblem ? '' : ` role="button" tabindex="0" onclick="pressTimestampName(event, '${p.id}')"`}>${escapeHtml(p.name)}${finalStates.get(p.id)?.copySource ? '<span class="ts-copy-label"> (Copy)</span>' : ''}${p.label ? ` <span class="ts-name-label">${escapeHtml(p.label)}</span>` : ''}${Battlefield.players.length > 1 && p.owner ? ` <span class="ts-player-badge">${escapeHtml(Battlefield.getPlayerName(p.owner))}</span>` : ''}</span>
      ${p.isGraveyardSource ? '<span class="ts-badge ts-badge-emblem">In graveyard</span>' : p.isEmblem ? '<span class="ts-badge ts-badge-emblem">' + _emblemWord(p) + '</span>' : ''}
      ${p.isManualEffect && !p.isTriggeredAbility && !p.isActivatedAbility ? '<span class="ts-badge ts-badge-spell">Spell</span>' : ''}
      ${abilityBadge}
      ${effInfo.hasCopy ? '<span class="ts-badge ts-badge-copy">Copy</span>' : ''}
      ${picks && picks.hasText ? '<span class="ts-badge ts-badge-text">' + textBadgeLabel + '</span>' : ''}
      ${picks && picks.hasExchangeControl ? '<span class="ts-badge ts-badge-exchange">Exchange</span>' : ''}
      ${mutateBadge}
      ${bestowBadge}
      ${effInfo.hasCopyCard ? renderCopyTargetSelect(p.id) : ''}
      ${pickers ? pickers.lists : ''}
      ${p.isManualEffect || p.isSpell ? '' : renderPairSelect(p.id)}
      ${renderRingSelect(ringTemptedBy(p.id))}
      <div class="ts-actions">
        ${effInfo.hasCopyToken ? _copyButtonHtml(p) : ''}
        ${pickers ? pickers.buttons : ''}
        ${showMutateBtn ? `<button class="ts-action-btn configure mutate-btn${inStack ? ' mutate-active' : ''}" onclick="event.stopPropagation(); openMutateModal('${p.id}')" title="Mutate">Mutate</button>` : ''}
        ${inStack ? `<button class="ts-action-btn remove-mutate-btn" onclick="event.stopPropagation(); removeMutate('${p.id}')" title="Remove from mutate stack">${uiIcon('close')}</button>` : ''}
        ${showBestowBtn ? `<button class="ts-action-btn configure bestow-btn${isBestowActive ? ' bestow-active' : ''}" onclick="event.stopPropagation(); openBestowModal('${p.id}')" title="Bestow">Bestow</button>` : ''}
        ${isBestowActive ? `<button class="ts-action-btn remove-mutate-btn" onclick="event.stopPropagation(); removeBestow('${p.id}')" title="Remove bestow">${uiIcon('close')}</button>` : ''}
        ${showImprintBtn ? renderImprintButton(p.id) : ''}
        ${p._linkedCardSlot ? renderLinkedCardButton(p.id) : ''}
        ${showAbilityRemove ? `<button class="ts-action-btn remove-mutate-btn" onclick="event.stopPropagation(); removeAbilityEffect('${p.id}')" title="Remove">${uiIcon('close')}</button>` : ''}
      </div>
      ${pickers ? pickers.inputs : ''}
      ${p.hasXValue && !p.isFaceDown ? renderXValueInput(p) : ''}
      ${(asked => asked.length ? renderAdditionalCostToggle(p, asked) : '')(Battlefield.questionsOf(p.id, finalStates.get(p.id)))}
      ${holder ? _choiceInputsHtml(p) + (holder !== p ? _choiceInputsHtml(holder) : '') : ''}
      ${_isModalRow(p) ? renderModalModeToggles(p.id) : ''}
      ${_manualTapNoteHtml(p)}
      ${(note => note ? `<div class="ts-manual-note">${escapeHtml(note)}</div>` : '')(Battlefield.attachNote(p.id) || Battlefield.faceNote(p.id))}
      ${lasted ? lasted.lines.map(t => `<div class="ts-ended-note">${escapeHtml(t)}</div>`).join('') : ''}
      ${abilityButtonsHtml}
      ${!hasAnyParsableAbility ? '<div class="ts-no-parse-label">No parsable abilities</div>' : ''}
    </div>`;
  }).join(''), addPickButtons);

  initDragDrop(container);
}

/* A name in the list is the card too: it is selected, and on a phone its menu opens. */
function pressTimestampName(event, id) {
  if (isPhoneLayout()) pressCard(event, id); else selectPermanent(id);
}

/* [KEY: DRAGDROP] */
let _tsDragged = null;
function initDragDrop(container) {
  const commitOrder = () => {
    Battlefield.reorderTimestamps([...container.querySelectorAll('.ts-item')].map(el => el.dataset.id));
    Battlefield.evaluate();
    renderAll();
  };

  container.querySelectorAll('.ts-item').forEach(item => {
    if (item._dragBound) return;   // (a row outlives a drawing: drawInto)
    item._dragBound = true;
    item.addEventListener('dragstart', (e) => {
      _tsDragged = item;
      item.classList.add('ts-dragging');
      e.dataTransfer.effectAllowed = 'move';
    });

    item.addEventListener('dragend', () => {
      item.classList.remove('ts-dragging');
      container.querySelectorAll('.ts-item').forEach(el => el.classList.remove('ts-dragover'));
      commitOrder();
    });

    item.addEventListener('dragover', (e) => {
      e.preventDefault();
      if (item === _tsDragged || !_tsDragged) return;
      const rect = item.getBoundingClientRect();
      const midY = rect.top + rect.height / 2;
      container.insertBefore(_tsDragged, e.clientY < midY ? item : item.nextSibling);
    });

    item.addEventListener('dragenter', (e) => {
      e.preventDefault();
      if (item !== _tsDragged) item.classList.add('ts-dragover');
    });

    item.addEventListener('dragleave', () => item.classList.remove('ts-dragover'));
  });

  bindTouchReorder(container, '.ts-item', '.ts-handle', commitOrder);
}
/* [END: DRAGDROP] */

/* [KEY: INSPECTOR-UI] */

/* What the player must still tap or untap by hand on a fired ability or a spell (Conor,
   2026-11-26): the site taps only a {T} / {Q} cost's own source (_payTapCost). Crew and Saddle
   tap creatures of the player's choosing; a cost such as "Tap an untapped creature you control"
   or "Untap a tapped creature you control" does too; and an effect that taps or untaps ("Tap target creature", "Untap all lands you
   control") is never applied. Quoted abilities are left out: granting one taps nothing. */
function _manualTapNoteHtml(p) {
  if (!p || !(p.isManualEffect || p.isSpell) || p.isEmblem) return '';
  let note = '';
  if (p._isCrewEffect) note = 'Tap the creatures that crewed it by hand.';
  else if (p._isSaddleEffect) note = 'Tap the creatures that saddled it by hand.';
  else {
    const plain = (t) => String(t || '').replace(/"[^"]*"|\u201C[^\u201D]*\u201D/g, '""').replace(/\([^)]*\)/g, '');
    const what = p.isActivatedAbility || p.isTriggeredAbility ? 'ability' : 'spell';
    const line = _stripAbilityWord(plain(String(p.abilityFullText || '').split('\n')[0]));
    const colon = p.isActivatedAbility ? line.indexOf(':') : -1;
    // ("Untap a tapped creature you control" as a cost: Halo Fountain, Benthic Explorers.)
    const cost = colon > 0 ? line.slice(0, colon) : '';
    const costTap = /\btap\b/i.test(cost), costUntap = /\buntap\b/i.test(cost);
    const costVerb = costTap && costUntap ? 'tap or untap' : costTap ? 'tap' : costUntap ? 'untap' : '';
    const effectTaps = /\b(?:un)?tap\b/i.test(plain(p.oracleText));
    const cap = (t) => t.charAt(0).toUpperCase() + t.slice(1);
    if (costVerb && effectTaps) note = `${cap(costVerb)} what this ${what} costs, and tap or untap what it names, by hand.`;
    else if (costVerb) note = `${cap(costVerb)} what this ${what} costs by hand.`;
    else if (effectTaps) note = `Tap or untap what this ${what} names by hand.`;
  }
  // "If this creature is a Warrior, it becomes …" of one that was none as the ability resolved.
  if (p._unmetIf) note = `Nothing happens: it does this only if ${_replaceYouControl(p._unmetIf, p.abilitySourceId)}.`;
  const exchange = Battlefield.exchangeNote(p.id);
  if (exchange) note = `${exchange}${note ? ' ' + note : ''}`;
  // A {Q} cost of a source that can't become untapped (_payTapCost).
  if (p._costUnpaid) note = `The untap cost can't be paid: ${p._costUnpaid.name} can't become untapped (${p._costUnpaid.by}).${note ? ' ' + note : ''}`;
  return note ? `<div class="ts-manual-note">${escapeHtml(note)}</div>` : '';
}
