/* The <option>s of a getTargetCandidates result, its current target selected. */
function _candidateOptions(r) {
  return r.candidates.map(c => `<option value="${c.id}" ${c.id === r.currentTarget ? 'selected' : ''}>${escapeHtml(c.displayName)}</option>`).join('');
}

function _copyEffectOf(sourceId) { return Battlefield.effects.find(e => e.sourceId === sourceId && e.type === EFFECT_TYPE.COPY); }

function _oracleLines(text) { return text.split('\n').map(l => l.trim()).filter(Boolean); }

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
      || (currentCopyName ? (zoneCards.find(zc => zc.name === currentCopyName)?.value || '') : '');
    return `<select class="ts-target-select" onchange="setCopyTargetFromZone('${sourceId}', this.value)" onclick="event.stopPropagation()">
      <option value="">copy…</option>
      ${zoneCards.map(zc => `<option value="${escapeAttr(zc.value)}" ${zc.value === currentVal ? 'selected' : ''}>${escapeHtml(zc.name)}</option>`).join('')}
    </select>`;
  }

  // The battlefield list: getCopyCandidates (cards-targeting.js), which tests/audit.js reads too.
  const { candidates, currentTarget } = getCopyCandidates(sourceId);
  return `<select class="ts-target-select" onchange="setCopyTargetFromBattlefield('${sourceId}', this.value)" onclick="event.stopPropagation()">
    <option value="">copy\u2026</option>
    ${candidates.map(c => `<option value="${c.id}" ${c.id === currentTarget ? 'selected' : ''}>${escapeHtml(c.displayName)}</option>`).join('')}
  </select>`;
}

/* A non-token copy card picks a target from the battlefield dropdown: build the copySource from
   that permanent's copiable values (Layer 1 copies the printed/base characteristics, not the
   final state). */
function setCopyTargetFromBattlefield(sourceId, targetPermId) {
  if (!targetPermId) {
    // Clear the copy source and the known-card effects injected by a previous copy
    const eff = _copyEffectOf(sourceId);
    if (eff) {
      eff.params.copySource = null;
      delete eff.params._copyTargetPermId;
      _removeInjectedCopyEffects(sourceId);
    }
    _evaluateAndRender();
    return;
  }
  if (!Battlefield.getPermById(targetPermId)) return;

  // The target's copiable values: its Layer-1 state (the copy plus its "except" changes) if it is
  // itself a copy, otherwise its printed card.
  let copyCard = Battlefield.copiableCardOf(targetPermId);
  if (!copyCard) return;

  // CR 702.140: the top of a mutate stack is copied with ALL abilities of the stack merged.
  const mutateStack = Battlefield.getStack(targetPermId);
  if (mutateStack && mutateStack[0] === targetPermId && mutateStack.length > 1) {
    const topOracle = _oracleLines(copyCard.oracle_text || '');
    const seenAb = new Set(topOracle);
    const allAbilities = [...topOracle];
    for (let i = 1; i < mutateStack.length; i++) {
      const stackPerm = Battlefield.getPermById(mutateStack[i]);
      if (!stackPerm || !stackPerm.scryfallData) continue;
      for (const ab of _oracleLines(stackPerm.scryfallData.oracle_text || '')) {
        const abL = ab.toLowerCase().trimStart();
        const allowDup = /^(?:at|when|whenever)\b/.test(abL) ||
          /\bat the beginning\b|\bwhenever\b|\bwhen you do\b/i.test(abL) ||
          /^ward\b/i.test(ab);
        if (allowDup || !seenAb.has(ab)) {
          seenAb.add(ab);
          allAbilities.push(ab);
        }
      }
    }
    copyCard = { ...copyCard, oracle_text: allAbilities.join('\n') };
  }

  // Remember which perm is copied (the dropdown's selection)
  const eff = _copyEffectOf(sourceId);
  if (eff) eff.params._copyTargetPermId = targetPermId;
  Battlefield.setCopySource(sourceId, copyCard);

  // Inject the effects of a known card (not for a mass copy: its row is a spell or fired ability, not one of the copies).
  if (!(eff && eff.params.massCopy)) _injectKnownCardEffectsForCopy(sourceId, copyCard);
  _evaluateAndRender();
}

/* A copy card whose target is in a graveyard/exile picks from the zone dropdown: the copySource is
   the chosen card's data (raw Scryfall objects, so no Layer-1 re-derivation). */
function setCopyTargetFromZone(sourceId, value) {
  const eff = _copyEffectOf(sourceId);
  if (!eff) return;
  if (!value) {
    eff.params.copySource = null;
    delete eff.params._copyTargetZoneRef;
    _removeInjectedCopyEffects(sourceId);
    _evaluateAndRender();
    return;
  }
  const picked = _gatherCopyZoneCards(eff, sourceId).find(zc => zc.value === value);
  if (!picked) return;
  eff.params._copyTargetZoneRef = value;
  Battlefield.setCopySource(sourceId, picked.card);
  _injectKnownCardEffectsForCopy(sourceId, picked.card);
  _evaluateAndRender();
}

function _removeInjectedCopyEffects(sourceId) { Battlefield.effects = Battlefield.effects.filter(e => e._injectedByCopy !== sourceId); }

/* If the copy source is a known card (e.g. Deadpool, Exchange of Words),
   inject that card's known effects so the copy behaves like the original */
function _injectKnownCardEffectsForCopy(sourceId, copyCard) {
  _removeInjectedCopyEffects(sourceId);

  const perm = Battlefield.getPermById(sourceId);
  if (!perm) return;

  // Match the copy source's ability lines (not its name) against KNOWN_ABILITY_EFFECTS.
  const oracleText = copyCard.oracle_text || '';
  const normalized = _replaceProperNounSelfRef(copyCard.name || '', _stripReminderText(oracleText), false);

  for (const line of _oracleLines(normalized)) {
    for (const template of KNOWN_ABILITY_EFFECTS[line.toLowerCase()] || []) {
      if (template.type === EFFECT_TYPE.COPY) continue;   // the copy effect is already there
      const eff = {
        ...template,
        id: `${sourceId}_copyinj_${Battlefield.effects.length}`,
        sourceId: sourceId,
        sourceName: perm.name,
        timestamp: perm.timestamp,
        _injectedByCopy: sourceId, // marker for cleanup
      };
      // Copy params / appliesTo so the template is not shared
      if (template.params) eff.params = { ...template.params };
      if (template.appliesTo) eff.appliesTo = { ...template.appliesTo };
      Battlefield.effects.push(eff);
    }
  }

  // A copy of an Aura needs an attachment target. The engine re-parses the copied text inside the
  // evaluation (_reParseAfterTextChange), but those effects never reach Battlefield.effects, so no
  // "Enchant ___" dropdown would show. Inject the source's targeted aura effects so getEffectInfo()
  // reports hasTargeted and setTarget() can stamp a targetId; the next evaluate drops them and
  // recreates them from the copied text with that targetId, so the effect applies exactly once.
  const isAuraCopy = /\bAura\b/.test(copyCard.type_line || '') || /\benchant\b/i.test(oracleText);
  if (isAuraCopy) {
    const fakeCard = {
      name: copyCard.name || '',
      oracle_text: oracleText,
      type_line: copyCard.type_line || '',
      colors: copyCard.colors || [],
      cmc: copyCard.cmc || 0,
    };
    const parsed = parseCardEffects(perm, fakeCard) || [];
    for (const pe of parsed) {
      if (!pe.auraRestriction || pe.scope !== 'targeted' || pe.selfTarget) continue;
      pe.id = `${sourceId}_copyaura_${Battlefield.effects.length}`;
      pe.sourceId = sourceId;
      pe.sourceName = perm.name;
      pe.timestamp = perm.timestamp;
      pe._injectedByCopy = sourceId; // marker for cleanup
      Battlefield.effects.push(pe);
    }
  }
}

/* The target picker(s) the timestamp panel shows for a source, given getTargetPickerKind's answer. */
function renderTargetPickers(sourceId, picker) {
  switch (picker.kind) {
    case 'slotted': return Array.from({length: picker.slots}, (_, i) => renderSlottedTargetSelect(sourceId, i)).join('');
    case 'modal': return renderModalModeTargets(sourceId, picker.modes);
    case 'multi': return renderMultiTargetSelect(sourceId, picker.maxTargets);
    case 'single': return renderTargetSelect(sourceId);
    default: return '';
  }
}

function renderTargetSelect(sourceId) {
  const r = getTargetCandidates(sourceId, { kind: 'single' });
  if (r.blocked) return `<div class="ts-equip-blocked" style="color:#c44;font-size:0.85em;padding:2px 6px;">${r.blocked}</div>`;
  return `<select class="ts-target-select" onchange="setEffectTarget('${sourceId}', this.value)" onclick="event.stopPropagation()">
    <option value="">${r.isAttached ? '\u2192 Unattach' : r.isNonTargeting ? '\u2192 choose\u2026' : '\u2192 target\u2026'}</option>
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
  if (!pick || !eff) return '';
  const current = eff.params.refPermId || '';
  const finalStates = Battlefield.getAllFinalStates();
  const options = getRefCandidates(sourceId);   // cards-targeting.js, read by tests/harness.js too
  return `<select class="ts-target-select" onchange="setRefPerm('${sourceId}', this.value)" onclick="event.stopPropagation()">
    <option value="">${pick.isTarget ? '\u2192 target\u2026' : '\u2192 choose\u2026'}</option>
    ${options.map(t => `<option value="${t.id}" ${t.id === current ? 'selected' : ''}>${escapeHtml(_refPermDisplayName(t, finalStates))}</option>`).join('')}
  </select>`;
}
/* The card "last chosen" among those exiled with a permanent (Koh, the Face Stealer). */
function renderChosenExileSelect(permId) {
  const perm = Battlefield.getPermById(permId);
  const need = perm && perm._needsChosenExileCard;
  if (!need) return '';
  const current = perm._chosenExileId || '';
  const options = Battlefield.exile.filter(e =>
    e.exiledWithId === permId && !e.isFaceDown && e.card && (!need.requireCreature || _isCreatureCardInZone(e.card, 'exile')));
  return `<select class="ts-target-select" onchange="setChosenExileCard('${permId}', this.value)" onclick="event.stopPropagation()">
    <option value="">\u2192 choose card\u2026</option>
    ${options.map(e => `<option value="${e.id}" ${e.id === current ? 'selected' : ''}>${escapeHtml(e.card.name)}</option>`).join('')}
  </select>`;
}
function setChosenExileCard(permId, entryId) { Battlefield.setChosenExileCard(permId, entryId || null); renderAll(); }
function _refPermDisplayName(t, finalStates) {
  const fs = finalStates.get(t.id);
  let name = (fs && fs.copySource ? fs.name + ' (copy)' : t.name) + (t.label ? ' ' + t.label : '');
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
  return `<select class="ts-target-select ${cls}" onchange="${setFn}('${sourceId}', this.value)" onclick="event.stopPropagation()">
    <option value="">${label(sourcePerm)}</option>
    ${buildPlayerSelectOptions(players, sourcePerm[prop] || '')}
  </select>`;
}

/* "Target opponent": any player who is not the controller of the source (Curious Colossus,
   "each creature target opponent controls..."). */
function renderTargetOpponentSelect(sourceId) {
  return _playerPickSelect(sourceId, 'opponent', '_targetOpponentPlayerId', 'ts-target-opponent', 'setTargetOpponent',
    () => '\u2192 target opponent\u2026');
}

function setTargetOpponent(sourceId, playerId) { Battlefield.setTargetOpponent(sourceId, playerId || null); _evaluateAndRender(); }

/* "Target player": any player, you included (Bazaar Trader: "target player gains control of target ... you control"). */
function renderTargetPlayerSelect(sourceId) {
  return _playerPickSelect(sourceId, 'player', '_targetPlayerId', 'ts-target-player', 'setTargetPlayer',
    p => `\u2192 ${p._chosenPlayerNotYou || p._playerPickLabel || 'target player'}\u2026`);
}

function setTargetPlayer(sourceId, playerId) { Battlefield.setTargetPlayer(sourceId, playerId || null); _evaluateAndRender(); }

/* "Enchant player": which player this curse/aura enchants (Curse of Conformity). */
function renderEnchantedPlayerSelect(sourceId) {
  return _playerPickSelect(sourceId, 'enchanted', '_enchantedPlayerId', 'ts-target-player', 'setEnchantedPlayer',
    () => '\u2192 enchanted player\u2026');
}

function setEnchantedPlayer(sourceId, playerId) { Battlefield.setEnchantedPlayer(sourceId, playerId || null); _evaluateAndRender(); }

/* One dropdown per target of an "up to N target" effect */
function renderMultiTargetSelect(sourceId, maxTargets) {
  let html = '<div class="multi-target-group" onclick="event.stopPropagation()">';
  for (let i = 0; i < maxTargets; i++) {
    const r = getTargetCandidates(sourceId, { kind: 'multi', slotIndex: i });
    html += `<select class="ts-target-select ts-target-multi" onchange="setMultiTarget('${sourceId}', ${i}, this.value)">
      <option value="">${r.isNonTargeting ? '\u2192 choose' : '\u2192 target'} ${i + 1}\u2026</option>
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
function renderSlottedTargetSelect(sourceId, slot) {
  const r = getTargetCandidates(sourceId, { kind: 'slotted', slot });
  return `<select class="ts-target-select" onchange="setSlottedTarget('${sourceId}', ${slot}, this.value)" onclick="event.stopPropagation()">
    <option value="">→ target ${slot + 1}…</option>
    ${_candidateOptions(r)}
  </select>`;
}

/* One labeled dropdown per active targeted mode of a modal spell (Twisted Reflection with Entwine). */
function renderModalModeTargets(sourceId, activeModeIndices) {
  const sourcePerm = Battlefield.getPermById(sourceId);
  const modeTexts = (sourcePerm && sourcePerm.modalModeTexts) || [];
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
      html += `<select class="ts-target-select ts-target-multi" title="${escapeAttr(modeTexts[modeIdx] || '')}"
          onchange="setModalModeTarget('${escapeAttr(sourceId)}', ${modeIdx}, this.value${n > 1 ? ', ' + slot : ''})">
        <option value="">${r.isNonTargeting ? '\u2192 choose' : '\u2192 target'}${n > 1 ? ' ' + (slot + 1) : ''} (${escapeHtml(modeLabel)})\u2026</option>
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
   Click a card to target it. Every target list that offers permanents gets a "Pick" button; pressing
   it lights up the cards the list offers, and a click on one chooses it as the list would (its own
   onchange runs). No rule is decided here: the cards are the list's own options. */
let _pickSelect = null;

function decorateTargetPicks() {
  _endTargetPick();
  document.querySelectorAll('select.ts-target-select').forEach(sel => {
    if (sel.nextElementSibling && sel.nextElementSibling.classList.contains('ts-pick-btn')) return;
    if (!_pickCardsOf(sel).length) return;
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'ts-pick-btn';
    btn.textContent = 'Pick';
    btn.title = 'Choose by clicking a card on the battlefield';
    btn.addEventListener('click', (e) => { e.stopPropagation(); _startTargetPick(sel, btn); });
    sel.insertAdjacentElement('afterend', btn);
  });
}

// The battlefield cards a list offers
function _pickCardsOf(sel) {
  const cards = [];
  for (const o of sel.options) {
    const card = o.value && !o.disabled && document.querySelector(`#battlefield .bf-card[data-id="${CSS.escape(o.value)}"]`);
    if (card) cards.push(card);
  }
  return cards;
}

function _startTargetPick(sel, btn) {
  const same = _pickSelect === sel;
  _endTargetPick();
  if (same) return;                               // pressing Pick again cancels
  const cards = _pickCardsOf(sel);
  if (!cards.length) return;
  _pickSelect = sel;
  btn.classList.add('active');
  document.body.classList.add('bf-picking');
  cards.forEach(c => c.classList.add('bf-pick-ok'));
  _showSBAToast('Click a highlighted card to choose it. Press Escape to cancel.', 'success');
}

/* Leaves pick mode. Returns true if it was on. */
function _endTargetPick() {
  if (!_pickSelect) return false;
  _pickSelect = null;
  document.body.classList.remove('bf-picking');
  document.querySelectorAll('.bf-pick-ok').forEach(c => c.classList.remove('bf-pick-ok'));
  document.querySelectorAll('.ts-pick-btn.active').forEach(b => b.classList.remove('active'));
  const toast = document.getElementById('sba-toast');
  if (toast) toast.classList.remove('sba-toast-visible');
  return true;
}

// While picking, a click belongs to the pick: on a lit card it chooses, anywhere else it cancels.
document.addEventListener('click', (e) => {
  if (!_pickSelect) return;
  if (e.target.closest && e.target.closest('.ts-pick-btn')) return;
  const sel = _pickSelect;
  const card = e.target.closest ? e.target.closest('.bf-card.bf-pick-ok') : null;
  e.preventDefault();
  e.stopPropagation();
  _endTargetPick();
  if (card && document.contains(sel)) {
    sel.value = card.dataset.id;
    sel.dispatchEvent(new Event('change', { bubbles: true }));
  }
}, true);
document.addEventListener('contextmenu', (e) => { if (_pickSelect) { e.preventDefault(); e.stopPropagation(); _endTargetPick(); } }, true);
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && _endTargetPick()) { e.preventDefault(); e.stopImmediatePropagation(); }
}, true);
/* [END: PICK-ON-BOARD] */
